export interface IconOptions {
  size?: number;
  width?: number;
  height?: number;
  className?: string;
}

const SPRITE_PATH = 'assets/icons.svg';

export function iconSvg(name: string, options: IconOptions | number = {}): string {
  const opts = typeof options === 'number' ? { size: options } : options;
  const w = opts.width ?? opts.size;
  const h = opts.height ?? opts.size;
  const cls = opts.className ? ` class="${opts.className}"` : '';
  const sizeAttrs = (w != null ? ` width="${w}"` : '') + (h != null ? ` height="${h}"` : '');
  return `<svg${cls}${sizeAttrs} aria-hidden="true"><use href="${SPRITE_PATH}#${name}"></use></svg>`;
}
