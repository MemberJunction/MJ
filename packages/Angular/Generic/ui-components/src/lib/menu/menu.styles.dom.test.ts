import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * Extracts only the Tier 3 Property Vocabulary markdown table's first column ("Word") from NAMING.md,
 * ignoring column 3 rationales and prose elsewhere in the file.
 */
function parseTier3PropertyWords(namingMd: string): Set<string> {
  const startMarker = 'Property vocabulary. Fixed list;';
  const endMarker = '\nWorked examples,';
  const startIdx = namingMd.indexOf(startMarker);
  const endIdx = namingMd.indexOf(endMarker, startIdx);
  if (startIdx === -1 || endIdx === -1) {
    throw new Error('Could not locate Tier 3 Property vocabulary table in NAMING.md');
  }

  const section = namingMd.slice(startIdx, endIdx);
  const words = new Set<string>();
  for (const line of section.split('\n')) {
    const rowMatch = /^\|([^|]+)\|/.exec(line.trim());
    if (!rowMatch) {
      continue;
    }
    const firstCol = rowMatch[1].trim();
    if (firstCol === 'Word' || /^-+$/.test(firstCol)) {
      continue;
    }
    for (const tokenMatch of firstCol.matchAll(/`([a-z-]+)`/g)) {
      words.add(tokenMatch[1]);
    }
  }
  return words;
}

/**
 * Extracts the declaration block body for an exact top-level selector inside CSS text.
 */
function extractRuleBody(source: string, selector: string): string | null {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'm').exec(source);
  return match ? match[1] : null;
}

const EXPECTED_MENU_TOKENS = [
  '--mj-menu-bg',
  '--mj-menu-border',
  '--mj-menu-border-width',
  '--mj-menu-divider-border',
  '--mj-menu-font-family',
  '--mj-menu-item-bg-focus',
  '--mj-menu-item-bg-hover',
  '--mj-menu-item-font-size',
  '--mj-menu-item-gap',
  '--mj-menu-item-icon-size',
  '--mj-menu-item-icon-text',
  '--mj-menu-item-line-height',
  '--mj-menu-item-min-height',
  '--mj-menu-item-padding',
  '--mj-menu-item-radius',
  '--mj-menu-item-shadow-focus',
  '--mj-menu-item-text',
  '--mj-menu-item-text-disabled',
  '--mj-menu-max-width',
  '--mj-menu-min-width',
  '--mj-menu-padding',
  '--mj-menu-radius',
  '--mj-menu-shadow',
].sort();

describe('ui-components stylesheets: menu.component.ts contract', () => {
  const menuSource = readFileSync(join(__dirname, 'menu.component.ts'), 'utf8');
  const namingMd = readFileSync(resolve(__dirname, '../../../../../../../plans/ui-foundation/NAMING.md'), 'utf8');
  /** Strip block comments so comment prose does not count as token declarations or references. */
  const uncommented = menuSource.replace(/\/\*[\s\S]*?\*\//g, '');

  const tablePropertySet = parseTier3PropertyWords(namingMd);
  const properties = Array.from(tablePropertySet).sort((a, b) => b.length - a.length);
  const grammarRegex = new RegExp(
    `^--mj-(?:menu-item|menu-divider|menu)(?:-icon)?-(?:${properties.join('|')})(?:-(?:hover|focus|disabled))?$`
  );
  const isValidMenuToken = (token: string): boolean =>
    grammarRegex.test(token) && !token.includes('-icon-icon-size');

  it('every --mj-menu* token matches the Tier 3 grammar', () => {
    const referenced = Array.from(
      new Set(Array.from(uncommented.matchAll(/--mj-menu[a-z0-9-]*/g)).map((m) => m[0]))
    ).sort();

    const invalid = referenced.filter((token) => !isValidMenuToken(token));
    expect(invalid).toEqual([]);
    expect(referenced).toEqual(EXPECTED_MENU_TOKENS);
  });

  it('public tokens are never declared', () => {
    expect(uncommented).not.toMatch(/--mj-menu[a-z0-9-]*\s*:/);

    const privateVars = Array.from(
      new Set(Array.from(uncommented.matchAll(/--_[a-zA-Z0-9-]+/g)).map((m) => m[0]))
    );
    expect(privateVars.length).toBeGreaterThan(0);
    for (const priv of privateVars) {
      expect(priv.startsWith('--_mj-menu-item-'), `private token ${priv}`).toBe(true);
    }
  });

  it("fallbacks keep today's values", () => {
    expect(uncommented).toContain('min-width: var(--mj-menu-min-width, 180px);');
    expect(uncommented).toContain('max-width: var(--mj-menu-max-width, 320px);');
    expect(uncommented).toContain('padding: var(--mj-menu-padding, 4px 0);');
    expect(uncommented).toContain('border-radius: var(--mj-menu-radius, var(--mj-radius-sm));');
    expect(uncommented).toContain('--_mj-menu-item-min-height: var(--mj-menu-item-min-height, 36px);');
    expect(uncommented).toContain('padding: var(--mj-menu-item-padding, 8px 12px);');
    expect(uncommented).toContain('gap: var(--mj-menu-item-gap, 10px);');
    expect(uncommented).toContain('font-size: var(--mj-menu-item-font-size, var(--mj-text-sm));');
  });

  it('hover and focus fall back through the overlay surface tier', () => {
    const overlayHover = 'var(--mj-surface-overlay-bg-hover, var(--mj-bg-surface-hover))';
    expect(extractRuleBody(uncommented, ':host(:hover)')).toContain(`var(--mj-menu-item-bg-hover, ${overlayHover})`);
    const focusBody = extractRuleBody(uncommented, ':host(:focus)');
    expect(focusBody).toContain('--mj-menu-item-bg-focus,');
    expect(focusBody).toContain(`var(--mj-menu-item-bg-hover, ${overlayHover})`);
  });

  it('the divider border token colors a real border, not a background', () => {
    const declarations = Array.from(uncommented.matchAll(/([a-z-]+)\s*:\s*[^;{}]*--mj-menu-divider-border[^;{}]*;/g));
    expect(declarations.map((m) => m[1])).toEqual(['border-top']);
  });

  it('coarse pointers keep a 44px floor', () => {
    expect(uncommented).toContain('@media (pointer: coarse)');
    expect(uncommented).toContain(
      '--_mj-menu-item-min-height: max(44px, var(--mj-menu-item-min-height, 44px));'
    );
  });

  it('focus ring is its own property', () => {
    const focusVisibleBody = extractRuleBody(uncommented, ':host(:focus-visible)');
    const hoverBody = extractRuleBody(uncommented, ':host(:hover)');
    const focusBody = extractRuleBody(uncommented, ':host(:focus)');

    expect(focusVisibleBody).not.toBeNull();
    expect(focusVisibleBody).toContain('box-shadow:');
    expect(focusVisibleBody).not.toContain('background:');

    expect(hoverBody).not.toBeNull();
    expect(hoverBody).toContain('background:');
    expect(hoverBody).not.toContain('box-shadow:');

    expect(focusBody).not.toBeNull();
    expect(focusBody).toContain('background:');
    expect(focusBody).not.toContain('box-shadow:');
  });
});
