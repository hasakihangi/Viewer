export const SAVE_DEBOUNCE_MS = 650;
export const SAVE_MAX_WAIT_MS = 2500;
export const CODE_INDENT = '    ';
export const CODE_PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
export const CODE_BRACKET_CLOSERS = new Set<string>([')', ']', '}']);
export const CODE_OPEN_REGEX = /^(\t*)```([^\s`]*)\s*$/;
export const CODE_CLOSE_REGEX = /^\t*```\s*$/;
const PASTE_CODE_OPEN_REGEX = /^(\t*)[ \t]*(`{3,})([^\s`]*)(?:[ \t][^`]*)?$/;
export const TABLE_OPEN_REGEX = /^(\t*)@table\s*$/i;
export const TABLE_CLOSE_REGEX = /^\t*@end\s*$/i;
const TABLE_COLS_COMMENT_REGEX = /^(\t*)<!--\s*cols:\s*([0-9,\s]+?)\s*-->\s*$/i;
export const DIVIDER_LINE_REGEX = /^\s*---\s*$/;
export const MD_HEADING_LINE_REGEX = /^(#{1,6})[ \t]+(.*)$/;
export const MD_HEADING_CLOSING_HASHES_REGEX = /[ \t]+#+[ \t]*$/;

export type TableSyntax = 'at' | 'md';

export type InlineRichPart =
  | { type: 'text'; value: string }
  | { type: 'math'; tex: string }
  | { type: 'bold'; text: string };

export type InlineRichRangePart =
  | { type: 'text'; value: string; start: number; end: number }
  | { type: 'math'; tex: string; raw: string; start: number; end: number }
  | { type: 'bold'; text: string; raw: string; start: number; end: number };

export type InlineMathPart =
  | { type: 'text'; value: string }
  | { type: 'math'; tex: string };

export interface PasteCodeFenceOpenMatch {
  tabLevel: number;
  fenceLen: number;
  lang: string;
}

export function matchPasteCodeFenceOpen(line: string): PasteCodeFenceOpenMatch | null {
  const m = line.match(PASTE_CODE_OPEN_REGEX);
  if (!m) return null;
  return {
    tabLevel: m[1].length,
    fenceLen: m[2].length,
    lang: m[3] || ''
  };
}

export function isPasteCodeFenceClose(line: string, fenceLen: number): boolean {
  const trimmed = line.replace(/^[\t ]+/, '');
  if (trimmed.length < fenceLen || trimmed[0] !== '`') return false;
  let count = 0;
  while (count < trimmed.length && trimmed[count] === '`') count++;
  return count >= fenceLen && trimmed.slice(count).trim().length === 0;
}

export function expandLeadingTabs(line: string, tabWidth = 4): string {
  let i = 0;
  let col = 0;
  while (i < line.length && (line[i] === ' ' || line[i] === '\t')) {
    if (line[i] === ' ') col += 1;
    else col += tabWidth - (col % tabWidth);
    i++;
  }
  return i === 0 ? line : ' '.repeat(col) + line.slice(i);
}

export function normalizePastedCode(raw: string, options?: { dedent?: boolean }): string {
  const cleaned = cleanText(raw);
  if (!cleaned) return '';
  const lines = cleaned.split('\n').map((line) => expandLeadingTabs(line, 4));
  if (!options?.dedent || lines.length <= 1) {
    return lines.join('\n');
  }
  let minIndent = Infinity;
  const normalized = lines.map((line) => {
    if (/^ +$/.test(line)) return '';
    if (line.length > 0) {
      let spaces = 0;
      while (spaces < line.length && line[spaces] === ' ') spaces++;
      if (spaces < minIndent) minIndent = spaces;
    }
    return line;
  });
  if (!Number.isFinite(minIndent) || minIndent <= 0) {
    return normalized.join('\n');
  }
  return normalized.map((line) => (line.length > 0 ? line.slice(minIndent) : '')).join('\n');
}

export function serializeCodeFence(code: string, tabLevel = 0, lang = ''): string {
  const tabs = Math.max(0, Number(tabLevel) || 0);
  const prefix = '\t'.repeat(tabs);
  const clean = cleanText(code);
  const header = prefix + '```' + (lang ? String(lang).trim() : '');
  const footer = prefix + '```';
  if (clean === '') return header + '\n' + footer;
  const body = clean.split('\n').map((line) => (line ? prefix + line : prefix));
  return [header, ...body, footer].join('\n');
}

export function serializeTableFence(rows: string[][], tabLevel = 0): string {
  const tabs = Math.max(0, Number(tabLevel) || 0);
  const prefix = '\t'.repeat(tabs);
  const header = prefix + '@table';
  const footer = prefix + '@end';
  if (!Array.isArray(rows) || rows.length === 0) return header + '\n' + footer;
  const body = rows.map((row) => {
    const cells = Array.isArray(row) ? row : [];
    const encoded = cells.map((cell) => cleanText(cell).replace(/\t/g, ' ').replace(/\n/g, '<br>'));
    return prefix + encoded.join('\t');
  });
  return [header, ...body, footer].join('\n');
}

export function serializeMdTable(rows: string[][], tabLevel = 0): string {
  const tabs = Math.max(0, Number(tabLevel) || 0);
  const prefix = '\t'.repeat(tabs);
  const normalized = Array.isArray(rows) && rows.length > 0 ? rows : [['', ''], ['', '']];
  let maxCols = 1;
  for (const row of normalized) {
    if (Array.isArray(row) && row.length > maxCols) maxCols = row.length;
  }
  const encodeRow = (row: string[]): string => {
    const cells: string[] = [];
    for (let c = 0; c < maxCols; c++) {
      const raw = cleanText(row[c] ?? '')
        .replace(/\|/g, '\\|')
        .replace(/\n/g, '<br>');
      cells.push(raw);
    }
    return `${prefix}| ${cells.join(' | ')} |`;
  };
  const sep = `${prefix}| ${new Array<string>(maxCols).fill('---').join(' | ')} |`;
  const lines = [encodeRow(normalized[0] || []), sep];
  for (let r = 1; r < normalized.length; r++) {
    lines.push(encodeRow(normalized[r] || []));
  }
  return lines.join('\n');
}

export interface TableColsCommentMatch {
  tabLevel: number;
  colWidths: number[];
}

export function normalizeTableColWidths(widths?: number[] | null): number[] | undefined {
  if (!Array.isArray(widths) || widths.length === 0) return undefined;
  const cleaned = widths
    .map((w) => Math.round(Number(w)))
    .filter((w) => Number.isFinite(w) && w >= 32 && w <= 4000);
  return cleaned.length > 0 ? cleaned : undefined;
}

export function parseTableColsComment(line: string): TableColsCommentMatch | null {
  const m = line.match(TABLE_COLS_COMMENT_REGEX);
  if (!m) return null;
  const parsed = m[2]
    .split(',')
    .map((part) => Math.round(Number(part.trim())))
    .filter((n) => Number.isFinite(n) && n >= 32 && n <= 4000);
  if (parsed.length === 0) return null;
  return {
    tabLevel: m[1].length,
    colWidths: parsed
  };
}

export function extractTableColWidthsFromElement(el: HTMLElement | null | undefined): number[] | undefined {
  if (!el || !el.dataset.colWidths) return undefined;
  const parsed = el.dataset.colWidths
    .split(',')
    .map((part) => Math.round(Number(part.trim())))
    .filter((n) => Number.isFinite(n) && n >= 32 && n <= 4000);
  return parsed.length > 0 ? parsed : undefined;
}

export function serializeTableBlock(
  rows: string[][],
  tabLevel = 0,
  syntax: TableSyntax = 'at',
  colWidths?: number[]
): string {
  const body = syntax === 'md' ? serializeMdTable(rows, tabLevel) : serializeTableFence(rows, tabLevel);
  const normalized = normalizeTableColWidths(colWidths);
  if (!normalized) return body;
  const prefix = '\t'.repeat(Math.max(0, Number(tabLevel) || 0));
  return `${prefix}<!-- cols: ${normalized.join(',')} -->\n${body}`;
}

export function splitMdTableCells(rawLine: string, tabLevel = 0): string[] {
  const line = stripLeadingTabs(rawLine, tabLevel).trim();
  const cells: string[] = [];
  let buf = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length && line[i + 1] === '|') {
      buf += '|';
      i++;
      continue;
    }
    if (ch === '|') {
      cells.push(buf);
      buf = '';
      continue;
    }
    buf += ch;
  }
  cells.push(buf);

  if (line.startsWith('|') && cells.length > 0 && cells[0].trim() === '') {
    cells.shift();
  }
  if (line.endsWith('|') && !line.endsWith('\\|') && cells.length > 0 && cells[cells.length - 1].trim() === '') {
    cells.pop();
  }
  return cells.map((cell) => cleanText(cell).trim().replace(/<br\s*\/?>/gi, '\n'));
}

export function getLeadingTabsCount(line: string): number {
  let i = 0;
  while (i < line.length && line[i] === '\t') i++;
  return i;
}

export function isMdTableRowLine(rawLine: string, tabLevel = 0): boolean {
  const line = stripLeadingTabs(rawLine, tabLevel).trim();
  if (!line || !line.includes('|')) return false;
  // Must have at least one unescaped pipe
  let hasUnescapedPipe = false;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && i + 1 < line.length) {
      i++;
      continue;
    }
    if (line[i] === '|') {
      hasUnescapedPipe = true;
      break;
    }
  }
  if (!hasUnescapedPipe) return false;
  const cells = splitMdTableCells(rawLine, tabLevel);
  return cells.length >= 1;
}

export function isMdTableSeparatorLine(rawLine: string, tabLevel = 0): boolean {
  const line = stripLeadingTabs(rawLine, tabLevel).trim();
  if (!line || !line.includes('-') || !line.includes('|')) return false;
  const cells = splitMdTableCells(rawLine, tabLevel);
  if (cells.length === 0) return false;
  return cells.every((cell) => /^:?-{2,}:?$/.test(cell.trim()));
}

export function parseMdTableLines(headerLine: string, bodyLines: string[], tabLevel = 0): string[][] {
  const rows: string[][] = [splitMdTableCells(headerLine, tabLevel)];
  for (const rawLine of bodyLines) {
    rows.push(splitMdTableCells(rawLine, tabLevel));
  }
  let maxCols = 0;
  for (const row of rows) {
    if (row.length > maxCols) maxCols = row.length;
  }
  const colCount = Math.max(1, maxCols);
  return rows.map((row) => {
    if (row.length >= colCount) return row;
    return [...row, ...new Array<string>(colCount - row.length).fill('')];
  });
}

export function parseTableLines(lines: string[], tabLevel = 0): string[][] {
  const rows: string[][] = [];
  let maxCols = 0;
  for (const rawLine of lines) {
    const line = stripLeadingTabs(rawLine, tabLevel);
    const cells = line.split('\t').map((cell) => cleanText(cell).replace(/<br\s*\/?>/gi, '\n'));
    if (cells.length > maxCols) maxCols = cells.length;
    rows.push(cells);
  }
  if (rows.length === 0) {
    return [['', ''], ['', '']];
  }
  const colCount = Math.max(1, maxCols);
  return rows.map((row) => {
    if (row.length >= colCount) return row;
    return [...row, ...new Array<string>(colCount - row.length).fill('')];
  });
}

export function extractTableRowsFromElement(el: HTMLElement | null | undefined): string[][] {
  if (!el) return [];
  const trs = el.querySelectorAll<HTMLTableRowElement>('tr.np-table-row');
  const rows: string[][] = [];
  for (const tr of trs) {
    const cells = tr.querySelectorAll<HTMLElement>('.np-table-cell');
    const row: string[] = [];
    for (const cell of cells) {
      row.push(readTableCellText(cell));
    }
    if (row.length > 0) rows.push(row);
  }
  return rows;
}

export function readTableCellText(cell: HTMLElement): string {
  let out = '';
  const walk = (node: Node): void => {
    const nodes = node.childNodes;
    for (let i = 0; i < nodes.length; i++) {
      const child = nodes[i];
      if (child.nodeType === Node.TEXT_NODE) {
        out += child.nodeValue || '';
      } else if (child.nodeType === Node.ELEMENT_NODE) {
        const el = child as HTMLElement;
        if (el.tagName === 'BR') {
          if (i < nodes.length - 1 || node !== cell) {
            out += '\n';
          }
        } else if (el.classList.contains('np-bold')) {
          out += '**';
          walk(el);
          out += '**';
        } else if (el.tagName === 'DIV' || el.tagName === 'P') {
          if (out.length > 0 && !out.endsWith('\n')) out += '\n';
          walk(el);
        } else {
          walk(el);
        }
      }
    }
  };
  walk(cell);
  return cleanText(out).replace(/\n$/, '');
}

export function stripLeadingTabs(line: string, maxTabs: number): string {
  if (!maxTabs || maxTabs <= 0) return line;
  let i = 0;
  while (i < maxTabs && i < line.length && line[i] === '\t') i++;
  return line.slice(i);
}

export function cleanText(text: unknown): string {
  return String(text ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u00A0/g, ' ');
}

export function formatTime(date = new Date()): string {
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  const ss = String(date.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function readBlobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('read-failed'));
    reader.readAsDataURL(blob);
  });
}

export function extractBlockText(el: HTMLElement | null | undefined): string {
  if (!el) return '';
  if (el.dataset && el.dataset.type === 'math') {
    const tex = el.dataset.tex ?? '';
    return `$$\n${tex}\n$$`;
  }
  if (el.dataset && el.dataset.type === 'code') {
    const input = el.querySelector<HTMLTextAreaElement>('.np-code-input');
    const code = input ? input.value : (el.dataset.code ?? '');
    return serializeCodeFence(code, Number(el.dataset.tabLevel) || 0, el.dataset.lang || '');
  }
  if (el.dataset && el.dataset.type === 'table') {
    const syntax: TableSyntax = el.dataset.syntax === 'md' ? 'md' : 'at';
    return serializeTableBlock(
      extractTableRowsFromElement(el),
      Number(el.dataset.tabLevel) || 0,
      syntax,
      extractTableColWidthsFromElement(el)
    );
  }
  if (el.dataset && el.dataset.type === 'divider') {
    return '---';
  }
  let out = '';
  const nodes = el.childNodes;
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.nodeValue || '';
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const childEl = node as HTMLElement;
      const tag = childEl.tagName;
      if (childEl.classList.contains('np-math-inline')) {
        out += '$' + (childEl.dataset.tex || '') + '$';
      } else if (childEl.classList.contains('np-bold')) {
        out += '**' + extractBlockText(childEl) + '**';
      } else if (tag === 'BR') {
        if (i < nodes.length - 1) out += '\n';
      } else if (!childEl.classList.contains('np-img-actions') && !childEl.classList.contains('np-close-label')) {
        out += extractBlockText(childEl);
      }
    }
  }
  return cleanText(out);
}

export function splitInlineMath(text: string): InlineMathPart[] {
  const parts: InlineMathPart[] = [];
  let buf = '';
  let i = 0;
  const n = text.length;

  while (i < n) {
    if (text[i] === '\\' && i + 1 < n && text[i + 1] === '$') {
      buf += '\\$';
      i += 2;
      continue;
    }
    if (text[i] === '$' && (i + 1 >= n || text[i + 1] !== '$')) {
      let j = i + 1;
      let found = -1;
      while (j < n) {
        if (text[j] === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (text[j] === '\n') break;
        if (text[j] === '$' && (j + 1 >= n || text[j + 1] !== '$')) {
          found = j;
          break;
        }
        j++;
      }
      const tex = found > i + 1 ? text.slice(i + 1, found) : '';
      if (found > i + 1 && tex.trim().length > 0) {
        if (buf) {
          parts.push({ type: 'text', value: buf });
          buf = '';
        }
        parts.push({ type: 'math', tex });
        i = found + 1;
        continue;
      }
    }
    buf += text[i];
    i++;
  }

  if (buf) parts.push({ type: 'text', value: buf });
  return parts;
}

export function splitInlineRichWithRanges(text: string): InlineRichRangePart[] {
  const parts: InlineRichRangePart[] = [];
  let buf = '';
  let bufStart = 0;
  let i = 0;
  const n = text.length;

  const flushBuf = (end: number): void => {
    if (buf) {
      parts.push({ type: 'text', value: buf, start: bufStart, end });
      buf = '';
    }
  };

  while (i < n) {
    if (text[i] === '\\' && i + 1 < n && (text[i + 1] === '$' || text[i + 1] === '*')) {
      if (!buf) bufStart = i;
      buf += text[i] + text[i + 1];
      i += 2;
      continue;
    }
    // Inline math: $...$
    if (text[i] === '$' && (i + 1 >= n || text[i + 1] !== '$')) {
      let j = i + 1;
      let found = -1;
      while (j < n) {
        if (text[j] === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (text[j] === '\n') break;
        if (text[j] === '$' && (j + 1 >= n || text[j + 1] !== '$')) {
          found = j;
          break;
        }
        j++;
      }
      const tex = found > i + 1 ? text.slice(i + 1, found) : '';
      if (found > i + 1 && tex.trim().length > 0) {
        flushBuf(i);
        const end = found + 1;
        parts.push({ type: 'math', tex, raw: text.slice(i, end), start: i, end });
        i = end;
        continue;
      }
    }
    // Inline bold: **...**
    if (text[i] === '*' && i + 1 < n && text[i + 1] === '*') {
      let j = i + 2;
      let found = -1;
      while (j + 1 < n) {
        if (text[j] === '\\' && j + 1 < n) {
          j += 2;
          continue;
        }
        if (text[j] === '\n') break;
        if (text[j] === '*' && text[j + 1] === '*') {
          found = j;
          break;
        }
        j++;
      }
      const boldText = found > i + 2 ? text.slice(i + 2, found) : '';
      if (found > i + 2 && boldText.length > 0) {
        flushBuf(i);
        const end = found + 2;
        parts.push({ type: 'bold', text: boldText, raw: text.slice(i, end), start: i, end });
        i = end;
        continue;
      }
    }
    if (!buf) bufStart = i;
    buf += text[i];
    i++;
  }

  flushBuf(n);
  return parts;
}

export function splitInlineRich(text: string): InlineRichPart[] {
  return splitInlineRichWithRanges(text).map((part) => {
    if (part.type === 'text') return { type: 'text', value: part.value };
    if (part.type === 'math') return { type: 'math', tex: part.tex };
    return { type: 'bold', text: part.text };
  });
}

type DesiredInlineNode =
  | { kind: 'text'; text: string }
  | { kind: 'bold'; text: string }
  | { kind: 'bold-raw'; text: string }
  | { kind: 'math'; tex: string };

function matchesInlineDom(block: HTMLElement, desired: DesiredInlineNode[]): boolean {
  const nodes = block.childNodes;
  if (desired.length === 0) {
    return nodes.length === 1 && nodes[0].nodeName === 'BR';
  }
  if (nodes.length !== desired.length) return false;
  for (let i = 0; i < desired.length; i++) {
    const node = nodes[i];
    const d = desired[i];
    if (d.kind === 'text') {
      if (node.nodeType !== Node.TEXT_NODE || node.nodeValue !== d.text) return false;
    } else if (d.kind === 'bold') {
      if (node.nodeType !== Node.ELEMENT_NODE) return false;
      const el = node as HTMLElement;
      if (
        el.tagName !== 'STRONG'
        || !el.classList.contains('np-bold')
        || el.childNodes.length !== 1
        || el.firstChild?.nodeType !== Node.TEXT_NODE
        || el.firstChild.nodeValue !== d.text
      ) {
        return false;
      }
    } else if (d.kind === 'bold-raw') {
      if (node.nodeType !== Node.ELEMENT_NODE) return false;
      const el = node as HTMLElement;
      if (
        el.tagName !== 'SPAN'
        || !el.classList.contains('np-bold-raw')
        || el.childNodes.length !== 1
        || el.firstChild?.nodeType !== Node.TEXT_NODE
        || el.firstChild.nodeValue !== d.text
      ) {
        return false;
      }
    } else {
      if (node.nodeType !== Node.ELEMENT_NODE) return false;
      const el = node as HTMLElement;
      if (!el.classList.contains('np-math-inline') || el.dataset.tex !== d.tex) return false;
    }
  }
  return true;
}

export function syncInlineFormattingIn(
  block: HTMLElement | null | undefined,
  activeRawOffset: number | null
): boolean {
  if (!block || block.dataset.type !== 'text') return false;

  const raw = extractBlockText(block);
  if (!raw) {
    if (block.childNodes.length === 1 && block.firstChild?.nodeName === 'BR') return false;
    block.innerHTML = '';
    block.appendChild(document.createElement('br'));
    return true;
  }

  const desired: DesiredInlineNode[] = [];
  const pushText = (value: string): void => {
    if (!value) return;
    const prev = desired[desired.length - 1];
    if (prev && prev.kind === 'text') {
      prev.text += value;
    } else {
      desired.push({ kind: 'text', text: value });
    }
  };

  if (!raw.includes('$') && !raw.includes('**')) {
    pushText(raw);
  } else {
    const parts = splitInlineRichWithRanges(raw);
    for (const part of parts) {
      if (part.type === 'text') {
        pushText(part.value);
      } else if (part.type === 'bold') {
        const isActive = activeRawOffset !== null && part.start <= activeRawOffset && activeRawOffset <= part.end;
        if (isActive) {
          desired.push({ kind: 'bold-raw', text: part.raw });
        } else {
          desired.push({ kind: 'bold', text: part.text });
        }
      } else {
        const isActive = activeRawOffset !== null && part.start <= activeRawOffset && activeRawOffset <= part.end;
        if (isActive || !window.katex) {
          pushText(part.raw);
        } else {
          desired.push({ kind: 'math', tex: part.tex });
        }
      }
    }
  }

  if (matchesInlineDom(block, desired)) return false;

  block.innerHTML = '';
  for (const d of desired) {
    if (d.kind === 'text') {
      block.appendChild(document.createTextNode(d.text));
    } else if (d.kind === 'bold') {
      const strong = document.createElement('strong');
      strong.className = 'np-bold';
      strong.textContent = d.text;
      block.appendChild(strong);
    } else if (d.kind === 'bold-raw') {
      const span = document.createElement('span');
      span.className = 'np-bold-raw';
      span.textContent = d.text;
      block.appendChild(span);
    } else {
      const span = document.createElement('span');
      span.className = 'np-math-inline';
      span.contentEditable = 'false';
      span.dataset.tex = d.tex;
      try {
        span.innerHTML = window.katex
          ? window.katex.renderToString(d.tex, { displayMode: false, throwOnError: false })
          : '$' + d.tex + '$';
      } catch {
        span.textContent = '$' + d.tex + '$';
      }
      block.appendChild(span);
    }
  }
  return true;
}

export function renderInlineFormattingInto(block: HTMLElement | null | undefined): void {
  syncInlineFormattingIn(block, null);
}

export function expandInlineFormattingIn(block: HTMLElement | null | undefined): boolean {
  if (!block || block.dataset.type !== 'text') return false;
  if (!block.querySelector('.np-math-inline, .np-bold, .np-bold-raw')) return false;
  const raw = extractBlockText(block);
  block.textContent = raw;
  if (!raw) block.appendChild(document.createElement('br'));
  return true;
}

export function renderInlineMathInto(block: HTMLElement | null | undefined): void {
  renderInlineFormattingInto(block);
}

export function expandInlineMathIn(block: HTMLElement | null | undefined): boolean {
  return expandInlineFormattingIn(block);
}

export function normPath(p: string | null | undefined): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
