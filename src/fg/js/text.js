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

    if (sentenceNum > 0) {
        let arr = sentence.match(/((?![.!?;:。！？]['"’”]?\s).|\n)*[.!?;:。！？]['"’”]?(\s|.*$)/g);
        if (arr && arr.length > 1) {
            arr = arr.reduceRight((accumulation, current) => {
                if (current.search(/\.\w{0,3}\.\s$/g) !== -1) {
                    accumulation[0] = current + accumulation[0];
                } else {
                    accumulation.unshift(current);
                }
                return accumulation;
            }, ['']);
            arr = arr.filter(x => x.length);
        } else {
            arr = [sentence];
        }

        let index = arr.findIndex(ele => { //try to exactly match to word based on offset.
            if (ele.includes(word) && ele.searchAll(word).includes(offset))
                return true;
            else
                offset -= ele.length;
        });

        if (index == -1) // fallback if can not exactly find word.
            index = arr.findIndex(ele => ele.includes(word));

        let left = Math.ceil((sentenceNum - 1) / 2);
        let start = index - left;
        let end = index + ((sentenceNum - 1) - left);

        if (start < 0) {
            start = 0;
            end = sentenceNum - 1;
        } else if (end > (arr.length - 1)) {
            end = arr.length - 1;

            if ((end - (sentenceNum - 1)) < 0) {
                start = 0;
            } else {
                start = end - (sentenceNum - 1);
            }
        }

        return arr.slice(start, end + 1).join('').replaceAll(word, word.replace(/[^\s]+/g,'<b>$&</b>'));
    } else {
        return sentence.replace(word, word.replace(/[^\s]+/g,'<b>$&</b>'));
    }
}

const BLOCK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BODY', 'DD', 'DIV', 'DL', 'DT', 'FIELDSET',
    'FIGCAPTION', 'FIGURE', 'FOOTER', 'FORM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER',
    'HR', 'LI', 'MAIN', 'NAV', 'OL', 'P', 'PRE', 'SECTION', 'TABLE', 'TBODY', 'TD', 'TFOOT',
    'TH', 'THEAD', 'TR', 'UL'
]);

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
    const escapedOffset = escapeHtmlTag(normalized.text.slice(0, normalized.offset)).length;
    return { text: escapedText, word: escapedWord, offset: escapedOffset };
}

function findPdfTextLayer(range) {
    const anchor = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    for (let current = anchor; current; current = current.parentElement) {
        if (current.classList && current.classList.contains('textLayer')) {
            return { root: current, signal: 'class' };
        }
    }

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
