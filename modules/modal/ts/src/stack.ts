import type { ModalCloseReason, ModalEntry, ModalStackOptions } from './types.js';

export class ModalStack {
  private stack: ModalEntry[] = [];
  private readonly baseZIndex: number;
  private readonly zIndexStep: number;
  private readonly doc: Document | null;
  private unbindFn: (() => void) | null = null;

  constructor(options: ModalStackOptions = {}) {
    this.baseZIndex = options.baseZIndex ?? 100;
    this.zIndexStep = options.zIndexStep ?? 10;
    this.doc = options.doc ?? (typeof document !== 'undefined' ? document : null);
  }

  push(entry: ModalEntry): void {
    const existingIdx = this.stack.findIndex((item) => item.id === entry.id);
    if (existingIdx >= 0) {
      this.stack.splice(existingIdx, 1);
    }
    this.stack.push(entry);
    entry.element.hidden = false;
    this.syncZIndex();
  }

  pop(id?: string, reason: ModalCloseReason = 'programmatic'): boolean {
    if (this.stack.length === 0) return false;
    const target = id === undefined
      ? this.stack[this.stack.length - 1]
      : this.stack.find((item) => item.id === id);
    if (!target) return false;

    if (target.beforeClose?.(reason) === false) {
      return false;
    }

    const toRemoveIds = new Set<string>([target.id]);
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const item of this.stack) {
        if (item.parentId && toRemoveIds.has(item.parentId) && !toRemoveIds.has(item.id)) {
          toRemoveIds.add(item.id);
          expanded = true;
        }
      }
    }

    const descendants: ModalEntry[] = [];
    for (let i = this.stack.length - 1; i >= 0; i--) {
      const item = this.stack[i];
      if (item.id !== target.id && toRemoveIds.has(item.id)) {
        descendants.push(item);
      }
    }

    this.stack = this.stack.filter((item) => !toRemoveIds.has(item.id));
    for (const child of descendants) {
      child.element.hidden = true;
      child.element.style.zIndex = '';
    }
    target.element.hidden = true;
    target.element.style.zIndex = '';
    this.syncZIndex();

    for (const child of descendants) {
      child.onClose?.('parent');
    }
    target.onClose?.(reason);
    return true;
  }

  popAll(reason: ModalCloseReason = 'programmatic'): void {
    while (this.stack.length > 0) {
      const top = this.stack[this.stack.length - 1];
      if (!this.pop(top.id, reason)) break;
    }
  }

  isOpen(id: string): boolean {
    return this.stack.some((item) => item.id === id);
  }

  hasOpen(): boolean {
    return this.stack.length > 0;
  }

  top(): ModalEntry | undefined {
    return this.stack[this.stack.length - 1];
  }

  size(): number {
    return this.stack.length;
  }

  bind(): () => void {
    if (this.unbindFn) return this.unbindFn;
    const doc = this.doc;
    if (!doc) return () => {};

    const onKeyDown = (event: KeyboardEvent): void => {
      if (this.stack.length === 0) return;
      const top = this.stack[this.stack.length - 1];
      if (top.onKeyDown?.(event) === true) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (event.key === 'Escape' && !event.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        if (top.closeOnEscape !== false) {
          this.pop(top.id, 'escape');
        }
      }
    };

    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 || this.stack.length === 0) return;
      const top = this.stack[this.stack.length - 1];
      if (event.target === top.element && top.closeOnBackdrop !== false) {
        this.pop(top.id, 'backdrop');
      }
    };

    doc.addEventListener('keydown', onKeyDown, true);
    doc.addEventListener('pointerdown', onPointerDown);

    this.unbindFn = () => {
      doc.removeEventListener('keydown', onKeyDown, true);
      doc.removeEventListener('pointerdown', onPointerDown);
      this.unbindFn = null;
    };
    return this.unbindFn;
  }

  private syncZIndex(): void {
    for (let i = 0; i < this.stack.length; i++) {
      this.stack[i].element.style.zIndex = String(this.baseZIndex + i * this.zIndexStep);
    }
  }
}
