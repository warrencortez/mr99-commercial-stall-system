const supabase = require('../config/supabase');
const PREFIX = 'storage://';
function bucket() { return supabase.storage().storage.from(process.env.SUPABASE_STORAGE_BUCKET || 'stall-uploads'); }
async function ensurePrivateBucket() {
    const response = await supabase.storage().storage.getBucket(process.env.SUPABASE_STORAGE_BUCKET || 'stall-uploads');
    if (response.error || response.data?.public !== false) {
        throw Object.assign(new Error('A private storage bucket is required for lease contracts.'), { status: 503 });
    }
}

async function save(file, folder, userId, { requirePrivate = false, objectId = require('node:crypto').randomUUID() } = {}) {
    if (requirePrivate) await ensurePrivateBucket();
    const path = `${folder}/${userId}/${objectId}${require('node:path').extname(file.originalname).toLowerCase()}`;
    const { error } = await bucket().upload(path, file.buffer, { contentType: file.mimetype, upsert: false });
    if (error) throw new Error(folder === 'contracts' ? 'Contract upload failed. Please try again.' : 'Photo upload failed. Please try again.');
    return PREFIX + path;
}
async function url(value, expiresIn = 3600, { requirePrivate = false } = {}) {
    if (requirePrivate) await ensurePrivateBucket();
    if (!value?.startsWith(PREFIX)) return value;
    const { data, error } = await bucket().createSignedUrl(value.slice(PREFIX.length), expiresIn);
    if (error) throw new Error('Attachment is temporarily unavailable.');
    return data.signedUrl;
}
async function signRecords(records, field) {
    if (Array.isArray(records)) return Promise.all(records.map(record => signRecords(record, field)));
    if (!records) return records;
    return { ...records, [field]: await url(records[field]) };
}
async function removeNewContract(key) {
    if (!/^storage:\/\/contracts\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/i.test(key)) throw new Error('Invalid contract cleanup key.');
    await ensurePrivateBucket();
    const { error } = await bucket().remove([key.slice(PREFIX.length)]);
    if (error) throw new Error('Unable to remove the failed contract upload.');
}
module.exports = { save, url, signRecords, removeNewContract };
