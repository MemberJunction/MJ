import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, it, expect } from 'vitest';
import { PostgreSQLDialect, SQLServerDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';
import {
    FindForbiddenFunctionCalls,
    FindForbiddenRLSObjectReferences,
} from '../callerSqlFunctions.js';
import {
    FindForbiddenFunctionCalls as ExportedFindForbiddenFunctionCalls,
    FindForbiddenRLSObjectReferences as ExportedFindForbiddenRLSObjectReferences,
} from '../index.js';

const pg = new PostgreSQLDialect();
const tsql = new SQLServerDialect();

function makeCustomDialect(
    base: SQLParserDialect,
    forbiddenFunctions: readonly string[],
): SQLParserDialect {
    return new Proxy(base, {
        get(target, prop, receiver) {
            if (prop === 'CallerSQLForbiddenFunctions') {
                return forbiddenFunctions;
            }
            const value = Reflect.get(target, prop, receiver);
            return typeof value === 'function' ? value.bind(target) : value;
        },
    });
}

function measureFunctionCognitiveComplexity(fnNode: ts.Node): number {
    let score = 0;
    const isFunctionLike = (node: ts.Node): boolean =>
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isConstructorDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node);

    const countLogicalSequences = (expr: ts.Expression): void => {
        let prevOp: ts.SyntaxKind | null = null;
        const walkExpr = (node: ts.Node): void => {
            if (ts.isParenthesizedExpression(node)) {
                walkExpr(node.expression);
                return;
            }
            if (
                ts.isBinaryExpression(node) &&
                (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
                    node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
                    node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
            ) {
                const op = node.operatorToken.kind;
                walkExpr(node.left);
                if (op !== prevOp) {
                    score += 1;
                    prevOp = op;
                }
                walkExpr(node.right);
                return;
            }
            prevOp = null;
            ts.forEachChild(node, child => {
                if (!isFunctionLike(child)) walkExpr(child);
            });
        };
        walkExpr(expr);
    };

    const visitElseIf = (ifNode: ts.IfStatement, nesting: number): void => {
        score += 1;
        visit(ifNode.expression, nesting);
        visit(ifNode.thenStatement, nesting + 1);
        if (ifNode.elseStatement) {
            if (ts.isIfStatement(ifNode.elseStatement)) {
                visitElseIf(ifNode.elseStatement, nesting);
            } else {
                score += 1;
                visit(ifNode.elseStatement, nesting + 1);
            }
        }
    };

    const visit = (node: ts.Node, nesting: number): void => {
        if (node !== fnNode && isFunctionLike(node)) return;
        if (ts.isIfStatement(node)) {
            score += 1 + nesting;
            visit(node.expression, nesting);
            visit(node.thenStatement, nesting + 1);
            if (node.elseStatement) {
                if (ts.isIfStatement(node.elseStatement)) {
                    visitElseIf(node.elseStatement, nesting);
                } else {
                    score += 1;
                    visit(node.elseStatement, nesting + 1);
                }
            }
            return;
        }
        if (
            ts.isForStatement(node) ||
            ts.isForOfStatement(node) ||
            ts.isForInStatement(node) ||
            ts.isWhileStatement(node) ||
            ts.isDoStatement(node) ||
            ts.isSwitchStatement(node) ||
            ts.isCatchClause(node) ||
            ts.isConditionalExpression(node)
        ) {
            score += 1 + nesting;
            ts.forEachChild(node, child => visit(child, nesting + 1));
            return;
        }
        if (
            ts.isBinaryExpression(node) &&
            (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken ||
                node.operatorToken.kind === ts.SyntaxKind.BarBarToken ||
                node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken)
        ) {
            countLogicalSequences(node);
            return;
        }
        ts.forEachChild(node, child => visit(child, nesting));
    };

    visit(fnNode, 0);
    return score;
}

describe('callerSqlFunctions public API and AST complexity invariants', () => {
    it('exports FindForbiddenFunctionCalls and FindForbiddenRLSObjectReferences identically from index and module', () => {
        expect(ExportedFindForbiddenFunctionCalls).toBe(FindForbiddenFunctionCalls);
        expect(ExportedFindForbiddenRLSObjectReferences).toBe(FindForbiddenRLSObjectReferences);
    });

    it('keeps every function in callerSqlFunctions.ts at Cognitive Complexity <= 15, <= 4 params, and total < 362', () => {
        const currentDir = dirname(fileURLToPath(import.meta.url));
        const sourcePath = resolve(currentDir, '../callerSqlFunctions.ts');
        const sourceText = readFileSync(sourcePath, 'utf8');
        const sourceFile = ts.createSourceFile(sourcePath, sourceText, ts.ScriptTarget.Latest, true);

        const functions: Array<{ Name: string; Cognitive: number; Params: number }> = [];
        const walk = (node: ts.Node): void => {
            if (ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node)) {
                const name = ts.isFunctionDeclaration(node) && node.name ? node.name.text : '<anonymous>';
                functions.push({
                    Name: name,
                    Cognitive: measureFunctionCognitiveComplexity(node),
                    Params: node.parameters.length,
                });
            }
            ts.forEachChild(node, walk);
        };
        walk(sourceFile);

        const names = functions.map(fn => fn.Name);
        expect(names).toContain('FindForbiddenFunctionCalls');
        expect(names).toContain('FindForbiddenRLSObjectReferences');

        let totalCognitive = 0;
        for (const fn of functions) {
            expect(fn.Cognitive, `${fn.Name} Cognitive Complexity`).toBeLessThanOrEqual(15);
            expect(fn.Params, `${fn.Name} parameter count`).toBeLessThanOrEqual(4);
            totalCognitive += fn.Cognitive;
        }
        expect(totalCognitive).toBeLessThan(362);
    });
});

describe('FindForbiddenFunctionCalls parity', () => {
    it('returns [] for empty input, comment-only input, or a dialect with no forbidden patterns', () => {
        expect(FindForbiddenFunctionCalls('', pg)).toEqual([]);
        expect(FindForbiddenFunctionCalls('/* query_to_xml(1) */ -- pg_read_file(1)', pg)).toEqual([]);
        const permissiveDialect = makeCustomDialect(pg, []);
        expect(FindForbiddenFunctionCalls('SELECT query_to_xml(1)', permissiveDialect)).toEqual([]);
    });

    it('matches exact and wildcard prefix patterns and deduplicates in first-appearance order', () => {
        const customDialect = makeCustomDialect(pg, ['fn_rls_*', 'exact_only']);
        const sql = [
            'SELECT exact_only_suffix(1),',
            'EXACT_ONLY(1),',
            '__mj.fn_rls_second(2),',
            '"exact_only"(3),',
            'fn_rls_first(4),',
            'FN_RLS_SECOND(5)',
        ].join(' ');
        expect(FindForbiddenFunctionCalls(sql, customDialect)).toEqual([
            'exact_only',
            'fn_rls_second',
            'fn_rls_first',
        ]);
    });

    it('undoes doubled quotes inside delimited function identifiers across dialects', () => {
        const customPg = makeCustomDialect(pg, ['weird"fn']);
        expect(FindForbiddenFunctionCalls('SELECT "weird""fn"(1)', customPg)).toEqual(['weird"fn']);

        const customTsql = makeCustomDialect(tsql, ['weird]fn']);
        expect(FindForbiddenFunctionCalls('SELECT [weird]]fn](1)', customTsql)).toEqual(['weird]fn']);
    });

    it('requires adjacency for U&"..." Unicode identifiers and handles out-of-range escapes safely', () => {
        // Space between U and & prevents Unicode identifier prefix interpretation
        expect(FindForbiddenFunctionCalls(`SELECT U &"\\0073et_config"('a', 'b', true)`, pg)).toEqual([]);
        // Out-of-range 6-hex codepoint (\+FFFFFF > 0x10FFFF) is not decoded to a valid scalar
        expect(FindForbiddenFunctionCalls(`SELECT U&"\\+FFFFFFset_config"('a', 'b', true)`, pg)).toEqual([]);
        // Doubled escape inside U&"..." preserves literal escape char
        const customPg = makeCustomDialect(pg, ['a\\b']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"a\\\\b"(1)`, customPg)).toEqual(['a\\b']);
        // U&"..." without trailing ( is not a function call
        expect(FindForbiddenFunctionCalls(`SELECT U&"\\0073et_config" FROM t`, pg)).toEqual([]);
    });

    it('decodes all PostgreSQL UESCAPE literal forms and falls back fail-closed on non-single-char UESCAPE', () => {
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE E'\\U00000021' ('a', 'b', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE N'!' ('a', 'b', true)`, pg)).toEqual(['set_config']);

        const customPgEscapeChar = makeCustomDialect(pg, ['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"\b0073et_config" UESCAPE E'\\b' ('a', 'b', true)`, customPgEscapeChar)).toEqual(['set_config']);

        // Same-line adjacent strings are NOT concatenated per SQL standard;
        // newline-continued strings ARE concatenated into the 1-char escape.
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE ''\r\n'!' ('a', 'b', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE '' '!' ('a', 'b', true)`, pg)).toEqual([]);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE '' ('a', 'b', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE 'ab' ('a', 'b', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE ('a', 'b', true)`, pg)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE 123 ('a', 'b', true)`, pg)).toEqual([]);
    });

    it('decodes E-string control escapes (\\b \\f \\n \\r \\t \\\' \\\\ and unrecognized escapes) inside UESCAPE', () => {
        const customCtrl = makeCustomDialect(pg, ['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"\n0073et_config" UESCAPE E'\\n' ('a', 'b', true)`, customCtrl)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"\r0073et_config" UESCAPE E'\\r' ('a', 'b', true)`, customCtrl)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"\t0073et_config" UESCAPE E'\\t' ('a', 'b', true)`, customCtrl)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"\f0073et_config" UESCAPE E'\\f' ('a', 'b', true)`, customCtrl)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"z0073et_config" UESCAPE E'\\z' ('a', 'b', true)`, customCtrl)).toEqual(['set_config']);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE E'\\'' ('a', 'b', true)`, customCtrl)).toEqual([]);
        expect(FindForbiddenFunctionCalls(`SELECT U&"!0073et_config" UESCAPE E'''''!' ('a', 'b', true)`, customCtrl)).toEqual(['set_config']);
    });
});

describe('FindForbiddenRLSObjectReferences parity', () => {
    const protectedTables = new Set([
        'conversation',
        '__mj.conversation',
        'comment',
        '__mj.comment',
        'role',
        '__mj.role',
    ]);

    it('fails closed on every unterminated literal, comment, and quoted identifier form', () => {
        const unterminatedCases: Array<[string, SQLParserDialect]> = [
            [`SELECT * FROM __mj.vwUsers WHERE a = 'open`, tsql],
            [`SELECT * FROM __mj.vwUsers WHERE a = N'open`, tsql],
            [`SELECT * FROM __mj.vwUsers WHERE a = E'escaped\\'`, pg],
            [`SELECT * FROM __mj.vwUsers WHERE a = $$open`, pg],
            [`SELECT * FROM __mj.vwUsers WHERE a = $tag$open$other$`, pg],
            [`SELECT * FROM __mj.vwUsers /* open`, tsql],
            [`SELECT * FROM __mj.vwUsers /*/`, tsql],
            [`SELECT * FROM [__mj].[vwUsers`, tsql],
            [`SELECT * FROM "__mj"."vwUsers`, pg],
        ];
        for (const [sql, dialect] of unterminatedCases) {
            expect(FindForbiddenRLSObjectReferences(sql, dialect, protectedTables)).toEqual([
                '<unterminated SQL literal or comment>',
            ]);
        }

        // Closed E-string with even trailing backslashes must NOT fail closed as unterminated
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM "__mj"."vwUsers" WHERE a = E'ok\\\\'`, pg, protectedTables)).toEqual([]);
    });

    it('detects *_Unfiltered views across bare, qualified, Unicode-escaped, and trailing-space forms even without protectedBaseTables', () => {
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM vwConversations_Unfiltered`, tsql)).toEqual([
            'vwConversations_Unfiltered',
        ]);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM [__mj].[vwComments_Unfiltered ]`, tsql)).toEqual([
            '__mj.vwComments_Unfiltered',
        ]);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM "__mj".U&"vwRoles_\\0055nfiltered"`, pg)).toEqual([
            '__mj.vwRoles_Unfiltered',
        ]);
        expect(FindForbiddenRLSObjectReferences(`SELECT a FROM (SELECT * FROM vwUsers_Unfiltered) sub`, pg)).toEqual([
            'vwUsers_Unfiltered',
        ]);
    });

    it('handles FROM/JOIN/APPLY/LATERAL/INTO/UPDATE/TABLE/MERGE USING and exit keywords accurately', () => {
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM __mj.vwUsers CROSS APPLY Conversation`, tsql, protectedTables)).toEqual([
            'Conversation',
        ]);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM __mj.vwUsers CROSS JOIN LATERAL "Conversation" c`, pg, protectedTables)).toEqual([
            'Conversation',
        ]);
        expect(FindForbiddenRLSObjectReferences(`UPDATE Conversation SET Name = 'x'`, tsql, protectedTables)).toEqual([
            'Conversation',
        ]);
        expect(FindForbiddenRLSObjectReferences(`INSERT INTO __mj.Conversation (ID) VALUES (1)`, tsql, protectedTables)).toEqual([
            '__mj.Conversation',
        ]);
        expect(FindForbiddenRLSObjectReferences(`WITH cte AS (SELECT ID FROM __mj.vwUsers) SELECT ID FROM cte WHERE Conversation = 1`, tsql, protectedTables)).toEqual([]);
        expect(FindForbiddenRLSObjectReferences(`SELECT ID FROM __mj.vwUsers GROUP BY Conversation HAVING Role = 'a' ORDER BY Comment LIMIT 5 OFFSET 1`, pg, protectedTables)).toEqual([]);
        expect(FindForbiddenRLSObjectReferences(`SELECT ID FROM __mj.vwUsers UNION SELECT Conversation FROM __mj.vwRoles`, tsql, protectedTables)).toEqual([]);
        expect(FindForbiddenRLSObjectReferences(`SELECT ID FROM __mj.vwUsers WHERE ID IN (VALUES (1))`, pg, protectedTables)).toEqual([]);
    });

    it('detects PostgreSQL Unicode-escaped protected base tables and schema-qualified 2-part references outside FROM', () => {
        expect(
            FindForbiddenRLSObjectReferences(
                `SELECT * FROM U&"__m\\006a".U&"!0043onversation" UESCAPE '!'`,
                pg,
                protectedTables,
            ),
        ).toEqual(['__mj.Conversation']);

        // Unqualified 1-part column outside FROM is allowed, while 2-part schema.table outside FROM is blocked
        expect(FindForbiddenRLSObjectReferences(`SELECT Conversation FROM __mj.vwUsers`, tsql, protectedTables)).toEqual([]);
        expect(FindForbiddenRLSObjectReferences(`SELECT __mj.Conversation FROM __mj.vwUsers`, tsql, protectedTables)).toEqual([
            '__mj.Conversation',
        ]);
        // 2-part function call outside FROM is handled by FindForbiddenFunctionCalls, not RLS table check
        expect(FindForbiddenRLSObjectReferences(`SELECT __mj.Conversation(1) FROM __mj.vwUsers`, tsql, protectedTables)).toEqual([]);
    });

    it('handles OVERLAY(... FROM ...) without false positives while catching subqueries inside OVERLAY', () => {
        expect(
            FindForbiddenRLSObjectReferences(
                `SELECT OVERLAY(Role PLACING 'x' FROM 1 FOR 2) FROM __mj.vwUsers`,
                pg,
                protectedTables,
            ),
        ).toEqual([]);
        expect(
            FindForbiddenRLSObjectReferences(
                `SELECT OVERLAY(Name PLACING 'x' FROM (SELECT 1 FROM __mj.Conversation)) FROM __mj.vwUsers`,
                pg,
                protectedTables,
            ),
        ).toEqual(['__mj.Conversation']);
    });

    it('handles 3/4-part qualified table references and fallbacks when schema is omitted or partial', () => {
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM [db].[other_schema].[Conversation]`, tsql, protectedTables)).toEqual([
            'other_schema.Conversation',
        ]);
        expect(FindForbiddenRLSObjectReferences(`SELECT * FROM [db]..[Conversation]`, tsql, protectedTables)).toEqual([
            'Conversation',
        ]);
    });
});
