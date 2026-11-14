const assert = require('node:assert/strict');
const test = require('node:test');
const { loadClassic } = require('../helpers/load-classic.cjs');

// The envelope is the only shape that may cross a boundary, and odhUnwrap is the only way to
// read a reply: it returns the value or throws the classified failure. There is no raw-value
// fallback, so these cases pin both the shape and the strictness.
// NOTE: values built inside the VM realm have a different Object.prototype than this file's,
// so assert field by field for envelopes and only deep-compare realm-local results.
function envelopeRealm() {
    const warnings = [];
    const realmApi = loadClassic('src/lib/envelope.js', '({ odhOk, odhFail, odhIsEnvelope, odhUnwrap, odhError, odhLog })', {
        console: { warn: (...args) => warnings.push(args), log() {}, error() {} }
    });
    return { ...realmApi, warnings };
}

// Reads the outcome without letting a throw escape, for cases that expect one.
function outcome(run) {
    try {
        return { returned: run() };
    } catch (error) {
        return { threw: error };
    }
}

test('a success envelope carries its value under a tagged shape', () => {
    const { odhOk, odhIsEnvelope, odhUnwrap } = envelopeRealm();
    const envelope = odhOk(['synthetic note']);
    assert.equal(envelope.__odhReply, true);
    assert.equal(envelope.ok, true);
    assert.equal(odhIsEnvelope(envelope), true);
    assert.deepEqual(Array.from(odhUnwrap(envelope)), ['synthetic note']);
});

// A produced null is still a produced value: the envelope is what distinguishes it from a
// failure, and deinflect/Builtin.findTerm both legitimately return null.
test('a success envelope carries null without turning it into a failure', () => {
    const { odhOk, odhUnwrap } = envelopeRealm();
    const result = outcome(() => odhUnwrap(odhOk(null)));
    assert.equal(result.threw, undefined, 'null must not be reported as a failure');
    assert.equal(result.returned, null);
});

test('a failure envelope carries a classified reason', () => {
    const { odhFail, odhIsEnvelope, odhUnwrap } = envelopeRealm();
    const envelope = odhFail('not-ready', 'initialization is still running');
    assert.equal(odhIsEnvelope(envelope), true);
    const result = outcome(() => odhUnwrap(envelope));
    assert.ok(result.threw, 'a failure envelope must throw');
    assert.equal(result.threw.kind, 'not-ready');
    assert.equal(result.threw.message, 'initialization is still running');
});

// Worker, offscreen and sandbox are separate realms, so an Error from another realm must
// still yield a readable message; this is why instanceof is not used.
test('odhFail reads a message from an error-like object without instanceof', () => {
    const { odhFail } = envelopeRealm();
    assert.equal(odhFail('network', { message: 'synthetic transport failure' }).error.message,
        'synthetic transport failure');
    assert.equal(odhFail('network', 'plain string detail').error.message, 'plain string detail');
    assert.equal(odhFail('network', undefined).error.message, '');
});

test('an unknown kind is reported and downgraded instead of breaking the reply', () => {
    const { odhFail, warnings } = envelopeRealm();
    const envelope = odhFail('synthetic-unknown-kind', 'detail');
    assert.equal(envelope.error.kind, 'unknown');
    assert.deepEqual(warnings.map(entry => entry[0]), ['Unknown envelope error kind:']);
});

// THE critical negative case: dictionary data is untrusted, so a payload that merely looks
// like an envelope must not be accepted as one, or a good result would become an error.
test('a business payload shaped like an envelope is rejected, not read as a reply', () => {
    const { odhIsEnvelope, odhUnwrap } = envelopeRealm();
    const impostor = { ok: false, error: { kind: 'not-found', message: 'synthetic' }, status: 200 };
    assert.equal(odhIsEnvelope(impostor), false);
    assert.equal(outcome(() => odhUnwrap(impostor)).threw.kind, 'unknown');

    const alsoImpostor = { ok: true, value: 'synthetic dictionary result' };
    assert.equal(odhIsEnvelope(alsoImpostor), false);
    assert.equal(outcome(() => odhUnwrap(alsoImpostor)).threw.kind, 'unknown');
});

// Strictness is the point of the current shape: there is no peer left that replies with a raw
// value, so a raw value means one side is out of step and must be reported rather than read.
test('any reply without the tag is a protocol error', () => {
    const { odhUnwrap } = envelopeRealm();
    for (const raw of [null, undefined, [], 'synthetic text', 0, false]) {
        const result = outcome(() => odhUnwrap(raw));
        assert.ok(result.threw, `a raw ${JSON.stringify(raw)} must not be read as a value`);
        assert.equal(result.threw.kind, 'unknown');
    }
});

test('a tagged envelope with a malformed body is not a reply', () => {
    const { odhIsEnvelope, odhUnwrap } = envelopeRealm();
    const malformed = [
        { __odhReply: true, ok: 'yes' },
        { __odhReply: true, ok: false },
        { __odhReply: true, ok: false, error: {} },
        { __odhReply: true, ok: false, error: { kind: 7 } }
    ];
    for (const candidate of malformed) {
        assert.equal(odhIsEnvelope(candidate), false);
        assert.ok(outcome(() => odhUnwrap(candidate)).threw, 'a malformed envelope must not be read');
    }
});

// One phrasing for every reported failure: the action, its message, and the classification in
// parentheses. This case pins the shape so logs stay greppable across contexts.
test('odhLog reports the action, the message, and the kind in parentheses', () => {
    const { odhLog, odhFail, odhError } = envelopeRealm();
    assert.equal(odhLog('getTranslation', 'No reply for "getTranslation" within 3000ms', 'timeout'),
        'getTranslation No reply for "getTranslation" within 3000ms (timeout)');
    // An error object contributes its message, and a missing message falls back to the kind.
    assert.equal(odhLog('Fetch', odhError('network', 'synthetic transport failure'), 'network'),
        'Fetch synthetic transport failure (network)');
    assert.equal(odhLog('Fetch', odhFail('not-ready', undefined), 'not-ready'), 'Fetch not-ready (not-ready)');
    assert.equal(odhLog('Fetch', '', ''), 'Fetch failed');
});

// Every accepted kind must survive as its own spelling. A test that only asserts "it did not
// degrade to unknown" passes even if two kinds collapse into the same value, and the kind is
// what a caller and a log reader branch on.
test('each accepted kind keeps its own value', () => {
    const { odhFail, odhError } = envelopeRealm();
    for (const kind of ['not-found', 'not-ready', 'missing-data', 'network', 'handler-error', 'timeout', 'unknown']) {
        assert.equal(odhFail(kind, 'detail').error.kind, kind, `envelope kind ${kind}`);
        assert.equal(odhError(kind, 'detail').kind, kind, `error kind ${kind}`);
    }
});

// The kinds are distinct values, not aliases: a caller may switch on them.
test('the accepted kinds are distinct', () => {
    const { odhFail } = envelopeRealm();
    const kinds = ['not-found', 'not-ready', 'missing-data', 'network', 'handler-error', 'timeout', 'unknown'];
    const seen = kinds.map(kind => odhFail(kind, 'detail').error.kind);
    assert.equal(new Set(seen).size, kinds.length, 'no two kinds may share a value');
});

// Only a string message is read from a foreign value; anything else becomes the empty string
// rather than "[object Object]". odhError then falls back to the kind for its own message.
test('a non-string message does not leak through as text', () => {
    const { odhError } = envelopeRealm();
    assert.equal(odhError('network', { message: 42 }).message, 'network', 'falls back to the kind');
    assert.equal(odhError('network', { message: null }).message, 'network');
    assert.equal(odhError('network', { message: 'kept' }).message, 'kept');
    assert.equal(odhError('network', { message: 42 }).message.includes('[object'), false,
        'an object must never be stringified into the message');
});

// The transport check answers "is this an envelope at all", so a non-object must never satisfy
// it: a string or number carrying the tag property is not a reply.
test('a primitive carrying the tag is still not an envelope', () => {
    const { odhIsEnvelope } = envelopeRealm();
    assert.equal(odhIsEnvelope('__odhReply'), false);
    assert.equal(odhIsEnvelope(42), false);
    assert.equal(odhIsEnvelope(true), false);
    assert.equal(odhIsEnvelope(null), false);
    assert.equal(odhIsEnvelope(undefined), false);
});

// ok must be the boolean false, not merely falsy: a reply with ok: 0 or ok: '' is malformed,
// and reading it as a failure would hide an envelope that one side produced wrong.
test('a failure envelope requires ok to be exactly false', () => {
    const { odhIsEnvelope } = envelopeRealm();
    assert.equal(odhIsEnvelope({ __odhReply: true, ok: false, error: { kind: 'network' } }), true);
    for (const notFalse of [0, '', null, undefined, 'false']) {
        assert.equal(odhIsEnvelope({ __odhReply: true, ok: notFalse, error: { kind: 'network' } }), false,
            `ok ${JSON.stringify(notFalse)} must not read as a failure`);
    }
    assert.equal(odhIsEnvelope({ __odhReply: true, ok: true }), true, 'a success needs no error object');
});

// A kind outside the list is downgraded, and the downgrade is to the word 'unknown' — a caller
// switching on kinds must not receive an empty string, which no branch handles.
test('the unknown fallback is spelled, not empty', () => {
    const { odhFail, odhError } = envelopeRealm();
    assert.equal(odhFail('synthetic-unknown-kind', 'detail').error.kind, 'unknown');
    assert.equal(odhError('synthetic-unknown-kind', 'detail').kind, 'unknown');
});

// The protocol error names what arrived, because that is the only clue when two sides are out
// of step. An empty message would leave the reader with a bare kind.
test('a non-envelope reply reports the value type it received', () => {
    const { odhUnwrap } = envelopeRealm();
    for (const [value, expectedType] of [['text', 'string'], [42, 'number'], [true, 'boolean']]) {
        const result = outcome(() => odhUnwrap(value));
        assert.ok(result.threw, String(value));
        assert.equal(result.threw.kind, 'unknown');
        assert.equal(result.threw.message, `Reply is not an envelope: ${expectedType}`);
    }
});
