import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { UserViewEngine, type MJUserViewEntityExtended } from '@memberjunction/core-entities';
import {
  EscapeSqlFilterLiteral,
  NormalizeBuiltInViewTypeName,
  type BuiltInViewTypeName,
  type IDisplayConfiguration,
} from '@memberjunction/display-core';
import { UUIDsEqual } from '@memberjunction/global';
import { ViewTypeRegistryCore } from '../registry/view-type-registry.core.js';

/** Lightweight summary of an accessible saved `MJ: User View` for property-sheet dropdowns. */
export interface SavedViewSummaryOption {
  readonly ID: string;
  readonly Name: string;
  readonly ViewTypeID: string | null;
  readonly ViewTypeName: BuiltInViewTypeName;
  readonly IsShared: boolean;
  readonly IsOwned: boolean;
}

/** Resolved metadata and display configuration for a saved view embedded inside a master-detail panel. */
export interface ResolvedSavedViewDetail {
  readonly ViewID: string;
  readonly ViewName: string;
  readonly EntityID: string;
  readonly ViewTypeID: string | null;
  readonly ViewTypeName: BuiltInViewTypeName;
  readonly DisplayConfiguration: IDisplayConfiguration | null;
  readonly ViewEntity: MJUserViewEntityExtended;
}

function isEngineScopedToProvider(
  engine: { ProviderToUse?: IMetadataProvider | null; Loaded?: boolean } | null | undefined,
  provider: IMetadataProvider,
): boolean {
  if (!engine) {
    return false;
  }
  const engineProvider = engine.ProviderToUse;
  if (!engineProvider) {
    return true;
  }
  return engineProvider === provider;
}

function resolveViewTypeNameFromId(
  viewTypeId: string | null | undefined,
  provider?: IMetadataProvider | null,
): BuiltInViewTypeName {
  const trimmed = viewTypeId?.trim();
  if (!trimmed) {
    return 'Grid';
  }
  const direct = NormalizeBuiltInViewTypeName(trimmed);
  if (direct) {
    return direct;
  }
  try {
    const registry = ViewTypeRegistryCore.Instance;
    if (!provider || isEngineScopedToProvider(registry, provider)) {
      const viewTypes = registry.ViewTypes ?? [];
      for (const vt of viewTypes) {
        if (UUIDsEqual(vt.ID, trimmed)) {
          return (
            NormalizeBuiltInViewTypeName(vt.Name) ??
            NormalizeBuiltInViewTypeName(vt.DriverClass) ??
            'Grid'
          );
        }
      }
    }
  } catch {
    // Registry not yet initialized; fall back to Grid
  }
  return 'Grid';
}

function parseDisplayState(raw: string | null | undefined): IDisplayConfiguration | null {
  if (!raw || raw.trim().length === 0) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as IDisplayConfiguration;
    }
    return null;
  } catch {
    return null;
  }
}

async function ensureDefaultEnginesLoaded(
  provider: IMetadataProvider,
  contextUser?: UserInfo | null,
): Promise<boolean> {
  const user = contextUser ?? provider.CurrentUser;
  let uvMatchesProvider = false;
  try {
    const uvEngine = UserViewEngine.Instance;
    if (uvEngine && isEngineScopedToProvider(uvEngine, provider)) {
      if (!uvEngine.Loaded && typeof uvEngine.Config === 'function') {
        await uvEngine.Config(false, user, provider);
      }
      uvMatchesProvider = isEngineScopedToProvider(uvEngine, provider);
    }
  } catch {
    uvMatchesProvider = false;
  }
  try {
    const vtRegistry = ViewTypeRegistryCore.Instance;
    if (vtRegistry && (!vtRegistry.ViewTypes || vtRegistry.ViewTypes.length === 0) && isEngineScopedToProvider(vtRegistry, provider)) {
      await vtRegistry.Config(false, user, provider);
    }
  } catch {
    // Fallback to direct name normalization / Grid
  }
  return uvMatchesProvider;
}

/**
 * Resolves an accessible saved `MJ: User View` by ID (respecting `UserCanView` and per-provider scoping),
 * including its resolved canonical `BuiltInViewTypeName` and parsed `DisplayState`.
 */
export async function ResolveSavedViewDetailConfig(
  savedViewId: string,
  provider: IMetadataProvider | null | undefined,
  contextUser?: UserInfo | null,
): Promise<ResolvedSavedViewDetail | null> {
  const trimmedId = savedViewId?.trim();
  if (!trimmedId || !provider) {
    return null;
  }

  const useSingleton = await ensureDefaultEnginesLoaded(provider, contextUser);
  let view: MJUserViewEntityExtended | undefined;
  if (useSingleton) {
    view = UserViewEngine.Instance?.GetViewById(trimmedId);
  } else {
    const escapedId = EscapeSqlFilterLiteral(trimmedId);
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJUserViewEntityExtended>({
      EntityName: 'MJ: User Views',
      ExtraFilter: {
        default: `[ID] = '${escapedId}'`,
        sqlserver: `[ID] = '${escapedId}'`,
        postgresql: `"ID" = '${escapedId}'`,
      },
      MaxRows: 1,
      ResultType: 'entity_object',
    });
    view = res.Success ? res.Results?.[0] : undefined;
  }

  if (!view || !view.UserCanView) {
    return null;
  }

  return {
    ViewID: view.ID,
    ViewName: view.Name,
    EntityID: view.EntityID,
    ViewTypeID: view.ViewTypeID ?? null,
    ViewTypeName: resolveViewTypeNameFromId(view.ViewTypeID, provider),
    DisplayConfiguration: parseDisplayState(view.DisplayState),
    ViewEntity: view,
  };
}

/**
 * Lists all saved `MJ: User Views` accessible to the current user for `entityId`
 * (respecting per-provider scoping), enriched with their canonical `BuiltInViewTypeName` badge.
 */
export async function ListAccessibleSavedViewsForEntity(
  entityId: string,
  provider: IMetadataProvider | null | undefined,
  contextUser?: UserInfo | null,
): Promise<SavedViewSummaryOption[]> {
  const trimmedId = entityId?.trim();
  if (!trimmedId || !provider) {
    return [];
  }

  const useSingleton = await ensureDefaultEnginesLoaded(provider, contextUser);
  const user = contextUser ?? provider.CurrentUser;
  let views: MJUserViewEntityExtended[] = [];

  if (useSingleton) {
    views = UserViewEngine.Instance?.GetAccessibleViewsForEntity(trimmedId) ?? [];
  } else {
    const escapedEntityId = EscapeSqlFilterLiteral(trimmedId);
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJUserViewEntityExtended>({
      EntityName: 'MJ: User Views',
      ExtraFilter: {
        default: `[EntityID] = '${escapedEntityId}'`,
        sqlserver: `[EntityID] = '${escapedEntityId}'`,
        postgresql: `"EntityID" = '${escapedEntityId}'`,
      },
      ResultType: 'entity_object',
    });
    if (res.Success && Array.isArray(res.Results)) {
      views = res.Results.filter((v) => v.UserCanView);
    }
  }

  return views.map((view) => ({
    ID: view.ID,
    Name: view.Name,
    ViewTypeID: view.ViewTypeID ?? null,
    ViewTypeName: resolveViewTypeNameFromId(view.ViewTypeID, provider),
    IsShared: Boolean(view.IsShared),
    IsOwned: Boolean(user?.ID && UUIDsEqual(view.UserID, user.ID)),
  }));
}
