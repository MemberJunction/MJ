import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import {
  DashboardEngine,
  MJDashboardEntity,
  MJUserViewEntityExtended,
} from '@memberjunction/core-entities';
import {
  AddCardGridUserPart,
  DEFAULT_DASHBOARD_SETTINGS,
  ResolveDashboardLayoutMode,
  type DashboardConfig,
} from '@memberjunction/ng-dashboard-viewer';
import type { HomeAppPinInput, HomeAppPinService } from '@memberjunction/ng-shared';
import { AddPartToBaseLayout } from '../DashboardEditor/dashboard-layer-state';
import {
  LoadDashboardCardGridUserState,
  SaveDashboardCardGridUserState,
} from '../DashboardEditor/dashboard-user-state-storage';

/** Exact `ResourceType` key expected by `HomeAppPinService.matchesResource`. */
export const USER_VIEWS_HOME_PIN_RESOURCE_TYPE = 'User Views';

/** Result code returned by {@link PinUserViewToHome}. */
export type PinViewToHomeOutcome = 'pinned' | 'already-pinned' | 'unavailable' | 'error';

/** Arguments for {@link AddUserViewToDashboard}. */
export interface AddUserViewToDashboardArgs {
  Provider: IMetadataProvider;
  Dashboard: MJDashboardEntity;
  View: MJUserViewEntityExtended;
  Entity: EntityInfo;
  /** Optional explicit persistence mode (`'base'` updates dashboard definition when permitted; `'personal'` writes user overrides). */
  PreferredMode?: 'auto' | 'base' | 'personal';
}

/** Result returned by {@link AddUserViewToDashboard}. */
export interface AddUserViewToDashboardResult {
  Success: boolean;
  Mode: 'base-layout' | 'user-state' | 'none';
  ErrorMessage?: string;
}

/**
 * Builds the canonical Home pin payload (`{ Entity, viewId, recordId, resourceType: 'User Views' }`)
 * matching {@link HomeAppPinService} duplicate detection and tab relaunch expectations.
 */
export function BuildUserViewPinInput(
  view: MJUserViewEntityExtended,
  entity: EntityInfo
): HomeAppPinInput {
  const icon = entity.Icon?.trim() || 'fa-solid fa-table';
  return {
    DisplayName: view.Name,
    Description: entity.DisplayNameOrName,
    ResourceType: USER_VIEWS_HOME_PIN_RESOURCE_TYPE,
    Icon: icon,
    Configuration: {
      Entity: entity.Name,
      viewId: view.ID,
      recordId: view.ID,
      resourceType: USER_VIEWS_HOME_PIN_RESOURCE_TYPE,
    },
  };
}

/**
 * Checks whether a saved User View is currently pinned on Home via {@link HomeAppPinService}.
 */
export function IsUserViewPinnedToHome(
  homePins: HomeAppPinService | null | undefined,
  view: MJUserViewEntityExtended | null | undefined,
  entity: EntityInfo | null | undefined
): boolean {
  if (!homePins || !view?.ID || !entity) {
    return false;
  }
  return homePins.IsPinned(USER_VIEWS_HOME_PIN_RESOURCE_TYPE, {
    Entity: entity.Name,
    viewId: view.ID,
    recordId: view.ID,
    resourceType: USER_VIEWS_HOME_PIN_RESOURCE_TYPE,
  });
}

/**
 * Pins a saved User View to the Explorer Home dashboard using exact camelCase `viewId` configuration.
 */
export async function PinUserViewToHome(
  homePins: HomeAppPinService | null | undefined,
  view: MJUserViewEntityExtended | null | undefined,
  entity: EntityInfo | null | undefined
): Promise<PinViewToHomeOutcome> {
  if (!homePins || !view?.ID || !entity) {
    return 'unavailable';
  }
  try {
    await homePins.LoadPins();
    const added = homePins.AddPin(BuildUserViewPinInput(view, entity));
    return added ? 'pinned' : 'already-pinned';
  } catch {
    return 'error';
  }
}

/**
 * Loads dashboards accessible to the current user for inserting a `'View'` part.
 */
export async function LoadAccessibleDashboardsForView(
  provider: IMetadataProvider
): Promise<MJDashboardEntity[]> {
  const userId = provider.CurrentUser?.ID;
  if (!userId) {
    return [];
  }
  try {
    await DashboardEngine.Instance.Config(false, provider.CurrentUser, provider);
    return DashboardEngine.Instance.GetAccessibleDashboards(userId);
  } catch {
    return [];
  }
}

/**
 * Adds a saved User View (`{ type: 'View', viewId, entityName }`) to a target dashboard using
 * {@link AddPartToBaseLayout} (when base editing is permitted and selected) or
 * {@link AddCardGridUserPart} persisted to `MJ: Dashboard User States`.
 */
export async function AddUserViewToDashboard(
  args: AddUserViewToDashboardArgs
): Promise<AddUserViewToDashboardResult> {
  const { Provider, Dashboard, View, Entity, PreferredMode = 'auto' } = args;
  const user = Provider.CurrentUser;
  if (!user?.ID || !Dashboard || !View?.ID || !Entity) {
    return {
      Success: false,
      Mode: 'none',
      ErrorMessage: 'Dashboard, saved view, and authenticated user are required.',
    };
  }

  await DashboardEngine.Instance.Config(false, user, Provider);
  const config = parseDashboardConfig(Dashboard.UIConfigDetails);
  const layoutMode = ResolveDashboardLayoutMode(config);
  const partConfig = {
    type: 'View',
    viewId: View.ID,
    entityName: Entity.Name,
  };
  const partTitle = View.Name || Entity.DisplayNameOrName;
  const partIcon = Entity.Icon?.trim() || 'fa-solid fa-table';
  const perms = DashboardEngine.Instance.GetDashboardPermissions(Dashboard.ID, user.ID);
  const canEditBase = Boolean(perms?.CanEdit);

  const shouldUseBase =
    PreferredMode === 'base' || (PreferredMode === 'auto' && canEditBase);

  if (shouldUseBase && canEditBase) {
    const added = AddPartToBaseLayout(config.cardGrid, 'global', null, {
      PartTypeName: 'View',
      Title: partTitle,
      Icon: partIcon,
      Config: partConfig,
    });
    if (!added.Placement) {
      return {
        Success: false,
        Mode: 'none',
        ErrorMessage: 'Could not place the view part on the target dashboard layout.',
      };
    }
    const nextConfig: DashboardConfig = {
      ...config,
      layoutMode: layoutMode === 'card-grid' ? 'card-grid' : 'card-grid',
      cardGrid: added.CardGrid,
    };
    Dashboard.UIConfigDetails = JSON.stringify(nextConfig);
    const saved = await Dashboard.Save();
    return saved
      ? { Success: true, Mode: 'base-layout' }
      : {
          Success: false,
          Mode: 'none',
          ErrorMessage: Dashboard.LatestResult?.CompleteMessage || 'Failed to save dashboard.',
        };
  }

  // Personal user-state override layer (for read-only shared dashboards or explicit personal mode)
  const userState = await LoadDashboardCardGridUserState(Dashboard.ID, Provider);
  const roleIds = (user.UserRoles ?? []).map((ur) => ur.RoleID).filter(Boolean);
  const userAdd = AddCardGridUserPart(config.cardGrid, userState.overlay, {
    PartTypeName: 'View',
    Title: partTitle,
    Icon: partIcon,
    Config: partConfig,
    UserRoleIds: roleIds,
  });
  if (!userAdd.Applied) {
    return {
      Success: false,
      Mode: 'none',
      ErrorMessage: userAdd.Reason || 'Failed to add personal dashboard view widget.',
    };
  }

  const savedUserState = await SaveDashboardCardGridUserState(
    Dashboard.ID,
    {
      ...userState,
      overlay: userAdd.Overrides,
      updatedAt: new Date().toISOString(),
    },
    Provider
  );

  return savedUserState
    ? { Success: true, Mode: 'user-state' }
    : {
        Success: false,
        Mode: 'none',
        ErrorMessage: 'Could not persist personal dashboard state.',
      };
}

function parseDashboardConfig(raw: string | null | undefined): DashboardConfig {
  if (raw && raw.trim().length > 0) {
    try {
      const parsed = JSON.parse(raw) as DashboardConfig;
      if (parsed && typeof parsed === 'object') {
        return {
          layout: parsed.layout ?? null,
          settings: parsed.settings ?? { ...DEFAULT_DASHBOARD_SETTINGS },
          ...(parsed.layoutMode ? { layoutMode: parsed.layoutMode } : {}),
          ...(parsed.cardGrid ? { cardGrid: parsed.cardGrid } : {}),
          ...(parsed.Properties ? { Properties: parsed.Properties } : {}),
          ...(parsed.Wires ? { Wires: parsed.Wires } : {}),
        };
      }
    } catch {
      // Fall back to empty dashboard config when JSON is invalid
    }
  }
  return {
    layout: null,
    settings: { ...DEFAULT_DASHBOARD_SETTINGS },
  };
}
