const scheme = 'mr99';
const appOrigin = `${scheme}://app`;
const apiOrigin = 'https://stall-leasing-server.onrender.com';
const websiteOrigin = 'https://mr99commercial.netlify.app';

function isAppUrl(value) {
    try {
        const url = new URL(value);
        return url.protocol === `${scheme}:` && url.host === 'app' && !url.username && !url.password;
    } catch { return false; }
}

module.exports = { scheme, appOrigin, apiOrigin, websiteOrigin, isAppUrl };
