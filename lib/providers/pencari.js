import { describeAudioUrl, qualityLabel } from '../flac.js';
import { searchCache, streamCache, probeCache } from '../cache.js';

const PREFIX = 'pm';
const BASE = (
    process.env.PENCARI_BASE_URL ||
    'https://stream.pencarimovie.com/66ff097863dedb7ccd8401d5ffe616f3/music'
).replace(/\/+$/, '');
const HEADERS = {
    Accept: 'application/json',
    'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

async function getJson(path, timeoutMs = 8000) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    try {
        const res = await fetch(`${BASE}${path}`, { headers: HEADERS, signal: ac.signal });
        if (!res.ok) return { error: `upstream ${res.status}` };
        return await res.json();
    } catch (err) {
        return { error: String(err?.message || err) };
    } finally {
        clearTimeout(timer);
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

    return searchCache.wrap(`pm:${q.toLowerCase()}`, async () => {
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
        return { tracks, error: tracks.length ? null : 'no pencari rows' };
    });
}

export async function resolve(id) {
    const trackId = String(id).replace(/^pm:/, '');
    if (!/^[A-Za-z0-9_-]{3,40}$/.test(trackId)) return null;

    return streamCache.wrap(`pm:${trackId}`, async () => {
        const payload = await getJson(`/stream/${encodeURIComponent(trackId)}`, 9000);
        const url = payload?.url;
        if (payload?.error || !url || !/^https:\/\//i.test(url)) return null;
        if (payload?.encrypted === true) return null;

        const described = await probeCache.wrap(url, () => describeAudioUrl(url, { timeoutMs: 12000 }));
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

export const pencari = { id: PREFIX, key: 'pencari', name: 'PencariMusic', search, resolve };
