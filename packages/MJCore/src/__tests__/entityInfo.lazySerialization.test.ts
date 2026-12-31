import { describe, expect, it } from 'vitest';
import { EntityFieldInfo, EntityInfo } from '../generic/entityInfo';

function fieldRows(status: EntityFieldInfo['Status'], searchable: boolean) {
    return [
        { Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Status: 'Active' },
        { Name: 'Score', Type: 'float', IsVirtual: true, IsFloat: true, Status: status },
        { Name: 'Name', Type: 'nvarchar', IncludeInUserSearchAPI: searchable, Status: 'Active' },
    ];
}

describe('EntityInfo serialization before field access', () => {
    it.each([
        { status: 'Deprecated', searchable: true },
        { status: 'Disabled', searchable: false },
        { status: 'Active', searchable: true },
        { status: 'Active', searchable: false },
    ] as const)('preserves status $status and searchable $searchable across snapshots', ({ status, searchable }) => {
        const entity = new EntityInfo({ EntityFields: fieldRows(status, searchable) });
        const first = entity.toJSON();
        const second = JSON.stringify(entity);
        expect(entity.IsFieldsLoaded).toBe(false);

        const inactive = status !== 'Active';
        expect(entity.HasInactiveFields).toBe(inactive);
        expect(entity.HasSearchFields).toBe(searchable);
        expect(entity.IsFieldsLoaded).toBe(true);
        expect(first).toMatchObject({ HasInactiveFields: inactive, HasSearchFields: searchable });
        expect(JSON.stringify(first)).toBe(second);

        const restored = new EntityInfo(JSON.parse(second));
        expect(restored.IsFieldsLoaded).toBe(false);
        expect(restored.HasSearchFields).toBe(searchable);
        expect(restored.HasInactiveFields).toBe(inactive);
        expect(restored.HasIdField).toBe(true);
        expect(restored.VirtualCount).toBe(1);
        expect(restored.FloatCount).toBe(1);
        expect(restored.PrimaryKeys.map(field => field.Name)).toEqual(['ID']);
    });

    it.each([
        ["('NULL')", 'NULL'],
        ['(NULL)', null],
        ["('((1))')", '((1))'],
        ["(' A ')", ' A '],
        ["('Open')", 'Open'],
    ])('restores default %s and compact values equally before and after field access', (sql, expected) => {
        const entity = new EntityInfo({ EntityFields: [{
            Name: 'Status', Type: 'nvarchar', DefaultValue: sql,
            EntityFieldValues: [{ ID: 'value-id', EntityFieldID: 'field-id', Sequence: 2, Value: 'Open', Code: 'O' }],
        }] });
        const restore = (source: EntityInfo) => new EntityInfo(JSON.parse(JSON.stringify(source)));
        const lazy = restore(entity);
        expect(entity.IsFieldsLoaded).toBe(false);
        expect(entity.Fields[0].DefaultValue).toBe(expected);
        const eager = restore(entity);
        for (const state of [lazy, eager, restore(eager)]) {
            const field = state.Fields[0];
            expect(field.DefaultValue).toBe(expected);
            expect(field.EntityFieldValues[0]).toMatchObject({ Value: 'Open', Code: 'O', ID: null, Sequence: null });
        }
    });

    it('keeps deferred typed fields intact when the snapshot is written before reading them', () => {
        const fields = fieldRows('Disabled', true).map(field => new EntityFieldInfo(field));
        const entity = new EntityInfo({ EntityFields: fields });
        const snapshot = entity.toJSON();

        expect(entity.IsFieldsLoaded).toBe(false);
        expect(snapshot).toMatchObject({ HasSearchFields: true, HasInactiveFields: true });
        expect(entity.HasSearchFields).toBe(true);
        expect(entity.HasInactiveFields).toBe(true);
        expect(entity.Fields[1]).toBe(fields[1]);
        expect(JSON.stringify(entity)).toBe(JSON.stringify(snapshot));
    });

    it('recomputes both flags when rewriting a legacy snapshot before field access', () => {
        const entity = new EntityInfo({
            Fields: [null, ...fieldRows('Disabled', true)],
            HasSearchFields: false,
            HasInactiveFields: false,
        });
        expect(entity.toJSON()).toMatchObject({ HasSearchFields: true, HasInactiveFields: true });
        expect(entity.IsFieldsLoaded).toBe(false);
        expect(entity.HasSearchFields).toBe(true);
        expect(entity.HasInactiveFields).toBe(true);
    });

    it('isolates the deferred field row and its permission and value lists from snapshot edits', () => {
        const field = {
            Name: 'Status',
            Type: 'nvarchar',
            EntityFieldValues: [{ Value: 'Active', Code: 'A' }],
            EntityFieldPermissions: [{ RoleID: 'reader', ReadAccess: 'Deny' }],
        };
        const entity = new EntityInfo({ EntityFields: [field] });
        const snapshot = entity.toJSON().Fields as Array<typeof field>;
        snapshot[0].Name = 'Other';
        snapshot[0].EntityFieldValues[0].Code = 'B';
        snapshot[0].EntityFieldPermissions[0].ReadAccess = 'Allow';
        snapshot[0].EntityFieldPermissions.pop();

        expect(entity.IsFieldsLoaded).toBe(false);
        expect(entity.Fields[0].Name).toBe('Status');
        expect(entity.Fields[0].EntityFieldValues[0].Code).toBe('A');
        expect(entity.Fields[0].FieldPermissions[0].ReadAccess).toBe('Deny');
    });
});
