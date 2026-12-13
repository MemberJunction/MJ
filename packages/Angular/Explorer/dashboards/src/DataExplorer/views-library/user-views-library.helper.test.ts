import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type { MJUserViewCategoryEntity, MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { UUIDMap, UUIDSet } from '@memberjunction/global';
import type { ViewTypeConfiguration } from '@memberjunction/viewing-core';
import {
  BuildSavedViewCardModels,
  ComputeSavedViewScopeCounts,
  CountSavedViewsByEntity,
  DATA_EXPLORER_PINNED_VIEWS_KEY,
  DEFAULT_USER_VIEWS_LIBRARY_PREFS,
  DuplicateSavedView,
  ExtractSavedViewColumnNames,
  FilterAndSortSavedViews,
  NormalizeUserViewsLibraryPrefs,
  ReadPinnedViewIdsFromUserSettings,
  ResolveSavedViewByIdOrName,
  ResolveSavedViewTypeMeta,
  SavePinnedViewIdsToUserSettings,
  SelectHomeSpotlightViews,
  type SavedViewTypeDescriptor,
} from './user-views-library.helper';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const ENTITY_MODELS_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ENTITY_AGENTS_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const CAT_AI_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const VT_KANBAN_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const VT_CHART_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

function makeEntity(id: string, name: string, displayName: string): EntityInfo {
  return {
    ID: id,
    Name: name,
    DisplayName: displayName,
    DisplayNameOrName: displayName,
    Icon: 'fa-solid fa-microchip',
    SchemaName: '__mj',
    IncludeInAPI: true,
    Fields: [],
    RelatedEntities: [],
  } as unknown as EntityInfo;
}

function makeView(overrides: Partial<Record<string, unknown>>): MJUserViewEntityExtended {
  return {
    ID: '99999999-9999-4999-8999-999999999991',
    Name: 'Default View',
    Description: '',
    EntityID: ENTITY_MODELS_ID,
    UserID: USER_A,
    CategoryID: null,
    IsShared: false,
    IsDefault: false,
    SmartFilterEnabled: false,
    SmartFilterPrompt: null,
    GridState: null,
    DisplayState: null,
    ParsedDisplayState: null,
    ViewTypeID: null,
    UserName: 'amith',
    UserFirstLast: 'Amith Nagarajan',
    UserCanView: true,
    UserCanEdit: true,
    UserCanDelete: true,
    __mj_UpdatedAt: new Date('2026-12-10T10:00:00Z'),
    ...overrides,
  } as unknown as MJUserViewEntityExtended;
}

function makeCategory(id: string, name: string): MJUserViewCategoryEntity {
  return { ID: id, Name: name } as unknown as MJUserViewCategoryEntity;
}

describe('user-views-library.helper', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('resolves view types from ViewTypeID lookup, DisplayState fallback, and default grid', () => {
    const vtLookup = new UUIDMap<string>();
    vtLookup.Set(VT_KANBAN_ID, 'Kanban');
    vtLookup.Set(VT_CHART_ID, 'Chart');

    const kanban = ResolveSavedViewTypeMeta(makeView({ ViewTypeID: VT_KANBAN_ID.toUpperCase() }), vtLookup);
    expect(kanban.Kind).toBe('kanban');
    expect(kanban.Label).toBe('Kanban');

    const chart = ResolveSavedViewTypeMeta(makeView({ ViewTypeID: VT_CHART_ID }), vtLookup);
    expect(chart.Kind).toBe('chart');
    expect(chart.Label).toBe('Chart');

    const timeline = ResolveSavedViewTypeMeta(
      makeView({ ParsedDisplayState: { defaultMode: 'timeline' } }),
      vtLookup
    );
    expect(timeline.Kind).toBe('timeline');

    const fallback = ResolveSavedViewTypeMeta(makeView({}), vtLookup);
    expect(fallback.Kind).toBe('grid');
    expect(fallback.Label).toBe('Grid');
  });

  it('extracts visible column names from GridState while skipping hidden columns and invalid JSON', () => {
    const goodView = makeView({
      GridState: JSON.stringify({
        columnSettings: [
          { Name: 'Name', DisplayName: 'Model Name', hidden: false },
          { Name: 'Secret', DisplayName: 'Hidden Col', hidden: true },
          { Name: 'Vendor', userDisplayName: 'Provider', hidden: false },
        ],
      }),
    });
    expect(ExtractSavedViewColumnNames(goodView)).toEqual(['Model Name', 'Provider']);

    const badView = makeView({ GridState: '{not-valid-json' });
    expect(ExtractSavedViewColumnNames(badView)).toEqual([]);
  });

  it('builds accessible models, respects permissions and AllowedEntityIds, and computes scope counts', () => {
    const entities = [
      makeEntity(ENTITY_MODELS_ID, 'MJ: AI Models', 'AI Models'),
      makeEntity(ENTITY_AGENTS_ID, 'MJ: AI Agents', 'AI Agents'),
    ];
    const categories = [makeCategory(CAT_AI_ID, 'AI Operations')];
    const pinned = new UUIDSet(['99999999-9999-4999-8999-999999999991']);

    const views: MJUserViewEntityExtended[] = [
      makeView({
        ID: '99999999-9999-4999-8999-999999999991'.toUpperCase(),
        Name: 'Active Models',
        EntityID: ENTITY_MODELS_ID,
        UserID: USER_A,
        CategoryID: CAT_AI_ID,
        SmartFilterEnabled: true,
        SmartFilterPrompt: 'Active models only',
      }),
      makeView({
        ID: '99999999-9999-4999-8999-999999999992',
        Name: 'Team Agents',
        EntityID: ENTITY_AGENTS_ID,
        UserID: USER_B,
        IsShared: true,
        UserCanEdit: false,
        UserCanDelete: false,
      }),
      makeView({
        ID: '99999999-9999-4999-8999-999999999993',
        Name: 'Private Other User',
        EntityID: ENTITY_MODELS_ID,
        UserID: USER_B,
        IsShared: false,
      }),
      makeView({
        ID: '99999999-9999-4999-8999-999999999994',
        Name: 'Denied Shared View',
        EntityID: ENTITY_MODELS_ID,
        UserID: USER_B,
        IsShared: true,
        UserCanView: false,
      }),
    ];

    const models = BuildSavedViewCardModels({
      Views: views,
      Entities: entities,
      Categories: categories,
      CurrentUserId: USER_A,
      PinnedViewIds: pinned,
    });

    expect(models).toHaveLength(2);
    expect(models[0].Name).toBe('Active Models');
    expect(models[0].IsPinned).toBe(true);
    expect(models[0].HasSmartFilter).toBe(true);
    expect(models[0].CategoryName).toBe('AI Operations');
    expect(models[0].UserCanDelete).toBe(true);

    expect(models[1].Name).toBe('Team Agents');
    expect(models[1].IsOwnedByCurrentUser).toBe(false);
    expect(models[1].IsShared).toBe(true);
    expect(models[1].UserCanEdit).toBe(false);
    expect(models[1].UserCanDelete).toBe(false);

    const counts = ComputeSavedViewScopeCounts(models);
    expect(counts).toEqual({ All: 2, Mine: 1, Shared: 1, Favorites: 1 });

    const byEntity = CountSavedViewsByEntity(models);
    expect(byEntity.Get(ENTITY_MODELS_ID.toUpperCase())).toBe(1);
    expect(byEntity.Get(ENTITY_AGENTS_ID)).toBe(1);
  });

  it('filters by scope, entity, category, viewType, and search text and sorts properly', () => {
    const entities = [
      makeEntity(ENTITY_MODELS_ID, 'MJ: AI Models', 'AI Models'),
      makeEntity(ENTITY_AGENTS_ID, 'MJ: AI Agents', 'AI Agents'),
    ];
    const vtLookup = new UUIDMap<string>();
    vtLookup.Set(VT_KANBAN_ID, 'Kanban');
    const categories = [makeCategory(CAT_AI_ID, 'AI Operations')];
    const pinned = new UUIDSet(['99999999-9999-4999-8999-999999999992']);

    const models = BuildSavedViewCardModels({
      Views: [
        makeView({
          ID: '99999999-9999-4999-8999-999999999991',
          Name: 'Zebra Models',
          EntityID: ENTITY_MODELS_ID,
          UserID: USER_A,
          CategoryID: CAT_AI_ID,
          __mj_UpdatedAt: new Date('2026-12-09T10:00:00Z'),
        }),
        makeView({
          ID: '99999999-9999-4999-8999-999999999992',
          Name: 'Alpha Kanban',
          EntityID: ENTITY_AGENTS_ID,
          UserID: USER_B,
          IsShared: true,
          ViewTypeID: VT_KANBAN_ID,
          __mj_UpdatedAt: new Date('2026-12-10T10:00:00Z'),
        }),
      ],
      Entities: entities,
      Categories: categories,
      CurrentUserId: USER_A,
      PinnedViewIds: pinned,
      ViewTypeNamesById: vtLookup,
    });

    const sharedOnly = FilterAndSortSavedViews(models, {
      Scope: 'shared',
      EntityID: null,
      CategoryID: null,
      ViewTypeKind: 'all',
      SearchText: '',
      SortBy: 'updated',
    });
    expect(sharedOnly.map((v) => v.Name)).toEqual(['Alpha Kanban']);

    const uncategorized = FilterAndSortSavedViews(models, {
      Scope: 'all',
      EntityID: null,
      CategoryID: '__uncategorized__',
      ViewTypeKind: 'kanban',
      SearchText: 'alpha',
      SortBy: 'name',
    });
    expect(uncategorized.map((v) => v.Name)).toEqual(['Alpha Kanban']);

    const spotlight = SelectHomeSpotlightViews(models, 'all', 4);
    expect(spotlight[0].Name).toBe('Alpha Kanban'); // pinned + newer

    // SearchText matches by ViewTypeLabel and returns all matches without cap
    const byType = SelectHomeSpotlightViews(models, 'all', { SearchText: 'kanban', Limit: 1 });
    expect(byType.map((v) => v.Name)).toEqual(['Alpha Kanban']);

    // Limit: null returns all views in scope without truncation
    const expanded = SelectHomeSpotlightViews(models, 'all', { Limit: null });
    expect(expanded.length).toBe(2);
  });

  it('maps all 10 built-in ViewTypes to distinct ResolvedViewTypeKind descriptors', () => {
    const entities = [makeEntity(ENTITY_MODELS_ID, 'MJ: AI Models', 'AI Models')];
    const types = [
      ['vt-1', 'Grid', 'grid'],
      ['vt-2', 'Cards', 'cards'],
      ['vt-3', 'Kanban', 'kanban'],
      ['vt-4', 'Chart', 'chart'],
      ['vt-5', 'Pivot', 'pivot'],
      ['vt-6', 'Map', 'map'],
      ['vt-7', 'Timeline', 'timeline'],
      ['vt-8', 'Calendar', 'calendar'],
      ['vt-9', 'Cluster', 'cluster'],
      ['vt-10', 'TagCloud', 'tagcloud'],
    ] as const;
    const vtLookup = new UUIDMap<string>();
    for (const [id, name] of types) {
      vtLookup.Set(id, name);
    }
    const views = types.map(([id, name], idx) =>
      makeView({
        ID: `11111111-1111-4111-8111-${String(idx + 1).padStart(12, '0')}`,
        Name: `View ${name}`,
        EntityID: ENTITY_MODELS_ID,
        UserID: USER_A,
        ViewTypeID: id,
      })
    );
    const models = BuildSavedViewCardModels({
      Views: views,
      Entities: entities,
      Categories: [],
      CurrentUserId: USER_A,
      PinnedViewIds: new UUIDSet(),
      ViewTypeNamesById: vtLookup,
    });
    expect(models.map((m) => m.ViewTypeKind)).toEqual(types.map(([, , kind]) => kind));
  });

  it('persists and reads pinned views via UserInfoEngine and normalizes prefs cleanly', async () => {
    const store = new Map<string, string>();
    const engineStub = {
      GetSetting: vi.fn((k: string) => store.get(k)),
      SetSetting: vi.fn(async (k: string, v: string) => {
        store.set(k, v);
        return true;
      }),
    };
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(engineStub as unknown as UserInfoEngine);

    const ids = new UUIDSet(['aaaaaaaa-1111-4111-8111-111111111111']);
    const saved = await SavePinnedViewIdsToUserSettings(ids);
    expect(saved).toBe(true);
    expect(engineStub.SetSetting).toHaveBeenCalledWith(DATA_EXPLORER_PINNED_VIEWS_KEY, expect.any(String));

    const loaded = ReadPinnedViewIdsFromUserSettings();
    expect(loaded.Has('AAAAAAAA-1111-4111-8111-111111111111')).toBe(true);

    expect(NormalizeUserViewsLibraryPrefs({ Scope: 'shared', DisplayMode: 'table', SortBy: 'name' })).toEqual({
      Scope: 'shared',
      DisplayMode: 'table',
      SortBy: 'name',
    });
    expect(NormalizeUserViewsLibraryPrefs({ Scope: 'bogus', DisplayMode: 123 })).toEqual(DEFAULT_USER_VIEWS_LIBRARY_PREFS);
  });

  it('duplicates a saved view into a personal copy and reports save failures via CompleteMessage', async () => {
    const source = makeView({ Name: 'Executive Pipeline', IsShared: true, IsDefault: true });
    let savedInstance: Record<string, unknown> = {};
    const provider = {
      CurrentUser: { ID: USER_A } as UserInfo,
      GetEntityObject: vi.fn(async () => {
        savedInstance = {
          NewRecord: vi.fn(),
          Save: vi.fn(async () => true),
          LatestResult: { CompleteMessage: '' },
        };
        return savedInstance;
      }),
    } as unknown as IMetadataProvider;

    const ok = await DuplicateSavedView(source, provider);
    expect(ok.Success).toBe(true);
    expect(savedInstance['Name']).toBe('Executive Pipeline (Copy)');
    expect(savedInstance['IsShared']).toBe(false);
    expect(savedInstance['IsDefault']).toBe(false);
    expect(savedInstance['UserID']).toBe(USER_A);

    const failingProvider = {
      CurrentUser: { ID: USER_A } as UserInfo,
      GetEntityObject: vi.fn(async () => ({
        NewRecord: vi.fn(),
        Save: vi.fn(async () => false),
        LatestResult: { CompleteMessage: 'Duplicate name conflict' },
      })),
    } as unknown as IMetadataProvider;

    const failed = await DuplicateSavedView(source, failingProvider);
    expect(failed.Success).toBe(false);
    expect(failed.ErrorMessage).toBe('Duplicate name conflict');
  });

  it('resolves saved views by UUID, exact name, or partial name', () => {
    const entities = [makeEntity(ENTITY_MODELS_ID, 'MJ: AI Models', 'AI Models')];
    const models = BuildSavedViewCardModels({
      Views: [makeView({ ID: '99999999-9999-4999-8999-999999999991', Name: 'AI Models by Vendor' })],
      Entities: entities,
      Categories: [],
      CurrentUserId: USER_A,
      PinnedViewIds: new UUIDSet(),
    });

    expect(ResolveSavedViewByIdOrName('99999999-9999-4999-8999-999999999991'.toUpperCase(), models)?.Name).toBe('AI Models by Vendor');
    expect(ResolveSavedViewByIdOrName('ai models by vendor', models)?.Name).toBe('AI Models by Vendor');
    expect(ResolveSavedViewByIdOrName('vendor', models)?.Name).toBe('AI Models by Vendor');
    expect(ResolveSavedViewByIdOrName('missing', models)).toBeNull();
  });

  it('resolves metadata-driven subtype preview motifs, fallback SVGs, custom third-party ViewTypes, XSS stripping, and subtype search', () => {
    const VT_MAP_ID = 'ECC439A3-2042-4B01-80B0-C64D267684BA';
    const VT_PIVOT_ID = '0AA349EF-CFA3-4525-AB22-65C99DB3D674';
    const VT_TIMELINE_ID = 'BCD1C1B8-158A-45A4-9525-D4A2BC096AAF';
    const VT_SANKEY_ID = '77777777-7777-4777-8777-777777777777';
    const VT_XSS_ID = '88888888-8888-4888-8888-888888888888';

    const chartDefaultSvg = '<svg viewBox="0 0 160 56"><rect x="24" y="12" width="20" height="36" fill="var(--mj-brand-primary)"/></svg>';
    const donutSvg = '<svg viewBox="0 0 160 56"><circle cx="62" cy="28" r="18" stroke="var(--mj-brand-primary)" stroke-width="8"/></svg>';
    const comboSvg = '<svg viewBox="0 0 160 56"><rect x="24" y="26" width="18" height="22" fill="var(--mj-brand-primary)"/><polyline points="33,22 123,9" stroke="var(--mj-status-warning)"/></svg>';
    const scatterSvg = '<svg viewBox="0 0 160 56"><line x1="24" y1="42" x2="138" y2="12" stroke="var(--mj-status-warning)"/><circle cx="82" cy="24" r="3.5" fill="var(--mj-brand-primary)"/></svg>';
    const mapClusterSvg = '<svg viewBox="0 0 160 56"><circle cx="46" cy="28" r="14" fill="var(--mj-brand-primary)" fill-opacity="0.2"/></svg>';
    const pivotHeatmapSvg = '<svg viewBox="0 0 160 56"><rect x="58" y="22" width="44" height="12" fill="var(--mj-brand-primary)" fill-opacity="0.78"/></svg>';
    const ganttSvg = '<svg viewBox="0 0 160 56"><rect x="18" y="13" width="54" height="5" fill="var(--mj-brand-primary)"/><line x1="98" y1="7" x2="98" y2="49" stroke="var(--mj-status-error)"/></svg>';
    const sankeySvg = '<svg viewBox="0 0 160 56"><path d="M10 10 C60 10 100 46 150 46" stroke="var(--mj-brand-primary)" stroke-width="6"/></svg>';

    const chartConfig: ViewTypeConfiguration = {
      DefaultPreviewSvg: chartDefaultSvg,
      PreviewMotifs: [
        { MatchField: 'chartType', MatchValue: 'donut', SubtypeLabel: 'Donut', PreviewSvg: donutSvg },
        { MatchField: 'chartType', MatchValue: 'combo', SubtypeLabel: 'Combo', PreviewSvg: comboSvg },
        { MatchField: 'chartType', MatchValue: 'scatter', SubtypeLabel: 'Scatter', PreviewSvg: scatterSvg },
      ],
    };

    const viewTypes: SavedViewTypeDescriptor[] = [
      { ID: VT_CHART_ID, Name: 'Chart', DisplayName: 'Chart', Icon: 'fa-solid fa-chart-column', ConfigurationObject: chartConfig },
      {
        ID: VT_MAP_ID,
        Name: 'Map',
        DisplayName: 'Map',
        Icon: 'fa-solid fa-map-location-dot',
        Configuration: JSON.stringify({
          DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><circle cx="40" cy="22" r="4" fill="var(--mj-brand-primary)"/></svg>',
          PreviewMotifs: [
            { MatchField: 'renderMode', MatchValue: 'cluster', SubtypeLabel: 'Cluster', PreviewSvg: mapClusterSvg },
          ],
        }),
      },
      {
        ID: VT_PIVOT_ID,
        Name: 'Pivot',
        DisplayName: 'Pivot',
        Icon: 'fa-solid fa-table-cells',
        Configuration: JSON.stringify({
          DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><rect x="8" y="5" width="44" height="12" fill="var(--mj-brand-primary)"/></svg>',
          PreviewMotifs: [
            { MatchField: 'cellVisualization', MatchValue: 'heatmap', SubtypeLabel: 'Heatmap', PreviewSvg: pivotHeatmapSvg },
          ],
        }),
      },
      {
        ID: VT_TIMELINE_ID,
        Name: 'Timeline',
        DisplayName: 'Timeline',
        Icon: 'fa-solid fa-timeline',
        Configuration: JSON.stringify({
          DefaultPreviewSvg: '<svg viewBox="0 0 160 56"><line x1="34" y1="6" x2="34" y2="50" stroke="var(--mj-border-strong)"/></svg>',
          PreviewMotifs: [
            { MatchField: 'mode', MatchValue: 'gantt', SubtypeLabel: 'Gantt', PreviewSvg: ganttSvg },
          ],
        }),
      },
      {
        ID: VT_SANKEY_ID,
        Name: 'SankeyFlow',
        DisplayName: 'Sankey Flow',
        Icon: 'fa-solid fa-diagram-next',
        Configuration: JSON.stringify({ DefaultPreviewSvg: sankeySvg }),
      },
      {
        ID: VT_XSS_ID,
        Name: 'MaliciousType',
        DisplayName: 'Malicious Type',
        Configuration: JSON.stringify({
          DefaultPreviewSvg:
            '<svg viewBox="0 0 160 56" onload="alert(1)"><script>alert(2)</script><foreignObject><div>xss</div></foreignObject><rect x="6" y="4" width="20" height="10" fill="var(--mj-brand-primary)"/></svg>',
        }),
      },
    ];

    const entities = [makeEntity(ENTITY_MODELS_ID, 'MJ: AI Models', 'AI Models')];
    const views: MJUserViewEntityExtended[] = [
      // Canonical array viewTypeConfigs (case-insensitive UUID)
      makeView({
        ID: '10000000-0000-4000-8000-000000000001',
        Name: 'Models Breakdown',
        ViewTypeID: VT_CHART_ID,
        DisplayStateObject: { viewTypeConfigs: [{ viewTypeId: VT_CHART_ID.toUpperCase(), config: { chartType: 'donut' } }] },
      }),
      // Legacy keyed-object viewTypeConfigs keyed by ViewType name
      makeView({
        ID: '10000000-0000-4000-8000-000000000002',
        Name: 'Cost vs Latency',
        ViewTypeID: VT_CHART_ID,
        DisplayStateObject: { viewTypeConfigs: { Chart: { chartType: 'combo' } } },
      }),
      // Legacy keyed-object viewTypeConfigs keyed by lowercase UUID in DisplayState JSON string
      makeView({
        ID: '10000000-0000-4000-8000-000000000003',
        Name: 'Token Scatter',
        ViewTypeID: VT_CHART_ID,
        DisplayState: JSON.stringify({ viewTypeConfigs: { [VT_CHART_ID.toLowerCase()]: { chartType: 'scatter' } } }),
      }),
      // Unmatched subtype -> falls back to DefaultPreviewSvg
      makeView({
        ID: '10000000-0000-4000-8000-000000000004',
        Name: 'Standard Bar Chart',
        ViewTypeID: VT_CHART_ID,
        DisplayStateObject: { viewTypeConfigs: [{ viewTypeId: VT_CHART_ID, config: { chartType: 'bar' } }] },
      }),
      // Map -> Cluster
      makeView({
        ID: '10000000-0000-4000-8000-000000000005',
        Name: 'Global Offices',
        ViewTypeID: VT_MAP_ID,
        DisplayStateObject: { viewTypeConfigs: [{ viewTypeId: VT_MAP_ID, config: { renderMode: 'cluster' } }] },
      }),
      // Pivot -> Heatmap
      makeView({
        ID: '10000000-0000-4000-8000-000000000006',
        Name: 'Vendor Matrix',
        ViewTypeID: VT_PIVOT_ID,
        DisplayStateObject: { viewTypeConfigs: { Pivot: { cellVisualization: 'heatmap' } } },
      }),
      // Timeline -> Gantt
      makeView({
        ID: '10000000-0000-4000-8000-000000000007',
        Name: 'Release Roadmap',
        ViewTypeID: VT_TIMELINE_ID,
        DisplayStateObject: { viewTypeConfigs: [{ viewTypeId: VT_TIMELINE_ID, config: { mode: 'gantt' } }] },
      }),
      // Custom third-party ViewType (SankeyFlow)
      makeView({
        ID: '10000000-0000-4000-8000-000000000008',
        Name: 'Budget Flows',
        ViewTypeID: VT_SANKEY_ID,
      }),
      // Malicious SVG metadata
      makeView({
        ID: '10000000-0000-4000-8000-000000000009',
        Name: 'Untrusted View',
        ViewTypeID: VT_XSS_ID,
      }),
    ];

    const models = BuildSavedViewCardModels({
      Views: views,
      Entities: entities,
      Categories: [],
      CurrentUserId: USER_A,
      PinnedViewIds: new UUIDSet(),
      ViewTypes: viewTypes,
    });

    const byName = new Map(models.map((m) => [m.Name, m]));
    expect(byName.get('Models Breakdown')?.PreviewBadgeLabel).toBe('Chart · Donut');
    expect(byName.get('Models Breakdown')?.PreviewSubtypeLabel).toBe('Donut');
    expect(byName.get('Models Breakdown')?.PreviewSvg).toContain('<circle');

    expect(byName.get('Cost vs Latency')?.PreviewBadgeLabel).toBe('Chart · Combo');
    expect(byName.get('Cost vs Latency')?.PreviewSvg).toContain('<polyline');

    expect(byName.get('Token Scatter')?.PreviewBadgeLabel).toBe('Chart · Scatter');
    expect(byName.get('Token Scatter')?.PreviewSvg).toContain('<line');

    expect(byName.get('Standard Bar Chart')?.PreviewBadgeLabel).toBe('Chart');
    expect(byName.get('Standard Bar Chart')?.PreviewSubtypeLabel).toBeUndefined();
    expect(byName.get('Standard Bar Chart')?.PreviewSvg).toContain('height="36"');

    expect(byName.get('Global Offices')?.PreviewBadgeLabel).toBe('Map · Cluster');
    expect(byName.get('Global Offices')?.PreviewSvg).toContain('r="14"');

    expect(byName.get('Vendor Matrix')?.PreviewBadgeLabel).toBe('Pivot · Heatmap');
    expect(byName.get('Vendor Matrix')?.PreviewSvg).toContain('fill-opacity="0.78"');

    expect(byName.get('Release Roadmap')?.PreviewBadgeLabel).toBe('Timeline · Gantt');
    expect(byName.get('Release Roadmap')?.PreviewSvg).toContain('stroke="var(--mj-status-error)"');

    expect(byName.get('Budget Flows')?.PreviewBadgeLabel).toBe('Sankey Flow');
    expect(byName.get('Budget Flows')?.ViewTypeIcon).toBe('fa-solid fa-diagram-next');
    expect(byName.get('Budget Flows')?.PreviewSvg).toContain('<path d="M10 10 C60 10 100 46 150 46"');

    const untrustedSvg = byName.get('Untrusted View')?.PreviewSvg ?? '';
    expect(untrustedSvg).not.toContain('<script');
    expect(untrustedSvg).not.toContain('onload');
    expect(untrustedSvg).not.toContain('foreignObject');
    expect(untrustedSvg).toContain('<rect');

    // Overview search matches PreviewSubtypeLabel / PreviewBadgeLabel
    expect(SelectHomeSpotlightViews(models, 'all', { SearchText: 'Donut' }).map((m) => m.Name)).toEqual(['Models Breakdown']);
    expect(SelectHomeSpotlightViews(models, 'all', { SearchText: 'Combo' }).map((m) => m.Name)).toEqual(['Cost vs Latency']);
    expect(SelectHomeSpotlightViews(models, 'all', { SearchText: 'Gantt' }).map((m) => m.Name)).toEqual(['Release Roadmap']);
    expect(SelectHomeSpotlightViews(models, 'all', { SearchText: 'Heatmap' }).map((m) => m.Name)).toEqual(['Vendor Matrix']);
    expect(SelectHomeSpotlightViews(models, 'all', { SearchText: 'Sankey Flow' }).map((m) => m.Name)).toEqual(['Budget Flows']);
  });
});
