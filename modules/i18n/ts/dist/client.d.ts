import type { I18nPackSnapshot, I18nVars } from './types.js';
export declare class I18nClient {
    private _lang;
    private _fallbackLang;
    private _languages;
    private _strings;
    private _svgs;
    private _imgs;
    currentLang(): string;
    fallbackLang(): string;
    languages(): readonly string[];
    loadPack(pack: Partial<I18nPackSnapshot> | null | undefined): void;
    t(id: string, vars?: I18nVars): string;
    hasString(id: string): boolean;
    svg(id: string): string;
    hasSvg(id: string): boolean;
    img(id: string): string;
    hasImage(id: string): boolean;
    applyDom(root?: ParentNode): void;
    mountSvg(container: Element, id: string): boolean;
}
