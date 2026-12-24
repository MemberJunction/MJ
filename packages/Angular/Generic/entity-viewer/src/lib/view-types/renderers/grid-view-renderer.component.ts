import { Component, Input, Output, EventEmitter, ViewEncapsulation, ViewChild, ChangeDetectorRef, OnChanges, OnDestroy, SimpleChanges, HostListener, inject } from '@angular/core';
import { EntityFieldInfo, EntityFieldTSType, EntityFieldValueListType, EntityInfo, RunViewParams, LogError, CompositeKey, RunView, RecordMergeRequest } from '@memberjunction/core';
import { ExportColumn } from '@memberjunction/export-engine';
import {
  RecordComparisonService,
  type FieldComparison,
  type MergeConfig,
  type MergeConfirmedEvent,
} from '@memberjunction/ng-record-merge';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { PageChangeEvent } from '@memberjunction/ng-pagination';
import { ListManagementDialogConfig, ListManagementResult } from '@memberjunction/ng-list-management';
import { IViewRenderer, ViewDataRequest, ViewRelatedRecordNavigation } from '../view-type.contracts';
import { ViewGridState } from '../../types';
import { GridSelectionMode, GridToolbarConfig, ForeignKeyClickEvent, GridColumnPinChangeEvent } from '../../entity-data-grid/models/grid-types';
import { AfterRowClickEventArgs, AfterRowDoubleClickEventArgs, AfterSortEventArgs } from '../../entity-data-grid/events/grid-events';
import { GridStateChangedEvent } from '../../types';
import {
  BuildPkString,
  BuildCompositeKey,
  ComputeFieldsList,
  GRID_DENSITY_ROW_HEIGHT,
  GridCellFormatEvaluation,
  GridColumnFooterSummary,
  GridColumnSummaryOp,
  GridConditionalFormatEngine,
  GridConditionalFormatOp,
  GridConditionalFormatRule,
  GridConditionalFormatStyle,
  GridConditionalFormatTone,
  ReadDataExplorerLayoutPrefs,
  ViewingFieldValue,
  ViewingRecord,
  WriteDataExplorerLayoutPrefsDebounced,
  type GridDensityMode,
} from '@memberjunction/viewing-core';
import { EntityDataGridComponent } from '../../entity-data-grid/entity-data-grid.component';

/**
 * Opaque per-view configuration for the Grid view type.
 * -----------------------------------------------------
 * This is the blob the host persists verbatim against the active `ViewTypeID` and never
 * inspects (see {@link IViewRenderer.configChanged}). The renderer seeds the
 * `<mj-entity-data-grid>` bindings from these fields, applying sensible defaults when a
 * field is absent (see {@link GridViewRendererComponent}). It is intentionally a plain,
 * fully-serializable shape — every field is optional so an empty `{}` is a valid config.
 */
export interface GridViewConfig {
  /**
   * Persisted grid state (columns/widths/order/sort) from a User View. Mutated in place when
   * the grid emits sort or generic grid-state changes, then surfaced via `configChanged` so the
   * host persists it. Fed straight into `[GridState]`.
   */
  gridState?: ViewGridState;
  /** Whether the grid's own toolbar is shown. Defaults to `true` when absent. */
  showToolbar?: boolean;
  /** The grid toolbar configuration. Fed into `[ToolbarConfig]`. */
  toolbarConfig?: GridToolbarConfig;
  /** Row selection mode. Defaults to `'checkbox'` when absent. */
  selectionMode?: GridSelectionMode;
  /** Whether the "Add to List" button is shown. Defaults to `true` when absent. */
  showAddToListButton?: boolean;
  /** Whether the pager is shown. Defaults to `true` when absent. */
  showPager?: boolean;
  /** Page size for the grid's pager. Falls back to the `pageSize` input when absent. */
  pageSize?: number;
  /**
   * Explicit RunViewParams for the grid's data source. When absent the renderer builds a minimal
   * dynamic-view params object from {@link entity}. Fed into `[Params]`.
   */
  params?: RunViewParams;
  /** Row height in pixels bound to `[RowHeight]`. */
  rowHeight?: number;
  /** Row density mode (`'compact' | 'comfortable' | 'spacious'`) bound to `[Density]`. */
  density?: GridDensityMode;
  /** Whether the grid toolbar renders the Compact/Comfortable/Spacious density selector. */
  showDensitySelector?: boolean;
  /** Enables cell focus & keyboard navigation on `[AllowCellFocus]`. */
  allowCellFocus?: boolean;
  /** Enables FLS-gated inline cell editing on `[EnableInlineEdit]`. */
  enableInlineEdit?: boolean;
  /** Enables floating bulk action bar on `[ShowBulkActionBar]`. */
  showBulkActionBar?: boolean;
  /** Whether the "+ New" button is shown in the grid toolbar. Defaults to `true` when absent. */
  showNewButton?: boolean;
  /** Whether the "Refresh" button is shown in the grid toolbar. Defaults to `true` when absent. */
  showRefreshButton?: boolean;
  /** Whether the Recycle Bin chip is shown in the grid toolbar. Defaults to `true` when absent. */
  showRecycleBin?: boolean;
  /** Show inline + Quick-add row at the top of the grid (FLS CanCreate guarded). */
  enableQuickAddRow?: boolean;
  /** Show sticky column totals footer bar at the bottom of the grid. */
  showTotalsFooter?: boolean;
  /** Per-column summary aggregation operator (`count | sum | avg | min | max`). */
  columnSummaries?: Record<string, GridColumnSummaryOp>;
  /** Declarative conditional formatting rules evaluated via GridConditionalFormatEngine. */
  conditionalFormatRules?: GridConditionalFormatRule[];
  /** Column field names pinned to the left edge. */
  pinnedLeftFields?: string[];
  /** Column field names pinned to the right edge. */
  pinnedRightFields?: string[];
}

/**
 * GridViewRendererComponent
 * -------------------------
 * The Grid **view type** renderer — a fully self-contained {@link IViewRenderer} adapter that hosts
 * the existing {@link EntityDataGridComponent} (`<mj-entity-data-grid>`) inside the entity-viewer's
 * pluggable view-type system. It is the dynamic-mounted plug-in that the `GridViewType` descriptor
 * points at.
 *
 * **Architectural intent — the container knows nothing about grids, and grid *features* never bubble
 * up.** The host (entity-viewer) binds only the generic {@link IViewRenderer} surface: the core
 * inputs (`entity` / `provider` / `records` / `selectedRecordId` / `filterText` / `config`), the
 * generic data-context inputs (`totalRecordCount` / `page` / `pageSize` / `isLoading`), and a small
 * set of generic outputs. There is **no opaque `hostAction` channel** — everything a grid does is
 * resolved through one of these three categories:
 *
 *   1. **Self-contained (owned end-to-end — never bubbles up):**
 *      - **Export** → owned entirely by `<mj-entity-data-grid>` itself (its `onExportClick` opens its
 *        OWN export dialog with format/sampling via `ExportService`). This wrapper does NOT host an
 *        export dialog — doing so produced two stacked dialogs.
 *      - **Add to List** → hosts `<mj-list-management-dialog>` ({@link ListManagementModule}). On
 *        `(ListDialogRequested)` the wrapper builds a {@link ListManagementDialogConfig} from the
 *        entity + selected records and opens the dialog.
 *      - **Delete** → hosts the Generic `<mj-ev-confirm-dialog>` (from {@link EntityViewerModule}).
 *        On `(DeleteButtonClick)` the wrapper confirms, deletes via the MJ entity layer, then
 *        re-requests data so the host reloads the current page.
 *      - **Refresh** → on `(RefreshButtonClick)` the wrapper re-emits {@link dataRequest} so the host
 *        reloads. No feature event leaves the wrapper.
 *      - **Selection** → kept INTERNAL; it only drives the wrapper's own add-to-list. Never bubbles.
 *
 *   2. **Navigation (the ONLY legitimate upward signals — routing lives in the outer app):**
 *      - Row double-click → {@link recordOpened}.
 *      - Foreign-key cell click `(ForeignKeyClick)` → {@link OpenRelatedRecordRequested}.
 *      - New button `(NewButtonClick)` → {@link createRecordRequested}.
 *
 *   3. **Container ↔ plug-in generic coordination (NOT outer-app signals):**
 *      - Sort `(AfterSort)` → {@link dataRequest} (`sort`) + persisted into `config.gridState` via
 *        {@link configChanged}.
 *      - Pager `(PageChange)` → {@link dataRequest} (`page` / `pageSize`).
 *      - Generic grid-state `(GridStateChanged)` → merged into `config.gridState` + {@link configChanged}.
 *
 * **Seeding the grid from `config` with defaults:** absent config fields fall back to sensible
 * defaults so a brand-new view (`config === {}`) renders a fully-functional grid — toolbar on,
 * checkbox selection, add-to-list on, pager on. The grid never loads its own data
 * (`[AllowLoad]="false"`) — the host owns the fetch.
 *
 * This is an NgModule-declared (`standalone: false`) component, declared in `EntityViewerModule`.
 * It renders `<mj-entity-data-grid>` + the Generic `<mj-list-management-dialog>` / `<mj-ev-confirm-dialog>`
 * straight from the module's compilation scope (the module imports `ListManagementModule` and declares
 * the grid + confirm dialog; the grid component brings its own export dialog) — so there's
 * no `imports` array and, crucially, no self-import of `EntityViewerModule`: the module loads the
 * view-type descriptors, which reference these wrappers, so a wrapper importing the module back would
 * form a runtime import cycle (NG0919).
 *
 * Inputs use the camelCase names mandated by the {@link IViewRenderer} contract (the host binds them
 * by those exact names via `setInput`), rather than MJ's usual PascalCase for public members —
 * mirroring the Cards and Cluster renderers.
 */
@Component({
  standalone: false,
  selector: 'mj-grid-view-renderer',
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="mj-grid-renderer-shell">
      @if (entity && EffectiveShowToolbar && (ShowRulesPopover || ShowPinPopover)) {
        <div class="mj-grid-popover-anchor">
          @if (ShowRulesPopover) {
            <div class="mj-grid-popover" data-testid="grid-rules-popover">
              <div class="mj-grid-popover-header">
                <strong>Conditional Formatting Rules</strong>
                <button type="button" class="mj-grid-popover-close" (click)="ShowRulesPopover = false" aria-label="Close">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
              <div class="mj-grid-rule-creator">
                <select class="mj-grid-select" [(ngModel)]="DraftRuleField" aria-label="Rule field">
                  @for (f of AvailableGridFields; track f.Name) {
                    <option [value]="f.Name">{{ f.DisplayNameOrName }}</option>
                  }
                </select>
                <select class="mj-grid-select" [(ngModel)]="DraftRuleStyle" aria-label="Rule style">
                  <option value="badge">Badge</option>
                  <option value="heatmap">Heatmap</option>
                  <option value="progress_bar">Progress Bar</option>
                  <option value="sparkline">Sparkline</option>
                </select>
                <select class="mj-grid-select" [(ngModel)]="DraftRuleOp" aria-label="Rule operator">
                  <option value="eq">=</option>
                  <option value="neq">!=</option>
                  <option value="gt">&gt;</option>
                  <option value="gte">&gt;=</option>
                  <option value="lt">&lt;</option>
                  <option value="lte">&lt;=</option>
                  <option value="contains">Contains</option>
                  <option value="is_blank">Is Blank</option>
                </select>
                <input
                  type="text"
                  class="mj-grid-input"
                  placeholder="Value"
                  [(ngModel)]="DraftRuleValue" />
                <select class="mj-grid-select" [(ngModel)]="DraftRuleTone" aria-label="Rule tone">
                  <option value="brand">Brand</option>
                  <option value="success">Success</option>
                  <option value="warning">Warning</option>
                  <option value="error">Error</option>
                  <option value="info">Info</option>
                </select>
                <button mjButton type="button" Size="sm" Variant="primary" data-testid="grid-add-rule-btn" (click)="AddConditionalFormatRule()">
                  Add
                </button>
              </div>
              @if (ConditionalFormatRules.length > 0) {
                <div class="mj-grid-rules-list">
                  @for (rule of ConditionalFormatRules; track rule.id) {
                    <div class="mj-grid-rule-chip" data-testid="grid-rule-item">
                      <span class="mj-grid-rule-tone" [attr.data-tone]="rule.tone || 'brand'"></span>
                      <span>{{ rule.field }} · {{ rule.style }} @if (rule.op) { ({{ rule.op }} {{ rule.value ?? '' }}) }</span>
                      <button type="button" class="mj-grid-rule-remove" (click)="RemoveConditionalFormatRule(rule.id)" aria-label="Remove rule">
                        <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                      </button>
                    </div>
                  }
                </div>
              }
            </div>
          }

          @if (ShowPinPopover) {
            <div class="mj-grid-popover" data-testid="grid-pin-popover">
              <div class="mj-grid-popover-header">
                <strong>Column Pinning</strong>
                <button type="button" class="mj-grid-popover-close" (click)="ShowPinPopover = false" aria-label="Close">
                  <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                </button>
              </div>
              <div class="mj-grid-pin-list">
                @for (f of AvailableGridFields; track f.Name) {
                  <div class="mj-grid-pin-row">
                    <span class="mj-grid-pin-field">{{ f.DisplayNameOrName }}</span>
                    <div class="mj-grid-pin-actions">
                      <button
                        mjButton
                        type="button"
                        Size="sm"
                        [Variant]="GetColumnPinSide(f.Name) === 'left' ? 'primary' : 'outline'"
                        (click)="SetColumnPin(f.Name, 'left')">
                        Left
                      </button>
                      <button
                        mjButton
                        type="button"
                        Size="sm"
                        [Variant]="GetColumnPinSide(f.Name) === 'none' ? 'primary' : 'outline'"
                        (click)="SetColumnPin(f.Name, 'none')">
                        None
                      </button>
                      <button
                        mjButton
                        type="button"
                        Size="sm"
                        [Variant]="GetColumnPinSide(f.Name) === 'right' ? 'primary' : 'outline'"
                        (click)="SetColumnPin(f.Name, 'right')">
                        Right
                      </button>
                    </div>
                  </div>
                }
              </div>
            </div>
          }
        </div>
      }

      <!-- Inline + Quick-Add Row at TOP of grid (FLS CanCreate guarded) -->
      @if (EffectiveEnableQuickAddRow && CanQuickAddRecord) {
        <div class="mj-grid-quick-add-row" data-testid="grid-quick-add-row">
          <span class="mj-grid-quick-add-badge">
            <i class="fa-solid fa-bolt" aria-hidden="true"></i>
            Quick-Add
          </span>
          <div class="mj-grid-quick-add-fields">
            @for (field of QuickAddFields; track field.Name) {
              <div class="mj-grid-quick-add-field" [attr.data-field]="field.Name" [attr.data-control-kind]="GetQuickAddControlKind(field)">
                <label class="mj-grid-quick-add-label">
                  <span>{{ GetQuickAddFieldLabel(field) }}</span>
                  @if (!field.AllowsNull) {
                    <span class="mj-grid-quick-add-required" aria-hidden="true">*</span>
                  }
                </label>

                @switch (GetQuickAddControlKind(field)) {
                  @case ('fk') {
                    <mj-grid-fk-picker
                      class="mj-grid-quick-add-control"
                      [attr.data-field]="field.Name"
                      [RelatedEntityName]="field.RelatedEntity || ''"
                      [RelatedEntityID]="field.RelatedEntityID"
                      [Provider]="Provider"
                      [ExtraFilter]="field.RelatedEntityFilter"
                      [OrderBy]="field.RelatedEntityOrderBy"
                      [Placeholder]="'Search ' + GetQuickAddFieldLabel(field) + '...'"
                      [AriaLabel]="GetQuickAddFieldLabel(field)"
                      [Disabled]="IsSavingQuickAdd"
                      [Value]="StringQuickAddValue(field.Name) || null"
                      (ValueChange)="UpdateQuickAddField(field.Name, $event)">
                    </mj-grid-fk-picker>
                  }
                  @case ('valuelist-custom') {
                    <mj-combobox
                      class="mj-grid-quick-add-control"
                      [attr.data-field]="field.Name"
                      [Data]="GetQuickAddValueListOptions(field)"
                      TextField="label"
                      ValueField="value"
                      [ValuePrimitive]="true"
                      [AllowCustom]="true"
                      [Filterable]="true"
                      [Disabled]="IsSavingQuickAdd"
                      [Placeholder]="'Select ' + GetQuickAddFieldLabel(field) + '...'"
                      [AriaLabel]="GetQuickAddFieldLabel(field)"
                      [ngModel]="QuickAddDraft[field.Name] ?? null"
                      (ngModelChange)="UpdateQuickAddField(field.Name, $event)">
                    </mj-combobox>
                  }
                  @case ('valuelist') {
                    <mj-dropdown
                      class="mj-grid-quick-add-control"
                      [attr.data-field]="field.Name"
                      [Data]="GetQuickAddValueListOptions(field)"
                      TextField="label"
                      ValueField="value"
                      [ValuePrimitive]="true"
                      [Disabled]="IsSavingQuickAdd"
                      [Placeholder]="'Select ' + GetQuickAddFieldLabel(field) + '...'"
                      [AriaLabel]="GetQuickAddFieldLabel(field)"
                      [ngModel]="QuickAddDraft[field.Name] ?? null"
                      (ngModelChange)="UpdateQuickAddField(field.Name, $event)">
                    </mj-dropdown>
                  }
                  @case ('boolean') {
                    <div class="mj-grid-quick-add-switch-wrap">
                      <mj-switch
                        [attr.data-field]="field.Name"
                        [AriaLabel]="GetQuickAddFieldLabel(field)"
                        [Disabled]="IsSavingQuickAdd"
                        OnLabel="Yes"
                        OffLabel="No"
                        [ngModel]="BooleanQuickAddValue(field.Name)"
                        (ngModelChange)="UpdateQuickAddField(field.Name, $event)">
                      </mj-switch>
                    </div>
                  }
                  @case ('date') {
                    <mj-datepicker
                      class="mj-grid-quick-add-control"
                      [attr.data-field]="field.Name"
                      [AriaLabel]="GetQuickAddFieldLabel(field)"
                      [Placeholder]="GetQuickAddFieldLabel(field)"
                      [Disabled]="IsSavingQuickAdd"
                      [ngModel]="DateQuickAddValue(field.Name)"
                      (ngModelChange)="UpdateQuickAddField(field.Name, $event)">
                    </mj-datepicker>
                  }
                  @case ('number') {
                    <mj-numeric-input
                      class="mj-grid-quick-add-control"
                      [attr.data-field]="field.Name"
                      [AriaLabel]="GetQuickAddFieldLabel(field)"
                      [Placeholder]="GetQuickAddFieldLabel(field)"
                      [Disabled]="IsSavingQuickAdd"
                      [ngModel]="NumberQuickAddValue(field.Name)"
                      (ngModelChange)="UpdateQuickAddField(field.Name, $event)">
                    </mj-numeric-input>
                  }
                  @default {
                    <input
                      type="text"
                      class="mj-grid-input mj-grid-quick-add-input"
                      [attr.data-field]="field.Name"
                      [attr.aria-label]="GetQuickAddFieldLabel(field)"
                      [placeholder]="GetQuickAddFieldLabel(field) + (!field.AllowsNull ? ' *' : '')"
                      [disabled]="IsSavingQuickAdd"
                      [ngModel]="StringQuickAddValue(field.Name)"
                      (ngModelChange)="UpdateQuickAddField(field.Name, $event)"
                      (keydown.enter)="SubmitQuickAddRow()" />
                  }
                }
              </div>
            }
          </div>
          <div class="mj-grid-quick-add-actions">
            <button
              mjButton
              type="button"
              Size="sm"
              Variant="primary"
              data-testid="grid-quick-add-submit"
              [disabled]="IsSavingQuickAdd"
              (click)="SubmitQuickAddRow()">
              <i class="fa-solid fa-plus" aria-hidden="true"></i>
              <span>{{ IsSavingQuickAdd ? 'Saving...' : 'Add Row' }}</span>
            </button>
            <button
              mjButton
              type="button"
              Size="sm"
              Variant="icon"
              AriaLabel="Close Quick-Add"
              data-testid="grid-quick-add-close"
              (click)="ToggleQuickAddRow()">
              <i class="fa-solid fa-xmark" aria-hidden="true"></i>
            </button>
          </div>
          @if (QuickAddError) {
            <span class="mj-grid-quick-add-error" role="alert" data-testid="grid-quick-add-error">{{ QuickAddError }}</span>
          }
        </div>
      }

      <div class="mj-grid-main-wrap">
        <mj-entity-data-grid
      #grid
      [Provider]="Provider"
      [Data]="records"
      [ExportDataProvider]="exportDataProvider"
      [ListDataProvider]="ListDataProvider"
      [Params]="effectiveParams"
      [SavedViewID]="SavedViewID"
      [FilterText]="filterText ?? ''"
      [GridState]="config.gridState ?? null"
      [Height]="'auto'"
      [AllowLoad]="false"
      [AutoLoadEntityActions]="AutoLoadEntityActions"
      [ShowToolbar]="effectiveShowToolbar"
      [ShowSearch]="effectiveShowSearch"
      [ShowNewButton]="EffectiveShowNewButton"
      [ShowRefreshButton]="EffectiveShowRefreshButton"
      [ShowRecycleBin]="EffectiveShowRecycleBin"
      [ToolbarConfig]="EffectiveToolbarConfig"
      [SelectionMode]="effectiveSelectionMode"
      [ShowAddToListButton]="effectiveShowAddToListButton"
      [ShowPager]="effectiveShowPager"
      [PageSize]="effectivePageSize"
      [TotalRowCount]="totalRecordCount ?? 0"
      [PagerPageNumber]="page ?? 1"
      [Density]="EffectiveDensity"
      [ShowDensitySelector]="EffectiveShowDensitySelector"
      [RowHeight]="EffectiveRowHeight"
      [AllowCellFocus]="EffectiveAllowCellFocus"
      [EnableInlineEdit]="EffectiveEnableInlineEdit"
      [ShowBulkActionBar]="EffectiveShowBulkActionBar"
      [PinnedLeftFields]="PinnedLeftFields"
      [PinnedRightFields]="PinnedRightFields"
      [ConditionalFormatRules]="ConditionalFormatRules"
      (DensityChange)="OnDensityChanged($event)"
      (ColumnPinChange)="OnGridColumnPinChanged($event)"
      (AfterRowClick)="onAfterRowClick($event)"
      (AfterRowDoubleClick)="onAfterRowDoubleClick($event)"
      (AfterSort)="onAfterSort($event)"
      (GridStateChanged)="onGridStateChanged($event)"
      (SelectionChange)="onSelectionChange($event)"
      (NewButtonClick)="onNewButtonClick()"
      (RefreshButtonClick)="onRefreshButtonClick()"
      (DeleteButtonClick)="onDeleteButtonClick($event)"
      (ListDialogRequested)="OpenListDialog($event.Entity, $event.Records, $event.Projected)"
      (ForeignKeyClick)="onForeignKeyClick($event)"
      (PageChange)="onPageChange($event)"
      (ManageColumnsRequested)="configureRequested.emit()"
      [ShowMergeButton]="effectiveShowMergeButton"
      (MergeRecordsRequested)="onMergeRequested($event)"
    >
    </mj-entity-data-grid>
      </div>

      <!-- Sticky Totals Footer Bar -->
      @let summaries = EffectiveShowTotalsFooter ? FooterSummaries : [];
      @if (summaries.length > 0) {
        <div class="mj-grid-totals-footer" data-testid="grid-totals-footer">
          <span class="mj-grid-totals-label">Totals ({{ records.length }} rows)</span>
          <div class="mj-grid-totals-chips">
            @for (summary of summaries; track summary.Field) {
              <button
                type="button"
                class="mj-grid-total-chip"
                [attr.data-field]="summary.Field"
                data-testid="grid-total-chip"
                title="Click to cycle Sum / Avg / Count / Min / Max"
                (click)="CycleColumnSummaryOp(summary.Field)">
                <span class="mj-grid-total-field">{{ GetFieldDisplayName(summary.Field) }}</span>
                <span class="mj-grid-total-value">{{ summary.FormattedValue }}</span>
              </button>
            }
          </div>
        </div>
      }
    </div>

    <!-- NOTE: Export is NOT handled here — mj-entity-data-grid hosts its OWN export dialog
         (its onExportClick opens it with formats/sampling via ExportService). Adding a second
         dialog here produced two stacked export dialogs. The grid owns export self-contained. -->

    <!-- Self-contained Add-to-List dialog (Generic) — owned by this wrapper, never bubbles up. -->
    @if (listManagementConfig) {
      <mj-list-management-dialog
        [Provider]="Provider"
        [visible]="showListManagementDialog"
        [config]="listManagementConfig"
        (complete)="onListManagementComplete($event)"
        (cancel)="onListManagementCancel()"
      >
      </mj-list-management-dialog>
    }

    <!-- Self-contained Delete confirmation (Generic) — owned by this wrapper, never bubbles up. -->
    <mj-ev-confirm-dialog
      [IsOpen]="showDeleteConfirm"
      Title="Delete Records"
      [Message]="deleteConfirmMessage"
      DetailMessage="This action cannot be undone."
      ConfirmText="Delete"
      ConfirmStyle="danger"
      Icon="fa-solid fa-trash"
      (Confirmed)="onDeleteConfirmed()"
      (Cancelled)="onDeleteCancelled()"
    >
    </mj-ev-confirm-dialog>

    <!-- Self-contained merge panel (Generic) — owned by this wrapper, never bubbles up.
         Lives inside the @if so the panel rebuilds its comparison (ngOnInit) per request. -->
    @if (mergeState) {
      <mj-dialog [Visible]="true" Size="lg" [Closeable]="!mergeState.IsMerging" (Close)="onMergeCancelled()">
        <div class="mj-ev-merge-survivor" role="radiogroup" aria-label="Record to keep">
          <span>Keep</span>
          <button type="button" mjButton size="sm" role="radio"
            [variant]="mergeState.Config.SurvivorSide === 'left' ? 'primary' : 'secondary'"
            [attr.aria-checked]="mergeState.Config.SurvivorSide === 'left'"
            [disabled]="mergeState.IsMerging"
            (click)="onSurvivorChange('left')">{{ mergeState.Config.LeftLabel }}</button>
          <button type="button" mjButton size="sm" role="radio"
            [variant]="mergeState.Config.SurvivorSide === 'right' ? 'primary' : 'secondary'"
            [attr.aria-checked]="mergeState.Config.SurvivorSide === 'right'"
            [disabled]="mergeState.IsMerging"
            (click)="onSurvivorChange('right')">{{ mergeState.Config.RightLabel }}</button>
          <span class="mj-ev-merge-survivor-note">{{ mergeLoserLabel }} will be deleted; its linked records move to the record you keep.</span>
        </div>
        <mj-record-merge-panel
          [Fields]="mergeState.Fields"
          [Config]="mergeState.Config"
          [MergeEnabled]="!mergeState.IsMerging"
          [IsMerging]="mergeState.IsMerging"
          (MergeConfirmed)="onMergeConfirmed($event)"
          (MergeCancelled)="onMergeCancelled()"
        >
        </mj-record-merge-panel>
        @if (mergeState.DependencyNote) {
          <p class="mj-ev-merge-deps">{{ mergeState.DependencyNote }}</p>
        }
      </mj-dialog>
    }
    @if (mergeNotice) {
      <div class="mj-ev-merge-notice" role="status">
        <span class="mj-ev-merge-notice-text">{{ mergeNotice }}</span>
        <button type="button" class="mj-ev-merge-notice-dismiss" (click)="onDismissMergeNotice()" title="Dismiss" aria-label="Dismiss">
          <i class="fa-solid fa-xmark"></i>
        </button>
      </div>
    }
  `,
  styles: [
    `
      :host {
        display: block;
        height: 100%;
      }

      .mj-ev-merge-survivor {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 8px;
        margin-bottom: 12px;
        font-size: var(--mj-text-sm);
        color: var(--mj-text-secondary);
      }

      .mj-ev-merge-survivor-note {
        color: var(--mj-text-muted);
      }

      .mj-ev-merge-deps {
        margin: 0;
        font-size: var(--mj-text-xs);
        color: var(--mj-text-muted);
      }

      .mj-ev-merge-notice {
        position: fixed;
        bottom: 16px;
        left: 50%;
        transform: translateX(-50%);
        z-index: 1001;
        padding: 8px 14px;
        border: 1px solid var(--mj-border-subtle);
        border-radius: var(--mj-radius-md);
        background: var(--mj-bg-surface-elevated);
        color: var(--mj-text-primary);
        font-size: var(--mj-text-sm);
        box-shadow: var(--mj-shadow-md);
        display: flex;
        align-items: center;
        gap: 10px;
      }

      .mj-ev-merge-notice-dismiss {
        flex-shrink: 0;
        background: none;
        border: none;
        padding: 0 2px;
        cursor: pointer;
        color: var(--mj-text-muted);
        font-size: var(--mj-text-sm);
        line-height: 1;
      }

      .mj-ev-merge-notice-dismiss:hover {
        color: var(--mj-text-primary);
      }

      .mj-grid-popover-anchor {
        position: relative;
        height: 0;
        z-index: 40;
      }

      .mj-grid-popover-anchor .mj-grid-popover {
        top: 44px;
      }

      .mj-grid-renderer-shell {
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        position: relative;
      }
      .mj-grid-main-wrap {
        flex: 1 1 auto;
        min-height: 0;
        display: flex;
        flex-direction: column;
      }
      .mj-grid-power-strip {
        position: relative;
        display: flex;
        align-items: center;
        justify-content: space-between;
        flex-wrap: wrap;
        gap: 6px;
        padding: 6px 10px;
        background: var(--mj-bg-surface-card);
        border-bottom: 1px solid var(--mj-border-default);
        flex-shrink: 0;
      }
      .mj-grid-power-left,
      .mj-grid-power-right {
        display: flex;
        align-items: center;
        gap: 6px;
        flex-wrap: wrap;
      }
      .mj-grid-popover {
        position: absolute;
        top: calc(100% + 4px);
        left: 10px;
        z-index: 50;
        min-width: 340px;
        max-width: 560px;
        padding: 12px;
        border-radius: 10px;
        background: var(--mj-bg-surface-elevated);
        border: 1px solid var(--mj-border-default);
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.16);
      }
      .mj-grid-popover-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 10px;
        font-size: 13px;
        color: var(--mj-text-primary);
      }
      .mj-grid-popover-close {
        border: none;
        background: transparent;
        color: var(--mj-text-muted);
        cursor: pointer;
      }
      .mj-grid-rule-creator {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: center;
        margin-bottom: 10px;
      }
      .mj-grid-select,
      .mj-grid-input {
        height: 30px;
        padding: 2px 8px;
        border-radius: 6px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-size: 12px;
      }
      .mj-grid-rules-list {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .mj-grid-rule-chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 4px 8px;
        border-radius: 999px;
        background: var(--mj-bg-surface-card);
        border: 1px solid var(--mj-border-default);
        font-size: 12px;
        color: var(--mj-text-primary);
      }
      .mj-grid-rule-tone {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: var(--mj-brand-primary);
      }
      .mj-grid-rule-tone[data-tone="success"] { background: var(--mj-status-success); }
      .mj-grid-rule-tone[data-tone="warning"] { background: var(--mj-status-warning); }
      .mj-grid-rule-tone[data-tone="error"] { background: var(--mj-status-error); }
      .mj-grid-rule-tone[data-tone="info"] { background: var(--mj-status-info); }
      .mj-grid-rule-remove {
        border: none;
        background: transparent;
        color: var(--mj-text-muted);
        cursor: pointer;
        padding: 0 2px;
      }
      .mj-grid-pin-list {
        display: flex;
        flex-direction: column;
        gap: 6px;
        max-height: 240px;
        overflow-y: auto;
      }
      .mj-grid-pin-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 10px;
        font-size: 12px;
      }
      .mj-grid-pin-actions {
        display: inline-flex;
        gap: 4px;
      }
      .mj-grid-quick-add-row {
        display: flex;
        align-items: flex-end;
        flex-wrap: wrap;
        gap: 10px 12px;
        padding: 10px 14px;
        background: color-mix(in srgb, var(--mj-brand-primary) 5%, var(--mj-bg-surface-card));
        border-bottom: 1px solid var(--mj-border-default);
        flex-shrink: 0;
      }
      .mj-grid-quick-add-badge {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        height: 32px;
        font-size: 12px;
        font-weight: 600;
        color: var(--mj-brand-primary);
        flex-shrink: 0;
      }
      .mj-grid-quick-add-fields {
        display: flex;
        align-items: flex-end;
        flex-wrap: wrap;
        gap: 8px 12px;
        flex: 1 1 auto;
        min-width: 0;
      }
      .mj-grid-quick-add-field {
        display: flex;
        flex-direction: column;
        gap: 3px;
        min-width: 140px;
        flex: 1 1 160px;
        max-width: 260px;
      }
      .mj-grid-quick-add-field[data-control-kind="boolean"] {
        flex: 0 0 auto;
        min-width: 96px;
        max-width: 140px;
      }
      .mj-grid-quick-add-label {
        display: inline-flex;
        align-items: center;
        gap: 2px;
        font-size: 11px;
        font-weight: 600;
        color: var(--mj-text-secondary);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .mj-grid-quick-add-required {
        color: var(--mj-status-error);
      }
      .mj-grid-quick-add-control {
        width: 100%;
      }
      .mj-grid-quick-add-switch-wrap {
        display: flex;
        align-items: center;
        height: 32px;
      }
      .mj-grid-quick-add-input {
        width: 100%;
        height: 32px;
      }
      .mj-grid-quick-add-actions {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        height: 32px;
        flex-shrink: 0;
      }
      .mj-grid-quick-add-error {
        flex: 1 0 100%;
        font-size: 12px;
        color: var(--mj-status-error-text);
      }
      .mj-grid-totals-footer {
        position: sticky;
        bottom: 0;
        z-index: 5;
        display: flex;
        align-items: center;
        gap: 10px;
        flex-wrap: wrap;
        padding: 7px 12px;
        /* Same host inset as <mj-pagination>, so a full-bleed sticky totals bar
           clears the floating chat FAB when Data Explorer raises the variable. */
        padding-inline-end: var(--mj-pagination-padding-right, var(--mj-space-3));
        background: var(--mj-bg-surface-card);
        border-top: 2px solid var(--mj-border-default);
        flex-shrink: 0;
      }
      .mj-grid-totals-label {
        font-size: 11px;
        font-weight: 700;
        text-transform: uppercase;
        letter-spacing: 0.4px;
        color: var(--mj-text-secondary);
      }
      .mj-grid-totals-chips {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .mj-grid-total-chip {
        display: inline-flex;
        align-items: center;
        gap: 6px;
        padding: 3px 10px;
        border-radius: 6px;
        border: 1px solid var(--mj-border-default);
        background: var(--mj-bg-surface);
        color: var(--mj-text-primary);
        font-size: 12px;
        cursor: pointer;
      }
      .mj-grid-total-chip:hover {
        border-color: var(--mj-brand-primary);
      }
      .mj-grid-total-field {
        color: var(--mj-text-secondary);
        font-weight: 500;
      }
      .mj-grid-total-value {
        font-weight: 700;
        color: var(--mj-brand-primary);
        font-variant-numeric: tabular-nums;
      }
    `,
  ],
})
export class GridViewRendererComponent extends BaseAngularComponent implements IViewRenderer<GridViewConfig>, OnChanges, OnDestroy {
  /** Change detection ref used to flush dialog visibility toggles driven by grid events. */
  private cdr = inject(ChangeDetectorRef);

  // ---- IViewRenderer core inputs (camelCase per the host contract) ----

  /** The entity whose records are being rendered. Used to build default params + resolve selection. */
  @Input() entity: EntityInfo | null = null;

  /** The records to render (already loaded / filtered / paged by the host). Fed into `[Data]`. */
  @Input() records: Record<string, unknown>[] = [];

  /**
   * Optional full-result-set fetcher supplied by the host, forwarded to the grid's ExportDataProvider
   * so exports cover every matching row rather than just the loaded page (bug C1).
   */
  @Input() ExportDataProvider: (() => Promise<Record<string, unknown>[]>) | null = null;

  /** Optional viewer callback for the built-in list dialog. Existing export providers return full rows. */
  @Input() ListDataProvider: ((project: boolean) => Promise<ViewingRecord[]>) | null = null;

  /** @deprecated Use {@link ExportDataProvider}. */
  @Input() set exportDataProvider(value: (() => Promise<Record<string, unknown>[]>) | null) {
    this.ExportDataProvider = value;
  }
  /** @deprecated Use {@link ExportDataProvider}. */
  get exportDataProvider(): (() => Promise<Record<string, unknown>[]>) | null {
    return this.ExportDataProvider;
  }

  /** Primary-key string of the currently selected record, if any. */
  @Input() selectedRecordId: string | null = null;

  /** Active filter text — passed through for the grid's cell highlighting. */
  @Input() filterText: string | null = null;

  /** Opaque per-view configuration. Seeds the grid bindings; mutated + re-emitted on grid changes. */
  @Input() config: GridViewConfig = {};

  /**
   * When true (default), the grid self-loads the entity's active EntityActions and shows them — buttons
   * appear only for entities that actually have actions (data-driven). Actions whose invocation names a
   * `RuntimeUXDriverClass` mount that interactive driver (e.g. the Record Process runner) in-place.
   */
  @Input() AutoLoadEntityActions = true;

  // ---- IViewRenderer generic data-context inputs ----

  /** Total record count across all pages, for the grid's pager. Fed into `[TotalRowCount]`. */
  @Input() totalRecordCount?: number;

  /** One-based current page the host is showing. Fed into `[PagerPageNumber]` (already 1-based). */
  @Input() page?: number;

  /** Page size the host is using — fallback when `config.pageSize` is absent. */
  @Input() pageSize?: number;

  /** Whether the host is currently (re)loading the record set. Accepted per contract; unused here. */
  @Input() isLoading?: boolean;

  /** Active alternate base view semantic name pushed by the host, forwarded into `EffectiveParams`. */
  @Input() alternateBaseView: string | null = null;

  /**
   * ID of the persisted `MJ: User Views` record backing the current record set, or `null` for a
   * dynamic / unsaved view. Forwarded to `[SavedViewID]` on `<mj-entity-data-grid>` so Open in Excel
   * works when hosted inside `<mj-entity-viewer>` without handing `_viewEntity` persistence to the grid.
   */
  @Input() SavedViewID: string | null = null;

  // ---- IViewRenderer outputs (generic + navigation channels only) ----

  /** Emitted when a row is single-clicked — payload is the raw record object (host builds the key). */
  @Output() recordSelected = new EventEmitter<unknown>();

  /** Emitted when a row is double-clicked — payload is the raw record object (host builds the key). */
  @Output() recordOpened = new EventEmitter<unknown>();

  /** Emitted when this renderer mutates its opaque {@link config} (sort / grid-state persistence). */
  @Output() configChanged = new EventEmitter<GridViewConfig>();

  /** Generic data-access channel: ask the host to re-load with different sort / page. */
  @Output() dataRequest = new EventEmitter<ViewDataRequest>();

  /**
   * Ask the host to open this view's configuration UI. Raised when the grid emits
   * `ManageColumnsRequested` (its "Manage Columns" toolbar affordance). Part of the generic
   * {@link IViewRenderer} contract; the container forwards it to the workspace, which opens the
   * config panel (Columns tab) — the canonical column editor.
   */
  @Output() configureRequested = new EventEmitter<void>();

  /**
   * NAVIGATION: open a related record on a (possibly different) entity from a foreign-key cell click.
   * Routing lives in the outer app, so this is one of the few signals that legitimately bubbles up.
   */
  @Output() OpenRelatedRecordRequested = new EventEmitter<ViewRelatedRecordNavigation>();

  /**
   * @deprecated Use {@link OpenRelatedRecordRequested}.
   *
   * The same emitter under the old binding name, so a template still binding
   * (openRelatedRecordRequested) keeps working. Must stay AFTER OpenRelatedRecordRequested: class
   * fields initialise in order, and the other way round this captures undefined.
   */
  @Output() openRelatedRecordRequested = this.OpenRelatedRecordRequested;

  /** NAVIGATION: create a new record of the current entity (grid "New" button). Bubbles up for routing. */
  @Output() createRecordRequested = new EventEmitter<void>();

  /**
   * Reference to the hosted grid. Currently only retained for parity / future selection resolution;
   * selection is mapped from the {@link records} input rather than read from the grid, per contract.
   */
  @ViewChild('grid') protected grid?: EntityDataGridComponent;

  /**
   * IMPERATIVE export entry point ({@link IViewRenderer.exportRecords}). Lets the host trigger
   * an export programmatically (ultimately for the AI agent) by delegating to the hosted grid's
   * self-contained {@link EntityDataGridComponent.Export} (which downloads the file). The grid's
   * toolbar export button remains the interactive path; this is the no-UI equivalent.
   *
   * @param format optional output format; the grid defaults to 'excel' when omitted.
   * @returns true when the export succeeded, false when the grid isn't ready or the export failed.
   */
  async exportRecords(format?: 'csv' | 'excel' | 'json'): Promise<boolean> {
    if (!this.grid) {
      return false;
    }
    const result = await this.grid.Export(format ? { format } : undefined, true);
    return !!result?.success;
  }

  /** The hosted grid's on-screen columns ({@link IViewRenderer.GetExportColumns}); empty before it mounts. */
  GetExportColumns(): ExportColumn[] {
    return this.grid?.GetExportColumns() ?? [];
  }

  /**
   * Narrows the grid wire payload (`RunViewParams.Fields`) to the minimum set of fields
   * computed via `@memberjunction/viewing-core`'s {@link ComputeFieldsList} plus active sort fields.
   */
  GetRequiredFields(entity: EntityInfo, config: GridViewConfig): string[] | null {
    if (!entity) {
      return null;
    }
    const baseFields = ComputeFieldsList(entity, config?.gridState ?? null, null);
    const fieldSet = new Set<string>(baseFields);
    for (const pk of entity.PrimaryKeys ?? []) {
      fieldSet.add(pk.Name);
    }
    if (entity.NameField?.Name) {
      fieldSet.add(entity.NameField.Name);
    }
    for (const sort of config?.gridState?.sortSettings ?? []) {
      const sortName = sort.field?.trim();
      if (!sortName) {
        continue;
      }
      const exactField = entity.Fields.find(f => f.Name.toLowerCase() === sortName.toLowerCase());
      if (exactField) {
        fieldSet.add(exactField.Name);
      }
    }
    if (entity.Fields.some(f => f.Name === '__mj_UpdatedAt')) {
      fieldSet.add('__mj_UpdatedAt');
    }
    return Array.from(fieldSet);
  }

  // ================================================================
  // Self-contained dialog state (never surfaced to the host)
  // ================================================================
  // NOTE: Export has no state here — mj-entity-data-grid owns its export dialog.

  /** Whether the add-to-list dialog is visible. Toggled internally by {@link onAddToListRequested}. */
  protected showListManagementDialog = false;

  /** Config fed into `<mj-list-management-dialog>`. Built from the entity + selected records. */
  protected listManagementConfig: ListManagementDialogConfig | null = null;

  /** Whether the delete-confirmation dialog is visible. Toggled internally by {@link onDeleteButtonClick}. */
  protected showDeleteConfirm = false;

  /** Records staged for deletion while the confirm dialog is open. */
  private pendingDeleteRecords: Record<string, unknown>[] = [];

  /** Dynamic message for the delete-confirmation dialog (reflects the staged record count). */
  protected deleteConfirmMessage = 'Are you sure you want to delete the selected records?';

  // ================================================================
  // Effective binding accessors — seed grid inputs from config + defaults
  // ================================================================

  /** Effective toolbar visibility — defaults to `true` when not set in config. */
  get EffectiveShowToolbar(): boolean {
    return this.config.showToolbar ?? true;
  }

  /** @deprecated Use {@link EffectiveShowToolbar}. */
  get effectiveShowToolbar(): boolean {
    return this.EffectiveShowToolbar;
  }

  /**
   * Grid search defaults OFF when hosted in entity-viewer. The container already owns
   * `filterText` ("Filter records..."). Opt in with `toolbarConfig.showSearch: true`.
   */
  get EffectiveShowSearch(): boolean {
    return this.config.toolbarConfig?.showSearch ?? false;
  }

  /** @deprecated Use {@link EffectiveShowSearch}. */
  get effectiveShowSearch(): boolean {
    return this.EffectiveShowSearch;
  }

  /** Effective selection mode — defaults to `'checkbox'` when not set in config. */
  get EffectiveSelectionMode(): GridSelectionMode {
    return this.config.selectionMode ?? 'checkbox';
  }

  /** @deprecated Use {@link EffectiveSelectionMode}. */
  get effectiveSelectionMode(): GridSelectionMode {
    return this.EffectiveSelectionMode;
  }

  /** Effective add-to-list button visibility — defaults to `true` when not set in config. */
  get EffectiveShowAddToListButton(): boolean {
    return this.config.showAddToListButton ?? true;
  }

  /** @deprecated Use {@link EffectiveShowAddToListButton}. */
  get effectiveShowAddToListButton(): boolean {
    return this.EffectiveShowAddToListButton;
  }

  /** Effective pager visibility — defaults to `true` when not set in config. */
  get EffectiveShowPager(): boolean {
    return this.config.showPager ?? true;
  }

  /** @deprecated Use {@link EffectiveShowPager}. */
  get effectiveShowPager(): boolean {
    return this.EffectiveShowPager;
  }

  /** Effective page size — config wins, else the generic `pageSize` input, else the grid's own default. */
  get EffectivePageSize(): number {
    return this.config.pageSize ?? this.pageSize ?? 100;
  }

  /** Cached user density preference loaded from `UserInfoEngine.Instance` when config doesn't specify one. */
  private persistedDensity: GridDensityMode = ReadDataExplorerLayoutPrefs().density;

  /** Effective row density mode — config wins, else user's persisted layout preference. */
  get EffectiveDensity(): GridDensityMode {
    return this.config.density ?? this.persistedDensity;
  }

  /** Effective density selector visibility — defaults to showing whenever the grid toolbar is shown. */
  get EffectiveShowDensitySelector(): boolean {
    return this.config.showDensitySelector ?? this.EffectiveShowToolbar;
  }

  /** Effective row height in pixels — config wins, else derived from {@link EffectiveDensity}. */
  get EffectiveRowHeight(): number {
    return this.config.rowHeight ?? GRID_DENSITY_ROW_HEIGHT[this.EffectiveDensity];
  }

  /** Effective cell focus setting — enables keyboard nav when explicitly enabled by host config. */
  get EffectiveAllowCellFocus(): boolean {
    return this.config.allowCellFocus ?? false;
  }

  /** Effective inline editing flag propagated into `<mj-entity-data-grid>`. */
  get EffectiveEnableInlineEdit(): boolean {
    return this.config.enableInlineEdit ?? false;
  }

  /** Effective floating bulk action bar flag propagated into `<mj-entity-data-grid>`. */
  get EffectiveShowBulkActionBar(): boolean {
    return this.config.showBulkActionBar ?? false;
  }

  /** Effective "+ New" toolbar button visibility — defaults to `true` when not set in config. */
  get EffectiveShowNewButton(): boolean {
    return this.config.showNewButton ?? true;
  }

  /** Effective "Refresh" toolbar button visibility — defaults to `true` when not set in config. */
  get EffectiveShowRefreshButton(): boolean {
    return this.config.showRefreshButton ?? true;
  }

  /** Effective Recycle Bin chip visibility — defaults to `true` when not set in config. */
  get EffectiveShowRecycleBin(): boolean {
    return this.config.showRecycleBin ?? true;
  }

  /** @deprecated Use {@link EffectivePageSize}. */
  get effectivePageSize(): number {
    return this.EffectivePageSize;
  }

  /**
   * Effective RunViewParams for the grid. Uses `config.params` when supplied; otherwise builds a
   * minimal dynamic-view params object from {@link entity}. Returns `null` when no entity is known
   * yet (the grid renders empty until the host provides one).
   */
  get EffectiveParams(): RunViewParams | null {
    if (this.config.params) {
      return this.alternateBaseView && !this.config.params.AlternateBaseView
        ? { ...this.config.params, AlternateBaseView: this.alternateBaseView }
        : this.config.params;
    }
    if (this.entity) {
      return {
        EntityName: this.entity.Name,
        ...(this.alternateBaseView ? { AlternateBaseView: this.alternateBaseView } : {}),
      };
    }
    return null;
  }

  /**
   * Unified single-row Grid toolbar config merging subtle power toggles (`Totals`, `Rules`, `Pin`,
   * `Quick-Add`, `Copy TSV`) into `<mj-entity-data-grid>`'s native toolbar (eliminating a stacked
   * second toolbar row).
   */
  public get EffectiveToolbarConfig(): GridToolbarConfig {
    const base = this.config.toolbarConfig ?? {};
    const existing = base.customButtons ?? [];
    const powerButtons = [
      {
        id: 'mj-grid-totals',
        text: 'Totals',
        icon: 'fa-solid fa-calculator',
        tooltip: 'Toggle sticky column totals footer',
        position: 'left' as const,
        cssClass: 'toolbar-btn-quiet',
        testId: 'grid-toggle-totals-btn',
        active: this.EffectiveShowTotalsFooter,
        onClick: () => this.ToggleTotalsFooter(),
      },
      {
        id: 'mj-grid-rules',
        text: this.ConditionalFormatRules.length > 0 ? `Rules (${this.ConditionalFormatRules.length})` : 'Rules',
        icon: 'fa-solid fa-wand-magic-sparkles',
        tooltip: 'Configure conditional formatting rules',
        position: 'left' as const,
        cssClass: 'toolbar-btn-quiet',
        testId: 'grid-toggle-rules-btn',
        active: this.ShowRulesPopover || this.ConditionalFormatRules.length > 0,
        onClick: () => this.ToggleRulesPopover(),
      },
      {
        id: 'mj-grid-pin',
        text: this.PinnedFieldCount > 0 ? `Pin (${this.PinnedFieldCount})` : 'Pin',
        icon: 'fa-solid fa-thumbtack',
        tooltip: 'Pin columns to left or right edge',
        position: 'left' as const,
        cssClass: 'toolbar-btn-quiet',
        testId: 'grid-toggle-pin-btn',
        active: this.ShowPinPopover || this.PinnedFieldCount > 0,
        onClick: () => this.TogglePinPopover(),
      },
      ...(this.CanQuickAddRecord
        ? [
            {
              id: 'mj-grid-quick-add',
              text: 'Quick-Add',
              icon: 'fa-solid fa-bolt',
              tooltip: 'Toggle inline quick-add row at top of grid',
              position: 'left' as const,
              cssClass: 'toolbar-btn-quiet',
              testId: 'grid-toggle-quick-add-btn',
              active: this.EffectiveEnableQuickAddRow,
              onClick: () => this.ToggleQuickAddRow(),
            },
          ]
        : []),
      {
        id: 'mj-grid-copy-tsv',
        text: this.TsvCopyFeedback || 'Copy',
        icon: 'fa-solid fa-copy',
        tooltip: 'Copy selected rows (or visible rows) as TSV (Cmd+C)',
        position: 'left' as const,
        cssClass: 'toolbar-btn-quiet',
        testId: 'grid-copy-tsv-btn',
        onClick: () => void this.CopySelectionAsTsv(),
      },
    ];
    return {
      ...base,
      customButtons: [...existing, ...powerButtons],
    };
  }

  /** @deprecated Use {@link EffectiveParams}. */
  get effectiveParams(): RunViewParams | null {
    return this.EffectiveParams;
  }

  // ================================================================
  // Navigation + generic coordination output mapping
  // ================================================================

  /**
   * Row single-click → {@link recordSelected}. Extracts the raw record (`event.row`) so the host
   * builds the composite key itself, matching the other renderers.
   */
  OnAfterRowClick(event: AfterRowClickEventArgs): void {
    if (event.row) {
      this.recordSelected.emit(event.row);
    }
  }

  /** @deprecated Use {@link OnAfterRowClick}. */
  onAfterRowClick(event: AfterRowClickEventArgs): void {
    return this.OnAfterRowClick(event);
  }

  /** Row double-click → {@link recordOpened} (NAVIGATION), emitting the raw record object. */
  OnAfterRowDoubleClick(event: AfterRowDoubleClickEventArgs): void {
    if (event.row) {
      this.recordOpened.emit(event.row);
    }
  }

  /** @deprecated Use {@link OnAfterRowDoubleClick}. */
  onAfterRowDoubleClick(event: AfterRowDoubleClickEventArgs): void {
    return this.OnAfterRowDoubleClick(event);
  }

  /**
   * Sort change → both generic coordination channels:
   *  1. {@link dataRequest} with the generic `sort` shape so the host re-loads with a new OrderBy.
   *  2. persists the sort into `config.gridState.sortSettings` and emits {@link configChanged} so
   *     the grid's sort survives view reloads via the opaque config channel.
   */
  OnAfterSort(event: AfterSortEventArgs): void {
    const sort = (event.newSortState ?? []).map((s) => ({ field: s.field, direction: s.direction }));
    this.dataRequest.emit({ sort });

    const gridState: ViewGridState = { ...(this.config.gridState ?? {}) };
    gridState.sortSettings = (event.newSortState ?? []).map((s) => ({ field: s.field, dir: s.direction }));
    this.config = { ...this.config, gridState };
    this.configChanged.emit(this.config);
  }

  /** @deprecated Use {@link OnAfterSort}. */
  onAfterSort(event: AfterSortEventArgs): void {
    return this.OnAfterSort(event);
  }

  /**
   * Generic grid-state change (column resize / reorder / visibility) → merge the grid's updated
   * {@link ViewGridState} into the opaque config and emit {@link configChanged}; the host persists
   * the blob verbatim. No `dataRequest` here — column changes don't alter the loaded record set.
   */
  OnGridStateChanged(event: GridStateChangedEvent): void {
    this.config = { ...this.config, gridState: event.gridState };
    this.configChanged.emit(this.config);
  }

  /** @deprecated Use {@link OnGridStateChanged}. */
  onGridStateChanged(event: GridStateChangedEvent): void {
    return this.OnGridStateChanged(event);
  }

  /**
   * Density change from `<mj-entity-data-grid>`'s toolbar segmented control:
   * updates `config.density` and `config.rowHeight`, persists the user's density preference via
   * `UserInfoEngine.Instance`, and emits {@link configChanged} so any outer host stays in sync.
   */
  public OnDensityChanged(density: GridDensityMode): void {
    this.persistedDensity = density;
    const rowHeight = GRID_DENSITY_ROW_HEIGHT[density];
    this.config = { ...this.config, density, rowHeight };
    this.persistDensityPreference(density);
    this.configChanged.emit(this.config);
    this.cdr.markForCheck();
  }

  private persistDensityPreference(density: GridDensityMode): void {
    const current = ReadDataExplorerLayoutPrefs();
    WriteDataExplorerLayoutPrefsDebounced({
      ...current,
      version: 1,
      density,
    });
  }

  /** Selection change → tracked internally for Add-to-List and Cmd+C TSV copy (never bubbles). */
  private selectedKeys: string[] = [];

  OnSelectionChange(selectedKeys: string[]): void {
    this.selectedKeys = Array.isArray(selectedKeys) ? [...selectedKeys] : [];
  }

  // ================================================================
  // Power-user Grid features: Totals Footer, Conditional Rules, Pinning, Quick-Add, Cmd+C TSV
  // ================================================================

  public ShowRulesPopover = false;
  public ShowPinPopover = false;
  public DraftRuleField = '';
  public DraftRuleStyle: GridConditionalFormatStyle = 'badge';
  public DraftRuleOp: GridConditionalFormatOp = 'eq';
  public DraftRuleValue = '';
  public DraftRuleTone: GridConditionalFormatTone = 'brand';
  public QuickAddDraft: Record<string, unknown> = {};
  public IsSavingQuickAdd = false;
  public QuickAddError: string | null = null;
  public TsvCopyFeedback = '';
  public LastCopiedTsv = '';
  private quickAddDefaultsEntityId: string | null = null;

  ngOnChanges(changes: SimpleChanges): void {
    const entityChanged = Boolean(changes['entity']);
    const configChanged = Boolean(changes['config']);
    if (entityChanged) {
      this.quickAddDefaultsEntityId = null;
      this.QuickAddError = null;
      if (this.EffectiveEnableQuickAddRow && this.CanQuickAddRecord) {
        this.hydrateQuickAddDefaults();
      } else {
        this.QuickAddDraft = {};
      }
    } else if (configChanged && this.EffectiveEnableQuickAddRow && this.CanQuickAddRecord) {
      const currentEntityId = this.entity?.ID ?? null;
      if (currentEntityId && this.quickAddDefaultsEntityId !== currentEntityId) {
        this.hydrateQuickAddDefaults();
      }
    }
  }

  public get EffectiveShowTotalsFooter(): boolean {
    return this.config.showTotalsFooter ?? false;
  }

  public get EffectiveEnableQuickAddRow(): boolean {
    return this.config.enableQuickAddRow ?? false;
  }

  private static readonly EMPTY_STRING_LIST: string[] = [];
  private static readonly EMPTY_FORMAT_RULES: GridConditionalFormatRule[] = [];

  public get ConditionalFormatRules(): GridConditionalFormatRule[] {
    return this.config.conditionalFormatRules ?? GridViewRendererComponent.EMPTY_FORMAT_RULES;
  }

  public get PinnedLeftFields(): string[] {
    return this.config.pinnedLeftFields ?? GridViewRendererComponent.EMPTY_STRING_LIST;
  }

  public get PinnedRightFields(): string[] {
    return this.config.pinnedRightFields ?? GridViewRendererComponent.EMPTY_STRING_LIST;
  }

  public get PinnedFieldCount(): number {
    const pinned = new Set<string>();
    for (const f of this.PinnedLeftFields) pinned.add(f.trim().toLowerCase());
    for (const f of this.PinnedRightFields) pinned.add(f.trim().toLowerCase());
    for (const col of this.config.gridState?.columnSettings ?? []) {
      if (col.pinned === 'left' || col.pinned === 'right') {
        pinned.add(col.Name.trim().toLowerCase());
      }
    }
    return pinned.size;
  }

  public get AvailableGridFields(): EntityFieldInfo[] {
    return (this.entity?.Fields ?? []).filter(
      (f) => !f.IsPrimaryKey && !f.Name.toLowerCase().startsWith('__mj_')
    );
  }

  public get CanQuickAddRecord(): boolean {
    const entity = this.entity;
    const user = this.ProviderToUse?.CurrentUser;
    if (!entity?.AllowCreateAPI || !user) return false;
    const perms = entity.GetUserPermisions(user);
    return Boolean(perms?.CanCreate);
  }

  /** Minimum number of fields populated in Quick-Add when optional DefaultInView columns exist. */
  private static readonly QUICK_ADD_MIN_FIELDS = 4; // Form ergonomics: shows primary fields even when few are NOT NULL
  /** Upper bound on Quick-Add inline fields so the top bar stays scannable on wide entities. */
  private static readonly QUICK_ADD_MAX_FIELDS = 8; // Visual density: keeps inline Quick-Add strip compact at top of grid

  /** Normalized lowercase union of create-denied and read-denied fields for Quick-Add FLS enforcement. */
  private getQuickAddDeniedFieldSet(): ReadonlySet<string> {
    const entity = this.entity;
    const user = this.ProviderToUse?.CurrentUser;
    const denied = new Set<string>();
    if (!entity || !user) {
      return denied;
    }
    if (typeof entity.GetDeniedCreateFields === 'function') {
      for (const fieldName of entity.GetDeniedCreateFields(user)) {
        denied.add(fieldName.trim().toLowerCase());
      }
    }
    if (typeof entity.GetEffectiveDeniedReadFields === 'function') {
      for (const fieldName of entity.GetEffectiveDeniedReadFields(user)) {
        denied.add(fieldName.trim().toLowerCase());
      }
    }
    return denied;
  }

  public get QuickAddFields(): EntityFieldInfo[] {
    if (!this.entity) return [];
    const deniedFields = this.getQuickAddDeniedFieldSet();
    const writable = this.entity.Fields
      .filter(
        (f) =>
          !f.IsPrimaryKey &&
          !f.ReadOnly &&
          !f.AutoIncrement &&
          f.AllowUpdateAPI !== false &&
          !f.Name.toLowerCase().startsWith('__mj_') &&
          !deniedFields.has(f.Name.trim().toLowerCase())
      )
      .sort((a, b) => (a.Sequence ?? Number.MAX_SAFE_INTEGER) - (b.Sequence ?? Number.MAX_SAFE_INTEGER));

    const nameField = this.entity.NameField;
    const picked: EntityFieldInfo[] = [];
    const seen = new Set<string>();
    const addField = (f: EntityFieldInfo | null | undefined): void => {
      if (!f || seen.has(f.Name)) return;
      if (!writable.some((w) => w.Name === f.Name)) return;
      seen.add(f.Name);
      picked.push(f);
    };

    // 1. Entity NameField (or IsNameField fields) first
    addField(nameField);
    for (const f of writable) {
      if (f.IsNameField) addField(f);
    }
    // 2. All required writable fields (preserving Sequence order)
    for (const f of writable) {
      if (!f.AllowsNull) addField(f);
    }
    // 3. Fill up to QUICK_ADD_MIN_FIELDS with DefaultInView optional fields if sparse
    if (picked.length < GridViewRendererComponent.QUICK_ADD_MIN_FIELDS) {
      for (const f of writable) {
        if (picked.length >= GridViewRendererComponent.QUICK_ADD_MIN_FIELDS) break;
        if (f.AllowsNull && f.DefaultInView) addField(f);
      }
    }
    return picked.slice(0, GridViewRendererComponent.QUICK_ADD_MAX_FIELDS);
  }

  public GetQuickAddControlKind(
    field: EntityFieldInfo
  ): 'fk' | 'valuelist' | 'valuelist-custom' | 'boolean' | 'date' | 'number' | 'text' {
    if (field.RelatedEntityID || field.RelatedEntity) {
      return 'fk';
    }
    if (
      field.ValueListType &&
      field.ValueListType !== EntityFieldValueListType.None &&
      (field.EntityFieldValues?.length ?? 0) > 0
    ) {
      return field.ValueListType === EntityFieldValueListType.ListOrUserEntry
        ? 'valuelist-custom'
        : 'valuelist';
    }
    switch (field.TSType) {
      case EntityFieldTSType.Boolean:
        return 'boolean';
      case EntityFieldTSType.Date:
        return 'date';
      case EntityFieldTSType.Number:
        return 'number';
      default:
        return 'text';
    }
  }

  public GetQuickAddFieldLabel(field: EntityFieldInfo): string {
    const raw = (field.DisplayNameOrName || field.Name).trim();
    if (field.RelatedEntityID || field.RelatedEntity) {
      if (/\s+ID$/i.test(raw)) {
        return raw.replace(/\s+ID$/i, '');
      }
      if (/[a-z]ID$/.test(raw)) {
        return raw.slice(0, -2);
      }
    }
    return raw;
  }

  public GetQuickAddValueListOptions(field: EntityFieldInfo): Array<{ value: string; label: string }> {
    const values = [...(field.EntityFieldValues ?? [])].sort(
      (a, b) => (a.Sequence ?? 0) - (b.Sequence ?? 0)
    );
    return values
      .map((entry) => {
        const val = (entry.Value ?? entry.Code ?? '').trim();
        const label = (entry.Value ?? entry.Code ?? '').trim();
        return { value: val, label };
      })
      .filter((opt) => opt.value.length > 0);
  }

  public StringQuickAddValue(fieldName: string): string {
    const val = this.QuickAddDraft[fieldName];
    return val == null ? '' : String(val);
  }

  public BooleanQuickAddValue(fieldName: string): boolean {
    return this.QuickAddDraft[fieldName] === true;
  }

  public NumberQuickAddValue(fieldName: string): number | null {
    const val = this.QuickAddDraft[fieldName];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
    if (typeof val === 'string' && val.trim() !== '') {
      const parsed = Number(val);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  public DateQuickAddValue(fieldName: string): Date | null {
    const val = this.QuickAddDraft[fieldName];
    if (val instanceof Date && !Number.isNaN(val.getTime())) return val;
    if (typeof val === 'string' && val.trim() !== '') {
      const parsed = new Date(val);
      return Number.isNaN(parsed.getTime()) ? null : parsed;
    }
    return null;
  }

  private hydrateQuickAddDefaults(): void {
    const deniedFields = this.getQuickAddDeniedFieldSet();
    const nextDraft: Record<string, unknown> = {};
    for (const field of this.QuickAddFields) {
      if (deniedFields.has(field.Name.trim().toLowerCase())) {
        continue;
      }
      const parsedDefault = this.parseQuickAddDefaultValue(field);
      if (parsedDefault !== undefined) {
        nextDraft[field.Name] = parsedDefault;
      } else if (field.TSType === EntityFieldTSType.Boolean && !field.AllowsNull) {
        nextDraft[field.Name] = false;
      }
    }
    this.QuickAddDraft = nextDraft;
    this.quickAddDefaultsEntityId = this.entity?.ID ?? null;
  }

  private parseQuickAddDefaultValue(field: EntityFieldInfo): unknown {
    const raw = field.DefaultValue;
    if (raw == null) {
      return undefined;
    }
    let cleaned = String(raw).trim();
    if (!cleaned) {
      return undefined;
    }
    // Strip balanced SQL Server default constraint parens, e.g. ((0)) -> 0, ('Active') -> 'Active'
    while (cleaned.startsWith('(') && cleaned.endsWith(')')) {
      const inner = cleaned.slice(1, -1).trim();
      if (!this.hasBalancedParens(inner)) break;
      cleaned = inner;
    }
    // Skip dynamic SQL server expressions / functions (getdate(), getutcdate(), newid(), etc.)
    if (/^[a-z_][a-z0-9_]*\s*\(.*\)$/i.test(cleaned) || /^current_timestamp$/i.test(cleaned)) {
      return undefined;
    }
    // Strip SQL N'...' or '...' string literal quotes
    if ((cleaned.startsWith("N'") || cleaned.startsWith("n'")) && cleaned.endsWith("'") && cleaned.length >= 3) {
      cleaned = cleaned.slice(2, -1).replace(/''/g, "'");
    } else if (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2) {
      cleaned = cleaned.slice(1, -1).replace(/''/g, "'");
    }
    if (!cleaned && field.TSType !== EntityFieldTSType.String) {
      return undefined;
    }
    switch (field.TSType) {
      case EntityFieldTSType.Boolean: {
        const lower = cleaned.toLowerCase();
        if (lower === '1' || lower === 'true') return true;
        if (lower === '0' || lower === 'false') return false;
        return undefined;
      }
      case EntityFieldTSType.Number: {
        const num = Number(cleaned);
        return Number.isFinite(num) ? num : undefined;
      }
      case EntityFieldTSType.Date: {
        const dt = new Date(cleaned);
        return Number.isNaN(dt.getTime()) ? undefined : dt;
      }
      default:
        return cleaned;
    }
  }

  private hasBalancedParens(text: string): boolean {
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')') {
        depth--;
        if (depth < 0) return false;
      }
    }
    return depth === 0;
  }

  public get EffectiveColumnSummaries(): Record<string, GridColumnSummaryOp> {
    if (this.config.columnSummaries && Object.keys(this.config.columnSummaries).length > 0) {
      return this.config.columnSummaries;
    }
    const defaults: Record<string, GridColumnSummaryOp> = {};
    for (const f of this.AvailableGridFields) {
      if (f.TSType === EntityFieldTSType.Number && (f.DefaultInView || Object.keys(defaults).length < 3)) {
        defaults[f.Name] = 'sum';
      }
      if (Object.keys(defaults).length >= 4) break;
    }
    if (Object.keys(defaults).length === 0 && this.AvailableGridFields[0]) {
      defaults[this.AvailableGridFields[0].Name] = 'count';
    }
    return defaults;
  }

  public get FooterSummaries(): GridColumnFooterSummary[] {
    return GridConditionalFormatEngine.ComputeFooterSummaries(
      (this.records ?? []) as ViewingRecord[],
      this.EffectiveColumnSummaries
    );
  }

  public ToggleTotalsFooter(): void {
    const next = !this.EffectiveShowTotalsFooter;
    this.config = { ...this.config, showTotalsFooter: next };
    this.configChanged.emit(this.config);
    this.cdr.markForCheck();
  }

  public ToggleRulesPopover(): void {
    this.ShowRulesPopover = !this.ShowRulesPopover;
    if (this.ShowRulesPopover) {
      this.ShowPinPopover = false;
      if (!this.DraftRuleField && this.AvailableGridFields[0]) {
        this.DraftRuleField = this.AvailableGridFields[0].Name;
      }
    }
    this.cdr.markForCheck();
  }

  public TogglePinPopover(): void {
    this.ShowPinPopover = !this.ShowPinPopover;
    if (this.ShowPinPopover) {
      this.ShowRulesPopover = false;
    }
    this.cdr.markForCheck();
  }

  public ToggleQuickAddRow(): void {
    if (!this.CanQuickAddRecord) return;
    const next = !this.EffectiveEnableQuickAddRow;
    this.config = { ...this.config, enableQuickAddRow: next };
    this.QuickAddError = null;
    if (next) {
      this.hydrateQuickAddDefaults();
    }
    this.configChanged.emit(this.config);
    this.cdr.markForCheck();
  }

  public AddConditionalFormatRule(): void {
    const field = this.DraftRuleField || this.AvailableGridFields[0]?.Name;
    if (!field) return;
    const ruleSuffix = globalThis.crypto?.randomUUID?.().slice(0, 8) ?? String(this.ConditionalFormatRules.length + 1);
    const rule: GridConditionalFormatRule = {
      id: `rule_${Date.now()}_${ruleSuffix}`,
      field,
      style: this.DraftRuleStyle,
      op: this.DraftRuleOp,
      value: this.DraftRuleValue,
      tone: this.DraftRuleTone,
    };
    const nextRules = [...this.ConditionalFormatRules, rule];
    this.config = { ...this.config, conditionalFormatRules: nextRules };
    this.DraftRuleValue = '';
    this.configChanged.emit(this.config);
    this.cdr.markForCheck();
  }

  public RemoveConditionalFormatRule(ruleId: string): void {
    const nextRules = this.ConditionalFormatRules.filter((r) => r.id !== ruleId);
    this.config = { ...this.config, conditionalFormatRules: nextRules };
    this.configChanged.emit(this.config);
    this.cdr.markForCheck();
  }

  public EvaluateCellConditionalFormat(fieldName: string, rawValue: ViewingFieldValue): GridCellFormatEvaluation {
    const rules = this.ConditionalFormatRules;
    if (rules.length === 0) return { Matched: false };
    const bounds = GridConditionalFormatEngine.ComputeFieldBounds(
      (this.records ?? []) as ViewingRecord[],
      rules
    );
    return GridConditionalFormatEngine.EvaluateCell(fieldName, rawValue, rules, bounds);
  }

  public GetColumnPinSide(fieldName: string): 'left' | 'right' | 'none' {
    const lower = fieldName.toLowerCase();
    if (this.PinnedLeftFields.some((f) => f.toLowerCase() === lower)) return 'left';
    if (this.PinnedRightFields.some((f) => f.toLowerCase() === lower)) return 'right';
    const stateCol = this.config.gridState?.columnSettings?.find((c) => c.Name.toLowerCase() === lower);
    if (stateCol?.pinned === 'left' || stateCol?.pinned === 'right') return stateCol.pinned;
    return 'none';
  }

  public SetColumnPin(fieldName: string, side: 'left' | 'right' | 'none'): void {
    const lower = fieldName.toLowerCase();
    const left = this.PinnedLeftFields.filter((f) => f.toLowerCase() !== lower);
    const right = this.PinnedRightFields.filter((f) => f.toLowerCase() !== lower);
    if (side === 'left') left.push(fieldName);
    if (side === 'right') right.push(fieldName);
    const updatedGridState = this.syncGridStateColumnPin(fieldName, side === 'none' ? null : side);
    this.config = {
      ...this.config,
      pinnedLeftFields: left,
      pinnedRightFields: right,
      ...(updatedGridState ? { gridState: updatedGridState } : {}),
    };
    this.configChanged.emit(this.config);
    this.cdr.markForCheck();
  }

  /** Syncs column pins initiated from the grid's right-click column header menu back into config. */
  public OnGridColumnPinChanged(event: GridColumnPinChangeEvent): void {
    const updatedGridState = this.syncGridStateColumnPin(event.FieldName, event.Pinned);
    this.config = {
      ...this.config,
      pinnedLeftFields: [...event.PinnedLeftFields],
      pinnedRightFields: [...event.PinnedRightFields],
      ...(updatedGridState ? { gridState: updatedGridState } : {}),
    };
    this.configChanged.emit(this.config);
    this.cdr.markForCheck();
  }

  private syncGridStateColumnPin(fieldName: string, pinned: 'left' | 'right' | null): ViewGridState | null {
    const settings = this.config.gridState?.columnSettings;
    if (!settings || settings.length === 0) {
      return null;
    }
    const lower = fieldName.toLowerCase();
    let touched = false;
    const nextSettings = settings.map((col) => {
      if (col.Name.toLowerCase() !== lower) return col;
      touched = true;
      return { ...col, pinned };
    });
    return touched ? { ...this.config.gridState, columnSettings: nextSettings } : null;
  }

  public CycleColumnSummaryOp(fieldName: string): void {
    const cycle: readonly GridColumnSummaryOp[] = ['sum', 'avg', 'count', 'min', 'max'];
    const currentSummaries = { ...this.EffectiveColumnSummaries };
    const curOp = currentSummaries[fieldName] ?? 'sum';
    const nextOp = cycle[(cycle.indexOf(curOp) + 1) % cycle.length];
    currentSummaries[fieldName] = nextOp;
    this.config = { ...this.config, columnSummaries: currentSummaries };
    this.configChanged.emit(this.config);
    this.cdr.markForCheck();
  }

  public GetFieldDisplayName(fieldName: string): string {
    const field = this.entity?.Fields.find((f) => f.Name.toLowerCase() === fieldName.toLowerCase());
    return field?.DisplayNameOrName ?? fieldName;
  }

  public UpdateQuickAddField(fieldName: string, value: unknown): void {
    if (this.getQuickAddDeniedFieldSet().has(fieldName.trim().toLowerCase())) {
      return;
    }
    this.QuickAddDraft = { ...this.QuickAddDraft, [fieldName]: value };
    if (this.QuickAddError) {
      this.QuickAddError = null;
    }
    this.cdr.markForCheck();
  }

  public async SubmitQuickAddRow(): Promise<boolean> {
    if (!this.entity || !this.CanQuickAddRecord || this.IsSavingQuickAdd) return false;

    const deniedFields = this.getQuickAddDeniedFieldSet();
    const payload: Record<string, unknown> = {};
    for (const field of this.QuickAddFields) {
      if (deniedFields.has(field.Name.trim().toLowerCase())) {
        continue;
      }
      const raw = this.QuickAddDraft[field.Name];
      const coerced = this.coerceQuickAddValue(field, raw);
      if (coerced !== undefined) {
        payload[field.Name] = coerced;
      } else if (!field.AllowsNull && !field.DefaultValue) {
        this.QuickAddError = `${this.GetQuickAddFieldLabel(field)} is required.`;
        this.cdr.markForCheck();
        return false;
      }
    }

    this.IsSavingQuickAdd = true;
    this.QuickAddError = null;
    this.cdr.markForCheck();
    try {
      const provider = this.ProviderToUse;
      const newObj = await provider.GetEntityObject(this.entity.Name, provider.CurrentUser);
      newObj.SetMany(payload, true);
      const saved = await newObj.Save();
      if (!saved) {
        this.QuickAddError = newObj.LatestResult?.CompleteMessage || 'Failed to create record.';
        return false;
      }
      this.hydrateQuickAddDefaults();
      this.dataRequest.emit(this.currentPageDataRequest());
      return true;
    } catch (err) {
      this.QuickAddError = err instanceof Error ? err.message : String(err);
      return false;
    } finally {
      this.IsSavingQuickAdd = false;
      this.cdr.markForCheck();
    }
  }

  private coerceQuickAddValue(field: EntityFieldInfo, raw: unknown): unknown {
    if (raw === undefined || raw === null) {
      return undefined;
    }
    switch (field.TSType) {
      case EntityFieldTSType.Boolean:
        return typeof raw === 'boolean' ? raw : raw === 'true' || raw === '1';
      case EntityFieldTSType.Number: {
        if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined;
        const s = String(raw).trim();
        if (!s) return undefined;
        const n = Number(s);
        return Number.isFinite(n) ? n : undefined;
      }
      case EntityFieldTSType.Date: {
        if (raw instanceof Date) return Number.isNaN(raw.getTime()) ? undefined : raw;
        const s = String(raw).trim();
        if (!s) return undefined;
        const dt = new Date(s);
        return Number.isNaN(dt.getTime()) ? undefined : dt;
      }
      default: {
        const s = String(raw).trim();
        return s.length > 0 ? s : undefined;
      }
    }
  }

  @HostListener('keydown', ['$event'])
  public OnHostKeydown(event: KeyboardEvent): void {
    if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'c') return;
    const tag = (event.target as HTMLElement | null)?.tagName?.toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
    if (this.selectedKeys.length === 0) return;
    event.preventDefault();
    this.CopySelectionAsTsv();
  }

  public CopySelectionAsTsv(): string {
    if (!this.entity) return '';
    const entity = this.entity;
    // Filter in display order, even if the user selected records in reverse.
    // One selected key costs less as a direct comparison on each row.
    let targetRecords = this.records;
    if (this.selectedKeys.length === 1) {
      const key = this.selectedKeys[0];
      targetRecords = this.records.filter(record => BuildPkString(record, entity) === key);
    } else if (this.selectedKeys.length > 1) {
      const selected = new Set(this.selectedKeys);
      targetRecords = this.records.filter(record => selected.has(BuildPkString(record, entity)));
    }
    const fields = this.AvailableGridFields.filter((f) => f.DefaultInView || f.IsNameField).map((f) => f.Name);
    const fieldNames = fields.length > 0 ? fields : this.AvailableGridFields.map((f) => f.Name);
    const tsv = GridConditionalFormatEngine.FormatRangeAsTsv(
      targetRecords as ViewingRecord[],
      fieldNames,
      true
    );
    this.LastCopiedTsv = tsv;
    this.TsvCopyFeedback = `Copied ${targetRecords.length}`;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(tsv);
    }
    this.cdr.markForCheck();
    return tsv;
  }

  /** @deprecated Use {@link OnSelectionChange}. */
  onSelectionChange(_selectedKeys: string[]): void {
    return this.OnSelectionChange(_selectedKeys);
  }

  /**
   * Foreign-key link click → {@link OpenRelatedRecordRequested} (NAVIGATION). Maps the grid's
   * {@link ForeignKeyClickEvent} (which carries the related entity + the FK value) onto the generic
   * {@link ViewRelatedRecordNavigation} the container forwards to the outer app for routing. The
   * related entity name is taken from the event when present, else resolved from the metadata by ID.
   */
  OnForeignKeyClick(event: ForeignKeyClickEvent): void {
    const entityName = event.relatedEntityName ?? this.resolveEntityNameById(event.relatedEntityId);
    if (!entityName) {
      return;
    }
    this.OpenRelatedRecordRequested.emit({ entityName, recordKey: event.recordId });
  }

  /** @deprecated Use {@link OnForeignKeyClick}. */
  onForeignKeyClick(event: ForeignKeyClickEvent): void {
    return this.OnForeignKeyClick(event);
  }

  /** New button → {@link createRecordRequested} (NAVIGATION) — opening the create form is routing. */
  OnNewButtonClick(): void {
    this.createRecordRequested.emit();
  }

  /** @deprecated Use {@link OnNewButtonClick}. */
  onNewButtonClick(): void {
    return this.OnNewButtonClick();
  }

  /**
   * Pager navigation → generic {@link dataRequest}. Maps the grid's {@link PageChangeEvent}
   * (`PageNumber` is already 1-based, `PageSize`) onto the generic `{ page, pageSize }` shape the
   * host honors against its own RunView.
   */
  OnPageChange(event: PageChangeEvent): void {
    this.dataRequest.emit({ page: event.PageNumber, pageSize: event.PageSize });
  }

  /** @deprecated Use {@link OnPageChange}. */
  onPageChange(event: PageChangeEvent): void {
    return this.OnPageChange(event);
  }

  // ================================================================
  // Self-contained: Refresh
  // ================================================================

  /**
   * Refresh button → re-emit {@link dataRequest} so the host reloads the current page. This is
   * generic container ↔ plug-in coordination (a data-access request), NOT a feature event surfaced
   * to the outer app.
   */
  OnRefreshButtonClick(): void {
    this.dataRequest.emit(this.currentPageDataRequest());
  }

  /** @deprecated Use {@link OnRefreshButtonClick}. */
  onRefreshButtonClick(): void {
    return this.OnRefreshButtonClick();
  }

  // ================================================================
  // Export: handled entirely by mj-entity-data-grid (its onExportClick opens its own export dialog
  // via ExportService). This wrapper intentionally does NOT host an export dialog — doing so produced
  // two stacked dialogs. Nothing to do here.
  // ================================================================

  // ================================================================
  // Self-contained: Add to List (hosts <mj-list-management-dialog>)
  // ================================================================

  /**
   * Add-to-list button → build a {@link ListManagementDialogConfig} from the entity + the records the
   * grid supplied, then open the Generic list-management dialog. The dialog persists membership
   * changes itself — nothing bubbles up. Mirrors the config construction the legacy host did in
   * `data-explorer-dashboard`'s `onAddToListRequested()`.
   */
  OnAddToListRequested(event: { entityInfo: EntityInfo; records: Record<string, unknown>[]; recordIds: string[] }): void {
    this.OpenListDialog(event.entityInfo ?? this.entity, event.records, false);
  }

  /** Keeps compact identifiers paired with their labels in source order. */
  public OpenListDialog(entity: EntityInfo | null, records: ViewingRecord[], projected: boolean): void {
    if (!entity || !records?.length) return;

    const recordIds = this.buildRawRecordIds(records, entity);
    if (recordIds.length === 0) return;

    const name = entity.NameField;
    const label = name && !name.IsBinaryFieldType && entity.IsFieldReadableByUser(name.Name, this.ProviderToUse?.CurrentUser)
      ? name.Name : null;
    // The built-in dialog only renders a name for single selections.
    const recordDisplayNames = projected && records.length > 1 ? undefined : records.map((record, index) => {
      if (label && record[label] != null) return String(record[label]);
      return projected ? recordIds[index] : BuildPkString(record, entity) || 'Unknown';
    });
    const recordCount = records.length;
    const dialogTitle = recordCount === 1 ? `Manage Lists for "${recordDisplayNames?.[0]}"` : `Add ${recordCount} Records to List`;

    this.listManagementConfig = {
      mode: 'manage',
      entityId: entity.ID,
      entityName: entity.Name,
      recordIds,
      recordDisplayNames,
      allowCreate: true,
      allowRemove: recordCount === 1,
      showMembership: recordCount === 1,
      dialogTitle,
    };
    this.showListManagementDialog = true;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnAddToListRequested}. */
  onAddToListRequested(event: { entityInfo: EntityInfo; records: Record<string, unknown>[]; recordIds: string[] }): void {
    return this.OnAddToListRequested(event);
  }

  /** List-management dialog completed (membership changes applied) → tear down state. */
  OnListManagementComplete(_result: ListManagementResult): void {
    this.showListManagementDialog = false;
    this.listManagementConfig = null;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnListManagementComplete}. */
  onListManagementComplete(_result: ListManagementResult): void {
    return this.OnListManagementComplete(_result);
  }

  /** List-management dialog cancelled → tear down state. */
  OnListManagementCancel(): void {
    this.showListManagementDialog = false;
    this.listManagementConfig = null;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnListManagementCancel}. */
  onListManagementCancel(): void {
    return this.OnListManagementCancel();
  }

  /**
   * Build the record-id strings used by list membership matching, in the compact form `MJ: List Details`
   * stores in `RecordID`: the bare value for a single-column primary key (whatever the column is called),
   * or the full `Field1|Value1||Field2|Value2` segment for a composite key. The entity is arbitrary, so the
   * key is built from all of its primary-key columns rather than assuming a single `ID`.
   */
  private buildRawRecordIds(records: Record<string, unknown>[], entity: EntityInfo): string[] {
    if (entity.PrimaryKeys.length === 0) {
      return [];
    }
    return records
      .map((record) => CompositeKey.FromEntityRecord(entity, record).ToCompactURLSegment())
      .filter((id) => id !== '');
  }

  // ================================================================
  // Self-contained: Delete (hosts <mj-ev-confirm-dialog> + MJ entity layer)
  // ================================================================

  /**
   * Delete button → stage the records and open the Generic confirm dialog. The actual delete happens
   * in {@link onDeleteConfirmed} after the user confirms — nothing bubbles up.
   */
  OnDeleteButtonClick(records: Record<string, unknown>[]): void {
    if (!records || records.length === 0) {
      return;
    }
    this.pendingDeleteRecords = records;
    const count = records.length;
    this.deleteConfirmMessage = count === 1 ? 'Are you sure you want to delete this record?' : `Are you sure you want to delete these ${count} records?`;
    this.showDeleteConfirm = true;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnDeleteButtonClick}. */
  onDeleteButtonClick(records: Record<string, unknown>[]): void {
    return this.OnDeleteButtonClick(records);
  }

  /**
   * Delete confirmed → delete each staged record through the MJ entity layer
   * (`ProviderToUse.GetEntityObject(name, compositeKey, user)` → `Delete`), checking the boolean
   * result and surfacing failures via {@link LogError}. After deletion, re-request the current page
   * so the host reloads. Self-contained — no feature event leaves the wrapper.
   */
  async OnDeleteConfirmed(): Promise<void> {
    this.showDeleteConfirm = false;
    const entity = this.entity;
    const records = this.pendingDeleteRecords;
    this.pendingDeleteRecords = [];

    if (!entity || records.length === 0) {
      return;
    }

    let anyDeleted = false;
    const provider = this.ProviderToUse;
    const user = provider.CurrentUser;

    for (const record of records) {
      const key = BuildCompositeKey(record, entity);
      try {
        // The (name, key, user) overload instantiates AND loads in one call (throws if it can't load).
        const obj = await provider.GetEntityObject(entity.Name, key, user);
        const deleted = await obj.Delete();
        if (deleted) {
          anyDeleted = true;
        } else {
          LogError(`Delete failed: ${obj.LatestResult?.CompleteMessage ?? 'unknown error'}`);
        }
      } catch (err) {
        LogError(`Delete failed for ${entity.Name} (${key.ToString()}): ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (anyDeleted) {
      // Re-request the current page so the host reloads the (now smaller) record set.
      this.dataRequest.emit(this.currentPageDataRequest());
    }
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnDeleteConfirmed}. */
  async onDeleteConfirmed(): Promise<void> {
    return this.OnDeleteConfirmed();
  }

  /** Delete cancelled → discard the staged records and close the confirm dialog. */
  OnDeleteCancelled(): void {
    this.showDeleteConfirm = false;
    this.pendingDeleteRecords = [];
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnDeleteCancelled}. */
  onDeleteCancelled(): void {
    return this.OnDeleteCancelled();
  }

  // ================================================================
  // Record merge
  // ================================================================

  /**
   * The in-flight merge, or null when the panel is closed. Holds everything the panel needs
   * plus the dependency preview, so the panel itself stays a pure presentation component.
   */
  protected mergeState: {
    Config: MergeConfig;
    Fields: FieldComparison[];
    IsMerging: boolean;
    DependencyNote: string | null;
    /** The entity and the two records' real keys — the Config only carries their serialized form. */
    Entity: EntityInfo;
    Keys: [CompositeKey, CompositeKey];
  } | null = null;

  /** A one-line status shown under the grid — why a merge was refused, or how one ended. */
  protected mergeNotice: string | null = null;

  /** Auto-dismiss timer for {@link mergeNotice}; cleared whenever the notice is replaced. */
  private mergeNoticeTimer: ReturnType<typeof setTimeout> | null = null;

  /**
   * How long a merge notice stays up before dismissing itself. The banner is fixed-position over
   * the whole application, so leaving it until the next merge pins it across navigation and every
   * other record the user visits afterwards.
   */
  private static readonly MERGE_NOTICE_TIMEOUT_MS = 8000;

  private readonly comparison = inject(RecordComparisonService);

  ngOnDestroy(): void {
    // The notice's auto-dismiss outlives the view otherwise, and fires detectChanges on a
    // destroyed component.
    if (this.mergeNoticeTimer) {
      clearTimeout(this.mergeNoticeTimer);
      this.mergeNoticeTimer = null;
    }
  }

  /** Dismiss the merge notice from its own close button. */
  OnDismissMergeNotice(): void {
    this.setMergeNotice(null);
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnDismissMergeNotice}. */
  onDismissMergeNotice(): void {
    return this.OnDismissMergeNotice();
  }

  /**
   * Set (or clear) the merge notice, replacing any pending auto-dismiss. Every write to
   * `mergeNotice` goes through here so a notice cannot outlive its timer or strand an old one.
   */
  private setMergeNotice(message: string | null): void {
    if (this.mergeNoticeTimer) {
      clearTimeout(this.mergeNoticeTimer);
      this.mergeNoticeTimer = null;
    }
    this.mergeNotice = message;
    if (message) {
      this.mergeNoticeTimer = setTimeout(() => {
        this.mergeNoticeTimer = null;
        this.mergeNotice = null;
        this.cdr.detectChanges();
      }, GridViewRendererComponent.MERGE_NOTICE_TIMEOUT_MS);
    }
  }

  /**
   * Show the Merge button only where merging can actually succeed: the entity opts in and the
   * user can both update the survivor and delete the loser.
   */
  protected get effectiveShowMergeButton(): boolean {
    const entity = this.entity;
    const user = this.ProviderToUse?.CurrentUser;
    if (!entity?.AllowRecordMerge || !user) return false;
    const permissions = entity.GetUserPermisions(user);
    return !!permissions && permissions.CanUpdate && permissions.CanDelete;
  }

  /** The record that will be deleted, named so the user sees the choice before confirming. */
  protected get mergeLoserLabel(): string {
    const config = this.mergeState?.Config;
    if (!config) return '';
    return config.SurvivorSide === 'left' ? config.RightLabel : config.LeftLabel;
  }

  /**
   * The grid asked to merge the selected rows. Compare them, preview what will move, and open
   * the panel — nothing is written until the user confirms.
   */
  async OnMergeRequested(event: { entityInfo: EntityInfo; records: Record<string, unknown>[] }): Promise<void> {
    this.setMergeNotice(null);
    try {
      await this.prepareMerge(event);
    } catch (err) {
      // A transport failure in any pre-flight query must not leave the user with nothing.
      this.setMergeNotice(`Could not prepare the merge: ${err instanceof Error ? err.message : String(err)}`);
      this.cdr.detectChanges();
    }
  }

  /** @deprecated Use {@link OnMergeRequested}. */
  async onMergeRequested(event: { entityInfo: EntityInfo; records: Record<string, unknown>[] }): Promise<void> {
    return this.OnMergeRequested(event);
  }

  /** The user chose which record survives; differing fields default to that record's values. */
  OnSurvivorChange(side: 'left' | 'right'): void {
    if (!this.mergeState || this.mergeState.IsMerging) return;
    this.mergeState.Config = { ...this.mergeState.Config, SurvivorSide: side };
    for (const field of this.mergeState.Fields) {
      if (!field.IsReadOnly) field.SelectedSide = side;
    }
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnSurvivorChange}. */
  onSurvivorChange(side: 'left' | 'right'): void {
    return this.OnSurvivorChange(side);
  }

  private async prepareMerge(event: { entityInfo: EntityInfo; records: Record<string, unknown>[] }): Promise<void> {
    const entity = event.entityInfo ?? this.entity;
    if (!entity) return;

    // The merge panel is two-sided by construction, so n > 2 has nowhere to render.
    if (event.records.length !== 2) {
      this.setMergeNotice('Select exactly two records to merge.');
      this.cdr.detectChanges();
      return;
    }

    // Composite-key safe: the grid renders arbitrary entities, so never assume one key column.
    const keys = event.records.map(r => CompositeKey.FromEntityRecord(entity, r)) as [CompositeKey, CompositeKey];
    if (keys.some(k => k.KeyValuePairs.length === 0 || k.KeyValuePairs.some(kv => kv.Value == null || kv.Value === ''))) {
      this.setMergeNotice('Could not read the primary key of the selected records.');
      this.cdr.detectChanges();
      return;
    }
    // The merge panel's config is string-keyed, so keys travel through it as compact segments.
    const [left, right] = keys.map(k => k.ToCompactURLSegment());

    // Subtype records: the merge re-points only the keys that target this entity, then the loser's
    // delete follows the shared key into the parent row, whose own references never moved.
    if (entity.ParentID) {
      this.setMergeNotice(`${entity.DisplayName} records extend a parent type; merging subtype records is not supported yet.`);
      this.cdr.detectChanges();
      return;
    }
    const childRows = await this.hasIsAChildRows(entity, keys);
    if (childRows === null) {
      this.setMergeNotice('Could not verify whether the selected records have subtype rows, so the merge was not started.');
      this.cdr.detectChanges();
      return;
    }
    if (childRows) {
      this.setMergeNotice(
        `${entity.DisplayName} records that another app extends (shared-key subtype rows) cannot be merged yet — ` +
        'the merge would collide on the shared key. Merge them from the extending app instead.',
      );
      this.cdr.detectChanges();
      return;
    }

    const result = await this.comparison.GetRecordComparison(
      {
        EntityName: entity.Name,
        Keys: keys.map(k => ({
          KeyValuePairs: k.KeyValuePairs.map(kv => ({ FieldName: kv.FieldName, Value: String(kv.Value) })),
        })),
      },
      this.ProviderToUse,
    );
    if (!result.Success || !result.Output) {
      this.setMergeNotice(result.ErrorMessage ?? 'Could not compare the selected records.');
      this.cdr.detectChanges();
      return;
    }

    this.mergeState = {
      Config: {
        EntityName: entity.Name,
        LeftRecordID: left,
        RightRecordID: right,
        SurvivorSide: 'left',
        LeftLabel: this.labelFor(event.records[0], entity, keys[0]),
        RightLabel: this.labelFor(event.records[1], entity, keys[1]),
      },
      Fields: result.Output.Fields.map(delta => ({
        FieldName: delta.FieldName,
        DisplayLabel: delta.DisplayName,
        LeftValue: delta.Cells[0]?.Value,
        RightValue: delta.Cells[1]?.Value,
        HasConflict: delta.Differs,
        SelectedSide: 'left' as const,
        // What the ORM will refuse to write — keys, AllowUpdateAPI = 0, timestamps. A field the
        // metadata does not know cannot be written either.
        IsReadOnly: entity.FieldByName(delta.FieldName)?.ReadOnly ?? true,
        DataType: 'string',
      })),
      IsMerging: false,
      DependencyNote: await this.describeDependencies(entity, keys),
      Entity: entity,
      Keys: keys,
    };
    this.cdr.detectChanges();
  }

  /** The user confirmed: merge, then reload the page so the loser disappears from the grid. */
  async OnMergeConfirmed(event: MergeConfirmedEvent): Promise<void> {
    if (!this.mergeState) return;
    this.mergeState.IsMerging = true;
    this.cdr.detectChanges();

    const survivorIsLeft = event.Config.SurvivorSide === 'left';
    const [leftKey, rightKey] = this.mergeState.Keys;
    const survivor = survivorIsLeft ? leftKey : rightKey;
    const loser = survivorIsLeft ? rightKey : leftKey;

    const request = new RecordMergeRequest();
    request.EntityName = event.Config.EntityName;
    request.SurvivingRecordCompositeKey = survivor;
    request.RecordsToMerge = [loser];
    request.FieldMap = this.buildFieldMap(event, survivorIsLeft);

    try {
      const result = await this.ProviderToUse.MergeRecords(request);
      this.mergeState = null;
      this.setMergeNotice(result.Success ? 'Records merged.' : `Merge failed: ${result.OverallStatus}`);
      if (result.Success) {
        this.dataRequest.emit(this.currentPageDataRequest());
      }
    } catch (err) {
      this.mergeState = null;
      this.setMergeNotice(`Merge failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnMergeConfirmed}. */
  async onMergeConfirmed(event: MergeConfirmedEvent): Promise<void> {
    return this.OnMergeConfirmed(event);
  }

  /** Merge cancelled → close the panel, write nothing. */
  OnMergeCancelled(): void {
    this.mergeState = null;
    this.cdr.detectChanges();
  }

  /** @deprecated Use {@link OnMergeCancelled}. */
  onMergeCancelled(): void {
    return this.OnMergeCancelled();
  }

  /**
   * Fields whose resolution has to travel, and only those: the survivor already holds the value
   * for any field resolved to its own side.
   *
   * The distinction that matters is "the user did not change this" versus "the user chose the
   * blank side". Both arrive as an absent value, so deciding from the value alone drops a real
   * resolution — the survivor silently keeps its old value on the one operation where someone is
   * reconciling two records field by field, and the loser is gone afterwards. So the skip is
   * decided from WHICH SIDE was chosen, and a chosen blank is written through as null.
   */
  private buildFieldMap(event: MergeConfirmedEvent, survivorIsLeft: boolean): { FieldName: string; Value: unknown }[] {
    const map: { FieldName: string; Value: unknown }[] = [];
    for (const field of event.ResolvedFields) {
      if (field.IsReadOnly || !field.HasConflict) continue;
      // Resolved to the survivor's own side — nothing to write, whatever the value is.
      if (field.SelectedSide !== 'custom' && (field.SelectedSide === 'left') === survivorIsLeft) continue;
      const chosen =
        field.SelectedSide === 'custom'
          ? field.CustomValue
          : (survivorIsLeft ? field.RightValue : field.LeftValue);
      // A chosen blank is a clear, not a no-op. Normalize undefined to null so the transport
      // carries an explicit value rather than an absent one.
      map.push({ FieldName: field.FieldName, Value: chosen === undefined ? null : chosen });
    }
    return map;
  }

  /**
   * True when any of these records has a row in an IS-A child entity, null when that could not be
   * determined (a child view the user cannot read answers `Success: false`, which must not pass
   * for "no rows"). `MergeRecords` has no subtype handling: the child rows share the parent's key,
   * so merging would collide. Refuse rather than half-merge.
   */
  private async hasIsAChildRows(entity: EntityInfo, keys: ReadonlyArray<CompositeKey>): Promise<boolean | null> {
    const children = entity.ChildEntities;
    if (children.length === 0) return false;

    // An IS-A child shares its parent's key SEMANTICALLY; nothing requires it to share the column
    // NAME. `CompositeKey.ToWhereClause()` emits the parent's names, so filtering a child view
    // with it fails wherever the names differ — and a failed probe refuses the merge, which would
    // disable merge for that entity permanently. Pair each key's values onto the child's own PK
    // columns instead, the way the platform's own child discovery does
    // (SQLServerDataProvider.BuildChildDiscoverySQL).
    const probes = children
      .map(child => ({ child, filter: this.buildChildKeyFilter(child, keys) }))
      .filter((probe): probe is { child: EntityInfo; filter: string } => probe.filter !== null);
    if (probes.length === 0) return false;

    const results = await RunView.FromMetadataProvider(this.ProviderToUse).RunViews(
      probes.map(({ child, filter }) => ({
        EntityName: child.Name,
        ExtraFilter: filter,
        Fields: child.PrimaryKeys.map(f => f.Name),
        ResultType: 'simple' as const,
        MaxRows: 1,
        SkipTotalRowCount: true,
      })),
    );
    if (results.some(r => !r.Success)) return null;
    return results.some(r => r.Results.length > 0);
  }

  /**
   * `(childPk = v1) OR (childPk = v2)` against one child entity, built from the parent's key
   * VALUES and the child's own key COLUMN NAMES, paired positionally because an IS-A child shares
   * its parent's key by design. Null when the child's key arity differs, which means it does not
   * share the key and cannot hold a subtype row for these records.
   */
  private buildChildKeyFilter(child: EntityInfo, keys: ReadonlyArray<CompositeKey>): string | null {
    const childPkFields = child.PrimaryKeys;
    if (childPkFields.length === 0 || keys.some(k => k.KeyValuePairs.length !== childPkFields.length)) {
      return null;
    }
    const clauses = keys.map(key =>
      childPkFields
        .map((field, i) => `[${field.Name}] = '${String(key.KeyValuePairs[i].Value ?? '').replace(/'/g, "''")}'`)
        .join(' AND '),
    );
    return clauses.map(c => `(${c})`).join(' OR ');
  }

  /**
   * How many linked records will move to the survivor — the thing users most want to know.
   *
   * Indexes `counts[0]` / `counts[1]` directly: `onMergeRequested` refuses anything other than
   * exactly two records before reaching here, and the merge panel's config is two-sided by
   * construction, so this is only ever called with a pair. Widen both together.
   */
  private async describeDependencies(entity: EntityInfo, keys: ReadonlyArray<CompositeKey>): Promise<string | null> {
    try {
      const counts = await Promise.all(
        keys.map(key => this.ProviderToUse.GetRecordDependencies(entity.Name, key)),
      );
      return `Linked records that would move to the survivor: ${counts[0].length} on the left, ${counts[1].length} on the right.`;
    } catch (err) {
      LogError(`Could not load merge dependencies for ${entity.Name}: ${err instanceof Error ? err.message : String(err)}`);
      return null;
    }
  }

  /** A human label for a row — its name field when it has one, else its key. */
  private labelFor(row: Record<string, unknown>, entity: EntityInfo, key: CompositeKey): string {
    const nameField = entity.NameField?.Name;
    const name = nameField ? String(row[nameField] ?? '') : '';
    return name || key.ToCompactURLSegment();
  }

  // ================================================================
  // Helpers
  // ================================================================

  /** Build a {@link ViewDataRequest} that re-requests the host's current page/pageSize, if known. */
  private currentPageDataRequest(): ViewDataRequest {
    const req: ViewDataRequest = {};
    if (this.page != null) {
      req.page = this.page;
    }
    const ps = this.config.pageSize ?? this.pageSize;
    if (ps != null) {
      req.pageSize = ps;
    }
    return req;
  }

  /**
   * Resolve an entity's name from its ID via the active provider's metadata. Used when a foreign-key
   * click event omits the related entity name and only carries its ID.
   */
  private resolveEntityNameById(entityId: string): string | null {
    if (!entityId) {
      return null;
    }
    const match = this.ProviderToUse.Entities.find((e) => UUIDsEqual(e.ID, entityId));
    return match ? match.Name : null;
  }
}

/**
 * Tree-shaking guard. Force-references this renderer so bundlers (ESBuild/Vite) don't drop the
 * component in builds that only mount it dynamically via the ClassFactory/descriptor. Mirrors the
 * Cards/Cluster renderers' load guards; the parent wires this into a barrel/module load path.
 */
export function LoadGridViewRenderer(): void {
  // no-op; presence prevents tree-shaking of this component
}
