import { describe, it, expect } from 'vitest';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { EntityInfo } from '../generic/entityInfo';
import { MaskRecordChangePayload } from '../generic/recordChangePayloadMask';

const SECRETS_ID = 'E5000000-0000-0000-0000-000000000001';
const PLAIN_ID = 'E5000000-0000-0000-0000-000000000002';
const CLEAR = 'clear-marker-value';
const CIPHERTEXT = '$ENC$key-1$AES-256-GCM$iv$cipher$tag';

function field(entityID: string, name: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
    return { ID: `f-${name}`, EntityID: entityID, Name: name, Type: 'nvarchar', Length: -1, AllowsNull: true, Status: 'Active', ...extra };
}

function secretsEntity(): EntityInfo {
    return new EntityInfo({
        ID: SECRETS_ID, Name: 'Secrets', SchemaName: '__mj', BaseTable: 'Secret', BaseView: 'vwSecrets', Status: 'Active',
        EntityFields: [
            field(SECRETS_ID, 'Name'),
            field(SECRETS_ID, 'Values', { Encrypt: true, EncryptionKeyID: 'k', AllowDecryptInAPI: true }),
            field(SECRETS_ID, 'Token', { Encrypt: true, EncryptionKeyID: 'k' }),
        ],
    });
}

function plainEntity(): EntityInfo {
    return new EntityInfo({
        ID: PLAIN_ID, Name: 'Plain', SchemaName: '__mj', BaseTable: 'Plain', BaseView: 'vwPlain', Status: 'Active',
        EntityFields: [field(PLAIN_ID, 'Name')],
    });
}

const entities = [secretsEntity(), plainEntity()];
const byID = (id: string) => entities.find(e => e.ID === id);

function historyRow(entityID: string | undefined, changes: Record<string, unknown>, full: Record<string, unknown>): Record<string, unknown> {
    return {
        ID: 'rc-1',
        ...(entityID ? { EntityID: entityID } : {}),
        ChangesJSON: JSON.stringify(changes),
        FullRecordJSON: JSON.stringify(full),
        ChangesDescription: `Values changed from old-${CLEAR} to ${CLEAR}`,
    };
}

describe('MaskRecordChangePayload', () => {
    it('masks clear values of encrypted fields in every history column', () => {
        const row = historyRow(SECRETS_ID,
            { Values: { field: 'Values', oldValue: `old-${CLEAR}`, newValue: CLEAR }, Name: { field: 'Name', oldValue: 'a', newValue: 'b' } },
            { Name: 'b', Values: CLEAR, Token: CLEAR });

        const masked = MaskRecordChangePayload(row, byID);

        expect(JSON.stringify(masked)).not.toContain(CLEAR);
        expect(JSON.parse(masked.ChangesJSON as string)).toEqual({
            Values: { field: 'Values', oldValue: ENCRYPTED_SENTINEL, newValue: ENCRYPTED_SENTINEL },
            Name: { field: 'Name', oldValue: 'a', newValue: 'b' },
        });
        expect(JSON.parse(masked.FullRecordJSON as string)).toEqual({ Name: 'b', Values: ENCRYPTED_SENTINEL, Token: ENCRYPTED_SENTINEL });
        expect(masked.ChangesDescription).toBe(ENCRYPTED_SENTINEL);
    });

    it('keeps stored ciphertext only for a field that allows it in the API', () => {
        const row = historyRow(SECRETS_ID, {}, { Values: CIPHERTEXT, Token: CIPHERTEXT });

        const full = JSON.parse(MaskRecordChangePayload(row, byID).FullRecordJSON as string);

        expect(full).toEqual({ Values: CIPHERTEXT, Token: ENCRYPTED_SENTINEL });
    });

    it('masks an object value of an encrypted field in the record snapshot whole', () => {
        const row = historyRow(SECRETS_ID, {}, { Name: 'b', Token: { oldValue: null, secret: CLEAR } });

        const masked = MaskRecordChangePayload(row, byID);

        expect(String(masked['FullRecordJSON'])).not.toContain(CLEAR);
        expect(JSON.parse(String(masked['FullRecordJSON'])).Token).toBe(ENCRYPTED_SENTINEL);
    });

    it('leaves a row of an entity without encrypted fields as it is', () => {
        const row = historyRow(PLAIN_ID, { Name: { field: 'Name', oldValue: 'a', newValue: CLEAR } }, { Name: CLEAR });

        expect(MaskRecordChangePayload(row, byID)).toBe(row);
    });

    it('withholds the history columns of a row without EntityID', () => {
        const masked = MaskRecordChangePayload(historyRow(undefined, { Values: CLEAR }, { Values: CLEAR }), byID);

        expect(masked).toEqual({ ID: 'rc-1', ChangesJSON: '{}', FullRecordJSON: '{}', ChangesDescription: ENCRYPTED_SENTINEL });
    });

    it('gives the same result when run twice', () => {
        const once = MaskRecordChangePayload(historyRow(SECRETS_ID, { Values: { field: 'Values', oldValue: null, newValue: CLEAR } }, { Values: CLEAR }), byID);

        expect(MaskRecordChangePayload(once, byID)).toBe(once);
    });

    it('leaves a row without history columns as it is', () => {
        const row = { ID: 'rc-1', EntityID: SECRETS_ID };

        expect(MaskRecordChangePayload(row, byID)).toBe(row);
    });
});
