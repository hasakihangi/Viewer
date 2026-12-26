import { t } from '../i18n.js';
import { showContextMenu, hideContextMenu } from '../modal.js';
import type { ContextMenuItem } from '../modal.js';
import { applyContextMenuLayout, type ContextMenuId } from '../context-menus.js';
import { bridge, mediaUrl, samePath } from '../state.js';
import { matchesKeybinding } from '../keybindings.js';
import { openNoteImageLightbox, renderRectsToSvg, applyCropToImageFrame, normalizeCrop } from '../note-lightbox.js';
import type {
  AnnotationRect,
  ImageCrop,
  NoteBlock,
  NotepadBlockElement,
  NotepadController,
  NotepadLoadResponse,
  NotepadSaveResponse
} from '../types/notepad.js';
import {
  SAVE_DEBOUNCE_MS,
  SAVE_MAX_WAIT_MS,
  CODE_OPEN_REGEX,
  CODE_CLOSE_REGEX,
  TABLE_OPEN_REGEX,
  TABLE_CLOSE_REGEX,
  DIVIDER_LINE_REGEX,
  serializeCodeFence,
  serializeTableBlock,
  parseTableLines,
  parseMdTableLines,
  splitMdTableCells,
  getLeadingTabsCount,
  isMdTableRowLine,
  isMdTableSeparatorLine,
  extractTableRowsFromElement,
  stripLeadingTabs,
  cleanText,
  formatTime,
  extractBlockText,
  renderInlineFormattingInto,
  expandInlineFormattingIn
} from './utils.js';
import { createCodeBlockTools, type CodeInputElement } from './code-block.js';
import { createTableBlockTools } from './table-block.js';
import { createHistoryManager } from './history.js';
import {
  createClipboardTools,
  extractSelectionBlocks,
  extractSelectionPayload,
  copyPlainTextToClipboard
} from './clipboard.js';

export interface NotepadControllerOptions {
  editor: HTMLElement;
  tail?: HTMLElement | null;
  statusEl?: HTMLElement | null;
  toastEl?: HTMLElement | null;
  sourceWindowId?: string;
  isPlainText?: (() => boolean) | null;
  onDirtyChange?: ((dirty: boolean) => void) | null;
  onSaved?: ((res: NotepadSaveResponse) => void) | null;
}

interface IndentLineInfo {
  isText: boolean;
  tabs: number;
  hasText: boolean;
  guides: number[];
}

interface EditorMenuItem {
  id: string;
  label: string;
  danger?: boolean;
  onClick: () => unknown;
}

export function createNotepadController({
  editor,
  tail = null,
  statusEl = null,
  toastEl = null,
  sourceWindowId = '',
  isPlainText = null,
  onDirtyChange = null,
  onSaved = null
}: NotepadControllerOptions): NotepadController {
  let rootDir = '';
  let notePath = '';
  let loaded = false;
  let dirty = false;
  let saveTimer = 0;
  let maxWaitTimer = 0;
  let editRevision = 0;
  let savedRevision = 0;
  let loadGeneration = 0;
  let inFlightSave: Promise<void> | null = null;
  let saveDeferredByComposition = false;
  let lastSavedKey = '';
  let toastTimer = 0;
  let selectedImage: NotepadBlockElement | null = null;
  let selectedClose: NotepadBlockElement | null = null;
  let selectedDivider: NotepadBlockElement | null = null;
  let activeMathBlock: NotepadBlockElement | null = null;
  let lastFocusedTextBlock: NotepadBlockElement | null = null;
  let isComposing = false;
  let showEditorMenuFn: ((x: number, y: number, items: EditorMenuItem[], menuId?: ContextMenuId) => void) | null = null;

  const history = createHistoryManager({
    editor,
    isLoaded: () => loaded,
    getSelectedImage: () => selectedImage,
    getSelectedClose: () => selectedClose,
    getSelectedDivider: () => selectedDivider,
    currentBlock: () => currentBlock(),
    getCaretOffsetIn: (block) => getCaretOffsetIn(block),
    renderBlocks: (blocks) => renderBlocks(blocks),
    selectImageBlock: (el) => selectImageBlock(el),
    selectCloseBlock: (el) => selectCloseBlock(el),
    selectDividerBlock: (el) => selectDividerBlock(el),
    placeCaretAtOffset: (el, offset) => placeCaretAtOffset(el, offset),
    focusBlock: (block, fromBottom) => focusBlock(block, fromBottom),
    scheduleSave: () => scheduleSave()
  });

  function clearSaveTimers(): void {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = 0;
    }
    if (maxWaitTimer) {
      window.clearTimeout(maxWaitTimer);
      maxWaitTimer = 0;
    }
  }

  function showToast(message: string): void {
    if (!toastEl) return;
    window.clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastTimer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, 2400);
  }

  function setStatus(text: string): void {
    if (statusEl) statusEl.textContent = text;
  }

  function setDirty(val: boolean): void {
    dirty = val;
    if (onDirtyChange) onDirtyChange(dirty);
  }

  function createTextBlock(text = '', renderRich = false): HTMLDivElement {
    const div = document.createElement('div');
    div.className = 'np-block np-text';
    div.dataset.type = 'text';
    if (text) {
      div.textContent = text;
      if (renderRich) renderInlineFormattingInto(div);
    } else {
      div.appendChild(document.createElement('br'));
    }
    return div;
  }

  function createHeadingBlock(level: number, text = ''): HTMLDivElement {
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

  function createCloseBlock(level: number): HTMLDivElement {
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

  function createDividerBlock(): HTMLDivElement {
    const div = document.createElement('div');
    div.className = 'np-block np-divider';
    div.dataset.type = 'divider';
    div.contentEditable = 'false';

    const line = document.createElement('span');
    line.className = 'np-divider-line';
    line.setAttribute('aria-hidden', 'true');

    div.appendChild(line);
    return div;
  }

  function createMathBlock(tex = ''): HTMLDivElement {
    const div = document.createElement('div');
    div.className = 'np-block np-math-block';
    div.dataset.type = 'math';
    div.dataset.tex = cleanText(tex).trim();
    div.contentEditable = 'false';
    renderMathBlockDisplay(div);
    return div;
  }

  function renderMathBlockDisplay(block: HTMLElement): void {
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

  function openMathBlockEditor(block: NotepadBlockElement | null): void {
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

  function commitMathBlockEditor(block: NotepadBlockElement | null): void {
    if (!block || block.dataset.type !== 'math') return;
    const input = block.querySelector<HTMLTextAreaElement>('.np-math-input');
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
    saveNowAsync: (opts) => saveNowAsync(opts),
    scheduleSave: () => scheduleSave(),
    ensureStructure: () => ensureStructure(),
    createTextBlock: (text, renderMath) => createTextBlock(text, renderMath),
    placeCaret: (el, atEnd) => placeCaret(el, atEnd),
    focusBlock: (block, fromBottom) => focusBlock(block, fromBottom),
    clearImageSelection: () => clearImageSelection(),
    clearCloseSelection: () => clearCloseSelection(),
    updateIndentGuides: () => updateIndentGuides()
  });

  const { createTableBlock, focusTableCell } = createTableBlockTools({
    isComposing: () => isComposing,
    saveNowAsync: (opts) => saveNowAsync(opts),
    scheduleSave: () => scheduleSave(),
    ensureStructure: () => ensureStructure(),
    commitDiscreteEdit: (fn) => history.commitDiscreteEdit(fn),
    createTextBlock: (text, renderMath) => createTextBlock(text, renderMath),
    placeCaret: (el, atEnd) => placeCaret(el, atEnd),
    focusBlock: (block, fromBottom) => focusBlock(block, fromBottom),
    clearImageSelection: () => clearImageSelection(),
    clearCloseSelection: () => clearCloseSelection(),
    showEditorMenuItems: (x, y, items) => {
      if (showEditorMenuFn) showEditorMenuFn(x, y, items, 'notepadTable');
    }
  });

  function createImageBlock(
    file: string,
    fullPath: string,
    rects: AnnotationRect[] = [],
    crop: ImageCrop | null = null
  ): NotepadBlockElement {
    const figure = document.createElement('figure') as NotepadBlockElement;
    figure.className = 'np-block np-image';
    figure.dataset.type = 'image';
    figure.dataset.file = file || '';
    figure.dataset.path = fullPath || '';
    figure.contentEditable = 'false';
    figure._rects = Array.isArray(rects) ? rects.map((r) => ({ ...r })) : [];
    figure._crop = normalizeCrop(crop);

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

    img.addEventListener('load', () => {
      applyCropToImageFrame(frame, img, svg, figure._crop);
    });
    if (img.complete && img.naturalWidth > 0) {
      applyCropToImageFrame(frame, img, svg, figure._crop);
    }

    frame.append(img, svg);
    figure.appendChild(frame);
    return figure;
  }

  function clearImageSelection(): void {
    if (selectedImage) {
      selectedImage.classList.remove('selected');
      selectedImage = null;
    }
  }

  function clearCloseSelection(): void {
    if (selectedClose) {
      selectedClose.classList.remove('selected');
      selectedClose = null;
    }
  }

  function clearDividerSelection(): void {
    if (selectedDivider) {
      selectedDivider.classList.remove('selected');
      selectedDivider = null;
    }
  }

  function clearAtomicSelections(): void {
    clearImageSelection();
    clearCloseSelection();
    clearDividerSelection();
  }

  function clearAllInSelection(): void {
    for (const el of editor.querySelectorAll('.in-selection')) {
      el.classList.remove('in-selection');
    }
  }

  function selectImageBlock(el: NotepadBlockElement | null): void {
    if (selectedImage === el) return;
    clearAtomicSelections();
    clearAllInSelection();
    if (el && el.dataset.type === 'image') {
      selectedImage = el;
      selectedImage.classList.add('selected');
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      editor.focus({ preventScroll: true });
    }
  }

  function selectCloseBlock(el: NotepadBlockElement | null): void {
    if (selectedClose === el) return;
    clearAtomicSelections();
    clearAllInSelection();
    if (el && el.dataset.type === 'close') {
      selectedClose = el;
      selectedClose.classList.add('selected');
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      editor.focus({ preventScroll: true });
    }
  }

  function selectDividerBlock(el: NotepadBlockElement | null): void {
    if (selectedDivider === el) return;
    clearAtomicSelections();
    clearAllInSelection();
    if (el && el.dataset.type === 'divider') {
      selectedDivider = el;
      selectedDivider.classList.add('selected');
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      editor.focus({ preventScroll: true });
    }
  }

  function placeCaret(el: Element | null, atEnd = true): void {
    if (!el) return;
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    if (el.childNodes.length === 1 && el.firstChild?.nodeName === 'BR') {
      range.setStart(el, 0);
      range.collapse(true);
    } else {
      range.selectNodeContents(el);
      range.collapse(!atEnd);
    }
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function placeCaretAtOffset(el: HTMLElement | null, charOffset: number): void {
    if (!el) return;
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    let remaining = Math.max(0, charOffset);
    let placed = false;

    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let node: Node | null;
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
      if (el.childNodes.length === 1 && el.firstChild?.nodeName === 'BR') {
        range.setStart(el, 0);
      } else {
        range.selectNodeContents(el);
      }
      range.collapse(false);
    }

    sel.removeAllRanges();
    sel.addRange(range);
  }

  function getCaretOffsetIn(block: HTMLElement): number {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !block.contains(sel.anchorNode)) return 0;
    const range = sel.getRangeAt(0);
    const probe = document.createRange();
    probe.selectNodeContents(block);
    probe.setEnd(range.startContainer, range.startOffset);
    return cleanText(probe.toString()).length;
  }

  function currentBlock(): NotepadBlockElement | null {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    let node: Node | null = sel.anchorNode;
    if (!node || !editor.contains(node)) return null;
    if (node === editor) {
      const idx = Math.min(sel.anchorOffset, Math.max(0, editor.children.length - 1));
      return (editor.children[idx] as NotepadBlockElement | undefined) || null;
    }
    while (node && node.parentNode !== editor) {
      node = node.parentNode;
    }
    return node instanceof HTMLElement ? (node as NotepadBlockElement) : null;
  }

  function getCaretRawOffsetIn(block: HTMLElement): number {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !block.contains(sel.anchorNode)) return 0;
    const range = sel.getRangeAt(0);
    const targetNode = range.startContainer;
    const targetOffset = range.startOffset;
    let rawOffset = 0;
    let done = false;

    const walk = (node: Node): void => {
      if (done) return;
      if (node === targetNode) {
        if (node.nodeType === Node.TEXT_NODE) {
          rawOffset += cleanText((node.nodeValue || '').slice(0, targetOffset)).length;
          done = true;
          return;
        }
        const limit = Math.min(targetOffset, node.childNodes.length);
        for (let i = 0; i < limit; i++) {
          walk(node.childNodes[i]);
          if (done) return;
        }
        done = true;
        return;
      }
      if (node.nodeType === Node.TEXT_NODE) {
        rawOffset += cleanText(node.nodeValue || '').length;
        return;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as HTMLElement;
        if (el.classList.contains('np-math-inline')) {
          if (el.contains(targetNode)) {
            done = true;
            return;
          }
          rawOffset += ('$' + (el.dataset.tex || '') + '$').length;
          return;
        }
        if (el.classList.contains('np-bold')) {
          rawOffset += 2;
          for (const child of el.childNodes) {
            walk(child);
            if (done) return;
          }
          rawOffset += 2;
          return;
        }
        for (const child of el.childNodes) {
          walk(child);
          if (done) return;
        }
      }
    };
    walk(block);
    return rawOffset;
  }

  function isAtomicBlock(el: Element | null | undefined): boolean {
    if (!(el instanceof HTMLElement)) return false;
    const type = el.dataset.type;
    return type === 'image' || type === 'close' || type === 'divider' || type === 'math' || type === 'code' || type === 'table';
  }

  function isSelectableAtomic(el: Element | null | undefined): boolean {
    if (!(el instanceof HTMLElement)) return false;
    const type = el.dataset.type;
    return type === 'image' || type === 'close' || type === 'divider';
  }

  function isEmptyTextBlock(el: Element | null | undefined): boolean {
    return !!(el instanceof HTMLElement && el.dataset.type === 'text' && extractBlockText(el) === '');
  }

  function focusBlock(block: Element | null, fromBottom = false): void {
    if (!(block instanceof HTMLElement) || block.parentNode !== editor) return;
    const blockEl = block as NotepadBlockElement;
    if (blockEl.dataset.type === 'image') {
      selectImageBlock(blockEl);
      blockEl.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (blockEl.dataset.type === 'close') {
      selectCloseBlock(blockEl);
      blockEl.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (blockEl.dataset.type === 'divider') {
      selectDividerBlock(blockEl);
      blockEl.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (blockEl.dataset.type === 'math') {
      clearAtomicSelections();
      openMathBlockEditor(blockEl);
      blockEl.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (blockEl.dataset.type === 'code') {
      clearAtomicSelections();
      const input = blockEl.querySelector<CodeInputElement>('.np-code-input');
      if (input) {
        input.focus();
        const pos = fromBottom ? input.value.length : 0;
        input.setSelectionRange(pos, pos);
      }
      blockEl.scrollIntoView({ block: 'nearest' });
      return;
    }
    if (blockEl.dataset.type === 'table') {
      clearAtomicSelections();
      focusTableCell(blockEl, fromBottom);
      blockEl.scrollIntoView({ block: 'nearest' });
      return;
    }
    clearAtomicSelections();
    placeCaret(blockEl, fromBottom);
    blockEl.scrollIntoView({ block: 'nearest' });
  }

  function isCaretAtStartOf(block: HTMLElement): boolean {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    if (!block.contains(range.startContainer)) return false;
    const probe = document.createRange();
    probe.selectNodeContents(block);
    probe.setEnd(range.startContainer, range.startOffset);
    return probe.toString().length === 0;
  }

  function isCaretAtEndOf(block: HTMLElement): boolean {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    if (!block.contains(range.endContainer)) return false;
    const probe = document.createRange();
    probe.selectNodeContents(block);
    probe.setStart(range.endContainer, range.endOffset);
    return probe.toString().length === 0;
  }

  function isCaretOnEdgeVisualLine(block: HTMLElement, edge: 'first' | 'last'): boolean {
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

  function syncActiveTextBlockMath(): void {
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const block = currentBlock();
    if (lastFocusedTextBlock === block && (!block || !block.querySelector('.np-math-inline, .np-bold'))) {
      return;
    }
    if (lastFocusedTextBlock && lastFocusedTextBlock !== block && lastFocusedTextBlock.parentNode === editor) {
      renderInlineFormattingInto(lastFocusedTextBlock);
    }
    if (block && block.dataset.type === 'text') {
      if (block.querySelector('.np-math-inline, .np-bold')) {
        const offset = getCaretRawOffsetIn(block);
        if (expandInlineFormattingIn(block)) {
          placeCaretAtOffset(block, offset);
        }
      }
      lastFocusedTextBlock = block;
    } else {
      lastFocusedTextBlock = null;
    }
  }

  function updateIndentGuides(): void {
    const children = Array.from(editor.children) as NotepadBlockElement[];
    const n = children.length;
    const infos: IndentLineInfo[] = new Array<IndentLineInfo>(n);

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
      } else if (el.dataset.type === 'code' || el.dataset.type === 'table') {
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

  function findMatchingCloseBlock(heading: NotepadBlockElement): NotepadBlockElement | null {
    if (heading.dataset.type !== 'heading') return null;
    const level = Number(heading.dataset.level) || 1;
    let cur = heading.nextElementSibling as NotepadBlockElement | null;
    while (cur) {
      const type = cur.dataset.type;
      const curLevel = Number(cur.dataset.level) || 1;
      if (type === 'heading' && curLevel <= level) return null;
      if (type === 'close') {
        if (curLevel === level) return cur;
        if (curLevel < level) return null;
      }
      cur = cur.nextElementSibling as NotepadBlockElement | null;
    }
    return null;
  }

  function updateCollapsibleSections(): void {
    const children = Array.from(editor.children) as NotepadBlockElement[];
    for (const el of children) {
      el.classList.remove('has-close', 'np-folded-hidden');
    }

    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      if (el.dataset.type !== 'heading') continue;
      const closeEl = findMatchingCloseBlock(el);
      if (closeEl) {
        el.classList.add('has-close');
        if (el.dataset.collapsed === 'true') {
          let cur = el.nextElementSibling as NotepadBlockElement | null;
          while (cur) {
            cur.classList.add('np-folded-hidden');
            if (cur === closeEl) break;
            cur = cur.nextElementSibling as NotepadBlockElement | null;
          }
        }
      } else if (el.dataset.collapsed) {
        delete el.dataset.collapsed;
      }
    }
  }

  function toggleHeadingCollapse(heading: NotepadBlockElement): void {
    if (!heading.classList.contains('has-close')) return;
    const nextCollapsed = heading.dataset.collapsed !== 'true';
    if (nextCollapsed) heading.dataset.collapsed = 'true';
    else delete heading.dataset.collapsed;
    updateCollapsibleSections();
    if (selectedImage && selectedImage.classList.contains('np-folded-hidden')) clearImageSelection();
    if (selectedClose && selectedClose.classList.contains('np-folded-hidden')) clearCloseSelection();
    if (selectedDivider && selectedDivider.classList.contains('np-folded-hidden')) clearDividerSelection();
  }

  function nextVisibleSibling(el: Element | null): NotepadBlockElement | null {
    let cur = el?.nextElementSibling as NotepadBlockElement | null;
    while (cur && cur.classList.contains('np-folded-hidden')) {
      cur = cur.nextElementSibling as NotepadBlockElement | null;
    }
    return cur;
  }

  function prevVisibleSibling(el: Element | null): NotepadBlockElement | null {
    let cur = el?.previousElementSibling as NotepadBlockElement | null;
    while (cur && cur.classList.contains('np-folded-hidden')) {
      cur = cur.previousElementSibling as NotepadBlockElement | null;
    }
    return cur;
  }

  function ensureStructure(): void {
    const children = Array.from(editor.childNodes);
    for (const child of children) {
      if (child.nodeType === Node.TEXT_NODE) {
        const text = cleanText(child.nodeValue || '');
        editor.replaceChild(createTextBlock(text), child);
      } else if (child.nodeType === Node.ELEMENT_NODE && !(child as Element).classList.contains('np-block')) {
        const text = extractBlockText(child as HTMLElement);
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
    updateCollapsibleSections();
    updateEmptyState();
  }

  function serializeDom(): NoteBlock[] {
    const blocks: NoteBlock[] = [];
    for (const child of editor.children) {
      const el = child as NotepadBlockElement;
      const type = el.dataset.type;
      if (type === 'image') {
        const file = el.dataset.file || '';
        const path = el.dataset.path || '';
        if (file) blocks.push({ type: 'image', file, path });
      } else if (type === 'heading') {
        blocks.push({
          type: 'heading',
          level: Number(el.dataset.level) || 1,
          text: extractBlockText(el)
        });
      } else if (type === 'close') {
        blocks.push({
          type: 'close',
          level: Number(el.dataset.level) || 1
        });
      } else if (type === 'divider') {
        blocks.push({ type: 'divider' });
      } else if (type === 'math') {
        blocks.push({
          type: 'math',
          text: el.dataset.tex || ''
        });
      } else if (type === 'code') {
        const input = el.querySelector<CodeInputElement>('.np-code-input');
        blocks.push({
          type: 'code',
          text: input ? cleanText(input.value) : (el.dataset.code || ''),
          tabLevel: Number(el.dataset.tabLevel) || 0,
          lang: el.dataset.lang || ''
        });
      } else if (type === 'table') {
        blocks.push({
          type: 'table',
          rows: extractTableRowsFromElement(el),
          tabLevel: Number(el.dataset.tabLevel) || 0,
          syntax: el.dataset.syntax === 'md' ? 'md' : 'at'
        });
      } else {
        blocks.push({
          type: 'text',
          text: extractBlockText(el)
        });
      }
    }

    if (blocks.length === 1 && blocks[0].type === 'text' && blocks[0].text === '') {
      return [];
    }
    return blocks;
  }

  function serializeForStorage(blocks: NoteBlock[]): NoteBlock[] {
    const out: NoteBlock[] = [];
    for (const block of blocks) {
      if (block.type === 'divider') {
        out.push({ type: 'text', text: '---' });
      } else if (block.type === 'math') {
        out.push({ type: 'text', text: `$$\n${block.text || ''}\n$$` });
      } else if (block.type === 'code') {
        out.push({ type: 'text', text: serializeCodeFence(block.text || '', block.tabLevel || 0, block.lang || '') });
      } else if (block.type === 'table') {
        out.push({ type: 'text', text: serializeTableBlock(block.rows || [], block.tabLevel || 0, block.syntax === 'md' ? 'md' : 'at') });
      } else {
        out.push(block);
      }
    }
    return out;
  }

  function updateEmptyState(): void {
    const blocks = serializeDom();
    const isEmpty = blocks.length === 0 || (blocks.length === 1 && blocks[0].type === 'text' && blocks[0].text === '');
    editor.classList.toggle('is-empty', isEmpty);
  }

  function renderBlocks(blocks: NoteBlock[]): void {
    clearAtomicSelections();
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
      } else if (block.type === 'divider') {
        editor.appendChild(createDividerBlock());
      } else if (block.type === 'image') {
        if (block.file && block.path) {
          editor.appendChild(createImageBlock(block.file, block.path, block.rects, block.crop ?? null));
        }
      } else if (block.type === 'math') {
        editor.appendChild(createMathBlock(block.text || ''));
      } else if (block.type === 'code') {
        editor.appendChild(createCodeBlock(block.text || '', {
          tabLevel: Number(block.tabLevel) || 0,
          lang: block.lang || ''
        }));
      } else if (block.type === 'table') {
        editor.appendChild(createTableBlock(block.rows || [], {
          tabLevel: Number(block.tabLevel) || 0,
          syntax: block.syntax === 'md' ? 'md' : 'at'
        }));
      } else {
        const lines = cleanText(block.text || '').split('\n');
        let inMath = false;
        let mathLines: string[] = [];
        let inCode = false;
        let codeTabs = 0;
        let codeLang = '';
        let codeOpenRaw = '';
        let codeRawLines: string[] = [];
        let inTable = false;
        let tableTabs = 0;
        let tableOpenRaw = '';
        let tableRawLines: string[] = [];
        for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
          const line = lines[lineIdx];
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
          if (inTable) {
            if (TABLE_CLOSE_REGEX.test(line)) {
              editor.appendChild(createTableBlock(parseTableLines(tableRawLines, tableTabs), { tabLevel: tableTabs, syntax: 'at' }));
              inTable = false;
              tableTabs = 0;
              tableOpenRaw = '';
              tableRawLines = [];
            } else {
              tableRawLines.push(line);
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
            const tableOpen = line.match(TABLE_OPEN_REGEX);
            if (tableOpen) {
              inTable = true;
              tableTabs = tableOpen[1].length;
              tableOpenRaw = line;
              tableRawLines = [];
              continue;
            }
            // Markdown pipe table: header row + separator row (+ optional body rows)
            if (lineIdx + 1 < lines.length) {
              const mdTabs = getLeadingTabsCount(line);
              if (
                isMdTableRowLine(line, mdTabs)
                && getLeadingTabsCount(lines[lineIdx + 1]) === mdTabs
                && isMdTableSeparatorLine(lines[lineIdx + 1], mdTabs)
              ) {
                const bodyLines: string[] = [];
                let nextIdx = lineIdx + 2;
                while (
                  nextIdx < lines.length
                  && getLeadingTabsCount(lines[nextIdx]) === mdTabs
                  && isMdTableRowLine(lines[nextIdx], mdTabs)
                ) {
                  bodyLines.push(lines[nextIdx]);
                  nextIdx++;
                }
                editor.appendChild(createTableBlock(parseMdTableLines(line, bodyLines, mdTabs), { tabLevel: mdTabs, syntax: 'md' }));
                lineIdx = nextIdx - 1;
                continue;
              }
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
          if (DIVIDER_LINE_REGEX.test(line)) {
            editor.appendChild(createDividerBlock());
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
        if (inTable) {
          editor.appendChild(createTextBlock(tableOpenRaw, false));
          for (const tl of tableRawLines) editor.appendChild(createTextBlock(tl, false));
        }
        if (inMath) {
          editor.appendChild(createTextBlock('$$', false));
          for (const ml of mathLines) editor.appendChild(createTextBlock(ml, false));
        }
      }
    }

    ensureStructure();
  }

  function triggerAutosave(): void {
    if (!loaded || !notePath) return;
    if (isComposing) {
      saveDeferredByComposition = true;
      return;
    }
    void saveNowAsync({ flushAll: false });
  }

  function armSaveTimers(): void {
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = 0;
      triggerAutosave();
    }, SAVE_DEBOUNCE_MS);

    if (!maxWaitTimer) {
      maxWaitTimer = window.setTimeout(() => {
        maxWaitTimer = 0;
        triggerAutosave();
      }, SAVE_MAX_WAIT_MS);
    }
  }

  function scheduleSave(): void {
    if (!loaded || !notePath) return;
    editRevision++;
    setDirty(true);
    updateIndentGuides();
    updateEmptyState();
    if (!inFlightSave) setStatus(t('notepad.unsaved'));
    armSaveTimers();
  }

  async function saveNowAsync({ flushAll = true }: { flushAll?: boolean } = {}): Promise<boolean> {
    if (flushAll) {
      clearSaveTimers();
      saveDeferredByComposition = false;
    }
    if (!loaded || !rootDir || !notePath) return false;

    if (inFlightSave) {
      await inFlightSave;
      if (flushAll && loaded && rootDir && notePath && (editRevision > savedRevision || dirty)) {
        return await saveNowAsync({ flushAll: true });
      }
      return !dirty;
    }

    if (editRevision === savedRevision && !dirty) return true;

    const gen = loadGeneration;
    let okResult = true;
    const run = (async () => {
      while (loaded && rootDir && notePath && gen === loadGeneration && (editRevision > savedRevision || dirty)) {
        if (!flushAll && isComposing) {
          saveDeferredByComposition = true;
          okResult = false;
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
          if (gen !== loadGeneration) {
            okResult = false;
            return;
          }
          const res = JSON.parse(raw || '{}') as NotepadSaveResponse;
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
            okResult = false;
            setDirty(true);
            setStatus(t('notepad.saveFailed'));
            break;
          }
        } catch {
          if (gen !== loadGeneration) {
            okResult = false;
            return;
          }
          okResult = false;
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
    return okResult;
  }

  async function loadNote(newRootDir: string, newNotePath: string): Promise<NotepadLoadResponse> {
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
      const res = JSON.parse(raw || '{}') as NotepadLoadResponse;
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
      history.resetHistory();
      setStatus(t('notepad.saved'));
      return res;
    } catch {
      if (gen !== loadGeneration) return { ok: false };
      renderBlocks([]);
      setStatus(t('notepad.loadFailed'));
      return { ok: false };
    }
  }

  function maybeConvertHeading(block: NotepadBlockElement | null): boolean {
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

  function maybeConvertClose(block: NotepadBlockElement | null): boolean {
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

  function maybeConvertDivider(block: NotepadBlockElement | null): boolean {
    if (!block || block.dataset.type !== 'text') return false;
    const text = extractBlockText(block);
    if (!/^\s*--- $/.test(text)) return false;

    const divider = createDividerBlock();
    const next = createTextBlock('');
    block.replaceWith(divider);
    divider.after(next);
    ensureStructure();
    placeCaret(next, false);
    next.scrollIntoView({ block: 'nearest' });
    return true;
  }

  function maybeConvertSingleLineMath(block: NotepadBlockElement | null): boolean {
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

  function insertImageBlockAtCaret(file: string, fullPath: string): void {
    history.commitDiscreteEdit(() => {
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

  function deleteBlockAndFocus(block: NotepadBlockElement | null, preferPrev = false): void {
    if (!block) return;
    history.commitDiscreteEdit(() => {
      const prev = block.previousElementSibling;
      const next = block.nextElementSibling;
      const focusTarget = preferPrev ? (prev || next) : (next || prev);
      if (selectedImage === block) clearImageSelection();
      if (selectedClose === block) clearCloseSelection();
      if (selectedDivider === block) clearDividerSelection();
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

  const clipboard = createClipboardTools({
    editor,
    getRootDir: () => rootDir,
    getNotePath: () => notePath,
    isPlainText,
    showToast,
    serializeDom,
    currentBlock,
    isAtomicBlock,
    placeCaret,
    ensureStructure,
    scheduleSave,
    commitDiscreteEdit: (fn) => history.commitDiscreteEdit(fn),
    createTextBlock,
    createHeadingBlock,
    createCloseBlock,
    createDividerBlock,
    createMathBlock,
    createCodeBlock,
    createTableBlock,
    createImageBlock,
    insertImageBlockAtCaret,
    maybeConvertHeading,
    maybeConvertSingleLineMath,
    deleteBlockAndFocus
  });

  function deleteActiveRangeSelection(savedRange: Range | null = null): boolean {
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
    return history.commitDiscreteEdit(() => {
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

  function updateVisualSelectionHighlights(): void {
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

  function handleTabIndent(shiftKey: boolean): void {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);

    const blocks: NotepadBlockElement[] = [];
    for (const child of editor.children) {
      const el = child as NotepadBlockElement;
      if (el.dataset.type === 'text' && range.intersectsNode(el)) {
        blocks.push(el);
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
    if (block.childNodes.length === 1 && block.firstChild?.nodeName === 'BR') {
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

  function deleteRangeSelection(): boolean {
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

    const blockOf = (node: Node | null): NotepadBlockElement | null => {
      if (!node || node === editor || !editor.contains(node)) return null;
      let cur: Node | null = node;
      while (cur && cur.parentNode !== editor) cur = cur.parentNode;
      return cur instanceof HTMLElement ? (cur as NotepadBlockElement) : null;
    };

    const startAtomic = blockOf(range.startContainer);
    if (startAtomic && isAtomicBlock(startAtomic)) range.setStartBefore(startAtomic);
    const endAtomic = blockOf(range.endContainer);
    if (endAtomic && isAtomicBlock(endAtomic)) range.setEndAfter(endAtomic);

    const startBlock = blockOf(range.startContainer);
    const endBlock = blockOf(range.endContainer);
    const isEditableBlock = (el: NotepadBlockElement | null): el is NotepadBlockElement =>
      !!(el && (el.dataset.type === 'text' || el.dataset.type === 'heading'));

    let prevSibling: ChildNode | null = null;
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
      let target: Element | null = editor.firstElementChild;
      if (prevSibling && prevSibling.parentNode === editor) {
        const prevEl = prevSibling instanceof Element ? prevSibling : null;
        target = prevEl?.nextElementSibling || prevEl;
      }
      if (target) focusBlock(target, false);
    }

    clearImageSelection();
    clearCloseSelection();
    clearAllInSelection();
    scheduleSave();
    return true;
  }

  function handleEnterInBlock(block: NotepadBlockElement): void {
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
      if (block.dataset.collapsed === 'true') {
        delete block.dataset.collapsed;
        updateCollapsibleSections();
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
      const range = sel.getRangeAt(0);
      const atStart = range.collapsed && isCaretAtStartOf(block);
      const fullText = extractBlockText(block);
      const closeMatch = !atStart ? fullText.trim().match(/^(<{1,6})$/) : null;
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

      if (!atStart && DIVIDER_LINE_REGEX.test(fullText)) {
        const dividerBlock = createDividerBlock();
        const next = createTextBlock('');
        block.replaceWith(dividerBlock);
        dividerBlock.after(next);
        ensureStructure();
        placeCaret(next, false);
        next.scrollIntoView({ block: 'nearest' });
        scheduleSave();
        return;
      }

      if (!atStart && fullText.trim() === '$$') {
        const mathBlock = createMathBlock('');
        block.replaceWith(mathBlock);
        ensureStructure();
        openMathBlockEditor(mathBlock);
        scheduleSave();
        return;
      }

      const codeFenceMatch = !atStart ? fullText.match(CODE_OPEN_REGEX) : null;
      if (codeFenceMatch) {
        const fenceTabs = codeFenceMatch[1].length;
        const fenceLang = codeFenceMatch[2] || '';

        // If this is a plain closing ``` and there is a preceding open ``` text line, wrap the lines in between.
        if (!fenceLang) {
          let probe = block.previousElementSibling as NotepadBlockElement | null;
          const between: string[] = [];
          let opener: NotepadBlockElement | null = null;
          let openerMatch: RegExpMatchArray | null = null;
          while (probe && probe.dataset.type === 'text') {
            const pText = extractBlockText(probe);
            const pMatch = pText.match(CODE_OPEN_REGEX);
            if (pMatch) {
              opener = probe;
              openerMatch = pMatch;
              break;
            }
            between.unshift(pText);
            probe = probe.previousElementSibling as NotepadBlockElement | null;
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

      const tableOpenMatch = !atStart ? fullText.match(TABLE_OPEN_REGEX) : null;
      if (tableOpenMatch) {
        const tableTabs = tableOpenMatch[1].length;
        const tableBlock = createTableBlock([['', ''], ['', '']], { tabLevel: tableTabs });
        block.replaceWith(tableBlock);
        ensureStructure();
        focusBlock(tableBlock, false);
        scheduleSave();
        return;
      }

      if (!atStart && TABLE_CLOSE_REGEX.test(fullText)) {
        let probe = block.previousElementSibling as NotepadBlockElement | null;
        const between: string[] = [];
        let opener: NotepadBlockElement | null = null;
        let openerMatch: RegExpMatchArray | null = null;
        while (probe && probe.dataset.type === 'text') {
          const pText = extractBlockText(probe);
          const pMatch = pText.match(TABLE_OPEN_REGEX);
          if (pMatch) {
            opener = probe;
            openerMatch = pMatch;
            break;
          }
          between.unshift(pText);
          probe = probe.previousElementSibling as NotepadBlockElement | null;
        }
        if (opener && openerMatch) {
          const openTabs = openerMatch[1].length;
          const tableBlock = createTableBlock(parseTableLines(between, openTabs), { tabLevel: openTabs, syntax: 'at' });
          let cur = opener.nextElementSibling;
          while (cur && cur !== block) {
            const nextEl = cur.nextElementSibling;
            cur.remove();
            cur = nextEl;
          }
          opener.replaceWith(tableBlock);
          const afterText = createTextBlock('\t'.repeat(openTabs));
          block.replaceWith(afterText);
          ensureStructure();
          placeCaret(afterText, true);
          afterText.scrollIntoView({ block: 'nearest' });
          scheduleSave();
          return;
        }
      }

      // Live Markdown table conversion: previous line is pipe header, current line is separator
      if (!atStart) {
        const mdTabs = getLeadingTabsCount(fullText);
        if (isMdTableSeparatorLine(fullText, mdTabs)) {
          const prev = block.previousElementSibling as NotepadBlockElement | null;
          if (prev && prev.dataset.type === 'text') {
            const prevText = extractBlockText(prev);
            if (getLeadingTabsCount(prevText) === mdTabs && isMdTableRowLine(prevText, mdTabs)) {
              const headerCells = splitMdTableCells(prevText, mdTabs);
              const emptyRow = new Array<string>(Math.max(1, headerCells.length)).fill('');
              const tableBlock = createTableBlock([headerCells, emptyRow], { tabLevel: mdTabs, syntax: 'md' });
              prev.replaceWith(tableBlock);
              block.remove();
              ensureStructure();
              const bodyCells = tableBlock.querySelectorAll<HTMLElement>('tr.np-table-row:nth-child(2) .np-table-cell');
              if (bodyCells[0]) {
                bodyCells[0].focus();
              } else {
                focusBlock(tableBlock, false);
              }
              scheduleSave();
              return;
            }
          }
        }
      }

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

  function handleEditorInput(inputType = '', wasRange = false): void {
    clearAtomicSelections();
    clearAllInSelection();
    ensureStructure();
    const block = currentBlock();
    if (block && block.dataset.type === 'text') {
      if (!maybeConvertHeading(block) && !maybeConvertClose(block) && !maybeConvertDivider(block)) {
        maybeConvertSingleLineMath(block);
      }
    }
    history.recordTypingEdit(inputType, wasRange);
    scheduleSave();
  }

  function bind(): void {
    editor.addEventListener('beforeinput', (event) => {
      if (event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input, .np-table-cell')) return;
      const sel = window.getSelection();
      history.setPendingInput(event.inputType || '', !!(sel && !sel.isCollapsed));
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
      const wasRange = history.getPendingWasRange();
      handleEditorInput('insertFromComposition', wasRange);
      history.clearPendingInput();
      if (shouldFlush) void saveNowAsync({ flushAll: false });
    });

    editor.addEventListener('input', (event) => {
      if (event.target instanceof Element && event.target.closest('.np-code-block, .np-math-block, .np-table-block')) return;
      if (isComposing || (event instanceof InputEvent && event.isComposing)) return;
      const evInputType = event instanceof InputEvent ? event.inputType : '';
      const { inputType, wasRange } = history.consumePendingInput(evInputType);
      handleEditorInput(inputType, wasRange);
    });

    const isHeadingFoldHit = (heading: NotepadBlockElement, clientX: number, clientY: number): boolean => {
      if (!heading.classList.contains('has-close')) return false;
      const rect = heading.getBoundingClientRect();
      const fontSize = parseFloat(getComputedStyle(heading).fontSize) || 15;
      const lineHeight = fontSize * 1.35;
      return (
        clientX >= rect.left - 20 &&
        clientX <= rect.left - 2 &&
        clientY >= rect.top &&
        clientY <= rect.top + lineHeight
      );
    };

    editor.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      const targetEl = event.target instanceof Element ? event.target : null;
      const heading = targetEl?.closest<NotepadBlockElement>('.np-heading.has-close');
      if (heading && isHeadingFoldHit(heading, event.clientX, event.clientY)) {
        event.preventDefault();
        toggleHeadingCollapse(heading);
      }
    });

    let dragMode: 'none' | 'from-image' | 'from-top' | 'native' = 'none';
    let dragStartX = 0;
    let dragStartY = 0;
    let dragStartImg: NotepadBlockElement | null = null;
    let dragAnchorNode: Node | null = null;
    let dragAnchorOffset = 0;

    editor.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      const targetEl = event.target instanceof Element ? event.target : null;
      if (targetEl?.closest('.np-code-input, .np-math-input, .np-table-cell')) {
        dragMode = 'none';
        return;
      }
      dragStartX = event.clientX;
      dragStartY = event.clientY;
      dragStartImg = null;
      dragAnchorNode = null;
      dragAnchorOffset = 0;

      const figure = targetEl?.closest<NotepadBlockElement>('.np-image');
      if (figure && editor.contains(figure)) {
        dragMode = 'from-image';
        dragStartImg = figure;
        return;
      }

      const firstEl = editor.firstElementChild as NotepadBlockElement | null;
      if (firstEl && firstEl.dataset.type === 'image') {
        const imgRect = firstEl.getBoundingClientRect();
        if (event.target === editor && event.clientY < imgRect.bottom) {
          dragMode = 'from-top';
          return;
        }
        dragMode = 'native';
        return;
      }

      dragMode = 'none';
    });

    window.addEventListener('mousemove', (event) => {
      if (dragMode === 'none') return;
      if ((event.buttons & 1) === 0) {
        dragMode = 'none';
        dragStartImg = null;
        dragAnchorNode = null;
        return;
      }

      const dx = Math.abs(event.clientX - dragStartX);
      const dy = Math.abs(event.clientY - dragStartY);
      const sel = window.getSelection();
      if (!sel) return;

      const caretRange = typeof document.caretRangeFromPoint === 'function'
        ? document.caretRangeFromPoint(event.clientX, event.clientY)
        : null;

      if (dragMode === 'from-image' && dragStartImg && dragStartImg.parentNode === editor) {
        if (dx < 6 && dy < 6) return;
        const idx = Array.from(editor.children).indexOf(dragStartImg);
        if (idx < 0) return;
        const imgRect = dragStartImg.getBoundingClientRect();
        if (event.clientY > imgRect.bottom) {
          if (caretRange && editor.contains(caretRange.startContainer)) {
            sel.setBaseAndExtent(editor, idx, caretRange.startContainer, caretRange.startOffset);
          } else {
            sel.setBaseAndExtent(editor, idx, editor, Math.min(editor.childNodes.length, idx + 1));
          }
          updateVisualSelectionHighlights();
        } else if (event.clientY < imgRect.top) {
          if (caretRange && editor.contains(caretRange.startContainer)) {
            sel.setBaseAndExtent(editor, idx + 1, caretRange.startContainer, caretRange.startOffset);
          } else {
            sel.setBaseAndExtent(editor, idx + 1, editor, 0);
          }
          updateVisualSelectionHighlights();
        } else if (dx > 12 || dy > 12) {
          sel.setBaseAndExtent(editor, idx, editor, idx + 1);
          updateVisualSelectionHighlights();
        }
        return;
      }

      if (dragMode === 'from-top') {
        if (dx < 4 && dy < 4) return;
        if (caretRange && editor.contains(caretRange.startContainer) && caretRange.startContainer !== editor) {
          sel.setBaseAndExtent(editor, 0, caretRange.startContainer, caretRange.startOffset);
          updateVisualSelectionHighlights();
        } else {
          const firstEl = editor.firstElementChild as NotepadBlockElement | null;
          if (firstEl && firstEl.dataset.type === 'image') {
            const imgRect = firstEl.getBoundingClientRect();
            if (event.clientY > imgRect.top + 8 || event.clientX > imgRect.left + 16) {
              sel.setBaseAndExtent(editor, 0, editor, 1);
              updateVisualSelectionHighlights();
            }
          }
        }
        return;
      }

      if (dragMode === 'native') {
        const firstEl = editor.firstElementChild as NotepadBlockElement | null;
        if (!firstEl || firstEl.dataset.type !== 'image') return;
        if (!dragAnchorNode && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
          dragAnchorNode = sel.anchorNode;
          dragAnchorOffset = sel.anchorOffset;
        }
        const imgRect = firstEl.getBoundingClientRect();
        if (dragAnchorNode && editor.contains(dragAnchorNode) && event.clientY < imgRect.bottom - 8) {
          sel.setBaseAndExtent(dragAnchorNode, dragAnchorOffset, editor, 0);
          updateVisualSelectionHighlights();
        }
      }
    });

    window.addEventListener('mouseup', () => {
      dragMode = 'none';
      dragStartImg = null;
      dragAnchorNode = null;
    });

    editor.addEventListener('click', (event) => {
      const targetEl = event.target instanceof Element ? event.target : null;
      const figure = targetEl?.closest<NotepadBlockElement>('.np-image');
      if (figure) {
        const sel = window.getSelection();
        if (sel && !sel.isCollapsed) return;
        event.preventDefault();
        selectImageBlock(figure);
        return;
      }

      const closeEl = targetEl?.closest<NotepadBlockElement>('.np-close');
      if (closeEl) {
        event.preventDefault();
        selectCloseBlock(closeEl);
        return;
      }

      const dividerEl = targetEl?.closest<NotepadBlockElement>('.np-divider');
      if (dividerEl) {
        event.preventDefault();
        selectDividerBlock(dividerEl);
        return;
      }

      const mathBlock = targetEl?.closest<NotepadBlockElement>('.np-math-block');
      if (mathBlock) {
        if (!mathBlock.classList.contains('is-editing')) {
          event.preventDefault();
          openMathBlockEditor(mathBlock);
        }
        return;
      }

      clearAtomicSelections();
      window.setTimeout(syncActiveTextBlockMath, 0);
    });

    editor.addEventListener('dblclick', (event) => {
      const targetEl = event.target instanceof Element ? event.target : null;
      const figure = targetEl?.closest<NotepadBlockElement>('.np-image');
      if (!figure || !rootDir || !notePath) return;
      event.preventDefault();
      event.stopPropagation();
      const frame = figure.querySelector<HTMLElement>('.np-image-frame');
      const img = figure.querySelector<HTMLImageElement>('img');
      const svg = figure.querySelector<SVGSVGElement>('.np-img-overlay');
      void openNoteImageLightbox({
        rootDir,
        notePath,
        file: figure.dataset.file || '',
        fullPath: figure.dataset.path || '',
        rects: figure._rects || [],
        crop: figure._crop ?? null,
        onChange: ({ rects: nextRects, crop: nextCrop, imageUpdated }) => {
          figure._rects = nextRects;
          figure._crop = nextCrop;
          renderRectsToSvg(svg, nextRects, { strokeScale: 0.85 });
          if (imageUpdated && img && figure.dataset.path) {
            img.src = `${mediaUrl(figure.dataset.path)}?v=${Date.now()}`;
          }
          applyCropToImageFrame(frame, img, svg, nextCrop);
        }
      });
    });

    editor.addEventListener('focusout', () => {
      window.setTimeout(() => {
        if (!editor.contains(document.activeElement) && lastFocusedTextBlock && lastFocusedTextBlock.parentNode === editor) {
          renderInlineFormattingInto(lastFocusedTextBlock);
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
        void saveNowAsync({ flushAll: true });
        return;
      }

      // Block-grouped Undo / Redo (ignore native code/math/table inputs)
      const inInnerInput = event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input, .np-table-cell');
      if (event.target instanceof Element && event.target.closest('.np-table-cell')) return;
      if (!inInnerInput && matchesKeybinding(event, 'notepadUndo')) {
        event.preventDefault();
        history.performUndo();
        return;
      }
      if (!inInnerInput && matchesKeybinding(event, 'notepadRedo')) {
        event.preventDefault();
        history.performRedo();
        return;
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

      const selectedAtomic = selectedImage || selectedClose || selectedDivider;
      if (selectedAtomic) {
        if (selectedImage && matchesKeybinding(event, 'notepadCopy')) {
          event.preventDefault();
          void clipboard.copySingleImage(selectedImage.dataset.file || selectedImage.dataset.path);
          return;
        }
        if (selectedImage && matchesKeybinding(event, 'notepadCut')) {
          event.preventDefault();
          void clipboard.cutSingleImageBlock(selectedImage);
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
          const next = nextVisibleSibling(selectedAtomic);
          if (next) focusBlock(next, false);
          return;
        }
        if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
          event.preventDefault();
          const prev = prevVisibleSibling(selectedAtomic);
          if (prev) focusBlock(prev, true);
          return;
        }
        if (event.key === 'Escape') {
          event.preventDefault();
          clearAtomicSelections();
          return;
        }
      }

      if (matchesKeybinding(event, 'notepadIndent') || matchesKeybinding(event, 'notepadOutdent')) {
        event.preventDefault();
        history.commitDiscreteEdit(() => handleTabIndent(matchesKeybinding(event, 'notepadOutdent')));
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
          const rawNext = block.nextElementSibling as NotepadBlockElement | null;
          const next = nextVisibleSibling(block);
          if (next && (next !== rawNext || isSelectableAtomic(next) || next.dataset.type === 'code')) {
            event.preventDefault();
            focusBlock(next, false);
            return;
          }
        }
        if (event.key === 'ArrowLeft' && isCaretAtStartOf(block)) {
          const rawPrev = block.previousElementSibling as NotepadBlockElement | null;
          const prev = prevVisibleSibling(block);
          if (prev && (prev !== rawPrev || isSelectableAtomic(prev) || prev.dataset.type === 'code')) {
            event.preventDefault();
            focusBlock(prev, true);
            return;
          }
        }
        if (event.key === 'ArrowDown' && isCaretOnEdgeVisualLine(block, 'last')) {
          const rawNext = block.nextElementSibling as NotepadBlockElement | null;
          const next = nextVisibleSibling(block);
          if (next && (next !== rawNext || isSelectableAtomic(next) || next.dataset.type === 'code')) {
            event.preventDefault();
            focusBlock(next, false);
            return;
          }
        }
        if (event.key === 'ArrowUp' && isCaretOnEdgeVisualLine(block, 'first')) {
          const rawPrev = block.previousElementSibling as NotepadBlockElement | null;
          const prev = prevVisibleSibling(block);
          if (prev && (prev !== rawPrev || isSelectableAtomic(prev) || prev.dataset.type === 'code')) {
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
          history.commitDiscreteEdit(() => handleEnterInBlock(block));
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
      if (event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input, .np-table-cell')) return;
      event.preventDefault();
      clearImageSelection();
      clearCloseSelection();

      // Read clipboardData synchronously before any await, because Chromium/WebView2
      // clears event.clipboardData as soon as the paste event handler yields.
      const clipboardData = event.clipboardData;
      const plain = clipboardData ? clipboardData.getData('text/plain') : '';
      const imageBlobs: Blob[] = [];
      if (clipboardData && clipboardData.items) {
        for (const item of clipboardData.items) {
          if (item.type && item.type.startsWith('image/')) {
            const blob = item.getAsFile();
            if (blob) imageBlobs.push(blob);
          }
        }
      }
      const hasImageItem = imageBlobs.length > 0;

      const pastedInternal = await clipboard.pasteInternalClipboard();
      if (pastedInternal) return;

      if (hasImageItem || !plain) {
        const pastedImage = await clipboard.pasteImageFromClipboard(imageBlobs);
        if (pastedImage) return;
      }

      if (plain) history.commitDiscreteEdit(() => clipboard.insertPlainTextAtCaret(plain));
    });

    editor.addEventListener('copy', (event) => {
      if (event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input')) return;
      if (event.target instanceof Element) {
        const cell = event.target.closest('.np-table-cell');
        const selCheck = window.getSelection();
        if (cell && selCheck && selCheck.rangeCount > 0 && cell.contains(selCheck.anchorNode) && cell.contains(selCheck.focusNode)) {
          return;
        }
      }
      const sel = window.getSelection();
      const hasRangeSelection = !!(
        sel
        && sel.rangeCount > 0
        && !sel.isCollapsed
        && (editor.contains(sel.anchorNode) || editor.contains(sel.focusNode))
      );

      if (!hasRangeSelection && selectedImage) {
        event.preventDefault();
        void clipboard.copySingleImage(selectedImage.dataset.file || selectedImage.dataset.path);
        return;
      }

      if (!hasRangeSelection || !sel) return;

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
        void clipboard.copySingleImage(images[0]);
        return;
      }

      event.preventDefault();
      const blocks = extractSelectionBlocks(fragment);
      void clipboard.copyInternalPayload(blocks, text, images);
    });

    editor.addEventListener('cut', (event) => {
      if (event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input')) return;
      if (event.target instanceof Element) {
        const cell = event.target.closest('.np-table-cell');
        const selCheck = window.getSelection();
        if (cell && selCheck && selCheck.rangeCount > 0 && cell.contains(selCheck.anchorNode) && cell.contains(selCheck.focusNode)) {
          return;
        }
      }
      const sel = window.getSelection();
      const hasRangeSelection = !!(
        sel
        && sel.rangeCount > 0
        && !sel.isCollapsed
        && (editor.contains(sel.anchorNode) || editor.contains(sel.focusNode))
      );

      if (!hasRangeSelection && selectedImage) {
        event.preventDefault();
        void clipboard.cutSingleImageBlock(selectedImage);
        return;
      }

      if (!hasRangeSelection || !sel) return;

      const rawRange = sel.getRangeAt(0);
      const savedRange = rawRange.cloneRange();
      const range = rawRange.cloneRange();
      if (!editor.contains(range.startContainer)) range.setStart(editor, 0);
      if (!editor.contains(range.endContainer)) range.setEnd(editor, editor.childNodes.length);
      const fragment = range.cloneContents();
      const { text, images } = extractSelectionPayload(fragment);

      if (images.length === 0) {
        event.preventDefault();
        if (event.clipboardData) event.clipboardData.setData('text/plain', text);
        deleteActiveRangeSelection(savedRange);
        return;
      }

      if (images.length === 1 && text.trim() === 'picture-1') {
        event.preventDefault();
        void clipboard.copySingleImage(images[0]).then((ok) => {
          if (ok) deleteActiveRangeSelection(savedRange);
        });
        return;
      }

      event.preventDefault();
      const blocks = extractSelectionBlocks(fragment);
      void clipboard.copyInternalPayload(blocks, text, images).then((ok) => {
        if (ok) deleteActiveRangeSelection(savedRange);
      });
    });

    const showEditorMenuItems = (
      x: number,
      y: number,
      items: EditorMenuItem[],
      menuId: ContextMenuId = 'notepadEditor'
    ): void => {
      const itemsById: Record<string, ContextMenuItem> = {};
      for (const item of items) {
        itemsById[item.id] = {
          type: 'action',
          label: item.label,
          danger: item.danger,
          onSelect: () => {
            void item.onClick();
          }
        };
      }
      showContextMenu(x, y, applyContextMenuLayout(menuId, itemsById));
    };
    showEditorMenuFn = showEditorMenuItems;

    editor.addEventListener('contextmenu', (event) => {
      if (event.target instanceof Element && event.target.closest('.np-code-input, .np-math-input')) return;
      const sel = window.getSelection();
      const hasRangeSelection = !!(
        sel
        && sel.rangeCount > 0
        && !sel.isCollapsed
        && (editor.contains(sel.anchorNode) || editor.contains(sel.focusNode))
      );

      if (hasRangeSelection && sel) {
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
              id: 'copy',
              label: t('pictures.menuCopy'),
              onClick: () => copyPlainTextToClipboard(text)
            },
            {
              id: 'cut',
              label: t('pictures.menuCut'),
              onClick: async () => {
                await copyPlainTextToClipboard(text);
                deleteActiveRangeSelection(savedRange);
              }
            }
          ]);
          return;
        }

        // Case 3: Mixed text + image (or multiple images) -> Copy / Cut (both internal blocks & system clipboard)
        if (images.length > 1 || (images.length === 1 && text.trim() !== 'picture-1')) {
          event.preventDefault();
          event.stopPropagation();
          const blocks = extractSelectionBlocks(fragment);
          showEditorMenuItems(event.clientX, event.clientY, [
            {
              id: 'copy',
              label: t('pictures.menuCopy'),
              onClick: () => clipboard.copyInternalPayload(blocks, text, images)
            },
            {
              id: 'cut',
              label: t('pictures.menuCut'),
              onClick: async () => {
                const ok = await clipboard.copyInternalPayload(blocks, text, images);
                if (ok) deleteActiveRangeSelection(savedRange);
              }
            }
          ]);
          return;
        }
      }

      // Case 1: Right-click on a note image -> Copy / Cut / Delete
      const figure = event.target instanceof Element ? event.target.closest<NotepadBlockElement>('.np-image') : null;
      if (figure && editor.contains(figure)) {
        event.preventDefault();
        event.stopPropagation();
        selectImageBlock(figure);
        showEditorMenuItems(event.clientX, event.clientY, [
          {
            id: 'copy',
            label: t('pictures.menuCopy'),
            onClick: () => clipboard.copySingleImage(figure.dataset.file || figure.dataset.path)
          },
          {
            id: 'cut',
            label: t('pictures.menuCut'),
            onClick: () => clipboard.cutSingleImageBlock(figure)
          },
          {
            id: 'delete',
            label: t('pictures.menuDelete'),
            danger: true,
            onClick: () => deleteBlockAndFocus(figure)
          }
        ]);
        return;
      }

      hideContextMenu();
    });

    if (tail) {
      tail.addEventListener('click', () => {
        clearAtomicSelections();
        ensureStructure();
        const last = editor.lastElementChild as NotepadBlockElement | null;
        editor.focus({ preventScroll: true });
        if (last && !isAtomicBlock(last)) {
          placeCaret(last, true);
        }
      });
    }
  }

  return {
    bind,
    loadNote,
    saveNowAsync,
    buildAllPayload: clipboard.buildAllPayload,
    copyMixedPayload: clipboard.copyMixedPayload,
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
    captureCaret: (): {
      blockIndex: number;
      offset: number;
      subKind: 'text' | 'code' | 'table';
      row?: number;
      col?: number;
    } | null => {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0 || !sel.anchorNode || !editor.contains(sel.anchorNode)) {
        return null;
      }
      const anchorEl = sel.anchorNode instanceof Element ? sel.anchorNode : sel.anchorNode.parentElement;
      const children = Array.from(editor.children) as NotepadBlockElement[];

      const codeInput = anchorEl?.closest<HTMLElement>('.np-code-input');
      if (codeInput && editor.contains(codeInput)) {
        const block = codeInput.closest<NotepadBlockElement>('.np-code-block');
        const blockIndex = block ? children.indexOf(block) : -1;
        if (blockIndex >= 0) {
          return { blockIndex, offset: getCaretOffsetIn(codeInput), subKind: 'code' };
        }
      }

      const tableCell = anchorEl?.closest<HTMLElement>('.np-table-cell');
      if (tableCell && editor.contains(tableCell)) {
        const block = tableCell.closest<NotepadBlockElement>('.np-table-block');
        const rowEl = tableCell.closest<HTMLElement>('.np-table-row');
        const blockIndex = block ? children.indexOf(block) : -1;
        if (block && rowEl && blockIndex >= 0) {
          const rows = Array.from(block.querySelectorAll<HTMLElement>('.np-table-row'));
          const row = rows.indexOf(rowEl);
          const cells = Array.from(rowEl.querySelectorAll<HTMLElement>('.np-table-cell'));
          const col = cells.indexOf(tableCell);
          if (row >= 0 && col >= 0) {
            return { blockIndex, offset: getCaretOffsetIn(tableCell), subKind: 'table', row, col };
          }
        }
      }

      const block = currentBlock();
      if (!block) return null;
      const blockIndex = children.indexOf(block);
      if (blockIndex < 0) return null;
      return { blockIndex, offset: getCaretOffsetIn(block), subKind: 'text' };
    },
    restoreCaret: (snapshot: {
      blockIndex: number;
      offset: number;
      subKind: 'text' | 'code' | 'table';
      row?: number;
      col?: number;
    } | null): boolean => {
      if (!snapshot) return false;
      ensureStructure();
      const children = Array.from(editor.children) as NotepadBlockElement[];
      if (children.length === 0) return false;
      let block: NotepadBlockElement | null = children[Math.max(0, Math.min(snapshot.blockIndex, children.length - 1))];
      if (block.classList.contains('np-folded-hidden')) {
        block = prevVisibleSibling(block) || nextVisibleSibling(block);
      }
      if (!block) return false;

      if (snapshot.subKind === 'code' && block.classList.contains('np-code-block')) {
        const codeInput = block.querySelector<HTMLElement>('.np-code-input');
        if (codeInput) {
          codeInput.focus({ preventScroll: true });
          placeCaretAtOffset(codeInput, snapshot.offset);
          return true;
        }
      }

      if (snapshot.subKind === 'table' && block.classList.contains('np-table-block')) {
        const rows = Array.from(block.querySelectorAll<HTMLElement>('.np-table-row'));
        const rowEl = rows[Math.max(0, Math.min(snapshot.row ?? 0, rows.length - 1))];
        const cells = rowEl ? Array.from(rowEl.querySelectorAll<HTMLElement>('.np-table-cell')) : [];
        const cell = cells[Math.max(0, Math.min(snapshot.col ?? 0, cells.length - 1))];
        if (cell) {
          cell.focus({ preventScroll: true });
          placeCaretAtOffset(cell, snapshot.offset);
          return true;
        }
      }

      if (isAtomicBlock(block)) {
        block = prevVisibleSibling(block) || nextVisibleSibling(block);
      }
      if (!block || isAtomicBlock(block)) return false;

      editor.focus({ preventScroll: true });
      placeCaretAtOffset(block, snapshot.offset);
      return true;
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
      history.resetHistory();
      setStatus(t('notepad.cleared'));
      showToast(t('notepad.clearedToast'));
      placeCaret(editor.firstElementChild, false);
    }
  };
}
