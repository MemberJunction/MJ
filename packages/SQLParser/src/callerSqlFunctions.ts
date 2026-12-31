import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import { LexSQL, SignificantTokens } from './sqlLexer.js';
import type { SQLLexToken } from './sqlLexer.js';

const HEX_4_REGEX = /^[0-9a-fA-F]{4}$/;
const HEX_6_REGEX = /^[0-9a-fA-F]{6}$/;
const HEX_8_REGEX = /^[0-9a-fA-F]{8}$/;
const HEX_1_2_REGEX = /^[0-9a-fA-F]{1,2}/;
const OCTAL_1_3_REGEX = /^[0-7]{1,3}/;
const DOLLAR_STRING_REGEX = /^\$([A-Za-z_\x80-\xff][A-Za-z0-9_\x80-\xff]*)?\$([\s\S]*)\$\1\$$/;
const PG_FORBIDDEN_UESCAPE_CHAR_REGEX = /^[0-9a-fA-F+'"\s]$/;
const MAX_UNICODE_CODE_POINT = 0x10ffff; // Unicode maximum scalar code point (RFC 3629)
const UNTERMINATED_SQL_RESULT = '<unterminated SQL literal or comment>';

const SIMPLE_PG_ESCAPES: Readonly<Record<string, string>> = {
    b: '\b',
    f: '\f',
    n: '\n',
    r: '\r',
    t: '\t',
    '\\': '\\',
    "'": "'",
};

// Only genuine FROM-clause exit keywords clear `FromClauseStack`. Do NOT include `ON`, `USING`,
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

interface DecodedTextStep {
    Text: string;
    NextIndex: number;
}

interface IdentifierCandidates {
    Names: string[];
    NextIndex: number;
}

interface DotIdentifierChain {
    Segments: string[][];
    StartIndex: number;
    EndIndex: number;
}

interface RlsScanState {
    readonly Sql: string;
    readonly Tokens: readonly SQLLexToken[];
    readonly FromClauseStack: boolean[];
    readonly ParenFunctionStack: Array<string | null>;
    readonly RelationFromIndices: Set<number>;
    readonly Found: Set<string>;
}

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
    for (let i = 0; i < tokens.length; i++) {
        recordMatchingCallNames(extractCallNameCandidates(sql, tokens, i), patterns, found);
    }
    return [...found];
}

function recordMatchingCallNames(
    candidates: readonly string[],
    patterns: readonly string[],
    found: Set<string>,
): void {
    for (const candidate of candidates) {
        const name = candidate.toLowerCase();
        if (!found.has(name) && matchesAnyPattern(name, patterns)) {
            found.add(name);
        }
    }
}

function matchesAnyPattern(name: string, patterns: readonly string[]): boolean {
    for (const pattern of patterns) {
        if (matches(name, pattern)) return true;
    }
    return false;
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
        const decoded = decodePostgreSQLUnicodeIdentifier(sql, tokens, index);
        return tokens[decoded.NextIndex]?.Kind === 'open' ? decoded.Names : [];
    }
    return next?.Kind === 'open' ? [unquote(token.Text)] : [];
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

/** True when `tokens[pos]` starts a `U` `&` `<identifier>` sequence. */
function isPostgreSQLUnicodePrefixStart(tokens: readonly SQLLexToken[], pos: number): boolean {
    const tok = tokens[pos];
    return (
        tok?.Kind === 'word' &&
        tok.Text.toUpperCase() === 'U' &&
        tokens[pos + 1]?.Text === '&' &&
        tokens[pos + 2]?.Kind === 'identifier'
    );
}

function decodePostgreSQLUnicodeIdentifier(
    sql: string,
    tokens: readonly SQLLexToken[],
    index: number,
): IdentifierCandidates {
    const raw = unquote(tokens[index].Text);
    const uescape = readOptionalUescapeClause(sql, tokens, index + 1);
    if (uescape.EscapeChar !== null) {
        return { Names: [decodeUnicodeEscapes(raw, uescape.EscapeChar)], NextIndex: uescape.NextIndex };
    }
    // Fail-closed backstop: if a UESCAPE literal form could not be reduced to 1 char, test
    // every valid PG UESCAPE character present in `raw` so no forbidden function can slip past.
    return { Names: decodeWithAllCandidateEscapes(raw), NextIndex: uescape.NextIndex };
}

/**
 * Parses optional `UESCAPE <SCONST>` immediately after a PostgreSQL `U&"..."` identifier.
 * Handles `'...'`, `N'...'`, `E'...'` (C-style escapes), dollar-quoted strings (`$$...$$`,
 * `$tag$...$tag$`), and SQL-standard newline-continued string literals (`'...' \n '...'`).
 */
function readOptionalUescapeClause(
    sql: string,
    tokens: readonly SQLLexToken[],
    startIndex: number,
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
        combined = concatDecodedStrings(combined, decodePostgreSQLStringToken(tokens[cursor].Text));
    }

    const escapeChar = combined !== null && combined.length === 1 ? combined : null;
    return { EscapeChar: escapeChar, NextIndex: cursor + 1 };
}

function concatDecodedStrings(left: string | null, right: string | null): string | null {
    return left !== null && right !== null ? left + right : null;
}

function decodePostgreSQLStringToken(text: string): string | null {
    const dollarMatch = DOLLAR_STRING_REGEX.exec(text);
    if (dollarMatch) {
        return dollarMatch[2];
    }
    if (!text.endsWith("'")) {
        return null;
    }
    const upper2 = text.slice(0, 2).toUpperCase();
    if (upper2 === "E'" && text.length >= 3) {
        return decodeEscapeString(text.slice(2, -1));
    }
    if (upper2 === "N'" && text.length >= 3) {
        return text.slice(2, -1).replace(/''/g, "'");
    }
    if (text.startsWith("'") && text.length >= 2) {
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
            out += raw[i++];
            continue;
        }
        const step = readPgEscapeSequence(raw, i);
        out += step.Text;
        i = step.NextIndex;
    }
    return out;
}

function readPgEscapeSequence(raw: string, slashIndex: number): DecodedTextStep {
    const next = raw[slashIndex + 1];
    const simple = SIMPLE_PG_ESCAPES[next];
    if (simple !== undefined) {
        return { Text: simple, NextIndex: slashIndex + 2 };
    }
    if (next === 'x') {
        const hex = decodeVariableRadixEscape(raw, slashIndex + 2, HEX_1_2_REGEX, 16);
        if (hex) return hex;
    }
    if (next === 'u' || next === 'U') {
        const unicode = decodeFixedHexEscape(raw, slashIndex + 2, next === 'u');
        if (unicode) return unicode;
    }
    const octal = decodeVariableRadixEscape(raw, slashIndex + 1, OCTAL_1_3_REGEX, 8);
    if (octal) return octal;
    return { Text: next, NextIndex: slashIndex + 2 };
}

function decodeVariableRadixEscape(
    raw: string,
    start: number,
    regex: RegExp,
    radix: number,
): DecodedTextStep | null {
    const match = regex.exec(raw.slice(start));
    if (!match) return null;
    const code = parseInt(match[0], radix);
    const charCode = radix === 8 ? code & 0xff : code;
    return { Text: String.fromCharCode(charCode), NextIndex: start + match[0].length };
}

function decodeFixedHexEscape(raw: string, hexStart: number, isShort: boolean): DecodedTextStep | null {
    const hexLen = isShort ? 4 : 8;
    const hex = raw.slice(hexStart, hexStart + hexLen);
    const regex = isShort ? HEX_4_REGEX : HEX_8_REGEX;
    if (!regex.test(hex)) {
        return null;
    }
    const cp = parseInt(hex, 16);
    if (cp > MAX_UNICODE_CODE_POINT) {
        return null;
    }
    return { Text: String.fromCodePoint(cp), NextIndex: hexStart + hexLen };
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
        if (raw[i] !== escapeChar) {
            out += raw[i++];
            continue;
        }
        const step = readUnicodeEscapeAt(raw, i, escapeChar);
        out += step.Text;
        i = step.NextIndex;
    }
    return out;
}

function readUnicodeEscapeAt(raw: string, escapePos: number, escapeChar: string): DecodedTextStep {
    if (raw[escapePos + 1] === escapeChar) {
        return { Text: escapeChar, NextIndex: escapePos + 2 };
    }
    if (raw[escapePos + 1] === '+') {
        const hex6 = raw.slice(escapePos + 2, escapePos + 8);
        const cp = HEX_6_REGEX.test(hex6) ? parseInt(hex6, 16) : -1;
        if (cp >= 0 && cp <= MAX_UNICODE_CODE_POINT) {
            return { Text: String.fromCodePoint(cp), NextIndex: escapePos + 8 };
        }
    }
    const hex4 = raw.slice(escapePos + 1, escapePos + 5);
    if (HEX_4_REGEX.test(hex4)) {
        return { Text: String.fromCharCode(parseInt(hex4, 16)), NextIndex: escapePos + 5 };
    }
    return { Text: escapeChar, NextIndex: escapePos + 1 };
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
 * Checks whether any lexed token is an unterminated string literal, block comment,
 * dollar-quoted string, or quoted identifier so callers fail closed instead of letting
 * swallowed tail SQL slip past token inspection.
 */
function hasUnterminatedLexToken(allTokens: readonly SQLLexToken[]): boolean {
    return allTokens.some(isUnterminatedToken);
}

function isUnterminatedToken(tok: SQLLexToken): boolean {
    if (tok.Kind === 'comment') {
        return tok.Text.startsWith('/*') && (tok.Text.length < 4 || !tok.Text.endsWith('*/'));
    }
    if (tok.Kind === 'string') {
        return isUnterminatedStringToken(tok.Text);
    }
    if (tok.Kind === 'identifier') {
        return isUnterminatedIdentifierToken(tok.Text);
    }
    return false;
}

function isUnterminatedStringToken(text: string): boolean {
    if (text.startsWith('$')) {
        const tagMatch = /^\$[A-Za-z0-9_]*\$/.exec(text);
        return !tagMatch || text.length < tagMatch[0].length * 2 || !text.endsWith(tagMatch[0]);
    }
    const firstQuote = text.indexOf("'");
    if (firstQuote < 0 || firstQuote === text.length - 1 || !text.endsWith("'")) {
        return true;
    }
    if (text.slice(0, firstQuote).toUpperCase() !== 'E') {
        return false;
    }
    let backslashes = 0;
    for (let k = text.length - 2; k > firstQuote && text[k] === '\\'; k--) {
        backslashes++;
    }
    return backslashes % 2 === 1;
}

function isUnterminatedIdentifierToken(text: string): boolean {
    if (text.startsWith('[')) {
        return text.length < 2 || !text.endsWith(']');
    }
    if (text.startsWith('"')) {
        return text.length < 2 || !text.endsWith('"');
    }
    return false;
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
export function FindForbiddenRLSObjectReferences(
    sql: string,
    dialect: SQLParserDialect,
    protectedBaseTables?: ReadonlySet<string>,
): string[] {
    const allTokens = LexSQL(sql, dialect);
    if (hasUnterminatedLexToken(allTokens)) {
        return [UNTERMINATED_SQL_RESULT];
    }
    const state: RlsScanState = {
        Sql: sql,
        Tokens: SignificantTokens(allTokens),
        FromClauseStack: [false],
        ParenFunctionStack: [null],
        RelationFromIndices: new Set<number>(),
        Found: new Set<string>(),
    };
    for (let i = 0; i < state.Tokens.length; i++) {
        i = processRlsTokenAt(state, i, protectedBaseTables);
    }
    return [...state.Found];
}

function processRlsTokenAt(
    state: RlsScanState,
    index: number,
    protectedBaseTables?: ReadonlySet<string>,
): number {
    const tok = state.Tokens[index];
    if (tok.Kind === 'open') {
        handleOpenParenToken(state, index);
        return index;
    }
    if (tok.Kind === 'close') {
        handleCloseParenToken(state);
        return index;
    }
    if (tok.Kind === 'word' && handleWordToken(state, index)) {
        return index;
    }
    const chain = readDotIdentifierChain(state, index);
    if (!chain) {
        return index;
    }
    recordForbiddenChainMatches(state, chain, protectedBaseTables);
    return Math.max(index, chain.EndIndex - 1);
}

function handleOpenParenToken(state: RlsScanState, index: number): void {
    const prev = state.Tokens[index - 1];
    const prevWord = prev?.Kind === 'word' ? prev.Text.toUpperCase() : '';
    // `JOIN vwB USING (ID)` opens a column list, NOT a relation group; `FROM (tbl JOIN ...)` opens a relation group.
    const opensRelationGroup = prevWord !== 'USING' && isRelationClauseStart(state, index);
    state.FromClauseStack.push(opensRelationGroup);
    state.ParenFunctionStack.push(EXPRESSION_FROM_FUNCTIONS.has(prevWord) ? prevWord : null);
}

function handleCloseParenToken(state: RlsScanState): void {
    if (state.FromClauseStack.length > 1) {
        state.FromClauseStack.pop();
        state.ParenFunctionStack.pop();
    }
}

function handleWordToken(state: RlsScanState, index: number): boolean {
    const upper = state.Tokens[index].Text.toUpperCase();
    if (upper === 'FROM') {
        const prev = state.Tokens[index - 1];
        const prevUpper = prev?.Kind === 'word' ? prev.Text.toUpperCase() : '';
        const inExprFromFn = state.ParenFunctionStack[state.ParenFunctionStack.length - 1] !== null;
        if (prevUpper !== 'DISTINCT' && !inExprFromFn) {
            state.RelationFromIndices.add(index);
            state.FromClauseStack[state.FromClauseStack.length - 1] = true;
        }
        return true;
    }
    if (FROM_EXIT_KEYWORDS.has(upper)) {
        state.FromClauseStack[state.FromClauseStack.length - 1] = false;
        return true;
    }
    if (upper === 'WITH' || RELATION_CLAUSE_KEYWORDS.has(upper) || TRANSPARENT_RELATION_MODIFIERS.has(upper)) {
        return true;
    }
    return isPostgreSQLUnicodePrefixStart(state.Tokens, index);
}

function isRelationClauseStart(state: RlsScanState, index: number): boolean {
    const { Tokens, FromClauseStack, RelationFromIndices } = state;
    for (let cursor = index - 1; cursor >= 0; cursor--) {
        const prev = Tokens[cursor];
        const prevUpper = prev.Kind === 'word' ? prev.Text.toUpperCase() : '';
        if (prev.Kind === 'open' || TRANSPARENT_RELATION_MODIFIERS.has(prevUpper)) {
            continue;
        }
        if (RELATION_CLAUSE_KEYWORDS.has(prevUpper)) {
            return prevUpper !== 'FROM' || RelationFromIndices.has(cursor);
        }
        return prev.Kind === 'comma' && FromClauseStack[FromClauseStack.length - 1];
    }
    return false;
}

function extractIdentifierCandidates(
    sql: string,
    tokens: readonly SQLLexToken[],
    index: number,
): IdentifierCandidates {
    const token = tokens[index];
    if (!token) return { Names: [], NextIndex: index + 1 };
    if (token.Kind === 'word') {
        return { Names: [token.Text], NextIndex: index + 1 };
    }
    if (token.Kind !== 'identifier') {
        return { Names: [], NextIndex: index + 1 };
    }
    if (isPostgreSQLUnicodeIdentifierPrefix(tokens, index)) {
        const decoded = decodePostgreSQLUnicodeIdentifier(sql, tokens, index);
        return { Names: decoded.Names.map(trimTrailingSpace), NextIndex: decoded.NextIndex };
    }
    // Trim trailing spaces on delimited identifiers: SQL Server ignores trailing blanks
    // in bracket/quoted names (e.g. `[Conversation ]` resolves to `[Conversation]`).
    return { Names: [unquote(token.Text).trimEnd()], NextIndex: index + 1 };
}

function trimTrailingSpace(name: string): string {
    return name.trimEnd();
}

function readIdentifierPartAt(
    sql: string,
    tokens: readonly SQLLexToken[],
    pos: number,
): IdentifierCandidates | null {
    const idx = isPostgreSQLUnicodePrefixStart(tokens, pos) ? pos + 2 : pos;
    const token = tokens[idx];
    if (!token || (token.Kind !== 'word' && token.Kind !== 'identifier')) {
        return null;
    }
    const extracted = extractIdentifierCandidates(sql, tokens, idx);
    return extracted.Names.length > 0 ? extracted : null;
}

function resolveDotChainStart(state: RlsScanState, index: number): { StartIndex: number; IsLeadingDot: boolean } | null {
    const { Tokens } = state;
    const tok = Tokens[index];
    const isLeadingDot = tok.Kind === 'dot' && isRelationClauseStart(state, index);
    if (!isLeadingDot && tok.Kind !== 'word' && tok.Kind !== 'identifier') {
        return null;
    }
    let startIndex = index;
    if (!isLeadingDot && isPostgreSQLUnicodeIdentifierPrefix(Tokens, index)) {
        startIndex -= 2;
    }
    if (!isLeadingDot && Tokens[startIndex - 1]?.Kind === 'dot') {
        return null;
    }
    return { StartIndex: startIndex, IsLeadingDot: isLeadingDot };
}

function readDotIdentifierChain(state: RlsScanState, index: number): DotIdentifierChain | null {
    const start = resolveDotChainStart(state, index);
    if (!start) {
        return null;
    }
    const segments: string[][] = [];
    let cursor = index;
    if (start.IsLeadingDot) {
        segments.push([]);
    } else {
        const first = extractIdentifierCandidates(state.Sql, state.Tokens, index);
        if (first.Names.length === 0) return null;
        segments.push(first.Names);
        cursor = first.NextIndex;
    }

    while (state.Tokens[cursor]?.Kind === 'dot') {
        cursor++;
        const part = readIdentifierPartAt(state.Sql, state.Tokens, cursor);
        segments.push(part?.Names ?? []);
        if (part) {
            cursor = part.NextIndex;
        }
    }
    return { Segments: segments, StartIndex: start.StartIndex, EndIndex: cursor };
}

function recordForbiddenChainMatches(
    state: RlsScanState,
    chain: DotIdentifierChain,
    protectedBaseTables?: ReadonlySet<string>,
): void {
    collectUnfilteredSegments(chain.Segments, state.Found);
    if (!protectedBaseTables || protectedBaseTables.size === 0) {
        return;
    }
    const isFunctionCall = state.Tokens[chain.EndIndex]?.Kind === 'open';
    const isTablePosition = !isInsideUsingColumnList(state, chain.StartIndex) && isRelationClauseStart(state, chain.StartIndex);
    if (isTablePosition) {
        collectTablePositionMatches(chain.Segments, protectedBaseTables, state.Found);
    } else if (!isFunctionCall && chain.Segments.length === 2) {
        collectQualifiedRefMatches(chain.Segments, protectedBaseTables, state.Found);
    }
}

function isInsideUsingColumnList(state: RlsScanState, startIndex: number): boolean {
    const prev2 = state.Tokens[startIndex - 2];
    return (
        !state.FromClauseStack[state.FromClauseStack.length - 1] &&
        state.Tokens[startIndex - 1]?.Kind === 'open' &&
        prev2?.Kind === 'word' &&
        prev2.Text.toUpperCase() === 'USING'
    );
}

function collectUnfilteredSegments(segments: readonly string[][], found: Set<string>): void {
    for (let segIdx = 0; segIdx < segments.length; segIdx++) {
        const prevSeg = segIdx > 0 ? segments[segIdx - 1] : [];
        for (const name of segments[segIdx]) {
            if (name.toLowerCase().endsWith('_unfiltered')) {
                addQualifiedOrBareName(prevSeg, name, found);
            }
        }
    }
}

function addQualifiedOrBareName(prevSeg: readonly string[], name: string, found: Set<string>): void {
    if (prevSeg.length === 0) {
        found.add(name);
        return;
    }
    for (const schema of prevSeg) {
        found.add(`${schema}.${name}`);
    }
}

function collectTablePositionMatches(
    segments: readonly string[][],
    protectedBaseTables: ReadonlySet<string>,
    found: Set<string>,
): void {
    const lastNames = segments[segments.length - 1] ?? [];
    const prevNames = segments.length >= 2 ? segments[segments.length - 2] : [];
    for (const table of lastNames) {
        const matchedQualified = addMatchingQualifiedTables(prevNames, table, protectedBaseTables, found);
        if (!matchedQualified && protectedBaseTables.has(table.toLowerCase())) {
            addQualifiedOrBareName(prevNames, table, found);
        }
    }
}

function addMatchingQualifiedTables(
    prevNames: readonly string[],
    table: string,
    protectedBaseTables: ReadonlySet<string>,
    found: Set<string>,
): boolean {
    const tableLower = table.toLowerCase();
    let matched = false;
    for (const schema of prevNames) {
        if (protectedBaseTables.has(`${schema.toLowerCase()}.${tableLower}`)) {
            found.add(`${schema}.${table}`);
            matched = true;
        }
    }
    return matched;
}

function collectQualifiedRefMatches(
    segments: readonly string[][],
    protectedBaseTables: ReadonlySet<string>,
    found: Set<string>,
): void {
    const prevNames = segments[0];
    const lastNames = segments[1];
    for (const schema of prevNames) {
        const schemaLower = schema.toLowerCase();
        for (const table of lastNames) {
            if (protectedBaseTables.has(`${schemaLower}.${table.toLowerCase()}`)) {
                found.add(`${schema}.${table}`);
            }
        }
    }
}
