function normalizeItems(items) {
    const result = [];
    for (const item of items) {
        if (item.type === 'separator') {
            if (result.length === 0 || result[result.length - 1].type === 'separator')
                continue;
            result.push(item);
            continue;
        }
        if (item.type === 'submenu') {
            const children = normalizeItems(item.items);
            if (children.length === 0)
                continue;
            result.push({ type: 'submenu', id: item.id, label: item.label, items: children });
            continue;
        }
        if (item.type === 'checkbox-group') {
            if (item.items.length === 0)
                continue;
            result.push(item);
            continue;
        }
        result.push(item);
    }
    while (result.length > 0 && result[result.length - 1].type === 'separator') {
        result.pop();
    }
    return result;
}
export class ContextMenuManager {
    zIndex;
    menuClassName;
    doc;
    win;
    onBeforeShowCb;
    menuEl = null;
    unbindFn = null;
    swallowTimer = 0;
    swallowClickHandler = null;
    constructor(options = {}) {
        this.zIndex = options.zIndex ?? 300;
        this.menuClassName = options.menuClassName ?? 'image-menu';
        this.doc = options.doc ?? (typeof document !== 'undefined' ? document : null);
        this.win = options.win ?? (typeof window !== 'undefined' ? window : null);
        this.onBeforeShowCb = options.onBeforeShow ?? null;
    }
    setOnBeforeShow(cb) {
        this.onBeforeShowCb = cb;
    }
    isOpen() {
        return !!(this.menuEl && !this.menuEl.hidden);
    }
    hide() {
        if (!this.menuEl || this.menuEl.hidden)
            return;
        this.menuEl.hidden = true;
        this.menuEl.innerHTML = '';
        this.menuEl.className = this.menuClassName;
    }
    show(x, y, items, options = {}) {
        const doc = this.doc;
        const win = this.win;
        if (!doc || !win)
            return;
        this.hide();
        this.onBeforeShowCb?.();
        const normalized = normalizeItems(items);
        if (normalized.length === 0)
            return;
        const menu = this.ensureElement(doc);
        menu.className = options.className
            ? `${this.menuClassName} ${options.className}`
            : this.menuClassName;
        menu.style.zIndex = String(this.zIndex);
        menu.innerHTML = '';
        this.renderItems(doc, menu, normalized);
        menu.hidden = false;
        menu.style.left = '0px';
        menu.style.top = '0px';
        const rect = menu.getBoundingClientRect();
        const left = Math.max(8, Math.min(x, win.innerWidth - rect.width - 8));
        const top = Math.max(8, Math.min(y, win.innerHeight - rect.height - 8));
        menu.style.left = `${left}px`;
        menu.style.top = `${top}px`;
        const placed = menu.getBoundingClientRect();
        const flip = placed.right + 200 > win.innerWidth;
        menu.querySelectorAll('.menu-sub-wrap').forEach((subWrap) => {
            subWrap.classList.toggle('flip-left', flip);
        });
    }
    bind() {
        if (this.unbindFn)
            return this.unbindFn;
        const doc = this.doc;
        const win = this.win;
        if (!doc || !win)
            return () => { };
        const onPointerDown = (event) => {
            if (!this.isOpen() || !this.menuEl)
                return;
            if (event.target instanceof Node && this.menuEl.contains(event.target))
                return;
            this.hide();
            if (event.button === 0) {
                this.armClickSwallow(doc, win);
            }
        };
        const onKeyDown = (event) => {
            if (!this.isOpen())
                return;
            if (event.key === 'Escape' && !event.isComposing) {
                event.preventDefault();
                event.stopPropagation();
                this.hide();
            }
        };
        const onWheel = (event) => {
            if (!this.isOpen() || !this.menuEl)
                return;
            if (event.target instanceof Node && this.menuEl.contains(event.target))
                return;
            this.hide();
        };
        const onBlur = () => {
            this.hide();
        };
        const onResize = () => {
            this.hide();
        };
        doc.addEventListener('pointerdown', onPointerDown, true);
        doc.addEventListener('keydown', onKeyDown, true);
        doc.addEventListener('wheel', onWheel, { capture: true, passive: true });
        win.addEventListener('blur', onBlur);
        win.addEventListener('resize', onResize);
        this.unbindFn = () => {
            doc.removeEventListener('pointerdown', onPointerDown, true);
            doc.removeEventListener('keydown', onKeyDown, true);
            doc.removeEventListener('wheel', onWheel, true);
            win.removeEventListener('blur', onBlur);
            win.removeEventListener('resize', onResize);
            this.clearClickSwallow(doc, win);
            this.unbindFn = null;
        };
        return this.unbindFn;
    }
    ensureElement(doc) {
        if (this.menuEl)
            return this.menuEl;
        const el = doc.createElement('div');
        el.className = this.menuClassName;
        el.setAttribute('role', 'menu');
        el.hidden = true;
        el.addEventListener('pointerdown', (event) => {
            event.preventDefault();
        });
        el.addEventListener('contextmenu', (event) => {
            event.preventDefault();
            event.stopPropagation();
        });
        doc.body.appendChild(el);
        this.menuEl = el;
        return el;
    }
    renderItems(doc, container, items) {
        for (const item of items) {
            if (item.type === 'separator') {
                const sep = doc.createElement('div');
                sep.className = 'menu-sep';
                sep.setAttribute('role', 'separator');
                container.appendChild(sep);
                continue;
            }
            if (item.type === 'submenu') {
                container.appendChild(this.buildSubmenu(doc, item));
                continue;
            }
            if (item.type === 'toggle' || item.type === 'radio') {
                container.appendChild(this.buildRadioOrToggleButton(doc, item));
                continue;
            }
            if (item.type === 'checkbox-group') {
                container.appendChild(this.buildCheckboxGroup(doc, item));
                continue;
            }
            container.appendChild(this.buildActionButton(doc, item));
        }
    }
    buildRadioOrToggleButton(doc, item) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.className = item.checked ? 'menu-radio-item checked' : 'menu-radio-item';
        btn.setAttribute('role', item.type === 'radio' ? 'menuitemradio' : 'menuitemcheckbox');
        btn.setAttribute('aria-checked', item.checked ? 'true' : 'false');
        if (item.disabled)
            btn.disabled = true;
        const dot = doc.createElement('span');
        dot.className = 'menu-radio-dot';
        dot.setAttribute('aria-hidden', 'true');
        const text = doc.createElement('span');
        text.className = 'menu-check-text';
        text.textContent = item.label;
        btn.appendChild(dot);
        btn.appendChild(text);
        btn.addEventListener('click', (event) => {
            event.stopPropagation();
            if (item.disabled)
                return;
            if (item.closeOnSelect !== false) {
                this.hide();
            }
            void item.onSelect();
        });
        return btn;
    }
    buildCheckboxGroup(doc, group) {
        const wrap = doc.createElement('div');
        wrap.className = group.scrollable !== false ? 'menu-tags' : 'menu-checkbox-group';
        if (group.label) {
            const label = doc.createElement('div');
            label.className = 'menu-label';
            label.textContent = group.label;
            wrap.appendChild(label);
        }
        for (const option of group.items) {
            const btn = doc.createElement('button');
            btn.type = 'button';
            btn.className = option.state !== 'none' ? 'menu-check-item checked' : 'menu-check-item';
            btn.setAttribute('role', 'menuitemcheckbox');
            btn.setAttribute('aria-checked', option.state === 'all' ? 'true' : (option.state === 'some' ? 'mixed' : 'false'));
            if (option.disabled)
                btn.disabled = true;
            const check = doc.createElement('span');
            check.className = 'menu-check';
            check.textContent = option.state === 'all' ? '✓' : (option.state === 'some' ? '–' : '');
            const text = doc.createElement('span');
            text.className = 'menu-check-text';
            text.textContent = option.label;
            btn.appendChild(check);
            btn.appendChild(text);
            btn.addEventListener('click', (event) => {
                event.stopPropagation();
                if (option.disabled)
                    return;
                if (option.closeOnSelect === true) {
                    this.hide();
                }
                void option.onSelect();
            });
            wrap.appendChild(btn);
        }
        return wrap;
    }
    buildActionButton(doc, item) {
        const btn = doc.createElement('button');
        btn.type = 'button';
        btn.setAttribute('role', item.role ?? (item.checked !== undefined ? 'menuitemcheckbox' : 'menuitem'));
        if (item.disabled)
            btn.disabled = true;
        if (item.danger)
            btn.classList.add('danger');
        if (item.checked !== undefined) {
            btn.classList.add('menu-radio-item');
            if (item.checked)
                btn.classList.add('checked');
            btn.setAttribute('aria-checked', item.checked ? 'true' : 'false');
            const dot = doc.createElement('span');
            dot.className = 'menu-radio-dot';
            dot.setAttribute('aria-hidden', 'true');
            const text = doc.createElement('span');
            text.className = 'menu-check-text';
            text.textContent = item.label;
            btn.appendChild(dot);
            btn.appendChild(text);
        }
        else {
            btn.textContent = item.label;
        }
        btn.addEventListener('click', (event) => {
            event.stopPropagation();
            if (item.disabled)
                return;
            if (item.closeOnSelect !== false) {
                this.hide();
            }
            void item.onSelect();
        });
        return btn;
    }
    buildSubmenu(doc, item) {
        const wrap = doc.createElement('div');
        wrap.className = 'menu-sub-wrap';
        const trigger = doc.createElement('button');
        trigger.type = 'button';
        trigger.className = 'menu-sub-trigger';
        trigger.setAttribute('role', 'menuitem');
        trigger.setAttribute('aria-haspopup', 'menu');
        const labelSpan = doc.createElement('span');
        labelSpan.textContent = item.label;
        const arrowSpan = doc.createElement('span');
        arrowSpan.className = 'menu-sub-arrow';
        arrowSpan.setAttribute('aria-hidden', 'true');
        arrowSpan.textContent = '▸';
        trigger.appendChild(labelSpan);
        trigger.appendChild(arrowSpan);
        trigger.addEventListener('click', (event) => {
            event.stopPropagation();
            wrap.classList.toggle('open');
        });
        const panel = doc.createElement('div');
        panel.className = `${this.menuClassName} menu-sub-panel`;
        panel.setAttribute('role', 'menu');
        this.renderItems(doc, panel, item.items);
        wrap.appendChild(trigger);
        wrap.appendChild(panel);
        return wrap;
    }
    armClickSwallow(doc, win) {
        this.clearClickSwallow(doc, win);
        const handler = (event) => {
            event.preventDefault();
            event.stopPropagation();
            this.clearClickSwallow(doc, win);
        };
        this.swallowClickHandler = handler;
        doc.addEventListener('click', handler, true);
        this.swallowTimer = win.setTimeout(() => {
            this.clearClickSwallow(doc, win);
        }, 300);
    }
    clearClickSwallow(doc, win) {
        if (this.swallowTimer) {
            win.clearTimeout(this.swallowTimer);
            this.swallowTimer = 0;
        }
        if (this.swallowClickHandler) {
            doc.removeEventListener('click', this.swallowClickHandler, true);
            this.swallowClickHandler = null;
        }
    }
}
