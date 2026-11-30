const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const parser = require('../../mobileapp/node_modules/@babel/parser');
const root = path.resolve(__dirname, '../..');
const evidence = name => JSON.parse(fs.readFileSync(path.join(__dirname, 'evidence', `${name}.json`), 'utf8'));
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
const write = (file, value) => fs.writeFileSync(path.join(__dirname, file), value);
const cases = [];
const platforms = ['Web Application','Mobile Application','Desktop Application','Backend API','Database','Authentication','Payment Integration','Security','Cross-Platform Integration'];
const hash = value => createHash('sha256').update(value).digest('hex').slice(0, 12).toUpperCase();
const add = (id, platform, module, title, method, expected, status, basis = '', ms = null) => cases.push({ id, platform, module, title, method, expected, status, basis, ms });
const notTested = 'NOT TESTED';
const blocked = 'BLOCKED';

function walkFiles(dir) {
    return fs.readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(entry => {
        const rel = `${dir}/${entry.name}`;
        return entry.isDirectory() ? walkFiles(rel) : [rel];
    });
}
function visit(node, fn) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) { for (const entry of node) visit(entry, fn); return; }
    if (!node.type) return;
    fn(node);
    for (const entry of Object.values(node)) visit(entry, fn);
}
const attr = (node, name) => node.attributes.find(item => item.name?.name === name)?.value;
const literal = node => node?.type === 'StringLiteral' ? node.value : node?.expression?.type === 'StringLiteral' ? node.expression.value : '';
const tag = node => node.name.type === 'JSXMemberExpression' ? `${node.name.object.name}.${node.name.property.name}` : node.name.name;

const modules = ['Authentication','Dashboard','Stalls','Tenants','Applications','Billing / PayMongo / Receipts','Maintenance','Announcements',
    'Notifications','Reports','Accounts','Messaging / Support','System Assistant','Packaging / Deployment','Database / Jobs'];
function classify(value) {
    const terms = [['password|jwt|google|register|otp|profile|\bauth\b','Authentication'],['webhook|receipt|billing|paymongo|invoice|payment|cash|settlement','Billing / PayMongo / Receipts'],
        ['dashboard','Dashboard'],['assistant','System Assistant'],['support|bot|chat|agent|message|conversation','Messaging / Support'],['notification','Notifications'],
        ['announcement','Announcements'],['maintenance|fix hub','Maintenance'],['application|approval','Applications'],['stall','Stalls'],['tenant','Tenants'],
        ['report','Reports'],['users|account','Accounts'],['netlify|vercel|expo|android|electron|asset|build|navigation','Packaging / Deployment']];
    return terms.find(([pattern]) => new RegExp(pattern, 'i').test(value))?.[1] || 'Database / Jobs';
}

const automated = evidence('automated');
const index = new Map();
for (const suite of automated) for (const row of suite.rows) {
    if (suite.name === 'database' && index.has(`back:${row.name}`) && index.get(`back:${row.name}`).status === 'PASS') continue;
    const key = `${suite.name === 'database' && index.has(`back:${row.name}`) ? 'back' : suite.name}:${row.name}`;
    index.set(key, { ...row, suite: suite.name });
}
for (const [key, row] of index) {
    const module = classify(row.name);
    const platform = row.suite === 'database' ? 'Database' : row.suite === 'desktop' ? 'Desktop Application' : row.suite === 'mobile' ? 'Mobile Application' :
        /unauthorized|forged|wrong portals|without proof|isolat|foreign accounts|signature rejects/i.test(row.name) ? 'Security' :
        module === 'Authentication' ? 'Authentication' : module === 'Billing / PayMongo / Receipts' ? 'Payment Integration' : 'Backend API';
    add(`AUTO-${hash(key)}`, platform, module, row.name, row.suite === 'database' ? 'Database integration test' : 'Automated test',
        'Existing suite assertion completes successfully.', row.status, `evidence/suite-${row.suite}.txt`, row.ms);
}

const controls = { webapp: 0, mobileapp: 0 }, navigation = [];
for (const [app, platform] of [['webapp','Web Application'],['mobileapp','Mobile Application']]) {
    for (const file of walkFiles(`${app}/src`).filter(file => /\.[cm]?jsx?$/.test(file))) {
        const source = read(file);
        const ast = parser.parse(source, { sourceType: 'unambiguous', plugins: ['jsx'] });
        visit(ast.program, node => {
            if (node.type !== 'JSXOpeningElement') return;
            const component = tag(node);
            const nav = (component === 'Route' && literal(attr(node, 'path'))) ||
                (component?.endsWith('.Screen') && literal(attr(node, 'name')));
            const loc = `${file}:${node.loc.start.line}`;
            if (nav) {
                navigation.push({ platform, name: nav, loc });
                add(`NAV-${hash(loc)}`, platform, classify(loc), `${component} ${nav} context and failure states`, 'Manual test',
                    'Verify direct entry, navigation, accessibility and exceptional states.', app === 'mobileapp' ? blocked : notTested,
                    `${loc}${app === 'mobileapp' ? ' · Android device unavailable' : ''}`);
            }
            const explicitControl = /^(button|input|textarea|select|form|a|Link|NavLink|TextInput|TouchableOpacity|TouchableHighlight|Pressable|Switch|Button|Picker|Modal|Dropdown|Dropdown\.Item)$/.test(component || '');
            const handlers = node.attributes.filter(item => /^on(?:Press|Click|Change|Submit|Select|Confirm|Toggle)/.test(item.name?.name || '')).map(item => item.name.name);
            if (!explicitControl && !handlers.length) return;
            controls[app]++;
            const label = ['accessibilityLabel','aria-label','title','name','placeholder','id','to'].map(key => literal(attr(node, key))).find(Boolean);
            add(`CTRL-${hash(`${loc}:${node.loc.start.column}`)}`, platform, classify(loc), `${component}${label ? ` · ${label}` : ''}${handlers.length ? ` · ${handlers.join(', ')}` : ''}`,
                app === 'mobileapp' ? 'Physical device test' : 'Manual test', 'Exercise the control in context, including keyboard or focus and applicable error states.',
                app === 'mobileapp' ? blocked : notTested, `${loc}${app === 'mobileapp' ? ' · Android device unavailable' : ''}`);
        });
    }
}

const mounts = Object.fromEntries([...read('server/src/routes/index.js').matchAll(/router\.use\('([^']+)',\s*(\w+Routes|require\('\.\/v1\/(\w+)'\))/g)]
    .map(([, prefix, name, dynamic]) => [(dynamic || name), `/api/v1${prefix}`]));
const endpoints = [];
for (const file of [...walkFiles('server/src/routes'), 'server/server.js'].filter(file => file.endsWith('.js'))) {
    const prefix = file === 'server/server.js' ? '' : file.endsWith('/index.js') ? '/api/v1' : mounts[path.basename(file, '.js')];
    if (prefix === undefined) continue;
    const text = read(file);
    for (const match of text.matchAll(/(?:router|app)\.(get|post|put|patch|delete|options)\(\s*'([^']+)'/g)) {
        const route = prefix + (match[2] === '/' && prefix ? '' : match[2]);
        const loc = `${file}:${text.slice(0, match.index).split('\n').length}`;
        const verb = match[1].toUpperCase();
        endpoints.push({ verb, route, loc });
        add(`END-${hash(`${verb} ${route}`)}`, 'Backend API', classify(route), `${verb} ${route} full endpoint contract`,
            'API integration test', 'Verify valid input, expected authorization, validation and relevant state or response guarantees.', notTested, loc);
    }
}

const browser = evidence('browser');
for (const row of browser) {
    add(row.id, row.id === 'QA-API-ANNOUNCE' || row.id.startsWith('QA-CROSS') ? 'Cross-Platform Integration' : row.id.startsWith('QA-API') ? 'Backend API' : 'Web Application',
        classify(row.name), row.name, row.method, 'Verify the stated isolated fixture read or interaction.', row.status,
        `evidence/browser.json${row.assertion ? ` · ${row.assertion}` : ''}`, row.ms);
}

const gates = evidence('isolated-api-gates');
for (const row of gates) add(row.id, 'Security', classify(row.label), `${row.label} unauthenticated gate`, 'API integration test',
    'Ordinary anonymous request is rejected with 401 before handler execution.', row.status,
    `evidence/isolated-api-gates.json · HTTP ${row.http}`, row.ms);
const publicRun = evidence('public-observations');
for (const row of publicRun.observations) {
    add(`LIVE-${hash(row.name)}`, row.name.startsWith('Netlify') ? 'Web Application' : row.name.includes('Payment') ? 'Payment Integration' : 'Backend API',
        classify(row.name), row.name, 'API integration test', 'Expected read-only HTTP response and applicable header/page marker.', row.result,
        `evidence/public-observations.json · HTTP ${row.http || 'unavailable'}`, row.ms);
}
const db = publicRun.db;
const tables = db.schema || [];
for (const [name, result] of Object.entries(db.checks || {})) {
    add(`DB-${hash(name)}`, 'Database','Database / Jobs',name,'Database integration test','Zero inconsistent rows or groups.', result.count ? 'FAIL' : 'PASS',
        `evidence/public-observations.json · count ${result.count}`,result.ms);
}
const requirements = {
    registrationCompletion: db.columns?.some(column => column.table_name === 'registration_verifications' && column.column_name === 'verified_at'),
    passwordRecoveryTable: tables.some(table => table.name === 'password_recoveries'),
    authSessionVersion: db.columns?.some(column => column.table_name === 'users' && column.column_name === 'auth_version'),
    googleIdentityLink: db.columns?.some(column => column.table_name === 'users' && column.column_name === 'supabase_user_id')
};
for (const [name, present] of Object.entries(requirements)) add(`DB-${hash(name)}`, 'Database','Authentication', name,'Database integration test',
    'Required schema element exists in the configured Supabase database.', db.connected ? present ? 'PASS' : 'FAIL' : blocked, 'evidence/public-observations.json');
add('QA-SEC-RLS','Security','Database / Jobs','Observe RLS and SELECT grants for public tables','Database integration test',
    'All observed application tables have RLS and no direct anon/authenticated SELECT grant.',
    !db.connected ? blocked : tables.length && tables.every(table => table.rls && !table.anon_select && !table.authenticated_select) ? 'PASS' : 'FAIL','evidence/public-observations.json');
const maintenanceDb = evidence('maintenance-postgres');
add('QA-DB-MAINT','Database','Maintenance','Maintenance model status persists in a PostgreSQL temporary-table fixture','Database integration test',
    'Status is updated and immediately visible in the same fixture.',maintenanceDb.status,'evidence/maintenance-postgres.json',maintenanceDb.ms);

const artifacts = evidence('artifacts');
const desktopLaunch = evidence('desktop-launch');
const expo = evidence('expo-config');
const lint = evidence('web-lint');
const alignment = evidence('runtime-alignment');
add('QA-RUNTIME-ALIGNMENT','Cross-Platform Integration','Packaging / Deployment','Compare local Render and Supabase settings','Automated test',
    'Local Android and desktop target Render; local Android and backend Supabase project/key agree.',
    alignment.mobileUsesExpectedRender && alignment.desktopUsesExpectedRender && alignment.localSupabaseProjectMatches && alignment.localPublishableKeyMatches ? 'PASS' : 'FAIL',
    'evidence/runtime-alignment.json · Local configuration assertion only');
add('QA-WEB-BUILD','Web Application','Packaging / Deployment','Compile Vite production assets','Automated test','Production build exits zero.','PASS','evidence/build-validation.txt');
add('QA-WEB-LINT','Web Application','Packaging / Deployment','Run repository web lint','Automated test','ESLint exits zero.',lint.exit ? 'FAIL' : 'PASS','evidence/web-lint.json');
add('QA-MOB-EXPORT','Mobile Application','Packaging / Deployment','Export current Android Hermes bundle','Automated test','Current-source Android export succeeds.','PASS','evidence/build-validation.txt');
add('QA-MOB-DEPS','Mobile Application','Packaging / Deployment','Check Expo dependency recommendations using local SDK metadata','Automated test','Offline Expo checker exits zero.','PASS','evidence/build-validation.txt · Offline check only');
add('QA-MOB-CONFIG','Mobile Application','Packaging / Deployment','Inspect generated Android intent handling and APK build profile','Automated test','leasehub is registered on exported singleTask activity and preview targets APK.',
    expo.scheme === 'leasehub' && expo.hasLeasehubFilter && expo.exported === 'true' && expo.launchMode === 'singleTask' && expo.previewBuildType === 'apk' ? 'PASS' : 'FAIL','evidence/expo-config.json');
add('QA-MOB-APK','Mobile Application','Packaging / Deployment','Verify Android APK contains current password recovery UI marker','Automated test','APK includes manifest, dex and the current recovery UI marker.',
    artifacts.apk.manifest && artifacts.apk.classes && artifacts.apk.containsRecoveryScreenLabel ? 'PASS' : 'FAIL','evidence/artifacts.json');
add('QA-DESKTOP-PACKAGE','Desktop Application','Packaging / Deployment','Inspect NSIS archive and compare packaged payload to current desktop files','Automated test','Embedded archive matches x64 app and current compiled assets/source.',
    artifacts.installer.payloadMatches && artifacts.installer.isX64 && artifacts.installer.sourceMatch && artifacts.installer.rendererMatch ? 'PASS' : 'FAIL','evidence/artifacts.json');
add('QA-DESKTOP-LAUNCH','Desktop Application','Packaging / Deployment','Launch unpacked Electron product executable','Automated test','The packaged admin login opens, the logo loads, Node is unavailable to the renderer, and the protected endpoint returns 401.',
    desktopLaunch.status,`evidence/desktop-launch.json · ${desktopLaunch.detail}`,desktopLaunch.startupMs);
const foundSecrets = Object.values(artifacts.secretScan).some(result => result?.matchingKeyNames.length);
add('QA-SEC-SECRET','Security','Packaging / Deployment','Check selected configured server secret literals in the three compiled artifact samples','Automated test',
    'No matching configured secret values and no .env in packaged desktop files.',foundSecrets || artifacts.installer.hasEnvFile ? 'FAIL' : Object.values(artifacts.secretScan).some(result => !result) ? blocked : 'PASS','evidence/artifacts.json');

const gaps = [
    ['GAP-SEC-WEB','Security','Security','SQL parameterization, XSS and file upload policy across all handlers',notTested,'Targeted defensive review remains.'],
    ['GAP-SEC-AUDIT','Security','Security','Independent security signoff and negative-path coverage for all roles',notTested,'Existing denial and isolation assertions are narrower than full signoff.'],
    ['GAP-AUTH-GOOGLE-W','Authentication','Authentication','Real Google OAuth and first-time linkage on Netlify',blocked,'No authorized interactive Google test account.'],
    ['GAP-AUTH-GOOGLE-M','Authentication','Authentication','Installed Android OAuth chooser and callback',blocked,'No Android device and no authorized interactive Google test account.'],
    ['GAP-AUTH-GOOGLE-D','Authentication','Authentication','Installed desktop system-browser OAuth callback',blocked,'No installed-client validation or Google test account used.'],
    ['GAP-AUTH-REG','Authentication','Authentication','Actual registration email provides six digits and permits in-app signup',blocked,'No authorized disposable email/provider credentials for real sending.'],
    ['GAP-AUTH-RECOVERY','Authentication','Authentication','Actual recovery email, OTP and password reset',blocked,'No authorized disposable email/provider credentials for real sending.'],
    ['GAP-ADMIN-OTP','Authentication','Authentication','Administrator email OTP recovery from the shared web login','NOT APPLICABLE','Tenant-only recovery is implemented.'],
    ['GAP-PAY-TEST','Payment Integration','Billing / PayMongo / Receipts','Real PayMongo test checkout and signed webhook',blocked,'No isolated PayMongo test environment used.'],
    ['GAP-PAY-RETURN','Payment Integration','Billing / PayMongo / Receipts','Android Return to Merchant foreground, background and cold-start receipt',blocked,'No Android device and no isolated PayMongo checkout.'],
    ['GAP-MOB-UI','Mobile Application','Packaging / Deployment','Installed APK startup, keyboard, safe areas and layout across Android screen sizes',blocked,'No Android device or emulator available.'],
    ['GAP-DESKTOP-LIFECYCLE','Desktop Application','Packaging / Deployment','Install, shortcuts, launch, window controls, restart and uninstall',blocked,'Unpacked EXE launched; installer lifecycle requires a disposable Windows environment.'],
    ['GAP-DESKTOP-NATIVE','Desktop Application','Reports','Installed desktop printing, PDF and real document download',blocked,'No installed test environment or physical printer.'],
    ['GAP-REAL-ADMIN','Web Application','Authentication','Confirm live admin sign-in and dashboard data with authorized test account',blocked,'No dedicated production test administrator used.'],
    ['GAP-WEB-DEPLOY-ENV','Web Application','Packaging / Deployment','Confirm live Netlify build environment and pinned source revision',blocked,'Local deployment files inspected; account-level Netlify build settings unavailable.'],
    ['GAP-JOB-LIVE','Database','Database / Jobs','Verify actual recurring job scheduling and delivery on Render',notTested,'No production job triggered.'],
    ['GAP-PERF-LOAD','Backend API','Database / Jobs','Concurrency and response-time distribution on isolated deployment',notTested,'No load scenario run; production was not load tested.']
];
for (const [id, platform, module, title, status, reason] of gaps) add(id,platform,module,title,'Manual test','Verify scenario in the stated target environment.',status,reason);
for (const [index, name] of ['Registration OTP to admin visibility','Mobile application to Web review and Desktop refresh','Assigned lease to shared bill record',
    'PayMongo settlement to shared record and Android receipt','Mobile maintenance to administrator update and tenant refresh','Web announcement to installed Android and desktop',
    'Tenant messaging and live agent reply on installed clients','Tenant password recovery across installed clients','Web and installed Desktop records synchronize after refresh'].entries()) {
    add(`CROSS-${String.fromCharCode(65+index)}`,'Cross-Platform Integration',classify(name),name,'Physical device test',
        'Complete the scenario from originating client through the receiving client and verify persisted results.',blocked,'See CROSS_PLATFORM_INTEGRATION_REPORT.md for partial evidence and missing dependencies.');
}

const expectedTables = [...new Set(['server/supabase_schema.sql', ...walkFiles('server/migrations').filter(file=>file.endsWith('.sql'))].flatMap(file =>
    [...read(file).matchAll(/CREATE TABLE(?: IF NOT EXISTS)?\s+(?:public\.)?(\w+)/gi)].map(match => match[1])))].sort();
const exampleKeys = Object.fromEntries(['server','webapp','mobileapp'].map(dir => [dir, [...read(`${dir}/.env.example`).matchAll(/^([A-Z][A-Z0-9_]*)=/gm)].map(match => match[1])]));
const packageNames = Object.fromEntries(['server','webapp','mobileapp','desktopapp'].map(dir => { const value=JSON.parse(read(`${dir}/package.json`));
    return [dir,{ ...value.dependencies,...value.devDependencies,...value.optionalDependencies }]; }));
const constraints = (db.constraints || []).reduce((rows, item) => { (rows[item.name] ||= {})[item.type] = item.count; return rows; }, {});
const indexes = Object.fromEntries((db.indexes || []).map(item=>[item.name,item.count]));
const inlineCode = value => String.fromCharCode(96) + value + String.fromCharCode(96);
const inventory = [
    '# MR99 system functionality inventory',
    '', `The inventory catalogs ${endpoints.length} static Express declarations, ${navigation.length} JSX route/screen declarations, ${controls.webapp} web control locations and ${controls.mobileapp} mobile control locations. Counts are declaration sites. Dynamic controls may render repeatedly, conditionally, or only on inactive pages. Test results track evidence separately.`,
    '', '## Platform and integration map', '',
    '- Administrator web uses React, Vite, BrowserRouter, Netlify routing, Express APIs, and optional Supabase/Google sign-in.',
    '- Tenant Android uses Expo, native-stack and tab navigation, `leasehub`, EAS preview APK configuration, Express APIs, optional Google PKCE, email OTP, and browser-based QR Ph.',
    '- Administrator Windows packages the shared web renderer in Electron, forwards API calls to Render and uses a local loopback callback for optional Google PKCE.',
    '- Express integrates PostgreSQL via Supabase, Supabase Auth/SMTP, PayMongo, private support storage, uploads, JWT and bcrypt. Active portal roles are administrator and tenant. Some legacy route declarations still name staff.',
    '- Billing supports manual and scheduled daily/monthly billing, office cash records and PayMongo checkout and settlement. Scheduler entry points include recurring billing, reconciliation, and authenticated maintenance.',
    '- Deployment files inspected include project scripts, Netlify/Vercel adapters and configuration, Expo `app.json`/`eas.json`, Electron `package.json` and NSIS. Hosted checks used the Render and Netlify URLs in desktop settings.',
    '', `Modules • ${modules.join(' · ')}`, '',
    '## Routes and screens', '', '| Platform | Declaration | Source |', '|---|---|---|',
    ...navigation.map(row=>`| ${row.platform} | ${inlineCode(row.name)} | ${inlineCode(row.loc)} |`), '',
    '## HTTP endpoints', '', '| Method | Path | Source |', '|---|---|---|',
    ...endpoints.map(row=>`| ${row.verb} | ${inlineCode(row.route)} | ${inlineCode(row.loc)} |`), '',
    '## Data model', '', `Tables declared locally • ${expectedTables.map(inlineCode).join(', ')}`, '',
    '| Configured database table | RLS | Anon SELECT grant | Authenticated SELECT grant | Primary / foreign / unique / check constraints | Indexes |',
    '|---|---:|---:|---:|---|---:|',
    ...tables.map(table=>`| ${table.name} | ${table.rls} | ${table.anon_select} | ${table.authenticated_select} | ${['p','f','u','c'].map(key=>constraints[table.name]?.[key] || 0).join(' / ')} | ${indexes[table.name] || 0} |`),
    '', '## Forms and controls', '',
    'The `CTRL-…` cases in [TEST_CASES.csv](TEST_CASES.csv) enumerate control declarations with line, label and handler categories where statically visible. Validation scenarios include required and typed fields, amount/date rules, matching passwords and six-digit tokens, ownership, duplicates, uploads, and asynchronous errors. Branch details remain in the referenced files.',
    '', '## Environment variable names', '',
    ...Object.entries(exampleKeys).map(([dir, keys])=>`- **${dir}** ${keys.map(inlineCode).join(', ')}.`),
    '- **desktopapp** `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` may be provided at build time. Build settings also use `ELECTRON_MIRROR`, `ELECTRON_BUILDER_BINARIES_MIRROR`, and `CSC_IDENTITY_AUTO_DISCOVERY`.',
    '', '## Dependency inventory', '',
    ...Object.entries(packageNames).map(([dir, deps])=>`- **${dir}** ${Object.entries(deps).map(([name, version])=>inlineCode(`${name} ${version}`)).join(', ')}.`),
    '', '## Automated coverage and evidence', '',
    ...automated.map(suite=>`- **${suite.name}** ${suite.rows.length} reported assertions. See [sanitized evidence](evidence/suite-${suite.name}.txt).`), ''
];
write('SYSTEM_INVENTORY.md', inventory.join('\n'));

const quote = value => `"${String(value ?? '').replaceAll('"','""')}"`;
const csv = (headers, rows) => `${headers.map(quote).join(',')}\r\n${rows.map(row=>row.map(quote).join(',')).join('\r\n')}\r\n`;
if (new Set(cases.map(item=>item.id)).size !== cases.length) throw Error('Duplicate case IDs');
write('TEST_CASES.csv',csv(['Test ID','Platform','Module','Scenario','Method','Expected','Traceability'], cases.map(x=>[x.id,x.platform,x.module,x.title,x.method,x.expected,x.basis])));
write('TEST_RESULTS.csv',csv(['Test ID','Platform','Module','Scenario','Method','Status','Evidence or blocker','Duration ms'], cases.map(x=>[x.id,x.platform,x.module,x.title,x.method,x.status,x.basis,x.ms])));
const collect = list => {
    const count = status => list.filter(item=>item.status===status).length;
    const pass = count('PASS'), fail = count('FAIL'), na = count('NOT APPLICABLE');
    return { total: list.length, pass, fail, blocked: count('BLOCKED'), notTested: count('NOT TESTED'), na,
        passRate: pass+fail ? `${(100*pass/(pass+fail)).toFixed(1)}%` : '—', coverage: list.length>na ? `${(100*(pass+fail)/(list.length-na)).toFixed(1)}%` : '—' };
};
const groups = Object.fromEntries(platforms.map(platform=>[platform,collect(cases.filter(item=>item.platform===platform))]));
groups.Total = collect(cases);
const table = ['| Platform | Total | Pass | Fail | Blocked | Not tested | N/A | Pass rate | Execution coverage |','|---|---:|---:|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(groups).map(([name,r])=>`| ${name} | ${r.total} | ${r.pass} | ${r.fail} | ${r.blocked} | ${r.notTested} | ${r.na} | ${r.passRate} | ${r.coverage} |`)].join('\n');
const moduleStats = Object.fromEntries([...new Set(cases.map(item=>item.module))].sort().map(name=>[name,collect(cases.filter(item=>item.module===name))]));
const moduleTable = ['| Module | Total | Pass | Fail | Blocked | Not tested | N/A | Coverage |','|---|---:|---:|---:|---:|---:|---:|---:|',
    ...Object.entries(moduleStats).map(([name,r])=>`| ${name} | ${r.total} | ${r.pass} | ${r.fail} | ${r.blocked} | ${r.notTested} | ${r.na} | ${r.coverage} |`)].join('\n');
write('SUMMARY.md',`# MR99 QA summary\n\n**NOT READY FOR DEPLOYMENT**\n\n${table}\n\nPass rate is PASS ÷ (PASS + FAIL). Execution coverage is (PASS + FAIL) ÷ (total − N/A), so blocked and untested cases remain in the denominator. Each case has one primary platform. Declaration-level tests cover a broader contract than focused assertions or scripted page loads.\n\n## Module coverage\n\n${moduleTable}\n\nSee the [full report](FULL_SYSTEM_QA_REPORT.md), [defects](BUG_REPORT.md), and [deployment decision](DEPLOYMENT_READINESS_REPORT.md).\n`);
const browserRows = browser.filter(row=>typeof row.ms === 'number' && row.status === 'PASS');
const latencies = gates.map(row => row.ms).sort((a,b)=>a-b);
const percentile = fraction => latencies[Math.max(0, Math.ceil(fraction * latencies.length) - 1)];
write('PERFORMANCE_REPORT.md',[
    '# MR99 measured performance', '',
    'These are observed timings from one run. Public HTTP observations measure time to response headers; local browser assertions include automation polling and, where applicable, screenshot capture. They are not service objectives, throughput measurements, representative user percentiles, or cold-start guarantees.', '',
    '## Public requests', '', '| Observation | HTTP | Milliseconds |', '|---|---:|---:|',
    ...publicRun.observations.map(row=>`| ${row.name} | ${row.http || '—'} | ${row.ms} |`), '',
    '## Browser, desktop and isolated API', '', '| Observation | Milliseconds |', '|---|---:|',
    ...browserRows.map(row=>`| ${row.name} | ${row.ms} |`),
    `| Unpacked desktop start to branded login | ${desktopLaunch.startupMs ?? '—'} |`,
    `| ${gates.length} sequential localhost auth-gate requests, median / P95 / max | ${percentile(0.5)} / ${percentile(0.95)} / ${latencies.at(-1)} |`, '',
    '## Read-only database', '', '| Aggregate query | Milliseconds |', '|---|---:|',
    ...Object.entries(db.checks || {}).map(([name,value])=>`| ${name} | ${value.ms} |`), '',
    'No production load test was performed. Mobile startup and interaction timing, memory usage, installed desktop resource usage, download throughput, and concurrency under sustained traffic remain unmeasured. The isolated suites exercise some retry, error, and concurrent transaction paths without a system load profile.', '',
    '[Raw timings](evidence/public-observations.json) · [Browser samples](evidence/browser.json) · [Local API samples](evidence/isolated-api-gates.json) · [Desktop startup](evidence/desktop-launch.json)', ''
].join('\n'));
console.log(JSON.stringify({ cases: groups.Total, platform: groups, endpointDeclarations: endpoints.length, navigation: navigation.length, controls }));
