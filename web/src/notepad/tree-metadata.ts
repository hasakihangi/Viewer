import { state, scheduleSave as scheduleSettingsSave } from '../state.js';
import { normPath } from './utils.js';

export const expandedFolders = new Set<string>();

export function normParent(p: string | null | undefined): string {
  const n = normPath(p);
  const idx = n.lastIndexOf('/');
  return idx > 0 ? n.slice(0, idx) : '';
}

export function parentDirOf(p: string | null | undefined): string {
  const trimmed = String(p || '').replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  return idx > 0 ? trimmed.slice(0, idx) : '';
}

export function syncExpandedFoldersToState(): void {
  state.notepadExpandedFolders = [...expandedFolders];
  scheduleSettingsSave();
}

export function hydrateExpandedFoldersFromState(): void {
  expandedFolders.clear();
  const rootNorm = normPath(state.notepadRootDirectory);
  if (!rootNorm || !Array.isArray(state.notepadExpandedFolders)) return;
  for (const p of state.notepadExpandedFolders) {
    const n = normPath(p);
    if (n && (n === rootNorm || n.startsWith(rootNorm + '/'))) {
      expandedFolders.add(n);
    }
  }
}

export function expandAncestorsOfPath(targetPath: string): boolean {
  if (!state.notepadRootDirectory || !targetPath) return false;
  const rootNorm = normPath(state.notepadRootDirectory);
  const targetNorm = normPath(targetPath);
  if (!targetNorm.startsWith(rootNorm + '/')) return false;
  const rel = targetPath.slice(state.notepadRootDirectory.replace(/[\\/]+$/, '').length).replace(/^[\\/]/, '');
  const parts = rel.split(/[\\/]/);
  let acc = state.notepadRootDirectory.replace(/[\\/]+$/, '');
  const sep = state.notepadRootDirectory.includes('\\') ? '\\' : '/';
  let changed = false;
  for (let i = 0; i < parts.length - 1; i++) {
    acc = acc + sep + parts[i];
    const key = normPath(acc);
    if (!expandedFolders.has(key)) {
      expandedFolders.add(key);
      changed = true;
    }
  }
  if (changed) syncExpandedFoldersToState();
  return true;
}

function getPinnedKey(folderPath?: string): string {
  return normPath(folderPath || state.notepadRootDirectory);
}

export function getPinnedList(folderPath?: string): string[] {
  const key = getPinnedKey(folderPath);
  if (!key || !state.notepadPinnedNotes || typeof state.notepadPinnedNotes !== 'object') return [];
  const list = state.notepadPinnedNotes[key];
  return Array.isArray(list) ? list : [];
}

export function setPinnedList(folderPath: string, list: string[]): void {
  const key = getPinnedKey(folderPath);
  if (!key) return;
  if (!state.notepadPinnedNotes || typeof state.notepadPinnedNotes !== 'object') {
    state.notepadPinnedNotes = {};
  }
  const clean = [...new Set(list.map(normPath).filter(Boolean))];
  if (clean.length > 0) {
    state.notepadPinnedNotes[key] = clean;
  } else {
    delete state.notepadPinnedNotes[key];
  }
}

export function isNotePinned(notePath: string, folderPath = ''): boolean {
  const n = normPath(notePath);
  if (!n) return false;
  const parentKey = folderPath ? normPath(folderPath) : normParent(notePath);
  return getPinnedList(parentKey).includes(n);
}

function rewritePathPrefix(p: string, oldNorm: string, newNorm: string): string {
  const n = normPath(p);
  if (n === oldNorm) return newNorm;
  if (n.startsWith(oldNorm + '/')) return newNorm + n.slice(oldNorm.length);
  return n;
}

export function rewriteTreeMetadataOnRename(oldPath: string, newPath: string, isFolder: boolean): boolean {
  const oldNorm = normPath(oldPath);
  const newNorm = normPath(newPath);
  if (!oldNorm || !newNorm || oldNorm === newNorm) return false;
  let changed = false;

  if (!isFolder) {
    const parentKey = normParent(oldPath);
    const list = getPinnedList(parentKey);
    const idx = list.indexOf(oldNorm);
    if (idx >= 0) {
      const updated = [...list];
      updated[idx] = newNorm;
      setPinnedList(parentKey, updated);
      changed = true;
    }
    return changed;
  }

  const nextExpanded = new Set<string>();
  for (const f of expandedFolders) {
    const mapped = rewritePathPrefix(f, oldNorm, newNorm);
    if (mapped !== f) changed = true;
    nextExpanded.add(mapped);
  }
  if (changed) {
    expandedFolders.clear();
    for (const f of nextExpanded) expandedFolders.add(f);
    state.notepadExpandedFolders = [...expandedFolders];
  }

  if (state.notepadPinnedNotes && typeof state.notepadPinnedNotes === 'object') {
    const nextPinned: Record<string, string[]> = {};
    let pinnedChanged = false;
    for (const [k, arr] of Object.entries(state.notepadPinnedNotes)) {
      const nextK = rewritePathPrefix(k, oldNorm, newNorm);
      if (nextK !== k) pinnedChanged = true;
      const nextArr = Array.isArray(arr)
        ? arr.map((item) => {
            const mapped = rewritePathPrefix(item, oldNorm, newNorm);
            if (mapped !== item) pinnedChanged = true;
            return mapped;
          })
        : [];
      if (nextArr.length > 0) nextPinned[nextK] = nextArr;
    }
    if (pinnedChanged) {
      state.notepadPinnedNotes = nextPinned;
      changed = true;
    }
  }

  if (state.quickNoteFolder) {
    const qnNorm = normPath(state.quickNoteFolder);
    if (qnNorm === oldNorm) {
      state.quickNoteFolder = newPath;
      changed = true;
    } else if (qnNorm.startsWith(oldNorm + '/')) {
      state.quickNoteFolder = newPath + state.quickNoteFolder.slice(oldPath.length);
      changed = true;
    }
  }
  return changed;
}

export function rewriteTreeMetadataOnMove(
  oldPath: string,
  newPath: string,
  isFolder: boolean,
  destFolder: string
): boolean {
  if (isFolder) {
    return rewriteTreeMetadataOnRename(oldPath, newPath, true);
  }
  const oldNorm = normPath(oldPath);
  const newNorm = normPath(newPath);
  const oldParent = normParent(oldPath);
  const newParent = normPath(destFolder);
  if (!oldNorm || !newNorm || !oldParent || !newParent) return false;

  const oldList = getPinnedList(oldParent);
  const idx = oldList.indexOf(oldNorm);
  if (idx < 0) return false;

  const updatedOld = oldList.filter((p) => p !== oldNorm);
  setPinnedList(oldParent, updatedOld);
  const destList = [...getPinnedList(newParent)];
  if (!destList.includes(newNorm)) destList.push(newNorm);
  setPinnedList(newParent, destList);
  return true;
}

export function pruneTreeMetadataOnDelete(targetPath: string, isFolder: boolean): boolean {
  const targetNorm = normPath(targetPath);
  if (!targetNorm) return false;
  let changed = false;

  if (!isFolder) {
    const parentKey = normParent(targetPath);
    const list = getPinnedList(parentKey);
    if (list.includes(targetNorm)) {
      setPinnedList(parentKey, list.filter((p) => p !== targetNorm));
      changed = true;
    }
    return changed;
  }

  for (const f of [...expandedFolders]) {
    if (f === targetNorm || f.startsWith(targetNorm + '/')) {
      expandedFolders.delete(f);
      changed = true;
    }
  }
  if (changed) state.notepadExpandedFolders = [...expandedFolders];

  if (state.notepadPinnedNotes && typeof state.notepadPinnedNotes === 'object') {
    for (const k of Object.keys(state.notepadPinnedNotes)) {
      if (k === targetNorm || k.startsWith(targetNorm + '/')) {
        delete state.notepadPinnedNotes[k];
        changed = true;
      }
    }
  }

  if (state.quickNoteFolder) {
    const qnNorm = normPath(state.quickNoteFolder);
    if (qnNorm === targetNorm || qnNorm.startsWith(targetNorm + '/')) {
      state.quickNoteFolder = '';
      changed = true;
    }
  }
  return changed;
}
