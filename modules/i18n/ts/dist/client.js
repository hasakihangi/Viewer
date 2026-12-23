export class I18nClient {
    _lang = 'zh-CN';
    _fallbackLang = 'zh-CN';
    _languages = ['zh-CN'];
    _strings = {};
    _svgs = {};
    _imgs = {};
    currentLang() {
        return this._lang;
    }
    fallbackLang() {
        return this._fallbackLang;
    }
    languages() {
        return this._languages;
    }
    loadPack(pack) {
        const data = pack || {};
        this._lang = data.lang || 'zh-CN';
        this._fallbackLang = data.fallbackLang || 'zh-CN';
        this._languages = Array.isArray(data.languages) && data.languages.length > 0
            ? [...data.languages]
            : [this._lang];
        this._strings = data.strings ? { ...data.strings } : {};
        this._svgs = data.svgs ? { ...data.svgs } : {};
        this._imgs = data.imgs ? { ...data.imgs } : {};
        if (typeof document !== 'undefined' && document.documentElement) {
            document.documentElement.lang = this._lang;
        }
    }
    t(id, vars) {
        let s = this._strings[id] ?? id;
        if (vars) {
            for (const k in vars) {
                if (Object.prototype.hasOwnProperty.call(vars, k)) {
                    s = s.split('{' + k + '}').join(String(vars[k] ?? ''));
                }
            }
        }
        return s;
    }
    hasString(id) {
        return Object.prototype.hasOwnProperty.call(this._strings, id);
    }
    svg(id) {
        return this._svgs[id] ?? '';
    }
    hasSvg(id) {
        return Object.prototype.hasOwnProperty.call(this._svgs, id);
    }
    img(id) {
        return this._imgs[id] ?? '';
    }
    hasImage(id) {
        return Object.prototype.hasOwnProperty.call(this._imgs, id);
    }
    applyDom(root = document) {
        for (const el of root.querySelectorAll('[data-i18n]')) {
            const id = el.dataset.i18n;
            if (id)
                el.textContent = this.t(id);
        }
        for (const el of root.querySelectorAll('[data-i18n-title]')) {
            const id = el.dataset.i18nTitle;
            if (id)
                el.title = this.t(id);
        }
        for (const el of root.querySelectorAll('[data-i18n-aria]')) {
            const id = el.dataset.i18nAria;
            if (id)
                el.setAttribute('aria-label', this.t(id));
        }
        for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
            const id = el.dataset.i18nPlaceholder;
            if (id)
                el.placeholder = this.t(id);
        }
        for (const el of root.querySelectorAll('[data-i18n-svg]')) {
            const id = el.dataset.i18nSvg;
            if (!id)
                continue;
            this.mountSvg(el, id);
        }
        for (const el of root.querySelectorAll('[data-i18n-img]')) {
            const id = el.dataset.i18nImg;
            if (!id)
                continue;
            const url = this.img(id);
            if (url) {
                el.src = url;
            }
            else {
                el.removeAttribute('src');
            }
        }
    }
    mountSvg(container, id) {
        const markup = this.svg(id);
        if (!markup) {
            container.replaceChildren();
            return false;
        }
        const parser = new DOMParser();
        const doc = parser.parseFromString(markup, 'image/svg+xml');
        const svgEl = doc.documentElement;
        if (!svgEl || svgEl.tagName.toLowerCase() !== 'svg' || doc.querySelector('parsererror')) {
            container.replaceChildren();
            return false;
        }
        if (!svgEl.hasAttribute('aria-hidden')) {
            svgEl.setAttribute('aria-hidden', 'true');
        }
        const imported = document.importNode(svgEl, true);
        container.replaceChildren(imported);
        return true;
    }
}
