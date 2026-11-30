const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { inflateRawSync } = require('node:zlib');
const { spawn } = require('node:child_process');
const asar = require('../../desktopapp/node_modules/@electron/asar');

const root = path.resolve(__dirname, '../..');
const evidence = path.join(__dirname, 'evidence');
const packageDir = path.join(root, 'desktopapp/dist');
const packagedExe = path.join(packageDir, 'win-unpacked/MR99 Commercial Stall Management System.exe');
const apk = path.resolve(root, '../MR99-Android-Preview-6d746d1c.apk');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

function zipEntry(buffer, target) {
    const end = buffer.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    if (end < 0) return null;
    const central = end - buffer.readUInt32LE(end + 12);
    const start = central - buffer.readUInt32LE(end + 16);
    for (let cursor = central; cursor < end;) {
        if (buffer.readUInt32LE(cursor) !== 0x02014b50) return null;
        const nameSize = buffer.readUInt16LE(cursor + 28);
        const name = buffer.toString('utf8', cursor + 46, cursor + 46 + nameSize);
        if (name === target) {
            const local = start + buffer.readUInt32LE(cursor + 42);
            const begin = local + 30 + buffer.readUInt16LE(local + 26) + buffer.readUInt16LE(local + 28);
            const bytes = buffer.subarray(begin, begin + buffer.readUInt32LE(cursor + 20));
            return buffer.readUInt16LE(cursor + 10) === 8 ? inflateRawSync(bytes) : bytes;
        }
        cursor += 46 + nameSize + buffer.readUInt16LE(cursor + 30) + buffer.readUInt16LE(cursor + 32);
    }
    return null;
}

function attemptLaunch() {
    return new Promise(resolve => {
        const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mr99-audit-electron-'));
        const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
        let child;
        try { child = spawn(packagedExe, ['--headless', '--disable-gpu', `--user-data-dir=${profile}`], { env, windowsHide: true, stdio: 'ignore' }); }
        catch (error) { resolve({ status: 'BLOCKED', detail: error.code || error.name }); return; }
        const timer = setTimeout(() => { child.kill(); resolve({ status: 'NOT TESTED', detail: 'Process started but installed UI was not verified.' }); }, 4500);
        child.on('error', error => { clearTimeout(timer); resolve({ status: 'BLOCKED', detail: error.code || error.name }); });
        child.on('exit', exit => { clearTimeout(timer); resolve({ status: 'BLOCKED', detail: `Process exit ${exit}` }); });
    });
}

(async () => {
    const installerName = path.join(packageDir, 'MR99-Commercial-Stall-Setup-1.0.0.exe');
    const setup = fs.readFileSync(installerName);
    const exe = fs.readFileSync(packagedExe);
    const tar = path.join(packageDir, 'win-unpacked/resources/app.asar');
    const tarBytes = fs.readFileSync(tar);
    const packaged = zipEntry(setup, 'resources/app.asar');
    const sourceMatch = ['main.js','protocol.js','oauth.js','preload.js','settings.js'].every(file =>
        fs.readFileSync(path.join(root, 'desktopapp', file)).equals(asar.extractFile(tar, file)));
    const entries = asar.listPackage(tar).map(item => item.replaceAll('\\', '/'));
    const hasEnvFile = entries.some(file => /\/\.env(?:\.|$)|^\/server\//.test(file));
    const rendererMatch = entries.filter(file => file.startsWith('/renderer/') && /\.(?:js|css|png|html|json)$/.test(file)).every(file =>
        asar.extractFile(tar, path.normalize(file.slice(1))).equals(fs.readFileSync(path.join(root, 'desktopapp', file.slice(1)))));
    const apkBytes = fs.readFileSync(apk);
    const apkBundle = zipEntry(apkBytes, 'assets/index.android.bundle');
    const config = require('../../server/node_modules/dotenv').parse(fs.readFileSync(path.join(root, 'server/.env')));
    const keys = ['DB_PASSWORD','JWT_SECRET','PAYMONGO_SECRET_KEY','PAYMONGO_WEBHOOK_SECRET','SUPABASE_SERVICE_ROLE_KEY'];
    const inspected = { desktopArchive: tarBytes, androidBundle: apkBundle };
    const webDist = fs.readFileSync(path.join(__dirname, 'web-build-path.txt'), 'utf8').trim();
    inspected.webBundle = Buffer.concat(fs.readdirSync(path.join(webDist, 'assets')).filter(file => file.endsWith('.js')).map(file => fs.readFileSync(path.join(webDist, 'assets', file))));
    const secretScan = Object.fromEntries(Object.entries(inspected).map(([name, bytes]) => [name, bytes ? {
        checked: keys.filter(key => config[key]?.length >= 12).length,
        matchingKeyNames: keys.filter(key => config[key]?.length >= 12 && bytes.includes(Buffer.from(config[key])))
    } : null]));
    const result = { installer: { size: setup.length, sha256: sha256(setup), payloadMatches: packaged?.equals(tarBytes) ?? false,
        isX64: exe.readUInt16LE(exe.readUInt32LE(0x3c) + 4) === 0x8664, sourceMatch, rendererMatch, hasEnvFile },
        launch: await attemptLaunch(), apk: { size: apkBytes.length, sha256: sha256(apkBytes), manifest: Boolean(zipEntry(apkBytes, 'AndroidManifest.xml')),
            classes: Boolean(zipEntry(apkBytes, 'classes.dex')), bundle: Boolean(apkBundle), containsRecoveryScreenLabel: apkBundle?.includes('Reset Your Password') ?? false }, secretScan };
    fs.writeFileSync(path.join(evidence, 'artifacts.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
})().catch(error => { console.error(error.code || error.name); process.exitCode = 1; });
