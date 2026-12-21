import { t } from './i18n.js';

export const bridge = chrome.webview.hostObjects.bridge;
export const audio = document.getElementById('player');
export const screen = document.getElementById('screen');

const windowParams = new URLSearchParams(window.location.search);
export const isNotepadWindow = windowParams.get('mode') === 'notepad';
export const windowId = windowParams.get('windowId') || 'main';
export const initialWindowRoot = windowParams.get('root') || '';
export const initialWindowNote = windowParams.get('note') || '';
export const initialWindowSidebarSide = windowParams.get('sidebarSide') || '';

export const ui = {
  app: document.getElementById('app'),
  navPictures: document.getElementById('navPictures'),
  navSongs: document.getElementById('navSongs'),
  navVideos: document.getElementById('navVideos'),
  tagSection: document.getElementById('tagSection'),
  addTagBtn: document.getElementById('addTagBtn'),
  tagItems: document.getElementById('tagItems'),
  playlistList: document.getElementById('playlistList'),
  playlistItems: document.getElementById('playlistItems'),
  pickSongsFolder: document.getElementById('pickSongsFolder'),
  pickVideosFolder: document.getElementById('pickVideosFolder'),
  notepadTreeSection: document.getElementById('notepadTreeSection'),
  notepadNewNoteBtn: document.getElementById('notepadNewNoteBtn'),
  notepadNewFolderBtn: document.getElementById('notepadNewFolderBtn'),
  notepadNewAlbumBtn: document.getElementById('notepadNewAlbumBtn'),
  notepadChangeRootBtn: document.getElementById('notepadChangeRootBtn'),
  notepadTreeTitle: document.getElementById('notepadTreeTitle'),
  notepadTree: document.getElementById('notepadTree'),
  notepadTreeMenu: document.getElementById('notepadTreeMenu'),
  npMenuPopout: document.getElementById('npMenuPopout'),
  npMenuPin: document.getElementById('npMenuPin'),
  npMenuNewNote: document.getElementById('npMenuNewNote'),
  npMenuNewFolder: document.getElementById('npMenuNewFolder'),
  npMenuNewAlbum: document.getElementById('npMenuNewAlbum'),
  npMenuCopyPath: document.getElementById('npMenuCopyPath'),
  npMenuReveal: document.getElementById('npMenuReveal'),
  npMenuRename: document.getElementById('npMenuRename'),
  npMenuDelete: document.getElementById('npMenuDelete'),
  viewPictures: document.getElementById('viewPictures'),
  upButton: document.getElementById('upButton'),
  pickPicturesFolder: document.getElementById('pickPicturesFolder'),
  crumbs: document.getElementById('crumbs'),
  tagFilterBar: document.getElementById('tagFilterBar'),
  tagFilterPills: document.getElementById('tagFilterPills'),
  clearTagFilterBtn: document.getElementById('clearTagFilterBtn'),
  pictureScroll: document.getElementById('pictureScroll'),
  pictureGrid: document.getElementById('pictureGrid'),
  pictureStatus: document.getElementById('pictureStatus'),
  folderPrev: document.getElementById('folderPrev'),
  folderNext: document.getElementById('folderNext'),
  lightbox: document.getElementById('lightbox'),
  lightboxStage: document.getElementById('lightboxStage'),
  lightboxImage: document.getElementById('lightboxImage'),
  lightboxClose: document.getElementById('lightboxClose'),
  lightboxZoomToast: document.getElementById('lightboxZoomToast'),
  lightboxZoomPct: document.getElementById('lightboxZoomPct'),
  lightboxZoomOut: document.getElementById('lightboxZoomOut'),
  lightboxZoomIn: document.getElementById('lightboxZoomIn'),
  lightboxZoomReset: document.getElementById('lightboxZoomReset'),
  lightboxNoteSplitter: document.getElementById('lightboxNoteSplitter'),
  lightboxPrev: document.getElementById('lightboxPrev'),
  lightboxNext: document.getElementById('lightboxNext'),
  lightboxNotePane: document.getElementById('lightboxNotePane'),
  lightboxNoteTitle: document.getElementById('lightboxNoteTitle'),
  lightboxNoteStatus: document.getElementById('lightboxNoteStatus'),
  lightboxNoteScroll: document.getElementById('lightboxNoteScroll'),
  lightboxNoteEditor: document.getElementById('lightboxNoteEditor'),
  lightboxNoteTail: document.getElementById('lightboxNoteTail'),
  lightboxNoteToast: document.getElementById('lightboxNoteToast'),
  lyricsNoteToggle: document.getElementById('lyricsNoteToggle'),
  lyricsNotePane: document.getElementById('lyricsNotePane'),
  lyricsNoteScroll: document.getElementById('lyricsNoteScroll'),
  lyricsNoteEditor: document.getElementById('lyricsNoteEditor'),
  lyricsNoteTail: document.getElementById('lyricsNoteTail'),
  lyricsNoteToast: document.getElementById('lyricsNoteToast'),
  viewSongs: document.getElementById('viewSongs'),
  songsScroll: document.getElementById('songsScroll'),
  viewVideos: document.getElementById('viewVideos'),
  videosScroll: document.getElementById('videosScroll'),
  videosHeading: document.getElementById('videosHeading'),
  videosPath: document.getElementById('videosPath'),
  refreshVideoPlaylist: document.getElementById('refreshVideoPlaylist'),
  removeVideoPlaylist: document.getElementById('removeVideoPlaylist'),
  videoDropZone: document.getElementById('videoDropZone'),
  videoCards: document.getElementById('videoCards'),
  videosStatus: document.getElementById('videosStatus'),
  videoWrap: document.getElementById('videoWrap'),
  videoRows: document.getElementById('videoRows'),
  videoStage: document.getElementById('videoStage'),
  videoFrame: document.getElementById('videoFrame'),
  videoPark: document.getElementById('videoPark'),
  cueLine: document.getElementById('cueLine'),
  songsHeading: document.getElementById('songsHeading'),
  songsPath: document.getElementById('songsPath'),
  refreshPlaylist: document.getElementById('refreshPlaylist'),
  removePlaylist: document.getElementById('removePlaylist'),
  dropZone: document.getElementById('dropZone'),
  playlistCards: document.getElementById('playlistCards'),
  songsStatus: document.getElementById('songsStatus'),
  trackWrap: document.getElementById('trackWrap'),
  trackRows: document.getElementById('trackRows'),
  viewLyrics: document.getElementById('viewLyrics'),
  lyricsBg: document.getElementById('lyricsBg'),
  lyricsEmpty: document.getElementById('lyricsEmpty'),
  stageCollapseBtn: document.getElementById('stageCollapseBtn'),
  lyricsTrBtn: document.getElementById('lyricsTrBtn'),
  subReadBtn: document.getElementById('subReadBtn'),
  lyricsScroll: document.getElementById('lyricsScroll'),
  lyricsMeta: document.getElementById('lyricsMeta'),
  lyricsBody: document.getElementById('lyricsBody'),
  now: document.getElementById('now'),
  bottomBar: document.getElementById('bottomBar'),
  bottomControls: document.getElementById('bottomControls'),
  bottomLyrics: document.getElementById('bottomLyrics'),
  bottomLyricsPlayBtn: document.getElementById('bottomLyricsPlayBtn'),
  bottomLyricsNextBtn: document.getElementById('bottomLyricsNextBtn'),
  bottomLyricsMain: document.getElementById('bottomLyricsMain'),
  bottomLyricsSub: document.getElementById('bottomLyricsSub'),
  bottomLyricsVolume: document.getElementById('bottomLyricsVolume'),
  bottomLyricsVolumePopover: document.getElementById('bottomLyricsVolumePopover'),
  bottomLyricsVolumeTrack: document.getElementById('bottomLyricsVolumeTrack'),
  bottomLyricsVolumeFill: document.getElementById('bottomLyricsVolumeFill'),
  bottomLyricsVolumeThumb: document.getElementById('bottomLyricsVolumeThumb'),
  bottomLyricsVolumePct: document.getElementById('bottomLyricsVolumePct'),
  bottomLyricsMuteBtn: document.getElementById('bottomLyricsMuteBtn'),
  bottomLyricsCoverBtn: document.getElementById('bottomLyricsCoverBtn'),
  bottomLyricsCoverImg: document.getElementById('bottomLyricsCoverImg'),
  bottomLyricsCoverPh: document.getElementById('bottomLyricsCoverPh'),
  bottomMenu: document.getElementById('bottomMenu'),
  bottomModeControlsBtn: document.getElementById('bottomModeControlsBtn'),
  bottomModeLyricsBtn: document.getElementById('bottomModeLyricsBtn'),
  progress: document.getElementById('progress'),
  progressPlayed: document.getElementById('progressPlayed'),
  coverImg: document.getElementById('coverImg'),
  coverPh: document.getElementById('coverPh'),
  nowTitle: document.getElementById('nowTitle'),
  nowSub: document.getElementById('nowSub'),
  prevBtn: document.getElementById('prevBtn'),
  playBtn: document.getElementById('playBtn'),
  nextBtn: document.getElementById('nextBtn'),
  modeBtn: document.getElementById('modeBtn'),
  subBtn: document.getElementById('subBtn'),
  subMenu: document.getElementById('subMenu'),
  muteBtn: document.getElementById('muteBtn'),
  volumeWrap: document.getElementById('volumeWrap'),
  volumeTip: document.getElementById('volumeTip'),
  volume: document.getElementById('volume'),
  mediaMenu: document.getElementById('mediaMenu'),
  revealMediaBtn: document.getElementById('revealMediaBtn'),
  removeMediaPlaylistBtn: document.getElementById('removeMediaPlaylistBtn'),
  nowMenu: document.getElementById('nowMenu'),
  viewCoverBtn: document.getElementById('viewCoverBtn'),
  copyMenu: document.getElementById('copyMenu'),
  copyTextBtn: document.getElementById('copyTextBtn'),
  dictMenu: document.getElementById('dictMenu'),
  wordCard: document.getElementById('wordCard'),
  wordCardBody: document.getElementById('wordCardBody'),
  wordCardClose: document.getElementById('wordCardClose'),
  imageMenu: document.getElementById('imageMenu'),
  addImageNoteBtn: document.getElementById('addImageNoteBtn'),
  newFolderBtn: document.getElementById('newFolderBtn'),
  renameFolderBtn: document.getElementById('renameFolderBtn'),
  revealInFolderBtn: document.getElementById('revealInFolderBtn'),
  copyImageBtn: document.getElementById('copyImageBtn'),
  cutImageBtn: document.getElementById('cutImageBtn'),
  pasteImageBtn: document.getElementById('pasteImageBtn'),
  deleteImageBtn: document.getElementById('deleteImageBtn'),
  imageTagMenu: document.getElementById('imageTagMenu'),
  inputModal: document.getElementById('inputModal'),
  inputModalForm: document.getElementById('inputModalForm'),
  inputModalTitle: document.getElementById('inputModalTitle'),
  inputModalField: document.getElementById('inputModalField'),
  inputModalError: document.getElementById('inputModalError'),
  inputModalCancel: document.getElementById('inputModalCancel'),
  inputModalOk: document.getElementById('inputModalOk'),
  viewNotepad: document.getElementById('viewNotepad'),
  notepadTitle: document.getElementById('notepadTitle'),
  notepadStatus: document.getElementById('notepadStatus'),
  notepadSetup: document.getElementById('notepadSetup'),
  notepadLinkFolderBtn: document.getElementById('notepadLinkFolderBtn'),
  notepadEmptyPick: document.getElementById('notepadEmptyPick'),
  notepadQuickCreateBtn: document.getElementById('notepadQuickCreateBtn'),
  notepadScroll: document.getElementById('notepadScroll'),
  notepadEditor: document.getElementById('notepadEditor'),
  notepadTail: document.getElementById('notepadTail'),
  notepadToast: document.getElementById('notepadToast')
};

export const playIcon = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>';
export const pauseIcon = '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M6 5h4v14H6zm8 0h4v14h-4z"/></svg>';
export const folderSvg = '<svg viewBox="0 0 24 24" width="36" height="36" aria-hidden="true"><path fill="#B9A89E" d="M3.5 7.2A2.2 2.2 0 0 1 5.7 5h3.2l1.7 1.8h7.7a2.2 2.2 0 0 1 2.2 2.2v8.3a2.2 2.2 0 0 1-2.2 2.2H5.7a2.2 2.2 0 0 1-2.2-2.2V7.2z"/></svg>';
export const modeOrder = ['sequential', 'shuffle', 'single'];
export function modeLabel(mode) {
  if (mode === 'shuffle') return t('media.modeShuffle');
  if (mode === 'single') return t('media.modeSingle');
  return t('media.modeSequential');
}

export function emptyQueue() {
  return { kind: '', folderPath: null, tracks: [], index: -1, shuffle: [], shufflePos: 0 };
}

export const state = {
  view: 'pictures',
  browse: 'pictures',
  volume: 0.8,
  muted: false,
  playMode: 'sequential',
  showTranslation: true,
  lastPictureDirectory: '',
  notepadRootDirectory: '',
  notepadLastNotePath: '',
  notepadExpandedFolders: [],
  notepadPinnedNotes: {},
  notepadOpenTabs: [],
  bottomBarMode: 'controls',
  sidebarSide: 'left',
  sidebarHidden: false,
  defaultImageScale: 1,
  imageListStates: {},
  mediaPlaylists: [],
  enabledDictionaries: [],
  dictCatalog: [],
  dictBuilding: [],
  dictError: '',
  dictReady: false,
  dictLoading: false,
  speechVoices: [],
  speechVoiceId: '',
  speechWarning: '',
  tags: [],
  tagAssignments: {},
  activeTagIds: [],
  albumPath: '',
  imageListPath: '',
  picturesDir: '',
  dir: null,
  entries: [],
  selectedIndex: -1,
  picked: [],
  anchor: -1,
  selectedImage: '',
  lightbox: false,
  lightboxMode: 'gallery',
  openFolder: null,
  listingFolder: '',
  listingTracks: [],
  listingMissing: false,
  listingDenied: false,
  queue: emptyQueue(),
  liveKind: '',
  livePath: '',
  lastMediaKind: '',
  audioArmed: false,
  audioFolder: '',
  audioResume: null,
  videoArmed: false,
  videoFolder: '',
  videoResume: null,
  videoOpenFolder: null,
  videoListingFolder: '',
  videoTracks: [],
  videoMissing: false,
  videoDenied: false,
  subtitleTracks: [],
  subtitleChoice: null,
  secondarySubtitleChoice: null,
  activeCues: [],
  secondaryCues: [],
  subtitleReading: false,
  coverPath: '',
  lyricsParsed: null,
  activeLyric: -1,
  lyricsBgKey: '',
  lyricsBgUrl: '',
  lyricsBgReady: false
};

export const coverCache = new Map();

export const hooks = {
  renderSidebar: () => {},
  showView: () => {},
  hideAllMenus: () => {},
  toggleStage: () => {},
  openCoverLightbox: () => {},
  exitSubtitleReading: () => {},
  positionCueLine: () => {},
  openNoteByPath: async () => {},
  markActiveAlbumInTree: () => {},
  syncNoteTabs: () => {}
};

let saveTimer = 0;
let settingsReady = false;

export function markSettingsReady() {
  settingsReady = true;
}

export function activeMedia() {
  return state.queue.kind === 'video' ? screen : audio;
}

export function currentTrack() {
  if (state.queue.index < 0) return null;
  return state.queue.tracks[state.queue.index] || null;
}

export function videoPictureOpen() {
  return state.view === 'lyrics' && state.queue.kind === 'video' && !!currentTrack() && !state.subtitleReading;
}

export function pageView() {
  return state.view === 'lyrics' ? state.browse : state.view;
}

export function fileTitle(path) {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function relativeDir(folder, file) {
  if (!folder || !file) return '';
  const root = normPath(folder);
  const full = normPath(file);
  if (!full.startsWith(root)) return '';
  const rest = String(file).slice(String(folder).replace(/[\\/]+$/, '').length).replace(/^[\\/]/, '');
  const index = Math.max(rest.lastIndexOf('\\'), rest.lastIndexOf('/'));
  return index < 0 ? '' : rest.slice(0, index).replace(/\\/g, '/');
}

export function samePath(a, b) {
  if (!a || !b) return false;
  return normPath(a) === normPath(b);
}

export function normPath(path) {
  return String(path).replace(/[\\/]+$/, '').toLowerCase();
}

export function baseName(path) {
  const trimmed = String(path || '').replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  return (index >= 0 ? trimmed.slice(index + 1) : trimmed) || trimmed;
}

export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[ch]));
}

export function mediaUrl(path) {
  return 'https://media.local/f/' + encodeURIComponent(path);
}

export function thumbUrl(path) {
  return 'https://media.local/t/480/' + encodeURIComponent(path);
}

export function formatClock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) seconds = 0;
  const whole = Math.floor(seconds + 1e-6);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const remain = whole % 60;
  if (hours > 0) return hours + ':' + String(minutes).padStart(2, '0') + ':' + String(remain).padStart(2, '0');
  return minutes + ':' + String(remain).padStart(2, '0');
}

export function formatDuration(ms) {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
  return formatClock(ms / 1000);
}

export function formatLyricStamp(seconds) {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const minutes = Math.floor(total / 60);
  const remain = total % 60;
  return String(minutes).padStart(2, '0') + ':' + String(remain).padStart(2, '0');
}

export function positionPopup(el, x, y) {
  el.hidden = false;
  el.style.left = '0px';
  el.style.top = '0px';
  const rect = el.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  el.style.left = Math.max(4, left) + 'px';
  el.style.top = Math.max(4, top) + 'px';
}

export function payload() {
  if (isNotepadWindow) {
    return {
      notepadExpandedFolders: state.notepadExpandedFolders,
      notepadPinnedNotes: state.notepadPinnedNotes
    };
  }
  return {
    volume: state.volume,
    muted: state.muted,
    playMode: state.playMode,
    showTranslation: state.showTranslation,
    lastPictureDirectory: state.lastPictureDirectory,
    notepadRootDirectory: state.notepadRootDirectory,
    notepadLastNotePath: state.notepadLastNotePath,
    notepadExpandedFolders: state.notepadExpandedFolders,
    notepadPinnedNotes: state.notepadPinnedNotes,
    notepadOpenTabs: state.notepadOpenTabs,
    bottomBarMode: state.bottomBarMode,
    sidebarSide: state.sidebarSide,
    sidebarHidden: state.sidebarHidden,
    defaultImageScale: state.defaultImageScale,
    imageListStates: state.imageListStates,
    mediaPlaylists: state.mediaPlaylists.map((list) => ({
      name: list.name,
      folderPath: list.folderPath,
      kind: list.kind === 'video' || list.kind === 'image' ? list.kind : 'audio'
    })),
    enabledDictionaries: state.enabledDictionaries,
    speechVoiceId: state.speechVoiceId,
    lastMediaKind: state.lastMediaKind,
    audioResume: state.audioResume,
    videoResume: state.videoResume
  };
}

export function scheduleSave() {
  if (!settingsReady) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNow, 180);
}

export async function saveNow() {
  if (!settingsReady) return;
  clearTimeout(saveTimer);
  try {
    await bridge.saveSettings(JSON.stringify(payload()));
  } catch {
    // The next change tries again.
  }
}

function readMediaPlaylists(settings) {
  const seen = new Set();
  const lists = [];
  const push = (item, fallbackKind) => {
    if (!item || !item.folderPath) return;
    const rawKind = item.kind || fallbackKind;
    const kind = rawKind === 'video' || rawKind === 'image' ? rawKind : 'audio';
    const key = kind + '\n' + normPath(item.folderPath);
    if (seen.has(key)) return;
    seen.add(key);
    lists.push({
      name: item.name || baseName(item.folderPath),
      folderPath: item.folderPath,
      kind
    });
  };
  if (Array.isArray(settings.mediaPlaylists)) {
    settings.mediaPlaylists.forEach((item) => push(item));
    return lists;
  }
  if (Array.isArray(settings.playlists)) settings.playlists.forEach((item) => push(item, 'audio'));
  if (Array.isArray(settings.videoPlaylists)) settings.videoPlaylists.forEach((item) => push(item, 'video'));
  return lists;
}

export function applySettings(settings) {
  const volume = typeof settings.volume === 'number' && Number.isFinite(settings.volume) ? settings.volume : 0.8;
  state.volume = Math.min(1, Math.max(0, volume));
  state.muted = settings.muted === true;
  state.playMode = modeOrder.includes(settings.playMode) ? settings.playMode : 'sequential';
  state.showTranslation = settings.showTranslation !== false;
  state.lastPictureDirectory = settings.lastPictureDirectory || '';
  state.notepadRootDirectory = settings.notepadRootDirectory || '';
  state.notepadLastNotePath = settings.notepadLastNotePath || '';
  state.notepadExpandedFolders = Array.isArray(settings.notepadExpandedFolders)
    ? [...new Set(settings.notepadExpandedFolders.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim()))]
    : [];
  const rawPinned = settings.notepadPinnedNotes && typeof settings.notepadPinnedNotes === 'object' && !Array.isArray(settings.notepadPinnedNotes)
    ? settings.notepadPinnedNotes
    : {};
  const cleanPinned = {};
  for (const [k, v] of Object.entries(rawPinned)) {
    if (typeof k === 'string' && k.trim() && Array.isArray(v)) {
      const items = [...new Set(v.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim()))];
      if (items.length > 0) cleanPinned[k.trim()] = items;
    }
  }
  state.notepadPinnedNotes = cleanPinned;
  state.notepadOpenTabs = Array.isArray(settings.notepadOpenTabs)
    ? [...new Set(settings.notepadOpenTabs.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim()))]
    : [];
  state.bottomBarMode = settings.bottomBarMode === 'lyrics' ? 'lyrics' : 'controls';
  state.sidebarSide = isNotepadWindow
    ? (initialWindowSidebarSide === 'right' ? 'right' : (settings.sidebarSide === 'right' ? 'right' : 'left'))
    : (settings.sidebarSide === 'right' ? 'right' : 'left');
  state.sidebarHidden = isNotepadWindow ? false : settings.sidebarHidden === true;
  const rawScale = typeof settings.defaultImageScale === 'number' && Number.isFinite(settings.defaultImageScale)
    ? Math.round(settings.defaultImageScale * 10) / 10
    : 1;
  state.defaultImageScale = [1, 1.1, 1.2, 1.3].includes(rawScale) ? rawScale : 1;
  const rawImageListStates = settings.imageListStates && typeof settings.imageListStates === 'object' && !Array.isArray(settings.imageListStates)
    ? settings.imageListStates
    : {};
  const cleanImageListStates = {};
  for (const [k, v] of Object.entries(rawImageListStates)) {
    if (!k || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    const key = normPath(k);
    if (!key) continue;
    cleanImageListStates[key] = {
      rootPath: typeof v.rootPath === 'string' ? v.rootPath : '',
      currentDir: typeof v.currentDir === 'string' ? v.currentDir : '',
      selectedImage: typeof v.selectedImage === 'string' ? v.selectedImage : '',
      lightbox: v.lightbox === true
    };
  }
  state.imageListStates = cleanImageListStates;
  if (ui.app) {
    ui.app.classList.toggle('sidebar-right', state.sidebarSide === 'right');
    ui.app.classList.toggle('sidebar-hidden', state.sidebarHidden);
  }
  if (isNotepadWindow) {
    if (initialWindowRoot) state.notepadRootDirectory = initialWindowRoot;
    state.notepadOpenTabs = initialWindowNote ? [initialWindowNote] : [];
    state.notepadLastNotePath = initialWindowNote && !/\.photo-album$/i.test(initialWindowNote) ? initialWindowNote : '';
  }
  state.mediaPlaylists = readMediaPlaylists(settings);
  state.enabledDictionaries = Array.isArray(settings.enabledDictionaries)
    ? [...new Set(settings.enabledDictionaries.filter((id) => typeof id === 'string' && id.trim()).map((id) => id.trim()))]
    : [];
  state.speechVoiceId = typeof settings.speechVoiceId === 'string' ? settings.speechVoiceId : '';

  const audioSaved = settings.audioResume;
  state.audioResume = audioSaved && audioSaved.path ? {
    path: audioSaved.path,
    folderPath: audioSaved.folderPath || '',
    positionMs: typeof audioSaved.positionMs === 'number' && audioSaved.positionMs > 0 ? audioSaved.positionMs : 0
  } : null;

  const videoSaved = settings.videoResume;
  state.videoResume = videoSaved && videoSaved.path ? {
    path: videoSaved.path,
    folderPath: videoSaved.folderPath || '',
    positionMs: typeof videoSaved.positionMs === 'number' && videoSaved.positionMs > 0 ? videoSaved.positionMs : 0,
    subtitleKey: videoSaved.subtitleKey == null ? null : String(videoSaved.subtitleKey),
    secondarySubtitleKey: videoSaved.secondarySubtitleKey == null ? null : String(videoSaved.secondarySubtitleKey)
  } : null;

  if (settings.lastMediaKind === 'audio' || settings.lastMediaKind === 'video') {
    state.lastMediaKind = settings.lastMediaKind;
  } else if (state.videoResume) {
    state.lastMediaKind = 'video';
  } else if (state.audioResume) {
    state.lastMediaKind = 'audio';
  } else {
    state.lastMediaKind = '';
  }

  applyVolume();
  ui.modeBtn.textContent = modeLabel(state.playMode);
}

export function applyVolume() {
  const level = state.muted ? 0 : state.volume;
  audio.volume = level;
  screen.volume = level;
  const pct = Math.round(state.volume * 100);
  const displayPct = state.muted ? 0 : pct;
  ui.volume.value = String(pct);
  if (ui.volumeTip) {
    const ratio = pct / 100;
    ui.volumeTip.textContent = pct + '%';
    ui.volumeTip.style.left = 'calc(' + (ratio * 100) + '% + ' + ((0.5 - ratio) * 16) + 'px)';
  }
  const label = state.muted ? t('media.unmute') : t('media.mute');
  for (const btn of [ui.muteBtn, ui.bottomLyricsMuteBtn]) {
    if (!btn) continue;
    btn.classList.toggle('muted', state.muted);
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }
  if (ui.bottomLyricsVolumeFill) ui.bottomLyricsVolumeFill.style.height = displayPct + '%';
  if (ui.bottomLyricsVolumeThumb) ui.bottomLyricsVolumeThumb.style.bottom = displayPct + '%';
  if (ui.bottomLyricsVolumePct) ui.bottomLyricsVolumePct.textContent = displayPct + '%';
  if (ui.bottomLyricsVolumeTrack) ui.bottomLyricsVolumeTrack.setAttribute('aria-valuenow', String(displayPct));
}
