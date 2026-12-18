import { t } from './i18n.js';
import { bridge, state, hooks, esc } from './state.js';
import {
  getThemes, getCurrentThemeId, getThemeLabel,
  loadAndApplyThemes, applyThemeObject, selectTheme
} from './theme.js';

const backdrop = document.getElementById('commandPalette');
const input = document.getElementById('paletteInput');
const listEl = document.getElementById('paletteList');

let mode = 'notes'; // 'notes' | 'commands' | 'themes'
let allNotes = [];
let items = [];
let activeIndex = 0;
let previewRevertTheme = null;
let loadToken = 0;

export function isPaletteOpen() {
  return !!backdrop && !backdrop.hidden;
}

function fuzzyScore(text, query) {
  const target = String(text || '').toLowerCase();
  const q = String(query || '').toLowerCase().trim();
  if (!q) return 1;
  if (target === q) return 1000;
  if (target.startsWith(q)) return 800 - (target.length - q.length);
  const idx = target.indexOf(q);
  if (idx >= 0) return 500 - idx * 2 - (target.length - q.length) * 0.1;

  // Subsequence fuzzy match.
  let qi = 0;
  let score = 100;
  let lastMatch = -1;
  for (let i = 0; i < target.length && qi < q.length; i++) {
    if (target[i] === q[qi]) {
      if (lastMatch === i - 1) score += 12;
      lastMatch = i;
      qi++;
    }
  }
  return qi === q.length ? score - (target.length - q.length) * 0.2 : 0;
}

function updatePlaceholder() {
  if (!input) return;
  if (mode === 'themes') input.placeholder = t('palette.themePlaceholder');
  else if (mode === 'commands') input.placeholder = t('palette.commandPlaceholder');
  else input.placeholder = t('palette.searchNotesPlaceholder');
}

function previewThemeAt(index) {
  if (mode !== 'themes') return;
  const item = items[index];
  if (item && item.theme) {
    applyThemeObject(item.theme);
  }
}

function renderList() {
  if (!listEl) return;
  if (items.length === 0) {
    let emptyMsg = t('palette.noNotes');
    if (mode === 'notes' && !state.notepadRootDirectory) emptyMsg = t('palette.noRoot');
    else if (mode === 'commands' || mode === 'themes') emptyMsg = t('palette.noCommands');
    listEl.innerHTML = `<div class="palette-empty">${esc(emptyMsg)}</div>`;
    return;
  }

  activeIndex = Math.max(0, Math.min(activeIndex, items.length - 1));
  listEl.innerHTML = items.map((item, idx) => {
    const active = idx === activeIndex ? ' active' : '';
    const sub = item.sub ? `<span class="palette-item-sub">${esc(item.sub)}</span>` : '';
    const badge = item.badge ? `<span class="palette-item-badge">${esc(item.badge)}</span>` : '';
    return `<button type="button" class="palette-item${active}" data-palette-index="${idx}">
      <span class="palette-item-main">
        <span class="palette-item-title">${esc(item.title)}</span>
        ${sub}
      </span>
      ${badge}
    </button>`;
  }).join('');

  const activeEl = listEl.querySelector('.palette-item.active');
  if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
}

function rebuildItems() {
  const rawVal = input ? input.value : '';

  if (mode === 'themes') {
    const q = rawVal.trim().toLowerCase();
    const curId = previewRevertTheme ? previewRevertTheme.id : getCurrentThemeId();
    const list = getThemes()
      .map((theme) => {
        const label = getThemeLabel(theme);
        const searchKey = `${label} ${theme.name || ''} ${theme.id || ''}`;
        const score = q ? fuzzyScore(searchKey, q) : 1;
        return { theme, label, score };
      })
      .filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score);

    items = list.map((entry) => ({
      kind: 'theme',
      title: entry.label,
      sub: entry.theme.id,
      badge: entry.theme.id === curId ? t('palette.currentTag') : '',
      theme: entry.theme
    }));
    const curIdx = items.findIndex((i) => i.theme.id === curId);
    activeIndex = !q && curIdx >= 0 ? curIdx : 0;
    renderList();
    previewThemeAt(activeIndex);
    return;
  }

  if (rawVal.startsWith('>')) {
    mode = 'commands';
    updatePlaceholder();
    const q = rawVal.slice(1).trim().toLowerCase();
    const commands = [
      {
        kind: 'command',
        id: 'selectTheme',
        title: t('palette.cmdTheme'),
        keywords: `${t('palette.cmdTheme')} theme color theme 主题 颜色主题 カラーテーマ`
      }
    ];
    items = commands
      .map((cmd) => ({ ...cmd, score: q ? fuzzyScore(cmd.keywords, q) : 1 }))
      .filter((cmd) => cmd.score > 0)
      .sort((a, b) => b.score - a.score);
    activeIndex = 0;
    renderList();
    return;
  }

  mode = 'notes';
  updatePlaceholder();
  const q = rawVal.trim();
  if (!state.notepadRootDirectory) {
    items = [];
    activeIndex = 0;
    renderList();
    return;
  }

  items = allNotes
    .map((note) => {
      const titleScore = fuzzyScore(note.name, q);
      const folderScore = q && note.folder ? fuzzyScore(note.folder, q) * 0.5 : 0;
      const score = q ? Math.max(titleScore, folderScore) : (note.updatedAt || 1);
      return { note, score };
    })
    .filter((entry) => !q || entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 60)
    .map((entry) => ({
      kind: 'note',
      title: entry.note.name,
      sub: entry.note.folder || '',
      path: entry.note.path
    }));
  activeIndex = 0;
  renderList();
}

async function activateItem(index) {
  const item = items[index];
  if (!item) return;

  if (item.kind === 'note') {
    closePalette(false);
    if (hooks.openNoteByPath) {
      await hooks.openNoteByPath(item.path);
    }
    return;
  }

  if (item.kind === 'command' && item.id === 'selectTheme') {
    await loadAndApplyThemes();
    const all = getThemes();
    previewRevertTheme = all.find((x) => x.id === getCurrentThemeId()) || null;
    mode = 'themes';
    if (input) {
      input.value = '';
      input.focus();
    }
    updatePlaceholder();
    rebuildItems();
    return;
  }

  if (item.kind === 'theme' && item.theme) {
    previewRevertTheme = null;
    await selectTheme(item.theme.id);
    closePalette(false);
  }
}

export async function openPalette(initialMode = 'notes') {
  if (!backdrop || !input) return;
  hooks.hideAllMenus();
  previewRevertTheme = null;
  mode = initialMode === 'commands' ? 'commands' : 'notes';
  input.value = mode === 'commands' ? '>' : '';
  updatePlaceholder();
  backdrop.hidden = false;
  input.focus();
  input.setSelectionRange(input.value.length, input.value.length);

  rebuildItems();

  if (state.notepadRootDirectory) {
    const token = ++loadToken;
    try {
      const raw = await bridge.notepadListAllNotes(state.notepadRootDirectory);
      if (token !== loadToken || backdrop.hidden) return;
      const res = JSON.parse(raw || '{}');
      allNotes = res.ok && Array.isArray(res.notes) ? res.notes : [];
      if (mode === 'notes') rebuildItems();
    } catch {
      allNotes = [];
    }
  } else {
    allNotes = [];
  }
}

export function closePalette(revertPreview = true) {
  if (!backdrop || backdrop.hidden) return;
  if (revertPreview && previewRevertTheme) {
    applyThemeObject(previewRevertTheme);
  }
  previewRevertTheme = null;
  backdrop.hidden = true;
}

export function bindPaletteEvents() {
  if (!backdrop || !input || !listEl) return;

  backdrop.addEventListener('pointerdown', (event) => {
    if (event.target === backdrop) closePalette(true);
  });

  input.addEventListener('input', () => {
    rebuildItems();
  });

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      closePalette(true);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (items.length > 0) {
        activeIndex = (activeIndex + 1) % items.length;
        renderList();
        previewThemeAt(activeIndex);
      }
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (items.length > 0) {
        activeIndex = (activeIndex - 1 + items.length) % items.length;
        renderList();
        previewThemeAt(activeIndex);
      }
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      activateItem(activeIndex);
      return;
    }
    if (event.key === 'Backspace' && mode === 'themes' && input.value === '') {
      event.preventDefault();
      if (previewRevertTheme) {
        applyThemeObject(previewRevertTheme);
        previewRevertTheme = null;
      }
      mode = 'commands';
      input.value = '>';
      updatePlaceholder();
      rebuildItems();
    }
  });

  listEl.addEventListener('click', (event) => {
    const btn = event.target.closest('[data-palette-index]');
    if (!btn) return;
    const idx = Number(btn.dataset.paletteIndex);
    if (Number.isFinite(idx)) activateItem(idx);
  });

  listEl.addEventListener('mousemove', (event) => {
    const btn = event.target.closest('[data-palette-index]');
    if (!btn) return;
    const idx = Number(btn.dataset.paletteIndex);
    if (Number.isFinite(idx) && idx !== activeIndex) {
      activeIndex = idx;
      for (const el of listEl.querySelectorAll('.palette-item')) {
        el.classList.toggle('active', Number(el.dataset.paletteIndex) === activeIndex);
      }
      previewThemeAt(activeIndex);
    }
  });
}
