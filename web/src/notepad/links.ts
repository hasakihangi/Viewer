import { bridge, state, samePath } from '../state.js';
import type { NotepadLinkPair, NotepadLinksResponse } from '../types/notepad.js';
import { normPath } from './utils.js';

const noteLinksMap = new Map<string, NotepadLinkPair>();

export function clearNoteLinks(): void {
  noteLinksMap.clear();
}

export function getLinkedPair(notePath: string | null | undefined): NotepadLinkPair | null {
  const key = normPath(notePath);
  if (!key) return null;
  return noteLinksMap.get(key) || null;
}

export function getLinkedPeer(notePath: string | null | undefined): string {
  const pair = getLinkedPair(notePath);
  if (!pair || !notePath) return '';
  return samePath(pair.left, notePath) ? pair.right : pair.left;
}

export async function refreshNoteLinks(): Promise<void> {
  noteLinksMap.clear();
  if (!state.notepadRootDirectory) return;
  try {
    const raw = await bridge.notepadGetLinks(state.notepadRootDirectory);
    const res = JSON.parse(raw || '{}') as NotepadLinksResponse;
    if (res.ok && Array.isArray(res.pairs)) {
      for (const pair of res.pairs) {
        if (!pair?.left || !pair?.right) continue;
        noteLinksMap.set(normPath(pair.left), pair);
        noteLinksMap.set(normPath(pair.right), pair);
      }
    }
  } catch {
    // Ignore link load failure.
  }
}
