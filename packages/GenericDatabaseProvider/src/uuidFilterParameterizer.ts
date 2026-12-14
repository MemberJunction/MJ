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
 * Upper bound on distinct UUIDs in a SQL Server `IN (...)` / `NOT IN (...)` filter before
 * switching from fixed power-of-2 padded scalar parameter lists (`@mj_p0..@mj_p{K-1}`) to
 * `OPENJSON(@mj_pN)`. Power-of-2 buckets (`1` via `=`/`<>`, plus `2`, `4`, `8`, `16`, `32`)
 * bound plan-cache growth to 6 plans total per query shape while giving SQL Server exact scalar
 * cardinality and B-tree index seek plans instead of `OPENJSON`'s 50-row TVF table-scan estimate.
 */
const SQLSERVER_POWER_OF_TWO_BUCKET_MAX = 32;

const SQL_CAST_UUID_TYPE_NAMES = new Set<string>(['UNIQUEIDENTIFIER', 'UUID']);

const REVERSED_LHS_SQL_KEYWORD_BOUNDARIES = new Set<string>([
    'AND',
    'OR',
    'NOT',
    'WHERE',
    'ON',
    'WHEN',
    'THEN',
    'ELSE',
    'CASE',
    'HAVING',
    'IF',
]);

const RESERVED_COLUMN_KEYWORDS = new Set<string>([
    'AND',
    'OR',
    'NOT',
    'WHERE',
    'ON',
    'SELECT',
    'FROM',
    'NULL',
    'TRUE',
    'FALSE',
    'CASE',
    'WHEN',
    'THEN',
    'ELSE',
    'IN',
    'IS',
    'LIKE',
    'BETWEEN',
    'HAVING',
    'SET',
]);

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
 * - On SQL Server, rewrites `col IN ('u1')` / `col NOT IN ('u1')` to scalar `col = @mj_pN` /
 *   `col <> @mj_pN` (`uniqueidentifier`), `2..32` distinct UUIDs to fixed power-of-2 padded
 *   `col [NOT] IN (@mj_p0, ..., @mj_p{K-1})` buckets (`2`, `4`, `8`, `16`, `32`) for index-seek
 *   plan stability, `> 32` distinct UUIDs to `OPENJSON(@mj_pN)` (`nvarchar(max)`), and `=`,
 *   `<>`, `!=` comparisons (forward or reversed, bare or `CAST`/`CONVERT` to UUID) to `@mj_pN`
 *   with a `uniqueidentifier` {@link TypedQueryParameter}.
 * - On PostgreSQL, rewrites `col IN ('u1', ...)` to `col = ANY($N::uuid[])`,
 *   `col NOT IN ('u1', ...)` to `NOT (col = ANY($N::uuid[]))`, and `=`/`<>`/`!=` to `$N`.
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
    if (colToken.Kind === 'Word' && RESERVED_COLUMN_KEYWORDS.has(colUpper)) {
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

/**
 * Forward counterpart of {@link parseColumnRefBackward} for reversed literal comparisons
 * (`'<uuid>' = colRef`). Tracks the consumed token end index so callers advance cleanly.
 */
function parseColumnRefForward(
    tokens: readonly SqlToken[],
    startIdx: number,
    clauseText: string
): (ParsedColumnRef & { readonly EndTokenIdx: number }) | null {
    const firstTok = tokens[startIdx];
    if (!isIdentifierOrQuoted(firstTok)) {
        return null;
    }
    if (firstTok.Kind === 'Word' && RESERVED_COLUMN_KEYWORDS.has(firstTok.Text.toUpperCase())) {
        return null;
    }

    let cursor = startIdx;
    let qualifier: string | null = null;
    for (let hop = 0; hop < 2; hop++) {
        if (
            tokens[cursor + 1]?.Kind === 'Punctuation' &&
            tokens[cursor + 1].Text === '.' &&
            isIdentifierOrQuoted(tokens[cursor + 2])
        ) {
            qualifier = unquoteSqlIdent(tokens[cursor].Text);
            cursor += 2;
        } else {
            break;
        }
    }

    const colToken = tokens[cursor];
    if (!colToken || (colToken.Kind === 'Word' && RESERVED_COLUMN_KEYWORDS.has(colToken.Text.toUpperCase()))) {
        return null;
    }

    const after = tokens[cursor + 1];
    if (
        after &&
        ((after.Kind === 'Punctuation' && (after.Text === '.' || after.Text === '(' || after.Text === ':')) ||
            hasBinaryConcatOrCastOperator(after) ||
            after.Kind === 'String' ||
            after.Kind === 'Number')
    ) {
        return null;
    }

    const startSpan = firstTok.Span.Start;
    const endSpan = colToken.Span.End;
    return {
        ColumnExpr: clauseText.slice(startSpan, endSpan),
        Qualifier: qualifier,
        ColumnName: unquoteSqlIdent(colToken.Text),
        StartSpan: startSpan,
        EndSpan: endSpan,
        EndTokenIdx: cursor,
    };
}

function hasBinaryConcatOrCastOperator(token: SqlToken | undefined): boolean {
    if (!token) {
        return false;
    }
    if (token.Kind === 'Operator') {
        return (
            token.Text === '+' ||
            token.Text === '|' ||
            token.Text === '||' ||
            token.Text === '-' ||
            token.Text === ':' ||
            token.Text === '::'
        );
    }
    return token.Kind === 'Punctuation' && token.Text === ':';
}

function isPrecededByUnsafeLiteralContext(token: SqlToken | undefined): boolean {
    if (!token) {
        return false;
    }
    if (hasBinaryConcatOrCastOperator(token)) {
        return true;
    }
    if (token.Kind === 'Punctuation') {
        return token.Text !== '(' && token.Text !== ',';
    }
    if (token.Kind === 'String' || token.Kind === 'Number' || token.Kind === 'QuotedIdentifier') {
        return true;
    }
    if (token.Kind === 'Word') {
        return !REVERSED_LHS_SQL_KEYWORD_BOUNDARIES.has(token.Text.toUpperCase());
    }
    return true;
}

/**
 * Parses a literal UUID expression starting at `startIdx`:
 * - `'uuid'` / `N'uuid'`
 * - `CAST('uuid' AS UNIQUEIDENTIFIER)` / `CAST('uuid' AS UUID)`
 * - `CONVERT(UNIQUEIDENTIFIER, 'uuid')` / `CONVERT(UUID, 'uuid')`
 */
function parseUuidLiteralExpression(
    tokens: readonly SqlToken[],
    startIdx: number
): { readonly Uuid: string; readonly EndIdx: number } | null {
    const direct = tokens[startIdx];
    if (!direct) {
        return null;
    }
    const directUuid = parseSingleQuotedUUID(direct);
    if (directUuid) {
        return { Uuid: directUuid, EndIdx: startIdx };
    }

    // CAST('<uuid>' AS UNIQUEIDENTIFIER|UUID)
    if (
        isKeywordWord(direct, 'CAST') &&
        tokens[startIdx + 1]?.Kind === 'Punctuation' &&
        tokens[startIdx + 1].Text === '(' &&
        isKeywordWord(tokens[startIdx + 3], 'AS') &&
        tokens[startIdx + 4]?.Kind === 'Word' &&
        SQL_CAST_UUID_TYPE_NAMES.has(tokens[startIdx + 4].Text.toUpperCase()) &&
        tokens[startIdx + 5]?.Kind === 'Punctuation' &&
        tokens[startIdx + 5].Text === ')'
    ) {
        const castUuid = parseSingleQuotedUUID(tokens[startIdx + 2]);
        if (castUuid) {
            return { Uuid: castUuid, EndIdx: startIdx + 5 };
        }
    }

    // CONVERT(UNIQUEIDENTIFIER|UUID, '<uuid>')
    if (
        isKeywordWord(direct, 'CONVERT') &&
        tokens[startIdx + 1]?.Kind === 'Punctuation' &&
        tokens[startIdx + 1].Text === '(' &&
        tokens[startIdx + 2]?.Kind === 'Word' &&
        SQL_CAST_UUID_TYPE_NAMES.has(tokens[startIdx + 2].Text.toUpperCase()) &&
        tokens[startIdx + 3]?.Kind === 'Punctuation' &&
        tokens[startIdx + 3].Text === ',' &&
        tokens[startIdx + 5]?.Kind === 'Punctuation' &&
        tokens[startIdx + 5].Text === ')'
    ) {
        const convertUuid = parseSingleQuotedUUID(tokens[startIdx + 4]);
        if (convertUuid) {
            return { Uuid: convertUuid, EndIdx: startIdx + 5 };
        }
    }

    return null;
}

function deduplicateUuidsPreserveOrder(uuids: readonly string[]): string[] {
    const seen = new Set<string>();
    const unique: string[] = [];
    for (const u of uuids) {
        const key = u.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            unique.push(u);
        }
    }
    return unique;
}

function computeSQLServerBucketSize(uniqueCount: number): number {
    let bucket = 2;
    while (bucket < uniqueCount && bucket < SQLSERVER_POWER_OF_TWO_BUCKET_MAX) {
        bucket *= 2;
    }
    return bucket;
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

function bindScalarUuidParameter(
    platform: 'sqlserver' | 'postgresql',
    uuid: string,
    allocTypedParam: (sqlType: string, value: TypedQueryParameterValue) => string,
    allocNamedParam: (value: TypedQueryParameterValue) => string
): string {
    return platform === 'sqlserver'
        ? allocTypedParam('uniqueidentifier', uuid)
        : allocNamedParam(uuid);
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
                const parsedItem = parseUuidLiteralExpression(tokens, cursor);
                if (!parsedItem) {
                    validList = false;
                    break;
                }
                uuids.push(parsedItem.Uuid);
                expectComma = true;
                cursor = parsedItem.EndIdx + 1;
            }
            if (!validList || rparenIdx === -1 || uuids.length === 0 || !expectComma) {
                continue;
            }

            const uniqueUuids = deduplicateUuidsPreserveOrder(uuids);
            const replaceEnd = tokens[rparenIdx].Span.End;
            let replacementText: string;
            if (platform === 'sqlserver') {
                if (uniqueUuids.length === 1) {
                    const placeholder = allocTypedParam('uniqueidentifier', uniqueUuids[0]);
                    const eqOp = hasNot ? '<>' : '=';
                    replacementText = `${colRef.ColumnExpr} ${eqOp} ${placeholder}`;
                } else if (uniqueUuids.length <= SQLSERVER_POWER_OF_TWO_BUCKET_MAX) {
                    const bucketSize = computeSQLServerBucketSize(uniqueUuids.length);
                    const lastUuid = uniqueUuids[uniqueUuids.length - 1];
                    const placeholders: string[] = [];
                    for (let idx = 0; idx < bucketSize; idx++) {
                        const value = idx < uniqueUuids.length ? uniqueUuids[idx] : lastUuid;
                        placeholders.push(allocTypedParam('uniqueidentifier', value));
                    }
                    const notPrefix = hasNot ? 'NOT ' : '';
                    replacementText = `${colRef.ColumnExpr} ${notPrefix}IN (${placeholders.join(', ')})`;
                } else {
                    const placeholder = allocTypedParam('nvarchar(max)', JSON.stringify(uniqueUuids));
                    const notPrefix = hasNot ? 'NOT ' : '';
                    replacementText = `${colRef.ColumnExpr} ${notPrefix}IN (SELECT CAST([__mj_oj].[value] AS UNIQUEIDENTIFIER) FROM OPENJSON(${placeholder}) AS [__mj_oj])`;
                }
            } else {
                const pgArrayLiteral = `{${uniqueUuids.join(',')}}`;
                const placeholder = allocTypedParam('uuid[]', pgArrayLiteral);
                const anyExpr = `${colRef.ColumnExpr} = ANY(${placeholder})`;
                replacementText = hasNot ? `NOT (${anyExpr})` : anyExpr;
            }
            edits = edits.Replace({ Start: colRef.StartSpan, End: replaceEnd }, replacementText);
            i = rparenIdx;
            continue;
        }

        // Pattern 2: Forward `<colRef> (= | <> | !=) <uuidExpr>`
        const eqMatch = matchEqualityComparisonOperator(tokens, i);
        if (eqMatch) {
            const rhsStartIdx = eqMatch.OpEndIdx + 1;
            const rhsUuid = parseUuidLiteralExpression(tokens, rhsStartIdx);
            if (!rhsUuid || hasBinaryConcatOrCastOperator(tokens[rhsUuid.EndIdx + 1])) {
                continue;
            }
            const colRef = parseColumnRefBackward(tokens, i - 1, clause);
            if (!colRef || !isConfirmedUUIDColumn(colRef, entityInfo, scope)) {
                continue;
            }

            const placeholder = bindScalarUuidParameter(platform, rhsUuid.Uuid, allocTypedParam, allocNamedParam);
            const rhsSpan = {
                Start: tokens[rhsStartIdx].Span.Start,
                End: tokens[rhsUuid.EndIdx].Span.End,
            };
            edits = edits.Replace(rhsSpan, placeholder);
            i = rhsUuid.EndIdx;
            continue;
        }

        // Pattern 3: Reversed `<uuidExpr> (= | <> | !=) <colRef>`
        const lhsUuid = parseUuidLiteralExpression(tokens, i);
        if (lhsUuid && !isPrecededByUnsafeLiteralContext(tokens[i - 1])) {
            const revEqMatch = matchEqualityComparisonOperator(tokens, lhsUuid.EndIdx + 1);
            if (revEqMatch) {
                const colRef = parseColumnRefForward(tokens, revEqMatch.OpEndIdx + 1, clause);
                if (colRef && isConfirmedUUIDColumn(colRef, entityInfo, scope)) {
                    const placeholder = bindScalarUuidParameter(platform, lhsUuid.Uuid, allocTypedParam, allocNamedParam);
                    const lhsSpan = {
                        Start: tokens[i].Span.Start,
                        End: tokens[lhsUuid.EndIdx].Span.End,
                    };
                    edits = edits.Replace(lhsSpan, placeholder);
                    i = colRef.EndTokenIdx;
                }
            }
        }
    }

    return edits.IsEmpty ? clause : edits.Apply().Text;
}
