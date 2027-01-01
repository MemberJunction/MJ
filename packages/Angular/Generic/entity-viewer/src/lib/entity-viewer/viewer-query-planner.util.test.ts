import { describe, expect, it, vi } from 'vitest';
import { CompositeKey, EntityInfo, UserInfo, type EntityFieldInfo } from '@memberjunction/core';
import type { IViewRenderer } from '../view-types/view-type.contracts';
import { ChartViewType } from '../view-types/descriptors/chart-view-type';
import { PivotViewType } from '../view-types/descriptors/pivot-view-type';
import {
  ComputeFieldsSignature,
  CreateViewerQueryCursorState,
  PlanEntityViewerQuery,
  RecordEntityViewerLoadOutcome,
  ResetViewerQueryCursorState,
  ResolveRendererRequiredFields,
} from './viewer-query-planner.util';

function makeSinglePkEntity(fields?: Array<Partial<EntityFieldInfo>>): EntityInfo {
  return new EntityInfo({
    ID: 'E0000200-0000-0000-0000-000000000200',
    Name: 'Contacts',
    Status: 'Active',
    BaseTable: 'Contact',
    BaseView: 'vwContacts',
    Fields: fields ?? [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'FullName', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, DefaultInView: true, Sequence: 1 },
      { ID: 'F3', Name: 'Email', Type: 'nvarchar', Length: 200, AllowsNull: true, DefaultInView: true, Sequence: 2 },
      { ID: 'F4', Name: 'Notes', Type: 'nvarchar', Length: -1, AllowsNull: true, DefaultInView: false, Sequence: 3 },
      { ID: 'F5', Name: 'Avatar', Type: 'varbinary', Length: -1, AllowsNull: true, Sequence: 4 },
      { ID: 'F6', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', AllowsNull: false, Sequence: 5 },
    ],
  });
}

function makeCompositePkEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E0000201-0000-0000-0000-000000000201',
    Name: 'UserRoles',
    Status: 'Active',
    BaseTable: 'UserRole',
    BaseView: 'vwUserRoles',
    Fields: [
      { ID: 'F1', Name: 'UserID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'RoleID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F3', Name: 'RoleName', Type: 'nvarchar', Length: 100, AllowsNull: false, DefaultInView: true },
    ],
  });
}

describe('viewer-query-planner.util', () => {
  it.each<'field-security' | 'declared-column'>(['field-security', 'declared-column'])(
    'leaves a %s-withheld column out of the full field list when the renderer names no fields',
    (kind) => {
      const entity = makeSinglePkEntity();
      if (kind === 'field-security') {
        entity.EnableFieldLevelSecurity = true;
        vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['email']));
      } else {
        Object.defineProperty(entity, 'HasDeclaredColumns', { get: () => true, configurable: true });
        vi.spyOn(entity, 'GetDeclaredColumnWithheldFields').mockReturnValue(new Set(['email']));
      }
      const fullRenderer: Partial<IViewRenderer> = { GetRequiredFields: () => null };

      const planned = PlanEntityViewerQuery({
        EntityInfo: entity,
        User: { ID: 'u-1', Name: 'Alice' } as UserInfo,
        ActiveRenderer: fullRenderer,
        ActiveViewTypeKey: 'CardsViewType',
        PageIndex: 0,
        PageSize: 50,
        LoadAll: false,
        LoadAllMaxRows: 10000,
        State: CreateViewerQueryCursorState(),
      });

      expect(planned.DataParams.Fields).toEqual(['ID', 'FullName', 'Notes', '__mj_UpdatedAt']);
    },
  );

  it('emits columnar WireFormat, narrows Grid Fields via GetRequiredFields, and preserves PK & __mj_UpdatedAt', () => {
    const entity = makeSinglePkEntity();
    const state = CreateViewerQueryCursorState();
    const gridRenderer: Partial<IViewRenderer> = {
      GetRequiredFields: () => ['ID', 'FullName', '__mj_UpdatedAt'],
    };

    const planned = PlanEntityViewerQuery({
      EntityInfo: entity,
      User: { ID: 'u-1', Name: 'Alice' } as UserInfo,
      ActiveRenderer: gridRenderer,
      ActiveViewTypeKey: 'GridViewType',
      PageIndex: 0,
      PageSize: 50,
      LoadAll: false,
      LoadAllMaxRows: 10000,
      State: state,
    });

    expect(planned.Plan.WireFormat).toBe('columnar');
    expect(planned.DataParams.SkipTotalRowCount).toBe(true);
    expect(planned.CountParams).not.toBeNull();
    expect(planned.DataParams.Fields).toEqual(expect.arrayContaining(['ID', 'FullName', '__mj_UpdatedAt']));
    expect(planned.DataParams.Fields).not.toContain('Avatar');
    expect(planned.DataParams.Fields).not.toContain('Notes');
  });

  it('uses AfterKey cursor and skips CountParams (SkipTotalRowCount:true) on sequential page-2 turns for single-PK PK-only sorts', () => {
    const entity = makeSinglePkEntity();
    const state = CreateViewerQueryCursorState();

    const page0 = PlanEntityViewerQuery({
      EntityInfo: entity,
      OrderBy: 'ID ASC',
      ActiveViewTypeKey: 'GridViewType',
      PageIndex: 0,
      PageSize: 25,
      LoadAll: false,
      LoadAllMaxRows: 10000,
      State: state,
    });

    expect(page0.Plan.PaginationMode).toBe('offset');
    expect(page0.CountParams).not.toBeNull();

    RecordEntityViewerLoadOutcome(state, {
      EntityInfo: entity,
      Planned: page0,
      OrderBy: 'ID ASC',
      PageIndex: 0,
      LoadAll: false,
      Records: [{ ID: 'aaaaaaaa-0000-0000-0000-000000000025', FullName: 'Row 25' }],
      TotalRowCount: 150,
    });

    const page1 = PlanEntityViewerQuery({
      EntityInfo: entity,
      OrderBy: 'ID ASC',
      ActiveViewTypeKey: 'GridViewType',
      PageIndex: 1,
      PageSize: 25,
      LoadAll: false,
      LoadAllMaxRows: 10000,
      State: state,
    });

    expect(page1.Plan.PaginationMode).toBe('keyset');
    expect(page1.Plan.ReusedCachedCount).toBe(true);
    expect(page1.CountParams).toBeNull();
    expect(page1.DataParams.SkipTotalRowCount).toBe(true);
    expect(page1.DataParams.AfterKey).toBeInstanceOf(CompositeKey);
    expect(page1.DataParams.AfterKey?.KeyValuePairs[0]).toEqual({
      FieldName: 'ID',
      Value: 'aaaaaaaa-0000-0000-0000-000000000025',
    });
  });

  it('strictly falls back to StartRow offset for non-PK OrderBy and composite-PK entities (never triggering AfterKeyNotSupportedError)', () => {
    const singlePk = makeSinglePkEntity();
    const state1 = CreateViewerQueryCursorState();
    state1.PageTailKeys.set(0, CompositeKey.FromObject({ ID: 'row-25' }));
    state1.SortKey = 'fullname asc';

    const nonPkSortPlan = PlanEntityViewerQuery({
      EntityInfo: singlePk,
      OrderBy: 'FullName ASC',
      ActiveViewTypeKey: 'GridViewType',
      PageIndex: 1,
      PageSize: 25,
      LoadAll: false,
      LoadAllMaxRows: 10000,
      State: state1,
    });

    expect(nonPkSortPlan.Plan.PaginationMode).toBe('offset');
    expect(nonPkSortPlan.DataParams.AfterKey).toBeUndefined();
    expect(nonPkSortPlan.DataParams.StartRow).toBe(25);

    const compositePk = makeCompositePkEntity();
    const state2 = CreateViewerQueryCursorState();
    state2.PageTailKeys.set(0, CompositeKey.FromObject({ UserID: 'u1', RoleID: 'r1' }));

    const compositePlan = PlanEntityViewerQuery({
      EntityInfo: compositePk,
      OrderBy: undefined,
      ActiveViewTypeKey: 'GridViewType',
      PageIndex: 1,
      PageSize: 25,
      LoadAll: false,
      LoadAllMaxRows: 10000,
      State: state2,
    });

    expect(compositePlan.Plan.PaginationMode).toBe('offset');
    expect(compositePlan.DataParams.AfterKey).toBeUndefined();
    expect(compositePlan.DataParams.StartRow).toBe(25);

    ResetViewerQueryCursorState(state2, true);
    expect(state2.CountFingerprint).toBeNull();
    expect(ComputeFieldsSignature(['ID', 'FullName'])).toBe('fullname,id');
  });

  it('auto-projects hidden FK fields referenced by dashboard, related-query, and related-view detail panels while keeping them out of visible columns and ignoring invalid names', () => {
    const memberEntity = makeSinglePkEntity([
      { Name: 'ID', IsPrimaryKey: true, DefaultInView: false, Type: 'uniqueidentifier', IsBinaryFieldType: false },
      { Name: 'MemberNumber', IsPrimaryKey: false, DefaultInView: true, Type: 'nvarchar', IsBinaryFieldType: false },
      { Name: 'Person', IsPrimaryKey: false, DefaultInView: true, Type: 'nvarchar', IsBinaryFieldType: false },
      { Name: 'PersonID', IsPrimaryKey: false, DefaultInView: false, Type: 'uniqueidentifier', IsBinaryFieldType: false },
      { Name: 'OrganizationID', IsPrimaryKey: false, DefaultInView: false, Type: 'uniqueidentifier', IsBinaryFieldType: false },
      { Name: 'CountryCode', IsPrimaryKey: false, DefaultInView: false, Type: 'nvarchar', IsBinaryFieldType: false },
      { Name: 'AccountID', IsPrimaryKey: false, DefaultInView: false, Type: 'uniqueidentifier', IsBinaryFieldType: false },
      { Name: 'SecretToken', IsPrimaryKey: false, DefaultInView: false, Type: 'nvarchar', IsBinaryFieldType: false },
      { Name: '__mj_UpdatedAt', IsPrimaryKey: false, DefaultInView: false, Type: 'datetimeoffset', IsBinaryFieldType: false },
    ]);
    memberEntity.GetDeniedReadFields = () => new Set(['SecretToken']);

    const savedView = {
      ID: '75850001-0001-4000-8000-000000000002',
      Columns: [
        { Name: 'MemberNumber', hidden: false },
        { Name: 'Person', hidden: false },
        { Name: 'PersonID', hidden: true },
      ],
      DisplayState: JSON.stringify({
        viewTypeConfigs: [
          {
            viewTypeId: 'Grid',
            config: {
              masterDetail: {
                enabled: true,
                panels: [
                  {
                    id: 'member-360',
                    type: 'dashboard',
                    dashboardId: '11111111-1111-4111-8111-111111111111',
                    boundEntityName: 'MJ_BizApps_Common: People',
                    sourceForeignKeyField: 'PersonID',
                    propertyBindings: {
                      OrgParam: 'OrganizationID',
                      BadParam: 'NonExistentColumn',
                      DeniedParam: 'SecretToken',
                    },
                  },
                  {
                    id: 'orders-query',
                    type: 'related-query',
                    queryId: '22222222-2222-4222-8222-222222222222',
                    parameterBindings: [
                      { parameterName: 'Country', source: 'row-field', parentField: 'CountryCode' },
                    ],
                  },
                  {
                    id: 'related-orders',
                    type: 'related-view',
                    relatedEntityName: 'Orders',
                    foreignKeyField: 'AccountID',
                    parentKeyField: 'AccountID',
                  },
                ],
              },
            },
          },
        ],
      }),
    } as never;

    const planned = PlanEntityViewerQuery({
      EntityInfo: memberEntity,
      User: { ID: 'user-1' } as never,
      ViewEntity: savedView,
      GridState: {
        columnSettings: [
          { Name: 'MemberNumber', hidden: false },
          { Name: 'Person', hidden: false },
        ],
      } as never,
      ActiveViewTypeKey: 'GridViewType',
      PageIndex: 0,
      PageSize: 50,
      LoadAll: false,
      LoadAllMaxRows: 10000,
      State: CreateViewerQueryCursorState(),
    });

    // RunView.Fields auto-projects PersonID, OrganizationID, CountryCode, AccountID
    expect(planned.DataParams.Fields).toEqual(
      expect.arrayContaining(['ID', 'MemberNumber', 'Person', 'PersonID', 'OrganizationID', 'CountryCode', 'AccountID', '__mj_UpdatedAt']),
    );
    // Invalid/non-existent fields and FLS-denied fields are strictly excluded
    expect(planned.DataParams.Fields).not.toContain('NonExistentColumn');
    expect(planned.DataParams.Fields).not.toContain('SecretToken');
  });

  it('narrows Combo Chart DataParams.Fields strictly to PK + configured chart fields even before renderer mounts (no SELECT * or DefaultInView bloat)', () => {
    const orderEntity = makeSinglePkEntity([
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false },
      { ID: 'F2', Name: 'OrderNumber', Type: 'nvarchar', Length: 50, IsNameField: true, DefaultInView: true },
      { ID: 'F3', Name: 'OrderDate', Type: 'datetimeoffset', DefaultInView: true },
      { ID: 'F4', Name: 'TotalGross', Type: 'decimal', DefaultInView: true },
      { ID: 'F5', Name: 'CustomerName', Type: 'nvarchar', Length: 200, DefaultInView: true },
      { ID: 'F6', Name: 'BillingAddress', Type: 'nvarchar', Length: 500, DefaultInView: true },
      { ID: 'F7', Name: 'ShippingAddress', Type: 'nvarchar', Length: 500, DefaultInView: true },
      { ID: 'F8', Name: 'InternalNotes', Type: 'nvarchar', Length: -1, DefaultInView: false },
      { ID: 'F9', Name: '__mj_UpdatedAt', Type: 'datetimeoffset', DefaultInView: false },
    ]);

    const comboConfig = {
      chartType: 'combo',
      categoryField: 'OrderDate',
      valueField: 'TotalGross',
      secondaryValueField: 'TotalGross',
      dateBucket: 'month',
      op: 'sum',
      secondaryOp: 'avg',
    };

    const planned = PlanEntityViewerQuery({
      EntityInfo: orderEntity,
      ActiveRenderer: null, // Simulates pre-mount and <mj-data-viewer> rendering path
      ActiveDescriptor: new ChartViewType(),
      ActiveViewTypeKey: 'ChartViewType',
      ActiveViewTypeConfig: comboConfig,
      GridState: {
        columnSettings: [
          { Name: 'OrderNumber', hidden: false },
          { Name: 'CustomerName', hidden: false },
          { Name: 'BillingAddress', hidden: false },
          { Name: 'ShippingAddress', hidden: false },
        ],
      } as never,
      PageIndex: 0,
      PageSize: 100,
      LoadAll: true,
      LoadAllMaxRows: 10000,
      State: CreateViewerQueryCursorState(),
    });

    expect(planned.DataParams.Fields).toEqual(['ID', 'OrderDate', 'TotalGross']);
    expect(planned.FieldsSignature).toBe('id,orderdate,totalgross');
    expect(planned.FieldsSignature).not.toBe('*');

    // Works identically when ActiveDescriptor is omitted and config comes from ViewEntity.DisplayState
    const fromSavedView = PlanEntityViewerQuery({
      EntityInfo: orderEntity,
      ActiveRenderer: null,
      ActiveViewTypeKey: 'ChartViewType',
      ViewEntity: {
        ID: 'v-cheese',
        ViewTypeID: '11111111-1111-4111-8111-111111111111',
        DisplayState: JSON.stringify({
          viewTypeConfigs: [{ viewTypeId: '11111111-1111-4111-8111-111111111111', config: comboConfig }],
        }),
      } as never,
      PageIndex: 0,
      PageSize: 100,
      LoadAll: true,
      LoadAllMaxRows: 10000,
      State: CreateViewerQueryCursorState(),
    });
    expect(fromSavedView.DataParams.Fields).toEqual(['ID', 'OrderDate', 'TotalGross']);

    // Descriptor GetRequiredFields stays in sync
    expect(new ChartViewType().GetRequiredFields(orderEntity, comboConfig)).toEqual(['ID', 'OrderDate', 'TotalGross']);
  });

  it('narrows Pivot DataParams.Fields strictly to PK + configured row, column, and value fields', () => {
    const orderEntity = makeSinglePkEntity([
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false },
      { ID: 'F2', Name: 'Region', Type: 'nvarchar', Length: 50, DefaultInView: true },
      { ID: 'F3', Name: 'Status', Type: 'nvarchar', Length: 50, DefaultInView: true },
      { ID: 'F4', Name: 'TotalGross', Type: 'decimal', DefaultInView: true },
      { ID: 'F5', Name: 'WideDescription', Type: 'nvarchar', Length: -1, DefaultInView: true },
    ]);

    const pivotConfig = {
      rowFields: ['Region'],
      columnFields: ['Status'],
      values: [{ field: 'TotalGross', op: 'sum' as const }],
    };

    const planned = PlanEntityViewerQuery({
      EntityInfo: orderEntity,
      ActiveRenderer: null,
      ActiveDescriptor: new PivotViewType(),
      ActiveViewTypeKey: 'PivotViewType',
      ActiveViewTypeConfig: pivotConfig,
      PageIndex: 0,
      PageSize: 100,
      LoadAll: true,
      LoadAllMaxRows: 10000,
      State: CreateViewerQueryCursorState(),
    });

    expect(planned.DataParams.Fields).toEqual(['ID', 'Region', 'Status', 'TotalGross']);
    expect(planned.DataParams.Fields).not.toContain('WideDescription');
    expect(planned.FieldsSignature).toBe('id,region,status,totalgross');
    expect(new PivotViewType().GetRequiredFields(orderEntity, pivotConfig)).toEqual([
      'ID',
      'Region',
      'Status',
      'TotalGross',
    ]);
  });

  it('projects universalSettings clientFilter/sort and PlatformSQL OrderBy fields on narrowed Charts, and falls back to * when client search is active', () => {
    const orderEntity = makeSinglePkEntity([
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false },
      { ID: 'F2', Name: 'OrderDate', Type: 'datetimeoffset', DefaultInView: true },
      { ID: 'F3', Name: 'TotalGross', Type: 'decimal', DefaultInView: true },
      { ID: 'F4', Name: 'Status', Type: 'nvarchar', DefaultInView: true },
      { ID: 'F5', Name: 'Region', Type: 'nvarchar', DefaultInView: false },
      { ID: 'F6', Name: 'OrderNumber', Type: 'nvarchar', DefaultInView: true },
      { ID: 'F7', Name: 'WideNotes', Type: 'nvarchar', Length: -1, DefaultInView: false },
    ]);

    const comboConfig = {
      chartType: 'combo',
      categoryField: 'OrderDate',
      valueField: 'TotalGross',
      secondaryValueField: 'TotalGross',
      op: 'sum',
      secondaryOp: 'avg',
    };

    const withUniversalAndOrderBy = PlanEntityViewerQuery({
      EntityInfo: orderEntity,
      ActiveDescriptor: new ChartViewType(),
      ActiveViewTypeKey: 'ChartViewType',
      ActiveViewTypeConfig: comboConfig,
      OrderBy: { default: 'OrderNumber DESC', sqlserver: '[OrderNumber] DESC' },
      DisplayConfig: {
        universalSettings: {
          clientFilter: { logic: 'and', filters: [{ field: 'Status', operator: 'eq', value: 'Shipped' }] },
          sort: [{ field: 'Region', direction: 'asc' }],
        },
      },
      PageIndex: 0,
      PageSize: 100,
      LoadAll: true,
      LoadAllMaxRows: 10000,
      State: CreateViewerQueryCursorState(),
    });
    expect(withUniversalAndOrderBy.DataParams.Fields).toEqual([
      'ID',
      'OrderDate',
      'TotalGross',
      'OrderNumber',
      'Status',
      'Region',
    ]);
    expect(withUniversalAndOrderBy.DataParams.Fields).not.toContain('WideNotes');

    const withClientSearch = PlanEntityViewerQuery({
      EntityInfo: orderEntity,
      ActiveDescriptor: new ChartViewType(),
      ActiveViewTypeKey: 'ChartViewType',
      ActiveViewTypeConfig: comboConfig,
      ClientSearchActive: true,
      PageIndex: 0,
      PageSize: 100,
      LoadAll: true,
      LoadAllMaxRows: 10000,
      State: CreateViewerQueryCursorState(),
    });
    expect(withClientSearch.FieldsSignature).toBe('*');
    expect(withClientSearch.DataParams.Fields).toContain('WideNotes');
  });

  it('falls back to full non-binary fields (*) for auto-detect/partial Charts & Pivots and views declaring server Properties', () => {
    const orderEntity = makeSinglePkEntity([
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false },
      { ID: 'F2', Name: 'OrderDate', Type: 'datetimeoffset', DefaultInView: true },
      { ID: 'F3', Name: 'TotalGross', Type: 'decimal', DefaultInView: true },
      { ID: 'F4', Name: 'Notes', Type: 'nvarchar', Length: -1, DefaultInView: false },
      { ID: 'F5', Name: 'ReceiptBlob', Type: 'varbinary', Length: -1, IsBinaryFieldType: true },
    ]);

    // 1. Auto-detect Chart (no configured fields yet) -> null -> full non-binary fields
    const autoChart = PlanEntityViewerQuery({
      EntityInfo: orderEntity,
      ActiveDescriptor: new ChartViewType(),
      ActiveViewTypeKey: 'ChartViewType',
      ActiveViewTypeConfig: { chartType: 'bar' },
      PageIndex: 0,
      PageSize: 100,
      LoadAll: true,
      LoadAllMaxRows: 10000,
      State: CreateViewerQueryCursorState(),
    });
    expect(autoChart.FieldsSignature).toBe('*');
    expect(autoChart.DataParams.Fields).toEqual(['ID', 'OrderDate', 'TotalGross', 'Notes']);

    // 2. Partial Chart (categoryField only, missing valueField and op:'count') -> null -> full non-binary fields
    const partialChart = PlanEntityViewerQuery({
      EntityInfo: orderEntity,
      ActiveDescriptor: new ChartViewType(),
      ActiveViewTypeKey: 'ChartViewType',
      ActiveViewTypeConfig: { categoryField: 'OrderDate' },
      PageIndex: 0,
      PageSize: 100,
      LoadAll: true,
      LoadAllMaxRows: 10000,
      State: CreateViewerQueryCursorState(),
    });
    expect(partialChart.FieldsSignature).toBe('*');

    // 3. Partial Pivot (rowFields only) -> null -> full non-binary fields
    const partialPivot = PlanEntityViewerQuery({
      EntityInfo: orderEntity,
      ActiveDescriptor: new PivotViewType(),
      ActiveViewTypeKey: 'PivotViewType',
      ActiveViewTypeConfig: { rowFields: ['OrderDate'] },
      PageIndex: 0,
      PageSize: 100,
      LoadAll: true,
      LoadAllMaxRows: 10000,
      State: CreateViewerQueryCursorState(),
    });
    expect(partialPivot.FieldsSignature).toBe('*');

    // 4. Configured Chart on a View declaring server Properties -> null -> full non-binary fields
    const withServerProps = ResolveRendererRequiredFields({
      EntityInfo: orderEntity,
      ActiveDescriptor: new ChartViewType(),
      ActiveViewTypeKey: 'ChartViewType',
      ActiveViewTypeConfig: { chartType: 'combo', categoryField: 'OrderDate', valueField: 'TotalGross', secondaryValueField: 'TotalGross' },
      ViewEntity: {
        ID: 'v-props',
        PropertiesObject: [{ Name: 'MinOrder', Type: 'number', AllowOverride: true }],
      } as never,
    });
    expect(withServerProps).toBeNull();
  });
});
