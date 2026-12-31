import { extractBlockText } from './utils.js';
import type { NotepadBlockElement } from '../types/notepad.js';

interface IndentLineInfo {
  isText: boolean;
  tabs: number;
  hasText: boolean;
  guides: number[];
}

export function updateIndentGuidesIn(editor: HTMLElement): void {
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

export function findMatchingCloseBlock(heading: NotepadBlockElement): NotepadBlockElement | null {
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

export function updateCollapsibleSectionsIn(editor: HTMLElement): void {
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

export function nextVisibleSibling(el: Element | null): NotepadBlockElement | null {
  let cur = el?.nextElementSibling as NotepadBlockElement | null;
  while (cur && cur.classList.contains('np-folded-hidden')) {
    cur = cur.nextElementSibling as NotepadBlockElement | null;
  }
  return cur;
}

export function prevVisibleSibling(el: Element | null): NotepadBlockElement | null {
  let cur = el?.previousElementSibling as NotepadBlockElement | null;
  while (cur && cur.classList.contains('np-folded-hidden')) {
    cur = cur.previousElementSibling as NotepadBlockElement | null;
  }
  return cur;
}
