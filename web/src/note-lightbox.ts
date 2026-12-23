import { t } from './i18n.js';
import { bridgeClient } from './bridge.js';
import { mediaUrl } from './state.js';
import type { AnnotationRect } from './types/notepad.js';

const SVG_NS = 'http://www.w3.org/2000/svg';

const PALETTE_COLORS = [
  '#E23D3D',
  '#F97316',
  '#EAB308',
  '#22C55E',
  '#3B82F6',
  '#A855F7',
  '#FFFFFF',
  '#1C1D21'
];

export interface RenderRectsOptions {
  selectedId?: string | null;
  strokeScale?: number;
}

export interface NoteImageLightboxOptions {
  rootDir: string;
  notePath: string;
  file?: string;
  fullPath: string;
  rects?: AnnotationRect[];
  onChange?: ((rects: AnnotationRect[]) => void) | null;
}

interface ActiveSession {
  rootDir: string;
  notePath: string;
  file?: string;
  fullPath: string;
  rects: AnnotationRect[];
  onChange: ((rects: AnnotationRect[]) => void) | null;
}

type InteractionState =
  | { mode: 'pan'; startX: number; startY: number; origPanX: number; origPanY: number }
  | { mode: 'resize'; handle: string; rect: AnnotationRect; orig: { x: number; y: number; w: number; h: number } }
  | { mode: 'move'; rect: AnnotationRect; startPt: { x: number; y: number }; origX: number; origY: number; moved: boolean }
  | { mode: 'draw'; rect: AnnotationRect; anchor: { x: number; y: number }; hitFallback: AnnotationRect | null };

export function renderRectsToSvg(
  svgEl: SVGSVGElement | null,
  rects: AnnotationRect[] | null | undefined,
  { selectedId = null, strokeScale = 1 }: RenderRectsOptions = {}
): void {
  if (!svgEl) return;
  svgEl.innerHTML = '';
  if (!Array.isArray(rects) || rects.length === 0) return;

  for (const r of rects) {
    if (!r || r.w <= 0 || r.h <= 0) continue;
    const isSel = !!selectedId && r.id === selectedId;
    const x = r.x * 1000;
    const y = r.y * 1000;
    const w = r.w * 1000;
    const h = r.h * 1000;
    const strokeW = Math.max(1.5, (Number(r.strokeWidth) || 3) * strokeScale);

    const g = document.createElementNS(SVG_NS, 'g');
    g.dataset.rectId = r.id || '';
    g.setAttribute('class', isSel ? 'nplb-rect-group is-selected' : 'nplb-rect-group');

    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', String(x));
    rect.setAttribute('y', String(y));
    rect.setAttribute('width', String(w));
    rect.setAttribute('height', String(h));
    rect.setAttribute('fill', isSel ? 'rgba(59, 130, 246, 0.08)' : 'none');
    rect.setAttribute('stroke', r.color || '#E23D3D');
    rect.setAttribute('stroke-width', String(strokeW));
    rect.setAttribute('vector-effect', 'non-scaling-stroke');
    rect.setAttribute('class', 'nplb-rect-shape');
    g.appendChild(rect);

    if (isSel) {
      const hitStroke = document.createElementNS(SVG_NS, 'rect');
      hitStroke.setAttribute('x', String(x));
      hitStroke.setAttribute('y', String(y));
      hitStroke.setAttribute('width', String(w));
      hitStroke.setAttribute('height', String(h));
      hitStroke.setAttribute('fill', 'none');
      hitStroke.setAttribute('stroke', '#3B82F6');
      hitStroke.setAttribute('stroke-width', '1');
      hitStroke.setAttribute('stroke-dasharray', '4 3');
      hitStroke.setAttribute('vector-effect', 'non-scaling-stroke');
      hitStroke.setAttribute('pointer-events', 'none');
      g.appendChild(hitStroke);
    }

    svgEl.appendChild(g);
  }
}

let overlay: HTMLDivElement | null = null;
let stageEl: HTMLDivElement | null = null;
let contentEl: HTMLDivElement | null = null;
let imgEl: HTMLImageElement | null = null;
let svgEl: SVGSVGElement | null = null;
let handlesLayer: HTMLDivElement | null = null;
let toolbarEl: HTMLDivElement | null = null;
let selectToolBtn: HTMLButtonElement | null = null;
let rectToolBtn: HTMLButtonElement | null = null;
let colorBtn: HTMLButtonElement | null = null;
let colorDot: HTMLSpanElement | null = null;
let colorPopover: HTMLDivElement | null = null;
let deleteBtn: HTMLButtonElement | null = null;

let activeSession: ActiveSession | null = null;
let currentTool: 'select' | 'rect' = 'rect';
let currentColor = PALETTE_COLORS[0];
let scale = 1;
let panX = 0;
let panY = 0;
let baseW = 0;
let baseH = 0;
let selectedId: string | null = null;
let interaction: InteractionState | null = null;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function genId(): string {
  return 'r_' + Math.random().toString(36).slice(2, 10);
}

function isOpen(): boolean {
  return !!(overlay && !overlay.hidden && activeSession);
}

function updateTransform(): void {
  if (!contentEl) return;
  contentEl.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
}

function fitToViewport(): void {
  if (!imgEl || !stageEl || !contentEl || !imgEl.naturalWidth || !imgEl.naturalHeight) return;
  const sw = Math.max(200, stageEl.clientWidth - 64);
  const sh = Math.max(200, stageEl.clientHeight - 120);
  const ratio = Math.min(sw / imgEl.naturalWidth, sh / imgEl.naturalHeight, 1);
  baseW = Math.max(1, Math.round(imgEl.naturalWidth * ratio));
  baseH = Math.max(1, Math.round(imgEl.naturalHeight * ratio));
  contentEl.style.width = `${baseW}px`;
  contentEl.style.height = `${baseH}px`;
  scale = 1;
  panX = 0;
  panY = 0;
  updateTransform();
}

function renderOverlay(): void {
  if (!activeSession || !svgEl) return;
  renderRectsToSvg(svgEl, activeSession.rects, { selectedId, strokeScale: 1 });
  renderHandles();
  updateToolbarState();
}

function renderHandles(): void {
  if (!handlesLayer || !activeSession) return;
  handlesLayer.innerHTML = '';
  const sel = selectedId ? activeSession.rects.find((r) => r.id === selectedId) : null;
  if (!sel) return;

  const corners = [
    { key: 'nw', x: sel.x, y: sel.y },
    { key: 'ne', x: sel.x + sel.w, y: sel.y },
    { key: 'sw', x: sel.x, y: sel.y + sel.h },
    { key: 'se', x: sel.x + sel.w, y: sel.y + sel.h }
  ];

  for (const c of corners) {
    const h = document.createElement('div');
    h.className = `nplb-handle nplb-handle-${c.key}`;
    h.dataset.handle = c.key;
    h.style.left = `${c.x * 100}%`;
    h.style.top = `${c.y * 100}%`;
    handlesLayer.appendChild(h);
  }
}

function updateToolbarState(): void {
  if (!toolbarEl || !selectToolBtn || !rectToolBtn || !stageEl) return;
  selectToolBtn.classList.toggle('active', currentTool === 'select');
  rectToolBtn.classList.toggle('active', currentTool === 'rect');
  stageEl.dataset.tool = currentTool;

  const sel = selectedId && activeSession ? activeSession.rects.find((r) => r.id === selectedId) : null;
  const shownColor = sel ? sel.color : currentColor;
  if (colorDot) colorDot.style.borderColor = shownColor;
  if (deleteBtn) deleteBtn.disabled = !sel;

  if (colorPopover) {
    for (const sw of colorPopover.querySelectorAll<HTMLElement>('.nplb-swatch')) {
      sw.classList.toggle('active', (sw.dataset.color || '').toLowerCase() === shownColor.toLowerCase());
    }
  }
}

async function persistRects(): Promise<void> {
  if (!activeSession) return;
  const session = activeSession;
  const snapshot = session.rects.map((r) => ({ ...r }));
  if (typeof session.onChange === 'function') {
    session.onChange(snapshot);
  }
  try {
    await bridgeClient.notepadSaveImageAnnotations(
      session.rootDir,
      session.notePath,
      session.file || session.fullPath,
      { version: 1, rects: snapshot }
    );
  } catch {
    // Keep in-memory state if save fails transiently.
  }
}

function clientToNormalized(clientX: number, clientY: number): { x: number; y: number } {
  if (!contentEl) return { x: 0, y: 0 };
  const rect = contentEl.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: clamp((clientX - rect.left) / rect.width, 0, 1),
    y: clamp((clientY - rect.top) / rect.height, 0, 1)
  };
}

function hitTestRect(nx: number, ny: number): { rect: AnnotationRect; onBorder: boolean } | null {
  if (!activeSession || activeSession.rects.length === 0 || !contentEl) return null;
  const rect = contentEl.getBoundingClientRect();
  const tolX = 8 / Math.max(1, rect.width);
  const tolY = 8 / Math.max(1, rect.height);

  for (let i = activeSession.rects.length - 1; i >= 0; i--) {
    const r = activeSession.rects[i];
    const inOuter = nx >= r.x - tolX && nx <= r.x + r.w + tolX && ny >= r.y - tolY && ny <= r.y + r.h + tolY;
    const inInner = nx > r.x + tolX && nx < r.x + r.w - tolX && ny > r.y + tolY && ny < r.y + r.h - tolY;
    if (inOuter && !inInner) return { rect: r, onBorder: true };
  }
  for (let i = activeSession.rects.length - 1; i >= 0; i--) {
    const r = activeSession.rects[i];
    if (nx >= r.x && nx <= r.x + r.w && ny >= r.y && ny <= r.y + r.h) {
      return { rect: r, onBorder: false };
    }
  }
  return null;
}

function deleteSelectedRect(): void {
  if (!activeSession || !selectedId) return;
  const idx = activeSession.rects.findIndex((r) => r.id === selectedId);
  if (idx < 0) return;
  activeSession.rects.splice(idx, 1);
  selectedId = null;
  renderOverlay();
  void persistRects();
}

function hideColorPopover(): void {
  if (colorPopover) colorPopover.hidden = true;
}

function ensureDom(): void {
  if (overlay) return;

  overlay = document.createElement('div');
  overlay.id = 'noteImageLightbox';
  overlay.className = 'nplb-backdrop';
  overlay.hidden = true;
  overlay.tabIndex = -1;

  stageEl = document.createElement('div');
  stageEl.className = 'nplb-stage';

  contentEl = document.createElement('div');
  contentEl.className = 'nplb-content';

  imgEl = document.createElement('img');
  imgEl.className = 'nplb-img';
  imgEl.alt = '';
  imgEl.draggable = false;

  svgEl = document.createElementNS(SVG_NS, 'svg');
  svgEl.setAttribute('class', 'nplb-svg');
  svgEl.setAttribute('viewBox', '0 0 1000 1000');
  svgEl.setAttribute('preserveAspectRatio', 'none');

  handlesLayer = document.createElement('div');
  handlesLayer.className = 'nplb-handles';

  contentEl.append(imgEl, svgEl, handlesLayer);
  stageEl.appendChild(contentEl);

  toolbarEl = document.createElement('div');
  toolbarEl.className = 'nplb-toolbar';
  toolbarEl.setAttribute('role', 'toolbar');

  selectToolBtn = document.createElement('button');
  selectToolBtn.type = 'button';
  selectToolBtn.className = 'nplb-tool-btn';
  selectToolBtn.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" d="M5 3.5 14.5 10.6 10.2 11.4 12.2 16 10.1 16.9 8.1 12.3 5 15.2z"/></svg>';

  rectToolBtn = document.createElement('button');
  rectToolBtn.type = 'button';
  rectToolBtn.className = 'nplb-tool-btn active';
  rectToolBtn.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true"><rect x="3.5" y="4.5" width="13" height="11" rx="1.2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';

  const divider1 = document.createElement('span');
  divider1.className = 'nplb-divider';

  const colorWrap = document.createElement('div');
  colorWrap.className = 'nplb-color-wrap';

  colorBtn = document.createElement('button');
  colorBtn.type = 'button';
  colorBtn.className = 'nplb-color-btn';
  colorDot = document.createElement('span');
  colorDot.className = 'nplb-color-ring';
  const colorLabel = document.createElement('span');
  colorLabel.className = 'nplb-color-label';
  colorBtn.append(colorDot, colorLabel);
  colorBtn.insertAdjacentHTML('beforeend', '<svg class="nplb-caret" viewBox="0 0 12 12" width="11" height="11" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M2.6 4.4 6 7.8 9.4 4.4"/></svg>');

  colorPopover = document.createElement('div');
  colorPopover.className = 'nplb-color-popover';
  colorPopover.hidden = true;
  for (const hex of PALETTE_COLORS) {
    const sw = document.createElement('button');
    sw.type = 'button';
    sw.className = 'nplb-swatch';
    sw.dataset.color = hex;
    sw.style.background = hex;
    sw.title = hex;
    colorPopover.appendChild(sw);
  }
  colorWrap.append(colorBtn, colorPopover);

  const divider2 = document.createElement('span');
  divider2.className = 'nplb-divider';

  deleteBtn = document.createElement('button');
  deleteBtn.type = 'button';
  deleteBtn.className = 'nplb-tool-btn nplb-delete-btn';
  deleteBtn.disabled = true;
  deleteBtn.innerHTML = '<svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true"><path fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" d="M4.5 6h11M8 6V4.5a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1V6m-6 0 .6 9.2a1.2 1.2 0 0 0 1.2 1.1h4.4a1.2 1.2 0 0 0 1.2-1.1L14 6"/></svg>';

  toolbarEl.append(selectToolBtn, rectToolBtn, divider1, colorWrap, divider2, deleteBtn);
  overlay.append(stageEl, toolbarEl);
  document.body.appendChild(overlay);

  const stage = stageEl;
  const content = contentEl;
  const popover = colorPopover;

  overlay.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });

  selectToolBtn.addEventListener('click', () => {
    currentTool = 'select';
    hideColorPopover();
    updateToolbarState();
  });

  rectToolBtn.addEventListener('click', () => {
    currentTool = 'rect';
    hideColorPopover();
    updateToolbarState();
  });

  colorBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    popover.hidden = !popover.hidden;
  });

  popover.addEventListener('click', (e) => {
    const target = e.target instanceof Element ? e.target : null;
    const sw = target?.closest<HTMLElement>('.nplb-swatch');
    if (!sw) return;
    e.stopPropagation();
    const hex = sw.dataset.color || PALETTE_COLORS[0];
    currentColor = hex;
    if (activeSession && selectedId) {
      const rectTarget = activeSession.rects.find((r) => r.id === selectedId);
      if (rectTarget) {
        rectTarget.color = hex;
        renderOverlay();
        void persistRects();
      }
    }
    hideColorPopover();
    updateToolbarState();
  });

  deleteBtn.addEventListener('click', () => {
    hideColorPopover();
    deleteSelectedRect();
  });

  stage.addEventListener('pointerdown', (e) => {
    if (!isOpen() || !activeSession) return;
    hideColorPopover();

    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      interaction = {
        mode: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origPanX: panX,
        origPanY: panY
      };
      stage.setPointerCapture(e.pointerId);
      return;
    }

    if (e.button !== 0) return;

    const targetEl = e.target instanceof Element ? e.target : null;
    const handleEl = targetEl?.closest<HTMLElement>('.nplb-handle');
    if (handleEl && selectedId) {
      const target = activeSession.rects.find((r) => r.id === selectedId);
      if (target) {
        e.preventDefault();
        interaction = {
          mode: 'resize',
          handle: handleEl.dataset.handle || '',
          rect: target,
          orig: { x: target.x, y: target.y, w: target.w, h: target.h }
        };
        stage.setPointerCapture(e.pointerId);
        return;
      }
    }

    const insideContent = e.target instanceof Node && content.contains(e.target);
    if (!insideContent) {
      if (selectedId) {
        selectedId = null;
        renderOverlay();
      } else {
        closeNoteImageLightbox();
      }
      return;
    }

    const pt = clientToNormalized(e.clientX, e.clientY);
    const hit = hitTestRect(pt.x, pt.y);

    if (currentTool === 'select') {
      if (hit) {
        e.preventDefault();
        selectedId = hit.rect.id || null;
        renderOverlay();
        interaction = {
          mode: 'move',
          rect: hit.rect,
          startPt: pt,
          origX: hit.rect.x,
          origY: hit.rect.y,
          moved: false
        };
        stage.setPointerCapture(e.pointerId);
        return;
      }
      selectedId = null;
      renderOverlay();
      e.preventDefault();
      interaction = {
        mode: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origPanX: panX,
        origPanY: panY
      };
      stage.setPointerCapture(e.pointerId);
      return;
    }

    if (hit && hit.onBorder) {
      e.preventDefault();
      selectedId = hit.rect.id || null;
      renderOverlay();
      interaction = {
        mode: 'move',
        rect: hit.rect,
        startPt: pt,
        origX: hit.rect.x,
        origY: hit.rect.y,
        moved: false
      };
      stage.setPointerCapture(e.pointerId);
      return;
    }

    e.preventDefault();
    const newRect: AnnotationRect = {
      id: genId(),
      x: pt.x,
      y: pt.y,
      w: 0,
      h: 0,
      color: currentColor,
      strokeWidth: 3
    };
    activeSession.rects.push(newRect);
    selectedId = newRect.id || null;
    interaction = {
      mode: 'draw',
      rect: newRect,
      anchor: pt,
      hitFallback: hit ? hit.rect : null
    };
    stage.setPointerCapture(e.pointerId);
    renderOverlay();
  });

  stage.addEventListener('pointermove', (e) => {
    if (!interaction || !activeSession) return;
    if (interaction.mode === 'pan') {
      panX = interaction.origPanX + (e.clientX - interaction.startX);
      panY = interaction.origPanY + (e.clientY - interaction.startY);
      updateTransform();
      return;
    }

    const pt = clientToNormalized(e.clientX, e.clientY);

    if (interaction.mode === 'draw') {
      const x1 = Math.min(interaction.anchor.x, pt.x);
      const y1 = Math.min(interaction.anchor.y, pt.y);
      const x2 = Math.max(interaction.anchor.x, pt.x);
      const y2 = Math.max(interaction.anchor.y, pt.y);
      interaction.rect.x = x1;
      interaction.rect.y = y1;
      interaction.rect.w = x2 - x1;
      interaction.rect.h = y2 - y1;
      renderOverlay();
      return;
    }

    if (interaction.mode === 'move') {
      const dx = pt.x - interaction.startPt.x;
      const dy = pt.y - interaction.startPt.y;
      if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) interaction.moved = true;
      interaction.rect.x = clamp(interaction.origX + dx, 0, 1 - interaction.rect.w);
      interaction.rect.y = clamp(interaction.origY + dy, 0, 1 - interaction.rect.h);
      renderOverlay();
      return;
    }

    if (interaction.mode === 'resize') {
      const { orig, handle } = interaction;
      let left = orig.x;
      let top = orig.y;
      let right = orig.x + orig.w;
      let bottom = orig.y + orig.h;
      if (handle.includes('w')) left = clamp(pt.x, 0, right - 0.008);
      if (handle.includes('e')) right = clamp(pt.x, left + 0.008, 1);
      if (handle.includes('n')) top = clamp(pt.y, 0, bottom - 0.008);
      if (handle.includes('s')) bottom = clamp(pt.y, top + 0.008, 1);
      interaction.rect.x = left;
      interaction.rect.y = top;
      interaction.rect.w = right - left;
      interaction.rect.h = bottom - top;
      renderOverlay();
    }
  });

  function finishInteraction(e: PointerEvent): void {
    if (!interaction || !activeSession) return;
    const done = interaction;
    interaction = null;
    try {
      if (e && stage.hasPointerCapture(e.pointerId)) {
        stage.releasePointerCapture(e.pointerId);
      }
    } catch { /* ignore */ }

    if (done.mode === 'draw') {
      const minPx = 6;
      const rectPxW = done.rect.w * baseW * scale;
      const rectPxH = done.rect.h * baseH * scale;
      if (rectPxW < minPx && rectPxH < minPx) {
        const idx = activeSession.rects.indexOf(done.rect);
        if (idx >= 0) activeSession.rects.splice(idx, 1);
        selectedId = done.hitFallback?.id || null;
        renderOverlay();
      } else {
        renderOverlay();
        void persistRects();
      }
    } else if (done.mode === 'move' && done.moved) {
      void persistRects();
    } else if (done.mode === 'resize') {
      void persistRects();
    }
  }

  stage.addEventListener('pointerup', finishInteraction);
  stage.addEventListener('pointercancel', finishInteraction);

  stage.addEventListener('wheel', (e) => {
    if (!isOpen()) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
    const nextScale = clamp(scale * factor, 0.4, 8);
    if (nextScale === scale) return;

    const stageRect = stage.getBoundingClientRect();
    const cx = e.clientX - (stageRect.left + stageRect.width / 2);
    const cy = e.clientY - (stageRect.top + stageRect.height / 2);
    const ratio = nextScale / scale;
    panX = cx - (cx - panX) * ratio;
    panY = cy - (cy - panY) * ratio;
    scale = nextScale;
    updateTransform();
  }, { passive: false });

  window.addEventListener('resize', () => {
    if (isOpen()) fitToViewport();
  });

  window.addEventListener('keydown', (e) => {
    if (!isOpen()) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (popover && !popover.hidden) {
        hideColorPopover();
      } else if (selectedId) {
        selectedId = null;
        renderOverlay();
      } else {
        closeNoteImageLightbox();
      }
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (selectedId) {
        e.preventDefault();
        e.stopPropagation();
        deleteSelectedRect();
      }
    }
  }, true);
}

function refreshToolbarLabels(): void {
  if (!toolbarEl || !selectToolBtn || !rectToolBtn || !deleteBtn || !colorBtn) return;
  selectToolBtn.title = t('annotate.selectTool');
  selectToolBtn.setAttribute('aria-label', t('annotate.selectTool'));
  rectToolBtn.title = t('annotate.rectTool');
  rectToolBtn.setAttribute('aria-label', t('annotate.rectTool'));
  deleteBtn.title = t('annotate.deleteBox');
  deleteBtn.setAttribute('aria-label', t('annotate.deleteBox'));
  const label = colorBtn.querySelector('.nplb-color-label');
  if (label) label.textContent = t('annotate.borderColor');
}

export async function openNoteImageLightbox({
  rootDir,
  notePath,
  file,
  fullPath,
  rects = [],
  onChange = null
}: NoteImageLightboxOptions): Promise<void> {
  if (!fullPath) return;
  ensureDom();
  refreshToolbarLabels();

  selectedId = null;
  interaction = null;
  hideColorPopover();

  activeSession = {
    rootDir,
    notePath,
    file,
    fullPath,
    rects: Array.isArray(rects) ? rects.map((r) => ({ ...r })) : [],
    onChange
  };

  if (overlay) overlay.hidden = false;
  if (imgEl) {
    imgEl.onload = () => {
      fitToViewport();
      renderOverlay();
    };
    imgEl.src = mediaUrl(fullPath);
    if (imgEl.complete && imgEl.naturalWidth > 0) {
      fitToViewport();
    }
  }
  renderOverlay();
  overlay?.focus({ preventScroll: true });

  try {
    const res = await bridgeClient.notepadLoadImageAnnotations(rootDir, notePath, file || fullPath);
    if (res.ok && Array.isArray(res.rects) && activeSession && activeSession.fullPath === fullPath) {
      activeSession.rects = res.rects.map((r) => ({ ...r }));
      renderOverlay();
      if (typeof onChange === 'function') onChange(activeSession.rects.map((r) => ({ ...r })));
    }
  } catch {
    // Use cached rects.
  }
}

export function closeNoteImageLightbox(): void {
  if (!overlay) return;
  hideColorPopover();
  interaction = null;
  selectedId = null;
  activeSession = null;
  overlay.hidden = true;
}
