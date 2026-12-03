import api from './axiosConfig';

// ============================================
// AUTH ENDPOINTS
// ============================================
export const authAPI = {
    register: (data) => api.post('/auth/register', data),
    login: (data) => api.post('/auth/login', { ...data, audience: 'admin' }),
    getMe: (signal) => api.get('/auth/me', { signal }),
    logout: () => api.post('/auth/logout'),
    updateProfile: (data) => api.put('/auth/profile', data),
    changePassword: (data) => api.put('/auth/change-password', data),
};

// ============================================
// STALL ENDPOINTS
// ============================================
export const stallAPI = {
    getAll: (params, signal) => api.get('/stalls', { params, signal }),
    getById: (id, signal) => api.get(`/stalls/${id}`, { signal }),
    getDetails: (id, signal) => api.get(`/stalls/${id}/details`, { signal }),
    create: (data) => api.post('/stalls', data),
    update: (id, data) => api.put(`/stalls/${id}`, data),
    updateStatus: (id, status) => api.patch(`/stalls/${id}/status`, { status }),
    delete: (id) => api.delete(`/stalls/${id}`),
    getStats: (signal) => api.get('/stalls/stats', { signal }),
    getQRCode: (id) => api.get(`/stalls/${id}/qrcode`),
};

// ============================================
// TENANT ENDPOINTS
// ============================================
export const tenantAPI = {
    getContractHistory: id => api.get('/tenants/' + encodeURIComponent(id) + '/contract-documents'),
    getContractDocument: (id, version) => api.get('/tenants/' + encodeURIComponent(id) + (version ? '/contract-documents/' + encodeURIComponent(version) : '/contract-document')),
    uploadContractDocument: (id, form) => api.post('/tenants/' + encodeURIComponent(id) + '/contract-document', form, { headers: { 'Content-Type': 'multipart/form-data' } }),
    getAll: (params, signal) => api.get('/tenants', { params, signal }),
    getById: (id, signal) => api.get(`/tenants/${id}`, { signal }),
    create: (data) => api.post('/tenants', data),
    update: (id, data) => api.put(`/tenants/${id}`, data),
    updateStatus: (id, status) => api.patch(`/tenants/${id}/status`, { status }),
    delete: (id) => api.delete(`/tenants/${id}`),
    getStats: (signal) => api.get('/tenants/stats', { signal }),
    getExpiring: (days, signal) => api.get('/tenants/expiring', { params: { days }, signal }),
    assignStall: (id, stallId) => api.patch(`/tenants/${id}/assign-stall`, { stall_id: stallId }),
};

// ============================================
// APPLICATION ENDPOINTS
// ============================================
export const applicationAPI = {
    getAll: (params, signal) => api.get('/applications', { params, signal }),
    getById: (id, signal) => api.get(`/applications/${id}`, { signal }),
    create: (data) => api.post('/applications', data),
    review: (id, data) => api.patch(`/applications/${id}/review`, data),
    getStats: (signal) => api.get('/applications/stats', { signal }),
    delete: (id) => api.delete(`/applications/${id}`),
};

// ============================================
// PAYMENT & PAYMONGO ENDPOINTS
// ============================================
export const paymentAPI = {
    getAll: (params, signal) => api.get('/payments', { params, signal }),
    getById: (id) => api.get(`/payments/${id}`),
    getByTenant: (tenantId, signal) => api.get(`/payments/tenant/${tenantId}`, { signal }),
    create: (data) => api.post('/payments', data),
    createCustomBill: (data) => api.post('/payments/custom-bills', data),
    update: (id, data) => api.put(`/payments/${id}`, data),
    recordPayment: (id, formDataOrData) => {
        if (formDataOrData instanceof FormData) {
            return api.patch(`/payments/${id}/record`, formDataOrData, {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
        }
        return api.patch(`/payments/${id}/record`, formDataOrData);
    },
    recordOfficePayment: (id, data) => api.post(`/payments/${id}/office-payment`, data),
    getOtcRequests: (params, signal) => api.get('/payments/otc-requests', { params, signal }),
    getOtcRequest: (reference) => api.get(`/payments/otc-requests/${encodeURIComponent(reference)}`),
    prepareOtcCash: (reference) => api.post(`/payments/otc-requests/${encodeURIComponent(reference)}/prepare-cash`),
    confirmOtcCash: (reference, data) => api.post(`/payments/otc-requests/${encodeURIComponent(reference)}/confirm`, data),
    getOtcConflicts: () => api.get('/payments/otc-provider-conflicts'),
    createPaymongoCheckout: (id) => api.post(`/payments/${id}/paymongo-checkout`),
    verifyPaymongo: (id, data) => api.post(`/payments/${id}/verify-paymongo`, data),
    getStats: (signal) => api.get('/payments/stats', { signal }),
    getStallsOverview: (params, signal) => api.get('/payments/stalls-overview', { params, signal }),
    getOverdue: (signal) => api.get('/payments/overdue', { signal }),
    getReport: (month, year, signal) => api.get('/payments/report', { params: { month, year }, signal }),
    getAnalytics: (params, signal) => api.get('/payments/analytics', { params, signal }),
    getBillingStatus: (signal) => api.get('/payments/billing-status', { signal }),
    generateBills: (data) => api.post('/payments/generate-bills', data),
    applyLateFees: () => api.post('/payments/apply-late-fees'),
    getTenantSummary: (tenantId, signal) => api.get(`/payments/tenant/${tenantId}/summary`, { signal }),
    delete: (id) => api.delete(`/payments/${id}`),
};

// ============================================
// MAINTENANCE ENDPOINTS
// ============================================
export const maintenanceAPI = {
    getAll: (params, signal) => api.get('/maintenance', { params, signal }),
    getById: (id) => api.get(`/maintenance/${id}`),
    create: (data) => {
        if (data instanceof FormData) {
            return api.post('/maintenance', data, {
                headers: { 'Content-Type': 'multipart/form-data' }
            });
        }
        return api.post('/maintenance', data);
    },
    updateStatus: (id, data) => api.patch(`/maintenance/${id}/status`, data),
    getStats: (signal) => api.get('/maintenance/stats', { signal }),
    delete: (id) => api.delete(`/maintenance/${id}`),
};

// ============================================
// ANNOUNCEMENT ENDPOINTS
// ============================================
export const announcementAPI = {
    getAll: (params, signal) => api.get('/announcements', { params, signal }),
    getById: (id) => api.get(`/announcements/${id}`),
    create: (data) => api.post('/announcements', data),
    update: (id, data) => api.put(`/announcements/${id}`, data),
    delete: (id) => api.delete(`/announcements/${id}`),
};

// ============================================
// NOTIFICATION ENDPOINTS
// ============================================
export const notificationAPI = {
    getAll: (signal) => api.get('/notifications', { signal }),
    markRead: (id) => api.patch(`/notifications/${id}/read`),
    markAllRead: () => api.post('/notifications/mark-all-read'),
};

// ============================================
// MESSAGE / CHAT ENDPOINTS
// ============================================
export const messageAPI = {
    getConversations: (signal) => api.get('/messages/conversations', { signal }),
    getThread: (contactId, signal) => api.get(`/messages/thread/${contactId}`, { signal }),
    send: (data) => api.post('/messages', data),
};

// ============================================
// USER MANAGEMENT ENDPOINTS
// ============================================
export const userAPI = {
    getAll: (params, signal) => api.get('/users', { params, signal }),
    update: (id, data) => api.put(`/users/${id}`, data),
    delete: (id) => api.delete(`/users/${id}`),
};
