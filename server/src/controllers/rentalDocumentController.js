const { createHash, randomUUID } = require('node:crypto');
const Tenant = require('../models/Tenant');
const { pool } = require('../config/database');
const storage = require('../services/uploadStorage');

const fail = (status, message) => Object.assign(new Error(message), { status });
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const tenantMetadata = 'id,version,display_filename,mime_type,size_bytes,sha256,created_at,is_current,supersedes_id,CASE WHEN is_current THEN \'current\' ELSE \'superseded\' END AS document_status';
const metadata = tenantMetadata + ',uploaded_by,revision_reason';
const signedSeconds = 120;

async function rental(req) {
    if (!uuid.test(req.params.id)) throw fail(400, 'Invalid rental agreement.');
    const lease = await Tenant.findById(req.params.id);
    if (!lease || (req.userRole === 'tenant' && lease.user_id !== req.userId)) throw fail(404, 'Rental agreement not found.');
    return lease;
}

async function list(req, res, next) {
    try {
        const lease = await rental(req);
        const { rows } = await pool.query(`SELECT ${req.userRole === 'tenant' ? tenantMetadata : metadata} FROM rental_documents WHERE tenant_id=$1 ORDER BY version DESC`, [lease.id]);
        res.set('Cache-Control', 'private, no-store');
        res.json({ success: true, data: rows });
    } catch (error) { next(error); }
}

async function download(req, res, next) {
    try {
        const lease = await rental(req);
        const version = req.params.documentId;
        if (version && !uuid.test(version)) throw fail(400, 'Invalid document version.');
        const { rows: [document] } = await pool.query(`SELECT object_key,${metadata} FROM rental_documents WHERE tenant_id=$1
            AND (($2::uuid IS NULL AND is_current) OR id=$2::uuid)`, [lease.id, version || null]);
        if (!document) throw fail(404, 'No contract PDF is on file for this rental version.');
        const prefix = 'storage://contracts/' + lease.id + '/';
        if (!document.object_key.startsWith(prefix) || !/^[a-z0-9_-]+\.pdf$/i.test(document.object_key.slice(prefix.length))) throw fail(409, 'The stored document needs administrator review.');
        const url = await storage.url(document.object_key, signedSeconds, { requirePrivate: true });
        res.set('Cache-Control', 'private, no-store');
        res.json({ success: true, data: { url, expires_in: signedSeconds, version: document.version } });
    } catch (error) { next(error); }
}

function documentName(original) {
    const stem = String(original).split(/[\\/]/).at(-1).replace(/\.pdf$/i, '')
        .normalize('NFKC').replace(/[^a-zA-Z0-9 ._-]/g, '_').replace(/^[. ]+|[. ]+$/g, '').slice(0, 100);
    return (stem || 'contract') + '.pdf';
}

async function upload(req, res, next) {
    let attemptedKey, attemptedLeaseId;
    try {
        const lease = await rental(req);
        if (!req.file) throw fail(400, 'Select a contract PDF.');
        if (req.file.mimetype !== 'application/pdf') throw fail(415, 'Upload the contract in PDF format.');
        const reason = req.body?.revision_reason;
        if (reason != null && (typeof reason !== 'string' || reason.trim().length > 500)) throw fail(400, 'Use a revision reason of up to 500 characters.');
        const document = await pool.withTransaction(async db => {
            const lock = await db.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [lease.id]);
            if (!lock.rowCount) throw fail(404, 'Rental agreement not found.');
            const { rows: [previous] } = await db.query('SELECT id,version FROM rental_documents WHERE tenant_id=$1 AND is_current', [lease.id]);
            const objectId = randomUUID();
            attemptedLeaseId = lease.id;
            attemptedKey = 'storage://contracts/' + lease.id + '/' + objectId + '.pdf';
            const key = await storage.save({ ...req.file, originalname: 'contract.pdf' }, 'contracts', lease.id, { requirePrivate: true, objectId });
            if (key !== attemptedKey) throw new Error('Invalid private document object reference.');
            if (previous) await db.query('UPDATE rental_documents SET is_current=FALSE WHERE id=$1', [previous.id]);
            const { rows: [created] } = await db.query(`INSERT INTO rental_documents
                (tenant_id, object_key, version, display_filename, size_bytes, sha256, uploaded_by, supersedes_id, revision_reason)
                VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING ${metadata}`,
            [lease.id, key, previous ? previous.version + 1 : 1, documentName(req.file.originalname), req.file.buffer.length,
                createHash('sha256').update(req.file.buffer).digest('hex'), req.userId, previous?.id || null, reason?.trim() || null]);
            return created;
        });
        res.status(201).json({ success: true, message: 'Lease contract version saved.', data: document });
    } catch (error) {
        if (attemptedKey) {
            try {
                // A lost COMMIT response is ambiguous. Clean up only when PostgreSQL
                // confirms that this request's unique object was never registered.
                const registered = await pool.withTransaction(async db => {
                    await db.query('SELECT id FROM tenants WHERE id=$1 FOR UPDATE', [attemptedLeaseId]);
                    return db.query('SELECT 1 FROM rental_documents WHERE object_key=$1', [attemptedKey]);
                });
                if (!registered.rowCount) await storage.removeNewContract(attemptedKey);
            } catch (cleanupError) {
                console.warn('[Contract upload cleanup deferred]', cleanupError.code || cleanupError.name);
            }
        }
        next(error);
    }
}

module.exports = { list, download, upload, rental };
