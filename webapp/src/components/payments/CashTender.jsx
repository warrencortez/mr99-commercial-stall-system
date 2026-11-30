import { cashCentavos, cashMoney } from './cashAmounts';

export default function CashTender({ id, payable, amount, onChange, disabled }) {
    const tender = cashCentavos(amount);
    const hasAmount = amount.trim() !== '';
    const insufficient = payable > 0 && tender !== null && tender < payable;
    const change = !insufficient && tender > 0 && payable > 0 ? tender - payable : null;

    return (
        <>
            <label htmlFor={id} className="form-label">Actual amount received (PHP)</label>
            <input id={id} type="text" inputMode="decimal" autoComplete="off" required className="form-control"
                value={amount} onChange={e => onChange(e.target.value)} disabled={disabled}
                aria-describedby={`${id}-summary`} aria-invalid={hasAmount && (tender === null || tender === 0 || insufficient)} />
            <dl id={`${id}-summary`} className="bg-light rounded p-2 mt-2 mb-2 small" aria-live="polite">
                <div className="d-flex justify-content-between gap-2"><dt>Amount Payable</dt><dd className="mb-1">{payable > 0 ? cashMoney(payable) : '—'}</dd></div>
                <div className="d-flex justify-content-between gap-2"><dt>Cash Received</dt><dd className="mb-1">{tender === null ? '—' : cashMoney(tender)}</dd></div>
                <div className="d-flex justify-content-between gap-2 text-success fw-bold"><dt>Change / Sukli</dt><dd className="mb-0">{change === null ? '—' : cashMoney(change)}</dd></div>
            </dl>
            {insufficient && <p className="text-danger small mb-2" role="alert">Insufficient cash. The amount received must cover the full invoice.</p>}
            {hasAmount && !insufficient && (tender === null || tender === 0) && <p className="text-danger small mb-2" role="alert">Enter a positive cash amount with up to two decimal places.</p>}
            <div className="d-flex flex-wrap gap-1 mb-3">
                {[['Exact Amount', payable], ...[100, 200, 500, 1000].map(pesos => [cashMoney(pesos * 100), pesos * 100])].map(([label, cents]) => (
                    <button key={label} type="button" className="btn btn-sm btn-outline-secondary" disabled={disabled || !(payable > 0)}
                        onClick={() => onChange((cents / 100).toFixed(2))}>{label}</button>
                ))}
            </div>
        </>
    );
}
