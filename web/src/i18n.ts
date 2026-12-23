import { bridge } from './state.js';
import { I18nClient } from '../vendor/i18n/index.js';

export const i18n = new I18nClient();

export function currentLang(): string {
  return i18n.currentLang();
}

export async function loadStrings(): Promise<void> {
  try {
    const raw = await bridge.getI18nPack();
    const res = JSON.parse(raw || '{}');
    i18n.loadPack(res);
  } catch {
    i18n.loadPack(null);
  }
}

export function t(id: string, vars?: Record<string, string | number>): string {
  return i18n.t(id, vars);
}

export function svg(id: string): string {
  return i18n.svg(id);
}

export function img(id: string): string {
  return i18n.img(id);
}

export function hasSvg(id: string): boolean {
  return i18n.hasSvg(id);
}

export function hasImage(id: string): boolean {
  return i18n.hasImage(id);
}

export function applyI18n(root: ParentNode = document): void {
  i18n.applyDom(root);
}
