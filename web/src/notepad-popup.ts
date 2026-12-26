import { loadStrings, applyI18n, t } from './i18n.js';
import { bindContextMenu } from './modal.js';
import { bridge, state, samePath, baseName } from './state.js';
import { cleanContextMenuLayoutsMap } from './context-menus.js';
import { createNotepadController } from './notepad.js';
import { loadAndApplyThemes, applyThemeObject } from './theme.js';
import { loadKeybindings, matchesKeybinding } from './keybindings.js';
import type { ThemeDefinition } from './types/bridge.js';

const params = new URLSearchParams(window.location.search);
const windowId = params.get('windowId') || 'popup';
const rootDir = params.get('root') || '';
let notePath = params.get('note') || '';

const titleEl = document.getElementById('popupTitle') as HTMLInputElement | null;
const statusEl = document.getElementById('popupStatus');
const topmostBtn = document.getElementById('popupTopmostBtn') as HTMLButtonElement | null;
const editor = document.getElementById('popupEditor')!;
const tail = document.getElementById('popupTail');
const toastEl = document.getElementById('popupToast');
const popupScroll = document.querySelector<HTMLElement>('.np-popup-scroll');

let topmost = false;
let titleEnterPending = false;

function syncTitleInput(): void {
  if (!titleEl) return;
  const name = notePath ? baseName(notePath).replace(/\.txt$/i, '') : t('notepad.titlePlaceholder');
  titleEl.value = name;
  document.title = t('notepad.popupTitle', { name });
}

function syncTopmostButton(): void {
  if (!topmostBtn) return;
  topmostBtn.classList.toggle('active', topmost);
  topmostBtn.textContent = topmost ? t('notepad.pinned') : t('notepad.pin');
}

const controller = createNotepadController({
  editor,
  tail,
  statusEl,
  toastEl,
  sourceWindowId: windowId
});

async function commitTitleRename(): Promise<void> {
  if (!titleEl || !rootDir || !notePath) return;
  const currentName = baseName(notePath).replace(/\.txt$/i, '');
  const nextName = titleEl.value.trim();
  if (!nextName || nextName === currentName) {
    titleEl.value = currentName;
    return;
  }
  await controller.saveNowAsync();
  try {
    const raw = await bridge.notepadRenameItem(rootDir, notePath, nextName);
    const res = JSON.parse(raw || '{}') as { ok?: boolean; path?: string; reason?: string };
    if (res.ok && res.path) {
      notePath = res.path;
      syncTitleInput();
      await controller.loadNote(rootDir, notePath);
    } else {
      titleEl.value = currentName;
      controller.showToast(res.reason === 'exists' ? t('notepad.renameExists') : t('tags.renameFailed'));
    }
  } catch {
    titleEl.value = currentName;
  }
}

titleEl?.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    titleEnterPending = true;
    titleEl.blur();
  } else if (event.key === 'Escape') {
    titleEnterPending = false;
    syncTitleInput();
    titleEl.blur();
  }
});

titleEl?.addEventListener('blur', async () => {
  const focusAfter = titleEnterPending;
  titleEnterPending = false;
  await commitTitleRename();
  if (focusAfter && notePath) {
    controller.focusEnd();
  }
});

topmostBtn?.addEventListener('click', async () => {
  topmost = !topmost;
  try {
    await bridge.notepadSetWindowTopmost(windowId, topmost);
    syncTopmostButton();
  } catch {
    topmost = !topmost;
  }
});

window.addEventListener('blur', () => { void controller.saveNowAsync(); });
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
  if (data.type === 'themeChanged' && data.theme) {
    applyThemeObject(data.theme);
    return;
  }
  if (data.type === 'languageChanged') {
    await loadStrings();
    applyI18n();
    syncTitleInput();
    syncTopmostButton();
    const st = controller.getState();
    if (!st.dirty && st.loaded) {
      controller.setStatus(t('notepad.saved'));
    }
    return;
  }
  if (data.type !== 'notepadExternalChange') return;
  if (data.sourceWindowId === windowId) return;
  const st = controller.getState();
  if (data.notePath && samePath(st.notePath, data.notePath) && !st.dirty) {
    void controller.loadNote(rootDir, notePath);
  }
});

document.addEventListener('keydown', (event) => {
  if (!popupScroll) return;
  if (matchesKeybinding(event, 'scrollUp') || matchesKeybinding(event, 'scrollDown')) {
    const dir = matchesKeybinding(event, 'scrollUp') ? -1 : 1;
    event.preventDefault();
    event.stopPropagation();
    popupScroll.scrollTop += dir * 60;
  }
}, true);

void (async () => {
  await Promise.all([loadStrings(), loadAndApplyThemes(), loadKeybindings()]);
  try {
    const raw = await bridge.loadSettings();
    const parsed = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
    state.contextMenuLayouts = cleanContextMenuLayoutsMap(parsed.contextMenuLayouts);
  } catch {
    // Use default layouts if settings cannot be read.
  }
  applyI18n();
  bindContextMenu();
  syncTitleInput();
  syncTopmostButton();
  controller.bind();
  await controller.loadNote(rootDir, notePath);
})();
