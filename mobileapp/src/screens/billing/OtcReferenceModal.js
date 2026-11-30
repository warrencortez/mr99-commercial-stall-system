import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Alert, AppState, Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import * as Clipboard from 'expo-clipboard';
import api from '../../config/api';
import { theme } from '../../styles/theme';

const logo = require('../../../assets/mr99-logo.png');
export const peso = value => '₱' + Number(value || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
export const billingDate = value => value ? new Date(value).toLocaleDateString('en-PH', { timeZone: 'Asia/Manila' }) : '—';
const errorMessage = error => error.response?.data?.message || 'Unable to connect. Check your connection and try again.';

export default function OtcReferenceModal({ initial, onClose, onReceipt }) {
    const [request, setRequest] = useState(initial);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [copiedReference, setCopiedReference] = useState(null);
    const working = useRef(false);
    const path = `/payments/${initial.payment_id}/otc-request`;
    const awaiting = request.status === 'awaiting_cash_payment';
    const completed = request.status === 'completed' && request.invoice_status === 'paid';

    useEffect(() => {
        if (!awaiting) return;
        let active = true;
        async function refresh() {
            if (working.current || AppState.currentState !== 'active') return;
            working.current = true;
            try {
                const { data } = await api.get(path);
                if (active) {
                    if (data.data) setRequest(data.data);
                    setError('');
                }
            } catch (err) {
                if (active) setError(errorMessage(err));
            } finally {
                working.current = false;
            }
        }
        const timer = setInterval(refresh, 30000);
        const listener = AppState.addEventListener('change', state => {
            if (state === 'active') refresh();
        });
        return () => {
            active = false;
            clearInterval(timer);
            listener.remove();
        };
    }, [awaiting, path]);

    async function run(operation) {
        if (working.current) return;
        working.current = true;
        setBusy(true);
        setError('');
        try { await operation(); }
        catch (err) { setError(errorMessage(err)); }
        finally {
            working.current = false;
            setBusy(false);
        }
    }

    const cancel = () => Alert.alert('Cancel cash payment request?', 'The rental invoice will remain open.', [
        { text: 'Keep Request', style: 'cancel' },
        { text: 'Cancel Request', style: 'destructive', onPress: () => run(async () => {
            const { data } = await api.post(`${path}/cancel`, { reference: request.reference });
            setRequest(data.data);
        }) }
    ]);
    const rows = [
        ['Tenant', request.tenant_name], ['Stall', request.stall_number], ['Invoice', request.payment_id],
        ['Billing period', billingDate(request.billing_period)], ['Due date', billingDate(request.due_date)],
        ['Rental amount', peso(request.amount)], ['Late fee', peso(request.late_fee)],
        ['Total amount to pay', peso(request.payable_cents / 100)],
        ['Payment method', 'Over-the-Counter / Cash'], ['Created', billingDate(request.created_at)]
    ];
    const title = completed ? 'Cash Payment Confirmed' : awaiting ? 'Awaiting Cash Payment' : 'Payment Request Cancelled';

    const button = (title, onPress, primary = false) => (
        <Pressable accessibilityRole="button" disabled={busy} onPress={onPress} style={[styles.button, primary && styles.primary, busy && styles.disabled]}>
            <Text style={[styles.buttonText, primary && styles.primaryText]}>{title}</Text>
        </Pressable>
    );

    return (
        <Modal visible animationType="slide" onRequestClose={busy ? undefined : onClose}>
            <SafeAreaProvider>
                <SafeAreaView style={styles.page}>
                    <ScrollView contentContainerStyle={styles.content} automaticallyAdjustContentInsets={false}>
                        <Image source={logo} style={styles.logo} resizeMode="contain" accessibilityLabel="MR99" />
                        <Text accessibilityRole="header" style={styles.title}>{title}</Text>
                        <Text selectable style={styles.reference}>{request.reference}</Text>
                        {awaiting && request.qr && <Image source={{ uri: request.qr }} style={styles.qr} resizeMode="contain" accessibilityLabel="OTC payment reference QR code" />}
                        <View style={styles.card}>
                            {rows.map(([label, value]) => <View key={label} style={styles.row}>
                                <Text style={styles.label}>{label}</Text><Text selectable style={styles.value}>{value || '—'}</Text>
                            </View>)}
                        </View>
                        {awaiting && <>
                            <Text style={styles.info}>Present this payment reference or QR code at the MR99 management office and pay the required amount in cash. Your payment will be confirmed by an authorized administrator after receiving your cash payment.</Text>
                            <Text style={styles.warning}>This is not an official payment receipt. Your invoice remains unpaid until your cash payment has been confirmed.</Text>
                        </>}
                        {request.cash_collection_in_progress && awaiting && <Text style={styles.info}>The office is checking this payment. Speak with the administrator before switching payment methods.</Text>}
                        {!!error && <Text accessibilityRole="alert" style={styles.warning}>{error}</Text>}
                        {busy && <ActivityIndicator color={theme.colors.primary} />}
                        {awaiting && button(copiedReference === request.reference ? 'Reference Copied' : 'Copy Reference Number', () => run(async () => {
                            await Clipboard.setStringAsync(request.reference);
                            setCopiedReference(request.reference);
                        }), true)}
                        {completed && button('View Receipt', () => run(() => onReceipt(request)), true)}
                        {awaiting && !request.cash_collection_in_progress && button('Cancel Payment Request', cancel)}
                        {button('Back to Billing', onClose)}
                    </ScrollView>
                </SafeAreaView>
            </SafeAreaProvider>
        </Modal>
    );
}

const styles = StyleSheet.create({
    page: { flex: 1, backgroundColor: '#F6F4FC' },
    content: { padding: 20, paddingBottom: 32, gap: 12, width: '100%', maxWidth: 520, alignSelf: 'center' },
    logo: { width: 76, height: 76, alignSelf: 'center' },
    title: { textAlign: 'center', fontSize: 23, fontWeight: '800', color: '#211939' },
    reference: { textAlign: 'center', color: theme.colors.primary, fontWeight: '800', fontSize: 17 },
    qr: { width: 170, height: 170, alignSelf: 'center', borderRadius: 12, backgroundColor: '#fff' },
    card: { backgroundColor: '#fff', borderRadius: 16, padding: 14, gap: 10 },
    row: { flexDirection: 'row', gap: 12, justifyContent: 'space-between' },
    label: { color: '#5E5870', flex: 1 },
    value: { color: '#211939', textAlign: 'right', fontWeight: '600', flex: 1.2 },
    info: { color: '#39334A', lineHeight: 20 },
    warning: { color: '#7A2E12', backgroundColor: '#FFF1E4', padding: 12, borderRadius: 10, lineHeight: 20 },
    button: { minHeight: 44, justifyContent: 'center', alignItems: 'center', padding: 10, backgroundColor: '#fff', borderRadius: 12 },
    buttonText: { color: theme.colors.primary, fontWeight: '700', textAlign: 'center' },
    primary: { backgroundColor: theme.colors.primary },
    primaryText: { color: '#fff' },
    disabled: { opacity: 0.5 }
});
