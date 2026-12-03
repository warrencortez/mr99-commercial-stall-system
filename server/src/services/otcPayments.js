const { randomBytes } = require('node:crypto');
const { pool } = require('../config/database');
const Payment = require('../models/Payment');
const Notification = require('../models/Notification');
const provider = require('./paymongoService');
const { todayManila, validDate } = require('./billingCalendar');
const { invoiceCentavos: cents, toCentavos } = require('./cashAmounts');

const awaiting = 'awaiting_cash_payment';
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const referencePattern = /^OTC-\d{8}-[A-F0-9]{8}$/;
const columns = `r.id,r.payment_id,r.reference,r.status,r.displayed_amount_cents,r.confirmed_amount_cents,r.previous_invoice_status,
    r.created_at,r.cancelled_at,r.confirmed_at,r.confirmed_by,r.cash_hold_until,
    COALESCE(r.cash_hold_until > clock_timestamp(), false) AS cash_collection_in_progress,
    p.status AS invoice_status,p.amount,p.late_fee,p.due_date,p.billing_period,p.billing_type,p.description,
    CASE WHEN r.status='completed' THEN p.reference_number END AS receipt_number,
    (p.paymongo_checkout_id IS NOT NULL) AS has_checkout,
    t.name AS tenant_name,s.stall_number,u.name AS confirmed_by_name`;
const joins = `FROM otc_payment_requests r JOIN payments p ON p.id=r.payment_id
    JOIN tenants t ON t.id=p.tenant_id LEFT JOIN stalls s ON s.id=p.stall_id LEFT JOIN users u ON u.id=r.confirmed_by`;
const withTotal = row => row && ({ ...row, payable_cents: cents(row) });
const fail = (status, message, code) => { throw Object.assign(new Error(message), { status, code }); };

function reference(value) {
    const result = typeof value === 'string' ? value.trim().toUpperCase() : '';
    if (!referencePattern.test(result)) fail(400, 'Enter a valid OTC payment reference.');
    return result;
}

async function lockedInvoice(db, id) {
    if (!uuid.test(id)) fail(400, 'Invalid invoice ID.');
    const { rows: [invoice] } = await db.query(`SELECT p.*, t.user_id AS owner_id FROM payments p
        JOIN tenants t ON t.id=p.tenant_id WHERE p.id=$1 FOR UPDATE OF p,t`, [id]);
    if (!invoice) fail(404, 'Invoice not found.');
    return invoice;
}

function requireOutstanding(invoice) {
    if (!['unpaid', 'overdue'].includes(invoice.status)) fail(409, 'This invoice is already paid or cannot be settled in cash.');
    if (!Number.isSafeInteger(cents(invoice)) || cents(invoice) < 1) fail(409, 'This invoice has no valid payable balance.');
}

async function details(ref, db = pool) {
    const { rows: [row] } = await db.query(`SELECT ${columns} ${joins} WHERE r.reference=$1`, [reference(ref)]);
    if (!row) fail(404, 'OTC payment reference not found.');
    const { rows: conflicts } = await db.query(`SELECT provider_payment_id, provider_amount_cents, currency, detected_at
        FROM otc_provider_conflicts WHERE payment_id=$1 ORDER BY detected_at DESC`, [row.payment_id]);
    return { ...withTotal(row), conflicts };
}

async function tenantRequest(id, user, action, expectedReference) {
    return pool.withTransaction(async db => {
        const invoice = await lockedInvoice(db, id);
        if (invoice.owner_id !== user) fail(403, 'You can only access your own invoices.');
        const { rows: [current] } = await db.query(`SELECT ${columns} ${joins} WHERE r.payment_id=$1
            ORDER BY (r.status='awaiting_cash_payment') DESC,r.created_at DESC LIMIT 1`, [id]);
        if (action === 'read') return withTotal(current) || null;
        if (action === 'cancel') {
            if (current?.reference !== reference(expectedReference)) fail(409, 'The active reference has changed. Reload this invoice.');
            if (current?.status === 'cancelled') return withTotal(current);
            if (current?.status !== awaiting || invoice.status === 'paid') fail(409, 'There is no unpaid OTC request to cancel.');
            if (current.cash_collection_in_progress) fail(409, 'The office is checking this payment. Please speak with the administrator.');
            await db.query("UPDATE otc_payment_requests SET status='cancelled',cancelled_at=clock_timestamp(),cash_hold_until=NULL WHERE id=$1", [current.id]);
            return details(current.reference, db);
        }
        requireOutstanding(invoice);
        if (current?.status === awaiting) return withTotal(current);
        const day = todayManila().replaceAll('-', '');
        for (let attempt = 0; attempt < 4; attempt++) {
            const ref = `OTC-${day}-${randomBytes(4).toString('hex').toUpperCase()}`;
            const inserted = await db.query(`INSERT INTO otc_payment_requests(payment_id,reference,displayed_amount_cents)
                VALUES($1,$2,$3) ON CONFLICT(reference) DO NOTHING RETURNING id`, [id, ref, cents(invoice)]);
            if (inserted.rowCount) return details(ref, db);
        }
        fail(503, 'A reference could not be generated. Please retry.');
    });
}

async function requireSafeCheckout(invoice, expire, reconcilePaid = false) {
    const id = invoice.paymongo_checkout_id;
    if (!id) return;
    if (!provider.modeAllowed()) fail(409, 'The online checkout cannot be verified in this payment environment. Do not accept cash.');
    const matches = value => value?.id === id && value.attributes?.metadata?.invoice_id === invoice.id &&
        value.attributes.livemode === provider.secretKey.startsWith('sk_live_') && Array.isArray(value.attributes.payments);
    const closed = ['expired', 'cancelled', 'canceled'];
    const rejectedPayment = ['failed', 'cancelled', 'canceled'];

    const checkPayments = session => {
        if (!matches(session)) fail(409, 'The online checkout could not be verified. Do not accept cash.');
        if (reconcilePaid && session.attributes.payments.some(p => p.attributes?.status === 'paid')) return session;
        if (session.attributes.payments.some(p => !rejectedPayment.includes(p.attributes?.status))) {
            fail(409, 'An online payment is paid or still unresolved. Do not accept cash.');
        }
    };

    let session = await provider.retrieveCheckoutSession(id, 3500);
    const paidSession = checkPayments(session);
    if (paidSession) return paidSession;
    if (expire && session.attributes.status === 'active') {
        await provider.expireCheckoutSession(id);
        session = await provider.retrieveCheckoutSession(id, 3500);
        const settledAfterExpiration = checkPayments(session);
        if (settledAfterExpiration) return settledAfterExpiration;
    }
    if (!closed.includes(session.attributes.status) ||
        !['cancelled', 'canceled'].includes(session.attributes.payment_intent?.attributes?.status)) {
        fail(409, 'The online checkout is not confirmed closed. Do not accept cash.');
    }
}

async function walkInCash(id, adminId, input) {
    return pool.withTransaction(async db => {
        const invoice = await lockedInvoice(db, id);
        requireOutstanding(invoice);
        const active = await db.query("SELECT 1 FROM otc_payment_requests WHERE payment_id=$1 AND status='awaiting_cash_payment'", [id]);
        if (active.rows.length) fail(409, 'This invoice has an active reference. Use Over-the-Counter Payments to confirm it.');
        const { amount_received, receipt_number, expected_amount_cents } = input;
        const payable = cents(invoice);
        const received = toCentavos(amount_received);
        if (expected_amount_cents !== undefined && (!Number.isSafeInteger(expected_amount_cents) || expected_amount_cents < 1)) {
            fail(400, 'Enter a valid amount payable.');
        }
        if ((expected_amount_cents !== undefined && expected_amount_cents !== payable) ||
            (expected_amount_cents === undefined && received > payable)) {
            fail(409, 'The invoice amount changed. Review the current balance and confirm again.', 'CASH_AMOUNT_CHANGED');
        }
        if (!received || received < payable) fail(400, 'Enter enough cash to cover the full balance.');
        if (typeof receipt_number !== 'string' || !receipt_number.trim() || receipt_number.trim().length > 100 ||
            referencePattern.test(receipt_number.trim().toUpperCase())) fail(400, 'Enter a valid office receipt number.');
        // The invoice lock is held through verification and the write. Online checkout creation,
        // another cashier, and the webhook must acquire the same lock.
        const paidSession = await requireSafeCheckout(invoice, true, true);
        if (paidSession) {
            await require('./paymentSettlement').settleInvoice(id, invoice.paymongo_checkout_id, paidSession, db);
            return { reconciledOnline: true };
        }
        const payment = await Payment.recordOfficePayment(id, amount_received, receipt_number, adminId, {
            checkedCheckout: invoice.paymongo_checkout_id, expectedAmountCents: expected_amount_cents, transaction: db
        });
        if (invoice.owner_id) await Notification.create({
            user_id: invoice.owner_id, title: 'Cash payment confirmed', type: 'payment_success',
            message: 'Your rent payment for stall ' + (payment.stall_number || 'rental') + ' was confirmed.',
            link: '/payments?payment_id=' + payment.id
        });
        return { payment };
    });
}

async function cash(ref, adminId, input, action) {
    return pool.withTransaction(async db => {
        const initial = await details(ref, db);
        const invoice = await lockedInvoice(db, initial.payment_id);
        const request = await details(ref, db);
        if (action === 'confirm' && request.status === 'completed' && invoice.status === 'paid' && invoice.payment_method === 'cash_office') {
            return { request, payment: await Payment.findById(invoice.id), repeated: true };
        }
        requireOutstanding(invoice);
        if (request.status !== awaiting) fail(409, 'This reference is no longer active.');
        if (action === 'prepare') {
            await requireSafeCheckout(invoice, true);
            await db.query("UPDATE otc_payment_requests SET cash_hold_until=clock_timestamp()+INTERVAL '5 minutes' WHERE id=$1", [request.id]);
            return { request: await details(ref, db) };
        }
        if (!Number.isSafeInteger(input.expected_amount_cents) || input.expected_amount_cents !== cents(invoice)) {
            fail(409, 'The invoice amount changed. Reload the payable amount and confirm again.', 'OTC_AMOUNT_CHANGED');
        }
        if (!request.cash_collection_in_progress) {
            fail(409, 'The cash collection window ended. Prepare the payment again before accepting cash.', 'OTC_HOLD_ENDED');
        }
        await requireSafeCheckout(invoice, false);
        const payment = await Payment.recordOfficePayment(invoice.id, input.amount_received, request.reference, adminId, {
            otcRequest: true, checkedCheckout: invoice.paymongo_checkout_id, expectedAmountCents: input.expected_amount_cents, transaction: db
        });
        const completed = await details(ref, db);
        if (invoice.owner_id) {
            try {
                await pool.withTransaction(() => Notification.create({
                    user_id: invoice.owner_id,
                    title: 'Cash Payment Confirmed',
                    message: 'Your over-the-counter rental payment has been successfully confirmed. Your digital receipt is now available in the Billing section.',
                    type: 'payment_success', link: `/payments?payment_id=${payment.id}`
                }));
            } catch (error) { console.error('[OTC notification]', error.code || error.name); }
        }
        return { request: completed, payment };
    });
}

async function list(query = {}) {
    const search = typeof query.search === 'string' ? query.search.trim().slice(0, 100) : '';
    const status = query.status || '';
    if (status && ![awaiting, 'completed', 'cancelled'].includes(status)) fail(400, 'Invalid OTC request status.');
    const date = value => {
        if (!value) return null;
        if (typeof value !== 'string' || !validDate(value)) fail(400, 'Enter a valid date filter.');
        return value;
    };
    const page = Math.max(1, Math.min(100000, parseInt(query.page, 10) || 1));
    const args = [search, status, date(query.from), date(query.to)];
    if (args[2] && args[3] && args[2] > args[3]) fail(400, 'The end date must follow the start date.');
    const where = `WHERE ($1='' OR strpos(lower(concat_ws(' ',r.reference,t.name,s.stall_number)),lower($1))>0)
        AND ($2='' OR r.status=$2) AND ($3::date IS NULL OR r.created_at >= ($3::date::timestamp AT TIME ZONE 'Asia/Manila'))
        AND ($4::date IS NULL OR r.created_at < (($4::date+1)::timestamp AT TIME ZONE 'Asia/Manila'))`;
    const [items, count] = await Promise.all([
        pool.query(`SELECT ${columns} ${joins} ${where} ORDER BY r.created_at DESC,r.id DESC LIMIT 20 OFFSET $5`, [...args, (page - 1) * 20]),
        pool.query(`SELECT count(*)::int AS total ${joins} ${where}`, args)
    ]);
    return { items: items.rows.map(withTotal), total: count.rows[0].total, page, pageSize: 20 };
}

module.exports = { tenantRequest, details, list, cash, walkInCash, requireSafeCheckout };
