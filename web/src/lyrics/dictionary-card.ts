import { t } from '../i18n.js';
import { pushModal, popModal, isModalOpen } from '../modal.js';
import {
  formatMeaningHtml,
  getConfigFieldsForDict,
  renderGlossGroupHtml,
  resolveDictConfig,
  splitStructuredMeaningLines
} from '../../vendor/dict/index.js';
import type { DictDisplayConfig } from '../../vendor/dict/index.js';
import {
  bridge, ui, state, hooks,
  activeMedia, currentTrack, esc, positionPopup, saveNow
} from '../state.js';
import type {
  DictionaryInfo,
  DictionaryListState,
  MediaTrackMeta,
  SpeechVoicesResponse,
  WordDetailResponse
} from '../types/bridge.js';

export { formatMeaningHtml, splitStructuredMeaningLines };

export interface DictionaryCardReaderLine {
  text: string;
}

export interface DictionaryCardContext {
  getReaderKind: () => '' | 'audio' | 'video';
  getActiveReaderLines: () => readonly DictionaryCardReaderLine[];
  hasLyricsNote: () => boolean;
  openOrCreateLyricsNote: (track: MediaTrackMeta) => void;
}

interface AnalyzedWordItem {
  start: number;
  length: number;
  baseForm?: string;
  surface?: string;
  reading?: string;
  partOfSpeech?: string;
}

interface AnalyzeLineRow {
  index: number;
  words?: AnalyzedWordItem[];
}

interface AnalyzeLinesPayload {
  ready?: boolean;
  lines?: AnalyzeLineRow[];
}

interface SetEnabledDictionariesResponse {
  ready?: boolean;
  enabled?: string[];
}

interface SelectVoiceResponse {
  ok?: boolean;
  selectedId?: string;
}

let lookupToken = 0;
let wordToken = 0;
let dictChain: Promise<void> = Promise.resolve();
let wordCardBound = false;
let wordCardDismissedOnDown = false;
let dictRemovingId = '';
let dictConfigId = '';
let lastWordHeaderHtml = '';
let lastWordDetail: WordDetailResponse | null = null;

const dictModal = document.getElementById('dictModal');
const dictModalBody = document.getElementById('dictModalBody');
const dictModalCloseBtn = document.getElementById('dictModalCloseBtn') as HTMLButtonElement | null;

let ctx: DictionaryCardContext = {
  getReaderKind: () => '',
  getActiveReaderLines: () => [],
  hasLyricsNote: () => false,
  openOrCreateLyricsNote: () => {}
};

export function configureDictionaryCardContext(next: DictionaryCardContext): void {
  ctx = next;
}

export function consumeWordCardDismissedOnDown(): boolean {
  if (!wordCardDismissedOnDown) return false;
  wordCardDismissedOnDown = false;
  return true;
}

function emitDictChanged(): void {
  window.dispatchEvent(new CustomEvent('viwer:dict-changed'));
}

export function dismissWordCard(): boolean {
  if (!ui.wordCard || ui.wordCard.hidden) return false;
  ui.wordCard.hidden = true;
  ui.wordCardBody.innerHTML = '';
  lastWordHeaderHtml = '';
  lastWordDetail = null;
  wordToken += 1;
  return true;
}

export function hideDictMenu(): void {
  if (ui.dictMenu) ui.dictMenu.hidden = true;
}

export function isDictPanelOpen(): boolean {
  return isModalOpen('dict');
}

export function closeDictPanel(force = false): void {
  if (!isDictPanelOpen()) return;
  if (!force && dictConfigId) {
    dictConfigId = '';
    renderDictPanel();
    return;
  }
  popModal('dict');
}

export function refreshDictPanelI18n(): void {
  if (isDictPanelOpen()) renderDictPanel();
}

export function openDictPanel(): void {
  if (!dictModal) return;
  hooks.hideAllMenus();
  dictConfigId = '';
  renderDictPanel();
  pushModal({
    id: 'dict',
    element: dictModal,
    beforeClose: (reason) => {
      if (reason === 'escape' && dictConfigId) {
        dictConfigId = '';
        renderDictPanel();
        return false;
      }
    },
    onClose: () => {
      dictConfigId = '';
    }
  });
  dictChain = dictChain.then(async () => {
    await refreshDictCatalog();
    if (isDictPanelOpen()) renderDictPanel();
  }).catch(() => {});
  void prepareVoices();
}

function renderWordHtml(text: string, words: readonly AnalyzedWordItem[] | null | undefined): string {
  if (!words || words.length === 0) return esc(text);
  const ordered = words.slice().sort((a, b) => a.start - b.start);
  let html = '';
  let cursor = 0;
  for (const word of ordered) {
    const start = word.start;
    const end = start + word.length;
    if (start < cursor || end > text.length || end <= start) continue;
    html += esc(text.slice(cursor, start));
    html += '<button type="button" class="lyric-word" data-base="' + esc(word.baseForm || '') + '" data-surface="' + esc(word.surface || text.slice(start, end)) + '" data-reading="' + esc(word.reading || '') + '" data-pos="' + esc(word.partOfSpeech || '') + '">' + esc(text.slice(start, end)) + '</button>';
    cursor = end;
  }
  html += esc(text.slice(cursor));
  return html;
}

function applyLineWords(index: number, words: readonly AnalyzedWordItem[]): void {
  const line = ctx.getActiveReaderLines()[index];
  const main = ui.lyricsBody.querySelector('.lyric[data-line="' + index + '"] .lyric-main');
  if (!line || !main) return;
  main.innerHTML = renderWordHtml(line.text || '', words);
}

function restorePlainMains(): void {
  ctx.getActiveReaderLines().forEach((line, index) => {
    const main = ui.lyricsBody.querySelector('.lyric[data-line="' + index + '"] .lyric-main');
    if (main) main.textContent = line.text || '';
  });
}

export function scheduleLyricLookup(): void {
  const token = ++lookupToken;
  const lines = ctx.getActiveReaderLines();
  if (!ctx.getReaderKind() || lines.length === 0) return;
  if (!state.dictReady || state.enabledDictionaries.length === 0) {
    restorePlainMains();
    return;
  }
  const order: number[] = [];
  const center = Math.max(0, state.activeLyric);
  for (let distance = 0; distance < lines.length; distance += 1) {
    if (center + distance < lines.length) order.push(center + distance);
    if (distance && center - distance >= 0) order.push(center - distance);
  }
  const run = async (): Promise<void> => {
    for (let offset = 0; offset < order.length; offset += 20) {
      if (token !== lookupToken) return;
      const currentLines = ctx.getActiveReaderLines();
      const slice = order.slice(offset, offset + 20).map((index) => ({
        index,
        text: currentLines[index]?.text || ''
      }));
      let result: AnalyzeLinesPayload | null;
      try {
        result = JSON.parse(await bridge.analyzeLines(JSON.stringify({ lines: slice }))) as AnalyzeLinesPayload;
      } catch {
        return;
      }
      if (token !== lookupToken || !result || !Array.isArray(result.lines)) return;
      if (!result.ready) {
        restorePlainMains();
        return;
      }
      for (const row of result.lines) applyLineWords(row.index, row.words || []);
    }
  };
  run();
}

function renderDictMenu(): void {
  const parts: string[] = [];
  const isVideo = state.queue.kind === 'video';
  const isVideoNormal = isVideo && !state.subtitleReading;
  const videoFolder = isVideo ? (state.queue.folderPath || state.videoFolder || '') : '';

  if (currentTrack()) {
    const label = ctx.hasLyricsNote() ? t('lyrics.openNote') : t('lyrics.addNote');
    parts.push('<button type="button" data-lyrics-note="1">' + esc(label) + '</button>');
  }
  if (isVideo && videoFolder) {
    parts.push('<button type="button" data-open-video-playlist="1">' + esc(t('lyrics.openVideoPlaylist')) + '</button>');
  }
  if (isVideoNormal) {
    if (parts.length > 0) parts.push('<div class="menu-sep"></div>');
    const below = !!state.videoSubtitleBelow;
    parts.push(
      '<button type="button" class="menu-check-item" data-video-sub-below="1" role="menuitemcheckbox" aria-checked="' + (below ? 'true' : 'false') + '">'
      + '<span class="menu-check">' + (below ? '✓' : '') + '</span>'
      + '<span class="menu-check-text">' + esc(t('lyrics.videoSubBelow')) + '</span>'
      + '</button>'
    );
  } else {
    if (parts.length > 0) parts.push('<div class="menu-sep"></div>');
    parts.push('<button type="button" data-dict-manage="1">' + esc(t('lyrics.dictManageMenu')) + '</button>');
  }

  if (isVideo && state.subtitleReading) {
    const clarityPresets = [30, 50, 75, 100];
    const currentClarity = clarityPresets.includes(state.subtitleReadingClarity) ? state.subtitleReadingClarity : 30;
    const clarityButtons = clarityPresets.map((pct) => {
      const on = pct === currentClarity;
      return '<button type="button" class="menu-check-item" data-video-clarity="' + pct + '" role="menuitemradio" aria-checked="' + (on ? 'true' : 'false') + '"><span class="menu-check">' + (on ? '✓' : '') + '</span><span class="menu-check-text">' + pct + '%</span></button>';
    }).join('');
    parts.push('<div class="menu-sep"></div>');
    parts.push(
      '<div class="menu-sub-wrap">'
      + '<button type="button" class="menu-sub-trigger" data-clarity-submenu="1"><span>' + esc(t('lyrics.videoClarityMenu')) + '</span><span class="menu-sub-arrow" aria-hidden="true">▸</span></button>'
      + '<div class="image-menu menu-sub-panel">' + clarityButtons + '</div>'
      + '</div>'
    );
  }

  ui.dictMenu.innerHTML = parts.join('');
}

function renderDictConfigPage(dict: DictionaryInfo): string {
  const cfg = resolveDictConfig(state.dictionaryConfigs[dict.id]);
  const fields = getConfigFieldsForDict(dict.capabilities, dict.format);
  const formatBadge = dict.format && dict.format !== 'legacy'
    ? '<span class="dict-cfg-format">' + esc(dict.format) + '</span>'
    : '';

  const rows = fields.map((field) => {
    const label = esc(t(field.i18nKey));
    if (field.kind === 'boolean') {
      const checked = !!cfg[field.key];
      return (
        '<button type="button" class="dict-cfg-row" data-dict-cfg-bool="' + esc(field.key) + '" role="switch" aria-checked="' + (checked ? 'true' : 'false') + '">'
        + '<span class="dict-cfg-label">' + label + '</span>'
        + '<span class="dict-cfg-switch' + (checked ? ' on' : '') + '" aria-hidden="true"><span class="dict-cfg-knob"></span></span>'
        + '</button>'
      );
    }
    const val = Number(cfg[field.key] ?? 0);
    return (
      '<label class="dict-cfg-row dict-cfg-num-row">'
      + '<span class="dict-cfg-label">' + label + '</span>'
      + '<input type="number" class="dict-cfg-num" data-dict-cfg-num="' + esc(field.key) + '" min="' + (field.min ?? 0) + '" max="' + (field.max ?? 32) + '" value="' + val + '" />'
      + '</label>'
    );
  }).join('');

  return (
    '<section class="dict-section dict-cfg-page">'
    + '<div class="dict-cfg-head">'
    + '<button type="button" class="quiet-btn dict-cfg-back-btn" data-dict-cfg-back="1">← ' + esc(t('lyrics.dictConfigBack')) + '</button>'
    + '<div class="dict-cfg-title-wrap">'
    + '<span class="dict-cfg-title" title="' + esc(dict.name || dict.id) + '">' + esc(dict.name || dict.id) + '</span>'
    + formatBadge
    + '</div>'
    + '<button type="button" class="quiet-btn" data-dict-cfg-reset="1">' + esc(t('lyrics.dictConfigReset')) + '</button>'
    + '</div>'
    + '<div class="dict-section-head">'
    + '<span class="dict-section-title">' + esc(t('lyrics.dictConfigDisplayTitle')) + '</span>'
    + '</div>'
    + '<div class="dict-cfg-list">' + rows + '</div>'
    + '</section>'
  );
}

function renderDictPanel(): void {
  if (!dictModalBody) return;
  const prevScrollTop = dictModalBody.scrollTop;

  if (dictConfigId) {
    const target = state.dictCatalog.find((d) => d.id === dictConfigId);
    if (target) {
      dictModalBody.innerHTML = renderDictConfigPage(target);
      dictModalBody.scrollTop = 0;
      return;
    }
    dictConfigId = '';
  }

  const parts: string[] = [];

  // Section 1: Dictionaries
  const restoreBtn = state.dictMissingDefaults > 0
    ? '<button type="button" class="quiet-btn" data-dict-restore="1">' + esc(t('lyrics.dictRestoreDefaults')) + '</button>'
    : '';
  const statusInline = state.dictLoading
    ? '<span class="dict-status-inline">' + esc(t('lyrics.dictLoading')) + '</span>'
    : '';
  parts.push(
    '<section class="dict-section">'
    + '<div class="dict-section-head">'
    + '<span class="dict-section-title">' + esc(t('lyrics.dictLabel')) + statusInline + '</span>'
    + '<div class="dict-section-actions">'
    + restoreBtn
    + '<button type="button" class="quiet-btn" data-dict-open-folder="1">' + esc(t('lyrics.dictOpenFolder')) + '</button>'
    + '<button type="button" class="quiet-btn" data-dict-import="1">' + esc(t('lyrics.dictImport')) + '</button>'
    + '</div>'
    + '</div>'
  );

  if (!state.dictCatalog.length && !state.dictBuilding.length) {
    parts.push('<div class="dict-empty-box">' + esc(t('lyrics.dictEmpty')) + '</div>');
  } else {
    const multiEnabled = state.enabledDictionaries.length > 1;
    const rows: string[] = [];
    for (const dict of state.dictCatalog) {
      const orderIdx = state.enabledDictionaries.indexOf(dict.id);
      const on = orderIdx >= 0;
      const mark = state.dictLoading && on
        ? '…'
        : (on ? (multiEnabled ? String(orderIdx + 1) : '✓') : '');
      const removing = dictRemovingId === dict.id;
      rows.push(
        '<div class="dict-row' + (on ? ' enabled' : '') + '">'
        + '<button type="button" class="dict-toggle-btn" data-dict="' + esc(dict.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '" title="' + esc(dict.id) + '">'
        + '<span class="dict-check-badge">' + esc(mark) + '</span>'
        + '<span class="dict-row-name">' + esc(dict.name || dict.id) + '</span>'
        + '</button>'
        + '<button type="button" class="dict-config-btn" data-dict-config="' + esc(dict.id) + '">'
        + esc(t('lyrics.dictConfig'))
        + '</button>'
        + '<button type="button" class="dict-remove-btn" data-dict-remove="' + esc(dict.id) + '"' + (removing ? ' disabled' : '') + '>'
        + esc(t('lyrics.dictRemove'))
        + '</button>'
        + '</div>'
      );
    }
    parts.push('<div class="dict-list">' + rows.join('') + '</div>');
  }

  if (state.dictBuilding.length > 0) {
    const names = state.dictBuilding.map((item) => item.name || item.id).join('、');
    parts.push('<p class="dict-panel-note">' + esc(t('lyrics.dictBuilding', { names })) + '</p>');
  }
  if (state.dictError) parts.push('<p class="dict-panel-error">' + esc(state.dictError) + '</p>');
  parts.push('</section>');

  // Section 2: Dictionary Speech
  const voiceItems: string[] = [];
  for (const voice of state.speechVoices) {
    const on = voice.id === state.speechVoiceId;
    voiceItems.push(
      '<button type="button" class="dict-speech-option' + (on ? ' active' : '') + '" data-voice-id="' + esc(voice.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '">'
      + '<span class="dict-speech-radio" aria-hidden="true"></span>'
      + '<span class="dict-speech-name">' + esc(voice.name) + '</span>'
      + '</button>'
    );
  }
  const speechHint = state.speechVoices.length === 0
    ? (state.speechWarning || t('lyrics.speechSystemHint'))
    : t('lyrics.speechSystemHint');

  parts.push(
    '<section class="dict-section">'
    + '<div class="dict-section-head">'
    + '<span class="dict-section-title">' + esc(t('lyrics.dictSpeechMenu')) + '</span>'
    + '</div>'
    + (voiceItems.length > 0 ? '<div class="dict-speech-list">' + voiceItems.join('') + '</div>' : '')
    + '<p class="dict-speech-hint">' + esc(speechHint) + '</p>'
    + '</section>'
  );

  dictModalBody.innerHTML = parts.join('');
  dictModalBody.scrollTop = prevScrollTop;
}

async function refreshDictCatalog(): Promise<void> {
  try {
    const payload = JSON.parse(await bridge.listDictionaries()) as DictionaryListState | null;
    state.dictCatalog = Array.isArray(payload?.dictionaries) ? payload.dictionaries : [];
    state.dictBuilding = Array.isArray(payload?.building) ? payload.building : [];
    state.dictError = typeof payload?.lastError === 'string' ? payload.lastError : '';
    state.dictMissingDefaults = typeof payload?.missingDefaultsCount === 'number' ? payload.missingDefaultsCount : 0;
  } catch {
    state.dictCatalog = [];
    state.dictBuilding = [];
    state.dictError = '';
    state.dictMissingDefaults = 0;
  }
}

async function applyEnabledDictionaries(
  ids: string[],
  { persist = true }: { persist?: boolean } = {}
): Promise<void> {
  if (persist) {
    state.enabledDictionaries = ids;
  }
  state.dictLoading = ids.length > 0;
  state.dictReady = false;
  if (persist) saveNow();
  if (isDictPanelOpen()) renderDictPanel();
  dismissWordCard();
  let result: SetEnabledDictionariesResponse = { ready: false };
  try {
    result = JSON.parse(await bridge.setEnabledDictionaries(JSON.stringify({ ids, persist }))) as SetEnabledDictionariesResponse;
  } catch {
    result = { ready: false };
  }
  state.dictLoading = false;
  state.dictReady = !!result.ready && ids.length > 0;
  if (persist && Array.isArray(result.enabled)) {
    state.enabledDictionaries = result.enabled;
    saveNow();
  }
  if (isDictPanelOpen()) renderDictPanel();
  scheduleLyricLookup();
  emitDictChanged();
}

function toggleDictionary(id: string): void {
  const next = new Set(state.enabledDictionaries);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  const ids = [...next];
  dictChain = dictChain.then(() => applyEnabledDictionaries(ids, { persist: true })).catch(() => {});
}

function removeDictionary(id: string): void {
  if (!id || dictRemovingId) return;
  dictRemovingId = id;
  if (isDictPanelOpen()) renderDictPanel();
  dictChain = dictChain.then(async () => {
    try {
      await bridge.removeDictionary(id);
      await refreshDictCatalog();
      const known = new Set(state.dictCatalog.map((d) => d.id));
      const nextEnabled = state.enabledDictionaries.filter((item) => item !== id && known.has(item));
      if (nextEnabled.length !== state.enabledDictionaries.length) {
        state.enabledDictionaries = nextEnabled;
        saveNow();
      }
      state.dictReady = state.dictCatalog.some((d) => d.enabled);
      dismissWordCard();
      scheduleLyricLookup();
      emitDictChanged();
    } finally {
      dictRemovingId = '';
      if (isDictPanelOpen()) renderDictPanel();
    }
  }).catch(() => {
    dictRemovingId = '';
    if (isDictPanelOpen()) renderDictPanel();
  });
}

export function prepareDictionaries(): void {
  dictChain = dictChain.then(async () => {
    await refreshDictCatalog();
    const known = new Set(state.dictCatalog.map((dict) => dict.id));
    const enabled = state.enabledDictionaries.filter((id) => known.has(id));
    if (!enabled.length) {
      state.dictReady = false;
      state.dictLoading = false;
      if (isDictPanelOpen()) renderDictPanel();
      return;
    }
    await applyEnabledDictionaries(enabled, { persist: false });
  }).catch(() => {});
}

export function onDictionariesChanged(): void {
  dictChain = dictChain.then(async () => {
    await refreshDictCatalog();
    const known = new Set(state.dictCatalog.map((dict) => dict.id));
    const filtered = state.enabledDictionaries.filter((id) => known.has(id));
    if (filtered.length !== state.enabledDictionaries.length) {
      state.enabledDictionaries = filtered;
      saveNow();
    }
    if (isDictPanelOpen()) renderDictPanel();
    const needApply = state.enabledDictionaries.some((id) => {
      const hit = state.dictCatalog.find((dict) => dict.id === id);
      return hit && !hit.enabled;
    });
    if (needApply) {
      if (state.enabledDictionaries.length > 0) {
        await applyEnabledDictionaries(state.enabledDictionaries, { persist: false });
      }
    } else if (state.enabledDictionaries.length === 0 && state.dictReady) {
      state.dictReady = false;
      scheduleLyricLookup();
      emitDictChanged();
    }
  }).catch(() => {});
}

export async function prepareVoices(): Promise<void> {
  try {
    const payload = JSON.parse(await bridge.listVoices()) as SpeechVoicesResponse | null;
    state.speechVoices = Array.isArray(payload?.voices) ? payload.voices : [];
    state.speechWarning = typeof payload?.warning === 'string' ? payload.warning : '';
    const hostSelected = typeof payload?.selectedId === 'string' ? payload.selectedId : '';
    if (hostSelected && state.speechVoices.some((v) => v.id === hostSelected)) {
      state.speechVoiceId = hostSelected;
    } else {
      state.speechVoiceId = '';
    }
    if (isDictPanelOpen()) renderDictPanel();
  } catch {
    state.speechVoices = [];
    state.speechWarning = '';
    state.speechVoiceId = '';
  }
}

async function selectVoice(id: string): Promise<void> {
  if (!id) return;
  const nextId = id === state.speechVoiceId ? '' : id;
  try {
    const res = JSON.parse(await bridge.selectVoice(nextId)) as SelectVoiceResponse | null;
    if (res?.ok) {
      state.speechVoiceId = typeof res.selectedId === 'string' ? res.selectedId : nextId;
      saveNow();
      if (isDictPanelOpen()) renderDictPanel();
    }
  } catch {
    // Ignore voice selection errors.
  }
}

function speakText(text: string): void {
  if (!text || !state.speechVoiceId || state.speechVoices.length === 0) return;
  bridge.speakWord(text).catch(() => {});
}

export function showDictMenu(x: number, y: number): void {
  hooks.hideAllMenus();
  renderDictMenu();
  positionPopup(ui.dictMenu, x, y);
  const rect = ui.dictMenu.getBoundingClientRect();
  const flip = rect.right + 200 > window.innerWidth;
  ui.dictMenu.querySelectorAll('.menu-sub-wrap').forEach((subWrap) => {
    subWrap.classList.toggle('flip-left', flip);
  });
}

export function applyVideoReadingClarity(): void {
  const val = [30, 50, 75, 100].includes(state.subtitleReadingClarity) ? state.subtitleReadingClarity : 30;
  if (ui.viewLyrics) ui.viewLyrics.dataset.videoClarity = String(val);
}

function renderWordCardContent(): void {
  if (!ui.wordCard || ui.wordCard.hidden || !lastWordHeaderHtml) return;
  const groups = lastWordDetail && Array.isArray(lastWordDetail.groups) ? lastWordDetail.groups : [];
  let body = lastWordHeaderHtml;
  if (!groups.length) {
    body += '<p class="word-empty">' + esc(t('lyrics.wordEmpty')) + '</p>';
  } else {
    body += groups.map((group) =>
      renderGlossGroupHtml(group, state.dictionaryConfigs[group.id || ''])
    ).join('');
  }
  ui.wordCardBody.innerHTML = body;
}

function buildWordHeaderHtml(
  surface: string,
  baseForm: string,
  reading: string,
  pos: string
): string {
  const head = baseForm && baseForm !== surface
    ? esc(surface) + ' <span class="word-base">→ ' + esc(baseForm) + '</span>'
    : esc(surface || baseForm);
  const spoken = reading || baseForm || surface;
  const canSpeak = !!state.speechVoiceId && state.speechVoices.length > 0 && !!spoken;
  const speakTitle = canSpeak
    ? t('lyrics.speakTitle')
    : (state.speechVoices.length === 0
      ? (state.speechWarning || t('lyrics.noVoice'))
      : t('lyrics.speechDisabled'));
  const speakBtn = '<button type="button" class="word-speak-btn" data-speak="' + esc(spoken) + '" title="' + esc(speakTitle) + '" aria-label="' + esc(t('lyrics.speakTitle')) + '"' + (canSpeak ? '' : ' disabled') + '><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M4 9v6h4l5 4V5L8 9H4zm11.5 3a3.5 3.5 0 0 0-1.8-3.1v6.2A3.5 3.5 0 0 0 15.5 12zm2.5 0a6 6 0 0 1-3 5.2v-1.7a4.5 4.5 0 0 0 0-7V6.8A6 6 0 0 1 18 12z"/></svg></button>';
  return '<div class="word-head-row"><p class="word-head">' + head + '</p>' + speakBtn + '</div>'
    + (reading ? '<p class="word-reading">' + esc(reading) + '</p>' : '')
    + (pos ? '<p class="word-pos">' + esc(pos) + '</p>' : '');
}

function resolveAuthoritativeReading(
  detail: WordDetailResponse | null,
  surface: string,
  baseForm: string,
  fallbackReading: string
): string {
  if (!detail || !Array.isArray(detail.groups)) return fallbackReading;
  for (const group of detail.groups) {
    for (const entry of group.entries || []) {
      const expr = entry.expression || '';
      const r = (entry.reading || '').trim();
      if (r && (expr === surface || expr === baseForm)) {
        return r;
      }
    }
  }
  return fallbackReading;
}

export async function showWord(button: HTMLElement): Promise<void> {
  const token = ++wordToken;
  const surface = button.dataset.surface || '';
  const baseForm = button.dataset.base || surface;
  const initialReading = button.dataset.reading || '';
  const pos = button.dataset.pos || '';
  ui.wordCard.hidden = false;
  lastWordHeaderHtml = buildWordHeaderHtml(surface, baseForm, initialReading, pos);
  lastWordDetail = null;
  ui.wordCardBody.innerHTML = lastWordHeaderHtml + '<p class="word-loading">' + esc(t('lyrics.wordLoading')) + '</p>';
  let detail: WordDetailResponse | null;
  try {
    detail = JSON.parse(await bridge.lookupWord(JSON.stringify({ surface, baseForm, reading: initialReading }))) as WordDetailResponse;
  } catch {
    detail = null;
  }
  if (token !== wordToken) return;
  const resolvedReading = resolveAuthoritativeReading(detail, surface, baseForm, initialReading);
  lastWordHeaderHtml = buildWordHeaderHtml(surface, baseForm, resolvedReading, pos);
  lastWordDetail = detail;
  renderWordCardContent();
  const spoken = resolvedReading || baseForm || surface;
  const canSpeak = !!state.speechVoiceId && state.speechVoices.length > 0 && !!spoken;
  if (canSpeak && activeMedia().paused) speakText(spoken);
}

export function bindWordCardAndDictMenu(): void {
  if (wordCardBound) return;
  wordCardBound = true;

  ui.wordCardClose?.addEventListener('click', () => dismissWordCard());

  ui.wordCard?.addEventListener('contextmenu', (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    dismissWordCard();
  });

  ui.wordCardBody?.addEventListener('click', (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const speakBtn = target?.closest<HTMLButtonElement>('.word-speak-btn');
    if (!speakBtn || speakBtn.disabled) return;
    speakText(speakBtn.dataset.speak || '');
  });

  ui.dictMenu?.addEventListener('click', (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    const noteBtn = target?.closest<HTMLElement>('[data-lyrics-note]');
    if (noteBtn) {
      hideDictMenu();
      const track = currentTrack();
      if (track) ctx.openOrCreateLyricsNote(track);
      return;
    }
    const openPlaylistBtn = target?.closest<HTMLElement>('[data-open-video-playlist]');
    if (openPlaylistBtn) {
      hideDictMenu();
      const folder = state.queue.folderPath || state.videoFolder || '';
      if (folder) void hooks.openListTab?.('video', folder);
      return;
    }
    const subBelowBtn = target?.closest<HTMLElement>('[data-video-sub-below]');
    if (subBelowBtn) {
      state.videoSubtitleBelow = !state.videoSubtitleBelow;
      ui.viewLyrics.classList.toggle('sub-below', state.view === 'lyrics' && state.queue.kind === 'video' && !state.subtitleReading && state.videoSubtitleBelow);
      hooks.positionCueLine?.();
      saveNow();
      hideDictMenu();
      return;
    }
    const manageBtn = target?.closest<HTMLElement>('[data-dict-manage]');
    if (manageBtn) {
      hideDictMenu();
      openDictPanel();
      return;
    }
    const subTrigger = target?.closest<HTMLElement>('[data-clarity-submenu]');
    if (subTrigger) {
      event.stopPropagation();
      const wrap = subTrigger.closest('.menu-sub-wrap');
      if (wrap) wrap.classList.toggle('open');
      return;
    }
    const clarityBtn = target?.closest<HTMLElement>('[data-video-clarity]');
    if (clarityBtn) {
      const pct = Number(clarityBtn.dataset.videoClarity);
      if ([30, 50, 75, 100].includes(pct)) {
        state.subtitleReadingClarity = pct;
        applyVideoReadingClarity();
        saveNow();
        if (!ui.dictMenu.hidden) renderDictMenu();
      }
      return;
    }
  });

  dictModalCloseBtn?.addEventListener('click', () => closeDictPanel(true));

  dictModalBody?.addEventListener('click', (event: MouseEvent) => {
    const target = event.target instanceof Element ? event.target : null;
    if (target?.closest('[data-dict-cfg-back]')) {
      dictConfigId = '';
      renderDictPanel();
      return;
    }
    if (target?.closest('[data-dict-cfg-reset]')) {
      if (dictConfigId) {
        delete state.dictionaryConfigs[dictConfigId];
        saveNow();
        renderDictPanel();
        renderWordCardContent();
      }
      return;
    }
    const boolBtn = target?.closest<HTMLElement>('[data-dict-cfg-bool]');
    if (boolBtn && dictConfigId) {
      const key = boolBtn.dataset.dictCfgBool as keyof DictDisplayConfig | undefined;
      if (key) {
        const current = resolveDictConfig(state.dictionaryConfigs[dictConfigId]);
        const nextVal = !current[key];
        const entry = { ...(state.dictionaryConfigs[dictConfigId] || {}), [key]: nextVal };
        state.dictionaryConfigs[dictConfigId] = entry;
        saveNow();
        renderDictPanel();
        renderWordCardContent();
      }
      return;
    }
    const configBtn = target?.closest<HTMLElement>('[data-dict-config]');
    if (configBtn) {
      const id = configBtn.dataset.dictConfig || '';
      if (id) {
        dictConfigId = id;
        renderDictPanel();
      }
      return;
    }
    const removeBtn = target?.closest<HTMLElement>('[data-dict-remove]');
    if (removeBtn) {
      const id = removeBtn.dataset.dictRemove || '';
      if (id) removeDictionary(id);
      return;
    }
    const dictBtn = target?.closest<HTMLElement>('[data-dict]');
    if (dictBtn) {
      if (dictBtn.dataset.dict) toggleDictionary(dictBtn.dataset.dict);
      return;
    }
    const importBtn = target?.closest<HTMLElement>('[data-dict-import]');
    if (importBtn) {
      bridge.importDictionaries().catch(() => {});
      return;
    }
    const openFolderBtn = target?.closest<HTMLElement>('[data-dict-open-folder]');
    if (openFolderBtn) {
      bridge.openDictionariesFolder().catch(() => {});
      return;
    }
    const restoreBtn = target?.closest<HTMLElement>('[data-dict-restore]');
    if (restoreBtn) {
      bridge.restoreDefaultDictionaries().catch(() => {});
      return;
    }
    const voiceBtn = target?.closest<HTMLElement>('[data-voice-id]');
    if (voiceBtn) {
      void selectVoice(voiceBtn.dataset.voiceId ?? '');
    }
  });

  dictModalBody?.addEventListener('change', (event: Event) => {
    const input = event.target instanceof HTMLInputElement ? event.target : null;
    if (!input || !input.dataset.dictCfgNum || !dictConfigId) return;
    const key = input.dataset.dictCfgNum as keyof DictDisplayConfig;
    const min = Number(input.min || 0);
    const max = Number(input.max || 32);
    const raw = Number(input.value);
    const val = Number.isFinite(raw) ? Math.max(min, Math.min(max, Math.round(raw))) : min;
    input.value = String(val);
    state.dictionaryConfigs[dictConfigId] = {
      ...(state.dictionaryConfigs[dictConfigId] || {}),
      [key]: val
    };
    saveNow();
    renderWordCardContent();
  });

  document.addEventListener('pointerdown', (event: PointerEvent) => {
    wordCardDismissedOnDown = false;
    if (!ui.wordCard || ui.wordCard.hidden) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (ui.wordCard.contains(target) || (target instanceof Element && target.closest('.lyric-word, .np-dict-word'))) return;
    dismissWordCard();
    wordCardDismissedOnDown = true;
  });
}
