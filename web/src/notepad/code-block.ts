import { t } from '../i18n.js';
import { matchesKeybinding } from '../keybindings.js';
import {
  CODE_INDENT,
  CODE_PAIRS,
  CODE_BRACKET_CLOSERS,
  cleanText,
  normalizePastedCode
} from './utils.js';
import { isMermaidLang, renderMermaidDiagram, registerMermaidThemeListener } from './mermaid.js';
import {
  createPreviewBlockController,
  isCaretOnFirstLine,
  isCaretOnLastLine
} from './preview-block.js';

export type CodeSelectionDirection = 'forward' | 'backward' | 'none';

export interface CodeInputElement extends HTMLDivElement {
  value: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly selectionDirection: CodeSelectionDirection;
  setSelectionRange(selStart: number, selEnd?: number, dir?: CodeSelectionDirection): void;
  _pushCodeUndo?: (prevVal: string, start: number, end: number) => void;
  _codeUndo?: () => void;
  _codeRedo?: () => void;
}

export interface CodeBlockOptions {
  tabLevel?: number;
  lang?: string;
}

export interface CodeBlockToolsDeps {
  isComposing: () => boolean;
  saveNowAsync: (opts?: { flushAll?: boolean }) => Promise<boolean | void>;
  scheduleSave: () => void;
  ensureStructure: () => void;
  createTextBlock: (text?: string, renderMath?: boolean) => HTMLDivElement;
  placeCaret: (el: Element | null, atEnd?: boolean) => void;
  focusBlock: (block: Element | null, fromBottom?: boolean) => void;
  clearImageSelection: () => void;
  clearCloseSelection: () => void;
  updateIndentGuides: () => void;
  selectCodeBlockElement: (block: HTMLDivElement) => void;
  selectEntireNote: () => void;
}

export interface CodeBlockTools {
  createCodeBlock: (code?: string, options?: CodeBlockOptions) => HTMLDivElement;
  setCodeBlockTabLevel: typeof setCodeBlockTabLevel;
}

interface CodeUndoEntry {
  value: string;
  start: number;
  end: number;
}

interface CodeSelectionOffsets {
  start: number;
  end: number;
  direction: CodeSelectionDirection;
}

interface CodeInputModel {
  readValue: () => string;
  renderInputLines: (val: unknown) => void;
  updateInputLineIndents: () => void;
  normalizeInputDom: () => boolean;
  getSelectionOffsets: () => CodeSelectionOffsets;
  setSelectionRange: (selStart: number, selEnd?: number, dir?: CodeSelectionDirection) => void;
}

interface CodeUndoHistory {
  recordBeforeInput: () => void;
  recordInputChange: (val: string, isTrusted: boolean) => void;
  recordCompositionEnd: (val: string) => void;
}

function attachCodeInputModel(textarea: CodeInputElement): CodeInputModel {
  const getLineEls = (): HTMLElement[] =>
    Array.from(textarea.children).filter(
      (el): el is HTMLElement => el instanceof HTMLElement && el.classList.contains('np-code-line')
    );

  const readLineText = (lineEl: HTMLElement | null | undefined): string => {
    const raw = lineEl ? (lineEl.textContent || '') : '';
    return raw.replace(/\r/g, '');
  };

  const readValue = (): string => {
    const lines = getLineEls();
    if (lines.length === 0) return cleanText(textarea.textContent || '');
    return lines.map(readLineText).join('\n');
  };

  const updateInputLineIndents = (): void => {
    for (const lineEl of getLineEls()) {
      const ci = leadingIndentCols(readLineText(lineEl));
      lineEl.dataset.ci = String(ci);
      if (ci > 0) lineEl.style.setProperty('--ci', String(ci));
      else lineEl.style.removeProperty('--ci');
    }
  };

  const renderInputLines = (val: unknown): void => {
    const cleaned = cleanText(val);
    const rawLines = cleaned.split('\n');
    const frag = document.createDocumentFragment();
    for (const lineText of rawLines) {
      const lineDiv = document.createElement('div');
      lineDiv.className = 'np-code-line';
      const ci = leadingIndentCols(lineText);
      lineDiv.dataset.ci = String(ci);
      if (ci > 0) lineDiv.style.setProperty('--ci', String(ci));
      if (lineText === '') lineDiv.appendChild(document.createElement('br'));
      else lineDiv.textContent = lineText;
      frag.appendChild(lineDiv);
    }
    textarea.innerHTML = '';
    textarea.appendChild(frag);
    textarea.classList.toggle('is-empty', cleaned === '');
  };

  const pointToFlatOffset = (container: Node, offset: number): number => {
    const lines = getLineEls();
    if (lines.length === 0) {
      const r = document.createRange();
      r.selectNodeContents(textarea);
      try {
        r.setEnd(container, offset);
        return cleanText(r.toString()).length;
      } catch {
        return 0;
      }
    }
    let flat = 0;
    for (let i = 0; i < lines.length; i++) {
      const lineEl = lines[i];
      if (container === textarea && offset === i) return flat;
      if (lineEl === container || lineEl.contains(container)) {
        const r = document.createRange();
        r.selectNodeContents(lineEl);
        try {
          r.setEnd(container, offset);
          return flat + cleanText(r.toString()).length;
        } catch {
          return flat;
        }
      }
      flat += readLineText(lineEl).length;
      if (i < lines.length - 1) flat += 1;
    }
    return flat;
  };

  const flatOffsetToPoint = (targetOffset: number): { node: Node; offset: number } => {
    const lines = getLineEls();
    if (lines.length === 0) return { node: textarea, offset: 0 };
    let remaining = Math.max(0, targetOffset);
    for (let i = 0; i < lines.length; i++) {
      const lineEl = lines[i];
      const lineText = readLineText(lineEl);
      if (remaining <= lineText.length || i === lines.length - 1) {
        const clamped = Math.min(remaining, lineText.length);
        const walker = document.createTreeWalker(lineEl, NodeFilter.SHOW_TEXT);
        let cur = walker.nextNode();
        let acc = 0;
        while (cur) {
          const len = cur.nodeValue ? cur.nodeValue.length : 0;
          if (acc + len >= clamped) {
            return { node: cur, offset: clamped - acc };
          }
          acc += len;
          cur = walker.nextNode();
        }
        return { node: lineEl, offset: 0 };
      }
      remaining -= lineText.length + 1;
    }
    return { node: lines[lines.length - 1], offset: 0 };
  };

  const getSelectionOffsets = (): CodeSelectionOffsets => {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return { start: 0, end: 0, direction: 'none' };
    const range = sel.getRangeAt(0);
    if (!textarea.contains(range.startContainer) && !textarea.contains(range.endContainer)) {
      return { start: 0, end: 0, direction: 'none' };
    }
    const s = pointToFlatOffset(range.startContainer, range.startOffset);
    const e = range.collapsed ? s : pointToFlatOffset(range.endContainer, range.endOffset);
    let direction: CodeSelectionDirection = 'none';
    if (!range.collapsed && sel.anchorNode) {
      const anchorOff = pointToFlatOffset(sel.anchorNode, sel.anchorOffset);
      direction = anchorOff > s ? 'backward' : 'forward';
    }
    return { start: Math.min(s, e), end: Math.max(s, e), direction };
  };

  const setSelectionRange = (
    selStart: number,
    selEnd = selStart,
    dir: CodeSelectionDirection = 'forward'
  ): void => {
    const sel = window.getSelection();
    if (!sel) return;
    const total = readValue().length;
    const s = Math.max(0, Math.min(total, selStart));
    const e = Math.max(0, Math.min(total, selEnd));
    const p1 = flatOffsetToPoint(dir === 'backward' ? e : s);
    const p2 = flatOffsetToPoint(dir === 'backward' ? s : e);
    try {
      const range = document.createRange();
      if (dir === 'backward') {
        range.setStart(p2.node, p2.offset);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        if (typeof sel.extend === 'function' && s !== e) {
          sel.extend(p1.node, p1.offset);
        } else {
          range.setStart(p2.node, p2.offset);
          range.setEnd(p1.node, p1.offset);
          sel.removeAllRanges();
          sel.addRange(range);
        }
      } else {
        range.setStart(p1.node, p1.offset);
        range.setEnd(p2.node, p2.offset);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    } catch {
      // Ignore selection edge errors.
    }
  };

  const normalizeInputDom = (): boolean => {
    const children = Array.from(textarea.childNodes);
    const needsNormalize = children.length === 0
      || children.some((n) => n.nodeType !== Node.ELEMENT_NODE || !(n as Element).classList.contains('np-code-line'));
    if (!needsNormalize) return false;
    const sel = getSelectionOffsets();
    const raw = cleanText(textarea.innerText || textarea.textContent || '');
    renderInputLines(raw);
    setSelectionRange(sel.start, sel.end, sel.direction);
    return true;
  };

  Object.defineProperty(textarea, 'value', {
    get: readValue,
    set: (next: string) => {
      renderInputLines(next);
    },
    configurable: true
  });
  Object.defineProperty(textarea, 'selectionStart', {
    get: () => getSelectionOffsets().start,
    configurable: true
  });
  Object.defineProperty(textarea, 'selectionEnd', {
    get: () => getSelectionOffsets().end,
    configurable: true
  });
  Object.defineProperty(textarea, 'selectionDirection', {
    get: () => getSelectionOffsets().direction,
    configurable: true
  });
  textarea.setSelectionRange = setSelectionRange;

  return {
    readValue,
    renderInputLines,
    updateInputLineIndents,
    normalizeInputDom,
    getSelectionOffsets,
    setSelectionRange
  };
}

function attachCodeUndoHistory(
  textarea: CodeInputElement,
  initialValue: string,
  model: CodeInputModel,
  onRestore: () => void
): CodeUndoHistory {
  const undoStack: CodeUndoEntry[] = [];
  let redoStack: CodeUndoEntry[] = [];
  let lastVal = cleanText(initialValue);
  let lastCaret = { start: 0, end: 0 };
  let groupTime = 0;

  const pushEntry = (value: string, start: number, end: number): void => {
    const top = undoStack[undoStack.length - 1];
    if (!top || top.value !== value) {
      undoStack.push({ value, start, end });
      if (undoStack.length > 100) undoStack.shift();
    }
    redoStack = [];
  };

  textarea._pushCodeUndo = (prevVal: string, start: number, end: number) => {
    pushEntry(prevVal, start, end);
    groupTime = 0;
  };

  textarea._codeUndo = () => {
    if (undoStack.length === 0) return;
    const cur = model.readValue();
    const curSel = model.getSelectionOffsets();
    const prev = undoStack.pop();
    if (!prev) return;
    redoStack.push({ value: cur, start: curSel.start, end: curSel.end });
    model.renderInputLines(prev.value);
    model.setSelectionRange(prev.start, prev.end);
    lastVal = prev.value;
    groupTime = 0;
    onRestore();
  };

  textarea._codeRedo = () => {
    if (redoStack.length === 0) return;
    const cur = model.readValue();
    const curSel = model.getSelectionOffsets();
    const next = redoStack.pop();
    if (!next) return;
    undoStack.push({ value: cur, start: curSel.start, end: curSel.end });
    model.renderInputLines(next.value);
    model.setSelectionRange(next.start, next.end);
    lastVal = next.value;
    groupTime = 0;
    onRestore();
  };

  return {
    recordBeforeInput: () => {
      const sel = model.getSelectionOffsets();
      lastCaret = { start: sel.start, end: sel.end };
    },
    recordInputChange: (val: string, isTrusted: boolean) => {
      if (val === lastVal) return;
      const now = Date.now();
      if (isTrusted && (now - groupTime > 500 || !groupTime)) {
        pushEntry(lastVal, lastCaret.start, lastCaret.end);
      }
      groupTime = now;
      lastVal = val;
    },
    recordCompositionEnd: (val: string) => {
      if (val === lastVal) return;
      pushEntry(lastVal, lastCaret.start, lastCaret.end);
      groupTime = 0;
      lastVal = val;
    }
  };
}

export function setCodeBlockTabLevel(block: HTMLElement, level: number | string): void {
  const tabs = Math.max(0, Math.min(16, Number(level) || 0));
  if (tabs > 0) {
    block.dataset.tabLevel = String(tabs);
    block.style.setProperty('--tab-level', String(tabs));
  } else {
    delete block.dataset.tabLevel;
    block.style.removeProperty('--tab-level');
  }
}

export function leadingIndentCols(line: string | null | undefined): number {
  let cols = 0;
  const s = String(line || '');
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === ' ') cols += 1;
    else if (ch === '\t') cols += 4 - (cols % 4);
    else break;
  }
  return cols;
}

export function replaceCodeRange(
  ta: CodeInputElement,
  start: number,
  end: number,
  text: string,
  selStart: number,
  selEnd = selStart
): void {
  ta.focus();
  const prev = ta.value;
  const next = prev.slice(0, start) + text + prev.slice(end);
  if (typeof ta._pushCodeUndo === 'function') ta._pushCodeUndo(prev, start, end);
  ta.value = next;
  ta.setSelectionRange(selStart, selEnd);
  ta.dispatchEvent(new Event('input', { bubbles: false }));
}

export function isInsideCodeString(text: string): boolean {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') {
        i++;
        continue;
      }
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
    }
  }
  return !!quote;
}

const CODE_HIGHLIGHT_LANGS = new Set<string>([
  'code', 'c', 'h', 'cpp', 'c++', 'cc', 'cxx', 'hpp', 'hh',
  'csharp', 'c#', 'cs',
  'js', 'jsx', 'mjs', 'cjs', 'javascript',
  'ts', 'tsx', 'mts', 'cts', 'typescript',
  'java', 'go', 'golang', 'rust', 'rs', 'swift', 'kotlin', 'kt',
  'php', 'dart', 'glsl', 'hlsl', 'wgsl', 'json', 'jsonc',
  'python', 'py'
]);

const CODE_CTRL_KEYWORDS = new Set<string>([
  'if', 'else', 'switch', 'case', 'for', 'foreach', 'while', 'do',
  'break', 'continue', 'return', 'goto', 'try', 'catch', 'finally',
  'throw', 'yield', 'import', 'export', 'from', 'as', 'match', 'defer',
  'package', 'await', 'async', 'with', 'raise', 'elif', 'pass', 'except', 'when'
]);

const CODE_DECL_KEYWORDS = new Set<string>([
  'public', 'private', 'protected', 'internal', 'readonly', 'record',
  'struct', 'class', 'interface', 'enum', 'namespace', 'using', 'void',
  'const', 'let', 'var', 'function', 'new', 'this', 'base', 'super',
  'static', 'override', 'virtual', 'sealed', 'abstract', 'extern',
  'partial', 'volatile', 'unsafe', 'fixed', 'stackalloc', 'checked', 'unchecked',
  'ref', 'out', 'in', 'params', 'is', 'not', 'and', 'or', 'of', 'typeof',
  'sizeof', 'nameof', 'default', 'delegate', 'event', 'get', 'set', 'init',
  'where', 'select', 'true', 'false', 'null', 'nullptr', 'undefined', 'NaN', 'Infinity',
  'bool', 'boolean', 'byte', 'sbyte', 'short', 'ushort', 'int', 'uint',
  'long', 'ulong', 'nint', 'nuint', 'float', 'double', 'decimal', 'char',
  'string', 'object', 'dynamic', 'number', 'symbol', 'bigint', 'any', 'unknown', 'never',
  'auto', 'signed', 'unsigned', 'size_t', 'int8_t', 'uint8_t', 'int16_t', 'uint16_t',
  'int32_t', 'uint32_t', 'int64_t', 'uint64_t', 'typedef', 'typename', 'template',
  'operator', 'inline', 'constexpr', 'consteval', 'noexcept', 'explicit', 'friend',
  'mutable', 'nullptr_t', 'decltype', 'final', 'extends', 'implements', 'instanceof',
  'delete', 'debugger', 'enum', 'type', 'declare', 'module', 'keyof', 'infer',
  'fn', 'pub', 'impl', 'trait', 'mut', 'self', 'Self', 'crate', 'mod', 'use', 'move',
  'func', 'chan', 'map', 'range', 'go', 'def', 'lambda', 'None', 'True', 'False'
]);

export function isCodeHighlightLang(lang: string | null | undefined): boolean {
  const key = (lang || '').trim().toLowerCase();
  return key !== '' && CODE_HIGHLIGHT_LANGS.has(key);
}

export function escapeCodeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

export function highlightCodeHtml(code: string | null | undefined, lang?: string | null): string {
  const src = code || '';
  const isPy = /^(python|py)$/i.test((lang || '').trim());
  let out = '';
  let i = 0;
  const len = src.length;

  const span = (cls: string, text: string): string => `<span class="tok-${cls}">${escapeCodeHtml(text)}</span>`;

  while (i < len) {
    const ch = src[i];
    const next = i + 1 < len ? src[i + 1] : '';

    // Line comment //
    if (ch === '/' && next === '/') {
      const start = i;
      i += 2;
      while (i < len && src[i] !== '\n') i += 1;
      out += span('cmt', src.slice(start, i));
      continue;
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      const start = i;
      i += 2;
      while (i < len && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      if (i < len) i += 2;
      out += span('cmt', src.slice(start, i));
      continue;
    }

    // Hash: Python comment or C/C#/C++ preprocessor directive
    if (ch === '#') {
      const start = i;
      if (isPy) {
        while (i < len && src[i] !== '\n') i += 1;
        out += span('cmt', src.slice(start, i));
      } else {
        i += 1;
        while (i < len && (src[i] === ' ' || src[i] === '\t')) i += 1;
        while (i < len && /[A-Za-z0-9_]/.test(src[i])) i += 1;
        out += span('pre', src.slice(start, i));
      }
      continue;
    }

    // Verbatim / interpolated C# string prefix: @", $", $@", @$"
    if ((ch === '@' || ch === '$') && (next === '"' || ((next === '$' || next === '@') && src[i + 2] === '"'))) {
      const start = i;
      const verbatim = ch === '@' || next === '@';
      i += (next === '"' ? 2 : 3);
      while (i < len) {
        if (verbatim) {
          if (src[i] === '"') {
            if (src[i + 1] === '"') { i += 2; continue; }
            i += 1;
            break;
          }
        } else {
          if (src[i] === '\\' && i + 1 < len) { i += 2; continue; }
          if (src[i] === '"') { i += 1; break; }
          if (src[i] === '\n') break;
        }
        i += 1;
      }
      out += span('str', src.slice(start, i));
      continue;
    }

    // Strings: "...", '...', `...`
    if (ch === '"' || ch === '\'' || ch === '`') {
      const quote = ch;
      const start = i;
      i += 1;
      while (i < len) {
        if (src[i] === '\\' && i + 1 < len) {
          i += 2;
          continue;
        }
        if (src[i] === quote) {
          i += 1;
          break;
        }
        if (quote !== '`' && src[i] === '\n') break;
        i += 1;
      }
      out += span('str', src.slice(start, i));
      continue;
    }

    // Numbers: hex, binary, decimal, float, suffixes
    if ((ch >= '0' && ch <= '9') || (ch === '.' && next >= '0' && next <= '9')) {
      const start = i;
      if (ch === '0' && (next === 'x' || next === 'X')) {
        i += 2;
        while (i < len && /[0-9a-fA-F_]/.test(src[i])) i += 1;
      } else if (ch === '0' && (next === 'b' || next === 'B')) {
        i += 2;
        while (i < len && /[01_]/.test(src[i])) i += 1;
      } else {
        while (i < len && /[0-9_]/.test(src[i])) i += 1;
        if (i < len && src[i] === '.' && /[0-9]/.test(src[i + 1] || '')) {
          i += 1;
          while (i < len && /[0-9_]/.test(src[i])) i += 1;
        }
        if (i < len && (src[i] === 'e' || src[i] === 'E')) {
          const expStart = i;
          i += 1;
          if (i < len && (src[i] === '+' || src[i] === '-')) i += 1;
          if (i < len && /[0-9]/.test(src[i])) {
            while (i < len && /[0-9_]/.test(src[i])) i += 1;
          } else {
            i = expStart;
          }
        }
      }
      while (i < len && /[uUlLfFdDmMn]/.test(src[i])) i += 1;
      out += span('num', src.slice(start, i));
      continue;
    }

    // Identifiers / Keywords / Types / Functions
    if (/[A-Za-z_$]/.test(ch)) {
      const start = i;
      i += 1;
      while (i < len && /[A-Za-z0-9_$]/.test(src[i])) i += 1;
      const word = src.slice(start, i);
      if (CODE_CTRL_KEYWORDS.has(word)) {
        out += span('ctrl', word);
      } else if (CODE_DECL_KEYWORDS.has(word)) {
        out += span('kw', word);
      } else {
        // Peek ahead (skipping spaces) for '(' -> function call/declaration
        let peek = i;
        while (peek < len && (src[peek] === ' ' || src[peek] === '\t')) peek += 1;
        if (src[peek] === '(') {
          out += span('fn', word);
        } else if (/^[A-Z][A-Za-z0-9_]*$/.test(word) && /[a-z]/.test(word)) {
          out += span('type', word);
        } else {
          out += escapeCodeHtml(word);
        }
      }
      continue;
    }

    // Plain character (operators, punctuation, whitespace)
    out += escapeCodeHtml(ch);
    i += 1;
  }

  if (src === '' || src.endsWith('\n')) out += ' ';
  return out;
}

function splitHighlightedHtmlIntoLines(html: string, rawLines: string[]): string {
  const rawSplit = html.split('\n');
  const linesOut: string[] = [];
  let openTag = '';
  for (let i = 0; i < rawLines.length; i++) {
    let seg = i < rawSplit.length ? rawSplit[i] : '';
    if (openTag) seg = openTag + seg;
    // Track unclosed <span class="tok-..."> tag across line breaks
    const spanRe = /<(\/?)span([^>]*)>/g;
    let m: RegExpExecArray | null;
    const stack: string[] = [];
    while ((m = spanRe.exec(seg)) !== null) {
      if (m[1] === '/') stack.pop();
      else stack.push(`<span${m[2]}>`);
    }
    if (stack.length > 0) {
      seg += '</span>'.repeat(stack.length);
      openTag = stack.join('');
    } else {
      openTag = '';
    }
    const ci = leadingIndentCols(rawLines[i]);
    const content = seg === '' || seg === ' ' ? '<br>' : seg;
    linesOut.push(`<div class="np-code-line" data-ci="${ci}">${content}</div>`);
  }
  return linesOut.join('');
}

function applyCiVars(container: HTMLElement): void {
  for (const lineEl of container.querySelectorAll<HTMLElement>('.np-code-line')) {
    const ci = Number(lineEl.dataset.ci) || 0;
    if (ci > 0) lineEl.style.setProperty('--ci', String(ci));
    else lineEl.style.removeProperty('--ci');
  }
}

export function createCodeBlockTools({
  isComposing,
  saveNowAsync,
  scheduleSave,
  ensureStructure,
  createTextBlock,
  placeCaret,
  focusBlock,
  clearImageSelection,
  clearCloseSelection,
  selectCodeBlockElement,
  selectEntireNote
}: CodeBlockToolsDeps): CodeBlockTools {
  function handleCodeKeydown(event: KeyboardEvent, block: HTMLDivElement, ta: CodeInputElement): void {
    if (isComposing() || event.isComposing || event.keyCode === 229) return;

    if (matchesKeybinding(event, 'notepadSave')) {
      event.preventDefault();
      event.stopPropagation();
      void saveNowAsync({ flushAll: true });
      return;
    }

    if (matchesKeybinding(event, 'notepadSelectAllDocument')) {
      event.preventDefault();
      event.stopPropagation();
      ta.blur();
      selectEntireNote();
      return;
    }

    if (matchesKeybinding(event, 'notepadSelectAll')) {
      event.preventDefault();
      event.stopPropagation();
      const valLen = ta.value.length;
      if (valLen > 0 && (ta.selectionStart > 0 || ta.selectionEnd < valLen)) {
        ta.setSelectionRange(0, valLen, 'forward');
      } else {
        ta.blur();
        selectCodeBlockElement(block);
      }
      return;
    }

    const hasCtrlOrMeta = event.ctrlKey || event.metaKey;

    // Per-code-block Undo / Redo
    if (matchesKeybinding(event, 'codeUndo')) {
      if (typeof ta._codeUndo === 'function') {
        event.preventDefault();
        ta._codeUndo();
      }
      return;
    }
    if (matchesKeybinding(event, 'codeRedo')) {
      if (typeof ta._codeRedo === 'function') {
        event.preventDefault();
        ta._codeRedo();
      }
      return;
    }

    // Keep all code-editor keys isolated from outer contentEditable handlers.
    event.stopPropagation();

    const value = ta.value;
    const start = ta.selectionStart;
    const end = ta.selectionEnd;
    const collapsed = start === end;

    // Adjust the code block's outer Tab-block indentation.
    if (matchesKeybinding(event, 'codeBlockIndent') || matchesKeybinding(event, 'codeBlockOutdent')) {
      event.preventDefault();
      const indenting = matchesKeybinding(event, 'codeBlockIndent');
      const cur = Number(block.dataset.tabLevel) || 0;
      const next = indenting ? cur + 1 : Math.max(0, cur - 1);
      if (next !== cur) {
        setCodeBlockTabLevel(block, next);
        scheduleSave();
      }
      return;
    }

    // Exit the code block to the next block in the note.
    if (matchesKeybinding(event, 'codeExit')) {
      event.preventDefault();
      let next = block.nextElementSibling;
      if (!next) {
        const tabs = Number(block.dataset.tabLevel) || 0;
        next = createTextBlock('\t'.repeat(tabs));
        block.after(next);
        ensureStructure();
      }
      ta.blur();
      focusBlock(next, false);
      return;
    }

    // Move or duplicate lines.
    const dupUp = matchesKeybinding(event, 'codeDupLineUp');
    const dupDown = matchesKeybinding(event, 'codeDupLineDown');
    const moveUp = matchesKeybinding(event, 'codeMoveLineUp');
    const moveDown = matchesKeybinding(event, 'codeMoveLineDown');
    if (dupUp || dupDown || moveUp || moveDown) {
      event.preventDefault();
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const endSearchFrom = end > start && value[end - 1] === '\n' ? end - 1 : end;
      let lineEnd = value.indexOf('\n', endSearchFrom);
      if (lineEnd === -1) lineEnd = value.length;
      const selectedLines = value.slice(lineStart, lineEnd);

      if (dupUp || dupDown) {
        if (dupUp) {
          replaceCodeRange(ta, lineStart, lineStart, selectedLines + '\n', start, end);
        } else {
          const offset = selectedLines.length + 1;
          replaceCodeRange(ta, lineEnd, lineEnd, '\n' + selectedLines, start + offset, end + offset);
        }
        return;
      }

      if (moveUp) {
        if (lineStart === 0) return;
        const prevLineStart = value.lastIndexOf('\n', lineStart - 2) + 1;
        const prevLine = value.slice(prevLineStart, lineStart - 1);
        const delta = prevLine.length + 1;
        replaceCodeRange(ta, prevLineStart, lineEnd, selectedLines + '\n' + prevLine, start - delta, end - delta);
      } else {
        if (lineEnd >= value.length) return;
        let nextLineEnd = value.indexOf('\n', lineEnd + 1);
        if (nextLineEnd === -1) nextLineEnd = value.length;
        const nextLine = value.slice(lineEnd + 1, nextLineEnd);
        const delta = nextLine.length + 1;
        replaceCodeRange(ta, lineStart, nextLineEnd, nextLine + '\n' + selectedLines, start + delta, end + delta);
      }
      return;
    }

    // Insert line below / above without splitting current line.
    const insAbove = matchesKeybinding(event, 'codeInsertLineAbove');
    const insBelow = matchesKeybinding(event, 'codeInsertLineBelow');
    if (insAbove || insBelow) {
      event.preventDefault();
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      let lineEnd = value.indexOf('\n', end);
      if (lineEnd === -1) lineEnd = value.length;
      const currentLine = value.slice(lineStart, lineEnd);
      const indent = (currentLine.match(/^[ \t]*/) || [''])[0];
      if (insAbove) {
        replaceCodeRange(ta, lineStart, lineStart, indent + '\n', lineStart + indent.length);
      } else {
        replaceCodeRange(ta, lineEnd, lineEnd, '\n' + indent, lineEnd + 1 + indent.length);
      }
      return;
    }

    // ArrowUp on first line / ArrowDown on last line exits to adjacent note block.
    if (!hasCtrlOrMeta && !event.altKey && !event.shiftKey && collapsed) {
      if (event.key === 'ArrowUp' && isCaretOnFirstLine(value, start)) {
        const prev = block.previousElementSibling;
        if (prev) {
          event.preventDefault();
          ta.blur();
          focusBlock(prev, true);
          return;
        }
      }
      if (event.key === 'ArrowDown' && isCaretOnLastLine(value, end)) {
        const next = block.nextElementSibling;
        if (next) {
          event.preventDefault();
          ta.blur();
          focusBlock(next, false);
          return;
        }
      }
    }

    // Smart Home: toggle between first non-whitespace char and column 0.
    if (event.key === 'Home' && !hasCtrlOrMeta && !event.altKey) {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      let lineEnd = value.indexOf('\n', lineStart);
      if (lineEnd === -1) lineEnd = value.length;
      const line = value.slice(lineStart, lineEnd);
      const indentLen = (line.match(/^[ \t]*/) || [''])[0].length;
      if (indentLen > 0) {
        event.preventDefault();
        const activePos = ta.selectionDirection === 'backward' ? start : end;
        const firstNonWs = lineStart + indentLen;
        const targetPos = activePos === firstNonWs ? lineStart : firstNonWs;
        if (event.shiftKey) {
          const anchor = ta.selectionDirection === 'backward' ? end : start;
          if (targetPos <= anchor) ta.setSelectionRange(targetPos, anchor, 'backward');
          else ta.setSelectionRange(anchor, targetPos, 'forward');
        } else {
          ta.setSelectionRange(targetPos, targetPos);
        }
        return;
      }
    }

    // Tab / Shift+Tab inside code block: indent/outdent with 4 spaces (VSCode default).
    if (event.key === 'Tab' && !hasCtrlOrMeta && !event.altKey) {
      event.preventDefault();
      const multiLine = !collapsed && value.slice(start, end).includes('\n');
      if (event.shiftKey || multiLine) {
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        const endSearchFrom = end > start && value[end - 1] === '\n' ? end - 1 : end;
        let lineEnd = value.indexOf('\n', endSearchFrom);
        if (lineEnd === -1) lineEnd = value.length;
        const slice = value.slice(lineStart, lineEnd);
        const lines = slice.split('\n');
        let firstDelta = 0;
        let totalDelta = 0;

        const updated = lines.map((line, idx) => {
          if (event.shiftKey) {
            let remove = 0;
            if (line.startsWith('\t')) remove = 1;
            else {
              const m = line.match(/^ {1,4}/);
              if (m) remove = m[0].length;
            }
            if (idx === 0) firstDelta = -remove;
            totalDelta -= remove;
            return line.slice(remove);
          }
          if (idx === 0) firstDelta = CODE_INDENT.length;
          totalDelta += CODE_INDENT.length;
          return CODE_INDENT + line;
        });

        const nextSelStart = Math.max(lineStart, start + firstDelta);
        const nextSelEnd = Math.max(nextSelStart, end + totalDelta);
        replaceCodeRange(ta, lineStart, lineEnd, updated.join('\n'), nextSelStart, nextSelEnd);
      } else {
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        let col = 0;
        for (let i = lineStart; i < start; i++) {
          if (value[i] === '\t') col += 4 - (col % 4);
          else col += 1;
        }
        const spacesCount = 4 - (col % 4);
        const spaces = ' '.repeat(spacesCount);
        replaceCodeRange(ta, start, end, spaces, start + spacesCount);
      }
      return;
    }

    // Smart Enter: auto-indent + brace/bracket expansion.
    if (event.key === 'Enter' && !hasCtrlOrMeta && !event.altKey) {
      event.preventDefault();
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      const beforeOnLine = value.slice(lineStart, start);
      const indent = (beforeOnLine.match(/^[ \t]*/) || [''])[0];
      const prevChar = start > 0 ? value[start - 1] : '';
      const nextChar = end < value.length ? value[end] : '';

      if (collapsed && ((prevChar === '{' && nextChar === '}') || (prevChar === '(' && nextChar === ')') || (prevChar === '[' && nextChar === ']'))) {
        const insert = '\n' + indent + CODE_INDENT + '\n' + indent;
        const caret = start + 1 + indent.length + CODE_INDENT.length;
        replaceCodeRange(ta, start, end, insert, caret);
        return;
      }

      const trimmedBefore = beforeOnLine.trimEnd();
      const extraIndent = /[{([:]$/.test(trimmedBefore) ? CODE_INDENT : '';
      const insert = '\n' + indent + extraIndent;
      replaceCodeRange(ta, start, end, insert, start + insert.length);
      return;
    }

    // Smart Backspace: empty code block removal, empty pair deletion, soft-tab outdent.
    if (event.key === 'Backspace' && !hasCtrlOrMeta && !event.altKey && !event.shiftKey) {
      if (value === '' && collapsed) {
        event.preventDefault();
        const tabs = Number(block.dataset.tabLevel) || 0;
        const replacement = createTextBlock('\t'.repeat(tabs));
        block.replaceWith(replacement);
        ensureStructure();
        placeCaret(replacement, true);
        scheduleSave();
        return;
      }
      if (collapsed && start > 0) {
        const prevChar = value[start - 1];
        const nextChar = start < value.length ? value[start] : '';
        if (CODE_PAIRS[prevChar] && CODE_PAIRS[prevChar] === nextChar) {
          event.preventDefault();
          replaceCodeRange(ta, start - 1, start + 1, '', start - 1);
          return;
        }
        const lineStart = value.lastIndexOf('\n', start - 1) + 1;
        const beforeOnLine = value.slice(lineStart, start);
        if (beforeOnLine.length >= 2 && /^ +$/.test(beforeOnLine)) {
          event.preventDefault();
          const remove = beforeOnLine.length % 4 || 4;
          replaceCodeRange(ta, start - remove, start, '', start - remove);
          return;
        }
      }
      return;
    }

    // Smart semicolon (Rider-style): jump past trailing closing brackets to line end.
    if (event.key === ';' && !hasCtrlOrMeta && !event.altKey && collapsed) {
      const lineStart = value.lastIndexOf('\n', start - 1) + 1;
      let lineEnd = value.indexOf('\n', start);
      if (lineEnd === -1) lineEnd = value.length;
      const beforeOnLine = value.slice(lineStart, start);
      const afterOnLine = value.slice(start, lineEnd);
      if (
        /[)\]}]/.test(afterOnLine) &&
        /^[)\]}\s]+;?$/.test(afterOnLine) &&
        !/^\s*for\s*\(/.test(beforeOnLine) &&
        !isInsideCodeString(beforeOnLine)
      ) {
        event.preventDefault();
        const trimmedAfter = afterOnLine.trimEnd();
        const targetPos = start + trimmedAfter.length;
        if (trimmedAfter.endsWith(';')) {
          ta.setSelectionRange(targetPos, targetPos);
        } else {
          replaceCodeRange(ta, targetPos, targetPos, ';', targetPos + 1);
        }
        return;
      }
    }

    // Auto-closing pairs, selection wrapping, and closing-char skip-over.
    if (!hasCtrlOrMeta && !event.altKey && event.key.length === 1) {
      const ch = event.key;
      const prevChar = start > 0 ? value[start - 1] : '';
      const nextChar = end < value.length ? value[end] : '';

      if (!collapsed && CODE_PAIRS[ch]) {
        event.preventDefault();
        const selected = value.slice(start, end);
        replaceCodeRange(ta, start, end, ch + selected + CODE_PAIRS[ch], start + 1, end + 1);
        return;
      }

      if (collapsed) {
        const isQuote = ch === '"' || ch === "'" || ch === '`';
        if ((CODE_BRACKET_CLOSERS.has(ch) || isQuote) && nextChar === ch && prevChar !== '\\') {
          event.preventDefault();
          ta.setSelectionRange(start + 1, start + 1);
          return;
        }

        if (CODE_PAIRS[ch] && prevChar !== '\\') {
          if (isQuote) {
            const wordChar = /[\w\u4e00-\u9fff]/;
            const lineStart = value.lastIndexOf('\n', start - 1) + 1;
            const beforeOnLine = value.slice(lineStart, start);
            let unescapedCount = 0;
            for (let k = 0; k < beforeOnLine.length; k++) {
              if (beforeOnLine[k] === '\\') {
                k++;
                continue;
              }
              if (beforeOnLine[k] === ch) unescapedCount++;
            }
            if (prevChar !== ch && (unescapedCount % 2 === 0) && !wordChar.test(prevChar) && !wordChar.test(nextChar)) {
              event.preventDefault();
              replaceCodeRange(ta, start, end, ch + CODE_PAIRS[ch], start + 1);
              return;
            }
          } else if (!nextChar || /[\s)\]}.,;:]/.test(nextChar)) {
            event.preventDefault();
            replaceCodeRange(ta, start, end, ch + CODE_PAIRS[ch], start + 1);
            return;
          }
        }
      }
    }
  }

  function createCodeBlock(code = '', { tabLevel = 0, lang = '' }: CodeBlockOptions = {}): HTMLDivElement {
    const div = document.createElement('div');
    div.className = 'np-block np-code-block';
    div.dataset.type = 'code';
    div.dataset.lang = (lang || '').trim();
    div.dataset.code = cleanText(code);
    div.contentEditable = 'false';
    setCodeBlockTabLevel(div, tabLevel);

    const surface = document.createElement('div');
    surface.className = 'np-code-surface';

    const bar = document.createElement('div');
    bar.className = 'np-code-bar';

    const langBadge = document.createElement('span');
    langBadge.className = 'np-code-lang';

    const langInput = document.createElement('input');
    langInput.type = 'text';
    langInput.className = 'np-code-lang-input';
    langInput.spellcheck = false;
    langInput.autocomplete = 'off';
    langInput.placeholder = 'text';
    langInput.hidden = true;

    bar.append(langBadge, langInput);

    const body = document.createElement('div');
    body.className = 'np-code-body';

    const mermaidPreview = document.createElement('div');
    mermaidPreview.className = 'np-mermaid-preview';
    mermaidPreview.hidden = true;

    const mirror = document.createElement('pre');
    mirror.className = 'np-code-mirror';
    mirror.setAttribute('aria-hidden', 'true');
    const mirrorCode = document.createElement('code');
    mirror.appendChild(mirrorCode);

    const textarea = document.createElement('div') as CodeInputElement;
    textarea.className = 'np-code-input';
    textarea.contentEditable = 'plaintext-only';
    textarea.spellcheck = false;
    textarea.setAttribute('role', 'textbox');
    textarea.setAttribute('aria-multiline', 'true');
    textarea.setAttribute('autocorrect', 'off');
    textarea.setAttribute('autocapitalize', 'off');
    textarea.dataset.placeholder = t('notepad.codePlaceholder');

    const model = attachCodeInputModel(textarea);

    const updateLangBadge = (): void => {
      const current = (div.dataset.lang || '').trim();
      langBadge.textContent = current || 'text';
    };

    let mermaidValid = false;
    let mermaidRenderTimer = 0;
    let mermaidRenderToken = 0;
    let unregisterMermaidTheme: (() => void) | null = null;
    let editingLang = false;

    const previewCtrl = createPreviewBlockController({
      block: div,
      previewEl: mermaidPreview,
      focusSource: (fromBottom) => {
        textarea.focus();
        const pos = fromBottom ? textarea.value.length : 0;
        textarea.setSelectionRange(pos, pos);
      },
      isPreviewEnabled: () => isMermaidLang(div.dataset.lang),
      canCollapse: () => mermaidValid,
      shouldStayExpanded: () => editingLang
    });

    const runMermaidRender = (): void => {
      if (!isMermaidLang(div.dataset.lang)) return;
      const token = ++mermaidRenderToken;
      const src = div.dataset.code || '';
      void renderMermaidDiagram(mermaidPreview, src, t('notepad.codePlaceholder')).then((outcome) => {
        if (token !== mermaidRenderToken) return;
        mermaidValid = outcome.ok;
        previewCtrl.updateCollapse();
      });
    };

    const scheduleMermaidRender = (immediate = false): void => {
      if (mermaidRenderTimer) {
        window.clearTimeout(mermaidRenderTimer);
        mermaidRenderTimer = 0;
      }
      const isMmd = isMermaidLang(div.dataset.lang);
      div.classList.toggle('is-mermaid', isMmd);
      mermaidPreview.hidden = !isMmd;
      if (!isMmd) {
        mermaidValid = false;
        previewCtrl.updateCollapse();
        if (unregisterMermaidTheme) {
          unregisterMermaidTheme();
          unregisterMermaidTheme = null;
        }
        return;
      }
      if (!unregisterMermaidTheme) {
        unregisterMermaidTheme = registerMermaidThemeListener(() => {
          if (!div.isConnected) {
            unregisterMermaidTheme?.();
            unregisterMermaidTheme = null;
            return;
          }
          runMermaidRender();
        });
      }
      if (immediate) {
        runMermaidRender();
      } else {
        mermaidRenderTimer = window.setTimeout(() => {
          mermaidRenderTimer = 0;
          runMermaidRender();
        }, 220);
      }
    };

    const syncMirror = (immediateMermaid = false): void => {
      const val = cleanText(model.readValue());
      div.dataset.code = val;
      textarea.classList.toggle('is-empty', val === '');
      const rawLines = val.split('\n');
      const useHighlight = isCodeHighlightLang(div.dataset.lang);
      div.classList.toggle('has-highlight', useHighlight);
      if (useHighlight) {
        const html = highlightCodeHtml(val, div.dataset.lang);
        mirrorCode.innerHTML = splitHighlightedHtmlIntoLines(html, rawLines);
      } else {
        const escHtml = rawLines.map((ln) => escapeCodeHtml(ln)).join('\n');
        mirrorCode.innerHTML = splitHighlightedHtmlIntoLines(escHtml, rawLines);
      }
      applyCiVars(mirrorCode);
      scheduleMermaidRender(immediateMermaid);
    };

    const history = attachCodeUndoHistory(textarea, div.dataset.code || '', model, () => {
      syncMirror();
      scheduleSave();
    });

    model.renderInputLines(div.dataset.code);
    updateLangBadge();
    syncMirror(true);

    const finishLangEdit = (commit: boolean): void => {
      if (!editingLang) return;
      editingLang = false;
      if (commit) {
        const nextLang = langInput.value.trim().replace(/\s+/g, '');
        const normalized = nextLang.toLowerCase() === 'text' ? '' : nextLang;
        if (normalized !== div.dataset.lang) {
          div.dataset.lang = normalized;
          updateLangBadge();
          syncMirror(true);
          scheduleSave();
        }
      }
      langInput.hidden = true;
      langBadge.hidden = false;
      previewCtrl.updateCollapse();
    };

    langBadge.addEventListener('dblclick', (event) => {
      event.preventDefault();
      event.stopPropagation();
      editingLang = true;
      langInput.value = div.dataset.lang || '';
      langBadge.hidden = true;
      langInput.hidden = false;
      langInput.focus();
      langInput.select();
    });

    langBadge.addEventListener('mousedown', (event) => {
      event.stopPropagation();
    });

    langInput.addEventListener('keydown', (event) => {
      event.stopPropagation();
      if (event.key === 'Enter') {
        event.preventDefault();
        finishLangEdit(true);
        previewCtrl.enterEdit(false);
      } else if (event.key === 'Escape') {
        event.preventDefault();
        finishLangEdit(false);
        previewCtrl.enterEdit(false);
      }
    });

    langInput.addEventListener('blur', () => {
      finishLangEdit(true);
    });

    textarea.addEventListener('beforeinput', () => {
      history.recordBeforeInput();
    });

    textarea.addEventListener('input', (event) => {
      if (isComposing() || (event instanceof InputEvent && event.isComposing)) return;
      model.normalizeInputDom();
      model.updateInputLineIndents();
      history.recordInputChange(model.readValue(), event.isTrusted);
      syncMirror();
      scheduleSave();
    });

    textarea.addEventListener('compositionstart', () => {
      textarea.classList.remove('is-empty');
    });

    textarea.addEventListener('compositionend', () => {
      model.normalizeInputDom();
      model.updateInputLineIndents();
      history.recordCompositionEnd(model.readValue());
      syncMirror();
      scheduleSave();
    });

    textarea.addEventListener('paste', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const raw = event.clipboardData ? event.clipboardData.getData('text/plain') : '';
      const cleaned = cleanText(raw);
      if (!cleaned) return;

      const sel = model.getSelectionOffsets();
      const curVal = model.readValue();
      const lineStart = curVal.lastIndexOf('\n', sel.start - 1) + 1;
      const beforeOnLine = curVal.slice(lineStart, sel.start);
      const isAtLineStartOrIndent = /^[ \t]*$/.test(beforeOnLine);
      const isMultiline = cleaned.includes('\n');

      // Single-line paste in the middle of non-empty text: keep literal without touching indentation.
      const inserted = !isMultiline && !isAtLineStartOrIndent
        ? cleaned
        : normalizePastedCode(cleaned, { dedent: isMultiline && isAtLineStartOrIndent });

      replaceCodeRange(textarea, sel.start, sel.end, inserted, sel.start + inserted.length);
    });

    textarea.addEventListener('copy', (event) => {
      const sel = model.getSelectionOffsets();
      if (sel.start === sel.end) return;
      event.preventDefault();
      event.stopPropagation();
      const text = model.readValue().slice(sel.start, sel.end);
      if (event.clipboardData) event.clipboardData.setData('text/plain', text);
    });

    textarea.addEventListener('cut', (event) => {
      const sel = model.getSelectionOffsets();
      if (sel.start === sel.end) return;
      event.preventDefault();
      event.stopPropagation();
      const text = model.readValue().slice(sel.start, sel.end);
      if (event.clipboardData) event.clipboardData.setData('text/plain', text);
      replaceCodeRange(textarea, sel.start, sel.end, '', sel.start);
    });

    textarea.addEventListener('keydown', (event) => handleCodeKeydown(event, div, textarea));
    textarea.addEventListener('focus', () => {
      clearImageSelection();
      clearCloseSelection();
      previewCtrl.setFocused(true);
    });
    textarea.addEventListener('blur', () => {
      previewCtrl.setFocused(false);
    });

    surface.addEventListener('click', (event) => {
      const target = event.target;
      if (target instanceof Element && target.closest('.np-code-bar')) return;
      // Clicking inside textarea or any of its .np-code-line children: let native caret placement stand.
      if (target instanceof Node && textarea.contains(target)) return;
      if (div.classList.contains('is-preview-collapsed')) {
        previewCtrl.enterEdit(false);
        return;
      }
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && textarea.contains(sel.anchorNode)) return;
      if (document.activeElement !== textarea) {
        textarea.focus();
        const end = textarea.value.length;
        textarea.setSelectionRange(end, end);
      }
    });

    body.append(mirror, textarea);
    surface.append(bar, mermaidPreview, body);
    div.appendChild(surface);
    return div;
  }

  return { createCodeBlock, setCodeBlockTabLevel };
}
