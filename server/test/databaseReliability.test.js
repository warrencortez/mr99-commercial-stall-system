const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { X509Certificate, randomUUID } = require('node:crypto');
const { rootCertificates } = require('node:tls');
const bcrypt = require('bcryptjs');
function database(env = {}, { connectionError, ca } = {}) {
    const calls = [];
    const client = { query: async sql => { calls.push(sql); if (sql.includes('broken')) throw new Error('SQL constraint failure'); return { rows: [], rowCount: 0 }; }, release() { calls.push('release'); } };
    class Pool { async connect() { if (connectionError) throw connectionError; return client; } async query(sql) { return client.query(sql); } }
    const dependencies = { pg: { Pool }, dotenv: { config() {} }, bcryptjs: bcrypt, 'node:fs': { readFileSync: () => ca }, crypto: require('node:crypto'), 'node:async_hooks': require('node:async_hooks') };
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/config/database.js'), 'utf8'), {
        module, exports: module.exports, require: name => dependencies[name], process: { env }, structuredClone,
        console: { log() {}, warn() {} }
    });
    return { ...module.exports, calls };
}
test('database unavailability cannot silently become an in-memory write', async () => {
    const db = database();
    await assert.rejects(db.pool.query('INSERT INTO users VALUES ($1)', ['record']), /Database unavailable/);
});
test('production cannot bypass verified TLS by enabling DEMO_MODE', () => {
    assert.throws(() => database({ NODE_ENV: 'production', DEMO_MODE: 'true' }), /Verified TLS is required/);
});
test('the demo administrator exists only with an explicitly configured non-production password', async () => {
    const password = randomUUID();
    const env = { DEMO_MODE: 'true', NODE_ENV: 'test' };
    const sql = 'SELECT * FROM users WHERE LOWER(email) = LOWER($1) OR phone = $1';
    const email = ['admin@example.invalid'];
    const empty = database(env);
    assert.equal((await empty.pool.query(sql, email)).rowCount, 0);

    const demo = database({ ...env, DEMO_ADMIN_PASSWORD: password });
    const { rows } = await demo.pool.query(sql, email);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].role, 'admin');
    assert.notEqual(rows[0].password, password);
    assert.ok(await bcrypt.compare(password, rows[0].password));

    const disabled = database({ ...env, DEMO_MODE: 'false', DEMO_ADMIN_PASSWORD: password });
    await assert.rejects(disabled.pool.query(sql, email), /Database unavailable/);
});

test('production ignores demo credentials and never falls back after a PostgreSQL failure', async () => {
    const now = Date.now();
    const ca = rootCertificates.find(pem => {
        const cert = new X509Certificate(pem);
        return cert.ca && Date.parse(cert.validFrom) <= now && now < Date.parse(cert.validTo);
    });
    const db = database({
        NODE_ENV: 'production', DB_SSL: 'true', DB_SSL_CA_FILE: 'fixture-ca.pem',
        DEMO_MODE: 'true', DEMO_ADMIN_PASSWORD: randomUUID()
    }, { ca, connectionError: new Error('fixture PostgreSQL failure') });
    assert.equal(await db.testConnection(), false);
    await assert.rejects(db.pool.query('SELECT * FROM users WHERE LOWER(email) = LOWER($1)', ['admin@example.invalid']), /Database unavailable/);
});

test('live SQL errors propagate, and transaction model writes use the same connection and roll back', async () => {
    const db = database();
    assert.equal(await db.testConnection(), true);
    await assert.rejects(db.pool.query('broken query'), /SQL constraint/);
    db.calls.length = 0;
    await assert.rejects(db.pool.withTransaction(async () => { await db.pool.query('first write'); await db.pool.query('broken write'); }), /SQL constraint/);
    assert.deepEqual(db.calls, ['BEGIN', 'first write', 'broken write', 'ROLLBACK', 'release']);
});

test('missing or default JWT secrets cannot silently enable predictable sessions', () => {
    const source = fs.readFileSync(path.join(__dirname, '../src/config/jwt.js'), 'utf8');
    for (const env of [{}, { JWT_SECRET: 'your-super-secret-key-change-this' }, { NODE_ENV: 'production', DEMO_MODE: 'true' }]) {
        assert.throws(() => vm.runInNewContext(source, { require: () => ({}), module: { exports: {} }, process: { env } }), /Configure a private JWT_SECRET/);
    }
});
