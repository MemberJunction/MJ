/**
 * App-vs-Native RLS Parity Invariant Test (#7528 §3 & §9)
 *
 * Verifies 100% row-visibility parity between:
 *  - App-layer WHERE generation: `ProviderBase.ComputeRunViewRLSWhereClause`
 *    (`EntityInfo.GetEffectiveRowFilterWhereClause` + `UserHasPermission`)
 *  - Native DB session stamping + compiled policy expressions: `BuildRLSSessionStamp` +
 *    `CompileRLSEntityEnforcementRules` + `BuildRLSAllowedExpression`
 *
 * Across all critical security personas:
 *  1. Standard authenticated user (owner rows only)
 *  2. Exempt role (all rows including NULL owners)
 *  3. `Deny` + `Exempt` and `Deny` + filtered `Allow` combinations (Deny subtracts & fails closed)
 *  4. `IsMagicLinkAnonymous` (scoped `MagicLinkScope`, `AnonymousVisitorID` fallback, and unscoped fail-closed)
 *  5. `WidgetGuestContext` (scoped, visitor fallback, and unscoped fail-closed)
 *  6. Non-anonymous authenticated user carrying residual `AnonymousVisitorID` (never leaks visitor scope)
 *  7. Missing / null caller (fail-closed)
 */
import { describe, expect, it } from 'vitest';
import {
    BuildRLSSessionStamp,
    EntityInfo,
    EntityPermissionInfo,
    EntityPermissionType,
    RLS_SESSION_KEYS,
    RowLevelSecurityFilterInfo,
    SHARED_ANONYMOUS_USER_ID,
    UserInfo,
    type RLSSessionStamp,
} from '@memberjunction/core';
import { SQLServerDialect, type DatabasePlatform } from '@memberjunction/sql-dialect';
import { GenericDatabaseProviderTestBase } from './helpers/GenericDatabaseProviderTestBase';
import {
    BuildRLSAllowedExpression,
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    type RLSDialectPrimitives,
} from '../rlsEnforcementDriver';
import { BuildRLSViewGraph } from '../rlsViewGraph';

const ENTITY_ID = '10000000-0000-4000-8000-000000000001';
const ROLE_OWNER_FILTER_ID = '20000000-0000-4000-8000-000000000001';
const ROLE_EXEMPT_ADMIN_ID = '20000000-0000-4000-8000-000000000002';
const ROLE_DENY_BLOCK_ID = '20000000-0000-4000-8000-000000000003';
const ROLE_ANON_WIDGET_ID = '20000000-0000-4000-8000-000000000004';

const FILTER_OWNER_OR_ANON_ID = '30000000-0000-4000-8000-000000000001';
const FILTER_SCOPE_ID = '30000000-0000-4000-8000-000000000002';

const USER_ALICE_ID = '40000000-0000-4000-8000-000000000001';
const USER_BOB_ID = '40000000-0000-4000-8000-000000000002';
const SCOPED_RESOURCE_ID = '50000000-0000-4000-8000-000000000001';
const VISITOR_ID = 'visitor-guest-xyz-99';

interface TestRow {
    readonly ID: string;
    readonly OwnerUserID: string | null;
    readonly ScopeResourceID: string | null;
    readonly ScopeResourceType: string | null;
}

const TEST_ROWS: ReadonlyArray<TestRow> = [
    { ID: 'row-alice', OwnerUserID: USER_ALICE_ID, ScopeResourceID: null, ScopeResourceType: null },
    { ID: 'row-bob', OwnerUserID: USER_BOB_ID, ScopeResourceID: null, ScopeResourceType: null },
    { ID: 'row-magic-scope', OwnerUserID: SHARED_ANONYMOUS_USER_ID, ScopeResourceID: SCOPED_RESOURCE_ID, ScopeResourceType: 'Conversation' },
    { ID: 'row-visitor', OwnerUserID: SHARED_ANONYMOUS_USER_ID, ScopeResourceID: VISITOR_ID, ScopeResourceType: null },
    { ID: 'row-null-owner', OwnerUserID: null, ScopeResourceID: null, ScopeResourceType: null },
];

class ParityProbeProvider extends GenericDatabaseProviderTestBase {
    private _entities: EntityInfo[] = [];
    private _filters: RowLevelSecurityFilterInfo[] = [];
    private _sysUser = new UserInfo(null, {
        ID: 'ecafccac-69b1-48ed-9c12-b570f4f5c762',
        Name: 'System',
        Email: 'system@memberjunction.org',
        Type: 'Owner',
    });

    public SeedMetadata(entities: EntityInfo[], filters: RowLevelSecurityFilterInfo[]): void {
        this._entities = entities;
        this._filters = filters;
        const stamp = 'parity-probe-stamp';
        const edges = entities
            .filter(e => e.SchemaName && e.BaseView && e.BaseTable)
            .map(e => ({
                SrcSchema: e.SchemaName,
                SrcObject: e.BaseView,
                SrcType: 'V',
                RefSchema: e.SchemaName,
                RefObject: e.BaseTable,
                RefType: 'U',
            }));
        (this as unknown as { _rlsViewGraphState: { graph: unknown } })._rlsViewGraphState.graph = BuildRLSViewGraph(
            {
                Platform: 'sqlserver',
                CatalogStamp: stamp,
                Edges: edges,
                Policies: [],
                Annotations: [],
            },
            entities
        );
        (this as unknown as { _verifiedRLSCatalogStamp: string })._verifiedRLSCatalogStamp = stamp;
    }

    public override get PlatformKey(): DatabasePlatform {
        return 'sqlserver';
    }
    public override get Dialect(): SQLServerDialect {
        return new SQLServerDialect();
    }
    public override get Entities(): EntityInfo[] {
        return this._entities;
    }
    public override get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] {
        return this._filters;
    }
    public override get CurrentUser(): UserInfo {
        return this._sysUser;
    }
    public override QuoteIdentifier(name: string): string {
        return `[${name}]`;
    }
    public override QuoteSchemaAndView(schemaName: string, objectName: string): string {
        return `[${schemaName}].[${objectName}]`;
    }

    public ProbeRunViewRLSWhereClause(entityName: string, user?: UserInfo): string {
        return this.ComputeRunViewRLSWhereClause({ EntityName: entityName }, user);
    }
}

function makeTestPrimitives(): RLSDialectPrimitives {
    const csvExpr = (key: string) => `CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'${key}'))`;
    return {
        Platform: 'sqlserver',
        RenderBypassRoleCheck: (role) => `IS_MEMBER(N'${role}') = 1`,
        RenderUserPresentCheck: () => `TRY_CONVERT(UNIQUEIDENTIFIER, NULLIF(${csvExpr(RLS_SESSION_KEYS.UserID)}, N'')) IS NOT NULL`,
        RenderAnyRoleMatch: (roleIds) =>
            roleIds.map((r) => `CHARINDEX(N',${r.toLowerCase()},', N',' + LOWER(ISNULL(${csvExpr(RLS_SESSION_KEYS.RoleIDs)}, N'')) + N',') > 0`).join(' OR '),
        RenderSingleRoleMatch: (roleId) =>
            `CHARINDEX(N',${roleId.toLowerCase()},', N',' + LOWER(ISNULL(${csvExpr(RLS_SESSION_KEYS.RoleIDs)}, N'')) + N',') > 0`,
        RenderNullSafeAllow: (expr) => `CASE WHEN (${expr}) THEN 1 ELSE 0 END = 1`,
        QuoteIdent: (name) => `[${name}]`,
    };
}

/**
 * Deterministic SQL-3VL evaluator supporting the predicates emitted by BOTH
 * `EntityInfo.GetEffectiveRowFilterWhereClause` and `BuildRLSAllowedExpression`.
 */
function evalSqlPredicate3VL(exprInput: string, row: TestRow, stamp: RLSSessionStamp): boolean {
    const tokens = tokenizeExpr(substituteSessionContext(exprInput, stamp), row);
    let pos = 0;

    function peek(): string | undefined {
        return tokens[pos];
    }
    function consume(): string {
        return tokens[pos++];
    }

    function parseOr(): boolean | null {
        let left = parseAnd();
        while (peek()?.toUpperCase() === 'OR') {
            consume();
            const right = parseAnd();
            left = sqlOr(left, right);
        }
        return left;
    }

    function parseAnd(): boolean | null {
        let left = parseNot();
        while (peek()?.toUpperCase() === 'AND') {
            consume();
            const right = parseNot();
            left = sqlAnd(left, right);
        }
        return left;
    }

    function parseNot(): boolean | null {
        if (peek()?.toUpperCase() === 'NOT') {
            consume();
            const inner = parseNot();
            return inner === null ? null : !inner;
        }
        return parsePrimary();
    }

    function parsePrimary(): boolean | null {
        const tok = peek();
        if (!tok) return false;
        if (tok === '(') {
            consume();
            const v = parseOr();
            if (peek() === ')') consume();
            return v;
        }
        if (tok.toUpperCase() === 'CASE') {
            consume(); // CASE
            consume(); // WHEN
            const cond = parseOr();
            consume(); // THEN
            const thenVal = parseScalar();
            consume(); // ELSE
            const elseVal = parseScalar();
            consume(); // END
            const res = cond === true ? thenVal : elseVal;
            if (peek() === '=') {
                consume();
                const rhs = parseScalar();
                return res === null || rhs === null ? null : String(res) === String(rhs);
            }
            return Boolean(res);
        }
        if (tok.toUpperCase() === 'IS_MEMBER_FALSE') {
            consume();
            return false;
        }
        if (tok.toUpperCase() === 'CHARINDEX_MATCH') {
            consume();
            const needle = consume();
            const hay = consume();
            return hay.toLowerCase().includes(needle.toLowerCase());
        }
        if (tok.toUpperCase() === 'TRUE') {
            consume();
            return true;
        }
        if (tok.toUpperCase() === 'FALSE') {
            consume();
            return false;
        }

        const left = parseScalar();
        const op = peek()?.toUpperCase();
        if (op === 'IS') {
            consume();
            if (peek()?.toUpperCase() === 'NOT') {
                consume();
                consume(); // NULL
                return left !== null;
            }
            consume(); // NULL
            return left === null;
        }
        if (op === '=' || op === '<>') {
            consume();
            const right = parseScalar();
            if (left === null || right === null) return null;
            const eq = String(left).toLowerCase() === String(right).toLowerCase();
            return op === '=' ? eq : !eq;
        }
        return Boolean(left);
    }

    function parseScalar(): string | null {
        const t = consume();
        if (t === undefined || t.toUpperCase() === 'NULL') return null;
        if (t.startsWith("'") && t.endsWith("'")) return t.slice(1, -1);
        if (t === 'ROW_OwnerUserID') return row.OwnerUserID;
        if (t === 'ROW_ScopeResourceID') return row.ScopeResourceID;
        if (t === 'ROW_ScopeResourceType') return row.ScopeResourceType;
        return t;
    }

    return parseOr() === true;
}

function sqlAnd(a: boolean | null, b: boolean | null): boolean | null {
    if (a === false || b === false) return false;
    if (a === true && b === true) return true;
    return null;
}

function sqlOr(a: boolean | null, b: boolean | null): boolean | null {
    if (a === true || b === true) return true;
    if (a === false && b === false) return false;
    return null;
}

function substituteSessionContext(sql: string, stamp: RLSSessionStamp): string {
    const valMap: Record<string, string | null> = {
        [RLS_SESSION_KEYS.UserID]: stamp.UserID,
        [RLS_SESSION_KEYS.RoleIDs]: stamp.RoleIDsCSV,
        [RLS_SESSION_KEYS.UserEmail]: stamp.UserEmail,
        [RLS_SESSION_KEYS.ScopeResourceID]: stamp.ScopeResourceID,
        [RLS_SESSION_KEYS.ScopeResourceType]: stamp.ScopeResourceType,
        [RLS_SESSION_KEYS.ActingOrganizationID]: stamp.ActingOrganizationID,
        [RLS_SESSION_KEYS.ActingPersonID]: stamp.ActingPersonID,
        [RLS_SESSION_KEYS.ActingScopeID]: stamp.ActingScopeID,
        [RLS_SESSION_KEYS.SupportScopeUserID]: stamp.SupportScopeUserID,
        [RLS_SESSION_KEYS.SupportScopeConversationID]: stamp.SupportScopeConversationID,
        [RLS_SESSION_KEYS.IsAnonymous]: stamp.IsAnonymous === null ? null : stamp.IsAnonymous ? '1' : '0',
    };

    let s = sql.replace(/\/\*[\s\S]*?\*\//g, ' ');
    // Evaluate IS_MEMBER(...) = 1 -> IS_MEMBER_FALSE for non-bypass runtime callers
    s = s.replace(/IS_MEMBER\(N'[^']+'\)\s*=\s*1/gi, 'IS_MEMBER_FALSE');
    // Evaluate CHARINDEX(N',role,', N',' + LOWER(ISNULL(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'mj.role_ids')), N'')) + N',') > 0
    s = s.replace(
        /CHARINDEX\(N'([^']+)',\s*N','\s*\+\s*LOWER\(ISNULL\(CONVERT\(NVARCHAR\(4000\),\s*SESSION_CONTEXT\(N'([^']+)'\)\),\s*N''\)\)\s*\+\s*N','\)\s*>\s*0/gi,
        (_m, needle: string, key: string) => {
            const hay = `,${valMap[key] ?? ''},`;
            return hay.toLowerCase().includes(needle.toLowerCase()) ? 'TRUE' : 'FALSE';
        }
    );
    // Evaluate TRY_CONVERT(UNIQUEIDENTIFIER, SESSION_CONTEXT(N'...')) or wrapped with NULLIF
    s = s.replace(
        /TRY_CONVERT\(UNIQUEIDENTIFIER,\s*(?:NULLIF\(CONVERT\(NVARCHAR\(4000\),\s*)?SESSION_CONTEXT\(N'([^']+)'\)(?:\),\s*N''\))?\)/gi,
        (_m, key: string) => {
            const v = valMap[key];
            return v ? `'${v}'` : 'NULL';
        }
    );
    // Evaluate NULLIF(CONVERT(NVARCHAR(4000), SESSION_CONTEXT(N'...')), N'')
    s = s.replace(
        /NULLIF\(CONVERT\(NVARCHAR\(4000\),\s*SESSION_CONTEXT\(N'([^']+)'\)\),\s*N''\)/gi,
        (_m, key: string) => {
            const v = valMap[key];
            return v ? `'${v}'` : 'NULL';
        }
    );
    return s;
}

function tokenizeExpr(expr: string, _row: TestRow): string[] {
    let s = expr;
    s = s.replace(/\[(?:[A-Za-z0-9_]+\]\.)?\[OwnerUserID\]|\bOwnerUserID\b/g, 'ROW_OwnerUserID');
    s = s.replace(/\[(?:[A-Za-z0-9_]+\]\.)?\[ScopeResourceID\]|\bScopeResourceID\b/g, 'ROW_ScopeResourceID');
    s = s.replace(/\[(?:[A-Za-z0-9_]+\]\.)?\[ScopeResourceType\]|\bScopeResourceType\b/g, 'ROW_ScopeResourceType');
    s = s.replace(/N'([^']*)'/g, "'$1'");

    const tokens: string[] = [];
    const re = /'[^']*'|[()]|<>|<=|>=|[=<>]|[A-Za-z_][A-Za-z0-9_]*|\d+/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s)) !== null) {
        tokens.push(m[0]);
    }
    return tokens;
}

function evaluateAppLayerRows(
    provider: ParityProbeProvider,
    entity: EntityInfo,
    user: UserInfo | undefined
): string[] {
    if (!user) return [];
    // ComputeRunViewRLSWhereClause enforces Deny, IsUnscopedAnonymousMagicLinkUser, Exempt, and Filter rules.
    const whereClause = provider.ProbeRunViewRLSWhereClause(entity.Name, user);
    const hasGrant = (entity.Permissions ?? []).some(
        (p) =>
            p.CanRead &&
            p.Type !== 'Deny' &&
            (user.UserRoles ?? []).some((ur) => ur.RoleID.toLowerCase() === p.RoleID.toLowerCase())
    );
    if (!hasGrant) return [];
    if (!whereClause) {
        // Empty clause means exempt (except Deny / unscoped-anon already returned '(1=0)')
        return TEST_ROWS.map((r) => r.ID);
    }
    const stamp = BuildRLSSessionStamp(user);
    return TEST_ROWS.filter((row) => evalSqlPredicate3VL(whereClause, row, stamp)).map((r) => r.ID);
}

function evaluateNativeDBRows(
    nativePredicateSQL: string,
    user: UserInfo | undefined
): string[] {
    const stamp = BuildRLSSessionStamp(user);
    return TEST_ROWS.filter((row) => evalSqlPredicate3VL(nativePredicateSQL, row, stamp)).map((r) => r.ID);
}

describe('BuildRLSSessionStamp vs ComputeRunViewRLSWhereClause 100% parity invariant (#7528 §3 & §9)', () => {
    const ownerFilter = new RowLevelSecurityFilterInfo({
        ID: FILTER_OWNER_OR_ANON_ID,
        Name: 'Owner Filter',
        FilterText: "OwnerUserID = '{{UserID}}'",
    });
    const scopeFilter = new RowLevelSecurityFilterInfo({
        ID: FILTER_SCOPE_ID,
        Name: 'Anonymous Scope Filter',
        FilterText: "ScopeResourceID = '{{ScopeResourceID}}'",
    });

    const entity = new EntityInfo({
        ID: ENTITY_ID,
        Name: 'MJ: Conversations',
        SchemaName: '__mj',
        BaseTable: 'Conversation',
        BaseView: 'vwConversations',
    });
    Object.defineProperty(entity, 'Fields', {
        value: [
            { Name: 'ID', IsVirtual: false, IsPrimaryKey: true, SQLFullType: 'UNIQUEIDENTIFIER', Type: 'uniqueidentifier' },
            { Name: 'OwnerUserID', IsVirtual: false, IsPrimaryKey: false, SQLFullType: 'UNIQUEIDENTIFIER', Type: 'uniqueidentifier' },
            { Name: 'ScopeResourceID', IsVirtual: false, IsPrimaryKey: false, SQLFullType: 'NVARCHAR(100)', Type: 'nvarchar' },
            { Name: 'ScopeResourceType', IsVirtual: false, IsPrimaryKey: false, SQLFullType: 'NVARCHAR(100)', Type: 'nvarchar' },
        ],
        configurable: true,
    });
    Object.defineProperty(entity, 'Permissions', {
        value: [
            new EntityPermissionInfo({
                EntityID: ENTITY_ID,
                RoleID: ROLE_OWNER_FILTER_ID,
                Role: 'StandardUser',
                Type: 'Allow',
                CanRead: true,
                ReadRLSFilterID: FILTER_OWNER_OR_ANON_ID,
            }),
            new EntityPermissionInfo({
                EntityID: ENTITY_ID,
                RoleID: ROLE_EXEMPT_ADMIN_ID,
                Role: 'ExemptAdmin',
                Type: 'Allow',
                CanRead: true,
                ReadRLSFilterID: null,
            }),
            new EntityPermissionInfo({
                EntityID: ENTITY_ID,
                RoleID: ROLE_DENY_BLOCK_ID,
                Role: 'BlockedRole',
                Type: 'Deny',
                CanRead: true,
                ReadRLSFilterID: null,
            }),
            new EntityPermissionInfo({
                EntityID: ENTITY_ID,
                RoleID: ROLE_ANON_WIDGET_ID,
                Role: 'GuestRole',
                Type: 'Allow',
                CanRead: true,
                ReadRLSFilterID: FILTER_SCOPE_ID,
            }),
        ],
        configurable: true,
    });

    const provider = new ParityProbeProvider();
    provider.SeedMetadata([entity], [ownerFilter, scopeFilter]);
    Object.defineProperty(entity, 'OwningProvider', { value: provider, configurable: true });
    for (const perm of entity.Permissions) {
        Object.defineProperty(perm, 'OwningProvider', { value: provider, configurable: true });
    }

    const filtersById = new Map<string, RowLevelSecurityFilterInfo>([
        [FILTER_OWNER_OR_ANON_ID.toLowerCase(), ownerFilter],
        [FILTER_SCOPE_ID.toLowerCase(), scopeFilter],
    ]);
    const catalog = BuildRLSFilterCatalogFromMetadata([entity]);
    const rules = CompileRLSEntityEnforcementRules(
        entity,
        entity.Permissions,
        filtersById,
        catalog,
        'sqlserver',
        [entity]
    );
    const nativePredicateSQL = BuildRLSAllowedExpression(makeTestPrimitives(), {
        Entity: entity,
        Rules: rules,
        OperationRule: rules.Operations.Read,
        BypassRoleName: 'mj_rls_bypass',
    });

    const scenarios: ReadonlyArray<{
        readonly name: string;
        readonly user: UserInfo | undefined;
        readonly expectedRows: readonly string[];
    }> = [
        {
            name: 'standard authenticated user reads own rows only',
            user: new UserInfo(null, {
                ID: USER_ALICE_ID,
                Email: 'alice@example.com',
                UserRoles: [{ RoleID: ROLE_OWNER_FILTER_ID, Role: 'StandardUser' }],
            }),
            expectedRows: ['row-alice'],
        },
        {
            name: 'exempt admin reads all rows including NULL-owner rows',
            user: new UserInfo(null, {
                ID: USER_BOB_ID,
                Email: 'admin@example.com',
                UserRoles: [{ RoleID: ROLE_EXEMPT_ADMIN_ID, Role: 'ExemptAdmin' }],
            }),
            expectedRows: TEST_ROWS.map((r) => r.ID),
        },
        {
            name: 'Deny + Exempt combo subtracts access and returns 0 rows on both layers',
            user: new UserInfo(null, {
                ID: USER_BOB_ID,
                Email: 'blocked-admin@example.com',
                UserRoles: [
                    { RoleID: ROLE_EXEMPT_ADMIN_ID, Role: 'ExemptAdmin' },
                    { RoleID: ROLE_DENY_BLOCK_ID, Role: 'BlockedRole' },
                ],
            }),
            expectedRows: [],
        },
        {
            name: 'Deny + Filtered Allow combo fails closed (0 rows) on both layers',
            user: new UserInfo(null, {
                ID: USER_ALICE_ID,
                Email: 'blocked-alice@example.com',
                UserRoles: [
                    { RoleID: ROLE_OWNER_FILTER_ID, Role: 'StandardUser' },
                    { RoleID: ROLE_DENY_BLOCK_ID, Role: 'BlockedRole' },
                ],
            }),
            expectedRows: [],
        },
        {
            name: 'IsMagicLinkAnonymous with explicit MagicLinkScope resolves scoped row identically',
            user: new UserInfo(null, {
                ID: SHARED_ANONYMOUS_USER_ID,
                Email: 'anon@example.com',
                IsMagicLinkAnonymous: true,
                MagicLinkScope: { ResourceID: SCOPED_RESOURCE_ID, ResourceType: 'Conversation' },
                UserRoles: [{ RoleID: ROLE_ANON_WIDGET_ID, Role: 'GuestRole' }],
            }),
            expectedRows: ['row-magic-scope'],
        },
        {
            name: 'IsMagicLinkAnonymous without MagicLinkScope falls back symmetrically to AnonymousVisitorID',
            user: new UserInfo(null, {
                ID: SHARED_ANONYMOUS_USER_ID,
                Email: 'anon@example.com',
                IsMagicLinkAnonymous: true,
                AnonymousVisitorID: VISITOR_ID,
                UserRoles: [{ RoleID: ROLE_ANON_WIDGET_ID, Role: 'GuestRole' }],
            }),
            expectedRows: ['row-visitor'],
        },
        {
            name: 'IsMagicLinkAnonymous unscoped (no MagicLinkScope and no AnonymousVisitorID) fails closed to 0 rows',
            user: new UserInfo(null, {
                ID: SHARED_ANONYMOUS_USER_ID,
                Email: 'anon@example.com',
                IsMagicLinkAnonymous: true,
                UserRoles: [{ RoleID: ROLE_ANON_WIDGET_ID, Role: 'GuestRole' }],
            }),
            expectedRows: [],
        },
        {
            name: 'WidgetGuestContext with AnonymousVisitorID matches visitor row identically',
            user: new UserInfo(null, {
                ID: SHARED_ANONYMOUS_USER_ID,
                Email: 'widget@example.com',
                IsMagicLinkAnonymous: true,
                AnonymousVisitorID: VISITOR_ID,
                WidgetGuestContext: { WidgetID: 'widget-1' },
                UserRoles: [{ RoleID: ROLE_ANON_WIDGET_ID, Role: 'GuestRole' }],
            }),
            expectedRows: ['row-visitor'],
        },
        {
            name: 'WidgetGuestContext unscoped fails closed to 0 rows on both layers',
            user: new UserInfo(null, {
                ID: SHARED_ANONYMOUS_USER_ID,
                Email: 'widget@example.com',
                IsMagicLinkAnonymous: true,
                WidgetGuestContext: { WidgetID: 'widget-1' },
                UserRoles: [{ RoleID: ROLE_ANON_WIDGET_ID, Role: 'GuestRole' }],
            }),
            expectedRows: [],
        },
        {
            name: 'non-anonymous user carrying residual AnonymousVisitorID never leaks visitor rows',
            user: new UserInfo(null, {
                ID: USER_ALICE_ID,
                Email: 'alice@example.com',
                IsMagicLinkAnonymous: false,
                AnonymousVisitorID: VISITOR_ID,
                UserRoles: [
                    { RoleID: ROLE_OWNER_FILTER_ID, Role: 'StandardUser' },
                    { RoleID: ROLE_ANON_WIDGET_ID, Role: 'GuestRole' },
                ],
            }),
            expectedRows: ['row-alice'],
        },
        {
            name: 'unstamped null user fails closed (0 rows) on both layers',
            user: undefined,
            expectedRows: [],
        },
    ];

    it.each(scenarios)('$name', ({ user, expectedRows }) => {
        const appRows = evaluateAppLayerRows(provider, entity, user);
        const nativeRows = evaluateNativeDBRows(nativePredicateSQL, user);
        expect(appRows).toEqual(expectedRows);
        expect(nativeRows).toEqual(expectedRows);
        expect(nativeRows).toEqual(appRows);
    });

    it('keeps unfiltered lookup entities accessible to unscoped anonymous magic-link users while failing closed on native-enforced tables', () => {
        const lookupEntityId = '10000000-0000-4000-8000-000000000099';
        const lookupEntity = new EntityInfo({
            ID: lookupEntityId,
            Name: 'Product Categories',
            SchemaName: '__mj',
            BaseTable: 'ProductCategory',
            BaseView: 'vwProductCategories',
            Permissions: [
                new EntityPermissionInfo({
                    EntityID: lookupEntityId,
                    RoleID: ROLE_ANON_WIDGET_ID,
                    Role: 'GuestRole',
                    Type: 'Allow',
                    CanRead: true,
                    CanCreate: true,
                    ReadRLSFilterID: null,
                    CreateRLSFilterID: null,
                }),
            ],
        });

        const parityProvider = new ParityProbeProvider();
        parityProvider.ConfigureRLSEnforcementRollout({ Mode: 'all' });
        parityProvider.SeedMetadata([entity, lookupEntity], [ownerFilter, scopeFilter]);
        Object.defineProperty(lookupEntity, 'OwningProvider', { value: parityProvider, configurable: true });
        for (const p of lookupEntity.Permissions) {
            Object.defineProperty(p, 'OwningProvider', { value: parityProvider, configurable: true });
        }

        const unscopedAnon = new UserInfo(null, {
            ID: SHARED_ANONYMOUS_USER_ID,
            Email: 'anon@example.com',
            IsMagicLinkAnonymous: true,
            UserRoles: [{ RoleID: ROLE_ANON_WIDGET_ID, Role: 'GuestRole' }],
        });

        // Unprotected lookup entity (no RLS filters and no native policy): exempt and unrestricted for reads and creates
        // even when Mode is 'all' (the DB does not attach native RLS policies to tables with no filters/sensitive status)
        expect(lookupEntity.UserExemptFromRowLevelSecurity(unscopedAnon, EntityPermissionType.Read)).toBe(true);
        expect(parityProvider.ProbeRunViewRLSWhereClause('Product Categories', unscopedAnon)).toBe('');
        expect(lookupEntity.GetEffectiveRowFilterWhereClause(unscopedAnon, EntityPermissionType.Create, '')).toBe('');

        // Protected entity with RLS filter on GuestRole: fails closed as (1=0)
        expect(parityProvider.ProbeRunViewRLSWhereClause('MJ: Conversations', unscopedAnon)).toBe('(1=0)');

        // Unscoped anon holding an ExemptAdmin role on a native-enforced sensitive entity MUST also fail closed
        // under native enforcement (Mode: 'sensitive') matching EMPTY_RLS_SESSION_STAMP on DB
        parityProvider.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
        const unscopedAdmin = new UserInfo(null, {
            ID: SHARED_ANONYMOUS_USER_ID,
            Email: 'anon-admin@example.com',
            IsMagicLinkAnonymous: true,
            UserRoles: [{ RoleID: ROLE_EXEMPT_ADMIN_ID, Role: 'ExemptAdmin' }],
        });
        expect(parityProvider.ProbeRunViewRLSWhereClause('MJ: Conversations', unscopedAdmin)).toBe('(1=0)');
        expect(evaluateAppLayerRows(parityProvider, entity, unscopedAdmin)).toEqual([]);
        expect(evaluateNativeDBRows(nativePredicateSQL, unscopedAdmin)).toEqual([]);
    });
});
