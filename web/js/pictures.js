import { t } from './i18n.js';
import {
  bridge, ui, folderSvg, state, hooks,
  samePath, normPath, baseName, esc, mediaUrl, thumbUrl, positionPopup, saveNow
} from './state.js';
import { resolveLyricsBackground } from './lyrics.js';

let dirGen = 0;
let filterGen = 0;
let edgeToken = 0;
let stepping = false;
let menuTargets = [];
let menuEntries = [];
let imageClip = null;
let dragPaths = null;
let suppressClick = false;

// Lightbox zoom & pan state
let lbZoom = 1;
let lbPanX = 0;
let lbPanY = 0;
let lbDragging = false;
let lbDidDrag = false;
let lbDragStartX = 0;
let lbDragStartY = 0;
let lbOrigPanX = 0;
let lbOrigPanY = 0;

// Modal state
let modalHandler = null;

export function isDraggingPicture() {
  return !!dragPaths;
}

export function getDraggedPicturePaths() {
  return Array.isArray(dragPaths) ? [...dragPaths] : [];
}

export function clearDraggedPicturePaths() {
  dragPaths = null;
}

export function isModalOpen() {
  return !ui.inputModal.hidden;
}

export function isTagFiltering() {
  return state.activeTagIds.length > 0;
}

export function openInputModal({ title, value = '', placeholder = '', confirmText, onSubmit }) {
  hooks.hideAllMenus();
  modalHandler = onSubmit;
  ui.inputModalTitle.textContent = title || '';
  ui.inputModalField.value = value;
  ui.inputModalField.placeholder = placeholder;
  ui.inputModalOk.textContent = confirmText ?? t('modal.ok');
  ui.inputModalError.hidden = true;
  ui.inputModalError.textContent = '';
  ui.inputModal.hidden = false;
  requestAnimationFrame(() => {
    ui.inputModalField.focus();
    ui.inputModalField.select();
  });
}

export function closeInputModal() {
  ui.inputModal.hidden = true;
  ui.inputModalError.hidden = true;
  ui.inputModalError.textContent = '';
  modalHandler = null;
}

function applyTagState(data) {
  if (!data) return;
  state.tags = Array.isArray(data.tags) ? data.tags : [];
  state.tagAssignments = data.assignments && typeof data.assignments === 'object' ? data.assignments : {};
  const valid = new Set(state.tags.map((t) => t.id));
  state.activeTagIds = state.activeTagIds.filter((id) => valid.has(id));
  hooks.renderSidebar();
}

export async function loadTags() {
  try {
    const data = JSON.parse(await bridge.loadTags());
    applyTagState(data);
  } catch {
    state.tags = [];
    state.tagAssignments = {};
  }
}

export function isAlbumMode() {
  return !!state.albumPath;
}

export function clearTagFilter(reopen = true) {
  if (state.activeTagIds.length === 0) return;
  state.activeTagIds = [];
  hooks.renderSidebar();
  const targetDir = state.picturesDir || state.lastPictureDirectory || state.dir?.path;
  if (reopen && targetDir) {
    openDirectory(targetDir, { record: false });
  }
}

export async function toggleTagFilter(tagId) {
  state.albumPath = '';
  const idx = state.activeTagIds.indexOf(tagId);
  if (idx >= 0) state.activeTagIds.splice(idx, 1);
  else state.activeTagIds.push(tagId);
  hooks.showView('pictures');
  hooks.renderSidebar();
  if (state.activeTagIds.length === 0) {
    const targetDir = state.picturesDir || state.lastPictureDirectory || state.dir?.path;
    if (targetDir) await openDirectory(targetDir, { record: false });
    return;
  }
  await refreshTagFilter();
}

export async function refreshTagFilter(options = {}) {
  const gen = ++filterGen;
  const keep = options.lightbox === true;
  const reveal = options.reveal || '';
  if (!keep) closeLightbox();
  let result;
  try {
    result = JSON.parse(await bridge.filterImagesByTags(JSON.stringify({ tagIds: state.activeTagIds })));
  } catch {
    result = { images: [] };
  }
  if (gen !== filterGen || state.activeTagIds.length === 0) return;
  if (result.pruned && result.state) applyTagState(result.state);
  state.entries = (result.images || []).map((item) => ({ kind: 'image', name: item.name, path: item.path }));
  if (reveal) state.selectedImage = reveal;
  state.selectedIndex = state.entries.findIndex((entry) => samePath(entry.path, state.selectedImage));
  state.picked = state.selectedIndex >= 0 ? [state.selectedIndex] : [];
  state.anchor = state.selectedIndex;
  if (Array.isArray(options.pickPaths) && options.pickPaths.length > 0) {
    state.picked = [];
    state.entries.forEach((entry, index) => {
      if (options.pickPaths.some((p) => samePath(p, entry.path))) state.picked.push(index);
    });
    if (state.picked.length > 0) {
      state.selectedIndex = state.picked[0];
      state.anchor = state.picked[0];
      state.selectedImage = state.entries[state.selectedIndex].path;
    }
  }
  renderPictures();
  if (keep) {
    const entry = state.entries[state.selectedIndex];
    if (entry?.kind === 'image') {
      state.lightbox = true;
      state.lightboxMode = 'gallery';
      ui.lightbox.hidden = false;
      showLightbox();
    } else {
      closeLightbox();
    }
  }
}

export function promptCreateTag() {
  openInputModal({
    title: t('tags.newTitle'),
    placeholder: t('tags.newPlaceholder'),
    confirmText: t('pictures.create'),
    onSubmit: async (value) => {
      let res;
      try {
        res = JSON.parse(await bridge.createTag(value));
      } catch {
        return t('tags.createFailed');
      }
      if (!res?.ok) return res?.error || t('tags.createFailed');
      applyTagState(res.state);
      return null;
    }
  });
}

export function promptRenameTag(tagId) {
  const tag = state.tags.find((t) => t.id === tagId);
  if (!tag) return;
  openInputModal({
    title: t('tags.renameTitle'),
    value: tag.name,
    placeholder: t('tags.renamePlaceholder'),
    confirmText: t('tags.save'),
    onSubmit: async (value) => {
      let res;
      try {
        res = JSON.parse(await bridge.renameTag(tagId, value));
      } catch {
        return t('tags.renameFailed');
      }
      if (!res?.ok) return res?.error || t('tags.renameFailed');
      applyTagState(res.state);
      if (isTagFiltering()) renderPictures();
      return null;
    }
  });
}

export async function removeTag(tagId) {
  const wasFiltering = state.activeTagIds.includes(tagId);
  let res;
  try {
    res = JSON.parse(await bridge.deleteTag(tagId));
  } catch {
    return;
  }
  if (!res?.ok) return;
  applyTagState(res.state);
  if (wasFiltering) {
    if (state.activeTagIds.length > 0) await refreshTagFilter();
    else {
      const targetDir = state.picturesDir || state.lastPictureDirectory || state.dir?.path;
      if (targetDir) await openDirectory(targetDir, { record: false });
    }
  }
}

function rememberDirectory(path) {
  state.lastPictureDirectory = path;
  hooks.renderSidebar();
  saveNow();
}

export async function openAlbum(albumPath, options = {}) {
  await openDirectory(albumPath, { ...options, record: false, album: true });
}

export async function openDirectory(path, options = {}) {
  const album = options.album === true || (options.preserveAlbum === true && !!state.albumPath);
  const record = album ? false : options.record !== false;
  const fallback = album ? false : options.fallback === true;
  const reveal = options.reveal || '';
  const keep = options.lightbox === true;
  if (album) {
    if (options.album === true || !state.albumPath) state.albumPath = path;
  } else {
    state.albumPath = '';
  }
  if (state.activeTagIds.length > 0) {
    state.activeTagIds = [];
  }
  const gen = ++dirGen;
  if (!keep) closeLightbox();
  let result;
  try {
    result = JSON.parse(await bridge.listDirectory(path));
  } catch {
    if (gen !== dirGen) return;
    state.dir = { path, name: baseName(path), isRoot: false, parent: '', crumbs: [], error: 'denied' };
    state.entries = [];
    state.selectedIndex = -1;
    state.picked = [];
    state.anchor = -1;
    renderPictures();
    hooks.renderSidebar();
    return;
  }
  if (gen !== dirGen) return;
  if (result.error === 'missing' && fallback) {
    const pictures = await bridge.getPicturesFolder();
    if (pictures && !samePath(pictures, path)) {
      await openDirectory(pictures, { record, fallback: false });
      return;
    }
  }

  state.dir = result;
  state.entries = result.error ? [] : [
    ...(result.folders || []).map((item) => ({ kind: 'dir', name: item.name, path: item.path })),
    ...(result.images || []).map((item) => ({ kind: 'image', name: item.name, path: item.path }))
  ];
  if (reveal) state.selectedImage = reveal;
  state.selectedIndex = state.entries.findIndex((entry) => entry.kind === 'image' && samePath(entry.path, state.selectedImage));
  state.picked = state.selectedIndex >= 0 ? [state.selectedIndex] : [];
  state.anchor = state.selectedIndex;
  if (Array.isArray(options.pickPaths) && options.pickPaths.length > 0) {
    state.picked = [];
    state.entries.forEach((entry, index) => {
      if ((entry.kind === 'image' || entry.kind === 'dir') && options.pickPaths.some((p) => samePath(p, entry.path))) state.picked.push(index);
    });
    if (state.picked.length > 0) {
      state.selectedIndex = state.picked[0];
      state.anchor = state.picked[0];
      state.selectedImage = state.entries[state.selectedIndex].path;
    }
  }
  renderPictures();
  if (keep) {
    const entry = state.entries[state.selectedIndex];
    if (entry?.kind === 'image') {
      state.lightbox = true;
      state.lightboxMode = 'gallery';
      ui.lightbox.hidden = false;
      showLightbox();
      document.querySelector('[data-entry="' + state.selectedIndex + '"]')?.scrollIntoView({ block: 'nearest' });
    } else {
      closeLightbox();
    }
  }
  if (!result.error && !album) state.picturesDir = result.path;
  if (!result.error && record) rememberDirectory(result.path);
  else hooks.renderSidebar();
}

export function renderPictures() {
  const filtering = isTagFiltering();
  const album = isAlbumMode() && !filtering;
  const topbar = ui.viewPictures.querySelector('.topbar');
  if (topbar) topbar.hidden = album;
  ui.viewPictures.classList.toggle('album-mode', album);
  ui.upButton.hidden = filtering || album;
  if (ui.pickPicturesFolder) ui.pickPicturesFolder.hidden = filtering || album;
  ui.crumbs.hidden = filtering || album;
  ui.tagFilterBar.hidden = !filtering;

  if (filtering) {
    ui.tagFilterPills.innerHTML = state.activeTagIds.map((id) => {
      const tag = state.tags.find((tg) => tg.id === id);
      if (!tag) return '';
      return '<button type="button" class="tag-pill" data-unfilter-tag="' + esc(id) + '" title="' + esc(t('pictures.unfilterTitle')) + '">' + esc(tag.name) + ' <span>×</span></button>';
    }).join('');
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
    if (state.entries.length === 0) status = t('pictures.emptyTagMatch');
  } else {
    if (state.dir?.error === 'missing') status = t('pictures.missingDir');
    else if (state.dir?.error) status = t('pictures.deniedDir');
    else if (state.entries.length === 0) status = t('pictures.emptyDir');
  }
  ui.pictureStatus.hidden = !status;
  ui.pictureStatus.textContent = status;
  ui.pictureGrid.hidden = !!status;
  if (status) ui.pictureGrid.innerHTML = '';
  else {
    ui.pictureGrid.innerHTML = state.entries.map((entry, index) => {
      const selected = tileSelected(entry, index) ? ' selected' : '';
      if (entry.kind === 'dir') {
        return '<button type="button" class="tile' + selected + '" draggable="true" data-entry="' + index + '"><div class="thumb">' + folderSvg + '</div><div class="tile-name">' + esc(entry.name) + '</div></button>';
      }
      return '<button type="button" class="tile' + selected + '" draggable="true" data-entry="' + index + '"><div class="thumb"><img alt="" loading="lazy" draggable="false" src="' + esc(thumbUrl(entry.path)) + '"></div><div class="tile-name">' + esc(entry.name) + '</div></button>';
    }).join('');
  }
  updateFolderArrows();
  refreshEdges();
}

function tileSelected(entry, index) {
  return !!entry && state.picked.includes(index);
}

function paintSelection() {
  ui.pictureGrid.querySelectorAll('[data-entry]').forEach((el) => {
    const index = Number(el.dataset.entry);
    el.classList.toggle('selected', tileSelected(state.entries[index], index));
  });
}

function indexesBetween(from, to) {
  const start = Math.min(from, to);
  const end = Math.max(from, to);
  const indexes = [];
  for (let index = start; index <= end; index += 1) {
    if (state.entries[index]) indexes.push(index);
  }
  return indexes;
}

function focusImages(indexes, focus) {
  state.picked = indexes;
  state.selectedIndex = focus;
  const entry = state.entries[focus];
  if (entry?.kind === 'image' && !samePath(state.selectedImage, entry.path)) {
    state.selectedImage = entry.path;
    state.lyricsBgReady = false;
    resolveLyricsBackground();
  }
  paintSelection();
}

function selectEntry(index, promoteImage) {
  const entry = state.entries[index];
  state.anchor = index;
  state.selectedIndex = index;
  state.picked = entry ? [index] : [];
  if (promoteImage && entry?.kind === 'image' && !samePath(state.selectedImage, entry.path)) {
    state.selectedImage = entry.path;
    state.lyricsBgReady = false;
    resolveLyricsBackground();
  }
  paintSelection();
}

function pickedEntries() {
  return state.picked
    .map((index) => state.entries[index])
    .filter((entry) => entry?.kind === 'image' || entry?.kind === 'dir');
}

function pickedPaths() {
  return pickedEntries().map((entry) => entry.path);
}

function columnCount() {
  const tiles = [...ui.pictureGrid.children];
  if (tiles.length === 0) return 1;
  const top = tiles[0].offsetTop;
  let count = 0;
  for (const tile of tiles) {
    if (tile.offsetTop !== top) break;
    count += 1;
  }
  return Math.max(1, count);
}

export function moveSelection(rowDelta, colDelta) {
  if (state.entries.length === 0) return;
  if (state.selectedIndex < 0) {
    selectEntry(0, state.entries[0].kind === 'image');
    document.querySelector('[data-entry="0"]')?.scrollIntoView({ block: 'nearest' });
    return;
  }
  let index = state.selectedIndex + colDelta + rowDelta * columnCount();
  index = Math.max(0, Math.min(state.entries.length - 1, index));
  selectEntry(index, state.entries[index].kind === 'image');
  document.querySelector('[data-entry="' + index + '"]')?.scrollIntoView({ block: 'nearest' });
}

export function activateSelection() {
  const entry = state.entries[state.selectedIndex];
  if (!entry || state.lightbox) return;
  if (entry.kind === 'dir') openDirectory(entry.path, { preserveAlbum: true });
  else openLightbox();
}

export function imagePositions() {
  const positions = [];
  state.entries.forEach((entry, index) => {
    if (entry.kind === 'image') positions.push(index);
  });
  return positions;
}

function applyLightboxTransform() {
  if (lbZoom <= 1.001) {
    lbZoom = 1;
    lbPanX = 0;
    lbPanY = 0;
    ui.lightboxImage.style.transform = '';
    ui.lightboxImage.classList.remove('zoomed', 'dragging');
    return;
  }
  ui.lightboxImage.style.transform = 'translate(' + lbPanX.toFixed(1) + 'px, ' + lbPanY.toFixed(1) + 'px) scale(' + lbZoom.toFixed(4) + ')';
  ui.lightboxImage.classList.add('zoomed');
  ui.lightboxImage.classList.toggle('dragging', lbDragging);
}

function resetLightboxZoom() {
  lbZoom = 1;
  lbPanX = 0;
  lbPanY = 0;
  lbDragging = false;
  lbDidDrag = false;
  applyLightboxTransform();
}

function clampLightboxPan() {
  const box = ui.lightbox.getBoundingClientRect();
  const baseW = ui.lightboxImage.offsetWidth || 0;
  const baseH = ui.lightboxImage.offsetHeight || 0;
  const maxX = Math.max(0, (baseW * lbZoom - box.width) / 2 + box.width * 0.25);
  const maxY = Math.max(0, (baseH * lbZoom - box.height) / 2 + box.height * 0.25);
  lbPanX = Math.max(-maxX, Math.min(maxX, lbPanX));
  lbPanY = Math.max(-maxY, Math.min(maxY, lbPanY));
}

function zoomLightboxAt(clientX, clientY, nextZoom) {
  const clamped = Math.max(1, Math.min(8, nextZoom));
  if (clamped <= 1.001) {
    resetLightboxZoom();
    return;
  }
  const box = ui.lightbox.getBoundingClientRect();
  const cx = box.left + box.width / 2;
  const cy = box.top + box.height / 2;
  const dx = (clientX - cx - lbPanX) / lbZoom;
  const dy = (clientY - cy - lbPanY) / lbZoom;
  lbZoom = clamped;
  lbPanX = clientX - cx - dx * lbZoom;
  lbPanY = clientY - cy - dy * lbZoom;
  clampLightboxPan();
  applyLightboxTransform();
}

function openLightbox() {
  const entry = state.entries[state.selectedIndex];
  if (!entry || entry.kind !== 'image') return;
  state.selectedImage = entry.path;
  state.lyricsBgReady = false;
  resolveLyricsBackground();
  state.lightbox = true;
  state.lightboxMode = 'gallery';
  ui.lightbox.classList.remove('cover-mode');
  ui.lightbox.hidden = false;
  showLightbox();
}

export function openCoverLightbox(path) {
  if (!path) return;
  hooks.hideAllMenus();
  state.lightbox = true;
  state.lightboxMode = 'cover';
  ui.lightbox.classList.add('cover-mode');
  ui.lightbox.hidden = false;
  resetLightboxZoom();
  ui.lightboxImage.src = mediaUrl(path);
  ui.lightboxImage.alt = t('pictures.coverAlt');
  updateFolderArrows();
}

function showLightbox() {
  const entry = state.entries[state.selectedIndex];
  if (!entry || entry.kind !== 'image') return;
  resetLightboxZoom();
  ui.lightboxImage.src = mediaUrl(entry.path);
  ui.lightboxImage.alt = entry.name;
  updateFolderArrows();
  refreshEdges();
}

export function closeLightbox() {
  if (!state.lightbox) return;
  state.lightbox = false;
  state.lightboxMode = 'gallery';
  ui.lightbox.classList.remove('cover-mode');
  ui.lightbox.hidden = true;
  resetLightboxZoom();
  ui.lightboxImage.removeAttribute('src');
  updateFolderArrows();
  refreshEdges();
}

export function updateFolderArrows() {
  const show = !isTagFiltering() && !isAlbumMode() && !!state.dir && !state.dir.error && imagePositions().length === 0 && !state.lightbox && state.view === 'pictures';
  ui.folderPrev.hidden = !show;
  ui.folderNext.hidden = !show;
}

async function refreshEdges() {
  const token = ++edgeToken;
  if (state.lightboxMode === 'cover') return;
  const filtering = isTagFiltering();
  const album = isAlbumMode();
  const dir = state.dir?.path || '';
  const images = imagePositions();
  const pos = state.lightbox ? images.indexOf(state.selectedIndex) : -1;
  let canPrev = pos > 0;
  let canNext = pos >= 0 && pos < images.length - 1;
  const atEdge = !filtering && !album && state.lightbox && (!canPrev || !canNext);
  const emptyFolder = !filtering && !album && !state.lightbox && images.length === 0 && !!state.dir && !state.dir.error;
  if (dir && !state.dir?.error && (atEdge || emptyFolder)) {
    const tasks = [];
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

async function probeNeighbor(dir, delta) {
  try {
    const found = JSON.parse(await bridge.neighborImage(dir, delta));
    return !!found?.path;
  } catch {
    return false;
  }
}

export async function stepLightbox(delta) {
  if (stepping || state.lightboxMode === 'cover') return;
  stepping = true;
  try {
    const images = imagePositions();
    const pos = state.lightbox ? images.indexOf(state.selectedIndex) : -1;
    if (pos >= 0) {
      const next = pos + delta;
      if (next >= 0 && next < images.length) {
        selectEntry(images[next], true);
        showLightbox();
        document.querySelector('[data-entry="' + state.selectedIndex + '"]')?.scrollIntoView({ block: 'nearest' });
        return;
      }
    }
    if (isTagFiltering() || isAlbumMode() || !state.dir?.path || state.dir.error) return;
    const dir = state.dir.path;
    let neighbor = null;
    try {
      neighbor = JSON.parse(await bridge.neighborImage(dir, delta));
    } catch {
      neighbor = null;
    }
    if (!samePath(state.dir?.path || '', dir)) return;
    if (!neighbor?.path || !neighbor.folder) {
      refreshEdges();
      return;
    }
    await openDirectory(neighbor.folder, { reveal: neighbor.path, lightbox: true });
  } finally {
    stepping = false;
  }
}

function releaseImage(path) {
  const url = mediaUrl(path);
  document.querySelectorAll('img').forEach((img) => {
    if (img.getAttribute('src') === url) img.removeAttribute('src');
  });
  if (ui.lightboxImage.getAttribute('src') === url) ui.lightboxImage.removeAttribute('src');
}

function pathInside(parent, child) {
  const root = normPath(parent);
  const item = normPath(child);
  if (!root || !item) return false;
  if (item === root) return true;
  return item.startsWith(root + '\\');
}

function removedPath(path, doomed) {
  return doomed.some((item) => samePath(item, path) || pathInside(item, path));
}

async function deleteImageFiles(paths) {
  const doomed = paths.filter(Boolean);
  if (doomed.length === 0) return;
  const entries = state.entries.map((entry) => entry.path);
  const current = state.entries[state.selectedIndex]?.path || '';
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
  const followEntry = state.entries.find((entry) => samePath(entry.path, follow));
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
    reveal: followEntry?.kind === 'image' ? follow : '',
    lightbox: inLightbox && !!follow,
    pickPaths: follow ? [follow] : []
  });
}

export function hideImageMenu() {
  ui.imageMenu.hidden = true;
  ui.imageTagMenu.hidden = true;
  ui.imageTagMenu.innerHTML = '';
  menuTargets = [];
  menuEntries = [];
}

async function clipboardKind() {
  try {
    return String(await bridge.clipboardKind() || '');
  } catch {
    return '';
  }
}

function renderImageTagMenu() {
  const imagePaths = menuEntries.filter((e) => e.kind === 'image').map((e) => e.path);
  if (imagePaths.length === 0 || state.tags.length === 0) {
    ui.imageTagMenu.hidden = true;
    ui.imageTagMenu.innerHTML = '';
    return;
  }
  const rows = ['<div class="menu-sep"></div><div class="menu-label">' + esc(t('pictures.menuTags')) + '</div>'];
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

function showImageMenu(x, y, entries, kind) {
  hooks.hideAllMenus();
  const filtering = isTagFiltering();
  const paths = entries.map((e) => e.path);
  const singleDir = !filtering && entries.length === 1 && entries[0].kind === 'dir';
  const singleFilteredImage = filtering && entries.length === 1 && entries[0].kind === 'image';
  const canPaste = !filtering && (kind === 'files' || kind === 'image') && !!state.dir?.path && !state.dir.error;

  ui.newFolderBtn.hidden = filtering || paths.length > 0 || !state.dir?.path || !!state.dir.error;
  ui.renameFolderBtn.hidden = !singleDir;
  ui.revealInFolderBtn.hidden = !singleFilteredImage;
  ui.copyImageBtn.hidden = paths.length === 0;
  ui.cutImageBtn.hidden = filtering || paths.length === 0;
  ui.deleteImageBtn.hidden = paths.length === 0;
  ui.pasteImageBtn.hidden = !canPaste;

  menuEntries = entries.slice();
  menuTargets = paths.slice();
  renderImageTagMenu();

  const hasAny = !ui.newFolderBtn.hidden
    || !ui.renameFolderBtn.hidden
    || !ui.revealInFolderBtn.hidden
    || !ui.copyImageBtn.hidden
    || !ui.cutImageBtn.hidden
    || !ui.pasteImageBtn.hidden
    || !ui.deleteImageBtn.hidden
    || !ui.imageTagMenu.hidden;

  if (!hasAny) {
    hideImageMenu();
    return;
  }
  positionPopup(ui.imageMenu, x, y);
}

function createMenuFolder() {
  const folder = state.dir?.path || '';
  hideImageMenu();
  if (!folder) return;
  openInputModal({
    title: t('pictures.newFolderTitle'),
    placeholder: t('pictures.newFolderPlaceholder'),
    confirmText: t('pictures.create'),
    onSubmit: async (value) => {
      let result = null;
      try {
        result = JSON.parse(await bridge.createFolder(folder, value));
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

function renameMenuFolder() {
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
      let result = null;
      try {
        result = JSON.parse(await bridge.renameFolder(oldPath, value));
      } catch {
        return t('tags.renameFailed');
      }
      if (!result?.ok) return result?.error || t('tags.renameFailed');
      await loadTags();
      saveNow();
      if (currentDir) {
        await openDirectory(currentDir, {
          record: false,
          preserveAlbum: true,
          lightbox: false,
          pickPaths: [newPath]
        });
      }
      return null;
    }
  });
}

async function revealFilteredImageInFolder() {
  const entry = menuEntries[0];
  hideImageMenu();
  if (!entry || entry.kind !== 'image') return;
  let parent = '';
  try { parent = await bridge.getParent(entry.path); } catch { parent = ''; }
  if (!parent) return;
  closeLightbox();
  await openDirectory(parent, { reveal: entry.path, pickPaths: [entry.path] });
}

function dropTargetEntry(event) {
  if (isTagFiltering()) return null;
  const tile = event.target instanceof Element ? event.target.closest('[data-entry]') : null;
  if (!tile || !dragPaths || !ui.pictureGrid.contains(tile)) return null;
  const entry = state.entries[Number(tile.dataset.entry)];
  if (!entry || entry.kind !== 'dir') return null;
  const paths = dragPaths.filter((path) => !samePath(path, entry.path) && !pathInside(path, entry.path));
  if (paths.length === 0) return null;
  return { tile, entry, paths };
}

function clearDropTarget() {
  ui.pictureGrid.querySelectorAll('.drop-target').forEach((el) => el.classList.remove('drop-target'));
}

async function moveDropped(directory, paths) {
  const sources = paths.filter(Boolean);
  if (!directory || sources.length === 0 || !state.dir?.path) return;
  for (const path of sources) releaseImage(path);
  let result = null;
  try {
    result = JSON.parse(await bridge.moveInto(JSON.stringify({ directory, paths: sources })));
  } catch {
    result = null;
  }
  if (!result?.ok || !Array.isArray(result.paths) || result.paths.length === 0) return;
  await loadTags();
  const entries = state.entries.map((entry) => entry.path);
  const current = state.entries[state.selectedIndex]?.path || '';
  const inLightbox = state.lightbox && removedPath(current, sources);
  let follow = '';
  if (removedPath(current, sources) || removedPath(state.selectedImage, sources)) {
    const pos = entries.findIndex((path) => samePath(path, current || state.selectedImage));
    const next = entries.slice(Math.max(pos, 0) + 1).find((path) => !removedPath(path, sources));
    const prev = entries.slice(0, Math.max(pos, 0)).reverse().find((path) => !removedPath(path, sources));
    follow = next || prev || '';
  }
  const followEntry = state.entries.find((entry) => samePath(entry.path, follow));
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

async function stageMenuImages(op) {
  const paths = menuTargets.slice();
  hideImageMenu();
  if (paths.length === 0) return;
  imageClip = { op, paths };
  try {
    const result = JSON.parse(await bridge.stageImages(JSON.stringify({ op, paths })));
    if (!result?.ok) imageClip = null;
  } catch {
    imageClip = null;
  }
}

async function pasteMenuImages() {
  const folder = state.dir?.path || '';
  const keepLightbox = state.lightbox;
  const clip = imageClip;
  hideImageMenu();
  if (!folder) return;
  if (clip?.op === 'cut' && (await clipboardKind()) === 'files') {
    for (const path of clip.paths) releaseImage(path);
  }
  let result = null;
  try {
    result = JSON.parse(await bridge.pasteImages(folder));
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

export async function goParent() {
  if (isTagFiltering()) {
    clearTagFilter(true);
    return;
  }
  if (!state.dir?.path || state.dir.isRoot) return;
  if (isAlbumMode() && samePath(state.dir.path, state.albumPath)) return;
  const parent = await bridge.getParent(state.dir.path);
  if (parent) await openDirectory(parent, { preserveAlbum: true });
}

export function bindPictureEvents() {
  ui.upButton.addEventListener('click', () => goParent());
  ui.pickPicturesFolder?.addEventListener('click', async () => {
    try {
      const folder = await bridge.pickSingleFolder(t('pictures.pickFolderTitle'));
      if (folder) await openDirectory(folder);
    } catch {
      // Ignore canceled or failed folder picker calls.
    }
  });
  ui.crumbs.addEventListener('click', (event) => {
    const button = event.target.closest('[data-crumb]');
    if (!button || !state.dir?.crumbs) return;
    const crumb = state.dir.crumbs[Number(button.dataset.crumb)];
    if (crumb?.path) openDirectory(crumb.path);
  });

  ui.clearTagFilterBtn.addEventListener('click', () => clearTagFilter(true));
  ui.tagFilterPills.addEventListener('click', (event) => {
    const pill = event.target.closest('[data-unfilter-tag]');
    if (!pill) return;
    toggleTagFilter(pill.dataset.unfilterTag);
  });

  ui.addTagBtn.addEventListener('click', () => promptCreateTag());
  ui.tagItems.addEventListener('click', (event) => {
    const del = event.target.closest('[data-tag-delete]');
    if (del) {
      removeTag(del.dataset.tagDelete);
      return;
    }
    const ren = event.target.closest('[data-tag-rename]');
    if (ren) {
      promptRenameTag(ren.dataset.tagRename);
      return;
    }
    const btn = event.target.closest('[data-tag-filter]');
    if (!btn) return;
    toggleTagFilter(btn.dataset.tagFilter);
  });

  // Input modal events
  ui.inputModalCancel.addEventListener('click', () => closeInputModal());
  ui.inputModal.addEventListener('click', (event) => {
    if (event.target === ui.inputModal) closeInputModal();
  });
  ui.inputModalForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!modalHandler) return;
    const value = ui.inputModalField.value;
    ui.inputModalOk.disabled = true;
    let error = null;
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

  ui.tagItems.addEventListener('dragstart', (event) => {
    const btn = event.target instanceof Element ? event.target.closest('[data-tag-filter]') : null;
    if (!btn) {
      event.preventDefault();
      return;
    }
    const tagId = btn.dataset.tagFilter;
    const paths = [];
    for (const [imgPath, ids] of Object.entries(state.tagAssignments || {})) {
      if (Array.isArray(ids) && ids.includes(tagId)) paths.push(imgPath);
    }
    if (paths.length === 0) {
      event.preventDefault();
      return;
    }
    dragPaths = paths;
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'copy';
      event.dataTransfer.setData('text/plain', dragPaths.join('\n'));
    }
  });
  ui.tagItems.addEventListener('dragend', () => {
    dragPaths = null;
  });

  ui.pictureGrid.addEventListener('dragstart', (event) => {
    const tile = event.target instanceof Element ? event.target.closest('[data-entry]') : null;
    if (!tile) {
      event.preventDefault();
      return;
    }
    const index = Number(tile.dataset.entry);
    const entry = state.entries[index];
    if (!entry) {
      event.preventDefault();
      return;
    }
    dragPaths = state.picked.includes(index) ? pickedPaths() : [entry.path];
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
    moveDropped(target.entry.path, target.paths);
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
    const tile = event.target.closest('[data-entry]');
    if (!tile) return;
    const index = Number(tile.dataset.entry);
    const entry = state.entries[index];
    if (!entry) return;
    if (event.shiftKey && state.anchor >= 0) {
      const range = indexesBetween(state.anchor, index);
      const next = event.ctrlKey || event.metaKey ? [...new Set([...state.picked, ...range])] : range;
      focusImages(next, index);
      return;
    }
    if (event.ctrlKey || event.metaKey) {
      state.anchor = index;
      const next = state.picked.includes(index)
        ? state.picked.filter((item) => item !== index)
        : [...state.picked, index];
      focusImages(next, index);
      return;
    }
    state.anchor = index;
    focusImages([index], index);
  });
  ui.pictureGrid.addEventListener('dblclick', (event) => {
    const tile = event.target.closest('[data-entry]');
    if (!tile) return;
    const index = Number(tile.dataset.entry);
    const entry = state.entries[index];
    if (!entry) return;
    if (entry.kind === 'dir') {
      openDirectory(entry.path, { preserveAlbum: true });
      return;
    }
    selectEntry(index, true);
    openLightbox();
  });

  // Lightbox zoom, pan, and click
  ui.lightbox.addEventListener('wheel', (event) => {
    if (!state.lightbox) return;
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
    zoomLightboxAt(event.clientX, event.clientY, lbZoom * factor);
  }, { passive: false });

  ui.lightboxImage.addEventListener('dblclick', (event) => {
    if (!state.lightbox) return;
    event.preventDefault();
    if (lbZoom > 1.01) resetLightboxZoom();
    else zoomLightboxAt(event.clientX, event.clientY, 2.2);
  });

  ui.lightboxImage.addEventListener('pointerdown', (event) => {
    if (!state.lightbox || event.button !== 0 || lbZoom <= 1.01) return;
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

  const endLbDrag = () => {
    if (!lbDragging) return;
    lbDragging = false;
    applyLightboxTransform();
  };
  ui.lightboxImage.addEventListener('pointerup', endLbDrag);
  ui.lightboxImage.addEventListener('pointercancel', endLbDrag);

  ui.lightbox.addEventListener('click', (event) => {
    if (lbDidDrag) {
      lbDidDrag = false;
      return;
    }
    if (event.target === ui.lightbox) closeLightbox();
  });
  ui.lightboxPrev.addEventListener('click', () => stepLightbox(-1));
  ui.lightboxNext.addEventListener('click', () => stepLightbox(1));
  ui.folderPrev.addEventListener('click', () => stepLightbox(-1));
  ui.folderNext.addEventListener('click', () => stepLightbox(1));

  ui.newFolderBtn.addEventListener('click', () => createMenuFolder());
  ui.renameFolderBtn.addEventListener('click', () => renameMenuFolder());
  ui.revealInFolderBtn.addEventListener('click', () => revealFilteredImageInFolder());
  ui.copyImageBtn.addEventListener('click', () => stageMenuImages('copy'));
  ui.cutImageBtn.addEventListener('click', () => stageMenuImages('cut'));
  ui.pasteImageBtn.addEventListener('click', () => pasteMenuImages());
  ui.deleteImageBtn.addEventListener('click', () => {
    const paths = menuTargets.slice();
    hideImageMenu();
    if (paths.length > 0) deleteImageFiles(paths);
  });

  ui.imageTagMenu.addEventListener('click', async (event) => {
    const btn = event.target.closest('[data-toggle-tag]');
    if (!btn) return;
    const tagId = btn.dataset.toggleTag;
    const mode = btn.dataset.tagMode;
    const assigned = mode !== 'all';
    const imagePaths = menuEntries.filter((e) => e.kind === 'image').map((e) => e.path);
    if (imagePaths.length === 0) return;
    try {
      const res = JSON.parse(await bridge.setImageTag(JSON.stringify({ paths: imagePaths, tagId, assigned })));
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

  document.addEventListener('contextmenu', async (event) => {
    if (state.lightbox && state.lightboxMode === 'cover') return;
    if (state.view !== 'pictures') return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('#imageMenu')) return;
    const tile = target.closest('[data-entry]');
    if (tile && ui.pictureGrid.contains(tile)) {
      const index = Number(tile.dataset.entry);
      const entry = state.entries[index];
      if (entry?.kind !== 'image' && entry?.kind !== 'dir') return;
      event.preventDefault();
      if (!state.picked.includes(index)) {
        state.anchor = index;
        focusImages([index], index);
      }
      showImageMenu(event.clientX, event.clientY, pickedEntries(), await clipboardKind());
      return;
    }
    if (state.lightbox && state.lightboxMode === 'gallery' && target.closest('#lightboxImage')) {
      const entry = state.entries[state.selectedIndex];
      if (entry?.kind !== 'image') return;
      event.preventDefault();
      showImageMenu(event.clientX, event.clientY, [entry], await clipboardKind());
      return;
    }
    const blank = target.closest('#pictureScroll, #lightbox');
    if (!blank || target.closest('button, a, input')) return;
    event.preventDefault();
    showImageMenu(event.clientX, event.clientY, [], await clipboardKind());
  });
}
