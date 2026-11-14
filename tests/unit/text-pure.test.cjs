const assert = require('node:assert/strict');
const test = require('node:test');
const vm = require('node:vm');
const { JSDOM } = require('jsdom');
const { loadClassic } = require('../helpers/load-classic.cjs');

// text.js is the content script's text extraction core. This file covers its pure string
// helpers. The functions that walk the DOM around a selection (getSelectionOffset, getWebNode,
// getPDFNode, getSentence) are deliberately absent: the pdf.js text layer puts every line in
// its own span and splits a hyphenated word across two of them, and the current join does not
// reassemble those. Asserting today's output would freeze that, so they wait for the rewrite.
//
// Every case builds its own realm. text.js adds String.prototype.searchAll, and running it in
// this file's realm would leak that method into every other test file.

const EXPORTS = '({ replaceHtmlTag, escapeHtmlTag, escapeRegExp, isEmpty, cutSentence })';

function realm() {
    const dom = new JSDOM('<!doctype html><html><body></body></html>', {
        url: 'https://example.test/page', runScripts: 'outside-only'
    });
    const context = dom.getInternalVMContext();
    loadClassic('src/fg/js/text.js', EXPORTS, {}, context);
    return { context, helpers: vm.runInContext(EXPORTS, context) };
}

test('replaceHtmlTag maps the three characters that would break the inserted markup', () => {
    const { helpers } = realm();
    for (const [input, expected] of Object.entries({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })) {
        assert.equal(helpers.replaceHtmlTag(input), expected, input);
    }
});

test('replaceHtmlTag passes anything else through unchanged', () => {
    const { helpers } = realm();
    for (const input of ['a', '', '&amp;', 'word']) {
        assert.equal(helpers.replaceHtmlTag(input), input, input);
    }
});

test('escapeHtmlTag escapes every occurrence, not only the first', () => {
    const { helpers } = realm();
    assert.equal(helpers.escapeHtmlTag('a<b>&c'), 'a&lt;b&gt;&amp;c');
    assert.equal(helpers.escapeHtmlTag('<>&<>'), '&lt;&gt;&amp;&lt;&gt;');
    assert.equal(helpers.escapeHtmlTag('&&&'), '&amp;&amp;&amp;');
});

test('escapeHtmlTag leaves text without those characters alone', () => {
    const { helpers } = realm();
    for (const input of ['no special', '', '多行\n文本', 'quote\'"dash-']) {
        assert.equal(helpers.escapeHtmlTag(input), input, JSON.stringify(input));
    }
});

// An existing entity is escaped again, so this helper must stay the only escape applied to a
// sentence. getSentence escapes once and the value goes straight into the popup markup.
test('escapeHtmlTag is not idempotent for existing entities', () => {
    const { helpers } = realm();
    assert.equal(helpers.escapeHtmlTag('&amp;'), '&amp;amp;');
});

test('escapeRegExp defuses every regex metacharacter', () => {
    const { helpers } = realm();
    const metacharacters = ['.', '*', '+', '?', '^', '$', '{', '}', '(', ')', '|', '[', ']', '\\'];
    for (const character of metacharacters) {
        const text = `a${character}b`;
        const escaped = helpers.escapeRegExp(text);
        assert.equal(new RegExp(`^${escaped}$`).test(text), true, `escaped form must match ${character} literally`);
        assert.notEqual(escaped, text, `${character} must be escaped`);
    }
});

test('escapeRegExp leaves ordinary text unchanged', () => {
    const { helpers } = realm();
    assert.equal(helpers.escapeRegExp('plain text'), 'plain text');
    assert.equal(helpers.escapeRegExp(''), '');
});

test('isEmpty treats every falsy word as empty', () => {
    const { helpers } = realm();
    for (const empty of ['', null, undefined, false, 0]) {
        assert.equal(helpers.isEmpty(empty), true, String(empty));
    }
});

// Whitespace is not empty here: the callers trim before asking, so trimming again would hide
// a caller that forgot.
test('isEmpty keeps whitespace and real words', () => {
    const { helpers } = realm();
    for (const present of ['x', ' ', '\n', 'word']) {
        assert.equal(helpers.isEmpty(present), false, JSON.stringify(present));
    }
});

test('searchAll finds literal text that contains regex metacharacters', () => {
    const { context } = realm();
    assert.deepEqual(Array.from(vm.runInContext('"a.b.a.b".searchAll("a.b")', context)), [0, 4]);
    assert.deepEqual(Array.from(vm.runInContext('"a[b".searchAll("a[b")', context)), [0]);
    assert.deepEqual(Array.from(vm.runInContext('"test.test".searchAll(".")', context)), [4]);
});

test('searchAll is case-insensitive and reports every non-overlapping hit', () => {
    const { context } = realm();
    assert.deepEqual(Array.from(vm.runInContext('"AAA".searchAll("a")', context)), [0, 1, 2]);
    assert.deepEqual(Array.from(vm.runInContext('"abcABC".searchAll("ABC")', context)), [0, 3]);
    // Non-overlapping: "aa" occurs once at 0 in "aaa", not at 0 and 1.
    assert.deepEqual(Array.from(vm.runInContext('"aaa".searchAll("aa")', context)), [0]);
});

test('searchAll returns nothing for a missing term or an empty search', () => {
    const { context } = realm();
    assert.deepEqual(Array.from(vm.runInContext('"abc".searchAll("xyz")', context)), []);
    // An empty search must not loop forever; the exec guard yields no indices.
    assert.deepEqual(Array.from(vm.runInContext('"abc".searchAll("")', context)), []);
});
