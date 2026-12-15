/**
 * Configuration for external libraries used in React components
 */

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ExternalLibraryConfig {
  /** Unique identifier for the library */
  id: string;
  
  /** Library name (e.g., 'lodash') */
  name: string;
  
  /** Display name for UI (e.g., 'Lodash') */
  displayName: string;
  
  /** Library category */
  category: 'core' | 'runtime' | 'ui' | 'charting' | 'utility';
  
  /** Global variable name when loaded (e.g., '_' for lodash) */
  globalVariable: string;
  
  /** Library version */
  version: string;
  
  /** CDN URL for the library JavaScript */
  cdnUrl: string;

  /** Fallback CDN URLs to try if the primary cdnUrl fails (tried in order) */
  fallbackCdnUrls?: string[];

  /** Optional CDN URL for library CSS */
  cdnCssUrl?: string;

  /** Optional Subresource Integrity hash (sha256-/sha384-/sha512-) for Gate G10 verification */
  integrity?: string;

  /** Optional crossorigin mode required when SRI integrity verification is active */
  crossOrigin?: 'anonymous' | 'use-credentials';

  /** Marks legacy/pruned libraries without breaking existing consumers */
  deprecated?: boolean;

  /** Guidance message explaining why the library is deprecated and what replaces it */
  deprecationMessage?: string;
  
  /** Library description */
  description: string;
  
  /** Instructions for AI when using this library */
  aiInstructions?: string;
  
  /** Example usage code */
  exampleUsage?: string;
  
  /** Whether the library is enabled */
  isEnabled: boolean;
  
  /** Whether this is a core library (always loaded) */
  isCore: boolean;
  
  /** Whether this is runtime-only (not exposed to generated components) */
  isRuntimeOnly?: boolean;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LibraryConfigurationMetadata {
  version: string;
  lastUpdated: string;
  description?: string;
}

// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LibraryConfiguration {
  libraries: ExternalLibraryConfig[];
  metadata: LibraryConfigurationMetadata;
}

/**
 * Library loading options
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LibraryLoadOptions {
  /** Skip loading if already loaded */
  skipIfLoaded?: boolean;
  
  /** Timeout for loading (ms) */
  timeout?: number;
  
  /** Filter to specific categories */
  categories?: Array<ExternalLibraryConfig['category']>;
  
  /** Exclude runtime-only libraries */
  excludeRuntimeOnly?: boolean;
}