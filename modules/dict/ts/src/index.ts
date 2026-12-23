export type {
  DictCapability,
  DictConfigFieldKind,
  DictConfigFieldSpec,
  DictDisplayConfig,
  DictDisplayConfigMap,
  DictEntryExtra,
  DictGlossEntry,
  DictGlossGroup,
  DictInfo,
  DictWordDetail,
  JmDictCnExample,
  JmDictCnExtra,
  JmDictCnSenseEn,
  JmDictCnSenseZh,
  YomitanExtra,
  YomitanNode
} from './types.js';

export {
  DEFAULT_DICT_CONFIG,
  getConfigFieldsForDict,
  normalizeDictConfigs,
  resolveDictConfig
} from './config.js';

export {
  formatMeaningHtml,
  renderGlossEntryHtml,
  renderGlossGroupHtml,
  splitStructuredMeaningLines
} from './renderer.js';
