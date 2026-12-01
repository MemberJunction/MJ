import { describe, it, expect, vi } from 'vitest';
import type { EntityInfo, UserInfo } from '@memberjunction/core';
import { SQLServerDataProvider } from '../SQLServerDataProvider';

/**
 * Unit tests for #6805 PR 1 (P2/P3): `BuildChildDiscoverySQL`, `FindISAChildEntity`, and
 * `FindISAChildEntities` with `includeDeleted: true` on SQL Server.
 *
 * When `includeDeleted` is true, discovery queries each child's `BaseTable` so soft-deleted
 * subtype rows hidden by `BaseView` are still visible to parent-delete protection, disjoint
 * sibling checks, and merge refusal. When omitted/false, discovery continues querying `BaseView`.
 */

interface ProviderTestSurface {
  BuildChildDiscoverySQL(childEntities: EntityInfo[], recordPKValue: string, includeDeleted?: boolean): string;
  FindISAChildEntity(
    entityInfo: EntityInfo,
    recordPKValue: string,
    contextUser?: UserInfo,
    options?: { includeDeleted?: boolean }
  ): Promise<{ ChildEntityName: string } | null>;
  FindISAChildEntities(
    entityInfo: EntityInfo,
    recordPKValue: string,
    contextUser?: UserInfo,
    options?: { includeDeleted?: boolean }
  ): Promise<{ ChildEntityName: string }[]>;
  ExecuteSQL(query: string, parameters?: unknown, options?: unknown, contextUser?: UserInfo): Promise<unknown>;
}

function child(name: string, baseTable: string, baseView: string, schema = '__mj'): EntityInfo {
  return {
    Name: name,
    SchemaName: schema,
    BaseTable: baseTable,
    BaseView: baseView,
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

  it('queries BaseTable when includeDeleted is true so soft-deleted subtype rows are seen', () => {
    const { provider } = makeProvider();
    const sql = provider.BuildChildDiscoverySQL(
      [
        child('Sales Contacts', 'SalesContact', 'vwSalesContacts', 'crm'),
        child('Members', 'Member', 'vwMembers', 'crm'),
      ],
      'pk-1',
      true
    );
    expect(sql).toBe(
      "SELECT 'Sales Contacts' AS EntityName FROM [crm].[SalesContact] WHERE [ID] = 'pk-1' UNION ALL " +
        "SELECT 'Members' AS EntityName FROM [crm].[Member] WHERE [ID] = 'pk-1'"
    );
  });

  it('FindISAChildEntity and FindISAChildEntities forward includeDeleted: true to ExecuteSQL', async () => {
    const { provider, executeSpy } = makeProvider();
    const p = parent([child('Sales Contacts', 'SalesContact', 'vwSalesContacts', 'crm')]);

    executeSpy.mockResolvedValueOnce([{ EntityName: 'Sales Contacts' }]);
    const one = await provider.FindISAChildEntity(p, 'pk-1', undefined, { includeDeleted: true });
    expect(one).toEqual({ ChildEntityName: 'Sales Contacts' });
    expect(executeSpy.mock.calls[0][0]).toContain('FROM [crm].[SalesContact]');

    executeSpy.mockResolvedValueOnce([{ EntityName: 'Sales Contacts' }]);
    const many = await provider.FindISAChildEntities(p, 'pk-1', undefined, { includeDeleted: true });
    expect(many).toEqual([{ ChildEntityName: 'Sales Contacts' }]);
    expect(executeSpy.mock.calls[1][0]).toContain('FROM [crm].[SalesContact]');
  });
});
