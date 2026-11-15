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

// cutSentence is the part of the extraction path that needs no DOM: it takes the sentence text
// and the selection offset and decides which sentences to keep and which occurrence to embolden.
// The offset and sentenceNum interplay is where the behaviour is least obvious.

const SENTENCE = 'First one. The cat sat here. Third one.';

test('cutSentence with sentenceNum 0 keeps the whole text and bolds the word', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('cat', 4, SENTENCE, 0),
        'First one. The <b>cat</b> sat here. Third one.');
});

test('cutSentence with sentenceNum 1 keeps only the sentence holding the word', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('cat', 4, SENTENCE, 1), 'The <b>cat</b> sat here. ');
});

test('cutSentence widens the window with sentenceNum', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('cat', 4, SENTENCE, 3),
        'First one. The <b>cat</b> sat here. Third one.');
});

test('cutSentence still bolds the word when the offset does not point at it', () => {
    const { helpers } = realm();
    // The offset is a hint, not a filter: a wrong offset falls back to the first sentence
    // containing the word rather than returning nothing.
    assert.equal(helpers.cutSentence('cat', 0, SENTENCE, 1), 'The <b>cat</b> sat here. ');
});

test('cutSentence returns the opening sentence when the word is absent', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('absent', 0, SENTENCE, 1), 'First one. ');
});

test('cutSentence leaves an empty text empty and an empty word unbolded', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('x', 0, '', 1), '');
    assert.equal(helpers.cutSentence('', 0, 'abc def.', 1), 'abc def.');
});

// An even window is where the start offset is rounded: left = Math.ceil((sentenceNum-1)/2).
// For sentenceNum 2 that is 1, so the word's sentence plus the one before it — floor would
// give 0 and drop the preceding sentence. Widths 0, 1 and 3 cannot tell those apart, because
// ceil and floor agree on them.
test('cutSentence rounds an even window so the preceding sentence is included', () => {
    const { helpers } = realm();
    const text = 'One. Two. The cat here. Four. Five.';
    // sentenceNum 2 puts the word's sentence second, taking exactly one before it.
    assert.equal(helpers.cutSentence('cat', 0, text, 2), 'Two. The <b>cat</b> here. ');
});

test('cutSentence takes two of the preceding sentences for a window of four', () => {
    const { helpers } = realm();
    const text = 'One. Two. The cat here. Four. Five.';
    assert.equal(helpers.cutSentence('cat', 0, text, 4), 'One. Two. The <b>cat</b> here. Four. ');
});

// The window start is clamped when the word sits near the beginning: with sentenceNum 3 the
// naive start would be negative, and the branch resets it to 0 while keeping the window width.
test('cutSentence clamps the window when the word is in the first sentence', () => {
    const { helpers } = realm();
    const text = 'The cat is here. Two. Three. Four. Five.';
    assert.equal(helpers.cutSentence('cat', 0, text, 3), 'The <b>cat</b> is here. Two. Three. ');
});

// A sentence boundary after an abbreviation is not a boundary. reduceRight merges those, so a
// window that would otherwise start inside "U.S." keeps the whole waypoint together.
test('cutSentence does not split a sentence after an abbreviation', () => {
    const { helpers } = realm();
    const text = 'He lives in the U.S. The cat here. Four.';
    assert.equal(helpers.cutSentence('cat', 0, text, 2), 'He lives in the U.S. The <b>cat</b> here. ');
});

// When the window is wider than the text, the right edge clamps to the last sentence and the
// inner check finds no room to the left, so the start resets to the beginning. This is the one
// remaining branch: three sentences, a window of four, word in the last one.
test('cutSentence takes the whole text when the window is wider than it', () => {
    const { helpers } = realm();
    const text = 'One. Two. The cat here.';
    assert.equal(helpers.cutSentence('cat', 0, text, 4), 'One. Two. The <b>cat</b> here.');
});

// The offset path that actually runs in the browser: getSentence hands over the selection's
// real character offset, so the exact-match condition is true and the fallback is not used.
// Every other case here passes an offset that does not land on the word, which only exercises
// the fallback — so this one pins the branch production takes.
test('cutSentence matches the word at its real offset', () => {
    const { helpers } = realm();
    // "First one. The cat sat here. Third one." — "cat" starts at 15.
    assert.equal(SENTENCE.indexOf('cat'), 15);
    assert.equal(helpers.cutSentence('cat', 15, SENTENCE, 1), 'The <b>cat</b> sat here. ');
});

// The branch production actually takes: getSentence passes the selection's real offset, so the
// exact-match condition is true. Two sentences holding the same word are needed to tell it from
// the fallback — with one occurrence both paths return the same sentence.
test('cutSentence picks the sentence that holds the word at the given offset', () => {
    const { helpers } = realm();
    const text = 'The cat ran. A dog slept. Another cat here.';
    assert.equal(text.indexOf('cat'), 4);
    assert.equal(text.lastIndexOf('cat'), 34);
    // Each offset selects its own occurrence rather than the first sentence containing the word.
    assert.equal(helpers.cutSentence('cat', 4, text, 1), 'The <b>cat</b> ran. ');
    assert.equal(helpers.cutSentence('cat', 34, text, 1), 'Another <b>cat</b> here.');
});

// An offset that lands nowhere still falls back to the first sentence holding the word.
test('cutSentence falls back to the first occurrence for an unmatched offset', () => {
    const { helpers } = realm();
    const text = 'The cat ran. A dog slept. Another cat here.';
    assert.equal(helpers.cutSentence('cat', 99, text, 1), 'The <b>cat</b> ran. ');
});

// The other half of the right-edge clamp: the window reaches past the last sentence, and there
// is enough text to the left that the start is the fixed width back from the clamped end rather
// than the beginning. Five sentences, a window of three, word in the last one.
test('cutSentence keeps the window width when clipping at the end', () => {
    const { helpers } = realm();
    const text = 'One. Two. Three. Four. The cat here.';
    assert.equal(helpers.cutSentence('cat', 0, text, 3), 'Three. Four. The <b>cat</b> here.');
});

test('cutSentence treats only the U.S. and U.K. final periods as sentence boundaries', () => {
    const { helpers } = realm();
    const usText = 'The U.S. works. Next.';
    assert.equal(helpers.cutSentence('works', usText.indexOf('works'), usText, 1), '<b>works</b>. ');
    assert.equal(helpers.cutSentence('Next', usText.indexOf('Next'), usText, 1), '<b>Next</b>.');
    const ukText = 'The U.K. works. Next.';
    assert.equal(helpers.cutSentence('works', ukText.indexOf('works'), ukText, 1), '<b>works</b>. ');
});

test('cutSentence keeps approved e.g. and i.e. abbreviations together', () => {
    const { helpers } = realm();
    const egText = 'Use e.g. cats. Next.';
    assert.equal(helpers.cutSentence('cats', egText.indexOf('cats'), egText, 1), 'Use e.g. <b>cats</b>. ');
    const ieText = 'That is, i.e. cats. Next.';
    assert.equal(helpers.cutSentence('cats', ieText.indexOf('cats'), ieText, 1), 'That is, i.e. <b>cats</b>. ');
});

test('cutSentence keeps Dr., Mr., and Mrs. attached to the name that follows', () => {
    const { helpers } = realm();
    for (const title of ['Dr.', 'Mr.', 'Mrs.']) {
        const text = `${title} Smith arrived. Next.`;
        assert.equal(helpers.cutSentence('Smith', text.indexOf('Smith'), text, 1), `${title} <b>Smith</b> arrived. `);
    }
});

test('cutSentence splits an unlisted single-letter abbreviation', () => {
    const { helpers } = realm();
    const text = 'The answer is A. Next.';
    assert.equal(helpers.cutSentence('Next', text.indexOf('Next'), text, 1), '<b>Next</b>.');
});

test('cutSentence does not split on colons or semicolons', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('ok', 0, 'Yes: ok. Next.', 1), 'Yes: <b>ok</b>. ');
    assert.equal(helpers.cutSentence('ok', 0, 'Yes; ok. Next.', 1), 'Yes; <b>ok</b>. ');
});

test('cutSentence bolds only the offset-selected occurrence for zero and positive windows', () => {
    const { helpers } = realm();
    const text = 'cat one. cat two. cat three.';
    const expected = 'cat one. <b>cat</b> two. cat three.';
    assert.equal(helpers.cutSentence('cat', 9, text, 0), expected);
    assert.equal(helpers.cutSentence('cat', 9, text, 3), expected);
});

test('cutSentence uses the first containing sentence on invalid offsets', () => {
    const { helpers } = realm();
    const text = 'One. The cat ran. Two. Another cat here. Four.';
    assert.equal(helpers.cutSentence('cat', 7, text, 3), 'One. The <b>cat</b> ran. Two. ');
    assert.equal(helpers.cutSentence('cat', 99, text, 3), 'One. The <b>cat</b> ran. Two. ');
});

test('cutSentence keeps the opening window unbolded when the word is absent', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('missing', 0, 'One. Two. Three.', 2), 'One. Two. ');
});

test('cutSentence does not split on full-width colon or semicolon', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('ok', 0, 'Yes： ok. Next.', 1), 'Yes： <b>ok</b>. ');
    assert.equal(helpers.cutSentence('ok', 0, 'Yes； ok. Next.', 1), 'Yes； <b>ok</b>. ');
});

test('cutSentence bolds the repeated occurrence selected by its exact offset', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('Cat', 5, 'Cat. Cat. Dog.', 1), '<b>Cat</b>. ');
});

test('cutSentence keeps a closing parenthesis with the prior punctuation boundary', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('Next', 7, 'Done.) Next.', 1), 'Done.) <b>Next</b>.');
});

test('cutSentence preserves extra boundary whitespace as the next sentence prefix', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('Next', 7, 'Done.  Next.', 1), ' <b>Next</b>.');
});

test('cutSentence requires case-sensitive exact offset matches', () => {
    const { helpers } = realm();
    const text = 'The Cat ran. The cat sat.';
    assert.equal(helpers.cutSentence('cat', 4, text, 1), 'The <b>cat</b> sat.');
});

test('cutSentence does not split an ellipsis when no whitespace follows', () => {
    const { helpers } = realm();
    const text = 'The Cat ran…Another cat here.';
    assert.equal(helpers.cutSentence('cat', 14, text, 1), 'The Cat ran…Another <b>cat</b> here.');
});

test('cutSentence splits after a period followed by a straight single quote', () => {
    const { helpers } = realm();
    assert.equal(helpers.cutSentence('Next', 12, "He said 'Go.' Next.", 1), '<b>Next</b>.');
});

test('cutSentence keeps an unterminated tail as a selectable sentence', () => {
    const { helpers } = realm();
    const text = 'One. Two. Tail';
    assert.equal(helpers.cutSentence('Tail', text.indexOf('Tail'), text, 1), '<b>Tail</b>');
});

test('cutSentence includes an unterminated tail in a wider window', () => {
    const { helpers } = realm();
    const text = 'One. Two. Tail';
    assert.equal(helpers.cutSentence('Tail', text.indexOf('Tail'), text, 3), 'One. Two. <b>Tail</b>');
});

// The lookup table inherits Object.prototype, so a plain member read answers inherited names
// with a function or an object instead of the character. escapeHtmlTag only ever passes a
// single character, so this is not reachable today — the test pins the helper's own contract so
// a future caller cannot be surprised by it.
test('replaceHtmlTag passes inherited object-property names through unchanged', () => {
    const { helpers } = realm();
    for (const input of ['toString', 'constructor', '__proto__', 'valueOf']) {
        assert.equal(helpers.replaceHtmlTag(input), input, input);
    }
});
