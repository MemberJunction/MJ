import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    BaseEntity,
    CompositeKey,
    EntityFieldInfo,
    EntityFieldTSType,
    EntityInfo,
    type EntityTransactionScope,
    type IMetadataProvider,
    type IRunViewProvider,
    Metadata,
    RunView,
    type RunViewParams,
    type RunViewResult,
    UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    ValidationResult,
} from '@memberjunction/core';
import {
    MANAGE_METADATA_OVERRIDES_AUTHORIZATION,
    MJMetadataOverrideEntity,
} from '@memberjunction/core-entities';
import { SENSITIVE_RLS_ENTITY_NAMES } from '@memberjunction/generic-database-provider';
import { UserCache } from '@memberjunction/sqlserver-dataprovider';
import {
    IsEntityDenylistedForMetadataOverrides,
    METADATA_OVERRIDE_DENYLISTED_ENTITIES,
    ValidateEntityForMetadataOverride,
    ValidateFieldForMetadataOverride,
} from '../custom/MetadataOverrideSecurityPolicy';
import { MJMetadataOverrideEntityServer } from '../custom/MJMetadataOverrideEntityServer.server';

const AGENT_ENTITY_ID = 'E0000000-0000-0000-0000-000000000001';
const ACTION_ENTITY_ID = 'E0000000-0000-0000-0000-000000000002';
const USERS_ENTITY_ID = 'E0000000-0000-0000-0000-000000000003';
const DISALLOWED_ENTITY_ID = 'E0000000-0000-0000-0000-000000000004';
const META_OVERRIDE_ENTITY_ID = 'E0000000-0000-0000-0000-000000000005';
const AGENT_REC_ID = '11111111-1111-1111-1111-111111111111';
const APP1_ID = 'A1111111-1111-1111-1111-111111111111';
const APP2_ID = 'A2222222-2222-2222-2222-222222222222';
const OVR_ROOT_ID = '00000000-0000-0000-0000-000000000101';
const OVR_MID_ID = '00000000-0000-0000-0000-000000000102';
const OVR_LEAF_ID = '00000000-0000-0000-0000-000000000103';
const ADMIN_ROLE_ID = 'R0000000-0000-0000-0000-000000000001';
const UI_ROLE_ID = 'R0000000-0000-0000-0000-000000000002';

function makeField(init: Partial<EntityFieldInfo> & { Name: string; Type?: string }): EntityFieldInfo {
    const f = new EntityFieldInfo({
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
    return f;
}

function makeEntityInfo(
    id: string,
    name: string,
    allowMetadataOverrides: boolean,
    fields: EntityFieldInfo[],
): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        BaseTable: name.replace(/[^A-Za-z0-9]/g, ''),
        BaseView: `vw${name.replace(/[^A-Za-z0-9]/g, '')}`,
        SchemaName: '__mj',
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        AllowMetadataOverrides: allowMetadataOverrides,
        Fields: fields,
    });
}

function buildMetadataEntities(): EntityInfo[] {
    const agentEntity = makeEntityInfo(AGENT_ENTITY_ID, 'MJ: AI Agents', true, [
        makeField({ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false }),
        makeField({ Name: 'InstantiationMode', Type: 'nvarchar', AllowsNull: false }),
        makeField({ Name: 'CompactionTriggerPercent', Type: 'int', AllowsNull: true }),
        makeField({ Name: 'CompactionTargetPercent', Type: 'int', AllowsNull: true }),
        makeField({ Name: 'DriverClass', Type: 'nvarchar', AllowsNull: true }),
        makeField({ Name: 'OwnerUserID', Type: 'uniqueidentifier', AllowsNull: true }),
        makeField({ Name: '__mj_CreatedAt', Type: 'datetimeoffset', AllowsNull: false, AllowUpdateAPI: false }),
        makeField({ Name: '__mj_CreatedByUserID', Type: 'uniqueidentifier', AllowsNull: true, AllowUpdateAPI: false }),
        makeField({ Name: 'VirtualLabel', Type: 'nvarchar', IsVirtual: true, AllowUpdateAPI: false }),
        makeField({ Name: 'ComputedScore', Type: 'int', IsComputed: true, AllowUpdateAPI: true }),
        makeField({ Name: 'ReadOnlyFlag', Type: 'bit', AllowUpdateAPI: false }),
    ]);
    const actionEntity = makeEntityInfo(ACTION_ENTITY_ID, 'MJ: Actions', true, [
        makeField({ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false }),
        makeField({ Name: 'Status', Type: 'nvarchar', AllowsNull: false }),
        makeField({ Name: 'Code', Type: 'nvarchar', AllowsNull: true }),
        makeField({ Name: 'DriverClass', Type: 'nvarchar', AllowsNull: true }),
        makeField({ Name: 'CodeLocked', Type: 'bit', AllowsNull: false }),
    ]);
    // Deliberately force AllowMetadataOverrides=true on MJ: Users to prove Layer 2 ALWAYS wins!
    const usersEntity = makeEntityInfo(USERS_ENTITY_ID, 'MJ: Users', true, [
        makeField({ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false }),
        makeField({ Name: 'Type', Type: 'nvarchar', AllowsNull: false }),
    ]);
    const disallowedEntity = makeEntityInfo(DISALLOWED_ENTITY_ID, 'Custom: Unreviewed Config', false, [
        makeField({ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false }),
        makeField({ Name: 'Value', Type: 'nvarchar', AllowsNull: true }),
    ]);
    const metaOverrideEntity = makeEntityInfo(META_OVERRIDE_ENTITY_ID, 'MJ: Metadata Overrides', false, [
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
    ]);
    return [agentEntity, actionEntity, usersEntity, disallowedEntity, metaOverrideEntity];
}

function makeUser(roleIds: string[], type: 'User' | 'Owner' = 'User'): UserInfo {
    return new UserInfo(undefined, {
        ID: 'U0000000-0000-0000-0000-000000000001',
        Name: 'Test Admin',
        Email: 'admin@example.com',
        Type: type,
        UserRoles: roleIds.map((RoleID) => ({ RoleID, UserID: 'U0000000-0000-0000-0000-000000000001', Role: RoleID })),
    });
}

interface FakeTargetState {
    Exists: boolean;
    Values: Record<string, unknown>;
    ValidateFn?: (values: Record<string, unknown>) => ValidationResult;
}

interface HarnessOptions {
    Caller?: UserInfo | null;
    StoredRows?: Array<Record<string, unknown>>;
    TargetState?: FakeTargetState;
    ChildEntities?: MJMetadataOverrideEntity[];
    SuperDeleteResult?: boolean;
    SuperSaveResult?: boolean;
}

function createHarness(opts: HarnessOptions = {}) {
    const entities = buildMetadataEntities();
    const metaOverrideEntityInfo = entities.find((e) => e.Name === 'MJ: Metadata Overrides')!;
    const authRoles = [
        new AuthorizationRoleInfo({ ID: 'AR-1', AuthorizationID: 'AUTH-1', RoleID: ADMIN_ROLE_ID, Type: 'Allow' }),
    ];

    const txEvents: string[] = [];
    const txScope: EntityTransactionScope = {
        IsNested: false,
        Commit: vi.fn(async () => { txEvents.push('commit'); }),
        Rollback: vi.fn(async () => { txEvents.push('rollback'); }),
    };

    const targetState: FakeTargetState = opts.TargetState ?? {
        Exists: true,
        Values: { ID: AGENT_REC_ID, InstantiationMode: 'Optional', CompactionTriggerPercent: 80, CompactionTargetPercent: 50 },
    };

    const runViewMock = vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
        if (params.ResultType === 'entity_object' && opts.ChildEntities) {
            return {
                Success: true,
                Results: opts.ChildEntities,
                RowCount: opts.ChildEntities.length,
                TotalRowCount: opts.ChildEntities.length,
                ExecutionTime: 1,
                ErrorMessage: '',
            } as RunViewResult;
        }
        const rows = opts.StoredRows ?? [];
        const idMatch = /^ID = '([^']+)'$/i.exec(params.ExtraFilter ?? '');
        const filtered = idMatch
            ? rows.filter((r) => String(r.ID).toLowerCase() === idMatch[1].toLowerCase())
            : rows;
        return {
            Success: true,
            Results: filtered,
            RowCount: filtered.length,
            TotalRowCount: filtered.length,
            ExecutionTime: 1,
            ErrorMessage: '',
        } as RunViewResult;
    });

    const provider = {
        Entities: entities,
        Authorizations: [] as AuthorizationInfo[],
        AuthorizationRoles: authRoles,
        SupportsEntityTransactions: true,
        BeginEntityTransaction: vi.fn(async () => {
            txEvents.push('begin');
            return txScope;
        }),
        RunView: runViewMock,
        GetEntityObject: vi.fn(async () => {
            const state = { ...targetState.Values };
            return {
                InnerLoad: vi.fn(async () => targetState.Exists),
                Set: vi.fn((fieldName: string, value: unknown) => {
                    state[fieldName] = value;
                }),
                Get: vi.fn((fieldName: string) => state[fieldName]),
                ValidateAsync: vi.fn(async () => {
                    if (targetState.ValidateFn) {
                        return targetState.ValidateFn(state);
                    }
                    const vr = new ValidationResult();
                    vr.Success = true;
                    return vr;
                }),
            };
        }),
        Save: vi.fn(async () => ({ Success: opts.SuperSaveResult ?? true })),
        Delete: vi.fn(async () => ({ Success: opts.SuperDeleteResult ?? true })),
    };
    const auth = new AuthorizationInfo(
        {
            ID: 'AUTH-1',
            Name: MANAGE_METADATA_OVERRIDES_AUTHORIZATION,
            IsActive: true,
            ParentID: null,
        },
        provider as Partial<IMetadataProvider> as IMetadataProvider,
    );
    provider.Authorizations.push(auth);

    const record = new MJMetadataOverrideEntityServer(metaOverrideEntityInfo);
    Object.defineProperty(record, 'ProviderToUse', { get: () => provider, configurable: true });
    Object.defineProperty(record, 'RunViewProviderToUse', { get: () => provider as Partial<IRunViewProvider> as IRunViewProvider, configurable: true });
    if (opts.Caller !== undefined) {
        record.ContextCurrentUser = opts.Caller ?? undefined;
    } else {
        record.ContextCurrentUser = makeUser([ADMIN_ROLE_ID]);
    }

    // Seed valid defaults on the row
    record.ID = OVR_LEAF_ID;
    record.EntityID = AGENT_ENTITY_ID;
    record.EntityName = 'MJ: AI Agents';
    record.RecordID = `ID|${AGENT_REC_ID}`;
    record.FieldName = 'InstantiationMode';
    record.OverrideValue = 'Required';
    record.StoredCoreValue = 'Optional';
    record.Status = 'Active';
    record.ParentID = null;
    record.ApplicationID = null;

    return { record, provider, txEvents, txScope, runViewMock };
}

describe('MetadataOverrideSecurityPolicy (Layers 1, 2, 3)', () => {
    it('includes every SENSITIVE_RLS_ENTITY_NAMES entity in METADATA_OVERRIDE_DENYLISTED_ENTITIES', () => {
        for (const name of SENSITIVE_RLS_ENTITY_NAMES) {
            expect(IsEntityDenylistedForMetadataOverrides(name), name).toBe(true);
            expect(METADATA_OVERRIDE_DENYLISTED_ENTITIES.has(name.trim().toLowerCase())).toBe(true);
        }
    });

    it('rejects hardcoded Layer 2 denylisted entities EVEN WHEN AllowMetadataOverrides = true is forced in SQL', () => {
        const usersForcedOn = makeEntityInfo(USERS_ENTITY_ID, 'MJ: Users', true, []);
        const agentPermsForcedOn = makeEntityInfo('E-AP', 'MJ: AI Agent Permissions', true, []);
        const entitiesForcedOn = makeEntityInfo('E-ENT', 'MJ: Entities', true, []);
        const selfForcedOn = makeEntityInfo(META_OVERRIDE_ENTITY_ID, 'MJ: Metadata Overrides', true, []);

        expect(ValidateEntityForMetadataOverride(usersForcedOn)).toMatch(/permanently excluded/i);
        expect(ValidateEntityForMetadataOverride(agentPermsForcedOn)).toMatch(/permanently excluded/i);
        expect(ValidateEntityForMetadataOverride(entitiesForcedOn)).toMatch(/permanently excluded/i);
        expect(ValidateEntityForMetadataOverride(selfForcedOn)).toMatch(/permanently excluded/i);
    });

    it('rejects non-allowlisted entities (Layer 1 fail-closed)', () => {
        const unreviewed = makeEntityInfo(DISALLOWED_ENTITY_ID, 'Custom: Unreviewed Config', false, []);
        expect(ValidateEntityForMetadataOverride(unreviewed)).toMatch(/does not allow Metadata Overrides/i);
        expect(ValidateEntityForMetadataOverride(null)).toMatch(/could not be resolved/i);
    });

    it('rejects Layer 3 excluded fields on allowlisted entities (Actions.Code, AIAgent.DriverClass, PKs, __mj_*, virtual, computed, read-only)', () => {
        const [agentEntity, actionEntity] = buildMetadataEntities();

        expect(ValidateFieldForMetadataOverride(actionEntity, 'Code').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(actionEntity, 'DriverClass').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(actionEntity, 'CodeLocked').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(actionEntity, 'Status').Error).toBeUndefined();

        expect(ValidateFieldForMetadataOverride(agentEntity, 'DriverClass').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'OwnerUserID').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'ID').Error).toMatch(/primary key/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, '__mj_CreatedAt').Error).toMatch(/System column/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, '__mj_CreatedByUserID').Error).toMatch(/System column/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'VirtualLabel').Error).toMatch(/Virtual field/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'ComputedScore').Error).toMatch(/Computed field/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'ReadOnlyFlag').Error).toMatch(/Read-only field/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'InstantiationMode').Error).toBeUndefined();
    });
});

describe('MJMetadataOverrideEntityServer', () => {
    let sysUserSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        sysUserSpy = vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(makeUser([ADMIN_ROLE_ID], 'Owner'));
    });

    afterEach(() => {
        sysUserSpy.mockRestore();
        vi.restoreAllMocks();
    });

    it('enforces Manage Metadata Overrides authorization across Validate, Save, ReplayOnly Save, and Delete', async () => {
        const uiUser = makeUser([UI_ROLE_ID], 'User');
        const { record } = createHarness({ Caller: uiUser });

        const v = record.Validate();
        expect(v.Success).toBe(false);
        expect(v.Errors.map((e) => e.Message).join(' ')).toMatch(/Manage Metadata Overrides/);

        expect(await record.Save({ ReplayOnly: true })).toBe(false);
        expect(record.LatestResult?.CompleteMessage).toMatch(/Manage Metadata Overrides/);

        expect(await record.Delete()).toBe(false);
        expect(record.LatestResult?.CompleteMessage).toMatch(/Manage Metadata Overrides/);
    });

    it('blocks ReplayOnly bypass attempts targeting denylisted entities or excluded fields even for authorized admins', async () => {
        const { record } = createHarness();
        record.EntityID = USERS_ENTITY_ID;
        record.EntityName = 'MJ: Users';
        record.FieldName = 'Type';
        record.OverrideValue = 'Owner';

        expect(await record.Save({ ReplayOnly: true })).toBe(false);
        expect(record.LatestResult?.CompleteMessage).toMatch(/permanently excluded/i);

        record.EntityID = ACTION_ENTITY_ID;
        record.EntityName = 'MJ: Actions';
        record.FieldName = 'Code';
        record.OverrideValue = 'return true;';

        expect(await record.Save({ ReplayOnly: true })).toBe(false);
        expect(record.LatestResult?.CompleteMessage).toMatch(/excluded/i);
    });

    it('rejects self-parenting, multi-hop ParentID cycles, mismatched targets, and app-inheriting-from-install inversions', async () => {
        // 1. Self-parent
        const selfH = createHarness();
        selfH.record.ParentID = OVR_LEAF_ID;
        const selfRes = await selfH.record.ValidateAsync();
        expect(selfRes.Success).toBe(false);
        expect(selfRes.Errors.map((e) => e.Message).join(' ')).toMatch(/cannot set itself/i);

        // 2. Multi-hop cycle (LEAF -> MID -> LEAF)
        const cycleH = createHarness({
            StoredRows: [
                {
                    ID: OVR_MID_ID,
                    ParentID: OVR_LEAF_ID,
                    ApplicationID: APP1_ID,
                    EntityID: AGENT_ENTITY_ID,
                    RecordID: `ID|${AGENT_REC_ID}`,
                    FieldName: 'InstantiationMode',
                    OverrideValue: 'Optional',
                    Status: 'Active',
                },
            ],
        });
        cycleH.record.ParentID = OVR_MID_ID;
        const cycleRes = await cycleH.record.ValidateAsync();
        expect(cycleRes.Success).toBe(false);
        expect(cycleRes.Errors.map((e) => e.Message).join(' ')).toMatch(/Cycle detected/i);

        // 3. Mismatched field on parent
        const mismatchH = createHarness({
            StoredRows: [
                {
                    ID: OVR_ROOT_ID,
                    ParentID: null,
                    ApplicationID: APP1_ID,
                    EntityID: AGENT_ENTITY_ID,
                    RecordID: `ID|${AGENT_REC_ID}`,
                    FieldName: 'CompactionTriggerPercent',
                    OverrideValue: '75',
                    Status: 'Active',
                },
            ],
        });
        mismatchH.record.ParentID = OVR_ROOT_ID;
        const mismatchRes = await mismatchH.record.ValidateAsync();
        expect(mismatchRes.Success).toBe(false);
        expect(mismatchRes.Errors.map((e) => e.Message).join(' ')).toMatch(/targets field 'CompactionTriggerPercent'/i);

        // 4. App override attempting to inherit from Install override (ApplicationID NULL)
        const invertH = createHarness({
            StoredRows: [
                {
                    ID: OVR_ROOT_ID,
                    ParentID: null,
                    ApplicationID: null, // install-level!
                    EntityID: AGENT_ENTITY_ID,
                    RecordID: `ID|${AGENT_REC_ID}`,
                    FieldName: 'InstantiationMode',
                    OverrideValue: 'Optional',
                    Status: 'Active',
                },
            ],
        });
        invertH.record.ApplicationID = APP2_ID;
        invertH.record.ParentID = OVR_ROOT_ID;
        const invertRes = await invertH.record.ValidateAsync();
        expect(invertRes.Success).toBe(false);
        expect(invertRes.Errors.map((e) => e.Message).join(' ')).toMatch(/cannot inherit from an install-level override/i);

        // 5. Valid chain: App1 (root) -> App2 (mid) -> Install (leaf)
        const validChainH = createHarness({
            StoredRows: [
                {
                    ID: OVR_ROOT_ID,
                    ParentID: null,
                    ApplicationID: APP1_ID,
                    EntityID: AGENT_ENTITY_ID,
                    RecordID: `ID|${AGENT_REC_ID}`,
                    FieldName: 'InstantiationMode',
                    OverrideValue: 'Optional',
                    Status: 'Active',
                },
                {
                    ID: OVR_MID_ID,
                    ParentID: OVR_ROOT_ID,
                    ApplicationID: APP2_ID,
                    EntityID: AGENT_ENTITY_ID,
                    RecordID: `ID|${AGENT_REC_ID}`,
                    FieldName: 'InstantiationMode',
                    OverrideValue: 'Required',
                    Status: 'Active',
                },
            ],
        });
        validChainH.record.ApplicationID = null;
        validChainH.record.ParentID = OVR_MID_ID;
        const validRes = await validChainH.record.ValidateAsync();
        expect(validRes.Success).toBe(true);
    });

    it('runs full cloned-target ValidateAsync() combining sibling overrides and rejects invalid cross-field combinations', async () => {
        const crossFieldValidate = (values: Record<string, unknown>): ValidationResult => {
            const vr = new ValidationResult();
            const trigger = Number(values.CompactionTriggerPercent ?? 80);
            const target = Number(values.CompactionTargetPercent ?? 50);
            if (target >= trigger) {
                vr.Success = false;
                vr.Errors.push(
                    new ValidationErrorInfo(
                        'CompactionTargetPercent',
                        'CompactionTargetPercent must be less than CompactionTriggerPercent.',
                        target,
                        ValidationErrorType.Failure,
                    ),
                );
            } else {
                vr.Success = true;
            }
            return vr;
        };

        // Existing sibling override lowered CompactionTriggerPercent to 60; candidate sets Target to 65 -> INVALID!
        const { record } = createHarness({
            StoredRows: [
                {
                    ID: OVR_ROOT_ID,
                    ParentID: null,
                    ApplicationID: null,
                    EntityID: AGENT_ENTITY_ID,
                    RecordID: `ID|${AGENT_REC_ID}`,
                    FieldName: 'CompactionTriggerPercent',
                    OverrideValue: '60',
                    Status: 'Active',
                },
            ],
            TargetState: {
                Exists: true,
                Values: { ID: AGENT_REC_ID, CompactionTriggerPercent: 80, CompactionTargetPercent: 50 },
                ValidateFn: crossFieldValidate,
            },
        });
        record.FieldName = 'CompactionTargetPercent';
        record.OverrideValue = '65';

        const failRes = await record.ValidateAsync();
        expect(failRes.Success).toBe(false);
        expect(failRes.Errors.map((e) => e.Message).join(' ')).toMatch(/CompactionTargetPercent must be less than CompactionTriggerPercent/);

        // Lowering candidate to 45 satisfies cross-field validation -> VALID!
        record.OverrideValue = '45';
        const okRes = await record.ValidateAsync();
        expect(okRes.Success).toBe(true);
    });

    it('allows orphaned entity-retired rows only in Orphaned/Disabled status and rejects activating them', async () => {
        const { record } = createHarness();
        record.EntityID = null;
        record.Status = 'Orphaned';
        expect((await record.ValidateAsync()).Success).toBe(true);

        record.Status = 'Disabled';
        expect((await record.ValidateAsync()).Success).toBe(true);

        record.Status = 'Active';
        const bad = await record.ValidateAsync();
        expect(bad.Success).toBe(false);
        expect(bad.Errors.map((e) => e.Message).join(' ')).toMatch(/Only Orphaned or Disabled overrides may have a NULL EntityID/);
    });

    it('atomically re-parents direct children to deleted.ParentID on Delete() and rolls back on failure', async () => {
        const entities = buildMetadataEntities();
        const metaInfo = entities.find((e) => e.Name === 'MJ: Metadata Overrides')!;

        const child = new MJMetadataOverrideEntity(metaInfo);
        child.ID = OVR_LEAF_ID;
        child.ParentID = OVR_MID_ID;
        const childSaveSpy = vi.spyOn(child, 'Save').mockResolvedValue(true);

        const { record, txEvents } = createHarness({ ChildEntities: [child] });
        // Simulate loaded row with stored ParentID = OVR_ROOT_ID, then mutate in-memory ParentID
        // before Delete() to verify re-parenting uses the stored OldValue (OVR_ROOT_ID), not unsaved edits!
        await record.LoadFromData(
            {
                ID: OVR_MID_ID,
                ParentID: OVR_ROOT_ID,
                ApplicationID: APP2_ID,
                EntityID: AGENT_ENTITY_ID,
                EntityName: 'MJ: AI Agents',
                RecordID: `ID|${AGENT_REC_ID}`,
                FieldName: 'InstantiationMode',
                OverrideValue: 'Required',
                Status: 'Active',
            },
            true,
        );
        record.ParentID = null; // unsaved in-memory mutation MUST NOT override stored ParentID on delete!
        const superDeleteSpy = vi.spyOn(MJMetadataOverrideEntity.prototype, 'Delete').mockResolvedValue(true);

        const deleted = await record.Delete();
        expect(deleted).toBe(true);
        expect(child.ParentID).toBe(OVR_ROOT_ID);
        expect(childSaveSpy).toHaveBeenCalledTimes(1);
        expect(superDeleteSpy).toHaveBeenCalledTimes(1);
        expect(txEvents).toEqual(['begin', 'commit']);

        // Rollback when child re-parenting Save returns false
        const failingChild = new MJMetadataOverrideEntity(metaInfo);
        failingChild.ID = OVR_LEAF_ID;
        failingChild.ParentID = OVR_MID_ID;
        vi.spyOn(failingChild, 'Save').mockResolvedValue(false);

        const failH = createHarness({ ChildEntities: [failingChild] });
        await failH.record.LoadFromData(
            {
                ID: OVR_MID_ID,
                ParentID: OVR_ROOT_ID,
                ApplicationID: APP2_ID,
                EntityID: AGENT_ENTITY_ID,
                EntityName: 'MJ: AI Agents',
                RecordID: `ID|${AGENT_REC_ID}`,
                FieldName: 'InstantiationMode',
                OverrideValue: 'Required',
                Status: 'Active',
            },
            true,
        );

        const failDeleted = await failH.record.Delete();
        expect(failDeleted).toBe(false);
        expect(failH.txEvents).toEqual(['begin', 'rollback']);
        expect(failH.record.LatestResult?.CompleteMessage).toMatch(/Failed to re-parent child/);
    });
});
