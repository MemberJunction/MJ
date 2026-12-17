import { ExternalLibraryConfig } from '../types/library-config';
import {
  ResolveLibraryAssetUrl,
  ValidatePinnedLibraryVersion,
  ValidateSriHash,
} from './library-asset-resolver';

/** Supported React runtime major versions for host configuration. */
export type CoreReactVersion = '19' | '18';

/** Default pinned React 19 version used by {@link GetCoreRuntimeLibrariesForHost}. */
export const DEFAULT_REACT_19_VERSION = '19.1.0';

/** Default pinned React 18 version used by legacy and React-18 host configurations. */
export const DEFAULT_REACT_18_VERSION = '18.2.0';

/** Default pinned Babel Standalone version for runtime JSX/TSX transpilation. */
export const DEFAULT_BABEL_STANDALONE_VERSION = '7.24.4';

/** Default relative host asset base used for React 19 when a host omits `assetBaseUrl`. */
export const DEFAULT_HOST_ASSET_BASE_URL = '/assets/mj-libs';

/** Legacy library IDs pruned from modern React 19 host runtime defaults. */
export const PRUNED_LEGACY_LIBRARIES: readonly string[] = ['axios'];

/**
 * @deprecated Axios is deprecated and pruned from default host runtime libraries; use standard `fetch()` instead.
 */
export const DEPRECATED_AXIOS_DEPRECATION_MESSAGE =
  'axios is deprecated and pruned from default host runtime libraries; use native fetch() instead.';

/**
 * @deprecated Axios is deprecated and pruned from default host runtime libraries; use standard `fetch()` instead.
 */
export const DEPRECATED_AXIOS_LIBRARY_CONFIG: Readonly<ExternalLibraryConfig> = {
  id: 'axios',
  name: 'axios',
  displayName: 'Axios (Deprecated)',
  category: 'utility',
  globalVariable: 'axios',
  version: '1.6.5',
  cdnUrl: 'https://cdn.jsdelivr.net/npm/axios@1.6.5/dist/axios.min.js',
  description: 'Legacy HTTP client (deprecated: prefer native fetch())',
  isEnabled: false,
  isCore: false,
  isRuntimeOnly: false,
  deprecated: true,
  deprecationMessage: DEPRECATED_AXIOS_DEPRECATION_MESSAGE,
};

/** Options for {@link GetCoreRuntimeLibrariesForHost}. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CoreLibraryHostOptions {
  /** React major version to configure (`'19'` default, or `'18'` for legacy hosts). */
  reactVersion?: CoreReactVersion;
  /**
   * P7 host-controlled asset base URL (`https://...`, `/assets/...`, or `app://...`).
   * When provided, all core libraries resolve deterministically under this base with
   * zero public CDN URLs or fallback CDN URLs.
   */
  assetBaseUrl?: string;
  /** Whether to select unminified development bundles for diagnostics. */
  debug?: boolean;
  /** Optional Gate G10 pinned version overrides (floating semver ranges are rejected). */
  pinnedVersions?: {
    react?: string;
    reactDom?: string;
    babelStandalone?: string;
  };
  /** Optional Gate G10 SRI digests keyed by library ID (`react`, `react-dom`, `babel-standalone`, `axios`). */
  integrityByLibraryId?: Readonly<Record<string, string>>;
  /**
   * Optional legacy escape hatch to append the deprecated `axios` library entry.
   * Defaults to `false` (pruned from React 19 host defaults).
   */
  includeDeprecatedAxios?: boolean;
}

/**
 * Get the React CDN URL based on debug mode
 */
function getReactUrl(debug: boolean = false): string {
  return debug
    ? 'https://unpkg.com/react@18.2.0/umd/react.development.js'
    : 'https://unpkg.com/react@18.2.0/umd/react.production.min.js';
}

/**
 * Get the ReactDOM CDN URL based on debug mode
 */
function getReactDOMUrl(debug: boolean = false): string {
  return debug
    ? 'https://unpkg.com/react-dom@18.2.0/umd/react-dom.development.js'
    : 'https://unpkg.com/react-dom@18.2.0/umd/react-dom.production.min.js';
}

/**
 * Get the React fallback CDN URL based on debug mode
 */
function getReactFallbackUrl(debug: boolean = false): string {
  return debug
    ? 'https://cdn.jsdelivr.net/npm/react@18.2.0/umd/react.development.js'
    : 'https://cdn.jsdelivr.net/npm/react@18.2.0/umd/react.production.min.js';
}

/**
 * Get the ReactDOM fallback CDN URL based on debug mode
 */
function getReactDOMFallbackUrl(debug: boolean = false): string {
  return debug
    ? 'https://cdn.jsdelivr.net/npm/react-dom@18.2.0/umd/react-dom.development.js'
    : 'https://cdn.jsdelivr.net/npm/react-dom@18.2.0/umd/react-dom.production.min.js';
}

/**
 * Get the legacy React 18 CDN-backed core runtime libraries configuration.
 * Preserved 100% backward-compatible; new host-aware callers should prefer {@link GetCoreRuntimeLibrariesForHost}.
 * @param debug Whether to use development builds for better error messages
 */
export function GetCoreRuntimeLibraries(debug: boolean = false): ExternalLibraryConfig[] {
  return [
    {
      id: 'react',
      name: 'react',
      displayName: 'React',
      category: 'runtime',
      globalVariable: 'React',
      version: DEFAULT_REACT_18_VERSION,
      cdnUrl: getReactUrl(debug),
      fallbackCdnUrls: [getReactFallbackUrl(debug)],
      description: 'React core library',
      isEnabled: true,
      isCore: true,
      isRuntimeOnly: true,
    },
    {
      id: 'react-dom',
      name: 'react-dom',
      displayName: 'ReactDOM',
      category: 'runtime',
      globalVariable: 'ReactDOM',
      version: DEFAULT_REACT_18_VERSION,
      cdnUrl: getReactDOMUrl(debug),
      fallbackCdnUrls: [getReactDOMFallbackUrl(debug)],
      description: 'React DOM library',
      isEnabled: true,
      isCore: true,
      isRuntimeOnly: true,
    },
    {
      id: 'babel-standalone',
      name: '@babel/standalone',
      displayName: 'Babel Standalone',
      category: 'runtime',
      globalVariable: 'Babel',
      version: DEFAULT_BABEL_STANDALONE_VERSION,
      cdnUrl: 'https://unpkg.com/@babel/standalone@7.24.4/babel.min.js',
      fallbackCdnUrls: ['https://cdn.jsdelivr.net/npm/@babel/standalone@7.24.4/babel.min.js'],
      description: 'Babel compiler for JSX transformation',
      isEnabled: true,
      isCore: true,
      isRuntimeOnly: true,
    },
  ];
}

/** @deprecated Use {@link GetCoreRuntimeLibraries}. */
export function getCoreRuntimeLibraries(debug: boolean = false): ExternalLibraryConfig[] {
  return GetCoreRuntimeLibraries(debug);
}

/**
 * @deprecated Axios is deprecated and pruned from default host runtime libraries; use native `fetch()` instead.
 */
export function GetDeprecatedAxiosLibraryConfig(options?: {
  assetBaseUrl?: string;
  integrity?: string;
}): ExternalLibraryConfig {
  const integrity = options?.integrity;
  if (integrity !== undefined) {
    ValidateSriHash(integrity, 'axios');
  }
  const explicitBase = options?.assetBaseUrl;
  const hasExplicitBase = explicitBase !== undefined;
  const cdnUrl = hasExplicitBase
    ? ResolveLibraryAssetUrl('axios/1.6.5/dist/axios.min.js', { assetBaseUrl: explicitBase })
    : DEPRECATED_AXIOS_LIBRARY_CONFIG.cdnUrl;

  return {
    ...DEPRECATED_AXIOS_LIBRARY_CONFIG,
    cdnUrl,
    fallbackCdnUrls: hasExplicitBase ? [] : undefined,
    isEnabled: true,
    integrity,
    crossOrigin: integrity ? 'anonymous' : undefined,
  };
}

/**
 * Resolves the core runtime libraries (`React`, `ReactDOM`, `Babel`) for a specific host configuration.
 *
 * - Defaults to React 19 (`reactVersion: '19'`).
 * - When `assetBaseUrl` is supplied (HTTPS, `/relative`, or `app://`), resolves all bundle URLs
 *   deterministically against `assetBaseUrl` with zero public CDN calls or fallback CDN URLs (P7).
 * - Validates pinned versions and optional SRI digests per Gate G10.
 * - Excludes deprecated `axios` by default unless `includeDeprecatedAxios: true` is explicitly passed.
 */
export function GetCoreRuntimeLibrariesForHost(
  options: CoreLibraryHostOptions = {}
): ExternalLibraryConfig[] {
  const reactVersion: CoreReactVersion = options.reactVersion ?? '19';
  if (reactVersion !== '19' && reactVersion !== '18') {
    throw new Error(`Unsupported reactVersion "${String(reactVersion)}": expected '19' or '18'`);
  }
  const debug = options.debug ?? false;
  const defaultReactSemVer =
    reactVersion === '19' ? DEFAULT_REACT_19_VERSION : DEFAULT_REACT_18_VERSION;

  const pinnedReact = options.pinnedVersions?.react ?? defaultReactSemVer;
  const pinnedReactDom = options.pinnedVersions?.reactDom ?? defaultReactSemVer;
  const pinnedBabel = options.pinnedVersions?.babelStandalone ?? DEFAULT_BABEL_STANDALONE_VERSION;

  ValidatePinnedLibraryVersion(pinnedReact, 'react');
  ValidatePinnedLibraryVersion(pinnedReactDom, 'react-dom');
  ValidatePinnedLibraryVersion(pinnedBabel, '@babel/standalone');

  const integrityMap = options.integrityByLibraryId ?? {};
  validateConfiguredIntegrities(integrityMap);

  const resolvedBaseUrl =
    options.assetBaseUrl !== undefined
      ? options.assetBaseUrl
      : reactVersion === '19'
        ? DEFAULT_HOST_ASSET_BASE_URL
        : undefined;

  const libs: ExternalLibraryConfig[] =
    resolvedBaseUrl !== undefined
      ? buildHostResolvedCoreLibraries({
          assetBaseUrl: resolvedBaseUrl,
          debug,
          pinnedReact,
          pinnedReactDom,
          pinnedBabel,
          integrityMap,
        })
      : buildLegacyCdnCoreLibraries({
          debug,
          pinnedReact,
          pinnedReactDom,
          pinnedBabel,
          integrityMap,
        });

  if (options.includeDeprecatedAxios) {
    libs.push(
      GetDeprecatedAxiosLibraryConfig({
        assetBaseUrl: resolvedBaseUrl,
        integrity: integrityMap.axios,
      })
    );
  }

  return libs;
}

/**
 * Check if a library ID is a core runtime library
 */
export function IsCoreRuntimeLibrary(libraryId: string): boolean {
  const coreLibraries = GetCoreRuntimeLibraries();
  return coreLibraries.some((lib: ExternalLibraryConfig) => lib.id === libraryId);
}

/** @deprecated Use {@link IsCoreRuntimeLibrary}. */
export function isCoreRuntimeLibrary(libraryId: string): boolean {
  return IsCoreRuntimeLibrary(libraryId);
}

/**
 * Returns `true` if `libraryId` is a pruned/deprecated legacy library (e.g. `'axios'`).
 */
export function IsDeprecatedCoreOrLegacyLibrary(libraryId: string): boolean {
  if (typeof libraryId !== 'string') {
    return false;
  }
  return PRUNED_LEGACY_LIBRARIES.includes(libraryId.trim().toLowerCase());
}

function validateConfiguredIntegrities(integrityMap: Readonly<Record<string, string>>): void {
  for (const [libId, hash] of Object.entries(integrityMap)) {
    if (hash !== undefined) {
      ValidateSriHash(hash, libId);
    }
  }
}

function buildHostResolvedCoreLibraries(params: {
  assetBaseUrl: string;
  debug: boolean;
  pinnedReact: string;
  pinnedReactDom: string;
  pinnedBabel: string;
  integrityMap: Readonly<Record<string, string>>;
}): ExternalLibraryConfig[] {
  const modeSuffix = params.debug ? 'development' : 'production.min';
  const reactIntegrity = params.integrityMap.react;
  const reactDomIntegrity = params.integrityMap['react-dom'];
  const babelIntegrity = params.integrityMap['babel-standalone'];

  return [
    {
      id: 'react',
      name: 'react',
      displayName: 'React',
      category: 'runtime',
      globalVariable: 'React',
      version: params.pinnedReact,
      cdnUrl: ResolveLibraryAssetUrl(`react/${params.pinnedReact}/umd/react.${modeSuffix}.js`, {
        assetBaseUrl: params.assetBaseUrl,
      }),
      fallbackCdnUrls: [],
      integrity: reactIntegrity,
      crossOrigin: reactIntegrity ? 'anonymous' : undefined,
      description: 'React core library (host-resolved)',
      isEnabled: true,
      isCore: true,
      isRuntimeOnly: true,
    },
    {
      id: 'react-dom',
      name: 'react-dom',
      displayName: 'ReactDOM',
      category: 'runtime',
      globalVariable: 'ReactDOM',
      version: params.pinnedReactDom,
      cdnUrl: ResolveLibraryAssetUrl(
        `react-dom/${params.pinnedReactDom}/umd/react-dom.${modeSuffix}.js`,
        { assetBaseUrl: params.assetBaseUrl }
      ),
      fallbackCdnUrls: [],
      integrity: reactDomIntegrity,
      crossOrigin: reactDomIntegrity ? 'anonymous' : undefined,
      description: 'React DOM library (host-resolved)',
      isEnabled: true,
      isCore: true,
      isRuntimeOnly: true,
    },
    {
      id: 'babel-standalone',
      name: '@babel/standalone',
      displayName: 'Babel Standalone',
      category: 'runtime',
      globalVariable: 'Babel',
      version: params.pinnedBabel,
      cdnUrl: ResolveLibraryAssetUrl(`babel-standalone/${params.pinnedBabel}/babel.min.js`, {
        assetBaseUrl: params.assetBaseUrl,
      }),
      fallbackCdnUrls: [],
      integrity: babelIntegrity,
      crossOrigin: babelIntegrity ? 'anonymous' : undefined,
      description: 'Babel compiler for JSX/TSX transformation (host-resolved)',
      isEnabled: true,
      isCore: true,
      isRuntimeOnly: true,
    },
  ];
}

function buildLegacyCdnCoreLibraries(params: {
  debug: boolean;
  pinnedReact: string;
  pinnedReactDom: string;
  pinnedBabel: string;
  integrityMap: Readonly<Record<string, string>>;
}): ExternalLibraryConfig[] {
  const modeSuffix = params.debug ? 'development' : 'production.min';
  const baseLibs = GetCoreRuntimeLibraries(params.debug);
  const pinnedVersionsById: Readonly<Record<string, { version: string; cdnUrl: string; fallbackCdnUrls: string[] }>> = {
    react: {
      version: params.pinnedReact,
      cdnUrl: `https://unpkg.com/react@${params.pinnedReact}/umd/react.${modeSuffix}.js`,
      fallbackCdnUrls: [`https://cdn.jsdelivr.net/npm/react@${params.pinnedReact}/umd/react.${modeSuffix}.js`],
    },
    'react-dom': {
      version: params.pinnedReactDom,
      cdnUrl: `https://unpkg.com/react-dom@${params.pinnedReactDom}/umd/react-dom.${modeSuffix}.js`,
      fallbackCdnUrls: [`https://cdn.jsdelivr.net/npm/react-dom@${params.pinnedReactDom}/umd/react-dom.${modeSuffix}.js`],
    },
    'babel-standalone': {
      version: params.pinnedBabel,
      cdnUrl: `https://unpkg.com/@babel/standalone@${params.pinnedBabel}/babel.min.js`,
      fallbackCdnUrls: [`https://cdn.jsdelivr.net/npm/@babel/standalone@${params.pinnedBabel}/babel.min.js`],
    },
  };

  return baseLibs.map((lib) => {
    const pinned = pinnedVersionsById[lib.id];
    const integrity = params.integrityMap[lib.id];
    return {
      ...lib,
      ...(pinned ?? {}),
      ...(integrity ? { integrity, crossOrigin: 'anonymous' as const } : {}),
    };
  });
}
