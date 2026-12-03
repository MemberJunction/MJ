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
