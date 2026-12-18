import { t } from './i18n.js';
import { bridge, mediaUrl } from './state.js';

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

export function renderRectsToSvg(svgEl, rects, { selectedId = null, strokeScale = 1 } = {}) {
  if (!svgEl) return;
  svgEl.innerHTML = '';
  if (!Array.isArray(rects) || rects.length === 0) return;

  for (const r of rects) {
    if (!r || r.w <= 0 || r.h <= 0) continue;
    const isSel = selectedId && r.id === selectedId;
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

let overlay = null;
let stageEl = null;
let contentEl = null;
let imgEl = null;
let svgEl = null;
let handlesLayer = null;
let toolbarEl = null;
let selectToolBtn = null;
let rectToolBtn = null;
let colorBtn = null;
let colorDot = null;
let colorPopover = null;
let deleteBtn = null;

let activeSession = null;
let currentTool = 'rect';
let currentColor = PALETTE_COLORS[0];
let scale = 1;
let panX = 0;
let panY = 0;
let baseW = 0;
let baseH = 0;
let selectedId = null;
let interaction = null;

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function genId() {
  return 'r_' + Math.random().toString(36).slice(2, 10);
}

function isOpen() {
  return !!(overlay && !overlay.hidden && activeSession);
}

function updateTransform() {
  if (!contentEl) return;
  contentEl.style.transform = `translate(${panX}px, ${panY}px) scale(${scale})`;
}

function fitToViewport() {
  if (!imgEl || !stageEl || !imgEl.naturalWidth || !imgEl.naturalHeight) return;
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

function renderOverlay() {
  if (!activeSession || !svgEl) return;
  renderRectsToSvg(svgEl, activeSession.rects, { selectedId, strokeScale: 1 });
  renderHandles();
  updateToolbarState();
}

function renderHandles() {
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

function updateToolbarState() {
  if (!toolbarEl) return;
  selectToolBtn.classList.toggle('active', currentTool === 'select');
  rectToolBtn.classList.toggle('active', currentTool === 'rect');
  stageEl.dataset.tool = currentTool;

  const sel = selectedId && activeSession ? activeSession.rects.find((r) => r.id === selectedId) : null;
  const shownColor = sel ? sel.color : currentColor;
  if (colorDot) colorDot.style.borderColor = shownColor;
  if (deleteBtn) deleteBtn.disabled = !sel;

  if (colorPopover) {
    for (const sw of colorPopover.querySelectorAll('.nplb-swatch')) {
      sw.classList.toggle('active', sw.dataset.color.toLowerCase() === shownColor.toLowerCase());
    }
  }
}

async function persistRects() {
  if (!activeSession) return;
  const session = activeSession;
  const snapshot = session.rects.map((r) => ({ ...r }));
  if (typeof session.onChange === 'function') {
    session.onChange(snapshot);
  }
  try {
    await bridge.notepadSaveImageAnnotations(
      session.rootDir,
      session.notePath,
      session.file || session.fullPath,
      JSON.stringify({ version: 1, rects: snapshot })
    );
  } catch {
    // Keep in-memory state if save fails transiently.
  }
}

function clientToNormalized(clientX, clientY) {
  const rect = contentEl.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
  return {
    x: clamp((clientX - rect.left) / rect.width, 0, 1),
    y: clamp((clientY - rect.top) / rect.height, 0, 1)
  };
}

function hitTestRect(nx, ny) {
  if (!activeSession || activeSession.rects.length === 0) return null;
  const rect = contentEl.getBoundingClientRect();
  const tolX = 8 / Math.max(1, rect.width);
  const tolY = 8 / Math.max(1, rect.height);

  // Prefer border hit from topmost rect downward, then interior hit.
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

function deleteSelectedRect() {
  if (!activeSession || !selectedId) return;
  const idx = activeSession.rects.findIndex((r) => r.id === selectedId);
  if (idx < 0) return;
  activeSession.rects.splice(idx, 1);
  selectedId = null;
  renderOverlay();
  persistRects();
}

function hideColorPopover() {
  if (colorPopover) colorPopover.hidden = true;
}

function ensureDom() {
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
  const colorChevron = document.createElement('svg');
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

  // Suppress right-click menu completely in note image lightbox.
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
    colorPopover.hidden = !colorPopover.hidden;
  });

  colorPopover.addEventListener('click', (e) => {
    const sw = e.target.closest('.nplb-swatch');
    if (!sw) return;
    e.stopPropagation();
    const hex = sw.dataset.color;
    currentColor = hex;
    if (activeSession && selectedId) {
      const target = activeSession.rects.find((r) => r.id === selectedId);
      if (target) {
        target.color = hex;
        renderOverlay();
        persistRects();
      }
    }
    hideColorPopover();
    updateToolbarState();
  });

  deleteBtn.addEventListener('click', () => {
    hideColorPopover();
    deleteSelectedRect();
  });

  // Backdrop click closes lightbox if clicking outside image & toolbar.
  stageEl.addEventListener('pointerdown', (e) => {
    if (!isOpen()) return;
    hideColorPopover();

    // Middle button or Alt+drag pans anywhere.
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      e.preventDefault();
      interaction = {
        mode: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origPanX: panX,
        origPanY: panY
      };
      stageEl.setPointerCapture(e.pointerId);
      return;
    }

    if (e.button !== 0) return;

    const handleEl = e.target.closest('.nplb-handle');
    if (handleEl && selectedId && activeSession) {
      const target = activeSession.rects.find((r) => r.id === selectedId);
      if (target) {
        e.preventDefault();
        interaction = {
          mode: 'resize',
          handle: handleEl.dataset.handle,
          rect: target,
          orig: { x: target.x, y: target.y, w: target.w, h: target.h }
        };
        stageEl.setPointerCapture(e.pointerId);
        return;
      }
    }

    const insideContent = contentEl.contains(e.target);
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
        selectedId = hit.rect.id;
        renderOverlay();
        interaction = {
          mode: 'move',
          rect: hit.rect,
          startPt: pt,
          origX: hit.rect.x,
          origY: hit.rect.y,
          moved: false
        };
        stageEl.setPointerCapture(e.pointerId);
        return;
      }
      // Dragging empty image area in select mode pans the image.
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
      stageEl.setPointerCapture(e.pointerId);
      return;
    }

    // Rectangle drawing mode:
    // If user clicks directly on an existing box's border, select & allow dragging it!
    if (hit && hit.onBorder) {
      e.preventDefault();
      selectedId = hit.rect.id;
      renderOverlay();
      interaction = {
        mode: 'move',
        rect: hit.rect,
        startPt: pt,
        origX: hit.rect.x,
        origY: hit.rect.y,
        moved: false
      };
      stageEl.setPointerCapture(e.pointerId);
      return;
    }

    e.preventDefault();
    const newRect = {
      id: genId(),
      x: pt.x,
      y: pt.y,
      w: 0,
      h: 0,
      color: currentColor,
      strokeWidth: 3
    };
    activeSession.rects.push(newRect);
    selectedId = newRect.id;
    interaction = {
      mode: 'draw',
      rect: newRect,
      anchor: pt,
      hitFallback: hit ? hit.rect : null
    };
    stageEl.setPointerCapture(e.pointerId);
    renderOverlay();
  });

  stageEl.addEventListener('pointermove', (e) => {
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

  function finishInteraction(e) {
    if (!interaction || !activeSession) return;
    const done = interaction;
    interaction = null;
    try {
      if (e && stageEl.hasPointerCapture(e.pointerId)) {
        stageEl.releasePointerCapture(e.pointerId);
      }
    } catch { /* ignore */ }

    if (done.mode === 'draw') {
      const minPx = 6;
      const rectPxW = done.rect.w * baseW * scale;
      const rectPxH = done.rect.h * baseH * scale;
      if (rectPxW < minPx && rectPxH < minPx) {
        // Tiny click without dragging -> discard the empty rect; if clicked inside an existing rect, select it!
        const idx = activeSession.rects.indexOf(done.rect);
        if (idx >= 0) activeSession.rects.splice(idx, 1);
        selectedId = done.hitFallback ? done.hitFallback.id : null;
        renderOverlay();
      } else {
        renderOverlay();
        persistRects();
      }
    } else if (done.mode === 'move' && done.moved) {
      persistRects();
    } else if (done.mode === 'resize') {
      persistRects();
    }
  }

  stageEl.addEventListener('pointerup', finishInteraction);
  stageEl.addEventListener('pointercancel', finishInteraction);

  stageEl.addEventListener('wheel', (e) => {
    if (!isOpen()) return;
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.16 : 1 / 1.16;
    const nextScale = clamp(scale * factor, 0.4, 8);
    if (nextScale === scale) return;

    const stageRect = stageEl.getBoundingClientRect();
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
      if (colorPopover && !colorPopover.hidden) {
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

function refreshToolbarLabels() {
  if (!toolbarEl) return;
  selectToolBtn.title = t('annotate.selectTool');
  selectToolBtn.setAttribute('aria-label', t('annotate.selectTool'));
  rectToolBtn.title = t('annotate.rectTool');
  rectToolBtn.setAttribute('aria-label', t('annotate.rectTool'));
  deleteBtn.title = t('annotate.deleteBox');
  deleteBtn.setAttribute('aria-label', t('annotate.deleteBox'));
  const label = colorBtn.querySelector('.nplb-color-label');
  if (label) label.textContent = t('annotate.borderColor');
}

export async function openNoteImageLightbox({ rootDir, notePath, file, fullPath, rects = [], onChange = null }) {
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

  overlay.hidden = false;
  imgEl.onload = () => {
    fitToViewport();
    renderOverlay();
  };
  imgEl.src = mediaUrl(fullPath);
  if (imgEl.complete && imgEl.naturalWidth > 0) {
    fitToViewport();
  }
  renderOverlay();
  overlay.focus({ preventScroll: true });

  // Refresh latest annotations from disk in case another window edited them.
  try {
    const raw = await bridge.notepadLoadImageAnnotations(rootDir, notePath, file || fullPath);
    const res = JSON.parse(raw || '{}');
    if (res.ok && Array.isArray(res.rects) && activeSession && activeSession.fullPath === fullPath) {
      activeSession.rects = res.rects.map((r) => ({ ...r }));
      renderOverlay();
      if (typeof onChange === 'function') onChange(activeSession.rects.map((r) => ({ ...r })));
    }
  } catch {
    // Use cached rects.
  }
}

export function closeNoteImageLightbox() {
  if (!overlay) return;
  hideColorPopover();
  interaction = null;
  selectedId = null;
  activeSession = null;
  overlay.hidden = true;
}
