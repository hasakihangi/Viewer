import { t } from '../i18n.js';
import { bridge } from '../state.js';
import type {
  AnnotationRect,
  ImageCrop,
  NoteBlock,
  NotepadBlockElement,
  NotepadImageResult,
  NotepadInternalPasteResponse,
  NotepadMixedPayload
} from '../types/notepad.js';
import type { CodeBlockOptions, CodeInputElement } from './code-block.js';
import type { TableBlockOptions } from './table-block.js';
import {
  matchPasteCodeFenceOpen,
  isPasteCodeFenceClose,
  normalizePastedCode,
  TABLE_OPEN_REGEX,
  TABLE_CLOSE_REGEX,
  DIVIDER_LINE_REGEX,
  MD_HEADING_LINE_REGEX,
  MD_HEADING_CLOSING_HASHES_REGEX,
  serializeCodeFence,
  serializeTableBlock,
  parseTableLines,
  parseMdTableLines,
  getLeadingTabsCount,
  isMdTableRowLine,
  isMdTableSeparatorLine,
  extractTableRowsFromElement,
  extractTableColWidthsFromElement,
  parseTableColsComment,
  stripLeadingTabs,
  cleanText,
  readBlobAsDataUrl,
  extractBlockText,
  renderInlineFormattingInto
} from './utils.js';

export interface ClipboardToolsDeps {
  editor: HTMLElement;
  getRootDir: () => string;
  getNotePath: () => string;
  isPlainText?: (() => boolean) | null;
  showToast: (message: string) => void;
  serializeDom: () => NoteBlock[];
  currentBlock: () => NotepadBlockElement | null;
  isAtomicBlock: (el: Element | null | undefined) => boolean;
  placeCaret: (el: Element | null, atEnd?: boolean) => void;
  ensureStructure: () => void;
  scheduleSave: () => void;
  commitDiscreteEdit: <T>(fn: () => T) => T;
  createTextBlock: (text?: string, renderMath?: boolean) => HTMLDivElement;
  createHeadingBlock: (level: number, text?: string) => HTMLDivElement;
  createCloseBlock: (level: number) => HTMLDivElement;
  createDividerBlock: () => HTMLDivElement;
  createMathBlock: (tex?: string) => HTMLDivElement;
  createCodeBlock: (code?: string, options?: CodeBlockOptions) => HTMLDivElement;
  createTableBlock: (rows?: string[][], options?: TableBlockOptions) => HTMLDivElement;
  createImageBlock: (file: string, fullPath: string, rects?: AnnotationRect[], crop?: ImageCrop | null) => NotepadBlockElement;
  insertImageBlockAtCaret: (file: string, fullPath: string) => void;
  maybeConvertHeading: (block: NotepadBlockElement | null) => boolean;
  maybeConvertSingleLineMath: (block: NotepadBlockElement | null) => boolean;
  deleteBlockAndFocus: (block: NotepadBlockElement | null, preferPrev?: boolean) => void;
}

export interface ClipboardTools {
  pasteImageFromClipboard(imageBlobs: Blob[]): Promise<boolean>;
  insertPlainTextAtCaret(rawText: string): void;
  insertInternalBlocksAtCaret(blocks: NoteBlock[]): void;
  copyInternalPayload(blocks: NoteBlock[], text: string, images: string[]): Promise<boolean>;
  pasteInternalClipboard(): Promise<boolean>;
  buildAllPayload(): NotepadMixedPayload;
  copySingleImage(fileOrPath: string | null | undefined): Promise<boolean>;
  cutSingleImageBlock(imgBlock: NotepadBlockElement | null): Promise<void>;
  copyMixedPayload(text: string, images: string[]): Promise<void>;
}

interface InternalClipboardCopyResponse {
  ok?: boolean;
  imageCount?: number;
  systemCopied?: boolean;
  systemImageCount?: number;
  hasText?: boolean;
}

interface CopyMixedResponse {
  ok?: boolean;
  imageCount?: number;
}

export function extractSelectionBlocks(fragment: DocumentFragment): NoteBlock[] {
  const blocks: NoteBlock[] = [];
  let inlineBuf = '';

  function flushInline(): void {
    if (!inlineBuf) return;
    for (const line of inlineBuf.split('\n')) {
      blocks.push({ type: 'text', text: line });
    }
    inlineBuf = '';
  }

  function walkNode(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      inlineBuf += cleanText(node.nodeValue || '');
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.classList.contains('np-img-actions')) return;

    if (el.classList.contains('np-math-inline')) {
      inlineBuf += '$' + (el.dataset.tex || '') + '$';
      return;
    }

    if (el.classList.contains('np-bold')) {
      inlineBuf += '**' + extractBlockText(el) + '**';
      return;
    }

    if (el.dataset.type === 'math' || el.classList.contains('np-math-block')) {
      flushInline();
      blocks.push({ type: 'math', text: el.dataset.tex || '' });
      return;
    }

    if (el.dataset.type === 'code' || el.classList.contains('np-code-block')) {
      flushInline();
      const input = el.querySelector<CodeInputElement>('.np-code-input');
      const code = input ? input.value : (el.dataset.code || '');
      blocks.push({
        type: 'code',
        text: cleanText(code),
        tabLevel: Number(el.dataset.tabLevel) || 0,
        lang: el.dataset.lang || ''
      });
      return;
    }

    if (el.dataset.type === 'table' || el.classList.contains('np-table-block')) {
      flushInline();
      blocks.push({
        type: 'table',
        rows: extractTableRowsFromElement(el),
        tabLevel: Number(el.dataset.tabLevel) || 0,
        syntax: el.dataset.syntax === 'md' ? 'md' : 'at',
        colWidths: extractTableColWidthsFromElement(el)
      });
      return;
    }

    if (el.dataset.type === 'close' || el.classList.contains('np-close')) {
      flushInline();
      blocks.push({
        type: 'close',
        level: Math.min(6, Math.max(1, Number(el.dataset.level) || 1))
      });
      return;
    }

    if (el.dataset.type === 'divider' || el.classList.contains('np-divider')) {
      flushInline();
      blocks.push({ type: 'divider' });
      return;
    }

    if (el.dataset.type === 'image' || el.classList.contains('np-image')) {
      const file = el.dataset.file || '';
      const fullPath = el.dataset.path || '';
      if (file || fullPath) {
        flushInline();
        blocks.push({ type: 'image', file, path: fullPath });
      }
      return;
    }

    if (el.tagName === 'IMG') {
      const file = el.dataset.file || '';
      const fullPath = el.dataset.path || '';
      if (file || fullPath) {
        flushInline();
        blocks.push({ type: 'image', file, path: fullPath });
      }
      return;
    }

    if (el.tagName === 'BR') {
      inlineBuf += '\n';
      return;
    }

    if (el.classList.contains('np-block')) {
      flushInline();
      if (el.dataset.type === 'heading') {
        blocks.push({
          type: 'heading',
          level: Math.min(6, Math.max(1, Number(el.dataset.level) || 1)),
          text: extractBlockText(el)
        });
      } else {
        blocks.push({ type: 'text', text: extractBlockText(el) });
      }
      return;
    }

    for (const child of el.childNodes) walkNode(child);
  }

  for (const child of fragment.childNodes) walkNode(child);
  flushInline();
  return blocks;
}

export function extractSelectionPayload(fragment: DocumentFragment): NotepadMixedPayload {
  const images: string[] = [];
  const pieces: string[] = [];

  function walkNode(node: Node): void {
    if (node.nodeType === Node.TEXT_NODE) {
      pieces.push(cleanText(node.nodeValue || ''));
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.classList.contains('np-img-actions')) return;

    if (el.classList.contains('np-math-inline')) {
      pieces.push('$' + (el.dataset.tex || '') + '$');
      return;
    }

    if (el.classList.contains('np-bold')) {
      pieces.push('**' + extractBlockText(el) + '**');
      return;
    }

    if (el.dataset.type === 'math' || el.classList.contains('np-math-block')) {
      if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');
      pieces.push(`$$\n${el.dataset.tex || ''}\n$$\n`);
      return;
    }

    if (el.dataset.type === 'code' || el.classList.contains('np-code-block')) {
      if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');
      const input = el.querySelector<CodeInputElement>('.np-code-input');
      const code = input ? input.value : (el.dataset.code || '');
      pieces.push(serializeCodeFence(code, Number(el.dataset.tabLevel) || 0, el.dataset.lang || '') + '\n');
      return;
    }

    if (el.dataset.type === 'table' || el.classList.contains('np-table-block')) {
      if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');
      const syntax = el.dataset.syntax === 'md' ? 'md' : 'at';
      pieces.push(serializeTableBlock(
        extractTableRowsFromElement(el),
        Number(el.dataset.tabLevel) || 0,
        syntax,
        extractTableColWidthsFromElement(el)
      ) + '\n');
      return;
    }

    if (el.dataset.type === 'close' || el.classList.contains('np-close')) {
      if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');
      const level = Math.min(6, Math.max(1, Number(el.dataset.level) || 1));
      pieces.push('<'.repeat(level) + '\n');
      return;
    }

    if (el.dataset.type === 'divider' || el.classList.contains('np-divider')) {
      if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) pieces.push('\n');
      pieces.push('---\n');
      return;
    }

    if (el.dataset.type === 'image' || el.classList.contains('np-image')) {
      const src = el.dataset.file || el.dataset.path || '';
      if (src) {
        if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) {
          pieces.push('\n');
        }
        images.push(src);
        pieces.push(`picture-${images.length}\n`);
      }
      return;
    }

    if (el.tagName === 'IMG') {
      const src = el.dataset.file || el.dataset.path || '';
      if (src) {
        if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) {
          pieces.push('\n');
        }
        images.push(src);
        pieces.push(`picture-${images.length}\n`);
      }
      return;
    }

    if (el.tagName === 'BR') {
      pieces.push('\n');
      return;
    }

    if (el.classList.contains('np-block')) {
      if (pieces.length > 0 && !pieces[pieces.length - 1].endsWith('\n')) {
        pieces.push('\n');
      }
      if (el.dataset.type === 'heading') {
        const level = Math.min(6, Math.max(1, Number(el.dataset.level) || 1));
        pieces.push('>'.repeat(level) + ' ' + extractBlockText(el));
      } else {
        pieces.push(extractBlockText(el));
      }
      pieces.push('\n');
      return;
    }

    for (const child of el.childNodes) walkNode(child);
  }

  for (const child of fragment.childNodes) walkNode(child);
  return { text: pieces.join('').replace(/\n+$/, ''), images };
}

export async function copyPlainTextToClipboard(text: string): Promise<void> {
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

export function createClipboardTools({
  editor,
  getRootDir,
  getNotePath,
  isPlainText = null,
  showToast,
  serializeDom,
  currentBlock,
  isAtomicBlock,
  placeCaret,
  ensureStructure,
  scheduleSave,
  commitDiscreteEdit,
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
}: ClipboardToolsDeps): ClipboardTools {
  async function pasteImageFromClipboard(imageBlobs: Blob[]): Promise<boolean> {
    const rootDir = getRootDir();
    const notePath = getNotePath();
    if (!rootDir || !notePath) return false;
    if (typeof isPlainText === 'function' && isPlainText()) return false;
    try {
      const raw = await bridge.notepadPasteImage(rootDir, notePath);
      const res = JSON.parse(raw || '{}') as NotepadImageResult;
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
          const res = JSON.parse(raw || '{}') as NotepadImageResult;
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

  function insertPlainTextAtCaret(rawText: string): void {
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
      if (block.childNodes.length === 1 && block.firstChild?.nodeName === 'BR') {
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
    const allLines = [leadingText + lines[0], ...lines.slice(1)];
    allLines[allLines.length - 1] = allLines[allLines.length - 1] + trailingText;

    const tildeFenceOpenRegex = /^[\t ]*(~{3,})/;
    let inTildeFence = false;
    let tildeFenceLen = 0;

    let cursorTarget: NotepadBlockElement | null = null;
    let replacedInitial = false;
    const emitBlock = (newEl: NotepadBlockElement): void => {
      if (!replacedInitial) {
        editor.replaceChild(newEl, block!);
        replacedInitial = true;
        cursorTarget = newEl;
      } else {
        cursorTarget!.after(newEl);
        cursorTarget = newEl;
      }
    };

    let inPasteCode = false;
    let pasteCodeTabs = 0;
    let pasteCodeFenceLen = 3;
    let pasteCodeLang = '';
    let pasteCodeOpenRaw = '';
    let pasteCodeLines: string[] = [];
    let inPasteTable = false;
    let pasteTableTabs = 0;
    let pasteTableOpenRaw = '';
    let pasteTableLines: string[] = [];
    let pasteTableColWidths: number[] | undefined;
    let pendingPasteColsComment: { tabLevel: number; colWidths: number[]; rawLine: string } | null = null;
    const flushPendingPasteCols = (): void => {
      if (!pendingPasteColsComment) return;
      emitBlock(createTextBlock(pendingPasteColsComment.rawLine, true));
      pendingPasteColsComment = null;
    };

    for (let i = 0; i < allLines.length; i++) {
      const lineText = allLines[i];
      if (i === 0 && block.dataset.type === 'heading') {
        block.textContent = lineText;
        if (!lineText) block.appendChild(document.createElement('br'));
        replacedInitial = true;
        cursorTarget = block;
        continue;
      }

      if (inPasteCode) {
        if (isPasteCodeFenceClose(lineText, pasteCodeFenceLen)) {
          const rawCodeText = pasteCodeLines.map((cl) => stripLeadingTabs(cl, pasteCodeTabs)).join('\n');
          const codeText = normalizePastedCode(rawCodeText, { dedent: true });
          emitBlock(createCodeBlock(codeText, { tabLevel: pasteCodeTabs, lang: pasteCodeLang }));
          inPasteCode = false;
          pasteCodeTabs = 0;
          pasteCodeFenceLen = 3;
          pasteCodeLang = '';
          pasteCodeOpenRaw = '';
          pasteCodeLines = [];
          continue;
        }
        pasteCodeLines.push(lineText);
        continue;
      }

      if (inTildeFence) {
        emitBlock(createTextBlock(lineText, false));
        const trimmed = lineText.replace(/^[\t ]+/, '');
        if (trimmed.length >= tildeFenceLen && trimmed[0] === '~') {
          let count = 0;
          while (count < trimmed.length && trimmed[count] === '~') count++;
          if (count >= tildeFenceLen && trimmed.slice(count).trim().length === 0) {
            inTildeFence = false;
            tildeFenceLen = 0;
          }
        }
        continue;
      }

      if (inPasteTable) {
        if (TABLE_CLOSE_REGEX.test(lineText)) {
          emitBlock(createTableBlock(parseTableLines(pasteTableLines, pasteTableTabs), {
            tabLevel: pasteTableTabs,
            syntax: 'at',
            colWidths: pasteTableColWidths
          }));
          inPasteTable = false;
          pasteTableTabs = 0;
          pasteTableOpenRaw = '';
          pasteTableLines = [];
          pasteTableColWidths = undefined;
          continue;
        }
        pasteTableLines.push(lineText);
        continue;
      }

      const pasteColsComment = parseTableColsComment(lineText);
      if (pasteColsComment) {
        flushPendingPasteCols();
        pendingPasteColsComment = { ...pasteColsComment, rawLine: lineText };
        continue;
      }

      const codeOpen = matchPasteCodeFenceOpen(lineText);
      if (codeOpen) {
        flushPendingPasteCols();
        inPasteCode = true;
        pasteCodeTabs = codeOpen.tabLevel;
        pasteCodeFenceLen = codeOpen.fenceLen;
        pasteCodeLang = codeOpen.lang;
        pasteCodeOpenRaw = lineText;
        pasteCodeLines = [];
        continue;
      }

      const tildeOpen = lineText.match(tildeFenceOpenRegex);
      if (tildeOpen) {
        flushPendingPasteCols();
        inTildeFence = true;
        tildeFenceLen = tildeOpen[1].length;
        emitBlock(createTextBlock(lineText, false));
        continue;
      }

      const tableOpen = lineText.match(TABLE_OPEN_REGEX);
      if (tableOpen) {
        inPasteTable = true;
        pasteTableTabs = tableOpen[1].length;
        pasteTableOpenRaw = lineText;
        pasteTableLines = [];
        if (pendingPasteColsComment && pendingPasteColsComment.tabLevel === pasteTableTabs) {
          pasteTableColWidths = pendingPasteColsComment.colWidths;
          pendingPasteColsComment = null;
        } else {
          flushPendingPasteCols();
          pasteTableColWidths = undefined;
        }
        continue;
      }

      // Markdown pipe table: header + separator + optional body rows
      if (i + 1 < allLines.length) {
        const mdTabs = getLeadingTabsCount(lineText);
        if (
          isMdTableRowLine(lineText, mdTabs)
          && getLeadingTabsCount(allLines[i + 1]) === mdTabs
          && isMdTableSeparatorLine(allLines[i + 1], mdTabs)
        ) {
          const bodyLines: string[] = [];
          let nextIdx = i + 2;
          while (
            nextIdx < allLines.length
            && getLeadingTabsCount(allLines[nextIdx]) === mdTabs
            && isMdTableRowLine(allLines[nextIdx], mdTabs)
          ) {
            bodyLines.push(allLines[nextIdx]);
            nextIdx++;
          }
          let mdColWidths: number[] | undefined;
          if (pendingPasteColsComment && pendingPasteColsComment.tabLevel === mdTabs) {
            mdColWidths = pendingPasteColsComment.colWidths;
            pendingPasteColsComment = null;
          } else {
            flushPendingPasteCols();
          }
          emitBlock(createTableBlock(parseMdTableLines(lineText, bodyLines, mdTabs), {
            tabLevel: mdTabs,
            syntax: 'md',
            colWidths: mdColWidths
          }));
          i = nextIdx - 1;
          continue;
        }
      }

      flushPendingPasteCols();

      const headingMatch = lineText.match(/^(>{1,6}) (.*)$/);
      const mdHeadingMatch = !headingMatch ? lineText.match(MD_HEADING_LINE_REGEX) : null;
      const closeMatch = lineText.match(/^(<{1,6})\s*$/);
      if (headingMatch) {
        emitBlock(createHeadingBlock(headingMatch[1].length, headingMatch[2]));
      } else if (mdHeadingMatch) {
        const level = mdHeadingMatch[1].length;
        const title = mdHeadingMatch[2].replace(MD_HEADING_CLOSING_HASHES_REGEX, '');
        emitBlock(createHeadingBlock(level, title));
      } else if (closeMatch) {
        emitBlock(createCloseBlock(closeMatch[1].length));
      } else if (DIVIDER_LINE_REGEX.test(lineText)) {
        emitBlock(createDividerBlock());
      } else {
        emitBlock(createTextBlock(lineText, true));
      }
    }

    if (inPasteCode) {
      emitBlock(createTextBlock(pasteCodeOpenRaw, false));
      for (const cl of pasteCodeLines) emitBlock(createTextBlock(cl, false));
    }
    if (inPasteTable) {
      emitBlock(createTextBlock(pasteTableOpenRaw, false));
      for (const tl of pasteTableLines) emitBlock(createTextBlock(tl, false));
    }
    flushPendingPasteCols();

    ensureStructure();
    const finalTarget = cursorTarget || block;
    if (
      finalTarget.dataset.type === 'close'
      || finalTarget.dataset.type === 'divider'
      || finalTarget.dataset.type === 'code'
      || finalTarget.dataset.type === 'table'
    ) {
      const after = finalTarget.nextElementSibling || createTextBlock('');
      if (!after.parentNode) finalTarget.after(after);
      placeCaret(after, false);
    } else {
      placeCaret(finalTarget, true);
      finalTarget.scrollIntoView({ block: 'nearest' });
    }
    scheduleSave();
  }

  function createDomFromInternalBlock(b: NoteBlock | null | undefined): NotepadBlockElement {
    if (!b) return createTextBlock('');
    if (b.type === 'image') return createImageBlock(b.file || '', b.path || '', b.rects || [], b.crop ?? null);
    if (b.type === 'heading') return createHeadingBlock(b.level || 1, b.text || '');
    if (b.type === 'close') return createCloseBlock(b.level || 1);
    if (b.type === 'divider') return createDividerBlock();
    if (b.type === 'math') return createMathBlock(b.text || '');
    if (b.type === 'code') return createCodeBlock(b.text || '', { tabLevel: b.tabLevel || 0, lang: b.lang || '' });
    if (b.type === 'table') return createTableBlock(b.rows || [], { tabLevel: b.tabLevel || 0, syntax: b.syntax === 'md' ? 'md' : 'at', colWidths: b.colWidths });
    return createTextBlock(b.text || '', true);
  }

  function insertInternalBlocksAtCaret(blocks: NoteBlock[]): void {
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

    let cursorTarget: NotepadBlockElement = block;
    let startIdx = 0;

    if (canSplitCurrent && blocks[0].type === 'text' && block.dataset.type === 'text') {
      const combinedFirst = leadingText + (blocks[0].text || '');
      block.textContent = combinedFirst;
      if (!combinedFirst) block.appendChild(document.createElement('br'));
      else renderInlineFormattingInto(block);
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
        renderInlineFormattingInto(cursorTarget);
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
      let after = cursorTarget.nextElementSibling as NotepadBlockElement | null;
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

  async function copyInternalPayload(blocks: NoteBlock[], text: string, images: string[]): Promise<boolean> {
    const rootDir = getRootDir();
    const notePath = getNotePath();
    if (!rootDir || !notePath || !Array.isArray(blocks) || blocks.length === 0) return false;

    let progressTimer = 0;
    if (images.length > 0) {
      progressTimer = window.setTimeout(() => {
        showToast(t('notepad.copyingMixed', { n: images.length }));
      }, 260);
    }

    try {
      const raw = await bridge.notepadSetInternalClipboard(JSON.stringify({ rootDir, notePath, blocks, text, images }));
      window.clearTimeout(progressTimer);
      const res = JSON.parse(raw || '{}') as InternalClipboardCopyResponse;
      if (res.ok) {
        if (res.systemCopied) {
          const imgCount = typeof res.systemImageCount === 'number' ? res.systemImageCount : images.length;
          if (imgCount > 0 && text.length > 0) {
            showToast(t('notepad.copiedTextAndImages', { n: imgCount }));
          } else if (imgCount > 1) {
            showToast(t('notepad.copiedImages', { n: imgCount }));
          } else {
            showToast(t('notepad.copiedText'));
          }
        } else {
          const n = typeof res.imageCount === 'number' ? res.imageCount : images.length;
          showToast(t('notepad.copiedInternal', { n }));
        }
        return true;
      }
      showToast(t('notepad.copyFailed'));
      return false;
    } catch {
      window.clearTimeout(progressTimer);
      showToast(t('notepad.copyFailed'));
      return false;
    }
  }

  async function pasteInternalClipboard(): Promise<boolean> {
    const rootDir = getRootDir();
    const notePath = getNotePath();
    if (!rootDir || !notePath) return false;
    try {
      const raw = await bridge.notepadPasteInternalClipboard(rootDir, notePath);
      const res = JSON.parse(raw || '{}') as NotepadInternalPasteResponse;
      if (res.ok && Array.isArray(res.blocks) && res.blocks.length > 0) {
        const blocks = res.blocks;
        commitDiscreteEdit(() => insertInternalBlocksAtCaret(blocks));
        return true;
      }
    } catch {
      // Fall back to system clipboard paste.
    }
    return false;
  }

  function buildAllPayload(): NotepadMixedPayload {
    const blocks = serializeDom();
    const images: string[] = [];
    const lines: string[] = [];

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
      } else if (block.type === 'divider') {
        lines.push('---');
      } else if (block.type === 'math') {
        lines.push(`$$\n${block.text || ''}\n$$`);
      } else if (block.type === 'code') {
        lines.push(serializeCodeFence(block.text || '', block.tabLevel || 0, block.lang || ''));
      } else if (block.type === 'table') {
        lines.push(serializeTableBlock(block.rows || [], block.tabLevel || 0, block.syntax === 'md' ? 'md' : 'at', block.colWidths));
      } else {
        lines.push(block.text || '');
      }
    }

    return { text: lines.join('\n'), images };
  }

  async function copySingleImage(fileOrPath: string | null | undefined): Promise<boolean> {
    const rootDir = getRootDir();
    const notePath = getNotePath();
    if (!fileOrPath || !rootDir || !notePath) return false;
    try {
      const raw = await bridge.notepadCopyImage(rootDir, notePath, fileOrPath);
      const res = JSON.parse(raw || '{}') as { ok?: boolean };
      if (res.ok) {
        showToast(t('notepad.copiedBitmap'));
        return true;
      }
      showToast(t('notepad.copyImgFailed'));
      return false;
    } catch {
      showToast(t('notepad.copyImgFailed'));
      return false;
    }
  }

  async function cutSingleImageBlock(imgBlock: NotepadBlockElement | null): Promise<void> {
    if (!imgBlock) return;
    const ok = await copySingleImage(imgBlock.dataset.file || imgBlock.dataset.path);
    if (ok && imgBlock.parentNode === editor) {
      deleteBlockAndFocus(imgBlock, true);
    }
  }

  async function copyMixedPayload(text: string, images: string[]): Promise<void> {
    const rootDir = getRootDir();
    const notePath = getNotePath();
    if (!rootDir || !notePath) return;
    if (images.length === 1 && text.trim() === 'picture-1') {
      await copySingleImage(images[0]);
      return;
    }

    let progressTimer = 0;
    if (images.length > 0) {
      progressTimer = window.setTimeout(() => {
        showToast(t('notepad.copyingMixed', { n: images.length }));
      }, 260);
    }

    try {
      const raw = await bridge.notepadCopyMixed(JSON.stringify({ rootDir, notePath, text, images }));
      window.clearTimeout(progressTimer);
      const res = JSON.parse(raw || '{}') as CopyMixedResponse;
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
      window.clearTimeout(progressTimer);
      showToast(t('notepad.copyFailed'));
    }
  }

  return {
    pasteImageFromClipboard,
    insertPlainTextAtCaret,
    insertInternalBlocksAtCaret,
    copyInternalPayload,
    pasteInternalClipboard,
    buildAllPayload,
    copySingleImage,
    cutSingleImageBlock,
    copyMixedPayload
  };
}
