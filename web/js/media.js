import { t } from './i18n.js';
import {
  bridge, ui, audio, screen, playIcon, pauseIcon, modeOrder, modeLabel,
  state, hooks, emptyQueue, activeMedia, currentTrack, videoPictureOpen,
  fileTitle, relativeDir, samePath, normPath, baseName, esc, mediaUrl, formatClock, formatDuration, pageView,
  positionPopup, scheduleSave, saveNow, applyVolume
} from './state.js';
import {
  loadCover, loadLyrics, renderLyricsMeta, renderLyrics, renderSubtitleReader,
  updateActiveLyric, updateTranslationToggle, resolveLyricsBackground, renderCover, dismissWordCard
} from './lyrics.js';

let listingToken = 0;
let videoToken = 0;
let bootToken = 0;
let subtitleToken = 0;
let mediaMenuPath = '';
let mediaMenuPlaylistIndex = -1;
let seeking = false;
let ignoreEnded = false;
let shownTime = '';
let consecutiveErrors = 0;
let lastCueHtml = '';
const collapsedMediaFolders = new Set();

const MEDIA_TREE_CHEVRON_SVG = '<svg class="media-tree-chevron" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M3 4.5 6 7.5 9 4.5"/></svg>';

function naturalCompare(a, b) {
  return String(a || '').localeCompare(String(b || ''), undefined, { numeric: true, sensitivity: 'base' });
}

function buildMediaTree(tracks) {
  if (!Array.isArray(tracks) || tracks.length === 0) return null;
  if (!tracks.some((tr) => tr && tr.relativeDir)) return null;

  const root = { name: '', relPath: '', folders: new Map(), tracks: [] };
  for (const track of tracks) {
    const dir = String(track.relativeDir || '').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
    let node = root;
    if (dir) {
      let acc = '';
      for (const seg of dir.split('/').filter(Boolean)) {
        acc = acc ? (acc + '/' + seg) : seg;
        if (!node.folders.has(seg)) {
          node.folders.set(seg, { name: seg, relPath: acc, folders: new Map(), tracks: [] });
        }
        node = node.folders.get(seg);
      }
    }
    node.tracks.push(track);
  }

  const orderedTracks = [];
  const collect = (node) => {
    const subFolders = [...node.folders.values()].sort((a, b) => naturalCompare(a.name, b.name));
    for (const sub of subFolders) {
      collect(sub);
    }
    for (const tr of node.tracks) {
      tr._treeIndex = orderedTracks.length;
      orderedTracks.push(tr);
    }
  };
  collect(root);

  const countTracks = (node) => {
    let total = node.tracks.length;
    for (const sub of node.folders.values()) total += countTracks(sub);
    node.totalCount = total;
    return total;
  };
  countTracks(root);

  return { root, orderedTracks };
}

function renderMediaTreeHtml(tree, kind, folderRootKey, playing, here) {
  const isVideo = kind === 'video';
  const renderNode = (node, depth) => {
    let html = '';
    const subFolders = [...node.folders.values()].sort((a, b) => naturalCompare(a.name, b.name));
    for (const sub of subFolders) {
      const key = `${kind}:${folderRootKey}|${sub.relPath}`;
      const collapsed = collapsedMediaFolders.has(key);
      html += `<button type="button" class="media-tree-folder${collapsed ? ' collapsed' : ''}" style="--depth:${depth}" data-media-folder="${esc(key)}">`;
      html += `${MEDIA_TREE_CHEVRON_SVG}`;
      html += `<span class="media-tree-folder-head"><span class="media-tree-folder-name">${esc(sub.name)}</span><span class="media-tree-folder-count">· ${sub.totalCount}</span></span>`;
      html += '</button>';
      html += `<div class="media-tree-children"${collapsed ? ' hidden' : ''}>`;
      html += renderNode(sub, depth + 1);
      html += '</div>';
    }
    for (const track of node.tracks) {
      const index = track._treeIndex;
      const current = here && playing && samePath(playing.path, track.path);
      if (isVideo) {
        html += `<button type="button" class="track video-track track-row tree-item${current ? ' current' : ''}" style="--depth:${depth}" data-video-track="${index}"><span class="idx">${index + 1}</span><span class="title"><span class="title-line"><span class="name">${esc(track.title || '')}</span></span></span><span class="time">${formatDuration(track.durationMs)}</span></button>`;
      } else {
        html += `<button type="button" class="track track-row tree-item${current ? ' current' : ''}" style="--depth:${depth}" data-track="${index}"><span class="idx">${index + 1}</span><span class="title">${esc(track.title || '')}</span><span class="artist">${esc(track.artist || '')}</span><span class="time">${formatDuration(track.durationMs)}</span></button>`;
      }
    }
    return html;
  };
  return renderNode(tree.root, 0);
}

export function resetSongsBrowse() {
  listingToken += 1;
  state.openFolder = null;
}

export function resetVideosBrowse() {
  videoToken += 1;
  state.videoOpenFolder = null;
}

function findList(kind, folderPath) {
  return state.mediaPlaylists.find((list) => list.kind === kind && samePath(list.folderPath, folderPath)) || null;
}

function indexOfList(kind, folderPath) {
  return state.mediaPlaylists.findIndex((list) => list.kind === kind && samePath(list.folderPath, folderPath));
}

function ensureList(kind, folderPath) {
  const existing = findList(kind, folderPath);
  if (existing) return existing;
  const created = { name: baseName(folderPath), folderPath, kind };
  state.mediaPlaylists.push(created);
  return created;
}

function playlistByPath(folderPath) {
  return findList('audio', folderPath);
}

export async function openPlaylist(folderPath) {
  const token = ++listingToken;
  state.openFolder = folderPath;
  hooks.ensureListTab?.('audio', folderPath);
  hooks.showView('songs');
  const known = playlistByPath(folderPath);
  ui.songsHeading.textContent = known?.name || baseName(folderPath);
  ui.songsPath.hidden = false;
  ui.songsPath.textContent = t('media.scanning');
  if (ui.pickSongsFolder) ui.pickSongsFolder.hidden = true;
  ui.refreshPlaylist.hidden = false;
  ui.dropZone.hidden = true;
  ui.playlistCards.hidden = true;
  ui.trackWrap.hidden = true;
  ui.songsStatus.hidden = true;
  ui.dropZone.classList.remove('hero');

  let result;
  try {
    result = JSON.parse(await bridge.scanPlaylist(folderPath));
  } catch {
    result = { ok: false, denied: true, folderPath, tracks: [] };
  }
  if (token !== listingToken || !samePath(state.openFolder, folderPath)) return;

  const previous = state.listingTracks;
  const rawTracks = result.tracks || [];
  const tree = buildMediaTree(rawTracks);
  state.listingTracks = tree ? tree.orderedTracks : rawTracks;
  state.listingFolder = result.folderPath || folderPath;
  state.listingMissing = !!result.missing;
  state.listingDenied = !!result.denied && !result.missing;
  if (state.queue.kind === 'audio' && samePath(state.queue.folderPath, folderPath)) {
    const playing = currentTrack()?.path;
    state.queue.tracks = state.listingTracks;
    state.queue.folderPath = state.listingFolder;
    state.queue.index = state.listingTracks.findIndex((track) => samePath(track.path, playing));
    if (state.playMode === 'shuffle' && state.queue.index >= 0) rebuildShuffle(state.queue.index);
    if (previous && previous !== state.listingTracks) previous.metaToken = null;
    renderTransport();
  }
  renderSongs();
  if (!state.listingMissing && !state.listingDenied) fillMeta(state.listingTracks);
}

export function renderSongs() {
  const open = !!state.openFolder;
  const playlist = open ? playlistByPath(state.openFolder) : null;
  ui.songsHeading.textContent = open ? (playlist?.name || baseName(state.openFolder)) : t('nav.songs');
  ui.songsPath.hidden = !open;
  ui.songsPath.textContent = open ? (state.listingFolder || state.openFolder || '') : '';
  if (ui.pickSongsFolder) ui.pickSongsFolder.hidden = open;
  ui.refreshPlaylist.hidden = !open;

  const hasLists = state.mediaPlaylists.some((list) => list.kind === 'audio');
  ui.dropZone.hidden = open;
  ui.dropZone.classList.toggle('hero', !open && !hasLists);
  ui.playlistCards.hidden = open || !hasLists;
  if (!open && hasLists) {
    const cards = [];
    state.mediaPlaylists.forEach((list, index) => {
      if (list.kind !== 'audio') return;
      cards.push('<button type="button" class="card" data-card="' + index + '"><strong>' + esc(list.name) + '</strong><span>' + esc(list.folderPath) + '</span></button>');
    });
    ui.playlistCards.innerHTML = cards.join('');
  } else if (!open) {
    ui.playlistCards.innerHTML = '';
  }

  const showTracks = open && !state.listingMissing && !state.listingDenied;
  ui.trackWrap.hidden = !showTracks;
  if (open && state.listingMissing) {
    ui.songsStatus.hidden = false;
    ui.songsStatus.textContent = t('pictures.missingDir');
  } else if (open && state.listingDenied) {
    ui.songsStatus.hidden = false;
    ui.songsStatus.textContent = t('pictures.deniedDir');
  } else if (open && state.listingTracks.length === 0) {
    ui.songsStatus.hidden = false;
    ui.songsStatus.textContent = t('media.noSongs');
  } else {
    ui.songsStatus.hidden = true;
    ui.songsStatus.textContent = '';
  }
  if (showTracks) renderTrackRows();
}

function renderTrackRows() {
  const playing = currentTrack();
  const here = state.queue.kind === 'audio' && samePath(state.queue.folderPath, state.openFolder);
  const tree = buildMediaTree(state.listingTracks);
  if (tree) {
    ui.trackRows.innerHTML = renderMediaTreeHtml(tree, 'audio', state.listingFolder || state.openFolder || '', playing, here);
    return;
  }
  ui.trackRows.innerHTML = state.listingTracks.map((track, index) => {
    const current = here && playing && samePath(playing.path, track.path);
    return '<button type="button" class="track track-row' + (current ? ' current' : '') + '" data-track="' + index + '"><span class="idx">' + (index + 1) + '</span><span class="title">' + esc(track.title || '') + '</span><span class="artist">' + esc(track.artist || '') + '</span><span class="time">' + formatDuration(track.durationMs) + '</span></button>';
  }).join('');
}

function renderPlaying() {
  const playing = currentTrack();
  const songHere = state.queue.kind === 'audio' && samePath(state.queue.folderPath, state.openFolder);
  ui.trackRows.querySelectorAll('[data-track]').forEach((row) => {
    const track = state.listingTracks[Number(row.dataset.track)];
    row.classList.toggle('current', !!(songHere && playing && track && samePath(track.path, playing.path)));
  });
  const videoHere = state.queue.kind === 'video' && samePath(state.queue.folderPath, state.videoOpenFolder);
  ui.videoRows.querySelectorAll('[data-video-track]').forEach((row) => {
    const track = state.videoTracks[Number(row.dataset.videoTrack)];
    row.classList.toggle('current', !!(videoHere && playing && track && samePath(track.path, playing.path)));
  });
}

async function fillMeta(tracks) {
  const token = Symbol();
  tracks.metaToken = token;
  let cursor = 0;
  async function worker() {
    while (cursor < tracks.length) {
      if (tracks.metaToken !== token) return;
      const index = cursor++;
      const track = tracks[index];
      let meta;
      try {
        meta = JSON.parse(await bridge.readTrackMeta(track.path));
      } catch {
        continue;
      }
      if (tracks.metaToken !== token || !meta || meta.error) continue;
      if (meta.title) track.title = meta.title;
      track.artist = meta.artist || '';
      track.album = meta.album || '';
      track.durationMs = typeof meta.durationMs === 'number' && meta.durationMs > 0 ? meta.durationMs : null;
      if (state.listingTracks === tracks) {
        const row = ui.trackRows.querySelector('[data-track="' + index + '"]');
        if (row) {
          row.querySelector('.title').textContent = track.title || '';
          row.querySelector('.artist').textContent = track.artist || '';
          row.querySelector('.time').textContent = formatDuration(track.durationMs);
        }
      }
      if (samePath(currentTrack()?.path, track.path)) {
        shownTime = '';
        updateTimeLabel(true);
        if (state.view === 'lyrics') renderLyricsMeta();
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
}

function removeMediaPlaylist(index) {
  const list = state.mediaPlaylists[index];
  if (!list) return;
  if (list.kind === 'video') {
    removeVideoEntry(list, index);
    return;
  }
  if (list.kind === 'image') {
    state.mediaPlaylists.splice(index, 1);
    if (state.imageListStates) delete state.imageListStates[normPath(list.folderPath)];
    hooks.pruneListTab?.('image', list.folderPath);
    if (samePath(state.imageListPath, list.folderPath)) {
      state.imageListPath = '';
      hooks.exitImageList?.();
    }
    hooks.renderSidebar();
    saveNow();
    return;
  }
  if (state.queue.kind === 'audio' && samePath(state.queue.folderPath, list.folderPath)) rememberAudio();
  state.mediaPlaylists.splice(index, 1);
  hooks.pruneListTab?.('audio', list.folderPath);
  if (samePath(state.openFolder, list.folderPath)) {
    listingToken += 1;
    state.openFolder = null;
    state.listingTracks = [];
    state.listingMissing = false;
    state.listingDenied = false;
    if (state.view === 'songs') renderSongs();
  }
  if (state.queue.kind === 'audio' && samePath(state.queue.folderPath, list.folderPath)) stopPlayback();
  hooks.renderSidebar();
  saveNow();
}

function videoPlaylistByPath(folderPath) {
  return findList('video', folderPath);
}

export async function openVideoPlaylist(folderPath) {
  const token = ++videoToken;
  state.videoOpenFolder = folderPath;
  hooks.ensureListTab?.('video', folderPath);
  hooks.showView('videos');
  const known = videoPlaylistByPath(folderPath);
  ui.videosHeading.textContent = known?.name || baseName(folderPath);
  ui.videosPath.hidden = false;
  ui.videosPath.textContent = t('media.scanning');
  if (ui.pickVideosFolder) ui.pickVideosFolder.hidden = true;
  ui.refreshVideoPlaylist.hidden = false;
  ui.videoDropZone.hidden = true;
  ui.videoCards.hidden = true;
  ui.videoWrap.hidden = true;
  ui.videosStatus.hidden = true;
  ui.videoDropZone.classList.remove('hero');

  let result;
  try {
    result = JSON.parse(await bridge.scanVideoPlaylist(folderPath));
  } catch {
    result = { ok: false, denied: true, folderPath, tracks: [] };
  }
  if (token !== videoToken || !samePath(state.videoOpenFolder, folderPath)) return;

  const previous = state.videoTracks;
  const rawVideoTracks = result.tracks || [];
  const videoTree = buildMediaTree(rawVideoTracks);
  state.videoTracks = videoTree ? videoTree.orderedTracks : rawVideoTracks;
  state.videoListingFolder = result.folderPath || folderPath;
  state.videoMissing = !!result.missing;
  state.videoDenied = !!result.denied && !result.missing;
  if (state.queue.kind === 'video' && samePath(state.queue.folderPath, folderPath)) {
    const playing = currentTrack()?.path;
    state.queue.tracks = state.videoTracks;
    state.queue.folderPath = state.videoListingFolder;
    state.queue.index = state.videoTracks.findIndex((track) => samePath(track.path, playing));
    if (state.playMode === 'shuffle' && state.queue.index >= 0) rebuildShuffle(state.queue.index);
    if (previous && previous !== state.videoTracks) previous.metaToken = null;
    renderTransport();
  }
  renderVideos();
  if (!state.videoMissing && !state.videoDenied) fillVideoMeta(state.videoTracks);
}

export function renderVideos() {
  const open = !!state.videoOpenFolder;
  const playlist = open ? videoPlaylistByPath(state.videoOpenFolder) : null;
  ui.videosHeading.textContent = open ? (playlist?.name || baseName(state.videoOpenFolder)) : t('nav.videos');
  ui.videosPath.hidden = !open;
  ui.videosPath.textContent = open ? (state.videoListingFolder || state.videoOpenFolder || '') : '';
  if (ui.pickVideosFolder) ui.pickVideosFolder.hidden = open;
  ui.refreshVideoPlaylist.hidden = !open;

  const hasLists = state.mediaPlaylists.some((list) => list.kind === 'video');
  ui.videoDropZone.hidden = open;
  ui.videoDropZone.classList.toggle('hero', !open && !hasLists);
  ui.videoCards.hidden = open || !hasLists;
  if (!open && hasLists) {
    const cards = [];
    state.mediaPlaylists.forEach((list, index) => {
      if (list.kind !== 'video') return;
      cards.push('<button type="button" class="card" data-video-card="' + index + '"><strong>' + esc(list.name) + '</strong><span>' + esc(list.folderPath) + '</span></button>');
    });
    ui.videoCards.innerHTML = cards.join('');
  } else if (!open) {
    ui.videoCards.innerHTML = '';
  }

  const showTracks = open && !state.videoMissing && !state.videoDenied;
  ui.videoWrap.hidden = !showTracks;
  if (open && state.videoMissing) {
    ui.videosStatus.hidden = false;
    ui.videosStatus.textContent = t('pictures.missingDir');
  } else if (open && state.videoDenied) {
    ui.videosStatus.hidden = false;
    ui.videosStatus.textContent = t('pictures.deniedDir');
  } else if (open && state.videoTracks.length === 0) {
    ui.videosStatus.hidden = false;
    ui.videosStatus.textContent = t('media.noVideos');
  } else {
    ui.videosStatus.hidden = true;
    ui.videosStatus.textContent = '';
  }
  if (showTracks) renderVideoRows();
}

function renderVideoRows() {
  const playing = currentTrack();
  const here = state.queue.kind === 'video' && samePath(state.queue.folderPath, state.videoOpenFolder);
  const tree = buildMediaTree(state.videoTracks);
  if (tree) {
    ui.videoRows.innerHTML = renderMediaTreeHtml(tree, 'video', state.videoListingFolder || state.videoOpenFolder || '', playing, here);
    return;
  }
  ui.videoRows.innerHTML = state.videoTracks.map((track, index) => {
    const current = here && playing && samePath(playing.path, track.path);
    const dir = track.relativeDir ? '<span class="dir">' + esc(track.relativeDir) + '</span>' : '';
    return '<button type="button" class="track video-track track-row' + (current ? ' current' : '') + '" data-video-track="' + index + '"><span class="idx">' + (index + 1) + '</span><span class="title"><span class="title-line"><span class="name">' + esc(track.title || '') + '</span>' + dir + '</span></span><span class="time">' + formatDuration(track.durationMs) + '</span></button>';
  }).join('');
}

async function fillVideoMeta(tracks) {
  const token = Symbol();
  tracks.metaToken = token;
  let cursor = 0;
  async function worker() {
    while (cursor < tracks.length) {
      if (tracks.metaToken !== token) return;
      const index = cursor++;
      const track = tracks[index];
      let meta;
      try {
        meta = JSON.parse(await bridge.readVideoMeta(track.path));
      } catch {
        continue;
      }
      if (tracks.metaToken !== token || !meta || meta.error) continue;
      track.durationMs = typeof meta.durationMs === 'number' && meta.durationMs > 0 ? meta.durationMs : null;
      if (state.videoTracks === tracks) {
        const row = ui.videoRows.querySelector('[data-video-track="' + index + '"]');
        const time = row && row.querySelector('.time');
        if (time) time.textContent = formatDuration(track.durationMs);
      }
      if (state.queue.kind === 'video' && samePath(currentTrack()?.path, track.path)) {
        shownTime = '';
        updateTimeLabel(true);
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
}

function removeVideoEntry(list, index) {
  if (state.queue.kind === 'video' && samePath(state.queue.folderPath, list.folderPath)) rememberVideo();
  state.mediaPlaylists.splice(index, 1);
  hooks.pruneListTab?.('video', list.folderPath);
  if (samePath(state.videoOpenFolder, list.folderPath)) {
    videoToken += 1;
    state.videoOpenFolder = null;
    state.videoTracks = [];
    state.videoMissing = false;
    state.videoDenied = false;
    if (state.view === 'videos') renderVideos();
  }
  if (state.queue.kind === 'video' && samePath(state.queue.folderPath, list.folderPath)) stopPlayback();
  hooks.renderSidebar();
  saveNow();
}

export async function importVideoFolders(paths) {
  await importKindFolders(paths, 'video');
}

export async function importFolders(paths) {
  await importKindFolders(paths, 'audio');
}

export async function importImageFolders(paths) {
  await importKindFolders(paths, 'image');
}

export async function importAutoFolders(paths) {
  const pv = pageView();
  const bias = pv === 'videos' ? 'video' : (pv === 'pictures' ? 'image' : 'audio');
  let target = null;
  for (const folderPath of paths) {
    let audio = 0;
    let video = 0;
    let image = 0;
    try {
      const counts = JSON.parse(await bridge.detectFolderKind(folderPath));
      audio = counts.audio || 0;
      video = counts.video || 0;
      image = counts.image || 0;
    } catch {
      audio = 0;
      video = 0;
      image = 0;
    }
    let kind = bias;
    if (audio > 0 || video > 0) {
      kind = video > audio ? 'video' : (audio > video ? 'audio' : (bias === 'video' ? 'video' : 'audio'));
    } else if (image > 0) {
      kind = 'image';
    }
    target = ensureList(kind, folderPath);
  }
  if (!target) return;
  hooks.renderSidebar();
  await saveNow();
  if (target.kind === 'video') await openVideoPlaylist(target.folderPath);
  else if (target.kind === 'image') await hooks.openImageList?.(target.folderPath);
  else await openPlaylist(target.folderPath);
}

async function pickAndImport(kind) {
  let paths = [];
  try {
    paths = JSON.parse(await bridge.pickFolders() || '[]');
  } catch {
    paths = [];
  }
  if (!Array.isArray(paths) || paths.length === 0) return;
  await importKindFolders(paths, kind);
}

async function importKindFolders(paths, kind) {
  let target = null;
  for (const folderPath of paths) target = ensureList(kind, folderPath);
  if (!target) return;
  hooks.renderSidebar();
  await saveNow();
  if (kind === 'video') await openVideoPlaylist(target.folderPath);
  else if (kind === 'image') await hooks.openImageList?.(target.folderPath);
  else await openPlaylist(target.folderPath);
}

function moveMediaPlaylist(from, to) {
  const lists = state.mediaPlaylists;
  if (from < 0 || from >= lists.length || to < 0) return;
  if (to > from) to -= 1;
  if (to < 0) to = 0;
  if (to > lists.length - 1) to = lists.length - 1;
  if (from === to) return;
  const [item] = lists.splice(from, 1);
  lists.splice(to, 0, item);
  hooks.renderSidebar();
  saveNow();
}

function rebuildShuffle(keepIndex) {
  const rest = [];
  for (let index = 0; index < state.queue.tracks.length; index += 1) {
    if (index !== keepIndex) rest.push(index);
  }
  for (let index = rest.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [rest[index], rest[swap]] = [rest[swap], rest[index]];
  }
  state.queue.shuffle = keepIndex >= 0 && keepIndex < state.queue.tracks.length ? [keepIndex, ...rest] : rest;
  state.queue.shufflePos = 0;
}

function playFromList(index) {
  const track = state.listingTracks[index];
  if (!track || !state.openFolder) return;
  if (state.queue.kind !== 'audio' || state.queue.tracks !== state.listingTracks) {
    state.queue.tracks = state.listingTracks;
    state.queue.folderPath = state.listingFolder || state.openFolder;
    state.queue.kind = 'audio';
    state.queue.shuffle = [];
    state.queue.shufflePos = 0;
  }
  consecutiveErrors = 0;
  playAt(index, true);
}

function playVideoFromList(index) {
  const track = state.videoTracks[index];
  if (!track || !state.videoOpenFolder) return;
  if (state.queue.kind !== 'video' || state.queue.tracks !== state.videoTracks) {
    state.queue.tracks = state.videoTracks;
    state.queue.folderPath = state.videoListingFolder || state.videoOpenFolder;
    state.queue.kind = 'video';
    state.queue.shuffle = [];
    state.queue.shufflePos = 0;
  }
  consecutiveErrors = 0;
  playAt(index, true);
}

function removeMissingTrackAndAdvance(kind) {
  const failed = currentTrack();
  if (!failed || state.queue.kind !== kind) {
    stopPlayback();
    return;
  }
  const failedPath = failed.path;
  const failedIndex = state.queue.index;

  // Remove from queue.tracks
  if (failedIndex >= 0 && failedIndex < state.queue.tracks.length && samePath(state.queue.tracks[failedIndex]?.path, failedPath)) {
    state.queue.tracks.splice(failedIndex, 1);
  }
  // If listing array is a separate array reference, remove from it too
  if (kind === 'audio' && state.listingTracks !== state.queue.tracks && samePath(state.listingFolder, state.queue.folderPath)) {
    const idx = state.listingTracks.findIndex((t) => samePath(t.path, failedPath));
    if (idx >= 0) state.listingTracks.splice(idx, 1);
  }
  if (kind === 'video' && state.videoTracks !== state.queue.tracks && samePath(state.videoListingFolder, state.queue.folderPath)) {
    const idx = state.videoTracks.findIndex((t) => samePath(t.path, failedPath));
    if (idx >= 0) state.videoTracks.splice(idx, 1);
  }

  if (kind === 'audio' && state.view === 'songs' && samePath(state.openFolder, state.queue.folderPath)) {
    renderSongs();
  } else if (kind === 'video' && state.view === 'videos' && samePath(state.videoOpenFolder, state.queue.folderPath)) {
    renderVideos();
  }

  consecutiveErrors += 1;
  if (state.queue.tracks.length === 0 || consecutiveErrors > state.queue.tracks.length + 1) {
    if (kind === 'audio') state.audioResume = null;
    else state.videoResume = null;
    stopPlayback();
    saveNow();
    return;
  }

  let nextIndex = failedIndex < state.queue.tracks.length ? failedIndex : 0;
  if (state.playMode === 'shuffle') {
    rebuildShuffle(-1);
    nextIndex = state.queue.shuffle[0] ?? 0;
    state.queue.shufflePos = 0;
  }
  playAt(nextIndex, false);
}

function playAt(index, fromUser) {
  const track = state.queue.tracks[index];
  if (!track) return;
  bootToken += 1;
  const nextKind = state.queue.kind === 'video' ? 'video' : 'audio';
  state.queue.kind = nextKind;
  const restartingSame = state.liveKind === nextKind && samePath(state.livePath, track.path);
  if (state.liveKind === 'video' && !restartingSame) rememberVideo();
  if (state.liveKind === 'audio' && !restartingSame) rememberAudio();
  state.queue.index = index;
  if (state.playMode === 'shuffle') {
    if (fromUser || state.queue.shuffle.indexOf(index) < 0) rebuildShuffle(index);
    else state.queue.shufflePos = state.queue.shuffle.indexOf(index);
  }
  state.liveKind = nextKind;
  state.livePath = track.path;
  state.lastMediaKind = nextKind;
  if (nextKind === 'video') {
    const sameFile = state.videoResume && samePath(state.videoResume.path, track.path);
    const positionMs = restartingSame ? 0 : (sameFile ? state.videoResume.positionMs : 0);
    const subtitleKey = restartingSame ? state.subtitleChoice : (sameFile ? state.videoResume.subtitleKey : null);
    const secondaryKey = restartingSame ? state.secondarySubtitleChoice : (sameFile ? state.videoResume.secondarySubtitleKey : null);
    state.videoFolder = state.queue.folderPath || '';
    state.videoResume = {
      path: track.path,
      folderPath: state.videoFolder,
      positionMs: positionMs || 0,
      subtitleKey,
      secondarySubtitleKey: secondaryKey
    };
    state.coverPath = '';
    state.lyricsParsed = null;
    state.activeLyric = -1;
    silenceAudio();
    armVideo(track, positionMs || 0, subtitleKey, secondaryKey, true);
  } else {
    silenceVideo();
    state.subtitleReading = false;
    state.audioFolder = state.queue.folderPath || '';
    state.audioResume = {
      path: track.path,
      folderPath: state.audioFolder,
      positionMs: 0
    };
    state.coverPath = '';
    state.lyricsParsed = { mode: 'loading' };
    state.activeLyric = -1;
    state.subtitleTracks = [];
    state.subtitleChoice = null;
    state.secondarySubtitleChoice = null;
    state.activeCues = [];
    state.secondaryCues = [];
    armAudio(track, 0, true);
    loadCover(track);
    loadLyrics(track);
  }
  renderTransport();
  renderPlaying();
  if (state.view === 'lyrics') renderStage();
  else placeScreen();
  scheduleSave();
}

function silenceAudio() {
  ignoreEnded = true;
  state.audioArmed = false;
  state.pendingAudioSeekMs = null;
  state.pendingAudioPlay = false;
  audio.pause();
  audio.removeAttribute('src');
  try { audio.load(); } catch { /* already cleared */ }
  ignoreEnded = false;
}

function silenceVideo() {
  ignoreEnded = true;
  state.videoArmed = false;
  state.pendingSeekMs = null;
  state.pendingPlay = false;
  screen.pause();
  screen.removeAttribute('src');
  try { screen.load(); } catch { /* already cleared */ }
  ignoreEnded = false;
  clearCueLine();
}

function armAudio(track, positionMs, autoplay) {
  ignoreEnded = false;
  state.audioArmed = false;
  state.pendingAudioSeekMs = Math.max(0, positionMs || 0);
  state.pendingAudioPlay = !!autoplay;
  applyVolume();
  const url = mediaUrl(track.path);
  if (audio.getAttribute('src') === url && audio.readyState >= 1) {
    seekPendingAudio();
  } else {
    audio.src = url;
  }
}

function seekPendingAudio() {
  if (state.queue.kind !== 'audio' || state.pendingAudioSeekMs == null) return;
  consecutiveErrors = 0;
  const seconds = state.pendingAudioSeekMs / 1000;
  state.pendingAudioSeekMs = null;
  if (Number.isFinite(audio.duration) && audio.duration > 0) {
    audio.currentTime = Math.min(seconds, Math.max(0, audio.duration - 0.05));
  } else if (seconds > 0) {
    try { audio.currentTime = seconds; } catch { /* metadata not ready */ }
  }
  state.audioArmed = true;
  const play = state.pendingAudioPlay;
  state.pendingAudioPlay = false;
  if (play) audio.play().catch(() => {});
  else audio.pause();
  if (state.audioResume && samePath(state.audioResume.path, state.livePath)) {
    state.audioResume.positionMs = Math.round((audio.currentTime || 0) * 1000);
  }
  renderTransport();
  if (state.view === 'lyrics') updateActiveLyric('init');
}

function armVideo(track, positionMs, subtitleKey, secondaryKey, autoplay) {
  ignoreEnded = false;
  state.videoArmed = false;
  state.pendingSeekMs = Math.max(0, positionMs || 0);
  state.pendingPlay = !!autoplay;
  state.pendingSubtitleKey = subtitleKey;
  state.pendingSecondarySubtitleKey = secondaryKey;
  applyVolume();
  const url = mediaUrl(track.path);
  if (screen.getAttribute('src') === url && screen.readyState >= 1) {
    seekPendingVideo();
  } else {
    screen.src = url;
  }
  loadSubtitles(track);
  placeScreen();
}

function seekPendingVideo() {
  if (state.queue.kind !== 'video' || state.pendingSeekMs == null) return;
  consecutiveErrors = 0;
  const seconds = state.pendingSeekMs / 1000;
  state.pendingSeekMs = null;
  if (Number.isFinite(screen.duration) && screen.duration > 0) {
    screen.currentTime = Math.min(seconds, Math.max(0, screen.duration - 0.05));
  } else {
    try { screen.currentTime = seconds; } catch { /* metadata not ready */ }
  }
  state.videoArmed = true;
  const play = state.pendingPlay;
  state.pendingPlay = false;
  if (play) screen.play().catch(() => {});
  else screen.pause();
  if (state.videoResume && samePath(state.videoResume.path, state.livePath)) {
    state.videoResume.positionMs = Math.round((screen.currentTime || 0) * 1000);
  }
  noteVideoDuration();
  positionCueLine();
  renderTransport();
}

export function go(delta) {
  const count = state.queue.tracks.length;
  if (count === 0 || state.queue.index < 0) return;
  consecutiveErrors = 0;
  if (state.playMode === 'shuffle') {
    if (state.queue.shuffle.length !== count) rebuildShuffle(state.queue.index);
    if (delta > 0) {
      if (state.queue.shufflePos >= state.queue.shuffle.length - 1) {
        rebuildShuffle(state.queue.index);
        if (state.queue.shuffle.length <= 1) {
          playAt(state.queue.index, false);
          return;
        }
        state.queue.shufflePos = 1;
        playAt(state.queue.shuffle[1], false);
        return;
      }
      state.queue.shufflePos += 1;
      playAt(state.queue.shuffle[state.queue.shufflePos], false);
      return;
    }
    state.queue.shufflePos = state.queue.shufflePos <= 0 ? state.queue.shuffle.length - 1 : state.queue.shufflePos - 1;
    playAt(state.queue.shuffle[state.queue.shufflePos], false);
    return;
  }
  playAt((state.queue.index + delta + count) % count, false);
}

function onEnded() {
  if (ignoreEnded || !currentTrack()) return;
  const media = activeMedia();
  if (state.playMode === 'single') {
    media.currentTime = 0;
    media.play().catch(() => {});
    return;
  }
  go(1);
}

function stopPlayback() {
  ignoreEnded = true;
  audio.pause();
  audio.removeAttribute('src');
  try { audio.load(); } catch { /* already cleared */ }
  screen.pause();
  screen.removeAttribute('src');
  try { screen.load(); } catch { /* already cleared */ }
  state.queue = emptyQueue();
  state.liveKind = '';
  state.livePath = '';
  state.audioArmed = false;
  state.videoArmed = false;
  state.subtitleTracks = [];
  state.subtitleChoice = null;
  state.secondarySubtitleChoice = null;
  state.activeCues = [];
  state.secondaryCues = [];
  state.subtitleReading = false;
  state.coverPath = '';
  state.lyricsParsed = null;
  state.activeLyric = -1;
  state.lyricsBgReady = false;
  clearCueLine();
  hideSubMenu();
  hideNowMenu();
  renderTransport();
  renderPlaying();
  resolveLyricsBackground();
  placeScreen();
  if (state.view === 'lyrics') renderStage();
  ignoreEnded = false;
}

export function togglePlay() {
  if (!currentTrack()) return;
  const media = activeMedia();
  if (media.paused) media.play().catch(() => {});
  else {
    media.pause();
    if (state.queue.kind === 'video') rememberVideo();
    else rememberAudio();
  }
}

export function rememberAudio() {
  if (state.liveKind !== 'audio' || !state.livePath || !state.audioArmed) return;
  state.audioResume = {
    path: state.livePath,
    folderPath: state.audioFolder || '',
    positionMs: Math.max(0, Math.round((audio.currentTime || 0) * 1000))
  };
  state.lastMediaKind = 'audio';
  scheduleSave();
}

export function rememberVideo() {
  if (state.liveKind !== 'video' || !state.livePath || !state.videoArmed) return;
  state.videoResume = {
    path: state.livePath,
    folderPath: state.videoFolder || '',
    positionMs: Math.max(0, Math.round((screen.currentTime || 0) * 1000)),
    subtitleKey: state.subtitleChoice,
    secondarySubtitleKey: state.secondarySubtitleChoice
  };
  state.lastMediaKind = 'video';
  scheduleSave();
}

function noteVideoDuration() {
  if (state.queue.kind !== 'video' || !Number.isFinite(screen.duration) || screen.duration <= 0) return;
  const track = currentTrack();
  if (!track) return;
  track.durationMs = screen.duration * 1000;
  if (state.videoTracks) {
    const row = [...ui.videoRows.querySelectorAll('[data-video-track]')].find((node) => {
      const item = state.videoTracks[Number(node.dataset.videoTrack)];
      return item && samePath(item.path, track.path);
    });
    const time = row && row.querySelector('.time');
    if (time) time.textContent = formatDuration(track.durationMs);
  }
}

export function placeScreen() {
  const open = state.view === 'lyrics' && state.queue.kind === 'video' && !!currentTrack();
  const reading = open && state.subtitleReading;
  ui.videoStage.hidden = !open;
  ui.viewLyrics.classList.toggle('showing-video', open);
  ui.viewLyrics.classList.toggle('subtitle-reading', reading);
  if (open) {
    if (screen.parentElement !== ui.videoFrame) ui.videoFrame.appendChild(screen);
    screen.classList.remove('parked');
  } else {
    if (screen.parentElement !== ui.videoPark) ui.videoPark.appendChild(screen);
    screen.classList.add('parked');
  }
}

export function renderStage() {
  const video = state.queue.kind === 'video' && !!currentTrack();
  placeScreen();
  if (video) {
    if (state.subtitleReading) {
      clearCueLine();
      renderSubtitleReader();
    } else {
      dismissWordCard();
      ui.lyricsEmpty.hidden = true;
      ui.lyricsScroll.hidden = true;
      ui.stageCollapseBtn.hidden = true;
      updateTranslationToggle();
      updateCue();
    }
    renderTransport();
    return;
  }
  clearCueLine();
  renderLyrics();
  renderTransport();
}

export function exitSubtitleReading() {
  if (!state.subtitleReading) return;
  state.subtitleReading = false;
  if (state.view === 'lyrics' && state.queue.kind === 'video') renderStage();
  else renderTransport();
}

function toggleSubtitleReading() {
  if (state.queue.kind !== 'video' || !currentTrack() || state.subtitleTracks.length === 0) return;
  if (state.view !== 'lyrics') {
    state.subtitleReading = true;
    hooks.showView('lyrics');
    return;
  }
  state.subtitleReading = !state.subtitleReading;
  renderStage();
}

function defaultSubtitleKey(tracks) {
  const embedded = tracks.filter((item) => item.source === 'embedded');
  const chinese = embedded.find((item) => item.chinese);
  if (chinese) return chinese.key;
  if (embedded.length) return embedded[0].key;
  const srt = tracks.find((item) => item.source === 'srt');
  if (srt) return srt.key;
  const ass = tracks.find((item) => item.source === 'ass');
  return ass ? ass.key : '';
}

function applySubtitleChoices(preferredPrimary, preferredSecondary) {
  const tracks = state.subtitleTracks;
  let primaryKey = '';
  if (tracks.length === 0) primaryKey = '';
  else if (preferredPrimary === '') primaryKey = '';
  else if (typeof preferredPrimary === 'string' && tracks.some((item) => item.key === preferredPrimary)) primaryKey = preferredPrimary;
  else primaryKey = defaultSubtitleKey(tracks);

  let secondaryKey = '';
  if (tracks.length > 1 && typeof preferredSecondary === 'string' && preferredSecondary !== '' && preferredSecondary !== primaryKey && tracks.some((item) => item.key === preferredSecondary)) {
    secondaryKey = preferredSecondary;
  }

  state.subtitleChoice = tracks.length ? primaryKey : null;
  state.secondarySubtitleChoice = tracks.length > 1 ? secondaryKey : '';

  const primary = tracks.find((item) => item.key === primaryKey);
  const secondary = tracks.find((item) => item.key === secondaryKey);
  state.activeCues = primary ? (primary.cues || []) : [];
  state.secondaryCues = secondary ? (secondary.cues || []) : [];

  if (state.videoResume && state.liveKind === 'video' && samePath(state.videoResume.path, state.livePath)) {
    state.videoResume.subtitleKey = state.subtitleChoice;
    state.videoResume.secondarySubtitleKey = state.secondarySubtitleChoice;
  }
  if (tracks.length === 0 && state.subtitleReading) state.subtitleReading = false;
  if (state.view === 'lyrics' && state.queue.kind === 'video') {
    if (state.subtitleReading) renderSubtitleReader();
    else updateCue();
  }
  renderTransport();
}

async function loadSubtitles(track) {
  const token = ++subtitleToken;
  const preferredPrimary = state.pendingSubtitleKey;
  const preferredSecondary = state.pendingSecondarySubtitleKey;
  let subtitleData = { tracks: [] };
  try {
    subtitleData = JSON.parse(await bridge.readSubtitles(track.path)) || subtitleData;
  } catch {
    subtitleData = { tracks: [] };
  }
  if (token !== subtitleToken || !samePath(state.livePath, track.path) || state.liveKind !== 'video') return;
  state.subtitleTracks = Array.isArray(subtitleData.tracks) ? subtitleData.tracks : [];
  applySubtitleChoices(preferredPrimary, preferredSecondary);
  if (state.videoArmed) rememberVideo();
}

function clearCueLine() {
  if (lastCueHtml !== '') {
    lastCueHtml = '';
    ui.cueLine.innerHTML = '';
  }
}

export function positionCueLine() {
  if (!videoPictureOpen() || !lastCueHtml) return;
  const stageW = ui.videoFrame.clientWidth;
  const stageH = ui.videoFrame.clientHeight;
  if (stageW <= 0 || stageH <= 0) return;

  const vw = screen.videoWidth;
  const vh = screen.videoHeight;
  let vidBottom = stageH;
  if (vw > 0 && vh > 0) {
    const scale = Math.min(stageW / vw, stageH / vh);
    const renderedH = vh * scale;
    vidBottom = (stageH + renderedH) / 2;
  }

  const cueH = ui.cueLine.offsetHeight || 0;
  const bottomMargin = 14;
  const gap = 4;
  let top = vidBottom + gap;
  if (top + cueH + bottomMargin > stageH) {
    top = Math.max(bottomMargin, stageH - cueH - bottomMargin);
  }
  ui.cueLine.style.top = Math.round(top) + 'px';
  ui.cueLine.style.bottom = 'auto';
}

export function updateCue() {
  if (!videoPictureOpen()) {
    clearCueLine();
    return;
  }
  const ms = (screen.currentTime || 0) * 1000;
  const primaryLines = [];
  for (const cue of state.activeCues) {
    if (cue.startMs <= ms && ms < cue.endMs && cue.text) primaryLines.push(cue.text);
  }
  const secondaryLines = [];
  for (const cue of state.secondaryCues) {
    if (cue.startMs <= ms && ms < cue.endMs && cue.text) secondaryLines.push(cue.text);
  }

  let html = '';
  if (primaryLines.length > 0) {
    html += '<div class="cue-primary">' + esc(primaryLines.join('\n')) + '</div>';
  }
  if (secondaryLines.length > 0) {
    html += '<div class="cue-secondary">' + esc(secondaryLines.join('\n')) + '</div>';
  }

  if (html !== lastCueHtml) {
    lastCueHtml = html;
    ui.cueLine.innerHTML = html;
    if (html) positionCueLine();
  }
}

export function hideSubMenu() {
  ui.subMenu.hidden = true;
  ui.subMenu.innerHTML = '';
}

function showSubMenu() {
  const tracks = state.subtitleTracks;
  if (tracks.length === 0) return;
  const primary = state.subtitleChoice ?? '';
  const secondary = state.secondarySubtitleChoice ?? '';

  const parts = ['<div class="sub-menu-label">' + esc(t('media.primarySub')) + '</div>'];
  tracks.forEach((item) => {
    parts.push('<button type="button" class="' + (item.key === primary ? 'on' : '') + '" data-sub-primary="' + esc(item.key) + '">' + esc(item.label || item.key) + '</button>');
  });
  parts.push('<button type="button" class="' + (primary === '' ? 'on' : '') + '" data-sub-primary="">' + esc(t('media.subOff')) + '</button>');

  if (tracks.length > 1) {
    parts.push('<div class="sub-menu-sep"></div><div class="sub-menu-label">' + esc(t('media.secondarySub')) + '</div>');
    tracks.forEach((item) => {
      parts.push('<button type="button" class="' + (item.key === secondary ? 'on' : '') + '" data-sub-secondary="' + esc(item.key) + '">' + esc(item.label || item.key) + '</button>');
    });
    parts.push('<button type="button" class="' + (secondary === '' ? 'on' : '') + '" data-sub-secondary="">' + esc(t('media.subNone')) + '</button>');
  }

  ui.subMenu.innerHTML = parts.join('');
  ui.subMenu.hidden = false;
  const rect = ui.subBtn.getBoundingClientRect();
  const menu = ui.subMenu.getBoundingClientRect();
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - menu.width - 8));
  const top = Math.max(8, rect.top - menu.height - 8);
  ui.subMenu.style.left = left + 'px';
  ui.subMenu.style.top = top + 'px';
}

export function hideNowMenu() {
  ui.nowMenu.hidden = true;
}

function showNowMenu(x, y) {
  hooks.hideAllMenus();
  positionPopup(ui.nowMenu, x, y);
}

async function restoreQueueFor(kind, saved) {
  const token = ++bootToken;
  let tracks = null;
  let folder = saved.folderPath || '';
  if (folder) {
    try {
      const scan = kind === 'video' ? bridge.scanVideoPlaylist(folder) : bridge.scanPlaylist(folder);
      const result = JSON.parse(await scan);
      if (result && result.ok) {
        tracks = result.tracks || [];
        folder = result.folderPath || folder;
      }
    } catch {
      tracks = null;
    }
  }
  let index = tracks ? tracks.findIndex((track) => samePath(track.path, saved.path)) : -1;
  if (token !== bootToken) return null;
  if (!tracks || index < 0) {
    let exists = false;
    try { exists = await bridge.fileExists(saved.path); } catch { exists = false; }
    if (token !== bootToken) return null;
    if (!exists) {
      if (tracks && tracks.length > 0) {
        index = 0;
      } else {
        return null;
      }
    } else {
      tracks = [{
        path: saved.path,
        title: fileTitle(saved.path),
        relativeDir: relativeDir(folder, saved.path),
        artist: '',
        album: '',
        durationMs: null
      }];
      index = 0;
    }
  }
  state.queue = {
    kind,
    folderPath: folder,
    tracks,
    index,
    shuffle: [],
    shufflePos: 0
  };
  if (state.playMode === 'shuffle') rebuildShuffle(index);
  state.liveKind = kind;
  state.livePath = tracks[index].path;
  return { track: tracks[index], folder };
}

export async function restoreLastMedia() {
  const preferAudio = state.lastMediaKind === 'audio' || (!state.lastMediaKind && !state.videoResume && !!state.audioResume);
  if (preferAudio && state.audioResume?.path) {
    const saved = state.audioResume;
    const restored = await restoreQueueFor('audio', saved);
    if (!restored) return;
    state.audioFolder = restored.folder;
    state.coverPath = '';
    state.lyricsParsed = { mode: 'loading' };
    state.activeLyric = -1;
    const pos = samePath(restored.track.path, saved.path) ? (saved.positionMs || 0) : 0;
    armAudio(restored.track, pos, false);
    loadCover(restored.track);
    loadLyrics(restored.track);
    try {
      const meta = JSON.parse(await bridge.readTrackMeta(restored.track.path));
      if (meta && !meta.error && samePath(currentTrack()?.path, restored.track.path)) {
        if (meta.title) restored.track.title = meta.title;
        restored.track.artist = meta.artist || '';
        restored.track.album = meta.album || '';
        restored.track.durationMs = typeof meta.durationMs === 'number' && meta.durationMs > 0 ? meta.durationMs : null;
        if (state.view === 'lyrics') renderLyricsMeta();
      }
    } catch { /* metadata optional */ }
    renderTransport();
    renderPlaying();
    return;
  }
  if (state.videoResume?.path) {
    const saved = state.videoResume;
    const restored = await restoreQueueFor('video', saved);
    if (!restored) return;
    state.videoFolder = restored.folder;
    const pos = samePath(restored.track.path, saved.path) ? (saved.positionMs || 0) : 0;
    armVideo(restored.track, pos, saved.subtitleKey, saved.secondarySubtitleKey, false);
    renderTransport();
    renderPlaying();
  }
}

function setProgress(ratio) {
  const clamped = Math.max(0, Math.min(1, ratio || 0));
  ui.progressPlayed.style.width = (clamped * 100) + '%';
  ui.progress.setAttribute('aria-valuenow', String(Math.round(clamped * 1000)));
}

export function updateTimeLabel(force) {
  const track = currentTrack();
  if (!track) {
    const idle = t('media.notPlaying');
    if (ui.nowTitle.textContent !== idle) ui.nowTitle.textContent = idle;
    ui.nowSub.textContent = '';
    shownTime = '';
    if (!seeking) setProgress(0);
    return;
  }
  const fallbackTitle = t('media.notPlaying');
  if (force || ui.nowTitle.textContent !== (track.title || fallbackTitle)) ui.nowTitle.textContent = track.title || fallbackTitle;
  const media = activeMedia();
  const duration = media.duration;
  const current = media.currentTime || 0;
  if (!seeking) setProgress(Number.isFinite(duration) && duration > 0 ? current / duration : 0);
  const clock = Number.isFinite(duration) && duration > 0
    ? formatClock(current) + ' / ' + formatClock(duration)
    : formatClock(current);
  const extra = state.queue.kind === 'video' ? (track.relativeDir || '') : (track.artist || '');
  const text = extra ? extra + '  ·  ' + clock : clock;
  if (force || text !== shownTime) {
    shownTime = text;
    ui.nowSub.textContent = text;
  }
}

export function renderTransport() {
  const track = currentTrack();
  const media = activeMedia();
  const video = state.queue.kind === 'video';
  const paused = !track || media.paused;
  const playLabel = paused ? t('media.play') : t('media.pause');
  const playHtml = paused ? playIcon : pauseIcon;
  const nextLabel = video ? t('media.nextVideo') : t('media.nextTrack');
  for (const btn of [ui.playBtn, ui.bottomLyricsPlayBtn]) {
    if (!btn) continue;
    btn.disabled = !track;
    btn.innerHTML = playHtml;
    btn.setAttribute('aria-label', playLabel);
  }
  ui.prevBtn.disabled = !track;
  ui.prevBtn.setAttribute('aria-label', video ? t('media.prevVideo') : t('media.prevTrack'));
  for (const btn of [ui.nextBtn, ui.bottomLyricsNextBtn]) {
    if (!btn) continue;
    btn.disabled = !track;
    btn.setAttribute('aria-label', nextLabel);
  }
  ui.modeBtn.textContent = modeLabel(state.playMode);
  const pressed = state.view === 'lyrics' ? 'true' : 'false';
  for (const btn of [ui.now, ui.bottomLyricsCoverBtn]) {
    if (!btn) continue;
    btn.classList.toggle('live', !!track);
    btn.classList.toggle('video', video && !!track);
    btn.setAttribute('aria-pressed', pressed);
  }
  if (ui.bottomLyricsCoverBtn) ui.bottomLyricsCoverBtn.disabled = !track;
  const hasSubs = video && !!track && state.subtitleTracks.length > 0;
  ui.subBtn.hidden = !hasSubs;
  ui.subBtn.classList.toggle('on', hasSubs && (!!state.subtitleChoice || !!state.secondarySubtitleChoice));
  ui.subReadBtn.hidden = !(hasSubs && state.view === 'lyrics' && state.queue.kind === 'video');
  ui.subReadBtn.classList.toggle('on', hasSubs && state.view === 'lyrics' && state.queue.kind === 'video' && state.subtitleReading);
  if (!hasSubs) hideSubMenu();
  updateTranslationToggle();
  renderCover();
  shownTime = '';
  updateTimeLabel(true);
}

export function seekAt(clientX) {
  const media = activeMedia();
  const duration = media.duration;
  if (!currentTrack() || !Number.isFinite(duration) || duration <= 0) return;
  const rect = ui.progress.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  media.currentTime = ratio * duration;
  setProgress(ratio);
  updateTimeLabel(true);
  updateActiveLyric('seek');
  updateCue();
  if (state.queue.kind === 'video') rememberVideo();
  else rememberAudio();
}

export function hideMediaMenu() {
  ui.mediaMenu.hidden = true;
  mediaMenuPath = '';
  mediaMenuPlaylistIndex = -1;
  if (ui.removeMediaPlaylistBtn) ui.removeMediaPlaylistBtn.hidden = true;
}

function showMediaMenu(x, y, path, playlistIndex = -1) {
  hooks.hideAllMenus();
  mediaMenuPath = path;
  mediaMenuPlaylistIndex = playlistIndex;
  if (ui.removeMediaPlaylistBtn) ui.removeMediaPlaylistBtn.hidden = playlistIndex < 0;
  positionPopup(ui.mediaMenu, x, y);
}

async function revealMedia(path) {
  try {
    await bridge.revealInExplorer(path);
  } catch {
    // The host reports a missing file by return value; a thrown call is ignored.
  }
}

export function bindMediaEvents() {
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => positionCueLine());
    ro.observe(ui.videoFrame);
  }
  window.addEventListener('resize', () => positionCueLine());

  ui.subReadBtn.addEventListener('click', () => toggleSubtitleReading());

  ui.subBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (ui.subMenu.hidden) showSubMenu();
    else hideSubMenu();
  });
  ui.subMenu.addEventListener('click', (event) => {
    const primaryBtn = event.target.closest('[data-sub-primary]');
    if (primaryBtn) {
      const nextPrimary = primaryBtn.dataset.subPrimary;
      const nextSecondary = nextPrimary && nextPrimary === state.secondarySubtitleChoice ? '' : state.secondarySubtitleChoice;
      applySubtitleChoices(nextPrimary, nextSecondary);
      if (state.videoArmed) rememberVideo();
      showSubMenu();
      return;
    }
    const secondaryBtn = event.target.closest('[data-sub-secondary]');
    if (secondaryBtn) {
      const nextSecondary = secondaryBtn.dataset.subSecondary;
      const nextPrimary = nextSecondary && nextSecondary === state.subtitleChoice ? '' : state.subtitleChoice;
      applySubtitleChoices(nextPrimary, nextSecondary);
      if (state.videoArmed) rememberVideo();
      showSubMenu();
    }
  });
  const toggleMute = () => {
    state.muted = !state.muted;
    applyVolume();
    saveNow();
  };
  ui.muteBtn.addEventListener('click', toggleMute);
  ui.bottomLyricsMuteBtn?.addEventListener('click', toggleMute);

  const cyclePlayMode = () => {
    const next = modeOrder[(modeOrder.indexOf(state.playMode) + 1) % modeOrder.length];
    state.playMode = next;
    if (next === 'shuffle' && state.queue.index >= 0) rebuildShuffle(state.queue.index);
    const label = modeLabel(next);
    ui.modeBtn.textContent = label;
    saveNow();
  };

  ui.bottomLyricsPlayBtn?.addEventListener('click', togglePlay);
  ui.bottomLyricsNextBtn?.addEventListener('click', () => go(1));
  ui.bottomLyrics?.addEventListener('dblclick', (event) => {
    if (!currentTrack()) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.closest('button, input, .bottom-lyrics-controls, .bottom-lyrics-volume')) return;
    hooks.toggleStage();
  });
  ui.bottomControls?.addEventListener('dblclick', (event) => {
    if (!currentTrack()) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.closest('button, input, .now, .transport, .volume, .mode-btn')) return;
    hooks.toggleStage();
  });

  ui.bottomLyricsCoverBtn?.addEventListener('click', () => {
    if (!currentTrack()) return;
    hooks.toggleStage();
  });
  ui.bottomLyricsCoverBtn?.addEventListener('contextmenu', (event) => {
    if (state.queue.kind === 'video' || !state.coverPath || !currentTrack()) return;
    event.preventDefault();
    event.stopPropagation();
    showNowMenu(event.clientX, event.clientY);
  });
  ui.bottomLyricsCoverImg?.addEventListener('error', () => {
    ui.bottomLyricsCoverImg.hidden = true;
    if (ui.bottomLyricsCoverPh) ui.bottomLyricsCoverPh.hidden = false;
  });

  if (ui.bottomLyricsVolumeTrack && ui.bottomLyricsVolume) {
    let vVolDragging = false;
    const setVolumeFromClientY = (clientY) => {
      const trackEl = ui.bottomLyricsVolumeTrack.querySelector('.v-vol-track') || ui.bottomLyricsVolumeTrack;
      const rect = trackEl.getBoundingClientRect();
      if (rect.height <= 0) return;
      const ratio = Math.min(1, Math.max(0, (rect.bottom - clientY) / rect.height));
      state.volume = Math.round(ratio * 100) / 100;
      state.muted = state.volume <= 0;
      applyVolume();
      scheduleSave();
    };
    ui.bottomLyricsVolumeTrack.addEventListener('pointerdown', (event) => {
      event.preventDefault();
      vVolDragging = true;
      ui.bottomLyricsVolume.classList.add('dragging');
      ui.bottomLyrics?.classList.add('vol-dragging');
      ui.bottomLyricsVolumeTrack.setPointerCapture(event.pointerId);
      setVolumeFromClientY(event.clientY);
    });
    ui.bottomLyricsVolumeTrack.addEventListener('pointermove', (event) => {
      if (vVolDragging) setVolumeFromClientY(event.clientY);
    });
    const endVVolDrag = () => {
      if (!vVolDragging) return;
      vVolDragging = false;
      ui.bottomLyricsVolume.classList.remove('dragging');
      ui.bottomLyrics?.classList.remove('vol-dragging');
      saveNow();
    };
    ui.bottomLyricsVolumeTrack.addEventListener('pointerup', endVVolDrag);
    ui.bottomLyricsVolumeTrack.addEventListener('pointercancel', endVVolDrag);
    ui.bottomLyricsVolumeTrack.addEventListener('keydown', (event) => {
      let delta = 0;
      if (event.key === 'ArrowUp' || event.key === 'ArrowRight') delta = 0.05;
      else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') delta = -0.05;
      if (!delta) return;
      event.preventDefault();
      state.volume = Math.min(1, Math.max(0, Math.round((state.volume + delta) * 100) / 100));
      state.muted = state.volume <= 0;
      applyVolume();
      saveNow();
    });
    ui.bottomLyricsVolume.addEventListener('wheel', (event) => {
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.05 : -0.05;
      state.volume = Math.min(1, Math.max(0, Math.round((state.volume + delta) * 100) / 100));
      state.muted = state.volume <= 0;
      applyVolume();
      scheduleSave();
    }, { passive: false });
  }

  ui.now.addEventListener('contextmenu', (event) => {
    if (state.queue.kind === 'video' || !state.coverPath || !currentTrack()) return;
    event.preventDefault();
    showNowMenu(event.clientX, event.clientY);
  });
  ui.viewCoverBtn.addEventListener('click', () => {
    const path = state.coverPath;
    hideNowMenu();
    if (path) hooks.openCoverLightbox(path);
  });

  let suppressPlaylistClick = false;
  ui.playlistItems.addEventListener('click', (event) => {
    if (suppressPlaylistClick) {
      suppressPlaylistClick = false;
      return;
    }
    const remove = event.target.closest('[data-remove]');
    if (remove) {
      removeMediaPlaylist(Number(remove.dataset.remove));
      return;
    }
    const button = event.target.closest('[data-playlist]');
    if (!button) return;
    const list = state.mediaPlaylists[Number(button.dataset.playlist)];
    if (!list) return;
    if (list.kind === 'video') openVideoPlaylist(list.folderPath);
    else if (list.kind === 'image') hooks.openImageList?.(list.folderPath);
    else openPlaylist(list.folderPath);
  });
  ui.playlistItems.addEventListener('dragstart', (event) => {
    const grip = event.target.closest('[data-pl-grip]');
    if (!grip || !event.dataTransfer) {
      event.preventDefault();
      return;
    }
    window.__viwerReordering = true;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', grip.dataset.plGrip);
  });
  ui.playlistItems.addEventListener('dragover', (event) => {
    if (!window.__viwerReordering) return;
    const row = event.target.closest('.pl-row');
    if (!row || !event.dataTransfer) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    const rect = row.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    ui.playlistItems.querySelectorAll('.pl-row').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
    row.classList.add(after ? 'drop-after' : 'drop-before');
    row.dataset.dropTo = String(Number(row.dataset.plIndex) + (after ? 1 : 0));
  });
  ui.playlistItems.addEventListener('drop', (event) => {
    if (!window.__viwerReordering || !event.dataTransfer) return;
    event.preventDefault();
    event.stopPropagation();
    const from = Number(event.dataTransfer.getData('text/plain'));
    const row = event.target.closest('.pl-row');
    const to = row ? Number(row.dataset.dropTo) : from;
    moveMediaPlaylist(from, to);
    suppressPlaylistClick = true;
  });
  ui.playlistItems.addEventListener('dragend', () => {
    window.__viwerReordering = false;
    ui.playlistItems.querySelectorAll('.pl-row').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
    suppressPlaylistClick = true;
    setTimeout(() => { suppressPlaylistClick = false; }, 0);
  });
  ui.playlistCards.addEventListener('click', (event) => {
    const card = event.target.closest('[data-card]');
    if (!card) return;
    const list = state.mediaPlaylists[Number(card.dataset.card)];
    if (list && list.kind === 'audio') openPlaylist(list.folderPath);
  });
  ui.pickSongsFolder.addEventListener('click', () => pickAndImport('audio'));
  ui.refreshPlaylist.addEventListener('click', () => {
    if (state.openFolder) openPlaylist(state.openFolder);
  });
  ui.trackRows.addEventListener('click', (event) => {
    const folderBtn = event.target.closest('[data-media-folder]');
    if (folderBtn) {
      const key = folderBtn.dataset.mediaFolder;
      if (collapsedMediaFolders.has(key)) collapsedMediaFolders.delete(key);
      else collapsedMediaFolders.add(key);
      renderTrackRows();
      return;
    }
    const row = event.target.closest('[data-track]');
    if (!row) return;
    playFromList(Number(row.dataset.track));
  });

  ui.videoCards.addEventListener('click', (event) => {
    const card = event.target.closest('[data-video-card]');
    if (!card) return;
    const list = state.mediaPlaylists[Number(card.dataset.videoCard)];
    if (list && list.kind === 'video') openVideoPlaylist(list.folderPath);
  });
  ui.pickVideosFolder.addEventListener('click', () => pickAndImport('video'));
  ui.refreshVideoPlaylist.addEventListener('click', () => {
    if (state.videoOpenFolder) openVideoPlaylist(state.videoOpenFolder);
  });
  ui.videoRows.addEventListener('click', (event) => {
    const folderBtn = event.target.closest('[data-media-folder]');
    if (folderBtn) {
      const key = folderBtn.dataset.mediaFolder;
      if (collapsedMediaFolders.has(key)) collapsedMediaFolders.delete(key);
      else collapsedMediaFolders.add(key);
      renderVideoRows();
      return;
    }
    const row = event.target.closest('[data-video-track]');
    if (!row) return;
    playVideoFromList(Number(row.dataset.videoTrack));
  });

  ui.prevBtn.addEventListener('click', () => go(-1));
  ui.nextBtn.addEventListener('click', () => go(1));
  ui.playBtn.addEventListener('click', togglePlay);
  ui.videoStage.addEventListener('click', () => {
    if (videoPictureOpen()) togglePlay();
  });
  ui.revealMediaBtn.addEventListener('click', () => {
    const path = mediaMenuPath;
    hideMediaMenu();
    if (path) revealMedia(path);
  });
  ui.removeMediaPlaylistBtn?.addEventListener('click', () => {
    const index = mediaMenuPlaylistIndex;
    hideMediaMenu();
    if (index >= 0) removeMediaPlaylist(index);
  });
  ui.modeBtn.addEventListener('click', cyclePlayMode);
  let volumeHovered = false;
  let volumeDragging = false;
  let volumeFocused = false;
  const syncVolumeTip = () => {
    ui.volumeTip.classList.toggle('visible', volumeHovered || volumeDragging || volumeFocused);
  };
  ui.volumeWrap.addEventListener('pointerenter', () => {
    volumeHovered = true;
    syncVolumeTip();
  });
  ui.volumeWrap.addEventListener('pointerleave', () => {
    volumeHovered = false;
    syncVolumeTip();
  });
  ui.volume.addEventListener('pointerdown', () => {
    volumeDragging = true;
    syncVolumeTip();
  });
  const endVolumeDrag = () => {
    if (!volumeDragging) return;
    volumeDragging = false;
    syncVolumeTip();
  };
  window.addEventListener('pointerup', endVolumeDrag);
  window.addEventListener('pointercancel', endVolumeDrag);
  ui.volume.addEventListener('focus', () => {
    volumeFocused = ui.volume.matches(':focus-visible');
    syncVolumeTip();
  });
  ui.volume.addEventListener('blur', () => {
    volumeFocused = false;
    syncVolumeTip();
  });
  ui.volume.addEventListener('change', () => saveNow());
  ui.volume.addEventListener('input', () => {
    state.volume = Number(ui.volume.value) / 100;
    state.muted = false;
    applyVolume();
    scheduleSave();
  });

  document.addEventListener('contextmenu', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('#mediaMenu')) return;
    const song = target.closest('[data-track]');
    if (song && ui.trackRows.contains(song)) {
      const track = state.listingTracks[Number(song.dataset.track)];
      if (!track?.path) return;
      event.preventDefault();
      showMediaMenu(event.clientX, event.clientY, track.path);
      return;
    }
    const videoRow = target.closest('[data-video-track]');
    if (videoRow && ui.videoRows.contains(videoRow)) {
      const track = state.videoTracks[Number(videoRow.dataset.videoTrack)];
      if (!track?.path) return;
      event.preventDefault();
      showMediaMenu(event.clientX, event.clientY, track.path);
      return;
    }
    const playlistRow = target.closest('[data-pl-index]');
    if (playlistRow && ui.playlistItems.contains(playlistRow)) {
      const idx = Number(playlistRow.dataset.plIndex);
      const list = state.mediaPlaylists[idx];
      if (!list?.folderPath) return;
      event.preventDefault();
      showMediaMenu(event.clientX, event.clientY, list.folderPath, idx);
    }
  });

  ui.progress.addEventListener('pointerdown', (event) => {
    if (!currentTrack()) return;
    seeking = true;
    ui.progress.setPointerCapture(event.pointerId);
    seekAt(event.clientX);
  });
  ui.progress.addEventListener('pointermove', (event) => {
    if (seeking) seekAt(event.clientX);
  });
  const endSeek = () => { seeking = false; };
  ui.progress.addEventListener('pointerup', endSeek);
  ui.progress.addEventListener('pointercancel', endSeek);

  ui.coverImg.addEventListener('error', () => {
    ui.coverImg.hidden = true;
    ui.coverPh.hidden = false;
  });

  audio.addEventListener('play', renderTransport);
  audio.addEventListener('pause', () => {
    renderTransport();
    if (!ignoreEnded && state.queue.kind === 'audio') rememberAudio();
  });
  audio.addEventListener('ended', onEnded);
  audio.addEventListener('loadedmetadata', () => {
    seekPendingAudio();
    updateTimeLabel(true);
  });
  audio.addEventListener('error', () => {
    if (ignoreEnded || state.queue.kind !== 'audio') return;
    removeMissingTrackAndAdvance('audio');
  });

  screen.addEventListener('play', renderTransport);
  screen.addEventListener('pause', () => {
    renderTransport();
    if (!ignoreEnded && state.queue.kind === 'video') rememberVideo();
  });
  screen.addEventListener('ended', onEnded);
  screen.addEventListener('loadedmetadata', () => {
    seekPendingVideo();
    noteVideoDuration();
    positionCueLine();
    updateTimeLabel(true);
  });
  screen.addEventListener('error', () => {
    if (ignoreEnded || state.queue.kind !== 'video') return;
    removeMissingTrackAndAdvance('video');
  });
}
