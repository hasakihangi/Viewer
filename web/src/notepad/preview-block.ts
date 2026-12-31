export const PREVIEW_COLLAPSED_CLASS = 'is-preview-collapsed';

export interface PreviewBlockElement extends HTMLDivElement {
  _enterPreviewEdit?: (fromBottom?: boolean) => void;
  _expandPreviewSource?: () => void;
}

export interface PreviewBlockControllerOptions {
  block: HTMLElement;
  previewEl: HTMLElement;
  focusSource: (fromBottom: boolean) => void;
  isPreviewEnabled: () => boolean;
  canCollapse: () => boolean;
  shouldStayExpanded?: () => boolean;
  bindPreviewClick?: boolean;
}

export interface PreviewBlockController {
  enterEdit(fromBottom?: boolean): void;
  expandForFocus(): void;
  updateCollapse(): void;
  setFocused(focused: boolean): void;
  isFocused(): boolean;
}

export function isCaretOnFirstLine(value: string, pos: number): boolean {
  return value.lastIndexOf('\n', pos - 1) === -1;
}

export function isCaretOnLastLine(value: string, pos: number): boolean {
  return value.indexOf('\n', pos) === -1;
}

export function enterPreviewBlock(block: Element | null, fromBottom = false): boolean {
  if (!(block instanceof HTMLDivElement)) return false;
  const el = block as PreviewBlockElement;
  if (typeof el._enterPreviewEdit === 'function') {
    el._enterPreviewEdit(fromBottom);
    return true;
  }
  return false;
}

export function expandPreviewBlockSource(block: Element | null): void {
  if (!(block instanceof HTMLDivElement)) return;
  const el = block as PreviewBlockElement;
  if (typeof el._expandPreviewSource === 'function') {
    el._expandPreviewSource();
  }
}

export function createPreviewBlockController(
  opts: PreviewBlockControllerOptions
): PreviewBlockController {
  let focused = false;

  const updateCollapse = (): void => {
    const shouldCollapse =
      opts.isPreviewEnabled()
      && opts.canCollapse()
      && !focused
      && !(opts.shouldStayExpanded?.() ?? false);
    opts.block.classList.toggle(PREVIEW_COLLAPSED_CLASS, shouldCollapse);
  };

  const expandForFocus = (): void => {
    opts.block.classList.remove(PREVIEW_COLLAPSED_CLASS);
  };

  const setFocused = (nextFocused: boolean): void => {
    focused = nextFocused;
    opts.block.classList.toggle('is-focused', nextFocused);
    updateCollapse();
  };

  const enterEdit = (fromBottom = false): void => {
    // Must remove collapsed class before calling focus(), because browsers ignore
    // focus() on elements hidden inside display: none containers.
    expandForFocus();
    opts.focusSource(fromBottom);
  };

  if (opts.bindPreviewClick !== false) {
    opts.previewEl.addEventListener('click', (event) => {
      event.stopPropagation();
      enterEdit(false);
    });
  }

  const blockEl = opts.block as PreviewBlockElement;
  blockEl._enterPreviewEdit = enterEdit;
  blockEl._expandPreviewSource = expandForFocus;

  return {
    enterEdit,
    expandForFocus,
    updateCollapse,
    setFocused,
    isFocused: () => focused
  };
}
