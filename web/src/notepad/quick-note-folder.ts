import { t } from '../i18n.js';
import { pushModal, popModal } from '../modal.js';
import { bridge, state, samePath, esc, saveNow } from '../state.js';
import type { NotepadFolderEntry, NotepadFolderListResponse } from '../types/bridge.js';

export interface QuickNoteFolderPickerHandle {
  open: () => Promise<void>;
}

export function createQuickNoteFolderPicker(showToast: (msg: string) => void): QuickNoteFolderPickerHandle {
  const qnFolderModal = document.getElementById('quickNoteFolderModal');
  const qnFolderInput = document.getElementById('qnFolderInput') as HTMLInputElement | null;
  const qnFolderList = document.getElementById('qnFolderList');
  let qnAllFolders: NotepadFolderEntry[] = [];
  let qnFilteredFolders: NotepadFolderEntry[] = [];
  let qnActiveIdx = 0;

  const close = (): void => {
    popModal('quick-note-folder', 'programmatic');
  };

  const renderList = (): void => {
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
        ? `<span class="qn-folder-item-indent" data-indent-px="${Math.min(item.depth, 6) * 14}"></span>`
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
    for (const el of qnFolderList.querySelectorAll<HTMLElement>('[data-indent-px]')) {
      el.style.width = `${el.dataset.indentPx || '0'}px`;
    }
    const activeEl = qnFolderList.querySelector('.palette-item.active');
    activeEl?.scrollIntoView({ block: 'nearest' });
  };

  const filter = (): void => {
    const q = (qnFolderInput?.value || '').trim().toLowerCase();
    if (!q) {
      qnFilteredFolders = [...qnAllFolders];
    } else {
      qnFilteredFolders = qnAllFolders.filter((f) =>
        f.name.toLowerCase().includes(q) || f.relPath.toLowerCase().includes(q)
      );
    }
    qnActiveIdx = 0;
    renderList();
  };

  const selectAt = async (idx: number): Promise<void> => {
    const chosen = qnFilteredFolders[idx];
    if (!chosen || !state.notepadRootDirectory) return;
    state.quickNoteFolder = samePath(chosen.path, state.notepadRootDirectory) ? '' : chosen.path;
    await saveNow();
    close();
    showToast(t('notepad.quickNoteFolderSet', { name: chosen.name }));
  };

  qnFolderInput?.addEventListener('input', () => filter());
  qnFolderInput?.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (qnFilteredFolders.length > 0) {
        qnActiveIdx = (qnActiveIdx + 1) % qnFilteredFolders.length;
        renderList();
      }
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (qnFilteredFolders.length > 0) {
        qnActiveIdx = (qnActiveIdx - 1 + qnFilteredFolders.length) % qnFilteredFolders.length;
        renderList();
      }
    } else if (event.key === 'Enter') {
      event.preventDefault();
      void selectAt(qnActiveIdx);
    }
  });
  qnFolderList?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const btn = target?.closest<HTMLElement>('[data-qn-folder-idx]');
    if (!btn) return;
    const idx = Number(btn.dataset.qnFolderIdx);
    if (Number.isFinite(idx)) void selectAt(idx);
  });
  qnFolderModal?.addEventListener('mousedown', (event) => {
    if (event.target === qnFolderModal) close();
  });

  return {
    open: async () => {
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
      renderList();
      qnFolderInput.focus();
    }
  };
}
