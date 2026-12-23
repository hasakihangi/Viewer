export type I18nVars = Record<string, string | number | boolean | null | undefined>;
export interface I18nPackSnapshot {
    lang: string;
    fallbackLang?: string;
    languages?: string[];
    strings?: Record<string, string>;
    svgs?: Record<string, string>;
    imgs?: Record<string, string>;
}
export type I18nDisposer = () => void;
