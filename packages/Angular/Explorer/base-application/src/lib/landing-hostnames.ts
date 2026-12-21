import { LogStatus } from '@memberjunction/core';

/**
 * Hostname-based default landing resolution for Explorer applications.
 *
 * Applications declare which hostnames should land on them via an app-scoped
 * `MJ: Application Settings` row named {@link APPLICATION_LANDING_HOSTNAMES_SETTING}.
 * Supported value formats:
 * - JSON string array: `["portal.example.com", "*.portal.example.com"]`
 * - Comma-, whitespace-, or newline-separated patterns: `"portal.example.com, *.portal.example.com"`
 *
 * Pattern rules:
 * - An exact pattern (e.g. `portal.example.com` or `dev.portal.example.com`)
 *   matches only that exact hostname (case-insensitive, ignoring trailing dot).
 * - A wildcard pattern (`*.example.com`) matches any subdomain of that
 *   root domain (`portal.example.com`, `a.b.example.com`), and does
 *   not match the apex (`example.com`) or unrelated suffix domains (`notexample.com`).
 *
 * Workspace override behavior:
 * - By default, when a bare-root (`/`) visit matches an application's `LandingHostnames`,
 *   that application takes precedence over a user's saved workspace tabs from other apps.
 * - Set an app-scoped `MJ: Application Settings` row named
 *   {@link APPLICATION_LANDING_HOSTNAMES_OVERRIDE_WORKSPACE_SETTING} to `'false'`
 *   when a hostname-matched app (for example, an internal Explorer domain) should still
 *   restore the user's saved workspace tabs instead.
 */

/** `MJ: Application Settings` key storing hostname patterns for bare-root app landing. */
export const APPLICATION_LANDING_HOSTNAMES_SETTING = 'LandingHostnames';

/**
 * Optional app-scoped `MJ: Application Settings` boolean key controlling whether a
 * `LandingHostnames` match takes precedence over saved workspace tabs on bare-root (`/`) visits.
 * Defaults to `true` when omitted.
 */
export const APPLICATION_LANDING_HOSTNAMES_OVERRIDE_WORKSPACE_SETTING = 'LandingHostnamesOverrideWorkspace';

/** Specificity of a hostname pattern match (`'exact'` outranks `'wildcard'`). */
export type HostnameMatchKind = 'exact' | 'wildcard';

function normalizeHostname(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/, '');
}

/**
 * Parses a raw `LandingHostnamesOverrideWorkspace` setting value.
 * Defaults to `true` when unset or unrecognized; returns `false` for `'false'`, `'0'`, `'no'`, or `'off'`.
 */
export function ParseLandingHostnameOverrideWorkspace(raw: string | null | undefined): boolean {
  if (!raw) {
    return true;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
    return false;
  }
  return true;
}

/**
 * Parses a raw `LandingHostnames` setting value into normalized non-empty patterns.
 * Accepts a JSON string array or a comma/whitespace-separated list.
 */
export function ParseLandingHostnamePatterns(raw: string | null | undefined): string[] {
  if (!raw) {
    return [];
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return [];
  }

  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((entry): entry is string => typeof entry === 'string')
          .map((entry) => entry.trim())
          .filter((entry) => entry.length > 0);
      }
      LogStatus(`LandingHostnames setting value "${trimmed}" parsed as JSON but was not a string array; ignoring.`);
      return [];
    } catch {
      LogStatus(`LandingHostnames setting value "${trimmed}" starts with '[' but is not valid JSON; ignoring.`);
      return [];
    }
  }

  return trimmed
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Tests whether `hostname` matches a single exact or `*.`-prefixed wildcard pattern.
 */
export function MatchLandingHostname(hostname: string, pattern: string): HostnameMatchKind | null {
  const normalizedHost = normalizeHostname(hostname);
  const normalizedPattern = normalizeHostname(pattern);
  if (!normalizedHost || !normalizedPattern) {
    return null;
  }

  if (normalizedPattern.startsWith('*.')) {
    const baseDomain = normalizedPattern.slice(2);
    if (!baseDomain) {
      return null;
    }
    return normalizedHost.endsWith(`.${baseDomain}`) ? 'wildcard' : null;
  }

  return normalizedHost === normalizedPattern ? 'exact' : null;
}

/**
 * Returns the strongest match kind (`'exact'` over `'wildcard'`) across `patterns`,
 * or `null` if none match.
 */
export function BestLandingHostnameMatch(
  hostname: string,
  patterns: readonly string[]
): HostnameMatchKind | null {
  let best: HostnameMatchKind | null = null;
  for (const pattern of patterns) {
    const match = MatchLandingHostname(hostname, pattern);
    if (match === 'exact') {
      return 'exact';
    }
    if (match === 'wildcard') {
      best = 'wildcard';
    }
  }
  return best;
}
