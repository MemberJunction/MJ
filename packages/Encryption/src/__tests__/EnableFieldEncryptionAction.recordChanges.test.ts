import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';

const { mockRunViewFn, mockMetadataEntities } = vi.hoisted(() => ({
    mockRunViewFn: vi.fn(),
    mockMetadataEntities: {
        current: [] as Array<{ ID: string; Name: string; PrimaryKeys: Array<{ Name: string }> }>,
    },
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/global')>();
    return {
        ...actual,
        RegisterClass: () => (target: Function) => target,
    };
});

vi.mock('@memberjunction/core', () => ({
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    Metadata: class {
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
}));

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
            IsEncrypted: vi.fn().mockImplementation((val: string) => typeof val === 'string' && val.startsWith(ENCRYPTION_MARKER)),
            ValidateKeyMaterial: vi.fn().mockResolvedValue(undefined),
        },
    },
}));

import { EnableFieldEncryptionAction } from '../actions/EnableFieldEncryptionAction';

type MockRecord = {
    data: Record<string, unknown>;
    Get(field: string): unknown;
    Set(field: string, value: unknown): void;
    Save: ReturnType<typeof vi.fn>;
};

function makeMockRecord(initial: Record<string, unknown>): MockRecord {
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

const ENTITY_ID = 'E2000000-0000-0000-0000-000000000001';
const FIELD_ID = 'F2000000-0000-0000-0000-000000000001';
const SAMPLE_CIPHERTEXT = `${ENCRYPTION_MARKER}key-1$AES-256-GCM$ivdata$cipherdata$tagdata`;

describe('EnableFieldEncryptionAction Record Changes scrubbing', () => {
    let action: EnableFieldEncryptionAction;

    beforeEach(() => {
        vi.clearAllMocks();
        action = new EnableFieldEncryptionAction();
        mockMetadataEntities.current = [
            {
                ID: ENTITY_ID,
                Name: 'Integrations',
                PrimaryKeys: [{ Name: 'ID' }],
            },
        ];
    });

    it('scrubs pre-existing plaintext values from MJ: Record Changes rows and leaves clean rows unsaved', async () => {
        const entityRecord = makeMockRecord({ ID: 'int-1', AccessToken: 'plain-record-val' });

        const rcPlainUpdate = makeMockRecord({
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

        const rcPlainCreate = makeMockRecord({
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

        const rcAlreadyScrubbed = makeMockRecord({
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

        const rcDeleteCiphertext = makeMockRecord({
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

        const rcUnrelatedNull = makeMockRecord({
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
        mockRunViewFn.mockImplementation(async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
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
            ContextUser: undefined,
        } as Record<string, unknown> as Parameters<typeof action.Run>[0]);

        expect(result.Success).toBe(true);
        expect(entityRecord.Save).toHaveBeenCalledTimes(1);

        // Pre-existing Update row was scrubbed and saved
        expect(rcPlainUpdate.Save).toHaveBeenCalledTimes(1);
        const scrubbedChanges = JSON.parse(rcPlainUpdate.data.ChangesJSON as string);
        expect(scrubbedChanges.Name).toEqual({ field: 'Name', oldValue: 'Alpha', newValue: 'Beta' });
        expect(scrubbedChanges.AccessToken).toEqual({
            field: 'AccessToken',
            oldValue: ENCRYPTED_SENTINEL,
            newValue: ENCRYPTED_SENTINEL,
        });
        expect(JSON.parse(rcPlainUpdate.data.FullRecordJSON as string).AccessToken).toBe(ENCRYPTED_SENTINEL);
        expect(String(rcPlainUpdate.data.ChangesDescription)).not.toContain('old-plain-token');
        expect(String(rcPlainUpdate.data.ChangesDescription)).not.toContain('new-plain-token');
        expect(String(rcPlainUpdate.data.ChangesDescription)).toContain(ENCRYPTED_SENTINEL);

        // Pre-existing Create row had FullRecordJSON scrubbed while preserving ChangesDescription
        expect(rcPlainCreate.Save).toHaveBeenCalledTimes(1);
        expect(JSON.parse(rcPlainCreate.data.FullRecordJSON as string).AccessToken).toBe(ENCRYPTED_SENTINEL);
        expect(rcPlainCreate.data.ChangesDescription).toBe('Record Created');

        // Already-scrubbed, ciphertext Delete, and unrelated null rows were not unnecessarily saved
        expect(rcAlreadyScrubbed.Save).not.toHaveBeenCalled();
        expect(rcDeleteCiphertext.Save).not.toHaveBeenCalled();
        expect(JSON.parse(rcDeleteCiphertext.data.FullRecordJSON as string).AccessToken).toBe(SAMPLE_CIPHERTEXT);
        expect(rcUnrelatedNull.Save).not.toHaveBeenCalled();
    });

    it('paginates through multiple batches of MJ: Record Changes rows', async () => {
        const rcBatch1Row1 = makeMockRecord({
            ID: 'rc-p1-1',
            EntityID: ENTITY_ID,
            Type: 'Create',
            ChangesJSON: '',
            ChangesDescription: 'Record Created',
            FullRecordJSON: JSON.stringify({ ID: 'int-1', AccessToken: 'batch1-plain-1' }),
        });
        const rcBatch1Row2 = makeMockRecord({
            ID: 'rc-p1-2',
            EntityID: ENTITY_ID,
            Type: 'Create',
            ChangesJSON: '',
            ChangesDescription: 'Record Created',
            FullRecordJSON: JSON.stringify({ ID: 'int-2', AccessToken: 'batch1-plain-2' }),
        });
        const rcBatch2Row1 = makeMockRecord({
            ID: 'rc-p2-1',
            EntityID: ENTITY_ID,
            Type: 'Create',
            ChangesJSON: '',
            ChangesDescription: 'Record Created',
            FullRecordJSON: JSON.stringify({ ID: 'int-3', AccessToken: 'batch2-plain-1' }),
        });

        const rcStartRows: number[] = [];
        mockRunViewFn.mockImplementation(async (params: { EntityName: string; StartRow?: number; ResultType?: string }) => {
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
                const startRow = params.StartRow ?? 0;
                rcStartRows.push(startRow);
                if (startRow === 0) {
                    return { Success: true, Results: [rcBatch1Row1, rcBatch1Row2] };
                }
                if (startRow === 2) {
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
        expect(rcStartRows).toEqual([0, 2]);
        expect(rcBatch1Row1.Save).toHaveBeenCalledTimes(1);
        expect(rcBatch1Row2.Save).toHaveBeenCalledTimes(1);
        expect(rcBatch2Row1.Save).toHaveBeenCalledTimes(1);
        expect(JSON.parse(rcBatch2Row1.data.FullRecordJSON as string).AccessToken).toBe(ENCRYPTED_SENTINEL);
    });
});
