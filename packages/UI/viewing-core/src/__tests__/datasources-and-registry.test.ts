import { describe, it, expect, vi } from 'vitest';
import {
  EntityFieldInfo,
  EntityInfo,
  EntityPermissionInfo,
  FieldPermissionAccess,
  QueryFieldInfo,
  QueryInfo,
  QueryPermissionInfo,
  UserInfo,
  type EntityFieldPermissionInfo,
  type IMetadataProvider,
  type RunQueryResult,
  type RunViewParams,
  type RunViewResult,
} from '@memberjunction/core';
import { MJViewTypeEntity } from '@memberjunction/core-entities';
import { BUILT_IN_VIEW_TYPE_NAMES, type IDisplayConfiguration } from '@memberjunction/display-core';
import {
  EntitySchemaAdapter,
  RuntimeSchemaAdapter,
  ViewTypeRegistryCore,
} from '../index.js';
import {
  EntityViewDataSource,
  RuntimeDataSource,
  SavedQueryDataSource,
} from '../datasources/index.js';

function makeUser(roleId: string, roleName: string): UserInfo {
  return new UserInfo(undefined, {
    ID: '22222222-2222-4222-8222-222222222222',
    Name: 'Analyst',
    Email: 'analyst@example.com',
    UserRoles: [{ ID: 'ur-1', UserID: '22222222-2222-4222-8222-222222222222', RoleID: roleId, Role: roleName }],
  });
}

function makeViewTypeEntity(id: string, driverClass: string, isActive = true): MJViewTypeEntity {
  const entityInfo = new EntityInfo({ ID: 'vt-entity', Name: 'MJ: View Types' });
  Object.defineProperty(entityInfo, 'Fields', {
    value: [
      new EntityFieldInfo({ ID: 'vt-f1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
      new EntityFieldInfo({ ID: 'vt-f2', Name: 'DriverClass', Type: 'nvarchar' }),
      new EntityFieldInfo({ ID: 'vt-f3', Name: 'IsActive', Type: 'bit' }),
    ],
    configurable: true,
  });
  const row = new MJViewTypeEntity(entityInfo);
  row.ID = id;
  row.DriverClass = driverClass;
  row.IsActive = isActive;
  return row;
}

describe('IViewingDataSource implementations (L3 ./datasources)', () => {
  it('EntityViewDataSource runs views, strips FLS-denied fields/sorts, enforces Read/Update, and persists DisplayState', async () => {
    const roleId = '33333333-3333-4333-8333-333333333333';
    const user = makeUser(roleId, 'Reader');
    const entity = new EntityInfo({
      ID: 'ent-deals',
      Name: 'Deals',
      AllowAllRowsAPI: true,
      AllowUpdateAPI: true,
      EnableFieldLevelSecurity: true,
      Fields: [
        new EntityFieldInfo({ ID: 'd1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
        new EntityFieldInfo({
          ID: 'd2',
          Name: 'Title',
          Type: 'nvarchar',
          IsNameField: true,
          AllowUpdateAPI: true,
          FieldPermissions: [
            {
              EntityFieldID: 'd2',
              RoleID: roleId,
              ReadAccess: FieldPermissionAccess.Allow,
              UpdateAccess: FieldPermissionAccess.Allow,
              CreateAccess: FieldPermissionAccess.Allow,
            } as EntityFieldPermissionInfo,
          ],
        }),
        new EntityFieldInfo({
          ID: 'd3',
          Name: 'Commission',
          Type: 'money',
          AllowUpdateAPI: true,
          FieldPermissions: [
            {
              EntityFieldID: 'd3',
              RoleID: roleId,
              ReadAccess: FieldPermissionAccess.Deny,
              UpdateAccess: FieldPermissionAccess.Deny,
              CreateAccess: FieldPermissionAccess.Deny,
            } as EntityFieldPermissionInfo,
          ],
        }),
      ],
      Permissions: [
        new EntityPermissionInfo({
          EntityID: 'ent-deals',
          RoleID: roleId,
          Role: 'Reader',
          CanRead: true,
          CanUpdate: true,
        }),
      ],
    });

    const capturedParams: RunViewParams[] = [];
    const runner = vi.fn(async (params: RunViewParams): Promise<RunViewResult<Record<string, unknown>>> => {
      capturedParams.push(params);
      return {
        Success: true,
        Results: [{ ID: '1', Title: 'Enterprise Deal' }],
        RowCount: 1,
        TotalRowCount: 1,
        UserView: undefined,
        ErrorMessage: '',
        ExecutionTime: 12,
      };
    });

    const saveHook = vi.fn(async (_cfg: IDisplayConfiguration) => true);
    const ds = new EntityViewDataSource({
      Entity: entity,
      User: user,
      AlternateBaseView: 'Active',
      DefaultExtraFilter: "Status = 'Open'",
      RunViewRunner: runner,
      OnSaveDisplayConfiguration: saveHook,
    });

    expect(ds.SourceKind).toBe('entity');
    expect(ds.CanMutateField('Title')).toBe(true);
    expect(ds.CanMutateField('Commission')).toBe(false);
    expect(ds.CanMutateField('ID')).toBe(false);

    const res = await ds.Load({
      Fields: ['ID', 'Title', 'Commission'],
      Sort: [
        { field: 'Commission', direction: 'desc' },
        { field: 'Title', direction: 'asc' },
      ],
      MaxRows: 25,
    });

    expect(res.Success).toBe(true);
    expect(res.Rows).toHaveLength(1);
    expect(capturedParams[0].AlternateBaseView).toBe('Active');
    expect(capturedParams[0].Fields).toEqual(['ID', 'Title']);
    expect(capturedParams[0].OrderBy).toBe('Title ASC');

    const cfg: IDisplayConfiguration = {
      enabledViewTypeIds: ['Grid', 'Kanban'],
      universalSettings: { searchText: 'Enterprise' },
    };
    expect(await ds.SaveDisplayConfiguration(cfg)).toBe(true);
    expect(ds.GetDisplayConfiguration()).toEqual(cfg);
    expect(saveHook).toHaveBeenCalledWith(cfg);

    await ds.Refresh();
    expect(capturedParams[1].BypassCache).toBe(true);
  });

  it('SavedQueryDataSource enforces RunPermissions, hydrates RunQueryResult.Fields fallback, and filters client-side', async () => {
    const roleId = '44444444-4444-4444-8444-444444444444';
    const analyst = makeUser(roleId, 'Analyst');
    const unauthorized = makeUser('55555555-5555-4555-8555-555555555555', 'Guest');
    const queryPerm = new QueryPermissionInfo({ QueryID: 'q-rev', RoleID: roleId, Role: 'Analyst' });
    const provider = {
      Entities: [],
      QueryPermissions: [queryPerm],
      EntityByID: () => undefined,
      EntityByName: () => undefined,
    } as unknown as IMetadataProvider;

    const query = new QueryInfo(
      {
        ID: 'q-rev',
        Name: 'Revenue By Region',
        Fields: [],
      },
      provider,
    );

    const deniedDs = new SavedQueryDataSource({
      Query: query,
      Provider: provider,
      User: unauthorized,
      RunQueryRunner: vi.fn(),
    });
    const deniedResult = await deniedDs.Load();
    expect(deniedResult.Success).toBe(false);
    expect(deniedResult.ErrorMessage).toContain('permission');

    const runner = vi.fn(async (): Promise<RunQueryResult> => ({
      QueryID: 'q-rev',
      QueryName: 'Revenue By Region',
      Success: true,
      Results: [
        { Region: 'North', Amount: 100 },
        { Region: 'South', Amount: 350 },
        { Region: 'West', Amount: 200 },
      ],
      RowCount: 3,
      TotalRowCount: 3,
      ExecutionTime: 18,
      ErrorMessage: '',
      Fields: [
        { Name: 'Region', SQLBaseType: 'nvarchar', Sequence: 1 },
        { Name: 'Amount', SQLBaseType: 'money', IsSummary: true, Sequence: 2 },
      ],
    }));

    const ds = new SavedQueryDataSource({
      Query: query,
      Provider: provider,
      User: analyst,
      DefaultParameters: { Year: 2026 },
      RunQueryRunner: runner,
    });

    expect(ds.Capabilities.SupportsParameters).toBe(true);
    expect(ds.CanMutateField('Amount')).toBe(false);

    const res = await ds.Load({
      Parameters: { Quarter: 4 },
      ClientFilter: {
        logic: 'and',
        filters: [{ field: 'Amount', operator: 'gte', value: 200 }],
      },
      Sort: [{ field: 'Amount', direction: 'desc' }],
    });

    expect(res.Success).toBe(true);
    expect(res.Rows.map((r) => r['Region'])).toEqual(['South', 'West']);
    expect(res.Schema.Fields.find((f) => f.Name === 'Amount')?.Format?.Kind).toBe('currency');
    expect(runner).toHaveBeenCalledWith(
      expect.objectContaining({
        QueryID: 'q-rev',
        Parameters: { Year: 2026, Quarter: 4 },
      }),
      analyst,
    );
  });

  it('RuntimeDataSource supports async loader, composite filters, sorting, paging, and error handling', async () => {
    const ds = new RuntimeDataSource({
      Name: 'Items',
      Rows: [
        { ID: '1', Name: 'Alpha', Category: 'Core', Score: 10, Note: null },
        { ID: '2', Name: 'Beta', Category: 'Core', Score: 30, Note: 'ok' },
        { ID: '3', Name: 'Gamma', Category: 'Edge', Score: 20, Note: 'ok' },
      ],
    });

    const filtered = await ds.Load({
      ClientFilter: {
        logic: 'or',
        filters: [
          { field: 'Score', operator: 'gt', value: 25 },
          { field: 'Note', operator: 'isnull', value: null },
        ],
      },
      Sort: [{ field: 'Score', direction: 'desc' }],
      StartRow: 0,
      MaxRows: 1,
    });

    expect(filtered.Success).toBe(true);
    expect(filtered.TotalRowCount).toBe(2);
    expect(filtered.Rows[0]['Name']).toBe('Beta');

    const failingDs = new RuntimeDataSource({
      Name: 'Broken',
      Loader: async () => {
        throw new Error('upstream failure');
      },
    });
    const failed = await failingDs.Load();
    expect(failed.Success).toBe(false);
    expect(failed.ErrorMessage).toContain('upstream failure');
  });

  it('SavedQueryDataSource pushes Sort to SQL OrderBy with server pagination intact, fetches unpaged for SearchText/ClientFilter, and flags server caps', async () => {
    const allRows = Array.from({ length: 500 }, (_, i) => ({
      N: i,
      Label: i % 10 === 0 ? `Special-${i}` : `Item-${i}`,
    }));
    const query = new QueryInfo({ ID: 'q-paged', Name: 'Paged Items', Fields: [] });
    const capturedParams: Array<{ StartRow?: number; MaxRows?: number; OrderBy?: Array<{ Field: string; Direction: 'ASC' | 'DESC' }> }> = [];

    const fullRunner = vi.fn(async (params: { StartRow?: number; MaxRows?: number; OrderBy?: Array<{ Field: string; Direction: 'ASC' | 'DESC' }> }): Promise<RunQueryResult> => {
      capturedParams.push(params);
      const working = [...allRows];
      if (params.OrderBy && params.OrderBy.length > 0) {
        const [{ Field, Direction }] = params.OrderBy;
        working.sort((a, b) => {
          const av = (a as Record<string, unknown>)[Field] as number;
          const bv = (b as Record<string, unknown>)[Field] as number;
          return Direction === 'DESC' ? bv - av : av - bv;
        });
      }
      const start = params.StartRow ?? 0;
      const slice = typeof params.MaxRows === 'number'
        ? working.slice(start, start + params.MaxRows)
        : working.slice(start);
      return {
        QueryID: 'q-paged',
        QueryName: 'Paged Items',
        Success: true,
        Results: slice,
        RowCount: slice.length,
        TotalRowCount: allRows.length,
        ExecutionTime: 5,
        ErrorMessage: '',
      };
    });

    const ds = new SavedQueryDataSource({ Query: query, RunQueryRunner: fullRunner });
    expect(ds.Capabilities.SupportsServerSort).toBe(true);

    // Sort-only load keeps server pagination intact and forwards OrderBy to SQL
    const sortedPage1 = await ds.Load({ MaxRows: 50, Sort: [{ field: 'N', direction: 'desc' }] });
    expect(capturedParams[0].MaxRows).toBe(50);
    expect(capturedParams[0].OrderBy).toEqual([{ Field: 'N', Direction: 'DESC' }]);
    expect(sortedPage1.TotalRowCount).toBe(500);
    expect(sortedPage1.RowCount).toBe(50);
    expect(sortedPage1.Rows[0]['N']).toBe(499);
    expect(sortedPage1.Rows[49]['N']).toBe(450);
    expect(sortedPage1.IsTruncated).toBeUndefined();

    // Page 2 of server-sorted results preserves StartRow & MaxRows
    const sortedPage2 = await ds.Load({ StartRow: 50, MaxRows: 50, Sort: [{ field: 'N', direction: 'desc' }] });
    expect(capturedParams[1].StartRow).toBe(50);
    expect(capturedParams[1].MaxRows).toBe(50);
    expect(capturedParams[1].OrderBy).toEqual([{ Field: 'N', Direction: 'DESC' }]);
    expect(sortedPage2.TotalRowCount).toBe(500);
    expect(sortedPage2.RowCount).toBe(50);
    expect(sortedPage2.Rows[0]['N']).toBe(449);

    // SearchText still omits server pagination to find matches beyond page 1 (Special-40 + Special-400..490 => 11 matches)
    const searched = await ds.Load({ StartRow: 0, MaxRows: 10, SearchText: 'Special-4' });
    expect(capturedParams[2].StartRow).toBeUndefined();
    expect(capturedParams[2].MaxRows).toBeUndefined();
    expect(searched.TotalRowCount).toBe(11);
    expect(searched.RowCount).toBe(10);
    expect(searched.Rows[0]['N']).toBe(40);
    expect(searched.Rows[1]['N']).toBe(400);

    // Empty refinement preserves server pagination and omits OrderBy
    const unrefined = await ds.Load({
      StartRow: 50,
      MaxRows: 50,
      SearchText: '   ',
      ClientFilter: { logic: 'and', filters: [] },
      Sort: [],
    });
    expect(capturedParams[3].StartRow).toBe(50);
    expect(capturedParams[3].MaxRows).toBe(50);
    expect(capturedParams[3].OrderBy).toBeUndefined();
    expect(unrefined.TotalRowCount).toBe(500);
    expect(unrefined.RowCount).toBe(50);
    expect(unrefined.Rows[0]['N']).toBe(50);

    // Server cap during client refinement (SearchText) flags truncation instead of reporting subset count as exact total
    const cappedRunner = vi.fn(async (): Promise<RunQueryResult> => ({
      QueryID: 'q-paged',
      QueryName: 'Paged Items',
      Success: true,
      Results: allRows.slice(0, 100),
      RowCount: 100,
      TotalRowCount: 500,
      ExecutionTime: 5,
      ErrorMessage: '',
    }));
    const cappedDs = new SavedQueryDataSource({ Query: query, RunQueryRunner: cappedRunner });
    const cappedRes = await cappedDs.Load({ MaxRows: 50, SearchText: 'Item-' });
    expect(cappedRes.IsTruncated).toBe(true);
    expect(cappedRes.TotalRowCountIsLowerBound).toBe(true);
    expect(cappedRes.WarningMessage).toContain('100');
    expect(cappedRes.WarningMessage).toContain('500');
    expect(cappedRes.RowCount).toBe(50);
    expect(cappedRes.TotalRowCount).toBe(90);
  });

  it('EntityViewDataSource fetches unpaged rows when ClientFilter has predicates, handles empty ClientFilter, and flags capped fetches', async () => {
    const allRows = Array.from({ length: 5000 }, (_, i) => ({
      ID: String(i),
      Bucket: i % 10 === 0 ? 'Match' : 'Other',
      N: i,
    }));
    const entity = new EntityInfo({
      ID: 'ent-big',
      Name: 'BigItems',
      AllowAllRowsAPI: true,
      Fields: [
        new EntityFieldInfo({ ID: 'b1', Name: 'ID', Type: 'nvarchar', IsPrimaryKey: true }),
        new EntityFieldInfo({ ID: 'b2', Name: 'Bucket', Type: 'nvarchar' }),
        new EntityFieldInfo({ ID: 'b3', Name: 'N', Type: 'int' }),
      ],
    });
    const capturedParams: RunViewParams[] = [];

    const fullRunner = vi.fn(async (params: RunViewParams): Promise<RunViewResult<Record<string, unknown>>> => {
      capturedParams.push(params);
      const start = params.StartRow ?? 0;
      const slice = typeof params.MaxRows === 'number'
        ? allRows.slice(start, start + params.MaxRows)
        : allRows.slice(start);
      return {
        Success: true,
        Results: slice,
        RowCount: slice.length,
        TotalRowCount: allRows.length,
        ExecutionTime: 7,
        ErrorMessage: '',
      };
    });

    const ds = new EntityViewDataSource({ Entity: entity, RunViewRunner: fullRunner });

    // Reviewer probe: 5000 rows, ClientFilter matches 500 rows (1 in 10), MaxRows 50
    const filteredPage1 = await ds.Load({
      StartRow: 0,
      MaxRows: 50,
      ClientFilter: {
        logic: 'and',
        filters: [{ field: 'Bucket', operator: 'eq', value: 'Match' }],
      },
    });
    expect(capturedParams[0].StartRow).toBeUndefined();
    expect(capturedParams[0].MaxRows).toBeUndefined();
    expect(filteredPage1.TotalRowCount).toBe(500);
    expect(filteredPage1.RowCount).toBe(50);
    expect(filteredPage1.Rows[0]['N']).toBe(0);
    expect(filteredPage1.Rows[49]['N']).toBe(490);
    expect(filteredPage1.IsTruncated).toBeUndefined();

    // Page 2 of filtered results
    const filteredPage2 = await ds.Load({
      StartRow: 50,
      MaxRows: 50,
      ClientFilter: {
        logic: 'and',
        filters: [{ field: 'Bucket', operator: 'eq', value: 'Match' }],
      },
    });
    expect(filteredPage2.TotalRowCount).toBe(500);
    expect(filteredPage2.RowCount).toBe(50);
    expect(filteredPage2.Rows[0]['N']).toBe(500);

    // Non-null empty ClientFilter (and nested empty group) preserves server paging and TotalRowCount 5000
    const emptyFilter = await ds.Load({
      StartRow: 0,
      MaxRows: 50,
      ClientFilter: { logic: 'and', filters: [{ logic: 'or', filters: [] }] },
    });
    expect(capturedParams[2].StartRow).toBe(0);
    expect(capturedParams[2].MaxRows).toBe(50);
    expect(emptyFilter.RowCount).toBe(50);
    expect(emptyFilter.TotalRowCount).toBe(5000);

    // Server cap (e.g. UserViewMaxRows) during ClientFilter flags truncation instead of reporting exact total
    const cappedRunner = vi.fn(async (): Promise<RunViewResult<Record<string, unknown>>> => ({
      Success: true,
      Results: allRows.slice(0, 1000),
      RowCount: 1000,
      TotalRowCount: 5000,
      ExecutionTime: 9,
      ErrorMessage: '',
    }));
    const cappedDs = new EntityViewDataSource({ Entity: entity, RunViewRunner: cappedRunner });
    const cappedRes = await cappedDs.Load({
      StartRow: 0,
      MaxRows: 50,
      ClientFilter: {
        logic: 'and',
        filters: [{ field: 'Bucket', operator: 'eq', value: 'Match' }],
      },
    });
    expect(cappedRes.IsTruncated).toBe(true);
    expect(cappedRes.TotalRowCountIsLowerBound).toBe(true);
    expect(cappedRes.TotalRowCount).toBe(100);
    expect(cappedRes.RowCount).toBe(50);
    expect(cappedRes.WarningMessage).toContain('1000');
    expect(cappedRes.WarningMessage).toContain('5000');
  });
});

describe('ViewTypeRegistryCore 13-modality schema-driven availability', () => {
  it('evaluates all 13 built-in modalities including Gantt, Graph, and Hierarchy', () => {
    const richSchema = RuntimeSchemaAdapter.FromRecords([
      {
        ID: '1',
        Title: 'Launch',
        Status: 'Active',
        StartDate: '2026-01-01',
        EndDate: '2026-01-15',
        ParentID: null,
        SourceID: 'a',
        TargetID: 'b',
        Lat: 30.26,
        Lng: -97.74,
        Embedding: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8],
        Amount: 1000,
      },
    ]);

    const availability = ViewTypeRegistryCore.Instance.EvaluateAvailabilityForSchema(richSchema);
    for (const name of BUILT_IN_VIEW_TYPE_NAMES) {
      expect(availability[name].Available).toBe(true);
    }
    expect(BUILT_IN_VIEW_TYPE_NAMES).toHaveLength(13);
    expect(ViewTypeRegistryCore.Instance.IsAvailableFor(richSchema, 'Gantt')).toBe(true);
    expect(ViewTypeRegistryCore.Instance.IsAvailableFor(richSchema, 'Graph')).toBe(true);
    expect(ViewTypeRegistryCore.Instance.IsAvailableFor(richSchema, 'Hierarchy')).toBe(true);

    const viewTypeRows = BUILT_IN_VIEW_TYPE_NAMES.map((name, idx) =>
      makeViewTypeEntity(`vt-${idx}`, `${name}ViewType`, true),
    );
    const matched = ViewTypeRegistryCore.ResolveAvailableRowsForSchema(viewTypeRows, richSchema);
    expect(matched).toHaveLength(13);
  });

  it('prevents FLS-denied fields from unlocking Map, Gantt, Graph, Hierarchy, or Cluster', () => {
    const roleId = '66666666-6666-4666-8666-666666666666';
    const user = makeUser(roleId, 'Restricted');
    const entId = 'CCCCCCCC-CCCC-4CCC-8CCC-CCCCCCCCCCCC';

    const entity = new EntityInfo({
      ID: entId,
      Name: 'Sensitive',
      EnableFieldLevelSecurity: true,
      Fields: [
        new EntityFieldInfo({ ID: 's1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true }),
        new EntityFieldInfo({ ID: 's2', Name: 'Name', Type: 'nvarchar', IsNameField: true }),
        new EntityFieldInfo({
          ID: 's3',
          Name: 'ParentID',
          Type: 'uniqueidentifier',
          RelatedEntityID: entId,
          FieldPermissions: [
            {
              EntityFieldID: 's3',
              RoleID: roleId,
              ReadAccess: FieldPermissionAccess.Deny,
              UpdateAccess: FieldPermissionAccess.Deny,
              CreateAccess: FieldPermissionAccess.Deny,
            } as EntityFieldPermissionInfo,
          ],
        }),
        new EntityFieldInfo({
          ID: 's4',
          Name: 'StartDate',
          Type: 'date',
          FieldPermissions: [
            {
              EntityFieldID: 's4',
              RoleID: roleId,
              ReadAccess: FieldPermissionAccess.Deny,
              UpdateAccess: FieldPermissionAccess.Deny,
              CreateAccess: FieldPermissionAccess.Deny,
            } as EntityFieldPermissionInfo,
          ],
        }),
        new EntityFieldInfo({
          ID: 's5',
          Name: 'Lat',
          Type: 'float',
          ExtendedType: 'GeoLatitude',
          FieldPermissions: [
            {
              EntityFieldID: 's5',
              RoleID: roleId,
              ReadAccess: FieldPermissionAccess.Deny,
              UpdateAccess: FieldPermissionAccess.Deny,
              CreateAccess: FieldPermissionAccess.Deny,
            } as EntityFieldPermissionInfo,
          ],
        }),
        new EntityFieldInfo({
          ID: 's6',
          Name: 'Lng',
          Type: 'float',
          ExtendedType: 'GeoLongitude',
          FieldPermissions: [
            {
              EntityFieldID: 's6',
              RoleID: roleId,
              ReadAccess: FieldPermissionAccess.Deny,
              UpdateAccess: FieldPermissionAccess.Deny,
              CreateAccess: FieldPermissionAccess.Deny,
            } as EntityFieldPermissionInfo,
          ],
        }),
      ],
      Permissions: [
        new EntityPermissionInfo({
          EntityID: entId,
          RoleID: roleId,
          Role: 'Restricted',
          CanRead: true,
        }),
      ],
    });

    const restrictedSchema = EntitySchemaAdapter.FromEntity(entity, { User: user });
    const availability = ViewTypeRegistryCore.Instance.EvaluateAvailabilityForSchema(restrictedSchema);
    expect(availability.Grid.Available).toBe(true);
    expect(availability.Cards.Available).toBe(true);
    expect(availability.Hierarchy.Available).toBe(false);
    expect(availability.Gantt.Available).toBe(false);
    expect(availability.Timeline.Available).toBe(false);
    expect(availability.Calendar.Available).toBe(false);
    expect(availability.Map.Available).toBe(false);
  });
});
