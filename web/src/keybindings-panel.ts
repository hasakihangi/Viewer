import { t } from './i18n.js';
import { pushModal, popModal, isModalOpen } from './modal.js';
import { esc, hooks } from './state.js';
import { getShortcutGroupsView, matchesKeybinding } from './keybindings.js';

const backdrop = document.getElementById('keybindingsModal');
const searchInput = document.getElementById('keybindingsSearch') as HTMLInputElement | null;
const bodyEl = document.getElementById('keybindingsBody');
const closeBtn = document.getElementById('keybindingsCloseBtn') as HTMLButtonElement | null;

export function isKeybindingsPanelOpen(): boolean {
  return isModalOpen('keybindings');
}

function renderKeyCapsHtml(displayKeys: string[]): string {
  if (displayKeys.length === 0) return '<span class="kb-unbound">—</span>';
  return displayKeys
    .map((combo) => {
      const parts = combo.split(' + ');
      const kbdHtml = parts.map((p) => `<kbd class="kb-key">${esc(p)}</kbd>`).join('<span class="kb-plus">+</span>');
      return `<span class="kb-combo">${kbdHtml}</span>`;
    })
    .join('<span class="kb-sep">/</span>');
}

function renderList(): void {
  if (!bodyEl) return;
  const q = (searchInput?.value || '').trim().toLowerCase();
  const groups = getShortcutGroupsView();

  const sections: string[] = [];
  for (const group of groups) {
    const matchedItems = group.items.filter((item) => {
      if (!q) return true;
      const hay = `${group.title} ${group.id} ${item.label} ${item.id} ${item.keys.join(' ')} ${item.displayKeys.join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
    if (matchedItems.length === 0) continue;

    const rowsHtml = matchedItems
      .map((item) => {
        const badge = item.isCustom ? `<span class="kb-custom-badge">${esc(t('kb.customBadge'))}</span>` : '';
        return `<div class="kb-row" data-kb-id="${esc(item.id)}">
          <div class="kb-row-info">
            <span class="kb-row-label">${esc(item.label)}</span>
            ${badge}
          </div>
          <div class="kb-row-keys">${renderKeyCapsHtml(item.displayKeys)}</div>
        </div>`;
      })
      .join('');

    sections.push(`<section class="kb-group" data-kb-scope="${esc(group.id)}">
      <header class="kb-group-head">
        <span class="kb-group-title">${esc(group.title)}</span>
        <span class="kb-group-desc">${esc(group.description)}</span>
      </header>
      <div class="kb-group-list">${rowsHtml}</div>
    </section>`);
  }

  if (sections.length === 0) {
    bodyEl.innerHTML = `<div class="kb-empty">${esc(t('kb.empty'))}</div>`;
    return;
  }
  bodyEl.innerHTML = sections.join('');
}

export function openKeybindingsPanel(): void {
  if (!backdrop) return;
  hooks.hideAllMenus();
  if (searchInput) searchInput.value = '';
  renderList();
  pushModal({
    id: 'keybindings',
    element: backdrop,
    onKeyDown: (event) => {
      if (matchesKeybinding(event, 'openKeybindings')) {
        closeKeybindingsPanel();
        return true;
      }
    }
  });
  searchInput?.focus();
}

export function closeKeybindingsPanel(): void {
  popModal('keybindings');
}

export function refreshKeybindingsPanelI18n(): void {
  if (!isKeybindingsPanelOpen()) return;
  renderList();
}

export function bindKeybindingsPanelEvents(): void {
  if (!backdrop) return;

  closeBtn?.addEventListener('click', closeKeybindingsPanel);

  searchInput?.addEventListener('input', () => {
    renderList();
  });
}
