/**
 * Pure helpers for the Files form, kept out of the component so they can be unit-tested.
 */

/**
 * Returns true only when `url` resolves (against `baseOrigin`) to an `http:` or `https:` URL
 * and is not a scheme-relative `//host/...` reference. Any other scheme or a malformed URL is
 * refused, so only web URLs reach the viewer, `window.open`, or `fetch`.
 */
export function IsEmbeddableMediaUrl(url: string | null | undefined, baseOrigin: string): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith('//')) return false;
  try {
    const parsed = new URL(trimmed, baseOrigin);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}
