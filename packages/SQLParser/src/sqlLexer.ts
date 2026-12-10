import type {
    DialectLexicalRules,
    IdentifierQuoteForm,
    LineCommentForm,
    ParserDialect,
    SQLParserDialect,
    StringLiteralForm,
} from '@memberjunction/sql-dialect';

/**
 * Kinds of token {@link LexSQL} produces.
 *
 * - `word`: a bare keyword or identifier (`SELECT`, `Name`, `__mj`).
 * - `number`: a numeric literal.
 * - `string`: a string literal in any form (`'…'`, `N'…'`, `E'…'`, `$tag$…$tag$`, `q'[…]'`).
 * - `identifier`: a quoted identifier (`"…"`, `[…]`, `` `…` ``).
 * - `comment`: a line or block comment.
 * - `open` / `close`: a parenthesis.
 * - `whitespace`, `comma`, `semicolon`, `dot`, `operator`: the rest.
 */
export type SQLLexTokenKind =
    | 'word' | 'number' | 'string' | 'identifier' | 'comment'
    | 'open' | 'close' | 'comma' | 'semicolon' | 'dot' | 'operator' | 'whitespace';

/** One token, with its position in the original text and its parenthesis depth. */
export interface SQLLexToken {
    Kind: SQLLexTokenKind;
    /** The token's text exactly as it appears in the input. */
    Text: string;
    /** Offset of the first character. */
    Start: number;
    /** Offset just past the last character. */
    End: number;
    /**
     * Parenthesis depth the token sits at. An `open` token carries the depth outside it and a
     * `close` token the depth outside the parenthesis it closes, so both are at the same depth as
     * the text around them.
     */
    Depth: number;
    /**
     * Set to `true` when a string literal, quoted identifier, or block comment reached the end of
     * the input without its closing delimiter. Omitted for properly closed tokens.
     */
    Unterminated?: boolean;
}

/** End offset and termination flag returned by span-reading helpers. */
interface LexSpan {
    End: number;
    Unterminated: boolean;
}

/** A dialect the lexer accepts: one with a lexical facet, or the older parser-dialect interface. */
export type LexDialect = ParserDialect | SQLParserDialect;

const DOUBLE_QUOTED_IDENTIFIER: IdentifierQuoteForm = { Open: '"', Close: '"', DoubledCloseEscape: true };
const PLAIN_STRING: StringLiteralForm = { Prefixes: ['', 'N'], Quote: "'", DoubledQuoteEscape: true, BackslashEscape: false };
const ESCAPE_STRING: StringLiteralForm = { Prefixes: ['E'], Quote: "'", DoubledQuoteEscape: true, BackslashEscape: true };

/**
 * The lexical rules of a dialect. A dialect with a {@link DialectLexicalRules} facet supplies its
 * own; for one with only the older interface they are derived from its quoting and string flags:
 * `"…"` identifiers plus `[…]` or `` `…` `` when it quotes that way, `'…'` / `N'…'` strings plus
 * `E'…'` and dollar quoting when flagged, `--` comments and nested block comments.
 */
function rulesFor(dialect: LexDialect): DialectLexicalRules {
    if ('Lexical' in dialect) {
        return dialect.Lexical;
    }
    return legacyRules(dialect);
}

function legacyRules(dialect: SQLParserDialect): DialectLexicalRules {
    const sample = dialect.QuoteIdentifier('x');
    const identifiers: IdentifierQuoteForm[] = [DOUBLE_QUOTED_IDENTIFIER];
    if (sample.startsWith('[')) identifiers.push({ Open: '[', Close: ']', DoubledCloseEscape: true });
    if (sample.startsWith('`')) identifiers.push({ Open: '`', Close: '`', DoubledCloseEscape: true });
    return {
        IdentifierQuotes: identifiers,
        StringLiterals: dialect.SupportsEscapeStringLiterals ? [PLAIN_STRING, ESCAPE_STRING] : [PLAIN_STRING],
        BackslashEscapesDependOnServerSettings: false,
        DollarQuotedStrings: dialect.SupportsDollarQuotedStrings ? 'tagged' : 'none',
        AlternativeQuotingPrefixes: [],
        LineComments: [{ Opener: '--', RequiresWhitespaceAfter: false }],
        BlockComments: { Nested: true, ExecutableOpeners: [] },
        ParameterPlaceholders: [],
        UnquotedIdentifierCase: 'none',
    };
}

/** Lexical rules with each form's prefixes sorted longest first, so `NQ'` is tried before `N'`. */
interface CompiledRules {
    Rules: DialectLexicalRules;
    Strings: { Form: StringLiteralForm; Prefixes: string[] }[];
    AlternativePrefixes: string[];
}

function compile(rules: DialectLexicalRules): CompiledRules {
    const longestFirst = (prefixes: readonly string[]) => [...prefixes].sort((a, b) => b.length - a.length);
    return {
        Rules: rules,
        Strings: rules.StringLiterals.map(form => ({ Form: form, Prefixes: longestFirst(form.Prefixes) })),
        AlternativePrefixes: longestFirst(rules.AlternativeQuotingPrefixes),
    };
}

const WORD_START = /[A-Za-z_\u0080-￿@#]/;
const WORD_PART = /[A-Za-z0-9_$\u0080-￿@#]/;
const DIGIT = /[0-9]/;

/**
 * Splits SQL into tokens without parsing it, so it works on any statement the engine accepts,
 * including SQL the AST parser rejects. Every character of the input belongs to exactly one
 * token, so joining the tokens' text reproduces the input.
 *
 * The dialect's lexical rules decide which string literal forms (prefixes, doubled-quote and
 * backslash escapes, dollar quoting, Oracle `q'…'` quoting), quoted identifier forms and comment
 * forms (`--`, `#`, `//`, nested or flat block comments) exist. An unterminated literal or
 * comment runs to the end of the input.
 * @deprecated Use `SqlTokens.Lex(sql, dialect)`, which also reads MJ template tags.
 */
export function LexSQL(sql: string, dialect: LexDialect): SQLLexToken[] {
    const rules = compile(rulesFor(dialect));
    const tokens: SQLLexToken[] = [];
    let depth = 0;
    let i = 0;
    while (i < sql.length) {
        const [kind, end, unterminated] = readToken(sql, i, rules);
        if (kind === 'close') depth = Math.max(0, depth - 1);
        const token: SQLLexToken = { Kind: kind, Text: sql.substring(i, end), Start: i, End: end, Depth: depth };
        if (unterminated) token.Unterminated = true;
        tokens.push(token);
        if (kind === 'open') depth++;
        i = end;
    }
    return tokens;
}

/** Reads the token starting at `i`; returns its kind, the offset just past it, and whether it ran to EOF unclosed. */
function readToken(sql: string, i: number, rules: CompiledRules): [SQLLexTokenKind, number, boolean] {
    const ch = sql[i];
    if (/\s/.test(ch)) return ['whitespace', skipWhile(sql, i, c => /\s/.test(c)), false];
    const comment = readComment(sql, i, rules.Rules);
    if (comment.End > i) return ['comment', comment.End, comment.Unterminated];
    const literal = readStringLiteral(sql, i, rules);
    if (literal.End > i) return ['string', literal.End, literal.Unterminated];
    const identifier = readQuotedIdentifier(sql, i, rules.Rules.IdentifierQuotes);
    if (identifier.End > i) return ['identifier', identifier.End, identifier.Unterminated];
    const [kind, end] = readPlainToken(sql, i);
    return [kind, end, false];
}

/** Punctuation, numbers, words and operators: the tokens every dialect shares. */
function readPlainToken(sql: string, i: number): [SQLLexTokenKind, number] {
    const ch = sql[i];
    const next = sql[i + 1] ?? '';
    if (ch === '(') return ['open', i + 1];
    if (ch === ')') return ['close', i + 1];
    if (ch === ',') return ['comma', i + 1];
    if (ch === ';') return ['semicolon', i + 1];
    if (ch === '.' && !DIGIT.test(next)) return ['dot', i + 1];
    if (DIGIT.test(ch) || (ch === '.' && DIGIT.test(next))) return ['number', skipWhile(sql, i, c => /[0-9.eE]/.test(c))];
    if (WORD_START.test(ch)) return ['word', skipWhile(sql, i, c => WORD_PART.test(c))];
    return ['operator', i + 1];
}

function skipWhile(sql: string, i: number, test: (c: string) => boolean): number {
    let j = i;
    while (j < sql.length && test(sql[j])) j++;
    return j;
}

/** The span of a comment starting at `i`, or `{ End: i, Unterminated: false }` when none starts there. */
function readComment(sql: string, i: number, rules: DialectLexicalRules): LexSpan {
    for (const form of rules.LineComments) {
        if (opensLineComment(sql, i, form)) return { End: skipLineComment(sql, i), Unterminated: false };
    }
    if (sql.startsWith('/*', i)) return skipBlockComment(sql, i, rules.BlockComments.Nested);
    return { End: i, Unterminated: false };
}

/**
 * Whether a line comment of this form opens at `i`. A form that needs whitespace after its opener
 * accepts a whitespace or control character, or the end of the text.
 */
function opensLineComment(sql: string, i: number, form: LineCommentForm): boolean {
    if (!sql.startsWith(form.Opener, i)) return false;
    if (!form.RequiresWhitespaceAfter) return true;
    const following = sql.charCodeAt(i + form.Opener.length);
    return Number.isNaN(following) || following <= 0x20 || following === 0x7f;
}

/** A line comment ends at a CR or an LF. */
function skipLineComment(sql: string, i: number): number {
    let j = i;
    while (j < sql.length && sql[j] !== '\n' && sql[j] !== '\r') j++;
    return j;
}

/** A block comment ends at the matching `*\/`; with `nested`, each inner `/*` needs its own. */
function skipBlockComment(sql: string, i: number, nested: boolean): LexSpan {
    let depth = 0;
    let j = i;
    while (j < sql.length) {
        if (sql[j] === '/' && sql[j + 1] === '*' && (nested || depth === 0)) { depth++; j += 2; continue; }
        if (sql[j] === '*' && sql[j + 1] === '/') { depth--; j += 2; if (depth === 0) return { End: j, Unterminated: false }; continue; }
        j++;
    }
    return { End: sql.length, Unterminated: true };
}

/** The span of a string literal starting at `i`, or `{ End: i, Unterminated: false }` when none starts there. */
function readStringLiteral(sql: string, i: number, rules: CompiledRules): LexSpan {
    const alternative = readAlternativeQuoted(sql, i, rules.AlternativePrefixes);
    if (alternative.End > i) return alternative;
    for (const { Form, Prefixes } of rules.Strings) {
        const prefix = Prefixes.find(p => startsWithIgnoringCase(sql, i, p) && sql[i + p.length] === Form.Quote);
        if (prefix !== undefined) {
            return skipQuoted(sql, i + prefix.length, Form.Quote, Form.DoubledQuoteEscape, Form.BackslashEscape);
        }
    }
    return readDollarQuoted(sql, i, rules.Rules);
}

function startsWithIgnoringCase(sql: string, i: number, prefix: string): boolean {
    return sql.substring(i, i + prefix.length).toUpperCase() === prefix.toUpperCase();
}

/** The span of a quoted identifier starting at `i`, or `{ End: i, Unterminated: false }` when none starts there. */
function readQuotedIdentifier(sql: string, i: number, forms: readonly IdentifierQuoteForm[]): LexSpan {
    const form = forms.find(f => sql[i] === f.Open);
    return form ? skipQuoted(sql, i, form.Close, form.DoubledCloseEscape, false) : { End: i, Unterminated: false };
}

/**
 * Skips a quoted span opening at `i`. With `doubledEscape`, a doubled closing character is an
 * escaped literal; with `backslashEscapes`, so is any character after a backslash.
 */
function skipQuoted(sql: string, i: number, close: string, doubledEscape: boolean, backslashEscapes: boolean): LexSpan {
    let j = i + 1;
    while (j < sql.length) {
        const c = sql[j];
        if (backslashEscapes && c === '\\') { j += 2; continue; }
        if (c === close) {
            if (doubledEscape && sql[j + 1] === close) { j += 2; continue; }
            return { End: j + 1, Unterminated: false };
        }
        j++;
    }
    return { End: sql.length, Unterminated: true };
}

const ALTERNATIVE_QUOTE_PARTNERS: Readonly<Record<string, string>> = { '[': ']', '{': '}', '<': '>', '(': ')' };

/**
 * Skips an Oracle alternative-quoted literal (`q'[…]'`, `nq'!…!'`) opening at `i`, or returns `End: i`.
 * The delimiter is any character but a space, tab or line break; `[ { < (` close with their
 * partner, any other delimiter with itself, and the closing delimiter is followed by a quote.
 */
function readAlternativeQuoted(sql: string, i: number, prefixes: readonly string[]): LexSpan {
    const prefix = prefixes.find(p => startsWithIgnoringCase(sql, i, p) && sql[i + p.length] === "'");
    if (prefix === undefined) return { End: i, Unterminated: false };
    const delimiterAt = i + prefix.length + 1;
    const delimiter = String.fromCodePoint(sql.codePointAt(delimiterAt) ?? 0x20);
    if (delimiterAt >= sql.length || /[ \t\r\n]/.test(delimiter)) return { End: i, Unterminated: false };
    const terminator = (ALTERNATIVE_QUOTE_PARTNERS[delimiter] ?? delimiter) + "'";
    const close = sql.indexOf(terminator, delimiterAt + delimiter.length);
    return close === -1 ? { End: sql.length, Unterminated: true } : { End: close + terminator.length, Unterminated: false };
}

/** The span of a dollar-quoted string starting at `i`, or `{ End: i, Unterminated: false }` when none starts there. */
function readDollarQuoted(sql: string, i: number, rules: DialectLexicalRules): LexSpan {
    if (sql[i] !== '$' || rules.DollarQuotedStrings === 'none') return { End: i, Unterminated: false };
    if (rules.DollarQuotedStrings === 'untagged') {
        if (!sql.startsWith('$$', i)) return { End: i, Unterminated: false };
        const close = sql.indexOf('$$', i + 2);
        return close === -1 ? { End: sql.length, Unterminated: true } : { End: close + 2, Unterminated: false };
    }
    return skipTaggedDollarQuoted(sql, i);
}

/**
 * Skips a PostgreSQL dollar-quoted string opening at `i`, or returns `End: i` when the `$` does not
 * open one (a positional parameter such as `$1`, or a stray `$`).
 */
function skipTaggedDollarQuoted(sql: string, i: number): LexSpan {
    // PostgreSQL accepts any non-ASCII character in a tag, as well as ASCII letters, digits and `_`.
    const tag = /^\$([A-Za-z_\u0080-￿][A-Za-z0-9_\u0080-￿]*)?\$/.exec(sql.substring(i));
    if (!tag) return { End: i, Unterminated: false };
    const delimiter = tag[0];
    const close = sql.indexOf(delimiter, i + delimiter.length);
    return close === -1 ? { End: sql.length, Unterminated: true } : { End: close + delimiter.length, Unterminated: false };
}

/**
 * Tokens that carry meaning: everything except whitespace and comments.
 * @deprecated Use `SqlTokens.Lex(sql, dialect).Significant()`.
 */
export function SignificantTokens(tokens: SQLLexToken[]): SQLLexToken[] {
    return tokens.filter(t => t.Kind !== 'whitespace' && t.Kind !== 'comment');
}

/**
 * Whether a token is the given keyword, ignoring case.
 * @deprecated Compare `SqlToken.Text` of a `Word` token from `SqlTokens`.
 */
export function IsKeyword(token: SQLLexToken | undefined, keyword: string): boolean {
    return token?.Kind === 'word' && token.Text.toUpperCase() === keyword;
}
