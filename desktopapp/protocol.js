const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { apiOrigin, isAppUrl } = require('./settings');

const types = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.png': 'image/png',
    '.svg': 'image/svg+xml', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.woff2': 'font/woff2', '.wav': 'audio/wav', '.mp3': 'audio/mpeg' };
const methods = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']);
const uploadTypes = /^image\/(?:png|jpeg|gif|webp|avif)$|^application\/pdf$/i;
const bodyLimit = 32 * 1024 * 1024;
const json = (status, message) => Response.json({ success: false, message }, { status });

function upstreamPath(pathname) {
    if (!/^\/(api\/v1|uploads)\//.test(pathname)) return false;
    try {
        const decoded = decodeURIComponent(pathname);
        return !/[\\\u0000-\u001f]/.test(decoded) && !decoded.split('/').some(part => part === '..' || part === '.') && !/%[\da-f]{2}/i.test(decoded);
    } catch { return false; }
}

async function proxy(request, url, fetcher) {
    const upload = url.pathname.startsWith('/uploads/');
    if (!methods.has(request.method) || (upload && !['GET', 'HEAD'].includes(request.method))) return json(405, 'Method not allowed.');
    if (!upstreamPath(url.pathname)) return json(400, 'Invalid request path.');
    const headers = new Headers();
    for (const key of ['accept', 'authorization', 'content-type', 'range']) {
        const value = request.headers.get(key);
        if (value && !(upload && key === 'authorization')) headers.set(key, value);
    }
    let body;
    if (request.body) {
        const parts = [];
        let size = 0;
        for await (const chunk of request.body) {
            size += chunk.byteLength;
            if (size > bodyLimit) return json(413, 'The selected file is too large.');
            parts.push(chunk);
        }
        body = Buffer.concat(parts);
    }
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(14000)]);
    try {
        const result = await fetcher(`${apiOrigin}${url.pathname}${url.search}`, { method: request.method, headers, body, signal, redirect: 'manual' });
        if (result.status >= 300 && result.status < 400) return json(502, 'Unexpected server redirect.');
        const outgoing = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        for (const key of ['content-type', 'content-disposition', 'content-range', 'accept-ranges', 'retry-after']) {
            if (result.headers.has(key)) outgoing.set(key, result.headers.get(key));
        }
        const type = outgoing.get('content-type')?.split(';')[0] || '';
        if (upload || !/^application\/(?:[\w.+-]+\+)?json$/i.test(type)) {
            outgoing.set('Content-Security-Policy', "default-src 'none'; sandbox");
            if (!uploadTypes.test(type)) {
                outgoing.set('Content-Type', 'application/octet-stream');
                if (!outgoing.has('content-disposition')) outgoing.set('Content-Disposition', 'attachment');
            }
        }
        return new Response(result.body, { status: result.status, headers: outgoing });
    } catch {
        return json(503, 'Could not reach the MR99 server. Check your internet connection and retry.');
    }
}

function createHandler({ renderer, supabaseOrigin, fetcher = fetch }) {
    const csp = ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        `img-src 'self' data: blob: ${apiOrigin} ${supabaseOrigin}`, "font-src 'self' https://fonts.gstatic.com",
        `connect-src 'self' ${supabaseOrigin}`, "object-src 'none'", "frame-src 'none'", "base-uri 'none'", "form-action 'self'",
        "frame-ancestors 'none'"].join('; ');
    return async request => {
        if (!isAppUrl(request.url)) return json(403, 'Access denied.');
        const url = new URL(request.url);
        if (url.pathname.startsWith('/api/v1/') || url.pathname.startsWith('/uploads/')) return proxy(request, url, fetcher);
        if (!['GET', 'HEAD'].includes(request.method)) return json(405, 'Method not allowed.');
        const asset = /^\/assets\/[\w.\-/]+$/.test(url.pathname) || ['/favicon.svg', '/icons.svg'].includes(url.pathname);
        if (asset && url.pathname.split('/').some(part => part === '..' || part === '.')) return json(404, 'File not found.');
        const desktopFile = { '/desktop/startup': 'startup.html', '/desktop/startup.js': 'startup.js', '/desktop/startup.css': 'startup.css' }[url.pathname];
        if (!asset && !desktopFile && path.posix.extname(url.pathname)) return json(404, 'File not found.');
        const file = desktopFile ? path.join(__dirname, 'assets', desktopFile) : path.resolve(renderer, asset ? url.pathname.slice(1) : 'index.html');
        try {
            const contents = await readFile(file);
            return new Response(request.method === 'HEAD' ? null : contents, { headers: {
                'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Content-Security-Policy': csp,
                'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer'
            } });
        } catch { return json(404, 'File not found.'); }
    };
}

module.exports = { createHandler, upstreamPath };
