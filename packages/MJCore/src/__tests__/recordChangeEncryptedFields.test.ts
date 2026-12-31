import { describe, it, expect } from 'vitest';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';
import type { EntityFieldInfo, EntityInfo } from '../generic/entityInfo';
import {
    EncryptedFieldNamesIncludingInherited,
    EncryptedFieldsIncludingInherited,
    IsStoredCiphertextValue,
    MaskEncryptedFieldsInChanges,
    MaskEncryptedFieldsInRecordSnapshot,
} from '../generic/recordChangeEncryptedFields';

function mockField(name: string, encrypt: boolean, codeName?: string): EntityFieldInfo {
    return {
        Name: name,
        CodeName: codeName ?? name,
        Encrypt: encrypt,
    } as EntityFieldInfo;
}

function mockEntity(name: string, fields: EntityFieldInfo[], parentChain: EntityInfo[] = []): EntityInfo {
    return {
        Name: name,
        Fields: fields,
        EncryptedFields: fields.filter((f) => f.Encrypt),
        ParentChain: parentChain,
    } as EntityInfo;
}

describe('recordChangeEncryptedFields', () => {
    const parentEntity = mockEntity('ParentAccount', [
        mockField('ID', false),
        mockField('API Secret', true, 'APISecret'),
    ]);
    const childEntity = mockEntity(
        'ChildIntegration',
        [
            mockField('ID', false),
            // Virtual IS-A field emitted by CodeGen with Encrypt = false
            mockField('API Secret', false, 'APISecret'),
            mockField('WebhookToken', true),
        ],
        [parentEntity],
    );

    it('collects own and IS-A inherited encrypted fields and code names', () => {
        const fields = EncryptedFieldsIncludingInherited(childEntity);
        expect(fields.map((f) => f.Name)).toEqual(['WebhookToken', 'API Secret']);

        const names = EncryptedFieldNamesIncludingInherited(childEntity);
        expect(names.has('webhooktoken')).toBe(true);
        expect(names.has('api secret')).toBe(true);
        expect(names.has('apisecret')).toBe(true);
    });

    it('recognizes default $ENC$ and custom key markers while rejecting sentinel and plaintext', () => {
        expect(IsStoredCiphertextValue(`${ENCRYPTION_MARKER}key1$iv$ct`)).toBe(true);
        expect(IsStoredCiphertextValue('$CUSTOM$key1$iv$ct', ['$CUSTOM$'])).toBe(true);
        expect(IsStoredCiphertextValue('$CUSTOM$key1$iv$ct')).toBe(false);
        expect(IsStoredCiphertextValue(ENCRYPTED_SENTINEL)).toBe(false);
        expect(IsStoredCiphertextValue('plaintext-secret')).toBe(false);
        expect(IsStoredCiphertextValue(null)).toBe(false);
    });

    it('masks inherited and own plaintext fields while preserving ciphertext, custom markers, sentinel, and nulls', () => {
        const markers = new Map<string, string>([['apisecret', '$CUST$']]);
        const snapshot = {
            ID: '123',
            APISecret: '$CUST$key1$abc',
            'API Secret': 'raw-parent-secret',
            WebhookToken: 'raw-child-secret',
            EmptyField: '',
        };
        const masked = MaskEncryptedFieldsInRecordSnapshot(snapshot, childEntity, markers);
        expect(masked).toEqual({
            ID: '123',
            APISecret: '$CUST$key1$abc',
            'API Secret': ENCRYPTED_SENTINEL,
            WebhookToken: ENCRYPTED_SENTINEL,
            EmptyField: '',
        });
    });

    it('masks ChangesJSON entries for own and inherited encrypted fields', () => {
        const changes = {
            'API Secret': { field: 'API Secret', oldValue: 'old-secret', newValue: 'new-secret' },
            Name: { field: 'Name', oldValue: 'A', newValue: 'B' },
        };
        const masked = MaskEncryptedFieldsInChanges(changes, childEntity);
        expect(masked['API Secret']).toEqual({
            field: 'API Secret',
            oldValue: ENCRYPTED_SENTINEL,
            newValue: ENCRYPTED_SENTINEL,
        });
        expect(masked.Name).toEqual({ field: 'Name', oldValue: 'A', newValue: 'B' });
    });
});
