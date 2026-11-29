import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Home's stylesheet, as the browser parses it. jsdom has no layout and no theme, so these specs check what the
 * stylesheet declares; a browser check covers the look in the light and dark themes.
 */
describe('Home stylesheet', () => {
  let styleElement: HTMLStyleElement;
  let rules: CSSStyleRule[];

  beforeAll(() => {
    styleElement = document.createElement('style');
    styleElement.textContent = readFileSync(join(__dirname, 'home-dashboard.component.css'), 'utf8');
    document.head.appendChild(styleElement);
    const sheet = styleElement.sheet;
    if (!sheet) {
      throw new Error('jsdom did not parse the Home stylesheet');
    }
    rules = Array.from(sheet.cssRules).filter((rule): rule is CSSStyleRule => 'selectorText' in rule);
  });

  afterAll(() => {
    styleElement.remove();
  });

  /** What the last rule with exactly this selector declares for the property, or null when no rule does. */
  function declared(selector: string, property: string): string | null {
    let found: string | null = null;
    for (const rule of rules) {
      const value = rule.style.getPropertyValue(property);
      if (value && rule.selectorText.trim() === selector) {
        found = value.trim();
      }
    }
    return found;
  }

  it("darkens a pin's picture under its Open button with the overlay token, which stays dark in the dark theme", () => {
    expect(declared('.pin-overlay', 'background')).toBe('var(--mj-bg-overlay)');
  });

  it('uses zero hardcoded hex/rgb/hsl color literals and zero .mj-btn overrides in Widget Catalog Picker & Card Grid CSS/HTML', () => {
    const css = readFileSync(join(__dirname, 'home-dashboard.component.css'), 'utf8');
    const html = readFileSync(join(__dirname, 'home-dashboard.component.html'), 'utf8');
    const cardGridCssSection = css.slice(css.indexOf('CORE HOME LAYERED CARD GRID MODE'));

    expect(cardGridCssSection).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(cardGridCssSection).not.toMatch(/\brgba?\s*\(/i);
    expect(cardGridCssSection).not.toMatch(/\bhsla?\s*\(/i);
    expect(css).not.toMatch(/\.mj-btn(?:\b|-)/);
    expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });

  it('gives the Customized badge pill inline-flex centering and var(--mj-space-1) icon-to-text gap', () => {
    expect(declared('.home-card-grid-pill', 'display')).toBe('inline-flex');
    expect(declared('.home-card-grid-pill', 'align-items')).toBe('center');
    expect(declared('.home-card-grid-pill', 'gap')).toBe('var(--mj-space-1, 4px)');
    expect(declared('.home-card-grid-pill-content', 'display')).toBe('inline-flex');
    expect(declared('.home-card-grid-pill-content', 'align-items')).toBe('center');
    expect(declared('.home-card-grid-pill-content', 'gap')).toBe('var(--mj-space-1, 4px)');
  });

  it('keeps Widget Catalog Picker cards compact with height: auto and zero artificial min-height', () => {
    expect(declared('.widget-catalog-card', 'height')).toBe('auto');
    expect(declared('.widget-catalog-card', 'min-height')).toBe('0');
    expect(declared('.widget-catalog-card', 'padding')).toBe('var(--mj-space-2) var(--mj-space-3)');
    expect(declared('.widget-catalog-empty', 'height')).toBe('auto');
    expect(declared('.widget-catalog-empty', 'min-height')).toBe('0');
  });
});
