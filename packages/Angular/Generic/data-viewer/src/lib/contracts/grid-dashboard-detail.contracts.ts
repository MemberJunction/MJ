import { InjectionToken, type ViewContainerRef } from '@angular/core';
import type { CompositeKey, EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { RequiresSubclass } from '@memberjunction/global';
import type { DisplayRecord } from '@memberjunction/display-core';

/** ClassFactory registration key resolved when Angular DI tokens are not locally provided. */
export const GRID_DASHBOARD_DETAIL_DRIVER_KEY = 'GridDashboardDetailDriver';

/** Discovered entity-bound dashboard eligible for embedding inside a Grid detail row. */
export interface GridDashboardDetailCatalogItem {
  readonly DashboardID: string;
  readonly DashboardName: string;
  readonly Description: string | null;
  readonly BoundEntityName: string;
  readonly MatchKind: 'direct' | 'foreign-key';
  readonly SourceForeignKeyField?: string;
  readonly SourceForeignKeyDisplayName?: string;
  readonly LayoutMode: 'card-grid' | 'golden-layout';
}

/** Ranked entity-bound dashboard catalog grouped into direct PK matches and outbound FK matches. */
export interface GridDashboardDetailCatalogResult {
  readonly DirectMatches: readonly GridDashboardDetailCatalogItem[];
  readonly ForeignKeyMatches: readonly GridDashboardDetailCatalogItem[];
}

/** Request payload passed to {@link GridDashboardDetailRenderer.MountDashboard}. */
export interface GridDashboardDetailMountRequest {
  readonly DashboardID: string;
  readonly BoundEntityName: string;
  readonly BoundRecordKey: CompositeKey | string;
  readonly BoundRecord: DisplayRecord | null;
  readonly ExtraPropertyValues?: Record<string, unknown>;
  readonly Provider: IMetadataProvider;
  readonly ContextUser?: UserInfo;
  readonly VisitedDashboardIds: readonly string[];
  readonly NestingDepth: number;
  readonly OnOpenEntityRecord?: (entityName: string, recordKey: string) => void;
  readonly OnOpenDashboard?: (dashboardId: string, boundEntityName: string, recordKey: string) => void;
}

/** Lifecycle handle returned by {@link GridDashboardDetailRenderer.MountDashboard}. */
export interface GridDashboardDetailMountHandle {
  readonly Destroy: () => void;
  readonly UpdateBoundRecord: (
    boundRecordKey: CompositeKey | string,
    boundRecord: DisplayRecord | null,
    extraPropertyValues?: Record<string, unknown>,
  ) => void;
}

/**
 * Strongly typed zero-circular-dependency renderer contract mounting an entity-bound
 * `<mj-dashboard-viewer>` inside an expanded Grid row detail slot.
 */
export interface GridDashboardDetailRenderer {
  MountDashboard(
    host: ViewContainerRef,
    request: GridDashboardDetailMountRequest,
  ): Promise<GridDashboardDetailMountHandle>;
}

/**
 * Strongly typed zero-circular-dependency catalog contract discovering Direct and Related-FK
 * entity-bound dashboards for a given `EntityInfo`.
 */
export interface DashboardDetailCatalogProvider {
  ListDashboardsForEntity(
    entityInfo: EntityInfo,
    provider: IMetadataProvider,
    contextUser?: UserInfo,
  ): Promise<GridDashboardDetailCatalogResult>;
}

/** Angular DI token for mounting `<mj-dashboard-viewer>` inside Grid detail rows (provided by `@memberjunction/ng-dashboard-viewer`). */
export const MJ_GRID_DASHBOARD_DETAIL_RENDERER = new InjectionToken<GridDashboardDetailRenderer>(
  'MJ_GRID_DASHBOARD_DETAIL_RENDERER',
);

/** Angular DI token for discovering entity-bound dashboards in Row Expansion property sheets (provided by `@memberjunction/ng-dashboard-viewer`). */
export const MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER = new InjectionToken<DashboardDetailCatalogProvider>(
  'MJ_DASHBOARD_DETAIL_CATALOG_PROVIDER',
);

/** Angular DI token propagating active ancestor dashboard IDs down nested viewers to prevent recursive dashboard cycles. */
export const MJ_VISITED_DASHBOARD_IDS = new InjectionToken<readonly string[]>(
  'MJ_VISITED_DASHBOARD_IDS',
);

/** Injection token propagating master-detail nesting depth across embedded dashboard boundaries. */
export const MJ_MASTER_DETAIL_NESTING_DEPTH = new InjectionToken<number>(
  'MJ_MASTER_DETAIL_NESTING_DEPTH',
);

/**
 * Abstract ClassFactory fallback driver bridging L2A/L3A Grid Master-Detail surfaces with
 * `@memberjunction/ng-dashboard-viewer` with zero circular package dependencies.
 */
@RequiresSubclass()
export abstract class BaseGridDashboardDetailDriver<THost = ViewContainerRef>
  implements DashboardDetailCatalogProvider {
  public abstract ListDashboardsForEntity(
    entityInfo: EntityInfo,
    provider: IMetadataProvider,
    contextUser?: UserInfo,
  ): Promise<GridDashboardDetailCatalogResult>;

  public abstract MountDashboard(
    host: THost,
    request: GridDashboardDetailMountRequest,
  ): Promise<GridDashboardDetailMountHandle>;
}
