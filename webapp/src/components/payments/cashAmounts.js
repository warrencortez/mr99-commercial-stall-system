const currency = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' });
export const cashMoney = cents => cents == null ? '—' : currency.format(Number(cents) / 100);

export function cashCentavos(value) {
    const decimal = String(value ?? '').trim();
    if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(decimal)) return null;
    const [pesos, fraction = ''] = decimal.split('.');
    const cents = Number(pesos) * 100 + Number(fraction.padEnd(2, '0'));
    return Number.isSafeInteger(cents) && cents <= 99999999999999 ? cents : null;
}

export function invoiceCentavos(invoice) {
    const rental = cashCentavos(invoice?.amount);
    const lateFee = cashCentavos(invoice?.late_fee ?? 0);
    return rental === null || lateFee === null ? null : rental + lateFee;
}
