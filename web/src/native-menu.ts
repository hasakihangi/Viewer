export interface NativeMenuItemSpec {
  id?: string;
  label?: string;
  kind?: 'action' | 'separator' | 'submenu';
  enabled?: boolean;
  checked?: boolean;
  danger?: boolean;
  dotColor?: string | null;
  children?: NativeMenuItemSpec[];
}

interface PendingMenuRequest {
  handlers: Map<string, () => void>;
}

const pending = new Map<string, PendingMenuRequest>();
let seq = 0;
let listenerBound = false;

function ensureListener(): void {
  if (listenerBound) return;
  const wv = window.chrome?.webview;
  if (!wv?.addEventListener) return;
  listenerBound = true;
  wv.addEventListener('message', (event) => {
    const raw = event?.data;
    const data = typeof raw === 'string'
      ? (() => { try { return JSON.parse(raw); } catch { return null; } })()
      : raw;
    if (!data || data.type !== 'nativeContextMenuResult') return;
    const reqId = String(data.requestId || '');
    const entry = pending.get(reqId);
    if (!entry) return;
    pending.delete(reqId);
    const itemId = typeof data.itemId === 'string' ? data.itemId : '';
    if (itemId) {
      const fn = entry.handlers.get(itemId);
      if (fn) fn();
    }
  });
}

export interface NativeMenuActionInput {
  type: 'action' | 'separator' | 'submenu';
  label?: string;
  disabled?: boolean;
  checked?: boolean;
  danger?: boolean;
  dotColor?: string | null;
  onSelect?: () => void;
  items?: NativeMenuActionInput[];
}

export function showNativeContextMenu(items: readonly NativeMenuActionInput[]): boolean {
  const wv = window.chrome?.webview;
  if (!wv?.postMessage) return false;
  ensureListener();

  const requestId = `nm_${Date.now()}_${++seq}`;
  const handlers = new Map<string, () => void>();
  let itemSeq = 0;

  const convert = (list: readonly NativeMenuActionInput[]): NativeMenuItemSpec[] => {
    const out: NativeMenuItemSpec[] = [];
    for (const item of list) {
      if (item.type === 'separator') {
        if (out.length === 0 || out[out.length - 1].kind === 'separator') continue;
        out.push({ kind: 'separator' });
        continue;
      }
      if (item.type === 'submenu') {
        const children = convert(item.items || []);
        if (children.length === 0) continue;
        out.push({
          kind: 'submenu',
          label: item.label || '',
          enabled: !item.disabled,
          children
        });
        continue;
      }
      const id = `i_${++itemSeq}`;
      if (item.onSelect) handlers.set(id, item.onSelect);
      out.push({
        id,
        kind: 'action',
        label: item.label || '',
        enabled: !item.disabled,
        checked: !!item.checked,
        danger: !!item.danger,
        dotColor: item.dotColor || null
      });
    }
    while (out.length > 0 && out[out.length - 1].kind === 'separator') {
      out.pop();
    }
    return out;
  };

  const specs = convert(items);
  if (specs.length === 0) return false;

  pending.set(requestId, { handlers });
  try {
    wv.postMessage(JSON.stringify({
      type: 'showNativeContextMenu',
      requestId,
      items: specs
    }));
    return true;
  } catch {
    pending.delete(requestId);
    return false;
  }
}
