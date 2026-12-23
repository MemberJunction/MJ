import { EventEmitter } from '@angular/core';
import type { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import {
  NormalizeBuiltInViewTypeName,
  type DisplayRecord,
  type SortState,
  type TimelineViewConfigSpec,
} from '@memberjunction/display-core';
import { EntitySchemaAdapter } from '@memberjunction/viewing-core';
import type { IDataRenderer } from '../contracts/data-renderer.contracts';
import {
  DataViewerRelatedRecordEventArgs,
  DataViewerRowEventArgs,
} from '../contracts/data-viewer.events';
import {
  MapLegacyTimelineToGanttConfig,
  ShouldDelegateTimelineToGantt,
} from '../helpers/display-config.helper';

/**
 * Structural mirror of `@memberjunction/ng-entity-viewer`'s legacy camelCase `IViewRenderer<TConfig>`
 * contract, keeping L2A `@memberjunction/ng-data-viewer` completely decoupled from L3A packages.
 */
export interface ILegacyViewRendererLike<TConfig = unknown> {
  entity: EntityInfo | null; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  records: Record<string, unknown>[]; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  selectedRecordId: string | null; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  filterText: string | null; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  config: TConfig; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  provider?: IMetadataProvider | null; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  totalRecordCount?: number; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  page?: number; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  pageSize?: number; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  isLoading?: boolean; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  SavedViewID?: string | null;

  recordSelected: EventEmitter<unknown>; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  recordOpened: EventEmitter<unknown>; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  OpenRelatedRecordRequested?: EventEmitter<{ entityName: string; recordKey: unknown }>;
  openRelatedRecordRequested?: EventEmitter<{ entityName: string; recordKey: unknown }>; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  createRecordRequested?: EventEmitter<void>; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  configChanged: EventEmitter<TConfig>; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  dataRequest?: EventEmitter<{ sort?: Array<{ field: string; direction: 'asc' | 'desc' }>; page?: number; pageSize?: number; loadAll?: boolean }>; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  configureRequested?: EventEmitter<void>; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  DrilldownToGridRequested?: EventEmitter<{ Filters: Array<{ Field: string; Value: string | null; IsBlank?: boolean; ExcludeValues?: string[] }>; Label: string }>;

  exportRecords?(format?: 'csv' | 'excel' | 'json'): Promise<boolean>; // case-violation-ok-legacy-back-compat: mirrors legacy IViewRenderer camelCase contract
  ResetDrilldownTabs?(): void;
}

/** Result of adapting a legacy `IViewRenderer` request, noting any Timeline→Gantt delegation. */
export interface LegacyBridgeResolution {
  EffectiveViewType: string;
  DelegatedFromTimelineGantt: boolean;
  Config: Record<string, unknown>;
}

/**
 * Resolves a legacy ViewType name + config, cleanly delegating saved `Timeline` views
 * with `layoutMode: 'gantt'` to `GanttViewType` with mapped config keys.
 */
export function ResolveLegacyViewTypeDelegation(
  viewTypeNameOrDriver: string,
  config: Record<string, unknown> | null | undefined,
): LegacyBridgeResolution {
  if (ShouldDelegateTimelineToGantt(viewTypeNameOrDriver, config)) {
    return {
      EffectiveViewType: 'Gantt',
      DelegatedFromTimelineGantt: true,
      Config: MapLegacyTimelineToGanttConfig(config as TimelineViewConfigSpec) as Record<string, unknown>,
    };
  }
  return {
    EffectiveViewType: viewTypeNameOrDriver,
    DelegatedFromTimelineGantt: false,
    Config: { ...(config ?? {}) },
  };
}

/** Options configuring {@link BindLegacyRendererToDataRenderer}. */
export interface LegacyRendererBridgeOptions {
  /**
   * Source legacy ViewType name or `DriverClass` (e.g. `'Timeline'` or `'TimelineViewType'`),
   * kept separate from `targetRenderer.ViewTypeName` so a saved Timeline `layoutMode: 'gantt'`
   * config is mapped to Gantt keys strictly when the target renderer is `Gantt`.
   */
  SourceViewType?: string;
}

/** Subscription handle returned by {@link BindLegacyRendererToDataRenderer}. */
export interface LegacyRendererBridgeBinding {
  /** True when the binding delegated a saved Timeline `layoutMode: 'gantt'` view onto a Gantt target. */
  readonly DelegatedFromTimelineGantt: boolean;
  /** Pushes latest legacy `IViewRenderer` inputs onto the wrapped PascalCase `IDataRenderer`. */
  SyncInputs(): void;
  /** Unsubscribes all forwarded event emitters cleanly. */
  Dispose(): void;
}

/**
 * Adapts a camelCase legacy {@link ILegacyViewRendererLike} host surface onto a strict
 * PascalCase {@link IDataRenderer}, preserving synchronous cancelation, FK navigation,
 * drill-down, sort/page data requests, and config persistence.
 */
export function BindLegacyRendererToDataRenderer<TConfig = Record<string, unknown>>(
  legacyHost: ILegacyViewRendererLike<TConfig>,
  targetRenderer: IDataRenderer<TConfig>,
  options?: LegacyRendererBridgeOptions,
): LegacyRendererBridgeBinding {
  const unsubscribes: Array<() => void> = [];
  let delegatedFromTimelineGantt = false;

  const syncInputs = (): void => {
    targetRenderer.Provider = legacyHost.provider ?? null;
    targetRenderer.Schema = legacyHost.entity
      ? EntitySchemaAdapter.FromEntity(legacyHost.entity, { User: legacyHost.provider?.CurrentUser ?? null })
      : null;
    targetRenderer.Data = (legacyHost.records ?? []) as DisplayRecord[];
    targetRenderer.SelectedKeys = legacyHost.selectedRecordId ? [legacyHost.selectedRecordId] : [];
    targetRenderer.UniversalSettings = {
      ...(legacyHost.filterText != null ? { searchText: legacyHost.filterText } : {}),
    };

    const rawConfig = (legacyHost.config ?? {}) as Record<string, unknown>;
    const targetNormalized =
      NormalizeBuiltInViewTypeName(targetRenderer.ViewTypeName) ?? targetRenderer.ViewTypeName;
    const sourceType = options?.SourceViewType ?? null;
    let effectiveConfig: Record<string, unknown> = { ...rawConfig };
    delegatedFromTimelineGantt = false;

    if (sourceType && targetNormalized === 'Gantt') {
      const delegated = ResolveLegacyViewTypeDelegation(sourceType, rawConfig);
      if (delegated.DelegatedFromTimelineGantt) {
        effectiveConfig = delegated.Config;
        delegatedFromTimelineGantt = true;
      }
    }

    targetRenderer.Config = effectiveConfig as TConfig;
    targetRenderer.Loading = Boolean(legacyHost.isLoading);
    targetRenderer.TotalRowCount = legacyHost.totalRecordCount ?? legacyHost.records.length;
  };

  syncInputs();

  const subSelect = targetRenderer.AfterRowSelect.subscribe((args: DataViewerRowEventArgs) => {
    if (!args.Cancel) {
      legacyHost.recordSelected.emit(args.Row);
    }
  });
  unsubscribes.push(() => subSelect.unsubscribe());

  const subOpen = targetRenderer.AfterRowOpen.subscribe((args: DataViewerRowEventArgs) => {
    if (!args.Cancel) {
      legacyHost.recordOpened.emit(args.Row);
    }
  });
  unsubscribes.push(() => subOpen.unsubscribe());

  const subRelated = targetRenderer.AfterRelatedRecordOpen.subscribe(
    (args: DataViewerRelatedRecordEventArgs) => {
      if (args.Cancel) return;
      const payload = { entityName: args.TargetEntityName, recordKey: args.RecordKey };
      if (legacyHost.OpenRelatedRecordRequested) {
        legacyHost.OpenRelatedRecordRequested.emit(payload);
      } else if (legacyHost.openRelatedRecordRequested) {
        legacyHost.openRelatedRecordRequested.emit(payload);
      }
    },
  );
  unsubscribes.push(() => subRelated.unsubscribe());

  const subConfig = targetRenderer.ConfigChange.subscribe((cfg: TConfig) => {
    legacyHost.configChanged.emit(cfg);
  });
  unsubscribes.push(() => subConfig.unsubscribe());

  if (targetRenderer.DataRequest && legacyHost.dataRequest) {
    const subDataReq = targetRenderer.DataRequest.subscribe((req) => {
      const legacySort = req.Sort
        ?.filter((s: SortState): s is { field: string; direction: 'asc' | 'desc' } => s.direction === 'asc' || s.direction === 'desc');
      legacyHost.dataRequest!.emit({
        ...(legacySort ? { sort: legacySort } : {}),
        ...(req.Page !== undefined ? { page: req.Page } : {}),
        ...(req.PageSize !== undefined ? { pageSize: req.PageSize } : {}),
        ...(req.LoadAll !== undefined ? { loadAll: req.LoadAll } : {}),
      });
    });
    unsubscribes.push(() => subDataReq.unsubscribe());
  }

  if (targetRenderer.ConfigureRequested && legacyHost.configureRequested) {
    const subCfgReq = targetRenderer.ConfigureRequested.subscribe(() => {
      legacyHost.configureRequested!.emit();
    });
    unsubscribes.push(() => subCfgReq.unsubscribe());
  }

  if (targetRenderer.CreateRecordRequested && legacyHost.createRecordRequested) {
    const subCreateReq = targetRenderer.CreateRecordRequested.subscribe(() => {
      legacyHost.createRecordRequested!.emit();
    });
    unsubscribes.push(() => subCreateReq.unsubscribe());
  }

  if (targetRenderer.DrilldownRequested && legacyHost.DrilldownToGridRequested) {
    const subDrill = targetRenderer.DrilldownRequested.subscribe((req) => {
      legacyHost.DrilldownToGridRequested!.emit({
        Label: req.Label,
        Filters: req.Filters,
      });
    });
    unsubscribes.push(() => subDrill.unsubscribe());
  }

  return {
    get DelegatedFromTimelineGantt(): boolean {
      return delegatedFromTimelineGantt;
    },
    SyncInputs: syncInputs,
    Dispose: () => {
      for (const unsub of unsubscribes) {
        unsub();
      }
    },
  };
}
