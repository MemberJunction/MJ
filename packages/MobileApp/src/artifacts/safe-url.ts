/**
 * @fileoverview Strict URL and image URI validation helpers shared across all MobileApp
 * artifact, document, slide, Markdown, and HTML renderers.
 *
 * Prevents untrusted artifact links from invoking dangerous OS schemes (`javascript:`,
 * `data:`, `file:`, `tel:`, `sms:`, or arbitrary custom URL schemes).
 */

import { Linking } from 'react-native';

const SAFE_EXTERNAL_URL_RE = /^https?:\/\/[^\s\u0000-\u001F\u007F]+$/i;
const SAFE_DATA_IMAGE_URI_RE = /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[A-Za-z0-9+/=\s]+$/i;

/**
 * Returns `true` strictly for well-formed `http://` or `https://` URLs with no control
 * characters or whitespace. Blocks `javascript:`, `data:`, `file:`, `tel:`, `sms:`,
 * `mailto:`, and arbitrary deep-link schemes.
 */
export function IsSafeExternalUrl(raw: string | null | undefined): boolean {
    const trimmed = (raw ?? '').trim();
    if (!trimmed || !SAFE_EXTERNAL_URL_RE.test(trimmed)) {
        return false;
    }
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

/**
 * Returns `true` for renderable image URIs: strictly `http(s)://` URLs or self-contained
 * base64 raster data URIs (`png`, `jpeg`, `gif`, `webp`). Blocks `javascript:`, `file:`,
 * `data:text/html`, and scriptable `data:image/svg+xml`.
 */
export function IsSafeImageUri(raw: string | null | undefined): boolean {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) return false;
    if (IsSafeExternalUrl(trimmed)) return true;
    return SAFE_DATA_IMAGE_URI_RE.test(trimmed);
}

/**
 * Opens an external URL in the OS browser ONLY after passing {@link IsSafeExternalUrl}.
 * Silently ignores blocked or malformed URLs.
 */
export function OpenSafeExternalUrl(raw: string | null | undefined): void {
    const trimmed = (raw ?? '').trim();
    if (!IsSafeExternalUrl(trimmed)) {
        return;
    }
    Linking.openURL(trimmed).catch(() => {
        // Non-fatal external open failure.
    });
}
