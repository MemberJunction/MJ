import { describe, it, expect, vi } from 'vitest';
import {
  CompositeFilterDescriptor,
  EntityInfo,
  UserInfo,
} from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { MJUserViewEntityExtended, UserViewEngine } from '@memberjunction/core-entities';
import {
  BuildPureViewingUtilities,
  CreateInRealmViewingTransport,
  CreateViewingUtilities,
  StripDeniedFieldsFromUserViewInfo,
  ViewingHostTransport,
  ViewingMetadataSource,
  ViewingRunViewSource,
} from './viewing-utilities';
import { SimpleUserViewInfo } from '@memberjunction/interactive-component-types';

/**
 * How the restricted user is denied `deniedFieldName`: by field-level security, or as a
 * declared column withheld from them on an entity with no field security of its own,
 * which only the effective denied set (`GetEffectiveDeniedReadFields`) names.
 */
type DenialKind = 'field-security' | 'declared-column';

function createMockEntityWithFls(deniedFieldName: string = 'Salary', kind: DenialKind = 'field-security'): {
  entity: EntityInfo;
  restrictedUser: UserInfo;
  unrestrictedUser: UserInfo;
} {
  const adminRoleId = 'aaaaaaaa-0000-0000-0000-000000000001';
  const analystRoleId = 'aaaaaaaa-0000-0000-0000-000000000002';

  const restrictedUser = new UserInfo(undefined, {
    ID: 'bbbbbbbb-0000-0000-0000-000000000001',
    Name: 'Restricted Analyst',
    Email: 'analyst@example.com',
    UserRoles: [{ UserID: 'bbbbbbbb-0000-0000-0000-000000000001', RoleID: analystRoleId, Role: 'Analyst' }],
  });

  const unrestrictedUser = new UserInfo(undefined, {
    ID: 'bbbbbbbb-0000-0000-0000-000000000002',
    Name: 'Admin User',
    Email: 'admin@example.com',
    UserRoles: [{ UserID: 'bbbbbbbb-0000-0000-0000-000000000002', RoleID: adminRoleId, Role: 'Administrator' }],
  });

  const entity = new EntityInfo({
    ID: 'cccccccc-0000-0000-0000-000000000001',
    Name: 'Deals',
    BaseView: 'vwDeals',
    BaseTable: 'Deal',
    SchemaName: 'crm',
    EnableFieldLevelSecurity: kind === 'field-security',
    Fields: [
      {
        ID: 'dddddddd-0000-0000-0000-000000000001',
        EntityID: 'cccccccc-0000-0000-0000-000000000001',
        Name: 'ID',
        DisplayName: 'ID',
        Type: 'uniqueidentifier',
        IsPrimaryKey: true,
        Sequence: 1,
        DefaultInView: false,
      },
      {
        ID: 'dddddddd-0000-0000-0000-000000000002',
        EntityID: 'cccccccc-0000-0000-0000-000000000001',
        Name: 'Name',
        DisplayName: 'Deal Name',
        Type: 'nvarchar',
        IsNameField: true,
        Sequence: 2,
        DefaultInView: true,
      },
      {
        ID: 'dddddddd-0000-0000-0000-000000000003',
        EntityID: 'cccccccc-0000-0000-0000-000000000001',
        Name: 'Stage',
        DisplayName: 'Stage',
        Type: 'nvarchar',
        Sequence: 3,
        DefaultInView: true,
        ValueListType: 'List',
        EntityFieldValues: [
          { Value: 'Prospect', Sequence: 1 },
          { Value: 'Qualified', Sequence: 2 },
          { Value: 'Closed Won', Sequence: 3 },
        ],
      },
      {
        ID: 'dddddddd-0000-0000-0000-000000000004',
        EntityID: 'cccccccc-0000-0000-0000-000000000001',
        Name: 'Amount',
        DisplayName: 'Amount',
        Type: 'decimal',
        Sequence: 4,
        DefaultInView: true,
      },
      {
        ID: 'dddddddd-0000-0000-0000-000000000005',
        EntityID: 'cccccccc-0000-0000-0000-000000000001',
        Name: deniedFieldName,
        DisplayName: 'Commission Notes',
        Type: 'nvarchar',
        Sequence: 5,
        DefaultInView: true,
      },
    ],
    Permissions: [
      { RoleID: adminRoleId, CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true },
      { RoleID: analystRoleId, CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
    ],
  });

  const deniedFor = (user: UserInfo) =>
    UUIDsEqual(user.ID, restrictedUser.ID) ? new Set([deniedFieldName.toLowerCase()]) : new Set<string>();
  if (kind === 'field-security') {
    entity.GetDeniedReadFields = vi.fn(deniedFor);
  } else {
    Object.defineProperty(entity, 'HasDeclaredColumns', { get: () => true, configurable: true });
    entity.GetDeclaredColumnWithheldFields = vi.fn(deniedFor);
  }

  return { entity, restrictedUser, unrestrictedUser };
}

describe('viewing-utilities (@memberjunction/react-runtime)', () => {
  it('exposes pure viewing-core helpers for filter pills, kanban, pivot, cards, and formatting', () => {
    const { entity, unrestrictedUser } = createMockEntityWithFls('SecretMargin');
    const views = BuildPureViewingUtilities(unrestrictedUser);

    const filter: CompositeFilterDescriptor = {
      logic: 'and',
      filters: [
        { field: 'Stage', operator: 'eq', value: 'Qualified' },
        { field: 'Amount', operator: 'gte', value: 50000 },
      ],
    };

    const pills = views.BuildFilterPills(filter, { EntityInfo: entity });
    expect(pills).toHaveLength(2);
    expect(pills[0].Field).toBe('Stage');
    expect(pills[0].Removable).toBe(true);

    const nextFilter = views.RemoveFilterPill(filter, pills[0].Path);
    expect(nextFilter.filters).toHaveLength(1);

    const records = [
      { ID: '1', Name: 'Acme Expansion', Stage: 'Qualified', Amount: 75000, SecretMargin: 'Hidden-A' },
      { ID: '2', Name: 'Beta Renewal', Stage: 'Closed Won', Amount: 120000, SecretMargin: 'Hidden-B' },
      { ID: '3', Name: 'Gamma Trial', Stage: null, Amount: 15000, SecretMargin: 'Hidden-C' },
    ];

    const kanban = views.GroupForKanban(records, { GroupByField: 'Stage', WipLimits: { Qualified: 1 } }, entity);
    expect(kanban.RestrictedByFls).toBe(false);
    expect(kanban.TotalRecords).toBe(3);
    expect(kanban.Columns.some((c) => c.Key === 'Qualified' && c.Count === 1)).toBe(true);
    expect(kanban.Columns.some((c) => c.IsUnassigned && c.Count === 1)).toBe(true);

    const groupable = views.ResolveKanbanFields(entity);
    expect(groupable.some((f) => f.Name === 'Stage')).toBe(true);

    const pivot = views.AggregateForPivot(
      records,
      {
        RowFields: ['Stage'],
        ColumnFields: [],
        Values: [{ Field: 'Amount', Op: 'sum', Label: 'TotalRevenue' }],
      },
      entity,
    );
    expect(pivot.TotalInputRecords).toBe(3);
    expect(pivot.GrandTotals['TotalRevenue']).toBe(210000);
    expect(Array.isArray(pivot.Rows)).toBe(true);
    expect(pivot.Rows[0].Cells).not.toBeInstanceOf(Map);

    const template = views.GenerateCardTemplate(entity);
    expect(template).not.toBeNull();
    expect(template?.titleFields).toContain('Name');

    const amountField = entity.Fields.find((f) => f.Name === 'Amount');
    expect(views.FormatFieldValue(75000, amountField)).toBeTruthy();
  });

  it('enforces FLS suppression inside pure Kanban and Pivot projections for restricted users', () => {
    const { entity, restrictedUser } = createMockEntityWithFls('SecretMargin');
    const views = BuildPureViewingUtilities(restrictedUser);

    expect(entity.GetDeniedReadFields(restrictedUser).has('secretmargin')).toBe(true);

    const records = [
      { ID: '1', Name: 'Deal 1', Stage: 'Prospect', Amount: 1000, SecretMargin: '99%' },
    ];

    const deniedKanban = views.GroupForKanban(records, { GroupByField: 'SecretMargin' }, entity);
    expect(deniedKanban.RestrictedByFls).toBe(true);
    expect(deniedKanban.Columns).toEqual([]);

    const deniedPivot = views.AggregateForPivot(
      records,
      {
        RowFields: ['SecretMargin'],
        ColumnFields: [],
        Values: [{ Field: 'Amount', Op: 'sum' }],
      },
      entity,
    );
    expect(deniedPivot.OmittedFlsFields).toContain('SecretMargin');
    expect(deniedPivot.RowFields).toEqual([]);
  });

  it('strips FLS-denied fields from serialized UserView filter, grid columns, sorts, and raw SQL WhereClause', () => {
    const sampleView: SimpleUserViewInfo = {
      ID: '11111111-1111-1111-1111-111111111111',
      Name: 'Sensitive Deal View',
      EntityID: 'cccccccc-0000-0000-0000-000000000001',
      Entity: 'Deals',
      IsShared: true,
      IsDefault: false,
      UserID: 'owner-id',
      UserCanView: true,
      UserCanEdit: false,
      UserCanDelete: false,
      WhereClause: "SecretMargin = '99%' AND Stage = 'Qualified'",
      OrderByClause: 'SecretMargin DESC, Name ASC',
      FilterState: {
        logic: 'and',
        filters: [
          { field: 'SecretMargin', operator: 'eq', value: '99%' },
          { field: 'Stage', operator: 'eq', value: 'Qualified' },
        ],
      },
      GridState: {
        columnSettings: [
          { Name: 'Name' },
          { Name: 'SecretMargin' },
          { Name: 'Stage' },
        ],
        sortSettings: [
          { field: 'SecretMargin', dir: 'asc' },
          { field: 'Name', dir: 'desc' },
        ],
      },
      DisplayState: {
        defaultMode: 'chart',
        viewTypeConfigs: [
          {
            viewTypeId: 'vt-chart',
            config: {
              categoryField: 'Stage',
              seriesField: 'SecretMargin',
              valueField: 'Amount',
            },
          },
          {
            viewTypeId: 'vt-pivot',
            config: {
              rowFields: ['Stage', 'SecretMargin'],
              columnFields: ['SecretMargin'],
              values: [{ field: 'SecretMargin', op: 'sum' }, { field: 'Amount', op: 'sum' }],
            },
          },
          {
            viewTypeId: 'vt-kanban',
            config: {
              groupByField: 'Stage',
              sortByField: 'SecretMargin',
              badgeField: 'SecretMargin',
              cardFields: ['Name', 'SecretMargin'],
            },
          },
        ],
      } as SimpleUserViewInfo['DisplayState'],
      SortState: [
        { field: 'SecretMargin', direction: 'asc' },
        { field: 'Name', direction: 'desc' },
      ],
    };

    const stripped = StripDeniedFieldsFromUserViewInfo(sampleView, new Set(['SecretMargin']));
    expect(stripped.WhereClause).toBeNull();
    expect(stripped.OrderByClause).toBeNull();
    expect(stripped.FilterState?.filters).toHaveLength(1);
    expect(stripped.GridState?.columnSettings?.map((c) => c.Name)).toEqual(['Name', 'Stage']);
    expect(stripped.GridState?.sortSettings?.map((s) => s.field)).toEqual(['Name']);
    expect(stripped.SortState?.map((s) => s.field)).toEqual(['Name']);

    const strippedDisplay = stripped.DisplayState as {
      defaultMode?: string;
      viewTypeConfigs?: Array<{ viewTypeId: string; config: Record<string, unknown> }>;
    };
    expect(strippedDisplay.viewTypeConfigs?.[0].config).toEqual({
      categoryField: 'Stage',
      valueField: 'Amount',
    });
    expect(strippedDisplay.viewTypeConfigs?.[1].config).toEqual({
      rowFields: ['Stage'],
      columnFields: [],
      values: [{ field: 'Amount', op: 'sum' }],
    });
    expect(strippedDisplay.viewTypeConfigs?.[2].config).toEqual({
      groupByField: 'Stage',
      cardFields: ['Name'],
    });
  });

  it('CreateViewingUtilities combines injected async transport with viewing-core pure helpers', async () => {
    const mockView: SimpleUserViewInfo = {
      ID: '11111111-2222-3333-4444-555555555555',
      Name: 'Open Deals',
      EntityID: 'cccccccc-0000-0000-0000-000000000001',
      Entity: 'Deals',
      IsShared: true,
      IsDefault: true,
      UserID: 'user-1',
      UserCanView: true,
      UserCanEdit: false,
      UserCanDelete: false,
    };
    const transport: ViewingHostTransport = {
      GetView: vi.fn(async () => mockView),
      ListViewsForEntity: vi.fn(async () => [mockView]),
      SearchViews: vi.fn(async () => [mockView]),
      ExecuteView: vi.fn(async () => ({
        View: mockView,
        RunViewResult: {
          Success: true,
          Results: [{ ID: '1', Name: 'Deal A' }],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 4,
          ErrorMessage: '',
        },
        TotalRowCount: 1,
      })),
    };

    const views = CreateViewingUtilities(transport);
    expect(await views.GetView({ viewName: 'Open Deals', entityName: 'Deals' })).toEqual(mockView);
    expect(await views.ListViewsForEntity('Deals')).toEqual([mockView]);
    const execResult = await views.ExecuteView({ viewId: mockView.ID, entityName: 'Deals' });
    expect(execResult.TotalRowCount).toBe(1);
    expect(execResult.RunViewResult.Results).toHaveLength(1);
  });

  it.each<DenialKind>(['field-security', 'declared-column'])('CreateInRealmViewingTransport enforces UserCanView, Entity CanRead, and read-denied field omission on rows (%s)', async (kind) => {
    const { entity, restrictedUser } = createMockEntityWithFls('SecretMargin', kind);
    expect(entity.FieldLevelSecurityApplies).toBe(kind === 'field-security');

    const createViewStub = (opts: {
      id: string;
      name: string;
      userCanView: boolean;
      filterState?: string | null;
      whereClause?: string | null;
      gridState?: string | null;
    }): MJUserViewEntityExtended =>
      ({
        ID: opts.id,
        Name: opts.name,
        Description: 'Accessible view',
        EntityID: entity.ID,
        Entity: 'Deals',
        CategoryID: null,
        IsShared: true,
        IsDefault: true,
        UserID: restrictedUser.ID,
        UserCanView: opts.userCanView,
        UserCanEdit: false,
        UserCanDelete: false,
        FilterState: opts.filterState ?? null,
        WhereClause: opts.whereClause ?? null,
        OrderByClause: 'Name ASC',
        GridState: opts.gridState ?? null,
        DisplayState: null,
        SortState: null,
        AlternateBaseView: null,
      }) as MJUserViewEntityExtended;

    const visibleView = createViewStub({
      id: 'eeeeeeee-0000-0000-0000-000000000001',
      name: 'Visible Deals',
      userCanView: true,
      filterState: JSON.stringify({
        logic: 'and',
        filters: [
          { field: 'SecretMargin', operator: 'eq', value: '100%' },
          { field: 'Stage', operator: 'eq', value: 'Qualified' },
        ],
      }),
      whereClause: "SecretMargin = '100%'",
      gridState: JSON.stringify({ columnSettings: [{ Name: 'Name' }, { Name: 'SecretMargin' }] }),
    });

    const privateView = createViewStub({
      id: 'eeeeeeee-0000-0000-0000-000000000002',
      name: 'Private Hidden View',
      userCanView: false,
    });

    const engineSpy = vi.spyOn(UserViewEngine.Instance, 'Config').mockResolvedValue();
    const allViewsSpy = vi.spyOn(UserViewEngine.Instance, 'AllViews', 'get').mockReturnValue([visibleView, privateView]);
    const accessibleSpy = vi
      .spyOn(UserViewEngine.Instance, 'GetAccessibleViewsForEntity')
      .mockReturnValue([visibleView]);

    try {
      const mockProvider: ViewingMetadataSource = {
        CurrentUser: restrictedUser,
        Entities: [entity],
        EntityByName: (name: string) => (name === 'Deals' ? entity : undefined),
      };

      const mockRunView: ViewingRunViewSource = {
        RunView: vi.fn(async () => ({
          Success: true,
          Results: [
            { ID: '1', Name: 'Acme Deal', Stage: 'Qualified', Amount: 9000, SecretMargin: '42% TOP SECRET' },
          ],
          RowCount: 1,
          TotalRowCount: 1,
          ExecutionTime: 5,
          ErrorMessage: '',
        })),
      };

      const transport = CreateInRealmViewingTransport(mockProvider, mockRunView);

      // Private view denied by UserCanView returns null
      expect(await transport.GetView({ viewId: privateView.ID })).toBeNull();

      // Accessible view strips SecretMargin from FilterState, GridState, WhereClause, and OrderByClause
      const fetched = await transport.GetView({ viewId: visibleView.ID });
      expect(fetched).not.toBeNull();
      expect(fetched?.WhereClause).toBeNull();
      expect(fetched?.OrderByClause).toBeNull();
      expect(fetched?.FilterState?.filters).toHaveLength(1);
      expect(fetched?.GridState?.columnSettings?.map((c) => c.Name)).toEqual(['Name']);

      // ListViewsForEntity returns only accessible view
      const listed = await transport.ListViewsForEntity('Deals');
      expect(listed).toHaveLength(1);
      expect(listed[0].ID).toBe(visibleView.ID);
      expect(listed[0].GridState?.columnSettings?.map((c) => c.Name)).toEqual(['Name']);

      // ExecuteView ANDs extraFilter with view.WhereClause (F3) and strips SecretMargin from rows
      const executed = await transport.ExecuteView({
        viewId: visibleView.ID,
        entityName: 'Deals',
        extraFilter: 'Amount > 1000',
      });
      const lastRunCall = (mockRunView.RunView as ReturnType<typeof vi.fn>).mock.calls.at(-1)?.[0] as { ExtraFilter?: string };
      expect(lastRunCall.ExtraFilter).toBe("(SecretMargin = '100%') AND (Amount > 1000)");
      expect(executed.RunViewResult.Success).toBe(true);
      expect(executed.RunViewResult.Results).toEqual([
        { ID: '1', Name: 'Acme Deal', Stage: 'Qualified', Amount: 9000 },
      ]);
      expect('SecretMargin' in executed.RunViewResult.Results[0]).toBe(false);
      expect(executed.View?.GridState?.columnSettings?.map((c) => c.Name)).toEqual(['Name']);

      // Executing private view fails closed without querying RunView
      const deniedExec = await transport.ExecuteView({ viewId: privateView.ID, entityName: 'Deals' });
      expect(deniedExec.RunViewResult.Success).toBe(false);
    } finally {
      engineSpy.mockRestore();
      allViewsSpy.mockRestore();
      accessibleSpy.mockRestore();
    }
  });

  it('ExecuteView requests TotalRowCount (SkipTotalRowCount: false) and appends entity PK tiebreak to saved-view and PlatformSQL OrderBy without duplicates', async () => {
    const { entity, unrestrictedUser } = createMockEntityWithFls('SecretMargin');

    const savedViewWithNonUniqueSort = {
      ID: 'ffffffff-0000-0000-0000-000000000001',
      Name: 'Deals By Stage',
      Description: 'Sorted by non-unique Stage column',
      EntityID: entity.ID,
      Entity: 'Deals',
      CategoryID: null,
      IsShared: true,
      IsDefault: false,
      UserID: unrestrictedUser.ID,
      UserCanView: true,
      UserCanEdit: false,
      UserCanDelete: false,
      FilterState: null,
      WhereClause: null,
      OrderByClause: 'Stage ASC',
      GridState: null,
      DisplayState: null,
      SortState: null,
      AlternateBaseView: null,
    } as unknown as MJUserViewEntityExtended;

    const savedViewAlreadyWithPk = {
      ...savedViewWithNonUniqueSort,
      ID: 'ffffffff-0000-0000-0000-000000000002',
      Name: 'Deals With PK',
      OrderByClause: 'Stage ASC, [ID] DESC',
    } as unknown as MJUserViewEntityExtended;

    const engineSpy = vi.spyOn(UserViewEngine.Instance, 'Config').mockResolvedValue();
    const allViewsSpy = vi
      .spyOn(UserViewEngine.Instance, 'AllViews', 'get')
      .mockReturnValue([savedViewWithNonUniqueSort, savedViewAlreadyWithPk]);
    const accessibleSpy = vi
      .spyOn(UserViewEngine.Instance, 'GetAccessibleViewsForEntity')
      .mockReturnValue([savedViewWithNonUniqueSort, savedViewAlreadyWithPk]);

    try {
      const mockProvider: ViewingMetadataSource = {
        CurrentUser: unrestrictedUser,
        Entities: [entity],
        EntityByName: (name: string) => (name === 'Deals' ? entity : undefined),
      };

      const capturedCalls: Array<{ SkipTotalRowCount?: boolean; OrderBy?: unknown; MaxRows?: number; StartRow?: number }> = [];
      const TOTAL_SERVER_ROWS = 1500;
      const mockRunView: ViewingRunViewSource = {
        RunView: vi.fn(async (params) => {
          capturedCalls.push({
            SkipTotalRowCount: params.SkipTotalRowCount,
            OrderBy: params.OrderBy,
            MaxRows: params.MaxRows,
            StartRow: params.StartRow,
          });
          const count = Math.min(params.MaxRows ?? 10, 10);
          return {
            Success: true,
            Results: Array.from({ length: count }, (_, idx) => ({ ID: `id-${idx + 1}`, Name: `Deal ${idx + 1}`, Stage: 'Open' })),
            RowCount: count,
            // Mirrors real RunView: omits TotalRowCount whenever SkipTotalRowCount is true!
            TotalRowCount: params.SkipTotalRowCount ? undefined : TOTAL_SERVER_ROWS,
            ExecutionTime: 4,
            ErrorMessage: '',
          };
        }),
      };

      const transport = CreateInRealmViewingTransport(mockProvider, mockRunView);

      // 1. Saved view with non-unique OrderByClause gets SkipTotalRowCount: false, real TotalRowCount (1,500), and PK tiebreak
      const res1 = await transport.ExecuteView({
        viewId: savedViewWithNonUniqueSort.ID,
        entityName: 'Deals',
        startRow: 0,
        maxRows: 1000,
      });
      expect(capturedCalls[0]?.SkipTotalRowCount).toBe(false);
      expect(capturedCalls[0]?.OrderBy).toBe('Stage ASC, [ID] ASC');
      expect(res1.TotalRowCount).toBe(TOTAL_SERVER_ROWS);

      // 2. Saved view whose OrderByClause already contains [ID] must NOT duplicate ID
      await transport.ExecuteView({
        viewId: savedViewAlreadyWithPk.ID,
        entityName: 'Deals',
        startRow: 0,
        maxRows: 25,
      });
      expect(capturedCalls[1]?.OrderBy).toBe('Stage ASC, [ID] DESC');

      // 3. Explicit caller orderBy without PK gets PK appended; with qualified PK does not duplicate
      await transport.ExecuteView({
        entityName: 'Deals',
        orderBy: 'Amount DESC',
        startRow: 25,
        maxRows: 25,
      });
      expect(capturedCalls[2]?.OrderBy).toBe('Amount DESC, [ID] ASC');

      await transport.ExecuteView({
        entityName: 'Deals',
        orderBy: 'crm.vwDeals.[ID] DESC',
        startRow: 25,
        maxRows: 25,
      });
      expect(capturedCalls[3]?.OrderBy).toBe('crm.vwDeals.[ID] DESC');

      // 4. PlatformSQL OrderBy uses PostgreSQL double quotes on .postgresql and bracket quotes on .sqlserver/.default
      const pgView = {
        ...savedViewWithNonUniqueSort,
        ID: 'ffffffff-0000-0000-0000-000000000003',
        Name: 'Deals PlatformSQL',
        OrderByClause: { default: 'Stage ASC', sqlserver: '[Stage] ASC', postgresql: '"Stage" ASC' },
      } as unknown as MJUserViewEntityExtended;
      allViewsSpy.mockReturnValue([savedViewWithNonUniqueSort, savedViewAlreadyWithPk, pgView]);
      await transport.ExecuteView({
        viewId: pgView.ID,
        entityName: 'Deals',
        startRow: 0,
        maxRows: 25,
      });
      expect(capturedCalls[4]?.OrderBy).toEqual({
        default: 'Stage ASC, [ID] ASC',
        sqlserver: '[Stage] ASC, [ID] ASC',
        postgresql: '"Stage" ASC, "ID" ASC',
      });
    } finally {
      engineSpy.mockRestore();
      allViewsSpy.mockRestore();
      accessibleSpy.mockRestore();
    }
  });
});
