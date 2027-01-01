import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';

const { mockRunViewFn, mockMetadataEntities, mockGetSystemUserFn, mockMetadataProvider } = vi.hoisted(() => ({
    mockRunViewFn: vi.fn(),
    mockMetadataEntities: {
        current: [] as Array<{ ID: string; Name: string; PrimaryKeys: Array<{ Name: string }> }> | Array<import('@memberjunction/core').EntityInfo>,
    },
    mockGetSystemUserFn: vi.fn(),
    mockMetadataProvider: {
        current: { ProviderType: 'Database' } as Record<string, unknown> | undefined,
    },
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: Function) => target,
    };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        LogStatus: vi.fn(),
        Metadata: class {
            public static get Provider() {
                return mockMetadataProvider.current;
            }
            get Entities() {
                return mockMetadataEntities.current;
            }
        },
        RunView: class {
            public static FromMetadataProvider() {
                return { RunView: mockRunViewFn };
            }
            public RunView = mockRunViewFn;
        },
        UserInfo: class {},
        WellKnownUserSource: {
            Instance: {
                GetSystemUser: mockGetSystemUserFn,
            },
        },
    };
});

vi.mock('@memberjunction/actions-base', () => ({
    ActionResultSimple: {},
    RunActionParams: class {},
    ActionParam: class {},
}));

vi.mock('../EncryptionEngine', () => ({
    EncryptionEngine: {
        Instance: {
            Config: vi.fn().mockResolvedValue(undefined),
            Encrypt: vi.fn().mockImplementation(async (val: string) => `${ENCRYPTION_MARKER}key-1$AES-256-GCM$iv$${val}$tag`),
            IsEncrypted: vi.fn().mockImplementation((val: string, marker?: string) => typeof val === 'string' && val.startsWith(marker || ENCRYPTION_MARKER)),
            ValidateKeyMaterial: vi.fn().mockResolvedValue(undefined),
            ValidateKeyForWrite: vi.fn().mockResolvedValue(undefined),
            GetKeyMarker: vi.fn().mockReturnValue(ENCRYPTION_MARKER),
        },
    },
}));

import { EntityInfo } from '@memberjunction/core';
import { EnableFieldEncryptionAction } from '../actions/EnableFieldEncryptionAction';
import { EncryptionEngine } from '../EncryptionEngine';

type MockEntityRecord = {
    data: Record<string, unknown>;
    Get(field: string): unknown;
    Set(field: string, value: unknown): void;
    Save: ReturnType<typeof vi.fn>;
};

type MockRecordChangeEntity = {
    ID: string;
    EntityID: string;
    Type: string;
    ChangesJSON: string;
    ChangesDescription: string;
    FullRecordJSON: string;
    Save: ReturnType<typeof vi.fn>;
};

function makeMockRecord(initial: Record<string, unknown>): MockEntityRecord {
    const data = { ...initial };
    return {
        data,
        Get(field: string) {
            return data[field];
        },
        Set(field: string, value: unknown) {
            data[field] = value;
        },
        Save: vi.fn().mockResolvedValue(true),
    };
}

function makeMockRecordChange(initial: {
    ID: string;
    EntityID: string;
    Type: string;
    ChangesJSON: string;
    ChangesDescription: string;
    FullRecordJSON: string;
}): MockRecordChangeEntity {
    return {
        ...initial,
        Save: vi.fn().mockResolvedValue(true),
    };
}

const ENTITY_ID = 'E2000000-0000-0000-0000-000000000001';
const FIELD_ID = 'F2000000-0000-0000-0000-000000000001';
const SAMPLE_CIPHERTEXT = `${ENCRYPTION_MARKER}key-1$AES-256-GCM$ivdata$cipherdata$tagdata`;
const SYSTEM_USER = { ID: '00000000-0000-0000-0000-000000000001', Name: 'System' };
const CALLER_USER = { ID: '00000000-0000-0000-0000-000000000002', Name: 'Admin' };

describe('EnableFieldEncryptionAction Record Changes scrubbing', () => {
    let action: EnableFieldEncryptionAction;

    beforeEach(() => {
        vi.clearAllMocks();
        action = new EnableFieldEncryptionAction();
        vi.mocked(EncryptionEngine.Instance.GetKeyMarker).mockReturnValue(ENCRYPTION_MARKER);
        mockGetSystemUserFn.mockResolvedValue(SYSTEM_USER);
        mockMetadataProvider.current = { ProviderType: 'Database' };
        mockMetadataEntities.current = [
            {
                ID: ENTITY_ID,
                Name: 'Integrations',
                PrimaryKeys: [{ Name: 'ID' }],
            },
        ];
    });

    it('scrubs pre-existing plaintext values from MJ: Record Changes rows using typed properties and system user, leaving clean rows unsaved', async () => {
        const entityRecord = makeMockRecord({ ID: 'int-1', AccessToken: 'plain-record-val' });

        const rcPlainUpdate = makeMockRecordChange({
            ID: 'rc-1',
            EntityID: ENTITY_ID,
            Type: 'Update',
            ChangesJSON: JSON.stringify({
                Name: { field: 'Name', oldValue: 'Alpha', newValue: 'Beta' },
                AccessToken: { field: 'AccessToken', oldValue: 'old-plain-token', newValue: 'new-plain-token' },
            }),
            ChangesDescription: 'Name changed from Alpha to Beta\nAccessToken changed from old-plain-token to new-plain-token',
            FullRecordJSON: JSON.stringify({
                ID: 'int-1',
                Name: 'Beta',
                AccessToken: 'new-plain-token',
            }),
        });

        const rcPlainCreate = makeMockRecordChange({
            ID: 'rc-2',
            EntityID: ENTITY_ID,
            Type: 'Create',
            ChangesJSON: '',
            ChangesDescription: 'Record Created',
            FullRecordJSON: JSON.stringify({
                ID: 'int-2',
                Name: 'Gamma',
                AccessToken: 'created-plain-token',
            }),
        });

        const rcAlreadyScrubbed = makeMockRecordChange({
            ID: 'rc-3',
            EntityID: ENTITY_ID,
            Type: 'Update',
            ChangesJSON: JSON.stringify({
                AccessToken: { field: 'AccessToken', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL },
            }),
            ChangesDescription: `AccessToken changed from ${ENCRYPTED_SENTINEL} to ${ENCRYPTED_SENTINEL}`,
            FullRecordJSON: JSON.stringify({
                ID: 'int-3',
                Name: 'Delta',
                AccessToken: ENCRYPTED_SENTINEL,
            }),
        });

        const rcDeleteCiphertext = makeMockRecordChange({
            ID: 'rc-4',
            EntityID: ENTITY_ID,
            Type: 'Delete',
            ChangesJSON: '',
            ChangesDescription: 'Record Deleted',
            FullRecordJSON: JSON.stringify({
                ID: 'int-4',
                Name: 'Epsilon',
                AccessToken: SAMPLE_CIPHERTEXT,
            }),
        });

        const rcUnrelatedNull = makeMockRecordChange({
            ID: 'rc-5',
            EntityID: ENTITY_ID,
            Type: 'Update',
            ChangesJSON: JSON.stringify({
                Name: { field: 'Name', oldValue: 'Old', newValue: 'New' },
            }),
            ChangesDescription: 'Name changed from Old to New',
            FullRecordJSON: JSON.stringify({
                ID: 'int-5',
                Name: 'New',
                AccessToken: null,
            }),
        });

        let entityBatchCalls = 0;
        let recordChangesContextUser: unknown = undefined;
        mockRunViewFn.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }, contextUser?: unknown) => {
            if (params.EntityName === 'MJ: Entity Fields') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: FIELD_ID,
                            Entity: 'Integrations',
                            Name: 'AccessToken',
                            Encrypt: true,
                            EncryptionKeyID: 'key-1',
                        },
                    ],
                };
            }
            if (params.EntityName === 'Integrations' && params.ResultType === 'entity_object') {
                entityBatchCalls++;
                return {
                    Success: true,
                    Results: entityBatchCalls === 1 ? [entityRecord] : [],
                };
            }
            if (params.EntityName === 'Integrations') {
                return { Success: true, Results: [] };
            }
            if (params.EntityName === 'MJ: Record Changes') {
                recordChangesContextUser = contextUser;
                return {
                    Success: true,
                    Results: [
                        rcPlainUpdate,
                        rcPlainCreate,
                        rcAlreadyScrubbed,
                        rcDeleteCiphertext,
                        rcUnrelatedNull,
                    ],
                };
            }
            return { Success: true, Results: [] };
        });

        const result = await action.Run({
            Params: [
                { Name: 'EntityFieldID', Value: FIELD_ID },
                { Name: 'BatchSize', Value: 50 },
            ],
            ContextUser: CALLER_USER,
        } as Record<string, unknown> as Parameters<typeof action.Run>[0]);

        expect(result.Success).toBe(true);
        expect(entityRecord.Save).toHaveBeenCalledTimes(1);
        expect(recordChangesContextUser).toBe(SYSTEM_USER);

        // Pre-existing Update row was scrubbed and saved
        expect(rcPlainUpdate.Save).toHaveBeenCalledTimes(1);
        const scrubbedChanges = JSON.parse(rcPlainUpdate.ChangesJSON);
        expect(scrubbedChanges.Name).toEqual({ field: 'Name', oldValue: 'Alpha', newValue: 'Beta' });
        expect(scrubbedChanges.AccessToken).toEqual({
            field: 'AccessToken',
            oldValue: ENCRYPTED_SENTINEL,
            newValue: ENCRYPTED_SENTINEL,
        });
        expect(JSON.parse(rcPlainUpdate.FullRecordJSON).AccessToken).toBe(ENCRYPTED_SENTINEL);
        expect(rcPlainUpdate.ChangesDescription).not.toContain('old-plain-token');
        expect(rcPlainUpdate.ChangesDescription).not.toContain('new-plain-token');
        expect(rcPlainUpdate.ChangesDescription).toContain(ENCRYPTED_SENTINEL);

        // Pre-existing Create row had FullRecordJSON scrubbed while preserving ChangesDescription
        expect(rcPlainCreate.Save).toHaveBeenCalledTimes(1);
        expect(JSON.parse(rcPlainCreate.FullRecordJSON).AccessToken).toBe(ENCRYPTED_SENTINEL);
        expect(rcPlainCreate.ChangesDescription).toBe('Record Created');

        // Already-scrubbed, ciphertext Delete, and unrelated null rows were not unnecessarily saved
        expect(rcAlreadyScrubbed.Save).not.toHaveBeenCalled();
        expect(rcDeleteCiphertext.Save).not.toHaveBeenCalled();
        expect(JSON.parse(rcDeleteCiphertext.FullRecordJSON).AccessToken).toBe(SAMPLE_CIPHERTEXT);
        expect(rcUnrelatedNull.Save).not.toHaveBeenCalled();
    });

    it('pages through MJ: Record Changes by ID keyset (ID > last ID), not by row offset', async () => {
        const rcBatch1Row1 = makeMockRecordChange({
            ID: 'rc-p1-1',
            EntityID: ENTITY_ID,
            Type: 'Create',
            ChangesJSON: '',
            ChangesDescription: 'Record Created',
            FullRecordJSON: JSON.stringify({ ID: 'int-1', AccessToken: 'batch1-plain-1' }),
        });
        const rcBatch1Row2 = makeMockRecordChange({
            ID: 'rc-p1-2',
            EntityID: ENTITY_ID,
            Type: 'Create',
            ChangesJSON: '',
            ChangesDescription: 'Record Created',
            FullRecordJSON: JSON.stringify({ ID: 'int-2', AccessToken: 'batch1-plain-2' }),
        });
        const rcBatch2Row1 = makeMockRecordChange({
            ID: 'rc-p2-1',
            EntityID: ENTITY_ID,
            Type: 'Create',
            ChangesJSON: '',
            ChangesDescription: 'Record Created',
            FullRecordJSON: JSON.stringify({ ID: 'int-3', AccessToken: 'batch2-plain-1' }),
        });

        const rcFilters: string[] = [];
        const rcStartRows: Array<number | undefined> = [];
        mockRunViewFn.mockImplementation(async (params: { EntityName: string; StartRow?: number; ExtraFilter?: string; ResultType?: string }) => {
            if (params.EntityName === 'MJ: Entity Fields') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: FIELD_ID,
                            Entity: 'Integrations',
                            Name: 'AccessToken',
                            Encrypt: true,
                            EncryptionKeyID: 'key-1',
                        },
                    ],
                };
            }
            if (params.EntityName === 'Integrations') {
                return { Success: true, Results: [] };
            }
            if (params.EntityName === 'MJ: Record Changes') {
                const filter = params.ExtraFilter ?? '';
                rcFilters.push(filter);
                rcStartRows.push(params.StartRow);
                if (!filter.includes('ID >')) {
                    return { Success: true, Results: [rcBatch1Row1, rcBatch1Row2] };
                }
                if (filter.includes("ID > 'rc-p1-2'")) {
                    return { Success: true, Results: [rcBatch2Row1] };
                }
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        });

        const result = await action.Run({
            Params: [
                { Name: 'EntityFieldID', Value: FIELD_ID },
                { Name: 'BatchSize', Value: 2 },
            ],
            ContextUser: undefined,
        } as Record<string, unknown> as Parameters<typeof action.Run>[0]);

        expect(result.Success).toBe(true);
        expect(rcFilters).toHaveLength(2);
        expect(rcFilters[0]).not.toContain('ID >');
        expect(rcFilters[1]).toContain("ID > 'rc-p1-2'");
        expect(rcStartRows).toEqual([undefined, undefined]);
        expect(rcBatch1Row1.Save).toHaveBeenCalledTimes(1);
        expect(rcBatch1Row2.Save).toHaveBeenCalledTimes(1);
        expect(rcBatch2Row1.Save).toHaveBeenCalledTimes(1);
        expect(JSON.parse(rcBatch2Row1.FullRecordJSON).AccessToken).toBe(ENCRYPTED_SENTINEL);
    });

    it('fails immediately with a clear error when no system user is available for Record Changes scrubbing', async () => {
        mockGetSystemUserFn.mockResolvedValue(null);
        let recordChangesQueried = false;
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Entity Fields') {
                return {
                    Success: true,
                    Results: [{ ID: FIELD_ID, Entity: 'Integrations', Name: 'AccessToken', Encrypt: true, EncryptionKeyID: 'key-1' }],
                };
            }
            if (params.EntityName === 'MJ: Record Changes') {
                recordChangesQueried = true;
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        });

        const result = await action.Run({
            Params: [{ Name: 'EntityFieldID', Value: FIELD_ID }],
            ContextUser: CALLER_USER,
        } as Record<string, unknown> as Parameters<typeof action.Run>[0]);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('ENCRYPTION_FAILED');
        expect(result.Message).toMatch(/system user/i);
        expect(recordChangesQueried).toBe(false);
    });

    it('returns Success: false with error details when scrubbing a Record Change row fails to save', async () => {
        const rcFailingSave = makeMockRecordChange({
            ID: 'rc-fail-1',
            EntityID: ENTITY_ID,
            Type: 'Create',
            ChangesJSON: '',
            ChangesDescription: 'Record Created',
            FullRecordJSON: JSON.stringify({ ID: 'int-1', AccessToken: 'plain-secret' }),
        });
        rcFailingSave.Save.mockResolvedValue(false);

        const rcThrowingSave = makeMockRecordChange({
            ID: 'rc-fail-2',
            EntityID: ENTITY_ID,
            Type: 'Create',
            ChangesJSON: '',
            ChangesDescription: 'Record Created',
            FullRecordJSON: JSON.stringify({ ID: 'int-2', AccessToken: 'plain-secret-2' }),
        });
        rcThrowingSave.Save.mockRejectedValue(new Error('Permission refused'));

        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Entity Fields') {
                return {
                    Success: true,
                    Results: [{ ID: FIELD_ID, Entity: 'Integrations', Name: 'AccessToken', Encrypt: true, EncryptionKeyID: 'key-1' }],
                };
            }
            if (params.EntityName === 'MJ: Record Changes') {
                return { Success: true, Results: [rcFailingSave, rcThrowingSave] };
            }
            return { Success: true, Results: [] };
        });

        const result = await action.Run({
            Params: [{ Name: 'EntityFieldID', Value: FIELD_ID }],
            ContextUser: CALLER_USER,
        } as Record<string, unknown> as Parameters<typeof action.Run>[0]);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('ENCRYPTION_FAILED');
        expect(result.Message).toMatch(/2.*Record Changes/i);
    });

    it('returns Success: false when querying MJ: Record Changes fails during scrubbing', async () => {
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Entity Fields') {
                return {
                    Success: true,
                    Results: [{ ID: FIELD_ID, Entity: 'Integrations', Name: 'AccessToken', Encrypt: true, EncryptionKeyID: 'key-1' }],
                };
            }
            if (params.EntityName === 'MJ: Record Changes') {
                return { Success: false, Results: [], ErrorMessage: 'Database unavailable' };
            }
            return { Success: true, Results: [] };
        });

        const result = await action.Run({
            Params: [{ Name: 'EntityFieldID', Value: FIELD_ID }],
            ContextUser: CALLER_USER,
        } as Record<string, unknown> as Parameters<typeof action.Run>[0]);

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('ENCRYPTION_FAILED');
        expect(result.Message).toMatch(/MJ: Record Changes/i);
    });

    it('uses a custom key marker for queries, double-encryption checks, and Record Changes scrubbing', async () => {
        const customMarker = '$CUSTOM$';
        const customCiphertext = `${customMarker}key-1$AES-256-GCM$ivdata$cipherdata$tagdata`;
        vi.mocked(EncryptionEngine.Instance.GetKeyMarker).mockReturnValue(customMarker);

        const plainRecord = makeMockRecord({ ID: 'int-custom-1', AccessToken: 'plain-custom' });
        const encryptedRecord = makeMockRecord({ ID: 'int-custom-2', AccessToken: customCiphertext });
        const rcDeleteCiphertext = makeMockRecordChange({
            ID: 'rc-custom-delete',
            EntityID: ENTITY_ID,
            Type: 'Delete',
            ChangesJSON: '',
            ChangesDescription: 'Record Deleted',
            FullRecordJSON: JSON.stringify({ ID: 'int-custom-2', AccessToken: customCiphertext }),
        });
        const rcPlain = makeMockRecordChange({
            ID: 'rc-custom-plain',
            EntityID: ENTITY_ID,
            Type: 'Create',
            ChangesJSON: '',
            ChangesDescription: 'Record Created',
            FullRecordJSON: JSON.stringify({ ID: 'int-custom-1', AccessToken: 'plain-custom' }),
        });

        const entityFilters: string[] = [];
        let entityBatchCalls = 0;
        mockRunViewFn.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
            if (params.EntityName === 'MJ: Entity Fields') {
                return {
                    Success: true,
                    Results: [{
                        ID: FIELD_ID,
                        Entity: 'Integrations',
                        Name: 'AccessToken',
                        Encrypt: true,
                        EncryptionKeyID: 'key-1',
                    }],
                };
            }
            if (params.EntityName === 'Integrations' && params.ResultType === 'entity_object') {
                entityFilters.push(params.ExtraFilter ?? '');
                entityBatchCalls++;
                return {
                    Success: true,
                    Results: entityBatchCalls === 1 ? [plainRecord, encryptedRecord] : [],
                };
            }
            if (params.EntityName === 'Integrations') {
                return { Success: true, Results: [] };
            }
            if (params.EntityName === 'MJ: Record Changes') {
                return { Success: true, Results: [rcDeleteCiphertext, rcPlain] };
            }
            return { Success: true, Results: [] };
        });

        const result = await action.Run({
            Params: [
                { Name: 'EntityFieldID', Value: FIELD_ID },
                { Name: 'BatchSize', Value: 50 },
            ],
            ContextUser: CALLER_USER,
        } as Record<string, unknown> as Parameters<typeof action.Run>[0]);

        expect(result.Success).toBe(true);
        expect(entityFilters[0]).toContain("NOT LIKE '$CUSTOM$%'");
        expect(plainRecord.Save).toHaveBeenCalledTimes(1);
        expect(encryptedRecord.Save).not.toHaveBeenCalled();
        expect(rcDeleteCiphertext.Save).not.toHaveBeenCalled();
        expect(JSON.parse(rcDeleteCiphertext.FullRecordJSON).AccessToken).toBe(customCiphertext);
        expect(rcPlain.Save).toHaveBeenCalledTimes(1);
        expect(JSON.parse(rcPlain.FullRecordJSON).AccessToken).toBe(ENCRYPTED_SENTINEL);
    });

    it("validates the key through the engine's own key resolution, never with the key ID as a lookup value", async () => {
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Entity Fields') {
                return {
                    Success: true,
                    Results: [{ ID: FIELD_ID, Entity: 'Integrations', Name: 'AccessToken', Encrypt: true, EncryptionKeyID: 'key-1' }],
                };
            }
            return { Success: true, Results: [] };
        });

        const result = await action.Run({
            Params: [{ Name: 'EntityFieldID', Value: FIELD_ID }],
            ContextUser: CALLER_USER,
        } as Record<string, unknown> as Parameters<typeof action.Run>[0]);

        expect(result.Success).toBe(true);
        expect(EncryptionEngine.Instance.ValidateKeyForWrite).toHaveBeenCalledWith('key-1', CALLER_USER);
        expect(EncryptionEngine.Instance.ValidateKeyMaterial).not.toHaveBeenCalled();
    });

    it('scrubs the field being enabled when cached metadata (a real EntityInfo) does not yet mark it encrypted', async () => {
        mockMetadataEntities.current = [
            new EntityInfo({
                ID: ENTITY_ID,
                Name: 'Integrations',
                SchemaName: 'dbo',
                BaseTable: 'Integration',
                BaseView: 'vwIntegrations',
                Fields: [
                    { ID: 'f-id', EntityID: ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'Integrations', Type: 'uniqueidentifier', IsPrimaryKey: true },
                    { ID: 'f-token', EntityID: ENTITY_ID, Sequence: 2, Name: 'AccessToken', Entity: 'Integrations', Type: 'nvarchar', Encrypt: false },
                ],
            }),
        ];
        const rcPlain = makeMockRecordChange({
            ID: 'rc-stale-1',
            EntityID: ENTITY_ID,
            Type: 'Update',
            ChangesJSON: JSON.stringify({ AccessToken: { field: 'AccessToken', oldValue: 'old-value', newValue: 'new-value' } }),
            ChangesDescription: 'AccessToken changed from old-value to new-value',
            FullRecordJSON: JSON.stringify({ ID: 'int-1', AccessToken: 'new-value' }),
        });
        mockRunViewFn.mockImplementation(async (params: { EntityName: string }) => {
            if (params.EntityName === 'MJ: Entity Fields') {
                return {
                    Success: true,
                    Results: [{ ID: FIELD_ID, Entity: 'Integrations', Name: 'AccessToken', Encrypt: true, EncryptionKeyID: 'key-1' }],
                };
            }
            if (params.EntityName === 'MJ: Record Changes') {
                return { Success: true, Results: [rcPlain] };
            }
            return { Success: true, Results: [] };
        });

        const result = await action.Run({
            Params: [{ Name: 'EntityFieldID', Value: FIELD_ID }],
            ContextUser: CALLER_USER,
        } as Record<string, unknown> as Parameters<typeof action.Run>[0]);

        expect(result.Message).not.toMatch(/Cannot set property|getter/i);
        expect(result.Success).toBe(true);
        expect(rcPlain.Save).toHaveBeenCalledTimes(1);
        expect(JSON.parse(rcPlain.FullRecordJSON).AccessToken).toBe(ENCRYPTED_SENTINEL);
        expect(JSON.parse(rcPlain.ChangesJSON).AccessToken).toEqual({
            field: 'AccessToken', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL,
        });
        expect(rcPlain.ChangesDescription).toBe(`AccessToken changed from ${ENCRYPTED_SENTINEL} to ${ENCRYPTED_SENTINEL}`);
    });
});
