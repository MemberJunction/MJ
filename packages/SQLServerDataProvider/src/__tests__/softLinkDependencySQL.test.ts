import { describe, it, expect } from 'vitest';
import { CompositeKey, EntityInfo } from '@memberjunction/core';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

/**
 * `BuildSoftLinkDependencySQL` finds records that point at a record through an `EntityID`/`RecordID`
 * style column pair rather than a foreign key. It walks every entity in metadata, so the literals it
 * writes must not depend on the primary key type of whichever entity happens to hold a soft link.
 */

type SoftLinkBuilder = {
    BuildSoftLinkDependencySQL(entityName: string, compositeKey: CompositeKey): string;
};

type MockField = { Name: string; EntityIDFieldName?: string };

const UUID_KEY = '38CB433E-F36B-1410-8DA0-00021F8B792E';
const NOTES_ID = '22222222-2222-2222-2222-222222222222';
const AUDIT_ROWS_ID = '4A4A4A4A-4444-4444-4444-444444444444';
const SOFT_LINK: MockField = { Name: 'RecordID', EntityIDFieldName: 'EntityID' };

/** A metadata entity with only the members the builder reads. */
function mockEntity(name: string, id: string, keyNeedsQuotes: boolean, fields: MockField[]): EntityInfo {
    const key = { Name: 'ID', NeedsQuotes: keyNeedsQuotes };
    return {
        Name: name,
        ID: id,
        SchemaName: '__mj',
        BaseView: `vw${name}`,
        PrimaryKeys: [key],
        FirstPrimaryKey: key,
        Fields: fields,
    } as unknown as EntityInfo;
}

/** A provider with the metadata this builder reads and nothing else. */
function createBuilder(entities: EntityInfo[]): SoftLinkBuilder {
    const builder = Object.create(SQLServerDataProvider.prototype);
    Object.defineProperty(builder, 'Entities', { value: entities });
    return builder as SoftLinkBuilder;
}

/** Collapses the builder's indentation so assertions can match a clause on one line. */
function flatten(sql: string): string {
    return sql.replace(/\s+/g, ' ').trim();
}

describe('SQLServerDataProvider.BuildSoftLinkDependencySQL', () => {
    it('builds the query for a UUID key when metadata also holds integer-keyed entities', () => {
        const people = mockEntity('People', '11111111-1111-1111-1111-111111111111', true, [{ Name: 'ID' }]);
        const notes = mockEntity('Notes', NOTES_ID, true, [SOFT_LINK]);
        // Integer-keyed and holds no soft link: contributes nothing.
        const counters = mockEntity('Counters', '33333333-3333-3333-3333-333333333333', false, [{ Name: 'ID' }]);
        // Integer-keyed and holds a soft link: its own key type must not decide how the record key is written.
        // (How its discriminator is quoted is unchanged by this fix and is not asserted here.)
        const auditRows = mockEntity('AuditRows', AUDIT_ROWS_ID, false, [SOFT_LINK]);

        const sql = flatten(
            createBuilder([people, notes, counters, auditRows]).BuildSoftLinkDependencySQL('People', CompositeKey.FromKeyValuePair('ID', UUID_KEY)),
        );

        const branches = sql.split(' UNION ALL ');
        expect(branches).toHaveLength(2);
        expect(sql).not.toContain('vwCounters');
        expect(branches[0]).toContain(`FROM [__mj].[vwNotes] WHERE [EntityID] = '${NOTES_ID}' AND [RecordID] = '${UUID_KEY}'`);
        expect(branches[1]).toContain('FROM [__mj].[vwAuditRows] ');
        expect(branches[1].endsWith(`[RecordID] = '${UUID_KEY}'`)).toBe(true);
    });

    it('returns no SQL, without throwing, when no entity holds a soft link', () => {
        const counters = mockEntity('Counters', '33333333-3333-3333-3333-333333333333', false, [{ Name: 'ID' }]);
        expect(createBuilder([counters]).BuildSoftLinkDependencySQL('People', CompositeKey.FromKeyValuePair('ID', UUID_KEY))).toBe('');
    });

    it('writes an integer record key as a quoted string, since the payload column is nvarchar', () => {
        const notes = mockEntity('Notes', NOTES_ID, true, [SOFT_LINK]);
        const sql = flatten(createBuilder([notes]).BuildSoftLinkDependencySQL('Counters', CompositeKey.FromKeyValuePair('ID', 42)));
        expect(sql.endsWith(`[RecordID] = '42'`)).toBe(true);
    });

    it('keeps a hostile record key inside the string literal, whatever the holder key type', () => {
        for (const holderKeyNeedsQuotes of [true, false]) {
            const builder = createBuilder([mockEntity('Notes', NOTES_ID, holderKeyNeedsQuotes, [SOFT_LINK])]);

            const bare = flatten(builder.BuildSoftLinkDependencySQL('People', CompositeKey.FromKeyValuePair('ID', '1 OR 1=1')));
            expect(bare.endsWith(`[RecordID] = '1 OR 1=1'`)).toBe(true);

            const quoted = flatten(builder.BuildSoftLinkDependencySQL('People', CompositeKey.FromKeyValuePair('ID', "x' OR '1'='1")));
            expect(quoted.endsWith(`[RecordID] = 'x'' OR ''1''=''1'`)).toBe(true);
        }
    });
});
