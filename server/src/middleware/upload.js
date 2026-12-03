const multer = require('multer');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const formats = require('./attachmentContent');

const uploadDir = path.join(__dirname, '../../uploads');
const uploadFolders = { photo: 'maintenance', proof_image: 'payments' };
const cloudStorage = Boolean(process.env.VERCEL || process.env.NETLIFY || process.env.UPLOAD_STORAGE === 'supabase');
const multipartErrors = new Set([
    'Malformed content type', 'Multipart: Boundary not found', 'Malformed part header',
    'Unexpected end of form', 'Unexpected end of file'
]);
const bodyTypes = new Set(['multipart/form-data', 'application/json', 'application/x-www-form-urlencoded']);
const allowedFiles = 'Upload a JPG, PNG, WEBP, GIF, or PDF file with a matching file extension.';
const uploadError = (status, code, message) => Object.assign(new Error(message), { status, code });

const parseUpload = multer({
    // Stage a single bounded file in memory so it is checked before it can become publicly accessible.
    storage: multer.memoryStorage(),
    limits: { fileSize: 3 * 1024 * 1024 },
    fileFilter(req, file, cb) {
        const format = Object.hasOwn(formats, file.mimetype) ? formats[file.mimetype] : null;
        if (format?.extensions.includes(path.extname(file.originalname).toLowerCase())) return cb(null, true);
        cb(uploadError(415, 'UNSUPPORTED_MEDIA_TYPE', allowedFiles));
    }
});

function normalizeError(error) {
    if (error instanceof multer.MulterError) {
        if (error.code === 'LIMIT_FILE_SIZE') return uploadError(413, error.code, 'The attachment exceeds the 3 MB file size limit.');
        if (error.code === 'LIMIT_FIELD_VALUE') return uploadError(413, error.code, 'A form field is too large. Shorten it and try again.');
        return uploadError(400, error.code, 'The upload form is invalid. Use the expected attachment field and submit again.');
    }
    if (multipartErrors.has(error.message)) {
        return uploadError(400, 'MALFORMED_MULTIPART', 'The upload form is incomplete or invalid. Select the file and submit it again.');
    }
    return error;
}

async function storeOnDisk(file, folder) {
    const destination = path.join(uploadDir, folder);
    const filename = `${file.fieldname}-${randomUUID()}${path.extname(file.originalname).toLowerCase()}`;
    const target = path.join(destination, filename);
    await fs.promises.mkdir(destination, { recursive: true });
    const handle = await fs.promises.open(target, 'wx');
    try {
        await handle.writeFile(file.buffer);
        await handle.close();
    } catch (error) {
        await handle.close().catch(() => {});
        await fs.promises.unlink(target).catch(() => {});
        throw error;
    }
    file.destination = destination;
    file.filename = filename;
    file.path = target;
    delete file.buffer;
}

function single(field, { memoryOnly = false } = {}) {
    const folder = uploadFolders[field];
    const parse = parseUpload.single(field);
    return (req, res, next) => {
        const contentType = req.headers['content-type']?.split(';')[0].trim().toLowerCase();
        if (contentType && !bodyTypes.has(contentType)) {
            return next(uploadError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send attachments using a multipart form.'));
        }
        parse(req, res, async error => {
            if (error) return next(normalizeError(error));
            if (!req.file) return next();
            const { mimetype, buffer } = req.file;
            if (!formats[mimetype].valid(buffer)) {
                return next(uploadError(400, 'INVALID_ATTACHMENT', 'The attachment is empty, damaged, or does not match its file type. Choose a valid file and try again.'));
            }
            try {
                if (!cloudStorage && !memoryOnly) await storeOnDisk(req.file, folder);
            } catch (storageError) {
                return next(storageError);
            }
            next();
        });
    };
}

module.exports = { single };
