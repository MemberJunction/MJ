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
    TransactionGroupBase,
    TransactionItem,
    TransactionResult,
    TransactionVariable,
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
        makeField({ Name: 'BaseAgentID', Type: 'uniqueidentifier', AllowsNull: true }),
        makeField({ Name: 'Configuration', Type: 'nvarchar', AllowsNull: true }),
        makeField({ Name: 'IsRestricted', Type: 'bit', AllowsNull: false }),
        makeField({ Name: 'PayloadDownstreamPaths', Type: 'nvarchar', AllowsNull: true }),
        makeField({ Name: 'ScopeConfig', Type: 'nvarchar', AllowsNull: true }),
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
        makeField({ Name: 'Type', Type: 'nvarchar', AllowsNull: false }),
        makeField({ Name: 'UserPrompt', Type: 'nvarchar', AllowsNull: true }),
        makeField({ Name: 'RuntimeActionConfiguration', Type: 'nvarchar', AllowsNull: true }),
        makeField({ Name: 'CodeApprovalComments', Type: 'nvarchar', AllowsNull: true }),
        makeField({ Name: 'CodeLocked', Type: 'bit', AllowsNull: false }),
    ]);
    const dashboardEntity = makeEntityInfo('E0000000-0000-0000-0000-000000000006', 'MJ: Dashboards', true, [
        makeField({ Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false }),
        makeField({ Name: 'Name', Type: 'nvarchar', AllowsNull: false }),
        makeField({ Name: 'Code', Type: 'nvarchar', AllowsNull: true }),
        makeField({ Name: 'DriverClass', Type: 'nvarchar', AllowsNull: true }),
        makeField({ Name: 'ApprovalStatus', Type: 'nvarchar', AllowsNull: false }),
        makeField({ Name: 'UserID', Type: 'uniqueidentifier', AllowsNull: true }),
        makeField({ Name: 'Scope', Type: 'nvarchar', AllowsNull: true }),
    ]);
    const compositeEntity = makeEntityInfo('E0000000-0000-0000-0000-000000000007', 'Custom: Composite Config', true, [
        makeField({ Name: 'TenantID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false }),
        makeField({ Name: 'KeyName', Type: 'nvarchar', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false }),
        makeField({ Name: 'SettingValue', Type: 'nvarchar', AllowsNull: true }),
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
    return [agentEntity, actionEntity, usersEntity, disallowedEntity, metaOverrideEntity, dashboardEntity, compositeEntity];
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
    SyncValidateFn?: (values: Record<string, unknown>) => ValidationResult;
    ValidateFn?: (values: Record<string, unknown>) => ValidationResult;
}

interface HarnessOptions {
    Caller?: UserInfo | null;
    StoredRows?: Array<Record<string, unknown>>;
    TargetState?: FakeTargetState;
    ChildEntities?: MJMetadataOverrideEntity[];
    SuperDeleteResult?: boolean;
    SuperSaveResult?: boolean;
    AllowDeletePermission?: boolean;
    SkipSeedDefaults?: boolean;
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
        const filter = params.ExtraFilter ?? '';
        const idMatch = /^ID = '([^']+)'$/i.exec(filter);
        const parentMatch = /^ParentID = '([^']+)'$/i.exec(filter);
        let filtered = rows;
        if (idMatch) {
            filtered = rows.filter((r) => String(r.ID).toLowerCase() === idMatch[1].toLowerCase());
        } else if (parentMatch) {
            filtered = rows.filter((r) => String(r.ParentID ?? '').toLowerCase() === parentMatch[1].toLowerCase());
        } else if (/Status NOT IN/i.test(filter)) {
            const excludedStatuses = new Set<string>();
            const inMatch = /Status NOT IN \(([^)]+)\)/i.exec(filter);
            if (inMatch) {
                for (const token of inMatch[1].split(',')) {
                    excludedStatuses.add(token.trim().replace(/^'|'$/g, '').toLowerCase());
                }
            }
            filtered = rows.filter((r) => !excludedStatuses.has(String(r.Status ?? '').toLowerCase()));
        }
        return {
            Success: true,
            Results: filtered,
            RowCount: filtered.length,
            TotalRowCount: filtered.length,
            ExecutionTime: 1,
            ErrorMessage: '',
        } as RunViewResult;
    });

    const getEntityObjectUsers: Array<UserInfo | undefined> = [];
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
        GetEntityObject: vi.fn(async (_entityName: string, user?: UserInfo) => {
            getEntityObjectUsers.push(user);
            const state = { ...targetState.Values };
            return {
                InnerLoad: vi.fn(async () => targetState.Exists),
                Set: vi.fn((fieldName: string, value: unknown) => {
                    state[fieldName] = value;
                }),
                Get: vi.fn((fieldName: string) => state[fieldName]),
                Validate: vi.fn(() => {
                    if (targetState.SyncValidateFn) {
                        return targetState.SyncValidateFn(state);
                    }
                    const vr = new ValidationResult();
                    vr.Success = true;
                    return vr;
                }),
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
    vi.spyOn(record, 'CheckPermissions').mockReturnValue(opts.AllowDeletePermission ?? true);
    if (opts.Caller !== undefined) {
        record.ContextCurrentUser = opts.Caller ?? undefined;
    } else {
        record.ContextCurrentUser = makeUser([ADMIN_ROLE_ID]);
    }

    if (!opts.SkipSeedDefaults) {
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
    }

    return { record, provider, txEvents, txScope, runViewMock, getEntityObjectUsers };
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
        const fieldsForcedOn = makeEntityInfo('E-EF', 'MJ: Entity Fields', true, []);
        const selfForcedOn = makeEntityInfo(META_OVERRIDE_ENTITY_ID, 'MJ: Metadata Overrides', true, []);

        expect(ValidateEntityForMetadataOverride(usersForcedOn)).toMatch(/permanently excluded/i);
        expect(ValidateEntityForMetadataOverride(agentPermsForcedOn)).toMatch(/permanently excluded/i);
        expect(ValidateEntityForMetadataOverride(entitiesForcedOn)).toMatch(/permanently excluded/i);
        expect(ValidateEntityForMetadataOverride(fieldsForcedOn)).toMatch(/permanently excluded/i);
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
        expect(ValidateFieldForMetadataOverride(actionEntity, 'Type').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(actionEntity, 'UserPrompt').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(actionEntity, 'RuntimeActionConfiguration').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(actionEntity, 'CodeApprovalComments').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(actionEntity, 'CodeLocked').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(actionEntity, 'Status').Error).toBeUndefined();

        expect(ValidateFieldForMetadataOverride(agentEntity, 'DriverClass').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'OwnerUserID').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'BaseAgentID').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'Configuration').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'IsRestricted').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'PayloadDownstreamPaths').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'ScopeConfig').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'ID').Error).toMatch(/primary key/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, '__mj_CreatedAt').Error).toMatch(/System column/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, '__mj_CreatedByUserID').Error).toMatch(/System column/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'VirtualLabel').Error).toMatch(/Virtual field/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'ComputedScore').Error).toMatch(/Computed field/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'ReadOnlyFlag').Error).toMatch(/Read-only field/i);
        expect(ValidateFieldForMetadataOverride(agentEntity, 'InstantiationMode').Error).toBeUndefined();

        const dashboardEntity = buildMetadataEntities().find((e) => e.Name === 'MJ: Dashboards')!;
        expect(ValidateFieldForMetadataOverride(dashboardEntity, 'Code').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(dashboardEntity, 'DriverClass').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(dashboardEntity, 'ApprovalStatus').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(dashboardEntity, 'UserID').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(dashboardEntity, 'Scope').Error).toMatch(/excluded/i);
        expect(ValidateFieldForMetadataOverride(dashboardEntity, 'Name').Error).toBeUndefined();

        // Additional defense-in-depth denylisted auth/OAuth/MCP/magic-link entities
        for (const sensitiveName of [
            'MJ: O Auth Tokens',
            'MJ: Magic Link Invites',
            'MJ: MCP Servers',
            'MJ: Authentication Providers',
            'MJ: Communication Sender Permissions',
        ]) {
            expect(IsEntityDenylistedForMetadataOverrides(sensitiveName), sensitiveName).toBe(true);
        }
    });
});

describe('MJMetadataOverrideEntityServer', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('fails closed when ActiveUser is missing across Validate, ValidateAsync, Save, and Delete (B1)', async () => {
        const { record, getEntityObjectUsers } = createHarness({ Caller: null });

        expect(record.Validate().Success).toBe(false);
        expect(record.Validate().Errors.map((e) => e.Message).join(' ')).toMatch(/authenticated user context is required/i);

        const asyncRes = await record.ValidateAsync();
        expect(asyncRes.Success).toBe(false);
        expect(asyncRes.Errors.map((e) => e.Message).join(' ')).toMatch(/authenticated user context is required/i);
        expect(getEntityObjectUsers).toHaveLength(0);

        expect(await record.Save()).toBe(false);
        expect(record.LatestResult?.CompleteMessage).toMatch(/authenticated user context is required/i);

        expect(await record.Delete()).toBe(false);
        expect(record.LatestResult?.CompleteMessage).toMatch(/authenticated user context is required/i);
    });

    it('refuses ReplayOnly deletes and enforces Delete entity permission BEFORE re-parenting children (B1)', async () => {
        const entities = buildMetadataEntities();
        const metaInfo = entities.find((e) => e.Name === 'MJ: Metadata Overrides')!;
        const child = new MJMetadataOverrideEntity(metaInfo);
        child.ID = OVR_LEAF_ID;
        child.ParentID = OVR_MID_ID;
        const childSaveSpy = vi.spyOn(child, 'Save').mockResolvedValue(true);

        const replayH = createHarness({ ChildEntities: [child] });
        expect(await replayH.record.Delete({ ReplayOnly: true })).toBe(false);
        expect(replayH.record.LatestResult?.CompleteMessage).toMatch(/ReplayOnly delete is not supported/i);
        expect(childSaveSpy).not.toHaveBeenCalled();

        const noPermH = createHarness({ ChildEntities: [child], AllowDeletePermission: false });
        expect(await noPermH.record.Delete()).toBe(false);
        expect(noPermH.record.LatestResult?.CompleteMessage).toMatch(/Delete permission/i);
        expect(childSaveSpy).not.toHaveBeenCalled();
        expect(noPermH.txEvents).toEqual([]);
    });

    it('runs synchronous targetEntity.Validate() before ValidateAsync() and rejects sync failures (B2)', async () => {
        const { record, getEntityObjectUsers } = createHarness({
            TargetState: {
                Exists: true,
                Values: { ID: AGENT_REC_ID, InstantiationMode: 'Optional' },
                SyncValidateFn: (vals) => {
                    const vr = new ValidationResult();
                    if (vals.InstantiationMode === 'BogusMode') {
                        vr.Success = false;
                        vr.Errors.push(new ValidationErrorInfo('InstantiationMode', 'Invalid value list entry BogusMode', vals.InstantiationMode, ValidationErrorType.Failure));
                    } else {
                        vr.Success = true;
                    }
                    return vr;
                },
            },
        });
        record.OverrideValue = 'BogusMode';

        const res = await record.ValidateAsync();
        expect(res.Success).toBe(false);
        expect(res.Errors.map((e) => e.Message).join(' ')).toMatch(/Invalid value list entry BogusMode/);
        // Also confirms target was loaded with the acting caller, never escalated to SystemUser (B5)
        expect(getEntityObjectUsers).toHaveLength(1);
        expect(getEntityObjectUsers[0]?.Email).toBe('admin@example.com');
    });

    it('forbids parent retargeting or App->Install layer inversion while direct children exist (B4)', async () => {
        const { record } = createHarness({
            SkipSeedDefaults: true,
            StoredRows: [
                {
                    ID: OVR_LEAF_ID,
                    ParentID: OVR_MID_ID,
                    ApplicationID: APP2_ID,
                    EntityID: AGENT_ENTITY_ID,
                    RecordID: `ID|${AGENT_REC_ID}`,
                    FieldName: 'InstantiationMode',
                    OverrideValue: 'Required',
                    Status: 'Active',
                },
            ],
        });
        await record.LoadFromData(
            {
                ID: OVR_MID_ID,
                ParentID: null,
                ApplicationID: APP1_ID,
                EntityID: AGENT_ENTITY_ID,
                EntityName: 'MJ: AI Agents',
                RecordID: `ID|${AGENT_REC_ID}`,
                FieldName: 'InstantiationMode',
                OverrideValue: 'Optional',
                Status: 'Active',
            },
            true,
        );

        // Attempt 1: clear ApplicationID to Install layer while App2 child inherits from it
        record.ApplicationID = null;
        const invertRes = await record.ValidateAsync();
        expect(invertRes.Success).toBe(false);
        expect(invertRes.Errors.map((e) => e.Message).join(' ')).toMatch(/Cannot clear ApplicationID/i);

        // Attempt 2: retarget FieldName while child inherits from it
        record.ApplicationID = APP1_ID;
        record.FieldName = 'CompactionTriggerPercent';
        record.OverrideValue = '70';
        const retargetRes = await record.ValidateAsync();
        expect(retargetRes.Success).toBe(false);
        expect(retargetRes.Errors.map((e) => e.Message).join(' ')).toMatch(/Cannot change EntityID, RecordID, or FieldName/i);

        // Attempt 3: clear EntityID while child inherits from it
        record.FieldName = 'InstantiationMode';
        record.OverrideValue = 'Optional';
        record.EntityID = null;
        record.Status = 'Orphaned';
        const clearEntityRes = await record.ValidateAsync();
        expect(clearEntityRes.Success).toBe(false);
        expect(clearEntityRes.Errors.map((e) => e.Message).join(' ')).toMatch(/Cannot clear EntityID/i);
    });

    it('excludes Invalid siblings during target validation and canonicalizes UUID/composite RecordIDs (B5)', async () => {
        const { record } = createHarness({
            StoredRows: [
                {
                    ID: OVR_ROOT_ID,
                    ParentID: null,
                    ApplicationID: null,
                    EntityID: AGENT_ENTITY_ID,
                    RecordID: `ID|${AGENT_REC_ID}`,
                    FieldName: 'CompactionTriggerPercent',
                    OverrideValue: '10', // would fail Target(50) >= Trigger(10) if included!
                    Status: 'Invalid',
                },
            ],
            TargetState: {
                Exists: true,
                Values: { ID: AGENT_REC_ID, CompactionTriggerPercent: 80, CompactionTargetPercent: 50 },
                ValidateFn: (vals) => {
                    const vr = new ValidationResult();
                    vr.Success = Number(vals.CompactionTargetPercent) < Number(vals.CompactionTriggerPercent);
                    if (!vr.Success) {
                        vr.Errors.push(new ValidationErrorInfo('CompactionTargetPercent', 'target >= trigger', vals.CompactionTargetPercent, ValidationErrorType.Failure));
                    }
                    return vr;
                },
            },
        });
        record.FieldName = 'CompactionTargetPercent';
        record.OverrideValue = '45';
        // Should succeed because the broken 'Invalid' sibling is excluded from target validation
        expect((await record.ValidateAsync()).Success).toBe(true);

        // Canonicalization of composite key order + UUID casing on Save
        const compH = createHarness({
            TargetState: { Exists: true, Values: { TenantID: AGENT_REC_ID, KeyName: 'theme', SettingValue: 'dark' } },
        });
        const compEntity = buildMetadataEntities().find((e) => e.Name === 'Custom: Composite Config')!;
        compH.record.EntityID = compEntity.ID;
        compH.record.EntityName = compEntity.Name;
        // Reversed PK order + uppercase UUID
        compH.record.RecordID = `KeyName|theme||TenantID|${AGENT_REC_ID.toUpperCase()}`;
        compH.record.FieldName = 'SettingValue';
        compH.record.OverrideValue = 'light';
        vi.spyOn(MJMetadataOverrideEntity.prototype, 'Save').mockResolvedValue(true);
        expect(await compH.record.Save()).toBe(true);
        expect(compH.record.RecordID).toBe(`TenantID|${AGENT_REC_ID.toLowerCase()}||KeyName|theme`);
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
        expect(child.ContextCurrentUser?.Email).toBe('admin@example.com');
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

    describe('TransactionGroup Use-variable rejection', () => {
        class TestTransactionGroup extends TransactionGroupBase {
            public ShouldFailNextHandleSubmit = false;
            public LastVariableError: Error | null = null;

            protected override async HandleSubmit(): Promise<TransactionResult[]> {
                if (this.ShouldFailNextHandleSubmit) {
                    this.ShouldFailNextHandleSubmit = false;
                    return this.PendingTransactions.map(
                        (item) => new TransactionResult(item, new Error('Simulated transient submit failure'), false),
                    );
                }
                const results: TransactionResult[] = [];
                for (const item of this.PendingTransactions) {
                    try {
                        this.SetEntityValuesFromVariables(item.BaseEntity);
                    } catch (err) {
                        this.LastVariableError = err instanceof Error ? err : new Error(String(err));
                        throw err;
                    }
                    results.push(new TransactionResult(item, {}, true));
                }
                return results;
            }

            public ApplyVariables(entity: BaseEntity): number {
                return this.SetEntityValuesFromVariables(entity);
            }
        }

        it('opts into EnforceSyncValidateOnTransactionVariable', () => {
            const { record } = createHarness();
            expect(record.EnforceSyncValidateOnTransactionVariable).toBe(true);
        });

        it.each([
            'ParentID',
            'EntityID',
            'RecordID',
            'FieldName',
            'OverrideValue',
            'ApplicationID',
            'Status',
        ] as const)(
            "rejects a 'Use' TransactionVariable targeting %s during Validate() and Save()",
            async (fieldName) => {
                const { record, provider } = createHarness();
                const tg = new TestTransactionGroup();
                const sourceEntity = createHarness().record;

                const defineVar = new TransactionVariable('SourceVal', sourceEntity, 'ID', 'Define');
                const useVar = new TransactionVariable('SourceVal', record, fieldName, 'Use');
                tg.AddVariable(defineVar);
                tg.AddVariable(useVar);
                record.TransactionGroup = tg;

                const valResult = record.Validate();
                expect(valResult.Success).toBe(false);
                expect(valResult.Errors.some((e) => e.Source === fieldName)).toBe(true);
                expect(valResult.Errors.map((e) => e.Message).join(' ')).toMatch(/TransactionVariable \('Use'\) substitution/i);

                const saved = await record.Save();
                expect(saved).toBe(false);
                expect(record.LatestResult?.CompleteMessage).toMatch(/TransactionVariable \('Use'\) substitution/i);
                expect(provider.Save).not.toHaveBeenCalled();

                const replaySaved = await record.Save({ ReplayOnly: true });
                expect(replaySaved).toBe(false);
                expect(record.LatestResult?.CompleteMessage).toMatch(/TransactionVariable \('Use'\) substitution/i);
            },
        );

        it("rejects a 'Use' TransactionVariable even on safe deactivation or orphaned entityless rows", async () => {
            const { record } = createHarness({ SkipSeedDefaults: true });
            await record.LoadFromData(
                {
                    ID: OVR_LEAF_ID,
                    ParentID: null,
                    ApplicationID: null,
                    EntityID: AGENT_ENTITY_ID,
                    EntityName: 'MJ: AI Agents',
                    RecordID: `ID|${AGENT_REC_ID}`,
                    FieldName: 'InstantiationMode',
                    OverrideValue: 'Required',
                    Status: 'Active',
                },
                true,
            );
            record.Status = 'Disabled';

            const tg = new TestTransactionGroup();
            const sourceEntity = createHarness().record;
            tg.AddVariable(new TransactionVariable('LateField', sourceEntity, 'ID', 'Define'));
            tg.AddVariable(new TransactionVariable('LateField', record, 'ParentID', 'Use'));
            record.TransactionGroup = tg;

            const deactivateVal = record.Validate();
            expect(deactivateVal.Success).toBe(false);
            expect(deactivateVal.Errors.map((e) => e.Message).join(' ')).toMatch(/TransactionVariable \('Use'\) substitution/i);

            // Also verify NULL EntityID orphaned row cannot bypass the Use-variable check
            record.EntityID = null;
            record.Status = 'Orphaned';
            const orphanVal = record.Validate();
            expect(orphanVal.Success).toBe(false);
            expect(orphanVal.Errors.map((e) => e.Message).join(' ')).toMatch(/TransactionVariable \('Use'\) substitution/i);
        });

        it("blocks a 'Use' TransactionVariable added after Save() when SetEntityValuesFromVariables() runs at Submit() time", async () => {
            const { record } = createHarness();
            const tg = new TestTransactionGroup();
            const sourceEntity = createHarness().record;

            // Step 1: Enlist override cleanly with no Use variables present yet
            record.TransactionGroup = tg;
            vi.spyOn(MJMetadataOverrideEntity.prototype, 'Save').mockResolvedValue(true);
            expect(await record.Save()).toBe(true);

            // Step 2: Caller attaches a post-enlistment 'Use' variable (the bypass vector) targeting ParentID
            const defineVar = new TransactionVariable('NewParentID', sourceEntity, 'ID', 'Define');
            defineVar.ProcessedValue = OVR_ROOT_ID;
            const useVar = new TransactionVariable('NewParentID', record, 'ParentID', 'Use');
            tg.AddVariable(defineVar);
            tg.AddVariable(useVar);

            // Step 3: SetEntityValuesFromVariables() re-runs Validate() via EnforceSyncValidateOnTransactionVariable and throws!
            expect(() => tg.ApplyVariables(record)).toThrow(/TransactionVariable \('Use'\) substitution/i);
        });

        it("still blocks post-enlistment 'Use' substitution even if caller detaches record.TransactionGroup after Save()", async () => {
            const { record } = createHarness();
            const tg = new TestTransactionGroup();
            const sourceEntity = createHarness().record;

            record.TransactionGroup = tg;
            vi.spyOn(MJMetadataOverrideEntity.prototype, 'Save').mockResolvedValue(true);
            expect(await record.Save()).toBe(true);

            // Adversarially clear TransactionGroup before adding the Use variable and submitting
            record.TransactionGroup = null;

            const defineVar = new TransactionVariable('DetachedOverrideVal', sourceEntity, 'ID', 'Define');
            defineVar.ProcessedValue = OVR_ROOT_ID;
            const useVar = new TransactionVariable('DetachedOverrideVal', record, 'ParentID', 'Use');
            tg.AddVariable(defineVar);
            tg.AddVariable(useVar);

            expect(() => tg.ApplyVariables(record)).toThrow(/TransactionVariable \('Use'\) substitution/i);
        });

        it("still blocks post-enlistment 'Use' substitution on a Failed group retried via Submit(true) after detach and Validate()", async () => {
            const { record } = createHarness();
            const tg = new TestTransactionGroup();
            const sourceEntity = createHarness().record;

            record.TransactionGroup = tg;
            vi.spyOn(MJMetadataOverrideEntity.prototype, 'Save').mockImplementation(async function (this: MJMetadataOverrideEntity) {
                tg.AddTransaction(new TransactionItem(this, 'Create', '', {}, {}, () => { /* no-op */ }));
                return true;
            });
            expect(await record.Save()).toBe(true);

            // Step 1: First Submit() fails, leaving tg.Status === 'Failed' (which is retryable via Submit(true))
            tg.ShouldFailNextHandleSubmit = true;
            expect(await tg.Submit()).toBe(false);
            expect(tg.Status).toBe('Failed');

            // Step 2: Adversarially detach TransactionGroup and trigger Validate() to attempt pruning the Failed group
            record.TransactionGroup = null;
            expect(record.Validate().Success).toBe(true);

            // Step 3: Attach a 'Use' variable targeting ParentID and retry via Submit(true)
            const defineVar = new TransactionVariable('RetryParentID', sourceEntity, 'ID', 'Define');
            defineVar.ProcessedValue = OVR_ROOT_ID;
            const useVar = new TransactionVariable('RetryParentID', record, 'ParentID', 'Use');
            tg.AddVariable(defineVar);
            tg.AddVariable(useVar);

            // Direct SetEntityValuesFromVariables() must throw, and Submit(true) must fail and reject the write
            expect(() => tg.ApplyVariables(record)).toThrow(/TransactionVariable \('Use'\) substitution/i);
            const retryOk = await tg.Submit(true);
            expect(retryOk).toBe(false);
            expect(tg.LastVariableError?.message).toMatch(/TransactionVariable \('Use'\) substitution/i);
        });

        it("still blocks post-enlistment 'Use' substitution on tg1 when record.TransactionGroup is swapped to tg2 between Save() and Submit()", async () => {
            const { record } = createHarness();
            const tg1 = new TestTransactionGroup();
            const tg2 = new TestTransactionGroup();
            const sourceEntity = createHarness().record;

            record.TransactionGroup = tg1;
            vi.spyOn(MJMetadataOverrideEntity.prototype, 'Save').mockResolvedValue(true);
            expect(await record.Save()).toBe(true);

            // Adversarially swap TransactionGroup to a different clean group before submitting tg1
            record.TransactionGroup = tg2;

            const defineVar = new TransactionVariable('SwappedGroupVal', sourceEntity, 'ID', 'Define');
            defineVar.ProcessedValue = OVR_ROOT_ID;
            const useVar = new TransactionVariable('SwappedGroupVal', record, 'ParentID', 'Use');
            tg1.AddVariable(defineVar);
            tg1.AddVariable(useVar);

            expect(() => tg1.ApplyVariables(record)).toThrow(/TransactionVariable \('Use'\) substitution/i);
        });

        it("also tracks a TransactionGroup assigned during async Save() execution", async () => {
            const { record } = createHarness();
            const tg = new TestTransactionGroup();
            const sourceEntity = createHarness().record;

            // TransactionGroup starts null before Save(), then gets assigned inside super.Save()
            record.TransactionGroup = null;
            vi.spyOn(MJMetadataOverrideEntity.prototype, 'Save').mockImplementation(async function (this: MJMetadataOverrideEntity) {
                this.TransactionGroup = tg;
                return true;
            });
            expect(await record.Save()).toBe(true);

            // Detach afterward, then attach a late 'Use' variable
            record.TransactionGroup = null;
            const defineVar = new TransactionVariable('MidSaveGroupVal', sourceEntity, 'ID', 'Define');
            defineVar.ProcessedValue = OVR_ROOT_ID;
            const useVar = new TransactionVariable('MidSaveGroupVal', record, 'ParentID', 'Use');
            tg.AddVariable(defineVar);
            tg.AddVariable(useVar);

            expect(() => tg.ApplyVariables(record)).toThrow(/TransactionVariable \('Use'\) substitution/i);
        });

        it("allows a 'Define' TransactionVariable on MJ: Metadata Overrides so downstream entities can consume its ID", async () => {
            const { record } = createHarness();
            const downstreamEntity = createHarness().record;
            const tg = new TestTransactionGroup();

            const defineVar = new TransactionVariable('CreatedOverrideID', record, 'ID', 'Define');
            const downstreamUseVar = new TransactionVariable('CreatedOverrideID', downstreamEntity, 'Reason', 'Use');
            tg.AddVariable(defineVar);
            tg.AddVariable(downstreamUseVar);
            record.TransactionGroup = tg;

            expect(record.Validate().Success).toBe(true);
            vi.spyOn(MJMetadataOverrideEntity.prototype, 'Save').mockResolvedValue(true);
            expect(await record.Save()).toBe(true);
        });

        it('allows a normal MJ: Metadata Overrides save inside a TransactionGroup with no Use variables targeting it', async () => {
            const { record } = createHarness();
            const tg = new TestTransactionGroup();
            record.TransactionGroup = tg;

            expect(record.Validate().Success).toBe(true);
            expect((await record.ValidateAsync()).Success).toBe(true);
            vi.spyOn(MJMetadataOverrideEntity.prototype, 'Save').mockResolvedValue(true);
            expect(await record.Save()).toBe(true);
        });
    });
});
