/**
 * CLI runner for deterministic `@memberjunction/display-core` catalog generation and Gates G1, G2, G4, G5, G7.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BuildDisplayCatalog,
  BuildDisplayTokensDocument,
  FormatDisplayCatalogJson,
  FormatDisplayTokensJson,
  GenerateDisplayAiDeclarations,
  type DisplayCatalogDocument,
} from './generator.js';
import {
  RunDisplayGateG1Schema,
  RunDisplayGateG2Diff,
  RunDisplayGateG4Sensitivity,
  RunDisplayGateG5Css,
  RunDisplayGateG7Compat,
  type DisplayGateResult,
} from './gates.js';

function getPackageRoot(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
}

function generate(pkgRoot: string): void {
  const catalog = BuildDisplayCatalog();
  const tokens = BuildDisplayTokensDocument();
  const catalogPath = resolve(pkgRoot, 'catalog', 'displays.json');
  const tokensPath = resolve(pkgRoot, 'catalog', 'tokens.json');
  const aiPath = resolve(pkgRoot, 'catalog', 'ai-declarations.d.ts');

  mkdirSync(dirname(catalogPath), { recursive: true });
  writeFileSync(catalogPath, FormatDisplayCatalogJson(catalog), 'utf8');
  writeFileSync(tokensPath, FormatDisplayTokensJson(tokens), 'utf8');
  writeFileSync(aiPath, GenerateDisplayAiDeclarations(catalog), 'utf8');
  console.log(`Generated ${catalogPath}, ${tokensPath}, and ${aiPath}`);
}

function runGates(pkgRoot: string): number {
  const schemaJson = JSON.parse(readFileSync(resolve(pkgRoot, 'schemas', 'display-catalog.schema.json'), 'utf8')) as object;
  const catalogText = readFileSync(resolve(pkgRoot, 'catalog', 'displays.json'), 'utf8');
  const tokensText = readFileSync(resolve(pkgRoot, 'catalog', 'tokens.json'), 'utf8');
  const aiText = readFileSync(resolve(pkgRoot, 'catalog', 'ai-declarations.d.ts'), 'utf8');
  const cssText = readFileSync(resolve(pkgRoot, 'styles', 'display-tokens.css'), 'utf8');
  const catalogJson = JSON.parse(catalogText) as DisplayCatalogDocument;

  const results: DisplayGateResult[] = [
    RunDisplayGateG1Schema(catalogJson, schemaJson),
    RunDisplayGateG2Diff({ CommittedCatalogJson: catalogText, CommittedTokensJson: tokensText, CommittedAiDeclarations: aiText }),
    RunDisplayGateG4Sensitivity(),
    RunDisplayGateG5Css(cssText, catalogJson),
    RunDisplayGateG7Compat(catalogJson, BuildDisplayCatalog()),
  ];

  for (const res of results) {
    console.log(`[${res.GateId}] ${res.Passed ? 'PASS' : 'FAIL'}: ${res.Summary}`);
    for (const v of res.Violations) console.error(`  - ${v}`);
  }
  return results.every((r) => r.Passed) ? 0 : 1;
}

const cmd = process.argv[2] ?? 'gates';
const root = getPackageRoot();
if (cmd === 'generate') generate(root);
else if (cmd === 'gates') process.exitCode = runGates(root);
else {
  console.error(`Unknown command '${cmd}'. Use 'generate' or 'gates'.`);
  process.exitCode = 2;
}
