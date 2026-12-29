import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    BaseEntity,
    BasePostMigrationTask,
    CollectPostMigrationTaskRegistrations,
    DatabaseProviderBase,
    EntityFieldInfo,
    EntityInfo,
    type EntityTransactionScope,
    type IMetadataProvider,
    RunPostMigrationTasks,
    type RunViewParams,
    type RunViewResult,
    ServerOperationScopeManager,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import {
    MANAGE_METADATA_OVERRIDES_AUTHORIZATION,
    MJMetadataOverrideEntity,
} from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import { IsMetadataPushInProgress } from '../custom/seededMetadataPush';
import {
    IsMetadataOverrideApplyInProgress,
    METADATA_OVERRIDE_APPLY_OPERATION_KEY,
    RunAsMetadataOverrideApply,
} from '../custom/MetadataOverrideApplyScope';
import {
    CompareCompetingOverrideLeaves,
    EvaluateMetadataOverrideState,
    type MetadataOverrideNode,
} from '../custom/MetadataOverrideStateEvaluator';
import {
    WithMetadataOverrideApplyLock,
    type PgPoolLike,
    type PinnedPgClient,
    type SqlServerPoolLike,
} from '../custom/MetadataOverrideAdvisoryLock';
import {
    METADATA_OVERRIDE_ALERT_NOTIFICATION_TYPE,
    MetadataOverrideApplierService,
    type MetadataOverrideAlertPayload,
} from '../custom/MetadataOverrideApplierService';
import { MetadataOverridePostMigrationTask } from '../custom/MetadataOverridePostMigrationTask';

const AGENT_ENTITY_ID = 'E0000000-0000-0000-0000-000000000001';
const USERS_ENTITY_ID = 'E0000000-0000-0000-0000-000000000003';
const META_OVR_ENTITY_ID = 'E0000000-0000-0000-0000-000000000005';
const REC_A_ID = '11111111-1111-1111-1111-111111111111';
const REC_B_ID = '22222222-2222-2222-2222-222222222222';
const APP1_ID = 'A1111111-1111-1111-1111-111111111111';
const APP2_ID = 'A2222222-2222-2222-2222-222222222222';
const OVR_1 = '00000000-0000-0000-0000-000000000101';
const OVR_2 = '00000000-0000-0000-0000-000000000102';
const OVR_3 = '00000000-0000-0000-0000-000000000103';
const ADMIN_ROLE_ID = 'R0000000-0000-0000-0000-000000000001';
const ADMIN_USER_ID = 'U0000000-0000-0000-0000-000000000001';
const OWNER_USER_ID = 'U0000000-0000-0000-0000-000000000002';

function makeField(init: Partial<EntityFieldInfo> & { Name: string; Type?: string }): EntityFieldInfo {
    return new EntityFieldInfo({
        ID: `F-${init.Name}`,
        Name: init.Name,
        Type: init.Type ?? 'nvarchar',
        AllowsNull: init.AllowsNull ?? true,
        IsPrimaryKey: init.IsPrimaryKey ?? false,
        IsSoftPrimaryKey: init.IsSoftPrimaryKey ?? false,
        IsVirtual: init.IsVirtual ?? false,
        AutoIncrement: init.AutoIncrement ?? false,
        IsComputed: init.IsComputed ?? false,
        AllowUpdateAPI: init.AllowUpdateAPI ?? true,
        JSONType: init.JSONType ?? null,
    });
}

function makeAgentEntityInfo(allowOverrides = true): EntityInfo {
    return new EntityInfo({
        ID: AGENT_ENTITY_ID,
        Name: 'MJ: AI Agents',
        BaseTable: 'AIAgent',
        BaseView: 'vwAIAgents',
        SchemaName: '__mj',
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        AllowMetadataOverrides: allowOverrides,
        Fields: [
            makeField({ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false }),
            makeField({ Name: 'InstantiationMode', Type: 'nvarchar', AllowsNull: false }),
            makeField({ Name: 'CompactionTriggerPercent', Type: 'int', AllowsNull: true }),
            makeField({ Name: 'DriverClass', Type: 'nvarchar', AllowsNull: true }),
        ],
    });
}

function makeOverrideEntityInfo(): EntityInfo {
    return new EntityInfo({
        ID: META_OVR_ENTITY_ID,
        Name: 'MJ: Metadata Overrides',
        BaseTable: 'MetadataOverride',
        BaseView: 'vwMetadataOverrides',
        SchemaName: '__mj',
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        AllowMetadataOverrides: false,
        Fields: [
            makeField({ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false }),
            makeField({ Name: 'ParentID', Type: 'uniqueidentifier', AllowsNull: true }),
            makeField({ Name: 'ApplicationID', Type: 'uniqueidentifier', AllowsNull: true }),
            makeField({ Name: 'EntityID', Type: 'uniqueidentifier', AllowsNull: true }),
            makeField({ Name: 'EntityName', Type: 'nvarchar', AllowsNull: false }),
            makeField({ Name: 'RecordID', Type: 'nvarchar', AllowsNull: false }),
            makeField({ Name: 'FieldName', Type: 'nvarchar', AllowsNull: false }),
            makeField({ Name: 'OverrideValue', Type: 'nvarchar', AllowsNull: true }),
            makeField({ Name: 'StoredCoreValue', Type: 'nvarchar', AllowsNull: true }),
            makeField({ Name: 'Status', Type: 'nvarchar', AllowsNull: false }),
            makeField({ Name: 'ValidationErrorMessage', Type: 'nvarchar', AllowsNull: true }),
            makeField({ Name: 'Reason', Type: 'nvarchar', AllowsNull: true }),
            makeField({ Name: 'LastAppliedAt', Type: 'datetimeoffset', AllowsNull: true }),
            makeField({ Name: 'LastCoreChangeDetectedAt', Type: 'datetimeoffset', AllowsNull: true }),
            makeField({ Name: 'LastCoreChangeNotifiedAt', Type: 'datetimeoffset', AllowsNull: true }),
            makeField({ Name: '__mj_CreatedAt', Type: 'datetimeoffset', AllowsNull: false }),
            makeField({ Name: '__mj_UpdatedAt', Type: 'datetimeoffset', AllowsNull: false }),
        ],
    });
}

function makeNode(overrides: Partial<MetadataOverrideNode> & { ID: string }): MetadataOverrideNode {
    return {
        ParentID: null,
        ApplicationID: null,
        EntityID: AGENT_ENTITY_ID,
        EntityName: 'MJ: AI Agents',
        RecordID: `ID|${REC_A_ID}`,
        FieldName: 'InstantiationMode',
        OverrideValue: 'Required',
        StoredCoreValue: 'Optional',
        Status: 'Active',
        ValidationErrorMessage: null,
        Reason: null,
        UpdatedAt: '2026-12-07T10:00:00.000Z',
        CreatedAt: '2026-12-07T09:00:00.000Z',
        ...overrides,
    };
}

describe('MetadataOverrideApplyScope (D55 compliance)', () => {
    it('opens MetadataOverride.Apply without ever opening the metadata-push scope', async () => {
        expect(IsMetadataOverrideApplyInProgress()).toBe(false);
        expect(IsMetadataPushInProgress()).toBe(false);

        const inside = await RunAsMetadataOverrideApply(async () => {
            await Promise.resolve();
            return {
                applyInProgress: IsMetadataOverrideApplyInProgress(),
                pushInProgress: IsMetadataPushInProgress(),
                maskedByClient: ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() =>
                    IsMetadataOverrideApplyInProgress(),
                ),
            };
        });

        expect(METADATA_OVERRIDE_APPLY_OPERATION_KEY).toBe('MetadataOverride.Apply');
        expect(inside.applyInProgress).toBe(true);
        expect(inside.pushInProgress).toBe(false);
        expect(inside.maskedByClient).toBe(false);
        expect(IsMetadataOverrideApplyInProgress()).toBe(false);
    });
});

describe('EvaluateMetadataOverrideState (Canonical DAG & Conflict Engine)', () => {
    const agentEntity = makeAgentEntityInfo(true);
    const modeField = agentEntity.Fields.find((f) => f.Name === 'InstantiationMode')!;

    it('handles Core -> App1 -> Install linear chain: initial apply, stacked new child, parent upgrade cascade, CoreChanged, and restart idempotency', () => {
        const app1 = makeNode({ ID: OVR_1, ParentID: null, ApplicationID: APP1_ID, StoredCoreValue: 'None', OverrideValue: 'Optional' });
        const install = makeNode({ ID: OVR_2, ParentID: OVR_1, ApplicationID: null, StoredCoreValue: 'Optional', OverrideValue: 'Required' });

        // 1. Fresh apply when DB holds Core ('None') -> applies Install leaf ('Required'), no CoreChanged
        const p1 = EvaluateMetadataOverrideState({
            TargetEntityInfo: agentEntity,
            TargetFieldInfo: modeField,
            TargetRecordExists: true,
            CurrentDbValue: 'None',
            FieldOverrides: [app1, install],
            FieldName: 'InstantiationMode',
        });
        expect(p1.Verdict).toBe('apply-override');
        expect(p1.WinningOverrideID).toBe(OVR_2);
        expect(p1.TargetSerializedValueToApply).toBe('Required');
        expect(p1.ShouldWriteTarget).toBe(true);
        expect(p1.RowUpdates.some((u) => u.NextStatus === 'CoreChanged')).toBe(false);

        // 2. Stacked new child when DB holds previously-applied App1 value ('Optional') -> applies Install without false CoreChanged!
        const p2 = EvaluateMetadataOverrideState({
            TargetEntityInfo: agentEntity,
            TargetFieldInfo: modeField,
            TargetRecordExists: true,
            CurrentDbValue: 'Optional',
            FieldOverrides: [app1, install],
            FieldName: 'InstantiationMode',
        });
        expect(p2.Verdict).toBe('apply-override');
        expect(p2.RowUpdates.some((u) => u.NextStatus === 'CoreChanged')).toBe(false);

        // 3. Steady state after apply (DB holds 'Required') -> no-op
        const p3 = EvaluateMetadataOverrideState({
            TargetEntityInfo: agentEntity,
            TargetFieldInfo: modeField,
            TargetRecordExists: true,
            CurrentDbValue: 'Required',
            FieldOverrides: [app1, install],
            FieldName: 'InstantiationMode',
        });
        expect(p3.Verdict).toBe('no-op');
        expect(p3.ShouldWriteTarget).toBe(false);
        expect(p3.RowUpdates).toHaveLength(0);

        // 4. App1 upgraded in-place to 'App1New' while DB holds 'Required' -> cascades CoreChanged to Install with new StoredCoreValue
        const app1Upgraded = makeNode({ ...app1, OverrideValue: 'App1New' });
        const p4 = EvaluateMetadataOverrideState({
            TargetEntityInfo: agentEntity,
            TargetFieldInfo: modeField,
            TargetRecordExists: true,
            CurrentDbValue: 'Required',
            FieldOverrides: [app1Upgraded, install],
            FieldName: 'InstantiationMode',
        });
        expect(p4.Verdict).toBe('core-changed');
        expect(p4.ShouldWriteTarget).toBe(false);
        const installUpd = p4.RowUpdates.find((u) => u.OverrideID === OVR_2);
        expect(installUpd?.NextStatus).toBe('CoreChanged');
        expect(installUpd?.NextStoredCoreValue).toBe('App1New');
        expect(installUpd?.NeedsAlert).toBe(true);

        // 5. Core upgraded DB to 'CoreNew' -> marks root App1 CoreChanged, captures 'CoreNew', re-applies Install 'Required'
        const p5 = EvaluateMetadataOverrideState({
            TargetEntityInfo: agentEntity,
            TargetFieldInfo: modeField,
            TargetRecordExists: true,
            CurrentDbValue: 'CoreNew',
            FieldOverrides: [app1, install],
            FieldName: 'InstantiationMode',
        });
        expect(p5.Verdict).toBe('core-changed');
        expect(p5.ShouldWriteTarget).toBe(true);
        expect(p5.TargetSerializedValueToApply).toBe('Required');
        const rootUpd = p5.RowUpdates.find((u) => u.OverrideID === OVR_1);
        expect(rootUpd?.NextStatus).toBe('CoreChanged');
        expect(rootUpd?.NextStoredCoreValue).toBe('CoreNew');

        // 6. Restart after CoreChanged was persisted and DB holds 'Required' -> MUST preserve CoreChanged (never auto-clear!)
        const app1CoreChanged = makeNode({ ...app1, StoredCoreValue: 'CoreNew', Status: 'CoreChanged' });
        const p6 = EvaluateMetadataOverrideState({
            TargetEntityInfo: agentEntity,
            TargetFieldInfo: modeField,
            TargetRecordExists: true,
            CurrentDbValue: 'Required',
            FieldOverrides: [app1CoreChanged, install],
            FieldName: 'InstantiationMode',
        });
        expect(p6.Verdict).toBe('no-op');
        expect(p6.RowUpdates).toHaveLength(0);
    });

    it('detects unchained sibling conflicts with deterministic winner (__mj_UpdatedAt DESC, __mj_CreatedAt DESC, ID DESC) and persists Conflict across restarts', () => {
        const siblingA = makeNode({
            ID: OVR_1,
            ParentID: null,
            ApplicationID: APP1_ID,
            OverrideValue: 'Optional',
            StoredCoreValue: 'None',
            UpdatedAt: '2026-12-07T10:00:00.000Z',
            CreatedAt: '2026-12-07T09:00:00.000Z',
        });
        const siblingB = makeNode({
            ID: OVR_2,
            ParentID: null,
            ApplicationID: APP2_ID,
            OverrideValue: 'Required',
            StoredCoreValue: 'None',
            UpdatedAt: '2026-12-07T10:00:00.000Z',
            CreatedAt: '2026-12-07T09:00:00.000Z',
        });

        // Tie on UpdatedAt & CreatedAt -> higher UUID (OVR_2 > OVR_1) wins deterministically
        expect(CompareCompetingOverrideLeaves(siblingB, siblingA)).toBeLessThan(0);

        const p1 = EvaluateMetadataOverrideState({
            TargetEntityInfo: agentEntity,
            TargetFieldInfo: modeField,
            TargetRecordExists: true,
            CurrentDbValue: 'None',
            FieldOverrides: [siblingA, siblingB],
            FieldName: 'InstantiationMode',
        });
        expect(p1.HasConflict).toBe(true);
        expect(p1.WinningOverrideID).toBe(OVR_2);
        expect(p1.TargetSerializedValueToApply).toBe('Required');
        expect(p1.ShouldWriteTarget).toBe(true);
        expect(p1.RowUpdates).toHaveLength(2);
        for (const u of p1.RowUpdates) {
            expect(u.NextStatus).toBe('Conflict');
            expect(u.NextValidationErrorMessage).toContain(OVR_2);
            expect(u.NextValidationErrorMessage).toContain(OVR_1);
            expect(u.NeedsAlert).toBe(true);
        }

        // Restart with both already marked Conflict and DB holding winner's 'Required' -> preserves Conflict, 0 updates!
        const diag = p1.RowUpdates[0].NextValidationErrorMessage!;
        const p2 = EvaluateMetadataOverrideState({
            TargetEntityInfo: agentEntity,
            TargetFieldInfo: modeField,
            TargetRecordExists: true,
            CurrentDbValue: 'Required',
            FieldOverrides: [
                { ...siblingA, Status: 'Conflict', ValidationErrorMessage: diag },
                { ...siblingB, Status: 'Conflict', ValidationErrorMessage: diag },
            ],
            FieldName: 'InstantiationMode',
        });
        expect(p2.Verdict).toBe('no-op');
        expect(p2.HasConflict).toBe(true);
        expect(p2.RowUpdates).toHaveLength(0);

        // Once competitor A is Disabled, B resolves cleanly back to Active!
        const p3 = EvaluateMetadataOverrideState({
            TargetEntityInfo: agentEntity,
            TargetFieldInfo: modeField,
            TargetRecordExists: true,
            CurrentDbValue: 'Required',
            FieldOverrides: [
                { ...siblingA, Status: 'Disabled' },
                { ...siblingB, Status: 'Conflict', ValidationErrorMessage: diag },
            ],
            FieldName: 'InstantiationMode',
        });
        expect(p3.HasConflict).toBe(false);
        expect(p3.RowUpdates).toHaveLength(1);
        expect(p3.RowUpdates[0].NextStatus).toBe('Active');
        expect(p3.RowUpdates[0].NextValidationErrorMessage).toBeNull();
    });

    it('marks overrides Orphaned when entity, security policy, field, or record fails', () => {
        const row = makeNode({ ID: OVR_1 });
        const usersEntity = new EntityInfo({
            ID: USERS_ENTITY_ID,
            Name: 'MJ: Users',
            AllowMetadataOverrides: true, // forced true -> Layer 2 denylist still wins!
            Fields: [makeField({ Name: 'Type' })],
        });

        const denied = EvaluateMetadataOverrideState({
            TargetEntityInfo: usersEntity,
            TargetFieldInfo: usersEntity.Fields[0],
            TargetRecordExists: true,
            CurrentDbValue: 'User',
            FieldOverrides: [row],
            FieldName: 'Type',
        });
        expect(denied.Verdict).toBe('mark-orphaned');
        expect(denied.RowUpdates[0].NextStatus).toBe('Orphaned');

        const missingRec = EvaluateMetadataOverrideState({
            TargetEntityInfo: agentEntity,
            TargetFieldInfo: modeField,
            TargetRecordExists: false,
            CurrentDbValue: undefined,
            FieldOverrides: [row],
            FieldName: 'InstantiationMode',
        });
        expect(missingRec.Verdict).toBe('mark-orphaned');
        expect(missingRec.RowUpdates[0].NextValidationErrorMessage).toMatch(/no longer exists/i);
    });
});

describe('WithMetadataOverrideApplyLock (SQL Server + PostgreSQL + Concurrency)', () => {
    it('acquires and unlocks PostgreSQL session advisory lock on a pinned PoolClient even when work throws', async () => {
        const queries: string[] = [];
        const releaseSpy = vi.fn();
        const fakeClient: PinnedPgClient = {
            query: vi.fn(async (sqlText: string) => {
                queries.push(sqlText);
                return { rows: [{ locked: true }] };
            }),
            release: releaseSpy,
        };
        const fakePool: PgPoolLike = { connect: vi.fn(async () => fakeClient) };
        const fakeProvider = {
            PlatformKey: 'postgresql',
            DatabaseConnection: fakePool,
        } as unknown as DatabaseProviderBase;

        await expect(
            WithMetadataOverrideApplyLock(fakeProvider, async () => {
                throw new Error('simulated failure');
            }),
        ).rejects.toThrow('simulated failure');

        expect(queries.some((q) => q.includes('pg_try_advisory_lock'))).toBe(true);
        expect(queries.some((q) => q.includes('pg_advisory_unlock'))).toBe(true);
        expect(releaseSpy).toHaveBeenCalledWith(false);
    });

    it('destroys the PostgreSQL PoolClient (release(true)) when pg_advisory_unlock throws so a locked session is never returned to the pool', async () => {
        const releaseSpy = vi.fn();
        const fakeClient: PinnedPgClient = {
            query: vi.fn(async (sqlText: string) => {
                if (sqlText.includes('pg_advisory_unlock')) {
                    throw new Error('connection reset during unlock');
                }
                return { rows: [{ locked: true }] };
            }),
            release: releaseSpy,
        };
        const fakePool: PgPoolLike = { connect: vi.fn(async () => fakeClient) };
        const fakeProvider = {
            PlatformKey: 'postgresql',
            DatabaseConnection: fakePool,
        } as unknown as DatabaseProviderBase;

        await WithMetadataOverrideApplyLock(fakeProvider, async () => 'ok');
        expect(releaseSpy).toHaveBeenCalledWith(true);
    });

    it('acquires and releases SQL Server sp_getapplock on a dedicated 1-connection pool and fails closed on negative code', async () => {
        const executedSql: string[] = [];
        let lockReturnCode = 0;

        class FakeSqlPool implements SqlServerPoolLike {
            public readonly config: Record<string, unknown> & { server?: string; pool?: Record<string, unknown> };
            constructor(cfg: Record<string, unknown>) {
                this.config = cfg as Record<string, unknown> & { server?: string; pool?: Record<string, unknown> };
            }
            public async connect(): Promise<SqlServerPoolLike> {
                return this;
            }
            public request() {
                return {
                    input: function () {
                        return this;
                    },
                    query: async <TRow = Record<string, unknown>>(sqlText: string) => {
                        executedSql.push(sqlText);
                        return { recordset: [{ LockResult: lockReturnCode } as unknown as TRow] };
                    },
                };
            }
            public async close(): Promise<void> {
                executedSql.push('CLOSE');
            }
        }

        const sourcePool = new FakeSqlPool({ server: 'localhost', pool: { max: 20 } });
        const fakeProvider = {
            PlatformKey: 'sqlserver',
            DatabaseConnection: sourcePool,
        } as unknown as DatabaseProviderBase;

        const val = await WithMetadataOverrideApplyLock(fakeProvider, async () => 42);
        expect(val).toBe(42);
        expect(executedSql.some((s) => s.includes("sp_getapplock") && s.includes("@LockOwner = 'Session'"))).toBe(true);
        expect(executedSql.some((s) => s.includes("sp_releaseapplock") && s.includes("@LockOwner = 'Session'"))).toBe(true);
        expect(executedSql[executedSql.length - 1]).toBe('CLOSE');

        lockReturnCode = -1;
        await expect(WithMetadataOverrideApplyLock(fakeProvider, async () => 99)).rejects.toThrow(/sp_getapplock returned -1/);
    });

    it('serializes concurrent callers so overlapping runs never interleave', async () => {
        const fakeProvider = { PlatformKey: 'sqlserver' } as unknown as DatabaseProviderBase;
        const timeline: string[] = [];

        const runOne = WithMetadataOverrideApplyLock(
            fakeProvider,
            async () => {
                timeline.push('start-1');
                await new Promise((r) => setTimeout(r, 30));
                timeline.push('end-1');
            },
            { Resource: 'MJ_TestSerialLock' },
        );
        const runTwo = WithMetadataOverrideApplyLock(
            fakeProvider,
            async () => {
                timeline.push('start-2');
                timeline.push('end-2');
            },
            { Resource: 'MJ_TestSerialLock' },
        );

        await Promise.all([runOne, runTwo]);
        expect(timeline).toEqual(['start-1', 'end-1', 'start-2', 'end-2']);
    });
});

describe('MetadataOverrideApplierService & MetadataOverridePostMigrationTask', () => {
    beforeEach(() => {
        MetadataOverrideApplierService.DefaultNotificationSender = undefined;
    });

    afterEach(() => {
        vi.restoreAllMocks();
        MetadataOverrideApplierService.DefaultNotificationSender = undefined;
    });

    it('isolates per-record validation rollbacks (Record A -> Invalid while Record B commits) and sends deduplicated alerts', async () => {
        const agentEntity = makeAgentEntityInfo(true);
        const metaOvrEntity = makeOverrideEntityInfo();
        const sysUser = new UserInfo(undefined, { ID: OWNER_USER_ID, Name: 'Owner', Email: 'owner@mj.local', Type: 'Owner' });

        // Override A targets REC_A with a value whose target ValidateAsync() will reject; Core ALSO shifted!
        const ovrA = new MJMetadataOverrideEntity(metaOvrEntity);
        await ovrA.LoadFromData(
            {
                ID: OVR_1,
                ParentID: null,
                ApplicationID: null,
                EntityID: AGENT_ENTITY_ID,
                EntityName: 'MJ: AI Agents',
                RecordID: `ID|${REC_A_ID}`,
                FieldName: 'InstantiationMode',
                OverrideValue: 'InvalidCombo',
                StoredCoreValue: 'None',
                Status: 'Active',
                __mj_CreatedAt: new Date('2026-12-07T09:00:00Z'),
                __mj_UpdatedAt: new Date('2026-12-07T10:00:00Z'),
            },
            true,
        );
        vi.spyOn(ovrA, 'Save').mockResolvedValue(true);

        // Override B targets REC_B with a valid override
        const ovrB = new MJMetadataOverrideEntity(metaOvrEntity);
        await ovrB.LoadFromData(
            {
                ID: OVR_2,
                ParentID: null,
                ApplicationID: null,
                EntityID: AGENT_ENTITY_ID,
                EntityName: 'MJ: AI Agents',
                RecordID: `ID|${REC_B_ID}`,
                FieldName: 'InstantiationMode',
                OverrideValue: 'Required',
                StoredCoreValue: 'Optional',
                Status: 'Active',
                __mj_CreatedAt: new Date('2026-12-07T09:00:00Z'),
                __mj_UpdatedAt: new Date('2026-12-07T10:00:00Z'),
            },
            true,
        );
        vi.spyOn(ovrB, 'Save').mockResolvedValue(true);

        const recordDb: Record<string, { InstantiationMode: string }> = {
            [REC_A_ID]: { InstantiationMode: 'CoreUpdatedValue' },
            [REC_B_ID]: { InstantiationMode: 'Optional' },
        };
        const txLog: string[] = [];

        const providerObj = {
            PlatformKey: 'sqlserver',
            Entities: [agentEntity, metaOvrEntity],
            Authorizations: [] as AuthorizationInfo[],
            AuthorizationRoles: [new AuthorizationRoleInfo({ ID: 'AR1', AuthorizationID: 'AUTH-1', RoleID: ADMIN_ROLE_ID, Type: 'Allow' })],
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async (): Promise<EntityTransactionScope> => {
                txLog.push('begin');
                return {
                    IsNested: false,
                    Commit: vi.fn(async () => { txLog.push('commit'); }),
                    Rollback: vi.fn(async () => { txLog.push('rollback'); }),
                };
            }),
            RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
                if (params.EntityName === 'MJ: Metadata Overrides') {
                    return { Success: true, Results: [ovrA, ovrB], RowCount: 2, TotalRowCount: 2, ExecutionTime: 1, ErrorMessage: '' } as RunViewResult;
                }
                if (params.EntityName === 'MJ: User Roles') {
                    return { Success: true, Results: [{ UserID: ADMIN_USER_ID }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' } as RunViewResult;
                }
                if (params.EntityName === 'MJ: Users') {
                    return { Success: true, Results: [{ ID: ADMIN_USER_ID }], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' } as RunViewResult;
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 1, ErrorMessage: '' } as RunViewResult;
            }),
            GetEntityObject: vi.fn(async () => {
                let loadedId = '';
                const state: Record<string, unknown> = {};
                return {
                    InnerLoad: vi.fn(async (key: { KeyValuePairs: Array<{ Value: unknown }> }) => {
                        loadedId = String(key.KeyValuePairs[0].Value);
                        const rec = recordDb[loadedId];
                        if (!rec) return false;
                        state.InstantiationMode = rec.InstantiationMode;
                        return true;
                    }),
                    Get: vi.fn((f: string) => state[f]),
                    Set: vi.fn((f: string, v: unknown) => { state[f] = v; }),
                    Validate: vi.fn(() => {
                        const vr = new ValidationResult();
                        vr.Success = true;
                        return vr;
                    }),
                    ValidateAsync: vi.fn(async () => {
                        const vr = new ValidationResult();
                        if (state.InstantiationMode === 'InvalidCombo') {
                            vr.Success = false;
                            vr.Errors.push(new ValidationErrorInfo('InstantiationMode', 'Cross-field constraint failed', state.InstantiationMode, ValidationErrorType.Failure));
                        } else {
                            vr.Success = true;
                        }
                        return vr;
                    }),
                    Save: vi.fn(async () => {
                        recordDb[loadedId].InstantiationMode = String(state.InstantiationMode);
                        return true;
                    }),
                } as unknown as BaseEntity;
            }),
        };
        const auth = new AuthorizationInfo(
            { ID: 'AUTH-1', Name: MANAGE_METADATA_OVERRIDES_AUTHORIZATION, IsActive: true, ParentID: null },
            providerObj as unknown as IMetadataProvider,
        );
        providerObj.Authorizations.push(auth);

        const sentAlerts: MetadataOverrideAlertPayload[] = [];
        const summary1 = await MetadataOverrideApplierService.Instance.ApplyPendingOverrides(
            providerObj as unknown as DatabaseProviderBase,
            sysUser,
            {
                Trigger: 'server-startup',
                NotificationSender: async (payload) => {
                    sentAlerts.push(payload);
                    return true;
                },
            },
        );

        expect(summary1.Success).toBe(true);
        expect(summary1.AppliedCount).toBe(1);
        expect(summary1.ActiveCount).toBe(1);
        expect(summary1.InvalidCount).toBe(1);
        expect(summary1.MutatedEntityNames).toEqual(['MJ: AI Agents']);
        // Record A rolled back and transitioned to Invalid while preserving newly-detected StoredCoreValue!
        expect(recordDb[REC_A_ID].InstantiationMode).toBe('CoreUpdatedValue');
        expect(ovrA.Status).toBe('Invalid');
        expect(ovrA.StoredCoreValue).toBe('CoreUpdatedValue');
        expect(ovrA.ValidationErrorMessage).toContain('Cross-field constraint failed');
        // Record B committed cleanly!
        expect(recordDb[REC_B_ID].InstantiationMode).toBe('Required');
        expect(ovrB.Status).toBe('Active');
        expect(txLog).toEqual(['begin', 'rollback', 'begin', 'commit']);
        // Alert sent once to active Manage Metadata Overrides holder
        expect(sentAlerts).toHaveLength(1);
        expect(UUIDsEqual(sentAlerts[0].UserID, ADMIN_USER_ID)).toBe(true);
        expect(sentAlerts[0].TypeName).toBe(METADATA_OVERRIDE_ALERT_NOTIFICATION_TYPE);
        expect(ovrA.LastCoreChangeNotifiedAt).not.toBeNull();

        // Second run: deduplicated — NO duplicate alert sent!
        const summary2 = await MetadataOverrideApplierService.Instance.ApplyPendingOverrides(
            providerObj as unknown as DatabaseProviderBase,
            sysUser,
            {
                Trigger: 'server-startup',
                NotificationSender: async (payload) => {
                    sentAlerts.push(payload);
                    return true;
                },
            },
        );
        expect(summary2.NotifiedCount).toBe(0);
        expect(sentAlerts).toHaveLength(1);
    });

    it('registers MetadataOverridePostMigrationTask at order 100 and executes via RunPostMigrationTasks', async () => {
        void MetadataOverridePostMigrationTask;
        const regs = CollectPostMigrationTaskRegistrations();
        const coreTask = regs.find((r) => r.Key === 'MetadataOverrideApplier');
        expect(coreTask).toBeDefined();
        expect(coreTask?.Order).toBe(100);

        const applySpy = vi.spyOn(MetadataOverrideApplierService.Instance, 'ApplyPendingOverrides').mockResolvedValue({
            Success: true,
            AppliedCount: 2,
            ActiveCount: 2,
            CoreChangedCount: 0,
            ConflictCount: 0,
            InvalidCount: 0,
            OrphanedCount: 0,
            DisabledCount: 0,
            NotifiedCount: 0,
            MutatedEntityNames: ['MJ: AI Agents'],
            LogSummary: '[MetadataOverrides] Applied 2 active; 0 CoreChanged, 0 Conflict, 0 Invalid, 0 Orphaned require admin review',
            Errors: [],
        });

        const result = await RunPostMigrationTasks({
            Provider: {} as DatabaseProviderBase,
            ContextUser: new UserInfo(undefined, { ID: OWNER_USER_ID, Name: 'Owner', Email: 'owner@mj.local' }),
            Trigger: 'mj-migrate',
        });

        expect(result.Success).toBe(true);
        expect(applySpy).toHaveBeenCalledTimes(1);
        expect(result.MutatedEntityNames).toContain('MJ: AI Agents');
        expect(BasePostMigrationTask).toBeDefined();
    });

    it('isolates per-field validation failures on the same record so valid sibling fields commit while only the invalid field becomes Invalid', async () => {
        const localModeField = makeField({ ID: 'F-MODE', Name: 'InstantiationMode', Type: 'nvarchar' });
        const descField = makeField({ ID: 'F-DESC', Name: 'Description', Type: 'nvarchar' });
        const multiFieldAgentEntity = new EntityInfo({
            ID: AGENT_ENTITY_ID,
            Name: 'MJ: AI Agents',
            AllowMetadataOverrides: true,
            Fields: [
                makeField({ ID: 'F-ID', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowUpdateAPI: false, AllowsNull: false }),
                localModeField,
                descField,
            ],
        });
        const metaOvrEntity = makeOverrideEntityInfo();

        const makeOvr = async (data: Record<string, unknown>) => {
            const e = new MJMetadataOverrideEntity(metaOvrEntity);
            await e.LoadFromData(data, true);
            vi.spyOn(e, 'Save').mockResolvedValue(true);
            return e;
        };

        // Intentionally use different UUID casing on RecordID to also verify Nit 1 canonical grouping.
        const validDescOvr = await makeOvr({
            ID: OVR_1,
            ParentID: null,
            ApplicationID: null,
            EntityID: AGENT_ENTITY_ID,
            EntityName: 'MJ: AI Agents',
            RecordID: `ID|${REC_A_ID.toLowerCase()}`,
            FieldName: 'Description',
            OverrideValue: 'Customized Description',
            StoredCoreValue: 'Core Description',
            Status: 'Active',
        });
        const invalidModeOvr = await makeOvr({
            ID: OVR_2,
            ParentID: null,
            ApplicationID: null,
            EntityID: AGENT_ENTITY_ID,
            EntityName: 'MJ: AI Agents',
            RecordID: `ID|${REC_A_ID.toUpperCase()}`,
            FieldName: 'InstantiationMode',
            OverrideValue: 'InvalidModeChoice',
            StoredCoreValue: 'None',
            Status: 'Active',
        });

        const liveRecord: Record<string, unknown> = {
            ID: REC_A_ID,
            Description: 'Core Description',
            InstantiationMode: 'None',
        };

        const providerObj = {
            Entities: [multiFieldAgentEntity, metaOvrEntity],
            Authorizations: [],
            AuthorizationRoles: [],
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => ({
                IsNested: false,
                Commit: vi.fn(async () => {}),
                Rollback: vi.fn(async () => {}),
            })),
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [validDescOvr, invalidModeOvr],
                RowCount: 2,
                TotalRowCount: 2,
                ExecutionTime: 1,
                ErrorMessage: '',
            })),
            GetEntityObject: vi.fn(async () => {
                const draft: Record<string, unknown> = { ...liveRecord };
                return {
                    InnerLoad: vi.fn(async () => {
                        Object.assign(draft, liveRecord);
                        return true;
                    }),
                    Get: vi.fn((f: string) => draft[f]),
                    Set: vi.fn((f: string, v: unknown) => { draft[f] = v; }),
                    Validate: vi.fn(() => {
                        const vr = new ValidationResult();
                        vr.Success = true;
                        return vr;
                    }),
                    ValidateAsync: vi.fn(async () => {
                        const vr = new ValidationResult();
                        if (draft.InstantiationMode === 'InvalidModeChoice') {
                            vr.Success = false;
                            vr.Errors.push(new ValidationErrorInfo('InstantiationMode', 'Invalid instantiation mode', draft.InstantiationMode));
                        } else {
                            vr.Success = true;
                        }
                        return vr;
                    }),
                    Save: vi.fn(async () => {
                        Object.assign(liveRecord, draft);
                        return true;
                    }),
                } as unknown as BaseEntity;
            }),
        };

        const sysUser = new UserInfo(undefined, { ID: OWNER_USER_ID, Name: 'System', Email: 'sys@mj.local', Type: 'Owner' });
        const summary = await MetadataOverrideApplierService.Instance.ApplyPendingOverrides(
            providerObj as unknown as DatabaseProviderBase,
            sysUser,
            { Trigger: 'manual' },
        );

        expect(summary.Success).toBe(true);
        // Valid sibling field ('Description') committed cleanly!
        expect(liveRecord.Description).toBe('Customized Description');
        expect(validDescOvr.Status).toBe('Active');
        // Invalid field ('InstantiationMode') stayed untouched on target and transitioned to Invalid!
        expect(liveRecord.InstantiationMode).toBe('None');
        expect(invalidModeOvr.Status).toBe('Invalid');
        expect(invalidModeOvr.ValidationErrorMessage).toContain('Invalid instantiation mode');
    });

    it('emits zero no-op RowUpdates when a row is already Orphaned with the exact same reason (Nit 2)', () => {
        const localAgentEntity = makeAgentEntityInfo(true);
        const localModeField = localAgentEntity.Fields.find((f) => f.Name === 'InstantiationMode')!;
        const initialPlan = EvaluateMetadataOverrideState({
            TargetEntityInfo: localAgentEntity,
            TargetFieldInfo: localModeField,
            TargetRecordExists: false,
            CurrentDbValue: undefined,
            FieldOverrides: [makeNode({ ID: OVR_1, Status: 'Active' })],
            FieldName: 'InstantiationMode',
        });
        expect(initialPlan.Verdict).toBe('mark-orphaned');
        expect(initialPlan.RowUpdates).toHaveLength(1);

        const alreadyOrphaned = makeNode({
            ID: OVR_1,
            Status: 'Orphaned',
            ValidationErrorMessage: initialPlan.RowUpdates[0].NextValidationErrorMessage,
        });
        const repeatPlan = EvaluateMetadataOverrideState({
            TargetEntityInfo: localAgentEntity,
            TargetFieldInfo: localModeField,
            TargetRecordExists: false,
            CurrentDbValue: undefined,
            FieldOverrides: [alreadyOrphaned],
            FieldName: 'InstantiationMode',
        });
        expect(repeatPlan.Verdict).toBe('mark-orphaned');
        expect(repeatPlan.RowUpdates).toHaveLength(0);
    });
});
