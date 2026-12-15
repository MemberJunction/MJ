/**
 * @fileoverview Core type definitions for the MemberJunction React Runtime.
 * These types are platform-agnostic and can be used in any JavaScript environment.
 * @module @memberjunction/react-runtime/types
 */

import { UserInfo } from '@memberjunction/core';
import { MJComponentLibraryEntity } from '@memberjunction/core-entities';
import {
  ComponentLanguage,
  ComponentLibraryDependency,
  ComponentStyles,
  ComponentObject,
  JsonPrimitive,
} from '@memberjunction/interactive-component-types';

/**
 * Babel preset descriptor: either a preset name string (`'react'`) or a
 * `[presetName, options]` tuple (`['typescript', { isTSX: true, allExtensions: true }]`).
 */
export type BabelPresetConfig = string | [string, Record<string, JsonPrimitive>];

/**
 * Babel plugin descriptor: either a plugin name string or a `[pluginName, options]` tuple.
 */
export type BabelPluginConfig = string | [string, Record<string, JsonPrimitive>];

/**
 * Represents a compiled React component with its metadata
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CompiledComponent {
  /** Factory function that creates a ComponentObject when called with context */
  factory: (context: RuntimeContext, styles?: ComponentStyles, components?: Record<string, any>) => ComponentObject;
  /** Unique identifier for the component */
  id: string;
  /** Original component name */
  name: string;
  /** Compilation timestamp */
  compiledAt: Date;
  /** Any compilation warnings */
  warnings?: string[];
  /** Babel-generated sourcemap (raw V3 SourceMap object) when sourceMaps is enabled */
  sourceMap?: any;
}

/**
 * Options for compiling a React component
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface CompileOptions {
  /** Component name for identification */
  componentName: string;
  /** Raw component code to compile */
  componentCode: string;
  /** Optional styles to inject */
  styles?: ComponentStyles;
  /** Source language (`'jsx'`, `'tsx'`, or `'ts'`); omitted defaults to `'jsx'` (Gate G9). */
  codeLanguage?: ComponentLanguage;
  /** Whether to use production mode optimizations */
  production?: boolean;
  /** Custom Babel plugins to use */
  babelPlugins?: BabelPluginConfig[];
  /** Custom Babel presets to use */
  babelPresets?: BabelPresetConfig[];

  /** Library dependencies that the component requires */
  libraries?: ComponentLibraryDependency[];
  
  /** Child component or utility dependencies that the component requires */
  dependencies?: Array<{ name: string; code?: string; language?: ComponentLanguage; type?: string }>;

  /**
   * Required, metadata for all possible libraries allowed by the system
   */
  allLibraries: MJComponentLibraryEntity[];
}


/**
 * Registry entry for a compiled component
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RegistryEntry {
  /** The compiled component object with all methods */
  component: ComponentObject;
  /** Component metadata */
  metadata: ComponentMetadata;
  /** Last access time for LRU cache */
  lastAccessed: Date;
  /** Reference count for cleanup */
  refCount: number;
}

/**
 * Metadata about a registered component
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ComponentMetadata {
  /** Unique component identifier */
  id: string;
  /** Component name */
  name: string;
  /** Component version */
  version: string;
  /** Namespace for organization */
  namespace: string;
  /** Registration timestamp */
  registeredAt: Date;
  /** Optional tags for categorization */
  tags?: string[];
}

/**
 * Error information from component execution
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ComponentError {
  /** Error message */
  message: string;
  /** Error stack trace */
  stack?: string;
  /** Component name where error occurred */
  componentName: string;
  /** Error phase (compilation, render, etc.) */
  phase: 'compilation' | 'registration' | 'render' | 'runtime';
  /** Additional error details */
  details?: any;
}

/**
 * Props passed to React components
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ComponentProps {
  /** Data object for the component */
  data: any;
  /** User-managed state */
  userState: any;
  /** Utility functions available to the component */
  utilities: any;
  /** Callback functions */
  callbacks: any;
  /** Child components available for use */
  components?: Record<string, any>;
  /** Component styles */
  styles?: ComponentStyles;
  /** Standard state change handler for controlled components */
  onStateChanged?: (stateUpdate: Record<string, any>) => void;
}

/**
 * Configuration for the component compiler
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CompilerConfig {
  /** Babel configuration */
  babel: {
    /** Presets to use */
    presets: BabelPresetConfig[];
    /** Plugins to use */
    plugins: BabelPluginConfig[];
  };
  /** Whether to minify output */
  minify: boolean;
  /** Source map generation */
  sourceMaps: boolean;
  /** Cache compiled components */
  cache: boolean;
  /** Maximum cache size */
  maxCacheSize: number;
  /** Enable debug logging */
  debug?: boolean;
}

/**
 * Configuration for the component registry
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RegistryConfig {
  /** Maximum number of components to keep in memory */
  maxComponents: number;
  /** Time in ms before removing unused components */
  cleanupInterval: number;
  /** Whether to use LRU eviction */
  useLRU: boolean;
  /** Namespace isolation */
  enableNamespaces: boolean;
  /** Enable debug logging */
  debug?: boolean;
}

/**
 * Result of a compilation operation
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CompilationResult {
  /** Whether compilation succeeded */
  success: boolean;
  /** The compiled component if successful */
  component?: CompiledComponent;
  /** Error information if failed */
  error?: ComponentError;
  /** Compilation duration in ms */
  duration: number;
  /** Size of compiled code in bytes */
  size?: number;
  /** Libraries loaded during compilation */
  loadedLibraries?: Map<string, any>;
}

/**
 * Runtime context for component execution
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface RuntimeContext {
  /** React library reference */
  React: any;
  /** ReactDOM library reference */
  ReactDOM?: any;
  /** Additional libraries available */
  libraries?: Record<string, any>;
  /** Global utilities */
  utilities?: Record<string, any>;
}

/**
 * Component lifecycle events
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ComponentLifecycle {
  /** Called before component mounts */
  beforeMount?: () => void;
  /** Called after component mounts */
  afterMount?: () => void;
  /** Called before component updates */
  beforeUpdate?: (prevProps: any, nextProps: any) => void;
  /** Called after component updates */
  afterUpdate?: (prevProps: any, currentProps: any) => void;
  /** Called before component unmounts */
  beforeUnmount?: () => void;
}

/**
 * Options for creating an error boundary
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ErrorBoundaryOptions {
  /** Custom error handler */
  onError?: (error: Error, errorInfo: any) => void;
  /** Fallback UI to render on error */
  fallback?: any;
  /** Whether to log errors */
  logErrors?: boolean;
  /** Error recovery strategy */
  recovery?: 'retry' | 'reset' | 'none';
}

// Export library configuration types
export * from './library-config';

// Export dependency types
export * from './dependency-types';

// Re-export ComponentObject for convenience
export { ComponentObject } from '@memberjunction/interactive-component-types';