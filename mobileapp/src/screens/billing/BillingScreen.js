import React, { useState, useEffect, useRef } from 'react';
import {
    AppState,
    View,
    Text,
    StyleSheet,
    FlatList,
    TouchableOpacity,
    Modal,
    ActivityIndicator,
    Alert,
    Image,
    ScrollView
} from 'react-native';

import * as WebBrowser from 'expo-web-browser';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../context/AuthContext';
import api from '../../config/api';
import { theme } from '../../styles/theme';
import OtcReferenceModal, { billingDate, peso } from './OtcReferenceModal';

const PAYMENT_CHANNELS = [
    { id: 'gcash', label: 'GCash (E-Wallet)', icon: 'phone-portrait-outline', color: '#007DFE' },
    { id: 'paymaya', label: 'Maya (E-Wallet)', icon: 'wallet-outline', color: '#059669' },
    { id: 'bpi_online', label: 'BPI Online Banking', icon: 'business-outline', color: '#DC2626' },
    { id: 'card', label: 'Credit / Debit Card', icon: 'card-outline', color: '#1E293B' },
    { id: 'grab_pay', label: 'GrabPay (E-Wallet)', icon: 'car-outline', color: '#10B981' },
    { id: 'bank_transfer', label: 'Bank Transfer (BPI / BDO)', icon: 'swap-horizontal-outline', color: '#0284C7' },
    { id: 'cash', label: 'Cash Counter Deposit', icon: 'cash-outline', color: '#64748B' }
];

const RECEIPT_MODES = [
    { id: 'all', label: 'All Payment Modes' },
    { id: 'cash', label: 'Cash Office' },
    { id: 'online', label: 'Online Payment' }
];

// PayMongo settlements and explicit online channels from legacy payment records.
const ONLINE_RECEIPT_METHODS = new Set([
    'paymongo_online', 'qrph', 'gcash', 'manual_gcash', 'paymaya', 'maya', 'manual_maya',
    'bpi_online', 'unionbank', 'card', 'grab_pay', 'bank_transfer'
]);

const BillingScreen = ({ navigation, route } = {}) => {
    const { user } = useAuth();
    const [loadError, setLoadError] = useState('');
    const [onlineStatus, setOnlineStatus] = useState({ready:false});
    const [payments, setPayments] = useState([]);
    const [leases, setLeases] = useState([]);
    const [stallFilter, setStallFilter] = useState(null);
    const [rentalFilter, setRentalFilter] = useState(null);
    const [stallMenuOpen, setStallMenuOpen] = useState(false);
    const [loading, setLoading] = useState(true);
    const [activeTab, setActiveTab] = useState('unpaid'); // 'unpaid', 'history', 'stalls_history'
    const [receiptMode, setReceiptMode] = useState(RECEIPT_MODES[0]);
    const [receiptModesExpanded, setReceiptModesExpanded] = useState(false);
    const [refreshingReceipts, setRefreshingReceipts] = useState(false);

    // Payment Checkout Modal
    const [selectedPayment, setSelectedPayment] = useState(null);
    const [showPayModal, setShowPayModal] = useState(false);
    const [processingPayment, setProcessingPayment] = useState(false);
    const [otcRequest, setOtcRequest] = useState(null);
    const [creatingOtc, setCreatingOtc] = useState(false);
    const requestingOtc = useRef(false);
    const startingOnline = useRef(false);

    // Digital Receipt Modal
    const [contractHistory, setContractHistory] = useState(null);
    const [selectedReceipt, setSelectedReceipt] = useState(null);
    const [showReceiptModal, setShowReceiptModal] = useState(false);
    const [pendingReturnId, setPendingReturnId] = useState(null);
    const [pendingReturnStatus, setPendingReturnStatus] = useState('unknown');
    const [checkingReturn, setCheckingReturn] = useState(false);
    const verifyingReturns = useRef(new Set());
    const receiptReturns = useRef(new Set());

    async function loadContractHistory(id) {
        setContractHistory({ id, loading: true });
        try {
            const { data } = await api.get('/tenants/' + encodeURIComponent(id) + '/contract-documents');
            if (!data.success || !Array.isArray(data.data)) throw new Error('Contract history unavailable.');
            setContractHistory(current => current?.id === id ? { id, documents: data.data } : current);
        } catch (error) {
            setContractHistory(current => current?.id === id ? { id, error: error.response?.data?.message || 'Unable to load contract history.' } : current);
        }
    }

    async function viewContract(id, version) {
        try {
            const path = version ? '/contract-documents/' + encodeURIComponent(version) : '/contract-document';
            const { data } = await api.get('/tenants/' + encodeURIComponent(id) + path);
            const url = new URL(data.data.url);
            if (url.protocol !== 'https:') throw new Error('Invalid document URL');
            await WebBrowser.openBrowserAsync(url.href);
        } catch (error) {
            Alert.alert('Lease Contract', error.response?.data?.message || 'Unable to open the contract PDF. Tap the version again to request a fresh link.');
        }
    }

    async function generateOtc() {
        if (!selectedPayment || requestingOtc.current || startingOnline.current) return;
        requestingOtc.current = true;
        setCreatingOtc(true);
        try {
            const { data } = await api.post(`/payments/${selectedPayment.id}/otc-request`);
            setShowPayModal(false);
            setOtcRequest(data.data);
        } catch (error) {
            Alert.alert('Cash Payment', error.response?.data?.message || 'Unable to load the payment reference. Check your connection and try again.');
            loadBilling();
        } finally {
            requestingOtc.current = false;
            setCreatingOtc(false);
        }
    }

    async function viewOtcReceipt(request) {
        const { data } = await api.get(`/payments/${request.payment_id}`);
        if (data.data?.status !== 'paid') throw new Error('Settlement is still loading');
        setOtcRequest(null);
        setSelectedReceipt({ ...data.data, otc: request });
        setShowReceiptModal(true);
        loadBilling();
    }

    async function openHistoryReceipt(payment) {
        let otc;
        if (payment.payment_method === 'cash_office' && payment.reference_number?.startsWith('OTC-')) {
            try {
                const { data } = await api.get(`/payments/${payment.id}/otc-request`);
                if (data.data?.status === 'completed') otc = data.data;
            } catch {
                // The already loaded paid invoice can still be used to view the receipt.
            }
        }
        setSelectedReceipt({ ...payment, otc });
        setShowReceiptModal(true);
    }

    useEffect(() => {
        if (!route?.params?.showLeases) return;
        setRentalFilter(route.params.rentalId || null);
        setStallFilter(null);
        setActiveTab('stalls_history');
        navigation?.setParams({ showLeases: undefined });
    }, [route?.params?.showLeases]);

    useEffect(() => {
        const id = route?.params?.rentalId;
        if (!id) return;
        setRentalFilter(id);
        setStallFilter(null);
        setActiveTab(route.params.showLeases ? 'stalls_history' : 'unpaid');
        navigation?.setParams({ rentalId: undefined });
    }, [route?.params?.rentalId]);

    useEffect(() => {
        const id = route?.params?.billingInvoiceId;
        if (!id) return;
        navigation?.setParams({ billingInvoiceId: undefined });
        setActiveTab('unpaid');
        api.get('/payments/' + encodeURIComponent(id)).then(({ data }) => {
            const invoice = data.data;
            if (!data.success || !invoice) throw new Error('Invoice unavailable');
            setRentalFilter(invoice.tenant_id);
            if (invoice.status === 'paid') {
                setActiveTab('history');
                return openHistoryReceipt(invoice);
            }
            if (['unpaid', 'overdue'].includes(invoice.status)) handleOpenPayModal(invoice);
        }).catch(() => Alert.alert('Invoice Unavailable', 'Open Active Bills to try again.'));
    }, [route?.params?.billingInvoiceId]);

    useEffect(() => {
        const id = route?.params?.paymentReceiptId || route?.params?.cashReceiptId;
        if (!id) return;
        navigation?.setParams({ cashReceiptId: undefined, paymentReceiptId: undefined });
        setActiveTab('history');
        api.get(`/payments/${encodeURIComponent(id)}`).then(({ data }) => {
            if (data.data?.status !== 'paid') throw new Error('Receipt unavailable');
            openHistoryReceipt(data.data);
        }).catch(() => Alert.alert('Receipt Unavailable', 'Open the Receipts tab to try again.'));
        loadBilling();
    }, [route?.params?.cashReceiptId, route?.params?.paymentReceiptId]);

    useEffect(() => {
        loadBilling(true);
        // Limit background API usage on free hosting.
        const poll = setInterval(() => {
            if (AppState.currentState === 'active') loadBilling(false);
        }, 60000);
        return () => clearInterval(poll);
    }, []);

    const loadBilling = async (isInitial = false) => {
        try {
            if (isInitial) setLoading(true);
            const [tenRes, payRes, onlineRes] = await Promise.allSettled([
                api.get('/tenants'),
                api.get('/payments'),
                api.get('/payments/online-status')
            ]);

            if (payRes.status === 'rejected') throw payRes.reason;
            setLoadError('');
            setOnlineStatus(onlineRes.status==='fulfilled' ? onlineRes.value.data.data : {ready:false,message:'Unable to check online payment availability. Please retry.'});
            if (tenRes.status === 'fulfilled' && tenRes.value.data?.success) {
                const list = tenRes.value.data.data || [];
                setLeases(list.filter(lease => lease.user_id === user?.id));
            }

            if (payRes.status === 'fulfilled' && payRes.value.data?.success) {
                // The API scopes invoices to the authenticated account, including lease history.
                setPayments(payRes.value.data.data || []);
            }
        } catch (error) {
            setLoadError('Unable to load your bills. Please retry.');
        } finally {
            setLoading(false);
        }
    };

    const verifyReturnedPayment = async (paymentId, checkoutId, statusHint = 'unknown') => {
        const key = String(paymentId || '').toLowerCase();
        if (!key || verifyingReturns.current.has(key)) return;
        verifyingReturns.current.add(key);
        setCheckingReturn(true);
        try {
            const verification = await api.post(
                `/payments/${encodeURIComponent(paymentId)}/verify-paymongo`,
                checkoutId ? { checkout_id: checkoutId } : {}
            );
            const refreshed = await api.get('/payments');
            const updatedPayments = refreshed.data?.data || [];
            setPayments(updatedPayments);
            const exactInvoice = updatedPayments.find(payment =>
                String(payment.id) === String(paymentId) && payment.status === 'paid'
            );

            if (verification.data?.data?.status === 'paid' && exactInvoice) {
                setPendingReturnId(null);
                if (!receiptReturns.current.has(key)) {
                    receiptReturns.current.add(key);
                    setSelectedReceipt(exactInvoice);
                    setShowReceiptModal(true);
                }
            } else {
                setPendingReturnId(paymentId);
                setPendingReturnStatus(statusHint);
            }
        } catch (error) {
            setPendingReturnId(paymentId);
            setPendingReturnStatus(statusHint);
            const cancelled = statusHint === 'cancelled' || statusHint === 'failed';
            Alert.alert(cancelled ? 'Checkout Not Completed' : 'Payment Not Confirmed', cancelled
                ? 'The checkout was not completed. Your invoice remains unpaid. You can check again if you completed the QR payment.'
                : error.response?.data?.message || 'The payment is not confirmed yet. You can check again shortly.');
        } finally {
            verifyingReturns.current.delete(key);
            setCheckingReturn(false);
        }
    };

    useEffect(() => {
        const paymentReturn = route?.params?.paymentReturn;
        if (!paymentReturn?.paymentId) return;
        setPendingReturnId(paymentReturn.paymentId);
        setPendingReturnStatus(paymentReturn.status || 'unknown');
        void verifyReturnedPayment(paymentReturn.paymentId, undefined, paymentReturn.status || 'unknown');
        navigation?.setParams({ paymentReturn: undefined });
    }, [route?.params?.paymentReturn?.paymentId]);

    // Open Payment Channel Modal
    const handleOpenPayModal = (payment) => {
        setSelectedPayment(payment);
        setShowPayModal(true);
    };

    // Pay with PayMongo Gateway and handle app return
const handlePaymongoGatewayCheckout = async () => {
    if (!selectedPayment || !onlineStatus.ready || startingOnline.current || requestingOtc.current) return;
    startingOnline.current = true;

    try {
        setProcessingPayment(true);

        const paymentId = selectedPayment.id;

        // 1. Create PayMongo checkout session
        const res = await api.post(
            `/payments/${paymentId}/paymongo-checkout`
        );

        if (!res.data?.success) {
            Alert.alert(
                'PayMongo Error',
                'Unable to initiate PayMongo gateway session.'
            );
            return;
        }

        const { checkoutUrl, checkoutId } = res.data.data;

        if (!checkoutUrl || !checkoutId) {
            Alert.alert(
                'PayMongo Error',
                'Missing checkout information. Please try again.'
            );
            return;
        }

        // 2. Close payment modal
        setShowPayModal(false);

        // 3. Open checkout and wait for return to leasehub://
        const browserResult = await WebBrowser.openAuthSessionAsync(
            checkoutUrl,
            'leasehub://payment-return'
        );

        // 4. Check whether the user returned to the app
        if (browserResult.type === 'success') {
            const returnedUrl = browserResult.url || '';
            const isPaymentReturn = returnedUrl.startsWith(
                'leasehub://payment-return'
            );

            if (!isPaymentReturn) {
                Alert.alert(
                    'Payment Not Confirmed',
                    'Unexpected return link. Please check your billing history.'
                );
                return;
            }
        }

        // Verify through the authenticated API; the return URL is only a routing hint.
        await verifyReturnedPayment(paymentId, checkoutId);

    } catch (error) {
        console.error(
            'PayMongo Checkout Error:',
            error.response?.data || error.message
        );

        Alert.alert(
            'Payment Not Confirmed',
            error.response?.data?.message ||
            'Unable to verify payment. Please refresh your billing history before trying again.'
        );

        await loadBilling(false);

    } finally {
        startingOnline.current = false;
        setProcessingPayment(false);
    }
};


    const stallOptions = new Map();
    for (const entry of [...leases, ...payments]) {
        if (entry.stall_id && !stallOptions.has(entry.stall_id)) {
            stallOptions.set(entry.stall_id, entry.stall_number || 'Assigned stall');
        }
    }
    const requestedLease = leases.find(lease => lease.id === rentalFilter) ||
        payments.find(payment => payment.tenant_id === rentalFilter);
    const selectedStall = rentalFilter ? requestedLease?.stall_id : stallFilter;
    const scopedPayments = payments.filter(payment => rentalFilter ? payment.tenant_id === rentalFilter :
        !stallFilter || payment.stall_id === stallFilter);
    const scopedLeases = leases.filter(lease => rentalFilter ? lease.id === rentalFilter :
        !stallFilter || lease.stall_id === stallFilter);
    const payableStatuses = ['unpaid', 'overdue', 'pending_verification'];
    const outstanding = scopedPayments.reduce((total, invoice) => payableStatuses.includes(invoice.status) ?
        total + Math.round(Number(invoice.amount) * 100) + Math.round(Number(invoice.late_fee || 0) * 100) : total, 0);
    const unpaidInvoices = scopedPayments.filter(payment => payableStatuses.includes(payment.status));
    const paidInvoices = scopedPayments.filter(payment => payment.status === 'paid');
    const totalReceipts = payments.filter(payment => payment.status === 'paid').length;
    const visibleReceipts = receiptMode.id === 'all' ? paidInvoices : paidInvoices.filter(({ payment_method }) => (
        receiptMode.id === 'cash' ? payment_method === 'cash_office' : ONLINE_RECEIPT_METHODS.has(payment_method)
    ));

    const refreshReceipts = async () => {
        setRefreshingReceipts(true);
        try {
            await loadBilling();
        } finally {
            setRefreshingReceipts(false);
        }
    };

    const renderUnpaidItem = ({ item }) => (
        <View style={styles.invoiceCard}>
            <View style={styles.invoiceTop}>
                <View>
                    <Text style={styles.invoiceStall}>{item.stall_number || 'COMMERCIAL STALL'}</Text>
                    <Text style={styles.invoiceDesc}>{item.description || 'Stall Rental Fee'}</Text>
                    {item.billing_period && <Text style={styles.invoiceDesc}>{item.billing_type} · Billing period {billingDate(item.billing_period)}{item.billing_period_end ? ' to ' + billingDate(item.billing_period_end) : ''}</Text>}
                    <Text style={styles.invoiceDesc}>Rent {peso(item.amount)} ? Late fee {peso(item.late_fee)}</Text>
                    {item.billing_period_partial && <Text style={styles.invoiceDesc}>Final partial period - full monthly rent</Text>}
                </View>
                <View style={[styles.unpaidPill, item.status === 'overdue' ? styles.overduePill : null]}>
                    <Text style={[styles.unpaidPillText, item.status === 'overdue' ? styles.overduePillText : null]}>
                        {item.status}
                    </Text>
                </View>
            </View>

            <View style={styles.amountBox}>
                <View>
                    <Text style={styles.amountLabel}>Total Amount Due</Text>
                    <Text style={styles.amountVal}>₱{(Number(item.amount) + Number(item.late_fee || 0)).toLocaleString()}</Text>
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                    <Text style={styles.amountLabel}>Due Date</Text>
                    <Text style={styles.dueDateVal}>{new Date(item.due_date).toLocaleDateString()}</Text>
                </View>
            </View>

            {['unpaid', 'overdue'].includes(item.status) && <>
            <TouchableOpacity
                style={styles.paymongoBtn}
                onPress={() => handleOpenPayModal(item)}
            >
                <Ionicons name="qr-code-outline" size={18} color="#fff" />
                <Text style={styles.paymongoBtnText}>Pay Rent</Text>
            </TouchableOpacity>
            <Text style={styles.paymongoChannelsText}>
                QR Ph: GCash, Maya, MariBank and participating banks or wallets
            </Text>
            </>}
        </View>
    );

    const renderPaidItem = ({ item }) => {
        const channel = PAYMENT_CHANNELS.find((c) => c.id === item.payment_method) || { label: item.payment_method?.replace('_', ' ').toUpperCase() || 'Digital Pay' };
        return (
            <View style={styles.historyCard}>
                <View style={styles.historyTop}>
                    <View>
                        <Text style={styles.historyStall}>{item.stall_number || 'COMMERCIAL STALL'}</Text>
                        <Text style={styles.historyRef}>Ref: {item.reference_number || 'SETTLED'}</Text>
                        <Text style={styles.historyRef}>{item.billing_period ? `Period ${billingDate(item.billing_period)} · ` : ''}Due {billingDate(item.due_date)}</Text>
                    </View>
                    <View style={styles.paidBadge}>
                        <Ionicons name="checkmark-circle" size={14} color="#059669" />
                        <Text style={styles.paidBadgeText}>PAID</Text>
                    </View>
                </View>

                <View style={styles.historyMid}>
                    <Text style={styles.historyPaidLabel}>Settled Amount:</Text>
                    <Text style={styles.historyPaidVal}>₱{(Number(item.amount) + Number(item.late_fee || 0)).toLocaleString()}</Text>
                </View>

                <View style={styles.historyBottom}>
                    <Text style={styles.historyMethod}>Mode: {channel.label}</Text>
                    <TouchableOpacity
                        style={styles.receiptBtn}
                        onPress={() => {
                            openHistoryReceipt(item);
                        }}
                    >
                        <Ionicons name="receipt-outline" size={14} color={theme.colors.primary} />
                        <Text style={styles.receiptBtnText}>View Receipt</Text>
                    </TouchableOpacity>
                </View>
            </View>
        );
    };

    return (
        <View style={styles.container}>
            {/* Tab Pills */}
            <View style={styles.tabContainer}>
                <TouchableOpacity
                    style={[styles.tabBtn, activeTab === 'unpaid' && styles.tabBtnActive]}
                    onPress={() => {
                        setReceiptModesExpanded(false);
                        setActiveTab('unpaid');
                    }}
                >
                    <Text style={[styles.tabBtnText, activeTab === 'unpaid' && styles.tabBtnTextActive]}>
                        Active Bills ({unpaidInvoices.length})
                    </Text>
                </TouchableOpacity>

                <TouchableOpacity
                    style={[styles.tabBtn, activeTab === 'history' && styles.tabBtnActive]}
                    onPress={() => setActiveTab('history')}
                >
                    <Text style={[styles.tabBtnText, activeTab === 'history' && styles.tabBtnTextActive]}>
                        Receipts ({totalReceipts})
                    </Text>
                </TouchableOpacity>

                <TouchableOpacity
                    style={[styles.tabBtn, activeTab === 'stalls_history' && styles.tabBtnActive]}
                    onPress={() => {
                        setReceiptModesExpanded(false);
                        setActiveTab('stalls_history');
                    }}
                >
                    <Text style={[styles.tabBtnText, activeTab === 'stalls_history' && styles.tabBtnTextActive]}>
                        My Lease
                    </Text>
                </TouchableOpacity>
            </View>

            {!loading && (stallOptions.size > 0 || rentalFilter) && (
                <View style={styles.receiptFilter}>
                    <Text style={styles.receiptFilterLabel}>Stall</Text>
                    <TouchableOpacity style={styles.receiptModeButton} accessibilityRole="button"
                        accessibilityState={{ expanded: stallMenuOpen }} onPress={() => setStallMenuOpen(open => !open)}>
                        <Ionicons name="storefront-outline" size={18} color={theme.colors.primary} />
                        <Text style={styles.receiptModeText}>{stallOptions.get(selectedStall) || (rentalFilter ? 'Selected rental' : 'All Stalls')}</Text>
                        <Ionicons name={stallMenuOpen ? 'chevron-up' : 'chevron-down'} size={18} color={theme.colors.textMuted} />
                    </TouchableOpacity>
                    {stallMenuOpen && (
                        <ScrollView keyboardShouldPersistTaps="handled" style={[styles.receiptModeMenu, { maxHeight: 180 }]}>
                            {[[null, 'All Stalls'], ...stallOptions].map(([id, label]) => (
                                <TouchableOpacity key={id || 'all'} style={styles.receiptModeOption} accessibilityRole="radio"
                                    accessibilityState={{ checked: id === selectedStall }}
                                    onPress={() => { setStallFilter(id); setRentalFilter(null); setStallMenuOpen(false); }}>
                                    <Text style={styles.receiptModeText}>{label}</Text>
                                </TouchableOpacity>
                            ))}
                        </ScrollView>
                    )}
                    {activeTab === 'unpaid' && !loadError && <Text style={styles.receiptCount}>Outstanding balance: {peso(outstanding / 100)}</Text>}
                </View>
            )}

            {pendingReturnId && (
                <View style={styles.returnPendingBox}>
                    <Text style={styles.returnPendingText}>{pendingReturnStatus === 'cancelled' || pendingReturnStatus === 'failed'
                        ? 'Checkout was not completed. The invoice is not marked paid.'
                        : 'Payment confirmation is still pending.'}</Text>
                    <TouchableOpacity disabled={checkingReturn} onPress={() => verifyReturnedPayment(pendingReturnId, undefined, pendingReturnStatus)}>
                        <Text style={styles.returnPendingAction}>{checkingReturn ? 'Checking…' : 'Check payment status'}</Text>
                    </TouchableOpacity>
                </View>
            )}

            {loading ? (
                <View style={styles.centerLoader}>
                    <ActivityIndicator size="large" color={theme.colors.primary} />
                </View>
            ) : loadError ? (
                <View style={styles.emptyCard}><Text>{loadError}</Text><TouchableOpacity onPress={() => loadBilling(true)}><Text>Retry</Text></TouchableOpacity></View>
            ) : activeTab === 'unpaid' ? (
                <FlatList
                    data={unpaidInvoices}
                    keyExtractor={(item) => item.id}
                    renderItem={renderUnpaidItem}
                    contentContainerStyle={styles.listContainer}
                    ListEmptyComponent={
                        <View style={styles.emptyCard}>
                            <Ionicons name="checkmark-done-circle" size={48} color={theme.colors.success} />
                            <Text style={styles.emptyTitle}>All Caught Up!</Text>
                            <Text style={styles.emptySub}>No outstanding rent or overdue bills for your stall.</Text>
                        </View>
                    }
                />
            ) : activeTab === 'history' ? (
                <FlatList
                    key="receipts"
                    data={visibleReceipts}
                    keyExtractor={(item) => item.id}
                    renderItem={renderPaidItem}
                    contentContainerStyle={styles.listContainer}
                    refreshing={refreshingReceipts}
                    onRefresh={refreshReceipts}
                    ListHeaderComponent={
                        <View style={styles.receiptFilter}>
                            <Text style={styles.receiptFilterLabel}>Payment Mode</Text>
                            <TouchableOpacity
                                style={styles.receiptModeButton}
                                accessibilityRole="button"
                                accessibilityLabel={`Payment Mode, ${receiptMode.label}`}
                                accessibilityState={{ expanded: receiptModesExpanded }}
                                onPress={() => setReceiptModesExpanded(expanded => !expanded)}
                            >
                                <Ionicons name="filter-outline" size={18} color={theme.colors.primary} />
                                <Text style={styles.receiptModeText}>{receiptMode.label}</Text>
                                <Ionicons name={receiptModesExpanded ? 'chevron-up' : 'chevron-down'} size={18} color={theme.colors.textMuted} />
                            </TouchableOpacity>
                            {receiptModesExpanded && (
                                <View style={styles.receiptModeMenu}>
                                    {RECEIPT_MODES.map(mode => (
                                        <TouchableOpacity
                                            key={mode.id}
                                            style={[styles.receiptModeOption, mode.id === receiptMode.id && styles.receiptModeOptionSelected]}
                                            accessibilityRole="radio"
                                            accessibilityState={{ checked: mode.id === receiptMode.id }}
                                            onPress={() => {
                                                setReceiptMode(mode);
                                                setReceiptModesExpanded(false);
                                            }}
                                        >
                                            <Text style={styles.receiptModeText}>{mode.label}</Text>
                                            {mode.id === receiptMode.id && <Ionicons name="checkmark" size={18} color={theme.colors.primary} />}
                                        </TouchableOpacity>
                                    ))}
                                </View>
                            )}
                            <Text style={styles.receiptCount} accessibilityLiveRegion="polite">
                                Showing {visibleReceipts.length} of {paidInvoices.length} {paidInvoices.length === 1 ? 'receipt' : 'receipts'}
                            </Text>
                        </View>
                    }
                    ListEmptyComponent={
                        <View style={styles.emptyCard}>
                            <Ionicons name="receipt-outline" size={48} color="#cbd5e1" />
                            <Text style={styles.emptyTitle}>{receiptMode.id === 'all' ? 'No Receipts Yet' : 'No Matching Receipts'}</Text>
                            <Text style={styles.emptySub}>{receiptMode.id === 'all' ? 'Settled invoices will appear here.' : 'Select All Payment Modes to see all settled invoices.'}</Text>
                        </View>
                    }
                />
            ) : (
                <ScrollView contentContainerStyle={styles.listContainer}>
                    {scopedLeases.length === 0 && <Text style={styles.emptySub}>No Commercial Lease Agreement in this selection.</Text>}
                    {scopedLeases.map(lease => (
                        <View key={lease.id} style={styles.leaseCard}>
                            <Text style={styles.leaseTitle}>Commercial Lease Agreement</Text>
                            <View style={styles.leaseDetails}>
                                <View style={styles.leaseRow}>
                                    <Text style={styles.leaseLabel}>Assigned Space:</Text>
                                    <Text style={styles.leaseVal}>{lease.stall_number}</Text>
                                </View>
                                <View style={styles.leaseRow}>
                                    <Text style={styles.leaseLabel}>Business Entity:</Text>
                                    <Text style={styles.leaseVal}>{lease.business_name}</Text>
                                </View>
                                <View style={styles.leaseRow}>
                                    <Text style={styles.leaseLabel}>{lease.rent_type === 'daily' ? 'Daily Rent:' : 'Monthly Rent:'}</Text>
                                    <Text style={styles.leaseValRate}>₱{Number((lease.agreed_rent ?? (lease.rent_type === 'daily' ? lease.daily_rent : lease.monthly_rent) ?? 0)).toLocaleString()}</Text>
                                </View>
                                <View style={styles.leaseRow}>
                                    <Text style={styles.leaseLabel}>Lease Period:</Text>
                                    <Text style={styles.leaseVal}>{`${lease.contract_start ? billingDate(lease.contract_start) : 'Start not set'} - ${lease.contract_end ? billingDate(lease.contract_end) : 'Ongoing'}`}</Text>
                                </View>
                                <View style={styles.leaseRow}>
                                    <Text style={styles.leaseLabel}>Lease Status:</Text>
                                    <Text style={styles.leaseStatusPill}>{lease.status || 'Unknown'}</Text>
                                </View>
                                <TouchableOpacity accessibilityRole="button" style={styles.receiptBtn} onPress={() => viewContract(lease.id)}>
                                    <Text style={styles.receiptBtnText}>View Current Contract</Text>
                                </TouchableOpacity>
                                <TouchableOpacity accessibilityRole="button" style={styles.receiptBtn} onPress={() => loadContractHistory(lease.id)}>
                                    <Text style={styles.receiptBtnText}>Contract History</Text>
                                </TouchableOpacity>
                                {contractHistory?.id === lease.id && (
                                    <View>
                                        {contractHistory.loading && <ActivityIndicator color={theme.colors.primary} />}
                                        {contractHistory.error && <Text style={styles.emptySub}>{contractHistory.error}</Text>}
                                        {contractHistory.documents?.length === 0 && <Text style={styles.emptySub}>No contracts on file.</Text>}
                                        {contractHistory.documents?.map(document => (
                                            <TouchableOpacity key={document.id} accessibilityRole="button" style={styles.receiptBtn}
                                                onPress={() => viewContract(lease.id, document.id)}>
                                                <Text style={styles.receiptBtnText}>Version {document.version}{document.is_current ? ' - Current' : ''} - {billingDate(document.created_at)}</Text>
                                            </TouchableOpacity>
                                        ))}
                                    </View>
                                )}
                                {lease.rent_type === 'monthly' && <Text style={styles.emptySub}>A partial final month is charged at the full monthly rate.</Text>}
                            </View>
                        </View>
                    ))}
                </ScrollView>
            )}

            {/* ========================================================= */}
            {/* PAYMENT CHECKOUT SELECTION MODAL */}
            {/* ========================================================= */}
            <Modal
                visible={showPayModal}
                transparent
                animationType="slide"
                onRequestClose={() => { if (!creatingOtc && !processingPayment) setShowPayModal(false); }}
            >
                <View style={styles.modalOverlay}>
                    <View style={styles.payBottomSheet}>
                        <View style={styles.sheetHandle} />
                        <ScrollView keyboardShouldPersistTaps="handled">

                        <View style={styles.payModalHeader}>
                            <Text style={styles.payModalTitle}>Pay Rent</Text>
                            <Text style={styles.payModalSub}>
                                Settling rent for <Text style={{ fontWeight: 'bold', color: theme.colors.primary }}>{selectedPayment?.stall_number}</Text> (₱{(Number(selectedPayment?.amount || 0) + Number(selectedPayment?.late_fee || 0)).toLocaleString()})
                            </Text>
                        </View>

                        <Text style={styles.payModalSub}>{selectedPayment?.billing_period ? `Billing period ${billingDate(selectedPayment.billing_period)} · ` : ''}Due {billingDate(selectedPayment?.due_date)}</Text>
                        <Text style={styles.payModalSub}>Rental {peso(selectedPayment?.amount)} · Late fee {peso(selectedPayment?.late_fee)}</Text>
                        <View style={styles.methodCard}>
                            <Text style={styles.methodTitle}><Ionicons name="qr-code-outline" size={18} /> Online Payment</Text>
                            <Text style={styles.payModalSub}>Pay securely using GCash, Maya, or supported QR Ph apps. Powered by PayMongo.</Text>
                            {!onlineStatus.ready && <Text style={styles.payModalSub}>{onlineStatus.message || 'Checking online payment availability...'}</Text>}
                            {onlineStatus.testMode && <Text style={styles.payModalSub}>Test payments only. No real money will be collected.</Text>}
                            <View style={styles.payActionsRow}>
                                <TouchableOpacity style={[styles.confirmPayBtn, !onlineStatus.ready && { opacity: 0.45 }]} onPress={handlePaymongoGatewayCheckout} disabled={processingPayment || creatingOtc || !onlineStatus.ready}>
                                    {processingPayment ? <ActivityIndicator color="#fff" /> : <Text style={styles.confirmPayBtnText}>Proceed to Online Payment</Text>}
                                </TouchableOpacity>
                            </View>
                        </View>
                        <View style={styles.methodCard}>
                            <Text style={styles.methodTitle}><Ionicons name="cash-outline" size={18} /> Over-the-Counter</Text>
                            <Text style={styles.payModalSub}>Cash Payment · Pay your rental in cash at the MR99 management office. Your invoice stays unpaid until the office confirms receipt of the cash.</Text>
                            <View style={styles.payActionsRow}>
                                <TouchableOpacity style={styles.confirmPayBtn} onPress={generateOtc} disabled={creatingOtc || processingPayment}>
                                    {creatingOtc ? <ActivityIndicator color="#fff" /> : <Text style={styles.confirmPayBtnText}>Generate Payment Reference</Text>}
                                </TouchableOpacity>
                            </View>
                        </View>

                        <TouchableOpacity
                            style={styles.cancelPayBtn}
                            onPress={() => setShowPayModal(false)}
                            disabled={processingPayment || creatingOtc}
                        >
                            <Text style={styles.cancelPayBtnText}>Cancel</Text>
                        </TouchableOpacity>
                        </ScrollView>
                    </View>
                </View>
            </Modal>

            {/* ========================================================= */}
            {/* DIGITAL RECEIPT MODAL */}
            {/* ========================================================= */}
            {otcRequest && <OtcReferenceModal initial={otcRequest} onClose={() => { setOtcRequest(null); loadBilling(); }} onReceipt={viewOtcReceipt} />}
            <Modal
                visible={showReceiptModal}
                transparent
                animationType="slide"
                onRequestClose={() => setShowReceiptModal(false)}
            >
                <View style={styles.modalOverlay}>
                    <View style={styles.bottomSheet}>
                        <View style={styles.sheetHandle} />
                        <ScrollView>
                        <View style={styles.receiptHeader}>
                            {selectedReceipt?.payment_method === 'cash_office' && <Image source={require('../../../assets/mr99-logo.png')} style={styles.receiptLogo} resizeMode="contain" accessibilityLabel="MR99" />}
                            <View style={styles.receiptSuccessIcon}>
                                <Ionicons name="checkmark-circle" size={36} color="#059669" />
                            </View>
                            <Text style={styles.receiptModalTitle}>PAYMENT SUCCESSFUL</Text>
                            <Text style={styles.receiptModalRef}>Ref: {selectedReceipt?.reference_number || 'Not recorded'}</Text>
                        </View>

                        <View style={styles.receiptDetailsBox}>
                            <View style={styles.receiptRow}>
                                <Text style={styles.receiptLabel}>Invoice ID:</Text>
                                <Text style={styles.receiptVal}>{selectedReceipt?.id || 'Not recorded'}</Text>
                            </View>
                            <View style={styles.receiptRow}>
                                <Text style={styles.receiptLabel}>Tenant Name:</Text>
                                <Text style={styles.receiptVal}>{selectedReceipt?.tenant_name || user?.name}</Text>
                            </View>
                            <View style={styles.receiptRow}>
                                <Text style={styles.receiptLabel}>Commercial Space:</Text>
                                <Text style={styles.receiptVal}>{selectedReceipt?.stall_number || 'Assigned Stall'}</Text>
                            </View>
                            {selectedReceipt?.description && <View style={styles.receiptRow}>
                                <Text style={styles.receiptLabel}>Description:</Text>
                                <Text style={styles.receiptVal}>{selectedReceipt.description}</Text>
                            </View>}
                            <View style={styles.receiptRow}>
                                <Text style={styles.receiptLabel}>Payment Mode:</Text>
                                <Text style={styles.receiptVal}>
                                    {selectedReceipt?.payment_method === 'cash_office' ? 'Over-the-Counter / Cash' : PAYMENT_CHANNELS.find((c) => c.id === selectedReceipt?.payment_method)?.label || selectedReceipt?.payment_method?.replace('_', ' ').toUpperCase() || 'Digital Settle'}
                                </Text>
                            </View>
                            <View style={styles.receiptRow}>
                                <Text style={styles.receiptLabel}>Settlement Date:</Text>
                                <Text style={styles.receiptVal}>{selectedReceipt?.otc?.confirmed_at ? new Date(selectedReceipt.otc.confirmed_at).toLocaleString('en-PH', { timeZone: 'Asia/Manila' }) : billingDate(selectedReceipt?.payment_date)}</Text>
                            </View>
                            <View style={styles.receiptRow}>
                                <Text style={styles.receiptLabel}>Payment Status:</Text>
                                <Text style={styles.receiptVal}>PAID</Text>
                            </View>
                            {selectedReceipt?.payment_method === 'cash_office' && [
                                ['Receipt number', selectedReceipt.reference_number],
                                ['Billing period', selectedReceipt.billing_period && billingDate(selectedReceipt.billing_period)],
                                ['Invoice amount', peso(selectedReceipt.amount)],
                                ['Late fee', peso(selectedReceipt.late_fee)],
                                ['Cash tendered', selectedReceipt.cash_received_cents != null ? peso(Number(selectedReceipt.cash_received_cents) / 100) : null],
                                ['Change given', selectedReceipt.change_given_cents != null ? peso(Number(selectedReceipt.change_given_cents) / 100) : null],
                                ['Received by', selectedReceipt.otc?.confirmed_by_name]
                            ].filter(([, value]) => value).map(([label, value]) => <View key={label} style={styles.receiptRow}>
                                <Text style={styles.receiptLabel}>{label}</Text><Text style={styles.receiptVal}>{value}</Text>
                            </View>)}
                            <View style={[styles.receiptRow, styles.receiptTotalRow]}>
                                <Text style={styles.receiptTotalLabel}>Amount Paid:</Text>
                                <Text style={styles.receiptTotalVal}>{selectedReceipt?.payment_method === 'cash_office'
                                    ? peso(Number(selectedReceipt.amount) + Number(selectedReceipt.late_fee || 0))
                                    : `₱${(Number(selectedReceipt?.amount || 0) + Number(selectedReceipt?.late_fee || 0)).toLocaleString()}`}</Text>
                            </View>
                        </View>

                        <TouchableOpacity
                            style={styles.closeReceiptBtn}
                            onPress={() => setShowReceiptModal(false)}
                        >
                            <Text style={styles.closeReceiptBtnText}>Close Receipt</Text>
                        </TouchableOpacity>
                        </ScrollView>
                    </View>
                </View>
            </Modal>
        </View>
    );
};

const styles = StyleSheet.create({
    methodCard: { backgroundColor: '#F7F4FF', borderWidth: 1, borderColor: '#E8E1FA', borderRadius: 14, padding: 12, marginTop: 10 },
    methodTitle: { fontSize: 16, fontWeight: '800', color: theme.colors.primary, marginBottom: 4 },
    receiptLogo: { width: 56, height: 56, marginBottom: 6 },
    container: {
        flex: 1,
        backgroundColor: theme.colors.background
    },
    tabContainer: {
        flexDirection: 'row',
        padding: theme.spacing.md,
        backgroundColor: '#fff',
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        gap: 6
    },
    returnPendingBox: {
        marginHorizontal: theme.spacing.md,
        marginTop: 10,
        padding: 12,
        borderRadius: 10,
        backgroundColor: '#fff7ed',
        borderWidth: 1,
        borderColor: '#fed7aa'
    },
    returnPendingText: {
        color: '#9a3412',
        fontSize: 13,
        marginBottom: 6
    },
    returnPendingAction: {
        color: theme.colors.primary,
        fontSize: 13,
        fontWeight: '700'
    },
    tabBtn: {
        flex: 1,
        alignItems: 'center',
        paddingVertical: 8,
        borderRadius: theme.borderRadius.full,
        backgroundColor: '#f1f5f9'
    },
    tabBtnActive: {
        backgroundColor: theme.colors.primary
    },
    tabBtnText: {
        fontSize: 12,
        fontWeight: 'bold',
        color: theme.colors.textMuted
    },
    tabBtnTextActive: {
        color: '#fff'
    },
    listContainer: {
        padding: theme.spacing.md,
        paddingBottom: 30
    },
    receiptFilter: {
        gap: theme.spacing.sm,
        marginBottom: theme.spacing.md
    },
    receiptFilterLabel: {
        fontSize: 13,
        fontWeight: 'bold',
        color: theme.colors.text
    },
    receiptModeButton: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.spacing.sm,
        minHeight: 48,
        paddingVertical: theme.spacing.sm,
        paddingHorizontal: theme.spacing.md,
        backgroundColor: theme.colors.card,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: theme.borderRadius.md
    },
    receiptModeMenu: {
        backgroundColor: theme.colors.card,
        borderRadius: theme.borderRadius.md,
        borderWidth: 1,
        borderColor: theme.colors.border,
        padding: theme.spacing.xs
    },
    receiptModeOption: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.spacing.sm,
        minHeight: 48,
        paddingVertical: theme.spacing.sm,
        paddingHorizontal: theme.spacing.md,
        borderRadius: theme.borderRadius.sm
    },
    receiptModeOptionSelected: {
        backgroundColor: theme.colors.primaryLight
    },
    receiptModeText: {
        flex: 1,
        fontSize: 14,
        fontWeight: '600',
        color: theme.colors.text
    },
    receiptCount: {
        fontSize: 12,
        color: theme.colors.textMuted
    },
    centerLoader: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center'
    },
    emptyCard: {
        backgroundColor: theme.colors.card,
        borderRadius: theme.borderRadius.lg,
        padding: theme.spacing.xl,
        alignItems: 'center',
        borderWidth: 1,
        borderColor: theme.colors.border
    },
    emptyTitle: {
        fontSize: 16,
        fontWeight: 'bold',
        color: theme.colors.text,
        marginTop: 8
    },
    emptySub: {
        fontSize: 12,
        color: theme.colors.textMuted,
        marginTop: 2,
        textAlign: 'center'
    },
    invoiceCard: {
        backgroundColor: theme.colors.card,
        borderRadius: theme.borderRadius.lg,
        padding: theme.spacing.md,
        marginBottom: theme.spacing.md,
        borderLeftWidth: 4,
        borderLeftColor: theme.colors.primary,
        borderWidth: 1,
        borderColor: theme.colors.border,
        ...theme.shadows.sm
    },
    invoiceTop: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        marginBottom: theme.spacing.sm
    },
    invoiceStall: {
        fontSize: 16,
        fontWeight: 'bold',
        color: theme.colors.text
    },
    invoiceDesc: {
        fontSize: 12,
        color: theme.colors.textMuted
    },
    unpaidPill: {
        backgroundColor: theme.colors.warningLight,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: theme.borderRadius.full
    },
    unpaidPillText: {
        fontSize: 10,
        fontWeight: 'bold',
        color: '#b45309',
        textTransform: 'uppercase'
    },
    overduePill: {
        backgroundColor: '#fee2e2'
    },
    overduePillText: {
        color: '#dc2626'
    },
    amountBox: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        backgroundColor: '#f8fafc',
        borderRadius: theme.borderRadius.md,
        padding: theme.spacing.md,
        marginBottom: theme.spacing.md
    },
    amountLabel: {
        fontSize: 11,
        color: theme.colors.textMuted
    },
    amountVal: {
        fontSize: 18,
        fontWeight: 'bold',
        color: theme.colors.text,
        marginTop: 2
    },
    dueDateVal: {
        fontSize: 14,
        fontWeight: 'bold',
        color: theme.colors.danger,
        marginTop: 2
    },
    paymongoBtn: {
        backgroundColor: theme.colors.primary,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        paddingVertical: 12,
        borderRadius: theme.borderRadius.md,
        ...theme.shadows.sm
    },
    paymongoBtnText: {
        color: '#fff',
        fontWeight: 'bold',
        fontSize: 14
    },
    paymongoChannelsText: {
        fontSize: 10,
        color: theme.colors.textMuted,
        textAlign: 'center',
        marginTop: 6
    },
    historyCard: {
        backgroundColor: theme.colors.card,
        borderRadius: theme.borderRadius.lg,
        padding: theme.spacing.md,
        marginBottom: theme.spacing.md,
        borderWidth: 1,
        borderColor: theme.colors.border,
        ...theme.shadows.sm
    },
    historyTop: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        marginBottom: theme.spacing.sm
    },
    historyStall: {
        fontSize: 15,
        fontWeight: 'bold',
        color: theme.colors.text
    },
    historyRef: {
        fontSize: 11,
        color: theme.colors.textMuted,
        marginTop: 2
    },
    paidBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        backgroundColor: '#d1fae5',
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: theme.borderRadius.full
    },
    paidBadgeText: {
        fontSize: 10,
        fontWeight: 'bold',
        color: '#065f46'
    },
    historyMid: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        paddingVertical: theme.spacing.sm,
        borderTopWidth: 1,
        borderTopColor: '#f1f5f9',
        borderBottomWidth: 1,
        borderBottomColor: '#f1f5f9',
        marginVertical: 4
    },
    historyPaidLabel: {
        fontSize: 12,
        color: theme.colors.textMuted
    },
    historyPaidVal: {
        fontSize: 16,
        fontWeight: 'bold',
        color: '#059669'
    },
    historyBottom: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginTop: 6
    },
    historyMethod: {
        fontSize: 11,
        fontWeight: '600',
        color: theme.colors.textMuted
    },
    receiptBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingVertical: 4,
        paddingHorizontal: 8,
        borderRadius: theme.borderRadius.sm,
        backgroundColor: '#eff6ff'
    },
    receiptBtnText: {
        fontSize: 11,
        fontWeight: 'bold',
        color: theme.colors.primary
    },
    leaseCard: {
        backgroundColor: theme.colors.card,
        borderRadius: theme.borderRadius.lg,
        padding: theme.spacing.lg,
        borderWidth: 1,
        borderColor: theme.colors.border,
        ...theme.shadows.sm
    },
    leaseTitle: {
        fontSize: 16,
        fontWeight: 'bold',
        color: theme.colors.text,
        marginBottom: theme.spacing.md
    },
    leaseDetails: {
        gap: theme.spacing.md
    },
    leaseRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center'
    },
    leaseLabel: {
        fontSize: 13,
        color: theme.colors.textMuted
    },
    leaseVal: {
        fontSize: 13,
        fontWeight: '600',
        color: theme.colors.text
    },
    leaseValRate: {
        fontSize: 15,
        fontWeight: 'bold',
        color: '#059669'
    },
    leaseStatusPill: {
        fontSize: 11,
        fontWeight: 'bold',
        color: '#065f46',
        backgroundColor: '#d1fae5',
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: theme.borderRadius.full
    },
    modalOverlay: {
        flex: 1,
        backgroundColor: 'rgba(15, 23, 42, 0.65)',
        justifyContent: 'flex-end'
    },
    payBottomSheet: {
        maxHeight: '92%',
        backgroundColor: '#fff',
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        padding: 20,
        paddingBottom: 36
    },
    bottomSheet: {
        maxHeight: '92%',
        backgroundColor: '#fff',
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        padding: 24,
        paddingBottom: 36
    },
    sheetHandle: {
        width: 40,
        height: 4,
        backgroundColor: '#e2e8f0',
        borderRadius: 2,
        alignSelf: 'center',
        marginBottom: 16
    },
    payModalHeader: {
        marginBottom: 16
    },
    payModalTitle: {
        fontSize: 18,
        fontWeight: 'bold',
        color: theme.colors.text
    },
    payModalSub: {
        fontSize: 13,
        color: theme.colors.textMuted,
        marginTop: 4
    },
    channelOption: {
        flexDirection: 'row',
        alignItems: 'center',
        padding: 12,
        borderRadius: 12,
        borderWidth: 1.5,
        borderColor: '#e2e8f0',
        marginBottom: 8,
        backgroundColor: '#fff'
    },
    channelOptionSelected: {
        borderColor: theme.colors.primary,
        backgroundColor: '#eff6ff'
    },
    channelIconBox: {
        width: 36,
        height: 36,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: 12
    },
    channelLabel: {
        fontSize: 13,
        fontWeight: '600',
        color: theme.colors.text,
        flex: 1
    },
    channelLabelSelected: {
        color: theme.colors.primary,
        fontWeight: 'bold'
    },
    refInputContainer: {
        marginVertical: 12
    },
    refInputLabel: {
        fontSize: 11,
        fontWeight: '600',
        color: theme.colors.textMuted,
        marginBottom: 4
    },
    refInput: {
        backgroundColor: '#f8fafc',
        borderWidth: 1,
        borderColor: '#e2e8f0',
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 8,
        fontSize: 13,
        color: theme.colors.text,
        fontFamily: 'monospace'
    },
    payActionsRow: {
        gap: 8,
        marginTop: 8
    },
    confirmPayBtn: {
        backgroundColor: theme.colors.primary,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingVertical: 14,
        borderRadius: 12,
        ...theme.shadows.sm
    },
    confirmPayBtnText: {
        color: '#fff',
        fontWeight: 'bold',
        fontSize: 15
    },
    paymongoGatewayBtn: {
        backgroundColor: '#ecfdf5',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        paddingVertical: 10,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: '#a7f3d0'
    },
    paymongoGatewayBtnText: {
        color: '#059669',
        fontWeight: '600',
        fontSize: 13
    },
    cancelPayBtn: {
        paddingVertical: 10,
        alignItems: 'center',
        marginTop: 4
    },
    cancelPayBtnText: {
        fontSize: 13,
        color: theme.colors.textMuted
    },
    receiptHeader: {
        alignItems: 'center',
        marginBottom: 20
    },
    receiptSuccessIcon: {
        width: 56,
        height: 56,
        borderRadius: 28,
        backgroundColor: '#d1fae5',
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 10
    },
    receiptModalTitle: {
        fontSize: 18,
        fontWeight: 'bold',
        color: theme.colors.text
    },
    receiptModalRef: {
        fontSize: 12,
        color: theme.colors.textMuted,
        marginTop: 2,
        fontFamily: 'monospace'
    },
    receiptDetailsBox: {
        backgroundColor: '#f8fafc',
        borderRadius: 14,
        padding: 16,
        borderWidth: 1,
        borderColor: '#e2e8f0',
        marginBottom: 20,
        gap: 10
    },
    receiptRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center'
    },
    receiptLabel: {
        fontSize: 12,
        flexShrink: 0,
        marginRight: 10,
        color: theme.colors.textMuted
    },
    receiptVal: {
        flexShrink: 1,
        textAlign: 'right',
        fontSize: 13,
        fontWeight: '600',
        color: theme.colors.text
    },
    receiptTotalRow: {
        borderTopWidth: 1,
        borderTopColor: '#e2e8f0',
        paddingTop: 10,
        marginTop: 4
    },
    receiptTotalLabel: {
        fontSize: 14,
        fontWeight: 'bold',
        color: theme.colors.text
    },
    receiptTotalVal: {
        fontSize: 18,
        fontWeight: 'bold',
        color: '#059669'
    },
    closeReceiptBtn: {
        backgroundColor: '#f1f5f9',
        paddingVertical: 12,
        borderRadius: 12,
        alignItems: 'center'
    },
    closeReceiptBtnText: {
        fontSize: 14,
        fontWeight: 'bold',
        color: theme.colors.text
    }
});

export default BillingScreen;
