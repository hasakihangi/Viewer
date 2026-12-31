import { t } from './i18n.js';
import { iconSvg } from './icons.js';
import { showContextMenu, hideContextMenu } from './modal.js';
import {
  bridge, ui, audio, screen, state, coverCache, hooks, windowId,
  activeMedia, currentTrack, fileTitle, baseName, samePath, esc, mediaUrl, formatLyricStamp, formatPreciseTime, saveNow
} from './state.js';
import { createNotepadController } from './notepad/editor.js';
import type { MediaTrackMeta, SubtitleCue } from './types/bridge.js';
import type { NotepadController } from './types/notepad.js';
import type { AppHooks, ParsedLyricsModel } from './types/state.js';
import {
  configureDictionaryCardContext,
  dismissWordCard,
  hideDictMenu,
  isDictPanelOpen,
  openDictPanel,
  closeDictPanel,
  refreshDictPanelI18n,
  scheduleLyricLookup,
  prepareDictionaries,
  onDictionariesChanged,
  prepareVoices,
  showDictMenu,
  applyVideoReadingClarity,
  showWord,
  bindWordCardAndDictMenu
} from './lyrics/dictionary-card.js';
import {
  configureSentenceRepeatContext,
  getRepeatSpan,
  getSentenceRepeatLineIndex,
  getSentenceRepeatPhase,
  jumpSentenceRepeatToLine,
  isSentenceRepeatActive,
  isSentenceRepeatHolding,
  cancelSentenceRepeatWait,
  pauseSentenceRepeatByUser,
  resumeSentenceRepeatByUser,
  syncSentenceRepeatUi,
  stopSentenceRepeat,
  toggleSentenceRepeat,
  stepSentenceRepeat,
  syncSentenceRepeatOnSeek,
  updateSentenceRepeat
} from './lyrics/sentence-repeat.js';

export {
  dismissWordCard,
  hideDictMenu,
  isDictPanelOpen,
  openDictPanel,
  closeDictPanel,
  refreshDictPanelI18n,
  scheduleLyricLookup,
  prepareDictionaries,
  onDictionariesChanged,
  prepareVoices,
  showDictMenu,
  applyVideoReadingClarity,
  showWord,
  bindWordCardAndDictMenu,
  isSentenceRepeatActive,
  isSentenceRepeatHolding,
  cancelSentenceRepeatWait,
  pauseSentenceRepeatByUser,
  resumeSentenceRepeatByUser,
  syncSentenceRepeatUi,
  stopSentenceRepeat,
  toggleSentenceRepeat,
  stepSentenceRepeat,
  syncSentenceRepeatOnSeek,
  updateSentenceRepeat
};

export type ReaderKind = '' | 'audio' | 'video';

export interface TimedLyricLine {
  time: number;
  endTime?: number | null;
  ms: number;
  text: string;
  translation: string;
}

export type LyricsModel =
  | { mode: 'empty'; lines?: TimedLyricLine[]; hasTranslation?: boolean }
  | { mode: 'loading' }
  | { mode: 'plain'; text: string }
  | { mode: 'timed'; lines: TimedLyricLine[]; hasTranslation: boolean };

interface ReaderScrollSnapshot {
  scrollTop: number;
  following: boolean;
}

interface ImageNoteInfoResponse {
  ok?: boolean;
  exists?: boolean;
  notePath?: string;
}

interface SyncLyricsNoteOptions {
  createIfMissing?: boolean;
  open?: boolean;
  focus?: boolean;
}

interface LyricsUiStyleGroup {
  color?: string;
  fontSize?: string;
  fontWeight?: string | number;
  translationColor?: string;
  translationFontSize?: string;
  translationFontWeight?: string | number;
}

interface LyricsUiMetaConfig {
  titleFontSize?: string;
  titleColor?: string;
  artistColor?: string;
  albumColor?: string;
}

interface LyricsUiConfig {
  columnMaxWidth?: string;
  paddingTop?: string;
  paddingBottom?: string;
  linePaddingY?: string;
  lineHeight?: string | number;
  translationGap?: string;
  textShadow?: string;
  scrollAnchorRatio?: number;
  inactive?: LyricsUiStyleGroup;
  current?: LyricsUiStyleGroup;
  meta?: LyricsUiMetaConfig;
}

interface SrtTimestamp {
  ms: number;
  time: number;
}

interface RawSrtEntry {
  time: number;
  endTime: number | null;
  ms: number;
  text: string;
  translation: string;
  order: number;
}

interface RawLrcEntry {
  time: number;
  text: string;
  order: number;
}

interface LyricVisibilityResult {
  inView: boolean;
  clippedBelow: boolean;
  aboveView: boolean;
}

type ExtendedHooks = AppHooks & {
  updateVideoReadingLayout?: () => void;
};

let coverToken = 0;
let lyricsToken = 0;
let bgToken = 0;
let lyricsFollowing = true;
let lyricsAutoScrolling = false;
let lyricsAutoScrollTimer = 0;
let renderedKey = '';
let renderedLinesRef: LyricsModel | null = null;
let activeReaderLines: TimedLyricLine[] = [];
let activeReaderHasTr = false;
let scrollAnchorRatio = 1 / 7;
const MANUAL_SCROLL_SUPPRESS_MS = 2500;
let manualScrollSuppressUntil = 0;
let lastBottomLyricKey = '';
let cachedSubRefA: SubtitleCue[] | null = null;
let cachedSubRefB: SubtitleCue[] | null = null;
let cachedSubModel: LyricsModel | null = null;
const readerScrollState = new Map<string, ReaderScrollSnapshot>();

let lyricsNoteController: NotepadController | null = null;
let lyricsNoteGen = 0;
let lyricsNoteExists = false;
let lyricsNoteOpen = false;
let lyricsNoteLoadedPath = '';

let shownDebugClock = '';
let lastTaskbarMediaJson = '';

function syncTaskbarMediaState(): void {
  if (windowId !== 'main') return;
  const webview = window.chrome?.webview;
  if (!webview?.postMessage) return;
  const track = currentTrack();
  const active = !!track;
  const kind = active ? (state.queue.kind === 'video' ? 'video' : 'audio') : 'none';
  const playing = active && !state.userPaused;
  const canStep = active && !state.queue.standalone && state.queue.tracks.length > 1;
  const payload = {
    type: 'mediaTaskbarState',
    active,
    kind,
    playing,
    canStep
  };
  const serialized = JSON.stringify(payload);
  if (serialized === lastTaskbarMediaJson) return;
  lastTaskbarMediaJson = serialized;
  webview.postMessage(payload);
}

function getTrackFolder(trackPath: string | null | undefined): string {
  if (!trackPath) return '';
  return String(trackPath).replace(/[\\/][^\\/]+$/, '');
}

function ensureLyricsNoteController(): NotepadController | null {
  if (lyricsNoteController || !ui.lyricsNoteEditor) return lyricsNoteController;
  lyricsNoteController = createNotepadController({
    editor: ui.lyricsNoteEditor,
    tail: ui.lyricsNoteTail,
    toastEl: ui.lyricsNoteToast,
    sourceWindowId: windowId,
    isPlainText: () => true
  }) as NotepadController;
  lyricsNoteController.bind();
  return lyricsNoteController;
}

async function saveLyricsNoteNow(): Promise<void> {
  if (!lyricsNoteController) return;
  try {
    await lyricsNoteController.saveNowAsync();
  } catch {
    // ignore
  }
}

function updateLyricsNoteChrome(): void {
  const showToggle = lyricsNoteExists && !!currentTrack();
  const showPane = showToggle && lyricsNoteOpen;
  if (ui.lyricsNoteToggle) ui.lyricsNoteToggle.hidden = !showToggle;
  if (ui.lyricsNotePane) ui.lyricsNotePane.hidden = !showPane;
  ui.viewLyrics?.classList.toggle('has-lyrics-note-open', showPane);
  document.body.classList.toggle('has-lyrics-note-open', showPane && state.view === 'lyrics');
  (hooks as ExtendedHooks).updateVideoReadingLayout?.();
}

async function syncLyricsNoteForTrack(
  track: MediaTrackMeta | null | undefined,
  { createIfMissing = false, open = lyricsNoteOpen, focus = false }: SyncLyricsNoteOptions = {}
): Promise<void> {
  const gen = ++lyricsNoteGen;
  await saveLyricsNoteNow();
  if (gen !== lyricsNoteGen) return;

  const folder = track?.path ? getTrackFolder(track.path) : '';
  if (!track?.path || !folder || !ui.lyricsNotePane) {
    lyricsNoteExists = false;
    lyricsNoteLoadedPath = '';
    updateLyricsNoteChrome();
    return;
  }

  let res: ImageNoteInfoResponse | null = null;
  try {
    const raw = createIfMissing
      ? await bridge.notepadEnsurePlainImageNote(folder, track.path)
      : await bridge.notepadImageNoteInfo(folder, track.path);
    res = JSON.parse(raw || '{}') as ImageNoteInfoResponse;
  } catch {
    res = null;
  }
  if (gen !== lyricsNoteGen) return;

  lyricsNoteExists = createIfMissing
    ? !!(res?.ok && res?.notePath)
    : !!(res?.ok && res?.exists && res?.notePath);

  if (!lyricsNoteExists || !res?.notePath) {
    lyricsNoteLoadedPath = '';
    updateLyricsNoteChrome();
    return;
  }

  if (open) lyricsNoteOpen = true;
  updateLyricsNoteChrome();

  if (lyricsNoteOpen) {
    const ctrl = ensureLyricsNoteController();
    if (!ctrl) return;
    if (!samePath(lyricsNoteLoadedPath, res.notePath)) {
      await ctrl.loadNote(folder, res.notePath);
      if (gen !== lyricsNoteGen) return;
      lyricsNoteLoadedPath = res.notePath;
    }
    if (focus) ctrl.focusEnd();
  }
}

function setCssVar(name: string, value: string | number | null | undefined): void {
  if (value === undefined || value === null || value === '') return;
  ui.viewLyrics.style.setProperty(name, String(value));
}

export async function loadLyricsUiConfig(): Promise<void> {
  let cfg: LyricsUiConfig | null;
  try {
    const res = await fetch('lyrics-ui.json', { cache: 'no-store' });
    if (!res.ok) return;
    cfg = (await res.json()) as LyricsUiConfig;
  } catch {
    return;
  }
  if (!cfg || typeof cfg !== 'object') return;
  setCssVar('--lyrics-col-max-width', cfg.columnMaxWidth);
  setCssVar('--lyrics-pad-top', cfg.paddingTop);
  setCssVar('--lyrics-pad-bottom', cfg.paddingBottom);
  setCssVar('--lyrics-line-pad-y', cfg.linePaddingY);
  setCssVar('--lyrics-line-height', cfg.lineHeight);
  setCssVar('--lyrics-tr-gap', cfg.translationGap);
  setCssVar('--lyrics-text-shadow', cfg.textShadow);
  if (typeof cfg.scrollAnchorRatio === 'number' && Number.isFinite(cfg.scrollAnchorRatio)) {
    scrollAnchorRatio = Math.min(0.8, Math.max(0.05, cfg.scrollAnchorRatio));
  }
  if (cfg.inactive && typeof cfg.inactive === 'object') {
    setCssVar('--lyrics-inactive-color', cfg.inactive.color);
    setCssVar('--lyrics-inactive-size', cfg.inactive.fontSize);
    setCssVar('--lyrics-inactive-weight', cfg.inactive.fontWeight);
    setCssVar('--lyrics-inactive-tr-color', cfg.inactive.translationColor);
    setCssVar('--lyrics-inactive-tr-size', cfg.inactive.translationFontSize);
    setCssVar('--lyrics-inactive-tr-weight', cfg.inactive.translationFontWeight);
  }
  if (cfg.current && typeof cfg.current === 'object') {
    setCssVar('--lyrics-current-color', cfg.current.color);
    setCssVar('--lyrics-current-size', cfg.current.fontSize);
    setCssVar('--lyrics-current-weight', cfg.current.fontWeight);
    setCssVar('--lyrics-current-tr-color', cfg.current.translationColor);
    setCssVar('--lyrics-current-tr-size', cfg.current.translationFontSize);
    setCssVar('--lyrics-current-tr-weight', cfg.current.translationFontWeight);
  }
  if (cfg.meta && typeof cfg.meta === 'object') {
    setCssVar('--lyrics-meta-title-size', cfg.meta.titleFontSize);
    setCssVar('--lyrics-meta-title-color', cfg.meta.titleColor);
    setCssVar('--lyrics-meta-artist-color', cfg.meta.artistColor);
    setCssVar('--lyrics-meta-album-color', cfg.meta.albumColor);
  }
}

export async function loadCover(track: MediaTrackMeta): Promise<void> {
  const token = ++coverToken;
  let path = coverCache.get(track.path);
  if (path === undefined) {
    try {
      path = (await bridge.getCoverSource(track.path)) || '';
    } catch {
      path = '';
    }
    coverCache.set(track.path, path);
  }
  if (token !== coverToken || !samePath(currentTrack()?.path, track.path)) return;
  state.coverPath = path;
  state.lyricsBgReady = false;
  renderCover();
  resolveLyricsBackground();
}

export async function loadLyrics(track: MediaTrackMeta): Promise<void> {
  const token = ++lyricsToken;
  let text = '';
  try {
    text = (await bridge.readSidecarLyrics(track.path)) || '';
    if (!String(text).trim()) text = (await bridge.readEmbeddedLyrics(track.path)) || '';
  } catch {
    text = '';
  }
  if (token !== lyricsToken || !samePath(currentTrack()?.path, track.path)) return;
  state.lyricsParsed = parseLyrics(text) as unknown as ParsedLyricsModel;
  state.activeLyric = -1;
  if (state.view === 'lyrics' && state.queue.kind !== 'video') renderLyrics();
  updateBottomLyrics(true);
  syncLyricsNoteForTrack(track, { open: lyricsNoteOpen });
}

function parseSrtTimestamp(stamp: string): SrtTimestamp | null {
  const m = String(stamp || '').trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const msPart = m[4].padEnd(3, '0').slice(0, 3);
  const ms = (h * 3600 + min * 60 + sec) * 1000 + Number(msPart);
  return { ms, time: ms / 1000 };
}

function parseSrtLyrics(source: string): LyricsModel {
  const normalized = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const raw: RawSrtEntry[] = [];
  let order = 0;
  for (const block of blocks) {
    const rows = block.split('\n').map((r) => r.trim()).filter((r) => r.length > 0);
    if (rows.length < 2) continue;
    let timeIdx = -1;
    let start: SrtTimestamp | null = null;
    for (let i = 0; i < Math.min(rows.length, 2); i++) {
      const m = rows[i].match(/^(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})/);
      if (m) {
        timeIdx = i;
        start = parseSrtTimestamp(m[1]);
        break;
      }
    }
    if (timeIdx < 0 || !start) continue;
    const endMatch = rows[timeIdx].match(/-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})/);
    const end = endMatch ? parseSrtTimestamp(endMatch[1]) : null;
    const texts = rows.slice(timeIdx + 1)
      .map((line) => line.replace(/<[^>]+>/g, '').replace(/\{\\[^}]+\}/g, '').trim())
      .filter((line) => line.length > 0);
    if (texts.length === 0) continue;
    raw.push({
      time: start.time,
      endTime: end ? end.time : null,
      ms: start.ms,
      text: texts[0],
      translation: texts.slice(1).join('\n'),
      order: order++
    });
  }
  raw.sort((a, b) => a.ms - b.ms || a.order - b.order);
  const lines: TimedLyricLine[] = [];
  for (const item of raw) {
    const last = lines[lines.length - 1];
    if (last && last.ms === item.ms) {
      if (!last.translation) last.translation = item.text;
      else if (item.text) last.translation += '\n' + item.text;
      if (item.translation) last.translation += (last.translation ? '\n' : '') + item.translation;
      if (item.endTime && (!last.endTime || item.endTime > last.endTime)) last.endTime = item.endTime;
    } else {
      lines.push({ time: item.time, endTime: item.endTime, ms: item.ms, text: item.text, translation: item.translation });
    }
  }
  const hasTranslation = lines.some((line) => !!line.translation);
  return lines.length ? { mode: 'timed', lines, hasTranslation } : { mode: 'empty' };
}

export function parseLyrics(text: string): LyricsModel {
  const source = String(text || '').replace(/^\uFEFF/, '');
  if (!source.trim()) return { mode: 'empty' };
  if (/\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/.test(source)) {
    return parseSrtLyrics(source);
  }
  const raw: RawLrcEntry[] = [];
  const plain: string[] = [];
  let offset = 0;
  let order = 0;
  let timed = false;
  for (const line of source.split(/\r?\n/)) {
    const offsetMatch = line.match(/^\s*\[offset:\s*([+-]?\d+)\s*\]\s*$/i);
    if (offsetMatch) {
      offset = Number(offsetMatch[1]) || 0;
      continue;
    }
    const stamps = [...line.matchAll(/\[(\d+):(\d{1,2})(?:[.:](\d{1,3}))?\]/g)];
    if (stamps.length === 0) {
      if (line.trim() && !/^\s*\[[a-z]+:.*\]\s*$/i.test(line)) plain.push(line.trim());
      continue;
    }
    timed = true;
    const words = line.replace(/\[[^\]]*\]/g, '').trim();
    for (const stamp of stamps) {
      const fraction = stamp[3] ? Number(stamp[3]) / (10 ** stamp[3].length) : 0;
      raw.push({
        time: Number(stamp[1]) * 60 + Number(stamp[2]) + fraction + offset / 1000,
        text: words,
        order: order++
      });
    }
  }
  if (!timed) {
    const body = plain.join('\n').trim();
    return body ? { mode: 'plain', text: body } : { mode: 'empty' };
  }
  raw.sort((a, b) => a.time - b.time || a.order - b.order);
  const lines: TimedLyricLine[] = [];
  for (const item of raw) {
    const ms = Math.round(item.time * 1000);
    const last = lines[lines.length - 1];
    if (last && last.ms === ms) {
      if (!last.translation) last.translation = item.text;
      else if (item.text) last.translation += '\n' + item.text;
    } else {
      lines.push({ time: item.time, ms, text: item.text, translation: '' });
    }
  }
  const hasTranslation = lines.some((line) => !!line.translation);
  return lines.length ? { mode: 'timed', lines, hasTranslation } : { mode: 'empty' };
}

function buildSubtitleModel(): LyricsModel {
  const primary = state.activeCues || [];
  if (primary.length === 0) {
    cachedSubRefA = null;
    cachedSubRefB = null;
    cachedSubModel = null;
    return { mode: 'empty', lines: [], hasTranslation: false };
  }
  const secondary = state.secondaryCues || [];
  if (cachedSubModel && cachedSubRefA === primary && cachedSubRefB === secondary) {
    return cachedSubModel;
  }
  let hasTranslation = false;
  const lines: TimedLyricLine[] = primary.map((cue) => {
    let text = String(cue.text || '');
    let translation = '';
    if (secondary.length > 0) {
      const matched: string[] = [];
      for (const sec of secondary) {
        if (sec.startMs < cue.endMs && sec.endMs > cue.startMs && sec.text) {
          if (!matched.includes(sec.text)) matched.push(sec.text);
        }
      }
      translation = matched.join('\n');
    } else if (/[\r\n]/.test(text)) {
      const parts = text.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (parts.length >= 2) {
        text = parts[0];
        translation = parts.slice(1).join('\n');
      }
    }
    if (translation) hasTranslation = true;
    return {
      time: cue.startMs / 1000,
      endTime: cue.endMs / 1000,
      ms: cue.startMs,
      text,
      translation
    };
  });
  cachedSubRefA = primary;
  cachedSubRefB = secondary;
  cachedSubModel = { mode: 'timed', lines, hasTranslation };
  return cachedSubModel;
}

export function saveReaderScrollState(): void {
  if (!renderedKey || !ui.lyricsScroll || ui.lyricsScroll.hidden) return;
  readerScrollState.set(renderedKey, {
    scrollTop: ui.lyricsScroll.scrollTop,
    following: lyricsFollowing
  });
}

export function readerKind(): ReaderKind {
  if (state.view !== 'lyrics' || !currentTrack()) return '';
  if (state.queue.kind === 'video') return state.subtitleReading ? 'video' : '';
  return 'audio';
}

export function renderLyricsMeta(): void {
  const track = currentTrack();
  if (!track) {
    ui.lyricsMeta.innerHTML = '';
    return;
  }
  let html = '';
  if (track.title) html += '<div class="song">' + esc(track.title) + '</div>';
  if (state.queue.kind === 'video') {
    if (track.relativeDir) html += '<div class="by">' + esc(track.relativeDir) + '</div>';
  } else {
    if (track.artist) html += '<div class="by">' + esc(track.artist) + '</div>';
    if (track.album) html += '<div class="album">' + esc(track.album) + '</div>';
  }
  ui.lyricsMeta.innerHTML = html;
}

export function updateTranslationToggle(): void {
  const kind = readerKind();
  const available = kind === 'audio' && activeReaderHasTr;
  ui.lyricsTrBtn.hidden = !available;
  ui.lyricsBody.classList.toggle('no-tr', available && !state.showTranslation);
  if (!available) return;
  ui.lyricsTrBtn.textContent = state.showTranslation ? t('lyrics.trBoth') : t('lyrics.trSingle');
  ui.lyricsTrBtn.classList.toggle('on', state.showTranslation);
  ui.lyricsTrBtn.title = state.showTranslation ? t('lyrics.trBothTitle') : t('lyrics.trSingleTitle');
}

function updateCollapseButton(): void {
  const kind = readerKind();
  ui.stageCollapseBtn.hidden = !kind;
  if (kind === 'video') {
    ui.stageCollapseBtn.title = t('lyrics.collapseVideoTitle');
    ui.stageCollapseBtn.setAttribute('aria-label', t('lyrics.collapseVideoTitle'));
  } else {
    ui.stageCollapseBtn.title = t('lyrics.collapseTitle');
    ui.stageCollapseBtn.setAttribute('aria-label', t('lyrics.collapseTitle'));
  }
}

function formatLineDebugSpan(lines: readonly TimedLyricLine[], index: number): string {
  const line = lines[index];
  if (!line) return '';
  const startText = formatPreciseTime(line.time);
  let endVal: number | null = null;
  if (typeof line.endTime === 'number' && Number.isFinite(line.endTime) && line.endTime > line.time) {
    endVal = line.endTime;
  } else {
    const next = lines[index + 1];
    if (next && next.time > line.time) endVal = next.time;
  }
  if (endVal != null) {
    const dur = Math.max(0, endVal - line.time);
    return startText + ' --> ' + formatPreciseTime(endVal) + ' (' + dur.toFixed(3) + 's)';
  }
  return startText + ' --> --:--:--.---';
}

export function updateLyricsDebugClock(): void {
  const el = ui.lyricsDebugClock;
  if (!el) return;
  const show = !!state.debugMode && state.view === 'lyrics' && !!currentTrack();
  if (!show) {
    if (!el.hidden) el.hidden = true;
    shownDebugClock = '';
    return;
  }
  if (el.hidden) el.hidden = false;
  const media = activeMedia();
  const text = formatPreciseTime(Number.isFinite(media.currentTime) ? media.currentTime : 0);
  if (text !== shownDebugClock) {
    shownDebugClock = text;
    el.textContent = text;
  }
}

function renderTimedBody(cacheKey: string, model: LyricsModel | null, emptyLabel: string): void {
  activeReaderLines = model?.mode === 'timed' ? model.lines : [];
  activeReaderHasTr = model?.mode === 'timed' ? !!model.hasTranslation : false;
  const sameRendered = cacheKey === renderedKey && renderedLinesRef === model;
  if (!sameRendered) dismissWordCard();
  if (model?.mode === 'timed') {
    if (!sameRendered) {
      ui.lyricsBody.innerHTML = model.lines.map((line, index) => {
        const translation = line.translation ? '<span class="tr">' + esc(line.translation) + '</span>' : '';
        const debugSpan = '<span class="lyric-debug-time" data-debug-only>' + esc(formatLineDebugSpan(model.lines, index)) + '</span>';
        const stamp = formatLyricStamp(line.time);
        return '<div class="lyric" data-line="' + index + '"><div class="lyric-text"><span class="lyric-main">' + esc(line.text) + '</span>' + translation + debugSpan + '</div><button type="button" class="lyric-jump" data-jump="' + index + '" aria-label="' + esc(t('lyrics.jumpAria', { time: stamp })) + '">' + iconSvg('play', 9) + '<span>' + stamp + '</span></button></div>';
      }).join('');
      renderedKey = cacheKey;
      renderedLinesRef = model;
      state.activeLyric = -2;
      updateTranslationToggle();
      updateActiveLyric('init');
    } else {
      updateTranslationToggle();
      const saved = readerScrollState.get(cacheKey);
      if (saved) {
        lyricsFollowing = saved.following;
        ui.lyricsScroll.scrollTop = saved.scrollTop;
        requestAnimationFrame(() => {
          if (renderedKey === cacheKey && !ui.lyricsScroll.hidden) {
            ui.lyricsScroll.scrollTop = saved.scrollTop;
          }
        });
        updateActiveLyric('restore');
      } else {
        updateActiveLyric('enter');
      }
    }
    if (!sameRendered) scheduleLyricLookup();
    return;
  }

  if (model?.mode === 'plain') {
    ui.lyricsBody.innerHTML = '<div class="lyric-plain">' + esc(model.text) + '</div>';
  } else if (model?.mode === 'loading') {
    ui.lyricsBody.innerHTML = '';
  } else {
    ui.lyricsBody.innerHTML = '<div class="lyric-missing">' + esc(emptyLabel) + '</div>';
  }
  renderedKey = cacheKey;
  renderedLinesRef = model;
  updateTranslationToggle();
}

export function renderLyrics(): void {
  resolveLyricsBackground();
  updateCollapseButton();
  const track = currentTrack();
  if (!track) {
    ui.lyricsEmpty.hidden = false;
    ui.lyricsEmpty.textContent = t('lyrics.empty');
    ui.lyricsScroll.hidden = true;
    activeReaderLines = [];
    activeReaderHasTr = false;
    renderedKey = '';
    renderedLinesRef = null;
    updateTranslationToggle();
    return;
  }
  ui.lyricsEmpty.hidden = true;
  ui.lyricsScroll.hidden = false;
  renderLyricsMeta();
  const parsed = (state.lyricsParsed as unknown as LyricsModel | null) || { mode: 'empty' };
  renderTimedBody('audio:' + track.path, parsed, t('lyrics.noLyrics'));
  syncLyricsNoteForTrack(track, { open: lyricsNoteOpen });
}

export function renderSubtitleReader(): void {
  updateCollapseButton();
  const track = currentTrack();
  if (!track || state.queue.kind !== 'video' || !state.subtitleReading) {
    activeReaderLines = [];
    activeReaderHasTr = false;
    updateTranslationToggle();
    return;
  }
  ui.lyricsEmpty.hidden = true;
  ui.lyricsScroll.hidden = false;
  renderLyricsMeta();
  const model = buildSubtitleModel();
  const cacheKey = 'video:' + track.path + '|' + (state.subtitleChoice || '') + '|' + (state.secondarySubtitleChoice || '');
  renderTimedBody(cacheKey, model, t('lyrics.noSubtitleSelected'));
  syncLyricsNoteForTrack(track, { open: lyricsNoteOpen });
}

function lyricVisibility(el: Element): LyricVisibilityResult {
  const lineRect = el.getBoundingClientRect();
  const box = ui.lyricsScroll.getBoundingClientRect();
  const inView = lineRect.bottom > box.top + 1 && lineRect.top < box.bottom - 1;
  const clippedBelow = lineRect.bottom > box.bottom + 1;
  const aboveView = lineRect.bottom <= box.top + 1;
  return { inView, clippedBelow, aboveView };
}

function clearLyricsAutoScroll(): void {
  if (lyricsAutoScrollTimer) {
    window.clearTimeout(lyricsAutoScrollTimer);
    lyricsAutoScrollTimer = 0;
  }
  lyricsAutoScrolling = false;
}

function scrollLyricsTo(target: number, smooth: boolean): void {
  const container = ui.lyricsScroll;
  const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const clamped = Math.min(maxTop, Math.max(0, target));
  if (Math.abs(container.scrollTop - clamped) < 1) return;
  if (lyricsAutoScrollTimer) {
    window.clearTimeout(lyricsAutoScrollTimer);
    lyricsAutoScrollTimer = 0;
  }
  lyricsAutoScrolling = true;
  if (smooth) {
    container.scrollTo({ top: clamped, behavior: 'smooth' });
    lyricsAutoScrollTimer = window.setTimeout(clearLyricsAutoScroll, 700);
  } else {
    container.scrollTop = clamped;
    lyricsAutoScrollTimer = window.setTimeout(clearLyricsAutoScroll, 50);
  }
}

function scrollLyricToAnchor(el: Element, smooth: boolean): void {
  const container = ui.lyricsScroll;
  const lineRect = el.getBoundingClientRect();
  const box = container.getBoundingClientRect();
  const target = container.scrollTop + (lineRect.top - box.top) - (container.clientHeight * scrollAnchorRatio);
  scrollLyricsTo(target, smooth);
}

export function updateActiveLyric(mode?: string | boolean): void {
  const kind = readerKind();
  if (!kind || activeReaderLines.length === 0) return;
  const action = typeof mode === 'string' ? mode : (mode ? 'seek' : 'playback');
  const repeatPhase = getSentenceRepeatPhase();
  if (action === 'playback' && isSentenceRepeatActive() && (repeatPhase === 'fade' || repeatPhase === 'hold')) {
    return;
  }
  const media = kind === 'video' ? screen : audio;
  const time = Number.isFinite(media.currentTime) ? media.currentTime : 0;
  let index = -1;
  for (let i = 0; i < activeReaderLines.length; i += 1) {
    if (activeReaderLines[i].time <= time + 0.02) index = i;
    else break;
  }
  const repeatLineIdx = getSentenceRepeatLineIndex();
  if (action === 'playback' && isSentenceRepeatActive() && repeatLineIdx >= 0) {
    const startIdx = repeatLineIdx;
    const lastIdx = Math.min(activeReaderLines.length - 1, startIdx + getRepeatSpan() - 1);
    index = Math.max(startIdx, Math.min(lastIdx, index));
  }
  const prevIndex = state.activeLyric;
  if (action === 'playback' && index === prevIndex) return;
  state.activeLyric = index;
  const nodes = ui.lyricsBody.querySelectorAll('.lyric');
  nodes.forEach((node, i) => node.classList.toggle('current', i === index));
  const el = index >= 0 ? nodes[index] : null;

  if (action === 'click') {
    lyricsFollowing = true;
    return;
  }

  if (action === 'restore') {
    return;
  }

  if (action === 'seek' || action === 'init') {
    lyricsFollowing = true;
    if (el) scrollLyricToAnchor(el, false);
    else scrollLyricsTo(0, false);
    return;
  }

  if (action === 'enter') {
    lyricsFollowing = true;
    if (el) {
      const vis = lyricVisibility(el);
      if (!vis.inView || vis.clippedBelow) scrollLyricToAnchor(el, false);
    } else if (nodes[0] && !lyricVisibility(nodes[0]).inView) {
      scrollLyricsTo(0, false);
    }
    return;
  }

  if (!el) {
    if (lyricsFollowing) scrollLyricsTo(0, true);
    return;
  }

  const vis = lyricVisibility(el);
  if (lyricsFollowing) {
    if (vis.clippedBelow || (prevIndex > index && vis.aboveView)) {
      if (performance.now() >= manualScrollSuppressUntil) {
        scrollLyricToAnchor(el, true);
      }
    }
  } else if (vis.inView) {
    lyricsFollowing = true;
  }
}

function probe(url: string): Promise<boolean> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  });
}

export async function resolveLyricsBackground(): Promise<void> {
  const overGallery = state.lightbox && state.lightboxMode === 'gallery';
  const key = overGallery ? 'image' : ('cover\n' + (state.coverPath || ''));
  if (state.lyricsBgReady && key === state.lyricsBgKey) {
    paintLyricsBackground();
    return;
  }
  const token = ++bgToken;
  state.lyricsBgKey = key;
  if (overGallery) {
    state.lyricsBgUrl = '';
    state.lyricsBgReady = true;
    paintLyricsBackground();
    return;
  }
  if (state.coverPath) {
    const url = mediaUrl(state.coverPath);
    if (await probe(url)) {
      if (token !== bgToken) return;
      state.lyricsBgUrl = url;
      state.lyricsBgReady = true;
      paintLyricsBackground();
      return;
    }
  }
  if (token !== bgToken) return;
  state.lyricsBgUrl = '';
  state.lyricsBgReady = true;
  paintLyricsBackground();
}

export function paintLyricsBackground(): void {
  const overGallery = state.view === 'lyrics' && state.lightbox && state.lightboxMode === 'gallery' && state.queue.kind !== 'video';
  ui.viewLyrics.classList.toggle('over-image', overGallery);
  if (overGallery) {
    ui.viewLyrics.classList.remove('solid');
    return;
  }
  if (!state.lyricsBgUrl || state.queue.kind === 'video') {
    ui.viewLyrics.classList.add('solid');
    ui.lyricsBg.removeAttribute('src');
    return;
  }
  ui.viewLyrics.classList.remove('solid');
  if (ui.lyricsBg.getAttribute('src') !== state.lyricsBgUrl) ui.lyricsBg.src = state.lyricsBgUrl;
}

export function renderCover(): void {
  syncTaskbarMediaState();
  if (!state.coverPath) {
    if (ui.bottomLyricsCoverImg) {
      ui.bottomLyricsCoverImg.hidden = true;
      ui.bottomLyricsCoverImg.removeAttribute('src');
    }
    if (ui.bottomLyricsCoverPh) ui.bottomLyricsCoverPh.hidden = false;
    return;
  }
  const url = mediaUrl(state.coverPath);
  if (ui.bottomLyricsCoverImg) {
    if (ui.bottomLyricsCoverImg.getAttribute('src') !== url) ui.bottomLyricsCoverImg.src = url;
    ui.bottomLyricsCoverImg.hidden = false;
  }
  if (ui.bottomLyricsCoverPh) ui.bottomLyricsCoverPh.hidden = true;
}

export function hideCopyMenu(): void {
  hideContextMenu();
}

function copySelectedText(text: string): void {
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).catch(() => {
      try { document.execCommand('copy'); } catch { /* ignore */ }
    });
    return;
  }
  try { document.execCommand('copy'); } catch { /* ignore */ }
}

export function applyBottomBarHidden(): void {
  const hidden = state.bottomBarHidden === true;
  if (ui.bottomBar) ui.bottomBar.classList.toggle('collapsed', hidden);
  if (ui.bottomBarToggle) {
    const label = hidden ? t('bottom.toggleShow') : t('bottom.toggleHide');
    ui.bottomBarToggle.title = label;
    ui.bottomBarToggle.setAttribute('aria-label', label);
  }
}

export function updateBottomLyrics(force = false): void {
  if (!ui.bottomLyricsMain || !ui.bottomLyricsSub) return;

  const track = currentTrack();
  let mainText = '';
  let subText = '';
  let muted = false;

  if (!track) {
    mainText = t('media.notPlaying');
    muted = true;
  } else if (state.queue.kind === 'video') {
    if (state.view === 'lyrics') {
      mainText = track.title || fileTitle(track.path);
      const folder = getTrackFolder(track.path);
      const folderName = baseName(folder);
      if (!state.queue.standalone && folder) {
        let folderCount = 0;
        let folderPos = 0;
        for (const item of state.queue.tracks) {
          if (samePath(getTrackFolder(item.path), folder)) {
            folderCount += 1;
            if (samePath(item.path, track.path)) folderPos = folderCount;
          }
        }
        const parts: string[] = [];
        if (folderName) parts.push(folderName);
        if (folderCount > 0 && folderPos > 0) parts.push(`${folderPos} / ${folderCount}`);
        subText = parts.join(' · ');
      } else {
        subText = folderName;
      }
      muted = false;
    } else {
      const cues = state.activeCues || [];
      const ms = Number.isFinite(screen.currentTime) ? screen.currentTime * 1000 : 0;
      let primary = cues.find((cue) => ms >= cue.startMs && ms <= cue.endMs && cue.text);
      let lookupMs = ms;
      if (!primary && cues.length > 0) {
        let prevCue: SubtitleCue | null = null;
        let nextCue: SubtitleCue | null = null;
        for (let i = 0; i < cues.length; i += 1) {
          const c = cues[i];
          if (!c.text) continue;
          if (c.endMs <= ms) prevCue = c;
          else if (c.startMs > ms) {
            nextCue = c;
            break;
          }
        }
        if (prevCue && nextCue && (nextCue.startMs - prevCue.endMs) <= 1000) {
          primary = prevCue;
          lookupMs = Math.max(prevCue.startMs, prevCue.endMs - 1);
        }
      }
      if (primary) {
        if (Array.isArray(state.secondaryCues) && state.secondaryCues.length > 0) {
          mainText = primary.text.replace(/\r?\n/g, ' ');
          const sec = state.secondaryCues.find((cue) => lookupMs >= cue.startMs && lookupMs <= cue.endMs && cue.text);
          if (sec) subText = sec.text.replace(/\r?\n/g, ' ');
        } else {
          const parts = String(primary.text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
          mainText = parts[0] || '';
          subText = parts.slice(1).join(' ');
        }
      } else if (cues.length > 0) {
        mainText = '';
        subText = '';
      } else {
        mainText = track.title || '';
        muted = true;
      }
    }
  } else {
    if (state.view === 'lyrics') {
      mainText = track.title || '';
      const metaParts = [track.artist, track.album].filter((s) => !!s && s.trim().length > 0);
      subText = metaParts.join(' · ');
      muted = false;
    } else {
      const parsed = state.lyricsParsed as unknown as LyricsModel | null;
      if (parsed?.mode === 'timed' && Array.isArray(parsed.lines) && parsed.lines.length > 0) {
        const time = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
        let index = -1;
        for (let i = 0; i < parsed.lines.length; i += 1) {
          if (parsed.lines[i].time <= time + 0.02) index = i;
          else break;
        }
        const line = index >= 0 ? parsed.lines[index] : null;
        if (line && line.text) {
          mainText = line.text;
          if (line.translation) {
            subText = line.translation.replace(/\r?\n/g, ' ');
          }
        } else {
          mainText = track.title || '';
          subText = track.artist || '';
          muted = true;
        }
      } else if (parsed?.mode === 'plain' && parsed.text) {
        mainText = track.title || '';
        subText = parsed.text.split(/\r?\n/).find((l) => l.trim()) || '';
      } else if (parsed?.mode === 'loading') {
        mainText = track.title || '';
        muted = true;
      } else {
        mainText = track.title || '';
        subText = t('lyrics.noLyrics');
        muted = true;
      }
    }
  }

  const isVideoTrigger = !!track && state.queue.kind === 'video' && state.view === 'lyrics' && !state.queue.standalone;
  const key = (muted ? '1|' : '0|') + (isVideoTrigger ? '1|' : '0|') + mainText + '\n' + subText;
  if (!force && key === lastBottomLyricKey) return;
  lastBottomLyricKey = key;

  ui.bottomLyricsMain.textContent = mainText;
  ui.bottomLyricsMain.classList.toggle('muted', muted);
  ui.bottomLyricsSub.textContent = subText;
  ui.bottomLyricsSub.hidden = !subText;
  if (ui.bottomLyricsText) {
    ui.bottomLyricsText.classList.toggle('video-info-trigger', isVideoTrigger);
    if (isVideoTrigger) {
      ui.bottomLyricsText.title = t('media.folderPlaylistTip');
      ui.bottomLyricsText.setAttribute('role', 'button');
      ui.bottomLyricsText.setAttribute('tabindex', '0');
    } else {
      ui.bottomLyricsText.removeAttribute('title');
      ui.bottomLyricsText.removeAttribute('role');
      ui.bottomLyricsText.removeAttribute('tabindex');
    }
  }
}

export function bindLyricsEvents(): void {
  bindWordCardAndDictMenu();
  ui.stageCollapseBtn.addEventListener('click', () => {
    if (state.queue.kind === 'video' && state.subtitleReading) {
      hooks.exitSubtitleReading();
      return;
    }
    hooks.toggleStage();
  });

  ui.lyricsTrBtn.addEventListener('click', () => {
    state.showTranslation = !state.showTranslation;
    updateTranslationToggle();
    saveNow();
    if (lyricsFollowing && state.activeLyric >= 0) {
      const nodes = ui.lyricsBody.querySelectorAll('.lyric');
      const el = nodes[state.activeLyric];
      if (el && !lyricVisibility(el).inView) scrollLyricToAnchor(el, false);
    }
  });

  ui.lyricsBody.addEventListener('click', (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const word = target?.closest<HTMLElement>('.lyric-word');
    if (word && ui.lyricsBody.contains(word)) {
      event.stopPropagation();
      word.blur();
      showWord(word);
      return;
    }
    const jump = target?.closest<HTMLElement>('[data-jump]');
    const kind = readerKind();
    if (!jump || !kind || !currentTrack()) return;
    const jumpIdx = Number(jump.dataset.jump);
    const item = activeReaderLines[jumpIdx];
    if (!item) return;
    if (isSentenceRepeatActive()) {
      jumpSentenceRepeatToLine(jumpIdx);
    }
    const media = activeMedia();
    state.userPaused = false;
    media.currentTime = item.time;
    if (media.paused) media.play().catch(() => {});
    updateActiveLyric('click');
  });

  const markManualLyricsScroll = (): void => {
    manualScrollSuppressUntil = performance.now() + MANUAL_SCROLL_SUPPRESS_MS;
  };
  const onManualLyricsInput = (): void => {
    if (lyricsAutoScrolling) clearLyricsAutoScroll();
    markManualLyricsScroll();
  };
  ui.lyricsScroll.addEventListener('wheel', onManualLyricsInput, { passive: true });
  ui.lyricsScroll.addEventListener('touchstart', onManualLyricsInput, { passive: true });
  ui.lyricsScroll.addEventListener('pointerdown', onManualLyricsInput);
  ui.lyricsScroll.addEventListener('scrollend', clearLyricsAutoScroll);
  ui.lyricsScroll.addEventListener('scroll', () => {
    if (lyricsAutoScrolling) return;
    markManualLyricsScroll();
    if (!readerKind() || activeReaderLines.length === 0) return;
    const nodes = ui.lyricsBody.querySelectorAll('.lyric');
    if (state.activeLyric >= 0 && nodes[state.activeLyric]) {
      lyricsFollowing = lyricVisibility(nodes[state.activeLyric]).inView;
    } else if (nodes[0]) {
      lyricsFollowing = lyricVisibility(nodes[0]).inView || ui.lyricsScroll.scrollTop <= 10;
    }
    saveReaderScrollState();
  }, { passive: true });

  ui.viewLyrics.addEventListener('contextmenu', (event: MouseEvent) => {
    if (state.view !== 'lyrics') return;
    if (event.target instanceof Element && event.target.closest('#lyricsNotePane')) return;
    const selection = window.getSelection();
    const text = selection ? selection.toString() : '';
    if (text && selection && selection.rangeCount) {
      const ancestor = selection.getRangeAt(0).commonAncestorContainer;
      if (ui.viewLyrics.contains(ancestor)) {
        event.preventDefault();
        showContextMenu(event.clientX, event.clientY, [
          {
            label: t('pictures.menuCopy'),
            onSelect: () => copySelectedText(text)
          }
        ]);
        return;
      }
    }
    event.preventDefault();
    showDictMenu(event.clientX, event.clientY);
  });

  ui.lyricsNoteToggle?.addEventListener('click', async () => {
    const nextOpen = !lyricsNoteOpen;
    if (!nextOpen) await saveLyricsNoteNow();
    lyricsNoteOpen = nextOpen;
    const track = currentTrack();
    if (lyricsNoteOpen && track) {
      await syncLyricsNoteForTrack(track, { open: true, focus: false });
    } else {
      updateLyricsNoteChrome();
    }
  });

  window.addEventListener('blur', () => { saveLyricsNoteNow(); });
  window.addEventListener('pagehide', () => { saveLyricsNoteNow(); });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) saveLyricsNoteNow();
  });

  ui.bottomBarToggle?.addEventListener('click', () => {
    state.bottomBarHidden = !state.bottomBarHidden;
    applyBottomBarHidden();
    saveNow();
  });

  ui.sentenceRepeatBtn?.addEventListener('click', toggleSentenceRepeat);
  ui.repeatFloatClose?.addEventListener('click', stopSentenceRepeat);
  ui.repeatSpanDec?.addEventListener('click', () => {
    state.sentenceRepeatSpan = Math.max(1, (state.sentenceRepeatSpan || 1) - 1);
    syncSentenceRepeatUi();
    saveNow();
  });
  ui.repeatSpanInc?.addEventListener('click', () => {
    state.sentenceRepeatSpan = Math.min(10, (state.sentenceRepeatSpan || 1) + 1);
    syncSentenceRepeatUi();
    saveNow();
  });
  ui.repeatCountDec?.addEventListener('click', () => {
    state.sentenceRepeatCount = Math.max(1, (state.sentenceRepeatCount || 3) - 1);
    syncSentenceRepeatUi();
    saveNow();
  });
  ui.repeatCountInc?.addEventListener('click', () => {
    state.sentenceRepeatCount = Math.min(20, (state.sentenceRepeatCount || 3) + 1);
    syncSentenceRepeatUi();
    saveNow();
  });
  ui.repeatPauseDec?.addEventListener('click', () => {
    state.sentenceRepeatPauseSec = Math.max(0, Math.round(((state.sentenceRepeatPauseSec ?? 1.5) - 0.5) * 2) / 2);
    syncSentenceRepeatUi();
    saveNow();
  });
  ui.repeatPauseInc?.addEventListener('click', () => {
    state.sentenceRepeatPauseSec = Math.min(15, Math.round(((state.sentenceRepeatPauseSec ?? 1.5) + 0.5) * 2) / 2);
    syncSentenceRepeatUi();
    saveNow();
  });
}

configureDictionaryCardContext({
  getReaderKind: readerKind,
  getActiveReaderLines: () => activeReaderLines,
  hasLyricsNote: () => lyricsNoteExists,
  openOrCreateLyricsNote: (track: MediaTrackMeta) => {
    syncLyricsNoteForTrack(track, { createIfMissing: true, open: true, focus: true });
  }
});

configureSentenceRepeatContext({
  getReaderKind: readerKind,
  getActiveReaderLines: () => activeReaderLines,
  updateActiveLyric
});
