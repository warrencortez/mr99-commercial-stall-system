const express = require('express');
const router = express.Router();
const { requireBillingOpen } = require('../../services/billingMaintenance');
const {
    getAllTenants,
    getTenant,
    createTenant,
    updateTenant,
    updateTenantStatus,
    deleteTenant,
    getTenantStats,
    getExpiringContracts,
    assignStall
} = require('../../controllers/tenantController');
const { authenticate, authorize } = require('../../middleware/auth');
const contracts = require('../../controllers/rentalDocumentController');
const { single } = require('../../middleware/upload');

// ==================================================
// ALL ROUTES REQUIRE AUTHENTICATION
// ==================================================

// Get tenant statistics (Admin/Staff only)
router.get('/stats', authenticate, authorize('admin', 'staff'), getTenantStats);

// Get tenants with expiring contracts (Admin/Staff only)
router.get('/expiring', authenticate, authorize('admin', 'staff'), getExpiringContracts);

// Get all tenants
router.get('/', authenticate, getAllTenants);

router.get('/:id/contract-documents', authenticate, authorize('admin', 'staff', 'tenant'), contracts.list);
router.get('/:id/contract-documents/:documentId', authenticate, authorize('admin', 'staff', 'tenant'), contracts.download);
router.get('/:id/contract-document', authenticate, authorize('admin', 'staff', 'tenant'), contracts.download);
router.post('/:id/contract-document', authenticate, authorize('admin'), requireBillingOpen, async (req, res, next) => {
    try { await contracts.rental(req); next(); } catch (error) { next(error); }
}, single('document', { memoryOnly: true }), contracts.upload);

// Get a single tenant
router.get('/:id', authenticate, getTenant);

// Create a new tenant (Admin/Staff only)
router.post('/', authenticate, authorize('admin', 'staff'), requireBillingOpen, createTenant);

// Update a tenant (Admin/Staff only)
router.put('/:id', authenticate, authorize('admin', 'staff'), requireBillingOpen, updateTenant);

// Update tenant status (Admin/Staff only)
router.patch('/:id/status', authenticate, authorize('admin', 'staff'), requireBillingOpen, updateTenantStatus);

// Assign stall to tenant (Admin/Staff only)
router.patch('/:id/assign-stall', authenticate, authorize('admin', 'staff'), requireBillingOpen, assignStall);

// Delete a tenant (Admin only)
router.delete('/:id', authenticate, authorize('admin'), requireBillingOpen, deleteTenant);

module.exports = router;