const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
const { randomUUID, randomBytes, createHmac } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { runInNewContext } = require('node:vm');
const { Pool } = require('pg');

function load(file, dependencies) {
    const module = { exports: {} };
    const source = readFileSync(resolve(__dirname, '../src', file), 'utf8');
    runInNewContext(source, {
        module, exports: module.exports, console, process, Buffer,
        require: name => {
            assert.ok(Object.hasOwn(dependencies, name), 'Missing dependency mock: ' + name);
            return dependencies[name];
        }
    }, { filename: file });
    return module.exports;
}

test('OTC migration, API, concurrency, PayMongo races and reporting using disposable PostgreSQL', { skip: !process.env.MR99_OTC_FIXTURE_PORT }, async t => {
    const options = { host: '127.0.0.1', port: Number(process.env.MR99_OTC_FIXTURE_PORT), user: 'mr99_otc_fixture', password: '', ssl: false };
    const database = 'otc_fixture_' + randomBytes(8).toString('hex');
    const bootstrap = new Pool({ ...options, database: 'postgres' });
    try {
        await bootstrap.query(`CREATE DATABASE ${database}`);
        await bootstrap.query(`DO $$ BEGIN
            IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN; END IF;
            IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN; END IF;
        END $$`);
    } finally { await bootstrap.end(); }
    const pg = new Pool({ ...options, database });
    t.after(() => pg.end());
    const transaction = new AsyncLocalStorage();
    const pool = {
        query: (...args) => (transaction.getStore() || pg).query(...args),
        async withTransaction(work) {
            const existing = transaction.getStore();
            if (existing) {
                const savepoint = 's_' + randomBytes(8).toString('hex');
                await existing.query('SAVEPOINT ' + savepoint);
                try {
                    const result = await work(existing);
                    await existing.query('RELEASE SAVEPOINT ' + savepoint);
                    return result;
                } catch (err) {
                    await existing.query('ROLLBACK TO SAVEPOINT ' + savepoint);
                    throw err;
                }
            }
            const client = await pg.connect();
            try {
                await client.query('BEGIN');
                const result = await transaction.run(client, () => work(client));
                await client.query('COMMIT');
                return result;
            } catch (err) {
                await client.query('ROLLBACK');
                throw err;
            } finally { client.release(); }
        }
    };
    await pg.query(`
        CREATE TABLE users(id uuid PRIMARY KEY, name text);
        CREATE TABLE tenants(id uuid PRIMARY KEY, user_id uuid REFERENCES users, name text, email text, phone text, business_name text);
        CREATE TABLE stalls(id uuid PRIMARY KEY, stall_number text, location text, status text DEFAULT 'occupied');
        CREATE TABLE payments(id uuid PRIMARY KEY, tenant_id uuid NOT NULL REFERENCES tenants ON DELETE CASCADE, stall_id uuid REFERENCES stalls,
            amount numeric(12,2) NOT NULL, late_fee numeric(12,2), status text NOT NULL, due_date date,
            billing_period date, billing_type text, description text, reference_number text,
            payment_method text, received_by uuid REFERENCES users, payment_date date, paymongo_checkout_id text,
            paymongo_payment_id text, updated_at timestamptz DEFAULT now(), created_at timestamptz DEFAULT now());
        CREATE UNIQUE INDEX payments_office_receipt_unique ON payments(lower(reference_number)) WHERE status='paid' AND payment_method='cash_office';
        CREATE TABLE notifications(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid REFERENCES users, title text, message text, type text, link text);
        ALTER DEFAULT PRIVILEGES GRANT SELECT ON TABLES TO anon, authenticated;
    `);
    const guide = readFileSync(resolve(__dirname, '../OTC_PAYMENT_SETUP.md'), 'utf8');
    const [preflight, postflight] = Array.from(guide.matchAll(/```sql\r?\n([\s\S]*?)```/g), match => match[1]);
    assert.equal((await pg.query(preflight))[1].rowCount, 0);
    const sql = readFileSync(resolve(__dirname, '../migrations/20261128_otc_payment_requests.sql'), 'utf8');
    await pg.query(sql);
    const cashMigration = readFileSync(resolve(__dirname, '../migrations/20261129_cash_tender_and_change.sql'), 'utf8');
    await pg.query(cashMigration);
    const verification = await pg.query(postflight);
    assert.equal(verification[1].rowCount, 2);
    assert.equal(verification[3].rowCount, 1);
    assert.equal(verification[4].rows[0].inconsistent_completed_requests, '0');
    await pg.query(sql);
    const { rows: [grants] } = await pg.query(`SELECT has_table_privilege('anon','otc_payment_requests','SELECT') AS public_read,
        has_table_privilege('authenticated','otc_provider_conflicts','SELECT') AS auth_read,
        (SELECT bool_and(relrowsecurity) FROM pg_class WHERE relname IN ('otc_payment_requests','otc_provider_conflicts')) AS rls`);
    assert.deepEqual(grants, { public_read: false, auth_read: false, rls: true });

    const [owner, admin, secondAdmin, tenant, stall] = Array.from({ length: 5 }, randomUUID);
    await pg.query("INSERT INTO users VALUES ($1,'Tenant account'),($2,'MR99 cashier'),($3,'Other cashier')", [owner, admin, secondAdmin]);
    await pg.query("INSERT INTO tenants(id,user_id,name) VALUES ($1,$2,'Isolated Merchant')", [tenant, owner]);
    await pg.query("INSERT INTO stalls(id,stall_number,location) VALUES ($1,'MR99-OTC-01','Test area')", [stall]);
    async function invoice(checkout = null, amount = '1000', lateFee = '50') {
        const id = randomUUID();
        await pg.query(`INSERT INTO payments(id,tenant_id,stall_id,amount,late_fee,status,due_date,billing_period,billing_type,paymongo_checkout_id)
            VALUES ($1,$2,$3,$5,$6,'overdue','2026-11-28','2026-11-01','monthly',$4)`, [id, tenant, stall, checkout, amount, lateFee]);
        return id;
    }
    const sessions = new Map();
    const provider = {
        secretKey: 'sk_test_fixture',
        modeAllowed: () => true,
        retrieveCheckoutSession: async id => sessions.get(id),
        expireCheckoutSession: async id => {
            const session = sessions.get(id);
            session.attributes.status = 'expired';
            session.attributes.payment_intent.attributes.status = 'cancelled';
            return session;
        }
    };
    const session = (id, paymentId, status, amount = 105000) => ({
        id, attributes: {
            livemode: false, metadata: { invoice_id: paymentId }, status: status === 'expired' ? 'expired' : 'active',
            payment_intent: { attributes: { status: status === 'expired' ? 'cancelled' : 'awaiting_payment_method' } },
            payments: status === 'expired' || status === 'unpaid' ? [] : [{ id: 'pay_' + id, attributes: { status, currency: 'PHP', amount } }]
        }
    });
    const cashAmounts = require('../src/services/cashAmounts');
    const Payment = load('models/Payment.js', { '../config/database': { pool }, '../services/cashAmounts': cashAmounts });
    const Notification = load('models/Notification.js', { '../config/database': { pool } });
    const common = { '../config/database': { pool }, '../models/Notification': Notification };
    const settlement = load('services/paymentSettlement.js', { ...common, 'node:crypto': require('node:crypto'), './paymongoService': provider });
    const otc = load('services/otcPayments.js', { ...common, 'node:crypto': { randomBytes }, '../models/Payment': Payment,
        './paymongoService': provider, './billingCalendar': require('../src/services/billingCalendar'), './cashAmounts': cashAmounts, './paymentSettlement': settlement });
    const officeController = load('controllers/paymentController.js', {
        '../models/Payment': Payment, '../models/Tenant': {}, '../models/Stall': {},
        '../models/Notification': Notification, '../services/paymongoService': provider, '../services/uploadStorage': {}, '../services/otcPayments': otc
    });
    const accountTotals = () => Payment.getTenantSummary(tenant);
    const create = id => otc.tenantRequest(id, owner, 'create');
    const detail = ref => otc.details(ref);
    const prepare = ref => otc.cash(ref, admin, {}, 'prepare');
    const confirm = (ref, amount = '1050', expected = 105000, by = admin) => otc.cash(ref, by, { amount_received: amount, expected_amount_cents: expected }, 'confirm');

    await t.test('reference generation, owner checks, cancellation and search', async () => {
        const id = await invoice();
        await assert.rejects(otc.tenantRequest(id, randomUUID(), 'create'), { status: 403 });
        const requests = await Promise.all([create(id), create(id)]);
        const [{ reference }] = requests;
        assert.match(reference, /^OTC-\d{8}-[A-F0-9]{8}$/);
        assert.equal(requests[1].reference, reference);
        const tenantController = load('controllers/tenantController.js', {
            '../config/database': { pool },
            '../services/billingCalendar': require('../src/services/billingCalendar'),
            '../models/Tenant': { findById: async () => ({ stall_id: stall }), delete: async id => (await pool.query('DELETE FROM tenants WHERE id=$1', [id])).rowCount > 0 },
            '../models/Stall': { updateStatus: (id, status) => pool.query('UPDATE stalls SET status=$2 WHERE id=$1', [id, status]) }
        });
        const response = { status(code) { this.code = code; return this; }, json() {} };
        await tenantController.deleteTenant({ params: { id: tenant } }, response);
        assert.equal(response.code, 409);
        assert.equal((await pg.query('SELECT status FROM stalls WHERE id=$1', [stall])).rows[0].status, 'occupied');
        await assert.rejects(Payment.recordOfficePayment(id, '1050', 'walk-in-receipt', admin), { status: 409 });
        assert.equal((await accountTotals()).total_paid, '0');
        assert.equal(Number((await accountTotals()).total_balance), 1050);
        for (const search of [reference.toLowerCase(), 'Isolated Merchant', 'MR99-OTC-01']) {
            assert.equal((await otc.list({ search, status: 'awaiting_cash_payment' })).items[0].reference, reference);
        }
        assert.equal((await otc.list({ search: reference, from: '2000-01-01', to: '2000-01-02' })).total, 0);
        await assert.rejects(otc.list({ from: '2026-02-31' }), { status: 400 });
        assert.equal((await otc.tenantRequest(id, owner, 'cancel', reference)).status, 'cancelled');
        assert.equal((await Payment.findById(id)).status, 'overdue');
        await assert.rejects(confirm(reference), { status: 409 });
        const next = await create(id);
        assert.notEqual(next.reference, reference);
        await assert.rejects(otc.tenantRequest(id, owner, 'cancel', reference), { status: 409 });
        await assert.rejects(pg.query("INSERT INTO otc_payment_requests(payment_id,reference,displayed_amount_cents) VALUES ($1,'OTC-20261128-11111111',100)", [id]), { code: '23505' });
    });

    await t.test('current amount, rollback, simultaneous administrators, audit, one receipt and one notification', async () => {
        const id = await invoice();
        const { reference } = await create(id);
        await assert.rejects(confirm(reference), { code: 'OTC_HOLD_ENDED' });
        await prepare(reference);
        await pg.query("UPDATE otc_payment_requests SET cash_hold_until=now()-interval '1 second' WHERE reference=$1", [reference]);
        await assert.rejects(confirm(reference, '2000'), { code: 'OTC_HOLD_ENDED' });
        await prepare(reference);
        await assert.rejects(otc.tenantRequest(id, owner, 'cancel', reference), { status: 409 });
        await assert.rejects(confirm(reference, '49'), { status: 400 });
        assert.equal((await detail(reference)).status, 'awaiting_cash_payment');
        await pg.query('UPDATE payments SET late_fee=75 WHERE id=$1', [id]);
        await assert.rejects(confirm(reference), { code: 'OTC_AMOUNT_CHANGED' });
        await prepare(reference);
        await pg.query(`CREATE FUNCTION reject_fixture_cash() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN IF NEW.status='paid' THEN RAISE EXCEPTION 'fixture forced rollback'; END IF; RETURN NEW; END $$;
            CREATE TRIGGER reject_fixture_cash AFTER UPDATE ON payments FOR EACH ROW EXECUTE FUNCTION reject_fixture_cash()`);
        await assert.rejects(confirm(reference, '1075', 107500), /fixture forced rollback/);
        assert.equal((await detail(reference)).status, 'awaiting_cash_payment');
        assert.equal((await Payment.findById(id)).status, 'overdue');
        await pg.query('DROP TRIGGER reject_fixture_cash ON payments');
        const records = await Promise.all([confirm(reference, '1075', 107500), confirm(reference, '1075', 107500, secondAdmin)]);
        assert.equal(records.filter(result => result.repeated).length, 1);
        assert.ok(records.every(result => result.payment.reference_number === reference));
        assert.ok(records.every(result => result.payment.cash_received_cents === '107500' && result.payment.change_given_cents === '0'));
        assert.equal((await accountTotals()).total_paid, '1075.00');
        const audit = await detail(reference);
        assert.equal(audit.status, 'completed');
        assert.equal(audit.previous_invoice_status, 'overdue');
        assert.equal(audit.confirmed_amount_cents, '107500');
        assert.ok([admin, secondAdmin].includes(audit.confirmed_by));
        assert.ok(audit.confirmed_at instanceof Date);
        assert.equal((await pg.query('SELECT * FROM notifications WHERE link=$1', ['/payments?payment_id=' + id])).rowCount, 1);
        await assert.rejects(create(id), { status: 409 });
        const analytics = await Payment.getAnalyticsReport('monthly', 2026);
        assert.equal(Number(analytics.paymentMethods.find(p => p.method === 'cash_office').total_amount), 1075);
    });

    await t.test('active checkout expires before cash; later signed provider evidence is reconciled once', async () => {
        const checkout = 'cs_fixture_cash';
        const id = await invoice(checkout);
        const { reference } = await create(id);
        await assert.rejects(prepare(reference), { status: 409 });
        sessions.set(checkout, session(checkout, id, 'processing'));
        await assert.rejects(prepare(reference), { status: 409 });
        sessions.set(checkout, session(checkout, id, 'unpaid'));
        assert.ok((await prepare(reference)).request.cash_collection_in_progress);
        assert.equal(sessions.get(checkout).attributes.status, 'expired');
        await confirm(reference);
        sessions.set(checkout, session(checkout, id, 'paid'));
        const secret = 'fixture_webhook';
        const old = process.env.PAYMONGO_WEBHOOK_SECRET;
        process.env.PAYMONGO_WEBHOOK_SECRET = secret;
        try {
            const body = Buffer.from(JSON.stringify({ data: { attributes: { type: 'checkout_session.payment.paid', data: { id: checkout } } } }));
            const stamp = Math.floor(Date.now() / 1000);
            const signature = createHmac('sha256', secret).update(stamp + '.').update(body).digest('hex');
            for (let delivery = 0; delivery < 2; delivery++) {
                const status = await settlement.webhook({ body, get: () => `t=${stamp},te=${signature}` }, { sendStatus: code => code });
                assert.equal(status, 200);
            }
        } finally {
            if (old === undefined) delete process.env.PAYMONGO_WEBHOOK_SECRET;
            else process.env.PAYMONGO_WEBHOOK_SECRET = old;
        }
        assert.equal((await detail(reference)).conflicts.length, 1);
        assert.equal((await Payment.findById(id)).reference_number, reference);
        assert.equal(Number((await accountTotals()).total_paid), 2125);
    });

    await t.test('verified online settlement wins a race with cash confirmation', async () => {
        const checkout = 'cs_fixture_online';
        const id = await invoice(checkout);
        const { reference } = await create(id);
        sessions.set(checkout, session(checkout, id, 'expired'));
        await prepare(reference);
        sessions.set(checkout, session(checkout, id, 'paid'));
        const results = await Promise.allSettled([confirm(reference), settlement.settleInvoice(id, checkout)]);
        assert.equal(results[0].status, 'rejected');
        assert.equal(results[1].status, 'fulfilled');
        assert.equal((await Payment.findById(id)).payment_method, 'paymongo_online');
        assert.equal((await detail(reference)).status, 'cancelled');
        assert.equal(Number((await accountTotals()).total_paid), 3175);
    });

    await t.test('a notification write failure still commits cash settlement', async () => {
        const id = await invoice();
        const { reference } = await create(id);
        await prepare(reference);
        await pg.query('ALTER TABLE notifications ADD CONSTRAINT reject_fixture_notification CHECK (false) NOT VALID');
        try {
            assert.equal((await confirm(reference)).payment.status, 'paid');
            assert.equal((await confirm(reference)).repeated, true);
            assert.equal((await detail(reference)).status, 'completed');
            assert.equal((await pg.query('SELECT * FROM notifications WHERE link=$1', ['/payments?payment_id=' + id])).rowCount, 0);
        } finally { await pg.query('ALTER TABLE notifications DROP CONSTRAINT reject_fixture_notification'); }
    });

    await t.test('cash tender is recorded separately from rent, with exact change and historical compatibility', async () => {
        const id = await invoice(null, '100.00', '3.00');
        const { reference } = await create(id);
        await prepare(reference);
        for (const invalid of ['', '-500', 'abc', '500.001', '1e3', ['500'], null, '103.00abc', '102.99']) {
            await assert.rejects(confirm(reference, invalid, 10300), { status: 400 });
        }
        await assert.rejects(confirm(reference, '500', 10301), { code: 'OTC_AMOUNT_CHANGED' });
        const collections = async () => Number((await Payment.getAnalyticsReport('monthly', 2026)).paymentMethods.find(p => p.method === 'cash_office').total_amount);
        const before = await accountTotals();
        const reportBefore = await collections();
        assert.equal((await Payment.findById(id)).cash_received_cents, null);
        const paid = await otc.cash(reference, admin, { amount_received: '500.00', expected_amount_cents: 10300, change_given_cents: 1 }, 'confirm');
        assert.equal(paid.payment.cash_received_cents, '50000');
        assert.equal(paid.payment.change_given_cents, '39700');
        assert.equal(paid.request.confirmed_amount_cents, '10300');
        const repeated = await confirm(reference, '1000', 10300);
        assert.equal(repeated.repeated, true);
        assert.equal(repeated.payment.change_given_cents, '39700');
        const after = await accountTotals();
        assert.equal(Number(after.total_paid) - Number(before.total_paid), 103);
        assert.equal(Number(before.total_balance) - Number(after.total_balance), 103);
        assert.equal((await collections()) - reportBefore, 103);
        await assert.rejects(pg.query('UPDATE payments SET change_given_cents=1 WHERE id=$1', [id]), { code: '23514' });
        await assert.rejects(pg.query('UPDATE payments SET change_given_cents=NULL WHERE id=$1', [id]), { code: '23514' });

        const walkIn = await invoice(null, '100.10', '3.25');
        const walkInOptions = { expectedAmountCents: 10335 };
        await assert.rejects(Payment.recordOfficePayment(walkIn, '500.01', 'WALK-DECIMAL', admin), { code: 'CASH_AMOUNT_CHANGED' });
        await assert.rejects(Payment.recordOfficePayment(walkIn, '500.01', 'WALK-DECIMAL', admin, { expectedAmountCents: 10330 }), { code: 'CASH_AMOUNT_CHANGED' });
        const walkInPayment = await Payment.recordOfficePayment(walkIn, '500.01', 'WALK-DECIMAL', admin, walkInOptions);
        assert.equal(walkInPayment.cash_received_cents, '50001');
        assert.equal(walkInPayment.change_given_cents, '39666');
        await assert.rejects(Payment.recordOfficePayment(walkIn, '500.01', 'WALK-DECIMAL', admin, walkInOptions), { status: 409 });

        const historical = await invoice();
        await pg.query("UPDATE payments SET status='paid',payment_method='cash_office' WHERE id=$1", [historical]);
        assert.equal((await Payment.findById(historical)).change_given_cents, null);
    });

    await t.test('walk-in resolves only terminal online checkouts and reconciles provider-confirmed payments', async () => {
        const input = { amount_received: '1200', receipt_number: 'WALKIN-01', expected_amount_cents: 105000 };
        const activeId = await invoice('cs_walkin_active');
        sessions.set('cs_walkin_active', session('cs_walkin_active', activeId, 'unpaid'));
        const result = await otc.walkInCash(activeId, admin, input);
        assert.equal(result.payment.payment_method, 'cash_office');
        assert.equal(Number(result.payment.change_given_cents), 15000);
        await assert.rejects(otc.walkInCash(activeId, admin, input), { status: 409 });
        const processingId = await invoice('cs_walkin_processing');
        sessions.set('cs_walkin_processing', session('cs_walkin_processing', processingId, 'processing'));
        await assert.rejects(otc.walkInCash(processingId, admin, input), { status: 409 });
        const missingId = await invoice('cs_walkin_missing');
        await assert.rejects(otc.walkInCash(missingId, admin, input), { status: 409 });
        const paidId = await invoice('cs_walkin_paid');
        sessions.set('cs_walkin_paid', session('cs_walkin_paid', paidId, 'paid'));
        assert.equal((await otc.walkInCash(paidId, admin, input)).reconciledOnline, true);
        assert.equal((await Payment.findById(paidId)).payment_method, 'paymongo_online');
    });

    await t.test('a provider-confirmed event cannot revive a refunded or voided invoice', async () => {
        for (const status of ['refunded', 'voided']) {
            const checkout = 'cs_terminal_' + status;
            const id = await invoice(checkout);
            await pg.query('UPDATE payments SET status=$1 WHERE id=$2', [status, id]);
            sessions.set(checkout, session(checkout, id, 'paid'));
            await assert.rejects(settlement.settleInvoice(id, checkout), { status: 409 });
            assert.equal((await Payment.findById(id)).status, status);
        }
    });

    await t.test('shared web UI scans a reference, confirms cash, prints a receipt and updates reports', { skip: !process.env.MR99_OTC_WEB_DIST }, async () => {
        const controller = load('controllers/otcPaymentController.js', { qrcode: require('qrcode'), '../services/otcPayments': otc, '../config/database': { pool } });
        await require('./fixtures/otcBrowser')({ otc, Payment, controller, officeController, owner, admin, tenant, invoice, pg });
    });
    await t.test('Electron workflow confirms cash through its protocol and renders the receipt as PDF', { skip: !process.env.MR99_OTC_ELECTRON }, async () => {
        const controller = load('controllers/otcPaymentController.js', { qrcode: require('qrcode'), '../services/otcPayments': otc, '../config/database': { pool } });
        await require('./fixtures/otcBrowser')({ otc, Payment, controller, officeController, owner, admin, tenant, invoice, pg }, true);
    });
});
