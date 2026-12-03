const express = require('express');
const router = express.Router();
const { requireBillingOpen } = require('../../services/billingMaintenance');
const {
    getAllApplications,
    getApplication,
    createApplication,
    reviewApplication,
    getApplicationStats,
    deleteApplication
} = require('../../controllers/applicationController');
const { authenticate, authorize, optionalAuth } = require('../../middleware/auth');

// ==================================================
// ALL ROUTES
// ==================================================

// Get application statistics (Admin/Staff only)
router.get('/stats', authenticate, authorize('admin', 'staff'), getApplicationStats);

// Get all applications (Admin/Staff only)
router.get('/', authenticate, getAllApplications);

// Get a single application (Admin/Staff only)
router.get('/:id', authenticate, getApplication);

// Create a new application (Public or authenticated applicants)
router.post('/', optionalAuth, createApplication);

// Review application (Admin/Staff only)
router.patch('/:id/review', authenticate, authorize('admin', 'staff'), requireBillingOpen, reviewApplication);

router.patch('/:id/cancel', authenticate, authorize('tenant'), require('../../controllers/applicationController').cancelApplication);

// Delete an application (Admin only)
router.delete('/:id', authenticate, authorize('admin'), requireBillingOpen, deleteApplication);

module.exports = router;