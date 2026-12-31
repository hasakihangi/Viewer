import { bridge, ui } from '../state.js';
import { normPath } from './utils.js';

const noteScrollPositions = new Map<string, number>();
let noteScrollLoaded = false;
let noteScrollSaveTimer = 0;
let isRestoringLeftScroll = false;
let isRestoringRightScroll = false;

export async function ensureNoteScrollPositionsLoaded(): Promise<void> {
  if (noteScrollLoaded) return;
  noteScrollLoaded = true;
  try {
    const raw = await bridge.notepadLoadScrollState();
    const parsed = JSON.parse(raw || '{}') as Record<string, unknown>;
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) {
          noteScrollPositions.set(k, v);
        }
      }
    }
  } catch {
    // Ignore corrupt or missing scroll state.
  }
}

export function flushNoteScrollPositions(): void {
  if (noteScrollSaveTimer) {
    window.clearTimeout(noteScrollSaveTimer);
    noteScrollSaveTimer = 0;
  }
  const obj: Record<string, number> = {};
  const entries = [...noteScrollPositions.entries()];
  const start = Math.max(0, entries.length - 500);
  for (let i = start; i < entries.length; i++) {
    obj[entries[i][0]] = Math.round(entries[i][1]);
  }
  void bridge.notepadSaveScrollState(JSON.stringify(obj)).catch(() => {});
}

function scheduleNoteScrollPersist(): void {
  if (noteScrollSaveTimer) window.clearTimeout(noteScrollSaveTimer);
  noteScrollSaveTimer = window.setTimeout(() => {
    noteScrollSaveTimer = 0;
    flushNoteScrollPositions();
  }, 500);
}

export function recordNoteScrollPosition(notePath: string, scrollTop: number): void {
  const key = normPath(notePath);
  if (!key || !Number.isFinite(scrollTop)) return;
  const clamped = Math.max(0, Math.round(scrollTop));
  noteScrollPositions.delete(key);
  noteScrollPositions.set(key, clamped);
  scheduleNoteScrollPersist();
}

export function captureNoteScrollPositions(leftPath: string, rightPath: string): void {
  if (leftPath && ui.notepadScroll && !isRestoringLeftScroll) {
    recordNoteScrollPosition(leftPath, ui.notepadScroll.scrollTop);
  }
  if (rightPath && ui.notepadScrollRight && !isRestoringRightScroll) {
    recordNoteScrollPosition(rightPath, ui.notepadScrollRight.scrollTop);
  }
}

export function restoreNoteScrollPosition(scroller: HTMLElement | null, notePath: string, isRight: boolean): void {
  if (!scroller) return;
  const key = normPath(notePath);
  const saved = key ? (noteScrollPositions.get(key) ?? 0) : 0;
  const setFlag = (v: boolean) => {
    if (isRight) isRestoringRightScroll = v;
    else isRestoringLeftScroll = v;
  };
  let cancelled = false;
  const cancel = () => {
    cancelled = true;
    setFlag(false);
    scroller.removeEventListener('wheel', cancel);
    scroller.removeEventListener('pointerdown', cancel);
  };
  scroller.addEventListener('wheel', cancel, { passive: true, once: true });
  scroller.addEventListener('pointerdown', cancel, { passive: true, once: true });

  const apply = () => {
    if (cancelled) return;
    setFlag(true);
    scroller.scrollTop = saved;
    requestAnimationFrame(() => {
      if (!cancelled) scroller.scrollTop = saved;
      setFlag(false);
    });
  };

  apply();
  if (saved > 0) {
    for (const img of scroller.querySelectorAll<HTMLImageElement>('img')) {
      if (!img.complete) {
        img.addEventListener('load', () => {
          if (!cancelled) apply();
        }, { once: true });
      }
    }
  }
}

export function bindNoteScrollListeners(getActivePaths: () => { left: string; right: string }): void {
  ui.notepadScroll?.addEventListener('scroll', () => {
    const { left } = getActivePaths();
    if (left && !isRestoringLeftScroll && ui.notepadScroll) {
      recordNoteScrollPosition(left, ui.notepadScroll.scrollTop);
    }
  }, { passive: true });

  ui.notepadScrollRight?.addEventListener('scroll', () => {
    const { right } = getActivePaths();
    if (right && !isRestoringRightScroll && ui.notepadScrollRight) {
      recordNoteScrollPosition(right, ui.notepadScrollRight.scrollTop);
    }
  }, { passive: true });

  window.addEventListener('pagehide', () => {
    const { left, right } = getActivePaths();
    captureNoteScrollPositions(left, right);
    flushNoteScrollPositions();
  });
}
