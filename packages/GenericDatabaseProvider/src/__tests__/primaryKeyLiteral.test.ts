import { describe, it, expect } from 'vitest';
import { BaseEntity, CompositeKey, EntityFieldInfo, EntityPermissionType, UserInfo } from '@memberjunction/core';
import { GenericDatabaseProvider } from '../GenericDatabaseProvider';

/**
 * Record keys are written into the Load and row-security statements through one renderer: a UUID key
 * must be a UUID, a text key is quoted and escaped, and a numeric key must be a number.
 */

type KeyHooks = {
    Load(entity: BaseEntity, key: CompositeKey, relationships: string[] | null, user: UserInfo | null): Promise<Record<string, unknown> | null>;
    CheckRecordRLS(entity: BaseEntity, user: UserInfo, type: EntityPermissionType): Promise<boolean>;
    QuoteIdentifier(name: string): string;
    QuoteSchemaAndView(schema: string, view: string): string;
    ExecuteSQL(sql: string): Promise<Record<string, unknown>[]>;
};

const UUID_VALUE = '38CB433E-F36B-1410-8DA0-00021F8B792E';
const numericKey = { Name: 'ID', CodeName: 'ID', NeedsQuotes: false, IsUniqueIdentifier: false } as EntityFieldInfo;
const textKey = { Name: 'Code', CodeName: 'Code', NeedsQuotes: true, IsUniqueIdentifier: false } as EntityFieldInfo;
const uuidKey = { Name: 'ID', CodeName: 'ID', NeedsQuotes: true, IsUniqueIdentifier: true } as EntityFieldInfo;

/** A provider stand-in that records the SQL it is asked to run. */
function stubProvider(statements: string[]): KeyHooks {
    const provider = Object.create(GenericDatabaseProvider.prototype) as KeyHooks;
    provider.QuoteIdentifier = (name: string) => `[${name}]`;
    provider.QuoteSchemaAndView = (schema: string, view: string) => `[${schema}].[${view}]`;
    provider.ExecuteSQL = async (sql: string) => {
        statements.push(sql);
        return [{ cnt: 1 }];
    };
    Object.assign(provider, { PostProcessRows: async () => [] });
    return provider;
}

/** Runs Load for one key value and returns the SQL it ran. */
async function loadSql(field: EntityFieldInfo, value: unknown): Promise<string[]> {
    const statements: string[] = [];
    const entity = { EntityInfo: { Name: 'Widgets', SchemaName: 'dbo', BaseView: 'vwWidgets', PrimaryKeys: [field] } } as unknown as BaseEntity;
    const key = { KeyValuePairs: [{ FieldName: field.Name, Value: value }] } as CompositeKey;
    await stubProvider(statements).Load(entity, key, null, null);
    return statements;
}

/** Runs the row-security check for one key value and returns the SQL it ran. */
async function rlsSql(field: EntityFieldInfo, value: unknown): Promise<string[]> {
    const statements: string[] = [];
    const entityInfo = {
        Name: 'Widgets',
        SchemaName: 'dbo',
        BaseView: 'vwWidgets',
        FieldByName: () => field,
        GetUserRowLevelSecurityWhereClause: () => 'OwnerID = 1',
    };
    const entity = { EntityInfo: entityInfo, PrimaryKeys: [{ Name: field.Name, Value: value }] } as unknown as BaseEntity;
    await stubProvider(statements).CheckRecordRLS(entity, {} as UserInfo, EntityPermissionType.Read);
    return statements;
}

describe('GenericDatabaseProvider.Load key rendering', () => {
    it('selects by a numeric key', async () => {
        expect(await loadSql(numericKey, 5)).toEqual(['SELECT * FROM [dbo].[vwWidgets] WHERE [ID]=5']);
    });

    it('refuses a non-numeric value for a numeric key before any SQL runs', async () => {
        await expect(loadSql(numericKey, '12abc')).rejects.toThrow('Invalid non-numeric value provided for numeric key field ID on entity Widgets');
    });

    it('selects by a UUID key, removing braces', async () => {
        expect(await loadSql(uuidKey, `{${UUID_VALUE}}`)).toEqual([`SELECT * FROM [dbo].[vwWidgets] WHERE [ID]='${UUID_VALUE}'`]);
    });

    it('refuses a value that is not a UUID for a UUID key before any SQL runs', async () => {
        await expect(loadSql(uuidKey, "O'Brien")).rejects.toThrow('Invalid UUID value provided for key field ID on entity Widgets');
    });

    it('quotes a text key and escapes an embedded quote', async () => {
        expect(await loadSql(textKey, "O'Brien")).toEqual(["SELECT * FROM [dbo].[vwWidgets] WHERE [Code]='O''Brien'"]);
    });
});

describe('GenericDatabaseProvider.CheckRecordRLS key rendering', () => {
    it('checks a numeric key', async () => {
        expect(await rlsSql(numericKey, 7)).toEqual(['SELECT COUNT(*) AS cnt FROM [dbo].[vwWidgets] WHERE [ID]=7 AND (OwnerID = 1)']);
    });

    it('refuses a non-numeric value for a numeric key before any SQL runs', async () => {
        await expect(rlsSql(numericKey, '7 x')).rejects.toThrow('Invalid non-numeric value provided for numeric key field ID on entity Widgets');
    });

    it('refuses a value that is not a UUID for a UUID key before any SQL runs', async () => {
        await expect(rlsSql(uuidKey, 'not-a-uuid')).rejects.toThrow('Invalid UUID value provided for key field ID on entity Widgets');
    });

    it('quotes a text key and escapes an embedded quote', async () => {
        expect(await rlsSql(textKey, "O'Brien")).toEqual(["SELECT COUNT(*) AS cnt FROM [dbo].[vwWidgets] WHERE [Code]='O''Brien' AND (OwnerID = 1)"]);
    });
});
