import type {
  AnalyzeLinesResponse,
  AppIconInfo,
  AutoStartResponse,
  ClearMediaCacheResponse,
  DictionaryListState,
  DirectoryListResponse,
  HostBridgeRaw,
  MediaCacheStatsResponse,
  MediaScanResponse,
  NeighborImageResponse,
  NotepadAnnotationsResponse,
  NotepadImageResult,
  NotepadInternalPasteResponse,
  NotepadLoadResponse,
  NotepadSaveRequest,
  NotepadSaveResponse,
  NotepadTreeResponse,
  OkResponse,
  SpeechVoicesResponse,
  SubtitlesResponse,
  TagsLoadResponse,
  ThemeListResponse,
  WordDetailResponse
} from './types/bridge.js';

export const rawBridge: HostBridgeRaw = window.chrome!.webview!.hostObjects!.bridge!;

export function parseBridgeJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export const bridgeClient = {
  // Files & Pictures
  listDirectory: async (path: string): Promise<DirectoryListResponse> =>
    parseBridgeJson<DirectoryListResponse>(await rawBridge.listDirectory(path), {}),
  neighborImage: async (dir: string, dirDelta: number): Promise<NeighborImageResponse> =>
    parseBridgeJson<NeighborImageResponse>(await rawBridge.neighborImage(dir, dirDelta), {}),
  deleteImage: async (path: string): Promise<OkResponse> =>
    parseBridgeJson<OkResponse>(await rawBridge.deleteImage(path), {}),
  createFolder: async (dir: string, name: string): Promise<OkResponse> =>
    parseBridgeJson<OkResponse>(await rawBridge.createFolder(dir, name), {}),
  renameFolder: async (path: string, newName: string): Promise<OkResponse> =>
    parseBridgeJson<OkResponse>(await rawBridge.renameFolder(path, newName), {}),
  fileExists: (path: string): Promise<boolean> => rawBridge.fileExists(path),
  getParent: (path: string): Promise<string> => rawBridge.getParent(path),
  getPicturesFolder: (): Promise<string> => rawBridge.getPicturesFolder(),
  revealInExplorer: (path: string): Promise<string> => rawBridge.revealInExplorer(path),
  pickFolders: async (): Promise<string[]> =>
    parseBridgeJson<string[]>(await rawBridge.pickFolders(), []),
  pickSingleFolder: (title: string): Promise<string> => rawBridge.pickSingleFolder(title),

  // Tags
  loadTags: async (): Promise<TagsLoadResponse> =>
    parseBridgeJson<TagsLoadResponse>(await rawBridge.loadTags(), {}),

  // Media & Subtitles
  scanPlaylist: async (folderPath: string): Promise<MediaScanResponse> =>
    parseBridgeJson<MediaScanResponse>(await rawBridge.scanPlaylist(folderPath), {}),
  scanVideoPlaylist: async (folderPath: string): Promise<MediaScanResponse> =>
    parseBridgeJson<MediaScanResponse>(await rawBridge.scanVideoPlaylist(folderPath), {}),
  readSubtitles: async (path: string): Promise<SubtitlesResponse> =>
    parseBridgeJson<SubtitlesResponse>(await rawBridge.readSubtitles(path), {}),

  // Dictionary & Speech
  listDictionaries: async (): Promise<DictionaryListState> =>
    parseBridgeJson<DictionaryListState>(await rawBridge.listDictionaries(), {}),
  analyzeLines: async (lines: Array<{ index: number; text: string }>): Promise<AnalyzeLinesResponse> =>
    parseBridgeJson<AnalyzeLinesResponse>(await rawBridge.analyzeLines(JSON.stringify({ lines })), {}),
  lookupWord: async (params: { surface: string; baseForm: string; reading: string }): Promise<WordDetailResponse> =>
    parseBridgeJson<WordDetailResponse>(await rawBridge.lookupWord(JSON.stringify(params)), {}),
  listVoices: async (): Promise<SpeechVoicesResponse> =>
    parseBridgeJson<SpeechVoicesResponse>(await rawBridge.listVoices(), {}),
  selectVoice: async (id: string): Promise<SpeechVoicesResponse> =>
    parseBridgeJson<SpeechVoicesResponse>(await rawBridge.selectVoice(id), {}),

  // Settings, Themes, Keybindings, Icon
  loadSettings: async (): Promise<Record<string, unknown>> =>
    parseBridgeJson<Record<string, unknown>>(await rawBridge.loadSettings(), {}),
  saveSettings: (data: Record<string, unknown>): Promise<string> =>
    rawBridge.saveSettings(JSON.stringify(data)),
  getAutoStart: async (): Promise<AutoStartResponse> =>
    parseBridgeJson<AutoStartResponse>(await rawBridge.getAutoStart(), { enabled: false }),
  setAutoStart: async (enabled: boolean): Promise<AutoStartResponse> =>
    parseBridgeJson<AutoStartResponse>(await rawBridge.setAutoStart(enabled), { ok: false, enabled: false }),
  getSeparateNotepadTaskbar: async (): Promise<AutoStartResponse> =>
    parseBridgeJson<AutoStartResponse>(await rawBridge.getSeparateNotepadTaskbar(), { enabled: false }),
  setSeparateNotepadTaskbar: async (enabled: boolean): Promise<AutoStartResponse> =>
    parseBridgeJson<AutoStartResponse>(await rawBridge.setSeparateNotepadTaskbar(enabled), { ok: false, enabled: false }),
  listThemes: async (): Promise<ThemeListResponse> =>
    parseBridgeJson<ThemeListResponse>(await rawBridge.listThemes(), {}),
  setTheme: async (id: string): Promise<OkResponse> =>
    parseBridgeJson<OkResponse>(await rawBridge.setTheme(id), {}),
  getKeybindings: async (): Promise<Record<string, string>> =>
    parseBridgeJson<Record<string, string>>(await rawBridge.getKeybindings(), {}),
  getMediaCacheStats: async (): Promise<MediaCacheStatsResponse> =>
    parseBridgeJson<MediaCacheStatsResponse>(await rawBridge.getMediaCacheStats(), {}),
  clearMediaCache: async (): Promise<ClearMediaCacheResponse> =>
    parseBridgeJson<ClearMediaCacheResponse>(await rawBridge.clearMediaCache(), {}),
  getAppIconInfo: async (): Promise<AppIconInfo> =>
    parseBridgeJson<AppIconInfo>(await rawBridge.getAppIconInfo(), {}),
  setAppIcon: async (path: string, x: number, y: number, size: number, rotation: number): Promise<AppIconInfo> =>
    parseBridgeJson<AppIconInfo>(await rawBridge.setAppIcon(path, x, y, size, rotation), {}),
  resetAppIcon: async (): Promise<AppIconInfo> =>
    parseBridgeJson<AppIconInfo>(await rawBridge.resetAppIcon(), {}),

  // Notepad
  notepadListTree: async (rootDir: string, folderPath: string): Promise<NotepadTreeResponse> =>
    parseBridgeJson<NotepadTreeResponse>(await rawBridge.notepadListTree(rootDir, folderPath), {}),
  notepadLoadNote: async (rootDir: string, notePath: string): Promise<NotepadLoadResponse> =>
    parseBridgeJson<NotepadLoadResponse>(await rawBridge.notepadLoadNote(rootDir, notePath), {}),
  notepadSaveNote: async (req: NotepadSaveRequest): Promise<NotepadSaveResponse> =>
    parseBridgeJson<NotepadSaveResponse>(await rawBridge.notepadSaveNote(JSON.stringify(req)), {}),
  notepadCreateNote: async (rootDir: string, parentDir: string, name: string): Promise<OkResponse> =>
    parseBridgeJson<OkResponse>(await rawBridge.notepadCreateNote(rootDir, parentDir, name), {}),
  notepadPasteImage: async (rootDir: string, notePath: string): Promise<NotepadImageResult> =>
    parseBridgeJson<NotepadImageResult>(await rawBridge.notepadPasteImage(rootDir, notePath), {}),
  notepadSaveImageData: async (rootDir: string, notePath: string, base64: string): Promise<NotepadImageResult> =>
    parseBridgeJson<NotepadImageResult>(await rawBridge.notepadSaveImageData(rootDir, notePath, base64), {}),
  notepadLoadImageAnnotations: async (rootDir: string, notePath: string, fileOrPath: string): Promise<NotepadAnnotationsResponse> =>
    parseBridgeJson<NotepadAnnotationsResponse>(await rawBridge.notepadLoadImageAnnotations(rootDir, notePath, fileOrPath), {}),
  notepadSaveImageAnnotations: async (rootDir: string, notePath: string, fileOrPath: string, data: unknown): Promise<NotepadAnnotationsResponse> =>
    parseBridgeJson<NotepadAnnotationsResponse>(
      await rawBridge.notepadSaveImageAnnotations(rootDir, notePath, fileOrPath, JSON.stringify(data)),
      {}
    ),
  notepadApplyImageEdits: async (rootDir: string, notePath: string, fileOrPath: string, base64: string): Promise<NotepadImageResult> =>
    parseBridgeJson<NotepadImageResult>(
      await rawBridge.notepadApplyImageEdits(rootDir, notePath, fileOrPath, base64),
      {}
    ),
  notepadPasteInternalClipboard: async (rootDir: string, notePath: string): Promise<NotepadInternalPasteResponse> =>
    parseBridgeJson<NotepadInternalPasteResponse>(await rawBridge.notepadPasteInternalClipboard(rootDir, notePath), {})
};
