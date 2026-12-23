import type { I18nClient } from './client.js';
import type { I18nDisposer } from './types.js';
/**
 * Optional lifecycle scope for WebView2 game/state-machine scenes.
 * Tracks loaded ImageBitmaps, Object URLs, HTMLImageElements, and custom GPU/texture disposers
 * so exiting a state can deterministically release all scene-owned media resources.
 */
export declare class I18nAssetScope {
    private readonly _client;
    private readonly _bitmaps;
    private readonly _objectUrls;
    private readonly _images;
    private readonly _disposers;
    private _disposed;
    constructor(client: I18nClient);
    get disposed(): boolean;
    loadImage(id: string): Promise<HTMLImageElement>;
    loadImageBitmap(id: string, options?: ImageBitmapOptions): Promise<ImageBitmap>;
    trackObjectUrl(url: string): string;
    track(disposer: I18nDisposer): void;
    dispose(): void;
    private ensureNotDisposed;
}
