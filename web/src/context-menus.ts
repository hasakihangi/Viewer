import type { ContextMenuItem } from './modal.js';
import { state } from './state.js';

export const MENU_SEPARATOR_TOKEN = '---';

export type ContextMenuId =
  | 'notepadTree'
  | 'pictures'
  | 'lyricsVideo'
  | 'mediaList'
  | 'notepadEditor'
  | 'notepadTable'
  | 'quickNoteTitle';

export type ContextMenuItemKind = 'action' | 'toggle' | 'submenu' | 'tags';

export interface ContextMenuItemDef {
  id: string;
  labelKey: string;
  kind: ContextMenuItemKind;
  danger?: boolean;
}

export interface ContextMenuDef {
  id: ContextMenuId;
  labelKey: string;
  items: readonly ContextMenuItemDef[];
  defaultLayout: readonly string[];
}

export const CONTEXT_MENU_DEFS: readonly ContextMenuDef[] = [
  {
    id: 'notepadTree',
    labelKey: 'ctxMenu.group.notepadTree',
    items: [
      { id: 'popout', labelKey: 'notepad.menuPopout', kind: 'action' },
      { id: 'pin', labelKey: 'notepad.menuPin', kind: 'action' },
      { id: 'tags', labelKey: 'notepad.menuTags', kind: 'submenu' },
      { id: 'unlink', labelKey: 'notepad.menuUnlink', kind: 'action' },
      { id: 'newNote', labelKey: 'sidebar.newNote', kind: 'action' },
      { id: 'newFolder', labelKey: 'sidebar.newFolder', kind: 'action' },
      { id: 'newAlbum', labelKey: 'sidebar.newAlbum', kind: 'action' },
      { id: 'quickNoteFolder', labelKey: 'notepad.menuQuickNoteFolder', kind: 'action' },
      { id: 'copyPath', labelKey: 'notepad.menuCopyPath', kind: 'action' },
      { id: 'reveal', labelKey: 'notepad.menuReveal', kind: 'action' },
      { id: 'copyToNewNote', labelKey: 'notepad.menuCopyToNewNote', kind: 'action' },
      { id: 'newLinkedNote', labelKey: 'notepad.menuNewLinkedNote', kind: 'action' },
      { id: 'rename', labelKey: 'sidebar.rename', kind: 'action' },
      { id: 'delete', labelKey: 'pictures.menuDelete', kind: 'action', danger: true }
    ],
    defaultLayout: [
      'popout',
      'pin',
      'tags',
      'unlink',
      MENU_SEPARATOR_TOKEN,
      'newNote',
      'newFolder',
      'newAlbum',
      'quickNoteFolder',
      MENU_SEPARATOR_TOKEN,
      'copyPath',
      'reveal',
      MENU_SEPARATOR_TOKEN,
      'copyToNewNote',
      'newLinkedNote',
      'rename',
      'delete'
    ]
  },
  {
    id: 'pictures',
    labelKey: 'ctxMenu.group.pictures',
    items: [
      { id: 'addNote', labelKey: 'pictures.menuAddNote', kind: 'action' },
      { id: 'newFolder', labelKey: 'pictures.menuNewFolder', kind: 'action' },
      { id: 'rename', labelKey: 'sidebar.rename', kind: 'action' },
      { id: 'revealInFolder', labelKey: 'pictures.menuRevealInFolder', kind: 'action' },
      { id: 'copy', labelKey: 'pictures.menuCopy', kind: 'action' },
      { id: 'cut', labelKey: 'pictures.menuCut', kind: 'action' },
      { id: 'paste', labelKey: 'pictures.menuPaste', kind: 'action' },
      { id: 'delete', labelKey: 'pictures.menuDelete', kind: 'action', danger: true },
      { id: 'tags', labelKey: 'pictures.menuTags', kind: 'tags' }
    ],
    defaultLayout: [
      'addNote',
      'newFolder',
      'rename',
      'revealInFolder',
      MENU_SEPARATOR_TOKEN,
      'copy',
      'cut',
      'paste',
      'delete',
      MENU_SEPARATOR_TOKEN,
      'tags'
    ]
  },
  {
    id: 'lyricsVideo',
    labelKey: 'ctxMenu.group.lyricsVideo',
    items: [
      { id: 'note', labelKey: 'lyrics.addNote', kind: 'action' },
      { id: 'openVideoPlaylist', labelKey: 'lyrics.openVideoPlaylist', kind: 'action' },
      { id: 'videoSubBelow', labelKey: 'lyrics.videoSubBelow', kind: 'toggle' },
      { id: 'dictManage', labelKey: 'lyrics.dictManageMenu', kind: 'action' },
      { id: 'videoClarity', labelKey: 'lyrics.videoClarityMenu', kind: 'submenu' }
    ],
    defaultLayout: [
      'note',
      'openVideoPlaylist',
      MENU_SEPARATOR_TOKEN,
      'videoSubBelow',
      'dictManage',
      MENU_SEPARATOR_TOKEN,
      'videoClarity'
    ]
  },
  {
    id: 'mediaList',
    labelKey: 'ctxMenu.group.mediaList',
    items: [
      { id: 'reveal', labelKey: 'media.revealInExplorer', kind: 'action' },
      { id: 'removePlaylist', labelKey: 'sidebar.remove', kind: 'action', danger: true }
    ],
    defaultLayout: ['reveal', 'removePlaylist']
  },
  {
    id: 'notepadEditor',
    labelKey: 'ctxMenu.group.notepadEditor',
    items: [
      { id: 'copy', labelKey: 'pictures.menuCopy', kind: 'action' },
      { id: 'cut', labelKey: 'pictures.menuCut', kind: 'action' },
      { id: 'delete', labelKey: 'pictures.menuDelete', kind: 'action', danger: true }
    ],
    defaultLayout: ['copy', 'cut', 'delete']
  },
  {
    id: 'notepadTable',
    labelKey: 'ctxMenu.group.notepadTable',
    items: [
      { id: 'insertRowAbove', labelKey: 'notepad.tableInsertRowAbove', kind: 'action' },
      { id: 'insertRowBelow', labelKey: 'notepad.tableInsertRowBelow', kind: 'action' },
      { id: 'deleteRow', labelKey: 'notepad.tableDeleteRow', kind: 'action', danger: true },
      { id: 'insertColLeft', labelKey: 'notepad.tableInsertColLeft', kind: 'action' },
      { id: 'insertColRight', labelKey: 'notepad.tableInsertColRight', kind: 'action' },
      { id: 'deleteCol', labelKey: 'notepad.tableDeleteCol', kind: 'action', danger: true },
      { id: 'deleteTable', labelKey: 'notepad.tableDelete', kind: 'action', danger: true }
    ],
    defaultLayout: [
      'insertRowAbove',
      'insertRowBelow',
      'deleteRow',
      MENU_SEPARATOR_TOKEN,
      'insertColLeft',
      'insertColRight',
      'deleteCol',
      MENU_SEPARATOR_TOKEN,
      'deleteTable'
    ]
  },
  {
    id: 'quickNoteTitle',
    labelKey: 'ctxMenu.group.quickNoteTitle',
    items: [
      { id: 'copyPath', labelKey: 'notepad.menuCopyPath', kind: 'action' },
      { id: 'rename', labelKey: 'sidebar.rename', kind: 'action' },
      { id: 'delete', labelKey: 'pictures.menuDelete', kind: 'action', danger: true }
    ],
    defaultLayout: ['copyPath', 'rename', 'delete']
  }
];

const DEF_BY_ID = new Map<ContextMenuId, ContextMenuDef>(
  CONTEXT_MENU_DEFS.map((def) => [def.id, def])
);

export function getContextMenuDef(menuId: ContextMenuId): ContextMenuDef | undefined {
  return DEF_BY_ID.get(menuId);
}

export function normalizeLayoutEntries(menuId: ContextMenuId, raw?: readonly string[] | null): string[] {
  const def = DEF_BY_ID.get(menuId);
  if (!def) return [];
  const validIds = new Set(def.items.map((item) => item.id));
  const source = Array.isArray(raw) && raw.length > 0 ? raw : def.defaultLayout;
  const result: string[] = [];
  const seen = new Set<string>();

  for (const entry of source) {
    if (entry === MENU_SEPARATOR_TOKEN) {
      result.push(MENU_SEPARATOR_TOKEN);
      continue;
    }
    if (validIds.has(entry) && !seen.has(entry)) {
      seen.add(entry);
      result.push(entry);
    }
  }

  for (const item of def.items) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      result.push(item.id);
    }
  }
  return result;
}

export function resolveContextMenuLayout(menuId: ContextMenuId): string[] {
  const saved = state.contextMenuLayouts?.[menuId];
  return normalizeLayoutEntries(menuId, saved);
}

export function isContextMenuCustomized(menuId: ContextMenuId): boolean {
  const saved = state.contextMenuLayouts?.[menuId];
  if (!Array.isArray(saved) || saved.length === 0) return false;
  const def = DEF_BY_ID.get(menuId);
  if (!def) return false;
  const resolved = normalizeLayoutEntries(menuId, saved);
  if (resolved.length !== def.defaultLayout.length) return true;
  return resolved.some((token, idx) => token !== def.defaultLayout[idx]);
}

export function applyContextMenuLayout(
  menuId: ContextMenuId,
  itemsById: Readonly<Record<string, ContextMenuItem | null | undefined>>
): ContextMenuItem[] {
  const layout = resolveContextMenuLayout(menuId);
  const output: ContextMenuItem[] = [];
  const used = new Set<string>();

  for (const token of layout) {
    if (token === MENU_SEPARATOR_TOKEN) {
      output.push({ type: 'separator' });
      continue;
    }
    const item = itemsById[token];
    if (item) {
      used.add(token);
      output.push(item);
    }
  }

  for (const [id, item] of Object.entries(itemsById)) {
    if (item && !used.has(id)) {
      output.push(item);
    }
  }

  return output;
}

export function cleanContextMenuLayoutsMap(raw: unknown): Record<string, string[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, string[]> = {};
  for (const [key, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!DEF_BY_ID.has(key as ContextMenuId) || !Array.isArray(val)) continue;
    const cleaned = val
      .filter((entry): entry is string => typeof entry === 'string' && !!entry.trim())
      .map((entry) => entry.trim());
    if (cleaned.length > 0) {
      result[key] = cleaned;
    }
  }
  return result;
}
