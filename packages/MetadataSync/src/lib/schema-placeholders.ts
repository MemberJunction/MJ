/**
 * @fileoverview Schema-placeholder resolution, SQL-lexical Open App rewriting, and verification (#3618).
 *
 * In Core MJ migrations, `${flyway:defaultSchema}` resolves to `__mj`. In an Open App migration,
 * `${flyway:defaultSchema}` resolves to the app's own schema (e.g. `__mj_BizAppsCommon` or
 * `acme_crm`) while core MJ tables/procedures live in `${mjSchema}`.
 *
 * All rewrites run through the canonical SQL lexical scanner in `@memberjunction/generic-database-provider`
 * so single-quoted string literals (`'...'`, `N'...'`, `E'...'`), comments (`--`, nested `/* ... *\/`),
 * and non-qualifier identifiers (`[User's Name]`) are NEVER corrupted, while PostgreSQL dollar-quoted
 * code bodies (`$$...$$`) ARE scanned as executable SQL code.
 * @module schema-placeholders
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import {
  ApplySchemaPlaceholderRules,
  SCHEMA_PLACEHOLDER_LOOKBEHIND,
  TransformSqlCodeSegments,
  type SqlSchemaPlaceholder,
} from '@memberjunction/generic-database-provider/sql-lexical';
import type { MJConfig, SyncConfig } from '../config';
import { EscapeRegExp } from './sql-set-line';

/** Default MemberJunction core database schema name. */
export const DEFAULT_CORE_SCHEMA = '__mj';

/** Flyway placeholder representing the migration's target schema. */
export const DEFAULT_SCHEMA_PLACEHOLDER_TOKEN = '${flyway:defaultSchema}';

/** Flyway placeholder representing MemberJunction's core schema inside Open App migrations. */
export const MJ_CORE_SCHEMA_PLACEHOLDER_TOKEN = '${mjSchema}';

/** Header comment marker emitted when an Open App SQL log has already been rewritten. */
export const OPEN_APP_SCHEMA_MARKER_PREFIX = '-- mj-app-schema:';

/** Maximum SQL schema identifier length (PostgreSQL NAMEDATALEN - 1 for cross-dialect portability). */
export const MAX_SQL_SCHEMA_IDENTIFIER_LENGTH = 63; // PostgreSQL NAMEDATALEN (64) minus null terminator

/** Cross-dialect SQL schema identifier regex (2-63 chars). */
export const SQL_SCHEMA_IDENTIFIER_REGEX = /^_{0,2}[a-zA-Z][a-zA-Z0-9_]{0,60}[a-zA-Z0-9]$/;

/** The rule used when no mapping is configured: the core schema becomes `${flyway:defaultSchema}`. */
export const DEFAULT_SCHEMA_PLACEHOLDER: SqlSchemaPlaceholder = {
  schema: DEFAULT_CORE_SCHEMA,
  placeholder: DEFAULT_SCHEMA_PLACEHOLDER_TOKEN,
};

/** Schema discovered from a repository's `mj-release.json` or `mj-app.json`. */
export interface DiscoveredRepoAppSchema {
  SchemaName: string;
  SourcePath: string;
  SourceKind: 'mj-release.json' | 'mj-app.json';
}

/** Optional overrides for {@link ResolveSchemaPlaceholders}. */
export interface ResolveSchemaPlaceholdersOptions {
  /** Explicit Open App schema name (e.g. from `--app-schema`). Takes highest precedence. */
  AppSchema?: string;
  /** When true, auto-discover the app schema from `mj-release.json` or `mj-app.json` if no explicit rule exists. */
  AutoAppSchema?: boolean;
  /** Starting directory for auto-discovery (defaults to `process.cwd()`). */
  SearchDir?: string;
  /** Core MJ schema name (defaults to `'__mj'`). */
  CoreSchema?: string;
}

/** Options controlling {@link RewriteOpenAppMigrationSql}. */
export interface RewriteOpenAppMigrationSqlOptions {
  /** Core MJ schema name (defaults to `'__mj'`). */
  CoreSchema?: string;
  /** When true, prepend a `-- mj-app-schema: <schema>` header comment if absent. */
  IncludeMarker?: boolean;
  /**
   * When true, the SQL was produced by a schema-aware logger (such as `SqlLoggingSessionImpl` with
   * `--app-schema` active) where `${flyway:defaultSchema}` ALREADY denotes the app schema. Never
   * remap `${flyway:defaultSchema}` -> `${mjSchema}` in that mode — only rewrite any remaining
   * literal `coreSchema.` / `appSchema.` references.
   */
  SourceAlreadyPlaceholdered?: boolean;
}

/** Result of scanning SQL code segments for schema placeholder correctness. */
export interface SchemaTokenVerificationReport {
  Valid: boolean;
  AppSchema: string;
  CoreSchema: string;
  IsOpenApp: boolean;
  MjSchemaPlaceholderCount: number;
  DefaultSchemaPlaceholderCount: number;
  LeakedCoreSchemaRefs: string[];
  LeakedAppSchemaRefs: string[];
}

/** Validates and returns a trimmed SQL schema identifier, throwing an actionable error when invalid. */
export function ValidateSqlSchemaIdentifier(schema: string, label: string = 'schema'): string {
  const trimmed = schema.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_SQL_SCHEMA_IDENTIFIER_LENGTH ||
    !SQL_SCHEMA_IDENTIFIER_REGEX.test(trimmed)
  ) {
    throw new Error(
      `Invalid ${label} "${schema}": must be a valid SQL schema identifier (2-${MAX_SQL_SCHEMA_IDENTIFIER_LENGTH} alphanumeric/underscore characters).`,
    );
  }
  return trimmed;
}

/**
 * Builds the canonical Flyway placeholder mapping for `appSchema`.
 * - When `appSchema` equals `coreSchema` (case-insensitively), maps `coreSchema` -> `${flyway:defaultSchema}`.
 * - Otherwise (Open App), maps `appSchema` -> `${flyway:defaultSchema}` and `coreSchema` -> `${mjSchema}`.
 */
export function BuildAppSchemaPlaceholders(
  appSchema: string,
  coreSchema: string = DEFAULT_CORE_SCHEMA,
): SqlSchemaPlaceholder[] {
  const trimmedApp = ValidateSqlSchemaIdentifier(appSchema, 'appSchema');
  const trimmedCore = ValidateSqlSchemaIdentifier(coreSchema || DEFAULT_CORE_SCHEMA, 'coreSchema');
  if (trimmedApp.toLowerCase() === trimmedCore.toLowerCase()) {
    return [{ schema: trimmedCore, placeholder: DEFAULT_SCHEMA_PLACEHOLDER_TOKEN }];
  }
  return [
    { schema: trimmedApp, placeholder: DEFAULT_SCHEMA_PLACEHOLDER_TOKEN },
    { schema: trimmedCore, placeholder: MJ_CORE_SCHEMA_PLACEHOLDER_TOKEN },
  ];
}

/**
 * Walks upward from `startDir` (stopping at the repository root containing `.git`) looking for
 * `mj-release.json` or `mj-app.json` and extracts the declared schema name.
 */
export function DiscoverAppSchemaFromRepo(startDir: string): DiscoveredRepoAppSchema | null {
  let current = path.resolve(startDir);
  for (;;) {
    const releasePath = path.join(current, 'mj-release.json');
    if (existsSync(releasePath)) {
      const schemaName = readSchemaFromReleaseContract(releasePath);
      if (schemaName) {
        return { SchemaName: schemaName, SourcePath: releasePath, SourceKind: 'mj-release.json' };
      }
    }

    const appManifestPath = path.join(current, 'mj-app.json');
    if (existsSync(appManifestPath)) {
      const schemaName = readSchemaFromAppManifest(appManifestPath);
      if (schemaName) {
        return { SchemaName: schemaName, SourcePath: appManifestPath, SourceKind: 'mj-app.json' };
      }
    }

    const parent = path.dirname(current);
    if (parent === current || existsSync(path.join(current, '.git'))) {
      break;
    }
    current = parent;
  }
  return null;
}

/**
 * Resolves schema placeholder rules for a push or watch SQL log in priority order:
 * 1. Explicit `options.AppSchema` (`--app-schema`)
 * 2. `.mj-sync.json` `sqlLogging.appSchema`
 * 3. `.mj-sync.json` `sqlLogging.schemaPlaceholders`
 * 4. `mj.config.cjs` `SQLOutput.schemaPlaceholders`
 * 5. Auto-discovered `mj-release.json` / `mj-app.json` schema when `options.AutoAppSchema` is true
 *    (only when discovered schema differs from `coreSchema`)
 * Returns `undefined` when no rule applies so the logger keeps its single-schema default.
 */
export function ResolveSchemaPlaceholders(
  syncConfig: SyncConfig | null | undefined,
  mjConfig: MJConfig | null | undefined,
  options?: ResolveSchemaPlaceholdersOptions,
): SqlSchemaPlaceholder[] | undefined {
  const coreSchema = (options?.CoreSchema ?? mjConfig?.coreSchema ?? DEFAULT_CORE_SCHEMA).trim() || DEFAULT_CORE_SCHEMA;

  const explicitAppSchema = options?.AppSchema?.trim() || syncConfig?.sqlLogging?.appSchema?.trim();
  if (explicitAppSchema) {
    return BuildAppSchemaPlaceholders(explicitAppSchema, coreSchema);
  }

  const fromSync = validRules(syncConfig?.sqlLogging?.schemaPlaceholders);
  if (fromSync.length > 0) {
    return fromSync;
  }

  const fromMjConfig = validRules(sqlOutputRules(mjConfig));
  if (fromMjConfig.length > 0) {
    return fromMjConfig;
  }

  if (options?.AutoAppSchema) {
    const discovered = DiscoverAppSchemaFromRepo(options.SearchDir ?? process.cwd());
    if (discovered && discovered.SchemaName.toLowerCase() !== coreSchema.toLowerCase()) {
      return BuildAppSchemaPlaceholders(discovered.SchemaName, coreSchema);
    }
  }

  return undefined;
}

/**
 * Rewrites each `schema.` / `[schema].` / `"schema".` reference in executable SQL code segments
 * to its placeholder in one case-insensitive pass, preserving string literals and comments verbatim.
 */
export function ApplySchemaPlaceholders(sql: string, rules: readonly SqlSchemaPlaceholder[]): string {
  return ApplySchemaPlaceholderRules(sql, rules);
}

/**
 * Rewrites an Open App migration SQL script so that:
 * - Core MJ references emitted as `${flyway:defaultSchema}` (when `SourceAlreadyPlaceholdered` is
 *   not true and the script is not already marked/containing `${mjSchema}` in code) or literal
 *   `coreSchema` become `${mjSchema}`.
 * - Literal app schema references (`[appSchema].`, `appSchema.`, `"appSchema".`, case-insensitively)
 *   become `${flyway:defaultSchema}`.
 *
 * Strictly skips single-quoted string literals (`'...'`, `N'...'` with `''` escapes, `E'...'`),
 * comments (`--`, nested `/* ... *\/`), and non-qualifier identifiers (`[User's Name]`), while
 * scanning PostgreSQL dollar-quoted code blocks (`$$...$$`).
 */
export function RewriteOpenAppMigrationSql(
  sql: string,
  appSchema: string,
  options?: RewriteOpenAppMigrationSqlOptions,
): string {
  const trimmedApp = ValidateSqlSchemaIdentifier(appSchema, 'appSchema');
  const coreSchema = ValidateSqlSchemaIdentifier(options?.CoreSchema || DEFAULT_CORE_SCHEMA, 'coreSchema');

  if (trimmedApp.toLowerCase() === coreSchema.toLowerCase()) {
    return ApplySchemaPlaceholderRules(sql, [{ schema: coreSchema, placeholder: DEFAULT_SCHEMA_PLACEHOLDER_TOKEN }]);
  }

  const alreadyRewritten =
    options?.SourceAlreadyPlaceholdered === true ||
    hasHeaderOpenAppMarker(sql, trimmedApp) ||
    hasMjSchemaTokenInCode(sql);

  const rules: SqlSchemaPlaceholder[] = alreadyRewritten
    ? BuildAppSchemaPlaceholders(trimmedApp, coreSchema)
    : [
        { schema: DEFAULT_SCHEMA_PLACEHOLDER_TOKEN, placeholder: MJ_CORE_SCHEMA_PLACEHOLDER_TOKEN },
        ...BuildAppSchemaPlaceholders(trimmedApp, coreSchema),
      ];

  const rewritten = ApplySchemaPlaceholderRules(sql, rules);
  if (options?.IncludeMarker && !hasHeaderOpenAppMarker(rewritten, trimmedApp)) {
    const eol = rewritten.includes('\r\n') ? '\r\n' : '\n';
    return `${OPEN_APP_SCHEMA_MARKER_PREFIX} ${trimmedApp}${eol}${rewritten}`;
  }
  return rewritten;
}

/**
 * Scans executable SQL code segments (ignoring single-quoted strings, comments, and non-qualifier
 * identifiers) to verify that no literal core or app schema references leaked into a migration file.
 */
export function VerifyMigrationSchemaTokens(
  sql: string,
  appSchema: string,
  coreSchema: string = DEFAULT_CORE_SCHEMA,
): SchemaTokenVerificationReport {
  const trimmedApp = ValidateSqlSchemaIdentifier(appSchema, 'appSchema');
  const trimmedCore = ValidateSqlSchemaIdentifier(coreSchema || DEFAULT_CORE_SCHEMA, 'coreSchema');
  const isOpenApp = trimmedApp.toLowerCase() !== trimmedCore.toLowerCase();

  let mjSchemaCount = 0;
  let defaultSchemaCount = 0;
  const leakedCore: string[] = [];
  const leakedApp: string[] = [];

  const mjPlaceholderRegex = buildTokenDotRegex(MJ_CORE_SCHEMA_PLACEHOLDER_TOKEN);
  const defaultPlaceholderRegex = buildTokenDotRegex(DEFAULT_SCHEMA_PLACEHOLDER_TOKEN);
  const coreLiteralRegex = buildTokenDotRegex(trimmedCore);
  const appLiteralRegex = isOpenApp ? buildTokenDotRegex(trimmedApp) : null;

  TransformSqlCodeSegments(sql, (segment) => {
    mjSchemaCount += countMatchingTokenDots(segment, mjPlaceholderRegex);
    defaultSchemaCount += countMatchingTokenDots(segment, defaultPlaceholderRegex);
    leakedCore.push(...collectMatchingTokenDots(segment, coreLiteralRegex));
    if (appLiteralRegex) {
      leakedApp.push(...collectMatchingTokenDots(segment, appLiteralRegex));
    }
    return segment;
  });

  return {
    Valid: leakedCore.length === 0 && leakedApp.length === 0,
    AppSchema: trimmedApp,
    CoreSchema: trimmedCore,
    IsOpenApp: isOpenApp,
    MjSchemaPlaceholderCount: mjSchemaCount,
    DefaultSchemaPlaceholderCount: defaultSchemaCount,
    LeakedCoreSchemaRefs: leakedCore,
    LeakedAppSchemaRefs: leakedApp,
  };
}

function buildTokenDotRegex(token: string): RegExp {
  return new RegExp(`${SCHEMA_PLACEHOLDER_LOOKBEHIND}([\\["]?)(${EscapeRegExp(token)})([\\]"]?)\\.`, 'gi');
}

function delimitersMatch(openDelim: string, closeDelim: string): boolean {
  return (
    (openDelim === '' && closeDelim === '') ||
    (openDelim === '[' && closeDelim === ']') ||
    (openDelim === '"' && closeDelim === '"')
  );
}

function countMatchingTokenDots(segment: string, regex: RegExp): number {
  return collectMatchingTokenDots(segment, regex).length;
}

function collectMatchingTokenDots(segment: string, regex: RegExp): string[] {
  const matches: string[] = [];
  regex.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(segment)) !== null) {
    if (delimitersMatch(m[1], m[3])) {
      matches.push(m[0]);
    }
  }
  return matches;
}

/**
 * Checks leading comment/blank header lines ONLY (never inside SQL bodies or multi-line strings)
 * for `-- mj-app-schema: <expectedAppSchema>` matching `expectedAppSchema` case-insensitively.
 */
function hasHeaderOpenAppMarker(sql: string, expectedAppSchema: string): boolean {
  const expectedLower = expectedAppSchema.toLowerCase();
  const lines = sql.split(/\r?\n/);
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed === '') {
      continue;
    }
    if (!trimmed.startsWith('--')) {
      break;
    }
    const match = /^--\s*mj-app-schema:\s*(\S+)\s*$/i.exec(trimmed);
    if (match && match[1].toLowerCase() === expectedLower) {
      return true;
    }
  }
  return false;
}

function hasMjSchemaTokenInCode(sql: string): boolean {
  let found = false;
  const mjRegex = buildTokenDotRegex(MJ_CORE_SCHEMA_PLACEHOLDER_TOKEN);
  TransformSqlCodeSegments(sql, (segment) => {
    if (!found && countMatchingTokenDots(segment, mjRegex) > 0) {
      found = true;
    }
    return segment;
  });
  return found;
}

function readSchemaFromReleaseContract(filePath: string): string | null {
  const parsed = readJsonRecord(filePath);
  if (!parsed) {
    return null;
  }
  return typeof parsed['schema'] === 'string' && parsed['schema'].trim().length > 0
    ? parsed['schema'].trim()
    : null;
}

function readSchemaFromAppManifest(filePath: string): string | null {
  const parsed = readJsonRecord(filePath);
  if (!parsed) {
    return null;
  }
  const releaseBlock = parsed['release'];
  if (isPlainRecord(releaseBlock) && typeof releaseBlock['schema'] === 'string' && releaseBlock['schema'].trim().length > 0) {
    return releaseBlock['schema'].trim();
  }
  const schemaBlock = parsed['schema'];
  if (isPlainRecord(schemaBlock) && typeof schemaBlock['name'] === 'string' && schemaBlock['name'].trim().length > 0) {
    return schemaBlock['name'].trim();
  }
  return null;
}

function readJsonRecord(filePath: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    return isPlainRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** `SQLOutput.schemaPlaceholders` of an `mj.config.cjs`, read without trusting its shape. */
function sqlOutputRules(mjConfig: MJConfig | null | undefined): unknown {
  const sqlOutput: unknown = mjConfig?.SQLOutput;
  if (sqlOutput === null || typeof sqlOutput !== 'object' || !('schemaPlaceholders' in sqlOutput)) {
    return undefined;
  }
  return sqlOutput.schemaPlaceholders;
}

function validRules(value: unknown): SqlSchemaPlaceholder[] {
  if (!Array.isArray(value)) {
    return [];
  }
  const rules: SqlSchemaPlaceholder[] = [];
  for (const entry of value) {
    if (entry !== null && typeof entry === 'object' && 'schema' in entry && 'placeholder' in entry) {
      const { schema, placeholder } = entry;
      if (typeof schema === 'string' && schema.length > 0 && typeof placeholder === 'string' && placeholder.length > 0) {
        rules.push({ schema, placeholder });
      }
    }
  }
  return rules;
}
