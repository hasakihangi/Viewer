import { t } from '../i18n.js';
import { matchesKeybinding } from '../keybindings.js';
import { cleanText, readTableCellText } from './utils.js';

export interface TableBlockOptions {
  tabLevel?: number;
}

export interface TableMenuItem {
  label: string;
  danger?: boolean;
  onClick: () => unknown;
}

export interface TableBlockToolsDeps {
  isComposing: () => boolean;
  saveNowAsync: (opts?: { flushAll?: boolean }) => Promise<boolean | void>;
  scheduleSave: () => void;
  ensureStructure: () => void;
  commitDiscreteEdit: <T>(fn: () => T) => T;
  createTextBlock: (text?: string, renderMath?: boolean) => HTMLDivElement;
  placeCaret: (el: Element | null, atEnd?: boolean) => void;
  focusBlock: (block: Element | null, fromBottom?: boolean) => void;
  clearImageSelection: () => void;
  clearCloseSelection: () => void;
  showEditorMenuItems: (x: number, y: number, items: TableMenuItem[]) => void;
}

export interface TableBlockTools {
  createTableBlock: (rows?: string[][], options?: TableBlockOptions) => HTMLDivElement;
  focusTableCell: (block: HTMLElement, fromBottom?: boolean) => void;
}

export function setTableBlockTabLevel(block: HTMLElement, level: number | string): void {
  const tabs = Math.max(0, Math.min(16, Number(level) || 0));
  if (tabs > 0) {
    block.dataset.tabLevel = String(tabs);
    block.style.setProperty('--tab-level', String(tabs));
  } else {
    delete block.dataset.tabLevel;
    block.style.removeProperty('--tab-level');
  }
}

function writeCellText(cell: HTMLElement, text: string): void {
  cell.innerHTML = '';
  const clean = cleanText(text);
  if (!clean) return;
  const lines = clean.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) cell.appendChild(document.createElement('br'));
    if (lines[i]) cell.appendChild(document.createTextNode(lines[i]));
  }
  if (clean.endsWith('\n')) {
    cell.appendChild(document.createElement('br'));
  }
}

function focusCell(cell: HTMLElement | null, atEnd = true): void {
  if (!cell) return;
  cell.focus();
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(cell);
  range.collapse(!atEnd);
  sel.removeAllRanges();
  sel.addRange(range);
}

function isCaretAtCellStart(cell: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!cell.contains(range.startContainer)) return false;
  const probe = document.createRange();
  probe.selectNodeContents(cell);
  probe.setEnd(range.startContainer, range.startOffset);
  return probe.toString().length === 0;
}

function isCaretAtCellEnd(cell: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!cell.contains(range.endContainer)) return false;
  const probe = document.createRange();
  probe.selectNodeContents(cell);
  probe.setStart(range.endContainer, range.endOffset);
  return probe.toString().length === 0;
}

function isCaretOnCellEdgeLine(cell: HTMLElement, edge: 'first' | 'last'): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  if (readTableCellText(cell) === '') return true;
  const range = sel.getRangeAt(0);
  if (!cell.contains(range.startContainer)) return false;
  const rects = range.getClientRects();
  const caretRect = rects.length > 0 ? rects[0] : range.getBoundingClientRect();
  if (!caretRect || (caretRect.height === 0 && caretRect.top === 0)) {
    return edge === 'first' ? isCaretAtCellStart(cell) : isCaretAtCellEnd(cell);
  }
  const cellRect = cell.getBoundingClientRect();
  const lineH = parseFloat(getComputedStyle(cell).lineHeight) || 24;
  if (edge === 'first') return (caretRect.top - cellRect.top) < lineH * 0.75;
  return (cellRect.bottom - caretRect.bottom) < lineH * 0.75;
}

function normalizeRows(rows?: string[][]): string[][] {
  if (!Array.isArray(rows) || rows.length === 0) {
    return [['', ''], ['', '']];
  }
  let maxCols = 0;
  for (const row of rows) {
    if (Array.isArray(row) && row.length > maxCols) maxCols = row.length;
  }
  const colCount = Math.max(1, maxCols);
  return rows.map((row) => {
    const arr = Array.isArray(row) ? row.map((c) => cleanText(c)) : [];
    while (arr.length < colCount) arr.push('');
    return arr;
  });
}

export function createTableBlockTools({
  isComposing,
  saveNowAsync,
  scheduleSave,
  ensureStructure,
  commitDiscreteEdit,
  createTextBlock,
  placeCaret,
  focusBlock,
  clearImageSelection,
  clearCloseSelection,
  showEditorMenuItems
}: TableBlockToolsDeps): TableBlockTools {
  function focusTableCell(block: HTMLElement, fromBottom = false): void {
    const cells = block.querySelectorAll<HTMLElement>('.np-table-cell');
    if (cells.length === 0) return;
    const target = fromBottom ? cells[cells.length - 1] : cells[0];
    focusCell(target, fromBottom);
  }

  function createTableBlock(initialRows?: string[][], options: TableBlockOptions = {}): HTMLDivElement {
    const rowsData = normalizeRows(initialRows);

    const block = document.createElement('div');
    block.className = 'np-block np-table-block';
    block.dataset.type = 'table';
    block.contentEditable = 'false';
    setTableBlockTabLevel(block, options.tabLevel || 0);

    const surface = document.createElement('div');
    surface.className = 'np-table-surface';

    const wrap = document.createElement('div');
    wrap.className = 'np-table-wrap';

    const table = document.createElement('table');
    table.className = 'np-table';

    const tbody = document.createElement('tbody');
    table.appendChild(tbody);

    const addColBtn = document.createElement('button');
    addColBtn.type = 'button';
    addColBtn.className = 'np-table-add-col';
    addColBtn.textContent = '+';
    addColBtn.title = t('notepad.tableAddCol');

    const addRowBtn = document.createElement('button');
    addRowBtn.type = 'button';
    addRowBtn.className = 'np-table-add-row';
    addRowBtn.textContent = '+';
    addRowBtn.title = t('notepad.tableAddRow');

    wrap.append(table, addColBtn);
    surface.append(wrap, addRowBtn);
    block.appendChild(surface);

    function getRows(): HTMLTableRowElement[] {
      return Array.from(tbody.querySelectorAll<HTMLTableRowElement>('tr.np-table-row'));
    }

    function getColCount(): number {
      const firstRow = tbody.querySelector<HTMLTableRowElement>('tr.np-table-row');
      return firstRow ? firstRow.children.length : 2;
    }

    function getCellPosition(cell: HTMLElement): { rowIdx: number; colIdx: number } {
      const td = cell.closest('td');
      const tr = cell.closest('tr');
      if (!td || !tr) return { rowIdx: -1, colIdx: -1 };
      const rows = getRows();
      const rowIdx = rows.indexOf(tr);
      const colIdx = Array.from(tr.children).indexOf(td);
      return { rowIdx, colIdx };
    }

    function getCellAt(rowIdx: number, colIdx: number): HTMLElement | null {
      const rows = getRows();
      if (rowIdx < 0 || rowIdx >= rows.length) return null;
      const td = rows[rowIdx].children[colIdx];
      return td ? td.querySelector<HTMLElement>('.np-table-cell') : null;
    }

    function isRowEmpty(tr: HTMLTableRowElement): boolean {
      const cells = tr.querySelectorAll<HTMLElement>('.np-table-cell');
      for (const cell of cells) {
        if (readTableCellText(cell) !== '') return false;
      }
      return true;
    }

    function isTableEmpty(): boolean {
      const rows = getRows();
      return rows.every((tr) => isRowEmpty(tr));
    }

    function exitTableAfter(): void {
      const tabPrefix = '\t'.repeat(Number(block.dataset.tabLevel) || 0);
      let next = block.nextElementSibling;
      if (!next || (next instanceof HTMLElement && next.dataset.type !== 'text')) {
        next = createTextBlock(tabPrefix);
        block.after(next);
        ensureStructure();
      }
      if (next instanceof HTMLElement && next.dataset.type === 'text') {
        placeCaret(next, false);
        next.scrollIntoView({ block: 'nearest' });
      } else {
        focusBlock(next, false);
      }
    }

    function exitTableBefore(): void {
      const prev = block.previousElementSibling;
      if (prev) {
        focusBlock(prev, true);
      } else {
        const blank = createTextBlock('');
        block.before(blank);
        ensureStructure();
        placeCaret(blank, false);
      }
    }

    function deleteEntireTable(): void {
      commitDiscreteEdit(() => {
        const blank = createTextBlock('');
        block.replaceWith(blank);
        ensureStructure();
        placeCaret(blank, false);
        scheduleSave();
      });
    }

    function insertRowAt(index: number, values?: string[]): HTMLTableRowElement {
      const colCount = Math.max(1, getColCount(), values ? values.length : 0);
      const tr = document.createElement('tr');
      tr.className = 'np-table-row';
      for (let c = 0; c < colCount; c++) {
        tr.appendChild(createTd(values ? (values[c] ?? '') : ''));
      }
      const rows = getRows();
      if (index >= rows.length) {
        tbody.appendChild(tr);
      } else {
        tbody.insertBefore(tr, rows[Math.max(0, index)]);
      }
      return tr;
    }

    function insertColumnAt(colIdx: number): void {
      const rows = getRows();
      for (const tr of rows) {
        const td = createTd('');
        if (colIdx >= tr.children.length) {
          tr.appendChild(td);
        } else {
          tr.insertBefore(td, tr.children[Math.max(0, colIdx)]);
        }
      }
    }

    function deleteRowAt(rowIdx: number): void {
      const rows = getRows();
      if (rows.length <= 1) {
        deleteEntireTable();
        return;
      }
      const target = rows[rowIdx];
      if (!target) return;
      commitDiscreteEdit(() => {
        target.remove();
        scheduleSave();
        const nextRowIdx = Math.min(rowIdx, getRows().length - 1);
        const focusTarget = getCellAt(Math.max(0, nextRowIdx), 0);
        focusCell(focusTarget, true);
      });
    }

    function deleteColumnAt(colIdx: number): void {
      const colCount = getColCount();
      if (colCount <= 1) {
        deleteEntireTable();
        return;
      }
      commitDiscreteEdit(() => {
        for (const tr of getRows()) {
          const td = tr.children[colIdx];
          if (td) td.remove();
        }
        scheduleSave();
        const nextCol = Math.min(colIdx, getColCount() - 1);
        focusCell(getCellAt(0, Math.max(0, nextCol)), true);
      });
    }

    function insertCellLineBreak(cell: HTMLElement): void {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (!cell.contains(range.startContainer)) return;
      range.deleteContents();
      const br = document.createElement('br');
      range.insertNode(br);

      // Ensure caret can move onto a trailing empty line inside contentEditable.
      const needsTrailingBr = !br.nextSibling
        || (br.nextSibling.nodeType === Node.TEXT_NODE && !br.nextSibling.nodeValue);
      if (needsTrailingBr) {
        const sentinel = document.createElement('br');
        br.after(sentinel);
      }

      const nextRange = document.createRange();
      nextRange.setStartAfter(br);
      nextRange.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nextRange);
      scheduleSave();
    }

    function createTd(text: string): HTMLTableCellElement {
      const td = document.createElement('td');
      td.className = 'np-table-td';

      const cell = document.createElement('div');
      cell.className = 'np-table-cell';
      cell.contentEditable = 'true';
      cell.spellcheck = false;
      writeCellText(cell, text);

      cell.addEventListener('focus', () => {
        clearImageSelection();
        clearCloseSelection();
        block.classList.add('is-focused');
      });

      cell.addEventListener('blur', () => {
        window.setTimeout(() => {
          if (!block.contains(document.activeElement)) {
            block.classList.remove('is-focused');
          }
        }, 0);
      });

      cell.addEventListener('input', (e) => {
        e.stopPropagation();
        scheduleSave();
      });

      cell.addEventListener('keydown', (e) => {
        if (isComposing() || e.isComposing || e.keyCode === 229) return;

        if (matchesKeybinding(e, 'notepadSave')) {
          e.preventDefault();
          e.stopPropagation();
          void saveNowAsync({ flushAll: true });
          return;
        }

        const { rowIdx, colIdx } = getCellPosition(cell);
        if (rowIdx < 0 || colIdx < 0) return;
        const rows = getRows();
        const colCount = getColCount();

        if (e.key === 'Tab') {
          e.preventDefault();
          e.stopPropagation();
          if (e.shiftKey) {
            if (colIdx > 0) {
              focusCell(getCellAt(rowIdx, colIdx - 1), true);
            } else if (rowIdx > 0) {
              focusCell(getCellAt(rowIdx - 1, colCount - 1), true);
            }
          } else {
            if (colIdx + 1 < colCount) {
              focusCell(getCellAt(rowIdx, colIdx + 1), true);
            } else if (rowIdx + 1 < rows.length) {
              focusCell(getCellAt(rowIdx + 1, 0), true);
            } else {
              commitDiscreteEdit(() => {
                insertRowAt(rows.length);
                scheduleSave();
              });
              focusCell(getCellAt(rows.length, 0), false);
            }
          }
          return;
        }

        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          if (e.shiftKey) {
            insertCellLineBreak(cell);
            return;
          }
          if (e.ctrlKey || e.metaKey) {
            exitTableAfter();
            return;
          }
          if (rowIdx === rows.length - 1) {
            if (rows.length > 1 && isRowEmpty(rows[rowIdx])) {
              commitDiscreteEdit(() => {
                rows[rowIdx].remove();
                scheduleSave();
              });
              exitTableAfter();
            } else {
              commitDiscreteEdit(() => {
                insertRowAt(rows.length);
                scheduleSave();
              });
              focusCell(getCellAt(rows.length, 0), false);
            }
          } else {
            focusCell(getCellAt(rowIdx + 1, colIdx), true);
          }
          return;
        }

        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          exitTableAfter();
          return;
        }

        if (e.key === 'ArrowUp' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
          if (isCaretOnCellEdgeLine(cell, 'first')) {
            e.preventDefault();
            e.stopPropagation();
            if (rowIdx > 0) {
              focusCell(getCellAt(rowIdx - 1, colIdx), true);
            } else {
              exitTableBefore();
            }
          }
          return;
        }

        if (e.key === 'ArrowDown' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
          if (isCaretOnCellEdgeLine(cell, 'last')) {
            e.preventDefault();
            e.stopPropagation();
            if (rowIdx + 1 < rows.length) {
              focusCell(getCellAt(rowIdx + 1, colIdx), false);
            } else {
              exitTableAfter();
            }
          }
          return;
        }

        if (e.key === 'Backspace' && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey) {
          if (isCaretAtCellStart(cell)) {
            if (isTableEmpty()) {
              e.preventDefault();
              e.stopPropagation();
              deleteEntireTable();
              return;
            }
            if (rows.length > 1 && isRowEmpty(rows[rowIdx])) {
              e.preventDefault();
              e.stopPropagation();
              const prevRow = Math.max(0, rowIdx - 1);
              commitDiscreteEdit(() => {
                rows[rowIdx].remove();
                scheduleSave();
              });
              focusCell(getCellAt(prevRow, Math.min(colIdx, getColCount() - 1)), true);
              return;
            }
          }
        }
      });

      cell.addEventListener('paste', (e) => {
        const plain = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
        if (!plain) return;
        e.preventDefault();
        e.stopPropagation();

        const normalized = cleanText(plain).replace(/\n$/, '');
        const hasMatrix = normalized.includes('\t') || normalized.includes('\n');
        if (!hasMatrix) {
          const sel = window.getSelection();
          if (sel && sel.rangeCount > 0) {
            const range = sel.getRangeAt(0);
            range.deleteContents();
            const textNode = document.createTextNode(normalized);
            range.insertNode(textNode);
            range.setStartAfter(textNode);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
          } else {
            writeCellText(cell, readTableCellText(cell) + normalized);
          }
          scheduleSave();
          return;
        }

        const { rowIdx, colIdx } = getCellPosition(cell);
        if (rowIdx < 0 || colIdx < 0) return;
        const pastedMatrix = normalized.split('\n').map((line) => line.split('\t'));
        let maxPastedCols = 0;
        for (const r of pastedMatrix) {
          if (r.length > maxPastedCols) maxPastedCols = r.length;
        }

        commitDiscreteEdit(() => {
          while (getColCount() < colIdx + maxPastedCols) {
            insertColumnAt(getColCount());
          }
          while (getRows().length < rowIdx + pastedMatrix.length) {
            insertRowAt(getRows().length);
          }
          for (let r = 0; r < pastedMatrix.length; r++) {
            for (let c = 0; c < pastedMatrix[r].length; c++) {
              const targetCell = getCellAt(rowIdx + r, colIdx + c);
              if (targetCell) writeCellText(targetCell, pastedMatrix[r][c]);
            }
          }
          scheduleSave();
        });
        const endCell = getCellAt(rowIdx + pastedMatrix.length - 1, colIdx + pastedMatrix[pastedMatrix.length - 1].length - 1);
        focusCell(endCell || cell, true);
      });

      cell.addEventListener('contextmenu', (e) => {
        const sel = window.getSelection();
        const hasCellSelection = !!(sel && sel.rangeCount > 0 && !sel.isCollapsed && cell.contains(sel.anchorNode) && cell.contains(sel.focusNode));
        if (hasCellSelection) return;

        e.preventDefault();
        e.stopPropagation();
        const { rowIdx, colIdx } = getCellPosition(cell);
        if (rowIdx < 0 || colIdx < 0) return;

        const items: TableMenuItem[] = [
          {
            label: t('notepad.tableInsertRowAbove'),
            onClick: () => {
              commitDiscreteEdit(() => {
                insertRowAt(rowIdx);
                scheduleSave();
              });
              focusCell(getCellAt(rowIdx, colIdx), false);
            }
          },
          {
            label: t('notepad.tableInsertRowBelow'),
            onClick: () => {
              commitDiscreteEdit(() => {
                insertRowAt(rowIdx + 1);
                scheduleSave();
              });
              focusCell(getCellAt(rowIdx + 1, colIdx), false);
            }
          },
          {
            label: t('notepad.tableInsertColLeft'),
            onClick: () => {
              commitDiscreteEdit(() => {
                insertColumnAt(colIdx);
                scheduleSave();
              });
              focusCell(getCellAt(rowIdx, colIdx), false);
            }
          },
          {
            label: t('notepad.tableInsertColRight'),
            onClick: () => {
              commitDiscreteEdit(() => {
                insertColumnAt(colIdx + 1);
                scheduleSave();
              });
              focusCell(getCellAt(rowIdx, colIdx + 1), false);
            }
          }
        ];

        if (getRows().length > 1) {
          items.push({
            label: t('notepad.tableDeleteRow'),
            danger: true,
            onClick: () => deleteRowAt(rowIdx)
          });
        }
        if (getColCount() > 1) {
          items.push({
            label: t('notepad.tableDeleteCol'),
            danger: true,
            onClick: () => deleteColumnAt(colIdx)
          });
        }
        items.push({
          label: t('notepad.tableDelete'),
          danger: true,
          onClick: () => deleteEntireTable()
        });

        showEditorMenuItems(e.clientX, e.clientY, items);
      });

      td.appendChild(cell);
      return td;
    }

    for (const row of rowsData) {
      insertRowAt(tbody.children.length, row);
    }

    addColBtn.addEventListener('mousedown', (e) => e.preventDefault());
    addColBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const newColIdx = getColCount();
      commitDiscreteEdit(() => {
        insertColumnAt(newColIdx);
        scheduleSave();
      });
      focusCell(getCellAt(0, newColIdx), false);
    });

    addRowBtn.addEventListener('mousedown', (e) => e.preventDefault());
    addRowBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const newRowIdx = getRows().length;
      commitDiscreteEdit(() => {
        insertRowAt(newRowIdx);
        scheduleSave();
      });
      focusCell(getCellAt(newRowIdx, 0), false);
    });

    return block;
  }

  return {
    createTableBlock,
    focusTableCell
  };
}
