import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { generate as generateCss, parse as parseCss, walk as walkCss } from 'css-tree';
import { describe, expect, it } from 'vitest';
import { BuildComponentCatalog, RunGateG5CssParser } from '../catalog/index.js';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('Gate G5 CSS AST parser and token lint', () => {
  const tokensCss = readFileSync(resolve(pkgRoot, 'styles', 'tokens.css'), 'utf8');
  const primitivesCss = readFileSync(resolve(pkgRoot, 'styles', 'primitives.css'), 'utf8');
  const catalog = BuildComponentCatalog();

  it('passes on committed tokens.css and primitives.css with zero hex/rgb/hsl and zero orphan selectors', () => {
    const result = RunGateG5CssParser({
      TokensCss: tokensCss,
      PrimitivesCss: primitivesCss,
      Catalog: catalog,
    });
    expect(result.Violations).toEqual([]);
    expect(result.Passed).toBe(true);
  });

  it('uses transparent outline + outline-offset (never outline: none) on all 5 interactive :focus-visible rules and disables transitions under prefers-reduced-motion: reduce', () => {
    const ast = parseCss(primitivesCss);
    const focusRules: Array<{ selector: string; outline: string; outlineOffset: string }> = [];
    const outlineNoneRules: string[] = [];
    let reducedMotionRuleText = '';

    walkCss(ast, (node) => {
      if (node.type === 'Rule') {
        const selector = generateCss(node.prelude);
        let outline = '';
        let outlineOffset = '';
        let hasFocusDecl = false;
        for (const child of node.block.children) {
          if (child.type === 'Declaration') {
            const val = generateCss(child.value).trim();
            if (child.property === 'outline') {
              outline = val;
              hasFocusDecl = true;
              if (val === 'none') {
                outlineNoneRules.push(selector);
              }
            }
            if (child.property === 'outline-offset') {
              outlineOffset = val;
            }
          }
        }
        if (selector.includes(':focus-visible') && hasFocusDecl) {
          focusRules.push({ selector, outline, outlineOffset });
        }
      }
      if (node.type === 'Atrule' && node.name === 'media' && node.prelude) {
        const prelude = generateCss(node.prelude);
        if (prelude.includes('prefers-reduced-motion') && prelude.includes('reduce') && node.block) {
          reducedMotionRuleText = generateCss(node.block);
        }
      }
    });

    expect(outlineNoneRules).toEqual([]);
    expect(focusRules.map((r) => r.selector)).toEqual([
      '.mj-surface:focus-visible',
      '.mj-row:focus-visible',
      '.mj-badge-interactive:focus-visible',
      '.mj-card:focus-visible',
      '.mj-stat-tile:focus-visible',
    ]);
    for (const rule of focusRules) {
      expect(rule.outline).toContain('transparent');
      expect(rule.outlineOffset).toBe('2px');
    }
    expect(reducedMotionRuleText).toContain('transition:none');
    for (const selector of ['.mj-surface', '.mj-surface:focus-visible', '.mj-row', '.mj-badge', '.mj-card', '.mj-stat-tile']) {
      expect(reducedMotionRuleText).toContain(selector);
    }
  });

  it('rejects hardcoded hex, rgb(), and hsl() color literals', () => {
    const badTokens = `${tokensCss}\n@layer foundation { :root { --mj-bg-surface: #ffffff; } }`;
    const badPrimitives = `${primitivesCss}\n@layer primitives { .mj-surface { color: rgb(10, 20, 30); border-color: hsl(200, 50%, 50%); } }`;

    const result = RunGateG5CssParser({
      TokensCss: badTokens,
      PrimitivesCss: badPrimitives,
      Catalog: catalog,
    });
    expect(result.Passed).toBe(false);
    expect(result.Violations.some((v) => v.includes('#ffffff'))).toBe(true);
    expect(result.Violations.some((v) => v.includes('rgb('))).toBe(true);
    expect(result.Violations.some((v) => v.includes('hsl('))).toBe(true);
  });

  it('rejects orphan .mj-* classes and unregistered --mj-* custom properties', () => {
    const badPrimitives = `${primitivesCss}\n@layer primitives { .mj-orphan-widget { color: var(--mj-bogus-magic-color); } }`;
    const result = RunGateG5CssParser({
      TokensCss: tokensCss,
      PrimitivesCss: badPrimitives,
      Catalog: catalog,
    });
    expect(result.Passed).toBe(false);
    expect(result.Violations.some((v) => v.includes('.mj-orphan-widget'))).toBe(true);
    expect(result.Violations.some((v) => v.includes('--mj-bogus-magic-color'))).toBe(true);
  });
});
