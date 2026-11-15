const assert = require('node:assert/strict');
const test = require('node:test');
const { JSDOM } = require('jsdom');
const { loadClassic } = require('../helpers/load-classic.cjs');

function setup(markup) {
    const dom = new JSDOM(markup, { url: 'https://example.test/page', runScripts: 'outside-only' });
    const context = dom.getInternalVMContext();
    const api = loadClassic('src/fg/js/text.js', '({ selectedText, getSentence })', {}, context);
    return { dom, ...api };
}

function selectText(dom, node, start, end) {
    const range = dom.window.document.createRange();
    range.setStart(node, start);
    range.setEnd(node, end);
    const selection = dom.window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
}

test('ordinary selection after leading whitespace bolds the selected repeated word', () => {
    const { dom, getSentence } = setup('<!doctype html><body><p> cat sat. The cat left.</p></body>');
    const text = dom.window.document.querySelector('p').firstChild;
    selectText(dom, text, 14, 17);
    assert.equal(getSentence(1), 'The <b>cat</b> left.');
});

test('PDF extraction recognizes role lines inside markedContent wrappers without textLayer class', () => {
    const { dom, selectedText, getSentence } = setup('<!doctype html><body><div><span class="markedContent"><span role="presentation">com-</span></span><span role="presentation"></span><span class="markedContent"><span role="presentation">pile cleanly.</span></span></div></body>');
    const secondLine = dom.window.document.querySelectorAll('.markedContent')[1].firstChild.firstChild;
    selectText(dom, secondLine, 0, 4);
    assert.equal(selectedText(), 'compile');
    const sentence = getSentence(1);
    assert.match(sentence, /<b>compile<\/b>/);
    assert.doesNotMatch(sentence, /com-/);
});

test('PDF fallback expands an element-anchored selection only to the hyphenated word', () => {
    const { dom, selectedText, getSentence } = setup('<!doctype html><body><div class="textLayer"><span>com-</span><span>pile here. compile later.</span></div></body>');
    const secondLine = dom.window.document.querySelectorAll('.textLayer span')[1];
    const range = dom.window.document.createRange();
    range.setStart(secondLine.firstChild, 0);
    range.setEnd(secondLine, 1);
    const selection = dom.window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    assert.equal(selectedText(), 'compile');
    const sentence = getSentence(1);
    assert.match(sentence, /<b>compile<\/b>/);
    assert.equal((sentence.match(/<b>/g) || []).length, 1);
});

test('PDF fallback rejects an element-anchor selection when selected text is repeated', () => {
    const { dom, selectedText, getSentence } = setup('<!doctype html><body><div class="textLayer"><span>same word.</span><span>same word.</span></div></body>');
    const layer = dom.window.document.querySelector('.textLayer');
    selectText(dom, layer, 0, 2);
    assert.equal(selectedText(), '');
    assert.equal(getSentence(1), '');
});

test('PDF fallback rejects a selection outside all presentation lines', () => {
    const { dom, selectedText, getSentence } = setup('<!doctype html><body><div class="textLayer"><span role="presentation">same word appears.</span><span role="presentation">same word again.</span><span>same</span></div></body>');
    const strayText = dom.window.document.querySelectorAll('.textLayer span')[2].firstChild;
    selectText(dom, strayText, 0, 4);
    assert.equal(selectedText(), '');
    assert.equal(getSentence(1), '');
});

test('PDF extraction handles 300 inline-wrapped lines within the regression budget', () => {
    const lines = Array.from({ length: 300 }, (_, index) => `<span><em>Line ${index} text.</em></span>`).join('');
    const { dom, getSentence } = setup(`<!doctype html><body><div class="textLayer">${lines}</div></body>`);
    const target = dom.window.document.querySelectorAll('.textLayer em')[150].firstChild;
    selectText(dom, target, 5, 9);
    const started = Date.now();
    const result = getSentence(1);
    const elapsed = Date.now() - started;
    assert.match(result, /<b>150<\/b>/);
    assert.ok(elapsed < 500, `expected under 500ms, got ${elapsed}ms`);
});
