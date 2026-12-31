export interface ImageCrop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface AnnotationRect {
  id?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  color: string;
  strokeWidth: number;
}

export interface TextNoteBlock {
  type: 'text';
  text: string;
}

export interface HeadingNoteBlock {
  type: 'heading';
  level: number;
  text: string;
}

export interface CloseNoteBlock {
  type: 'close';
  level: number;
}

export interface DividerNoteBlock {
  type: 'divider';
}

export interface ImageNoteBlock {
  type: 'image';
  file: string;
  path: string;
  rects?: AnnotationRect[];
  crop?: ImageCrop | null;
}

export interface MathNoteBlock {
  type: 'math';
  text: string;
}

export interface CodeNoteBlock {
  type: 'code';
  text: string;
  tabLevel?: number;
  lang?: string;
}

export interface TableNoteBlock {
  type: 'table';
  rows: string[][];
  tabLevel?: number;
  syntax?: 'at' | 'md';
  colWidths?: number[];
}

export type NoteBlock =
  | TextNoteBlock
  | HeadingNoteBlock
  | CloseNoteBlock
  | DividerNoteBlock
  | ImageNoteBlock
  | MathNoteBlock
  | CodeNoteBlock
  | TableNoteBlock;

export interface CaretSnapshot {
  blockIndex?: number;
  offset?: number;
  selectedImageIndex?: number;
  selectedCloseIndex?: number;
  selectedDividerIndex?: number;
}

export interface HistorySnapshot {
  blocks: NoteBlock[];
  key: string;
  caret: CaretSnapshot;
}

export interface NotepadTreeFolderItem {
  name: string;
  path: string;
  hasChildren?: boolean;
}

export interface NoteTagDef {
  name: string;
  color: string | null;
}

export interface NotepadTagsResponse {
  ok?: boolean;
  reason?: string;
  tags?: NoteTagDef[];
}

export interface NotepadFilterTagsResponse {
  ok?: boolean;
  reason?: string;
  notes?: NotepadTreeEntryItem[];
}

export interface NotepadTreeEntryItem {
  name: string;
  path: string;
  updatedAt?: number;
  createdAt?: number | null;
  tags?: string[];
}

export interface NotepadTreeResponse {
  ok?: boolean;
  reason?: string;
  rootDir?: string;
  folderPath?: string;
  folders?: NotepadTreeFolderItem[];
  albums?: NotepadTreeEntryItem[];
  notes?: NotepadTreeEntryItem[];
}

export interface NotepadLoadResponse {
  ok?: boolean;
  reason?: string;
  rootDir?: string;
  notePath?: string;
  name?: string;
  blocks?: NoteBlock[];
}

export interface NotepadSaveResponse {
  ok?: boolean;
  reason?: string;
  notePath?: string;
  updatedAt?: number;
  frontmatterAdded?: boolean;
}

export interface NotepadLinkPair {
  left: string;
  right: string;
}

export interface NotepadLinksResponse {
  ok?: boolean;
  reason?: string;
  pairs?: NotepadLinkPair[];
}

export interface NotepadLinkActionResponse {
  ok?: boolean;
  reason?: string;
  left?: string;
  right?: string;
  removed?: boolean;
}

export interface NotepadImageResult {
  ok?: boolean;
  reason?: string;
  file?: string;
  path?: string;
}

export interface NotepadInternalPasteResponse {
  ok?: boolean;
  reason?: string;
  blocks?: NoteBlock[];
}

export interface NotepadMixedPayload {
  text: string;
  images: string[];
}

export interface NotepadControllerState {
  rootDir: string;
  notePath: string;
  loaded: boolean;
  dirty: boolean;
  isComposing: boolean;
}

export interface NotepadCaretBookmark {
  blockIndex: number;
  offset: number;
  subKind: 'text' | 'code' | 'table';
  row?: number;
  col?: number;
}

export interface NotepadController {
  bind(): void;
  loadNote(newRootDir: string, newNotePath: string): Promise<NotepadLoadResponse>;
  saveNowAsync(opts?: { flushAll?: boolean }): Promise<boolean>;
  buildAllPayload(): NotepadMixedPayload;
  copyMixedPayload(text: string, images: string[]): Promise<void>;
  showToast(message: string): void;
  setStatus(message: string): void;
  renderBlocks(blocks: NoteBlock[]): void;
  insertImageBlockAtCaret(file: string, fullPath: string): void;
  focusEnd(): void;
  captureCaret(): NotepadCaretBookmark | null;
  restoreCaret(snapshot: NotepadCaretBookmark | null): boolean;
  getState(): NotepadControllerState;
  clearAll(): Promise<void>;
}

export interface NotepadBlockElement extends HTMLElement {
  _rects?: AnnotationRect[];
  _crop?: ImageCrop | null;
}
