const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const express = require('../../server/node_modules/express');

const dist = process.argv[2];
if (!dist || !fs.existsSync(path.join(dist, 'index.html'))) throw Error('Provide the isolated Vite build directory.');
const evidence = path.join(__dirname, 'evidence');
fs.mkdirSync(evidence, { recursive: true });
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mr99-audit-browser-'));
const apiAlias = 'https://mr99-fixture.invalid';
process.env.NODE_ENV = 'development';
process.env.DEMO_MODE = 'true';
process.env.JWT_SECRET = 'isolated-browser-audit-fixture';
process.env.SUPPORT_CHAT_FILE = path.join(scratch, 'support.json');
for (const key of Object.keys(process.env)) if (/^(PAYMONGO_|SUPABASE_|AUTH_RATE_LIMIT_STORE)/.test(key)) delete process.env[key];
require('../../server/node_modules/dotenv').config = () => ({});
const User = require('../../server/src/models/User');
const Stall = require('../../server/src/models/Stall');
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const results = [];
async function check(id, name, method, operation) {
    const start = performance.now();
    try { const detail = await operation(); results.push({ id, name, method, status: 'PASS', ms: Math.round(performance.now() - start), detail }); return true; }
    catch (error) { results.push({ id, name, method, status: 'FAIL', ms: Math.round(performance.now() - start), detail: error.code || error.name, assertion: error instanceof assert.AssertionError ? String(error.message).split('\n')[0] : undefined }); return false; }
}
async function until(fn, description) {
    for (let attempt = 0; attempt < 60; attempt++) { const result = await fn(); if (result) return result; await delay(120); }
    throw new assert.AssertionError({ message: description });
}

async function run() {
    await User.create({ name: 'QA Admin', email: 'admin@example.invalid', password: 'AuditFixture2026', role: 'admin' });
    await User.create({ name: 'QA Tenant', email: 'tenant@example.invalid', phone: '+639000000098', password: 'AuditFixture2026', role: 'tenant' });
    const stall = await Stall.create({ stall_number: 'QA-AUDIT', location: 'QA Market', monthly_rent: 1000, status: 'available' });
    const app = express();
    app.use(express.json());
    app.use('/api/v1', require('../../server/src/routes'));
    app.use(express.static(dist));
    app.use((_req, res) => res.sendFile(path.join(dist, 'index.html')));
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = async (route, { token, method = 'GET', body } = {}) => {
        const response = await fetch(`${base}/api/v1${route}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
            ...(body ? { body: JSON.stringify(body) } : {}) });
        return { status: response.status, json: await response.json() };
    };
    const login = email => request('/auth/login', { method: 'POST', body: { email, password: 'AuditFixture2026' } });
    const admin = (await login('admin@example.invalid')).json.data.token;
    const tenant = (await login('tenant@example.invalid')).json.data.token;
    let browser, socket;
    try {
        await check('QA-API-COUNTS', 'Stall statistics match independent listing counts', 'API integration test', async () => {
            const list = (await request('/stalls', { token: admin })).json.data;
            const counts = (await request('/stalls/stats', { token: admin })).json.data;
            assert.equal(Number(counts.total), list.length);
            assert.equal(Number(counts.available), list.filter(item => item.status === 'available').length);
            assert.equal(Number(counts.occupied), list.filter(item => item.status === 'occupied').length);
        });
        await check('QA-API-ANNOUNCE', 'Admin publishes an announcement visible to a tenant API client', 'API integration test', async () => {
            const created = await request('/announcements', { token: admin, method: 'POST', body: { title: 'Audit notice', content: 'Isolated fixture', type: 'general', target_audience: 'all' } });
            assert.equal(created.status, 201);
            const received = await request('/announcements', { token: tenant });
            assert.ok(received.json.data.some(row => row.id === created.json.data.id));
        });
        await check('QA-CROSS-LEASE', 'Tenant application approval creates a tenant lease and occupies the shared stall', 'API integration test', async () => {
            const application = await request('/applications', { token: tenant, method: 'POST', body: { full_name: 'Fixture applicant', business_name: 'Fixture shop', stall_id: stall } });
            assert.equal(application.status, 201, `Fixture application returned HTTP ${application.status}.`);
            const result = await request(`/applications/${application.json.data.id}/review`, { token: admin, method: 'PATCH', body: { status: 'approved' } });
            assert.equal(result.status, 200);
            assert.ok((await request('/tenants', { token: tenant })).json.data.some(row => row.stall_id === stall));
            assert.equal((await request(`/stalls/${stall}`, { token: admin })).json.data.status, 'occupied');
        });
        await check('QA-CROSS-MAINT', 'Tenant maintenance request reaches admin and updated status reaches tenant read', 'API integration test', async () => {
            const submitted = await request('/maintenance', { token: tenant, method: 'POST', body: { title: 'Fixture repair', description: 'Replace fixture light', stall_id: stall } });
            assert.equal(submitted.status, 201, `Fixture maintenance submission returned HTTP ${submitted.status}.`);
            const id = submitted.json.data.id;
            const list = await request('/maintenance', { token: admin });
            assert.ok(list.json.data.some(row => row.id === id));
            const changed = await request(`/maintenance/${id}/status`, { token: admin, method: 'PATCH', body: { status: 'completed' } });
            const readback = await request(`/maintenance/${id}`, { token: tenant });
            assert.equal(changed.status, 200, `Fixture maintenance update returned HTTP ${changed.status}.`);
            assert.equal(readback.json.data.status, 'completed', `HTTP ${changed.status} acknowledged the update; the tenant read back ${readback.json.data.status}.`);
        });
        browser = spawn('C:/Program Files/Google/Chrome/Application/chrome.exe', ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
            '--remote-debugging-port=0', `--user-data-dir=${path.join(scratch, 'chrome')}`, 'about:blank'], { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        let logs = '';
        browser.stderr.on('data', bytes => { logs += bytes; });
        const port = await until(() => /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1], 'Chrome debugging port was not available.');
        const targets = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
        socket = new WebSocket(targets.find(entry => entry.type === 'page').webSocketDebuggerUrl);
        await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
        let cursor = 0, exceptions = 0;
        const pending = new Map();
        const call = (method, params = {}) => new Promise((resolve, reject) => {
            const id = ++cursor; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }));
        });
        socket.addEventListener('message', async ({ data }) => {
            const received = JSON.parse(data);
            if (received.id) {
                const item = pending.get(received.id); pending.delete(received.id);
                if (received.error) item.reject(Error(received.error.message)); else item.resolve(received.result);
                return;
            }
            if (received.method === 'Runtime.exceptionThrown') exceptions++;
            if (received.method !== 'Fetch.requestPaused') return;
            const { requestId, request: incoming } = received.params;
            try {
                const url = new URL(incoming.url);
                if (url.origin === base) { await call('Fetch.continueRequest', { requestId }); return; }
                if (url.origin !== apiAlias || !url.pathname.startsWith('/api/v1/')) {
                    await call('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' }); return;
                }
                const headers = Object.entries({ 'Access-Control-Allow-Origin': base, 'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
                    'Access-Control-Allow-Headers': 'authorization,content-type', 'Content-Type': 'application/json' }).map(([name, value]) => ({ name, value }));
                if (incoming.method === 'OPTIONS') { await call('Fetch.fulfillRequest', { requestId, responseCode: 204, responseHeaders: headers }); return; }
                const authorization = Object.entries(incoming.headers).find(([key]) => key.toLowerCase() === 'authorization')?.[1];
                const response = await fetch(`${base}${url.pathname}${url.search}`, { method: incoming.method, headers: {
                    'Content-Type': 'application/json', ...(authorization ? { Authorization: authorization } : {}) }, ...(incoming.postData ? { body: incoming.postData } : {}) });
                await call('Fetch.fulfillRequest', { requestId, responseCode: response.status, responseHeaders: headers, body: Buffer.from(await response.arrayBuffer()).toString('base64') });
            } catch { await call('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {}); }
        });
        await call('Runtime.enable');
        await call('Fetch.enable', { patterns: [{ urlPattern: '*' }] });
        const evaluate = async expression => (await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
        const viewport = width => call('Emulation.setDeviceMetricsOverride', { width, height: 850, deviceScaleFactor: 1, mobile: false });
        const navigate = slug => call('Page.navigate', { url: `${base}${slug}` });
        const route = slug => until(() => evaluate(`location.pathname === ${JSON.stringify(slug)} && !!document.querySelector('main, #admin-email')`), `Expected route ${slug}.`);
        const screenshot = async name => {
            const shot = await call('Page.captureScreenshot', { format: 'png' });
            fs.writeFileSync(path.join(evidence, name), Buffer.from(shot.data, 'base64'));
        };
        const setInput = (id, value) => evaluate(`(() => { const e=document.getElementById(${JSON.stringify(id)}); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(e,${JSON.stringify(value)}); e.dispatchEvent(new Event('input',{bubbles:true})); })()`);
        const submit = () => evaluate(`document.querySelector('form').requestSubmit()`);
        await viewport(1440);
        await check('QA-WEB-PROTECTED', 'Unauthenticated dashboard redirects to login', 'Browser end-to-end test', async () => { await navigate('/dashboard'); await route('/login'); });
        await check('QA-WEB-LOGO', 'Production login logo and favicon resolve, and empty fields reject submission', 'Browser end-to-end test', async () => {
            await until(() => evaluate('document.querySelector(".auth-logo")?.naturalWidth > 0'), 'Logo did not load.');
            assert.equal(await evaluate('document.querySelector("form").checkValidity()'), false);
            assert.equal(await evaluate('document.querySelector("link[rel=icon]").href===document.querySelector(".auth-logo").src'), true);
            await screenshot('web-login-1440.png');
        });
        await check('QA-WEB-BADCREDS', 'Invalid credentials keep the browser on login without a session', 'Browser end-to-end test', async () => {
            await setInput('admin-email', 'admin@example.invalid'); await setInput('admin-password', 'WrongFixture2026');
            await submit();
            await until(() => evaluate('/Invalid email or password/.test(document.body.innerText)'), 'Invalid-credential feedback missing.');
            assert.equal(await evaluate('location.pathname'), '/login');
            assert.equal(await evaluate('localStorage.getItem("token")'), null);
        });
        await check('QA-WEB-LOGIN', 'Valid fixture credentials open the dashboard', 'Browser end-to-end test', async () => {
            await setInput('admin-email', 'admin@example.invalid'); await setInput('admin-password', 'AuditFixture2026');
            await submit(); await route('/dashboard');
            await until(() => evaluate('!!document.querySelector(".navbar-logo")'), 'Admin navigation did not render.');
        });
        for (const slug of ['/dashboard', '/stalls', '/stalls/new', '/tenants', '/applications', '/payments', '/payments/stats', '/maintenance', '/announcements', '/reports', '/users', '/conversations', '/account']) {
            await check(`QA-WEB-R${slug.replaceAll('/', '-').toUpperCase()}`, `Admin page renders ${slug}`, 'Browser end-to-end test', async () => {
                await navigate(slug); await route(slug);
                await until(() => evaluate('document.querySelector("main")?.textContent.trim().length > 12'), `Empty page ${slug}.`);
                assert.equal(await evaluate('/UI Component Diagnostic Alert|An unhandled UI exception/.test(document.body.innerText)'), false);
            });
        }
        for (const width of [768, 375]) {
            await check(`QA-WEB-W${width}`, `Admin header and sidebar drawer fit at ${width}px`, 'Browser end-to-end test', async () => {
                await viewport(width); await navigate('/dashboard'); await route('/dashboard');
                const toggle = JSON.stringify('[aria-label="Toggle menu"]');
                await until(() => evaluate(`!!document.querySelector(${toggle})`), 'Menu control missing.');
                await evaluate(`document.querySelector(${toggle}).click()`);
                await until(() => evaluate('document.querySelector(".app-sidebar")?.getBoundingClientRect().left >= -1'), 'Sidebar did not open.');
                assert.equal(await evaluate('document.querySelector(".top-navbar").scrollWidth<=document.querySelector(".top-navbar").clientWidth'), true);
                if (width === 375) await screenshot('web-dashboard-375.png');
                await evaluate(`document.querySelector(${toggle}).click()`);
            });
        }
        await check('QA-WEB-SESSION', 'Reload restores the stored administrator session', 'Browser end-to-end test', async () => {
            await navigate('/account'); await route('/account');
            assert.equal(await evaluate('JSON.parse(localStorage.getItem("user")).role'), 'admin');
        });
        await check('QA-WEB-LOGOUT', 'Logout returns to login and clears the token', 'Browser end-to-end test', async () => {
            const button = JSON.stringify('.top-navbar button[title="Sign Out"]');
            await evaluate(`document.querySelector(${button}).click()`); await route('/login');
            assert.equal(await evaluate('localStorage.getItem("token")'), null);
        });
        await check('QA-WEB-TENANT-REJECT', 'Valid tenant credentials never open the administrator portal', 'Browser end-to-end test', async () => {
            await setInput('admin-email', 'tenant@example.invalid'); await setInput('admin-password', 'AuditFixture2026');
            await submit();
            await until(() => evaluate('/Access Restricted/.test(document.body.innerText)'), 'Tenant-role feedback missing.');
            assert.equal(await evaluate('location.pathname'), '/login');
            assert.equal(await evaluate('localStorage.getItem("token")'), null);
        });
        await check('QA-WEB-EXCEPTIONS', 'No uncaught exceptions during the scripted browser visit', 'Browser end-to-end test', () => { assert.equal(exceptions, 0); });
    } catch (error) {
        results.push({ id: 'QA-WEB-HARNESS', name: 'Browser automation harness', method: 'Browser end-to-end test', status: 'BLOCKED', detail: error.code || error.name });
    } finally {
        socket?.close(); browser?.kill(); server.close();
        fs.writeFileSync(path.join(evidence, 'browser.json'), JSON.stringify(results, null, 2));
        console.log(results.map(item => `${item.status} ${item.id}`).join('\n'));
        if (results.some(item => item.status === 'FAIL')) process.exitCode = 1;
    }
}
run().catch(error => { console.error(error.code || error.name); process.exitCode = 1; });
