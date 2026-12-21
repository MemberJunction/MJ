/**
 * PostgreSQLDataProvider delete SQL: the snapshot its delete Record Change carries.
 */
import { describe, it, expect } from 'vitest';
import { PostgreSQLDataProvider } from '../PostgreSQLDataProvider.js';
import type { BaseEntity, UserInfo } from '@memberjunction/core';

type DeleteHost = {
    GenerateDeleteSQL(entity: BaseEntity, user: UserInfo): { fullSQL: string; simpleSQL?: string };
    RecordChangeDeleteSnapshot?: (entity: BaseEntity, values: Record<string, unknown>) => Record<string, unknown>;
};

/** A provider whose Record Change payload builder records the snapshot it is handed. */
function makeHost(): { host: DeleteHost; snapshots: unknown[] } {
    const snapshots: unknown[] = [];
    const host = Object.create(PostgreSQLDataProvider.prototype) as Record<string, unknown>;
    host.ShouldTrackRecordChanges = () => true;
    host.buildRecordIDFromEntity = () => 'ID|42';
    host.BuildRecordChangePayload = (_newData: unknown, oldData: unknown) => {
        snapshots.push(oldData);
        return { entityID: 'e-1', recordID: 'ID|42', userID: 'u-1', source: null, fullRecordJSON: '{}', restoredFromID: null, restoreReason: null };
    };
    return { host: host as unknown as DeleteHost, snapshots };
}

const entity = {
    EntityInfo: { Name: 'Widgets', SchemaName: 'app', ClassName: 'Widgets', BaseTableCodeName: 'Widget', PrimaryKeys: [{ Name: 'ID' }], TrackRecordChanges: true },
    Get: () => 42,
    GetAll: (oldValues?: boolean) => (oldValues ? { ID: 42, Name: 'old' } : { ID: 42, Name: 'edited' }),
    RestoreContext: null,
} as unknown as BaseEntity;
const user = { ID: 'u-1' } as UserInfo;

describe('PostgreSQLDataProvider delete Record Change snapshot', () => {
    it('without a captured snapshot, the delete Record Change uses the old values', () => {
        const { host, snapshots } = makeHost();

        host.GenerateDeleteSQL(entity, user);

        expect(snapshots).toEqual([{ ID: 42, Name: 'old' }]);
    });

    it('the delete Record Change uses the snapshot captured for the delete', () => {
        const { host, snapshots } = makeHost();
        host.RecordChangeDeleteSnapshot = () => ({ ID: 42, Name: 'captured' });

        host.GenerateDeleteSQL(entity, user);

        expect(snapshots).toEqual([{ ID: 42, Name: 'captured' }]);
    });
});
