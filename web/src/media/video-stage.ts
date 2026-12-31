import { ui, screen, state, currentTrack } from '../state.js';
import { consumeWordCardDismissedOnDown } from '../lyrics/dictionary-card.js';
import { hasActiveSubtitles } from './subtitles.js';

export interface VideoStageCallbacks {
  togglePlay: () => void;
  toggleSubtitleReading: () => void;
}

interface RectBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

const INTERACTIVE_SELECTOR = [
  'button',
  'input',
  'textarea',
  'a',
  '#lyricsNotePane',
  '#lyricsNoteToggle',
  '#repeatFloat',
  '#stageCollapseBtn',
  '.word-card',
  '.lyric-jump',
  '.lyric-word'
].join(', ');

const DBLCLICK_DEBOUNCE_MS = 220;

function isVideoStageActive(): boolean {
  return state.view === 'lyrics' && state.queue.kind === 'video' && !!currentTrack();
}

function isInteractiveTarget(target: Element | null): boolean {
  return !!(target && target.closest(INTERACTIVE_SELECTOR));
}

function hasTextSelection(): boolean {
  const sel = window.getSelection?.();
  return !!(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
}

function isPointInBounds(x: number, y: number, bounds: RectBounds | null): boolean {
  return !!bounds && x >= bounds.left && x <= bounds.right && y >= bounds.top && y <= bounds.bottom;
}

/**
 * Computes the actual rendered video rectangle inside the `<video>` element,
 * accounting for `object-fit: contain` and `object-position` (`left center`
 * in subtitle reading mode, `center center` in standard playback).
 */
export function getRenderedVideoBounds(videoEl: HTMLVideoElement): RectBounds | null {
  const box = videoEl.getBoundingClientRect();
  if (box.width <= 0 || box.height <= 0) return null;

  const vw = videoEl.videoWidth;
  const vh = videoEl.videoHeight;
  if (vw <= 0 || vh <= 0) {
    return { left: box.left, top: box.top, right: box.right, bottom: box.bottom };
  }

  const videoAspect = vw / vh;
  const boxAspect = box.width / box.height;
  let renderW: number;
  let renderH: number;
  if (videoAspect > boxAspect) {
    renderW = box.width;
    renderH = box.width / videoAspect;
  } else {
    renderH = box.height;
    renderW = box.height * videoAspect;
  }

  const left = state.subtitleReading
    ? box.left
    : box.left + (box.width - renderW) / 2;
  const top = box.top + (box.height - renderH) / 2;

  return {
    left,
    top,
    right: left + renderW,
    bottom: top + renderH
  };
}

function isPointInVideoContent(clientX: number, clientY: number): boolean {
  return isPointInBounds(clientX, clientY, getRenderedVideoBounds(screen));
}

function isPointInSubtitleArea(clientX: number, clientY: number, target: Element | null): boolean {
  if (state.subtitleReading) {
    return !!(target && target.closest('#lyricsScroll'));
  }
  if (hasActiveSubtitles() && ui.cueLine && ui.cueLine.childElementCount > 0) {
    return isPointInBounds(clientX, clientY, ui.cueLine.getBoundingClientRect());
  }
  return false;
}

export function bindVideoStageInteractions({ togglePlay, toggleSubtitleReading }: VideoStageCallbacks): void {
  let clickTimer = 0;

  const clearPendingClick = (): void => {
    if (clickTimer) {
      window.clearTimeout(clickTimer);
      clickTimer = 0;
    }
  };

  ui.viewLyrics.addEventListener('click', (event: MouseEvent) => {
    if (!isVideoStageActive() || event.button !== 0) return;
    if (consumeWordCardDismissedOnDown()) return;
    const target = event.target instanceof Element ? event.target : null;
    if (isInteractiveTarget(target) || hasTextSelection()) return;
    if (state.subtitleReading && target?.closest('#lyricsScroll')) return;

    // Only clicking the actual rendered video picture toggles play/pause.
    if (!isPointInVideoContent(event.clientX, event.clientY)) return;

    if (state.subtitleTracks.length === 0) {
      togglePlay();
      return;
    }

    if (clickTimer) {
      clearPendingClick();
      return;
    }

    clickTimer = window.setTimeout(() => {
      clickTimer = 0;
      if (isVideoStageActive() && !hasTextSelection()) {
        togglePlay();
      }
    }, DBLCLICK_DEBOUNCE_MS);
  });

  ui.viewLyrics.addEventListener('dblclick', (event: MouseEvent) => {
    if (!isVideoStageActive() || state.subtitleTracks.length === 0) return;
    const target = event.target instanceof Element ? event.target : null;
    if (isInteractiveTarget(target)) return;

    // Double-clicking either the video picture or the subtitle area (including when overlapping)
    // toggles subtitle reading mode.
    const inVideo = isPointInVideoContent(event.clientX, event.clientY);
    const inSubtitle = isPointInSubtitleArea(event.clientX, event.clientY, target);
    if (!inVideo && !inSubtitle) return;

    clearPendingClick();
    window.getSelection?.()?.removeAllRanges?.();
    toggleSubtitleReading();
  });
}
