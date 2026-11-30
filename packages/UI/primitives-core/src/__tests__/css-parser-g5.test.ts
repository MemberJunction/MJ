import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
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
