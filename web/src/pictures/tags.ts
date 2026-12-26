import { t } from '../i18n.js';
import type { ContextMenuCheckboxGroupItem } from '../modal.js';
import { bridge, ui, state, hooks, pageView, samePath, normPath, esc } from '../state.js';
import type { NamedPath, TagItem, TagsLoadResponse } from '../types/bridge.js';
import type { DirectoryEntryItem } from '../types/state.js';

export interface TagItemWithCount extends TagItem {
  count?: number;
}

export interface PictureEntry {
  kind: 'dir' | 'image' | 'audio' | 'video';
  name: string;
  path: string;
}

export interface TagFilterOptions {
  lightbox?: boolean;
  reveal?: string;
  pickPaths?: string[];
}

export interface InputModalOptions {
  title?: string;
  value?: string;
  placeholder?: string;
  confirmText?: string;
  onSubmit: (value: string) => Promise<string | null> | string | null;
}

export interface TagDirectoryOpenOptions {
  record?: boolean;
  preserveContext?: boolean;
}

export interface TagDeps {
  openDirectory: (path: string, options?: TagDirectoryOpenOptions) => Promise<void>;
  saveCurrentPictureContext: (options?: { persist?: boolean }) => void;
  renderPictures: () => void;
  closeLightbox: (options?: { preserveContext?: boolean }) => void;
  showLightbox: (options?: { preserveZoom?: boolean }) => void;
  openInputModal: (options: InputModalOptions) => void;
  isAlbumMode: () => boolean;
  getMenuEntries: () => PictureEntry[];
  setDraggedPaths: (paths: string[] | null) => void;
}

interface FilterImagesByTagsResponse {
  images?: NamedPath[];
  pruned?: boolean;
  state?: TagsLoadResponse;
}

interface TagMutationResponse {
  ok?: boolean;
  error?: string;
  state?: TagsLoadResponse;
}

let filterGen = 0;

let deps: TagDeps = {
  openDirectory: async () => {},
  saveCurrentPictureContext: () => {},
  renderPictures: () => {},
  closeLightbox: () => {},
  showLightbox: () => {},
  openInputModal: () => {},
  isAlbumMode: () => false,
  getMenuEntries: () => [],
  setDraggedPaths: () => {}
};

export function initTagDeps(nextDeps: TagDeps): void {
  deps = nextDeps;
}

function getEntries(): PictureEntry[] {
  return state.entries as unknown as PictureEntry[];
}

function setEntries(entries: PictureEntry[]): void {
  state.entries = entries as unknown as DirectoryEntryItem[];
}

function setPicked(indexes: number[]): void {
  state.picked = indexes as unknown as string[];
}

export function isTagFiltering(): boolean {
  return state.activeTagIds.length > 0;
}

export function applyTagState(data: TagsLoadResponse | null | undefined): void {
  if (!data) return;
  state.tags = Array.isArray(data.tags) ? data.tags : [];
  state.tagAssignments = data.assignments && typeof data.assignments === 'object' ? data.assignments : {};
  const valid = new Set(state.tags.map((tag) => tag.id));
  state.activeTagIds = state.activeTagIds.filter((id) => valid.has(id));
  hooks.renderSidebar();
}

export async function loadTags(): Promise<void> {
  try {
    const data = JSON.parse(await bridge.loadTags()) as TagsLoadResponse;
    applyTagState(data);
  } catch {
    state.tags = [];
    state.tagAssignments = {};
  }
}

export function renderTagSidebar(): void {
  const page = pageView();
  if (state.tags.length === 0) {
    ui.tagItems.innerHTML = `<p class="side-empty">${esc(t('sidebar.emptyTags'))}</p>`;
    return;
  }
  ui.tagItems.innerHTML = state.tags.map((rawTag) => {
    const tag = rawTag as TagItemWithCount;
    const active = page === 'pictures' && state.activeTagIds.includes(tag.id);
    const countVal = typeof tag.count === 'number' ? tag.count : 0;
    const count = countVal > 0 ? '<span class="tag-count">' + countVal + '</span>' : '';
    return '<div class="side-row tag-row"><button type="button" class="side-open tag-btn' + (active ? ' active' : '') + '" draggable="true" data-tag-filter="' + esc(tag.id) + '" title="' + esc(tag.name) + '"><span class="tag-name">' + esc(tag.name) + '</span>' + count + '</button><button type="button" class="icon-x" data-tag-rename="' + esc(tag.id) + '" aria-label="' + esc(t('sidebar.renameTagAria')) + '" title="' + esc(t('sidebar.rename')) + '">✎</button><button type="button" class="icon-x" data-tag-delete="' + esc(tag.id) + '" aria-label="' + esc(t('sidebar.deleteTagAria')) + '" title="' + esc(t('sidebar.deleteTagAria')) + '">×</button></div>';
  }).join('');
}

export function renderTagFilterPills(): void {
  ui.tagFilterPills.innerHTML = state.activeTagIds.map((id) => {
    const tag = state.tags.find((tg) => tg.id === id);
    if (!tag) return '';
    return '<button type="button" class="tag-pill" data-unfilter-tag="' + esc(id) + '" title="' + esc(t('pictures.unfilterTitle')) + '">' + esc(tag.name) + ' <span>×</span></button>';
  }).join('');
}

export function buildImageTagMenuItem(
  entries: PictureEntry[],
  onToggled: () => void
): ContextMenuCheckboxGroupItem | null {
  if (deps.isAlbumMode()) return null;
  const imagePaths = entries.filter((e) => e.kind === 'image').map((e) => e.path);
  if (imagePaths.length === 0 || state.tags.length === 0) return null;

  return {
    type: 'checkbox-group',
    id: 'tags',
    label: t('pictures.menuTags'),
    scrollable: true,
    items: state.tags.map((tag) => {
      let hit = 0;
      for (const p of imagePaths) {
        const assigned = state.tagAssignments[normPath(p)];
        if (Array.isArray(assigned) && assigned.includes(tag.id)) hit += 1;
      }
      const mode: 'all' | 'some' | 'none' = hit === imagePaths.length ? 'all' : (hit > 0 ? 'some' : 'none');
      return {
        id: tag.id,
        label: tag.name,
        state: mode,
        closeOnSelect: false,
        onSelect: async () => {
          const assigned = mode !== 'all';
          try {
            const res = JSON.parse(
              await bridge.setImageTag(JSON.stringify({ paths: imagePaths, tagId: tag.id, assigned }))
            ) as TagMutationResponse;
            if (res?.ok && res.state) {
              applyTagState(res.state);
              onToggled();
              if (isTagFiltering()) {
                await refreshTagFilter({ lightbox: state.lightbox && state.lightboxMode === 'gallery' });
              }
            }
          } catch {
            // ignore
          }
        }
      };
    })
  };
}

export function renderImageTagMenu(entries?: PictureEntry[]): void {
  if (deps.isAlbumMode()) {
    ui.imageTagMenu.hidden = true;
    ui.imageTagMenu.innerHTML = '';
    return;
  }
  const sourceEntries = entries ?? deps.getMenuEntries();
  const imagePaths = sourceEntries.filter((e) => e.kind === 'image').map((e) => e.path);
  if (imagePaths.length === 0 || state.tags.length === 0) {
    ui.imageTagMenu.hidden = true;
    ui.imageTagMenu.innerHTML = '';
    return;
  }
  const rows: string[] = ['<div class="menu-sep"></div><div class="menu-label">' + esc(t('pictures.menuTags')) + '</div>'];
  for (const tag of state.tags) {
    let hit = 0;
    for (const p of imagePaths) {
      const assigned = state.tagAssignments[normPath(p)];
      if (Array.isArray(assigned) && assigned.includes(tag.id)) hit += 1;
    }
    const mode = hit === imagePaths.length ? 'all' : (hit > 0 ? 'some' : 'none');
    const mark = mode === 'all' ? '✓' : (mode === 'some' ? '–' : '');
    rows.push('<button type="button" class="menu-check-item' + (mode !== 'none' ? ' checked' : '') + '" data-toggle-tag="' + esc(tag.id) + '" data-tag-mode="' + mode + '"><span class="menu-check">' + mark + '</span><span class="menu-check-text">' + esc(tag.name) + '</span></button>');
  }
  ui.imageTagMenu.innerHTML = rows.join('');
  ui.imageTagMenu.hidden = false;
}

export function clearTagFilter(reopen = true): void {
  if (state.activeTagIds.length === 0) return;
  state.activeTagIds = [];
  hooks.renderSidebar();
  const targetDir = state.picturesDir || state.lastPictureDirectory || state.dir?.path;
  if (reopen && targetDir) {
    void deps.openDirectory(targetDir, { record: false });
  }
}

export async function toggleTagFilter(tagId: string): Promise<void> {
  if (!isTagFiltering()) deps.saveCurrentPictureContext();
  state.albumPath = '';
  state.imageListPath = '';
  const idx = state.activeTagIds.indexOf(tagId);
  if (idx >= 0) state.activeTagIds.splice(idx, 1);
  else state.activeTagIds.push(tagId);
  hooks.showView('pictures');
  hooks.renderSidebar();
  if (state.activeTagIds.length === 0) {
    const targetDir = state.picturesDir || state.lastPictureDirectory || state.dir?.path;
    if (targetDir) await deps.openDirectory(targetDir, { record: false, preserveContext: true });
    return;
  }
  await refreshTagFilter();
}

export async function refreshTagFilter(options: TagFilterOptions = {}): Promise<void> {
  const gen = ++filterGen;
  const keep = options.lightbox === true;
  const reveal = options.reveal || '';
  if (!keep) deps.closeLightbox();
  let result: FilterImagesByTagsResponse;
  try {
    result = JSON.parse(await bridge.filterImagesByTags(JSON.stringify({ tagIds: state.activeTagIds }))) as FilterImagesByTagsResponse;
  } catch {
    result = { images: [] };
  }
  if (gen !== filterGen || state.activeTagIds.length === 0) return;
  if (result.pruned && result.state) applyTagState(result.state);
  const entries: PictureEntry[] = (result.images || []).map((item) => ({ kind: 'image', name: item.name, path: item.path }));
  setEntries(entries);
  if (reveal) state.selectedImage = reveal;
  state.selectedIndex = entries.findIndex((entry) => samePath(entry.path, state.selectedImage));
  let picked: number[] = state.selectedIndex >= 0 ? [state.selectedIndex] : [];
  state.anchor = state.selectedIndex;
  if (Array.isArray(options.pickPaths) && options.pickPaths.length > 0) {
    const pickPaths = options.pickPaths;
    picked = [];
    entries.forEach((entry, index) => {
      if (pickPaths.some((p) => samePath(p, entry.path))) picked.push(index);
    });
    if (picked.length > 0) {
      state.selectedIndex = picked[0];
      state.anchor = picked[0];
      state.selectedImage = entries[state.selectedIndex].path;
    }
  }
  setPicked(picked);
  deps.renderPictures();
  if (keep) {
    const entry = getEntries()[state.selectedIndex];
    if (entry?.kind === 'image') {
      state.lightbox = true;
      state.lightboxMode = 'gallery';
      ui.lightbox.hidden = false;
      deps.showLightbox();
    } else {
      deps.closeLightbox();
    }
  }
}

export async function createTag(name: string): Promise<string | null> {
  let res: TagMutationResponse;
  try {
    res = JSON.parse(await bridge.createTag(name)) as TagMutationResponse;
  } catch {
    return t('tags.createFailed');
  }
  if (!res?.ok) return res?.error || t('tags.createFailed');
  applyTagState(res.state);
  return null;
}

export async function renameTag(tagId: string, newName: string): Promise<string | null> {
  let res: TagMutationResponse;
  try {
    res = JSON.parse(await bridge.renameTag(tagId, newName)) as TagMutationResponse;
  } catch {
    return t('tags.renameFailed');
  }
  if (!res?.ok) return res?.error || t('tags.renameFailed');
  applyTagState(res.state);
  if (isTagFiltering()) deps.renderPictures();
  return null;
}

export async function deleteTag(tagId: string): Promise<void> {
  const wasFiltering = state.activeTagIds.includes(tagId);
  let res: TagMutationResponse;
  try {
    res = JSON.parse(await bridge.deleteTag(tagId)) as TagMutationResponse;
  } catch {
    return;
  }
  if (!res?.ok) return;
  applyTagState(res.state);
  if (wasFiltering) {
    if (state.activeTagIds.length > 0) await refreshTagFilter();
    else {
      const targetDir = state.picturesDir || state.lastPictureDirectory || state.dir?.path;
      if (targetDir) await deps.openDirectory(targetDir, { record: false });
    }
  }
}

export function promptCreateTag(): void {
  deps.openInputModal({
    title: t('tags.newTitle'),
    placeholder: t('tags.newPlaceholder'),
    confirmText: t('pictures.create'),
    onSubmit: (value) => createTag(value)
  });
}

export function promptRenameTag(tagId: string): void {
  const tag = state.tags.find((tg) => tg.id === tagId);
  if (!tag) return;
  deps.openInputModal({
    title: t('tags.renameTitle'),
    value: tag.name,
    placeholder: t('tags.renamePlaceholder'),
    confirmText: t('tags.save'),
    onSubmit: (value) => renameTag(tagId, value)
  });
}

export async function removeTag(tagId: string): Promise<void> {
  await deleteTag(tagId);
}

export function bindTagEvents(): void {
  ui.clearTagFilterBtn.addEventListener('click', () => clearTagFilter(true));
  ui.tagFilterPills.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const pill = target?.closest<HTMLElement>('[data-unfilter-tag]');
    const tagId = pill?.dataset.unfilterTag;
    if (!tagId) return;
    void toggleTagFilter(tagId);
  });

  ui.addTagBtn.addEventListener('click', () => promptCreateTag());
  ui.tagItems.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const del = target.closest<HTMLElement>('[data-tag-delete]');
    if (del?.dataset.tagDelete) {
      void removeTag(del.dataset.tagDelete);
      return;
    }
    const ren = target.closest<HTMLElement>('[data-tag-rename]');
    if (ren?.dataset.tagRename) {
      promptRenameTag(ren.dataset.tagRename);
      return;
    }
    const btn = target.closest<HTMLElement>('[data-tag-filter]');
    if (!btn?.dataset.tagFilter) return;
    void toggleTagFilter(btn.dataset.tagFilter);
  });

  ui.tagItems.addEventListener('dragstart', (event) => {
    const btn = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tag-filter]') : null;
    const tagId = btn?.dataset.tagFilter;
    if (!tagId) {
      event.preventDefault();
      return;
    }
    const paths: string[] = [];
    for (const [imgPath, ids] of Object.entries(state.tagAssignments || {})) {
      if (Array.isArray(ids) && ids.includes(tagId)) paths.push(imgPath);
    }
    if (paths.length === 0) {
      event.preventDefault();
      return;
    }
    deps.setDraggedPaths(paths);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('text/plain', paths.join('\n'));
    }
  });

  ui.tagItems.addEventListener('dragend', () => {
    deps.setDraggedPaths(null);
  });

  ui.imageTagMenu.addEventListener('click', async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const btn = target?.closest<HTMLElement>('[data-toggle-tag]');
    if (!btn) return;
    const tagId = btn.dataset.toggleTag;
    if (!tagId) return;
    const mode = btn.dataset.tagMode;
    const assigned = mode !== 'all';
    const imagePaths = deps.getMenuEntries().filter((e) => e.kind === 'image').map((e) => e.path);
    if (imagePaths.length === 0) return;
    try {
      const res = JSON.parse(await bridge.setImageTag(JSON.stringify({ paths: imagePaths, tagId, assigned }))) as TagMutationResponse;
      if (res?.ok && res.state) {
        applyTagState(res.state);
        renderImageTagMenu();
        if (isTagFiltering()) {
          await refreshTagFilter({ lightbox: state.lightbox && state.lightboxMode === 'gallery' });
        }
      }
    } catch {
      // ignore
    }
  });
}
