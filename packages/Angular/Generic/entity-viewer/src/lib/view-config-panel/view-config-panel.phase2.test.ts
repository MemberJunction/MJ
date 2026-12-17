import { describe, expect, it, vi } from 'vitest';
import { EntityFieldInfo, EntityInfo, EntityRelationshipInfo, RunView, UserInfo, type CompositeFilterDescriptor } from '@memberjunction/core';
import { ResolveNestedRelatedOptions, ResolveRelatedOptionFields, type FilterRelatedOption } from '@memberjunction/ng-filter-builder';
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
          Type: 'One To Many         ', // SQL Server NCHAR(20) padding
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

    // Invoke private builder via helper call
    const options = (panel as unknown as { buildFilterRelatedOptions: (e: EntityInfo, d: number) => FilterRelatedOption[] })
      .buildFilterRelatedOptions(users, 0);

    const assignedRoles = options.find((o) => o.Reference.kind === 'reverse' && o.Label === 'Assigned Roles');
    const orgOpt = options.find((o) => o.Reference.kind === 'forward' && o.Label.includes('Organizations'));
    const polyOpt = options.find((o) => o.Reference.kind === 'polymorphic' && o.Label.includes('Record Changes'));
    expect(assignedRoles).toBeDefined();
    expect(orgOpt).toBeDefined();
    expect(polyOpt).toBeDefined();

    // U2: Children & target fields are LAZY (empty until explicitly resolved on user expansion)
    expect(assignedRoles!.Fields).toEqual([]);
    expect(assignedRoles!.RelatedOptions).toBeUndefined();
    expect(ResolveRelatedOptionFields(assignedRoles).map((f) => f.name)).toContain('Role');
    expect(ResolveNestedRelatedOptions(assignedRoles)).toEqual([]);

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

  it('matches BASE GetFilterCount exactly for legacy blank/partial rules and nested groups (U1)', () => {
    const panel = Object.create(ViewConfigPanelComponent.prototype) as ViewConfigPanelComponent;
    // Values pinned from MJ BASE (fcd9228612c):
    // BASE counted `'field' in item` regardless of empty field or missing operator.
    panel.FilterState = {
      logic: 'and',
      filters: [{ field: '', operator: 'contains', value: '' }],
    };
    expect(panel.GetFilterCount()).toBe(1);

    panel.FilterState = {
      logic: 'and',
      filters: [{ field: 'X' } as unknown as CompositeFilterDescriptor['filters'][number]],
    };
    expect(panel.GetFilterCount()).toBe(1);

    panel.FilterState = {
      logic: 'and',
      filters: [
        { field: '', operator: 'eq', value: '' },
        {
          logic: 'or',
          filters: [
            { field: 'Status', operator: 'eq', value: 'Open' },
            { field: 'MissingOp' } as unknown as CompositeFilterDescriptor['filters'][number],
          ],
        },
      ],
    };
    expect(panel.GetFilterCount()).toBe(3);
  });

  it('filters related options by CanRead and defers MJ: Lists RunView until explicitly requested (U2)', async () => {
    const reader = new UserInfo(undefined, { ID: 'u-1', Name: 'Reader', Email: 'reader@example.test' });
    const users = new EntityInfo({
      ID: '20000000-0000-0000-0000-000000000001',
      Name: 'MJ: Users',
      SchemaName: '__mj',
      BaseTable: 'User',
      BaseView: 'vwUsers',
    });
    const allowedTarget = new EntityInfo({
      ID: '20000000-0000-0000-0000-000000000002',
      Name: 'Public Records',
      SchemaName: 'dbo',
      BaseTable: 'PublicRecord',
      BaseView: 'vwPublicRecords',
    });
    const deniedTarget = new EntityInfo({
      ID: '20000000-0000-0000-0000-000000000003',
      Name: 'Restricted Audit',
      SchemaName: 'dbo',
      BaseTable: 'RestrictedAudit',
      BaseView: 'vwRestrictedAudits',
    });
    Object.defineProperty(allowedTarget, 'GetUserPermisions', { value: () => ({ CanRead: true }), configurable: true });
    Object.defineProperty(deniedTarget, 'GetUserPermisions', { value: () => ({ CanRead: false }), configurable: true });
    Object.defineProperty(users, '_fields', {
      value: [
        makeField({ Name: 'ID', Type: 'uniqueidentifier' }),
        makeField({ Name: 'PublicID', Type: 'uniqueidentifier', RelatedEntity: 'Public Records' }),
        makeField({ Name: 'SecretID', Type: 'uniqueidentifier', RelatedEntity: 'Restricted Audit' }),
      ],
      writable: true,
      configurable: true,
    });
    Object.defineProperty(users, '_relatedEntities', { value: [], writable: true, configurable: true });

    const runViewSpy = vi.fn().mockResolvedValue({
      Success: true,
      Results: [{ ID: 'list-1', Name: 'VIP List', Description: null }],
    });
    const fromProviderSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: runViewSpy } as never);

    const panel = Object.create(ViewConfigPanelComponent.prototype) as ViewConfigPanelComponent;
    Object.defineProperty(panel, 'Entity', { value: users, writable: true, configurable: true });
    Object.defineProperty(panel, 'ProviderToUse', {
      value: { Entities: [users, allowedTarget, deniedTarget], CurrentUser: reader },
      writable: true,
      configurable: true,
    });
    Object.defineProperty(panel, 'IsAdvancedMode', { value: false, writable: true, configurable: true });
    Object.defineProperty(panel, 'cdr', { value: { detectChanges: vi.fn() }, writable: true, configurable: true });
    panel.FilterState = { logic: 'and', filters: [] };
    panel.FilterListOptions = [];
    panel.ViewName = 'Test';

    const opts = (panel as unknown as { buildFilterRelatedOptions: (e: EntityInfo, d: number) => FilterRelatedOption[] })
      .buildFilterRelatedOptions(users, 0);

    // Denied entity is excluded; allowed entity is included
    expect(opts.some((o) => o.Reference.relatedEntity === 'Public Records')).toBe(true);
    expect(opts.some((o) => o.Reference.relatedEntity === 'Restricted Audit')).toBe(false);
    // Zero RunView calls on MJ: Lists when simply building options for a legacy view
    expect(runViewSpy).not.toHaveBeenCalled();

    // Clicking "Add List" triggers deferred structured Filter RunView on MJ: Lists
    panel.OnRequestListOptions();
    await new Promise((r) => setTimeout(r, 0));
    expect(runViewSpy).toHaveBeenCalledTimes(1);
    const callArg = runViewSpy.mock.calls[0][0];
    expect(callArg.EntityName).toBe('MJ: Lists');
    expect(callArg.Filter).toEqual({
      logic: 'and',
      filters: [{ field: 'EntityID', operator: 'eq', value: users.ID }],
    });
    expect(callArg.ExtraFilter).toBeUndefined();
    expect(panel.FilterListOptions).toHaveLength(1);
    fromProviderSpy.mockRestore();
  });

  it('OnSave() does not persist sharing permissions prematurely, syncs IsShared=true for pending grants, and attaches PersistSharingChanges (F8)', async () => {
    const panel = Object.create(ViewConfigPanelComponent.prototype) as ViewConfigPanelComponent;
    const emitted: Array<{ IsShared: boolean; PersistSharingChanges?: () => Promise<boolean> }> = [];
    const savePermsSpy = vi.fn().mockResolvedValue(true);

    Object.defineProperty(panel, 'IsSaving', { value: false, writable: true, configurable: true });
    Object.defineProperty(panel, '_localSaving', { value: false, writable: true, configurable: true });
    Object.defineProperty(panel, 'IsValid', { get: () => true, configurable: true });
    Object.defineProperty(panel, 'ViewName', { value: 'Pipeline View', writable: true, configurable: true });
    Object.defineProperty(panel, 'ViewDescription', { value: '', writable: true, configurable: true });
    Object.defineProperty(panel, 'IsShared', { value: false, writable: true, configurable: true });
    Object.defineProperty(panel, 'IsDefault', { value: false, writable: true, configurable: true });
    Object.defineProperty(panel, 'CategoryID', { value: null, writable: true, configurable: true });
    Object.defineProperty(panel, 'VisibleColumns', { get: () => [], configurable: true });
    Object.defineProperty(panel, 'SortField', { value: null, writable: true, configurable: true });
    Object.defineProperty(panel, 'SortDirection', { value: 'asc', writable: true, configurable: true });
    Object.defineProperty(panel, 'SortItems', { value: [], writable: true, configurable: true });
    Object.defineProperty(panel, 'FilterMode', { value: 'traditional', writable: true, configurable: true });
    Object.defineProperty(panel, 'SmartFilterEnabled', { value: false, writable: true, configurable: true });
    Object.defineProperty(panel, 'SmartFilterPrompt', { value: '', writable: true, configurable: true });
    Object.defineProperty(panel, 'DraftSmartFilterWhereClause', { value: '', writable: true, configurable: true });
    Object.defineProperty(panel, 'DraftSmartFilterPrompt', { value: '', writable: true, configurable: true });
    Object.defineProperty(panel, 'DraftSmartFilterExplanation', { value: '', writable: true, configurable: true });
    Object.defineProperty(panel, 'SmartFilterExplanation', { value: '', writable: true, configurable: true });
    Object.defineProperty(panel, 'DraftFilterOverrideActive', { value: false, writable: true, configurable: true });
    Object.defineProperty(panel, 'DraftCustomWhereCleared', { value: false, writable: true, configurable: true });
    Object.defineProperty(panel, 'FilterState', { value: { logic: 'and', filters: [] }, writable: true, configurable: true });
    Object.defineProperty(panel, 'AlternateBaseView', { value: null, writable: true, configurable: true });
    Object.defineProperty(panel, 'CustomWhereClause', { value: false, writable: true, configurable: true });
    Object.defineProperty(panel, 'WhereClause', { value: '', writable: true, configurable: true });
    Object.defineProperty(panel, 'GridRowHeight', { value: 'normal', writable: true, configurable: true });
    Object.defineProperty(panel, 'GridWrapText', { value: false, writable: true, configurable: true });
    Object.defineProperty(panel, 'CardSize', { value: 'medium', writable: true, configurable: true });
    Object.defineProperty(panel, 'TimelineDateField', { value: null, writable: true, configurable: true });
    Object.defineProperty(panel, 'Properties', { value: [], writable: true, configurable: true });
    Object.defineProperty(panel, 'PendingStagedGrants', { value: [], writable: true, configurable: true });
    Object.defineProperty(panel, 'ViewEntity', {
      value: { ID: 'view-f8-1', ParsedDisplayState: null },
      writable: true,
      configurable: true,
    });
    Object.defineProperty(panel, 'sharingPanelRef', {
      value: {
        HasPendingOrApprovedGrants: () => true,
        SavePermissionsAndSync: savePermsSpy,
      },
      writable: true,
      configurable: true,
    });
    Object.defineProperty(panel, 'hasActiveFilters', { value: () => false, configurable: true });
    Object.defineProperty(panel, 'buildAggregatesConfig', { value: () => null, configurable: true });
    Object.defineProperty(panel, 'Save', {
      value: { emit: (ev: { IsShared: boolean; PersistSharingChanges?: () => Promise<boolean> }) => emitted.push(ev) },
      configurable: true,
    });

    panel.OnSave();

    // Must NOT persist permissions before BeforeViewSave / view.Save()
    expect(savePermsSpy).not.toHaveBeenCalled();
    expect(emitted).toHaveLength(1);
    // Must sync IsShared=true synchronously so saved view row matches pending grants
    expect(emitted[0].IsShared).toBe(true);
    expect(typeof emitted[0].PersistSharingChanges).toBe('function');

    // Invoking callback post-save persists permissions
    await emitted[0].PersistSharingChanges!();
    expect(savePermsSpy).toHaveBeenCalledTimes(1);
  });
});
