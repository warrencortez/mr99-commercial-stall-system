export function notificationDestination(notification) {
    if (notification.type?.includes('maintenance')) {
        return { screen: 'Fix Hub', params: {
            highlightTicketId: notification.reference_id || notification.link?.match(/^\/maintenance\?ticket_id=([a-f0-9-]{36})$/i)?.[1] || null
        } };
    }
    if (!/(payment|rent|bill)/.test(notification.type || '')) return null;
    const paymentId = notification.link?.match(/^\/payments\?payment_id=([a-f0-9-]{36})$/i)?.[1];
    const rentalId = notification.link?.match(/^\/payments\?rental_id=([a-f0-9-]{36})(?:&view=bills)?$/i)?.[1];
    const params = rentalId ? { rentalId, showLeases: !notification.link.endsWith('&view=bills') } : paymentId ?
        (notification.type === 'payment_success' ? { paymentReceiptId: paymentId } : { billingInvoiceId: paymentId }) : undefined;
    return { screen: 'Billing', params };
}
