import { bridge } from './state.js';

const DEFAULT_KEYBINDINGS = {
  quickOpen: 'Ctrl+P',
  commandPalette: 'Ctrl+Shift+P',
  toggleStage: 'Ctrl+L',
  playPause: 'Space',
  picturesParent: 'Backspace',
  picturesParentAlt: 'Alt+ArrowUp',
  picturesPrev: 'ArrowLeft',
  picturesNext: 'ArrowRight',
  picturesUp: 'ArrowUp',
  picturesDown: 'ArrowDown',
  picturesOpen: 'Enter',
  notepadSave: 'Ctrl+S',
  notepadSelectAll: 'Ctrl+A',
  notepadCopy: 'Ctrl+C',
  notepadIndent: 'Tab',
  notepadOutdent: 'Shift+Tab',
  notepadHome: 'Home',
  scrollUp: 'Ctrl+ArrowUp',
  scrollDown: 'Ctrl+ArrowDown'
};

let bindings = { ...DEFAULT_KEYBINDINGS };
const parsedCache = new Map();

function normalizeCombo(combo) {
  if (!combo || typeof combo !== 'string') return null;
  if (parsedCache.has(combo)) return parsedCache.get(combo);

  const parts = combo.split('+').map((p) => p.trim()).filter(Boolean);
  const spec = {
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

function eventMatchesKey(event, targetKey) {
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

export async function loadKeybindings() {
  try {
    const raw = await bridge.getKeybindings();
    const data = JSON.parse(raw || '{}');
    if (data && typeof data === 'object') {
      bindings = { ...DEFAULT_KEYBINDINGS, ...data };
      parsedCache.clear();
    }
  } catch {
    bindings = { ...DEFAULT_KEYBINDINGS };
  }
}

export function getKeybinding(actionId) {
  return bindings[actionId] || DEFAULT_KEYBINDINGS[actionId] || '';
}

export function matchesKeybinding(event, actionId) {
  const combo = getKeybinding(actionId);
  const spec = normalizeCombo(combo);
  if (!spec || !spec.key) return false;
  const ctrlPressed = event.ctrlKey || event.metaKey;
  if (spec.ctrl !== ctrlPressed) return false;
  if (spec.shift !== event.shiftKey) return false;
  if (spec.alt !== event.altKey) return false;
  if (!spec.ctrl && spec.meta !== event.metaKey) return false;
  return eventMatchesKey(event, spec.key);
}
