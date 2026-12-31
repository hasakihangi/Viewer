import { t, currentLang } from './i18n.js';
import { pushModal, popModal, isModalOpen } from './modal.js';
import { bridgeClient } from './bridge.js';
import { bridge, hooks, mediaUrl, state, saveNow, applyDebugMode } from './state.js';
import type { AppIconInfo } from './types/bridge.js';

interface CropMeta {
  x: number;
  y: number;
  size: number;
  rotation: number;
}

interface CropRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface CropBox {
  x: number;
  y: number;
  size: number;
}

interface CropDragState {
  pointerId: number;
  mode: string;
  startX: number;
  startY: number;
  origBox: CropBox;
}

const modal = document.getElementById('settingsModal');
const langGroup = document.getElementById('settingsLangGroup');
const autoStartCheckbox = document.getElementById('settingsAutoStart') as HTMLInputElement | null;
const separateTaskbarCheckbox = document.getElementById('settingsSeparateTaskbar') as HTMLInputElement | null;
const debugModeCheckbox = document.getElementById('settingsDebugMode') as HTMLInputElement | null;
const iconPreview = document.getElementById('settingsIconPreview');
const iconImg = document.getElementById('settingsIconImg') as HTMLImageElement | null;
const iconPlaceholder = document.getElementById('settingsIconPlaceholder');
const iconStatus = document.getElementById('settingsIconStatus');
const pickIconBtn = document.getElementById('settingsPickIconBtn') as HTMLButtonElement | null;
const adjustIconBtn = document.getElementById('settingsAdjustIconBtn') as HTMLButtonElement | null;
const resetIconBtn = document.getElementById('settingsResetIconBtn') as HTMLButtonElement | null;
const cacheStatusEl = document.getElementById('settingsCacheStatus');
const cacheHintEl = document.getElementById('settingsCacheHint');
const clearCacheBtn = document.getElementById('settingsClearCacheBtn') as HTMLButtonElement | null;
const errorEl = document.getElementById('settingsError');
const cancelBtn = document.getElementById('settingsCancelBtn') as HTMLButtonElement | null;
const okBtn = document.getElementById('settingsOkBtn') as HTMLButtonElement | null;

const cropModal = document.getElementById('iconCropModal');
const cropBackBtn = document.getElementById('iconCropBackBtn') as HTMLButtonElement | null;
const cropStage = document.getElementById('iconCropStage');
const cropCanvas = document.getElementById('iconCropCanvas') as HTMLCanvasElement | null;
const cropBox = document.getElementById('iconCropBox');
const cropRotateBtn = document.getElementById('iconCropRotateBtn') as HTMLButtonElement | null;
const cropSaveBtn = document.getElementById('iconCropSaveBtn') as HTMLButtonElement | null;

let pendingLang = 'zh-CN';
let initialAutoStart = false;
let pendingAutoStart = false;
let initialSeparateTaskbar = false;
let pendingSeparateTaskbar = false;
let pendingDebugMode = false;
let currentIconInfo: AppIconInfo = { custom: false, path: '', stamp: 0, originalPath: '', x: 0, y: 0, size: 0, rotation: 0 };
let currentCacheCount = 0;
let currentCacheBytes = 0;
let clearingCache = false;
let lastClearedResult: { count: number; bytes: number } | null = null;

let cropSourcePath = '';
let cropImage: HTMLImageElement | null = null;
let cropRotation = 0;
let imgRect: CropRect = { x: 0, y: 0, w: 0, h: 0 };
let rotW = 0;
let rotH = 0;
let box: CropBox = { x: 0, y: 0, size: 0 };
let dragState: CropDragState | null = null;

export function isSettingsOpen(): boolean {
  return isModalOpen('settings');
}

export function isCropModalOpen(): boolean {
  return isModalOpen('iconCrop');
}

function showError(msg: string): void {
  if (!errorEl) return;
  errorEl.textContent = msg || '';
  errorEl.hidden = !msg;
}

function renderIconPreview(): void {
  if (!iconImg || !iconPlaceholder || !iconStatus) return;
  const hasCustom = !!currentIconInfo.custom && !!currentIconInfo.path;
  const hasOriginal = !!currentIconInfo.originalPath;

  if (hasCustom && currentIconInfo.path) {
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

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let val = bytes / 1024;
  let unitIdx = 0;
  while (val >= 1024 && unitIdx < units.length - 1) {
    val /= 1024;
    unitIdx++;
  }
  return `${val >= 100 ? val.toFixed(0) : val.toFixed(1)} ${units[unitIdx]}`;
}

function renderCacheStatus(): void {
  if (cacheStatusEl) {
    if (currentCacheCount > 0) {
      cacheStatusEl.textContent = t('settings.cacheUsage', {
        size: formatBytes(currentCacheBytes),
        count: currentCacheCount
      });
    } else {
      cacheStatusEl.textContent = t('settings.cacheEmpty');
    }
  }
  if (cacheHintEl) {
    if (lastClearedResult) {
      cacheHintEl.textContent = t('settings.cacheCleared', {
        count: lastClearedResult.count,
        size: formatBytes(lastClearedResult.bytes)
      });
      cacheHintEl.hidden = false;
    } else {
      cacheHintEl.textContent = '';
      cacheHintEl.hidden = true;
    }
  }
  if (clearCacheBtn) {
    clearCacheBtn.disabled = clearingCache || currentCacheCount <= 0;
    clearCacheBtn.textContent = clearingCache ? t('settings.clearingCache') : t('settings.clearCache');
  }
}

async function fetchCacheStats(): Promise<void> {
  try {
    const res = await bridgeClient.getMediaCacheStats();
    currentCacheCount = typeof res.totalCount === 'number' ? res.totalCount : 0;
    currentCacheBytes = typeof res.totalBytes === 'number' ? res.totalBytes : 0;
  } catch {
    currentCacheCount = 0;
    currentCacheBytes = 0;
  }
  renderCacheStatus();
}

export function refreshSettingsI18n(): void {
  if (!isSettingsOpen()) return;
  renderIconPreview();
  renderCacheStatus();
}

async function fetchIconInfo(): Promise<void> {
  try {
    currentIconInfo = await bridgeClient.getAppIconInfo();
  } catch {
    currentIconInfo = { custom: false, path: '', stamp: 0, originalPath: '', x: 0, y: 0, size: 0, rotation: 0 };
  }
  renderIconPreview();
}

async function fetchAutoStart(): Promise<void> {
  try {
    const res = await bridgeClient.getAutoStart();
    initialAutoStart = !!res.enabled;
  } catch {
    initialAutoStart = false;
  }
  pendingAutoStart = initialAutoStart;
  if (autoStartCheckbox) {
    autoStartCheckbox.checked = pendingAutoStart;
  }
}

async function fetchSeparateTaskbar(): Promise<void> {
  try {
    const res = await bridgeClient.getSeparateNotepadTaskbar();
    initialSeparateTaskbar = !!res.enabled;
  } catch {
    initialSeparateTaskbar = false;
  }
  pendingSeparateTaskbar = initialSeparateTaskbar;
  if (separateTaskbarCheckbox) {
    separateTaskbarCheckbox.checked = pendingSeparateTaskbar;
  }
}

export async function openSettings(): Promise<void> {
  if (!modal) return;
  hooks.hideAllMenus();
  showError('');
  pendingLang = currentLang();
  pendingDebugMode = !!state.debugMode;

  if (langGroup) {
    for (const radio of langGroup.querySelectorAll<HTMLInputElement>('input[name="viewerLang"]')) {
      radio.checked = radio.value === pendingLang;
    }
  }
  if (debugModeCheckbox) {
    debugModeCheckbox.checked = pendingDebugMode;
  }

  lastClearedResult = null;
  await Promise.all([fetchAutoStart(), fetchSeparateTaskbar(), fetchIconInfo(), fetchCacheStats()]);
  pushModal({
    id: 'settings',
    element: modal,
    onClose: () => {
      showError('');
      lastClearedResult = null;
    }
  });
}

export function closeSettings(): void {
  popModal('settings');
}

function computeImageRect(): void {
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

function clampCropBox(): void {
  const minSide = Math.min(40, imgRect.w, imgRect.h);
  const maxSide = Math.min(imgRect.w, imgRect.h);
  box.size = Math.max(minSide, Math.min(maxSide, box.size));
  box.x = Math.max(imgRect.x, Math.min(imgRect.x + imgRect.w - box.size, box.x));
  box.y = Math.max(imgRect.y, Math.min(imgRect.y + imgRect.h - box.size, box.y));
}

function resetCropBoxDefault(): void {
  const side = Math.min(imgRect.w, imgRect.h) * 0.86;
  box = {
    x: imgRect.x + (imgRect.w - side) / 2,
    y: imgRect.y + (imgRect.h - side) / 2,
    size: side
  };
  clampCropBox();
}

function restoreCropBoxFromMeta(meta: CropMeta | null): void {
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

function renderCropStage(): void {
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

  ctx.save();
  ctx.fillStyle = 'rgba(0, 0, 0, 0.58)';
  ctx.beginPath();
  ctx.rect(0, 0, stageW, stageH);
  ctx.rect(box.x, box.y, box.size, box.size);
  ctx.fill('evenodd');
  ctx.restore();

  cropBox.style.left = box.x + 'px';
  cropBox.style.top = box.y + 'px';
  cropBox.style.width = box.size + 'px';
  cropBox.style.height = box.size + 'px';
}

function openCropModal(srcPath: string, initialMeta: CropMeta | null = null): void {
  if (!cropModal || !srcPath) return;
  cropSourcePath = srcPath;
  cropRotation = initialMeta && typeof initialMeta.rotation === 'number' ? initialMeta.rotation : 0;
  cropImage = null;
  pushModal({
    id: 'iconCrop',
    element: cropModal,
    parentId: 'settings',
    onClose: () => {
      cropImage = null;
      cropSourcePath = '';
      dragState = null;
    }
  });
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

export function closeCropModal(): void {
  popModal('iconCrop');
}

export function bindSettingsEvents(): void {
  if (!modal) return;

  langGroup?.addEventListener('change', (event) => {
    const target = event.target;
    if (target instanceof HTMLInputElement && target.name === 'viewerLang') {
      pendingLang = target.value;
    }
  });

  autoStartCheckbox?.addEventListener('change', () => {
    pendingAutoStart = !!autoStartCheckbox.checked;
  });

  separateTaskbarCheckbox?.addEventListener('change', () => {
    pendingSeparateTaskbar = !!separateTaskbarCheckbox.checked;
  });

  debugModeCheckbox?.addEventListener('change', () => {
    pendingDebugMode = !!debugModeCheckbox.checked;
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
      const res = await bridgeClient.resetAppIcon();
      if (res.ok) {
        currentIconInfo = res;
        renderIconPreview();
      }
    } catch {
      showError(t('settings.iconFailed'));
    }
  });

  clearCacheBtn?.addEventListener('click', async () => {
    if (clearingCache) return;
    showError('');
    clearingCache = true;
    lastClearedResult = null;
    renderCacheStatus();
    try {
      const res = await bridgeClient.clearMediaCache();
      if (res.ok) {
        currentCacheCount = typeof res.remainingCount === 'number' ? res.remainingCount : 0;
        currentCacheBytes = typeof res.remainingBytes === 'number' ? res.remainingBytes : 0;
        lastClearedResult = {
          count: typeof res.deletedCount === 'number' ? res.deletedCount : 0,
          bytes: typeof res.freedBytes === 'number' ? res.freedBytes : 0
        };
      } else {
        showError(t('settings.cacheClearFailed'));
      }
    } catch {
      showError(t('settings.cacheClearFailed'));
    } finally {
      clearingCache = false;
      renderCacheStatus();
    }
  });

  cancelBtn?.addEventListener('click', closeSettings);

  okBtn?.addEventListener('click', async () => {
    showError('');
    if (okBtn) okBtn.disabled = true;
    try {
      if (pendingLang !== currentLang()) {
        await bridge.setLanguage(pendingLang);
      }
      if (pendingAutoStart !== initialAutoStart) {
        const autoRes = await bridgeClient.setAutoStart(pendingAutoStart);
        initialAutoStart = !!autoRes.enabled;
        pendingAutoStart = initialAutoStart;
        if (autoStartCheckbox) autoStartCheckbox.checked = pendingAutoStart;
      }
      if (pendingSeparateTaskbar !== initialSeparateTaskbar) {
        const tbRes = await bridgeClient.setSeparateNotepadTaskbar(pendingSeparateTaskbar);
        initialSeparateTaskbar = !!tbRes.enabled;
        pendingSeparateTaskbar = initialSeparateTaskbar;
        if (separateTaskbarCheckbox) separateTaskbarCheckbox.checked = pendingSeparateTaskbar;
      }
      if (pendingDebugMode !== !!state.debugMode) {
        state.debugMode = pendingDebugMode;
        applyDebugMode();
        await saveNow();
      }
      closeSettings();
    } catch {
      showError(t('settings.iconFailed'));
    } finally {
      if (okBtn) okBtn.disabled = false;
    }
  });

  cropBackBtn?.addEventListener('click', closeCropModal);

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
    const handle = event.target instanceof HTMLElement ? (event.target.dataset.cropHandle || '') : '';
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

  const endCropDrag = (event: PointerEvent) => {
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
      const res = await bridgeClient.setAppIcon(cropSourcePath, cropX, cropY, cropSize, cropRotation);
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
