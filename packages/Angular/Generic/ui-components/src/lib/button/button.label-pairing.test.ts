import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Label/fill pairing contract for the filled mjButton variants (MJ#3372).
 *
 * Every filled state must draw its label with the on-color token that `_tokens.scss` pairs with
 * the fill it paints. Those pairs are measured for WCAG AA in both themes by
 * `ng-shared-generic`'s `on-color-contrast.test.ts`; this test pins the other half — that
 * `button.scss` actually uses them. Together they make the MJ#3372 bug shapes fail a test:
 * - a theme-flipping text token (`--mj-text-inverse`) on a fill that does not flip;
 * - a hover/active fill with no measured pair (the old `--mj-status-*-text` text token used as a fill);
 * - a pressed state expressed as `opacity`, which composites the label toward the page and so
 *   cannot be measured from tokens at all.
 *
 * Checks read the innermost fallback of each declaration: that is the stock value when no host
 * sets the public `--mj-button-*` override. This is a source-level contract on `button.scss`,
 * not a rendered-DOM test: jsdom resolves neither `:hover` nor custom properties.
 */
const PAIRS: ReadonlyArray<{ variant: string; on: string; rest: string; hover: string; active: string }> = [
  { variant: 'primary', on: '--mj-brand-on-primary', rest: '--mj-brand-primary', hover: '--mj-brand-primary-hover', active: '--mj-brand-primary-active' },
  { variant: 'success', on: '--mj-status-on-success', rest: '--mj-status-success', hover: '--mj-status-success-hover', active: '--mj-status-success-hover' },
  { variant: 'warning', on: '--mj-status-on-warning', rest: '--mj-status-warning', hover: '--mj-status-warning-hover', active: '--mj-status-warning-hover' },
  { variant: 'danger', on: '--mj-status-on-error', rest: '--mj-status-error', hover: '--mj-status-error-hover', active: '--mj-status-error-hover' },
];

/** Returns the body of the first `{ ... }` block that starts at or after `from`, honoring nesting. */
function blockAt(source: string, from: number): string {
  const open = source.indexOf('{', from);
  let depth = 0;
  for (let i = open; i < source.length; i++) {
    if (source[i] === '{') depth++;
    if (source[i] === '}' && --depth === 0) return source.slice(open + 1, i);
  }
  throw new Error(`Unbalanced block after offset ${from}`);
}

function variantBlock(scss: string, selector: string): string {
  const at = scss.indexOf(`${selector} {`);
  if (at === -1) throw new Error(`${selector} not found in button.scss`);
  return blockAt(scss, at);
}

function stateBlock(block: string, state: 'hover' | 'active'): string {
  const at = block.indexOf(`&:${state}:not(`);
  if (at === -1) throw new Error(`&:${state} rule not found`);
  return blockAt(block, at);
}

/** The innermost (last) custom property a declaration falls back to — its stock value. */
function innermostVar(block: string, property: string): string {
  const decl = new RegExp(`(?:^|[\\s;{])${property.replace(/[-]/g, '\\-')}:\\s*([^;]+);`).exec(block);
  if (!decl) throw new Error(`${property} not declared`);
  const vars = Array.from(decl[1].matchAll(/var\((--_?mj-[a-z0-9-]+)/g)).map((m) => m[1]);
  if (vars.length === 0) throw new Error(`${property} has no var() fallback: ${decl[1]}`);
  return vars[vars.length - 1];
}

describe('ui-components stylesheets: filled mjButton labels use the on-color paired with their fill (MJ#3372)', () => {
  const scss = readFileSync(join(__dirname, 'button.scss'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

  it('never draws a label with --mj-text-inverse, which flips by theme while status fills do not', () => {
    expect(scss).not.toContain('--mj-text-inverse');
  });

  for (const pair of PAIRS) {
    describe(`.mj-btn--${pair.variant}`, () => {
      const block = variantBlock(scss, `.mj-btn--${pair.variant}`);

      it(`rest: ${pair.on} on ${pair.rest}`, () => {
        expect(innermostVar(block, '--_mj-button-bg')).toBe(pair.rest);
        expect(innermostVar(block, '--_mj-button-text')).toBe(pair.on);
      });

      it(`hover: label stays ${pair.on} on ${pair.hover}`, () => {
        const hover = stateBlock(block, 'hover');
        expect(innermostVar(hover, 'background')).toBe(pair.hover);
        expect(innermostVar(hover, 'color')).toBe('--_mj-button-text');
      });

      it(`active: label stays ${pair.on} on ${pair.active}, with no opacity composite by default`, () => {
        const active = stateBlock(block, 'active');
        expect(innermostVar(active, 'background')).toBe(pair.active);
        expect(innermostVar(active, 'color')).toBe('--_mj-button-text');
        const opacity = /(?:^|[\s;{])opacity:\s*var\([^,]+,\s*([0-9.]+)\)/.exec(active);
        if (opacity) expect(Number(opacity[1]), 'stock :active opacity').toBe(1);
      });
    });
  }

  it('.mj-btn--selected rests on brand-primary and hovers on brand-primary-hover, under --mj-brand-on-primary', () => {
    const block = variantBlock(scss, '.mj-btn--selected');
    expect(innermostVar(block, '--_mj-button-bg')).toBe('--mj-brand-primary');
    expect(innermostVar(block, '--_mj-button-text')).toBe('--mj-brand-on-primary');
    const hover = stateBlock(block, 'hover');
    expect(innermostVar(hover, 'background')).toBe('--mj-brand-primary-hover');
    expect(innermostVar(hover, 'color')).toBe('--mj-brand-on-primary');
  });

  it('.mj-btn--outline fills with brand-primary on hover/active under --mj-brand-on-primary', () => {
    const block = variantBlock(scss, '.mj-btn--outline');
    const hover = stateBlock(block, 'hover');
    const active = stateBlock(block, 'active');
    expect(innermostVar(hover, 'background')).toBe('--mj-brand-primary');
    expect(innermostVar(hover, 'color')).toBe('--mj-brand-on-primary');
    expect(innermostVar(active, 'background')).toBe('--mj-brand-primary-active');
    expect(innermostVar(active, 'color')).toBe('--mj-brand-on-primary');
  });
});
