import type { CSSProperties } from 'react';

/**
 * Merges computed `--_mj-*` custom properties with optional caller `style` without prototype pollution.
 */
export function MergeCssVarStyle(
  cssVars: Readonly<Record<string, string>>,
  userStyle?: CSSProperties,
): CSSProperties {
  const merged: Record<string, string | number | undefined> = {};
  for (const [key, value] of Object.entries(cssVars)) {
    if (Object.prototype.hasOwnProperty.call(cssVars, key)) {
      merged[key] = value;
    }
  }
  if (userStyle) {
    Object.assign(merged, userStyle);
  }
  return merged as CSSProperties;
}
