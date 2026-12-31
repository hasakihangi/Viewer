let mermaidSeq = 0;
let lastInitTheme = '';
let themeObserverStarted = false;
const activePreviewCallbacks = new Set<() => void>();

const VALID_MERMAID_THEMES = new Set(['default', 'dark', 'forest', 'neutral', 'base']);

export function isMermaidLang(lang: string | null | undefined): boolean {
  return (lang || '').trim().toLowerCase() === 'mermaid';
}

function currentMermaidTheme(): string {
  const configured = (document.documentElement.dataset.mermaidTheme || '').trim().toLowerCase();
  if (configured && VALID_MERMAID_THEMES.has(configured)) {
    return configured;
  }
  return document.documentElement.dataset.themeScheme === 'dark' ? 'dark' : 'default';
}

function ensureMermaidInit(): boolean {
  const api = window.mermaid;
  if (!api) return false;
  const theme = currentMermaidTheme();
  if (lastInitTheme !== theme) {
    lastInitTheme = theme;
    api.initialize({
      startOnLoad: false,
      securityLevel: 'loose',
      theme,
      suppressErrorRendering: true
    });
  }
  if (!themeObserverStarted && typeof MutationObserver !== 'undefined') {
    themeObserverStarted = true;
    const obs = new MutationObserver(() => {
      if (lastInitTheme !== currentMermaidTheme()) {
        for (const cb of activePreviewCallbacks) cb();
      }
    });
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-mermaid-theme', 'data-theme-scheme']
    });
  }
  return true;
}

export function registerMermaidThemeListener(cb: () => void): () => void {
  activePreviewCallbacks.add(cb);
  return () => { activePreviewCallbacks.delete(cb); };
}

export interface MermaidRenderOutcome {
  ok: boolean;
  empty?: boolean;
}

export async function renderMermaidDiagram(
  container: HTMLElement,
  source: string,
  emptyHint: string
): Promise<MermaidRenderOutcome> {
  const trimmed = (source || '').trim();
  if (!trimmed) {
    container.classList.remove('has-error');
    container.classList.add('is-empty-preview');
    container.textContent = emptyHint;
    return { ok: false, empty: true };
  }

  if (!ensureMermaidInit() || !window.mermaid) {
    container.classList.remove('has-error');
    container.classList.add('is-empty-preview');
    container.textContent = 'Mermaid loading...';
    return { ok: false };
  }

  const id = `viewer_mmd_${++mermaidSeq}`;
  try {
    const result = await window.mermaid.render(id, trimmed);
    container.classList.remove('has-error', 'is-empty-preview');
    container.innerHTML = result.svg;
    result.bindFunctions?.(container);
    return { ok: true };
  } catch (err) {
    // Clean up any temporary error element Mermaid might have injected into body
    const stray = document.getElementById('d' + id) || document.getElementById(id);
    if (stray && stray.parentNode === document.body) stray.remove();

    const msg = err instanceof Error ? err.message : String(err || 'Syntax error');
    container.classList.remove('is-empty-preview');
    container.classList.add('has-error');
    container.textContent = msg;
    return { ok: false };
  }
}
