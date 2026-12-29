/**
 * @fileoverview SQL Logging Implementation for Generic Database Provider
 *
 * This module provides SQL statement logging functionality with file I/O,
 * filtering, formatting, and session management capabilities. It is
 * database-agnostic and shared between all platform-specific providers.
 *
 * @module @memberjunction/generic-database-provider/SqlLogger
 */

import * as fs from 'fs';
import * as path from 'path';
import { format as formatSql } from 'sql-formatter';
import { ensureRegExps } from '@memberjunction/global';
import { SQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import { SqlLoggingOptions, SqlLoggingSession, SqlSchemaPlaceholder } from './types.js';

/** Line written in place of a statement whose `TransformStatement` threw. */
export const TRANSFORM_FAILED_LINE = '-- Statement not logged: TransformStatement failed';

/** Text `ApplyStatementTransforms` returns when a transform throws. */
export const TRANSFORM_FAILED_PLACEHOLDER = '[statement hidden: TransformStatement failed]';

/** The text parts of one statement that `TransformStatement` runs on. */
interface StatementParts {
  query: string;
  simpleSQLFallback?: string;
  description?: string;
  paramComment?: string;
}

/**
 * What may not come right before a schema name for it to be rewritten to a placeholder: a word
 * character, `$`, `@` (a variable) or `#` (a temp table). Shared with MetadataSync's `SQLLogger` so
 * both rewrites match the same names.
 */
export const SCHEMA_PLACEHOLDER_LOOKBEHIND = '(?<![\\w$@#])';

/** Compiled `schemaPlaceholders` rules: one regex over every schema and a schema -> placeholder map. */
interface SchemaPlaceholderMatcher {
  regex: RegExp;
  placeholderBySchema: Map<string, string>;
}

/** Lexical token kind emitted by the lightweight SQL scanner in `SqlLoggingSessionImpl`. */
type SqlSegmentKind = 'code' | 'string' | 'dollar_string' | 'quoted_ident' | 'line_comment' | 'block_comment';

interface SqlSegment {
  kind: SqlSegmentKind;
  text: string;
}

/** Fine-grained non-trivia PostgreSQL token used for scope-aware alias tracking and schema rewriting. */
type PgTokenKind =
  | 'word'
  | 'quoted_ident'
  | 'dot'
  | 'lparen'
  | 'rparen'
  | 'comma'
  | 'semicolon'
  | 'typecast'
  | 'string'
  | 'dollar_string'
  | 'other';

interface PgToken {
  kind: PgTokenKind;
  text: string;
  start: number;
  end: number;
  upper: string;
}

interface PgScope {
  parent: PgScope | null;
  aliases: Set<string>;
}

interface TextEdit {
  start: number;
  end: number;
  replacement: string;
}

interface DecodedPgLiteral {
  kind: 'plain' | 'escape' | 'unicode';
  escapeChar: string;
  decoded: string;
  charSpans: Array<{ start: number; end: number }>;
}

/** Keywords that start a subquery / CTE query block when immediately following `(`. */
const PG_SUBQUERY_STARTERS = new Set([
  'SELECT', 'WITH', 'VALUES', 'TABLE', 'INSERT', 'UPDATE', 'DELETE', 'MERGE',
]);

/** Keywords that precede a grouping parenthesis rather than a function call. */
const PG_NON_CALL_PAREN_PREDECESSORS = new Set([
  'IN', 'EXISTS', 'NOT', 'AND', 'OR', 'ON', 'WHERE', 'HAVING', 'WHEN', 'THEN', 'ELSE',
  'CASE', 'FROM', 'JOIN', 'USING', 'VALUES', 'SET', 'RETURN', 'RETURNING', 'AS', 'BY',
  'OVER', 'PARTITION', 'FILTER', 'CHECK', 'UNIQUE', 'KEY', 'REFERENCES', 'SELECT',
  'DISTINCT', 'ANY', 'ALL', 'SOME', 'LATERAL', 'CONFLICT', 'INTO', 'TABLE',
]);

/** Keywords that cannot serve as an implicit (AS-less) table alias in a FROM/JOIN/UPDATE target. */
const PG_NON_ALIAS_KEYWORDS = new Set([
  'WHERE', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'CROSS', 'NATURAL', 'OUTER',
  'ON', 'USING', 'GROUP', 'HAVING', 'WINDOW', 'ORDER', 'LIMIT', 'OFFSET', 'FETCH',
  'FOR', 'UNION', 'INTERSECT', 'EXCEPT', 'SET', 'VALUES', 'RETURNING', 'INTO',
  'WHEN', 'THEN', 'ELSE', 'END', 'AND', 'OR', 'AS', 'LATERAL', 'TABLESAMPLE',
  'WITH', 'ONLY', 'CONFLICT', 'DO', 'SELECT', 'FROM', 'DEFAULT', 'OVERRIDING',
]);

/** Keywords that terminate a FROM / USING table list at the same parenthesis depth. */
const PG_FROM_TERMINATORS = new Set([
  'WHERE', 'GROUP', 'HAVING', 'WINDOW', 'ORDER', 'LIMIT', 'OFFSET', 'FETCH', 'FOR',
  'UNION', 'INTERSECT', 'EXCEPT', 'RETURNING', 'SET', 'VALUES', 'INTO', 'WHEN',
]);

/** Keywords directly preceding `UPDATE` where `UPDATE` is NOT a DML statement target. */
const PG_NON_DML_UPDATE_PREDECESSORS = new Set([
  'DO', 'FOR', 'OR', 'BEFORE', 'AFTER', 'INSTEAD', 'ON', 'GRANT', 'REVOKE', 'THEN',
]);

/** Unambiguous object-introducing keywords (deliberately excluding `ON`, which also introduces JOIN predicates). */
const PG_OBJECT_INTRO_KEYWORDS = new Set([
  'TABLE', 'VIEW', 'INDEX', 'FUNCTION', 'PROCEDURE', 'TRIGGER', 'TYPE', 'SEQUENCE',
  'DOMAIN', 'CALL', 'PERFORM', 'REFERENCES', 'TRUNCATE', 'ONLY', 'LATERAL',
  'AGGREGATE', 'OPERATOR', 'COLLATION', 'CONVERSION', 'EXTENSION', 'LOCK',
  'VACUUM', 'ANALYZE', 'CLUSTER', 'REINDEX', 'REFRESH',
]);

/** COPY option keywords before `AS '...'` where the string is a COPY option value, not a routine body. */
const PG_COPY_AS_OPTION_KEYWORDS = new Set([
  'NULL', 'DELIMITER', 'QUOTE', 'ESCAPE', 'FORCE_QUOTE', 'FORCE_NOT_NULL', 'FORCE_NULL', 'ENCODING', 'HEADER',
]);

/**
 * Internal implementation of SqlLoggingSession that handles SQL statement logging to files.
 * This class manages file I/O, SQL formatting, and filtering based on session options.
 *
 * @internal
 */
export class SqlLoggingSessionImpl implements SqlLoggingSession {
  public readonly id: string;
  public readonly filePath: string;
  public readonly startTime: Date;
  public readonly options: SqlLoggingOptions;
  private _statementCount: number = 0;
  private _emittedStatementCount: number = 0; // Track actually emitted statements
  private _currentBatchVariableCount: number = 0; // Running count of DECLARE @var declarations in current batch
  private _currentBatchDeclaredNames = new Set<string>(); // Lower-cased @names declared in the current batch (threshold mode)
  private _fileHandle: fs.promises.FileHandle | null = null;
  private _disposed: boolean = false;
  private _compiledPatterns: RegExp[] | undefined;
  private _dialect: SQLDialect;
  /** Compiled `schemaPlaceholders`; null when the session has no usable rules. */
  private _schemaPlaceholderMatcher: SchemaPlaceholderMatcher | null;

  /**
   * @param dialect - The SQL dialect to use for platform-specific SQL emission
   *   (e.g. Flyway placeholder escaping, batch separators). Defaults to SQL
   *   Server when not provided so existing callers and tests keep working
   *   without immediately threading a dialect through every call site.
   */
  constructor(id: string, filePath: string, options: SqlLoggingOptions = {}, dialect: SQLDialect = new SQLServerDialect()) {
    this.id = id;
    this.filePath = filePath;
    this.startTime = new Date();
    this.options = options;
    this._dialect = dialect;

    // Compile patterns once during construction
    if (options.filterPatterns && options.filterPatterns.length > 0) {
      this._compiledPatterns = ensureRegExps(options.filterPatterns);
    }
    this._schemaPlaceholderMatcher = SqlLoggingSessionImpl._compileSchemaPlaceholders(options.schemaPlaceholders);
  }

  /**
   * Gets the count of SQL statements actually written to the log file
   * @returns The number of emitted statements (after filtering)
   */
  public get statementCount(): number {
    return this._emittedStatementCount; // Return actually emitted statements
  }

  /**
   * Initializes the logging session by creating the log file and writing the header
   * @throws Error if file creation fails
   */
  public async initialize(): Promise<void> {
    // Ensure directory exists
    const dir = path.dirname(this.filePath);
    await fs.promises.mkdir(dir, { recursive: true });

    // Open file for writing
    this._fileHandle = await fs.promises.open(this.filePath, 'w');

    // Write header comment
    const header = this._generateHeader();
    await this._fileHandle.writeFile(header);
  }

  /**
   * Logs a SQL statement to the file, applying filtering and formatting based on session options
   *
   * @param query - The SQL query to log
   * @param parameters - Optional parameters for the query
   * @param description - Optional description for this operation
   * @param isMutation - Whether this is a data mutation operation
   * @param simpleSQLFallback - Optional simple SQL to use if logRecordChangeMetadata=false
   */
  public async LogSqlStatement(query: string, parameters?: unknown, description?: string, isMutation: boolean = false, simpleSQLFallback?: string): Promise<void> {
    // The SQL that ran decides the "(core SP call only)" tag
    const fallbackDiffersFromQuery = simpleSQLFallback !== query;
    let paramComment = this._buildParameterComment(parameters);

    // The session reads only the transformed text from here on
    if (this.options.TransformStatement) {
      const transformed = this._transformParts({ query, simpleSQLFallback, description, paramComment });
      if (!transformed) {
        return this._writeTransformFailure(isMutation);
      }
      ({ query, simpleSQLFallback, description, paramComment } = transformed);
    }
    const verbose = this.options.verboseOutput === true;

    if (verbose) {
      console.log(`=== SESSION ${this.id} LOG ATTEMPT ===`);
      console.log(`Session disposed: ${this._disposed}, File handle exists: ${!!this._fileHandle}`);
      console.log(`Query (first 100 chars): ${query.substring(0, 100)}...`);
      console.log(`isMutation: ${isMutation}, description: ${description || 'none'}`);
      console.log(`Options:`, this.options);
    }

    if (this._disposed || !this._fileHandle) {
      if (verbose) {
        console.log(`Session ${this.id}: Skipping - disposed or no file handle`);
      }
      return;
    }

    // Filter statements based on statementTypes option
    const statementTypes = this.options.statementTypes || 'both';
    if (verbose) {
      console.log(`Session ${this.id}: Statement filter check - statementTypes: ${statementTypes}, isMutation: ${isMutation}`);
    }

    if (statementTypes === 'mutations' && !isMutation) {
      if (verbose) {
        console.log(`Session ${this.id}: Skipping - mutations only but this is not a mutation`);
      }
      return; // Skip logging non-mutation statements
    }
    if (statementTypes === 'queries' && isMutation) {
      if (verbose) {
        console.log(`Session ${this.id}: Skipping - queries only but this is a mutation`);
      }
      return; // Skip logging mutation statements
    }

    if (verbose) {
      console.log(`Session ${this.id}: Statement passed type filters, proceeding to process`);
    }

    let logEntry = '';

    // Add description comment if provided
    if (description) {
      logEntry += `-- ${description}\n`;
    }

    // Process the SQL statement
    let processedQuery = query;

    // Use simple SQL fallback if this session has logRecordChangeMetadata=false (default) and fallback is provided
    if (this.options.logRecordChangeMetadata !== true && simpleSQLFallback) {
      processedQuery = simpleSQLFallback;
      // Tag the description only when the logged text actually differs from what ran.
      // A save on an entity without record-change tracking can hand over a fallback that is
      // byte-identical to the executed SQL (a forced update), and tagging that would misreport it.
      if (description && fallbackDiffersFromQuery && !description.includes('(core SP call only)')) {
        logEntry = logEntry.replace(`-- ${description}\n`, `-- ${description} (core SP call only)\n`);
      }
    }

    // Apply pattern filtering on the processed query
    if (this._compiledPatterns && this._compiledPatterns.length > 0) {
      const filterType = this.options.filterType || 'exclude'; // Default to exclude
      const anyPatternMatches = this._compiledPatterns.some(pattern => pattern.test(processedQuery));

      if (verbose) {
        console.log(`Session ${this.id}: Pattern filter check - filterType: ${filterType}, patterns: ${this._compiledPatterns.length}, anyMatch: ${anyPatternMatches}`);
        console.log(`Session ${this.id}: Testing against processedQuery: ${processedQuery.substring(0, 100)}...`);
      }

      if (filterType === 'exclude' && anyPatternMatches) {
        if (verbose) {
          console.log(`Session ${this.id}: Skipping - exclude pattern matched`);
        }
        return; // Skip logging if any exclude pattern matches
      }

      if (filterType === 'include' && !anyPatternMatches) {
        if (verbose) {
          console.log(`Session ${this.id}: Skipping - no include pattern matched`);
        }
        return; // Skip logging if no include pattern matches
      }
    }

    // Escape ${...} inside string literals so Flyway does not read captured data as a placeholder.
    // Runs after TransformStatement, so SQL a transform adds is escaped too.
    if (this.options.formatAsMigration || this.options.escapeFlywaySyntax) {
      processedQuery = this._escapeFlywaySyntaxInStrings(processedQuery);
    }

    // Replace schema names with Flyway placeholders if migration format. Runs after
    // TransformStatement, so a transform emits real schema names and they are rewritten here.
    if (this.options.formatAsMigration) {
      processedQuery = this._applySchemaPlaceholders(processedQuery, verbose);
    }

    // Apply pretty printing if enabled
    if (this.options.prettyPrint) {
      processedQuery = this._prettyPrintSql(processedQuery);
    }

    // Add the SQL statement, ensuring the semicolon never lands inside a trailing `-- ...` comment
    const isPostgres = this._dialect.PlatformKey === 'postgresql';
    const terminatorPrefix = this._endsWithUnterminatedLineComment(processedQuery, isPostgres) ? '\n' : '';
    logEntry += `${processedQuery}${terminatorPrefix};\n`;

    // Add parameter comment if parameters exist
    if (paramComment !== undefined) {
      logEntry += `${paramComment}\n`;
    }

    // Batch separator logic:
    // - Threshold mode: emit separator when accumulated variable declarations reach the threshold,
    //   OR when this statement would redeclare a name the current batch already declared. Save-call
    //   variable suffixes are deterministic per record (GenericDatabaseProvider.allocateSaveCallSuffix),
    //   so the same record saved twice in one window emits identical DECLARE lists; SQL Server rejects
    //   a redeclared variable inside one batch, so the capture would fail on replay without this guard.
    //   The separator is prepended BEFORE the current statement (ending the previous batch).
    // - Legacy mode (no threshold): emit separator after every statement.
    const threshold = this.options.variableBatchThreshold;
    if (this.options.batchSeparator && threshold && threshold > 0) {
      const declaredNames = this._collectVariableDeclarations(processedQuery);
      if (declaredNames.length > 0) {
        const redeclaresName = declaredNames.some((name) => this._currentBatchDeclaredNames.has(name));
        if (this._currentBatchVariableCount > 0 && (redeclaresName || this._currentBatchVariableCount + declaredNames.length >= threshold)) {
          // End the previous batch before this statement
          logEntry = `${this.options.batchSeparator}\n\n` + logEntry;
          this._currentBatchVariableCount = declaredNames.length;
          this._currentBatchDeclaredNames = new Set(declaredNames);
        } else {
          this._currentBatchVariableCount += declaredNames.length;
          for (const name of declaredNames) {
            this._currentBatchDeclaredNames.add(name);
          }
        }
      }
    } else if (this.options.batchSeparator) {
      logEntry += `\n${this.options.batchSeparator}\n`;
    }

    logEntry += '\n'; // Add blank line between statements

    if (verbose) {
      console.log(`Session ${this.id}: About to write log entry (${logEntry.length} chars)`);
      console.log(`Session ${this.id}: Log entry preview: ${logEntry.substring(0, 200)}...`);
    }

    try {
      await this._fileHandle.writeFile(logEntry);
      this._statementCount++;
      this._emittedStatementCount++; // Track actually emitted statements
      if (verbose) {
        console.log(`Session ${this.id}: Successfully wrote to file. New counts - total: ${this._statementCount}, emitted: ${this._emittedStatementCount}`);
      }
    } catch (error) {
      console.error(`Session ${this.id}: Error writing to file:`, error);
      throw error;
    }
  }

  /** Builds the `-- Parameters: …` line, or undefined when there are no parameters to show. */
  private _buildParameterComment(parameters: unknown): string | undefined {
    let paramStr = '';
    if (Array.isArray(parameters)) {
      paramStr = parameters.map((p: unknown, i: number) => `@p${i}='${p}'`).join(', ');
    } else if (parameters && typeof parameters === 'object') {
      paramStr = Object.entries(parameters as Record<string, unknown>)
        .map(([key, value]) => `@${key}='${value}'`)
        .join(', ');
    }
    return paramStr ? `-- Parameters: ${paramStr}` : undefined;
  }

  /** Runs `TransformStatement` on each text part. Returns null when the transform throws. */
  private _transformParts(parts: StatementParts): StatementParts | null {
    const transform = this.options.TransformStatement;
    if (!transform) {
      return parts;
    }
    try {
      return {
        query: transform(parts.query),
        simpleSQLFallback: parts.simpleSQLFallback !== undefined ? transform(parts.simpleSQLFallback) : undefined,
        description: parts.description !== undefined ? transform(parts.description) : undefined,
        paramComment: parts.paramComment !== undefined ? transform(parts.paramComment) : undefined,
      };
    } catch {
      return null;
    }
  }

  /** Writes the fixed placeholder line in place of a statement whose transform threw. */
  private async _writeTransformFailure(isMutation: boolean): Promise<void> {
    console.error(`Session ${this.id}: TransformStatement failed; the statement was not logged`);
    if (this._disposed || !this._fileHandle) {
      return;
    }
    const statementTypes = this.options.statementTypes || 'both';
    if ((statementTypes === 'mutations' && !isMutation) || (statementTypes === 'queries' && isMutation)) {
      return;
    }
    try {
      await this._fileHandle.writeFile(`${TRANSFORM_FAILED_LINE}\n\n`);
      this._statementCount++;
      this._emittedStatementCount++;
    } catch (error) {
      console.error(`Session ${this.id}: Error writing to file:`, error);
      throw error;
    }
  }

  /** @deprecated Use {@link LogSqlStatement}. */
  public async logSqlStatement(query: string, parameters?: unknown, description?: string, isMutation: boolean = false, simpleSQLFallback?: string): Promise<void> {
    return this.LogSqlStatement(query, parameters, description, isMutation, simpleSQLFallback);
  }

  /**
   * Disposes of the logging session, writes the footer, closes the file, and optionally deletes empty files
   */
  public async dispose(): Promise<void> {
    if (this._disposed) {
      return;
    }

    this._disposed = true;

    if (this._fileHandle) {
      // Write footer comment
      const footer = this._generateFooter();
      await this._fileHandle.writeFile(footer);

      await this._fileHandle.close();
      this._fileHandle = null;

      // Check if we should delete empty log files. We delete silently — callers
      // inspect `statementCount` to decide what (if anything) to report to the user.
      // (Previously this emitted a raw console.log with an absolute path, bypassing
      // the caller's logging callbacks and contradicting any later "log saved" line.)
      if (this._emittedStatementCount === 0 && !this.options.retainEmptyLogFiles) {
        try {
          await fs.promises.unlink(this.filePath);
        } catch (error) {
          // Ignore errors during deletion (file might already be deleted, etc.)
          console.error(`Failed to delete empty SQL log file: ${this.filePath}`, error);
        }
      }
    }
  }

  private _generateHeader(): string {
    let header = `-- SQL Logging Session\n`;
    header += `-- Session ID: ${this.id}\n`;
    header += `-- Started: ${this.startTime.toISOString()}\n`;

    if (this.options.description) {
      header += `-- Description: ${this.options.description}\n`;
    }

    if (this.options.formatAsMigration) {
      header += `-- Format: Migration-ready with Flyway schema placeholders\n`;
    }

    header += `-- Generated by MemberJunction\n`;
    header += `\n`;

    return header;
  }

  private _generateFooter(): string {
    const endTime = new Date();
    const duration = endTime.getTime() - this.startTime.getTime();

    let footer = `\n-- End of SQL Logging Session\n`;
    footer += `-- Session ID: ${this.id}\n`;
    footer += `-- Completed: ${endTime.toISOString()}\n`;
    footer += `-- Duration: ${duration}ms\n`;
    footer += `-- Total Statements: ${this._emittedStatementCount}\n`;

    return footer;
  }

  /**
   * Format SQL using sql-formatter library with the session's active SQL dialect.
   * On PostgreSQL, merges newline-continued string literals into single equivalent literals
   * first so `sql-formatter` never strips required newlines into invalid `'a' 'b'` syntax.
   * Masks Flyway placeholders (e.g. `${flyway:defaultSchema}`) outside string literals
   * and comments so PostgreSQL unquoted placeholders like `${flyway:defaultSchema}."Entity"`
   * parse cleanly.
   */
  private _prettyPrintSql(sql: string): string {
    if (!sql) return sql;

    const isPostgres = this._dialect.PlatformKey === 'postgresql';
    const normalizedSql = isPostgres ? this._mergePgContinuedStringLiterals(sql) : sql;
    const { maskedSql, placeholders, maskPrefix } = this._maskFlywayPlaceholdersForFormatting(normalizedSql, isPostgres);

    try {
      let formatted = formatSql(maskedSql, {
        language: isPostgres ? 'postgresql' : 'tsql',
        tabWidth: 2,
        keywordCase: 'upper',
        functionCase: 'upper',
        dataTypeCase: 'upper',
        linesBetweenQueries: 1,
      });

      formatted = this._restoreFlywayPlaceholders(formatted, placeholders, maskPrefix, isPostgres);

      // Post-process to fix T-SQL BEGIN/END/EXEC formatting (not needed for PostgreSQL)
      if (!isPostgres) {
        formatted = this._postProcessBeginEnd(formatted);
      }

      return formatted;
    } catch (error) {
      // Fall back cleanly to original SQL; only log concisely in verbose mode to avoid log spam.
      if (this.options.verboseOutput === true) {
        const message = error instanceof Error ? error.message : String(error);
        console.warn(`SQL formatting failed (${isPostgres ? 'postgresql' : 'tsql'}), returning original: ${message}`);
      }
      return sql;
    }
  }

  /**
   * Replaces `${...}` Flyway placeholders in code and quoted-identifier segments (never in
   * string literals, dollar-quoted literals, or comments) with collision-free SQL identifier
   * tokens so `sql-formatter` can lex unquoted PostgreSQL schema prefixes cleanly.
   */
  private _maskFlywayPlaceholdersForFormatting(
    sql: string,
    isPostgres: boolean,
  ): { maskedSql: string; placeholders: string[]; maskPrefix: string } {
    let maskPrefix = '__mj_fmt_ph_';
    const lowerSql = sql.toLowerCase();
    while (lowerSql.includes(maskPrefix)) {
      maskPrefix += 'x_';
    }

    const placeholders: string[] = [];
    const segments = this._tokenizeSql(sql, isPostgres);
    for (const seg of segments) {
      if (seg.kind !== 'code' && seg.kind !== 'quoted_ident') continue;
      seg.text = seg.text.replace(/\$\{[A-Za-z0-9_.:-]+\}/g, (match) => {
        const index = placeholders.length;
        placeholders.push(match);
        return `${maskPrefix}${index}__`;
      });
    }
    return { maskedSql: segments.map((s) => s.text).join(''), placeholders, maskPrefix };
  }

  /**
   * Restores Flyway placeholder tokens previously masked by `_maskFlywayPlaceholdersForFormatting`,
   * operating only on code and quoted-identifier segments so literal data and comments are never altered.
   */
  private _restoreFlywayPlaceholders(
    sql: string,
    placeholders: string[],
    maskPrefix: string,
    isPostgres: boolean,
  ): string {
    if (placeholders.length === 0) return sql;
    const escapedPrefix = SqlLoggingSessionImpl._escapeRegex(maskPrefix);
    const tokenRegex = new RegExp(`${escapedPrefix}(\\d+)__`, 'gi');
    const segments = this._tokenizeSql(sql, isPostgres);
    for (const seg of segments) {
      if (seg.kind !== 'code' && seg.kind !== 'quoted_ident') continue;
      seg.text = seg.text.replace(tokenRegex, (match, indexStr: string) => {
        const idx = Number(indexStr);
        return idx >= 0 && idx < placeholders.length ? placeholders[idx] : match;
      });
    }
    return segments.map((s) => s.text).join('');
  }

  /**
   * Merges PostgreSQL newline-continued string literal fragments (`'a'\n'b'`, `E'a'\n'b'`,
   * `U&'a'\n'b' [UESCAPE 'c']`, `B'10'\n'01'`, `X'ab'\n'cd'`) into a single equivalent literal
   * before calling `sql-formatter`, which otherwise collapses the required newline into a space.
   */
  private _mergePgContinuedStringLiterals(sql: string): string {
    const segments = this._tokenizeSql(sql, true);
    let changed = false;
    for (const seg of segments) {
      if (seg.kind !== 'string') continue;
      const merged = this._mergeSinglePgContinuedString(seg.text);
      if (merged !== seg.text) {
        seg.text = merged;
        changed = true;
      }
    }
    return changed ? segments.map((s) => s.text).join('') : sql;
  }

  /** Merges one PostgreSQL string segment's newline-continued fragments, or returns it unchanged if single-fragment. */
  private _mergeSinglePgContinuedString(literalText: string): string {
    const parsed = this._parsePgStringPrefix(literalText);
    if (!parsed) return literalText;

    const isEscape = parsed.kind === 'escape';
    const firstEnd = this._scanQuotedStringEnd(literalText, parsed.prefixLen, isEscape);
    if (firstEnd <= parsed.prefixLen + 1 || literalText[firstEnd - 1] !== "'") return literalText;
    if (this._findPgContinuationQuote(literalText, firstEnd) === -1) return literalText;

    const collected = this._collectPgContinuedFragments(literalText, parsed.prefixLen, firstEnd, isEscape);
    if (!collected) return literalText;

    if (isEscape) {
      this._padPgEscapeFragmentBoundaries(collected.fragments);
    }

    const escapeFlyway = this.options.formatAsMigration === true || this.options.escapeFlywaySyntax === true;
    const { prefix, body } = escapeFlyway
      ? this._joinPgFragmentsGuardingFlywaySeam(parsed.prefix, parsed.kind, collected.fragments, literalText)
      : { prefix: parsed.prefix, body: collected.fragments.join('') };

    const mergedLiteral = `${prefix}'${body}'${collected.trailingSuffix}`;
    return collected.gapComments.length > 0 ? `${mergedLiteral} ${collected.gapComments.join('\n')}\n` : mergedLiteral;
  }

  /** Parses the opening prefix (`''`, `N`, `E`, `B`, `X`, `U&`) of a PostgreSQL string literal. */
  private _parsePgStringPrefix(
    literalText: string,
  ): { prefix: string; prefixLen: number; kind: DecodedPgLiteral['kind'] } | null {
    if (/^[Uu]&'/.test(literalText)) {
      return { prefix: literalText.slice(0, 2), prefixLen: 2, kind: 'unicode' };
    }
    if (/^[Ee]'/.test(literalText)) {
      return { prefix: literalText.slice(0, 1), prefixLen: 1, kind: 'escape' };
    }
    if (/^[NnBbXx]'/.test(literalText)) {
      return { prefix: literalText.slice(0, 1), prefixLen: 1, kind: 'plain' };
    }
    if (literalText.startsWith("'")) {
      return { prefix: '', prefixLen: 0, kind: 'plain' };
    }
    return null;
  }

  /** Extracts raw fragment interiors, interleaved `--` comments, and any trailing suffix (`UESCAPE 'c'`). */
  private _collectPgContinuedFragments(
    literalText: string,
    prefixLen: number,
    firstEnd: number,
    isEscape: boolean,
  ): { fragments: string[]; gapComments: string[]; trailingSuffix: string } | null {
    const fragments: string[] = [literalText.slice(prefixLen + 1, firstEnd - 1)];
    const gapComments: string[] = [];
    let cur = firstEnd;

    while (cur < literalText.length) {
      const nextQuote = this._findPgContinuationQuote(literalText, cur);
      if (nextQuote === -1) break;
      this._extractPgGapLineComments(literalText.slice(cur, nextQuote), gapComments);
      const end = this._scanQuotedStringEnd(literalText, nextQuote, isEscape);
      if (end <= nextQuote + 1 || literalText[end - 1] !== "'") return null;
      fragments.push(literalText.slice(nextQuote + 1, end - 1));
      cur = end;
    }

    return { fragments, gapComments, trailingSuffix: literalText.slice(cur) };
  }

  /** Collects any `-- ...` comments appearing in the whitespace gap between continued fragments. */
  private _extractPgGapLineComments(gap: string, out: string[]): void {
    let k = 0;
    while (k < gap.length) {
      if (gap[k] === '-' && k + 1 < gap.length && gap[k + 1] === '-') {
        const start = k;
        k += 2;
        while (k < gap.length && gap[k] !== '\n' && gap[k] !== '\r') k++;
        out.push(gap.slice(start, k));
      } else {
        k++;
      }
    }
  }

  /**
   * Zero-pads trailing 1-hex (`\xH`) or 1–2 octal (`\O`/`\OO`) escapes in `E'...'` fragments
   * when the next non-empty fragment begins with a character that would extend the escape.
   */
  private _padPgEscapeFragmentBoundaries(fragments: string[]): void {
    for (let k = 0; k < fragments.length - 1; k++) {
      let nextFirstChar = '';
      for (let m = k + 1; m < fragments.length; m++) {
        if (fragments[m].length > 0) {
          nextFirstChar = fragments[m][0];
          break;
        }
      }
      if (nextFirstChar !== '') {
        fragments[k] = this._padTrailingPgEscape(fragments[k], nextFirstChar);
      }
    }
  }

  /** Pads a fragment's final variable-width `\x` or octal escape if `nextFirstChar` would be absorbed. */
  private _padTrailingPgEscape(frag: string, nextFirstChar: string): string {
    let p = 0;
    let lastKind: 'none' | 'hex1' | 'oct1' | 'oct2' = 'none';
    let lastStart = -1;
    while (p < frag.length) {
      if (frag[p] === '\\' && p + 1 < frag.length) {
        const start = p;
        const next = frag[p + 1];
        if (next === 'x') {
          const hex = /^[0-9a-fA-F]{1,2}/.exec(frag.slice(p + 2))?.[0] ?? '';
          p += 2 + hex.length;
          lastKind = hex.length === 1 ? 'hex1' : 'none';
          lastStart = start;
        } else if (next === 'u') {
          p += /^[0-9a-fA-F]{4}/.test(frag.slice(p + 2)) ? 6 : 2;
          lastKind = 'none';
        } else if (next === 'U') {
          p += /^[0-9a-fA-F]{8}/.test(frag.slice(p + 2)) ? 10 : 2;
          lastKind = 'none';
        } else if (/[0-7]/.test(next)) {
          const oct = /^[0-7]{1,3}/.exec(frag.slice(p + 1))?.[0] ?? '';
          p += 1 + oct.length;
          lastKind = oct.length === 1 ? 'oct1' : oct.length === 2 ? 'oct2' : 'none';
          lastStart = start;
        } else {
          p += 2;
          lastKind = 'none';
        }
      } else if (frag[p] === "'" && p + 1 < frag.length && frag[p + 1] === "'") {
        p += 2;
        lastKind = 'none';
      } else {
        p++;
        lastKind = 'none';
      }
    }

    if (lastKind === 'hex1' && /[0-9a-fA-F]/.test(nextFirstChar)) {
      return `${frag.slice(0, lastStart + 2)}0${frag.slice(lastStart + 2)}`;
    }
    if (lastKind === 'oct1' && /[0-7]/.test(nextFirstChar)) {
      return `${frag.slice(0, lastStart + 1)}00${frag.slice(lastStart + 1)}`;
    }
    if (lastKind === 'oct2' && /[0-7]/.test(nextFirstChar)) {
      return `${frag.slice(0, lastStart + 1)}0${frag.slice(lastStart + 1)}`;
    }
    return frag;
  }

  /**
   * Joins continued fragments while ensuring a `$` at the end of one fragment and `{` at the start
   * of the next never fuse into a new unescaped Flyway `${` placeholder.
   */
  private _joinPgFragmentsGuardingFlywaySeam(
    prefix: string,
    kind: DecodedPgLiteral['kind'],
    fragments: string[],
    literalText: string,
  ): { prefix: string; body: string } {
    const seamIndices: number[] = [];
    for (let k = 0; k < fragments.length - 1; k++) {
      if (!fragments[k].endsWith('$')) continue;
      for (let m = k + 1; m < fragments.length; m++) {
        if (fragments[m].length === 0) continue;
        if (fragments[m][0] === '{') seamIndices.push(k);
        break;
      }
    }
    if (seamIndices.length === 0) {
      return { prefix, body: fragments.join('') };
    }

    if (kind === 'escape') {
      const updated = [...fragments];
      for (const idx of seamIndices) {
        const beforeDollar = updated[idx].slice(0, -1);
        let trailingBackslashes = 0;
        for (let b = beforeDollar.length - 1; b >= 0 && beforeDollar[b] === '\\'; b--) {
          trailingBackslashes++;
        }
        // Odd backslashes mean `\$` escaped the `$`; replace the whole `\$` pair so we don't emit `\\x24`.
        const trimLen = trailingBackslashes % 2 === 1 ? 2 : 1;
        updated[idx] = `${updated[idx].slice(0, -trimLen)}\\x24`;
      }
      return { prefix, body: updated.join('') };
    }
    if (kind === 'unicode') {
      const esc = this._extractUescapeChar(literalText);
      const updated = [...fragments];
      for (const idx of seamIndices) {
        if (esc === '$' && updated[idx].endsWith('$$')) {
          updated[idx] = `${updated[idx].slice(0, -2)}$0024`;
        } else if (esc !== '$') {
          updated[idx] = `${updated[idx].slice(0, -1)}${esc}0024`;
        }
      }
      return { prefix, body: updated.join('') };
    }

    // Plain `'...'` / `N'...'`: upgrade to `E'...'` so `\x24` works in every SQL context (including DO/EXECUTE).
    const updated = fragments.map((f) => f.replace(/\\/g, '\\\\'));
    for (const idx of seamIndices) updated[idx] = `${updated[idx].slice(0, -1)}\\x24`;
    return { prefix: 'E', body: updated.join('') };
  }

  /**
   * Post-process SQL to ensure BEGIN, END, and EXEC keywords are on their own lines.
   * Only applies transformations inside `code` segments — never inside string literals,
   * quoted identifiers, or line/block comments — so embedded SQL values and commented-out
   * commands (e.g. `-- EXEC dbo.p`) are never altered into executable SQL.
   */
  private _postProcessBeginEnd(sql: string): string {
    if (!sql) return sql;

    const segments = this._tokenizeSql(sql, false);

    for (let i = 0; i < segments.length; i++) {
      if (segments[i].kind !== 'code') continue;

      let text = segments[i].text;

      // Fix BEGIN keyword - ensure it's on its own line
      text = text.replace(/(\S)\s+(BEGIN\b)/g, '$1\n$2');

      // Fix BEGIN followed by other keywords - ensure what follows BEGIN is on a new line
      text = text.replace(/(BEGIN\b)\s+(\S)/g, '$1\n$2');

      // Fix END keyword - ensure it's on its own line
      text = text.replace(/(\S)\s+(END\b)/g, '$1\n$2');

      // Fix EXEC keyword - ensure it's on its own line
      text = text.replace(/(\S)\s+(EXEC\b)/g, '$1\n$2');

      segments[i].text = text;
    }

    return segments.map(s => s.text).join('');
  }

  /**
   * Lexically partitions SQL into code, single-quoted strings (`'...'`, `N'...'`, `E'...'`),
   * PostgreSQL dollar-quoted literals (`$tag$...$tag$`), quoted identifiers (`"..."`, `[...]`),
   * line comments (`-- ...`), and nested block comments (`/* ... *\/`).
   */
  private _tokenizeSql(sql: string, isPostgres: boolean): SqlSegment[] {
    const segments: SqlSegment[] = [];
    let codeStart = 0;
    let i = 0;

    const flushCode = (endPos: number): void => {
      if (endPos > codeStart) {
        segments.push({ kind: 'code', text: sql.slice(codeStart, endPos) });
      }
    };

    while (i < sql.length) {
      const ch = sql[i];
      const next = i + 1 < sql.length ? sql[i + 1] : '';

      // Line comment: `-- ...` up to (not including) newline
      if (ch === '-' && next === '-') {
        flushCode(i);
        const start = i;
        i += 2;
        while (i < sql.length && sql[i] !== '\n') i++;
        segments.push({ kind: 'line_comment', text: sql.slice(start, i) });
        codeStart = i;
        continue;
      }

      // Block comment: `/* ... */` (supports nesting in both SQL Server and PostgreSQL)
      if (ch === '/' && next === '*') {
        flushCode(i);
        const start = i;
        i += 2;
        let depth = 1;
        while (i < sql.length && depth > 0) {
          if (sql[i] === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
            depth++;
            i += 2;
          } else if (sql[i] === '*' && i + 1 < sql.length && sql[i + 1] === '/') {
            depth--;
            i += 2;
          } else {
            i++;
          }
        }
        segments.push({ kind: 'block_comment', text: sql.slice(start, i) });
        codeStart = i;
        continue;
      }

      // Single-quoted string literal (`'...'`, `N'...'`, PostgreSQL `E'...'`, `B'...'`, `X'...'`, `U&'...'`),
      // including PostgreSQL newline-continued fragments (`'a'\n'b'`) and trailing `UESCAPE 'c'`.
      const prevChar = i > 0 ? sql[i - 1] : '';
      const prevIsIdentChar = /[A-Za-z0-9_$\x80-\uFFFF]/.test(prevChar);
      const isPgUnicodeString =
        isPostgres &&
        (ch === 'U' || ch === 'u') &&
        next === '&' &&
        i + 2 < sql.length &&
        sql[i + 2] === "'" &&
        !prevIsIdentChar;
      const isPrefixedQuote =
        (ch === 'N' || ch === 'n' || (isPostgres && (ch === 'E' || ch === 'e' || ch === 'B' || ch === 'b' || ch === 'X' || ch === 'x'))) &&
        next === "'" &&
        !prevIsIdentChar;

      if (ch === "'" || isPrefixedQuote || isPgUnicodeString) {
        flushCode(i);
        const start = i;
        const isEscapeString = isPostgres && isPrefixedQuote && (ch === 'E' || ch === 'e');
        if (isPgUnicodeString) {
          i += 2;
        } else if (isPrefixedQuote) {
          i++;
        }
        i = this._scanQuotedStringEnd(sql, i, isEscapeString);
        if (isPostgres) {
          i = this._scanPgStringContinuations(sql, i, isEscapeString);
          if (isPgUnicodeString) {
            i = this._scanPgOptionalUescapeEnd(sql, i);
          }
        }
        segments.push({ kind: 'string', text: sql.slice(start, i) });
        codeStart = i;
        continue;
      }

      // PostgreSQL dollar-quoted literal: `$tag$...$tag$`
      if (isPostgres && ch === '$') {
        const tagMatch = /^\$(?:[A-Za-z_\x80-\uFFFF][A-Za-z0-9_\x80-\uFFFF]*)?\$/.exec(sql.slice(i));
        if (tagMatch) {
          const tag = tagMatch[0];
          const closeIdx = sql.indexOf(tag, i + tag.length);
          if (closeIdx !== -1) {
            flushCode(i);
            const end = closeIdx + tag.length;
            segments.push({ kind: 'dollar_string', text: sql.slice(i, end) });
            i = end;
            codeStart = i;
            continue;
          }
        }
      }

      // Double-quoted identifier: `"..."` (with `""` escape)
      if (ch === '"') {
        flushCode(i);
        const start = i;
        i++;
        while (i < sql.length) {
          if (sql[i] === '"') {
            if (i + 1 < sql.length && sql[i + 1] === '"') {
              i += 2;
            } else {
              i++;
              break;
            }
          } else {
            i++;
          }
        }
        segments.push({ kind: 'quoted_ident', text: sql.slice(start, i) });
        codeStart = i;
        continue;
      }

      // SQL Server bracket-quoted identifier: `[...]` (with `]]` escape)
      if (!isPostgres && ch === '[') {
        flushCode(i);
        const start = i;
        i++;
        while (i < sql.length) {
          if (sql[i] === ']') {
            if (i + 1 < sql.length && sql[i + 1] === ']') {
              i += 2;
            } else {
              i++;
              break;
            }
          } else {
            i++;
          }
        }
        segments.push({ kind: 'quoted_ident', text: sql.slice(start, i) });
        codeStart = i;
        continue;
      }

      i++;
    }

    flushCode(sql.length);
    return segments;
  }

  /** Returns true when `sql` ends in an unterminated `-- ...` line comment (no following newline). */
  private _endsWithUnterminatedLineComment(sql: string, isPostgres: boolean): boolean {
    if (!sql) return false;
    const segments = this._tokenizeSql(sql, isPostgres);
    return segments.length > 0 && segments[segments.length - 1].kind === 'line_comment';
  }

  /** Scans from an opening `'` to the index immediately after its matching closing `'`. */
  private _scanQuotedStringEnd(sql: string, openQuoteIdx: number, isEscapeString: boolean): number {
    let i = openQuoteIdx + 1;
    while (i < sql.length) {
      if (isEscapeString && sql[i] === '\\' && i + 1 < sql.length) {
        i += 2;
      } else if (sql[i] === "'") {
        if (i + 1 < sql.length && sql[i + 1] === "'") {
          i += 2;
        } else {
          return i + 1;
        }
      } else {
        i++;
      }
    }
    return i;
  }

  /** Advances past PostgreSQL newline-continued string fragments (`'a'\n'b'`). */
  private _scanPgStringContinuations(sql: string, endIdx: number, isEscapeString: boolean): number {
    let cur = endIdx;
    while (cur < sql.length) {
      const nextQuote = this._findPgContinuationQuote(sql, cur);
      if (nextQuote === -1) break;
      cur = this._scanQuotedStringEnd(sql, nextQuote, isEscapeString);
    }
    return cur;
  }

  /** Returns the index of a PostgreSQL continuation `'` after a newline-containing gap, or `-1`. */
  private _findPgContinuationQuote(sql: string, pos: number): number {
    let k = pos;
    let sawNewline = false;
    while (k < sql.length) {
      const c = sql[k];
      if (c === ' ' || c === '\t' || c === '\f') {
        k++;
      } else if (c === '\n' || c === '\r') {
        sawNewline = true;
        k++;
      } else if (c === '-' && k + 1 < sql.length && sql[k + 1] === '-') {
        k += 2;
        while (k < sql.length && sql[k] !== '\n' && sql[k] !== '\r') k++;
      } else {
        break;
      }
    }
    return sawNewline && k < sql.length && sql[k] === "'" ? k : -1;
  }

  /** Advances past an optional `UESCAPE '<char>'` suffix on a `U&'...'` literal. */
  private _scanPgOptionalUescapeEnd(sql: string, pos: number): number {
    let k = this._skipPgWsAndComments(sql, pos);
    if (sql.slice(k, k + 7).toUpperCase() !== 'UESCAPE') return pos;
    if (k + 7 < sql.length && /[A-Za-z0-9_$\x80-\uFFFF]/.test(sql[k + 7])) return pos;
    k = this._skipPgWsAndComments(sql, k + 7);
    if (k + 2 < sql.length && sql[k] === "'" && sql[k + 1] !== "'" && sql[k + 2] === "'") {
      return k + 3;
    }
    return pos;
  }

  /** Skips whitespace, `--` line comments, and nested `/* ... *\/` block comments. */
  private _skipPgWsAndComments(sql: string, pos: number): number {
    let k = pos;
    while (k < sql.length) {
      if (/\s/.test(sql[k])) {
        k++;
      } else if (sql[k] === '-' && k + 1 < sql.length && sql[k + 1] === '-') {
        k += 2;
        while (k < sql.length && sql[k] !== '\n') k++;
      } else if (sql[k] === '/' && k + 1 < sql.length && sql[k + 1] === '*') {
        k += 2;
        let depth = 1;
        while (k < sql.length && depth > 0) {
          if (sql[k] === '/' && k + 1 < sql.length && sql[k + 1] === '*') {
            depth++;
            k += 2;
          } else if (sql[k] === '*' && k + 1 < sql.length && sql[k + 1] === '/') {
            depth--;
            k += 2;
          } else {
            k++;
          }
        }
      } else {
        break;
      }
    }
    return k;
  }

  /**
   * Counts the number of SQL variable declarations in a statement.
   * Matches `@varName SQLTYPE` patterns that appear in DECLARE blocks (both the leading
   * `DECLARE @var TYPE` and continuation `@var TYPE` lines in multi-variable DECLAREs).
   * SET/EXEC parameter references are excluded because they have `=` or `,` after the var name,
   * not a type keyword.
   *
   * Used by the `variableBatchThreshold` logic to decide when to emit a batch separator.
   */
  private _countVariableDeclarations(sql: string): number {
    return this._collectVariableDeclarations(sql).length;
  }

  /**
   * Returns every variable name declared in `sql`, lower-cased (T-SQL variable names are
   * case-insensitive), one entry per declaration so the length is the declaration count.
   * Used by the threshold-mode separator logic both to count declarations and to detect a
   * statement that would redeclare a name already declared in the current batch.
   */
  private _collectVariableDeclarations(sql: string): string[] {
    // Matches @varName followed by a SQL Server type keyword.
    // This covers both DECLARE @v TYPE and continuation @v TYPE (comma-separated multi-var DECLAREs).
    // It does NOT match SET @v = ... or EXEC sp @p = @v because those don't have a type keyword.
    const varDeclRegex =
      /(@\w+)\s+(?:UNIQUEIDENTIFIER|N?VARCHAR|N?CHAR|INT|BIGINT|SMALLINT|TINYINT|BIT|FLOAT|REAL|DECIMAL|NUMERIC|DATETIME(?:2|OFFSET)?|DATE(?!TIME)\b|TIME\b|MONEY|SMALLMONEY|VARBINARY|XML|TABLE|N?TEXT|IMAGE|ROWVERSION|TIMESTAMP|GEOGRAPHY|GEOMETRY)\b/gi;
    const names: string[] = [];
    for (const match of sql.matchAll(varDeclRegex)) {
      names.push(match[1].toLowerCase());
    }
    return names;
  }

  /**
   * Rewrites schema names to Flyway placeholders.
   *
   * On PostgreSQL, runs strictly over lexical SQL code and double-quoted schema identifiers
   * (`"__mj"."T"` → `${flyway:defaultSchema}."T"` and `__mj."T"` → `${flyway:defaultSchema}."T"`),
   * never touching string literals, dollar-quoted strings, comments, or partial identifier
   * suffixes (`other__mj."X"`). On SQL Server, uses `schemaPlaceholders` when configured or
   * preserves the legacy `defaultSchemaName` bracket-preserving rewrite.
   */
  private _applySchemaPlaceholders(sql: string, verbose: boolean): string {
    const matcher = this._schemaPlaceholderMatcher;
    if (this._dialect.PlatformKey === 'postgresql') {
      const placeholderBySchema = new Map<string, string>();
      if (matcher) {
        for (const [k, v] of matcher.placeholderBySchema) {
          placeholderBySchema.set(k, v);
        }
      } else if (this.options.defaultSchemaName && this.options.defaultSchemaName.length > 0) {
        placeholderBySchema.set(this.options.defaultSchemaName, '${flyway:defaultSchema}');
      } else {
        if (verbose) {
          console.warn(`Session ${this.id}: No default schema name provided for Flyway migration format, using [\${flyway:defaultSchema}] placeholder`);
        }
        return sql;
      }

      return this._applyPgSchemaPlaceholders(sql, placeholderBySchema);
    }

    if (matcher) {
      matcher.regex.lastIndex = 0;
      // The brackets are captured so `schema.` stays bare and `[schema].` keeps its brackets.
      return sql.replace(matcher.regex, (_match, openBracket: string, schema: string, closeBracket: string) => {
        return `${openBracket}${matcher.placeholderBySchema.get(schema)}${closeBracket}.`;
      });
    }

    const schemaName = this.options.defaultSchemaName;
    if (schemaName && schemaName.length > 0) {
      // Create a regex that matches the schema name with optional brackets.
      // Capture groups preserve whether the original used brackets or not,
      // so bare `schema.` stays bare and `[schema].` keeps brackets.
      const escapedSchema = SqlLoggingSessionImpl._escapeRegex(schemaName);
      const schemaRegex = new RegExp(`(\\[?)${escapedSchema}(\\]?)\\.`, 'g');
      return sql.replace(schemaRegex, (_match, openBracket: string, closeBracket: string) => {
        return `${openBracket}\${flyway:defaultSchema}${closeBracket}.`;
      });
    }

    if (verbose) {
      console.warn(`Session ${this.id}: No default schema name provided for Flyway migration format, using [\${flyway:defaultSchema}] placeholder`);
    }
    return sql;
  }

  /** Applies PostgreSQL schema placeholder rewrites using lexical scope tracking and executable-body recursion. */
  private _applyPgSchemaPlaceholders(sql: string, placeholderBySchema: Map<string, string>): string {
    const edits = this._collectPgSchemaPlaceholderEdits(sql, placeholderBySchema);
    return this._applyTextEdits(sql, edits);
  }

  /** Applies non-overlapping offset edits to `source`. */
  private _applyTextEdits(source: string, edits: TextEdit[]): string {
    if (edits.length === 0) return source;
    let out = '';
    let cursor = 0;
    for (const edit of edits) {
      out += source.slice(cursor, edit.start) + edit.replacement;
      cursor = edit.end;
    }
    return out + source.slice(cursor);
  }

  /**
   * Collects non-overlapping PostgreSQL schema placeholder edits across SQL code, quoted identifiers,
   * and executable `DO` / routine `AS` / dynamic `EXECUTE` bodies (dollar-quoted, single-quoted,
   * `E'...'`, and `U&'...'`). Emits granular edits inside nested bodies so outer escapes stay intact.
   */
  private _collectPgSchemaPlaceholderEdits(
    sql: string,
    placeholderBySchema: Map<string, string>,
    inRoutineBody: boolean = false,
  ): TextEdit[] {
    const tokens = this._lexPgNonTriviaTokens(sql);
    const { tokenScopes, objectPositionIndices } = this._analyzePgScopesAndObjectPositions(tokens);
    const edits: TextEdit[] = [];

    for (let idx = 0; idx < tokens.length; idx++) {
      const tok = tokens[idx];
      if (tok.kind === 'dollar_string' && this._isExecutableBodyContext(tokens, idx, inRoutineBody)) {
        edits.push(...this._collectPgDollarBodyEdits(tok.text, tok.start, placeholderBySchema));
        continue;
      }
      if (tok.kind === 'string' && this._isExecutableBodyContext(tokens, idx, inRoutineBody)) {
        edits.push(...this._collectPgQuotedExecutableBodyEdits(tok.text, tok.start, placeholderBySchema));
        continue;
      }
      if (tok.kind !== 'word' && tok.kind !== 'quoted_ident') continue;

      const replacement = this._resolvePgSchemaTokenReplacement(
        sql,
        tokens,
        idx,
        tokenScopes[idx],
        objectPositionIndices,
        placeholderBySchema,
      );
      if (replacement !== null) {
        edits.push({ start: tok.start, end: tok.end, replacement });
      }
    }
    return edits;
  }

  /** Decides whether a PostgreSQL identifier token at `idx` is a rewritable schema qualifier. */
  private _resolvePgSchemaTokenReplacement(
    sql: string,
    tokens: PgToken[],
    idx: number,
    scope: PgScope,
    objectPositionIndices: Set<number>,
    placeholderBySchema: Map<string, string>,
  ): string | null {
    const tok = tokens[idx];
    // Must be followed by `.` and NOT preceded by `.` (table.col or schema.table.col middle part)
    if (tokens[idx + 1]?.kind !== 'dot') return null;
    if (idx > 0 && tokens[idx - 1].kind === 'dot') return null;
    if (tok.kind === 'word' && tok.start > 0 && /[\w$@#]/.test(sql[tok.start - 1])) return null;

    // PostgreSQL folds unquoted identifiers to lowercase; double-quoted identifiers keep exact case.
    const canonicalName = this._pgCanonicalIdent(tok);
    const placeholder = placeholderBySchema.get(canonicalName);
    if (placeholder === undefined) return null;

    const isObjectPos =
      objectPositionIndices.has(idx) ||
      this._isPgSchemaCallOrThreePartRef(tokens, idx);
    if (!isObjectPos && this._hasPgAliasInScope(scope, canonicalName)) {
      return null;
    }

    // Preserve double-quoting around the placeholder whenever the source schema identifier was quoted.
    return tok.kind === 'quoted_ident' ? `"${placeholder}"` : placeholder;
  }

  /** True for `schema.func(...)` / `schema.type(...)` calls and 3-part `schema.table.col` references. */
  private _isPgSchemaCallOrThreePartRef(tokens: PgToken[], idx: number): boolean {
    const member = tokens[idx + 2];
    if (!member || (member.kind !== 'word' && member.kind !== 'quoted_ident')) return false;
    const afterMember = tokens[idx + 3];
    return afterMember?.kind === 'lparen' || afterMember?.kind === 'dot';
  }

  /** Returns the canonical PostgreSQL identifier name (folded for unquoted, exact for double-quoted). */
  private _pgCanonicalIdent(tok: PgToken): string {
    return tok.kind === 'word' ? tok.text.toLowerCase() : tok.text.slice(1, -1).replace(/""/g, '"');
  }

  /** Walks the lexical scope chain to check whether `canonicalName` is a declared alias/table ref in scope. */
  private _hasPgAliasInScope(scope: PgScope, canonicalName: string): boolean {
    let cur: PgScope | null = scope;
    while (cur !== null) {
      if (cur.aliases.has(canonicalName)) return true;
      cur = cur.parent;
    }
    return false;
  }

  /** Lexes PostgreSQL SQL into non-trivia tokens with exact character offsets in `sql`. */
  private _lexPgNonTriviaTokens(sql: string): PgToken[] {
    const segments = this._tokenizeSql(sql, true);
    const tokens: PgToken[] = [];
    let offset = 0;

    for (const seg of segments) {
      const segStart = offset;
      offset += seg.text.length;
      if (seg.kind === 'line_comment' || seg.kind === 'block_comment') continue;
      if (seg.kind === 'string' || seg.kind === 'dollar_string' || seg.kind === 'quoted_ident') {
        tokens.push({ kind: seg.kind, text: seg.text, start: segStart, end: offset, upper: '' });
        continue;
      }
      this._lexPgCodeSegment(seg.text, segStart, tokens);
    }
    return tokens;
  }

  /** Splits one PostgreSQL `code` segment into fine-grained tokens with original offsets. */
  private _lexPgCodeSegment(code: string, baseOffset: number, out: PgToken[]): void {
    let i = 0;
    while (i < code.length) {
      const ch = code[i];
      if (/\s/.test(ch)) {
        i++;
        continue;
      }
      if (/[A-Za-z_\x80-\uFFFF]/.test(ch)) {
        const start = i;
        i++;
        while (i < code.length && /[A-Za-z0-9_$\x80-\uFFFF]/.test(code[i])) i++;
        const text = code.slice(start, i);
        out.push({ kind: 'word', text, start: baseOffset + start, end: baseOffset + i, upper: text.toUpperCase() });
        continue;
      }
      if (ch === ':' && i + 1 < code.length && code[i + 1] === ':') {
        out.push({ kind: 'typecast', text: '::', start: baseOffset + i, end: baseOffset + i + 2, upper: '' });
        i += 2;
        continue;
      }
      const kind: PgTokenKind =
        ch === '.' ? 'dot'
        : ch === '(' ? 'lparen'
        : ch === ')' ? 'rparen'
        : ch === ',' ? 'comma'
        : ch === ';' ? 'semicolon'
        : 'other';
      out.push({ kind, text: ch, start: baseOffset + i, end: baseOffset + i + 1, upper: '' });
      i++;
    }
  }

  /**
   * Builds per-token lexical scopes, records table aliases per query/subquery/CTE/statement scope,
   * and marks unambiguous schema-object token positions (distinguishing `FROM`/`JOIN`/DDL targets
   * from `JOIN ... ON` column predicates and `EXTRACT(... FROM ...)` function arguments).
   */
  private _analyzePgScopesAndObjectPositions(
    tokens: PgToken[],
  ): { tokenScopes: PgScope[]; objectPositionIndices: Set<number> } {
    const matchingRparen = this._buildMatchingParenMap(tokens);
    const { tokenScopes, fnCallDepthByToken, castDepthByToken } = this._assignPgTokenScopes(tokens);
    const objectPositionIndices = new Set<number>();

    const fromActiveAtDepth = new Set<number>();
    const stmtHeadAtDepth = new Map<number, string>();
    let parenDepth = 0;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.kind === 'semicolon') {
        fromActiveAtDepth.clear();
        stmtHeadAtDepth.clear();
        continue;
      }
      if (tok.kind === 'lparen') {
        parenDepth++;
        continue;
      }
      if (tok.kind === 'rparen') {
        fromActiveAtDepth.delete(parenDepth);
        stmtHeadAtDepth.delete(parenDepth);
        parenDepth = Math.max(0, parenDepth - 1);
        continue;
      }

      const inFunctionCall = fnCallDepthByToken[i] > 0;
      if (tok.kind === 'word') {
        const currentHead = stmtHeadAtDepth.get(parenDepth);
        if (currentHead === undefined) {
          stmtHeadAtDepth.set(parenDepth, tok.upper);
        } else if (
          currentHead === 'WITH' &&
          (tok.upper === 'SELECT' || tok.upper === 'INSERT' || tok.upper === 'UPDATE' || tok.upper === 'DELETE' || tok.upper === 'MERGE')
        ) {
          stmtHeadAtDepth.set(parenDepth, tok.upper);
        }
      }

      if (tok.kind === 'comma' && fromActiveAtDepth.has(parenDepth) && !inFunctionCall) {
        this._parsePgRelationTarget(tokens, i + 1, tokenScopes[i], matchingRparen, objectPositionIndices);
        continue;
      }
      if (tok.kind === 'typecast') {
        if (this._isIdentToken(tokens[i + 1]) && tokens[i + 2]?.kind === 'dot') {
          objectPositionIndices.add(i + 1);
        }
        continue;
      }
      if (tok.kind !== 'word') continue;

      if (PG_FROM_TERMINATORS.has(tok.upper)) {
        fromActiveAtDepth.delete(parenDepth);
      }

      const head = stmtHeadAtDepth.get(parenDepth) ?? '';
      if (tok.upper === 'FROM' && !inFunctionCall && head !== 'REVOKE' && head !== 'COPY' && head !== 'FETCH') {
        fromActiveAtDepth.add(parenDepth);
        this._parsePgRelationTarget(tokens, i + 1, tokenScopes[i], matchingRparen, objectPositionIndices);
        continue;
      }
      if (tok.upper === 'JOIN' && !inFunctionCall) {
        this._parsePgRelationTarget(tokens, i + 1, tokenScopes[i], matchingRparen, objectPositionIndices);
        continue;
      }
      if (tok.upper === 'USING' && !inFunctionCall && (head === 'DELETE' || head === 'MERGE') && tokens[i + 1]?.kind !== 'lparen') {
        fromActiveAtDepth.add(parenDepth);
        this._parsePgRelationTarget(tokens, i + 1, tokenScopes[i], matchingRparen, objectPositionIndices);
        continue;
      }
      if (tok.upper === 'UPDATE' && !inFunctionCall && !PG_NON_DML_UPDATE_PREDECESSORS.has(tokens[i - 1]?.upper ?? '')) {
        this._parsePgRelationTarget(tokens, i + 1, tokenScopes[i], matchingRparen, objectPositionIndices);
        continue;
      }
      if (tok.upper === 'INTO' && !inFunctionCall && (tokens[i - 1]?.upper === 'INSERT' || tokens[i - 1]?.upper === 'MERGE')) {
        this._parsePgRelationTarget(tokens, i + 1, tokenScopes[i], matchingRparen, objectPositionIndices);
        continue;
      }
      if (tok.upper === 'AS' && castDepthByToken[i] > 0) {
        if (this._isIdentToken(tokens[i + 1]) && tokens[i + 2]?.kind === 'dot') {
          objectPositionIndices.add(i + 1);
        }
        continue;
      }
      if (PG_OBJECT_INTRO_KEYWORDS.has(tok.upper)) {
        const targetIdx = this._skipIfExistsClause(tokens, i + 1);
        if (this._isIdentToken(tokens[targetIdx]) && tokens[targetIdx + 1]?.kind === 'dot') {
          objectPositionIndices.add(targetIdx);
        }
      }
    }

    return { tokenScopes, objectPositionIndices };
  }

  /** Maps each `(` token index to its matching `)` token index. */
  private _buildMatchingParenMap(tokens: PgToken[]): Map<number, number> {
    const map = new Map<number, number>();
    const stack: number[] = [];
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].kind === 'lparen') {
        stack.push(i);
      } else if (tokens[i].kind === 'rparen' && stack.length > 0) {
        map.set(stack.pop()!, i);
      }
    }
    return map;
  }

  /** Assigns a lexical `PgScope` and function-call / `CAST` paren depth to every token. */
  private _assignPgTokenScopes(tokens: PgToken[]): {
    tokenScopes: PgScope[];
    fnCallDepthByToken: number[];
    castDepthByToken: number[];
  } {
    const tokenScopes: PgScope[] = new Array(tokens.length);
    const fnCallDepthByToken: number[] = new Array(tokens.length);
    const castDepthByToken: number[] = new Array(tokens.length);
    let currentScope: PgScope = { parent: null, aliases: new Set<string>() };
    const stack: Array<{ prevScope: PgScope; isSubquery: boolean; isFunctionCall: boolean; isCast: boolean }> = [];
    let fnCallDepth = 0;
    let castDepth = 0;

    for (let i = 0; i < tokens.length; i++) {
      const tok = tokens[i];
      if (tok.kind === 'semicolon') {
        currentScope = { parent: null, aliases: new Set<string>() };
      } else if (tok.kind === 'word' && (tok.upper === 'UNION' || tok.upper === 'INTERSECT' || tok.upper === 'EXCEPT')) {
        currentScope = { parent: currentScope.parent, aliases: new Set<string>() };
      } else if (tok.kind === 'lparen') {
        const isSubquery = this._parenOpensSubquery(tokens, i);
        const prev = i > 0 ? tokens[i - 1] : undefined;
        const isCast = !isSubquery && prev?.kind === 'word' && prev.upper === 'CAST';
        const isFunctionCall =
          !isSubquery &&
          !isCast &&
          prev !== undefined &&
          (prev.kind === 'quoted_ident' || (prev.kind === 'word' && !PG_NON_CALL_PAREN_PREDECESSORS.has(prev.upper)));
        stack.push({ prevScope: currentScope, isSubquery, isFunctionCall, isCast });
        if (isSubquery) {
          currentScope = { parent: currentScope, aliases: new Set<string>() };
        }
        if (isFunctionCall) fnCallDepth++;
        if (isCast) castDepth++;
      }

      tokenScopes[i] = currentScope;
      fnCallDepthByToken[i] = fnCallDepth;
      castDepthByToken[i] = castDepth;

      if (tok.kind === 'rparen' && stack.length > 0) {
        const frame = stack.pop()!;
        if (frame.isSubquery) currentScope = frame.prevScope;
        if (frame.isFunctionCall) fnCallDepth = Math.max(0, fnCallDepth - 1);
        if (frame.isCast) castDepth = Math.max(0, castDepth - 1);
      }
    }

    return { tokenScopes, fnCallDepthByToken, castDepthByToken };
  }

  /** Returns true when the `(` at `lparenIdx` opens a subquery or CTE command body. */
  private _parenOpensSubquery(tokens: PgToken[], lparenIdx: number): boolean {
    let j = lparenIdx + 1;
    while (j < tokens.length && tokens[j].kind === 'lparen') j++;
    return j < tokens.length && tokens[j].kind === 'word' && PG_SUBQUERY_STARTERS.has(tokens[j].upper);
  }

  /**
   * Parses one relation target (after `FROM`, `JOIN`, comma in `FROM`, `UPDATE`, `INSERT INTO`,
   * `MERGE INTO`, or `DELETE/MERGE USING`), marking any schema qualifier in `objectPositionIndices`
   * and recording its explicit alias, implicit alias, or exposed table name in `scope.aliases`.
   */
  private _parsePgRelationTarget(
    tokens: PgToken[],
    startIdx: number,
    scope: PgScope,
    matchingRparen: Map<number, number>,
    objectPositionIndices: Set<number>,
  ): void {
    let cur = startIdx;
    while (cur < tokens.length && tokens[cur].kind === 'word' && (tokens[cur].upper === 'ONLY' || tokens[cur].upper === 'LATERAL')) {
      cur++;
    }
    if (cur >= tokens.length) return;

    let exposedTableName: string | null = null;
    if (tokens[cur].kind === 'lparen') {
      const rparen = matchingRparen.get(cur);
      if (!this._parenOpensSubquery(tokens, cur)) {
        // Parenthesized join expression like `FROM (other."A" "__mj" JOIN ...)` shares this scope.
        this._parsePgRelationTarget(tokens, cur + 1, scope, matchingRparen, objectPositionIndices);
      }
      if (rparen === undefined) return;
      cur = rparen + 1;
    } else if (this._isIdentToken(tokens[cur])) {
      if (tokens[cur + 1]?.kind === 'dot' && this._isIdentToken(tokens[cur + 2])) {
        objectPositionIndices.add(cur);
        exposedTableName = this._pgCanonicalIdent(tokens[cur + 2]);
        cur += 3;
      } else {
        exposedTableName = this._pgCanonicalIdent(tokens[cur]);
        cur += 1;
      }
      if (tokens[cur]?.kind === 'lparen') {
        const rparen = matchingRparen.get(cur);
        if (rparen !== undefined) cur = rparen + 1;
        if (tokens[cur]?.upper === 'WITH' && tokens[cur + 1]?.upper === 'ORDINALITY') cur += 2;
      }
    } else {
      return;
    }

    if (tokens[cur]?.upper === 'TABLESAMPLE') {
      cur += 2;
      if (tokens[cur]?.kind === 'lparen' && matchingRparen.has(cur)) cur = matchingRparen.get(cur)! + 1;
      if (tokens[cur]?.upper === 'REPEATABLE' && tokens[cur + 1]?.kind === 'lparen' && matchingRparen.has(cur + 1)) {
        cur = matchingRparen.get(cur + 1)! + 1;
      }
    }

    if (tokens[cur]?.kind === 'word' && tokens[cur].upper === 'AS' && this._isIdentToken(tokens[cur + 1])) {
      scope.aliases.add(this._pgCanonicalIdent(tokens[cur + 1]));
    } else if (
      cur < tokens.length &&
      (tokens[cur].kind === 'quoted_ident' || (tokens[cur].kind === 'word' && !PG_NON_ALIAS_KEYWORDS.has(tokens[cur].upper)))
    ) {
      scope.aliases.add(this._pgCanonicalIdent(tokens[cur]));
    } else if (exposedTableName !== null) {
      scope.aliases.add(exposedTableName);
    }
  }

  /** Skips optional `IF [NOT] EXISTS` keywords after DDL object-type keywords. */
  private _skipIfExistsClause(tokens: PgToken[], idx: number): number {
    if (tokens[idx]?.upper === 'IF') {
      if (tokens[idx + 1]?.upper === 'NOT' && tokens[idx + 2]?.upper === 'EXISTS') return idx + 3;
      if (tokens[idx + 1]?.upper === 'EXISTS') return idx + 2;
    }
    return idx;
  }

  private _isIdentToken(tok: PgToken | undefined): boolean {
    return tok !== undefined && (tok.kind === 'word' || tok.kind === 'quoted_ident');
  }

  /**
   * Returns true when a string or dollar-quoted token at `idx` is an executable `DO`, routine `AS`,
   * dynamic `EXECUTE` body, or (inside a routine body) the SQL format string of `EXECUTE format(...)`.
   */
  private _isExecutableBodyContext(tokens: PgToken[], idx: number, inRoutineBody: boolean): boolean {
    if (idx <= 0) return false;
    const prev = tokens[idx - 1];
    if (prev.kind === 'word' && (prev.upper === 'DO' || prev.upper === 'EXECUTE')) return true;
    if (prev.kind === 'word' && prev.upper === 'AS') {
      const prev2 = idx >= 2 ? tokens[idx - 2] : undefined;
      return !(prev2?.kind === 'word' && PG_COPY_AS_OPTION_KEYWORDS.has(prev2.upper));
    }
    if (
      idx >= 3 &&
      tokens[idx - 3].kind === 'word' &&
      tokens[idx - 3].upper === 'DO' &&
      tokens[idx - 2].kind === 'word' &&
      tokens[idx - 2].upper === 'LANGUAGE' &&
      (prev.kind === 'word' || prev.kind === 'quoted_ident' || prev.kind === 'string')
    ) {
      return true;
    }
    if (inRoutineBody && prev.kind === 'lparen' && this._isExecuteFormatCall(tokens, idx - 1)) {
      return true;
    }
    return false;
  }

  /** True when the `(` at `lparenIdx` opens `EXECUTE [pg_catalog.]format(...)` inside a PL/pgSQL body. */
  private _isExecuteFormatCall(tokens: PgToken[], lparenIdx: number): boolean {
    if (lparenIdx < 2) return false;
    const fnTok = tokens[lparenIdx - 1];
    if (fnTok.kind !== 'word' || fnTok.upper !== 'FORMAT') return false;
    const beforeFn = tokens[lparenIdx - 2];
    if (beforeFn.kind === 'word' && beforeFn.upper === 'EXECUTE') return true;
    return (
      lparenIdx >= 4 &&
      beforeFn.kind === 'dot' &&
      tokens[lparenIdx - 3].kind === 'word' &&
      tokens[lparenIdx - 3].upper === 'PG_CATALOG' &&
      tokens[lparenIdx - 4].kind === 'word' &&
      tokens[lparenIdx - 4].upper === 'EXECUTE'
    );
  }

  /** Collects granular schema-placeholder edits inside a PostgreSQL `$tag$...$tag$` executable body. */
  private _collectPgDollarBodyEdits(
    literalText: string,
    tokenStart: number,
    placeholderBySchema: Map<string, string>,
  ): TextEdit[] {
    const tagMatch = /^\$(?:[A-Za-z_\x80-\uFFFF][A-Za-z0-9_\x80-\uFFFF]*)?\$/.exec(literalText);
    if (!tagMatch) return [];
    const tagLen = tagMatch[0].length;
    const inner = literalText.slice(tagLen, literalText.length - tagLen);
    const innerEdits = this._collectPgSchemaPlaceholderEdits(inner, placeholderBySchema, true);
    return innerEdits.map((edit) => ({
      start: tokenStart + tagLen + edit.start,
      end: tokenStart + tagLen + edit.end,
      replacement: edit.replacement,
    }));
  }

  /**
   * Decodes a PostgreSQL single-quoted (`'...'`, `N'...'`), escape (`E'...'`), or Unicode (`U&'...'`)
   * executable body, collects granular schema-placeholder edits on the decoded SQL (preserving embedded
   * data literals), and maps only those edits back through the exact character span map so existing
   * escapes (including `\x24` Flyway escapes and `\'` / `\n`) remain byte-for-byte intact even across
   * nested `DO '...'` -> `EXECUTE '...'` bodies.
   */
  private _collectPgQuotedExecutableBodyEdits(
    literalText: string,
    tokenStart: number,
    placeholderBySchema: Map<string, string>,
  ): TextEdit[] {
    const decoded = this._decodePgStringLiteral(literalText);
    if (!decoded) return [];

    const innerEdits = this._collectPgSchemaPlaceholderEdits(decoded.decoded, placeholderBySchema, true);
    if (innerEdits.length === 0) return [];

    const mappedEdits: TextEdit[] = [];
    for (const edit of innerEdits) {
      if (edit.start < 0 || edit.end <= edit.start || edit.end > decoded.charSpans.length) continue;
      const rawStart = decoded.charSpans[edit.start].start;
      const rawEnd = decoded.charSpans[edit.end - 1].end;
      const encodedReplacement = this._encodeReplacementForPgLiteral(edit.replacement, decoded.kind, decoded.escapeChar);
      mappedEdits.push({
        start: tokenStart + rawStart,
        end: tokenStart + rawEnd,
        replacement: encodedReplacement,
      });
    }
    return mappedEdits;
  }

  /** Encodes a spliced replacement string so it stays valid inside its enclosing PostgreSQL string literal. */
  private _encodeReplacementForPgLiteral(
    replacement: string,
    kind: DecodedPgLiteral['kind'],
    escapeChar: string,
  ): string {
    if (kind === 'escape') {
      return replacement.replace(/\\/g, '\\\\').replace(/'/g, "''");
    }
    if (kind === 'unicode') {
      // Flyway substitutes `${...}` placeholders before PostgreSQL parses the literal, so never
      // double `$`, `{`, or `}` delimiters even if `UESCAPE` chose one of those characters.
      const shouldDoubleEsc = escapeChar !== '' && escapeChar !== '$' && escapeChar !== '{' && escapeChar !== '}';
      const escaped = shouldDoubleEsc ? replacement.split(escapeChar).join(escapeChar + escapeChar) : replacement;
      return escaped.replace(/'/g, "''");
    }
    return replacement.replace(/'/g, "''");
  }

  /**
   * Decodes a PostgreSQL single-quoted / `E'...'` / `U&'...'` literal (including newline continuations)
   * into its runtime SQL string plus an exact UTF-16 code-unit -> raw-token span map.
   */
  private _decodePgStringLiteral(literalText: string): DecodedPgLiteral | null {
    let kind: DecodedPgLiteral['kind'] = 'plain';
    let pos = 0;
    if (/^[Ee]'/.test(literalText)) {
      kind = 'escape';
      pos = 1;
    } else if (/^[Uu]&'/.test(literalText)) {
      kind = 'unicode';
      pos = 2;
    } else if (/^[Nn]'/.test(literalText)) {
      pos = 1;
    } else if (!literalText.startsWith("'")) {
      return null;
    }

    const escapeChar = kind === 'unicode' ? this._extractUescapeChar(literalText) : '\\';
    let decoded = '';
    const charSpans: Array<{ start: number; end: number }> = [];
    const appendDecoded = (piece: string, start: number, end: number): void => {
      decoded += piece;
      for (let c = 0; c < piece.length; c++) {
        charSpans.push({ start, end });
      }
    };

    while (pos < literalText.length && literalText[pos] === "'") {
      pos++; // skip opening quote
      while (pos < literalText.length) {
        if (kind === 'escape' && literalText[pos] === '\\' && pos + 1 < literalText.length) {
          const step = this._decodePgEscapeSequence(literalText, pos);
          appendDecoded(step.piece, pos, step.nextPos);
          pos = step.nextPos;
        } else if (kind === 'unicode' && literalText[pos] === escapeChar && pos + 1 < literalText.length) {
          const step = this._decodePgUnicodeSequence(literalText, pos, escapeChar);
          appendDecoded(step.piece, pos, step.nextPos);
          pos = step.nextPos;
        } else if (literalText[pos] === "'") {
          if (pos + 1 < literalText.length && literalText[pos + 1] === "'") {
            appendDecoded("'", pos, pos + 2);
            pos += 2;
          } else {
            pos++; // closing quote of this fragment
            break;
          }
        } else {
          appendDecoded(literalText[pos], pos, pos + 1);
          pos++;
        }
      }
      const nextQuote = this._findPgContinuationQuote(literalText, pos);
      if (nextQuote === -1) break;
      pos = nextQuote;
    }

    return { kind, escapeChar, decoded, charSpans };
  }

  /** Extracts the custom single-character escape from a trailing `UESCAPE 'c'` clause, defaulting to `\`. */
  private _extractUescapeChar(literalText: string): string {
    const match = /\bUESCAPE\s*'([^'])'\s*$/i.exec(literalText);
    return match ? match[1] : '\\';
  }

  /** Decodes one PostgreSQL `E'...'` backslash escape sequence starting at `pos`. */
  private _decodePgEscapeSequence(text: string, pos: number): { piece: string; nextPos: number } {
    const next = text[pos + 1];
    switch (next) {
      case 'b': return { piece: '\b', nextPos: pos + 2 };
      case 'f': return { piece: '\f', nextPos: pos + 2 };
      case 'n': return { piece: '\n', nextPos: pos + 2 };
      case 'r': return { piece: '\r', nextPos: pos + 2 };
      case 't': return { piece: '\t', nextPos: pos + 2 };
      case 'x': {
        const hex = /^[0-9a-fA-F]{1,2}/.exec(text.slice(pos + 2))?.[0] ?? '';
        return hex.length > 0
          ? { piece: String.fromCharCode(parseInt(hex, 16)), nextPos: pos + 2 + hex.length }
          : { piece: 'x', nextPos: pos + 2 };
      }
      case 'u': {
        const hex = /^[0-9a-fA-F]{4}/.exec(text.slice(pos + 2))?.[0] ?? '';
        return hex.length === 4
          ? { piece: String.fromCharCode(parseInt(hex, 16)), nextPos: pos + 6 }
          : { piece: 'u', nextPos: pos + 2 };
      }
      case 'U': {
        const hex = /^[0-9a-fA-F]{8}/.exec(text.slice(pos + 2))?.[0] ?? '';
        const cp = hex.length === 8 ? parseInt(hex, 16) : -1;
        return cp >= 0 && cp <= 0x10ffff
          ? { piece: String.fromCodePoint(cp), nextPos: pos + 10 }
          : { piece: 'U', nextPos: pos + 2 };
      }
      default: {
        if (/[0-7]/.test(next)) {
          const oct = /^[0-7]{1,3}/.exec(text.slice(pos + 1))?.[0] ?? '';
          return { piece: String.fromCharCode(parseInt(oct, 8) & 0xff), nextPos: pos + 1 + oct.length };
        }
        return { piece: next, nextPos: pos + 2 };
      }
    }
  }

  /** Decodes one PostgreSQL `U&'...'` Unicode escape sequence starting at `pos`. */
  private _decodePgUnicodeSequence(
    text: string,
    pos: number,
    escapeChar: string,
  ): { piece: string; nextPos: number } {
    if (text[pos + 1] === escapeChar) {
      return { piece: escapeChar, nextPos: pos + 2 };
    }
    if (text[pos + 1] === '+' && pos + 7 < text.length && /^[0-9a-fA-F]{6}$/.test(text.slice(pos + 2, pos + 8))) {
      const cp = parseInt(text.slice(pos + 2, pos + 8), 16);
      if (cp <= 0x10ffff) {
        return { piece: String.fromCodePoint(cp), nextPos: pos + 8 };
      }
    }
    if (pos + 4 < text.length && /^[0-9a-fA-F]{4}$/.test(text.slice(pos + 1, pos + 5))) {
      return { piece: String.fromCharCode(parseInt(text.slice(pos + 1, pos + 5), 16)), nextPos: pos + 5 };
    }
    return { piece: text[pos], nextPos: pos + 1 };
  }

  /**
   * Compiles `schemaPlaceholders` into one regex. A single pass means an emitted placeholder is
   * never matched again. A short rule (`__mj`) cannot match the prefix of a longer schema
   * (`__mj_BizAppsAccounting`) because a match needs a following `.` (after an optional `]`); the
   * longest-first order of the alternation is kept for readability, not relied on. Nothing may
   * precede the name that {@link SCHEMA_PLACEHOLDER_LOOKBEHIND} excludes. The match does not tell
   * code from string data: `__mj.` inside a quoted literal is rewritten too; only a bare name with
   * no `.` after it is left alone. Returns null when no rule has both a schema and a placeholder.
   */
  private static _compileSchemaPlaceholders(rules: SqlSchemaPlaceholder[] | undefined): SchemaPlaceholderMatcher | null {
    const placeholderBySchema = new Map<string, string>();
    for (const rule of rules ?? []) {
      // The first rule for a schema wins.
      if (rule?.schema && rule.placeholder && !placeholderBySchema.has(rule.schema)) {
        placeholderBySchema.set(rule.schema, rule.placeholder);
      }
    }
    if (placeholderBySchema.size === 0) {
      return null;
    }
    const alternation = [...placeholderBySchema.keys()]
      .sort((a, b) => b.length - a.length)
      .map((schema) => SqlLoggingSessionImpl._escapeRegex(schema))
      .join('|');
    return {
      regex: new RegExp(`${SCHEMA_PLACEHOLDER_LOOKBEHIND}(\\[?)(${alternation})(\\]?)\\.`, 'g'),
      placeholderBySchema,
    };
  }

  /** Escapes regex metacharacters so a schema name matches literally. */
  private static _escapeRegex(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Escapes ${...} patterns within SQL string literals to prevent Flyway from interpreting them as placeholders.
   * The actual escape form is platform-specific and delegated to the configured `SQLDialect` — see
   * `SQLDialect.EscapeFlywayStringInterpolation` for the rationale (NVARCHAR(4000) truncation on SQL Server,
   * different concat operator on PostgreSQL, etc.).
   */
  private _escapeFlywaySyntaxInStrings(sql: string): string {
    return this._dialect.EscapeFlywayStringInterpolation(sql);
  }

}

/**
 * Runs the `TransformStatement` of each session in turn; sessions without one leave the text as is.
 * Returns a fixed placeholder when a transform throws.
 */
export function ApplyStatementTransforms(sql: string, sessions: Iterable<{ options: SqlLoggingOptions }>): string {
  let result = sql;
  try {
    for (const session of sessions) {
      const transform = session.options.TransformStatement;
      if (transform) {
        result = transform(result);
      }
    }
  } catch {
    return TRANSFORM_FAILED_PLACEHOLDER;
  }
  return result;
}
