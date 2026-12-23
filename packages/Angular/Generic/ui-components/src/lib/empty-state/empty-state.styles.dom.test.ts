import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ExtractRuleBody, ParseTier3PropertyWords, ReadNamingMd } from '../../__tests__/style-contract';

/**
 * Extracts property names from a CSS rule body by splitting on `;`.
 */
function extractPropertyNames(ruleBody: string): string[] {
  return ruleBody
    .split(';')
    .map((decl) => decl.trim())
    .filter((decl) => decl.length > 0)
    .map((decl) => {
      const colonIdx = decl.indexOf(':');
      return colonIdx === -1 ? decl : decl.slice(0, colonIdx).trim();
    });
}

const EXPECTED_EMPTY_STATE_TOKENS = [
  '--mj-empty-state-actions-gap',
  '--mj-empty-state-bg',
  '--mj-empty-state-border',
  '--mj-empty-state-border-width',
  '--mj-empty-state-icon-size',
  '--mj-empty-state-icon-text',
  '--mj-empty-state-message-font-size',
  '--mj-empty-state-message-max-width',
  '--mj-empty-state-message-text',
  '--mj-empty-state-padding',
  '--mj-empty-state-radius',
  '--mj-empty-state-shadow',
  '--mj-empty-state-text',
  '--mj-empty-state-title-font-family',
  '--mj-empty-state-title-font-size',
  '--mj-empty-state-title-font-weight',
  '--mj-empty-state-title-text',
].sort();

describe('ui-components stylesheets: empty-state.component.ts contract', () => {
  const emptyStateSource = readFileSync(join(__dirname, 'empty-state.component.ts'), 'utf8');
  const namingMd = ReadNamingMd();
  /** Strip block comments so comment prose does not count as token declarations or references. */
  const uncommented = emptyStateSource.replace(/\/\*[\s\S]*?\*\//g, '');

  const tablePropertySet = ParseTier3PropertyWords(namingMd);
  const properties = Array.from(tablePropertySet).sort((a, b) => b.length - a.length);
  const grammarRegex = new RegExp(
    `^--mj-empty-state(?:-(?:icon|title|message|actions))?-(?:${properties.join('|')})$`
  );
  const isValidEmptyStateToken = (token: string): boolean =>
    grammarRegex.test(token) && !token.includes('-icon-icon-size');

  it('every --mj-empty-state-* token matches the grammar', () => {
    const referenced = Array.from(
      new Set(Array.from(uncommented.matchAll(/--mj-empty-state-[a-z0-9-]+/g)).map((m) => m[0]))
    ).sort();

    const invalid = referenced.filter((token) => !isValidEmptyStateToken(token));
    expect(invalid).toEqual([]);
    expect(referenced).toEqual(EXPECTED_EMPTY_STATE_TOKENS);
  });

  it('public tokens are never declared', () => {
    expect(uncommented).not.toMatch(/--mj-empty-state-[a-z0-9-]*\s*:/);

    const privateVars = Array.from(
      new Set(Array.from(uncommented.matchAll(/--_[a-zA-Z0-9-]+/g)).map((m) => m[0]))
    );
    expect(privateVars.length).toBeGreaterThan(0);
    for (const priv of privateVars) {
      expect(priv.startsWith('--_mj-empty-state-'), `private token ${priv}`).toBe(true);
    }
  });

  it("fallbacks keep today's values", () => {
    expect(uncommented).toContain('--_mj-empty-state-padding: var(--mj-space-12);');
    expect(uncommented).toContain('padding: var(--mj-empty-state-padding, var(--_mj-empty-state-padding));');
    expect(uncommented).toContain('--_mj-empty-state-icon-size: 3rem;');
    expect(uncommented).toContain('font-size: var(--mj-empty-state-icon-size, var(--_mj-empty-state-icon-size));');
    expect(uncommented).toContain('margin-bottom: var(--_mj-empty-state-icon-gap);');
    expect(uncommented).toContain('margin: var(--mj-space-2) 0 0;');
    expect(uncommented).toContain('margin-top: var(--mj-space-6);');
    expect(uncommented).toContain('max-width: var(--mj-empty-state-message-max-width, 420px);');
    // The title is an <h3>: its fallback repeats Explorer's h3 chain (display, then the app font), so a
    // container that sets its own font-family does not take the title over.
    const titleBody = ExtractRuleBody(uncommented, '.mj-empty-state__title') ?? '';
    expect(titleBody.replace(/\s+/g, ' ')).toContain(
      'font-family: var( --mj-empty-state-title-font-family, var(--mj-font-family-display, var(--mj-font-family, inherit)) );'
    );
    expect(uncommented).toContain(
      'font-weight: var(--mj-empty-state-title-font-weight, var(--_mj-empty-state-title-font-weight));'
    );
  });

  it('size modifiers only set private defaults', () => {
    const inlineBody = ExtractRuleBody(uncommented, ':host(.mj-empty-state--inline)');
    const compactBody = ExtractRuleBody(uncommented, ':host(.mj-empty-state--compact)');
    const largeBody = ExtractRuleBody(uncommented, ':host(.mj-empty-state--large)');

    expect(inlineBody).not.toBeNull();
    expect(compactBody).not.toBeNull();
    expect(largeBody).not.toBeNull();

    const inlineProps = extractPropertyNames(inlineBody!);
    expect(inlineProps.length).toBeGreaterThan(0);
    for (const prop of inlineProps) {
      const allowed = prop.startsWith('--_mj-empty-state-') || prop === 'justify-content';
      expect(allowed, `inline modifier property ${prop}`).toBe(true);
    }

    for (const [label, body] of [
      ['compact', compactBody!],
      ['large', largeBody!],
    ] as const) {
      const props = extractPropertyNames(body);
      expect(props.length).toBeGreaterThan(0);
      for (const prop of props) {
        expect(prop.startsWith('--_mj-empty-state-'), `${label} modifier property ${prop}`).toBe(true);
      }
    }

    expect(uncommented).not.toMatch(/:host\(\.mj-empty-state--(?:inline|compact|large)\)\s+\./);
  });

  it('each size keeps its own defaults and leaves padding to :host', () => {
    const sizeDefaults = {
      inline: ['--_mj-empty-state-padding: 8px 12px;', '--_mj-empty-state-icon-size: 1.25rem;'],
      compact: ['--_mj-empty-state-padding: var(--mj-space-8);', '--_mj-empty-state-icon-size: 2rem;'],
      large: ['--_mj-empty-state-padding: var(--mj-space-16) var(--mj-space-10);', '--_mj-empty-state-icon-size: 4rem;'],
    };
    for (const [size, defaults] of Object.entries(sizeDefaults)) {
      const body = ExtractRuleBody(uncommented, `:host(.mj-empty-state--${size})`) ?? '';
      // Padding is declared once, on :host, so a consumer class that sets padding wins whatever the load order.
      expect(body, `${size} padding`).not.toMatch(/(?:^|[;\s])padding\s*:/);
      for (const declaration of defaults) {
        expect(body, `${size} default`).toContain(declaration);
      }
    }
  });

  it('status variants ignore the icon tint', () => {
    for (const variant of ['success', 'warning', 'error'] as const) {
      const body = ExtractRuleBody(uncommented, `:host(.mj-empty-state--${variant}) .mj-empty-state__icon`);
      expect(body, `${variant} icon rule`).not.toBeNull();
      expect(body).toContain('var(--mj-status-');
      expect(body).not.toContain('--mj-empty-state-icon-text');
    }
  });

  it('start alignment rules use logical values and come after size modifiers', () => {
    const startHostBody = ExtractRuleBody(uncommented, ':host(.mj-empty-state--start)');
    const startActionsBody = ExtractRuleBody(uncommented, ':host(.mj-empty-state--start) .mj-empty-state__actions');

    expect(startHostBody).not.toBeNull();
    expect(startHostBody).toContain('align-items: flex-start;');
    expect(startHostBody).toContain('text-align: start;');

    expect(startActionsBody).not.toBeNull();
    expect(startActionsBody).toContain('justify-content: flex-start;');

    const largeIdx = uncommented.indexOf(':host(.mj-empty-state--large)');
    const startIdx = uncommented.indexOf(':host(.mj-empty-state--start)');
    expect(largeIdx).toBeGreaterThanOrEqual(0);
    expect(startIdx).toBeGreaterThan(largeIdx);
  });
});
