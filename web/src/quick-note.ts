import { loadStrings, applyI18n, t } from './i18n.js';
import { iconSvg } from './icons.js';
import { bindContextMenu, showContextMenu, hideContextMenu, isContextMenuOpen } from './modal.js';
import { bridge, samePath, baseName, esc } from './state.js';
import { createNotepadController } from './notepad/editor.js';
import { readBlobAsDataUrl } from './notepad/utils.js';
import { loadAndApplyThemes, applyThemeObject } from './theme.js';
import { loadKeybindings, matchesKeybinding } from './keybindings.js';
import type { ThemeDefinition } from './types/bridge.js';
import type { NotepadImageResult, NotepadTreeEntryItem, NotepadTreeResponse } from './types/notepad.js';

interface QuickNoteSettings {
  notepadRootDirectory?: string;
  quickNoteFolder?: string;
  quickNoteLastNotePath?: string;
  notepadPinnedNotes?: Record<string, string[]>;
}

interface PathResponse {
  ok?: boolean;
  path?: string;
  name?: string;
  reason?: string;
}

const params = new URLSearchParams(window.location.search);
const windowId = params.get('windowId') || 'quick-note';

const topbar = document.getElementById('qnTopbar');
const titleBtn = document.getElementById('qnTitleBtn') as HTMLButtonElement | null;
const titleInput = document.getElementById('qnTitleInput') as HTMLInputElement | null;
const emptyEl = document.getElementById('qnEmpty');
const scrollEl = document.getElementById('qnScroll');
const editor = document.getElementById('qnEditor')!;
const tail = document.getElementById('qnTail');
const switcherEl = document.getElementById('qnSwitcher');
const switcherListEl = document.getElementById('qnSwitcherList');
const toastEl = document.getElementById('qnToast');

let rootDir = '';
let folderPath = '';
let notePath = '';
let folderNotes: NotepadTreeEntryItem[] = [];
let pinnedNotesMap: Record<string, string[]> = {};
let mruPaths: string[] = [];

let isRenaming = false;
let renameCancelled = false;
let switcherOpen = false;
let switcherItems: NotepadTreeEntryItem[] = [];
let switcherIndex = 0;

function norm(p: string | null | undefined): string {
  return String(p || '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function noteDisplayName(p: string): string {
  return p ? baseName(p).replace(/\.txt$/i, '') : '';
}

function getPinnedList(dir: string): string[] {
  const key = norm(dir);
  if (!key || !pinnedNotesMap || typeof pinnedNotesMap !== 'object') return [];
  const raw = pinnedNotesMap[key];
  return Array.isArray(raw) ? raw.map(norm).filter(Boolean) : [];
}

function postHostMessage(payload: Record<string, unknown>): void {
  try {
    window.chrome?.webview?.postMessage(JSON.stringify(payload));
  } catch {
    // Ignore when WebView2 messaging is unavailable.
  }
}

const controller = createNotepadController({
  editor,
  tail,
  toastEl,
  sourceWindowId: windowId
});

function syncTitleUi(): void {
  if (!titleBtn) return;
  if (!notePath) {
    titleBtn.hidden = true;
    titleBtn.textContent = '';
    return;
  }
  const name = noteDisplayName(notePath);
  titleBtn.textContent = name;
  titleBtn.title = name;
  if (!isRenaming) {
    titleBtn.hidden = false;
  }
}

function setEmptyState(isEmpty: boolean): void {
  if (emptyEl) emptyEl.hidden = !isEmpty;
  if (scrollEl) scrollEl.hidden = isEmpty;
  if (isEmpty && titleBtn) titleBtn.hidden = true;
}

function touchMru(targetPath: string): void {
  if (!targetPath) return;
  const key = norm(targetPath);
  mruPaths = [targetPath, ...mruPaths.filter((p) => norm(p) !== key)];
}

async function saveQuickNoteLastPath(targetPath: string): Promise<void> {
  try {
    await bridge.saveSettings(JSON.stringify({ quickNoteLastNotePath: targetPath }));
  } catch {
    // Ignore persistence error.
  }
}

async function loadRawSettings(): Promise<QuickNoteSettings> {
  try {
    const raw: unknown = await bridge.loadSettings();
    if (typeof raw === 'string' && raw) return JSON.parse(raw) as QuickNoteSettings;
    if (raw && typeof raw === 'object') return raw as QuickNoteSettings;
  } catch {
    // Ignore parse error.
  }
  return {};
}

function sortByNewest(notes: NotepadTreeEntryItem[]): NotepadTreeEntryItem[] {
  return [...notes].sort((a, b) => {
    const updDiff = (b.updatedAt || 0) - (a.updatedAt || 0);
    if (updDiff !== 0) return updDiff;
    const creDiff = (b.createdAt || 0) - (a.createdAt || 0);
    if (creDiff !== 0) return creDiff;
    return a.name.localeCompare(b.name);
  });
}

function pickPreferredNote(
  notes: NotepadTreeEntryItem[],
  dir: string,
  lastPath: string
): NotepadTreeEntryItem | null {
  if (notes.length === 0) return null;

  if (lastPath) {
    const hit = notes.find((n) => samePath(n.path, lastPath));
    if (hit) return hit;
  }

  const pinnedList = getPinnedList(dir);
  for (const pinnedKey of pinnedList) {
    const hit = notes.find((n) => norm(n.path) === pinnedKey);
    if (hit) return hit;
  }

  return sortByNewest(notes)[0] || null;
}

async function refreshFolderNotes(): Promise<NotepadTreeEntryItem[]> {
  if (!rootDir || !folderPath) {
    folderNotes = [];
    return [];
  }
  try {
    const raw = await bridge.notepadListTree(rootDir, folderPath);
    const res = JSON.parse(raw || '{}') as NotepadTreeResponse;
    if (res.ok && Array.isArray(res.notes)) {
      folderNotes = res.notes;
      return folderNotes;
    }
  } catch {
    // Ignore listing error.
  }
  folderNotes = [];
  return [];
}

async function openTargetNote(targetPath: string, focusEditor = true): Promise<void> {
  if (!rootDir || !targetPath) return;
  if (notePath && !samePath(notePath, targetPath)) {
    await controller.saveNowAsync();
  }
  notePath = targetPath;
  setEmptyState(false);
  syncTitleUi();
  touchMru(targetPath);
  await controller.loadNote(rootDir, targetPath);
  await saveQuickNoteLastPath(targetPath);
  if (focusEditor && !isRenaming) {
    controller.focusEnd();
  }
}

async function createTimestampNoteInFolder(): Promise<void> {
  if (!rootDir || !folderPath) return;
  await controller.saveNowAsync();
  try {
    const raw = await bridge.notepadCreateNote(rootDir, folderPath, '__timestamp__');
    const res = JSON.parse(raw || '{}') as PathResponse;
    if (!res.ok || !res.path) {
      controller.showToast(t('notepad.createFailed'));
      return;
    }
    await refreshFolderNotes();
    await openTargetNote(res.path, true);
  } catch {
    controller.showToast(t('notepad.createFailed'));
  }
}

async function syncAndLoadTargetNote(forceReload = false): Promise<void> {
  const settings = await loadRawSettings();
  const nextRoot = typeof settings.notepadRootDirectory === 'string' ? settings.notepadRootDirectory : '';
  pinnedNotesMap = settings.notepadPinnedNotes && typeof settings.notepadPinnedNotes === 'object'
    ? settings.notepadPinnedNotes
    : {};

  if (!nextRoot) {
    rootDir = '';
    folderPath = '';
    notePath = '';
    folderNotes = [];
    setEmptyState(true);
    await controller.loadNote('', '');
    return;
  }

  rootDir = nextRoot;
  const configuredFolder = typeof settings.quickNoteFolder === 'string' ? settings.quickNoteFolder.trim() : '';
  const rootNorm = norm(rootDir);
  let targetFolder = rootDir;
  if (configuredFolder) {
    const cfgNorm = norm(configuredFolder);
    if (cfgNorm === rootNorm || cfgNorm.startsWith(rootNorm + '/')) {
      try {
        const probeRaw = await bridge.notepadListTree(rootDir, configuredFolder);
        const probe = JSON.parse(probeRaw || '{}') as NotepadTreeResponse;
        if (probe.ok) {
          targetFolder = probe.folderPath || configuredFolder;
          folderNotes = Array.isArray(probe.notes) ? probe.notes : [];
        } else {
          targetFolder = rootDir;
          folderNotes = [];
        }
      } catch {
        targetFolder = rootDir;
        folderNotes = [];
      }
    }
  }

  const folderChanged = !samePath(folderPath, targetFolder);
  folderPath = targetFolder;
  if (folderChanged) {
    mruPaths = [];
  }

  if (targetFolder === rootDir || folderNotes.length === 0) {
    await refreshFolderNotes();
  }

  const savedLast = typeof settings.quickNoteLastNotePath === 'string' ? settings.quickNoteLastNotePath : '';
  const preferred = pickPreferredNote(folderNotes, folderPath, savedLast);
  if (!preferred) {
    await createTimestampNoteInFolder();
    return;
  }

  const st = controller.getState();
  const alreadyLoaded = st.loaded && samePath(st.notePath, preferred.path) && samePath(st.rootDir, rootDir);
  if (alreadyLoaded && !forceReload) {
    notePath = preferred.path;
    setEmptyState(false);
    syncTitleUi();
    touchMru(preferred.path);
    if (!isRenaming) controller.focusEnd();
    return;
  }

  await openTargetNote(preferred.path, true);
}

// ============================================================================
// Inline Rename
// ============================================================================

function startInlineRename(): void {
  if (!titleBtn || !titleInput || !notePath || !rootDir) return;
  isRenaming = true;
  renameCancelled = false;
  titleBtn.hidden = true;
  titleInput.hidden = false;
  titleInput.value = noteDisplayName(notePath);
  titleInput.focus();
  titleInput.select();
}

function exitInlineRenameUi(focusEditor: boolean): void {
  isRenaming = false;
  if (titleInput) titleInput.hidden = true;
  syncTitleUi();
  if (focusEditor && notePath) {
    controller.focusEnd();
  }
}

async function commitInlineRename(): Promise<void> {
  if (!isRenaming || !titleInput || !rootDir || !notePath) {
    exitInlineRenameUi(false);
    return;
  }
  const cancelled = renameCancelled;
  renameCancelled = false;
  const currentName = noteDisplayName(notePath);
  const nextName = titleInput.value.trim();

  if (cancelled || !nextName || nextName === currentName) {
    exitInlineRenameUi(true);
    return;
  }

  isRenaming = false;
  titleInput.hidden = true;
  await controller.saveNowAsync();
  try {
    const oldPath = notePath;
    const raw = await bridge.notepadRenameItem(rootDir, oldPath, nextName);
    const res = JSON.parse(raw || '{}') as PathResponse;
    if (res.ok && res.path) {
      notePath = res.path;
      mruPaths = mruPaths.map((p) => (samePath(p, oldPath) ? res.path! : p));
      touchMru(notePath);
      syncTitleUi();
      await saveQuickNoteLastPath(notePath);
      await refreshFolderNotes();
      await controller.loadNote(rootDir, notePath);
      controller.focusEnd();
    } else {
      syncTitleUi();
      controller.showToast(res.reason === 'exists' ? t('notepad.renameExists') : t('tags.renameFailed'));
      controller.focusEnd();
    }
  } catch {
    syncTitleUi();
    controller.showToast(t('tags.renameFailed'));
  }
}

titleInput?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    event.stopPropagation();
    titleInput.blur();
  } else if (event.key === 'Escape') {
    event.preventDefault();
    event.stopPropagation();
    renameCancelled = true;
    titleInput.blur();
  }
});

titleInput?.addEventListener('blur', () => {
  if (isRenaming) {
    void commitInlineRename();
  }
});

// ============================================================================
// Title Context Menu (Copy Path / Rename / Delete)
// ============================================================================

async function copyCurrentNotePath(): Promise<void> {
  if (!rootDir || !notePath) return;
  try {
    const raw = await bridge.notepadGetCopyPath(rootDir, notePath);
    const res = JSON.parse(raw || '{}') as PathResponse;
    if (!res.ok || !res.path) {
      controller.showToast(t('notepad.copyFailed'));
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
    controller.showToast(t('notepad.copiedPath'));
  } catch {
    controller.showToast(t('notepad.copyFailed'));
  }
}

async function deleteCurrentNote(): Promise<void> {
  if (!rootDir || !notePath) return;
  const target = notePath;
  try {
    const raw = await bridge.notepadDeleteItem(rootDir, target);
    const res = JSON.parse(raw || '{}') as PathResponse;
    if (!res.ok) return;

    mruPaths = mruPaths.filter((p) => !samePath(p, target));
    notePath = '';
    await refreshFolderNotes();
    const next = pickPreferredNote(folderNotes, folderPath, '');
    if (next) {
      await openTargetNote(next.path, true);
    } else {
      await createTimestampNoteInFolder();
    }
  } catch {
    // Ignore delete failure.
  }
}

titleBtn?.addEventListener('dblclick', (event) => {
  if (!notePath || !rootDir) return;
  event.preventDefault();
  event.stopPropagation();
  startInlineRename();
});

titleBtn?.addEventListener('contextmenu', (event) => {
  if (!notePath || !rootDir) return;
  event.preventDefault();
  event.stopPropagation();
  showContextMenu(event.clientX, event.clientY, [
    {
      label: t('notepad.menuCopyPath'),
      onSelect: () => void copyCurrentNotePath()
    },
    {
      label: t('sidebar.rename'),
      onSelect: () => startInlineRename()
    },
    {
      label: t('pictures.menuDelete'),
      danger: true,
      onSelect: () => void deleteCurrentNote()
    }
  ]);
});

// ============================================================================
// VSCode-Style Ctrl+Tab Switcher
// ============================================================================

function buildSwitcherList(): NotepadTreeEntryItem[] {
  const byNorm = new Map<string, NotepadTreeEntryItem>();
  for (const n of folderNotes) {
    byNorm.set(norm(n.path), n);
  }
  const ordered: NotepadTreeEntryItem[] = [];
  const added = new Set<string>();

  const pushIfPresent = (p: string): void => {
    const k = norm(p);
    if (!k || added.has(k)) return;
    const item = byNorm.get(k);
    if (item) {
      added.add(k);
      ordered.push(item);
    }
  };

  if (notePath) pushIfPresent(notePath);
  for (const p of mruPaths) pushIfPresent(p);
  for (const p of getPinnedList(folderPath)) pushIfPresent(p);
  for (const n of sortByNewest(folderNotes)) pushIfPresent(n.path);
  return ordered;
}

function renderSwitcher(): void {
  if (!switcherListEl) return;
  const pinnedSet = new Set(getPinnedList(folderPath));
  switcherListEl.innerHTML = switcherItems.map((item, idx) => {
    const active = idx === switcherIndex ? ' active' : '';
    const isPinned = pinnedSet.has(norm(item.path));
    const pinBadge = isPinned
      ? `<span class="qn-switcher-pin" aria-hidden="true">${iconSvg('pin', 12)}</span>`
      : '';
    return `<button type="button" class="qn-switcher-item${active}" data-qn-idx="${idx}" role="option" aria-selected="${idx === switcherIndex}">
      ${pinBadge}
      <span class="qn-switcher-name">${esc(item.name)}</span>
    </button>`;
  }).join('');

  const activeEl = switcherListEl.querySelector<HTMLElement>('.qn-switcher-item.active');
  activeEl?.scrollIntoView({ block: 'nearest' });
}

function openSwitcher(step: number): void {
  if (!switcherEl || !rootDir || !folderPath) return;
  switcherItems = buildSwitcherList();
  if (switcherItems.length === 0) return;

  switcherOpen = true;
  if (switcherItems.length === 1) {
    switcherIndex = 0;
  } else {
    switcherIndex = step >= 0 ? 1 : switcherItems.length - 1;
  }
  switcherEl.hidden = false;
  renderSwitcher();
}

function stepSwitcher(delta: number): void {
  if (!switcherOpen || switcherItems.length === 0) return;
  switcherIndex = (switcherIndex + delta + switcherItems.length) % switcherItems.length;
  renderSwitcher();
}

function closeSwitcher(commit: boolean): void {
  if (!switcherOpen) return;
  const chosen = commit ? switcherItems[switcherIndex] : null;
  switcherOpen = false;
  if (switcherEl) switcherEl.hidden = true;
  if (chosen && !samePath(chosen.path, notePath)) {
    void openTargetNote(chosen.path, true);
  } else if (!isRenaming && notePath) {
    controller.focusEnd();
  }
}

switcherListEl?.addEventListener('click', (event) => {
  const target = event.target instanceof Element ? event.target : null;
  const btn = target?.closest<HTMLElement>('[data-qn-idx]');
  if (!btn) return;
  const idx = Number(btn.dataset.qnIdx);
  if (Number.isFinite(idx) && idx >= 0 && idx < switcherItems.length) {
    switcherIndex = idx;
    closeSwitcher(true);
  }
});

switcherEl?.addEventListener('mousedown', (event) => {
  if (event.target === switcherEl) {
    closeSwitcher(false);
  }
});

// ============================================================================
// Window Drag, Keyboard, Drag-Drop & Host Messages
// ============================================================================

topbar?.addEventListener('mousedown', (event) => {
  if (event.button !== 0) return;
  const target = event.target instanceof Element ? event.target : null;
  if (target?.closest('#qnTitleBtn, #qnTitleInput')) return;
  postHostMessage({ type: 'quickNoteStartDrag' });
});

document.addEventListener('keydown', (event) => {
  // Ctrl+Tab / Ctrl+Shift+Tab switcher (capture phase)
  if (event.ctrlKey && !event.altKey && !event.metaKey && event.key === 'Tab') {
    event.preventDefault();
    event.stopPropagation();
    if (isRenaming) return;
    if (!switcherOpen) {
      openSwitcher(event.shiftKey ? -1 : 1);
    } else {
      stepSwitcher(event.shiftKey ? -1 : 1);
    }
    return;
  }

  if (switcherOpen) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closeSwitcher(false);
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      event.stopPropagation();
      closeSwitcher(true);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      stepSwitcher(1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      stepSwitcher(-1);
      return;
    }
  }

  // Ctrl+N: instant timestamp note creation (no title prompt)
  if (!isRenaming && matchesKeybinding(event, 'notepadNewNote')) {
    event.preventDefault();
    event.stopPropagation();
    if (switcherOpen) closeSwitcher(false);
    void createTimestampNoteInFolder();
    return;
  }

  // Scroll shortcuts
  if (scrollEl && (matchesKeybinding(event, 'scrollUp') || matchesKeybinding(event, 'scrollDown'))) {
    const dir = matchesKeybinding(event, 'scrollUp') ? -1 : 1;
    event.preventDefault();
    event.stopPropagation();
    scrollEl.scrollTop += dir * 60;
  }
}, true);

document.addEventListener('keyup', (event) => {
  if (switcherOpen && event.key === 'Control') {
    closeSwitcher(true);
  }
}, true);

document.addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || event.defaultPrevented) return;
  if (switcherOpen) {
    event.preventDefault();
    closeSwitcher(false);
    return;
  }
  if (isContextMenuOpen()) {
    event.preventDefault();
    hideContextMenu();
    return;
  }
  if (isRenaming) {
    return;
  }
  event.preventDefault();
  void controller.saveNowAsync();
  postHostMessage({ type: 'quickNoteHide' });
});

scrollEl?.addEventListener('dragover', (event) => {
  event.preventDefault();
  event.stopPropagation();
  if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
});

scrollEl?.addEventListener('drop', async (event) => {
  event.preventDefault();
  event.stopPropagation();
  if (!rootDir || !notePath) return;
  const files = event.dataTransfer ? Array.from(event.dataTransfer.files || []) : [];
  for (const file of files) {
    if (!file.type || !file.type.startsWith('image/')) continue;
    try {
      const dataUrl = await readBlobAsDataUrl(file);
      const raw = await bridge.notepadSaveImageData(rootDir, notePath, dataUrl);
      const res = JSON.parse(raw || '{}') as NotepadImageResult;
      if (res.ok && res.file && res.path) {
        controller.insertImageBlockAtCaret(res.file, res.path);
      }
    } catch {
      // Skip unreadable files.
    }
  }
});

window.addEventListener('blur', () => {
  if (switcherOpen) closeSwitcher(false);
  void controller.saveNowAsync();
});
window.addEventListener('pagehide', () => { void controller.saveNowAsync(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) void controller.saveNowAsync();
});

window.chrome?.webview?.addEventListener('message', async (event) => {
  const data = event.data as {
    type?: string;
    theme?: ThemeDefinition;
    sourceWindowId?: string;
    notePath?: string;
  } | null;
  if (!data) return;

  if (data.type === 'quickNoteShown') {
    await syncAndLoadTargetNote(false);
    return;
  }
  if (data.type === 'quickNoteWillHide') {
    if (switcherOpen) closeSwitcher(false);
    if (isContextMenuOpen()) hideContextMenu();
    if (isRenaming) {
      renameCancelled = true;
      titleInput?.blur();
    }
    await controller.saveNowAsync();
    return;
  }
  if (data.type === 'themeChanged' && data.theme) {
    applyThemeObject(data.theme);
    return;
  }
  if (data.type === 'languageChanged') {
    await loadStrings();
    applyI18n();
    syncTitleUi();
    return;
  }
  if (data.type === 'notepadTreeChanged') {
    await refreshFolderNotes();
    if (notePath && !folderNotes.some((n) => samePath(n.path, notePath))) {
      await syncAndLoadTargetNote(true);
    }
    return;
  }
  if (data.type === 'notepadExternalChange') {
    if (data.sourceWindowId === windowId) return;
    const st = controller.getState();
    if (data.notePath && samePath(st.notePath, data.notePath) && !st.dirty) {
      await controller.loadNote(rootDir, notePath);
    }
  }
});

void (async () => {
  await Promise.all([loadStrings(), loadAndApplyThemes(), loadKeybindings()]);
  applyI18n();
  bindContextMenu();
  controller.bind();
  await syncAndLoadTargetNote(true);
})();
