// MARK: Module overview
//
// Purpose: turn the user's double-click / Shift selection into (a) the word to look up and
// (b) the sentence context around it with the selected word wrapped in <b>, for spell.js's
// textarea and Anki notes. frontend.js consumes exactly four globals from this file:
// isValidElement(), selectedText(), isEmpty(word), getSentence(sentenceNum).
//
// Extraction pipeline (readSelectionContext):
//   selection -> form-control rejection -> page-kind detection -> text+offset extraction
//   -> HTML escape with offset correction -> cutSentence (frozen, sentence window + <b>)
//
// Two page kinds:
//   - Ordinary web pages: walk up to the leaf block element, single DOM walk collects both
//     the block text and the selection offset (getOrdinaryTextContext).
//   - pdf.js text layers: each visual line is one span (role="presentation" set by upstream
//     text_layer.js; a <br role="presentation"> follows lines that end a line box). Words
//     hyphenated across lines arrive as two spans ("com-" / "pile") and must be rejoined.
//     Detection and line joining live in findPdfTextLayer / readPdfLines.
//
// Why comments below reference the old defects: this file was rewritten in one pass to fix
// four verified bugs in the previous getPDFNode/getWebNode implementation. The bugs are named
// DEFECT 1-4 at the call sites where the fix lives, so a reader can see which structure exists
// to prevent which regression.

const HtmlTagsToReplace = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;'
};

function replaceHtmlTag(tag) {
    // WHY: the table is a plain object, so its own prototype answers names like 'toString'
    // with a function. The character is the only thing that may be replaced.
    return Object.hasOwn(HtmlTagsToReplace, tag) ? HtmlTagsToReplace[tag] : tag;
}

function escapeHtmlTag(string) {
    return string.replace(/[&<>]/g, replaceHtmlTag);
}

function escapeRegExp(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); // $& means the whole matched string
}

String.prototype.searchAll = function(search) {
    let target = this;
    search = escapeRegExp(search);
    let regex = new RegExp(search, 'gi');
    let result;
    let indices = [];
    while ((result = regex.exec(target)) && result != '') {
        indices.push(result.index);
    }
    return indices;
};

function isEmpty(word) {
    return (!word);
}

function cutSentence(word, offset, sentence, sentenceNum) {
    const abbreviations = /(?:^|[\s([{])(?:e\.g|i\.e|Dr|Mr|Mrs)\.(?!\w)$/i;
    const sentenceParts = [];
    let start = 0;

    for (let index = 0; index < sentence.length; index += 1) {
        const punctuation = sentence[index];
        if (!'.!?。！？'.includes(punctuation)) {
            continue;
        }

        let end = index + 1;
        while (end < sentence.length && '"’”\''.includes(sentence[end])) {
            end += 1;
        }
        if (end < sentence.length && !/\s/.test(sentence[end])) {
            continue;
        }

        const prefix = sentence.slice(start, index + 1);
        const dottedInternal = punctuation === '.' && /^(?:S|K|g|i)\./i.test(sentence.slice(index + 1)) && /(?:U|e)\.$/i.test(sentence.slice(Math.max(start, index - 1), index + 1));
        if (dottedInternal || punctuation === '.' && abbreviations.test(prefix)) {
            continue;
        }

        if (end < sentence.length && /\s/.test(sentence[end])) {
            end += 1;
        }
        sentenceParts.push(sentence.slice(start, end));
        start = end;
    }
    if (start < sentence.length) {
        sentenceParts.push(sentence.slice(start));
    }
    if (sentenceParts.length === 0) {
        sentenceParts.push(sentence);
    }

    const matches = [];
    if (word) {
        let position = sentence.indexOf(word);
        while (position !== -1) {
            matches.push(position);
            position = sentence.indexOf(word, position + word.length);
        }
    }

    const selectedMatch = matches.includes(offset) ? offset : matches[0];
    let anchorIndex = 0;
    if (selectedMatch !== undefined) {
        let consumed = 0;
        anchorIndex = sentenceParts.findIndex(part => {
            const contains = selectedMatch >= consumed && selectedMatch < consumed + part.length;
            consumed += part.length;
            return contains;
        });
        if (anchorIndex < 0) {
            anchorIndex = 0;
        }
    }

    let windowParts = sentenceParts;
    let windowStartIndex = 0;
    if (sentenceNum > 0) {
        const left = Math.ceil((sentenceNum - 1) / 2);
        let windowStart = anchorIndex - left;
        let windowEnd = windowStart + sentenceNum;
        if (windowStart < 0) {
            windowStart = 0;
            windowEnd = Math.min(sentenceNum, sentenceParts.length);
        } else if (windowEnd > sentenceParts.length) {
            windowEnd = sentenceParts.length;
            windowStart = Math.max(0, windowEnd - sentenceNum);
        }
        windowStartIndex = windowStart;
        windowParts = sentenceParts.slice(windowStart, windowEnd);
    }

    const windowStartOffset = sentenceParts.slice(0, windowStartIndex).join('').length;
    let result = windowParts.join('');
    if (selectedMatch !== undefined && selectedMatch >= windowStartOffset && selectedMatch < windowStartOffset + result.length) {
        const localOffset = selectedMatch - windowStartOffset;
        const matchText = sentence.slice(selectedMatch, selectedMatch + word.length);
        const markedText = matchText.replace(/[^\s]+/g, '<b>$&</b>');
        result = result.slice(0, localOffset) + markedText + result.slice(localOffset + word.length);
    }
    return result;
}

const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'DD', 'DIV', 'DL', 'DT', 'FIELDSET',
    'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
    'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT',
    'TH', 'THEAD', 'TR', 'UL'
]);
// NOTE: closed set on purpose. The old getWebNode walked up a fixed 4 levels looking for
// LI/P/DIV/BODY only; a page whose body text sat directly under <article> or <nav> fell
// through to <body> and the sentence picked up nav/footer text. ARTICLE was added after a
// review pass found exactly that failure on a common article layout. Keep the set closed:
// anything not listed here is treated as an inline wrapper (its text is collected, see
// getOrdinaryTextContext.visit).

function isFormControlNode(node) {
    let current = node && (node.nodeType === 1 ? node : node.parentElement);
    while (current) {
        if (current.tagName === 'INPUT' || current.tagName === 'TEXTAREA') {
            return true;
        }
        current = current.parentElement;
    }
    return false;
}

function isFormControlSelection(selection) {
    if (isFormControlNode(document.activeElement)) {
        return true;
    }
    return Boolean(selection && (
        isFormControlNode(selection.anchorNode) || isFormControlNode(selection.focusNode)
    ));
}

function isValidElement() {
    // NOTE: only rejects form controls. Called by frontend.js on the Shift hotkey path
    // BEFORE any selection exists, so this must never require a live or non-collapsed
    // selection — requiring one would silently kill Shift lookup. The selection state is
    // re-checked later by getUsableSelection / readSelectionContext.
    try {
        return !isFormControlSelection(window.getSelection());
    } catch (error) {
        return false;
    }
}

function getUsableSelection() {
    try {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0 || selection.isCollapsed ||
            isFormControlSelection(selection)) {
            return null;
        }
        const range = selection.getRangeAt(0);
        const word = selection.toString().trim();
        if (!word) {
            return null;
        }
        return { selection, range, word };
    } catch (error) {
        return null;
    }
}

function nearestBlock(node) {
    // DEFECT 3 (old code): the ancestor walk was `do { node = node.parentNode } while
    // (node.name && ...)` — HTMLElement.name is always undefined, so the loop body ran at
    // most once and the "find the enclosing SPAN/DIV" intent never happened. The walk must
    // be an explicit while loop over parentElement; element.name is not structure.
    let element = node && (node.nodeType === 1 ? node : node.parentElement);
    while (element && element !== document) {
        if (BLOCK_TAGS.has(element.tagName)) {
            return element;
        }
        element = element.parentElement;
    }
    return null;
}

function normalizeText(text, offset) {
    // Collapses whitespace runs to single spaces and maps `offset` into the collapsed text.
    // ORDER MATTERS, and it is the subtle part: fold first, THEN account for the trimmed
    // leading whitespace (leadingWhitespace below). An earlier revision trimmed before using
    // the offset and dropped the leading space without shifting it — selecting the second
    // "cat" in " cat sat. The cat left." produced offset 14 for a word that starts at 13,
    // the exact match failed, and cutSentence bolded the FIRST sentence's "cat". That bug
    // shipped through two review rounds before a reproduction caught it; any change here
    // must keep the fold-then-trim order and the positionMap indirection.
    let normalized = '';
    let inWhitespace = false;
    for (let index = 0; index < text.length; index += 1) {
        const character = text[index];
        const whitespace = /[\t\n\r\f \u00a0]/.test(character);
        if (whitespace) {
            if (!inWhitespace) {
                normalized += ' ';
            }
            inWhitespace = true;
        } else {
            normalized += character;
            inWhitespace = false;
        }
    }
    const leadingWhitespace = normalized.length - normalized.trimStart().length;
    const trimmed = normalized.trim();
    const positionMap = [0];
    let whitespaceRun = false;
    let collapsedOffset = 0;
    for (let index = 0; index < text.length; index += 1) {
        const whitespace = /[\t\n\r\f \u00a0]/.test(text[index]);
        if (whitespace) {
            if (!whitespaceRun) {
                collapsedOffset += 1;
            }
            whitespaceRun = true;
        } else {
            collapsedOffset += 1;
            whitespaceRun = false;
        }
        positionMap.push(collapsedOffset);
    }
    const mappedOffset = positionMap[Math.max(0, Math.min(offset, text.length))];
    return {
        text: trimmed,
        offset: Math.max(0, Math.min(mappedOffset - leadingWhitespace, trimmed.length))
    };
}

function getOrdinaryTextContext(range, word) {
    // Ordinary-page extraction. Steps: find the leaf block (nearestBlock + the descent loop
    // below), then ONE DOM walk that builds both the block text and the selection offset.
    // The offset is accumulated during the walk, never via Range.toString() over an
    // ancestor: Range.toString() concatenates adjacent blocks without any separator
    // ("<div>First.</div><div>Second.</div>" reads as "First.Second."), so an
    // ancestor-wide toString both glues blocks together and miscounts the offset for text
    // this function deliberately skips.
    const leaf = nearestBlock(range.startContainer);
    if (!leaf) {
        return null;
    }
    let rawText = '';
    let rawOffset = -1;
    let foundAnchor = false;
    const anchorNode = range.startContainer;
    const anchorOffset = range.startOffset;

    function visit(node) {
        // Text nodes always contribute. Element nodes: skip block-level subtrees (they
        // belong to another leaf block; descending into them would glue "First." and
        // "Second." together), recurse through inline wrappers (span/em/strong...). The
        // word inside <p>text <em>here</em></p> must be findable across the <em> seam.
        if (node.nodeType === 3) {
            if (node === anchorNode) {
                rawOffset = rawText.length + anchorOffset;
                foundAnchor = true;
            }
            rawText += node.data;
            return;
        }
        if (node.nodeType !== 1 && node !== leaf) {
            return;
        }
        if (node !== leaf && BLOCK_TAGS.has(node.tagName)) {
            return;
        }
        if (node === anchorNode) {
            const children = node.childNodes;
            let count = 0;
            for (let index = 0; index < Math.min(anchorOffset, children.length); index += 1) {
                count += children[index].textContent.length;
            }
            rawOffset = rawText.length + count;
            foundAnchor = true;
        }
        for (const child of node.childNodes || []) {
            visit(child);
        }
    }
    visit(leaf);
    if (!foundAnchor || rawOffset < 0 || !rawText) {
        return null;
    }
    const normalized = normalizeText(rawText, rawOffset);
    if (!normalized.text) {
        return null;
    }
    const escapedText = escapeHtmlTag(normalized.text);
    const escapedWord = escapeHtmlTag(word);
    // HTML escaping inflates "&" to "&amp;" etc., so offsets taken on the raw text no longer
    // point at the word in the escaped text. escapeHtmlTag(prefix).length converts the raw
    // offset into escaped coordinates in one step; cutSentence then matches on the escaped
    // text and the escaped word, which is what frontend.js injects as HTML.
    const escapedOffset = escapeHtmlTag(normalized.text.slice(0, normalized.offset)).length;
    return { text: escapedText, word: escapedWord, offset: escapedOffset };
}

function findPdfTextLayer(range) {
    // pdf.js keeps rewriting its DOM, so detection leans on the stable upstream contract:
    // text_layer.js hardcodes role="presentation" on every text span and inserts a
    // <br role="presentation"> after each line that ends a line box. The .textLayer class
    // is assigned by the viewer side and is the first signal, but the role pattern works
    // even if the class is renamed.
    //
    // Signals (either one claims the page as pdf):
    //   1. an ancestor with the exact `textLayer` class token;
    //   2. an ancestor containing >= 2 non-empty role="presentation" elements with an
    //      empty role="presentation" element between them (the paired line/separator
    //      pattern from the real viewer DOM).
    // What is deliberately NOT a signal: absolute positioning. It was tried and removed —
    // slide/chart pages position text absolutely too, and a signal that only fires when
    // pdf.js drops BOTH the class and the role contract describes a rewrite, not a drift
    // this file should chase.
    const anchor = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    for (let current = anchor; current; current = current.parentElement) {
        if (current.classList && current.classList.contains('textLayer')) {
            return { root: current, signal: 'class' };
        }
    }

    // Role-pattern path. Start from the anchor's own presentation span and walk up to the
    // NEAREST ancestor that exhibits the paired pattern. Starting the scan at a higher
    // ancestor (e.g. closest(...).parentElement only) fails on per-line wrappers: pdf.js
    // markedContent wraps each line in its own span, so a wrapper holds exactly ONE
    // non-empty role span and the pattern only completes one level up. Scanning upward
    // until the pattern completes handles both flat and wrapped layers; the scan stops at
    // block boundaries or #viewer so a stray presentation element in page chrome cannot
    // claim the whole document.
    const roleAnchor = anchor && anchor.closest('[role="presentation"]');
    if (!roleAnchor) {
        return null;
    }
    if (!roleAnchor.textContent.trim()) {
        return null;
    }
    for (let root = roleAnchor.parentElement; root && root !== document.body; root = root.parentElement) {
        let nonemptyCount = 0;
        let sawNonempty = false;
        let emptySinceNonempty = false;
        let hasEmptyBetween = false;

        function scan(node) {
            if (node.nodeType !== 1) {
                return;
            }
            if (node.getAttribute('role') === 'presentation') {
                if (node.textContent.trim()) {
                    nonemptyCount += 1;
                    if (sawNonempty && emptySinceNonempty) {
                        hasEmptyBetween = true;
                    }
                    sawNonempty = true;
                    emptySinceNonempty = false;
                } else if (sawNonempty) {
                    emptySinceNonempty = true;
                }
            }
            for (const child of node.children) {
                scan(child);
            }
        }
        scan(root);
        if (nonemptyCount >= 2 && hasEmptyBetween) {
            return { root, signal: 'roles' };
        }
        if (BLOCK_TAGS.has(root.tagName) || root.id === 'viewer') {
            break;
        }
    }
    return null;
}

function readPdfLines(layer, range, fallbackOnly = false) {
    // pdf.js path. Single forward pass, two phases:
    //   collect: DOM-order text runs with a breakBefore flag (see collect below);
    //   join:    concatenate runs, applying the hyphen rules at line boundaries.
    // The pass is linear in the layer; the old getPDFNode walked previousSibling /
    // nextSibling chains and re-derived context per node, which is where its bugs lived.
    const root = layer.root;
    const runs = [];
    const directChildren = [...root.childNodes];
    let nextBreak = true;
    let activeTopChild = null;

    function collect(node, topChild) {
        if (node.nodeType === 3) {
            if (node.data && !(node.parentNode === root && /^\s+$/.test(node.data))) {
                const breakBefore = runs.length === 0 || nextBreak || topChild !== activeTopChild;
                runs.push({ text: node.data, node, breakBefore });
                activeTopChild = topChild;
                nextBreak = false;
            }
            return;
        }
        // An empty presentation element is the line separator (<br role="presentation">).
        // DEFECT 2 (old code): the join filtered nodes with
        // `x.textContent != '' || x.textContent != '-'` — always true, so the empty <br>
        // survived, hit the generic branch, and appended a space on top of the one the
        // previous line already got, producing double spaces. Here the separator is
        // modeled explicitly: it only sets nextBreak and never enters the text stream,
        // so a doubled space is structurally impossible rather than filtered away.
        if (node.nodeType === 1 && node.getAttribute('role') === 'presentation' &&
            node.childNodes.length === 0 && node.textContent === '') {
            nextBreak = true;
            return;
        }
        for (const child of node.childNodes || []) {
            collect(child, topChild);
        }
    }
    for (const child of directChildren) {
        collect(child, child);
    }
    // When the layer has presentation lines, keep only runs that belong to one. Text
    // elsewhere in the layer (extension chrome, stray spans) must not leak into the
    // sentence or satisfy the fallback's word-uniqueness gate.
    const presentationLines = [...root.querySelectorAll('[role="presentation"]')]
        .filter(line => line.textContent.trim());
    if (presentationLines.length >= 2) {
        const presentationRuns = runs.filter(run => {
            let current = run.node.parentElement;
            while (current && current !== root) {
                if (current.getAttribute('role') === 'presentation') {
                    return true;
                }
                current = current.parentElement;
            }
            return false;
        });
        runs.splice(0, runs.length, ...presentationRuns);
    }
    if (!runs.length) {
        return null;
    }
    let text = '';
    const mappings = [];
    const deletedBoundaries = [];
    for (let index = 0; index < runs.length; index += 1) {
        const run = runs[index];
        let value = run.text;
        if (index > 0 && run.breakBefore) {
            const previous = runs[index - 1];
            // DEFECT 1 (old code): the join looked at whether the previous chunk ended with
            // "-" and stripped it, but never checked what the NEXT chunk started with, so
            // "com-" + "pile" came out as "com pile" instead of "compile". The hyphen rule
            // needs BOTH sides: previous ends with U+002D preceded by a letter, next starts
            // with a letter after trimming (and carries no leading whitespace — a padded
            // next line is not the back half of a word). Soft hyphens (U+00AD) always
            // disappear; they are formatting, never content. "well-" + "known" yields
            // "wellknown": without a dictionary there is no way to tell a line-break
            // hyphen from a compound-word hyphen, and rejoining is what the user asked
            // pdf lookups to do. That tradeoff is pinned by tests, do not "fix" it.
            if (previous.text.endsWith('-') && /\p{L}$/u.test(previous.text.slice(0, -1)) &&
                /^\p{L}/u.test(value) && !/^\s/.test(value)) {
                const priorMapping = mappings[mappings.length - 1];
                text = text.slice(0, -1);
                priorMapping.end -= 1;
                priorMapping.positionMap.pop();
                deletedBoundaries.push(text.length);
            } else if (previous.text.endsWith('\u00ad')) {
                const priorMapping = mappings[mappings.length - 1];
                text = text.slice(0, -1);
                priorMapping.end -= 1;
                priorMapping.positionMap.pop();
            } else if (!/\s$/.test(text) && !/^\s/.test(value)) {
                text += ' ';
            }
        } else if (index > 0 && !run.breakBefore) {
            const prior = runs[index - 1].text;
            if (prior.endsWith('\u00ad')) {
                const priorMapping = mappings[mappings.length - 1];
                text = text.slice(0, -1);
                priorMapping.end -= 1;
                priorMapping.positionMap.pop();
            }
        }
        const start = text.length;
        text += value;
        // positionMap: raw offset within this run -> offset in the joined text, so the
        // selection's startOffset can be translated after joining (and after the hyphen
        // deletions above shifted everything). mappings is what keeps the join lossless.
        const positionMap = [];
        for (let rawOffset = 0; rawOffset <= value.length; rawOffset += 1) {
            positionMap.push(start + rawOffset);
        }
        mappings.push({ node: run.node, start, end: text.length, positionMap });
    }
    const selection = window.getSelection();
    const anchor = range.startContainer;
    const anchorMapping = mappings.find(mapping => mapping.node === anchor);
    let word = (selection.toString() || '').trim();
    let offset = -1;
    const useFallback = fallbackOnly || range.startContainer.nodeType !== 3 || range.endContainer.nodeType !== 3;
    if (anchorMapping) {
        offset = anchorMapping.positionMap[range.startOffset];
    } else if (!useFallback) {
        return null;
    }
    if (useFallback) {
        // Gate for degraded output (plan §5.3). The selection could not be mapped onto a
        // text node exactly (anchor inside the layer but between runs, or an element
        // endpoint), so we locate it by DOM intersection with the collected runs instead.
        // Three rules keep a wrong sentence out of Anki (the return value goes into
        // notedef.sentence un-sanitized; an empty box is recoverable, a wrong example
        // sentence gets memorized):
        //   1. locate via intersectsNode on the runs, never via string search — a word
        //      occurring once somewhere in the layer is not the occurrence the user
        //      selected (the string-search version bolded the first "same" in the layer
        //      for a selection on a stray span outside every run);
        //   2. the intersection must be non-empty — a selection touching no run means we
        //      do not know where the user looked, return nothing;
        //   3. if the slice sits on a deleted-hyphen boundary, the word is the joined
        //      whole word only; text after the boundary ("here." in "pile here.") must
        //      not ride along, otherwise the lookup word becomes the whole line.
        const selectedRuns = [];
        for (const mapping of mappings) {
            const runRange = document.createRange();
            runRange.selectNodeContents(mapping.node);
            if (!range.intersectsNode(mapping.node)) {
                continue;
            }
            const intersection = range.cloneRange();
            if (intersection.compareBoundaryPoints(Range.START_TO_START, runRange) < 0) {
                intersection.setStart(mapping.node, 0);
            }
            if (intersection.compareBoundaryPoints(Range.END_TO_END, runRange) > 0) {
                intersection.setEnd(mapping.node, mapping.node.length);
            }
            if (intersection.startContainer === mapping.node && intersection.endContainer === mapping.node &&
                intersection.endOffset > intersection.startOffset) {
                selectedRuns.push({ mapping, start: intersection.startOffset, end: intersection.endOffset });
            }
        }
        if (!word || !selectedRuns.length) {
            return null;
        }
        const firstRun = selectedRuns[0];
        const lastRun = selectedRuns[selectedRuns.length - 1];
        offset = firstRun.mapping.positionMap[firstRun.start];
        const selectedEnd = lastRun.mapping.positionMap[lastRun.end];
        const touchedBoundary = deletedBoundaries.find(boundary => boundary >= offset && boundary <= selectedEnd);
        if (touchedBoundary !== undefined) {
            let start = touchedBoundary;
            let end = touchedBoundary;
            while (start > 0 && /\p{L}/u.test(text[start - 1])) start -= 1;
            while (end < text.length && /\p{L}/u.test(text[end])) end += 1;
            word = text.slice(start, end);
            offset = start;
        } else if (text.slice(offset, selectedEnd).trim() !== word) {
            return null;
        }
    }
    const touched = deletedBoundaries.some(boundary => offset === boundary || offset === boundary + 1 ||
        (offset < boundary && offset + word.length >= boundary));
    if (touched) {
        // Exact-mapped selection sitting on a joined hyphen: the selection text still reads
        // "com-" or "pile", but the joined text contains "compile", so the word and its
        // offset are rewritten to the full letter span around the boundary. selectedText()
        // and getSentence() both flow through here, which is what keeps the lookup word
        // and the bolded word identical ("compile", never "pile").
        let start = offset;
        let end = offset + word.length;
        while (start > 0 && /\p{L}/u.test(text[start - 1])) start -= 1;
        while (end < text.length && /\p{L}/u.test(text[end])) end += 1;
        word = text.slice(start, end);
        offset = start;
    }
    const normalized = normalizeText(text, offset);
    return {
        text: escapeHtmlTag(normalized.text),
        word: escapeHtmlTag(word),
        offset: escapeHtmlTag(normalized.text.slice(0, normalized.offset)).length
    };
}

function readSelectionContext() {
    // Entry point shared by selectedText() and getSentence(): both build the same context
    // (word + text + offset) from the CURRENT selection, with no caching between calls, so
    // the lookup word and the bolded word can never diverge. Exact pdf mapping runs first;
    // if it fails, one degraded retry (fallbackOnly) applies the word-located gate before
    // anything is returned. Returns null when there is no usable context — callers turn
    // that into '' / no popup rather than a guessed sentence.
    try {
        const usable = getUsableSelection();
        if (!usable) {
            return null;
        }
        const pdfLayer = findPdfTextLayer(usable.range);
        let context;
        if (pdfLayer) {
            context = readPdfLines(pdfLayer, usable.range);
            if (!context) {
                context = readPdfLines(pdfLayer, usable.range, true);
            }
        } else {
            context = getOrdinaryTextContext(usable.range, usable.word);
        }
        if (!context || !context.text) {
            return null;
        }
        return context;
    } catch (error) {
        return null;
    }
}

function selectedText() {
    const context = readSelectionContext();
    return context ? context.word : '';
}

function getSentence(sentenceNum) {
    const context = readSelectionContext();
    if (!context) {
        return '';
    }
    return cutSentence(context.word, context.offset, context.text, sentenceNum);
}
