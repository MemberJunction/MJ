import type { DatabasePlatform, EntityInfo } from '@memberjunction/core';
import { SQLServerDialect, type SQLParserDialect } from '@memberjunction/sql-dialect';
import { LexSQL, SignificantTokens } from '@memberjunction/sql-parser';

/**
 * One direct dependency edge returned by a platform's live-catalog view graph query.
 */
export interface RLSViewGraphEdgeRow {
    SrcSchema: string;
    SrcObject: string;
    SrcType?: string | null;
    RefServer?: string | null;
    RefDatabase?: string | null;
    RefSchema?: string | null;
    RefObject?: string | null;
    RefType?: string | null;
    IsUnresolvable?: boolean | number | null;
}

/**
 * One active database security policy returned by a platform's live-catalog query.
 */
export interface RLSViewGraphPolicyRow {
    TableSchema: string;
    TableName: string;
    PolicyName: string;
    IsMJPolicy: boolean | number;
}

/**
 * Per-object definition flags returned by a platform's live-catalog query.
 */
export interface RLSViewGraphAnnotationRow {
    SchemaName: string;
    ObjectName: string;
    IsRLSWrapper: boolean | number;
    HasSessionOrVolatileFn: boolean | number;
    IsUnresolvable?: boolean | number | null;
}

/**
 * Raw payload returned by a platform provider's `LoadRLSViewGraph` override.
 */
export interface RLSViewGraphRawData {
    Platform: DatabasePlatform;
    CatalogStamp: string;
    Edges: readonly RLSViewGraphEdgeRow[];
    Policies: readonly RLSViewGraphPolicyRow[];
    Annotations: readonly RLSViewGraphAnnotationRow[];
    /**
     * Schemas on which the runtime DB login has `VIEW DEFINITION` (SQL Server). When provided,
     * `ResolveReachable` fails closed on any reached object outside this set because
     * `sys.security_policies` hides policies in schemas without `VIEW DEFINITION`.
     */
    ReadableSchemas?: readonly string[];
    /**
     * User schemas in the database that could hold a security policy but on which the runtime
     * login lacks `VIEW DEFINITION` (SQL Server). Because `sys.security_policies` filters by the
     * policy's schema rather than the target table's schema, a non-empty list means policy
     * visibility is incomplete and cross-user query cache sharing must fail closed to per-user.
     */
    UnreadablePolicySchemas?: readonly string[];
    /**
     * Non-system custom functions present in the database (PostgreSQL). Used to fail closed when
     * a query invokes a custom function shadowing a built-in name or uses PostgreSQL dot-notation
     * (`r.my_fn`) to invoke a function taking a single composite/table/view row argument.
     */
    CustomFunctions?: readonly { FuncName: string; TakesSingleCompositeArg?: boolean | number }[];
}

/**
 * Result of walking the live-catalog view graph from one or more root relations.
 */
export interface RLSViewGraphResolution {
    /** Lowercased `schema.table` keys reached transitively from the root relations. */
    ReachableTables: ReadonlySet<string>;
    /** Lowercased `schema.view` keys of MJ RLS wrapper views reached (e.g. `__mj.vwagentchannelparticipants`). */
    ReachableRLSWrapperViews: ReadonlySet<string>;
    /** True when any reached view/function could not be resolved cleanly. */
    HasUnresolvable: boolean;
    /** Lowercased `schema.object` names that caused `HasUnresolvable`. */
    UnresolvableNodes: readonly string[];
    /** True when any non-wrapper view or function uses session-context or time/role-volatile functions. */
    UsesSessionOrVolatileFunction: boolean;
    /** Lowercased `schema.object` names that caused `UsesSessionOrVolatileFunction`. */
    SessionOrVolatileNodes: readonly string[];
    /** True when any reached table has an enabled security policy not created by MemberJunction. */
    HasCustomPolicy: boolean;
    /** Lowercased `schema.table` names that caused `HasCustomPolicy`. */
    CustomPolicyTables: readonly string[];
}

/**
 * JSON-serializable diagnostics summary of the loaded live-catalog view graph.
 */
export interface RLSViewGraphDiagnostics {
    Platform: DatabasePlatform;
    CatalogStamp: string;
    LoadedAt: string;
    KnownObjectCount: number;
    EdgeCount: number;
    UnresolvableCount: number;
    UnresolvableObjects: readonly string[];
    RLSWrapperViews: readonly string[];
    SessionOrVolatileObjects: readonly string[];
    TablesWithCustomPolicy: readonly string[];
    TablesWithAnyPolicyCount: number;
    UnreadablePolicySchemas: readonly string[];
}

const PG_HIERARCHY_FN_PREFIX = 'fn_';
const PG_HIERARCHY_FN_SUFFIX = '_get_hierarchy_meta';

const DEFAULT_LEX_DIALECT = new SQLServerDialect();

const SESSION_OR_VOLATILE_CALL_FUNCTIONS = new Set([
    'session_context',
    'current_setting',
    'getdate',
    'getutcdate',
    'sysutcdatetime',
    'sysdatetimeoffset',
    'sysdatetime',
    'context_info',
    'now',
    'clock_timestamp',
    'statement_timestamp',
    'transaction_timestamp',
    'timeofday',
    'is_member',
    'pg_has_role',
    'user_name',
    'suser_sname',
    'suser_name',
    'original_login',
    'random',
    'rand',
    'newid',
    'newsequentialid',
    'gen_random_uuid',
    'uuid_generate_v4',
]);

const SESSION_OR_VOLATILE_NILADIC_KEYWORDS = new Set([
    'current_timestamp',
    'current_date',
    'current_time',
    'localtime',
    'localtimestamp',
    'current_user',
    'session_user',
    'system_user',
    'current_role',
]);

/** Removes SQL identifier quotes (`"..."`, `[...]`, or `` `...` ``) and unescapes doubled quotes. */
export function UnquoteSQLIdentifier(text: string): string {
    const trimmed = text.trim();
    if (trimmed.length >= 2) {
        if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
            return trimmed.slice(1, -1).replace(/""/g, '"').trim();
        }
        if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
            return trimmed.slice(1, -1).replace(/\]\]/g, ']').trim();
        }
        if (trimmed.startsWith('`') && trimmed.endsWith('`')) {
            return trimmed.slice(1, -1).replace(/``/g, '`').trim();
        }
    }
    return trimmed;
}

/** Normalizes `schema` and `object` into a canonical lowercased `schema.object` key. */
export function NormalizeCatalogObjectKey(schema: string, objectName: string): string {
    return `${schema.trim().toLowerCase()}.${objectName.trim().toLowerCase()}`;
}

/**
 * Strips SQL comments and string literals using {@link LexSQL} so quoted identifiers (such as
 * `[Role's Name]` or `"Role's Name"`) are never misread as string literals.
 */
export function StripSQLStringsAndComments(sql: string, dialect?: SQLParserDialect): string {
    const tokens = LexSQL(sql, dialect ?? DEFAULT_LEX_DIALECT);
    let result = '';
    for (const token of tokens) {
        if (token.Kind === 'comment') {
            result += ' ';
        } else if (token.Kind === 'string') {
            result += "''";
        } else {
            result += token.Text;
        }
    }
    return result;
}

/**
 * Returns true when SQL text (a rendered query, view body, or RLS filter) calls a session-context
 * or time/login-volatile function that makes cross-caller cache sharing unsafe, or when the SQL
 * contains an unterminated literal/comment or PostgreSQL Unicode-escaped identifier.
 */
export function ContainsSessionOrVolatileFunction(
    sql: string | null | undefined,
    dialect?: SQLParserDialect
): boolean {
    if (!sql || sql.trim().length === 0) {
        return false;
    }
    const rawTokens = LexSQL(sql, dialect ?? DEFAULT_LEX_DIALECT);
    for (const token of rawTokens) {
        if (token.Unterminated) {
            return true;
        }
    }
    const tokens = SignificantTokens(rawTokens);
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i];
        if (
            token.Kind === 'word' &&
            token.Text.toUpperCase() === 'U' &&
            tokens[i + 1]?.Text === '&' &&
            tokens[i + 2]?.Kind === 'identifier'
        ) {
            return true;
        }
        if (token.Kind !== 'word' && token.Kind !== 'identifier') {
            continue;
        }
        const name = (token.Kind === 'identifier' ? UnquoteSQLIdentifier(token.Text) : token.Text).toLowerCase();
        if (tokens[i + 1]?.Kind === 'open') {
            if (SESSION_OR_VOLATILE_CALL_FUNCTIONS.has(name)) {
                return true;
            }
        } else if (token.Kind === 'word' && SESSION_OR_VOLATILE_NILADIC_KEYWORDS.has(name)) {
            return true;
        }
    }
    return false;
}

function isUpperASCII(code: number): boolean {
    return code >= 65 && code <= 90;
}

function isLowerASCII(code: number): boolean {
    return code >= 97 && code <= 122;
}

function isDigitASCII(code: number): boolean {
    return code >= 48 && code <= 57;
}

/**
 * Converts a PascalCase/camelCase identifier into PostgreSQL snake_case matching MJ CodeGen
 * (e.g. `AIAgentCategory` → `ai_agent_category`, `APIScope` → `api_scope`, `Task` → `task`).
 * Implemented as a linear-time scan to avoid polynomial regex backtracking on long uppercase runs.
 */
export function ToSnakeCaseIdentifier(name: string): string {
    let out = '';
    for (let i = 0; i < name.length; i++) {
        const code = name.charCodeAt(i);
        if (i > 0 && isUpperASCII(code)) {
            const prev = name.charCodeAt(i - 1);
            const next = i + 1 < name.length ? name.charCodeAt(i + 1) : 0;
            if (isLowerASCII(prev) || isDigitASCII(prev) || (isUpperASCII(prev) && isLowerASCII(next))) {
                out += '_';
            }
        }
        out += isUpperASCII(code) ? String.fromCharCode(code + 32) : name[i];
    }
    return out;
}

/**
 * Matches a CodeGen-generated PostgreSQL hierarchy function (`fn_<table>_<field>_get_hierarchy_meta`)
 * to its target entity's lowercased `schema.table` key. Returns `null` for any other function.
 */
export function MatchPostgreSQLHierarchyFunction(
    schemaName: string,
    funcName: string,
    entities: readonly EntityInfo[]
): string | null {
    const lowerFunc = funcName.trim().toLowerCase();
    if (!lowerFunc.startsWith(PG_HIERARCHY_FN_PREFIX) || !lowerFunc.endsWith(PG_HIERARCHY_FN_SUFFIX)) {
        return null;
    }
    const middle = lowerFunc.slice(PG_HIERARCHY_FN_PREFIX.length, lowerFunc.length - PG_HIERARCHY_FN_SUFFIX.length);
    if (middle.length === 0) {
        return null;
    }
    const schemaLower = schemaName.trim().toLowerCase();
    let bestMatch: { tableKey: string; snakeLen: number } | null = null;
    for (const entity of entities) {
        if (!entity.BaseTable || entity.SchemaName.trim().toLowerCase() !== schemaLower) {
            continue;
        }
        const tableSnake = ToSnakeCaseIdentifier(entity.BaseTable);
        if (middle.startsWith(`${tableSnake}_`) && (!bestMatch || tableSnake.length > bestMatch.snakeLen)) {
            bestMatch = {
                tableKey: NormalizeCatalogObjectKey(entity.SchemaName, entity.BaseTable),
                snakeLen: tableSnake.length,
            };
        }
    }
    return bestMatch?.tableKey ?? null;
}

/**
 * Immutable snapshot of the live database view-dependency and security-policy graph.
 * Designed for reuse by both `RunQuery` and `RunView` cache posture resolution.
 */
export class RLSViewGraph {
    public readonly Platform: DatabasePlatform;
    public readonly CatalogStamp: string;
    public readonly LoadedAt: string;
    public readonly KnownObjects: ReadonlySet<string>;
    public readonly DirectEdges: ReadonlyMap<string, ReadonlySet<string>>;
    public readonly UnresolvableObjects: ReadonlySet<string>;
    public readonly SessionOrVolatileObjects: ReadonlySet<string>;
    public readonly RLSWrapperViews: ReadonlySet<string>;
    public readonly TablesWithCustomPolicy: ReadonlySet<string>;
    public readonly TablesWithAnyPolicy: ReadonlySet<string>;
    public readonly ReadableSchemas: ReadonlySet<string> | null;
    public readonly UnreadablePolicySchemas: ReadonlySet<string>;
    public readonly CustomFunctionNames: ReadonlySet<string>;
    public readonly CompositeArgFunctionNames: ReadonlySet<string>;

    public get HasIncompletePolicyVisibility(): boolean {
        return this.UnreadablePolicySchemas.size > 0;
    }

    constructor(init: {
        Platform: DatabasePlatform;
        CatalogStamp: string;
        LoadedAt: string;
        KnownObjects: ReadonlySet<string>;
        DirectEdges: ReadonlyMap<string, ReadonlySet<string>>;
        UnresolvableObjects: ReadonlySet<string>;
        SessionOrVolatileObjects: ReadonlySet<string>;
        RLSWrapperViews: ReadonlySet<string>;
        TablesWithCustomPolicy: ReadonlySet<string>;
        TablesWithAnyPolicy: ReadonlySet<string>;
        ReadableSchemas: ReadonlySet<string> | null;
        UnreadablePolicySchemas: ReadonlySet<string>;
        CustomFunctionNames: ReadonlySet<string>;
        CompositeArgFunctionNames: ReadonlySet<string>;
    }) {
        this.Platform = init.Platform;
        this.CatalogStamp = init.CatalogStamp;
        this.LoadedAt = init.LoadedAt;
        this.KnownObjects = init.KnownObjects;
        this.DirectEdges = init.DirectEdges;
        this.UnresolvableObjects = init.UnresolvableObjects;
        this.SessionOrVolatileObjects = init.SessionOrVolatileObjects;
        this.RLSWrapperViews = init.RLSWrapperViews;
        this.TablesWithCustomPolicy = init.TablesWithCustomPolicy;
        this.TablesWithAnyPolicy = init.TablesWithAnyPolicy;
        this.ReadableSchemas = init.ReadableSchemas;
        this.UnreadablePolicySchemas = init.UnreadablePolicySchemas;
        this.CustomFunctionNames = init.CustomFunctionNames;
        this.CompositeArgFunctionNames = init.CompositeArgFunctionNames;
    }

    /**
     * Transitively resolves every base table, RLS wrapper view, and fail-closed condition reachable
     * from `roots` (each a lowercased `schema.object` key).
     */
    public ResolveReachable(
        roots: readonly string[],
        knownBaseTables?: ReadonlySet<string>
    ): RLSViewGraphResolution {
        const reachableTables = new Set<string>();
        const reachableRLSWrapperViews = new Set<string>();
        const unresolvableNodes: string[] = [];
        const sessionOrVolatileNodes: string[] = [];
        const customPolicyTables: string[] = [];
        const visited = new Set<string>();
        const queue: string[] = [];

        for (const root of roots) {
            const key = root.trim().toLowerCase();
            if (key.length > 0 && !visited.has(key)) {
                visited.add(key);
                queue.push(key);
            }
        }

        while (queue.length > 0) {
            const current = queue.shift()!;
            if (this.UnresolvableObjects.has(current)) {
                unresolvableNodes.push(current);
            }
            if (this.ReadableSchemas !== null) {
                const dotIdx = current.indexOf('.');
                const schema = dotIdx > 0 ? current.slice(0, dotIdx) : '';
                if (!schema || !this.ReadableSchemas.has(schema)) {
                    unresolvableNodes.push(current);
                }
            }
            const isWrapper = this.RLSWrapperViews.has(current);
            if (isWrapper) {
                reachableRLSWrapperViews.add(current);
            } else if (this.SessionOrVolatileObjects.has(current)) {
                sessionOrVolatileNodes.push(current);
            }
            if (this.TablesWithCustomPolicy.has(current)) {
                customPolicyTables.push(current);
            }

            const edges = this.DirectEdges.get(current);
            if (edges && edges.size > 0) {
                for (const target of edges) {
                    if (!visited.has(target)) {
                        visited.add(target);
                        queue.push(target);
                    }
                }
            } else if (this.KnownObjects.has(current)) {
                // Known view/TVF with no edges (e.g. constant SELECT 1) — nothing further to walk.
            } else if (knownBaseTables && !knownBaseTables.has(current) && !this.TablesWithAnyPolicy.has(current)) {
                // Object is neither a known view in the catalog graph nor a known entity base table.
                unresolvableNodes.push(current);
            } else {
                reachableTables.add(current);
            }
        }

        return {
            ReachableTables: reachableTables,
            ReachableRLSWrapperViews: reachableRLSWrapperViews,
            HasUnresolvable: unresolvableNodes.length > 0,
            UnresolvableNodes: unresolvableNodes,
            UsesSessionOrVolatileFunction: sessionOrVolatileNodes.length > 0,
            SessionOrVolatileNodes: sessionOrVolatileNodes,
            HasCustomPolicy: customPolicyTables.length > 0,
            CustomPolicyTables: customPolicyTables,
        };
    }

    /** Returns a JSON-serializable diagnostics summary for operator inspection. */
    public GetDiagnostics(): RLSViewGraphDiagnostics {
        let edgeCount = 0;
        for (const targets of this.DirectEdges.values()) {
            edgeCount += targets.size;
        }
        return {
            Platform: this.Platform,
            CatalogStamp: this.CatalogStamp,
            LoadedAt: this.LoadedAt,
            KnownObjectCount: this.KnownObjects.size,
            EdgeCount: edgeCount,
            UnresolvableCount: this.UnresolvableObjects.size,
            UnresolvableObjects: Array.from(this.UnresolvableObjects).sort(),
            RLSWrapperViews: Array.from(this.RLSWrapperViews).sort(),
            SessionOrVolatileObjects: Array.from(this.SessionOrVolatileObjects).sort(),
            TablesWithCustomPolicy: Array.from(this.TablesWithCustomPolicy).sort(),
            TablesWithAnyPolicyCount: this.TablesWithAnyPolicy.size,
            UnreadablePolicySchemas: Array.from(this.UnreadablePolicySchemas).sort(),
        };
    }
}

function isTruthyFlag(value: boolean | number | null | undefined): boolean {
    return value === true || value === 1;
}

function isUnresolvableEdgeTarget(
    platform: DatabasePlatform,
    row: RLSViewGraphEdgeRow,
    entities: readonly EntityInfo[]
): { unresolvable: boolean; targetKey: string | null } {
    if (isTruthyFlag(row.IsUnresolvable)) {
        return { unresolvable: true, targetKey: null };
    }
    if (row.RefServer || row.RefDatabase) {
        return { unresolvable: true, targetKey: null };
    }
    if (!row.RefObject || row.RefObject.trim().length === 0) {
        return { unresolvable: false, targetKey: null };
    }
    const refSchema = (row.RefSchema && row.RefSchema.trim().length > 0) ? row.RefSchema : row.SrcSchema;
    const refType = (row.RefType ?? '').trim().toUpperCase();

    // Non-empty RefObject with blank RefType means metadata lookup (e.g. sys.objects) failed or was hidden.
    if (refType === '') {
        return { unresolvable: true, targetKey: null };
    }

    if (platform === 'postgresql' && refType === 'F') {
        const matchedTable = MatchPostgreSQLHierarchyFunction(refSchema, row.RefObject, entities);
        if (matchedTable) {
            return { unresolvable: false, targetKey: matchedTable };
        }
        return { unresolvable: true, targetKey: null };
    }

    if (platform === 'sqlserver' && refType !== 'U' && refType !== 'V' && refType !== 'IF') {
        return { unresolvable: true, targetKey: null };
    }
    if (platform === 'postgresql' && refType !== 'R' && refType !== 'P' && refType !== 'V') {
        return { unresolvable: true, targetKey: null };
    }

    return { unresolvable: false, targetKey: NormalizeCatalogObjectKey(refSchema, row.RefObject) };
}

/**
 * Builds an immutable {@link RLSViewGraph} from raw platform catalog rows and entity metadata.
 */
export function BuildRLSViewGraph(
    raw: RLSViewGraphRawData,
    entities: readonly EntityInfo[],
    loadedAt: string = new Date().toISOString()
): RLSViewGraph {
    const knownObjects = new Set<string>();
    const directEdges = new Map<string, Set<string>>();
    const unresolvableObjects = new Set<string>();
    const rlsWrapperViews = new Set<string>();
    const sessionOrVolatileObjects = new Set<string>();
    const tablesWithCustomPolicy = new Set<string>();
    const tablesWithAnyPolicy = new Set<string>();

    for (const row of raw.Edges) {
        const srcKey = NormalizeCatalogObjectKey(row.SrcSchema, row.SrcObject);
        knownObjects.add(srcKey);
        const evaluated = isUnresolvableEdgeTarget(raw.Platform, row, entities);
        if (evaluated.unresolvable) {
            unresolvableObjects.add(srcKey);
            continue;
        }
        if (evaluated.targetKey && evaluated.targetKey !== srcKey) {
            let targets = directEdges.get(srcKey);
            if (!targets) {
                targets = new Set<string>();
                directEdges.set(srcKey, targets);
            }
            targets.add(evaluated.targetKey);
        }
    }

    for (const ann of raw.Annotations) {
        const key = NormalizeCatalogObjectKey(ann.SchemaName, ann.ObjectName);
        knownObjects.add(key);
        if (isTruthyFlag(ann.IsUnresolvable)) {
            unresolvableObjects.add(key);
        }
        if (isTruthyFlag(ann.IsRLSWrapper)) {
            rlsWrapperViews.add(key);
        } else if (isTruthyFlag(ann.HasSessionOrVolatileFn)) {
            sessionOrVolatileObjects.add(key);
        }
    }

    for (const pol of raw.Policies) {
        const tableKey = NormalizeCatalogObjectKey(pol.TableSchema, pol.TableName);
        tablesWithAnyPolicy.add(tableKey);
        if (!isTruthyFlag(pol.IsMJPolicy)) {
            tablesWithCustomPolicy.add(tableKey);
        }
    }

    const readableSchemas = raw.ReadableSchemas
        ? new Set(raw.ReadableSchemas.map(s => s.trim().toLowerCase()).filter(s => s.length > 0))
        : null;
    const unreadablePolicySchemas = new Set(
        (raw.UnreadablePolicySchemas ?? []).map(s => s.trim().toLowerCase()).filter(s => s.length > 0)
    );
    const customFunctionNames = new Set<string>();
    const compositeArgFunctionNames = new Set<string>();
    for (const fn of raw.CustomFunctions ?? []) {
        const lower = fn.FuncName?.trim().toLowerCase();
        if (!lower) continue;
        customFunctionNames.add(lower);
        if (isTruthyFlag(fn.TakesSingleCompositeArg)) {
            compositeArgFunctionNames.add(lower);
        }
    }

    return new RLSViewGraph({
        Platform: raw.Platform,
        CatalogStamp: raw.CatalogStamp,
        LoadedAt: loadedAt,
        KnownObjects: knownObjects,
        DirectEdges: directEdges,
        UnresolvableObjects: unresolvableObjects,
        SessionOrVolatileObjects: sessionOrVolatileObjects,
        RLSWrapperViews: rlsWrapperViews,
        TablesWithCustomPolicy: tablesWithCustomPolicy,
        TablesWithAnyPolicy: tablesWithAnyPolicy,
        ReadableSchemas: readableSchemas,
        UnreadablePolicySchemas: unreadablePolicySchemas,
        CustomFunctionNames: customFunctionNames,
        CompositeArgFunctionNames: compositeArgFunctionNames,
    });
}
