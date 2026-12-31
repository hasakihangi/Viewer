import { t } from '../i18n.js';
import {
  bridge, ui, screen, state, currentTrack, videoPictureOpen, samePath, esc
} from '../state.js';
import { renderSubtitleReader } from '../lyrics.js';
import { computeVideoStageLayout } from '../video-layout.js';
import type { MediaTrackMeta, SubtitlesResponse, SubtitleTrack } from '../types/bridge.js';

export interface SubtitleCallbacks {
  renderTransport: () => void;
  rememberVideo: () => void;
}

let subtitleToken = 0;
let lastCueHtml = '';
let onRenderTransport: () => void = () => {};
let onRememberVideo: () => void = () => {};

export function configureSubtitleCallbacks(callbacks: SubtitleCallbacks): void {
  onRenderTransport = callbacks.renderTransport;
  onRememberVideo = callbacks.rememberVideo;
}

export function defaultSubtitleKey(tracks: SubtitleTrack[]): string {
  const embedded = tracks.filter((item) => item.source === 'embedded');
  const chinese = embedded.find((item) => item.chinese);
  if (chinese) return chinese.key;
  if (embedded.length) return embedded[0].key;
  const srt = tracks.find((item) => item.source === 'srt');
  if (srt) return srt.key;
  const ass = tracks.find((item) => item.source === 'ass');
  return ass ? ass.key : '';
}

export function hasActiveSubtitles(): boolean {
  return state.subtitleTracks.length > 0 && (!!state.subtitleChoice || !!state.secondarySubtitleChoice);
}

const CUE_GAP_PX = 4;
const CUE_BOTTOM_MARGIN_PX = 14;

function computeSubtitleReserveHeight(stageH: number): number {
  const fontSize = parseFloat(window.getComputedStyle(ui.cueLine).fontSize) || 20;
  const primaryLineH = fontSize * 1.4;
  const hasBothTracks = !!state.subtitleChoice && !!state.secondarySubtitleChoice;
  const baseCueH = hasBothTracks
    ? (primaryLineH * 2 + fontSize * 0.82 * 1.4 + 3)
    : (primaryLineH * 2);
  const desired = Math.ceil(CUE_GAP_PX + baseCueH + CUE_BOTTOM_MARGIN_PX);
  return Math.min(Math.floor(stageH * 0.35), desired);
}

function clearVideoFrameLayout(): void {
  ui.videoStage.style.removeProperty('--video-frame-top');
  ui.videoStage.style.removeProperty('--video-frame-h');
}

export function applySubtitleChoices(
  preferredPrimary: string | null | undefined,
  preferredSecondary: string | null | undefined
): void {
  const tracks = state.subtitleTracks;
  let primaryKey = '';
  if (tracks.length === 0) primaryKey = '';
  else if (preferredPrimary === '') primaryKey = '';
  else if (typeof preferredPrimary === 'string' && tracks.some((item) => item.key === preferredPrimary)) {
    primaryKey = preferredPrimary;
  } else {
    primaryKey = defaultSubtitleKey(tracks);
  }

  let secondaryKey = '';
  if (
    tracks.length > 1
    && typeof preferredSecondary === 'string'
    && preferredSecondary !== ''
    && preferredSecondary !== primaryKey
    && tracks.some((item) => item.key === preferredSecondary)
  ) {
    secondaryKey = preferredSecondary;
  }

  state.subtitleChoice = tracks.length ? primaryKey : null;
  state.secondarySubtitleChoice = tracks.length > 1 ? secondaryKey : '';

  const primary = tracks.find((item) => item.key === primaryKey);
  const secondary = tracks.find((item) => item.key === secondaryKey);
  state.activeCues = primary ? (primary.cues || []) : [];
  state.secondaryCues = secondary ? (secondary.cues || []) : [];

  if (state.videoResume && state.liveKind === 'video' && samePath(state.videoResume.path, state.livePath)) {
    state.videoResume.subtitleKey = state.subtitleChoice;
    state.videoResume.secondarySubtitleKey = state.secondarySubtitleChoice;
  }
  if (tracks.length === 0 && state.subtitleReading) state.subtitleReading = false;
  if (state.view === 'lyrics' && state.queue.kind === 'video') {
    if (state.subtitleReading) renderSubtitleReader();
    else {
      updateCue();
      positionCueLine();
    }
  }
  onRenderTransport();
}

export async function loadSubtitles(
  track: MediaTrackMeta,
  preferredPrimary: string | null | undefined,
  preferredSecondary: string | null | undefined
): Promise<void> {
  const token = ++subtitleToken;
  let subtitleData: SubtitlesResponse = { tracks: [] };
  try {
    subtitleData = (JSON.parse(await bridge.readSubtitles(track.path)) as SubtitlesResponse | null) || subtitleData;
  } catch {
    subtitleData = { tracks: [] };
  }
  if (token !== subtitleToken || !samePath(state.livePath, track.path) || state.liveKind !== 'video') return;
  state.subtitleTracks = Array.isArray(subtitleData.tracks) ? subtitleData.tracks : [];
  applySubtitleChoices(preferredPrimary, preferredSecondary);
  if (state.videoArmed) onRememberVideo();
}

export function clearCueLine(): void {
  if (lastCueHtml !== '') {
    lastCueHtml = '';
    ui.cueLine.innerHTML = '';
  }
}

export function positionCueLine(): void {
  if (!videoPictureOpen()) {
    clearVideoFrameLayout();
    return;
  }
  const stageW = ui.videoStage.clientWidth;
  const stageH = ui.videoStage.clientHeight;
  if (stageW <= 0 || stageH <= 0) return;

  const subBelow = !!state.videoSubtitleBelow && hasActiveSubtitles();
  const reserveBelow = subBelow ? computeSubtitleReserveHeight(stageH) : 0;
  const cueH = lastCueHtml ? (ui.cueLine.offsetHeight || 0) : 0;

  const layout = computeVideoStageLayout({
    stageW,
    stageH,
    videoW: screen.videoWidth,
    videoH: screen.videoHeight,
    subBelow,
    reserveBelow,
    cueH,
    gap: CUE_GAP_PX,
    bottomMargin: CUE_BOTTOM_MARGIN_PX
  });

  if (subBelow) {
    ui.videoStage.style.setProperty('--video-frame-top', layout.frameTop + 'px');
    ui.videoStage.style.setProperty('--video-frame-h', layout.frameH + 'px');
  } else {
    clearVideoFrameLayout();
  }

  if (!lastCueHtml) return;
  ui.cueLine.style.top = layout.cueTop + 'px';
  ui.cueLine.style.bottom = 'auto';
}

export function updateCue(): void {
  if (!videoPictureOpen()) {
    clearCueLine();
    return;
  }
  const ms = (screen.currentTime || 0) * 1000;
  const primaryLines: string[] = [];
  for (const cue of state.activeCues) {
    if (cue.startMs <= ms && ms < cue.endMs && cue.text) primaryLines.push(cue.text);
  }
  const secondaryLines: string[] = [];
  for (const cue of state.secondaryCues) {
    if (cue.startMs <= ms && ms < cue.endMs && cue.text) secondaryLines.push(cue.text);
  }

  let html = '';
  if (primaryLines.length > 0) {
    html += '<div class="cue-primary">' + esc(primaryLines.join('\n')) + '</div>';
  }
  if (secondaryLines.length > 0) {
    html += '<div class="cue-secondary">' + esc(secondaryLines.join('\n')) + '</div>';
  }

  if (html !== lastCueHtml) {
    lastCueHtml = html;
    ui.cueLine.innerHTML = html;
    if (html) positionCueLine();
  }
}

export function hideSubMenu(): void {
  ui.subMenu.hidden = true;
  ui.subMenu.innerHTML = '';
}

export function showSubMenu(): void {
  const tracks = state.subtitleTracks;
  if (tracks.length === 0) return;
  const primary = state.subtitleChoice ?? '';
  const secondary = state.secondarySubtitleChoice ?? '';

  const parts = ['<div class="sub-menu-label">' + esc(t('media.primarySub')) + '</div>'];
  tracks.forEach((item) => {
    parts.push('<button type="button" class="' + (item.key === primary ? 'on' : '') + '" data-sub-primary="' + esc(item.key) + '">' + esc(item.label || item.key) + '</button>');
  });
  parts.push('<button type="button" class="' + (primary === '' ? 'on' : '') + '" data-sub-primary="">' + esc(t('media.subOff')) + '</button>');

  if (tracks.length > 1) {
    parts.push('<div class="sub-menu-sep"></div><div class="sub-menu-label">' + esc(t('media.secondarySub')) + '</div>');
    tracks.forEach((item) => {
      parts.push('<button type="button" class="' + (item.key === secondary ? 'on' : '') + '" data-sub-secondary="' + esc(item.key) + '">' + esc(item.label || item.key) + '</button>');
    });
    parts.push('<button type="button" class="' + (secondary === '' ? 'on' : '') + '" data-sub-secondary="">' + esc(t('media.subNone')) + '</button>');
  }

  ui.subMenu.innerHTML = parts.join('');
  ui.subMenu.hidden = false;
  const rect = ui.subBtn.getBoundingClientRect();
  const menu = ui.subMenu.getBoundingClientRect();
  const left = Math.max(8, Math.min(rect.left, window.innerWidth - menu.width - 8));
  const top = Math.max(8, rect.top - menu.height - 8);
  ui.subMenu.style.left = left + 'px';
  ui.subMenu.style.top = top + 'px';
}

export function bindSubtitleEvents(): void {
  ui.subBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    if (ui.subMenu.hidden) showSubMenu();
    else hideSubMenu();
  });
  ui.subMenu.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const primaryBtn = target.closest<HTMLElement>('[data-sub-primary]');
    if (primaryBtn) {
      const nextPrimary = primaryBtn.dataset.subPrimary ?? '';
      const nextSecondary = nextPrimary && nextPrimary === state.secondarySubtitleChoice ? '' : state.secondarySubtitleChoice;
      applySubtitleChoices(nextPrimary, nextSecondary);
      if (state.videoArmed) onRememberVideo();
      showSubMenu();
      return;
    }
    const secondaryBtn = target.closest<HTMLElement>('[data-sub-secondary]');
    if (secondaryBtn) {
      const nextSecondary = secondaryBtn.dataset.subSecondary ?? '';
      const nextPrimary = nextSecondary && nextSecondary === state.subtitleChoice ? '' : state.subtitleChoice;
      applySubtitleChoices(nextPrimary, nextSecondary);
      if (state.videoArmed) onRememberVideo();
      showSubMenu();
    }
  });
}
