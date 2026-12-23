import type { DictConfigFieldSpec, DictDisplayConfig, DictDisplayConfigMap } from './types.js';
export declare const DEFAULT_DICT_CONFIG: DictDisplayConfig;
export declare function resolveDictConfig(raw?: Partial<DictDisplayConfig> | null): DictDisplayConfig;
export declare function normalizeDictConfigs(raw: unknown): DictDisplayConfigMap;
export declare function getConfigFieldsForDict(capabilities?: readonly string[] | null, format?: string): DictConfigFieldSpec[];
