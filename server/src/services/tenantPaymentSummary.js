const { invoiceCentavos } = require('./cashAmounts');
const { dateOnly } = require('./billingCalendar');

function emptyTotals() {
    return { total_paid_cents: 0, outstanding_cents: 0, paid_count: 0, monthly_paid_cents: 0, monthly_paid_count: 0 };
}

function summarizePayments(invoices, month) {
    const totals = emptyTotals();
    const stalls = new Map();
    for (const invoice of invoices) {
        const paid = invoice.status === 'paid';
        const outstanding = ['unpaid', 'overdue', 'pending_verification'].includes(invoice.status);
        if (!paid && !outstanding) continue;
        const amount = invoiceCentavos(invoice);
        if (amount === null) throw new Error('Invoice contains an invalid monetary amount.');
        const stallId = invoice.stall_id || null;
        const stall = stalls.get(stallId) || { stall_id: stallId, stall_number: invoice.stall_number || null, ...emptyTotals() };
        stalls.set(stallId, stall);
        const settledThisMonth = paid && invoice.payment_date && dateOnly(invoice.payment_date).slice(0, 7) === month;
        for (const bucket of [totals, stall]) {
            if (outstanding) bucket.outstanding_cents += amount;
            if (paid) {
                bucket.total_paid_cents += amount;
                bucket.paid_count++;
            }
            if (settledThisMonth) {
                bucket.monthly_paid_cents += amount;
                bucket.monthly_paid_count++;
            }
        }
    }
    if (!Object.values(totals).every(Number.isSafeInteger)) throw new Error('Payment summary exceeds supported range.');
    return { ...totals, month, stalls: [...stalls.values()] };
}

module.exports = { summarizePayments };
