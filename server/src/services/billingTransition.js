const { dateOnly, validDate, nextDue, todayManila } = require('./billingCalendar');
const { toCentavos } = require('./cashAmounts');

const BILLING_LOCK = 739105;
const optionalDate = value => value == null ? null : dateOnly(value);

function monthlyStart(anchor, due) {
    const [year, month] = due.split('-').map(Number);
    const day = Number(anchor.slice(8));
    const lastDay = new Date(Date.UTC(year, month - 1, 0)).getUTCDate();
    return new Date(Date.UTC(year, month - 2, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

function previewTransition(lease, schedule, invoices, today) {
    const anchor = optionalDate(lease.contract_start);
    const end = optionalDate(lease.contract_end);
    const cursor = optionalDate(schedule?.next_billing_date);
    const frequency = schedule?.frequency || null;
    const initial = { rental_id: lease.id, stall: lease.stall_number, frequency, mode: !schedule ? 'missing' :
        schedule.issue_at_period_start ? 'modern' : schedule.transition_start ? 'planned' : 'legacy',
        current_cursor: cursor, last_invoiced_period: null, next_uninvoiced_period: null,
        transition_date: null, proposed_cursor: null, eligible: false, reason: null };
    const reject = reason => ({ ...initial, reason });
    if (lease.status !== 'active' || (end && end < today)) return reject('Rental is expired or inactive');
    if (schedule?.issue_at_period_start || schedule?.transition_start) {
        return { ...initial, transition_date: optionalDate(schedule.transition_start),
            last_invoiced_period: optionalDate(schedule.transition_last_invoiced),
            proposed_cursor: optionalDate(schedule.transition_legacy_cursor), reason: 'Already modern or planned' };
    }
    if ((Object.hasOwn(lease, 'user_id') && !lease.user_id) ||
        (frequency === 'monthly' && end && end === anchor)) return reject('Missing rental owner or empty monthly term');
    if (!schedule || !validDate(anchor) || !validDate(cursor) || !validDate(optionalDate(schedule.activated_on)) || (end && (!validDate(end) || end < anchor)) ||
        schedule.stall_id !== lease.stall_id || optionalDate(schedule.anchor_date) !== anchor ||
        !['daily', 'monthly'].includes(frequency) || !(toCentavos(schedule.amount) > 0)) {
        return reject('Missing or inconsistent schedule, dates or agreed rate');
    }
    const firstDue = nextDue(anchor, frequency, anchor);
    const periodStart = due => frequency === 'monthly' ? monthlyStart(anchor, due) : due;
    const anchored = due => frequency === 'daily' || nextDue(anchor, frequency, periodStart(due)) === due;
    if (cursor < firstDue || !anchored(cursor)) return reject('Cursor is outside the original billing cadence');
    const seen = new Set();
    for (const invoice of invoices) {
        const period = optionalDate(invoice.billing_period);
        const due = optionalDate(invoice.due_date);
        const periodEnd = optionalDate(invoice.billing_period_end);
        // The old recurring worker used its due date as the period key. Calendar-month
        // invoices from the old manual tool use different identifiers and need review.
        const canonical = invoice.stall_id === lease.stall_id && invoice.billing_type === frequency &&
            validDate(due) && anchored(due) && (!end || due <= end) &&
            (periodEnd ? periodEnd === due && period === periodStart(due) :
                period === due && !/^Monthly Lease Rent for /.test(invoice.description || ''));
        if (!canonical || due < (frequency === 'daily' ? anchor : firstDue) || seen.has(due)) {
            return reject('Unmapped, conflicting, or out-of-term invoice period');
        }
        seen.add(due);
    }
    let next = firstDue;
    for (const due of [...seen].sort()) {
        if (frequency === 'daily' && due === anchor) continue; // Some leases already have a separately issued first day.
        if (due !== next) return reject('Invoice history has a gap before a later issued period');
        next = nextDue(anchor, frequency, due);
    }
    if (next < cursor) return reject('The legacy cursor advanced past an unverified period');
    const candidate = periodStart(next);
    if (candidate < optionalDate(schedule.activated_on) && candidate < today && !seen.size) {
        return reject('First uninvoiced period predates schedule activation');
    }
    let transitionStart = candidate;
    if (transitionStart < today) {
        const prior = new Date(today + 'T00:00:00Z');
        prior.setUTCDate(prior.getUTCDate() - 1);
        transitionStart = nextDue(anchor, frequency, prior.toISOString().slice(0, 10));
    }
    if (frequency === 'monthly' && end && transitionStart > end && candidate < end) {
        return reject('A partial historical period crosses the cutover boundary');
    }
    return { ...initial, eligible: true, last_invoiced_period: seen.size ? periodStart([...seen].sort().at(-1)) : null,
        next_uninvoiced_period: candidate, transition_date: transitionStart, proposed_cursor: next };
}

async function planTransitions({ apply = false, today = todayManila() } = {}) {
    const { pool } = require('../config/database');
    if (!validDate(today)) throw new Error('Invalid transition date.');
    if (apply && process.env.BILLING_MAINTENANCE !== 'true') throw new Error('Billing maintenance must be enabled to apply a transition plan.');
    return pool.withTransaction(async db => {
        await db.query(apply ? 'SELECT pg_advisory_xact_lock($1)' : 'SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY',
            apply ? [BILLING_LOCK] : []);
        const { rows: leases } = await db.query(`SELECT t.id,t.user_id,t.stall_id,t.status,t.contract_start,t.contract_end,s.stall_number
            FROM tenants t LEFT JOIN stalls s ON t.stall_id=s.id ORDER BY t.id`);
        const { rows: schedules } = await db.query('SELECT * FROM lease_billing_schedules');
        const { rows: invoices } = await db.query(`SELECT p.tenant_id,p.stall_id,p.billing_type,p.billing_period,p.billing_period_end,p.due_date,p.description
            FROM payments p JOIN tenants t ON t.id=p.tenant_id LEFT JOIN lease_billing_schedules s ON s.tenant_id=t.id
            WHERE t.status='active' AND COALESCE(s.issue_at_period_start,FALSE)=FALSE
            AND NOT EXISTS (SELECT 1 FROM public.rental_custom_bills c WHERE c.payment_id=p.id)`);
        const byLease = new Map(schedules.map(schedule => [schedule.tenant_id, schedule]));
        const history = Map.groupBy(invoices, invoice => invoice.tenant_id);
        const plans = leases.map(lease => previewTransition(lease, byLease.get(lease.id), history.get(lease.id) || [], today));
        if (apply) {
            for (const plan of plans.filter(item => item.eligible)) {
                const result = await db.query(`UPDATE lease_billing_schedules SET transition_planned_at=CURRENT_TIMESTAMP,
                    transition_original_cursor=next_billing_date, transition_legacy_cursor=$2,
                    transition_start=$3, transition_last_invoiced=$4, next_billing_date=$2
                    WHERE tenant_id=$1 AND transition_start IS NULL AND next_billing_date=$5
                    AND issue_at_period_start=FALSE`,
                    [plan.rental_id, plan.proposed_cursor, plan.transition_date, plan.last_invoiced_period, plan.current_cursor]);
                if (result.rowCount !== 1) throw new Error('Billing cursor changed. Review the transition preview again.');
            }
        }
        return plans;
    });
}

module.exports = { BILLING_LOCK, previewTransition, planTransitions };
