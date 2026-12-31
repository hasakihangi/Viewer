import { t } from '../i18n.js';
import { showContextMenu, hideContextMenu } from '../modal.js';
import type { ContextMenuItem } from '../modal.js';
import { applyContextMenuLayout, type ContextMenuId } from '../context-menus.js';
import { bridge, mediaUrl } from '../state.js';
import { matchesKeybinding } from '../keybindings.js';
import { openNoteImageLightbox, renderRectsToSvg, applyCropToImageFrame, normalizeCrop } from '../note-lightbox.js';
import type {
  AnnotationRect,
  ImageCrop,
  NoteBlock,
  NotepadBlockElement,
  NotepadController,
  NotepadSaveResponse
} from '../types/notepad.js';
import {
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
  extractTableColWidthsFromElement,
  parseTableColsComment,
  stripLeadingTabs,
  cleanText,
  extractBlockText,
  renderInlineFormattingInto,
  syncInlineFormattingIn
} from './utils.js';
import {
  placeCaret,
  placeCaretAtOffset,
  placeCaretAtRawOffset,
  getCaretOffsetIn,
  currentBlockIn,
  getCaretRawOffsetIn,
  isAtomicBlock,
  isSelectableAtomic,
  isEmptyTextBlock,
  isCaretAtStartOf,
  isCaretAtEndOf,
  isCaretOnEdgeVisualLine
} from './caret.js';
import {
  updateIndentGuidesIn,
  findMatchingCloseBlock,
  updateCollapsibleSectionsIn,
  nextVisibleSibling,
  prevVisibleSibling
} from './folding.js';
import { createSaveEngine } from './save-engine.js';
import { createCodeBlockTools, type CodeInputElement } from './code-block.js';
import { createMathBlockTools } from './math-block.js';
import { enterPreviewBlock, expandPreviewBlockSource } from './preview-block.js';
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
  let toastTimer = 0;
  let selectedImage: NotepadBlockElement | null = null;
  let selectedClose: NotepadBlockElement | null = null;
  let selectedDivider: NotepadBlockElement | null = null;
  let lastFocusedTextBlock: NotepadBlockElement | null = null;
  let isComposing = false;
  let showEditorMenuFn: ((x: number, y: number, items: EditorMenuItem[], menuId?: ContextMenuId) => void) | null = null;

  const saveEngine = createSaveEngine({
    sourceWindowId,
    isPlainText: isPlainText ?? undefined,
    onSaved: onSaved ?? undefined,
    onDirtyChange: onDirtyChange ?? undefined,
    statusEl,
    isComposing: () => isComposing,
    serializeDom: () => serializeDom(),
    serializeForStorage: (blocks) => serializeForStorage(blocks),
    renderBlocks: (blocks) => renderBlocks(blocks),
    updateIndentGuides: () => updateIndentGuides(),
    updateEmptyState: () => updateEmptyState(),
    resetHistory: () => history.resetHistory()
  });

  const { setStatus, scheduleSave, saveNowAsync, loadNote } = saveEngine;

  const history = createHistoryManager({
    editor,
    isLoaded: () => saveEngine.isLoaded(),
    getSelectedImage: () => selectedImage,
    getSelectedClose: () => selectedClose,
    getSelectedDivider: () => selectedDivider,
    currentBlock: () => currentBlock(),
    getCaretOffsetIn: (block) => (block.dataset.type === 'text' ? getCaretRawOffsetIn(block) : getCaretOffsetIn(block)),
    renderBlocks: (blocks) => renderBlocks(blocks),
    selectImageBlock: (el) => selectImageBlock(el),
    selectCloseBlock: (el) => selectCloseBlock(el),
    selectDividerBlock: (el) => selectDividerBlock(el),
    placeCaretAtOffset: (el, offset) => {
      if (el && el.dataset.type === 'text') {
        syncInlineFormattingIn(el, offset);
        placeCaretAtRawOffset(el, offset);
        lastFocusedTextBlock = el as NotepadBlockElement;
      } else {
        placeCaretAtOffset(el, offset);
      }
    },
    focusBlock: (block, fromBottom) => focusBlock(block, fromBottom),
    scheduleSave: () => scheduleSave()
  });

  function showToast(message: string): void {
    if (!toastEl) return;
    window.clearTimeout(toastTimer);
    toastEl.textContent = message;
    toastEl.hidden = false;
    toastTimer = window.setTimeout(() => {
      toastEl.hidden = true;
    }, 2400);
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

  const { createMathBlock } = createMathBlockTools({
    isComposing: () => isComposing,
    saveNowAsync: (opts) => saveNowAsync(opts),
    scheduleSave: () => scheduleSave(),
    ensureStructure: () => ensureStructure(),
    createTextBlock: (text, renderMath) => createTextBlock(text, renderMath),
    placeCaret: (el, atEnd) => placeCaret(el, atEnd),
    focusBlock: (block, fromBottom) => focusBlock(block, fromBottom),
    clearAtomicSelections: () => clearAtomicSelections(),
    selectMathBlockElement: (block) => selectCodeBlockElement(block as NotepadBlockElement),
    selectEntireNote: () => selectEntireNote()
  });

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
    updateIndentGuides: () => updateIndentGuides(),
    selectCodeBlockElement: (block) => selectCodeBlockElement(block as NotepadBlockElement),
    selectEntireNote: () => selectEntireNote()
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

  function currentBlock(): NotepadBlockElement | null {
    return currentBlockIn(editor);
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
    if (blockEl.dataset.type === 'math' || blockEl.dataset.type === 'code') {
      clearAtomicSelections();
      if (!enterPreviewBlock(blockEl, fromBottom) && blockEl.dataset.type === 'code') {
        const input = blockEl.querySelector<CodeInputElement>('.np-code-input');
        if (input) {
          input.focus();
          const pos = fromBottom ? input.value.length : 0;
          input.setSelectionRange(pos, pos);
        }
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

  function syncTextBlockInlineAt(block: NotepadBlockElement, rawOffset: number): void {
    if (block.dataset.type !== 'text') return;
    if (lastFocusedTextBlock && lastFocusedTextBlock !== block && lastFocusedTextBlock.parentNode === editor) {
      renderInlineFormattingInto(lastFocusedTextBlock);
    }
    syncInlineFormattingIn(block, rawOffset);
    placeCaretAtRawOffset(block, rawOffset);
    lastFocusedTextBlock = block;
  }

  function syncActiveTextBlockMath(): void {
    if (isComposing) return;
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed) return;
    const block = currentBlock();
    if (lastFocusedTextBlock && lastFocusedTextBlock !== block && lastFocusedTextBlock.parentNode === editor) {
      renderInlineFormattingInto(lastFocusedTextBlock);
    }
    if (block && block.dataset.type === 'text') {
      const offset = getCaretRawOffsetIn(block);
      if (syncInlineFormattingIn(block, offset)) {
        placeCaretAtRawOffset(block, offset);
      }
      lastFocusedTextBlock = block;
    } else {
      lastFocusedTextBlock = null;
    }
  }

  function updateIndentGuides(): void {
    updateIndentGuidesIn(editor);
  }

  function updateCollapsibleSections(): void {
    updateCollapsibleSectionsIn(editor);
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
          syntax: el.dataset.syntax === 'md' ? 'md' : 'at',
          colWidths: extractTableColWidthsFromElement(el)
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
        out.push({
          type: 'text',
          text: serializeTableBlock(
            block.rows || [],
            block.tabLevel || 0,
            block.syntax === 'md' ? 'md' : 'at',
            block.colWidths
          )
        });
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
          syntax: block.syntax === 'md' ? 'md' : 'at',
          colWidths: block.colWidths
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
        let tableColWidths: number[] | undefined;
        let pendingColsComment: { tabLevel: number; colWidths: number[]; rawLine: string } | null = null;
        const flushPendingColsComment = (): void => {
          if (!pendingColsComment) return;
          editor.appendChild(createTextBlock(pendingColsComment.rawLine, true));
          pendingColsComment = null;
        };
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
              editor.appendChild(createTableBlock(parseTableLines(tableRawLines, tableTabs), {
                tabLevel: tableTabs,
                syntax: 'at',
                colWidths: tableColWidths
              }));
              inTable = false;
              tableTabs = 0;
              tableOpenRaw = '';
              tableRawLines = [];
              tableColWidths = undefined;
            } else {
              tableRawLines.push(line);
            }
            continue;
          }
          if (!inMath) {
            const colsComment = parseTableColsComment(line);
            if (colsComment) {
              flushPendingColsComment();
              pendingColsComment = { ...colsComment, rawLine: line };
              continue;
            }
            const codeOpen = line.match(CODE_OPEN_REGEX);
            if (codeOpen) {
              flushPendingColsComment();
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
              if (pendingColsComment && pendingColsComment.tabLevel === tableTabs) {
                tableColWidths = pendingColsComment.colWidths;
                pendingColsComment = null;
              } else {
                flushPendingColsComment();
                tableColWidths = undefined;
              }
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
                let mdColWidths: number[] | undefined;
                if (pendingColsComment && pendingColsComment.tabLevel === mdTabs) {
                  mdColWidths = pendingColsComment.colWidths;
                  pendingColsComment = null;
                } else {
                  flushPendingColsComment();
                }
                editor.appendChild(createTableBlock(parseMdTableLines(line, bodyLines, mdTabs), {
                  tabLevel: mdTabs,
                  syntax: 'md',
                  colWidths: mdColWidths
                }));
                lineIdx = nextIdx - 1;
                continue;
              }
            }
            flushPendingColsComment();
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
        flushPendingColsComment();
      }
    }

    ensureStructure();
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
    if (!findMatchingCloseBlock(heading)) {
      const closeBlock = createCloseBlock(level);
      heading.after(closeBlock);
    }
    ensureStructure();
    placeCaret(heading, true);
    return true;
  }

  function maybeConvertClose(block: NotepadBlockElement | null): boolean {
    if (!block || block.dataset.type !== 'text') return false;
    const text = extractBlockText(block);
    const match = text.match(/^\s*(<{1,6}) $/);
    if (!match) return false;

    const closeBlock = createCloseBlock(match[1].length);
    block.replaceWith(closeBlock);
    ensureStructure();
    selectCloseBlock(closeBlock);
    closeBlock.scrollIntoView({ block: 'nearest' });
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
      const matchingClose = block.dataset.type === 'heading' ? findMatchingCloseBlock(block) : null;
      block.remove();
      if (matchingClose && matchingClose.parentNode === editor) {
        if (selectedClose === matchingClose) clearCloseSelection();
        matchingClose.remove();
      }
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
    getRootDir: () => saveEngine.getRootDir(),
    getNotePath: () => saveEngine.getNotePath(),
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

    const rawRange = sel.getRangeAt(0);
    if (!editor.contains(rawRange.startContainer) && !editor.contains(rawRange.endContainer)) {
      return false;
    }

    return history.commitDiscreteEdit(() => {
      const range = rawRange.cloneRange();
      if (!editor.contains(range.startContainer)) range.setStart(editor, 0);
      if (!editor.contains(range.endContainer)) range.setEnd(editor, editor.childNodes.length);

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

      const pairedCloses = new Map<NotepadBlockElement, NotepadBlockElement>();
      for (const child of editor.children) {
        const el = child as NotepadBlockElement;
        if (el.dataset.type !== 'heading') continue;
        let intersects = false;
        try {
          intersects = range.intersectsNode(el);
        } catch {
          intersects = false;
        }
        if (intersects) {
          const closeEl = findMatchingCloseBlock(el);
          if (closeEl) pairedCloses.set(el, closeEl);
        }
      }

      const removeOrphanedHeadingCloses = (): void => {
        for (const [headingEl, closeEl] of pairedCloses) {
          if (headingEl.parentNode !== editor && closeEl.parentNode === editor) {
            if (selectedClose === closeEl) clearCloseSelection();
            closeEl.remove();
          }
        }
      };

      range.deleteContents();

      if (startBlock && startBlock === endBlock && startBlock.parentNode === editor && isEditableBlock(startBlock)) {
        removeOrphanedHeadingCloses();
        if (extractBlockText(startBlock) === '') {
          startBlock.innerHTML = '';
          startBlock.appendChild(document.createElement('br'));
          ensureStructure();
          placeCaret(startBlock, false);
        } else {
          ensureStructure();
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } else if (
        startBlock
        && endBlock
        && startBlock !== endBlock
        && startBlock.parentNode === editor
        && endBlock.parentNode === editor
        && isEditableBlock(startBlock)
        && isEditableBlock(endBlock)
      ) {
        const prefix = extractBlockText(startBlock);
        const merged = prefix + extractBlockText(endBlock);
        startBlock.textContent = merged;
        if (!merged) startBlock.appendChild(document.createElement('br'));
        endBlock.remove();
        removeOrphanedHeadingCloses();
        ensureStructure();
        if (startBlock.dataset.type === 'text') {
          syncTextBlockInlineAt(startBlock, prefix.length);
        } else {
          placeCaretAtOffset(startBlock, prefix.length);
        }
      } else if (startBlock && startBlock.parentNode === editor && isEditableBlock(startBlock)) {
        removeOrphanedHeadingCloses();
        const empty = extractBlockText(startBlock) === '';
        if (empty) {
          startBlock.innerHTML = '';
          startBlock.appendChild(document.createElement('br'));
        }
        ensureStructure();
        placeCaret(startBlock, !empty);
      } else if (endBlock && endBlock.parentNode === editor && isEditableBlock(endBlock)) {
        removeOrphanedHeadingCloses();
        if (extractBlockText(endBlock) === '') {
          endBlock.innerHTML = '';
          endBlock.appendChild(document.createElement('br'));
        }
        ensureStructure();
        placeCaret(endBlock, false);
      } else {
        removeOrphanedHeadingCloses();
        ensureStructure();
        let target: Element | null = editor.firstElementChild;
        if (prevSibling && prevSibling.parentNode === editor) {
          const prevEl = prevSibling instanceof Element ? prevSibling : null;
          target = prevEl?.nextElementSibling || prevEl;
        }
        if (target) focusBlock(target, false);
      }

      clearAtomicSelections();
      clearAllInSelection();
      scheduleSave();
      return true;
    });
  }

  function updateVisualSelectionHighlights(): void {
    const activeInner = document.activeElement instanceof Element
      ? document.activeElement.closest('.np-code-input, .np-math-input, .np-table-cell')
      : null;
    if (activeInner) {
      clearAllInSelection();
      return;
    }
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed || !editor.contains(sel.anchorNode)) {
      clearAllInSelection();
      return;
    }
    clearImageSelection();
    clearCloseSelection();
    const range = sel.getRangeAt(0);
    for (const el of editor.querySelectorAll('.np-image, .np-code-block, .np-close, .np-divider, .np-math-block, .np-table-block')) {
      let inside = false;
      try {
        inside = range.intersectsNode(el);
      } catch {
        inside = false;
      }
      el.classList.toggle('in-selection', inside);
    }
  }

  function blurActivePreviewInput(): void {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.closest('.np-math-input, .np-code-input')) {
      active.blur();
    }
  }

  function selectEntireNote(): void {
    blurActivePreviewInput();
    clearAtomicSelections();
    editor.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (sel) {
      const range = document.createRange();
      range.selectNodeContents(editor);
      sel.removeAllRanges();
      sel.addRange(range);
    }
    updateVisualSelectionHighlights();
  }

  function extendSelectionToDocumentEdge(toStart: boolean): boolean {
    blurActivePreviewInput();
    const sel = window.getSelection();
    if (!sel) return false;

    const selectedAtomic = selectedImage || selectedClose || selectedDivider;
    let anchorNode: Node | null = null;
    let anchorOffset = 0;

    if (selectedAtomic && selectedAtomic.parentNode === editor) {
      const idx = Array.from(editor.children).indexOf(selectedAtomic);
      if (idx < 0) return false;
      anchorNode = editor;
      anchorOffset = toStart ? idx + 1 : idx;
      clearAtomicSelections();
      editor.focus({ preventScroll: true });
    } else {
      if (sel.rangeCount === 0 || !sel.anchorNode || !editor.contains(sel.anchorNode)) {
        return false;
      }
      anchorNode = sel.anchorNode;
      anchorOffset = sel.anchorOffset;
    }

    const targetOffset = toStart ? 0 : editor.childNodes.length;
    sel.setBaseAndExtent(anchorNode, anchorOffset, editor, targetOffset);
    updateVisualSelectionHighlights();
    return true;
  }

  function selectBlockSpan(children: NotepadBlockElement[], startIdx: number, endIdx: number): void {
    if (children.length === 0) return;
    const s = Math.max(0, Math.min(startIdx, children.length - 1));
    const e = Math.max(s, Math.min(endIdx, children.length - 1));
    clearAtomicSelections();
    editor.focus({ preventScroll: true });
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    if (s === 0 && e === children.length - 1) {
      range.selectNodeContents(editor);
    } else if (s === e && (children[s].dataset.type === 'text' || children[s].dataset.type === 'heading')) {
      range.selectNodeContents(children[s]);
    } else {
      range.setStartBefore(children[s]);
      range.setEndAfter(children[e]);
    }
    sel.removeAllRanges();
    sel.addRange(range);
    updateVisualSelectionHighlights();
  }

  function selectCodeBlockElement(block: NotepadBlockElement): void {
    const children = Array.from(editor.children) as NotepadBlockElement[];
    const idx = children.indexOf(block);
    if (idx < 0) return;
    selectBlockSpan(children, idx, idx);
  }

  function getCurrentSelectionBlockSpan(
    children: NotepadBlockElement[]
  ): { startIdx: number; endIdx: number; fullBlocks: boolean } | null {
    if (children.length === 0) return null;
    const selectedAtomic = selectedImage || selectedClose || selectedDivider;
    if (selectedAtomic) {
      const idx = children.indexOf(selectedAtomic);
      return idx >= 0 ? { startIdx: idx, endIdx: idx, fullBlocks: true } : null;
    }

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return null;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.startContainer) && !editor.contains(range.endContainer)) return null;

    const topBlockOf = (node: Node | null): NotepadBlockElement | null => {
      if (!node || node === editor || !editor.contains(node)) return null;
      let cur: Node | null = node;
      while (cur && cur.parentNode !== editor) cur = cur.parentNode;
      return cur instanceof HTMLElement ? (cur as NotepadBlockElement) : null;
    };

    if (range.collapsed) {
      if (range.startContainer === editor) {
        const idx = Math.max(0, Math.min(range.startOffset, children.length - 1));
        return { startIdx: idx, endIdx: idx, fullBlocks: false };
      }
      const blk = topBlockOf(range.startContainer);
      const idx = blk ? children.indexOf(blk) : -1;
      return idx >= 0 ? { startIdx: idx, endIdx: idx, fullBlocks: false } : null;
    }

    let startIdx = 0;
    let atStart = false;
    if (range.startContainer === editor) {
      startIdx = Math.max(0, Math.min(range.startOffset, children.length - 1));
      atStart = true;
    } else {
      const startBlock = topBlockOf(range.startContainer);
      if (!startBlock) return null;
      startIdx = children.indexOf(startBlock);
      if (startIdx < 0) return null;
      if (isAtomicBlock(startBlock)) {
        atStart = true;
      } else {
        const probe = document.createRange();
        probe.selectNodeContents(startBlock);
        probe.setEnd(range.startContainer, range.startOffset);
        atStart = probe.toString().length === 0;
      }
    }

    let endIdx = children.length - 1;
    let atEnd = false;
    if (range.endContainer === editor) {
      endIdx = Math.max(startIdx, Math.min(range.endOffset - 1, children.length - 1));
      atEnd = true;
    } else {
      const endBlock = topBlockOf(range.endContainer);
      if (!endBlock) return null;
      endIdx = children.indexOf(endBlock);
      if (endIdx < 0) return null;
      if (isAtomicBlock(endBlock)) {
        atEnd = true;
      } else {
        const probe = document.createRange();
        probe.selectNodeContents(endBlock);
        probe.setStart(range.endContainer, range.endOffset);
        atEnd = probe.toString().length === 0;
      }
    }

    return { startIdx, endIdx: Math.max(startIdx, endIdx), fullBlocks: atStart && atEnd };
  }

  function performProgressiveSelectAll(): void {
    const children = Array.from(editor.children) as NotepadBlockElement[];
    if (children.length === 0) {
      selectEntireNote();
      return;
    }

    const current = getCurrentSelectionBlockSpan(children);
    if (!current) {
      selectEntireNote();
      return;
    }

    const { startIdx, endIdx, fullBlocks } = current;
    const candidates: Array<{ start: number; end: number }> = [];

    for (let i = 0; i < children.length; i++) {
      const el = children[i];
      if (el.dataset.type !== 'heading') continue;
      const level = Number(el.dataset.level) || 1;
      const closeEl = findMatchingCloseBlock(el);
      if (closeEl) {
        const closeIdx = children.indexOf(closeEl);
        if (closeIdx > i) {
          if (closeIdx > i + 1) {
            candidates.push({ start: i + 1, end: closeIdx - 1 });
          }
          candidates.push({ start: i, end: closeIdx });
        }
      } else {
        let implicitEnd = children.length - 1;
        for (let j = i + 1; j < children.length; j++) {
          const cur = children[j];
          const curType = cur.dataset.type;
          const curLevel = Number(cur.dataset.level) || 1;
          if ((curType === 'heading' && curLevel <= level) || (curType === 'close' && curLevel < level)) {
            implicitEnd = j - 1;
            break;
          }
        }
        if (implicitEnd >= i + 1) {
          candidates.push({ start: i + 1, end: implicitEnd });
        }
        candidates.push({ start: i, end: implicitEnd });
      }
    }

    candidates.push({ start: 0, end: children.length - 1 });

    const enclosing = candidates
      .filter((c) => c.start <= startIdx && c.end >= endIdx)
      .sort((a, b) => {
        const spanDiff = (a.end - a.start) - (b.end - b.start);
        if (spanDiff !== 0) return spanDiff;
        return b.start - a.start;
      });

    for (const cand of enclosing) {
      if (fullBlocks && cand.start === startIdx && cand.end === endIdx) {
        continue;
      }
      selectBlockSpan(children, cand.start, cand.end);
      return;
    }

    selectEntireNote();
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
      const offset = getCaretRawOffsetIn(block);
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
        syncTextBlockInlineAt(block, Math.max(0, offset - removed));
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
        focusBlock(mathBlock, false);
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
      const splitOffset = getCaretRawOffsetIn(block);
      const rawLine = extractBlockText(block);
      const leading = rawLine.slice(0, splitOffset);
      const trailing = rawLine.slice(splitOffset);

      if (leading === '') {
        block.innerHTML = '';
        block.appendChild(document.createElement('br'));
      } else {
        block.textContent = leading;
        renderInlineFormattingInto(block);
      }

      const indent = (leading.match(/^[\t ]*/) || [''])[0];
      const next = createTextBlock(indent + trailing, true);
      block.after(next);
      syncTextBlockInlineAt(next, indent.length);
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
        if (!maybeConvertSingleLineMath(block)) {
          syncActiveTextBlockMath();
        }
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
      saveEngine.onCompositionUpdate();
    });
    editor.addEventListener('compositionend', () => {
      isComposing = false;
      const wasRange = history.getPendingWasRange();
      handleEditorInput('insertFromComposition', wasRange);
      history.clearPendingInput();
      saveEngine.onCompositionEnd();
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
        clientX >= rect.left - 26 &&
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

    function getBlockIndexOfNode(node: Node | null, offset: number): number {
      if (!node) return -1;
      if (node === editor) return Math.min(offset, editor.children.length);
      let cur: Node | null = node;
      while (cur && cur.parentNode !== editor) {
        cur = cur.parentNode;
      }
      if (!cur) return -1;
      return Array.from(editor.children).indexOf(cur as Element);
    }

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
      if (firstEl && isAtomicBlock(firstEl)) {
        const firstRect = firstEl.getBoundingClientRect();
        if (event.target === editor && event.clientY < firstRect.bottom) {
          dragMode = 'from-top';
          return;
        }
      }

      dragMode = 'native';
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
          if (firstEl && isAtomicBlock(firstEl)) {
            const firstRect = firstEl.getBoundingClientRect();
            if (event.clientY > firstRect.top + 8 || event.clientX > firstRect.left + 16) {
              sel.setBaseAndExtent(editor, 0, editor, 1);
              updateVisualSelectionHighlights();
            }
          }
        }
        return;
      }

      if (dragMode === 'native') {
        if (!dragAnchorNode && sel.rangeCount > 0 && editor.contains(sel.anchorNode)) {
          dragAnchorNode = sel.anchorNode;
          dragAnchorOffset = sel.anchorOffset;
        }
        if (!dragAnchorNode || !editor.contains(dragAnchorNode)) return;
        if (dx < 4 && dy < 4) return;

        const children = Array.from(editor.children) as NotepadBlockElement[];
        const anchorBlockIdx = getBlockIndexOfNode(dragAnchorNode, dragAnchorOffset);
        if (anchorBlockIdx < 0) return;

        const firstEl = children[0];
        if (firstEl && isAtomicBlock(firstEl)) {
          const firstRect = firstEl.getBoundingClientRect();
          if (event.clientY < firstRect.top) {
            sel.setBaseAndExtent(dragAnchorNode, dragAnchorOffset, editor, 0);
            updateVisualSelectionHighlights();
            return;
          }
        }

        for (let i = 0; i < children.length; i++) {
          const child = children[i];
          if (!isAtomicBlock(child) || child.classList.contains('np-folded-hidden')) continue;
          const rect = child.getBoundingClientRect();
          if (rect.height <= 0) continue;
          if (event.clientY >= rect.top && event.clientY <= rect.bottom) {
            const midY = rect.top + rect.height * 0.5;
            if (anchorBlockIdx > i) {
              const targetIdx = event.clientY <= midY ? i : i + 1;
              sel.setBaseAndExtent(dragAnchorNode, dragAnchorOffset, editor, targetIdx);
              updateVisualSelectionHighlights();
            } else if (anchorBlockIdx < i) {
              const targetIdx = event.clientY >= midY ? i + 1 : i;
              sel.setBaseAndExtent(dragAnchorNode, dragAnchorOffset, editor, targetIdx);
              updateVisualSelectionHighlights();
            }
            return;
          }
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

      if (targetEl?.closest('.np-math-block')) {
        return;
      }

      const inlineMath = targetEl?.closest<HTMLElement>('.np-math-inline');
      if (inlineMath) {
        const block = inlineMath.closest<NotepadBlockElement>('.np-block');
        if (block && block.dataset.type === 'text') {
          event.preventDefault();
          clearAtomicSelections();
          let rawStart = 0;
          for (const child of block.childNodes) {
            if (child === inlineMath) break;
            if (child.nodeType === Node.TEXT_NODE) {
              rawStart += cleanText(child.nodeValue || '').length;
            } else if (child.nodeType === Node.ELEMENT_NODE) {
              const el = child as HTMLElement;
              if (el.classList.contains('np-math-inline')) {
                rawStart += ('$' + (el.dataset.tex || '') + '$').length;
              } else if (el.classList.contains('np-bold')) {
                rawStart += 2 + extractBlockText(el).length + 2;
              } else {
                rawStart += extractBlockText(el).length;
              }
            }
          }
          const rawLen = ('$' + (inlineMath.dataset.tex || '') + '$').length;
          const rect = inlineMath.getBoundingClientRect();
          const targetOffset = event.clientX >= rect.left + rect.width / 2
            ? rawStart + Math.max(1, rawLen - 1)
            : rawStart + 1;
          editor.focus({ preventScroll: true });
          syncTextBlockInlineAt(block, targetOffset);
          return;
        }
      }

      clearAtomicSelections();
      window.setTimeout(syncActiveTextBlockMath, 0);
    });

    editor.addEventListener('dblclick', (event) => {
      const targetEl = event.target instanceof Element ? event.target : null;
      const figure = targetEl?.closest<NotepadBlockElement>('.np-image');
      const curRoot = saveEngine.getRootDir();
      const curNote = saveEngine.getNotePath();
      if (!figure || !curRoot || !curNote) return;
      event.preventDefault();
      event.stopPropagation();
      const frame = figure.querySelector<HTMLElement>('.np-image-frame');
      const img = figure.querySelector<HTMLImageElement>('img');
      const svg = figure.querySelector<SVGSVGElement>('.np-img-overlay');
      void openNoteImageLightbox({
        rootDir: curRoot,
        notePath: curNote,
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

      if (matchesKeybinding(event, 'notepadSelectAllDocument')) {
        event.preventDefault();
        event.stopPropagation();
        selectEntireNote();
        return;
      }

      if (matchesKeybinding(event, 'notepadSelectAll')) {
        event.preventDefault();
        event.stopPropagation();
        performProgressiveSelectAll();
        return;
      }

      if (
        !inInnerInput
        && (event.ctrlKey || event.metaKey)
        && event.shiftKey
        && !event.altKey
        && (event.key === 'Home' || event.key === 'End')
      ) {
        if (extendSelectionToDocumentEdge(event.key === 'Home')) {
          event.preventDefault();
          return;
        }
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
        if ((selectedClose || selectedDivider) && matchesKeybinding(event, 'notepadCopy')) {
          event.preventDefault();
          const text = selectedClose
            ? '<'.repeat(Math.min(6, Math.max(1, Number(selectedClose.dataset.level) || 1)))
            : '---';
          void navigator.clipboard?.writeText?.(text).catch(() => {});
          return;
        }
        if ((selectedClose || selectedDivider) && matchesKeybinding(event, 'notepadCut')) {
          event.preventDefault();
          const target = selectedClose || selectedDivider;
          const text = selectedClose
            ? '<'.repeat(Math.min(6, Math.max(1, Number(selectedClose.dataset.level) || 1)))
            : '---';
          void navigator.clipboard?.writeText?.(text).catch(() => {});
          deleteBlockAndFocus(target, false);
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
            const offset = getCaretRawOffsetIn(block);
            syncTextBlockInlineAt(block, offset === indentLen ? 0 : indentLen);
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
        if (
          next instanceof HTMLElement
          && next.dataset.type === 'heading'
          && (block.dataset.type === 'text' || block.dataset.type === 'heading')
        ) {
          event.preventDefault();
          history.commitDiscreteEdit(() => {
            const nextHeading = next as NotepadBlockElement;
            const matchingClose = findMatchingCloseBlock(nextHeading);
            const prefix = extractBlockText(block);
            const merged = prefix + extractBlockText(nextHeading);
            block.textContent = merged;
            if (!merged) block.appendChild(document.createElement('br'));
            nextHeading.remove();
            if (matchingClose && matchingClose.parentNode === editor) {
              if (selectedClose === matchingClose) clearCloseSelection();
              matchingClose.remove();
            }
            ensureStructure();
            if (block.dataset.type === 'text') {
              syncTextBlockInlineAt(block, prefix.length);
            } else {
              placeCaretAtOffset(block, prefix.length);
            }
            scheduleSave();
          });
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
          const offset = getCaretRawOffsetIn(block);
          if (offset > 0 && /^[\t ]+$/.test(text.slice(0, offset)) && text.length === offset) {
            if (text.endsWith('\t')) {
              event.preventDefault();
              const next = text.slice(0, -1);
              block.textContent = next;
              if (!next) block.appendChild(document.createElement('br'));
              syncTextBlockInlineAt(block, next.length);
              scheduleSave();
              return;
            }
          }
        }

        if (isCaretAtStartOf(block)) {
          if (block.dataset.type === 'heading') {
            event.preventDefault();
            history.commitDiscreteEdit(() => {
              const matchingClose = findMatchingCloseBlock(block);
              const text = extractBlockText(block);
              const plain = createTextBlock(text);
              block.replaceWith(plain);
              if (matchingClose && matchingClose.parentNode === editor) {
                if (selectedClose === matchingClose) clearCloseSelection();
                matchingClose.remove();
              }
              ensureStructure();
              placeCaret(plain, false);
              scheduleSave();
            });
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

      if (!hasRangeSelection && (selectedClose || selectedDivider)) {
        event.preventDefault();
        const target = selectedClose || selectedDivider;
        const text = selectedClose
          ? '<'.repeat(Math.min(6, Math.max(1, Number(selectedClose.dataset.level) || 1)))
          : '---';
        if (event.clipboardData) event.clipboardData.setData('text/plain', text);
        else void navigator.clipboard?.writeText?.(text).catch(() => {});
        deleteBlockAndFocus(target, false);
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

      const codeInput = anchorEl?.closest<CodeInputElement>('.np-code-input');
      if (codeInput && editor.contains(codeInput)) {
        const block = codeInput.closest<NotepadBlockElement>('.np-code-block');
        const blockIndex = block ? children.indexOf(block) : -1;
        if (blockIndex >= 0) {
          return { blockIndex, offset: codeInput.selectionStart, subKind: 'code' };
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
      return {
        blockIndex,
        offset: block.dataset.type === 'text' ? getCaretRawOffsetIn(block) : getCaretOffsetIn(block),
        subKind: 'text'
      };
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
        expandPreviewBlockSource(block);
        const codeInput = block.querySelector<CodeInputElement>('.np-code-input');
        if (codeInput) {
          codeInput.focus({ preventScroll: true });
          codeInput.setSelectionRange(snapshot.offset, snapshot.offset);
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
      if (block.dataset.type === 'text') {
        syncTextBlockInlineAt(block, snapshot.offset);
      } else {
        placeCaretAtOffset(block, snapshot.offset);
      }
      return true;
    },
    getState: () => ({
      rootDir: saveEngine.getRootDir(),
      notePath: saveEngine.getNotePath(),
      loaded: saveEngine.isLoaded(),
      dirty: saveEngine.isDirty(),
      isComposing
    }),
    clearAll: async () => {
      const curRoot = saveEngine.getRootDir();
      const curNote = saveEngine.getNotePath();
      if (!curRoot || !curNote) return;
      saveEngine.clearSaveTimers();
      await bridge.notepadClearNote(curRoot, curNote);
      renderBlocks([]);
      saveEngine.resetAfterClear();
      history.resetHistory();
      setStatus(t('notepad.cleared'));
      showToast(t('notepad.clearedToast'));
      placeCaret(editor.firstElementChild, false);
    }
  };
}
