import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import { LexSQL, SignificantTokens } from './sqlLexer.js';
import type { SQLLexToken } from './sqlLexer.js';

const HEX_4_REGEX = /^[0-9a-fA-F]{4}$/;
const HEX_6_REGEX = /^[0-9a-fA-F]{6}$/;
const HEX_8_REGEX = /^[0-9a-fA-F]{8}$/;
const DOLLAR_STRING_REGEX = /^\$([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)?\$([\s\S]*)\$\1\$$/;
const PG_FORBIDDEN_UESCAPE_CHAR_REGEX = /^[0-9a-fA-F+'"\s]$/;
const MAX_UNICODE_CODE_POINT = 0x10ffff; // Unicode maximum scalar code point (RFC 3629)

/**
 * The functions `sql` calls that the dialect forbids in caller-supplied SQL
 * ({@link SQLParserDialect.CallerSQLForbiddenFunctions}), lower case, each once, in the order they
 * first appear. A call is a name, bare, quoted, PostgreSQL Unicode-escaped (`U&"..." [UESCAPE 'x']`),
 * or schema-qualified, directly followed by `(`. A name inside a string literal or a comment is not a call.
 */
export function FindForbiddenFunctionCalls(sql: string, dialect: SQLParserDialect): string[] {
    const patterns = dialect.CallerSQLForbiddenFunctions;
    if (patterns.length === 0) return [];
    const tokens = SignificantTokens(LexSQL(sql, dialect));
    const found = new Set<string>();
    tokens.forEach((_token, i) => {
        const candidates = extractCallNameCandidates(sql, tokens, i);
        for (const candidate of candidates) {
            const name = candidate.toLowerCase();
            if (!found.has(name) && patterns.some(pattern => matches(name, pattern))) {
                found.add(name);
            }
        }
    });
    return [...found];
}

function extractCallNameCandidates(sql: string, tokens: readonly SQLLexToken[], index: number): string[] {
    const token = tokens[index];
    const next = tokens[index + 1];
    if (token.Kind === 'word' && next?.Kind === 'open') {
        return [token.Text];
    }
    if (token.Kind !== 'identifier') {
        return [];
    }
    if (isPostgreSQLUnicodeIdentifierPrefix(tokens, index)) {
        const raw = unquote(token.Text);
        const uescape = readOptionalUescapeClause(sql, tokens, index + 1);
        if (tokens[uescape.NextIndex]?.Kind !== 'open') {
            return [];
        }
        if (uescape.EscapeChar !== null) {
            return [decodeUnicodeEscapes(raw, uescape.EscapeChar)];
        }
        // Fail-closed backstop: if a UESCAPE literal form could not be reduced to 1 char, test
        // every valid PG UESCAPE character present in `raw` so no forbidden function can slip past.
        return decodeWithAllCandidateEscapes(raw);
    }
    if (next?.Kind !== 'open') {
        return [];
    }
    return [unquote(token.Text)];
}

/** True when `tokens[index]` (`"..."`) is preceded by adjacent PostgreSQL `U&` tokens. */
function isPostgreSQLUnicodeIdentifierPrefix(tokens: readonly SQLLexToken[], index: number): boolean {
    if (index < 2) return false;
    const prefixWord = tokens[index - 2];
    const amp = tokens[index - 1];
    const ident = tokens[index];
    return (
        prefixWord.Kind === 'word' &&
        prefixWord.Text.toUpperCase() === 'U' &&
        amp.Text === '&' &&
        amp.Start === prefixWord.End &&
        ident.Start === amp.End &&
        ident.Text.startsWith('"')
    );
}

/**
 * Parses optional `UESCAPE <SCONST>` immediately after a PostgreSQL `U&"..."` identifier.
 * Handles `'...'`, `N'...'`, `E'...'` (C-style escapes), dollar-quoted strings (`$$...$$`,
 * `$tag$...$tag$`), and SQL-standard newline-continued string literals (`'...' \n '...'`).
 */
function readOptionalUescapeClause(
    sql: string,
    tokens: readonly SQLLexToken[],
    startIndex: number
): { EscapeChar: string | null; NextIndex: number } {
    const maybeKw = tokens[startIndex];
    if (maybeKw?.Kind !== 'word' || maybeKw.Text.toUpperCase() !== 'UESCAPE') {
        return { EscapeChar: '\\', NextIndex: startIndex };
    }
    const firstLit = tokens[startIndex + 1];
    if (firstLit?.Kind !== 'string') {
        return { EscapeChar: null, NextIndex: startIndex + 1 };
    }

    let cursor = startIndex + 1;
    let combined = decodePostgreSQLStringToken(firstLit.Text);
    while (cursor + 1 < tokens.length && tokens[cursor + 1].Kind === 'string') {
        const gap = sql.slice(tokens[cursor].End, tokens[cursor + 1].Start);
        if (!gap.includes('\n') && !gap.includes('\r')) {
            break;
        }
        cursor++;
        const nextDecoded = decodePostgreSQLStringToken(tokens[cursor].Text);
        combined = combined !== null && nextDecoded !== null ? combined + nextDecoded : null;
    }

    const escapeChar = combined !== null && combined.length === 1 ? combined : null;
    return { EscapeChar: escapeChar, NextIndex: cursor + 1 };
}

function decodePostgreSQLStringToken(text: string): string | null {
    const dollarMatch = DOLLAR_STRING_REGEX.exec(text);
    if (dollarMatch) {
        return dollarMatch[2];
    }
    if ((text.startsWith("E'") || text.startsWith("e'")) && text.endsWith("'") && text.length >= 3) {
        return decodeEscapeString(text.slice(2, -1));
    }
    if ((text.startsWith("N'") || text.startsWith("n'")) && text.endsWith("'") && text.length >= 3) {
        return text.slice(2, -1).replace(/''/g, "'");
    }
    if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
        return text.slice(1, -1).replace(/''/g, "'");
    }
    return null;
}

/** Decodes PostgreSQL `E'...'` C-style escape sequences. */
function decodeEscapeString(raw: string): string {
    let out = '';
    let i = 0;
    while (i < raw.length) {
        if (raw[i] === "'" && raw[i + 1] === "'") {
            out += "'";
            i += 2;
            continue;
        }
        if (raw[i] !== '\\' || i + 1 >= raw.length) {
            out += raw[i];
            i++;
            continue;
        }
        const next = raw[i + 1];
        switch (next) {
            case 'b': out += '\b'; i += 2; continue;
            case 'f': out += '\f'; i += 2; continue;
            case 'n': out += '\n'; i += 2; continue;
            case 'r': out += '\r'; i += 2; continue;
            case 't': out += '\t'; i += 2; continue;
            case '\\': out += '\\'; i += 2; continue;
            case "'": out += "'"; i += 2; continue;
            case 'x': {
                const hexMatch = /^[0-9a-fA-F]{1,2}/.exec(raw.slice(i + 2));
                if (hexMatch) {
                    out += String.fromCharCode(parseInt(hexMatch[0], 16));
                    i += 2 + hexMatch[0].length;
                    continue;
                }
                break;
            }
            case 'u': {
                const hex4 = raw.slice(i + 2, i + 6);
                if (HEX_4_REGEX.test(hex4)) {
                    out += String.fromCharCode(parseInt(hex4, 16));
                    i += 6;
                    continue;
                }
                break;
            }
            case 'U': {
                const hex8 = raw.slice(i + 2, i + 10);
                if (HEX_8_REGEX.test(hex8)) {
                    const cp = parseInt(hex8, 16);
                    if (cp <= MAX_UNICODE_CODE_POINT) {
                        out += String.fromCodePoint(cp);
                        i += 10;
                        continue;
                    }
                }
                break;
            }
            default: {
                const octMatch = /^[0-7]{1,3}/.exec(raw.slice(i + 1));
                if (octMatch) {
                    out += String.fromCharCode(parseInt(octMatch[0], 8) & 0xff);
                    i += 1 + octMatch[0].length;
                    continue;
                }
                break;
            }
        }
        out += next;
        i += 2;
    }
    return out;
}

function decodeWithAllCandidateEscapes(raw: string): string[] {
    const tried = new Set<string>(['\\']);
    const results = [decodeUnicodeEscapes(raw, '\\')];
    for (const ch of raw) {
        if (!tried.has(ch) && !PG_FORBIDDEN_UESCAPE_CHAR_REGEX.test(ch)) {
            tried.add(ch);
            results.push(decodeUnicodeEscapes(raw, ch));
        }
    }
    return results;
}

/** Decodes PostgreSQL `U&"..."` Unicode escape sequences (`\XXXX`, `\+XXXXXX`, and doubled escape). */
function decodeUnicodeEscapes(raw: string, escapeChar: string): string {
    let out = '';
    let i = 0;
    while (i < raw.length) {
        if (raw[i] === escapeChar) {
            if (raw[i + 1] === escapeChar) {
                out += escapeChar;
                i += 2;
                continue;
            }
            if (raw[i + 1] === '+') {
                const hex6 = raw.slice(i + 2, i + 8);
                if (HEX_6_REGEX.test(hex6)) {
                    const cp = parseInt(hex6, 16);
                    if (cp <= MAX_UNICODE_CODE_POINT) {
                        out += String.fromCodePoint(cp);
                        i += 8;
                        continue;
                    }
                }
            }
            const hex4 = raw.slice(i + 1, i + 5);
            if (HEX_4_REGEX.test(hex4)) {
                out += String.fromCharCode(parseInt(hex4, 16));
                i += 5;
                continue;
            }
        }
        out += raw[i];
        i++;
    }
    return out;
}

/** A name without its identifier quotes (`[x]`, `"x"`, `` `x` ``), with doubled quotes undone. */
function unquote(text: string): string {
    const open = text[0];
    const close = open === '[' ? ']' : open;
    if ((open === '[' || open === '"' || open === '`') && text.endsWith(close) && text.length >= 2) {
        return text.slice(1, -1).split(close + close).join(close);
    }
    return text;
}

/** Whether `name` matches `pattern`: equal, or starting with it when it ends in `*`. */
function matches(name: string, pattern: string): boolean {
    return pattern.endsWith('*') ? name.startsWith(pattern.slice(0, -1)) : name === pattern;
}

/**
 * Finds references in caller-supplied SQL to database objects that bypass Row-Level Security
 * enforcement:
 * 1. Any `*_Unfiltered` view wrapper (always forbidden in caller SQL on every dialect).
 * 2. Any base table belonging to an RLS-protected entity listed in `protectedBaseTables`
 *    (normalized lowercased `table` and/or `schema.table` entries), when referenced as a
 *    table/view source (`FROM`, `JOIN`, `APPLY`, or comma-separated `FROM` list).
 *
 * Works purely from tokens (including PostgreSQL `U&"..."` Unicode-escaped identifiers) so
 * T-SQL/PostgreSQL syntax quirks cannot bypass the check via parser fallback.
 */
/**
 * Checks whether any lexed token is an unterminated string literal, block comment,
 * dollar-quoted string, or quoted identifier so callers fail closed instead of letting
 * swallowed tail SQL slip past token inspection.
 */
function hasUnterminatedLexToken(allTokens: readonly SQLLexToken[]): boolean {
    for (const tok of allTokens) {
        if (tok.Kind === 'comment' && tok.Text.startsWith('/*')) {
            if (tok.Text.length < 4 || !tok.Text.endsWith('*/')) {
                return true;
            }
        } else if (tok.Kind === 'string') {
            const text = tok.Text;
            if (text.startsWith('$')) {
                const tagMatch = /^\$[A-Za-z0-9_]*\$/.exec(text);
                if (!tagMatch || text.length < tagMatch[0].length * 2 || !text.endsWith(tagMatch[0])) {
                    return true;
                }
            } else {
                const firstQuote = text.indexOf("'");
                if (firstQuote < 0 || firstQuote === text.length - 1 || !text.endsWith("'")) {
                    return true;
                }
                // Check for E'...' with trailing escaped quote (odd number of backslashes before final `'`)
                const prefix = text.slice(0, firstQuote).toUpperCase();
                if (prefix === 'E') {
                    let backslashes = 0;
                    for (let k = text.length - 2; k > firstQuote && text[k] === '\\'; k--) {
                        backslashes++;
                    }
                    if (backslashes % 2 === 1) {
                        return true;
                    }
                }
            }
        } else if (tok.Kind === 'identifier') {
            const text = tok.Text;
            if (text.startsWith('[') && (text.length < 2 || !text.endsWith(']'))) {
                return true;
            }
            if (text.startsWith('"') && (text.length < 2 || !text.endsWith('"'))) {
                return true;
            }
        }
    }
    return false;
}

export function FindForbiddenRLSObjectReferences(
    sql: string,
    dialect: SQLParserDialect,
    protectedBaseTables?: ReadonlySet<string>
): string[] {
    const allTokens = LexSQL(sql, dialect);
    if (hasUnterminatedLexToken(allTokens)) {
        return ['<unterminated SQL literal or comment>'];
    }
    const tokens = SignificantTokens(allTokens);
    const found = new Set<string>();

    const extractIdentifierCandidates = (index: number): { Names: string[]; NextIndex: number } => {
        const token = tokens[index];
        if (!token) return { Names: [], NextIndex: index + 1 };
        if (token.Kind === 'word') {
            return { Names: [token.Text], NextIndex: index + 1 };
        }
        if (token.Kind === 'identifier') {
            if (isPostgreSQLUnicodeIdentifierPrefix(tokens, index)) {
                const raw = unquote(token.Text);
                const uescape = readOptionalUescapeClause(sql, tokens, index + 1);
                const names = (uescape.EscapeChar !== null
                    ? [decodeUnicodeEscapes(raw, uescape.EscapeChar)]
                    : decodeWithAllCandidateEscapes(raw)
                ).map(n => n.trimEnd());
                return { Names: names, NextIndex: uescape.NextIndex };
            }
            // Trim trailing spaces on delimited identifiers: SQL Server ignores trailing blanks
            // in bracket/quoted names (e.g. `[Conversation ]` resolves to `[Conversation]`).
            return { Names: [unquote(token.Text).trimEnd()], NextIndex: index + 1 };
        }
        return { Names: [], NextIndex: index + 1 };
    };

    // Only genuine FROM-clause exit keywords clear `fromClauseStack`. Do NOT include `ON`, `USING`,
    // `WITH` (table hints like `WITH (NOLOCK)`), or `FOR` (`FOR SYSTEM_TIME`), because comma-joined
    // tables after them (`FROM vwA JOIN vwB ON ..., Conversation c`) are still inside `FROM`.
    const FROM_EXIT_KEYWORDS = new Set([
        'WHERE', 'GROUP', 'HAVING', 'ORDER', 'UNION', 'EXCEPT', 'INTERSECT',
        'LIMIT', 'OFFSET', 'FETCH', 'SELECT', 'SET', 'VALUES',
    ]);
    const RELATION_CLAUSE_KEYWORDS = new Set(['FROM', 'JOIN', 'APPLY', 'INTO', 'UPDATE', 'TABLE', 'USING']);
    const TRANSPARENT_RELATION_MODIFIERS = new Set(['ONLY', 'LATERAL']);
    // Scalar SQL functions that legally contain a non-relation `FROM` keyword inside their parens:
    // `EXTRACT(YEAR FROM Role)`, `TRIM(BOTH ' ' FROM Task)`, `SUBSTRING(Action FROM 1 FOR 3)`, `OVERLAY(...)`.
    const EXPRESSION_FROM_FUNCTIONS = new Set(['EXTRACT', 'TRIM', 'SUBSTRING', 'OVERLAY']);

    // Track per-paren-depth whether we are in a FROM/JOIN table-source context, and whether the
    // enclosing `(` belongs to one of `EXPRESSION_FROM_FUNCTIONS`.
    // A `(` immediately after FROM/JOIN/APPLY or `,` in a FROM clause opens either a
    // parenthesized join group `FROM ("Conversation" c JOIN ...)` or a subquery `FROM (SELECT ...)`.
    // Pushing `true` on relation-clause `(` and letting `SELECT`/`VALUES` flip it to `false`
    // handles both cleanly.
    const fromClauseStack: boolean[] = [false];
    const parenIsRelationGroupStack: boolean[] = [false];
    const parenFunctionStack: Array<string | null> = [null];
    // Token indices of genuine relation-clause `FROM` keywords (excludes `IS [NOT] DISTINCT FROM`
    // and `FROM` inside `EXTRACT(...)` / `TRIM(...)` / `SUBSTRING(...)` / `OVERLAY(...)`).
    const relationFromIndices = new Set<number>();

    const isRelationClauseStart = (index: number): boolean => {
        let cursor = index - 1;
        while (cursor >= 0) {
            const prev = tokens[cursor];
            if (prev.Kind === 'word' && TRANSPARENT_RELATION_MODIFIERS.has(prev.Text.toUpperCase())) {
                cursor--;
                continue;
            }
            if (prev.Kind === 'open') {
                // Parenthesized join group: `FROM ("Conversation" c JOIN ...)` -> look before `(`
                cursor--;
                continue;
            }
            if (prev.Kind === 'word' && RELATION_CLAUSE_KEYWORDS.has(prev.Text.toUpperCase())) {
                const prevUpper = prev.Text.toUpperCase();
                if (prevUpper === 'FROM' && !relationFromIndices.has(cursor)) {
                    return false;
                }
                // Distinguish `JOIN vwB USING (col)` (column list) from `MERGE ... USING Table` (table source):
                // in `USING (col)`, the token right after `USING` is `(` followed by column names, whereas
                // `MERGE ... USING Table` has a relation name (or `(` containing a subquery/join).
                return true;
            }
            if (prev.Kind === 'comma' && fromClauseStack[fromClauseStack.length - 1]) {
                return true;
            }
            return false;
        }
        return false;
    };

    const readIdentifierPartAt = (pos: number): { Names: string[]; NextIndex: number } | null => {
        let idx = pos;
        if (
            tokens[idx]?.Kind === 'word' &&
            tokens[idx].Text.toUpperCase() === 'U' &&
            tokens[idx + 1]?.Text === '&' &&
            tokens[idx + 2]?.Kind === 'identifier'
        ) {
            idx += 2;
        }
        const t = tokens[idx];
        if (!t || (t.Kind !== 'word' && t.Kind !== 'identifier')) {
            return null;
        }
        const extracted = extractIdentifierCandidates(idx);
        return extracted.Names.length > 0 ? extracted : null;
    };

    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (tok.Kind === 'open') {
            const prevWord = tokens[i - 1]?.Kind === 'word' ? tokens[i - 1].Text.toUpperCase() : '';
            // `JOIN vwB USING (ID)` opens a column list, NOT a relation group; `FROM (tbl JOIN ...)` opens a relation group.
            const opensRelationGroup = prevWord !== 'USING' && isRelationClauseStart(i);
            fromClauseStack.push(opensRelationGroup);
            parenIsRelationGroupStack.push(opensRelationGroup);
            parenFunctionStack.push(EXPRESSION_FROM_FUNCTIONS.has(prevWord) ? prevWord : null);
            continue;
        }
        if (tok.Kind === 'close') {
            if (fromClauseStack.length > 1) {
                fromClauseStack.pop();
                parenIsRelationGroupStack.pop();
                parenFunctionStack.pop();
            }
            continue;
        }
        if (tok.Kind === 'word') {
            const upper = tok.Text.toUpperCase();
            if (upper === 'FROM') {
                const prevWord = tokens[i - 1]?.Kind === 'word' ? tokens[i - 1].Text.toUpperCase() : '';
                const inExprFromFn = parenFunctionStack[parenFunctionStack.length - 1] !== null;
                if (prevWord !== 'DISTINCT' && !inExprFromFn) {
                    relationFromIndices.add(i);
                    fromClauseStack[fromClauseStack.length - 1] = true;
                }
                continue;
            }
            if (FROM_EXIT_KEYWORDS.has(upper)) {
                fromClauseStack[fromClauseStack.length - 1] = false;
                continue;
            }
            if (upper === 'WITH') {
                // Top-level CTE `WITH cte AS (...)` is outside FROM, while `FROM vwA WITH (NOLOCK), Conversation`
                // stays inside FROM! Only clear when NOT already inside a FROM clause.
                if (!fromClauseStack[fromClauseStack.length - 1]) {
                    fromClauseStack[fromClauseStack.length - 1] = false;
                }
                continue;
            }
            if (RELATION_CLAUSE_KEYWORDS.has(upper) || TRANSPARENT_RELATION_MODIFIERS.has(upper)) {
                continue;
            }
        }
        // Skip the `U` and `&` prefix of `U&"..."` so we inspect the identifier token itself.
        if (tok.Kind === 'word' && tok.Text.toUpperCase() === 'U' && tokens[i + 1]?.Text === '&' && tokens[i + 2]?.Kind === 'identifier') {
            continue;
        }

        // Start a dot-separated identifier chain at either:
        //  (a) a word/identifier token not preceded by `.`, or
        //  (b) a leading `.` at a relation-clause position (e.g. T-SQL `FROM ..[Conversation]`).
        const isLeadingDotChain = tok.Kind === 'dot' && isRelationClauseStart(i);
        if (!isLeadingDotChain && tok.Kind !== 'word' && tok.Kind !== 'identifier') {
            continue;
        }

        const startIdx = isLeadingDotChain ? i : (isPostgreSQLUnicodeIdentifierPrefix(tokens, i) ? i - 2 : i);
        if (!isLeadingDotChain && tokens[startIdx - 1]?.Kind === 'dot') {
            continue;
        }

        // Parse the full dot-separated chain (1-part, 2-part `schema.obj`, 3-part `db.schema.obj`,
        // T-SQL omitted-schema `db..obj` / `..obj`, or 4-part `srv.db.schema.obj`).
        const segments: string[][] = [];
        let cursor = i;
        if (isLeadingDotChain) {
            segments.push([]);
            while (tokens[cursor]?.Kind === 'dot') {
                cursor++;
                const part = readIdentifierPartAt(cursor);
                if (part) {
                    segments.push(part.Names);
                    cursor = part.NextIndex;
                } else {
                    segments.push([]);
                }
            }
        } else {
            const first = extractIdentifierCandidates(i);
            if (first.Names.length === 0) continue;
            segments.push(first.Names);
            cursor = first.NextIndex;
            while (tokens[cursor]?.Kind === 'dot') {
                cursor++;
                const part = readIdentifierPartAt(cursor);
                if (part) {
                    segments.push(part.Names);
                    cursor = part.NextIndex;
                } else {
                    segments.push([]);
                }
            }
        }

        const chainEnd = cursor;
        const isFunctionCall = tokens[chainEnd]?.Kind === 'open';
        // Check whether this identifier sits inside a `USING (col1, col2)` join column list (not a table).
        const inUsingColumnList =
            !fromClauseStack[fromClauseStack.length - 1] &&
            tokens[startIdx - 1]?.Kind === 'open' &&
            tokens[startIdx - 2]?.Kind === 'word' &&
            tokens[startIdx - 2].Text.toUpperCase() === 'USING';
        const isTablePosition = !inUsingColumnList && isRelationClauseStart(startIdx);

        // Rule 1: ANY identifier segment ending in `_unfiltered` is unconditionally forbidden
        // anywhere in caller SQL (table ref, qualified ref, subquery, etc.).
        for (let segIdx = 0; segIdx < segments.length; segIdx++) {
            for (const name of segments[segIdx]) {
                if (name.toLowerCase().endsWith('_unfiltered')) {
                    const prevSeg = segIdx > 0 ? segments[segIdx - 1] : [];
                    if (prevSeg.length > 0) {
                        for (const s of prevSeg) {
                            found.add(`${s}.${name}`);
                        }
                    } else {
                        found.add(name);
                    }
                }
            }
        }

        // Rule 2: Protected base table check.
        // Note: at `isTablePosition`, NEVER skip on `isFunctionCall` (`(` after table name), because
        // SQL Server allows table hints without `WITH` (e.g. `FROM __mj.Conversation (NOLOCK)`).
        if (protectedBaseTables && protectedBaseTables.size > 0) {
            const lastNames = segments[segments.length - 1] ?? [];
            const prevNames = segments.length >= 2 ? (segments[segments.length - 2] ?? []) : [];

            if (isTablePosition) {
                for (const t of lastNames) {
                    const tLower = t.toLowerCase();
                    let matchedQualified = false;
                    for (const s of prevNames) {
                        const qual = `${s.toLowerCase()}.${tLower}`;
                        if (protectedBaseTables.has(qual)) {
                            found.add(`${s}.${t}`);
                            matchedQualified = true;
                        }
                    }
                    if (!matchedQualified && protectedBaseTables.has(tLower)) {
                        if (prevNames.length > 0) {
                            for (const s of prevNames) {
                                found.add(`${s}.${t}`);
                            }
                        } else {
                            found.add(t);
                        }
                    }
                }
            } else if (!isFunctionCall && segments.length === 2 && prevNames.length > 0 && lastNames.length > 0) {
                // Outside FROM/JOIN (e.g. qualified reference), only flag exact `schema.BaseTable`
                // pairs — never flag 3-part `schema.view.Column` (e.g. `[__mj].[vwComments].[Comment]`).
                for (const s of prevNames) {
                    for (const t of lastNames) {
                        const qual = `${s.toLowerCase()}.${t.toLowerCase()}`;
                        if (protectedBaseTables.has(qual)) {
                            found.add(`${s}.${t}`);
                        }
                    }
                }
            }
        }

        // Advance past the entire dot-separated chain we just processed.
        if (chainEnd - 1 > i) {
            i = chainEnd - 1;
        }
    }

    return [...found];
}
