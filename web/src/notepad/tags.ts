import { t } from '../i18n.js';
import { pushModal, popModal, showContextMenu } from '../modal.js';
import { showNativeContextMenu } from '../native-menu.js';
import type { NativeMenuActionInput } from '../native-menu.js';
import { createHsvColorPicker } from '../color-picker.js';
import { bridge, ui, state, hooks, esc } from '../state.js';
import type { NoteTagDef, NotepadTagsResponse } from '../types/notepad.js';
import { normPath } from './utils.js';

let noteTagDefs: NoteTagDef[] = [];
const noteTagColorMap = new Map<string, string>();
const noteTagsByPath = new Map<string, string[]>();
const activeNoteTagFilters = new Set<string>();

export function getNoteTagDefs(): readonly NoteTagDef[] {
  return noteTagDefs;
}

export function getNoteTagColor(tagName: string): string | undefined {
  return noteTagColorMap.get(tagName.toLowerCase());
}

export function setNoteTagsCache(notePath: string, tags: string[]): void {
  noteTagsByPath.set(normPath(notePath), tags);
}

export function clearNoteTagsCache(): void {
  noteTagsByPath.clear();
}

export function getNoteTagsForPath(notePath: string): string[] {
  return noteTagsByPath.get(normPath(notePath)) || [];
}

export function hasActiveNoteTagFilters(): boolean {
  return activeNoteTagFilters.size > 0;
}

export function getActiveNoteTagFilterNames(): string[] {
  return noteTagDefs
    .filter((tag) => activeNoteTagFilters.has(tag.name.toLowerCase()))
    .map((tag) => tag.name);
}

export function clearActiveNoteTagFilters(): void {
  activeNoteTagFilters.clear();
  renderNoteTagSection();
}

export function resetNoteTagsState(): void {
  noteTagsByPath.clear();
  noteTagDefs = [];
  syncNoteTagColorMap();
  renderNoteTagSection();
}

export function applyTagDotColors(root: ParentNode | null): void {
  if (!root) return;
  for (const dot of root.querySelectorAll<HTMLElement>('[data-tag-color]')) {
    const color = dot.dataset.tagColor || '';
    if (color) dot.style.backgroundColor = color;
  }
}

function syncNoteTagColorMap(): void {
  noteTagColorMap.clear();
  for (const tag of noteTagDefs) {
    if (tag.color) {
      noteTagColorMap.set(tag.name.toLowerCase(), tag.color);
    }
  }
  const validLower = new Set(noteTagDefs.map((tag) => tag.name.toLowerCase()));
  for (const active of [...activeNoteTagFilters]) {
    if (!validLower.has(active)) activeNoteTagFilters.delete(active);
  }
}

export function renderNoteTagSection(): void {
  if (!ui.notepadTagSection || !ui.notepadTagItems) return;
  if (!state.notepadRootDirectory) {
    ui.notepadTagSection.hidden = true;
    ui.notepadTagItems.innerHTML = '';
    return;
  }
  ui.notepadTagSection.hidden = false;
  if (noteTagDefs.length === 0) {
    ui.notepadTagItems.innerHTML = `<p class="side-empty np-tag-empty">${esc(t('notepad.tagsEmpty'))}</p>`;
    return;
  }
  ui.notepadTagItems.innerHTML = noteTagDefs.map((tag) => {
    const isActive = activeNoteTagFilters.has(tag.name.toLowerCase());
    const dot = tag.color
      ? `<span class="np-tag-pill-dot" data-tag-color="${esc(tag.color)}" aria-hidden="true"></span>`
      : '';
    return `<button type="button" class="np-tag-pill${isActive ? ' active' : ''}" data-np-tag="${esc(tag.name)}" title="${esc(tag.name)}">${dot}<span class="np-tag-pill-label">${esc(tag.name)}</span></button>`;
  }).join('');
  applyTagDotColors(ui.notepadTagItems);
}

export async function refreshNoteTags(): Promise<void> {
  if (!state.notepadRootDirectory) {
    resetNoteTagsState();
    return;
  }
  try {
    const raw = await bridge.notepadGetTags(state.notepadRootDirectory);
    const res = JSON.parse(raw || '{}') as NotepadTagsResponse;
    noteTagDefs = res.ok && Array.isArray(res.tags) ? res.tags : [];
  } catch {
    noteTagDefs = [];
  }
  syncNoteTagColorMap();
  renderNoteTagSection();
}

export function openNoteTagEditorModal(options: {
  existing?: NoteTagDef;
  onCreated?: (tagName: string) => Promise<void> | void;
  onChanged?: () => Promise<void> | void;
} = {}): void {
  if (!state.notepadRootDirectory) return;
  const existing = options.existing;
  const modalId = 'npNoteTagModal';
  document.getElementById(modalId)?.remove();

  let selectedColor: string | null = existing ? (existing.color || null) : null;

  const overlay = document.createElement('div');
  overlay.id = modalId;
  overlay.className = 'np-tag-modal-overlay';

  const card = document.createElement('div');
  card.className = 'np-tag-modal-card';

  // Page 1: Main form (Name + Color row)
  const mainPage = document.createElement('div');
  mainPage.className = 'np-tag-modal-page';

  const titleEl = document.createElement('div');
  titleEl.className = 'np-tag-modal-title';
  titleEl.textContent = existing ? t('notepad.editTagTitle') : t('notepad.newTagTitle');

  const nameRow = document.createElement('div');
  nameRow.className = 'np-tag-modal-field';
  const nameLabel = document.createElement('span');
  nameLabel.className = 'np-tag-modal-field-label';
  nameLabel.textContent = t('notepad.tagNameLabel');
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'np-tag-modal-input';
  input.value = existing ? existing.name : '';
  input.placeholder = t('notepad.tagNamePlaceholder');
  nameRow.appendChild(nameLabel);
  nameRow.appendChild(input);

  const colorRow = document.createElement('button');
  colorRow.type = 'button';
  colorRow.className = 'np-tag-modal-color-row';
  const colorLabel = document.createElement('span');
  colorLabel.className = 'np-tag-modal-field-label';
  colorLabel.textContent = t('notepad.tagColorLabel');
  const colorValue = document.createElement('span');
  colorValue.className = 'np-tag-modal-color-value';
  const colorRowDot = document.createElement('span');
  colorRowDot.className = 'np-tag-modal-color-dot';
  const colorRowText = document.createElement('span');
  colorRowText.className = 'np-tag-modal-color-text';
  const colorRowArrow = document.createElement('span');
  colorRowArrow.className = 'np-tag-modal-color-arrow';
  colorRowArrow.textContent = '›';
  colorValue.appendChild(colorRowDot);
  colorValue.appendChild(colorRowText);
  colorValue.appendChild(colorRowArrow);
  colorRow.appendChild(colorLabel);
  colorRow.appendChild(colorValue);

  const syncColorRow = (): void => {
    if (selectedColor) {
      colorRowDot.style.backgroundColor = selectedColor;
      colorRowDot.classList.remove('is-empty');
      colorRowText.textContent = '';
    } else {
      colorRowDot.style.backgroundColor = 'transparent';
      colorRowDot.classList.add('is-empty');
      colorRowText.textContent = t('notepad.tagNoColor');
    }
  };
  syncColorRow();

  const errorEl = document.createElement('div');
  errorEl.className = 'np-tag-modal-error';

  const actions = document.createElement('div');
  actions.className = 'np-tag-modal-actions';

  const cancelBtn = document.createElement('button');
  cancelBtn.type = 'button';
  cancelBtn.className = 'np-tag-modal-btn';
  cancelBtn.textContent = t('modal.cancel');

  const confirmBtn = document.createElement('button');
  confirmBtn.type = 'button';
  confirmBtn.className = 'np-tag-modal-btn primary';
  confirmBtn.textContent = existing ? t('tags.save') : t('pictures.create');

  actions.appendChild(cancelBtn);
  actions.appendChild(confirmBtn);

  mainPage.appendChild(titleEl);
  mainPage.appendChild(nameRow);
  mainPage.appendChild(colorRow);
  mainPage.appendChild(errorEl);
  mainPage.appendChild(actions);

  // Page 2: Color Picker Subpage
  const colorPage = document.createElement('div');
  colorPage.className = 'np-tag-modal-page';
  colorPage.hidden = true;

  const colorHeader = document.createElement('div');
  colorHeader.className = 'np-tag-modal-sub-header';
  const backBtn = document.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'np-tag-modal-back-btn';
  backBtn.textContent = `‹ ${t('notepad.tagBack')}`;
  const colorPageTitle = document.createElement('div');
  colorPageTitle.className = 'np-tag-modal-title';
  colorPageTitle.textContent = t('notepad.tagColorPageTitle');
  colorHeader.appendChild(backBtn);
  colorHeader.appendChild(colorPageTitle);

  const picker = createHsvColorPicker({
    initialColor: selectedColor,
    noColorLabel: t('notepad.tagNoColor'),
    onChange: (hex) => {
      selectedColor = hex;
      syncColorRow();
    }
  });

  colorPage.appendChild(colorHeader);
  colorPage.appendChild(picker.element);

  card.appendChild(mainPage);
  card.appendChild(colorPage);
  overlay.appendChild(card);
  document.body.appendChild(overlay);

  const showMainPage = (): void => {
    colorPage.hidden = true;
    mainPage.hidden = false;
    input.focus();
  };

  const showColorPage = (): void => {
    picker.setColor(selectedColor);
    mainPage.hidden = true;
    colorPage.hidden = false;
  };

  colorRow.addEventListener('click', showColorPage);
  backBtn.addEventListener('click', showMainPage);

  const close = (): void => {
    popModal(modalId);
  };

  pushModal({
    id: modalId,
    element: overlay,
    closeOnEscape: true,
    closeOnBackdrop: true,
    onClose: () => {
      overlay.remove();
    }
  });

  const submit = async (): Promise<void> => {
    const name = input.value.trim();
    if (!name) {
      errorEl.textContent = t('notepad.tagEmpty');
      input.focus();
      return;
    }
    const color = selectedColor || '';
    try {
      const raw = existing
        ? await bridge.notepadUpdateTag(state.notepadRootDirectory, existing.name, name, color)
        : await bridge.notepadCreateTag(state.notepadRootDirectory, name, color);
      const res = JSON.parse(raw || '{}') as NotepadTagsResponse;
      if (!res.ok) {
        errorEl.textContent = res.reason === 'exists' ? t('notepad.tagExists') : t('notepad.tagEmpty');
        return;
      }
      if (existing && activeNoteTagFilters.has(existing.name.toLowerCase())) {
        activeNoteTagFilters.delete(existing.name.toLowerCase());
        activeNoteTagFilters.add(name.toLowerCase());
      }
      noteTagDefs = Array.isArray(res.tags) ? res.tags : noteTagDefs;
      syncNoteTagColorMap();
      renderNoteTagSection();
      close();
      if (!existing && options.onCreated) {
        await options.onCreated(name);
      }
      if (options.onChanged) {
        await options.onChanged();
      }
    } catch {
      errorEl.textContent = t('notepad.tagEmpty');
    }
  };

  cancelBtn.addEventListener('click', close);
  confirmBtn.addEventListener('click', () => { void submit(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void submit();
    }
  });
  overlay.addEventListener('pointerdown', (e) => {
    if (e.target === overlay) close();
  });

  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

export function buildNoteTagsNativeSubmenu(
  notePaths: string[],
  deps: {
    saveNotepadNow: () => Promise<void>;
    refreshNotepadTree: () => Promise<void>;
  }
): NativeMenuActionInput {
  const subItems: NativeMenuActionInput[] = [];
  for (const tag of noteTagDefs) {
    const lower = tag.name.toLowerCase();
    const allHave = notePaths.length > 0 && notePaths.every((p) => {
      const tags = getNoteTagsForPath(p);
      return tags.some((x) => x.toLowerCase() === lower);
    });
    subItems.push({
      type: 'action',
      label: tag.name,
      checked: allHave,
      dotColor: tag.color || null,
      onSelect: async () => {
        if (!state.notepadRootDirectory) return;
        await deps.saveNotepadNow();
        await bridge.notepadSetNoteTags(
          state.notepadRootDirectory,
          JSON.stringify(notePaths),
          tag.name,
          !allHave
        );
        await deps.refreshNotepadTree();
      }
    });
  }
  if (subItems.length > 0) subItems.push({ type: 'separator' });
  subItems.push({
    type: 'action',
    label: t('notepad.menuNewTag'),
    onSelect: () => {
      openNoteTagEditorModal({
        onCreated: async (createdName) => {
          if (!state.notepadRootDirectory) return;
          await deps.saveNotepadNow();
          await bridge.notepadSetNoteTags(
            state.notepadRootDirectory,
            JSON.stringify(notePaths),
            createdName,
            true
          );
        },
        onChanged: deps.refreshNotepadTree
      });
    }
  });
  return {
    type: 'submenu',
    label: t('notepad.menuTags'),
    items: subItems
  };
}

export function bindNoteTagSectionEvents(deps: {
  saveNotepadNow: () => Promise<void>;
  refreshNotepadTree: () => Promise<void>;
  onFilterCleared?: () => Promise<void>;
}): void {
  ui.notepadAddTagBtn?.addEventListener('click', () => {
    openNoteTagEditorModal({ onChanged: deps.refreshNotepadTree });
  });

  ui.notepadTagItems?.addEventListener('click', (event) => {
    const btn = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-np-tag]') : null;
    if (!btn) return;
    const tagName = btn.dataset.npTag || '';
    if (!tagName) return;
    const lower = tagName.toLowerCase();
    const wasFiltering = activeNoteTagFilters.size > 0;
    if (activeNoteTagFilters.has(lower)) activeNoteTagFilters.delete(lower);
    else activeNoteTagFilters.add(lower);
    renderNoteTagSection();
    if (wasFiltering && activeNoteTagFilters.size === 0 && deps.onFilterCleared) {
      void deps.onFilterCleared();
    } else {
      void deps.refreshNotepadTree();
    }
  });

  ui.notepadTagItems?.addEventListener('contextmenu', (event) => {
    const btn = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-np-tag]') : null;
    if (!btn) return;
    const tagName = btn.dataset.npTag || '';
    const tag = noteTagDefs.find((x) => x.name.toLowerCase() === tagName.toLowerCase());
    if (!tag) return;
    event.preventDefault();
    event.stopPropagation();
    hooks.hideAllMenus();

    const menuItems: NativeMenuActionInput[] = [
      {
        type: 'action',
        label: t('notepad.menuEditTag'),
        onSelect: () => openNoteTagEditorModal({ existing: tag, onChanged: deps.refreshNotepadTree })
      },
      { type: 'separator' },
      {
        type: 'action',
        label: t('notepad.menuDeleteTag'),
        danger: true,
        onSelect: async () => {
          if (!state.notepadRootDirectory) return;
          await deps.saveNotepadNow();
          const raw = await bridge.notepadDeleteTag(state.notepadRootDirectory, tag.name);
          const res = JSON.parse(raw || '{}') as NotepadTagsResponse;
          if (res.ok) {
            activeNoteTagFilters.delete(tag.name.toLowerCase());
            noteTagDefs = Array.isArray(res.tags) ? res.tags : [];
            syncNoteTagColorMap();
            renderNoteTagSection();
            await deps.refreshNotepadTree();
          }
        }
      }
    ];

    if (!showNativeContextMenu(menuItems)) {
      showContextMenu(event.clientX, event.clientY, menuItems.map((m) =>
        m.type === 'separator'
          ? { type: 'separator' as const }
          : { type: 'action' as const, label: m.label || '', danger: m.danger, onSelect: m.onSelect || (() => {}) }
      ));
    }
  });

  ui.notepadTree?.addEventListener('click', (event) => {
    const clearBtn = event.target instanceof Element
      ? event.target.closest<HTMLElement>('[data-np-clear-tag-filter]')
      : null;
    if (!clearBtn) return;
    event.preventDefault();
    event.stopPropagation();
    clearActiveNoteTagFilters();
    if (deps.onFilterCleared) {
      void deps.onFilterCleared();
    } else {
      void deps.refreshNotepadTree();
    }
  }, true);
}
