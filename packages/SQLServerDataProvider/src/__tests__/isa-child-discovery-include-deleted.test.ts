import { describe, it, expect, vi } from 'vitest';
import type { EntityInfo, FindISAChildOptions, UserInfo } from '@memberjunction/core';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

/**
 * Unit tests for #6805 PR 1 (P2/P3): `BuildChildDiscoverySQL`, `FindISAChildEntity`, and
 * `FindISAChildEntities` with `includeDeleted: true` on SQL Server.
 *
 * Always probes views (never BaseTable) so view-only runtime DB accounts succeed:
 * - `includeDeleted = false` (or hard-only hierarchy): probes `BaseView`.
 * - `includeDeleted = true` on a soft-delete hierarchy (`HasSoftDeleteInHierarchy = true`):
 *   probes the CodeGen-generated PK-only view `<BaseView>_IncludeDeleted`.
 */

interface ProviderTestSurface {
  BuildChildDiscoverySQL(childEntities: EntityInfo[], recordPKValue: string, includeDeleted?: boolean): string;
  FindISAChildEntity(
    entityInfo: EntityInfo,
    recordPKValue: string,
    contextUser?: UserInfo,
    options?: FindISAChildOptions
  ): Promise<{ ChildEntityName: string } | null>;
  FindISAChildEntities(
    entityInfo: EntityInfo,
    recordPKValue: string,
    contextUser?: UserInfo,
    options?: FindISAChildOptions
  ): Promise<{ ChildEntityName: string }[]>;
  ExecuteSQL(query: string, parameters?: unknown, options?: unknown, contextUser?: UserInfo): Promise<unknown>;
}

function child(
  name: string,
  baseTable: string,
  baseView: string,
  schema = '__mj',
  hasSoftDeleteInHierarchy = true
): EntityInfo {
  return {
    Name: name,
    SchemaName: schema,
    BaseTable: baseTable,
    BaseView: baseView,
    HasSoftDeleteInHierarchy: hasSoftDeleteInHierarchy,
    ISAChildIncludeDeletedViewName: `${baseView}_IncludeDeleted`,
    PrimaryKeys: [{ Name: 'ID' }],
    FirstPrimaryKey: { Name: 'ID' },
  } as unknown as EntityInfo;
}

function parent(children: EntityInfo[]): EntityInfo {
  return {
    Name: 'People',
    ChildEntities: children,
    PrimaryKeys: [{ Name: 'ID' }],
    FirstPrimaryKey: { Name: 'ID' },
  } as unknown as EntityInfo;
}

function makeProvider() {
  const provider = new SQLServerDataProvider() as unknown as ProviderTestSurface;
  const executeSpy = vi.fn(async (): Promise<Array<{ EntityName: string }>> => []);
  provider.ExecuteSQL = executeSpy as unknown as ProviderTestSurface['ExecuteSQL'];
  return { provider, executeSpy };
}

describe('SQLServerDataProvider IS-A child discovery includeDeleted (#6805 PR 1)', () => {
  it('queries BaseView by default (includeDeleted omitted or false)', () => {
    const { provider } = makeProvider();
    const sql = provider.BuildChildDiscoverySQL([child('Sales Contacts', 'SalesContact', 'vwSalesContacts', 'crm')], 'pk-1');
    expect(sql).toBe("SELECT 'Sales Contacts' AS EntityName FROM [crm].[vwSalesContacts] WHERE [ID] = 'pk-1'");
  });

  it('queries <BaseView>_IncludeDeleted (never BaseTable) for soft-delete hierarchies and BaseView for hard-only hierarchies', () => {
    const { provider } = makeProvider();
    const sql = provider.BuildChildDiscoverySQL(
      [
        child('Sales Contacts', 'SalesContact', 'vwSalesContacts', 'crm', true),
        child('Hard Sibling', 'HardSibling', 'vwHardSiblings', 'crm', false),
      ],
      'pk-1',
      true
    );
    expect(sql).toBe(
      "SELECT 'Sales Contacts' AS EntityName FROM [crm].[vwSalesContacts_IncludeDeleted] WHERE [ID] = 'pk-1' UNION ALL " +
        "SELECT 'Hard Sibling' AS EntityName FROM [crm].[vwHardSiblings] WHERE [ID] = 'pk-1'"
    );
    expect(sql).not.toContain('[SalesContact]');
    expect(sql).not.toContain('[HardSibling]');
  });

  it('FindISAChildEntity and FindISAChildEntities forward includeDeleted: true to ExecuteSQL using the view-only path', async () => {
    const { provider, executeSpy } = makeProvider();
    const p = parent([child('Sales Contacts', 'SalesContact', 'vwSalesContacts', 'crm', true)]);

    executeSpy.mockResolvedValueOnce([{ EntityName: 'Sales Contacts' }]);
    const one = await provider.FindISAChildEntity(p, 'pk-1', undefined, { includeDeleted: true });
    expect(one).toEqual({ ChildEntityName: 'Sales Contacts' });
    expect(executeSpy.mock.calls[0][0]).toContain('FROM [crm].[vwSalesContacts_IncludeDeleted]');

    executeSpy.mockResolvedValueOnce([{ EntityName: 'Sales Contacts' }]);
    const many = await provider.FindISAChildEntities(p, 'pk-1', undefined, { includeDeleted: true });
    expect(many).toEqual([{ ChildEntityName: 'Sales Contacts' }]);
    expect(executeSpy.mock.calls[1][0]).toContain('FROM [crm].[vwSalesContacts_IncludeDeleted]');
  });
});
