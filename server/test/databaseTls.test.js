const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const tls = require('node:tls');
const vm = require('node:vm');
const pg = require('pg');

const source = fs.readFileSync(path.join(__dirname, '../src/config/database.js'), 'utf8');
const openssl = process.env.MR99_TEST_OPENSSL || 'openssl';
const opensslAvailable = spawnSync(openssl, ['version'], { stdio: 'ignore' }).status === 0;

function configure(env, onPool) {
    const logs = [];
    const module = { exports: {} };
    const dependencies = {
        pg: { Pool: class extends pg.Pool {
            constructor(options) { super(options); onPool(this, options); }
        } },
        dotenv: { config() {} },
        bcryptjs: { hashSync: () => 'fixture-only' },
        crypto: require('node:crypto'),
        'node:fs': fs,
        'node:async_hooks': require('node:async_hooks')
    };
    vm.runInNewContext(source, {
        module, exports: module.exports, process: { env },
        require: name => dependencies[name],
        console: { log: message => logs.push(message), warn: message => logs.push(message) }
    });
    return { ...module.exports, logs };
}

test('TLS configuration fails before opening a pool when verification is disabled or the CA is unavailable', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr99-db-tls-invalid-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const invalid = path.join(dir, 'malformed.pem');
    fs.writeFileSync(invalid, '-----BEGIN CERTIFICATE-----\nnot-a-certificate\n-----END CERTIFICATE-----\n');
    const noPool = () => assert.fail('Invalid configuration must not construct a pool');
    const production = { NODE_ENV: 'production', DB_HOST: 'localhost', DB_SSL: 'true' };
    assert.throws(() => configure({ ...production, DB_SSL: 'false' }, noPool), /Verified TLS is required/);
    assert.throws(() => configure({ DB_HOST: 'hosted.example.invalid', DEMO_MODE: 'true' }, noPool), /Verified TLS is required/);
    assert.throws(() => configure({ PGHOST: 'hosted.example.invalid' }, noPool), /Verified TLS is required/);
    assert.throws(() => configure(production, noPool), /DB_SSL_CA_FILE is required/);
    assert.throws(() => configure({ ...production, DB_SSL_CA_FILE: path.join(dir, 'missing.pem') }, noPool), /Cannot read the CA certificate/);
    assert.throws(() => configure({ ...production, DB_SSL_CA_FILE: invalid }, noPool), /valid, current PEM CA certificates/);
});

function makeCertificate(dir, name, args) {
    execFileSync(openssl, args, { cwd: dir, stdio: 'ignore' });
    return path.join(dir, name);
}

test('the PostgreSQL client accepts a trusted local TLS server and rejects a wrong CA or hostname', {
    skip: !opensslAvailable && 'OpenSSL is needed to generate disposable TLS identities'
}, async t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mr99-db-tls-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const makeCa = name => makeCertificate(dir, name + '.crt', [
        'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2',
        '-subj', '/CN=' + name, '-addext', 'basicConstraints=critical,CA:TRUE',
        '-keyout', name + '.key', '-out', name + '.crt'
    ]);
    const ca = makeCa('trusted-test-root');
    const otherCa = makeCa('different-test-root');
    makeCertificate(dir, 'request.csr', [
        'req', '-new', '-newkey', 'rsa:2048', '-nodes', '-subj', '/CN=localhost', '-keyout', 'server.key', '-out', 'request.csr'
    ]);
    fs.writeFileSync(path.join(dir, 'extensions.cnf'), 'basicConstraints=critical,CA:FALSE\nsubjectAltName=DNS:localhost\nextendedKeyUsage=serverAuth\n');
    const leaf = makeCertificate(dir, 'server.crt', [
        'x509', '-req', '-in', 'request.csr', '-CA', ca, '-CAkey', 'trusted-test-root.key',
        '-CAcreateserial', '-days', '1', '-extfile', 'extensions.cnf', '-out', 'server.crt'
    ]);
    const env = { NODE_ENV: 'production', DB_HOST: 'localhost', DB_SSL: 'true' };
    assert.throws(() => configure({ ...env, DB_SSL_CA_FILE: leaf }, () => assert.fail('Leaf used as CA')), /valid, current PEM CA certificates/);

    const context = tls.createSecureContext({ cert: fs.readFileSync(leaf), key: fs.readFileSync(path.join(dir, 'server.key')) });
    const sockets = new Set();
    const authenticationOk = '520000000800000000';
    const readyForQuery = '5a0000000549';
    const server = net.createServer(raw => {
        sockets.add(raw);
        raw.on('close', () => sockets.delete(raw));
        raw.on('error', () => {});
        raw.once('data', request => {
            // PostgreSQL SSLRequest, followed by TLS and a minimal successful startup response.
            if (request.toString('hex') !== '0000000804d2162f') return raw.destroy();
            raw.write('S');
            const socket = new tls.TLSSocket(raw, { isServer: true, secureContext: context });
            socket.on('error', () => {});
            socket.once('data', () => socket.write(Buffer.from(authenticationOk + readyForQuery, 'hex')));
            socket.on('end', () => socket.end());
        });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(async () => {
        for (const socket of sockets) socket.destroy();
        await new Promise(resolve => server.close(resolve));
    });
    env.DB_PORT = String(server.address().port);
    const attempts = [
        { host: 'localhost', caPath: ca, success: true, message: /connected with verified TLS/ },
        { host: 'localhost', caPath: otherCa, success: false, message: /UNABLE_TO_VERIFY_LEAF_SIGNATURE/ },
        { host: '127.0.0.1', caPath: ca, success: false, message: /ERR_TLS_CERT_ALTNAME_INVALID/ }
    ];
    for (const { host, caPath, success, message } of attempts) {
        let pool;
        const db = configure({ ...env, DB_HOST: host, DB_SSL_CA_FILE: caPath }, (connectionPool, options) => {
            pool = connectionPool;
            assert.equal(options.ssl.rejectUnauthorized, true);
            assert.equal(options.ssl.minVersion, 'TLSv1.2');
            assert.equal(options.ssl.host, host);
            assert.equal(options.ssl.checkServerIdentity, undefined);
            assert.equal(options.connectionString, undefined);
        });
        try {
            assert.equal(await db.testConnection(), success, `${host} with ${path.basename(caPath)}`);
            assert.match(db.logs.join('\n'), message);
            if (success) {
                const connection = await db.pool.connect();
                assert.equal(connection.connection.stream.authorized, true);
                connection.release(true);
            }
        } finally {
            await pool.end();
        }
    }
});
