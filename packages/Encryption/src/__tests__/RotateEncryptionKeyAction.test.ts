import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ENCRYPTION_MARKER } from '@memberjunction/global';

const mocks = vi.hoisted(() => ({
    runView: vi.fn(),
    entityByName: vi.fn(),
    provider: {
        BeginTransaction: vi.fn(),
        CommitTransaction: vi.fn(),
        RollbackTransaction: vi.fn(),
    },
    engine: {
        Config: vi.fn(),
        ValidateKeyMaterial: vi.fn(),
        GetKeyMarker: vi.fn(),
        IsEncrypted: vi.fn(),
        Decrypt: vi.fn(),
        EncryptWithLookup: vi.fn(),
        ParseEncryptedValue: vi.fn(),
        GetRegisteredEncryptedStores: vi.fn(),
        GetVersionedEnvelopeWriteMode: vi.fn(),
        IsKeyAlgorithmAEAD: vi.fn(),
        ValidateHistoricalKeyAccess: vi.fn(),
        ClearCaches: vi.fn(),
        ClearAllCaches: vi.fn(),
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
        public static get Provider() {
            return mocks.provider;
        }
        public EntityByName = mocks.entityByName;
    },
    RunView: class {
        public static FromMetadataProvider() {
            return { RunView: mocks.runView };
        }
        public RunView = mocks.runView;
    },
    UserInfo: class {},
    DatabaseProviderBase: class {},
}));

vi.mock('@memberjunction/actions-base', () => ({
    ActionResultSimple: {},
    RunActionParams: class {},
    ActionParam: class {},
}));

vi.mock('../EncryptionEngine', () => ({
    EncryptionEngine: {
        Instance: mocks.engine,
    },
}));

import { RotateEncryptionKeyAction } from '../actions/RotateEncryptionKeyAction';

type RunParams = Parameters<RotateEncryptionKeyAction['Run']>[0];
type ContextUser = RunParams['ContextUser'];

type ViewParams = {
    EntityName: string;
    ExtraFilter?: string;
    StartRow?: number;
    MaxRows?: number;
    ResultType?: string;
};

type MockRecord = {
    Get(field: string): string | undefined;
    Set(field: string, value: string): void;
    Save: ReturnType<typeof vi.fn>;
    LatestResult?: { CompleteMessage: string };
};

type MockEncryptionKey = {
    KeyLookupValue: string;
    KeyVersion: string;
    Marker: string;
    Status: string;
    Save: ReturnType<typeof vi.fn>;
};

type MockField = {
    Entity: string;
    Name: string;
};

type MockViewResult = {
    Success: boolean;
    Results: Array<MockRecord | MockEncryptionKey | MockField>;
    ErrorMessage?: string;
};

const KEY_ID = '550e8400-e29b-41d4-a716-446655440000';
const TEST_ENTITY = 'Test: Records';
const OLD_KEY = 'OLD_KEY';

function makeRecord(fieldName: string, encryptedValue: string): MockRecord {
    const data: Record<string, string> = { [fieldName]: encryptedValue };
    return {
        Get(field: string): string | undefined {
            return data[field];
        },
        Set(field: string, value: string): void {
            data[field] = value;
        },
        Save: vi.fn().mockResolvedValue(true),
    };
}

function makeKey(marker: string = ENCRYPTION_MARKER): MockEncryptionKey {
    return {
        KeyLookupValue: OLD_KEY,
        KeyVersion: '1',
        Marker: marker,
        Status: 'Active',
        Save: vi.fn().mockResolvedValue(true),
    };
}

function makeField(name: string): MockField {
    return { Entity: TEST_ENTITY, Name: name };
}

function mockRotationViews(
    key: MockEncryptionKey,
    fields: MockField[],
    batchHandler: (params: ViewParams) => MockViewResult
): void {
    mocks.runView.mockImplementation(async (params: ViewParams) => {
        if (params.EntityName === 'MJ: Encryption Keys') {
            return { Success: true, Results: [key] };
        }
        if (params.EntityName === 'MJ: Entity Fields') {
            return { Success: true, Results: fields };
        }
        return batchHandler(params);
    });
}

function runRotation(
    action: RotateEncryptionKeyAction,
    params: RunParams['Params'],
    contextUser?: ContextUser
) {
    return action.Run({ Params: params, ContextUser: contextUser } as RunParams);
}

function expectKeyMetadataUnchanged(key: MockEncryptionKey): void {
    expect(key.KeyLookupValue).toBe(OLD_KEY);
    expect(key.KeyVersion).toBe('1');
    expect(key.Status).toBe('Active');
}

describe('RotateEncryptionKeyAction', () => {
    let action: RotateEncryptionKeyAction;

    beforeEach(() => {
        vi.resetAllMocks();
        action = new RotateEncryptionKeyAction();

        mocks.engine.Config.mockResolvedValue(undefined);
        mocks.engine.ValidateKeyMaterial.mockResolvedValue(undefined);
        mocks.engine.GetKeyMarker.mockReturnValue(ENCRYPTION_MARKER);
        mocks.engine.IsEncrypted.mockImplementation((value: string, marker?: string) =>
            value.startsWith(marker ?? ENCRYPTION_MARKER)
        );
        mocks.engine.Decrypt.mockResolvedValue('decrypted');
        mocks.engine.EncryptWithLookup.mockResolvedValue(`${ENCRYPTION_MARKER}re-encrypted`);
        mocks.engine.ParseEncryptedValue.mockReturnValue({
            marker: ENCRYPTION_MARKER,
            keyId: KEY_ID,
            algorithm: 'AES-256-GCM',
            iv: 'aXY=',
            ciphertext: 'Y3Q=',
            authTag: 'dGFn',
        });
        mocks.engine.GetRegisteredEncryptedStores.mockReturnValue([]);
        mocks.engine.GetVersionedEnvelopeWriteMode.mockReturnValue('always');
        mocks.engine.IsKeyAlgorithmAEAD.mockResolvedValue(true);
        mocks.engine.ValidateHistoricalKeyAccess.mockResolvedValue(undefined);
        mocks.engine.ClearCaches.mockResolvedValue(undefined);
        mocks.engine.ClearAllCaches.mockResolvedValue(undefined);

        mocks.provider.BeginTransaction.mockResolvedValue(undefined);
        mocks.provider.CommitTransaction.mockResolvedValue(undefined);
        mocks.provider.RollbackTransaction.mockResolvedValue(undefined);

        mocks.entityByName.mockImplementation(() => ({
            Fields: [{ Name: 'Payload' }, { Name: 'OtherPayload' }],
            PrimaryKeys: [{ Name: 'ID' }],
        }));
    });

    it('B-04 processes every record exactly once across three batches and terminates pagination', async () => {
        const key = makeKey();
        const records = Array.from({ length: 5 }, (_, index) =>
            makeRecord('Payload', `${ENCRYPTION_MARKER}record-${index}`)
        );
        const batches: Record<number, MockRecord[]> = {
            0: records.slice(0, 2),
            2: records.slice(2, 4),
            4: records.slice(4, 5),
        };
        const batchStartRows: number[] = [];

        mockRotationViews(key, [makeField('Payload')], (params) => {
            const startRow = params.StartRow ?? 0;
            batchStartRows.push(startRow);
            return { Success: true, Results: batches[startRow] ?? [] };
        });

        const result = await runRotation(action, [
            { Name: 'EncryptionKeyID', Value: KEY_ID },
            { Name: 'NewKeyLookupValue', Value: 'NEW_KEY' },
            { Name: 'BatchSize', Value: 2 },
            { Name: 'RecordsProcessed', Value: 0 },
        ]);

        expect(result.Success).toBe(true);
        expect(batchStartRows).toEqual([0, 2, 4]);
        for (const record of records) {
            expect(record.Save).toHaveBeenCalledTimes(1);
        }
        expect(result.Params?.find((param) => param.Name === 'RecordsProcessed')?.Value).toBe(5);
        expect(mocks.provider.BeginTransaction).toHaveBeenCalledTimes(1);
        expect(mocks.provider.CommitTransaction).toHaveBeenCalledTimes(1);
        expect(mocks.provider.RollbackTransaction).not.toHaveBeenCalled();
    });

    it('B-05 aborts when an entity is missing without updating key metadata', async () => {
        const key = makeKey();
        mockRotationViews(key, [makeField('Payload')], () => ({ Success: true, Results: [] }));
        mocks.entityByName.mockReturnValue(undefined);

        const result = await runRotation(action, [
            { Name: 'EncryptionKeyID', Value: KEY_ID },
            { Name: 'NewKeyLookupValue', Value: 'NEW_KEY' },
        ]);

        expect(result.ResultCode).toBe('ROTATION_FAILED');
        expect(result.Success).toBe(false);
        expectKeyMetadataUnchanged(key);
        expect(mocks.engine.ClearAllCaches).not.toHaveBeenCalled();
    });

    it('B-05 aborts when a batch query fails without updating key metadata', async () => {
        const key = makeKey();
        mockRotationViews(key, [makeField('Payload')], () => ({
            Success: false,
            Results: [],
            ErrorMessage: 'DB timeout',
        }));

        const result = await runRotation(action, [
            { Name: 'EncryptionKeyID', Value: KEY_ID },
            { Name: 'NewKeyLookupValue', Value: 'NEW_KEY' },
        ]);

        expect(result.Success).toBe(false);
        expectKeyMetadataUnchanged(key);
        expect(mocks.engine.ClearAllCaches).not.toHaveBeenCalled();
    });

    it('B-05 rolls back a failed batch and aborts before processing the next field', async () => {
        const key = makeKey();
        const firstRecord = makeRecord('Payload', `${ENCRYPTION_MARKER}first`);
        const secondRecord = makeRecord('OtherPayload', `${ENCRYPTION_MARKER}second`);
        const batchFilters: string[] = [];

        mockRotationViews(key, [makeField('Payload'), makeField('OtherPayload')], (params) => {
            const filter = params.ExtraFilter ?? '';
            batchFilters.push(filter);
            if (filter.startsWith('Payload IS NOT NULL')) {
                return { Success: true, Results: [firstRecord] };
            }
            return { Success: true, Results: [secondRecord] };
        });
        mocks.engine.Decrypt.mockRejectedValue(new Error('decrypt failed'));

        const result = await runRotation(action, [
            { Name: 'EncryptionKeyID', Value: KEY_ID },
            { Name: 'NewKeyLookupValue', Value: 'NEW_KEY' },
        ]);

        expect(result.Success).toBe(false);
        expect(mocks.provider.RollbackTransaction).toHaveBeenCalledTimes(1);
        expect(batchFilters).toHaveLength(1);
        expect(secondRecord.Save).not.toHaveBeenCalled();
        expectKeyMetadataUnchanged(key);
        expect(mocks.engine.ClearAllCaches).not.toHaveBeenCalled();
    });

    it('B-09 awaits ClearAllCaches after the final key save on successful rotation', async () => {
        const key = makeKey();
        const record = makeRecord('Payload', `${ENCRYPTION_MARKER}record`);
        mockRotationViews(key, [makeField('Payload')], () => ({ Success: true, Results: [record] }));

        const result = await runRotation(action, [
            { Name: 'EncryptionKeyID', Value: KEY_ID },
            { Name: 'NewKeyLookupValue', Value: 'NEW_KEY' },
        ]);

        expect(result.Success).toBe(true);
        expect(key.KeyLookupValue).toBe('NEW_KEY');
        expect(key.KeyVersion).toBe('2');
        expect(key.Status).toBe('Active');
        expect(key.Save).toHaveBeenCalledTimes(2);
        expect(mocks.engine.ClearAllCaches).toHaveBeenCalledTimes(1);
        expect(mocks.engine.ClearCaches).not.toHaveBeenCalled();

        const keySaveOrders = key.Save.mock.invocationCallOrder;
        const finalKeySaveOrder = keySaveOrders[keySaveOrders.length - 1];
        const clearAllCachesOrder = mocks.engine.ClearAllCaches.mock.invocationCallOrder[0];
        expect(clearAllCachesOrder).toBeGreaterThan(finalKeySaveOrder);
    });

    it('B-12 uses a custom key marker for filtering, detection, and decryption', async () => {
        const customMarker = '$CUSTOM$';
        const customCiphertext = `${customMarker}encrypted-value`;
        const key = makeKey(customMarker);
        const record = makeRecord('Payload', customCiphertext);
        const contextUser = { ID: '00000000-0000-0000-0000-000000000002', Name: 'Admin' } as ContextUser;
        const batchFilters: string[] = [];

        mockRotationViews(key, [makeField('Payload')], (params) => {
            batchFilters.push(params.ExtraFilter ?? '');
            return { Success: true, Results: [record] };
        });

        const result = await runRotation(action, [
            { Name: 'EncryptionKeyID', Value: KEY_ID },
            { Name: 'NewKeyLookupValue', Value: 'NEW_KEY' },
        ], contextUser);

        expect(result.Success).toBe(true);
        expect(batchFilters[0]).toContain("LIKE '$CUSTOM$%'");
        expect(mocks.engine.IsEncrypted).toHaveBeenCalledWith(customCiphertext, customMarker);
        expect(mocks.engine.Decrypt).toHaveBeenCalledWith(customCiphertext, contextUser, customMarker);
    });
});
