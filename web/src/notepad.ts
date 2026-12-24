import { t } from './i18n.js';
import {
  bridge, ui, state, hooks, windowId, samePath, baseName, esc, saveNow,
  scheduleSave as scheduleSettingsSave
} from './state.js';
import {
  openInputModal, openAlbum, isDraggingPicture, getDraggedPicturePaths, clearDraggedPicturePaths
} from './pictures.js';
import { createNotepadController } from './notepad/editor.js';
import { readBlobAsDataUrl } from './notepad/utils.js';
import {
  syncNoteTabs,
  ensureNoteTab,
  rewriteNoteTabsOnRename,
  pruneNoteTabsOnDelete,
  handleNoteTabAction as handleNoteTabActionCore
} from './notepad/tabs.js';
import type { NoteTabActionData } from './notepad/tabs.js';
import type {
  NotepadController,
  NotepadImageResult,
  NotepadSaveResponse,
  NotepadTreeEntryItem,
  NotepadTreeFolderItem,
  NotepadTreeResponse
} from './types/notepad.js';
import type { AppHooks } from './types/state.js';

export { createNotepadController, syncNoteTabs };

// ============================================================================
// Main Window Note Pad + Lazy Directory Tree
// ============================================================================

interface TreeMenuTarget {
  path: string;
  name: string;
  isFolder: boolean;
  isAlbum: boolean;
  isRoot?: boolean;
}

interface DraggedTreeItem {
  path: string;
  isFolder: boolean;
  isAlbum: boolean;
  isPinned: boolean;
  parentKey: string;
}

export interface ExternalNoteChangeData {
  notePath?: string;
  sourceWindowId?: string;
}

interface NotepadPathResponse {
  ok?: boolean;
  path?: string;
  reason?: string;
  unchanged?: boolean;
}

interface CopyIntoResponse {
  ok?: boolean;
  paths?: string[];
}

type NotepadAppHooks = AppHooks & {
  onExternalLightboxNoteChange?: (data: ExternalNoteChangeData) => void | Promise<void>;
};

type NotepadWindow = Window & {
  __viwerNotepadDragging?: boolean;
};

const notepadHooks = hooks as NotepadAppHooks;
const notepadWindow = window as NotepadWindow;

let mainController: NotepadController | null = null;
const expandedFolders = new Set<string>();
let treeMenuTarget: TreeMenuTarget | null = null;

function norm(p: string | null | undefined): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function normParent(p: string | null | undefined): string {
  const n = norm(p);
  const idx = n.lastIndexOf('/');
  return idx > 0 ? n.slice(0, idx) : '';
}

function syncExpandedFoldersToState(): void {
  state.notepadExpandedFolders = [...expandedFolders];
  scheduleSettingsSave();
}

function hydrateExpandedFoldersFromState(): void {
  expandedFolders.clear();
  const rootNorm = norm(state.notepadRootDirectory);
  if (!rootNorm || !Array.isArray(state.notepadExpandedFolders)) return;
  for (const p of state.notepadExpandedFolders) {
    const n = norm(p);
    if (n && (n === rootNorm || n.startsWith(rootNorm + '/'))) {
      expandedFolders.add(n);
    }
  }
}

function getPinnedKey(folderPath?: string): string {
  return norm(folderPath || state.notepadRootDirectory);
}

function getPinnedList(folderPath?: string): string[] {
  const key = getPinnedKey(folderPath);
  if (!key || !state.notepadPinnedNotes || typeof state.notepadPinnedNotes !== 'object') return [];
  const list = state.notepadPinnedNotes[key];
  return Array.isArray(list) ? list : [];
}

function setPinnedList(folderPath: string, list: string[]): void {
  const key = getPinnedKey(folderPath);
  if (!key) return;
  if (!state.notepadPinnedNotes || typeof state.notepadPinnedNotes !== 'object') {
    state.notepadPinnedNotes = {};
  }
  const clean = [...new Set(list.map(norm).filter(Boolean))];
  if (clean.length > 0) {
    state.notepadPinnedNotes[key] = clean;
  } else {
    delete state.notepadPinnedNotes[key];
  }
}

function isNotePinned(notePath: string, folderPath = ''): boolean {
  const n = norm(notePath);
  if (!n) return false;
  const parentKey = folderPath ? norm(folderPath) : normParent(notePath);
  return getPinnedList(parentKey).includes(n);
}

async function togglePinNote(notePath: string): Promise<void> {
  const n = norm(notePath);
  const parentKey = normParent(notePath);
  if (!n || !parentKey) return;
  const list = [...getPinnedList(parentKey)];
  const idx = list.indexOf(n);
  if (idx >= 0) {
    list.splice(idx, 1);
  } else {
    list.push(n);
  }
  setPinnedList(parentKey, list);
  await saveNow();
  await refreshNotepadTree();
}

function rewritePathPrefix(p: string, oldNorm: string, newNorm: string): string {
  const n = norm(p);
  if (n === oldNorm) return newNorm;
  if (n.startsWith(oldNorm + '/')) return newNorm + n.slice(oldNorm.length);
  return n;
}

function rewriteTreeMetadataOnRename(oldPath: string, newPath: string, isFolder: boolean): boolean {
  const oldNorm = norm(oldPath);
  const newNorm = norm(newPath);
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
  return changed;
}

function rewriteTreeMetadataOnMove(oldPath: string, newPath: string, isFolder: boolean, destFolder: string): boolean {
  if (isFolder) {
    return rewriteTreeMetadataOnRename(oldPath, newPath, true);
  }
  const oldNorm = norm(oldPath);
  const newNorm = norm(newPath);
  const oldParent = normParent(oldPath);
  const newParent = norm(destFolder);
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

function pruneTreeMetadataOnDelete(targetPath: string, isFolder: boolean): boolean {
  const targetNorm = norm(targetPath);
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
  return changed;
}

export function hideNotepadTreeMenu(): void {
  if (!ui.notepadTreeMenu) return;
  ui.notepadTreeMenu.hidden = true;
  treeMenuTarget = null;
}

export function updateMainViewVisibility(): void {
  const hasRoot = !!state.notepadRootDirectory;
  const hasNote = hasRoot && !!state.notepadLastNotePath;

  if (ui.notepadSetup) ui.notepadSetup.hidden = hasRoot;
  if (ui.notepadEmptyPick) ui.notepadEmptyPick.hidden = !hasRoot || hasNote;
  if (ui.notepadScroll) ui.notepadScroll.hidden = !hasNote;

  if (ui.notepadTitle) {
    if (hasNote) {
      const stem = baseName(state.notepadLastNotePath).replace(/\.txt$/i, '');
      ui.notepadTitle.value = stem;
      ui.notepadTitle.disabled = false;
    } else {
      ui.notepadTitle.value = t('notepad.titlePlaceholder');
      ui.notepadTitle.disabled = true;
    }
  }

  if (ui.notepadTreeTitle) {
    if (hasRoot) {
      ui.notepadTreeTitle.textContent = baseName(state.notepadRootDirectory) || state.notepadRootDirectory;
      ui.notepadTreeTitle.title = state.notepadRootDirectory;
    } else {
      ui.notepadTreeTitle.textContent = '';
      ui.notepadTreeTitle.title = '';
    }
  }
}

const TREE_CHEVRON_SVG = '<svg class="np-chevron-svg" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M4.2 2.6 7.8 6 4.2 9.4"/></svg>';
const TREE_PIN_SVG = '<svg class="np-pin-svg" viewBox="0 0 16 16" width="11" height="11" aria-hidden="true"><path fill="currentColor" d="M9.828 1.5a.75.75 0 0 1 1.06 0l3.612 3.612a.75.75 0 0 1-.23 1.216l-2.416.966-1.91 1.91.472 2.36a.75.75 0 0 1-1.266.678L6.57 9.662l-3.79 3.79a.75.75 0 1 1-1.06-1.06l3.79-3.79-2.58-2.58a.75.75 0 0 1 .678-1.266l2.36.472 1.91-1.91.966-2.416a.75.75 0 0 1 .984-.402Z"/></svg>';
const TREE_ALBUM_SVG = '<svg class="np-album-svg" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><rect x="1.8" y="2.8" width="12.4" height="10.4" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="5.4" cy="6.2" r="1.05" fill="currentColor"/><path fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" d="M2.6 11.4 6 8.2l2.4 2.2 2.1-2 3 2.9"/></svg>';

function renderNoteRowHtml(n: NotepadTreeEntryItem, parentDir: string, pinned: boolean): string {
  const active = samePath(state.notepadLastNotePath, n.path);
  const pinnedClass = pinned ? ' is-pinned' : '';
  const pinnedAttr = pinned ? ' data-np-pinned="1"' : '';
  const pinIcon = pinned ? `<span class="np-tree-pin" aria-hidden="true">${TREE_PIN_SVG}</span>` : '';
  return `<button type="button" class="np-tree-row np-tree-note-btn${active ? ' active' : ''}${pinnedClass}" draggable="true" data-np-note="${esc(n.path)}" data-np-parent="${esc(parentDir)}"${pinnedAttr} title="${esc(n.path)}">
      <span class="np-tree-chevron np-tree-chevron-spacer" aria-hidden="true"></span>
      <span class="np-tree-name">${esc(n.name)}</span>
      ${pinIcon}
    </button>`;
}

function renderAlbumRowHtml(a: NotepadTreeEntryItem): string {
  const active = state.view === 'pictures' && state.activeTagIds.length === 0 && !!state.albumPath && samePath(state.albumPath, a.path);
  return `<button type="button" class="np-tree-row np-tree-album-btn${active ? ' active' : ''}" draggable="true" data-np-album="${esc(a.path)}" title="${esc(a.path)}">
      <span class="np-tree-album-icon" aria-hidden="true">${TREE_ALBUM_SVG}</span>
      <span class="np-tree-name">${esc(a.name)}</span>
    </button>`;
}

function renderTreeNodesHtml(
  folders: NotepadTreeFolderItem[],
  albums: NotepadTreeEntryItem[],
  notes: NotepadTreeEntryItem[],
  depth: number,
  folderPath: string
): string {
  const parentDir = folderPath || state.notepadRootDirectory;
  const pinnedOrder = getPinnedList(parentDir);
  const pinnedRank = new Map(pinnedOrder.map((p, i) => [p, i]));
  const pinnedNotes: NotepadTreeEntryItem[] = [];
  const normalNotes: NotepadTreeEntryItem[] = [];

  for (const n of notes) {
    if (pinnedRank.has(norm(n.path))) {
      pinnedNotes.push(n);
    } else {
      normalNotes.push(n);
    }
  }
  pinnedNotes.sort((a, b) => (pinnedRank.get(norm(a.path)) ?? 0) - (pinnedRank.get(norm(b.path)) ?? 0));

  let html = '';
  for (const n of pinnedNotes) {
    html += renderNoteRowHtml(n, parentDir, true);
  }
  for (const f of folders) {
    const isExpanded = expandedFolders.has(norm(f.path));
    const emptyClass = f.hasChildren ? '' : ' is-empty';
    const expandedClass = isExpanded ? ' is-expanded' : '';
    html += `<div class="np-tree-folder${expandedClass}" data-folder-path="${esc(f.path)}" data-depth="${depth}">
      <button type="button" class="np-tree-row np-tree-dir-btn" draggable="true" data-np-folder="${esc(f.path)}" title="${esc(f.path)}">
        <span class="np-tree-chevron${expandedClass}${emptyClass}">${TREE_CHEVRON_SVG}</span>
        <span class="np-tree-name">${esc(f.name)}</span>
      </button>
      <div class="np-tree-children"${isExpanded ? '' : ' hidden'}></div>
    </div>`;
  }
  for (const a of albums) {
    html += renderAlbumRowHtml(a);
  }
  for (const n of normalNotes) {
    html += renderNoteRowHtml(n, parentDir, false);
  }
  return html;
}

async function loadTreeChildren(folderPath: string, container: HTMLElement | null, depth: number): Promise<void> {
  if (!state.notepadRootDirectory || !container) return;
  try {
    const raw = await bridge.notepadListTree(state.notepadRootDirectory, folderPath || '');
    const res = JSON.parse(raw || '{}') as NotepadTreeResponse;
    if (!res.ok) {
      container.innerHTML = `<p class="side-empty">${esc(t('notepad.dirReadError'))}</p>`;
      return;
    }
    const folders = Array.isArray(res.folders) ? res.folders : [];
    const albums = Array.isArray(res.albums) ? res.albums : [];
    const notes = Array.isArray(res.notes) ? res.notes : [];
    if (folders.length === 0 && albums.length === 0 && notes.length === 0 && depth === 0) {
      container.innerHTML = `<p class="side-empty">${esc(t('notepad.emptyDirHint'))}</p>`;
      return;
    }
    container.innerHTML = renderTreeNodesHtml(folders, albums, notes, depth, folderPath || state.notepadRootDirectory);

    for (const f of folders) {
      if (expandedFolders.has(norm(f.path))) {
        const subEl = container.querySelector<HTMLElement>(`.np-tree-folder[data-folder-path="${CSS.escape(f.path)}"] > .np-tree-children`);
        if (subEl) {
          subEl.hidden = false;
          await loadTreeChildren(f.path, subEl, depth + 1);
        }
      }
    }
  } catch {
    container.innerHTML = `<p class="side-empty">${esc(t('notepad.dirLoadFailed'))}</p>`;
  }
}

export async function refreshNotepadTree(): Promise<void> {
  if (!ui.notepadTree) return;
  const scroller = ui.sideScroll || document.getElementById('sideScroll');
  const prevScrollTop = scroller ? scroller.scrollTop : 0;
  if (!state.notepadRootDirectory) {
    ui.notepadTree.innerHTML = `<p class="side-empty">${esc(t('notepad.noRoot'))}</p>`;
    return;
  }
  const staging = document.createElement('div');
  await loadTreeChildren('', staging, 0);
  ui.notepadTree.replaceChildren(...staging.childNodes);
  if (scroller) {
    scroller.scrollTop = prevScrollTop;
    requestAnimationFrame(() => {
      scroller.scrollTop = prevScrollTop;
    });
  }
}

function markActiveNoteInTree(): void {
  if (!ui.notepadTree) return;
  for (const btn of ui.notepadTree.querySelectorAll<HTMLElement>('.np-tree-note-btn')) {
    btn.classList.toggle('active', state.view === 'notepad' && samePath(btn.dataset.npNote, state.notepadLastNotePath));
  }
  markActiveAlbumInTree();
}

export function markActiveAlbumInTree(): void {
  if (!ui.notepadTree) return;
  const inAlbum = state.view === 'pictures' && state.activeTagIds.length === 0 && !!state.albumPath;
  for (const btn of ui.notepadTree.querySelectorAll<HTMLElement>('.np-tree-album-btn')) {
    btn.classList.toggle('active', inAlbum && samePath(btn.dataset.npAlbum, state.albumPath));
  }
  for (const btn of ui.notepadTree.querySelectorAll<HTMLElement>('.np-tree-note-btn')) {
    btn.classList.toggle('active', state.view === 'notepad' && samePath(btn.dataset.npNote, state.notepadLastNotePath));
  }
}

export async function handleNoteTabAction(data: NoteTabActionData | null | undefined): Promise<void> {
  return handleNoteTabActionCore(data, {
    saveNotepadNow,
    openNote,
    openAlbumTab,
    updateMainViewVisibility,
    markActiveNoteInTree,
    clearActiveNote: async () => {
      if (mainController) await mainController.loadNote('', '');
    }
  });
}

async function openAlbumTab(albumPath: string): Promise<void> {
  if (!albumPath) return;
  ensureNoteTab(albumPath);
  hooks.showView('pictures');
  await openAlbum(albumPath);
  void saveNow();
  markActiveAlbumInTree();
  syncNoteTabs();
}

async function openNote(notePath: string): Promise<void> {
  if (!state.notepadRootDirectory || !notePath || !mainController) return;
  state.notepadLastNotePath = notePath;
  ensureNoteTab(notePath);
  void saveNow();
  updateMainViewVisibility();
  markActiveNoteInTree();
  syncNoteTabs();
  const res = await mainController.loadNote(state.notepadRootDirectory, notePath);
  if (!res.ok && res.reason === 'missing-note') {
    pruneNoteTabsOnDelete(notePath, false);
    state.notepadLastNotePath = '';
    void saveNow();
    updateMainViewVisibility();
    syncNoteTabs();
    await refreshNotepadTree();
  }
}

async function pickWorkspaceFolder(): Promise<void> {
  const chosen = await bridge.pickSingleFolder(t('notepad.pickFolderTitle'));
  if (!chosen) return;
  if (mainController) await mainController.saveNowAsync();
  state.notepadRootDirectory = chosen;
  state.notepadLastNotePath = '';
  state.notepadOpenTabs = [];
  expandedFolders.clear();
  state.notepadExpandedFolders = [];
  await saveNow();
  updateMainViewVisibility();
  syncNoteTabs();
  await refreshNotepadTree();
}

async function createNewNoteInstant(parentDir?: string): Promise<void> {
  if (!state.notepadRootDirectory) {
    await pickWorkspaceFolder();
    if (!state.notepadRootDirectory) return;
  }
  const targetDir = parentDir || state.notepadRootDirectory;
  try {
    const raw = await bridge.notepadCreateNote(state.notepadRootDirectory, targetDir, '__auto__');
    const res = JSON.parse(raw || '{}') as NotepadPathResponse;
    if (!res.ok || !res.path) {
      mainController?.showToast(t('notepad.createFailed'));
      return;
    }
    if (parentDir) {
      expandedFolders.add(norm(parentDir));
      syncExpandedFoldersToState();
    }
    await refreshNotepadTree();
    hooks.showView('notepad');
    await openNote(res.path);
    if (ui.notepadTitle && !ui.notepadTitle.disabled) {
      ui.notepadTitle.focus();
      ui.notepadTitle.select();
    }
  } catch {
    mainController?.showToast(t('notepad.createFailed'));
  }
}

async function createNewNoteFromClipboard(parentDir?: string): Promise<void> {
  if (!state.notepadRootDirectory) {
    await pickWorkspaceFolder();
    if (!state.notepadRootDirectory) return;
  }
  const targetDir = parentDir || state.notepadRootDirectory;
  try {
    const raw = await bridge.notepadCreateNoteFromClipboard(state.notepadRootDirectory, targetDir);
    const res = JSON.parse(raw || '{}') as NotepadPathResponse;
    if (!res.ok || !res.path) {
      mainController?.showToast(res.reason === 'empty' ? t('notepad.clipboardEmpty') : t('notepad.createFailed'));
      return;
    }
    if (parentDir) {
      expandedFolders.add(norm(parentDir));
      syncExpandedFoldersToState();
    }
    await refreshNotepadTree();
    hooks.showView('notepad');
    await openNote(res.path);
  } catch {
    mainController?.showToast(t('notepad.createFailed'));
  }
}

async function commitMainTitleRename(): Promise<void> {
  if (!ui.notepadTitle || ui.notepadTitle.disabled) return;
  if (!state.notepadRootDirectory || !state.notepadLastNotePath) return;
  const currentName = baseName(state.notepadLastNotePath).replace(/\.txt$/i, '');
  const nextName = ui.notepadTitle.value.trim();
  if (!nextName || nextName === currentName) {
    ui.notepadTitle.value = currentName;
    return;
  }
  await saveNotepadNow();
  try {
    const raw = await bridge.notepadRenameItem(state.notepadRootDirectory, state.notepadLastNotePath, nextName);
    const res = JSON.parse(raw || '{}') as NotepadPathResponse;
    if (res.ok && res.path) {
      const oldPath = state.notepadLastNotePath;
      rewriteTreeMetadataOnRename(oldPath, res.path, false);
      rewriteNoteTabsOnRename(oldPath, res.path, false);
      state.notepadLastNotePath = res.path;
      await saveNow();
      updateMainViewVisibility();
      syncNoteTabs();
      await refreshNotepadTree();
      await mainController?.loadNote(state.notepadRootDirectory, res.path);
    } else {
      ui.notepadTitle.value = currentName;
      mainController?.showToast(res.reason === 'exists' ? t('notepad.renameExists') : t('tags.renameFailed'));
    }
  } catch {
    ui.notepadTitle.value = currentName;
  }
}

function promptNewFolder(parentDir?: string): void {
  if (!state.notepadRootDirectory) return;
  const targetDir = parentDir || state.notepadRootDirectory;
  openInputModal({
    title: t('pictures.newFolderTitle'),
    placeholder: t('pictures.newFolderPlaceholder'),
    confirmText: t('pictures.create'),
    onSubmit: async (value: string) => {
      const raw = await bridge.notepadCreateFolder(state.notepadRootDirectory, targetDir, value);
      const res = JSON.parse(raw || '{}') as NotepadPathResponse;
      if (!res.ok) {
        if (res.reason === 'exists') return t('notepad.folderExists');
        return t('notepad.folderInvalid');
      }
      if (parentDir) expandedFolders.add(norm(parentDir));
      if (res.path) expandedFolders.add(norm(res.path));
      syncExpandedFoldersToState();
      await refreshNotepadTree();
      return '';
    }
  });
}

function promptNewAlbum(parentDir?: string): void {
  if (!state.notepadRootDirectory) return;
  const targetDir = parentDir || state.notepadRootDirectory;
  openInputModal({
    title: t('notepad.newAlbumTitle'),
    placeholder: t('notepad.newAlbumPlaceholder'),
    confirmText: t('pictures.create'),
    onSubmit: async (value: string) => {
      const raw = await bridge.notepadCreateAlbum(state.notepadRootDirectory, targetDir, value);
      const res = JSON.parse(raw || '{}') as NotepadPathResponse;
      if (!res.ok) {
        if (res.reason === 'exists') return t('notepad.albumExists');
        return t('notepad.albumInvalid');
      }
      if (parentDir) {
        expandedFolders.add(norm(parentDir));
        syncExpandedFoldersToState();
      }
      await refreshNotepadTree();
      return '';
    }
  });
}

function promptRenameTarget(targetPath: string, currentName: string, isFolder: boolean, isAlbum = false): void {
  if (!state.notepadRootDirectory || !targetPath) return;
  openInputModal({
    title: isAlbum ? t('notepad.renameAlbumTitle') : (isFolder ? t('pictures.renameFolderTitle') : t('notepad.renameNoteTitle')),
    value: currentName,
    placeholder: t('notepad.renamePlaceholder'),
    confirmText: t('sidebar.rename'),
    onSubmit: async (value: string) => {
      if (mainController && samePath(state.notepadLastNotePath, targetPath)) {
        await mainController.saveNowAsync();
      }
      const raw = await bridge.notepadRenameItem(state.notepadRootDirectory, targetPath, value);
      const res = JSON.parse(raw || '{}') as NotepadPathResponse;
      if (!res.ok || !res.path) {
        if (res.reason === 'exists') return t('notepad.targetExists');
        return t('notepad.renameInvalid');
      }
      const nextPath = res.path;
      const metaChanged = rewriteTreeMetadataOnRename(targetPath, nextPath, isFolder);
      const tabsChanged = rewriteNoteTabsOnRename(targetPath, nextPath, isFolder);
      if (isAlbum && samePath(state.albumPath, targetPath)) {
        state.albumPath = nextPath;
        if (state.view === 'pictures') await openAlbum(nextPath);
      } else if (isFolder && state.albumPath && norm(state.albumPath).startsWith(norm(targetPath) + '/')) {
        state.albumPath = nextPath + state.albumPath.slice(targetPath.length);
      }
      if (!isFolder && samePath(state.notepadLastNotePath, targetPath)) {
        state.notepadLastNotePath = nextPath;
        await saveNow();
        await mainController?.loadNote(state.notepadRootDirectory, nextPath);
      } else if (isFolder && state.notepadLastNotePath) {
        const oldPrefix = norm(targetPath) + '/';
        if (norm(state.notepadLastNotePath).startsWith(oldPrefix)) {
          const suffix = state.notepadLastNotePath.slice(targetPath.length);
          state.notepadLastNotePath = nextPath + suffix;
          await saveNow();
        } else if (metaChanged || tabsChanged) {
          await saveNow();
        }
      } else if (metaChanged || tabsChanged) {
        await saveNow();
      }
      updateMainViewVisibility();
      syncNoteTabs();
      await refreshNotepadTree();
      return '';
    }
  });
}

async function deleteTarget(targetPath: string, isFolder: boolean): Promise<void> {
  if (!state.notepadRootDirectory || !targetPath) return;
  const raw = await bridge.notepadDeleteItem(state.notepadRootDirectory, targetPath);
  const res = JSON.parse(raw || '{}') as NotepadPathResponse;
  if (!res.ok) return;
  const metaChanged = pruneTreeMetadataOnDelete(targetPath, isFolder);
  const tabsChanged = pruneNoteTabsOnDelete(targetPath, isFolder);
  if (samePath(state.albumPath, targetPath) || (isFolder && norm(state.albumPath).startsWith(norm(targetPath) + '/'))) {
    state.albumPath = '';
    if (state.view === 'pictures') hooks.showView('notepad');
  }
  if (
    (!isFolder && samePath(state.notepadLastNotePath, targetPath))
    || (isFolder && norm(state.notepadLastNotePath).startsWith(norm(targetPath) + '/'))
  ) {
    state.notepadLastNotePath = '';
    await saveNow();
    if (mainController) await mainController.loadNote('', '');
  } else if (metaChanged || tabsChanged) {
    await saveNow();
  }
  updateMainViewVisibility();
  syncNoteTabs();
  await refreshNotepadTree();
}

export async function initNotepadView(): Promise<void> {
  hydrateExpandedFoldersFromState();
  updateMainViewVisibility();
  await refreshNotepadTree();
  if (state.notepadRootDirectory && state.notepadLastNotePath && mainController) {
    const st = mainController.getState();
    if (!st.loaded || !samePath(st.notePath, state.notepadLastNotePath)) {
      await openNote(state.notepadLastNotePath);
    }
  }
  syncNoteTabs();
}

export async function saveNotepadNow(): Promise<void> {
  if (mainController) await mainController.saveNowAsync();
}

export async function onExternalNoteChange(data: ExternalNoteChangeData | null | undefined): Promise<void> {
  if (!mainController || !data || !data.notePath) return;
  if (data.sourceWindowId === windowId) return;
  const st = mainController.getState();
  if (st.rootDir && st.notePath && samePath(st.notePath, data.notePath) && !st.dirty) {
    await mainController.loadNote(st.rootDir, st.notePath);
  }
  await notepadHooks.onExternalLightboxNoteChange?.(data);
}

export function bindNotepadEvents(): void {
  if (!ui.notepadEditor) return;

  hooks.markActiveAlbumInTree = markActiveAlbumInTree;
  hooks.syncNoteTabs = syncNoteTabs;
  hooks.openAlbumByPath = openAlbumTab;

  const expandAncestorsOfPath = (targetPath: string): boolean => {
    if (!state.notepadRootDirectory || !targetPath) return false;
    const rootNorm = norm(state.notepadRootDirectory);
    const targetNorm = norm(targetPath);
    if (!targetNorm.startsWith(rootNorm + '/')) return false;
    const rel = targetPath.slice(state.notepadRootDirectory.replace(/[\\/]+$/, '').length).replace(/^[\\/]/, '');
    const parts = rel.split(/[\\/]/);
    let acc = state.notepadRootDirectory.replace(/[\\/]+$/, '');
    const sep = state.notepadRootDirectory.includes('\\') ? '\\' : '/';
    let changed = false;
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc + sep + parts[i];
      const key = norm(acc);
      if (!expandedFolders.has(key)) {
        expandedFolders.add(key);
        changed = true;
      }
    }
    if (changed) syncExpandedFoldersToState();
    return true;
  };

  const locateActiveItemInTree = async (): Promise<void> => {
    if (!state.notepadRootDirectory || !ui.notepadTree) return;
    const isViewingAlbum = state.view === 'pictures' && state.activeTagIds.length === 0 && !!state.albumPath;
    const targetPath = isViewingAlbum ? state.albumPath : state.notepadLastNotePath;
    if (!targetPath) return;
    if (!expandAncestorsOfPath(targetPath)) return;
    await refreshNotepadTree();
    const selector = isViewingAlbum ? '[data-np-album]' : '[data-np-note]';
    const attrKey = isViewingAlbum ? 'npAlbum' : 'npNote';
    let found: HTMLElement | null = null;
    for (const row of ui.notepadTree.querySelectorAll<HTMLElement>(selector)) {
      if (samePath(row.dataset[attrKey], targetPath)) {
        found = row;
        break;
      }
    }
    if (found) {
      found.scrollIntoView({ block: 'center', behavior: 'smooth' });
      found.classList.remove('is-located');
      void found.offsetWidth;
      found.classList.add('is-located');
      window.setTimeout(() => found?.classList.remove('is-located'), 950);
    }
  };

  hooks.openNoteByPath = async (targetPath: string) => {
    if (!state.notepadRootDirectory || !targetPath) return;
    expandAncestorsOfPath(targetPath);
    hooks.showView('notepad');
    await openNote(targetPath);
    await refreshNotepadTree();
  };

  mainController = createNotepadController({
    editor: ui.notepadEditor,
    tail: ui.notepadTail,
    statusEl: ui.notepadStatus,
    toastEl: ui.notepadToast,
    sourceWindowId: windowId,
    onSaved: (res: NotepadSaveResponse) => {
      if (res && res.frontmatterAdded) {
        void refreshNotepadTree();
      }
    }
  });
  mainController.bind();

  window.addEventListener('blur', () => { void saveNotepadNow(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void saveNotepadNow();
  });

  ui.notepadLinkFolderBtn?.addEventListener('click', () => void pickWorkspaceFolder());
  ui.notepadChangeRootBtn?.addEventListener('click', () => void pickWorkspaceFolder());
  ui.notepadLocateBtn?.addEventListener('click', () => void locateActiveItemInTree());
  ui.notepadQuickCreateBtn?.addEventListener('click', () => void createNewNoteInstant(state.notepadRootDirectory));

  let titleEnterPending = false;
  ui.notepadTitle?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      titleEnterPending = true;
      ui.notepadTitle.blur();
    } else if (event.key === 'Escape') {
      titleEnterPending = false;
      updateMainViewVisibility();
      ui.notepadTitle.blur();
    }
  });
  ui.notepadTitle?.addEventListener('blur', async () => {
    const focusAfter = titleEnterPending;
    titleEnterPending = false;
    await commitMainTitleRename();
    if (focusAfter && state.notepadLastNotePath) {
      mainController?.focusEnd();
    }
  });

  ui.notepadTree?.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const dirBtn = target.closest<HTMLElement>('[data-np-folder]');
    if (dirBtn) {
      const folderPath = dirBtn.dataset.npFolder || '';
      const folderWrap = dirBtn.closest<HTMLElement>('.np-tree-folder');
      const childrenEl = folderWrap?.querySelector<HTMLElement>(':scope > .np-tree-children') || null;
      const chevronEl = dirBtn.querySelector('.np-tree-chevron');
      if (!childrenEl) return;

      const key = norm(folderPath);
      if (expandedFolders.has(key)) {
        expandedFolders.delete(key);
        syncExpandedFoldersToState();
        childrenEl.hidden = true;
        folderWrap?.classList.remove('is-expanded');
        chevronEl?.classList.remove('is-expanded');
      } else {
        expandedFolders.add(key);
        syncExpandedFoldersToState();
        childrenEl.hidden = false;
        folderWrap?.classList.add('is-expanded');
        chevronEl?.classList.add('is-expanded');
        const depth = Number(folderWrap?.dataset.depth || 0) + 1;
        await loadTreeChildren(folderPath, childrenEl, depth);
      }
      return;
    }

    const albumBtn = target.closest<HTMLElement>('[data-np-album]');
    if (albumBtn) {
      const albumPath = albumBtn.dataset.npAlbum || '';
      await openAlbumTab(albumPath);
      return;
    }

    const noteBtn = target.closest<HTMLElement>('[data-np-note]');
    if (noteBtn) {
      hooks.showView('notepad');
      await openNote(noteBtn.dataset.npNote || '');
    }
  });

  let draggedTreeItem: DraggedTreeItem | null = null;
  const clearTreeDropHighlights = (): void => {
    if (!ui.notepadTree) return;
    for (const el of ui.notepadTree.querySelectorAll('.np-drop-target, .np-drop-before, .np-drop-after')) {
      el.classList.remove('np-drop-target', 'np-drop-before', 'np-drop-after');
    }
    ui.notepadTree.classList.remove('np-drop-root');
  };

  ui.notepadTree?.addEventListener('dragstart', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const dirBtn = target.closest<HTMLElement>('[data-np-folder]');
    const albumBtn = target.closest<HTMLElement>('[data-np-album]');
    const noteBtn = target.closest<HTMLElement>('[data-np-note]');
    if (!dirBtn && !albumBtn && !noteBtn) return;
    const itemPath = (dirBtn ? dirBtn.dataset.npFolder : (albumBtn ? albumBtn.dataset.npAlbum : noteBtn?.dataset.npNote)) || '';
    draggedTreeItem = {
      path: itemPath,
      isFolder: !!(dirBtn || albumBtn),
      isAlbum: !!albumBtn,
      isPinned: !!noteBtn?.dataset.npPinned,
      parentKey: noteBtn ? norm(noteBtn.dataset.npParent || '') : normParent(itemPath)
    };
    notepadWindow.__viwerNotepadDragging = true;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', draggedTreeItem.path);
    }
  });

  ui.notepadTree?.addEventListener('dragend', () => {
    draggedTreeItem = null;
    notepadWindow.__viwerNotepadDragging = false;
    clearTreeDropHighlights();
  });

  ui.notepadTree?.addEventListener('dragover', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (isDraggingPicture() && state.notepadRootDirectory) {
      const albumBtn = target?.closest<HTMLElement>('[data-np-album]') || null;
      clearTreeDropHighlights();
      if (!albumBtn) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
      albumBtn.classList.add('np-drop-target');
      return;
    }

    if (!draggedTreeItem || !state.notepadRootDirectory) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    clearTreeDropHighlights();

    const pinnedTarget = target?.closest<HTMLElement>('[data-np-note][data-np-pinned="1"]') || null;
    if (
      !draggedTreeItem.isFolder
      && draggedTreeItem.isPinned
      && pinnedTarget
      && !samePath(pinnedTarget.dataset.npNote, draggedTreeItem.path)
      && norm(pinnedTarget.dataset.npParent || '') === draggedTreeItem.parentKey
    ) {
      const rect = pinnedTarget.getBoundingClientRect();
      const before = event.clientY < rect.top + rect.height / 2;
      pinnedTarget.classList.add(before ? 'np-drop-before' : 'np-drop-after');
      return;
    }

    const dirBtn = target?.closest<HTMLElement>('[data-np-folder]') || null;
    const folderWrap = !dirBtn ? (target?.closest<HTMLElement>('.np-tree-folder') || null) : null;
    const targetDirBtn = dirBtn || folderWrap?.querySelector<HTMLElement>(':scope > [data-np-folder]') || null;
    if (targetDirBtn) {
      if (!samePath(targetDirBtn.dataset.npFolder, draggedTreeItem.path)) {
        targetDirBtn.classList.add('np-drop-target');
      }
    } else {
      ui.notepadTree.classList.add('np-drop-root');
    }
  });

  ui.notepadTree?.addEventListener('dragleave', (event) => {
    if (!(event.relatedTarget instanceof Node) || !ui.notepadTree.contains(event.relatedTarget)) {
      clearTreeDropHighlights();
    }
  });

  ui.notepadTree?.addEventListener('drop', async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (isDraggingPicture() && state.notepadRootDirectory) {
      const albumBtn = target?.closest<HTMLElement>('[data-np-album]') || null;
      clearTreeDropHighlights();
      if (!albumBtn) return;
      event.preventDefault();
      event.stopPropagation();
      const albumPath = albumBtn.dataset.npAlbum || '';
      const imageExtRe = /\.(jpg|jpeg|png|webp|gif|bmp)$/i;
      const paths = getDraggedPicturePaths().filter((p) => !samePath(p, albumPath) && imageExtRe.test(p));
      clearDraggedPicturePaths();
      if (!albumPath || paths.length === 0) return;
      try {
        const raw = await bridge.copyInto(JSON.stringify({ directory: albumPath, paths }));
        const res = JSON.parse(raw || '{}') as CopyIntoResponse;
        if (res?.ok && Array.isArray(res.paths) && res.paths.length > 0) {
          if (state.view === 'pictures' && state.activeTagIds.length === 0 && samePath(state.dir?.path, albumPath)) {
            await openAlbum(albumPath);
          }
          mainController?.showToast(t('notepad.copiedToAlbum', { n: res.paths.length }));
        }
      } catch {
        // Ignore copy failure.
      }
      return;
    }

    if (!draggedTreeItem || !state.notepadRootDirectory) return;
    event.preventDefault();
    event.stopPropagation();
    const item = draggedTreeItem;
    draggedTreeItem = null;
    notepadWindow.__viwerNotepadDragging = false;
    clearTreeDropHighlights();

    const pinnedTarget = target?.closest<HTMLElement>('[data-np-note][data-np-pinned="1"]') || null;
    if (
      !item.isFolder
      && item.isPinned
      && pinnedTarget
      && !samePath(pinnedTarget.dataset.npNote, item.path)
      && norm(pinnedTarget.dataset.npParent || '') === item.parentKey
    ) {
      const rect = pinnedTarget.getBoundingClientRect();
      const before = event.clientY < rect.top + rect.height / 2;
      const list = [...getPinnedList(item.parentKey)];
      const srcNorm = norm(item.path);
      const dstNorm = norm(pinnedTarget.dataset.npNote);
      const withoutSrc = list.filter((p) => p !== srcNorm);
      const dstIdx = withoutSrc.indexOf(dstNorm);
      if (dstIdx >= 0) {
        withoutSrc.splice(before ? dstIdx : dstIdx + 1, 0, srcNorm);
        setPinnedList(item.parentKey, withoutSrc);
        await saveNow();
        await refreshNotepadTree();
      }
      return;
    }

    const dirBtn = target?.closest<HTMLElement>('[data-np-folder]') || null;
    const folderWrap = !dirBtn ? (target?.closest<HTMLElement>('.np-tree-folder') || null) : null;
    const destFolder = (dirBtn
      ? dirBtn.dataset.npFolder
      : (folderWrap ? folderWrap.dataset.folderPath : state.notepadRootDirectory)) || state.notepadRootDirectory;
    if (samePath(item.path, destFolder)) return;

    await saveNotepadNow();
    try {
      const raw = await bridge.notepadMoveItem(state.notepadRootDirectory, item.path, destFolder);
      const res = JSON.parse(raw || '{}') as NotepadPathResponse;
      if (!res.ok) {
        const msg = res.reason === 'exists'
          ? t('notepad.moveExists')
          : res.reason === 'cannot-move-into-self'
            ? t('notepad.moveIntoSelf')
            : t('notepad.moveFailed');
        mainController?.showToast(msg);
        return;
      }
      if (res.unchanged || !res.path) return;
      const nextPath = res.path;
      const metaChanged = rewriteTreeMetadataOnMove(item.path, nextPath, item.isFolder, destFolder);
      const tabsChanged = rewriteNoteTabsOnRename(item.path, nextPath, item.isFolder);
      let needSaveSettings = metaChanged || tabsChanged;
      if (!item.isFolder && samePath(state.notepadLastNotePath, item.path)) {
        state.notepadLastNotePath = nextPath;
        needSaveSettings = true;
      } else if (item.isFolder && state.notepadLastNotePath) {
        const oldPrefix = norm(item.path) + '/';
        if (norm(state.notepadLastNotePath).startsWith(oldPrefix)) {
          const suffix = state.notepadLastNotePath.slice(item.path.length);
          state.notepadLastNotePath = nextPath + suffix;
          needSaveSettings = true;
        }
      }
      if (tabsChanged) syncNoteTabs();
      if (dirBtn || folderWrap) {
        expandedFolders.add(norm(destFolder));
        state.notepadExpandedFolders = [...expandedFolders];
        needSaveSettings = true;
      }
      if (needSaveSettings) await saveNow();
      updateMainViewVisibility();
      await refreshNotepadTree();
    } catch {
      mainController?.showToast(t('notepad.moveFailed'));
    }
  });

  const openTreeContextMenu = (event: MouseEvent, target: TreeMenuTarget): void => {
    if (!ui.notepadTreeMenu) return;
    event.preventDefault();
    event.stopPropagation();

    const isRoot = !!target.isRoot;
    const { isFolder, isAlbum, path: targetPath } = target;
    treeMenuTarget = target;

    if (ui.npMenuPopout) ui.npMenuPopout.hidden = isRoot || (isFolder && !isAlbum);
    if (ui.npMenuPin) {
      ui.npMenuPin.hidden = isRoot || isFolder;
      if (!isRoot && !isFolder) {
        ui.npMenuPin.textContent = isNotePinned(targetPath) ? t('notepad.menuUnpin') : t('notepad.menuPin');
      }
    }
    if (ui.npMenuNewNote) ui.npMenuNewNote.hidden = !isFolder || isAlbum;
    if (ui.npMenuCopyToNewNote) ui.npMenuCopyToNewNote.hidden = !isFolder || isAlbum;
    if (ui.npMenuNewFolder) ui.npMenuNewFolder.hidden = !isFolder || isAlbum;
    if (ui.npMenuNewAlbum) ui.npMenuNewAlbum.hidden = !isFolder || isAlbum;
    if (ui.npMenuRename) ui.npMenuRename.hidden = isRoot;
    if (ui.npMenuDelete) ui.npMenuDelete.hidden = isRoot;

    ui.notepadTreeMenu.hidden = false;
    const rect = ui.notepadTreeMenu.getBoundingClientRect();
    const left = Math.max(8, Math.min(event.clientX, window.innerWidth - rect.width - 8));
    const top = Math.max(8, Math.min(event.clientY, window.innerHeight - rect.height - 8));
    ui.notepadTreeMenu.style.left = left + 'px';
    ui.notepadTreeMenu.style.top = top + 'px';
  };

  ui.notepadRootRow?.addEventListener('contextmenu', (event) => {
    if (!state.notepadRootDirectory) return;
    openTreeContextMenu(event, {
      path: state.notepadRootDirectory,
      name: baseName(state.notepadRootDirectory) || state.notepadRootDirectory,
      isFolder: true,
      isAlbum: false,
      isRoot: true
    });
  });

  ui.notepadTree?.addEventListener('contextmenu', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const dirBtn = target.closest<HTMLElement>('[data-np-folder]');
    const albumBtn = target.closest<HTMLElement>('[data-np-album]');
    const noteBtn = target.closest<HTMLElement>('[data-np-note]');
    const hitBtn = dirBtn || albumBtn || noteBtn;
    if (!hitBtn) {
      if (!state.notepadRootDirectory) return;
      openTreeContextMenu(event, {
        path: state.notepadRootDirectory,
        name: baseName(state.notepadRootDirectory) || state.notepadRootDirectory,
        isFolder: true,
        isAlbum: false,
        isRoot: true
      });
      return;
    }

    const isFolder = !!(dirBtn || albumBtn);
    const isAlbum = !!albumBtn;
    const targetPath = (dirBtn ? dirBtn.dataset.npFolder : (albumBtn ? albumBtn.dataset.npAlbum : noteBtn?.dataset.npNote)) || '';
    const nameEl = hitBtn.querySelector('.np-tree-name');
    openTreeContextMenu(event, {
      path: targetPath,
      name: nameEl?.textContent || '',
      isFolder,
      isAlbum,
      isRoot: false
    });
  });

  ui.npMenuPopout?.addEventListener('click', async () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (!target || (target.isFolder && !target.isAlbum)) return;
    await saveNotepadNow();
    await bridge.notepadOpenPopup(state.notepadRootDirectory, target.path);
  });

  ui.npMenuPin?.addEventListener('click', async () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (!target || target.isFolder) return;
    await togglePinNote(target.path);
  });

  ui.npMenuCopyPath?.addEventListener('click', async () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (!target || !state.notepadRootDirectory) return;
    try {
      const raw = await bridge.notepadGetCopyPath(state.notepadRootDirectory, target.path);
      const res = JSON.parse(raw || '{}') as NotepadPathResponse;
      if (!res.ok || !res.path) {
        mainController?.showToast(t('notepad.copyFailed'));
        return;
      }
      try {
        await navigator.clipboard.writeText(res.path);
      } catch {
        const ta = document.createElement('textarea');
        ta.value = res.path;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      mainController?.showToast(t('notepad.copiedPath'));
    } catch {
      mainController?.showToast(t('notepad.copyFailed'));
    }
  });

  ui.npMenuNewNote?.addEventListener('click', () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (target && target.isFolder) void createNewNoteInstant(target.path);
  });

  ui.npMenuCopyToNewNote?.addEventListener('click', () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (target && target.isFolder && !target.isAlbum) void createNewNoteFromClipboard(target.path);
  });

  ui.npMenuNewFolder?.addEventListener('click', () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (target && target.isFolder && !target.isAlbum) promptNewFolder(target.path);
  });

  ui.npMenuNewAlbum?.addEventListener('click', () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (target && target.isFolder && !target.isAlbum) promptNewAlbum(target.path);
  });

  ui.npMenuReveal?.addEventListener('click', () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (target && state.notepadRootDirectory) {
      bridge.notepadOpenFolder(state.notepadRootDirectory, target.path).then(() => {}, () => {});
    }
  });

  ui.npMenuRename?.addEventListener('click', () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (target && !target.isRoot) promptRenameTarget(target.path, target.name, target.isFolder, !!target.isAlbum);
  });

  ui.npMenuDelete?.addEventListener('click', async () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (target && !target.isRoot) await deleteTarget(target.path, target.isFolder);
  });

  ui.viewNotepad?.addEventListener('dragover', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });

  ui.viewNotepad?.addEventListener('drop', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (!state.notepadRootDirectory || !state.notepadLastNotePath) return;
    const files = event.dataTransfer ? Array.from(event.dataTransfer.files || []) : [];
    for (const file of files) {
      if (!file.type || !file.type.startsWith('image/')) continue;
      try {
        const dataUrl = await readBlobAsDataUrl(file);
        const raw = await bridge.notepadSaveImageData(state.notepadRootDirectory, state.notepadLastNotePath, dataUrl);
        const res = JSON.parse(raw || '{}') as NotepadImageResult;
        if (res.ok && res.file && res.path) {
          mainController?.insertImageBlockAtCaret(res.file, res.path);
        }
      } catch {
        // Skip unreadable files.
      }
    }
  });
}
