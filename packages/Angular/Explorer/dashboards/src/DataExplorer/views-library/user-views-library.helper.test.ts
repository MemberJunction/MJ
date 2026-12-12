import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type { MJUserViewCategoryEntity, MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { UUIDMap, UUIDSet } from '@memberjunction/global';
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
});
