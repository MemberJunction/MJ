import type { IMetadataProvider, PlatformSQL } from '@memberjunction/core';
import { RecordSourceContext } from './record-open-style';

/**
 * Options for controlling navigation behavior
 */
export interface NavigationOptions {
  /**
   * Origin override for record opens (records-style origin crumb).
   * - omitted: NavigationService snapshots the active app/tab — correct for
   *   in-tab surfaces, WRONG for overlays/dialogs (it blames the page behind
   *   them).
   * - a RecordSourceContext: used verbatim. Overlay surfaces set at least
   *   `sourceLabel` ('Conversation', 'Search', ...), plus app/nav-label when
   *   there is a real place to return to.
   * - 'none': the open has no meaningful origin (e.g. recreating a closed
   *   tab from browser history) — no crumb is rendered.
   */
  recordSource?: RecordSourceContext | 'none';

  /**
   * Force creation of a new tab instead of replacing temporary tabs
   * If not specified, the NavigationService will use global shift-key detection
   */
  forceNewTab?: boolean;

  /**
   * Create the tab as a pinned (permanent) tab
   */
  pinTab?: boolean;

  /**
   * Focus the tab after creation (default: true)
   */
  focusTab?: boolean;

  /**
   * Replace the currently active tab instead of creating a new one
   */
  replaceActive?: boolean;

  /**
   * Initial values to populate when creating a new record.
   * Should be a plain object with field names as keys.
   */
  newRecordValues?: Record<string, unknown> | string;

  /**
   * URL query parameters to set on the tab after navigation.
   * Use null values to remove a query param.
   */
  queryParams?: Record<string, string | null>;

  /**
   * Open the record in the CodeGen standard form even when a custom form is
   * registered (MJ#4755). Applied as the tab's `form=standard` query param —
   * on a new tab or on the existing tab the open focused — which the record
   * resource hands to the form host. Omit to leave the tab's mode unchanged.
   */
  formMode?: 'standard';

  /**
   * Bypass any registered {@link BaseEntityRecordOpener} application handlers and
   * open the record directly in the standard Entity Form. Useful for raw-data
   * inspection surfaces such as Data Explorer.
   */
  ForceEntityForm?: boolean;

  /**
   * Optional metadata provider associated with the originating surface. Forwarded to
   * {@link BaseEntityRecordOpener} handlers (such as `InboxMessageRecordOpener`) so
   * multi-provider lookups run against the originating server connection.
   */
  Provider?: IMetadataProvider | null;

  /**
   * Optional cancellation signal supplied to asynchronous {@link BaseEntityRecordOpener}
   * handlers by `NavigationService`. When `CancelSignal.aborted` becomes `true`, a newer
   * navigation has superseded this request and the opener must suppress side effects.
   */
  CancelSignal?: AbortSignal;

  /**
   * Optional opaque JSON metadata attached to a Global Search or Omnibar hit (for example
   * `{ ThreadID }` on an `MJ: Inbox Messages` search result) so registered
   * {@link BaseEntityRecordOpener} handlers can resolve owning-app routes without an extra
   * round-trip when metadata already carries the target key.
   */
  SearchResultMetadata?: string;

  /**
   * Optional semantic name (`EntityAlternateBaseView.Name`) of an alternate base view
   * to use when opening a dynamic view via `OpenDynamicView`.
   */
  alternateBaseView?: string;

  /**
   * Optional additive SQL or cross-platform `PlatformSQL` filter applied when opening a view
   * via `OpenView` or `OpenDynamicView` (e.g. from a master-detail or chart drill-down).
   */
  extraFilter?: string | PlatformSQL;

  /**
   * Optional parameter map applied when opening a saved query via `OpenQuery`
   * (e.g. bound parameters from a drill-down row or slice).
   */
  parameters?: Record<string, unknown>;

  /**
   * Skip emitting `BeforeNavigate$` inside `OpenNavItem`. Reserved for callers that have
   * already emitted and honored `BeforeNavigate$` for the same navigation.
   */
  skipBeforeNavigate?: boolean;
}

/**
 * Optional behavior flags for {@link NavigationService.SwitchToApp} and
 * {@link NavigationService.SwitchToAppByNameOrID}.
 */
export interface SwitchToAppOptions {
  /**
   * Optional cancellation signal inherited from a parent navigation operation (such as an
   * async {@link BaseEntityRecordOpener} redirect) so superseded navigations never activate
   * the destination application or mutate tabs.
   */
  CancelSignal?: AbortSignal;

  /**
   * When `true` and a non-empty `navItemName` is supplied, return `false` without activating
   * the app when no matching navigation item exists, rather than falling back to the app's
   * default tab.
   */
  RequireNavItemMatch?: boolean;

  /**
   * When `true` and `queryParams` is supplied, replace the target tab's existing query
   * parameters instead of merging onto stale parameters from a previous view.
   */
  ReplaceQueryParams?: boolean;

  /**
   * When `true` and `queryParams` contains non-null entries, force-deliver
   * `NotifyQueryParamsChanged(targetTabId, params, true)` synchronously on the exact
   * verified destination tab after applying query parameters (used by origin-crumb restores).
   */
  ForceQueryParamDelivery?: boolean;
}

export interface NewRecordNavigationOptions extends NavigationOptions {
  /** Open in the application owning this workspace tab, even during asynchronous app activation. */
  SourceTabId?: string;
}

/**
 * Structural request shape emitted by `<mj-data-viewer>` / `<mj-entity-viewer>` / `<mj-query-viewer>`
 * when the user clicks "Open Full View" or "Open Query" from a drill-down panel or tab.
 */
export interface DrilldownNavigateRequest {
  TargetKind: 'view' | 'query' | 'dashboard';
  Options: {
    EntityName?: string;
    SavedViewID?: string;
    QueryID?: string;
    QueryName?: string;
    DashboardID?: string;
    DashboardName?: string;
    BoundEntityName?: string;
    BoundRecordKey?: string;
    ExtraFilter?: string | PlatformSQL;
    Parameters?: Record<string, unknown>;
    Label?: string;
  };
}

/**
 * Options for NavigationService.OpenDashboard
 */
export interface DashboardNavigationOptions extends NavigationOptions {
  /**
   * The application the dashboard's tab belongs to. When omitted, or when that application is not
   * loaded, the tab belongs to the default application (the Home app when it exists).
   */
  applicationId?: string;

  /**
   * Open the dashboard in edit mode, if the user can edit it. The open takes the usual tab path: a
   * tab already open for the dashboard in that application is focused and enters edit mode, and
   * otherwise the dashboard starts in edit mode in the tab it opens in (the replaced preview tab,
   * or a separate tab for a Shift-click).
   */
  openInEditMode?: boolean;

  /**
   * Optional bound record key (`CompositeKey.ToCompactURLSegment()` or single PK value) for
   * entity-bound Record Dashboards. Written to the tab configuration and `recordKey` query param
   * so both cold-open and cached tab reuse bind the exact record immediately.
   */
  recordKey?: string;
}
