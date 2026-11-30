// api/proxy.js - Vercel Serverless Proxy Function for WillyWeather, BOM & Runtime Config
// Keeps WILLYWEATHER_API_KEY and GEMINI_API_KEY strictly server-side while providing public Maps SDK config.

function isSameAppOrigin(req) {
    const origin = req.headers.origin || '';
    const referer = req.headers.referer || '';
    const host = (req.headers['x-forwarded-host'] || req.headers.host || '').toLowerCase();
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
    res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        res.status(200).end();
        return;
    }

    const { target, action } = req.query;

    // Runtime configuration endpoint:
    // - Returns public Google Maps JS SDK key (must be HTTP-Referrer restricted in Google Cloud Console)
    // - Returns ONLY boolean availability flags for server-side Gemini & WillyWeather keys (never the keys themselves!)
    if (action === 'config') {
        if (!isSameAppOrigin(req)) {
            res.status(403).json({ error: 'Forbidden origin' });
            return;
        }
        res.setHeader('Cache-Control', 'private, max-age=300');
        res.status(200).json({
            googleMapsKey: (process.env.GOOGLE_MAPS_API_KEY || '').trim(),
            hasServerGeminiKey: Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim()),
            hasServerWillyKey: Boolean(process.env.WILLYWEATHER_API_KEY && process.env.WILLYWEATHER_API_KEY.trim())
        });
        return;
    }

    if (action === 'geoip') {
        const lat = parseFloat(req.headers['x-vercel-ip-latitude']);
        const lng = parseFloat(req.headers['x-vercel-ip-longitude']);
        const city = req.headers['x-vercel-ip-city'] ? decodeURIComponent(req.headers['x-vercel-ip-city']) : '';
        const region = req.headers['x-vercel-ip-country-region'] || '';
        if (Number.isFinite(lat) && Number.isFinite(lng)) {
            res.status(200).json({
                lat: lat,
                lng: lng,
                city: city || region || 'Local Area',
                region: region
            });
            return;
        }
        res.status(200).json({ error: 'No geoip headers available' });
        return;
    }

    if (!target) {
        res.status(400).json({ error: 'Missing target URL parameter' });
        return;
    }

    try {
        const decodedUrl = (target.startsWith('http://') || target.startsWith('https://'))
            ? target
            : decodeURIComponent(target);
        const parsedTarget = new URL(decodedUrl);
        if (parsedTarget.protocol !== 'https:' && parsedTarget.protocol !== 'http:') {
            res.status(400).json({ error: 'Unsupported target protocol' });
            return;
        }
        const hostLower = parsedTarget.hostname.toLowerCase();
        if (hostLower === 'localhost' || hostLower === '127.0.0.1' || hostLower.startsWith('169.254.') || hostLower.startsWith('10.') || hostLower.startsWith('192.168.')) {
            res.status(403).json({ error: 'Restricted target host' });
            return;
        }

        // Inject server-side WILLYWEATHER_API_KEY when placeholder token is passed by client
        if (hostLower === 'api.willyweather.com.au' && parsedTarget.pathname.includes('__SERVER_WILLY_KEY__')) {
            if (!isSameAppOrigin(req)) {
                res.status(403).json({ error: 'Forbidden origin' });
                return;
            }
            const serverWillyKey = (process.env.WILLYWEATHER_API_KEY || '').trim();
            if (!serverWillyKey) {
                res.status(503).json({
                    error: 'WILLYWEATHER_API_KEY is not configured in Vercel Environment Variables'
                });
                return;
            }
            parsedTarget.pathname = parsedTarget.pathname.replace('__SERVER_WILLY_KEY__', encodeURIComponent(serverWillyKey));
        }

        const fetchRes = await fetch(parsedTarget.toString(), {
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
            }
        });

        const contentType = fetchRes.headers.get('content-type') || '';
        const bodyText = await fetchRes.text();

        if (contentType.includes('json')) {
            try {
                res.status(fetchRes.status).json(JSON.parse(bodyText));
            } catch (e) {
                res.status(fetchRes.status).send(bodyText);
            }
        } else {
            res.setHeader('Content-Type', contentType || 'text/plain');
            res.status(fetchRes.status).send(bodyText);
        }
    } catch (err) {
        res.status(500).json({ error: 'Proxy request failed', message: err.message });
    }
}
