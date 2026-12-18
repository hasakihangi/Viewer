import { bridge } from './state.js';
import { currentLang } from './i18n.js';

let themes = [];
let currentThemeId = 'light';

export function getThemes() {
  return themes;
}

export function getCurrentThemeId() {
  return currentThemeId;
}

export function getThemeLabel(theme) {
  if (!theme) return '';
  const lang = currentLang();
  if (theme.labels && typeof theme.labels === 'object') {
    if (theme.labels[lang]) return theme.labels[lang];
    if (theme.labels['zh-CN']) return theme.labels['zh-CN'];
    if (theme.labels.en) return theme.labels.en;
  }
  return theme.name || theme.id || '';
}

export function applyThemeObject(theme) {
  if (!theme || typeof theme !== 'object') return;
  const root = document.documentElement;
  if (theme.colorScheme === 'dark' || theme.colorScheme === 'light') {
    root.style.colorScheme = theme.colorScheme;
    root.dataset.themeScheme = theme.colorScheme;
  }
  if (theme.id) {
    root.dataset.theme = theme.id;
    currentThemeId = theme.id;
  }
  if (theme.colors && typeof theme.colors === 'object') {
    for (const [key, value] of Object.entries(theme.colors)) {
      if (key.startsWith('--') && typeof value === 'string') {
        root.style.setProperty(key, value);
      }
    }
  }
}

export async function loadAndApplyThemes() {
  try {
    const raw = await bridge.listThemes();
    const res = JSON.parse(raw || '{}');
    if (Array.isArray(res.themes)) {
      themes = res.themes;
    }
    if (typeof res.currentId === 'string' && res.currentId) {
      currentThemeId = res.currentId;
    }
    const active = themes.find((item) => item.id === currentThemeId) || themes[0];
    if (active) applyThemeObject(active);
  } catch {
    // Keep CSS default light theme.
  }
}

export async function selectTheme(id) {
  try {
    const raw = await bridge.setTheme(id);
    const res = JSON.parse(raw || '{}');
    if (res.ok && res.theme) {
      applyThemeObject(res.theme);
      return true;
    }
  } catch {
    // Ignore errors.
  }
  return false;
}
