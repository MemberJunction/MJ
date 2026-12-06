import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * WCAG AA contract for the "on" tokens in `_tokens.scss` (MJ#3372).
 *
 * An `--mj-*-on-*` token names the label color that stays legible on one specific solid fill. The
 * filled mjButton variants, and every badge or chip that paints a solid brand/status fill, pair a
 * fill with its on-color. This test resolves each pair to hex in BOTH themes and requires 4.5:1 —
 * the normal-text bar, because a 14px semibold button label is not WCAG "large text".
 *
 * It exists because both failure shapes in MJ#3372 were token-only and invisible to a style test:
 * a fill that moves in dark while its label does not (`--mj-brand-primary`), and a label that flips
 * by theme while its fill does not (`--mj-text-inverse` on `--mj-status-*`).
 */
const AA_TEXT = 4.5;

/** Each fill a filled control paints at rest, hover and active, with the on-color drawn over it. */
const ON_COLOR_PAIRS: ReadonlyArray<{ fill: string; on: string }> = [
  { fill: '--mj-brand-primary', on: '--mj-brand-on-primary' },
  { fill: '--mj-brand-primary-hover', on: '--mj-brand-on-primary' },
  { fill: '--mj-brand-primary-active', on: '--mj-brand-on-primary' },
  { fill: '--mj-status-success', on: '--mj-status-on-success' },
  { fill: '--mj-status-success-hover', on: '--mj-status-on-success' },
  { fill: '--mj-status-warning', on: '--mj-status-on-warning' },
  { fill: '--mj-status-warning-hover', on: '--mj-status-on-warning' },
  { fill: '--mj-status-error', on: '--mj-status-on-error' },
  { fill: '--mj-status-error-hover', on: '--mj-status-on-error' },
  // No info button variant, but solid info badges/chips paint this pair.
  { fill: '--mj-status-info', on: '--mj-status-on-info' },
  // check-on-color-pairing.sh allows --mj-text-inverse on the brand fill (it flips with the brand
  // ramp), and many component buttons use it there; this pins that allowance in every state.
  { fill: '--mj-brand-primary', on: '--mj-text-inverse' },
  { fill: '--mj-brand-primary-hover', on: '--mj-text-inverse' },
  { fill: '--mj-brand-primary-active', on: '--mj-text-inverse' },
];

function extractVars(block: string): Map<string, string> {
  const map = new Map<string, string>();
  const uncommented = block.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const match of uncommented.matchAll(/(--mj-[a-z0-9-]+):\s*([^;]+);/g)) {
    map.set(match[1], match[2].trim());
  }
  return map;
}

/** Follows `var(--x)` references until a hex literal. Throws on anything else so a pair is never silently skipped. */
function resolveHex(name: string, vars: Map<string, string>, seen: string[] = []): string {
  if (seen.includes(name)) {
    throw new Error(`Cycle resolving ${[...seen, name].join(' -> ')}`);
  }
  const value = vars.get(name);
  if (value === undefined) {
    throw new Error(`${name} is not declared`);
  }
  if (/^#[0-9a-f]{6}$/i.test(value)) {
    return value.toLowerCase();
  }
  const ref = /^var\((--mj-[a-z0-9-]+)\)$/.exec(value);
  if (!ref) {
    throw new Error(`${name} resolves to "${value}", which this contract cannot measure; point it at a hex primitive`);
  }
  return resolveHex(ref[1], vars, [...seen, name]);
}

function relativeLuminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(a: string, b: string): number {
  const [hi, lo] = [relativeLuminance(a), relativeLuminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

describe('design tokens: on-colors clear WCAG AA on their fills in both themes (MJ#3372)', () => {
  const tokens = readFileSync(resolve(__dirname, '../lib/_tokens.scss'), 'utf8');
  const darkStart = tokens.indexOf('[data-theme="dark"] {');
  const coarseStart = tokens.indexOf('@media (pointer: coarse)');
  // A missing anchor makes slice() silently read the wrong span (slice(x, -1) runs to the end of
  // the file), so the contract would measure tokens it never meant to.
  if (darkStart === -1) throw new Error('_tokens.scss has no `[data-theme="dark"] {` block');
  if (coarseStart === -1 || coarseStart < darkStart) {
    throw new Error('_tokens.scss has no `@media (pointer: coarse)` block after the dark block');
  }
  const rootVars = extractVars(tokens.slice(tokens.indexOf(':root {'), darkStart));
  // Dark inherits every :root declaration it does not re-declare, exactly as the cascade does.
  const darkVars = new Map([...rootVars, ...extractVars(tokens.slice(darkStart, coarseStart))]);
  const themes = [
    ['light', rootVars],
    ['dark', darkVars],
  ] as const;

  for (const [theme, vars] of themes) {
    for (const { fill, on } of ON_COLOR_PAIRS) {
      it(`${theme}: ${on} on ${fill} >= ${AA_TEXT}:1`, () => {
        const ratio = contrastRatio(resolveHex(on, vars), resolveHex(fill, vars));
        // Compare the unrounded ratio: rounding would pass 4.496:1, which fails WCAG AA.
        expect(ratio, `${on} on ${fill} in ${theme}`).toBeGreaterThanOrEqual(AA_TEXT);
      });
    }
  }
});
