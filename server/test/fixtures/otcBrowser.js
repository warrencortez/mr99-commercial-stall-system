const assert = require('node:assert/strict');
const { cpSync, existsSync, mkdtempSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { tmpdir } = require('node:os');
const { extname, resolve, sep } = require('node:path');

module.exports = async function testBrowser({ otc, Payment, controller, officeController, owner, admin, tenant, invoice, pg }, desktop = false) {
    const { chromium, _electron } = require(process.env.MR99_OTC_PLAYWRIGHT);
    const origin = desktop ? 'mr99://app' : 'http://mr99-ui.invalid';
    const dist = resolve(desktop ? process.env.MR99_OTC_RENDERER_DIST : process.env.MR99_OTC_WEB_DIST);
    const id = await invoice();
    const walkInId = await invoice(null, '100.00', '2.50');
    const before = await Payment.getTenantSummary(tenant);
    function request(handler, args) {
        return new Promise((resolve, reject) => {
            let status = 200;
            const res = {
                set() {},
                status(code) { status = code; return this; },
                json(data) { resolve({ status, data }); }
            };
            handler(args, res).catch(reject);
        });
    }
    const generated = await request(controller.create, { params: { id }, userId: owner });
    const { reference, qr } = generated.data.data;
    assert.match(qr, /^data:image\/png;base64,/);
    assert.equal(generated.data.data.invoice_status, 'overdue');

    async function apiReply(url, body) {
        const path = url.pathname.replace(/^\/api\/v1/, '');
        const query = Object.fromEntries(url.searchParams);
        const match = path.match(/^\/payments\/otc-requests\/([^/]+)(?:\/(prepare-cash|confirm))?$/);
        if (match) {
            const handler = { 'prepare-cash': controller.prepare, confirm: controller.confirm }[match[2]] || controller.details;
            return request(handler, { params: { reference: match[1] }, userId: admin, body });
        }
        if (path === '/payments/otc-requests') return request(controller.list, { query });
        if (path === '/payments/otc-provider-conflicts') return request(controller.conflicts, {});
        if (path === `/payments/${walkInId}/office-payment`) {
            return request(officeController.recordOfficePayment, { params: { id: walkInId }, body, userId: admin });
        }
        const operations = {
            '/auth/me': () => ({ user: { id: admin, role: 'admin', name: 'MR99 cashier' } }),
            '/payments': () => Payment.findAll(),
            ['/payments/' + id]: () => Payment.findById(id),
            ['/payments/' + walkInId]: () => Payment.findById(walkInId),
            '/payments/stats': () => Payment.getStats(),
            '/payments/analytics': () => Payment.getAnalyticsReport(query.timeframe, Number(query.year)),
            '/payments/billing-status': () => ({}),
            '/notifications/unread-count': () => ({ count: 0 })
        };
        return { status: 200, data: { success: true, data: await operations[path]?.() || [] } };
    }
    let browser, electron, localApi;
    try {
        let page;
        if (desktop) {
            localApi = createServer(async (req, res) => {
                try {
                    const parts = [];
                    for await (const part of req) parts.push(part);
                    const result = await apiReply(new URL(req.url, 'http://127.0.0.1'), parts.length ? JSON.parse(Buffer.concat(parts)) : null);
                    res.writeHead(result.status, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify(result.data));
                } catch {
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ success: false, message: 'Isolated fixture failed.' }));
                }
            });
            await new Promise((resolve, reject) => {
                localApi.once('error', reject);
                localApi.listen(0, '127.0.0.1', resolve);
            });
            const appDir = mkdtempSync(resolve(tmpdir(), 'mr99-otc-electron-'));
            const desktopSource = resolve(__dirname, '../../../desktopapp');
            for (const file of ['main.js', 'preload.js', 'settings.js', 'protocol.js', 'assets']) {
                cpSync(resolve(desktopSource, file), resolve(appDir, file), { recursive: true });
            }
            cpSync(dist, resolve(appDir, 'renderer'), { recursive: true });
            writeFileSync(resolve(appDir, 'renderer/desktop-runtime.json'), JSON.stringify({ supabaseOrigin: 'https://fixture.supabase.co' }));
            writeFileSync(resolve(appDir, 'package.json'), JSON.stringify({ name: 'mr99-otc-test', main: 'fixture.js', version: '1.0.0' }));
            writeFileSync(resolve(appDir, 'fixture.js'), `
                const { apiOrigin } = require('./settings');
                const original = globalThis.fetch;
                globalThis.fetch = (value, options) => {
                    const url = new URL(value);
                    if (url.origin !== apiOrigin) return Promise.reject(new Error('Fixture blocks network access'));
                    return original(new URL(url.pathname + url.search, 'http://127.0.0.1:${localApi.address().port}'), options);
                };
                require('./main');
            `);
            const env = { ...process.env };
            delete env.ELECTRON_RUN_AS_NODE;
            electron = await _electron.launch({
                executablePath: process.env.MR99_OTC_ELECTRON, env,
                args: [appDir, `--user-data-dir=${resolve(appDir, 'profile')}`, '--headless', '--disable-gpu']
            });
            page = await electron.firstWindow();
            await page.route(/^https?:\/\//, route => route.abort());
            await page.locator('#admin-email').waitFor({ timeout: 15000 });
        } else {
            browser = await chromium.launch({ executablePath: process.env.MR99_OTC_CHROME });
            page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
            await page.route('**/*', async route => {
                const url = new URL(route.request().url());
                if (url.origin === origin) {
                    const asset = resolve(dist, '.' + url.pathname);
                    if (asset.startsWith(dist + sep) && extname(asset) && existsSync(asset)) return route.fulfill({ path: asset });
                    return route.fulfill({ path: resolve(dist, 'index.html') });
                }
                if (url.origin !== 'https://mr99-fixture.invalid') return route.abort();
                const headers = { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'authorization, content-type' };
                if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
                const result = await apiReply(url, route.request().postDataJSON());
                return route.fulfill({ status: result.status, headers, json: result.data });
            });
        }
        page.setDefaultTimeout(10000);
        await page.addInitScript(() => {
            localStorage.setItem('token', 'fixture-session');
            window.print = () => { window.fixturePrinted = true; };
        });
        await page.goto(origin + '/payments');
        await page.getByRole('button', { name: 'Over-the-Counter Payments' }).click();
        await page.getByLabel('Reference, tenant or stall').fill(reference.toLowerCase());
        await page.getByLabel('Reference, tenant or stall').press('Enter');
        await page.getByRole('dialog', { name: 'Cash Payment Details' }).waitFor();
        await page.getByRole('button', { name: 'Prepare Cash Payment' }).click();
        await page.getByText('Confirm this payment only after receiving the full cash amount from the tenant.').waitFor();
        const tender = page.getByLabel('Actual amount received');
        const confirm = page.getByRole('button', { name: 'Confirm Cash Payment' });
        for (const value of ['', '-1', 'abc', '1049', '1050.001']) {
            await tender.fill(value);
            assert.equal(await confirm.isDisabled(), true);
            if (value === '1049') await page.getByRole('alert').filter({ hasText: 'Insufficient cash' }).waitFor();
        }
        await page.getByRole('button', { name: 'Exact Amount' }).click();
        await page.locator('#otc-amount-summary').getByText('₱0.00', { exact: true }).waitFor();
        await pg.query('UPDATE payments SET late_fee=55 WHERE id=$1', [id]);
        await page.getByLabel('Actual amount received').fill('1050');
        await page.getByRole('button', { name: 'Confirm Cash Payment' }).click();
        await page.getByRole('alert').filter({ hasText: 'invoice amount changed' }).waitFor();
        await page.getByRole('button', { name: 'Prepare Cash Payment' }).click();
        await page.getByText('The amount has changed since the reference was issued.', { exact: false }).waitFor();
        await tender.fill('2000.05');
        await page.locator('#otc-amount-summary').getByText('₱945.05', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Confirm Cash Payment' }).click();
        await page.getByText('Official Digital Receipt & Verification').waitFor();
        await page.getByText('VERIFIED & SETTLED').waitFor();
        await page.locator('.otc-receipt-paper').getByText('₱945.05', { exact: true }).waitFor();
        await page.locator('.otc-receipt-paper').getByText('₱2,000.05', { exact: true }).waitFor();
        await page.getByRole('button', { name: 'Print Official Receipt' }).click();
        assert.equal(await page.evaluate(() => window.fixturePrinted), true);
        await page.emulateMedia({ media: 'print' });
        assert.equal(await page.locator('.otc-receipt-paper').getByText(reference, { exact: true }).first().isVisible(), true);
        assert.equal(await page.getByRole('heading', { name: 'Over-the-Counter Payments' }).isVisible(), false);
        if (electron) {
            const header = await electron.evaluate(async ({ BrowserWindow }) => {
                const win = BrowserWindow.getAllWindows()[0];
                if (!win.webContents.getURL().startsWith('mr99://app/')) throw new Error('Wrong window');
                return (await win.webContents.printToPDF({ printBackground: true })).subarray(0, 5).toString();
            });
            assert.equal(header, '%PDF-');
        }
        await page.emulateMedia({ media: 'screen' });
        assert.equal((await otc.tenantRequest(id, owner, 'read')).status, 'completed');
        const after = await Payment.getTenantSummary(tenant);
        assert.equal(Number(after.total_paid) - Number(before.total_paid), 1055);
        assert.equal(Number(before.total_balance) - Number(after.total_balance), 1050);
        assert.equal((await request(controller.confirm, {
            params: { reference }, userId: admin, body: { expected_amount_cents: 105500, amount_received: 1055 }
        })).data.data.repeated, true);
        await page.getByRole('button', { name: 'Close Receipt' }).click();
        await page.getByRole('button', { name: 'Record Walk-in Payment' }).click();
        await page.getByLabel('Outstanding invoice').selectOption(walkInId);
        await page.getByLabel('Office receipt number').fill(`WALK-FIXTURE-${walkInId.slice(0, 8)}`);
        const walkIn = page.getByRole('dialog', { name: 'Record walk-in payment' });
        await walkIn.getByRole('button', { name: '₱500.00', exact: true }).click();
        await pg.query('UPDATE payments SET late_fee=3 WHERE id=$1', [walkInId]);
        await walkIn.getByRole('button', { name: 'Confirm Cash Received' }).click();
        await page.locator('#office-amount-summary').getByText('₱103.00', { exact: true }).waitFor();
        assert.equal(await walkIn.getByRole('button', { name: 'Confirm Cash Received' }).isDisabled(), true);
        await walkIn.getByRole('button', { name: '₱500.00', exact: true }).click();
        await page.locator('#office-amount-summary').getByText('₱397.00', { exact: true }).waitFor();
        await walkIn.getByRole('button', { name: 'Confirm Cash Received' }).click();
        const receipt = page.locator('.otc-receipt-paper');
        await receipt.getByText('₱103.00', { exact: true }).waitFor();
        await receipt.getByText('₱500.00', { exact: true }).waitFor();
        await receipt.getByText('₱397.00', { exact: true }).waitFor();
        assert.equal(Number((await Payment.getTenantSummary(tenant)).total_paid) - Number(after.total_paid), 103);
        await page.goto(origin + '/reports');
        await page.getByText('Cash Collections', { exact: true }).waitFor();
        await page.getByLabel('Payment method').selectOption('cash');
        await page.getByText('Over-the-Counter / Cash', { exact: true }).last().waitFor();
    } finally {
        if (browser) await browser.close();
        if (electron) await electron.close();
        if (localApi) await new Promise(resolve => localApi.close(resolve));
    }
};
