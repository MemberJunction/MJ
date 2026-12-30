/**
 * @fileoverview Canonical single-pass SQL lexical scanner, schema-placeholder rewriter, and GO-batch splitter.
 *
 * Splits SQL text into non-code literals/comments/opaque identifiers (preserved verbatim) and
 * executable SQL code segments so Flyway schema placeholder rewrites and GO batch splitting
 * NEVER corrupt SQL string literals (`'...'`, `N'...'`, `E'...'`), comments (`--`, nested
 * `/* ... *\/`), or bracketed/quoted column names containing quotes or dashes (`[User's Name]`).
 *
 * PostgreSQL dollar-quoted blocks (`$$...$$`, `$body$...$body$`) hold executable SQL/PLpgSQL code
 * (functions, `DO` blocks) and are intentionally scanned as SQL code while still preserving any
 * single-quoted string literals and comments inside them.
 */

import type { SqlSchemaPlaceholder } from './types.js';
export type { SqlSchemaPlaceholder };

/**
 * What may not come right before a schema name for it to be rewritten to a placeholder: a word
 * character, `$`, `@` (a variable) or `#` (a temp table). Shared with MetadataSync so both
 * rewrites match the exact same identifiers.
 */
export const SCHEMA_PLACEHOLDER_LOOKBEHIND = '(?<![\\w$@#])';

const GO_BATCH_LINE_PATTERN = /^\s*GO\s*(?:--.*)?$/i;

/** Compiled case-insensitive schema-placeholder matcher. */
export interface CompiledSchemaPlaceholderMatcher {
  Regex: RegExp;
  PlaceholderByLowerSchema: Map<string, string>;
  /** Non-core schema name mapped to `${flyway:defaultSchema}` alongside `${mjSchema}`, if any. */
  OpenAppSchemaName: string | null;
}

/**
 * Scans `sql` in O(n) time and applies `transformCode` strictly to executable SQL code segments,
 * preserving single-quoted strings (`'...'`, `N'...'`, `E'...'` with escaped quotes), `--` line
 * comments, nested `/* ... *\/` block comments, and non-schema-qualifier `[...]` / `"..."`
 * identifiers verbatim.
 */
export function TransformSqlCodeSegments(sql: string, transformCode: (codeSegment: string) => string): string {
  if (!sql) {
    return sql;
  }

  const outputParts: string[] = [];
  let codeStart = 0;
  let i = 0;
  const len = sql.length;

  const flushCode = (endIndex: number): void => {
    if (endIndex > codeStart) {
      outputParts.push(transformCode(sql.slice(codeStart, endIndex)));
    }
  };

  while (i < len) {
    const ch = sql[i];
    const next = i + 1 < len ? sql[i + 1] : '';

    if (ch === '-' && next === '-') {
      flushCode(i);
      const end = scanLineComment(sql, i);
      outputParts.push(sql.slice(i, end));
      i = end;
      codeStart = i;
      continue;
    }

    if (ch === '/' && next === '*') {
      flushCode(i);
      const end = scanBlockComment(sql, i);
      outputParts.push(sql.slice(i, end));
      i = end;
      codeStart = i;
      continue;
    }

    if (ch === "'") {
      const isPgEscape = isPostgresEscapeStringStart(sql, i);
      flushCode(i);
      const end = scanSingleQuotedString(sql, i, isPgEscape);
      outputParts.push(sql.slice(i, end));
      i = end;
      codeStart = i;
      continue;
    }

    // Bracketed `[...]` or double-quoted `"..."` identifiers:
    // - If immediately followed by `.`, keep inside the code segment so `[schema].` / `"schema".` can be rewritten.
    // - Otherwise emit verbatim as an opaque identifier so `[User's Name]` or `"a--b"` never desyncs quotes/comments.
    if (ch === '[') {
      const end = scanBracketIdentifier(sql, i);
      if (end < len && sql[end] === '.') {
        i = end;
        continue;
      }
      flushCode(i);
      outputParts.push(sql.slice(i, end));
      i = end;
      codeStart = i;
      continue;
    }

    if (ch === '"') {
      const end = scanDoubleQuotedIdentifier(sql, i);
      if (end < len && sql[end] === '.') {
        i = end;
        continue;
      }
      flushCode(i);
      outputParts.push(sql.slice(i, end));
      i = end;
      codeStart = i;
      continue;
    }

    i++;
  }

  flushCode(len);
  return outputParts.join('');
}

/**
 * Rewrites each schema reference (`schema.`, `[schema].`, or `"schema".`) in SQL code segments
 * to its configured Flyway placeholder in one case-insensitive pass, leaving string literals,
 * comments, non-qualifier identifiers, and mismatched delimiters untouched.
 */
export function ApplySchemaPlaceholderRules(sql: string, rules: readonly SqlSchemaPlaceholder[]): string {
  const compiled = CompileSchemaPlaceholderRules(rules);
  if (!compiled) {
    return sql;
  }
  return ApplyCompiledSchemaPlaceholders(sql, compiled);
}

/**
 * Compiles `rules` into a single-pass case-insensitive matcher. The first valid rule for each
 * schema (compared case-insensitively) wins. Returns `null` when no usable rules are present.
 */
export function CompileSchemaPlaceholderRules(
  rules: readonly SqlSchemaPlaceholder[] | undefined,
): CompiledSchemaPlaceholderMatcher | null {
  const placeholderByLowerSchema = new Map<string, string>();
  const orderedSchemas: string[] = [];
  let defaultSchemaTarget: string | null = null;
  let hasMjSchemaRule = false;

  for (const rule of rules ?? []) {
    if (!rule?.schema || !rule.placeholder) {
      continue;
    }
    const lower = rule.schema.toLowerCase();
    if (!placeholderByLowerSchema.has(lower)) {
      placeholderByLowerSchema.set(lower, rule.placeholder);
      orderedSchemas.push(rule.schema);
      if (rule.placeholder === '${flyway:defaultSchema}' && lower !== '__mj') {
        defaultSchemaTarget = rule.schema;
      }
      if (rule.placeholder === '${mjSchema}') {
        hasMjSchemaRule = true;
      }
    }
  }

  if (placeholderByLowerSchema.size === 0) {
    return null;
  }

  const alternation = orderedSchemas
    .sort((a, b) => b.length - a.length)
    .map(escapeRegexLiteral)
    .join('|');

  // Single character classes `[\["]?` and `[\]"]?` avoid ambiguous empty branches (linear O(n), ReDoS-safe).
  const regex = new RegExp(`${SCHEMA_PLACEHOLDER_LOOKBEHIND}([\\["]?)(${alternation})([\\]"]?)\\.`, 'gi');
  return {
    Regex: regex,
    PlaceholderByLowerSchema: placeholderByLowerSchema,
    OpenAppSchemaName: hasMjSchemaRule && defaultSchemaTarget ? defaultSchemaTarget : null,
  };
}

/** Applies a precompiled {@link CompiledSchemaPlaceholderMatcher} over SQL code segments only. */
export function ApplyCompiledSchemaPlaceholders(sql: string, matcher: CompiledSchemaPlaceholderMatcher): string {
  return TransformSqlCodeSegments(sql, (segment) => replaceCompiledPlaceholders(segment, matcher));
}

/**
 * Splits a SQL script into parts capped at `maxLines` along top-level `GO` batch separators using
 * the canonical SQL lexer (never splitting `GO` inside single-quoted strings, `E'...'` strings,
 * bracketed/double-quoted identifiers, or nested block comments). Repeats leading header comment
 * lines (such as `-- mj-app-schema:`) on every emitted part and preserves original CRLF/LF endings.
 */
export function SplitSqlAtTopLevelGo(sql: string, maxLines: number | undefined): string[] {
  if (!maxLines || maxLines <= 0) {
    return [sql];
  }
  const eol = sql.includes('\r\n') ? '\r\n' : '\n';
  const allLines = sql.split(/\r?\n/);
  if (allLines.length <= maxLines) {
    return [sql];
  }

  const { HeaderLines, BodyLines } = extractLeadingHeaderComments(allLines);
  const batches = splitBodyLinesIntoGoBatches(BodyLines);
  if (batches.length <= 1) {
    return [sql];
  }

  const parts: string[] = [];
  let currentLines: string[] = [...HeaderLines];

  for (const batch of batches) {
    const wouldExceed = currentLines.length > HeaderLines.length && currentLines.length + batch.length > maxLines;
    if (wouldExceed) {
      parts.push(currentLines.join(eol).trimEnd() + eol);
      currentLines = [...HeaderLines];
    }
    currentLines.push(...batch);
  }

  if (currentLines.length > HeaderLines.length) {
    parts.push(currentLines.join(eol).trimEnd() + eol);
  }

  return parts.length > 0 ? parts : [sql];
}

function replaceCompiledPlaceholders(codeSegment: string, matcher: CompiledSchemaPlaceholderMatcher): string {
  matcher.Regex.lastIndex = 0;
  return codeSegment.replace(
    matcher.Regex,
    (match: string, openDelim: string, schemaName: string, closeDelim: string): string => {
      if (!delimitersMatch(openDelim, closeDelim)) {
        return match;
      }
      const placeholder = matcher.PlaceholderByLowerSchema.get(schemaName.toLowerCase());
      if (!placeholder) {
        return match;
      }
      return `${openDelim}${placeholder}${closeDelim}.`;
    },
  );
}

function delimitersMatch(openDelim: string, closeDelim: string): boolean {
  return (
    (openDelim === '' && closeDelim === '') ||
    (openDelim === '[' && closeDelim === ']') ||
    (openDelim === '"' && closeDelim === '"')
  );
}

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function scanLineComment(sql: string, start: number): number {
  const newline = sql.indexOf('\n', start + 2);
  return newline === -1 ? sql.length : newline + 1;
}

function scanBlockComment(sql: string, start: number): number {
  let depth = 1;
  let i = start + 2;
  const len = sql.length;
  while (i < len && depth > 0) {
    if (sql[i] === '/' && i + 1 < len && sql[i + 1] === '*') {
      depth++;
      i += 2;
      continue;
    }
    if (sql[i] === '*' && i + 1 < len && sql[i + 1] === '/') {
      depth--;
      i += 2;
      continue;
    }
    i++;
  }
  return i;
}

function isPostgresEscapeStringStart(sql: string, quoteIndex: number): boolean {
  if (quoteIndex === 0) {
    return false;
  }
  const prev = sql[quoteIndex - 1];
  if (prev !== 'E' && prev !== 'e') {
    return false;
  }
  if (quoteIndex === 1) {
    return true;
  }
  return !/[A-Za-z0-9_$]/.test(sql[quoteIndex - 2]);
}

function scanSingleQuotedString(sql: string, quoteStart: number, allowBackslashEscape: boolean): number {
  let i = quoteStart + 1;
  const len = sql.length;
  while (i < len) {
    const ch = sql[i];
    if (allowBackslashEscape && ch === '\\' && i + 1 < len) {
      i += 2;
      continue;
    }
    if (ch === "'") {
      if (i + 1 < len && sql[i + 1] === "'") {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return len;
}

function scanBracketIdentifier(sql: string, start: number): number {
  let i = start + 1;
  const len = sql.length;
  while (i < len) {
    if (sql[i] === ']') {
      if (i + 1 < len && sql[i + 1] === ']') {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return len;
}

function scanDoubleQuotedIdentifier(sql: string, start: number): number {
  let i = start + 1;
  const len = sql.length;
  while (i < len) {
    if (sql[i] === '"') {
      if (i + 1 < len && sql[i + 1] === '"') {
        i += 2;
        continue;
      }
      return i + 1;
    }
    i++;
  }
  return len;
}

function extractLeadingHeaderComments(lines: readonly string[]): { HeaderLines: string[]; BodyLines: string[] } {
  let idx = 0;
  while (idx < lines.length) {
    const trimmed = lines[idx].trim();
    if (trimmed === '' || trimmed.startsWith('--')) {
      idx++;
    } else {
      break;
    }
  }
  return {
    HeaderLines: lines.slice(0, idx),
    BodyLines: lines.slice(idx),
  };
}

interface SqlScanState {
  InSingleQuote: boolean;
  PgEscapeString: boolean;
  InBracketIdent: boolean;
  InDoubleQuoteIdent: boolean;
  BlockCommentDepth: number;
}

function splitBodyLinesIntoGoBatches(lines: readonly string[]): string[][] {
  const batches: string[][] = [];
  let currentBatch: string[] = [];
  const state: SqlScanState = {
    InSingleQuote: false,
    PgEscapeString: false,
    InBracketIdent: false,
    InDoubleQuoteIdent: false,
    BlockCommentDepth: 0,
  };

  for (const line of lines) {
    currentBatch.push(line);

    const isTopLevel =
      !state.InSingleQuote &&
      !state.InBracketIdent &&
      !state.InDoubleQuoteIdent &&
      state.BlockCommentDepth === 0;
    if (isTopLevel && GO_BATCH_LINE_PATTERN.test(line)) {
      batches.push(currentBatch);
      currentBatch = [];
      continue;
    }

    advanceSqlScanStateForLine(line, state);
  }

  if (currentBatch.some((l) => l.trim().length > 0)) {
    batches.push(currentBatch);
  }

  return batches;
}

function advanceSqlScanStateForLine(line: string, state: SqlScanState): void {
  let i = 0;
  const len = line.length;
  while (i < len) {
    const ch = line[i];
    const next = i + 1 < len ? line[i + 1] : '';

    if (state.InSingleQuote) {
      if (state.PgEscapeString && ch === '\\' && i + 1 < len) {
        i += 2;
        continue;
      }
      if (ch === "'") {
        if (next === "'") {
          i += 2;
          continue;
        }
        state.InSingleQuote = false;
        state.PgEscapeString = false;
      }
      i++;
      continue;
    }

    if (state.InBracketIdent) {
      if (ch === ']') {
        if (next === ']') {
          i += 2;
          continue;
        }
        state.InBracketIdent = false;
      }
      i++;
      continue;
    }

    if (state.InDoubleQuoteIdent) {
      if (ch === '"') {
        if (next === '"') {
          i += 2;
          continue;
        }
        state.InDoubleQuoteIdent = false;
      }
      i++;
      continue;
    }

    if (state.BlockCommentDepth > 0) {
      if (ch === '/' && next === '*') {
        state.BlockCommentDepth++;
        i += 2;
        continue;
      }
      if (ch === '*' && next === '/') {
        state.BlockCommentDepth--;
        i += 2;
        continue;
      }
      i++;
      continue;
    }

    if (ch === '-' && next === '-') {
      break;
    }
    if (ch === '/' && next === '*') {
      state.BlockCommentDepth = 1;
      i += 2;
      continue;
    }
    if (ch === "'") {
      state.InSingleQuote = true;
      state.PgEscapeString = isPostgresEscapeStringStart(line, i);
      i++;
      continue;
    }
    if (ch === '[') {
      state.InBracketIdent = true;
      i++;
      continue;
    }
    if (ch === '"') {
      state.InDoubleQuoteIdent = true;
      i++;
      continue;
    }
    i++;
  }
}
