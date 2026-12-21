import { t } from '../i18n.js';
import { bridge, mediaUrl } from '../state.js';
import { matchesKeybinding } from '../keybindings.js';
import { openNoteImageLightbox, renderRectsToSvg } from '../note-lightbox.js';
import {
  SAVE_DEBOUNCE_MS,
  SAVE_MAX_WAIT_MS,
  CODE_OPEN_REGEX,
  CODE_CLOSE_REGEX,
  serializeCodeFence,
  stripLeadingTabs,
  cleanText,
  formatTime,
  readBlobAsDataUrl,
  extractBlockText,
  renderInlineMathInto,
  expandInlineMathIn
} from './utils.js';
import { createCodeBlockTools } from './code-block.js';

export function createNotepadController({
  editor,
  tail,
  statusEl,
  toastEl,
  sourceWindowId = '',
  isPlainText = null,
  onDirtyChange = null,
  onSaved = null
}) {
  let rootDir = '';
  let notePath = '';
  let loaded = false;
  let dirty = false;
  let saveTimer = 0;
  let maxWaitTimer = 0;
  let editRevision = 0;
  let savedRevision = 0;
  let loadGeneration = 0;
  let inFlightSave = null;
  let saveDeferredByComposition = false;
  let lastSavedKey = '';
  let toastTimer = 0;
  let selectedImage = null;
  let selectedClose = null;
  let activeMathBlock = null;
  let lastFocusedTextBlock = null;
  let isComposing = false;

  // Block-grouped undo/redo history (similar to Obsidian / CodeMirror 6)
  const HISTORY_GROUP_DELAY = 500;
  const HISTORY_MAX_DEPTH = 150;
  let undoStack = [];
  let redoStack = [];
  let lastSnapshot = null;
  let currentGroup = null;
  let isApplyingHistory = false;
  let pendingInputKind = '';
  let pendingWasRange = false;

  function serializeDomForHistory() {
    const blocks = [];
    for (const child of editor.children) {
      const type = child.dataset.type;
      if (type === 'image') {
        const file = child.dataset.file || '';
        const path = child.dataset.path || '';
        const rects = Array.isArray(child._rects) ? child._rects.map((r) => ({ ...r })) : [];
        if (file) blocks.push({ type: 'image', file, path, rects });
      } else if (type === 'heading') {
        blocks.push({
          type: 'heading',
          level: Number(child.dataset.level) || 1,
          text: extractBlockText(child)
        });
      } else if (type === 'close') {
        blocks.push({
          type: 'close',
          level: Number(child.dataset.level) || 1
        });
      } else if (type === 'math') {
        blocks.push({
          type: 'math',
          text: child.dataset.tex || ''
        });
      } else if (type === 'code') {
        const input = child.querySelector('.np-code-input');
        blocks.push({
          type: 'code',
          text: input ? cleanText(input.value) : (child.dataset.code || ''),
          tabLevel: Number(child.dataset.tabLevel) || 0,
          lang: child.dataset.lang || ''
        });
      } else {
        blocks.push({
          type: 'text',
          text: extractBlockText(child)
        });
      }
    }
    return blocks;
  }

  function captureCaret() {
    const children = Array.from(editor.children);
    if (selectedImage) {
      const idx = children.indexOf(selectedImage);
      if (idx >= 0) return { selectedImageIndex: idx, blockIndex: idx, offset: 0 };
    }
    if (selectedClose) {
      const idx = children.indexOf(selectedClose);
      if (idx >= 0) return { selectedCloseIndex: idx, blockIndex: idx, offset: 0 };
    }
    const block = currentBlock();
    if (block) {
      const idx = children.indexOf(block);
      if (idx >= 0 && (block.dataset.type === 'text' || block.dataset.type === 'heading')) {
        return { blockIndex: idx, offset: getCaretOffsetIn(block) };
      }
      if (idx >= 0) return { blockIndex: idx, offset: 0 };
    }
    return { blockIndex: -1, offset: 0 };
  }

  function captureSnapshot() {
    const blocks = serializeDomForHistory();
    return {
      blocks,
      key: JSON.stringify(blocks),
      caret: captureCaret()
    };
  }

  function resetHistory() {
    undoStack = [];
    redoStack = [];
    currentGroup = null;
    pendingInputKind = '';
    pendingWasRange = false;
    lastSnapshot = captureSnapshot();
  }

  function pushUndoSnapshot(snap) {
    if (!snap) return;
    const top = undoStack[undoStack.length - 1];
    if (top && top.key === snap.key) return;
    undoStack.push(snap);
    if (undoStack.length > HISTORY_MAX_DEPTH) undoStack.shift();
    redoStack = [];
  }

  function restoreSnapshot(snap) {
    if (!snap) return;
    isApplyingHistory = true;
    try {
      renderBlocks(snap.blocks);
      const children = Array.from(editor.children);
      const c = snap.caret || {};
      if (typeof c.selectedImageIndex === 'number' && children[c.selectedImageIndex]?.dataset.type === 'image') {
        selectImageBlock(children[c.selectedImageIndex]);
      } else if (typeof c.selectedCloseIndex === 'number' && children[c.selectedCloseIndex]?.dataset.type === 'close') {
        selectCloseBlock(children[c.selectedCloseIndex]);
      } else if (typeof c.blockIndex === 'number' && c.blockIndex >= 0 && children[c.blockIndex]) {
        const target = children[c.blockIndex];
        if (target.dataset.type === 'text' || target.dataset.type === 'heading') {
          editor.focus({ preventScroll: true });
          placeCaretAtOffset(target, Math.max(0, c.offset || 0));
          target.scrollIntoView({ block: 'nearest' });
        } else {
          focusBlock(target, false);
        }
      }
      lastSnapshot = captureSnapshot();
      currentGroup = null;
      scheduleSave();
    } finally {
      isApplyingHistory = false;
    }
  }

  function performUndo() {
    if (!loaded || undoStack.length === 0) return false;
    const current = captureSnapshot();
    const prev = undoStack.pop();
    if (!prev) return false;
    if (!redoStack.length || redoStack[redoStack.length - 1].key !== current.key) {
      redoStack.push(current);
      if (redoStack.length > HISTORY_MAX_DEPTH) redoStack.shift();
    }
    restoreSnapshot(prev);
    return true;
  }

  function performRedo() {
    if (!loaded || redoStack.length === 0) return false;
    const current = captureSnapshot();
    const next = redoStack.pop();
    if (!next) return false;
    if (!undoStack.length || undoStack[undoStack.length - 1].key !== current.key) {
      undoStack.push(current);
      if (undoStack.length > HISTORY_MAX_DEPTH) undoStack.shift();
    }
    restoreSnapshot(next);
    return true;
  }

  function commitDiscreteEdit(fn) {
    if (isApplyingHistory) return fn();
    const before = lastSnapshot || captureSnapshot();
    const result = fn();
    const after = captureSnapshot();
    if (after.key !== before.key) {
      pushUndoSnapshot(before);
      lastSnapshot = after;
      currentGroup = null;
    }
    return result;
  }

  function classifyInputType(inputType) {
    const it = String(inputType || '');
    if (it === 'insertText' || it === 'insertCompositionText' || it === 'insertFromComposition' || it === 'insertLineBreak') {
      return 'insert';
    }
    if (
      it === 'deleteContentBackward'
      || it === 'deleteContentForward'
      || it.startsWith('deleteWord')
      || it.startsWith('deleteSoftLine')
      || it.startsWith('deleteHardLine')
    ) {
      return 'delete';
    }
    return 'other';
  }

  function recordTypingEdit(inputType, wasRange = false) {
    if (isApplyingHistory || !loaded) return;
    const after = captureSnapshot();
    const before = lastSnapshot;
    if (!before || after.key === before.key) return;

    const kind = classifyInputType(inputType);
    const now = Date.now();
    const caret = after.caret;
    const isIme = inputType === 'insertFromComposition' || inputType === 'insertCompositionText';
    const startNewGroup = !currentGroup
      || (now - currentGroup.time > HISTORY_GROUP_DELAY)
      || kind !== currentGroup.kind
      || kind === 'other'
      || wasRange
      || caret.blockIndex !== currentGroup.blockIndex
      || (!isIme && Math.abs(caret.offset - currentGroup.offset) > 2);

    if (startNewGroup) {
      pushUndoSnapshot(before);
    }
    lastSnapshot = after;
    currentGroup = kind === 'other'
      ? null
      : { kind, time: now, blockIndex: caret.blockIndex, offset: caret.offset };
  }

  function clearSaveTimers() {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = 0;
    }
    if (maxWaitTimer) {
      clearTimeout(maxWaitTimer);
      maxWaitTimer = 0;
    }
  }

  function showToast(message) {
    if (!toastEl) return;
    clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 2400);
  }

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text;
  }

  function setDirty(val) {
    dirty = val;
    if (onDirtyChange) onDirtyChange(dirty);
  }

  function createTextBlock(text = '', renderMath = false) {
    const div = document.createElement('div');
    div.className = 'np-block np-text';
    div.dataset.type = 'text';
    if (text) {
      div.textContent = text;
      if (renderMath) renderInlineMathInto(div);
    } else {
      div.appendChild(document.createElement('br'));
    }
    return div;
  }

  function createHeadingBlock(level, text = '') {
    const clamped = Math.min(6, Math.max(1, Number(level) || 1));
    const div = document.createElement('div');
    div.className = `np-block np-heading np-h${clamped}`;
    div.dataset.type = 'heading';
    div.dataset.level = String(clamped);
    if (text) {
      div.textContent = text;
    } else {
      div.appendChild(document.createElement('br'));
    }
    return div;
  }

  function createCloseBlock(level) {
    const clamped = Math.min(6, Math.max(1, Number(level) || 1));
    const div = document.createElement('div');
    div.className = 'np-block np-close';
    div.dataset.type = 'close';
    div.dataset.level = String(clamped);
    div.contentEditable = 'false';

    const label = document.createElement('span');
    label.className = 'np-close-label';
    label.textContent = '<'.repeat(clamped);

    const line = document.createElement('span');
    line.className = 'np-close-line';
    line.setAttribute('aria-hidden', 'true');

    div.append(label, line);
    return div;
  }

  function createMathBlock(tex = '') {
    const div = document.createElement('div');
    div.className = 'np-block np-math-block';
    div.dataset.type = 'math';
    div.dataset.tex = cleanText(tex).trim();
    div.contentEditable = 'false';
    renderMathBlockDisplay(div);
    return div;
  }

  function renderMathBlockDisplay(block) {
    const tex = block.dataset.tex || '';
    block.innerHTML = '';
    block.classList.remove('is-editing');
    block.contentEditable = 'false';
    const preview = document.createElement('div');
    preview.className = 'np-math-preview';
    if (window.katex) {
      try {
        window.katex.render(tex || `\\text{${t('notepad.emptyMath')}}`, preview, { displayMode: true, throwOnError: false });
      } catch {
        preview.textContent = `$$${tex}$$`;
      }
    } else {
      preview.textContent = `$$${tex}$$`;
    }
    block.appendChild(preview);
  }

  function openMathBlockEditor(block) {
    if (!block || block.dataset.type !== 'math') return;
    if (activeMathBlock && activeMathBlock !== block) {
      commitMathBlockEditor(activeMathBlock);
    }
    activeMathBlock = block;
    block.classList.add('is-editing');
    block.innerHTML = '';

    const textarea = document.createElement('textarea');
    textarea.className = 'np-math-input';
    textarea.value = block.dataset.tex || '';
    textarea.rows = Math.max(2, Math.min(8, textarea.value.split('\n').length + 1));
    textarea.placeholder = t('notepad.mathPlaceholder');

    const commit = () => commitMathBlockEditor(block);
    textarea.addEventListener('blur', commit);
    textarea.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        e.stopPropagation();
        commit();
      }
    });
    textarea.addEventListener('input', () => {
      block.dataset.tex = cleanText(textarea.value);
      textarea.rows = Math.max(2, Math.min(10, textarea.value.split('\n').length + 1));
      scheduleSave();
    });

    block.appendChild(textarea);
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }

  function commitMathBlockEditor(block) {
    if (!block || block.dataset.type !== 'math') return;
    const input = block.querySelector('.np-math-input');
    if (input) {
      block.dataset.tex = cleanText(input.value).trim();
    }
    if (activeMathBlock === block) activeMathBlock = null;
    if (!block.dataset.tex) {
      const replacement = createTextBlock('');
      block.replaceWith(replacement);
      scheduleSave();
      return;
    }
    renderMathBlockDisplay(block);
    scheduleSave();
  }

  const { createCodeBlock } = createCodeBlockTools({
    isComposing: () => isComposing,
    saveNowAsync: (...args) => saveNowAsync(...args),
    scheduleSave: () => scheduleSave(),
    ensureStructure: () => ensureStructure(),
    createTextBlock: (...args) => createTextBlock(...args),
    placeCaret: (...args) => placeCaret(...args),
    focusBlock: (...args) => focusBlock(...args),
    clearImageSelection: () => clearImageSelection(),
    clearCloseSelection: () => clearCloseSelection(),
    updateIndentGuides: () => updateIndentGuides()
  });

  function createImageBlock(file, fullPath, rects = []) {
    const figure = document.createElement('figure');
    figure.className = 'np-block np-image';
    figure.dataset.type = 'image';
    figure.dataset.file = file || '';
    figure.dataset.path = fullPath || '';
    figure.contentEditable = 'false';
    figure._rects = Array.isArray(rects) ? rects.map((r) => ({ ...r })) : [];

    const frame = document.createElement('div');
    frame.className = 'np-image-frame';

    const img = document.createElement('img');
    img.src = mediaUrl(fullPath);
    img.alt = '';
    img.draggable = false;
    img.dataset.file = file || '';
    img.dataset.path = fullPath || '';

    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'np-img-overlay');
    svg.setAttribute('viewBox', '0 0 1000 1000');
    svg.setAttribute('preserveAspectRatio', 'none');
    renderRectsToSvg(svg, figure._rects, { strokeScale: 0.85 });

    frame.append(img, svg);
    figure.appendChild(frame);
    return figure;
  }

  function clearImageSelection() {
    if (selectedImage) {
      selectedImage.classList.remove('selected');
      selectedImage = null;
    }
  }

  function clearCloseSelection() {
    if (selectedClose) {
      selectedClose.classList.remove('selected');
      selectedClose = null;
    }
  }

  function clearAllInSelection() {
    for (const el of editor.querySelectorAll('.in-selection')) {
      el.classList.remove('in-selection');
    }
  }

  function selectImageBlock(el) {
    if (selectedImage === el) return;
    clearImageSelection();
    clearCloseSelection();
    clearAllInSelection();
    if (el && el.dataset.type === 'image') {
      selectedImage = el;
      selectedImage.classList.add('selected');
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      editor.focus({ preventScroll: true });
    }
  }

  function selectCloseBlock(el) {
    if (selectedClose === el) return;
    clearImageSelection();
    clearCloseSelection();
    clearAllInSelection();
    if (el && el.dataset.type === 'close') {
      selectedClose = el;
      selectedClose.classList.add('selected');
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      editor.focus({ preventScroll: true });
    }
  }

  function placeCaret(el, atEnd = true) {
    if (!el) return;
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    if (el.childNodes.length === 1 && el.firstChild.nodeName === 'BR') {
      range.setStart(el, 0);
      range.collapse(true);
    } else {
      range.selectNodeContents(el);
      range.collapse(!atEnd);
    }
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function placeCaretAtOffset(el, charOffset) {
    if (!el) return;
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    let remaining = Math.max(0, charOffset);
    let placed = false;

    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const len = node.nodeValue ? node.nodeValue.length : 0;
      if (remaining <= len) {
        range.setStart(node, remaining);
        range.collapse(true);
        placed = true;
        break;
      }
      remaining -= len;
    }

    if (!placed) {
      if (el.childNodes.length === 1 && el.firstChild.nodeName === 'BR') {
        range.setStart(el, 0);
      } else {
        range.selectNodeContents(el);
      }
      range.collapse(false);
    }

    sel.removeAllRanges();
    sel.addRange(range);
  }

  function getCaretOffsetIn(block) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !block.contains(sel.anchorNode)) return 0;
    const range = sel.getRangeAt(0);
    const probe = document.createRange();
    probe.selectNodeContents(block);
    probe.setEnd(range.startContainer, range.startOffset);
    return cleanText(probe.toString()).length;
  }

  function currentBlock() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    let node = sel.anchorNode;
    if (!node || !editor.contains(node)) return null;
    if (node === editor) {
      const idx = Math.min(sel.anchorOffset, Math.max(0, editor.children.length - 1));
      return editor.children[idx] || null;
    }
    while (node && node.parentNode !== editor) {
      node = node.parentNode;
    }
    return node instanceof HTMLElement ? node : null;
  }

  function isAtomicBlock(el) {
    return !!(el && (el.dataset.type === 'image' || el.dataset.type === 'close' || el.dataset.type === 'math' || el.dataset.type === 'code'));
  }

  function isSelectableAtomic(el) {
    return !!(el && (el.dataset.type === 'image' || el.dataset.type === 'close'));
  }

  function isEmptyTextBlock(el) {
    return !!(el && el.dataset.type === 'text' && extractBlockText(el) === '');
  }

  function focusBlock(block, fromBottom = false) {
    if (!block || block.parentNode !== editor) return;
    if (block.dataset.type === 'image') {
      selectImageBlock(block);
      block.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (block.dataset.type === 'close') {
      selectCloseBlock(block);
      block.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (block.dataset.type === 'math') {
      clearImageSelection();
      clearCloseSelection();
      openMathBlockEditor(block);
      block.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (block.dataset.type === 'code') {
      clearImageSelection();
      clearCloseSelection();
      const input = block.querySelector('.np-code-input');
      if (input) {
        input.focus();
        const pos = fromBottom ? input.value.length : 0;
        input.setSelectionRange(pos, pos);
      }
      block.scrollIntoView({ block: 'nearest' });
      return;
    }
    clearImageSelection();
    clearCloseSelection();
    placeCaret(block, fromBottom);
    block.scrollIntoView({ block: 'nearest' });
  }

  function isCaretAtStartOf(block) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    if (!block.contains(range.startContainer)) return false;
    const probe = document.createRange();
    probe.selectNodeContents(block);
    probe.setEnd(range.startContainer, range.startOffset);
    return probe.toString().length === 0;
  }

  function isCaretAtEndOf(block) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    if (!block.contains(range.endContainer)) return false;
    const probe = document.createRange();
    probe.selectNodeContents(block);
    probe.setStart(range.endContainer, range.endOffset);
    return probe.toString().length === 0;
  }

  function isCaretOnEdgeVisualLine(block, edge) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
    if (isEmptyTextBlock(block)) return true;
    const range = sel.getRangeAt(0);
    if (!block.contains(range.startContainer)) return false;
    const rects = range.getClientRects();
    const caretRect = rects.length > 0 ? rects[0] : range.getBoundingClientRect();
    if (!caretRect || (caretRect.height === 0 && caretRect.top === 0)) {
      return edge === 'first' ? isCaretAtStartOf(block) : isCaretAtEndOf(block);
    }
    const blockRect = block.getBoundingClientRect();
    const lineH = parseFloat(getComputedStyle(block).lineHeight) || 26;
    if (edge === 'first') return (caretRect.top - blockRect.top) < lineH * 0.75;
    return (blockRect.bottom - caretRect.bottom) < lineH * 0.75;
  }

  function syncActiveTextBlockMath() {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const block = currentBlock();
    if (lastFocusedTextBlock === block && (!block || !block.querySelector('.np-math-inline'))) {
      return;
    }
    if (lastFocusedTextBlock && lastFocusedTextBlock !== block && lastFocusedTextBlock.parentNode === editor) {
      renderInlineMathInto(lastFocusedTextBlock);
    }
    if (block && block.dataset.type === 'text') {
      if (block.querySelector('.np-math-inline')) {
        const offset = getCaretOffsetIn(block);
        if (expandInlineMathIn(block)) {
          placeCaretAtOffset(block, offset);
        }
      }
      lastFocusedTextBlock = block;
    } else {
      lastFocusedTextBlock = null;
    }
  }

  function updateIndentGuides() {
    const children = Array.from(editor.children);
    const n = children.length;
    const infos = new Array(n);

    for (let i = 0; i < n; i++) {
      const el = children[i];
      if (el.dataset.type === 'text') {
        const raw = extractBlockText(el);
        const match = raw.match(/^\t+/);
        const tabs = match ? match[0].length : 0;
        const hasText = raw.trim().length > 0;
        if (tabs > 0) {
          el.dataset.tabLevel = String(tabs);
          el.style.setProperty('--tab-level', String(tabs));
        } else {
          delete el.dataset.tabLevel;
          el.style.removeProperty('--tab-level');
        }
        infos[i] = { isText: true, tabs, hasText, guides: [] };
      } else if (el.dataset.type === 'code') {
        const tabs = Number(el.dataset.tabLevel) || 0;
        if (tabs > 0) {
          el.style.setProperty('--tab-level', String(tabs));
        } else {
          el.style.removeProperty('--tab-level');
        }
        infos[i] = { isText: true, tabs, hasText: true, guides: [] };
      } else {
        infos[i] = { isText: false, tabs: 0, hasText: false, guides: [] };
      }
    }

    // Draw a vertical guide from line i to the next same-level sibling j
    // whenever there is at least one deeper non-empty text line between them.
    for (let i = 0; i < n; i++) {
      const info = infos[i];
      if (!info.isText || !info.hasText) continue;
      const baseLevel = info.tabs;
      let hasDeeperChild = false;
      for (let j = i + 1; j < n; j++) {
        const cur = infos[j];
        if (!cur.isText) break;
        if (!cur.hasText) continue;
        if (cur.tabs > baseLevel) {
          hasDeeperChild = true;
        } else if (cur.tabs === baseLevel) {
          if (hasDeeperChild) {
            const guideCol = baseLevel + 1;
            for (let k = i + 1; k < j; k++) {
              infos[k].guides.push(guideCol);
            }
          }
          break;
        } else {
          break;
        }
      }
    }

    for (let i = 0; i < n; i++) {
      const el = children[i];
      if (!infos[i].isText) continue;
      const guides = infos[i].guides;
      if (guides.length === 0) {
        el.style.removeProperty('background-image');
        el.style.removeProperty('background-position');
        el.style.removeProperty('background-size');
        el.style.removeProperty('background-repeat');
      } else {
        el.style.backgroundImage = guides.map(() => 'linear-gradient(var(--indent-guide), var(--indent-guide))').join(', ');
        el.style.backgroundPosition = guides.map((lvl) => `calc(${lvl - 1} * var(--tab-w) + 5px) 0`).join(', ');
        el.style.backgroundSize = guides.map(() => '1px 100%').join(', ');
        el.style.backgroundRepeat = 'no-repeat';
      }
    }
  }

  function ensureStructure() {
    const children = Array.from(editor.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = cleanText(child.nodeValue || '');
        editor.replaceChild(createTextBlock(text), child);
      } else if (child.nodeType === Node.ELEMENT_NODE && !child.classList.contains('np-block')) {
        const text = extractBlockText(child);
        editor.replaceChild(createTextBlock(text), child);
      }
    }

    if (editor.children.length === 0) {
      editor.appendChild(createTextBlock(''));
    } else {
      const last = editor.lastElementChild;
      if (isAtomicBlock(last)) {
        editor.appendChild(createTextBlock(''));
      }
    }
    updateIndentGuides();
    updateEmptyState();
  }

  function serializeDom() {
    const blocks = [];
    for (const child of editor.children) {
      const type = child.dataset.type;
      if (type === 'image') {
        const file = child.dataset.file || '';
        const path = child.dataset.path || '';
        if (file) blocks.push({ type: 'image', file, path });
      } else if (type === 'heading') {
        blocks.push({
          type: 'heading',
          level: Number(child.dataset.level) || 1,
          text: extractBlockText(child)
        });
      } else if (type === 'close') {
        blocks.push({
          type: 'close',
          level: Number(child.dataset.level) || 1
        });
      } else if (type === 'math') {
        blocks.push({
          type: 'math',
          text: child.dataset.tex || ''
        });
      } else if (type === 'code') {
        const input = child.querySelector('.np-code-input');
        blocks.push({
          type: 'code',
          text: input ? cleanText(input.value) : (child.dataset.code || ''),
          tabLevel: Number(child.dataset.tabLevel) || 0,
          lang: child.dataset.lang || ''
        });
      } else {
        blocks.push({
          type: 'text',
          text: extractBlockText(child)
        });
      }
    }

    if (blocks.length === 1 && blocks[0].type === 'text' && blocks[0].text === '') {
      return [];
    }
    return blocks;
  }

  function serializeForStorage(blocks) {
    const out = [];
    for (const block of blocks) {
      if (block.type === 'math') {
        out.push({ type: 'text', text: `$$\n${block.text || ''}\n$$` });
      } else if (block.type === 'code') {
        out.push({ type: 'text', text: serializeCodeFence(block.text || '', block.tabLevel || 0, block.lang || '') });
      } else {
        out.push(block);
      }
    }
    return out;
  }

  function updateEmptyState() {
    const blocks = serializeDom();
    const isEmpty = blocks.length === 0 || (blocks.length === 1 && blocks[0].type === 'text' && blocks[0].text === '');
    editor.classList.toggle('is-empty', isEmpty);
  }

  function renderBlocks(blocks) {
    clearImageSelection();
    clearCloseSelection();
    clearAllInSelection();
    activeMathBlock = null;
    lastFocusedTextBlock = null;
    editor.innerHTML = '';

    if (!Array.isArray(blocks) || blocks.length === 0) {
      editor.appendChild(createTextBlock(''));
      updateEmptyState();
      return;
    }

    for (const block of blocks) {
      if (!block) continue;
      if (block.type === 'heading') {
        editor.appendChild(createHeadingBlock(block.level || 1, block.text || ''));
      } else if (block.type === 'close') {
        editor.appendChild(createCloseBlock(block.level || 1));
      } else if (block.type === 'image') {
        if (block.file && block.path) {
          editor.appendChild(createImageBlock(block.file, block.path, block.rects));
        }
      } else if (block.type === 'math') {
        editor.appendChild(createMathBlock(block.text || ''));
      } else if (block.type === 'code') {
        editor.appendChild(createCodeBlock(block.text || '', {
          tabLevel: Number(block.tabLevel) || 0,
          lang: block.lang || ''
        }));
      } else {
        const lines = cleanText(block.text || '').split('\n');
        let inMath = false;
        let mathLines = [];
        let inCode = false;
        let codeTabs = 0;
        let codeLang = '';
        let codeOpenRaw = '';
        let codeRawLines = [];
        for (const line of lines) {
          if (inCode) {
            if (CODE_CLOSE_REGEX.test(line)) {
              const codeText = codeRawLines.map((cl) => stripLeadingTabs(cl, codeTabs)).join('\n');
              editor.appendChild(createCodeBlock(codeText, { tabLevel: codeTabs, lang: codeLang }));
              inCode = false;
              codeTabs = 0;
              codeLang = '';
              codeOpenRaw = '';
              codeRawLines = [];
            } else {
              codeRawLines.push(line);
            }
            continue;
          }
          if (!inMath) {
            const codeOpen = line.match(CODE_OPEN_REGEX);
            if (codeOpen) {
              inCode = true;
              codeTabs = codeOpen[1].length;
              codeLang = codeOpen[2] || '';
              codeOpenRaw = line;
              codeRawLines = [];
              continue;
            }
          }
          if (!inMath && line.trim() === '$$') {
            inMath = true;
            mathLines = [];
            continue;
          }
          if (inMath) {
            if (line.trim() === '$$') {
              editor.appendChild(createMathBlock(mathLines.join('\n')));
              inMath = false;
              mathLines = [];
            } else {
              mathLines.push(line);
            }
            continue;
          }
          const singleMath = line.match(/^\s*\$\$(.+)\$\$\s*$/);
          if (singleMath) {
            editor.appendChild(createMathBlock(singleMath[1]));
          } else {
            editor.appendChild(createTextBlock(line, true));
          }
        }
        if (inCode) {
          editor.appendChild(createTextBlock(codeOpenRaw, false));
          for (const cl of codeRawLines) editor.appendChild(createTextBlock(cl, false));
        }
        if (inMath) {
          editor.appendChild(createTextBlock('$$', false));
          for (const ml of mathLines) editor.appendChild(createTextBlock(ml, false));
        }
      }
    }

    ensureStructure();
  }

  function triggerAutosave() {
    if (!loaded || !notePath) return;
    if (isComposing) {
      saveDeferredByComposition = true;
      return;
    }
    saveNowAsync({ flushAll: false });
  }

  function armSaveTimers() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      triggerAutosave();
    }, SAVE_DEBOUNCE_MS);

    if (!maxWaitTimer) {
      maxWaitTimer = setTimeout(() => {
        maxWaitTimer = 0;
        triggerAutosave();
      }, SAVE_MAX_WAIT_MS);
    }
  }

  function scheduleSave() {
    if (!loaded || !notePath) return;
    editRevision++;
    setDirty(true);
    updateIndentGuides();
    updateEmptyState();
    if (!inFlightSave) setStatus(t('notepad.unsaved'));
    armSaveTimers();
  }

  async function saveNowAsync({ flushAll = true } = {}) {
    if (flushAll) {
      clearSaveTimers();
      saveDeferredByComposition = false;
    }
    if (!loaded || !rootDir || !notePath) return;

    if (inFlightSave) {
      await inFlightSave;
      if (flushAll && loaded && rootDir && notePath && (editRevision > savedRevision || dirty)) {
        await saveNowAsync({ flushAll: true });
      }
      return;
    }

    if (editRevision === savedRevision && !dirty) return;

    const gen = loadGeneration;
    const run = (async () => {
      while (loaded && rootDir && notePath && gen === loadGeneration && (editRevision > savedRevision || dirty)) {
        if (!flushAll && isComposing) {
          saveDeferredByComposition = true;
          return;
        }

        clearSaveTimers();
        const targetRevision = editRevision;
        const blocks = serializeForStorage(serializeDom());
        const contentKey = JSON.stringify(blocks);

        if (contentKey === lastSavedKey) {
          savedRevision = Math.max(savedRevision, targetRevision);
          if (editRevision === savedRevision) {
            setDirty(false);
            setStatus(t('notepad.savedAt', { time: formatTime() }));
            break;
          }
          if (!flushAll) {
            setStatus(t('notepad.unsaved'));
            armSaveTimers();
            break;
          }
          continue;
        }

        setStatus(t('notepad.saving'));
        try {
          const raw = await bridge.notepadSaveNote(JSON.stringify({
            rootDir,
            notePath,
            sourceWindowId,
            plainText: typeof isPlainText === 'function' ? !!isPlainText() : false,
            blocks
          }));
          if (gen !== loadGeneration) return;
          const res = JSON.parse(raw || '{}');
          if (res.ok) {
            lastSavedKey = contentKey;
            savedRevision = Math.max(savedRevision, targetRevision);
            if (onSaved) onSaved(res);
            if (editRevision === savedRevision) {
              setDirty(false);
              setStatus(t('notepad.savedAt', { time: formatTime() }));
              break;
            }
            setDirty(true);
            if (!flushAll) {
              setStatus(t('notepad.unsaved'));
              armSaveTimers();
              break;
            }
          } else {
            setDirty(true);
            setStatus(t('notepad.saveFailed'));
            break;
          }
        } catch {
          if (gen !== loadGeneration) return;
          setDirty(true);
          setStatus(t('notepad.saveFailed'));
          break;
        }
      }
    })();

    inFlightSave = run;
    try {
      await run;
    } finally {
      if (inFlightSave === run) inFlightSave = null;
    }
  }

  async function loadNote(newRootDir, newNotePath) {
    if ((dirty || inFlightSave) && notePath && (!samePath(notePath, newNotePath) || !samePath(rootDir, newRootDir))) {
      await saveNowAsync({ flushAll: true });
    }
    loadGeneration++;
    clearSaveTimers();
    saveDeferredByComposition = false;
    editRevision = 0;
    savedRevision = 0;
    lastSavedKey = '';
    rootDir = newRootDir || '';
    notePath = newNotePath || '';
    loaded = false;
    setDirty(false);

    if (!rootDir || !notePath) {
      renderBlocks([]);
      setStatus('');
      return { ok: false };
    }

    const gen = loadGeneration;
    setStatus(t('notepad.loading'));
    try {
      const raw = await bridge.notepadLoadNote(rootDir, notePath);
      if (gen !== loadGeneration) return { ok: false };
      const res = JSON.parse(raw || '{}');
      if (!res.ok) {
        renderBlocks([]);
        setStatus(t('notepad.loadFailed'));
        return res;
      }
      notePath = res.notePath || notePath;
      renderBlocks(Array.isArray(res.blocks) ? res.blocks : []);
      lastSavedKey = JSON.stringify(serializeForStorage(serializeDom()));
      loaded = true;
      setDirty(false);
      resetHistory();
      setStatus(t('notepad.saved'));
      return res;
    } catch {
      if (gen !== loadGeneration) return { ok: false };
      renderBlocks([]);
      setStatus(t('notepad.loadFailed'));
      return { ok: false };
    }
  }

  function maybeConvertHeading(block) {
    if (!block || block.dataset.type !== 'text') return false;
    const text = extractBlockText(block);
    const match = text.match(/^(>{1,6}) (.*)$/);
    if (!match) return false;

    const level = match[1].length;
    const rest = match[2];
    const heading = createHeadingBlock(level, rest);
    block.replaceWith(heading);
    placeCaret(heading, true);
    return true;
  }

  function maybeConvertClose(block) {
    if (!block || block.dataset.type !== 'text') return false;
    const text = extractBlockText(block);
    const match = text.match(/^\s*(<{1,6}) $/);
    if (!match) return false;

    const closeBlock = createCloseBlock(match[1].length);
    const next = createTextBlock('');
    block.replaceWith(closeBlock);
    closeBlock.after(next);
    ensureStructure();
    placeCaret(next, false);
    next.scrollIntoView({ block: 'nearest' });
    return true;
  }

  function maybeConvertSingleLineMath(block) {
    if (!block || block.dataset.type !== 'text') return false;
    const text = extractBlockText(block).trim();
    const match = text.match(/^\$\$(.+)\$\$$/);
    if (!match || !match[1].trim()) return false;
    const mathBlock = createMathBlock(match[1]);
    const next = createTextBlock('');
    block.replaceWith(mathBlock);
    mathBlock.after(next);
    ensureStructure();
    placeCaret(next, false);
    scheduleSave();
    return true;
  }

  function insertImageBlockAtCaret(file, fullPath) {
    commitDiscreteEdit(() => {
      const imgBlock = createImageBlock(file, fullPath);
      const block = currentBlock();

      if (block && block.parentNode === editor) {
        if (block.dataset.type === 'text' && extractBlockText(block) === '') {
          editor.replaceChild(imgBlock, block);
        } else {
          block.after(imgBlock);
        }
      } else {
        editor.appendChild(imgBlock);
      }

      let next = imgBlock.nextElementSibling;
      if (!next || isAtomicBlock(next)) {
        next = createTextBlock('');
        imgBlock.after(next);
      }

      clearImageSelection();
      clearCloseSelection();
      ensureStructure();
      placeCaret(next, false);
      next.scrollIntoView({ block: 'nearest' });
      scheduleSave();
    });
  }

  async function pasteImageFromClipboard(imageBlobs) {
    if (!rootDir || !notePath) return false;
    if (typeof isPlainText === 'function' && isPlainText()) return false;
    try {
      const raw = await bridge.notepadPasteImage(rootDir, notePath);
      const res = JSON.parse(raw || '{}');
      if (res.ok && res.file && res.path) {
        insertImageBlockAtCaret(res.file, res.path);
        return true;
      }
    } catch {
      // Fall back to WebView clipboard blobs below.
    }

    if (Array.isArray(imageBlobs) && imageBlobs.length > 0) {
      for (const blob of imageBlobs) {
        if (!blob) continue;
        try {
          const dataUrl = await readBlobAsDataUrl(blob);
          const raw = await bridge.notepadSaveImageData(rootDir, notePath, dataUrl);
          const res = JSON.parse(raw || '{}');
          if (res.ok && res.file && res.path) {
            insertImageBlockAtCaret(res.file, res.path);
            return true;
          }
        } catch {
          // Try next item.
        }
      }
    }
    return false;
  }

  function insertPlainTextAtCaret(rawText) {
    const text = cleanText(rawText);
    if (!text) return;

    const lines = text.split('\n');
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) {
      const last = editor.lastElementChild || createTextBlock('');
      if (!last.parentNode) editor.appendChild(last);
      placeCaret(last, true);
    }

    const activeSel = window.getSelection();
    if (!activeSel || activeSel.rangeCount === 0) return;

    const range = activeSel.getRangeAt(0);
    if (!range.collapsed) range.deleteContents();

    let block = currentBlock();
    if (!block || isAtomicBlock(block)) {
      block = createTextBlock('');
      editor.appendChild(block);
      placeCaret(block, false);
    }

    if (lines.length === 1) {
      const currentRange = activeSel.getRangeAt(0);
      if (block.childNodes.length === 1 && block.firstChild.nodeName === 'BR') {
        block.innerHTML = '';
        currentRange.setStart(block, 0);
        currentRange.collapse(true);
      }
      const textNode = document.createTextNode(lines[0]);
      currentRange.insertNode(textNode);
      currentRange.setStartAfter(textNode);
      currentRange.collapse(true);
      activeSel.removeAllRanges();
      activeSel.addRange(currentRange);
      if (!maybeConvertHeading(block)) maybeConvertSingleLineMath(block);
      scheduleSave();
      return;
    }

    const currentRange = activeSel.getRangeAt(0);
    const afterRange = document.createRange();
    afterRange.selectNodeContents(block);
    afterRange.setStart(currentRange.endContainer, currentRange.endOffset);
    const trailingText = cleanText(afterRange.toString());
    afterRange.deleteContents();

    const leadingText = extractBlockText(block);
    const firstLine = leadingText + lines[0];
    if (block.dataset.type === 'heading') {
      block.textContent = firstLine;
      if (!firstLine) block.appendChild(document.createElement('br'));
    } else {
      const headingMatch = firstLine.match(/^(>{1,6}) (.*)$/);
      if (headingMatch) {
        const h = createHeadingBlock(headingMatch[1].length, headingMatch[2]);
        editor.replaceChild(h, block);
        block = h;
      } else {
        block.textContent = firstLine;
        if (!firstLine) block.appendChild(document.createElement('br'));
      }
    }

    let cursorTarget = block;
    let inPasteCode = false;
    let pasteCodeTabs = 0;
    let pasteCodeLang = '';
    let pasteCodeOpenRaw = '';
    let pasteCodeLines = [];
    for (let i = 1; i < lines.length; i++) {
      const isLast = i === lines.length - 1;
      const lineText = isLast ? lines[i] + trailingText : lines[i];
      if (inPasteCode) {
        if (CODE_CLOSE_REGEX.test(lineText)) {
          const codeText = pasteCodeLines.map((cl) => stripLeadingTabs(cl, pasteCodeTabs)).join('\n');
          const codeBlock = createCodeBlock(codeText, { tabLevel: pasteCodeTabs, lang: pasteCodeLang });
          cursorTarget.after(codeBlock);
          cursorTarget = codeBlock;
          inPasteCode = false;
          pasteCodeTabs = 0;
          pasteCodeLang = '';
          pasteCodeOpenRaw = '';
          pasteCodeLines = [];
          continue;
        }
        pasteCodeLines.push(lineText);
        continue;
      }
      const codeOpen = lineText.match(CODE_OPEN_REGEX);
      if (codeOpen) {
        inPasteCode = true;
        pasteCodeTabs = codeOpen[1].length;
        pasteCodeLang = codeOpen[2] || '';
        pasteCodeOpenRaw = lineText;
        pasteCodeLines = [];
        continue;
      }
      const headingMatch = lineText.match(/^(>{1,6}) (.*)$/);
      const closeMatch = lineText.match(/^(<{1,6})\s*$/);
      let nextBlock;
      if (headingMatch) nextBlock = createHeadingBlock(headingMatch[1].length, headingMatch[2]);
      else if (closeMatch) nextBlock = createCloseBlock(closeMatch[1].length);
      else nextBlock = createTextBlock(lineText, true);
      cursorTarget.after(nextBlock);
      cursorTarget = nextBlock;
    }
    if (inPasteCode) {
      const openBlock = createTextBlock(pasteCodeOpenRaw, false);
      cursorTarget.after(openBlock);
      cursorTarget = openBlock;
      for (const cl of pasteCodeLines) {
        const b = createTextBlock(cl, false);
        cursorTarget.after(b);
        cursorTarget = b;
      }
    }

    ensureStructure();
    if (cursorTarget.dataset.type === 'close' || cursorTarget.dataset.type === 'code') {
      const after = cursorTarget.nextElementSibling || createTextBlock('');
      if (!after.parentNode) cursorTarget.after(after);
      placeCaret(after, false);
    } else {
      placeCaret(cursorTarget, true);
      cursorTarget.scrollIntoView({ block: 'nearest' });
    }
    scheduleSave();
  }

  function extractSelectionBlocks(fragment) {
    const blocks = [];
    let inlineBuf = '';

    function flushInline() {
      if (!inlineBuf) return;
      for (const line of inlineBuf.split('\n')) {
        blocks.push({ type: 'text', text: line });
      }
      inlineBuf = '';
    }

    function walkNode(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        inlineBuf += cleanText(node.nodeValue || '');
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.classList.contains('np-img-actions')) return;

      if (node.classList.contains('np-math-inline')) {
        inlineBuf += '$' + (node.dataset.tex || '') + '$';
        return;
      }

      if (node.dataset.type === 'math' || node.classList.contains('np-math-block')) {
        flushInline();
        blocks.push({ type: 'math', text: node.dataset.tex || '' });
        return;
      }

      if (node.dataset.type === 'code' || node.classList.contains('np-code-block')) {
        flushInline();
        const input = node.querySelector('.np-code-input');
        const code = input ? input.value : (node.dataset.code || '');
        blocks.push({
          type: 'code',
          text: cleanText(code),
          tabLevel: Number(node.dataset.tabLevel) || 0,
          lang: node.dataset.lang || ''
        });
        return;
      }

      if (node.dataset.type === 'close' || node.classList.contains('np-close')) {
        flushInline();
        blocks.push({
          type: 'close',
          level: Math.min(6, Math.max(1, Number(node.dataset.level) || 1))
        });
        return;
      }

      if (node.dataset.type === 'image' || node.classList.contains('np-image')) {
        const file = node.dataset.file || '';
        const fullPath = node.dataset.path || '';
        if (file || fullPath) {
          flushInline();
          blocks.push({ type: 'image', file, path: fullPath });
        }
        return;
      }

      if (node.tagName === 'IMG') {
        const file = node.dataset.file || '';
        const fullPath = node.dataset.path || '';
        if (file || fullPath) {
          flushInline();
          blocks.push({ type: 'image', file, path: fullPath });
        }
        return;
      }

      if (node.tagName === 'BR') {
        inlineBuf += '\n';
        return;
      }

      if (node.classList.contains('np-block')) {
        flushInline();
        if (node.dataset.type === 'heading') {
          blocks.push({
            type: 'heading',
            level: Math.min(6, Math.max(1, Number(node.dataset.level) || 1)),
            text: extractBlockText(node)
          });
        } else {
          blocks.push({ type: 'text', text: extractBlockText(node) });
        }
        return;
      }

      for (const child of node.childNodes) walkNode(child);
    }

    for (const child of fragment.childNodes) walkNode(child);
    flushInline();
    return blocks;
  }

  function createDomFromInternalBlock(b) {
    if (!b) return createTextBlock('');
    if (b.type === 'image') return createImageBlock(b.file || '', b.path || '', b.rects || []);
    if (b.type === 'heading') return createHeadingBlock(b.level || 1, b.text || '');
    if (b.type === 'close') return createCloseBlock(b.level || 1);
    if (b.type === 'math') return createMathBlock(b.text || '');
    if (b.type === 'code') return createCodeBlock(b.text || '', { tabLevel: b.tabLevel || 0, lang: b.lang || '' });
    return createTextBlock(b.text || '', true);
  }

  function insertInternalBlocksAtCaret(blocks) {
    if (!Array.isArray(blocks) || blocks.length === 0) return;

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !editor.contains(sel.anchorNode)) {
      const last = editor.lastElementChild || createTextBlock('');
      if (!last.parentNode) editor.appendChild(last);
      placeCaret(last, true);
    }

    const activeSel = window.getSelection();
    if (!activeSel || activeSel.rangeCount === 0) return;

    const range = activeSel.getRangeAt(0);
    if (!range.collapsed) range.deleteContents();

    let block = currentBlock();
    if (!block) {
      block = createTextBlock('');
      editor.appendChild(block);
      placeCaret(block, false);
    }

    let leadingText = '';
    let trailingText = '';
    const canSplitCurrent = block.dataset.type === 'text' || block.dataset.type === 'heading';
    if (canSplitCurrent) {
      const currentRange = activeSel.getRangeAt(0);
      const afterRange = document.createRange();
      afterRange.selectNodeContents(block);
      afterRange.setStart(currentRange.endContainer, currentRange.endOffset);
      trailingText = cleanText(afterRange.toString());
      afterRange.deleteContents();
      leadingText = extractBlockText(block);
    }

    let cursorTarget = block;
    let startIdx = 0;

    if (canSplitCurrent && blocks[0].type === 'text' && block.dataset.type === 'text') {
      const combinedFirst = leadingText + (blocks[0].text || '');
      block.textContent = combinedFirst;
      if (!combinedFirst) block.appendChild(document.createElement('br'));
      else renderInlineMathInto(block);
      startIdx = 1;
    } else if (canSplitCurrent && leadingText === '' && block.dataset.type === 'text') {
      const firstEl = createDomFromInternalBlock(blocks[0]);
      block.replaceWith(firstEl);
      cursorTarget = firstEl;
      startIdx = 1;
    } else if (canSplitCurrent && leadingText === '') {
      block.innerHTML = '';
      block.appendChild(document.createElement('br'));
    }

    for (let i = startIdx; i < blocks.length; i++) {
      const el = createDomFromInternalBlock(blocks[i]);
      cursorTarget.after(el);
      cursorTarget = el;
    }

    if (trailingText) {
      if (cursorTarget.dataset.type === 'text') {
        const merged = extractBlockText(cursorTarget) + trailingText;
        cursorTarget.textContent = merged;
        renderInlineMathInto(cursorTarget);
      } else {
        const tailBlock = createTextBlock(trailingText, true);
        cursorTarget.after(tailBlock);
        cursorTarget = tailBlock;
      }
    }

    ensureStructure();
    if (cursorTarget.dataset.type === 'text' || cursorTarget.dataset.type === 'heading') {
      placeCaret(cursorTarget, true);
      cursorTarget.scrollIntoView({ block: 'nearest' });
    } else {
      let after = cursorTarget.nextElementSibling;
      if (!after || (after.dataset.type !== 'text' && after.dataset.type !== 'heading')) {
        after = createTextBlock('');
        cursorTarget.after(after);
        ensureStructure();
      }
      placeCaret(after, false);
      after.scrollIntoView({ block: 'nearest' });
    }
    scheduleSave();
  }

  async function copyInternalPayload(blocks, imageCount) {
    if (!rootDir || !notePath || !Array.isArray(blocks) || blocks.length === 0) return;
    try {
      const raw = await bridge.notepadSetInternalClipboard(JSON.stringify({ rootDir, notePath, blocks }));
      const res = JSON.parse(raw || '{}');
      if (res.ok) {
        const n = typeof res.imageCount === 'number' ? res.imageCount : imageCount;
        showToast(t('notepad.copiedInternal', { n }));
      } else {
        showToast(t('notepad.copyFailed'));
      }
    } catch {
      showToast(t('notepad.copyFailed'));
    }
  }

  async function pasteInternalClipboard() {
    if (!rootDir || !notePath) return false;
    try {
      const raw = await bridge.notepadPasteInternalClipboard(rootDir, notePath);
      const res = JSON.parse(raw || '{}');
      if (res.ok && Array.isArray(res.blocks) && res.blocks.length > 0) {
        commitDiscreteEdit(() => insertInternalBlocksAtCaret(res.blocks));
        return true;
      }
    } catch {
      // Fall back to system clipboard paste.
    }
    return false;
  }

  function extractSelectionPayload(fragment) {
    const images = [];
    const pieces = [];

    function walkNode(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        pieces.push(cleanText(node.nodeValue || ''));
        return;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.classList.contains('np-img-actions')) return;

      if (node.classList.contains('np-math-inline')) {
        pieces.push('$' + (node.dataset.tex || '') + '$');
        return;
      }

      if (node.dataset.type === 'math' || node.classList.contains('np-math-block')) {
        if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');
        pieces.push(`$$\n${node.dataset.tex || ''}\n$$\n`);
        return;
      }

      if (node.dataset.type === 'code' || node.classList.contains('np-code-block')) {
        if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');
        const input = node.querySelector('.np-code-input');
        const code = input ? input.value : (node.dataset.code || '');
        pieces.push(serializeCodeFence(code, Number(node.dataset.tabLevel) || 0, node.dataset.lang || '') + '\n');
        return;
      }

      if (node.dataset.type === 'close' || node.classList.contains('np-close')) {
        if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');
        const level = Math.min(6, Math.max(1, Number(node.dataset.level) || 1));
        pieces.push('<'.repeat(level) + '\n');
        return;
      }

      if (node.dataset.type === 'image' || node.classList.contains('np-image')) {
        const src = node.dataset.file || node.dataset.path || '';
        if (src) {
          if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) {
            pieces.push('\n');
          }
          images.push(src);
          pieces.push(`picture-${images.length}\n`);
        }
        return;
      }

      if (node.tagName === 'IMG') {
        const src = node.dataset.file || node.dataset.path || '';
        if (src) {
          if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) {
            pieces.push('\n');
          }
          images.push(src);
          pieces.push(`picture-${images.length}\n`);
        }
        return;
      }

      if (node.tagName === 'BR') {
        pieces.push('\n');
        return;
      }

      if (node.classList.contains('np-block')) {
        if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) {
          pieces.push('\n');
        }
        if (node.dataset.type === 'heading') {
          const level = Math.min(6, Math.max(1, Number(node.dataset.level) || 1));
          pieces.push('>'.repeat(level) + ' ' + extractBlockText(node));
        } else {
          pieces.push(extractBlockText(node));
        }
        pieces.push('\n');
        return;
      }

      for (const child of node.childNodes) walkNode(child);
    }

    for (const child of fragment.childNodes) walkNode(child);
    return { text: pieces.join('').replace(/\n+$/, ''), images };
  }

  function buildAllPayload() {
    const blocks = serializeDom();
    const images = [];
    const lines = [];

    for (const block of blocks) {
      if (block.type === 'image') {
        images.push(block.file || block.path);
        lines.push(`picture-${images.length}`);
      } else if (block.type === 'heading') {
        const level = Math.min(6, Math.max(1, Number(block.level) || 1));
        lines.push('>'.repeat(level) + ' ' + (block.text || ''));
      } else if (block.type === 'close') {
        const level = Math.min(6, Math.max(1, Number(block.level) || 1));
        lines.push('<'.repeat(level));
      } else if (block.type === 'math') {
        lines.push(`$$\n${block.text || ''}\n$$`);
      } else if (block.type === 'code') {
        lines.push(serializeCodeFence(block.text || '', block.tabLevel || 0, block.lang || ''));
      } else {
        lines.push(block.text || '');
      }
    }

    return { text: lines.join('\n'), images };
  }

  async function copySingleImage(fileOrPath) {
    if (!fileOrPath || !rootDir || !notePath) return;
    try {
      const raw = await bridge.notepadCopyImage(rootDir, notePath, fileOrPath);
      const res = JSON.parse(raw || '{}');
      if (res.ok) showToast(t('notepad.copiedBitmap'));
      else showToast(t('notepad.copyImgFailed'));
    } catch {
      showToast(t('notepad.copyImgFailed'));
    }
  }

  async function copyMixedPayload(text, images) {
    if (!rootDir || !notePath) return;
    if (images.length === 1 && text.trim() === 'picture-1') {
      await copySingleImage(images[0]);
      return;
    }

    let progressTimer = 0;
    if (images.length > 0) {
      progressTimer = setTimeout(() => {
        showToast(t('notepad.copyingMixed', { n: images.length }));
      }, 260);
    }

    try {
      const raw = await bridge.notepadCopyMixed(JSON.stringify({ rootDir, notePath, text, images }));
      clearTimeout(progressTimer);
      const res = JSON.parse(raw || '{}');
      if (res.ok) {
        const imgCount = typeof res.imageCount === 'number' ? res.imageCount : images.length;
        if (imgCount > 0 && text.length > 0) {
          showToast(t('notepad.copiedTextAndImages', { n: imgCount }));
        } else if (imgCount > 1) {
          showToast(t('notepad.copiedImages', { n: imgCount }));
        } else {
          showToast(t('notepad.copiedText'));
        }
      } else {
        showToast(t('notepad.copyFailed'));
      }
    } catch {
      clearTimeout(progressTimer);
      showToast(t('notepad.copyFailed'));
    }
  }

  function deleteBlockAndFocus(block, preferPrev = false) {
    if (!block) return;
    commitDiscreteEdit(() => {
      const prev = block.previousElementSibling;
      const next = block.nextElementSibling;
      const focusTarget = preferPrev ? (prev || next) : (next || prev);
      if (selectedImage === block) clearImageSelection();
      if (selectedClose === block) clearCloseSelection();
      block.remove();
      ensureStructure();
      const target = focusTarget && focusTarget.parentNode === editor
        ? focusTarget
        : editor.lastElementChild;
      if (target) {
        focusBlock(target, preferPrev);
      }
      scheduleSave();
    });
  }

  function deleteActiveRangeSelection(savedRange = null) {
    const sel = window.getSelection();
    if (!sel) return false;
    if (savedRange) {
      try {
        sel.removeAllRanges();
        sel.addRange(savedRange);
      } catch {
        return false;
      }
    }
    if (sel.rangeCount === 0 || sel.isCollapsed) return false;
    return commitDiscreteEdit(() => {
      if (deleteRangeSelection()) return true;
      const range = sel.getRangeAt(0);
      if (!editor.contains(range.startContainer) && !editor.contains(range.endContainer)) return false;
      range.deleteContents();
      const block = currentBlock();
      if (block && (block.dataset.type === 'text' || block.dataset.type === 'heading') && extractBlockText(block) === '') {
        block.innerHTML = '';
        block.appendChild(document.createElement('br'));
        placeCaret(block, false);
      }
      ensureStructure();
      updateVisualSelectionHighlights();
      scheduleSave();
      return true;
    });
  }

  async function copyPlainTextToClipboard(text) {
    if (!text) return;
    try {
      if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        return;
      }
    } catch {
      // Fallback below.
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    } catch {
      // Ignore fallback failure.
    }
  }

  function updateVisualSelectionHighlights() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !editor.contains(sel.anchorNode)) {
      clearAllInSelection();
      return;
    }
    clearImageSelection();
    clearCloseSelection();
    const range = sel.getRangeAt(0);
    for (const img of editor.querySelectorAll('.np-image')) {
      let inside = false;
      try {
        inside = range.intersectsNode(img);
      } catch {
        inside = false;
      }
      img.classList.toggle('in-selection', inside);
    }
  }

  function handleTabIndent(shiftKey) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);

    const blocks = [];
    for (const child of editor.children) {
      if (child.dataset.type === 'text' && range.intersectsNode(child)) {
        blocks.push(child);
      }
    }

    if (blocks.length > 1 || (!range.collapsed && blocks.length === 1)) {
      for (const b of blocks) {
        const text = extractBlockText(b);
        if (shiftKey) {
          const next = text.startsWith('\t') ? text.slice(1) : text.replace(/^ {1,4}/, '');
          b.textContent = next;
          if (!next) b.appendChild(document.createElement('br'));
        } else {
          b.textContent = '\t' + text;
        }
      }
      scheduleSave();
      return;
    }

    const block = currentBlock();
    if (!block || block.dataset.type !== 'text') return;

    if (shiftKey) {
      const offset = getCaretOffsetIn(block);
      const text = extractBlockText(block);
      let removed = 0;
      let next = text;
      if (text.startsWith('\t')) {
        next = text.slice(1);
        removed = 1;
      } else {
        const m = text.match(/^ {1,4}/);
        if (m) {
          next = text.slice(m[0].length);
          removed = m[0].length;
        }
      }
      if (removed > 0) {
        block.textContent = next;
        if (!next) block.appendChild(document.createElement('br'));
        placeCaretAtOffset(block, Math.max(0, offset - removed));
        scheduleSave();
      }
      return;
    }

    if (!range.collapsed) range.deleteContents();
    if (block.childNodes.length === 1 && block.firstChild.nodeName === 'BR') {
      block.innerHTML = '';
      range.setStart(block, 0);
      range.collapse(true);
    }
    const tabNode = document.createTextNode('\t');
    range.insertNode(tabNode);
    range.setStartAfter(tabNode);
    range.collapse(true);
    sel.removeAllRanges();
    sel.addRange(range);
    scheduleSave();
  }

  function deleteRangeSelection() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return false;

    const rawRange = sel.getRangeAt(0);
    if (!editor.contains(rawRange.startContainer) && !editor.contains(rawRange.endContainer)) {
      return false;
    }

    const range = rawRange.cloneRange();
    if (!editor.contains(range.startContainer)) range.setStart(editor, 0);
    if (!editor.contains(range.endContainer)) range.setEnd(editor, editor.childNodes.length);

    let needsCustomDelete = range.startContainer === editor || range.endContainer === editor;
    if (!needsCustomDelete) {
      for (const child of editor.children) {
        if (isAtomicBlock(child)) {
          try {
            if (range.intersectsNode(child)) {
              needsCustomDelete = true;
              break;
            }
          } catch {
            // Ignore detached/invalid range checks.
          }
        }
      }
    }
    if (!needsCustomDelete) return false;

    const blockOf = (node) => {
      if (!node || node === editor || !editor.contains(node)) return null;
      let cur = node;
      while (cur && cur.parentNode !== editor) cur = cur.parentNode;
      return cur instanceof HTMLElement ? cur : null;
    };

    const startAtomic = blockOf(range.startContainer);
    if (startAtomic && isAtomicBlock(startAtomic)) range.setStartBefore(startAtomic);
    const endAtomic = blockOf(range.endContainer);
    if (endAtomic && isAtomicBlock(endAtomic)) range.setEndAfter(endAtomic);

    const startBlock = blockOf(range.startContainer);
    const endBlock = blockOf(range.endContainer);
    const isEditableBlock = (el) => !!(el && (el.dataset.type === 'text' || el.dataset.type === 'heading'));

    let prevSibling = null;
    if (range.startContainer === editor && range.startOffset > 0) {
      prevSibling = editor.childNodes[range.startOffset - 1] || null;
    }

    let prefixLen = 0;
    if (isEditableBlock(startBlock)) {
      const probe = document.createRange();
      probe.selectNodeContents(startBlock);
      probe.setEnd(range.startContainer, range.startOffset);
      prefixLen = cleanText(probe.toString()).length;
    }

    range.deleteContents();

    if (
      startBlock
      && endBlock
      && startBlock !== endBlock
      && startBlock.parentNode === editor
      && endBlock.parentNode === editor
      && isEditableBlock(startBlock)
      && isEditableBlock(endBlock)
    ) {
      const merged = extractBlockText(startBlock) + extractBlockText(endBlock);
      startBlock.textContent = merged;
      if (!merged) startBlock.appendChild(document.createElement('br'));
      endBlock.remove();
      ensureStructure();
      placeCaretAtOffset(startBlock, prefixLen);
    } else if (startBlock && startBlock.parentNode === editor && isEditableBlock(startBlock)) {
      if (extractBlockText(startBlock) === '') {
        startBlock.innerHTML = '';
        startBlock.appendChild(document.createElement('br'));
      }
      ensureStructure();
      placeCaretAtOffset(startBlock, prefixLen);
    } else if (endBlock && endBlock.parentNode === editor && isEditableBlock(endBlock)) {
      if (extractBlockText(endBlock) === '') {
        endBlock.innerHTML = '';
        endBlock.appendChild(document.createElement('br'));
      }
      ensureStructure();
      placeCaret(endBlock, false);
    } else {
      ensureStructure();
      let target = editor.firstElementChild;
      if (prevSibling && prevSibling.parentNode === editor) {
        target = prevSibling.nextElementSibling || prevSibling;
      }
      if (target) focusBlock(target, false);
    }

    clearImageSelection();
    clearCloseSelection();
    clearAllInSelection();
    scheduleSave();
    return true;
  }

  function handleEnterInBlock(block) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;

    if (block.dataset.type === 'heading') {
      const range = sel.getRangeAt(0);
      if (range.collapsed && isCaretAtStartOf(block) && extractBlockText(block) !== '') {
        const blank = createTextBlock('');
        block.before(blank);
        placeCaret(block, false);
        block.scrollIntoView({ block: 'nearest' });
        scheduleSave();
        return;
      }
      if (!range.collapsed) range.deleteContents();
      const after = document.createRange();
      after.selectNodeContents(block);
      after.setStart(range.endContainer, range.endOffset);
      const trailing = cleanText(after.toString());
      after.deleteContents();
      if (extractBlockText(block) === '') {
        block.innerHTML = '';
        block.appendChild(document.createElement('br'));
      }
      const next = createTextBlock(trailing);
      block.after(next);
      placeCaret(next, false);
      next.scrollIntoView({ block: 'nearest' });
      scheduleSave();
      return;
    }

    if (block.dataset.type === 'text') {
      const fullText = extractBlockText(block);
      const closeMatch = fullText.trim().match(/^(<{1,6})$/);
      if (closeMatch) {
        const closeBlock = createCloseBlock(closeMatch[1].length);
        const next = createTextBlock('');
        block.replaceWith(closeBlock);
        closeBlock.after(next);
        ensureStructure();
        placeCaret(next, false);
        next.scrollIntoView({ block: 'nearest' });
        scheduleSave();
        return;
      }

      if (fullText.trim() === '$$') {
        const mathBlock = createMathBlock('');
        block.replaceWith(mathBlock);
        ensureStructure();
        openMathBlockEditor(mathBlock);
        scheduleSave();
        return;
      }

      const codeFenceMatch = fullText.match(CODE_OPEN_REGEX);
      if (codeFenceMatch) {
        const fenceTabs = codeFenceMatch[1].length;
        const fenceLang = codeFenceMatch[2] || '';

        // If this is a plain closing ``` and there is a preceding open ``` text line, wrap the lines in between.
        if (!fenceLang) {
          let probe = block.previousElementSibling;
          const between = [];
          let opener = null;
          let openerMatch = null;
          while (probe && probe.dataset.type === 'text') {
            const pText = extractBlockText(probe);
            const pMatch = pText.match(CODE_OPEN_REGEX);
            if (pMatch) {
              opener = probe;
              openerMatch = pMatch;
              break;
            }
            between.unshift(pText);
            probe = probe.previousElementSibling;
          }
          if (opener && openerMatch) {
            const openTabs = openerMatch[1].length;
            const openLang = openerMatch[2] || '';
            const codeText = between.map((l) => stripLeadingTabs(l, openTabs)).join('\n');
            const codeBlock = createCodeBlock(codeText, { tabLevel: openTabs, lang: openLang });
            let cur = opener.nextElementSibling;
            while (cur && cur !== block) {
              const nextEl = cur.nextElementSibling;
              cur.remove();
              cur = nextEl;
            }
            opener.replaceWith(codeBlock);
            const afterText = createTextBlock('\t'.repeat(openTabs));
            block.replaceWith(afterText);
            ensureStructure();
            placeCaret(afterText, true);
            afterText.scrollIntoView({ block: 'nearest' });
            scheduleSave();
            return;
          }
        }

        const codeBlock = createCodeBlock('', { tabLevel: fenceTabs, lang: fenceLang });
        block.replaceWith(codeBlock);
        ensureStructure();
        focusBlock(codeBlock, false);
        scheduleSave();
        return;
      }

      const range = sel.getRangeAt(0);
      if (!range.collapsed) range.deleteContents();
      const after = document.createRange();
      after.selectNodeContents(block);
      after.setStart(range.endContainer, range.endOffset);
      const trailing = cleanText(after.toString());
      after.deleteContents();

      const leading = extractBlockText(block);
      if (leading === '') {
        block.innerHTML = '';
        block.appendChild(document.createElement('br'));
      }

      const indent = (leading.match(/^[\t ]*/) || [''])[0];
      const next = createTextBlock(indent + trailing);
      block.after(next);
      placeCaretAtOffset(next, indent.length);
      next.scrollIntoView({ block: 'nearest' });
      scheduleSave();
    }
  }

  function handleEditorInput(inputType = '', wasRange = false) {
    clearImageSelection();
    clearCloseSelection();
    clearAllInSelection();
    ensureStructure();
    const block = currentBlock();
    if (block && block.dataset.type === 'text') {
      if (!maybeConvertHeading(block) && !maybeConvertClose(block)) {
        maybeConvertSingleLineMath(block);
      }
    }
    recordTypingEdit(inputType, wasRange);
    scheduleSave();
  }

  function bind() {
    editor.addEventListener('beforeinput', (event) => {
      if (event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input')) return;
      pendingInputKind = event.inputType || '';
      const sel = window.getSelection();
      pendingWasRange = !!(sel && !sel.isCollapsed);
    });
    editor.addEventListener('compositionstart', () => {
      isComposing = true;
    });
    editor.addEventListener('compositionupdate', () => {
      if (loaded && notePath && !inFlightSave) setStatus(t('notepad.unsaved'));
    });
    editor.addEventListener('compositionend', () => {
      isComposing = false;
      const shouldFlush = saveDeferredByComposition;
      saveDeferredByComposition = false;
      handleEditorInput('insertFromComposition', pendingWasRange);
      pendingInputKind = '';
      pendingWasRange = false;
      if (shouldFlush) saveNowAsync({ flushAll: false });
    });

    editor.addEventListener('input', (event) => {
      if (event.target instanceof Element && event.target.closest('.np-code-block, .np-math-block')) return;
      if (isComposing || event.isComposing) return;
      const inputType = event.inputType || pendingInputKind;
      const wasRange = pendingWasRange;
      pendingInputKind = '';
      pendingWasRange = false;
      handleEditorInput(inputType, wasRange);
    });

    editor.addEventListener('click', (event) => {
      const figure = event.target.closest('.np-image');
      if (figure) {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
        event.preventDefault();
        selectImageBlock(figure);
        return;
      }

      const closeEl = event.target.closest('.np-close');
      if (closeEl) {
        event.preventDefault();
        selectCloseBlock(closeEl);
        return;
      }

      const mathBlock = event.target.closest('.np-math-block');
      if (mathBlock) {
        if (!mathBlock.classList.contains('is-editing')) {
          event.preventDefault();
          openMathBlockEditor(mathBlock);
        }
        return;
      }

      clearImageSelection();
      clearCloseSelection();
      setTimeout(syncActiveTextBlockMath, 0);
    });

    editor.addEventListener('dblclick', (event) => {
      const figure = event.target.closest('.np-image');
      if (!figure || !rootDir || !notePath) return;
      event.preventDefault();
      event.stopPropagation();
      const svg = figure.querySelector('.np-img-overlay');
      openNoteImageLightbox({
        rootDir,
        notePath,
        file: figure.dataset.file || '',
        fullPath: figure.dataset.path || '',
        rects: figure._rects || [],
        onChange: (nextRects) => {
          figure._rects = nextRects;
          renderRectsToSvg(svg, nextRects, { strokeScale: 0.85 });
        }
      });
    });

    editor.addEventListener('focusout', () => {
      setTimeout(() => {
        if (!editor.contains(document.activeElement) && lastFocusedTextBlock && lastFocusedTextBlock.parentNode === editor) {
          renderInlineMathInto(lastFocusedTextBlock);
          lastFocusedTextBlock = null;
        }
      }, 0);
    });

    document.addEventListener('selectionchange', () => {
      if (!editor.contains(document.activeElement) && document.activeElement !== editor) return;
      updateVisualSelectionHighlights();
      syncActiveTextBlockMath();
    });

    editor.addEventListener('keydown', (event) => {
      if (isComposing || event.isComposing || event.keyCode === 229) return;

      if (matchesKeybinding(event, 'notepadSave')) {
        event.preventDefault();
        saveNowAsync({ flushAll: true });
        return;
      }

      // Block-grouped Undo / Redo (ignore native code/math inputs)
      if ((event.ctrlKey || event.metaKey) && !event.altKey) {
        const inInnerInput = event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input');
        const lower = String(event.key || '').toLowerCase();
        if (!inInnerInput && lower === 'z' && !event.shiftKey) {
          event.preventDefault();
          performUndo();
          return;
        }
        if (!inInnerInput && ((lower === 'z' && event.shiftKey) || (lower === 'y' && !event.shiftKey))) {
          event.preventDefault();
          performRedo();
          return;
        }
      }

      if (matchesKeybinding(event, 'notepadSelectAll')) {
        event.preventDefault();
        event.stopPropagation();
        clearImageSelection();
        clearCloseSelection();
        const sel = window.getSelection();
        if (sel) {
          const range = document.createRange();
          range.selectNodeContents(editor);
          sel.removeAllRanges();
          sel.addRange(range);
        }
        updateVisualSelectionHighlights();
        return;
      }

      const selectedAtomic = selectedImage || selectedClose;
      if (selectedAtomic) {
        if (selectedImage && matchesKeybinding(event, 'notepadCopy')) {
          event.preventDefault();
          copySingleImage(selectedImage.dataset.file || selectedImage.dataset.path);
          return;
        }
        if (event.key === 'Backspace' || event.key === 'Delete') {
          event.preventDefault();
          deleteBlockAndFocus(selectedAtomic, event.key === 'Backspace');
          return;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          const blank = createTextBlock('');
          if (event.shiftKey) selectedAtomic.after(blank);
          else selectedAtomic.before(blank);
          ensureStructure();
          focusBlock(blank, false);
          scheduleSave();
          return;
        }
        if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
          event.preventDefault();
          const next = selectedAtomic.nextElementSibling;
          if (next) focusBlock(next, false);
          return;
        }
        if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
          event.preventDefault();
          const prev = selectedAtomic.previousElementSibling;
          if (prev) focusBlock(prev, true);
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          clearImageSelection();
          clearCloseSelection();
          return;
        }
      }

      if (matchesKeybinding(event, 'notepadIndent') || matchesKeybinding(event, 'notepadOutdent')) {
        event.preventDefault();
        commitDiscreteEdit(() => handleTabIndent(matchesKeybinding(event, 'notepadOutdent')));
        return;
      }

      if ((event.key === 'Backspace' || event.key === 'Delete') && !event.ctrlKey && !event.altKey && !event.metaKey) {
        if (!(event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input'))) {
          const hadRange = deleteActiveRangeSelection();
          if (hadRange) {
            event.preventDefault();
            return;
          }
        }
      }

      const block = currentBlock();
      if (!block) return;

      if (matchesKeybinding(event, 'notepadHome')) {
        if (block.dataset.type === 'text') {
          const text = extractBlockText(block);
          const indentMatch = text.match(/^[\t ]+/);
          if (indentMatch) {
            event.preventDefault();
            const indentLen = indentMatch[0].length;
            const offset = getCaretOffsetIn(block);
            placeCaretAtOffset(block, offset === indentLen ? 0 : indentLen);
            return;
          }
        }
      }

      const noMod = !event.ctrlKey && !event.altKey && !event.metaKey && !event.shiftKey;
      const selNow = window.getSelection();
      const collapsed = !!(selNow && selNow.isCollapsed);

      if (noMod && collapsed) {
        if (event.key === 'ArrowRight' && isCaretAtEndOf(block)) {
          const next = block.nextElementSibling;
          if (isSelectableAtomic(next) || next?.dataset.type === 'code') {
            event.preventDefault();
            focusBlock(next, false);
            return;
          }
        }
        if (event.key === 'ArrowLeft' && isCaretAtStartOf(block)) {
          const prev = block.previousElementSibling;
          if (isSelectableAtomic(prev) || prev?.dataset.type === 'code') {
            event.preventDefault();
            focusBlock(prev, true);
            return;
          }
        }
        if (event.key === 'ArrowDown' && isCaretOnEdgeVisualLine(block, 'last')) {
          const next = block.nextElementSibling;
          if (isSelectableAtomic(next) || next?.dataset.type === 'code') {
            event.preventDefault();
            focusBlock(next, false);
            return;
          }
        }
        if (event.key === 'ArrowUp' && isCaretOnEdgeVisualLine(block, 'first')) {
          const prev = block.previousElementSibling;
          if (isSelectableAtomic(prev) || prev?.dataset.type === 'code') {
            event.preventDefault();
            focusBlock(prev, true);
            return;
          }
        }
      }

      if (event.key === 'Delete' && noMod && collapsed && isCaretAtEndOf(block)) {
        const next = block.nextElementSibling;
        if (isEmptyTextBlock(block) && next) {
          event.preventDefault();
          block.remove();
          ensureStructure();
          focusBlock(next, false);
          scheduleSave();
          return;
        }
        if (isSelectableAtomic(next)) {
          event.preventDefault();
          focusBlock(next, false);
          return;
        }
      }

      if (event.key === 'Enter' && !event.ctrlKey && !event.altKey && !event.metaKey) {
        if (block.dataset.type === 'heading' || block.dataset.type === 'text') {
          event.preventDefault();
          commitDiscreteEdit(() => handleEnterInBlock(block));
          return;
        }
      }

      if (event.key === 'Backspace' && noMod && collapsed) {
        if (block.dataset.type === 'text') {
          const text = extractBlockText(block);
          const offset = getCaretOffsetIn(block);
          if (offset > 0 && /^[\t ]+$/.test(text.slice(0, offset)) && text.length === offset) {
            if (text.endsWith('\t')) {
              event.preventDefault();
              const next = text.slice(0, -1);
              block.textContent = next;
              if (!next) block.appendChild(document.createElement('br'));
              placeCaretAtOffset(block, next.length);
              scheduleSave();
              return;
            }
          }
        }

        if (isCaretAtStartOf(block)) {
          if (block.dataset.type === 'heading') {
            event.preventDefault();
            const text = extractBlockText(block);
            const plain = createTextBlock(text);
            block.replaceWith(plain);
            placeCaret(plain, false);
            scheduleSave();
            return;
          }

          const prev = block.previousElementSibling;
          if (isEmptyTextBlock(block) && prev) {
            event.preventDefault();
            if (!block.nextElementSibling && isAtomicBlock(prev)) {
              focusBlock(prev, true);
            } else {
              block.remove();
              ensureStructure();
              focusBlock(prev, true);
              scheduleSave();
            }
            return;
          }
          if (isSelectableAtomic(prev)) {
            event.preventDefault();
            focusBlock(prev, true);
            return;
          }
        }
      }
    });

    editor.addEventListener('paste', async (event) => {
      if (event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input')) return;
      event.preventDefault();
      clearImageSelection();
      clearCloseSelection();

      // Read clipboardData synchronously before any await, because Chromium/WebView2
      // clears event.clipboardData as soon as the paste event handler yields.
      const clipboardData = event.clipboardData;
      const plain = clipboardData ? clipboardData.getData('text/plain') : '';
      const imageBlobs = [];
      if (clipboardData && clipboardData.items) {
        for (const item of clipboardData.items) {
          if (item.type && item.type.startsWith('image/')) {
            const blob = item.getAsFile();
            if (blob) imageBlobs.push(blob);
          }
        }
      }
      const hasImageItem = imageBlobs.length > 0;

      const pastedInternal = await pasteInternalClipboard();
      if (pastedInternal) return;

      if (hasImageItem || !plain) {
        const pastedImage = await pasteImageFromClipboard(imageBlobs);
        if (pastedImage) return;
      }

      if (plain) commitDiscreteEdit(() => insertPlainTextAtCaret(plain));
    });

    editor.addEventListener('copy', (event) => {
      if (event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input')) return;
      const sel = window.getSelection();
      const hasRangeSelection = !!(
        sel
        && sel.rangeCount > 0
        && !sel.isCollapsed
        && (editor.contains(sel.anchorNode) || editor.contains(sel.focusNode))
      );

      if (!hasRangeSelection && selectedImage) {
        event.preventDefault();
        copySingleImage(selectedImage.dataset.file || selectedImage.dataset.path);
        return;
      }

      if (!hasRangeSelection) return;

      const rawRange = sel.getRangeAt(0);
      const range = rawRange.cloneRange();
      if (!editor.contains(range.startContainer)) range.setStart(editor, 0);
      if (!editor.contains(range.endContainer)) range.setEnd(editor, editor.childNodes.length);
      const fragment = range.cloneContents();
      const { text, images } = extractSelectionPayload(fragment);

      if (images.length === 0) {
        event.preventDefault();
        if (event.clipboardData) event.clipboardData.setData('text/plain', text);
        return;
      }

      if (images.length === 1 && text.trim() === 'picture-1') {
        event.preventDefault();
        copySingleImage(images[0]);
        return;
      }

      event.preventDefault();
      const blocks = extractSelectionBlocks(fragment);
      copyInternalPayload(blocks, images.length);
    });

    const editorMenu = document.createElement('div');
    editorMenu.className = 'image-menu';
    editorMenu.hidden = true;
    editorMenu.addEventListener('pointerdown', (e) => {
      e.preventDefault();
    });
    document.body.appendChild(editorMenu);

    const hideEditorMenu = () => {
      editorMenu.hidden = true;
      editorMenu.innerHTML = '';
    };

    const showEditorMenuItems = (x, y, items) => {
      editorMenu.innerHTML = '';
      for (const item of items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = item.label;
        if (item.danger) btn.className = 'danger';
        btn.addEventListener('click', () => {
          hideEditorMenu();
          item.onClick();
        });
        editorMenu.appendChild(btn);
      }
      editorMenu.hidden = false;
      const rect = editorMenu.getBoundingClientRect();
      const left = Math.max(8, Math.min(x, window.innerWidth - rect.width - 8));
      const top = Math.max(8, Math.min(y, window.innerHeight - rect.height - 8));
      editorMenu.style.left = left + 'px';
      editorMenu.style.top = top + 'px';
    };

    document.addEventListener('pointerdown', (event) => {
      if (!editorMenu.hidden && (!(event.target instanceof Node) || !editorMenu.contains(event.target))) {
        hideEditorMenu();
      }
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !editorMenu.hidden) {
        hideEditorMenu();
      }
    });
    window.addEventListener('blur', hideEditorMenu);

    editor.addEventListener('contextmenu', (event) => {
      if (event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input')) return;
      const sel = window.getSelection();
      const hasRangeSelection = !!(
        sel
        && sel.rangeCount > 0
        && !sel.isCollapsed
        && (editor.contains(sel.anchorNode) || editor.contains(sel.focusNode))
      );

      if (hasRangeSelection) {
        const rawRange = sel.getRangeAt(0);
        const savedRange = rawRange.cloneRange();
        const range = rawRange.cloneRange();
        if (!editor.contains(range.startContainer)) range.setStart(editor, 0);
        if (!editor.contains(range.endContainer)) range.setEnd(editor, editor.childNodes.length);
        const fragment = range.cloneContents();
        const { text, images } = extractSelectionPayload(fragment);

        // Case 2: Pure text selection -> Copy / Cut
        if (images.length === 0 && text.length > 0) {
          event.preventDefault();
          event.stopPropagation();
          showEditorMenuItems(event.clientX, event.clientY, [
            {
              label: t('pictures.menuCopy'),
              onClick: () => copyPlainTextToClipboard(text)
            },
            {
              label: t('pictures.menuCut'),
              onClick: async () => {
                await copyPlainTextToClipboard(text);
                deleteActiveRangeSelection(savedRange);
              }
            }
          ]);
          return;
        }

        // Case 3: Mixed text + image (or multiple images) -> Copy to Clipboard / Cut to Clipboard
        if (images.length > 1 || (images.length === 1 && text.trim() !== 'picture-1')) {
          event.preventDefault();
          event.stopPropagation();
          showEditorMenuItems(event.clientX, event.clientY, [
            {
              label: t('notepad.menuCopyToClipboard'),
              onClick: () => copyMixedPayload(text, images)
            },
            {
              label: t('notepad.menuCutToClipboard'),
              onClick: async () => {
                await copyMixedPayload(text, images);
                deleteActiveRangeSelection(savedRange);
              }
            }
          ]);
          return;
        }
      }

      // Case 1: Right-click on a note image -> Copy / Delete
      const figure = event.target instanceof Element ? event.target.closest('.np-image') : null;
      if (figure && editor.contains(figure)) {
        event.preventDefault();
        event.stopPropagation();
        selectImageBlock(figure);
        showEditorMenuItems(event.clientX, event.clientY, [
          {
            label: t('pictures.menuCopy'),
            onClick: () => copySingleImage(figure.dataset.file || figure.dataset.path)
          },
          {
            label: t('pictures.menuDelete'),
            danger: true,
            onClick: () => deleteBlockAndFocus(figure)
          }
        ]);
        return;
      }

      hideEditorMenu();
    });

    if (tail) {
      tail.addEventListener('click', () => {
        clearImageSelection();
        clearCloseSelection();
        ensureStructure();
        const last = editor.lastElementChild;
        editor.focus({ preventScroll: true });
        if (last && last.dataset.type !== 'image' && last.dataset.type !== 'close' && last.dataset.type !== 'math' && last.dataset.type !== 'code') {
          placeCaret(last, true);
        }
      });
    }
  }

  return {
    bind,
    loadNote,
    saveNowAsync,
    buildAllPayload,
    copyMixedPayload,
    showToast,
    setStatus,
    renderBlocks,
    insertImageBlockAtCaret,
    focusEnd: () => {
      ensureStructure();
      const last = editor.lastElementChild;
      editor.focus();
      if (last) {
        placeCaret(last, true);
        last.scrollIntoView({ block: 'nearest' });
      }
    },
    getState: () => ({ rootDir, notePath, loaded, dirty }),
    clearAll: async () => {
      if (!rootDir || !notePath) return;
      clearSaveTimers();
      saveDeferredByComposition = false;
      editRevision = 0;
      savedRevision = 0;
      setDirty(false);
      await bridge.notepadClearNote(rootDir, notePath);
      renderBlocks([]);
      lastSavedKey = JSON.stringify(serializeForStorage(serializeDom()));
      resetHistory();
      setStatus(t('notepad.cleared'));
      showToast(t('notepad.clearedToast'));
      placeCaret(editor.firstElementChild, false);
    }
  };
}
