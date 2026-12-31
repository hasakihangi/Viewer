import { state, hooks, isNotepadWindow, samePath, baseName, saveNow, scheduleSave } from '../state.js';
import type { NotepadLinkPair } from '../types/notepad.js';
import { normPath } from './utils.js';

let linkedPairResolver: ((notePath: string | null | undefined) => NotepadLinkPair | null) | null = null;

export function setLinkedPairResolver(fn: ((notePath: string | null | undefined) => NotepadLinkPair | null) | null): void {
  linkedPairResolver = fn;
}

export function resolveCanonicalTabPath(targetPath: string | null | undefined): string {
  const raw = String(targetPath || '');
  if (!raw || isListTabPath(raw) || isAlbumTabPath(raw)) return raw;
  const pair = linkedPairResolver?.(raw);
  return pair?.left || raw;
}

export interface ListTabInfo {
  kind: 'audio' | 'video' | 'image';
  folderPath: string;
}

export interface NoteTabActionData {
  type?: string;
  path?: string;
  transferId?: string;
  index?: number;
  activate?: boolean;
  paths?: string[];
}

export interface NoteTabActionContext {
  saveNotepadNow?: () => Promise<void>;
  openNote?: (path: string) => Promise<void>;
  openAlbumTab?: (path: string) => Promise<void>;
  revealInTree?: (path: string) => Promise<void>;
  updateMainViewVisibility?: () => void;
  markActiveNoteInTree?: () => void;
  clearActiveNote?: () => Promise<void>;
}

export function isAlbumTabPath(targetPath: string | null | undefined): boolean {
  return /\.photo-album$/i.test(String(targetPath || '').trim().replace(/[\\/]+$/, ''));
}

export function makeListTabPath(kind: string, folderPath: string): string {
  const k = kind === 'video' || kind === 'image' ? kind : 'audio';
  return `list:${k}|${folderPath}`;
}

export function parseListTabPath(targetPath: string | null | undefined): ListTabInfo | null {
  const m = String(targetPath || '').match(/^list:(audio|video|image)\|([\s\S]+)$/);
  if (!m) return null;
  return { kind: m[1] as 'audio' | 'video' | 'image', folderPath: m[2] };
}

export function isListTabPath(targetPath: string | null | undefined): boolean {
  return !!parseListTabPath(targetPath);
}

function singleNoteTitle(targetPath: string): string {
  return baseName(targetPath)
    .replace(/\.photo-album$/i, '')
    .replace(/\.txt$/i, '')
    .replace(/\.note$/i, '');
}

function noteTabTitle(targetPath: string): string {
  const listInfo = parseListTabPath(targetPath);
  if (listInfo) {
    const hit = state.mediaPlaylists.find((item) => item.kind === listInfo.kind && samePath(item.folderPath, listInfo.folderPath));
    return hit?.name || baseName(listInfo.folderPath);
  }
  if (!isAlbumTabPath(targetPath)) {
    const pair = linkedPairResolver?.(targetPath);
    if (pair?.left && pair?.right) {
      return `${singleNoteTitle(pair.left)} | ${singleNoteTitle(pair.right)}`;
    }
  }
  return singleNoteTitle(targetPath);
}

export function syncNoteTabs(): void {
  const rootNorm = normPath(state.notepadRootDirectory);
  if (!Array.isArray(state.notepadOpenTabs)) state.notepadOpenTabs = [];
  const filtered: string[] = [];
  const seen = new Set<string>();
  for (const p of state.notepadOpenTabs) {
    const listInfo = parseListTabPath(p);
    if (listInfo) {
      const exists = state.mediaPlaylists.some((item) => item.kind === listInfo.kind && samePath(item.folderPath, listInfo.folderPath));
      if (!exists) continue;
      const key = `list:${listInfo.kind}|${normPath(listInfo.folderPath)}`;
      if (seen.has(key)) continue;
      seen.add(key);
      filtered.push(p);
      continue;
    }
    const canonical = resolveCanonicalTabPath(p);
    const n = normPath(canonical);
    if (!n || seen.has(n)) continue;
    if (rootNorm && n !== rootNorm && !n.startsWith(rootNorm + '/')) continue;
    seen.add(n);
    filtered.push(canonical);
  }
  state.notepadOpenTabs = filtered;
  const tabs = filtered.map((p) => {
    const listInfo = parseListTabPath(p);
    if (listInfo) {
      return {
        path: p,
        title: noteTabTitle(p),
        kind: `list-${listInfo.kind}`
      };
    }
    const isAlbum = isAlbumTabPath(p);
    const pair = !isAlbum ? linkedPairResolver?.(p) : null;
    return {
      path: p,
      title: noteTabTitle(p),
      kind: isAlbum ? 'album' : (pair ? 'linked-note' : 'note')
    };
  });
  let activePath = '';
  if (state.view === 'notepad') {
    activePath = resolveCanonicalTabPath(state.notepadLastNotePath || '');
  } else if (state.view === 'pictures' && state.activeTagIds.length === 0 && state.albumPath) {
    activePath = state.albumPath;
  } else if (state.view === 'pictures' && state.activeTagIds.length === 0 && state.imageListPath) {
    activePath = makeListTabPath('image', state.imageListPath);
  } else if (state.view === 'songs' && state.openFolder) {
    activePath = makeListTabPath('audio', state.openFolder);
  } else if (state.view === 'videos' && state.videoOpenFolder) {
    activePath = makeListTabPath('video', state.videoOpenFolder);
  }
  if (!isNotepadWindow && !samePath(state.lastActiveTab, activePath)) {
    state.lastActiveTab = activePath;
    scheduleSave();
  }
  try {
    window.chrome?.webview?.postMessage(JSON.stringify({
      type: 'noteTabsChanged',
      tabs,
      activePath,
      rootDir: state.notepadRootDirectory || ''
    }));
  } catch {
    // Ignore when WebView host messaging is unavailable.
  }
}

export function ensureNoteTab(targetPath: string): boolean {
  if (!targetPath) return false;
  if (!Array.isArray(state.notepadOpenTabs)) state.notepadOpenTabs = [];
  const canonical = resolveCanonicalTabPath(targetPath);
  const pair = !isListTabPath(canonical) && !isAlbumTabPath(canonical) ? linkedPairResolver?.(canonical) : null;
  if (pair) {
    const existingIdx = state.notepadOpenTabs.findIndex((p) => samePath(p, pair.left) || samePath(p, pair.right));
    if (existingIdx >= 0) {
      const changed = !samePath(state.notepadOpenTabs[existingIdx], canonical)
        || state.notepadOpenTabs.filter((p) => samePath(p, pair.left) || samePath(p, pair.right)).length > 1;
      state.notepadOpenTabs[existingIdx] = canonical;
      state.notepadOpenTabs = state.notepadOpenTabs.filter(
        (p, idx) => idx === existingIdx || (!samePath(p, pair.left) && !samePath(p, pair.right))
      );
      return changed;
    }
  }
  if (state.notepadOpenTabs.some((p) => samePath(p, canonical))) return false;
  state.notepadOpenTabs.push(canonical);
  return true;
}

export function rewriteNoteTabsOnRename(oldPath: string, newPath: string, isFolder: boolean): boolean {
  if (!Array.isArray(state.notepadOpenTabs) || state.notepadOpenTabs.length === 0) return false;
  const oldNorm = normPath(oldPath);
  if (!oldNorm || !newPath) return false;
  let changed = false;
  const next: string[] = [];
  const seen = new Set<string>();
  for (const p of state.notepadOpenTabs) {
    let mapped = p;
    if (samePath(p, oldPath)) {
      mapped = newPath;
      changed = true;
    } else if (isFolder && normPath(p).startsWith(oldNorm + '/')) {
      mapped = newPath + p.slice(oldPath.length);
      changed = true;
    }
    const key = normPath(mapped);
    if (key && !seen.has(key)) {
      seen.add(key);
      next.push(mapped);
    }
  }
  if (changed) state.notepadOpenTabs = next;
  return changed;
}

export function pruneNoteTabsOnDelete(targetPath: string, isFolder: boolean): boolean {
  if (!Array.isArray(state.notepadOpenTabs) || state.notepadOpenTabs.length === 0) return false;
  const targetNorm = normPath(targetPath);
  if (!targetNorm) return false;
  const next = state.notepadOpenTabs.filter((p) => {
    if (samePath(p, targetPath)) return false;
    if (!isFolder) return true;
    const n = normPath(p);
    return n !== targetNorm && !n.startsWith(targetNorm + '/');
  });
  if (next.length === state.notepadOpenTabs.length) return false;
  state.notepadOpenTabs = next;
  return true;
}

async function openTabByPath(targetPath: string, ctx: NoteTabActionContext): Promise<void> {
  if (!targetPath) return;
  const listInfo = parseListTabPath(targetPath);
  if (listInfo) {
    await hooks.openListTab?.(listInfo.kind, listInfo.folderPath);
    return;
  }
  if (isAlbumTabPath(targetPath)) {
    if (ctx.openAlbumTab) await ctx.openAlbumTab(targetPath);
  } else {
    hooks.showView('notepad');
    if (ctx.openNote) await ctx.openNote(targetPath);
  }
}

function isTabActive(targetPath: string): boolean {
  const listInfo = parseListTabPath(targetPath);
  if (listInfo) {
    if (listInfo.kind === 'audio') return state.view === 'songs' && samePath(state.openFolder, listInfo.folderPath);
    if (listInfo.kind === 'video') return state.view === 'videos' && samePath(state.videoOpenFolder, listInfo.folderPath);
    if (listInfo.kind === 'image') return state.view === 'pictures' && state.activeTagIds.length === 0 && samePath(state.imageListPath, listInfo.folderPath);
    return false;
  }
  if (state.view === 'notepad' && samePath(state.notepadLastNotePath, targetPath)) return true;
  if (state.view === 'pictures' && state.activeTagIds.length === 0 && samePath(state.albumPath, targetPath)) return true;
  return false;
}

async function removeTabAt(idx: number, targetPath: string, ctx: NoteTabActionContext): Promise<void> {
  const { saveNotepadNow, updateMainViewVisibility, markActiveNoteInTree, clearActiveNote } = ctx;
  const listInfo = parseListTabPath(targetPath);
  const closingActiveNote = !listInfo && state.view === 'notepad' && samePath(state.notepadLastNotePath, targetPath);
  const closingActiveAlbum = !listInfo && state.view === 'pictures' && state.activeTagIds.length === 0 && samePath(state.albumPath, targetPath);
  const closingActiveList = !!listInfo && isTabActive(targetPath);
  if (closingActiveNote && saveNotepadNow) await saveNotepadNow();
  state.notepadOpenTabs.splice(idx, 1);

  if (closingActiveNote || closingActiveAlbum || closingActiveList || samePath(state.notepadLastNotePath, targetPath)) {
    const nextTab = state.notepadOpenTabs[idx] || state.notepadOpenTabs[idx - 1] || '';
    if (nextTab) {
      if (closingActiveNote || closingActiveAlbum || closingActiveList) {
        if (closingActiveAlbum) state.albumPath = '';
        await openTabByPath(nextTab, ctx);
        if (listInfo?.kind === 'image') {
          hooks.clearImageListState?.(listInfo.folderPath);
          await saveNow();
        }
      } else {
        state.notepadLastNotePath = (isAlbumTabPath(nextTab) || isListTabPath(nextTab)) ? '' : nextTab;
        if (listInfo?.kind === 'image') hooks.clearImageListState?.(listInfo.folderPath);
        await saveNow();
        updateMainViewVisibility?.();
        markActiveNoteInTree?.();
        syncNoteTabs();
      }
    } else {
      if (closingActiveList && listInfo) {
        if (listInfo.kind === 'audio') hooks.resetSongsBrowse?.();
        else if (listInfo.kind === 'video') hooks.resetVideosBrowse?.();
        else if (listInfo.kind === 'image') {
          await hooks.exitImageList?.();
          hooks.clearImageListState?.(listInfo.folderPath);
        }
        await saveNow();
        syncNoteTabs();
        return;
      }
      state.notepadLastNotePath = '';
      state.albumPath = '';
      if (listInfo?.kind === 'image') hooks.clearImageListState?.(listInfo.folderPath);
      await saveNow();
      if (clearActiveNote) await clearActiveNote();
      if (closingActiveAlbum) hooks.showView('notepad');
      updateMainViewVisibility?.();
      markActiveNoteInTree?.();
      syncNoteTabs();
    }
    return;
  }

  if (listInfo?.kind === 'image') hooks.clearImageListState?.(listInfo.folderPath);
  await saveNow();
  syncNoteTabs();
}

async function removeTabsBatch(targetPaths: string[], ctx: NoteTabActionContext): Promise<void> {
  const { saveNotepadNow, updateMainViewVisibility, markActiveNoteInTree, clearActiveNote } = ctx;
  const toRemove = targetPaths.filter(Boolean);
  if (toRemove.length === 0) return;

  const isMarked = (p: string): boolean => toRemove.some((t) => samePath(p, t));
  const firstRemovedIdx = state.notepadOpenTabs.findIndex((p) => isMarked(p));
  if (firstRemovedIdx < 0) return;

  const removedTabs = state.notepadOpenTabs.filter((p) => isMarked(p));
  const closingActiveNote = state.view === 'notepad' && !!state.notepadLastNotePath && isMarked(state.notepadLastNotePath);
  const closingActiveAlbum = state.view === 'pictures' && state.activeTagIds.length === 0 && !!state.albumPath && isMarked(state.albumPath);
  const activeListRemoved = removedTabs.find((p) => isListTabPath(p) && isTabActive(p));
  const closingActiveList = !!activeListRemoved;
  const activeListInfo = activeListRemoved ? parseListTabPath(activeListRemoved) : null;
  const removedLastNote = !!state.notepadLastNotePath && isMarked(state.notepadLastNotePath);

  if (closingActiveNote && saveNotepadNow) await saveNotepadNow();

  const removedImageLists = removedTabs
    .map((p) => parseListTabPath(p))
    .filter((info): info is ListTabInfo => !!info && info.kind === 'image')
    .map((info) => info.folderPath);

  state.notepadOpenTabs = state.notepadOpenTabs.filter((p) => !isMarked(p));

  if (closingActiveNote || closingActiveAlbum || closingActiveList || removedLastNote) {
    const nextTab = state.notepadOpenTabs[firstRemovedIdx]
      || state.notepadOpenTabs[Math.max(0, firstRemovedIdx - 1)]
      || state.notepadOpenTabs[state.notepadOpenTabs.length - 1]
      || '';
    if (nextTab) {
      if (closingActiveNote || closingActiveAlbum || closingActiveList) {
        if (closingActiveAlbum) state.albumPath = '';
        await openTabByPath(nextTab, ctx);
        for (const folderPath of removedImageLists) hooks.clearImageListState?.(folderPath);
        if (removedImageLists.length > 0) await saveNow();
      } else {
        state.notepadLastNotePath = (isAlbumTabPath(nextTab) || isListTabPath(nextTab)) ? '' : nextTab;
        for (const folderPath of removedImageLists) hooks.clearImageListState?.(folderPath);
        await saveNow();
        updateMainViewVisibility?.();
        markActiveNoteInTree?.();
        syncNoteTabs();
      }
    } else {
      if (closingActiveList && activeListInfo) {
        if (activeListInfo.kind === 'audio') hooks.resetSongsBrowse?.();
        else if (activeListInfo.kind === 'video') hooks.resetVideosBrowse?.();
        else if (activeListInfo.kind === 'image') {
          await hooks.exitImageList?.();
        }
        for (const folderPath of removedImageLists) hooks.clearImageListState?.(folderPath);
        await saveNow();
        syncNoteTabs();
        return;
      }
      state.notepadLastNotePath = '';
      state.albumPath = '';
      for (const folderPath of removedImageLists) hooks.clearImageListState?.(folderPath);
      await saveNow();
      if (clearActiveNote) await clearActiveNote();
      if (closingActiveAlbum) hooks.showView('notepad');
      updateMainViewVisibility?.();
      markActiveNoteInTree?.();
      syncNoteTabs();
    }
    return;
  }

  for (const folderPath of removedImageLists) hooks.clearImageListState?.(folderPath);
  await saveNow();
  syncNoteTabs();
}

export async function handleNoteTabAction(data: NoteTabActionData | null | undefined, ctx: NoteTabActionContext = {}): Promise<void> {
  const { saveNotepadNow, updateMainViewVisibility, markActiveNoteInTree, clearActiveNote } = ctx;
  if (!data || !data.type) return;

  if (data.type === 'noteTabReveal') {
    const targetPath = data.path;
    if (targetPath && ctx.revealInTree) {
      await ctx.revealInTree(targetPath);
    }
    return;
  }

  if (data.type === 'noteTabSelect') {
    const targetPath = data.path;
    if (!targetPath) return;
    if (isListTabPath(targetPath)) {
      await openTabByPath(targetPath, ctx);
      return;
    }
    if (!state.notepadRootDirectory) return;
    if (isAlbumTabPath(targetPath)) {
      await openTabByPath(targetPath, ctx);
    } else {
      await hooks.openNoteByPath(targetPath);
    }
    return;
  }

  if (data.type === 'noteTabClose') {
    const targetPath = data.path;
    if (!targetPath) return;
    const idx = state.notepadOpenTabs.findIndex((p) => samePath(p, targetPath));
    if (idx < 0) return;
    await removeTabAt(idx, targetPath, ctx);
    return;
  }

  if (data.type === 'noteTabCloseBatch') {
    const paths = Array.isArray(data.paths) ? data.paths.filter(Boolean) : [];
    if (paths.length === 0) return;
    await removeTabsBatch(paths, ctx);
    return;
  }

  if (data.type === 'noteTabDetach') {
    const paths = Array.isArray(data.paths) && data.paths.length > 0
      ? data.paths.filter(Boolean)
      : (data.path ? [data.path] : []);
    const transferId = data.transferId || '';
    if (paths.length > 1) {
      await removeTabsBatch(paths, ctx);
    } else if (paths.length === 1) {
      const idx = state.notepadOpenTabs.findIndex((p) => samePath(p, paths[0]));
      if (idx >= 0) {
        await removeTabAt(idx, paths[0], ctx);
      }
    }
    try {
      window.chrome?.webview?.postMessage(JSON.stringify({
        type: 'noteTabDetached',
        transferId,
        path: paths[0] || '',
        paths,
        remainingCount: state.notepadOpenTabs.length
      }));
    } catch {
      // ignore
    }
    return;
  }

  if (data.type === 'noteTabAttach') {
    const paths = Array.isArray(data.paths) && data.paths.length > 0
      ? data.paths.filter(Boolean)
      : (data.path ? [data.path] : []);
    if (paths.length === 0) return;
    if (!Array.isArray(state.notepadOpenTabs)) state.notepadOpenTabs = [];
    const uniquePaths: string[] = [];
    for (const p of paths) {
      if (!uniquePaths.some((u) => samePath(u, p))) uniquePaths.push(p);
    }
    for (const p of uniquePaths) {
      const existingIdx = state.notepadOpenTabs.findIndex((x) => samePath(x, p));
      if (existingIdx >= 0) state.notepadOpenTabs.splice(existingIdx, 1);
    }
    const rawIdx = typeof data.index === 'number' && Number.isFinite(data.index) ? data.index : state.notepadOpenTabs.length;
    const insertIdx = Math.max(0, Math.min(state.notepadOpenTabs.length, rawIdx));
    state.notepadOpenTabs.splice(insertIdx, 0, ...uniquePaths);
    if (data.activate !== false) {
      await openTabByPath(uniquePaths[0], ctx);
    } else {
      await saveNow();
      syncNoteTabs();
    }
    return;
  }

  if (data.type === 'noteTabReorder') {
    if (!Array.isArray(data.paths)) return;
    const byNorm = new Map(state.notepadOpenTabs.map((p) => [normPath(p), p]));
    const next: string[] = [];
    const seen = new Set<string>();
    for (const p of data.paths) {
      const key = normPath(p);
      if (!key || seen.has(key)) continue;
      const hit = byNorm.get(key);
      if (hit) {
        seen.add(key);
        next.push(hit);
      }
    }
    for (const p of state.notepadOpenTabs) {
      const key = normPath(p);
      if (key && !seen.has(key)) {
        seen.add(key);
        next.push(p);
      }
    }
    state.notepadOpenTabs = next;
    await saveNow();
    syncNoteTabs();
    return;
  }

  if (data.type === 'noteTabCloseOthers') {
    const keepInputs = Array.isArray(data.paths) && data.paths.length > 0
      ? data.paths.filter(Boolean)
      : (data.path ? [data.path] : []);
    if (keepInputs.length === 0) return;
    const keptTabs = state.notepadOpenTabs.filter((p) => keepInputs.some((k) => samePath(p, k)));
    if (keptTabs.length === 0) return;
    const firstKept = keptTabs[0];
    const viewingNote = state.view === 'notepad';
    const viewingAlbum = state.view === 'pictures' && state.activeTagIds.length === 0 && !!state.albumPath;
    const viewingList = (state.view === 'songs' && !!state.openFolder)
      || (state.view === 'videos' && !!state.videoOpenFolder)
      || (state.view === 'pictures' && state.activeTagIds.length === 0 && !!state.imageListPath);
    const currentActive = viewingNote
      ? state.notepadLastNotePath
      : (viewingAlbum
          ? state.albumPath
          : (state.view === 'songs' && state.openFolder
              ? makeListTabPath('audio', state.openFolder)
              : (state.view === 'videos' && state.videoOpenFolder
                  ? makeListTabPath('video', state.videoOpenFolder)
                  : (state.view === 'pictures' && state.activeTagIds.length === 0 && state.imageListPath
                      ? makeListTabPath('image', state.imageListPath)
                      : ''))));
    const needSwitch = (viewingNote || viewingAlbum || viewingList) && !keptTabs.some((k) => samePath(currentActive, k));
    const removedImageLists = state.notepadOpenTabs
      .filter((p) => !keptTabs.some((k) => samePath(p, k)))
      .map((p) => parseListTabPath(p))
      .filter((info): info is ListTabInfo => !!info && info.kind === 'image')
      .map((info) => info.folderPath);
    if (viewingNote && needSwitch && saveNotepadNow) await saveNotepadNow();
    state.notepadOpenTabs = keptTabs;
    if (needSwitch) {
      await openTabByPath(firstKept, ctx);
      for (const folderPath of removedImageLists) hooks.clearImageListState?.(folderPath);
      if (removedImageLists.length > 0) await saveNow();
    } else {
      if (!isAlbumTabPath(firstKept) && !isListTabPath(firstKept) && !keptTabs.some((k) => samePath(state.notepadLastNotePath, k))) {
        state.notepadLastNotePath = firstKept;
      }
      for (const folderPath of removedImageLists) hooks.clearImageListState?.(folderPath);
      await saveNow();
      updateMainViewVisibility?.();
      markActiveNoteInTree?.();
      syncNoteTabs();
    }
    return;
  }

  if (data.type === 'noteTabCloseAll') {
    const viewingAlbum = state.view === 'pictures' && state.activeTagIds.length === 0 && !!state.albumPath;
    const viewingImageList = state.view === 'pictures' && state.activeTagIds.length === 0 && !!state.imageListPath;
    const removedImageLists = state.notepadOpenTabs
      .map((p) => parseListTabPath(p))
      .filter((info): info is ListTabInfo => !!info && info.kind === 'image')
      .map((info) => info.folderPath);
    if (state.view === 'notepad' && saveNotepadNow) await saveNotepadNow();
    state.notepadOpenTabs = [];
    state.notepadLastNotePath = '';
    state.albumPath = '';
    if (clearActiveNote) await clearActiveNote();
    if (viewingImageList) await hooks.exitImageList?.();
    else if (viewingAlbum) hooks.showView('notepad');
    for (const folderPath of removedImageLists) hooks.clearImageListState?.(folderPath);
    await saveNow();
    updateMainViewVisibility?.();
    markActiveNoteInTree?.();
    syncNoteTabs();
  }
}
