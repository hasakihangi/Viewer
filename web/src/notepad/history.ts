import type {
  CaretSnapshot,
  HistorySnapshot,
  NoteBlock,
  NotepadBlockElement
} from '../types/notepad.js';
import type { CodeInputElement } from './code-block.js';
import {
  cleanText,
  extractBlockText,
  extractTableColWidthsFromElement,
  extractTableRowsFromElement
} from './utils.js';

const HISTORY_GROUP_DELAY = 500;
const HISTORY_MAX_DEPTH = 150;

type InputEditKind = 'insert' | 'delete' | 'other';

interface HistoryGroup {
  kind: 'insert' | 'delete';
  time: number;
  blockIndex: number;
  offset: number;
}

export interface HistoryManagerDeps {
  editor: HTMLElement;
  isLoaded: () => boolean;
  getSelectedImage: () => NotepadBlockElement | null;
  getSelectedClose: () => NotepadBlockElement | null;
  getSelectedDivider: () => NotepadBlockElement | null;
  currentBlock: () => NotepadBlockElement | null;
  getCaretOffsetIn: (block: HTMLElement) => number;
  renderBlocks: (blocks: NoteBlock[]) => void;
  selectImageBlock: (el: NotepadBlockElement | null) => void;
  selectCloseBlock: (el: NotepadBlockElement | null) => void;
  selectDividerBlock: (el: NotepadBlockElement | null) => void;
  placeCaretAtOffset: (el: HTMLElement | null, charOffset: number) => void;
  focusBlock: (block: Element | null, fromBottom?: boolean) => void;
  scheduleSave: () => void;
}

export interface HistoryManager {
  serializeDomForHistory(): NoteBlock[];
  captureCaret(): CaretSnapshot;
  captureSnapshot(): HistorySnapshot;
  resetHistory(): void;
  pushUndoSnapshot(snap: HistorySnapshot | null): void;
  restoreSnapshot(snap: HistorySnapshot | null): void;
  performUndo(): boolean;
  performRedo(): boolean;
  commitDiscreteEdit<T>(fn: () => T): T;
  recordTypingEdit(inputType: string, wasRange?: boolean): void;
  setPendingInput(inputType: string, wasRange: boolean): void;
  consumePendingInput(fallbackInputType?: string): { inputType: string; wasRange: boolean };
  getPendingWasRange(): boolean;
  clearPendingInput(): void;
}

export function classifyInputType(inputType: string): InputEditKind {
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

export function createHistoryManager({
  editor,
  isLoaded,
  getSelectedImage,
  getSelectedClose,
  getSelectedDivider,
  currentBlock,
  getCaretOffsetIn,
  renderBlocks,
  selectImageBlock,
  selectCloseBlock,
  selectDividerBlock,
  placeCaretAtOffset,
  focusBlock,
  scheduleSave
}: HistoryManagerDeps): HistoryManager {
  let undoStack: HistorySnapshot[] = [];
  let redoStack: HistorySnapshot[] = [];
  let lastSnapshot: HistorySnapshot | null = null;
  let currentGroup: HistoryGroup | null = null;
  let isApplyingHistory = false;
  let pendingInputKind = '';
  let pendingWasRange = false;

  function serializeDomForHistory(): NoteBlock[] {
    const blocks: NoteBlock[] = [];
    for (const child of editor.children) {
      const el = child as NotepadBlockElement;
      const type = el.dataset.type;
      if (type === 'image') {
        const file = el.dataset.file || '';
        const path = el.dataset.path || '';
        const rects = Array.isArray(el._rects) ? el._rects.map((r) => ({ ...r })) : [];
        const crop = el._crop ? { ...el._crop } : null;
        if (file) blocks.push({ type: 'image', file, path, rects, crop });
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
    return blocks;
  }

  function captureCaret(): CaretSnapshot {
    const children = Array.from(editor.children);
    const selectedImage = getSelectedImage();
    if (selectedImage) {
      const idx = children.indexOf(selectedImage);
      if (idx >= 0) return { selectedImageIndex: idx, blockIndex: idx, offset: 0 };
    }
    const selectedClose = getSelectedClose();
    if (selectedClose) {
      const idx = children.indexOf(selectedClose);
      if (idx >= 0) return { selectedCloseIndex: idx, blockIndex: idx, offset: 0 };
    }
    const selectedDivider = getSelectedDivider();
    if (selectedDivider) {
      const idx = children.indexOf(selectedDivider);
      if (idx >= 0) return { selectedDividerIndex: idx, blockIndex: idx, offset: 0 };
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

  function captureSnapshot(): HistorySnapshot {
    const blocks = serializeDomForHistory();
    return {
      blocks,
      key: JSON.stringify(blocks),
      caret: captureCaret()
    };
  }

  function resetHistory(): void {
    undoStack = [];
    redoStack = [];
    currentGroup = null;
    pendingInputKind = '';
    pendingWasRange = false;
    lastSnapshot = captureSnapshot();
  }

  function pushUndoSnapshot(snap: HistorySnapshot | null): void {
    if (!snap) return;
    const top = undoStack[undoStack.length - 1];
    if (top && top.key === snap.key) return;
    undoStack.push(snap);
    if (undoStack.length > HISTORY_MAX_DEPTH) undoStack.shift();
    redoStack = [];
  }

  function restoreSnapshot(snap: HistorySnapshot | null): void {
    if (!snap) return;
    isApplyingHistory = true;
    try {
      renderBlocks(snap.blocks);
      const children = Array.from(editor.children) as NotepadBlockElement[];
      const c = snap.caret || {};
      if (typeof c.selectedImageIndex === 'number' && children[c.selectedImageIndex]?.dataset.type === 'image') {
        selectImageBlock(children[c.selectedImageIndex]);
      } else if (typeof c.selectedCloseIndex === 'number' && children[c.selectedCloseIndex]?.dataset.type === 'close') {
        selectCloseBlock(children[c.selectedCloseIndex]);
      } else if (typeof c.selectedDividerIndex === 'number' && children[c.selectedDividerIndex]?.dataset.type === 'divider') {
        selectDividerBlock(children[c.selectedDividerIndex]);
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

  function performUndo(): boolean {
    if (!isLoaded() || undoStack.length === 0) return false;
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

  function performRedo(): boolean {
    if (!isLoaded() || redoStack.length === 0) return false;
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

  function commitDiscreteEdit<T>(fn: () => T): T {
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

  function recordTypingEdit(inputType: string, wasRange = false): void {
    if (isApplyingHistory || !isLoaded()) return;
    const after = captureSnapshot();
    const before = lastSnapshot;
    if (!before || after.key === before.key) return;

    const kind = classifyInputType(inputType);
    const now = Date.now();
    const caret = after.caret;
    const blockIndex = caret.blockIndex ?? -1;
    const offset = caret.offset ?? 0;
    const isIme = inputType === 'insertFromComposition' || inputType === 'insertCompositionText';
    const startNewGroup = !currentGroup
      || kind === 'other'
      || (now - currentGroup.time > HISTORY_GROUP_DELAY)
      || kind !== currentGroup.kind
      || wasRange
      || blockIndex !== currentGroup.blockIndex
      || (!isIme && Math.abs(offset - currentGroup.offset) > 2);

    if (startNewGroup) {
      pushUndoSnapshot(before);
    }
    lastSnapshot = after;
    currentGroup = kind === 'other'
      ? null
      : { kind, time: now, blockIndex, offset };
  }

  function setPendingInput(inputType: string, wasRange: boolean): void {
    pendingInputKind = inputType;
    pendingWasRange = wasRange;
  }

  function consumePendingInput(fallbackInputType = ''): { inputType: string; wasRange: boolean } {
    const inputType = fallbackInputType || pendingInputKind;
    const wasRange = pendingWasRange;
    pendingInputKind = '';
    pendingWasRange = false;
    return { inputType, wasRange };
  }

  function getPendingWasRange(): boolean {
    return pendingWasRange;
  }

  function clearPendingInput(): void {
    pendingInputKind = '';
    pendingWasRange = false;
  }

  return {
    serializeDomForHistory,
    captureCaret,
    captureSnapshot,
    resetHistory,
    pushUndoSnapshot,
    restoreSnapshot,
    performUndo,
    performRedo,
    commitDiscreteEdit,
    recordTypingEdit,
    setPendingInput,
    consumePendingInput,
    getPendingWasRange,
    clearPendingInput
  };
}
