import { EntityInfo } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import {
    EditSet,
    SqlTokens,
    type SqlToken,
} from '@memberjunction/sql-parser';
import {
    NamedQueryParameter,
    TypedQueryParameter,
    type TypedQueryParameterValue,
} from './typedQueryParameter.js';
import type { RowFilterBoundParameter } from './rowFilterParameters.js';

const RFC4122_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_COLUMN_BASE_TYPES = new Set<string>(['uniqueidentifier', 'uuid']);

/** Standard 8-4-4-4-12 canonical UUID string length. */
const UUID_STRING_LITERAL_BODY_LENGTH = 36;

/**
 * WeakMap cache for relation lookup maps keyed by the `allEntities` array reference.
 * Re-validates `.length` so in-place array growth (e.g. dynamic entity registration)
 * cleanly invalidates the cached map without leaking memory across providers.
 */
const relationLookupCache = new WeakMap<
    readonly EntityInfo[],
    { readonly Length: number; readonly Map: ReadonlyMap<string, EntityInfo> }
>();

export interface UUIDAutoParameterizationResult {
    readonly Clauses: readonly string[];
    readonly Parameters: readonly RowFilterBoundParameter[];
    readonly RewroteAny: boolean;
}

interface ParsedColumnRef {
    readonly ColumnExpr: string;
    readonly Qualifier: string | null;
    readonly ColumnName: string;
    readonly StartSpan: number;
    readonly EndSpan: number;
}

interface AliasScopeMap {
    readonly AliasToEntity: ReadonlyMap<string, EntityInfo>;
}

/**
 * Automatically parameterizes literal RFC-4122 UUID `IN (...)` / `NOT IN (...)` lists and
 * `=` / `<>` / `!=` equality predicates on confirmed UUID-typed entity columns inside RunView
 * user/view SQL filter fragments.
 *
 * - On SQL Server, rewrites `col [NOT] IN ('u1', ...)` to
 *   `col [NOT] IN (SELECT CAST([value] AS UNIQUEIDENTIFIER) FROM OPENJSON(@mj_pN))`
 *   with a fixed `nvarchar(max)` {@link TypedQueryParameter}, and rewrites `col = 'u1'` to
 *   `col = @mj_pN` with a `uniqueidentifier` {@link TypedQueryParameter}.
 * - On PostgreSQL, rewrites `col IN ('u1', ...)` to `col = ANY($N::uuid[])`,
 *   `col NOT IN ('u1', ...)` to `NOT (col = ANY($N::uuid[]))`, and `col = 'u1'` to `col = $N`.
 *
 * Uses `@memberjunction/sql-parser`'s `SqlTokens.Lex` and non-overlapping `EditSet`
 * so string literals, comments, quoted identifiers, and non-UUID columns (`NVARCHAR` strings that
 * happen to hold UUID-shaped text like `LinkedRecordID`) are never mis-cast or rewritten.
 */
export function AutoParameterizeLiteralUUIDs(
    clauses: readonly string[],
    entityInfo: EntityInfo,
    allEntities: readonly EntityInfo[],
    dialect: SQLDialect | null | undefined,
    startParameterIndex: number
): UUIDAutoParameterizationResult {
    if (!dialect || clauses.length === 0) {
        return { Clauses: clauses, Parameters: [], RewroteAny: false };
    }
    const platform = dialect.PlatformKey;
    if (platform !== 'sqlserver' && platform !== 'postgresql') {
        return { Clauses: clauses, Parameters: [], RewroteAny: false };
    }

    const entityByRelation = buildRelationLookupMap(allEntities);
    const params: RowFilterBoundParameter[] = [];
    const outputClauses: string[] = [];
    let rewroteAny = false;

    for (const clause of clauses) {
        if (!clause || !clause.includes("'")) {
            outputClauses.push(clause);
            continue;
        }
        const rewritten = rewriteSingleClause(
            clause,
            entityInfo,
            entityByRelation,
            dialect,
            startParameterIndex,
            params
        );
        if (rewritten !== clause) {
            rewroteAny = true;
        }
        outputClauses.push(rewritten);
    }

    return { Clauses: outputClauses, Parameters: params, RewroteAny: rewroteAny };
}

function buildRelationLookupMap(allEntities: readonly EntityInfo[]): ReadonlyMap<string, EntityInfo> {
    const cached = relationLookupCache.get(allEntities);
    if (cached && cached.Length === allEntities.length) {
        return cached.Map;
    }

    const map = new Map<string, EntityInfo>();
    for (const e of allEntities) {
        const schema = (e.SchemaName ?? '').trim().toLowerCase();
        const table = (e.BaseTable ?? '').trim().toLowerCase();
        const view = (e.BaseView ?? '').trim().toLowerCase();
        if (table) {
            if (schema) {
                map.set(`${schema}.${table}`, e);
            }
            if (!map.has(table)) {
                map.set(table, e);
            }
        }
        if (view) {
            if (schema) {
                map.set(`${schema}.${view}`, e);
            }
            if (!map.has(view)) {
                map.set(view, e);
            }
        }
    }
    relationLookupCache.set(allEntities, { Length: allEntities.length, Map: map });
    return map;
}

function unquoteSqlIdent(tokenText: string): string {
    if (tokenText.startsWith('[') && tokenText.endsWith(']') && tokenText.length >= 2) {
        return tokenText.slice(1, -1).replace(/\]\]/g, ']').trim().toLowerCase();
    }
    if (tokenText.startsWith('"') && tokenText.endsWith('"') && tokenText.length >= 2) {
        return tokenText.slice(1, -1).replace(/""/g, '"').trim().toLowerCase();
    }
    return tokenText.trim().toLowerCase();
}

function parseSingleQuotedUUID(token: SqlToken): string | null {
    if (token.Kind !== 'String') {
        return null;
    }
    let body = token.Text;
    if ((body.startsWith("N'") || body.startsWith("n'")) && body.endsWith("'")) {
        body = body.slice(2, -1);
    } else if (body.startsWith("'") && body.endsWith("'")) {
        body = body.slice(1, -1);
    } else {
        return null;
    }
    if (body.length !== UUID_STRING_LITERAL_BODY_LENGTH || !RFC4122_UUID_REGEX.test(body)) {
        return null;
    }
    return body;
}

function isIdentifierOrQuoted(token: SqlToken | undefined): boolean {
    return token !== undefined && (token.Kind === 'Word' || token.Kind === 'QuotedIdentifier');
}

function isKeywordWord(token: SqlToken | undefined, upperKeyword: string): boolean {
    return token !== undefined && token.Kind === 'Word' && token.Text.toUpperCase() === upperKeyword;
}

function parseColumnRefBackward(tokens: readonly SqlToken[], endIdx: number, clauseText: string): ParsedColumnRef | null {
    if (endIdx < 0 || !isIdentifierOrQuoted(tokens[endIdx])) {
        return null;
    }
    const colToken = tokens[endIdx];
    const colUpper = colToken.Text.toUpperCase();
    if (
        colToken.Kind === 'Word' &&
        (colUpper === 'AND' ||
            colUpper === 'OR' ||
            colUpper === 'NOT' ||
            colUpper === 'WHERE' ||
            colUpper === 'ON' ||
            colUpper === 'SELECT' ||
            colUpper === 'FROM' ||
            colUpper === 'NULL' ||
            colUpper === 'TRUE' ||
            colUpper === 'FALSE' ||
            colUpper === 'CASE' ||
            colUpper === 'WHEN' ||
            colUpper === 'THEN' ||
            colUpper === 'ELSE' ||
            colUpper === 'IN' ||
            colUpper === 'IS' ||
            colUpper === 'LIKE' ||
            colUpper === 'BETWEEN' ||
            colUpper === 'HAVING' ||
            colUpper === 'SET')
    ) {
        return null;
    }

    let firstIdx = endIdx;
    let qualifier: string | null = null;
    if (
        endIdx >= 2 &&
        tokens[endIdx - 1]?.Kind === 'Punctuation' &&
        tokens[endIdx - 1].Text === '.' &&
        isIdentifierOrQuoted(tokens[endIdx - 2])
    ) {
        qualifier = unquoteSqlIdent(tokens[endIdx - 2].Text);
        firstIdx = endIdx - 2;
        if (
            firstIdx >= 2 &&
            tokens[firstIdx - 1]?.Kind === 'Punctuation' &&
            tokens[firstIdx - 1].Text === '.' &&
            isIdentifierOrQuoted(tokens[firstIdx - 2])
        ) {
            firstIdx = firstIdx - 2;
        }
    }

    // Reject if preceded immediately by a dot, parameter sigil, literal, or closing paren of a scalar expression
    const before = firstIdx > 0 ? tokens[firstIdx - 1] : undefined;
    if (
        before &&
        ((before.Kind === 'Punctuation' && (before.Text === '.' || before.Text === ')' || before.Text === '@' || before.Text === '$')) ||
            (before.Kind === 'Operator' && (before.Text === '@' || before.Text === '$')) ||
            before.Kind === 'String' ||
            before.Kind === 'Number')
    ) {
        return null;
    }

    const startSpan = tokens[firstIdx].Span.Start;
    const endSpan = colToken.Span.End;
    return {
        ColumnExpr: clauseText.slice(startSpan, endSpan),
        Qualifier: qualifier,
        ColumnName: unquoteSqlIdent(colToken.Text),
        StartSpan: startSpan,
        EndSpan: endSpan,
    };
}

function isUuidColumnOnEntity(entity: EntityInfo | undefined, colNameLower: string): boolean {
    if (!entity || !entity.Fields) {
        return false;
    }
    // Use O(1) EntityInfo.FieldByName map when available; fall back to linear scan only for minimal test stubs.
    const field = typeof entity.FieldByName === 'function'
        ? entity.FieldByName(colNameLower)
        : entity.Fields.find(f => (f.Name ?? '').trim().toLowerCase() === colNameLower);
    if (!field || (field.IsVirtual && !field.IsComputed)) {
        return false;
    }
    const baseType = (field.Type ?? '').trim().toLowerCase();
    return UUID_COLUMN_BASE_TYPES.has(baseType);
}

/**
 * Collects table/view alias bindings from `FROM` and `JOIN` clauses within the scanned tokens
 * so subquery-qualified predicates (e.g. `cd.ConversationID = '...'`) resolve to the joined entity.
 */
function buildAliasScopeMap(
    tokens: readonly SqlToken[],
    entityInfo: EntityInfo,
    entityByRelation: ReadonlyMap<string, EntityInfo>
): AliasScopeMap {
    const aliasMap = new Map<string, EntityInfo>();
    if (entityInfo.BaseTable) {
        aliasMap.set(entityInfo.BaseTable.trim().toLowerCase(), entityInfo);
    }
    if (entityInfo.BaseView) {
        aliasMap.set(entityInfo.BaseView.trim().toLowerCase(), entityInfo);
    }

    for (let i = 0; i < tokens.length; i++) {
        if (!isKeywordWord(tokens[i], 'FROM') && !isKeywordWord(tokens[i], 'JOIN')) {
            continue;
        }
        let cursor = i + 1;
        if (!isIdentifierOrQuoted(tokens[cursor])) {
            continue;
        }
        let relationKey = unquoteSqlIdent(tokens[cursor].Text);
        if (
            tokens[cursor + 1]?.Kind === 'Punctuation' &&
            tokens[cursor + 1].Text === '.' &&
            isIdentifierOrQuoted(tokens[cursor + 2])
        ) {
            relationKey = `${relationKey}.${unquoteSqlIdent(tokens[cursor + 2].Text)}`;
            cursor += 2;
        }
        const matched = entityByRelation.get(relationKey);
        if (!matched) {
            continue;
        }
        const shortName = relationKey.includes('.') ? relationKey.split('.').pop()! : relationKey;
        aliasMap.set(shortName, matched);

        let aliasIdx = cursor + 1;
        if (isKeywordWord(tokens[aliasIdx], 'AS')) {
            aliasIdx++;
        }
        const aliasToken = tokens[aliasIdx];
        if (isIdentifierOrQuoted(aliasToken)) {
            const aliasLower = unquoteSqlIdent(aliasToken.Text);
            if (
                aliasLower !== 'where' &&
                aliasLower !== 'on' &&
                aliasLower !== 'inner' &&
                aliasLower !== 'left' &&
                aliasLower !== 'right' &&
                aliasLower !== 'full' &&
                aliasLower !== 'cross' &&
                aliasLower !== 'join' &&
                aliasLower !== 'group' &&
                aliasLower !== 'order' &&
                aliasLower !== 'union'
            ) {
                aliasMap.set(aliasLower, matched);
            }
        }
    }

    return { AliasToEntity: aliasMap };
}

function isConfirmedUUIDColumn(
    colRef: ParsedColumnRef,
    primaryEntity: EntityInfo,
    scope: AliasScopeMap
): boolean {
    if (!colRef.Qualifier) {
        return isUuidColumnOnEntity(primaryEntity, colRef.ColumnName);
    }
    const targetEntity = scope.AliasToEntity.get(colRef.Qualifier);
    return isUuidColumnOnEntity(targetEntity, colRef.ColumnName);
}

function matchEqualityComparisonOperator(
    tokens: readonly SqlToken[],
    idx: number
): { readonly OpEndIdx: number } | null {
    const tok = tokens[idx];
    if (!tok || tok.Kind !== 'Operator') {
        return null;
    }
    if (tok.Text === '=' || tok.Text === '<>' || tok.Text === '!=') {
        // Avoid matching the `=` half of `<=`, `>=`, or `!=` when lexed as two 1-char Operator tokens.
        const prev = idx > 0 ? tokens[idx - 1] : undefined;
        if (
            tok.Text === '=' &&
            prev &&
            prev.Kind === 'Operator' &&
            prev.Span.End === tok.Span.Start &&
            (prev.Text === '<' || prev.Text === '>' || prev.Text === '!')
        ) {
            return null;
        }
        return { OpEndIdx: idx };
    }
    const next = tokens[idx + 1];
    if (next && next.Kind === 'Operator' && tok.Span.End === next.Span.Start) {
        if ((tok.Text === '<' && next.Text === '>') || (tok.Text === '!' && next.Text === '=')) {
            return { OpEndIdx: idx + 1 };
        }
    }
    return null;
}

function rewriteSingleClause(
    clause: string,
    entityInfo: EntityInfo,
    entityByRelation: ReadonlyMap<string, EntityInfo>,
    dialect: SQLDialect,
    startParamIndex: number,
    paramsOut: RowFilterBoundParameter[]
): string {
    const lexed = SqlTokens.Lex(clause, dialect);
    const tokens = lexed.Tokens.filter(t => t.Kind !== 'Comment' && t.Kind !== 'Whitespace');
    if (tokens.length === 0) {
        return clause;
    }

    const scope = buildAliasScopeMap(tokens, entityInfo, entityByRelation);
    let edits = EditSet.For(clause);
    const platform = dialect.PlatformKey;

    const allocTypedParam = (sqlType: string, value: TypedQueryParameterValue): string => {
        const idx = startParamIndex + paramsOut.length;
        const ref = dialect.Binding.TypedParameter(idx, sqlType);
        paramsOut.push(new TypedQueryParameter(ref.Name, sqlType, value));
        return ref.Placeholder;
    };

    const allocNamedParam = (value: TypedQueryParameterValue): string => {
        const idx = startParamIndex + paramsOut.length;
        const placeholder = dialect.Binding.ParameterPlaceholder(idx);
        const name = placeholder.startsWith('@') ? placeholder.slice(1) : placeholder;
        paramsOut.push(new NamedQueryParameter(name, value));
        return placeholder;
    };

    for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i];

        // Pattern 1: `<colRef> [NOT] IN ('<uuid>', ...)`
        if (isKeywordWord(tok, 'IN')) {
            const hasNot = i >= 1 && isKeywordWord(tokens[i - 1], 'NOT');
            const colEndIdx = hasNot ? i - 2 : i - 1;
            const colRef = parseColumnRefBackward(tokens, colEndIdx, clause);
            if (!colRef || !isConfirmedUUIDColumn(colRef, entityInfo, scope)) {
                continue;
            }
            const lparen = tokens[i + 1];
            if (!lparen || lparen.Kind !== 'Punctuation' || lparen.Text !== '(') {
                continue;
            }
            const uuids: string[] = [];
            let cursor = i + 2;
            let validList = true;
            let expectComma = false;
            let rparenIdx = -1;
            while (cursor < tokens.length) {
                const cur = tokens[cursor];
                if (cur.Kind === 'Punctuation' && cur.Text === ')') {
                    rparenIdx = cursor;
                    break;
                }
                if (expectComma) {
                    if (cur.Kind === 'Punctuation' && cur.Text === ',') {
                        expectComma = false;
                        cursor++;
                        continue;
                    }
                    validList = false;
                    break;
                }
                const uuid = parseSingleQuotedUUID(cur);
                if (!uuid) {
                    validList = false;
                    break;
                }
                uuids.push(uuid);
                expectComma = true;
                cursor++;
            }
            if (!validList || rparenIdx === -1 || uuids.length === 0 || !expectComma) {
                continue;
            }

            const replaceEnd = tokens[rparenIdx].Span.End;
            let replacementText: string;
            if (platform === 'sqlserver') {
                const placeholder = allocTypedParam('nvarchar(max)', JSON.stringify(uuids));
                const notPrefix = hasNot ? 'NOT ' : '';
                replacementText = `${colRef.ColumnExpr} ${notPrefix}IN (SELECT CAST([__mj_oj].[value] AS UNIQUEIDENTIFIER) FROM OPENJSON(${placeholder}) AS [__mj_oj])`;
            } else {
                const pgArrayLiteral = `{${uuids.join(',')}}`;
                const placeholder = allocTypedParam('uuid[]', pgArrayLiteral);
                const anyExpr = `${colRef.ColumnExpr} = ANY(${placeholder})`;
                replacementText = hasNot ? `NOT (${anyExpr})` : anyExpr;
            }
            edits = edits.Replace({ Start: colRef.StartSpan, End: replaceEnd }, replacementText);
            i = rparenIdx;
            continue;
        }

        // Pattern 2: `<colRef> (= | <> | !=) '<uuid>'`
        const eqMatch = matchEqualityComparisonOperator(tokens, i);
        if (eqMatch) {
            const rhsIdx = eqMatch.OpEndIdx + 1;
            const rhs = tokens[rhsIdx];
            if (!rhs) {
                continue;
            }
            // Reject if RHS has trailing string concatenation or explicit type cast
            const afterRhs = tokens[rhsIdx + 1];
            if (
                afterRhs &&
                afterRhs.Kind === 'Operator' &&
                (afterRhs.Text === '+' ||
                    afterRhs.Text === '|' ||
                    afterRhs.Text === '||' ||
                    afterRhs.Text === '-' ||
                    afterRhs.Text === ':' ||
                    afterRhs.Text === '::')
            ) {
                continue;
            }
            if (afterRhs && afterRhs.Kind === 'Punctuation' && afterRhs.Text === ':') {
                continue;
            }
            const uuid = parseSingleQuotedUUID(rhs);
            if (!uuid) {
                continue;
            }
            const colRef = parseColumnRefBackward(tokens, i - 1, clause);
            if (!colRef || !isConfirmedUUIDColumn(colRef, entityInfo, scope)) {
                continue;
            }

            const placeholder = platform === 'sqlserver'
                ? allocTypedParam('uniqueidentifier', uuid)
                : allocNamedParam(uuid);
            edits = edits.Replace(rhs.Span, placeholder);
            i = rhsIdx;
        }
    }

    return edits.IsEmpty ? clause : edits.Apply().Text;
}
