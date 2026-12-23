export const SAVE_DEBOUNCE_MS = 650;
export const SAVE_MAX_WAIT_MS = 2500;
export const CODE_INDENT = '    ';
export const CODE_PAIRS: Record<string, string> = { '(': ')', '[': ']', '{': '}', '"': '"', "'": "'", '`': '`' };
export const CODE_BRACKET_CLOSERS = new Set<string>([')', ']', '}']);
export const CODE_OPEN_REGEX = /^(\t*)```([^\s`]*)\s*$/;
export const CODE_CLOSE_REGEX = /^\t*```\s*$/;
export const TABLE_OPEN_REGEX = /^(\t*)@table\s*$/i;
export const TABLE_CLOSE_REGEX = /^\t*@end\s*$/i;

export type InlineMathPart =
  | { type: 'text'; value: string }
  | { type: 'math'; tex: string };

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
    return serializeTableFence(extractTableRowsFromElement(el), Number(el.dataset.tabLevel) || 0);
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

export function renderInlineMathInto(block: HTMLElement | null | undefined): void {
  if (!block || block.dataset.type !== 'text' || !window.katex) return;
  if (block.querySelector('.np-math-inline')) return;

  const raw = extractBlockText(block);
  if (!raw || !raw.includes('$')) return;

  const parts = splitInlineMath(raw);
  if (!parts.some((p) => p.type === 'math')) return;

  block.innerHTML = '';
  for (const part of parts) {
    if (part.type === 'text') {
      block.appendChild(document.createTextNode(part.value));
    } else {
      const span = document.createElement('span');
      span.className = 'np-math-inline';
      span.contentEditable = 'false';
      span.dataset.tex = part.tex;
      try {
        span.innerHTML = window.katex.renderToString(part.tex, { displayMode: false, throwOnError: false });
      } catch {
        span.textContent = '$' + part.tex + '$';
      }
      block.appendChild(span);
    }
  }
}

export function expandInlineMathIn(block: HTMLElement | null | undefined): boolean {
  if (!block || block.dataset.type !== 'text') return false;
  if (!block.querySelector('.np-math-inline')) return false;
  const raw = extractBlockText(block);
  block.textContent = raw;
  if (!raw) block.appendChild(document.createElement('br'));
  return true;
}

export function normPath(p: string | null | undefined): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}
