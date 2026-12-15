import { searchAll, resolveStream, health } from '../lib/router.js';
import { createBitChordAuth } from '../lib/bitchord-addon-auth.mjs';
const bitchord = createBitChordAuth({
    hosts: ['bitchord-hires-addon.de.deplexo.com', 'bitchord-hires-addon.vercel.app'],
});
const MANIFEST = {
    id: 'dev.akira.bitchord-hires',
    name: 'juanjob hi res',
    version: '1.2.6',
    description: 'Lossless addon: Arcod hi-res (up to 24/192) as the main audio source and PencariMusic as backup (direct with proxy fallback). Only rows with their own audio. Automatic failover.',
    resources: ['search', 'stream'],
    bitchordAuth: true,
    checkValidLossless: 1,
    allowDownloads: 1,
    settings: [
        {
            key: 'quality',
            type: 'select',
            default: 'lossless',
            options: [
                { label: 'Lossless (FLAC, up to 24/192)', value: 'lossless' },
                { label: 'High (FLAC, up to 24/96)', value: 'high' },
                { label: 'Low (data saver)', value: 'low' },
            ],
        },
        {
            key: 'atmos',
            type: 'select',
            default: 'stereo',
            options: [
                { label: 'Stereo only', value: 'stereo' },
                { label: 'Dolby Atmos when available', value: 'auto' },
            ],
        },
    ],
};
function json(res, status, body, extraHeaders = {}) {
    const headers = {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type, X-BitChord-Token, X-BitChord-Proof',
        'Access-Control-Expose-Headers': 'WWW-Authenticate',
    };
    for (const [key, value] of Object.entries(extraHeaders)) {
        const existing = Object.keys(headers).find((name) => name.toLowerCase() === key.toLowerCase());
        if (existing)
            delete headers[existing];
        headers[key] = value;
    }
    res.writeHead(status, headers);
    res.end(typeof body === 'string' ? body : JSON.stringify(body));
}
export default async function handler(req, res) {
    const url = new URL(req.url, 'http://localhost');
    let path = url.pathname.replace(/\/+$/, '') || '/';
    if (path === '/api/index.js' || path === '/api/index') {
        const original = url.searchParams.get('path');
        if (original !== null) {
            path = ('/' + original).replace(/\/+$/, '') || '/';
        }
    }
    if (req.method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, X-BitChord-Token, X-BitChord-Proof',
            'Access-Control-Max-Age': '86400',
        });
        return res.end();
    }
    if (req.method !== 'GET') {
        return json(res, 405, { error: 'method not allowed' }, { Allow: 'GET, OPTIONS' });
    }
    if (path === '/' || path === '/manifest.json') {
        return json(res, 200, MANIFEST);
    }
    const auth = await bitchord.verifyRequest(req);
    if (!auth.ok) {
        const rejection = bitchord.rejection(auth);
        return json(res, rejection.status, rejection.body, rejection.headers);
    }
    if (path === '/health') {
        try {
            const report = await health();
            return json(res, 200, report);
        }
        catch (err) {
            return json(res, 500, { ok: false, error: String(err?.message || err) });
        }
    }
    if (path === '/search') {
        const query = url.searchParams.get('q') || '';
        if (!query.trim())
            return json(res, 200, { tracks: [] });
        try {
            const { tracks, perSource } = await searchAll(query, url.searchParams.get('quality'));
            return json(res, 200, { tracks }, { 'X-Addon-Sources': encodeURIComponent(JSON.stringify(perSource)) });
        }
        catch (err) {
            return json(res, 200, { tracks: [], error: String(err?.message || err) });
        }
    }
    if (path.startsWith('/stream/')) {
        const id = decodeURIComponent(path.slice('/stream/'.length));
        if (!id)
            return json(res, 404, { error: 'missing id' });
        const stream = await resolveStream(id, url.searchParams.get('quality'));
        if (!stream)
            return json(res, 404, { error: 'not available in this addon' });
        return json(res, 200, stream);
    }
    return json(res, 404, { error: 'not found' });
}
