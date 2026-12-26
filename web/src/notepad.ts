import { t } from './i18n.js';
import { iconSvg } from './icons.js';
import { pushModal, popModal, showContextMenu } from './modal.js';
import type { ContextMenuItem } from './modal.js';
import { applyContextMenuLayout } from './context-menus.js';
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
  setLinkedPairResolver,
  handleNoteTabAction as handleNoteTabActionCore
} from './notepad/tabs.js';
import type { NoteTabActionData } from './notepad/tabs.js';
import type {
  NotepadController,
  NotepadImageResult,
  NotepadLinkActionResponse,
  NotepadLinkPair,
  NotepadLinksResponse,
  NotepadSaveResponse,
  NotepadTreeEntryItem,
  NotepadTreeFolderItem,
  NotepadTreeResponse
} from './types/notepad.js';
import type { NotepadFolderEntry, NotepadFolderListResponse } from './types/bridge.js';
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
  batchItems?: SelectedTreeEntry[];
}

interface SelectedTreeEntry {
  path: string;
  isFolder: boolean;
  isAlbum: boolean;
}

interface DraggedTreeItem {
  path: string;
  isFolder: boolean;
  isAlbum: boolean;
  isPinned: boolean;
  parentKey: string;
  batchItems?: SelectedTreeEntry[];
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
  __viewerNotepadDragging?: boolean;
};

const notepadHooks = hooks as NotepadAppHooks;
const notepadWindow = window as NotepadWindow;

let mainController: NotepadController | null = null;
let secondaryController: NotepadController | null = null;
let activeLeftNotePath = '';
let activeRightNotePath = '';
const noteLinksMap = new Map<string, NotepadLinkPair>();
const expandedFolders = new Set<string>();
const selectedTreeItems = new Map<string, SelectedTreeEntry>();
let treeSelectionAnchor = '';
let treeMenuTarget: TreeMenuTarget | null = null;

function norm(p: string | null | undefined): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function normParent(p: string | null | undefined): string {
  const n = norm(p);
  const idx = n.lastIndexOf('/');
  return idx > 0 ? n.slice(0, idx) : '';
}

function parentDirOf(p: string | null | undefined): string {
  const trimmed = String(p || '').replace(/[\\/]+$/, '');
  const idx = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  return idx > 0 ? trimmed.slice(0, idx) : '';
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

  if (state.quickNoteFolder) {
    const qnNorm = norm(state.quickNoteFolder);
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

  if (state.quickNoteFolder) {
    const qnNorm = norm(state.quickNoteFolder);
    if (qnNorm === targetNorm || qnNorm.startsWith(targetNorm + '/')) {
      state.quickNoteFolder = '';
      changed = true;
    }
  }
  return changed;
}

export function hideNotepadTreeMenu(): void {
  if (!ui.notepadTreeMenu) return;
  ui.notepadTreeMenu.hidden = true;
  treeMenuTarget = null;
}

function getLinkedPair(notePath: string | null | undefined): NotepadLinkPair | null {
  const key = norm(notePath);
  if (!key) return null;
  return noteLinksMap.get(key) || null;
}

function getLinkedPeer(notePath: string | null | undefined): string {
  const pair = getLinkedPair(notePath);
  if (!pair || !notePath) return '';
  return samePath(pair.left, notePath) ? pair.right : pair.left;
}

async function refreshNoteLinks(): Promise<void> {
  noteLinksMap.clear();
  if (!state.notepadRootDirectory) return;
  try {
    const raw = await bridge.notepadGetLinks(state.notepadRootDirectory);
    const res = JSON.parse(raw || '{}') as NotepadLinksResponse;
    if (res.ok && Array.isArray(res.pairs)) {
      for (const pair of res.pairs) {
        if (!pair?.left || !pair?.right) continue;
        noteLinksMap.set(norm(pair.left), pair);
        noteLinksMap.set(norm(pair.right), pair);
      }
    }
  } catch {
    // Ignore link load failure.
  }
}

export function updateMainViewVisibility(): void {
  const hasRoot = !!state.notepadRootDirectory;
  const hasNote = hasRoot && !!state.notepadLastNotePath;
  const leftPath = hasNote ? (activeLeftNotePath || state.notepadLastNotePath) : '';
  const rightPath = hasNote ? activeRightNotePath : '';
  const isSplit = hasNote && !!rightPath;

  if (ui.notepadSetup) ui.notepadSetup.hidden = hasRoot;
  if (ui.notepadEmptyPick) ui.notepadEmptyPick.hidden = !hasRoot || hasNote;
  if (ui.notepadScroll) ui.notepadScroll.hidden = !hasNote;
  if (ui.notepadSecondaryPane) ui.notepadSecondaryPane.hidden = !isSplit;
  ui.viewNotepad?.classList.toggle('is-linked-split', isSplit);

  if (ui.notepadTitle) {
    if (hasNote && leftPath) {
      const stem = baseName(leftPath).replace(/\.txt$/i, '');
      ui.notepadTitle.value = stem;
      ui.notepadTitle.disabled = false;
    } else {
      ui.notepadTitle.value = t('notepad.titlePlaceholder');
      ui.notepadTitle.disabled = true;
    }
  }

  if (ui.notepadTitleRight) {
    if (isSplit && rightPath) {
      ui.notepadTitleRight.value = baseName(rightPath).replace(/\.txt$/i, '');
      ui.notepadTitleRight.disabled = false;
    } else {
      ui.notepadTitleRight.value = '';
      ui.notepadTitleRight.disabled = true;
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

const TREE_CHEVRON_SVG = iconSvg('chevron-right-sm', { size: 12, className: 'np-chevron-svg' });
const TREE_PIN_SVG = iconSvg('pin', { size: 11, className: 'np-pin-svg' });
const TREE_ALBUM_SVG = iconSvg('album', { size: 13, className: 'np-album-svg' });
const TREE_LINK_SVG = iconSvg('link', { size: 12, className: 'np-link-svg' });

function renderNoteRowHtml(n: NotepadTreeEntryItem, parentDir: string, pinned: boolean): string {
  const active = state.view === 'notepad' && (
    samePath(state.notepadLastNotePath, n.path)
    || (!!activeLeftNotePath && samePath(activeLeftNotePath, n.path))
    || (!!activeRightNotePath && samePath(activeRightNotePath, n.path))
  );
  const pinnedClass = pinned ? ' is-pinned' : '';
  const pinnedAttr = pinned ? ' data-np-pinned="1"' : '';
  const pinIcon = pinned ? `<span class="np-tree-pin" aria-hidden="true">${TREE_PIN_SVG}</span>` : '';
  const peerPath = getLinkedPeer(n.path);
  const leading = peerPath
    ? `<span class="np-tree-chevron np-tree-link-badge" data-np-link-peer="${esc(peerPath)}" title="${esc(t('notepad.jumpLinkedPeerTitle'))}">${TREE_LINK_SVG}</span>`
    : '<span class="np-tree-chevron np-tree-chevron-spacer" aria-hidden="true"></span>';
  return `<button type="button" class="np-tree-row np-tree-note-btn${active ? ' active' : ''}${pinnedClass}" draggable="true" data-np-note="${esc(n.path)}" data-np-parent="${esc(parentDir)}"${pinnedAttr} title="${esc(n.path)}">
      ${leading}
      <span class="np-tree-name">${esc(n.name)}</span>
      <span class="np-tree-drop-link-icon" aria-hidden="true">${TREE_LINK_SVG}</span>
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

function getRowMeta(row: HTMLElement | null): SelectedTreeEntry | null {
  if (!row) return null;
  if (row.dataset.npFolder) return { path: row.dataset.npFolder, isFolder: true, isAlbum: false };
  if (row.dataset.npAlbum) return { path: row.dataset.npAlbum, isFolder: true, isAlbum: true };
  if (row.dataset.npNote) return { path: row.dataset.npNote, isFolder: false, isAlbum: false };
  return null;
}

function getVisibleTreeRows(): HTMLElement[] {
  if (!ui.notepadTree) return [];
  const rows: HTMLElement[] = [];
  for (const row of ui.notepadTree.querySelectorAll<HTMLElement>('.np-tree-row')) {
    let cur: HTMLElement | null = row.parentElement;
    let visible = true;
    while (cur && cur !== ui.notepadTree) {
      if (cur.hidden) {
        visible = false;
        break;
      }
      cur = cur.parentElement;
    }
    if (visible) rows.push(row);
  }
  return rows;
}

function syncTreeSelectionUi(): void {
  if (!ui.notepadTree) return;
  for (const row of ui.notepadTree.querySelectorAll<HTMLElement>('.np-tree-row')) {
    const meta = getRowMeta(row);
    const selected = !!(meta && selectedTreeItems.has(norm(meta.path)));
    row.classList.toggle('is-selected', selected);
  }
}

function clearTreeSelection(): void {
  if (selectedTreeItems.size === 0) return;
  selectedTreeItems.clear();
  syncTreeSelectionUi();
}

function pruneTreeSelection(): void {
  if (!ui.notepadTree || selectedTreeItems.size === 0) return;
  const existing = new Set<string>();
  for (const row of ui.notepadTree.querySelectorAll<HTMLElement>('.np-tree-row')) {
    const meta = getRowMeta(row);
    if (meta) existing.add(norm(meta.path));
  }
  for (const key of [...selectedTreeItems.keys()]) {
    if (!existing.has(key)) selectedTreeItems.delete(key);
  }
  if (treeSelectionAnchor && !existing.has(treeSelectionAnchor)) {
    treeSelectionAnchor = '';
  }
  syncTreeSelectionUi();
}

function filterTopLevelTreeEntries(entries: SelectedTreeEntry[]): SelectedTreeEntry[] {
  const folderNorms = entries
    .filter((e) => e.isFolder && !e.isAlbum)
    .map((e) => norm(e.path));
  return entries.filter((entry) => {
    const n = norm(entry.path);
    return !folderNorms.some((fn) => fn !== n && n.startsWith(fn + '/'));
  });
}

export async function refreshNotepadTree(): Promise<void> {
  if (!ui.notepadTree) return;
  const scroller = ui.sideScroll || document.getElementById('sideScroll');
  const prevScrollTop = scroller ? scroller.scrollTop : 0;
  if (!state.notepadRootDirectory) {
    noteLinksMap.clear();
    selectedTreeItems.clear();
    treeSelectionAnchor = '';
    ui.notepadTree.innerHTML = `<p class="side-empty">${esc(t('notepad.noRoot'))}</p>`;
    return;
  }
  await refreshNoteLinks();
  const staging = document.createElement('div');
  await loadTreeChildren('', staging, 0);
  ui.notepadTree.replaceChildren(...staging.childNodes);
  pruneTreeSelection();
  if (scroller) {
    scroller.scrollTop = prevScrollTop;
    requestAnimationFrame(() => {
      scroller.scrollTop = prevScrollTop;
    });
  }
}

function isActiveNotePath(candidate: string | null | undefined): boolean {
  if (!candidate || state.view !== 'notepad') return false;
  return samePath(candidate, state.notepadLastNotePath)
    || (!!activeLeftNotePath && samePath(candidate, activeLeftNotePath))
    || (!!activeRightNotePath && samePath(candidate, activeRightNotePath));
}

function markActiveNoteInTree(): void {
  if (!ui.notepadTree) return;
  for (const btn of ui.notepadTree.querySelectorAll<HTMLElement>('.np-tree-note-btn')) {
    btn.classList.toggle('active', isActiveNotePath(btn.dataset.npNote));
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
    btn.classList.toggle('active', isActiveNotePath(btn.dataset.npNote));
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
      activeLeftNotePath = '';
      activeRightNotePath = '';
      if (mainController) await mainController.loadNote('', '');
      if (secondaryController) await secondaryController.loadNote('', '');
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
  await saveNotepadNow();

  const pair = getLinkedPair(notePath);
  const nextLeft = pair ? pair.left : notePath;
  const nextRight = pair ? pair.right : '';
  const canonicalPath = pair ? pair.left : notePath;

  state.notepadLastNotePath = canonicalPath;
  activeLeftNotePath = nextLeft;
  activeRightNotePath = nextRight;

  ensureNoteTab(canonicalPath);
  void saveNow();
  updateMainViewVisibility();
  markActiveNoteInTree();
  syncNoteTabs();

  const leftRes = await mainController.loadNote(state.notepadRootDirectory, nextLeft);
  if (!leftRes.ok && leftRes.reason === 'missing-note') {
    pruneNoteTabsOnDelete(nextLeft, false);
    if (samePath(state.notepadLastNotePath, nextLeft)) {
      state.notepadLastNotePath = '';
    }
    activeLeftNotePath = '';
    activeRightNotePath = '';
    await secondaryController?.loadNote('', '');
    void saveNow();
    updateMainViewVisibility();
    syncNoteTabs();
    await refreshNotepadTree();
    return;
  }

  if (nextRight && secondaryController) {
    const rightRes = await secondaryController.loadNote(state.notepadRootDirectory, nextRight);
    if (!rightRes.ok && rightRes.reason === 'missing-note') {
      activeRightNotePath = '';
      await secondaryController.loadNote('', '');
      updateMainViewVisibility();
      await refreshNotepadTree();
    }
  } else if (secondaryController) {
    await secondaryController.loadNote('', '');
  }
}

async function pickWorkspaceFolder(): Promise<void> {
  const chosen = await bridge.pickSingleFolder(t('notepad.pickFolderTitle'));
  if (!chosen) return;
  await saveNotepadNow();
  state.notepadRootDirectory = chosen;
  state.notepadLastNotePath = '';
  activeLeftNotePath = '';
  activeRightNotePath = '';
  noteLinksMap.clear();
  state.quickNoteFolder = '';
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

async function createNewLinkedNote(baseNotePath: string): Promise<void> {
  if (!state.notepadRootDirectory || !baseNotePath) return;
  const targetDir = parentDirOf(baseNotePath) || state.notepadRootDirectory;
  await saveNotepadNow();
  try {
    const raw = await bridge.notepadCreateNote(state.notepadRootDirectory, targetDir, '__auto__');
    const res = JSON.parse(raw || '{}') as NotepadPathResponse;
    if (!res.ok || !res.path) {
      mainController?.showToast(t('notepad.createFailed'));
      return;
    }
    const linkRaw = await bridge.notepadLinkNotes(state.notepadRootDirectory, baseNotePath, res.path);
    const linkRes = JSON.parse(linkRaw || '{}') as NotepadLinkActionResponse;
    if (!linkRes.ok) {
      mainController?.showToast(t('notepad.createFailed'));
      return;
    }
    if (!samePath(targetDir, state.notepadRootDirectory)) {
      expandedFolders.add(norm(targetDir));
      syncExpandedFoldersToState();
    }
    await refreshNotepadTree();
    hooks.showView('notepad');
    await openNote(baseNotePath);
    if (ui.notepadTitleRight && !ui.notepadTitleRight.disabled) {
      ui.notepadTitleRight.focus();
      ui.notepadTitleRight.select();
    }
  } catch {
    mainController?.showToast(t('notepad.createFailed'));
  }
}

async function unlinkNoteAndRefresh(targetPath: string): Promise<void> {
  if (!state.notepadRootDirectory || !targetPath) return;
  await saveNotepadNow();
  try {
    const raw = await bridge.notepadUnlinkNote(state.notepadRootDirectory, targetPath);
    const res = JSON.parse(raw || '{}') as NotepadLinkActionResponse;
    if (!res.ok) return;
    await refreshNotepadTree();
    if (
      state.notepadLastNotePath
      && (samePath(activeLeftNotePath, targetPath) || samePath(activeRightNotePath, targetPath))
    ) {
      await openNote(state.notepadLastNotePath);
    } else {
      syncNoteTabs();
    }
    if (res.removed) {
      mainController?.showToast(t('notepad.unlinkedToast'));
    }
  } catch {
    // Ignore unlink failure.
  }
}

async function commitPaneTitleRename(side: 'left' | 'right'): Promise<void> {
  const inputEl = side === 'left' ? ui.notepadTitle : ui.notepadTitleRight;
  const targetPath = side === 'left'
    ? (activeLeftNotePath || state.notepadLastNotePath)
    : activeRightNotePath;
  const ctrl = side === 'left' ? mainController : secondaryController;
  if (!inputEl || inputEl.disabled || !state.notepadRootDirectory || !targetPath) return;

  const currentName = baseName(targetPath).replace(/\.txt$/i, '');
  const nextName = inputEl.value.trim();
  if (!nextName || nextName === currentName) {
    inputEl.value = currentName;
    return;
  }
  await saveNotepadNow();
  try {
    const raw = await bridge.notepadRenameItem(state.notepadRootDirectory, targetPath, nextName);
    const res = JSON.parse(raw || '{}') as NotepadPathResponse;
    if (res.ok && res.path) {
      rewriteTreeMetadataOnRename(targetPath, res.path, false);
      rewriteNoteTabsOnRename(targetPath, res.path, false);
      if (samePath(state.notepadLastNotePath, targetPath)) {
        state.notepadLastNotePath = res.path;
      }
      if (side === 'left') activeLeftNotePath = res.path;
      else activeRightNotePath = res.path;
      await saveNow();
      await refreshNotepadTree();
      updateMainViewVisibility();
      syncNoteTabs();
      await ctrl?.loadNote(state.notepadRootDirectory, res.path);
    } else {
      inputEl.value = currentName;
      mainController?.showToast(res.reason === 'exists' ? t('notepad.renameExists') : t('tags.renameFailed'));
    }
  } catch {
    inputEl.value = currentName;
  }
}

export function promptNewNoteInCurrentFolder(): void {
  if (!state.notepadRootDirectory || !state.notepadLastNotePath) return;
  const targetDir = parentDirOf(state.notepadLastNotePath) || state.notepadRootDirectory;
  openInputModal({
    title: t('notepad.newNoteTitle'),
    placeholder: t('notepad.newNotePlaceholder'),
    confirmText: t('pictures.create'),
    onSubmit: async (value: string) => {
      const raw = await bridge.notepadCreateNote(state.notepadRootDirectory, targetDir, value);
      const res = JSON.parse(raw || '{}') as NotepadPathResponse;
      if (!res.ok || !res.path) {
        if (res.reason === 'exists') return t('notepad.noteExists');
        return t('notepad.noteInvalid');
      }
      if (!samePath(targetDir, state.notepadRootDirectory)) {
        expandedFolders.add(norm(targetDir));
        syncExpandedFoldersToState();
      }
      await refreshNotepadTree();
      hooks.showView('notepad');
      await openNote(res.path);
      mainController?.focusEnd();
      return '';
    }
  });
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
      if (samePath(activeLeftNotePath, targetPath) || samePath(activeRightNotePath, targetPath) || samePath(state.notepadLastNotePath, targetPath)) {
        await saveNotepadNow();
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
      const mapActivePath = (cur: string): string => {
        if (!cur) return '';
        if (!isFolder && samePath(cur, targetPath)) return nextPath;
        if (isFolder && norm(cur).startsWith(norm(targetPath) + '/')) return nextPath + cur.slice(targetPath.length);
        return cur;
      };
      const prevLeft = activeLeftNotePath;
      const prevRight = activeRightNotePath;
      activeLeftNotePath = mapActivePath(activeLeftNotePath);
      activeRightNotePath = mapActivePath(activeRightNotePath);
      if (!isFolder && samePath(state.notepadLastNotePath, targetPath)) {
        state.notepadLastNotePath = nextPath;
        await saveNow();
      } else if (isFolder && state.notepadLastNotePath && norm(state.notepadLastNotePath).startsWith(norm(targetPath) + '/')) {
        state.notepadLastNotePath = nextPath + state.notepadLastNotePath.slice(targetPath.length);
        await saveNow();
      } else if (metaChanged || tabsChanged) {
        await saveNow();
      }
      await refreshNotepadTree();
      if (activeLeftNotePath && !samePath(prevLeft, activeLeftNotePath)) {
        await mainController?.loadNote(state.notepadRootDirectory, activeLeftNotePath);
      }
      if (activeRightNotePath && !samePath(prevRight, activeRightNotePath)) {
        await secondaryController?.loadNote(state.notepadRootDirectory, activeRightNotePath);
      }
      updateMainViewVisibility();
      syncNoteTabs();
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
  const matchesDeleted = (p: string): boolean =>
    !!p && ((!isFolder && samePath(p, targetPath)) || (isFolder && norm(p).startsWith(norm(targetPath) + '/')));

  const deletedLast = matchesDeleted(state.notepadLastNotePath);
  const deletedLeft = matchesDeleted(activeLeftNotePath);
  const deletedRight = matchesDeleted(activeRightNotePath);

  await refreshNotepadTree();

  if (deletedLast) {
    state.notepadLastNotePath = '';
    activeLeftNotePath = '';
    activeRightNotePath = '';
    await saveNow();
    if (mainController) await mainController.loadNote('', '');
    if (secondaryController) await secondaryController.loadNote('', '');
  } else if (deletedLeft || deletedRight) {
    if (metaChanged || tabsChanged) await saveNow();
    await openNote(state.notepadLastNotePath);
  } else if (metaChanged || tabsChanged) {
    await saveNow();
  }
  updateMainViewVisibility();
  syncNoteTabs();
}

async function deleteTargetsBatch(entries: SelectedTreeEntry[]): Promise<void> {
  if (!state.notepadRootDirectory || entries.length === 0) return;
  const targets = filterTopLevelTreeEntries(entries);
  if (targets.length === 0) return;
  await saveNotepadNow();

  let metaChanged = false;
  let tabsChanged = false;
  let deletedLast = false;
  let deletedLeftOrRight = false;
  let deletedAlbum = false;

  for (const target of targets) {
    const raw = await bridge.notepadDeleteItem(state.notepadRootDirectory, target.path);
    const res = JSON.parse(raw || '{}') as NotepadPathResponse;
    if (!res.ok) continue;

    if (pruneTreeMetadataOnDelete(target.path, target.isFolder)) metaChanged = true;
    if (pruneNoteTabsOnDelete(target.path, target.isFolder)) tabsChanged = true;
    if (samePath(state.albumPath, target.path) || (target.isFolder && norm(state.albumPath).startsWith(norm(target.path) + '/'))) {
      deletedAlbum = true;
    }

    const matchesDeleted = (p: string): boolean =>
      !!p && ((!target.isFolder && samePath(p, target.path)) || (target.isFolder && norm(p).startsWith(norm(target.path) + '/')));

    if (matchesDeleted(state.notepadLastNotePath)) deletedLast = true;
    if (matchesDeleted(activeLeftNotePath) || matchesDeleted(activeRightNotePath)) deletedLeftOrRight = true;
  }

  clearTreeSelection();
  if (deletedAlbum) {
    state.albumPath = '';
    if (state.view === 'pictures') hooks.showView('notepad');
  }

  await refreshNotepadTree();

  if (deletedLast) {
    state.notepadLastNotePath = '';
    activeLeftNotePath = '';
    activeRightNotePath = '';
    await saveNow();
    if (mainController) await mainController.loadNote('', '');
    if (secondaryController) await secondaryController.loadNote('', '');
  } else if (deletedLeftOrRight) {
    if (metaChanged || tabsChanged) await saveNow();
    if (state.notepadLastNotePath) await openNote(state.notepadLastNotePath);
  } else if (metaChanged || tabsChanged) {
    await saveNow();
  }
  updateMainViewVisibility();
  syncNoteTabs();
}

export async function initNotepadView(options: { skipAutoOpen?: boolean } = {}): Promise<void> {
  hydrateExpandedFoldersFromState();
  updateMainViewVisibility();
  await refreshNotepadTree();
  if (!options.skipAutoOpen && state.notepadRootDirectory && state.notepadLastNotePath && mainController) {
    const st = mainController.getState();
    const expectedPair = getLinkedPair(state.notepadLastNotePath);
    const expectedLeft = expectedPair ? expectedPair.left : state.notepadLastNotePath;
    const expectedRight = expectedPair ? expectedPair.right : '';
    const rightSt = secondaryController?.getState();
    const needReload = !st.loaded
      || !samePath(st.notePath, expectedLeft)
      || (!!expectedRight && (!rightSt?.loaded || !samePath(rightSt.notePath, expectedRight)))
      || (!expectedRight && !!activeRightNotePath);
    if (needReload) {
      await openNote(state.notepadLastNotePath);
    }
  }
  if (!options.skipAutoOpen) {
    syncNoteTabs();
  }
}

export async function saveNotepadNow(): Promise<void> {
  if (mainController) await mainController.saveNowAsync();
  if (secondaryController) await secondaryController.saveNowAsync();
}

export async function onExternalNoteChange(data: ExternalNoteChangeData | null | undefined): Promise<void> {
  if (!data || !data.notePath) return;
  if (data.sourceWindowId === windowId) return;
  if (mainController) {
    const st = mainController.getState();
    if (st.rootDir && st.notePath && samePath(st.notePath, data.notePath) && !st.dirty) {
      await mainController.loadNote(st.rootDir, st.notePath);
    }
  }
  if (secondaryController) {
    const st = secondaryController.getState();
    if (st.rootDir && st.notePath && samePath(st.notePath, data.notePath) && !st.dirty) {
      await secondaryController.loadNote(st.rootDir, st.notePath);
    }
  }
  await notepadHooks.onExternalLightboxNoteChange?.(data);
}

export async function onExternalTreeChange(): Promise<void> {
  if (!state.notepadRootDirectory) return;
  await refreshNotepadTree();
  if (state.notepadLastNotePath && mainController) {
    const pair = getLinkedPair(state.notepadLastNotePath);
    const expectedLeft = pair ? pair.left : state.notepadLastNotePath;
    const expectedRight = pair ? pair.right : '';
    if (!samePath(activeLeftNotePath, expectedLeft) || !samePath(activeRightNotePath, expectedRight)) {
      await openNote(state.notepadLastNotePath);
    }
  }
}

export function bindNotepadEvents(): void {
  if (!ui.notepadEditor) return;

  setLinkedPairResolver(getLinkedPair);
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

  if (ui.notepadEditorRight) {
    secondaryController = createNotepadController({
      editor: ui.notepadEditorRight,
      tail: ui.notepadTailRight,
      statusEl: ui.notepadStatusRight,
      toastEl: ui.notepadToast,
      sourceWindowId: windowId,
      onSaved: (res: NotepadSaveResponse) => {
        if (res && res.frontmatterAdded) {
          void refreshNotepadTree();
        }
      }
    });
    secondaryController.bind();
  }

  ui.notepadUnlinkBtn?.addEventListener('click', () => {
    const target = activeLeftNotePath || state.notepadLastNotePath;
    if (target) void unlinkNoteAndRefresh(target);
  });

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
    await commitPaneTitleRename('left');
    if (focusAfter && (activeLeftNotePath || state.notepadLastNotePath)) {
      mainController?.focusEnd();
    }
  });

  let titleRightEnterPending = false;
  ui.notepadTitleRight?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      titleRightEnterPending = true;
      ui.notepadTitleRight.blur();
    } else if (event.key === 'Escape') {
      titleRightEnterPending = false;
      updateMainViewVisibility();
      ui.notepadTitleRight.blur();
    }
  });
  ui.notepadTitleRight?.addEventListener('blur', async () => {
    const focusAfter = titleRightEnterPending;
    titleRightEnterPending = false;
    await commitPaneTitleRename('right');
    if (focusAfter && activeRightNotePath) {
      secondaryController?.focusEnd();
    }
  });

  const clearLinkPeerHover = (): void => {
    if (!ui.notepadTree) return;
    for (const el of ui.notepadTree.querySelectorAll('.is-link-peer-hover')) {
      el.classList.remove('is-link-peer-hover');
    }
  };

  const findVisibleTreeNoteRow = (targetPath: string): HTMLElement | null => {
    if (!ui.notepadTree || !targetPath) return null;
    for (const row of ui.notepadTree.querySelectorAll<HTMLElement>('[data-np-note]')) {
      if (!samePath(row.dataset.npNote, targetPath)) continue;
      let cur: HTMLElement | null = row.parentElement;
      let visible = true;
      while (cur && cur !== ui.notepadTree) {
        if (cur.hidden) {
          visible = false;
          break;
        }
        cur = cur.parentElement;
      }
      if (visible) return row;
    }
    return null;
  };

  const jumpToLinkedPeerInTree = async (peerPath: string): Promise<void> => {
    if (!state.notepadRootDirectory || !ui.notepadTree || !peerPath) return;
    expandAncestorsOfPath(peerPath);
    await refreshNotepadTree();
    let found: HTMLElement | null = null;
    for (const row of ui.notepadTree.querySelectorAll<HTMLElement>('[data-np-note]')) {
      if (samePath(row.dataset.npNote, peerPath)) {
        found = row;
        break;
      }
    }
    if (found) {
      found.scrollIntoView({ block: 'center', behavior: 'smooth' });
      found.classList.remove('is-link-located');
      void found.offsetWidth;
      found.classList.add('is-link-located');
      window.setTimeout(() => found?.classList.remove('is-link-located'), 1100);
    }
  };

  ui.notepadTree?.addEventListener('mouseover', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const badge = target?.closest<HTMLElement>('.np-tree-link-badge');
    if (!badge) return;
    clearLinkPeerHover();
    const peerPath = badge.dataset.npLinkPeer || '';
    const selfRow = badge.closest<HTMLElement>('.np-tree-note-btn');
    const peerRow = findVisibleTreeNoteRow(peerPath);
    if (selfRow && peerRow) {
      selfRow.classList.add('is-link-peer-hover');
      peerRow.classList.add('is-link-peer-hover');
    }
  });

  ui.notepadTree?.addEventListener('mouseout', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const badge = target?.closest<HTMLElement>('.np-tree-link-badge');
    if (!badge) return;
    const related = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (related && badge.contains(related)) return;
    clearLinkPeerHover();
  });

  ui.notepadTree?.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const linkBadge = target.closest<HTMLElement>('.np-tree-link-badge');
    if (linkBadge) {
      event.preventDefault();
      event.stopPropagation();
      const peerPath = linkBadge.dataset.npLinkPeer || '';
      if (peerPath) await jumpToLinkedPeerInTree(peerPath);
      return;
    }

    const rowEl = target.closest<HTMLElement>('.np-tree-row');
    if (!rowEl) {
      clearTreeSelection();
      return;
    }

    const meta = getRowMeta(rowEl);
    if (meta && (event.ctrlKey || event.metaKey || event.shiftKey)) {
      event.preventDefault();
      event.stopPropagation();
      const clickedKey = norm(meta.path);
      if (event.shiftKey) {
        const visible = getVisibleTreeRows();
        const clickedIdx = visible.indexOf(rowEl);
        let anchorIdx = treeSelectionAnchor
          ? visible.findIndex((r) => {
              const m = getRowMeta(r);
              return !!m && norm(m.path) === treeSelectionAnchor;
            })
          : -1;
        if (anchorIdx < 0) {
          anchorIdx = visible.findIndex((r) => r.classList.contains('active'));
        }
        if (anchorIdx < 0) anchorIdx = clickedIdx;
        if (!event.ctrlKey && !event.metaKey) selectedTreeItems.clear();
        if (clickedIdx >= 0 && anchorIdx >= 0) {
          const start = Math.min(anchorIdx, clickedIdx);
          const end = Math.max(anchorIdx, clickedIdx);
          for (let i = start; i <= end; i++) {
            const m = getRowMeta(visible[i]);
            if (m) selectedTreeItems.set(norm(m.path), m);
          }
          if (!treeSelectionAnchor) {
            const anchorMeta = getRowMeta(visible[anchorIdx]);
            if (anchorMeta) treeSelectionAnchor = norm(anchorMeta.path);
          }
        }
      } else {
        if (selectedTreeItems.has(clickedKey)) {
          selectedTreeItems.delete(clickedKey);
        } else {
          selectedTreeItems.set(clickedKey, meta);
          treeSelectionAnchor = clickedKey;
        }
      }
      syncTreeSelectionUi();
      return;
    }

    clearTreeSelection();
    if (meta) treeSelectionAnchor = norm(meta.path);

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

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && selectedTreeItems.size > 0) {
      clearTreeSelection();
    }
  });

  let draggedTreeItem: DraggedTreeItem | null = null;
  const clearTreeDropHighlights = (): void => {
    if (!ui.notepadTree) return;
    for (const el of ui.notepadTree.querySelectorAll('.np-drop-target, .np-drop-before, .np-drop-after, .np-drop-link')) {
      el.classList.remove('np-drop-target', 'np-drop-before', 'np-drop-after', 'np-drop-link');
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
    const itemNorm = norm(itemPath);
    const batchItems = selectedTreeItems.size > 1 && selectedTreeItems.has(itemNorm)
      ? filterTopLevelTreeEntries([...selectedTreeItems.values()])
      : undefined;
    draggedTreeItem = {
      path: itemPath,
      isFolder: !!(dirBtn || albumBtn),
      isAlbum: !!albumBtn,
      isPinned: !!noteBtn?.dataset.npPinned,
      parentKey: noteBtn ? norm(noteBtn.dataset.npParent || '') : normParent(itemPath),
      batchItems
    };
    notepadWindow.__viewerNotepadDragging = true;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', draggedTreeItem.path);
    }
  });

  ui.notepadTree?.addEventListener('dragend', () => {
    draggedTreeItem = null;
    notepadWindow.__viewerNotepadDragging = false;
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

    const noteTarget = target?.closest<HTMLElement>('[data-np-note]') || null;
    if (!draggedTreeItem.batchItems && !draggedTreeItem.isFolder && noteTarget && !samePath(noteTarget.dataset.npNote, draggedTreeItem.path)) {
      const samePinnedGroup = draggedTreeItem.isPinned
        && !!noteTarget.dataset.npPinned
        && norm(noteTarget.dataset.npParent || '') === draggedTreeItem.parentKey;
      if (samePinnedGroup) {
        const rect = noteTarget.getBoundingClientRect();
        const ratio = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
        if (ratio < 0.25) {
          noteTarget.classList.add('np-drop-before');
          return;
        }
        if (ratio > 0.75) {
          noteTarget.classList.add('np-drop-after');
          return;
        }
      }
      noteTarget.classList.add('np-drop-link');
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
    notepadWindow.__viewerNotepadDragging = false;
    clearTreeDropHighlights();

    const noteTarget = target?.closest<HTMLElement>('[data-np-note]') || null;
    if (!item.batchItems && !item.isFolder && noteTarget && !samePath(noteTarget.dataset.npNote, item.path)) {
      const samePinnedGroup = item.isPinned
        && !!noteTarget.dataset.npPinned
        && norm(noteTarget.dataset.npParent || '') === item.parentKey;
      if (samePinnedGroup) {
        const rect = noteTarget.getBoundingClientRect();
        const ratio = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
        if (ratio < 0.25 || ratio > 0.75) {
          const before = ratio < 0.25;
          const list = [...getPinnedList(item.parentKey)];
          const srcNorm = norm(item.path);
          const dstNorm = norm(noteTarget.dataset.npNote);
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
      }

      const targetNotePath = noteTarget.dataset.npNote || '';
      if (targetNotePath) {
        await saveNotepadNow();
        try {
          const raw = await bridge.notepadLinkNotes(state.notepadRootDirectory, targetNotePath, item.path);
          const res = JSON.parse(raw || '{}') as NotepadLinkActionResponse;
          if (res.ok) {
            await refreshNotepadTree();
            if (
              state.notepadLastNotePath
              && (samePath(state.notepadLastNotePath, targetNotePath)
                || samePath(state.notepadLastNotePath, item.path)
                || samePath(activeLeftNotePath, targetNotePath)
                || samePath(activeLeftNotePath, item.path)
                || samePath(activeRightNotePath, targetNotePath)
                || samePath(activeRightNotePath, item.path))
            ) {
              await openNote(targetNotePath);
            } else {
              syncNoteTabs();
            }
            mainController?.showToast(t('notepad.linkedToast'));
          }
        } catch {
          // Ignore link failure.
        }
      }
      return;
    }

    const dirBtn = target?.closest<HTMLElement>('[data-np-folder]') || null;
    const folderWrap = !dirBtn ? (target?.closest<HTMLElement>('.np-tree-folder') || null) : null;
    const destFolder = (dirBtn
      ? dirBtn.dataset.npFolder
      : (folderWrap ? folderWrap.dataset.folderPath : state.notepadRootDirectory)) || state.notepadRootDirectory;

    const itemsToMove: SelectedTreeEntry[] = item.batchItems && item.batchItems.length > 0
      ? item.batchItems
      : [{ path: item.path, isFolder: item.isFolder, isAlbum: item.isAlbum }];

    await saveNotepadNow();
    let anyMoved = false;
    let needSaveSettings = false;
    let firstErrorMsg = '';

    for (const moveEntry of itemsToMove) {
      if (samePath(moveEntry.path, destFolder)) continue;
      try {
        const raw = await bridge.notepadMoveItem(state.notepadRootDirectory, moveEntry.path, destFolder);
        const res = JSON.parse(raw || '{}') as NotepadPathResponse;
        if (!res.ok) {
          if (!firstErrorMsg) {
            firstErrorMsg = res.reason === 'exists'
              ? t('notepad.moveExists')
              : res.reason === 'cannot-move-into-self'
                ? t('notepad.moveIntoSelf')
                : t('notepad.moveFailed');
          }
          continue;
        }
        if (res.unchanged || !res.path) continue;
        anyMoved = true;
        const nextPath = res.path;
        if (rewriteTreeMetadataOnMove(moveEntry.path, nextPath, moveEntry.isFolder, destFolder)) needSaveSettings = true;
        if (rewriteNoteTabsOnRename(moveEntry.path, nextPath, moveEntry.isFolder)) needSaveSettings = true;
        const mapMoved = (cur: string): string => {
          if (!cur) return '';
          if (!moveEntry.isFolder && samePath(cur, moveEntry.path)) return nextPath;
          if (moveEntry.isFolder && norm(cur).startsWith(norm(moveEntry.path) + '/')) return nextPath + cur.slice(moveEntry.path.length);
          return cur;
        };
        activeLeftNotePath = mapMoved(activeLeftNotePath);
        activeRightNotePath = mapMoved(activeRightNotePath);
        if (!moveEntry.isFolder && samePath(state.notepadLastNotePath, moveEntry.path)) {
          state.notepadLastNotePath = nextPath;
          needSaveSettings = true;
        } else if (moveEntry.isFolder && state.notepadLastNotePath) {
          const oldPrefix = norm(moveEntry.path) + '/';
          if (norm(state.notepadLastNotePath).startsWith(oldPrefix)) {
            const suffix = state.notepadLastNotePath.slice(moveEntry.path.length);
            state.notepadLastNotePath = nextPath + suffix;
            needSaveSettings = true;
          }
        }
      } catch {
        if (!firstErrorMsg) firstErrorMsg = t('notepad.moveFailed');
      }
    }

    if (anyMoved) {
      clearTreeSelection();
      if (dirBtn || folderWrap) {
        expandedFolders.add(norm(destFolder));
        state.notepadExpandedFolders = [...expandedFolders];
        needSaveSettings = true;
      }
      if (needSaveSettings) await saveNow();
      await refreshNotepadTree();
      updateMainViewVisibility();
      syncNoteTabs();
    } else if (firstErrorMsg) {
      mainController?.showToast(firstErrorMsg);
    }
  });

  const openTreeContextMenu = (event: MouseEvent, target: TreeMenuTarget): void => {
    event.preventDefault();
    event.stopPropagation();
    hooks.hideAllMenus();

    const isRoot = !!target.isRoot;
    const { isFolder, isAlbum, path: targetPath, batchItems } = target;
    const isBatch = !isRoot && Array.isArray(batchItems) && batchItems.length > 1;
    treeMenuTarget = target;

    const copyTargetPath = async (): Promise<void> => {
      if (!state.notepadRootDirectory) return;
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
    };

    const itemsById: Record<string, ContextMenuItem | null> = {};

    if (isBatch) {
      const allNotes = batchItems.every((e) => !e.isFolder && !e.isAlbum);
      if (allNotes) {
        const allPinned = batchItems.every((e) => isNotePinned(e.path));
        itemsById.pin = {
          type: 'action',
          label: allPinned ? t('notepad.menuUnpin') : t('notepad.menuPin'),
          onSelect: async () => {
            const notes = batchItems.filter((e) => !e.isFolder && !e.isAlbum);
            if (notes.length === 0) return;
            const shouldUnpin = notes.every((e) => isNotePinned(e.path));
            for (const n of notes) {
              const key = norm(n.path);
              const parentKey = normParent(n.path);
              if (!key || !parentKey) continue;
              const list = [...getPinnedList(parentKey)];
              const idx = list.indexOf(key);
              if (shouldUnpin && idx >= 0) {
                list.splice(idx, 1);
                setPinnedList(parentKey, list);
              } else if (!shouldUnpin && idx < 0) {
                list.push(key);
                setPinnedList(parentKey, list);
              }
            }
            await saveNow();
            await refreshNotepadTree();
          }
        };
      }
      itemsById.delete = {
        type: 'action',
        label: t('notepad.menuDeleteBatch', { n: batchItems.length }),
        danger: true,
        onSelect: () => deleteTargetsBatch(batchItems)
      };
    } else {
      if (!isRoot && (!isFolder || isAlbum)) {
        itemsById.popout = {
          type: 'action',
          label: t('notepad.menuPopout'),
          onSelect: async () => {
            await saveNotepadNow();
            await bridge.notepadOpenPopup(state.notepadRootDirectory, targetPath);
          }
        };
      }
      if (!isRoot && !isFolder) {
        itemsById.pin = {
          type: 'action',
          label: isNotePinned(targetPath) ? t('notepad.menuUnpin') : t('notepad.menuPin'),
          onSelect: () => togglePinNote(targetPath)
        };
        itemsById.newLinkedNote = {
          type: 'action',
          label: t('notepad.menuNewLinkedNote'),
          onSelect: () => { void createNewLinkedNote(targetPath); }
        };
        if (getLinkedPair(targetPath)) {
          itemsById.unlink = {
            type: 'action',
            label: t('notepad.menuUnlink'),
            onSelect: () => { void unlinkNoteAndRefresh(targetPath); }
          };
        }
      }
      if (isFolder && !isAlbum) {
        itemsById.newNote = {
          type: 'action',
          label: t('sidebar.newNote'),
          onSelect: () => { void createNewNoteInstant(targetPath); }
        };
        itemsById.copyToNewNote = {
          type: 'action',
          label: t('notepad.menuCopyToNewNote'),
          onSelect: () => { void createNewNoteFromClipboard(targetPath); }
        };
        itemsById.newFolder = {
          type: 'action',
          label: t('sidebar.newFolder'),
          onSelect: () => promptNewFolder(targetPath)
        };
        itemsById.newAlbum = {
          type: 'action',
          label: t('sidebar.newAlbum'),
          onSelect: () => promptNewAlbum(targetPath)
        };
      }
      if (isRoot) {
        itemsById.quickNoteFolder = {
          type: 'action',
          label: t('notepad.menuQuickNoteFolder'),
          onSelect: () => { void openQuickNoteFolderPicker(); }
        };
      }
      itemsById.copyPath = {
        type: 'action',
        label: t('notepad.menuCopyPath'),
        onSelect: () => copyTargetPath()
      };
      itemsById.reveal = {
        type: 'action',
        label: t('notepad.menuReveal'),
        onSelect: () => {
          if (state.notepadRootDirectory) {
            bridge.notepadOpenFolder(state.notepadRootDirectory, targetPath).then(() => {}, () => {});
          }
        }
      };
      if (!isRoot) {
        itemsById.rename = {
          type: 'action',
          label: t('sidebar.rename'),
          onSelect: () => promptRenameTarget(targetPath, target.name, isFolder, !!isAlbum)
        };
        itemsById.delete = {
          type: 'action',
          label: t('pictures.menuDelete'),
          danger: true,
          onSelect: () => deleteTarget(targetPath, isFolder)
        };
      }
    }

    showContextMenu(event.clientX, event.clientY, applyContextMenuLayout('notepadTree', itemsById));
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
    const targetNorm = norm(targetPath);
    const batchItems = selectedTreeItems.size > 1 && selectedTreeItems.has(targetNorm)
      ? [...selectedTreeItems.values()]
      : undefined;
    openTreeContextMenu(event, {
      path: targetPath,
      name: nameEl?.textContent || '',
      isFolder,
      isAlbum,
      isRoot: false,
      batchItems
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
    if (!target) return;
    if (target.batchItems && target.batchItems.length > 1) {
      const notes = target.batchItems.filter((e) => !e.isFolder && !e.isAlbum);
      if (notes.length === 0) return;
      const shouldUnpin = notes.every((e) => isNotePinned(e.path));
      for (const n of notes) {
        const key = norm(n.path);
        const parentKey = normParent(n.path);
        if (!key || !parentKey) continue;
        const list = [...getPinnedList(parentKey)];
        const idx = list.indexOf(key);
        if (shouldUnpin && idx >= 0) {
          list.splice(idx, 1);
          setPinnedList(parentKey, list);
        } else if (!shouldUnpin && idx < 0) {
          list.push(key);
          setPinnedList(parentKey, list);
        }
      }
      await saveNow();
      await refreshNotepadTree();
      return;
    }
    if (target.isFolder) return;
    await togglePinNote(target.path);
  });

  ui.npMenuNewLinkedNote?.addEventListener('click', () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (target && !target.isFolder) void createNewLinkedNote(target.path);
  });

  ui.npMenuUnlink?.addEventListener('click', () => {
    const target = treeMenuTarget;
    hideNotepadTreeMenu();
    if (target && !target.isFolder) void unlinkNoteAndRefresh(target.path);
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

  // Quick Note Folder Picker Modal
  const qnFolderModal = document.getElementById('quickNoteFolderModal');
  const qnFolderInput = document.getElementById('qnFolderInput') as HTMLInputElement | null;
  const qnFolderList = document.getElementById('qnFolderList');
  let qnAllFolders: NotepadFolderEntry[] = [];
  let qnFilteredFolders: NotepadFolderEntry[] = [];
  let qnActiveIdx = 0;

  const closeQuickNoteFolderPicker = (): void => {
    popModal('quick-note-folder', 'programmatic');
  };

  const renderQuickNoteFolderList = (): void => {
    if (!qnFolderList) return;
    if (qnFilteredFolders.length === 0) {
      qnFolderList.innerHTML = `<div class="palette-empty">${esc(t('notepad.quickNoteNoFolders'))}</div>`;
      return;
    }
    const currentEffective = state.quickNoteFolder || state.notepadRootDirectory;
    qnActiveIdx = Math.max(0, Math.min(qnActiveIdx, qnFilteredFolders.length - 1));
    qnFolderList.innerHTML = qnFilteredFolders.map((item, idx) => {
      const active = idx === qnActiveIdx ? ' active' : '';
      const isCurrent = samePath(item.path, currentEffective);
      const badge = isCurrent ? `<span class="palette-item-badge">${esc(t('notepad.quickNoteFolderCurrent'))}</span>` : '';
      const subText = item.depth === 0 ? t('notepad.quickNoteRootLabel') : item.relPath;
      const sub = subText ? `<span class="palette-item-sub">${esc(subText)}</span>` : '';
      const indent = item.depth > 0 && !qnFolderInput?.value.trim()
        ? `<span class="qn-folder-item-indent" style="width:${Math.min(item.depth, 6) * 14}px"></span>`
        : '';
      return `<button type="button" class="palette-item${active}" data-qn-folder-idx="${idx}">
        ${indent}
        <span class="palette-item-main">
          <span class="palette-item-title">${esc(item.name)}</span>
          ${sub}
        </span>
        ${badge}
      </button>`;
    }).join('');
    const activeEl = qnFolderList.querySelector('.palette-item.active');
    activeEl?.scrollIntoView({ block: 'nearest' });
  };

  const filterQuickNoteFolders = (): void => {
    const q = (qnFolderInput?.value || '').trim().toLowerCase();
    if (!q) {
      qnFilteredFolders = [...qnAllFolders];
    } else {
      qnFilteredFolders = qnAllFolders.filter((f) =>
        f.name.toLowerCase().includes(q) || f.relPath.toLowerCase().includes(q)
      );
    }
    qnActiveIdx = 0;
    renderQuickNoteFolderList();
  };

  const selectQuickNoteFolderAt = async (idx: number): Promise<void> => {
    const chosen = qnFilteredFolders[idx];
    if (!chosen || !state.notepadRootDirectory) return;
    state.quickNoteFolder = samePath(chosen.path, state.notepadRootDirectory) ? '' : chosen.path;
    await saveNow();
    closeQuickNoteFolderPicker();
    mainController?.showToast(t('notepad.quickNoteFolderSet', { name: chosen.name }));
  };

  const openQuickNoteFolderPicker = async (): Promise<void> => {
    if (!state.notepadRootDirectory || !qnFolderModal || !qnFolderInput || !qnFolderList) return;
    qnFolderInput.value = '';
    qnAllFolders = [];
    qnFilteredFolders = [];
    qnActiveIdx = 0;
    qnFolderModal.hidden = false;
    pushModal({
      id: 'quick-note-folder',
      element: qnFolderModal,
      onClose: () => {
        qnFolderModal.hidden = true;
      }
    });
    try {
      const raw = await bridge.notepadListAllFolders(state.notepadRootDirectory);
      const res = JSON.parse(raw || '{}') as NotepadFolderListResponse;
      qnAllFolders = res.ok && Array.isArray(res.folders) ? res.folders : [];
    } catch {
      qnAllFolders = [];
    }
    qnFilteredFolders = [...qnAllFolders];
    const currentEffective = state.quickNoteFolder || state.notepadRootDirectory;
    const curIdx = qnFilteredFolders.findIndex((f) => samePath(f.path, currentEffective));
    qnActiveIdx = curIdx >= 0 ? curIdx : 0;
    renderQuickNoteFolderList();
    qnFolderInput.focus();
  };

  qnFolderInput?.addEventListener('input', () => filterQuickNoteFolders());
  qnFolderInput?.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (qnFilteredFolders.length > 0) {
        qnActiveIdx = (qnActiveIdx + 1) % qnFilteredFolders.length;
        renderQuickNoteFolderList();
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (qnFilteredFolders.length > 0) {
        qnActiveIdx = (qnActiveIdx - 1 + qnFilteredFolders.length) % qnFilteredFolders.length;
        renderQuickNoteFolderList();
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      void selectQuickNoteFolderAt(qnActiveIdx);
    }
  });
  qnFolderList?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const btn = target?.closest<HTMLElement>('[data-qn-folder-idx]');
    if (!btn) return;
    const idx = Number(btn.dataset.qnFolderIdx);
    if (Number.isFinite(idx)) void selectQuickNoteFolderAt(idx);
  });
  qnFolderModal?.addEventListener('mousedown', (event) => {
    if (event.target === qnFolderModal) closeQuickNoteFolderPicker();
  });

  ui.npMenuQuickNoteFolder?.addEventListener('click', () => {
    hideNotepadTreeMenu();
    void openQuickNoteFolderPicker();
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
    if (!target || target.isRoot) return;
    if (target.batchItems && target.batchItems.length > 1) {
      await deleteTargetsBatch(target.batchItems);
      return;
    }
    await deleteTarget(target.path, target.isFolder);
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
    const dropTargetEl = event.target instanceof Element ? event.target : null;
    const inRightPane = !ui.notepadSecondaryPane?.hidden
      && !!activeRightNotePath
      && !!dropTargetEl?.closest('#notepadSecondaryPane');
    const targetNotePath = inRightPane ? activeRightNotePath : (activeLeftNotePath || state.notepadLastNotePath);
    const targetController = inRightPane ? secondaryController : mainController;
    if (!targetNotePath || !targetController) return;
    const files = event.dataTransfer ? Array.from(event.dataTransfer.files || []) : [];
    for (const file of files) {
      if (!file.type || !file.type.startsWith('image/')) continue;
      try {
        const dataUrl = await readBlobAsDataUrl(file);
        const raw = await bridge.notepadSaveImageData(state.notepadRootDirectory, targetNotePath, dataUrl);
        const res = JSON.parse(raw || '{}') as NotepadImageResult;
        if (res.ok && res.file && res.path) {
          targetController.insertImageBlockAtCaret(res.file, res.path);
        }
      } catch {
        // Skip unreadable files.
      }
    }
  });
}
