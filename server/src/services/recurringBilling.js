const { pool } = require('../config/database');
const { dateOnly, todayManila, nextDue, validDate, billingPeriod } = require('./billingCalendar');
const { notifyBillingEvents, notifyOnce } = require('./billingNotifications');
const Payment = require('../models/Payment');
const { billingPaused } = require('./billingMaintenance');
const { BILLING_LOCK, previewTransition } = require('./billingTransition');

const status = { running: false, lastRun: null, lastSuccess: null, lastError: null, lastCount: 0 };

async function runDueBilling(today = todayManila(), now = new Date()) {
    const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Manila', hour: '2-digit', hourCycle: 'h23' }).format(now));
    if (!validDate(today)) throw new Error('Invalid billing run date.');
    if (billingPaused()) return { count: 0, skipped: [], paused: true };
    return pool.withTransaction(async client => {
        await client.query('SELECT pg_advisory_xact_lock($1)', [BILLING_LOCK]);
        const { rows: leases } = await client.query(`SELECT t.*, s.rent_type,s.daily_rent,s.monthly_rent,s.stall_number
            FROM tenants t JOIN stalls s ON s.id=t.stall_id WHERE t.status='active' FOR UPDATE OF t`);
        let count = 0;
        const skipped = [];
        for (const lease of leases) {
            const anchor = dateOnly(lease.contract_start);
            const end = lease.contract_end ? dateOnly(lease.contract_end) : null;
            if (!validDate(anchor)) {
                skipped.push({ tenant_id: lease.id, reason: 'Missing or invalid lease start date' });
                continue;
            }
            const { rows: [schedule] } = await client.query('SELECT * FROM lease_billing_schedules WHERE tenant_id=$1', [lease.id]);
            if (!schedule || (!schedule.issue_at_period_start && !schedule.transition_start)) {
                if (!end || end >= today) skipped.push({ tenant_id: lease.id, reason: 'Billing transition requires reconciliation' });
                continue;
            }
            if (!lease.user_id || schedule.stall_id !== lease.stall_id || dateOnly(schedule.anchor_date) !== anchor || (end && (end < anchor || (schedule.frequency === 'monthly' && end === anchor)))) {
                skipped.push({ tenant_id: lease.id, reason: 'Lease changed; billing schedule requires review' });
                continue;
            }
            const gaps = await client.query(`SELECT p.id FROM payments p LEFT JOIN rental_invoice_coverage c ON c.payment_id=p.id
                WHERE p.tenant_id=$1 AND c.payment_id IS NULL
                AND NOT EXISTS (SELECT 1 FROM public.rental_custom_bills b WHERE b.payment_id=p.id) LIMIT 1`, [lease.id]);
            if (gaps.rowCount) {
                skipped.push({ tenant_id: lease.id, reason: 'An invoice has no verified billing coverage' });
                continue;
            }
            // Termination excludes a lease entirely. A still-active, expired lease may recover
            // previously authorized periods, but never periods beyond its end date.
            let cursor = dateOnly(schedule.next_billing_date);
            const firstCursor = cursor;
            const start = schedule.transition_start && dateOnly(schedule.transition_start);
            let modern = schedule.issue_at_period_start;
            if (!modern && start <= today) {
                const { rows: history } = await client.query(`SELECT p.* FROM payments p WHERE p.tenant_id=$1
                    AND NOT EXISTS (SELECT 1 FROM public.rental_custom_bills b WHERE b.payment_id=p.id)`, [lease.id]);
                const check = previewTransition(lease, { ...schedule, transition_start: null }, history, start);
                if (!check.eligible || check.transition_date !== start || check.proposed_cursor !== cursor) {
                    skipped.push({ tenant_id: lease.id, reason: check.reason || 'Billing history changed since transition planning' });
                    continue;
                }
            }
            let recovered = 0;
            for (let processed = 0; processed < 366; processed++) {
                const ready = start && start <= today &&
                    (schedule.frequency === 'daily' ? cursor >= start : cursor > start);
                if (!modern && ready) {
                    modern = true;
                    cursor = start;
                    await client.query('UPDATE lease_billing_schedules SET issue_at_period_start=TRUE, transitioned_at=CURRENT_TIMESTAMP WHERE tenant_id=$1', [lease.id]);
                }
                if (cursor > today || (end && cursor > end)) break;
                const next = nextDue(anchor, schedule.frequency, cursor);
                const period = billingPeriod(anchor, schedule.frequency, cursor, end, modern);
                if (!period) break;
                const partial = modern && schedule.frequency === 'monthly' && period.due < next;
                if (partial && schedule.partial_policy_from && cursor < dateOnly(schedule.partial_policy_from)) {
                    skipped.push({ tenant_id: lease.id, reason: 'Historical partial final period requires reconciliation' });
                    break;
                }
                const { rows: [duplicate] } = await client.query(`SELECT id FROM payments WHERE tenant_id=$1 AND stall_id=$2
                    AND billing_type=$3 AND billing_period=$4
                    AND ($3='daily' OR (billing_period_end IS NOT NULL)=$5::boolean) LIMIT 1`,
                [lease.id, lease.stall_id, schedule.frequency, cursor, modern]);
                if (!duplicate) {
                    const overlap = await client.query(`SELECT 1 FROM rental_invoice_coverage WHERE tenant_id=$1
                        AND covered && public.rental_invoice_period($2,NULL,$3,$4,$5,$6) LIMIT 1`,
                        [lease.id, schedule.frequency, cursor, period.end, period.due, anchor]);
                    if (overlap.rowCount) {
                        skipped.push({ tenant_id: lease.id, reason: 'A recorded invoice overlaps this billing period' });
                        break;
                    }
                    const { rows: [bill] } = await client.query(`INSERT INTO payments
                        (tenant_id,stall_id,amount,due_date,status,description,billing_type,billing_period,billing_period_end,billing_period_partial)
                        VALUES($1,$2,$3,$4,'unpaid',$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
                    [lease.id, lease.stall_id, schedule.amount, period.due,
                        `${schedule.frequency === 'daily' ? 'Daily' : 'Monthly'} lease rent for ${lease.stall_number} due ${period.due}`,
                        schedule.frequency, cursor, period.end, partial]);
                    if (bill) {
                        count++;
                        if (cursor < today) recovered++;
                        else if (lease.user_id) await notifyOnce(client, lease.user_id, 'invoice:' + bill.id, 'Rent bill issued',
                            `Stall ${lease.stall_number}: PHP ${schedule.amount}, due ${period.due}.`, `/payments?payment_id=${bill.id}`);
                    }
                }
                cursor = next;
            }
            if (recovered && lease.user_id) {
                await notifyOnce(client, lease.user_id, 'recovery:' + lease.id + ':' + firstCursor,
                    'Rent bills recovered',
                    'Stall ' + lease.stall_number + ': ' + recovered + ' missed bill(s) are now available.',
                    '/payments?rental_id=' + lease.id + '&view=bills');
            }
            if (modern && end && end < today &&
                (cursor > end || !billingPeriod(anchor, schedule.frequency, cursor, end, true))) {
                await client.query("UPDATE tenants SET status='inactive',updated_at=CURRENT_TIMESTAMP WHERE id=$1", [lease.id]);
                await client.query("UPDATE stalls SET status='available',updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='occupied'", [lease.stall_id]);
            }
            if (cursor !== dateOnly(schedule.next_billing_date)) {
                await client.query('UPDATE lease_billing_schedules SET next_billing_date=$1 WHERE tenant_id=$2', [cursor, lease.id]);
            }
        }
        await Payment.applyLateFees(today, { scheduledOnly: true });
        await notifyBillingEvents(client, today, hour >= 8);
        return { count, skipped };
    });
}

async function tick() {
    if (status.running || billingPaused()) return;
    status.running = true;
    status.lastRun = new Date().toISOString();
    try {
        const result = await runDueBilling();
        status.lastSuccess = new Date().toISOString();
        status.lastCount = result.count;
        status.lastError = result.skipped.length ? `${result.skipped.length} lease schedules require review` : null;
        if (result.count) console.log(`[Billing] Issued ${result.count} scheduled invoices.`);
    } catch (error) {
        status.lastError = error.message;
        console.error('[Billing] Scheduled billing failed:', error.message);
    } finally {
        status.running = false;
    }
}

function start() {
    void tick();
    const timer = setInterval(tick, 60000);
    timer.unref();
    return () => clearInterval(timer);
}

module.exports = { runDueBilling, start, status };
