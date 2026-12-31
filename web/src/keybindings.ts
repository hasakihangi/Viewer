import { rawBridge, parseBridgeJson } from './bridge.js';
import { t } from './i18n.js';

export type ShortcutScopeId = 'global' | 'pictures' | 'lightbox' | 'media' | 'notepad' | 'codeBlock';

export type KeybindingAction =
  | 'quickOpen'
  | 'commandPalette'
  | 'openKeybindings'
  | 'toggleStage'
  | 'scrollUp'
  | 'scrollDown'
  | 'picturesParent'
  | 'picturesPrev'
  | 'picturesNext'
  | 'picturesUp'
  | 'picturesDown'
  | 'picturesOpen'
  | 'lightboxPrev'
  | 'lightboxNext'
  | 'lightboxZoomIn'
  | 'lightboxZoomOut'
  | 'lightboxZoomReset'
  | 'playPause'
  | 'seekBackward'
  | 'seekForward'
  | 'repeatPrev'
  | 'repeatNext'
  | 'notepadNewNote'
  | 'notepadSave'
  | 'notepadUndo'
  | 'notepadRedo'
  | 'notepadSelectAll'
  | 'notepadSelectAllDocument'
  | 'notepadCopy'
  | 'notepadCut'
  | 'notepadIndent'
  | 'notepadOutdent'
  | 'notepadHome'
  | 'codeUndo'
  | 'codeRedo'
  | 'codeBlockIndent'
  | 'codeBlockOutdent'
  | 'codeMoveLineUp'
  | 'codeMoveLineDown'
  | 'codeDupLineUp'
  | 'codeDupLineDown'
  | 'codeInsertLineBelow'
  | 'codeInsertLineAbove'
  | 'codeExit';

export interface ShortcutGroupMeta {
  id: ShortcutScopeId;
  titleKey: string;
  descKey: string;
}

export interface ShortcutSpec {
  id: KeybindingAction;
  scope: ShortcutScopeId;
  labelKey: string;
  defaultKeys: readonly string[];
  /** Legacy flat config keys merged into this action for backward compatibility. */
  legacyAliases?: readonly string[];
}

export interface ShortcutItemView {
  id: KeybindingAction;
  scope: ShortcutScopeId;
  label: string;
  keys: string[];
  displayKeys: string[];
  isCustom: boolean;
}

export interface ShortcutGroupView {
  id: ShortcutScopeId;
  title: string;
  description: string;
  items: ShortcutItemView[];
}

export const SHORTCUT_GROUPS: readonly ShortcutGroupMeta[] = [
  { id: 'global', titleKey: 'kb.group.global', descKey: 'kb.group.globalDesc' },
  { id: 'pictures', titleKey: 'kb.group.pictures', descKey: 'kb.group.picturesDesc' },
  { id: 'lightbox', titleKey: 'kb.group.lightbox', descKey: 'kb.group.lightboxDesc' },
  { id: 'media', titleKey: 'kb.group.media', descKey: 'kb.group.mediaDesc' },
  { id: 'notepad', titleKey: 'kb.group.notepad', descKey: 'kb.group.notepadDesc' },
  { id: 'codeBlock', titleKey: 'kb.group.codeBlock', descKey: 'kb.group.codeBlockDesc' }
];

export const SHORTCUT_REGISTRY: readonly ShortcutSpec[] = [
  // Global
  { id: 'quickOpen', scope: 'global', labelKey: 'kb.act.quickOpen', defaultKeys: ['Ctrl+P'] },
  { id: 'commandPalette', scope: 'global', labelKey: 'kb.act.commandPalette', defaultKeys: ['Ctrl+Shift+P'] },
  { id: 'openKeybindings', scope: 'global', labelKey: 'kb.act.openKeybindings', defaultKeys: ['Ctrl+K'] },
  { id: 'toggleStage', scope: 'global', labelKey: 'kb.act.toggleStage', defaultKeys: ['Ctrl+L'] },
  { id: 'scrollUp', scope: 'global', labelKey: 'kb.act.scrollUp', defaultKeys: ['Ctrl+ArrowUp'] },
  { id: 'scrollDown', scope: 'global', labelKey: 'kb.act.scrollDown', defaultKeys: ['Ctrl+ArrowDown'] },

  // Pictures
  { id: 'picturesParent', scope: 'pictures', labelKey: 'kb.act.picturesParent', defaultKeys: ['Backspace', 'Alt+ArrowUp'], legacyAliases: ['picturesParentAlt'] },
  { id: 'picturesPrev', scope: 'pictures', labelKey: 'kb.act.picturesPrev', defaultKeys: ['ArrowLeft'] },
  { id: 'picturesNext', scope: 'pictures', labelKey: 'kb.act.picturesNext', defaultKeys: ['ArrowRight'] },
  { id: 'picturesUp', scope: 'pictures', labelKey: 'kb.act.picturesUp', defaultKeys: ['ArrowUp'] },
  { id: 'picturesDown', scope: 'pictures', labelKey: 'kb.act.picturesDown', defaultKeys: ['ArrowDown'] },
  { id: 'picturesOpen', scope: 'pictures', labelKey: 'kb.act.picturesOpen', defaultKeys: ['Enter'] },

  // Lightbox
  { id: 'lightboxPrev', scope: 'lightbox', labelKey: 'kb.act.lightboxPrev', defaultKeys: ['ArrowLeft'] },
  { id: 'lightboxNext', scope: 'lightbox', labelKey: 'kb.act.lightboxNext', defaultKeys: ['ArrowRight'] },
  { id: 'lightboxZoomIn', scope: 'lightbox', labelKey: 'kb.act.lightboxZoomIn', defaultKeys: ['Ctrl+=', 'Ctrl++', 'Ctrl+NumpadAdd'] },
  { id: 'lightboxZoomOut', scope: 'lightbox', labelKey: 'kb.act.lightboxZoomOut', defaultKeys: ['Ctrl+-', 'Ctrl+_', 'Ctrl+NumpadSubtract'] },
  { id: 'lightboxZoomReset', scope: 'lightbox', labelKey: 'kb.act.lightboxZoomReset', defaultKeys: ['Ctrl+0', 'Ctrl+Numpad0'] },

  // Media & Subtitles
  { id: 'playPause', scope: 'media', labelKey: 'kb.act.playPause', defaultKeys: ['Space'] },
  { id: 'seekBackward', scope: 'media', labelKey: 'kb.act.seekBackward', defaultKeys: ['ArrowLeft'] },
  { id: 'seekForward', scope: 'media', labelKey: 'kb.act.seekForward', defaultKeys: ['ArrowRight'] },
  { id: 'repeatPrev', scope: 'media', labelKey: 'kb.act.repeatPrev', defaultKeys: ['ArrowLeft'] },
  { id: 'repeatNext', scope: 'media', labelKey: 'kb.act.repeatNext', defaultKeys: ['ArrowRight'] },

  // Notepad
  { id: 'notepadNewNote', scope: 'notepad', labelKey: 'kb.act.notepadNewNote', defaultKeys: ['Ctrl+N'] },
  { id: 'notepadSave', scope: 'notepad', labelKey: 'kb.act.notepadSave', defaultKeys: ['Ctrl+S'] },
  { id: 'notepadUndo', scope: 'notepad', labelKey: 'kb.act.notepadUndo', defaultKeys: ['Ctrl+Z'] },
  { id: 'notepadRedo', scope: 'notepad', labelKey: 'kb.act.notepadRedo', defaultKeys: ['Ctrl+Y', 'Ctrl+Shift+Z'] },
  { id: 'notepadSelectAll', scope: 'notepad', labelKey: 'kb.act.notepadSelectAll', defaultKeys: ['Ctrl+A'] },
  { id: 'notepadSelectAllDocument', scope: 'notepad', labelKey: 'kb.act.notepadSelectAllDocument', defaultKeys: ['Ctrl+Shift+A'] },
  { id: 'notepadCopy', scope: 'notepad', labelKey: 'kb.act.notepadCopy', defaultKeys: ['Ctrl+C'] },
  { id: 'notepadCut', scope: 'notepad', labelKey: 'kb.act.notepadCut', defaultKeys: ['Ctrl+X'] },
  { id: 'notepadIndent', scope: 'notepad', labelKey: 'kb.act.notepadIndent', defaultKeys: ['Tab'] },
  { id: 'notepadOutdent', scope: 'notepad', labelKey: 'kb.act.notepadOutdent', defaultKeys: ['Shift+Tab'] },
  { id: 'notepadHome', scope: 'notepad', labelKey: 'kb.act.notepadHome', defaultKeys: ['Home'] },

  // Code Block
  { id: 'codeUndo', scope: 'codeBlock', labelKey: 'kb.act.codeUndo', defaultKeys: ['Ctrl+Z'] },
  { id: 'codeRedo', scope: 'codeBlock', labelKey: 'kb.act.codeRedo', defaultKeys: ['Ctrl+Y', 'Ctrl+Shift+Z'] },
  { id: 'codeBlockIndent', scope: 'codeBlock', labelKey: 'kb.act.codeBlockIndent', defaultKeys: ['Ctrl+]'] },
  { id: 'codeBlockOutdent', scope: 'codeBlock', labelKey: 'kb.act.codeBlockOutdent', defaultKeys: ['Ctrl+['] },
  { id: 'codeMoveLineUp', scope: 'codeBlock', labelKey: 'kb.act.codeMoveLineUp', defaultKeys: ['Alt+ArrowUp'] },
  { id: 'codeMoveLineDown', scope: 'codeBlock', labelKey: 'kb.act.codeMoveLineDown', defaultKeys: ['Alt+ArrowDown'] },
  { id: 'codeDupLineUp', scope: 'codeBlock', labelKey: 'kb.act.codeDupLineUp', defaultKeys: ['Shift+Alt+ArrowUp'] },
  { id: 'codeDupLineDown', scope: 'codeBlock', labelKey: 'kb.act.codeDupLineDown', defaultKeys: ['Shift+Alt+ArrowDown'] },
  { id: 'codeInsertLineBelow', scope: 'codeBlock', labelKey: 'kb.act.codeInsertLineBelow', defaultKeys: ['Ctrl+Enter'] },
  { id: 'codeInsertLineAbove', scope: 'codeBlock', labelKey: 'kb.act.codeInsertLineAbove', defaultKeys: ['Ctrl+Shift+Enter'] },
  { id: 'codeExit', scope: 'codeBlock', labelKey: 'kb.act.codeExit', defaultKeys: ['Escape'] }
];

const SPEC_BY_ID = new Map<string, ShortcutSpec>(SHORTCUT_REGISTRY.map((s) => [s.id, s]));
const SCOPE_IDS = new Set<string>(SHORTCUT_GROUPS.map((g) => g.id));

interface ComboSpec {
  ctrl: boolean;
  shift: boolean;
  alt: boolean;
  meta: boolean;
  key: string;
}

let activeBindings = new Map<string, string[]>();
const parsedCache = new Map<string, ComboSpec>();

function resetToDefaults(): void {
  activeBindings = new Map<string, string[]>();
  for (const spec of SHORTCUT_REGISTRY) {
    activeBindings.set(spec.id, [...spec.defaultKeys]);
  }
  parsedCache.clear();
}

resetToDefaults();

function parseKeyList(raw: unknown): string[] | null {
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    return trimmed ? [trimmed] : [];
  }
  if (Array.isArray(raw)) {
    const list = raw
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => item.trim());
    return [...new Set(list)];
  }
  return null;
}

/**
 * Splits a key combo string like "Ctrl+Shift+P", "Ctrl++", or "Alt+ArrowUp" into tokens.
 */
function splitComboTokens(combo: string): string[] {
  const trimmed = combo.trim();
  if (!trimmed) return [];
  if (trimmed === '+') return ['+'];

  const tokens: string[] = [];
  let buf = '';
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];
    if (ch === '+') {
      if (buf.trim()) {
        tokens.push(buf.trim());
        buf = '';
      } else if (i === trimmed.length - 1 || trimmed[i - 1] === '+') {
        tokens.push('+');
      }
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) tokens.push(buf.trim());
  return tokens;
}

function normalizeCombo(combo: string): ComboSpec | null {
  if (!combo || typeof combo !== 'string') return null;
  const cached = parsedCache.get(combo);
  if (cached) return cached;

  const parts = splitComboTokens(combo);
  const spec: ComboSpec = {
    ctrl: false,
    shift: false,
    alt: false,
    meta: false,
    key: ''
  };
  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === 'ctrl' || lower === 'control') spec.ctrl = true;
    else if (lower === 'shift') spec.shift = true;
    else if (lower === 'alt') spec.alt = true;
    else if (lower === 'meta' || lower === 'cmd' || lower === 'win') spec.meta = true;
    else spec.key = part;
  }
  parsedCache.set(combo, spec);
  return spec;
}

function eventMatchesKey(event: KeyboardEvent, targetKey: string): boolean {
  if (!targetKey) return false;
  const lower = targetKey.toLowerCase();
  if (lower === 'space') return event.code === 'Space' || event.key === ' ';
  if (targetKey.length === 1 && /[a-z]/i.test(targetKey)) {
    return event.code === 'Key' + targetKey.toUpperCase() || event.key.toLowerCase() === lower;
  }
  if (targetKey.length === 1 && /[0-9]/.test(targetKey)) {
    return event.code === 'Digit' + targetKey || event.key === targetKey;
  }
  return event.key.toLowerCase() === lower || event.code.toLowerCase() === lower;
}

function eventMatchesCombo(event: KeyboardEvent, combo: string): boolean {
  const spec = normalizeCombo(combo);
  if (!spec || !spec.key) return false;
  const ctrlPressed = event.ctrlKey || event.metaKey;
  if (spec.ctrl !== ctrlPressed) return false;
  if (spec.alt !== event.altKey) return false;
  if (!spec.ctrl && spec.meta !== event.metaKey) return false;
  // Shifted punctuation like "+" or "_" naturally sets event.shiftKey on standard keyboards.
  const isShiftedPunctuation = spec.key === '+' || spec.key === '_';
  if (!isShiftedPunctuation && spec.shift !== event.shiftKey) return false;
  return eventMatchesKey(event, spec.key);
}

export async function loadKeybindings(): Promise<void> {
  resetToDefaults();
  try {
    const data = parseBridgeJson<Record<string, unknown>>(await rawBridge.getKeybindings(), {});
    if (!data || typeof data !== 'object') return;

    // 1. Apply grouped overrides: { global: { ... }, notepad: { ... }, ... }
    for (const [scopeKey, value] of Object.entries(data)) {
      if (!SCOPE_IDS.has(scopeKey) || !value || typeof value !== 'object' || Array.isArray(value)) continue;
      const groupObj = value as Record<string, unknown>;
      for (const [actionId, rawKeys] of Object.entries(groupObj)) {
        const keys = parseKeyList(rawKeys);
        if (keys !== null) activeBindings.set(actionId, keys);
      }
    }

    // 2. Apply legacy flat overrides: { quickOpen: "Ctrl+O", picturesParentAlt: "Alt+ArrowUp", ... }
    const legacyAppend = new Map<string, string[]>();
    for (const [key, value] of Object.entries(data)) {
      if (SCOPE_IDS.has(key)) continue;
      const keys = parseKeyList(value);
      if (keys === null) continue;
      if (SPEC_BY_ID.has(key)) {
        activeBindings.set(key, keys);
      } else {
        const aliased = SHORTCUT_REGISTRY.find((s) => s.legacyAliases?.includes(key));
        if (aliased) {
          const prev = legacyAppend.get(aliased.id) || [];
          legacyAppend.set(aliased.id, [...prev, ...keys]);
        }
      }
    }
    for (const [actionId, extraKeys] of legacyAppend) {
      const cur = activeBindings.get(actionId) || [];
      activeBindings.set(actionId, [...new Set([...cur, ...extraKeys])]);
    }
    parsedCache.clear();
  } catch {
    resetToDefaults();
  }
}

export function getKeybindingList(actionId: KeybindingAction | string): string[] {
  const list = activeBindings.get(actionId);
  if (list) return list;
  const spec = SPEC_BY_ID.get(actionId);
  return spec ? [...spec.defaultKeys] : [];
}

export function getKeybinding(actionId: KeybindingAction | string): string {
  const list = getKeybindingList(actionId);
  return list[0] || '';
}

export function matchesKeybinding(event: KeyboardEvent, actionId: KeybindingAction | string): boolean {
  const combos = getKeybindingList(actionId);
  for (const combo of combos) {
    if (eventMatchesCombo(event, combo)) return true;
  }
  return false;
}

const PRETTY_KEY_MAP: Record<string, string> = {
  arrowup: '↑',
  arrowdown: '↓',
  arrowleft: '←',
  arrowright: '→',
  escape: 'Esc',
  backspace: 'Backspace',
  space: 'Space',
  enter: 'Enter',
  tab: 'Tab',
  home: 'Home',
  numpadadd: 'Num +',
  numpadsubtract: 'Num −',
  numpad0: 'Num 0',
  '-': '−'
};

export function formatKeyCombo(combo: string): string {
  const tokens = splitComboTokens(combo);
  return tokens
    .map((tok) => {
      const lower = tok.toLowerCase();
      if (lower === 'ctrl' || lower === 'control') return 'Ctrl';
      if (lower === 'shift') return 'Shift';
      if (lower === 'alt') return 'Alt';
      if (lower === 'meta' || lower === 'cmd' || lower === 'win') return 'Win';
      if (PRETTY_KEY_MAP[lower]) return PRETTY_KEY_MAP[lower];
      return tok.length === 1 ? tok.toUpperCase() : tok;
    })
    .join(' + ');
}

function sameKeyLists(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i].toLowerCase() !== b[i].toLowerCase()) return false;
  }
  return true;
}

export function getShortcutGroupsView(): ShortcutGroupView[] {
  return SHORTCUT_GROUPS.map((group) => {
    const items: ShortcutItemView[] = SHORTCUT_REGISTRY
      .filter((spec) => spec.scope === group.id)
      .map((spec) => {
        const keys = getKeybindingList(spec.id);
        return {
          id: spec.id,
          scope: spec.scope,
          label: t(spec.labelKey),
          keys,
          displayKeys: keys.map(formatKeyCombo),
          isCustom: !sameKeyLists(keys, spec.defaultKeys)
        };
      });
    return {
      id: group.id,
      title: t(group.titleKey),
      description: t(group.descKey),
      items
    };
  });
}
