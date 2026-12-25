/**
 * Deterministic Gates G1, G2, G4, G5, and G7 for `@memberjunction/display-core`.
 */

import { Ajv } from 'ajv';
import { generate as generateCss, parse as parseCss, walk as walkCss, type CssNode } from 'css-tree';
import { EvaluateDisplayAvailability } from '../utils/display-availability.js';
import { ValidateTypedDisplayConfig } from '../types/view-type-config-schemas.js';
import { BUILT_IN_VIEW_TYPE_NAMES } from '../types/display-config.js';
import {
  BuildDisplayCatalog,
  BuildDisplayTokensDocument,
  FormatDisplayCatalogJson,
  FormatDisplayTokensJson,
  GenerateDisplayAiDeclarations,
  type DisplayCatalogDocument,
} from './generator.js';

/** Result returned by each deterministic catalog gate. */
export interface DisplayGateResult {
  GateId: 'G1' | 'G2' | 'G4' | 'G5' | 'G7';
  Passed: boolean;
  Summary: string;
  Violations: readonly string[];
}

const RAW_HEX_RE = /#[0-9a-fA-F]{3,8}\b/;
const RAW_RGB_HSL_RE = /\b(?:rgba?|hsla?)\s*\(/i;

/** Gate G1: Validates `displays.json` against `schemas/display-catalog.schema.json`. */
export function RunDisplayGateG1Schema(catalog: object, schemaJson: object): DisplayGateResult {
  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile(schemaJson);
  const ok = validate(catalog);
  if (ok) {
    return { GateId: 'G1', Passed: true, Summary: 'Display catalog conforms strictly to display-catalog.schema.json.', Violations: [] };
  }
  const violations = (validate.errors ?? []).map((e) => `${e.instancePath || '/'} ${e.message ?? 'schema error'}`);
  return { GateId: 'G1', Passed: false, Summary: `Schema validation failed (${violations.length}).`, Violations: violations };
}

/** Gate G2: Ensures committed catalog artifacts match deterministic generator output byte-for-byte. */
export function RunDisplayGateG2Diff(params: {
  CommittedCatalogJson: string;
  CommittedTokensJson: string;
  CommittedAiDeclarations: string;
}): DisplayGateResult {
  const violations: string[] = [];
  const expectedCatalog = FormatDisplayCatalogJson(BuildDisplayCatalog());
  const expectedTokens = FormatDisplayTokensJson(BuildDisplayTokensDocument());
  const expectedAi = GenerateDisplayAiDeclarations(BuildDisplayCatalog());
  if (params.CommittedCatalogJson !== expectedCatalog) violations.push('catalog/displays.json differs from deterministic generator output');
  if (params.CommittedTokensJson !== expectedTokens) violations.push('catalog/tokens.json differs from deterministic generator output');
  if (params.CommittedAiDeclarations !== expectedAi) violations.push('catalog/ai-declarations.d.ts differs from deterministic generator output');
  return {
    GateId: 'G2',
    Passed: violations.length === 0,
    Summary: violations.length === 0 ? 'Committed display catalog artifacts match generator output byte-for-byte.' : 'Catalog artifacts drifted.',
    Violations: violations,
  };
}

/** Gate G4: Verifies all 13 view types validate cleanly and availability responds to schema features. */
export function RunDisplayGateG4Sensitivity(): DisplayGateResult {
  const violations: string[] = [];
  const emptyAvail = EvaluateDisplayAvailability({ Name: 'Empty', Fields: [] });
  for (const name of BUILT_IN_VIEW_TYPE_NAMES) {
    if (emptyAvail[name].Available) {
      violations.push(`Empty schema should not mark '${name}' available.`);
    }
    const check = ValidateTypedDisplayConfig(name, {});
    if (!check.Valid) {
      violations.push(`Empty config failed validation for '${name}': ${check.Errors.join('; ')}`);
    }
  }
  return {
    GateId: 'G4',
    Passed: violations.length === 0,
    Summary: violations.length === 0 ? 'All 13 display modalities passed sensitivity and empty-config validation.' : `${violations.length} sensitivity issue(s) found.`,
    Violations: violations,
  };
}

/** Gate G5: Parses `styles/display-tokens.css` AST verifying zero raw color literals, dark mode, reduced motion, and registered tokens. */
export function RunDisplayGateG5Css(tokensCss: string, catalog: DisplayCatalogDocument = BuildDisplayCatalog()): DisplayGateResult {
  const violations: string[] = [];
  const allowedTokens = new Set(catalog.tokens.map((t) => t.name));
  let sawLayer = false;
  let sawDark = false;
  let sawReducedMotion = false;

  const ast = parseCss(tokensCss, {
    onParseError(err) { violations.push(`display-tokens.css parse error: ${err.message}`); },
  });
  walkCss(ast, (node: CssNode) => {
    if (node.type === 'Atrule' && node.name === 'layer') sawLayer = true;
    if (node.type === 'Atrule' && node.name === 'media' && node.prelude && generateCss(node.prelude).includes('prefers-reduced-motion')) {
      sawReducedMotion = true;
    }
    if (node.type === 'AttributeSelector' && node.name.name === 'data-theme') sawDark = true;
    if (node.type === 'Declaration') {
      const val = generateCss(node.value);
      if (RAW_HEX_RE.test(val) || RAW_RGB_HSL_RE.test(val)) {
        violations.push(`forbidden raw color literal in '${node.property}: ${val}'`);
      }
      if (node.property.startsWith('--mj-display-') && !allowedTokens.has(node.property)) {
        violations.push(`unregistered display token '${node.property}'`);
      }
    }
  });
  if (!sawLayer) violations.push('styles/display-tokens.css missing @layer declaration');
  if (!sawDark) violations.push('styles/display-tokens.css missing [data-theme="dark"] overrides');
  if (!sawReducedMotion) violations.push('styles/display-tokens.css missing prefers-reduced-motion block');

  return {
    GateId: 'G5',
    Passed: violations.length === 0,
    Summary: violations.length === 0 ? 'display-tokens.css AST passed with zero raw colors, dark theme, and reduced-motion support.' : `${violations.length} CSS gate violation(s).`,
    Violations: violations,
  };
}

/** Gate G7: Additive catalog compatibility check rejecting removals of displays, config keys, or tokens. */
export function RunDisplayGateG7Compat(baseline: DisplayCatalogDocument, candidate: DisplayCatalogDocument): DisplayGateResult {
  const violations: string[] = [];
  const candMap = new Map(candidate.displays.map((d) => [d.name, d]));
  for (const base of baseline.displays) {
    const match = candMap.get(base.name);
    if (!match) { violations.push(`Removed display modality '${base.name}'`); continue; }
    const keys = new Set(match.configKeys);
    for (const k of base.configKeys) {
      if (!keys.has(k)) violations.push(`Removed config key '${base.name}.${k}'`);
    }
  }
  const candTokens = new Set(candidate.tokens.map((t) => t.name));
  for (const tok of baseline.tokens) {
    if (!candTokens.has(tok.name)) violations.push(`Removed display token '${tok.name}'`);
  }
  return {
    GateId: 'G7',
    Passed: violations.length === 0,
    Summary: violations.length === 0 ? 'Display catalog change is strictly additive.' : `Breaking display catalog change (${violations.length}).`,
    Violations: violations,
  };
}
