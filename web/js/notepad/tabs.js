import { state, hooks, samePath, baseName, saveNow } from '../state.js';
import { normPath } from './utils.js';

function noteTabTitle(notePath) {
  return baseName(notePath).replace(/\.txt$/i, '').replace(/\.note$/i, '');
}

export function syncNoteTabs() {
  const rootNorm = normPath(state.notepadRootDirectory);
  if (!Array.isArray(state.notepadOpenTabs)) state.notepadOpenTabs = [];
  const filtered = [];
  const seen = new Set();
  for (const p of state.notepadOpenTabs) {
    const n = normPath(p);
    if (!n || seen.has(n)) continue;
    if (rootNorm && n !== rootNorm && !n.startsWith(rootNorm + '/')) continue;
    seen.add(n);
    filtered.push(p);
  }
  state.notepadOpenTabs = filtered;
  const tabs = filtered.map((p) => ({ path: p, title: noteTabTitle(p) }));
  const activePath = state.view === 'notepad' ? (state.notepadLastNotePath || '') : '';
  try {
    chrome.webview.postMessage(JSON.stringify({
      type: 'noteTabsChanged',
      tabs,
      activePath
    }));
  } catch {
    // Ignore when WebView host messaging is unavailable.
  }
}

export function ensureNoteTab(notePath) {
  if (!notePath) return false;
  if (!Array.isArray(state.notepadOpenTabs)) state.notepadOpenTabs = [];
  if (state.notepadOpenTabs.some((p) => samePath(p, notePath))) return false;
  state.notepadOpenTabs.push(notePath);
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
    if (!isFolder && samePath(p, oldPath)) {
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
    if (!isFolder) return !samePath(p, targetPath);
    const n = normPath(p);
    return n !== targetNorm && !n.startsWith(targetNorm + '/');
  });
  if (next.length === state.notepadOpenTabs.length) return false;
  state.notepadOpenTabs = next;
  return true;
}

export async function handleNoteTabAction(data, ctx = {}) {
  const { saveNotepadNow, openNote, updateMainViewVisibility, markActiveNoteInTree, clearActiveNote } = ctx;
  if (!data || !data.type) return;
  if (data.type === 'noteTabSelect') {
    const targetPath = data.path;
    if (!targetPath || !state.notepadRootDirectory) return;
    await hooks.openNoteByPath(targetPath);
    return;
  }

  if (data.type === 'noteTabClose') {
    const targetPath = data.path;
    if (!targetPath) return;
    const idx = state.notepadOpenTabs.findIndex((p) => samePath(p, targetPath));
    if (idx < 0) return;
    const closingActive = state.view === 'notepad' && samePath(state.notepadLastNotePath, targetPath);
    if (closingActive) await saveNotepadNow();
    state.notepadOpenTabs.splice(idx, 1);

    if (samePath(state.notepadLastNotePath, targetPath)) {
      const nextTab = state.notepadOpenTabs[idx] || state.notepadOpenTabs[idx - 1] || '';
      if (nextTab) {
        if (state.view === 'notepad') {
          await openNote(nextTab);
        } else {
          state.notepadLastNotePath = nextTab;
          await saveNow();
          updateMainViewVisibility();
          markActiveNoteInTree();
          syncNoteTabs();
        }
      } else {
        state.notepadLastNotePath = '';
        await saveNow();
        if (clearActiveNote) await clearActiveNote();
        updateMainViewVisibility();
        markActiveNoteInTree();
        syncNoteTabs();
      }
      return;
    }

    await saveNow();
    syncNoteTabs();
    return;
  }

  if (data.type === 'noteTabCloseOthers') {
    const keepPath = data.path;
    if (!keepPath) return;
    const kept = state.notepadOpenTabs.find((p) => samePath(p, keepPath));
    if (!kept) return;
    const needSwitch = state.view === 'notepad' && !samePath(state.notepadLastNotePath, kept);
    if (needSwitch) await saveNotepadNow();
    state.notepadOpenTabs = [kept];
    if (needSwitch) {
      await openNote(kept);
    } else {
      if (!samePath(state.notepadLastNotePath, kept)) {
        state.notepadLastNotePath = kept;
      }
      await saveNow();
      updateMainViewVisibility();
      markActiveNoteInTree();
      syncNoteTabs();
    }
    return;
  }

  if (data.type === 'noteTabCloseAll') {
    if (state.view === 'notepad') await saveNotepadNow();
    state.notepadOpenTabs = [];
    state.notepadLastNotePath = '';
    await saveNow();
    if (clearActiveNote) await clearActiveNote();
    updateMainViewVisibility();
    markActiveNoteInTree();
    syncNoteTabs();
  }
}
