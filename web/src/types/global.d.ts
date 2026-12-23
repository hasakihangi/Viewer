import type { HostBridgeRaw } from './bridge.js';

export interface KatexRenderOptions {
  displayMode?: boolean;
  throwOnError?: boolean;
  strict?: boolean | string;
}

export interface KatexApi {
  render(tex: string, element: HTMLElement, options?: KatexRenderOptions): void;
  renderToString(tex: string, options?: KatexRenderOptions): string;
}

export interface WebView2MessageEvent {
  data: unknown;
}

export interface WebView2Host {
  hostObjects?: {
    bridge?: HostBridgeRaw;
  };
  postMessage(message: unknown): void;
  postMessageWithAdditionalObjects?(message: string, additionalObjects: FileList): void;
  addEventListener(type: 'message', listener: (event: WebView2MessageEvent) => void): void;
  removeEventListener(type: 'message', listener: (event: WebView2MessageEvent) => void): void;
}

declare global {
  interface Window {
    chrome?: {
      webview?: WebView2Host;
    };
    katex?: KatexApi;
    __viwerPendingKind?: string;
    __viwerOpenSettings?: () => Promise<void> | void;
    __viwerDropZone?: boolean;
    __viwerDropKind?: string;
    __viwerReordering?: boolean;
    __viwerNotepadDragging?: boolean;
  }
}

export {};
