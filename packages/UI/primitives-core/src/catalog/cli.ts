/**
 * CLI runner for deterministic catalog generation and Gates G1, G2, G4, G5, G7.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BuildComponentCatalog,
  FormatCatalogJson,
  GenerateAiDeclarations,
  type ComponentCatalogDocument,
} from './generator.js';
import {
  BuildCrossPlatformTokensDocument,
  FormatTokensJson,
  GenerateCoreTokensTs,
} from './token-generator.js';
import {
  RunGateG1SchemaValidation,
  RunGateG2RegenerateDiff,
  RunGateG4InputSensitivity,
  RunGateG5CssParser,
  RunGateG7AdditiveCompatibility,
  type GateCheckResult,
} from './gates.js';

function getPackageRoot(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, '..', '..');
}

function writeGeneratedCatalog(pkgRoot: string): void {
  const catalog = BuildComponentCatalog();
  const catalogPath = resolve(pkgRoot, 'catalog', 'components.json');
  const aiDeclPath = resolve(pkgRoot, 'catalog', 'ai-declarations.d.ts');
  const tokensCss = readFileSync(resolve(pkgRoot, 'styles', 'tokens.css'), 'utf8');
  const tokensDoc = BuildCrossPlatformTokensDocument(tokensCss);
  const tokensJsonPath = resolve(pkgRoot, 'catalog', 'tokens.json');
  const coreTokensTsPath = resolve(pkgRoot, 'src', 'core', 'tokens.ts');

  mkdirSync(dirname(catalogPath), { recursive: true });
  writeFileSync(catalogPath, FormatCatalogJson(catalog), 'utf8');
  writeFileSync(aiDeclPath, GenerateAiDeclarations(catalog), 'utf8');
  writeFileSync(tokensJsonPath, FormatTokensJson(tokensDoc), 'utf8');
  writeFileSync(coreTokensTsPath, GenerateCoreTokensTs(tokensDoc), 'utf8');
  console.log(`Generated ${catalogPath}, ${aiDeclPath}, ${tokensJsonPath}, and ${coreTokensTsPath}`);
}

function runAllGates(pkgRoot: string): number {
  const schemaText = readFileSync(resolve(pkgRoot, 'schemas', 'components.schema.json'), 'utf8');
  const catalogText = readFileSync(resolve(pkgRoot, 'catalog', 'components.json'), 'utf8');
  const aiDeclText = readFileSync(resolve(pkgRoot, 'catalog', 'ai-declarations.d.ts'), 'utf8');
  const tokensJsonText = readFileSync(resolve(pkgRoot, 'catalog', 'tokens.json'), 'utf8');
  const coreTokensTsText = readFileSync(resolve(pkgRoot, 'src', 'core', 'tokens.ts'), 'utf8');
  const tokensCss = readFileSync(resolve(pkgRoot, 'styles', 'tokens.css'), 'utf8');
  const primitivesCss = readFileSync(resolve(pkgRoot, 'styles', 'primitives.css'), 'utf8');

  const schemaJson = JSON.parse(schemaText) as object;
  const catalogJson = JSON.parse(catalogText) as ComponentCatalogDocument;
  const regenerated = BuildComponentCatalog();

  const results: GateCheckResult[] = [
    RunGateG1SchemaValidation(catalogJson, schemaJson),
    RunGateG2RegenerateDiff({
      CommittedCatalogJson: catalogText,
      CommittedAiDeclarations: aiDeclText,
      TokensCss: tokensCss,
      CommittedTokensJson: tokensJsonText,
      CommittedCoreTokensTs: coreTokensTsText,
    }),
    RunGateG4InputSensitivity(),
    RunGateG5CssParser({ TokensCss: tokensCss, PrimitivesCss: primitivesCss, Catalog: catalogJson }),
    RunGateG7AdditiveCompatibility(catalogJson, regenerated),
  ];

  for (const res of results) {
    const marker = res.Passed ? 'PASS' : 'FAIL';
    console.log(`[${res.GateId}] ${marker}: ${res.Summary}`);
    for (const v of res.Violations) {
      console.error(`  - ${v}`);
    }
  }

  return results.every((r) => r.Passed) ? 0 : 1;
}

const command = process.argv[2] ?? 'gates';
const pkgRoot = getPackageRoot();

if (command === 'generate') {
  writeGeneratedCatalog(pkgRoot);
} else if (command === 'gates') {
  process.exitCode = runAllGates(pkgRoot);
} else {
  console.error(`Unknown command '${command}'. Use 'generate' or 'gates'.`);
  process.exitCode = 2;
}
