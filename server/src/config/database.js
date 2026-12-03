const { Pool } = require('pg');
const dotenv = require('dotenv');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');

dotenv.config();

let isLiveDBConnected = false;
const { AsyncLocalStorage } = require('node:async_hooks');
const transactionContext = new AsyncLocalStorage();
const demoMode = process.env.DEMO_MODE === 'true' && process.env.NODE_ENV !== 'production';
let transactionQueue = Promise.resolve();

function databaseTlsOptions() {
    const host = (process.env.DB_HOST || process.env.PGHOST || 'localhost').toLowerCase();
    const loopback = ['localhost', '127.0.0.1', '::1'].includes(host);
    const tlsEnabled = process.env.DB_SSL === 'true';
    if (!tlsEnabled) {
        if (process.env.NODE_ENV === 'production' || !loopback) {
            throw new Error('[Database] Verified TLS is required. Set DB_SSL=true and configure DB_SSL_CA_FILE.');
        }
        return false;
    }

    const caPath = process.env.DB_SSL_CA_FILE?.trim();
    if (!caPath) throw new Error('[Database] DB_SSL_CA_FILE is required when DB_SSL=true.');
    let ca;
    try {
        ca = require('node:fs').readFileSync(caPath, 'utf8');
    } catch {
        throw new Error('[Database] Cannot read the CA certificate from DB_SSL_CA_FILE.');
    }
    try {
        const pemPattern = /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;
        const certificates = ca.match(pemPattern);
        if (!certificates || ca.replace(pemPattern, '').trim()) throw new Error();
        const now = Date.now();
        for (const entry of certificates) {
            const cert = new crypto.X509Certificate(entry);
            if (!cert.ca || !(Date.parse(cert.validFrom) <= now && now < Date.parse(cert.validTo))) throw new Error();
        }
    } catch {
        throw new Error('[Database] DB_SSL_CA_FILE must contain valid, current PEM CA certificates.');
    }
    // pg supplies SNI for DNS names only. Give Node's default identity check the host for IP connections too.
    return { ca, rejectUnauthorized: true, minVersion: 'TLSv1.2', host };
}

const ssl = databaseTlsOptions();

// Create pg connection pool
const pool = new Pool({
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT, 10) || 5432,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    ssl,
    max: (process.env.VERCEL || process.env.NETLIFY) ? 3 : 10,
    allowExitOnIdle: !!(process.env.VERCEL || process.env.NETLIFY),
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 3000,
});

// ==========================================================
// EXPLICIT LOCAL DEMO STORE (NEVER USED AS LIVE DATABASE FAILOVER)
// ==========================================================
const demoAdminPassword = demoMode ? process.env.DEMO_ADMIN_PASSWORD : undefined;
const createId = () => crypto.randomUUID();

const memoryDB = {
    users: demoAdminPassword ? [
        {
            id: '11111111-1111-4111-8111-111111111111',
            name: 'Demo Administrator',
            email: 'admin@example.invalid',
            password: bcrypt.hashSync(demoAdminPassword, 10),
            role: 'admin',
            is_active: true,
            created_at: new Date().toISOString()
        }
    ] : [],
    stalls: [],
    tenants: [],
    payments: [],
    applications: [],
    maintenance_requests: [],
    announcements: [],
    notifications: []
};

// Resilient Query Dispatcher
const dbQuery = async (text, params = []) => {
    const client = transactionContext.getStore();
    if (client) return client.query(text, params);
    if (isLiveDBConnected) return pool.query(text, params);
    if (!demoMode) throw new Error('Database unavailable. Configure PostgreSQL or explicitly enable DEMO_MODE for local testing.');

    // ==========================================================
    // IN-MEMORY EMULATOR FOR LOCAL DEMO MODE ONLY
    // ==========================================================
    const sql = text.trim().toLowerCase();

    // ----------------------------------------------------------
    // 1. DELETE OPERATIONS
    // ----------------------------------------------------------
    if (sql.startsWith('delete from stalls')) {
        const id = params[0];
        const idx = memoryDB.stalls.findIndex(s => s.id === id);
        if (idx !== -1) {
            const removed = memoryDB.stalls.splice(idx, 1)[0];
            // Unlink any tenants associated with this stall
            memoryDB.tenants.forEach(t => {
                if (t.stall_id === id) {
                    t.stall_id = null;
                    t.stall_number = null;
                }
            });
            return { rows: [removed], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('delete from tenants')) {
        const id = params[0];
        const idx = memoryDB.tenants.findIndex(t => t.id === id);
        if (idx !== -1) {
            const removed = memoryDB.tenants.splice(idx, 1)[0];
            if (removed.stall_id) {
                const stall = memoryDB.stalls.find(s => s.id === removed.stall_id);
                if (stall) {
                    stall.status = 'available';
                    stall.tenant_name = null;
                }
            }
            return { rows: [removed], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('delete from applications')) {
        const id = params[0];
        const idx = memoryDB.applications.findIndex(a => a.id === id);
        if (idx !== -1) {
            const removed = memoryDB.applications.splice(idx, 1)[0];
            return { rows: [removed], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('delete from announcements')) {
        const id = params[0];
        const idx = memoryDB.announcements.findIndex(a => a.id === id);
        if (idx !== -1) {
            const removed = memoryDB.announcements.splice(idx, 1)[0];
            return { rows: [removed], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('delete from users')) {
        const id = params[0];
        const idx = memoryDB.users.findIndex(u => u.id === id);
        if (idx !== -1) {
            const removed = memoryDB.users.splice(idx, 1)[0];
            return { rows: [removed], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('delete from payments')) {
        const id = params[0];
        const idx = memoryDB.payments.findIndex(p => p.id === id);
        if (idx !== -1) {
            const removed = memoryDB.payments.splice(idx, 1)[0];
            return { rows: [removed], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('delete from maintenance_requests')) {
        const id = params[0];
        const idx = memoryDB.maintenance_requests.findIndex(m => m.id === id);
        if (idx !== -1) {
            const removed = memoryDB.maintenance_requests.splice(idx, 1)[0];
            return { rows: [removed], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    }

    // ----------------------------------------------------------
    // 2. STALLS DUES OVERVIEW QUERY (Payment.getStallsBillingOverview)
    // ----------------------------------------------------------
    if (sql.includes('due_p.status') || sql.includes('agg.total_unpaid_amount') || sql.includes('stalls-overview')) {
        const overview = memoryDB.stalls.map(s => {
            const tenant = memoryDB.tenants.find(t => (t.stall_id === s.id && t.status === 'active') || t.name === s.tenant_name) || null;
            const stallPayments = memoryDB.payments.filter(p => p.stall_id === s.id || (tenant && p.tenant_id === tenant.id));

            // Find primary active due invoice (overdue > unpaid > pending_verification)
            const unpaidList = stallPayments.filter(p => ['overdue', 'unpaid', 'pending_verification'].includes(p.status));
            unpaidList.sort((a, b) => {
                const rank = { overdue: 1, unpaid: 2, pending_verification: 3 };
                return (rank[a.status] || 4) - (rank[b.status] || 4);
            });
            const due_p = unpaidList[0] || null;

            // Compute aggregates
            const total_unpaid_amount = unpaidList.reduce((acc, p) => acc + (Number(p.amount) + Number(p.late_fee || 0)), 0);
            const unpaid_invoices_count = unpaidList.length;

            const paidList = stallPayments.filter(p => p.status === 'paid');
            const total_paid_amount = paidList.reduce((acc, p) => acc + Number(p.amount) + Number(p.late_fee || 0), 0);
            const paid_invoices_count = paidList.length;

            const latest_paid = paidList.length > 0 ? paidList[0] : null;

            return {
                id: s.id,
                stall_number: s.stall_number,
                location: s.location,
                size: s.size,
                monthly_rent: s.monthly_rent,
                rent_type: s.rent_type, daily_rent: s.daily_rent, stall_id: s.id, stall_status: s.status, stall_location: s.location,
                status: s.status,
                description: s.description,
                tenant_id: tenant ? tenant.id : null,
                tenant_name: tenant ? tenant.name : (s.tenant_name || null),
                tenant_email: tenant ? tenant.email : null,
                tenant_phone: tenant ? tenant.phone : null,
                business_name: tenant ? tenant.business_name : null,
                business_type: tenant ? tenant.business_type : null,
                active_due_id: due_p ? due_p.id : null,
                active_due_amount: due_p ? due_p.amount : null,
                active_due_date: due_p ? due_p.due_date : null,
                active_due_status: due_p ? due_p.status : null,
                active_late_fee: due_p ? due_p.late_fee : 0,
                active_due_description: due_p ? due_p.description : null,
                total_unpaid_amount,
                unpaid_invoices_count,
                total_paid_amount,
                paid_invoices_count,
                latest_payment_date: latest_paid ? (latest_paid.payment_date || latest_paid.created_at) : null,
                latest_payment_method: latest_paid ? latest_paid.payment_method : null,
                latest_reference_number: latest_paid ? latest_paid.reference_number : null
            };
        });

        // Sort by Due status priority (Overdue > Unpaid > Pending > Settled), then Stall Number ASC
        overview.sort((a, b) => {
            const getRank = (status) => {
                if (status === 'overdue') return 1;
                if (status === 'unpaid') return 2;
                if (status === 'pending_verification') return 3;
                return 4;
            };
            const rankA = getRank(a.active_due_status);
            const rankB = getRank(b.active_due_status);
            if (rankA !== rankB) return rankA - rankB;
            return a.stall_number.localeCompare(b.stall_number);
        });

        return { rows: overview, rowCount: overview.length };
    }

    // ----------------------------------------------------------
    // 3. USERS QUERIES & MUTATIONS
    // ----------------------------------------------------------
    if (sql.includes('from users where lower(email) =') || sql.includes('from users where email =') || sql.includes('or phone =')) {
        const identifier = (params[0] || '').trim().toLowerCase();
        const cleanDigits = identifier.replace(/[^0-9]/g, '');
        const user = memoryDB.users.find(u => {
            const uEmail = (u.email || '').toLowerCase();
            const uPhone = (u.phone || '').trim();
            const uDigits = uPhone.replace(/[^0-9]/g, '');
            return (
                uEmail === identifier ||
                (uPhone && uPhone.toLowerCase() === identifier) ||
                (cleanDigits && cleanDigits.length >= 7 && uDigits && (uDigits === cleanDigits || uDigits.endsWith(cleanDigits) || cleanDigits.endsWith(uDigits)))
            );
        });
        return { rows: user ? [user] : [], rowCount: user ? 1 : 0 };
    }

    if (sql.includes('from users where id =')) {
        const user = memoryDB.users.find(u => u.id === params[0]);
        return { rows: user ? [user] : [], rowCount: user ? 1 : 0 };
    }

    if (sql === "select id from users where role in ('admin', 'staff')") {
        const rows = memoryDB.users.filter(user => ['admin', 'staff'].includes(user.role)).map(({ id }) => ({ id }));
        return { rows, rowCount: rows.length };
    }

    if (sql.includes('from users')) {
        return { rows: memoryDB.users, rowCount: memoryDB.users.length };
    }

    if (sql.startsWith('insert into users')) {
        const newUser = {
            id: createId(),
            name: params[0],
            email: params[1],
            password: params[2],
            role: params[3] || 'tenant',
            phone: params[4] || '',
            address: params[5] || '',
            is_active: true,
            created_at: new Date().toISOString()
        };
        memoryDB.users.unshift(newUser);
        return { rows: [{ id: newUser.id }], rowCount: 1 };
    }

    if (sql.startsWith('update users')) {
        const [assignments, predicate] = sql.split(' where ');
        const idParam = predicate?.match(/\bid = \$(\d+)/);
        const id = idParam ? params[Number(idParam[1]) - 1] : params[params.length - 1];
        const u = memoryDB.users.find(x => x.id === id);
        const passwordParam = predicate?.match(/\bpassword = \$(\d+)/);
        if (u && (!passwordParam || u.password === params[Number(passwordParam[1]) - 1])) {
            for (const match of assignments.matchAll(/(\w+) = \$(\d+)/g)) {
                if (match[1] !== 'id') u[match[1]] = params[Number(match[2]) - 1];
            }
            return { rows: [u], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    }

    // ----------------------------------------------------------
    // 4. STALLS QUERIES & MUTATIONS
    // ----------------------------------------------------------
    if (sql.includes('from stalls')) {
        if (sql.includes('where s.id =') || sql.includes('where id =')) {
            const stall = memoryDB.stalls.find(s => s.id === params[0]);
            return { rows: stall ? [stall] : [], rowCount: stall ? 1 : 0 };
        }
        if (sql.includes('count(*) as total')) {
            const total = memoryDB.stalls.length;
            const available = memoryDB.stalls.filter(s => s.status === 'available').length;
            const occupied = memoryDB.stalls.filter(s => s.status === 'occupied').length;
            const maintenance = memoryDB.stalls.filter(s => s.status === 'maintenance').length;
            const reserved = memoryDB.stalls.filter(s => s.status === 'reserved').length;
            return { rows: [{ total, available, occupied, maintenance, reserved }], rowCount: 1 };
        }
        return { rows: memoryDB.stalls, rowCount: memoryDB.stalls.length };
    }

    if (sql.startsWith('insert into stalls')) {
        const newStall = {
            id: createId(),
            stall_number: params[0],
            location: params[1],
            size: params[2],
            monthly_rent: parseFloat(params[3]),
            status: params[4] || 'available',
            rent_type: params[7] || 'monthly',
            daily_rent: params[8] == null ? null : Number(params[8]),
            description: params[5] || '',
            created_at: new Date().toISOString()
        };
        memoryDB.stalls.unshift(newStall);
        return { rows: [{ id: newStall.id }], rowCount: 1 };
    }

    if (sql.startsWith('update stalls')) {
        const id = params[params.length - 1];
        const s = memoryDB.stalls.find(x => x.id === id);
        if (s) {
            for (const m of sql.matchAll(/(\w+) = \$(\d+)/g)) if (m[1] !== 'id') s[m[1]] = params[Number(m[2])-1];
            return { rows: [s], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    }

    // ----------------------------------------------------------
    // 5. TENANTS QUERIES & MUTATIONS
    // ----------------------------------------------------------
    if (sql.includes('from tenants')) {
        if (sql.includes('t.id as tenant_id')) {
            const rows = memoryDB.tenants.map(t => {
                const stall = memoryDB.stalls.find(s => s.id === t.stall_id);
                return { ...t, tenant_id: t.id, stall_number: stall?.stall_number, monthly_rent: stall?.monthly_rent, rent_type: stall?.rent_type, daily_rent: stall?.daily_rent };
            });
            return { rows, rowCount: rows.length };
        }
        if (sql.includes('where t.id =') || sql.includes('where id =')) {
            const t = memoryDB.tenants.find(x => x.id === params[0]);
            return { rows: t ? [t] : [], rowCount: t ? 1 : 0 };
        }
        if (sql.includes('where t.stall_id =')) {
            const t = memoryDB.tenants.find(x => x.stall_id === params[0] && x.status === 'active');
            return { rows: t ? [t] : [], rowCount: t ? 1 : 0 };
        }
        if (sql.includes('where t.user_id =') || sql.includes('where user_id =')) {
            const t = memoryDB.tenants.find(x => x.user_id === params[0]);
            return { rows: t ? [t] : [], rowCount: t ? 1 : 0 };
        }
        if (sql.includes('where email =')) {
            const t = memoryDB.tenants.find(x => x.email?.toLowerCase() === params[0]?.toLowerCase());
            return { rows: t ? [t] : [], rowCount: t ? 1 : 0 };
        }
        if (sql.includes('count(*) as total')) {
            const total = memoryDB.tenants.length;
            const active = memoryDB.tenants.filter(t => t.status === 'active').length;
            const inactive = memoryDB.tenants.filter(t => t.status === 'inactive').length;
            const pending = memoryDB.tenants.filter(t => t.status === 'pending').length;
            return { rows: [{ total, active, inactive, pending }], rowCount: 1 };
        }
        const rows = memoryDB.tenants.filter(t => {
            for (const match of sql.matchAll(/\bt\.(user_id|status|stall_id) = \$(\d+)/g)) {
                if (t[match[1]] !== params[Number(match[2]) - 1]) return false;
            }
            return true;
        }).map(t => { const stall = memoryDB.stalls.find(s => s.id === t.stall_id); return { ...t, stall_number: stall?.stall_number, monthly_rent: stall?.monthly_rent, rent_type: stall?.rent_type, daily_rent: stall?.daily_rent, location: stall?.location }; });
        return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('insert into tenants')) {
        const newT = {
            id: createId(),
            user_id: params[0],
            stall_id: params[1],
            name: params[2],
            email: params[3],
            phone: params[4],
            address: params[5],
            business_name: params[6],
            business_type: params[7],
            contract_start: params[8],
            contract_end: params[9],
            status: params[10] || 'pending',
            application_id: params[11] || null,
            created_at: new Date().toISOString()
        };
        memoryDB.tenants.unshift(newT);
        return { rows: [{ id: newT.id }], rowCount: 1 };
    }

    if (sql.startsWith('update tenants')) {
        const id = params[params.length - 1];
        const t = memoryDB.tenants.find(x => x.id === id);
        if (t) {
            for (const match of sql.matchAll(/\b(\w+) = \$(\d+)/g)) {
                if (match[1] !== 'id') t[match[1]] = params[Number(match[2]) - 1];
            }
            return { rows: [t], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    }

    // ----------------------------------------------------------
    // 6. PAYMENTS QUERIES & MUTATIONS
    // ----------------------------------------------------------
    if (sql.includes('from payments')) {
        if (sql.includes('group by payment_method')) {
            const groups=new Map();
            for(const p of memoryDB.payments.filter(p=>p.status==='paid')) {const method=p.payment_method || 'Unknown';const row=groups.get(method)||{method,count:0,total_amount:0};row.count++;row.total_amount+=Number(p.amount)+Number(p.late_fee||0);groups.set(method,row);}
            const rows=[...groups.values()];return {rows,rowCount:rows.length};
        }

        if (sql.includes('where p.id =') || sql.includes('where id =')) {
            const p = memoryDB.payments.find(x => x.id === params[0]);
            return { rows: p ? [p] : [], rowCount: p ? 1 : 0 };
        }
        if (sql.includes('where p.tenant_id =') || sql.includes('where tenant_id =')) {
            let tPayments = memoryDB.payments.filter(x => x.tenant_id === params[0]);
            if (sql.includes('extract(month')) {
                tPayments = tPayments.filter(p => {
                    const date = new Date(p.due_date);
                    return date.getUTCMonth() + 1 === Number(params[1]) && date.getUTCFullYear() === Number(params[2]) && p.stall_id === params[3];
                });
            }
            return { rows: tPayments, rowCount: tPayments.length };
        }
        if (sql.includes('where p.stall_id =') || sql.includes('where stall_id =')) {
            const sPayments = memoryDB.payments.filter(x => x.stall_id === params[0]);
            return { rows: sPayments, rowCount: sPayments.length };
        }
        if (sql.includes('count(*) as total') || sql.includes('sum(case when status')) {
            const total_collected = memoryDB.payments.filter(p => p.status === 'paid').reduce((a, b) => a + Number(b.amount) + Number(b.late_fee || 0), 0);
            const total_outstanding = memoryDB.payments.filter(p => p.status !== 'paid').reduce((a, b) => a + Number(b.amount) + Number(b.late_fee || 0), 0);
            return {
                rows: [{
                    total: memoryDB.payments.length,
                    paid: memoryDB.payments.filter(p => p.status === 'paid').length,
                    unpaid: memoryDB.payments.filter(p => p.status === 'unpaid').length,
                    overdue: memoryDB.payments.filter(p => p.status === 'overdue').length,
                    pending_verification: memoryDB.payments.filter(p => p.status === 'pending_verification').length,
                    total_collected,
                    total_outstanding
                }],
                rowCount: 1
            };
        }

        // Enrich payments with latest tenant and stall numbers
        const enrichedPayments = memoryDB.payments.map(p => {
            const t = memoryDB.tenants.find(x => x.id === p.tenant_id);
            const s = memoryDB.stalls.find(x => x.id === p.stall_id);
            return {
                ...p,
                tenant_name: p.tenant_name || (t ? t.name : 'Commercial Tenant'),
                tenant_email: p.tenant_email || (t ? t.email : null),
                tenant_phone: p.tenant_phone || (t ? t.phone : null),
                business_name: t ? t.business_name : null,
                stall_number: p.stall_number || (s ? s.stall_number : 'STALL'),
                stall_location: s ? s.location : ''
            };
        });

        const filteredPayments = enrichedPayments.filter(p => {
            for (const match of sql.matchAll(/(?:p\.|t\.)(user_id|tenant_id|stall_id|status) = \$(\d+)/g)) {
                const value = match[1] === 'user_id' ? memoryDB.tenants.find(t => t.id === p.tenant_id)?.user_id : p[match[1]];
                if (value !== params[Number(match[2]) - 1]) return false;
            }
            for (const match of sql.matchAll(/extract\((month|year) from p.due_date\) = \$(\d+)/g)) {
                const date = new Date(p.due_date);
                if ((match[1] === 'month' ? date.getUTCMonth() + 1 : date.getUTCFullYear()) !== Number(params[Number(match[2]) - 1])) return false;
            }
            return true;
        });
        return { rows: filteredPayments, rowCount: filteredPayments.length };
    }

    if (sql.startsWith('update payments')) {
        const invoiceParam = /where id\s*=\s*\$(\d+)/.exec(sql);
        const id = invoiceParam ? params[Number(invoiceParam[1])-1] : undefined;
        const p = memoryDB.payments.find(x => x.id === id);
        if (p) {
            if (sql.includes("paymongo_payment_id=$1")) {
                Object.assign(p,{status:'paid',payment_method:'paymongo_online',reference_number:params[0],paymongo_payment_id:params[0],payment_date:params[2] || new Date().toISOString().slice(0,10)});
                return {rows:[p],rowCount:1};
            }
            if (sql.includes("payment_method = 'cash_office'")) {
                Object.assign(p, { status: 'paid', payment_method: 'cash_office', reference_number: params[0], received_by: params[1],
                    cash_received_cents: params[2], change_given_cents: params[3], payment_date: new Date().toISOString().slice(0,10) });
                return { rows: [p], rowCount: 1 };
            }

            if (sql.includes("status <> 'paid'") && p.status === 'paid') return { rows: [], rowCount: 0 };
            if (sql.includes("and status = 'pending_verification' and paymongo_checkout_id is null") &&
                (p.status !== 'pending_verification' || p.paymongo_checkout_id)) return { rows: [], rowCount: 0 };
            if (sql.includes('paymongo_checkout_id = $1')) {
                p.paymongo_checkout_id = params[0]; p.paymongo_checkout_url = params[1]; p.reference_number = params[2] || p.reference_number;
            }
            // Check for recordPayment / mark as paid
            if (sql.includes("status = 'paid'") || sql.includes('status = $1') || sql.includes('payment_date = current_date')) {
                p.status = params[0] || 'paid';
                p.payment_date = p.status === 'paid' ? new Date().toISOString().split('T')[0] : null;
                p.payment_method = params[1] || p.payment_method || 'paymongo_online';
                p.reference_number = params[2] || p.reference_number || `REF-${Date.now()}`;
                if (params[3]) p.proof_image = params[3];
                if (params[4]) p.paymongo_checkout_id = params[4];
            }
            if (sql.includes('late_fee =')) {
                p.status = 'overdue';
                p.late_fee = parseFloat(p.amount) * 0.05;
            }
            return { rows: [p], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
    }

    if (sql.startsWith('insert into payments')) {
        const newPayment = {
            id: createId(),
            billing_type: sql.includes("'daily'") ? 'daily' : sql.includes("'monthly'") ? 'monthly' : null,
            billing_period: sql.includes('billing_period') ? params[5] : null,
            tenant_id: params[0],
            stall_id: params[1],
            amount: parseFloat(params[2]),
            due_date: params[3],
            status: sql.includes("'unpaid'") ? 'unpaid' : (params[5] || 'unpaid'),
            payment_date: sql.includes("'unpaid'") ? null : params[4],
            description: sql.includes("'unpaid'") ? params[4] : params[11],
            late_fee: sql.includes('billing_period') ? 0 : Number(params[12] || 0),
            paymongo_checkout_id: sql.includes('billing_period') ? null : params[9],
            paymongo_checkout_url: sql.includes('billing_period') ? null : params[10],
            payment_method: sql.includes('billing_period') ? null : params[6],
            reference_number: sql.includes('billing_period') ? null : params[7],
            created_at: new Date().toISOString()
        };
        memoryDB.payments.unshift(newPayment);
        return { rows: [{ id: newPayment.id }], rowCount: 1 };
    }

    // ----------------------------------------------------------
    // 7. APPLICATIONS QUERIES & MUTATIONS
    // ----------------------------------------------------------
    if (sql.includes('from applications')) {
        if (sql.includes('where a.id =') || sql.includes('where id =')) {
            const app = memoryDB.applications.find(a => a.id === params[0]);
            return { rows: app ? [app] : [], rowCount: app ? 1 : 0 };
        }
        return { rows: memoryDB.applications, rowCount: memoryDB.applications.length };
    }

    if (sql.startsWith('insert into applications')) {
        const stall = memoryDB.stalls.find(row => row.id === params[1]);
        const fields = ['user_id', 'stall_id', 'full_name', 'email', 'phone', 'business_name', 'business_type', 'notes', 'valid_id_url', 'business_permit_url'];
        const app = { id: createId(), status: 'pending', created_at: new Date().toISOString() };
        fields.forEach((field, i) => app[field] = params[i]);
        app.quoted_frequency = stall?.rent_type || 'monthly';
        app.quoted_amount = stall?.rent_type === 'daily' ? stall.daily_rent : stall?.monthly_rent;
        memoryDB.applications.push(app);
        return { rows: [{ id: app.id }], rowCount: 1 };
    }
    if (sql.startsWith('update applications')) {
        const app = memoryDB.applications.find(a => a.id === params[params.length - 1]);
        if (!app) return { rows: [], rowCount: 0 };
        for (const match of sql.matchAll(/(\w+) = \$(\d+)/g)) {
            if (match[1] !== 'id') app[match[1]] = params[Number(match[2]) - 1];
        }
        app.reviewed_at = new Date().toISOString();
        return { rows: [app], rowCount: 1 };
    }

    // ----------------------------------------------------------
    // 8. MAINTENANCE REQUESTS
    // ----------------------------------------------------------
    if (sql.includes('from maintenance_requests')) {
        const tickets = memoryDB.maintenance_requests;
        if (sql.includes('count(*) as total')) {
            const totals = { total: tickets.length, pending: 0, in_progress: 0, completed: 0, urgent: 0 };
            for (const ticket of tickets) {
                if (['pending', 'in_progress', 'completed'].includes(ticket.status)) totals[ticket.status]++;
                if (ticket.priority === 'urgent') totals.urgent++;
            }
            return { rows: [totals], rowCount: 1 };
        }
        const filters = [...sql.matchAll(/(?:where|and) (?:m\.)?(id|status|category|priority|tenant_id|stall_id) = \$(\d+)/g)];
        const rows = tickets.filter(ticket => filters.every(([, field, index]) => ticket[field] === params[Number(index) - 1]));
        return { rows, rowCount: rows.length };
    }

    if (sql.startsWith('insert into maintenance_requests')) {
        const now = new Date().toISOString();
        const newM = {
            id: createId(),
            tenant_id: params[0],
            stall_id: params[1],
            title: params[2],
            description: params[3],
            category: params[4] || 'general',
            priority: params[5] || 'medium',
            status: 'pending',
            photo_url: params[6] ?? null,
            assigned_to: null,
            resolution_notes: null,
            created_at: now,
            updated_at: now
        };
        memoryDB.maintenance_requests.unshift(newM);
        return { rows: [{ id: newM.id }], rowCount: 1 };
    }

    if (sql.startsWith('update maintenance_requests')) {
        const [status, assignedTo, resolutionNotes, id] = params;
        const ticket = memoryDB.maintenance_requests.find(row => row.id === id);
        if (!ticket) return { rows: [], rowCount: 0 };

        // Mirror the model's SQL COALESCE semantics for partial updates.
        ticket.status = status ?? ticket.status;
        ticket.assigned_to = assignedTo ?? ticket.assigned_to;
        ticket.resolution_notes = resolutionNotes ?? ticket.resolution_notes;
        ticket.updated_at = new Date().toISOString();
        return { rows: [{ ...ticket }], rowCount: 1 };
    }

    // ----------------------------------------------------------
    // 9. ANNOUNCEMENTS & NOTIFICATIONS
    // ----------------------------------------------------------
    if (sql.includes('from announcements')) {
        return { rows: memoryDB.announcements, rowCount: memoryDB.announcements.length };
    }

    if (sql.startsWith('insert into announcements')) {
        const newA = {
            id: createId(),
            author_id: params[0],
            title: params[1],
            content: params[2],
            category: params[3] || 'general',
            is_pinned: params[4] || false,
            target_audience: params[5] || 'all',
            created_at: new Date().toISOString()
        };
        memoryDB.announcements.unshift(newA);
        return { rows: [{ id: newA.id }], rowCount: 1 };
    }

    if (sql.includes('from notifications')) {
        const userNotifs = memoryDB.notifications.filter(n => n.user_id === params[0]);
        if (sql.includes('count(*) as unread_count')) {
            const unread = userNotifs.filter(n => !n.is_read).length;
            return { rows: [{ unread_count: unread }], rowCount: 1 };
        }
        return { rows: userNotifs, rowCount: userNotifs.length };
    }

    if (sql.startsWith('update notifications')) {
        if (sql.includes('where id = $1 and user_id = $2')) {
            const notif = memoryDB.notifications.find(n => n.id === params[0] && n.user_id === params[1]);
            if (notif) notif.is_read = true;
            return { rows: [notif || {}], rowCount: notif ? 1 : 0 };
        }
        if (sql.includes('where user_id = $1')) {
            let count = 0;
            memoryDB.notifications.filter(n => n.user_id === params[0]).forEach(n => {
                n.is_read = true;
                count++;
            });
            return { rows: [], rowCount: count };
        }
    }

    if (sql.startsWith('insert into notifications')) {
        const newN = {
            id: createId(),
            user_id: params[0],
            title: params[1],
            message: params[2],
            type: params[3] || 'general',
            link: params[4] || null,
            is_read: false,
            created_at: new Date().toISOString()
        };
        memoryDB.notifications.unshift(newN);
        return { rows: [{ id: newN.id }], rowCount: 1 };
    }

    // Generic fallback return
    return { rows: [], rowCount: 0 };
};

// Safe Pool Wrapper
const safePool = {
    query: dbQuery,
    connect: async () => pool.connect(),
    end: () => pool.end(),
    withTransaction: async work => {
        const existing = transactionContext.getStore();
        if (existing) {
            const savepoint = 'nested_' + crypto.randomUUID().replace(/-/g, '');
            await existing.query(`SAVEPOINT ${savepoint}`);
            try { const result = await work(existing); await existing.query(`RELEASE SAVEPOINT ${savepoint}`); return result; }
            catch (error) { await existing.query(`ROLLBACK TO SAVEPOINT ${savepoint}`); throw error; }
        }
        if (isLiveDBConnected) {
            const client = await pool.connect();
            try {
                await client.query('BEGIN');
                const result = await transactionContext.run(client, () => work(client));
                await client.query('COMMIT');
                return result;
            } catch (error) { await client.query('ROLLBACK'); throw error; }
            finally { client.release(); }
        }
        if (!demoMode) throw new Error('Database unavailable.');
        const run = transactionQueue.then(async () => {
            const snapshot = structuredClone(memoryDB);
            try { return await work({ query: dbQuery }); }
            catch (error) { Object.assign(memoryDB, snapshot); throw error; }
        });
        transactionQueue = run.catch(() => {});
        return run;
    }
};

// Test Connection Function
const testConnection = async () => {
    try {
        if (demoMode) { console.warn('Explicit DEMO_MODE: records are temporary and are lost on restart.'); return true; }
        const client = await pool.connect();
        console.log(ssl
            ? '[Database] PostgreSQL connected with verified TLS.'
            : '[Database] PostgreSQL connected to a local non-production database without TLS.');
        isLiveDBConnected = true;
        client.release();
        return true;
    } catch (error) {
        const code = /^[A-Z0-9_]+$/.test(error.code || '') ? error.code : 'CONNECTION_FAILED';
        console.warn(`[Database] PostgreSQL connection failed (verified TLS ${ssl ? 'required' : 'disabled for local non-production'}): ${code}.`);
        isLiveDBConnected = false;
        return false;
    }
};

module.exports = { pool: safePool, testConnection };
