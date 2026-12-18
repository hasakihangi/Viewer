import { bridge } from './state.js';

let dict = {};
let lang = 'zh-CN';

export function currentLang() {
  return lang;
}

export async function loadStrings() {
  try {
    const raw = await bridge.getStrings();
    const res = JSON.parse(raw || '{}');
    dict = res.strings || {};
    lang = res.lang || 'zh-CN';
    document.documentElement.lang = lang;
  } catch {
    dict = {};
  }
}

export function t(id, vars) {
  let s = dict[id] ?? id;
  if (vars) {
    for (const k in vars) {
      s = s.split('{' + k + '}').join(String(vars[k]));
    }
  }
  return s;
}

export function applyI18n(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) {
    el.textContent = t(el.dataset.i18n);
  }
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    el.title = t(el.dataset.i18nTitle);
  }
  for (const el of root.querySelectorAll('[data-i18n-aria]')) {
    el.setAttribute('aria-label', t(el.dataset.i18nAria));
  }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
    el.placeholder = t(el.dataset.i18nPlaceholder);
  }
}
