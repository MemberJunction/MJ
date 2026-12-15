/**
 * SQLServerDataProvider.RenderSaveCallBinding: the primary key goes on every update call.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('mssql', async () => (await import('./helpers/mock-mssql')).createMockMssqlModule());

import type { BaseEntity, EntityFieldInfo } from '@memberjunction/core';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

type BindingHost = {
  RenderSaveCallBinding(
    entity: BaseEntity,
    fieldValues: Map<EntityFieldInfo, unknown>,
    isUpdate: boolean,
    spName: string,
  ): { callArgsSQL: string; simpleParamsSQL: string; setSQL: string };
};

function savedWidget(): BaseEntity {
  const idField = { Name: 'ID', CodeName: 'ID', SQLFullType: 'uniqueidentifier', NeedsQuotes: true, TSType: 'string', Type: 'uniqueidentifier' };
  return {
    PrimaryKey: { KeyValuePairs: [{ FieldName: 'ID', Value: 'w-0001' }] },
    EntityInfo: { Fields: [idField] },
  } as unknown as BaseEntity;
}

describe('SQLServerDataProvider update binding with no other parameter', () => {
  it('passes the primary key to spUpdate when every other parameter was dropped', () => {
    const provider = Object.create(SQLServerDataProvider.prototype) as BindingHost;

    const binding = provider.RenderSaveCallBinding(savedWidget(), new Map(), true, 'spUpdateWidget');

    expect(binding.callArgsSQL).toMatch(/^@ID=@ID_/);
    expect(binding.simpleParamsSQL).toBe("@ID = 'w-0001'");
  });
});
