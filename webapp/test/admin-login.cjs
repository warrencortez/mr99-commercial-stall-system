const assert = require('node:assert/strict');
const { cpSync, mkdtempSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createServer } = require('node:http');
const { once } = require('node:events');
const test = require('node:test');

const site = process.env.MR99_WEB_DEV_URL;
const playwright = process.env.MR99_OTC_PLAYWRIGHT;
const chrome = process.env.MR99_OTC_CHROME;
const restricted = 'Access Restricted: The Web Management Hub is reserved for Administrators only. Tenants must access the system via the Mobile App.';
const deployment = 'https://mr99-fixture.invalid';
const desktop = process.env.MR99_ADMIN_DESKTOP_DIR;
const electron = process.env.MR99_ADMIN_ELECTRON;

async function checkPasswordToggle(page) {
    assert.equal(await page.getByRole('button', { name: /google/i }).count(), 0);
    await page.getByText('Enterprise Security Active').waitFor();
    const password = page.locator('#admin-password');
    assert.equal(await password.getAttribute('type'), 'password');
    assert.equal(await password.getAttribute('autocomplete'), 'current-password');
    await password.fill('fixture-password');
    await password.press('Tab');
    assert.equal(await page.getByRole('button', { name: 'Show password' }).evaluate(element => document.activeElement === element), true);
    await page.keyboard.press('Enter');
    assert.equal(await password.getAttribute('type'), 'text');
    assert.equal(await password.inputValue(), 'fixture-password');
    await page.getByRole('button', { name: 'Hide password' }).click();
    assert.equal(await password.getAttribute('type'), 'password');
    assert.equal(await password.inputValue(), 'fixture-password');
}

async function checkSidebar(page) {
    const sidebar = page.locator('.app-sidebar');
    for (const label of ['Admin Operations', 'Operations Menu']) {
        assert.equal(await sidebar.getByText(label, { exact: true }).evaluate(element => getComputedStyle(element).color), 'rgb(255, 255, 255)');
    }
    const aligned = await sidebar.locator('.sidebar-header').evaluate(header => {
        const logo = header.querySelector('img').getBoundingClientRect();
        const title = header.querySelector('h6');
        const titleBox = title.getBoundingClientRect();
        const subtitle = header.querySelector('small').getBoundingClientRect();
        const lineHeight = Number.parseFloat(getComputedStyle(title).lineHeight);
        return logo.width === 44 && logo.height === 44 && Math.round(titleBox.height / lineHeight) === 2 &&
            Math.abs(logo.top + logo.height / 2 - titleBox.top - titleBox.height / 2) < 1 && subtitle.top >= titleBox.bottom - 1;
    });
    assert.equal(aligned, true);
}

test('admin portal rejects tenant credentials once and never stores a tenant session', {
    skip: !site || !playwright || !chrome, timeout: 45000
}, async t => {
    const { chromium } = require(playwright);
    const browser = await chromium.launch({ executablePath: chrome });
    t.after(() => browser.close());

    async function open({ legacy = false, storedTenant = false } = {}) {
        const page = await browser.newPage();
        page.setDefaultTimeout(8000);
        let loginRequests = 0;
        let googleRequests = 0;
        const supportWrites = [];
        let sends = 0;
        const tenant = { tenant_id: 'tenant-fixture', tenant_name: 'Fixture Tenant', status: 'live', assigned_to: 'admin', assigned_name: 'Fixture Admin', unread: 0 };
        const messages = [{ id: 'history', sender_role: 'assistant', text: 'Earlier tenant assistant response' }];
        await page.addInitScript(storedTenant => {
            if (storedTenant && !sessionStorage.getItem('seeded')) {
                localStorage.setItem('token', 'tenant-token');
                localStorage.setItem('user', JSON.stringify({ id: 'tenant', role: 'admin' }));
                sessionStorage.setItem('seeded', 'true');
            }
            window.sessionWrites = [];
            const { setItem } = Storage.prototype;
            Storage.prototype.setItem = function (key, value) {
                if (this === localStorage && key === 'token') window.sessionWrites.push(value);
                return setItem.call(this, key, value);
            };
        }, storedTenant);
        await page.route('**/*', async route => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin === site) return route.continue();
            if (url.pathname.startsWith('/auth/v1/') || url.pathname === '/api/v1/auth/google') googleRequests++;
            if (url.origin !== deployment) return route.abort();
            const headers = {
                'access-control-allow-origin': site,
                'access-control-allow-methods': 'GET, POST, OPTIONS',
                'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*'
            };
            if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
            const path = url.pathname.replace('/api/v1', '');
            const user = role => ({ id: role, name: role, role });
            if (path === '/auth/login') {
                loginRequests++;
                const body = request.postDataJSON();
                assert.equal(body.audience, 'admin');
                if (body.password !== 'fixture-password') return route.fulfill({ status: 401, headers, json: { message: 'Invalid credentials.' } });
                const isAdmin = body.email === 'admin@example.invalid';
                const role = isAdmin ? 'admin' : 'tenant';
                if (role === 'tenant' && !legacy) {
                    return route.fulfill({ status: 403, headers, json: {
                        success: false, code: 'PORTAL_ACCESS_RESTRICTED', message: 'An administrator account is required.'
                    } });
                }
                return route.fulfill({ headers, json: { success: true, data: { user: user(role), token: role + '-token' } } });
            }
            if (path === '/auth/me') {
                const role = request.headers().authorization === 'Bearer admin-token' ? 'admin' : 'tenant';
                return route.fulfill({ headers, json: { success: true, data: { user: user(role) } } });
            }
            if (path === '/assistant') {
                const question = request.postDataJSON().message;
                if (question === 'fail') return route.abort('connectionrefused');
                if (question === 'empty') return route.fulfill({ headers, json: { success: true, data: {} } });
                sends++;
                return route.fulfill({ headers, json: { success: true, data: { reply: 'Fixture assistant answer' } } });
            }
            if (path === '/support/inbox') {
                return route.fulfill({ headers, json: { success: true, data: [{ ...tenant, last_message: 'Earlier tenant assistant response' }] } });
            }
            if (path === '/support/threads/tenant-fixture/messages') {
                const body = request.postDataJSON();
                supportWrites.push(body);
                if (supportWrites.length === 1) return route.abort('connectionrefused');
                messages.push({ id: 'sent', sender_role: 'admin', sender_id: 'admin', client_id: body.client_id, text: body.message });
            }
            if (path.startsWith('/support/threads/tenant-fixture')) {
                return route.fulfill({ headers, json: { success: true, data: { ...tenant, messages, version: messages.length } } });
            }
            return route.fulfill({ headers, json: { success: true, data: [] } });
        });
        return { page, supportWrites, sends: () => sends, loginRequests: () => loginRequests, googleRequests: () => googleRequests };
    }

    async function submit(page, email) {
        await page.getByLabel('Administrator Email').fill(email);
        await page.locator('#admin-password').fill('fixture-password');
        await page.getByRole('button', { name: 'Sign In to Admin Portal' }).click();
    }
    async function expectRestricted(page) {
        await page.waitForURL('**/login');
        await page.getByText(restricted, { exact: true }).waitFor();
        assert.deepEqual(await page.getByRole('status').allTextContents(), [restricted]);
        assert.deepEqual(await page.evaluate(() => [localStorage.getItem('token'), localStorage.getItem('user'), window.sessionWrites]), [null, null, []]);
        assert.equal(await page.locator('.app-sidebar').count(), 0);
    }

    // Exercise both the server's denial and the frontend safeguard for an older API.
    for (const legacy of [false, true]) {
        const { page } = await open({ legacy });
        await page.goto(site + '/login');
        await submit(page, 'tenant@example.invalid');
        await expectRestricted(page);
        if (!legacy) {
            await submit(page, 'admin@example.invalid');
            await page.waitForURL('**/dashboard');
            await page.getByText('Login successful. Welcome back.', { exact: true }).waitFor();
            assert.equal(await page.evaluate(() => localStorage.getItem('token')), 'admin-token');
        }
        await page.close();
    }

    const { page: restored } = await open({ storedTenant: true });
    await restored.goto(site + '/users');
    await expectRestricted(restored);
    await restored.close();

    const { page, supportWrites, sends, loginRequests, googleRequests } = await open();
    await page.goto(site + '/auth/callback?code=fixture-code');
    await page.waitForURL('**/login');
    await checkPasswordToggle(page);
    assert.equal(loginRequests(), 0);
    assert.equal(googleRequests(), 0);

    await page.getByLabel('Administrator Email').fill('admin@example.invalid');
    await page.getByLabel('Password', { exact: true }).fill('wrong-password');
    await page.getByRole('button', { name: 'Sign In to Admin Portal' }).click();
    await page.getByText('Invalid credentials.', { exact: true }).waitFor();
    await page.getByRole('button', { name: 'Show password' }).click();
    await submit(page, 'admin@example.invalid');
    await page.waitForURL('**/dashboard');
    await checkSidebar(page);
    await page.getByRole('button', { name: 'Open stall leasing assistant' }).click();
    const dialog = page.getByRole('dialog', { name: 'Stall Leasing Assistant' });
    const ask = dialog.getByLabel('Ask about the stall leasing system');
    const sendQuestion = dialog.getByRole('button', { name: 'Send question' });
    for (const [question, message] of [['fail', /Could not connect to chat/], ['empty', /No assistant response/]]) {
        await ask.fill(question);
        await sendQuestion.click();
        await dialog.getByText(message).waitFor();
        assert.equal(await ask.inputValue(), question);
    }
    await ask.fill('Which stalls are available?');
    await sendQuestion.click();
    await dialog.getByRole('log').getByText('Fixture assistant answer', { exact: false }).waitFor();
    assert.equal(sends(), 1);
    await dialog.getByRole('button', { name: 'Tenant inbox' }).click();
    await dialog.getByRole('button', { name: /Fixture Tenant/ }).click();
    const tenantThread = dialog.getByRole('log', { name: 'Conversation messages' });
    await tenantThread.getByText('Earlier tenant assistant response').waitFor();
    // The same browser capability is absent on a plain HTTP LAN address.
    await page.evaluate(() => Object.defineProperty(crypto, 'randomUUID', { value: undefined, configurable: true }));
    const supportDraft = dialog.getByLabel('Message this tenant');
    await supportDraft.fill('Fixture live reply');
    const sendSupport = dialog.getByRole('button', { name: 'Send message to tenant' });
    await sendSupport.click();
    await dialog.getByText(/Could not connect to chat/).waitFor();
    assert.equal(await supportDraft.inputValue(), 'Fixture live reply');
    await sendSupport.click();
    await tenantThread.getByText('Fixture live reply').waitFor();
    assert.equal(supportWrites.length, 2);
    assert.equal(supportWrites[0].client_id, supportWrites[1].client_id);
    await dialog.getByRole('button', { name: 'Assistant', exact: true }).click();
    await dialog.getByRole('log').getByText('Fixture assistant answer', { exact: false }).waitFor();
    await dialog.getByRole('button', { name: 'Close assistant' }).click();
    await page.setViewportSize({ width: 390, height: 820 });
    const sidebar = page.locator('.app-sidebar');
    await page.waitForFunction(() => document.querySelector('.app-sidebar').getBoundingClientRect().right <= 0);
    await page.locator('.top-navbar button.d-lg-none').click();
    await sidebar.locator('.sidebar-header').waitFor();
    await page.waitForFunction(() => document.querySelector('.app-sidebar').getBoundingClientRect().left === 0);
    await checkSidebar(page);
    await sidebar.getByRole('link', { name: 'Billing & Payments' }).click();
    await page.waitForURL('**/payments');
    await page.waitForFunction(() => document.querySelector('.app-sidebar').getBoundingClientRect().right <= 0);
    await page.locator('.top-navbar button.d-lg-none').click();
    await sidebar.getByTitle('Sign Out').click();
    await page.waitForURL('**/login');
    await page.getByText('Logged out successfully.', { exact: true }).waitFor();
    assert.equal(await page.locator('#admin-password').getAttribute('type'), 'password');
    assert.equal(await page.evaluate(() => localStorage.getItem('token')), null);
});

test('Electron admin portal rejects tenant login through its API proxy', {
    skip: !desktop || !electron || !playwright, timeout: 60000
}, async t => {
    const { _electron } = require(playwright);
    const api = createServer(async (req, res) => {
        const send = (body, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
        if (req.url === '/api/v1/auth/login') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            const { audience, email, password } = JSON.parse(Buffer.concat(chunks));
            if (audience !== 'admin') return send({ success: false }, 400);
            if (email === 'admin@example.invalid' && password === 'fixture-password') {
                return send({ success: true, data: { user: { id: 'admin', role: 'admin' }, token: 'admin-token' } });
            }
            return send({ success: false, code: 'PORTAL_ACCESS_RESTRICTED' }, 403);
        }
        if (req.url === '/api/v1/auth/me') {
            const role = req.headers.authorization === 'Bearer admin-token' ? 'admin' : 'tenant';
            return send({ success: true, data: { user: { id: role, role } } });
        }
        if (req.url === '/api/v1/assistant' && req.headers.authorization === 'Bearer admin-token') {
            const chunks = [];
            for await (const chunk of req) chunks.push(chunk);
            if (JSON.parse(Buffer.concat(chunks)).message !== 'Which stalls are available?') return send({ success: false }, 400);
            return send({ success: true, data: { reply: 'Assistant answer through Electron' } });
        }
        return send({ success: true, data: [] });
    });
    api.listen(0, '127.0.0.1');
    await once(api, 'listening');
    t.after(() => new Promise(resolve => api.close(resolve)));
    const fixture = mkdtempSync(join(tmpdir(), 'mr99-desktop-auth-'));
    for (const file of ['main.js', 'preload.js', 'protocol.js', 'settings.js', 'assets', 'renderer']) {
        cpSync(join(desktop, file), join(fixture, file), { recursive: true });
    }
    writeFileSync(join(fixture, 'package.json'), JSON.stringify({ name: 'admin-auth-fixture', main: 'fixture.js', version: '1.0.0' }));
    writeFileSync(join(fixture, 'fixture.js'), `
        const { app, session } = require('electron');
        const { apiOrigin } = require('./settings');
        app.whenReady().then(() => {
            session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*'] },
                (_details, callback) => callback({ cancel: true }));
        });
        const original = globalThis.fetch;
        globalThis.fetch = (input, options) => {
            const url = new URL(input);
            if (url.origin !== apiOrigin) return Promise.reject(new Error('External traffic is blocked in this fixture'));
            return original(new URL(url.pathname + url.search, 'http://127.0.0.1:${api.address().port}'), options);
        };
        require('./main');
    `);
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const app = await _electron.launch({
        executablePath: electron, env,
        args: [fixture, '--user-data-dir=' + join(fixture, 'profile'), '--headless', '--disable-gpu']
    });
    t.after(async () => {
        const deadline = setTimeout(() => app.process().kill(), 3000);
        try { await app.close(); } finally { clearTimeout(deadline); }
    });
    const page = await app.firstWindow();
    page.setDefaultTimeout(8000);
    await page.locator('#admin-email').waitFor();
    await page.goto('mr99://app/auth/callback?code=fixture-code');
    await page.waitForURL('mr99://app/login');
    await checkPasswordToggle(page);
    assert.deepEqual(await page.evaluate(() => Object.keys(window.mr99Desktop)), ['retryConnection']);
    await page.getByLabel('Administrator Email').fill('tenant@example.invalid');
    await page.locator('#admin-password').fill('fixture-password');
    await page.getByRole('button', { name: 'Sign In to Admin Portal' }).click();
    await page.getByText(restricted, { exact: true }).waitFor();
    assert.deepEqual(await page.getByRole('status').allTextContents(), [restricted]);
    assert.equal(await page.evaluate(() => localStorage.getItem('token')), null);
    await page.evaluate(() => localStorage.setItem('token', 'tenant-token'));
    await page.goto('mr99://app/users');
    await page.waitForURL('mr99://app/login');
    await page.getByText(restricted, { exact: true }).waitFor();
    assert.equal(await page.evaluate(() => localStorage.getItem('token')), null);
    assert.equal(await page.locator('.app-sidebar').count(), 0);
    await page.getByLabel('Administrator Email').fill('admin@example.invalid');
    await page.locator('#admin-password').fill('fixture-password');
    await page.getByRole('button', { name: 'Sign In to Admin Portal' }).click();
    await page.waitForURL('mr99://app/dashboard');
    await checkSidebar(page);
    await page.getByRole('button', { name: 'Open stall leasing assistant' }).click();
    await page.getByRole('button', { name: 'Which stalls are available?' }).click();
    await page.getByRole('log').getByText('Assistant answer through Electron', { exact: false }).waitFor();
});
test('administrator contract history retains versions and renews expired download links', {
    skip: !site || !playwright || !chrome, timeout: 30000
}, async t => {
    const { chromium } = require(playwright);
    const browser = await chromium.launch({ executablePath: chrome });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(8000);
    let receivedUploads = 0;
    let downloads = 0;
    const created_at = '2026-12-01T00:00:00Z';
    const versions = [
        { id: 'v2', version: 2, is_current: true, display_filename: 'Amended.pdf', created_at },
        { id: 'v1', version: 1, is_current: false, display_filename: 'Original.pdf', created_at }
    ];
    await page.addInitScript(() => {
        localStorage.setItem('token', 'admin-token');
        localStorage.setItem('user', JSON.stringify({id: 'admin', role: 'admin'}));
    });
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin === site) return route.continue();
        if (url.origin !== deployment) return route.abort();
        const headers = {
            'access-control-allow-origin': site,
            'access-control-allow-methods': 'GET, POST, OPTIONS',
            'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*'
        };
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        const reply = data => route.fulfill({ headers, json: { success: true, data } });
        const path = url.pathname.replace('/api/v1', '');
        if (path === '/auth/me') return reply({ user: { id: 'admin', name: 'Fixture Admin', role: 'admin' } });
        if (path === '/tenants/rental-fixture') return reply({ id: 'rental-fixture', name: 'Fixture Tenant', status: 'active', rent_type: 'monthly' });
        if (path.endsWith('/contract-documents')) return reply(versions);
        if (path.endsWith('/contract-documents/v1')) {
            downloads++;
            return reply({ url: 'https://fixture.supabase.co/storage/v1/object/sign/private/one.pdf', expires_in: downloads === 1 ? -1 : 120, version: 1 });
        }
        if (path.endsWith('/contract-document') && request.method() === 'POST') {
            receivedUploads++;
            assert.match(request.headers()['content-type'], /multipart\/form-data; boundary=/i);
            assert.match(request.postData(), /Signed revision/);
            versions[0].is_current = false;
            versions.unshift({ id: 'v3', version: 3, is_current: true, display_filename: 'Updated.pdf', created_at });
            return reply(versions[0]);
        }
        if (path.endsWith('/summary')) return reply({ total_paid: 0, total_balance: 0 });
        return reply([]);
    });
    await page.goto(site + '/tenants/rental-fixture');
    await page.getByRole('button', { name: 'Contract history' }).click();
    await page.getByRole('button', { name: 'Get version 2 - Current' }).waitFor();
    await page.getByRole('button', { name: 'Get version 1' }).click();
    const link = page.getByRole('link', { name: /Open PDF/ });
    await link.click();
    await page.getByText('The link expired. Request a fresh contract link.').waitFor();
    await page.getByRole('button', { name: 'Get version 1' }).click();
    await link.waitFor();
    assert.match(await link.getAttribute('href'), /^https:\/\/fixture\.supabase\.co\//);
    await page.getByText('Revision reason (optional)').locator('input').fill('Signed revision');
    await page.locator('input[type=file]').setInputFiles({ name: 'Updated.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.7 fixture %%EOF') });
    await page.getByRole('button', { name: 'Get version 3 - Current' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Get version 1' }).count(), 1);
    assert.equal(receivedUploads, 1);
    assert.equal(downloads, 2);
});
