const QRCode = require('qrcode');
const otc = require('../services/otcPayments');
const { pool } = require('../config/database');

const endpoint = operation => async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try { res.json({ success: true, data: await operation(req) }); }
    catch (error) {
        const duplicate = error.code === '23505';
        if (!error.status && !duplicate) console.error('[OTC payment]', error.code || error.name);
        res.status(error.status || (duplicate ? 409 : 503)).json({ success: false,
            code: error.status && error.code,
            message: error.status ? error.message : duplicate ? 'That payment reference or receipt is already recorded.' : 'Cash payments are temporarily unavailable. Please retry.' });
    }
};

const tenant = action => endpoint(async req => {
    const request = await otc.tenantRequest(req.params.id, req.userId, action, req.body?.reference);
    if (!request) return null;
    const { conflicts, has_checkout, cash_hold_until, confirmed_by, ...publicRequest } = request;
    return {
        ...publicRequest,
        qr: request.status === 'awaiting_cash_payment' ? await QRCode.toDataURL(request.reference, { width: 232, margin: 3 }) : null
    };
});

module.exports = {
    create: tenant('create'), read: tenant('read'), cancel: tenant('cancel'),
    list: endpoint(req => otc.list(req.query)),
    details: endpoint(req => otc.details(req.params.reference)),
    prepare: endpoint(req => otc.cash(req.params.reference, req.userId, {}, 'prepare')),
    confirm: endpoint(req => otc.cash(req.params.reference, req.userId, req.body || {}, 'confirm')),
    conflicts: endpoint(async () => (await pool.query(`SELECT provider_payment_id,payment_id,checkout_id,provider_amount_cents,currency,detected_at
        FROM otc_provider_conflicts ORDER BY detected_at DESC LIMIT 100`)).rows)
};
