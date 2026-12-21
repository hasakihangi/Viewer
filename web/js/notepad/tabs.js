import { state, hooks, samePath, baseName, saveNow } from '../state.js';
import { normPath } from './utils.js';

export function isAlbumTabPath(targetPath) {
  return /\.photo-album$/i.test(String(targetPath || '').trim().replace(/[\\/]+$/, ''));
}

export function makeListTabPath(kind, folderPath) {
  const k = kind === 'video' || kind === 'image' ? kind : 'audio';
  return `list:${k}|${folderPath}`;
}

export function parseListTabPath(targetPath) {
  const m = String(targetPath || '').match(/^list:(audio|video|image)\|([\s\S]+)$/);
  if (!m) return null;
  return { kind: m[1], folderPath: m[2] };
}

export function isListTabPath(targetPath) {
  return !!parseListTabPath(targetPath);
}

function noteTabTitle(targetPath) {
  const listInfo = parseListTabPath(targetPath);
  if (listInfo) {
    const hit = state.mediaPlaylists.find((item) => item.kind === listInfo.kind && samePath(item.folderPath, listInfo.folderPath));
    return hit?.name || baseName(listInfo.folderPath);
  }
  return baseName(targetPath)
    .replace(/\.photo-album$/i, '')
    .replace(/\.txt$/i, '')
    .replace(/\.note$/i, '');
}

export function syncNoteTabs() {
  const rootNorm = normPath(state.notepadRootDirectory);
  if (!Array.isArray(state.notepadOpenTabs)) state.notepadOpenTabs = [];
  const filtered = [];
  const seen = new Set();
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
    const n = normPath(p);
    if (!n || seen.has(n)) continue;
    if (rootNorm && n !== rootNorm && !n.startsWith(rootNorm + '/')) continue;
    seen.add(n);
    filtered.push(p);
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
    return {
      path: p,
      title: noteTabTitle(p),
      kind: isAlbumTabPath(p) ? 'album' : 'note'
    };
  });
  let activePath = '';
  if (state.view === 'notepad') {
    activePath = state.notepadLastNotePath || '';
  } else if (state.view === 'pictures' && state.activeTagIds.length === 0 && state.albumPath) {
    activePath = state.albumPath;
  } else if (state.view === 'pictures' && state.activeTagIds.length === 0 && state.imageListPath) {
    activePath = makeListTabPath('image', state.imageListPath);
  } else if (state.view === 'songs' && state.openFolder) {
    activePath = makeListTabPath('audio', state.openFolder);
  } else if (state.view === 'videos' && state.videoOpenFolder) {
    activePath = makeListTabPath('video', state.videoOpenFolder);
  }
  try {
    chrome.webview.postMessage(JSON.stringify({
      type: 'noteTabsChanged',
      tabs,
      activePath,
      rootDir: state.notepadRootDirectory || ''
    }));
  } catch {
    // Ignore when WebView host messaging is unavailable.
  }
}

export function ensureNoteTab(targetPath) {
  if (!targetPath) return false;
  if (!Array.isArray(state.notepadOpenTabs)) state.notepadOpenTabs = [];
  if (state.notepadOpenTabs.some((p) => samePath(p, targetPath))) return false;
  state.notepadOpenTabs.push(targetPath);
  return true;
}

export function rewriteNoteTabsOnRename(oldPath, newPath, isFolder) {
  if (!Array.isArray(state.notepadOpenTabs) || state.notepadOpenTabs.length === 0) return false;
  const oldNorm = normPath(oldPath);
  if (!oldNorm || !newPath) return false;
  let changed = false;
  const next = [];
  const seen = new Set();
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

export function pruneNoteTabsOnDelete(targetPath, isFolder) {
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

async function openTabByPath(targetPath, ctx) {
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

function isTabActive(targetPath) {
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

async function removeTabAt(idx, targetPath, ctx) {
  const { saveNotepadNow, updateMainViewVisibility, markActiveNoteInTree, clearActiveNote } = ctx;
  const listInfo = parseListTabPath(targetPath);
  const closingActiveNote = !listInfo && state.view === 'notepad' && samePath(state.notepadLastNotePath, targetPath);
  const closingActiveAlbum = !listInfo && state.view === 'pictures' && state.activeTagIds.length === 0 && samePath(state.albumPath, targetPath);
  const closingActiveList = !!listInfo && isTabActive(targetPath);
  if (closingActiveNote) await saveNotepadNow();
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
        updateMainViewVisibility();
        markActiveNoteInTree();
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
      updateMainViewVisibility();
      markActiveNoteInTree();
      syncNoteTabs();
    }
    return;
  }

  if (listInfo?.kind === 'image') hooks.clearImageListState?.(listInfo.folderPath);
  await saveNow();
  syncNoteTabs();
}

export async function handleNoteTabAction(data, ctx = {}) {
  const { saveNotepadNow, updateMainViewVisibility, markActiveNoteInTree, clearActiveNote } = ctx;
  if (!data || !data.type) return;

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

  if (data.type === 'noteTabDetach') {
    const targetPath = data.path;
    const transferId = data.transferId || '';
    if (targetPath) {
      const idx = state.notepadOpenTabs.findIndex((p) => samePath(p, targetPath));
      if (idx >= 0) {
        await removeTabAt(idx, targetPath, ctx);
      }
    }
    try {
      chrome.webview.postMessage(JSON.stringify({
        type: 'noteTabDetached',
        transferId,
        path: targetPath || '',
        remainingCount: state.notepadOpenTabs.length
      }));
    } catch {
      // ignore
    }
    return;
  }

  if (data.type === 'noteTabAttach') {
    const targetPath = data.path;
    if (!targetPath) return;
    if (!Array.isArray(state.notepadOpenTabs)) state.notepadOpenTabs = [];
    const existingIdx = state.notepadOpenTabs.findIndex((p) => samePath(p, targetPath));
    if (existingIdx >= 0) {
      state.notepadOpenTabs.splice(existingIdx, 1);
    }
    const rawIdx = typeof data.index === 'number' && Number.isFinite(data.index) ? data.index : state.notepadOpenTabs.length;
    const insertIdx = Math.max(0, Math.min(state.notepadOpenTabs.length, rawIdx));
    state.notepadOpenTabs.splice(insertIdx, 0, targetPath);
    if (data.activate !== false) {
      await openTabByPath(targetPath, ctx);
    } else {
      await saveNow();
      syncNoteTabs();
    }
    return;
  }

  if (data.type === 'noteTabReorder') {
    if (!Array.isArray(data.paths)) return;
    const byNorm = new Map(state.notepadOpenTabs.map((p) => [normPath(p), p]));
    const next = [];
    const seen = new Set();
    for (const p of data.paths) {
      const key = normPath(p);
      if (!key || seen.has(key)) continue;
      if (byNorm.has(key)) {
        seen.add(key);
        next.push(byNorm.get(key));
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
    const keepPath = data.path;
    if (!keepPath) return;
    const kept = state.notepadOpenTabs.find((p) => samePath(p, keepPath));
    if (!kept) return;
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
    const needSwitch = (viewingNote || viewingAlbum || viewingList) && !samePath(currentActive, kept);
    const removedImageLists = state.notepadOpenTabs
      .filter((p) => !samePath(p, kept))
      .map((p) => parseListTabPath(p))
      .filter((info) => info && info.kind === 'image')
      .map((info) => info.folderPath);
    if (viewingNote && needSwitch) await saveNotepadNow();
    state.notepadOpenTabs = [kept];
    if (needSwitch) {
      await openTabByPath(kept, ctx);
      for (const folderPath of removedImageLists) hooks.clearImageListState?.(folderPath);
      if (removedImageLists.length > 0) await saveNow();
    } else {
      if (!isAlbumTabPath(kept) && !isListTabPath(kept) && !samePath(state.notepadLastNotePath, kept)) {
        state.notepadLastNotePath = kept;
      }
      for (const folderPath of removedImageLists) hooks.clearImageListState?.(folderPath);
      await saveNow();
      updateMainViewVisibility();
      markActiveNoteInTree();
      syncNoteTabs();
    }
    return;
  }

  if (data.type === 'noteTabCloseAll') {
    const viewingAlbum = state.view === 'pictures' && state.activeTagIds.length === 0 && !!state.albumPath;
    const viewingImageList = state.view === 'pictures' && state.activeTagIds.length === 0 && !!state.imageListPath;
    const removedImageLists = state.notepadOpenTabs
      .map((p) => parseListTabPath(p))
      .filter((info) => info && info.kind === 'image')
      .map((info) => info.folderPath);
    if (state.view === 'notepad') await saveNotepadNow();
    state.notepadOpenTabs = [];
    state.notepadLastNotePath = '';
    state.albumPath = '';
    if (clearActiveNote) await clearActiveNote();
    if (viewingImageList) await hooks.exitImageList?.();
    else if (viewingAlbum) hooks.showView('notepad');
    for (const folderPath of removedImageLists) hooks.clearImageListState?.(folderPath);
    await saveNow();
    updateMainViewVisibility();
    markActiveNoteInTree();
    syncNoteTabs();
  }
}
