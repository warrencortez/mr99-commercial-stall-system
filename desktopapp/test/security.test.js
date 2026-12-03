const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { appOrigin, apiOrigin, isAppUrl } = require('../settings');
const { createHandler, upstreamPath } = require('../protocol');

const supabaseOrigin = 'https://mr99-fixture.supabase.co';

test('desktop origin and proxy paths reject foreign origins and encoded traversal', () => {
    assert.equal(isAppUrl(`${appOrigin}/login`), true);
    for (const value of ['https://app/login', 'mr99://app.example/login', 'mr99://admin@app/login', 'mr99://app:99/login']) {
        assert.equal(isAppUrl(value), false, value);
    }
    assert.equal(upstreamPath('/api/v1/tenants/abc'), true);
    for (const value of ['//api/v1/admin', '/api/v1/a/../private', '/api/v1/a/%2e%2e/private', '/api/v1/a%5cb', '/api/v1/a%252fb']) {
        assert.equal(upstreamPath(value), false, value);
    }
});

test('packaged startup enforces CSP and the proxy preserves headers and payloads', async () => {
    const requests = [];
    const handle = createHandler({ renderer: path.join(__dirname, '../renderer'), supabaseOrigin,
        fetcher: async (url, options) => {
            requests.push({ url, options });
            if (url.endsWith('/contract-documents/version')) return Response.json({ data: { url: supabaseOrigin + '/storage/v1/object/sign/private/fixture.pdf' } });
            if (url.endsWith('/redirect')) return new Response(null, { status: 302, headers: { Location: 'https://example.test' } });
            if (url.endsWith('/uploads/report.html')) return new Response('<script>alert(1)</script>', { headers: { 'content-type': 'text/html' } });
            return Response.json({ success: true });
        } });
    const startup = await handle(new Request(`${appOrigin}/desktop/startup`));
    assert.equal(startup.status, 200);
    assert.match(startup.headers.get('content-security-policy'), /script-src 'self'/);
    assert.match(await startup.text(), /Retry connection/);
    const response = await handle(new Request(`${appOrigin}/api/v1/payments?status=paid`, { method: 'POST',
        headers: { Authorization: 'Bearer fixture', 'Content-Type': 'application/json', Cookie: 'private=value' }, body: '{"id":1}' }));
    assert.equal(response.status, 200);
    assert.equal(requests[0].url, `${apiOrigin}/api/v1/payments?status=paid`);
    assert.equal(requests[0].options.headers.get('authorization'), 'Bearer fixture');
    assert.equal(requests[0].options.headers.has('cookie'), false);
    assert.equal(requests[0].options.body.toString(), '{"id":1}');
    const upload = await handle(new Request(`${appOrigin}/uploads/report.html`, { headers: { Authorization: 'Bearer ignored' } }));
    assert.equal(upload.headers.get('content-type'), 'application/octet-stream');
    assert.equal(upload.headers.get('content-disposition'), 'attachment');
    assert.equal(requests[1].options.headers.has('authorization'), false);
    const redirect = await handle(new Request(`${appOrigin}/api/v1/redirect`));
    assert.equal(redirect.status, 502);
    assert.equal(requests[2].options.redirect, 'manual');
    assert.equal((await handle(new Request('mr99://foreign/api/v1/payments'))).status, 403);
    const contract = await handle(new Request(appOrigin + '/api/v1/tenants/lease/contract-documents/version', { headers: { Authorization: 'Bearer fixture' } }));
    assert.equal((await contract.json()).data.url, supabaseOrigin + '/storage/v1/object/sign/private/fixture.pdf');
    assert.equal(requests.at(-1).options.headers.get('authorization'), 'Bearer fixture');
});
