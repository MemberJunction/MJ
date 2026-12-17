/**
 * Deterministic, sorted-key, timestamp-free catalog and AI declaration generator.
 */

import {
  CORE_COMPONENT_DESCRIPTORS,
  CORE_GRAMMAR_ARRAYS,
  CORE_PUBLIC_TOKENS,
  type NamingGrammarArrays,
  type PrimitiveComponentDescriptor,
} from '../core/descriptors.js';

/** Canonical catalog part shape emitted in `components.json`. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CatalogPartEntry {
  angularDirectiveSelector: string;
  attributeSelector: string;
  cssClass: string;
  description: string;
  name: string;
}

/** Canonical catalog prop shape emitted in `components.json`. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CatalogPropEntry {
  builtInValues: string[];
  defaultValue: string | boolean | null;
  description: string;
  kind: 'axis' | 'boolean' | 'nullable-boolean' | 'enum';
  name: string;
  openAxis: boolean;
}

/** Canonical catalog component entry emitted in `components.json`. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CatalogComponentEntry {
  ariaRoles: string[];
  baseCssClass: string;
  cssClasses: string[];
  description: string;
  name: string;
  parts: CatalogPartEntry[];
  props: CatalogPropEntry[];
  publicTokens: string[];
  tagName: string;
}

/** Canonical catalog token entry emitted in `components.json`. */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface CatalogTokenEntry {
  component: string | null;
  description: string;
  fallsBackTo: string | null;
  name: string;
  tier: 'scale' | 'role' | 'component';
}

/** Complete deterministic `components.json` structure (zero timestamps). */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ComponentCatalogDocument {
  components: CatalogComponentEntry[];
  grammar: NamingGrammarArrays;
  layer: 'runtime';
  packageName: '@memberjunction/ui-primitives-core';
  schemaVersion: '1.0.0';
  tokens: CatalogTokenEntry[];
}

function isPlainRecord(value: object): value is Record<string, object | string | number | boolean | null> {
  return !Array.isArray(value);
}

/** Recursively sorts all object keys lexicographically so JSON serialization is deterministic. */
export function SortKeysDeep<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => SortKeysDeep(item)) as T;
  }
  if (value !== null && typeof value === 'object' && isPlainRecord(value)) {
    const sorted: Record<string, object | string | number | boolean | null> = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = SortKeysDeep(value[key]) as object | string | number | boolean | null;
    }
    return sorted as T;
  }
  return value;
}

function mapComponentDescriptor(desc: PrimitiveComponentDescriptor): CatalogComponentEntry {
  return {
    ariaRoles: [...desc.AriaRoles].sort(),
    baseCssClass: desc.BaseCssClass,
    cssClasses: [...desc.CssClasses].sort(),
    description: desc.Description,
    name: desc.Name,
    parts: [...desc.Parts]
      .map((part) => ({
        angularDirectiveSelector: part.AngularDirectiveSelector,
        attributeSelector: part.AttributeSelector,
        cssClass: part.CssClass,
        description: part.Description,
        name: part.Name,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    props: [...desc.Props]
      .map((prop) => ({
        builtInValues: [...prop.BuiltInValues],
        defaultValue: prop.DefaultValue,
        description: prop.Description,
        kind: prop.Kind,
        name: prop.Name,
        openAxis: prop.OpenAxis,
      }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    publicTokens: [...desc.PublicTokens].sort(),
    tagName: desc.TagName,
  };
}

/** Builds the deterministic `components.json` document directly from `core/descriptors.ts`. */
export function BuildComponentCatalog(): ComponentCatalogDocument {
  const components = [...CORE_COMPONENT_DESCRIPTORS]
    .map(mapComponentDescriptor)
    .sort((a, b) => a.name.localeCompare(b.name));

  const tokens: CatalogTokenEntry[] = [...CORE_PUBLIC_TOKENS]
    .map((tok) => ({
      component: tok.Component,
      description: tok.Description,
      fallsBackTo: tok.FallsBackTo,
      name: tok.Name,
      tier: tok.Tier,
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const grammar: NamingGrammarArrays = {
    components: [...CORE_GRAMMAR_ARRAYS.components].sort(),
    parts: [...CORE_GRAMMAR_ARRAYS.parts].sort(),
    properties: [...CORE_GRAMMAR_ARRAYS.properties].sort(),
    states: [...CORE_GRAMMAR_ARRAYS.states].sort(),
    variants: [...CORE_GRAMMAR_ARRAYS.variants].sort(),
  };

  return SortKeysDeep({
    components,
    grammar,
    layer: 'runtime',
    packageName: '@memberjunction/ui-primitives-core',
    schemaVersion: '1.0.0',
    tokens,
  });
}

/** Formats the catalog with sorted keys, 2-space indentation, and trailing newline. */
export function FormatCatalogJson(catalog: ComponentCatalogDocument = BuildComponentCatalog()): string {
  return `${JSON.stringify(SortKeysDeep(catalog), null, 2)}\n`;
}

function formatPropLine(prop: CatalogPropEntry): string {
  const valueUnion =
    prop.kind === 'boolean'
      ? 'boolean'
      : prop.kind === 'nullable-boolean'
        ? 'boolean | null'
        : prop.openAxis
          ? `${prop.builtInValues.map((v) => `'${v}'`).join(' | ')} | (string & Record<never, never>)`
          : prop.builtInValues.map((v) => `'${v}'`).join(' | ');
  return `  /** ${prop.description} (default: ${JSON.stringify(prop.defaultValue)}) */\n  ${prop.name}?: ${valueUnion};`;
}

function toPascalCase(kebabName: string): string {
  return kebabName
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}

/** Generates deterministic, timestamp-free AI authoring declarations from the catalog. */
export function GenerateAiDeclarations(catalog: ComponentCatalogDocument = BuildComponentCatalog()): string {
  const lines: string[] = [
    '// Generated deterministically from @memberjunction/ui-primitives-core descriptors.',
    '// Zero timestamps. Regenerate via `pnpm run catalog:generate`.',
    '',
  ];

  for (const comp of catalog.components) {
    const pascal = toPascalCase(comp.name);
    lines.push(`/** ${comp.description} */`);
    lines.push(`export interface MJ${pascal}Contract {`);
    for (const prop of comp.props) {
      lines.push(formatPropLine(prop));
    }
    lines.push('}');
    if (comp.parts.length > 0) {
      lines.push(
        `export type MJ${pascal}Parts = ${comp.parts.map((p) => `'${p.name}'`).join(' | ')};`,
      );
    } else {
      lines.push(`export type MJ${pascal}Parts = never;`);
    }
    lines.push(
      `export type MJ${pascal}Tokens = ${comp.publicTokens.map((t) => `'${t}'`).join(' | ')};`,
    );
    lines.push('');
  }

  lines.push(
    `export const MJ_PRIMITIVE_GRAMMAR_COMPONENTS = ${JSON.stringify(catalog.grammar.components)} as const;`,
  );
  lines.push(
    `export const MJ_PRIMITIVE_GRAMMAR_VARIANTS = ${JSON.stringify(catalog.grammar.variants)} as const;`,
  );
  lines.push(
    `export const MJ_PRIMITIVE_GRAMMAR_PARTS = ${JSON.stringify(catalog.grammar.parts)} as const;`,
  );
  lines.push(
    `export const MJ_PRIMITIVE_GRAMMAR_PROPERTIES = ${JSON.stringify(catalog.grammar.properties)} as const;`,
  );
  lines.push(
    `export const MJ_PRIMITIVE_GRAMMAR_STATES = ${JSON.stringify(catalog.grammar.states)} as const;`,
  );

  return `${lines.join('\n')}\n`;
}
