import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
  DashboardEngine,
  MJDashboardEntity,
  MJUserViewEntityExtended,
} from '@memberjunction/core-entities';
import { HomeAppPinService } from '@memberjunction/ng-shared';
import { CreateFakeProvider } from '@memberjunction/ng-test-utils';
import * as userStateStorage from '../DashboardEditor/dashboard-user-state-storage';
import {
  AddUserViewToDashboard,
  BuildUserViewPinInput,
  IsUserViewPinnedToHome,
  PinUserViewToHome,
  USER_VIEWS_HOME_PIN_RESOURCE_TYPE,
} from './view-pin-and-dashboard.helper';

const USER_VIEWS_ENTITY = new EntityInfo({
  ID: 'U-1',
  Name: 'MJ: User Views',
  BaseTable: 'UserView',
  BaseView: 'vwUserViews',
  Fields: [
    { ID: 'uv-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
    { ID: 'uv-name', Name: 'Name', Type: 'nvarchar' },
  ],
});

const DASHBOARD_ENTITY = new EntityInfo({
  ID: 'D-1',
  Name: 'MJ: Dashboards',
  BaseTable: 'Dashboard',
  BaseView: 'vwDashboards',
  Fields: [
    { ID: 'd-id', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true },
    { ID: 'd-name', Name: 'Name', Type: 'nvarchar', AllowUpdateAPI: true },
    { ID: 'd-ui', Name: 'UIConfigDetails', Type: 'nvarchar', AllowUpdateAPI: true },
  ],
});

class StubDashboardEntity extends MJDashboardEntity {
  public readonly SaveSpy: ReturnType<typeof vi.fn<() => Promise<boolean>>>;

  constructor(
    data: { ID: string; Name: string; UIConfigDetails: string },
    saveSpy = vi.fn<() => Promise<boolean>>().mockResolvedValue(true)
  ) {
    super(DASHBOARD_ENTITY);
    this.Hydrate(data);
    this.SaveSpy = saveSpy;
  }

  public override async Save(): Promise<boolean> {
    return this.SaveSpy();
  }
}

class StubHomePinService extends HomeAppPinService {
  public override LoadPins = vi.fn().mockResolvedValue(undefined);
  public override AddPin = vi.fn().mockReturnValueOnce(true).mockReturnValueOnce(false);
  public override IsPinned = vi.fn().mockReturnValue(true);
}

function makeEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'e-contacts',
    Name: 'Contacts',
    DisplayName: 'Contacts',
    Icon: 'fa-solid fa-address-book',
    Fields: [],
  });
}

function makeView(): MJUserViewEntityExtended {
  const view = new MJUserViewEntityExtended(USER_VIEWS_ENTITY);
  view.Hydrate({
    ID: 'view-abc-123',
    Name: 'VIP Contacts',
  });
  return view;
}

function makeProvider(roleIds: string[] = ['role-ui']): IMetadataProvider {
  const user = new UserInfo(undefined, {
    ID: 'user-1',
    Name: 'Test User',
    UserRoles: roleIds.map((RoleID) => ({ UserID: 'user-1', RoleID })),
  });
  const provider = CreateFakeProvider();
  (provider as { CurrentUser: UserInfo }).CurrentUser = user;
  return provider;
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

    const pinsStub = new StubHomePinService();

    expect(await PinUserViewToHome(pinsStub, view, entity)).toBe('pinned');
    expect(await PinUserViewToHome(pinsStub, view, entity)).toBe('already-pinned');
    expect(IsUserViewPinnedToHome(pinsStub, view, entity)).toBe(true);
    expect(pinsStub.IsPinned).toHaveBeenCalledWith('User Views', pinInput.Configuration);
  });

  it('adds a View part to base layout via AddPartToBaseLayout when user can edit dashboard', async () => {
    const saveDashboard = vi.fn<() => Promise<boolean>>().mockResolvedValue(true);
    const dashboard = new StubDashboardEntity(
      {
        ID: 'dash-1',
        Name: 'Executive Ops',
        UIConfigDetails: JSON.stringify({
          layout: null,
          layoutMode: 'card-grid',
          cardGrid: { columns: 12, placements: [] },
          settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true },
        }),
      },
      saveDashboard
    );

    vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(DashboardEngine.Instance, 'GetDashboardPermissions').mockReturnValue({
      DashboardID: 'dash-1',
      IsOwner: true,
      CanRead: true,
      CanEdit: true,
      CanDelete: false,
      CanShare: false,
      PermissionSource: 'owner',
    });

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
    const dashboard = new StubDashboardEntity({
      ID: 'dash-readonly',
      Name: 'Org Overview',
      UIConfigDetails: JSON.stringify({
        layout: null,
        layoutMode: 'card-grid',
        cardGrid: { columns: 12, placements: [] },
        settings: { theme: 'light', showHeaders: true, enablePopout: false, enableMaximize: true, enableDragDrop: true, enableResize: true },
      }),
    });

    vi.spyOn(DashboardEngine.Instance, 'Config').mockResolvedValue(undefined);
    vi.spyOn(DashboardEngine.Instance, 'GetDashboardPermissions').mockReturnValue({
      DashboardID: 'dash-readonly',
      IsOwner: false,
      CanRead: true,
      CanEdit: false,
      CanDelete: false,
      CanShare: false,
      PermissionSource: 'direct',
    });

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
