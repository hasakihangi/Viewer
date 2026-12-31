import type {
  AnnotationRect,
  ImageCrop,
  NoteBlock,
  NotepadImageResult,
  NotepadInternalPasteResponse,
  NotepadLoadResponse,
  NotepadSaveResponse,
  NotepadTreeResponse
} from './notepad.js';

export interface NamedPath {
  name: string;
  path: string;
}

export interface DirectoryListResponse {
  error?: string;
  path?: string;
  name?: string;
  isRoot?: boolean;
  parent?: string;
  crumbs?: NamedPath[];
  folders?: NamedPath[];
  images?: NamedPath[];
  audios?: NamedPath[];
  videos?: NamedPath[];
}

export interface NeighborImageResponse {
  path?: string;
  folder?: string;
  error?: string;
}

export interface TagItem {
  id: string;
  name: string;
  count?: number;
}

export interface TagsLoadResponse {
  tags?: TagItem[];
  assignments?: Record<string, string[]>;
}

export interface MediaTrackMeta {
  path: string;
  relativePath?: string;
  title?: string;
  artist?: string;
  album?: string;
  relativeDir?: string;
  durationMs?: number | null;
}

export interface MediaScanResponse {
  ok?: boolean;
  error?: string;
  missing?: boolean;
  denied?: boolean;
  folderPath?: string;
  tracks?: MediaTrackMeta[];
}

export interface SubtitleCue {
  startMs: number;
  endMs: number;
  text: string;
}

export interface SubtitleTrack {
  key: string;
  label: string;
  source?: string;
  chinese?: boolean;
  cues?: SubtitleCue[];
}

export interface SubtitlesResponse {
  tracks?: SubtitleTrack[];
}

export interface DictionaryInfo {
  id: string;
  name: string;
  enabled: boolean;
  format?: string;
  capabilities?: string[];
  entryCount?: number;
}

export interface DictionaryBuildingJob {
  id: string;
  name: string;
}

export interface DictionaryListState {
  dictionaries?: DictionaryInfo[];
  building?: DictionaryBuildingJob[];
  lastError?: string;
  missingDefaultsCount?: number;
}

export interface AnalyzedWordToken {
  surface: string;
  baseForm: string;
  reading: string;
  pos?: string;
  partOfSpeech?: string;
  start: number;
  length: number;
  known?: boolean;
}

export interface AnalyzedLine {
  index: number;
  words: AnalyzedWordToken[];
}

export interface AnalyzeLinesResponse {
  ready?: boolean;
  lines?: AnalyzedLine[];
}

export interface DictionaryGlossEntry {
  expression?: string;
  reading?: string;
  partOfSpeech?: string;
  meanings?: string[];
  extraJson?: string | null;
}

export interface DictionaryGlossGroup {
  id?: string;
  name?: string;
  format?: string;
  entries?: DictionaryGlossEntry[];
}

export interface WordDetailResponse {
  surface?: string;
  baseForm?: string;
  reading?: string;
  groups?: DictionaryGlossGroup[];
}

export interface SpeechVoice {
  id: string;
  name: string;
  lang?: string;
}

export interface SpeechVoicesResponse {
  ok?: boolean;
  voices?: SpeechVoice[];
  selectedId?: string;
  warning?: string;
}

export interface ThemeDefinition {
  id: string;
  name?: string;
  colorScheme?: 'dark' | 'light';
  mermaidTheme?: string;
  isUser?: boolean;
  sourcePath?: string;
  sections?: Record<string, Record<string, string>>;
  cssVars?: Record<string, string>;
  colors?: Record<string, string>;
  titleBar?: Record<string, string>;
}

export interface AutoStartResponse {
  ok?: boolean;
  enabled?: boolean;
}

export interface ThemeListResponse {
  currentId?: string;
  themes?: ThemeDefinition[];
}

export interface SetThemeResponse {
  ok?: boolean;
  theme?: ThemeDefinition;
}

export interface AppIconInfo {
  ok?: boolean;
  custom?: boolean;
  path?: string;
  stamp?: number;
  originalPath?: string;
  x?: number;
  y?: number;
  size?: number;
  rotation?: number;
}

export interface MediaCacheStatsResponse {
  ok?: boolean;
  thumbsCount?: number;
  thumbsBytes?: number;
  coversCount?: number;
  coversBytes?: number;
  totalCount?: number;
  totalBytes?: number;
}

export interface ClearMediaCacheResponse {
  ok?: boolean;
  deletedCount?: number;
  freedBytes?: number;
  remainingCount?: number;
  remainingBytes?: number;
}

export interface OkResponse {
  ok?: boolean;
  reason?: string;
  error?: string;
  path?: string;
}

/**
 * Raw COM/HostObject interface exposed by Host/FileBridge.cs at window.chrome.webview.hostObjects.bridge.
 */
export interface HostBridgeRaw {
  // Files & Pictures
  listDirectory(path: string): Promise<string>;
  neighborImage(directoryPath: string, direction: number): Promise<string>;
  neighborImageScoped(directoryPath: string, direction: number, rootPath: string): Promise<string>;
  deleteImage(path: string): Promise<string>;
  createFolder(directory: string, name: string): Promise<string>;
  renameFolder(path: string, newName: string): Promise<string>;
  fileExists(path: string): Promise<boolean>;
  getParent(path: string): Promise<string>;
  getPicturesFolder(): Promise<string>;
  revealInExplorer(path: string): Promise<string>;
  pickFolders(): Promise<string>;
  pickSingleFolder(title: string): Promise<string>;
  detectFolderKind(folderPath: string): Promise<string>;

  // Image Tags
  loadTags(): Promise<string>;
  createTag(name: string): Promise<string>;
  renameTag(id: string, newName: string): Promise<string>;
  deleteTag(id: string): Promise<string>;
  setImageTag(json: string): Promise<string>;
  filterImagesByTags(json: string): Promise<string>;

  // Image Clipboard & Move/Copy
  stageImages(json: string): Promise<string>;
  clipboardKind(): Promise<string>;
  pasteImages(directory: string): Promise<string>;
  moveInto(json: string): Promise<string>;
  copyInto(json: string): Promise<string>;

  // Media, Lyrics & Subtitles
  scanPlaylist(folderPath: string): Promise<string>;
  scanVideoPlaylist(folderPath: string): Promise<string>;
  readVideoMeta(path: string): Promise<string>;
  readSubtitles(path: string): Promise<string>;
  readTrackMeta(audioPath: string): Promise<string>;
  readSidecarLyrics(audioPath: string): Promise<string>;
  readEmbeddedLyrics(audioPath: string): Promise<string>;
  getCoverSource(audioPath: string): Promise<string>;

  // Dictionary & Speech
  listDictionaries(): Promise<string>;
  importDictionaries(): Promise<string>;
  removeDictionary(id: string): Promise<string>;
  restoreDefaultDictionaries(): Promise<string>;
  openDictionariesFolder(): Promise<string>;
  setEnabledDictionaries(json: string): Promise<string>;
  analyzeLines(json: string): Promise<string>;
  lookupWord(json: string): Promise<string>;
  listVoices(): Promise<string>;
  selectVoice(id: string): Promise<string>;
  speakWord(text: string): Promise<string>;

  // Settings, I18n, Theme, Icon, Keybindings
  loadSettings(): Promise<string>;
  saveSettings(json: string): Promise<string>;
  getAutoStart(): Promise<string>;
  setAutoStart(enabled: boolean): Promise<string>;
  getSeparateNotepadTaskbar(): Promise<string>;
  setSeparateNotepadTaskbar(enabled: boolean): Promise<string>;
  getStrings(): Promise<string>;
  getI18nPack(): Promise<string>;
  setLanguage(lang: string): Promise<string>;
  pickIconImage(): Promise<string>;
  getAppIconInfo(): Promise<string>;
  setAppIcon(path: string, x: number, y: number, size: number, rotation: number): Promise<string>;
  resetAppIcon(): Promise<string>;
  listThemes(): Promise<string>;
  setTheme(id: string): Promise<string>;
  getKeybindings(): Promise<string>;
  getMediaCacheStats(): Promise<string>;
  clearMediaCache(): Promise<string>;

  // Notepad
  notepadListTree(rootDir: string, folderPath: string): Promise<string>;
  notepadListAllNotes(rootDir: string): Promise<string>;
  notepadListAllFolders(rootDir: string): Promise<string>;
  notepadLoadNote(rootDir: string, notePath: string): Promise<string>;
  notepadSaveNote(json: string): Promise<string>;
  notepadCreateNote(rootDir: string, parentDir: string, name: string): Promise<string>;
  notepadCreateNoteFromClipboard(rootDir: string, parentDir: string): Promise<string>;
  notepadImageNoteInfo(rootDir: string, imagePath: string): Promise<string>;
  notepadEnsureImageNote(rootDir: string, imagePath: string): Promise<string>;
  notepadEnsurePlainImageNote(rootDir: string, imagePath: string): Promise<string>;
  notepadCreateFolder(rootDir: string, parentDir: string, name: string): Promise<string>;
  notepadCreateAlbum(rootDir: string, parentDir: string, name: string): Promise<string>;
  notepadRenameItem(rootDir: string, targetPath: string, newName: string): Promise<string>;
  notepadMoveItem(rootDir: string, sourcePath: string, destFolderPath: string): Promise<string>;
  notepadDeleteItem(rootDir: string, targetPath: string): Promise<string>;
  notepadGetLinks(rootDir: string): Promise<string>;
  notepadGetTags(rootDir: string): Promise<string>;
  notepadCreateTag(rootDir: string, name: string, color: string): Promise<string>;
  notepadUpdateTag(rootDir: string, oldName: string, newName: string, color: string): Promise<string>;
  notepadDeleteTag(rootDir: string, name: string): Promise<string>;
  notepadSetNoteTags(rootDir: string, notePathsJson: string, tagName: string, add: boolean): Promise<string>;
  notepadFilterByTags(rootDir: string, tagNamesJson: string): Promise<string>;
  notepadLoadScrollState(): Promise<string>;
  notepadSaveScrollState(payloadJson: string): Promise<string>;
  notepadLinkNotes(rootDir: string, leftNotePath: string, rightNotePath: string): Promise<string>;
  notepadUnlinkNote(rootDir: string, notePath: string): Promise<string>;
  notepadClearNote(rootDir: string, notePath: string): Promise<string>;
  notepadOpenFolder(rootDir: string, notePath: string): Promise<string>;
  notepadGetCopyPath(rootDir: string, targetPath: string): Promise<string>;
  notepadPasteImage(rootDir: string, notePath: string): Promise<string>;
  notepadLoadImageAnnotations(rootDir: string, notePath: string, fileOrPath: string): Promise<string>;
  notepadSaveImageAnnotations(rootDir: string, notePath: string, fileOrPath: string, dataJson: string): Promise<string>;
  notepadApplyImageEdits(rootDir: string, notePath: string, fileOrPath: string, base64: string): Promise<string>;
  notepadSaveImageData(rootDir: string, notePath: string, base64: string): Promise<string>;
  notepadCopyImage(rootDir: string, notePath: string, fileOrPath: string): Promise<string>;
  notepadCopyMixed(json: string): Promise<string>;
  notepadSetInternalClipboard(json: string): Promise<string>;
  notepadPasteInternalClipboard(rootDir: string, notePath: string): Promise<string>;
  notepadOpenPopup(rootDir: string, notePath: string): Promise<string>;
  notepadSetWindowTopmost(windowId: string, topmost: boolean): Promise<string>;
}

export interface NotepadFolderEntry {
  name: string;
  path: string;
  relPath: string;
  depth: number;
}

export interface NotepadFolderListResponse {
  ok?: boolean;
  rootDir?: string;
  folders?: NotepadFolderEntry[];
}

export interface NotepadSaveRequest {
  rootDir: string;
  notePath: string;
  blocks: NoteBlock[];
  plainText?: boolean;
  sourceWindowId?: string;
}

export interface NotepadAnnotationsResponse {
  ok?: boolean;
  rects?: AnnotationRect[];
  crop?: ImageCrop | null;
}

export type {
  NotepadImageResult,
  NotepadInternalPasteResponse,
  NotepadLoadResponse,
  NotepadSaveResponse,
  NotepadTreeResponse
};
