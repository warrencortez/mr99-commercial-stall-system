const Tenant = require('../models/Tenant');
const Stall = require('../models/Stall');
const { pool } = require('../config/database');

const { dateOnly, validDate, todayManila } = require('../services/billingCalendar');
const abort = (status, message) => { throw Object.assign(new Error(message), { status }); };


/**
 * Get all tenants
 * GET /api/v1/tenants
 */
const getAllTenants = async (req, res) => {
    try {
        const { status, stall_id, search } = req.query;
        const tenants = await Tenant.findAll({ status, stall_id, search, user_id: req.userRole === 'tenant' ? req.userId : undefined });
        
        res.status(200).json({
            success: true,
            data: tenants,
            count: tenants.length
        });
    } catch (error) {
        console.error('Get tenants error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch tenants.'
        });
    }
};

/**
 * Get a single tenant
 * GET /api/v1/tenants/:id
 */
const getTenant = async (req, res) => {
    try {
        const { id } = req.params;
        const tenant = await Tenant.findById(id);
        
        if (!tenant) {
            return res.status(404).json({
                success: false,
                message: 'Tenant not found.'
            });
        }

        if (req.userRole === 'tenant' && tenant.user_id !== req.userId) {
            return res.status(403).json({ success: false, message: 'You can only view your own lease.' });
        }

        res.status(200).json({
            success: true,
            data: tenant
        });
    } catch (error) {
        console.error('Get tenant error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch tenant.'
        });
    }
};

/**
 * Create a new tenant
 * POST /api/v1/tenants
 */
function validateLeaseDates(lease, activating) {
    const start = lease.contract_start && dateOnly(lease.contract_start);
    const end = lease.contract_end && dateOnly(lease.contract_end);
    if ((start && !validDate(start)) || (end && !validDate(end)) || (start && end && end < start)) {
        abort(400, 'Enter valid contract dates in chronological order.');
    }
    if (activating && end && end < todayManila()) abort(409, 'Extend the contract end date before reactivating this lease.');
}

async function refreshStall(id) {
    if (!id) return;
    const stall = await Stall.findById(id);
    if (!stall || !['available', 'occupied'].includes(stall.status)) return;
    const activeLease = await Tenant.findByStallId(id);
    await Stall.updateStatus(id, activeLease ? 'occupied' : 'available');
}

async function lockStalls(db, ...ids) {
    for (const id of [...new Set(ids.filter(Boolean))].sort()) {
        await db.query('SELECT id FROM stalls WHERE id = $1 FOR UPDATE', [id]);
    }
}

async function updateLease(id, input) {
    return pool.withTransaction(async db => {
        const initial = await Tenant.findById(id);
        if (!initial) abort(404, 'Tenant not found.');
        await lockStalls(db, initial.stall_id, input.stall_id);
        await db.query('SELECT id FROM tenants WHERE id = $1 FOR UPDATE', [id]);
        const lease = await Tenant.findById(id);
        if (!lease || initial.stall_id !== lease.stall_id) abort(409, 'The lease changed. Reload and try again.');
        if ((Object.hasOwn(input, 'user_id') && input.user_id !== lease.user_id) ||
            (Object.hasOwn(input, 'stall_id') && input.stall_id === null && lease.stall_id)) {
            abort(409, 'The rental owner and historical stall cannot be cleared or reassigned.');
        }
        const updates = Object.fromEntries(Object.entries(input).filter(([, value]) => value !== '' && value != null));
        const next = { ...lease, ...updates };
        const reopening = (updates.contract_end && dateOnly(updates.contract_end) !== dateOnly(lease.contract_end)) ||
            (next.status === 'active' && lease.status !== 'active');
        if (reopening && (lease.status === 'terminated' || (lease.contract_end && dateOnly(lease.contract_end) < todayManila()))) {
            abort(409, 'Create a new rental agreement for an expired or terminated term.');
        }
        validateLeaseDates(next, next.status === 'active' && lease.status !== 'active');
        if (updates.stall_id && updates.stall_id !== lease.stall_id && lease.stall_id && (lease.contract_start || lease.status === 'active')) {
            abort(409, 'End this lease and create a separate agreement for the new stall.');
        }
        if (next.stall_id && (next.stall_id !== lease.stall_id || (next.status === 'active' && lease.status !== 'active'))) {
            const stall = await Stall.findById(next.stall_id);
            if (!stall) abort(404, 'Stall not found.');
            const occupant = await Tenant.findByStallId(next.stall_id);
            if (stall.status !== 'available' || (occupant && occupant.id !== id)) abort(409, 'This stall is not available.');
        }
        if (!await Tenant.update(id, updates)) abort(400, 'No valid tenant fields to update.');
        await refreshStall(lease.stall_id);
        if (next.stall_id !== lease.stall_id) await refreshStall(next.stall_id);
        return Tenant.findById(id);
    });
}

function leaseError(res, error) {
    if (error.status) return res.status(error.status).json({ success: false, message: error.message });
    if (error.code === '22P02' || error.code === '22007') return res.status(400).json({ success: false, message: 'Invalid rental, stall or date.' });
    if (error.code === '23505') return res.status(409).json({ success: false, message: 'This stall already has an active lease.' });
    if (error.code === '23514') return res.status(409).json({ success: false, message: 'The requested change conflicts with the existing rental agreement.' });
    console.error('[Lease update]', error.code || error.name);
    return res.status(500).json({ success: false, message: 'Failed to save the rental agreement.' });
}

const createTenant = async (req, res) => {
    try {
        const input = req.body || {};
        if (typeof input.name !== 'string' || !input.name.trim()) abort(400, 'Tenant name is required.');
        const lease = { ...input, status: input.status || 'pending', stall_id: input.stall_id || null,
            contract_start: input.contract_start || null, contract_end: input.contract_end || null, application_id: null };
        validateLeaseDates(lease, lease.status === 'active');
        const data = await pool.withTransaction(async db => {
            if (lease.stall_id) {
                await lockStalls(db, lease.stall_id);
                const stall = await Stall.findById(lease.stall_id);
                if (!stall) abort(404, 'Stall not found.');
                if (stall.status !== 'available' || await Tenant.findByStallId(stall.id)) abort(409, 'This stall is not available.');
            }
            const id = await Tenant.create(lease);
            await refreshStall(lease.stall_id);
            return Tenant.findById(id);
        });
        return res.status(201).json({ success: true, message: 'Tenant created successfully.', data });
    } catch (error) {
        return leaseError(res, error);
    }
};

const updateTenant = async (req, res) => {
    try {
        const data = await updateLease(req.params.id, req.body || {});
        return res.json({ success: true, message: 'Tenant updated successfully.', data });
    } catch (error) {
        return leaseError(res, error);
    }
};

const updateTenantStatus = async (req, res) => {
    try {
        const status = req.body?.status;
        if (!['active', 'inactive', 'pending', 'terminated'].includes(status)) abort(400, 'Invalid lease status.');
        const data = await updateLease(req.params.id, { status });
        return res.json({ success: true, message: 'Lease status updated.', data });
    } catch (error) {
        return leaseError(res, error);
    }
};

/**
 * Delete a tenant
 * DELETE /api/v1/tenants/:id
 */
const deleteTenant = async (req, res) => {
    try {
        const { id } = req.params;
        
        // Check if tenant exists
        const tenant = await Tenant.findById(id);
        if (!tenant) {
            return res.status(404).json({
                success: false,
                message: 'Tenant not found.'
            });
        }

        const deleted = await pool.withTransaction(async db => {
            await lockStalls(db, tenant.stall_id);
            const removed = await Tenant.delete(id);
            if (removed) await refreshStall(tenant.stall_id);
            return removed;
        });
        if (!deleted) {
            return res.status(400).json({
                success: false,
                message: 'Failed to delete tenant.'
            });
        }

        res.status(200).json({
            success: true,
            message: 'Tenant deleted successfully! ✅'
        });
    } catch (error) {
        if (['23503', '23001', '23514'].includes(error.code)) return res.status(409).json({ success: false, message: 'This tenant has related records and cannot be deleted.' });
        console.error('Delete tenant error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to delete tenant.'
        });
    }
};

/**
 * Get tenant statistics
 * GET /api/v1/tenants/stats
 */
const getTenantStats = async (req, res) => {
    try {
        const stats = await Tenant.getStats();
        
        res.status(200).json({
            success: true,
            data: stats
        });
    } catch (error) {
        console.error('Get tenant stats error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch tenant statistics.'
        });
    }
};

/**
 * Get tenants with expiring contracts
 * GET /api/v1/tenants/expiring
 */
const getExpiringContracts = async (req, res) => {
    try {
        const { days } = req.query;
        const expiring = await Tenant.getExpiringContracts(days || 30);
        
        res.status(200).json({
            success: true,
            data: expiring,
            count: expiring.length
        });
    } catch (error) {
        console.error('Get expiring contracts error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch expiring contracts.'
        });
    }
};

/**
 * Assign tenant to stall
 * PATCH /api/v1/tenants/:id/assign-stall
 */
const assignStall = async (req, res) => {
    try {
        if (typeof req.body?.stall_id !== 'string' || !req.body.stall_id) abort(400, 'Select a stall.');
        const data = await updateLease(req.params.id, { stall_id: req.body.stall_id });
        return res.json({ success: true, message: 'Stall assigned successfully.', data });
    } catch (error) {
        return leaseError(res, error);
    }
};

module.exports = {
    getAllTenants,
    getTenant,
    createTenant,
    updateTenant,
    updateTenantStatus,
    deleteTenant,
    getTenantStats,
    getExpiringContracts,
    assignStall
};
