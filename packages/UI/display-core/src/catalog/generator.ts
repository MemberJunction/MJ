/**
 * Deterministic, sorted-key, timestamp-free catalog and AI declaration generator for `@memberjunction/display-core`.
 */

import {
  DISPLAY_MODALITY_DESCRIPTORS,
  DISPLAY_PUBLIC_TOKENS,
  DISPLAY_WRAPPER_DESCRIPTORS,
} from './descriptors.js';

/** Catalog entry for one display modality. */
export interface DisplayCatalogModalityEntry {
  configKeys: string[];
  driverClass: string;
  name: string;
  summary: string;
  supportsDrillDown: boolean;
}

/** Catalog entry for one wrapper display component. */
export interface DisplayCatalogWrapperEntry {
  name: string;
  props: string[];
  summary: string;
}

/** Catalog entry for one public display CSS token. */
export interface DisplayCatalogTokenEntry {
  description: string;
  fallsBackTo: string;
  name: string;
}

/** Complete deterministic `displays.json` document (zero timestamps). */
export interface DisplayCatalogDocument {
  displays: DisplayCatalogModalityEntry[];
  layer: 'runtime';
  packageName: '@memberjunction/display-core';
  schemaVersion: '1.0.0';
  tokens: DisplayCatalogTokenEntry[];
  wrappers?: DisplayCatalogWrapperEntry[];
}

/** Complete deterministic `tokens.json` document. */
export interface DisplayTokensDocument {
  packageName: '@memberjunction/display-core';
  schemaVersion: '1.0.0';
  tokens: DisplayCatalogTokenEntry[];
}

/** Builds the deterministic `displays.json` catalog object. */
export function BuildDisplayCatalog(): DisplayCatalogDocument {
  return {
    displays: [...DISPLAY_MODALITY_DESCRIPTORS]
      .sort((a, b) => a.Name.localeCompare(b.Name))
      .map((d) => ({
        configKeys: [...d.ConfigKeys].sort((a, b) => a.localeCompare(b)),
        driverClass: d.DriverClass,
        name: d.Name,
        summary: d.Summary,
        supportsDrillDown: d.SupportsDrillDown,
      })),
    layer: 'runtime',
    packageName: '@memberjunction/display-core',
    schemaVersion: '1.0.0',
    tokens: [...DISPLAY_PUBLIC_TOKENS]
      .sort((a, b) => a.Name.localeCompare(b.Name))
      .map((t) => ({
        description: t.Description,
        fallsBackTo: t.FallsBackTo,
        name: t.Name,
      })),
    wrappers: [...DISPLAY_WRAPPER_DESCRIPTORS]
      .sort((a, b) => a.Name.localeCompare(b.Name))
      .map((w) => ({
        name: w.Name,
        props: [...w.Props].sort((a, b) => a.localeCompare(b)),
        summary: w.Summary,
      })),
  };
}

/** Builds the deterministic `tokens.json` document. */
export function BuildDisplayTokensDocument(): DisplayTokensDocument {
  return {
    packageName: '@memberjunction/display-core',
    schemaVersion: '1.0.0',
    tokens: [...DISPLAY_PUBLIC_TOKENS]
      .sort((a, b) => a.Name.localeCompare(b.Name))
      .map((t) => ({
        description: t.Description,
        fallsBackTo: t.FallsBackTo,
        name: t.Name,
      })),
  };
}

/** Formats the display catalog as deterministic 2-space indented JSON with trailing newline. */
export function FormatDisplayCatalogJson(catalog: DisplayCatalogDocument = BuildDisplayCatalog()): string {
  return `${JSON.stringify(catalog, null, 2)}\n`;
}

/** Formats the display tokens document as deterministic 2-space indented JSON with trailing newline. */
export function FormatDisplayTokensJson(tokens: DisplayTokensDocument = BuildDisplayTokensDocument()): string {
  return `${JSON.stringify(tokens, null, 2)}\n`;
}

/** Generates deterministic, timestamp-free ambient AI authoring declarations for all 13 view types. */
export function GenerateDisplayAiDeclarations(catalog: DisplayCatalogDocument = BuildDisplayCatalog()): string {
  const lines: string[] = [
    '// Generated deterministically from @memberjunction/display-core descriptors.',
    '// Zero timestamps. Regenerate via `pnpm run catalog:generate`.',
    '',
    `export type MJBuiltInDisplayType = ${catalog.displays.map((d) => `'${d.name}'`).join(' | ')};`,
    `export type MJBuiltInDisplayDriver = ${catalog.displays.map((d) => `'${d.driverClass}'`).join(' | ')};`,
    '',
  ];
  for (const d of catalog.displays) {
    lines.push(`/** ${d.summary} */`);
    lines.push(`export interface MJ${d.name}DisplayKeys {`);
    for (const k of d.configKeys) {
      lines.push(`  '${k}': true;`);
    }
    lines.push('}');
    lines.push('');
  }
  lines.push(`export const MJ_DISPLAY_TOKENS = ${JSON.stringify(catalog.tokens.map((t) => t.name))} as const;`);
  return `${lines.join('\n')}\n`;
}
