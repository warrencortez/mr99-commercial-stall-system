const pngSignature = Buffer.from('89504e470d0a1a0a', 'hex');
const crcTable = Uint32Array.from({ length: 256 }, (_, byte) => {
    let crc = byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    return crc;
});

function validPngChunk(buffer, offset, crcOffset) {
    let crc = 0xffffffff;
    for (let index = offset + 4; index < crcOffset; index++) crc = (crc >>> 8) ^ crcTable[(crc ^ buffer[index]) & 0xff];
    return ((crc ^ 0xffffffff) >>> 0) === buffer.readUInt32BE(crcOffset);
}

function validPng(buffer) {
    if (!buffer.subarray(0, 8).equals(pngSignature) || buffer.length < 45 ||
        buffer.readUInt32BE(8) !== 13 || buffer.toString('ascii', 12, 16) !== 'IHDR') return false;

    let hasImageData = false;
    for (let offset = 8; offset + 12 <= buffer.length;) {
        const length = buffer.readUInt32BE(offset);
        const next = offset + 12 + length;
        if (next > buffer.length || !validPngChunk(buffer, offset, next - 4)) return false;
        const type = buffer.toString('ascii', offset + 4, offset + 8);
        if (type === 'IDAT' && length > 0) hasImageData = true;
        if (type === 'IEND') return hasImageData && length === 0 && next === buffer.length;
        offset = next;
    }
    return false;
}

const formats = {
    'image/png': { extensions: ['.png'], valid: validPng },
    'image/jpeg': { extensions: ['.jpg', '.jpeg'], valid: buffer => buffer.length > 8 &&
        buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff &&
        buffer[buffer.length - 2] === 0xff && buffer[buffer.length - 1] === 0xd9 },
    'image/gif': { extensions: ['.gif'], valid: buffer => buffer.length > 13 &&
        /^GIF8[79]a$/.test(buffer.toString('ascii', 0, 6)) && buffer[buffer.length - 1] === 0x3b },
    'image/webp': { extensions: ['.webp'], valid: buffer => buffer.length > 20 &&
        buffer.toString('ascii', 0, 4) === 'RIFF' && buffer.readUInt32LE(4) + 8 === buffer.length &&
        /^WEBPVP8[ LX]$/.test(buffer.toString('ascii', 8, 16)) },
    'application/pdf': { extensions: ['.pdf'], valid: buffer => buffer.length >= 14 &&
        /^%PDF-\d\.\d/.test(buffer.toString('ascii', 0, 8)) &&
        /%%EOF\s*$/.test(buffer.subarray(-1024).toString('latin1')) }
};

module.exports = formats;
