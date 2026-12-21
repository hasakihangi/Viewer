import { t } from './i18n.js';
import {
  bridge, ui, audio, screen, state, coverCache, hooks, windowId,
  activeMedia, currentTrack, samePath, esc, mediaUrl, formatLyricStamp, positionPopup, saveNow
} from './state.js';
import { createNotepadController } from './notepad/editor.js';

let coverToken = 0;
let lyricsToken = 0;
let bgToken = 0;
let lyricsFollowing = true;
let lyricsAutoScrolling = false;
let lyricsAutoScrollTimer = 0;
let renderedKey = '';
let renderedLinesRef = null;
let activeReaderLines = [];
let activeReaderHasTr = false;
let pendingCopyText = '';
let scrollAnchorRatio = 0.2;
let lookupToken = 0;
let wordToken = 0;
let dictChain = Promise.resolve();
let wordCardBound = false;

function emitDictChanged() {
  window.dispatchEvent(new CustomEvent('viwer:dict-changed'));
}
let lastBottomLyricKey = '';
let lyricsNoteController = null;
let lyricsNoteGen = 0;
let lyricsNoteExists = false;
let lyricsNoteOpen = false;
let lyricsNoteLoadedPath = '';

function getTrackFolder(trackPath) {
  if (!trackPath) return '';
  return String(trackPath).replace(/[\\/][^\\/]+$/, '');
}

function ensureLyricsNoteController() {
  if (lyricsNoteController || !ui.lyricsNoteEditor) return lyricsNoteController;
  lyricsNoteController = createNotepadController({
    editor: ui.lyricsNoteEditor,
    tail: ui.lyricsNoteTail,
    toastEl: ui.lyricsNoteToast,
    sourceWindowId: windowId,
    isPlainText: () => true
  });
  lyricsNoteController.bind();
  return lyricsNoteController;
}

async function saveLyricsNoteNow() {
  if (!lyricsNoteController) return;
  try {
    await lyricsNoteController.saveNowAsync();
  } catch {
    // ignore
  }
}

function updateLyricsNoteChrome() {
  const showToggle = lyricsNoteExists && !!currentTrack();
  const showPane = showToggle && lyricsNoteOpen;
  if (ui.lyricsNoteToggle) ui.lyricsNoteToggle.hidden = !showToggle;
  if (ui.lyricsNotePane) ui.lyricsNotePane.hidden = !showPane;
  ui.viewLyrics?.classList.toggle('has-lyrics-note-open', showPane);
  document.body.classList.toggle('has-lyrics-note-open', showPane && state.view === 'lyrics');
}

async function syncLyricsNoteForTrack(track, { createIfMissing = false, open = lyricsNoteOpen, focus = false } = {}) {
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

  let res = null;
  try {
    const raw = createIfMissing
      ? await bridge.notepadEnsurePlainImageNote(folder, track.path)
      : await bridge.notepadImageNoteInfo(folder, track.path);
    res = JSON.parse(raw || '{}');
  } catch {
    res = null;
  }
  if (gen !== lyricsNoteGen) return;

  lyricsNoteExists = createIfMissing
    ? !!(res?.ok && res?.notePath)
    : !!(res?.ok && res?.exists && res?.notePath);

  if (!lyricsNoteExists) {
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

function setCssVar(name, value) {
  if (value === undefined || value === null || value === '') return;
  ui.viewLyrics.style.setProperty(name, String(value));
}

export async function loadLyricsUiConfig() {
  let cfg;
  try {
    const res = await fetch('lyrics-ui.json', { cache: 'no-store' });
    if (!res.ok) return;
    cfg = await res.json();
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

export async function loadCover(track) {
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

export async function loadLyrics(track) {
  const token = ++lyricsToken;
  let text = '';
  try {
    text = (await bridge.readSidecarLyrics(track.path)) || '';
    if (!String(text).trim()) text = (await bridge.readEmbeddedLyrics(track.path)) || '';
  } catch {
    text = '';
  }
  if (token !== lyricsToken || !samePath(currentTrack()?.path, track.path)) return;
  state.lyricsParsed = parseLyrics(text);
  state.activeLyric = -1;
  if (state.view === 'lyrics' && state.queue.kind !== 'video') renderLyrics();
  updateBottomLyrics(true);
  syncLyricsNoteForTrack(track, { open: lyricsNoteOpen });
}

function parseSrtTimestamp(stamp) {
  const m = String(stamp || '').trim().match(/^(\d{1,2}):(\d{2}):(\d{2})[,.](\d{1,3})$/);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3]);
  const msPart = m[4].padEnd(3, '0').slice(0, 3);
  const ms = (h * 3600 + min * 60 + sec) * 1000 + Number(msPart);
  return { ms, time: ms / 1000 };
}

function parseSrtLyrics(source) {
  const normalized = source.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const blocks = normalized.split(/\n{2,}/);
  const raw = [];
  let order = 0;
  for (const block of blocks) {
    const rows = block.split('\n').map((r) => r.trim()).filter((r) => r.length > 0);
    if (rows.length < 2) continue;
    let timeIdx = -1;
    let start = null;
    for (let i = 0; i < Math.min(rows.length, 2); i++) {
      const m = rows[i].match(/^(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[,.]\d{1,3})/);
      if (m) {
        timeIdx = i;
        start = parseSrtTimestamp(m[1]);
        break;
      }
    }
    if (timeIdx < 0 || !start) continue;
    const texts = rows.slice(timeIdx + 1)
      .map((line) => line.replace(/<[^>]+>/g, '').replace(/\{\\[^}]+\}/g, '').trim())
      .filter((line) => line.length > 0);
    if (texts.length === 0) continue;
    raw.push({
      time: start.time,
      ms: start.ms,
      text: texts[0],
      translation: texts.slice(1).join('\n'),
      order: order++
    });
  }
  raw.sort((a, b) => a.ms - b.ms || a.order - b.order);
  const lines = [];
  for (const item of raw) {
    const last = lines[lines.length - 1];
    if (last && last.ms === item.ms) {
      if (!last.translation) last.translation = item.text;
      else if (item.text) last.translation += '\n' + item.text;
      if (item.translation) last.translation += (last.translation ? '\n' : '') + item.translation;
    } else {
      lines.push({ time: item.time, ms: item.ms, text: item.text, translation: item.translation });
    }
  }
  const hasTranslation = lines.some((line) => !!line.translation);
  return lines.length ? { mode: 'timed', lines, hasTranslation } : { mode: 'empty' };
}

export function parseLyrics(text) {
  const source = String(text || '').replace(/^\uFEFF/, '');
  if (!source.trim()) return { mode: 'empty' };
  if (/\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->\s*\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}/.test(source)) {
    return parseSrtLyrics(source);
  }
  const raw = [];
  const plain = [];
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
  const lines = [];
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

function buildSubtitleModel() {
  const primary = state.activeCues || [];
  if (primary.length === 0) return { mode: 'empty', lines: [], hasTranslation: false };
  const secondary = state.secondaryCues || [];
  const lines = primary.map((cue) => {
    let translation = '';
    if (secondary.length > 0) {
      const matched = [];
      for (const sec of secondary) {
        if (sec.startMs < cue.endMs && sec.endMs > cue.startMs && sec.text) {
          if (!matched.includes(sec.text)) matched.push(sec.text);
        }
      }
      translation = matched.join('\n');
    }
    return {
      time: cue.startMs / 1000,
      ms: cue.startMs,
      text: cue.text,
      translation
    };
  });
  const hasTranslation = secondary.length > 0 && lines.some((line) => !!line.translation);
  return { mode: 'timed', lines, hasTranslation };
}

export function readerKind() {
  if (state.view !== 'lyrics' || !currentTrack()) return '';
  if (state.queue.kind === 'video') return state.subtitleReading ? 'video' : '';
  return 'audio';
}

export function renderLyricsMeta() {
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

export function updateTranslationToggle() {
  const kind = readerKind();
  const available = !!kind && activeReaderHasTr;
  ui.lyricsTrBtn.hidden = !available;
  ui.lyricsBody.classList.toggle('no-tr', available && !state.showTranslation);
  if (!available) return;
  ui.lyricsTrBtn.textContent = state.showTranslation ? t('lyrics.trBoth') : t('lyrics.trSingle');
  ui.lyricsTrBtn.classList.toggle('on', state.showTranslation);
  ui.lyricsTrBtn.title = state.showTranslation ? t('lyrics.trBothTitle') : t('lyrics.trSingleTitle');
}

function updateCollapseButton() {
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

function renderTimedBody(cacheKey, model, emptyLabel) {
  activeReaderLines = model?.mode === 'timed' ? model.lines : [];
  activeReaderHasTr = model?.mode === 'timed' ? !!model.hasTranslation : false;
  const sameRendered = cacheKey === renderedKey && renderedLinesRef === model;
  if (!sameRendered) dismissWordCard();
  if (model?.mode === 'timed') {
    if (!sameRendered) {
      ui.lyricsBody.innerHTML = model.lines.map((line, index) => {
        const translation = line.translation ? '<span class="tr">' + esc(line.translation) + '</span>' : '';
        const stamp = formatLyricStamp(line.time);
        return '<div class="lyric" data-line="' + index + '"><div class="lyric-text"><span class="lyric-main">' + esc(line.text) + '</span>' + translation + '</div><button type="button" class="lyric-jump" data-jump="' + index + '" aria-label="' + esc(t('lyrics.jumpAria', { time: stamp })) + '"><svg viewBox="0 0 12 12" width="9" height="9" aria-hidden="true"><path fill="currentColor" d="M3 1.8v8.4L10 6z"/></svg><span>' + stamp + '</span></button></div>';
      }).join('');
      renderedKey = cacheKey;
      renderedLinesRef = model;
      state.activeLyric = -2;
      updateTranslationToggle();
      updateActiveLyric('init');
    } else {
      updateTranslationToggle();
      updateActiveLyric('enter');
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

export function renderLyrics() {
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
  const parsed = state.lyricsParsed || { mode: 'empty' };
  renderTimedBody('audio:' + track.path, parsed, t('lyrics.noLyrics'));
  syncLyricsNoteForTrack(track, { open: lyricsNoteOpen });
}

export function renderSubtitleReader() {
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

function lyricVisibility(el) {
  const lineRect = el.getBoundingClientRect();
  const box = ui.lyricsScroll.getBoundingClientRect();
  const inView = lineRect.bottom > box.top + 1 && lineRect.top < box.bottom - 1;
  const clippedBelow = lineRect.bottom > box.bottom + 1;
  const aboveView = lineRect.bottom <= box.top + 1;
  return { inView, clippedBelow, aboveView };
}

function clearLyricsAutoScroll() {
  if (lyricsAutoScrollTimer) {
    clearTimeout(lyricsAutoScrollTimer);
    lyricsAutoScrollTimer = 0;
  }
  lyricsAutoScrolling = false;
}

function scrollLyricsTo(target, smooth) {
  const container = ui.lyricsScroll;
  const maxTop = Math.max(0, container.scrollHeight - container.clientHeight);
  const clamped = Math.min(maxTop, Math.max(0, target));
  if (Math.abs(container.scrollTop - clamped) < 1) return;
  if (lyricsAutoScrollTimer) {
    clearTimeout(lyricsAutoScrollTimer);
    lyricsAutoScrollTimer = 0;
  }
  lyricsAutoScrolling = true;
  if (smooth) {
    container.scrollTo({ top: clamped, behavior: 'smooth' });
    lyricsAutoScrollTimer = setTimeout(clearLyricsAutoScroll, 700);
  } else {
    container.scrollTop = clamped;
    lyricsAutoScrollTimer = setTimeout(clearLyricsAutoScroll, 50);
  }
}

function scrollLyricToFifth(el, smooth) {
  const container = ui.lyricsScroll;
  const lineRect = el.getBoundingClientRect();
  const box = container.getBoundingClientRect();
  const target = container.scrollTop + (lineRect.top - box.top) - (container.clientHeight * scrollAnchorRatio);
  scrollLyricsTo(target, smooth);
}

export function updateActiveLyric(mode) {
  const kind = readerKind();
  if (!kind || activeReaderLines.length === 0) return;
  const action = typeof mode === 'string' ? mode : (mode ? 'seek' : 'playback');
  const media = kind === 'video' ? screen : audio;
  const time = Number.isFinite(media.currentTime) ? media.currentTime : 0;
  let index = -1;
  for (let i = 0; i < activeReaderLines.length; i += 1) {
    if (activeReaderLines[i].time <= time + 0.02) index = i;
    else break;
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

  if (action === 'seek' || action === 'init') {
    lyricsFollowing = true;
    if (el) scrollLyricToFifth(el, false);
    else scrollLyricsTo(0, false);
    return;
  }

  if (action === 'enter') {
    lyricsFollowing = true;
    if (el) {
      const vis = lyricVisibility(el);
      if (!vis.inView || vis.clippedBelow) scrollLyricToFifth(el, false);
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
      scrollLyricToFifth(el, true);
    }
  } else if (vis.inView) {
    lyricsFollowing = true;
  }
}

function probe(url) {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(true);
    image.onerror = () => resolve(false);
    image.src = url;
  });
}

export async function resolveLyricsBackground() {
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

export function paintLyricsBackground() {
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

export function renderCover() {
  if (!state.coverPath) {
    ui.coverImg.hidden = true;
    ui.coverImg.removeAttribute('src');
    ui.coverPh.hidden = false;
    if (ui.bottomLyricsCoverImg) {
      ui.bottomLyricsCoverImg.hidden = true;
      ui.bottomLyricsCoverImg.removeAttribute('src');
    }
    if (ui.bottomLyricsCoverPh) ui.bottomLyricsCoverPh.hidden = false;
    return;
  }
  const url = mediaUrl(state.coverPath);
  if (ui.coverImg.getAttribute('src') !== url) ui.coverImg.src = url;
  ui.coverImg.hidden = false;
  ui.coverPh.hidden = true;
  if (ui.bottomLyricsCoverImg) {
    if (ui.bottomLyricsCoverImg.getAttribute('src') !== url) ui.bottomLyricsCoverImg.src = url;
    ui.bottomLyricsCoverImg.hidden = false;
  }
  if (ui.bottomLyricsCoverPh) ui.bottomLyricsCoverPh.hidden = true;
}

export function hideCopyMenu() {
  ui.copyMenu.hidden = true;
  pendingCopyText = '';
}

function copySelectedText(text) {
  if (!text) return;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).catch(() => {
      try { document.execCommand('copy'); } catch { /* ignore */ }
    });
    return;
  }
  try { document.execCommand('copy'); } catch { /* ignore */ }
}

export function dismissWordCard() {
  if (!ui.wordCard || ui.wordCard.hidden) return false;
  ui.wordCard.hidden = true;
  ui.wordCardBody.innerHTML = '';
  wordToken += 1;
  return true;
}

export function hideDictMenu() {
  if (ui.dictMenu) ui.dictMenu.hidden = true;
}

function renderWordHtml(text, words) {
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

function applyLineWords(index, words) {
  const line = activeReaderLines[index];
  const main = ui.lyricsBody.querySelector('.lyric[data-line="' + index + '"] .lyric-main');
  if (!line || !main) return;
  main.innerHTML = renderWordHtml(line.text || '', words);
}

function restorePlainMains() {
  activeReaderLines.forEach((line, index) => {
    const main = ui.lyricsBody.querySelector('.lyric[data-line="' + index + '"] .lyric-main');
    if (main) main.textContent = line.text || '';
  });
}

export function scheduleLyricLookup() {
  const token = ++lookupToken;
  if (!readerKind() || activeReaderLines.length === 0) return;
  if (!state.dictReady || state.enabledDictionaries.length === 0) {
    restorePlainMains();
    return;
  }
  const order = [];
  const center = Math.max(0, state.activeLyric);
  for (let distance = 0; distance < activeReaderLines.length; distance += 1) {
    if (center + distance < activeReaderLines.length) order.push(center + distance);
    if (distance && center - distance >= 0) order.push(center - distance);
  }
  const run = async () => {
    for (let offset = 0; offset < order.length; offset += 20) {
      if (token !== lookupToken) return;
      const slice = order.slice(offset, offset + 20).map((index) => ({
        index,
        text: activeReaderLines[index]?.text || ''
      }));
      let result;
      try {
        result = JSON.parse(await bridge.analyzeLines(JSON.stringify({ lines: slice })));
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

function renderDictMenu() {
  const parts = [];
  if (currentTrack()) {
    const label = lyricsNoteExists ? t('lyrics.openNote') : t('lyrics.addNote');
    parts.push('<button type="button" data-lyrics-note="1">' + esc(label) + '</button>');
    parts.push('<div class="menu-sep"></div>');
  }
  parts.push('<div class="menu-label">' + esc(t('lyrics.dictLabel')) + '</div>');
  if (!state.dictCatalog.length && !state.dictBuilding.length) {
    parts.push('<p class="dict-note">' + esc(t('lyrics.dictEmpty')) + '</p>');
  } else {
    const multiEnabled = state.enabledDictionaries.length > 1;
    for (const dict of state.dictCatalog) {
      const orderIdx = state.enabledDictionaries.indexOf(dict.id);
      const on = orderIdx >= 0;
      const mark = state.dictLoading && on
        ? '…'
        : (on ? (multiEnabled ? String(orderIdx + 1) : '✓') : '');
      parts.push('<button type="button" class="menu-check-item" data-dict="' + esc(dict.id) + '" role="menuitemcheckbox" aria-checked="' + (on ? 'true' : 'false') + '"><span class="menu-check">' + mark + '</span><span class="menu-check-text">' + esc(dict.name || dict.id) + '</span></button>');
    }
  }
  if (state.dictLoading) parts.push('<p class="dict-note">' + esc(t('lyrics.dictLoading')) + '</p>');
  if (state.dictBuilding.length > 0) {
    const names = state.dictBuilding.map((item) => item.name || item.id).join('、');
    parts.push('<p class="dict-note">' + esc(t('lyrics.dictBuilding', { names })) + '</p>');
  }
  if (state.dictError) parts.push('<p class="dict-note dict-error">' + esc(state.dictError) + '</p>');
  parts.push('<div class="menu-sep"></div>');
  parts.push('<button type="button" data-dict-import="1">' + esc(t('lyrics.dictImport')) + '</button>');

  if (state.speechVoices.length > 1) {
    parts.push('<div class="menu-sep"></div>');
    const voiceButtons = state.speechVoices.map((voice) => {
      const on = voice.id === state.speechVoiceId;
      return '<button type="button" class="menu-check-item" data-voice-id="' + esc(voice.id) + '" role="menuitemradio" aria-checked="' + (on ? 'true' : 'false') + '"><span class="menu-check">' + (on ? '✓' : '') + '</span><span class="menu-check-text">' + esc(voice.name) + '</span></button>';
    }).join('');
    parts.push(
      '<div class="menu-sub-wrap">'
      + '<button type="button" class="menu-sub-trigger" data-voice-submenu="1"><span>' + esc(t('lyrics.dictSpeechMenu')) + '</span><span class="menu-sub-arrow" aria-hidden="true">▸</span></button>'
      + '<div class="image-menu menu-sub-panel">' + voiceButtons + '</div>'
      + '</div>'
    );
  }

  ui.dictMenu.innerHTML = parts.join('');
}

async function refreshDictCatalog() {
  try {
    const payload = JSON.parse(await bridge.listDictionaries());
    state.dictCatalog = Array.isArray(payload?.dictionaries) ? payload.dictionaries : [];
    state.dictBuilding = Array.isArray(payload?.building) ? payload.building : [];
    state.dictError = typeof payload?.lastError === 'string' ? payload.lastError : '';
  } catch {
    state.dictCatalog = [];
    state.dictBuilding = [];
    state.dictError = '';
  }
}

async function applyEnabledDictionaries(ids, { persist = true } = {}) {
  if (persist) {
    state.enabledDictionaries = ids;
  }
  state.dictLoading = ids.length > 0;
  state.dictReady = false;
  if (persist) saveNow();
  if (!ui.dictMenu.hidden) renderDictMenu();
  dismissWordCard();
  let result = { ready: false };
  try {
    result = JSON.parse(await bridge.setEnabledDictionaries(JSON.stringify({ ids, persist })));
  } catch {
    result = { ready: false };
  }
  state.dictLoading = false;
  state.dictReady = !!result.ready && ids.length > 0;
  if (persist && Array.isArray(result.enabled)) {
    state.enabledDictionaries = result.enabled;
    saveNow();
  }
  if (!ui.dictMenu.hidden) renderDictMenu();
  scheduleLyricLookup();
  emitDictChanged();
}

function toggleDictionary(id) {
  const next = new Set(state.enabledDictionaries);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  const ids = [...next];
  dictChain = dictChain.then(() => applyEnabledDictionaries(ids, { persist: true })).catch(() => {});
}

export function prepareDictionaries() {
  dictChain = dictChain.then(async () => {
    await refreshDictCatalog();
    const known = new Set(state.dictCatalog.map((dict) => dict.id));
    const enabled = state.enabledDictionaries.filter((id) => known.has(id));
    if (!enabled.length) {
      state.dictReady = false;
      state.dictLoading = false;
      if (!ui.dictMenu.hidden) renderDictMenu();
      return;
    }
    await applyEnabledDictionaries(enabled, { persist: false });
  }).catch(() => {});
}

export function onDictionariesChanged() {
  dictChain = dictChain.then(async () => {
    await refreshDictCatalog();
    if (!ui.dictMenu.hidden) positionPopup(ui.dictMenu, parseFloat(ui.dictMenu.style.left) || 0, parseFloat(ui.dictMenu.style.top) || 0);
    if (!ui.dictMenu.hidden) renderDictMenu();
    const needApply = state.enabledDictionaries.some((id) => {
      const hit = state.dictCatalog.find((dict) => dict.id === id);
      return hit && !hit.enabled;
    });
    if (needApply) {
      const known = new Set(state.dictCatalog.map((dict) => dict.id));
      const enabled = state.enabledDictionaries.filter((id) => known.has(id));
      if (enabled.length > 0) await applyEnabledDictionaries(enabled, { persist: false });
    }
  }).catch(() => {});
}

export async function prepareVoices() {
  try {
    const payload = JSON.parse(await bridge.listVoices());
    state.speechVoices = Array.isArray(payload?.voices) ? payload.voices : [];
    state.speechWarning = typeof payload?.warning === 'string' ? payload.warning : '';
    const hasSaved = state.speechVoiceId && state.speechVoices.some((v) => v.id === state.speechVoiceId);
    if (hasSaved) {
      await bridge.selectVoice(state.speechVoiceId);
    } else {
      state.speechVoiceId = typeof payload?.selectedId === 'string' ? payload.selectedId : (state.speechVoices[0]?.id || '');
    }
    if (!ui.dictMenu.hidden) renderDictMenu();
  } catch {
    state.speechVoices = [];
    state.speechWarning = '';
  }
}

async function selectVoice(id) {
  if (!id || id === state.speechVoiceId) return;
  try {
    const res = JSON.parse(await bridge.selectVoice(id));
    if (res?.ok) {
      state.speechVoiceId = res.selectedId || id;
      saveNow();
      if (!ui.dictMenu.hidden) renderDictMenu();
    }
  } catch {
    // Ignore voice selection errors.
  }
}

function speakText(text) {
  if (!text || state.speechVoices.length === 0) return;
  bridge.speakWord(text).catch(() => {});
}

export function showDictMenu(x, y) {
  hooks.hideAllMenus();
  renderDictMenu();
  positionPopup(ui.dictMenu, x, y);
  const subWrap = ui.dictMenu.querySelector('.menu-sub-wrap');
  if (subWrap) {
    const rect = ui.dictMenu.getBoundingClientRect();
    subWrap.classList.toggle('flip-left', rect.right + 200 > window.innerWidth);
  }
}

export async function showWord(button) {
  const token = ++wordToken;
  const surface = button.dataset.surface || '';
  const baseForm = button.dataset.base || surface;
  const reading = button.dataset.reading || '';
  const pos = button.dataset.pos || '';
  const spoken = reading || baseForm || surface;
  ui.wordCard.hidden = false;
  const head = baseForm && baseForm !== surface
    ? esc(surface) + ' <span class="word-base">→ ' + esc(baseForm) + '</span>'
    : esc(surface || baseForm);
  const canSpeak = state.speechVoices.length > 0 && !!spoken;
  const speakTitle = canSpeak ? t('lyrics.speakTitle') : (state.speechWarning || t('lyrics.noVoice'));
  const speakBtn = '<button type="button" class="word-speak-btn" data-speak="' + esc(spoken) + '" title="' + esc(speakTitle) + '" aria-label="' + esc(t('lyrics.speakTitle')) + '"' + (canSpeak ? '' : ' disabled') + '><svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path fill="currentColor" d="M4 9v6h4l5 4V5L8 9H4zm11.5 3a3.5 3.5 0 0 0-1.8-3.1v6.2A3.5 3.5 0 0 0 15.5 12zm2.5 0a6 6 0 0 1-3 5.2v-1.7a4.5 4.5 0 0 0 0-7V6.8A6 6 0 0 1 18 12z"/></svg></button>';
  const headerHtml = '<div class="word-head-row"><p class="word-head">' + head + '</p>' + speakBtn + '</div>'
    + (reading ? '<p class="word-reading">' + esc(reading) + '</p>' : '')
    + (pos ? '<p class="word-pos">' + esc(pos) + '</p>' : '');
  ui.wordCardBody.innerHTML = headerHtml + '<p class="word-loading">' + esc(t('lyrics.wordLoading')) + '</p>';
  if (canSpeak && activeMedia().paused) speakText(spoken);
  let detail;
  try {
    detail = JSON.parse(await bridge.lookupWord(JSON.stringify({ surface, baseForm, reading })));
  } catch {
    detail = null;
  }
  if (token !== wordToken) return;
  const groups = detail && Array.isArray(detail.groups) ? detail.groups : [];
  let body = headerHtml;
  if (!groups.length) {
    body += '<p class="word-empty">' + esc(t('lyrics.wordEmpty')) + '</p>';
  } else {
    body += groups.map((group) => {
      const entries = (group.entries || []).map((entry) => {
        const title = esc(entry.expression || '')
          + (entry.reading && entry.reading !== entry.expression ? ' 【' + esc(entry.reading) + '】' : '')
          + (entry.partOfSpeech ? ' <span class="pos">' + esc(entry.partOfSpeech) + '</span>' : '');
        const meanings = (entry.meanings || []).map((line) => '<li>' + esc(line) + '</li>').join('');
        return '<p class="word-entry"><span class="expr">' + title + '</span>' + (meanings ? '<ol class="word-meanings">' + meanings + '</ol>' : '') + '</p>';
      }).join('');
      return '<section class="word-group"><h3>' + esc(group.name || group.id || '') + '</h3>' + entries + '</section>';
    }).join('');
  }
  ui.wordCardBody.innerHTML = body;
}

export function hideBottomMenu() {
  if (ui.bottomMenu) ui.bottomMenu.hidden = true;
}

export function applyBottomBarMode() {
  const isLyrics = state.bottomBarMode === 'lyrics';
  if (ui.bottomBar) ui.bottomBar.classList.toggle('lyrics-mode', isLyrics);
  if (ui.bottomLyrics) ui.bottomLyrics.hidden = !isLyrics;
  if (ui.bottomModeControlsBtn) ui.bottomModeControlsBtn.classList.toggle('active', !isLyrics);
  if (ui.bottomModeLyricsBtn) ui.bottomModeLyricsBtn.classList.toggle('active', isLyrics);
  lastBottomLyricKey = '';
  updateBottomLyrics(true);
}

function setBottomBarMode(mode) {
  const next = mode === 'lyrics' ? 'lyrics' : 'controls';
  if (state.bottomBarMode !== next) {
    state.bottomBarMode = next;
    saveNow();
  }
  applyBottomBarMode();
}

export function updateBottomLyrics(force = false) {
  if (state.bottomBarMode !== 'lyrics' || !ui.bottomLyricsMain || !ui.bottomLyricsSub) return;

  const track = currentTrack();
  let mainText = '';
  let subText = '';
  let muted = false;

  if (!track) {
    mainText = t('media.notPlaying');
    muted = true;
  } else if (state.queue.kind === 'video') {
    const ms = Number.isFinite(screen.currentTime) ? screen.currentTime * 1000 : 0;
    const primary = (state.activeCues || []).find((cue) => ms >= cue.startMs && ms <= cue.endMs && cue.text);
    if (primary) {
      mainText = primary.text.replace(/\r?\n/g, ' ');
      if (Array.isArray(state.secondaryCues) && state.secondaryCues.length > 0) {
        const sec = state.secondaryCues.find((cue) => ms >= cue.startMs && ms <= cue.endMs && cue.text);
        if (sec) subText = sec.text.replace(/\r?\n/g, ' ');
      }
    } else {
      mainText = track.title || '';
      muted = true;
    }
  } else {
    const parsed = state.lyricsParsed;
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

  const key = (muted ? '1|' : '0|') + mainText + '\n' + subText;
  if (!force && key === lastBottomLyricKey) return;
  lastBottomLyricKey = key;

  ui.bottomLyricsMain.textContent = mainText;
  ui.bottomLyricsMain.classList.toggle('muted', muted);
  ui.bottomLyricsSub.textContent = subText;
  ui.bottomLyricsSub.hidden = !subText;
}

export function bindWordCardAndDictMenu() {
  if (wordCardBound) return;
  wordCardBound = true;

  ui.wordCardClose?.addEventListener('click', () => dismissWordCard());

  ui.wordCardBody?.addEventListener('click', (event) => {
    const speakBtn = event.target.closest('.word-speak-btn');
    if (!speakBtn || speakBtn.disabled) return;
    speakText(speakBtn.dataset.speak || '');
  });

  ui.dictMenu?.addEventListener('click', (event) => {
    const noteBtn = event.target.closest('[data-lyrics-note]');
    if (noteBtn) {
      hideDictMenu();
      const track = currentTrack();
      if (track) syncLyricsNoteForTrack(track, { createIfMissing: true, open: true, focus: true });
      return;
    }
    const subTrigger = event.target.closest('[data-voice-submenu]');
    if (subTrigger) {
      event.stopPropagation();
      const wrap = subTrigger.closest('.menu-sub-wrap');
      if (wrap) wrap.classList.toggle('open');
      return;
    }
    const dictBtn = event.target.closest('[data-dict]');
    if (dictBtn) {
      toggleDictionary(dictBtn.dataset.dict);
      return;
    }
    const voiceBtn = event.target.closest('[data-voice-id]');
    if (voiceBtn) {
      selectVoice(voiceBtn.dataset.voiceId);
      return;
    }
    const importBtn = event.target.closest('[data-dict-import]');
    if (importBtn) {
      hideDictMenu();
      bridge.importDictionaries().catch(() => {});
    }
  });

  document.addEventListener('pointerdown', (event) => {
    if (!ui.wordCard || ui.wordCard.hidden) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (ui.wordCard.contains(target) || (target instanceof Element && target.closest('.lyric-word, .np-dict-word'))) return;
    dismissWordCard();
  });
}

export function bindLyricsEvents() {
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
      if (el && !lyricVisibility(el).inView) scrollLyricToFifth(el, false);
    }
  });

  ui.lyricsBody.addEventListener('click', (event) => {
    const word = event.target.closest('.lyric-word');
    if (word && ui.lyricsBody.contains(word)) {
      event.stopPropagation();
      word.blur();
      showWord(word);
      return;
    }
    const jump = event.target.closest('[data-jump]');
    const kind = readerKind();
    if (!jump || !kind || !currentTrack()) return;
    const item = activeReaderLines[Number(jump.dataset.jump)];
    if (!item) return;
    const media = activeMedia();
    media.currentTime = item.time;
    if (media.paused) media.play().catch(() => {});
    updateActiveLyric('click');
  });

  const onManualLyricsInput = () => {
    if (lyricsAutoScrolling) clearLyricsAutoScroll();
  };
  ui.lyricsScroll.addEventListener('wheel', onManualLyricsInput, { passive: true });
  ui.lyricsScroll.addEventListener('touchstart', onManualLyricsInput, { passive: true });
  ui.lyricsScroll.addEventListener('pointerdown', onManualLyricsInput);
  ui.lyricsScroll.addEventListener('scrollend', clearLyricsAutoScroll);
  ui.lyricsScroll.addEventListener('scroll', () => {
    if (lyricsAutoScrolling) return;
    if (!readerKind() || activeReaderLines.length === 0) return;
    const nodes = ui.lyricsBody.querySelectorAll('.lyric');
    if (state.activeLyric >= 0 && nodes[state.activeLyric]) {
      lyricsFollowing = lyricVisibility(nodes[state.activeLyric]).inView;
    } else if (nodes[0]) {
      lyricsFollowing = lyricVisibility(nodes[0]).inView || ui.lyricsScroll.scrollTop <= 10;
    }
  }, { passive: true });

  ui.viewLyrics.addEventListener('contextmenu', (event) => {
    if (state.view !== 'lyrics') return;
    if (event.target instanceof Element && event.target.closest('#lyricsNotePane')) return;
    const selection = window.getSelection();
    const text = selection ? selection.toString() : '';
    if (text && selection.rangeCount) {
      const ancestor = selection.getRangeAt(0).commonAncestorContainer;
      if (ui.viewLyrics.contains(ancestor)) {
        event.preventDefault();
        hooks.hideAllMenus();
        pendingCopyText = text;
        positionPopup(ui.copyMenu, event.clientX, event.clientY);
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

  ui.copyTextBtn.addEventListener('click', () => {
    const text = pendingCopyText;
    hideCopyMenu();
    copySelectedText(text);
  });

  if (ui.bottomBar && ui.bottomMenu) {
    ui.bottomBar.addEventListener('contextmenu', (event) => {
      const target = event.target instanceof Element ? event.target : null;
      if (state.bottomBarMode !== 'lyrics') {
        if (target && target.closest('button, input, .now, .transport, .extras, .progress')) return;
      } else {
        if (target && target.closest('#bottomLyricsCoverBtn')) return;
      }
      event.preventDefault();
      event.stopPropagation();
      hooks.hideAllMenus();
      const isLyrics = state.bottomBarMode === 'lyrics';
      ui.bottomModeControlsBtn?.classList.toggle('active', !isLyrics);
      ui.bottomModeLyricsBtn?.classList.toggle('active', isLyrics);
      positionPopup(ui.bottomMenu, event.clientX, event.clientY);
    });
  }

  ui.bottomModeControlsBtn?.addEventListener('click', () => {
    hideBottomMenu();
    setBottomBarMode('controls');
  });

  ui.bottomModeLyricsBtn?.addEventListener('click', () => {
    hideBottomMenu();
    setBottomBarMode('lyrics');
  });
}
