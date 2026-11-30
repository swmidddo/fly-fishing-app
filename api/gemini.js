// api/gemini.js - Secure Vercel Serverless Proxy for Google Gemini Multimodal Vision & OCR
// Keeps process.env.GEMINI_API_KEY strictly on the server (never exposed to browser DevTools or Git).

function isAllowedOrigin(req) {
    const origin = req.headers.origin || '';
    const referer = req.headers.referer || '';
    const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();

    // Same-origin browser fetches without cross-site Origin header
    if (!origin && !referer) return true;

    try {
        const checkUrl = new URL(origin || referer);
        const reqHost = checkUrl.host.toLowerCase();
        const hostname = checkUrl.hostname.toLowerCase();
        if (host && reqHost === host) return true;
        if (hostname === 'localhost' || hostname === '127.0.0.1') return true;
        if (hostname.endsWith('.vercel.app')) return true;
    } catch (e) {
        return false;
    }
    return false;
}

export default async function handler(req, res) {
    const origin = req.headers.origin || '*';
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
    }

    if (!isAllowedOrigin(req)) {
        res.status(403).json({ error: 'Forbidden origin' });
        return;
    }

    // Lightweight status / health check (never returns the raw API key)
    if (req.method === 'GET') {
        const configured = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());
        res.status(200).json({
            configured,
            message: configured
                ? 'Server GEMINI_API_KEY is configured'
                : 'GEMINI_API_KEY is not set in Vercel Environment Variables'
        });
        return;
    }

    if (req.method !== 'POST') {
        res.status(405).json({ error: 'Method not allowed' });
        return;
    }

    try {
        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const customKey = typeof body.customApiKey === 'string' ? body.customApiKey.trim() : '';
        const apiKey = customKey || (process.env.GEMINI_API_KEY ? process.env.GEMINI_API_KEY.trim() : '');

        if (!apiKey) {
            res.status(503).json({
                error: 'Gemini API key not configured',
                configured: false,
                message: 'Add GEMINI_API_KEY in Vercel Project Settings -> Environment Variables (or enter a personal key in Settings).'
            });
            return;
        }

        const rawModels = Array.isArray(body.models) && body.models.length > 0
            ? body.models
            : [body.model || 'gemini-2.0-flash'];

        const validModels = [];
        for (const m of rawModels) {
            const clean = String(m || '').trim().replace(/^models\//, '');
            if (clean && /^[a-zA-Z0-9._-]+$/.test(clean) && !validModels.includes(clean)) {
                validModels.push(clean);
            }
        }

        if (validModels.length === 0) {
            res.status(400).json({ error: 'Invalid Gemini model name' });
            return;
        }

        const payload = {
            contents: body.contents
        };
        if (body.generationConfig) payload.generationConfig = body.generationConfig;
        if (body.systemInstruction) payload.systemInstruction = body.systemInstruction;

        let lastStatus = 502;
        let lastError = 'Gemini upstream request failed';

        for (const modelName of validModels) {
            try {
                const upstreamUrl = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`;
                const upstreamRes = await fetch(upstreamUrl, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify(payload)
                });

                const respJson = await upstreamRes.json().catch(() => null);
                if (upstreamRes.ok && respJson) {
                    res.status(200).json({
                        ok: true,
                        model: modelName,
                        ...respJson
                    });
                    return;
                }

                lastStatus = upstreamRes.status;
                lastError = (respJson && respJson.error && respJson.error.message)
                    ? respJson.error.message
                    : `HTTP ${upstreamRes.status}`;

                // Stop retrying models if key itself is invalid / unauthorized
                if (upstreamRes.status === 400 && /api key not valid/i.test(lastError)) break;
                if (upstreamRes.status === 401 || upstreamRes.status === 403) break;
            } catch (modelErr) {
                lastError = modelErr.message || String(modelErr);
            }
        }

        res.status(lastStatus).json({
            ok: false,
            error: lastError
        });
    } catch (err) {
        res.status(500).json({
            ok: false,
            error: 'Gemini proxy failed',
            message: err.message
        });
    }
}
