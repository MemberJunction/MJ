import { Component, Injectable, Injector, Input, type ViewContainerRef } from '@angular/core';
import {
  CompositeKey,
  type EntityInfo,
  type IMetadataProvider,
  type PropertyValue,
  type UserInfo,
} from '@memberjunction/core';
import { DashboardEngine, type MJDashboardEntity } from '@memberjunction/core-entities';
import {
  GetDashboardBoundEntityName,
  MatchDashboardsForEntity,
  type DashboardMatchCandidate,
} from '@memberjunction/dashboards-core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import {
  BaseGridDashboardDetailDriver,
  GRID_DASHBOARD_DETAIL_DRIVER_KEY,
  MJ_MASTER_DETAIL_NESTING_DEPTH,
  MJ_VISITED_DASHBOARD_IDS,
  type GridDashboardDetailCatalogResult,
  type GridDashboardDetailMountHandle,
  type GridDashboardDetailMountRequest,
} from '@memberjunction/ng-data-viewer';
import { DashboardViewerComponent } from '../dashboard-viewer/dashboard-viewer.component';
import type { DashboardNavRequestEvent } from '../models/dashboard-types';

/** Lightweight standalone notice rendered when the current user lacks read access to an embedded dashboard. */
@Component({
  standalone: true,
  selector: 'mj-dashboard-detail-unavailable',
  template: `
    <div class="mj-dashboard-detail-unavailable" role="status" data-testid="dashboard-detail-permission-denied">
      <i class="fa-solid fa-lock" aria-hidden="true"></i>
      <span>{{ Message }}</span>
    </div>
  `,
  styles: [
    `
      .mj-dashboard-detail-unavailable {
        display: flex;
        align-items: center;
        gap: var(--mj-space-2);
        padding: var(--mj-space-3) var(--mj-space-4);
        border: 1px solid var(--mj-border-default);
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface-sunken);
        color: var(--mj-text-secondary);
        font-size: var(--mj-text-sm);
      }
    `,
  ],
})
class DashboardDetailUnavailableComponent {
  @Input() public Message = 'This dashboard is unavailable or you do not have permission to view it.';
}

/**
 * Concrete Angular driver bridging `@memberjunction/ng-data-viewer`'s zero-circular-dependency
 * Grid Row Expansion dashboard contracts with `<mj-dashboard-viewer>` and `MatchDashboardsForEntity`.
 *
 * Enforces `DashboardEngine` read permissions on both catalog discovery and embedded mount (H2),
 * prevents cross-entity key leaks on nested `OpenDashboard` navigation (H3), and propagates
 * both `MJ_VISITED_DASHBOARD_IDS` and `MJ_MASTER_DETAIL_NESTING_DEPTH`.
 */
@Injectable({ providedIn: 'root' })
@RegisterClass(BaseGridDashboardDetailDriver, GRID_DASHBOARD_DETAIL_DRIVER_KEY)
export class AngularGridDashboardDetailDriver extends BaseGridDashboardDetailDriver<ViewContainerRef> {
  public override async ListDashboardsForEntity(
    entityInfo: EntityInfo,
    provider: IMetadataProvider,
    contextUser?: UserInfo,
  ): Promise<GridDashboardDetailCatalogResult> {
    const candidates = await this.loadAccessibleConfigDashboards(provider, contextUser);
    const deniedFieldNames = this.collectDeniedFieldNames(entityInfo, contextUser ?? provider.CurrentUser);
    const matched = MatchDashboardsForEntity(candidates, entityInfo, {
      DeniedFieldNames: deniedFieldNames,
    });
    return {
      DirectMatches: matched.DirectMatches,
      ForeignKeyMatches: matched.ForeignKeyMatches,
    };
  }

  public override async MountDashboard(
    host: ViewContainerRef,
    request: GridDashboardDetailMountRequest,
  ): Promise<GridDashboardDetailMountHandle> {
    const user = request.ContextUser ?? request.Provider.CurrentUser;
    const permCheck = await this.checkDashboardReadPermission(request.DashboardID, request.Provider, user);
    if (!permCheck.Allowed) {
      host.clear();
      const noticeRef = host.createComponent(DashboardDetailUnavailableComponent);
      noticeRef.instance.Message = permCheck.Reason;
      noticeRef.changeDetectorRef.detectChanges();
      return {
        UpdateBoundRecord: () => undefined,
        Destroy: () => noticeRef.destroy(),
      };
    }

    const childInjector = Injector.create({
      providers: [
        { provide: MJ_VISITED_DASHBOARD_IDS, useValue: request.VisitedDashboardIds },
        { provide: MJ_MASTER_DETAIL_NESTING_DEPTH, useValue: request.NestingDepth },
      ],
      parent: host.injector,
    });

    host.clear();
    const ref = host.createComponent(DashboardViewerComponent, { injector: childInjector });
    const viewer = ref.instance;
    viewer.Provider = request.Provider;
    viewer.CompactEmbedded = true;
    viewer.AllowRecordPicker = false;
    viewer.ShowToolbar = false;
    viewer.ShowBreadcrumb = false;
    viewer.CanEdit = false;
    viewer.IsEditing = false;
    viewer.VisitedDashboardIds = [...request.VisitedDashboardIds];
    viewer.BoundRecordKey = request.BoundRecordKey;
    viewer.BoundRecord = request.BoundRecord;
    viewer.Properties = request.ExtraPropertyValues
      ? this.normalizePropertyValues(request.ExtraPropertyValues)
      : {};
    viewer.DashboardId = request.DashboardID;

    let currentBoundKey: CompositeKey | string = request.BoundRecordKey;

    const navSub = viewer.NavigationRequested.subscribe((event: DashboardNavRequestEvent) => {
      const req = event?.request;
      if (!req) return;
      if (req.type === 'OpenEntityRecord' && req.entityName && req.recordId) {
        request.OnOpenEntityRecord?.(req.entityName, req.recordId);
      } else if (req.type === 'OpenDashboard' && req.dashboardId) {
        // H3: Only forward the outer panel's bound entity/key when target is the same dashboard
        // OR bound to the exact same entity; otherwise open without leaking an unrelated record key.
        const targetEntity = this.lookupDashboardBoundEntity(req.dashboardId, request.Provider);
        const sameDashboard = UUIDsEqual(req.dashboardId, request.DashboardID);
        const sameEntity = Boolean(
          targetEntity && targetEntity.toLowerCase() === request.BoundEntityName.trim().toLowerCase(),
        );
        if (sameDashboard || sameEntity) {
          const keyStr = currentBoundKey instanceof CompositeKey
            ? currentBoundKey.ToCompactURLSegment()
            : String(currentBoundKey ?? '');
          request.OnOpenDashboard?.(req.dashboardId, request.BoundEntityName, keyStr);
        } else {
          request.OnOpenDashboard?.(req.dashboardId, targetEntity ?? '', '');
        }
      }
    });

    ref.changeDetectorRef.detectChanges();

    return {
      UpdateBoundRecord: (
        boundRecordKey: CompositeKey | string,
        boundRecord: GridDashboardDetailMountRequest['BoundRecord'],
        extraPropertyValues?: Record<string, unknown>,
      ): void => {
        currentBoundKey = boundRecordKey;
        viewer.BoundRecordKey = boundRecordKey;
        viewer.BoundRecord = boundRecord;
        viewer.Properties = extraPropertyValues
          ? this.normalizePropertyValues(extraPropertyValues)
          : {};
        ref.changeDetectorRef.markForCheck();
      },
      Destroy: (): void => {
        navSub.unsubscribe();
        ref.destroy();
      },
    };
  }

  /**
   * Loads ONLY dashboards the current user has permission to read via `DashboardEngine`.
   * Never falls back to an unscoped `RunView` over `MJ: Dashboards` (H2).
   */
  private async loadAccessibleConfigDashboards(
    provider: IMetadataProvider,
    contextUser?: UserInfo,
  ): Promise<DashboardMatchCandidate[]> {
    const user = contextUser ?? provider.CurrentUser;
    if (!user?.ID) {
      return [];
    }
    try {
      const engine = DashboardEngine.GetProviderInstance<DashboardEngine>(provider, DashboardEngine) as DashboardEngine;
      if (!engine) {
        return [];
      }
      await engine.Config(false, user, provider);
      if (engine.IsPermissionConstrained) {
        return [];
      }
      const accessible: readonly MJDashboardEntity[] = typeof engine.GetAccessibleDashboards === 'function'
        ? engine.GetAccessibleDashboards(user.ID)
        : [];
      return accessible
        .filter((d) => d.Type === 'Config')
        .map((d) => ({
          ID: d.ID,
          Name: d.Name,
          Description: d.Description,
          Type: d.Type,
          UIConfigDetails: d.UIConfigDetails,
        }));
    } catch {
      return [];
    }
  }

  private async checkDashboardReadPermission(
    dashboardId: string,
    provider: IMetadataProvider,
    user?: UserInfo,
  ): Promise<{ Allowed: boolean; Reason: string }> {
    const deniedMsg = 'You do not have permission to view this embedded dashboard.';
    if (!user?.ID) {
      return { Allowed: false, Reason: deniedMsg };
    }
    try {
      const engine = DashboardEngine.GetProviderInstance<DashboardEngine>(provider, DashboardEngine) as DashboardEngine;
      if (!engine) {
        return { Allowed: false, Reason: deniedMsg };
      }
      await engine.Config(false, user, provider);
      if (engine.IsPermissionConstrained) {
        return { Allowed: false, Reason: deniedMsg };
      }
      if (typeof engine.CanUserReadDashboard !== 'function' || !engine.CanUserReadDashboard(dashboardId, user.ID)) {
        return { Allowed: false, Reason: deniedMsg };
      }
      return { Allowed: true, Reason: '' };
    } catch {
      // Fail closed if permission engine explicitly throws on a real provider
      return { Allowed: false, Reason: deniedMsg };
    }
  }

  private lookupDashboardBoundEntity(dashboardId: string, provider: IMetadataProvider): string | null {
    try {
      const engine = DashboardEngine.GetProviderInstance<DashboardEngine>(provider, DashboardEngine) as DashboardEngine;
      const target = engine?.Dashboards?.find((d) => UUIDsEqual(d.ID, dashboardId));
      return target ? GetDashboardBoundEntityName(target) : null;
    } catch {
      return null;
    }
  }

  private collectDeniedFieldNames(entityInfo: EntityInfo, user?: UserInfo): Set<string> {
    const denied = new Set<string>();
    if (!user || !entityInfo.EffectiveReadFieldSecurityApplies) {
      return denied;
    }
    for (const field of entityInfo.Fields ?? []) {
      if (!entityInfo.IsFieldReadableByUser(field.Name, user)) {
        denied.add(field.Name);
      }
    }
    return denied;
  }

  private normalizePropertyValues(raw: Record<string, unknown>): Record<string, PropertyValue> {
    const normalized: Record<string, PropertyValue> = {};
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean' || v === null) {
        normalized[k] = v;
      } else if (v instanceof Date && !Number.isNaN(v.getTime())) {
        normalized[k] = v.toISOString();
      }
    }
    return normalized;
  }
}

/**
 * Tree-shake guard imported by bootstrap manifests so `@RegisterClass` executes and
 * registers `BaseGridDashboardDetailDriver` -> `GRID_DASHBOARD_DETAIL_DRIVER_KEY`.
 */
export function LoadAngularGridDashboardDetailDriver(): void {
  void AngularGridDashboardDetailDriver;
}
