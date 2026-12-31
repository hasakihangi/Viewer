import { rawBridge, parseBridgeJson } from './bridge.js';
import { i18n, t } from './i18n.js';
import type { SetThemeResponse, ThemeDefinition, ThemeListResponse } from './types/bridge.js';

let themes: ThemeDefinition[] = [];
let currentThemeId = 'light';
let appliedVarKeys = new Set<string>();

export function getThemes(): ThemeDefinition[] {
  return themes;
}

export function getCurrentThemeId(): string {
  return currentThemeId;
}

export function getCurrentTheme(): ThemeDefinition | undefined {
  return themes.find((item) => item.id === currentThemeId) || themes[0];
}

export function getThemeLabel(theme: ThemeDefinition | null | undefined): string {
  if (!theme) return '';
  if (theme.id) {
    const key = `theme.name.${theme.id}`;
    if (i18n.hasString(key)) return t(key);
  }
  return theme.name || theme.id || '';
}

export function applyThemeObject(theme: ThemeDefinition | null | undefined): void {
  if (!theme || typeof theme !== 'object') return;
  const root = document.documentElement;
  if (theme.colorScheme === 'dark' || theme.colorScheme === 'light') {
    root.style.colorScheme = theme.colorScheme;
    root.dataset.themeScheme = theme.colorScheme;
  }
  const fallbackMermaidTheme = theme.colorScheme === 'dark' ? 'dark' : 'default';
  root.dataset.mermaidTheme = theme.mermaidTheme || fallbackMermaidTheme;
  if (theme.id) {
    root.dataset.theme = theme.id;
    currentThemeId = theme.id;
  }
  const nextKeys = new Set<string>();
  const vars = theme.cssVars || theme.colors;
  if (vars && typeof vars === 'object') {
    for (const [key, value] of Object.entries(vars)) {
      if (key.startsWith('--') && typeof value === 'string') {
        root.style.setProperty(key, value);
        nextKeys.add(key);
      }
    }
  }
  for (const prevKey of appliedVarKeys) {
    if (!nextKeys.has(prevKey)) {
      root.style.removeProperty(prevKey);
    }
  }
  appliedVarKeys = nextKeys;
}

export async function loadAndApplyThemes(): Promise<void> {
  try {
    const res = parseBridgeJson<ThemeListResponse>(await rawBridge.listThemes(), {});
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

export async function selectTheme(id: string): Promise<boolean> {
  try {
    const res = parseBridgeJson<SetThemeResponse>(await rawBridge.setTheme(id), {});
    if (res.ok && res.theme) {
      applyThemeObject(res.theme);
      return true;
    }
  } catch {
    // Ignore errors.
  }
  return false;
}
