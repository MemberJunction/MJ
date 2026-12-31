import { describe, it, expect, vi } from 'vitest';
import type { EntityInfo, EntitySearchResult, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  ALL_BUILT_IN_VIEW_TYPE_NAMES,
  ApplyPickerFacetFilters,
  BuildViewQueryPickerItems,
  CanUserAccessQuery,
  CanUserAccessUserView,
  DEFAULT_RRF_K,
  FilterAuthorizedQueries,
  FilterAuthorizedUserViews,
  MergeHybridPickerSearchRRF,
  RunHybridViewQuerySearch,
  type EntityReadPermissionProvider,
  type ResourcePermissionEvaluator,
  type ViewQueryQueryInput,
  type ViewQueryUserViewInput,
  type ViewQueryViewTypeInput,
} from '../lib/view-query-picker/view-query-discovery.helper';

const RESOURCE_TYPE_USER_VIEWS_ID = '11111111-1111-1111-1111-111111111111';
const USER_ALICE_ID = 'AAAAAAAA-AAAA-AAAA-AAAA-AAAAAAAAAAAA';
const USER_BOB_ID = 'BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB';

function makeUser(id: string): UserInfo {
  return { ID: id, Name: id, UserRoles: [] } as unknown as UserInfo;
}

function makeEntityProvider(readMap: Record<string, boolean>): EntityReadPermissionProvider {
  const mkEntity = (id: string, name: string): EntityInfo =>
    ({
      ID: id,
      Name: name,
      GetUserPermisions: () => ({ CanRead: Boolean(readMap[id] ?? readMap[name] ?? false) }),
    }) as unknown as EntityInfo;

  return {
    EntityByID: (id: string) => (id in readMap ? mkEntity(id, id) : undefined),
    EntityByName: (name: string) => (name in readMap ? mkEntity(name, name) : undefined),
  };
}

function makePermEngine(grants: Record<string, 'View' | 'Edit' | 'Owner' | null>, includeResourceType = true): ResourcePermissionEvaluator {
  return {
    ResourceTypeIdByName: (name) =>
      includeResourceType && name?.trim().toLowerCase() === 'user views' ? RESOURCE_TYPE_USER_VIEWS_ID : null,
    ResourceTypes: includeResourceType
      ? [{ ID: RESOURCE_TYPE_USER_VIEWS_ID, Name: 'User Views', Entity: 'MJ: User Views' }]
      : [],
    GetUserResourcePermissionLevel: (_rtId, recordId, _user) => grants[recordId] ?? grants[recordId.toLowerCase()] ?? null,
  };
}

describe('view-query-discovery.helper (strict permission-aware hybrid search)', () => {
  const alice = makeUser(USER_ALICE_ID);

  const entityProvider = makeEntityProvider({
    'ent-deals': true,
    'ent-secret': false,
    Deals: true,
    SecretPayroll: false,
  });

  const viewTypes: ViewQueryViewTypeInput[] = [
    {
      ID: 'vt-chart',
      Name: 'Chart',
      DisplayName: 'Chart',
      Configuration: {
        DefaultPreviewSvg: '<svg viewBox="0 0 160 56"></svg>',
        PreviewMotifs: [
          { MatchField: 'chartType', MatchValue: 'donut', SubtypeLabel: 'Donut', PreviewSvg: '<svg viewBox="0 0 160 56"></svg>' },
        ],
      },
    },
    { ID: 'vt-gantt', Name: 'Gantt', DisplayName: 'Gantt' },
    {
      ID: 'vt-map',
      Name: 'Map',
      DisplayName: 'Map',
      Configuration: {
        PreviewMotifs: [
          { MatchField: 'renderMode', MatchValue: 'choropleth', SubtypeLabel: 'Choropleth', PreviewSvg: '<svg viewBox="0 0 160 56"></svg>' },
        ],
      },
    },
  ];

  const views: ViewQueryUserViewInput[] = [
    {
      ID: 'v-owned-ok',
      Name: 'My Donut Pipeline',
      UserID: USER_ALICE_ID.toLowerCase(), // uppercase/lowercase UUID check
      EntityID: 'ent-deals',
      Entity: 'Deals',
      ViewTypeID: 'vt-chart',
      IsShared: false,
      DisplayState: JSON.stringify({ viewTypeConfigs: [{ viewTypeId: 'vt-chart', config: { chartType: 'donut' } }] }),
    },
    {
      ID: 'v-owned-noread',
      Name: 'Owner But Entity Read Denied',
      UserID: USER_ALICE_ID,
      EntityID: 'ent-secret',
      Entity: 'SecretPayroll',
      ViewTypeID: 'vt-gantt',
      IsShared: false,
    },
    {
      ID: 'v-unshared-other',
      Name: 'Bob Private View',
      UserID: USER_BOB_ID,
      EntityID: 'ent-deals',
      Entity: 'Deals',
      ViewTypeID: 'vt-gantt',
      IsShared: false,
    },
    {
      ID: 'v-shared-no-grant',
      Name: 'Shared Without ResourcePermission',
      UserID: USER_BOB_ID,
      EntityID: 'ent-deals',
      Entity: 'Deals',
      ViewTypeID: 'vt-map',
      IsShared: true,
    },
    {
      ID: 'v-unshared-stale-grant',
      Name: 'Unshared With Stale Grant',
      UserID: USER_BOB_ID,
      EntityID: 'ent-deals',
      Entity: 'Deals',
      ViewTypeID: 'vt-map',
      IsShared: false,
    },
    {
      ID: 'v-shared-with-grant',
      Name: 'Shared Choropleth Territories',
      UserID: USER_BOB_ID,
      EntityID: 'ent-deals',
      Entity: 'Deals',
      ViewTypeID: 'vt-map',
      IsShared: true,
      DisplayState: JSON.stringify({ viewTypeConfigs: [{ viewTypeId: 'vt-map', config: { renderMode: 'choropleth' } }] }),
    },
    {
      ID: 'v-shared-noread-entity',
      Name: 'Shared Secret Payroll',
      UserID: USER_BOB_ID,
      EntityID: 'ent-secret',
      Entity: 'SecretPayroll',
      ViewTypeID: 'vt-map',
      IsShared: true,
    },
  ];

  const permEngine = makePermEngine({
    'v-shared-with-grant': 'View',
    'v-shared-noread-entity': 'Edit',
    'v-unshared-stale-grant': 'View',
    'v-shared-no-grant': null,
  });

  it('strictly excludes unshared views, shared-without-ResourcePermission views, stale grants on unshared views, and no-Read-entity views', () => {
    const allowed = FilterAuthorizedUserViews(views, alice, permEngine, entityProvider);
    expect(allowed.map((v) => v.ID)).toEqual(['v-owned-ok', 'v-shared-with-grant']);

    expect(CanUserAccessUserView(views[0], alice, permEngine, entityProvider)).toBe(true);
    expect(CanUserAccessUserView(views[1], alice, permEngine, entityProvider)).toBe(false); // owner, no Read
    expect(CanUserAccessUserView(views[2], alice, permEngine, entityProvider)).toBe(false); // unshared other
    expect(CanUserAccessUserView(views[3], alice, permEngine, entityProvider)).toBe(false); // shared, no grant
    expect(CanUserAccessUserView(views[4], alice, permEngine, entityProvider)).toBe(false); // unshared, stale grant
    expect(CanUserAccessUserView(views[5], alice, permEngine, entityProvider)).toBe(true);  // shared + grant + Read
    expect(CanUserAccessUserView(views[6], alice, permEngine, entityProvider)).toBe(false); // shared + grant, no Read
  });

  it('fails closed when currentUser is missing or User Views ResourceType is unavailable', () => {
    expect(FilterAuthorizedUserViews(views, null, permEngine, entityProvider)).toEqual([]);
    const missingTypeEngine = makePermEngine({ 'v-shared-with-grant': 'View' }, false);
    const allowed = FilterAuthorizedUserViews(views, alice, missingTypeEngine, entityProvider);
    expect(allowed.map((v) => v.ID)).toEqual(['v-owned-ok']);
  });

  it('strictly excludes non-approved queries and queries failing UserHasRunPermissions', () => {
    const queries: ViewQueryQueryInput[] = [
      { ID: 'q-approved-ok', Name: 'Approved Open Query', Status: 'Approved', UserHasRunPermissions: () => true },
      { ID: 'q-approved-denied', Name: 'Approved Role Denied', Status: 'Approved', UserHasRunPermissions: () => false },
      { ID: 'q-pending-ok', Name: 'Pending Query', Status: 'Pending', UserHasRunPermissions: () => true },
      { ID: 'q-rejected-ok', Name: 'Rejected Query', Status: 'Rejected', UserHasRunPermissions: () => true },
    ];

    expect(FilterAuthorizedQueries(queries, alice).map((q) => q.ID)).toEqual(['q-approved-ok']);
    expect(CanUserAccessQuery(queries[2], alice, { IncludeNonApprovedQueries: false })).toBe(false);
    expect(CanUserAccessQuery(queries[2], alice, { IncludeNonApprovedQueries: true })).toBe(true);
    expect(CanUserAccessQuery(queries[1], alice, { IncludeNonApprovedQueries: true })).toBe(false);
    expect(FilterAuthorizedQueries(queries, null)).toEqual([]);
  });

  it('resolves all 13 ViewType names and rich preview motif badges (Chart · Donut, Map · Choropleth, Gantt)', () => {
    expect(ALL_BUILT_IN_VIEW_TYPE_NAMES).toHaveLength(13);
    expect(ALL_BUILT_IN_VIEW_TYPE_NAMES).toContain('Gantt');
    expect(ALL_BUILT_IN_VIEW_TYPE_NAMES).toContain('Graph');
    expect(ALL_BUILT_IN_VIEW_TYPE_NAMES).toContain('Hierarchy');

    const allowedViews = FilterAuthorizedUserViews(views, alice, permEngine, entityProvider);
    const items = BuildViewQueryPickerItems(allowedViews, [], viewTypes, [], [], alice, entityProvider);
    expect(items.find((i) => i.Id === 'v-owned-ok')?.PreviewBadgeLabel).toBe('Chart · Donut');
    expect(items.find((i) => i.Id === 'v-shared-with-grant')?.PreviewBadgeLabel).toBe('Map · Choropleth');

    expect(ApplyPickerFacetFilters(items, { Scope: 'my-views' }).map((i) => i.Id)).toEqual(['v-owned-ok']);
    expect(ApplyPickerFacetFilters(items, { Scope: 'shared-views' }).map((i) => i.Id)).toEqual(['v-shared-with-grant']);
    expect(ApplyPickerFacetFilters(items, { ViewType: 'Map' }).map((i) => i.Id)).toEqual(['v-shared-with-grant']);
  });

  it('merges local keyword + remote vector search via RRF and drops unauthorized remote IDs', () => {
    const allowedViews = FilterAuthorizedUserViews(views, alice, permEngine, entityProvider);
    const allowedQueries: ViewQueryQueryInput[] = [
      { ID: 'q-pipeline', Name: 'Quarterly Pipeline Forecast', Status: 'Approved', ViewTypeID: 'vt-gantt', UserHasRunPermissions: () => true },
    ];
    const items = BuildViewQueryPickerItems(allowedViews, allowedQueries, viewTypes, [], [], alice, entityProvider);

    const viewRemote: EntitySearchResult[] = [
      // Unauthorized ID returned by vector search MUST be excluded!
      { entityRecordDocumentId: 'doc-secret', recordId: 'v-shared-no-grant', score: 0.99, matchType: 'semantic', components: { semantic: 0.99 } },
      { entityRecordDocumentId: 'doc-ok', recordId: 'v-owned-ok', score: 0.88, matchType: 'semantic', components: { semantic: 0.88 } },
    ];
    const queryRemote: EntitySearchResult[] = [
      { entityRecordDocumentId: 'doc-q', recordId: 'q-pipeline', score: 0.91, matchType: 'semantic', components: { semantic: 0.91 } },
      { entityRecordDocumentId: 'doc-q-unauth', recordId: 'q-pending-secret', score: 0.95, matchType: 'semantic', components: { semantic: 0.95 } },
    ];

    const merged = MergeHybridPickerSearchRRF(items, 'pipeline', viewRemote, queryRemote, {
      RrfK: DEFAULT_RRF_K,
      LexicalWeight: 1.0,
      SemanticWeight: 1.0,
      MinSemanticScore: 0.25,
    });

    const ids = merged.Items.map((i) => i.Id);
    expect(ids).not.toContain('v-shared-no-grant');
    expect(ids).not.toContain('q-pending-secret');
    expect(ids).toEqual(['v-owned-ok', 'q-pipeline']);
    expect(merged.Items[0].MatchType).toBe('hybrid');
    expect(merged.Items[0].MatchScore).toBeCloseTo(2 / (DEFAULT_RRF_K + 1), 6);
  });

  it('calls Provider.SearchEntity with minScore: 0 and falls back gracefully on provider error', async () => {
    const allowedViews = FilterAuthorizedUserViews(views, alice, permEngine, entityProvider);
    const items = BuildViewQueryPickerItems(allowedViews, [], viewTypes, [], [], alice, entityProvider);

    const searchSpy = vi.fn(async () => {
      throw new Error('Vector service offline');
    });
    const provider = {
      CurrentUser: alice,
      SearchEntity: searchSpy,
    } as unknown as IMetadataProvider;

    const result = await RunHybridViewQuerySearch(items, 'donut', { Provider: provider, CurrentUser: alice });
    expect(searchSpy).toHaveBeenCalledTimes(2);
    expect(result.UsedRemoteSemantic).toBe(false);
    expect(result.Items.map((i) => i.Id)).toEqual(['v-owned-ok']);
  });
});
