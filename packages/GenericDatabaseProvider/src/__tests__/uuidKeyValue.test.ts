import { describe, it, expect } from 'vitest';
import { BaseEntity, CompositeKey, EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';

type UUIDKeys = {
    ValidatedUUIDKeyValue(value: unknown, fieldName: string, entityName: string): string;
    Load(entity: BaseEntity, key: CompositeKey, relationships: string[] | null, user: UserInfo | null): Promise<Record<string, unknown> | null>;
    QuoteIdentifier(name: string): string;
};

const uuid = 'a1b2c3d4-e5f6-7890-abcd-ef1234567890';
const uuidKey = { Name: 'ID', CodeName: 'ID', NeedsQuotes: true, IsUniqueIdentifier: true } as EntityFieldInfo;

/** The methods under test, on a stand-in with the one dialect call they make. */
const provider = Object.create(GenericDatabaseProvider.prototype) as UUIDKeys;
provider.QuoteIdentifier = (name: string) => `[${name}]`;

describe('GenericDatabaseProvider UUID key values', () => {
    it.each([[uuid, uuid], [`  ${uuid} `, uuid], [`{${uuid}}`, uuid]])('accepts UUID key value case %#', (value, expected) => {
        expect(provider.ValidatedUUIDKeyValue(value, 'ID', 'Widgets')).toBe(expected);
    });

    it.each([[`${uuid}' AND '1'='1`], [`${uuid}x`], ['not-a-uuid'], [''], [null], [5]])('refuses UUID key value case %#', (value) => {
        expect(() => provider.ValidatedUUIDKeyValue(value, 'ID', 'Widgets')).toThrow(
            'Invalid UUID value provided for key field ID on entity Widgets'
        );
    });

    it('refuses a UUID key with text after it before Load builds any SQL', async () => {
        const entityInfo = { Name: 'Widgets', PrimaryKeys: [uuidKey], ExternalDataSourceID: null } as unknown as EntityInfo;
        const entity = { EntityInfo: entityInfo } as unknown as BaseEntity;
        const key = { KeyValuePairs: [{ FieldName: 'ID', Value: `${uuid}x` }] } as CompositeKey;
        await expect(provider.Load(entity, key, null, null)).rejects.toThrow('Invalid UUID value');
    });
});
