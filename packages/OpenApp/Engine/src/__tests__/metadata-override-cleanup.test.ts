import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    BaseEntity,
    DatabaseProviderBase,
    EntityFieldInfo,
    EntityInfo,
    type EntityTransactionScope,
    GetRegisteredMetadataOverrideTargetValidator,
    RegisterMetadataOverrideTargetValidator,
    type RunViewParams,
    type RunViewResult,
    ServerOperationScopeManager,
    UserInfo,
    ValidationResult,
} from '@memberjunction/core';
import { MJMetadataOverrideEntity } from '@memberjunction/core-entities';
import { CleanupAppMetadataOverrides } from '../install/metadata-override-cleanup.js';

const AGENT_ENTITY_ID = 'E0000000-0000-0000-0000-000000000001';
const META_OVR_ENTITY_ID = 'E0000000-0000-0000-0000-000000000005';
const APP_DOOMED_ID = 'A1111111-1111-1111-1111-111111111111';
const REC_1 = '11111111-1111-1111-1111-111111111111';
const REC_2 = '22222222-2222-2222-2222-222222222222';
const OVR_APP_WITH_CHILD = '00000000-0000-0000-0000-000000000201';
const OVR_INSTALL_CHILD = '00000000-0000-0000-0000-000000000202';
const OVR_APP_LEAF = '00000000-0000-0000-0000-000000000203';

function makeField(Name: string, Type = 'nvarchar', IsPrimaryKey = false): EntityFieldInfo {
    return new EntityFieldInfo({
        ID: `F-${Name}`,
        Name,
        Type,
        AllowsNull: !IsPrimaryKey,
        IsPrimaryKey,
        AllowUpdateAPI: !IsPrimaryKey,
    });
}

describe('CleanupAppMetadataOverrides (OpenApp RemoveApp)', () => {
    const previousValidator = GetRegisteredMetadataOverrideTargetValidator();

    beforeEach(() => {
        // Register a Layer 2/3 policy validator mirroring MetadataOverrideSecurityPolicy.
        RegisterMetadataOverrideTargetValidator((entityInfo, fieldInfo) => {
            if (entityInfo.Name.toLowerCase() === 'mj: users') {
                return `Entity '${entityInfo.Name}' is permanently denylisted from Metadata Overrides.`;
            }
            if (entityInfo.Name.toLowerCase() === 'mj: actions' && fieldInfo.Name.toLowerCase() === 'code') {
                return `Field 'MJ: Actions.Code' is excluded from Metadata Overrides.`;
            }
            return null;
        });
    });

    afterEach(() => {
        RegisterMetadataOverrideTargetValidator(previousValidator);
    });

    it('re-parents surviving child overrides, restores StoredCoreValue on un-superseded active leaves, and deletes app overrides', async () => {
        const agentInfo = new EntityInfo({
            ID: AGENT_ENTITY_ID,
            Name: 'MJ: AI Agents',
            AllowMetadataOverrides: true,
            Fields: [
                makeField('ID', 'uniqueidentifier', true),
                makeField('InstantiationMode', 'nvarchar', false),
            ],
        });
        const metaInfo = new EntityInfo({
            ID: META_OVR_ENTITY_ID,
            Name: 'MJ: Metadata Overrides',
            Fields: [
                makeField('ID', 'uniqueidentifier', true),
                makeField('ParentID', 'uniqueidentifier'),
                makeField('ApplicationID', 'uniqueidentifier'),
                makeField('EntityID', 'uniqueidentifier'),
                makeField('EntityName'),
                makeField('RecordID'),
                makeField('FieldName'),
                makeField('OverrideValue'),
                makeField('StoredCoreValue'),
                makeField('Status'),
            ],
        });

        const makeOvr = async (data: Record<string, unknown>) => {
            const e = new MJMetadataOverrideEntity(metaInfo);
            await e.LoadFromData(data, true);
            vi.spyOn(e, 'Save').mockResolvedValue(true);
            vi.spyOn(e, 'Delete').mockResolvedValue(true);
            return e;
        };

        // Group 1 (REC_1): App override has a surviving Install child -> re-parent child to null, DO NOT restore Core!
        const appParent = await makeOvr({
            ID: OVR_APP_WITH_CHILD,
            ParentID: null,
            ApplicationID: APP_DOOMED_ID,
            EntityID: AGENT_ENTITY_ID,
            EntityName: 'MJ: AI Agents',
            RecordID: `ID|${REC_1}`,
            FieldName: 'InstantiationMode',
            OverrideValue: 'Optional',
            StoredCoreValue: 'None',
            Status: 'Active',
        });
        const installChild = await makeOvr({
            ID: OVR_INSTALL_CHILD,
            ParentID: OVR_APP_WITH_CHILD,
            ApplicationID: null,
            EntityID: AGENT_ENTITY_ID,
            EntityName: 'MJ: AI Agents',
            RecordID: `ID|${REC_1}`,
            FieldName: 'InstantiationMode',
            OverrideValue: 'Required',
            StoredCoreValue: 'Optional',
            Status: 'Active',
        });

        // Group 2 (REC_2): Un-superseded active App leaf -> MUST restore StoredCoreValue ('None') onto target!
        const appLeaf = await makeOvr({
            ID: OVR_APP_LEAF,
            ParentID: null,
            ApplicationID: APP_DOOMED_ID,
            EntityID: AGENT_ENTITY_ID,
            EntityName: 'MJ: AI Agents',
            RecordID: `ID|${REC_2}`,
            FieldName: 'InstantiationMode',
            OverrideValue: 'Optional',
            StoredCoreValue: 'None',
            Status: 'Active',
        });

        const targetDb: Record<string, string> = {
            [REC_1]: 'Required',
            [REC_2]: 'Optional',
        };

        const provider = {
            Entities: [agentInfo, metaInfo],
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async (): Promise<EntityTransactionScope> => ({
                IsNested: false,
                Commit: vi.fn(async () => {}),
                Rollback: vi.fn(async () => {}),
            })),
            RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
                const filter = params.ExtraFilter ?? '';
                if (filter.includes('ApplicationID IN')) {
                    return { Success: true, Results: [appParent, appLeaf], RowCount: 2, TotalRowCount: 2, ExecutionTime: 1, ErrorMessage: '' } as RunViewResult;
                }
                if (filter.includes(REC_1)) {
                    return { Success: true, Results: [appParent, installChild], RowCount: 2, TotalRowCount: 2, ExecutionTime: 1, ErrorMessage: '' } as RunViewResult;
                }
                return { Success: true, Results: [appLeaf], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' } as RunViewResult;
            }),
            GetEntityObject: vi.fn(async () => {
                let loadedId = '';
                const vals: Record<string, unknown> = {};
                return {
                    InnerLoad: vi.fn(async (key: { KeyValuePairs: Array<{ Value: unknown }> }) => {
                        loadedId = String(key.KeyValuePairs[0].Value);
                        vals.InstantiationMode = targetDb[loadedId];
                        return Boolean(targetDb[loadedId]);
                    }),
                    Get: vi.fn((f: string) => vals[f]),
                    Set: vi.fn((f: string, v: unknown) => { vals[f] = v; }),
                    Validate: vi.fn(() => { const vr = new ValidationResult(); vr.Success = true; return vr; }),
                    ValidateAsync: vi.fn(async () => { const vr = new ValidationResult(); vr.Success = true; return vr; }),
                    Save: vi.fn(async () => {
                        // Verify restoration executes inside MetadataOverride.Apply authority scope.
                        const inApplyScope = ServerOperationScopeManager.Instance.GetEffectiveAuthorityFrames().some(
                            (frame) => frame.operationKey === 'MetadataOverride.Apply',
                        );
                        expect(inApplyScope).toBe(true);
                        targetDb[loadedId] = String(vals.InstantiationMode);
                        return true;
                    }),
                } as unknown as BaseEntity;
            }),
        } as unknown as DatabaseProviderBase;

        const user = new UserInfo(undefined, { ID: 'U1', Name: 'System', Email: 'sys@mj.local', Type: 'Owner' });
        const result = await CleanupAppMetadataOverrides(provider, [APP_DOOMED_ID], user);

        expect(result.ReParentedCount).toBe(1);
        expect(installChild.ParentID).toBeNull();
        expect(result.RestoredCoreCount).toBe(1);
        expect(result.DeletedCount).toBe(2);
        expect(result.MutatedEntityNames).toEqual(['MJ: AI Agents']);
        expect(targetDb[REC_1]).toBe('Required'); // preserved for surviving child!
        expect(targetDb[REC_2]).toBe('None');     // restored to StoredCoreValue!
    });

    it('never overwrites live target values for CoreChanged/Invalid/Orphaned rows, drifted live values, or disallowed entities', async () => {
        const allowlistedInfo = new EntityInfo({
            ID: AGENT_ENTITY_ID,
            Name: 'MJ: AI Agents',
            AllowMetadataOverrides: true,
            Fields: [
                makeField('ID', 'uniqueidentifier', true),
                makeField('InstantiationMode', 'nvarchar', false),
            ],
        });
        const disallowedEntityId = 'E0000000-0000-0000-0000-000000000099';
        const disallowedInfo = new EntityInfo({
            ID: disallowedEntityId,
            Name: 'MJ: Users',
            AllowMetadataOverrides: false,
            Fields: [
                makeField('ID', 'uniqueidentifier', true),
                makeField('Type', 'nvarchar', false),
            ],
        });
        const metaInfo = new EntityInfo({
            ID: META_OVR_ENTITY_ID,
            Name: 'MJ: Metadata Overrides',
            Fields: [
                makeField('ID', 'uniqueidentifier', true),
                makeField('ParentID', 'uniqueidentifier'),
                makeField('ApplicationID', 'uniqueidentifier'),
                makeField('EntityID', 'uniqueidentifier'),
                makeField('EntityName'),
                makeField('RecordID'),
                makeField('FieldName'),
                makeField('OverrideValue'),
                makeField('StoredCoreValue'),
                makeField('Status'),
            ],
        });

        const makeOvr = async (data: Record<string, unknown>) => {
            const e = new MJMetadataOverrideEntity(metaInfo);
            await e.LoadFromData(data, true);
            vi.spyOn(e, 'Save').mockResolvedValue(true);
            vi.spyOn(e, 'Delete').mockResolvedValue(true);
            return e;
        };

        // 1. CoreChanged row must NOT restore old StoredCoreValue over new Core value.
        const coreChangedOvr = await makeOvr({
            ID: '00000000-0000-0000-0000-000000000301',
            ParentID: null,
            ApplicationID: APP_DOOMED_ID,
            EntityID: AGENT_ENTITY_ID,
            EntityName: 'MJ: AI Agents',
            RecordID: `ID|${REC_1}`,
            FieldName: 'InstantiationMode',
            OverrideValue: 'Optional',
            StoredCoreValue: 'OldCoreValue',
            Status: 'CoreChanged',
        });

        // 2. Active row whose target DB value was already changed away from OverrideValue ('DriftedByAdmin').
        const driftedLiveOvr = await makeOvr({
            ID: '00000000-0000-0000-0000-000000000302',
            ParentID: null,
            ApplicationID: APP_DOOMED_ID,
            EntityID: AGENT_ENTITY_ID,
            EntityName: 'MJ: AI Agents',
            RecordID: `ID|${REC_2}`,
            FieldName: 'InstantiationMode',
            OverrideValue: 'Optional',
            StoredCoreValue: 'None',
            Status: 'Active',
        });

        // 3. Disallowed entity (AllowMetadataOverrides=false) must NEVER be mutated.
        const disallowedOvr = await makeOvr({
            ID: '00000000-0000-0000-0000-000000000303',
            ParentID: null,
            ApplicationID: APP_DOOMED_ID,
            EntityID: disallowedEntityId,
            EntityName: 'MJ: Users',
            RecordID: `ID|${REC_1}`,
            FieldName: 'Type',
            OverrideValue: 'Owner',
            StoredCoreValue: 'User',
            Status: 'Active',
        });

        const targetDb: Record<string, string> = {
            [REC_1]: 'NewCoreValue',
            [REC_2]: 'DriftedByAdmin',
        };
        const targetSaveSpy = vi.fn(async () => true);

        const provider = {
            Entities: [allowlistedInfo, disallowedInfo, metaInfo],
            RunView: vi.fn(async (params: RunViewParams): Promise<RunViewResult> => {
                const filter = params.ExtraFilter ?? '';
                if (filter.includes('ApplicationID IN')) {
                    return { Success: true, Results: [coreChangedOvr, driftedLiveOvr, disallowedOvr], RowCount: 3, TotalRowCount: 3, ExecutionTime: 1, ErrorMessage: '' } as RunViewResult;
                }
                if (filter.includes(disallowedEntityId)) {
                    return { Success: true, Results: [disallowedOvr], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' } as RunViewResult;
                }
                if (filter.includes(REC_1)) {
                    return { Success: true, Results: [coreChangedOvr], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' } as RunViewResult;
                }
                return { Success: true, Results: [driftedLiveOvr], RowCount: 1, TotalRowCount: 1, ExecutionTime: 1, ErrorMessage: '' } as RunViewResult;
            }),
            GetEntityObject: vi.fn(async () => {
                let loadedId = '';
                const vals: Record<string, unknown> = {};
                return {
                    InnerLoad: vi.fn(async (key: { KeyValuePairs: Array<{ Value: unknown }> }) => {
                        loadedId = String(key.KeyValuePairs[0].Value);
                        vals.InstantiationMode = targetDb[loadedId];
                        return true;
                    }),
                    Get: vi.fn((f: string) => vals[f]),
                    Set: vi.fn((f: string, v: unknown) => { vals[f] = v; }),
                    Validate: vi.fn(() => { const vr = new ValidationResult(); vr.Success = true; return vr; }),
                    ValidateAsync: vi.fn(async () => { const vr = new ValidationResult(); vr.Success = true; return vr; }),
                    Save: targetSaveSpy,
                } as unknown as BaseEntity;
            }),
        } as unknown as DatabaseProviderBase;

        const user = new UserInfo(undefined, { ID: 'U1', Name: 'System', Email: 'sys@mj.local', Type: 'Owner' });
        const result = await CleanupAppMetadataOverrides(provider, [APP_DOOMED_ID], user);

        expect(result.RestoredCoreCount).toBe(0);
        expect(result.DeletedCount).toBe(3);
        expect(targetSaveSpy).not.toHaveBeenCalled();
        expect(targetDb[REC_1]).toBe('NewCoreValue');
        expect(targetDb[REC_2]).toBe('DriftedByAdmin');
    });

    it('fails closed when server policy validator is unregistered, and blocks Layer 2 forced-true denylist & Layer 3 excluded fields', async () => {
        const usersForcedTrueId = 'E0000000-0000-0000-0000-000000000088';
        const actionsEntityId = 'E0000000-0000-0000-0000-000000000089';
        const usersForcedTrue = new EntityInfo({
            ID: usersForcedTrueId,
            Name: 'MJ: Users',
            AllowMetadataOverrides: true, // forced true in DB — Layer 2 denylist MUST still block!
            Fields: [makeField('ID', 'uniqueidentifier', true), makeField('Type')],
        });
        const actionsInfo = new EntityInfo({
            ID: actionsEntityId,
            Name: 'MJ: Actions',
            AllowMetadataOverrides: true,
            Fields: [makeField('ID', 'uniqueidentifier', true), makeField('Code')],
        });
        const agentInfo = new EntityInfo({
            ID: AGENT_ENTITY_ID,
            Name: 'MJ: AI Agents',
            AllowMetadataOverrides: true,
            Fields: [makeField('ID', 'uniqueidentifier', true), makeField('InstantiationMode')],
        });
        const metaInfo = new EntityInfo({
            ID: META_OVR_ENTITY_ID,
            Name: 'MJ: Metadata Overrides',
            Fields: [
                makeField('ID', 'uniqueidentifier', true),
                makeField('ParentID', 'uniqueidentifier'),
                makeField('ApplicationID', 'uniqueidentifier'),
                makeField('EntityID', 'uniqueidentifier'),
                makeField('EntityName'),
                makeField('RecordID'),
                makeField('FieldName'),
                makeField('OverrideValue'),
                makeField('StoredCoreValue'),
                makeField('Status'),
            ],
        });

        const makeOvr = async (data: Record<string, unknown>) => {
            const e = new MJMetadataOverrideEntity(metaInfo);
            await e.LoadFromData(data, true);
            vi.spyOn(e, 'Save').mockResolvedValue(true);
            vi.spyOn(e, 'Delete').mockResolvedValue(true);
            return e;
        };

        const denylistedOvr = await makeOvr({
            ID: '00000000-0000-0000-0000-000000000401',
            ParentID: null,
            ApplicationID: APP_DOOMED_ID,
            EntityID: usersForcedTrueId,
            EntityName: 'MJ: Users',
            RecordID: `ID|${REC_1}`,
            FieldName: 'Type',
            OverrideValue: 'Owner',
            StoredCoreValue: 'User',
            Status: 'Active',
        });
        const excludedFieldOvr = await makeOvr({
            ID: '00000000-0000-0000-0000-000000000402',
            ParentID: null,
            ApplicationID: APP_DOOMED_ID,
            EntityID: actionsEntityId,
            EntityName: 'MJ: Actions',
            RecordID: `ID|${REC_1}`,
            FieldName: 'Code',
            OverrideValue: 'malicious()',
            StoredCoreValue: 'safe()',
            Status: 'Active',
        });
        const validOvr = await makeOvr({
            ID: '00000000-0000-0000-0000-000000000403',
            ParentID: null,
            ApplicationID: APP_DOOMED_ID,
            EntityID: AGENT_ENTITY_ID,
            EntityName: 'MJ: AI Agents',
            RecordID: `ID|${REC_2}`,
            FieldName: 'InstantiationMode',
            OverrideValue: 'Optional',
            StoredCoreValue: 'None',
            Status: 'Active',
        });

        const targetSaveSpy = vi.fn(async () => true);
        const makeProv = (rows: MJMetadataOverrideEntity[]) =>
            ({
                Entities: [usersForcedTrue, actionsInfo, agentInfo, metaInfo],
                RunView: vi.fn(async () => ({
                    Success: true,
                    Results: rows,
                    RowCount: rows.length,
                    TotalRowCount: rows.length,
                    ExecutionTime: 1,
                    ErrorMessage: '',
                })),
                GetEntityObject: vi.fn(async () => ({
                    InnerLoad: vi.fn(async () => true),
                    Get: vi.fn(() => 'Optional'),
                    Set: vi.fn(),
                    Validate: vi.fn(() => ({ Success: true, Errors: [] })),
                    ValidateAsync: vi.fn(async () => ({ Success: true, Errors: [] })),
                    Save: targetSaveSpy,
                })),
            }) as unknown as DatabaseProviderBase;

        const user = new UserInfo(undefined, { ID: 'U1', Name: 'System', Email: 'sys@mj.local', Type: 'Owner' });

        // 1. Layer 2 forced-true denylist + Layer 3 excluded field MUST NOT restore/mutate target!
        const resPolicy = await CleanupAppMetadataOverrides(makeProv([denylistedOvr, excludedFieldOvr]), [APP_DOOMED_ID], user);
        expect(resPolicy.RestoredCoreCount).toBe(0);
        expect(targetSaveSpy).not.toHaveBeenCalled();

        // 2. Unregistered validator MUST fail closed even on an allowlisted entity!
        RegisterMetadataOverrideTargetValidator(null);
        const resUnregistered = await CleanupAppMetadataOverrides(makeProv([validOvr]), [APP_DOOMED_ID], user);
        expect(resUnregistered.RestoredCoreCount).toBe(0);
        expect(targetSaveSpy).not.toHaveBeenCalled();
    });
});
