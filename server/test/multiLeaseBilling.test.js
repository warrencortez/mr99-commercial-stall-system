const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { Client } = require('pg');
const { billingPeriod, dateOnly } = require('../src/services/billingCalendar');
const { previewTransition } = require('../src/services/billingTransition');
const { summarizePayments } = require('../src/services/tenantPaymentSummary');

test('daily deadlines and anchored monthly periods are available at the start of each period', () => {
    assert.deepEqual(billingPeriod('2026-12-01', 'daily', '2026-12-01', '2026-12-01', true),
        { due: '2026-12-01', end: '2026-12-01' });
    assert.deepEqual(billingPeriod('2026-12-01', 'monthly', '2026-12-01', '2027-01-01', true),
        { due: '2027-01-01', end: '2027-01-01' });
    assert.equal(billingPeriod('2026-12-01', 'monthly', '2027-01-01', '2027-01-01', true), null);
    assert.equal(billingPeriod('2028-01-31', 'monthly', '2028-01-31', '2028-04-30', true).due, '2028-02-29');
    assert.equal(billingPeriod('2028-01-31', 'monthly', '2028-02-29', '2028-04-30', true).due, '2028-03-31');
    assert.deepEqual(billingPeriod('2027-01-31', 'monthly', '2027-01-31', '2027-02-20', true), { due: '2027-02-20', end: '2027-02-20' });
    assert.deepEqual(billingPeriod('2027-01-31', 'monthly', '2027-02-28', null, false), { due: '2027-02-28', end: null });
});

test('legacy daily transition treats paid and unpaid days as issued and flags gaps', () => {
    const lease = { id: 'lease', stall_id: 'A', status: 'active', contract_start: '2026-12-01', contract_end: '2026-12-31' };
    const schedule = { stall_id: 'A', anchor_date: '2026-12-01', activated_on: '2026-12-01',
        frequency: 'daily', amount: '100', next_billing_date: '2026-12-03' };
    const row = (day, status) => ({ stall_id: 'A', billing_type: 'daily', billing_period: day, due_date: day, status });
    const invoices = [row('2026-12-02', 'paid'), row('2026-12-03', 'unpaid')];
    assert.equal(previewTransition(lease, schedule, invoices, '2026-12-03').transition_date, '2026-12-04');
    assert.match(previewTransition(lease, schedule, invoices.slice(1), '2026-12-03').reason, /gap/);
    assert.match(previewTransition(lease, schedule, [...invoices, invoices[0]], '2026-12-03').reason, /conflicting/);
    assert.equal(previewTransition(lease, null, invoices, '2026-12-03').eligible, false);
    assert.equal(previewTransition({ ...lease, status: 'terminated' }, schedule, invoices, '2026-12-03').eligible, false);
    assert.equal(previewTransition(lease, schedule, invoices, '2027-01-01').eligible, false);
});

test('monthly transition keeps January 31 anchors and bridges the authorized period already underway', () => {
    const lease = { id: 'lease', stall_id: 'A', status: 'active', contract_start: '2028-01-31', contract_end: '2028-04-15' };
    const schedule = { stall_id: 'A', anchor_date: '2028-01-31', activated_on: '2028-01-31',
        frequency: 'monthly', amount: '3000', next_billing_date: '2028-02-29' };
    const plan = previewTransition(lease, schedule, [], '2028-02-02');
    assert.equal(plan.next_uninvoiced_period, '2028-01-31');
    assert.equal(plan.transition_date, '2028-02-29');
    assert.equal(plan.proposed_cursor, '2028-02-29');
    assert.equal(previewTransition(lease, { ...schedule, next_billing_date: '2028-03-01' }, [], '2028-02-02').eligible, false);
    assert.equal(previewTransition({ ...lease, contract_end: '2028-02-20' }, schedule, [], '2028-02-02').eligible, false);
    assert.equal(previewTransition(lease, schedule, [{ stall_id: 'A', billing_type: 'monthly', billing_period: '2028-02-01',
        due_date: '2028-02-28', description: 'Monthly Lease Rent for calendar months' }], '2028-02-02').eligible, false);
});

test('account and stall totals use recorded settlement dates, exact cents and the payable balance', () => {
    const invoice = (status, stall_id, amount, payment_date, extra = {}) =>
        ({ status, stall_id, amount, payment_date, ...extra });
    const result = summarizePayments([
        invoice('paid', 'one', '2500', '2026-11-30'),
        invoice('paid', 'two', '6000', '2026-12-02'),
        invoice('paid', 'three', '4000', '2026-12-01', { cash_received_cents: '500000', change_given_cents: '100000' }),
        invoice('unpaid', 'three', '100', null, { late_fee: '3.01' }),
        invoice('pending_verification', 'one', '24.99'),
        ...['cancelled', 'failed', 'voided', 'refunded'].map(status => invoice(status, 'two', 999, '2026-12-01'))
    ], '2026-12');
    assert.equal(result.total_paid_cents, 1250000);
    assert.equal(result.monthly_paid_cents, 1000000);
    assert.equal(result.outstanding_cents, 12800);
    assert.equal(result.paid_count, 3);
    assert.equal(result.monthly_paid_count, 2);
    assert.equal(result.stalls.find(stall => stall.stall_id === 'three').total_paid_cents, 400000);
});

test('migration and scheduler preserve independent leases, prices, history and due notifications', {
    skip: !process.env.MR99_OTC_FIXTURE_PORT
}, async t => {
    const config = { host: '127.0.0.1', port: Number(process.env.MR99_OTC_FIXTURE_PORT),
        user: 'mr99_otc_fixture', password: '', ssl: false, database: 'postgres' };
    const admin = new Client(config);
    await admin.connect();
    const name = 'multi_stall_' + randomUUID().replaceAll('-', '');
    await admin.query('CREATE DATABASE ' + name);
    const db = new Client({ ...config, database: name });
    await db.connect();
    let closeBillingPool;
    t.after(async () => {
        await closeBillingPool?.();
        await db.end();
        try { await admin.query('DROP DATABASE IF EXISTS ' + name + ' WITH (FORCE)'); }
        finally { await admin.end(); }
    });
    const sql = relative => fs.readFileSync(path.join(__dirname, '..', relative), 'utf8');
    await db.query(sql('supabase_schema.sql'));
    // The worker filters reminders by issuance time, so use the fixture's Manila billing date.
    await db.query("ALTER TABLE payments ALTER COLUMN created_at SET DEFAULT '2026-12-01T00:00:00Z'");
    const createStall = async (label, frequency) => (await db.query(
        "INSERT INTO stalls(stall_number,location,monthly_rent,daily_rent,rent_type) VALUES ($1,'Fixture',2000,100,$2) RETURNING id",
        [label, frequency])).rows[0].id;
    const owner = (await db.query(
        "INSERT INTO users(name,email,password,role) VALUES ('Fixture Tenant','tenant@example.invalid','fixture-only','tenant') RETURNING id")).rows[0].id;
    const daily = await createStall('D-01', 'daily');
    const monthly = await createStall('M-01', 'monthly');
    const legacy = await createStall('L-01', 'daily');
    const legacyMonthlyStall = await createStall('L-02', 'monthly');
    const lease = async (stall, start, end) => (await db.query(`INSERT INTO tenants
        (user_id,stall_id,name,contract_start,contract_end,status) VALUES($1,$2,'Fixture',$3,$4,'active') RETURNING id`,
        [owner, stall, start, end])).rows[0].id;
    const oldLease = await lease(legacy, '2026-12-01', '2026-12-05');
    const legacyMonthly = await lease(legacyMonthlyStall, '2026-11-01', '2027-02-15');
    const historicalStall = await createStall('HISTORICAL-FIXTURE', 'daily');
    const historicalRental = await lease(historicalStall, '2026-10-21', '2027-01-05');
    const conflicting = await lease(legacy, '2026-12-01', '2026-12-05');
    await db.query(sql('migrations/20261128_otc_payment_requests.sql'));
    await db.query(sql('migrations/20261129_cash_tender_and_change.sql'));
    await db.query(`INSERT INTO payments
        (id,tenant_id,stall_id,amount,due_date,status,description,billing_type,billing_period,paymongo_checkout_id)
        VALUES('a111c001-0000-4000-8000-000000000000',$1,$2,17.50,'2026-10-22','unpaid','Synthetic additional fee with ambiguous historical description',NULL,NULL,'cs_fixture_custom'),
              ('a111d001-0000-4000-8000-000000000000',$1,$2,125,'2026-10-22','unpaid','Daily rent','daily','2026-10-22',NULL)`,
        [historicalRental,historicalStall]);
    const historyRows = await db.query(`INSERT INTO payments
        (tenant_id,stall_id,amount,due_date,status,billing_type,billing_period,paymongo_checkout_id)
        VALUES($1,$2,1900,'2026-12-01','paid','monthly','2026-12-01',NULL),
              ($1,$2,2000,'2027-01-01','unpaid','monthly','2027-01-01','cs_fixture_existing')
        RETURNING id`, [legacyMonthly, legacyMonthlyStall]);
    const existing = historyRows.rows.map(row => row.id);
    const preserved = async () => (await db.query('SELECT id,tenant_id,stall_id,amount,due_date,status,billing_type,billing_period,paymongo_checkout_id,late_fee,reference_number,payment_date FROM payments WHERE id=ANY($1::uuid[]) ORDER BY id', [existing])).rows;
    const before = await preserved();
    const readOnlyPreflight = await db.query(sql('BILLING_CUTOVER_PREFLIGHT.sql'));
    assert.ok(readOnlyPreflight.some(result => result.rows.some(row => row.stall_id === legacy && row.active_rentals === '2')));
    const migration = sql('migrations/20261201_multi_stall_billing.sql');
    await assert.rejects(db.query(migration), { code: '23505' });
    await db.query('ROLLBACK');
    assert.equal((await db.query("SELECT to_regclass('rental_documents') AS relation")).rows[0].relation, null);
    await db.query("UPDATE tenants SET status='terminated' WHERE id=$1", [conflicting]);
    await db.query(migration);
    await db.query(migration);
    const historicalDocument = 'storage://contracts/' + legacyMonthly + '/verified-fixture.pdf';
    await db.query('INSERT INTO rental_documents(tenant_id,object_key) VALUES($1,$2)', [legacyMonthly, historicalDocument]);
    const phaseTwo = sql('migrations/20261202_billing_transition_contract_versions.sql');
    const overlap = (await db.query(`INSERT INTO payments
        (tenant_id,stall_id,amount,due_date,status,billing_type,billing_period,billing_period_end)
        VALUES($1,$2,2000,'2026-12-01','unpaid','monthly','2026-11-15','2026-12-01') RETURNING id`,
        [legacyMonthly,legacyMonthlyStall])).rows[0].id;
    assert.ok((await db.query(sql('BILLING_CUTOVER_PREFLIGHT.sql'))).some(result => result.rows.some(row => row.invoice_a === overlap || row.invoice_b === overlap)));
    await assert.rejects(db.query(phaseTwo), { code: '23P01' });
    await db.query('ROLLBACK');
    assert.equal((await db.query("SELECT to_regclass('rental_invoice_coverage') AS relation")).rows[0].relation,null);
    await db.query('DELETE FROM payments WHERE id=$1',[overlap]);
    await db.query(phaseTwo);
    assert.deepEqual((await db.query('SELECT object_key,version,is_current,size_bytes FROM rental_documents WHERE tenant_id=$1', [legacyMonthly])).rows[0],
        { object_key: historicalDocument, version: 1, is_current: true, size_bytes: null });
    const dailyLease = await lease(daily, '2026-12-01', '2026-12-02');
    const monthlyLease = await lease(monthly, '2026-12-01', '2027-01-01');
    await db.query('UPDATE stalls SET daily_rent=999 WHERE id=$1', [daily]);
    await assert.rejects(lease(daily, '2026-12-01', '2026-12-08'), { code: '23505' });
    await assert.rejects(db.query('UPDATE tenants SET stall_id=$1 WHERE id=$2', [legacy, dailyLease]), { code: '23514' });

    Object.assign(process.env, { NODE_ENV: 'test', DEMO_MODE: 'false', DB_HOST: config.host,
        DB_PORT: String(config.port), DB_USER: config.user, DB_PASSWORD: '', DB_NAME: name, DB_SSL: 'false', VERCEL: '1',
        PAYMENT_MODE: 'test', PAYMONGO_SECRET_KEY: 'sk_test_fixture_only',
        PAYMONGO_WEBHOOK_SECRET: 'fixture_webhook',
        PAYMONGO_SUCCESS_URL: 'https://example.invalid/payment-success', PAYMONGO_CANCEL_URL: 'https://example.invalid/payment-cancel' });
    require('dotenv').config = () => ({});
    const database = require('../src/config/database');
    closeBillingPool = database.pool.end;
    assert.equal(await database.testConnection(), true);
    const { runDueBilling } = require('../src/services/recurringBilling');
    const { planTransitions } = require('../src/services/billingTransition');
    const date = '2026-12-01';
    const preview = await planTransitions({ today: date });
    const legacyPlan = preview.find(row => row.rental_id === legacyMonthly);
    assert.equal(legacyPlan.last_invoiced_period, '2026-12-01');
    assert.equal(legacyPlan.proposed_cursor, '2027-02-01');
    assert.equal(legacyPlan.transition_date, '2027-01-01');
    assert.equal(preview.find(row => row.rental_id === oldLease).transition_date, '2026-12-02');
    await assert.rejects(planTransitions({ today: date, apply: true }), /maintenance/);
    process.env.BILLING_MAINTENANCE = 'true';
    try {
        await assert.rejects(database.pool.withTransaction(async () => {
            await planTransitions({ today: date, apply: true });
            throw new Error('Fixture interrupted before outer commit');
        }), /interrupted/);
        assert.equal((await planTransitions({ today: date })).find(row => row.rental_id === legacyMonthly).mode, 'legacy');
        const [paused, applied] = await Promise.all([runDueBilling(date), planTransitions({ today: date, apply: true })]);
        assert.equal(paused.paused, true);
        assert.ok(applied.find(row => row.rental_id === legacyMonthly).eligible);
        assert.equal((await planTransitions({ today: date, apply: true })).find(row => row.rental_id === legacyMonthly).mode, 'planned');
    } finally { delete process.env.BILLING_MAINTENANCE; }
    const morning = new Date('2026-12-01T00:05:00Z');
    const runs = await Promise.all([runDueBilling('2026-12-01', morning), runDueBilling('2026-12-01', morning)]);
    assert.equal(runs.reduce((sum, run) => sum + run.count, 0), 2);
    const first = (await db.query(`SELECT tenant_id,amount,status, due_date::text,billing_period::text FROM payments WHERE tenant_id=ANY($1::uuid[]) ORDER BY due_date`, [[dailyLease, monthlyLease]])).rows;
    assert.deepEqual(first, [
        { tenant_id: dailyLease, amount: '100.00', status: 'unpaid', due_date: '2026-12-01', billing_period: '2026-12-01' },
        { tenant_id: monthlyLease, amount: '2000.00', status: 'unpaid', due_date: '2027-01-01', billing_period: '2026-12-01' }
    ]);
    assert.equal((await db.query("SELECT count(*)::int AS count FROM notifications WHERE event_key LIKE 'invoice:%'")).rows[0].count, 3);
    await db.query("UPDATE payments SET status='paid',payment_date='2026-12-01' WHERE tenant_id=$1", [monthlyLease]);
    await db.query("UPDATE tenants SET status='terminated' WHERE id=$1", [oldLease]);
    await runDueBilling('2026-12-03');
    assert.equal((await db.query('SELECT status FROM tenants WHERE id=$1', [dailyLease])).rows[0].status, 'inactive');
    assert.equal((await db.query('SELECT status FROM tenants WHERE id=$1', [monthlyLease])).rows[0].status, 'active');
    await runDueBilling('2027-01-01');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM payments WHERE tenant_id=$1', [monthlyLease])).rows[0].count, 1);
    assert.equal((await db.query("SELECT count(*)::int AS count FROM payments WHERE tenant_id=$1 AND status='overdue' AND late_fee=3", [dailyLease])).rows[0].count, 2);
    assert.equal((await db.query('SELECT count(*)::int AS count FROM payments WHERE tenant_id=$1', [oldLease])).rows[0].count, 0);
    assert.equal((await db.query("SELECT count(*)::int AS count FROM notifications WHERE user_id <> $1", [owner])).rows[0].count, 0);
    const count = (await db.query("SELECT count(*)::int AS count FROM notifications WHERE event_key LIKE 'invoice:%'")).rows[0].count;
    await runDueBilling('2027-01-01');
    assert.equal((await db.query("SELECT count(*)::int AS count FROM notifications WHERE event_key LIKE 'invoice:%'")).rows[0].count, count);
    assert.deepEqual(await preserved(), before);
    const January = (await db.query("SELECT amount,due_date::text,billing_period::text FROM payments WHERE tenant_id=$1 AND billing_period_end IS NOT NULL", [legacyMonthly])).rows;
    assert.deepEqual(January, [{ amount: '2000.00', due_date: '2027-02-01', billing_period: '2027-01-01' }]);
    await runDueBilling('2027-02-01');
    const { rows: [final] } = await db.query("SELECT id,amount,due_date::text,billing_period_end::text,billing_period_partial FROM payments WHERE tenant_id=$1 AND billing_period_partial", [legacyMonthly]);
    assert.equal(final.amount, '2000.00');
    assert.equal(final.due_date, '2027-02-15');
    assert.equal(final.billing_period_end, '2027-02-15');
    const Payment = require('../src/models/Payment');
    const fixtureCashier = (await db.query("INSERT INTO users(name,email,password,role) VALUES ('Billing fixture','billing@example.invalid','fixture-only','admin') RETURNING id")).rows[0].id;
    await assert.rejects(database.pool.withTransaction(async transaction => {
        const receipt = await Payment.recordOfficePayment(final.id, '2500', 'FINAL-MONTH-FIXTURE', fixtureCashier,
            { expectedAmountCents: 200000, transaction });
        assert.equal(receipt.status, 'paid');
        assert.equal(Number(receipt.change_given_cents), 50000);
        assert.equal(receipt.billing_period_partial, true);
        throw new Error('Fixture early settlement rollback');
    }), /early settlement rollback/);
    await runDueBilling('2027-02-08');
    await runDueBilling('2027-02-14');
    await runDueBilling('2027-02-15');
    assert.equal((await db.query('SELECT status FROM payments WHERE id=$1', [final.id])).rows[0].status, 'unpaid');
    await runDueBilling('2027-02-16');
    assert.deepEqual((await db.query('SELECT status,late_fee FROM payments WHERE id=$1', [final.id])).rows[0],
        { status: 'overdue', late_fee: '60.00' });
    const notices = await db.query('SELECT event_key FROM notifications WHERE link=$1 ORDER BY event_key', ['/payments?payment_id=' + final.id]);
    assert.ok(notices.rows.some(row => row.event_key.endsWith(':monthly-week')));
    assert.ok(notices.rows.some(row => row.event_key.endsWith(':monthly-final')));
    assert.ok(notices.rows.some(row => row.event_key.endsWith(':overdue')));
    const lateReceipt = await Payment.recordOfficePayment(final.id, '2500', 'FINAL-MONTH-FIXTURE', fixtureCashier, { expectedAmountCents: 206000 });
    assert.equal(lateReceipt.status, 'paid');
    assert.equal(Number(lateReceipt.change_given_cents), 44000);
    assert.equal(dateOnly(lateReceipt.billing_period_end), '2027-02-15');
    assert.equal((await db.query('SELECT count(*)::int AS count FROM payments WHERE tenant_id=$1 AND billing_period_partial', [legacyMonthly])).rows[0].count, 1);
    assert.deepEqual(await preserved(), before);
    await assert.rejects(db.query('DELETE FROM tenants WHERE id=$1', [dailyLease]), { code: '23514' });
    await t.test('database rejects identity clearing, historical reassignment and overlapping invoice coverage', async () => {
        const other = (await db.query("INSERT INTO users(name,email,password,role) VALUES('Other fixture','history-owner@example.invalid','fixture-only','tenant') RETURNING id")).rows[0].id;
        for (const [statement, values] of [
            ['UPDATE tenants SET user_id=NULL WHERE id=$1', [legacyMonthly]],
            ['UPDATE tenants SET user_id=$2 WHERE id=$1', [legacyMonthly,other]],
            ['UPDATE tenants SET stall_id=NULL WHERE id=$1', [legacyMonthly]],
            ['UPDATE tenants SET stall_id=$2 WHERE id=$1', [legacyMonthly,daily]],
            ['DELETE FROM tenants WHERE id=$1', [legacyMonthly]],
            ['DELETE FROM users WHERE id=$1', [owner]]
        ]) await assert.rejects(db.query(statement, values), { code: '23514' });
        const draft = (await db.query("INSERT INTO tenants(name,status) VALUES('Unlinked fixture','pending') RETURNING id")).rows[0].id;
        await db.query('UPDATE tenants SET user_id=$2 WHERE id=$1', [draft,other]);
        await assert.rejects(db.query('UPDATE tenants SET user_id=NULL WHERE id=$1', [draft]), { code: '23514' });
        await assert.rejects(db.query(`INSERT INTO payments(tenant_id,stall_id,amount,due_date,status,billing_type,billing_period,billing_period_end)
            VALUES($1,$2,2000,'2026-12-01','unpaid','monthly','2026-11-15','2026-12-01')`, [legacyMonthly,legacyMonthlyStall]), { code:'23P01' });
        await assert.rejects(db.query(`INSERT INTO payments(tenant_id,stall_id,amount,due_date,status)
            VALUES($1,$2,2000,'2027-02-01','unpaid')`, [legacyMonthly,legacyMonthlyStall]), { code:'23514' });
        await assert.rejects(db.query('UPDATE lease_billing_schedules SET amount=2500 WHERE tenant_id=$1', [legacyMonthly]), { code:'23514' });
        await assert.rejects(db.query('DELETE FROM lease_billing_schedules WHERE tenant_id=$1', [legacyMonthly]), { code:'23514' });
        await assert.rejects(db.query('UPDATE payments SET amount=2500 WHERE id=$1', [existing[1]]), { code:'23514' });
    });

    await t.test('monthly and daily application quotes survive advertised price and frequency changes', async () => {
        const { todayManila, nextDue } = require('../src/services/billingCalendar');
        const { review } = require('../src/services/applicationReview');
        const app = require('../src/models/Application');
        for (const [cadence, advertised, updated] of [['monthly','2000.00','daily'],['daily','100.00','monthly']]) {
            const stall = await createStall('QUOTE-' + cadence, cadence);
            const id = await app.create({ user_id: owner, stall_id: stall, full_name:'Fixture', email:'quote@example.invalid',
                phone:'09000000000', business_name:'Fixture' });
            await db.query('UPDATE stalls SET monthly_rent=2500,daily_rent=150,rent_type=$2 WHERE id=$1', [stall,updated]);
            await review(id,'approved',null,fixtureCashier);
            const { rows: [schedule] } = await db.query(`SELECT s.* FROM lease_billing_schedules s
                JOIN tenants t ON t.id=s.tenant_id WHERE t.application_id=$1`, [id]);
            assert.equal(schedule.amount,advertised);
            assert.equal(schedule.frequency,cadence);
            const anchor = todayManila();
            await runDueBilling(anchor);
            await db.query('UPDATE stalls SET monthly_rent=3500,daily_rent=200 WHERE id=$1', [stall]);
            await runDueBilling(nextDue(anchor,cadence,anchor));
            const rows = (await db.query('SELECT DISTINCT amount,billing_type FROM payments WHERE tenant_id=$1', [schedule.tenant_id])).rows;
            assert.deepEqual(rows, [{ amount: advertised, billing_type: cadence }]);
            assert.equal((await db.query('SELECT count(*)::int AS count FROM payments WHERE tenant_id=$1', [schedule.tenant_id])).rows[0].count, 2);
        }
    });

    await t.test('authorized custom bills and owner reconciliation preserve rental and settlement safeguards', async custom => {
        const ownerApproveSql = sql('test/fixtures/reconcileHistoricalCustomBill.sql');
        const { rows: before } = await db.query('SELECT * FROM payments WHERE tenant_id=$1 ORDER BY id', [historicalRental]);
        const beforePlan = (await planTransitions({ today: '2026-10-23' })).find(row => row.rental_id === historicalRental);
        assert.match(beforePlan.reason, /Unmapped/);
        const historical = before.find(row => row.amount === '17.50');
        const dailyHistory = before.find(row => row.amount === '125.00');
        await assert.rejects(db.query("INSERT INTO rental_custom_bills(payment_id,source,authorized_by) VALUES($1,'authorized_create',$2)",
            [historical.id,fixtureCashier]), { code: '23514' });
        await assert.rejects(db.query("INSERT INTO rental_custom_bills(payment_id,source,authorized_by,evidence_ref) VALUES($1,'owner_reconciliation',$2,'fixture')",
            [dailyHistory.id,fixtureCashier]), { code: '23514' });
        const pgBin = process.env.MR99_PHASE166_PSQL;
        if (pgBin) {
            const classify = (...options) => require('node:child_process').spawnSync(pgBin, [
                '-X', '-h', config.host, '-p', String(config.port), '-U', config.user, '-d', name, '-f',
                path.join(__dirname, '../test/fixtures/reconcileHistoricalCustomBill.sql'),
                '-v', 'owner_approver_uuid=' + fixtureCashier, '-v', 'evidence_ref=synthetic-owner-approval', ...options
            ], { encoding:'utf8', env:{...process.env, PGSSLMODE:'disable'} });
            assert.equal(classify().status, 0);
            assert.equal((await db.query('SELECT 1 FROM rental_custom_bills WHERE payment_id=$1', [historical.id])).rowCount, 0);
            assert.equal(classify('-v', 'commit_classification=true').status, 0);
            assert.equal(classify('-v', 'commit_classification=true').status, 0);
        } else {
            await db.query('BEGIN');
            try {
                await db.query("SELECT set_config('mr99.owner_approver',$1,true),set_config('mr99.owner_evidence','synthetic-owner-approval',true)", [fixtureCashier]);
                await db.query(ownerApproveSql.match(/DO \$reconcile\$[\s\S]+?\$reconcile\$;/)[0]);
                await db.query('COMMIT');
            } catch (error) { await db.query('ROLLBACK'); throw error; }
        }
        const afterPlan = (await planTransitions({ today: '2026-10-23' })).find(row => row.rental_id === historicalRental);
        assert.equal(afterPlan.eligible, true);
        assert.equal(afterPlan.proposed_cursor, '2026-10-23');
        assert.deepEqual((await db.query('SELECT * FROM payments WHERE tenant_id=$1 ORDER BY id', [historicalRental])).rows, before);
        assert.equal(summarizePayments(before, '2026-10').outstanding_cents, 14250);
        assert.equal(summarizePayments(before, '2026-10').total_paid_cents, 0);

        const testDailyStall = await createStall('CUSTOM-D', 'daily');
        const testMonthlyStall = await createStall('CUSTOM-M', 'monthly');
        const testDaily = await lease(testDailyStall, '2027-04-01', '2027-04-03');
        const testMonthly = await lease(testMonthlyStall, '2027-04-01', '2027-05-03');
        const cursor = async () => (await db.query('SELECT tenant_id,next_billing_date::text FROM lease_billing_schedules WHERE tenant_id=ANY($1) ORDER BY tenant_id',
            [[testDaily,testMonthly]])).rows;
        const cursorBefore = await cursor();
        process.env.JWT_SECRET = randomUUID() + randomUUID();
        const { generateToken } = require('../src/config/jwt');
        const express = require('express');
        const app = express();
        app.use(express.json());
        app.use('/payments', require('../src/routes/v1/paymentRoutes'));
        const listener = app.listen(0, '127.0.0.1');
        await require('node:events').once(listener, 'listening');
        const request = (suffix, data, actor = fixtureCashier) => fetch('http://127.0.0.1:' + listener.address().port + '/payments' + suffix, {
            method: data == null ? 'GET' : 'POST', body: data == null ? undefined : JSON.stringify(data),
            headers: { Authorization: 'Bearer ' + generateToken(actor, actor === fixtureCashier ? 'admin' : 'tenant'), 'Content-Type':'application/json' }
        });
        const bill = { tenant_id:testDaily, amount:10, due_date:'2027-04-01', description:'Additional tenant fee' };
        try {
            assert.equal((await request('/custom-bills', bill, owner)).status, 403);
            assert.equal((await request('', {...bill, custom_bill:true})).status, 409);
            assert.equal((await request('/custom-bills', {...bill, billing_period:bill.due_date})).status, 400);
            assert.equal((await request('/custom-bills', {...bill, stall_id:testMonthlyStall})).status, 400);
            const dailyRes = await request('/custom-bills', {...bill,status:'paid',paymongo_checkout_id:'cs_untrusted'});
            const monthlyRes = await request('/custom-bills', {...bill,tenant_id:testMonthly,due_date:'2027-05-01'});
            assert.equal(dailyRes.status, 201);
            assert.equal(monthlyRes.status, 201);
            const { data: dailyBill } = await dailyRes.json();
            const { data: monthlyBill } = await monthlyRes.json();
            assert.equal(dailyBill.status, 'unpaid');
            assert.equal(dailyBill.paymongo_checkout_id, null);
            assert.deepEqual(await cursor(), cursorBefore);
            assert.equal((await db.query('SELECT 1 FROM rental_invoice_coverage WHERE payment_id=ANY($1)', [[dailyBill.id,monthlyBill.id]])).rowCount, 0);
            assert.equal((await db.query("SELECT has_table_privilege('authenticated','rental_custom_bills','SELECT') AS allowed")).rows[0].allowed, false);
            await assert.rejects(db.query('UPDATE payments SET billing_type=$2,billing_period=due_date WHERE id=$1', [dailyBill.id,'daily']), { code:'23514' });
            await assert.rejects(db.query("INSERT INTO payments(tenant_id,stall_id,amount,due_date) VALUES($1,$2,10,'2027-04-01')",
                [testDaily,testDailyStall]), { code:'23514' });
            await runDueBilling('2027-04-01');
            await runDueBilling('2027-04-01');
            const { rows: history } = await db.query('SELECT * FROM payments WHERE tenant_id=$1', [testDaily]);
            assert.equal(history.length, 2);
            assert.equal(history.filter(p => p.billing_type === 'daily').length, 1);
            assert.equal(summarizePayments(history, '2027-04').outstanding_cents, 11000);
            assert.equal(summarizePayments(history, '2027-04').total_paid_cents, 0);
            assert.equal((await request('/' + dailyBill.id, null, owner)).status, 200);
            const outsider = (await db.query("INSERT INTO users(name,email,password,role) VALUES ('Other fixture','custom-outsider@example.invalid','fixture-only','tenant') RETURNING id")).rows[0].id;
            assert.equal((await request('/' + dailyBill.id, null, outsider)).status, 403);
            await assert.rejects(Payment.recordOfficePayment(historical.id, '10', 'fixture-blocked', fixtureCashier), { status:409 });

            const provider = require('../src/services/paymongoService');
            const checkout = 'cs_fixture_custom_online';
            const checkoutUrl = 'https://example.invalid/custom-fixture';
            const createCheckout = custom.mock.method(provider, 'createCheckoutSession', async data => {
                assert.equal(data.paymentId, monthlyBill.id);
                assert.equal(data.amount, 10);
                return { checkoutId:checkout, checkoutUrl, referenceNumber:'CUSTOM-ONLINE' };
            });
            const lookup = custom.mock.method(provider, 'retrieveCheckoutSession', async id => {
                assert.equal(id, checkout);
                return { id, attributes:{status:'active',checkout_url:checkoutUrl,payments:[]} };
            });
            const checkoutRoute = '/' + monthlyBill.id + '/paymongo-checkout';
            assert.equal((await request(checkoutRoute, {}, owner)).status, 200);
            const existing = await request(checkoutRoute, {}, owner);
            assert.equal(existing.status, 200);
            assert.equal((await existing.json()).data.checkoutId, checkout);
            assert.equal(createCheckout.mock.callCount(), 1);
            const session = { id:checkout, attributes:{ livemode:false, metadata:{invoice_id:monthlyBill.id},
                payments:[{id:'pay_fixture_custom_online',attributes:{status:'paid',amount:1000,currency:'PHP'}}] } };
            lookup.mock.mockImplementation(async () => session);
            const walkIn = await request('/' + dailyBill.id + '/office-payment', {
                amount_received:'20', expected_amount_cents:1000, receipt_number:'CUSTOM-WALK-IN'
            });
            assert.ok(walkIn.ok);
            const { data: cashReceipt } = await walkIn.json();
            assert.equal(cashReceipt.status, 'paid');
            assert.equal(Number(cashReceipt.cash_received_cents), 2000);
            assert.equal(Number(cashReceipt.change_given_cents), 1000);
            const verifyRoute = '/' + monthlyBill.id + '/verify-paymongo';
            const onlineResponse = await request(verifyRoute, {checkout_id:checkout}, owner);
            assert.equal(onlineResponse.status, 200);
            const { data: online } = await onlineResponse.json();
            assert.equal(online.status, 'paid');
            assert.equal(online.payment_method, 'paymongo_online');
            const retried = await request(verifyRoute, {checkout_id:checkout}, owner);
            assert.equal((await retried.json()).data.reference_number, online.reference_number);
            await assert.rejects(Payment.recordOfficePayment(monthlyBill.id, '10', 'fixture-duplicate', fixtureCashier), { status:409 });
            const { rows: after } = await db.query('SELECT * FROM payments WHERE tenant_id=$1', [testDaily]);
            assert.equal(summarizePayments(after, '2027-04').outstanding_cents, 10000);
            assert.equal(summarizePayments(after, '2027-04').total_paid_cents, 1000);

            const otcBill = await request('/custom-bills', {...bill,tenant_id:testMonthly,due_date:'2027-05-01'});
            assert.equal(otcBill.status, 201);
            const { data: otcInvoice } = await otcBill.json();
            const { tenantRequest, cash } = require('../src/services/otcPayments');
            const { reference } = await tenantRequest(otcInvoice.id, owner, 'create');
            await cash(reference, fixtureCashier, {}, 'prepare');
            const confirmed = await cash(reference, fixtureCashier, { amount_received:'15',expected_amount_cents:1000 }, 'confirm');
            assert.equal(confirmed.payment.amount, '10.00');
            assert.equal(Number(confirmed.payment.change_given_cents), 500);
            assert.equal((await request('/' + otcInvoice.id, null, owner)).status, 200);
        } finally { await new Promise(resolve => listener.close(resolve)); }
    });

    await t.test('immutable contract versions and short links follow the independent rental owner', async () => {
        const outsider = (await db.query("INSERT INTO users(name,email,password,role) VALUES ('Other fixture','other@example.invalid','fixture-only','tenant') RETURNING id")).rows[0].id;
        const cashier = (await db.query("INSERT INTO users(name,email,password,role) VALUES ('Admin fixture','admin@example.invalid','fixture-only','admin') RETURNING id")).rows[0].id;
        process.env.JWT_SECRET = randomUUID() + randomUUID();
        const storage = require('../src/services/uploadStorage');
        const objects = new Set();
        let failUpload = false;
        t.mock.method(storage, 'save', async (file, folder, id, options) => {
            assert.equal(file.mimetype, 'application/pdf');
            assert.equal(options.requirePrivate, true);
            if (failUpload) throw new Error('Fixture upload failed');
            const key = 'storage://' + folder + '/' + id + '/' + options.objectId + '.pdf';
            objects.add(key);
            return key;
        });
        t.mock.method(storage, 'url', async (key, expires, options) => {
            assert.ok(objects.has(key));
            assert.equal(expires, 120);
            assert.equal(options.requirePrivate, true);
            return 'https://storage.example.invalid/fixture.pdf';
        });
        t.mock.method(storage, 'removeNewContract', async key => objects.delete(key));
        const { generateToken } = require('../src/config/jwt');
        const express = require('express');
        const app = express();
        const settlement = require('../src/services/paymentSettlement');
        const provider = require('../src/services/paymongoService');
        const checkouts = new Map();
        checkouts.set('cs_fixture_custom', { id: 'cs_fixture_custom', attributes: { status: 'active', payments: [] } });
        t.mock.method(provider, 'modeAllowed', () => true);
        t.mock.method(provider, 'retrieveCheckoutSession', async id => checkouts.get(id));
        app.post('/fixture-webhook', express.raw({type:'application/json'}), settlement.webhook);
        app.use(express.json());
        app.use('/tenants', require('../src/routes/v1/tenantRoutes'));
        app.use('/payments', require('../src/routes/v1/paymentRoutes'));
        app.use((error, req, res, next) => res.status(error.status || 500).json({ success: false }));
        const listener = app.listen(0, '127.0.0.1');
        await require('node:events').once(listener, 'listening');
        const request = (user, role, body, suffix = '/contract-document', leaseId = dailyLease) => fetch('http://127.0.0.1:' + listener.address().port + '/tenants/' + leaseId + suffix, {
            method: body ? 'POST' : 'GET', body, headers: { Authorization: 'Bearer ' + generateToken(user, role) }
        });
        const pdf = (content = '%PDF-1.7\nFixture\n%%EOF', reason, filename = 'fixture.pdf') => {
            const form = new FormData();
            form.append('document', new Blob([content], { type: 'application/pdf' }), filename);
            if (reason) form.append('revision_reason', reason);
            return form;
        };
        try {
            const { tenantRequest, cash } = require('../src/services/otcPayments');
            const fixtureRental = (await db.query("INSERT INTO tenants(user_id,stall_id,name,status) VALUES($1,$2,'Settlement fixture','pending') RETURNING id", [owner,legacy])).rows[0].id;
            const makeInvoice = async checkout => (await db.query(`INSERT INTO payments(tenant_id,stall_id,amount,due_date,status,paymongo_checkout_id)
                VALUES($1,$2,100,'2027-02-15','unpaid',$3) RETURNING id`, [fixtureRental,legacy,checkout])).rows[0].id;
            const cashInvoice = await makeInvoice(null);
            const reference = (await tenantRequest(cashInvoice,owner,'create')).reference;
            await cash(reference,cashier,{},'prepare');
            const checkoutId = 'cs_fixture_existing';
            const reconciliationId = 'cs_fixture_reconcile';
            const reconciledInvoice = await makeInvoice(reconciliationId);
            const paidSession = (checkout, invoice, amount) => ({ id:checkout, attributes:{ livemode:false, metadata:{invoice_id:invoice},
                payments:[{id:'pay_'+checkout,attributes:{status:'paid',amount,currency:'PHP'}}] } });
            checkouts.set(checkoutId,paidSession(checkoutId,existing[1],200000));
            checkouts.set(reconciliationId,paidSession(reconciliationId,reconciledInvoice,10000));
            process.env.BILLING_MAINTENANCE = 'true';
            process.env.PAYMONGO_WEBHOOK_SECRET = randomUUID();
            const originalProviderKey = provider.secretKey;
            provider.secretKey = 'sk_test_fixture';
            try {
                const disabled = 'http://127.0.0.1:' + listener.address().port + '/payments/generate-bills';
                assert.equal((await fetch(disabled, { method: 'POST' })).status, 401);
                assert.equal((await fetch(disabled, { method: 'POST', headers: { Authorization: 'Bearer ' + generateToken(cashier, 'admin') } })).status, 503);
                const adminHeader = { Authorization:'Bearer ' + generateToken(cashier,'admin'), 'Content-Type':'application/json' };
                const tenantHeader = { Authorization:'Bearer ' + generateToken(owner,'tenant'), 'Content-Type':'application/json' };
                const base = 'http://127.0.0.1:' + listener.address().port;
                const invoice = existing[0];
                for (const [method,route,headers] of [
                    ['POST','/payments/'+invoice+'/paymongo-checkout',tenantHeader],
                    ['POST','/payments/'+invoice+'/otc-request',tenantHeader],
                    ['POST','/payments/otc-requests/OTC-20261201-ABCDEF12/prepare-cash',adminHeader],
                    ['PUT','/tenants/'+legacyMonthly,adminHeader],
                    ['PUT','/payments/'+invoice,adminHeader]
                ]) assert.equal((await fetch(base+route,{method,headers,body:'{}'})).status,503);
                const verified = await fetch(base+'/payments/'+cashInvoice+'/verify-paymongo',{method:'POST',headers:tenantHeader,body:'{}'});
                assert.equal(verified.status,400, 'An invoice without checkout still reaches verification validation');
                const paid = await fetch(base+'/payments/'+existing[1]+'/verify-paymongo',{method:'POST',headers:tenantHeader,body:'{}'});
                assert.equal(paid.status,200);
                assert.equal((await paid.json()).data.status,'paid');
                const cashResponse = await fetch(base+'/payments/otc-requests/'+reference+'/confirm',{method:'POST',headers:adminHeader,
                    body:JSON.stringify({amount_received:120,expected_amount_cents:10000})});
                assert.equal(cashResponse.status,200);
                const event = JSON.stringify({data:{attributes:{type:'checkout_session.payment.paid',data:{id:checkoutId}}}});
                const ts = Math.floor(Date.now()/1000);
                const digest = require('node:crypto').createHmac('sha256',process.env.PAYMONGO_WEBHOOK_SECRET).update(ts+'.'+event).digest('hex');
                const webhook = await fetch(base+'/fixture-webhook',{method:'POST',body:event,
                    headers:{'Content-Type':'application/json','Paymongo-Signature':'t='+ts+',te='+digest}});
                assert.equal(webhook.status,200);
                await settlement.reconcile({throwOnError:true});
                assert.equal((await db.query('SELECT status FROM payments WHERE id=$1',[reconciledInvoice])).rows[0].status,'paid');
            } finally {
                provider.secretKey = originalProviderKey;
                delete process.env.PAYMONGO_WEBHOOK_SECRET;
                delete process.env.BILLING_MAINTENANCE;
            }
            const tenantURL = 'http://127.0.0.1:' + listener.address().port + '/tenants/' + legacyMonthly;
            const patchLease = body => fetch(tenantURL, { method:'PUT', body:JSON.stringify(body),
                headers:{ Authorization:'Bearer ' + generateToken(cashier,'admin'), 'Content-Type':'application/json' } });
            assert.equal((await patchLease({ user_id:null })).status,409);
            assert.equal((await patchLease({ stall_id:null })).status,409);
            assert.equal((await fetch(tenantURL,{method:'DELETE',headers:{Authorization:'Bearer ' + generateToken(cashier,'admin')}})).status,409);
            assert.equal((await request(owner, 'tenant')).status, 404);
            assert.equal((await request(owner, 'tenant', pdf())).status, 403);
            const first = await request(cashier, 'admin', pdf(undefined, 'First signed copy', 'unsafe name!.pdf'));
            assert.equal(first.status, 201);
            const firstDocument = (await first.json()).data;
            assert.equal(firstDocument.display_filename, 'unsafe name_.pdf');
            assert.match(firstDocument.sha256, /^[a-f0-9]{64}$/);
            const parallel = await Promise.all([request(cashier, 'admin', pdf()), request(cashier, 'admin', pdf())]);
            assert.deepEqual(parallel.map(response => response.status), [201, 201]);
            for (const id of [monthlyLease, oldLease]) assert.equal((await request(cashier, 'admin', pdf(), '/contract-document', id)).status, 201);
            const history = await request(owner, 'tenant', null, '/contract-documents');
            const versions = (await history.json()).data;
            assert.deepEqual(versions.map(doc => [doc.version, doc.is_current]), [[3,true],[2,false],[1,false]]);
            assert.equal(versions[2].id, firstDocument.id);
            assert.equal(versions[2].uploaded_by, undefined);
            assert.equal(versions[2].revision_reason, undefined);
            assert.equal(versions[2].object_key, undefined);
            await assert.rejects(db.query('UPDATE rental_documents SET is_current=FALSE WHERE id=$1', [versions[0].id]), { code: '23514' });
            await assert.rejects(db.query(`INSERT INTO rental_documents(id,tenant_id,object_key,version,supersedes_id)
                VALUES($1,$2,$3,4,$1)`, [randomUUID(),dailyLease,'storage://contracts/' + dailyLease + '/self.pdf']), { code:'23514' });
            await assert.rejects(db.query(`INSERT INTO rental_documents(tenant_id,object_key,version,supersedes_id)
                VALUES($1,$2,4,$3)`, [dailyLease,'storage://contracts/' + dailyLease + '/skipped-predecessor.pdf',versions[2].id]), { code:'23514' });
            const otherHistory = await request(owner, 'tenant', null, '/contract-documents', monthlyLease);
            assert.deepEqual((await otherHistory.json()).data.map(doc => doc.version), [1]);
            const path = '/contract-documents/' + firstDocument.id;
            assert.equal((await request(owner, 'tenant', null, path)).status, 200);
            assert.equal((await request(outsider, 'tenant', null, path)).status, 404);
            assert.equal((await request(owner, 'tenant', null, path, monthlyLease)).status, 404);
            assert.equal((await request(cashier, 'admin', pdf('not a PDF'))).status, 400);
            assert.equal((await request(cashier, 'admin', pdf('%PDF-1.7\\n' + 'x'.repeat(3145728) + '%%EOF'))).status, 413);
            failUpload = true;
            assert.equal((await request(cashier, 'admin', pdf())).status, 500);
            failUpload = false;
            await db.query("ALTER TABLE rental_documents ADD CHECK (revision_reason IS DISTINCT FROM 'reject fixture')");
            assert.equal((await request(cashier, 'admin', pdf(undefined, 'reject fixture'))).status, 500);
            assert.equal(objects.size, 5);
            await assert.rejects(db.query("UPDATE rental_documents SET display_filename='changed.pdf' WHERE id=$1", [firstDocument.id]), { code: '23514' });
            assert.equal((await request(outsider, 'tenant')).status, 404);
            const response = await request(owner, 'tenant');
            assert.equal(response.status, 200);
            assert.equal(response.headers.get('cache-control'), 'private, no-store');
            const signed = (await response.json()).data;
            assert.deepEqual(signed, { url: 'https://storage.example.invalid/fixture.pdf', expires_in: 120, version: 3 });
        } finally { listener.close(); }
    });

});
