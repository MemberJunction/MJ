import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BuildComponentCatalog,
  RunGateG1SchemaValidation,
  RunGateG2RegenerateDiff,
  RunGateG4InputSensitivity,
  RunGateG5CssParser,
  RunGateG7AdditiveCompatibility,
  type ComponentCatalogDocument,
} from '../catalog/index.js';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const sourceTokensScssPath = resolve(pkgRoot, '..', '..', 'Angular', 'Generic', 'shared', 'src', 'lib', '_tokens.scss');

describe('Gates G1, G2, G4, G5, G7 across all 7 Wave 1 primitives', () => {
  const schemaJson = JSON.parse(readFileSync(resolve(pkgRoot, 'schemas', 'components.schema.json'), 'utf8')) as object;
  const catalogText = readFileSync(resolve(pkgRoot, 'catalog', 'components.json'), 'utf8');
  const aiDeclText = readFileSync(resolve(pkgRoot, 'catalog', 'ai-declarations.d.ts'), 'utf8');
  const tokensJsonText = readFileSync(resolve(pkgRoot, 'catalog', 'tokens.json'), 'utf8');
  const coreTokensTsText = readFileSync(resolve(pkgRoot, 'src', 'core', 'tokens.ts'), 'utf8');
  const sourceTokensScss = readFileSync(sourceTokensScssPath, 'utf8');
  const tokensCss = readFileSync(resolve(pkgRoot, 'styles', 'tokens.css'), 'utf8');
  const primitivesCss = readFileSync(resolve(pkgRoot, 'styles', 'primitives.css'), 'utf8');
  const catalogJson = JSON.parse(catalogText) as ComponentCatalogDocument;

  it('passes G1, G2, G4, G5, and G7 across badge, card, icon, metric, row, stat-tile, and surface', () => {
    expect(catalogJson.components.map((c) => c.name)).toEqual([
      'badge',
      'card',
      'icon',
      'metric',
      'row',
      'stat-tile',
      'surface',
    ]);

    const g1 = RunGateG1SchemaValidation(catalogJson, schemaJson);
    const g2 = RunGateG2RegenerateDiff({
      CommittedCatalogJson: catalogText,
      CommittedAiDeclarations: aiDeclText,
      SourceTokensScss: sourceTokensScss,
      TokensCss: tokensCss,
      CommittedTokensJson: tokensJsonText,
      CommittedCoreTokensTs: coreTokensTsText,
    });
    const g4 = RunGateG4InputSensitivity();
    const g5 = RunGateG5CssParser({ TokensCss: tokensCss, PrimitivesCss: primitivesCss, Catalog: catalogJson });
    const g7 = RunGateG7AdditiveCompatibility(catalogJson, BuildComponentCatalog());

    for (const res of [g1, g2, g4, g5, g7]) {
      expect(res.Violations).toEqual([]);
      expect(res.Passed).toBe(true);
    }
  });

  it('detects drift in styles/tokens.css, tokens.json, and src/core/tokens.ts (G2) and missing primitive CSS rules (G5)', () => {
    const g2Drift = RunGateG2RegenerateDiff({
      CommittedCatalogJson: catalogText,
      CommittedAiDeclarations: aiDeclText,
      SourceTokensScss: `${sourceTokensScss}\n/* drift */\n`,
      TokensCss: tokensCss,
      CommittedTokensJson: '{}',
      CommittedCoreTokensTs: 'export const STALE = true;',
    });
    expect(g2Drift.Passed).toBe(false);
    expect(g2Drift.Violations).toHaveLength(3);

    const g5MissingCard = RunGateG5CssParser({
      TokensCss: tokensCss,
      PrimitivesCss: primitivesCss.replace(/\.mj-card\b/g, '.mj-surface'),
      Catalog: catalogJson,
    });
    expect(g5MissingCard.Passed).toBe(false);
    expect(g5MissingCard.Violations.some((v) => v.includes('.mj-card'))).toBe(true);
  });
});
