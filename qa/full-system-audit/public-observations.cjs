const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const root = path.resolve(__dirname, '../..');
const evidence = path.join(__dirname, 'evidence');
fs.mkdirSync(evidence, { recursive: true });
const { Client } = require('../../server/node_modules/pg');
const dotenv = require('../../server/node_modules/dotenv');
const site = 'https://mr99commercial.netlify.app';
const api = 'https://stall-leasing-server.onrender.com';

async function observe(name, url, expected, bodyCheck) {
    const start = performance.now();
    try {
        const response = await fetch(url, { headers: { Origin: site }, signal: AbortSignal.timeout(25000), redirect: 'follow' });
        const ms = Math.round(performance.now() - start);
        const body = await response.text();
        return { name, http: response.status, ms, result: response.status === expected && (!bodyCheck || bodyCheck(body, response)) ? 'PASS' : 'FAIL' };
    } catch (error) { return { name, ms: Math.round(performance.now() - start), result: 'BLOCKED', error: error.cause?.code || error.name }; }
}

async function database() {
    const config = dotenv.parse(fs.readFileSync(path.join(root, 'server/.env')));
    const client = new Client({ host: config.DB_HOST, port: Number(config.DB_PORT || 5432), user: config.DB_USER,
        password: config.DB_PASSWORD, database: config.DB_NAME, ssl: config.DB_SSL === 'true' ? { rejectUnauthorized: false } : false,
        connectionTimeoutMillis: 10000 });
    try {
        await client.connect();
        await client.query('BEGIN READ ONLY');
        await client.query("SET LOCAL statement_timeout = '4s'");
        const schema = await client.query(`SELECT t.relname AS name, t.relrowsecurity AS rls,
            has_table_privilege('anon', t.oid, 'SELECT') AS anon_select,
            has_table_privilege('authenticated', t.oid, 'SELECT') AS authenticated_select
            FROM pg_class t JOIN pg_namespace n ON n.oid=t.relnamespace
            WHERE n.nspname='public' AND t.relkind='r' ORDER BY t.relname`);
        const constraints = await client.query(`SELECT t.relname AS name, c.contype AS type, count(*)::int AS count FROM pg_constraint c
            JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace
            WHERE n.nspname='public' GROUP BY t.relname,c.contype ORDER BY t.relname,c.contype`);
        const indexes = await client.query(`SELECT tablename AS name,count(*)::int AS count FROM pg_indexes
            WHERE schemaname='public' GROUP BY tablename ORDER BY tablename`);
        const columns = await client.query(`SELECT table_name,column_name,data_type,is_nullable FROM information_schema.columns
            WHERE table_schema='public' AND ((table_name='users' AND column_name IN ('auth_version','supabase_user_id')) OR
                (table_name='registration_verifications' AND column_name='verified_at') OR table_name='password_recoveries') ORDER BY 1,2`);
        const checks = {};
        const queries = {
            duplicateEmailGroups: 'SELECT count(*)::int AS total FROM (SELECT lower(email) FROM public.users WHERE email IS NOT NULL GROUP BY lower(email) HAVING count(*)>1) x',
            duplicatePhoneGroups: "SELECT count(*)::int AS total FROM (SELECT phone FROM public.users WHERE nullif(trim(phone),'') IS NOT NULL GROUP BY phone HAVING count(*)>1) x",
            paymentsMissingTenant: 'SELECT count(*)::int AS total FROM public.payments p LEFT JOIN public.tenants t ON t.id=p.tenant_id WHERE p.tenant_id IS NOT NULL AND t.id IS NULL',
            occupiedWithoutActiveTenant: "SELECT count(*)::int AS total FROM public.stalls s WHERE s.status='occupied' AND NOT EXISTS (SELECT 1 FROM public.tenants t WHERE t.stall_id=s.id AND t.status='active')",
            activeTenantsInAvailableStall: "SELECT count(*)::int AS total FROM public.tenants t JOIN public.stalls s ON s.id=t.stall_id WHERE t.status='active' AND s.status='available'",
            negativeInvoiceValues: 'SELECT count(*)::int AS total FROM public.payments WHERE amount<0 OR late_fee<0'
        };
        for (const [name, sql] of Object.entries(queries)) {
            const start = performance.now();
            const result = await client.query(sql);
            checks[name] = { count: result.rows[0].total, ms: Math.round(performance.now() - start) };
        }
        return { connected: true, schema: schema.rows, constraints: constraints.rows, indexes: indexes.rows, columns: columns.rows, checks };
    } catch (error) { return { connected: false, error: error.code || error.name }; }
    finally { await client.query('ROLLBACK').catch(() => {}); await client.end().catch(() => {}); }
}

(async () => {
    const observations = [];
    observations.push(await observe('Netlify login route', `${site}/login`, 200, body => /MR99 Commercial Stall Leasing/.test(body)));
    observations.push(await observe('Render liveness', `${api}/health`, 200, body => JSON.parse(body).success === true));
    observations.push(await observe('Render API health and administrator CORS', `${api}/api/v1/health`, 200,
        (body, response) => JSON.parse(body).success === true && response.headers.get('access-control-allow-origin') === site));
    observations.push(await observe('Render rejects unauthenticated profile request', `${api}/api/v1/auth/me`, 401));
    observations.push(await observe('Payment return fallback page', `${api}/payments/return`, 200, body => /leasehub|com\.leasehub\.tenant/.test(body)));
    const db = await database();
    fs.writeFileSync(path.join(evidence, 'public-observations.json'), JSON.stringify({ observations, db }, null, 2));
    console.log(JSON.stringify({ observations, databaseConnected: db.connected, publicTableCount: db.schema?.length, checks: db.checks }));
})().catch(error => { console.error(error.code || error.name); process.exitCode = 1; });
