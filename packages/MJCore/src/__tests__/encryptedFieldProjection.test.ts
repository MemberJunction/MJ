import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';
import { EntityInfo } from '../generic/entityInfo';
import { UserInfo } from '../generic/securityInfo';
import type { IMetadataProvider } from '../generic/interfaces';
import { Metadata } from '../generic/metadata';
import {
    HidesEncryptedFieldsFromAPI,
    IsEncryptedFieldHiddenFromAPI,
    ProjectEntityValueRowsForUser,
    ProjectEntityValuesForUser,
} from '../generic/entityValueFieldSecurity';

const ENTITY_ID = 'entity-encrypted-projection';
const SAMPLE_CIPHERTEXT = `${ENCRYPTION_MARKER}key-1$AES-256-GCM$ivdata$cipherdata$tagdata`;

function encryptedEntity(): EntityInfo {
    return new EntityInfo({
        ID: ENTITY_ID,
        Name: 'ServiceConnections',
        SchemaName: 'dbo',
        BaseTable: 'ServiceConnection',
        BaseView: 'vwServiceConnections',
        IncludeInAPI: true,
        EnableFieldLevelSecurity: false,
        Permissions: [],
        Fields: [
            {
                ID: 'f-id',
                EntityID: ENTITY_ID,
                Sequence: 1,
                Name: 'ID',
                Entity: 'ServiceConnections',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
            },
            {
                ID: 'f-name',
                EntityID: ENTITY_ID,
                Sequence: 2,
                Name: 'Name',
                Entity: 'ServiceConnections',
                Type: 'nvarchar',
            },
            {
                ID: 'f-secret',
                EntityID: ENTITY_ID,
                Sequence: 3,
                Name: 'SecretValue',
                Entity: 'ServiceConnections',
                Type: 'nvarchar',
                AllowsNull: true,
                Encrypt: true,
                EncryptionKeyID: 'key-1',
                AllowDecryptInAPI: false,
                SendEncryptedValue: false,
            },
            {
                ID: 'f-cipher',
                EntityID: ENTITY_ID,
                Sequence: 4,
                Name: 'Cipher Value',
                CodeName: 'CipherValue',
                Entity: 'ServiceConnections',
                Type: 'nvarchar',
                AllowsNull: true,
                Encrypt: true,
                EncryptionKeyID: 'key-1',
                AllowDecryptInAPI: false,
                SendEncryptedValue: true,
            },
            {
                ID: 'f-readable',
                EntityID: ENTITY_ID,
                Sequence: 5,
                Name: 'ReadableSecret',
                Entity: 'ServiceConnections',
                Type: 'nvarchar',
                AllowsNull: true,
                Encrypt: true,
                EncryptionKeyID: 'key-1',
                AllowDecryptInAPI: true,
                SendEncryptedValue: false,
            },
        ],
    });
}

function makeUser(): UserInfo {
    const u = new UserInfo();
    u.ID = 'user-1';
    u.Name = 'Test User';
    u.Email = 'user-1@example.com';
    u.IsActive = true;
    return u;
}

describe('ProjectEntityValueRowsForUser encrypted-field masking', () => {
    const entity = encryptedEntity();
    const user = makeUser();
    const provider = {
        Entities: [entity],
        EntityByID: (id: string) => (id === ENTITY_ID ? entity : undefined),
    };

    it('masks plaintext and ciphertext to ENCRYPTED_SENTINEL when AllowDecryptInAPI=false and SendEncryptedValue=false, even with FLS disabled', () => {
        const plainRow = Object.freeze({
            ID: 'row-1',
            Name: 'Primary',
            SecretValue: 'sample-plain-secret',
            CipherValue: null,
            ReadableSecret: 'readable-plain',
        });
        const cipherRow = Object.freeze({
            ID: 'row-2',
            Name: 'Secondary',
            SecretValue: SAMPLE_CIPHERTEXT,
            CipherValue: null,
            ReadableSecret: 'readable-plain-2',
        });

        const projected = ProjectEntityValueRowsForUser(provider, entity, [plainRow, cipherRow], user)!;

        expect(projected).not.toBeNull();
        expect(projected[0].SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(projected[1].SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(projected[0].Name).toBe('Primary');
        expect(projected[0].ReadableSecret).toBe('readable-plain');
        expect(plainRow.SecretValue).toBe('sample-plain-secret');
        expect(cipherRow.SecretValue).toBe(SAMPLE_CIPHERTEXT);
    });

    it('keeps ciphertext intact when AllowDecryptInAPI=false and SendEncryptedValue=true, while masking plaintext to ENCRYPTED_SENTINEL', () => {
        const rows = [
            Object.freeze({
                ID: 'row-1',
                Name: 'CipherOk',
                SecretValue: null,
                CipherValue: SAMPLE_CIPHERTEXT,
                ReadableSecret: null,
            }),
            Object.freeze({
                ID: 'row-2',
                Name: 'PlainLeaked',
                SecretValue: null,
                CipherValue: 'unencrypted-sample-value',
                ReadableSecret: null,
            }),
        ];

        const projected = ProjectEntityValueRowsForUser(provider, entity, rows, user)!;

        expect(projected[0]).toBe(rows[0]);
        expect(projected[0].CipherValue).toBe(SAMPLE_CIPHERTEXT);
        expect(projected[1]).not.toBe(rows[1]);
        expect(projected[1].CipherValue).toBe(ENCRYPTED_SENTINEL);
        expect(rows[1].CipherValue).toBe('unencrypted-sample-value');
    });

    it('passes AllowDecryptInAPI=true values through untouched', () => {
        const row = {
            ID: 'row-1',
            Name: 'Allowed',
            SecretValue: null,
            CipherValue: null,
            ReadableSecret: 'allowed-plain-value',
        };
        const out = ProjectEntityValuesForUser(provider, entity, row, user);

        expect(out).toBe(row);
        expect(out?.ReadableSecret).toBe('allowed-plain-value');
    });

    it('passes null, undefined, empty string, and already-sentinel values through untouched and preserves original array reference', () => {
        const rows = [
            { ID: 'row-1', SecretValue: null, CipherValue: undefined, ReadableSecret: 'ok' },
            { ID: 'row-2', SecretValue: '', CipherValue: '', ReadableSecret: 'ok' },
            { ID: 'row-3', SecretValue: ENCRYPTED_SENTINEL, CipherValue: SAMPLE_CIPHERTEXT, ReadableSecret: 'ok' },
        ];

        const projected = ProjectEntityValueRowsForUser(provider, entity, rows, user);

        expect(projected).toBe(rows);
        expect(projected?.[0].SecretValue).toBeNull();
        expect(projected?.[0].CipherValue).toBeUndefined();
        expect(projected?.[1].SecretValue).toBe('');
        expect(projected?.[1].CipherValue).toBe('');
        expect(projected?.[2].SecretValue).toBe(ENCRYPTED_SENTINEL);
    });

    it('matches encrypted fields by Name or CodeName case-insensitively', () => {
        const row = {
            ID: 'row-1',
            secretvalue: 'lowercase-secret',
            'cipher value': 'plain-by-name',
            CIPHERVALUE: 'plain-by-codename',
        };

        const out = ProjectEntityValuesForUser(provider, entity, row, user)!;

        expect(out.secretvalue).toBe(ENCRYPTED_SENTINEL);
        expect(out['cipher value']).toBe(ENCRYPTED_SENTINEL);
        expect(out.CIPHERVALUE).toBe(ENCRYPTED_SENTINEL);
    });

    it('masks an encrypted field of an IS-A parent entity', () => {
        const childID = 'entity-encrypted-projection-child';
        const child = new EntityInfo({
            ID: childID,
            Name: 'ServiceConnectionDetails',
            SchemaName: 'dbo',
            BaseTable: 'ServiceConnectionDetail',
            BaseView: 'vwServiceConnectionDetails',
            ParentID: ENTITY_ID,
            IncludeInAPI: true,
            EnableFieldLevelSecurity: false,
            Permissions: [],
            Fields: [
                { ID: 'c-id', EntityID: childID, Sequence: 1, Name: 'ID', Entity: 'ServiceConnectionDetails', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'c-note', EntityID: childID, Sequence: 2, Name: 'Note', Entity: 'ServiceConnectionDetails', Type: 'nvarchar' },
            ],
        });
        // The parent chain normally comes from the global metadata; pin it to the parent here.
        Object.defineProperty(child, 'ParentChain', { value: [entity] });

        const out = ProjectEntityValuesForUser(provider, child, { ID: 'row-1', Note: 'note', SecretValue: 'sample-plain-secret' }, user)!;

        expect(out.SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(out.Note).toBe('note');
    });
});

describe('ProjectEntityValuesForUser on MJ: Record Changes', () => {
    const RC_ID = 'entity-record-changes';
    const target = encryptedEntity();
    const recordChanges = new EntityInfo({
        ID: RC_ID,
        Name: 'MJ: Record Changes',
        SchemaName: '__mj',
        BaseTable: 'RecordChange',
        BaseView: 'vwRecordChanges',
        IncludeInAPI: true,
        Permissions: [],
        Fields: [
            { ID: 'rc-id', EntityID: RC_ID, Sequence: 1, Name: 'ID', Entity: 'MJ: Record Changes', Type: 'uniqueidentifier', IsPrimaryKey: true },
            { ID: 'rc-entity', EntityID: RC_ID, Sequence: 2, Name: 'EntityID', Entity: 'MJ: Record Changes', Type: 'uniqueidentifier' },
            { ID: 'rc-full', EntityID: RC_ID, Sequence: 3, Name: 'FullRecordJSON', Entity: 'MJ: Record Changes', Type: 'nvarchar', AllowsNull: true },
        ],
    });
    const provider = {
        Entities: [target, recordChanges],
        EntityByID: (id: string) => [target, recordChanges].find((e) => e.ID === id),
    };

    it('masks the stored value of a restricted encrypted field in the change payload', () => {
        const row = Object.freeze({
            ID: 'rc-1',
            EntityID: ENTITY_ID,
            FullRecordJSON: JSON.stringify({ ID: 'row-1', Name: 'Primary', SecretValue: 'sample-plain-secret' }),
        });

        const out = ProjectEntityValuesForUser(provider, recordChanges, row, makeUser())!;

        const payload = JSON.parse(out.FullRecordJSON);
        expect(payload.SecretValue).toBe(ENCRYPTED_SENTINEL);
        expect(payload.Name).toBe('Primary');
        expect(JSON.parse(row.FullRecordJSON).SecretValue).toBe('sample-plain-secret');
    });
});

describe('HidesEncryptedFieldsFromAPI / IsEncryptedFieldHiddenFromAPI', () => {
    const parent = encryptedEntity();
    const child = new EntityInfo({
        ID: 'entity-child', ParentID: ENTITY_ID, Name: 'Special Connections', SchemaName: 'dbo', BaseTable: 'SpecialConnection',
        BaseView: 'vwSpecialConnections', Permissions: [],
        Fields: [{ ID: 'f-child-id', EntityID: 'entity-child', Sequence: 1, Name: 'ID', Entity: 'Special Connections', Type: 'uniqueidentifier', IsPrimaryKey: true }],
    });
    let previous: IMetadataProvider;
    beforeEach(() => {
        previous = Metadata.Provider;
        const provider: Partial<IMetadataProvider> = {
            Entities: [parent, child],
            EntityByID: (id: string) => [parent, child].find((e) => e.ID === id),
        };
        Metadata.Provider = provider as IMetadataProvider;
    });
    afterEach(() => {
        Metadata.Provider = previous;
    });

    it('finds a hidden field on the entity itself, by Name or CodeName, ignoring case', () => {
        expect(HidesEncryptedFieldsFromAPI(parent)).toBe(true);
        for (const name of ['SecretValue', ' secretvalue ', 'Cipher Value', 'CipherValue']) {
            expect(IsEncryptedFieldHiddenFromAPI(parent, name), name).toBe(true);
        }
    });

    it('finds a hidden field an IS-A child inherits', () => {
        expect(HidesEncryptedFieldsFromAPI(child)).toBe(true);
        expect(IsEncryptedFieldHiddenFromAPI(child, 'SecretValue')).toBe(true);
        expect(IsEncryptedFieldHiddenFromAPI(child, 'ID')).toBe(false);
    });

    it('leaves alone a field the API may decrypt, a plain field and a missing entity', () => {
        expect(IsEncryptedFieldHiddenFromAPI(parent, 'ReadableSecret')).toBe(false);
        expect(IsEncryptedFieldHiddenFromAPI(parent, 'Name')).toBe(false);
        const readable = encryptedEntity();
        readable.Fields.forEach((f) => (f.AllowDecryptInAPI = true));
        expect(HidesEncryptedFieldsFromAPI(readable)).toBe(false);
        expect(HidesEncryptedFieldsFromAPI(undefined)).toBe(false);
        expect(IsEncryptedFieldHiddenFromAPI(undefined, 'Name')).toBe(false);
    });
});
