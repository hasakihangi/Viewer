import type { DictDisplayConfigMap } from '../../vendor/dict/index.js';
import type {
  DictionaryBuildingJob,
  DictionaryInfo,
  DirectoryListResponse,
  MediaTrackMeta,
  SpeechVoice,
  SubtitleCue,
  SubtitleTrack,
  TagItem
} from './bridge.js';

export type ViewKind = 'pictures' | 'songs' | 'videos' | 'lyrics' | 'notepad';
export type BrowseKind = 'pictures' | 'songs' | 'videos' | 'notepad';
export type PlayMode = 'sequential' | 'shuffle' | 'single';
export type MediaKind = '' | 'audio' | 'video';
export type LightboxMode = 'gallery' | 'cover';
export type SidebarSide = 'left' | 'right';

export interface MediaPlaylistEntry {
  kind: 'audio' | 'video' | 'image';
  folderPath: string;
  name: string;
}

export interface ImageListState {
  rootPath: string;
  currentDir: string;
  selectedImage: string;
  lightbox: boolean;
}

export interface MediaResumeState {
  path: string;
  folderPath: string;
  positionMs: number;
  subtitleKey?: string | null;
  secondarySubtitleKey?: string | null;
}

export interface MediaQueue {
  kind: MediaKind;
  folderPath: string | null;
  tracks: MediaTrackMeta[];
  index: number;
  shuffle: number[];
  shufflePos: number;
  standalone?: boolean;
}

export interface DirectoryEntryItem {
  kind: 'dir' | 'folder' | 'image' | 'audio' | 'video';
  name: string;
  path: string;
}

export interface ParsedLyricLine {
  time: number;
  ms?: number;
  endTime?: number | null;
  text: string;
  translation?: string;
}

export interface ParsedLyricsModel {
  mode?: 'empty' | 'loading' | 'plain' | 'timed';
  synced?: boolean;
  hasTranslation?: boolean;
  text?: string;
  lines?: ParsedLyricLine[];
}

export interface AppState {
  view: ViewKind;
  browse: BrowseKind;
  volume: number;
  muted: boolean;
  userPaused: boolean;
  playMode: PlayMode;
  showTranslation: boolean;
  lastPictureDirectory: string;
  notepadRootDirectory: string;
  notepadLastNotePath: string;
  quickNoteFolder: string;
  notepadExpandedFolders: string[];
  notepadPinnedNotes: Record<string, string[]>;
  notepadOpenTabs: string[];
  lastActiveTab: string;
  bottomBarHidden: boolean;
  sentenceRepeatCount: number;
  sentenceRepeatSpan: number;
  sentenceRepeatPauseSec: number;
  subtitleReadingClarity: number;
  videoSubtitleBelow: boolean;
  sidebarSide: SidebarSide;
  sidebarHidden: boolean;
  sidebarWidth: number;
  notepadSplitRatio: number;
  defaultImageScale: number;
  debugMode: boolean;
  contextMenuLayouts: Record<string, string[]>;
  imageListStates: Record<string, ImageListState>;
  mediaPlaylists: MediaPlaylistEntry[];
  enabledDictionaries: string[];
  dictionaryConfigs: DictDisplayConfigMap;
  dictCatalog: DictionaryInfo[];
  dictBuilding: DictionaryBuildingJob[];
  dictError: string;
  dictMissingDefaults: number;
  dictReady: boolean;
  dictLoading: boolean;
  speechVoices: SpeechVoice[];
  speechVoiceId: string;
  speechWarning: string;
  tags: TagItem[];
  tagAssignments: Record<string, string[]>;
  activeTagIds: string[];
  albumPath: string;
  imageListPath: string;
  picturesDir: string;
  dir: DirectoryListResponse | null;
  entries: DirectoryEntryItem[];
  selectedIndex: number;
  picked: Array<number | string>;
  anchor: number;
  selectedImage: string;
  lightbox: boolean;
  lightboxMode: LightboxMode;
  openFolder: string | null;
  listingFolder: string;
  listingTracks: MediaTrackMeta[];
  listingMissing: boolean;
  listingDenied: boolean;
  queue: MediaQueue;
  liveKind: MediaKind;
  livePath: string;
  lastMediaKind: MediaKind;
  audioArmed: boolean;
  audioFolder: string;
  audioResume: MediaResumeState | null;
  videoArmed: boolean;
  videoFolder: string;
  videoResume: MediaResumeState | null;
  videoResumes: Record<string, MediaResumeState>;
  videoOpenFolder: string | null;
  videoListingFolder: string;
  videoTracks: MediaTrackMeta[];
  videoMissing: boolean;
  videoDenied: boolean;
  subtitleTracks: SubtitleTrack[];
  subtitleChoice: string | null;
  secondarySubtitleChoice: string | null;
  activeCues: SubtitleCue[];
  secondaryCues: SubtitleCue[];
  subtitleReading: boolean;
  coverPath: string;
  lyricsParsed: ParsedLyricsModel | null;
  activeLyric: number;
  lyricsBgKey: string;
  lyricsBgUrl: string;
  lyricsBgReady: boolean;
}

export interface AppHooks {
  renderSidebar: () => void;
  showView: (name: ViewKind) => void;
  hideAllMenus: () => void;
  toggleStage: () => void;
  togglePlay: () => void;
  openCoverLightbox: (path?: string) => void;
  exitSubtitleReading: () => void;
  positionCueLine: () => void;
  updateVideoReadingLayout?: () => void;
  onExternalLightboxNoteChange?: (data: { notePath?: string; sourceWindowId?: string } | null | undefined) => Promise<void> | void;
  openNoteByPath: (path: string) => Promise<void>;
  openAlbumByPath?: (path: string) => Promise<void>;
  markActiveAlbumInTree: () => void;
  syncNoteTabs: () => void;
  openImageList?: (folderPath: string) => Promise<void>;
  ensureListTab?: (kind: 'audio' | 'video' | 'image', folderPath: string) => void;
  pruneListTab?: (kind: 'audio' | 'video' | 'image', folderPath: string) => void;
  openListTab?: (kind: 'audio' | 'video' | 'image', folderPath: string) => Promise<void>;
  resetSongsBrowse?: () => void;
  resetVideosBrowse?: () => void;
  exitImageList?: () => Promise<void>;
  clearImageListState?: (folderPath: string) => void;
  playStandaloneMedia?: (kind: 'audio' | 'video', filePath: string) => void;
}
