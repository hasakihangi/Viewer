import { t } from './i18n.js';
import { iconSvg } from './icons.js';
import { showContextMenu, hideContextMenu } from './modal.js';
import type { ContextMenuItem } from './modal.js';
import { applyContextMenuLayout } from './context-menus.js';
import {
  bridge, ui, audio, screen, playIcon, pauseIcon, modeOrder, modeLabel,
  state, hooks, emptyQueue, activeMedia, currentTrack,
  fileTitle, relativeDir, samePath, normPath, baseName, esc, mediaUrl, formatClock, formatDuration, pageView,
  positionPopup, scheduleSave, saveNow, applyVolume
} from './state.js';
import {
  loadCover, loadLyrics, renderLyricsMeta, renderLyrics, renderSubtitleReader,
  updateActiveLyric, updateTranslationToggle, resolveLyricsBackground, renderCover, dismissWordCard,
  saveReaderScrollState, stopSentenceRepeat, syncSentenceRepeatOnSeek, syncSentenceRepeatUi,
  isSentenceRepeatActive, isSentenceRepeatHolding, pauseSentenceRepeatByUser, resumeSentenceRepeatByUser,
  updateBottomLyrics
} from './lyrics.js';
import { computeVideoReadingLayout } from './video-layout.js';
import {
  configureSubtitleCallbacks,
  loadSubtitles,
  clearCueLine,
  positionCueLine,
  updateCue,
  hideSubMenu,
  bindSubtitleEvents
} from './media/subtitles.js';
import { bindVideoStageInteractions } from './media/video-stage.js';
import {
  buildMediaTree,
  renderMediaTreeHtml,
  type IndexedMediaTrack
} from './media/tree.js';
import type { MediaTrackMeta } from './types/bridge.js';
import type {
  AppHooks,
  AppState,
  MediaPlaylistEntry,
  MediaResumeState,
  ParsedLyricsModel,
  PlayMode
} from './types/state.js';

export { positionCueLine, updateCue, hideSubMenu };

type PlaylistKind = 'audio' | 'video' | 'image';
type TrackList = IndexedMediaTrack[] & { metaToken?: symbol | null };

interface MediaScanResult {
  ok?: boolean;
  missing?: boolean;
  denied?: boolean;
  folderPath?: string;
  tracks?: IndexedMediaTrack[];
}

interface TrackMetaResult {
  error?: string;
  title?: string;
  artist?: string;
  album?: string;
  durationMs?: number | null;
}

interface VideoMetaResult {
  error?: string;
  durationMs?: number | null;
}

interface FolderKindCounts {
  audio?: number;
  video?: number;
  image?: number;
}

type MediaRuntimeState = AppState & {
  pendingAudioSeekMs?: number | null;
  pendingAudioPlay?: boolean;
  pendingSeekMs?: number | null;
  pendingPlay?: boolean;
  pendingSubtitleKey?: string | null;
  pendingSecondarySubtitleKey?: string | null;
};

type MediaAppHooks = Omit<AppHooks, 'openCoverLightbox'> & {
  updateVideoReadingLayout?: () => void;
  openCoverLightbox: (path: string) => void;
};

type MediaWindow = Window & {
  __viewerReordering?: boolean;
};

const mediaState = state as MediaRuntimeState;
const mediaHooks = hooks as MediaAppHooks;
const mediaWindow = window as MediaWindow;

let listingToken = 0;
let videoToken = 0;
let bootToken = 0;
let mediaMenuPath = '';
let mediaMenuPlaylistIndex = -1;
let seeking = false;
let ignoreEnded = false;
let shownTime = '';
let consecutiveErrors = 0;
const collapsedMediaFolders = new Set<string>();

const PLAY_MODE_ICONS: Record<PlayMode, string> = {
  sequential: iconSvg('repeat', 17),
  shuffle: iconSvg('shuffle', 17),
  single: iconSvg('repeat-one', 17)
};

export function resetSongsBrowse(): void {
  listingToken += 1;
  state.openFolder = null;
}

export function resetVideosBrowse(): void {
  videoToken += 1;
  state.videoOpenFolder = null;
}

function findList(kind: PlaylistKind, folderPath: string | null | undefined): MediaPlaylistEntry | null {
  return state.mediaPlaylists.find((list) => list.kind === kind && samePath(list.folderPath, folderPath)) || null;
}

function ensureList(kind: PlaylistKind, folderPath: string): MediaPlaylistEntry {
  const existing = findList(kind, folderPath);
  if (existing) return existing;
  const created: MediaPlaylistEntry = { name: baseName(folderPath), folderPath, kind };
  state.mediaPlaylists.push(created);
  return created;
}

function playlistByPath(folderPath: string | null | undefined): MediaPlaylistEntry | null {
  return findList('audio', folderPath);
}

export async function openPlaylist(folderPath: string): Promise<void> {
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

  let result: MediaScanResult;
  try {
    result = JSON.parse(await bridge.scanPlaylist(folderPath)) as MediaScanResult;
  } catch {
    result = { ok: false, denied: true, folderPath, tracks: [] };
  }
  if (token !== listingToken || !samePath(state.openFolder, folderPath)) return;

  const previous = state.listingTracks as TrackList;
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
  if (!state.listingMissing && !state.listingDenied) void fillMeta(state.listingTracks as TrackList);
}

export function renderSongs(): void {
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
    const cards: string[] = [];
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

function renderTrackRows(): void {
  const playing = currentTrack();
  const here = state.queue.kind === 'audio' && samePath(state.queue.folderPath, state.openFolder);
  const tree = buildMediaTree(state.listingTracks as IndexedMediaTrack[]);
  if (tree) {
    ui.trackRows.innerHTML = renderMediaTreeHtml(tree, 'audio', state.listingFolder || state.openFolder || '', playing, here, collapsedMediaFolders);
    return;
  }
  ui.trackRows.innerHTML = state.listingTracks.map((track, index) => {
    const current = !!(here && playing && samePath(playing.path, track.path));
    return '<button type="button" class="track track-row' + (current ? ' current' : '') + '" data-track="' + index + '"><span class="idx">' + (index + 1) + '</span><span class="title">' + esc(track.title || '') + '</span><span class="artist">' + esc(track.artist || '') + '</span><span class="time">' + formatDuration(track.durationMs) + '</span></button>';
  }).join('');
}

function renderPlaying(): void {
  const playing = currentTrack();
  const songHere = state.queue.kind === 'audio' && samePath(state.queue.folderPath, state.openFolder);
  ui.trackRows.querySelectorAll<HTMLElement>('[data-track]').forEach((row) => {
    const track = state.listingTracks[Number(row.dataset.track)];
    row.classList.toggle('current', !!(songHere && playing && track && samePath(track.path, playing.path)));
  });
  const videoHere = state.queue.kind === 'video' && samePath(state.queue.folderPath, state.videoOpenFolder);
  ui.videoRows.querySelectorAll<HTMLElement>('[data-video-track]').forEach((row) => {
    const track = state.videoTracks[Number(row.dataset.videoTrack)];
    row.classList.toggle('current', !!(videoHere && playing && track && samePath(track.path, playing.path)));
  });
  ui.pictureGrid?.querySelectorAll<HTMLElement>('.tile[data-entry]').forEach((tile) => {
    const entry = state.entries[Number(tile.dataset.entry)];
    const isMedia = entry && (entry.kind === 'audio' || entry.kind === 'video');
    tile.classList.toggle('playing', !!(isMedia && playing && samePath(entry.path, playing.path)));
  });
}

async function fillMeta(tracks: TrackList): Promise<void> {
  const token = Symbol();
  tracks.metaToken = token;
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < tracks.length) {
      if (tracks.metaToken !== token) return;
      const index = cursor++;
      const track = tracks[index];
      let meta: TrackMetaResult;
      try {
        meta = JSON.parse(await bridge.readTrackMeta(track.path)) as TrackMetaResult;
      } catch {
        continue;
      }
      if (tracks.metaToken !== token || !meta || meta.error) continue;
      if (meta.title) track.title = meta.title;
      track.artist = meta.artist || '';
      track.album = meta.album || '';
      track.durationMs = typeof meta.durationMs === 'number' && meta.durationMs > 0 ? meta.durationMs : null;
      if (state.listingTracks === tracks) {
        const row = ui.trackRows.querySelector<HTMLElement>('[data-track="' + index + '"]');
        if (row) {
          const titleEl = row.querySelector('.title');
          const artistEl = row.querySelector('.artist');
          const timeEl = row.querySelector('.time');
          if (titleEl) titleEl.textContent = track.title || '';
          if (artistEl) artistEl.textContent = track.artist || '';
          if (timeEl) timeEl.textContent = formatDuration(track.durationMs);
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

function removeMediaPlaylist(index: number): void {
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
      void hooks.exitImageList?.();
    }
    hooks.renderSidebar();
    void saveNow();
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
  void saveNow();
}

function videoPlaylistByPath(folderPath: string | null | undefined): MediaPlaylistEntry | null {
  return findList('video', folderPath);
}

export async function openVideoPlaylist(folderPath: string): Promise<void> {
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

  let result: MediaScanResult;
  try {
    result = JSON.parse(await bridge.scanVideoPlaylist(folderPath)) as MediaScanResult;
  } catch {
    result = { ok: false, denied: true, folderPath, tracks: [] };
  }
  if (token !== videoToken || !samePath(state.videoOpenFolder, folderPath)) return;

  const previous = state.videoTracks as TrackList;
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
  if (!state.videoMissing && !state.videoDenied) void fillVideoMeta(state.videoTracks as TrackList);
}

export function renderVideos(): void {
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
    const cards: string[] = [];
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
  if (showTracks) {
    renderVideoResumeBar();
    renderVideoRows();
  } else if (ui.videoResumeBar) {
    ui.videoResumeBar.hidden = true;
  }
}

function getPlaylistVideoResume(
  folderPath: string | null | undefined
): { entry: MediaResumeState; index: number; track: MediaTrackMeta } | null {
  if (!folderPath || state.videoTracks.length === 0) return null;
  const key = normPath(folderPath);
  let entry: MediaResumeState | null = (key && state.videoResumes && state.videoResumes[key]) ? state.videoResumes[key] : null;
  if (!entry && state.videoResume && samePath(state.videoResume.folderPath, folderPath)) {
    entry = state.videoResume;
  }
  if (state.liveKind === 'video' && state.livePath && samePath(state.videoFolder, folderPath)) {
    const livePosMs = state.videoArmed && Number.isFinite(screen.currentTime)
      ? Math.max(0, Math.round(screen.currentTime * 1000))
      : (entry?.positionMs || 0);
    entry = {
      path: state.livePath,
      folderPath: state.videoFolder,
      positionMs: livePosMs,
      subtitleKey: state.subtitleChoice,
      secondarySubtitleKey: state.secondarySubtitleChoice
    };
  }
  if (!entry || !entry.path) return null;
  const entryPath = entry.path;
  const index = state.videoTracks.findIndex((track) => samePath(track.path, entryPath));
  if (index < 0) return null;
  return { entry, index, track: state.videoTracks[index] };
}

function renderVideoResumeBar(): void {
  if (!ui.videoResumeBar || !ui.videoResumeTitle || !ui.videoResumeMeta) return;
  const folder = state.videoListingFolder || state.videoOpenFolder;
  const found = getPlaylistVideoResume(folder);
  if (!found) {
    ui.videoResumeBar.hidden = true;
    return;
  }
  const { entry, track } = found;
  const title = track.title || fileTitle(track.path);
  const posText = formatClock((entry.positionMs || 0) / 1000);
  const durText = typeof track.durationMs === 'number' && track.durationMs > 0
    ? (' / ' + formatDuration(track.durationMs))
    : '';
  ui.videoResumeTitle.textContent = title;
  ui.videoResumeMeta.textContent = posText + durText;
  ui.videoResumeBar.hidden = false;
}

function resumeVideoFromPlaylist(): void {
  const folder = state.videoListingFolder || state.videoOpenFolder;
  const found = getPlaylistVideoResume(folder);
  if (!found) return;
  const { entry, index, track } = found;
  if (state.liveKind === 'video' && samePath(state.livePath, track.path)) {
    state.subtitleReading = false;
    state.userPaused = false;
    if (screen.paused) screen.play().catch(() => {});
    hooks.showView('lyrics');
    renderTransport();
    return;
  }
  state.videoResume = { ...entry };
  playVideoFromList(index);
}

function renderVideoRows(): void {
  const playing = currentTrack();
  const here = state.queue.kind === 'video' && samePath(state.queue.folderPath, state.videoOpenFolder);
  const tree = buildMediaTree(state.videoTracks as IndexedMediaTrack[]);
  if (tree) {
    ui.videoRows.innerHTML = renderMediaTreeHtml(tree, 'video', state.videoListingFolder || state.videoOpenFolder || '', playing, here, collapsedMediaFolders);
    return;
  }
  ui.videoRows.innerHTML = state.videoTracks.map((track, index) => {
    const current = !!(here && playing && samePath(playing.path, track.path));
    const dir = track.relativeDir ? '<span class="dir">' + esc(track.relativeDir) + '</span>' : '';
    return '<button type="button" class="track video-track track-row' + (current ? ' current' : '') + '" data-video-track="' + index + '"><span class="idx">' + (index + 1) + '</span><span class="title"><span class="title-line"><span class="name">' + esc(track.title || '') + '</span>' + dir + '</span></span><span class="time">' + formatDuration(track.durationMs) + '</span></button>';
  }).join('');
}

async function fillVideoMeta(tracks: TrackList): Promise<void> {
  const token = Symbol();
  tracks.metaToken = token;
  let cursor = 0;
  async function worker(): Promise<void> {
    while (cursor < tracks.length) {
      if (tracks.metaToken !== token) return;
      const index = cursor++;
      const track = tracks[index];
      let meta: VideoMetaResult;
      try {
        meta = JSON.parse(await bridge.readVideoMeta(track.path)) as VideoMetaResult;
      } catch {
        continue;
      }
      if (tracks.metaToken !== token || !meta || meta.error) continue;
      track.durationMs = typeof meta.durationMs === 'number' && meta.durationMs > 0 ? meta.durationMs : null;
      if (state.videoTracks === tracks) {
        const row = ui.videoRows.querySelector<HTMLElement>('[data-video-track="' + index + '"]');
        const time = row && row.querySelector('.time');
        if (time) time.textContent = formatDuration(track.durationMs);
        renderVideoResumeBar();
      }
      if (state.queue.kind === 'video' && samePath(currentTrack()?.path, track.path)) {
        shownTime = '';
        updateTimeLabel(true);
      }
      if (ui.videoMiniPlaylist && !ui.videoMiniPlaylist.hidden) {
        renderVideoMiniPlaylist(false);
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
}

function removeVideoEntry(list: MediaPlaylistEntry, index: number): void {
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
  void saveNow();
}

export async function importVideoFolders(paths: string[]): Promise<void> {
  await importKindFolders(paths, 'video');
}

export async function importFolders(paths: string[]): Promise<void> {
  await importKindFolders(paths, 'audio');
}

export async function importImageFolders(paths: string[]): Promise<void> {
  await importKindFolders(paths, 'image');
}

export async function importAutoFolders(paths: string[]): Promise<void> {
  const pv = pageView();
  const bias: PlaylistKind = pv === 'videos' ? 'video' : (pv === 'pictures' ? 'image' : 'audio');
  let target: MediaPlaylistEntry | null = null;
  for (const folderPath of paths) {
    let audioCount = 0;
    let videoCount = 0;
    let imageCount = 0;
    try {
      const counts = JSON.parse(await bridge.detectFolderKind(folderPath)) as FolderKindCounts;
      audioCount = counts.audio || 0;
      videoCount = counts.video || 0;
      imageCount = counts.image || 0;
    } catch {
      audioCount = 0;
      videoCount = 0;
      imageCount = 0;
    }
    let kind: PlaylistKind = bias;
    if (imageCount > 0 && imageCount >= audioCount && imageCount >= videoCount) {
      kind = 'image';
    } else if (audioCount > 0 || videoCount > 0) {
      kind = videoCount > audioCount ? 'video' : (audioCount > videoCount ? 'audio' : (bias === 'video' ? 'video' : 'audio'));
    } else if (imageCount > 0) {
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

async function pickAndImport(kind: PlaylistKind): Promise<void> {
  let paths: string[] = [];
  try {
    paths = JSON.parse(await bridge.pickFolders() || '[]') as string[];
  } catch {
    paths = [];
  }
  if (!Array.isArray(paths) || paths.length === 0) return;
  await importKindFolders(paths, kind);
}

async function importKindFolders(paths: string[], kind: PlaylistKind): Promise<void> {
  let target: MediaPlaylistEntry | null = null;
  for (const folderPath of paths) target = ensureList(kind, folderPath);
  if (!target) return;
  hooks.renderSidebar();
  await saveNow();
  if (kind === 'video') await openVideoPlaylist(target.folderPath);
  else if (kind === 'image') await hooks.openImageList?.(target.folderPath);
  else await openPlaylist(target.folderPath);
}

function moveMediaPlaylist(from: number, to: number): void {
  const lists = state.mediaPlaylists;
  if (from < 0 || from >= lists.length || to < 0) return;
  if (to > from) to -= 1;
  if (to < 0) to = 0;
  if (to > lists.length - 1) to = lists.length - 1;
  if (from === to) return;
  const [item] = lists.splice(from, 1);
  lists.splice(to, 0, item);
  hooks.renderSidebar();
  void saveNow();
}

function rebuildShuffle(keepIndex: number): void {
  const rest: number[] = [];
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

function playFromList(index: number): void {
  const track = state.listingTracks[index];
  if (!track || !state.openFolder) return;
  stopSentenceRepeat();
  if (state.queue.kind !== 'audio' || state.queue.tracks !== state.listingTracks || state.queue.standalone) {
    state.queue.tracks = state.listingTracks;
    state.queue.folderPath = state.listingFolder || state.openFolder;
    state.queue.kind = 'audio';
    state.queue.shuffle = [];
    state.queue.shufflePos = 0;
    state.queue.standalone = false;
  }
  consecutiveErrors = 0;
  playAt(index, true);
}

function playVideoFromList(index: number): void {
  const track = state.videoTracks[index];
  if (!track || !state.videoOpenFolder) return;
  stopSentenceRepeat();
  if (state.queue.kind !== 'video' || state.queue.tracks !== state.videoTracks || state.queue.standalone) {
    state.queue.tracks = state.videoTracks;
    state.queue.folderPath = state.videoListingFolder || state.videoOpenFolder;
    state.queue.kind = 'video';
    state.queue.shuffle = [];
    state.queue.shufflePos = 0;
    state.queue.standalone = false;
  }
  consecutiveErrors = 0;
  playAt(index, true);
  state.subtitleReading = false;
  hooks.showView('lyrics');
}

export function playStandaloneMedia(kind: 'audio' | 'video', filePath: string): void {
  if (!filePath) return;
  stopSentenceRepeat();
  const track: IndexedMediaTrack = {
    path: filePath,
    title: fileTitle(filePath),
    artist: '',
    album: '',
    relativeDir: '',
    durationMs: null
  };
  state.queue = {
    kind,
    folderPath: '',
    tracks: [track],
    index: 0,
    shuffle: [],
    shufflePos: 0,
    standalone: true
  };
  consecutiveErrors = 0;
  playAt(0, true);
  if (kind === 'video') {
    state.subtitleReading = false;
    hooks.showView('lyrics');
  } else {
    void (async () => {
      try {
        const meta = JSON.parse(await bridge.readTrackMeta(filePath)) as TrackMetaResult;
        if (!meta || meta.error || !samePath(currentTrack()?.path, filePath)) return;
        if (meta.title) track.title = meta.title;
        track.artist = meta.artist || '';
        track.album = meta.album || '';
        track.durationMs = typeof meta.durationMs === 'number' && meta.durationMs > 0 ? meta.durationMs : null;
        shownTime = '';
        updateTimeLabel(true);
        if (state.view === 'lyrics') renderLyricsMeta();
      } catch {
        // Metadata is optional.
      }
    })();
  }
}

function removeMissingTrackAndAdvance(kind: 'audio' | 'video'): void {
  const failed = currentTrack();
  if (!failed || state.queue.kind !== kind) {
    stopPlayback();
    return;
  }
  const failedPath = failed.path;
  const failedIndex = state.queue.index;

  if (failedIndex >= 0 && failedIndex < state.queue.tracks.length && samePath(state.queue.tracks[failedIndex]?.path, failedPath)) {
    state.queue.tracks.splice(failedIndex, 1);
  }
  if (kind === 'audio' && state.listingTracks !== state.queue.tracks && samePath(state.listingFolder, state.queue.folderPath)) {
    const idx = state.listingTracks.findIndex((item) => samePath(item.path, failedPath));
    if (idx >= 0) state.listingTracks.splice(idx, 1);
  }
  if (kind === 'video' && state.videoTracks !== state.queue.tracks && samePath(state.videoListingFolder, state.queue.folderPath)) {
    const idx = state.videoTracks.findIndex((item) => samePath(item.path, failedPath));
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
    void saveNow();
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

function playAt(index: number, fromUser: boolean): void {
  const track = state.queue.tracks[index];
  if (!track) return;
  bootToken += 1;
  const nextKind: 'audio' | 'video' = state.queue.kind === 'video' ? 'video' : 'audio';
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
    const folderKey = normPath(state.queue.folderPath || '');
    const savedForFolder = folderKey && state.videoResumes ? state.videoResumes[folderKey] : null;
    const savedMatch = (state.videoResume && samePath(state.videoResume.path, track.path))
      ? state.videoResume
      : (savedForFolder && samePath(savedForFolder.path, track.path) ? savedForFolder : null);
    const positionMs = restartingSame ? 0 : (savedMatch ? savedMatch.positionMs : 0);
    const subtitleKey = restartingSame ? state.subtitleChoice : (savedMatch ? savedMatch.subtitleKey : null);
    const secondaryKey = restartingSame ? state.secondarySubtitleChoice : (savedMatch ? savedMatch.secondarySubtitleKey : null);
    state.videoFolder = state.queue.folderPath || '';
    state.videoResume = {
      path: track.path,
      folderPath: state.videoFolder,
      positionMs: positionMs || 0,
      subtitleKey,
      secondarySubtitleKey: secondaryKey
    };
    if (folderKey) {
      if (!state.videoResumes) state.videoResumes = {};
      state.videoResumes[folderKey] = { ...state.videoResume };
    }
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
    state.lyricsParsed = { mode: 'loading' } as unknown as ParsedLyricsModel;
    state.activeLyric = -1;
    state.subtitleTracks = [];
    state.subtitleChoice = null;
    state.secondarySubtitleChoice = null;
    state.activeCues = [];
    state.secondaryCues = [];
    armAudio(track, 0, true);
    void loadCover(track);
    void loadLyrics(track);
  }
  renderTransport();
  renderPlaying();
  if (ui.videoMiniPlaylist && !ui.videoMiniPlaylist.hidden) {
    renderVideoMiniPlaylist(false);
  }
  if (state.view === 'lyrics') renderStage();
  else placeScreen();
  scheduleSave();
}

function silenceAudio(): void {
  ignoreEnded = true;
  state.audioArmed = false;
  mediaState.pendingAudioSeekMs = null;
  mediaState.pendingAudioPlay = false;
  audio.pause();
  audio.removeAttribute('src');
  try { audio.load(); } catch { /* already cleared */ }
  ignoreEnded = false;
}

function silenceVideo(): void {
  ignoreEnded = true;
  state.videoArmed = false;
  mediaState.pendingSeekMs = null;
  mediaState.pendingPlay = false;
  screen.pause();
  screen.removeAttribute('src');
  try { screen.load(); } catch { /* already cleared */ }
  ignoreEnded = false;
  clearCueLine();
}

function armAudio(track: MediaTrackMeta, positionMs: number, autoplay: boolean): void {
  ignoreEnded = false;
  state.audioArmed = false;
  mediaState.pendingAudioSeekMs = Math.max(0, positionMs || 0);
  mediaState.pendingAudioPlay = !!autoplay;
  applyVolume();
  const url = mediaUrl(track.path);
  if (audio.getAttribute('src') === url && audio.readyState >= 1) {
    seekPendingAudio();
  } else {
    audio.src = url;
  }
}

function seekPendingAudio(): void {
  if (state.queue.kind !== 'audio' || mediaState.pendingAudioSeekMs == null) return;
  consecutiveErrors = 0;
  const seconds = mediaState.pendingAudioSeekMs / 1000;
  mediaState.pendingAudioSeekMs = null;
  if (Number.isFinite(audio.duration) && audio.duration > 0) {
    audio.currentTime = Math.min(seconds, Math.max(0, audio.duration - 0.05));
  } else if (seconds > 0) {
    try { audio.currentTime = seconds; } catch { /* metadata not ready */ }
  }
  state.audioArmed = true;
  const play = !!mediaState.pendingAudioPlay;
  mediaState.pendingAudioPlay = false;
  state.userPaused = !play;
  if (play) audio.play().catch(() => {});
  else audio.pause();
  if (state.audioResume && samePath(state.audioResume.path, state.livePath)) {
    state.audioResume.positionMs = Math.round((audio.currentTime || 0) * 1000);
  }
  renderTransport();
  if (state.view === 'lyrics') updateActiveLyric('init');
}

function armVideo(
  track: MediaTrackMeta,
  positionMs: number,
  subtitleKey: string | null | undefined,
  secondaryKey: string | null | undefined,
  autoplay: boolean
): void {
  ignoreEnded = false;
  state.videoArmed = false;
  mediaState.pendingSeekMs = Math.max(0, positionMs || 0);
  mediaState.pendingPlay = !!autoplay;
  mediaState.pendingSubtitleKey = subtitleKey;
  mediaState.pendingSecondarySubtitleKey = secondaryKey;
  applyVolume();
  const url = mediaUrl(track.path);
  if (screen.getAttribute('src') === url && screen.readyState >= 1) {
    seekPendingVideo();
  } else {
    screen.src = url;
  }
  void loadSubtitles(track, mediaState.pendingSubtitleKey, mediaState.pendingSecondarySubtitleKey);
  placeScreen();
}

function seekPendingVideo(): void {
  if (state.queue.kind !== 'video' || mediaState.pendingSeekMs == null) return;
  consecutiveErrors = 0;
  const seconds = mediaState.pendingSeekMs / 1000;
  mediaState.pendingSeekMs = null;
  if (Number.isFinite(screen.duration) && screen.duration > 0) {
    screen.currentTime = Math.min(seconds, Math.max(0, screen.duration - 0.05));
  } else {
    try { screen.currentTime = seconds; } catch { /* metadata not ready */ }
  }
  state.videoArmed = true;
  const play = !!mediaState.pendingPlay;
  mediaState.pendingPlay = false;
  state.userPaused = !play;
  if (play) screen.play().catch(() => {});
  else screen.pause();
  if (state.videoResume && samePath(state.videoResume.path, state.livePath)) {
    state.videoResume.positionMs = Math.round((screen.currentTime || 0) * 1000);
  }
  noteVideoDuration();
  positionCueLine();
  renderTransport();
}

export function go(delta: number): void {
  if (state.queue.standalone) return;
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

function onEnded(): void {
  if (ignoreEnded || !currentTrack()) return;
  const media = activeMedia();
  if (state.playMode === 'single') {
    state.userPaused = false;
    media.currentTime = 0;
    media.play().catch(() => {});
    return;
  }
  if (state.queue.standalone) {
    state.userPaused = false;
    media.currentTime = 0;
    media.play().catch(() => {});
    return;
  }
  go(1);
}

function stopPlayback(): void {
  stopSentenceRepeat();
  state.userPaused = true;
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
  hideVideoMiniPlaylist();
  hideProgressTooltip();
  renderTransport();
  renderPlaying();
  void resolveLyricsBackground();
  placeScreen();
  if (state.view === 'lyrics') renderStage();
  ignoreEnded = false;
}

export function togglePlay(): void {
  if (!currentTrack()) return;
  state.userPaused = !state.userPaused;
  if (isSentenceRepeatActive()) {
    if (state.userPaused) {
      pauseSentenceRepeatByUser();
      if (state.queue.kind === 'video') rememberVideo();
      else rememberAudio();
    } else {
      resumeSentenceRepeatByUser();
    }
    renderTransport();
    return;
  }
  const media = activeMedia();
  if (!state.userPaused) media.play().catch(() => {});
  else {
    media.pause();
    if (state.queue.kind === 'video') rememberVideo();
    else rememberAudio();
  }
  renderTransport();
}

export function rememberAudio(): void {
  if (state.liveKind !== 'audio' || !state.livePath || !state.audioArmed) return;
  state.audioResume = {
    path: state.livePath,
    folderPath: state.audioFolder || '',
    positionMs: Math.max(0, Math.round((audio.currentTime || 0) * 1000))
  };
  state.lastMediaKind = 'audio';
  scheduleSave();
}

export function rememberVideo(): void {
  if (state.liveKind !== 'video' || !state.livePath || !state.videoArmed) return;
  state.videoResume = {
    path: state.livePath,
    folderPath: state.videoFolder || '',
    positionMs: Math.max(0, Math.round((screen.currentTime || 0) * 1000)),
    subtitleKey: state.subtitleChoice,
    secondarySubtitleKey: state.secondarySubtitleChoice
  };
  const key = normPath(state.videoFolder || '');
  if (key) {
    if (!state.videoResumes) state.videoResumes = {};
    state.videoResumes[key] = { ...state.videoResume };
  }
  state.lastMediaKind = 'video';
  if (state.view === 'videos' && samePath(state.videoOpenFolder, state.videoFolder)) {
    renderVideoResumeBar();
  }
  scheduleSave();
}

function noteVideoDuration(): void {
  if (state.queue.kind !== 'video' || !Number.isFinite(screen.duration) || screen.duration <= 0) return;
  const track = currentTrack();
  if (!track) return;
  track.durationMs = screen.duration * 1000;
  if (state.videoTracks) {
    const row = [...ui.videoRows.querySelectorAll<HTMLElement>('[data-video-track]')].find((node) => {
      const item = state.videoTracks[Number(node.dataset.videoTrack)];
      return !!(item && samePath(item.path, track.path));
    });
    const time = row && row.querySelector('.time');
    if (time) time.textContent = formatDuration(track.durationMs);
  }
  if (ui.videoMiniPlaylist && !ui.videoMiniPlaylist.hidden) {
    renderVideoMiniPlaylist(false);
  }
}

export function updateVideoReadingLayout(): void {
  const view = ui.viewLyrics;
  if (!view) return;
  const active = state.view === 'lyrics' && state.queue.kind === 'video' && state.subtitleReading && !!currentTrack();
  if (!active) {
    view.style.removeProperty('--vr-video-w');
    view.style.removeProperty('--vr-sub-left');
    view.style.removeProperty('--vr-sub-w');
    view.style.removeProperty('--vr-note-w');
    document.body.style.removeProperty('--vr-note-w');
    return;
  }
  const viewW = view.clientWidth;
  const viewH = view.clientHeight;
  if (viewW <= 0 || viewH <= 0) return;
  const aspect = screen.videoWidth > 0 && screen.videoHeight > 0
    ? (screen.videoWidth / screen.videoHeight)
    : (16 / 9);
  const noteOpen = view.classList.contains('has-lyrics-note-open');
  const layout = computeVideoReadingLayout({ viewW, viewH, videoAspect: aspect, noteOpen });
  view.style.setProperty('--vr-video-w', layout.videoW + 'px');
  view.style.setProperty('--vr-sub-left', layout.subLeft + 'px');
  view.style.setProperty('--vr-sub-w', layout.subW + 'px');
  view.style.setProperty('--vr-note-w', layout.noteW + 'px');
  document.body.style.setProperty('--vr-note-w', layout.noteW + 'px');
}

export function placeScreen(): void {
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
  updateVideoReadingLayout();
  positionCueLine();
}

export function renderStage(): void {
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

export function exitSubtitleReading(): void {
  if (!state.subtitleReading) return;
  saveReaderScrollState();
  stopSentenceRepeat();
  state.subtitleReading = false;
  if (state.view === 'lyrics' && state.queue.kind === 'video') renderStage();
  else renderTransport();
}

function toggleSubtitleReading(): void {
  if (state.queue.kind !== 'video' || !currentTrack() || state.subtitleTracks.length === 0) return;
  if (state.view !== 'lyrics') {
    state.subtitleReading = true;
    hooks.showView('lyrics');
    return;
  }
  if (state.subtitleReading) {
    exitSubtitleReading();
    return;
  }
  state.subtitleReading = true;
  renderStage();
}

export function hideNowMenu(): void {
  if (ui.nowMenu) ui.nowMenu.hidden = true;
}

function showNowMenu(x: number, y: number): void {
  hooks.hideAllMenus();
  showContextMenu(x, y, [
    {
      type: 'action',
      label: t('media.viewCover'),
      onSelect: () => {
        if (state.coverPath) hooks.openCoverLightbox();
      }
    }
  ]);
}

async function restoreQueueFor(
  kind: 'audio' | 'video',
  saved: MediaResumeState
): Promise<{ track: MediaTrackMeta; folder: string } | null> {
  const token = ++bootToken;
  let tracks: MediaTrackMeta[] | null = null;
  let folder = saved.folderPath || '';
  if (folder) {
    try {
      const scan = kind === 'video' ? bridge.scanVideoPlaylist(folder) : bridge.scanPlaylist(folder);
      const result = JSON.parse(await scan) as MediaScanResult;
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

export async function restoreLastMedia(): Promise<void> {
  const preferAudio = state.lastMediaKind === 'audio' || (!state.lastMediaKind && !state.videoResume && !!state.audioResume);
  if (preferAudio && state.audioResume?.path) {
    const saved = state.audioResume;
    const restored = await restoreQueueFor('audio', saved);
    if (!restored) return;
    state.audioFolder = restored.folder;
    state.coverPath = '';
    state.lyricsParsed = { mode: 'loading' } as unknown as ParsedLyricsModel;
    state.activeLyric = -1;
    const pos = samePath(restored.track.path, saved.path) ? (saved.positionMs || 0) : 0;
    armAudio(restored.track, pos, false);
    void loadCover(restored.track);
    void loadLyrics(restored.track);
    try {
      const meta = JSON.parse(await bridge.readTrackMeta(restored.track.path)) as TrackMetaResult;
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

function setProgress(ratio: number): void {
  const clamped = Math.max(0, Math.min(1, ratio || 0));
  ui.progressPlayed.style.width = (clamped * 100) + '%';
  ui.progress.setAttribute('aria-valuenow', String(Math.round(clamped * 1000)));
}

export function updateTimeLabel(force = false): void {
  const track = currentTrack();
  if (!track) {
    if (ui.bottomTime) ui.bottomTime.textContent = '';
    shownTime = '';
    if (!seeking) setProgress(0);
    return;
  }
  const media = activeMedia();
  const duration = media.duration;
  const current = media.currentTime || 0;
  if (!seeking) setProgress(Number.isFinite(duration) && duration > 0 ? current / duration : 0);
  const clock = Number.isFinite(duration) && duration > 0
    ? formatClock(current) + ' / ' + formatClock(duration)
    : formatClock(current);
  if (force || clock !== shownTime) {
    shownTime = clock;
    if (ui.bottomTime) ui.bottomTime.textContent = clock;
  }
}

export function renderTransport(): void {
  const track = currentTrack();
  const video = state.queue.kind === 'video';
  if (ui.app) ui.app.classList.toggle('video-stage-open', state.view === 'lyrics' && video);
  const paused = !track || state.userPaused;
  const playLabel = paused ? t('media.play') : t('media.pause');
  const playHtml = paused ? playIcon : pauseIcon;
  const nextLabel = video ? t('media.nextVideo') : t('media.nextTrack');
  if (ui.bottomLyricsPlayBtn) {
    ui.bottomLyricsPlayBtn.disabled = !track;
    ui.bottomLyricsPlayBtn.innerHTML = playHtml;
    ui.bottomLyricsPlayBtn.setAttribute('aria-label', playLabel);
  }
  const canStepQueue = !!track && !state.queue.standalone && state.queue.tracks.length > 1;
  if (ui.prevBtn) {
    ui.prevBtn.disabled = !canStepQueue;
    ui.prevBtn.setAttribute('aria-label', video ? t('media.prevVideo') : t('media.prevTrack'));
  }
  if (ui.bottomLyricsNextBtn) {
    ui.bottomLyricsNextBtn.disabled = !canStepQueue;
    ui.bottomLyricsNextBtn.setAttribute('aria-label', nextLabel);
  }
  if (ui.modeBtn) {
    const label = modeLabel(state.playMode);
    ui.modeBtn.innerHTML = PLAY_MODE_ICONS[state.playMode] || PLAY_MODE_ICONS.sequential;
    ui.modeBtn.title = label;
    ui.modeBtn.setAttribute('aria-label', label);
  }
  if (ui.stopBtn) {
    ui.stopBtn.hidden = !(state.view === 'lyrics' && !!track);
  }
  const pressed = state.view === 'lyrics' ? 'true' : 'false';
  if (ui.bottomLyricsCoverBtn) {
    ui.bottomLyricsCoverBtn.classList.toggle('live', !!track);
    ui.bottomLyricsCoverBtn.classList.toggle('video', video && !!track);
    ui.bottomLyricsCoverBtn.setAttribute('aria-pressed', pressed);
    ui.bottomLyricsCoverBtn.disabled = !track;
  }
  const hasSubs = video && !!track && state.subtitleTracks.length > 0;
  const inVideoStage = hasSubs && state.view === 'lyrics';
  ui.subBtn.hidden = !inVideoStage;
  ui.subBtn.classList.toggle('on', inVideoStage && (!!state.subtitleChoice || !!state.secondarySubtitleChoice));
  ui.subReadBtn.hidden = !inVideoStage;
  ui.subReadBtn.classList.toggle('on', inVideoStage && state.subtitleReading);
  if (!hasSubs) hideSubMenu();
  updateTranslationToggle();
  syncSentenceRepeatUi();
  renderCover();
  shownTime = '';
  updateTimeLabel(true);
  updateBottomLyrics(true);
}

function parentDir(path: string | null | undefined): string {
  if (!path) return '';
  return String(path).replace(/[\\/][^\\/]+$/, '');
}

function getCurrentVideoFolderItems(): { folder: string; items: Array<{ track: MediaTrackMeta; queueIndex: number }> } | null {
  const active = currentTrack();
  if (!active || state.queue.kind !== 'video' || state.queue.standalone) return null;
  const folder = parentDir(active.path);
  if (!folder) return null;
  const items: Array<{ track: MediaTrackMeta; queueIndex: number }> = [];
  for (let i = 0; i < state.queue.tracks.length; i += 1) {
    const track = state.queue.tracks[i];
    if (track && samePath(parentDir(track.path), folder)) {
      items.push({ track, queueIndex: i });
    }
  }
  return { folder, items };
}

export function hideVideoMiniPlaylist(): void {
  if (ui.videoMiniPlaylist) ui.videoMiniPlaylist.hidden = true;
  if (ui.bottomLyricsText) ui.bottomLyricsText.classList.remove('is-open');
}

function renderVideoMiniPlaylist(scrollToCurrent: boolean): void {
  if (!ui.videoMiniPlaylist || ui.videoMiniPlaylist.hidden) return;
  if (state.view !== 'lyrics' || state.queue.kind !== 'video' || state.queue.standalone) {
    hideVideoMiniPlaylist();
    return;
  }
  const active = currentTrack();
  const data = getCurrentVideoFolderItems();
  if (!active || !data || data.items.length === 0) {
    hideVideoMiniPlaylist();
    return;
  }
  const { folder, items } = data;
  let activePos = 0;
  for (let i = 0; i < items.length; i += 1) {
    if (samePath(items[i].track.path, active.path)) {
      activePos = i + 1;
      break;
    }
  }
  if (ui.videoMiniPlaylistFolder) ui.videoMiniPlaylistFolder.textContent = baseName(folder);
  if (ui.videoMiniPlaylistCount) {
    ui.videoMiniPlaylistCount.textContent = activePos > 0
      ? `${activePos} / ${items.length}`
      : String(items.length);
  }
  if (ui.videoMiniPlaylistList) {
    ui.videoMiniPlaylistList.innerHTML = items.map(({ track, queueIndex }, idx) => {
      const current = samePath(track.path, active.path);
      const title = track.title || fileTitle(track.path);
      return `<button type="button" class="video-mini-item${current ? ' current' : ''}" data-mini-queue-index="${queueIndex}"><span class="video-mini-idx">${idx + 1}</span><span class="video-mini-title">${esc(title)}</span><span class="video-mini-time">${formatDuration(track.durationMs)}</span></button>`;
    }).join('');
    if (scrollToCurrent) {
      const curEl = ui.videoMiniPlaylistList.querySelector<HTMLElement>('.video-mini-item.current');
      curEl?.scrollIntoView({ block: 'nearest' });
    }
  }
}

function toggleVideoMiniPlaylist(): void {
  if (!ui.videoMiniPlaylist) return;
  if (state.view !== 'lyrics' || state.queue.kind !== 'video' || state.queue.standalone || !currentTrack()) return;
  if (!ui.videoMiniPlaylist.hidden) {
    hideVideoMiniPlaylist();
    return;
  }
  hooks.hideAllMenus();
  ui.videoMiniPlaylist.hidden = false;
  ui.bottomLyricsText?.classList.add('is-open');
  renderVideoMiniPlaylist(true);
}

function hideProgressTooltip(): void {
  if (ui.progressTooltip) ui.progressTooltip.hidden = true;
}

function updateProgressTooltip(clientX: number): void {
  const tip = ui.progressTooltip;
  if (!tip) return;
  const media = activeMedia();
  const duration = media.duration;
  if (!currentTrack() || !Number.isFinite(duration) || duration <= 0) {
    tip.hidden = true;
    return;
  }
  const rect = ui.progress.getBoundingClientRect();
  if (rect.width <= 0) {
    tip.hidden = true;
    return;
  }
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  tip.textContent = formatClock(ratio * duration);
  tip.hidden = false;
  const half = tip.offsetWidth / 2;
  const rawX = ratio * rect.width;
  const clampedX = Math.max(half + 4, Math.min(rect.width - half - 4, rawX));
  tip.style.left = clampedX + 'px';
}

export function seekAt(clientX: number): void {
  const media = activeMedia();
  const duration = media.duration;
  if (!currentTrack() || !Number.isFinite(duration) || duration <= 0) return;
  const rect = ui.progress.getBoundingClientRect();
  const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
  media.currentTime = ratio * duration;
  setProgress(ratio);
  updateTimeLabel(true);
  updateActiveLyric('seek');
  syncSentenceRepeatOnSeek();
  updateCue();
  if (state.queue.kind === 'video') rememberVideo();
  else rememberAudio();
}

export function seekBy(deltaSeconds: number): void {
  const media = activeMedia();
  const duration = media.duration;
  if (!currentTrack() || !Number.isFinite(duration) || duration <= 0) return;
  const next = Math.min(duration, Math.max(0, (media.currentTime || 0) + deltaSeconds));
  media.currentTime = next;
  setProgress(next / duration);
  updateTimeLabel(true);
  updateActiveLyric('seek');
  syncSentenceRepeatOnSeek();
  updateCue();
  if (state.queue.kind === 'video') rememberVideo();
  else rememberAudio();
}

export function hideMediaMenu(): void {
  if (ui.mediaMenu) ui.mediaMenu.hidden = true;
  mediaMenuPath = '';
  mediaMenuPlaylistIndex = -1;
  if (ui.removeMediaPlaylistBtn) ui.removeMediaPlaylistBtn.hidden = true;
}

function showMediaMenu(x: number, y: number, path: string, playlistIndex = -1): void {
  hooks.hideAllMenus();
  mediaMenuPath = path;
  mediaMenuPlaylistIndex = playlistIndex;
  const itemsById: Record<string, ContextMenuItem | null> = {
    reveal: {
      type: 'action',
      label: t('media.revealInExplorer'),
      onSelect: () => {
        if (path) void revealMedia(path);
      }
    },
    removePlaylist: playlistIndex >= 0
      ? {
          type: 'action',
          label: t('sidebar.remove'),
          danger: true,
          onSelect: () => removeMediaPlaylist(playlistIndex)
        }
      : null
  };
  showContextMenu(x, y, applyContextMenuLayout('mediaList', itemsById));
}

async function revealMedia(path: string): Promise<void> {
  try {
    await bridge.revealInExplorer(path);
  } catch {
    // The host reports a missing file by return value; a thrown call is ignored.
  }
}

configureSubtitleCallbacks({ renderTransport, rememberVideo });

export function bindMediaEvents(): void {
  mediaHooks.updateVideoReadingLayout = updateVideoReadingLayout;
  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      positionCueLine();
      updateVideoReadingLayout();
    });
    ro.observe(ui.videoStage);
    ro.observe(ui.viewLyrics);
  }
  window.addEventListener('resize', () => {
    positionCueLine();
    updateVideoReadingLayout();
  });

  ui.subReadBtn.addEventListener('click', () => toggleSubtitleReading());
  bindSubtitleEvents();

  const toggleMute = (): void => {
    state.muted = !state.muted;
    applyVolume();
    void saveNow();
  };
  ui.bottomLyricsMuteBtn?.addEventListener('click', toggleMute);

  ui.modeBtn?.addEventListener('click', () => {
    const next = modeOrder[(modeOrder.indexOf(state.playMode) + 1) % modeOrder.length];
    state.playMode = next;
    if (next === 'shuffle' && state.queue.index >= 0) rebuildShuffle(state.queue.index);
    renderTransport();
    void saveNow();
  });

  ui.stopBtn?.addEventListener('click', () => {
    if (!currentTrack()) return;
    if (state.queue.kind === 'video') rememberVideo();
    else rememberAudio();
    stopPlayback();
    if (state.view === 'lyrics') hooks.showView(state.browse);
  });

  ui.bottomLyricsPlayBtn?.addEventListener('click', togglePlay);
  ui.bottomLyricsNextBtn?.addEventListener('click', () => go(1));
  ui.bottomLyricsText?.addEventListener('click', (event) => {
    if (state.view !== 'lyrics' || state.queue.kind !== 'video' || state.queue.standalone || !currentTrack()) return;
    event.stopPropagation();
    toggleVideoMiniPlaylist();
  });
  ui.bottomLyricsText?.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    if (state.view !== 'lyrics' || state.queue.kind !== 'video' || state.queue.standalone || !currentTrack()) return;
    event.preventDefault();
    toggleVideoMiniPlaylist();
  });
  ui.videoMiniPlaylistList?.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const item = target?.closest<HTMLElement>('[data-mini-queue-index]');
    if (!item) return;
    const queueIndex = Number(item.dataset.miniQueueIndex);
    hideVideoMiniPlaylist();
    if (!Number.isInteger(queueIndex) || queueIndex < 0 || queueIndex >= state.queue.tracks.length) return;
    if (queueIndex === state.queue.index) {
      if (state.userPaused) togglePlay();
      return;
    }
    stopSentenceRepeat();
    consecutiveErrors = 0;
    playAt(queueIndex, true);
  });
  ui.bottomLyrics?.addEventListener('dblclick', (event) => {
    if (!currentTrack()) return;
    const target = event.target instanceof Element ? event.target : null;
    if (target && target.closest('button, input, .bottom-lyrics-controls, .bottom-lyrics-volume, .video-info-trigger, #videoMiniPlaylist')) return;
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
    const setVolumeFromClientY = (clientY: number): void => {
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
    const endVVolDrag = (): void => {
      if (!vVolDragging) return;
      vVolDragging = false;
      ui.bottomLyricsVolume.classList.remove('dragging');
      ui.bottomLyrics?.classList.remove('vol-dragging');
      void saveNow();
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
      void saveNow();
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

  ui.viewCoverBtn.addEventListener('click', () => {
    const path = state.coverPath;
    hideNowMenu();
    if (path) mediaHooks.openCoverLightbox(path);
  });

  let suppressPlaylistClick = false;
  ui.playlistItems.addEventListener('click', (event) => {
    if (suppressPlaylistClick) {
      suppressPlaylistClick = false;
      return;
    }
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const remove = target.closest<HTMLElement>('[data-remove]');
    if (remove) {
      removeMediaPlaylist(Number(remove.dataset.remove));
      return;
    }
    const button = target.closest<HTMLElement>('[data-playlist]');
    if (!button) return;
    const list = state.mediaPlaylists[Number(button.dataset.playlist)];
    if (!list) return;
    if (list.kind === 'video') void openVideoPlaylist(list.folderPath);
    else if (list.kind === 'image') void hooks.openImageList?.(list.folderPath);
    else void openPlaylist(list.folderPath);
  });
  ui.playlistItems.addEventListener('dragstart', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const grip = target?.closest<HTMLElement>('[data-pl-grip]') || null;
    if (!grip || !event.dataTransfer) {
      event.preventDefault();
      return;
    }
    mediaWindow.__viewerReordering = true;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', grip.dataset.plGrip || '');
  });
  ui.playlistItems.addEventListener('dragover', (event) => {
    if (!mediaWindow.__viewerReordering) return;
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest<HTMLElement>('.pl-row') || null;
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
    if (!mediaWindow.__viewerReordering || !event.dataTransfer) return;
    event.preventDefault();
    event.stopPropagation();
    const from = Number(event.dataTransfer.getData('text/plain'));
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest<HTMLElement>('.pl-row') || null;
    const to = row ? Number(row.dataset.dropTo) : from;
    moveMediaPlaylist(from, to);
    suppressPlaylistClick = true;
  });
  ui.playlistItems.addEventListener('dragend', () => {
    mediaWindow.__viewerReordering = false;
    ui.playlistItems.querySelectorAll('.pl-row').forEach((el) => el.classList.remove('drop-before', 'drop-after'));
    suppressPlaylistClick = true;
    window.setTimeout(() => { suppressPlaylistClick = false; }, 0);
  });
  ui.playlistCards.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const card = target?.closest<HTMLElement>('[data-card]') || null;
    if (!card) return;
    const list = state.mediaPlaylists[Number(card.dataset.card)];
    if (list && list.kind === 'audio') void openPlaylist(list.folderPath);
  });
  ui.pickSongsFolder.addEventListener('click', () => void pickAndImport('audio'));
  ui.refreshPlaylist.addEventListener('click', () => {
    if (state.openFolder) void openPlaylist(state.openFolder);
  });
  ui.trackRows.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const folderBtn = target.closest<HTMLElement>('[data-media-folder]');
    if (folderBtn) {
      const key = folderBtn.dataset.mediaFolder || '';
      if (collapsedMediaFolders.has(key)) collapsedMediaFolders.delete(key);
      else collapsedMediaFolders.add(key);
      renderTrackRows();
      return;
    }
    const row = target.closest<HTMLElement>('[data-track]');
    if (!row) return;
    ui.trackRows.querySelectorAll('.track-row.selected').forEach((el) => el.classList.remove('selected'));
    row.classList.add('selected');
  });
  ui.trackRows.addEventListener('dblclick', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest<HTMLElement>('[data-track]') || null;
    if (!row) return;
    playFromList(Number(row.dataset.track));
  });

  ui.videoCards.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const card = target?.closest<HTMLElement>('[data-video-card]') || null;
    if (!card) return;
    const list = state.mediaPlaylists[Number(card.dataset.videoCard)];
    if (list && list.kind === 'video') void openVideoPlaylist(list.folderPath);
  });
  ui.pickVideosFolder.addEventListener('click', () => void pickAndImport('video'));
  ui.refreshVideoPlaylist.addEventListener('click', () => {
    if (state.videoOpenFolder) void openVideoPlaylist(state.videoOpenFolder);
  });
  ui.videoResumeBar?.addEventListener('click', () => resumeVideoFromPlaylist());
  ui.videoRows.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const folderBtn = target.closest<HTMLElement>('[data-media-folder]');
    if (folderBtn) {
      const key = folderBtn.dataset.mediaFolder || '';
      if (collapsedMediaFolders.has(key)) collapsedMediaFolders.delete(key);
      else collapsedMediaFolders.add(key);
      renderVideoRows();
      return;
    }
    const row = target.closest<HTMLElement>('[data-video-track]');
    if (!row) return;
    ui.videoRows.querySelectorAll('.track-row.selected').forEach((el) => el.classList.remove('selected'));
    row.classList.add('selected');
  });
  ui.videoRows.addEventListener('dblclick', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const row = target?.closest<HTMLElement>('[data-video-track]') || null;
    if (!row) return;
    playVideoFromList(Number(row.dataset.videoTrack));
  });

  ui.prevBtn?.addEventListener('click', () => go(-1));
  bindVideoStageInteractions({ togglePlay, toggleSubtitleReading });
  ui.revealMediaBtn.addEventListener('click', () => {
    const path = mediaMenuPath;
    hideMediaMenu();
    if (path) void revealMedia(path);
  });
  ui.removeMediaPlaylistBtn?.addEventListener('click', () => {
    const index = mediaMenuPlaylistIndex;
    hideMediaMenu();
    if (index >= 0) removeMediaPlaylist(index);
  });

  document.addEventListener('contextmenu', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || target.closest('#mediaMenu')) return;
    const song = target.closest<HTMLElement>('[data-track]');
    if (song && ui.trackRows.contains(song)) {
      const track = state.listingTracks[Number(song.dataset.track)];
      if (!track?.path) return;
      event.preventDefault();
      showMediaMenu(event.clientX, event.clientY, track.path);
      return;
    }
    const videoRow = target.closest<HTMLElement>('[data-video-track]');
    if (videoRow && ui.videoRows.contains(videoRow)) {
      const track = state.videoTracks[Number(videoRow.dataset.videoTrack)];
      if (!track?.path) return;
      event.preventDefault();
      showMediaMenu(event.clientX, event.clientY, track.path);
      return;
    }
    const playlistRow = target.closest<HTMLElement>('[data-pl-index]');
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
    updateProgressTooltip(event.clientX);
  });
  ui.progress.addEventListener('pointerenter', (event) => {
    updateProgressTooltip(event.clientX);
  });
  ui.progress.addEventListener('pointermove', (event) => {
    if (seeking) seekAt(event.clientX);
    updateProgressTooltip(event.clientX);
  });
  ui.progress.addEventListener('pointerleave', () => {
    if (!seeking) hideProgressTooltip();
  });
  const endSeek = (event: PointerEvent): void => {
    seeking = false;
    const rect = ui.progress.getBoundingClientRect();
    const inside = event.clientX >= rect.left && event.clientX <= rect.right
      && event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (!inside) hideProgressTooltip();
  };
  ui.progress.addEventListener('pointerup', endSeek);
  ui.progress.addEventListener('pointercancel', endSeek);

  audio.addEventListener('play', () => {
    if (state.queue.kind === 'audio') state.userPaused = false;
    renderTransport();
  });
  audio.addEventListener('pause', () => {
    if (!ignoreEnded && state.queue.kind === 'audio' && !isSentenceRepeatHolding()) {
      state.userPaused = true;
      rememberAudio();
    }
    renderTransport();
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

  screen.addEventListener('play', () => {
    if (state.queue.kind === 'video') state.userPaused = false;
    renderTransport();
  });
  screen.addEventListener('pause', () => {
    if (!ignoreEnded && state.queue.kind === 'video' && !isSentenceRepeatHolding()) {
      state.userPaused = true;
      rememberVideo();
    }
    renderTransport();
  });
  screen.addEventListener('ended', onEnded);
  screen.addEventListener('loadedmetadata', () => {
    seekPendingVideo();
    noteVideoDuration();
    positionCueLine();
    updateVideoReadingLayout();
    updateTimeLabel(true);
  });
  screen.addEventListener('error', () => {
    if (ignoreEnded || state.queue.kind !== 'video') return;
    removeMissingTrackAndAdvance('video');
  });
}
