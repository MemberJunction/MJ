import { DataTypeMap, MappedType } from '../dataTypeMap.js';
import { BaseSchemaDDL } from './baseSchemaDDL.js';
import type {
    SchemaIntrospectionSQL,
    TriggerOptions,
    IndexOptions,
    ColumnDDLOptions,
    AlterColumnOptions,
    ResolveTypeOptions,
} from '../facets/dialectSchemaDDL.js';

/**
 * The widest `VARCHAR(n)` PostgreSQL accepts. A wider string column is `TEXT`, the same way SQL Server
 * falls back to `NVARCHAR(MAX)` above 4000. Rendering the width anyway fails the whole statement, and a
 * width past 2^31 - 1 is a syntax error (`VARCHAR(2147483946)`: "syntax error at or near 2147483946").
 */
const MAX_VARCHAR_LENGTH = 10485760;

/**
 * PostgreSQL data type mapping.
 * Maps SQL Server types to their PostgreSQL equivalents.
 */
class PostgreSQLDataTypeMap implements DataTypeMap {
    MapType(sourceType: string, sourceLength?: number, sourcePrecision?: number, sourceScale?: number): MappedType {
        const normalized = sourceType.toUpperCase().trim();

        switch (normalized) {
            case 'UNIQUEIDENTIFIER':
                return { typeName: 'UUID', supportsLength: false, supportsPrecisionScale: false };
            case 'NVARCHAR':
                return this.mapNVarchar(sourceLength);
            case 'VARCHAR':
                return this.mapVarchar(sourceLength);
            case 'NCHAR':
            case 'CHAR':
                return { typeName: 'CHAR', supportsLength: true, supportsPrecisionScale: false, defaultLength: sourceLength ?? 1 };
            case 'INT':
            case 'INTEGER':
                return { typeName: 'INTEGER', supportsLength: false, supportsPrecisionScale: false };
            case 'BIGINT':
                return { typeName: 'BIGINT', supportsLength: false, supportsPrecisionScale: false };
            case 'SMALLINT':
                return { typeName: 'SMALLINT', supportsLength: false, supportsPrecisionScale: false };
            case 'TINYINT':
                return { typeName: 'SMALLINT', supportsLength: false, supportsPrecisionScale: false };
            case 'BIT':
                return { typeName: 'BOOLEAN', supportsLength: false, supportsPrecisionScale: false };
            case 'DECIMAL':
            case 'NUMERIC':
                return { typeName: 'NUMERIC', supportsLength: false, supportsPrecisionScale: true };
            case 'FLOAT':
                return this.mapFloat(sourcePrecision);
            case 'REAL':
                return { typeName: 'REAL', supportsLength: false, supportsPrecisionScale: false };
            case 'MONEY':
                return { typeName: 'NUMERIC(19,4)', supportsLength: false, supportsPrecisionScale: false };
            case 'SMALLMONEY':
                return { typeName: 'NUMERIC(10,4)', supportsLength: false, supportsPrecisionScale: false };
            case 'DATE':
                return { typeName: 'DATE', supportsLength: false, supportsPrecisionScale: false };
            case 'DATETIME':
            case 'DATETIME2':
                return { typeName: 'TIMESTAMP', supportsLength: false, supportsPrecisionScale: false };
            case 'DATETIMEOFFSET':
                return { typeName: 'TIMESTAMPTZ', supportsLength: false, supportsPrecisionScale: false };
            case 'SMALLDATETIME':
                return { typeName: 'TIMESTAMP(0)', supportsLength: false, supportsPrecisionScale: false };
            case 'TIME':
                return { typeName: 'TIME', supportsLength: false, supportsPrecisionScale: false };
            case 'TEXT':
            case 'NTEXT':
                return { typeName: 'TEXT', supportsLength: false, supportsPrecisionScale: false };
            case 'IMAGE':
                return { typeName: 'BYTEA', supportsLength: false, supportsPrecisionScale: false };
            case 'VARBINARY':
                return { typeName: 'BYTEA', supportsLength: false, supportsPrecisionScale: false };
            case 'BINARY':
                return { typeName: 'BYTEA', supportsLength: false, supportsPrecisionScale: false };
            case 'XML':
                return { typeName: 'XML', supportsLength: false, supportsPrecisionScale: false };
            // PostgreSQL native types (pass through)
            case 'UUID':
                return { typeName: 'UUID', supportsLength: false, supportsPrecisionScale: false };
            case 'BOOLEAN':
                return { typeName: 'BOOLEAN', supportsLength: false, supportsPrecisionScale: false };
            case 'TIMESTAMPTZ':
                return { typeName: 'TIMESTAMPTZ', supportsLength: false, supportsPrecisionScale: false };
            case 'TIMESTAMP':
                return { typeName: 'TIMESTAMP', supportsLength: false, supportsPrecisionScale: false };
            case 'BYTEA':
                return { typeName: 'BYTEA', supportsLength: false, supportsPrecisionScale: false };
            case 'JSONB':
                return { typeName: 'JSONB', supportsLength: false, supportsPrecisionScale: false };
            case 'JSON':
                return { typeName: 'JSON', supportsLength: false, supportsPrecisionScale: false };
            case 'SERIAL':
                return { typeName: 'SERIAL', supportsLength: false, supportsPrecisionScale: false };
            case 'BIGSERIAL':
                return { typeName: 'BIGSERIAL', supportsLength: false, supportsPrecisionScale: false };
            case 'DOUBLE PRECISION':
                return { typeName: 'DOUBLE PRECISION', supportsLength: false, supportsPrecisionScale: false };
            default:
                return { typeName: normalized, supportsLength: false, supportsPrecisionScale: false };
        }
    }

    MapTypeToString(sourceType: string, sourceLength?: number, sourcePrecision?: number, sourceScale?: number): string {
        const mapped = this.MapType(sourceType, sourceLength, sourcePrecision, sourceScale);
        return formatTypeString(mapped, sourceLength, sourcePrecision, sourceScale);
    }

    private mapNVarchar(length?: number): MappedType {
        if (length === -1 || length === undefined || length > MAX_VARCHAR_LENGTH) {
            return { typeName: 'TEXT', supportsLength: false, supportsPrecisionScale: false };
        }
        return { typeName: 'VARCHAR', supportsLength: true, supportsPrecisionScale: false, defaultLength: length };
    }

    private mapVarchar(length?: number): MappedType {
        if (length === -1 || length === undefined || length > MAX_VARCHAR_LENGTH) {
            return { typeName: 'TEXT', supportsLength: false, supportsPrecisionScale: false };
        }
        return { typeName: 'VARCHAR', supportsLength: true, supportsPrecisionScale: false, defaultLength: length };
    }

    private mapFloat(precision?: number): MappedType {
        // SQL Server FLOAT(1-24) = REAL, FLOAT(25-53) = DOUBLE PRECISION
        if (precision != null && precision <= 24) {
            return { typeName: 'REAL', supportsLength: false, supportsPrecisionScale: false };
        }
        return { typeName: 'DOUBLE PRECISION', supportsLength: false, supportsPrecisionScale: false };
    }
}

/**
 * Helper to format a MappedType into a full SQL type string.
 */
function formatTypeString(mapped: MappedType, length?: number, precision?: number, scale?: number): string {
    if (mapped.supportsPrecisionScale && precision != null) {
        return scale != null
            ? `${mapped.typeName}(${precision},${scale})`
            : `${mapped.typeName}(${precision})`;
    }
    if (mapped.supportsLength) {
        const len = length ?? mapped.defaultLength;
        if (len != null) {
            return len === -1 ? 'TEXT' : `${mapped.typeName}(${len})`;
        }
    }
    return mapped.typeName;
}

/**
 * PostgreSQL DDL, function, migration, introspection and transaction SQL.
 */
export class PostgreSQLSchemaDDL extends BaseSchemaDDL {
    /**
     * PostgreSQL has no in-row row-size limit (TOAST stores oversized variable-length values
     * out-of-line), so {@link MaxInRowSizeBytes} stays `null` (inherited). It does enforce a
     * hard 1600-column-per-table cap.
     */
    override get MaxColumnCount(): number { return 1600; }

    /**
     * PostgreSQL folds unquoted identifiers to lowercase, so the physical schema an
     * unquoted `CREATE SCHEMA __mj_BizAppsCommon` produces is `__mj_bizappscommon`.
     * Canonicalize to that lowercase form so the engine's quoted operations target the
     * same physical schema as the app's (typically unquoted) migration DDL.
     */
    CanonicalSchemaName(name: string): string {
        return name.toLowerCase();
    }

    BooleanParameterType(): string {
        return 'boolean';
    }

    /**
     * PostgreSQL function parameters use a `p_<flat lowercase>` convention
     * (no `@`-prefix syntax in PG). This matches the baseline-ported SP names
     * (which lowercased SQL Server's PascalCase parameter names without
     * separators — e.g. `@CompanyID` → `p_companyid`) and the runtime
     * PostgreSQLDataProvider, which calls procs with `p_${field.Name.toLowerCase()}`.
     *
     * Earlier this used a snake_case transform (`p_company_id`), which
     * produced functions the runtime could never invoke. Underscores already
     * in the input (e.g. the `_Clear` companion suffix) are preserved.
     */
    ParameterRef(name: string): string {
        return `p_${name.toLowerCase()}`;
    }

    /**
     * PostgreSQL functions use the `DEFAULT <value>` clause for parameter defaults.
     */
    ParameterDefault(value: string): string {
        return ` DEFAULT ${value}`;
    }

    AffectedRowCountSQL(dmlStatement: string, alias: string): string {
        // A data-modifying CTE is PostgreSQL's equivalent of @@ROWCOUNT: the statement runs once,
        // RETURNING emits one row per affected row, and the outer SELECT counts them.
        return `WITH ${this.Writer.QuoteIdentifier('__mj_affected')} AS (\n${dmlStatement}\nRETURNING 1\n)\n`
            + `SELECT COUNT(*)::int AS ${this.Writer.QuoteColumnAlias(alias)} FROM ${this.Writer.QuoteIdentifier('__mj_affected')}`;
    }

    NewUUID(): string {
        return 'gen_random_uuid()';
    }

    /**
     * PostgreSQL-specific Flyway escape. PostgreSQL string concatenation uses
     * `||` (not `+`), and TEXT has no length cap — so a simple split with `||`
     * suffices and no cast-to-MAX dance is needed (unlike SQL Server, which
     * silently truncates `NVARCHAR(N) + NVARCHAR(M)` past 4,000 chars).
     * PostgreSQL string literals don't take an `N` prefix either; everything
     * is already Unicode.
     *
     * Lexical handling ensures:
     * - Single-quoted strings (`'...'` and `E'...'`) split `${` with `||`.
     * - Scalar dollar-quoted strings (`$q$${abc}$q$`) are converted into a
     *   parenthesized single-quoted concatenation so the evaluated string
     *   remains identical (`${abc}`) instead of embedding literal `||` text.
     * - Routine/DO dollar-quoted bodies (`DO $$ ... $$`, `AS $fn$ ... $fn$`)
     *   recursively escape literals inside the body while keeping the outer
     *   dollar-quoted string literal intact.
     * - Comments, quoted identifiers, and non-literal SQL code are untouched.
     */
    EscapeFlywayStringInterpolation(sql: string): string {
        if (!sql.includes('${')) {
            return sql;
        }
        return this.escapePostgresFlywaySQL(sql);
    }

    private escapePostgresFlywaySQL(sql: string): string {
        let out = '';
        let i = 0;
        const recentCodeTokens: string[] = [];

        const pushCodeWord = (word: string): void => {
            recentCodeTokens.push(word.toUpperCase());
            if (recentCodeTokens.length > 4) {
                recentCodeTokens.shift();
            }
        };

        const isDollarBodyContext = (): boolean => {
            if (recentCodeTokens.length === 0) return false;
            const last = recentCodeTokens[recentCodeTokens.length - 1];
            if (last === 'DO' || last === 'AS') return true;
            // `DO LANGUAGE plpgsql $$...$$` or `DO LANGUAGE 'plpgsql' $$...$$`
            if (recentCodeTokens.length >= 3) {
                const prev2 = recentCodeTokens[recentCodeTokens.length - 3];
                const prev1 = recentCodeTokens[recentCodeTokens.length - 2];
                if (prev2 === 'DO' && prev1 === 'LANGUAGE') return true;
            }
            return false;
        };

        const isDoLanguageNamePosition = (): boolean => {
            return (
                recentCodeTokens.length >= 2 &&
                recentCodeTokens[recentCodeTokens.length - 2] === 'DO' &&
                recentCodeTokens[recentCodeTokens.length - 1] === 'LANGUAGE'
            );
        };

        while (i < sql.length) {
            const ch = sql[i];
            const next = i + 1 < sql.length ? sql[i + 1] : '';

            // Line comment: -- ... \n
            if (ch === '-' && next === '-') {
                const start = i;
                i += 2;
                while (i < sql.length && sql[i] !== '\n') i++;
                out += sql.slice(start, i);
                continue;
            }

            // Block comment (PostgreSQL supports nested /* /* ... */ */)
            if (ch === '/' && next === '*') {
                const start = i;
                i = this.skipPgBlockComment(sql, i);
                out += sql.slice(start, i);
                continue;
            }

            // Double-quoted identifier: "..."
            if (ch === '"') {
                const start = i;
                i = this.skipDoubleQuotedIdent(sql, i);
                out += sql.slice(start, i);
                if (isDoLanguageNamePosition()) {
                    pushCodeWord('__LANG__');
                } else {
                    recentCodeTokens.length = 0;
                }
                continue;
            }

            const prevChar = i > 0 ? sql[i - 1] : '';
            const prevIsIdentChar = /[A-Za-z0-9_$\x80-\uFFFF]/.test(prevChar);

            // PostgreSQL Unicode escape string literal: U&'...' [newline '...' ...] [UESCAPE 'c']
            if ((ch === 'U' || ch === 'u') && next === '&' && i + 2 < sql.length && sql[i + 2] === "'" && !prevIsIdentChar) {
                const prefix = sql.slice(i, i + 2);
                const chain = this.scanPgStringLiteralChain(sql, i, prefix, false);
                const uescape = this.scanOptionalUescapeClause(sql, chain.endIdx);
                const fullEnd = uescape ? uescape.endIdx : chain.endIdx;
                if (chain.fragments.some(f => f.includes('${'))) {
                    const combined = chain.fragments.join('');
                    const escapeChar = uescape ? uescape.escapeChar : '\\';
                    const escapedBody = this.escapeUnicodeStringBody(combined, escapeChar);
                    const suffix = uescape ? uescape.suffixText : '';
                    const commentsSuffix = chain.lineComments.length > 0 ? ` ${chain.lineComments.join('\n')}\n` : '';
                    out += `${prefix}'${escapedBody}'${suffix}${commentsSuffix}`;
                } else {
                    out += sql.slice(i, fullEnd);
                }
                i = fullEnd;
                if (isDoLanguageNamePosition()) {
                    pushCodeWord('__LANG__');
                } else {
                    recentCodeTokens.length = 0;
                }
                continue;
            }

            // Single-quoted string (with optional E/N/B/X prefix not part of an identifier),
            // including SQL-standard newline-continued fragments (`'foo'\n'bar'`).
            const isPrefixedSingleQuote =
                (ch === 'E' || ch === 'e' || ch === 'N' || ch === 'n' || ch === 'B' || ch === 'b' || ch === 'X' || ch === 'x') &&
                next === "'" &&
                !prevIsIdentChar;

            if (ch === "'" || isPrefixedSingleQuote) {
                const prefix = isPrefixedSingleQuote ? ch : '';
                const isEscapeString = isPrefixedSingleQuote && (ch === 'E' || ch === 'e');
                const chain = this.scanPgStringLiteralChain(sql, i, prefix, isEscapeString);
                if (chain.fragments.some(f => f.includes('${'))) {
                    const combined = isEscapeString
                        ? this.combineEscapeStringFragments(chain.fragments)
                        : chain.fragments.join('');
                    const space = this.needsLeadingSpaceBeforePrefix(out) ? ' ' : '';
                    const commentsSuffix = chain.lineComments.length > 0 ? ` ${chain.lineComments.join('\n')}\n` : '';
                    out += `${space}${this.toPgEscapeLiteral(combined, isEscapeString)}${commentsSuffix}`;
                } else {
                    out += sql.slice(i, chain.endIdx);
                }
                i = chain.endIdx;
                if (isDoLanguageNamePosition()) {
                    pushCodeWord('__LANG__');
                } else {
                    recentCodeTokens.length = 0;
                }
                continue;
            }

            // PostgreSQL dollar-quoted string: $tag$...$tag$
            if (ch === '$') {
                const tagMatch = /^\$(?:[A-Za-z_\x80-\uFFFF][A-Za-z0-9_\x80-\uFFFF]*)?\$/.exec(sql.slice(i));
                if (tagMatch) {
                    const tag = tagMatch[0];
                    const bodyStart = i + tag.length;
                    const closeIdx = sql.indexOf(tag, bodyStart);
                    if (closeIdx !== -1) {
                        const body = sql.slice(bodyStart, closeIdx);
                        if (!body.includes('${')) {
                            out += sql.slice(i, closeIdx + tag.length);
                        } else if (isDollarBodyContext()) {
                            out += `${tag}${this.escapePostgresFlywaySQL(body)}${tag}`;
                        } else {
                            // Scalar dollar-quoted string: convert to a single PG escape-string
                            // literal (`E'...\x24{...'`) while preserving preceding token boundaries.
                            const space = this.needsLeadingSpaceBeforePrefix(out) ? ' ' : '';
                            out += `${space}${this.toPgEscapeLiteral(body.replace(/'/g, "''"), false)}`;
                        }
                        i = closeIdx + tag.length;
                        recentCodeTokens.length = 0;
                        continue;
                    }
                }
            }

            // Track identifier/keyword tokens in code so we know whether a dollar-quoted literal
            // follows DO / AS (routine body) vs a scalar expression context.
            if (/[A-Za-z_\x80-\uFFFF]/.test(ch)) {
                const start = i;
                i++;
                while (i < sql.length && /[A-Za-z0-9_$\x80-\uFFFF]/.test(sql[i])) i++;
                const word = sql.slice(start, i);
                pushCodeWord(word);
                out += word;
                continue;
            }

            if (!/\s/.test(ch)) {
                recentCodeTokens.length = 0;
            }
            out += ch;
            i++;
        }

        return out;
    }

    /**
     * Converts a PostgreSQL string body containing `${` into a single PG escape-string literal
     * (`E'...\x24{...'`). Stays a single Sconst token of type `unknown` so grammar contexts
     * (`DO '...'`, `RAISE`, `COMMENT ON ... IS`) and implicit casts (`::jsonb`, `::uuid`) stay valid.
     */
    private toPgEscapeLiteral(rawInner: string, alreadyEscape: boolean): string {
        if (!alreadyEscape) {
            const doubledBackslashes = rawInner.replace(/\\/g, '\\\\');
            return `E'${doubledBackslashes.replaceAll(/\$\{/g, () => '\\x24{')}'`;
        }
        let escaped = '';
        let k = 0;
        while (k < rawInner.length) {
            if (rawInner[k] === '\\' && k + 1 < rawInner.length) {
                if (rawInner[k + 1] === '$' && k + 2 < rawInner.length && rawInner[k + 2] === '{') {
                    escaped += '\\x24{';
                    k += 3;
                } else {
                    escaped += rawInner[k] + rawInner[k + 1];
                    k += 2;
                }
            } else if (rawInner[k] === '$' && k + 1 < rawInner.length && rawInner[k + 1] === '{') {
                escaped += '\\x24{';
                k += 2;
            } else {
                escaped += rawInner[k];
                k += 1;
            }
        }
        return `E'${escaped}'`;
    }

    /** Returns true when emitting an `E'` prefix directly after `out` would fuse with a preceding word/number token. */
    private needsLeadingSpaceBeforePrefix(out: string): boolean {
        return out.length > 0 && /[A-Za-z0-9_$\x80-\uFFFF]/.test(out[out.length - 1]);
    }

    /** Advances past a PostgreSQL nested block comment starting at `/*`. */
    private skipPgBlockComment(sql: string, start: number): number {
        let i = start + 2;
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
        return i;
    }

    /** Advances past a double-quoted identifier starting at `"`. */
    private skipDoubleQuotedIdent(sql: string, start: number): number {
        let i = start + 1;
        while (i < sql.length) {
            if (sql[i] === '"') {
                if (i + 1 < sql.length && sql[i + 1] === '"') {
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

    /** Scans one single-quoted fragment starting at `openQuoteIdx` and returns its inner body and end offset. */
    private scanSingleQuotedFragment(
        sql: string,
        openQuoteIdx: number,
        isEscapeString: boolean,
    ): { rawInner: string; endIdx: number } {
        let i = openQuoteIdx + 1;
        while (i < sql.length) {
            if (isEscapeString && sql[i] === '\\' && i + 1 < sql.length) {
                i += 2;
            } else if (sql[i] === "'") {
                if (i + 1 < sql.length && sql[i + 1] === "'") {
                    i += 2;
                } else {
                    return { rawInner: sql.slice(openQuoteIdx + 1, i), endIdx: i + 1 };
                }
            } else {
                i++;
            }
        }
        return { rawInner: sql.slice(openQuoteIdx + 1, i), endIdx: i };
    }

    /**
     * Matches PostgreSQL's `quotecontinue` separator (`{whitespace_with_newline}'`) between
     * newline-continued string fragments. Returns null if no newline precedes the next `'`.
     */
    private scanContinuationGap(sql: string, pos: number): { nextQuoteIdx: number; lineComments: string[] } | null {
        let k = pos;
        let sawNewline = false;
        const lineComments: string[] = [];
        while (k < sql.length) {
            const c = sql[k];
            if (c === ' ' || c === '\t' || c === '\f') {
                k++;
            } else if (c === '\n' || c === '\r') {
                sawNewline = true;
                k++;
            } else if (c === '-' && k + 1 < sql.length && sql[k + 1] === '-') {
                const cStart = k;
                k += 2;
                while (k < sql.length && sql[k] !== '\n' && sql[k] !== '\r') k++;
                lineComments.push(sql.slice(cStart, k));
            } else {
                break;
            }
        }
        if (sawNewline && k < sql.length && sql[k] === "'") {
            return { nextQuoteIdx: k, lineComments };
        }
        return null;
    }

    /** Scans a string literal and all immediately following PostgreSQL newline-continued fragments. */
    private scanPgStringLiteralChain(
        sql: string,
        start: number,
        prefix: string,
        isEscapeString: boolean,
    ): { fragments: string[]; endIdx: number; lineComments: string[] } {
        const first = this.scanSingleQuotedFragment(sql, start + prefix.length, isEscapeString);
        const fragments: string[] = [first.rawInner];
        const lineComments: string[] = [];
        let curEnd = first.endIdx;
        while (curEnd < sql.length) {
            const gap = this.scanContinuationGap(sql, curEnd);
            if (!gap) break;
            lineComments.push(...gap.lineComments);
            const nextFrag = this.scanSingleQuotedFragment(sql, gap.nextQuoteIdx, isEscapeString);
            fragments.push(nextFrag.rawInner);
            curEnd = nextFrag.endIdx;
        }
        return { fragments, endIdx: curEnd, lineComments };
    }

    /**
     * Scans an optional `UESCAPE '<char>'` clause following a `U&'...'` literal chain, skipping
     * intervening whitespace and comments.
     */
    private scanOptionalUescapeClause(
        sql: string,
        pos: number,
    ): { escapeChar: string; suffixText: string; endIdx: number } | null {
        let k = this.skipPgWhitespaceAndComments(sql, pos);
        if (sql.slice(k, k + 7).toUpperCase() !== 'UESCAPE') return null;
        if (k + 7 < sql.length && /[A-Za-z0-9_$\x80-\uFFFF]/.test(sql[k + 7])) return null;
        k = this.skipPgWhitespaceAndComments(sql, k + 7);
        if (k + 2 < sql.length && sql[k] === "'" && sql[k + 1] !== "'" && sql[k + 2] === "'") {
            return { escapeChar: sql[k + 1], suffixText: sql.slice(pos, k + 3), endIdx: k + 3 };
        }
        return null;
    }

    /** Skips PostgreSQL whitespace, `--` line comments, and nested `/* ... *\/` block comments. */
    private skipPgWhitespaceAndComments(sql: string, pos: number): number {
        let k = pos;
        while (k < sql.length) {
            if (/\s/.test(sql[k])) {
                k++;
            } else if (sql[k] === '-' && k + 1 < sql.length && sql[k + 1] === '-') {
                k += 2;
                while (k < sql.length && sql[k] !== '\n') k++;
            } else if (sql[k] === '/' && k + 1 < sql.length && sql[k + 1] === '*') {
                k = this.skipPgBlockComment(sql, k);
            } else {
                break;
            }
        }
        return k;
    }

    /**
     * Joins newline-continued `E'...'` fragments without letting a short trailing octal (`\1`)
     * or 1-digit hex (`\x4`) escape absorb a leading digit/hex-digit from the next fragment.
     */
    private combineEscapeStringFragments(fragments: string[]): string {
        if (fragments.length === 1) return fragments[0];
        let combined = '';
        for (let idx = 0; idx < fragments.length; idx++) {
            const frag = fragments[idx];
            if (idx < fragments.length - 1 && fragments[idx + 1].length > 0) {
                combined += this.padTrailingShortEscape(frag);
            } else {
                combined += frag;
            }
        }
        return combined;
    }

    /** Pads a trailing short octal (`\o`, `\oo`) or 1-digit hex (`\xh`) escape to its fixed width. */
    private padTrailingShortEscape(frag: string): string {
        let k = 0;
        let out = '';
        while (k < frag.length) {
            if (frag[k] === '\\' && k + 1 < frag.length) {
                const next = frag[k + 1];
                if (next === 'x') {
                    const hex = /^[0-9a-fA-F]{1,2}/.exec(frag.slice(k + 2))?.[0] ?? '';
                    const consumed = 2 + hex.length;
                    if (hex.length === 1 && k + consumed === frag.length) {
                        out += `\\x0${hex}`;
                    } else {
                        out += frag.slice(k, k + consumed);
                    }
                    k += consumed;
                } else if (/[0-7]/.test(next)) {
                    const oct = /^[0-7]{1,3}/.exec(frag.slice(k + 1))?.[0] ?? '';
                    const consumed = 1 + oct.length;
                    if (oct.length < 3 && k + consumed === frag.length) {
                        out += `\\${oct.padStart(3, '0')}`;
                    } else {
                        out += frag.slice(k, k + consumed);
                    }
                    k += consumed;
                } else {
                    out += frag[k] + next;
                    k += 2;
                }
            } else {
                out += frag[k];
                k += 1;
            }
        }
        return out;
    }

    /**
     * Escapes `${` inside a PostgreSQL `U&'...'` string body by encoding `$` as `<escapeChar>0024`
     * while preserving existing Unicode escapes (`\xxxx`, `\+xxxxxx`, doubled escape chars) and
     * honoring custom `UESCAPE` characters (including `$` and `{`).
     */
    private escapeUnicodeStringBody(rawInner: string, escapeChar: string): string {
        let out = '';
        let k = 0;
        while (k < rawInner.length) {
            if (rawInner[k] === escapeChar) {
                if (k + 1 < rawInner.length && rawInner[k + 1] === escapeChar) {
                    if (escapeChar === '$' && k + 2 < rawInner.length && rawInner[k + 2] === '{') {
                        out += `${escapeChar}0024`;
                    } else {
                        out += escapeChar + escapeChar;
                    }
                    k += 2;
                } else if (
                    k + 7 < rawInner.length &&
                    rawInner[k + 1] === '+' &&
                    /^[0-9a-fA-F]{6}$/.test(rawInner.slice(k + 2, k + 8))
                ) {
                    out += rawInner.slice(k, k + 8);
                    k += 8;
                } else if (
                    k + 4 < rawInner.length &&
                    /^[0-9a-fA-F]{4}$/.test(rawInner.slice(k + 1, k + 5))
                ) {
                    out += rawInner.slice(k, k + 5);
                    k += 5;
                } else {
                    out += rawInner[k];
                    k += 1;
                }
            } else if (rawInner[k] === '$' && k + 1 < rawInner.length && rawInner[k + 1] === '{') {
                out += `${escapeChar}0024`;
                k += 1;
            } else {
                out += rawInner[k];
                k += 1;
            }
        }
        return out;
    }

    CastToUUID(expr: string): string {
        return `CAST(${expr} AS UUID)`;
    }

    /**
     * PostgreSQL strict typing requires an explicit `::UUID` cast when
     * comparing the empty-GUID sentinel against a UUID-typed column.
     * Without it, PG raises "operator does not exist: uuid = text".
     */
    EmptyUUIDLiteral(): string {
        return `${super.EmptyUUIDLiteral()}::UUID`;
    }

    ReturnInsertedClause(columns?: string[]): string {
        if (columns && columns.length > 0) {
            const cols = columns.map(c => `"${c}"`).join(', ');
            return `RETURNING ${cols}`;
        }
        return 'RETURNING *';
    }

    AutoIncrementPKExpression(): string {
        return 'GENERATED ALWAYS AS IDENTITY';
    }

    UUIDPKDefault(): string {
        return 'gen_random_uuid()';
    }

    ScopeIdentityExpression(): string {
        return 'lastval()';
    }

    RowCountExpression(): string {
        // In PL/pgSQL, use GET DIAGNOSTICS row_count = ROW_COUNT
        return 'ROW_COUNT';
    }

    BatchSeparator(): string {
        return ''; // PostgreSQL does not need batch separators
    }

    CreateSavepointSQL(name: string): string {
        return `SAVEPOINT ${name}`;
    }

    ReleaseSavepointSQL(name: string): string {
        return `RELEASE SAVEPOINT ${name}`;
    }

    RollbackToSavepointSQL(name: string): string {
        return `ROLLBACK TO SAVEPOINT ${name}`;
    }

    ExistenceCheckSQL(objectType: string, schema: string, name: string): string {
        const normalizedType = objectType.toUpperCase();
        switch (normalizedType) {
            case 'TABLE':
                return `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_tables WHERE schemaname = '${schema}' AND tablename = '${name}')`;
            case 'VIEW':
                return `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_views WHERE schemaname = '${schema}' AND viewname = '${name}')`;
            case 'FUNCTION':
                return `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON p.pronamespace = n.oid WHERE n.nspname = '${schema}' AND p.proname = '${name}')`;
            case 'PROCEDURE':
                return `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_proc p JOIN pg_catalog.pg_namespace n ON p.pronamespace = n.oid WHERE n.nspname = '${schema}' AND p.proname = '${name}' AND p.prokind = 'p')`;
            case 'TRIGGER':
                return `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_trigger WHERE tgname = '${name}')`;
            default:
                return `SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON c.relnamespace = n.oid WHERE n.nspname = '${schema}' AND c.relname = '${name}')`;
        }
    }

    CreateOrReplaceSupported(objectType: string): boolean {
        const normalized = objectType.toUpperCase();
        return normalized === 'FUNCTION' || normalized === 'VIEW' || normalized === 'PROCEDURE';
    }

    FullTextSearchPredicate(column: string, searchTerm: string): string {
        return `${column} @@ plainto_tsquery('english', ${searchTerm})`;
    }

    FullTextIndexDDL(table: string, columns: string[], _catalog?: string): string {
        const colList = columns.map(c => `"${c}"`).join(', ');
        const cleanTable = table.replace(/"/g, '');
        const triggerCols = columns.map(c => `"${c}"`).join(', ');
        const lines: string[] = [];

        // Add tsvector column
        lines.push(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS __mj_fts_vector TSVECTOR;`);
        lines.push('');

        // Create GIN index on the tsvector column
        lines.push(`CREATE INDEX IF NOT EXISTS idx_fts_${cleanTable.replace(/\./g, '_')} ON ${table} USING GIN(__mj_fts_vector);`);
        lines.push('');

        // Create update trigger
        lines.push(`CREATE OR REPLACE FUNCTION ${this.extractSchema(table)}.fn_trg_fts_${this.extractName(table)}()`);
        lines.push('RETURNS TRIGGER AS $$');
        lines.push('BEGIN');
        lines.push(`    NEW.__mj_fts_vector := to_tsvector('english', ${columns.map(c => `COALESCE(NEW."${c}", '')`).join(" || ' ' || ")});`);
        lines.push('    RETURN NEW;');
        lines.push('END;');
        lines.push('$$ LANGUAGE plpgsql;');
        lines.push('');

        lines.push(`DROP TRIGGER IF EXISTS trg_fts_${this.extractName(table)} ON ${table};`);
        lines.push(`CREATE TRIGGER trg_fts_${this.extractName(table)}`);
        lines.push(`    BEFORE INSERT OR UPDATE ON ${table}`);
        lines.push(`    FOR EACH ROW EXECUTE FUNCTION ${this.extractSchema(table)}.fn_trg_fts_${this.extractName(table)}();`);

        return lines.join('\n');
    }

    get TypeMap(): DataTypeMap {
        return new PostgreSQLDataTypeMap();
    }

    StringSplitFunction(value: string, delimiter: string): string {
        return `unnest(string_to_array(${value}, ${delimiter}))`;
    }

    ProcedureCallSyntax(schema: string, name: string, params: string[]): string {
        const paramList = params.join(', ');
        const formattedSchema = this.formatSchemaRef(schema);
        return `SELECT * FROM ${formattedSchema}.${this.Writer.QuoteIdentifier(name)}(${paramList})`;
    }

    /**
     * Quotes PostgreSQL schema references when the schema name contains characters
     * that require quoting (uppercase, hyphens, spaces, quotes) or is a reserved
     * SQL keyword, while keeping simple unquoted lowercase schemas (like `__mj`
     * or `public`) in their conventional unquoted form.
     */
    private formatSchemaRef(schema: string): string {
        const SIMPLE_PG_IDENT = /^[a-z_][a-z0-9_]*$/;
        const PG_RESERVED_SCHEMAS = new Set([
            'all', 'analyse', 'analyze', 'and', 'any', 'array', 'as', 'asc', 'asymmetric',
            'both', 'case', 'cast', 'check', 'collate', 'column', 'constraint', 'create',
            'current_catalog', 'current_date', 'current_role', 'current_time', 'current_timestamp',
            'current_user', 'default', 'deferrable', 'desc', 'distinct', 'do', 'else', 'end',
            'except', 'false', 'fetch', 'for', 'foreign', 'from', 'grant', 'group', 'having',
            'in', 'initially', 'intersect', 'into', 'lateral', 'leading', 'limit', 'localtime',
            'localtimestamp', 'not', 'null', 'offset', 'on', 'only', 'or', 'order', 'placing',
            'primary', 'references', 'returning', 'select', 'session_user', 'some', 'symmetric',
            'system_user', 'table', 'then', 'to', 'trailing', 'true', 'union', 'unique', 'user',
            'using', 'variadic', 'when', 'where', 'window', 'with',
        ]);
        if (SIMPLE_PG_IDENT.test(schema) && !PG_RESERVED_SCHEMAS.has(schema)) {
            return schema;
        }
        return this.Writer.QuoteIdentifier(schema);
    }

    CreateSchemaDDL(schemaName: string): string {
        return `CREATE SCHEMA IF NOT EXISTS "${schemaName}";`;
    }

    CreateTableIfNotExistsDDL(schema: string, tableName: string, columnsDDL: string): string {
        const quotedTable = this.Writer.QuoteSchema(schema, tableName);
        return [
            `CREATE TABLE IF NOT EXISTS ${quotedTable} (`,
            columnsDDL,
            `);`,
        ].join('\n');
    }

    ConditionalBlock(condition: string, thenSQL: string, elseSQL?: string): string {
        const lines = [
            `DO $$`,
            `BEGIN`,
            `  IF ${condition} THEN`,
            `    ${thenSQL};`,
        ];
        if (elseSQL) {
            lines.push(`  ELSE`);
            lines.push(`    ${elseSQL};`);
        }
        lines.push(`  END IF;`);
        lines.push(`END $$;`);
        return lines.join('\n');
    }

    RaiseSignalSQL(message: string): string {
        return `RAISE NOTICE '${message}'`;
    }

    AddColumnClause(col: ColumnDDLOptions): string {
        const nullable = col.nullable ? 'NULL' : 'NOT NULL';
        const defaultExpr = col.defaultValue != null ? ` DEFAULT ${col.defaultValue}` : '';
        return `ADD COLUMN "${col.name}" ${col.sqlType} ${nullable}${defaultExpr}`;
    }

    AlterColumnDDL(quotedTable: string, options: AlterColumnOptions): string {
        const col = `"${options.columnName}"`;
        // PostgreSQL refuses to change a column's type when the old type cannot be
        // *implicitly* cast to the new one (e.g. text → boolean, text → integer):
        //   "column ... cannot be cast automatically to type boolean".
        // A `USING <col>::<newtype>` expression makes the conversion explicit. It is
        // valid for every type change (a no-op cast when the types already match), so
        // we always emit it. SQL Server has no such requirement (handled in its own
        // dialect), so this is PG-only.
        return (
            `ALTER TABLE ${quotedTable}\n` +
            `    ALTER COLUMN ${col} TYPE ${options.newType} USING ${col}::${options.newType},\n` +
            `    ALTER COLUMN ${col} ${options.newNullable ? 'DROP NOT NULL' : 'SET NOT NULL'};`
        );
    }

    CommentOnColumn(schema: string, table: string, column: string, comment: string): string {
        const escaped = this.EscapeComment(comment);
        return `COMMENT ON COLUMN ${this.Writer.QuoteSchema(schema, table)}.${this.Writer.QuoteIdentifier(column)} IS '${escaped}';`;
    }

    FallbackType(): string {
        return 'TEXT';
    }

    TriggerDDL(options: TriggerOptions): string {
        const events = options.events.join(' OR ');
        const forEach = options.forEach ?? 'ROW';
        const funcName = options.functionName ?? `fn_${options.triggerName}`;
        const lines: string[] = [];

        // PostgreSQL triggers require a companion function
        lines.push(`CREATE OR REPLACE FUNCTION ${options.schema}."${funcName}"()`);
        lines.push('RETURNS TRIGGER AS $$');
        lines.push('BEGIN');
        lines.push(`    ${options.body}`);
        lines.push('END;');
        lines.push('$$ LANGUAGE plpgsql;');
        lines.push('');

        lines.push(`DROP TRIGGER IF EXISTS "${options.triggerName}" ON ${options.schema}."${options.tableName}";`);
        lines.push(`CREATE TRIGGER "${options.triggerName}"`);
        lines.push(`    ${options.timing} ${events} ON ${options.schema}."${options.tableName}"`);
        lines.push(`    FOR EACH ${forEach}`);
        lines.push(`    EXECUTE FUNCTION ${options.schema}."${funcName}"();`);

        return lines.join('\n');
    }

    IndexDDL(options: IndexOptions): string {
        const unique = options.unique ? 'UNIQUE ' : '';
        const method = options.method ? ` USING ${options.method}` : '';
        const cols = options.columns.map(c => `"${c}"`).join(', ');
        let ddl = `CREATE ${unique}INDEX IF NOT EXISTS "${options.indexName}" ON ${options.schema}."${options.tableName}"${method}(${cols})`;
        if (options.where) {
            ddl += ` WHERE ${options.where}`;
        }
        return ddl;
    }

    GrantPermission(permission: string, _objectType: string, schema: string, object: string, role: string): string {
        return `GRANT ${permission} ON ${schema}."${object}" TO "${role}"`;
    }

    CommentOnObject(objectType: string, schema: string, name: string, comment: string): string {
        const escapedComment = this.EscapeComment(comment);
        const normalizedType = objectType.toUpperCase();
        return `COMMENT ON ${normalizedType} ${this.Writer.QuoteSchema(schema, name)} IS '${escapedComment}'`;
    }

    SchemaIntrospectionQueries(): SchemaIntrospectionSQL {
        return {
            listTables: `
                SELECT schemaname AS schema_name, tablename AS table_name
                FROM pg_catalog.pg_tables
                WHERE schemaname = $1
                ORDER BY tablename`,
            listColumns: `
                SELECT c.column_name, c.data_type, c.character_maximum_length AS max_length,
                       c.numeric_precision AS precision, c.numeric_scale AS scale,
                       c.is_nullable, c.column_default AS default_value,
                       CASE WHEN c.column_default LIKE '%nextval%' THEN true ELSE false END AS is_identity
                FROM information_schema.columns c
                WHERE c.table_schema = $1 AND c.table_name = $2
                ORDER BY c.ordinal_position`,
            listConstraints: `
                SELECT tc.constraint_name, tc.constraint_type, kcu.column_name
                FROM information_schema.table_constraints tc
                JOIN information_schema.key_column_usage kcu
                    ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
                WHERE tc.table_schema = $1 AND tc.table_name = $2
                ORDER BY tc.constraint_type, kcu.ordinal_position`,
            listForeignKeys: `
                SELECT
                    tc.constraint_name AS fk_name,
                    tc.table_schema AS source_schema,
                    tc.table_name AS source_table,
                    kcu.column_name AS source_column,
                    ccu.table_schema AS target_schema,
                    ccu.table_name AS target_table,
                    ccu.column_name AS target_column
                FROM information_schema.table_constraints tc
                JOIN information_schema.key_column_usage kcu
                    ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
                JOIN information_schema.constraint_column_usage ccu
                    ON tc.constraint_name = ccu.constraint_name AND tc.table_schema = ccu.table_schema
                WHERE tc.constraint_type = 'FOREIGN KEY' AND tc.table_schema = $1
                ORDER BY tc.constraint_name`,
            listIndexes: `
                SELECT
                    i.relname AS index_name,
                    ix.indisunique AS is_unique,
                    am.amname AS type_desc,
                    a.attname AS column_name,
                    false AS is_included_column
                FROM pg_catalog.pg_index ix
                JOIN pg_catalog.pg_class t ON t.oid = ix.indrelid
                JOIN pg_catalog.pg_class i ON i.oid = ix.indexrelid
                JOIN pg_catalog.pg_namespace n ON n.oid = t.relnamespace
                JOIN pg_catalog.pg_am am ON am.oid = i.relam
                JOIN pg_catalog.pg_attribute a ON a.attrelid = t.oid AND a.attnum = ANY(ix.indkey)
                WHERE n.nspname = $1 AND t.relname = $2
                ORDER BY i.relname`,
            objectExists: `
                SELECT EXISTS (
                    SELECT 1 FROM pg_catalog.pg_class c
                    JOIN pg_catalog.pg_namespace n ON c.relnamespace = n.oid
                    WHERE n.nspname = $1 AND c.relname = $2
                ) AS exists`,
        };
    }

    /**
     * PostgreSQL FK-graph query for cascade planning — reads `pg_catalog.pg_constraint`
     * (`contype = 'f'`). Returns one row per FK column (via `unnest(conkey, confkey)`, which
     * preserves column pairing/order), with `childNullable` (`NOT attnotnull`) and `colCount`
     * (`array_length(conkey, 1)`, for composite exclusion). Column aliases and semantics MATCH
     * the SQL Server variant so a single caller parses both. `relname`/`attname` preserve the
     * quoted mixed-case identifiers MJ creates on PG, so they feed straight into QuoteIdentifier.
     * Both parent + child are filtered to `schema`; the schema is embedded as a literal.
     */
    ForeignKeyGraphSQL(schema: string): string {
        const s = this.Writer.QuoteStringLiteral(schema);
        // NOTE: deliberately avoids `unnest(...) WITH ORDINALITY` / `LATERAL`. This query is executed
        // through PostgreSQLDataProvider.ExecuteSQL, whose autoQuoteIdentifiers tokenizer quotes the
        // bare uppercase word `ORDINALITY` (not in its keyword set) → `WITH "ORDINALITY"` → a syntax
        // error. Using `= any(con.conkey)` (all-lowercase, autoQuote-safe) resolves the FK column via
        // array membership instead. For SINGLE-column FKs (the only ones the planner keeps, colCount=1)
        // this yields exactly one correctly-paired row; composite FKs (colCount>1) produce a cross
        // product of rows that the caller skips wholesale by fkName — so the mispairing is irrelevant.
        return (
            'SELECT pt.relname AS "parentTable", pa.attname AS "parentRefCol", ct.relname AS "childTable", ' +
            'ca.attname AS "childCol", (NOT ca.attnotnull) AS "childNullable", con.conname AS "fkName", ' +
            'array_length(con.conkey, 1) AS "colCount" ' +
            'FROM pg_catalog.pg_constraint con ' +
            'JOIN pg_catalog.pg_class ct ON ct.oid = con.conrelid ' +
            'JOIN pg_catalog.pg_namespace cn ON cn.oid = ct.relnamespace ' +
            'JOIN pg_catalog.pg_class pt ON pt.oid = con.confrelid ' +
            'JOIN pg_catalog.pg_namespace pn ON pn.oid = pt.relnamespace ' +
            'JOIN pg_catalog.pg_attribute ca ON ca.attrelid = con.conrelid AND ca.attnum = any(con.conkey) ' +
            'JOIN pg_catalog.pg_attribute pa ON pa.attrelid = con.confrelid AND pa.attnum = any(con.confkey) ' +
            `WHERE con.contype = 'f' AND cn.nspname = ${s} AND pn.nspname = ${s} ` +
            'ORDER BY con.conname'
        );
    }

    AtomicBatchScript(statements: string[]): string {
        if (!statements || !statements.length) return '';
        const body = statements.join(';\n');
        // No session pragmas (QUOTED_IDENTIFIER/ANSI_NULLS are SQL-Server concepts) and PostgreSQL
        // already aborts the whole transaction on any error, so plain BEGIN … COMMIT is all-or-nothing.
        return `BEGIN;\n${body};\nCOMMIT;`;
    }

    ResolveAbstractType(options: ResolveTypeOptions): string {
        switch (options.type) {
            case 'string':
                return this.resolveStringType(options.maxLength);
            case 'text':
                return 'TEXT';
            case 'integer':
                return 'INTEGER';
            case 'bigint':
                return 'BIGINT';
            case 'decimal':
                return `NUMERIC(${options.precision ?? 18},${options.scale ?? 2})`;
            case 'boolean':
                return 'BOOLEAN';
            case 'datetime':
                return 'TIMESTAMPTZ';
            case 'date':
                return 'DATE';
            case 'uuid':
                return 'UUID';
            case 'json':
                return 'JSONB';
            case 'float':
                return 'DOUBLE PRECISION';
            case 'time':
                return 'TIME';
            default:
                return this.FallbackType();
        }
    }

    private resolveStringType(maxLength?: number): string {
        if (maxLength != null && maxLength > 0) {
            if (maxLength > MAX_VARCHAR_LENGTH) return 'TEXT';
            return `VARCHAR(${maxLength})`;
        }
        return 'VARCHAR(255)';
    }

    private extractSchema(qualifiedName: string): string {
        const dotIndex = qualifiedName.indexOf('.');
        if (dotIndex === -1) return 'public';
        return qualifiedName.substring(0, dotIndex).replace(/"/g, '');
    }

    private extractName(qualifiedName: string): string {
        const dotIndex = qualifiedName.indexOf('.');
        if (dotIndex === -1) return qualifiedName.replace(/"/g, '');
        return qualifiedName.substring(dotIndex + 1).replace(/"/g, '');
    }
}
