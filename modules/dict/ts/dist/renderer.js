import { resolveDictConfig } from './config.js';
function escHtml(input) {
    return String(input ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}
const CIRCLED_NUM_RE = /^[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳❶❷❸❹❺❻❼❽❾❿◯○]/;
const SECTION_HEAD_RE = /^（[一二三四五六七八九十]+）/;
const REF_LINE_RE = /^[⇔⇒→]/;
const EXAMPLE_PREFIX_RE = /^(?:▲|例[\s　])/;
export function splitStructuredMeaningLines(raw) {
    let text = String(raw || '').replace(/\r\n?/g, '\n').trim();
    if (!text)
        return [];
    const hasNewlines = text.includes('\n');
    if (!hasNewlines) {
        text = text
            .replace(/\s*(?=（[一二三四五六七八九十]+）)/g, '\n')
            .replace(/\s*(?=[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳❶❷❸❹❺❻❼❽❾❿])/g, '\n')
            .replace(/\s*(?=▲)/g, '\n')
            .replace(/\s*(?=例[\s　])/g, '\n')
            .replace(/\s*(?=⇔)/g, '\n')
            .replace(/(?<=[^\s\n])\s*(?=[◯○])/g, '\n');
    }
    return text.split('\n').map((s) => s.trim()).filter(Boolean);
}
function formatSenseTextHtml(line) {
    const slashIdx = line.indexOf(' / ');
    if (slashIdx > 0 && slashIdx < line.length - 3) {
        const jp = line.slice(0, slashIdx);
        const tr = line.slice(slashIdx + 3);
        return escHtml(jp) + '<span class="wm-tr"> / ' + escHtml(tr) + '</span>';
    }
    return escHtml(line);
}
export function formatMeaningHtml(raw, config) {
    const cfg = resolveDictConfig(config);
    const lines = splitStructuredMeaningLines(raw);
    if (lines.length === 0)
        return '';
    const htmlParts = [];
    for (let idx = 0; idx < lines.length; idx += 1) {
        const line = lines[idx];
        if (line.startsWith('▲')) {
            if (!cfg.showExamples)
                continue;
            const rest = line.slice(1).trim();
            htmlParts.push('<div class="wm-example"><span class="wm-bullet">▲</span><span>' + escHtml(rest) + '</span></div>');
            continue;
        }
        if (/^例[\s　]/.test(line)) {
            if (!cfg.showExamples)
                continue;
            const rest = line.slice(1).trim();
            htmlParts.push('<div class="wm-example"><span class="wm-ex-tag">例</span><span>' + escHtml(rest) + '</span></div>');
            continue;
        }
        if (REF_LINE_RE.test(line)) {
            if (!cfg.showRefs)
                continue;
            htmlParts.push('<div class="wm-ref">' + escHtml(line) + '</div>');
            continue;
        }
        if (SECTION_HEAD_RE.test(line)) {
            htmlParts.push('<div class="wm-section">' + formatSenseTextHtml(line) + '</div>');
            continue;
        }
        if (idx === 0 && lines.length > 1 && !CIRCLED_NUM_RE.test(line)) {
            htmlParts.push('<div class="wm-head">' + escHtml(line) + '</div>');
            continue;
        }
        if (CIRCLED_NUM_RE.test(line)) {
            const mark = line[0];
            const rest = line.slice(1).trim();
            htmlParts.push('<div class="wm-sense wm-numbered"><span class="wm-num">' + escHtml(mark) + '</span><span>' + formatSenseTextHtml(rest) + '</span></div>');
            continue;
        }
        htmlParts.push('<div class="wm-sense">' + formatSenseTextHtml(line) + '</div>');
    }
    return htmlParts.join('');
}
function isStructuredMeanings(list) {
    if (!Array.isArray(list) || list.length <= 1)
        return true;
    return list.some((line) => /[\n①②③④⑤⑥⑦⑧⑨⑩❶❷❸❹❺❻❼❽❾❿▲◯○]|（[一二三四五六七八九十]+）|例[\s　]/.test(String(line || '')));
}
function parseExtraJson(raw) {
    if (!raw)
        return null;
    try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object' && typeof parsed.kind === 'string') {
            return parsed;
        }
    }
    catch {
        // Ignore malformed extraJson and fall back to plain meanings.
    }
    return null;
}
function renderJmDictCnExtra(extra, cfg) {
    const sections = [];
    const limit = cfg.maxMeanings > 0 ? cfg.maxMeanings : Number.POSITIVE_INFINITY;
    if (cfg.showZh && Array.isArray(extra.zh) && extra.zh.length > 0) {
        const items = extra.zh.slice(0, limit);
        const listHtml = items.map((sense, i) => {
            const text = (sense.glosses || []).join('；');
            const ctx = sense.context ? '<span class="wm-ctx">' + escHtml(sense.context) + '</span>' : '';
            if (items.length === 1) {
                return '<div class="wm-sense">' + ctx + escHtml(text) + '</div>';
            }
            return '<div class="wm-sense wm-numbered"><span class="wm-num">' + (i + 1) + '.</span><span>' + ctx + escHtml(text) + '</span></div>';
        }).join('');
        sections.push('<div class="wm-block wm-zh-block">' + listHtml + '</div>');
    }
    if (cfg.showEn && Array.isArray(extra.en) && extra.en.length > 0) {
        const items = extra.en.slice(0, limit);
        const listHtml = items.map((sense, i) => {
            const text = (sense.glosses || []).join('; ');
            const posHtml = cfg.showPos && sense.pos && sense.pos.length > 0
                ? '<span class="wm-inline-pos">' + escHtml(sense.pos.join(', ')) + '</span>'
                : '';
            if (items.length === 1) {
                return '<div class="wm-sense wm-en">' + posHtml + escHtml(text) + '</div>';
            }
            return '<div class="wm-sense wm-en wm-numbered"><span class="wm-num">' + (i + 1) + '.</span><span>' + posHtml + escHtml(text) + '</span></div>';
        }).join('');
        sections.push('<div class="wm-block wm-en-block">' + listHtml + '</div>');
    }
    if (cfg.showExamples && Array.isArray(extra.examples) && extra.examples.length > 0) {
        const exLimit = cfg.maxExamples > 0 ? cfg.maxExamples : extra.examples.length;
        const exItems = extra.examples.slice(0, exLimit);
        const exHtml = exItems.map((ex) => {
            const lvl = cfg.showJlpt && ex.level && ex.level.toLowerCase() !== 'untagged'
                ? '<span class="wm-pill">' + escHtml(ex.level) + '</span>'
                : '';
            const jp = '<div class="wm-ex-jp">' + lvl + escHtml(ex.jp || '') + '</div>';
            const zh = cfg.showExampleZh && ex.zh
                ? '<div class="wm-ex-zh">' + escHtml(ex.zh) + '</div>'
                : '';
            return '<div class="wm-example wm-example-card"><span class="wm-bullet">▲</span><div class="wm-ex-body">' + jp + zh + '</div></div>';
        }).join('');
        if (exHtml) {
            sections.push('<div class="wm-block wm-examples-block">' + exHtml + '</div>');
        }
    }
    return '<div class="word-meanings-plain">' + sections.join('') + '</div>';
}
function renderYomitanTextLeaf(text, cfg) {
    if (!text)
        return '';
    // Split inline circled markers / examples inside single text runs cleanly
    if (/[①②③④⑤⑥⑦⑧⑨⑩❶❷❸❹❺❻❼❽❾❿▲⇔]|例[\s　]/.test(text) && text.length > 4) {
        const lines = splitStructuredMeaningLines(text);
        if (lines.length > 1 || EXAMPLE_PREFIX_RE.test(lines[0] || '') || REF_LINE_RE.test(lines[0] || '')) {
            return formatMeaningHtml(text, cfg);
        }
    }
    return escHtml(text);
}
function isSimpleShortTextNode(node) {
    if (typeof node === 'string')
        return node.trim().length <= 60;
    if (Array.isArray(node))
        return node.every(isSimpleShortTextNode);
    if (!node || typeof node !== 'object')
        return true;
    const tag = (node.tag || '').toLowerCase();
    if (tag === 'ul' || tag === 'ol' || tag === 'table' || tag === 'details' || tag === 'div' || tag === 'p' || tag === 'br') {
        return false;
    }
    return node.content === undefined ? true : isSimpleShortTextNode(node.content);
}
function tryRenderInlineGlossary(content, cfg, effectiveRole) {
    if (!Array.isArray(content) || content.length < 2)
        return null;
    const parts = [];
    for (const child of content) {
        if (!child || typeof child !== 'object' || Array.isArray(child))
            return null;
        if ((child.tag || '').toLowerCase() !== 'li')
            return null;
        if (!isSimpleShortTextNode(child.content ?? ''))
            return null;
        const html = child.content !== undefined ? renderYomitanNode(child.content, cfg, effectiveRole).trim() : '';
        if (!html)
            continue;
        parts.push(html);
    }
    if (parts.length < 2)
        return null;
    return '<div class="wm-glossary-inline">' + parts.join('<span class="wm-semi">; </span>') + '</div>';
}
function renderYomitanNode(node, cfg, parentRole = '') {
    if (typeof node === 'string') {
        return renderYomitanTextLeaf(node, cfg);
    }
    if (Array.isArray(node)) {
        return node.map((child) => renderYomitanNode(child, cfg, parentRole)).join('');
    }
    if (!node || typeof node !== 'object')
        return '';
    const tag = (node.tag || '').toLowerCase();
    const role = (node.role || '').toLowerCase();
    const effectiveRole = role || parentRole;
    const lang = (node.lang || '').toLowerCase();
    if (tag === 'rt' || tag === 'rp') {
        if (!cfg.showRuby)
            return '';
        const inner = node.content !== undefined ? renderYomitanNode(node.content, cfg, effectiveRole) : '';
        return tag === 'rt' ? '<rt>' + inner + '</rt>' : '';
    }
    if (role.includes('etymology') || role.includes('preamble')) {
        if (!cfg.showEtymology)
            return '';
    }
    if (role.includes('example')) {
        if (!cfg.showExamples)
            return '';
    }
    if (role.includes('note')) {
        if (!cfg.showNotes)
            return '';
    }
    if (role.includes('form')) {
        if (!cfg.showForms)
            return '';
    }
    if (role.includes('reference')) {
        if (!cfg.showRefs)
            return '';
    }
    if (tag === 'sup' || tag === 'sub' || node.va === 'super' || node.va === 'sub'
        || role.includes('accent') || role.includes('pitch') || role.includes('badge') || role.includes('grade')) {
        if (!cfg.showBadges)
            return '';
        const inner = node.content !== undefined ? renderYomitanNode(node.content, cfg, effectiveRole) : '';
        if (!inner)
            return '';
        const cls = node.va === 'sub' || tag === 'sub' ? 'wm-sub' : 'wm-badge';
        return '<span class="' + cls + '">' + inner + '</span>';
    }
    if (tag === 'br')
        return '<br>';
    const inner = node.content !== undefined ? renderYomitanNode(node.content, cfg, effectiveRole) : '';
    if (tag === 'th' || tag === 'td') {
        const align = node.ta === 'center' || node.ta === 'right' || node.ta === 'left'
            ? ' style="text-align:' + node.ta + '"'
            : '';
        return '<' + tag + align + '>' + inner + '</' + tag + '>';
    }
    if (!inner.trim())
        return '';
    if (tag === 'table') {
        const cls = role.includes('form') ? 'wm-table wm-forms-table' : 'wm-table';
        return '<table class="' + cls + '">' + inner + '</table>';
    }
    if (tag === 'thead' || tag === 'tbody' || tag === 'tr') {
        return '<' + tag + '>' + inner + '</' + tag + '>';
    }
    if (tag === 'ruby') {
        return '<ruby class="wm-ruby">' + inner + '</ruby>';
    }
    if (tag === 'details') {
        const cls = role.includes('etymology')
            ? 'wm-details wm-etymology'
            : (role.includes('example') ? 'wm-details wm-examples' : 'wm-details');
        return '<details class="' + cls + '" open>' + inner + '</details>';
    }
    if (tag === 'summary') {
        return '<summary class="wm-summary">' + inner + '</summary>';
    }
    if (tag === 'ol' || tag === 'ul') {
        if (role.includes('example')) {
            return '<div class="wm-examples-list">' + inner + '</div>';
        }
        if (role.includes('note')) {
            return '<div class="wm-notes-list">' + inner + '</div>';
        }
        if (role.includes('reference')) {
            return '<div class="wm-refs-list">' + inner + '</div>';
        }
        if (role === 'glossary' || role === 'glosses') {
            const inline = tryRenderInlineGlossary(node.content, cfg, effectiveRole);
            if (inline)
                return inline;
        }
        const cls = role === 'glosses' || role === 'glossary' ? 'wm-list wm-gloss-list' : 'wm-list';
        return '<' + tag + ' class="' + cls + '">' + inner + '</' + tag + '>';
    }
    if (tag === 'li') {
        if (parentRole.includes('example')) {
            if (lang === 'en' || lang === 'zh') {
                return '<div class="wm-ex-li wm-ex-tr">' + inner + '</div>';
            }
            return '<div class="wm-ex-li wm-ex-src"><span class="wm-bullet">▲</span><span>' + inner + '</span></div>';
        }
        if (parentRole.includes('note')) {
            return '<div class="wm-note-item"><span class="wm-note-tag">注</span><span>' + inner + '</span></div>';
        }
        if (parentRole.includes('reference')) {
            return '<div class="wm-ref">' + inner + '</div>';
        }
        return '<li class="wm-li">' + inner + '</li>';
    }
    if (tag === 'div' || tag === 'p' || tag === 'blockquote') {
        return '<div class="wm-node-div">' + inner + '</div>';
    }
    if (node.b || tag === 'b' || tag === 'strong') {
        return '<strong>' + inner + '</strong>';
    }
    if (node.i || tag === 'i' || tag === 'em') {
        return '<em>' + inner + '</em>';
    }
    return inner;
}
function renderYomitanExtra(extra, cfg) {
    const items = Array.isArray(extra.items) ? extra.items : [];
    if (items.length === 0)
        return '';
    const limit = cfg.maxMeanings > 0 ? cfg.maxMeanings : items.length;
    const blocks = items
        .slice(0, limit)
        .map((item) => renderYomitanNode(item, cfg).trim())
        .filter(Boolean)
        .map((html) => '<div class="wm-block wm-yomitan-block">' + html + '</div>');
    return blocks.length > 0
        ? '<div class="word-meanings-plain">' + blocks.join('') + '</div>'
        : '';
}
function parsePosTokens(posRaw) {
    const raw = (posRaw || '').trim();
    if (!raw)
        return { senseNum: '', tags: [] };
    const tokens = raw.split(/[\s,]+/).filter(Boolean);
    let senseNum = '';
    if (tokens.length > 0 && /^\d+$/.test(tokens[0])) {
        senseNum = tokens.shift() || '';
    }
    return { senseNum, tags: tokens };
}
function renderPosTagsHtml(tags) {
    if (!tags.length)
        return '';
    return '<span class="wm-pos-tags">'
        + tags.map((tag) => '<span class="wm-pos-tag">' + escHtml(tag) + '</span>').join('')
        + '</span>';
}
function renderEntryMeaningsHtml(entry, cfg) {
    const extra = parseExtraJson(entry.extraJson);
    if (extra?.kind === 'jmdict-cn') {
        return renderJmDictCnExtra(extra, cfg);
    }
    if (extra?.kind === 'yomitan') {
        return renderYomitanExtra(extra, cfg);
    }
    const rawList = Array.isArray(entry.meanings) ? entry.meanings : [];
    const list = cfg.maxMeanings > 0 ? rawList.slice(0, cfg.maxMeanings) : rawList;
    if (list.length === 0)
        return '';
    if (isStructuredMeanings(list)) {
        const blocks = list
            .map((line) => formatMeaningHtml(line, cfg))
            .filter(Boolean)
            .map((html) => '<div class="wm-block">' + html + '</div>');
        return '<div class="word-meanings-plain">' + blocks.join('') + '</div>';
    }
    const items = list
        .map((line) => formatMeaningHtml(line, cfg))
        .filter(Boolean)
        .map((html) => '<li>' + html + '</li>');
    return '<ol class="word-meanings">' + items.join('') + '</ol>';
}
export function renderGlossEntryHtml(entry, config) {
    const cfg = resolveDictConfig(config);
    if (!cfg.showForms && (entry.partOfSpeech || '').trim().toLowerCase() === 'forms') {
        return '';
    }
    const extra = parseExtraJson(entry.extraJson);
    let jlptBadge = '';
    if (extra?.kind === 'jmdict-cn' && cfg.showJlpt && extra.jlpt && extra.jlpt.toLowerCase() !== 'untagged') {
        jlptBadge = ' <span class="wm-pill wm-jlpt">' + escHtml(extra.jlpt) + '</span>';
    }
    const { senseNum, tags } = parsePosTokens(entry.partOfSpeech);
    const posHtml = cfg.showPos
        ? (senseNum ? ' <span class="wm-sense-num">' + escHtml(senseNum) + '</span>' : '') + renderPosTagsHtml(tags)
        : '';
    const title = escHtml(entry.expression || '')
        + (cfg.showReading && entry.reading && entry.reading !== entry.expression
            ? ' 【' + escHtml(entry.reading) + '】'
            : '')
        + posHtml
        + jlptBadge;
    const meaningsHtml = renderEntryMeaningsHtml(entry, cfg);
    return '<div class="word-entry"><div class="expr">' + title + '</div>' + meaningsHtml + '</div>';
}
export function renderGlossGroupHtml(group, config) {
    const cfg = resolveDictConfig(config);
    const visibleEntries = (group.entries || []).filter((entry) => cfg.showForms || (entry.partOfSpeech || '').trim().toLowerCase() !== 'forms');
    if (visibleEntries.length === 0)
        return '';
    const buckets = [];
    const bucketMap = new Map();
    for (const entry of visibleEntries) {
        const expr = entry.expression || '';
        const reading = entry.reading || '';
        const key = expr + '\n' + reading;
        const idx = bucketMap.get(key);
        if (idx !== undefined) {
            buckets[idx].items.push(entry);
        }
        else {
            bucketMap.set(key, buckets.length);
            buckets.push({ key, expr, reading, items: [entry] });
        }
    }
    const entriesHtml = buckets.map((bucket) => {
        if (bucket.items.length === 1) {
            return renderGlossEntryHtml(bucket.items[0], cfg);
        }
        let jlptBadge = '';
        for (const item of bucket.items) {
            const extra = parseExtraJson(item.extraJson);
            if (extra?.kind === 'jmdict-cn' && cfg.showJlpt && extra.jlpt && extra.jlpt.toLowerCase() !== 'untagged') {
                jlptBadge = ' <span class="wm-pill wm-jlpt">' + escHtml(extra.jlpt) + '</span>';
                break;
            }
        }
        const title = escHtml(bucket.expr)
            + (cfg.showReading && bucket.reading && bucket.reading !== bucket.expr
                ? ' 【' + escHtml(bucket.reading) + '】'
                : '')
            + jlptBadge;
        const subHtml = bucket.items.map((item) => {
            const isForms = (item.partOfSpeech || '').trim().toLowerCase() === 'forms';
            const { senseNum, tags } = parsePosTokens(item.partOfSpeech);
            const showHeader = isForms || (cfg.showPos && (senseNum || tags.length > 0));
            const subHead = showHeader
                ? '<div class="word-sub-head">'
                    + (senseNum ? '<span class="wm-sense-num">' + escHtml(senseNum) + '</span>' : '')
                    + renderPosTagsHtml(tags)
                    + '</div>'
                : '';
            const body = renderEntryMeaningsHtml(item, cfg);
            if (!body)
                return '';
            return '<div class="word-sub-entry' + (isForms ? ' word-sub-forms' : '') + '">' + subHead + body + '</div>';
        }).filter(Boolean).join('');
        return '<div class="word-entry"><div class="expr">' + title + '</div><div class="word-sub-entries">' + subHtml + '</div></div>';
    }).join('');
    return '<section class="word-group"><h3>' + escHtml(group.name || group.id || '') + '</h3>' + entriesHtml + '</section>';
}
