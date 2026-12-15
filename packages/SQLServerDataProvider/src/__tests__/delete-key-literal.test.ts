import { describe, it, expect, vi } from 'vitest';
vi.mock('mssql', async () => (await import('./helpers/mock-mssql')).createMockMssqlModule());
import { BaseEntity, EntityFieldInfo, EntityFieldTSType, UserInfo } from '@memberjunction/core';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

type DeleteSQLGenerator = {
    GetDeleteSQLWithDetails(entity: BaseEntity, user: UserInfo): { fullSQL: string; simpleSQL: string };
};

const USER = { ID: 'user-1' } as UserInfo;
const UUID_VALUE = '11111111-1111-1111-1111-111111111111';

/** A provider with the state the delete builder reads and nothing else. */
function createGenerator(): DeleteSQLGenerator {
    const generator = Object.create(SQLServerDataProvider.prototype);
    Object.defineProperty(generator, 'Entities', { value: [] });
    return generator as DeleteSQLGenerator;
}

function keyField(name: string, tsType: EntityFieldTSType): EntityFieldInfo {
    return { Name: name, CodeName: name, TSType: tsType, NeedsQuotes: tsType === EntityFieldTSType.String, UnicodePrefix: '' } as EntityFieldInfo;
}

/** An entity holding the key values given, with record change tracking off. */
function createEntity(fields: EntityFieldInfo[], values: unknown[]): BaseEntity {
    return {
        EntityInfo: { Name: 'Widgets', SchemaName: 'dbo', BaseTableCodeName: 'T', spDelete: 'spDeleteT', Fields: fields, TrackRecordChanges: false },
        PrimaryKey: { KeyValuePairs: fields.map((f, i) => ({ FieldName: f.Name, Value: values[i] })) },
    } as unknown as BaseEntity;
}

function deleteSql(fields: EntityFieldInfo[], values: unknown[]): string {
    return createGenerator().GetDeleteSQLWithDetails(createEntity(fields, values), USER).simpleSQL;
}

describe('SQLServerDataProvider delete key values', () => {
    it('renders a string key', () => {
        expect(deleteSql([keyField('ID', EntityFieldTSType.String)], [UUID_VALUE])).toBe(`EXEC [dbo].[spDeleteT] @ID='${UUID_VALUE}'`);
    });

    it('escapes a quote in a string key', () => {
        expect(deleteSql([keyField('ID', EntityFieldTSType.String)], ["O'Brien"])).toBe(`EXEC [dbo].[spDeleteT] @ID='O''Brien'`);
    });

    it('renders a numeric key as a number', () => {
        expect(deleteSql([keyField('ID', EntityFieldTSType.Number)], [5])).toBe('EXEC [dbo].[spDeleteT] @ID=5');
    });

    it('refuses a non-numeric value for a numeric key', () => {
        expect(() => deleteSql([keyField('ID', EntityFieldTSType.Number)], ['5 x'])).toThrow('Invalid non-numeric value provided for numeric field ID');
    });

    it('renders every field of a composite key', () => {
        const fields = [keyField('A', EntityFieldTSType.Number), keyField('B', EntityFieldTSType.String)];
        expect(deleteSql(fields, [1, "it's"])).toBe(`EXEC [dbo].[spDeleteT] @A=1, @B='it''s'`);
    });
});
