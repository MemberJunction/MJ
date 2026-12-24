import { describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    CompositeKey,
    EntityFieldInfo,
    EntityInfo,
    EntityPermissionType,
    type IMetadataProvider,
    type RemoteOpProgress,
    type RemoteOpServerContext,
    UserInfo,
} from '@memberjunction/core';
import {
    ENTITY_BULK_UPDATE_FIELD_KEY,
    MAX_REMOTE_BULK_UPDATE_RECORDS,
    type BulkUpdateEntityFieldInput,
} from '@memberjunction/viewing-core';
import {
    EntityBulkUpdateFieldServerOperation,
    LoadEntityBulkUpdateFieldOperation,
} from '../operations/EntityBulkUpdateFieldOperation.js';

function makeField(overrides: Partial<EntityFieldInfo> & { Name: string }): EntityFieldInfo {
    return {
        DisplayName: overrides.Name,
        IsPrimaryKey: false,
        Encrypt: false,
        AutoIncrement: false,
        IsVirtual: false,
        AllowUpdateAPI: true,
        ReadOnly: false,
        Type: 'nvarchar',
        TSType: 'string',
        ...overrides,
    } as EntityFieldInfo;
}

function makeEntityInfo(opts: { deniedUpdate?: string[]; canUpdate?: boolean } = {}): EntityInfo {
    const fields = [
        makeField({ Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier' }),
        makeField({ Name: 'LastName', AllowUpdateAPI: true }),
        makeField({ Name: 'SecretSalary', AllowUpdateAPI: true }),
        makeField({ Name: 'ReadOnlyCol', ReadOnly: true }),
    ];
    const entity = new EntityInfo({
        ID: 'ent-people-1',
        Name: 'MJ_BizApps_Common: People',
        AllowUpdateAPI: true,
    });
    Object.defineProperty(entity, 'Fields', { value: fields, configurable: true });
    entity.UserExemptFromRowLevelSecurity = vi.fn().mockReturnValue(true);
    entity.GetUserRowLevelSecurityInfo = vi.fn().mockReturnValue([]);
    entity.GetUserPermisions = vi.fn().mockReturnValue({
        CanCreate: true,
        CanRead: true,
        CanUpdate: opts.canUpdate ?? true,
        CanDelete: true,
    });
    entity.GetDeniedReadFields = vi.fn().mockReturnValue(new Set<string>());
    entity.GetDeniedUpdateFields = vi.fn().mockReturnValue(
        new Set((opts.deniedUpdate ?? []).map((f) => f.toLowerCase())),
    );
    return entity;
}

function makeUser(overrides: Partial<UserInfo> = {}): UserInfo {
    return {
        ID: 'user-001',
        Name: 'Amith',
        IsActive: true,
        IsMagicLinkAnonymous: false,
        ...overrides,
    } as UserInfo;
}

function makeMockRecordEntity(opts: {
    loaded?: boolean;
    canUpdate?: boolean;
    saveResult?: boolean;
    initialValue?: string;
}): BaseEntity & { AssignedValues: Record<string, unknown>; SaveSpy: ReturnType<typeof vi.fn> } {
    const state: Record<string, unknown> = { LastName: opts.initialValue ?? 'Dubois' };
    let dirty = false;
    const saveSpy = vi.fn().mockResolvedValue(opts.saveResult ?? true);
    const mock = {
        TransactionGroup: null as unknown,
        LatestResult: { CompleteMessage: 'Simulated error' },
        AssignedValues: state,
        SaveSpy: saveSpy,
        get Dirty(): boolean {
            return dirty;
        },
        InnerLoad: vi.fn().mockResolvedValue(opts.loaded ?? true),
        CheckPermissions: vi.fn().mockReturnValue(opts.canUpdate ?? true),
        GetFieldByName: vi.fn((fieldName: string) => {
            if (fieldName !== 'LastName') return null;
            return {
                get Value(): unknown {
                    return state['LastName'];
                },
                set Value(v: unknown) {
                    if (state['LastName'] !== v) {
                        state['LastName'] = v;
                        dirty = true;
                    }
                },
            };
        }),
        Save: saveSpy,
    };
    return mock as unknown as BaseEntity & { AssignedValues: Record<string, unknown>; SaveSpy: ReturnType<typeof vi.fn> };
}

describe('EntityBulkUpdateFieldServerOperation', () => {
    it('declares strict security posture and zero-authority escalation defaults', async () => {
        LoadEntityBulkUpdateFieldOperation();
        const op = new EntityBulkUpdateFieldServerOperation();
        expect(op.OperationKey).toBe(ENTITY_BULK_UPDATE_FIELD_KEY);
        expect(op.ExecutionMode).toBe('LongRunning');
        expect(op.RequiredScope).toBe('entity:update');
        expect(op.DisallowMagicLinkScope).toBe(true);
        expect(op.AllowScopeLimitedPrincipals).toBe(false);
        expect(op.GrantsServerWriteAuthority).toBe(false);

        expect(await op.GetScopeResourceIds({
            EntityName: 'MJ_BizApps_Common: People',
            RecordKeys: ['ID|1'],
            FieldName: 'LastName',
            NewValue: 'Dubois-y',
        })).toEqual(['MJ_BizApps_Common: People']);
        expect(await op.GetScopeResourceIds({
            EntityName: '   ',
            RecordKeys: ['ID|1'],
            FieldName: 'LastName',
            NewValue: 'Dubois-y',
        })).toEqual([]);
    });

    it('fails closed in Authorize for guest, magic-link, empty keys, and oversized payloads', async () => {
        const op = new EntityBulkUpdateFieldServerOperation();
        const authorize = (input: BulkUpdateEntityFieldInput, user: UserInfo) =>
            (op as unknown as { Authorize: (i: BulkUpdateEntityFieldInput, u: UserInfo) => Promise<boolean> }).Authorize(input, user);

        const validInput: BulkUpdateEntityFieldInput = {
            EntityName: 'MJ_BizApps_Common: People',
            RecordKeys: ['ID|11111111-1111-4111-8111-111111111111'],
            FieldName: 'LastName',
            NewValue: 'Dubois-y',
        };

        expect(await authorize(validInput, makeUser())).toBe(true);
        expect(await authorize(validInput, makeUser({ IsMagicLinkAnonymous: true }))).toBe(false);
        expect(await authorize(validInput, makeUser({ IsActive: false }))).toBe(false);
        expect(await authorize({ ...validInput, RecordKeys: [] }, makeUser())).toBe(false);
        expect(
            await authorize(
                { ...validInput, RecordKeys: Array.from({ length: MAX_REMOTE_BULK_UPDATE_RECORDS + 1 }, (_, i) => `ID|${i}`) },
                makeUser(),
            ),
        ).toBe(false);
    });

    it('updates all 3 records inside a server TransactionGroup and emits RO-3 progress', async () => {
        const op = new EntityBulkUpdateFieldServerOperation();
        const entityInfo = makeEntityInfo();
        const user = makeUser();
        const submitSpy = vi.fn().mockResolvedValue(true);
        const createdEntities: Array<ReturnType<typeof makeMockRecordEntity>> = [];

        const provider = {
            EntityByName: vi.fn().mockReturnValue(entityInfo),
            CreateTransactionGroup: vi.fn().mockResolvedValue({ Submit: submitSpy }),
            GetEntityObject: vi.fn().mockImplementation(async () => {
                const rec = makeMockRecordEntity({ initialValue: 'Dubois' });
                createdEntities.push(rec);
                return rec;
            }),
        } as unknown as IMetadataProvider;

        const progressEvents: RemoteOpProgress[] = [];
        const context: RemoteOpServerContext = {
            provider,
            user,
            emitProgress: (p) => progressEvents.push(p),
        };

        const input: BulkUpdateEntityFieldInput = {
            EntityName: 'MJ_BizApps_Common: People',
            RecordKeys: [
                'ID|11111111-1111-4111-8111-111111111111',
                'ID|22222222-2222-4222-8222-222222222222',
                'ID|33333333-3333-4333-8333-333333333333',
            ],
            FieldName: 'LastName',
            NewValue: 'Dubois-y',
        };

        const res = await op.ExecuteServer(input, context);
        expect(res.Success).toBe(true);
        const output = res.Output!;
        expect(output.Success).toBe(true);
        expect(output.TotalAttempted).toBe(3);
        expect(output.UpdatedCount).toBe(3);
        expect(output.BatchCount).toBe(1);
        expect(output.FailedBatchIndices).toEqual([]);
        expect(output.FailedRecordKeys).toEqual([]);
        expect(createdEntities).toHaveLength(3);
        for (const rec of createdEntities) {
            expect(rec.AssignedValues['LastName']).toBe('Dubois-y');
            expect(rec.SaveSpy).toHaveBeenCalledTimes(1);
        }
        expect(submitSpy).toHaveBeenCalledTimes(1);
        expect(progressEvents).toHaveLength(1);
        expect(progressEvents[0]?.Processed).toBe(3);
        expect(progressEvents[0]?.Total).toBe(3);
    });

    it('rejects FLS-denied fields before touching any records and isolates RLS-denied rows cleanly', async () => {
        const op = new EntityBulkUpdateFieldServerOperation();
        const user = makeUser();

        // 1. FLS update denial
        const flsEntity = makeEntityInfo({ deniedUpdate: ['SecretSalary'] });
        const getObjSpy = vi.fn();
        const flsProvider = {
            EntityByName: vi.fn().mockReturnValue(flsEntity),
            GetEntityObject: getObjSpy,
        } as unknown as IMetadataProvider;

        const flsOut = await op.ExecuteServer(
            {
                EntityName: 'MJ_BizApps_Common: People',
                RecordKeys: ['ID|11111111-1111-4111-8111-111111111111'],
                FieldName: 'SecretSalary',
                NewValue: '999999',
            },
            { provider: flsProvider, user, emitProgress: () => undefined },
        );
        expect(flsOut.Output?.Success).toBe(false);
        expect(flsOut.Output?.UpdatedCount).toBe(0);
        expect(getObjSpy).not.toHaveBeenCalled();

        // 2. RLS denial on 2nd of 3 rows commits the 2 permitted rows and reports the denied key
        const entityInfo = makeEntityInfo();
        let loadIndex = 0;
        const submitSpy = vi.fn().mockResolvedValue(true);
        const rlsProvider = {
            EntityByName: vi.fn().mockReturnValue(entityInfo),
            CreateTransactionGroup: vi.fn().mockResolvedValue({ Submit: submitSpy }),
            GetEntityObject: vi.fn().mockImplementation(async () => {
                loadIndex++;
                return makeMockRecordEntity({ loaded: loadIndex !== 2, initialValue: 'Dubois' });
            }),
        } as unknown as IMetadataProvider;

        const rlsOut = await op.ExecuteServer(
            {
                EntityName: 'MJ_BizApps_Common: People',
                RecordKeys: [
                    'ID|11111111-1111-4111-8111-111111111111',
                    'ID|22222222-2222-4222-8222-222222222222',
                    'ID|33333333-3333-4333-8333-333333333333',
                ],
                FieldName: 'LastName',
                NewValue: 'Dubois-y',
            },
            { provider: rlsProvider, user, emitProgress: () => undefined },
        );
        expect(rlsOut.Output?.Success).toBe(false);
        expect(rlsOut.Output?.TotalAttempted).toBe(3);
        expect(rlsOut.Output?.UpdatedCount).toBe(2);
        expect(rlsOut.Output?.FailedRecordKeys).toEqual(['ID|22222222-2222-4222-8222-222222222222']);
        expect(submitSpy).toHaveBeenCalledTimes(1);
    });
});
