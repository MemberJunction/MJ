/**
 * Open-axis slug sanitizer preventing CSS IACVT (invalid at computed-value time) custom property references.
 */

const SAFE_AXIS_SLUG_RE = /^[a-z0-9-]+$/;

/**
 * Validates open-axis names (`Tone`, `VisualRole`, `Level`, `Density`, `Elevation`, `Padding`, `Radius`)
 * so null, undefined, empty, or malformed values fall back cleanly to the default token slug.
 */
export function SanitizeAxisSlug(value: string | null | undefined, fallback: string): string {
  if (value == null) {
    return fallback;
  }
  const trimmed = value.trim();
  return SAFE_AXIS_SLUG_RE.test(trimmed) ? trimmed : fallback;
}

/**
 * Trims optional text values and collapses null, undefined, or whitespace-only strings to `null`.
 */
export function SanitizeOptionalText(value: string | null | undefined): string | null {
  if (value == null) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
