import { t } from '../i18n.js';
import {
  bridge, ui, state, hooks, windowId,
  samePath, baseName, mediaUrl, scheduleSave
} from '../state.js';
import { resolveLyricsBackground } from '../lyrics.js';
import { createNotepadController } from '../notepad/editor.js';
import { readBlobAsDataUrl } from '../notepad/utils.js';
import type { NotepadController, NotepadImageResult } from '../types/notepad.js';
import type { AppHooks } from '../types/state.js';
import type { PictureEntry } from './tags.js';

export interface LightboxRestoreState {
  zoom: number;
  panX?: number;
  panY?: number;
}

export interface LightboxViewSnapshot {
  zoom: number;
  panX: number;
  panY: number;
}

export interface CloseLightboxOptions {
  preserveContext?: boolean;
}

export interface ShowLightboxOptions {
  preserveZoom?: boolean;
}

export interface SyncLightboxNoteOptions {
  createIfMissing?: boolean;
  focus?: boolean;
}

export interface ExternalLightboxNoteChangeData {
  notePath?: string;
  sourceWindowId?: string;
}

interface LightboxAppHooks extends AppHooks {
  onExternalLightboxNoteChange?: (data: ExternalLightboxNoteChangeData | null | undefined) => Promise<void>;
}

interface LightboxStageBounds {
  hasNote: boolean;
  maxStageW: number;
  maxStageH: number;
  availW: number;
  availH: number;
}

interface ImageNoteInfoResponse {
  ok?: boolean;
  exists?: boolean;
  notePath?: string;
}

interface NeighborImageResult {
  path?: string;
  folder?: string;
  error?: string;
}

export interface LightboxDirectoryOpenOptions {
  reveal?: string;
  lightbox?: boolean;
  preserveAlbum?: boolean;
}

export interface LightboxDeps {
  isTagFiltering: () => boolean;
  isAlbumMode: () => boolean;
  isImageListMode: () => boolean;
  isScopedPictureMode: () => boolean;
  imagePositions: () => number[];
  selectEntry: (index: number, promoteImage: boolean) => void;
  openDirectory: (path: string, options?: LightboxDirectoryOpenOptions) => Promise<void>;
  saveCurrentPictureContext: (options?: { persist?: boolean }) => void;
  getEntries: () => PictureEntry[];
  getMenuEntries: () => PictureEntry[];
  hideImageMenu: () => void;
}

let edgeToken = 0;
let stepping = false;

// Lightbox zoom & pan state
let lbZoom = 1;
let lbPageZoom: number | null = null;
let lbBaseW = 0;
let lbBaseH = 0;
let lbPanX = 0;
let lbPanY = 0;
let lbDragging = false;
let lbDidDrag = false;
let lbDragStartX = 0;
let lbDragStartY = 0;
let lbOrigPanX = 0;
let lbOrigPanY = 0;
let lbWheelZooming = false;
let lbZoomToastTimer = 0;
let lbZoomToastHovered = false;
let pendingLbRestore: LightboxRestoreState | null = null;

// Album image note state (split lightbox)
let lightboxNoteController: NotepadController | null = null;
let lightboxNoteGen = 0;

let deps: LightboxDeps = {
  isTagFiltering: () => false,
  isAlbumMode: () => false,
  isImageListMode: () => false,
  isScopedPictureMode: () => false,
  imagePositions: () => [],
  selectEntry: () => {},
  openDirectory: async () => {},
  saveCurrentPictureContext: () => {},
  getEntries: () => [],
  getMenuEntries: () => [],
  hideImageMenu: () => {}
};

export function initLightboxDeps(nextDeps: LightboxDeps): void {
  deps = nextDeps;
}

function hideLightboxZoomToast(): void {
  window.clearTimeout(lbZoomToastTimer);
  lbZoomToastTimer = 0;
  if (ui.lightboxZoomToast) ui.lightboxZoomToast.hidden = true;
}

function scheduleHideLightboxZoomToast(): void {
  window.clearTimeout(lbZoomToastTimer);
  lbZoomToastTimer = window.setTimeout(() => {
    if (!lbZoomToastHovered && ui.lightboxZoomToast) {
      ui.lightboxZoomToast.hidden = true;
    }
  }, 2000);
}

function showLightboxZoomToast(): void {
  if (!ui.lightboxZoomToast || !ui.lightboxZoomPct || !state.lightbox) return;
  ui.lightboxZoomPct.textContent = Math.round(lbZoom * 100) + '%';
  ui.lightboxZoomToast.hidden = false;
  scheduleHideLightboxZoomToast();
}

export function getDefaultLightboxZoom(): number {
  if (state.lightboxMode === 'cover') return 1;
  if (typeof lbPageZoom === 'number' && Number.isFinite(lbPageZoom)) {
    return Math.max(1, Math.min(8, lbPageZoom));
  }
  const val = typeof state.defaultImageScale === 'number' && Number.isFinite(state.defaultImageScale)
    ? Math.round(state.defaultImageScale * 10) / 10
    : 1;
  return Math.max(1, Math.min(8, val));
}

export function getLightboxViewState(isLightboxOpen: boolean): LightboxViewSnapshot {
  return {
    zoom: isLightboxOpen ? lbZoom : getDefaultLightboxZoom(),
    panX: isLightboxOpen ? lbPanX : 0,
    panY: isLightboxOpen ? lbPanY : 0
  };
}

export function setPendingLightboxRestore(restore: LightboxRestoreState | null): void {
  pendingLbRestore = restore;
}

function alignLightboxTop(): void {
  if (!lbBaseH || !ui.lightboxStage) return;
  const box = ui.lightboxStage.getBoundingClientRect();
  const maxY = Math.max(0, (lbBaseH * lbZoom - box.height) / 2);
  lbPanY = maxY;
}

function ensureLightboxNoteController(): NotepadController | null {
  if (lightboxNoteController || !ui.lightboxNoteEditor) return lightboxNoteController;
  lightboxNoteController = createNotepadController({
    editor: ui.lightboxNoteEditor,
    tail: ui.lightboxNoteTail,
    statusEl: ui.lightboxNoteStatus,
    toastEl: ui.lightboxNoteToast,
    sourceWindowId: windowId,
    isPlainText: () => true
  }) as NotepadController;
  lightboxNoteController.bind();
  return lightboxNoteController;
}

async function saveLightboxNoteNow(): Promise<void> {
  if (!lightboxNoteController) return;
  try {
    await lightboxNoteController.saveNowAsync();
  } catch {
    // ignore
  }
}

function hideLightboxNotePane(): void {
  lightboxNoteGen += 1;
  if (ui.lightboxNotePane) ui.lightboxNotePane.hidden = true;
  if (ui.lightboxNoteSplitter) ui.lightboxNoteSplitter.hidden = true;
  ui.lightbox?.classList.remove('has-image-note');
  if (ui.lightboxStage) ui.lightboxStage.style.width = '';
}

export function isImageNoteCapable(): boolean {
  return (deps.isAlbumMode() && !!state.notepadRootDirectory) || deps.isImageListMode();
}

function activeImageNoteRoot(): string {
  return deps.isImageListMode() ? state.imageListPath : state.notepadRootDirectory;
}

export async function syncLightboxNoteForEntry(
  entry: PictureEntry | null | undefined,
  { createIfMissing = false, focus = false }: SyncLightboxNoteOptions = {}
): Promise<void> {
  const gen = ++lightboxNoteGen;
  await saveLightboxNoteNow();
  if (gen !== lightboxNoteGen) return;

  const noteRoot = activeImageNoteRoot();
  if (!entry || entry.kind !== 'image' || !isImageNoteCapable() || !noteRoot || !ui.lightboxNotePane) {
    if (ui.lightboxNotePane) ui.lightboxNotePane.hidden = true;
    if (ui.lightboxNoteSplitter) ui.lightboxNoteSplitter.hidden = true;
    ui.lightbox?.classList.remove('has-image-note');
    refreshLightboxLayout();
    return;
  }

  let res: ImageNoteInfoResponse | null = null;
  try {
    const raw = createIfMissing
      ? await bridge.notepadEnsurePlainImageNote(noteRoot, entry.path)
      : await bridge.notepadImageNoteInfo(noteRoot, entry.path);
    res = JSON.parse(raw || '{}') as ImageNoteInfoResponse;
  } catch {
    res = null;
  }
  if (gen !== lightboxNoteGen || !state.lightbox) return;

  const hasNote = createIfMissing ? !!(res?.ok && res?.notePath) : !!(res?.ok && res?.exists && res?.notePath);
  if (!hasNote || !res?.notePath) {
    ui.lightboxNotePane.hidden = true;
    if (ui.lightboxNoteSplitter) ui.lightboxNoteSplitter.hidden = true;
    ui.lightbox.classList.remove('has-image-note');
    refreshLightboxLayout();
    return;
  }

  const ctrl = ensureLightboxNoteController();
  if (!ctrl) return;
  if (ui.lightboxNoteTitle) ui.lightboxNoteTitle.textContent = entry.name || baseName(entry.path);
  ui.lightboxNotePane.hidden = false;
  if (ui.lightboxNoteSplitter) ui.lightboxNoteSplitter.hidden = false;
  ui.lightbox.classList.add('has-image-note');
  refreshLightboxLayout();
  await ctrl.loadNote(noteRoot, res.notePath);
  if (gen !== lightboxNoteGen) return;
  if (focus) ctrl.focusEnd();
}

function getLightboxStageBounds(): LightboxStageBounds {
  const lbRect = ui.lightbox.getBoundingClientRect();
  const hasNote = ui.lightbox.classList.contains('has-image-note');
  if (!hasNote) {
    const box = ui.lightboxStage.getBoundingClientRect();
    return {
      hasNote: false,
      maxStageW: box.width,
      maxStageH: box.height,
      availW: Math.max(80, box.width - 128),
      availH: Math.max(80, box.height - 48)
    };
  }
  const noteW = ui.lightboxNotePane ? ui.lightboxNotePane.getBoundingClientRect().width : 0;
  const splitterW = ui.lightboxNoteSplitter ? ui.lightboxNoteSplitter.getBoundingClientRect().width : 12;
  const maxStageW = Math.max(120, lbRect.width - 128 - splitterW - noteW);
  const maxStageH = Math.max(120, lbRect.height - 32);
  return {
    hasNote: true,
    maxStageW,
    maxStageH,
    availW: maxStageW,
    availH: maxStageH
  };
}

function syncLightboxStageWidth(): void {
  if (!ui.lightboxStage) return;
  const hasNote = ui.lightbox.classList.contains('has-image-note');
  if (!hasNote) {
    ui.lightboxStage.style.width = '';
    return;
  }
  const { maxStageW } = getLightboxStageBounds();
  if (!lbBaseW) {
    ui.lightboxStage.style.width = Math.round(maxStageW) + 'px';
    return;
  }
  const stageW = Math.min(maxStageW, Math.max(120, lbBaseW * lbZoom));
  ui.lightboxStage.style.width = Math.round(stageW) + 'px';
}

function computeLightboxBaseSize(): boolean {
  if (!state.lightbox || !ui.lightboxStage || !ui.lightboxImage) return false;
  const natW = ui.lightboxImage.naturalWidth || 0;
  const natH = ui.lightboxImage.naturalHeight || 0;
  const { availW, availH } = getLightboxStageBounds();
  if (!natW || !natH || !availW || !availH) return false;
  const fit = Math.min(availW / natW, availH / natH, 1);
  lbBaseW = natW * fit;
  lbBaseH = natH * fit;
  syncLightboxStageWidth();
  return true;
}

function canPanLightbox(): boolean {
  if (!lbBaseW || !lbBaseH || !ui.lightboxStage) return false;
  const box = ui.lightboxStage.getBoundingClientRect();
  return (lbBaseW * lbZoom > box.width + 1) || (lbBaseH * lbZoom > box.height + 1);
}

function applyLightboxTransform(): void {
  if (!lbBaseW || !lbBaseH) {
    syncLightboxStageWidth();
    ui.lightboxImage.classList.remove('lb-sized', 'zoomed', 'dragging');
    ui.lightboxImage.style.width = '';
    ui.lightboxImage.style.height = '';
    ui.lightboxImage.style.transform = '';
    return;
  }
  syncLightboxStageWidth();
  ui.lightboxImage.classList.add('lb-sized');
  ui.lightboxImage.style.width = (lbBaseW * lbZoom).toFixed(1) + 'px';
  ui.lightboxImage.style.height = (lbBaseH * lbZoom).toFixed(1) + 'px';
  if (Math.abs(lbPanX) < 0.5 && Math.abs(lbPanY) < 0.5) {
    lbPanX = 0;
    lbPanY = 0;
    ui.lightboxImage.style.transform = '';
  } else {
    ui.lightboxImage.style.transform = 'translate3d(' + lbPanX.toFixed(1) + 'px, ' + lbPanY.toFixed(1) + 'px, 0)';
  }
  const pannable = canPanLightbox();
  ui.lightboxImage.classList.toggle('zoomed', pannable);
  ui.lightboxImage.classList.toggle('dragging', pannable && lbDragging);
}

function resetLightboxZoom(targetZoom: number = getDefaultLightboxZoom()): void {
  lbZoom = Math.max(1, Math.min(8, targetZoom));
  lbPanX = 0;
  lbPanY = 0;
  lbDragging = false;
  lbDidDrag = false;
  lbWheelZooming = false;
  if (computeLightboxBaseSize() && lbZoom > 1.001) {
    alignLightboxTop();
  }
  clampLightboxPan();
  applyLightboxTransform();
}

export function stepLightboxZoom(dir: number): void {
  if (!state.lightbox) return;
  const wasBase = lbZoom <= 1.001;
  const step = lbZoom >= 2 - 1e-6 && dir > 0 ? 0.2 : (lbZoom > 2 + 1e-6 && dir < 0 ? 0.2 : 0.1);
  const next = Math.max(1, Math.min(8, Math.round((lbZoom + dir * step) * 10) / 10));
  lbWheelZooming = false;
  if (state.lightboxMode === 'gallery') {
    lbPageZoom = next;
    if (state.defaultImageScale !== next) {
      state.defaultImageScale = next;
      scheduleSave();
    }
  }
  if (next <= 1.001) {
    resetLightboxZoom(1);
    showLightboxZoomToast();
    return;
  }
  if (!lbBaseW || !lbBaseH) computeLightboxBaseSize();
  lbZoom = next;
  if (wasBase) {
    lbPanX = 0;
    alignLightboxTop();
  }
  clampLightboxPan();
  applyLightboxTransform();
  showLightboxZoomToast();
}

export function resetLightboxToDefault(): void {
  if (!state.lightbox) return;
  if (state.lightboxMode === 'gallery') {
    lbPageZoom = 1;
    if (state.defaultImageScale !== 1) {
      state.defaultImageScale = 1;
      scheduleSave();
    }
  }
  resetLightboxZoom(1);
  showLightboxZoomToast();
}

function refreshLightboxLayout(): void {
  if (!state.lightbox) return;
  if (!computeLightboxBaseSize()) return;
  clampLightboxPan();
  applyLightboxTransform();
}

function clampLightboxPan(): void {
  syncLightboxStageWidth();
  const box = (ui.lightboxStage || ui.lightbox).getBoundingClientRect();
  const baseW = lbBaseW || ui.lightboxImage.offsetWidth || 0;
  const baseH = lbBaseH || ui.lightboxImage.offsetHeight || 0;
  const maxX = Math.max(0, (baseW * lbZoom - box.width) / 2);
  const maxY = Math.max(0, (baseH * lbZoom - box.height) / 2);
  lbPanX = Math.max(-maxX, Math.min(maxX, lbPanX));
  lbPanY = Math.max(-maxY, Math.min(maxY, lbPanY));
}

function zoomLightboxAt(
  clientX: number,
  clientY: number,
  nextZoom: number,
  { notify = false, wheelArea = false }: { notify?: boolean; wheelArea?: boolean } = {}
): void {
  const clamped = Math.max(1, Math.min(8, nextZoom));
  if (!wheelArea && state.lightboxMode === 'gallery') {
    lbPageZoom = clamped <= 1.001 ? 1 : clamped;
  }
  if (clamped <= 1.001) {
    resetLightboxZoom(1);
    if (notify) showLightboxZoomToast();
    return;
  }
  if (!lbBaseW || !lbBaseH) computeLightboxBaseSize();
  const box = (ui.lightboxStage || ui.lightbox).getBoundingClientRect();
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  const dx = (clientX - cx - lbPanX) / lbZoom;
  const dy = (clientY - cy - lbPanY) / lbZoom;
  lbZoom = clamped;
  lbWheelZooming = wheelArea;
  lbPanX = clientX - cx - dx * lbZoom;
  lbPanY = clientY - cy - dy * lbZoom;
  clampLightboxPan();
  applyLightboxTransform();
  if (notify) showLightboxZoomToast();
}

export function openLightbox(): void {
  const entry = deps.getEntries()[state.selectedIndex];
  if (!entry || entry.kind !== 'image') return;
  state.selectedImage = entry.path;
  state.lyricsBgReady = false;
  resolveLyricsBackground();
  state.lightbox = true;
  state.lightboxMode = 'gallery';
  ui.lightbox.classList.remove('cover-mode');
  ui.lightbox.hidden = false;
  pendingLbRestore = null;
  showLightbox();
  deps.saveCurrentPictureContext();
}

export function openCoverLightbox(path: string): void {
  if (!path) return;
  hooks.hideAllMenus();
  hideLightboxNotePane();
  pendingLbRestore = null;
  state.lightbox = true;
  state.lightboxMode = 'cover';
  ui.lightbox.classList.add('cover-mode');
  ui.lightbox.hidden = false;
  lbBaseW = 0;
  lbBaseH = 0;
  resetLightboxZoom(1);
  ui.lightboxImage.src = mediaUrl(path);
  ui.lightboxImage.alt = t('pictures.coverAlt');
  updateFolderArrows();
}

export function showLightbox({ preserveZoom = false }: ShowLightboxOptions = {}): void {
  const entry = deps.getEntries()[state.selectedIndex];
  if (!entry || entry.kind !== 'image') return;
  lbBaseW = 0;
  lbBaseH = 0;
  if (!preserveZoom) resetLightboxZoom(getDefaultLightboxZoom());
  ui.lightboxImage.src = mediaUrl(entry.path);
  ui.lightboxImage.alt = entry.name;
  if (ui.lightboxImage.complete && ui.lightboxImage.naturalWidth) {
    if (pendingLbRestore) {
      const r = pendingLbRestore;
      pendingLbRestore = null;
      lbZoom = Math.max(1, Math.min(8, r.zoom));
      lbPanX = r.panX || 0;
      lbPanY = r.panY || 0;
      computeLightboxBaseSize();
      clampLightboxPan();
      applyLightboxTransform();
    } else if (!preserveZoom) {
      resetLightboxZoom(getDefaultLightboxZoom());
    }
  }
  updateFolderArrows();
  void refreshEdges();
  void syncLightboxNoteForEntry(entry, { createIfMissing: false, focus: false });
}

export function closeLightbox(options: CloseLightboxOptions = {}): void {
  if (!state.lightbox) return;
  const preserveCtx = options.preserveContext === true;
  hideLightboxZoomToast();
  void saveLightboxNoteNow();
  hideLightboxNotePane();
  pendingLbRestore = null;
  state.lightbox = false;
  state.lightboxMode = 'gallery';
  ui.lightbox.classList.remove('cover-mode');
  ui.lightbox.hidden = true;
  lbBaseW = 0;
  lbBaseH = 0;
  resetLightboxZoom(1);
  ui.lightboxImage.removeAttribute('src');
  updateFolderArrows();
  void refreshEdges();
  if (!preserveCtx) deps.saveCurrentPictureContext();
}

export function updateFolderArrows(): void {
  ui.folderPrev.hidden = true;
  ui.folderNext.hidden = true;
}

async function probeNeighbor(dir: string, delta: number): Promise<boolean> {
  try {
    const raw = deps.isImageListMode() && state.imageListPath
      ? await bridge.neighborImageScoped(dir, delta, state.imageListPath)
      : await bridge.neighborImage(dir, delta);
    const found = JSON.parse(raw) as NeighborImageResult;
    return !!found?.path;
  } catch {
    return false;
  }
}

export async function refreshEdges(): Promise<void> {
  const token = ++edgeToken;
  if (state.lightboxMode === 'cover') return;
  const filtering = deps.isTagFiltering();
  const album = deps.isAlbumMode();
  const dir = state.dir?.path || '';
  const images = deps.imagePositions();
  const pos = state.lightbox ? images.indexOf(state.selectedIndex) : -1;
  let canPrev = pos > 0;
  let canNext = pos >= 0 && pos < images.length - 1;
  const atEdge = !filtering && !album && state.lightbox && (!canPrev || !canNext);
  const emptyFolder = !filtering && !album && !state.lightbox && images.length === 0 && !!state.dir && !state.dir.error;
  if (dir && !state.dir?.error && (atEdge || emptyFolder)) {
    const tasks: Promise<void>[] = [];
    if (!canPrev) tasks.push(probeNeighbor(dir, -1).then((ok) => { canPrev = ok; }));
    if (!canNext) tasks.push(probeNeighbor(dir, 1).then((ok) => { canNext = ok; }));
    await Promise.all(tasks);
  }
  if (token !== edgeToken || (!filtering && !samePath(state.dir?.path || '', dir))) return;
  ui.lightboxPrev.disabled = !canPrev;
  ui.lightboxNext.disabled = !canNext;
  ui.folderPrev.disabled = !canPrev;
  ui.folderNext.disabled = !canNext;
}

export async function stepLightbox(delta: number): Promise<void> {
  if (stepping || state.lightboxMode === 'cover') return;
  stepping = true;
  try {
    const images = deps.imagePositions();
    const pos = state.lightbox ? images.indexOf(state.selectedIndex) : -1;
    if (pos >= 0) {
      const next = pos + delta;
      if (next >= 0 && next < images.length) {
        deps.selectEntry(images[next], true);
        showLightbox();
        deps.saveCurrentPictureContext();
        document.querySelector('[data-entry="' + state.selectedIndex + '"]')?.scrollIntoView({ block: 'nearest' });
        return;
      }
    }
    if (deps.isTagFiltering() || deps.isAlbumMode() || !state.dir?.path || state.dir.error) return;
    const dir = state.dir.path;
    const inImageList = deps.isImageListMode();
    let neighbor: NeighborImageResult | null = null;
    try {
      const raw = inImageList && state.imageListPath
        ? await bridge.neighborImageScoped(dir, delta, state.imageListPath)
        : await bridge.neighborImage(dir, delta);
      neighbor = JSON.parse(raw) as NeighborImageResult;
    } catch {
      neighbor = null;
    }
    if (!samePath(state.dir?.path || '', dir)) return;
    if (!neighbor?.path || !neighbor.folder) {
      void refreshEdges();
      return;
    }
    await deps.openDirectory(neighbor.folder, { reveal: neighbor.path, lightbox: true, preserveAlbum: inImageList });
  } finally {
    stepping = false;
  }
}

export async function addNoteForMenuImage(entry: PictureEntry): Promise<void> {
  if (!entry || entry.kind !== 'image' || !isImageNoteCapable()) return;
  const idx = deps.getEntries().findIndex((e) => e.kind === 'image' && samePath(e.path, entry.path));
  if (idx >= 0 && (!state.lightbox || state.selectedIndex !== idx)) {
    deps.selectEntry(idx, true);
    state.selectedImage = entry.path;
    state.lyricsBgReady = false;
    resolveLyricsBackground();
    state.lightbox = true;
    state.lightboxMode = 'gallery';
    ui.lightbox.classList.remove('cover-mode');
    ui.lightbox.hidden = false;
    resetLightboxZoom();
    ui.lightboxImage.src = mediaUrl(entry.path);
    ui.lightboxImage.alt = entry.name;
    updateFolderArrows();
    void refreshEdges();
  }
  await syncLightboxNoteForEntry(entry, { createIfMissing: true, focus: true });
}

export function bindLightboxEvents(): void {
  // Lightbox image load & stage resize tracking
  ui.lightboxImage.addEventListener('load', () => {
    if (!state.lightbox) return;
    if (pendingLbRestore) {
      const r = pendingLbRestore;
      pendingLbRestore = null;
      lbZoom = Math.max(1, Math.min(8, r.zoom));
      lbPanX = r.panX || 0;
      lbPanY = r.panY || 0;
      computeLightboxBaseSize();
      clampLightboxPan();
      applyLightboxTransform();
    } else {
      if (computeLightboxBaseSize() && lbZoom > 1.001) {
        alignLightboxTop();
      }
      clampLightboxPan();
      applyLightboxTransform();
    }
  });

  if (typeof ResizeObserver === 'function' && ui.lightbox) {
    const lbResizeObserver = new ResizeObserver(() => {
      if (state.lightbox) refreshLightboxLayout();
    });
    lbResizeObserver.observe(ui.lightbox);
  }

  // Lightbox close button, zoom toast & default scale sync
  ui.lightboxClose?.addEventListener('click', () => closeLightbox());
  ui.lightboxZoomOut?.addEventListener('click', () => stepLightboxZoom(-1));
  ui.lightboxZoomIn?.addEventListener('click', () => stepLightboxZoom(1));
  ui.lightboxZoomReset?.addEventListener('click', () => resetLightboxToDefault());
  ui.lightboxZoomToast?.addEventListener('pointerenter', () => {
    lbZoomToastHovered = true;
    window.clearTimeout(lbZoomToastTimer);
  });
  ui.lightboxZoomToast?.addEventListener('pointerleave', () => {
    lbZoomToastHovered = false;
    scheduleHideLightboxZoomToast();
  });

  // Resizable splitter between lightbox stage and note pane
  if (ui.lightboxNoteSplitter) {
    let splitDragging = false;
    let splitStartX = 0;
    let splitStartW = 0;
    ui.lightboxNoteSplitter.addEventListener('pointerdown', (event) => {
      if (event.button !== 0 || !ui.lightboxNotePane || ui.lightboxNotePane.hidden) return;
      event.preventDefault();
      splitDragging = true;
      splitStartX = event.clientX;
      splitStartW = ui.lightboxNotePane.getBoundingClientRect().width;
      ui.lightboxNoteSplitter.classList.add('dragging');
      ui.lightboxNoteSplitter.setPointerCapture(event.pointerId);
    });
    ui.lightboxNoteSplitter.addEventListener('pointermove', (event) => {
      if (!splitDragging) return;
      const dx = event.clientX - splitStartX;
      const maxW = Math.max(260, Math.round(window.innerWidth * 0.55));
      const nextW = Math.max(260, Math.min(maxW, splitStartW - dx));
      ui.lightbox.style.setProperty('--lb-note-w', Math.round(nextW) + 'px');
      refreshLightboxLayout();
    });
    const endSplitDrag = (): void => {
      if (!splitDragging) return;
      splitDragging = false;
      ui.lightboxNoteSplitter.classList.remove('dragging');
    };
    ui.lightboxNoteSplitter.addEventListener('pointerup', endSplitDrag);
    ui.lightboxNoteSplitter.addEventListener('pointercancel', endSplitDrag);
  }

  // Lightbox zoom (Ctrl+Wheel, or Wheel at original scale), page-like scroll (Wheel when page-zoomed), pan, and click
  ui.lightbox.addEventListener('wheel', (event) => {
    if (!state.lightbox) return;
    if (ui.lightboxNotePane && event.target instanceof Node && ui.lightboxNotePane.contains(event.target)) return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      zoomLightboxAt(event.clientX, event.clientY, lbZoom * factor, { notify: true, wheelArea: false });
      return;
    }
    if (lbZoom <= 1.001 || lbWheelZooming) {
      event.preventDefault();
      const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
      zoomLightboxAt(event.clientX, event.clientY, lbZoom * factor, { notify: false, wheelArea: true });
      return;
    }
    event.preventDefault();
    if (event.shiftKey && !event.deltaX) {
      lbPanX -= event.deltaY;
    } else {
      lbPanX -= event.deltaX;
      lbPanY -= event.deltaY;
    }
    clampLightboxPan();
    applyLightboxTransform();
  }, { passive: false });

  ui.lightboxImage.addEventListener('dblclick', (event) => {
    if (!state.lightbox) return;
    event.preventDefault();
    const def = getDefaultLightboxZoom();
    if (lbZoom > def + 0.05) resetLightboxZoom(def);
    else zoomLightboxAt(event.clientX, event.clientY, Math.max(2.2, def * 1.6), { notify: false, wheelArea: def <= 1.001 });
  });

  ui.lightboxImage.addEventListener('pointerdown', (event) => {
    if (!state.lightbox || event.button !== 0 || !canPanLightbox()) return;
    event.preventDefault();
    lbDragging = true;
    lbDidDrag = false;
    lbDragStartX = event.clientX;
    lbDragStartY = event.clientY;
    lbOrigPanX = lbPanX;
    lbOrigPanY = lbPanY;
    ui.lightboxImage.setPointerCapture(event.pointerId);
    applyLightboxTransform();
  });

  ui.lightboxImage.addEventListener('pointermove', (event) => {
    if (!lbDragging) return;
    const dx = event.clientX - lbDragStartX;
    const dy = event.clientY - lbDragStartY;
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) lbDidDrag = true;
    lbPanX = lbOrigPanX + dx;
    lbPanY = lbOrigPanY + dy;
    clampLightboxPan();
    applyLightboxTransform();
  });

  const endLbDrag = (): void => {
    if (!lbDragging) return;
    lbDragging = false;
    applyLightboxTransform();
  };
  ui.lightboxImage.addEventListener('pointerup', endLbDrag);
  ui.lightboxImage.addEventListener('pointercancel', endLbDrag);

  ui.lightbox.addEventListener('click', () => {
    if (lbDidDrag) lbDidDrag = false;
  });
  ui.lightboxPrev.addEventListener('click', () => { void stepLightbox(-1); });
  ui.lightboxNext.addEventListener('click', () => { void stepLightbox(1); });
  ui.folderPrev.addEventListener('click', () => { void stepLightbox(-1); });
  ui.folderNext.addEventListener('click', () => { void stepLightbox(1); });

  ui.addImageNoteBtn?.addEventListener('click', async () => {
    const entry = deps.getMenuEntries()[0];
    deps.hideImageMenu();
    if (!entry || entry.kind !== 'image' || !isImageNoteCapable()) return;
    const idx = deps.getEntries().findIndex((e) => e.kind === 'image' && samePath(e.path, entry.path));
    if (idx >= 0 && (!state.lightbox || state.selectedIndex !== idx)) {
      deps.selectEntry(idx, true);
      state.selectedImage = entry.path;
      state.lyricsBgReady = false;
      resolveLyricsBackground();
      state.lightbox = true;
      state.lightboxMode = 'gallery';
      ui.lightbox.classList.remove('cover-mode');
      ui.lightbox.hidden = false;
      resetLightboxZoom();
      ui.lightboxImage.src = mediaUrl(entry.path);
      ui.lightboxImage.alt = entry.name;
      updateFolderArrows();
      void refreshEdges();
    }
    await syncLightboxNoteForEntry(entry, { createIfMissing: true, focus: true });
  });

  ui.lightboxNotePane?.addEventListener('dragover', (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
  });
  ui.lightboxNotePane?.addEventListener('drop', async (event) => {
    event.preventDefault();
    event.stopPropagation();
    const ctrl = ensureLightboxNoteController();
    const st = ctrl?.getState();
    if (!ctrl || !st?.rootDir || !st?.notePath) return;
    const files = event.dataTransfer ? Array.from(event.dataTransfer.files || []) : [];
    for (const file of files) {
      if (!file.type || !file.type.startsWith('image/')) continue;
      try {
        const dataUrl = await readBlobAsDataUrl(file);
        const raw = await bridge.notepadSaveImageData(st.rootDir, st.notePath, dataUrl);
        const res = JSON.parse(raw || '{}') as NotepadImageResult;
        if (res.ok && res.file && res.path) {
          ctrl.insertImageBlockAtCaret(res.file, res.path);
        }
      } catch {
        // Skip unreadable files.
      }
    }
  });

  window.addEventListener('blur', () => { void saveLightboxNoteNow(); });
  window.addEventListener('pagehide', () => { void saveLightboxNoteNow(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void saveLightboxNoteNow();
  });

  (hooks as LightboxAppHooks).onExternalLightboxNoteChange = async (data) => {
    if (!lightboxNoteController || !state.lightbox || !data?.notePath) return;
    if (data.sourceWindowId === windowId) return;
    const st = lightboxNoteController.getState();
    if (st.rootDir && st.notePath && samePath(st.notePath, data.notePath) && !st.dirty) {
      await lightboxNoteController.loadNote(st.rootDir, st.notePath);
    }
  };
}
