const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { performance } = require('node:perf_hooks');
const root = path.resolve(__dirname, '../..');
const evidence = path.join(__dirname, 'evidence');

process.env.NODE_ENV = 'development';
process.env.DEMO_MODE = 'true';
process.env.JWT_SECRET = 'isolated-api-surface-fixture';
process.env.SUPPORT_CHAT_FILE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mr99-audit-api-')), 'support.json');
for (const key of Object.keys(process.env)) if (/^(DB_|PAYMONGO_|SUPABASE_|AUTH_RATE_LIMIT_STORE|NETLIFY$|VERCEL$)/.test(key)) delete process.env[key];
require('../../server/node_modules/dotenv').config = () => ({});
const app = require('../../server/server');

function protectedRoutes() {
    const mounts = fs.readFileSync(path.join(root, 'server/src/routes/index.js'), 'utf8');
    return [...mounts.matchAll(/router\.use\('([^']+)',\s*(\w+Routes|require\('\.\/v1\/(\w+)'\))/g)].flatMap(([, prefix, name, dynamic]) => {
        const router = require(path.join(root, 'server/src/routes/v1', dynamic || name));
        let globallyProtected = false;
        return router.stack.flatMap(layer => {
            if (!layer.route) {
                if (layer.handle.name === 'authenticate') globallyProtected = true;
                return [];
            }
            if (!globallyProtected && !layer.route.stack.some(item => item.handle.name === 'authenticate')) return [];
            const route = prefix + (layer.route.path === '/' ? '' : layer.route.path);
            return Object.keys(layer.route.methods).map(verb => ({ verb: verb.toUpperCase(), route }));
        });
    });
}

(async () => {
    const server = app.listen(0, '127.0.0.1');
    await new Promise(resolve => server.once('listening', resolve));
    const origin = `http://127.0.0.1:${server.address().port}`;
    const rows = [];
    try {
        for (const { verb, route } of protectedRoutes()) {
            const label = `${verb} /api/v1${route}`;
            const sample = route.replace(/:[A-Za-z_]+/g, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
            const start = performance.now();
            const response = await fetch(`${origin}/api/v1${sample}`, { method: verb, signal: AbortSignal.timeout(2000) });
            await response.arrayBuffer();
            rows.push({ id: `GATE-${createHash('sha256').update(label).digest('hex').slice(0, 12).toUpperCase()}`, label,
                ms: Math.round(performance.now() - start), http: response.status, status: response.status === 401 ? 'PASS' : 'FAIL' });
        }
        fs.writeFileSync(path.join(evidence, 'isolated-api-gates.json'), JSON.stringify(rows, null, 2));
        console.log(JSON.stringify({ cases: rows.length, pass: rows.filter(row => row.status === 'PASS').length,
            failures: rows.filter(row => row.status === 'FAIL').map(row => [row.label, row.http]) }));
    } finally { server.close(); }
})().catch(error => { console.error(error.code || error.name); process.exitCode = 1; });
