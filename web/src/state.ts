import { t } from './i18n.js';
import { iconSvg } from './icons.js';
import { rawBridge } from './bridge.js';
import { normalizeDictConfigs } from '../vendor/dict/index.js';
import type { MediaTrackMeta } from './types/bridge.js';
import type {
  AppHooks,
  AppState,
  BrowseKind,
  ImageListState,
  MediaPlaylistEntry,
  MediaQueue,
  MediaResumeState,
  PlayMode
} from './types/state.js';

export const bridge = rawBridge;
export const audio = document.getElementById('player') as HTMLAudioElement;
export const screen = document.getElementById('screen') as HTMLVideoElement;

const windowParams = new URLSearchParams(window.location.search);
export const isNotepadWindow = windowParams.get('mode') === 'notepad';
export const windowId = windowParams.get('windowId') || 'main';
export const initialWindowRoot = windowParams.get('root') || '';
export const initialWindowNote = windowParams.get('note') || '';
export const initialWindowTabs = windowParams.getAll('tab').filter(Boolean);
export const initialWindowSidebarSide = windowParams.get('sidebarSide') || '';
export const initialWindowSidebarHidden = windowParams.get('sidebarHidden') === '1';

function byId<T extends HTMLElement = HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

export const ui = {
  app: byId('app'),
  sidebarSplitter: byId('sidebarSplitter'),
  sideScroll: byId('sideScroll'),
  navPictures: byId<HTMLButtonElement>('navPictures'),
  navSongs: byId<HTMLButtonElement>('navSongs'),
  navVideos: byId<HTMLButtonElement>('navVideos'),
  tagSection: byId('tagSection'),
  addTagBtn: byId<HTMLButtonElement>('addTagBtn'),
  tagItems: byId('tagItems'),
  playlistList: byId('playlistList'),
  playlistItems: byId('playlistItems'),
  pickSongsFolder: byId<HTMLButtonElement>('pickSongsFolder'),
  pickVideosFolder: byId<HTMLButtonElement>('pickVideosFolder'),
  notepadTreeSection: byId('notepadTreeSection'),
  notepadRootRow: byId('notepadRootRow'),
  notepadLocateBtn: byId<HTMLButtonElement>('notepadLocateBtn'),
  notepadChangeRootBtn: byId<HTMLButtonElement>('notepadChangeRootBtn'),
  notepadTreeTitle: byId('notepadTreeTitle'),
  notepadTree: byId('notepadTree'),
  notepadTagSection: byId('notepadTagSection'),
  notepadAddTagBtn: byId<HTMLButtonElement>('notepadAddTagBtn'),
  notepadTagItems: byId('notepadTagItems'),
  viewPictures: byId('viewPictures'),
  upButton: byId<HTMLButtonElement>('upButton'),
  pickPicturesFolder: byId<HTMLButtonElement>('pickPicturesFolder'),
  crumbs: byId('crumbs'),
  tagFilterBar: byId('tagFilterBar'),
  tagFilterPills: byId('tagFilterPills'),
  clearTagFilterBtn: byId<HTMLButtonElement>('clearTagFilterBtn'),
  pictureScroll: byId('pictureScroll'),
  pictureGrid: byId('pictureGrid'),
  pictureStatus: byId('pictureStatus'),
  folderPrev: byId<HTMLButtonElement>('folderPrev'),
  folderNext: byId<HTMLButtonElement>('folderNext'),
  lightbox: byId('lightbox'),
  lightboxStage: byId('lightboxStage'),
  lightboxImage: byId<HTMLImageElement>('lightboxImage'),
  lightboxClose: byId<HTMLButtonElement>('lightboxClose'),
  lightboxZoomToast: byId('lightboxZoomToast'),
  lightboxZoomPct: byId('lightboxZoomPct'),
  lightboxZoomOut: byId<HTMLButtonElement>('lightboxZoomOut'),
  lightboxZoomIn: byId<HTMLButtonElement>('lightboxZoomIn'),
  lightboxZoomReset: byId<HTMLButtonElement>('lightboxZoomReset'),
  lightboxNoteSplitter: byId('lightboxNoteSplitter'),
  lightboxPrev: byId<HTMLButtonElement>('lightboxPrev'),
  lightboxNext: byId<HTMLButtonElement>('lightboxNext'),
  lightboxNotePane: byId('lightboxNotePane'),
  lightboxNoteTitle: byId('lightboxNoteTitle'),
  lightboxNoteStatus: byId('lightboxNoteStatus'),
  lightboxNoteScroll: byId('lightboxNoteScroll'),
  lightboxNoteEditor: byId('lightboxNoteEditor'),
  lightboxNoteTail: byId('lightboxNoteTail'),
  lightboxNoteToast: byId('lightboxNoteToast'),
  lyricsNoteToggle: byId<HTMLButtonElement>('lyricsNoteToggle'),
  lyricsNotePane: byId('lyricsNotePane'),
  lyricsNoteScroll: byId('lyricsNoteScroll'),
  lyricsNoteEditor: byId('lyricsNoteEditor'),
  lyricsNoteTail: byId('lyricsNoteTail'),
  lyricsNoteToast: byId('lyricsNoteToast'),
  viewSongs: byId('viewSongs'),
  songsScroll: byId('songsScroll'),
  viewVideos: byId('viewVideos'),
  videosScroll: byId('videosScroll'),
  videosHeading: byId('videosHeading'),
  videosPath: byId('videosPath'),
  refreshVideoPlaylist: byId<HTMLButtonElement>('refreshVideoPlaylist'),
  removeVideoPlaylist: byId<HTMLButtonElement>('removeVideoPlaylist'),
  videoDropZone: byId('videoDropZone'),
  videoCards: byId('videoCards'),
  videosStatus: byId('videosStatus'),
  videoWrap: byId('videoWrap'),
  videoResumeBar: byId('videoResumeBar'),
  videoResumeTitle: byId('videoResumeTitle'),
  videoResumeMeta: byId('videoResumeMeta'),
  videoRows: byId('videoRows'),
  videoStage: byId('videoStage'),
  videoFrame: byId('videoFrame'),
  videoPark: byId('videoPark'),
  cueLine: byId('cueLine'),
  songsHeading: byId('songsHeading'),
  songsPath: byId('songsPath'),
  refreshPlaylist: byId<HTMLButtonElement>('refreshPlaylist'),
  removePlaylist: byId<HTMLButtonElement>('removePlaylist'),
  dropZone: byId('dropZone'),
  playlistCards: byId('playlistCards'),
  songsStatus: byId('songsStatus'),
  trackWrap: byId('trackWrap'),
  trackRows: byId('trackRows'),
  viewLyrics: byId('viewLyrics'),
  lyricsBg: byId<HTMLImageElement>('lyricsBg'),
  lyricsEmpty: byId('lyricsEmpty'),
  stageCollapseBtn: byId<HTMLButtonElement>('stageCollapseBtn'),
  lyricsTrBtn: byId<HTMLButtonElement>('lyricsTrBtn'),
  subReadBtn: byId<HTMLButtonElement>('subReadBtn'),
  lyricsScroll: byId('lyricsScroll'),
  lyricsMeta: byId('lyricsMeta'),
  lyricsBody: byId('lyricsBody'),
  lyricsDebugClock: byId('lyricsDebugClock'),
  repeatFloat: byId('repeatFloat'),
  repeatFloatProgress: byId('repeatFloatProgress'),
  repeatCountVal: byId('repeatCountVal'),
  repeatCountDec: byId<HTMLButtonElement>('repeatCountDec'),
  repeatCountInc: byId<HTMLButtonElement>('repeatCountInc'),
  repeatSpanVal: byId('repeatSpanVal'),
  repeatSpanDec: byId<HTMLButtonElement>('repeatSpanDec'),
  repeatSpanInc: byId<HTMLButtonElement>('repeatSpanInc'),
  repeatPauseVal: byId('repeatPauseVal'),
  repeatPauseDec: byId<HTMLButtonElement>('repeatPauseDec'),
  repeatPauseInc: byId<HTMLButtonElement>('repeatPauseInc'),
  repeatFloatClose: byId<HTMLButtonElement>('repeatFloatClose'),
  bottomBar: byId('bottomBar'),
  bottomBarToggle: byId<HTMLButtonElement>('bottomBarToggle'),
  bottomTime: byId('bottomTime'),
  modeBtn: byId<HTMLButtonElement>('modeBtn'),
  stopBtn: byId<HTMLButtonElement>('stopBtn'),
  sentenceRepeatBtn: byId<HTMLButtonElement>('sentenceRepeatBtn'),
  bottomLyrics: byId('bottomLyrics'),
  bottomLyricsText: byId('bottomLyricsText'),
  bottomLyricsPlayBtn: byId<HTMLButtonElement>('bottomLyricsPlayBtn'),
  bottomLyricsNextBtn: byId<HTMLButtonElement>('bottomLyricsNextBtn'),
  bottomLyricsMain: byId('bottomLyricsMain'),
  bottomLyricsSub: byId('bottomLyricsSub'),
  videoMiniPlaylist: byId('videoMiniPlaylist'),
  videoMiniPlaylistFolder: byId('videoMiniPlaylistFolder'),
  videoMiniPlaylistCount: byId('videoMiniPlaylistCount'),
  videoMiniPlaylistList: byId('videoMiniPlaylistList'),
  bottomLyricsVolume: byId('bottomLyricsVolume'),
  bottomLyricsVolumePopover: byId('bottomLyricsVolumePopover'),
  bottomLyricsVolumeTrack: byId('bottomLyricsVolumeTrack'),
  bottomLyricsVolumeFill: byId('bottomLyricsVolumeFill'),
  bottomLyricsVolumeThumb: byId('bottomLyricsVolumeThumb'),
  bottomLyricsVolumePct: byId('bottomLyricsVolumePct'),
  bottomLyricsMuteBtn: byId<HTMLButtonElement>('bottomLyricsMuteBtn'),
  bottomLyricsCoverBtn: byId<HTMLButtonElement>('bottomLyricsCoverBtn'),
  bottomLyricsCoverImg: byId<HTMLImageElement>('bottomLyricsCoverImg'),
  bottomLyricsCoverPh: byId('bottomLyricsCoverPh'),
  progress: byId('progress'),
  progressPlayed: byId('progressPlayed'),
  progressTooltip: byId('progressTooltip'),
  prevBtn: byId<HTMLButtonElement>('prevBtn'),
  subBtn: byId<HTMLButtonElement>('subBtn'),
  subMenu: byId('subMenu'),
  mediaMenu: byId('mediaMenu'),
  revealMediaBtn: byId<HTMLButtonElement>('revealMediaBtn'),
  removeMediaPlaylistBtn: byId<HTMLButtonElement>('removeMediaPlaylistBtn'),
  nowMenu: byId('nowMenu'),
  viewCoverBtn: byId<HTMLButtonElement>('viewCoverBtn'),
  copyMenu: byId('copyMenu'),
  copyTextBtn: byId<HTMLButtonElement>('copyTextBtn'),
  dictMenu: byId('dictMenu'),
  wordCard: byId('wordCard'),
  wordCardBody: byId('wordCardBody'),
  wordCardClose: byId<HTMLButtonElement>('wordCardClose'),
  imageMenu: byId('imageMenu'),
  addImageNoteBtn: byId<HTMLButtonElement>('addImageNoteBtn'),
  newFolderBtn: byId<HTMLButtonElement>('newFolderBtn'),
  renameFolderBtn: byId<HTMLButtonElement>('renameFolderBtn'),
  revealInFolderBtn: byId<HTMLButtonElement>('revealInFolderBtn'),
  copyImageBtn: byId<HTMLButtonElement>('copyImageBtn'),
  cutImageBtn: byId<HTMLButtonElement>('cutImageBtn'),
  pasteImageBtn: byId<HTMLButtonElement>('pasteImageBtn'),
  deleteImageBtn: byId<HTMLButtonElement>('deleteImageBtn'),
  imageTagMenu: byId('imageTagMenu'),
  inputModal: byId('inputModal'),
  inputModalForm: byId<HTMLFormElement>('inputModalForm'),
  inputModalTitle: byId('inputModalTitle'),
  inputModalField: byId<HTMLInputElement>('inputModalField'),
  inputModalError: byId('inputModalError'),
  inputModalCancel: byId<HTMLButtonElement>('inputModalCancel'),
  inputModalOk: byId<HTMLButtonElement>('inputModalOk'),
  viewNotepad: byId('viewNotepad'),
  notepadPanes: byId('notepadPanes'),
  notepadPrimaryPane: byId('notepadPrimaryPane'),
  notepadPaneSplitter: byId('notepadPaneSplitter'),
  notepadSecondaryPane: byId('notepadSecondaryPane'),
  notepadTitle: byId<HTMLInputElement>('notepadTitle'),
  notepadStatus: byId('notepadStatus'),
  notepadTitleRight: byId<HTMLInputElement>('notepadTitleRight'),
  notepadStatusRight: byId('notepadStatusRight'),
  notepadUnlinkBtn: byId<HTMLButtonElement>('notepadUnlinkBtn'),
  notepadSetup: byId('notepadSetup'),
  notepadLinkFolderBtn: byId<HTMLButtonElement>('notepadLinkFolderBtn'),
  notepadScroll: byId('notepadScroll'),
  notepadEditor: byId('notepadEditor'),
  notepadTail: byId('notepadTail'),
  notepadScrollRight: byId('notepadScrollRight'),
  notepadEditorRight: byId('notepadEditorRight'),
  notepadTailRight: byId('notepadTailRight'),
  notepadToast: byId('notepadToast')
};

export const playIcon = iconSvg('play', 18);
export const pauseIcon = iconSvg('pause', 18);
export const folderSvg = iconSvg('folder-solid', 36);
export const modeOrder: readonly PlayMode[] = ['sequential', 'shuffle', 'single'];

export function modeLabel(mode: PlayMode | string): string {
  if (mode === 'shuffle') return t('media.modeShuffle');
  if (mode === 'single') return t('media.modeSingle');
  return t('media.modeSequential');
}

export function emptyQueue(): MediaQueue {
  return { kind: '', folderPath: null, tracks: [], index: -1, shuffle: [], shufflePos: 0 };
}

export const state: AppState = {
  view: 'pictures',
  browse: 'pictures',
  volume: 0.8,
  muted: false,
  userPaused: true,
  playMode: 'sequential',
  showTranslation: true,
  lastPictureDirectory: '',
  notepadRootDirectory: '',
  notepadLastNotePath: '',
  quickNoteFolder: '',
  notepadExpandedFolders: [],
  notepadPinnedNotes: {},
  notepadOpenTabs: [],
  lastActiveTab: '',
  bottomBarHidden: false,
  sentenceRepeatCount: 3,
  sentenceRepeatSpan: 1,
  sentenceRepeatPauseSec: 1.5,
  subtitleReadingClarity: 30,
  videoSubtitleBelow: false,
  sidebarSide: 'left',
  sidebarHidden: false,
  sidebarWidth: 220,
  notepadSplitRatio: 0.5,
  defaultImageScale: 1,
  debugMode: false,
  contextMenuLayouts: {},
  imageListStates: {},
  mediaPlaylists: [],
  enabledDictionaries: [],
  dictionaryConfigs: {},
  dictCatalog: [],
  dictBuilding: [],
  dictError: '',
  dictMissingDefaults: 0,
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
  videoResumes: {},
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

export const coverCache = new Map<string, string>();

export const hooks: AppHooks = {
  renderSidebar: () => {},
  showView: () => {},
  hideAllMenus: () => {},
  toggleStage: () => {},
  togglePlay: () => {},
  openCoverLightbox: () => {},
  exitSubtitleReading: () => {},
  positionCueLine: () => {},
  openNoteByPath: async () => {},
  markActiveAlbumInTree: () => {},
  syncNoteTabs: () => {}
};

let saveTimer = 0;
let settingsReady = false;

export function markSettingsReady(): void {
  settingsReady = true;
}

export function activeMedia(): HTMLMediaElement {
  return state.queue.kind === 'video' ? screen : audio;
}

export function currentTrack(): MediaTrackMeta | null {
  if (state.queue.index < 0) return null;
  return state.queue.tracks[state.queue.index] || null;
}

export function videoPictureOpen(): boolean {
  return state.view === 'lyrics' && state.queue.kind === 'video' && !!currentTrack() && !state.subtitleReading;
}

export function pageView(): BrowseKind | 'notepad' {
  return state.view === 'lyrics' ? state.browse : state.view;
}

export function fileTitle(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

export function relativeDir(folder: string, file: string): string {
  if (!folder || !file) return '';
  const root = normPath(folder);
  const full = normPath(file);
  if (!full.startsWith(root)) return '';
  const rest = String(file).slice(String(folder).replace(/[\\/]+$/, '').length).replace(/^[\\/]/, '');
  const index = Math.max(rest.lastIndexOf('\\'), rest.lastIndexOf('/'));
  return index < 0 ? '' : rest.slice(0, index).replace(/\\/g, '/');
}

export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return normPath(a) === normPath(b);
}

export function normPath(path: string | null | undefined): string {
  return String(path || '').replace(/[\\/]+$/, '').toLowerCase();
}

export function baseName(path: string | null | undefined): string {
  const trimmed = String(path || '').replace(/[\\/]+$/, '');
  const index = Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'));
  return (index >= 0 ? trimmed.slice(index + 1) : trimmed) || trimmed;
}

const ESC_MAP: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch] || ch);
}

export function mediaUrl(path: string): string {
  return 'https://media.local/f/' + encodeURIComponent(path);
}

export function thumbUrl(path: string): string {
  return 'https://media.local/t/480/' + encodeURIComponent(path);
}

export function formatClock(seconds: number): string {
  let s = seconds;
  if (!Number.isFinite(s) || s < 0) s = 0;
  const whole = Math.floor(s + 1e-6);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const remain = whole % 60;
  if (hours > 0) return hours + ':' + String(minutes).padStart(2, '0') + ':' + String(remain).padStart(2, '0');
  return minutes + ':' + String(remain).padStart(2, '0');
}

export function formatDuration(ms: number | null | undefined): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return '—';
  return formatClock(ms / 1000);
}

export function formatLyricStamp(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const minutes = Math.floor(total / 60);
  const remain = total % 60;
  return String(minutes).padStart(2, '0') + ':' + String(remain).padStart(2, '0');
}

export function formatPreciseTime(seconds: number): string {
  let s = seconds;
  if (!Number.isFinite(s) || s < 0) s = 0;
  const totalMs = Math.round(s * 1000);
  const hours = Math.floor(totalMs / 3600000);
  const minutes = Math.floor((totalMs % 3600000) / 60000);
  const secs = Math.floor((totalMs % 60000) / 1000);
  const ms = totalMs % 1000;
  return (
    String(hours).padStart(2, '0') + ':' +
    String(minutes).padStart(2, '0') + ':' +
    String(secs).padStart(2, '0') + '.' +
    String(ms).padStart(3, '0')
  );
}

export function applyDebugMode(): void {
  document.documentElement.classList.toggle('debug-mode', !!state.debugMode);
  document.documentElement.dataset.debug = state.debugMode ? '1' : '0';
}

export function positionPopup(el: HTMLElement, x: number, y: number): void {
  el.hidden = false;
  el.style.left = '0px';
  el.style.top = '0px';
  const rect = el.getBoundingClientRect();
  const left = Math.min(x, window.innerWidth - rect.width - 8);
  const top = Math.min(y, window.innerHeight - rect.height - 8);
  el.style.left = Math.max(4, left) + 'px';
  el.style.top = Math.max(4, top) + 'px';
}

export function payload(): Record<string, unknown> {
  if (isNotepadWindow) {
    return {
      quickNoteFolder: state.quickNoteFolder,
      notepadExpandedFolders: state.notepadExpandedFolders,
      notepadPinnedNotes: state.notepadPinnedNotes,
      sidebarWidth: state.sidebarWidth,
      notepadSplitRatio: state.notepadSplitRatio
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
    quickNoteFolder: state.quickNoteFolder,
    notepadExpandedFolders: state.notepadExpandedFolders,
    notepadPinnedNotes: state.notepadPinnedNotes,
    notepadOpenTabs: state.notepadOpenTabs,
    lastActiveTab: state.lastActiveTab,
    bottomBarHidden: state.bottomBarHidden,
    sentenceRepeatCount: state.sentenceRepeatCount,
    sentenceRepeatSpan: state.sentenceRepeatSpan,
    sentenceRepeatPauseSec: state.sentenceRepeatPauseSec,
    subtitleReadingClarity: state.subtitleReadingClarity,
    videoSubtitleBelow: state.videoSubtitleBelow,
    debugMode: state.debugMode,
    contextMenuLayouts: state.contextMenuLayouts,
    sidebarSide: state.sidebarSide,
    sidebarHidden: state.sidebarHidden,
    sidebarWidth: state.sidebarWidth,
    notepadSplitRatio: state.notepadSplitRatio,
    defaultImageScale: state.defaultImageScale,
    imageListStates: state.imageListStates,
    mediaPlaylists: state.mediaPlaylists.map((list) => ({
      name: list.name,
      folderPath: list.folderPath,
      kind: list.kind === 'video' || list.kind === 'image' ? list.kind : 'audio'
    })),
    enabledDictionaries: state.enabledDictionaries,
    dictionaryConfigs: state.dictionaryConfigs,
    speechVoiceId: state.speechVoiceId,
    lastMediaKind: state.lastMediaKind,
    audioResume: state.audioResume,
    videoResume: state.videoResume,
    videoResumes: state.videoResumes
  };
}

export function scheduleSave(): void {
  if (!settingsReady) return;
  window.clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveNow, 180);
}

export async function saveNow(): Promise<void> {
  if (!settingsReady) return;
  window.clearTimeout(saveTimer);
  try {
    await bridge.saveSettings(JSON.stringify(payload()));
  } catch {
    // The next change tries again.
  }
}

interface RawPlaylistItem {
  name?: string;
  folderPath?: string;
  kind?: string;
}

function readMediaPlaylists(settings: Record<string, unknown>): MediaPlaylistEntry[] {
  const seen = new Set<string>();
  const lists: MediaPlaylistEntry[] = [];
  const push = (item: RawPlaylistItem | null | undefined, fallbackKind?: string) => {
    if (!item || !item.folderPath) return;
    const rawKind = item.kind || fallbackKind;
    const kind: 'audio' | 'video' | 'image' = rawKind === 'video' || rawKind === 'image' ? rawKind : 'audio';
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
    (settings.mediaPlaylists as RawPlaylistItem[]).forEach((item) => push(item));
    return lists;
  }
  if (Array.isArray(settings.playlists)) (settings.playlists as RawPlaylistItem[]).forEach((item) => push(item, 'audio'));
  if (Array.isArray(settings.videoPlaylists)) (settings.videoPlaylists as RawPlaylistItem[]).forEach((item) => push(item, 'video'));
  return lists;
}

export function applySettings(settings: Record<string, unknown>): void {
  const volume = typeof settings.volume === 'number' && Number.isFinite(settings.volume) ? settings.volume : 0.8;
  state.volume = Math.min(1, Math.max(0, volume));
  state.muted = settings.muted === true;
  state.playMode = modeOrder.includes(settings.playMode as PlayMode) ? (settings.playMode as PlayMode) : 'sequential';
  state.showTranslation = settings.showTranslation !== false;
  state.lastPictureDirectory = typeof settings.lastPictureDirectory === 'string' ? settings.lastPictureDirectory : '';
  state.notepadRootDirectory = typeof settings.notepadRootDirectory === 'string' ? settings.notepadRootDirectory : '';
  state.notepadLastNotePath = typeof settings.notepadLastNotePath === 'string' ? settings.notepadLastNotePath : '';
  state.quickNoteFolder = typeof settings.quickNoteFolder === 'string' ? settings.quickNoteFolder : '';
  state.notepadExpandedFolders = Array.isArray(settings.notepadExpandedFolders)
    ? [...new Set((settings.notepadExpandedFolders as unknown[]).filter((p): p is string => typeof p === 'string' && !!p.trim()).map((p) => p.trim()))]
    : [];
  const rawPinned = settings.notepadPinnedNotes && typeof settings.notepadPinnedNotes === 'object' && !Array.isArray(settings.notepadPinnedNotes)
    ? (settings.notepadPinnedNotes as Record<string, unknown>)
    : {};
  const cleanPinned: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(rawPinned)) {
    if (typeof k === 'string' && k.trim() && Array.isArray(v)) {
      const items = [...new Set(v.filter((p): p is string => typeof p === 'string' && !!p.trim()).map((p) => p.trim()))];
      if (items.length > 0) cleanPinned[k.trim()] = items;
    }
  }
  state.notepadPinnedNotes = cleanPinned;
  state.notepadOpenTabs = Array.isArray(settings.notepadOpenTabs)
    ? [...new Set((settings.notepadOpenTabs as unknown[]).filter((p): p is string => typeof p === 'string' && !!p.trim()).map((p) => p.trim()))]
    : [];
  state.lastActiveTab = typeof settings.lastActiveTab === 'string' ? settings.lastActiveTab.trim() : '';
  state.bottomBarHidden = isNotepadWindow ? false : settings.bottomBarHidden === true;
  const rawRepCount = typeof settings.sentenceRepeatCount === 'number' && Number.isFinite(settings.sentenceRepeatCount)
    ? Math.round(settings.sentenceRepeatCount)
    : 3;
  state.sentenceRepeatCount = Math.min(20, Math.max(1, rawRepCount));
  const rawRepSpan = typeof settings.sentenceRepeatSpan === 'number' && Number.isFinite(settings.sentenceRepeatSpan)
    ? Math.round(settings.sentenceRepeatSpan)
    : 1;
  state.sentenceRepeatSpan = Math.min(10, Math.max(1, rawRepSpan));
  const rawRepPause = typeof settings.sentenceRepeatPauseSec === 'number' && Number.isFinite(settings.sentenceRepeatPauseSec)
    ? Math.round(settings.sentenceRepeatPauseSec * 2) / 2
    : 1.5;
  state.sentenceRepeatPauseSec = Math.min(15, Math.max(0, rawRepPause));
  const rawClarity = typeof settings.subtitleReadingClarity === 'number' && Number.isFinite(settings.subtitleReadingClarity)
    ? Math.round(settings.subtitleReadingClarity)
    : 30;
  state.subtitleReadingClarity = [30, 50, 75, 100].includes(rawClarity) ? rawClarity : 30;
  state.videoSubtitleBelow = settings.videoSubtitleBelow === true;
  state.sidebarSide = isNotepadWindow
    ? (initialWindowSidebarSide === 'right' ? 'right' : (settings.sidebarSide === 'right' ? 'right' : 'left'))
    : (settings.sidebarSide === 'right' ? 'right' : 'left');
  state.sidebarHidden = isNotepadWindow ? initialWindowSidebarHidden : settings.sidebarHidden === true;
  const rawSidebarW = typeof settings.sidebarWidth === 'number' && Number.isFinite(settings.sidebarWidth)
    ? Math.round(settings.sidebarWidth)
    : 220;
  state.sidebarWidth = Math.min(520, Math.max(160, rawSidebarW));
  const rawSplitRatio = typeof settings.notepadSplitRatio === 'number' && Number.isFinite(settings.notepadSplitRatio)
    ? settings.notepadSplitRatio
    : 0.5;
  state.notepadSplitRatio = Math.min(0.8, Math.max(0.2, Math.round(rawSplitRatio * 10000) / 10000));
  document.documentElement.style.setProperty('--sidebar-w', `${state.sidebarWidth}px`);
  if (ui.notepadPanes) {
    ui.notepadPanes.style.setProperty('--notepad-split-ratio', String(state.notepadSplitRatio));
  }
  const rawScale = typeof settings.defaultImageScale === 'number' && Number.isFinite(settings.defaultImageScale)
    ? Math.round(settings.defaultImageScale * 10) / 10
    : 1;
  state.defaultImageScale = Math.max(1, Math.min(8, rawScale));
  state.debugMode = settings.debugMode === true;
  applyDebugMode();
  const rawCtxLayouts = settings.contextMenuLayouts && typeof settings.contextMenuLayouts === 'object' && !Array.isArray(settings.contextMenuLayouts)
    ? (settings.contextMenuLayouts as Record<string, unknown>)
    : {};
  const cleanCtxLayouts: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(rawCtxLayouts)) {
    if (!k || !Array.isArray(v)) continue;
    const list = v.filter((entry): entry is string => typeof entry === 'string' && !!entry.trim()).map((entry) => entry.trim());
    if (list.length > 0) cleanCtxLayouts[k] = list;
  }
  state.contextMenuLayouts = cleanCtxLayouts;
  const rawImageListStates = settings.imageListStates && typeof settings.imageListStates === 'object' && !Array.isArray(settings.imageListStates)
    ? (settings.imageListStates as Record<string, unknown>)
    : {};
  const cleanImageListStates: Record<string, ImageListState> = {};
  for (const [k, v] of Object.entries(rawImageListStates)) {
    if (!k || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    const rec = v as Record<string, unknown>;
    const key = normPath(k);
    if (!key) continue;
    cleanImageListStates[key] = {
      rootPath: typeof rec.rootPath === 'string' ? rec.rootPath : '',
      currentDir: typeof rec.currentDir === 'string' ? rec.currentDir : '',
      selectedImage: typeof rec.selectedImage === 'string' ? rec.selectedImage : '',
      lightbox: rec.lightbox === true
    };
  }
  state.imageListStates = cleanImageListStates;
  if (ui.app) {
    ui.app.classList.toggle('sidebar-right', state.sidebarSide === 'right');
    ui.app.classList.toggle('sidebar-hidden', state.sidebarHidden);
  }
  if (isNotepadWindow) {
    if (initialWindowRoot) state.notepadRootDirectory = initialWindowRoot;
    const tabs = initialWindowTabs.length > 0 ? [...initialWindowTabs] : (initialWindowNote ? [initialWindowNote] : []);
    state.notepadOpenTabs = tabs;
    const active = (initialWindowNote && tabs.some((p) => samePath(p, initialWindowNote)))
      ? initialWindowNote
      : (tabs[0] || initialWindowNote);
    state.notepadLastNotePath = active && !/\.photo-album$/i.test(active) ? active : '';
  }
  state.mediaPlaylists = readMediaPlaylists(settings);
  state.enabledDictionaries = Array.isArray(settings.enabledDictionaries)
    ? [...new Set((settings.enabledDictionaries as unknown[]).filter((id): id is string => typeof id === 'string' && !!id.trim()).map((id) => id.trim()))]
    : [];
  state.dictionaryConfigs = normalizeDictConfigs(settings.dictionaryConfigs);
  state.speechVoiceId = typeof settings.speechVoiceId === 'string' ? settings.speechVoiceId : '';

  const audioSaved = settings.audioResume as Record<string, unknown> | null | undefined;
  state.audioResume = audioSaved && typeof audioSaved.path === 'string' && audioSaved.path ? {
    path: audioSaved.path,
    folderPath: typeof audioSaved.folderPath === 'string' ? audioSaved.folderPath : '',
    positionMs: typeof audioSaved.positionMs === 'number' && audioSaved.positionMs > 0 ? audioSaved.positionMs : 0
  } : null;

  const videoSaved = settings.videoResume as Record<string, unknown> | null | undefined;
  state.videoResume = videoSaved && typeof videoSaved.path === 'string' && videoSaved.path ? {
    path: videoSaved.path,
    folderPath: typeof videoSaved.folderPath === 'string' ? videoSaved.folderPath : '',
    positionMs: typeof videoSaved.positionMs === 'number' && videoSaved.positionMs > 0 ? videoSaved.positionMs : 0,
    subtitleKey: videoSaved.subtitleKey == null ? null : String(videoSaved.subtitleKey),
    secondarySubtitleKey: videoSaved.secondarySubtitleKey == null ? null : String(videoSaved.secondarySubtitleKey)
  } : null;

  const rawVideoResumes = settings.videoResumes && typeof settings.videoResumes === 'object' && !Array.isArray(settings.videoResumes)
    ? (settings.videoResumes as Record<string, unknown>)
    : {};
  const cleanVideoResumes: Record<string, MediaResumeState> = {};
  for (const [k, v] of Object.entries(rawVideoResumes)) {
    if (!k || !v || typeof v !== 'object' || Array.isArray(v)) continue;
    const rec = v as Record<string, unknown>;
    if (typeof rec.path !== 'string' || !rec.path) continue;
    const key = normPath(k);
    if (!key) continue;
    cleanVideoResumes[key] = {
      path: String(rec.path),
      folderPath: typeof rec.folderPath === 'string' ? rec.folderPath : '',
      positionMs: typeof rec.positionMs === 'number' && rec.positionMs > 0 ? rec.positionMs : 0,
      subtitleKey: rec.subtitleKey == null ? null : String(rec.subtitleKey),
      secondarySubtitleKey: rec.secondarySubtitleKey == null ? null : String(rec.secondarySubtitleKey)
    };
  }
  if (state.videoResume && state.videoResume.folderPath) {
    const key = normPath(state.videoResume.folderPath);
    if (key && !cleanVideoResumes[key]) cleanVideoResumes[key] = { ...state.videoResume };
  }
  state.videoResumes = cleanVideoResumes;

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
}

export function applyVolume(): void {
  const level = state.muted ? 0 : state.volume;
  audio.volume = level;
  screen.volume = level;
  const pct = Math.round(state.volume * 100);
  const displayPct = state.muted ? 0 : pct;
  const label = state.muted ? t('media.unmute') : t('media.mute');
  const btn = ui.bottomLyricsMuteBtn;
  if (btn) {
    btn.classList.toggle('muted', state.muted);
    btn.setAttribute('aria-label', label);
    btn.title = label;
  }
  if (ui.bottomLyricsVolumeFill) ui.bottomLyricsVolumeFill.style.height = displayPct + '%';
  if (ui.bottomLyricsVolumeThumb) ui.bottomLyricsVolumeThumb.style.bottom = displayPct + '%';
  if (ui.bottomLyricsVolumePct) ui.bottomLyricsVolumePct.textContent = displayPct + '%';
  if (ui.bottomLyricsVolumeTrack) ui.bottomLyricsVolumeTrack.setAttribute('aria-valuenow', String(displayPct));
}
