import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BuildComponentCatalog,
  FormatCatalogJson,
  GenerateAiDeclarations,
  RunGateG1SchemaValidation,
  RunGateG2RegenerateDiff,
  RunGateG7AdditiveCompatibility,
  type ComponentCatalogDocument,
} from '../catalog/index.js';

const pkgRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

describe('Catalog generator and Gates G1, G2, G7', () => {
  const schemaJson = JSON.parse(
    readFileSync(resolve(pkgRoot, 'schemas', 'components.schema.json'), 'utf8'),
  ) as object;
  const committedCatalogText = readFileSync(resolve(pkgRoot, 'catalog', 'components.json'), 'utf8');
  const committedAiText = readFileSync(resolve(pkgRoot, 'catalog', 'ai-declarations.d.ts'), 'utf8');
  const committedCatalog = JSON.parse(committedCatalogText) as ComponentCatalogDocument;

  it('emits sorted-key, timestamp-free components.json and the 5 NAMING.md grammar arrays', () => {
    const catalog = BuildComponentCatalog();
    expect(Object.keys(catalog)).toEqual([
      'components',
      'grammar',
      'layer',
      'packageName',
      'schemaVersion',
      'tokens',
    ]);
    expect(Object.keys(catalog.grammar)).toEqual([
      'components',
      'parts',
      'properties',
      'states',
      'variants',
    ]);
    expect(catalog.components.map((c) => c.name)).toEqual([
      'badge',
      'card',
      'icon',
      'metric',
      'row',
      'stat-tile',
      'surface',
    ]);
    expect(FormatCatalogJson(catalog)).not.toMatch(/generatedAt|timestamp|createdAt/i);
    expect(GenerateAiDeclarations(catalog)).toContain('export interface MJSurfaceContract');
    expect(GenerateAiDeclarations(catalog)).toContain('export interface MJRowContract');
    expect(GenerateAiDeclarations(catalog)).toContain('export interface MJBadgeContract');
    expect(GenerateAiDeclarations(catalog)).toContain('export interface MJMetricContract');
    expect(GenerateAiDeclarations(catalog)).toContain('export interface MJCardContract');
    expect(GenerateAiDeclarations(catalog)).toContain('export interface MJStatTileContract');
    expect(GenerateAiDeclarations(catalog)).toContain('export interface MJIconContract');
  });

  it('passes Gate G1 JSON Schema validation and rejects timestamp/malformed injections', () => {
    const pass = RunGateG1SchemaValidation(committedCatalog, schemaJson);
    expect(pass.Passed).toBe(true);

    const withTimestamp = { ...committedCatalog, generatedAt: '2026-11-28T00:00:00Z' };
    const fail = RunGateG1SchemaValidation(withTimestamp, schemaJson);
    expect(fail.Passed).toBe(false);
    expect(fail.Violations.length).toBeGreaterThan(0);
  });

  it('passes Gate G2 regenerate diff and catches catalog/AI declaration drift', () => {
    const pass = RunGateG2RegenerateDiff({
      CommittedCatalogJson: committedCatalogText,
      CommittedAiDeclarations: committedAiText,
    });
    expect(pass.Passed).toBe(true);

    const drift = RunGateG2RegenerateDiff({
      CommittedCatalogJson: committedCatalogText.replace('"surface"', '"card"'),
      CommittedAiDeclarations: committedAiText.replace('MJSurfaceContract', 'MJCardContract'),
    });
    expect(drift.Passed).toBe(false);
    expect(drift.Violations).toHaveLength(2);
  });

  it('passes Gate G7 on additive changes and catches removals or breaking default mutations', () => {
    const passSelf = RunGateG7AdditiveCompatibility(committedCatalog, BuildComponentCatalog());
    expect(passSelf.Passed).toBe(true);

    const additiveCandidate: ComponentCatalogDocument = {
      ...committedCatalog,
      tokens: [
        ...committedCatalog.tokens,
        {
          component: 'surface',
          description: 'Additive token',
          fallsBackTo: '--mj-space-4',
          name: '--mj-surface-margin',
          tier: 'component',
        },
      ],
    };
    expect(RunGateG7AdditiveCompatibility(committedCatalog, additiveCandidate).Passed).toBe(true);

    const removedPartCandidate: ComponentCatalogDocument = {
      ...committedCatalog,
      components: committedCatalog.components.map((comp) =>
        comp.name === 'surface' ? { ...comp, parts: comp.parts.filter((p) => p.name !== 'footer') } : comp,
      ),
    };
    const partFail = RunGateG7AdditiveCompatibility(committedCatalog, removedPartCandidate);
    expect(partFail.Passed).toBe(false);
    expect(partFail.Violations.some((v) => v.includes("Removed named part 'surface.footer'"))).toBe(true);

    const mutatedDefaultCandidate: ComponentCatalogDocument = {
      ...committedCatalog,
      components: committedCatalog.components.map((comp) =>
        comp.name === 'row'
          ? {
              ...comp,
              props: comp.props.map((p) => (p.name === 'Density' ? { ...p, defaultValue: 'sm' } : p)),
            }
          : comp,
      ),
    };
    const defaultFail = RunGateG7AdditiveCompatibility(committedCatalog, mutatedDefaultCandidate);
    expect(defaultFail.Passed).toBe(false);
    expect(defaultFail.Violations.some((v) => v.includes("Changed default for 'row.Density'"))).toBe(true);
  });
});
