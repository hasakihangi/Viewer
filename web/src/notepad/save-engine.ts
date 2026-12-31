import { t } from '../i18n.js';
import { bridge, samePath } from '../state.js';
import { formatTime } from './utils.js';
import type { NoteBlock, NotepadLoadResponse, NotepadSaveResponse } from '../types/notepad.js';

export interface SaveEngineDeps {
  sourceWindowId: string;
  isPlainText?: () => boolean;
  onSaved?: (res: NotepadSaveResponse) => void;
  onDirtyChange?: (dirty: boolean) => void;
  statusEl?: HTMLElement | null;
  isComposing: () => boolean;
  serializeDom: () => NoteBlock[];
  serializeForStorage: (blocks: NoteBlock[]) => NoteBlock[];
  renderBlocks: (blocks: NoteBlock[]) => void;
  updateIndentGuides: () => void;
  updateEmptyState: () => void;
  resetHistory: () => void;
}

export interface SaveEngine {
  getRootDir: () => string;
  getNotePath: () => string;
  isLoaded: () => boolean;
  isDirty: () => boolean;
  setStatus: (text: string) => void;
  clearSaveTimers: () => void;
  scheduleSave: () => void;
  saveNowAsync: (opts?: { flushAll?: boolean }) => Promise<boolean>;
  loadNote: (newRootDir: string, newNotePath: string) => Promise<NotepadLoadResponse>;
  onCompositionUpdate: () => void;
  onCompositionEnd: () => void;
  resetAfterClear: () => void;
}

const SAVE_DEBOUNCE_MS = 1000;
const SAVE_MAX_WAIT_MS = 4000;

export function createSaveEngine(deps: SaveEngineDeps): SaveEngine {
  let rootDir = '';
  let notePath = '';
  let loaded = false;
  let dirty = false;
  let saveTimer = 0;
  let maxWaitTimer = 0;
  let editRevision = 0;
  let savedRevision = 0;
  let lastSavedKey = '';
  let loadGeneration = 0;
  let inFlightSave: Promise<void> | null = null;
  let saveDeferredByComposition = false;

  function clearSaveTimers(): void {
    if (saveTimer) {
      window.clearTimeout(saveTimer);
      saveTimer = 0;
    }
    if (maxWaitTimer) {
      window.clearTimeout(maxWaitTimer);
      maxWaitTimer = 0;
    }
  }

  function setStatus(text: string): void {
    if (deps.statusEl) deps.statusEl.textContent = text || '';
  }

  function setDirty(val: boolean): void {
    dirty = !!val;
    deps.onDirtyChange?.(dirty);
  }

  function triggerAutosave(): void {
    if (!loaded || !notePath) return;
    if (deps.isComposing()) {
      saveDeferredByComposition = true;
      return;
    }
    void saveNowAsync({ flushAll: false });
  }

  function armSaveTimers(): void {
    if (saveTimer) window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => {
      saveTimer = 0;
      triggerAutosave();
    }, SAVE_DEBOUNCE_MS);

    if (!maxWaitTimer) {
      maxWaitTimer = window.setTimeout(() => {
        maxWaitTimer = 0;
        triggerAutosave();
      }, SAVE_MAX_WAIT_MS);
    }
  }

  function scheduleSave(): void {
    if (!loaded || !notePath) return;
    editRevision++;
    setDirty(true);
    deps.updateIndentGuides();
    deps.updateEmptyState();
    if (!inFlightSave) setStatus(t('notepad.unsaved'));
    armSaveTimers();
  }

  async function saveNowAsync({ flushAll = true }: { flushAll?: boolean } = {}): Promise<boolean> {
    if (flushAll) {
      clearSaveTimers();
      saveDeferredByComposition = false;
    }
    if (!loaded || !rootDir || !notePath) return false;

    if (inFlightSave) {
      await inFlightSave;
      if (flushAll && loaded && rootDir && notePath && (editRevision > savedRevision || dirty)) {
        return await saveNowAsync({ flushAll: true });
      }
      return !dirty;
    }

    if (editRevision === savedRevision && !dirty) return true;

    const gen = loadGeneration;
    let okResult = true;
    const run = (async () => {
      while (loaded && rootDir && notePath && gen === loadGeneration && (editRevision > savedRevision || dirty)) {
        if (!flushAll && deps.isComposing()) {
          saveDeferredByComposition = true;
          okResult = false;
          return;
        }

        clearSaveTimers();
        const targetRevision = editRevision;
        const blocks = deps.serializeForStorage(deps.serializeDom());
        const contentKey = JSON.stringify(blocks);

        if (contentKey === lastSavedKey) {
          savedRevision = Math.max(savedRevision, targetRevision);
          if (editRevision === savedRevision) {
            setDirty(false);
            setStatus(t('notepad.savedAt', { time: formatTime() }));
            break;
          }
          if (!flushAll) {
            setStatus(t('notepad.unsaved'));
            armSaveTimers();
            break;
          }
          continue;
        }

        setStatus(t('notepad.saving'));
        try {
          const raw = await bridge.notepadSaveNote(JSON.stringify({
            rootDir,
            notePath,
            sourceWindowId: deps.sourceWindowId,
            plainText: typeof deps.isPlainText === 'function' ? !!deps.isPlainText() : false,
            blocks
          }));
          if (gen !== loadGeneration) {
            okResult = false;
            return;
          }
          const res = JSON.parse(raw || '{}') as NotepadSaveResponse;
          if (res.ok) {
            lastSavedKey = contentKey;
            savedRevision = Math.max(savedRevision, targetRevision);
            deps.onSaved?.(res);
            if (editRevision === savedRevision) {
              setDirty(false);
              setStatus(t('notepad.savedAt', { time: formatTime() }));
              break;
            }
            setDirty(true);
            if (!flushAll) {
              setStatus(t('notepad.unsaved'));
              armSaveTimers();
              break;
            }
          } else {
            okResult = false;
            setDirty(true);
            setStatus(t('notepad.saveFailed'));
            break;
          }
        } catch {
          if (gen !== loadGeneration) {
            okResult = false;
            return;
          }
          okResult = false;
          setDirty(true);
          setStatus(t('notepad.saveFailed'));
          break;
        }
      }
    })();

    inFlightSave = run;
    try {
      await run;
    } finally {
      if (inFlightSave === run) inFlightSave = null;
    }
    return okResult;
  }

  async function loadNote(newRootDir: string, newNotePath: string): Promise<NotepadLoadResponse> {
    if ((dirty || inFlightSave) && notePath && (!samePath(notePath, newNotePath) || !samePath(rootDir, newRootDir))) {
      await saveNowAsync({ flushAll: true });
    }
    loadGeneration++;
    clearSaveTimers();
    saveDeferredByComposition = false;
    editRevision = 0;
    savedRevision = 0;
    lastSavedKey = '';
    rootDir = newRootDir || '';
    notePath = newNotePath || '';
    loaded = false;
    setDirty(false);

    if (!rootDir || !notePath) {
      deps.renderBlocks([]);
      setStatus('');
      return { ok: false };
    }

    const gen = loadGeneration;
    setStatus(t('notepad.loading'));
    try {
      const raw = await bridge.notepadLoadNote(rootDir, notePath);
      if (gen !== loadGeneration) return { ok: false };
      const res = JSON.parse(raw || '{}') as NotepadLoadResponse;
      if (!res.ok) {
        deps.renderBlocks([]);
        setStatus(t('notepad.loadFailed'));
        return res;
      }
      notePath = res.notePath || notePath;
      deps.renderBlocks(Array.isArray(res.blocks) ? res.blocks : []);
      lastSavedKey = JSON.stringify(deps.serializeForStorage(deps.serializeDom()));
      loaded = true;
      setDirty(false);
      deps.resetHistory();
      setStatus(t('notepad.saved'));
      return res;
    } catch {
      if (gen !== loadGeneration) return { ok: false };
      deps.renderBlocks([]);
      setStatus(t('notepad.loadFailed'));
      return { ok: false };
    }
  }

  return {
    getRootDir: () => rootDir,
    getNotePath: () => notePath,
    isLoaded: () => loaded,
    isDirty: () => dirty,
    setStatus,
    clearSaveTimers,
    scheduleSave,
    saveNowAsync,
    loadNote,
    onCompositionUpdate: () => {
      if (loaded && notePath && !inFlightSave) setStatus(t('notepad.unsaved'));
    },
    onCompositionEnd: () => {
      if (saveDeferredByComposition) {
        saveDeferredByComposition = false;
        void saveNowAsync({ flushAll: false });
      }
    },
    resetAfterClear: () => {
      clearSaveTimers();
      saveDeferredByComposition = false;
      editRevision = 0;
      savedRevision = 0;
      setDirty(false);
      lastSavedKey = JSON.stringify(deps.serializeForStorage(deps.serializeDom()));
    }
  };
}
