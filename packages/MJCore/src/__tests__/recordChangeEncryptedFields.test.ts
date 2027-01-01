import { describe, it, expect } from 'vitest';
import { ENCRYPTED_SENTINEL, ENCRYPTION_MARKER } from '@memberjunction/global';
import { EntityInfo, type EntityFieldInfo } from '../generic/entityInfo';
import {
    BuildEncryptedFieldMarkerMap,
    BuildMaskedRecordChangeDescription,
    BuildRecordChangeDescription,
    EncryptedFieldNamesIncludingInherited,
    EncryptedFieldsIncludingInherited,
    HasEncryptedFieldChangesEntry,
    IsStoredCiphertextValue,
    MaskEncryptedFieldsInChanges,
    MaskEncryptedFieldsInChangesWithCount,
    MaskEncryptedFieldsInRecordSnapshot,
    MaskEncryptedFieldsInRecordSnapshotWithCount,
    RecordChangeDescriptionMatches,
    SplitRecordChangeDescription,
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

describe('recordChangeEncryptedFields — masking counts, empty values, and entry shapes', () => {
    const entity = mockEntity('Vault', [mockField('ID', false), mockField('Secret', true), mockField('Label', false)]);

    it('leaves empty strings and nulls alone and reports nothing masked', () => {
        const changes = { Secret: { field: 'Secret', oldValue: '', newValue: null } };
        const result = MaskEncryptedFieldsInChangesWithCount(changes, entity);
        expect(result.MaskedCount).toBe(0);
        expect(result.Value.Secret).toEqual({ field: 'Secret', oldValue: '', newValue: null });

        const snapshot = MaskEncryptedFieldsInRecordSnapshotWithCount({ ID: '1', Secret: '' }, entity);
        expect(snapshot.MaskedCount).toBe(0);
        expect(snapshot.Value).toEqual({ ID: '1', Secret: '' });
    });

    it('masks only the non-empty side of an entry and counts each replaced value', () => {
        const result = MaskEncryptedFieldsInChangesWithCount({ Secret: { field: 'Secret', oldValue: '', newValue: 'v' } }, entity);
        expect(result.MaskedCount).toBe(1);
        expect(result.Value.Secret).toEqual({ field: 'Secret', oldValue: '', newValue: ENCRYPTED_SENTINEL });
    });

    it('replaces a plain-value entry whole instead of spreading its characters', () => {
        const result = MaskEncryptedFieldsInChangesWithCount({ Secret: 'abc', Label: 'x' }, entity);
        expect(result.MaskedCount).toBe(1);
        expect(result.Value).toEqual({ Secret: ENCRYPTED_SENTINEL, Label: 'x' });
    });

    it('keeps a null entry for an encrypted field without throwing', () => {
        expect(() => MaskEncryptedFieldsInChanges({ Secret: null, Label: { field: 'Label', oldValue: 'a', newValue: 'b' } }, entity)).not.toThrow();
        const result = MaskEncryptedFieldsInChangesWithCount({ Secret: null }, entity);
        expect(result).toEqual({ Value: { Secret: null }, MaskedCount: 0 });
    });

    it('reports whether ChangesJSON has an entry for an encrypted field', () => {
        expect(HasEncryptedFieldChangesEntry({ Secret: null }, entity)).toBe(true);
        expect(HasEncryptedFieldChangesEntry({ Other: { field: 'secret' } }, entity)).toBe(true);
        expect(HasEncryptedFieldChangesEntry({ Label: { field: 'Label' } }, entity)).toBe(false);
    });
});

describe('recordChangeEncryptedFields — additional field names with a real EntityInfo', () => {
    const ENTITY_ID = 'E6000000-0000-0000-0000-000000000001';
    function realEntity(): EntityInfo {
        return new EntityInfo({
            ID: ENTITY_ID, Name: 'Integrations', SchemaName: 'dbo', BaseTable: 'Integration', BaseView: 'vwIntegrations',
            Fields: [
                { ID: 'f-id', EntityID: ENTITY_ID, Sequence: 1, Name: 'ID', Entity: 'Integrations', Type: 'uniqueidentifier', IsPrimaryKey: true },
                { ID: 'f-token', EntityID: ENTITY_ID, Sequence: 2, Name: 'Access Token', Entity: 'Integrations', Type: 'nvarchar', Encrypt: false },
            ],
        });
    }

    it('treats explicitly named fields as encrypted though the metadata does not mark them', () => {
        const entity = realEntity();
        const additional = ['Access Token', 'AccessToken'];
        const markers = BuildEncryptedFieldMarkerMap(entity, () => undefined, additional, '$K$');
        const snapshot = MaskEncryptedFieldsInRecordSnapshotWithCount(
            { ID: '1', AccessToken: 'value', 'Access Token': '$K$key$iv$ct' },
            entity,
            { AdditionalEncryptedFieldNames: additional, MarkersByFieldLower: markers },
        );
        expect(snapshot.Value).toEqual({ ID: '1', AccessToken: ENCRYPTED_SENTINEL, 'Access Token': '$K$key$iv$ct' });
        expect(snapshot.MaskedCount).toBe(1);

        const changes = MaskEncryptedFieldsInChangesWithCount(
            { AccessToken: { field: 'AccessToken', oldValue: 'a', newValue: 'b' } },
            entity,
            { AdditionalEncryptedFieldNames: additional },
        );
        expect(changes.MaskedCount).toBe(2);
    });

    it('maps own encrypted fields to their key marker, else the default marker', () => {
        const entity = new EntityInfo({
            ID: ENTITY_ID, Name: 'Integrations', SchemaName: 'dbo', BaseTable: 'Integration', BaseView: 'vwIntegrations',
            Fields: [
                { ID: 'f-a', EntityID: ENTITY_ID, Sequence: 1, Name: 'A', Entity: 'Integrations', Type: 'nvarchar', Encrypt: true, EncryptionKeyID: 'k1' },
                { ID: 'f-b', EntityID: ENTITY_ID, Sequence: 2, Name: 'B', Entity: 'Integrations', Type: 'nvarchar', Encrypt: true },
            ],
        });
        const markers = BuildEncryptedFieldMarkerMap(entity, (id) => (id === 'k1' ? '$K1$' : undefined));
        expect(markers.get('a')).toBe('$K1$');
        expect(markers.get('b')).toBe(ENCRYPTION_MARKER);
    });
});

describe('recordChangeEncryptedFields — change descriptions', () => {
    it('follows the provider rules: empty values are absent and long values are cut at 200 characters', () => {
        const long = 'x'.repeat(250);
        const description = BuildRecordChangeDescription({
            A: { field: 'A', oldValue: false, newValue: true },
            B: { field: 'B', oldValue: '', newValue: 0 },
            C: { field: 'C', oldValue: 'old', newValue: long },
            D: 'plain value',
        });
        expect(description).toBe(`A set to true\nC changed from old to ${'x'.repeat(200)}...`);
    });

    it('keeps the impersonation suffix of the previous description when rebuilding', () => {
        const suffix = ' [Impersonated by ActorUserID=a, APIKeyID=k, Mode=Agent]';
        expect(SplitRecordChangeDescription(`A set to v${suffix}`)).toEqual({ Body: 'A set to v', Suffix: suffix });
        expect(BuildMaskedRecordChangeDescription({ A: { field: 'A', oldValue: null, newValue: ENCRYPTED_SENTINEL } }, `A set to v${suffix}`))
            .toBe(`A set to ${ENCRYPTED_SENTINEL}${suffix}`);
    });

    it('treats doubled quotes, line endings and the impersonation suffix as the same description', () => {
        const changes = { A: { field: 'A', oldValue: "it's", newValue: 'b' } };
        expect(RecordChangeDescriptionMatches("A changed from it''s to b [Impersonated by ActorUserID=a, APIKeyID=k, Mode=Agent]", changes)).toBe(true);
        expect(RecordChangeDescriptionMatches("A changed from it''s to b", changes)).toBe(true);
        const twoLines = { ...changes, C: { field: 'C', oldValue: null, newValue: 'd' } };
        expect(RecordChangeDescriptionMatches("A changed from it's to b\r\nC set to d", twoLines)).toBe(true);
        expect(RecordChangeDescriptionMatches('A changed from secret to b', changes)).toBe(false);
    });
});
