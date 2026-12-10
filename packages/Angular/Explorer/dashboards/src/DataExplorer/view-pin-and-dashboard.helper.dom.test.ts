import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  DashboardEngine,
  MJDashboardEntity,
  MJUserViewEntityExtended,
} from '@memberjunction/core-entities';
import type { HomeAppPinService } from '@memberjunction/ng-shared';
import * as userStateStorage from '../DashboardEditor/dashboard-user-state-storage';
import {
  AddUserViewToDashboard,
  BuildUserViewPinInput,
  IsUserViewPinnedToHome,
  PinUserViewToHome,
  USER_VIEWS_HOME_PIN_RESOURCE_TYPE,
} from './view-pin-and-dashboard.helper';

function makeEntity(): EntityInfo {
  return {
    ID: 'e-contacts',
    Name: 'Contacts',
    DisplayNameOrName: 'Contacts',
    Icon: 'fa-solid fa-address-book',
  } as EntityInfo;
}

function makeView(): MJUserViewEntityExtended {
  return {
    ID: 'view-abc-123',
    Name: 'VIP Contacts',
  } as MJUserViewEntityExtended;
}

function makeProvider(roleIds: string[] = ['role-ui']): IMetadataProvider {
  return {
    CurrentUser: {
      ID: 'user-1',
      Name: 'Test User',
      UserRoles: roleIds.map((RoleID) => ({ RoleID })),
    } as unknown as UserInfo,
  } as unknown as IMetadataProvider;
}

describe('view-pin-and-dashboard.helper', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('builds exact camelCase viewId Home pin payload and invokes HomeAppPinService.AddPin', async () => {
    const entity = makeEntity();
    const view = makeView();

    const pinInput = BuildUserViewPinInput(view, entity);
    expect(pinInput).toEqual({
      DisplayName: 'VIP Contacts',
      Description: 'Contacts',
      ResourceType: USER_VIEWS_HOME_PIN_RESOURCE_TYPE,
      Icon: 'fa-solid fa-address-book',
      Configuration: {
        Entity: 'Contacts',
        viewId: 'view-abc-123',
        recordId: 'view-abc-123',
        resourceType: 'User Views',
      },
    });

    const pinsStub = {
      LoadPins: vi.fn().mockResolvedValue(undefined),
      AddPin: vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false),
      IsPinned: vi.fn().mockReturnValue(true),
    } as unknown as HomeAppPinService;

    expect(await PinUserViewToHome(pinsStub, view, entity)).toBe('pinned');
    expect(await PinUserViewToHome(pinsStub, view, entity)).toBe('already-pinned');
    expect(IsUserViewPinnedToHome(pinsStub, view, entity)).toBe(true);
    expect(pinsStub.IsPinned).toHaveBeenCalledWith('User Views', pinInput.Configuration);
  });

  it('adds a View part to base layout via AddPartToBaseLayout when user can edit dashboard', async () => {
    const saveDashboard = vi.fn().mockResolvedValue(true);
    const dashboard = {
      ID: 'dash-1',
      Name: 'Executive Ops',
      UIConfigDetails: JSON.stringify({
        layout: null,
        layoutMode: 'card-grid',
        cardGrid: { columns: 12, placements: [] },
        settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true },
      }),
      Save: saveDashboard,
    } as unknown as MJDashboardEntity;

    const engineStub = {
      Config: vi.fn().mockResolvedValue(undefined),
      GetDashboardPermissions: vi.fn().mockReturnValue({ CanEdit: true }),
    } as unknown as DashboardEngine;
    vi.spyOn(DashboardEngine, 'Instance', 'get').mockReturnValue(engineStub);

    const result = await AddUserViewToDashboard({
      Provider: makeProvider(),
      Dashboard: dashboard,
      View: makeView(),
      Entity: makeEntity(),
    });

    expect(result).toEqual({ Success: true, Mode: 'base-layout' });
    expect(saveDashboard).toHaveBeenCalledTimes(1);
    const updated = JSON.parse(dashboard.UIConfigDetails as string);
    expect(updated.cardGrid.globalLayout.placements).toHaveLength(1);
    expect(updated.cardGrid.globalLayout.placements[0].config).toEqual({
      type: 'View',
      viewId: 'view-abc-123',
      entityName: 'Contacts',
    });
  });

  it('adds a View part via AddCardGridUserPart to Dashboard User States when dashboard is read-only', async () => {
    const dashboard = {
      ID: 'dash-readonly',
      Name: 'Org Overview',
      UIConfigDetails: JSON.stringify({
        layout: null,
        layoutMode: 'card-grid',
        cardGrid: { columns: 12, placements: [] },
        settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true },
      }),
    } as unknown as MJDashboardEntity;

    const engineStub = {
      Config: vi.fn().mockResolvedValue(undefined),
      GetDashboardPermissions: vi.fn().mockReturnValue({ CanEdit: false }),
    } as unknown as DashboardEngine;
    vi.spyOn(DashboardEngine, 'Instance', 'get').mockReturnValue(engineStub);

    vi.spyOn(userStateStorage, 'LoadDashboardCardGridUserState').mockResolvedValue({
      overlay: { placements: {}, addedPlacements: [] },
      versions: [],
      activeVersionId: null,
      updatedAt: '',
    });
    const saveStateSpy = vi
      .spyOn(userStateStorage, 'SaveDashboardCardGridUserState')
      .mockResolvedValue(true);

    const result = await AddUserViewToDashboard({
      Provider: makeProvider(),
      Dashboard: dashboard,
      View: makeView(),
      Entity: makeEntity(),
    });

    expect(result).toEqual({ Success: true, Mode: 'user-state' });
    expect(saveStateSpy).toHaveBeenCalledTimes(1);
    const savedState = saveStateSpy.mock.calls[0][1];
    expect(savedState.overlay.addedPlacements).toHaveLength(1);
    expect(savedState.overlay.addedPlacements?.[0]?.config).toEqual({
      type: 'View',
      viewId: 'view-abc-123',
      entityName: 'Contacts',
    });
  });
});
