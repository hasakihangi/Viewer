import { t } from './i18n.js';
import { iconSvg } from './icons.js';
import { pushModal, popModal, showContextMenu } from './modal.js';
import type { ContextMenuItem } from './modal.js';
import { applyContextMenuLayout } from './context-menus.js';
import {
  bridge, ui, folderSvg, state, hooks, currentTrack,
  samePath, normPath, baseName, esc, mediaUrl, thumbUrl, positionPopup, saveNow, scheduleSave
} from './state.js';
import { resolveLyricsBackground } from './lyrics.js';
import type { DirectoryListResponse, NamedPath } from './types/bridge.js';
import type { DirectoryEntryItem } from './types/state.js';
import {
  initTagDeps,
  isTagFiltering,
  loadTags,
  renderTagSidebar,
  renderTagFilterPills,
  renderImageTagMenu,
  buildImageTagMenuItem,
  clearTagFilter,
  toggleTagFilter,
  refreshTagFilter,
  createTag,
  renameTag,
  deleteTag,
  promptCreateTag,
  promptRenameTag,
  removeTag,
  bindTagEvents,
  type InputModalOptions,
  type PictureEntry,
  type TagFilterOptions
} from './pictures/tags.js';
import {
  initLightboxDeps,
  getLightboxViewState,
  setPendingLightboxRestore,
  isImageNoteCapable,
  stepLightboxZoom,
  resetLightboxToDefault,
  openLightbox,
  openCoverLightbox,
  showLightbox,
  closeLightbox,
  updateFolderArrows,
  refreshEdges,
  stepLightbox,
  bindLightboxEvents,
  addNoteForMenuImage,
  type CloseLightboxOptions,
  type LightboxRestoreState
} from './pictures/lightbox.js';

export type { InputModalOptions, PictureEntry, TagFilterOptions, CloseLightboxOptions, LightboxRestoreState };

export interface OpenDirectoryOptions {
  record?: boolean;
  fallback?: boolean;
  album?: boolean;
  albumRoot?: string;
  imageList?: boolean;
  imageListRoot?: string;
  preserveAlbum?: boolean;
  reveal?: string;
  lightbox?: boolean;
  preserveContext?: boolean;
  pickPaths?: string[];
  restoreScrollTop?: number;
  restoreZoom?: LightboxRestoreState | null;
  force?: boolean;
}

interface PictureSession {
  currentDir: string;
  selectedImage: string;
  lightbox: boolean;
  scrollTop: number;
  zoom: number;
  panX: number;
  panY: number;
}

interface ImageListRuntimeState {
  scrollTop: number;
  zoom: number;
  panX: number;
  panY: number;
}

interface ImageClipboardState {
  op: 'copy' | 'cut';
  paths: string[];
}

interface DropTargetInfo {
  tile: HTMLElement;
  entry: PictureEntry;
  paths: string[];
}

interface CreateFolderResponse {
  ok?: boolean;
  error?: string;
  paths?: string[];
}

interface RenameFolderResponse {
  ok?: boolean;
  error?: string;
  path?: string;
}

interface MoveIntoResponse {
  ok?: boolean;
  paths?: string[];
}

interface StageImagesResponse {
  ok?: boolean;
}

interface PasteImagesResponse {
  ok?: boolean;
  op?: string;
  paths?: string[];
}

const audioTileSvg = iconSvg('music-tile', 38);
const videoTileSvg = iconSvg('video-tile', 38);
const videoPlayOverlaySvg = iconSvg('play', 20);
const folderBadgeSvg = iconSvg('folder-solid', 15);

function fileExtBadge(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot <= 0 || dot >= name.length - 1) return '';
  return name.slice(dot + 1).toUpperCase().slice(0, 5);
}

function naturalNameCompare(a: string, b: string): number {
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });
}

let dirGen = 0;
let menuTargets: string[] = [];
let menuEntries: PictureEntry[] = [];
let imageClip: ImageClipboardState | null = null;
let dragPaths: string[] | null = null;
let suppressClick = false;
let modalHandler: ((value: string) => Promise<string | null> | string | null) | null = null;

// Isolated picture context sessions
const picturesSession: PictureSession = {
  currentDir: '',
  selectedImage: '',
  lightbox: false,
  scrollTop: 0,
  zoom: 1,
  panX: 0,
  panY: 0
};
const albumSessions = new Map<string, PictureSession>();
const imageListRuntime = new Map<string, ImageListRuntimeState>();

function getEntries(): PictureEntry[] {
  return state.entries as unknown as PictureEntry[];
}

function setEntries(entries: PictureEntry[]): void {
  state.entries = entries as unknown as DirectoryEntryItem[];
}

function getPicked(): number[] {
  return state.picked as unknown as number[];
}

function setPicked(indexes: number[]): void {
  state.picked = indexes as unknown as string[];
}

export function saveCurrentPictureContext({ persist = true }: { persist?: boolean } = {}): void {
  if (isTagFiltering()) return;
  const currentDir = state.dir?.path || '';
  const selectedImage = state.selectedImage || '';
  const lightbox = !!(state.lightbox && state.lightboxMode === 'gallery');
  const scrollTop = ui.pictureScroll ? ui.pictureScroll.scrollTop : 0;
  const viewState = getLightboxViewState(lightbox);

  if (isImageListMode()) {
    const rootPath = state.imageListPath;
    const key = normPath(rootPath);
    if (!key) return;
    if (!state.imageListStates || typeof state.imageListStates !== 'object') state.imageListStates = {};
    const prev = state.imageListStates[key];
    const next = {
      rootPath,
      currentDir: currentDir || rootPath,
      selectedImage,
      lightbox
    };
    const changed = !prev
      || !samePath(prev.rootPath, next.rootPath)
      || !samePath(prev.currentDir, next.currentDir)
      || !samePath(prev.selectedImage, next.selectedImage)
      || prev.lightbox !== next.lightbox;
    state.imageListStates[key] = next;
    imageListRuntime.set(key, {
      scrollTop,
      zoom: viewState.zoom,
      panX: viewState.panX,
      panY: viewState.panY
    });
    if (persist && changed) scheduleSave();
    return;
  }

  if (isAlbumMode()) {
    const key = normPath(state.albumPath);
    if (!key) return;
    albumSessions.set(key, {
      currentDir: currentDir || state.albumPath,
      selectedImage,
      lightbox,
      scrollTop,
      zoom: viewState.zoom,
      panX: viewState.panX,
      panY: viewState.panY
    });
    return;
  }

  if (currentDir) picturesSession.currentDir = currentDir;
  picturesSession.selectedImage = selectedImage;
  picturesSession.lightbox = lightbox;
  picturesSession.scrollTop = scrollTop;
  picturesSession.zoom = viewState.zoom;
  picturesSession.panX = viewState.panX;
  picturesSession.panY = viewState.panY;
}

export function isDraggingPicture(): boolean {
  return !!dragPaths;
}

export function getDraggedPicturePaths(): string[] {
  return Array.isArray(dragPaths) ? [...dragPaths] : [];
}

export function clearDraggedPicturePaths(): void {
  dragPaths = null;
}

export function openInputModal({ title, value = '', placeholder = '', confirmText, onSubmit }: InputModalOptions): void {
  hooks.hideAllMenus();
  modalHandler = onSubmit;
  ui.inputModalTitle.textContent = title || '';
  ui.inputModalField.value = value;
  ui.inputModalField.placeholder = placeholder;
  ui.inputModalOk.textContent = confirmText ?? t('modal.ok');
  ui.inputModalError.hidden = true;
  ui.inputModalError.textContent = '';
  pushModal({
    id: 'input',
    element: ui.inputModal,
    onClose: () => {
      ui.inputModalError.hidden = true;
      ui.inputModalError.textContent = '';
      modalHandler = null;
    }
  });
  requestAnimationFrame(() => {
    ui.inputModalField.focus();
    ui.inputModalField.select();
  });
}

export function closeInputModal(): void {
  popModal('input');
}

export function isAlbumMode(): boolean {
  return !!state.albumPath;
}

export function isImageListMode(): boolean {
  return !!state.imageListPath;
}

function isScopedPictureMode(): boolean {
  return isAlbumMode() || isImageListMode();
}

function rememberDirectory(path: string): void {
  state.lastPictureDirectory = path;
  hooks.renderSidebar();
  void saveNow();
}

export async function openAlbum(albumPath: string, options: OpenDirectoryOptions = {}): Promise<void> {
  if (!albumPath) return;
  if (!options.force && state.view === 'pictures' && !isTagFiltering() && samePath(state.albumPath, albumPath)) {
    return;
  }
  if (!samePath(state.albumPath, albumPath) || isTagFiltering()) {
    saveCurrentPictureContext();
  }
  const saved = albumSessions.get(normPath(albumPath)) || null;
  const targetDir = saved?.currentDir || albumPath;
  const reveal = options.reveal ?? saved?.selectedImage ?? '';
  const wantLightbox = options.lightbox ?? (saved?.lightbox === true && !!reveal);
  await openDirectory(targetDir, {
    ...options,
    record: false,
    album: true,
    albumRoot: albumPath,
    reveal,
    lightbox: wantLightbox,
    preserveContext: true,
    restoreScrollTop: options.restoreScrollTop ?? saved?.scrollTop,
    restoreZoom: wantLightbox ? saved : null
  });
}

export async function openImageList(folderPath: string, options: OpenDirectoryOptions = {}): Promise<void> {
  if (!folderPath) return;
  if (!options.force && state.view === 'pictures' && !isTagFiltering() && samePath(state.imageListPath, folderPath)) {
    hooks.ensureListTab?.('image', folderPath);
    hooks.showView('pictures');
    return;
  }
  if (!samePath(state.imageListPath, folderPath) || isTagFiltering()) {
    saveCurrentPictureContext();
  }
  const key = normPath(folderPath);
  const saved = state.imageListStates?.[key] || null;
  const rt = imageListRuntime.get(key) || null;
  const targetDir = saved?.currentDir || folderPath;
  const reveal = options.reveal ?? saved?.selectedImage ?? '';
  const wantLightbox = options.lightbox ?? (saved?.lightbox === true && !!reveal);
  await openDirectory(targetDir, {
    ...options,
    record: false,
    imageList: true,
    imageListRoot: folderPath,
    reveal,
    lightbox: wantLightbox,
    preserveContext: true,
    restoreScrollTop: options.restoreScrollTop ?? rt?.scrollTop,
    restoreZoom: wantLightbox ? rt : null
  });
  hooks.ensureListTab?.('image', folderPath);
  hooks.showView('pictures');
}

export async function openPicturesHome(): Promise<void> {
  if (isAlbumMode() || isImageListMode() || isTagFiltering()) {
    saveCurrentPictureContext();
  }
  state.activeTagIds = [];
  state.albumPath = '';
  state.imageListPath = '';
  const target = picturesSession.currentDir || state.picturesDir || state.lastPictureDirectory || await bridge.getPicturesFolder();
  if (!target) return;
  const reveal = picturesSession.selectedImage || '';
  const wantLightbox = picturesSession.lightbox === true && !!reveal;
  await openDirectory(target, {
    record: false,
    fallback: true,
    reveal,
    lightbox: wantLightbox,
    preserveContext: true,
    restoreScrollTop: picturesSession.scrollTop,
    restoreZoom: wantLightbox ? picturesSession : null
  });
}

export async function openDirectory(path: string, options: OpenDirectoryOptions = {}): Promise<void> {
  const album = options.album === true || (options.preserveAlbum === true && !!state.albumPath);
  const imageList = !album && (options.imageList === true || (options.preserveAlbum === true && !!state.imageListPath));
  const scoped = album || imageList;
  const record = scoped ? false : options.record !== false;
  const fallback = scoped ? false : options.fallback === true;
  const reveal = options.reveal || '';
  const keep = options.lightbox === true;
  const preserveCtx = options.preserveContext === true;
  if (album) {
    if (options.albumRoot) state.albumPath = options.albumRoot;
    else if (options.album === true || !state.albumPath) state.albumPath = path;
    state.imageListPath = '';
  } else if (imageList) {
    if (options.imageListRoot) state.imageListPath = options.imageListRoot;
    else if (options.imageList === true || !state.imageListPath) state.imageListPath = path;
    state.albumPath = '';
  } else {
    state.albumPath = '';
    state.imageListPath = '';
  }
  if (state.activeTagIds.length > 0) {
    state.activeTagIds = [];
  }
  const gen = ++dirGen;
  if (!keep) closeLightbox({ preserveContext: preserveCtx });
  let result: DirectoryListResponse;
  try {
    result = JSON.parse(await bridge.listDirectory(path)) as DirectoryListResponse;
  } catch {
    if (gen !== dirGen) return;
    state.dir = { path, name: baseName(path), isRoot: false, parent: '', crumbs: [], error: 'denied' };
    setEntries([]);
    state.selectedIndex = -1;
    setPicked([]);
    state.anchor = -1;
    renderPictures();
    hooks.renderSidebar();
    return;
  }
  if (gen !== dirGen) return;
  if (result.error === 'missing' && fallback) {
    const pictures = await bridge.getPicturesFolder();
    if (pictures && !samePath(pictures, path)) {
      await openDirectory(pictures, { record, fallback: false, preserveContext: preserveCtx });
      return;
    }
  }
  if (result.error === 'missing' && imageList && state.imageListPath && !samePath(path, state.imageListPath)) {
    await openDirectory(state.imageListPath, {
      record: false,
      imageList: true,
      imageListRoot: state.imageListPath,
      preserveContext: preserveCtx
    });
    return;
  }

  state.dir = result;
  const mediaEntries: PictureEntry[] = result.error ? [] : [
    ...(result.images || []).map((item): PictureEntry => ({ kind: 'image', name: item.name, path: item.path })),
    ...(album ? [] : (result.audios || []).map((item): PictureEntry => ({ kind: 'audio', name: item.name, path: item.path }))),
    ...(album ? [] : (result.videos || []).map((item): PictureEntry => ({ kind: 'video', name: item.name, path: item.path })))
  ];
  mediaEntries.sort((a, b) => naturalNameCompare(a.name, b.name));
  const entries: PictureEntry[] = result.error ? [] : [
    ...(result.folders || []).map((item): PictureEntry => ({ kind: 'dir', name: item.name, path: item.path })),
    ...mediaEntries
  ];
  setEntries(entries);
  if (reveal) state.selectedImage = reveal;
  state.selectedIndex = entries.findIndex((entry) => entry.kind === 'image' && samePath(entry.path, state.selectedImage));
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
      if (entries[state.selectedIndex].kind === 'image') state.selectedImage = entries[state.selectedIndex].path;
    }
  }
  setPicked(picked);
  renderPictures();
  if (typeof options.restoreScrollTop === 'number' && Number.isFinite(options.restoreScrollTop) && ui.pictureScroll) {
    ui.pictureScroll.scrollTop = Math.max(0, options.restoreScrollTop);
  }
  if (keep) {
    const entry = entries[state.selectedIndex];
    if (entry?.kind === 'image') {
      state.lightbox = true;
      state.lightboxMode = 'gallery';
      ui.lightbox.classList.remove('cover-mode');
      ui.lightbox.hidden = false;
      const restore = options.restoreZoom && typeof options.restoreZoom.zoom === 'number'
        ? { zoom: options.restoreZoom.zoom, panX: options.restoreZoom.panX || 0, panY: options.restoreZoom.panY || 0 }
        : null;
      setPendingLightboxRestore(restore);
      showLightbox({ preserveZoom: !!restore });
      document.querySelector('[data-entry="' + state.selectedIndex + '"]')?.scrollIntoView({ block: 'nearest' });
    } else {
      setPendingLightboxRestore(null);
      closeLightbox({ preserveContext: preserveCtx });
    }
  } else {
    setPendingLightboxRestore(null);
  }
  const resolvedPath = result.path || '';
  if (!result.error && !scoped) state.picturesDir = resolvedPath;
  if (!result.error && record) rememberDirectory(resolvedPath);
  else hooks.renderSidebar();
  if (!result.error) saveCurrentPictureContext();
}

export function clearImageListState(folderPath: string): void {
  const key = normPath(folderPath);
  if (!key) return;
  if (state.imageListStates && typeof state.imageListStates === 'object') {
    delete state.imageListStates[key];
  }
  imageListRuntime.delete(key);
}

function buildImageListCrumbs(): NamedPath[] {
  const rootPath = String(state.imageListPath || '').replace(/[\\/]+$/, '');
  const curPath = String(state.dir?.path || '').replace(/[\\/]+$/, '');
  if (!rootPath || !curPath) return [];
  const hit = state.mediaPlaylists.find((item) => item.kind === 'image' && samePath(item.folderPath, rootPath));
  const rootName = hit?.name || baseName(rootPath);
  const crumbs: NamedPath[] = [{ name: rootName, path: rootPath }];
  const rootNorm = normPath(rootPath);
  const curNorm = normPath(curPath);
  if (curNorm === rootNorm || !curNorm.startsWith(rootNorm)) return crumbs;
  const rel = curPath.slice(rootPath.length).replace(/^[\\/]+/, '');
  if (!rel) return crumbs;
  const sep = rootPath.includes('\\') ? '\\' : '/';
  let acc = rootPath;
  for (const seg of rel.split(/[\\/]+/).filter(Boolean)) {
    acc = acc + sep + seg;
    crumbs.push({ name: seg, path: acc });
  }
  return crumbs;
}

export function renderPictures(): void {
  const entries = getEntries();
  const filtering = isTagFiltering();
  const inAlbum = isAlbumMode() && !filtering;
  const inImageList = isImageListMode() && !filtering;
  const showImageListTopbar = inImageList && (
    entries.some((e) => e.kind === 'dir')
    || !samePath(state.dir?.path || '', state.imageListPath)
  );
  const hideTopbar = inAlbum || (inImageList && !showImageListTopbar);
  const topbar = ui.viewPictures.querySelector<HTMLElement>('.topbar');
  if (topbar) topbar.hidden = hideTopbar;
  ui.viewPictures.classList.toggle('album-mode', hideTopbar);
  ui.upButton.hidden = filtering || inAlbum || inImageList;
  if (ui.pickPicturesFolder) ui.pickPicturesFolder.hidden = filtering || inAlbum || inImageList;
  ui.crumbs.hidden = filtering || hideTopbar;
  ui.tagFilterBar.hidden = !filtering;

  if (filtering) {
    renderTagFilterPills();
  } else if (inImageList) {
    const crumbs = buildImageListCrumbs();
    ui.crumbs.innerHTML = crumbs.map((crumb, index) => {
      const sep = index === 0 ? '' : '<span class="crumb-sep">/</span>';
      const current = index === crumbs.length - 1 ? ' current' : '';
      return sep + '<button type="button" class="crumb' + current + '" data-crumb-path="' + esc(crumb.path) + '">' + esc(crumb.name) + '</button>';
    }).join('');
    ui.upButton.disabled = !state.dir || samePath(state.dir.path, state.imageListPath) || !!state.dir.isRoot || !state.dir.parent;
  } else {
    const crumbs = state.dir?.crumbs || [];
    ui.crumbs.innerHTML = crumbs.map((crumb, index) => {
      const sep = index === 0 ? '' : '<span class="crumb-sep">/</span>';
      const current = index === crumbs.length - 1 ? ' current' : '';
      return sep + '<button type="button" class="crumb' + current + '" data-crumb="' + index + '">' + esc(crumb.name) + '</button>';
    }).join('');
    ui.upButton.disabled = !state.dir || !!state.dir.isRoot || !state.dir.parent;
  }

  let status = '';
  if (filtering) {
    if (entries.length === 0) status = t('pictures.emptyTagMatch');
  } else {
    if (state.dir?.error === 'missing') status = t('pictures.missingDir');
    else if (state.dir?.error) status = t('pictures.deniedDir');
    else if (entries.length === 0) status = t('pictures.emptyDir');
  }
  ui.pictureStatus.hidden = !status;
  ui.pictureStatus.textContent = status;
  ui.pictureGrid.hidden = !!status;
  if (status) ui.pictureGrid.innerHTML = '';
  else {
    const playingPath = currentTrack()?.path || '';
    ui.pictureGrid.innerHTML = entries.map((entry, index) => {
      const selected = tileSelected(entry, index) ? ' selected' : '';
      if (entry.kind === 'dir') {
        if (inImageList) {
          return '<button type="button" class="tile' + selected + '" draggable="true" data-entry="' + index + '"><div class="thumb thumb-folder"><span class="thumb-fallback">' + folderSvg + '</span><img class="preview-img" alt="" loading="lazy" draggable="false" src="' + esc(thumbUrl(entry.path)) + '"><span class="folder-badge" aria-hidden="true">' + folderBadgeSvg + '</span></div><div class="tile-name">' + esc(entry.name) + '</div></button>';
        }
        return '<button type="button" class="tile' + selected + '" draggable="true" data-entry="' + index + '"><div class="thumb thumb-folder"><span class="thumb-fallback">' + folderSvg + '</span></div><div class="tile-name">' + esc(entry.name) + '</div></button>';
      }
      if (entry.kind === 'audio' || entry.kind === 'video') {
        const playing = playingPath && samePath(playingPath, entry.path) ? ' playing' : '';
        const badge = fileExtBadge(entry.name);
        const icon = entry.kind === 'video' ? videoTileSvg : audioTileSvg;
        const kindClass = entry.kind === 'video' ? 'thumb-video' : 'thumb-audio';
        const playOverlay = entry.kind === 'video' ? '<span class="video-play-overlay" aria-hidden="true">' + videoPlayOverlaySvg + '</span>' : '';
        return '<button type="button" class="tile' + selected + playing + '" draggable="true" data-entry="' + index + '"><div class="thumb thumb-media ' + kindClass + '"><span class="thumb-fallback">' + icon + '</span><img class="preview-img" alt="" loading="lazy" draggable="false" src="' + esc(thumbUrl(entry.path)) + '">' + playOverlay + (badge ? '<span class="media-badge">' + esc(badge) + '</span>' : '') + '</div><div class="tile-name">' + esc(entry.name) + '</div></button>';
      }
      return '<button type="button" class="tile' + selected + '" draggable="true" data-entry="' + index + '"><div class="thumb"><img alt="" loading="lazy" draggable="false" src="' + esc(thumbUrl(entry.path)) + '"></div><div class="tile-name">' + esc(entry.name) + '</div></button>';
    }).join('');
  }
  updateFolderArrows();
  void refreshEdges();
}

function tileSelected(entry: PictureEntry | undefined, index: number): boolean {
  return !!entry && getPicked().includes(index);
}

function paintSelection(): void {
  const entries = getEntries();
  ui.pictureGrid.querySelectorAll<HTMLElement>('[data-entry]').forEach((el) => {
    const index = Number(el.dataset.entry);
    el.classList.toggle('selected', tileSelected(entries[index], index));
  });
}

function indexesBetween(from: number, to: number): number[] {
  const entries = getEntries();
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const indexes: number[] = [];
  for (let index = start; index <= end; index += 1) {
    if (entries[index]) indexes.push(index);
  }
  return indexes;
}

function focusImages(indexes: number[], focus: number): void {
  setPicked(indexes);
  state.selectedIndex = focus;
  const entry = getEntries()[focus];
  if (entry?.kind === 'image' && !samePath(state.selectedImage, entry.path)) {
    state.selectedImage = entry.path;
    state.lyricsBgReady = false;
    resolveLyricsBackground();
    saveCurrentPictureContext();
  }
  paintSelection();
}

function selectEntry(index: number, promoteImage: boolean): void {
  const entry = getEntries()[index];
  state.anchor = index;
  state.selectedIndex = index;
  setPicked(entry ? [index] : []);
  if (promoteImage && entry?.kind === 'image' && !samePath(state.selectedImage, entry.path)) {
    state.selectedImage = entry.path;
    state.lyricsBgReady = false;
    resolveLyricsBackground();
    saveCurrentPictureContext();
  }
  paintSelection();
}

function pickedEntries(): PictureEntry[] {
  const entries = getEntries();
  return getPicked()
    .map((index) => entries[index])
    .filter((entry): entry is PictureEntry => !!entry);
}

function pickedPaths(): string[] {
  return pickedEntries().map((entry) => entry.path);
}

function columnCount(): number {
  const tiles = [...ui.pictureGrid.children] as HTMLElement[];
  if (tiles.length === 0) return 1;
  const top = tiles[0].offsetTop;
  let count = 0;
  for (const tile of tiles) {
    if (tile.offsetTop !== top) break;
    count += 1;
  }
  return Math.max(1, count);
}

export function moveSelection(rowDelta: number, colDelta: number): void {
  const entries = getEntries();
  if (entries.length === 0) return;
  if (state.selectedIndex < 0) {
    selectEntry(0, entries[0].kind === 'image');
    document.querySelector('[data-entry="0"]')?.scrollIntoView({ block: 'nearest' });
    return;
  }
  let index = state.selectedIndex + colDelta + rowDelta * columnCount();
  index = Math.max(0, Math.min(entries.length - 1, index));
  selectEntry(index, entries[index].kind === 'image');
  document.querySelector('[data-entry="' + index + '"]')?.scrollIntoView({ block: 'nearest' });
}

export function activateSelection(): void {
  const entry = getEntries()[state.selectedIndex];
  if (!entry || state.lightbox) return;
  if (entry.kind === 'dir') void openDirectory(entry.path, { preserveAlbum: true });
  else if (entry.kind === 'audio' || entry.kind === 'video') hooks.playStandaloneMedia?.(entry.kind, entry.path);
  else openLightbox();
}

export function imagePositions(): number[] {
  const positions: number[] = [];
  getEntries().forEach((entry, index) => {
    if (entry.kind === 'image') positions.push(index);
  });
  return positions;
}

function releaseImage(path: string): void {
  const url = mediaUrl(path);
  document.querySelectorAll('img').forEach((img) => {
    if (img.getAttribute('src') === url) img.removeAttribute('src');
  });
  if (ui.lightboxImage.getAttribute('src') === url) ui.lightboxImage.removeAttribute('src');
}

function pathInside(parent: string, child: string): boolean {
  const root = normPath(parent);
  const item = normPath(child);
  if (!root || !item) return false;
  if (item === root) return true;
  return item.startsWith(root + '\\');
}

function removedPath(path: string, doomed: string[]): boolean {
  return doomed.some((item) => samePath(item, path) || pathInside(item, path));
}

async function deleteImageFiles(paths: string[]): Promise<void> {
  const doomed = paths.filter(Boolean);
  if (doomed.length === 0) return;
  const allEntries = getEntries();
  const entries = allEntries.map((entry) => entry.path);
  const current = allEntries[state.selectedIndex]?.path || '';
  const inLightbox = state.lightbox && state.lightboxMode === 'gallery' && removedPath(current, doomed);
  let follow = '';
  if (removedPath(state.selectedImage, doomed) || removedPath(current, doomed) || inLightbox) {
    const pos = entries.findIndex((path) => samePath(path, current || state.selectedImage));
    const next = entries.slice(Math.max(pos, 0) + 1).find((path) => !removedPath(path, doomed));
    const prev = entries.slice(0, Math.max(pos, 0)).reverse().find((path) => !removedPath(path, doomed));
    follow = next || prev || '';
  }
  for (const path of doomed) releaseImage(path);
  for (const path of doomed) {
    try {
      await bridge.deleteImage(path);
    } catch {
      // Keep going so one locked file does not stop the rest.
    }
  }
  await loadTags();
  const followEntry = getEntries().find((entry) => samePath(entry.path, follow));
  if (removedPath(state.selectedImage, doomed)) {
    state.selectedImage = followEntry?.kind === 'image' ? follow : '';
    state.lyricsBgReady = false;
    resolveLyricsBackground();
  }
  if (isTagFiltering()) {
    await refreshTagFilter({
      reveal: followEntry?.kind === 'image' ? follow : '',
      lightbox: inLightbox && !!follow,
      pickPaths: follow ? [follow] : []
    });
    return;
  }
  if (!state.dir?.path) return;
  await openDirectory(state.dir.path, {
    record: false,
    preserveAlbum: true,
    reveal: followEntry?.kind === 'image' ? follow : '',
    lightbox: inLightbox && !!follow,
    pickPaths: follow ? [follow] : []
  });
}

export function hideImageMenu(): void {
  ui.imageMenu.hidden = true;
  ui.imageTagMenu.hidden = true;
  ui.imageTagMenu.innerHTML = '';
  menuTargets = [];
  menuEntries = [];
}

async function clipboardKind(): Promise<string> {
  try {
    return String(await bridge.clipboardKind() || '');
  } catch {
    return '';
  }
}

function showImageMenu(x: number, y: number, entries: PictureEntry[], kind: string): void {
  hooks.hideAllMenus();
  const filtering = isTagFiltering();
  const paths = entries.map((e) => e.path);
  const singleDir = !filtering && entries.length === 1 && entries[0].kind === 'dir';
  const singleFilteredImage = filtering && entries.length === 1 && entries[0].kind === 'image';
  const canPaste = !filtering && (kind === 'files' || kind === 'image') && !!state.dir?.path && !state.dir.error;
  const canAddImageNote = isImageNoteCapable()
    && !filtering
    && entries.length === 1
    && entries[0].kind === 'image'
    && !(state.lightbox && ui.lightboxNotePane && !ui.lightboxNotePane.hidden);

  menuEntries = entries.slice();
  menuTargets = paths.slice();

  const itemsById: Record<string, ContextMenuItem | null> = {};
  if (canAddImageNote) {
    const targetEntry = entries[0];
    itemsById.addNote = {
      type: 'action',
      label: t('pictures.menuAddNote'),
      onSelect: () => { void addNoteForMenuImage(targetEntry); }
    };
  }
  if (!filtering && paths.length === 0 && !!state.dir?.path && !state.dir.error) {
    itemsById.newFolder = {
      type: 'action',
      label: t('pictures.menuNewFolder'),
      onSelect: () => createMenuFolder()
    };
  }
  if (singleDir) {
    itemsById.rename = {
      type: 'action',
      label: t('sidebar.rename'),
      onSelect: () => renameMenuFolder()
    };
  }
  if (singleFilteredImage) {
    itemsById.revealInFolder = {
      type: 'action',
      label: t('pictures.menuRevealInFolder'),
      onSelect: () => { void revealFilteredImageInFolder(); }
    };
  }
  if (paths.length > 0) {
    itemsById.copy = {
      type: 'action',
      label: t('pictures.menuCopy'),
      onSelect: () => { void stageMenuImages('copy'); }
    };
  }
  if (!filtering && paths.length > 0) {
    itemsById.cut = {
      type: 'action',
      label: t('pictures.menuCut'),
      onSelect: () => { void stageMenuImages('cut'); }
    };
  }
  if (canPaste) {
    itemsById.paste = {
      type: 'action',
      label: t('pictures.menuPaste'),
      onSelect: () => { void pasteMenuImages(); }
    };
  }
  if (paths.length > 0) {
    const deletePaths = paths.slice();
    itemsById.delete = {
      type: 'action',
      label: t('pictures.menuDelete'),
      danger: true,
      onSelect: () => { void deleteImageFiles(deletePaths); }
    };
  }
  const tagGroup = buildImageTagMenuItem(menuEntries, () => {
    showImageMenu(x, y, entries, kind);
  });
  if (tagGroup) {
    itemsById.tags = tagGroup;
  }

  const menuItems = applyContextMenuLayout('pictures', itemsById);
  if (menuItems.length === 0) {
    hideImageMenu();
    return;
  }
  showContextMenu(x, y, menuItems);
  menuEntries = entries.slice();
  menuTargets = paths.slice();
}

function createMenuFolder(): void {
  const folder = state.dir?.path || '';
  hideImageMenu();
  if (!folder) return;
  openInputModal({
    title: t('pictures.newFolderTitle'),
    placeholder: t('pictures.newFolderPlaceholder'),
    confirmText: t('pictures.create'),
    onSubmit: async (value) => {
      let result: CreateFolderResponse | null = null;
      try {
        result = JSON.parse(await bridge.createFolder(folder, value)) as CreateFolderResponse;
      } catch {
        return t('pictures.createFolderFailed');
      }
      if (!result?.ok) return result?.error || t('pictures.createFolderFailed');
      await openDirectory(folder, {
        record: false,
        preserveAlbum: true,
        lightbox: false,
        pickPaths: Array.isArray(result.paths) ? result.paths : []
      });
      return null;
    }
  });
}

function renameMenuFolder(): void {
  const entry = menuEntries[0];
  hideImageMenu();
  if (!entry || entry.kind !== 'dir') return;
  const oldPath = entry.path;
  const currentDir = state.dir?.path || '';
  openInputModal({
    title: t('pictures.renameFolderTitle'),
    value: entry.name,
    placeholder: t('pictures.renameFolderPlaceholder'),
    confirmText: t('sidebar.rename'),
    onSubmit: async (value) => {
      let result: RenameFolderResponse | null = null;
      try {
        result = JSON.parse(await bridge.renameFolder(oldPath, value)) as RenameFolderResponse;
      } catch {
        return t('tags.renameFailed');
      }
      if (!result?.ok) return result?.error || t('tags.renameFailed');
      await loadTags();
      void saveNow();
      if (currentDir) {
        await openDirectory(currentDir, {
          record: false,
          preserveAlbum: true,
          lightbox: false,
          pickPaths: result.path ? [result.path] : []
        });
      }
      return null;
    }
  });
}

async function revealFilteredImageInFolder(): Promise<void> {
  const entry = menuEntries[0];
  hideImageMenu();
  if (!entry || entry.kind !== 'image') return;
  let parent = '';
  try { parent = await bridge.getParent(entry.path); } catch { parent = ''; }
  if (!parent) return;
  closeLightbox();
  await openDirectory(parent, { reveal: entry.path, pickPaths: [entry.path] });
}

function dropTargetEntry(event: DragEvent): DropTargetInfo | null {
  if (isTagFiltering()) return null;
  const tile = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-entry]') : null;
  if (!tile || !dragPaths || !ui.pictureGrid.contains(tile)) return null;
  const entry = getEntries()[Number(tile.dataset.entry)];
  if (!entry || entry.kind !== 'dir') return null;
  const paths = dragPaths.filter((path) => !samePath(path, entry.path) && !pathInside(path, entry.path));
  if (paths.length === 0) return null;
  return { tile, entry, paths };
}

function clearDropTarget(): void {
  ui.pictureGrid.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));
}

async function moveDropped(directory: string, paths: string[]): Promise<void> {
  const sources = paths.filter(Boolean);
  if (!directory || sources.length === 0 || !state.dir?.path) return;
  for (const path of sources) releaseImage(path);
  let result: MoveIntoResponse | null = null;
  try {
    result = JSON.parse(await bridge.moveInto(JSON.stringify({ directory, paths: sources }))) as MoveIntoResponse;
  } catch {
    result = null;
  }
  if (!result?.ok || !Array.isArray(result.paths) || result.paths.length === 0) return;
  await loadTags();
  const allEntries = getEntries();
  const entries = allEntries.map((entry) => entry.path);
  const current = allEntries[state.selectedIndex]?.path || '';
  const inLightbox = state.lightbox && removedPath(current, sources);
  let follow = '';
  if (removedPath(current, sources) || removedPath(state.selectedImage, sources)) {
    const pos = entries.findIndex((path) => samePath(path, current || state.selectedImage));
    const next = entries.slice(Math.max(pos, 0) + 1).find((path) => !removedPath(path, sources));
    const prev = entries.slice(0, Math.max(pos, 0)).reverse().find((path) => !removedPath(path, sources));
    follow = next || prev || '';
  }
  const followEntry = allEntries.find((entry) => samePath(entry.path, follow));
  if (removedPath(state.selectedImage, sources)) {
    state.selectedImage = followEntry?.kind === 'image' ? follow : '';
    state.lyricsBgReady = false;
    resolveLyricsBackground();
  }
  await openDirectory(state.dir.path, {
    record: false,
    preserveAlbum: true,
    reveal: followEntry?.kind === 'image' ? follow : '',
    lightbox: inLightbox && followEntry?.kind === 'image',
    pickPaths: follow ? [follow] : []
  });
}

async function stageMenuImages(op: 'copy' | 'cut'): Promise<void> {
  const paths = menuTargets.slice();
  hideImageMenu();
  if (paths.length === 0) return;
  imageClip = { op, paths };
  try {
    const result = JSON.parse(await bridge.stageImages(JSON.stringify({ op, paths }))) as StageImagesResponse;
    if (!result?.ok) imageClip = null;
  } catch {
    imageClip = null;
  }
}

async function pasteMenuImages(): Promise<void> {
  const folder = state.dir?.path || '';
  const keepLightbox = state.lightbox;
  const clip = imageClip;
  hideImageMenu();
  if (!folder) return;
  if (clip?.op === 'cut' && (await clipboardKind()) === 'files') {
    for (const path of clip.paths) releaseImage(path);
  }
  let result: PasteImagesResponse | null = null;
  try {
    result = JSON.parse(await bridge.pasteImages(folder)) as PasteImagesResponse;
  } catch {
    result = null;
  }
  if (!result?.ok) return;
  if (result.op === 'cut') {
    imageClip = null;
    await loadTags();
  }
  await openDirectory(folder, {
    record: false,
    preserveAlbum: true,
    lightbox: keepLightbox,
    pickPaths: Array.isArray(result.paths) ? result.paths : []
  });
}

export async function goParent(): Promise<void> {
  if (isTagFiltering()) {
    clearTagFilter(true);
    return;
  }
  if (!state.dir?.path || state.dir.isRoot) return;
  if (isAlbumMode() && samePath(state.dir.path, state.albumPath)) return;
  if (isImageListMode() && samePath(state.dir.path, state.imageListPath)) return;
  const parent = await bridge.getParent(state.dir.path);
  if (parent) await openDirectory(parent, { preserveAlbum: true });
}

export function bindPictureEvents(): void {
  ui.upButton.addEventListener('click', () => { void goParent(); });
  ui.pickPicturesFolder?.addEventListener('click', async () => {
    try {
      const folder = await bridge.pickSingleFolder(t('pictures.pickFolderTitle'));
      if (folder) await openDirectory(folder);
    } catch {
      // Ignore canceled or failed folder picker calls.
    }
  });
  ui.crumbs.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const relBtn = target.closest<HTMLElement>('[data-crumb-path]');
    if (relBtn) {
      const path = relBtn.dataset.crumbPath;
      if (path) void openDirectory(path, { preserveAlbum: true });
      return;
    }
    const button = target.closest<HTMLElement>('[data-crumb]');
    if (!button || !state.dir?.crumbs) return;
    const crumb = state.dir.crumbs[Number(button.dataset.crumb)];
    if (crumb?.path) void openDirectory(crumb.path);
  });

  bindTagEvents();

  // Input modal events
  ui.inputModalCancel.addEventListener('click', () => closeInputModal());
  ui.inputModalForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!modalHandler) return;
    const value = ui.inputModalField.value;
    ui.inputModalOk.disabled = true;
    let error: string | null = null;
    try {
      error = await modalHandler(value);
    } catch {
      error = t('pictures.actionFailed');
    } finally {
      ui.inputModalOk.disabled = false;
    }
    if (error) {
      ui.inputModalError.textContent = error;
      ui.inputModalError.hidden = false;
      ui.inputModalField.focus();
      return;
    }
    closeInputModal();
  });

  ui.pictureGrid.addEventListener('load', (event) => {
    const img = event.target;
    if (img instanceof HTMLImageElement && img.classList.contains('preview-img')) {
      img.closest('.thumb')?.classList.add('has-preview');
    }
  }, true);
  ui.pictureGrid.addEventListener('error', (event) => {
    const img = event.target;
    if (img instanceof HTMLImageElement && img.classList.contains('preview-img')) {
      img.remove();
    }
  }, true);

  ui.pictureGrid.addEventListener('dragstart', (event) => {
    const tile = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-entry]') : null;
    if (!tile) {
      event.preventDefault();
      return;
    }
    const index = Number(tile.dataset.entry);
    const entry = getEntries()[index];
    if (!entry) {
      event.preventDefault();
      return;
    }
    dragPaths = getPicked().includes(index) ? pickedPaths() : [entry.path];
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = isTagFiltering() ? 'copy' : 'copyMove';
      event.dataTransfer.setData('text/plain', dragPaths.join('\n'));
    }
  });
  ui.pictureGrid.addEventListener('dragover', (event) => {
    const target = dropTargetEntry(event);
    if (!target) {
      clearDropTarget();
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
    clearDropTarget();
    target.tile.classList.add('drop-target');
  });
  ui.pictureGrid.addEventListener('drop', (event) => {
    const target = dropTargetEntry(event);
    if (!target) return;
    event.preventDefault();
    event.stopPropagation();
    dragPaths = null;
    clearDropTarget();
    suppressClick = true;
    void moveDropped(target.entry.path, target.paths);
  });
  ui.pictureGrid.addEventListener('dragend', () => {
    dragPaths = null;
    clearDropTarget();
    suppressClick = true;
  });

  ui.pictureGrid.addEventListener('click', (event) => {
    if (suppressClick) {
      suppressClick = false;
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    const tile = target?.closest<HTMLElement>('[data-entry]');
    if (!tile) return;
    const index = Number(tile.dataset.entry);
    const entry = getEntries()[index];
    if (!entry) return;
    const picked = getPicked();
    if (event.shiftKey && state.anchor >= 0) {
      const range = indexesBetween(state.anchor, index);
      const next = event.ctrlKey || event.metaKey ? [...new Set([...picked, ...range])] : range;
      focusImages(next, index);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      state.anchor = index;
      const next = picked.includes(index)
        ? picked.filter((item) => item !== index)
        : [...picked, index];
      focusImages(next, index);
      return;
    }
    state.anchor = index;
    focusImages([index], index);
  });
  ui.pictureGrid.addEventListener('dblclick', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const tile = target?.closest<HTMLElement>('[data-entry]');
    if (!tile) return;
    const index = Number(tile.dataset.entry);
    const entry = getEntries()[index];
    if (!entry) return;
    if (entry.kind === 'dir') {
      void openDirectory(entry.path, { preserveAlbum: true });
      return;
    }
    if (entry.kind === 'audio' || entry.kind === 'video') {
      selectEntry(index, false);
      hooks.playStandaloneMedia?.(entry.kind, entry.path);
      return;
    }
    selectEntry(index, true);
    openLightbox();
  });

  bindLightboxEvents();

  ui.newFolderBtn.addEventListener('click', () => createMenuFolder());
  ui.renameFolderBtn.addEventListener('click', () => renameMenuFolder());
  ui.revealInFolderBtn.addEventListener('click', () => { void revealFilteredImageInFolder(); });
  ui.copyImageBtn.addEventListener('click', () => { void stageMenuImages('copy'); });
  ui.cutImageBtn.addEventListener('click', () => { void stageMenuImages('cut'); });
  ui.pasteImageBtn.addEventListener('click', () => { void pasteMenuImages(); });
  ui.deleteImageBtn.addEventListener('click', () => {
    const paths = menuTargets.slice();
    hideImageMenu();
    if (paths.length > 0) void deleteImageFiles(paths);
  });

  document.addEventListener('contextmenu', async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (state.lightbox) {
      if (target.closest('#imageMenu') || target.closest('#lightboxNotePane')) return;
      if (state.lightboxMode === 'gallery' && target.closest('#lightboxImage')) {
        const entry = getEntries()[state.selectedIndex];
        if (entry?.kind !== 'image') return;
        event.preventDefault();
        showImageMenu(event.clientX, event.clientY, [entry], await clipboardKind());
        return;
      }
      if ((target === ui.lightbox || target === ui.lightboxStage) && !target.closest('button, a, input')) {
        event.preventDefault();
        closeLightbox();
        return;
      }
      if (state.lightboxMode === 'cover') return;
    }
    if (state.view !== 'pictures') return;
    if (target.closest('#imageMenu')) return;
    const tile = target.closest<HTMLElement>('[data-entry]');
    if (tile && ui.pictureGrid.contains(tile)) {
      const index = Number(tile.dataset.entry);
      const entry = getEntries()[index];
      if (!entry) return;
      event.preventDefault();
      if (!getPicked().includes(index)) {
        state.anchor = index;
        focusImages([index], index);
      }
      showImageMenu(event.clientX, event.clientY, pickedEntries(), await clipboardKind());
      return;
    }
    const blank = target.closest('#pictureScroll');
    if (!blank || target.closest('button, a, input')) return;
    event.preventDefault();
    showImageMenu(event.clientX, event.clientY, [], await clipboardKind());
  });
}

// Wire sub-module dependencies at module load time so exported functions work immediately.
initTagDeps({
  openDirectory,
  saveCurrentPictureContext,
  renderPictures,
  closeLightbox,
  showLightbox,
  openInputModal,
  isAlbumMode,
  getMenuEntries: () => menuEntries,
  setDraggedPaths: (paths) => { dragPaths = paths; }
});

initLightboxDeps({
  isTagFiltering,
  isAlbumMode,
  isImageListMode,
  isScopedPictureMode,
  imagePositions,
  selectEntry,
  openDirectory,
  saveCurrentPictureContext,
  getEntries,
  getMenuEntries: () => menuEntries,
  hideImageMenu
});

export {
  isTagFiltering,
  loadTags,
  renderTagSidebar,
  renderTagFilterPills,
  renderImageTagMenu,
  buildImageTagMenuItem,
  clearTagFilter,
  toggleTagFilter,
  refreshTagFilter,
  createTag,
  renameTag,
  deleteTag,
  promptCreateTag,
  promptRenameTag,
  removeTag,
  stepLightboxZoom,
  resetLightboxToDefault,
  openCoverLightbox,
  closeLightbox,
  updateFolderArrows,
  stepLightbox
};
