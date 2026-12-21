/**
 * SQLServerDataProvider delete SQL: the snapshot its delete Record Change carries.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('mssql', async () => (await import('./helpers/mock-mssql')).createMockMssqlModule());

import type { BaseEntity, UserInfo } from '@memberjunction/core';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

type DeleteHost = {
  GetDeleteSQLWithDetails(entity: BaseEntity, user: UserInfo): { fullSQL: string; simpleSQL: string };
  RecordChangeDeleteSnapshot?: (entity: BaseEntity, values: Record<string, unknown>) => Record<string, unknown>;
};

/** A provider whose Record Change SQL builder records the snapshot it is handed. */
function makeHost(): { host: DeleteHost; snapshots: unknown[] } {
  const snapshots: unknown[] = [];
  const host = Object.create(SQLServerDataProvider.prototype) as Record<string, unknown>;
  Object.defineProperty(host, 'Entities', { value: [] });
  host.getAllEntityColumnsSQL = () => '';
  host.GetLogRecordChangeSQL = (_newData: unknown, oldData: unknown) => {
    snapshots.push(oldData);
    return '';
  };
  return { host: host as unknown as DeleteHost, snapshots };
}

const idField = { Name: 'ID', CodeName: 'ID', NeedsQuotes: true, SQLFullType: 'uniqueidentifier' };
const entity = {
  EntityInfo: {
    Name: 'Widgets', SchemaName: 'dbo', BaseTableCodeName: 'Widget', spDelete: null, TrackRecordChanges: true, Fields: [idField],
  },
  PrimaryKey: { KeyValuePairs: [{ FieldName: 'ID', Value: 'w-1' }], ToConcatenatedString: () => 'ID|w-1' },
  PrimaryKeys: [{ Name: 'ID', CodeName: 'ID', EntityFieldInfo: idField }],
  GetAll: (oldValues?: boolean) => (oldValues ? { ID: 'w-1', Name: 'old' } : { ID: 'w-1', Name: 'edited' }),
  RestoreContext: null,
} as unknown as BaseEntity;
const user = { ID: 'u-1' } as UserInfo;

describe('SQLServerDataProvider delete Record Change snapshot', () => {
  it('without a captured snapshot, the delete Record Change uses the old values', () => {
    const { host, snapshots } = makeHost();

    host.GetDeleteSQLWithDetails(entity, user);

    expect(snapshots).toEqual([{ ID: 'w-1', Name: 'old' }]);
  });

  it('the delete Record Change uses the snapshot captured for the delete', () => {
    const { host, snapshots } = makeHost();
    host.RecordChangeDeleteSnapshot = () => ({ ID: 'w-1', Name: 'captured' });

    host.GetDeleteSQLWithDetails(entity, user);

    expect(snapshots).toEqual([{ ID: 'w-1', Name: 'captured' }]);
  });
});
