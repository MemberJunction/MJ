/**
 * @fileoverview Compiler module exports
 * @module @memberjunction/react-runtime/compiler
 */

export { ComponentCompiler, UTILITY_MODULE_MARKER } from './component-compiler';
export {
  DEFAULT_PRESETS,
  TSX_BABEL_PRESET,
  TS_BABEL_PRESET,
  DEFAULT_PLUGINS,
  PRODUCTION_CONFIG,
  DEVELOPMENT_CONFIG,
  BabelPresetRegistry,
  ResolveBabelPresetsForLanguage,
  ResolveBabelFilename,
  ResolveSpecCodeLanguage,
  GetBabelConfig, getBabelConfig,
  ValidateBabelPresets, validateBabelPresets,
  GetJSXConfig, getJSXConfig
} from './babel-config';