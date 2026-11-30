const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');

const root = path.resolve(__dirname, '../..');
const evidence = path.join(__dirname, 'evidence');
fs.mkdirSync(evidence, { recursive: true });
const suites = [
    ['back', 'server', ['test/*.test.js']],
    ['mobile', 'mobileapp', ['test/*.test.cjs']],
    ['desktop', 'desktopapp', ['test/*.test.js']],
    ['database', 'server', ['test/passwordRecovery.test.js', 'test/registrationVerification.test.js'], { RUN_DB_AUTH_TESTS: '1' }]
];

function run([name, folder, files, settings]) {
    return new Promise((resolve, reject) => {
        const started = performance.now();
        const child = spawn(process.execPath, ['--test', '--test-isolation=none', '--test-reporter=tap', ...files], {
            cwd: path.join(root, folder), env: { ...process.env, ...settings }, windowsHide: true
        });
        let output = '';
        child.stdout.on('data', chunk => { output += chunk; });
        child.stderr.resume();
        child.on('error', reject);
        child.on('close', exit => {
            const text = output.split(/\r?\n/);
            const rows = text.flatMap((line, index) => {
                const match = /^(ok|not ok) (\d+) - (.*?)(?: # (SKIP|TODO).*)?$/.exec(line);
                if (!match) return [];
                const duration = /^\s+duration_ms: ([\d.]+)/.exec(text[index + 2] || '');
                return [{ name: match[3], status: match[4] ? 'NOT TESTED' : match[1] === 'ok' ? 'PASS' : 'FAIL', ms: duration ? Number(duration[1]) : null }];
            });
            fs.writeFileSync(path.join(evidence, `suite-${name}.txt`), [
                `exit=${exit} elapsedMs=${Math.round(performance.now() - started)}`,
                ...rows.map(row => `${row.status} ${row.name}${row.ms === null ? '' : ` (${row.ms} ms)`}`)
            ].join('\n') + '\n');
            resolve({ name, folder, exit, rows });
        });
    });
}

Promise.all(suites.map(run)).then(results => {
    fs.writeFileSync(path.join(evidence, 'automated.json'), JSON.stringify(results, null, 2));
    for (const suite of results) console.log(suite.name, suite.exit, suite.rows.length, 'cases');
    if (results.some(suite => suite.exit || !suite.rows.length)) process.exitCode = 1;
}).catch(error => { console.error(error.code || error.name); process.exitCode = 1; });
