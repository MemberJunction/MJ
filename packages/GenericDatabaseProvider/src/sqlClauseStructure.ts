import type { SQLDialect } from '@memberjunction/sql-dialect';
import {
    EditSet,
    SqlTokens,
    type SqlToken,
} from '@memberjunction/sql-parser';

/**
 * Parsed structure of a single-table or join-chain relational filter wrapper
 * (`EXISTS (SELECT 1 FROM ... WHERE ...)` or `<colRef> IN (SELECT <projExpr> FROM ... WHERE ...)`).
 */
export interface ParsedSQLWrapperExists {
    readonly Kind: 'exists' | 'in-subquery';
    readonly FromJoinSQL: string;
    readonly OuterEqualityPrefix: string | null;
    readonly Conjuncts: readonly string[];
}

/**
 * Extracted parameter and qualified parent/outer alias column references inside a SQL Server
 * RLS predicate fragment, ready to parameterize into scalar barrier UDF arguments.
 */
export interface ExtractedTSQLBarrierRefs {
    /** Bare `@paramName` names (without leading `@`, excluding `@@` globals). */
    readonly ParamNames: readonly string[];
    /** Qualified `[alias].[col]` references matching the requested outer/parent aliases. */
    readonly AliasColumns: ReadonlyArray<{
        readonly Key: string;
        readonly Alias: string;
        readonly Column: string;
        readonly ArgName: string;
        readonly CallExpr: string;
    }>;
    /** Fragment text with `[alias].[col]` rewritten to `@<ArgName>`. */
    readonly RewrittenSQL: string;
}

function significantTokens(sql: string, dialect: SQLDialect): SqlToken[] {
    return SqlTokens.Lex(sql, dialect).Tokens.filter(
        t => t.Kind !== 'Comment' && t.Kind !== 'Whitespace'
    );
}

function unquoteTSQLIdent(text: string): string {
    if (text.startsWith('[') && text.endsWith(']') && text.length >= 2) {
        return text.slice(1, -1).replace(/\]\]/g, ']');
    }
    if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
        return text.slice(1, -1).replace(/""/g, '"');
    }
    return text;
}

function sanitizeParamIdent(name: string): string {
    return name.replace(/[^A-Za-z0-9_]/g, '_');
}

function isKeyword(tok: SqlToken | undefined, upperKeyword: string): boolean {
    return tok !== undefined && tok.Kind === 'Word' && tok.Text.toUpperCase() === upperKeyword;
}

/**
 * Strips matching redundant outermost parentheses around a SQL expression while keeping
 * comments/whitespace outside parens clean and stopping as soon as parens belong to inner sub-terms
 * (for example `(A) OR (B)` stays intact).
 */
export function StripOuterSQLParens(sql: string, dialect: SQLDialect): string {
    let current = sql.trim();
    while (current.startsWith('(') && current.endsWith(')')) {
        const tokens = significantTokens(current, dialect);
        if (tokens.length < 2) {
            break;
        }
        const first = tokens[0];
        const last = tokens[tokens.length - 1];
        if (first.Kind !== 'Punctuation' || first.Text !== '(' || last.Kind !== 'Punctuation' || last.Text !== ')') {
            break;
        }
        let depth = 0;
        let matchesLast = true;
        for (let i = 0; i < tokens.length; i++) {
            const t = tokens[i];
            if (t.Kind === 'Punctuation' && t.Text === '(') {
                depth++;
            } else if (t.Kind === 'Punctuation' && t.Text === ')') {
                depth--;
                if (depth === 0 && i < tokens.length - 1) {
                    matchesLast = false;
                    break;
                }
            }
        }
        if (!matchesLast || depth !== 0) {
            break;
        }
        current = current.slice(first.Span.End, last.Span.Start).trim();
    }
    return current;
}

/**
 * Splits a SQL boolean expression into its top-level (`parenDepth === 0`) operands separated by
 * `keyword` (`'OR'` or `'AND'`), automatically unwrapping redundant outer parentheses first.
 */
export function SplitTopLevelSQLByKeyword(
    sql: string,
    keyword: 'AND' | 'OR',
    dialect: SQLDialect
): string[] {
    const inner = StripOuterSQLParens(sql, dialect);
    if (!inner) {
        return [];
    }
    const tokens = significantTokens(inner, dialect);
    if (tokens.length === 0) {
        return [];
    }

    const parts: string[] = [];
    let partStart = 0;
    let depth = 0;
    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (tok.Kind === 'Punctuation' && tok.Text === '(') {
            depth++;
        } else if (tok.Kind === 'Punctuation' && tok.Text === ')') {
            if (depth > 0) depth--;
        } else if (depth === 0 && isKeyword(tok, keyword)) {
            const piece = inner.slice(partStart, tok.Span.Start).trim();
            if (piece.length > 0) {
                parts.push(piece);
            }
            partStart = tok.Span.End;
        }
    }
    const tail = inner.slice(partStart).trim();
    if (tail.length > 0) {
        parts.push(tail);
    }
    return parts;
}

/**
 * Counts SQL `SELECT` keywords in `sql` outside comments, string literals, and quoted identifiers.
 */
export function CountSQLSelectKeywords(sql: string, dialect: SQLDialect): number {
    if (!sql) {
        return 0;
    }
    const tokens = SqlTokens.Lex(sql, dialect).Tokens;
    let count = 0;
    for (const tok of tokens) {
        if (isKeyword(tok, 'SELECT')) {
            count++;
        }
    }
    return count;
}

/**
 * Recognizes a single top-level relational wrapper shaped as either:
 * - `EXISTS (SELECT <oneExpr> FROM <fromJoin> WHERE <whereBody>)`
 * - `<colRef> IN (SELECT <projExpr> FROM <fromJoin> WHERE <whereBody>)`
 *
 * When recognized without top-level `DISTINCT` / `TOP` / `GROUP BY` / `HAVING` / set operations,
 * returns the normalized `FROM` chain, optional equality prefix (`<projExpr> = <colRef>`), and
 * top-level `AND` conjuncts of the wrapper `WHERE` clause so callers can distribute `EXISTS`
 * across disjunctive child subtrees while keeping outer filters fail-closed and single-hop.
 */
export function ExtractSQLWrapperExists(sql: string, dialect: SQLDialect): ParsedSQLWrapperExists | null {
    const trimmed = StripOuterSQLParens(sql, dialect);
    const tokens = significantTokens(trimmed, dialect);
    if (tokens.length < 7) {
        return null;
    }

    let kind: 'exists' | 'in-subquery' | null = null;
    let lhsExpr: string | null = null;
    let openParenIdx = -1;

    if (
        isKeyword(tokens[0], 'EXISTS') &&
        tokens[1].Kind === 'Punctuation' &&
        tokens[1].Text === '('
    ) {
        kind = 'exists';
        openParenIdx = 1;
    } else {
        // Look for `<lhsExpr> IN (SELECT ...)` with `IN` at token index > 0 and no `NOT` before `IN`.
        for (let i = 1; i < tokens.length - 1; i++) {
            if (tokens[i].Kind === 'Punctuation' && (tokens[i].Text === '(' || tokens[i].Text === ')')) {
                // Only simple flat LHS column/param refs (e.g. `@ID`, `[c].[ID]`, `[ID]`)
                break;
            }
            if (isKeyword(tokens[i], 'IN') && tokens[i + 1].Kind === 'Punctuation' && tokens[i + 1].Text === '(') {
                if (isKeyword(tokens[i - 1], 'NOT')) {
                    return null;
                }
                kind = 'in-subquery';
                lhsExpr = trimmed.slice(0, tokens[i].Span.Start).trim();
                openParenIdx = i + 1;
                break;
            }
        }
    }

    if (!kind || openParenIdx < 0) {
        return null;
    }

    // Verify openParenIdx matches the final token ')' so nothing follows the subquery.
    let depth = 0;
    for (let i = openParenIdx; i < tokens.length; i++) {
        if (tokens[i].Kind === 'Punctuation' && tokens[i].Text === '(') {
            depth++;
        } else if (tokens[i].Kind === 'Punctuation' && tokens[i].Text === ')') {
            depth--;
            if (depth === 0 && i < tokens.length - 1) {
                return null;
            }
        }
    }
    if (depth !== 0) {
        return null;
    }

    const selectIdx = openParenIdx + 1;
    if (!isKeyword(tokens[selectIdx], 'SELECT')) {
        return null;
    }

    // Find top-level (subDepth === 0 inside the subquery) FROM and WHERE, rejecting DISTINCT/TOP/GROUP/HAVING/ORDER/UNION
    let subDepth = 0;
    let fromIdx = -1;
    let whereIdx = -1;
    for (let i = selectIdx + 1; i < tokens.length - 1; i++) {
        const tok = tokens[i];
        if (tok.Kind === 'Punctuation' && tok.Text === '(') {
            subDepth++;
            continue;
        }
        if (tok.Kind === 'Punctuation' && tok.Text === ')') {
            if (subDepth > 0) subDepth--;
            continue;
        }
        if (subDepth !== 0) {
            continue;
        }
        if (fromIdx === -1) {
            if (isKeyword(tok, 'DISTINCT') || isKeyword(tok, 'TOP') || (tok.Kind === 'Punctuation' && tok.Text === ',')) {
                return null;
            }
            if (isKeyword(tok, 'FROM')) {
                fromIdx = i;
                continue;
            }
        } else if (whereIdx === -1) {
            if (isKeyword(tok, 'WHERE')) {
                whereIdx = i;
                continue;
            }
            if (
                isKeyword(tok, 'GROUP') ||
                isKeyword(tok, 'HAVING') ||
                isKeyword(tok, 'ORDER') ||
                isKeyword(tok, 'UNION') ||
                isKeyword(tok, 'EXCEPT') ||
                isKeyword(tok, 'INTERSECT')
            ) {
                return null;
            }
        } else {
            if (
                isKeyword(tok, 'GROUP') ||
                isKeyword(tok, 'HAVING') ||
                isKeyword(tok, 'ORDER') ||
                isKeyword(tok, 'UNION') ||
                isKeyword(tok, 'EXCEPT') ||
                isKeyword(tok, 'INTERSECT')
            ) {
                return null;
            }
        }
    }

    if (fromIdx === -1 || whereIdx === -1) {
        return null;
    }

    const projExpr = trimmed.slice(tokens[selectIdx].Span.End, tokens[fromIdx].Span.Start).trim();
    if (!projExpr || projExpr === '*') {
        return null;
    }
    const fromJoinSQL = trimmed.slice(tokens[fromIdx].Span.End, tokens[whereIdx].Span.Start).trim();
    const whereBodySQL = trimmed.slice(tokens[whereIdx].Span.End, tokens[tokens.length - 1].Span.Start).trim();
    if (!fromJoinSQL || !whereBodySQL) {
        return null;
    }

    const outerEq = kind === 'in-subquery' && lhsExpr ? `${projExpr} = ${lhsExpr}` : null;
    const rawConjuncts = SplitTopLevelSQLByKeyword(whereBodySQL, 'AND', dialect);
    const conjuncts = outerEq ? [outerEq, ...rawConjuncts] : rawConjuncts;

    return {
        Kind: kind,
        FromJoinSQL: fromJoinSQL,
        OuterEqualityPrefix: outerEq,
        Conjuncts: conjuncts,
    };
}

/**
 * Collects all `FROM`/`JOIN` aliases declared directly at the top level of a subquery token slice
 * `(startIdx .. endIdxExclusive)` (ignoring nested parenthesized subqueries inside it).
 */
function collectLocalSubqueryAliases(
    tokens: readonly SqlToken[],
    startIdx: number,
    endIdxExclusive: number
): Set<string> {
    const localAliases = new Set<string>();
    const isIdentTok = (t: SqlToken | undefined): t is SqlToken =>
        t !== undefined && (t.Kind === 'Word' || t.Kind === 'QuotedIdentifier');

    let depth = 0;
    let inFromClause = false;
    let expectRelation = false;
    for (let i = startIdx; i < endIdxExclusive; i++) {
        const tok = tokens[i];
        if (tok.Kind === 'Punctuation' && tok.Text === '(' && !(inFromClause && expectRelation)) {
            depth++;
            expectRelation = false;
            continue;
        }
        if (tok.Kind === 'Punctuation' && tok.Text === ')') {
            if (depth > 0) depth--;
            continue;
        }
        if (depth !== 0) {
            continue;
        }
        if (isKeyword(tok, 'FROM')) {
            inFromClause = true;
            expectRelation = true;
            continue;
        }
        if (
            isKeyword(tok, 'WHERE') ||
            isKeyword(tok, 'GROUP') ||
            isKeyword(tok, 'HAVING') ||
            isKeyword(tok, 'ORDER') ||
            isKeyword(tok, 'UNION') ||
            isKeyword(tok, 'EXCEPT') ||
            isKeyword(tok, 'INTERSECT')
        ) {
            inFromClause = false;
            expectRelation = false;
            continue;
        }
        if (!inFromClause) {
            continue;
        }
        if (
            isKeyword(tok, 'JOIN') ||
            isKeyword(tok, 'APPLY') ||
            (tok.Kind === 'Punctuation' && tok.Text === ',')
        ) {
            expectRelation = true;
            continue;
        }
        if (expectRelation) {
            expectRelation = false;
            if (tok.Kind === 'Punctuation' && tok.Text === '(') {
                const closeIdx = Math.min(findMatchingCloseParenTokenIndex(tokens, i), endIdxExclusive - 1);
                let aliasIdx = closeIdx + 1;
                if (aliasIdx < endIdxExclusive && isKeyword(tokens[aliasIdx], 'AS')) {
                    aliasIdx++;
                }
                const aliasTok = aliasIdx < endIdxExclusive ? tokens[aliasIdx] : undefined;
                if (isIdentTok(aliasTok)) {
                    const unquoted = unquoteTSQLIdent(aliasTok.Text);
                    if (aliasTok.Kind === 'QuotedIdentifier' || !FROM_JOIN_ALIAS_STOP_WORDS.has(unquoted.toUpperCase())) {
                        localAliases.add(unquoted.toLowerCase());
                        i = aliasIdx;
                        continue;
                    }
                }
                i = closeIdx;
                continue;
            }
            if (!isIdentTok(tok)) {
                continue;
            }
            let cursor = i;
            let table = unquoteTSQLIdent(tok.Text);
            if (
                cursor + 2 < endIdxExclusive &&
                tokens[cursor + 1]?.Kind === 'Punctuation' &&
                tokens[cursor + 1].Text === '.' &&
                isIdentTok(tokens[cursor + 2])
            ) {
                table = unquoteTSQLIdent(tokens[cursor + 2].Text);
                cursor += 2;
            }
            // Skip TVF argument list (e.g. `CROSS APPLY dbo.MyTVF(a, b) AS [tvf]`, `OPENJSON(@p) AS [oj]`)
            if (
                cursor + 1 < endIdxExclusive &&
                tokens[cursor + 1]?.Kind === 'Punctuation' &&
                tokens[cursor + 1].Text === '('
            ) {
                cursor = Math.min(findMatchingCloseParenTokenIndex(tokens, cursor + 1), endIdxExclusive - 1);
            }
            let alias = table;
            let aliasIdx = cursor + 1;
            if (aliasIdx < endIdxExclusive && isKeyword(tokens[aliasIdx], 'AS')) {
                aliasIdx++;
            }
            const aliasTok = aliasIdx < endIdxExclusive ? tokens[aliasIdx] : undefined;
            if (isIdentTok(aliasTok)) {
                const unquoted = unquoteTSQLIdent(aliasTok.Text);
                if (aliasTok.Kind === 'QuotedIdentifier' || !FROM_JOIN_ALIAS_STOP_WORDS.has(unquoted.toUpperCase())) {
                    alias = unquoted;
                    cursor = aliasIdx;
                }
            }
            if (alias) {
                localAliases.add(alias.toLowerCase());
            }
            i = cursor;
        }
    }
    return localAliases;
}

function findMatchingCloseParenTokenIndex(tokens: readonly SqlToken[], openIdx: number): number {
    let depth = 0;
    for (let i = openIdx; i < tokens.length; i++) {
        if (tokens[i].Kind === 'Punctuation' && tokens[i].Text === '(') {
            depth++;
        } else if (tokens[i].Kind === 'Punctuation' && tokens[i].Text === ')') {
            depth--;
            if (depth === 0) {
                return i;
            }
        }
    }
    return tokens.length;
}

/**
 * Extracts all T-SQL scalar `@param` references (excluding `@@` system globals) and qualified
 * `[alias].[col]` references whose alias matches `targetAliases` or `targetAliasPrefixes` (e.g.
 * `_isa_0`, `__mj_rls_outer__`), while respecting inner subquery `FROM`/`JOIN` alias shadowing so
 * inner aliases that happen to share a name with an outer alias (e.g. inner `AuthorizationRole a`
 * inside outer `Artifact a`) are never mistaken for outer references.
 */
export function ExtractTSQLParameterAndAliasRefs(
    sql: string,
    targetAliases: ReadonlySet<string>,
    targetAliasPrefixes: readonly string[],
    dialect: SQLDialect
): ExtractedTSQLBarrierRefs {
    const tokens = significantTokens(sql, dialect);
    const paramNames = new Set<string>();
    const aliasColMap = new Map<
        string,
        {
            readonly Key: string;
            readonly Alias: string;
            readonly Column: string;
            readonly ArgName: string;
            readonly CallExpr: string;
        }
    >();
    let edits = EditSet.For(sql);

    const shadowStack: Array<{ readonly CloseIdx: number; readonly Aliases: ReadonlySet<string> }> = [];
    const rootLocalAliases = collectLocalSubqueryAliases(tokens, 0, tokens.length);
    if (rootLocalAliases.size > 0) {
        shadowStack.push({ CloseIdx: tokens.length, Aliases: rootLocalAliases });
    }

    const isShadowed = (aliasLower: string): boolean => {
        for (let s = shadowStack.length - 1; s >= 0; s--) {
            if (shadowStack[s].Aliases.has(aliasLower)) {
                return true;
            }
        }
        return false;
    };

    const matchesTargetAlias = (alias: string): boolean => {
        const lower = alias.toLowerCase();
        if (isShadowed(lower)) {
            return false;
        }
        if (targetAliases.has(lower)) {
            return true;
        }
        return targetAliasPrefixes.some(p => lower.startsWith(p.toLowerCase()));
    };

    for (let i = 0; i < tokens.length; i++) {
        while (shadowStack.length > 0 && i >= shadowStack[shadowStack.length - 1].CloseIdx) {
            shadowStack.pop();
        }
        const tok = tokens[i];
        if (tok.Kind === 'Punctuation' && tok.Text === '(' && isKeyword(tokens[i + 1], 'SELECT')) {
            const closeIdx = findMatchingCloseParenTokenIndex(tokens, i);
            const innerAliases = collectLocalSubqueryAliases(tokens, i + 1, closeIdx);
            if (innerAliases.size > 0) {
                shadowStack.push({ CloseIdx: closeIdx, Aliases: innerAliases });
            }
            continue;
        }
        if (tok.Kind === 'Word' && tok.Text.startsWith('@') && !tok.Text.startsWith('@@') && tok.Text.length > 1) {
            paramNames.add(tok.Text.slice(1));
            continue;
        }

        if (
            i + 2 < tokens.length &&
            (tok.Kind === 'Word' || tok.Kind === 'QuotedIdentifier') &&
            tokens[i + 1].Kind === 'Punctuation' &&
            tokens[i + 1].Text === '.' &&
            (tokens[i + 2].Kind === 'Word' || tokens[i + 2].Kind === 'QuotedIdentifier')
        ) {
            const alias = unquoteTSQLIdent(tok.Text);
            if (!matchesTargetAlias(alias)) {
                continue;
            }
            const col = unquoteTSQLIdent(tokens[i + 2].Text);
            const key = `${alias.toLowerCase()}.${col.toLowerCase()}`;
            const argName = `__mj_p_${sanitizeParamIdent(alias)}_${sanitizeParamIdent(col)}`;
            if (!aliasColMap.has(key)) {
                aliasColMap.set(key, {
                    Key: key,
                    Alias: alias,
                    Column: col,
                    ArgName: argName,
                    CallExpr: sql.slice(tok.Span.Start, tokens[i + 2].Span.End),
                });
            }
            edits = edits.Replace({ Start: tok.Span.Start, End: tokens[i + 2].Span.End }, `@${argName}`);
            i += 2;
        }
    }

    return {
        ParamNames: [...paramNames].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase())),
        AliasColumns: [...aliasColMap.values()].sort((a, b) => a.Key.localeCompare(b.Key)),
        RewrittenSQL: edits.IsEmpty ? sql : edits.Apply().Text,
    };
}

export interface ExtractedFromJoinAlias {
    readonly Schema: string | null;
    readonly Table: string;
    readonly Alias: string;
}

const FROM_JOIN_ALIAS_STOP_WORDS = new Set<string>([
    'WHERE',
    'ON',
    'INNER',
    'LEFT',
    'RIGHT',
    'FULL',
    'OUTER',
    'CROSS',
    'APPLY',
    'JOIN',
    'WITH',
    'GROUP',
    'ORDER',
    'HAVING',
    'UNION',
    'EXCEPT',
    'INTERSECT',
    'SET',
    'OPTION',
]);

/**
 * Extracts table and alias bindings from a `FROM`/`JOIN` SQL body fragment (with or without a
 * leading `FROM` keyword) using `SqlTokens.Lex` at parenthesis depth 0.
 * Handles `[schema].[Table] [alias]`, `[schema].[Table] AS [alias]`, unquoted names, and
 * unaliased tables cleanly so nested barrier UDFs never miss enclosing relation aliases.
 */
export function ExtractFromJoinTableAliases(
    fromJoinSQL: string,
    dialect: SQLDialect
): ExtractedFromJoinAlias[] {
    const tokens = significantTokens(fromJoinSQL, dialect);
    if (tokens.length === 0) {
        return [];
    }

    const results: ExtractedFromJoinAlias[] = [];
    const isIdentTok = (t: SqlToken | undefined): t is SqlToken =>
        t !== undefined && (t.Kind === 'Word' || t.Kind === 'QuotedIdentifier');

    const tryParseRelationAt = (startIdx: number): number => {
        if (tokens[startIdx]?.Kind === 'Punctuation' && tokens[startIdx].Text === '(') {
            const closeIdx = Math.min(findMatchingCloseParenTokenIndex(tokens, startIdx), tokens.length - 1);
            let aliasIdx = closeIdx + 1;
            if (isKeyword(tokens[aliasIdx], 'AS')) {
                aliasIdx++;
            }
            const aliasTok = tokens[aliasIdx];
            if (isIdentTok(aliasTok)) {
                const unquoted = unquoteTSQLIdent(aliasTok.Text);
                if (aliasTok.Kind === 'QuotedIdentifier' || !FROM_JOIN_ALIAS_STOP_WORDS.has(unquoted.toUpperCase())) {
                    results.push({ Schema: null, Table: '', Alias: unquoted });
                    return aliasIdx;
                }
            }
            return closeIdx;
        }
        if (!isIdentTok(tokens[startIdx])) {
            return startIdx;
        }
        let cursor = startIdx;
        let schema: string | null = null;
        let table = unquoteTSQLIdent(tokens[cursor].Text);
        if (
            tokens[cursor + 1]?.Kind === 'Punctuation' &&
            tokens[cursor + 1].Text === '.' &&
            isIdentTok(tokens[cursor + 2])
        ) {
            schema = table;
            table = unquoteTSQLIdent(tokens[cursor + 2].Text);
            cursor += 2;
        }
        if (tokens[cursor + 1]?.Kind === 'Punctuation' && tokens[cursor + 1].Text === '(') {
            cursor = Math.min(findMatchingCloseParenTokenIndex(tokens, cursor + 1), tokens.length - 1);
        }

        let alias = table;
        let aliasIdx = cursor + 1;
        if (isKeyword(tokens[aliasIdx], 'AS')) {
            aliasIdx++;
        }
        const aliasTok = tokens[aliasIdx];
        if (isIdentTok(aliasTok)) {
            const unquoted = unquoteTSQLIdent(aliasTok.Text);
            if (aliasTok.Kind === 'QuotedIdentifier' || !FROM_JOIN_ALIAS_STOP_WORDS.has(unquoted.toUpperCase())) {
                alias = unquoted;
                cursor = aliasIdx;
            }
        }

        if (table) {
            results.push({ Schema: schema, Table: table, Alias: alias });
        }
        return cursor;
    };

    let depth = 0;
    let expectRelation = true;
    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];
        if (tok.Kind === 'Punctuation' && tok.Text === '(' && !expectRelation) {
            depth++;
            expectRelation = false;
            continue;
        }
        if (tok.Kind === 'Punctuation' && tok.Text === ')') {
            if (depth > 0) depth--;
            continue;
        }
        if (depth !== 0) {
            continue;
        }
        if (
            isKeyword(tok, 'FROM') ||
            isKeyword(tok, 'JOIN') ||
            isKeyword(tok, 'APPLY') ||
            (tok.Kind === 'Punctuation' && tok.Text === ',')
        ) {
            expectRelation = true;
            continue;
        }
        if (expectRelation) {
            expectRelation = false;
            i = tryParseRelationAt(i);
        }
    }

    return results;
}
