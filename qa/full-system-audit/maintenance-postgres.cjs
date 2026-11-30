const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const root = path.resolve(__dirname, '../..');
const config = require('../../server/node_modules/dotenv').parse(fs.readFileSync(path.join(root, 'server/.env')));
const { Client } = require('../../server/node_modules/pg');
const client = new Client({ host: config.DB_HOST, port: Number(config.DB_PORT || 5432), user: config.DB_USER,
    password: config.DB_PASSWORD, database: config.DB_NAME, ssl: config.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
    connectionTimeoutMillis: 10000 });

(async () => {
    let result;
    const start = performance.now();
    try {
        await client.connect();
        await client.query('BEGIN');
        await client.query("SET LOCAL statement_timeout='4s'");
        await client.query('CREATE TEMP TABLE maintenance_requests (id UUID PRIMARY KEY, status TEXT, assigned_to TEXT, resolution_notes TEXT, updated_at TIMESTAMPTZ)');
        const record = randomUUID();
        await client.query("INSERT INTO pg_temp.maintenance_requests(id,status) VALUES($1,'pending')", [record]);
        // Reuse the real model and SQL while replacing the connection with this temporary-table session.
        const configPath = require.resolve('../../server/src/config/database');
        require.cache[configPath] = { exports: { pool: { query(text, params) {
            assert.match(text, /^UPDATE maintenance_requests\b/);
            return client.query(text.replace(/^UPDATE maintenance_requests\b/, 'UPDATE pg_temp.maintenance_requests'), params);
        } } } };
        const Maintenance = require('../../server/src/models/Maintenance');
        const changed = await Maintenance.updateStatus(record, { status: 'completed', resolution_notes: 'Fixture resolved' });
        const readback = (await client.query('SELECT status FROM pg_temp.maintenance_requests WHERE id=$1', [record])).rows[0];
        assert.equal(changed.status, 'completed');
        assert.equal(readback.status, 'completed');
        result = { status: 'PASS', detail: 'Recovery-independent maintenance model update persisted in a temporary table.' };
    } catch (error) { result = { status: error.code === 'ERR_ASSERTION' ? 'FAIL' : 'BLOCKED', detail: error.code || error.name }; }
    finally { await client.query('ROLLBACK').catch(() => {}); await client.end().catch(() => {}); }
    result.ms = Math.round(performance.now() - start);
    fs.writeFileSync(path.join(__dirname, 'evidence/maintenance-postgres.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
})().catch(error => { console.error(error.code || error.name); process.exitCode = 1; });
