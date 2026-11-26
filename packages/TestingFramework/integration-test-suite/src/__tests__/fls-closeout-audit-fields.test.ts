/**
 * CO12's control read: the unrestricted writer must receive the full audit payload on a ViewID-only
 * read. The projection runs per row and resolves the entity a row is about from the row's own
 * EntityID; a row without one fails closed for any caller denied a field on ANY field-security-
 * enabled entity. A host that enables field security on some other entity gives the writer exactly
 * such a denial, so the columns the check selects must carry EntityID.
 */
import { describe, it, expect } from 'vitest';
import { RecordChangeFieldSecurityProjector } from '@memberjunction/core';
import type { EntityInfo, RecordChangeMetadataSource, UserInfo } from '@memberjunction/core';
import { AUDIT_READ_FIELDS } from '../checks/fls-closeout.checks';

const EMPLOYEES_ID = 'employees-entity-id';
const AGENTS_ID = 'agents-entity-id';

/** A mock entity: field security on or off, and the set of fields the caller may not read. */
function entity(id: string, name: string, fieldSecurity: boolean, denied: string[]): EntityInfo {
    return {
        ID: id,
        Name: name,
        FieldLevelSecurityApplies: fieldSecurity,
        GetDeniedReadFields: (_user: UserInfo) => new Set(denied.map(f => f.toLowerCase())),
    } as unknown as EntityInfo;
}

/** The writer of the fixture: nothing denied on Employees, every field denied on a host's FLS-enabled entity. */
const metadata: RecordChangeMetadataSource = {
    Entities: [
        entity(EMPLOYEES_ID, 'MJ: Employees', true, []),
        entity(AGENTS_ID, 'MJ: AI Agents', true, ['Name', 'Description']),
    ],
    EntityByID(id: string): EntityInfo | undefined {
        return this.Entities.find(e => e.ID === id);
    },
};
const writer = { ID: 'writer', Email: 'it-fls-writer@integration.test' } as unknown as UserInfo;

/** A full audit row on the fixture employee, narrowed to the columns the check selects. */
function selectedRow(): Record<string, unknown> {
    const full: Record<string, unknown> = {
        ID: 'rc-1',
        EntityID: EMPLOYEES_ID,
        ChangesJSON: JSON.stringify({ Email: { field: 'Email', oldValue: 'a@x', newValue: 'it-fls-co12@integration.test' } }),
        ChangesDescription: 'Changed Email',
        FullRecordJSON: JSON.stringify({ Email: 'it-fls-co12@integration.test' }),
    };
    const row: Record<string, unknown> = {};
    for (const field of AUDIT_READ_FIELDS) {
        row[field] = full[field];
    }
    return row;
}

describe('fls-closeout CO12/CO19 audit read columns', () => {
    it('select EntityID, so the projection can resolve the row\'s entity', () => {
        expect(AUDIT_READ_FIELDS).toContain('EntityID');
    });

    it('leave the writer the full payload when it is denied fields on another FLS-enabled entity', () => {
        const [projected] = new RecordChangeFieldSecurityProjector(metadata, writer).ProjectRows([selectedRow()]);

        expect(projected['ChangesJSON']).toContain('it-fls-co12@integration.test');
        expect(projected['FullRecordJSON']).toContain('it-fls-co12@integration.test');
        expect(projected['ChangesDescription']).toBe('Changed Email');
    });
});
