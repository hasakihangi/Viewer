export class ModalStack {
    stack = [];
    baseZIndex;
    zIndexStep;
    doc;
    unbindFn = null;
    constructor(options = {}) {
        this.baseZIndex = options.baseZIndex ?? 100;
        this.zIndexStep = options.zIndexStep ?? 10;
        this.doc = options.doc ?? (typeof document !== 'undefined' ? document : null);
    }
    push(entry) {
        const existingIdx = this.stack.findIndex((item) => item.id === entry.id);
        if (existingIdx >= 0) {
            this.stack.splice(existingIdx, 1);
        }
        this.stack.push(entry);
        entry.element.hidden = false;
        this.syncZIndex();
    }
    pop(id, reason = 'programmatic') {
        if (this.stack.length === 0)
            return false;
        const target = id === undefined
            ? this.stack[this.stack.length - 1]
            : this.stack.find((item) => item.id === id);
        if (!target)
            return false;
        if (target.beforeClose?.(reason) === false) {
            return false;
        }
        const toRemoveIds = new Set([target.id]);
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
        const descendants = [];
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
    popAll(reason = 'programmatic') {
        while (this.stack.length > 0) {
            const top = this.stack[this.stack.length - 1];
            if (!this.pop(top.id, reason))
                break;
        }
    }
    isOpen(id) {
        return this.stack.some((item) => item.id === id);
    }
    hasOpen() {
        return this.stack.length > 0;
    }
    top() {
        return this.stack[this.stack.length - 1];
    }
    size() {
        return this.stack.length;
    }
    bind() {
        if (this.unbindFn)
            return this.unbindFn;
        const doc = this.doc;
        if (!doc)
            return () => { };
        const onKeyDown = (event) => {
            if (this.stack.length === 0)
                return;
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
        const onPointerDown = (event) => {
            if (event.button !== 0 || this.stack.length === 0)
                return;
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
    syncZIndex() {
        for (let i = 0; i < this.stack.length; i++) {
            this.stack[i].element.style.zIndex = String(this.baseZIndex + i * this.zIndexStep);
        }
    }
}
