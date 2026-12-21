import { t, currentLang } from './i18n.js';
import { bridge, hooks, mediaUrl, state, saveNow } from './state.js';

const modal = document.getElementById('settingsModal');
const langGroup = document.getElementById('settingsLangGroup');
const scaleGroup = document.getElementById('settingsScaleGroup');
const iconPreview = document.getElementById('settingsIconPreview');
const iconImg = document.getElementById('settingsIconImg');
const iconPlaceholder = document.getElementById('settingsIconPlaceholder');
const iconStatus = document.getElementById('settingsIconStatus');
const pickIconBtn = document.getElementById('settingsPickIconBtn');
const adjustIconBtn = document.getElementById('settingsAdjustIconBtn');
const resetIconBtn = document.getElementById('settingsResetIconBtn');
const errorEl = document.getElementById('settingsError');
const cancelBtn = document.getElementById('settingsCancelBtn');
const okBtn = document.getElementById('settingsOkBtn');

// Standalone crop modal elements
const cropModal = document.getElementById('iconCropModal');
const cropBackBtn = document.getElementById('iconCropBackBtn');
const cropStage = document.getElementById('iconCropStage');
const cropCanvas = document.getElementById('iconCropCanvas');
const cropBox = document.getElementById('iconCropBox');
const cropRotateBtn = document.getElementById('iconCropRotateBtn');
const cropSaveBtn = document.getElementById('iconCropSaveBtn');

let pendingLang = 'zh-CN';
let pendingScale = 1;
let currentIconInfo = { custom: false, path: '', stamp: 0, originalPath: '', x: 0, y: 0, size: 0, rotation: 0 };

// Cropper state
let cropSourcePath = '';
let cropImage = null;
let cropRotation = 0; // 0 | 90 | 180 | 270
let imgRect = { x: 0, y: 0, w: 0, h: 0 }; // Displayed image rect in stage CSS px
let rotW = 0; // Rotated natural width
let rotH = 0; // Rotated natural height
let box = { x: 0, y: 0, size: 0 }; // Square crop box in stage CSS px
let dragState = null;

export function isSettingsOpen() {
  return !!modal && !modal.hidden;
}

export function isCropModalOpen() {
  return !!cropModal && !cropModal.hidden;
}

function showError(msg) {
  if (!errorEl) return;
  errorEl.textContent = msg || '';
  errorEl.hidden = !msg;
}

function renderIconPreview() {
  if (!iconImg || !iconPlaceholder || !iconStatus) return;
  const hasCustom = !!currentIconInfo.custom && !!currentIconInfo.path;
  const hasOriginal = !!currentIconInfo.originalPath;

  if (hasCustom) {
    iconImg.hidden = false;
    iconImg.src = mediaUrl(currentIconInfo.path) + '?v=' + (currentIconInfo.stamp || Date.now());
    iconPlaceholder.hidden = true;
    iconStatus.textContent = t('settings.iconCustom');
    if (resetIconBtn) resetIconBtn.disabled = false;
  } else {
    iconImg.hidden = true;
    iconImg.removeAttribute('src');
    iconPlaceholder.hidden = false;
    iconStatus.textContent = t('settings.iconDefault');
    if (resetIconBtn) resetIconBtn.disabled = true;
  }

  if (adjustIconBtn) {
    adjustIconBtn.hidden = !hasOriginal;
  }
  if (iconPreview) {
    iconPreview.classList.toggle('can-adjust', hasOriginal);
  }
}

export function refreshSettingsI18n() {
  if (!isSettingsOpen()) return;
  renderIconPreview();
}

async function fetchIconInfo() {
  try {
    const raw = await bridge.getAppIconInfo();
    currentIconInfo = JSON.parse(raw || '{}');
  } catch {
    currentIconInfo = { custom: false, path: '', stamp: 0, originalPath: '', x: 0, y: 0, size: 0, rotation: 0 };
  }
  renderIconPreview();
}

export async function openSettings() {
  if (!modal) return;
  hooks.hideAllMenus();
  showError('');
  pendingLang = currentLang();
  pendingScale = [1, 1.1, 1.2, 1.3].includes(state.defaultImageScale) ? state.defaultImageScale : 1;

  if (langGroup) {
    for (const radio of langGroup.querySelectorAll('input[name="viwerLang"]')) {
      radio.checked = radio.value === pendingLang;
    }
  }
  if (scaleGroup) {
    for (const radio of scaleGroup.querySelectorAll('input[name="viwerDefaultImageScale"]')) {
      radio.checked = Number(radio.value) === pendingScale;
    }
  }

  await fetchIconInfo();
  modal.hidden = false;
}

export function closeSettings() {
  if (!modal) return;
  closeCropModal();
  modal.hidden = true;
  showError('');
}

// ============================================================================
// Standalone Rectangular Crop & Rotate Modal (picture-4)
// ============================================================================

function computeImageRect() {
  if (!cropStage || !cropImage) return;
  const stageW = cropStage.clientWidth || 440;
  const stageH = cropStage.clientHeight || 380;
  const pad = 28;
  const availW = Math.max(120, stageW - pad * 2);
  const availH = Math.max(120, stageH - pad * 2);

  const swapped = cropRotation === 90 || cropRotation === 270;
  rotW = swapped ? cropImage.naturalHeight : cropImage.naturalWidth;
  rotH = swapped ? cropImage.naturalWidth : cropImage.naturalHeight;
  if (!rotW || !rotH) return;

  const fitScale = Math.min(availW / rotW, availH / rotH);
  const drawW = rotW * fitScale;
  const drawH = rotH * fitScale;
  imgRect = {
    x: (stageW - drawW) / 2,
    y: (stageH - drawH) / 2,
    w: drawW,
    h: drawH
  };
}

function clampCropBox() {
  const minSide = Math.min(40, imgRect.w, imgRect.h);
  const maxSide = Math.min(imgRect.w, imgRect.h);
  box.size = Math.max(minSide, Math.min(maxSide, box.size));
  box.x = Math.max(imgRect.x, Math.min(imgRect.x + imgRect.w - box.size, box.x));
  box.y = Math.max(imgRect.y, Math.min(imgRect.y + imgRect.h - box.size, box.y));
}

function resetCropBoxDefault() {
  const side = Math.min(imgRect.w, imgRect.h) * 0.86;
  box = {
    x: imgRect.x + (imgRect.w - side) / 2,
    y: imgRect.y + (imgRect.h - side) / 2,
    size: side
  };
  clampCropBox();
}

function restoreCropBoxFromMeta(meta) {
  if (!meta || !meta.size || !rotW || !rotH) {
    resetCropBoxDefault();
    return;
  }
  const scaleX = imgRect.w / rotW;
  const scaleY = imgRect.h / rotH;
  const scale = Math.min(scaleX, scaleY);
  box = {
    x: imgRect.x + meta.x * scale,
    y: imgRect.y + meta.y * scale,
    size: meta.size * scale
  };
  clampCropBox();
}

function renderCropStage() {
  if (!cropStage || !cropCanvas || !cropBox || !cropImage) return;
  const stageW = cropStage.clientWidth || 440;
  const stageH = cropStage.clientHeight || 380;
  const dpr = window.devicePixelRatio || 1;

  cropCanvas.width = Math.round(stageW * dpr);
  cropCanvas.height = Math.round(stageH * dpr);
  cropCanvas.style.width = stageW + 'px';
  cropCanvas.style.height = stageH + 'px';

  const ctx = cropCanvas.getContext('2d');
  if (!ctx) return;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, stageW, stageH);

  // Draw rotated image centered in imgRect.
  ctx.save();
  const cx = imgRect.x + imgRect.w / 2;
  const cy = imgRect.y + imgRect.h / 2;
  ctx.translate(cx, cy);
  ctx.rotate((cropRotation * Math.PI) / 180);
  const swapped = cropRotation === 90 || cropRotation === 270;
  const drawW = swapped ? imgRect.h : imgRect.w;
  const drawH = swapped ? imgRect.w : imgRect.h;
  ctx.drawImage(cropImage, -drawW / 2, -drawH / 2, drawW, drawH);
  ctx.restore();

  // Draw dark overlay outside the rectangular crop box.
  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
  ctx.beginPath();
  ctx.rect(0, 0, stageW, stageH);
  ctx.rect(box.x, box.y, box.size, box.size);
  ctx.fill('evenodd');
  ctx.restore();

  // Position the interactive crop box overlay.
  cropBox.style.left = box.x + 'px';
  cropBox.style.top = box.y + 'px';
  cropBox.style.width = box.size + 'px';
  cropBox.style.height = box.size + 'px';
}

function openCropModal(srcPath, initialMeta = null) {
  if (!cropModal || !srcPath) return;
  cropSourcePath = srcPath;
  cropRotation = initialMeta && typeof initialMeta.rotation === 'number' ? initialMeta.rotation : 0;
  cropImage = null;
  cropModal.hidden = false;
  if (cropSaveBtn) cropSaveBtn.disabled = true;

  const img = new Image();
  img.onload = () => {
    if (cropModal.hidden || cropSourcePath !== srcPath) return;
    cropImage = img;
    computeImageRect();
    if (initialMeta && initialMeta.size > 0) {
      restoreCropBoxFromMeta(initialMeta);
    } else {
      resetCropBoxDefault();
    }
    renderCropStage();
    if (cropSaveBtn) cropSaveBtn.disabled = false;
  };
  img.onerror = () => {
    closeCropModal();
    showError(t('settings.iconFailed'));
  };
  img.src = mediaUrl(srcPath) + '?t=' + Date.now();
}

export function closeCropModal() {
  if (!cropModal) return;
  cropModal.hidden = true;
  cropImage = null;
  cropSourcePath = '';
  dragState = null;
}

export function bindSettingsEvents() {
  if (!modal) return;

  langGroup?.addEventListener('change', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.name === 'viwerLang') {
      pendingLang = target.value;
    }
  });

  scaleGroup?.addEventListener('change', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.name === 'viwerDefaultImageScale') {
      const val = Math.round(Number(target.value) * 10) / 10;
      if ([1, 1.1, 1.2, 1.3].includes(val)) pendingScale = val;
    }
  });

  pickIconBtn?.addEventListener('click', async () => {
    showError('');
    try {
      const path = await bridge.pickIconImage();
      if (!path) return;
      openCropModal(path, null);
    } catch {
      showError(t('settings.iconFailed'));
    }
  });

  const reopenSavedOriginal = () => {
    if (!currentIconInfo.originalPath) return;
    showError('');
    openCropModal(currentIconInfo.originalPath, {
      x: currentIconInfo.x || 0,
      y: currentIconInfo.y || 0,
      size: currentIconInfo.size || 0,
      rotation: currentIconInfo.rotation || 0
    });
  };

  adjustIconBtn?.addEventListener('click', reopenSavedOriginal);
  iconPreview?.addEventListener('click', () => {
    if (currentIconInfo.originalPath) reopenSavedOriginal();
  });

  resetIconBtn?.addEventListener('click', async () => {
    showError('');
    try {
      const raw = await bridge.resetAppIcon();
      const res = JSON.parse(raw || '{}');
      if (res.ok) {
        currentIconInfo = res;
        renderIconPreview();
      }
    } catch {
      showError(t('settings.iconFailed'));
    }
  });

  cancelBtn?.addEventListener('click', closeSettings);

  modal.addEventListener('click', (event) => {
    if (event.target === modal) closeSettings();
  });

  okBtn?.addEventListener('click', async () => {
    showError('');
    if (okBtn) okBtn.disabled = true;
    try {
      if (pendingLang !== currentLang()) {
        await bridge.setLanguage(pendingLang);
      }
      if (pendingScale !== state.defaultImageScale) {
        state.defaultImageScale = pendingScale;
        await saveNow();
        hooks.onDefaultImageScaleChanged?.();
      }
      closeSettings();
    } catch {
      showError(t('settings.iconFailed'));
    } finally {
      if (okBtn) okBtn.disabled = false;
    }
  });

  // Crop modal events
  cropBackBtn?.addEventListener('click', closeCropModal);
  cropModal?.addEventListener('click', (event) => {
    if (event.target === cropModal) closeCropModal();
  });

  cropRotateBtn?.addEventListener('click', () => {
    if (!cropImage) return;
    cropRotation = (cropRotation + 90) % 360;
    computeImageRect();
    resetCropBoxDefault();
    renderCropStage();
  });

  cropBox?.addEventListener('pointerdown', (event) => {
    if (!cropImage) return;
    event.preventDefault();
    event.stopPropagation();
    const handle = event.target instanceof HTMLElement ? event.target.dataset.cropHandle : '';
    dragState = {
      pointerId: event.pointerId,
      mode: handle || 'move',
      startX: event.clientX,
      startY: event.clientY,
      origBox: { ...box }
    };
    cropBox.setPointerCapture(event.pointerId);
  });

  cropBox?.addEventListener('pointermove', (event) => {
    if (!dragState || dragState.pointerId !== event.pointerId) return;
    const dx = event.clientX - dragState.startX;
    const dy = event.clientY - dragState.startY;
    const o = dragState.origBox;
    const minSide = Math.min(40, imgRect.w, imgRect.h);

    if (dragState.mode === 'move') {
      box.x = o.x + dx;
      box.y = o.y + dy;
      clampCropBox();
      renderCropStage();
      return;
    }

    if (dragState.mode === 'se') {
      const delta = Math.abs(dx) > Math.abs(dy) ? dx : dy;
      const maxW = imgRect.x + imgRect.w - o.x;
      const maxH = imgRect.y + imgRect.h - o.y;
      const nextSize = Math.max(minSide, Math.min(maxW, maxH, o.size + delta));
      box = { x: o.x, y: o.y, size: nextSize };
    } else if (dragState.mode === 'nw') {
      const delta = Math.abs(dx) > Math.abs(dy) ? -dx : -dy;
      const anchorRight = o.x + o.size;
      const anchorBottom = o.y + o.size;
      const maxW = anchorRight - imgRect.x;
      const maxH = anchorBottom - imgRect.y;
      const nextSize = Math.max(minSide, Math.min(maxW, maxH, o.size + delta));
      box = { x: anchorRight - nextSize, y: anchorBottom - nextSize, size: nextSize };
    } else if (dragState.mode === 'ne') {
      const delta = Math.abs(dx) > Math.abs(dy) ? dx : -dy;
      const anchorBottom = o.y + o.size;
      const maxW = imgRect.x + imgRect.w - o.x;
      const maxH = anchorBottom - imgRect.y;
      const nextSize = Math.max(minSide, Math.min(maxW, maxH, o.size + delta));
      box = { x: o.x, y: anchorBottom - nextSize, size: nextSize };
    } else if (dragState.mode === 'sw') {
      const delta = Math.abs(dx) > Math.abs(dy) ? -dx : dy;
      const anchorRight = o.x + o.size;
      const maxW = anchorRight - imgRect.x;
      const maxH = imgRect.y + imgRect.h - o.y;
      const nextSize = Math.max(minSide, Math.min(maxW, maxH, o.size + delta));
      box = { x: anchorRight - nextSize, y: o.y, size: nextSize };
    }

    clampCropBox();
    renderCropStage();
  });

  const endCropDrag = (event) => {
    if (!dragState || dragState.pointerId !== event.pointerId) return;
    dragState = null;
    try { cropBox?.releasePointerCapture(event.pointerId); } catch {}
  };
  cropBox?.addEventListener('pointerup', endCropDrag);
  cropBox?.addEventListener('pointercancel', endCropDrag);

  cropStage?.addEventListener('wheel', (event) => {
    if (!cropImage) return;
    event.preventDefault();
    const factor = event.deltaY < 0 ? 0.92 : 1.08;
    const cx = box.x + box.size / 2;
    const cy = box.y + box.size / 2;
    const nextSize = box.size * factor;
    box = {
      x: cx - nextSize / 2,
      y: cy - nextSize / 2,
      size: nextSize
    };
    clampCropBox();
    renderCropStage();
  }, { passive: false });

  window.addEventListener('resize', () => {
    if (!isCropModalOpen() || !cropImage || !imgRect.w) return;
    const relX = (box.x - imgRect.x) / imgRect.w;
    const relY = (box.y - imgRect.y) / imgRect.h;
    const relSize = box.size / imgRect.w;
    computeImageRect();
    box = {
      x: imgRect.x + relX * imgRect.w,
      y: imgRect.y + relY * imgRect.h,
      size: relSize * imgRect.w
    };
    clampCropBox();
    renderCropStage();
  });

  cropSaveBtn?.addEventListener('click', async () => {
    if (!cropImage || !cropSourcePath || !imgRect.w || !rotW) return;
    if (cropSaveBtn) cropSaveBtn.disabled = true;
    try {
      const pxPerCss = rotW / imgRect.w;
      const cropX = (box.x - imgRect.x) * pxPerCss;
      const cropY = (box.y - imgRect.y) * pxPerCss;
      const cropSize = box.size * pxPerCss;
      const raw = await bridge.setAppIcon(cropSourcePath, cropX, cropY, cropSize, cropRotation);
      const res = JSON.parse(raw || '{}');
      if (res.ok) {
        currentIconInfo = res;
        renderIconPreview();
        closeCropModal();
      } else {
        showError(t('settings.iconFailed'));
      }
    } catch {
      showError(t('settings.iconFailed'));
    } finally {
      if (cropSaveBtn) cropSaveBtn.disabled = false;
    }
  });
}
