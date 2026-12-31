import { t } from '../i18n.js';
import { matchesKeybinding } from '../keybindings.js';
import {
  cleanText,
  normalizeTableColWidths,
  readTableCellText,
  splitInlineRich,
  type TableSyntax
} from './utils.js';

const MIN_COL_WIDTH = 48;
const DEFAULT_NEW_COL_WIDTH = 120;
const ROW_HANDLE_GUTTER_PX = 10;

export interface TableBlockOptions {
  tabLevel?: number;
  syntax?: TableSyntax;
  colWidths?: number[];
}

export interface TableMenuItem {
  id: string;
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

function writeCellText(cell: HTMLElement, text: string, renderRich = false): void {
  cell.innerHTML = '';
  const clean = cleanText(text);
  if (!clean) return;
  const lines = clean.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (i > 0) cell.appendChild(document.createElement('br'));
    const line = lines[i];
    if (!line) continue;
    if (renderRich && line.includes('**')) {
      const parts = splitInlineRich(line);
      for (const part of parts) {
        if (part.type === 'bold') {
          const strong = document.createElement('strong');
          strong.className = 'np-bold';
          strong.textContent = part.text;
          cell.appendChild(strong);
        } else if (part.type === 'math') {
          cell.appendChild(document.createTextNode('$' + part.tex + '$'));
        } else {
          cell.appendChild(document.createTextNode(part.value));
        }
      }
    } else {
      cell.appendChild(document.createTextNode(line));
    }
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
    block.dataset.syntax = options.syntax === 'md' ? 'md' : 'at';
    block.contentEditable = 'false';
    block.tabIndex = -1;
    setTableBlockTabLevel(block, options.tabLevel || 0);

    const surface = document.createElement('div');
    surface.className = 'np-table-surface';

    const wrap = document.createElement('div');
    wrap.className = 'np-table-wrap';

    const table = document.createElement('table');
    table.className = 'np-table';

    const colgroup = document.createElement('colgroup');
    const gutterCol = document.createElement('col');
    gutterCol.className = 'np-table-col-gutter';
    colgroup.appendChild(gutterCol);

    const thead = document.createElement('thead');
    const colHeadRow = document.createElement('tr');
    colHeadRow.className = 'np-table-col-head-row';
    const cornerTh = document.createElement('th');
    cornerTh.className = 'np-table-corner';
    cornerTh.setAttribute('aria-hidden', 'true');
    colHeadRow.appendChild(cornerTh);
    thead.appendChild(colHeadRow);

    const tbody = document.createElement('tbody');
    table.append(colgroup, thead, tbody);

    const resizeGuide = document.createElement('div');
    resizeGuide.className = 'np-table-resize-guide';
    resizeGuide.hidden = true;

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

    wrap.append(table, resizeGuide, addColBtn);
    surface.append(wrap, addRowBtn);
    block.appendChild(surface);

    let colWidths: number[] | null = null;
    let selectionMode: 'none' | 'row' | 'col' = 'none';
    const selectedIndices = new Set<number>();
    let selectionAnchor = -1;

    function getRows(): HTMLTableRowElement[] {
      return Array.from(tbody.querySelectorAll<HTMLTableRowElement>('tr.np-table-row'));
    }

    function getRowTds(tr: HTMLTableRowElement): HTMLTableCellElement[] {
      return Array.from(tr.querySelectorAll<HTMLTableCellElement>(':scope > td.np-table-td'));
    }

    function getColHandles(): HTMLTableCellElement[] {
      return Array.from(colHeadRow.querySelectorAll<HTMLTableCellElement>(':scope > th.np-table-col-handle'));
    }

    function getColCount(): number {
      const firstRow = tbody.querySelector<HTMLTableRowElement>('tr.np-table-row');
      if (firstRow) return getRowTds(firstRow).length;
      const handles = getColHandles().length;
      return handles > 0 ? handles : 2;
    }

    function getDataCols(): HTMLTableColElement[] {
      return Array.from(colgroup.querySelectorAll<HTMLTableColElement>(':scope > col:not(.np-table-col-gutter)'));
    }

    function syncColGroupCount(count: number): void {
      while (getDataCols().length < count) {
        colgroup.appendChild(document.createElement('col'));
      }
      while (getDataCols().length > count) {
        getDataCols()[getDataCols().length - 1]?.remove();
      }
    }

    function applyColWidths(next: number[] | null): void {
      const count = getColCount();
      syncColGroupCount(count);
      const cols = getDataCols();
      const normalized = normalizeTableColWidths(next);
      if (!normalized) {
        colWidths = null;
        table.classList.remove('has-col-widths');
        table.style.removeProperty('width');
        delete block.dataset.colWidths;
        for (const col of cols) col.style.removeProperty('width');
        return;
      }
      const sized: number[] = [];
      for (let i = 0; i < count; i++) {
        const w = normalized[i] ?? DEFAULT_NEW_COL_WIDTH;
        sized.push(Math.max(MIN_COL_WIDTH, Math.round(w)));
      }
      colWidths = sized;
      table.classList.add('has-col-widths');
      const total = ROW_HANDLE_GUTTER_PX + sized.reduce((acc, w) => acc + w, 0);
      table.style.width = `${total}px`;
      block.dataset.colWidths = sized.join(',');
      for (let i = 0; i < cols.length; i++) {
        cols[i].style.width = `${sized[i]}px`;
      }
    }

    function snapshotCurrentColWidths(): number[] {
      return getColHandles().map((th) => Math.max(MIN_COL_WIDTH, Math.round(th.getBoundingClientRect().width)));
    }

    function getCellPosition(cell: HTMLElement): { rowIdx: number; colIdx: number } {
      const td = cell.closest<HTMLTableCellElement>('td.np-table-td');
      const tr = cell.closest<HTMLTableRowElement>('tr.np-table-row');
      if (!td || !tr) return { rowIdx: -1, colIdx: -1 };
      const rows = getRows();
      const rowIdx = rows.indexOf(tr);
      const colIdx = getRowTds(tr).indexOf(td);
      return { rowIdx, colIdx };
    }

    function getCellAt(rowIdx: number, colIdx: number): HTMLElement | null {
      const rows = getRows();
      if (rowIdx < 0 || rowIdx >= rows.length) return null;
      const tds = getRowTds(rows[rowIdx]);
      const td = tds[colIdx];
      return td ? td.querySelector<HTMLElement>('.np-table-cell') : null;
    }

    function clearHeaderSelection(): void {
      if (selectionMode === 'none' && selectedIndices.size === 0) return;
      selectionMode = 'none';
      selectedIndices.clear();
      selectionAnchor = -1;
      syncHeaderSelectionUi();
    }

    function syncHeaderSelectionUi(): void {
      const rows = getRows();
      const colHandles = getColHandles();
      const hasSel = selectionMode !== 'none' && selectedIndices.size > 0;
      block.classList.toggle('has-header-selection', hasSel);

      for (let r = 0; r < rows.length; r++) {
        const tr = rows[r];
        const rowSelected = selectionMode === 'row' && selectedIndices.has(r);
        tr.classList.toggle('is-row-selected', rowSelected);
        const tds = getRowTds(tr);
        for (let c = 0; c < tds.length; c++) {
          const colSelected = selectionMode === 'col' && selectedIndices.has(c);
          tds[c].classList.toggle('is-col-selected', colSelected);
        }
      }
      for (let c = 0; c < colHandles.length; c++) {
        colHandles[c].classList.toggle('is-col-selected', selectionMode === 'col' && selectedIndices.has(c));
      }
    }

    function selectHeaderIndex(mode: 'row' | 'col', idx: number, opts: { ctrl?: boolean; shift?: boolean } = {}): void {
      const count = mode === 'row' ? getRows().length : getColCount();
      if (idx < 0 || idx >= count) return;

      clearImageSelection();
      clearCloseSelection();
      const sel = window.getSelection();
      if (sel) sel.removeAllRanges();
      block.focus({ preventScroll: true });

      if (opts.shift && selectionMode === mode && selectionAnchor >= 0 && selectionAnchor < count) {
        if (!opts.ctrl) selectedIndices.clear();
        const start = Math.min(selectionAnchor, idx);
        const end = Math.max(selectionAnchor, idx);
        for (let i = start; i <= end; i++) selectedIndices.add(i);
      } else if (opts.ctrl) {
        if (selectionMode !== mode) {
          selectionMode = mode;
          selectedIndices.clear();
        }
        if (selectedIndices.has(idx)) {
          selectedIndices.delete(idx);
          if (selectedIndices.size === 0) selectionMode = 'none';
        } else {
          selectedIndices.add(idx);
          selectionAnchor = idx;
        }
      } else {
        selectionMode = mode;
        selectedIndices.clear();
        selectedIndices.add(idx);
        selectionAnchor = idx;
      }
      syncHeaderSelectionUi();
    }

    function clearDropIndicators(): void {
      for (const el of table.querySelectorAll('.is-drop-before, .is-drop-after, .is-drop-left, .is-drop-right, .is-dragging-item')) {
        el.classList.remove('is-drop-before', 'is-drop-after', 'is-drop-left', 'is-drop-right', 'is-dragging-item');
      }
    }

    function reorderRows(sourceIndices: number[], insertBeforeIdx: number): void {
      const rows = getRows();
      const sortedSrc = [...new Set(sourceIndices)].filter((i) => i >= 0 && i < rows.length).sort((a, b) => a - b);
      if (sortedSrc.length === 0) return;

      const movingRows = sortedSrc.map((i) => rows[i]);
      const movingSet = new Set(movingRows);
      const remaining = rows.filter((r) => !movingSet.has(r));

      let targetPos = 0;
      for (let i = 0; i < Math.min(insertBeforeIdx, rows.length); i++) {
        if (!movingSet.has(rows[i])) targetPos++;
      }

      const nextOrder = [
        ...remaining.slice(0, targetPos),
        ...movingRows,
        ...remaining.slice(targetPos)
      ];

      const unchanged = nextOrder.every((r, i) => r === rows[i]);
      if (unchanged) return;

      commitDiscreteEdit(() => {
        for (const tr of nextOrder) tbody.appendChild(tr);
        scheduleSave();
      });

      selectionMode = 'row';
      selectedIndices.clear();
      for (let i = 0; i < movingRows.length; i++) {
        selectedIndices.add(targetPos + i);
      }
      selectionAnchor = targetPos;
      syncHeaderSelectionUi();
    }

    function reorderColumns(sourceIndices: number[], insertBeforeIdx: number): void {
      const colCount = getColCount();
      const sortedSrc = [...new Set(sourceIndices)].filter((i) => i >= 0 && i < colCount).sort((a, b) => a - b);
      if (sortedSrc.length === 0) return;

      const srcSet = new Set(sortedSrc);
      const order: number[] = [];
      for (let c = 0; c < colCount; c++) {
        if (!srcSet.has(c)) order.push(c);
      }

      let targetPos = 0;
      for (let c = 0; c < Math.min(insertBeforeIdx, colCount); c++) {
        if (!srcSet.has(c)) targetPos++;
      }

      const nextOrder = [
        ...order.slice(0, targetPos),
        ...sortedSrc,
        ...order.slice(targetPos)
      ];

      const unchanged = nextOrder.every((c, i) => c === i);
      if (unchanged) return;

      commitDiscreteEdit(() => {
        const handles = getColHandles();
        for (const c of nextOrder) {
          if (handles[c]) colHeadRow.appendChild(handles[c]);
        }
        for (const tr of getRows()) {
          const tds = getRowTds(tr);
          for (const c of nextOrder) {
            if (tds[c]) tr.appendChild(tds[c]);
          }
        }
        if (colWidths) {
          const reordered = nextOrder.map((c) => colWidths![c] ?? DEFAULT_NEW_COL_WIDTH);
          applyColWidths(reordered);
        }
        scheduleSave();
      });

      selectionMode = 'col';
      selectedIndices.clear();
      for (let i = 0; i < sortedSrc.length; i++) {
        selectedIndices.add(targetPos + i);
      }
      selectionAnchor = targetPos;
      syncHeaderSelectionUi();
    }

    function deleteSelectedRows(indices: number[]): void {
      const rows = getRows();
      const sorted = [...new Set(indices)].filter((i) => i >= 0 && i < rows.length).sort((a, b) => b - a);
      if (sorted.length === 0) return;
      if (sorted.length >= rows.length) {
        deleteEntireTable();
        return;
      }
      commitDiscreteEdit(() => {
        for (const idx of sorted) {
          rows[idx]?.remove();
        }
        scheduleSave();
      });
      clearHeaderSelection();
      const nextRowIdx = Math.min(sorted[sorted.length - 1], getRows().length - 1);
      focusCell(getCellAt(Math.max(0, nextRowIdx), 0), true);
    }

    function deleteSelectedColumns(indices: number[]): void {
      const colCount = getColCount();
      const sorted = [...new Set(indices)].filter((i) => i >= 0 && i < colCount).sort((a, b) => b - a);
      if (sorted.length === 0) return;
      if (sorted.length >= colCount) {
        deleteEntireTable();
        return;
      }
      commitDiscreteEdit(() => {
        const handles = getColHandles();
        for (const colIdx of sorted) {
          handles[colIdx]?.remove();
        }
        for (const tr of getRows()) {
          const tds = getRowTds(tr);
          for (const colIdx of sorted) {
            tds[colIdx]?.remove();
          }
        }
        if (colWidths) {
          const next = [...colWidths];
          for (const colIdx of sorted) {
            if (colIdx >= 0 && colIdx < next.length) next.splice(colIdx, 1);
          }
          applyColWidths(next.length > 0 ? next : null);
        } else {
          syncColGroupCount(getColCount());
        }
        scheduleSave();
      });
      clearHeaderSelection();
      const nextCol = Math.min(sorted[sorted.length - 1], getColCount() - 1);
      focusCell(getCellAt(0, Math.max(0, nextCol)), true);
    }

    function createColHandle(): HTMLTableCellElement {
      const th = document.createElement('th');
      th.className = 'np-table-col-handle';
      th.setAttribute('aria-label', 'Select column');
      const grip = document.createElement('span');
      grip.className = 'np-table-handle-bar';
      const resizer = document.createElement('span');
      resizer.className = 'np-table-col-resizer';
      resizer.setAttribute('aria-hidden', 'true');
      th.append(grip, resizer);

      const updateGuidePosition = (colIdx: number): void => {
        const handle = getColHandles()[colIdx];
        if (!handle) return;
        const wrapRect = wrap.getBoundingClientRect();
        const thRect = handle.getBoundingClientRect();
        resizeGuide.style.left = `${Math.round(thRect.right - wrapRect.left)}px`;
      };

      resizer.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();

        const colIdx = getColHandles().indexOf(th);
        if (colIdx < 0) return;

        const beforeWidths = colWidths ? [...colWidths] : null;
        const startWidths = colWidths ? [...colWidths] : snapshotCurrentColWidths();
        if (colIdx >= startWidths.length) return;

        const isLast = colIdx === startWidths.length - 1;
        const startX = e.clientX;
        const startTotal = ROW_HANDLE_GUTTER_PX + startWidths.reduce((acc, w) => acc + w, 0);
        const addColSpace = addColBtn.offsetWidth + 4;
        const availTableWidth = Math.max(startTotal, Math.floor(block.clientWidth - addColSpace));

        applyColWidths(startWidths);
        let latestWidths = [...startWidths];
        let changed = false;

        block.classList.add('is-resizing-cols');
        resizeGuide.hidden = false;
        updateGuidePosition(colIdx);
        const prevCursor = document.body.style.cursor;
        document.body.style.cursor = 'col-resize';

        const onMove = (ev: PointerEvent): void => {
          const dx = ev.clientX - startX;
          const next = [...startWidths];
          if (!isLast) {
            const minDelta = -(startWidths[colIdx] - MIN_COL_WIDTH);
            const maxDelta = startWidths[colIdx + 1] - MIN_COL_WIDTH;
            const delta = Math.max(minDelta, Math.min(maxDelta, dx));
            next[colIdx] = Math.round(startWidths[colIdx] + delta);
            next[colIdx + 1] = Math.round(startWidths[colIdx + 1] - delta);
          } else {
            const otherSum = startWidths.reduce((acc, w, idx) => (idx === colIdx ? acc : acc + w), 0);
            const maxLast = Math.max(startWidths[colIdx], availTableWidth - ROW_HANDLE_GUTTER_PX - otherSum);
            next[colIdx] = Math.round(Math.max(MIN_COL_WIDTH, Math.min(maxLast, startWidths[colIdx] + dx)));
          }
          if (next.some((w, i) => w !== latestWidths[i])) {
            changed = true;
            latestWidths = next;
            applyColWidths(next);
          }
          updateGuidePosition(colIdx);
        };

        const onUp = (): void => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          block.classList.remove('is-resizing-cols');
          resizeGuide.hidden = true;
          document.body.style.cursor = prevCursor;

          if (changed) {
            applyColWidths(beforeWidths);
            commitDiscreteEdit(() => {
              applyColWidths(latestWidths);
              scheduleSave();
            });
          } else if (!beforeWidths) {
            applyColWidths(null);
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });

      resizer.addEventListener('dblclick', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!colWidths) return;
        commitDiscreteEdit(() => {
          applyColWidths(null);
          scheduleSave();
        });
      });

      th.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();

        const startIdx = getColHandles().indexOf(th);
        if (startIdx < 0) return;

        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          selectHeaderIndex('col', startIdx, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
          return;
        }

        const startX = e.clientX;
        const startY = e.clientY;
        let dragging = false;
        let dragIndices: number[] = [];
        let dropInsertIdx = -1;

        const onMove = (ev: PointerEvent): void => {
          if (!dragging) {
            if (Math.abs(ev.clientX - startX) < 4 && Math.abs(ev.clientY - startY) < 4) return;
            dragging = true;
            if (selectionMode === 'col' && selectedIndices.has(startIdx)) {
              dragIndices = [...selectedIndices].sort((a, b) => a - b);
            } else {
              selectHeaderIndex('col', startIdx);
              dragIndices = [startIdx];
            }
          }

          clearDropIndicators();
          const handles = getColHandles();
          for (const i of dragIndices) handles[i]?.classList.add('is-dragging-item');

          let bestIdx = handles.length;
          for (let c = 0; c < handles.length; c++) {
            const rect = handles[c].getBoundingClientRect();
            const mid = rect.left + rect.width / 2;
            if (ev.clientX < mid) {
              bestIdx = c;
              break;
            }
          }
          dropInsertIdx = bestIdx;
          if (bestIdx < handles.length) {
            handles[bestIdx].classList.add('is-drop-left');
            for (const tr of getRows()) getRowTds(tr)[bestIdx]?.classList.add('is-drop-left');
          } else if (handles.length > 0) {
            handles[handles.length - 1].classList.add('is-drop-right');
            for (const tr of getRows()) getRowTds(tr)[handles.length - 1]?.classList.add('is-drop-right');
          }
        };

        const onUp = (): void => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          clearDropIndicators();
          if (dragging) {
            if (dropInsertIdx >= 0) reorderColumns(dragIndices, dropInsertIdx);
          } else {
            selectHeaderIndex('col', startIdx);
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });

      th.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const colIdx = getColHandles().indexOf(th);
        if (colIdx < 0) return;

        const useMulti = selectionMode === 'col' && selectedIndices.size > 1 && selectedIndices.has(colIdx);
        if (!useMulti) selectHeaderIndex('col', colIdx);
        const targets = useMulti ? [...selectedIndices].sort((a, b) => a - b) : [colIdx];

        const items: TableMenuItem[] = [];
        if (targets.length === 1) {
          items.push(
            {
              id: 'insertColLeft',
              label: t('notepad.tableInsertColLeft'),
              onClick: () => {
                commitDiscreteEdit(() => {
                  insertColumnAt(colIdx);
                  scheduleSave();
                });
                clearHeaderSelection();
                focusCell(getCellAt(0, colIdx), false);
              }
            },
            {
              id: 'insertColRight',
              label: t('notepad.tableInsertColRight'),
              onClick: () => {
                commitDiscreteEdit(() => {
                  insertColumnAt(colIdx + 1);
                  scheduleSave();
                });
                clearHeaderSelection();
                focusCell(getCellAt(0, colIdx + 1), false);
              }
            }
          );
        }
        items.push({
          id: 'deleteCol',
          label: targets.length > 1 ? t('notepad.tableDeleteCols', { n: targets.length }) : t('notepad.tableDeleteCol'),
          danger: true,
          onClick: () => deleteSelectedColumns(targets)
        });
        items.push({
          id: 'deleteTable',
          label: t('notepad.tableDelete'),
          danger: true,
          onClick: () => deleteEntireTable()
        });
        showEditorMenuItems(e.clientX, e.clientY, items);
      });

      return th;
    }

    function createRowHandle(): HTMLTableCellElement {
      const th = document.createElement('th');
      th.className = 'np-table-row-handle';
      th.setAttribute('aria-label', 'Select row');
      const grip = document.createElement('span');
      grip.className = 'np-table-handle-bar';
      th.appendChild(grip);

      th.addEventListener('pointerdown', (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();

        const tr = th.closest<HTMLTableRowElement>('tr.np-table-row');
        const startIdx = tr ? getRows().indexOf(tr) : -1;
        if (startIdx < 0) return;

        if (e.ctrlKey || e.metaKey || e.shiftKey) {
          selectHeaderIndex('row', startIdx, { ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey });
          return;
        }

        const startX = e.clientX;
        const startY = e.clientY;
        let dragging = false;
        let dragIndices: number[] = [];
        let dropInsertIdx = -1;

        const onMove = (ev: PointerEvent): void => {
          if (!dragging) {
            if (Math.abs(ev.clientX - startX) < 4 && Math.abs(ev.clientY - startY) < 4) return;
            dragging = true;
            if (selectionMode === 'row' && selectedIndices.has(startIdx)) {
              dragIndices = [...selectedIndices].sort((a, b) => a - b);
            } else {
              selectHeaderIndex('row', startIdx);
              dragIndices = [startIdx];
            }
          }

          clearDropIndicators();
          const rows = getRows();
          for (const i of dragIndices) rows[i]?.classList.add('is-dragging-item');

          let bestIdx = rows.length;
          for (let r = 0; r < rows.length; r++) {
            const rect = rows[r].getBoundingClientRect();
            const mid = rect.top + rect.height / 2;
            if (ev.clientY < mid) {
              bestIdx = r;
              break;
            }
          }
          dropInsertIdx = bestIdx;
          if (bestIdx < rows.length) {
            rows[bestIdx].classList.add('is-drop-before');
          } else if (rows.length > 0) {
            rows[rows.length - 1].classList.add('is-drop-after');
          }
        };

        const onUp = (): void => {
          window.removeEventListener('pointermove', onMove);
          window.removeEventListener('pointerup', onUp);
          window.removeEventListener('pointercancel', onUp);
          clearDropIndicators();
          if (dragging) {
            if (dropInsertIdx >= 0) reorderRows(dragIndices, dropInsertIdx);
          } else {
            selectHeaderIndex('row', startIdx);
          }
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
      });

      th.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const tr = th.closest<HTMLTableRowElement>('tr.np-table-row');
        const rowIdx = tr ? getRows().indexOf(tr) : -1;
        if (rowIdx < 0) return;

        const useMulti = selectionMode === 'row' && selectedIndices.size > 1 && selectedIndices.has(rowIdx);
        if (!useMulti) selectHeaderIndex('row', rowIdx);
        const targets = useMulti ? [...selectedIndices].sort((a, b) => a - b) : [rowIdx];

        const items: TableMenuItem[] = [];
        if (targets.length === 1) {
          items.push(
            {
              id: 'insertRowAbove',
              label: t('notepad.tableInsertRowAbove'),
              onClick: () => {
                commitDiscreteEdit(() => {
                  insertRowAt(rowIdx);
                  scheduleSave();
                });
                clearHeaderSelection();
                focusCell(getCellAt(rowIdx, 0), false);
              }
            },
            {
              id: 'insertRowBelow',
              label: t('notepad.tableInsertRowBelow'),
              onClick: () => {
                commitDiscreteEdit(() => {
                  insertRowAt(rowIdx + 1);
                  scheduleSave();
                });
                clearHeaderSelection();
                focusCell(getCellAt(rowIdx + 1, 0), false);
              }
            }
          );
        }
        items.push({
          id: 'deleteRow',
          label: targets.length > 1 ? t('notepad.tableDeleteRows', { n: targets.length }) : t('notepad.tableDeleteRow'),
          danger: true,
          onClick: () => deleteSelectedRows(targets)
        });
        items.push({
          id: 'deleteTable',
          label: t('notepad.tableDelete'),
          danger: true,
          onClick: () => deleteEntireTable()
        });
        showEditorMenuItems(e.clientX, e.clientY, items);
      });

      return th;
    }

    function syncColHandlesCount(count: number): void {
      while (getColHandles().length < count) {
        colHeadRow.appendChild(createColHandle());
      }
      while (getColHandles().length > count) {
        getColHandles()[getColHandles().length - 1]?.remove();
      }
      syncColGroupCount(count);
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
      clearHeaderSelection();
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
      clearHeaderSelection();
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
      clearHeaderSelection();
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
      syncColHandlesCount(colCount);
      const tr = document.createElement('tr');
      tr.className = 'np-table-row';
      tr.appendChild(createRowHandle());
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
      const handles = getColHandles();
      const newHandle = createColHandle();
      if (colIdx >= handles.length) {
        colHeadRow.appendChild(newHandle);
      } else {
        colHeadRow.insertBefore(newHandle, handles[Math.max(0, colIdx)]);
      }
      const rows = getRows();
      for (const tr of rows) {
        const td = createTd('');
        const tds = getRowTds(tr);
        if (colIdx >= tds.length) {
          tr.appendChild(td);
        } else {
          tr.insertBefore(td, tds[Math.max(0, colIdx)]);
        }
      }
      if (colWidths) {
        const next = [...colWidths];
        next.splice(Math.max(0, Math.min(colIdx, next.length)), 0, DEFAULT_NEW_COL_WIDTH);
        applyColWidths(next);
      } else {
        syncColGroupCount(getColCount());
      }
    }

    function deleteRowAt(rowIdx: number): void {
      deleteSelectedRows([rowIdx]);
    }

    function deleteColumnAt(colIdx: number): void {
      deleteSelectedColumns([colIdx]);
    }

    function insertCellLineBreak(cell: HTMLElement): void {
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (!cell.contains(range.startContainer)) return;
      range.deleteContents();
      const br = document.createElement('br');
      range.insertNode(br);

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
      writeCellText(cell, text, true);

      cell.addEventListener('focus', () => {
        clearImageSelection();
        clearCloseSelection();
        clearHeaderSelection();
        block.classList.add('is-focused');
        if (cell.querySelector('.np-bold')) {
          const raw = readTableCellText(cell);
          writeCellText(cell, raw, false);
        }
      });

      cell.addEventListener('blur', () => {
        const raw = readTableCellText(cell);
        if (raw.includes('**')) {
          writeCellText(cell, raw, true);
        }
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
            writeCellText(cell, readTableCellText(cell) + normalized, false);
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
              if (targetCell) writeCellText(targetCell, pastedMatrix[r][c], targetCell !== document.activeElement);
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
            id: 'insertRowAbove',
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
            id: 'insertRowBelow',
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
            id: 'insertColLeft',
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
            id: 'insertColRight',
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
            id: 'deleteRow',
            label: t('notepad.tableDeleteRow'),
            danger: true,
            onClick: () => deleteRowAt(rowIdx)
          });
        }
        if (getColCount() > 1) {
          items.push({
            id: 'deleteCol',
            label: t('notepad.tableDeleteCol'),
            danger: true,
            onClick: () => deleteColumnAt(colIdx)
          });
        }
        items.push({
          id: 'deleteTable',
          label: t('notepad.tableDelete'),
          danger: true,
          onClick: () => deleteEntireTable()
        });

        showEditorMenuItems(e.clientX, e.clientY, items);
      });

      td.appendChild(cell);
      return td;
    }

    block.addEventListener('keydown', (e) => {
      if (selectionMode === 'none' || selectedIndices.size === 0) return;
      if (e.target instanceof Element && e.target.closest('.np-table-cell')) return;

      if (matchesKeybinding(e, 'notepadSave')) {
        e.preventDefault();
        e.stopPropagation();
        void saveNowAsync({ flushAll: true });
        return;
      }

      if (e.key === 'Backspace' || e.key === 'Delete') {
        e.preventDefault();
        e.stopPropagation();
        const indices = [...selectedIndices];
        if (selectionMode === 'row') deleteSelectedRows(indices);
        else if (selectionMode === 'col') deleteSelectedColumns(indices);
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        clearHeaderSelection();
      }
    });

    block.addEventListener('focusout', () => {
      window.setTimeout(() => {
        if (!block.contains(document.activeElement)) {
          block.classList.remove('is-focused');
          clearHeaderSelection();
        }
      }, 0);
    });

    for (const row of rowsData) {
      insertRowAt(tbody.children.length, row);
    }
    if (options.colWidths && options.colWidths.length > 0) {
      applyColWidths(options.colWidths);
    }

    addColBtn.addEventListener('mousedown', (e) => e.preventDefault());
    addColBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearHeaderSelection();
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
      clearHeaderSelection();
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
