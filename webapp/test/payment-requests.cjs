const assert = require('node:assert/strict');
const test = require('node:test');

const site = process.env.MR99_WEB_DEV_URL;
const playwright = process.env.MR99_OTC_PLAYWRIGHT;
const chrome = process.env.MR99_OTC_CHROME;
const networkMessage = 'Cannot connect to the server. Please check your connection and try again.';

// Start Vite with VITE_API_URL=https://mr99-fixture.invalid/api/v1 and use its loopback URL.
test('payment reads cancel quietly in StrictMode and API errors keep their notifications', { skip: !site || !playwright || !chrome, timeout: 30000 }, async t => {
    const { chromium } = require(playwright);
    const browser = await chromium.launch({ executablePath: chrome });
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    page.setDefaultTimeout(10000);
    const logs = [];
    const listRequests = [];
    const held = new Map();
    let holdBilling = false;
    let billingReads = 0;
    let notifyBillingRead;
    const nextBillingRead = () => new Promise(resolve => { notifyBillingRead = resolve; });
    const headers = { 'access-control-allow-origin': site, 'access-control-allow-headers': 'authorization, content-type' };
    const count = search => listRequests.filter(value => value === search).length;
    const release = search => held.get(search)?.();
    const listTable = () => page.getByRole('region', { name: 'Over-the-Counter Payments' });
    const otcButton = () => page.getByRole('button', { name: 'Over-the-Counter Payments', exact: true });

    t.after(async () => {
        for (const resume of held.values()) resume();
        await browser.close();
    });
    page.on('console', message => logs.push(message.text()));
    await page.clock.install();
    await page.addInitScript(() => {
        if (location.pathname !== '/login') localStorage.setItem('token', 'fixture-session');
    });
    await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin === site) return route.continue();
        if (url.origin !== 'https://mr99-fixture.invalid') return route.abort();
        if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        const path = url.pathname.replace(/^\/api\/v1/, '');
        if (path === '/payments') {
            billingReads++;
            const pause = holdBilling ? new Promise(resolve => held.set('billing', resolve)) : null;
            notifyBillingRead?.();
            notifyBillingRead = undefined;
            await pause;
        }
        if (path === '/payments/otc-requests') {
            const search = url.searchParams.get('search') || '';
            listRequests.push(search);
            if (search === 'offline') return route.abort('connectionrefused');
            if (search.startsWith('slow')) await new Promise(resolve => held.set(search, resolve));
            const tenant = search === 'fresh' ? 'Updated Tenant' : search.startsWith('slow') ? 'Stale Tenant' : 'Fixture Tenant';
            const items = [{ id: tenant, reference: 'OTC-20261129-A1B2C3D4', tenant_name: tenant, payable_cents: 10300, status: 'awaiting_cash_payment' }];
            return route.fulfill({ headers, json: { success: true, data: { page: 1, pageSize: 1, total: 2, items } } }).catch(() => {});
        }
        const errorStatus = path.match(/^\/checks\/(\d+)$/);
        if (errorStatus) return route.fulfill({ status: Number(errorStatus[1]), headers, json: { message: 'Fixture response' } });
        if (path === '/checks/timeout') return new Promise(resolve => held.set('timeout', resolve));
        const replies = {
            '/auth/me': { user: { id: 'admin', name: 'Fixture Admin', role: 'admin' } },
            '/payments/stats': {},
            '/payments/billing-status': {},
            '/payments/analytics': { chartData: [], paymentMethods: [], summary: {} }
        };
        return route.fulfill({ headers, json: { success: true, data: replies[path] || [] } });
    });

    async function search(value) {
        await listTable().getByLabel('Reference, tenant or stall').fill(value);
        await listTable().getByRole('button', { name: 'Search', exact: true }).click();
    }
    const waitForQuery = value => page.waitForRequest(request => {
        const url = new URL(request.url());
        return request.method() === 'GET' && url.pathname.endsWith('/payments/otc-requests') && url.searchParams.get('search') === value;
    });
    async function request(path, timeout) {
        return page.evaluate(async ({ path, timeout }) => {
            const { default: api } = await import('/src/api/axiosConfig.js');
            try { await api.get(path, { timeout }); }
            catch (error) { return { code: error.code, status: error.response?.status }; }
        }, { path, timeout });
    }

    await page.goto(site + '/payments');
    await otcButton().click();
    await listTable().getByText('Fixture Tenant', { exact: false }).waitFor();
    assert.equal(count(''), 1, 'StrictMode dispatches one list request for the live mount');
    assert.equal(billingReads, 1, 'StrictMode dispatches one initial billing read');

    const isBillingRead = request => request.method() === 'GET' && new URL(request.url()).pathname === '/api/v1/payments';
    holdBilling = true;
    const polling = nextBillingRead();
    await page.clock.fastForward(5000);
    await polling;
    assert.equal(billingReads, 2);
    await page.clock.fastForward(5000);
    assert.equal(billingReads, 2, 'A polling tick skips the read already in progress');
    holdBilling = false;
    const billingResponse = page.waitForResponse(response => isBillingRead(response.request()));
    release('billing');
    await (await billingResponse).finished();
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
    const nextPoll = nextBillingRead();
    await page.clock.fastForward(5000);
    await nextPoll;
    assert.equal(billingReads, 3, 'Automatic billing polling resumes after the request finishes');

    const slow = waitForQuery('slow-filter');
    await search('slow-filter');
    await slow;
    await listTable().getByText('Loading cash requests…').waitFor();
    assert.equal(await listTable().getByRole('button', { name: 'Next' }).isDisabled(), true);
    await search('slow-filter');
    await search('fresh');
    await listTable().getByText('Updated Tenant', { exact: false }).waitFor();
    release('slow-filter');
    assert.equal(count('slow-filter'), 1, 'A repeated search keeps the current request while it is pending');
    assert.equal(await listTable().getByText('Stale Tenant', { exact: false }).count(), 0);
    assert.equal(await listTable().getByText('Loading cash requests…').count(), 0);
    assert.equal(await listTable().getByRole('button', { name: 'Next' }).isDisabled(), false);

    const closing = waitForQuery('slow-close');
    await search('slow-close');
    await closing;
    await otcButton().click();
    await listTable().waitFor({ state: 'hidden' });
    release('slow-close');
    await otcButton().click();
    await listTable().getByText('Fixture Tenant', { exact: false }).waitFor();

    const leaving = waitForQuery('slow-navigation');
    await search('slow-navigation');
    await leaving;
    await page.getByRole('link', { name: 'Reports & Analytics' }).click();
    await page.waitForURL('**/reports');
    release('slow-navigation');
    await page.getByRole('link', { name: 'Billing & Payments' }).click();
    await otcButton().click();
    await listTable().getByText('Fixture Tenant', { exact: false }).waitFor();
    await page.reload();
    await otcButton().click();
    await listTable().getByText('Fixture Tenant', { exact: false }).waitFor();

    const canceled = await page.evaluate(async () => {
        const { default: api } = await import('/src/api/axiosConfig.js');
        const errors = [{ __CANCEL__: true }, { code: 'ERR_CANCELED' }];
        return Promise.all(errors.map(error => api.get('/checks/canceled', { adapter: () => Promise.reject(error) })
            .then(() => false, rejection => rejection === error)));
    });
    assert.deepEqual(canceled, [true, true]);
    assert.equal(await page.getByText(networkMessage, { exact: true }).count(), 0);
    assert.equal(await listTable().getByRole('alert').count(), 0);
    assert.ok(logs.every(line => !line.includes('[API ERROR') && !line.includes('Error Message:')));

    await search('offline');
    await page.getByText(networkMessage, { exact: true }).waitFor();
    await listTable().getByRole('alert').waitFor();
    assert.ok(logs.some(line => line.includes('[API ERROR NETWORK]')));
    await search('fresh');
    await listTable().getByText('Updated Tenant', { exact: false }).waitFor();
    assert.equal(await listTable().getByRole('alert').count(), 0);

    assert.ok(['ECONNABORTED', 'ETIMEDOUT'].includes((await request('/checks/timeout', 250)).code));
    release('timeout');
    await page.getByText('The request timed out. Please try again.', { exact: true }).waitFor();
    assert.ok(logs.some(line => line.includes('[API ERROR TIMEOUT]')));

    for (const [status, message] of [[400, 'Validation Error'], [403, 'Access Denied'], [404, 'Not Found (404)'], [422, 'Validation Error'], [500, 'Server Error (500)']]) {
        assert.equal((await request('/checks/' + status)).status, status);
        await page.getByText(message + ': Fixture response', { exact: true }).first().waitFor();
    }
    assert.equal((await request('/checks/401')).status, 401);
    await page.getByText('Session Expired: Please log in again to continue.', { exact: true }).waitFor();
    await page.waitForURL('**/login');
    assert.equal(await page.evaluate(() => localStorage.getItem('token')), null);
});

test('StrictMode restores the session once and stall polling drops stale reads', { skip: !site || !playwright || !chrome, timeout: 30000 }, async t => {
    const { chromium } = require(playwright);
    const browser = await chromium.launch({ executablePath: chrome });
    const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
    let authReads = 0;
    const stallReads = [];
    const held = new Map();
    const headers = { 'access-control-allow-origin': site, 'access-control-allow-headers': 'authorization, content-type' };
    t.after(async () => {
        for (const resume of held.values()) resume();
        await browser.close();
    });

    await page.clock.install();
    await page.addInitScript(() => localStorage.setItem('token', 'fixture-session'));
    await page.route('**/*', async route => {
        const request = route.request();
        const url = new URL(request.url());
        if (url.origin === site) return route.continue();
        if (url.origin !== 'https://mr99-fixture.invalid') return route.abort();
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        let data = [];
        if (url.pathname === '/api/v1/auth/me') {
            authReads++;
            data = { user: { id: 'admin', name: 'Fixture Admin', role: 'admin' } };
        }
        if (url.pathname === '/api/v1/stalls') {
            const search = url.searchParams.get('search') || '';
            stallReads.push(search);
            if (search === 'slow') await new Promise(resolve => held.set(search, resolve));
            data = [{ id: search || 'initial', stall_number: search || 'Initial Stall', status: 'available', monthly_rent: 1000 }];
        }
        await route.fulfill({ headers, json: { success: true, data } }).catch(() => {});
    });

    const submitSearch = async search => {
        await page.getByPlaceholder('Search by stall number or location zone...').fill(search);
        await page.getByRole('button', { name: 'Search', exact: true }).click();
    };
    const waitForSearch = search => page.waitForRequest(request => {
        const url = new URL(request.url());
        return request.method() === 'GET' && url.pathname === '/api/v1/stalls' && url.searchParams.get('search') === search;
    });

    await page.goto(site + '/stalls');
    await page.getByText('Initial Stall', { exact: true }).waitFor();
    assert.equal(authReads, 1);
    assert.deepEqual(stallReads, ['']);

    const slow = waitForSearch('slow');
    await submitSearch('slow');
    await slow;
    await page.getByText('Loading commercial stalls...').waitFor();
    await page.clock.fastForward(5000);
    assert.deepEqual(stallReads, ['', 'slow']);

    await submitSearch('Current Stall');
    await page.getByText('Current Stall', { exact: true }).waitFor();
    held.get('slow')?.();
    await page.getByPlaceholder('Search by stall number or location zone...').fill('Unsubmitted draft');
    const poll = waitForSearch('Current Stall');
    await page.clock.fastForward(5000);
    await poll;
    assert.equal(await page.getByText('slow', { exact: true }).count(), 0);
    assert.equal(await page.getByText(networkMessage, { exact: true }).count(), 0);

    await page.getByRole('link', { name: 'Billing & Payments' }).click();
    await page.waitForURL('**/payments');
    await page.getByPlaceholder('Search by stall number or location zone...').waitFor({ state: 'detached' });
    const readsAfterNavigation = stallReads.length;
    await page.clock.fastForward(10000);
    assert.equal(stallReads.length, readsAfterNavigation);
});
