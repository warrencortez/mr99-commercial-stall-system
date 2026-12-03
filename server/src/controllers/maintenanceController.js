const Maintenance = require('../models/Maintenance');
const Tenant = require('../models/Tenant');
const Notification = require('../models/Notification');
const { pool } = require('../config/database');
const { todayManila, dateOnly } = require('../services/billingCalendar');
const uploadStorage = require('../services/uploadStorage');

/**
 * Get all maintenance requests
 * GET /api/v1/maintenance
 */
const getAllRequests = async (req, res) => {
    try {
        const { status, category, priority, tenant_id, stall_id } = req.query;

        let requests;
        if (req.userRole === 'tenant') {
            const leases = await Tenant.findAll({ user_id: req.userId });
            const ids = new Set(leases.map(t => t.id));
            if (!ids.size) return res.json({ success: true, data: [], count: 0 });
            requests = (await Maintenance.findAll({ status, category, priority, stall_id })).filter(r => ids.has(r.tenant_id));
        } else {
            requests = await Maintenance.findAll({ status, category, priority, tenant_id, stall_id });
        }

        res.status(200).json({
            success: true,
            data: await uploadStorage.signRecords(requests, 'photo_url'),
            count: requests.length
        });
    } catch (error) {
        console.error('Get maintenance requests error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch maintenance requests.'
        });
    }
};

/**
 * Get single maintenance request
 * GET /api/v1/maintenance/:id
 */
const getRequestById = async (req, res) => {
    try {
        const { id } = req.params;
        const request = await Maintenance.findById(id);

        if (!request) {
            return res.status(404).json({
                success: false,
                message: 'Maintenance request not found.'
            });
        }

        if (req.userRole === 'tenant') {
            const tenant = await Tenant.findById(request.tenant_id);
            if (!tenant || tenant.user_id !== req.userId) return res.status(403).json({ success: false, message: 'You can only view your own maintenance requests.' });
        }

        res.status(200).json({
            success: true,
            data: await uploadStorage.signRecords(request, 'photo_url')
        });
    } catch (error) {
        console.error('Get maintenance request error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch maintenance request.'
        });
    }
};

/**
 * Create a new maintenance request
 * POST /api/v1/maintenance
 */
const createRequest = async (req, res) => {
    try {
        const { title, description, category, priority, stall_id, tenant_id } = req.body || {};

        if (typeof title !== 'string' || !title.trim() || typeof description !== 'string' || !description.trim()) {
            return res.status(400).json({
                success: false,
                message: 'Title and description are required.'
            });
        }

        if ((category && !['roof_leak','electrical','plumbing','structural','pest_control','general'].includes(category)) || (priority && !['low','medium','high','urgent'].includes(priority))) return res.status(400).json({ success:false, message:'Invalid maintenance category or priority.' });

        // Determine tenant ID with resilient user-to-tenant lookup
        let tenantId = req.body.tenant_id;
        let stallId = stall_id;

        if (req.userRole === 'tenant') {
            const today = todayManila();
            const leases = (await Tenant.findAll({ user_id: req.userId, status: 'active' })).filter(lease =>
                lease.stall_id && (!lease.contract_start || dateOnly(lease.contract_start) <= today) &&
                (!lease.contract_end || dateOnly(lease.contract_end) >= today));
            if (!stallId && !tenant_id && leases.length > 1) {
                return res.status(400).json({ success: false, message: 'Select the affected rented stall.' });
            }
            const tenant = leases.find(t => (!stallId || t.stall_id === stallId) && (!tenant_id || t.id === tenant_id));
            if (!tenant) return res.status(403).json({ success: false, message: 'An active lease for this stall is required.' });
            tenantId = tenant.id;
            stallId = tenant.stall_id;
        }

        let photoUrl = req.body.photo_url || null;
        if (req.file) {
            photoUrl = req.file.buffer ? await uploadStorage.save(req.file, 'maintenance', req.userId) : `/uploads/maintenance/${req.file.filename}`;
        }

        const requestId = await Maintenance.create({
            tenant_id: tenantId,
            stall_id: stallId,
            title,
            description,
            category,
            priority,
            photo_url: photoUrl
        });

        const newRequest = await Maintenance.findById(requestId);

        // 🔔 Notify all Admins and Staff about the new maintenance report!
        try {
            const adminUsers = await pool.query(
                "SELECT id FROM users WHERE role IN ('admin', 'staff')"
            );

            let stallLabel = 'Assigned Stall';
            let tenantLabel = 'A tenant';
            if (stallId) {
                const s = await pool.query("SELECT stall_number, location FROM stalls WHERE id = $1", [stallId]);
                if (s.rows[0]) stallLabel = `Stall ${s.rows[0].stall_number}`;
            }
            if (tenantId) {
                const t = await Tenant.findById(tenantId);
                if (t) tenantLabel = t.name || t.business_name || 'Tenant';
            }

            const priorityUpper = (priority || 'medium').toUpperCase();
            const notifTitle = `New Maintenance Report: ${stallLabel} ⚠️`;
            const notifMessage = `${tenantLabel} filed a ${priorityUpper} priority ticket for "${title}" (${category || 'General'}). Description: ${description}`;

            for (const admin of (adminUsers.rows || [])) {
                await Notification.create({
                    user_id: admin.id,
                    title: notifTitle,
                    message: notifMessage,
                    type: 'maintenance_update',
                    link: '/maintenance'
                });
            }
        } catch (notifErr) {
            console.error('Error creating admin maintenance notification:', notifErr);
        }

        res.status(201).json({
            success: true,
            message: 'Maintenance request submitted successfully! 🛠️',
            data: newRequest
        });
    } catch (error) {
        console.error('Create maintenance request error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to submit maintenance request.'
        });
    }
};

/**
 * Update status / assign technician (Admin/Staff)
 * PATCH /api/v1/maintenance/:id/status
 */
const updateStatus = async (req, res) => {
    try {
        const { id } = req.params;
        const { status, assigned_to, resolution_notes } = req.body;
        if (status !== undefined && !['pending','in_progress','completed','cancelled'].includes(status)) return res.status(400).json({ success:false, message:'Invalid maintenance status.' });

        const { updated, changed } = await pool.withTransaction(async db => {
            await db.query('SELECT id FROM maintenance_requests WHERE id = $1 FOR UPDATE', [id]);
            const previous = await Maintenance.findById(id);
            if (!previous) return {};
            const changed = (status !== undefined && status !== previous.status) ||
                (assigned_to !== undefined && assigned_to !== previous.assigned_to) ||
                (resolution_notes !== undefined && resolution_notes !== previous.resolution_notes);
            const updated = await Maintenance.updateStatus(id, { status, assigned_to, resolution_notes });
            return { updated, changed };
        });
        if (!updated) {
            return res.status(404).json({
                success: false,
                message: 'Maintenance request not found.'
            });
        }

        try {
            // Use the same account ownership check as the ticket read endpoint.
            const tenant = await Tenant.findById(updated.tenant_id);
            if (tenant?.user_id && changed) {
                const isCompleted = updated.status === 'completed';
                const notifTitle = isCompleted
                    ? 'Maintenance Completed! 🛠️✅'
                    : updated.status === 'in_progress'
                        ? 'Technician Dispatched! 🛠️'
                        : 'Maintenance Status Update 🛠️';

                const notifMessage = isCompleted
                    ? `Your maintenance ticket "${updated.title}" has been marked as COMPLETED! ${resolution_notes ? 'Notes: ' + resolution_notes : 'The reported issue has been resolved by our maintenance team.'}`
                    : `Ticket "${updated.title}" is now "${updated.status.toUpperCase().replace('_', ' ')}". ${assigned_to ? 'Assigned to: ' + assigned_to + '.' : ''} ${resolution_notes ? 'Notes: ' + resolution_notes : ''}`;

                await Notification.create({
                    user_id: tenant.user_id,
                    title: notifTitle,
                    message: (tenant.stall_number ? 'Stall ' + tenant.stall_number + ': ' : '') + notifMessage.trim(),
                    type: 'maintenance_update',
                    link: '/maintenance?ticket_id=' + updated.id
                });
            }
        } catch (notifErr) {
            console.error('Error creating maintenance status notification:', notifErr);
        }

        res.status(200).json({
            success: true,
            message: 'Maintenance ticket updated successfully! ✅',
            data: updated
        });
    } catch (error) {
        console.error('Update maintenance status error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to update maintenance request.'
        });
    }
};

/**
 * Get maintenance statistics
 * GET /api/v1/maintenance/stats
 */
const getStats = async (req, res) => {
    try {
        const stats = await Maintenance.getStats();
        res.status(200).json({
            success: true,
            data: stats
        });
    } catch (error) {
        console.error('Get maintenance stats error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to fetch maintenance statistics.'
        });
    }
};

/**
 * Delete request
 * DELETE /api/v1/maintenance/:id
 */
const deleteRequest = async (req, res) => {
    try {
        const { id } = req.params;
        await Maintenance.delete(id);
        res.status(200).json({
            success: true,
            message: 'Maintenance request deleted successfully.'
        });
    } catch (error) {
        console.error('Delete maintenance error:', error);
        res.status(500).json({
            success: false,
            message: 'Failed to delete maintenance request.'
        });
    }
};

module.exports = {
    getAllRequests,
    getRequestById,
    createRequest,
    updateStatus,
    getStats,
    deleteRequest
};
