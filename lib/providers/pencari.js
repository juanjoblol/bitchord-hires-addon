import { describeAudioUrl, qualityLabel } from '../flac.js';
import { searchCache, streamCache, probeCache } from '../cache.js';

const PREFIX = 'pm';
const BASE = (
    process.env.PENCARI_BASE_URL ||
    'https://stream.pencarimovie.com/66ff097863dedb7ccd8401d5ffe616f3/music'
).replace(/\/+$/, '');
const PROXY = (process.env.PENCARI_PROXY_URL || 'https://r.jina.ai/').replace(/\/?$/, '/');
const HEADERS = {
    Accept: 'application/json',
    'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};
const DIRECT_BLOCK_MS = 10 * 60 * 1000;
let directBlockedUntil = 0;

async function fetchWithTimeout(url, headers, timeoutMs) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
        return await fetch(url, { headers, signal: ac.signal });
    } finally {
        clearTimeout(timer);
    }
}

async function parseJsonResponse(res, label) {
    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok) return { error: `${label} http ${res.status}` };
    if (type.includes('text/html')) return { error: `${label} challenge` };
    try {
        return await res.json();
    } catch {
        return { error: `${label} non-json` };
    }
}

function unwrapProxy(payload) {
    const data = payload?.data;
    if (!data || typeof data.content !== 'string') return payload;
    if (data.httpStatus && data.httpStatus !== 200) {
        return { error: `proxy http ${data.httpStatus}` };
    }
    const content = data.content.trim();
    if (!content || content.startsWith('<')) return { error: 'proxy html' };
    try {
        return JSON.parse(content);
    } catch {
        return { error: 'proxy non-json' };
    }
}

async function getJson(path, timeoutMs = 8000) {
    const url = `${BASE}${path}`;
    let directError = 'direct blocked';
    if (Date.now() >= directBlockedUntil) {
        try {
            const res = await fetchWithTimeout(url, HEADERS, Math.min(timeoutMs, 2500));
            const parsed = await parseJsonResponse(res, 'upstream');
            if (!parsed?.error) return parsed;
            directError = parsed.error;
            if (res.status === 404) return parsed;
            if (res.status === 403 || /challenge|html/i.test(parsed.error)) {
                directBlockedUntil = Date.now() + DIRECT_BLOCK_MS;
            }
        } catch (err) {
            directError = String(err?.message || err);
        }
    }

    try {
        const proxyHeaders = { Accept: 'application/json', 'X-No-Cache': 'true' };
        const res = await fetchWithTimeout(`${PROXY}${url}`, proxyHeaders, timeoutMs + 10000);
        const parsed = await parseJsonResponse(res, 'proxy');
        if (parsed?.error) return { error: parsed.error };
        const unwrapped = unwrapProxy(parsed);
        if (unwrapped?.error) return { error: unwrapped.error };
        return unwrapped;
    } catch (err) {
        return { error: `${directError}; proxy ${String(err?.message || err)}` };
    }
}

function mapTrack(item) {
    const rawId = String(item?.id || '');
    const title = item?.title;
    if (!/^[A-Za-z0-9_-]{3,40}$/.test(rawId) || !title) return null;

    const duration = Number(item?.duration) || 0;
    const artwork = String(item?.artworkURL || '');
    const hires = String(item?.audioQuality || '').toUpperCase().includes('HI');

    return {
        id: `${PREFIX}:${rawId}`,
        title,
        artist: item?.artist || '',
        album: item?.album || '',
        duration: duration > 0 ? Math.round(duration) : undefined,
        artworkURL: /^https:\/\//i.test(artwork) ? artwork : undefined,
        format: 'flac',
        audioQuality: hires ? 'HI_RES_LOSSLESS' : 'LOSSLESS',
        source: 'PencariMusic',
    };
}

export async function search(query) {
    const q = String(query || '').trim();
    if (!q) return { tracks: [], error: null };

    const cacheKey = `pm:${q.toLowerCase()}`;
    const cached = searchCache.get(cacheKey);
    if (cached) return cached;

    const payload = await getJson(`/search?q=${encodeURIComponent(q)}`, 7000);
    if (payload?.error) return { tracks: [], error: payload.error };

    const tracks = [];
    const seen = new Set();
    for (const item of Array.isArray(payload?.tracks) ? payload.tracks : []) {
        const row = mapTrack(item);
        if (!row || seen.has(row.id)) continue;
        seen.add(row.id);
        tracks.push(row);
        if (tracks.length >= 20) break;
    }
    const result = { tracks, error: tracks.length ? null : 'no pencari rows' };
    if (!tracks.length) return result;
    return searchCache.set(cacheKey, result);
}

export async function resolve(id) {
    const trackId = String(id).replace(/^pm:/, '');
    if (!/^[A-Za-z0-9_-]{3,40}$/.test(trackId)) return null;

    return streamCache.wrap(`pm:${trackId}`, async () => {
        let payload;
        for (let attempt = 0; attempt < 4; attempt += 1) {
            const suffix = attempt ? `?r=${Date.now()}` : '';
            payload = await getJson(`/stream/${encodeURIComponent(trackId)}${suffix}`, 9000);
            if (payload?.url) break;
            const busy = /503|busy|temporarily/i.test(JSON.stringify(payload || {}));
            if (!busy) break;
            await new Promise((resolve) => setTimeout(resolve, 1500 + attempt * 1000));
        }
        const url = payload?.url;
        if (payload?.error || !url || !/^https:\/\//i.test(url)) return null;
        if (payload?.encrypted === true) return null;

        const described = await probeCache.wrap(url, () => describeAudioUrl(url, { timeoutMs: 15000 }));
        if (described?.error || described.codec !== 'flac' || !described.sampleRate || !described.bitDepth) {
            return null;
        }

        return {
            url: described.url,
            codec: 'flac',
            container: 'flac',
            manifest: 'none',
            mimeType: 'audio/flac',
            encrypted: false,
            sampleRate: described.sampleRate,
            bitDepth: described.bitDepth,
            ...(described.channels ? { channels: described.channels } : {}),
            ...(described.bitrate ? { bitrate: described.bitrate } : {}),
            format: 'flac',
            quality: qualityLabel(described),
            provider: 'PencariMusic',
        };
    });
}

export async function check() {
    const started = Date.now();
    const payload = await getJson('/search?q=test', 10000);
    if (payload?.error) {
        return {
            provider: 'pencari',
            configured: true,
            reachable: false,
            latencyMs: Date.now() - started,
            reason: payload.error,
        };
    }
    if (!Array.isArray(payload?.tracks)) {
        return {
            provider: 'pencari',
            configured: true,
            reachable: false,
            latencyMs: Date.now() - started,
            reason: 'unexpected payload',
        };
    }
    return {
        provider: 'pencari',
        configured: true,
        reachable: true,
        latencyMs: Date.now() - started,
    };
}

export const pencari = { id: PREFIX, key: 'pencari', name: 'PencariMusic', search, resolve, check };
