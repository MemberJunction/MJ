import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BuildDisplayCatalog,
  RunDisplayGateG1Schema,
  RunDisplayGateG2Diff,
  RunDisplayGateG4Sensitivity,
  RunDisplayGateG5Css,
  RunDisplayGateG7Compat,
  type DisplayCatalogDocument,
} from '../catalog/index.js';

describe('Display Core Catalog Gates G1-G7', () => {
  const pkgRoot = resolve(fileURLToPath(new URL('../../', import.meta.url)));

  it('passes G1, G2, G4, G5, and G7 deterministically', () => {
    const schemaJson = JSON.parse(readFileSync(resolve(pkgRoot, 'schemas', 'display-catalog.schema.json'), 'utf8')) as object;
    const catalogText = readFileSync(resolve(pkgRoot, 'catalog', 'displays.json'), 'utf8');
    const tokensText = readFileSync(resolve(pkgRoot, 'catalog', 'tokens.json'), 'utf8');
    const aiText = readFileSync(resolve(pkgRoot, 'catalog', 'ai-declarations.d.ts'), 'utf8');
    const cssText = readFileSync(resolve(pkgRoot, 'styles', 'display-tokens.css'), 'utf8');
    const catalogJson = JSON.parse(catalogText) as DisplayCatalogDocument;

    expect(RunDisplayGateG1Schema(catalogJson, schemaJson).Passed).toBe(true);
    expect(
      RunDisplayGateG2Diff({
        CommittedCatalogJson: catalogText,
        CommittedTokensJson: tokensText,
        CommittedAiDeclarations: aiText,
      }).Passed,
    ).toBe(true);
    expect(RunDisplayGateG4Sensitivity().Passed).toBe(true);
    expect(RunDisplayGateG5Css(cssText, catalogJson).Passed).toBe(true);
    expect(RunDisplayGateG7Compat(catalogJson, BuildDisplayCatalog()).Passed).toBe(true);
  });

  it('rejects raw hex literals in G5 and removed displays in G7', () => {
    const badCss = ':root { --mj-display-bg: #ff0000; }';
    expect(RunDisplayGateG5Css(badCss).Passed).toBe(false);

    const baseline = BuildDisplayCatalog();
    const removed: DisplayCatalogDocument = { ...baseline, displays: baseline.displays.slice(1) };
    expect(RunDisplayGateG7Compat(baseline, removed).Passed).toBe(false);
  });
});
