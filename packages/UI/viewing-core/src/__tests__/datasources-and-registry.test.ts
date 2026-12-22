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
