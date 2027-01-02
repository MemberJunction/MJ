import { describe, it, expect, vi } from 'vitest';
import {
  EntityInfo,
  IMetadataProvider,
  QueryFieldInfo,
  QueryInfo,
  QueryParameterInfo,
  RunQueryParams,
  UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { MJUserViewEntityExtended, UserViewEngine } from '@memberjunction/core-entities';
import {
  CreateInRealmQueryingTransport,
  CreateQueryingUtilities,
  ParseDisplayConfiguration,
  ScrubDeniedFieldsFromDisplayConfig,
  type QueryingMetadataSource,
  type QueryingRunQuerySource,
} from './querying-utilities';
import { CreateInRealmViewingTransport, type ViewingMetadataSource, type ViewingRunViewSource } from './viewing-utilities';
import { RuntimeUtilities } from './runtime-utilities';

function createQueryTestFixture() {
  const adminRoleId = '11111111-0000-0000-0000-000000000001';
  const repRoleId = '11111111-0000-0000-0000-000000000002';

  const restrictedUser = new UserInfo(undefined, {
    ID: '22222222-0000-0000-0000-000000000001',
    Name: 'Rep User',
    Email: 'rep@example.com',
    UserRoles: [{ UserID: '22222222-0000-0000-0000-000000000001', RoleID: repRoleId, Role: 'SalesRep' }],
  });

  const dealsEntity = new EntityInfo({
    ID: '33333333-0000-0000-0000-000000000001',
    Name: 'Deals',
    BaseView: 'vwDeals',
    BaseTable: 'Deal',
    SchemaName: 'crm',
    EnableFieldLevelSecurity: true,
    Fields: [
      { ID: '44444444-0000-0000-0000-000000000001', EntityID: '33333333-0000-0000-0000-000000000001', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, Sequence: 1 },
      { ID: '44444444-0000-0000-0000-000000000002', EntityID: '33333333-0000-0000-0000-000000000001', Name: 'Name', Type: 'nvarchar', IsNameField: true, Sequence: 2 },
      { ID: '44444444-0000-0000-0000-000000000003', EntityID: '33333333-0000-0000-0000-000000000001', Name: 'Stage', Type: 'nvarchar', Sequence: 3 },
      { ID: '44444444-0000-0000-0000-000000000004', EntityID: '33333333-0000-0000-0000-000000000001', Name: 'Amount', Type: 'decimal', Sequence: 4 },
      { ID: '44444444-0000-0000-0000-000000000005', EntityID: '33333333-0000-0000-0000-000000000001', Name: 'SecretMargin', Type: 'decimal', Sequence: 5 },
    ],
    Permissions: [
      { RoleID: adminRoleId, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
      { RoleID: repRoleId, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
    ],
  });
  dealsEntity.GetDeniedReadFields = vi.fn((user: UserInfo) =>
    UUIDsEqual(user.ID, restrictedUser.ID) ? new Set(['secretmargin']) : new Set<string>(),
  );

  const displayConfigJson = JSON.stringify({
    enabledViewTypeIds: ['vt-chart', 'vt-grid'],
    universalSettings: {
      fieldOverrides: [
        { fieldName: 'Amount', format: { kind: 'currency', currencyCode: 'USD' } },
        { fieldName: 'SecretMargin', hidden: true },
      ],
    },
    viewTypeConfigs: [
      {
        viewTypeId: 'vt-chart',
        config: { chartType: 'bar', categoryField: 'Stage', valueField: 'Amount', seriesField: 'SecretMargin' },
      },
    ],
  });

  const approvedQuery = {
    ID: '55555555-0000-0000-0000-000000000001',
    Name: 'Pipeline Summary',
    Description: 'Revenue grouped by deal stage',
    CategoryID: '66666666-0000-0000-0000-000000000001',
    CategoryPath: 'Sales/Pipeline',
    Status: 'Approved',
    UserQuestion: 'How much revenue is in each stage?',
    UsesTemplate: true,
    ViewTypeID: 'vt-chart',
    DisplayState: displayConfigJson,
    Fields: [
      { Name: 'Stage', SQLBaseType: 'nvarchar', SourceEntityID: dealsEntity.ID, SourceEntity: 'Deals', SourceFieldName: 'Stage', Sequence: 1 } as QueryFieldInfo,
      { Name: 'Amount', SQLBaseType: 'decimal', SourceEntityID: dealsEntity.ID, SourceEntity: 'Deals', SourceFieldName: 'Amount', IsSummary: true, Sequence: 2 } as QueryFieldInfo,
      { Name: 'SecretMargin', SQLBaseType: 'decimal', SourceEntityID: dealsEntity.ID, SourceEntity: 'Deals', SourceFieldName: 'SecretMargin', Sequence: 3 } as QueryFieldInfo,
      { Name: 'PeriodDate', SQLBaseType: 'datetime', IsComputed: true, Sequence: 4 } as QueryFieldInfo,
    ],
    Parameters: [
      { Name: 'SinceDate', Type: 'datetime', IsRequired: false, DefaultValue: null, Description: 'Lower bound', SampleValue: '2026-01-01' } as QueryParameterInfo,
    ],
    UserHasRunPermissions: vi.fn(() => true),
  } as unknown as QueryInfo;

  const restrictedQuery = {
    ID: '55555555-0000-0000-0000-000000000002',
    Name: 'Executive Payroll',
    Description: 'Admin only',
    CategoryID: '66666666-0000-0000-0000-000000000002',
    CategoryPath: 'HR/Private',
    Status: 'Approved',
    Fields: [],
    Parameters: [],
    UserHasRunPermissions: vi.fn(() => false),
  } as unknown as QueryInfo;

  const md: QueryingMetadataSource = {
    CurrentUser: restrictedUser,
    Entities: [dealsEntity],
    Queries: [approvedQuery, restrictedQuery],
    EntityByName: (name: string) => (name === 'Deals' ? dealsEntity : undefined),
    EntityByID: (id: string) => (UUIDsEqual(id, dealsEntity.ID) ? dealsEntity : undefined),
  };

  const rq: QueryingRunQuerySource = {
    RunQuery: vi.fn(async (params: RunQueryParams) => ({
      QueryID: params.QueryID ?? '',
      QueryName: params.QueryName ?? '',
      Success: true,
      Results: [
        {
          Stage: 'Qualified',
          Amount: 125000,
          SecretMargin: 55.2,
          PeriodDate: new Date('2026-06-01T00:00:00.000Z'),
        },
      ],
      RowCount: 1,
      TotalRowCount: 1,
      ExecutionTime: 7,
      ErrorMessage: '',
    })),
  };

  return { dealsEntity, restrictedUser, approvedQuery, restrictedQuery, md, rq };
}

describe('querying-utilities & viewing SearchViews & in-realm ops', () => {
  it('ParseDisplayConfiguration and ScrubDeniedFieldsFromDisplayConfig preserve camelCase keys and drop denied field refs', () => {
    const config = ParseDisplayConfiguration(
      JSON.stringify({
        universalSettings: {
          fieldOverrides: [
            { fieldName: 'Amount', displayName: 'Value' },
            { fieldName: 'SecretMargin', displayName: 'Margin' },
          ],
        },
        viewTypeConfigs: [
          {
            viewTypeId: 'vt-chart',
            config: { categoryField: 'Stage', seriesField: 'SecretMargin', valueField: 'Amount' },
          },
        ],
      }),
    );

    const scrubbed = ScrubDeniedFieldsFromDisplayConfig(config, new Set(['SecretMargin']));
    expect(scrubbed?.universalSettings?.['fieldOverrides']).toEqual([
      { fieldName: 'Amount', displayName: 'Value' },
    ]);
    expect(scrubbed?.viewTypeConfigs?.[0].config).toEqual({
      categoryField: 'Stage',
      valueField: 'Amount',
    });
  });

  it('CreateInRealmQueryingTransport enforces permissions, strips FLS fields, preserves ISO dates, and returns Schema + DisplayConfiguration', async () => {
    const { approvedQuery, restrictedQuery, md, rq } = createQueryTestFixture();
    const queries = CreateQueryingUtilities(CreateInRealmQueryingTransport(md, rq));

    // Restricted query is hidden across GetQuery, ListQueries, SearchQueries, ExecuteQuery
    expect(await queries.GetQuery(restrictedQuery.ID)).toBeNull();
    const list = await queries.ListQueries();
    expect(list.map((q) => q.ID)).toEqual([approvedQuery.ID]);

    const searched = await queries.SearchQueries({ searchText: 'revenue' });
    expect(searched.map((q) => q.Name)).toEqual(['Pipeline Summary']);
    expect(searched[0].Fields.map((f) => f.Name)).not.toContain('SecretMargin');

    const exec = await queries.ExecuteQuery({ queryId: approvedQuery.ID, parameters: { SinceDate: '2026-01-01' } });
    expect(exec.RunQueryResult.Success).toBe(true);
    expect(exec.RunQueryResult.Results).toEqual([
      {
        Stage: 'Qualified',
        Amount: 125000,
        PeriodDate: '2026-06-01T00:00:00.000Z',
      },
    ]);
    expect(exec.Schema?.SourceKind).toBe('query');
    expect(exec.Schema?.DeniedFieldNames).toEqual(['SecretMargin']);
    expect(exec.DisplayConfiguration?.enabledViewTypeIds).toEqual(['vt-chart', 'vt-grid']);
    expect(exec.DisplayConfiguration?.viewTypeConfigs?.[0].config).not.toHaveProperty('seriesField');

    const deniedExec = await queries.ExecuteQuery({ queryId: restrictedQuery.ID });
    expect(deniedExec.RunQueryResult.Success).toBe(false);
    expect(deniedExec.Schema).toBeNull();
  });

  it('CreateInRealmViewingTransport.SearchViews filters by scope, viewTypeId, entityName, and UserCanView', async () => {
    const { dealsEntity, restrictedUser } = createQueryTestFixture();
    const mineView = {
      ID: 'aaaaaaaa-0000-0000-0000-000000000001',
      Name: 'My Open Deals',
      Description: 'Personal pipeline board',
      EntityID: dealsEntity.ID,
      Entity: 'Deals',
      CategoryID: null,
      IsShared: false,
      IsDefault: false,
      UserID: restrictedUser.ID,
      UserCanView: true,
      UserCanEdit: true,
      UserCanDelete: true,
      ViewTypeID: 'vt-kanban',
      DisplayState: JSON.stringify({ viewTypeConfigs: [{ viewTypeId: 'vt-kanban', config: { groupByField: 'Stage', badgeField: 'SecretMargin' } }] }),
    } as MJUserViewEntityExtended;
    const sharedView = {
      ...mineView,
      ID: 'aaaaaaaa-0000-0000-0000-000000000002',
      Name: 'Shared Revenue Grid',
      IsShared: true,
      UserID: 'other-user-id',
      ViewTypeID: 'vt-grid',
    } as MJUserViewEntityExtended;
    const hiddenView = {
      ...mineView,
      ID: 'aaaaaaaa-0000-0000-0000-000000000003',
      Name: 'Private Admin Deals',
      UserCanView: false,
    } as MJUserViewEntityExtended;

    const cfgSpy = vi.spyOn(UserViewEngine.Instance, 'Config').mockResolvedValue();
    const allSpy = vi.spyOn(UserViewEngine.Instance, 'AllViews', 'get').mockReturnValue([mineView, sharedView, hiddenView]);
    try {
      const md: ViewingMetadataSource = {
        CurrentUser: restrictedUser,
        Entities: [dealsEntity],
        EntityByName: (name: string) => (name === 'Deals' ? dealsEntity : undefined),
      };
      const rv: ViewingRunViewSource = { RunView: vi.fn() };
      const transport = CreateInRealmViewingTransport(md, rv);

      const mineOnly = await transport.SearchViews({ scope: 'mine', searchText: 'Deals' });
      expect(mineOnly.map((v) => v.ID)).toEqual([mineView.ID]);
      expect(mineOnly[0].ViewTypeID).toBe('vt-kanban');
      expect(mineOnly[0].DisplayState?.viewTypeConfigs?.[0].config).toEqual({ groupByField: 'Stage' });

      const sharedOnly = await transport.SearchViews({ scope: 'shared', viewTypeId: 'vt-grid' });
      expect(sharedOnly.map((v) => v.ID)).toEqual([sharedView.ID]);

      const allMatches = await transport.SearchViews('Deals');
      expect(allMatches.some((v) => v.ID === hiddenView.ID)).toBe(false);
    } finally {
      cfgSpy.mockRestore();
      allSpy.mockRestore();
    }
  });

  it('RuntimeUtilities.BuildUtilities wires queries, views.SearchViews, and default-deny in-realm ops', async () => {
    const { dealsEntity, restrictedUser, approvedQuery } = createQueryTestFixture();
    const provider = {
      CurrentUser: restrictedUser,
      Entities: [dealsEntity],
      Queries: [approvedQuery],
      EntityByName: (name: string) => (name === 'Deals' ? dealsEntity : undefined),
      EntityByID: (id: string) => (UUIDsEqual(id, dealsEntity.ID) ? dealsEntity : undefined),
      GetEntityObject: vi.fn(),
    } as unknown as IMetadataProvider;

    const opExecutor = vi.fn(async (key: string) => ({
      Success: true,
      ResultCode: 'SUCCESS',
      Output: { key },
    }));

    const utils = new RuntimeUtilities().BuildUtilities(false, provider, {
      AllowedOperations: ['Tasks.Reassign'],
      OperationExecutor: opExecutor,
    });

    expect(typeof utils.views?.SearchViews).toBe('function');
    expect(typeof utils.queries?.GetQuery).toBe('function');
    expect(typeof utils.queries?.ListQueries).toBe('function');
    expect(typeof utils.queries?.SearchQueries).toBe('function');
    expect(typeof utils.queries?.ExecuteQuery).toBe('function');
    expect(typeof utils.ops?.Execute).toBe('function');

    const denied = await utils.ops!.Execute('Admin.DeleteAll', {});
    expect(denied.Success).toBe(false);
    expect(denied.ResultCode).toBe('OPERATION_NOT_ALLOWED');

    const wildcard = await utils.ops!.Execute('Tasks.*', {});
    expect(wildcard.Success).toBe(false);
    expect(wildcard.ResultCode).toBe('OPERATION_INVALID_KEY');

    const allowed = await utils.ops!.Execute('Tasks.Reassign', { taskId: 't-1' });
    expect(allowed.Success).toBe(true);
    expect(opExecutor).toHaveBeenCalledTimes(1);
  });

  it('CreateInRealmQueryingTransport.ExecuteQuery forwards structured orderBy to RunQueryParams.OrderBy (MJ#8310)', async () => {
    const { md, rq, approvedQuery } = createQueryTestFixture();
    const transport = CreateInRealmQueryingTransport(md, rq);
    const utils = CreateQueryingUtilities(transport);

    await utils.ExecuteQuery({
      queryId: approvedQuery.ID,
      maxRows: 25,
      startRow: 0,
      orderBy: [{ Field: 'Amount', Direction: 'DESC' }],
    });

    expect(rq.RunQuery).toHaveBeenCalledWith(
      expect.objectContaining({
        QueryID: approvedQuery.ID,
        MaxRows: 25,
        StartRow: 0,
        OrderBy: [{ Field: 'Amount', Direction: 'DESC' }],
      }),
      md.CurrentUser,
    );
  });
});
