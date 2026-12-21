import { describe, it, expect } from 'vitest';
import { PostgreSQLDialect, SQLServerDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';
import { LexSQL } from '../sqlLexer.js';

/** The non-whitespace tokens of `sql`, as `kind:text`. */
const tokensOf = (sql: string, dialect: SQLParserDialect) =>
    LexSQL(sql, dialect).filter(t => t.Kind !== 'whitespace').map(t => `${t.Kind}:${t.Text}`);

describe('LexSQL line comments', () => {
    it.each([
        ['SQL Server', new SQLServerDialect()],
        ['PostgreSQL', new PostgreSQLDialect()],
    ])('ends a -- comment at a CR, an LF or a CRLF on %s', (_name, dialect) => {
        for (const lineEnd of ['\r', '\n', '\r\n']) {
            expect(tokensOf(`a -- note${lineEnd}b`, dialect)).toEqual(['word:a', 'comment:-- note', 'word:b']);
        }
    });

    it('does not end a -- comment at other line separators, which neither engine treats as line ends', () => {
        for (const separator of ['\u2028', '\u2029', '\u0085', '\v', '\f']) {
            expect(tokensOf(`a -- note${separator}b`, new SQLServerDialect())).toEqual(['word:a', `comment:-- note${separator}b`]);
        }
    });
});

describe('LexSQL Unterminated flag', () => {
    const ss = new SQLServerDialect();
    const pg = new PostgreSQLDialect();

    it.each([
        ['unterminated single-quoted string', "SELECT 'abc FROM secret", pg, 'string'],
        ['unterminated escape string ending with backslash', "SELECT E'abc\\", pg, 'string'],
        ['unterminated dollar-quoted string', 'SELECT $tag$abc FROM secret', pg, 'string'],
        ['unterminated double-quoted identifier', 'SELECT "col FROM secret', pg, 'identifier'],
        ['unterminated bracket identifier', 'SELECT [col FROM secret', ss, 'identifier'],
        ['unterminated block comment', 'SELECT 1 /* unclosed', pg, 'comment'],
        ['unterminated nested block comment', 'SELECT 1 /* outer /* inner */ still open', pg, 'comment'],
    ])('marks %s as Unterminated: true', (_label, sql, dialect, kind) => {
        const last = LexSQL(sql, dialect).at(-1);
        expect(last?.Kind).toBe(kind);
        expect(last?.Unterminated).toBe(true);
    });

    it('omits Unterminated on properly closed literals, identifiers, and comments', () => {
        const tokens = LexSQL("SELECT 'ok', E'a\\'b', $t$body$t$, \"id\" /* /* nested */ */ -- eof", pg);
        expect(tokens.every(t => t.Unterminated === undefined)).toBe(true);
    });
});
