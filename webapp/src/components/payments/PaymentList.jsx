import { useState, useEffect, useRef } from 'react';
import { attachmentURL, isCanceledRequest } from '../../api/axiosConfig';
import { paymentAPI, tenantAPI } from '../../api/endpoints';
import { useAuth } from '../../context/authSession';
import ConfirmModal from '../common/ConfirmModal';
import OtcPayments from './OtcPayments';
import CashTender from './CashTender';
import { cashCentavos, cashMoney, invoiceCentavos } from './cashAmounts';
import mr99Logo from '../../assets/mr99-logo.png';
import './OtcReceipt.css';
import { FaCreditCard, FaCheckCircle, FaClock, FaExclamationTriangle, FaSearch, FaMoneyBillWave, FaReceipt, FaStore, FaCalendarAlt, FaPlus, FaHistory, FaMobileAlt, FaUniversity, FaCoins } from 'react-icons/fa';
import toast from 'react-hot-toast';

// Helper to format payment method into clear human-readable mode (removing "PayMongo" gateway label)
const formatPaymentMode = (method) => {
    if (!method) return { label: 'Unpaid / Pending', badge: 'bg-secondary', icon: <FaClock /> };
    const m = method.toLowerCase();

    if (m.includes('gcash')) {
        return { label: 'GCash (E-Wallet)', badge: 'bg-primary text-white', icon: <FaMobileAlt /> };
    }
    if (m.includes('maya') || m.includes('paymaya')) {
        return { label: 'Maya (E-Wallet)', badge: 'bg-success text-white', icon: <FaMobileAlt /> };
    }
    if (m.includes('card') || m.includes('credit')) {
        return { label: 'Credit / Debit Card', badge: 'bg-dark text-white', icon: <FaCreditCard /> };
    }
    if (m.includes('grab')) {
        return { label: 'GrabPay (E-Wallet)', badge: 'bg-success text-white', icon: <FaMobileAlt /> };
    }
    if (m.includes('bpi')) {
        return { label: 'BPI Online Banking', badge: 'bg-danger text-white', icon: <FaUniversity /> };
    }
    if (m.includes('unionbank')) {
        return { label: 'UnionBank Online', badge: 'bg-warning text-dark', icon: <FaUniversity /> };
    }
    if (m.includes('bank') || m.includes('transfer')) {
        return { label: 'Bank Transfer (BPI / BDO)', badge: 'bg-info text-dark', icon: <FaUniversity /> };
    }
    if (m.includes('cash')) {
        return { label: m === 'cash_office' ? 'Over-the-Counter / Cash' : 'Cash', badge: 'bg-secondary text-white', icon: <FaCoins /> };
    }

    return {
        label: method.replace(/paymongo_/i, '').replace(/_/g, ' ').toUpperCase(),
        badge: 'bg-primary text-white',
        icon: <FaReceipt />
    };
};

const PaymentList = () => {
    const { isAdmin } = useAuth();
    const [viewMode, setViewMode] = useState('stalls_dues'); // 'stalls_dues' | 'payment_history'
    const [stallsOverview, setStallsOverview] = useState([]);
    const [payments, setPayments] = useState([]);
    const [stats, setStats] = useState(null);
    const [tenants, setTenants] = useState([]);
    const [loading, setLoading] = useState(true);
    const [searchTerm, setSearchTerm] = useState('');
    const [statusFilter, setStatusFilter] = useState('');
    const refreshBilling = useRef(null);

    // Modals
    const [loadError, setLoadError] = useState('');
    const [showOfficeModal, setShowOfficeModal] = useState(false);
    const [showOtcPayments, setShowOtcPayments] = useState(false);
    const [officeInvoices, setOfficeInvoices] = useState([]);
    const [officeForm, setOfficeForm] = useState({ invoice_id: '', amount_received: '', receipt_number: '' });
    const [savingOffice, setSavingOffice] = useState(false);
    const [billingStatus, setBillingStatus] = useState(null);
    const [showGenerateModal, setShowGenerateModal] = useState(false);
    const [showCreateModal, setShowCreateModal] = useState(false);
    const [showReceiptModal, setShowReceiptModal] = useState(false);
    const [showStallHistoryModal, setShowStallHistoryModal] = useState(false);
    const [selectedReceipt, setSelectedReceipt] = useState(null);
    const [selectedStallHistory, setSelectedStallHistory] = useState(null);
    const [stallHistoryPayments, setStallHistoryPayments] = useState([]);
    const [loadingHistory, setLoadingHistory] = useState(false);

    // Confirmation Modal State
    const [confirmDialog, setConfirmDialog] = useState({
        isOpen: false,
        title: '',
        message: '',
        type: 'danger',
        confirmText: 'Confirm',
        cancelText: 'Cancel',
        onConfirm: () => {},
        details: []
    });

    // Form states
    const [newBill, setNewBill] = useState({
        tenant_id: '',
        amount: '',
        due_date: new Date().toISOString().split('T')[0],
        description: ''
    });

    // Initial load and auto-polling every 5 seconds
    useEffect(() => {
        let active = true;
        let current;

        async function refresh(showLoading = false, replace = true) {
            if (!active || (current && !replace)) return;
            current?.abort();
            const controller = new AbortController();
            const { signal } = controller;
            current = controller;
            try {
                if (showLoading) setLoading(true);
                const [stallsRes, paymentsRes, statsRes, tenantsRes, billingRes] = await Promise.allSettled([
                    paymentAPI.getStallsOverview(undefined, signal),
                    paymentAPI.getAll(statusFilter ? { status: statusFilter } : {}, signal),
                    paymentAPI.getStats(signal),
                    tenantAPI.getAll({ status: 'active' }, signal),
                    paymentAPI.getBillingStatus(signal)
                ]);
                if (signal.aborted) return;

                const failed = result => result.status === 'rejected' && !isCanceledRequest(result.reason);
                if (billingRes.status === 'fulfilled') setBillingStatus(billingRes.value.data.data);
                else if (failed(billingRes)) setBillingStatus({ lastError: 'Unable to check the automatic billing worker.' });
                const results = [[stallsRes, setStallsOverview], [paymentsRes, setPayments], [statsRes, setStats], [tenantsRes, setTenants]];
                results.forEach(([result, setter]) => { if (result.status === 'fulfilled' && result.value.data?.success) setter(result.value.data.data); });
                setLoadError(results.some(([result]) => failed(result)) ? 'Some billing information could not be loaded. Retry before recording a payment.' : '');
            } catch (error) {
                if (!signal.aborted && !isCanceledRequest(error)) setLoadError('Billing could not be loaded. Please retry.');
            } finally {
                if (active && current === controller) {
                    current = null;
                    setLoading(false);
                }
            }
        }

        refreshBilling.current = refresh;
        queueMicrotask(() => refresh(true, false));
        const poll = setInterval(() => refresh(false, false), 5000);
        return () => {
            active = false;
            clearInterval(poll);
            current?.abort();
            refreshBilling.current = null;
        };
    }, [statusFilter]);

    const loadData = showLoading => refreshBilling.current?.(showLoading);

    const openOfficePayment = async () => {
        try {
            const res = await paymentAPI.getAll();
            setOfficeInvoices((res.data.data || []).filter(p => ['unpaid', 'overdue'].includes(p.status)));
            setOfficeForm({ invoice_id: '', amount_received: '', receipt_number: '' });
            setShowOfficeModal(true);
        } catch (error) {
            if (!isCanceledRequest(error)) toast.error('Unable to load outstanding invoices.');
        }
    };
    const officePayable = invoiceCentavos(officeInvoices.find(invoice => invoice.id === officeForm.invoice_id));
    const canConfirmOffice = officePayable > 0 && cashCentavos(officeForm.amount_received) >= officePayable;
    const submitOfficePayment = async e => {
        e.preventDefault();
        if (savingOffice || !canConfirmOffice) return;
        setSavingOffice(true);
        try {
            const res = await paymentAPI.recordOfficePayment(officeForm.invoice_id, {
                amount_received: officeForm.amount_received,
                receipt_number: officeForm.receipt_number,
                expected_amount_cents: officePayable
            });
            setShowOfficeModal(false);
            setSelectedReceipt(res.data.data);
            setShowReceiptModal(true);
            toast.success('Walk-in cash payment recorded.');
            await loadData(false);
        } catch (error) {
            if (isCanceledRequest(error)) return;
            toast.error(error.response?.data?.message || 'Payment could not be recorded.');
            if (error.response?.data?.code === 'CASH_ALREADY_ONLINE') {
                setShowOfficeModal(false);
                await loadData(false);
            }
            if (error.response?.data?.code === 'CASH_AMOUNT_CHANGED') {
                const id = officeForm.invoice_id;
                const latest = await paymentAPI.getById(id).then(({ data }) => data.data).catch(() => null);
                if (['unpaid', 'overdue'].includes(latest?.status)) {
                    setOfficeInvoices(invoices => invoices.map(invoice => invoice.id === id ? latest : invoice));
                    setOfficeForm(form => ({ ...form, amount_received: '' }));
                } else {
                    setOfficeInvoices(invoices => invoices.filter(invoice => invoice.id !== id));
                    setOfficeForm(form => ({ ...form, invoice_id: '', amount_received: '' }));
                    toast.error('Reopen Record Walk-in Payment to reload this invoice.');
                }
            }
        }
        finally { setSavingOffice(false); }
    };

    // Open Stall Payment History
    const handleViewStallHistory = async (stall) => {
        setSelectedStallHistory(stall);
        setShowStallHistoryModal(true);
        setLoadingHistory(true);
        try {
            const res = await paymentAPI.getAll({ stall_id: stall.id || stall.stall_id });
            if (res.data?.success) {
                setStallHistoryPayments(res.data.data || []);
            }
        } catch (error) {
            if (!isCanceledRequest(error)) console.error('Error fetching stall payments:', error);
        } finally {
            setLoadingHistory(false);
        }
    };

    // Open Receipt Inspection Modal
    const handleInspectReceipt = async (payment) => {
        if (isAdmin && payment.payment_method === 'cash_office' && payment.reference_number?.startsWith('OTC-')) {
            try {
                const { data } = await paymentAPI.getOtcRequest(payment.reference_number);
                if (data.data?.status === 'completed') payment = { ...payment, otc: data.data };
            } catch {
                // The ledger's paid invoice is still available if the extra receipt details fail to load.
            }
        }
        setSelectedReceipt(payment);
        setShowReceiptModal(true);
    };

    // Generate monthly invoices batch
    const handleGenerateMonthlyInvoices = async (e) => {
        e.preventDefault();
        try {
            const res = await paymentAPI.generateBills({});
            if (res.data?.success) {
                toast.success(`Generated ${res.data.data.count || 0} scheduled invoices.`);
                setShowGenerateModal(false);
                loadData(true);
            }
        } catch (error) {
            if (!isCanceledRequest(error)) toast.error(error.response?.data?.message || 'Failed to issue scheduled bills');
        }
    };

    // Create single custom bill
    const handleCreateBillSubmit = async (e) => {
        e.preventDefault();
        try {
            const res = await paymentAPI.createCustomBill(newBill);
            if (res.data?.success) {
                toast.success('Billing invoice issued successfully');
                setShowCreateModal(false);
                setNewBill({
                    tenant_id: '',
                    amount: '',
                    due_date: new Date().toISOString().split('T')[0],
                    description: ''
                });
                loadData(true);
            }
        } catch (error) {
            if (!isCanceledRequest(error)) toast.error(error.response?.data?.message || 'Failed to create invoice');
        }
    };

    // Apply late penalties with professional confirmation modal
    const handleApplyLateFeesPrompt = () => {
        setConfirmDialog({
            isOpen: true,
            title: 'Apply Overdue Late Penalties',
            message: 'Are you sure you want to assess and apply standard late penalties to all currently overdue stall rental invoices?',
            type: 'warning',
            confirmText: 'Apply Late Penalties',
            cancelText: 'Cancel',
            details: [
                'Calculates 5% standard overdue fee on past-due invoices.',
                'Updates total payable dues across overdue commercial spaces.',
                'Sends automated payment reminder notification to affected merchants.'
            ],
            onConfirm: async () => {
                try {
                    await paymentAPI.applyLateFees();
                    toast.success('Overdue penalty assessments updated successfully.');
                    setConfirmDialog((prev) => ({ ...prev, isOpen: false }));
                    loadData(true);
                } catch (error) {
                    if (!isCanceledRequest(error)) toast.error('Failed to apply late penalty assessments.');
                }
            }
        });
    };

    // Filter stalls based on search
    const filteredStalls = stallsOverview.filter((s) => {
        const query = searchTerm.toLowerCase();
        return (
            s.stall_number?.toLowerCase().includes(query) ||
            s.stall_location?.toLowerCase().includes(query) ||
            s.tenant_name?.toLowerCase().includes(query) ||
            s.business_name?.toLowerCase().includes(query)
        );
    });

    // Filter payments history based on search
    const filteredPayments = payments.filter((p) => {
        const query = searchTerm.toLowerCase();
        return (
            p.stall_number?.toLowerCase().includes(query) ||
            p.tenant_name?.toLowerCase().includes(query) ||
            p.business_name?.toLowerCase().includes(query) ||
            p.reference_number?.toLowerCase().includes(query) ||
            p.description?.toLowerCase().includes(query)
        );
    });

    return (
        <div className="container-fluid p-0">
            {/* Header */}
            <div className="d-flex flex-column flex-md-row justify-content-between align-items-md-center gap-3 mb-4 pb-3 border-bottom">
                <div>
                    <h3 className="fw-bold mb-1 d-flex align-items-center gap-2 text-dark">
                        <FaCreditCard className="text-primary" /> Commercial Stalls Billing & Payment Ledger
                    </h3>
                    <p className="text-muted mb-0">
                        Audit active stall rental dues, view payment methods (GCash, Maya, Bank Transfer, Cards), and inspect official receipts.
                    </p>
                </div>
                <div className="d-flex flex-wrap gap-2">
                    {isAdmin && (
                        <>
                            <button className="btn btn-outline-primary btn-sm" aria-expanded={showOtcPayments} onClick={() => setShowOtcPayments(open => !open)}><FaCoins /> Over-the-Counter Payments</button>
                            <button className="btn btn-success btn-sm" onClick={openOfficePayment}><FaCoins /> Record Walk-in Payment</button>
                            <button
                                className="btn btn-outline-warning btn-sm d-flex align-items-center gap-2 fw-semibold"
                                onClick={handleApplyLateFeesPrompt}
                            >
                                <FaExclamationTriangle /> Apply Late Fees
                            </button>
                            <button
                                className="btn btn-outline-primary btn-sm d-flex align-items-center gap-2 fw-semibold"
                                onClick={() => setShowGenerateModal(true)}
                            >
                                <FaCalendarAlt /> Run Due Billing
                            </button>
                            <button
                                className="btn btn-primary btn-sm d-flex align-items-center gap-2 px-3 fw-semibold shadow-sm"
                                onClick={() => setShowCreateModal(true)}
                            >
                                <FaPlus /> Create Custom Bill
                            </button>
                        </>
                    )}
                </div>
            </div>

            {loadError && <div className="alert alert-warning" role="alert">{loadError} <button className="btn btn-sm btn-outline-dark" onClick={() => loadData(true)}>Retry</button></div>}
            {isAdmin && showOtcPayments && <OtcPayments onReceipt={payment => {
                setSelectedReceipt(payment);
                setShowReceiptModal(true);
                loadData(false);
            }} />}
            {showOfficeModal && <div className="modal show d-block" role="dialog" aria-label="Record walk-in payment" style={{ backgroundColor: 'rgba(0,0,0,.5)', zIndex: 1060 }}>
                <div className="modal-dialog modal-dialog-centered modal-dialog-scrollable"><form className="modal-content" onSubmit={submitOfficePayment}>
                    <div className="modal-header"><h5 className="modal-title">Walk-in cash payment</h5><button type="button" className="btn-close" aria-label="Close walk-in payment" disabled={savingOffice} onClick={() => setShowOfficeModal(false)} /></div>
                    <div className="modal-body">
                        <p>Record cash received at the office. Pay the full invoice balance, including any late fee.</p>
                        <label className="form-label" htmlFor="office-invoice">Outstanding invoice</label>
                        <select id="office-invoice" className="form-select mb-3" required disabled={savingOffice} value={officeForm.invoice_id} onChange={e => setOfficeForm({ ...officeForm, invoice_id: e.target.value, amount_received: '' })}>
                            <option value="">Select tenant and bill</option>{officeInvoices.map(p => <option key={p.id} value={p.id}>{p.tenant_name} / {p.stall_number} / {p.description} / PHP {(Number(p.amount) + Number(p.late_fee || 0)).toFixed(2)} ({p.status})</option>)}
                        </select>
                        <CashTender id="office-amount" payable={officePayable} amount={officeForm.amount_received}
                            onChange={amount_received => setOfficeForm(form => ({ ...form, amount_received }))} disabled={savingOffice} />
                        <label className="form-label" htmlFor="office-receipt">Office receipt number</label>
                        <input id="office-receipt" className="form-control" required maxLength={100} value={officeForm.receipt_number} onChange={e => setOfficeForm({ ...officeForm, receipt_number: e.target.value })} />
                        <p className="small text-muted mt-3">Resolve any existing online checkout or submitted payment proof before accepting cash. Partial payments are not supported.</p>
                    </div>
                    <div className="modal-footer"><button type="button" className="btn btn-secondary" disabled={savingOffice} onClick={() => setShowOfficeModal(false)}>Cancel</button><button className="btn btn-success" disabled={savingOffice || !canConfirmOffice}>{savingOffice ? 'Recording...' : 'Confirm Cash Received'}</button></div>
                </form></div>
            </div>}
            {/* Quick KPI Overview */}
            {stats && (
                <div className="row g-3 mb-4">
                    <div className="col-12 col-sm-6 col-xl-3">
                        <div className="stat-card bg-white p-3 rounded-4 border shadow-sm d-flex align-items-center gap-3">
                            <div className="stat-icon-wrapper bg-success bg-opacity-10 text-success p-3 rounded-circle fs-4">
                                <FaMoneyBillWave />
                            </div>
                            <div>
                                <span className="text-muted small text-uppercase fw-semibold">Total Revenue Collected</span>
                                <h4 className="fw-bold mb-0 text-success">
                                    ₱{Number(stats.total_collected || 0).toLocaleString()}
                                </h4>
                                <small className="text-muted">{stats.paid || 0} Settled Invoices</small>
                            </div>
                        </div>
                    </div>

                    <div className="col-12 col-sm-6 col-xl-3">
                        <div className="stat-card bg-white p-3 rounded-4 border shadow-sm d-flex align-items-center gap-3">
                            <div className="stat-icon-wrapper bg-danger bg-opacity-10 text-danger p-3 rounded-circle fs-4">
                                <FaExclamationTriangle />
                            </div>
                            <div>
                                <span className="text-muted small text-uppercase fw-semibold">Total Outstanding Dues</span>
                                <h4 className="fw-bold mb-0 text-danger">
                                    ₱{Number(stats.total_outstanding || 0).toLocaleString()}
                                </h4>
                                <small className="text-danger fw-semibold">{stats.unpaid || 0} Stalls with Balance</small>
                            </div>
                        </div>
                    </div>

                    <div className="col-12 col-sm-6 col-xl-3">
                        <div className="stat-card bg-white p-3 rounded-4 border shadow-sm d-flex align-items-center gap-3">
                            <div className="stat-icon-wrapper bg-warning bg-opacity-10 text-warning p-3 rounded-circle fs-4">
                                <FaClock />
                            </div>
                            <div>
                                <span className="text-muted small text-uppercase fw-semibold">Today's Unpaid Dues</span>
                                <h4 className="fw-bold mb-0 text-warning">
                                    ₱{Number(stats.today_unpaid_amount || 0).toLocaleString()}
                                </h4>
                                <small className="text-muted">{stats.today_unpaid_count || 0} Dues Matured Today</small>
                            </div>
                        </div>
                    </div>

                    <div className="col-12 col-sm-6 col-xl-3">
                        <div className="stat-card bg-white p-3 rounded-4 border shadow-sm d-flex align-items-center gap-3">
                            <div className="stat-icon-wrapper bg-primary bg-opacity-10 text-primary p-3 rounded-circle fs-4">
                                <FaReceipt />
                            </div>
                            <div>
                                <span className="text-muted small text-uppercase fw-semibold">Overdue Invoices</span>
                                <h4 className="fw-bold mb-0 text-dark">{stats.overdue || 0}</h4>
                                <small className="text-muted">Subject to Late Penalties</small>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* View Mode Switcher & Search Bar */}
            <div className="card shadow-sm border-0 rounded-4 bg-white p-3 mb-4">
                <div className="row g-3 align-items-center">
                    <div className="col-12 col-md-5">
                        <div className="btn-group w-100 p-1 bg-light rounded-3 border">
                            <button
                                className={`btn btn-sm rounded-3 fw-bold ${
                                    viewMode === 'stalls_dues' ? 'btn-primary shadow-sm' : 'btn-light text-muted'
                                }`}
                                onClick={() => setViewMode('stalls_dues')}
                            >
                                <FaStore className="me-1" /> Stalls Dues & Rent Master (Top Priority)
                            </button>
                            <button
                                className={`btn btn-sm rounded-3 fw-bold ${
                                    viewMode === 'payment_history' ? 'btn-primary shadow-sm' : 'btn-light text-muted'
                                }`}
                                onClick={() => setViewMode('payment_history')}
                            >
                                <FaHistory className="me-1" /> All Payments & Receipts Ledger
                            </button>
                        </div>
                    </div>

                    <div className="col-12 col-md-4">
                        <div className="input-group input-group-sm">
                            <span className="input-group-text bg-light border-end-0">
                                <FaSearch className="text-muted" />
                            </span>
                            <input
                                type="text"
                                className="form-control border-start-0 bg-light"
                                placeholder="Search stall #, tenant name, or ref..."
                                value={searchTerm}
                                onChange={(e) => setSearchTerm(e.target.value)}
                            />
                        </div>
                    </div>

                    <div className="col-12 col-md-3 d-flex justify-content-md-end">
                        {viewMode === 'payment_history' && (
                            <select
                                className="form-select form-select-sm"
                                value={statusFilter}
                                onChange={(e) => setStatusFilter(e.target.value)}
                            >
                                <option value="">All Statuses</option>
                                <option value="paid">Paid & Settled</option>
                                <option value="unpaid">Unpaid / Due</option>
                                <option value="overdue">Overdue</option>
                                <option value="pending_verification">Pending Verification</option>
                            </select>
                        )}
                    </div>
                </div>
            </div>

            {/* ========================================================= */}
            {/* VIEW 1: STALLS DUES & MASTER RENT DIRECTORY (DEFAULT)      */}
            {/* ========================================================= */}
            {viewMode === 'stalls_dues' && (
                <div className="card shadow-sm border-0 rounded-4 overflow-hidden bg-white mb-4">
                    <div className="card-header bg-white p-3 border-bottom d-flex justify-content-between align-items-center">
                        <div>
                            <h6 className="fw-bold text-dark mb-0">Commercial Stalls Rent & Dues Roster</h6>
                            <small className="text-muted">
                                Stalls with outstanding dues and overdue rents are automatically sorted to the top.
                            </small>
                        </div>
                        <span className="badge bg-light text-primary border">
                            {filteredStalls.length} Stalls Registered
                        </span>
                    </div>

                    <div className="table-responsive">
                        <table className="table table-hover align-middle mb-0">
                            <thead className="table-light small text-uppercase">
                                <tr>
                                    <th className="ps-4">Stall Space</th>
                                    <th>Occupant / Merchant</th>
                                    <th>Contract Rent</th>
                                    <th>Current Active Due</th>
                                    <th>Total Outstanding</th>
                                    <th>Latest Settled Mode</th>
                                    <th className="text-end pe-4">Actions</th>
                                </tr>
                            </thead>
                            <tbody>
                                {loading ? (
                                    <tr>
                                        <td colSpan="7" className="text-center py-5 text-muted">
                                            <div className="spinner-border text-primary spinner-border-sm me-2" />
                                            Loading stalls dues directory...
                                        </td>
                                    </tr>
                                ) : filteredStalls.length === 0 ? (
                                    <tr>
                                        <td colSpan="7" className="text-center py-5 text-muted">
                                            No commercial stalls found matching query.
                                        </td>
                                    </tr>
                                ) : (
                                    filteredStalls.map((s) => {
                                        const hasActiveDue = s.active_due_status === 'unpaid' || s.active_due_status === 'overdue';
                                        const isOverdue = s.active_due_status === 'overdue';
                                        const latestMode = formatPaymentMode(s.latest_payment_method);

                                        return (
                                            <tr
                                                key={s.stall_id}
                                                className={
                                                    isOverdue
                                                        ? 'bg-danger bg-opacity-10'
                                                        : hasActiveDue
                                                        ? 'bg-warning bg-opacity-10'
                                                        : ''
                                                }
                                            >
                                                <td className="ps-4">
                                                    <div className="d-flex align-items-center gap-2">
                                                        <div
                                                            className={`p-2 rounded-3 text-white ${
                                                                isOverdue ? 'bg-danger' : hasActiveDue ? 'bg-warning text-dark' : 'bg-primary'
                                                            }`}
                                                        >
                                                            <FaStore />
                                                        </div>
                                                        <div>
                                                            <strong className="text-dark d-block">{s.stall_number}</strong>
                                                            <small className="text-muted">{s.stall_location || 'Commercial Area'}</small>
                                                        </div>
                                                    </div>
                                                </td>

                                                <td>
                                                    {s.tenant_name ? (
                                                        <div>
                                                            <div className="fw-semibold text-dark">{s.tenant_name}</div>
                                                            <small className="text-muted">{s.business_name || s.tenant_phone || 'Active Tenant'}</small>
                                                        </div>
                                                    ) : (
                                                        <span className="badge bg-secondary">Vacant / Unassigned</span>
                                                    )}
                                                </td>

                                                <td>
                                                    <strong className="text-dark">
                                                        ₱{Number((s.rent_type === 'daily' ? s.daily_rent : s.monthly_rent) || 0).toLocaleString()}
                                                    </strong>
                                                    <small className="text-muted d-block text-capitalize">
                                                        /{s.rent_type || 'monthly'}
                                                    </small>
                                                </td>

                                                <td>
                                                    {hasActiveDue ? (
                                                        <div>
                                                            <span
                                                                className={`badge ${
                                                                    isOverdue ? 'bg-danger' : 'bg-warning text-dark'
                                                                } text-uppercase px-2 py-1 mb-1`}
                                                            >
                                                                {s.active_due_status}
                                                            </span>
                                                            <div className="fw-bold text-danger">
                                                                ₱{Number(s.active_due_amount || 0).toLocaleString()}
                                                            </div>
                                                            <small className="text-muted font-monospace" style={{ fontSize: '0.72rem' }}>
                                                                Due: {new Date(s.active_due_date).toLocaleDateString()}
                                                            </small>
                                                        </div>
                                                    ) : (
                                                        <div className="text-success small fw-semibold d-flex align-items-center gap-1">
                                                            <FaCheckCircle /> All Dues Settled
                                                        </div>
                                                    )}
                                                </td>

                                                <td>
                                                    {Number(s.total_unpaid_amount || 0) > 0 ? (
                                                        <div>
                                                            <strong className="text-danger fs-6">
                                                                ₱{Number(s.total_unpaid_amount).toLocaleString()}
                                                            </strong>
                                                            <small className="text-muted d-block" style={{ fontSize: '0.72rem' }}>
                                                                {s.unpaid_invoices_count} Pending Invoices
                                                            </small>
                                                        </div>
                                                    ) : (
                                                        <span className="badge bg-success bg-opacity-10 text-success">₱0.00 Outstanding</span>
                                                    )}
                                                </td>

                                                <td>
                                                    {s.latest_payment_method ? (
                                                        <div>
                                                            <span className={`badge ${latestMode.badge} d-inline-flex align-items-center gap-1 mb-1`}>
                                                                {latestMode.icon} {latestMode.label}
                                                            </span>
                                                            {s.latest_reference_number && (
                                                                <div className="text-muted font-monospace" style={{ fontSize: '0.7rem' }}>
                                                                    Ref: {s.latest_reference_number}
                                                                </div>
                                                            )}
                                                        </div>
                                                    ) : (
                                                        <span className="text-muted small">No prior receipts</span>
                                                    )}
                                                </td>

                                                <td className="text-end pe-4">
                                                    <button
                                                        className="btn btn-sm btn-outline-primary d-inline-flex align-items-center gap-1 rounded-3 fw-semibold shadow-sm"
                                                        onClick={() => handleViewStallHistory(s)}
                                                    >
                                                        <FaHistory /> History & Receipts
                                                    </button>
                                                </td>
                                            </tr>
                                        );
                                    })
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* ========================================================= */}
            {/* VIEW 2: ALL PAYMENTS & RECEIPTS AUDIT TABLE               */}
            {/* ========================================================= */}
            {viewMode === 'payment_history' && (
                <div className="card shadow-sm border-0 rounded-4 overflow-hidden bg-white mb-4">
                    <div className="card-header bg-white p-3 border-bottom d-flex justify-content-between align-items-center">
                        <div>
                            <h6 className="fw-bold text-dark mb-0">Complete Receipts & Transactions Ledger</h6>
                            <small className="text-muted">Detailed breakdown of payment modes, reference numbers, and settlement timestamps.</small>
                        </div>
                        <span className="badge bg-light text-primary border">{filteredPayments.length} Records</span>
                    </div>

                    <div className="table-responsive">
                        <table className="table table-hover align-middle mb-0">
                            <thead className="table-light small text-uppercase">
                                <tr>
                                    <th className="ps-4">Receipt / Ref #</th>
                                    <th>Stall & Merchant</th>
                                    <th>Description</th>
                                    <th>Mode of Payment</th>
                                    <th>Amount Paid</th>
                                    <th>Settlement Date</th>
                                    <th>Status</th>
                                    <th className="text-end pe-4">Inspect Receipt</th>
                                </tr>
                            </thead>
                            <tbody>
                                {loading ? (
                                    <tr>
                                        <td colSpan="8" className="text-center py-5 text-muted">
                                            <div className="spinner-border text-primary spinner-border-sm me-2" />
                                            Loading payment transactions...
                                        </td>
                                    </tr>
                                ) : filteredPayments.length === 0 ? (
                                    <tr>
                                        <td colSpan="8" className="text-center py-5 text-muted">
                                            No payment records found.
                                        </td>
                                    </tr>
                                ) : (
                                    filteredPayments.map((p) => {
                                        const mode = formatPaymentMode(p.payment_method);
                                        return (
                                            <tr key={p.id}>
                                                <td className="ps-4">
                                                    <span className="font-monospace fw-bold text-dark">
                                                        {p.reference_number || `INV-${p.id.slice(0, 8).toUpperCase()}`}
                                                    </span>
                                                    {p.paymongo_checkout_id && (
                                                        <small className="text-muted d-block font-monospace" style={{ fontSize: '0.68rem' }}>
                                                            PM: {p.paymongo_checkout_id.slice(0, 12)}...
                                                        </small>
                                                    )}
                                                </td>

                                                <td>
                                                    <strong className="text-dark d-block">{p.stall_number || 'Stall Space'}</strong>
                                                    <small className="text-muted">{p.tenant_name || p.business_name || 'Tenant'}</small>
                                                </td>

                                                <td>
                                                    <span className="small text-dark">{p.description || 'Monthly Rental'}</span>
                                                </td>

                                                <td>
                                                    <span className={`badge ${mode.badge} d-inline-flex align-items-center gap-1`}>
                                                        {mode.icon} {mode.label}
                                                    </span>
                                                </td>

                                                <td>
                                                    <strong className="text-success fs-6">
                                                        ₱{Number(p.amount).toLocaleString()}
                                                    </strong>
                                                    {Number(p.late_fee || 0) > 0 && (
                                                        <small className="text-danger d-block font-monospace" style={{ fontSize: '0.7rem' }}>
                                                            +₱{Number(p.late_fee).toLocaleString()} Late Fee
                                                        </small>
                                                    )}
                                                </td>

                                                <td>
                                                    {p.payment_date ? (
                                                        <div>
                                                            <span className="small text-dark fw-semibold">
                                                                {new Date(p.payment_date).toLocaleDateString()}
                                                            </span>
                                                            <small className="text-muted d-block font-monospace" style={{ fontSize: '0.7rem' }}>
                                                                Due: {new Date(p.due_date).toLocaleDateString()}
                                                            </small>
                                                        </div>
                                                    ) : (
                                                        <span className="small text-muted font-monospace">
                                                            Due: {new Date(p.due_date).toLocaleDateString()}
                                                        </span>
                                                    )}
                                                </td>

                                                <td>
                                                    <span
                                                        className={`badge ${
                                                            p.status === 'paid'
                                                                ? 'bg-success'
                                                                : p.status === 'overdue'
                                                                ? 'bg-danger'
                                                                : 'bg-warning text-dark'
                                                        } text-uppercase px-2 py-1`}
                                                    >
                                                        {p.status.replace('_', ' ')}
                                                    </span>
                                                </td>

                                                <td className="text-end pe-4">
                                                    <button
                                                        className="btn btn-sm btn-outline-secondary d-inline-flex align-items-center gap-1 rounded-3"
                                                        onClick={() => handleInspectReceipt(p)}
                                                        title="View Receipt Details"
                                                    >
                                                        <FaReceipt /> Inspect
                                                    </button>
                                                </td>
                                            </tr>
                                        );
                                    })
                                )}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}

            {/* ========================================================= */}
            {/* MODAL 1: STALL PAYMENT HISTORY & RECEIPTS DRAWER          */}
            {/* ========================================================= */}
            {showStallHistoryModal && selectedStallHistory && (
                <div
                    className="modal show d-block"
                    tabIndex="-1"
                    style={{ backgroundColor: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(4px)', zIndex: 1055 }}
                >
                    <div className="modal-dialog modal-dialog-centered modal-lg">
                        <div className="modal-content border-0 shadow-lg rounded-4 overflow-hidden">
                            <div className="modal-header bg-primary text-white p-3">
                                <div>
                                    <h6 className="modal-title fw-bold mb-0">
                                        Payment & Dues Ledger: {selectedStallHistory.stall_number}
                                    </h6>
                                    <small className="text-white text-opacity-75">
                                        Merchant: {selectedStallHistory.tenant_name || 'No tenant'} • Rate: ₱{Number((selectedStallHistory.rent_type === 'daily' ? selectedStallHistory.daily_rent : selectedStallHistory.monthly_rent) || 0).toLocaleString()}/{selectedStallHistory.rent_type === 'daily' ? 'day' : 'mo'}
                                    </small>
                                </div>
                                <button
                                    type="button"
                                    className="btn-close btn-close-white"
                                    onClick={() => setShowStallHistoryModal(false)}
                                />
                            </div>

                            <div className="modal-body p-4 bg-light">
                                <div className="row g-3 mb-4">
                                    <div className="col-4">
                                        <div className="bg-white p-3 rounded-3 border text-center">
                                            <small className="text-muted d-block">Total Settled</small>
                                            <h5 className="fw-bold text-success mb-0 mt-1">
                                                ₱{Number(selectedStallHistory.total_paid_amount || 0).toLocaleString()}
                                            </h5>
                                        </div>
                                    </div>
                                    <div className="col-4">
                                        <div className="bg-white p-3 rounded-3 border text-center">
                                            <small className="text-muted d-block">Outstanding Balance</small>
                                            <h5 className="fw-bold text-danger mb-0 mt-1">
                                                ₱{Number(selectedStallHistory.total_unpaid_amount || 0).toLocaleString()}
                                            </h5>
                                        </div>
                                    </div>
                                    <div className="col-4">
                                        <div className="bg-white p-3 rounded-3 border text-center">
                                            <small className="text-muted d-block">Settled Receipts</small>
                                            <h5 className="fw-bold text-primary mb-0 mt-1">
                                                {selectedStallHistory.paid_invoices_count || 0} Invoices
                                            </h5>
                                        </div>
                                    </div>
                                </div>

                                <div className="card border-0 rounded-3 shadow-sm overflow-hidden bg-white">
                                    <div className="p-3 border-bottom">
                                        <h6 className="fw-bold text-dark mb-0">Historical Invoices & Settlement Receipts</h6>
                                    </div>
                                    <div className="table-responsive">
                                        <table className="table table-sm table-hover align-middle mb-0">
                                            <thead className="table-light small">
                                                <tr>
                                                    <th className="ps-3">Reference / Slip #</th>
                                                    <th>Description</th>
                                                    <th>Mode of Payment</th>
                                                    <th>Amount</th>
                                                    <th>Settled Date</th>
                                                    <th>Status</th>
                                                    <th className="text-end pe-3">Receipt</th>
                                                </tr>
                                            </thead>
                                            <tbody>
                                                {loadingHistory ? (
                                                    <tr>
                                                        <td colSpan="7" className="text-center py-4 text-muted">
                                                            <div className="spinner-border spinner-border-sm text-primary me-2" />
                                                            Loading history...
                                                        </td>
                                                    </tr>
                                                ) : stallHistoryPayments.length === 0 ? (
                                                    <tr>
                                                        <td colSpan="7" className="text-center py-4 text-muted">
                                                            No past payment records for this stall.
                                                        </td>
                                                    </tr>
                                                ) : (
                                                    stallHistoryPayments.map((shp) => {
                                                        const mode = formatPaymentMode(shp.payment_method);
                                                        return (
                                                            <tr key={shp.id}>
                                                                <td className="ps-3 font-monospace small fw-bold">
                                                                    {shp.reference_number || 'PENDING'}
                                                                </td>
                                                                <td className="small">{shp.description}</td>
                                                                <td>
                                                                    <span className={`badge ${mode.badge} d-inline-flex align-items-center gap-1`} style={{ fontSize: '0.7rem' }}>
                                                                        {mode.icon} {mode.label}
                                                                    </span>
                                                                </td>
                                                                <td className="fw-bold text-dark small">
                                                                    ₱{Number(shp.amount).toLocaleString()}
                                                                </td>
                                                                <td className="small text-muted font-monospace">
                                                                    {shp.payment_date ? new Date(shp.payment_date).toLocaleDateString() : `Due: ${new Date(shp.due_date).toLocaleDateString()}`}
                                                                </td>
                                                                <td>
                                                                    <span className={`badge ${
                                                                        shp.status === 'paid' ? 'bg-success' : 'bg-warning text-dark'
                                                                    } text-uppercase`} style={{ fontSize: '0.65rem' }}>
                                                                        {shp.status}
                                                                    </span>
                                                                </td>
                                                                <td className="text-end pe-3">
                                                                    <button
                                                                        className="btn btn-xs btn-outline-secondary py-0 px-2"
                                                                        onClick={() => handleInspectReceipt(shp)}
                                                                    >
                                                                        Inspect
                                                                    </button>
                                                                </td>
                                                            </tr>
                                                        );
                                                    })
                                                )}
                                            </tbody>
                                        </table>
                                    </div>
                                </div>
                            </div>

                            <div className="modal-footer bg-light p-3">
                                <button
                                    type="button"
                                    className="btn btn-sm btn-outline-secondary"
                                    onClick={() => setShowStallHistoryModal(false)}
                                >
                                    Close Ledger
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* ========================================================= */}
            {/* MODAL 2: OFFICIAL DIGITAL RECEIPT & BANK AUDIT DETAILS     */}
            {/* ========================================================= */}
            {showReceiptModal && selectedReceipt && (
                <div
                    className="modal show d-block"
                    tabIndex="-1"
                    style={{ backgroundColor: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(4px)', zIndex: 1060 }}
                >
                    <div className="modal-dialog modal-dialog-centered" style={{ maxWidth: '520px' }}>
                        <div className="modal-content border-0 shadow-lg rounded-4 overflow-hidden">
                            <div className="modal-header bg-dark text-white p-3 border-0">
                                <div className="d-flex align-items-center gap-2">
                                    <FaReceipt className="text-warning" size={20} />
                                    <h6 className="modal-title fw-bold mb-0">Official Digital Receipt & Verification</h6>
                                </div>
                                <button
                                    type="button"
                                    className="btn-close btn-close-white"
                                    onClick={() => setShowReceiptModal(false)}
                                />
                            </div>

                            <div className="modal-body p-4 bg-white">
                                <div className={`border border-secondary border-opacity-25 rounded-4 p-4 bg-light shadow-sm mb-3 ${selectedReceipt.payment_method === 'cash_office' ? 'otc-receipt-paper' : ''}`}>
                                    <div className="text-center border-bottom pb-3 mb-3">
                                        {selectedReceipt.payment_method === 'cash_office' && <img src={mr99Logo} width="64" height="64" className="object-fit-contain mb-2" alt="MR99" />}
                                        <h5 className="fw-bold text-dark mb-0">{selectedReceipt.payment_method === 'cash_office' ? 'MR99 COMMERCIAL STALL LEASING' : 'LEASEHUB COMMERCIAL CENTER'}</h5>
                                        <small className="text-muted">Official Payment Receipt & Proof of Settlement</small>
                                        <div className="mt-2">
                                            <span className={`badge ${
                                                selectedReceipt.status === 'paid' ? 'bg-success' : 'bg-warning text-dark'
                                            } text-uppercase px-3 py-1 fw-bold`}>
                                                {selectedReceipt.status === 'paid'
                                                    ? (selectedReceipt.payment_method === 'cash_office' ? 'PAID · VERIFIED & SETTLED' : 'VERIFIED & SETTLED')
                                                    : selectedReceipt.status}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="row g-2 small mb-3">
                                        <div className="col-6">
                                            <span className="text-muted d-block">Transaction Ref / Slip #:</span>
                                            <strong className="font-monospace text-primary fs-6">
                                                {selectedReceipt.reference_number || 'OR-PENDING'}
                                            </strong>
                                        </div>
                                        <div className="col-6 text-end">
                                            <span className="text-muted d-block">Settlement Timestamp:</span>
                                            <strong className="font-monospace text-dark">
                                                {selectedReceipt.otc?.confirmed_at
                                                    ? new Date(selectedReceipt.otc.confirmed_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' })
                                                    : selectedReceipt.payment_date
                                                    ? new Date(selectedReceipt.payment_date).toLocaleDateString()
                                                    : 'Not yet recorded'}
                                            </strong>
                                        </div>
                                        {selectedReceipt.otc && [
                                            ['Receipt number', selectedReceipt.reference_number],
                                            ['OTC payment reference', selectedReceipt.otc.reference],
                                            ['Period end', selectedReceipt.billing_period_end],
                                            ['Charge policy', selectedReceipt.billing_period_partial ? 'Full monthly rent for the final partial period' : null],
                                            ['Billing period', selectedReceipt.billing_period && new Date(selectedReceipt.billing_period).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila' })],
                                            ['Received by', selectedReceipt.otc.confirmed_by_name]
                                        ].map(([label, value]) => <div className="col-6 mt-2" key={label}>
                                            <span className="text-muted d-block">{label}</span>
                                            <strong className="text-break">{value || '—'}</strong>
                                        </div>)}

                                        <div className="col-6 mt-2">
                                            <span className="text-muted d-block">Commercial Stall:</span>
                                            <strong className="text-dark">{selectedReceipt.stall_number || 'Commercial Space'}</strong>
                                        </div>
                                        <div className="col-6 mt-2 text-end">
                                            <span className="text-muted d-block">Merchant / Tenant:</span>
                                            <strong className="text-dark">{selectedReceipt.tenant_name || 'Merchant'}</strong>
                                        </div>

                                        <div className="col-12 mt-2">
                                            <span className="text-muted d-block">Payment Mode / Channel:</span>
                                            <div className="mt-1">
                                                {(() => {
                                                    const m = formatPaymentMode(selectedReceipt.payment_method);
                                                    return (
                                                        <span className={`badge ${m.badge} p-2 d-inline-flex align-items-center gap-1.5`}>
                                                            {m.icon} {m.label}
                                                        </span>
                                                    );
                                                })()}
                                            </div>
                                        </div>
                                    </div>

                                    <div className="p-3 bg-white rounded-3 border mb-3">
                                        <div className="d-flex justify-content-between mb-1 small text-muted">
                                            <span>Invoice Dues Description:</span>
                                            <span>{selectedReceipt.description || 'Monthly Stall Lease'}</span>
                                        </div>
                                        <div className="d-flex justify-content-between mb-1 small text-muted">
                                            <span>Rental Amount:</span>
                                            <span>{selectedReceipt.payment_method === 'cash_office' ? cashMoney(cashCentavos(selectedReceipt.amount)) : `₱${Number(selectedReceipt.amount).toLocaleString()}`}</span>
                                        </div>
                                        {(selectedReceipt.payment_method === 'cash_office' || Number(selectedReceipt.late_fee || 0) > 0) && (
                                            <div className="d-flex justify-content-between mb-1 small text-danger">
                                                <span>Overdue Penalty Assessment:</span>
                                                <span>{selectedReceipt.payment_method === 'cash_office' ? cashMoney(cashCentavos(selectedReceipt.late_fee ?? 0)) : `+₱${Number(selectedReceipt.late_fee).toLocaleString()}`}</span>
                                            </div>
                                        )}
                                        <div className="d-flex justify-content-between pt-2 border-top fw-bold fs-5 text-success">
                                            <span>Total Paid Amount:</span>
                                            <span>{selectedReceipt.payment_method === 'cash_office' ? cashMoney(invoiceCentavos(selectedReceipt)) : `₱${(Number(selectedReceipt.amount) + Number(selectedReceipt.late_fee || 0)).toLocaleString()}`}</span>
                                        </div>
                                        {selectedReceipt.payment_method === 'cash_office' && selectedReceipt.cash_received_cents != null && selectedReceipt.change_given_cents != null && (
                                            <dl className="small mb-0 mt-2">
                                                <div className="d-flex justify-content-between gap-2"><dt>Cash Tendered</dt><dd className="mb-1">{cashMoney(selectedReceipt.cash_received_cents)}</dd></div>
                                                <div className="d-flex justify-content-between gap-2"><dt>Change Given</dt><dd className="mb-0">{cashMoney(selectedReceipt.change_given_cents)}</dd></div>
                                            </dl>
                                        )}
                                    </div>

                                    {selectedReceipt.proof_image && (
                                        <div className="border rounded-3 p-2 bg-white text-center">
                                            <small className="text-muted d-block mb-1">Attached Bank Deposit / Transfer Slip Proof:</small>
                                            <img
                                                src={attachmentURL(selectedReceipt.proof_image)}
                                                alt="Payment Proof"
                                                className="img-fluid rounded border"
                                                style={{ maxHeight: '180px', objectFit: 'contain' }}
                                            />
                                        </div>
                                    )}
                                </div>
                            </div>

                            <div className="modal-footer bg-light p-3 border-0 d-flex justify-content-between">
                                <button
                                    type="button"
                                    className="btn btn-outline-secondary btn-sm"
                                    onClick={() => setShowReceiptModal(false)}
                                >
                                    Close Receipt
                                </button>
                                <button
                                    type="button"
                                    className="btn btn-primary btn-sm px-3"
                                    onClick={() => window.print()}
                                >
                                    Print Official Receipt
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* ========================================================= */}
            {/* MODAL 3: GENERATE MONTHLY DUES BATCH                      */}
            {/* ========================================================= */}
            {showGenerateModal && (
                <div
                    className="modal show d-block"
                    tabIndex="-1"
                    style={{ backgroundColor: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(4px)', zIndex: 1050 }}
                >
                    <div className="modal-dialog modal-dialog-centered">
                        <div className="modal-content border-0 shadow-lg rounded-4 overflow-hidden">
                            <div className="modal-header bg-primary text-white p-3">
                                <h6 className="modal-title fw-bold">Automatic Lease Billing</h6>
                                <button
                                    type="button"
                                    className="btn-close btn-close-white"
                                    onClick={() => setShowGenerateModal(false)}
                                />
                            </div>
                            <form onSubmit={handleGenerateMonthlyInvoices}>
                                <div className="modal-body p-4">
                                    {billingStatus?.lastError && <p className="text-danger" role="alert">{billingStatus.lastError}</p>}
                                    <p className="small text-muted">Last successful automatic check: {billingStatus?.lastSuccess ? new Date(billingStatus.lastSuccess).toLocaleString() : 'Waiting for the billing worker'}</p>
                                    <p>Bills are issued automatically from each active lease start date: the next day for daily rent, or the same day next month for monthly rent.</p>
                                    <p>For shorter months, billing uses the last day of the month. This check issues only bills already due and skips existing bills. Keep the server running for automatic delivery.</p>
                                </div>
                                <div className="modal-footer bg-light p-3">
                                    <button
                                        type="button"
                                        className="btn btn-outline-secondary btn-sm"
                                        onClick={() => setShowGenerateModal(false)}
                                    >
                                        Cancel
                                    </button>
                                    <button type="submit" className="btn btn-primary btn-sm px-4 fw-semibold">
                                        Issue Due Bills Now
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                </div>
            )}

            {/* ========================================================= */}
            {/* MODAL 4: CREATE SINGLE CUSTOM BILL                        */}
            {/* ========================================================= */}
            {showCreateModal && (
                <div
                    className="modal show d-block"
                    tabIndex="-1"
                    style={{ backgroundColor: 'rgba(15, 23, 42, 0.65)', backdropFilter: 'blur(4px)', zIndex: 1050 }}
                >
                    <div className="modal-dialog modal-dialog-centered">
                        <div className="modal-content border-0 shadow-lg rounded-4 overflow-hidden">
                            <div className="modal-header bg-primary text-white p-3">
                                <h6 className="modal-title fw-bold">Issue Custom Billing Invoice</h6>
                                <button
                                    type="button"
                                    className="btn-close btn-close-white"
                                    onClick={() => setShowCreateModal(false)}
                                />
                            </div>
                            <form onSubmit={handleCreateBillSubmit}>
                                <div className="modal-body p-4 bg-white">
                                    <div className="mb-3">
                                        <label className="form-label small fw-semibold">Select Tenant / Merchant</label>
                                        <select
                                            className="form-select"
                                            required
                                            value={newBill.tenant_id}
                                            onChange={(e) => setNewBill({ ...newBill, tenant_id: e.target.value })}
                                        >
                                            <option value="">-- Choose Tenant --</option>
                                            {tenants.map((t) => (
                                                <option key={t.id} value={t.id}>
                                                    {t.stall_number ? `[Stall ${t.stall_number}] ` : ''}{t.name} ({t.business_name || 'Merchant'})
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <div className="mb-3">
                                        <label className="form-label small fw-semibold">Billable Amount (₱)</label>
                                        <input
                                            type="number"
                                            className="form-control"
                                            required
                                            min="1"
                                            placeholder="e.g. 15000"
                                            value={newBill.amount}
                                            onChange={(e) => setNewBill({ ...newBill, amount: e.target.value })}
                                        />
                                    </div>

                                    <div className="mb-3">
                                        <label className="form-label small fw-semibold">Payment Due Date</label>
                                        <input
                                            type="date"
                                            className="form-control"
                                            required
                                            value={newBill.due_date}
                                            onChange={(e) => setNewBill({ ...newBill, due_date: e.target.value })}
                                        />
                                    </div>

                                    <div className="mb-3">
                                        <label className="form-label small fw-semibold">Description / Purpose</label>
                                        <input
                                            type="text"
                                            className="form-control"
                                            placeholder="e.g. Utility charge or additional tenant fee"
                                            value={newBill.description}
                                            onChange={(e) => setNewBill({ ...newBill, description: e.target.value })}
                                        />
                                    </div>
                                </div>
                                <div className="modal-footer bg-light p-3">
                                    <button
                                        type="button"
                                        className="btn btn-outline-secondary btn-sm"
                                        onClick={() => setShowCreateModal(false)}
                                    >
                                        Cancel
                                    </button>
                                    <button type="submit" className="btn btn-primary btn-sm px-4 fw-semibold">
                                        Issue Invoice
                                    </button>
                                </div>
                            </form>
                        </div>
                    </div>
                </div>
            )}

            {/* Reusable Confirmation Dialog Modal */}
            <ConfirmModal
                isOpen={confirmDialog.isOpen}
                title={confirmDialog.title}
                message={confirmDialog.message}
                type={confirmDialog.type}
                confirmText={confirmDialog.confirmText}
                cancelText={confirmDialog.cancelText}
                details={confirmDialog.details}
                onConfirm={confirmDialog.onConfirm}
                onClose={() => setConfirmDialog((prev) => ({ ...prev, isOpen: false }))}
            />
        </div>
    );
};

export default PaymentList;
