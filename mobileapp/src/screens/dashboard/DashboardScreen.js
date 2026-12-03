import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
    View,
    Text,
    StyleSheet,
    ScrollView,
    TouchableOpacity,
    RefreshControl,
    ActivityIndicator
} from 'react-native';
import { useFocusEffect } from '@react-navigation/native';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../../context/AuthContext';
import { useNotifications } from '../../context/NotificationContext';
import api from '../../config/api';
import { theme } from '../../styles/theme';

const DashboardScreen = ({ navigation }) => {
    const { user } = useAuth();
    const { unreadCount, fetchNotifications } = useNotifications();
    const [announcements, setAnnouncements] = useState([]);
    const [rentals, setRentals] = useState([]);
    const [selectedRentalId, setSelectedRentalId] = useState(null);
    const [carouselWidth, setCarouselWidth] = useState(0);
    const carousel = useRef(null);
    const [myTickets, setMyTickets] = useState([]);
    const [loading, setLoading] = useState(true);
    const [rentalError, setRentalError] = useState(false);
    const [refreshing, setRefreshing] = useState(false);
    const manilaDate = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const [currentYear, currentMonth] = manilaDate.split('-').map(Number);
    const [monthChoice, setMonthChoice] = useState(null);
    const selectedMonth = monthChoice?.month ?? currentMonth;
    const selectedYear = monthChoice?.year ?? currentYear;
    const month = selectedYear + '-' + String(selectedMonth).padStart(2, '0');
    const [summary, setSummary] = useState(null);
    const [summaryError, setSummaryError] = useState(false);
    const refresh = useRef(null);
    const selectedIndex = Math.max(0, rentals.findIndex(lease => lease.id === selectedRentalId));
    const monthlyLoading = summary?.month !== month && !summaryError;
    const paymentTotalLoading = !summary && !summaryError;
    const paymentTotalError = summaryError;
    const monthlyError = summaryError;
    const totalPaid = summary?.total_paid_cents / 100;
    const monthlyPaid = summary?.monthly_paid_cents / 100;
    const monthlyPaidCount = summary?.monthly_paid_count;

    useEffect(() => {
        if (carouselWidth > 0) carousel.current?.scrollTo({ x: selectedIndex * carouselWidth, animated: false });
    }, [carouselWidth, selectedIndex]);

    useFocusEffect(useCallback(() => {
        if (!user?.id) return;
        const controller = new AbortController();
        let inFlight;
        const load = () => {
            if (inFlight) return inFlight;
            const config = { signal: controller.signal };
            inFlight = Promise.allSettled([
                api.get('/announcements', config),
                api.get('/tenants', config),
                api.get('/maintenance', config),
                api.get('/payments/my-summary', { ...config, params: { month } })
            ]).then(([ann, leases, tickets, totals]) => {
                if (controller.signal.aborted) return;
                const payload = result => result.status === 'fulfilled' && result.value.data?.success ? result.value.data.data : null;
                const owned = payload(leases);
                const timestamp = new Date();
                const current = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(timestamp);
                if (owned) {
                    const active = owned.filter(lease => lease.user_id === user.id && lease.status === 'active' && lease.stall_id &&
                        (!lease.contract_start || lease.contract_start.slice(0, 10) <= current) &&
                        (!lease.contract_end || lease.contract_end.slice(0, 10) >= current));
                    setRentals([...new Map(active.map(lease => [lease.id, lease])).values()]);
                }
                setRentalError(!owned);
                if (payload(ann)) setAnnouncements(payload(ann));
                if (payload(tickets)) setMyTickets(payload(tickets).filter(ticket => ticket.status !== 'completed'));
                setSummaryError(!payload(totals));
                if (payload(totals)) setSummary(payload(totals));
                setLoading(false);
            }).finally(() => { inFlight = null; });
            return inFlight;
        };
        refresh.current = load;
        setSummaryError(false);
        void load();
        const interval = setInterval(load, 60000);
        return () => {
            refresh.current = null;
            controller.abort();
            clearInterval(interval);
        };
    }, [user?.id, month]));

    useFocusEffect(useCallback(() => {
        fetchNotifications(true);
    }, [fetchNotifications]));

    const changeSelectedMonth = direction => {
        const date = new Date(Date.UTC(selectedYear, selectedMonth - 1 + direction, 1));
        const next = { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
        setMonthChoice(next.year === currentYear && next.month === currentMonth ? null : next);
    };

    const onRefresh = async () => {
        setRefreshing(true);
        try {
            await Promise.all([refresh.current?.(), fetchNotifications(true)]);
        } finally {
            setRefreshing(false);
        }
    };

    return (
        <ScrollView
            style={styles.container}
            contentContainerStyle={styles.contentContainer}
            refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
            showsVerticalScrollIndicator={false}
        >
            {/* Header Greeting & Action Bar */}
            <View style={styles.header}>
                <View>
                    <Text style={styles.greeting}>Welcome back,</Text>
                    <Text style={styles.userName}>{user?.name || 'Tenant'}</Text>
                </View>
                <View style={styles.headerActions}>
                    {/* Bell Icon: Contains all notifications in this section */}
                    <TouchableOpacity
                        style={styles.notifBtn}
                        onPress={() => navigation.navigate('Notifications')}
                        activeOpacity={0.7}
                    >
                        <Ionicons
                            name={unreadCount > 0 ? 'notifications' : 'notifications-outline'}
                            size={23}
                            color={unreadCount > 0 ? theme.colors.primary : '#475569'}
                        />
                        {unreadCount > 0 && (
                            <View style={styles.headerBadge}>
                                <Text style={styles.headerBadgeText}>
                                    {unreadCount > 9 ? '9+' : unreadCount}
                                </Text>
                            </View>
                        )}
                    </TouchableOpacity>
                    <TouchableOpacity
                        style={styles.profileBadge}
                        onPress={() => navigation.navigate('Profile')}
                    >
                        <Text style={styles.profileBadgeText}>
                            {user?.name ? user.name.charAt(0).toUpperCase() : 'T'}
                        </Text>
                    </TouchableOpacity>
                </View>
            </View>

            <View onLayout={event => setCarouselWidth(event.nativeEvent.layout.width)}>
                <Text style={styles.totalPaidTitle}>My Rented Stalls ({rentals.length})</Text>
                {rentalError && <Text style={styles.monthlyPaidError}>Unable to refresh your rentals.</Text>}
                {!rentals.length ? (
                    <View style={styles.heroCard}>
                        <Text style={styles.heroBusinessName}>{loading ? 'Loading rentals?' : rentalError ? 'Rentals unavailable' : 'No active rented stalls'}</Text>
                    </View>
                ) : (
                    <>
                        <ScrollView horizontal pagingEnabled ref={carousel} showsHorizontalScrollIndicator={false}
                            onMomentumScrollEnd={event => {
                                if (!carouselWidth) return;
                                const index = Math.round(event.nativeEvent.contentOffset.x / carouselWidth);
                                setSelectedRentalId(rentals[index]?.id ?? rentals[0].id);
                            }}>
                            {rentals.map(lease => (
                                <View key={lease.id} style={[styles.heroCard, { width: carouselWidth || undefined }]}>
                                    <View style={styles.heroTop}>
                                        <View style={{ flex: 1 }}>
                                            <View style={styles.stallPill}><Text style={styles.stallPillText}>Stall: {lease.stall_number || 'Assigned'}</Text></View>
                                            <Text style={styles.heroBusinessName}>{lease.business_name || user?.name}</Text>
                                            <Text style={styles.heroLocation}>{lease.location || lease.stall_location || 'Commercial Complex'}</Text>
                                        </View>
                                        <View style={styles.heroIconBg}><Ionicons name="storefront" size={26} color="#fff" /></View>
                                    </View>
                                    <View style={styles.heroBottom}>
                                        <View style={{ flex: 1 }}>
                                            <Text style={styles.heroRentLabel}>{lease.rent_type === 'daily' ? 'Daily Lease Rent' : 'Monthly Lease Rent'}</Text>
                                            <Text style={styles.heroRentAmount}>?{Number(lease.agreed_rent ?? (lease.rent_type === 'daily' ? lease.daily_rent : lease.monthly_rent) ?? 0).toLocaleString()}</Text>
                                        </View>
                                        <TouchableOpacity style={styles.heroPayBtn} onPress={() => navigation.navigate('Billing', { rentalId: lease.id })}>
                                            <Ionicons name="card-outline" size={16} color={theme.colors.primary} />
                                            <Text style={styles.heroPayBtnText}>Pay Online</Text>
                                        </TouchableOpacity>
                                    </View>
                                </View>
                            ))}
                        </ScrollView>
                        <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', gap: 5, marginBottom: 12 }}>
                            {rentals.map((lease, index) => <TouchableOpacity key={lease.id} accessibilityRole="button"
                                accessibilityLabel={'Show stall ' + (lease.stall_number || index + 1)}
                                accessibilityState={{ selected: index === selectedIndex }}
                                hitSlop={6}
                                onPress={() => setSelectedRentalId(lease.id)}
                                style={{ width: 9, height: 9, borderRadius: 5, backgroundColor: index === selectedIndex ? theme.colors.primary : theme.colors.border }} />)}
                            <Text style={styles.heroPosition}>{selectedIndex + 1} of {rentals.length}</Text>
                        </View>
                    </>
                )}
            </View>

            {/* 2. Quick Action Grid */}
            
{/* TOTAL AMOUNT PAID CARD */}
<View style={styles.totalPaidCard}>

    <View style={styles.totalPaidHeader}>

        <View style={styles.totalPaidIcon}>
            <Ionicons
                name="wallet-outline"
                size={25}
                color={theme.colors.success}
            />
        </View>

        <View style={{ flex: 1 }}>
            <Text style={styles.totalPaidTitle}>
                Total Amount Paid
            </Text>

            <Text style={styles.totalPaidDescription}>
                Overall accumulated rental payments
            </Text>
        </View>

    </View>

    {!paymentTotalLoading && !paymentTotalError && <Text style={styles.monthlyPaidCount}>{summary.paid_count} settled transaction(s)</Text>}
    {paymentTotalLoading ? (

        <ActivityIndicator
            size="small"
            color={theme.colors.primary}
        />

    ) : paymentTotalError ? (

        <Text style={styles.totalPaidError}>
            Unable to load payment total.
            Pull down to refresh.
        </Text>

    ) : (

        <Text style={styles.totalPaidAmount}>
            ₱{Number(totalPaid).toLocaleString('en-PH', {
                minimumFractionDigits: 2,
                maximumFractionDigits: 2
            })}
        </Text>

    )}

</View>


{/* MONTHLY PAYMENT SUMMARY CARD */}
<View style={styles.monthlyPaidCard}>

    <View style={styles.monthlyPaidHeader}>
        <View style={{ flex: 1 }}>
            <Text style={styles.monthlyPaidTitle}>
                Monthly Payment Summary
            </Text>

            <Text style={styles.monthlyPaidDescription}>
                Your total rental payments per month
            </Text>
        </View>

        <Ionicons
            name="calendar-outline"
            size={25}
            color={theme.colors.primary}
        />
    </View>

    {/* MONTH SELECTOR */}
    <View style={styles.monthSelector}>

        <TouchableOpacity
            style={styles.monthArrow}
            onPress={() => changeSelectedMonth(-1)}
        >
            <Ionicons
                name="chevron-back"
                size={22}
                color={theme.colors.primary}
            />
        </TouchableOpacity>

        <Text style={styles.selectedMonthText}>
            {new Date(
                selectedYear,
                selectedMonth - 1,
                1
            ).toLocaleDateString('en-PH', {
                month: 'long',
                year: 'numeric'
            })}
        </Text>

        <TouchableOpacity
            style={styles.monthArrow}
            onPress={() => {
                if (selectedYear < currentYear || (selectedYear === currentYear && selectedMonth < currentMonth)) {
                    changeSelectedMonth(1);
                }
            }}
        >
            <Ionicons
                name="chevron-forward"
                size={22}
                color={theme.colors.primary}
            />
        </TouchableOpacity>

    </View>

    {/* MONTHLY TOTAL */}
    {monthlyLoading ? (

        <ActivityIndicator
            size="small"
            color={theme.colors.primary}
        />

    ) : monthlyError ? (

        <Text style={styles.monthlyPaidError}>
            Unable to load monthly payments.
            Please try again.
        </Text>

    ) : (

        <>
            <Text style={styles.monthlyPaidAmount}>
                ₱{Number(monthlyPaid).toLocaleString('en-PH', {
                    minimumFractionDigits: 2,
                    maximumFractionDigits: 2
                })}
            </Text>

            <Text style={styles.monthlyPaidCount}>
                {monthlyPaidCount} paid transaction(s)
            </Text>
            <Text style={styles.monthlyPaidCount}>Outstanding balance: ?{(summary.outstanding_cents / 100).toLocaleString()}</Text>
            {summary.stalls?.map(stall => (
                <Text key={stall.stall_id || 'unassigned'} style={styles.monthlyPaidCount}>
                    {stall.stall_number ? 'Stall ' + stall.stall_number : 'Unassigned stall'} ? Paid: ?{(stall.total_paid_cents / 100).toLocaleString()} ? This month: ?{(stall.monthly_paid_cents / 100).toLocaleString()} ? Outstanding: ?{(stall.outstanding_cents / 100).toLocaleString()}
                </Text>
            ))}
        </>

    )}

</View>



            <View style={styles.actionsGrid}>
                <TouchableOpacity
                    style={styles.actionBtn}
                    onPress={() => navigation.navigate('Stalls')}
                >
                    <View style={[styles.actionIcon, { backgroundColor: '#e0e7ff' }]}>
                        <Ionicons name="storefront" size={22} color={theme.colors.primary} />
                    </View>
                    <Text style={styles.actionLabel}>Stalls</Text>
                </TouchableOpacity>

                <TouchableOpacity
                    style={styles.actionBtn}
                    onPress={() => navigation.navigate('Billing')}
                >
                    <View style={[styles.actionIcon, { backgroundColor: '#dcfce7' }]}>
                        <Ionicons name="card" size={22} color={theme.colors.success} />
                    </View>
                    <Text style={styles.actionLabel}>PayMongo</Text>
                </TouchableOpacity>

                <TouchableOpacity
                    style={styles.actionBtn}
                    onPress={() => navigation.navigate('Fix Hub')}
                >
                    <View style={[styles.actionIcon, { backgroundColor: '#fef3c7' }]}>
                        <Ionicons name="build" size={22} color={theme.colors.warning} />
                    </View>
                    <Text style={styles.actionLabel}>Report Fix</Text>
                </TouchableOpacity>

                <TouchableOpacity
                    style={styles.actionBtn}
                    onPress={() => navigation.navigate('Billing')}
                >
                    <View style={[styles.actionIcon, { backgroundColor: '#e0f2fe' }]}>
                        <Ionicons name="receipt" size={22} color="#0284c7" />
                    </View>
                    <Text style={styles.actionLabel}>Receipts</Text>
                </TouchableOpacity>
            </View>

            {/* 3. Admin Announcements Feed */}
            <View style={styles.section}>
                <View style={styles.sectionHeader}>
                    <Ionicons name="megaphone-outline" size={20} color={theme.colors.primary} />
                    <Text style={styles.sectionTitle}>Admin Advisories & News</Text>
                </View>

                {loading ? (
                    <ActivityIndicator color={theme.colors.primary} style={{ marginVertical: 20 }} />
                ) : announcements.length === 0 ? (
                    <View style={styles.emptyCard}>
                        <Text style={styles.emptyText}>No active market advisories right now. 📢</Text>
                    </View>
                ) : (
                    announcements.map((ann) => (
                        <View
                            key={ann.id}
                            style={[
                                styles.announcementCard,
                                ann.priority === 'urgent' && styles.urgentCard
                            ]}
                        >
                            <View style={styles.annHeader}>
                                <Text style={styles.annTitle}>{ann.title}</Text>
                                <View style={styles.categoryBadge}>
                                    <Text style={styles.categoryText}>{ann.category?.replace('_', ' ')}</Text>
                                </View>
                            </View>
                            <Text style={styles.annContent}>{ann.content}</Text>
                            <Text style={styles.annDate}>
                                Posted: {new Date(ann.created_at).toLocaleDateString()}
                            </Text>
                        </View>
                    ))
                )}
            </View>

            {/* 4. Active Maintenance Tracker */}
            <View style={styles.section}>
                <View style={styles.sectionHeader}>
                    <Ionicons name="construct-outline" size={20} color={theme.colors.warning} />
                    <Text style={styles.sectionTitle}>Stall Repair Tracker</Text>
                </View>

                {myTickets.length === 0 ? (
                    <View style={styles.emptyCard}>
                        <Ionicons name="shield-checkmark-outline" size={28} color={theme.colors.success} />
                        <Text style={styles.emptyText}>No active repairs reported for your stall.</Text>
                    </View>
                ) : (
                    myTickets.slice(0, 3).map((t) => (
                        <TouchableOpacity
                            key={t.id}
                            style={styles.ticketCard}
                            onPress={() => navigation.navigate('Fix Hub', { highlightTicketId: t.id })}
                            activeOpacity={0.8}
                        >
                            <View style={{ flex: 1, marginRight: 8 }}>
                                <Text style={styles.ticketTitle}>{t.title}</Text>
                                <Text style={styles.ticketMeta}>
                                    {t.category?.replace('_', ' ')} • {t.stall_number ? `Stall ${t.stall_number}` : 'My Stall'}
                                </Text>
                            </View>
                            <View style={[
                                styles.ticketStatus,
                                t.status === 'in_progress' ? styles.statusProgress : styles.statusPending
                            ]}>
                                <Text style={styles.ticketStatusText}>{t.status?.replace('_', ' ')}</Text>
                            </View>
                        </TouchableOpacity>
                    ))
                )}
            </View>
        </ScrollView>
    );
};

const styles = StyleSheet.create({
    container: {
        flex: 1,
        backgroundColor: theme.colors.background
    },
    contentContainer: {
        padding: theme.spacing.md,
        paddingBottom: 30
    },
    header: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        marginBottom: theme.spacing.md,
        marginTop: 10
    },
    greeting: {
        fontSize: 13,
        color: theme.colors.textMuted
    },
    userName: {
        fontSize: 20,
        fontWeight: 'bold',
        color: theme.colors.text
    },
    profileBadge: {
        width: 40,
        height: 40,
        borderRadius: 20,
        backgroundColor: theme.colors.primary,
        alignItems: 'center',
        justifyContent: 'center',
        ...theme.shadows.sm
    },
    profileBadgeText: {
        color: '#fff',
        fontWeight: 'bold',
        fontSize: 16
    },
    heroPosition: { color: theme.colors.textMuted, fontSize: 12 },
    heroCard: {
        backgroundColor: theme.colors.primary,
        borderRadius: theme.borderRadius.lg,
        padding: theme.spacing.lg,
        marginBottom: theme.spacing.md,
        ...theme.shadows.md
    },
    heroTop: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        marginBottom: theme.spacing.md
    },
    stallPill: {
        backgroundColor: 'rgba(255, 255, 255, 0.25)',
        paddingHorizontal: 10,
        paddingVertical: 4,
        borderRadius: theme.borderRadius.full,
        alignSelf: 'flex-start',
        marginBottom: 6
    },
    stallPillText: {
        color: '#fff',
        fontSize: 11,
        fontWeight: 'bold'
    },
    heroBusinessName: {
        color: '#fff',
        fontSize: 18,
        fontWeight: 'bold'
    },
    heroLocation: {
        color: 'rgba(255, 255, 255, 0.8)',
        fontSize: 12
    },
    heroIconBg: {
        backgroundColor: 'rgba(255, 255, 255, 0.2)',
        width: 44,
        height: 44,
        borderRadius: 22,
        alignItems: 'center',
        justifyContent: 'center'
    },
    heroBottom: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        borderTopWidth: 1,
        borderTopColor: 'rgba(255, 255, 255, 0.2)',
        paddingTop: theme.spacing.md
    },
    heroRentLabel: {
        color: 'rgba(255, 255, 255, 0.8)',
        fontSize: 11
    },
    heroRentAmount: {
        color: '#fff',
        fontSize: 20,
        fontWeight: 'bold'
    },
    heroPayBtn: {
        backgroundColor: '#fff',
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: theme.borderRadius.full,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6
    },
    heroPayBtnText: {
        color: theme.colors.primary,
        fontWeight: 'bold',
        fontSize: 13
    },
    actionsGrid: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        marginBottom: theme.spacing.lg
    },
    actionBtn: {
        flex: 1,
        alignItems: 'center',
        backgroundColor: theme.colors.card,
        paddingVertical: 12,
        borderRadius: theme.borderRadius.md,
        marginHorizontal: 3,
        borderWidth: 1,
        borderColor: theme.colors.border,
        ...theme.shadows.sm
    },
    actionIcon: {
        width: 40,
        height: 40,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
        marginBottom: 4
    },
    actionLabel: {
        fontSize: 11,
        fontWeight: '600',
        color: theme.colors.text
    },
    section: {
        marginBottom: theme.spacing.lg
    },
    sectionHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        marginBottom: theme.spacing.sm
    },
    sectionTitle: {
        fontSize: 15,
        fontWeight: 'bold',
        color: theme.colors.text
    },
    emptyCard: {
        backgroundColor: theme.colors.card,
        borderRadius: theme.borderRadius.md,
        padding: theme.spacing.md,
        alignItems: 'center',
        borderWidth: 1,
        borderColor: theme.colors.border
    },
    emptyText: {
        fontSize: 13,
        color: theme.colors.textMuted,
        marginTop: 4
    },
    announcementCard: {
        backgroundColor: theme.colors.card,
        borderRadius: theme.borderRadius.md,
        padding: theme.spacing.md,
        marginBottom: theme.spacing.sm,
        borderLeftWidth: 4,
        borderLeftColor: theme.colors.primary,
        borderWidth: 1,
        borderColor: theme.colors.border,
        ...theme.shadows.sm
    },
    urgentCard: {
        borderLeftColor: theme.colors.danger,
        backgroundColor: '#fff5f5'
    },
    annHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'flex-start',
        marginBottom: 4
    },
    annTitle: {
        fontSize: 14,
        fontWeight: 'bold',
        color: theme.colors.text,
        flex: 1
    },
    categoryBadge: {
        backgroundColor: '#f1f5f9',
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 4
    },
    categoryText: {
        fontSize: 10,
        color: theme.colors.textMuted,
        textTransform: 'capitalize'
    },
    annContent: {
        fontSize: 12,
        color: theme.colors.textMuted,
        marginBottom: 6,
        lineHeight: 18
    },
    annDate: {
        fontSize: 10,
        color: theme.colors.textMuted
    },
    ticketCard: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        backgroundColor: theme.colors.card,
        padding: theme.spacing.md,
        borderRadius: theme.borderRadius.md,
        marginBottom: theme.spacing.xs,
        borderWidth: 1,
        borderColor: theme.colors.border
    },
    ticketTitle: {
        fontSize: 13,
        fontWeight: 'bold',
        color: theme.colors.text
    },
    ticketMeta: {
        fontSize: 11,
        color: theme.colors.textMuted,
        textTransform: 'capitalize',
        marginTop: 2
    },
    ticketStatus: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: theme.borderRadius.full
    },
    statusCompleted: {
        backgroundColor: theme.colors.successLight
    },
    statusPending: {
        backgroundColor: theme.colors.warningLight
    },
    statusProgress: {
        backgroundColor: '#e0f2fe'
    },
    ticketStatusText: {
        fontSize: 11,
        fontWeight: 'bold',
        textTransform: 'capitalize',
        color: theme.colors.text
    },
    headerActions: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12
    },
    notifBtn: {
        position: 'relative',
        width: 40,
        height: 40,
        borderRadius: 20,
        backgroundColor: '#f1f5f9',
        alignItems: 'center',
        justifyContent: 'center'
    },
    headerBadge: {
        position: 'absolute',
        top: -3,
        right: -3,
        backgroundColor: '#ef4444',
        minWidth: 18,
        height: 18,
        borderRadius: 9,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 4,
        borderWidth: 1.5,
        borderColor: '#fff'
    },
    headerBadgeText: {
        color: '#fff',
        fontSize: 10,
        fontWeight: 'bold'
    },
    alertBanner: {
        flexDirection: 'row',
        alignItems: 'center',
        backgroundColor: '#ffffff',
        borderRadius: 14,
        padding: 12,
        marginBottom: 16,
        borderWidth: 1,
        borderColor: '#e2e8f0',
        borderLeftWidth: 4,
        borderLeftColor: theme.colors.primary,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.05,
        shadowRadius: 4,
        elevation: 2
    },
    alertBannerApproved: {
        borderLeftColor: '#10b981',
        backgroundColor: '#ecfdf5'
    },
    alertBannerSuccess: {
        borderLeftColor: '#059669',
        backgroundColor: '#f0fdf4'
    },
    alertBannerProgress: {
        borderLeftColor: '#0284c7',
        backgroundColor: '#f0f9ff'
    },
    alertBannerStall: {
        borderLeftColor: '#06b6d4',
        backgroundColor: '#f0fdfa'
    },
    alertBannerIconBox: {
        width: 36,
        height: 36,
        borderRadius: 10,
        backgroundColor: theme.colors.primary,
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: 10
    },
    alertBannerContent: {
        flex: 1,
        marginRight: 6
    },
    alertBannerTitleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 2
    },
    alertBannerTag: {
        fontSize: 10,
        fontWeight: 'bold',
        color: theme.colors.primary,
        letterSpacing: 0.5
    },
    alertBannerTitle: {
        fontSize: 13,
        fontWeight: 'bold',
        color: '#0f172a',
        marginBottom: 2
    },
    alertBannerMessage: {
        fontSize: 12,
        color: '#64748b',
        lineHeight: 16
    },

    // TOTAL AMOUNT PAID CARD

    totalPaidCard: {
        backgroundColor: theme.colors.card,
        borderRadius: theme.borderRadius.lg,
        padding: theme.spacing.md,
        marginBottom: theme.spacing.lg,
        borderWidth: 1,
        borderColor: theme.colors.border,
        ...theme.shadows.sm
    },

    totalPaidHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 15
    },

    totalPaidIcon: {
        width: 45,
        height: 45,
        borderRadius: 12,
        backgroundColor: theme.colors.successLight,
        justifyContent: 'center',
        alignItems: 'center',
        marginRight: 12
    },

    totalPaidTitle: {
        fontSize: 15,
        fontWeight: 'bold',
        color: theme.colors.text
    },

    totalPaidDescription: {
        fontSize: 11,
        color: theme.colors.textMuted,
        marginTop: 3
    },

    totalPaidAmount: {
        fontSize: 28,
        fontWeight: 'bold',
        color: theme.colors.success
    },

    totalPaidError: {
        fontSize: 12,
        color: theme.colors.danger
    },


// MONTHLY PAYMENT SUMMARY CARD

monthlyPaidCard: {
    backgroundColor: theme.colors.card,
    borderRadius: theme.borderRadius.lg,
    padding: theme.spacing.md,
    marginBottom: theme.spacing.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    ...theme.shadows.sm
},

monthlyPaidHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 15
},

monthlyPaidTitle: {
    fontSize: 15,
    fontWeight: 'bold',
    color: theme.colors.text
},

monthlyPaidDescription: {
    fontSize: 11,
    color: theme.colors.textMuted,
    marginTop: 3
},

monthSelector: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    backgroundColor: '#f1f5f9',
    borderRadius: 10,
    paddingHorizontal: 8,
    marginBottom: 18
},

monthArrow: {
    padding: 8
},

selectedMonthText: {
    fontSize: 14,
    fontWeight: 'bold',
    color: theme.colors.text
},

monthlyPaidAmount: {
    fontSize: 28,
    fontWeight: 'bold',
    color: theme.colors.success,
    marginBottom: 4
},

monthlyPaidCount: {
    fontSize: 11,
    color: theme.colors.textMuted
},

monthlyPaidError: {
    fontSize: 12,
    color: theme.colors.danger
},

    
});

export default DashboardScreen;
