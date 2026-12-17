/**
 * @fileoverview Deterministic host asset base resolution (P7) and cryptographic
 * Subresource Integrity (SRI) / pinned version verification (Gate G10).
 * @module @memberjunction/react-runtime/utilities
 */

import { ExternalLibraryConfig } from '../types/library-config';

/** Supported SRI hash algorithms per W3C Subresource Integrity. */
export type SriAlgorithm = 'sha256' | 'sha384' | 'sha512';

/** Asset category inside a multi-asset library manifest. */
export type LibraryAssetKind = 'script' | 'style' | 'worker' | 'asset';

/** Expected raw byte lengths for each supported SRI digest algorithm. */
const SRI_DIGEST_BYTE_LENGTHS: Readonly<Record<SriAlgorithm, number>> = {
  sha256: 32, // SHA-256 outputs 256 bits (32 bytes)
  sha384: 48, // SHA-384 outputs 384 bits (48 bytes)
  sha512: 64, // SHA-512 outputs 512 bits (64 bytes)
};

/** Mapping from SRI algorithm token to Web Crypto SubtleCrypto algorithm identifier. */
const WEB_CRYPTO_ALGORITHM_NAMES: Readonly<Record<SriAlgorithm, string>> = {
  sha256: 'SHA-256',
  sha384: 'SHA-384',
  sha512: 'SHA-512',
};

/** Preference ranking when multiple SRI algorithms appear in one integrity attribute. */
const SRI_ALGORITHM_STRENGTH: Readonly<Record<SriAlgorithm, number>> = {
  sha256: 1, // Baseline approved SRI hash
  sha384: 2, // Default Gate G10 recommended SRI hash
  sha512: 3, // Strongest supported SRI hash
};

/** Standard base64 alphabet used for dependency-free digest encoding/decoding. */
const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/** Loopback hostnames permitted over plain http:// during local development. */
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Public CDN hostnames that must never be contacted when a host asset base is configured (P7).
 */
export const PUBLIC_CDN_HOSTS: readonly string[] = [
  'unpkg.com',
  'cdn.jsdelivr.net',
  'cdnjs.cloudflare.com',
  'esm.sh',
  'skypack.dev',
  'cdn.skypack.dev',
  'jspm.dev',
  'ga.jspm.io',
  'cdn.plot.ly',
  'code.highcharts.com',
  'api.mapbox.com',
];

const EXACT_PINNED_SEMVER_REGEX =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const FLOATING_RANGE_TOKENS_REGEX = /[\^~*<>=\s|]/;

const DISALLOWED_TAG_VERSIONS: ReadonlySet<string> = new Set([
  'latest',
  'next',
  'canary',
  'beta',
  'alpha',
  'rc',
  'nightly',
]);

/** Parsed exact semantic version components. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface PinnedSemVer {
  raw: string;
  major: number;
  minor: number;
  patch: number;
  prerelease?: string;
  build?: string;
}

/** Parsed individual SRI token (`<algorithm>-<base64Digest>`). */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ParsedSriDigest {
  algorithm: SriAlgorithm;
  digest: string;
  token: string;
}

/** Result returned by {@link VerifyLibraryAssetIntegrity}. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LibraryAssetIntegrityResult {
  verified: boolean;
  expectedIntegrity: string;
  actualIntegrity?: string;
  algorithm?: SriAlgorithm;
  error?: string;
}

/** Single asset entry (script, stylesheet, worker, or static asset) in a library manifest. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LibraryAssetEntry {
  kind: LibraryAssetKind;
  relativePath: string;
  integrity: string;
  mimeType?: string;
  crossOrigin?: 'anonymous' | 'use-credentials';
  optional?: boolean;
}

/** Template asset entry before host integrity hashes are bound. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LibraryAssetDescriptor {
  kind: LibraryAssetKind;
  relativePath: string;
  mimeType?: string;
  crossOrigin?: 'anonymous' | 'use-credentials';
  optional?: boolean;
}

/** Complete multi-asset manifest for a single pinned third-party library. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface LibraryAssetManifest {
  id: string;
  name: string;
  displayName?: string;
  version: string;
  globalVariable?: string;
  category?: ExternalLibraryConfig['category'];
  deprecated?: boolean;
  deprecationMessage?: string;
  scripts: LibraryAssetEntry[];
  styles?: LibraryAssetEntry[];
  workers?: LibraryAssetEntry[];
  assets?: LibraryAssetEntry[];
}

/** Template multi-asset descriptor covering JS, paired CSS, workers, and static assets. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface MultiAssetLibrarySpec {
  id: string;
  name: string;
  displayName: string;
  version: string;
  globalVariable: string;
  category: ExternalLibraryConfig['category'];
  scripts: LibraryAssetDescriptor[];
  styles: LibraryAssetDescriptor[];
  workers: LibraryAssetDescriptor[];
  assets: LibraryAssetDescriptor[];
}

/** Resolved asset entry with a deterministic host URL and validated integrity string. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ResolvedLibraryAsset {
  kind: LibraryAssetKind;
  relativePath: string;
  url: string;
  integrity: string;
  mimeType?: string;
  crossOrigin?: 'anonymous' | 'use-credentials';
  optional?: boolean;
}

/** Resolved multi-asset manifest ready for host runtime loading. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ResolvedLibraryManifest {
  id: string;
  name: string;
  displayName?: string;
  version: string;
  assetBaseUrl: string;
  globalVariable?: string;
  category?: ExternalLibraryConfig['category'];
  deprecated?: boolean;
  deprecationMessage?: string;
  scripts: ResolvedLibraryAsset[];
  styles: ResolvedLibraryAsset[];
  workers: ResolvedLibraryAsset[];
  assets: ResolvedLibraryAsset[];
  allAssets: ResolvedLibraryAsset[];
}

/** Options controlling {@link ResolveLibraryAssetUrl}. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ResolveLibraryAssetUrlOptions {
  assetBaseUrl: string;
  allowPublicCdn?: boolean;
}

/** Options controlling {@link ResolveLibraryManifest}. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ResolveLibraryManifestOptions {
  assetBaseUrl: string;
  allowPublicCdn?: boolean;
  requireIntegrity?: boolean;
}

/**
 * Built-in multi-asset library descriptors for charting, grid, and geospatial libraries
 * that bundle paired CSS, static assets, and/or Web Workers alongside their primary JS bundle.
 */
export const MULTI_ASSET_LIBRARY_SPECS: Readonly<Record<string, MultiAssetLibrarySpec>> = {
  apexcharts: {
    id: 'apexcharts',
    name: 'ApexCharts',
    displayName: 'ApexCharts',
    version: '3.45.1',
    globalVariable: 'ApexCharts',
    category: 'charting',
    scripts: [
      {
        kind: 'script',
        relativePath: 'apexcharts/3.45.1/dist/apexcharts.min.js',
        mimeType: 'application/javascript',
      },
    ],
    styles: [
      {
        kind: 'style',
        relativePath: 'apexcharts/3.45.1/dist/apexcharts.css',
        mimeType: 'text/css',
      },
    ],
    workers: [],
    assets: [],
  },
  'ag-grid': {
    id: 'ag-grid',
    name: 'ag-grid',
    displayName: 'AG Grid Community',
    version: '31.0.1',
    globalVariable: 'agGrid',
    category: 'ui',
    scripts: [
      {
        kind: 'script',
        relativePath: 'ag-grid/31.0.1/dist/ag-grid-community.min.js',
        mimeType: 'application/javascript',
      },
    ],
    styles: [
      {
        kind: 'style',
        relativePath: 'ag-grid/31.0.1/styles/ag-grid.css',
        mimeType: 'text/css',
      },
      {
        kind: 'style',
        relativePath: 'ag-grid/31.0.1/styles/ag-theme-alpine.css',
        mimeType: 'text/css',
        optional: true,
      },
    ],
    workers: [],
    assets: [],
  },
  leaflet: {
    id: 'leaflet',
    name: 'leaflet',
    displayName: 'Leaflet',
    version: '1.9.4',
    globalVariable: 'L',
    category: 'ui',
    scripts: [
      {
        kind: 'script',
        relativePath: 'leaflet/1.9.4/dist/leaflet.js',
        mimeType: 'application/javascript',
      },
    ],
    styles: [
      {
        kind: 'style',
        relativePath: 'leaflet/1.9.4/dist/leaflet.css',
        mimeType: 'text/css',
      },
    ],
    workers: [],
    assets: [
      {
        kind: 'asset',
        relativePath: 'leaflet/1.9.4/dist/images/marker-icon.png',
        mimeType: 'image/png',
      },
      {
        kind: 'asset',
        relativePath: 'leaflet/1.9.4/dist/images/marker-icon-2x.png',
        mimeType: 'image/png',
      },
      {
        kind: 'asset',
        relativePath: 'leaflet/1.9.4/dist/images/marker-shadow.png',
        mimeType: 'image/png',
      },
    ],
  },
  'mapbox-gl': {
    id: 'mapbox-gl',
    name: 'mapbox-gl',
    displayName: 'Mapbox GL JS',
    version: '3.0.1',
    globalVariable: 'mapboxgl',
    category: 'ui',
    scripts: [
      {
        kind: 'script',
        relativePath: 'mapbox-gl/3.0.1/dist/mapbox-gl.js',
        mimeType: 'application/javascript',
      },
    ],
    styles: [
      {
        kind: 'style',
        relativePath: 'mapbox-gl/3.0.1/dist/mapbox-gl.css',
        mimeType: 'text/css',
      },
    ],
    workers: [
      {
        kind: 'worker',
        relativePath: 'mapbox-gl/3.0.1/dist/mapbox-gl-csp-worker.js',
        mimeType: 'application/javascript',
      },
    ],
    assets: [],
  },
};

/**
 * Looks up a built-in multi-asset library descriptor by ID or name (case-insensitive).
 */
export function GetMultiAssetLibrarySpec(idOrName: string): MultiAssetLibrarySpec | undefined {
  if (typeof idOrName !== 'string') {
    return undefined;
  }
  const normalized = idOrName.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  return MULTI_ASSET_LIBRARY_SPECS[normalized];
}

/**
 * Binds concrete SRI digests (keyed by each asset's `relativePath`) to a {@link MultiAssetLibrarySpec}
 * to produce a Gate G10-compliant {@link LibraryAssetManifest}.
 */
export function BuildLibraryAssetManifest(
  spec: MultiAssetLibrarySpec,
  integrityByRelativePath: Readonly<Record<string, string>>
): LibraryAssetManifest {
  ValidatePinnedLibraryVersion(spec.version, spec.name);

  const bindEntries = (entries: LibraryAssetDescriptor[]): LibraryAssetEntry[] =>
    entries.map((entry) => {
      const integrity = integrityByRelativePath[entry.relativePath];
      if (!integrity) {
        throw new Error(
          `Gate G10 violation: missing SRI integrity hash for asset "${entry.relativePath}" in library "${spec.name}"`
        );
      }
      ValidateSriHash(integrity, entry.relativePath);
      return {
        kind: entry.kind,
        relativePath: entry.relativePath,
        integrity,
        mimeType: entry.mimeType,
        crossOrigin: entry.crossOrigin ?? 'anonymous',
        optional: entry.optional,
      };
    });

  return {
    id: spec.id,
    name: spec.name,
    displayName: spec.displayName,
    version: spec.version,
    globalVariable: spec.globalVariable,
    category: spec.category,
    scripts: bindEntries(spec.scripts),
    styles: bindEntries(spec.styles),
    workers: bindEntries(spec.workers),
    assets: bindEntries(spec.assets),
  };
}

/**
 * Returns `true` if `url` points to a known public CDN host (`unpkg.com`, `cdn.jsdelivr.net`, etc.).
 */
export function IsPublicCdnUrl(url: string): boolean {
  if (typeof url !== 'string') {
    return false;
  }
  const trimmed = url.trim();
  if (!trimmed || (trimmed.startsWith('/') && !trimmed.startsWith('//'))) {
    return false;
  }
  const urlToParse = trimmed.startsWith('//') ? `https:${trimmed}` : trimmed;
  try {
    const parsed = new URL(urlToParse);
    const hostname = trimTrailingChar(parsed.hostname.toLowerCase(), 46); // strip trailing DNS FQDN dot
    return PUBLIC_CDN_HOSTS.some((cdnHost) => hostname === cdnHost || hostname.endsWith(`.${cdnHost}`));
  } catch {
    return false;
  }
}

/**
 * Validates whether `assetBaseUrl` is a permitted P7 host asset base (`https://...`,
 * single-leading-slash relative path `/...`, `app://...`, or loopback `http://localhost...`).
 */
export function IsAllowedAssetBaseUrl(assetBaseUrl: string | null | undefined): boolean {
  if (typeof assetBaseUrl !== 'string') {
    return false;
  }
  const trimmed = assetBaseUrl.trim();
  if (!trimmed || trimmed.includes('\0') || trimmed.includes('\\')) {
    return false;
  }
  if (trimmed.includes('?') || trimmed.includes('#') || hasUnsafeEncodedOrTraversalChars(trimmed)) {
    return false;
  }

  // Relative host path (e.g. '/assets/mj-libs'), rejecting scheme-relative '//...'
  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }

  // Packaged desktop/mobile custom scheme (e.g. 'app://mj-libs')
  if (/^app:\/\//i.test(trimmed)) {
    return isValidAppSchemeUrl(trimmed);
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.username || parsed.password) {
      return false;
    }
    if (parsed.protocol === 'https:') {
      return Boolean(parsed.hostname);
    }
    if (parsed.protocol === 'http:') {
      return LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Validates and normalizes an `assetBaseUrl` by trimming whitespace and removing trailing slashes.
 * Throws if the URL uses an unsafe scheme, contains traversal segments, or embeds query/hash/credentials.
 */
export function NormalizeAssetBaseUrl(assetBaseUrl: string, allowPublicCdn: boolean = false): string {
  if (!IsAllowedAssetBaseUrl(assetBaseUrl)) {
    throw new Error(
      `Invalid P7 assetBaseUrl "${String(assetBaseUrl)}": expected https:// origin, /relative path, or app:// scheme without traversal or query strings`
    );
  }
  const trimmed = assetBaseUrl.trim();
  if (!allowPublicCdn && IsPublicCdnUrl(trimmed)) {
    throw new Error(
      `P7 policy violation: assetBaseUrl "${trimmed}" must not point to a public CDN host`
    );
  }
  // Preserve root '/' if passed, otherwise strip trailing slashes in O(n) for deterministic joining
  if (trimmed === '/') {
    return '';
  }
  return trimTrailingSlashes(trimmed);
}

/**
 * Validates and normalizes a relative library asset path, rejecting path traversal (`..`, `%2e`),
 * backslashes, null bytes, scheme prefixes, and query/fragment injection.
 */
export function SanitizeRelativeAssetPath(relativePath: string): string {
  if (typeof relativePath !== 'string') {
    throw new Error('Asset relativePath must be a non-empty string');
  }
  const trimmed = relativePath.trim();
  if (!trimmed) {
    throw new Error('Asset relativePath cannot be empty');
  }
  if (trimmed.includes('\0') || trimmed.includes('\\')) {
    throw new Error(`Invalid asset path "${relativePath}": backslashes and null bytes are prohibited`);
  }
  if (trimmed.startsWith('//') || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
    throw new Error(`Invalid asset path "${relativePath}": absolute or scheme-relative paths are prohibited`);
  }
  if (trimmed.includes('?') || trimmed.includes('#')) {
    throw new Error(`Invalid asset path "${relativePath}": query strings and fragments are prohibited`);
  }
  const variants = collectDecodedVariants(trimmed);
  if (!variants || variants.some((v) => v.split(/[\\/]/).some((segment) => segment === '..'))) {
    throw new Error(`Invalid asset path "${relativePath}": path traversal segments are prohibited`);
  }
  if (variants.some((v) => v.includes('\0') || v.includes('\\'))) {
    throw new Error(`Invalid asset path "${relativePath}": encoded backslashes and null bytes are prohibited`);
  }
  if (variants.some((v) => v.includes('?') || v.includes('#'))) {
    throw new Error(`Invalid asset path "${relativePath}": encoded query strings and fragments are prohibited`);
  }

  const stripped = trimTrailingSlashes(trimLeadingSlashes(trimmed));
  const segments = stripped.split('/').filter((segment) => segment.length > 0 && segment !== '.');
  if (segments.length === 0) {
    throw new Error(`Invalid asset path "${relativePath}": no valid path segments remain`);
  }
  return segments.join('/');
}

/**
 * Deterministically resolves a library asset path against a P7 host `assetBaseUrl`.
 */
export function ResolveLibraryAssetUrl(
  relativePath: string,
  options: ResolveLibraryAssetUrlOptions
): string {
  const normalizedBase = NormalizeAssetBaseUrl(options.assetBaseUrl, options.allowPublicCdn ?? false);
  const safePath = SanitizeRelativeAssetPath(relativePath);
  const resolved = normalizedBase ? `${normalizedBase}/${safePath}` : `/${safePath}`;

  if (!(options.allowPublicCdn ?? false) && IsPublicCdnUrl(resolved)) {
    throw new Error(`P7 policy violation: resolved asset URL "${resolved}" points to a public CDN host`);
  }

  return resolved;
}

/**
 * Returns `true` if `version` is an exact pinned semver (`MAJOR.MINOR.PATCH` with optional
 * prerelease/build metadata) and contains no floating range operators or tags.
 */
export function IsPinnedSemVer(version: string | null | undefined): boolean {
  if (typeof version !== 'string') {
    return false;
  }
  const trimmed = version.trim();
  if (!trimmed || DISALLOWED_TAG_VERSIONS.has(trimmed.toLowerCase())) {
    return false;
  }
  if (FLOATING_RANGE_TOKENS_REGEX.test(trimmed)) {
    return false;
  }
  return EXACT_PINNED_SEMVER_REGEX.test(trimmed);
}

/**
 * Enforces Gate G10 pinned version requirements. Rejects floating semver ranges
 * (`^`, `~`, `*`, `x`, `>`, `<`, `=`, `||`, `latest`, etc.) and returns parsed version components.
 */
export function ValidatePinnedLibraryVersion(version: string, libraryName?: string): PinnedSemVer {
  const label = libraryName ? ` for library "${libraryName}"` : '';
  if (typeof version !== 'string' || !version.trim()) {
    throw new Error(`Gate G10 violation${label}: version must be a non-empty pinned semver string`);
  }
  const trimmed = version.trim();
  if (!IsPinnedSemVer(trimmed)) {
    throw new Error(
      `Gate G10 violation${label}: floating or non-exact version "${version}" is forbidden; provide an exact pinned semver (e.g. "1.2.3")`
    );
  }

  const [coreAndPre, build] = trimmed.split('+', 2);
  const dashIdx = coreAndPre.indexOf('-');
  const core = dashIdx >= 0 ? coreAndPre.slice(0, dashIdx) : coreAndPre;
  const prerelease = dashIdx >= 0 ? coreAndPre.slice(dashIdx + 1) : undefined;
  const [majorStr, minorStr, patchStr] = core.split('.');

  return {
    raw: trimmed,
    major: Number.parseInt(majorStr, 10),
    minor: Number.parseInt(minorStr, 10),
    patch: Number.parseInt(patchStr, 10),
    prerelease,
    build,
  };
}

/**
 * Parses and validates an SRI integrity string (`sha256-...`, `sha384-...`, `sha512-...`,
 * optionally space-separated per the W3C Subresource Integrity specification).
 * Throws if empty or if any token is malformed or uses an unsupported algorithm.
 */
export function ValidateSriHash(integrity: string, assetLabel?: string): ParsedSriDigest[] {
  const context = assetLabel ? ` for "${assetLabel}"` : '';
  if (typeof integrity !== 'string' || !integrity.trim()) {
    throw new Error(`Gate G10 violation${context}: SRI integrity hash must be a non-empty string`);
  }

  return integrity.trim().split(/\s+/).map((token) => parseSingleSriToken(token, context));
}

function parseSingleSriToken(token: string, context: string): ParsedSriDigest {
  const dashIndex = token.indexOf('-');
  if (dashIndex <= 0) {
    throw new Error(
      `Gate G10 violation${context}: invalid SRI token "${token}" (expected <sha256|sha384|sha512>-<base64>)`
    );
  }

  const algorithmRaw = token.slice(0, dashIndex).toLowerCase();
  const digest = token.slice(dashIndex + 1);
  if (!isSupportedSriAlgorithm(algorithmRaw)) {
    throw new Error(
      `Gate G10 violation${context}: unsupported SRI algorithm "${algorithmRaw}"; allowed: sha256, sha384, sha512`
    );
  }

  const expectedByteLen = SRI_DIGEST_BYTE_LENGTHS[algorithmRaw];
  if (!isValidBase64ForByteLength(digest, expectedByteLen)) {
    throw new Error(
      `Gate G10 violation${context}: invalid base64 digest length or encoding for ${algorithmRaw} in "${token}"`
    );
  }

  return {
    algorithm: algorithmRaw,
    digest,
    token: `${algorithmRaw}-${digest}`,
  };
}

/**
 * Parses an SRI integrity string, returning `null` instead of throwing when invalid.
 */
export function ParseSriIntegrity(integrity: string | null | undefined): ParsedSriDigest[] | null {
  if (typeof integrity !== 'string') {
    return null;
  }
  try {
    return ValidateSriHash(integrity);
  } catch {
    return null;
  }
}

/**
 * Returns `true` if `integrity` is a syntactically valid W3C SRI hash using `sha256`, `sha384`, or `sha512`.
 */
export function IsValidSriHash(integrity: string | null | undefined): boolean {
  return ParseSriIntegrity(integrity) !== null;
}

/**
 * Computes a W3C Subresource Integrity digest string (`<algorithm>-<base64>`) for the given payload
 * using Web Crypto (`globalThis.crypto.subtle`), defaulting to SHA-384.
 */
export async function ComputeSriDigest(
  payload: string | Uint8Array | ArrayBuffer,
  algorithm: SriAlgorithm = 'sha384'
): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new Error('Cryptographic SubtleCrypto API is unavailable in this runtime');
  }

  const bytes = toOwnedUint8Array(payload);
  const digestBuffer = await subtle.digest(WEB_CRYPTO_ALGORITHM_NAMES[algorithm], bytes);
  const digestBytes = new Uint8Array(digestBuffer);
  return `${algorithm}-${encodeBytesToBase64(digestBytes)}`;
}

/**
 * Verifies a downloaded asset payload against a declared Gate G10 SRI integrity string.
 * Fails closed on malformed SRI strings, unavailable SubtleCrypto, or byte-level tampering.
 */
export async function VerifyLibraryAssetIntegrity(
  payload: string | Uint8Array | ArrayBuffer,
  expectedIntegrity: string
): Promise<LibraryAssetIntegrityResult> {
  const parsed = ParseSriIntegrity(expectedIntegrity);
  if (!parsed || parsed.length === 0) {
    return {
      verified: false,
      expectedIntegrity,
      error: `Invalid SRI integrity format: "${String(expectedIntegrity)}"`,
    };
  }

  // Select the strongest declared algorithm per W3C SRI evaluation rules
  const strongest = selectStrongestDigest(parsed);
  const matchingStrongestTokens = parsed.filter((entry) => entry.algorithm === strongest.algorithm);

  try {
    const actualIntegrity = await ComputeSriDigest(payload, strongest.algorithm);
    const verified = matchingStrongestTokens.some((candidate) =>
      constantTimeStringEqual(actualIntegrity, candidate.token)
    );

    return verified
      ? {
          verified: true,
          expectedIntegrity,
          actualIntegrity,
          algorithm: strongest.algorithm,
        }
      : {
          verified: false,
          expectedIntegrity,
          actualIntegrity,
          algorithm: strongest.algorithm,
          error: `SRI integrity mismatch: expected ${expectedIntegrity}, computed ${actualIntegrity}`,
        };
  } catch (err) {
    return {
      verified: false,
      expectedIntegrity,
      algorithm: strongest.algorithm,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Verifies payload SRI integrity and throws an Error if verification fails.
 */
export async function AssertLibraryAssetIntegrity(
  payload: string | Uint8Array | ArrayBuffer,
  expectedIntegrity: string,
  assetLabel?: string
): Promise<LibraryAssetIntegrityResult> {
  const result = await VerifyLibraryAssetIntegrity(payload, expectedIntegrity);
  if (!result.verified) {
    const prefix = assetLabel ? `Asset "${assetLabel}" failed ` : '';
    throw new Error(`${prefix}Gate G10 SRI verification: ${result.error ?? 'hash mismatch'}`);
  }
  return result;
}

/**
 * Resolves a complete multi-asset library manifest (scripts, paired styles, workers, static assets)
 * under a P7 host `assetBaseUrl`, enforcing pinned versions and Gate G10 SRI hashes.
 */
export function ResolveLibraryManifest(
  manifest: LibraryAssetManifest,
  options: ResolveLibraryManifestOptions
): ResolvedLibraryManifest {
  ValidatePinnedLibraryVersion(manifest.version, manifest.name);
  const normalizedBase = NormalizeAssetBaseUrl(options.assetBaseUrl, options.allowPublicCdn ?? false);
  const effectiveBase = normalizedBase || '/';
  const requireIntegrity = options.requireIntegrity ?? true;
  const allowPublicCdn = options.allowPublicCdn;

  const scripts = resolveManifestEntries(manifest.scripts, manifest.name, effectiveBase, requireIntegrity, allowPublicCdn);
  const styles = resolveManifestEntries(manifest.styles, manifest.name, effectiveBase, requireIntegrity, allowPublicCdn);
  const workers = resolveManifestEntries(manifest.workers, manifest.name, effectiveBase, requireIntegrity, allowPublicCdn);
  const assets = resolveManifestEntries(manifest.assets, manifest.name, effectiveBase, requireIntegrity, allowPublicCdn);

  return {
    id: manifest.id,
    name: manifest.name,
    displayName: manifest.displayName,
    version: manifest.version.trim(),
    assetBaseUrl: effectiveBase,
    globalVariable: manifest.globalVariable,
    category: manifest.category,
    deprecated: manifest.deprecated,
    deprecationMessage: manifest.deprecationMessage,
    scripts,
    styles,
    workers,
    assets,
    allAssets: [...scripts, ...styles, ...workers, ...assets],
  };
}

function resolveManifestEntries(
  entries: LibraryAssetEntry[] | undefined,
  manifestName: string,
  assetBaseUrl: string,
  requireIntegrity: boolean,
  allowPublicCdn: boolean | undefined
): ResolvedLibraryAsset[] {
  if (!entries || entries.length === 0) {
    return [];
  }
  return entries.map((entry) => {
    if (requireIntegrity || entry.integrity) {
      ValidateSriHash(entry.integrity, `${manifestName}:${entry.relativePath}`);
    }
    return {
      kind: entry.kind,
      relativePath: SanitizeRelativeAssetPath(entry.relativePath),
      url: ResolveLibraryAssetUrl(entry.relativePath, { assetBaseUrl, allowPublicCdn }),
      integrity: entry.integrity,
      mimeType: entry.mimeType,
      crossOrigin: entry.crossOrigin ?? 'anonymous',
      optional: entry.optional,
    };
  });
}

function trimLeadingSlashes(value: string): string {
  let start = 0;
  while (start < value.length && value.charCodeAt(start) === 47) {
    start++;
  }
  return start === 0 ? value : value.slice(start);
}

function trimTrailingSlashes(value: string): string {
  return trimTrailingChar(value, 47);
}

function trimTrailingChar(value: string, charCode: number): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === charCode) {
    end--;
  }
  return end === value.length ? value : value.slice(0, end);
}

function collectDecodedVariants(input: string): string[] | null {
  let current = input;
  const variants = [input];
  // Iteratively decode percent-encoding so double-encoded traversal (%252e%252e) cannot slip through.
  for (let pass = 0; pass <= input.length; pass++) {
    let next: string;
    try {
      next = decodeURIComponent(current);
    } catch {
      // Malformed percent-encoding is unsafe for asset paths
      return null;
    }
    if (next === current) {
      break;
    }
    variants.push(next);
    current = next;
  }
  return variants;
}

function hasUnsafeEncodedOrTraversalChars(input: string): boolean {
  const variants = collectDecodedVariants(input);
  if (!variants) {
    return true;
  }
  return variants.some(
    (variant) =>
      variant.includes('\0') ||
      variant.includes('\\') ||
      variant.includes('?') ||
      variant.includes('#') ||
      variant.split(/[\\/]/).some((segment) => segment === '..')
  );
}

function isValidAppSchemeUrl(url: string): boolean {
  const afterScheme = url.slice('app://'.length);
  if (!afterScheme || afterScheme.startsWith('/')) {
    return false;
  }
  const authority = afterScheme.split('/')[0];
  if (authority === '.' || authority === '..') {
    return false;
  }
  return /^[A-Za-z0-9._-]+$/.test(authority);
}

function isSupportedSriAlgorithm(value: string): value is SriAlgorithm {
  return value === 'sha256' || value === 'sha384' || value === 'sha512';
}

function isValidBase64ForByteLength(digest: string, expectedByteLength: number): boolean {
  if (!digest || digest.length % 4 !== 0) {
    return false;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(digest)) {
    return false;
  }
  const paddingCount = digest.endsWith('==') ? 2 : digest.endsWith('=') ? 1 : 0;
  const actualByteLength = (digest.length / 4) * 3 - paddingCount;
  return actualByteLength === expectedByteLength;
}

function toOwnedUint8Array(payload: string | Uint8Array | ArrayBuffer): Uint8Array<ArrayBuffer> {
  if (typeof payload === 'string') {
    const encoded = new TextEncoder().encode(payload);
    return new Uint8Array(encoded);
  }
  if (payload instanceof ArrayBuffer) {
    return new Uint8Array(payload.slice(0));
  }
  const copy = new Uint8Array(payload.byteLength);
  copy.set(payload);
  return copy;
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const hasB1 = i + 1 < bytes.length;
    const hasB2 = i + 2 < bytes.length;
    const b1 = hasB1 ? bytes[i + 1] : 0;
    const b2 = hasB2 ? bytes[i + 2] : 0;

    const triplet = (b0 << 16) | (b1 << 8) | b2;
    result += BASE64_ALPHABET[(triplet >> 18) & 0x3f];
    result += BASE64_ALPHABET[(triplet >> 12) & 0x3f];
    result += hasB1 ? BASE64_ALPHABET[(triplet >> 6) & 0x3f] : '=';
    result += hasB2 ? BASE64_ALPHABET[triplet & 0x3f] : '=';
  }
  return result;
}

function selectStrongestDigest(digests: ParsedSriDigest[]): ParsedSriDigest {
  let strongest = digests[0];
  for (let i = 1; i < digests.length; i++) {
    if (SRI_ALGORITHM_STRENGTH[digests[i].algorithm] > SRI_ALGORITHM_STRENGTH[strongest.algorithm]) {
      strongest = digests[i];
    }
  }
  return strongest;
}

function constantTimeStringEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}
