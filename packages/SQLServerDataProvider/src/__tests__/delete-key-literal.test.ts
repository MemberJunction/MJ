import { describe, it, expect, vi } from 'vitest';
vi.mock('mssql', async () => (await import('./helpers/mock-mssql')).createMockMssqlModule());
import { BaseEntity, EntityFieldInfo, EntityFieldTSType, EntityInfo, UserInfo } from '@memberjunction/core';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

type DeleteSQLGenerator = {
    GetDeleteSQLWithDetails(entity: BaseEntity, user: UserInfo): { fullSQL: string; simpleSQL: string };
    GetLogRecordChangeSQL(
        newData: unknown,
        oldData: unknown,
        entityName: string,
        recordID: unknown,
        entityInfo: EntityInfo,
        type: 'Create' | 'Update' | 'Delete',
        user: UserInfo,
        wrapRecordIdInQuotes: boolean,
    ): string | null;
};

const USER = { ID: 'user-1' } as UserInfo;
const UUID_VALUE = '11111111-1111-1111-1111-111111111111';

/** A provider with the state the delete builders read and nothing else. */
function createGenerator(): DeleteSQLGenerator {
    const generator = Object.create(SQLServerDataProvider.prototype);
    Object.defineProperty(generator, 'Entities', { value: [] });
    Object.defineProperty(generator, 'MJCoreSchemaName', { value: '__mj' });
    generator.getAllEntityColumnsSQL = () => 'ID uniqueidentifier';
    generator.BuildRecordChangePayload = () => ({
        type: 'Delete',
        userID: USER.ID,
        changesJSON: '{}',
        changesDescription: 'deleted',
        fullRecordJSON: '{}',
    });
    return generator as DeleteSQLGenerator;
}

function keyField(name: string, tsType: EntityFieldTSType): EntityFieldInfo {
    return { Name: name, CodeName: name, TSType: tsType, NeedsQuotes: tsType === EntityFieldTSType.String, UnicodePrefix: '', SQLFullType: 'uniqueidentifier' } as EntityFieldInfo;
}

/** An entity holding the key values given. */
function createEntity(fields: EntityFieldInfo[], values: unknown[], trackRecordChanges = false): BaseEntity {
    const pairs = fields.map((f, i) => ({ FieldName: f.Name, Value: values[i] }));
    return {
        EntityInfo: { Name: 'Widgets', SchemaName: 'dbo', BaseTableCodeName: 'T', spDelete: 'spDeleteT', Fields: fields, TrackRecordChanges: trackRecordChanges },
        PrimaryKey: {
            KeyValuePairs: pairs,
            ToConcatenatedString: () => pairs.map((p) => `${p.FieldName}|${p.Value}`).join('||'),
        },
        PrimaryKeys: fields.map((f) => ({ Name: f.Name, CodeName: f.CodeName, EntityFieldInfo: f })),
        GetAll: () => ({}),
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

    it('escapes a quote in the key of the record change statement', () => {
        const entity = createEntity([keyField('ID', EntityFieldTSType.String)], [`${UUID_VALUE}'x`], true);
        const { fullSQL } = createGenerator().GetDeleteSQLWithDetails(entity, USER);
        expect(fullSQL).toContain(`@ID='${UUID_VALUE}''x'`);
        expect(fullSQL).toContain(`@RecordID='ID|${UUID_VALUE}''x'`);
    });
});

describe('SQLServerDataProvider record change key', () => {
    const entityInfo = {} as EntityInfo;

    it('escapes a quote in a quoted record ID', () => {
        const sql = createGenerator().GetLogRecordChangeSQL(null, {}, 'Widgets', `ID|it's`, entityInfo, 'Delete', USER, true);
        expect(sql).toContain(`@RecordID='ID|it''s'`);
    });

    it('leaves a plain record ID unchanged', () => {
        const sql = createGenerator().GetLogRecordChangeSQL(null, {}, 'Widgets', `ID|${UUID_VALUE}`, entityInfo, 'Delete', USER, true);
        expect(sql).toContain(`@RecordID='ID|${UUID_VALUE}'`);
    });
});
