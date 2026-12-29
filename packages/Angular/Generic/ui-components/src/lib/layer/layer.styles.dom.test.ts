import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExtractRuleBody, ParseTier3PropertyWords, ReadNamingMd } from '../../__tests__/style-contract';

const EXPECTED_LAYER_TOKENS = [
  '--mj-layer-backdrop-bg',
  '--mj-layer-bg',
  '--mj-layer-border',
  '--mj-layer-max-width',
  '--mj-layer-padding',
  '--mj-layer-radius',
  '--mj-layer-shadow',
  '--mj-layer-sheet-max-width',
].sort();

describe('ui-components stylesheets: layer.component.css contract', () => {
  const source = readFileSync(join(__dirname, 'layer.component.css'), 'utf8');
  /** Strip block comments so comment prose does not count as token declarations or references. */
  const uncommented = source.replace(/\/\*[\s\S]*?\*\//g, '');

  const properties = Array.from(ParseTier3PropertyWords(ReadNamingMd())).sort((a, b) => b.length - a.length);
  // `backdrop` and `sheet` are local to layer: NAMING.md's shared tables take a word once two components use it.
  const grammarRegex = new RegExp(`^--mj-layer(?:-backdrop|-sheet)?-(?:${properties.join('|')})$`);

  it('every --mj-layer* token matches the Tier 3 grammar', () => {
    const referenced = Array.from(new Set(Array.from(uncommented.matchAll(/--mj-layer[a-z0-9-]*/g)).map((m) => m[0]))).sort();

    expect(referenced.filter((token) => !grammarRegex.test(token))).toEqual([]);
    expect(referenced).toEqual(EXPECTED_LAYER_TOKENS);
  });

  it('public tokens are never declared, and private variables stay in the layer namespace', () => {
    expect(uncommented).not.toMatch(/--mj-layer[a-z0-9-]*\s*:/);

    const privateVars = Array.from(new Set(Array.from(uncommented.matchAll(/--_[a-zA-Z0-9-]+/g)).map((m) => m[0])));
    expect(privateVars.length).toBeGreaterThan(0);
    // The generated Close button is an mjButton, and its floor reads the height that button resolved.
    const allowed = (name: string): boolean => name.startsWith('--_mj-layer-') || name === '--_mj-button-height';
    expect(privateVars.filter((name) => !allowed(name))).toEqual([]);
  });

  it('panel tokens fall back to the overlay surface tier', () => {
    const panel = ExtractRuleBody(uncommented, '.mj-layer-panel');
    expect(panel).toContain('background: var(--mj-layer-bg, var(--mj-surface-overlay-bg));');
    expect(panel).toContain('border-color: var(--mj-layer-border, var(--mj-surface-overlay-border));');
    expect(panel).toContain('border-radius: var(--mj-layer-radius, var(--mj-radius-overlay));');
    expect(ExtractRuleBody(uncommented, '.mj-layer-backdrop')).toContain(
      'background: var(--mj-layer-backdrop-bg, var(--mj-bg-overlay));'
    );
  });

  it('a set --mj-layer-shadow wins over the shadow of every kind and phone presentation', () => {
    expect(ExtractRuleBody(uncommented, '.mj-layer-panel')).toContain(
      '--_mj-layer-shadow: var(--mj-layer-shadow, var(--_mj-layer-kind-shadow, var(--mj-surface-overlay-shadow)));'
    );
    // Only the base rule and the focus rule set box-shadow, and both read the resolved private variable.
    const declarations = Array.from(uncommented.matchAll(/box-shadow\s*:\s*([^;]+);/g)).map((m) => m[1].trim());
    expect(declarations).toEqual(['var(--_mj-layer-shadow)', 'var(--_mj-layer-shadow), var(--mj-focus-ring)']);
  });

  it('the panel focus ring comes after the kind and phone rules', () => {
    const focusIdx = uncommented.indexOf('.mj-layer-panel:focus-visible');
    expect(focusIdx).toBeGreaterThan(uncommented.indexOf('.mj-layer-panel.mj-layer-kind-menu'));
    expect(focusIdx).toBeGreaterThan(uncommented.lastIndexOf('.mj-layer-pane-phone-full-screen'));
  });

  it('dialogs and bottom sheets size against the dynamic viewport, with a vh fallback first', () => {
    expect(ExtractRuleBody(uncommented, '.mj-layer-panel')).toMatch(/max-height: 90vh;\s*max-height: 90dvh;/);
    expect(ExtractRuleBody(uncommented, '.mj-layer-panel.mj-layer-kind-sheet.mj-layer-placement-bottom')).toMatch(
      /max-height: 85vh;\s*max-height: 85dvh;/
    );
  });

  it('the generated Close button keeps layout only, with a 44px floor', () => {
    const close = ExtractRuleBody(uncommented, '.mj-layer-panel > .mj-layer-sheet-close');
    expect(close).toContain('min-height: max(44px, var(--_mj-button-height, 44px));');
    expect(close).not.toMatch(/background|border|color|font/);
    expect(uncommented).not.toMatch(/\.mj-layer-sheet-close:(hover|focus-visible)/);
  });
});
