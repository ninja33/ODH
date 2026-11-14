const assert = require('node:assert/strict');
const test = require('node:test');
const { loadClassic } = require('../helpers/load-classic.cjs');

// Every reply that crosses an internal boundary must carry the envelope tag, success and
// failure alike. These cases exist because the opposite mistake has already happened once:
// a producer wrapped a success value and a consumer read it as data, which surfaced only in
// Chrome. Asserting the producer side keeps that class of error in Node.

// --- worker handlers ---------------------------------------------------------

function workerFixture() {
    const chrome = {
        runtime: {
            id: 'synthetic-extension-id',
            getURL: path => `chrome-extension://synthetic-extension-id/${path}`,
            onMessage: { addListener() {} },
            onInstalled: { addListener() {} },
            onStartup: { addListener() {} },
            sendMessage: async () => null
        },
        storage: { local: { get(keys, callback) { callback({}); }, set(items, callback) { callback(); } } },
        tabs: { onCreated: { addListener() {} }, onUpdated: { addListener() {} }, query(filter, callback) { callback([]); } },
        commands: { onCommand: { addListener() {} } },
        action: { setBadgeText() {} },
        i18n: { getUILanguage: () => 'en-US' }
    };
    const Worker = loadClassic('src/bg/js/serviceworker.js', 'ODHServiceworker', {
        chrome,
        loadOptions: async () => ({}),
        saveOptions: async () => {},
        console: { error() {}, log() {}, warn() {} },
        Ankiconnect: class {},
        Builtin: class { loadData() {} },
        Deinflector: class { loadData() {} deinflect() { return ['synthetic'] } },
        importScripts() {},
        setupOffscreenDocument: async () => {},
        setInterval() {}
    }, null, ['src/lib/envelope.js', 'src/lib/message.js']);
    return new Worker();
}

const okEnvelope = envelope => {
    assert.equal(envelope && envelope.__odhReply, true, 'a reply must carry the envelope tag');
    assert.equal(envelope.ok, true, 'a successful reply must be marked ok');
    return envelope.value;
};

test('worker handlers answer with a success envelope, including a null value', async () => {
    const worker = workerFixture();

    // A handler whose value is legitimately null must still be enveloped; the envelope is
    // what tells the consumer "this ran and produced null".
    let captured = null;
    await worker.offscreen_Deinflect({ word: 'synthetic', callback: value => { captured = value; } });
    assert.deepEqual(okEnvelope(captured), ['synthetic']);

    captured = null;
    worker.builtin = { dicts: { collins: {} }, findTerm: () => null };
    await worker.offscreen_getBuiltin({ dict: 'collins', word: 'synthetic', callback: value => { captured = value; } });
    assert.equal(okEnvelope(captured), null, 'a null result must survive the envelope');

    captured = null;
    worker.offscreen_getLocale({ callback: value => { captured = value; } });
    assert.equal(okEnvelope(captured), 'en-US');

    captured = null;
    worker.target = { getVersion: async () => null };
    await worker.options_getVersion({ callback: value => { captured = value; } });
    assert.equal(okEnvelope(captured), null);
});

// The dictionary name is chosen by a dictionary script, so an inherited member name must not
// be accepted as a loaded dictionary. A plain read would answer 'toString' with a function and
// the handler would report a lookup result instead of "the dictionary never loaded".
test('an inherited member name is not accepted as a loaded builtin dictionary', async () => {
    const worker = workerFixture();
    worker.builtin = { dicts: { collins: {} }, findTerm: () => 'synthetic' };

    const replies = [];
    await worker.offscreen_getBuiltin({ dict: 'toString', word: 'wug', callback: value => replies.push(value) });
    assert.equal(replies.length, 1);
    assert.equal(replies[0].ok, false, 'the guard must reject, not fall through to findTerm');
    assert.equal(replies[0].error.kind, 'missing-data');

    const real = [];
    await worker.offscreen_getBuiltin({ dict: 'collins', word: 'wug', callback: value => real.push(value) });
    assert.equal(real.length, 1);
    assert.equal(real[0].ok, true, 'a real dictionary name must still pass');
});

// initBackend's reply is ignored by the sandbox, but the relay that carries it still reads
// it, so it is enveloped like every other reply (carrying null as its value).
test('initBackend replies with an envelope carrying null', async () => {
    const worker = workerFixture();
    let captured = 'unset';
    await worker.initBackend({ callback: value => { captured = value; } });
    assert.equal(captured.__odhReply, true);
    assert.equal(captured.ok, true);
    assert.equal(captured.value, null);
});

// --- sandbox reply helper ----------------------------------------------------

// The sandbox produces the reply for a dictionary call, so its success must be enveloped
// even though the value handed to a dictionary (after the relay unwraps it) stays bare.
test('the sandbox replies with a success envelope', () => {
    const posted = [];
    const sandboxApi = loadClassic('src/bg/sandbox/sandbox.js', 'Sandbox', {
        window: { addEventListener() {}, parent: { postMessage: message => posted.push(message) } },
        // sandbox.js registers its one-shot init trigger on DOMContentLoaded.
        document: { addEventListener() {} },
        console: { error() {}, log() {}, warn() {} },
        api: { fetch: async () => null }
    }, null, ['src/lib/envelope.js', 'src/lib/message.js']);
    const sandbox = new sandboxApi();
    sandbox.dicts.set('synthetic', { setOptions() {} });

    // onBackgroundMessage destructures the frame and hands backend_* only its params.
    sandbox.backend_setScriptsOptions({ options: { dictSelected: 'synthetic' }, callbackId: 'synthetic-1' });
    assert.equal(posted.length, 1);
    assert.deepEqual(okEnvelope(posted[0].params.data), 'synthetic');
});

// dictSelected is a class name taken from the script, and the registry is looked up to decide
// "is this dictionary loaded". With a plain object, an inherited member such as 'toString'
// answers that question positively and the guard passes without any script being loaded.
function sandboxForRegistry() {
    const posted = [];
    const SandboxAPI = loadClassic('src/bg/sandbox/sandbox.js', 'Sandbox', {
        window: { addEventListener() {}, parent: { postMessage: message => posted.push(message) } },
        document: { addEventListener() {} },
        console: { error() {}, log() {}, warn() {} },
        api: { fetch: async () => null }
    }, null, ['src/lib/envelope.js', 'src/lib/message.js']);
    return { sandbox: new SandboxAPI(), posted };
}

test('an inherited member name is not mistaken for a loaded dictionary', () => {
    const { sandbox, posted } = sandboxForRegistry();

    sandbox.backend_setScriptsOptions({ options: { dictSelected: 'toString' }, callbackId: 'synthetic-2' });

    assert.equal(posted.length, 1);
    const reply = posted[0].params.data;
    assert.equal(reply.ok, false, 'a prototype member must not pass the loaded-dictionary guard');
    assert.equal(reply.error.kind, 'not-ready');
});

test('a __proto__ dictionary name is registered as an ordinary key', async () => {
    const { sandbox, posted } = sandboxForRegistry();
    sandbox.dicts.set('__proto__', { setOptions() {}, findTerm: async () => ['synthetic'] });

    sandbox.backend_setScriptsOptions({ options: { dictSelected: '__proto__' }, callbackId: 'synthetic-3' });
    assert.equal(posted.length, 1);
    assert.deepEqual(okEnvelope(posted[0].params.data), '__proto__');

    // And the entry is reachable for lookups, which the prototype key would not be.
    // backend_findTerm awaits the dictionary, so its reply lands a turn later.
    await sandbox.backend_findTerm({ expression: 'synthetic', callbackId: 'synthetic-4' });
    assert.equal(posted.length, 2);
    assert.deepEqual(okEnvelope(posted[1].params.data), ['synthetic']);
});
