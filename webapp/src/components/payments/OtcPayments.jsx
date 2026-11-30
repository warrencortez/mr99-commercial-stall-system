import React, { useEffect, useRef, useState } from 'react';
import { isCanceledRequest, isRequestTimeout } from '../../api/axiosConfig';
import { paymentAPI } from '../../api/endpoints';
import CashTender from './CashTender';
import { cashCentavos } from './cashAmounts';

const money = amount => new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(Number(amount || 0));
const date = (value, showTime = false) => value
    ? new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', ...(showTime && { timeStyle: 'short' }), timeZone: 'Asia/Manila' }).format(new Date(value))
    : '—';
const awaiting = 'awaiting_cash_payment';
const statusNames = { [awaiting]: 'Awaiting cash payment', completed: 'Completed', cancelled: 'Cancelled' };
const errorText = err => {
    if (isRequestTimeout(err)) return 'The request timed out. Reload the request to check its current status.';
    return err.response?.data?.message || err.message || 'Unable to load the request.';
};
const blankFilters = { search: '', status: '', from: '', to: '' };

export default function OtcPayments({ onReceipt }) {
    const [filters, setFilters] = useState(blankFilters);
    const [query, setQuery] = useState({ ...blankFilters, page: 1 });
    const [list, setList] = useState(null);
    const [lookupError, setLookupError] = useState('');
    const [detail, setDetail] = useState(null);
    const [prepared, setPrepared] = useState(false);
    const [amount, setAmount] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [conflicts, setConflicts] = useState(null);
    const [conflictError, setConflictError] = useState('');
    const working = useRef(false);
    const result = list?.result;
    const listLoading = list?.query !== query;
    const listError = listLoading ? '' : list.error;

    useEffect(() => {
        const controller = new AbortController();
        // StrictMode can clean up this mount before a request needs to start.
        queueMicrotask(async () => {
            if (controller.signal.aborted) return;
            try {
                const { data } = await paymentAPI.getOtcRequests(query, controller.signal);
                if (!controller.signal.aborted) setList({ query, result: data.data });
            } catch (err) {
                if (!controller.signal.aborted) {
                    setList(previous => ({ query, result: previous?.result, error: isCanceledRequest(err) ? '' : errorText(err) }));
                }
            }
        });
        return () => controller.abort();
    }, [query]);

    async function run(operation, onError = setError) {
        if (working.current) return;
        working.current = true;
        setBusy(true);
        onError('');
        try { await operation(); }
        catch (err) { if (!isCanceledRequest(err)) onError(errorText(err)); }
        finally {
            working.current = false;
            setBusy(false);
        }
    }

    function open(reference) {
        run(async () => {
            const { data } = await paymentAPI.getOtcRequest(reference);
            setPrepared(false);
            setAmount('');
            setDetail(data.data);
            setError('');
        }, setLookupError);
    }

    function prepare() {
        run(async () => {
            const { data } = await paymentAPI.prepareOtcCash(detail.reference);
            setDetail(data.data.request);
            setAmount('');
            setPrepared(true);
        });
    }

    function refreshDetail() {
        run(async () => {
            const { data } = await paymentAPI.getOtcRequest(detail.reference);
            setDetail(data.data);
            setPrepared(false);
            setAmount('');
            setQuery(current => ({ ...current }));
        });
    }

    function confirm(event) {
        event.preventDefault();
        if (!prepared || !canConfirm) return;
        run(async () => {
            try {
                const { data } = await paymentAPI.confirmOtcCash(detail.reference, {
                    expected_amount_cents: detail.payable_cents,
                    amount_received: amount
                });
                setDetail(data.data.request);
                setPrepared(false);
                setQuery(current => ({ ...current }));
                setDetail(null);
                onReceipt({ ...data.data.payment, otc: data.data.request });
            } catch (err) {
                if (!isCanceledRequest(err) && (['OTC_AMOUNT_CHANGED', 'OTC_HOLD_ENDED'].includes(err.response?.data?.code) || !err.response)) {
                    setPrepared(false);
                    setAmount('');
                }
                throw err;
            }
        });
    }

    function viewReceipt() {
        run(async () => {
            const { data } = await paymentAPI.getById(detail.payment_id);
            if (data.data.status !== 'paid') throw new Error('Invoice is still outstanding');
            setDetail(null);
            onReceipt({ ...data.data, otc: detail });
        });
    }

    function requestList(next) {
        setQuery(current => list?.query !== current && Object.keys(next).every(key => current[key] === next[key]) ? current : next);
    }

    function search(event) {
        event.preventDefault();
        setLookupError('');
        const searchText = filters.search.trim();
        requestList({ ...filters, search: searchText, page: 1 });
        if (/^OTC-\d{8}-[a-f\d]{8}$/i.test(searchText)) open(searchText);
    }

    const canConfirm = detail?.payable_cents > 0 && cashCentavos(amount) >= detail.payable_cents;

    return (
        <section className="modern-card p-3 p-md-4 mb-4" aria-labelledby="otc-heading">
            <h4 id="otc-heading" className="fw-bold mb-3">Over-the-Counter Payments</h4>
            <form className="row g-2 align-items-end mb-3" onSubmit={search}>
                <div className="col-12 col-md">
                    <label htmlFor="otc-search" className="form-label">Reference, tenant or stall</label>
                    <input id="otc-search" className="form-control" maxLength={100} value={filters.search} placeholder="Enter or scan a reference" onChange={e => setFilters({ ...filters, search: e.target.value })} />
                </div>
                <div className="col-12 col-md-auto">
                    <label htmlFor="otc-status" className="form-label">Status</label>
                    <select id="otc-status" className="form-select" value={filters.status} onChange={e => setFilters({ ...filters, status: e.target.value })}>
                        <option value="">All statuses</option>
                        {Object.entries(statusNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
                    </select>
                </div>
                {['from', 'to'].map(field => <div className="col-6 col-md-auto" key={field}>
                    <label htmlFor={`otc-${field}`} className="form-label">{field === 'from' ? 'Created from' : 'Created to'}</label>
                    <input id={`otc-${field}`} type="date" className="form-control" value={filters[field]} onChange={e => setFilters({ ...filters, [field]: e.target.value })} />
                </div>)}
                <div className="col-auto"><button className="btn btn-primary" disabled={busy}>Search</button></div>
                <div className="col-auto"><button type="button" className="btn btn-outline-secondary" disabled={busy} onClick={() => {
                    setFilters(blankFilters);
                    setLookupError('');
                    requestList({ ...blankFilters, page: 1 });
                }}>Clear</button></div>
            </form>
            {listError && <div role="alert" className="alert alert-warning">{listError}</div>}
            {lookupError && <div role="alert" className="alert alert-warning">{lookupError}</div>}
            {listLoading && <p role="status">Loading cash requests…</p>}
            {result && <>
                <div className="table-responsive">
                    <table className="table align-middle">
                        <thead><tr>{['Payment reference', 'Tenant / Stall', 'Billing period', 'Amount', 'Created', 'Status', 'Actions'].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
                        <tbody>
                            {result.items.map(row => <tr key={row.id}>
                                <td className="text-nowrap">{row.reference}</td><td>{row.tenant_name} / {row.stall_number || '—'}</td>
                                <td>{date(row.billing_period)}</td><td>{money(row.payable_cents / 100)}</td><td>{date(row.created_at)}</td>
                                <td>{statusNames[row.status]}</td>
                                <td><button className="btn btn-sm btn-outline-primary text-nowrap" disabled={busy} onClick={() => open(row.reference)}>View Details</button></td>
                            </tr>)}
                            {result.items.length === 0 && <tr><td colSpan={7}>No cash requests found.</td></tr>}
                        </tbody>
                    </table>
                </div>
                <div className="d-flex flex-wrap align-items-center gap-2">
                    <button className="btn btn-sm btn-outline-secondary" disabled={busy || listLoading || result.page <= 1} onClick={() => requestList({ ...query, page: result.page - 1 })}>Previous</button>
                    <span>Page {result.page} of {Math.max(1, Math.ceil(result.total / result.pageSize))}</span>
                    <button className="btn btn-sm btn-outline-secondary" disabled={busy || listLoading || result.page * result.pageSize >= result.total} onClick={() => requestList({ ...query, page: result.page + 1 })}>Next</button>
                </div>
            </>}
            <button className="btn btn-sm btn-outline-warning mt-3" disabled={busy} onClick={() => run(async () => {
                const { data } = await paymentAPI.getOtcConflicts();
                setConflicts(data.data);
            }, setConflictError)}>Check for PayMongo Reconciliation</button>
            {conflictError && <div role="alert" className="alert alert-warning mt-2">{conflictError}</div>}
            {conflicts && <div className="mt-2 small">
                <strong>{conflicts.length ? 'Payments requiring reconciliation (latest 100)' : 'No provider conflicts recorded.'}</strong>
                {conflicts.length > 0 && <ul className="mb-0">{conflicts.map(conflict => <li key={conflict.provider_payment_id}>
                    {conflict.provider_payment_id} · Invoice {conflict.payment_id} · {money(conflict.provider_amount_cents / 100)} · {date(conflict.detected_at, true)}
                </li>)}</ul>}
            </div>}
            {detail && <div className="modal show d-block" role="dialog" aria-modal="true" aria-labelledby="otc-detail-title" style={{ backgroundColor: 'rgba(0,0,0,.5)', zIndex: 1060 }}>
                <div className="modal-dialog modal-dialog-centered modal-dialog-scrollable">
                    <form className="modal-content" onSubmit={confirm}>
                        <div className="modal-header">
                            <h5 className="modal-title" id="otc-detail-title">{prepared ? 'Confirm Cash Payment' : 'Cash Payment Details'}</h5>
                            <button type="button" className="btn-close" aria-label="Close cash payment details" disabled={busy} onClick={() => setDetail(null)} />
                        </div>
                        <div className="modal-body">
                            <dl className="row small">
                                {[
                                    ['Payment reference', detail.reference], ['Tenant', detail.tenant_name], ['Stall', detail.stall_number],
                                    ['Invoice', detail.payment_id], ['Billing period', date(detail.billing_period)], ['Due date', date(detail.due_date)],
                                    ['Rental amount', money(detail.amount)], ['Late fee', money(detail.late_fee)],
                                    [detail.status === 'completed' ? 'Amount paid' : 'Amount payable', money(detail.payable_cents / 100)],
                                    ['Created', date(detail.created_at, true)], ['Status', statusNames[detail.status]],
                                    ['Confirmed', date(detail.confirmed_at, true)], ['Receiving administrator', detail.confirmed_by_name]
                                ].map(([label, value]) => <React.Fragment key={label}>
                                    <dt className="col-5">{label}</dt><dd className="col-7 text-break">{value || '—'}</dd>
                                </React.Fragment>)}
                            </dl>
                            {detail.conflicts?.length > 0 && <p className="alert alert-warning">This invoice has a separate provider payment that requires reconciliation.</p>}
                            {error && <div role="alert" className="alert alert-warning">{error}</div>}
                            {!prepared && detail.status === awaiting && <p className="small">Prepare the payment before taking cash. MR99 checks the latest amount and reconciles any open PayMongo checkout.</p>}
                            {prepared && <>
                                <p className="alert alert-warning">Confirm this payment only after receiving the full cash amount from the tenant.</p>
                                {Number(detail.displayed_amount_cents) !== detail.payable_cents && <p className="small">The amount has changed since the reference was issued. Collect the latest full amount shown above.</p>}
                                <p className="small">Collection window ends {date(detail.cash_hold_until, true)}.</p>
                                <CashTender id="otc-amount" payable={detail.payable_cents} amount={amount} onChange={setAmount} disabled={busy} />
                            </>}
                        </div>
                        <div className="modal-footer">
                            <button type="button" className="btn btn-outline-secondary" disabled={busy} onClick={() => setDetail(null)}>Close</button>
                            {error && <button type="button" className="btn btn-outline-primary" disabled={busy} onClick={refreshDetail}>Refresh Status</button>}
                            {detail.status === awaiting && !prepared && <button type="button" className="btn btn-primary" disabled={busy} onClick={prepare}>{busy ? 'Checking…' : 'Prepare Cash Payment'}</button>}
                            {prepared && <button className="btn btn-success" disabled={busy || !canConfirm}>{busy ? 'Confirming…' : 'Confirm Cash Payment'}</button>}
                            {detail.status === 'completed' && <button type="button" className="btn btn-primary" disabled={busy} onClick={viewReceipt}>View Receipt</button>}
                        </div>
                    </form>
                </div>
            </div>}
        </section>
    );
}
