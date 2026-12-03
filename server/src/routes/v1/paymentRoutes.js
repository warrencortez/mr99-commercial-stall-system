const express = require('express');
const router = express.Router();
const {
    recordOfficePayment,
    getAllPayments,
    getPayment,
    getTenantPayments,
    createPayment,
    createCustomBill,
    createPaymongoCheckout,
    verifyPaymongoPayment,
    updatePayment,
    recordPayment,
    requireManualPaymentReviewer,
    generateBills,
    applyLateFees,
    getPaymentStats,
    getTenantSummary,
    getOverduePayments,
    getMonthlyReport,
    getAnalytics,
    getStallsBillingOverview,
    deletePayment
} = require('../../controllers/paymentController');
const { requireBillingOpen, billingPaused } = require('../../services/billingMaintenance');
const { authenticate, authorize } = require('../../middleware/auth');
const upload = require('../../middleware/upload');
const Tenant = require('../../models/Tenant');
const Payment = require('../../models/Payment');
const otc = require('../../controllers/otcPaymentController');
const { authRateLimiter } = require('../../middleware/rateLimiter');

// Check the invoice's lease owner before reads, checkout, or receipt uploads.
const requirePaymentOwner = async (req, res, next) => {
    if (req.userRole !== 'tenant') return next();
    const payment = await Payment.findById(req.params.id);
    if (!payment) return res.status(404).json({ success: false, message: 'Payment record not found.' });
    const tenant = await Tenant.findById(payment.tenant_id);
    if (!tenant || tenant.user_id !== req.userId) {
        return res.status(403).json({ success: false, message: 'You can only access your own payments.' });
    }
    next();
};

// ==================================================
// ALL ROUTES REQUIRE AUTHENTICATION
// ==================================================
router.use(authenticate);
router.get('/otc-requests', authorize('admin'), otc.list);
router.get('/otc-provider-conflicts', authorize('admin'), otc.conflicts);
router.get('/otc-requests/:reference', authorize('admin'), otc.details);
router.post('/otc-requests/:reference/prepare-cash', authorize('admin'), requireBillingOpen, otc.prepare);
router.post('/otc-requests/:reference/confirm', authorize('admin'), otc.confirm);
router.get('/:id/otc-request', authorize('tenant'), otc.read);
router.post('/:id/otc-request', authorize('tenant'), requireBillingOpen, authRateLimiter, otc.create);
router.post('/:id/otc-request/cancel', authorize('tenant'), authRateLimiter, otc.cancel);
router.get('/online-status', (req,res) => {
    const provider=require('../../services/paymongoService');
    try { provider.assertReady();res.json({success:true,data:{ready:true,testMode:!provider.secretKey.startsWith('sk_live_')}}); }
    catch(error) { res.json({success:true,data:{ready:false,message:'Online payments are not available yet. Please pay at the HOA office.'}}); }
});

// Get comprehensive analytics report (Daily, Weekly, Monthly, Yearly)
router.get('/analytics', authorize('admin', 'staff'), getAnalytics);

// Get master stalls dues and billing summary (Admin/Staff only)
router.get('/stalls-overview', authorize('admin', 'staff'), getStallsBillingOverview);

// Get payment statistics (Admin/Staff only)
router.get('/stats', authorize('admin', 'staff'), getPaymentStats);

// Get overdue payments (Admin/Staff only)
router.get('/overdue', authorize('admin', 'staff'), getOverduePayments);

// Get monthly report (Admin/Staff only)
router.get('/report', authorize('admin', 'staff'), getMonthlyReport);

// Generate monthly bills (Admin only)
router.get('/billing-status', authorize('admin'), async (req,res) => {
    if (!(process.env.VERCEL || process.env.NETLIFY)) return res.json({success:true,data:{ ...require('../../services/recurringBilling').status, paused: billingPaused() } });
    const { rows } = await require('../../config/database').pool.query("SELECT * FROM scheduled_job_runs WHERE name='maintenance'");
    const run = rows[0];
    res.json({success:true,data:{running:false,paused:billingPaused(),lastSuccess:run?.last_success || null,lastCount:run?.details?.count || 0,
        lastError: !run ? 'Scheduled billing has not run yet. Configure the Supabase schedule.' :
            run.details?.skipped?.length ? 'Some lease schedules require review.' : null}});
});
router.post('/generate-bills', authorize('admin'), requireBillingOpen, generateBills);

// Apply late fees (Admin only)
router.post('/apply-late-fees', authorize('admin'), requireBillingOpen, applyLateFees);

// Get all payments (Admin/Staff or Filtered)
router.get('/my-summary', authorize('tenant'), async (req, res, next) => {
    const { todayManila } = require('../../services/billingCalendar');
    const { summarizePayments } = require('../../services/tenantPaymentSummary');
    const month = req.query.month ?? todayManila().slice(0, 7);
    if (typeof month !== 'string' || !/^[1-9]\d{3}-(0[1-9]|1[0-2])$/.test(month)) {
        return res.status(400).json({ success: false, message: 'Use YYYY-MM for the payment month.' });
    }
    try {
        const invoices = await Payment.findAll({ user_id: req.userId });
        return res.json({ success: true, data: summarizePayments(invoices, month) });
    } catch (error) {
        return next(error);
    }
});

router.get('/', getAllPayments);

// PayMongo Checkout Session generation
router.post('/:id/paymongo-checkout', requirePaymentOwner, requireBillingOpen, createPaymongoCheckout);

// PayMongo Payment verification
router.post('/:id/verify-paymongo', requirePaymentOwner, verifyPaymongoPayment);

// Get payments by tenant
router.get('/tenant/:tenantId', async (req, res, next) => {
    const { tenantId } = req.params;
    const tenant = await Tenant.findById(tenantId);
    
    if (req.userRole === 'tenant' && (!tenant || tenant.user_id !== req.userId)) {
        return res.status(403).json({
            success: false,
            message: 'You can only view your own payments.'
        });
    }
    next();
}, getTenantPayments);

// Get tenant payment summary
router.get('/tenant/:tenantId/summary', async (req, res, next) => {
    const { tenantId } = req.params;
    const tenant = await Tenant.findById(tenantId);
    
    if (req.userRole === 'tenant' && (!tenant || tenant.user_id !== req.userId)) {
        return res.status(403).json({
            success: false,
            message: 'You can only view your own payment summary.'
        });
    }
    next();
}, getTenantSummary);



// Get tenant monthly payment summary
router.get('/tenant/:tenantId/monthly-summary', async (req, res) => {
    try {
        const { tenantId } = req.params;
        const { month, year } = req.query;

        // Validate month and year
        const selectedMonth = Number(month);
        const selectedYear = Number(year);

        if (
            !Number.isInteger(selectedMonth) ||
            selectedMonth < 1 ||
            selectedMonth > 12 ||
            !Number.isInteger(selectedYear) ||
            selectedYear < 1900 ||
            selectedYear > 9999
        ) {
            return res.status(400).json({
                success: false,
                message: 'Invalid month or year.'
            });
        }

        // Verify tenant ownership
        if (req.userRole === 'tenant') {
            const tenant = await Tenant.findById(tenantId);

            if (!tenant || tenant.user_id !== req.userId) {
                return res.status(403).json({
                    success: false,
                    message: 'You can only view your own payments.'
                });
            }
        }

        const summary = await Payment.getTenantMonthlySummary(
            tenantId,
            selectedMonth,
            selectedYear
        );

        return res.json({
            success: true,
            data: summary
        });

    } catch (error) {
        console.error('Monthly Payment Summary Error:', error);

        return res.status(500).json({
            success: false,
            message: 'Unable to retrieve monthly payment summary.'
        });
    }
});


// Get a single payment
router.get('/:id', requirePaymentOwner, getPayment);

// Create a new payment (Admin/Staff only)
router.post('/', authorize('admin', 'staff'), requireBillingOpen, createPayment);
router.post('/custom-bills', authorize('admin', 'staff'), requireBillingOpen, createCustomBill);

// Update a payment (Admin/Staff only)
router.put('/:id', authorize('admin', 'staff'), requireBillingOpen, updatePayment);

router.post('/:id/office-payment', authorize('admin'), requireBillingOpen, recordOfficePayment);

// Record payment or submit proof upload
router.patch('/:id/record', requirePaymentOwner, requireManualPaymentReviewer, upload.single('proof_image'), recordPayment);

// Delete a payment (Admin only)
router.delete('/:id', authorize('admin'), requireBillingOpen, deletePayment);

module.exports = router;
