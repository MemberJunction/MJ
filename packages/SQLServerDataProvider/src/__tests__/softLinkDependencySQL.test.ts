import { describe, it, expect, vi } from 'vitest';
vi.mock('mssql', async () => (await import('./helpers/mock-mssql')).createMockMssqlModule());
import { CompositeKey, EntityInfo } from '@memberjunction/core';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

/**
 * `BuildSoftLinkDependencySQL` finds records that point at a record through an `EntityID`/`RecordID`
 * style column pair. The record key is written once as an escaped string, whatever the key type of
 * the entity holding the soft link.
 */

type SoftLinkBuilder = {
    BuildSoftLinkDependencySQL(entityName: string, compositeKey: CompositeKey): string;
};

const UUID_VALUE = '38CB433E-F36B-1410-8DA0-00021F8B792E';
const NOTES_ID = '22222222-2222-2222-2222-222222222222';
const SOFT_LINK = { Name: 'RecordID', EntityIDFieldName: 'EntityID' };

/** A metadata entity with only the members the builder reads. */
function holderEntity(keyNeedsQuotes: boolean): EntityInfo {
    const key = { Name: 'ID', NeedsQuotes: keyNeedsQuotes };
    return { Name: 'Notes', ID: NOTES_ID, SchemaName: '__mj', BaseView: 'vwNotes', PrimaryKeys: [key], FirstPrimaryKey: key, Fields: [SOFT_LINK] } as unknown as EntityInfo;
}

function softLinkSql(holder: EntityInfo, value: unknown): string {
    const builder = Object.create(SQLServerDataProvider.prototype);
    Object.defineProperty(builder, 'Entities', { value: [holder] });
    return (builder as SoftLinkBuilder).BuildSoftLinkDependencySQL('People', CompositeKey.FromKeyValuePair('ID', value)).replace(/\s+/g, ' ').trim();
}

describe('SQLServerDataProvider.BuildSoftLinkDependencySQL record key', () => {
    it('writes a UUID record key as a string', () => {
        expect(softLinkSql(holderEntity(true), UUID_VALUE)).toContain(`WHERE [EntityID] = '${NOTES_ID}' AND [RecordID] = '${UUID_VALUE}'`);
    });

    it('escapes a quote in the record key, whatever the holder key type', () => {
        for (const holderKeyNeedsQuotes of [true, false]) {
            expect(softLinkSql(holderEntity(holderKeyNeedsQuotes), "O'Brien").endsWith(`[RecordID] = 'O''Brien'`)).toBe(true);
        }
    });

    it('writes a numeric record key as a quoted string, since the column is nvarchar', () => {
        expect(softLinkSql(holderEntity(false), 42).endsWith(`[RecordID] = '42'`)).toBe(true);
    });
});
