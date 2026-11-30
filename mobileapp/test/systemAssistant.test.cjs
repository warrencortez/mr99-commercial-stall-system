const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { runInNewContext } = require('node:vm');
const babel = require('@babel/core');

test('tenant chat polls, verifies its own history, retains failed drafts, and reuses the message ID', async () => {
    const slots = [];
    const pendingEffects = [];
    let cursor = 0;
    const react = {
        Fragment: 'Fragment',
        createElement: (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) }),
        useState: value => {
            const index = cursor++;
            if (!(index in slots)) slots[index] = value;
            return [slots[index], next => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
        },
        useRef: value => slots[cursor++] ??= { current: value },
        useEffect: (fn, deps) => {
            const index = cursor++;
            const previous = slots[index];
            if (!previous || deps.some((value, i) => value !== previous.deps[i])) {
                pendingEffects.push(() => {
                    previous?.cleanup?.();
                    slots[index] = { deps, cleanup: fn() };
                });
            }
        }
    };
    let poll;
    const native = Object.fromEntries(['View', 'Text', 'TouchableOpacity', 'TextInput', 'Modal', 'ScrollView', 'KeyboardAvoidingView', 'ActivityIndicator'].map(name => [name, name]));
    native.AppState = { currentState: 'active', addEventListener: () => ({ remove() {} }) };
    native.Platform = { OS: 'android' };
    native.StyleSheet = { create: value => value };
    const calls = [];
    const reads = [];
    let serverThread = { tenant_id: 'own-tenant', status: 'bot', version: 0, messages: [] };
    let readMode = 'off';
    let sendMode = 'outage';
    const unavailable = 'Your question was saved, but the assistant could not check the records.';
    const response = thread => ({ data: { success: true, data: thread } });
    const api = {
        get: async path => {
            reads.push(path);
            if (readMode === 'off') throw { code: 'ERR_NETWORK', request: true };
            if (readMode === 'wrong') return response({ ...serverThread, tenant_id: 'foreign', messages: [{ text: 'Foreign history' }] });
            return response(serverThread);
        },
        post: async (_path, body) => {
            calls.push(body.client_id);
            if (sendMode === 'cancel') throw { code: 'ERR_CANCELED' };
            const question = { id: 'server-question', sender_role: 'tenant', text: body.message, client_id: body.client_id };
            serverThread = { ...serverThread, version: 1, messages: [question] };
            if (sendMode === 'outage') throw { response: { data: { message: unavailable } } };
            serverThread = { ...serverThread, version: 2, messages: [question, { id: 'reply', reply_to: question.id, sender_role: 'assistant', text: 'Available stall A-101' }] };
            return response(serverThread);
        }
    };
    const dependencies = {
        react, 'react-native': native, 'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
        '@expo/vector-icons': { Ionicons: 'Icon' }, '../../config/api': api,
        '../../context/AuthContext': { useAuth: () => ({ isAuthenticated: true, user: { id: 'own-tenant', role: 'tenant' } }) }
    };
    const source = readFileSync(join(__dirname, '../src/components/common/SystemAssistant.js'), 'utf8');
    const { code } = babel.transformSync(source, { babelrc: false, configFile: false,
        plugins: ['@babel/plugin-transform-react-jsx', '@babel/plugin-transform-modules-commonjs'] });
    const module = { exports: {} };
    runInNewContext(code, {
        module, exports: module.exports, require: name => dependencies[name], AbortController,
        setInterval: fn => { poll = fn; return 1; }, clearInterval() {}, setTimeout: fn => { fn(); return 1; }, clearTimeout() {}
    });
    const wait = () => new Promise(resolve => setImmediate(resolve));
    const render = () => {
        cursor = 0;
        const head = module.exports.default();
        const tree = head.type(head.props);
        pendingEffects.splice(0).forEach(fn => fn());
        return tree;
    };
    const nodes = node => node && typeof node === 'object' ? [node, ...(node.children || []).flatMap(nodes)] : [];
    const find = label => nodes(render()).find(node => node.props.accessibilityLabel === label);
    const text = () => nodes(render()).filter(node => node.type === 'Text').flatMap(node => node.children).join(' ');
    render();
    await wait();
    find('Open stall leasing chat').props.onPress();
    render();
    await wait();
    assert.match(text(), /Could not connect to chat/);
    assert.doesNotMatch(text(), /Loading your conversation/);
    readMode = 'wrong';
    await poll();
    assert.doesNotMatch(text(), /Foreign history/);
    readMode = 'on';
    await poll();
    assert.ok(reads.includes('/support/thread?read=true'));
    assert.doesNotMatch(text(), /Could not/);

    find('Chat message').props.onChangeText('Available stalls');
    const send = find('Send message').props.onPress;
    await Promise.all([send(), send()]);
    assert.equal(calls.length, 1);
    assert.match(text(), /question was saved/);
    assert.equal(find('Chat message').props.value, 'Available stalls');
    assert.equal(find('Send message').props.disabled, false);
    await poll();

    sendMode = 'cancel';
    await find('Send message').props.onPress();
    assert.doesNotMatch(text(), /question was saved|No confirmation|timed out/);
    assert.equal(find('Chat message').props.value, 'Available stalls');
    sendMode = 'ok';
    await find('Send message').props.onPress();
    assert.ok(calls.every(id => id === calls[0]));
    assert.match(text(), /Available stall A-101/);
    assert.equal(find('Chat message').props.value, '');
    assert.equal(find('Chat message').props.editable, true);

    serverThread = { ...serverThread, status: 'live', assigned_name: 'Fixture Admin', version: 3,
        messages: [...serverThread.messages, { id: 'admin-reply', sender_role: 'admin', sender_name: 'Fixture Admin', text: 'Live reply' }] };
    native.AppState.currentState = 'background';
    const previous = reads.length;
    await poll();
    assert.equal(reads.length, previous);
    native.AppState.currentState = 'active';
    await poll();
    assert.match(text(), /Live reply/);
});
