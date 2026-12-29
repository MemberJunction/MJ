/**
 * Standard built-in tab keys supported by the unified View Properties studio
 * (`<mj-view-config-panel>`).
 */
export type ViewConfigStandardTabKey =
  | 'view-type'
  | 'type-settings'
  | 'columns'
  | 'filters'
  | 'sorting'
  | 'aggregates'
  | 'sharing'
  | 'properties';

/**
 * Pluggable per-tab component definition inside `ViewTypeConfiguration.PropSheetTabs`.
 * The View Properties studio resolves `DriverClass` through `MJGlobal.Instance.ClassFactory`
 * and renders the plugin component inside its own left-rail tab.
 */
export interface ViewConfigCustomTabDefinition {
  /** Stable unique tab key (e.g. 'chart-styling', 'geo-layers'). */
  Key: string;
  /** Tab display label in the View Properties left rail. */
  Label: string;
  /** Optional Font Awesome icon class (e.g. 'fa-solid fa-palette'). */
  Icon?: string;
  /** Registered ClassFactory driver class implementing a pluggable prop-sheet tab component. */
  DriverClass: string;
}

/**
 * Either a built-in standard tab key or a pluggable custom tab descriptor.
 */
export type ViewConfigTabEntry = ViewConfigStandardTabKey | ViewConfigCustomTabDefinition;

/**
 * Metadata-driven subtype schematic preview rule for Saved View cards (e.g., Data Explorer Overview).
 * Matches a property inside the saved view's `DisplayState.viewTypeConfigs[viewTypeId]` bag
 * to display a subtype badge (`Chart · Donut`) and crisp `--mj-*`-tokenized schematic SVG.
 */
export interface ViewTypePreviewMotifRule {
  /** Config property name in `DisplayState.viewTypeConfigs[viewTypeId]` to match (e.g. `'chartType'`, `'renderMode'`). */
  MatchField: string;
  /** Expected value (case-insensitive string match, e.g. `'donut'`, `'combo'`, `'cluster'`, `'heatmap'`, `'gantt'`). */
  MatchValue: string;
  /** Crisp subtype suffix appended to the badge (e.g. `'Donut'` -> `'Chart · Donut'`). */
  SubtypeLabel?: string;
  /** Compact schematic SVG markup using strictly `var(--mj-*)` CSS tokens (`viewBox="0 0 160 56"`). */
  PreviewSvg: string;
}

/**
 * Metadata-driven configuration stored as JSON in `MJ: View Types.Configuration`.
 * CodeGen emits a typed `ConfigurationObject` accessor on `MJViewTypeEntity` returning
 * `MJViewTypeEntity_ViewTypeConfiguration | null`.
 */
export interface ViewTypeConfiguration {
  /**
   * - `'unified'` (default): mounts `PropertySheetDriverClass` inside the `'type-settings'` tab
   *   alongside the standard/custom tabs declared in `PropSheetTabs`.
   * - `'custom'`: `PropertySheetDriverClass` completely takes over the entire View Properties dialog.
   */
  PropertySheetMode?: 'unified' | 'custom';
  /** Ordered list of tabs shown in the unified View Properties dialog. */
  PropSheetTabs?: ViewConfigTabEntry[];
  /** Which tab activates by default when opening View Properties (e.g. `'columns'` or `'type-settings'`). */
  DefaultPropSheetTab?: string;
  /** Custom display label for the built-in `'type-settings'` tab (e.g. `'Chart Studio'`). */
  TypeSettingsTabLabel?: string;
  /** Custom Font Awesome icon class for the built-in `'type-settings'` tab. */
  TypeSettingsTabIcon?: string;
  /**
   * Whether saving requires at least one visible GridState column
   * (`true` for Grid; `false` for Chart, Pivot, Map, Kanban, Cards, Timeline, Calendar, Cluster, TagCloud).
   */
  RequiresVisibleColumns?: boolean;
  /** Whether the ViewType supports multi-column sorting in View Properties. */
  SupportsSorting?: boolean;
  /** Whether the ViewType supports summary aggregates in View Properties. */
  SupportsAggregates?: boolean;
  /** Whether the ViewType supports interactive drill-down tabs. */
  SupportsDrillDown?: boolean;
  /** Default schematic SVG preview (`viewBox="0 0 160 56"`, strictly `--mj-*` CSS tokens) for Saved View cards. */
  DefaultPreviewSvg?: string;
  /** Ordered subtype preview rules matching saved view config properties for richer card thumbnails & subtype badges. */
  PreviewMotifs?: ViewTypePreviewMotifRule[];
}
