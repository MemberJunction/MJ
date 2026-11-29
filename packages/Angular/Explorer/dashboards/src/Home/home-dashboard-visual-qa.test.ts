import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

function extractRuleBody(css: string, selector: string): string {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escapedSelector}\\s*\\{([^}]*)\\}`, 'm'));
  if (!match) {
    throw new Error(`Expected CSS rule for selector "${selector}"`);
  }
  return match[1];
}

describe('Home Dashboard S4.1c Visual QA Polish', () => {
  const css = readFileSync(join(__dirname, 'home-dashboard.component.css'), 'utf8');
  const html = readFileSync(join(__dirname, 'home-dashboard.component.html'), 'utf8');

  describe('Customized badge pill spacing', () => {
    it('configures .home-card-grid-pill with inline-flex, center alignment, and --mj-space-1 gap', () => {
      const rule = extractRuleBody(css, '.home-card-grid-pill');
      expect(rule).toMatch(/display:\s*inline-flex\s*;/);
      expect(rule).toMatch(/align-items:\s*center\s*;/);
      expect(rule).toMatch(/gap:\s*var\(--mj-space-1,\s*4px\)\s*;/);
    });

    it('configures .home-card-grid-pill-content with inline-flex, center alignment, and --mj-space-1 gap inside mj-badge', () => {
      const rule = extractRuleBody(css, '.home-card-grid-pill-content');
      expect(rule).toMatch(/display:\s*inline-flex\s*;/);
      expect(rule).toMatch(/align-items:\s*center\s*;/);
      expect(rule).toMatch(/gap:\s*var\(--mj-space-1,\s*4px\)\s*;/);

      expect(html).toMatch(
        /<mj-badge[^>]*home-card-grid-pill--custom[^>]*>[\s\S]*?<span class="home-card-grid-pill-content">[\s\S]*?fa-sliders[\s\S]*?<span>Customized<\/span>[\s\S]*?<\/span>[\s\S]*?<\/mj-badge>/,
      );
      expect(html).toMatch(
        /<mj-badge[^>]*home-card-grid-pill--role[^>]*>[\s\S]*?<span class="home-card-grid-pill-content">[\s\S]*?fa-user-shield[\s\S]*?<span>Role layout<\/span>[\s\S]*?<\/span>[\s\S]*?<\/mj-badge>/,
      );
      expect(html).toMatch(
        /<mj-badge[^>]*home-card-grid-pill--fallback[^>]*>[\s\S]*?<span class="home-card-grid-pill-content">[\s\S]*?fa-shield-halved[\s\S]*?<span>Default fallback<\/span>[\s\S]*?<\/span>[\s\S]*?<\/mj-badge>/,
      );
    });
  });

  describe('Widget Catalog Picker item card height and density', () => {
    it('sets height: auto and min-height: 0 on .widget-catalog-card with compact --mj-* padding', () => {
      const rule = extractRuleBody(css, '.widget-catalog-card');
      expect(rule).toMatch(/height:\s*auto\s*;/);
      expect(rule).toMatch(/min-height:\s*0\s*;/);
      expect(rule).toMatch(/padding:\s*var\(--mj-space-2\)\s+var\(--mj-space-3\)\s*;/);
      expect(rule).toMatch(/--mj-row-min-height:\s*0\s*;/);
      expect(rule).not.toMatch(/min-height:\s*[1-9]\d{2,}px/);
    });

    it('sets height: auto and min-height: 0 on .widget-catalog-empty', () => {
      const rule = extractRuleBody(css, '.widget-catalog-empty');
      expect(rule).toMatch(/height:\s*auto\s*;/);
      expect(rule).toMatch(/min-height:\s*0\s*;/);
    });

    it('uses only semantic --mj-* tokens and zero hardcoded colors or .mj-btn overrides in Card Grid CSS', () => {
      const cardGridCss = css.slice(css.indexOf('CORE HOME LAYERED CARD GRID MODE'));
      expect(cardGridCss).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
      expect(cardGridCss).not.toMatch(/\brgba?\s*\(/i);
      expect(cardGridCss).not.toMatch(/\bhsla?\s*\(/i);
      expect(css).not.toMatch(/\.mj-btn(?:\b|-)/);
    });
  });
});
