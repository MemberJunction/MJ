import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * Contract tests for Workstream 6b tokens in `_tokens.scss` (UNIFIED_PLAN.md Phase 0 / NAMING.md):
 * - Surface & elevation ramp B (`sunken`, `base`, `elevated`, `overlay`)
 * - Sunken has no hover/selected state tokens
 * - Control-height scale `32px / 40px / 52px` on desktop, `44px` for `sm` and `md` under `@media (pointer: coarse)`
 * - Radius role tokens (`--mj-radius-{control,surface,overlay,pill}`)
 * - Ambient layer off by default (`--mj-ambient: none`, `--mj-ambient-strength: 0`)
 * - Dark text tiers re-declared on elevated/overlay surfaces
 * - `.mj-surface-*` classes re-pointing `--mj-text-{secondary,muted,link,link-hover}`
 */
describe('design tokens: WS6b surface ramp, control heights, radius roles, and ambient defaults', () => {
  const tokens = readFileSync(resolve(__dirname, '../lib/_tokens.scss'), 'utf8');
  const rootStart = tokens.indexOf(':root {');
  const darkStart = tokens.indexOf('[data-theme="dark"] {');
  const coarseStart = tokens.indexOf('@media (pointer: coarse)');
  const rootBlock = tokens.slice(rootStart, darkStart);
  const darkBlock = tokens.slice(darkStart, coarseStart);
  const tailBlock = tokens.slice(coarseStart);

  function extractVars(block: string): Map<string, string> {
    const map = new Map<string, string>();
    for (const match of block.matchAll(/(--mj-[a-z0-9-]+):\s*([^;]+);/g)) {
      map.set(match[1], match[2].trim());
    }
    return map;
  }

  const rootVars = extractVars(rootBlock);
  const darkVars = extractVars(darkBlock);

  it('declares the 4 Tier-2 radius role tokens in :root', () => {
    expect(rootVars.get('--mj-radius-control')).toBe('var(--mj-radius-md)');
    expect(rootVars.get('--mj-radius-surface')).toBe('var(--mj-radius-lg)');
    expect(rootVars.get('--mj-radius-overlay')).toBe('var(--mj-radius-lg)');
    expect(rootVars.get('--mj-radius-pill')).toBe('var(--mj-radius-full)');
  });

  it('declares the control-height scale (xs=28 / sm=32 / md=40 / lg=52px) in :root and 44px for xs/sm/md on coarse pointers', () => {
    expect(rootVars.get('--mj-control-height-xs')).toBe('28px');
    expect(rootVars.get('--mj-control-height-sm')).toBe('32px');
    expect(rootVars.get('--mj-control-height-md')).toBe('40px');
    expect(rootVars.get('--mj-control-height-lg')).toBe('52px');

    const coarseBlock = tailBlock.slice(0, tailBlock.indexOf('.mj-surface-sunken'));
    const coarseVars = extractVars(coarseBlock);
    expect(coarseVars.get('--mj-control-height-xs')).toBe('44px');
    expect(coarseVars.get('--mj-control-height-sm')).toBe('44px');
    expect(coarseVars.get('--mj-control-height-md')).toBe('44px');
    expect(coarseVars.has('--mj-control-height-lg')).toBe(false);
  });

  it('declares the icon size scale (xs..xl) and semantic tone aliases in :root', () => {
    expect(rootVars.get('--mj-icon-size-xs')).toBe('12px');
    expect(rootVars.get('--mj-icon-size-sm')).toBe('16px');
    expect(rootVars.get('--mj-icon-size-md')).toBe('20px');
    expect(rootVars.get('--mj-icon-size-lg')).toBe('24px');
    expect(rootVars.get('--mj-icon-size-xl')).toBe('32px');

    expect(rootVars.get('--mj-tone-neutral-bg')).toBe('var(--mj-bg-surface-sunken)');
    expect(rootVars.get('--mj-tone-neutral-text')).toBe('var(--mj-text-secondary)');
    expect(rootVars.get('--mj-tone-neutral-border')).toBe('var(--mj-border-default)');
    for (const tone of ['success', 'warning', 'error', 'info'] as const) {
      expect(rootVars.get(`--mj-tone-${tone}-bg`)).toBe(`var(--mj-status-${tone}-bg)`);
      expect(rootVars.get(`--mj-tone-${tone}-text`)).toBe(`var(--mj-status-${tone}-text)`);
      expect(rootVars.get(`--mj-tone-${tone}-border`)).toBe(`var(--mj-status-${tone}-border)`);
    }
  });

  it('declares ambient layer off by default in :root', () => {
    expect(rootVars.get('--mj-ambient')).toBe('none');
    expect(rootVars.get('--mj-ambient-strength')).toBe('0');
  });

  it('maps the 4 surface levels per NAMING.md (Ramp B) with split border tokens and no state tokens on sunken', () => {
    // Shared border width and style tokens
    expect(rootVars.get('--mj-surface-border-width')).toBe('1px');
    expect(rootVars.get('--mj-surface-border-style')).toBe('solid');

    // sunken: bg, border (color only), shadow only — no hover or selected state tokens
    expect(rootVars.get('--mj-surface-sunken-bg')).toBe('var(--mj-bg-surface-sunken)');
    expect(rootVars.get('--mj-surface-sunken-border')).toBe('var(--mj-border-subtle)');
    expect(rootVars.get('--mj-surface-sunken-shadow')).toBe('var(--mj-shadow-inner)');
    expect(rootVars.has('--mj-surface-sunken-bg-hover')).toBe(false);
    expect(rootVars.has('--mj-surface-sunken-bg-selected')).toBe(false);
    expect(rootVars.has('--mj-surface-sunken-border-selected')).toBe(false);

    // base, elevated, overlay have bg, border (color only), shadow, bg-hover, bg-selected, border-selected
    for (const level of ['base', 'elevated', 'overlay'] as const) {
      expect(rootVars.has(`--mj-surface-${level}-bg`)).toBe(true);
      expect(rootVars.has(`--mj-surface-${level}-border`)).toBe(true);
      expect(rootVars.get(`--mj-surface-${level}-border`)).not.toContain('1px solid');
      expect(rootVars.has(`--mj-surface-${level}-shadow`)).toBe(true);
      expect(rootVars.has(`--mj-surface-${level}-bg-hover`)).toBe(true);
      expect(rootVars.has(`--mj-surface-${level}-bg-selected`)).toBe(true);
      expect(rootVars.get(`--mj-surface-${level}-border-selected`)).toBe('var(--mj-brand-primary)');
    }

    // overlay sits on elevated bg
    expect(rootVars.get('--mj-surface-overlay-bg')).toBe('var(--mj-bg-surface-elevated)');
    expect(rootVars.get('--mj-surface-overlay-border')).toBe('var(--mj-border-strong)');
    expect(rootVars.get('--mj-surface-elevated-shadow')).toBe('var(--mj-shadow-md)');
    expect(rootVars.get('--mj-surface-overlay-shadow')).toBe('var(--mj-shadow-xl)');
  });

  it('re-declares dark text tiers on elevated/overlay, light text tiers on sunken, uses scale tokens for dark shadows, and avoids --mj-text-* cycles', () => {
    expect(rootVars.get('--mj-surface-text-muted-selected')).toBe('var(--mj-color-neutral-600)');
    expect(rootVars.get('--mj-surface-sunken-text-secondary')).toBe('var(--mj-color-neutral-700)');
    expect(rootVars.get('--mj-surface-sunken-text-muted')).toBe('var(--mj-color-neutral-600)');
    expect(rootVars.get('--mj-surface-sunken-text-link')).toBe('var(--mj-color-brand-600)');
    expect(rootVars.get('--mj-surface-sunken-text-link-hover')).toBe('var(--mj-color-brand-700)');

    expect(darkVars.get('--mj-surface-text-muted-selected')).toBe('var(--mj-color-neutral-300)');
    expect(darkVars.get('--mj-surface-base-text-secondary')).toBe('var(--mj-color-neutral-300)');
    expect(darkVars.get('--mj-surface-base-text-muted')).toBe('var(--mj-color-neutral-400)');
    expect(darkVars.get('--mj-surface-base-text-link')).toBe('var(--mj-color-brand-300)');
    expect(darkVars.get('--mj-surface-base-text-link-hover')).toBe('var(--mj-color-brand-200)');
    expect(darkVars.get('--mj-surface-elevated-text-secondary')).toBe('var(--mj-color-neutral-200)');
    expect(darkVars.get('--mj-surface-elevated-text-muted')).toBe('var(--mj-color-neutral-300)');
    expect(darkVars.get('--mj-surface-elevated-text-link')).toBe('var(--mj-color-brand-200)');
    expect(darkVars.get('--mj-surface-elevated-text-link-hover')).toBe('var(--mj-color-brand-100)');
    expect(darkVars.get('--mj-surface-overlay-text-secondary')).toBe('var(--mj-surface-elevated-text-secondary)');
    expect(darkVars.get('--mj-surface-overlay-text-muted')).toBe('var(--mj-surface-elevated-text-muted)');

    // Dark surface shadows must point to scale tokens, never literals (NAMING.md)
    expect(darkVars.get('--mj-surface-sunken-shadow')).toBe('var(--mj-shadow-none)');
    expect(darkVars.get('--mj-surface-base-shadow')).toBe('var(--mj-shadow-none)');
    expect(darkVars.get('--mj-surface-elevated-shadow')).toBe('var(--mj-shadow-md)');
    expect(darkVars.get('--mj-surface-overlay-shadow')).toBe('var(--mj-shadow-xl)');

    // No --mj-surface-*-text-* token may reference var(--mj-text-*) or a surface class on
    // the same element as :root or [data-theme="dark"] will trigger a CSS variable cycle.
    for (const [blockName, vars] of [[':root', rootVars], ['[data-theme="dark"]', darkVars]] as const) {
      for (const [name, value] of vars) {
        if (name.startsWith('--mj-surface-') && name.includes('-text-')) {
          expect(value, `${blockName} ${name} must not cycle via --mj-text-*`).not.toContain('var(--mj-text-');
        }
      }
    }
  });

  it('ships .mj-surface-{sunken,base,elevated,overlay} classes that re-point text tokens and use .is-hover / .is-selected state classes', () => {
    for (const level of ['sunken', 'base', 'elevated', 'overlay'] as const) {
      expect(tailBlock).toContain(`.mj-surface-${level}`);
      expect(tailBlock).toContain(`--mj-text-secondary: var(--mj-surface-${level}-text-secondary);`);
      expect(tailBlock).toContain(`--mj-text-muted: var(--mj-surface-${level}-text-muted);`);
      expect(tailBlock).toContain(`--mj-text-link: var(--mj-surface-${level}-text-link);`);
      expect(tailBlock).toContain(`--mj-text-link-hover: var(--mj-surface-${level}-text-link-hover);`);
    }
    expect(tailBlock).not.toContain('[data-hover]');
    expect(tailBlock).not.toContain('.mj-surface-sunken.is-hover');
    expect(tailBlock).not.toContain('.mj-surface-sunken.is-selected');
    expect(tailBlock).toContain('border-color: var(--mj-surface-base-border-selected);');
  });

  it('preserves canvas and card background tokens in :root and dark blocks', () => {
    expect(rootVars.get('--mj-bg-canvas')).toBe('var(--mj-color-neutral-100)');
    expect(rootVars.get('--mj-bg-surface-card')).toBe('var(--mj-color-neutral-50)');
    expect(darkVars.get('--mj-bg-canvas')).toBe('var(--mj-color-neutral-900)');
    expect(darkVars.get('--mj-bg-surface-card')).toBe('color-mix(in srgb-linear, var(--mj-color-neutral-800) 68%, var(--mj-color-neutral-700))');
  });
});
