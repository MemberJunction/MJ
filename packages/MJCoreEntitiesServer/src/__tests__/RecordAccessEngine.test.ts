import { describe, expect, it, beforeEach, vi } from 'vitest';
import { EntityInfo, RLS_PROTECTED_BOOTSTRAP_ENTITIES, UserInfo } from '@memberjunction/core';
import {
    CORE_CONVERSATION_TYPE_ID_AGENT_CHANNEL,
    CORE_ENTITY_ID_AGENT_CHANNEL_PARTICIPANTS,
    CORE_ENTITY_ID_ARTIFACTS,
    CORE_ENTITY_ID_COLLECTIONS,
    CORE_ENTITY_ID_CONVERSATIONS,
    CORE_ENTITY_ID_EMPLOYEES,
    CORE_ENTITY_ID_NOTETAKER_SESSION_PARTICIPANTS,
    CORE_ENTITY_ID_NOTETAKER_SESSIONS,
    CORE_ENTITY_ID_PROJECTS,
    CORE_ENTITY_ID_TRANSCRIPTS,
    CORE_GRANT_SOURCE_SPECS,
    CORE_HIERARCHY_CLOSURE_SPECS,
    RECORD_ACCESS_KEY_MAX_LENGTH,
    RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH,
    BuildCoreGrantDriftCheckQuery,
    BuildCoreGrantReconcileStatements,
    BuildCoreHierarchyDriftCheckQuery,
    BuildCoreHierarchyReconcileStatements,
    BuildExpectedCoreGrantSelectSql,
    BuildSourceRecordKeyExprSql,
    CompileSafePrincipalUuidExprSql,
} from '../custom/RecordAccessCoreSql';
import {
    BaseRecordAccessProjector,
    CanonicalizeRecordKeyAndUUID,
    CanonicalizeSourceRecordKey,
    RecordAccessEngine,
    type RecordAccessGrantSpec,
    type RecordAccessReconcileResult,
    type RecordAccessSqlExecutor,
} from '../custom/RecordAccessEngine';

interface LoggedSqlCall {
    sql: string;
    params: unknown[];
    isMutation: boolean;
}

const ADMIN_USER = {
    ID: 'aaaaaaaa-1111-4111-8111-111111111111',
    Name: 'System Admin',
    Email: 'sys@example.com',
    UserRoles: [],
} as unknown as UserInfo;

const TEST_USER_1 = '11111111-2222-4333-8444-555555555551';
const TEST_USER_2 = '11111111-2222-4333-8444-555555555552';
const RECORD_UUID_RAW = '99999999-AAAA-4BBB-8CCC-DDDDDDDDDDDD';
const RECORD_UUID_LOWER = '99999999-aaaa-4bbb-8ccc-dddddddddddd';
const DEALS_ENTITY_ID = '22222222-3333-4444-8555-666666666661';
const DEAL_TEAM_ENTITY_ID = '22222222-3333-4444-8555-666666666662';

function makeEntities(): EntityInfo[] {
    const collections = new EntityInfo({
        ID: CORE_ENTITY_ID_COLLECTIONS,
        Name: 'MJ: Collections',
        SchemaName: '__mj',
        BaseTable: 'Collection',
        BaseView: 'vwCollections',
        RecordAccessModel: 'Catalog',
    });
    const employees = new EntityInfo({
        ID: CORE_ENTITY_ID_EMPLOYEES,
        Name: 'MJ: Employees',
        SchemaName: '__mj',
        BaseTable: 'Employee',
        BaseView: 'vwEmployees',
        RecordAccessModel: 'Catalog',
    });
    const rag = new EntityInfo({
        ID: '33333333-3333-4444-8555-666666666661',
        Name: 'MJ: Record Access Grants',
        SchemaName: '__mj',
        BaseTable: 'RecordAccessGrant',
        BaseView: 'vwRecordAccessGrants',
        RecordAccessModel: 'Catalog',
    });
    const deals = new EntityInfo({
        ID: DEALS_ENTITY_ID,
        Name: 'Deals',
        SchemaName: 'sales',
        BaseTable: 'Deal',
        BaseView: 'vwDeals',
        RecordAccessModel: 'Catalog',
    });
    const dealTeam = new EntityInfo({
        ID: DEAL_TEAM_ENTITY_ID,
        Name: 'Deal Team Members',
        SchemaName: 'sales',
        BaseTable: 'DealTeamMember',
        BaseView: 'vwDealTeamMembers',
        RecordAccessModel: 'Catalog',
    });
    const users = new EntityInfo({
        ID: '44444444-3333-4444-8555-666666666661',
        Name: 'MJ: Users',
        SchemaName: '__mj',
        BaseTable: 'User',
        BaseView: 'vwUsers',
        RecordAccessModel: 'Catalog',
    });
    return [collections, employees, rag, deals, dealTeam, users];
}

function makeMockExecutor(
    platform: 'sqlserver' | 'postgresql',
    handler: (sql: string, params: unknown[]) => unknown[] | Promise<unknown[]>
): {
    exec: RecordAccessSqlExecutor;
    calls: LoggedSqlCall[];
    txLog: string[];
} {
    const entities = makeEntities();
    const calls: LoggedSqlCall[] = [];
    const txLog: string[] = [];
    const exec: RecordAccessSqlExecutor = {
        PlatformKey: platform,
        Entities: entities,
        EntityByName: (name: string) => entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase()),
        ExecuteSQL: async <T>(
            query: string,
            parameters: unknown[] = [],
            options?: { description?: string; ignoreLogging?: boolean; isMutation?: boolean }
        ): Promise<T[]> => {
            calls.push({ sql: query, params: parameters, isMutation: Boolean(options?.isMutation) });
            return (await handler(query, parameters)) as T[];
        },
        BeginTransaction: async () => {
            txLog.push('BEGIN');
        },
        CommitTransaction: async () => {
            txLog.push('COMMIT');
        },
        RollbackTransaction: async () => {
            txLog.push('ROLLBACK');
        },
    };
    return { exec, calls, txLog };
}

beforeEach(() => {
    RecordAccessEngine.Instance.ResetForTesting();
});

describe('RecordAccessEngine & RecordAccessCoreSql', () => {
    it('canonicalizes raw UUID, ID|<uuid>, composite keys, and oversized keys deterministically', () => {
        expect(CanonicalizeRecordKeyAndUUID(RECORD_UUID_RAW)).toEqual({
            RecordUUID: RECORD_UUID_LOWER,
            RecordKey: RECORD_UUID_LOWER,
        });
        expect(CanonicalizeRecordKeyAndUUID(`id|${RECORD_UUID_RAW}`)).toEqual({
            RecordUUID: RECORD_UUID_LOWER,
            RecordKey: RECORD_UUID_LOWER,
        });
        expect(CanonicalizeRecordKeyAndUUID(' TenantA | Deal_42 ')).toEqual({
            RecordUUID: null,
            RecordKey: 'tenanta | deal_42',
        });

        const longKey = 'X'.repeat(RECORD_ACCESS_KEY_MAX_LENGTH + 50);
        const hashed = CanonicalizeRecordKeyAndUUID(longKey);
        expect(hashed.RecordUUID).toBeNull();
        expect(hashed.RecordKey.startsWith('sha256:')).toBe(true);
        expect(hashed.RecordKey.length).toBe(7 + 64);

        const longSourceKey = 'Y'.repeat(RECORD_ACCESS_SOURCE_KEY_MAX_LENGTH + 10);
        const hashedSrc = CanonicalizeSourceRecordKey(longSourceKey);
        expect(hashedSrc.startsWith('sha256:')).toBe(true);
        expect(hashedSrc.length).toBe(7 + 64);

        // M1: Astral emoji / CJK UTF-8 byte boundary (100 rockets = 200 UTF-16 chars but 400 UTF-8 bytes > 350 -> hashed)
        const rocketKey100 = '🚀'.repeat(100);
        const rocketHashed = CanonicalizeRecordKeyAndUUID(`\t\u00a0${rocketKey100}\r\n`);
        expect(rocketHashed.RecordUUID).toBeNull();
        expect(rocketHashed.RecordKey.startsWith('sha256:')).toBe(true);

        // 87 rockets = 348 UTF-8 bytes <= 350 -> unhashed after canonical whitespace trim
        const rocketKey87 = '🚀'.repeat(87);
        expect(CanonicalizeRecordKeyAndUUID(`\v\f ${rocketKey87}\u00a0`).RecordKey).toBe(rocketKey87);

        // Source key boundary: 63 rockets = 252 UTF-8 bytes > 250 -> hashed
        expect(CanonicalizeSourceRecordKey('🚀'.repeat(63)).startsWith('sha256:')).toBe(true);
        expect(CanonicalizeSourceRecordKey('🚀'.repeat(62))).toBe('🚀'.repeat(62));
    });

    it('SyncRecordGrants coalesces duplicate principals, removes stale grants, updates diffs, and validates PrincipalID rules', async () => {
        const existingRows = [
            {
                ID: 'existing-keep-update',
                RecordUUID: RECORD_UUID_LOWER,
                PrincipalType: 'User',
                PrincipalID: TEST_USER_1,
                CanRead: true,
                CanUpdate: false,
                CanDelete: false,
                CanShare: false,
                MaxVisibilityTier: 0,
                InheritUpHierarchy: false,
                PropagatesToLinked: true,
                ExpiresAt: null,
            },
            {
                ID: 'existing-orphan',
                RecordUUID: RECORD_UUID_LOWER,
                PrincipalType: 'User',
                PrincipalID: TEST_USER_2,
                CanRead: true,
                CanUpdate: false,
                CanDelete: false,
                CanShare: false,
                MaxVisibilityTier: 0,
                InheritUpHierarchy: false,
                PropagatesToLinked: true,
                ExpiresAt: null,
            },
        ];

        const { exec, calls, txLog } = makeMockExecutor('postgresql', (sql) => {
            if (sql.startsWith('SELECT ')) {
                return existingRows;
            }
            return [];
        });

        const grants: RecordAccessGrantSpec[] = [
            {
                PrincipalType: 'User',
                PrincipalID: TEST_USER_1.toUpperCase(),
                CanRead: true,
                CanUpdate: false,
                MaxVisibilityTier: 0,
                InheritUpHierarchy: false,
            },
            {
                // Same user granted again with broader privilege + InheritUpHierarchy -> coalesced
                PrincipalType: 'User',
                PrincipalID: TEST_USER_1,
                CanRead: true,
                CanUpdate: true,
                MaxVisibilityTier: 1,
                InheritUpHierarchy: true,
            },
            {
                PrincipalType: 'Everyone',
                PrincipalID: null,
                CanRead: true,
                MaxVisibilityTier: 3,
            },
        ];

        const stats = await RecordAccessEngine.Instance.SyncRecordGrantsWithStats(
            'Deals',
            `ID|${RECORD_UUID_RAW}`,
            'Team',
            'Deal Team Members',
            'src-1',
            grants,
            ADMIN_USER,
            exec
        );

        expect(txLog).toEqual(['BEGIN', 'COMMIT']);
        expect(stats).toEqual({ GrantsUpserted: 2, GrantsDeleted: 1 });
        expect(calls.some((c) => c.sql.includes('DELETE FROM "__mj"."RecordAccessGrant"') && c.params.some((p) => (p as { Value: unknown }).Value === 'existing-orphan'))).toBe(true);
        expect(calls.some((c) => c.sql.includes('UPDATE "__mj"."RecordAccessGrant"') && c.sql.includes('$8'))).toBe(true);
        expect(calls.some((c) => c.sql.includes('INSERT INTO "__mj"."RecordAccessGrant"'))).toBe(true);

        // Broadcast principal with non-null PrincipalID must reject loudly
        await expect(
            RecordAccessEngine.Instance.SyncRecordGrants(
                'Deals',
                RECORD_UUID_RAW,
                'Projector',
                'Deal Team Members',
                'src-2',
                [{ PrincipalType: 'Everyone', PrincipalID: TEST_USER_1, CanRead: true, MaxVisibilityTier: 3 }],
                ADMIN_USER,
                exec
            )
        ).rejects.toThrow(/requires PrincipalID to be null/);

        // Non-broadcast principal without UUID must reject
        await expect(
            RecordAccessEngine.Instance.SyncRecordGrants(
                'Deals',
                RECORD_UUID_RAW,
                'Projector',
                'Deal Team Members',
                'src-2',
                [{ PrincipalType: 'User', PrincipalID: null, CanRead: true, MaxVisibilityTier: 0 }],
                ADMIN_USER,
                exec
            )
        ).rejects.toThrow(/requires a valid UUID PrincipalID/);
    });

    it('CheckGrants executes read-only SQL across all 5 Core sources + 2 closures on SQL Server & PostgreSQL and surfaces drift', async () => {
        for (const platform of ['sqlserver', 'postgresql'] as const) {
            const { exec, calls, txLog } = makeMockExecutor(platform, (sql) => {
                // Inject drift on CollectionOwner source
                if (sql.includes('Collection') && (sql.includes("'Owner'") || sql.includes("N'Owner'"))) {
                    return [
                        {
                            ExpectedCount: 5,
                            ActualCount: 4,
                            MissingCount: 1,
                            OrphanedCount: 0,
                            StaleCount: 0,
                            ExpectedChecksum: '100',
                            ActualChecksum: '99',
                        },
                    ];
                }
                return [
                    {
                        ExpectedCount: 3,
                        ActualCount: 3,
                        MissingCount: 0,
                        OrphanedCount: 0,
                        StaleCount: 0,
                        ExpectedChecksum: '42',
                        ActualChecksum: '42',
                        ViolationCount: 0,
                    },
                ];
            });

            const report = await RecordAccessEngine.Instance.CheckGrants(ADMIN_USER, undefined, exec);
            expect(txLog).toEqual([]); // Strictly read-only: zero transactions
            expect(calls.every((c) => !c.isMutation)).toBe(true);
            expect(report.Sources).toHaveLength(16); // 13 Core grant sources + 3 hierarchy closures
            expect(report.Healthy).toBe(false);
            expect(report.TotalMissing).toBe(1);
            expect(RecordAccessEngine.Instance.LastDriftReport).toEqual(report);
        }
    });

    it('ReconcileAll acquires SourceTable lock before MJ_RHC lock and before CheckViolations, aborts on cycle, and pre-validates --commit-model', async () => {
        const cycleSqlSeq: string[] = [];
        const { exec: cycleExec, txLog: cycleTx } = makeMockExecutor('sqlserver', (sql) => {
            cycleSqlSeq.push(sql);
            if (sql.includes('ViolationCount')) {
                return [{ ViolationCount: 2 }];
            }
            return [];
        });

        const cycleRes = await RecordAccessEngine.Instance.ReconcileAll(
            ADMIN_USER,
            { CommitModel: true },
            cycleExec
        );
        expect(cycleRes.Success).toBe(false);
        expect(cycleTx).toEqual(['BEGIN', 'ROLLBACK']);
        expect(cycleRes.Errors[0]).toMatch(/cycle or depth > 32/);
        expect(cycleRes.ModelCommittedEntities).toEqual([]);
        const srcLockIdx = cycleSqlSeq.findIndex((s) => s.includes('WITH (TABLOCK, HOLDLOCK)'));
        const appLockIdx = cycleSqlSeq.findIndex((s) => s.includes('sp_getapplock'));
        const violIdx = cycleSqlSeq.findIndex((s) => s.includes('ViolationCount'));
        expect(srcLockIdx).toBeGreaterThanOrEqual(0);
        expect(appLockIdx).toBeGreaterThan(srcLockIdx);
        expect(violIdx).toBeGreaterThan(appLockIdx);

        // Clean parity run commits 'MJ: Collections' (+ HasContainmentClosure), executes registered Tier-2 projector, and guards unsafe entities
        const tier2MockReconcile = vi.fn(
            async (): Promise<RecordAccessReconcileResult> => ({
                EntityName: 'Deals',
                RecordsScanned: 10,
                GrantsUpserted: 4,
                GrantsDeleted: 1,
            })
        );
        class TestDealsProjector extends BaseRecordAccessProjector {
            readonly SupportedEntities = ['Deals'];
            async SyncRecordGrants(): Promise<void> {}
            ReconcileAll = tier2MockReconcile;
        }
        const projectorInst = new TestDealsProjector();
        RecordAccessEngine.Instance.RegisterProjector(projectorInst);

        const committedUpdates: string[] = [];
        const { exec: cleanExec, calls, txLog: cleanTx } = makeMockExecutor('postgresql', (sql) => {
            if (sql.includes('ViolationCount')) {
                return [{ ViolationCount: 0 }];
            }
            if (sql.includes('MissingCount')) {
                return [
                    {
                        ExpectedCount: 2,
                        ActualCount: 2,
                        MissingCount: 0,
                        OrphanedCount: 0,
                        StaleCount: 0,
                        ExpectedChecksum: '7',
                        ActualChecksum: '7',
                        ViolationCount: 0,
                    },
                ];
            }
            if (sql.includes('PolicyCount')) {
                return [{ PolicyCount: 0 }];
            }
            if (sql.includes('UPDATE "__mj"."Entity" SET "RecordAccessModel"')) {
                committedUpdates.push(sql);
                return [];
            }
            return [];
        });

        const cleanRes = await RecordAccessEngine.Instance.ReconcileAll(
            ADMIN_USER,
            { CommitModel: true },
            cleanExec
        );
        expect(cleanRes.Success).toBe(true);
        expect(tier2MockReconcile).toHaveBeenCalledTimes(1);
        expect(cleanRes.ModelCommittedEntities).toEqual(['MJ: Collections', 'Deals']);
        expect(committedUpdates).toHaveLength(2);
        expect(committedUpdates[0]).toContain('"HasContainmentClosure" = TRUE');
        const pgSrcLockIdx = calls.findIndex((c) => c.sql.includes('lock table "__mj"."Employee" in share mode'));
        const pgAdvLockIdx = calls.findIndex((c) => c.sql.includes('pg_advisory_xact_lock'));
        const pgViolIdx = calls.findIndex((c) => c.sql.includes('ViolationCount'));
        expect(pgSrcLockIdx).toBeGreaterThanOrEqual(0);
        expect(pgAdvLockIdx).toBeGreaterThan(pgSrcLockIdx);
        expect(pgViolIdx).toBeGreaterThan(pgAdvLockIdx);

        // L1: Protected bootstrap/helper entity and uncovered entity must fail BEFORE opening any mutation transaction
        for (const protectedName of ['MJ: Record Access Grants', ...RLS_PROTECTED_BOOTSTRAP_ENTITIES].slice(0, 2)) {
            if (!cleanExec.EntityByName(protectedName)) continue;
            const beforeTxCount = cleanTx.length;
            const refuseRes = await RecordAccessEngine.Instance.ReconcileAll(
                ADMIN_USER,
                { EntityName: protectedName, CommitModel: true },
                cleanExec
            );
            expect(refuseRes.Success).toBe(false);
            expect(refuseRes.Errors[0]).toMatch(/Refusing --commit-model for protected infrastructure/);
            expect(cleanTx.length).toBe(beforeTxCount);
        }

        const preTxUncoveredCount = cleanTx.length;
        const uncoveredRes = await RecordAccessEngine.Instance.ReconcileAll(
            ADMIN_USER,
            { EntityName: 'Deal Team Members', CommitModel: true },
            cleanExec
        );
        expect(uncoveredRes.Success).toBe(false);
        expect(uncoveredRes.Errors[0]).toMatch(/no Core grant projection, active EntityAccessPolicy, or registered IRecordAccessProjector/);
        expect(cleanTx.length).toBe(preTxUncoveredCount);
    });

    it('BuildCoreGrantDriftCheckQuery and BuildCoreGrantReconcileStatements ignore entity filter for fixed-target sources and quote cleanly per dialect', () => {
        const collPermSpec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'CollectionPermission')!;
        const driftSql = BuildCoreGrantDriftCheckQuery('sqlserver', '__mj', collPermSpec, DEALS_ENTITY_ID);
        expect(driftSql.Sql).toContain('CAST(a.[RecordKey] AS VARBINARY(700))');
        expect(driftSql.Parameters.some((p) => p.Value === DEALS_ENTITY_ID)).toBe(false);

        const acrDriftSql = BuildCoreGrantDriftCheckQuery(
            'sqlserver',
            '__mj',
            CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'AccessControlRule')!,
            null
        );
        expect(acrDriftSql.Sql).toContain('[__mj].[fn_mj_rls_utf8_sha256]');
        expect(acrDriftSql.Sql).toContain('[__mj].[fn_mj_rls_utf8_byte_length]');

        const acrDriftPg = BuildCoreGrantDriftCheckQuery(
            'postgresql',
            '__mj',
            CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'AccessControlRule')!,
            null
        );
        expect(acrDriftPg.Sql).toContain('octet_length(convert_to(');
        expect(acrDriftPg.Sql).toContain("E' \\t\\r\\n\\f\\v\\u00a0'");

        const recPg = BuildCoreGrantReconcileStatements('postgresql', '__mj', collPermSpec, null);
        expect(recPg.DeleteOrphans.Sql).toContain('DELETE FROM "__mj"."RecordAccessGrant" AS a');
        expect(recPg.UpdateStale.Sql).toContain('UPDATE "__mj"."RecordAccessGrant" AS a SET');
        expect(recPg.InsertMissing.Sql).toContain('INSERT INTO "__mj"."RecordAccessGrant"');

        const empDrift = BuildCoreHierarchyDriftCheckQuery('sqlserver', '__mj', {
            SourceName: 'Test',
            EntityID: CORE_ENTITY_ID_EMPLOYEES,
            EntityName: 'MJ: Employees',
            TableName: 'Employee',
            ParentColumn: 'SupervisorID',
            InheritanceScope: 'Reporting',
        });
        expect(empDrift.Sql).toContain('CHECKSUM_AGG');

        const empRecPg = BuildCoreHierarchyReconcileStatements('postgresql', '__mj', {
            SourceName: 'Test',
            EntityID: CORE_ENTITY_ID_EMPLOYEES,
            EntityName: 'MJ: Employees',
            TableName: 'Employee',
            ParentColumn: 'SupervisorID',
            InheritanceScope: 'Reporting',
        });
        expect(empRecPg.AcquireSourceTableLock.Sql).toContain('lock table "__mj"."Employee" in share mode');
        expect(empRecPg.AcquireLock.Sql).toContain('pg_advisory_xact_lock');
        expect(empRecPg.InsertMissing.Sql).toContain('$1::uuid');
        expect(empRecPg.InsertMissing.Sql).toContain('$2::varchar(30)');
    });

    it('B5: percent-escapes composite PK delimiters (|, =) in BuildSourceRecordKeyExprSql and guards PG text PrincipalIDs via regex', () => {
        const compositeSrc = new EntityInfo({
            ID: '55555555-5555-4555-8555-555555555501',
            Name: 'Composite Key Items',
            SchemaName: 'sales',
            BaseTable: 'CompositeKeyItem',
            BaseView: 'vwCompositeKeyItems',
            EntityFields: [
                { ID: 'ck-1', Name: 'PartA', Type: 'nvarchar', IsPrimaryKey: true, IsVirtual: false, Sequence: 1 },
                { ID: 'ck-2', Name: 'PartB', Type: 'nvarchar', IsPrimaryKey: true, IsVirtual: false, Sequence: 2 },
                { ID: 'ck-3', Name: 'TextUserID', Type: 'nvarchar', IsPrimaryKey: false, IsVirtual: false, Sequence: 3 },
            ],
        });
        const ssExpr = BuildSourceRecordKeyExprSql('sqlserver', '__mj', compositeSrc, 'src');
        const pgExpr = BuildSourceRecordKeyExprSql('postgresql', '__mj', compositeSrc, 'src');
        expect(ssExpr).toContain("N'%7C'");
        expect(ssExpr).toContain("N'%3D'");
        expect(ssExpr).toContain("N'%25'");
        expect(pgExpr).toContain("'%7C'");
        expect(pgExpr).toContain("'%3D'");
        expect(pgExpr).toContain("'%25'");

        const textField = compositeSrc.Fields.find((f) => f.Name === 'TextUserID')!;
        const pgPrincipal = CompileSafePrincipalUuidExprSql('postgresql', textField, 'src."TextUserID"');
        expect(pgPrincipal).toContain("~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'");
        expect(pgPrincipal).toContain('ELSE NULL::uuid END');
    });

    it('generates Slice 4 Core projections (Projects, Conversations, AgentChannels, Artifacts, Transcripts, Notetaker) + gated ResourcePermission + Artifact closure', () => {
        const expectedIds = [
            'ProjectOwner',
            'ConversationOwner',
            'AgentChannelParticipant',
            'ArtifactOwner',
            'TranscriptOwner',
            'TranscriptParticipant',
            'NotetakerSessionOwner',
            'NotetakerSessionParticipant',
        ] as const;

        for (const sourceId of expectedIds) {
            const spec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === sourceId);
            expect(spec, `Missing CoreGrantSourceSpec ${sourceId}`).toBeDefined();
            const ss = BuildExpectedCoreGrantSelectSql('sqlserver', '__mj', spec!, null);
            const pg = BuildExpectedCoreGrantSelectSql('postgresql', '__mj', spec!, null);
            expect(ss.length).toBeGreaterThan(50);
            expect(pg.length).toBeGreaterThan(50);
        }

        // ProjectOwner maps NULL OwnerUserID -> Everyone (Tier 3, CanRead only) & OwnerUserID -> User (Tier 0, full CRUD)
        const projSpec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'ProjectOwner')!;
        expect(BuildExpectedCoreGrantSelectSql('sqlserver', '__mj', projSpec, null)).toContain(
            `WHEN p.[OwnerUserID] IS NULL THEN N'Everyone' ELSE N'User'`
        );
        expect(BuildExpectedCoreGrantSelectSql('postgresql', '__mj', projSpec, null)).toContain(
            `WHEN p."OwnerUserID" IS NULL THEN 'Everyone' ELSE 'User'`
        );

        // ConversationOwner excludes deleted & anchored rows; AgentChannelParticipant targets AGENT_CHANNEL conversations
        const convOwnerSpec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'ConversationOwner')!;
        const convOwnerSs = BuildExpectedCoreGrantSelectSql('sqlserver', '__mj', convOwnerSpec, null);
        expect(convOwnerSs).toContain(`'${CORE_ENTITY_ID_CONVERSATIONS}'`);
        expect(convOwnerSs).toContain(`[__mj_DeletedAt] IS NULL`);
        expect(convOwnerSs).toContain(`[AnchorType] IS NULL`);

        const acpSpec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'AgentChannelParticipant')!;
        const acpPg = BuildExpectedCoreGrantSelectSql('postgresql', '__mj', acpSpec, null);
        expect(acpPg).toContain(`'${CORE_CONVERSATION_TYPE_ID_AGENT_CHANNEL}'::uuid`);
        expect(acpPg).toContain(`'${CORE_ENTITY_ID_AGENT_CHANNEL_PARTICIPANTS}'::uuid`);

        // ArtifactOwner & ArtifactPermission both exclude delegated artifacts EXCEPT NotetakerSessions with VisibilityScope='Shared' (Defer),
        // project CanRead = 1/TRUE whenever any permission bit is granted, and clamp CanUpdate/CanDelete/CanShare to 0/FALSE on delegated Notetaker artifacts.
        const artOwnerSpec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'ArtifactOwner')!;
        const artOwnerSs = BuildExpectedCoreGrantSelectSql('sqlserver', '__mj', artOwnerSpec, null);
        expect(artOwnerSs).toContain(`((a.[DelegateEntityID] IS NULL OR a.[DelegateRecordID] IS NULL) OR (a.[DelegateEntityID] = CAST('${CORE_ENTITY_ID_NOTETAKER_SESSIONS}' AS UNIQUEIDENTIFIER) AND EXISTS (SELECT 1 FROM [__mj].[NotetakerSession] AS ns WHERE ns.[ID] = a.[DelegateRecordUUID] AND ns.[VisibilityScope] = N'Shared')))`);
        expect(artOwnerSs).toContain(`CAST(CASE WHEN a.[DelegateEntityID] IS NULL OR a.[DelegateRecordID] IS NULL THEN 1 ELSE 0 END AS BIT) AS [CanUpdate]`);
        const artPermSpec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'ArtifactPermission')!;
        const artPermPg = BuildExpectedCoreGrantSelectSql('postgresql', '__mj', artPermSpec, null);
        expect(artPermPg).toContain(`INNER JOIN "__mj"."Artifact" AS a ON a."ID" = ap."ArtifactID"`);
        expect(artPermPg).toContain(`a."DelegateEntityID" = '${CORE_ENTITY_ID_NOTETAKER_SESSIONS}'::uuid`);
        expect(artPermPg).toContain(`ns."VisibilityScope" = 'Shared'`);
        expect(artPermPg).toContain(`TRUE AS "CanRead"`);
        expect(artPermPg).toContain(`CASE WHEN a."DelegateEntityID" IS NOT NULL AND a."DelegateRecordID" IS NOT NULL THEN FALSE ELSE ap."CanEdit" END AS "CanUpdate"`);

        const rpSpec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'ResourcePermission')!;
        const rpPg = BuildExpectedCoreGrantSelectSql('postgresql', '__mj', rpSpec, null);
        expect(rpPg).toContain(`'${CORE_ENTITY_ID_CONVERSATIONS}'::uuid`);
        expect(rpPg).toContain(`'${CORE_ENTITY_ID_TRANSCRIPTS}'::uuid`);
        expect(rpPg).toContain(`'${CORE_ENTITY_ID_NOTETAKER_SESSIONS}'::uuid`);
        expect(rpPg).toContain(`"VisibilityScope" = 'Shared'`);
        expect(rpPg).toContain(`rt."EntityID" NOT IN ('${CORE_ENTITY_ID_TRANSCRIPTS.toLowerCase()}'::uuid, '${CORE_ENTITY_ID_NOTETAKER_SESSIONS.toLowerCase()}'::uuid)`);

        // Both NotetakerSessionParticipant & TranscriptParticipant share SourceEntityID, so FixedTargetEntityID MUST filter actual grants per target EntityID
        const nspSpec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'NotetakerSessionParticipant')!;
        const tpSpec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'TranscriptParticipant')!;
        expect(nspSpec.SourceEntityID).toBe(CORE_ENTITY_ID_NOTETAKER_SESSION_PARTICIPANTS);
        expect(tpSpec.SourceEntityID).toBe(CORE_ENTITY_ID_NOTETAKER_SESSION_PARTICIPANTS);

        const nspReconcile = BuildCoreGrantReconcileStatements('postgresql', '__mj', nspSpec, null);
        const tpReconcile = BuildCoreGrantReconcileStatements('postgresql', '__mj', tpSpec, null);
        expect(nspReconcile.DeleteOrphans.Sql).toContain('a."EntityID" = $1::uuid');
        expect(nspReconcile.DeleteOrphans.Parameters[0].Value).toBe(CORE_ENTITY_ID_NOTETAKER_SESSIONS);
        expect(tpReconcile.DeleteOrphans.Parameters[0].Value).toBe(CORE_ENTITY_ID_TRANSCRIPTS);

        // Artifact closure restricts edges strictly to DelegateEntityID = ARTIFACTS and non-null DelegateRecordUUID
        const artClosure = CORE_HIERARCHY_CLOSURE_SPECS.find((h) => h.EntityID === CORE_ENTITY_ID_ARTIFACTS)!;
        expect(artClosure).toBeDefined();
        const artClosureDriftSs = BuildCoreHierarchyDriftCheckQuery('sqlserver', '__mj', artClosure);
        expect(artClosureDriftSs.Sql).toContain(`c.[DelegateEntityID] = '${CORE_ENTITY_ID_ARTIFACTS}'`);
        expect(artClosureDriftSs.Sql).toContain(`c.[DelegateRecordUUID] IS NOT NULL`);
        expect(artClosureDriftSs.Sql).toContain(`t.[DelegateEntityID] = '${CORE_ENTITY_ID_ARTIFACTS}'`);

        const projectMetaCheck = CORE_ENTITY_ID_PROJECTS;
        expect(projectMetaCheck).toBeDefined();
    });

    it('emits single-scan FULL OUTER JOIN drift queries for Core grants and hierarchy closures on both dialects', () => {
        for (const platform of ['sqlserver', 'postgresql'] as const) {
            const apSpec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'ArtifactPermission')!;
            const grantDrift = BuildCoreGrantDriftCheckQuery(platform, '__mj', apSpec, null);
            expect(grantDrift.Sql).toContain('FULL OUTER JOIN actual AS a ON');
            // Must reference expected/actual only once in FROM/JOIN rather than 5 separate subqueries
            expect(grantDrift.Sql.match(/\bFROM expected\b/g)?.length ?? 0).toBe(1);
            expect(grantDrift.Sql).not.toContain('NOT EXISTS (SELECT 1 FROM actual');

            const artClosure = CORE_HIERARCHY_CLOSURE_SPECS.find((h) => h.EntityID === CORE_ENTITY_ID_ARTIFACTS)!;
            const closureDrift = BuildCoreHierarchyDriftCheckQuery(platform, '__mj', artClosure);
            expect(closureDrift.Sql).toContain('FULL OUTER JOIN actual AS a ON');
            // 1 reference inside the recursive CTE (AS w) + 1 outer scan (AS e), zero separate expected/violation CTE subqueries
            expect(closureDrift.Sql.match(/FROM closure_walk AS e\b/g)?.length ?? 0).toBe(1);
            expect(closureDrift.Sql).not.toContain('expected AS (');
            expect(closureDrift.Sql).not.toContain('NOT EXISTS (SELECT 1 FROM actual');
        }
    });

    it('supports InlineLiterals mode on grant and hierarchy drift queries with zero bound parameters', () => {
        for (const platform of ['sqlserver', 'postgresql'] as const) {
            const collPermSpec = CORE_GRANT_SOURCE_SPECS.find((s) => s.SourceId === 'CollectionPermission')!;
            const grantDrift = BuildCoreGrantDriftCheckQuery(platform, '__mj', collPermSpec, null, undefined, {
                InlineLiterals: true,
            });
            expect(grantDrift.Parameters).toEqual([]);
            expect(grantDrift.Sql).not.toMatch(/\$1\b|@p0\b/);
            expect(grantDrift.Sql).toContain('CollectionPermission');

            const empClosure = CORE_HIERARCHY_CLOSURE_SPECS.find((h) => h.EntityID === CORE_ENTITY_ID_EMPLOYEES)!;
            const hierDrift = BuildCoreHierarchyDriftCheckQuery(platform, '__mj', empClosure, {
                InlineLiterals: true,
            });
            expect(hierDrift.Parameters).toEqual([]);
            expect(hierDrift.Sql).not.toMatch(/\$1\b|@p0\b/);
            expect(hierDrift.Sql).toContain('Reporting');
        }
    });

    it('CheckGrants with PreferPrivilegedDriftHelper keeps using direct queries when login can read both grant and closure tables even if helper exists', async () => {
        for (const platform of ['postgresql', 'sqlserver'] as const) {
            const helperToken =
                platform === 'postgresql'
                    ? 'fn_mj_rls_check_record_access_drift'
                    : 'sp_mj_rls_check_record_access_drift';
            const { exec, calls } = makeMockExecutor(platform, (sql) => {
                if (sql.includes('HasHelper') && sql.includes('CanExecuteHelper')) {
                    return [{ HasHelper: true, CanExecuteHelper: true, CanReadGrants: true, CanReadClosures: true }];
                }
                if (sql.includes(helperToken)) {
                    throw new Error(`Must use direct check when login can read both grant and closure tables: ${sql}`);
                }
                if (sql.includes('EntityAccessPolicy')) {
                    return [];
                }
                if (sql.includes('Collection') && (sql.includes("'Owner'") || sql.includes("N'Owner'"))) {
                    return [
                        {
                            ExpectedCount: 3,
                            ActualCount: 0,
                            MissingCount: 0,
                            OrphanedCount: 0,
                            StaleCount: 3,
                            ExpectedChecksum: '50',
                            ActualChecksum: '40',
                        },
                    ];
                }
                return [
                    {
                        ExpectedCount: 2,
                        ActualCount: 2,
                        MissingCount: 0,
                        OrphanedCount: 0,
                        StaleCount: 0,
                        ExpectedChecksum: '10',
                        ActualChecksum: '10',
                        ViolationCount: 0,
                    },
                ];
            });

            const report = await RecordAccessEngine.Instance.CheckGrants(
                ADMIN_USER,
                { PreferPrivilegedDriftHelper: true },
                exec
            );
            expect(calls[0].sql).toContain('HasHelper');
            expect(calls.slice(1).some((c) => c.sql.includes(helperToken))).toBe(false);
            expect(calls.length).toBeGreaterThan(2); // preflight + direct live queries
            expect(report.ProbeStatus).toBe('checked');
            expect(report.Sources).toHaveLength(16); // 13 Core grant sources + 3 hierarchy closures
            expect(report.Healthy).toBe(false);
            expect(report.TotalStale).toBe(3);
            expect(report.Errors).toEqual([]);
        }
    });

    it('CheckGrants with PreferPrivilegedDriftHelper falls back to the count-only DB helper when login cannot read either grant or closure tables', async () => {
        const partialPrivilegeCases = [
            { CanReadGrants: false, CanReadClosures: false },
            { CanReadGrants: true, CanReadClosures: false },
            { CanReadGrants: false, CanReadClosures: true },
        ] as const;

        for (const platform of ['postgresql', 'sqlserver'] as const) {
            const helperToken =
                platform === 'postgresql'
                    ? 'fn_mj_rls_check_record_access_drift'
                    : 'sp_mj_rls_check_record_access_drift';
            for (const privs of partialPrivilegeCases) {
                const { exec, calls } = makeMockExecutor(platform, (sql) => {
                    if (sql.includes('HasHelper') && sql.includes('CanExecuteHelper')) {
                        return [{ HasHelper: true, CanExecuteHelper: true, ...privs }];
                    }
                    if (sql.includes(helperToken)) {
                        return [
                            {
                                SourceName: 'MJ: Access Control Rules -> RecordAccessGrant',
                                TargetEntityName: null,
                                ExpectedCount: 4,
                                ActualCount: 4,
                                MissingCount: 0,
                                OrphanedCount: 0,
                                StaleCount: 0,
                                ExpectedChecksum: '101',
                                ActualChecksum: '101',
                                ViolationCount: 0,
                            },
                            {
                                SourceName: 'Policy[MJ: User Connected Accounts -> MJ: User Connected Accounts:Owner]',
                                TargetEntityName: 'MJ: User Connected Accounts',
                                ExpectedCount: 2,
                                ActualCount: 1,
                                MissingCount: 1,
                                OrphanedCount: 0,
                                StaleCount: 0,
                                ExpectedChecksum: '202',
                                ActualChecksum: '201',
                                ViolationCount: 0,
                            },
                            {
                                SourceName: 'MJ: Employees (SupervisorID) -> RecordHierarchyClosure [Reporting]',
                                TargetEntityName: 'MJ: Employees',
                                ExpectedCount: 3,
                                ActualCount: 3,
                                MissingCount: 0,
                                OrphanedCount: 0,
                                StaleCount: 0,
                                ExpectedChecksum: '303',
                                ActualChecksum: '303',
                                ViolationCount: 0,
                            },
                        ];
                    }
                    throw new Error(`Unexpected direct table query when helper fallback should run: ${sql}`);
                });

                const report = await RecordAccessEngine.Instance.CheckGrants(
                    ADMIN_USER,
                    { PreferPrivilegedDriftHelper: true },
                    exec
                );
                expect(calls).toHaveLength(2); // 1 preflight check + 1 helper call
                expect(report.ProbeStatus).toBe('checked');
                expect(report.Sources).toHaveLength(3);
                expect(report.Healthy).toBe(false);
                expect(report.TotalMissing).toBe(1);
                expect(report.Errors).toEqual([]);
            }
        }
    });

    it('CheckGrants with PreferPrivilegedDriftHelper reports not_checked in 1 preflight query without spamming direct table queries when helper is absent and login cannot read RLS tables', async () => {
        for (const platform of ['postgresql', 'sqlserver'] as const) {
            const { exec, calls } = makeMockExecutor(platform, (sql) => {
                if (sql.includes('HasHelper') && sql.includes('CanReadGrants')) {
                    return [{ HasHelper: false, CanExecuteHelper: false, CanReadGrants: false, CanReadClosures: false }];
                }
                throw new Error(`Must not run direct queries when login lacks table privileges: ${sql}`);
            });

            const report = await RecordAccessEngine.Instance.CheckGrants(
                ADMIN_USER,
                { PreferPrivilegedDriftHelper: true },
                exec
            );
            expect(calls).toHaveLength(1); // Only the non-throwing preflight check
            expect(report.Healthy).toBe(false);
            expect(report.ProbeStatus).toBe('not_checked');
            expect(report.Sources).toEqual([]);
            expect(report.TotalMissing).toBe(0);
            expect(report.TotalOrphaned).toBe(0);
            expect(report.TotalStale).toBe(0);
            expect(report.Errors).toHaveLength(1);
            expect(report.Errors[0]).toContain('mj rls reconcile');
            expect(RecordAccessEngine.Instance.LastDriftReport).toEqual(report);
        }
    });

    it('CheckGrants with PreferPrivilegedDriftHelper reports not_checked without falling back to 31 direct queries when the helper call throws', async () => {
        const { exec, calls } = makeMockExecutor('postgresql', (sql) => {
            if (sql.includes('HasHelper') && sql.includes('CanExecuteHelper')) {
                return [{ HasHelper: true, CanExecuteHelper: true, CanReadGrants: false, CanReadClosures: false }];
            }
            if (sql.includes('fn_mj_rls_check_record_access_drift')) {
                throw new Error('permission denied for table UserConnectedAccount');
            }
            throw new Error(`Must not fall back to direct queries after helper failure: ${sql}`);
        });

        const report = await RecordAccessEngine.Instance.CheckGrants(
            ADMIN_USER,
            { PreferPrivilegedDriftHelper: true },
            exec
        );
        expect(calls).toHaveLength(2);
        expect(report.Healthy).toBe(false);
        expect(report.ProbeStatus).toBe('not_checked');
        expect(report.Sources).toEqual([]);
        expect(report.Errors).toHaveLength(1);
        expect(report.Errors[0]).toContain('fn_mj_rls_check_record_access_drift');
    });
});
