import { t } from '../i18n.js';
import { ui, state, activeMedia, currentTrack, applyVolume } from '../state.js';

export type SentenceRepeatPhase = 'idle' | 'playing' | 'fade' | 'hold';

export interface SentenceRepeatLine {
  time: number;
  endTime?: number | null;
}

export interface SentenceRepeatState {
  enabled: boolean;
  lineIndex: number;
  doneCount: number;
  phase: SentenceRepeatPhase;
  fadeStartMs: number;
  fadeDurationMs: number;
  holdDurationMs: number;
  holdStartedAt: number;
  holdRemainingMs: number;
  baseVolume: number;
  waitTimer: number;
}

export interface SentenceRepeatContext {
  getReaderKind: () => '' | 'audio' | 'video';
  getActiveReaderLines: () => readonly SentenceRepeatLine[];
  updateActiveLyric: (mode: string) => void;
}

const sentenceRepeat: SentenceRepeatState = {
  enabled: false,
  lineIndex: -1,
  doneCount: 0,
  phase: 'idle',
  fadeStartMs: 0,
  fadeDurationMs: 0,
  holdDurationMs: 0,
  holdStartedAt: 0,
  holdRemainingMs: 0,
  baseVolume: 0.8,
  waitTimer: 0
};

let ctx: SentenceRepeatContext = {
  getReaderKind: () => '',
  getActiveReaderLines: () => [],
  updateActiveLyric: () => {}
};

export function configureSentenceRepeatContext(next: SentenceRepeatContext): void {
  ctx = next;
}

export function getRepeatSpan(): number {
  return Math.max(1, Math.min(10, state.sentenceRepeatSpan || 1));
}

export function getSentenceRepeatLineIndex(): number {
  return sentenceRepeat.lineIndex;
}

export function getSentenceRepeatPhase(): SentenceRepeatPhase {
  return sentenceRepeat.phase;
}

export function jumpSentenceRepeatToLine(lineIndex: number): void {
  if (!isSentenceRepeatActive()) return;
  cancelSentenceRepeatWait();
  sentenceRepeat.lineIndex = lineIndex;
  sentenceRepeat.doneCount = 0;
  syncSentenceRepeatUi();
}

function canUseSentenceRepeat(): boolean {
  return !!ctx.getReaderKind() && ctx.getActiveReaderLines().length > 0 && !!currentTrack();
}

export function isSentenceRepeatActive(): boolean {
  return sentenceRepeat.enabled && canUseSentenceRepeat();
}

export function isSentenceRepeatHolding(): boolean {
  return isSentenceRepeatActive() && (sentenceRepeat.phase === 'hold' || sentenceRepeat.phase === 'fade');
}

export function cancelSentenceRepeatWait(): void {
  if (sentenceRepeat.waitTimer) {
    window.clearTimeout(sentenceRepeat.waitTimer);
    sentenceRepeat.waitTimer = 0;
  }
  sentenceRepeat.holdStartedAt = 0;
  sentenceRepeat.holdRemainingMs = 0;
  if (sentenceRepeat.phase === 'fade' || sentenceRepeat.phase === 'hold') {
    sentenceRepeat.phase = sentenceRepeat.enabled ? 'playing' : 'idle';
    applyVolume();
  }
}

export function pauseSentenceRepeatByUser(): void {
  if (!isSentenceRepeatActive()) return;
  if (sentenceRepeat.phase === 'hold') {
    if (sentenceRepeat.waitTimer) {
      window.clearTimeout(sentenceRepeat.waitTimer);
      sentenceRepeat.waitTimer = 0;
    }
    if (sentenceRepeat.holdStartedAt > 0) {
      const elapsed = performance.now() - sentenceRepeat.holdStartedAt;
      sentenceRepeat.holdRemainingMs = Math.max(0, sentenceRepeat.holdRemainingMs - elapsed);
      sentenceRepeat.holdStartedAt = 0;
    }
  } else if (sentenceRepeat.phase === 'fade') {
    sentenceRepeat.phase = 'hold';
    sentenceRepeat.holdRemainingMs = Math.max(0, sentenceRepeat.holdDurationMs);
    sentenceRepeat.holdStartedAt = 0;
    applyVolume();
  }
  activeMedia().pause();
  syncSentenceRepeatUi();
}

export function resumeSentenceRepeatByUser(): void {
  if (!isSentenceRepeatActive()) return;
  if (sentenceRepeat.phase === 'hold') {
    const remain = Math.max(0, Math.round(sentenceRepeat.holdRemainingMs));
    if (remain <= 0) {
      finishSentenceRepeatPause();
    } else {
      sentenceRepeat.holdStartedAt = performance.now();
      sentenceRepeat.waitTimer = window.setTimeout(finishSentenceRepeatPause, remain);
      syncSentenceRepeatUi();
    }
    return;
  }
  activeMedia().play().catch(() => {});
  syncSentenceRepeatUi();
}

function getRepeatLineEndTime(index: number): number {
  const lines = ctx.getActiveReaderLines();
  const line = lines[index];
  if (!line) return 0;
  if (typeof line.endTime === 'number' && Number.isFinite(line.endTime) && line.endTime > line.time) {
    return line.endTime;
  }
  const next = lines[index + 1];
  if (next && next.time > line.time) return next.time;
  const media = activeMedia();
  if (Number.isFinite(media.duration) && media.duration > line.time) return media.duration;
  return line.time + 5;
}

function getRepeatGroupEndTime(startIndex: number): number {
  const lines = ctx.getActiveReaderLines();
  const lastIdx = Math.min(lines.length - 1, startIndex + getRepeatSpan() - 1);
  const lastLine = lines[lastIdx];
  if (!lastLine) return 0;
  const explicitEnd = typeof lastLine.endTime === 'number' && Number.isFinite(lastLine.endTime) && lastLine.endTime > lastLine.time
    ? lastLine.endTime
    : null;
  const nextAfter = lines[lastIdx + 1];
  if (nextAfter && nextAfter.time > lastLine.time) {
    if (explicitEnd !== null && (nextAfter.time - explicitEnd) > 3) {
      return explicitEnd + 3;
    }
    return nextAfter.time;
  }
  return getRepeatLineEndTime(lastIdx);
}

function currentLineIndexAtTime(time: number): number {
  const lines = ctx.getActiveReaderLines();
  if (lines.length === 0) return -1;
  for (let i = 0; i < lines.length; i += 1) {
    const start = lines[i].time;
    const end = getRepeatLineEndTime(i);
    if (time >= start - 0.05 && time < end) return i;
  }
  let index = 0;
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].time <= time + 0.05) index = i;
    else break;
  }
  return index;
}

export function syncSentenceRepeatUi(): void {
  const available = canUseSentenceRepeat();
  if (!available && sentenceRepeat.enabled) {
    cancelSentenceRepeatWait();
    sentenceRepeat.enabled = false;
    sentenceRepeat.lineIndex = -1;
    sentenceRepeat.doneCount = 0;
    sentenceRepeat.phase = 'idle';
  }
  const active = sentenceRepeat.enabled && available;
  if (ui.sentenceRepeatBtn) {
    ui.sentenceRepeatBtn.hidden = !available;
    ui.sentenceRepeatBtn.classList.toggle('on', active);
    ui.sentenceRepeatBtn.setAttribute('aria-pressed', active ? 'true' : 'false');
  }
  if (ui.repeatFloat) ui.repeatFloat.hidden = !active;
  document.body.classList.toggle('has-repeat-float', active);
  if (ui.repeatSpanVal) {
    ui.repeatSpanVal.textContent = t('repeat.linesUnit', { n: getRepeatSpan() });
  }
  if (ui.repeatCountVal) {
    ui.repeatCountVal.textContent = t('repeat.timesUnit', { n: state.sentenceRepeatCount });
  }
  if (ui.repeatPauseVal) {
    ui.repeatPauseVal.textContent = t('repeat.secUnit', { n: state.sentenceRepeatPauseSec });
  }
  if (ui.repeatFloatProgress) {
    if (!active) {
      ui.repeatFloatProgress.textContent = '';
    } else if (sentenceRepeat.phase === 'fade' || sentenceRepeat.phase === 'hold') {
      ui.repeatFloatProgress.textContent = `${sentenceRepeat.doneCount}/${state.sentenceRepeatCount} · ${t('repeat.pausing')}`;
    } else {
      const cur = Math.min(state.sentenceRepeatCount, sentenceRepeat.doneCount + 1);
      ui.repeatFloatProgress.textContent = `${cur}/${state.sentenceRepeatCount}`;
    }
  }
}

export function stopSentenceRepeat(): void {
  const wasHolding = sentenceRepeat.enabled && (sentenceRepeat.phase === 'hold' || sentenceRepeat.phase === 'fade');
  cancelSentenceRepeatWait();
  sentenceRepeat.phase = 'idle';
  if (!sentenceRepeat.enabled) {
    syncSentenceRepeatUi();
    return;
  }
  sentenceRepeat.enabled = false;
  sentenceRepeat.lineIndex = -1;
  sentenceRepeat.doneCount = 0;
  applyVolume();
  if (wasHolding && !state.userPaused && currentTrack()) {
    const media = activeMedia();
    if (media.paused) media.play().catch(() => {});
  }
  syncSentenceRepeatUi();
}

export function toggleSentenceRepeat(): void {
  if (!canUseSentenceRepeat()) {
    stopSentenceRepeat();
    return;
  }
  if (sentenceRepeat.enabled) {
    stopSentenceRepeat();
    return;
  }
  cancelSentenceRepeatWait();
  const lines = ctx.getActiveReaderLines();
  const media = activeMedia();
  const nowTime = Number.isFinite(media.currentTime) ? media.currentTime : 0;
  const curIdx = Math.max(0, currentLineIndexAtTime(nowTime));
  sentenceRepeat.enabled = true;
  sentenceRepeat.lineIndex = curIdx;
  sentenceRepeat.doneCount = 0;
  sentenceRepeat.phase = 'playing';
  state.userPaused = false;
  applyVolume();
  media.currentTime = lines[curIdx].time;
  if (media.paused) media.play().catch(() => {});
  ctx.updateActiveLyric('seek');
  syncSentenceRepeatUi();
}

export function stepSentenceRepeat(delta: number): void {
  const lines = ctx.getActiveReaderLines();
  if (!isSentenceRepeatActive() || lines.length === 0) return;
  cancelSentenceRepeatWait();
  const base = sentenceRepeat.lineIndex >= 0 ? sentenceRepeat.lineIndex : Math.max(0, state.activeLyric);
  const next = Math.max(0, Math.min(lines.length - 1, base + delta * getRepeatSpan()));
  sentenceRepeat.lineIndex = next;
  sentenceRepeat.doneCount = 0;
  sentenceRepeat.phase = 'playing';
  state.userPaused = false;
  applyVolume();
  const media = activeMedia();
  media.currentTime = lines[next].time;
  if (media.paused) media.play().catch(() => {});
  ctx.updateActiveLyric('seek');
  syncSentenceRepeatUi();
}

export function syncSentenceRepeatOnSeek(): void {
  if (!isSentenceRepeatActive()) return;
  cancelSentenceRepeatWait();
  const media = activeMedia();
  sentenceRepeat.lineIndex = Math.max(0, currentLineIndexAtTime(Number.isFinite(media.currentTime) ? media.currentTime : 0));
  sentenceRepeat.doneCount = 0;
  sentenceRepeat.phase = 'playing';
  applyVolume();
  if (!state.userPaused && media.paused) media.play().catch(() => {});
  syncSentenceRepeatUi();
}

function finishSentenceRepeatPause(): void {
  sentenceRepeat.waitTimer = 0;
  sentenceRepeat.holdStartedAt = 0;
  sentenceRepeat.holdRemainingMs = 0;
  if (!isSentenceRepeatActive()) {
    sentenceRepeat.phase = 'idle';
    applyVolume();
    syncSentenceRepeatUi();
    return;
  }
  if (state.userPaused) {
    syncSentenceRepeatUi();
    return;
  }
  const lines = ctx.getActiveReaderLines();
  const targetMedia = activeMedia();
  applyVolume();
  if (sentenceRepeat.doneCount < state.sentenceRepeatCount) {
    const line = lines[sentenceRepeat.lineIndex];
    if (!line) {
      stopSentenceRepeat();
      return;
    }
    sentenceRepeat.phase = 'playing';
    targetMedia.currentTime = line.time;
    targetMedia.play().catch(() => {});
    ctx.updateActiveLyric('seek');
  } else {
    const nextStart = sentenceRepeat.lineIndex + getRepeatSpan();
    if (nextStart < lines.length) {
      sentenceRepeat.lineIndex = nextStart;
      sentenceRepeat.doneCount = 0;
      sentenceRepeat.phase = 'playing';
      targetMedia.currentTime = lines[sentenceRepeat.lineIndex].time;
      targetMedia.play().catch(() => {});
      ctx.updateActiveLyric('seek');
    } else {
      state.userPaused = true;
      stopSentenceRepeat();
      return;
    }
  }
  syncSentenceRepeatUi();
}

function startSentenceHold(holdMs: number): void {
  const media = activeMedia();
  sentenceRepeat.phase = 'hold';
  sentenceRepeat.holdRemainingMs = Math.max(0, holdMs);
  sentenceRepeat.holdStartedAt = 0;
  media.pause();
  syncSentenceRepeatUi();
  if (state.userPaused) return;
  if (holdMs <= 0) {
    finishSentenceRepeatPause();
    return;
  }
  sentenceRepeat.holdStartedAt = performance.now();
  sentenceRepeat.waitTimer = window.setTimeout(finishSentenceRepeatPause, holdMs);
}

export function updateSentenceRepeat(): void {
  if (!isSentenceRepeatActive() || state.userPaused) return;
  const media = activeMedia();

  if (sentenceRepeat.phase === 'hold') return;

  if (sentenceRepeat.phase === 'fade') {
    if (media.paused) {
      cancelSentenceRepeatWait();
      syncSentenceRepeatUi();
      return;
    }
    const elapsed = performance.now() - sentenceRepeat.fadeStartMs;
    const ratio = sentenceRepeat.fadeDurationMs > 0 ? Math.min(1, elapsed / sentenceRepeat.fadeDurationMs) : 1;
    const remain = 1 - ratio;
    media.volume = Math.max(0, sentenceRepeat.baseVolume * remain * remain);
    if (ratio >= 1) {
      startSentenceHold(sentenceRepeat.holdDurationMs);
    }
    return;
  }

  if (media.paused) return;
  const lines = ctx.getActiveReaderLines();
  const idx = sentenceRepeat.lineIndex;
  if (idx < 0 || idx >= lines.length) {
    sentenceRepeat.lineIndex = Math.max(0, currentLineIndexAtTime(media.currentTime || 0));
    return;
  }
  const end = getRepeatGroupEndTime(idx);
  if ((media.currentTime || 0) < end) return;

  sentenceRepeat.doneCount += 1;
  const pauseMs = Math.max(0, Math.round((state.sentenceRepeatPauseSec || 0) * 1000));
  const fadeMs = (!state.muted && state.volume > 0) ? 220 : 0;
  sentenceRepeat.holdDurationMs = pauseMs;

  if (fadeMs > 0) {
    sentenceRepeat.phase = 'fade';
    sentenceRepeat.fadeStartMs = performance.now();
    sentenceRepeat.fadeDurationMs = fadeMs;
    sentenceRepeat.baseVolume = state.volume;
    syncSentenceRepeatUi();
  } else {
    startSentenceHold(pauseMs);
  }
}
