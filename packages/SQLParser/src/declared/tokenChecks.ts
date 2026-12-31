import type { SQLDialect } from '@memberjunction/sql-dialect';
import { LexSQL, SignificantTokens, type SQLLexToken } from '../sqlLexer.js';
import { MARKER_PATTERN } from './columnMarkers.js';
import { Refuse } from './expressionTree.js';

/** Words that open a statement, never an expression. */
const STATEMENT_STARTS = new Set([
    'SELECT', 'WITH', 'SET', 'USE', 'IF', 'WHILE', 'BEGIN', 'PRINT', 'RAISERROR', 'THROW', 'GO', 'RETURN', 'DO', 'CALL', 'COPY', 'VALUES',
]);

/** Reserved words that write or change something, wherever they appear. */
const WRITE_WORDS = new Set([
    'INSERT', 'UPDATE', 'DELETE', 'MERGE', 'DROP', 'CREATE', 'ALTER', 'TRUNCATE', 'EXEC', 'EXECUTE', 'GRANT', 'REVOKE', 'DENY', 'INTO', 'DECLARE',
]);

/** Words that, outside parentheses, make the text more than an expression. */
const CLAUSE_WORDS = new Set(['SELECT', 'FROM', 'WHERE', 'HAVING', 'ORDER', 'UNION', 'INTERSECT', 'EXCEPT']);

const CLOSERS: Readonly<Record<string, string>> = { ')': '(', ']': '[' };

/**
 * Refuses text that is not one expression, judged from its tokens alone so that it also covers text
 * the parser cannot read. A `{{Column}}` marker counts as a value.
 */
export function CheckIsOneExpression(sql: string, dialect: SQLDialect): void {
    if (sql.trim().length === 0) Refuse('it is empty');
    const all = LexSQL(sql.replace(MARKER_PATTERN, ' 1 '), dialect);
    if (all.some(t => t.Unterminated)) Refuse('it has an unterminated string, quoted name or comment');
    if (all.some(t => t.Kind === 'comment')) Refuse('it contains a comment');
    if (all.some(t => t.Kind === 'semicolon')) Refuse('it contains a statement separator (;)');
    checkTokens(SignificantTokens(all));
}

function checkTokens(tokens: SQLLexToken[]): void {
    const open: string[] = [];
    let previous = '';
    tokens.forEach((token, index) => {
        const word = token.Kind === 'word' ? token.Text.toUpperCase() : '';
        if (index === 0 && STATEMENT_STARTS.has(word)) Refuse(`it is a statement (${word}), not an expression`);
        if (WRITE_WORDS.has(word)) Refuse(`it contains ${word}, which an expression cannot`);
        if (open.length === 0) checkTopLevel(token, word, previous);
        trackBrackets(token.Text, open);
        previous = word;
    });
    if (open.length > 0) Refuse('its parentheses or brackets do not balance');
}

function checkTopLevel(token: SQLLexToken, word: string, previous: string): void {
    if (token.Kind === 'comma') Refuse('it is a list of several items, not one expression');
    if (word === 'AS') Refuse('it gives the result an alias; write the expression alone');
    // `a IS DISTINCT FROM b` is the one expression that uses FROM outside parentheses.
    if (CLAUSE_WORDS.has(word) && !(word === 'FROM' && previous === 'DISTINCT')) Refuse(`it contains a ${word} clause outside a subquery`);
}

function trackBrackets(text: string, open: string[]): void {
    if (text === '(' || text === '[') open.push(text);
    else if (text in CLOSERS && open.pop() !== CLOSERS[text]) Refuse('its parentheses or brackets do not balance');
}

/**
 * `sql` with spaces around every operator that a `(` follows. Both grammars read `a-(b)` as a call
 * to a function named `a-`; the spaces change nothing the database reads.
 */
export function SpaceBeforeParentheses(sql: string, dialect: SQLDialect): string {
    const tokens = LexSQL(sql, dialect);
    const text = tokens.map(token => token.Text);
    tokens.forEach((token, open) => {
        if (token.Kind !== 'open') return;
        let start = open;
        while (tokens[start - 1]?.Kind === 'whitespace') start--;
        const end = start;
        while (tokens[start - 1]?.Kind === 'operator') start--;
        if (start === end) return;
        text[start] = ` ${text[start]}`;
        text[open] = ` ${text[open]}`;
    });
    return text.join('');
}

/** True when a string or quoted name holds a backslash. */
export function HasBackslashInQuotes(sql: string, dialect: SQLDialect): boolean {
    return LexSQL(sql, dialect).some(t => (t.Kind === 'string' || t.Kind === 'identifier') && t.Text.includes('\\'));
}

/** Join words and `AS` that may be written or left out without changing the meaning. */
const OPTIONAL_WORDS = new Set(['AS', 'INNER', 'OUTER']);

/** The tokens of `sql` in a form that ignores quoting, case and optional words. */
export function ComparableTokens(sql: string, dialect: SQLDialect): string[] {
    return SignificantTokens(LexSQL(sql, dialect))
        .map(comparableText)
        .filter(text => !OPTIONAL_WORDS.has(text));
}

function comparableText(token: SQLLexToken): string {
    switch (token.Kind) {
        case 'string': return token.Text.replace(/^[nN]/, '');
        case 'identifier': return token.Text.slice(1, -1).toUpperCase();
        default: return token.Text.toUpperCase();
    }
}

/** `tokens` with `((x))` reduced to `(x)`: the parse tree keeps only one of the author's pairs. */
export function CollapseDoubleParentheses(tokens: string[]): string[] {
    const opens: number[] = [];
    const closeOf = new Map<number, number>();
    tokens.forEach((text, index) => {
        if (text === '(') opens.push(index);
        else if (text === ')') closeOf.set(opens.pop() ?? -1, index);
    });
    const dropped = new Set<number>();
    for (const [start, end] of closeOf) {
        if (closeOf.get(start + 1) === end - 1) dropped.add(start).add(end);
    }
    return tokens.filter((_, index) => !dropped.has(index));
}

/** The contents of every quoted name in `sql`. */
export function QuotedNames(sql: string, dialect: SQLDialect): Set<string> {
    return new Set(LexSQL(sql, dialect).filter(t => t.Kind === 'identifier').map(t => t.Text.slice(1, -1)));
}
