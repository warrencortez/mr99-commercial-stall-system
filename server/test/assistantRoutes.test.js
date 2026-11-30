const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtemp, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');

test('assistant and live support authenticate, preserve history, and recover from a lookup failure', async t => {
    const scratch = await mkdtemp(join(tmpdir(), 'mr99-assistant-http-'));
    Object.assign(process.env, {
        NODE_ENV: 'test', DEMO_MODE: 'true', DB_HOST: '127.0.0.1', DB_SSL: 'false',
        JWT_SECRET: 'isolated-assistant-route-key', SUPPORT_STORE: 'file', VERCEL: '', NETLIFY: '',
        SUPPORT_CHAT_FILE: join(scratch, 'support.json')
    });
    require('dotenv').config = () => ({});
    const User = require('../src/models/User');
    const Stall = require('../src/models/Stall');
    const { generateToken } = require('../src/config/jwt');
    const user = async (name, role) => {
        const id = await User.create({ name, email: name + '@example.invalid', password: 'fixture-password', role });
        return { id, token: generateToken(id, role) };
    };
    const admin = await user('fixture-admin', 'admin');
    const tenant = await user('fixture-tenant', 'tenant');
    const other = await user('fixture-other', 'tenant');
    await Stall.create({ stall_number: 'ASSISTANT-01', monthly_rent: 1000, status: 'available' });
    const app = express();
    app.use(express.json());
    app.use('/assistant', require('../src/routes/v1/assistantRoutes'));
    app.use('/support', require('../src/routes/v1/supportRoutes'));
    const server = app.listen(0, '127.0.0.1');
    t.after(async () => {
        await new Promise(resolve => server.close(resolve));
        await rm(scratch, { recursive: true, force: true });
    });
    await once(server, 'listening');
    async function request(path, token, body) {
        const res = await fetch('http://127.0.0.1:' + server.address().port + path, {
            method: body ? 'POST' : 'GET',
            headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
            body: body && JSON.stringify(body)
        });
        return { status: res.status, body: await res.json() };
    }
    const question = { message: 'Which stalls are available?' };
    const expired = jwt.sign({ id: tenant.id }, process.env.JWT_SECRET, { expiresIn: -60 });
    for (const token of [null, 'invalid', expired, generateToken(tenant.id, 'tenant', 99)]) {
        assert.equal((await request('/assistant', token, question)).status, 401);
        assert.equal((await request('/support/thread', token)).status, 401);
    }
    for (const actor of [admin, tenant]) {
        const reply = await request('/assistant', actor.token, question);
        assert.equal(reply.status, 200);
        assert.match(reply.body.data.reply, /ASSISTANT-01/);
    }
    assert.equal((await request('/support/inbox', tenant.token)).status, 403);
    assert.equal((await request('/support/threads/' + tenant.id, other.token)).status, 403);

    const original = Stall.findAll;
    Stall.findAll = async () => { throw Object.assign(new Error('Fixture lookup outage'), { code: 'FIXTURE_OUTAGE' }); };
    const send = { ...question, client_id: 'tenant-retry-test' };
    try {
        assert.equal((await request('/assistant', admin.token, question)).status, 503);
        const failed = await request('/support/messages', tenant.token, send);
        assert.equal(failed.status, 503);
        assert.match(failed.body.message, /question was saved/);
        assert.equal(failed.body.data, undefined);
        assert.deepEqual((await request('/support/thread', tenant.token)).body.data.messages.map(m => m.sender_role), ['tenant']);
    } finally {
        Stall.findAll = original;
    }
    const retries = await Promise.all([request('/support/messages', tenant.token, send), request('/support/messages', tenant.token, send)]);
    assert.ok(retries.every(result => result.status === 200));
    const history = (await request('/support/thread?read=true', tenant.token)).body.data;
    assert.deepEqual(history.messages.map(m => m.sender_role), ['tenant', 'assistant']);
    assert.match(history.messages[1].text, /ASSISTANT-01/);
    assert.equal(history.unread, 0);
    assert.deepEqual((await request('/support/thread', other.token)).body.data.messages, []);

    assert.equal((await request('/support/request-agent', tenant.token, {})).status, 200);
    const inbox = await request('/support/inbox', admin.token);
    assert.equal(inbox.body.data.find(thread => thread.tenant_id === tenant.id).status, 'waiting');
    const thread = '/support/threads/' + tenant.id;
    assert.equal((await request(thread + '/claim', admin.token, {})).status, 200);
    assert.equal((await request(thread + '/messages', admin.token, { message: 'Fixture admin reply', client_id: 'admin-reply-test' })).status, 200);
    const updated = (await request('/support/thread', tenant.token)).body.data;
    assert.equal(updated.status, 'live');
    assert.equal(updated.messages.at(-1).text, 'Fixture admin reply');
});
