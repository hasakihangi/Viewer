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

export interface MermaidRenderResult {
  svg: string;
  bindFunctions?: (element: Element) => void;
}

export interface MermaidApi {
  initialize(config: Record<string, unknown>): void;
  render(id: string, text: string, container?: Element): Promise<MermaidRenderResult>;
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
    mermaid?: MermaidApi;
    __viewerPendingKind?: string;
    __viewerOpenSettings?: () => Promise<void> | void;
    __viewerDropZone?: boolean;
    __viewerDropKind?: string;
    __viewerReordering?: boolean;
    __viewerNotepadDragging?: boolean;
  }
}

export {};
