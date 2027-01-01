import { Type, EventEmitter } from '@angular/core';
import { EntityInfo, IMetadataProvider } from '@memberjunction/core';
import type { MJUserViewEntityExtended } from '@memberjunction/core-entities';
import { ExportColumn } from '@memberjunction/export-engine';
import { RegisterClass } from '@memberjunction/global';
import type { IViewTypeMetadataDescriptor } from '@memberjunction/viewing-core';

/**
 * View-Type Plugin Architecture — Contracts
 * -----------------------------------------
 * This file defines the framework-level contracts for the entity-viewer's pluggable
 * view-type system. A "view type" is a way of rendering a set of entity records — the
 * built-in ones being Grid, Cards, Timeline, and Map, with future additions like
 * Cluster and Tag Cloud.
 *
 * The design separates three concerns:
 *   1. {@link IViewTypeDescriptor} — metadata + availability + the component types to mount.
 *      Descriptors are discovered at runtime via the {@link https MemberJunction ClassFactory}
 *      keyed off the `DriverClass` stored in the `MJ: View Types` entity.
 *   2. {@link IViewRenderer} — the contract a renderer component honors so the host can
 *      feed it data and listen for selection/open/config events uniformly.
 *   3. {@link IViewPropSheet} — the contract a configuration prop-sheet component honors.
 *
 * Because this lives in an Angular package, it is acceptable for the descriptor to reference
 * Angular's `Type<T>` (it points at the concrete component classes to instantiate).
 */

/**
 * Framework-agnostic-ish descriptor for a single view type.
 *
 * A descriptor is the bridge between the `MJ: View Types` metadata row (which stores
 * the `DriverClass` name) and the concrete Angular components that actually render the
 * view and edit its configuration. Descriptors are registered with the ClassFactory via
 * `@RegisterClass(BaseViewTypeDescriptor, '<DriverClass>')` so they can be discovered by
 * name without a hard import from the host.
 */
export interface IViewTypeDescriptor extends IViewTypeMetadataDescriptor {
  /**
   * The Angular component class that renders this view type. The host instantiates /
   * mounts this component and feeds it data per the {@link IViewRenderer} contract.
   */
  readonly RendererComponent: Type<unknown>;

  /**
   * Optional Angular component class for this view type's configuration prop-sheet
   * (honors {@link IViewPropSheet}). Undefined when the view type has no configurable
   * options.
   */
  readonly PropSheetComponent?: Type<unknown>;

  /**
   * Optional: when true, the container's very first `RunView` for this view type fetches the
   * full record set (bounded by `EntityViewerComponent.LOAD_ALL_MAX_RECORDS`) instead of fetching
   * a single page first and waiting for the mounted renderer to emit `dataRequest({ loadAll: true })`.
   * Used by analytical view types (e.g., Chart, Pivot) to eliminate the cold-load double-fetch
   * waterfall and transient empty-state flash.
   */
  readonly RequiresAllRecords?: boolean;

  /**
   * Optional: narrows the wire payload (`RunViewParams.Fields`) to the minimum set of columns
   * required by this view type and its persisted configuration BEFORE any renderer mounts
   * (including when rendering through `<mj-data-viewer>`). Returning `null` preserves full
   * non-binary fields (e.g. for unconfigured auto-detect mode).
   */
  GetRequiredFields?(entity: EntityInfo, config: Record<string, unknown>): string[] | null;
}

/**
 * Contract honored by a view renderer component. The host binds these inputs and
 * subscribes to these outputs uniformly across all view types.
 *
 * @typeParam TConfig the shape of this view type's configuration object
 */
export interface IViewRenderer<TConfig = unknown> {
  /** The entity whose records are being rendered. */
  entity: EntityInfo | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /** The records to render (already loaded/filtered by the host). */
  records: Record<string, unknown>[];  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /** Primary-key string of the currently selected record, if any. */
  selectedRecordId: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /** Active filter text (for highlighting / client-side concerns). */
  filterText: string | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /** View-type-specific configuration. */
  config: TConfig;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Optional: the metadata provider, handed to plug-ins that issue their own data calls
   * (multi-provider safety). Generic — not specific to any one view type.
   */
  provider?: IMetadataProvider | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Optional generic data-context the host supplies alongside {@link records}. These are
   * universal "a view of records" concepts (counts, current page, loading) — NOT specific to any
   * view type — so a renderer that paginates or shows a total can read them, and one that doesn't
   * simply ignores them. The host owns the actual data fetch; these describe its current result.
   */
  totalRecordCount?: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** One-based current page of {@link records} when the host is paginating. */
  page?: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Page size the host is using. */
  pageSize?: number;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Whether the host is currently (re)loading the record set. */
  isLoading?: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /**
   * Optional ID of the persisted `MJ: User Views` record backing the current record set, or `null`
   * for a dynamic / unsaved view. Generic view context — lets a renderer offer saved-view actions
   * (such as Open in Excel) without taking ownership of the `UserView` entity record.
   */
  SavedViewID?: string | null;

  /** Emitted when a record is selected (single click). Payload is the raw record object. */
  recordSelected: EventEmitter<unknown>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Emitted when THIS entity's record should be opened (double-click / open). Payload is the raw
   * record. This is a NAVIGATION request — the only category of signal that legitimately bubbles
   * to the outer app (routing lives there). Everything else a view does (export, add-to-list,
   * delete, …) is self-contained in the plug-in via Generic dialogs and never bubbles up.
   */
  recordOpened: EventEmitter<unknown>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Optional: NAVIGATION request to open a *related* record on a DIFFERENT entity (e.g. a
   * foreign-key drill-through in a grid cell). Bubbles to the outer app for routing. Generic —
   * the container forwards it without acting on it.
   */
  OpenRelatedRecordRequested?: EventEmitter<ViewRelatedRecordNavigation>;

  /**
   * @deprecated Use {@link OpenRelatedRecordRequested}. Still honored by the container so external
   * renderer plug-ins written against the old name keep working; a renderer exposing both under
   * the same emitter is subscribed once.
   */
  openRelatedRecordRequested?: EventEmitter<ViewRelatedRecordNavigation>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Optional: NAVIGATION request to create a new record of the current entity (e.g. a grid's
   * "New" button) — opening the create form is a routing concern owned by the outer app. Bubbles
   * up; the container forwards it without acting on it.
   */
  createRecordRequested?: EventEmitter<void>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Emitted when the renderer mutates its own opaque {@link config} (e.g. timeline date field,
   * grid columns/sort/widths, map render mode). The container persists the blob verbatim against
   * the active `ViewTypeID` and never inspects it. (Container ↔ plug-in coordination inside the
   * Generic layer — NOT a signal that drives the outer app.)
   */
  configChanged: EventEmitter<TConfig>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Optional: ask the container to (re)load the record set differently. The ONLY data-access
   * channel a plug-in has, fully generic — the container honors the request (sort / page /
   * load-all) without knowing which plug-in asked or why. A grid emits sort/page; a map emits
   * `{ loadAll: true }`; a plug-in happy with the records it's given emits nothing. The container
   * owns the actual `RunView`; no per-view-type branching. (Container ↔ plug-in coordination —
   * NOT a signal that drives the outer app.)
   */
  dataRequest?: EventEmitter<ViewDataRequest>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Optional: ask the host to open this view's configuration UI (e.g. the workspace's config
   * panel). Generic — every view type has configurable settings (the descriptor's
   * {@link IViewTypeDescriptor.PropSheetComponent}); a plug-in raises this when the user invokes
   * an in-renderer affordance for it (e.g. the grid's "Manage Columns" toolbar item). The
   * container forwards it to the host, which owns the config UI; no per-view-type branching.
   * (Container ↔ plug-in coordination — NOT a signal that drives the outer app.)
   */
  configureRequested?: EventEmitter<void>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Optional: emitted when an analytical renderer (Chart / Pivot) asks the workspace to
   * switch to Grid mode filtered to the clicked bucket/cell slice.
   */
  DrilldownToGridRequested?: EventEmitter<ViewDrilldownFilterRequest>;

  /**
   * Optional IMPERATIVE export entry point. A renderer that owns a self-contained export
   * affordance (e.g. the grid's export dialog) may expose this so an external driver — the
   * host's programmatic API, ultimately the AI agent — can trigger an export of the current
   * record set WITHOUT going through the renderer's own toolbar UI. Renderers that don't
   * support export simply don't implement it (the host treats absence as "not exportable").
   *
   * This is NOT a navigation/UI-coordination signal — it's a direct method call the host makes
   * on the active renderer, mirroring how export is otherwise self-contained in the plug-in.
   *
   * @param format optional output format ('csv' | 'excel' | 'json'); the renderer picks a sensible
   *   default (typically 'excel') when omitted.
   * @returns true when the export was initiated, false when it couldn't be (no data / unsupported).
   */
  exportRecords?(format?: 'csv' | 'excel' | 'json'): Promise<boolean>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /**
   * Optional: the columns this renderer is showing, in on-screen order and with on-screen headers.
   * A host that exports on the renderer's behalf (the workspace toolbar's Export) uses this so its
   * export matches the screen. Renderers without a column layout (Cards, Map, Timeline) omit it and
   * the host falls back to the view's saved columns.
   */
  GetExportColumns?(): ExportColumn[];

  /**
   * Optional: narrows the wire payload (`RunViewParams.Fields`) to the minimum set of columns
   * required by this renderer and its current configuration. Returning `null` requests all entity
   * fields (for dynamic ad-hoc renderers that allow users to pivot/chart across arbitrary fields).
   */
  GetRequiredFields?(entity: EntityInfo, config: TConfig): string[] | null;

  /**
   * Optional: closes any open analytical drill-down tabs when the host's active filters change,
   * while preserving user layout preferences such as the vertical splitter size.
   */
  ResetDrilldownTabs?(): void;
}

/**
 * A generic, view-type-agnostic request from a renderer for the host to change how it loads the
 * record set. Every field is optional; the host applies whatever is present. No field names a
 * specific view type — these are universal data-access concepts.
 */
export interface ViewDataRequest {
  /** Desired sort, applied to the host's RunView OrderBy. Empty/omitted clears sorting. */
  sort?: Array<{ field: string; direction: 'asc' | 'desc' }>;
  /** One-based page to load (for paginated views). */
  page?: number;
  /** Page size to load. */
  pageSize?: number;
  /** When true, the host loads the full result set (up to its safety cap) instead of paginating. */
  loadAll?: boolean;
}

/**
 * Half-open ISO `YYYY-MM-DD` date range (`[StartDate, EndExclusiveDate)`) emitted when
 * drilling down from a date-bucketed Chart or Pivot slice.
 */
export interface ViewDrilldownDateRange {
  Field: string;
  StartDate: string;
  EndExclusiveDate: string;
  Negate?: boolean;
}

/**
 * Payload emitted when a Chart or Pivot drill-down requests switching to a filtered Grid view.
 */
export interface ViewDrilldownFilterRequest {
  /** Field/value pairs describing the drilled-down slice (`ExcludeValues` represents a rolled-up "Other" bucket). */
  Filters: Array<{
    Field: string;
    Value: string | null;
    IsBlank?: boolean;
    ExcludeValues?: string[];
    StartDate?: string;
    EndExclusiveDate?: string;
  }>;
  /** Optional half-open date ranges (`[StartDate, EndExclusiveDate)`) for date-bucketed Chart/Pivot slices. */
  DateRanges?: ViewDrilldownDateRange[];
  /** Optional prebuilt SQL filter predicate for date-bucketed or composite drill-down slices. */
  SqlFilter?: string;
  /** Human-readable breadcrumb label for the slice. */
  Label: string;
}

/**
 * A NAVIGATION request to open a record on a (possibly different) entity — the generic payload
 * for {@link IViewRenderer.OpenRelatedRecordRequested}. Routing lives in the outer app, so this
 * is one of the few signals that legitimately bubbles up. The container forwards it untouched.
 */
export interface ViewRelatedRecordNavigation {
  /** The entity whose record should be opened. */
  entityName: string;
  /** The record's key — a composite-key string or the raw key value(s). Opaque to the container. */
  recordKey: unknown;
}

/**
 * Contract honored by a view-type configuration prop-sheet component.
 *
 * @typeParam TConfig the shape of the configuration object being edited
 */
export interface IViewPropSheet<TConfig = unknown> {
  /** The entity the configuration applies to. */
  entity: EntityInfo | null;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /** The current configuration being edited. */
  config: TConfig;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub

  /** Emitted when the user changes the configuration. */
  configChange: EventEmitter<TConfig>;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Abstract ClassFactory base class for Mode C per-tab pluggable components declared inside
 * `MJ: View Types.Configuration.PropSheetTabs` (`{ Key, Label, Icon, DriverClass }`).
 *
 * Plugins may either:
 * 1. Decorate an Angular component class directly with `@RegisterClass(BaseViewConfigTabPlugin, '<DriverClass>')`, or
 * 2. Register a lightweight descriptor subclass exposing {@link Component} (or {@link PropSheetComponent}).
 */
export abstract class BaseViewConfigTabPlugin<TConfig = Record<string, unknown>> {
  /** Metadata provider for provider-scoped data access. */
  public Provider: IMetadataProvider | null = null;

  /** Entity metadata for the view being configured. */
  public Entity: EntityInfo | null = null;

  /** The saved view being edited, or null when configuring a default / unsaved view. */
  public ViewEntity: MJUserViewEntityExtended | null = null;

  /** Current per-ViewType configuration object being edited. */
  public Config: TConfig = {} as TConfig;

  /** Whether the current user has edit permission on the view. */
  public CanEdit = true;

  /** Emitted when the tab plugin mutates the ViewType configuration. */
  public readonly ConfigChange = new EventEmitter<TConfig>();

  /** Optional Angular component class when registered as a descriptor instead of directly on a component. */
  readonly Component?: Type<unknown>;

  /** Optional alias for {@link Component} when registered as a descriptor. */
  readonly PropSheetComponent?: Type<unknown>;
}

/**
 * Abstract ClassFactory base class for Mode A full-dialog custom property sheet takeover
 * components (`MJ: View Types.Configuration.PropertySheetMode === 'custom'`).
 *
 * Plugins may either attach their Angular component to `BaseViewTypeDescriptor.PropSheetComponent`
 * OR register it under `BaseViewCustomPropSheet` (or `BaseViewConfigTabPlugin`) using
 * `MJViewTypeEntity.PropertySheetDriverClass`.
 */
export abstract class BaseViewCustomPropSheet<TConfig = Record<string, unknown>> extends BaseViewConfigTabPlugin<TConfig> {
  /** Emitted when the custom takeover property sheet requests saving the view. */
  public readonly SaveRequested = new EventEmitter<void>();

  /** Emitted when the custom takeover property sheet requests closing the studio panel. */
  public readonly CloseRequested = new EventEmitter<void>();
}

/**
 * Abstract base class for all view-type descriptors.
 *
 * Concrete descriptors extend this and register themselves with the ClassFactory:
 *
 * ```typescript
 * @RegisterClass(BaseViewTypeDescriptor, 'GridViewType')
 * export class GridViewType extends BaseViewTypeDescriptor {
 *   readonly Name = 'GridViewType';
 *   readonly DisplayName = 'Grid';
 *   readonly Icon = 'fa-solid fa-table';
 *   readonly RendererComponent = EntityDataGridComponent;
 *   IsAvailableFor(): boolean { return true; }
 * }
 * ```
 *
 * The {@link ViewTypeEngine} resolves descriptors by `DriverClass` name after
 * probing ClassFactory registrations, then `CreateInstance`. Unregistered keys
 * (e.g. a seeded TagCloud row) are omitted rather than falling back to this base.
 *
 * NOTE: This class is registered with the ClassFactory itself (via subclasses) and is
 * intentionally NOT decorated — only concrete subclasses carry `@RegisterClass`.
 */
export abstract class BaseViewTypeDescriptor implements IViewTypeDescriptor {
  abstract readonly Name: string;
  abstract readonly DisplayName: string;
  abstract readonly Icon: string;
  abstract readonly RendererComponent: Type<unknown>;
  readonly PropSheetComponent?: Type<unknown>;

  /**
   * Default: this view type uses its own opaque per-view-type config (stored in
   * `DisplayState.viewTypeConfigs`). Override to `true` in a view type that renders the
   * canonical grid columns (see {@link IViewTypeDescriptor.UsesCanonicalGridState}).
   */
  readonly UsesCanonicalGridState: boolean = false;

  /**
   * Default: this view type has no built-in export UI, so a host should provide a fallback Export
   * affordance. Override to `true` in a view type that ships its own export (see
   * {@link IViewTypeDescriptor.ProvidesOwnExport}).
   */
  readonly ProvidesOwnExport: boolean = false;

  /**
   * Default: this view type supports server-side pagination (Grid, Cards, Timeline, Kanban).
   * Override to `true` in analytical view types (e.g. Chart, Pivot) that aggregate over the
   * full record set (see {@link IViewTypeDescriptor.RequiresAllRecords}).
   */
  readonly RequiresAllRecords: boolean = false;

  /**
   * Default availability: available for every entity. Override in subclasses that have
   * requirements (e.g. Timeline needs a date field, Map needs geocoding).
   */
  IsAvailableFor(_entity: EntityInfo, _provider?: IMetadataProvider): boolean {
    return true;
  }

  /**
   * Default: nothing to preload. Override in subclasses whose availability predicate needs
   * async data (e.g. the Cluster view type loading which entities have Entity Documents).
   */
  async EnsureAvailabilityData(_provider?: IMetadataProvider): Promise<void> {
    // no-op by default
  }

  /**
   * Default: return `null` (request full non-binary fields unless the mounted renderer overrides
   * `GetRequiredFields`). Override in analytical view types (e.g. Chart, Pivot) to narrow wire
   * payloads before any renderer mounts.
   */
  GetRequiredFields(_entity: EntityInfo, _config: Record<string, unknown>): string[] | null {
    return null;
  }
}

/**
 * Tree-shaking guard. Force-references {@link RegisterClass} so bundlers don't drop the
 * decorator import in builds that only touch this contracts module. Concrete descriptor
 * modules each carry their own `@RegisterClass` and load guard, but this keeps the base
 * module self-consistent.
 */
export function LoadViewTypeContracts(): void {
  // no-op; presence prevents tree-shaking of this module's side-effect-free exports
  void RegisterClass;
}
