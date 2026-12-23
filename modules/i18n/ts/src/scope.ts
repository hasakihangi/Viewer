import type { I18nClient } from './client.js';
import type { I18nDisposer } from './types.js';

/**
 * Optional lifecycle scope for WebView2 game/state-machine scenes.
 * Tracks loaded ImageBitmaps, Object URLs, HTMLImageElements, and custom GPU/texture disposers
 * so exiting a state can deterministically release all scene-owned media resources.
 */
export class I18nAssetScope {
  private readonly _client: I18nClient;
  private readonly _bitmaps = new Set<ImageBitmap>();
  private readonly _objectUrls = new Set<string>();
  private readonly _images = new Set<HTMLImageElement>();
  private readonly _disposers = new Set<I18nDisposer>();
  private _disposed = false;

  constructor(client: I18nClient) {
    this._client = client;
  }

  get disposed(): boolean {
    return this._disposed;
  }

  async loadImage(id: string): Promise<HTMLImageElement> {
    this.ensureNotDisposed();
    const url = this._client.img(id);
    if (!url) {
      throw new Error(`Localized image not found: ${id}`);
    }

    const image = new Image();
    image.decoding = 'async';
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error(`Failed to load localized image: ${id}`));
      image.src = url;
    });

    if (this._disposed) {
      image.src = '';
      throw new Error('I18nAssetScope disposed during image load');
    }

    this._images.add(image);
    return image;
  }

  async loadImageBitmap(id: string, options?: ImageBitmapOptions): Promise<ImageBitmap> {
    this.ensureNotDisposed();
    const url = this._client.img(id);
    if (!url) {
      throw new Error(`Localized image not found: ${id}`);
    }

    const response = await fetch(url);
    if (!response.ok) {
      throw new Error(`Failed to fetch localized image (${response.status}): ${id}`);
    }
    const blob = await response.blob();
    const bitmap = options ? await createImageBitmap(blob, options) : await createImageBitmap(blob);

    if (this._disposed) {
      bitmap.close();
      throw new Error('I18nAssetScope disposed during ImageBitmap load');
    }

    this._bitmaps.add(bitmap);
    return bitmap;
  }

  trackObjectUrl(url: string): string {
    this.ensureNotDisposed();
    this._objectUrls.add(url);
    return url;
  }

  track(disposer: I18nDisposer): void {
    this.ensureNotDisposed();
    this._disposers.add(disposer);
  }

  dispose(): void {
    if (this._disposed) return;
    this._disposed = true;

    for (const bitmap of this._bitmaps) {
      try { bitmap.close(); } catch { /* ignore */ }
    }
    this._bitmaps.clear();

    for (const url of this._objectUrls) {
      try { URL.revokeObjectURL(url); } catch { /* ignore */ }
    }
    this._objectUrls.clear();

    for (const img of this._images) {
      try { img.src = ''; } catch { /* ignore */ }
    }
    this._images.clear();

    for (const disposer of this._disposers) {
      try { disposer(); } catch { /* ignore */ }
    }
    this._disposers.clear();
  }

  private ensureNotDisposed(): void {
    if (this._disposed) {
      throw new Error('I18nAssetScope has already been disposed');
    }
  }
}
