/**
 * Ephemeral pre-login return URL stash (`sessionStorage`) allowing deep links such as
 * `/app/inbox?notification=<id>` to survive interactive OAuth/OIDC redirects across
 * MSAL, Auth0, Okta, Cognito, and WorkOS without introducing open-redirect vulnerabilities.
 *
 * Uses `sessionStorage` intentionally: this is short-lived, single-tab, pre-authentication
 * handshake state (NOT a user preference — user preferences always go through `UserInfoEngine`).
 */

export const POST_LOGIN_RETURN_URL_STORAGE_KEY = 'mj.auth.postLoginReturnUrl.v1';
/** 15-minute expiry covers slow IdP/MFA redirects while preventing stale return URLs from firing later. */
const DEFAULT_TTL_MS = 15 * 60 * 1000;

interface StashedReturnUrlEnvelope {
  readonly Url: string;
  readonly ExpiresAt: number;
}

/**
 * Validates that a candidate post-login return URL is a safe same-origin relative path.
 * Blocks protocol-relative URLs (`//evil.com`), backslashes (`/\evil.com`), absolute schemes
 * (`https://...`, `javascript:...`), control characters, and OAuth callback paths.
 */
export function ValidateSafePostLoginReturnUrl(candidate: string | null | undefined): string | null {
  if (!candidate || typeof candidate !== 'string') {
    return null;
  }
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('/')) {
    return null;
  }
  if (trimmed.startsWith('//') || trimmed.startsWith('/\\')) {
    return null;
  }
  if (/[\r\n\t\0]/.test(trimmed) || trimmed.includes('\\')) {
    return null;
  }
  // Reject any scheme before the first query/hash delimiter
  const pathOnly = trimmed.split(/[?#]/)[0] ?? '';
  if (pathOnly.includes(':')) {
    return null;
  }
  // Never redirect back onto root bare "/" or OAuth callback routes
  if (pathOnly === '/' && !trimmed.includes('?')) {
    return null;
  }
  if (pathOnly.startsWith('/oauth/callback') || pathOnly.startsWith('/auth/callback')) {
    return null;
  }
  return trimmed;
}

/**
 * Captures the current relative URL (`pathname + search + hash`) into `sessionStorage`
 * prior to triggering an interactive IdP login redirect.
 */
export function StashPostLoginReturnUrl(
  candidateUrl?: string | null,
  storage?: Pick<Storage, 'setItem' | 'removeItem'> | null,
  nowMs: number = Date.now(),
): string | null {
  const store = storage ?? getSafeSessionStorage();
  if (!store) {
    return null;
  }
  const raw =
    candidateUrl !== undefined
      ? candidateUrl
      : typeof window !== 'undefined'
        ? `${window.location.pathname}${window.location.search}${window.location.hash}`
        : null;
  const safe = ValidateSafePostLoginReturnUrl(raw);
  if (!safe) {
    return null;
  }
  const payload: StashedReturnUrlEnvelope = {
    Url: safe,
    ExpiresAt: nowMs + DEFAULT_TTL_MS,
  };
  try {
    store.setItem(POST_LOGIN_RETURN_URL_STORAGE_KEY, JSON.stringify(payload));
    return safe;
  } catch {
    return null;
  }
}

/**
 * Reads and removes a previously stashed post-login return URL if it is still valid and unexpired.
 * Always clears the stored key (one-shot consumption) to prevent redirect loops.
 */
export function ConsumePostLoginReturnUrl(
  storage?: Pick<Storage, 'getItem' | 'removeItem'> | null,
  nowMs: number = Date.now(),
): string | null {
  const store = storage ?? getSafeSessionStorage();
  if (!store) {
    return null;
  }
  let raw: string | null = null;
  try {
    raw = store.getItem(POST_LOGIN_RETURN_URL_STORAGE_KEY);
    store.removeItem(POST_LOGIN_RETURN_URL_STORAGE_KEY);
  } catch {
    return null;
  }
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StashedReturnUrlEnvelope>;
    if (typeof parsed.ExpiresAt !== 'number' || parsed.ExpiresAt < nowMs) {
      return null;
    }
    return ValidateSafePostLoginReturnUrl(parsed.Url);
  } catch {
    return null;
  }
}

/**
 * Clears any stashed post-login return URL (for example on explicit logout).
 */
export function ClearPostLoginReturnUrl(storage?: Pick<Storage, 'removeItem'> | null): void {
  const store = storage ?? getSafeSessionStorage();
  if (!store) {
    return;
  }
  try {
    store.removeItem(POST_LOGIN_RETURN_URL_STORAGE_KEY);
  } catch {
    // Ignore storage access failures in private/sandboxed browsing contexts.
  }
}

function getSafeSessionStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.sessionStorage ? window.sessionStorage : null;
  } catch {
    return null;
  }
}
