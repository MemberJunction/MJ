import { describe, expect, it, vi } from 'vitest';
import { EntityFieldInfo, EntityInfo, EntityRelationshipInfo } from '@memberjunction/core';
import { ViewConfigPanelComponent } from './view-config-panel.component';

function makeField(init: {
  Name: string;
  Type: string;
  DisplayName?: string;
  RelatedEntity?: string | null;
  EntityIDFieldName?: string | null;
  IsSoftForeignKey?: boolean;
}): EntityFieldInfo {
  return new EntityFieldInfo({
    ID: `fld-${init.Name}`,
    Name: init.Name,
    DisplayName: init.DisplayName ?? init.Name,
    Sequence: 1,
    Type: init.Type,
    AllowsNull: true,
    RelatedEntity: init.RelatedEntity ?? null,
    EntityIDFieldName: init.EntityIDFieldName ?? null,
    IsSoftForeignKey: init.IsSoftForeignKey ?? false,
  });
}

describe('ViewConfigPanelComponent — Phase 2 Related/List Metadata Discovery & Runtime SQL Preview', () => {
  it('discovers reverse, forward/soft FK, and polymorphic related options from entity metadata', () => {
    const users = new EntityInfo({
      ID: '10000000-0000-0000-0000-000000000001',
      Name: 'MJ: Users',
      DisplayName: 'Users',
      SchemaName: '__mj',
      BaseTable: 'User',
      BaseView: 'vwUsers',
    });
    const orgs = new EntityInfo({
      ID: '10000000-0000-0000-0000-000000000002',
      Name: 'Organizations',
      DisplayName: 'Organizations',
      SchemaName: 'dbo',
      BaseTable: 'Organization',
      BaseView: 'vwOrganizations',
    });
    const userRoles = new EntityInfo({
      ID: '10000000-0000-0000-0000-000000000003',
      Name: 'MJ: User Roles',
      DisplayName: 'User Roles',
      SchemaName: '__mj',
      BaseTable: 'UserRole',
      BaseView: 'vwUserRoles',
    });
    const recordChanges = new EntityInfo({
      ID: '10000000-0000-0000-0000-000000000004',
      Name: 'MJ: Record Changes',
      DisplayName: 'Record Changes',
      SchemaName: '__mj',
      BaseTable: 'RecordChange',
      BaseView: 'vwRecordChanges',
    });

    Object.defineProperty(users, '_fields', {
      value: [
        makeField({ Name: 'Name', Type: 'nvarchar' }),
        makeField({ Name: 'CurrentOrganizationID', Type: 'uniqueidentifier', DisplayName: 'Current Organization', RelatedEntity: 'Organizations', IsSoftForeignKey: true }),
      ],
      writable: true,
      configurable: true,
    });
    Object.defineProperty(users, '_relatedEntities', {
      value: [
        new EntityRelationshipInfo({
          ID: 'rel-1',
          EntityID: users.ID,
          RelatedEntityID: userRoles.ID,
          RelatedEntity: 'MJ: User Roles',
          RelatedEntityJoinField: 'UserID',
          DisplayName: 'Assigned Roles',
          Description: 'Roles held by this user',
          Type: 'One To Many',
        }),
      ],
      writable: true,
      configurable: true,
    });
    Object.defineProperty(orgs, '_fields', { value: [makeField({ Name: 'Industry', Type: 'nvarchar' })], writable: true, configurable: true });
    Object.defineProperty(userRoles, '_fields', { value: [makeField({ Name: 'Role', Type: 'nvarchar' })], writable: true, configurable: true });
    Object.defineProperty(recordChanges, '_fields', {
      value: [
        makeField({ Name: 'EntityID', Type: 'uniqueidentifier' }),
        makeField({ Name: 'RecordID', Type: 'nvarchar', EntityIDFieldName: 'EntityID' }),
        makeField({ Name: 'ChangedAt', Type: 'datetimeoffset' }),
      ],
      writable: true,
      configurable: true,
    });

    const panel = Object.create(ViewConfigPanelComponent.prototype) as ViewConfigPanelComponent;
    Object.defineProperty(panel, 'Entity', { value: users, writable: true, configurable: true });
    Object.defineProperty(panel, 'ProviderToUse', {
      value: { Entities: [users, orgs, userRoles, recordChanges] },
      writable: true,
      configurable: true,
    });
    Object.defineProperty(panel, 'IsAdvancedMode', { value: false, writable: true, configurable: true });
    Object.defineProperty(panel, 'cdr', { value: { detectChanges: vi.fn() }, writable: true, configurable: true });

    // Invoke private builder via panel ToggleAdvancedMode or helper call
    const options = (panel as unknown as { buildFilterRelatedOptions: (e: EntityInfo, d: number) => Array<{ Key: string; Label: string; Reference: { kind: string } }> })
      .buildFilterRelatedOptions(users, 0);

    expect(options.some((o) => o.Reference.kind === 'reverse' && o.Label === 'Assigned Roles')).toBe(true);
    expect(options.some((o) => o.Reference.kind === 'forward' && o.Label.includes('Organizations'))).toBe(true);
    expect(options.some((o) => o.Reference.kind === 'polymorphic' && o.Label.includes('Record Changes'))).toBe(true);

    // Counts related & list nodes and displays runtime-compiled SQL comment banner instead of 1 = 0
    panel.FilterState = {
      logic: 'and',
      filters: [
        {
          related: { kind: 'reverse', relatedEntity: 'MJ: User Roles', joinField: 'UserID' },
          quantifier: 'any',
          where: { logic: 'and', filters: [{ field: 'Role', operator: 'eq', value: 'Admin' }] },
        },
        { list: { listId: '11111111-2222-3333-4444-555555555555' }, quantifier: 'none' },
      ],
    };
    expect(panel.GetFilterCount()).toBe(2);
    expect(panel.CompileFilterStateToSqlWhere()).toContain('Runtime-compiled parameterized filter');
  });
});
