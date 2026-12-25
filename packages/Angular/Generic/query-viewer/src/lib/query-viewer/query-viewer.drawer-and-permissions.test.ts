import { ChangeDetectorRef } from '@angular/core';
import { EntityPermissionType, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJQueryEntityExtended } from '@memberjunction/core-entities';
import { describe, expect, it, vi } from 'vitest';
import {
  ClampDrawerWidthPx,
  ComputeDrawerKeyboardWidthPx,
  DRAWER_RESIZE_MIN_WIDTH_PX,
  MaxDrawerWidthPx,
  ParseSavedDrawerWidthPx,
} from './drawer-resize.helper';
import { CanPersistQueryDisplayToRecord } from './query-display-state.helper';
import { QueryViewerComponent } from './query-viewer.component';

function createViewer(settings: Map<string, string> = new Map()): QueryViewerComponent {
  const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() } as unknown as ChangeDetectorRef;
  const viewer = new QueryViewerComponent(cdr);
  Object.defineProperty(viewer, 'userInfoEngine', {
    value: {
      GetSetting: (key: string) => settings.get(key) ?? null,
      SetSettingDebounced: (key: string, value: string) => {
        settings.set(key, value);
      },
    },
    writable: true,
  });
  return viewer;
}

function makeProvider(options: {
  userId: string;
  canUpdate: boolean;
  exemptFromRls: boolean;
}): { provider: IMetadataProvider; user: UserInfo } {
  const user = { ID: options.userId, Name: 'Test User' } as unknown as UserInfo;
  const entityInfo = {
    GetUserPermisions: () => ({ CanRead: true, CanUpdate: options.canUpdate, CanCreate: false, CanDelete: false }),
    UserExemptFromRowLevelSecurity: (_u: UserInfo, perm: EntityPermissionType) =>
      perm === EntityPermissionType.Update ? options.exemptFromRls : true,
  };
  const provider = {
    CurrentUser: user,
    EntityByName: (name: string) => (name === 'MJ: Queries' ? entityInfo : undefined),
  } as unknown as IMetadataProvider;
  return { provider, user };
}

describe('Drawer Resize Helpers', () => {
  it('clamps drawer widths cleanly between 380px and 85vw', () => {
    expect(ClampDrawerWidthPx(200, 1440)).toBe(DRAWER_RESIZE_MIN_WIDTH_PX);
    expect(ClampDrawerWidthPx(2000, 1440)).toBe(MaxDrawerWidthPx(1440));
    expect(MaxDrawerWidthPx(1440)).toBe(Math.floor(1440 * 0.85));
    expect(ClampDrawerWidthPx(620, 1440)).toBe(620);
  });

  it('parses persisted UserInfoEngine widths and falls back safely to default', () => {
    expect(ParseSavedDrawerWidthPx('700', 520, 1440)).toBe(700);
    expect(ParseSavedDrawerWidthPx('120', 520, 1440)).toBe(DRAWER_RESIZE_MIN_WIDTH_PX);
    expect(ParseSavedDrawerWidthPx('not-a-number', 520, 1440)).toBe(520);
    expect(ParseSavedDrawerWidthPx(null, 520, 1440)).toBe(520);
  });

  it('supports keyboard ArrowLeft/ArrowRight/Home/End/Enter resize', () => {
    expect(ComputeDrawerKeyboardWidthPx('ArrowLeft', false, 520, 520, 1440)).toBe(536);
    expect(ComputeDrawerKeyboardWidthPx('ArrowLeft', true, 520, 520, 1440)).toBe(568);
    expect(ComputeDrawerKeyboardWidthPx('ArrowRight', false, 520, 520, 1440)).toBe(504);
    expect(ComputeDrawerKeyboardWidthPx('Home', false, 700, 520, 1440)).toBe(DRAWER_RESIZE_MIN_WIDTH_PX);
    expect(ComputeDrawerKeyboardWidthPx('End', false, 520, 520, 1440)).toBe(MaxDrawerWidthPx(1440));
    expect(ComputeDrawerKeyboardWidthPx('Enter', false, 700, 520, 1440)).toBe(520);
    expect(ComputeDrawerKeyboardWidthPx('Tab', false, 520, 520, 1440)).toBeNull();
  });
});

describe('QueryViewerComponent 2-tab drawer, resize persistence, permissions & OpenRecordRequested', () => {
  it('opens to Display tab by default and straight to Drill-Downs when requested from CTA', () => {
    const viewer = createViewer();
    viewer.OpenDisplayConfigDrawer();
    expect(viewer.ShowDisplayConfigDrawer).toBe(true);
    expect(viewer.DisplayConfigDrawerTab).toBe('display');

    viewer.OpenDisplayConfigDrawer('drilldowns');
    expect(viewer.DisplayConfigDrawerTab).toBe('drilldowns');

    viewer.SelectDisplayConfigDrawerTab('display');
    expect(viewer.DisplayConfigDrawerTab).toBe('display');
  });

  it('loads, keyboard-resizes, double-click resets, and persists drawer width via UserInfoEngine', () => {
    const settings = new Map<string, string>([
      [QueryViewerComponent.DISPLAY_DRAWER_WIDTH_SETTING_KEY, '680'],
    ]);
    const viewer = createViewer(settings);
    viewer.ngOnInit();
    expect(viewer.DisplayDrawerWidthPx).toBe(680);

    const preventDefault = vi.fn();
    viewer.OnDisplayDrawerResizeKeydown({ key: 'ArrowLeft', shiftKey: true, preventDefault } as unknown as KeyboardEvent);
    expect(preventDefault).toHaveBeenCalled();
    expect(viewer.DisplayDrawerWidthPx).toBe(728);
    expect(settings.get(QueryViewerComponent.DISPLAY_DRAWER_WIDTH_SETTING_KEY)).toBe('728');

    viewer.ResetDisplayDrawerWidth();
    expect(viewer.DisplayDrawerWidthPx).toBe(QueryViewerComponent.DEFAULT_DISPLAY_DRAWER_WIDTH_PX);
    expect(settings.get(QueryViewerComponent.DISPLAY_DRAWER_WIDTH_SETTING_KEY)).toBe(
      String(QueryViewerComponent.DEFAULT_DISPLAY_DRAWER_WIDTH_PX),
    );
  });

  it('strictly enforces CanUpdate, CheckPermissions, and RLS ownership in CanPersistQueryDisplayToRecord', () => {
    const admin = makeProvider({ userId: 'admin-1', canUpdate: true, exemptFromRls: true });
    const owner = makeProvider({ userId: 'user-1', canUpdate: true, exemptFromRls: false });
    const readOnly = makeProvider({ userId: 'reader-1', canUpdate: false, exemptFromRls: false });

    const ownedQuery = {
      ID: 'q-1',
      OwnerUserID: 'USER-1',
      CheckPermissions: () => true,
    } as unknown as MJQueryEntityExtended;
    const otherQuery = {
      ID: 'q-2',
      OwnerUserID: 'other-user',
      CheckPermissions: () => true,
    } as unknown as MJQueryEntityExtended;
    const deniedByRecord = {
      ID: 'q-3',
      OwnerUserID: 'admin-1',
      CheckPermissions: () => false,
    } as unknown as MJQueryEntityExtended;

    expect(CanPersistQueryDisplayToRecord(otherQuery, admin.user, admin.provider)).toBe(true);
    expect(CanPersistQueryDisplayToRecord(ownedQuery, owner.user, owner.provider)).toBe(true);
    expect(CanPersistQueryDisplayToRecord(otherQuery, owner.user, owner.provider)).toBe(false);
    expect(CanPersistQueryDisplayToRecord(ownedQuery, readOnly.user, readOnly.provider)).toBe(false);
    expect(CanPersistQueryDisplayToRecord(deniedByRecord, admin.user, admin.provider)).toBe(false);
  });

  it('never persists to shared MJ: Queries record when CanSaveView is false (read-only user)', async () => {
    const viewer = createViewer();
    const getEntityObject = vi.fn();
    const readOnly = makeProvider({ userId: 'reader-1', canUpdate: false, exemptFromRls: false });
    (readOnly.provider as unknown as Record<string, unknown>)['GetEntityObject'] = getEntityObject;
    viewer.Provider = readOnly.provider;
    viewer.QueryInfo = {
      ID: 'q-1',
      Name: 'Sales Rollup',
      OwnerUserID: 'reader-1',
      CheckPermissions: () => false,
    } as unknown as MJQueryEntityExtended;
    Object.defineProperty(viewer, '_queryId', { value: 'q-1', writable: true });

    expect(viewer.CanSaveView).toBe(false);
    await viewer.SaveDisplayState();
    expect(getEntityObject).not.toHaveBeenCalled();
  });

  it('emits both OpenQueryRecord and OpenRecordRequested when requesting full query form', () => {
    const viewer = createViewer();
    const legacyEvents: Array<{ queryId: string; queryName: string }> = [];
    const l3aEvents: Array<{ queryId: string; queryName: string }> = [];
    viewer.OpenQueryRecord.subscribe((e) => legacyEvents.push(e));
    viewer.OpenRecordRequested.subscribe((e) => l3aEvents.push(e));

    viewer.OnOpenQueryRecord({ queryId: 'q-42', queryName: 'Event Registration Rollup' });
    expect(legacyEvents).toEqual([{ queryId: 'q-42', queryName: 'Event Registration Rollup' }]);
    expect(l3aEvents).toEqual([{ queryId: 'q-42', queryName: 'Event Registration Rollup' }]);
  });
});
