function billingPaused() {
    return process.env.BILLING_MAINTENANCE !== undefined && process.env.BILLING_MAINTENANCE !== 'false';
}

function requireBillingOpen(req, res, next) {
    if (!billingPaused()) return next();
    return res.status(503).json({ success: false, message: 'Billing and lease changes are paused for scheduled maintenance.' });
}

module.exports = { billingPaused, requireBillingOpen };
