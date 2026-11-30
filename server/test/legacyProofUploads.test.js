const test = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { Client } = require('pg');

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAALSURBVBhXY2BABwAAEgABp3qZbgAAAABJRU5ErkJggg==', 'base64');
const jpeg = Buffer.from('/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAMCAgMCAgMDAwMEAwMEBQgFBQQEBQoHBwYIDAoMDAsKCwsNDhIQDQ4RDgsLEBYQERMUFRUVDA8XGBYUGBIUFRT/2wBDAQMEBAUEBQkFBQkUDQsNFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBQUFBT/wAARCAACAAIDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD8qqKKKAP/2Q==', 'base64');
function blankPdf() {
    let source = '%PDF-1.4\n';
    const objects = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] >>'
    ];
    const offsets = objects.map((object, index) => {
        const offset = source.length;
        source += `${index + 1} 0 obj\n${object}\nendobj\n`;
        return offset;
    });
    const xref = source.length;
    source += 'xref\n0 4\n0000000000 65535 f \n';
    for (const offset of offsets) source += `${String(offset).padStart(10, '0')} 00000 n \n`;
    return Buffer.from(source + `trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
}
const supported = [
    ['photo.png', 'image/png', png],
    ['photo.jpeg', 'image/jpeg', jpeg],
    ['proof.pdf', 'application/pdf', blankPdf()]
];

test('legacy proof review and attachment validation use the deployed PostgreSQL schema and HTTP routes', { skip: !process.env.MR99_OTC_FIXTURE_PORT }, async t => {
    const options = {
        host: '127.0.0.1', port: Number(process.env.MR99_OTC_FIXTURE_PORT),
        user: 'mr99_otc_fixture', password: '', ssl: false
    };
    const database = 'proof_fixture_' + randomUUID().replaceAll('-', '');
    const bootstrap = new Client({ ...options, database: 'postgres' });
    await bootstrap.connect();
    try {
        await bootstrap.query(`CREATE DATABASE ${database}`);
        await bootstrap.query(`DO $$ BEGIN
            IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
            IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        END $$`);
    } finally { await bootstrap.end(); }

    const db = new Client({ ...options, database });
    await db.connect();
    t.after(() => db.end());
    await db.query(readFileSync(join(__dirname, '../supabase_schema.sql'), 'utf8'));
    for (const file of ['20261010_vercel_google.sql', '20261125_password_recovery.sql']) {
        await db.query(readFileSync(join(__dirname, '../migrations', file), 'utf8'));
    }
    const { rows: [column] } = await db.query(`SELECT data_type,character_maximum_length FROM information_schema.columns
        WHERE table_schema='public' AND table_name='payments' AND column_name='status'`);
    assert.deepEqual(column, { data_type: 'character varying', character_maximum_length: 50 });
    await assert.rejects(db.query(`PREPARE previous_review AS UPDATE payments SET status=$1,
        payment_date=CASE WHEN $1='paid' THEN CURRENT_DATE ELSE NULL END`), { code: '42P08' });

    require('dotenv').config = () => ({});
    Object.assign(process.env, {
        // This fixture uses a disposable loopback PostgreSQL server without TLS.
        NODE_ENV: 'test', VERCEL: '1', NETLIFY: '', DEMO_MODE: 'false',
        DB_HOST: options.host, DB_PORT: String(options.port), DB_USER: options.user,
        DB_PASSWORD: '', DB_NAME: database, DB_SSL: 'false', JWT_SECRET: 'isolated-legacy-proof-regression'
    });
    const objects = new Map();
    const supabase = require('../src/config/supabase');
    supabase.storage = () => ({ storage: { from: () => ({
        upload: async (object, buffer, options) => { objects.set(object, { buffer, options }); return { error: null }; },
        createSignedUrl: async object => ({ data: { signedUrl: 'https://proof-fixture.invalid/' + object } })
    }) } });
    const app = require('../server');
    const { generateToken } = require('../src/config/jwt');
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise(resolve => server.close(resolve)));
    const base = 'http://127.0.0.1:' + server.address().port + '/api/v1';
    const [tenantId, foreignId, adminId, leaseId, stallId] = Array.from({ length: 5 }, randomUUID);
    await db.query(`INSERT INTO users(id,name,email,password,role) VALUES
        ($1,'Tenant','tenant@example.invalid','unused','tenant'),
        ($2,'Foreign','foreign@example.invalid','unused','tenant'),
        ($3,'Admin','admin@example.invalid','unused','admin')`, [tenantId, foreignId, adminId]);
    await db.query("INSERT INTO stalls(id,stall_number,location,monthly_rent) VALUES ($1,'REGRESSION','Fixture',100)", [stallId]);
    await db.query("INSERT INTO tenants(id,user_id,stall_id,name,status) VALUES ($1,$2,$3,'Tenant','active')", [leaseId, tenantId, stallId]);
    const admin = generateToken(adminId, 'admin', 0);
    const tenant = generateToken(tenantId, 'tenant', 0);
    const foreign = generateToken(foreignId, 'tenant', 0);

    async function request(path, { method = 'GET', token, body, contentType } = {}) {
        const multipart = body instanceof FormData;
        const headers = token ? { Authorization: 'Bearer ' + token } : {};
        if (contentType || (body && !multipart)) headers['Content-Type'] = contentType || 'application/json';
        const response = await fetch(base + path, {
            method, headers, body: multipart || contentType ? body : body && JSON.stringify(body)
        });
        return { status: response.status, body: await response.json() };
    }
    async function bill(status = 'pending_verification', checkout = null) {
        const id = randomUUID();
        await db.query(`INSERT INTO payments(id,tenant_id,stall_id,amount,due_date,status,paymongo_checkout_id)
            VALUES ($1,$2,$3,100,CURRENT_DATE,$4,$5)`, [id, leaseId, stallId, status, checkout]);
        return id;
    }
    function upload(field, [filename, mediaType, bytes]) {
        const form = new FormData();
        form.set('title', 'Fixture attachment');
        form.set('description', 'Test fixture only');
        form.set(field, new Blob([bytes], { type: mediaType }), filename);
        return form;
    }

    await t.test('approval, rejection, permissions, one notification and receipt readback', async () => {
        const id = await bill();
        const path = '/payments/' + id + '/record';
        const attempt = token => request(path, { method: 'PATCH', token, body: upload('proof_image', supported[0]) });
        assert.equal((await attempt()).status, 401);
        assert.equal((await attempt(foreign)).status, 403);
        assert.equal((await attempt(tenant)).status, 400);
        assert.equal(objects.size, 0);
        const results = await Promise.all([1, 2].map(() => request(path, {
            method: 'PATCH', token: admin, body: { payment_method: 'bank_transfer', reference_number: 'FIXTURE-RECEIPT' }
        })));
        assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
        const receipt = await request('/payments/' + id, { token: tenant });
        assert.equal(receipt.status, 200);
        assert.equal(receipt.body.data.status, 'paid');
        assert.equal(receipt.body.data.reference_number, 'FIXTURE-RECEIPT');
        assert.ok(receipt.body.data.payment_date);
        assert.equal((await request('/payments/' + id, { token: foreign })).status, 403);

        const rejected = await bill();
        const rejectRequest = token => request('/payments/' + rejected, { method: 'PUT', token, body: { status: 'unpaid' } });
        assert.equal((await rejectRequest(tenant)).status, 403);
        const changed = await rejectRequest(admin);
        assert.equal(changed.status, 200);
        assert.equal(changed.body.data.status, 'unpaid');
        assert.equal(changed.body.data.payment_date, null);
        for (const blocked of [rejected, await bill('pending_verification', 'cs_fixture_only')]) {
            assert.equal((await request('/payments/' + blocked + '/record', { method: 'PATCH', token: admin, body: {} })).status, 409);
        }
        const notifications = await request('/notifications', { token: tenant });
        assert.equal(notifications.body.data.filter(item => item.type === 'payment_success').length, 1);
    });

    await t.test('both allowed attachment fields accept real PNG, JPEG and PDF bytes', async () => {
        for (const file of supported) {
            const maintenance = await request('/maintenance', { method: 'POST', token: tenant, body: upload('photo', file) });
            assert.equal(maintenance.status, 201, file[0]);
            const ticket = await request('/maintenance/' + maintenance.body.data.id, { token: tenant });
            assert.equal(ticket.status, 200);
            assert.match(ticket.body.data.photo_url, /^https:\/\/proof-fixture\.invalid\/maintenance\//);
            const id = await bill();
            const payment = await request('/payments/' + id + '/record', {
                method: 'PATCH', token: admin, body: upload('proof_image', file)
            });
            assert.equal(payment.status, 200, file[0]);
            const receipt = await request('/payments/' + id, { token: tenant });
            assert.match(receipt.body.data.proof_image, /^https:\/\/proof-fixture\.invalid\/payments\//);
            assert.deepEqual([...objects.values()].at(-1).buffer, file[2]);
        }
    });

    await t.test('unsupported, corrupt, malformed and oversized attachments do not reach storage or settle invoices', async () => {
        const id = await bill();
        const before = objects.size;
        const badChecksum = Buffer.from(png);
        badChecksum[45] ^= 1;
        for (const [path, method, field, token] of [
            ['/maintenance', 'POST', 'photo', tenant],
            ['/payments/' + id + '/record', 'PATCH', 'proof_image', admin]
        ]) {
            const cases = [
                [415, 'UNSUPPORTED_MEDIA_TYPE', upload(field, ['notes.txt', 'text/plain', 'file'])],
                [415, 'UNSUPPORTED_MEDIA_TYPE', upload(field, ['wrong.pdf', 'image/png', png])],
                [400, 'INVALID_ATTACHMENT', upload(field, ['fake.png', 'image/png', 'not an image'])],
                [400, 'INVALID_ATTACHMENT', upload(field, ['truncated.png', 'image/png', png.subarray(0, -12)])],
                [400, 'INVALID_ATTACHMENT', upload(field, ['damaged.png', 'image/png', badChecksum])],
                [400, 'INVALID_ATTACHMENT', upload(field, ['truncated.jpeg', 'image/jpeg', jpeg.subarray(0, -2)])],
                [400, 'INVALID_ATTACHMENT', upload(field, ['truncated.pdf', 'application/pdf', '%PDF-1.4\ntruncated'])],
                [400, 'LIMIT_UNEXPECTED_FILE', upload('other_field', supported[0])],
                [413, 'LIMIT_FILE_SIZE', upload(field, ['large.png', 'image/png', Buffer.alloc(3 * 1024 * 1024 + 1)])],
                [400, 'MALFORMED_MULTIPART', 'malformed', 'multipart/form-data'],
                [400, 'MALFORMED_MULTIPART', '--fixture\r\nContent-Disposition: form-data; name="title"\r\n\r\nmissing closing boundary', 'multipart/form-data; boundary=fixture']
            ];
            for (const [status, code, body, contentType] of cases) {
                const response = await request(path, { method, token, body, contentType });
                assert.equal(response.status, status, `${path} ${code}`);
                assert.equal(response.body.success, false);
                assert.equal(response.body.error_code, code);
                assert.ok(response.body.message);
            }
        }
        assert.equal(objects.size, before);
        assert.equal((await request('/payments/' + id, { token: tenant })).body.data.status, 'pending_verification');
    });
});
