export const DEFAULT_DICT_CONFIG = {
    showReading: true,
    showPos: true,
    showZh: true,
    showEn: true,
    showExamples: true,
    showExampleZh: true,
    showJlpt: true,
    showRuby: true,
    showEtymology: true,
    showRefs: true,
    showBadges: true,
    showNotes: true,
    showForms: true,
    maxMeanings: 8,
    maxExamples: 4
};
const BOOL_KEYS = [
    'showReading',
    'showPos',
    'showZh',
    'showEn',
    'showExamples',
    'showExampleZh',
    'showJlpt',
    'showRuby',
    'showEtymology',
    'showRefs',
    'showBadges',
    'showNotes',
    'showForms'
];
export function resolveDictConfig(raw) {
    const cfg = { ...DEFAULT_DICT_CONFIG };
    if (!raw || typeof raw !== 'object')
        return cfg;
    for (const key of BOOL_KEYS) {
        if (typeof raw[key] === 'boolean') {
            cfg[key] = raw[key];
        }
    }
    if (typeof raw.maxMeanings === 'number' && Number.isFinite(raw.maxMeanings)) {
        cfg.maxMeanings = Math.max(0, Math.min(32, Math.round(raw.maxMeanings)));
    }
    if (typeof raw.maxExamples === 'number' && Number.isFinite(raw.maxExamples)) {
        cfg.maxExamples = Math.max(0, Math.min(20, Math.round(raw.maxExamples)));
    }
    return cfg;
}
export function normalizeDictConfigs(raw) {
    const result = {};
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
        return result;
    for (const [id, value] of Object.entries(raw)) {
        const cleanId = id.trim();
        if (!cleanId || !value || typeof value !== 'object' || Array.isArray(value))
            continue;
        const partial = {};
        const src = value;
        for (const key of BOOL_KEYS) {
            if (typeof src[key] === 'boolean') {
                partial[key] = src[key];
            }
        }
        if (typeof src.maxMeanings === 'number' && Number.isFinite(src.maxMeanings)) {
            partial.maxMeanings = Math.max(0, Math.min(32, Math.round(src.maxMeanings)));
        }
        if (typeof src.maxExamples === 'number' && Number.isFinite(src.maxExamples)) {
            partial.maxExamples = Math.max(0, Math.min(20, Math.round(src.maxExamples)));
        }
        if (Object.keys(partial).length > 0) {
            result[cleanId] = partial;
        }
    }
    return result;
}
export function getConfigFieldsForDict(capabilities, format) {
    const caps = new Set((capabilities || []).map((c) => c.toLowerCase()));
    const fields = [
        { key: 'showReading', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowReading' },
        { key: 'showPos', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowPos' }
    ];
    if (caps.has('zh')) {
        fields.push({ key: 'showZh', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowZh' });
    }
    if (caps.has('en')) {
        fields.push({ key: 'showEn', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowEn' });
    }
    if (caps.has('jlpt')) {
        fields.push({ key: 'showJlpt', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowJlpt' });
    }
    if (caps.has('examples')) {
        fields.push({ key: 'showExamples', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowExamples' });
    }
    if (caps.has('examplezh')) {
        fields.push({ key: 'showExampleZh', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowExampleZh' });
    }
    if (caps.has('ruby')) {
        fields.push({ key: 'showRuby', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowRuby' });
    }
    if (caps.has('etymology')) {
        fields.push({ key: 'showEtymology', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowEtymology' });
    }
    if (caps.has('refs')) {
        fields.push({ key: 'showRefs', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowRefs' });
    }
    if (caps.has('notes')) {
        fields.push({ key: 'showNotes', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowNotes' });
    }
    if (caps.has('forms')) {
        fields.push({ key: 'showForms', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowForms' });
    }
    if (caps.has('badges')) {
        fields.push({ key: 'showBadges', kind: 'boolean', i18nKey: 'lyrics.dictCfgShowBadges' });
    }
    fields.push({
        key: 'maxMeanings',
        kind: 'number',
        i18nKey: 'lyrics.dictCfgMaxMeanings',
        min: 0,
        max: 32
    });
    if (format === 'jmdict-cn' || caps.has('examplezh')) {
        fields.push({
            key: 'maxExamples',
            kind: 'number',
            i18nKey: 'lyrics.dictCfgMaxExamples',
            min: 0,
            max: 20
        });
    }
    return fields;
}
