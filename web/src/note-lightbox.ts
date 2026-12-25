import { t } from './i18n.js';
import { iconSvg } from './icons.js';
import { bridgeClient } from './bridge.js';
import { mediaUrl } from './state.js';
import type { AnnotationRect, ImageCrop } from './types/notepad.js';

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

export interface NoteImageChangePayload {
  rects: AnnotationRect[];
  crop: ImageCrop | null;
  imageUpdated?: boolean;
}

export interface NoteImageLightboxOptions {
  rootDir: string;
  notePath: string;
  file?: string;
  fullPath: string;
  rects?: AnnotationRect[];
  crop?: ImageCrop | null;
  onChange?: ((payload: NoteImageChangePayload) => void) | null;
}

interface ActiveSession {
  rootDir: string;
  notePath: string;
  file?: string;
  fullPath: string;
  rects: AnnotationRect[];
  crop: ImageCrop | null;
  onChange: ((payload: NoteImageChangePayload) => void) | null;
}

type ToolMode = 'select' | 'rect' | 'crop';

type InteractionState =
  | { mode: 'pan'; startX: number; startY: number; origPanX: number; origPanY: number }
  | { mode: 'resize'; handle: string; rect: AnnotationRect; orig: { x: number; y: number; w: number; h: number } }
  | { mode: 'move'; rect: AnnotationRect; startPt: { x: number; y: number }; origX: number; origY: number; moved: boolean }
  | { mode: 'draw'; rect: AnnotationRect; anchor: { x: number; y: number }; hitFallback: AnnotationRect | null }
  | { mode: 'crop-resize'; handle: string; orig: ImageCrop }
  | { mode: 'crop-move'; startPt: { x: number; y: number }; orig: ImageCrop; moved: boolean }
  | { mode: 'crop-draw'; anchor: { x: number; y: number }; prevCrop: ImageCrop | null };

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export function normalizeCrop(crop: ImageCrop | null | undefined): ImageCrop | null {
  if (!crop) return null;
  const x = clamp(Number(crop.x) || 0, 0, 1);
  const y = clamp(Number(crop.y) || 0, 0, 1);
  const w = clamp(Number(crop.w) || 0, 0, 1 - x);
  const h = clamp(Number(crop.h) || 0, 0, 1 - y);
  if (w < 0.01 || h < 0.01) return null;
  if (x <= 0.0005 && y <= 0.0005 && w >= 0.9995 && h >= 0.9995) return null;
  return { x, y, w, h };
}

export function applyCropToImageFrame(
  frameEl: HTMLElement | null,
  imgEl: HTMLImageElement | null,
  svgEl: SVGSVGElement | null,
  crop: ImageCrop | null | undefined
): void {
  if (!frameEl || !imgEl) return;
  const c = normalizeCrop(crop);
  if (!c) {
    frameEl.classList.remove('is-cropped');
    frameEl.style.width = '';
    frameEl.style.aspectRatio = '';
    imgEl.style.position = '';
    imgEl.style.left = '';
    imgEl.style.top = '';
    imgEl.style.width = '';
    imgEl.style.height = '';
    imgEl.style.maxWidth = '';
    imgEl.style.maxHeight = '';
    if (svgEl) svgEl.setAttribute('viewBox', '0 0 1000 1000');
    return;
  }

  const nw = imgEl.naturalWidth;
  const nh = imgEl.naturalHeight;
  if (nw <= 0 || nh <= 0) {
    if (svgEl) {
      svgEl.setAttribute('viewBox', `${c.x * 1000} ${c.y * 1000} ${c.w * 1000} ${c.h * 1000}`);
    }
    return;
  }

  const cw = Math.max(1, nw * c.w);
  const ch = Math.max(1, nh * c.h);
  frameEl.classList.add('is-cropped');
  frameEl.style.width = `min(${Math.round(cw)}px, 100%)`;
  frameEl.style.aspectRatio = `${cw} / ${ch}`;

  imgEl.style.position = 'absolute';
  imgEl.style.maxWidth = 'none';
  imgEl.style.maxHeight = 'none';
  imgEl.style.width = `${(1 / c.w) * 100}%`;
  imgEl.style.height = `${(1 / c.h) * 100}%`;
  imgEl.style.left = `${(-c.x / c.w) * 100}%`;
  imgEl.style.top = `${(-c.y / c.h) * 100}%`;

  if (svgEl) {
    svgEl.setAttribute('viewBox', `${c.x * 1000} ${c.y * 1000} ${c.w * 1000} ${c.h * 1000}`);
  }
}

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
let cropSvgEl: SVGSVGElement | null = null;
let handlesLayer: HTMLDivElement | null = null;
let toolbarEl: HTMLDivElement | null = null;
let selectToolBtn: HTMLButtonElement | null = null;
let rectToolBtn: HTMLButtonElement | null = null;
let cropToolBtn: HTMLButtonElement | null = null;
let colorBtn: HTMLButtonElement | null = null;
let colorDot: HTMLSpanElement | null = null;
let colorPopover: HTMLDivElement | null = null;
let deleteBtn: HTMLButtonElement | null = null;
let applyBtn: HTMLButtonElement | null = null;

let activeSession: ActiveSession | null = null;
let currentTool: ToolMode = 'rect';
let currentColor = PALETTE_COLORS[0];
let scale = 1;
let panX = 0;
let panY = 0;
let baseW = 0;
let baseH = 0;
let selectedId: string | null = null;
let interaction: InteractionState | null = null;
let applyingEdits = false;

function genId(): string {
  return 'r_' + Math.random().toString(36).slice(2, 10);
}

function isOpen(): boolean {
  return !!(overlay && !overlay.hidden && activeSession);
}

/**
 * Returns the active viewport crop applied to the lightbox image.
 * In `crop` mode we always show the full uncropped image so the user can adjust the crop box.
 */
function activeViewCrop(): ImageCrop | null {
  if (!activeSession || currentTool === 'crop') return null;
  return activeSession.crop;
}

function updateTransform(): void {
  if (!contentEl) return;
  contentEl.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
}

function applyLightboxViewportCrop(): void {
  if (!contentEl || !imgEl || !svgEl) return;
  const vc = activeViewCrop();
  if (!vc) {
    contentEl.classList.remove('is-cropped');
    imgEl.style.position = '';
    imgEl.style.left = '';
    imgEl.style.top = '';
    imgEl.style.width = '';
    imgEl.style.height = '';
    svgEl.setAttribute('viewBox', '0 0 1000 1000');
  } else {
    contentEl.classList.add('is-cropped');
    imgEl.style.position = 'absolute';
    imgEl.style.width = `${(1 / vc.w) * 100}%`;
    imgEl.style.height = `${(1 / vc.h) * 100}%`;
    imgEl.style.left = `${(-vc.x / vc.w) * 100}%`;
    imgEl.style.top = `${(-vc.y / vc.h) * 100}%`;
    svgEl.setAttribute('viewBox', `${vc.x * 1000} ${vc.y * 1000} ${vc.w * 1000} ${vc.h * 1000}`);
  }
}

function fitToViewport(): void {
  if (!imgEl || !stageEl || !contentEl || !imgEl.naturalWidth || !imgEl.naturalHeight) return;
  const vc = activeViewCrop();
  const srcW = vc ? imgEl.naturalWidth * vc.w : imgEl.naturalWidth;
  const srcH = vc ? imgEl.naturalHeight * vc.h : imgEl.naturalHeight;
  const sw = Math.max(200, stageEl.clientWidth - 64);
  const sh = Math.max(200, stageEl.clientHeight - 120);
  const ratio = Math.min(sw / srcW, sh / srcH, 1);
  baseW = Math.max(1, Math.round(srcW * ratio));
  baseH = Math.max(1, Math.round(srcH * ratio));
  contentEl.style.width = `${baseW}px`;
  contentEl.style.height = `${baseH}px`;
  applyLightboxViewportCrop();
  scale = 1;
  panX = 0;
  panY = 0;
  updateTransform();
}

function renderCropOverlay(): void {
  if (!cropSvgEl) return;
  cropSvgEl.innerHTML = '';
  if (!activeSession || currentTool !== 'crop') {
    cropSvgEl.style.display = 'none';
    return;
  }
  cropSvgEl.style.display = '';

  const c = activeSession.crop || { x: 0, y: 0, w: 1, h: 1 };
  const x = c.x * 1000;
  const y = c.y * 1000;
  const w = c.w * 1000;
  const h = c.h * 1000;

  // Dimmed mask outside crop region
  const maskPath = document.createElementNS(SVG_NS, 'path');
  maskPath.setAttribute(
    'd',
    `M0 0 H1000 V1000 H0 Z M${x} ${y} H${x + w} V${y + h} H${x} Z`
  );
  maskPath.setAttribute('fill', 'rgba(0, 0, 0, 0.56)');
  maskPath.setAttribute('fill-rule', 'evenodd');
  cropSvgEl.appendChild(maskPath);

  // Rule-of-thirds grid lines
  for (let i = 1; i <= 2; i++) {
    const gx = x + (w * i) / 3;
    const gy = y + (h * i) / 3;
    const vLine = document.createElementNS(SVG_NS, 'line');
    vLine.setAttribute('x1', String(gx));
    vLine.setAttribute('y1', String(y));
    vLine.setAttribute('x2', String(gx));
    vLine.setAttribute('y2', String(y + h));
    vLine.setAttribute('stroke', 'rgba(255, 255, 255, 0.32)');
    vLine.setAttribute('stroke-width', '1');
    vLine.setAttribute('vector-effect', 'non-scaling-stroke');
    cropSvgEl.appendChild(vLine);

    const hLine = document.createElementNS(SVG_NS, 'line');
    hLine.setAttribute('x1', String(x));
    hLine.setAttribute('y1', String(gy));
    hLine.setAttribute('x2', String(x + w));
    hLine.setAttribute('y2', String(gy));
    hLine.setAttribute('stroke', 'rgba(255, 255, 255, 0.32)');
    hLine.setAttribute('stroke-width', '1');
    hLine.setAttribute('vector-effect', 'non-scaling-stroke');
    cropSvgEl.appendChild(hLine);
  }

  // Crisp crop border
  const border = document.createElementNS(SVG_NS, 'rect');
  border.setAttribute('x', String(x));
  border.setAttribute('y', String(y));
  border.setAttribute('width', String(w));
  border.setAttribute('height', String(h));
  border.setAttribute('fill', 'none');
  border.setAttribute('stroke', '#FFFFFF');
  border.setAttribute('stroke-width', '2');
  border.setAttribute('vector-effect', 'non-scaling-stroke');
  cropSvgEl.appendChild(border);
}

function renderHandles(): void {
  if (!handlesLayer || !activeSession) return;
  handlesLayer.innerHTML = '';

  if (currentTool === 'crop') {
    const c = activeSession.crop || { x: 0, y: 0, w: 1, h: 1 };
    const handles = [
      { key: 'nw', x: c.x, y: c.y },
      { key: 'n', x: c.x + c.w / 2, y: c.y },
      { key: 'ne', x: c.x + c.w, y: c.y },
      { key: 'e', x: c.x + c.w, y: c.y + c.h / 2 },
      { key: 'se', x: c.x + c.w, y: c.y + c.h },
      { key: 's', x: c.x + c.w / 2, y: c.y + c.h },
      { key: 'sw', x: c.x, y: c.y + c.h },
      { key: 'w', x: c.x, y: c.y + c.h / 2 }
    ];
    for (const item of handles) {
      const h = document.createElement('div');
      h.className = `nplb-handle nplb-crop-handle nplb-handle-${item.key}`;
      h.dataset.cropHandle = item.key;
      h.style.left = `${item.x * 100}%`;
      h.style.top = `${item.y * 100}%`;
      handlesLayer.appendChild(h);
    }
    return;
  }

  const sel = selectedId ? activeSession.rects.find((r) => r.id === selectedId) : null;
  if (!sel) return;

  const vc = activeViewCrop();
  const toViewX = (nx: number): number => (vc ? ((nx - vc.x) / vc.w) * 100 : nx * 100);
  const toViewY = (ny: number): number => (vc ? ((ny - vc.y) / vc.h) * 100 : ny * 100);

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
    h.style.left = `${toViewX(c.x)}%`;
    h.style.top = `${toViewY(c.y)}%`;
    handlesLayer.appendChild(h);
  }
}

function renderOverlay(): void {
  if (!activeSession || !svgEl) return;
  applyLightboxViewportCrop();
  renderRectsToSvg(svgEl, activeSession.rects, {
    selectedId: currentTool === 'crop' ? null : selectedId,
    strokeScale: 1
  });
  renderCropOverlay();
  renderHandles();
  updateToolbarState();
}

function updateToolbarState(): void {
  if (!toolbarEl || !selectToolBtn || !rectToolBtn || !cropToolBtn || !stageEl) return;
  selectToolBtn.classList.toggle('active', currentTool === 'select');
  rectToolBtn.classList.toggle('active', currentTool === 'rect');
  cropToolBtn.classList.toggle('active', currentTool === 'crop');
  stageEl.dataset.tool = currentTool;

  const sel = selectedId && activeSession ? activeSession.rects.find((r) => r.id === selectedId) : null;
  const shownColor = sel ? sel.color : currentColor;
  if (colorDot) colorDot.style.borderColor = shownColor;

  if (deleteBtn) {
    if (currentTool === 'crop') {
      deleteBtn.disabled = !(activeSession && activeSession.crop);
      deleteBtn.title = t('annotate.resetCrop');
      deleteBtn.setAttribute('aria-label', t('annotate.resetCrop'));
    } else {
      deleteBtn.disabled = !sel;
      deleteBtn.title = t('annotate.deleteBox');
      deleteBtn.setAttribute('aria-label', t('annotate.deleteBox'));
    }
  }

  if (applyBtn) {
    const hasEdits = !!(activeSession && (activeSession.rects.length > 0 || activeSession.crop));
    applyBtn.disabled = !hasEdits || applyingEdits;
  }

  if (colorPopover) {
    for (const sw of colorPopover.querySelectorAll<HTMLElement>('.nplb-swatch')) {
      sw.classList.toggle('active', (sw.dataset.color || '').toLowerCase() === shownColor.toLowerCase());
    }
  }
}

async function persistAnnotations(): Promise<void> {
  if (!activeSession) return;
  const session = activeSession;
  const snapshotRects = session.rects.map((r) => ({ ...r }));
  const snapshotCrop = normalizeCrop(session.crop);
  session.crop = snapshotCrop;
  if (typeof session.onChange === 'function') {
    session.onChange({ rects: snapshotRects, crop: snapshotCrop });
  }
  try {
    await bridgeClient.notepadSaveImageAnnotations(
      session.rootDir,
      session.notePath,
      session.file || session.fullPath,
      { version: 1, rects: snapshotRects, crop: snapshotCrop }
    );
  } catch {
    // Keep in-memory state if save fails transiently.
  }
}

async function applyEditsToImage(): Promise<void> {
  if (!activeSession || !imgEl || applyingEdits) return;
  if (activeSession.rects.length === 0 && !activeSession.crop) return;
  const nw = imgEl.naturalWidth;
  const nh = imgEl.naturalHeight;
  if (nw <= 0 || nh <= 0) return;

  applyingEdits = true;
  updateToolbarState();

  try {
    const crop = normalizeCrop(activeSession.crop) || { x: 0, y: 0, w: 1, h: 1 };
    const sx = Math.round(crop.x * nw);
    const sy = Math.round(crop.y * nh);
    const sw = Math.max(1, Math.round(crop.w * nw));
    const sh = Math.max(1, Math.round(crop.h * nh));

    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.drawImage(imgEl, sx, sy, sw, sh, 0, 0, sw, sh);

    // Match visual non-scaling-stroke thickness scaled to native image resolution.
    const viewScale = baseW > 0 ? (sw / baseW) : 1;
    for (const r of activeSession.rects) {
      if (!r || r.w <= 0 || r.h <= 0) continue;
      const rx = r.x * nw - sx;
      const ry = r.y * nh - sy;
      const rw = r.w * nw;
      const rh = r.h * nh;
      ctx.save();
      ctx.strokeStyle = r.color || '#E23D3D';
      ctx.lineWidth = Math.max(1.5, (Number(r.strokeWidth) || 3) * viewScale);
      ctx.strokeRect(rx, ry, rw, rh);
      ctx.restore();
    }

    const lowerPath = (activeSession.file || activeSession.fullPath || '').toLowerCase();
    const isJpeg = lowerPath.endsWith('.jpg') || lowerPath.endsWith('.jpeg');
    const mime = isJpeg ? 'image/jpeg' : 'image/png';
    const dataUrl = isJpeg ? canvas.toDataURL(mime, 0.94) : canvas.toDataURL(mime);

    const session = activeSession;
    const res = await bridgeClient.notepadApplyImageEdits(
      session.rootDir,
      session.notePath,
      session.file || session.fullPath,
      dataUrl
    );
    if (!res.ok || activeSession !== session) return;

    session.rects = [];
    session.crop = null;
    selectedId = null;
    if (currentTool === 'crop') currentTool = 'rect';

    const cacheBustUrl = `${mediaUrl(session.fullPath)}?v=${Date.now()}`;
    if (imgEl) {
      imgEl.onload = () => {
        fitToViewport();
        renderOverlay();
      };
      imgEl.src = cacheBustUrl;
    }

    if (typeof session.onChange === 'function') {
      session.onChange({ rects: [], crop: null, imageUpdated: true });
    }
    renderOverlay();
  } finally {
    applyingEdits = false;
    updateToolbarState();
  }
}

function clientToNormalized(clientX: number, clientY: number): { x: number; y: number } {
  if (!contentEl) return { x: 0, y: 0 };
  const rect = contentEl.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  const localX = clamp((clientX - rect.left) / rect.width, 0, 1);
  const localY = clamp((clientY - rect.top) / rect.height, 0, 1);
  const vc = activeViewCrop();
  if (!vc) return { x: localX, y: localY };
  return {
    x: clamp(vc.x + localX * vc.w, 0, 1),
    y: clamp(vc.y + localY * vc.h, 0, 1)
  };
}

function hitTestRect(nx: number, ny: number): { rect: AnnotationRect; onBorder: boolean } | null {
  if (!activeSession || activeSession.rects.length === 0 || !contentEl) return null;
  const rect = contentEl.getBoundingClientRect();
  const vc = activeViewCrop();
  const spanX = vc ? vc.w : 1;
  const spanY = vc ? vc.h : 1;
  const tolX = (8 / Math.max(1, rect.width)) * spanX;
  const tolY = (8 / Math.max(1, rect.height)) * spanY;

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
  if (!activeSession) return;
  if (currentTool === 'crop') {
    if (!activeSession.crop) return;
    activeSession.crop = null;
    renderOverlay();
    void persistAnnotations();
    return;
  }
  if (!selectedId) return;
  const idx = activeSession.rects.findIndex((r) => r.id === selectedId);
  if (idx < 0) return;
  activeSession.rects.splice(idx, 1);
  selectedId = null;
  renderOverlay();
  void persistAnnotations();
}

function setTool(nextTool: ToolMode): void {
  if (currentTool === nextTool) {
    hideColorPopover();
    return;
  }
  const wasCrop = currentTool === 'crop';
  const isCrop = nextTool === 'crop';
  currentTool = nextTool;
  if (isCrop) selectedId = null;
  hideColorPopover();
  if (wasCrop !== isCrop) {
    fitToViewport();
  }
  renderOverlay();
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
  imgEl.crossOrigin = 'anonymous';

  svgEl = document.createElementNS(SVG_NS, 'svg');
  svgEl.setAttribute('class', 'nplb-svg');
  svgEl.setAttribute('viewBox', '0 0 1000 1000');
  svgEl.setAttribute('preserveAspectRatio', 'none');

  cropSvgEl = document.createElementNS(SVG_NS, 'svg');
  cropSvgEl.setAttribute('class', 'nplb-crop-svg');
  cropSvgEl.setAttribute('viewBox', '0 0 1000 1000');
  cropSvgEl.setAttribute('preserveAspectRatio', 'none');
  cropSvgEl.style.display = 'none';

  handlesLayer = document.createElement('div');
  handlesLayer.className = 'nplb-handles';

  contentEl.append(imgEl, svgEl, cropSvgEl, handlesLayer);
  stageEl.appendChild(contentEl);

  toolbarEl = document.createElement('div');
  toolbarEl.className = 'nplb-toolbar';
  toolbarEl.setAttribute('role', 'toolbar');

  selectToolBtn = document.createElement('button');
  selectToolBtn.type = 'button';
  selectToolBtn.className = 'nplb-tool-btn';
  selectToolBtn.innerHTML = iconSvg('tool-select', 18);

  rectToolBtn = document.createElement('button');
  rectToolBtn.type = 'button';
  rectToolBtn.className = 'nplb-tool-btn active';
  rectToolBtn.innerHTML = iconSvg('tool-rect', 18);

  cropToolBtn = document.createElement('button');
  cropToolBtn.type = 'button';
  cropToolBtn.className = 'nplb-tool-btn';
  cropToolBtn.innerHTML = iconSvg('tool-crop', 18);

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
  colorBtn.insertAdjacentHTML('beforeend', iconSvg('chevron-down-sm', { size: 11, className: 'nplb-caret' }));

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
  deleteBtn.innerHTML = iconSvg('trash', 17);

  const divider3 = document.createElement('span');
  divider3.className = 'nplb-divider';

  applyBtn = document.createElement('button');
  applyBtn.type = 'button';
  applyBtn.className = 'nplb-apply-btn';
  applyBtn.disabled = true;
  applyBtn.innerHTML = iconSvg('check', 16) + '<span class="nplb-apply-label"></span>';

  toolbarEl.append(selectToolBtn, rectToolBtn, cropToolBtn, divider1, colorWrap, divider2, deleteBtn, divider3, applyBtn);
  overlay.append(stageEl, toolbarEl);
  document.body.appendChild(overlay);

  const stage = stageEl;
  const content = contentEl;
  const popover = colorPopover;

  overlay.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });

  selectToolBtn.addEventListener('click', () => setTool('select'));
  rectToolBtn.addEventListener('click', () => setTool('rect'));
  cropToolBtn.addEventListener('click', () => setTool('crop'));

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
        void persistAnnotations();
      }
    }
    hideColorPopover();
    updateToolbarState();
  });

  deleteBtn.addEventListener('click', () => {
    hideColorPopover();
    deleteSelectedRect();
  });

  applyBtn.addEventListener('click', () => {
    hideColorPopover();
    void applyEditsToImage();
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

    if (currentTool === 'crop') {
      const cropHandleEl = targetEl?.closest<HTMLElement>('[data-crop-handle]');
      if (cropHandleEl) {
        e.preventDefault();
        const cur = activeSession.crop ? { ...activeSession.crop } : { x: 0, y: 0, w: 1, h: 1 };
        interaction = {
          mode: 'crop-resize',
          handle: cropHandleEl.dataset.cropHandle || '',
          orig: cur
        };
        stage.setPointerCapture(e.pointerId);
        return;
      }

      const insideContent = e.target instanceof Node && content.contains(e.target);
      if (!insideContent) {
        setTool('rect');
        return;
      }

      const pt = clientToNormalized(e.clientX, e.clientY);
      const cur = activeSession.crop;
      if (cur && pt.x >= cur.x && pt.x <= cur.x + cur.w && pt.y >= cur.y && pt.y <= cur.y + cur.h) {
        e.preventDefault();
        interaction = {
          mode: 'crop-move',
          startPt: pt,
          orig: { ...cur },
          moved: false
        };
        stage.setPointerCapture(e.pointerId);
        return;
      }

      e.preventDefault();
      const prevCrop = cur ? { ...cur } : null;
      activeSession.crop = { x: pt.x, y: pt.y, w: 0, h: 0 };
      interaction = { mode: 'crop-draw', anchor: pt, prevCrop };
      stage.setPointerCapture(e.pointerId);
      renderOverlay();
      return;
    }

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

    if (interaction.mode === 'crop-draw') {
      const x1 = Math.min(interaction.anchor.x, pt.x);
      const y1 = Math.min(interaction.anchor.y, pt.y);
      const x2 = Math.max(interaction.anchor.x, pt.x);
      const y2 = Math.max(interaction.anchor.y, pt.y);
      activeSession.crop = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
      renderOverlay();
      return;
    }

    if (interaction.mode === 'crop-move') {
      const dx = pt.x - interaction.startPt.x;
      const dy = pt.y - interaction.startPt.y;
      if (Math.abs(dx) > 0.001 || Math.abs(dy) > 0.001) interaction.moved = true;
      activeSession.crop = {
        x: clamp(interaction.orig.x + dx, 0, 1 - interaction.orig.w),
        y: clamp(interaction.orig.y + dy, 0, 1 - interaction.orig.h),
        w: interaction.orig.w,
        h: interaction.orig.h
      };
      renderOverlay();
      return;
    }

    if (interaction.mode === 'crop-resize') {
      const { orig, handle } = interaction;
      const minSpan = 0.02;
      let left = orig.x;
      let top = orig.y;
      let right = orig.x + orig.w;
      let bottom = orig.y + orig.h;
      if (handle.includes('w')) left = clamp(pt.x, 0, right - minSpan);
      if (handle.includes('e')) right = clamp(pt.x, left + minSpan, 1);
      if (handle.includes('n')) top = clamp(pt.y, 0, bottom - minSpan);
      if (handle.includes('s')) bottom = clamp(pt.y, top + minSpan, 1);
      activeSession.crop = { x: left, y: top, w: right - left, h: bottom - top };
      renderOverlay();
      return;
    }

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

    if (done.mode === 'crop-draw') {
      const c = activeSession.crop;
      const cropPxW = c ? c.w * baseW * scale : 0;
      const cropPxH = c ? c.h * baseH * scale : 0;
      if (!c || (cropPxW < 10 && cropPxH < 10)) {
        activeSession.crop = done.prevCrop;
        renderOverlay();
      } else {
        activeSession.crop = normalizeCrop(c);
        renderOverlay();
        void persistAnnotations();
      }
      return;
    }

    if (done.mode === 'crop-move' && done.moved) {
      activeSession.crop = normalizeCrop(activeSession.crop);
      renderOverlay();
      void persistAnnotations();
      return;
    }

    if (done.mode === 'crop-resize') {
      activeSession.crop = normalizeCrop(activeSession.crop);
      renderOverlay();
      void persistAnnotations();
      return;
    }

    if (done.mode === 'draw') {
      const minPx = 6;
      const vc = activeViewCrop();
      const rectPxW = (done.rect.w / (vc ? vc.w : 1)) * baseW * scale;
      const rectPxH = (done.rect.h / (vc ? vc.h : 1)) * baseH * scale;
      if (rectPxW < minPx && rectPxH < minPx) {
        const idx = activeSession.rects.indexOf(done.rect);
        if (idx >= 0) activeSession.rects.splice(idx, 1);
        selectedId = done.hitFallback?.id || null;
        renderOverlay();
      } else {
        renderOverlay();
        void persistAnnotations();
      }
    } else if (done.mode === 'move' && done.moved) {
      void persistAnnotations();
    } else if (done.mode === 'resize') {
      void persistAnnotations();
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
      } else if (currentTool === 'crop') {
        setTool('rect');
      } else if (selectedId) {
        selectedId = null;
        renderOverlay();
      } else {
        closeNoteImageLightbox();
      }
      return;
    }
    if (e.key === 'Enter' && currentTool === 'crop') {
      e.preventDefault();
      e.stopPropagation();
      setTool('rect');
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if ((currentTool === 'crop' && activeSession?.crop) || selectedId) {
        e.preventDefault();
        e.stopPropagation();
        deleteSelectedRect();
      }
    }
  }, true);
}

function refreshToolbarLabels(): void {
  if (!toolbarEl || !selectToolBtn || !rectToolBtn || !cropToolBtn || !deleteBtn || !colorBtn || !applyBtn) return;
  selectToolBtn.title = t('annotate.selectTool');
  selectToolBtn.setAttribute('aria-label', t('annotate.selectTool'));
  rectToolBtn.title = t('annotate.rectTool');
  rectToolBtn.setAttribute('aria-label', t('annotate.rectTool'));
  cropToolBtn.title = t('annotate.cropTool');
  cropToolBtn.setAttribute('aria-label', t('annotate.cropTool'));
  deleteBtn.title = t('annotate.deleteBox');
  deleteBtn.setAttribute('aria-label', t('annotate.deleteBox'));
  const label = colorBtn.querySelector('.nplb-color-label');
  if (label) label.textContent = t('annotate.borderColor');
  applyBtn.title = t('annotate.applyEditsTitle');
  applyBtn.setAttribute('aria-label', t('annotate.applyEdits'));
  const applyLabel = applyBtn.querySelector('.nplb-apply-label');
  if (applyLabel) applyLabel.textContent = t('annotate.applyEdits');
}

export async function openNoteImageLightbox({
  rootDir,
  notePath,
  file,
  fullPath,
  rects = [],
  crop = null,
  onChange = null
}: NoteImageLightboxOptions): Promise<void> {
  if (!fullPath) return;
  ensureDom();
  refreshToolbarLabels();

  selectedId = null;
  interaction = null;
  if (currentTool === 'crop') currentTool = 'rect';
  hideColorPopover();

  activeSession = {
    rootDir,
    notePath,
    file,
    fullPath,
    rects: Array.isArray(rects) ? rects.map((r) => ({ ...r })) : [],
    crop: normalizeCrop(crop),
    onChange
  };

  if (overlay) overlay.hidden = false;
  if (imgEl) {
    imgEl.onload = () => {
      fitToViewport();
      renderOverlay();
    };
    imgEl.src = `${mediaUrl(fullPath)}?v=${Date.now()}`;
    if (imgEl.complete && imgEl.naturalWidth > 0) {
      fitToViewport();
    }
  }
  renderOverlay();
  overlay?.focus({ preventScroll: true });

  try {
    const res = await bridgeClient.notepadLoadImageAnnotations(rootDir, notePath, file || fullPath);
    if (res.ok && activeSession && activeSession.fullPath === fullPath) {
      activeSession.rects = Array.isArray(res.rects) ? res.rects.map((r) => ({ ...r })) : [];
      activeSession.crop = normalizeCrop(res.crop);
      fitToViewport();
      renderOverlay();
      if (typeof onChange === 'function') {
        onChange({
          rects: activeSession.rects.map((r) => ({ ...r })),
          crop: activeSession.crop ? { ...activeSession.crop } : null
        });
      }
    }
  } catch {
    // Use cached rects & crop.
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
