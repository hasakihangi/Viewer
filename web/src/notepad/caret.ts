import { cleanText, extractBlockText } from './utils.js';
import type { NotepadBlockElement } from '../types/notepad.js';

export function placeCaret(el: Element | null, atEnd = true): void {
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

export function placeCaretAtOffset(el: HTMLElement | null, charOffset: number): void {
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

export function placeCaretAtRawOffset(el: HTMLElement | null, rawOffset: number): void {
  if (!el) return;
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  let remaining = Math.max(0, rawOffset);
  let placed = false;

  const walk = (node: Node): void => {
    if (placed) return;
    if (node.nodeType === Node.TEXT_NODE) {
      const len = node.nodeValue ? node.nodeValue.length : 0;
      if (remaining <= len) {
        range.setStart(node, remaining);
        range.collapse(true);
        placed = true;
        return;
      }
      remaining -= len;
      return;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const childEl = node as HTMLElement;
      if (childEl.classList.contains('np-math-inline')) {
        const rawLen = ('$' + (childEl.dataset.tex || '') + '$').length;
        const parent = childEl.parentNode;
        if (remaining <= 0 && parent) {
          range.setStart(parent, Array.from(parent.childNodes).indexOf(childEl));
          range.collapse(true);
          placed = true;
          return;
        }
        if (remaining <= rawLen && parent) {
          range.setStart(parent, Array.from(parent.childNodes).indexOf(childEl) + 1);
          range.collapse(true);
          placed = true;
          return;
        }
        remaining -= rawLen;
        return;
      }
      if (childEl.classList.contains('np-bold')) {
        const parent = childEl.parentNode;
        if (remaining <= 0 && parent) {
          range.setStart(parent, Array.from(parent.childNodes).indexOf(childEl));
          range.collapse(true);
          placed = true;
          return;
        }
        remaining = Math.max(0, remaining - 2);
        for (const child of childEl.childNodes) {
          walk(child);
          if (placed) return;
        }
        if (remaining <= 2 && parent) {
          range.setStart(parent, Array.from(parent.childNodes).indexOf(childEl) + 1);
          range.collapse(true);
          placed = true;
          return;
        }
        remaining -= 2;
        return;
      }
      for (const child of childEl.childNodes) {
        walk(child);
        if (placed) return;
      }
    }
  };

  walk(el);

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

export function getCaretOffsetIn(block: HTMLElement): number {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !block.contains(sel.anchorNode)) return 0;
  const range = sel.getRangeAt(0);
  const probe = document.createRange();
  probe.selectNodeContents(block);
  probe.setEnd(range.startContainer, range.startOffset);
  return cleanText(probe.toString()).length;
}

export function currentBlockIn(editor: HTMLElement): NotepadBlockElement | null {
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

export function getCaretRawOffsetIn(block: HTMLElement): number {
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

export function isAtomicBlock(el: Element | null | undefined): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const type = el.dataset.type;
  return type === 'image' || type === 'close' || type === 'divider' || type === 'math' || type === 'code' || type === 'table';
}

export function isSelectableAtomic(el: Element | null | undefined): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const type = el.dataset.type;
  return type === 'image' || type === 'close' || type === 'divider';
}

export function isEmptyTextBlock(el: Element | null | undefined): boolean {
  return !!(el instanceof HTMLElement && el.dataset.type === 'text' && extractBlockText(el) === '');
}

export function isCaretAtStartOf(block: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!block.contains(range.startContainer)) return false;
  const probe = document.createRange();
  probe.selectNodeContents(block);
  probe.setEnd(range.startContainer, range.startOffset);
  return probe.toString().length === 0;
}

export function isCaretAtEndOf(block: HTMLElement): boolean {
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) return false;
  const range = sel.getRangeAt(0);
  if (!block.contains(range.endContainer)) return false;
  const probe = document.createRange();
  probe.selectNodeContents(block);
  probe.setStart(range.endContainer, range.endOffset);
  return probe.toString().length === 0;
}

export function isCaretOnEdgeVisualLine(block: HTMLElement, edge: 'first' | 'last'): boolean {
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
