function toCentavos(value) {
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const decimal = String(value).trim();
    if (!/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(decimal)) return null;
    const [pesos, fraction = ''] = decimal.split('.');
    const cents = Number(pesos) * 100 + Number(fraction.padEnd(2, '0'));
    return Number.isSafeInteger(cents) && cents <= 99999999999999 ? cents : null;
}

function invoiceCentavos({ amount, late_fee }) {
    const rental = toCentavos(amount);
    const lateFee = toCentavos(late_fee ?? 0);
    if (rental === null || lateFee === null) return null;
    const total = rental + lateFee;
    return Number.isSafeInteger(total) ? total : null;
}

module.exports = { toCentavos, invoiceCentavos };
