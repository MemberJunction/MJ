// Reflect.metadata polyfill required before importing ResolverBase (type-graphql decorators).
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { logErrorSpy } = vi.hoisted(() => ({ logErrorSpy: vi.fn() }));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: logErrorSpy,
    };
});

import { BaseEntity, EntityInfo, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { ResolverBase } from '../generic/ResolverBase.js';

interface OldValueEntry {
    Key: string;
    Value: string | number | boolean | null;
}

interface UpdateInput {
    OldValues___: OldValueEntry[];
    [key: string]: string | number | boolean | null | OldValueEntry[];
}

interface SavedErrorLogRecord {
    Code?: string;
    Message?: string;
    Status?: string;
    Category?: string;
    CreatedBy?: string;
}

class ConflictRedactionProbe extends ResolverBase {
    public async TestAndSet(entityObject: BaseEntity, input: UpdateInput, contextUser: UserInfo): Promise<void> {
        const clientNewValues: Record<string, string | number | boolean | null> = {};
        for (const [key, value] of Object.entries(input)) {
            if (key !== 'OldValues___' && !Array.isArray(value)) {
                clientNewValues[key] = value;
            }
        }
        await this.TestAndSetClientOldValuesToDBValues(input, clientNewValues, entityObject, contextUser);
    }
}

const ENTITY_ID = 'E0000000-0000-4000-8000-000000000099';
const RECORD_ID = '33333333-4444-5555-6666-777777777777';
const DB_SECRET = 'db-plaintext-secret-value';
const DB_TOKEN = 'db-plaintext-token-value';
const DB_API_KEY = 'db-plaintext-api-key-value';

const credentialEntityInfo = new EntityInfo({
    ID: ENTITY_ID,
    Name: 'Probe Credentials',
    BaseTable: 'ProbeCredential',
    BaseView: 'vwProbeCredentials',
    SchemaName: '__mj',
    Status: 'Active',
    EntityFields: [
        { ID: 'C-1', EntityID: ENTITY_ID, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false, AllowUpdateAPI: false, IsVirtual: false, Sequence: 1, Status: 'Active' },
        { ID: 'C-2', EntityID: ENTITY_ID, Name: 'Name', Type: 'nvarchar', IsPrimaryKey: false, AllowsNull: false, AllowUpdateAPI: true, IsVirtual: false, Sequence: 2, Status: 'Active' },
        { ID: 'C-3', EntityID: ENTITY_ID, Name: 'Secret', Type: 'nvarchar', IsPrimaryKey: false, AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false, Sequence: 3, Status: 'Active', Encrypt: true, AllowDecryptInAPI: false, SendEncryptedValue: false },
        { ID: 'C-4', EntityID: ENTITY_ID, Name: 'Token', Type: 'nvarchar', IsPrimaryKey: false, AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false, Sequence: 4, Status: 'Active', Encrypt: true, AllowDecryptInAPI: true, SendEncryptedValue: false },
        { ID: 'C-5', EntityID: ENTITY_ID, Name: 'API Key', CodeName: 'APIKey', Type: 'nvarchar', IsPrimaryKey: false, AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false, Sequence: 5, Status: 'Active', Encrypt: true, AllowDecryptInAPI: false, SendEncryptedValue: false },
    ],
});

function createLoadedCredential(errorLogSaves: SavedErrorLogRecord[]): { entity: BaseEntity; user: UserInfo } {
    const fakeProvider = {
        Entities: [credentialEntityInfo],
        GetEntityObject: async () => {
            const errEntity: SavedErrorLogRecord & { Save: () => Promise<boolean> } = {
                Save: async () => {
                    errorLogSaves.push({
                        Code: errEntity.Code,
                        Message: errEntity.Message,
                        Status: errEntity.Status,
                        Category: errEntity.Category,
                        CreatedBy: errEntity.CreatedBy,
                    });
                    return true;
                },
            };
            return errEntity;
        },
    } as unknown as IMetadataProvider;

    const entity = new BaseEntity(credentialEntityInfo, fakeProvider);
    entity.LoadFromData({
        ID: RECORD_ID,
        Name: 'DB Vendor Name',
        Secret: DB_SECRET,
        Token: DB_TOKEN,
        'API Key': DB_API_KEY,
    });
    const user = new UserInfo(null, { ID: 'u-1', Name: 'Probe', Email: 'probe@example.test', IsActive: true, UserRoles: [] });
    return { entity, user };
}

describe('ResolverBase save-conflict diagnostic redaction for encrypted fields', () => {
    const probe = new ConflictRedactionProbe();

    beforeEach(() => {
        logErrorSpy.mockReset();
    });

    it.each([
        {
            label: 'AllowDecryptInAPI: true (Token)',
            fieldName: 'Token',
            dbPlaintext: DB_TOKEN,
            clientOld: 'client-stale-token',
            clientNew: 'client-new-token',
        },
        {
            label: 'AllowDecryptInAPI: false (Secret)',
            fieldName: 'Secret',
            dbPlaintext: DB_SECRET,
            clientOld: 'client-stale-secret',
            clientNew: 'client-new-secret',
        },
    ])('redacts encrypted values from console.warn, LogError, and MJ: Error Logs for $label', async ({ fieldName, dbPlaintext, clientOld, clientNew }) => {
        const errorLogSaves: SavedErrorLogRecord[] = [];
        const { entity, user } = createLoadedCredential(errorLogSaves);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        try {
            await probe.TestAndSet(
                entity,
                {
                    ID: RECORD_ID,
                    [fieldName]: clientNew,
                    OldValues___: [
                        { Key: 'ID', Value: RECORD_ID },
                        { Key: fieldName, Value: clientOld },
                    ],
                },
                user
            );

            expect(warnSpy).toHaveBeenCalledTimes(1);
            expect(logErrorSpy).toHaveBeenCalledTimes(1);
            expect(errorLogSaves).toHaveLength(1);

            const warnOutput = warnSpy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
            const logErrorOutput = JSON.stringify(logErrorSpy.mock.calls[0][0]);
            const savedMessage = String(errorLogSaves[0].Message);

            for (const sink of [warnOutput, logErrorOutput, savedMessage]) {
                expect(sink).toContain(fieldName);
                expect(sink).toContain(ENCRYPTED_SENTINEL);
                for (const secret of [dbPlaintext, clientOld, clientNew]) {
                    expect(sink).not.toContain(secret);
                }
            }
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('redacts encrypted fields in dbDifferences and clientDifferences while preserving non-encrypted conflict values', async () => {
        const errorLogSaves: SavedErrorLogRecord[] = [];
        const { entity, user } = createLoadedCredential(errorLogSaves);
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

        try {
            await probe.TestAndSet(
                entity,
                {
                    ID: RECORD_ID,
                    Name: 'Client New Name',
                    Secret: 'client-stale-secret-unchanged',
                    Token: 'client-rotated-token',
                    OldValues___: [
                        { Key: 'ID', Value: RECORD_ID },
                        { Key: 'Name', Value: 'Client Stale Name' },
                        { Key: 'Secret', Value: 'client-stale-secret-unchanged' },
                        { Key: 'Token', Value: DB_TOKEN },
                        { Key: 'APIKey', Value: 'client-stale-api-key' },
                    ],
                },
                user
            );

            expect(warnSpy).toHaveBeenCalledTimes(1);
            expect(logErrorSpy).toHaveBeenCalledTimes(1);
            expect(errorLogSaves).toHaveLength(1);

            const warnOutput = warnSpy.mock.calls.map((args) => args.map(String).join(' ')).join('\n');
            const logErrorOutput = JSON.stringify(logErrorSpy.mock.calls[0][0]);
            const savedMessage = String(errorLogSaves[0].Message);

            for (const sink of [warnOutput, logErrorOutput, savedMessage]) {
                expect(sink).toContain('Name');
                expect(sink).toContain('Client Stale Name');
                expect(sink).toContain('Client New Name');
                expect(sink).toContain('DB Vendor Name');
                expect(sink).toContain('Secret');
                expect(sink).toContain('Token');
                expect(sink).toContain('APIKey');
                expect(sink).toContain(ENCRYPTED_SENTINEL);
                for (const secret of [
                    DB_SECRET,
                    DB_TOKEN,
                    DB_API_KEY,
                    'client-stale-secret-unchanged',
                    'client-rotated-token',
                    'client-stale-api-key',
                ]) {
                    expect(sink).not.toContain(secret);
                }
            }
        } finally {
            warnSpy.mockRestore();
        }
    });
});
