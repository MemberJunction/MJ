/**
 * Inline SVG icons, provider emblems, and strict HTML/URL/icon sanitizers for L1 DOM controllers.
 * URL and IconClass sanitization rules mirror backend `ValidateConnectedAccountLogoUrl` and
 * `ValidateConnectedAccountIconClass` in `connectedAccountAccess.ts`.
 */

import type { ConnectedAccountDescriptor } from '../types.js';

/** Matches backend `UserConnectedAccountType.IconClass nvarchar(100)`. */
const MAX_ICON_CLASS_LENGTH = 100; // Matches database nvarchar(100) limit in connectedAccountAccess.ts
/** Matches backend `UserConnectedAccountType.LogoURL nvarchar(500)`. */
const MAX_LOGO_URL_LENGTH = 500; // Matches database nvarchar(500) limit in connectedAccountAccess.ts

/** Strict Font Awesome class sequence matching backend `VALID_ICON_CLASS_REGEX`. */
const VALID_ICON_CLASS_REGEX =
  /^(?:fa-(?:solid|regular|light|thin|duotone|brands)|fas|far|fal|fab|fad)(?:\s+fa-[a-z0-9-]+){1,4}$/i;
/** Strict public HTTPS URL pattern rejecting credentials (`@`), whitespace, quotes, angle brackets, and backslashes. */
const SAFE_HTTPS_URL_REGEX = /^https:\/\/[^/?#@\s"'<>\\]+(?::443)?(?:\/[^\s"'<>\\]*)?$/i;
/** Strict same-origin relative path pattern rejecting protocol-relative `//`, `/\`, backslashes, and whitespace. */
const SAFE_RELATIVE_ASSET_REGEX = /^\/(?![/\\])[^\s"'<>\\]+$/;

/** Escapes special HTML characters for safe interpolation into DOM templates. */
export function EscapeHtml(value: string): string {
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/** Extracts 1-2 uppercase initials from a display name for avatar chips. */
export function ExtractInitials(name: string): string {
  const clean = name.replace(/[^a-zA-Z0-9 ]/g, '').trim();
  if (!clean) {
    return '?';
  }
  const words = clean.split(/\s+/);
  if (words.length >= 2 && words[0] && words[1]) {
    return `${words[0][0] ?? ''}${words[1][0] ?? ''}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

/**
 * Returns a sanitized logo URL when strictly `https://` (no credentials/backslashes)
 * or a safe same-origin relative path `/...` (rejecting `//`, `/\`, `..`), else `null`.
 */
export function SanitizeLogoUrl(url: string | null | undefined): string | null {
  if (!url) {
    return null;
  }
  const trimmed = url.trim();
  if (!trimmed || trimmed.length > MAX_LOGO_URL_LENGTH || trimmed.includes('..') || trimmed.includes('\\')) {
    return null;
  }
  if (SAFE_HTTPS_URL_REGEX.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:' && !parsed.username && !parsed.password) {
        return trimmed;
      }
    } catch {
      return null;
    }
    return null;
  }
  if (SAFE_RELATIVE_ASSET_REGEX.test(trimmed)) {
    return trimmed;
  }
  return null;
}

/** Returns a sanitized Font Awesome class string matching strict backend rules, else `null`. */
export function SanitizeIconClass(iconClass: string | null | undefined): string | null {
  if (!iconClass) {
    return null;
  }
  const trimmed = iconClass.trim();
  if (!trimmed || trimmed.length > MAX_ICON_CLASS_LENGTH || !VALID_ICON_CLASS_REGEX.test(trimmed)) {
    return null;
  }
  return trimmed;
}

export const ICON_CLOSE_SVG =
  '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

export const ICON_CLOSE_SM_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

export const ICON_SEARCH_SVG =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>';

export const ICON_CHECK_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>';

export const ICON_SPARKLE_SVG =
  '<svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z"/></svg>';

export const ICON_CHEVRON_DOWN_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';

export const ICON_CHEVRON_RIGHT_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="9 18 15 12 9 6"/></svg>';

export const ICON_PLUG_SVG =
  '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a6 6 0 0 1-12 0V8z"/></svg>';

export const ICON_ALERT_SVG =
  '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>';

/** Returns an inline brand mark SVG for well-known connected account providers, or `null`. */
export function ResolveBuiltInProviderSvg(providerCode: string, providerName: string): string | null {
  const key = `${providerCode} ${providerName}`.toLowerCase();
  if (key.includes('microsoft') || key.includes('m365') || key.includes('office365') || key.includes('outlook')) {
    return '<svg width="20" height="20" viewBox="0 0 21 21" aria-hidden="true"><rect x="1" y="1" width="9" height="9" rx="1.2" fill="#f25022"/><rect x="11" y="1" width="9" height="9" rx="1.2" fill="#7fba00"/><rect x="1" y="11" width="9" height="9" rx="1.2" fill="#00a4ef"/><rect x="11" y="11" width="9" height="9" rx="1.2" fill="#ffb900"/></svg>';
  }
  if (key.includes('google') || key.includes('gmail')) {
    return '<svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true"><path fill="#4285F4" d="M23.5 12.27c0-.85-.08-1.68-.22-2.48H12v4.69h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.56-5.17 3.56-8.83z"/><path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.95-2.91l-3.88-3c-1.07.72-2.45 1.15-4.07 1.15-3.13 0-5.78-2.11-6.73-4.96H1.26v3.1A12 12 0 0 0 12 24z"/><path fill="#FBBC05" d="M5.27 14.28A7.22 7.22 0 0 1 4.9 12c0-.79.14-1.56.37-2.28v-3.1H1.26A12 12 0 0 0 0 12c0 1.94.46 3.77 1.26 5.38l4.01-3.1z"/><path fill="#EA4335" d="M12 4.75c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.26 6.62l4.01 3.1C6.22 6.86 8.87 4.75 12 4.75z"/></svg>';
  }
  if (key.includes('slack')) {
    return '<svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true"><path fill="#E01E5A" d="M6 15a2 2 0 1 1-2-2h2v2zm1 0a2 2 0 1 1 4 0v5a2 2 0 1 1-4 0v-5z"/><path fill="#36C5F0" d="M9 6a2 2 0 1 1 2-2v2H9zm0 1a2 2 0 1 1 0 4H4a2 2 0 1 1 0-4h5z"/><path fill="#2EB67D" d="M18 9a2 2 0 1 1 2 2h-2V9zm-1 0a2 2 0 1 1-4 0V4a2 2 0 1 1 4 0v5z"/><path fill="#ECB22E" d="M15 18a2 2 0 1 1-2 2v-2h2zm0-1a2 2 0 1 1 0-4h5a2 2 0 1 1 0 4h-5z"/></svg>';
  }
  if (key.includes('zoom')) {
    return '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><rect x="2" y="5" width="14" height="14" rx="3.5" fill="#2D8CFF"/><path d="M16 10.2l5.2-3.4a.8.8 0 0 1 1.2.68v9.04a.8.8 0 0 1-1.2.68L16 13.8v-3.6z" fill="#2D8CFF"/></svg>';
  }
  return null;
}

/** Renders the provider emblem container HTML using safe LogoUrl, built-in SVG, Font Awesome, or plug fallback. */
export function RenderProviderEmblemHtml(
  account: ConnectedAccountDescriptor | null,
  small = false,
): string {
  const sizeClass = small ? 'mj-ca-emblem mj-ca-emblem--sm' : 'mj-ca-emblem';
  if (!account) {
    return `<div class="${sizeClass}" aria-hidden="true">${ICON_PLUG_SVG}</div>`;
  }
  const safeUrl = SanitizeLogoUrl(account.LogoUrl);
  if (safeUrl) {
    return `<div class="${sizeClass}" aria-hidden="true"><img src="${EscapeHtml(safeUrl)}" alt="" referrerpolicy="no-referrer" /></div>`;
  }
  const builtIn = ResolveBuiltInProviderSvg(account.ProviderCode, account.ProviderName);
  if (builtIn) {
    return `<div class="${sizeClass}" aria-hidden="true">${builtIn}</div>`;
  }
  const safeIcon = SanitizeIconClass(account.IconClass);
  if (safeIcon) {
    return `<div class="${sizeClass}" aria-hidden="true"><i class="${EscapeHtml(safeIcon)}"></i></div>`;
  }
  return `<div class="${sizeClass}" aria-hidden="true">${ICON_PLUG_SVG}</div>`;
}
