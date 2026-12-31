export interface HsvColorPickerOptions {
  initialColor: string | null;
  noColorLabel: string;
  onChange?: (hex: string | null) => void;
}

export interface HsvColorPickerHandle {
  element: HTMLElement;
  getColor: () => string | null;
  setColor: (hex: string | null) => void;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  const hh = ((h % 360) + 360) % 360;
  const c = v * s;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = v - c;
  let r = 0;
  let g = 0;
  let b = 0;
  if (hh < 60) { r = c; g = x; b = 0; }
  else if (hh < 120) { r = x; g = c; b = 0; }
  else if (hh < 180) { r = 0; g = c; b = x; }
  else if (hh < 240) { r = 0; g = x; b = c; }
  else if (hh < 300) { r = x; g = 0; b = c; }
  else { r = c; g = 0; b = x; }
  return [
    Math.round((r + m) * 255),
    Math.round((g + m) * 255),
    Math.round((b + m) * 255)
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const toHex = (n: number) => clamp(Math.round(n), 0, 255).toString(16).padStart(2, '0');
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`.toUpperCase();
}

function hexToHsv(hex: string): [number, number, number] | null {
  const m = String(hex || '').trim().match(/^#([0-9a-fA-F]{6})$/);
  if (!m) return null;
  const num = parseInt(m[1], 16);
  const r = ((num >> 16) & 255) / 255;
  const g = ((num >> 8) & 255) / 255;
  const b = (num & 255) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  if (d > 1e-6) {
    if (max === r) h = 60 * (((g - b) / d) % 6);
    else if (max === g) h = 60 * ((b - r) / d + 2);
    else h = 60 * ((r - g) / d + 4);
    if (h < 0) h += 360;
  }
  const s = max <= 1e-6 ? 0 : d / max;
  return [h, s, max];
}

/**
 * Unity-style HSV Color Picker:
 * Outer Hue Ring (CSS conic-gradient + radial mask) + Inner SV Square.
 */
export function createHsvColorPicker(options: HsvColorPickerOptions): HsvColorPickerHandle {
  const WHEEL_SIZE = 186;
  const RING_THICKNESS = 22;
  const INNER_RADIUS = WHEEL_SIZE / 2 - RING_THICKNESS;
  // Inscribed square inside inner circle with comfortable padding
  const SV_SIZE = Math.floor(INNER_RADIUS * Math.SQRT2) - 8;

  let hasColor = false;
  let hue = 0;
  let sat = 0.72;
  let val = 0.88;

  if (options.initialColor) {
    const parsed = hexToHsv(options.initialColor);
    if (parsed) {
      hasColor = true;
      [hue, sat, val] = parsed;
    }
  }

  const root = document.createElement('div');
  root.className = 'hsv-picker';

  const wheelWrap = document.createElement('div');
  wheelWrap.className = 'hsv-wheel-wrap';
  wheelWrap.style.width = `${WHEEL_SIZE}px`;
  wheelWrap.style.height = `${WHEEL_SIZE}px`;

  const ring = document.createElement('div');
  ring.className = 'hsv-hue-ring';

  const ringThumb = document.createElement('div');
  ringThumb.className = 'hsv-ring-thumb';

  const svBox = document.createElement('div');
  svBox.className = 'hsv-sv-box';
  svBox.style.width = `${SV_SIZE}px`;
  svBox.style.height = `${SV_SIZE}px`;

  const svThumb = document.createElement('div');
  svThumb.className = 'hsv-sv-thumb';
  svBox.appendChild(svThumb);

  wheelWrap.appendChild(ring);
  wheelWrap.appendChild(ringThumb);
  wheelWrap.appendChild(svBox);

  const footer = document.createElement('div');
  footer.className = 'hsv-picker-footer';

  const preview = document.createElement('span');
  preview.className = 'hsv-preview-dot';

  const noColorBtn = document.createElement('button');
  noColorBtn.type = 'button';
  noColorBtn.className = 'hsv-no-color-btn';
  noColorBtn.textContent = options.noColorLabel;

  footer.appendChild(preview);
  footer.appendChild(noColorBtn);

  root.appendChild(wheelWrap);
  root.appendChild(footer);

  const currentHex = (): string | null => {
    if (!hasColor) return null;
    const [r, g, b] = hsvToRgb(hue, sat, val);
    return rgbToHex(r, g, b);
  };

  const render = (): void => {
    const pureHex = rgbToHex(...hsvToRgb(hue, 1, 1));
    svBox.style.backgroundColor = pureHex;

    // Position hue thumb around ring centerline (0deg = right/red, clockwise matches conic-gradient from 90deg)
    const center = WHEEL_SIZE / 2;
    const trackRadius = center - RING_THICKNESS / 2;
    const rad = (hue * Math.PI) / 180;
    const rx = center + Math.cos(rad) * trackRadius;
    const ry = center + Math.sin(rad) * trackRadius;
    ringThumb.style.left = `${rx}px`;
    ringThumb.style.top = `${ry}px`;

    svThumb.style.left = `${sat * SV_SIZE}px`;
    svThumb.style.top = `${(1 - val) * SV_SIZE}px`;
    // High-contrast thumb border on light vs dark SV areas
    svThumb.classList.toggle('is-light-bg', val > 0.65 && sat < 0.45);

    const hex = currentHex();
    wheelWrap.classList.toggle('is-no-color', !hasColor);
    noColorBtn.classList.toggle('active', !hasColor);
    if (hex) {
      preview.style.background = hex;
      preview.classList.remove('is-empty');
    } else {
      preview.style.background = 'transparent';
      preview.classList.add('is-empty');
    }
  };

  const emit = (): void => {
    render();
    options.onChange?.(currentHex());
  };

  const updateHueFromEvent = (e: PointerEvent): void => {
    const rect = wheelWrap.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const deg = (Math.atan2(e.clientY - cy, e.clientX - cx) * 180) / Math.PI;
    hue = (deg + 360) % 360;
    hasColor = true;
    emit();
  };

  const updateSvFromEvent = (e: PointerEvent): void => {
    const rect = svBox.getBoundingClientRect();
    sat = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    val = clamp(1 - (e.clientY - rect.top) / rect.height, 0, 1);
    hasColor = true;
    emit();
  };

  let dragging: 'hue' | 'sv' | null = null;

  ring.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = 'hue';
    ring.setPointerCapture(e.pointerId);
    updateHueFromEvent(e);
  });
  ring.addEventListener('pointermove', (e) => {
    if (dragging !== 'hue') return;
    updateHueFromEvent(e);
  });
  ring.addEventListener('pointerup', (e) => {
    if (dragging === 'hue') {
      dragging = null;
      try { ring.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    }
  });

  svBox.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    dragging = 'sv';
    svBox.setPointerCapture(e.pointerId);
    updateSvFromEvent(e);
  });
  svBox.addEventListener('pointermove', (e) => {
    if (dragging !== 'sv') return;
    updateSvFromEvent(e);
  });
  svBox.addEventListener('pointerup', (e) => {
    if (dragging === 'sv') {
      dragging = null;
      try { svBox.releasePointerCapture(e.pointerId); } catch { /* ignore */ }
    }
  });

  noColorBtn.addEventListener('click', () => {
    hasColor = false;
    emit();
  });

  render();

  return {
    element: root,
    getColor: currentHex,
    setColor: (hex: string | null) => {
      if (!hex) {
        hasColor = false;
      } else {
        const parsed = hexToHsv(hex);
        if (parsed) {
          hasColor = true;
          [hue, sat, val] = parsed;
        }
      }
      render();
    }
  };
}
