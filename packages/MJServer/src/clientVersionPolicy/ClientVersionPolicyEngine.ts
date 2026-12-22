/**
 * @fileoverview Pure SemVer 2.0.0 comparison, sanitization, and rule resolution for the
 * public unauthenticated `GET /client-version-policy` endpoint.
 *
 * Contains zero PII or secrets; fails safe (non-forcing) on unknown platforms, invalid SemVer
 * inputs, or unconfigured policy rules.
 *
 * @module @memberjunction/server/clientVersionPolicy
 */

import { NormalizeAppSlug, NormalizePublicExplorerUrl } from '../auth/LoginScreenEngine.js';
import {
  ParseClientVersionPolicyFromEnv,
  SUPPORTED_CLIENT_PLATFORMS,
  type ClientVersionPlatform,
  type ClientVersionPolicyConfig,
  type ClientVersionPolicyRule,
  type ClientVersionPolicyScopeConfig,
} from '../clientVersionPolicyConfigUnits.js';

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const NUMERIC_IDENTIFIER_PATTERN = /^\d+$/;
const UNSAFE_MESSAGE_CHARS = /[\u0000-\u001f\u007f<>]/g;
const MAX_POLICY_MESSAGE_LENGTH = 500; // Bounds public update notice copy to prevent oversized pre-auth payloads
const MAX_POLICY_URL_LENGTH = 2048; // Standard safe URL length ceiling for store and release-notes links
const ALLOWED_UPDATE_URL_PROTOCOLS = new Set(['https:', 'itms-apps:', 'market:']);
const ALLOWED_RELEASE_NOTES_PROTOCOLS = new Set(['https:']);

/** Parsed SemVer 2.0.0 components used for deterministic version policy comparison. */
export interface ParsedClientSemVer {
  readonly Major: number;
  readonly Minor: number;
  readonly Patch: number;
  readonly Prerelease: readonly (string | number)[];
}

/** Input query parameters evaluated by {@link EvaluateClientVersionPolicy}. */
export interface ClientVersionPolicyQuery {
  readonly Platform?: unknown;
  readonly AppSlug?: unknown;
  readonly CurrentVersion?: unknown;
}

/**
 * Strictly public JSON payload returned by `GET /client-version-policy`.
 * Never includes internal record IDs, tenant secrets, or PII.
 */
export interface ClientVersionPolicyResponse {
  // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
  readonly minSupportedVersion: string | null;
  // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
  readonly recommendedVersion: string | null;
  // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
  readonly updateUrl: string | null;
  // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
  readonly releaseNotesUrl: string | null;
  // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
  readonly forceUpdate: boolean;
  // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
  readonly message: string | null;
  // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
  readonly explorerUrl: string | null;
}

/** Safe non-forcing response returned when unconfigured, on unknown platform, or on error. */
export const DEFAULT_CLIENT_VERSION_POLICY_RESPONSE: Readonly<ClientVersionPolicyResponse> = {
  minSupportedVersion: null,
  recommendedVersion: null,
  updateUrl: null,
  releaseNotesUrl: null,
  forceUpdate: false,
  message: null,
  explorerUrl: null,
};

/** Optional external policy overrides (e.g., from `mj.config.cjs`, metadata, or env). */
export interface EvaluateClientVersionPolicyOptions {
  /** Base policy config from `mj.config.cjs` (`configInfo.clientVersionPolicy`). */
  readonly Config?: ClientVersionPolicyConfig | null;
  /** Optional metadata-sourced rule override for the matched `(platform, appSlug)`. */
  readonly MetadataRule?: ClientVersionPolicyRule | null;
  /** Environment bag checked for `MJ_CLIENT_*` overrides (defaults to `process.env`). */
  readonly Env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Validates and normalizes `?platform=` against the closed set of 5 native platforms
 * (`ios | android | macos | windows | linux`). Rejects arrays and unknown values with `null`.
 */
export function NormalizeClientPlatform(raw: unknown): ClientVersionPlatform | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  return (SUPPORTED_CLIENT_PLATFORMS as readonly string[]).includes(normalized)
    ? (normalized as ClientVersionPlatform)
    : null;
}

/**
 * Parses a SemVer 2.0.0 string (optional leading `v`, prerelease tags, and `+build` metadata).
 * Returns `null` when malformed or non-string.
 */
export function ParseClientSemVer(raw: unknown): ParsedClientSemVer | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const match = SEMVER_PATTERN.exec(raw.trim());
  if (!match) {
    return null;
  }
  const prereleaseRaw = match[4];
  const prerelease: (string | number)[] = prereleaseRaw
    ? prereleaseRaw.split('.').map((part) => (NUMERIC_IDENTIFIER_PATTERN.test(part) ? Number(part) : part))
    : [];
  return {
    Major: Number(match[1]),
    Minor: Number(match[2]),
    Patch: Number(match[3]),
    Prerelease: prerelease,
  };
}

/**
 * Compares two SemVer 2.0.0 strings (`-1` when `left < right`, `0` when equal, `1` when greater,
 * or `null` if either value is not valid SemVer).
 */
export function CompareClientSemVer(left: unknown, right: unknown): -1 | 0 | 1 | null {
  const parsedLeft = ParseClientSemVer(left);
  const parsedRight = ParseClientSemVer(right);
  if (!parsedLeft || !parsedRight) {
    return null;
  }
  if (parsedLeft.Major !== parsedRight.Major) {
    return parsedLeft.Major < parsedRight.Major ? -1 : 1;
  }
  if (parsedLeft.Minor !== parsedRight.Minor) {
    return parsedLeft.Minor < parsedRight.Minor ? -1 : 1;
  }
  if (parsedLeft.Patch !== parsedRight.Patch) {
    return parsedLeft.Patch < parsedRight.Patch ? -1 : 1;
  }
  return comparePrerelease(parsedLeft.Prerelease, parsedRight.Prerelease);
}

/**
 * Evaluates a `GET /client-version-policy` query against configured policy rules (`mj.config.cjs`,
 * optional metadata rule, and `MJ_CLIENT_*` env overrides).
 *
 * Safety invariants:
 * - Unknown platform → safe non-forcing default (`forceUpdate: false`, all fields `null`).
 * - Unconfigured policy → safe non-forcing default.
 * - Invalid or missing `currentVersion` → never forces an update (`forceUpdate: false`).
 * - Unsafe `updateUrl`/`releaseNotesUrl` schemes (`javascript:`, `data:`, etc.) are stripped to `null`.
 */
export function EvaluateClientVersionPolicy(
  query: ClientVersionPolicyQuery,
  options: EvaluateClientVersionPolicyOptions = {},
): ClientVersionPolicyResponse {
  const platform = NormalizeClientPlatform(query.Platform);
  if (!platform) {
    return { ...DEFAULT_CLIENT_VERSION_POLICY_RESPONSE };
  }

  const env = options.Env ?? process.env;
  const explorerUrl = NormalizePublicExplorerUrl(env['MJ_EXPLORER_URL']);
  const appSlug = NormalizeAppSlug(query.AppSlug);
  const envConfig = ParseClientVersionPolicyFromEnv(env);
  const effectiveRule = mergeEffectiveRule(options.Config ?? null, envConfig, options.MetadataRule ?? null, platform, appSlug);

  const minSupportedVersion = normalizeValidSemVer(effectiveRule.minSupportedVersion);
  const recommendedVersion = normalizeValidSemVer(effectiveRule.recommendedVersion);
  const updateUrl = sanitizePolicyUrl(effectiveRule.updateUrl, ALLOWED_UPDATE_URL_PROTOCOLS);
  const releaseNotesUrl = sanitizePolicyUrl(effectiveRule.releaseNotesUrl, ALLOWED_RELEASE_NOTES_PROTOCOLS);
  const customMessage = sanitizePolicyMessage(effectiveRule.message);
  const customRecommendedMessage = sanitizePolicyMessage(effectiveRule.recommendedMessage);

  const currentVersion = normalizeValidSemVer(query.CurrentVersion);
  const belowMin =
    currentVersion !== null &&
    minSupportedVersion !== null &&
    CompareClientSemVer(currentVersion, minSupportedVersion) === -1;
  const belowRecommended =
    !belowMin &&
    currentVersion !== null &&
    recommendedVersion !== null &&
    CompareClientSemVer(currentVersion, recommendedVersion) === -1;

  const message = resolveResponseMessage({
    BelowMin: belowMin,
    BelowRecommended: belowRecommended,
    MinSupportedVersion: minSupportedVersion,
    RecommendedVersion: recommendedVersion,
    CustomMessage: customMessage,
    CustomRecommendedMessage: customRecommendedMessage,
  });

  return {
    minSupportedVersion,
    recommendedVersion,
    updateUrl,
    releaseNotesUrl,
    forceUpdate: belowMin,
    message,
    explorerUrl,
  };
}

function mergeEffectiveRule(
  fileConfig: ClientVersionPolicyConfig | null,
  envConfig: ClientVersionPolicyConfig,
  metadataRule: ClientVersionPolicyRule | null,
  platform: ClientVersionPlatform,
  appSlug: string | null,
): ClientVersionPolicyRule {
  const fileScopeRule = extractScopeRule(fileConfig, platform);
  const fileAppRule = extractAppRule(fileConfig, appSlug, platform);
  const envScopeRule = extractScopeRule(envConfig, platform);
  const envAppRule = extractAppRule(envConfig, appSlug, platform);

  return {
    ...fileScopeRule,
    ...fileAppRule,
    ...(metadataRule ?? {}),
    ...envScopeRule,
    ...envAppRule,
  };
}

function extractScopeRule(
  scope: ClientVersionPolicyScopeConfig | null | undefined,
  platform: ClientVersionPlatform,
): ClientVersionPolicyRule {
  if (!scope) {
    return {};
  }
  return {
    ...(scope.default ?? {}),
    ...(scope.platforms?.[platform] ?? {}),
  };
}

function extractAppRule(
  config: ClientVersionPolicyConfig | null | undefined,
  appSlug: string | null,
  platform: ClientVersionPlatform,
): ClientVersionPolicyRule {
  if (!appSlug || !config?.apps) {
    return {};
  }
  const direct = config.apps[appSlug];
  if (direct) {
    return extractScopeRule(direct, platform);
  }
  for (const [key, value] of Object.entries(config.apps)) {
    if (key.trim().toLowerCase() === appSlug) {
      return extractScopeRule(value, platform);
    }
  }
  return {};
}

function resolveResponseMessage(input: {
  readonly BelowMin: boolean;
  readonly BelowRecommended: boolean;
  readonly MinSupportedVersion: string | null;
  readonly RecommendedVersion: string | null;
  readonly CustomMessage: string | null;
  readonly CustomRecommendedMessage: string | null;
}): string | null {
  if (input.BelowMin) {
    return (
      input.CustomMessage ??
      `Please update to version ${input.MinSupportedVersion ?? 'the latest release'} or newer to continue.`
    );
  }
  if (input.BelowRecommended) {
    return (
      input.CustomRecommendedMessage ??
      input.CustomMessage ??
      `Version ${input.RecommendedVersion ?? 'a newer release'} is available.`
    );
  }
  return null;
}

function normalizeValidSemVer(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || !ParseClientSemVer(trimmed)) {
    return null;
  }
  return trimmed.replace(/^v/i, '');
}

function sanitizePolicyUrl(raw: unknown, allowedProtocols: ReadonlySet<string>): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_POLICY_URL_LENGTH) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    if (allowedProtocols.has(protocol)) {
      return trimmed;
    }
    if (
      protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
    ) {
      return trimmed;
    }
    return null;
  } catch {
    return null;
  }
}

function sanitizePolicyMessage(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const cleaned = raw.replace(UNSAFE_MESSAGE_CHARS, '').trim().slice(0, MAX_POLICY_MESSAGE_LENGTH);
  return cleaned.length > 0 ? cleaned : null;
}

function comparePrerelease(left: readonly (string | number)[], right: readonly (string | number)[]): -1 | 0 | 1 {
  if (left.length === 0 && right.length === 0) {
    return 0;
  }
  if (left.length === 0) {
    return 1;
  }
  if (right.length === 0) {
    return -1;
  }
  const len = Math.min(left.length, right.length);
  for (let i = 0; i < len; i++) {
    const a = left[i];
    const b = right[i];
    if (a === b) {
      continue;
    }
    const aIsNum = typeof a === 'number';
    const bIsNum = typeof b === 'number';
    if (aIsNum && bIsNum) {
      return a < b ? -1 : 1;
    }
    if (aIsNum !== bIsNum) {
      return aIsNum ? -1 : 1;
    }
    return String(a) < String(b) ? -1 : 1;
  }
  if (left.length === right.length) {
    return 0;
  }
  return left.length < right.length ? -1 : 1;
}
