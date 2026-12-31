import { i18n, t } from './i18n.js';
import { pushModal, popModal, isModalOpen } from './modal.js';
import { esc, hooks } from './state.js';
import {
  getThemes,
  getCurrentThemeId,
  getThemeLabel,
  loadAndApplyThemes,
  selectTheme
} from './theme.js';
import type { ThemeDefinition } from './types/bridge.js';

const backdrop = document.getElementById('themeModal');
const closeBtn = document.getElementById('themeModalCloseBtn') as HTMLButtonElement | null;
const navEl = document.getElementById('themePanelNav');
const detailTitleEl = document.getElementById('themePanelDetailTitle');
const searchInput = document.getElementById('themePanelSearch') as HTMLInputElement | null;
const bodyEl = document.getElementById('themePanelBody');

export function isThemePanelOpen(): boolean {
  return isModalOpen('themePanel');
}

function getActiveTheme(): ThemeDefinition | undefined {
  const all = getThemes();
  const curId = getCurrentThemeId();
  return all.find((item) => item.id === curId) || all[0];
}

function isColorLike(value: string): boolean {
  const v = value.trim();
  return (
    /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(v) ||
    /^(rgba?|hsla?)\(/i.test(v)
  );
}

function renderSwatch(value: string): string {
  if (!isColorLike(value)) return '';
  return `<span class="theme-swatch" data-swatch="${esc(value)}" aria-hidden="true"></span>`;
}

function applySwatches(container: ParentNode): void {
  for (const el of container.querySelectorAll<HTMLElement>('[data-swatch]')) {
    const color = el.dataset.swatch;
    if (color) {
      el.style.backgroundColor = color;
    }
  }
}

function getSectionTitle(sectionKey: string): string {
  const i18nKey = `theme.section.${sectionKey}`;
  if (i18n.hasString(i18nKey)) {
    return `${t(i18nKey)} (${sectionKey})`;
  }
  return sectionKey;
}

function renderNav(): void {
  if (!navEl) return;
  const all = getThemes();
  const curId = getCurrentThemeId();
  navEl.innerHTML = all
    .map((theme) => {
      const active = theme.id === curId ? ' active' : '';
      const label = getThemeLabel(theme);
      const badge = theme.id === curId
        ? `<span class="theme-nav-badge">${esc(t('palette.currentTag'))}</span>`
        : '';
      return `<button type="button" class="ctx-nav-item theme-nav-item${active}" data-theme-id="${esc(theme.id)}">
        <span class="theme-nav-copy">
          <span class="theme-nav-name">${esc(label)}</span>
          <span class="theme-nav-id">${esc(theme.id)}</span>
        </span>
        ${badge}
      </button>`;
    })
    .join('');
}

function renderDetail(): void {
  if (!bodyEl) return;
  const theme = getActiveTheme();
  if (!theme) {
    bodyEl.innerHTML = '';
    return;
  }

  if (detailTitleEl) {
    detailTitleEl.textContent = getThemeLabel(theme);
  }

  const q = (searchInput?.value || '').trim().toLowerCase();
  const matches = (label: string, key: string, value: string): boolean => {
    if (!q) return true;
    return `${label} ${key} ${value}`.toLowerCase().includes(q);
  };

  const schemeLabel = theme.colorScheme === 'dark' ? t('theme.schemeDark') : t('theme.schemeLight');
  const sourceLabel = theme.isUser ? t('theme.sourceUser') : t('theme.sourceBuiltin');

  const metaRows = [
    { label: t('theme.metaId'), key: 'id', value: theme.id },
    { label: t('theme.metaScheme'), key: 'colorScheme', value: schemeLabel },
    { label: t('theme.metaSource'), key: 'isUser', value: sourceLabel },
    ...(theme.sourcePath ? [{ label: t('theme.metaPath'), key: 'sourcePath', value: theme.sourcePath }] : [])
  ].filter((row) => matches(row.label, row.key, row.value));

  const htmlSections: string[] = [];

  if (metaRows.length > 0) {
    htmlSections.push(`<section class="theme-section">
      <h3 class="theme-section-title">${esc(t('theme.sectionMeta'))}</h3>
      <div class="theme-kv-list">
        ${metaRows.map((row) => `<div class="theme-kv-row">
          <span class="theme-kv-label">${esc(row.label)}</span>
          <code class="theme-kv-value" title="${esc(row.value)}">${esc(row.value)}</code>
        </div>`).join('')}
      </div>
    </section>`);
  }

  // Render JSON sections 1:1 in their original order
  const rawSections = theme.sections || {};
  for (const [sectionKey, entries] of Object.entries(rawSections)) {
    if (!entries || typeof entries !== 'object') continue;
    const sectionTitle = getSectionTitle(sectionKey);
    const rows = Object.entries(entries)
      .filter(([, value]) => typeof value === 'string' && value.trim().length > 0)
      .map(([key, value]) => ({ key, fullKey: `${sectionKey}.${key}`, value }))
      .filter((row) => matches(sectionTitle, row.fullKey, row.value));

    if (rows.length === 0) continue;

    const previewHtml = !q && sectionKey === 'editor'
      ? `<div class="theme-typo-preview">${esc(t('theme.previewSample'))}</div>`
      : '';

    htmlSections.push(`<section class="theme-section">
      <h3 class="theme-section-title">${esc(sectionTitle)}</h3>
      ${previewHtml}
      <div class="theme-kv-list">
        ${rows.map((row) => `<div class="theme-kv-row">
          <span class="theme-kv-label"><code class="theme-var-name">${esc(row.key)}</code></span>
          <span class="theme-val-wrap">${renderSwatch(row.value)}<code class="theme-kv-value" title="${esc(row.value)}">${esc(row.value)}</code></span>
        </div>`).join('')}
      </div>
    </section>`);
  }

  if (htmlSections.length === 0) {
    bodyEl.innerHTML = `<div class="kb-empty">${esc(t('theme.emptyFilter'))}</div>`;
    return;
  }

  bodyEl.innerHTML = htmlSections.join('');
  applySwatches(bodyEl);
}

function renderAll(): void {
  renderNav();
  renderDetail();
}

export async function openThemePanel(): Promise<void> {
  if (!backdrop) return;
  hooks.hideAllMenus();
  await loadAndApplyThemes();
  if (searchInput) searchInput.value = '';
  renderAll();
  pushModal({
    id: 'themePanel',
    element: backdrop
  });
  searchInput?.focus();
}

export function closeThemePanel(): void {
  popModal('themePanel');
}

export function refreshThemePanel(): void {
  if (!isThemePanelOpen()) return;
  renderAll();
}

export function bindThemePanelEvents(): void {
  if (!backdrop) return;

  closeBtn?.addEventListener('click', closeThemePanel);

  searchInput?.addEventListener('input', () => {
    renderDetail();
  });

  navEl?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const btn = target?.closest<HTMLElement>('[data-theme-id]');
    const id = btn?.dataset.themeId;
    if (!id || id === getCurrentThemeId()) return;
    void (async () => {
      const ok = await selectTheme(id);
      if (ok) renderAll();
    })();
  });
}
