import { CompositeKey, EntityPermissionType, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { UserInfoEngine, type MJQueryEntityExtended } from '@memberjunction/core-entities';
import { DRAWER_RESIZE_MIN_WIDTH_PX } from '@memberjunction/ng-query-viewer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { QueryBrowserResourceComponent } from './query-browser-resource.component';

interface SetupOptions {
  userId?: string;
  canCreate?: boolean;
  canUpdate?: boolean;
  exemptFromRls?: boolean;
  canApprove?: boolean;
  settings?: Map<string, string>;
  favorites?: Array<{ EntityID: string; RecordID: string }>;
}

function makeBrowser(opts: SetupOptions = {}) {
  const userId = opts.userId ?? 'u-1';
  const settings = opts.settings ?? new Map<string, string>();
  const setRecordFavoriteStatus = vi.fn().mockResolvedValue(true);
  const openEntityRecord = vi.fn();

  const queriesEntity = {
    ID: 'ent-queries-uuid',
    Name: 'MJ: Queries',
    PrimaryKeys: [{ Name: 'ID' }],
    FirstPrimaryKey: { Name: 'ID' },
    GetUserPermisions: () => ({
      CanRead: true,
      CanCreate: opts.canCreate ?? false,
      CanUpdate: opts.canUpdate ?? false,
      CanDelete: false,
    }),
    UserExemptFromRowLevelSecurity: (_u: UserInfo, perm: EntityPermissionType) =>
      perm === EntityPermissionType.Update ? (opts.exemptFromRls ?? false) : true,
  };

  const user = { ID: userId, Type: opts.canApprove ? 'Owner' : 'User', UserRoles: [] } as unknown as UserInfo;
  const provider = {
    CurrentUser: user,
    EntityByName: (name: string) => (name === 'MJ: Queries' ? queriesEntity : undefined),
    Authorizations: opts.canApprove
      ? [{ Name: 'Queries: Approve', UserCanExecute: () => true }]
      : [{ Name: 'Queries: Approve', UserCanExecute: () => false }],
    SetRecordFavoriteStatus: setRecordFavoriteStatus,
    GetEntityObject: vi.fn(),
  } as unknown as IMetadataProvider;

  const mockUserInfoEngine = {
    GetSetting: (k: string) => settings.get(k) ?? null,
    SetSettingDebounced: (k: string, v: string) => settings.set(k, v),
    UserFavorites: opts.favorites ?? [],
  } as unknown as UserInfoEngine;
  vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockUserInfoEngine);
  vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockReturnValue(mockUserInfoEngine);

  const comp = Object.create(QueryBrowserResourceComponent.prototype) as QueryBrowserResourceComponent;
  Object.defineProperty(comp, 'Provider', { value: provider, writable: true });
  Object.defineProperty(comp, 'metadata', { value: provider, writable: true });
  Object.defineProperty(comp, 'cdr', { value: { markForCheck: vi.fn(), detectChanges: vi.fn() }, writable: true });
  Object.defineProperty(comp, 'navigationService', { value: { OpenEntityRecord: openEntityRecord }, writable: true });
  Object.defineProperty(comp, 'favoriteQueryIds', { value: new (class extends Set<string> {
    Has(id: string) { return super.has(id.toLowerCase()); }
    Add(id: string) { return super.add(id.toLowerCase()); }
    Delete(id: string) { return super.delete(id.toLowerCase()); }
  })(), writable: true });
  comp.ShowQueryDrawer = false;
  comp.EditDrawerWidthPx = QueryBrowserResourceComponent.DEFAULT_EDIT_DRAWER_WIDTH_PX;
  comp.Queries = [];
  comp.FilteredQueries = [];

  return { comp, settings, setRecordFavoriteStatus, openEntityRecord };
}

describe('QueryBrowserResourceComponent UX polish', () => {
  afterEach(() => vi.restoreAllMocks());

  it('persists Edit Query drawer width via UserInfoEngine with clamp and double-click reset', () => {
    const settings = new Map<string, string>([
      [QueryBrowserResourceComponent.EDIT_DRAWER_WIDTH_SETTING_KEY, '720'],
    ]);
    const { comp } = makeBrowser({ settings, canCreate: true });
    comp.OpenCreateDrawer();
    expect(comp.EditDrawerWidthPx).toBe(720);

    const preventDefault = vi.fn();
    comp.OnEditDrawerResizeKeydown({ key: 'Home', shiftKey: false, preventDefault } as unknown as KeyboardEvent);
    expect(comp.EditDrawerWidthPx).toBe(DRAWER_RESIZE_MIN_WIDTH_PX);
    expect(settings.get(QueryBrowserResourceComponent.EDIT_DRAWER_WIDTH_SETTING_KEY)).toBe(String(DRAWER_RESIZE_MIN_WIDTH_PX));

    comp.ResetEditDrawerWidth();
    expect(comp.EditDrawerWidthPx).toBe(QueryBrowserResourceComponent.DEFAULT_EDIT_DRAWER_WIDTH_PX);
    expect(settings.get(QueryBrowserResourceComponent.EDIT_DRAWER_WIDTH_SETTING_KEY)).toBe(
      String(QueryBrowserResourceComponent.DEFAULT_EDIT_DRAWER_WIDTH_PX),
    );
  });

  it('gates OpenCreateDrawer, OpenEditDrawer, CheckPermissions, and Approved transition strictly', async () => {
    const readOnly = makeBrowser({ canCreate: false, canUpdate: false, exemptFromRls: false, canApprove: false });
    const q = {
      ID: 'q-1',
      Name: 'Event Rollup',
      OwnerUserID: 'u-1',
      Status: 'Pending',
      CheckPermissions: () => true,
    } as unknown as MJQueryEntityExtended;

    readOnly.comp.OpenCreateDrawer();
    expect(readOnly.comp.ShowQueryDrawer).toBe(false);

    readOnly.comp.OpenEditDrawer(q);
    expect(readOnly.comp.ShowQueryDrawer).toBe(false);

    const recordDenied = makeBrowser({ canCreate: true, canUpdate: true, exemptFromRls: true, canApprove: false });
    const deniedQuery = {
      ID: 'q-2',
      Name: 'Restricted',
      OwnerUserID: 'u-1',
      Status: 'Pending',
      CheckPermissions: () => false,
    } as unknown as MJQueryEntityExtended;
    expect(recordDenied.comp.CanEditQuery(deniedQuery)).toBe(false);

    // Non-approver cannot save with Status = 'Approved'
    const editor = makeBrowser({ canCreate: true, canUpdate: true, exemptFromRls: true, canApprove: false });
    editor.comp.OpenCreateDrawer();
    editor.comp.DrawerName = 'Unapproved Query';
    editor.comp.DrawerStatus = 'Approved';
    await editor.comp.SaveDrawer();
    expect(editor.comp.DrawerSaveError).toContain('permission to approve');
  });

  it('opens the full MJ: Queries entity form via NavigationService.OpenEntityRecord', () => {
    const { comp, openEntityRecord } = makeBrowser();
    comp.SelectedQuery = { ID: 'q-99', Name: 'Event Registration Rollup' } as unknown as MJQueryEntityExtended;
    comp.OpenSelectedQueryFullRecord();

    expect(openEntityRecord).toHaveBeenCalledTimes(1);
    expect(openEntityRecord).toHaveBeenCalledWith('MJ: Queries', CompositeKey.FromID('q-99'));
  });

  it('loads and toggles Query Favorites via UserInfoEngine and SetRecordFavoriteStatus', async () => {
    const q1 = { ID: '11111111-1111-1111-1111-111111111111', Name: 'Event Rollup' } as unknown as MJQueryEntityExtended;
    const q2 = { ID: '22222222-2222-2222-2222-222222222222', Name: 'Revenue Trend' } as unknown as MJQueryEntityExtended;

    const { comp, setRecordFavoriteStatus } = makeBrowser({
      favorites: [{ EntityID: 'ENT-QUERIES-UUID', RecordID: q1.ID }],
    });
    comp.FilteredQueries = [q1, q2];
    comp.LoadFavoriteQueries();

    expect(comp.IsQueryFavorite(q1)).toBe(true);
    expect(comp.IsQueryFavorite(q2)).toBe(false);
    expect(comp.FavoriteQueries.map((q) => q.ID)).toEqual([q1.ID]);

    await comp.ToggleQueryFavorite(q2);
    expect(comp.IsQueryFavorite(q2)).toBe(true);
    expect(comp.FavoriteQueries.map((q) => q.ID)).toEqual([q1.ID, q2.ID]);
    expect(setRecordFavoriteStatus).toHaveBeenCalledWith(
      'u-1',
      'MJ: Queries',
      CompositeKey.FromID(q2.ID),
      true,
      expect.anything(),
    );

    await comp.ToggleQueryFavorite(q1);
    expect(comp.IsQueryFavorite(q1)).toBe(false);
    expect(comp.FavoriteQueries.map((q) => q.ID)).toEqual([q2.ID]);
  });
});
