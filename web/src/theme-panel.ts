import { t } from './i18n.js';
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

const TYPOGRAPHY_VAR_KEYS = new Set([
  '--font-family',
  '--code-font-family',
  '--text',
  '--muted',
  '--editor-font-size',
  '--editor-line-height',
  '--editor-letter-spacing',
  '--tab-w'
]);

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
  return `<span class="theme-swatch" style="background:${esc(value)}" aria-hidden="true"></span>`;
}

function readComputedVar(style: CSSStyleDeclaration, name: string, fallback: string): string {
  const val = style.getPropertyValue(name).trim();
  return val || fallback;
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

  const rootStyle = getComputedStyle(document.documentElement);
  const schemeLabel = theme.colorScheme === 'dark' ? t('theme.schemeDark') : t('theme.schemeLight');
  const sourceLabel = theme.isUser ? t('theme.sourceUser') : t('theme.sourceBuiltin');

  // 1. Overview / Meta
  const metaRows = [
    { label: t('theme.metaId'), key: 'id', value: theme.id },
    { label: t('theme.metaScheme'), key: 'colorScheme', value: schemeLabel },
    { label: t('theme.metaSource'), key: 'isUser', value: sourceLabel },
    ...(theme.sourcePath ? [{ label: t('theme.metaPath'), key: 'sourcePath', value: theme.sourcePath }] : [])
  ].filter((row) => matches(row.label, row.key, row.value));

  // 2. Typography & Format
  const fontFamily = readComputedVar(rootStyle, '--font-family', rootStyle.fontFamily || 'system-ui');
  const codeFont = readComputedVar(rootStyle, '--code-font-family', 'ui-monospace, monospace');
  const textColor = theme.colors?.['--text'] || readComputedVar(rootStyle, '--text', '');
  const mutedColor = theme.colors?.['--muted'] || readComputedVar(rootStyle, '--muted', '');
  const fontSize = readComputedVar(rootStyle, '--editor-font-size', '15px');
  const lineHeight = readComputedVar(rootStyle, '--editor-line-height', '1.7');
  const letterSpacing = readComputedVar(rootStyle, '--editor-letter-spacing', '0.01em');
  const tabWidth = readComputedVar(rootStyle, '--tab-w', '2em');
  const smoothing = theme.colorScheme === 'dark' ? 'antialiased' : 'auto';

  const typoRows = [
    { label: t('theme.typoFontFamily'), key: '--font-family', value: fontFamily },
    { label: t('theme.typoCodeFont'), key: '--code-font-family', value: codeFont },
    ...(textColor ? [{ label: t('theme.typoTextColor'), key: '--text', value: textColor }] : []),
    ...(mutedColor ? [{ label: t('theme.typoMutedColor'), key: '--muted', value: mutedColor }] : []),
    { label: t('theme.typoFontSize'), key: '--editor-font-size', value: fontSize },
    { label: t('theme.typoLineHeight'), key: '--editor-line-height', value: lineHeight },
    { label: t('theme.typoLetterSpacing'), key: '--editor-letter-spacing', value: letterSpacing },
    { label: t('theme.typoTabWidth'), key: '--tab-w', value: tabWidth },
    { label: t('theme.typoSmoothing'), key: '-webkit-font-smoothing', value: smoothing }
  ].filter((row) => matches(row.label, row.key, row.value));

  // 3. Colors (theme CSS variables excluding typography vars)
  const colorEntries = Object.entries(theme.colors || {})
    .filter(([key]) => !TYPOGRAPHY_VAR_KEYS.has(key))
    .map(([key, value]) => ({ key, value }))
    .filter((row) => matches(row.key, row.key, row.value));

  // 4. Title Bar colors
  const titleBarEntries = Object.entries(theme.titleBar || {})
    .filter(([, value]) => typeof value === 'string' && value.trim().length > 0)
    .map(([key, value]) => ({ key: `titleBar.${key}`, value }))
    .filter((row) => matches(row.key, row.key, row.value));

  const sections: string[] = [];

  if (metaRows.length > 0) {
    sections.push(`<section class="theme-section">
      <h3 class="theme-section-title">${esc(t('theme.sectionMeta'))}</h3>
      <div class="theme-kv-list">
        ${metaRows.map((row) => `<div class="theme-kv-row">
          <span class="theme-kv-label">${esc(row.label)}</span>
          <code class="theme-kv-value" title="${esc(row.value)}">${esc(row.value)}</code>
        </div>`).join('')}
      </div>
    </section>`);
  }

  if (typoRows.length > 0) {
    const previewHtml = !q
      ? `<div class="theme-typo-preview">${esc(t('theme.previewSample'))}</div>`
      : '';
    sections.push(`<section class="theme-section">
      <h3 class="theme-section-title">${esc(t('theme.sectionTypography'))}</h3>
      ${previewHtml}
      <div class="theme-kv-list">
        ${typoRows.map((row) => `<div class="theme-kv-row">
          <span class="theme-kv-label">${esc(row.label)} <span class="theme-kv-key">${esc(row.key)}</span></span>
          <span class="theme-val-wrap">${renderSwatch(row.value)}<code class="theme-kv-value" title="${esc(row.value)}">${esc(row.value)}</code></span>
        </div>`).join('')}
      </div>
    </section>`);
  }

  if (colorEntries.length > 0) {
    sections.push(`<section class="theme-section">
      <h3 class="theme-section-title">${esc(t('theme.sectionColors'))}</h3>
      <div class="theme-kv-list">
        ${colorEntries.map((row) => `<div class="theme-kv-row">
          <span class="theme-kv-label"><code class="theme-var-name">${esc(row.key)}</code></span>
          <span class="theme-val-wrap">${renderSwatch(row.value)}<code class="theme-kv-value" title="${esc(row.value)}">${esc(row.value)}</code></span>
        </div>`).join('')}
      </div>
    </section>`);
  }

  if (titleBarEntries.length > 0) {
    sections.push(`<section class="theme-section">
      <h3 class="theme-section-title">${esc(t('theme.sectionTitleBar'))}</h3>
      <div class="theme-kv-list">
        ${titleBarEntries.map((row) => `<div class="theme-kv-row">
          <span class="theme-kv-label"><code class="theme-var-name">${esc(row.key)}</code></span>
          <span class="theme-val-wrap">${renderSwatch(row.value)}<code class="theme-kv-value" title="${esc(row.value)}">${esc(row.value)}</code></span>
        </div>`).join('')}
      </div>
    </section>`);
  }

  if (sections.length === 0) {
    bodyEl.innerHTML = `<div class="kb-empty">${esc(t('theme.emptyFilter'))}</div>`;
    return;
  }

  bodyEl.innerHTML = sections.join('');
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
