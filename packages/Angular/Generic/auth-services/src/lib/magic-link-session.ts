/** Provider type string for MemberJunction magic-link guest sessions. */
export const MAGIC_LINK_PROVIDER_TYPE = 'magic-link';

/** sessionStorage key holding the magic-link session token for this tab. */
export const MAGIC_LINK_TOKEN_STORAGE_KEY = 'mj_magic_link_token';

/**
 * True if a magic-link session token is present for this page load — either
 * arriving in the URL fragment (`#token=<jwt>`, from the redeem redirect) or
 * already stashed in sessionStorage from earlier in this tab.
 *
 * Kept dependency-free so preload and `AuthServicesModule.ForRoot` can detect
 * magic-link sessions without eagerly importing `MJMagicLinkProvider`.
 */
export function HasMagicLinkSessionToken(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  try {
    const hash = window.location?.hash ?? '';
    const fragment = hash.startsWith('#') ? hash.slice(1) : hash;
    if (new URLSearchParams(fragment).get('token')) {
      return true;
    }
    return !!window.sessionStorage?.getItem(MAGIC_LINK_TOKEN_STORAGE_KEY);
  } catch {
    return false;
  }
}

/**
 * A short identifier for this tab's magic-link session, derived from its session token, or null
 * when the tab holds no token. A new invitation, or a sign-out followed by another visitor, brings
 * a new token and so a new identifier: tab-scoped state keyed by it never passes from one visitor
 * to the next, which matters because every anonymous visitor signs in as the same user. A 32-bit
 * FNV-1a hash, so the token cannot be read back from it.
 */
export function GetMagicLinkSessionScope(): string | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const token = window.sessionStorage?.getItem(MAGIC_LINK_TOKEN_STORAGE_KEY);
    return token ? hashSessionToken(token) : null;
  } catch {
    return null;
  }
}

/** 32-bit FNV-1a over the token's UTF-16 code units, as 8 hex digits. */
function hashSessionToken(token: string): string {
  const FNV_OFFSET_BASIS = 0x811c9dc5;
  const FNV_PRIME = 0x01000193;
  let hash = FNV_OFFSET_BASIS;
  for (let i = 0; i < token.length; i++) {
    hash ^= token.charCodeAt(i);
    hash = Math.imul(hash, FNV_PRIME);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
