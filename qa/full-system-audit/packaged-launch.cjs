const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const evidence = path.join(__dirname, 'evidence');
const jar = path.resolve(__dirname, '../../desktopapp/dist/win-unpacked/MR99 Commercial Stall Management System.exe');
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'mr99-qa-packaged-'));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check) {
    for (let i = 0; i < 120; i++) { const value = await check(); if (value) return value; await delay(180); }
    throw Error('No verified packaged renderer within the observation window.');
}

(async () => {
    const start = performance.now();
    const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
    let child, socket, logs = '', launchError, result;
    try {
        child = spawn(jar, ['--headless', '--disable-gpu', '--remote-debugging-port=0', `--user-data-dir=${profile}`],
            { env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
        child.on('error', error => { launchError = error; });
        child.stderr.on('data', data => { logs += data; });
        const port = await until(() => {
            if (launchError) throw launchError;
            if (child.exitCode !== null) throw Error(`Process exited ${child.exitCode}.`);
            return /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)/.exec(logs)?.[1];
        });
        const target = await until(async () => (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(entry => entry.type === 'page'));
        socket = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
        let cursor = 0;
        const pending = new Map();
        const call = (method, params = {}) => new Promise((resolve, reject) => {
            const id = ++cursor; pending.set(id, { resolve, reject }); socket.send(JSON.stringify({ id, method, params }));
        });
        socket.addEventListener('message', ({ data }) => {
            const message = JSON.parse(data);
            if (!message.id) return;
            const item = pending.get(message.id); pending.delete(message.id);
            if (message.error) item.reject(Error(message.error.message)); else item.resolve(message.result);
        });
        const evaluate = async expression => (await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })).result.value;
        await until(() => evaluate('!!document.querySelector("#admin-email") && document.querySelector(".auth-logo")?.naturalWidth > 0'));
        const startupMs = Math.round(performance.now() - start);
        const app = await evaluate('({protocol:location.protocol,nodeAvailable:typeof window.require!=="undefined",logo:document.querySelector(".auth-logo").naturalWidth})');
        const auth = await evaluate('fetch("/api/v1/auth/me").then(response=>response.status)');
        const passed = app.protocol === 'mr99:' && !app.nodeAvailable && app.logo > 0 && auth === 401;
        const shot = await call('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(evidence, 'desktop-packaged-login.png'), Buffer.from(shot.data, 'base64'));
        result = { status: passed ? 'PASS' : 'FAIL', startupMs, app, auth, detail: 'Headless launch from the packaged Windows executable. No installer or account used.' };
    } catch (error) { result = { status: 'BLOCKED', detail: error.code || error.message }; }
    finally { socket?.close(); if (child?.exitCode === null) child.kill(); }
    fs.writeFileSync(path.join(evidence, 'desktop-launch.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result));
})().catch(error => { console.error(error.code || error.name); process.exitCode = 1; });
