const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const babel = require('@babel/core');
const root = path.resolve(__dirname, '../src');
function compile(file, mocks, setInterval = () => 1) {
    const code = babel.transformSync(fs.readFileSync(path.join(root, file), 'utf8'), {
        filename: file, configFile: false, babelrc: false,
        plugins: [require.resolve('@babel/plugin-transform-react-jsx'), require.resolve('@babel/plugin-transform-modules-commonjs')]
    }).code;
    const module = { exports: {} };
    vm.runInNewContext(code, { module, exports: module.exports, require: name => {
        if (!(name in mocks)) throw new Error('Missing mock: ' + name); return mocks[name];
    }, console, URL, AbortController, setInterval, clearInterval() {}, __DEV__: true, process });
    return module.exports;
}
const theme = compile('styles/theme.js', {}).theme;
const flush = () => new Promise(resolve => setImmediate(resolve));
async function mountBilling({ offline = false, cancel = false, onlineReady = true, paymentReturn = null, cashReceiptId, otcError = false, getPayments, getLeases = () => [], rentalId, getDocuments } = {}) {
    const state = [], effects = [], calls = [], alerts = [];
    let cursor = 0, initial = true;
    const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
        Fragment: 'Fragment', useState: value => { const index = cursor++; if (!(index in state)) state[index] = value; return [state[index], value => state[index] = typeof value === 'function' ? value(state[index]) : value]; },
        useRef: value => { const index = cursor++; if (!(index in state)) state[index] = { current: value }; return state[index]; },
        useEffect: effect => { if (initial) effects.push(effect); }
    };
    let payment = { id: 'invoice', tenant_id: 'lease', amount: 1000, late_fee: 50, due_date: '2026-10-28', status: 'unpaid' };
    if (cashReceiptId) payment = { ...payment, amount: 100, late_fee: 3, status: 'paid', payment_method: 'cash_office',
        reference_number: 'OTC-20261128-ABCDEF12', cash_received_cents: '50000', change_given_cents: '39700' };
    const api = {
        get: async route => { if (getDocuments && route.includes('/contract-document')) { calls.push({ method: 'get', route }); return { data: {success: true,data: getDocuments(route)} }; } if (offline && route === '/payments') throw new Error('offline'); return { data: { success: true, data: route === '/payments/online-status' ? {ready:onlineReady,message:onlineReady?'':'Online payments are not available yet. Please pay at the HOA office.'} : route === '/payments' ? (getPayments ? getPayments() : [payment]) : route === '/payments/invoice' ? payment : route === '/tenants' ? getLeases() : [] } }; },
        patch: async (route, body) => { calls.push({ method: 'patch', route, body }); payment = { ...payment, status: 'pending_verification' }; return { data: { success: true, data: payment } }; },
        post: async (route, body) => { calls.push({ method: 'post', route, body });
            if (route.endsWith('/otc-request')) {
                if (otcError) throw new Error('offline');
                return { data: { data: { payment_id: 'invoice', reference: 'OTC-20261128-abcdef12', status: 'awaiting_cash_payment' } } };
            }
            if (route.endsWith('/paymongo-checkout')) return { data: { success: true, data: { checkoutUrl: 'https://checkout.example.invalid', checkoutId: 'cs_owned' } } };
            if (cancel) throw { response: { data: { message: 'Payment is not confirmed.' } } };
            payment = { ...payment, status: 'paid' }; return { data: { success: true, data: payment } };
        }
    };
    const native = Object.fromEntries(['View','Text','FlatList','TouchableOpacity','Modal','ActivityIndicator','ScrollView','TextInput'].map(x => [x, x]));
    Object.assign(native, { AppState: { currentState: 'active' }, StyleSheet: { create: x => x }, Alert: { alert: (...args) => alerts.push(args) } });
    let poll;
    const Screen = compile('screens/billing/BillingScreen.js', { react: React, 'react-native': native,
        'expo-web-browser': { openAuthSessionAsync: async () => ({ type: 'dismiss' }), openBrowserAsync: async url => calls.push({ method: 'open', url }) }, '@expo/vector-icons': { Ionicons: 'Icon' },
        '../../context/AuthContext': { useAuth: () => ({ user: { id: 'owner', email: 'owner@example.invalid' } }) },
        '../../config/api': api, '../../styles/theme': { theme }, '../../../assets/mr99-logo.png': 'mr99-logo',
        './OtcReferenceModal': { __esModule: true, default: 'OtcReferenceModal', billingDate: x => x || '—', peso: x => '₱' + Number(x || 0).toFixed(2) }
    }, callback => { poll = callback; }).default;
    const navigation = { setParams() {} };
    const route = { params: { paymentReturn, cashReceiptId, rentalId } };
    const render = () => { cursor = 0; const tree = Screen({ navigation, route }); initial = false; return tree; };
    let tree = render(); effects.forEach(fn => fn()); await flush(); tree = render();
    const nodes = value => {
        if (!value || typeof value !== 'object') return [];
        if (value.type === 'Modal' && !value.props.visible) return [];
        const children = value.type === 'FlatList' ? [value.props.ListHeaderComponent, ...(value.props.data.length ? value.props.data.map(item => value.props.renderItem({ item })) : [value.props.ListEmptyComponent])] : value.children;
        return [value, ...(children || []).flatMap(nodes)];
    };
    const text = node => typeof node === 'string' || typeof node === 'number' ? String(node) : (node?.children || []).map(text).join('');
    const findButton = label => nodes(tree).find(n => n.type === 'TouchableOpacity' && text(n).includes(label));
    return {
        calls, alerts,
        reference: () => nodes(tree).find(n => n.type === 'OtcReferenceModal')?.props.initial,
        text: () => nodes(tree).filter(n => n.type === 'Text').map(text).join(' '),
        list: () => nodes(tree).find(n => n.type === 'FlatList').props,
        poll: async () => { poll(); await flush(); tree = render(); },
        action: async callback => { await callback(); await flush(); tree = render(); },
        press: async label => { const button = findButton(label); assert.ok(button, 'Button exists: ' + label); await button.props.onPress(); await flush(); tree = render(); },
        enterReference: value => { const input = nodes(tree).find(n => n.type === 'TextInput'); assert.ok(input); input.props.onChangeText(value); tree = render(); }
    };
}

function receipt(id, payment_method, status = 'paid') {
    return { id, payment_method, status, amount: 200, reference_number: `fixture-${id}` };
}

test('receipt modes use explicit paid database methods and preserve order and the tab count', async () => {
    const onlineMethods = ['paymongo_online', 'qrph', 'gcash', 'manual_gcash', 'paymaya', 'maya', 'manual_maya',
        'bpi_online', 'unionbank', 'card', 'grab_pay', 'bank_transfer'];
    const online = onlineMethods.map(method => receipt(method, method));
    const paid = [online[0], receipt('office', 'cash_office'), ...online.slice(1), receipt('cash', 'cash'),
        receipt('counter', 'cash_counter'), receipt('cod', 'cod'), receipt('unknown', 'paymongo_unrecognized'), receipt('unset', null)];
    const excluded = ['pending', 'pending_verification', 'failed', 'cancelled', 'voided', 'refunded']
        .map(status => receipt(status, 'cash_office', status));
    const app = await mountBilling({ getPayments: () => [...paid, ...excluded] });
    assert.doesNotMatch(app.text(), /Payment Mode/);
    assert.deepEqual(Array.from(app.list().data, item => item.status), ['pending_verification']);

    await app.press(`Receipts (${paid.length})`);
    assert.match(app.text(), new RegExp(`Showing ${paid.length} of ${paid.length} receipts`));
    assert.deepEqual(app.list().data.map(item => item.id), paid.map(item => item.id));
    await app.press('All Payment Modes');
    await app.press('Cash Office');
    assert.match(app.text(), new RegExp(`Showing 1 of ${paid.length} receipts`));
    assert.deepEqual(app.list().data.map(item => item.id), ['office']);

    await app.press('Cash Office');
    await app.press('Online Payment');
    assert.match(app.text(), new RegExp(`Showing ${online.length} of ${paid.length} receipts`));
    assert.deepEqual(app.list().data.map(item => item.id), onlineMethods);
    assert.match(app.text(), new RegExp(`Receipts \\(${paid.length}\\)`));
});

test('stall and payment mode filters compose across active and historical rentals', async () => {
    const rentals = [{ id: 'active', user_id: 'owner', stall_id: 'a', stall_number: 'A-1' },
        { id: 'historic', user_id: 'owner', stall_id: 'b', stall_number: 'B-2', status: 'inactive' }];
    const invoices = [
        { ...receipt('one', 'cash_office'), tenant_id: 'active', stall_id: 'a' },
        { ...receipt('two', 'paymongo_online'), tenant_id: 'historic', stall_id: 'b' },
        { ...receipt('three', 'cash_office'), tenant_id: 'historic', stall_id: 'b' },
        { ...receipt('four', null, 'unpaid'), tenant_id: 'historic', stall_id: 'b' }
    ];
    const app = await mountBilling({ getPayments: () => invoices, getLeases: () => rentals, rentalId: 'historic' });
    assert.deepEqual(Array.from(app.list().data, item => item.id), ['four']);
    await app.press('Receipts (3)');
    assert.deepEqual(Array.from(app.list().data, item => item.id), ['two', 'three']);
    await app.press('All Payment Modes');
    await app.press('Online Payment');
    await app.press('B-2');
    await app.press('All Stalls');
    await app.poll();
    assert.deepEqual(Array.from(app.list().data, item => item.id), ['two']);
    await app.press('My Lease');
    assert.match(app.text(), /B-2/);
});

test('My Lease lists independent contract versions and fetches a fresh signed URL each time', async () => {
    let link = 0;
    const app = await mountBilling({
        getLeases: () => [{ id: 'lease-a', user_id: 'owner', stall_id: 'stall-a', stall_number: 'A-01', rent_type: 'monthly' }],
        getDocuments: route => route.endsWith('/contract-documents') ?
            [{ id: 'v2', version: 2, is_current: true }, { id: 'v1', version: 1 }] :
            { url: 'https://storage.example.invalid/fixture-' + ++link + '.pdf' }
    });
    await app.press('My Lease');
    await app.press('Contract History');
    assert.match(app.text(), /Version 2/);
    await app.press('Version 1');
    await app.press('Version 1');
    await app.press('View Current Contract');
    assert.deepEqual(app.calls.filter(call => call.method === 'get').map(call => call.route), [
        '/tenants/lease-a/contract-documents', '/tenants/lease-a/contract-documents/v1',
        '/tenants/lease-a/contract-documents/v1', '/tenants/lease-a/contract-document'
    ]);
    assert.equal(new Set(app.calls.filter(call => call.method === 'open').map(call => call.url)).size, 3);
});

test('receipt filter survives pull-to-refresh, active polling and switching tabs', async () => {
    let payments = [receipt('office', 'cash_office')];
    const app = await mountBilling({ getPayments: () => payments });
    await app.press('Receipts (1)');
    await app.press('All Payment Modes');
    await app.press('Online Payment');
    assert.match(app.text(), /Showing 0 of 1 receipt/);
    assert.match(app.text(), /No Matching Receipts/);

    payments = [...payments, receipt('qr', 'paymongo_online')];
    await app.action(app.list().onRefresh);
    assert.equal(app.list().refreshing, false);
    assert.match(app.text(), /Online Payment Showing 1 of 2 receipts/);
    assert.deepEqual(app.list().data.map(item => item.id), ['qr']);

    payments = [...payments, receipt('transfer', 'bank_transfer')];
    await app.poll();
    assert.match(app.text(), /Online Payment Showing 2 of 3 receipts/);
    await app.press('My Lease');
    assert.match(app.text(), /Commercial Lease Agreement/);
    assert.doesNotMatch(app.text(), /Payment Mode/);
    await app.press('Active Bills (0)');
    assert.match(app.text(), /All Caught Up/);
    await app.press('Receipts (3)');
    assert.match(app.text(), /Online Payment Showing 2 of 3 receipts/);
});

test('view receipt opens the selected filtered invoice with its cash amount and change', async () => {
    const online = receipt('online-invoice', 'paymongo_online');
    const cash = { ...receipt('office-invoice', 'cash_office'), cash_received_cents: '50000', change_given_cents: '30000' };
    const app = await mountBilling({ getPayments: () => [online, cash] });
    await app.press('Receipts (2)');
    await app.press('All Payment Modes');
    await app.press('Cash Office');
    await app.press('View Receipt');
    assert.match(app.text(), /Invoice ID:\s+office-invoice/);
    assert.doesNotMatch(app.text(), /online-invoice/);
    assert.match(app.text(), /Cash tendered.*500\.00/);
    assert.match(app.text(), /Change given.*300\.00/);
    await app.press('Close Receipt');
    await app.press('Cash Office');
    await app.press('Online Payment');
    await app.press('View Receipt');
    assert.match(app.text(), /Invoice ID:\s+online-invoice/);
    assert.doesNotMatch(app.text(), /office-invoice|Cash tendered|Change given/);
});
test('checkout explains online and office options without asking for a reference', async () => {
    const app=await mountBilling();
    assert.match(app.text(),/1,050/);
    await app.press('Pay Rent');
    assert.match(app.text(),/Proceed to Online Payment/);
    assert.match(app.text(),/Generate Payment Reference/);
    assert.doesNotMatch(app.text(),/Receipt \/ Bank Reference No.|Submit for Verification/);
    assert.equal(app.calls.length,0);
});
test('closing unpaid checkout only asks the server to verify; no manual paid write', async () => {
    const app = await mountBilling({ cancel: true });
    await app.press('Pay Rent'); await app.press('Proceed to Online Payment');
    assert.equal(app.calls.filter(c => c.method === 'patch').length, 0);
    assert.equal(app.calls[1].body.checkout_id, 'cs_owned');
    assert.match(app.text(), /Receipts \(0\)/);
    assert.equal(app.alerts.at(-1)[0], 'Payment Not Confirmed');
});
test('server-confirmed checkout moves invoice into receipts', async () => {
    const app = await mountBilling();
    await app.press('Pay Rent'); await app.press('Proceed to Online Payment');
    assert.match(app.text(), /Receipts \(1\)/);
    assert.match(app.text(), /PAYMENT SUCCESSFUL/);
});
test('deep-link return verifies the exact invoice and opens its server-confirmed receipt', async () => {
    const app = await mountBilling({ paymentReturn: { paymentId: 'invoice' } });
    assert.ok(app.calls.some(call => call.route === '/payments/invoice/verify-paymongo'));
    assert.match(app.text(), /PAYMENT SUCCESSFUL/);
    assert.match(app.text(), /Invoice ID:/);
});
test('deep-link return stays pending and offers a safe status retry', async () => {
    const app = await mountBilling({ cancel: true, paymentReturn: { paymentId: 'invoice' } });
    assert.match(app.text(), /Payment confirmation is still pending/);
    assert.ok(app.findButton?.('Check payment status') || app.text().includes('Check payment status'));
});
test('unconfigured online payments show office instructions and cannot start checkout', async () => {
    const app=await mountBilling({onlineReady:false});
    await app.press('Pay Rent');
    assert.match(app.text(),/Online payments are not available yet/);
    await app.press('Proceed to Online Payment');
    assert.equal(app.calls.length,0);
});
test('network failure shows retry instead of a false all-caught-up state', async () => {
    const app = await mountBilling({ offline: true });
    assert.match(app.text(), /Unable to load your bills/);
    assert.doesNotMatch(app.text(), /All Caught Up/);
});

test('cash selection uses the selected invoice and displays a pending reference without creating a receipt', async () => {
    const app = await mountBilling();
    await app.press('Pay Rent');
    await app.press('Generate Payment Reference');
    assert.equal(app.calls[0].route, '/payments/invoice/otc-request');
    assert.equal(app.reference().status, 'awaiting_cash_payment');
    assert.match(app.text(), /Receipts \(0\)/);
});

test('cash request network failure leaves both payment options available', async () => {
    const app = await mountBilling({ otcError: true });
    await app.press('Pay Rent');
    await app.press('Generate Payment Reference');
    assert.equal(app.reference(), undefined);
    assert.match(app.text(), /Proceed to Online Payment/);
    assert.equal(app.alerts.at(-1)[0], 'Cash Payment');
});

test('cash notification opens the exact server-confirmed receipt without starting online verification', async () => {
    const app = await mountBilling({ cashReceiptId: 'invoice' });
    assert.match(app.text(), /PAYMENT SUCCESSFUL/);
    assert.match(app.text(), /Over-the-Counter \/ Cash/);
    assert.match(app.text(), /Cash tendered ₱500\.00/);
    assert.match(app.text(), /Change given ₱397\.00/);
    assert.match(app.text(), /Amount Paid: ₱103\.00/);
    assert.equal(app.calls.length, 0);
});

test('OTC reference copies only the reference, cancels by reference and reveals a receipt after foreground refresh', async () => {
    const reference = 'OTC-20261128-ABCDEF12';
    const pending = { reference, payment_id: 'invoice', status: 'awaiting_cash_payment', invoice_status: 'unpaid', payable_cents: 105000, qr: 'data:image/png;base64,fixture' };
    let cursor = 0, first = true, foreground, onCancel, copied, seenReceipt, unsubscribed = false;
    const state = [], effects = [], calls = [];
    const React = {
        createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
        Fragment: 'Fragment',
        useState: value => { const i = cursor++; if (!(i in state)) state[i] = value; return [state[i], next => { state[i] = next; }]; },
        useRef: value => { const i = cursor++; return state[i] ||= { current: value }; },
        useEffect: fn => { if (first) effects.push(fn); }
    };
    const native = Object.fromEntries(['ActivityIndicator', 'Image', 'Modal', 'Pressable', 'ScrollView', 'Text', 'View'].map(name => [name, name]));
    Object.assign(native, {
        StyleSheet: { create: x => x },
        Alert: { alert: (_title, _message, options) => { onCancel = options[1].onPress; } },
        AppState: { currentState: 'active', addEventListener: (_event, fn) => { foreground = fn; return { remove: () => { unsubscribed = true; } }; } }
    });
    const Modal = compile('screens/billing/OtcReferenceModal.js', {
        react: React, 'react-native': native, 'expo-clipboard': { setStringAsync: async value => { copied = value; } },
        'react-native-safe-area-context': { SafeAreaProvider: 'SafeAreaProvider', SafeAreaView: 'SafeAreaView' },
        '../../../assets/mr99-logo.png': 'mr99-logo', '../../styles/theme': { theme },
        '../../config/api': {
            post: async (url, body) => { calls.push({ url, reference: body.reference }); return { data: { data: { ...pending, status: 'cancelled' } } }; },
            get: async () => ({ data: { data: { ...pending, status: 'completed', invoice_status: 'paid' } } })
        }
    }).default;
    const render = () => { cursor = 0; return Modal({ initial: pending, onReceipt: value => { seenReceipt = value; } }); };
    const find = (node, label) => {
        if (node?.type === 'Pressable' && node.children[0]?.children.includes(label)) return node;
        for (const child of node?.children || []) {
            const hit = find(child, label);
            if (hit) return hit;
        }
    };
    let tree = render();
    assert.equal(tree.type, 'Modal');
    assert.equal(tree.props.visible, true);
    const [provider] = tree.children;
    assert.equal(provider.type, 'SafeAreaProvider');
    const [safeArea] = provider.children;
    assert.equal(safeArea.type, 'SafeAreaView');
    const [scroll] = safeArea.children;
    assert.equal(scroll.type, 'ScrollView');
    assert.equal(scroll.props.automaticallyAdjustContentInsets, false);
    assert.ok(scroll.children.some(node => node?.children?.includes('Awaiting Cash Payment')));
    assert.ok(scroll.children.some(node => node?.props?.accessibilityLabel === 'OTC payment reference QR code'));
    assert.ok(find(tree, 'Back to Billing'));
    first = false;
    const cleanup = effects[0]();
    assert.equal(find(tree, 'View Receipt'), undefined);
    await find(tree, 'Copy Reference Number').props.onPress();
    assert.equal(copied, reference);
    find(tree, 'Cancel Payment Request').props.onPress();
    await onCancel();
    assert.deepEqual(calls, [{ url: '/payments/invoice/otc-request/cancel', reference }]);
    assert.equal(find(render(), 'Cancel Payment Request'), undefined);
    state[0] = pending;
    foreground('active');
    await flush();
    await find(render(), 'View Receipt').props.onPress();
    assert.equal(seenReceipt.invoice_status, 'paid');
    cleanup();
    assert.equal(unsubscribed, true);
});

test('stored mobile sessions recover from malformed JSON and reject staff accounts', async () => {
    for (const savedUser of ['{invalid', JSON.stringify({ id: 'admin', role: 'admin' }), JSON.stringify({ id: 'owner', role: 'tenant' })]) {
        const state = [], effects = []; let cursor = 0, first = true, cleared = false;
        const React = { createContext: () => ({ Provider: 'Provider' }), createElement: (type, props) => ({ type, props }), useContext() {},
            useState: value => { const i = cursor++; if (!(i in state)) state[i] = value; return [state[i], v => state[i] = v]; },
            useEffect: fn => { if (first) effects.push(fn); } };
        const storage = { getItem: async key => key === 'user_token' ? 'token' : key === 'user_data' ? savedUser : null,
            multiRemove: async () => { cleared = true; } };
        const Provider = compile('context/AuthContext.js', { react: React, '@react-native-async-storage/async-storage': storage, '../config/api': { defaults: {} } }).AuthProvider;
        Provider({}); first = false; effects.forEach(fn => fn()); await flush(); cursor = 0;
        const value = Provider({}).props.value;
        const valid = savedUser.includes('tenant');
        assert.equal(value.isAuthenticated, valid); assert.equal(cleared, !valid); assert.equal(value.loading, false);
    }
});

test('dashboard Report Fix callback lands on the registered maintenance tab', () => {
    const state = []; let cursor = 0;
    const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
        useState: value => [value, () => {}], useEffect() {}, useCallback: fn => fn, useRef: value => ({ current: value }) };
    const native = Object.fromEntries(['View','Text','ScrollView','TouchableOpacity','RefreshControl','ActivityIndicator'].map(n => [n,n]));
    native.StyleSheet = { create: x => x };
    const Screen = compile('screens/dashboard/DashboardScreen.js', { react: React, 'react-native': native, '@react-navigation/native': { useFocusEffect() {} },
        '@expo/vector-icons': { Ionicons: 'Icon' }, '../../context/AuthContext': { useAuth: () => ({ user: { id:'tenant', name:'Tenant' } }) },
        '../../context/NotificationContext': { useNotifications: () => ({ unreadCount:0, fetchNotifications() {} }) }, '../../config/api': {}, '../../styles/theme': { theme } }).default;
    let target;
    const tree = Screen({ navigation: { navigate: name => { target = name; } } });
    const text = n => typeof n === 'string' ? n : (n?.children || []).map(text).join('');
    const nodes = n => n && typeof n === 'object' ? [n,...(n.children||[]).flatMap(nodes)] : [];
    const button = nodes(tree).find(n => n.type === 'TouchableOpacity' && text(n).includes('Report Fix'));
    assert.ok(button); button.props.onPress(); assert.equal(target, 'Fix Hub');
    const routes = fs.readFileSync(path.join(root,'navigation/BottomTabNavigator.js'),'utf8');
    assert.match(routes, /name="Fix Hub" component=\{MaintenanceScreen\}/);
});

test('every literal mobile navigation target has a registered route', () => {
    const routes = ['AppNavigator.js','BottomTabNavigator.js'].flatMap(file => [...fs.readFileSync(path.join(root,'navigation',file),'utf8').matchAll(/name="([^"]+)"/g)].map(m=>m[1]));
    const failures = [];
    function scan(dir) { for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
        const filename=path.join(dir,entry.name); if(entry.isDirectory()) scan(filename); else if(filename.endsWith('.js')) {
            for(const m of fs.readFileSync(filename,'utf8').matchAll(/(?:navigation\.)?navigate\(['"]([^'"]+)['"]/g)) if(!routes.includes(m[1])) failures.push(path.relative(root,filename)+': '+m[1]);
        }
    } }
    scan(root); assert.deepEqual(failures,[]);
});

async function mountMaintenance({ offline=false, leased=true, getTickets=()=>[], getLeases }={}) {
    const state=[],effects=[],calls=[],alerts=[];let cursor=0,initial=true;
    const React={createElement:(type,props,...children)=>({type,props:props||{},children:children.flat(Infinity)}),useCallback:fn=>fn,useState:value=>{const i=cursor++;if(!(i in state))state[i]=value;return[state[i],value=>state[i]=typeof value==='function'?value(state[i]):value];},useEffect:fn=>{if(initial)effects.push(fn);}};
    const native=Object.fromEntries(['View','Text','FlatList','TouchableOpacity','TextInput','Modal','ActivityIndicator','KeyboardAvoidingView','ScrollView'].map(x=>[x,x]));Object.assign(native,{StyleSheet:{create:x=>x},Alert:{alert:(...a)=>alerts.push(a)}});
    const api={get:async route=>{if(offline)throw Error('offline');return {data:{success:true,data:route==='/maintenance'?getTickets():route==='/tenants'&&leased?(getLeases ? getLeases() : [{id:'lease',user_id:'owner',status:'active',stall_id:'stall',stall_number:'A-101'}]):[]}};},post:async(route,body)=>{calls.push({route,body});return {data:{success:true}};}};
    let poll;
    const Screen=compile('screens/maintenance/MaintenanceScreen.js',{react:React,'react-native':native,'@react-navigation/native':{useFocusEffect:fn=>{if(initial)effects.push(fn);}},'@react-native-async-storage/async-storage':{getItem:async()=>null,setItem:async()=>{}},'@expo/vector-icons':{Ionicons:'Icon'},'../../context/AuthContext':{useAuth:()=>({user:{id:'owner'}})},'../../config/api':api,'../../styles/theme':{theme}}, callback => { poll = callback; }).default;
    const render=()=>{cursor=0;const tree=Screen({navigation:{navigate(){}},route:{}});initial=false;return tree;};let tree=render();effects.forEach(fn=>fn());await flush();tree=render();
    const nodes=n=>!n||typeof n!=='object'||(n.type==='Modal'&&!n.props.visible)?[]:[n,...(n.children||[]).flatMap(nodes)];
    const text=n=>typeof n==='string'?n:(n?.children||[]).map(text).join('');
    return {calls,alerts,text:()=>text(tree),press:async label=>{const button=nodes(tree).find(n=>n.type==='TouchableOpacity'&&text(n).includes(label));assert.ok(button,'Button '+label);await button.props.onPress();await flush();tree=render();},enter:(placeholder,value)=>{const node=nodes(tree).find(n=>n.type==='TextInput'&&n.props.placeholder.includes(placeholder));assert.ok(node);node.props.onChangeText(value);tree=render();},
        openTicket() {
            const list = nodes(tree).find(node => node.type === 'FlatList');
            list.props.renderItem({ item: list.props.data[0] }).props.onPress();
            tree = render();
        },
        async poll() {
            await poll();
            tree = render();
        },
        detailText() {
            return text(nodes(tree).find(node => node.type === 'Modal'));
        }
    };
}
test('Fix Hub submits a report for the owned leased stall',async()=>{const screen=await mountMaintenance();await screen.press('Report Issue');screen.enter('Front shutter','Broken lock');screen.enter('Describe','Door lock needs repair');await screen.press('Submit Ticket');assert.equal(screen.calls[0].route,'/maintenance');assert.equal(screen.calls[0].body.stall_id,'stall');assert.equal(screen.calls[0].body.tenant_id,'lease');assert.match(screen.alerts.at(-1)[0],/Submitted/);});
test('Fix Hub distinguishes a failed connection from an account with no lease',async()=>{const failed=await mountMaintenance({offline:true});assert.match(failed.text(),/Unable to load/);assert.ok(!failed.text().includes("You don't have any active rent"));await failed.press('Retry');const unleased=await mountMaintenance({leased:false});assert.match(unleased.text(),/You don't have any active rent/);});

test('Fix Hub refreshes an open maintenance ticket after the status changes', async () => {
    let ticket = { id: 'repair', title: 'Door repair', status: 'pending' };
    const screen = await mountMaintenance({ getTickets: () => [ticket] });
    screen.openTicket();
    assert.match(screen.detailText(), /Status: PENDING/);
    ticket = { ...ticket, status: 'completed', resolution_notes: 'Latch replaced' };
    await screen.poll();
    assert.match(screen.detailText(), /Status: COMPLETED/);
    assert.match(screen.detailText(), /Latch replaced/);
});

test('Fix Hub requires a stall choice for multiple rentals and sends the exact lease ID', async () => {
    const rentals = ['A-101', 'B-202'].map((stall_number, index) => ({
        id: 'lease-' + index, user_id: 'owner', status: 'active', stall_id: 'stall-' + index, stall_number
    }));
    const screen = await mountMaintenance({ getLeases: () => rentals });
    await screen.press('Report Issue');
    screen.enter('Front shutter', 'Broken lock');
    screen.enter('Describe', 'Door lock needs repair');
    await screen.press('Submit Ticket');
    assert.equal(screen.calls.length, 0);
    assert.equal(screen.alerts.at(-1)[0], 'Select a Stall');
    await screen.press('B-202');
    await screen.press('Submit Ticket');
    assert.equal(screen.calls[0].body.tenant_id, 'lease-1');
    assert.equal(screen.calls[0].body.stall_id, 'stall-1');
});

test('Home renders all active owned leases and swipe or pay actions preserve the selected rental', async () => {
    const state = [], focus = [], calls = [];
    let cursor = 0, initial = true;
    const React = { createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
        Fragment: 'Fragment', useCallback: fn => fn, useEffect() {},
        useState: value => { const i = cursor++; if (!(i in state)) state[i] = value; return [state[i], next => state[i] = typeof next === 'function' ? next(state[i]) : next]; },
        useRef: value => { const i = cursor++; if (!(i in state)) state[i] = { current: value }; return state[i]; } };
    const native = Object.fromEntries(['View','Text','ScrollView','TouchableOpacity','RefreshControl','ActivityIndicator'].map(name => [name,name]));
    native.StyleSheet = { create: styles => styles };
    const leases = [1, 2, 3, 4, 5].map(id => ({ id, user_id: id === 5 ? 'foreign' : 'owner', status: id === 4 ? 'inactive' : 'active',
        stall_id: 'stall-' + id, stall_number: 'S-' + id, rent_type: id === 2 ? 'daily' : 'monthly', agreed_rent: 100 * id }));
    const api = { get: async (route, config) => ({ data: { success: true, data: route === '/tenants' ? leases : route === '/payments/my-summary' ?
        { month: config.params.month, total_paid_cents: 250000, outstanding_cents: 10000, monthly_paid_cents: 50000, paid_count: 2, monthly_paid_count: 1, stalls: [] } : [] } }) };
    const Screen = compile('screens/dashboard/DashboardScreen.js', { react: React, 'react-native': native,
        '@react-navigation/native': { useFocusEffect: fn => { if (initial) focus.push(fn); } }, '@expo/vector-icons': { Ionicons: 'Icon' },
        '../../context/AuthContext': { useAuth: () => ({ user: { id: 'owner' } }) }, '../../context/NotificationContext': { useNotifications: () => ({ unreadCount: 0, fetchNotifications() {} }) },
        '../../config/api': api, '../../styles/theme': { theme } }).default;
    const render = () => { cursor = 0; const tree = Screen({ navigation: { navigate: (...args) => calls.push(args) } }); initial = false; return tree; };
    const nodes = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(nodes)] : [];
    const text = node => ['string','number'].includes(typeof node) ? String(node) : (node?.children || []).map(text).join('');
    render(); const cleanup = focus[0](); await flush(); let tree = render();
    assert.match(text(tree), /My Rented Stalls \(3\)/);
    assert.match(text(tree), /Stall: S-2/);
    assert.doesNotMatch(text(tree), /Stall: S-[45]/);
    nodes(tree).find(node => node.props.onLayout).props.onLayout({ nativeEvent: { layout: { width: 320 } } });
    tree = render();
    nodes(tree).find(node => node.props.pagingEnabled).props.onMomentumScrollEnd({ nativeEvent: { contentOffset: { x: 320 } } });
    tree = render(); assert.match(text(tree), /2 of 3/);
    const pay = nodes(tree).filter(node => node.type === 'TouchableOpacity' && text(node) === 'Pay Online');
    pay[1].props.onPress();
    assert.equal(calls.at(-1)[0], 'Billing'); assert.equal(calls.at(-1)[1].rentalId, 2);
    cleanup();
});

test('billing, recovery and lease notifications route to the exact record', () => {
    const { notificationDestination } = compile('utils/notificationDestination.js', {});
    const id = '11111111-1111-4111-8111-111111111111';
    assert.equal(notificationDestination({ type: 'rent_due', link: '/payments?payment_id=' + id }).params.billingInvoiceId, id);
    assert.equal(notificationDestination({ type: 'payment_success', link: '/payments?payment_id=' + id }).params.paymentReceiptId, id);
    assert.equal(notificationDestination({ type: 'maintenance_update', link: '/maintenance?ticket_id=' + id }).params.highlightTicketId, id);
    assert.equal(notificationDestination({ type: 'rent_due', link: '/payments?rental_id=' + id }).params.showLeases, true);
    assert.equal(notificationDestination({ type: 'rent_due', link: '/payments?rental_id=' + id + '&view=bills' }).params.showLeases, false);
});
