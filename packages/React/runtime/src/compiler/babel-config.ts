/**
 * @fileoverview Babel configuration for React component compilation.
 * Provides default presets and plugins for transforming JSX, TSX, and modern JavaScript.
 * @module @memberjunction/react-runtime/compiler
 */

import {
  IsComponentLanguage,
  ResolveComponentLanguage,
  type ComponentLanguage,
  type ComponentLanguageSpecProjection,
} from '@memberjunction/interactive-component-types';
import type { BabelPluginConfig, BabelPresetConfig } from '../types';

/**
 * Default Babel presets for React compilation
 */
export const DEFAULT_PRESETS: BabelPresetConfig[] = [
  'react', // Transforms JSX
];

/**
 * Babel TypeScript preset configured for TSX components (`isTSX: true, allExtensions: true`).
 * Strips erasable TypeScript syntax cleanly while preserving JSX for the `react` preset.
 */
export const TSX_BABEL_PRESET: BabelPresetConfig = [
  'typescript',
  { isTSX: true, allExtensions: true },
];

/**
 * Babel TypeScript preset configured for pure-TS utility modules (`isTSX: false, allExtensions: true`).
 * Strips TypeScript syntax cleanly without invoking any JSX/React transform.
 */
export const TS_BABEL_PRESET: BabelPresetConfig = [
  'typescript',
  { isTSX: false, allExtensions: true },
];

/**
 * Default Babel plugins for enhanced functionality
 */
export const DEFAULT_PLUGINS: BabelPluginConfig[] = [
  // Add plugins as needed for specific transformations
  // e.g., 'transform-class-properties', 'transform-optional-chaining'
];

/**
 * Minimal structural view of a Babel standalone instance required for preset validation.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface BabelPresetRegistry {
  availablePresets?: Record<string, object | ((...args: never[]) => object)>;
}

function isTypeScriptPresetEntry(entry: BabelPresetConfig): boolean {
  if (typeof entry === 'string') {
    return entry === 'typescript';
  }
  return Array.isArray(entry) && entry[0] === 'typescript';
}

function isReactPresetEntry(entry: BabelPresetConfig): boolean {
  if (typeof entry === 'string') {
    return entry === 'react';
  }
  return Array.isArray(entry) && entry[0] === 'react';
}

/**
 * Resolves the Babel presets for the given `ComponentLanguage`.
 * - For `'jsx'` or omitted language: returns `basePresets` unchanged (Gate G9 bit-for-bit parity).
 * - For `'tsx'`: ensures `TSX_BABEL_PRESET` is included after `'react'`.
 * - For `'ts'`: removes any `'react'` JSX preset and ensures `TS_BABEL_PRESET` (`isTSX: false`) is used.
 */
export function ResolveBabelPresetsForLanguage(
  language?: ComponentLanguage,
  basePresets: readonly BabelPresetConfig[] = DEFAULT_PRESETS,
): BabelPresetConfig[] {
  if (language === 'ts') {
    const nonReactPresets = basePresets.filter((entry) => !isReactPresetEntry(entry) && !isTypeScriptPresetEntry(entry));
    return [...nonReactPresets, TS_BABEL_PRESET];
  }
  if (language !== 'tsx') {
    return [...basePresets];
  }
  const hasTypeScript = basePresets.some(isTypeScriptPresetEntry);
  if (hasTypeScript) {
    return [...basePresets];
  }
  return [...basePresets, TSX_BABEL_PRESET];
}

/**
 * Resolves the virtual filename handed to Babel for the given `ComponentLanguage`.
 */
export function ResolveBabelFilename(componentName: string, language?: ComponentLanguage): string {
  if (language === 'tsx') {
    return `${componentName}.tsx`;
  }
  if (language === 'ts') {
    return `${componentName}.ts`;
  }
  return `${componentName}.jsx`;
}

/**
 * Resolves effective `ComponentLanguage` from a `ComponentSpec` (supporting both
 * `spec.language` and optional `spec.codeLanguage` alias).
 */
export function ResolveSpecCodeLanguage(spec: ComponentLanguageSpecProjection | object | null | undefined): ComponentLanguage {
  if (!spec || typeof spec !== 'object') {
    return 'jsx';
  }
  const codeLang = Reflect.get(spec, 'codeLanguage');
  if (IsComponentLanguage(codeLang)) {
    return codeLang;
  }
  return ResolveComponentLanguage(spec as ComponentLanguageSpecProjection);
}

/**
 * Production-specific Babel configuration
 */
export const PRODUCTION_CONFIG = {
  presets: DEFAULT_PRESETS,
  plugins: [
    ...DEFAULT_PLUGINS,
    // Production optimizations could go here
  ],
  minified: true,
  comments: false
};

/**
 * Development-specific Babel configuration
 */
export const DEVELOPMENT_CONFIG = {
  presets: DEFAULT_PRESETS,
  plugins: [
    ...DEFAULT_PLUGINS,
    // Development helpers could go here
  ],
  sourceMaps: 'inline',
  minified: false,
  comments: true
};

/**
 * Get Babel configuration based on environment
 * @param production - Whether to use production configuration
 * @returns Babel configuration object
 */
export function GetBabelConfig(production: boolean = false) {
  return production ? PRODUCTION_CONFIG : DEVELOPMENT_CONFIG;
}

/** @deprecated Use {@link GetBabelConfig}. */
export function getBabelConfig(production: boolean = false) {
  return GetBabelConfig(production);
}

/**
 * Validates that required Babel presets are available
 * @param babel - Babel instance to check
 * @param language - Optional target language (`'tsx'` additionally checks for `'typescript'`)
 * @returns true if all required presets are available
 */
export function ValidateBabelPresets(babel: BabelPresetRegistry | null | undefined, language?: ComponentLanguage): boolean {
  if (!babel || !babel.availablePresets) {
    return false;
  }

  if (language === 'ts') {
    return 'typescript' in babel.availablePresets;
  }

  const hasReact = 'react' in babel.availablePresets;
  if (!hasReact) {
    return false;
  }
  if (language === 'tsx') {
    return 'typescript' in babel.availablePresets;
  }
  return true;
}

/** @deprecated Use {@link ValidateBabelPresets}. */
export function validateBabelPresets(babel: BabelPresetRegistry | null | undefined, language?: ComponentLanguage): boolean {
  return ValidateBabelPresets(babel, language);
}

/**
 * Common JSX pragma options for different React versions
 */
export const JSX_PRAGMAS = {
  classic: {
    pragma: 'React.createElement',
    pragmaFrag: 'React.Fragment'
  },
  automatic: {
    runtime: 'automatic',
    importSource: 'react'
  }
};

/**
 * Get appropriate JSX configuration based on React version
 * @param reactVersion - React version (e.g., "18.2.0")
 * @returns JSX configuration options
 */
export function GetJSXConfig(reactVersion?: string) {
  // React 17+ supports the new JSX transform
  if (reactVersion && parseInt(reactVersion.split('.')[0]) >= 17) {
    return JSX_PRAGMAS.automatic;
  }
  return JSX_PRAGMAS.classic;
}

/** @deprecated Use {@link GetJSXConfig}. */
export function getJSXConfig(reactVersion?: string) {
  return GetJSXConfig(reactVersion);
}