import { t } from './i18n.js';
import { pushModal, popModal, isModalOpen } from './modal.js';
import { esc, hooks, saveNow, scheduleSave, state } from './state.js';
import {
  CONTEXT_MENU_DEFS,
  MENU_SEPARATOR_TOKEN,
  getContextMenuDef,
  isContextMenuCustomized,
  resolveContextMenuLayout,
  type ContextMenuId,
  type ContextMenuItemKind
} from './context-menus.js';

const backdrop = document.getElementById('contextMenusModal');
const navEl = document.getElementById('contextMenusNav');
const titleEl = document.getElementById('contextMenusDetailTitle');
const listEl = document.getElementById('contextMenusList');
const addSepBtn = document.getElementById('contextMenusAddSepBtn') as HTMLButtonElement | null;
const resetBtn = document.getElementById('contextMenusResetBtn') as HTMLButtonElement | null;
const closeBtn = document.getElementById('contextMenusCloseBtn') as HTMLButtonElement | null;

let activeMenuId: ContextMenuId = CONTEXT_MENU_DEFS[0].id;
let dragFromIndex = -1;

export function isContextMenusPanelOpen(): boolean {
  return isModalOpen('context-menus');
}

function kindBadgeLabel(kind: ContextMenuItemKind): string {
  if (kind === 'toggle') return t('ctxMenu.kind.toggle');
  if (kind === 'submenu') return t('ctxMenu.kind.submenu');
  if (kind === 'tags') return t('ctxMenu.kind.tags');
  return '';
}

function commitLayout(menuId: ContextMenuId, nextLayout: string[]): void {
  const def = getContextMenuDef(menuId);
  if (!def) return;
  const sameAsDefault = nextLayout.length === def.defaultLayout.length
    && nextLayout.every((token, idx) => token === def.defaultLayout[idx]);
  if (sameAsDefault) {
    delete state.contextMenuLayouts[menuId];
  } else {
    state.contextMenuLayouts[menuId] = [...nextLayout];
  }
  scheduleSave();
  renderAll();
}

function renderNav(): void {
  if (!navEl) return;
  navEl.innerHTML = CONTEXT_MENU_DEFS.map((def) => {
    const active = def.id === activeMenuId ? ' active' : '';
    const customDot = isContextMenuCustomized(def.id)
      ? '<span class="ctx-nav-dot" aria-hidden="true"></span>'
      : '';
    return `<button type="button" class="ctx-nav-item${active}" data-ctx-menu-id="${esc(def.id)}">
      <span class="ctx-nav-label">${esc(t(def.labelKey))}</span>
      ${customDot}
    </button>`;
  }).join('');
}

function renderDetail(): void {
  const def = getContextMenuDef(activeMenuId);
  if (!def || !listEl) return;
  if (titleEl) titleEl.textContent = t(def.labelKey);

  const customized = isContextMenuCustomized(activeMenuId);
  if (resetBtn) resetBtn.disabled = !customized;

  const layout = resolveContextMenuLayout(activeMenuId);
  const itemMap = new Map(def.items.map((item) => [item.id, item]));

  listEl.innerHTML = layout.map((token, idx) => {
    const isFirst = idx === 0;
    const isLast = idx === layout.length - 1;
    const upDisabled = isFirst ? ' disabled' : '';
    const downDisabled = isLast ? ' disabled' : '';

    if (token === MENU_SEPARATOR_TOKEN) {
      return `<div class="ctx-row ctx-row-sep" draggable="true" data-ctx-idx="${idx}">
        <span class="ctx-drag-handle" aria-hidden="true">⋮⋮</span>
        <span class="ctx-sep-visual">
          <span class="ctx-sep-line"></span>
          <span class="ctx-sep-text">${esc(t('ctxMenu.separatorLabel'))}</span>
          <span class="ctx-sep-line"></span>
        </span>
        <div class="ctx-row-actions">
          <button type="button" class="ctx-icon-btn" data-ctx-move-up="${idx}"${upDisabled} title="${esc(t('ctxMenu.moveUp'))}" aria-label="${esc(t('ctxMenu.moveUp'))}">↑</button>
          <button type="button" class="ctx-icon-btn" data-ctx-move-down="${idx}"${downDisabled} title="${esc(t('ctxMenu.moveDown'))}" aria-label="${esc(t('ctxMenu.moveDown'))}">↓</button>
          <button type="button" class="ctx-icon-btn danger" data-ctx-remove-sep="${idx}" title="${esc(t('ctxMenu.removeSeparator'))}" aria-label="${esc(t('ctxMenu.removeSeparator'))}">×</button>
        </div>
      </div>`;
    }

    const item = itemMap.get(token);
    if (!item) return '';
    const badgeText = kindBadgeLabel(item.kind);
    const badgeHtml = badgeText ? `<span class="ctx-kind-badge">${esc(badgeText)}</span>` : '';
    const dangerClass = item.danger ? ' danger' : '';

    return `<div class="ctx-row" draggable="true" data-ctx-idx="${idx}">
      <span class="ctx-drag-handle" aria-hidden="true">⋮⋮</span>
      <span class="ctx-row-label${dangerClass}">${esc(t(item.labelKey))}</span>
      ${badgeHtml}
      <div class="ctx-row-actions">
        <button type="button" class="ctx-icon-btn" data-ctx-move-up="${idx}"${upDisabled} title="${esc(t('ctxMenu.moveUp'))}" aria-label="${esc(t('ctxMenu.moveUp'))}">↑</button>
        <button type="button" class="ctx-icon-btn" data-ctx-move-down="${idx}"${downDisabled} title="${esc(t('ctxMenu.moveDown'))}" aria-label="${esc(t('ctxMenu.moveDown'))}">↓</button>
      </div>
    </div>`;
  }).join('');
}

function renderAll(): void {
  renderNav();
  renderDetail();
}

function moveEntry(fromIdx: number, toIdx: number): void {
  const layout = resolveContextMenuLayout(activeMenuId);
  if (fromIdx < 0 || fromIdx >= layout.length || toIdx < 0 || toIdx >= layout.length || fromIdx === toIdx) {
    return;
  }
  const [moved] = layout.splice(fromIdx, 1);
  layout.splice(toIdx, 0, moved);
  commitLayout(activeMenuId, layout);
}

function addSeparator(): void {
  const layout = resolveContextMenuLayout(activeMenuId);
  layout.push(MENU_SEPARATOR_TOKEN);
  commitLayout(activeMenuId, layout);
  if (listEl) listEl.scrollTop = listEl.scrollHeight;
}

function removeSeparator(index: number): void {
  const layout = resolveContextMenuLayout(activeMenuId);
  if (layout[index] !== MENU_SEPARATOR_TOKEN) return;
  layout.splice(index, 1);
  commitLayout(activeMenuId, layout);
}

function resetCurrentMenu(): void {
  if (!state.contextMenuLayouts[activeMenuId]) return;
  delete state.contextMenuLayouts[activeMenuId];
  scheduleSave();
  renderAll();
}

function clearDropIndicators(): void {
  listEl?.querySelectorAll('.drop-before, .drop-after, .dragging').forEach((el) => {
    el.classList.remove('drop-before', 'drop-after', 'dragging');
  });
}

export function openContextMenusPanel(): void {
  if (!backdrop) return;
  hooks.hideAllMenus();
  renderAll();
  pushModal({
    id: 'context-menus',
    element: backdrop,
    onClose: () => {
      void saveNow();
    }
  });
}

export function closeContextMenusPanel(): void {
  popModal('context-menus');
}

export function refreshContextMenusPanelI18n(): void {
  if (!isContextMenusPanelOpen()) return;
  renderAll();
}

export function bindContextMenusPanelEvents(): void {
  if (!backdrop) return;

  closeBtn?.addEventListener('click', closeContextMenusPanel);
  addSepBtn?.addEventListener('click', () => addSeparator());
  resetBtn?.addEventListener('click', () => resetCurrentMenu());

  navEl?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const btn = target?.closest<HTMLElement>('[data-ctx-menu-id]');
    const id = btn?.dataset.ctxMenuId as ContextMenuId | undefined;
    if (!id || id === activeMenuId) return;
    activeMenuId = id;
    renderAll();
  });

  listEl?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const upBtn = target.closest<HTMLElement>('[data-ctx-move-up]');
    if (upBtn) {
      const idx = Number(upBtn.dataset.ctxMoveUp);
      if (Number.isFinite(idx)) moveEntry(idx, idx - 1);
      return;
    }
    const downBtn = target.closest<HTMLElement>('[data-ctx-move-down]');
    if (downBtn) {
      const idx = Number(downBtn.dataset.ctxMoveDown);
      if (Number.isFinite(idx)) moveEntry(idx, idx + 1);
      return;
    }
    const delBtn = target.closest<HTMLElement>('[data-ctx-remove-sep]');
    if (delBtn) {
      const idx = Number(delBtn.dataset.ctxRemoveSep);
      if (Number.isFinite(idx)) removeSeparator(idx);
    }
  });

  listEl?.addEventListener('dragstart', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest<HTMLElement>('.ctx-row');
    if (!row) return;
    const idx = Number(row.dataset.ctxIdx);
    if (!Number.isFinite(idx)) return;
    dragFromIndex = idx;
    row.classList.add('dragging');
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', String(idx));
    }
  });

  listEl?.addEventListener('dragover', (event) => {
    if (dragFromIndex < 0) return;
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest<HTMLElement>('.ctx-row');
    if (!row) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    const rect = row.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    listEl.querySelectorAll('.drop-before, .drop-after').forEach((el) => {
      if (el !== row) el.classList.remove('drop-before', 'drop-after');
    });
    row.classList.toggle('drop-after', after);
    row.classList.toggle('drop-before', !after);
  });

  listEl?.addEventListener('drop', (event) => {
    if (dragFromIndex < 0) return;
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest<HTMLElement>('.ctx-row');
    if (!row) {
      clearDropIndicators();
      dragFromIndex = -1;
      return;
    }
    event.preventDefault();
    const targetIdx = Number(row.dataset.ctxIdx);
    const after = row.classList.contains('drop-after');
    const fromIdx = dragFromIndex;
    clearDropIndicators();
    dragFromIndex = -1;
    if (!Number.isFinite(targetIdx) || fromIdx === targetIdx) return;

    let toIdx = after ? targetIdx + 1 : targetIdx;
    if (fromIdx < toIdx) toIdx -= 1;
    moveEntry(fromIdx, toIdx);
  });

  listEl?.addEventListener('dragend', () => {
    clearDropIndicators();
    dragFromIndex = -1;
  });
}
