/**
 * @fileoverview Exact-match opt-in for the bundled desktop shell origin (`app://mj-shell`).
 *
 * This module is intentionally free of config and provider imports so CORS middleware can
 * evaluate the opt-in without loading server configuration.
 *
 * SECURITY: `app:` URLs are not special-scheme URLs. `URL.origin` is the string `"null"` for
 * them, so acceptance is an exact string compare against `app://mj-shell` — never a hostname
 * check, never a wildcard, and never any other `app://` host.
 */

/** Serialized origin of the bundled Electron shell. Exact match only. */
export const BUNDLED_DESKTOP_SHELL_ORIGIN = 'app://mj-shell';

const REFERER_CONTINUATION_CHARS = new Set(['/', '?', '#']);

/**
 * Whether `MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN` is the exact string `true`.
 * Any other value, including unset, `"1"`, `"TRUE"`, or surrounding whitespace, is off.
 */
export function IsDesktopShellDevOriginFlagEnabled(env: NodeJS.ProcessEnv): boolean {
  return env.MJ_DEV_AUTH_ALLOW_DESKTOP_ORIGIN === 'true';
}

/**
 * Whether the bundled desktop origin may be treated as a local-dev caller.
 * Requires the explicit flag, a non-production `NODE_ENV`, and local dev auth already enabled.
 * The flag is never inferred.
 */
export function IsDesktopShellDevOriginOptIn(env: NodeJS.ProcessEnv, devAuthEnabled: boolean): boolean {
  if (!devAuthEnabled) {
    return false;
  }
  if (!IsDesktopShellDevOriginFlagEnabled(env)) {
    return false;
  }
  return env.NODE_ENV?.trim().toLowerCase() !== 'production';
}

/** True only when `origin` is exactly `app://mj-shell` (no trim, no case fold, no extra host). */
export function IsExactBundledDesktopShellOrigin(origin: string | undefined): boolean {
  return origin === BUNDLED_DESKTOP_SHELL_ORIGIN;
}

/**
 * True when a Referer value is exactly `app://mj-shell` or that origin plus `/`, `?`, or `#`.
 * `app://mj-shell.evil` and `app://mj-shell@evil` do not match.
 */
export function RefererHasBundledDesktopShellOrigin(referer: string | undefined): boolean {
  if (typeof referer !== 'string') {
    return false;
  }
  const trimmed = referer.trim();
  if (trimmed === BUNDLED_DESKTOP_SHELL_ORIGIN) {
    return true;
  }
  if (!trimmed.startsWith(BUNDLED_DESKTOP_SHELL_ORIGIN)) {
    return false;
  }
  const next = trimmed.charAt(BUNDLED_DESKTOP_SHELL_ORIGIN.length);
  return REFERER_CONTINUATION_CHARS.has(next);
}

/**
 * Whether CORS may credential the request origin as the bundled desktop shell.
 * Callers pass the already-resolved local-dev-auth flag so this helper stays config-free.
 */
export function IsLocalDevDesktopCorsOriginAllowed(
  origin: string | undefined,
  env: NodeJS.ProcessEnv,
  devAuthEnabled: boolean
): boolean {
  return IsExactBundledDesktopShellOrigin(origin) && IsDesktopShellDevOriginOptIn(env, devAuthEnabled);
}
