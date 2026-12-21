import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { EntityInfo, UserInfo } from '@memberjunction/core';
import { ResolverBase } from '../generic/ResolverBase.js';

class StoredRowResolverProbe extends ResolverBase {
    public CheckMustLoadTruth(
        entityInfo: EntityInfo,
        oldValues: Array<{ Key: string; Value: string | number | null }>,
        user: UserInfo,
    ): boolean {
        return this.MustLoadTruthFromDatabase(
            entityInfo,
            { OldValues___: oldValues },
            false,
            false,
            user,
        );
    }
}

function makeNonTrackedEntity(id: string, name: string, baseTable: string, baseView: string): EntityInfo {
    return new EntityInfo({
        ID: id,
        Name: name,
        BaseTable: baseTable,
        BaseView: baseView,
        SchemaName: '__mj',
        TrackRecordChanges: false,
        AllowCreateAPI: true,
        AllowUpdateAPI: true,
        AllowDeleteAPI: true,
        EntityFields: [
            {
                ID: `${id}-pk`,
                EntityID: id,
                Name: 'ID',
                CodeName: 'ID',
                Type: 'uniqueidentifier',
                IsPrimaryKey: true,
                AllowsNull: false,
                Sequence: 1,
            },
            {
                ID: `${id}-col`,
                EntityID: id,
                Name: 'Label',
                CodeName: 'Label',
                Type: 'nvarchar',
                Length: 100,
                AllowsNull: true,
                AllowUpdateAPI: true,
                Sequence: 2,
            },
        ],
    });
}

describe('ResolverBase ENTITIES_THAT_ALWAYS_LOAD_STORED_ROW for query entities', () => {
    const probe = new StoredRowResolverProbe();
    const user = new UserInfo(null, {
        ID: 'u-query-truth-1',
        Name: 'Query Tester',
        Email: 'query-tester@example.com',
        IsActive: true,
        UserRoles: [],
    });
    const completeOldValues = [
        { Key: 'ID', Value: '11111111-1111-1111-1111-111111111111' },
        { Key: 'Label', Value: 'existing' },
    ];

    it('forces MustLoadTruthFromDatabase = true for MJ: Queries and MJ: Query Permissions even when TrackRecordChanges is false and complete OldValues___ are supplied', () => {
        // Control: ordinary non-tracked entity skips DB reload when complete OldValues___ are present
        const control = makeNonTrackedEntity('A1111111-1111-1111-1111-111111111111', 'Test Control Items', 'TestControlItem', 'vwTestControlItems');
        expect(probe.CheckMustLoadTruth(control, completeOldValues, user)).toBe(false);

        const queriesEntity = makeNonTrackedEntity('A2222222-2222-2222-2222-222222222222', 'MJ: Queries', 'Query', 'vwQueries');
        expect(probe.CheckMustLoadTruth(queriesEntity, completeOldValues, user)).toBe(true);

        const queryPermissionsEntity = makeNonTrackedEntity(
            'A3333333-3333-3333-3333-333333333333',
            'MJ: Query Permissions',
            'QueryPermission',
            'vwQueryPermissions',
        );
        expect(probe.CheckMustLoadTruth(queryPermissionsEntity, completeOldValues, user)).toBe(true);

        // Case- and whitespace-normalized lookup
        const queriesPadded = makeNonTrackedEntity('A4444444-4444-4444-4444-444444444444', '  mj: queries  ', 'Query', 'vwQueries');
        expect(probe.CheckMustLoadTruth(queriesPadded, completeOldValues, user)).toBe(true);
    });
});
