export type DictCapability = 'pos' | 'zh' | 'en' | 'examples' | 'exampleZh' | 'jlpt' | 'ruby' | 'etymology' | 'refs' | 'badges' | 'notes' | 'forms';
export interface DictDisplayConfig {
    showReading: boolean;
    showPos: boolean;
    showZh: boolean;
    showEn: boolean;
    showExamples: boolean;
    showExampleZh: boolean;
    showJlpt: boolean;
    showRuby: boolean;
    showEtymology: boolean;
    showRefs: boolean;
    showBadges: boolean;
    showNotes: boolean;
    showForms: boolean;
    maxMeanings: number;
    maxExamples: number;
}
export type DictDisplayConfigMap = Record<string, Partial<DictDisplayConfig>>;
export interface DictInfo {
    id: string;
    name: string;
    enabled: boolean;
    format?: string;
    capabilities?: string[];
    entryCount?: number;
}
export interface DictGlossEntry {
    expression?: string;
    reading?: string;
    partOfSpeech?: string;
    meanings?: string[];
    extraJson?: string | null;
}
export interface DictGlossGroup {
    id?: string;
    name?: string;
    format?: string;
    entries?: DictGlossEntry[];
}
export interface DictWordDetail {
    surface?: string;
    baseForm?: string;
    reading?: string;
    groups?: DictGlossGroup[];
}
export interface JmDictCnSenseZh {
    glosses?: string[];
    context?: string;
}
export interface JmDictCnSenseEn {
    pos?: string[];
    glosses?: string[];
}
export interface JmDictCnExample {
    jp?: string;
    zh?: string;
    level?: string;
}
export interface JmDictCnExtra {
    kind: 'jmdict-cn';
    jlpt?: string;
    zh?: JmDictCnSenseZh[];
    en?: JmDictCnSenseEn[];
    examples?: JmDictCnExample[];
}
export type YomitanNode = string | YomitanNode[] | {
    tag?: string;
    role?: string;
    lang?: string;
    va?: string;
    ta?: string;
    b?: boolean;
    i?: boolean;
    content?: YomitanNode;
};
export interface YomitanExtra {
    kind: 'yomitan';
    items?: YomitanNode[];
}
export type DictEntryExtra = JmDictCnExtra | YomitanExtra;
export type DictConfigFieldKind = 'boolean' | 'number';
export interface DictConfigFieldSpec {
    key: keyof DictDisplayConfig;
    kind: DictConfigFieldKind;
    i18nKey: string;
    min?: number;
    max?: number;
}
