const assert = require('node:assert/strict');
const { once } = require('node:events');
const test = require('node:test');

test('demo maintenance transitions persist and notifications stay with the linked tenant', async t => {
    require('dotenv').config = () => ({});
    for (const key of Object.keys(process.env)) {
        if (/^(DB_|PG[A-Z]|SUPABASE_|PAYMONGO_|NETLIFY$|VERCEL$|DATABASE_URL$)/.test(key)) delete process.env[key];
    }
    Object.assign(process.env, {
        NODE_ENV: 'test',
        DEMO_MODE: 'true',
        DB_HOST: '127.0.0.1',
        JWT_SECRET: 'demo-maintenance-test-fixture',
        UPLOAD_STORAGE: 'supabase'
    });

    const app = require('../server');
    const { generateToken } = require('../src/config/jwt');
    const Maintenance = require('../src/models/Maintenance');
    const Stall = require('../src/models/Stall');
    const Tenant = require('../src/models/Tenant');
    const User = require('../src/models/User');
    const createToken = async (name, role) => {
        const id = await User.create({ name, role, email: name + '@example.invalid', password: 'TestingOnly123!' });
        return { id, token: generateToken(id, role, 0) };
    };
    const [admin, owner, other] = await Promise.all([
        createToken('staff-fixture', 'admin'),
        createToken('owner-fixture', 'tenant'),
        createToken('other-fixture', 'tenant')
    ]);
    const stall = await Stall.create({ stall_number: 'DEMO-MAINT', location: 'Fixture', monthly_rent: 1000 });
    const lease = await Tenant.create({ user_id: owner.id, stall_id: stall, name: 'Owner', status: 'active' });
    await Tenant.create({ user_id: other.id, stall_id: stall, name: 'Other tenant', status: 'inactive' });
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const origin = 'http://127.0.0.1:' + server.address().port + '/api/v1';

    async function request(path, account, method = 'GET', body) {
        const response = await fetch(origin + path, {
            method,
            headers: { Authorization: 'Bearer ' + account.token, 'Content-Type': 'application/json' },
            body: body === undefined ? undefined : JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    }
    const noticesFor = async account => {
        const { status, body } = await request('/notifications', account);
        assert.equal(status, 200);
        return body.data.filter(notice => notice.type === 'maintenance_update');
    };
    const report = await request('/maintenance', owner, 'POST', {
        title: 'Fixture door repair', description: 'Door latch needs replacement', stall_id: stall, priority: 'urgent'
    });
    assert.equal(report.status, 201);
    assert.equal(report.body.data.tenant_id, lease);
    assert.equal(report.body.data.status, 'pending');
    const id = report.body.data.id;
    const detail = '/maintenance/' + id;
    const update = detail + '/status';

    assert.equal((await request(update, owner, 'PATCH', { status: 'completed' })).status, 403);
    assert.equal((await request(detail, other)).status, 403);
    assert.deepEqual((await request('/maintenance', other)).body.data, []);
    assert.equal((await request(update, admin, 'PATCH', { status: 'approved' })).status, 400);

    const started = await request(update, admin, 'PATCH', { status: 'in_progress', assigned_to: 'Fixture technician' });
    assert.equal(started.status, 200);
    assert.equal((await request(detail, owner)).body.data.status, 'in_progress');
    assert.equal(started.body.data.assigned_to, 'Fixture technician');
    assert.equal((await noticesFor(owner)).length, 1);
    assert.deepEqual(await noticesFor(other), []);
    assert.equal((await noticesFor(admin)).length, 1);
    const completed = await request(update, admin, 'PATCH', { status: 'completed', resolution_notes: 'Replaced latch' });
    assert.equal(completed.status, 200);
    assert.equal(completed.body.data.status, 'completed');
    assert.equal(completed.body.data.assigned_to, 'Fixture technician');
    assert.equal(completed.body.data.resolution_notes, 'Replaced latch');
    assert.ok(Date.parse(completed.body.data.updated_at));

    for (const account of [admin, owner]) {
        const read = await request(detail, account);
        assert.equal(read.body.data.status, 'completed');
        assert.equal(read.body.data.resolution_notes, 'Replaced latch');
        assert.deepEqual((await request('/maintenance?status=pending', account)).body.data, []);
        assert.deepEqual((await request('/maintenance?status=completed&priority=urgent', account)).body.data.map(ticket => ticket.id), [id]);
        assert.deepEqual((await request('/maintenance?status=completed&priority=low', account)).body.data, []);
    }
    const stats = (await request('/maintenance/stats', admin)).body.data;
    assert.equal(Number(stats.completed), 1);
    assert.equal(Number(stats.pending), 0);
    assert.equal(Number(stats.urgent), 1);
    assert.equal((await request('/maintenance/stats', owner)).status, 403);

    const notesOnly = await request(update, admin, 'PATCH', { resolution_notes: 'Latch checked again' });
    assert.equal(notesOnly.status, 200);
    assert.equal(notesOnly.body.data.status, 'completed');
    const notifications = await noticesFor(owner);
    assert.equal(notifications.length, 3);
    assert.ok(notifications.some(notice => notice.message.includes('Latch checked again')));
    assert.deepEqual(await noticesFor(other), []);
    assert.equal((await noticesFor(admin)).length, 1);

    const unlinkedLease = await Tenant.create({ stall_id: stall, name: 'Unlinked tenant', email: 'other-fixture@example.invalid' });
    const unlinkedTicket = await Maintenance.create({ tenant_id: unlinkedLease, stall_id: stall, title: 'Unlinked ticket', description: 'Fixture' });
    const cancelled = await request('/maintenance/' + unlinkedTicket + '/status', admin, 'PATCH', { status: 'cancelled' });
    assert.equal(cancelled.status, 200);
    assert.equal(cancelled.body.data.status, 'cancelled');
    assert.deepEqual(await noticesFor(other), []);
    assert.equal((await noticesFor(owner)).length, 3);

    const updateStatus = Maintenance.updateStatus;
    try {
        Maintenance.updateStatus = async () => undefined;
        const missing = await request(update, admin, 'PATCH', { status: 'cancelled' });
        assert.equal(missing.status, 404);
        assert.equal(missing.body.success, false);
        Maintenance.updateStatus = async () => { throw new Error('Fixture database failure'); };
        const failed = await request(update, admin, 'PATCH', { status: 'cancelled' });
        assert.equal(failed.status, 500);
        assert.equal(failed.body.success, false);
    } finally {
        Maintenance.updateStatus = updateStatus;
    }
    assert.equal((await noticesFor(owner)).length, 3);
    assert.equal((await request(detail, owner)).body.data.status, 'completed');
});
