import { describe, it, expect } from 'vitest';
import { ENCRYPTED_SENTINEL } from '@memberjunction/global';
import { EntityFieldInfo, EntityInfo } from '../generic/entityInfo';
import { UserInfo } from '../generic/securityInfo';
import { ProjectEntityValuesForUser } from '../generic/entityValueFieldSecurity';
import { IsProtectedEncryptedField } from '../generic/protectedEncryptedFields';

/** A row somebody has opened up completely: every flag says "send the plaintext". */
const OPENED_UP = { Encrypt: true, EncryptionKeyID: 'key-1', AllowDecryptInAPI: true, SendEncryptedValue: true };

function field(entity: string | undefined, name: string, flags: Record<string, unknown> = OPENED_UP): EntityFieldInfo {
    return new EntityFieldInfo({ ID: `f-${name}`, Name: name, Entity: entity, Type: 'nvarchar', ...flags });
}

describe('protected encrypted fields', () => {
    it('matches names trimmed and ignoring case, and nothing else', () => {
        expect(IsProtectedEncryptedField('MJ: Credentials', 'Values')).toBe(true);
        expect(IsProtectedEncryptedField(' mj: credentials ', 'VALUES')).toBe(true);
        expect(IsProtectedEncryptedField('MJ: Credentials', 'Name')).toBe(false);
        expect(IsProtectedEncryptedField('Contacts', 'Values')).toBe(false);
        expect(IsProtectedEncryptedField(null, 'Values')).toBe(false);
        expect(IsProtectedEncryptedField('MJ: Credentials', undefined)).toBe(false);
    });

    it('locks the flags whatever the database row says', () => {
        const values = field('MJ: Credentials', 'Values');
        expect(values.AllowDecryptInAPI).toBe(false);
        expect(values.SendEncryptedValue).toBe(false);
        expect(values.Encrypt).toBe(true);
    });

    it('keeps encryption on when only the Encrypt flag was cleared', () => {
        expect(field('MJ: Credentials', 'Values', { ...OPENED_UP, Encrypt: false }).Encrypt).toBe(true);
    });

    it('does not switch encryption on for a field that has no key', () => {
        expect(field('MJ: MCP Servers', 'OAuthClientSecretEncrypted', { Encrypt: false, EncryptionKeyID: null }).Encrypt).toBe(false);
    });

    it('leaves every other field to its row', () => {
        const message = field('MJ: Signature Requests', 'Message');
        expect(message.AllowDecryptInAPI).toBe(true);
        expect(message.SendEncryptedValue).toBe(true);
    });

    it('locks a row that lacks the Entity column once its owning entity is known, and masks it on output', () => {
        const entity = new EntityInfo({
            ID: 'e-credentials', Name: 'MJ: Credentials', SchemaName: '__mj', BaseTable: 'Credential', BaseView: 'vwCredentials', Permissions: [],
            Fields: [
                { ID: 'f-id', EntityID: 'e-credentials', Sequence: 1, Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'f-values', EntityID: 'e-credentials', Sequence: 2, Name: 'Values', Type: 'nvarchar', ...OPENED_UP },
            ],
        });
        const user = new UserInfo(undefined, { ID: 'u-1', Name: 'Owner', Email: 'o@example.com', Type: 'Owner' });
        const projected = ProjectEntityValuesForUser({ Entities: [entity], EntityByID: () => entity } as never, entity, { ID: '1', Values: '{"apiKey":"sk"}' }, user);
        expect(projected).toEqual({ ID: '1', Values: ENCRYPTED_SENTINEL });
    });
});
