/**
 * Permanent Tier 1 regression guards for GenericDatabaseProvider RLS performance invariants:
 * 1. Child providers retain application filters until their own pool verifies native RLS,
 *    while still failing closed (injecting app-layer RLS SQL) when `mode === 'off'`, when an entity
 *    is drifted, or when native enforcement is unverified.
 * 2. Plan-cache stability (`AutoParameterizeLiteralUUIDs` produces BYTE-IDENTICAL normalized SQL
 *    for different literal GUIDs and different-length `IN (...)` / `NOT IN (...)` lists on both
 *    SQL Server `OPENJSON(@mj_pN)` and PostgreSQL `= ANY($N::uuid[])`).
 */
import { describe, expect, it } from 'vitest';
import {
    EntityFieldInfo,
    EntityInfo,
    EntityPermissionInfo,
    RowLevelSecurityFilterInfo,
    RunViewParams,
    UserInfo,
} from '@memberjunction/core';
import { PostgreSQLDialect, SQLServerDialect } from '@memberjunction/sql-dialect';
import {
    GenericDatabaseProvider,
    type RLSLiveEnforcementState,
} from '../GenericDatabaseProvider.js';
import {
    BuildRLSFilterCatalogFromMetadata,
    CompileRLSEntityEnforcementRules,
    ComputeRLSEntityRuleHash,
} from '../rlsEnforcementDriver.js';
import { TypedQueryParameter } from '../typedQueryParameter.js';
import { AutoParameterizeLiteralUUIDs } from '../uuidFilterParameterizer.js';

const CONV_ENTITY_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const DETAIL_ENTITY_ID = 'aaaaaaaa-2222-4222-8222-222222222222';
const DETAIL_ART_ENTITY_ID = 'aaaaaaaa-3333-4333-8333-333333333333';
const ROLE_UI_ID = 'bbbbbbbb-2222-4222-8222-222222222222';
const FILTER_ID = 'cccccccc-3333-4333-8333-333333333333';

const UUID_A = '11111111-1111-4111-8111-111111111111';
const UUID_B = '22222222-2222-4222-8222-222222222222';
const UUID_C = '33333333-3333-4333-8333-333333333333';
const UUID_D = '44444444-4444-4444-8444-444444444444';
const UUID_E = '55555555-5555-4555-8555-555555555555';

/** Distinct literal marker embedded in the test RLS filter so we can prove presence/absence in RunView SQL. */
const APP_LAYER_RLS_SENTINEL = 'rls_app_layer_guard_sentinel';

function makeField(
    name: string,
    type: string,
    options?: { readonly isPrimaryKey?: boolean; readonly isVirtual?: boolean }
): EntityFieldInfo {
    return new EntityFieldInfo({
        ID: `fld-${name}`,
        EntityID: CONV_ENTITY_ID,
        Sequence: 1,
        Name: name,
        Type: type,
        SQLFullType: type === 'uniqueidentifier' ? 'UNIQUEIDENTIFIER' : 'NVARCHAR(255)',
        Length: type === 'uniqueidentifier' ? 16 : 255,
        Precision: 0,
        Scale: 0,
        AllowsNull: !options?.isPrimaryKey,
        DefaultValue: null,
        AutoIncrement: false,
        IsVirtual: Boolean(options?.isVirtual),
        IsComputed: false,
        IsPrimaryKey: Boolean(options?.isPrimaryKey),
        IsUnique: Boolean(options?.isPrimaryKey),
        AllowUpdateAPI: true,
        Status: 'Active',
    });
}

function makeConversationFixture(): {
    readonly Entities: EntityInfo[];
    readonly ConversationEntity: EntityInfo;
    readonly DetailEntity: EntityInfo;
    readonly DetailArtifactEntity: EntityInfo;
    readonly Filter: RowLevelSecurityFilterInfo;
    readonly ExpectedHash: string;
} {
    const filter = new RowLevelSecurityFilterInfo({
        ID: FILTER_ID,
        Name: 'UI: Own Conversations Guard',
        FilterText: `UserID = '{{UserID}}' AND AnchorKey <> '${APP_LAYER_RLS_SENTINEL}'`,
    });

    const convEntity = new EntityInfo({
        ID: CONV_ENTITY_ID,
        Name: 'MJ: Conversations',
        CodeName: 'Conversation',
        SchemaName: '__mj',
        BaseTable: 'Conversation',
        BaseView: 'vwConversations',
        BaseViewGenerated: true,
        VirtualEntity: false,
        DeleteType: 'Hard',
        Status: 'Active',
    });
    Object.defineProperty(convEntity, 'Fields', {
        value: [
            makeField('ID', 'uniqueidentifier', { isPrimaryKey: true }),
            makeField('UserID', 'uniqueidentifier'),
            makeField('AnchorKey', 'nvarchar'),
            makeField('LinkedRecordID', 'nvarchar'),
        ],
        configurable: true,
    });
    const convPerm = new EntityPermissionInfo({
        EntityID: CONV_ENTITY_ID,
        RoleID: ROLE_UI_ID,
        Role: 'UI',
        CanRead: true,
        ReadRLSFilterID: FILTER_ID,
        CanCreate: true,
        CreateRLSFilterID: FILTER_ID,
        CanUpdate: true,
        UpdateRLSFilterID: FILTER_ID,
        CanDelete: true,
        DeleteRLSFilterID: FILTER_ID,
    });
    Object.defineProperty(convPerm, 'ReadRLSFilterObject', { value: filter, configurable: true });
    Object.defineProperty(convPerm, 'UpdateRLSFilterObject', { value: filter, configurable: true });
    Object.defineProperty(convEntity, 'Permissions', {
        value: [convPerm],
        configurable: true,
    });

    const detailEntity = new EntityInfo({
        ID: DETAIL_ENTITY_ID,
        Name: 'MJ: Conversation Details',
        CodeName: 'ConversationDetail',
        SchemaName: '__mj',
        BaseTable: 'ConversationDetail',
        BaseView: 'vwConversationDetails',
        BaseViewGenerated: true,
        VirtualEntity: false,
        DeleteType: 'Hard',
        Status: 'Active',
    });
    Object.defineProperty(detailEntity, 'Fields', {
        value: [
            makeField('ID', 'uniqueidentifier', { isPrimaryKey: true }),
            makeField('ConversationID', 'uniqueidentifier'),
            makeField('UserID', 'uniqueidentifier'),
        ],
        configurable: true,
    });
    Object.defineProperty(detailEntity, 'Permissions', { value: [], configurable: true });

    const detailArtifactEntity = new EntityInfo({
        ID: DETAIL_ART_ENTITY_ID,
        Name: 'MJ: Conversation Detail Artifacts',
        CodeName: 'ConversationDetailArtifact',
        SchemaName: '__mj',
        BaseTable: 'ConversationDetailArtifact',
        BaseView: 'vwConversationDetailArtifacts',
        BaseViewGenerated: true,
        VirtualEntity: false,
        DeleteType: 'Hard',
        Status: 'Active',
    });
    Object.defineProperty(detailArtifactEntity, 'Fields', {
        value: [
            makeField('ID', 'uniqueidentifier', { isPrimaryKey: true }),
            makeField('ConversationDetailID', 'uniqueidentifier'),
            makeField('ArtifactVersionID', 'uniqueidentifier'),
        ],
        configurable: true,
    });
    Object.defineProperty(detailArtifactEntity, 'Permissions', {
        value: [
            new EntityPermissionInfo({
                EntityID: DETAIL_ART_ENTITY_ID,
                RoleID: ROLE_UI_ID,
                Role: 'UI',
                CanRead: true,
            }),
        ],
        configurable: true,
    });

    const entities = [convEntity, detailEntity, detailArtifactEntity];
    const catalog = BuildRLSFilterCatalogFromMetadata(entities);
    const rules = CompileRLSEntityEnforcementRules(
        convEntity,
        convEntity.Permissions,
        new Map([[filter.ID, filter]]),
        catalog,
        'sqlserver'
    );
    const expectedHash = ComputeRLSEntityRuleHash(rules, 'mj_rls_bypass');

    return {
        Entities: entities,
        ConversationEntity: convEntity,
        DetailEntity: detailEntity,
        DetailArtifactEntity: detailArtifactEntity,
        Filter: filter,
        ExpectedHash: expectedHash,
    };
}

class RLSRunViewGuardProvider extends GenericDatabaseProvider {
    public CapturedSQL: Array<{ readonly SQL: string; readonly Params: unknown }> = [];
    public LiveState: RLSLiveEnforcementState = {
        LoginName: 'mj_api_svc',
        LoginExempt: false,
        ActivePolicyCount: 1,
        PolicyHashes: new Map(),
        ViewHashes: new Map(),
        ExistingIndexSignatures: new Set(),
    };
    private _entities: EntityInfo[] = [];
    private _filters: RowLevelSecurityFilterInfo[] = [];
    private _systemUser: UserInfo;
    private readonly _dialect = new SQLServerDialect();

    constructor(systemUser: UserInfo) {
        super();
        this._systemUser = systemUser;
        this.EnableRLSSessionStamping = true;
    }

    public SetTestMetadata(entities: EntityInfo[], filters: RowLevelSecurityFilterInfo[]): void {
        this._entities = entities;
        this._filters = filters;
    }

    public override get PlatformKey(): 'sqlserver' {
        return 'sqlserver';
    }
    public override get Dialect(): SQLServerDialect {
        return this._dialect;
    }
    protected override getDialect(): SQLServerDialect {
        return this._dialect;
    }
    public override get Entities(): EntityInfo[] {
        return this._entities;
    }
    public override EntityByName(name: string): EntityInfo | undefined {
        return this._entities.find(e => e.Name.toLowerCase() === name.toLowerCase());
    }
    public override get RowLevelSecurityFilters(): RowLevelSecurityFilterInfo[] {
        return this._filters;
    }
    public override get CurrentUser(): UserInfo {
        return this._systemUser;
    }
    public override QuoteIdentifier(name: string): string {
        return `[${name}]`;
    }
    public override QuoteSchemaAndView(schema: string, view: string): string {
        return `[${schema}].[${view}]`;
    }
    protected override async IntrospectLiveRLSEnforcementState(): Promise<RLSLiveEnforcementState> {
        return this.LiveState;
    }
    public override async ExecuteSQL<T>(
        query: string,
        parameters?: unknown,
        _options?: unknown,
        contextUser?: UserInfo
    ): Promise<Array<T>> {
        this.CapturedSQL.push({ SQL: query, Params: parameters });
        if (query.includes('TotalRowCount') || query.includes('COUNT(*)')) {
            return [{ TotalRowCount: 0 }] as unknown as Array<T>;
        }
        // Health probe expects 0 rows unstamped and 1 row stamped as System
        if (query.includes('TOP (1)') || query.includes('TOP 1')) {
            return (contextUser ? [{ ID: 'probe-row-1' }] : []) as unknown as Array<T>;
        }
        return [];
    }

    public MarkDriftForTest(entityName: string, reason: string): void {
        this.MarkRLSEntityNeedsReconciliation(entityName, reason);
    }
}

describe('GenericDatabaseProvider RLS performance regression guards', () => {
    const sysUser = new UserInfo(null, {
        ID: 'ecafccac-69b1-48ed-9c12-b570f4f5c762',
        Name: 'System',
        Email: 'system@memberjunction.org',
        Type: 'Owner',
    });
    const uiUser = new UserInfo(null, {
        ID: 'dddddddd-4444-4444-8444-444444444444',
        Name: 'UI Reader',
        Email: 'ui.reader@example.com',
        Type: 'User',
        UserRoles: [{ UserID: 'dddddddd-4444-4444-8444-444444444444', RoleID: ROLE_UI_ID, Role: 'UI' }],
    });

    describe('No double-RLS regression guard (RunViewCore + CopyRLSSessionStampingConfigFrom)', () => {
        it('skips redundant app-layer RLS WHERE injection on per-request child providers only after the child pool verifies native RLS', async () => {
            const fx = makeConversationFixture();
            const convOnly = [fx.ConversationEntity];
            const parent = new RLSRunViewGuardProvider(sysUser);
            parent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
            parent.SetTestMetadata(convOnly, [fx.Filter]);
            parent.LiveState = {
                LoginName: 'mj_api_svc',
                LoginExempt: false,
                ActivePolicyCount: 1,
                PolicyHashes: new Map([['__mj.conversation', fx.ExpectedHash]]),
                ViewHashes: new Map(),
                ExistingIndexSignatures: new Set(),
            };

            const report = await parent.VerifyRLSEnforcementRuntimeHealth();
            expect(report.Status).toBe('healthy');

            const child = new RLSRunViewGuardProvider(sysUser);
            child.SetTestMetadata(convOnly, [fx.Filter]);
            child.CopyRLSSessionStampingConfigFrom(parent);

            const params: RunViewParams = {
                EntityName: 'MJ: Conversations',
                ExtraFilter: `ID = '${UUID_A}'`,
                ResultType: 'simple',
            };
            await child.RunView(params, uiUser);
            expect(child.CapturedSQL.map(c => c.SQL).join('\n')).toContain(APP_LAYER_RLS_SENTINEL);
            child.LiveState = structuredClone(parent.LiveState);
            await child.VerifyRLSEnforcementRuntimeHealth();
            child.CapturedSQL = [];
            await child.RunView(params, uiUser);

            expect(child.CapturedSQL.length).toBeGreaterThanOrEqual(1);
            const executedSQL = child.CapturedSQL.map(c => c.SQL).join('\n');
            expect(executedSQL).not.toContain(APP_LAYER_RLS_SENTINEL);
        });

        it('fails closed and injects app-layer RLS WHERE when mode is off', async () => {
            const fx = makeConversationFixture();
            const parent = new RLSRunViewGuardProvider(sysUser);
            parent.ConfigureRLSEnforcementRollout({ Mode: 'off' });
            parent.SetTestMetadata(fx.Entities, [fx.Filter]);

            const child = new RLSRunViewGuardProvider(sysUser);
            child.SetTestMetadata(fx.Entities, [fx.Filter]);
            child.CopyRLSSessionStampingConfigFrom(parent);

            await child.RunView(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ID = '${UUID_A}'`,
                    ResultType: 'simple',
                },
                uiUser
            );

            expect(child.CapturedSQL.length).toBeGreaterThanOrEqual(1);
            const executedSQL = child.CapturedSQL.map(c => c.SQL).join('\n');
            expect(executedSQL).toContain(APP_LAYER_RLS_SENTINEL);
        });

        it('fails closed and injects app-layer RLS WHERE when entity is marked drifted on child while parent remains verified', async () => {
            const fx = makeConversationFixture();
            const convOnly = [fx.ConversationEntity];
            const parent = new RLSRunViewGuardProvider(sysUser);
            parent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
            parent.SetTestMetadata(convOnly, [fx.Filter]);
            parent.LiveState = {
                LoginName: 'mj_api_svc',
                LoginExempt: false,
                ActivePolicyCount: 1,
                PolicyHashes: new Map([['__mj.conversation', fx.ExpectedHash]]),
                ViewHashes: new Map(),
                ExistingIndexSignatures: new Set(),
            };
            await parent.VerifyRLSEnforcementRuntimeHealth();

            const child = new RLSRunViewGuardProvider(sysUser);
            child.SetTestMetadata(convOnly, [fx.Filter]);
            child.CopyRLSSessionStampingConfigFrom(parent);
            child.LiveState = structuredClone(parent.LiveState);
            await child.VerifyRLSEnforcementRuntimeHealth();
            child.MarkDriftForTest('MJ: Conversations', 'simulated policy drift');

            await child.RunView(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ID = '${UUID_A}'`,
                    ResultType: 'simple',
                },
                uiUser
            );
            const childSQL = child.CapturedSQL.map(c => c.SQL).join('\n');
            expect(childSQL).toContain(APP_LAYER_RLS_SENTINEL);

            // Parent provider was NOT mutated by child drift and still skips double-RLS
            parent.CapturedSQL = [];
            await parent.RunView(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ID = '${UUID_A}'`,
                    ResultType: 'simple',
                },
                uiUser
            );
            const parentSQL = parent.CapturedSQL.map(c => c.SQL).join('\n');
            expect(parentSQL).not.toContain(APP_LAYER_RLS_SENTINEL);
        });

        it('fails closed and injects app-layer RLS WHERE when native enforcement is unverified or live hash mismatches', async () => {
            const fx = makeConversationFixture();

            // Case 1: VerifyRLSEnforcementRuntimeHealth was never called
            const unverifiedParent = new RLSRunViewGuardProvider(sysUser);
            unverifiedParent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
            unverifiedParent.SetTestMetadata(fx.Entities, [fx.Filter]);

            const unverifiedChild = new RLSRunViewGuardProvider(sysUser);
            unverifiedChild.SetTestMetadata(fx.Entities, [fx.Filter]);
            unverifiedChild.CopyRLSSessionStampingConfigFrom(unverifiedParent);

            await unverifiedChild.RunView(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ID = '${UUID_A}'`,
                    ResultType: 'simple',
                },
                uiUser
            );
            expect(unverifiedChild.CapturedSQL.map(c => c.SQL).join('\n')).toContain(APP_LAYER_RLS_SENTINEL);

            // Case 2: Health check ran, but live hash mismatched expected hash
            const mismatchedParent = new RLSRunViewGuardProvider(sysUser);
            mismatchedParent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
            mismatchedParent.SetTestMetadata(fx.Entities, [fx.Filter]);
            mismatchedParent.LiveState = {
                LoginName: 'mj_api_svc',
                LoginExempt: false,
                ActivePolicyCount: 1,
                PolicyHashes: new Map([['__mj.conversation', 'deadbeef-wrong-hash']]),
                ViewHashes: new Map(),
                ExistingIndexSignatures: new Set(),
            };
            const report = await mismatchedParent.VerifyRLSEnforcementRuntimeHealth();
            expect(report.Status).not.toBe('healthy');

            const mismatchedChild = new RLSRunViewGuardProvider(sysUser);
            mismatchedChild.SetTestMetadata(fx.Entities, [fx.Filter]);
            mismatchedChild.CopyRLSSessionStampingConfigFrom(mismatchedParent);
            mismatchedChild.LiveState = structuredClone(mismatchedParent.LiveState);
            expect((await mismatchedChild.VerifyRLSEnforcementRuntimeHealth()).Status).not.toBe('healthy');

            await mismatchedChild.RunView(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ID = '${UUID_A}'`,
                    ResultType: 'simple',
                },
                uiUser
            );
            expect(mismatchedChild.CapturedSQL.map(c => c.SQL).join('\n')).toContain(APP_LAYER_RLS_SENTINEL);
        });
    });

    describe('Plan-cache stability guard (AutoParameterizeLiteralUUIDs)', () => {
        const ssDialect = new SQLServerDialect();
        const pgDialect = new PostgreSQLDialect();
        const fx = makeConversationFixture();

        it('normalizes different literal GUID equality filters to BYTE-IDENTICAL SQL on both SQL Server and PostgreSQL', () => {
            const ssA = AutoParameterizeLiteralUUIDs(
                [`ConversationID = '${UUID_A}'`],
                fx.DetailEntity,
                fx.Entities,
                ssDialect,
                0
            );
            const ssB = AutoParameterizeLiteralUUIDs(
                [`ConversationID = '${UUID_B}'`],
                fx.DetailEntity,
                fx.Entities,
                ssDialect,
                0
            );
            expect(ssA.RewroteAny).toBe(true);
            expect(ssB.RewroteAny).toBe(true);
            expect(ssA.Clauses[0]).toBe(ssB.Clauses[0]);
            expect(ssA.Clauses[0]).toBe('ConversationID = @mj_p0');
            expect(ssA.Parameters[0].Value).toBe(UUID_A);
            expect(ssB.Parameters[0].Value).toBe(UUID_B);

            const pgA = AutoParameterizeLiteralUUIDs(
                [`"ConversationID" = '${UUID_A}'`],
                fx.DetailEntity,
                fx.Entities,
                pgDialect,
                0
            );
            const pgB = AutoParameterizeLiteralUUIDs(
                [`"ConversationID" = '${UUID_B}'`],
                fx.DetailEntity,
                fx.Entities,
                pgDialect,
                0
            );
            expect(pgA.RewroteAny).toBe(true);
            expect(pgB.RewroteAny).toBe(true);
            expect(pgA.Clauses[0]).toBe(pgB.Clauses[0]);
            expect(pgA.Clauses[0]).toBe('"ConversationID" = $1');
            expect(pgA.Parameters[0].Value).toBe(UUID_A);
            expect(pgB.Parameters[0].Value).toBe(UUID_B);
        });

        it('normalizes 1-item (=), power-of-2 bucketed 2..32-item IN (...), and >32-item OPENJSON on SQL Server while PostgreSQL always emits = ANY($1::uuid[])', () => {
            const makeList = (n: number) =>
                Array.from(
                    { length: n },
                    (_, i) => `'66666666-6666-4666-8666-${(i + 1).toString(16).padStart(12, '0')}'`
                ).join(', ');

            const ss1 = AutoParameterizeLiteralUUIDs([`ConversationDetailID IN ('${UUID_A}')`], fx.DetailArtifactEntity, fx.Entities, ssDialect, 0);
            expect(ss1.Clauses[0]).toBe('ConversationDetailID = @mj_p0');
            expect((ss1.Parameters[0] as TypedQueryParameter).SQLType).toBe('uniqueidentifier');

            const ss3 = AutoParameterizeLiteralUUIDs([`ConversationDetailID IN (${makeList(3)})`], fx.DetailArtifactEntity, fx.Entities, ssDialect, 0);
            const ss4 = AutoParameterizeLiteralUUIDs([`ConversationDetailID IN (${makeList(4)})`], fx.DetailArtifactEntity, fx.Entities, ssDialect, 0);
            expect(ss3.Clauses[0]).toBe('ConversationDetailID IN (@mj_p0, @mj_p1, @mj_p2, @mj_p3)');
            expect(ss3.Clauses[0]).toBe(ss4.Clauses[0]);
            expect(ss3.Parameters).toHaveLength(4);

            const ss5 = AutoParameterizeLiteralUUIDs([`ConversationDetailID IN (${makeList(5)})`], fx.DetailArtifactEntity, fx.Entities, ssDialect, 0);
            const ss8 = AutoParameterizeLiteralUUIDs([`ConversationDetailID IN (${makeList(8)})`], fx.DetailArtifactEntity, fx.Entities, ssDialect, 0);
            expect(ss5.Clauses[0]).toBe(ss8.Clauses[0]);
            expect(ss5.Parameters).toHaveLength(8);

            const ss33 = AutoParameterizeLiteralUUIDs([`ConversationDetailID IN (${makeList(33)})`], fx.DetailArtifactEntity, fx.Entities, ssDialect, 0);
            const ss40 = AutoParameterizeLiteralUUIDs([`ConversationDetailID IN (${makeList(40)})`], fx.DetailArtifactEntity, fx.Entities, ssDialect, 0);
            expect(ss33.Clauses[0]).toContain('OPENJSON(@mj_p0)');
            expect(ss33.Clauses[0]).toBe(ss40.Clauses[0]);
            expect((ss33.Parameters[0] as TypedQueryParameter).SQLType).toBe('nvarchar(max)');

            const pg1 = AutoParameterizeLiteralUUIDs([`"ConversationDetailID" IN ('${UUID_A}')`], fx.DetailArtifactEntity, fx.Entities, pgDialect, 0);
            const pg5 = AutoParameterizeLiteralUUIDs([`"ConversationDetailID" IN (${makeList(5)})`], fx.DetailArtifactEntity, fx.Entities, pgDialect, 0);
            const pg40 = AutoParameterizeLiteralUUIDs([`"ConversationDetailID" IN (${makeList(40)})`], fx.DetailArtifactEntity, fx.Entities, pgDialect, 0);

            expect(pg1.Clauses[0]).toBe('"ConversationDetailID" = ANY($1::uuid[])');
            expect(pg1.Clauses[0]).toBe(pg5.Clauses[0]);
            expect(pg5.Clauses[0]).toBe(pg40.Clauses[0]);
            expect((pg5.Parameters[0] as TypedQueryParameter).SQLType).toBe('uuid[]');
        });

        it('normalizes same-bucket compound equality + IN + NOT IN filters with distinct UUIDs to BYTE-IDENTICAL SQL on both dialects', () => {
            const ssQueryA = `ConversationDetailID IN ('${UUID_A}', '${UUID_B}', '${UUID_C}') AND ArtifactVersionID NOT IN ('${UUID_D}') AND ID <> '${UUID_E}'`;
            const ssQueryB = `ConversationDetailID IN ('${UUID_E}', '${UUID_D}', '${UUID_C}', '${UUID_B}') AND ArtifactVersionID NOT IN ('${UUID_A}') AND ID <> '${UUID_B}'`;

            const ssResA = AutoParameterizeLiteralUUIDs([ssQueryA], fx.DetailArtifactEntity, fx.Entities, ssDialect, 0);
            const ssResB = AutoParameterizeLiteralUUIDs([ssQueryB], fx.DetailArtifactEntity, fx.Entities, ssDialect, 0);
            expect(ssResA.Clauses[0]).toBe(ssResB.Clauses[0]);
            expect(ssResA.Parameters).toHaveLength(6); // 4 (bucketed IN) + 1 (<>) + 1 (<>)
            expect(ssResB.Parameters).toHaveLength(6);

            const pgQueryA = `"ConversationDetailID" IN ('${UUID_A}') AND "ArtifactVersionID" NOT IN ('${UUID_B}', '${UUID_C}') AND "ID" <> '${UUID_D}'`;
            const pgQueryB = `"ConversationDetailID" IN ('${UUID_E}', '${UUID_D}', '${UUID_C}', '${UUID_B}', '${UUID_A}') AND "ArtifactVersionID" NOT IN ('${UUID_A}') AND "ID" <> '${UUID_E}'`;

            const pgResA = AutoParameterizeLiteralUUIDs([pgQueryA], fx.DetailArtifactEntity, fx.Entities, pgDialect, 0);
            const pgResB = AutoParameterizeLiteralUUIDs([pgQueryB], fx.DetailArtifactEntity, fx.Entities, pgDialect, 0);
            expect(pgResA.Clauses[0]).toBe(pgResB.Clauses[0]);
            expect(pgResA.Parameters).toHaveLength(3);
            expect(pgResB.Parameters).toHaveLength(3);
        });

        it('end-to-end RunView emits BYTE-IDENTICAL SQL strings for same-bucket (3-ID vs 4-ID) and single-ID filters', async () => {
            const provider = new RLSRunViewGuardProvider(sysUser);
            provider.SetTestMetadata(fx.Entities, [fx.Filter]);

            await provider.RunView(
                {
                    EntityName: 'MJ: Conversation Detail Artifacts',
                    ExtraFilter: `ConversationDetailID IN ('${UUID_A}', '${UUID_B}', '${UUID_C}')`,
                    ResultType: 'simple',
                },
                uiUser
            );
            const sqlFor3 = provider.CapturedSQL[0]?.SQL ?? '';

            provider.CapturedSQL = [];
            await provider.RunView(
                {
                    EntityName: 'MJ: Conversation Detail Artifacts',
                    ExtraFilter: `ConversationDetailID IN ('${UUID_B}', '${UUID_C}', '${UUID_D}', '${UUID_E}')`,
                    ResultType: 'simple',
                },
                uiUser
            );
            const sqlFor4 = provider.CapturedSQL[0]?.SQL ?? '';

            expect(sqlFor3).toContain('ConversationDetailID IN (@mj_p0, @mj_p1, @mj_p2, @mj_p3)');
            expect(sqlFor3).toBe(sqlFor4);
        });

        it('coexists cleanly with rlsBinder in RunViewCore on both SQL Server and PostgreSQL with zero parameter collisions', async () => {
            // SQL Server: ExtraFilter UUID auto-param (@mj_p0) + RLS binder (@p1) coexist cleanly
            const ssProvider = new RLSRunViewGuardProvider(sysUser);
            ssProvider.ConfigureRLSEnforcementRollout({ Mode: 'off' });
            ssProvider.SetTestMetadata(fx.Entities, [fx.Filter]);

            await ssProvider.RunView(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `ID = '${UUID_A}'`,
                    ResultType: 'simple',
                },
                uiUser
            );

            const ssCall = ssProvider.CapturedSQL[0];
            expect(ssCall).toBeDefined();
            expect(ssCall.SQL).toContain('@mj_p0');
            expect(ssCall.SQL).toContain('@p1');
            expect(ssCall.SQL).not.toContain(`'${uiUser.ID}'`);
            const ssParams = ssCall.Params as Array<{ Name: string; Value: unknown }>;
            expect(ssParams).toHaveLength(2);
            expect(ssParams[0].Value).toBe(UUID_A);
            expect(ssParams[1].Value).toBe(uiUser.ID);

            // PostgreSQL: ExtraFilter UUID auto-param ($1) + RLS binder ($2) align 1-to-1
            class PGRLSGuardProvider extends RLSRunViewGuardProvider {
                private readonly _pg = new PostgreSQLDialect();
                public override get PlatformKey(): 'postgresql' {
                    return 'postgresql' as unknown as 'sqlserver';
                }
                public override get Dialect(): SQLServerDialect {
                    return this._pg as unknown as SQLServerDialect;
                }
                protected override getDialect(): SQLServerDialect {
                    return this._pg as unknown as SQLServerDialect;
                }
                public override QuoteIdentifier(name: string): string {
                    return `"${name}"`;
                }
                public override QuoteSchemaAndView(schema: string, view: string): string {
                    return `${schema}."${view}"`;
                }
            }
            const pgProvider = new PGRLSGuardProvider(sysUser);
            pgProvider.ConfigureRLSEnforcementRollout({ Mode: 'off' });
            pgProvider.SetTestMetadata(fx.Entities, [fx.Filter]);

            await pgProvider.RunView(
                {
                    EntityName: 'MJ: Conversations',
                    ExtraFilter: `"ID" = '${UUID_A}'`,
                    ResultType: 'simple',
                },
                uiUser
            );

            const pgCall = pgProvider.CapturedSQL[0];
            expect(pgCall).toBeDefined();
            expect(pgCall.SQL).toContain('$1');
            expect(pgCall.SQL).toContain('$2');
            expect(pgCall.SQL).not.toContain(`'${uiUser.ID}'`);
            const pgParams = pgCall.Params as Array<{ Value: unknown }>;
            expect(pgParams).toHaveLength(2);
            expect(pgParams[0].Value).toBe(UUID_A);
            expect(pgParams[1].Value).toBe(uiUser.ID);
        });
    });

    describe('CheckUpdateRLSPostImage native-op gating', () => {
        it('skips redundant app-layer Role RLS query in CheckUpdateRLSPostImage when native Update RLS is verified active, and fails closed otherwise', async () => {
            const fx = makeConversationFixture();
            const convOnly = [fx.ConversationEntity];
            const parent = new RLSRunViewGuardProvider(sysUser);
            parent.ConfigureRLSEnforcementRollout({ Mode: 'sensitive' });
            parent.SetTestMetadata(convOnly, [fx.Filter]);
            parent.LiveState = {
                LoginName: 'mj_api_svc',
                LoginExempt: false,
                ActivePolicyCount: 1,
                PolicyHashes: new Map([['__mj.conversation', fx.ExpectedHash]]),
                ViewHashes: new Map(),
                ExistingIndexSignatures: new Set(),
            };
            await parent.VerifyRLSEnforcementRuntimeHealth();

            const child = new RLSRunViewGuardProvider(sysUser);
            child.SetTestMetadata(convOnly, [fx.Filter]);
            child.CopyRLSSessionStampingConfigFrom(parent);

            const fieldValues: Readonly<Record<string, unknown>> = {
                ID: UUID_A,
                UserID: uiUser.ID,
                AnchorKey: 'updated',
                LinkedRecordID: null,
            };
            const fakeEntity = {
                EntityInfo: fx.ConversationEntity,
                Fields: [
                    { Name: 'ID', Value: UUID_A, Dirty: false },
                    { Name: 'UserID', Value: uiUser.ID, Dirty: true },
                    { Name: 'AnchorKey', Value: 'updated', Dirty: true },
                    { Name: 'LinkedRecordID', Value: null, Dirty: false },
                ],
                ISAParent: null,
                Get: (fieldName: string): unknown => fieldValues[fieldName] ?? null,
            };

            const checkPostImage = (child as unknown as {
                CheckUpdateRLSPostImage(entity: unknown, user: UserInfo): Promise<boolean>;
            }).CheckUpdateRLSPostImage.bind(child);

            await checkPostImage(fakeEntity, uiUser);
            expect(child.CapturedSQL[0].SQL).toContain(APP_LAYER_RLS_SENTINEL);
            child.LiveState = structuredClone(parent.LiveState);
            await child.VerifyRLSEnforcementRuntimeHealth();

            // Verified native Update RLS -> skips redundant app-layer Role RLS query cleanly
            child.CapturedSQL = [];
            const verifiedRes = await checkPostImage(fakeEntity, uiUser);
            expect(verifiedRes).toBe(true);
            expect(child.CapturedSQL).toHaveLength(0);

            // Drifted entity -> fails closed and executes app-layer Role RLS post-image check
            child.MarkDriftForTest('MJ: Conversations', 'simulated drift');
            await checkPostImage(fakeEntity, uiUser);
            expect(child.CapturedSQL.length).toBeGreaterThanOrEqual(1);
            expect(child.CapturedSQL[0].SQL).toContain(APP_LAYER_RLS_SENTINEL);
        });
    });
});
