import type { DictDisplayConfig, DictGlossEntry, DictGlossGroup } from './types.js';
export declare function splitStructuredMeaningLines(raw: string): string[];
export declare function formatMeaningHtml(raw: string, config?: Partial<DictDisplayConfig>): string;
export declare function renderGlossEntryHtml(entry: DictGlossEntry, config?: Partial<DictDisplayConfig>): string;
export declare function renderGlossGroupHtml(group: DictGlossGroup, config?: Partial<DictDisplayConfig>): string;
