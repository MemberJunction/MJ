# @memberjunction/ng-entity-viewer

> **Layer `L3A` (Angular Entity Viewing Workspace, Saved `MJ: User Views`, "Just Ask" AI Bar & Unified View Studio)** — **Zero Explorer routing dependencies. Orchestrates all 13+ display modalities via `@memberjunction/ng-data-viewer` (`L2A`), declarative Grid Master-Detail (Form Contributions, Saved Views & Queries), Pivot Conditional Formatting, `@memberjunction/geo-maps` Choropleth/Heatmap, and FLS-safe "Just Ask" filtering.**

![People 360 — Tabbed Master-Detail with 0px-aligned tree-branch rail, 7 dressed-up tab icons, and live Membership Status Query tab](../../../../guides/assets/viewing-and-queries/master-detail-people360-query-tab.png)

## Overview

`@memberjunction/ng-entity-viewer` (`L3A`) is the complete Angular workspace layer for MemberJunction's `MJ: User Views`. It delegates all **13+ display modalities** (Grid, Cards, Kanban, Chart, Pivot, Split Timeline, Pure MJ Gantt, Calendar, Map, Cluster, Tag Cloud, Graph, and Hierarchy) through the source-agnostic `L2A` [`@memberjunction/ng-data-viewer`](../data-viewer/README.md) built over [`@memberjunction/display-core`](../../../UI/display-core/README.md) (`L0`/`L1`) and [`@memberjunction/viewing-core`](../../../UI/viewing-core/README.md) (`L2`/`L3`).

### Key Highlights (`L0 → L5` Unified Display Stack)

- **13+ Persisted Display Modalities:** Switch seamlessly between Grid, Cards, Kanban, 9-type Chart Studio (with Dual-Axis Combo, Scatter OLS & color-matched multi-tab drill-down), Pivot Studio (with **L0–L5 declarative color scales, per-column data bars, value ranges & medal icons**), Centered Split Timeline, Pure MJ Gantt (CPM/WBS), Calendar, Spatial Map (`@memberjunction/geo-maps` Choropleth & Canvas Heatmap), Cluster, Tag Cloud, Graph, and Hierarchy.
- **Declarative Grid Master-Detail Superpowers:** Clean default grid headers (per-column client filters OFF by default), `0px`-aligned collapsible tree-branch gutter rail, 4-channel inbound-FK discovery (`1:N`, `Multi-FK OR`, `M:N`, `Polymorphic`), **any Saved `MJ: User View` rendered inline across all 13 modalities**, live **Form Contributions** (`BaseFormDetailContributionDriver`), **View → Query drill-downs**, 3-tier relational nesting, and 3-level recursive `ParentID` self-hierarchies.
- **FLS-Safe "Just Ask" AI Bar (`<mj-ai-filter-bar>`) & Visual Filter Pills (`<mj-filter-pill-bar>`):** Filter, sort, and switch display types in plain English with server-enforced FLS redaction and transparent removable filter pills.
- **Hybrid Semantic + Keyword View & Query Picker (`<mj-view-query-picker>`), Granular Sharing (`<mj-view-sharing-panel>`), and Recycle Bin (`<mj-recycle-bin>`).**

![Multi-FK Saved Combo Chart Inside a Grid Row — Order Revenue Saved Chart inline inside People 360](../../../../guides/assets/viewing-and-queries/master-detail-saved-combo-chart.png)

![Just Ask on Order Headers — "orders over 500 sorted by total descending" returning 393 records](../../../../guides/assets/viewing-and-queries/just-ask-orders-over-500.png)

For the complete end-to-end architecture and visual walkthrough, see **[`guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](../../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** and **[`guides/QUERIES_AND_DISPLAY_GUIDE.md`](../../../../guides/QUERIES_AND_DISPLAY_GUIDE.md)**.

Within `<mj-view-workspace>`, `<mj-filter-pill-bar>` renders structured filter pills (including list membership chips resolved via `MJ: Lists` and `UserCanEdit`-gated `Save` / `Save as New` / `Discard` actions), `<mj-ai-filter-bar>` provides ephemeral natural-language Smart Filter previews via `PreviewSmartFilter` without mutating saved views, and `<mj-filter-builder-dialog>` hosts `<mj-filter-builder>` inside an `<mj-dialog>` modal. Both draft Rule-Builder overrides (`OverrideFilterState`) and ephemeral SQL previews (`OverrideWhereClause`) propagate cleanly into `EntityViewerComponent` and aggregate footer queries (`ViewerQueryPlanner.BuildAggregateParams`).

```mermaid
flowchart TD
    subgraph Composite["EntityViewerComponent"]
        TOGGLE[View Mode Toggle] --> GRID[Grid View]
        TOGGLE --> CARDS[Card View]
        TOGGLE --> TIMELINE[Timeline View]
    end

    subgraph Grid["EntityDataGridComponent"]
        TB[Configurable Toolbar] --> AG[AG Grid]
        AG --> INF[Infinite Scroll]
        AG --> SEL[Selection Modes]
        AG --> STATE[State Persistence]
        AG --> EVENTS[Before/After Events]
    end

    subgraph Data["Data Sources"]
        RV[RunView Params] --> Grid
        PRE[Pre-loaded Data] --> Grid
        ENT[Entity Name + Filter] --> Grid
    end

    GRID --> Grid

    style Composite fill:#2d6a9f,stroke:#1a4971,color:#fff
    style Grid fill:#7c5295,stroke:#563a6b,color:#fff
    style Data fill:#2d8659,stroke:#1a5c3a,color:#fff
```

## Installation

```bash
npm install @memberjunction/ng-entity-viewer ag-grid-angular ag-grid-community
```

## Usage

### Import the Module

```typescript
import { EntityViewerModule } from '@memberjunction/ng-entity-viewer';

@NgModule({
  imports: [EntityViewerModule]
})
export class MyModule { }
```

### Composite Viewer

The composite viewer (`<mj-entity-viewer>`) and view workspace (`<mj-view-workspace>`) dynamically mount registered view types from `MJ: View Types` via `AngularViewTypeHostRegistry` and `ViewTypeEngine`:

- **Grid (`GridViewType`)** — AG Grid-backed tabular viewer with `GetRequiredFields` wire payload narrowing via `ComputeFieldsList`.
- **Cards (`CardsViewType`)** — Responsive card grid with configurable card sizes and custom templates.
- **Timeline (`TimelineViewType`)** & **Calendar (`CalendarViewType`)** — Chronological event streams and day/week/month calendars.
- **Map (`MapViewType`)** — Interactive geospatial marker and choropleth explorer.
- **Kanban (`KanbanViewType`)** — Drag-and-drop workflow columns backed by `KanbanGroupingEngine` and `@memberjunction/ng-kanban`, persisting column transitions through FLS-checked `SaveInlineCellEdit` with automatic rollback on permission or save denial.
- **Chart (`ChartViewType`)** — Interactive bar, line, area, pie, donut, and scatter charts backed by `ChartSeriesEngine` and `@memberjunction/ng-charts` with semantic `--mj-viz-*` palette tokens and segment click drilldown.
- **Pivot (`PivotViewType`)** — Cross-tabulation matrix backed by `PivotAggregatorEngine` with row/column subtotals, grand totals, FLS field omission notices, and cell click drilldown.

### Sharing, Categories & Query Planning

- **Granular Resource Sharing (`mj-view-sharing-panel`)**: Safely guards `<mj-resource-permissions>` until a User View record has been persisted, stages pre-save grants in memory (`ApplyStagedGrants`), offers one-click `'UI'` Role sharing, and synchronizes `IsShared = true` whenever approved permission grants exist.
- **User View Categories**: `ViewSelectorComponent` groups saved views by `MJ: User View Categories`, and `ViewConfigPanelComponent` / `ViewWorkspaceComponent` persist `CategoryID` alongside view state.
- **Alternate Base Views**: `ViewWorkspaceComponent` surfaces an inline base-view source switcher when `Entity.AlternateBaseViews.filter(v => v.IsUsable)` contains registered alternate base views.
- **Wire Query Planning (`viewer-query-planner.util.ts`)**: `EntityViewerComponent` plans loads through `@memberjunction/viewing-core`'s `ViewerQueryPlanner`, emitting columnar payloads (`WireFormat: 'columnar'`), renderer-narrowed `Fields` (`IViewRenderer.GetRequiredFields`), strictly gated single-PK `AfterKey` keyset seeks (falling back cleanly to `StartRow` offsets for non-PK sorts and composite PKs), and count-fingerprint memoization (`SkipTotalRowCount: true`) to avoid redundant `count_only` queries during sequential paging.

```html
<mj-entity-viewer
  [entity]="selectedEntity"
  [viewEntity]="myUserView"
  [showGridToolbar]="true"
  [gridToolbarConfig]="toolbarConfig"
  [gridSelectionMode]="'multiple'"
  (recordSelected)="onRecordSelected($event)"
  (recordOpened)="onRecordOpened($event)"
  (addRequested)="onAddNew()"
  (exportRequested)="onExport($event)">
</mj-entity-viewer>
```

### Standalone Data Grid

```html
<mj-entity-data-grid
  [entityName]="'Contacts'"
  [extraFilter]="'Status = \'Active\''"
  [showToolbar]="true"
  [toolbarConfig]="myToolbarConfig"
  [selectionMode]="'multiple'"
  [PaginationMode]="'infinite'"
  [PageSize]="100"
  (afterRowClick)="onRowClick($event)"
  (afterRowDoubleClick)="onRowDoubleClick($event)"
  (newButtonClick)="onAddNew()"
  (exportButtonClick)="onExport()">
</mj-entity-data-grid>
```

### Cancelable Events

```typescript
onBeforeRowSelect(event: BeforeRowSelectEventArgs) {
  // Prevent selecting locked records
  if (event.row.Get('Status') === 'Locked') {
    event.cancel = true;
    event.cancelReason = 'Cannot select locked records';
  }
}
```

## API Reference

### EntityDataGridComponent (`mj-entity-data-grid`)

AG Grid-based data grid with rich event system and configurable toolbar.

#### Data Source Inputs

| Input | Type | Default | Description |
|-------|------|---------|-------------|
| `Params` | `RunViewParams` | - | Primary data source (stored views + dynamic views) |
| `entityName` | `string` | - | Entity name for dynamic views |
| `extraFilter` | `string` | - | Additional WHERE clause filter |
| `searchString` | `string` | - | User search string |
| `orderBy` | `string` | - | ORDER BY clause |
| `maxRows` | `number` | `0` | Max rows to fetch (0 = no limit) |
| `data` | `BaseEntity[]` | - | Pre-loaded data (bypasses RunView) |
| `AllowLoad` | `boolean` | `true` | Enable/disable data loading |
| `AutoRefreshOnParamsChange` | `boolean` | `true` | Auto-refresh when Params changes |

#### Pagination Inputs

| Input | Type | Default | Description |
|-------|------|---------|-------------|
| `PaginationMode` | `'client' \| 'infinite'` | `'client'` | Pagination strategy |
| `PageSize` | `number` | `100` | Rows per page (infinite mode) |
| `CacheBlockSize` | `number` | `100` | Cache block size (infinite mode) |
| `MaxBlocksInCache` | `number` | `10` | Max cached blocks |

#### Display Inputs

| Input | Type | Default | Description |
|-------|------|---------|-------------|
| `showToolbar` | `boolean` | `true` | Show the toolbar |
| `toolbarConfig` | `GridToolbarConfig` | - | Toolbar configuration |
| `selectionMode` | `'none' \| 'single' \| 'multiple' \| 'checkbox'` | `'single'` | Row selection mode |
| `height` | `number \| 'auto' \| 'fit-content'` | `'auto'` | Grid height |
| `gridState` | `ViewGridStateConfig` | - | Column/sort state from User View |
| `allowSorting` | `boolean` | `true` | Enable column sorting |
| `allowColumnReorder` | `boolean` | `true` | Enable column reordering |
| `allowColumnResize` | `boolean` | `true` | Enable column resizing |
| `serverSideSorting` | `boolean` | `true` | Sort triggers server reload |

#### Before/After Events

The grid uses a cancelable event pattern. Before events can be canceled by setting `event.cancel = true`.

**Row Selection Events:**

| Event | Args Type | Description |
|-------|-----------|-------------|
| `beforeRowSelect` | `BeforeRowSelectEventArgs` | Before row is selected |
| `afterRowSelect` | `AfterRowSelectEventArgs` | After row is selected |
| `beforeRowDeselect` | `BeforeRowDeselectEventArgs` | Before row is deselected |
| `afterRowDeselect` | `AfterRowDeselectEventArgs` | After row is deselected |

**Row Click Events:**

| Event | Args Type | Description |
|-------|-----------|-------------|
| `beforeRowClick` | `BeforeRowClickEventArgs` | Before row click processes |
| `afterRowClick` | `AfterRowClickEventArgs` | After row click |
| `beforeRowDoubleClick` | `BeforeRowDoubleClickEventArgs` | Before double-click |
| `afterRowDoubleClick` | `AfterRowDoubleClickEventArgs` | After double-click |

**Data Events:**

| Event | Args Type | Description |
|-------|-----------|-------------|
| `beforeDataLoad` | `BeforeDataLoadEventArgs` | Before data loads |
| `afterDataLoad` | `AfterDataLoadEventArgs` | After data loads |
| `beforeDataRefresh` | `BeforeDataRefreshEventArgs` | Before refresh |
| `afterDataRefresh` | `AfterDataRefreshEventArgs` | After refresh |

**Sorting/Column Events:**

| Event | Args Type | Description |
|-------|-----------|-------------|
| `beforeSort` | `BeforeSortEventArgs` | Before sort changes |
| `afterSort` | `AfterSortEventArgs` | After sort changes |
| `beforeColumnReorder` | `BeforeColumnReorderEventArgs` | Before column move |
| `afterColumnReorder` | `AfterColumnReorderEventArgs` | After column move |
| `gridStateChanged` | `GridStateChangedEvent` | Column state changed |

**Toolbar Button Events:**

| Event | Args Type | Description |
|-------|-----------|-------------|
| `NewButtonClick` | `void` | Add/New button clicked |
| `RefreshButtonClick` | `void` | Refresh button clicked |
| `DeleteButtonClick` | `Record<string, unknown>[]` | Delete button clicked |
| `ExportButtonClick` | `void` | Export button clicked |
| `CompareButtonClick` | `Record<string, unknown>[]` | Compare button clicked |
| `MergeButtonClick` | `Record<string, unknown>[]` | Merge button clicked (emitted only with two or more rows selected) |
| `AddToListButtonClick` | `Record<string, unknown>[]` | Add to List clicked |
| `DuplicateSearchButtonClick` | `Record<string, unknown>[]` | Find Duplicates clicked |
| `MergeRecordsRequested` | `{ entityInfo: EntityInfo; records: Record<string, unknown>[] }` | Emitted with `MergeButtonClick`; handle it to show a merge UI |
| `DuplicateSearchRequested` | `{ entityInfo: EntityInfo; records: Record<string, unknown>[] }` | Emitted with `DuplicateSearchButtonClick` |

#### Merging records from the grid

`mj-entity-data-grid` only raises the merge request; it has no merge UI of its own. Its **Merge**
button appears when `ShowMergeButton` is `true` and is enabled with two or more rows selected.

The grid **view type** (`GridViewRendererComponent`, used by `mj-entity-viewer`) handles the request
itself: it shows **Merge** only when the entity has `AllowRecordMerge = true` and the user can both
update and delete its records, requires exactly two selected rows, refuses IS-A subtype records, loads
the field comparison from the server (`RecordComparison.Compare`), and opens
[`mj-record-merge-panel`](../record-merge/README.md) in a dialog where the user picks which record to
keep and which values survive. On confirm it calls `MergeRecords` on its provider.

The **Find Duplicates** button (`ShowDuplicateSearchButton`) only emits `DuplicateSearchRequested`;
nothing in MJ handles it yet. See the
[Duplicate Management Guide](../../../../guides/DUPLICATE_MANAGEMENT_GUIDE.md) for detection and
merging end to end.

### GridToolbarConfig

Configure toolbar buttons and behavior:

```typescript
const toolbarConfig: GridToolbarConfig = {
  showSearch: true,
  searchPlaceholder: 'Search records...',
  searchDebounce: 300,
  showRefresh: true,
  showAdd: true,
  showDelete: true,
  showExport: true,
  showColumnChooser: true,
  showFilterToggle: false,
  exportFormats: ['excel', 'csv', 'json'],
  showRowCount: true,
  showSelectionCount: true,
  position: 'top',
  customButtons: [
    {
      id: 'myButton',
      text: 'My Action',
      icon: 'fa-solid fa-star',
      tooltip: 'Do something custom',
      position: 'right',
      onClick: () => console.log('Clicked!')
    }
  ]
};
```

### EntityViewerComponent (`mj-entity-viewer`)

Composite component combining grid, cards, and timeline views.

#### Inputs

| Input | Type | Default | Description |
|-------|------|---------|-------------|
| `entity` | `EntityInfo` | - | Entity metadata |
| `records` | `BaseEntity[]` | - | Pre-loaded records |
| `viewEntity` | `UserViewEntityExtended` | - | User View for filtering/sorting |
| `viewMode` | `'grid' \| 'cards' \| 'timeline'` | `'grid'` | Current view mode |
| `filterText` | `string` | - | Filter text |
| `sortState` | `SortState` | - | Sort state |
| `gridState` | `ViewGridStateConfig` | - | Grid column state |
| `showGridToolbar` | `boolean` | `true` | Show grid toolbar |
| `gridToolbarConfig` | `GridToolbarConfig` | - | Toolbar configuration |
| `gridSelectionMode` | `GridSelectionMode` | `'single'` | Selection mode |

#### Outputs

| Output | Event Type | Description |
|--------|------------|-------------|
| `recordSelected` | `RecordSelectedEvent` | Record clicked |
| `recordOpened` | `RecordOpenedEvent` | Record double-clicked |
| `dataLoaded` | `DataLoadedEvent` | Data finished loading |
| `viewModeChange` | `EntityViewMode` | View mode changed |
| `filterTextChange` | `string` | Filter text changed |
| `sortChanged` | `SortChangedEvent` | Sort changed |
| `gridStateChanged` | `GridStateChangedEvent` | Grid state changed |
| `addRequested` | `void` | Add button clicked |
| `deleteRequested` | `{ records }` | Delete button clicked |
| `refreshRequested` | `void` | Refresh button clicked |
| `exportRequested` | `{ format }` | Export button clicked |

### RecycleBinComponent (`mj-recycle-bin`) and RecycleBinChipComponent (`mj-recycle-bin-chip`)

Slide-in panel that lists hard-deleted records for a single entity and lets a user with `Delete` permission re-create any of them from its historical RecordChange snapshot. The accompanying chip component is a tiny composite that renders a count-badge button and hosts the panel — drop it into any toolbar in three lines.

#### When to use

The chip is **already embedded** in `EntityViewerComponent` and `EntityDataGridComponent` — both expose a `[ShowRecycleBin]` input (default `true`) that you can flip off if you don't want the chip. Use the standalone components only when building a custom entity viewer.

#### Permission model

The chip and panel are gated on `entity.UserPermissions.CanDelete`. Rationale: there is no native "undelete" permission in MemberJunction, but if a user has the higher-trust permission to *delete* records of an entity, restoring deleted ones is well within scope. The actual re-create action additionally requires `CanCreate`; without it the Restore button on each card disables with a tooltip.

The chip auto-hides when:
- `EntityName` is null/empty
- The entity has `TrackRecordChanges = false`
- The user lacks `CanDelete` permission
- The deleted-record count is zero

#### Soft vs hard deletes

This component only surfaces *hard*-deleted records. Soft-deletes (`IsDeleted` flags, `Status='Inactive'`, etc.) leave the record visible in normal entity views, so the standard Record Changes panel + restore preview already handles them — no Recycle Bin needed.

#### Cancelable Before/After events

Every meaningful action emits a paired `before*` / `after*` event. The `before*` event carries `cancel: boolean` so consumers can intercept — useful for custom approval workflows, audit logging, or to take over the actual restore execution.

```typescript
onBeforeRecordRestore(e: BeforeRecordRestoreEventArgs) {
  if (!hasComplianceApproval(e.entry)) {
    e.cancel = true;
    e.cancelReason = 'Awaiting compliance approval';
  }
}
```

#### `RecycleBinChipComponent` Inputs

| Input | Type | Default | Description |
|-------|------|---------|-------------|
| `EntityName` | `string \| null` | `null` | Entity whose deleted records will be listed. Chip hides when null. |
| `ContextUser` | `UserInfo \| null` | `null` | Optional context user. Falls back to `Metadata.Provider.CurrentUser`. |

#### `RecycleBinChipComponent` / `RecycleBinComponent` Outputs

| Output | Args Type | Cancelable | Description |
|--------|-----------|------------|-------------|
| `BeforeRecycleBinOpen` | `BeforeRecycleBinOpenEventArgs` | ✓ | Fires before the deleted-record query runs. |
| `AfterRecycleBinOpen` | `AfterRecycleBinOpenEventArgs` | | Fires after the query completes; carries `deletedRecordCount`. |
| `BeforeRecordRestore` | `BeforeRecordRestoreEventArgs` | ✓ | Fires when the user clicks Restore on a card, before the preview opens. |
| `AfterRecordRestore` | `AfterRecordRestoreEventArgs` | | Fires after the user closes the preview; carries `success`. |
| `BeforeRestoreCommit` | `BeforeRestoreCommitEventArgs` | ✓ | Fires after the user confirms in the preview but before the insert runs. |
| `AfterRestoreCommit` | `AfterRestoreCommitEventArgs` | | Fires after the insert; carries `success`, `newRecordID`, `errorMessage`. |

#### `RecycleBinComponent` Inputs (when used directly)

| Input | Type | Default | Description |
|-------|------|---------|-------------|
| `Visible` | `boolean` | `false` | Controls panel visibility. Setting true triggers a load. |
| `EntityName` | `string \| null` | `null` | **Required.** The entity whose deleted records to list. |
| `ContextUser` | `UserInfo \| null` | `null` | Optional context user. |
| `MaxRecords` | `number` | `200` | Max number of cards to load. |

#### Embedded chip control

`EntityViewerComponent` and `EntityDataGridComponent` both expose:

| Input | Type | Default | Description |
|-------|------|---------|-------------|
| `ShowRecycleBin` | `boolean` | `true` | Renders the Recycle Bin chip in the toolbar/header. Auto-hides when entity isn't a candidate (no tracking / no permission / no deleted records). |

```html
<!-- Composite viewer with the chip turned off -->
<mj-entity-viewer
  [entity]="selectedEntity"
  [ShowRecycleBin]="false">
</mj-entity-viewer>

<!-- Standalone data grid with explicit chip event handling -->
<mj-entity-data-grid
  [entityName]="'Customers'"
  [ShowRecycleBin]="true">
</mj-entity-data-grid>
```

---

### EntityCardsComponent (`mj-entity-cards`)

Card-based view with auto-generated layout.

```html
<mj-entity-cards
  [entity]="selectedEntity"
  [records]="records"
  [filterText]="searchFilter"
  (recordSelected)="onSelected($event)"
  (recordOpened)="onOpened($event)">
</mj-entity-cards>
```

### PillComponent (`mj-pill`)

Semantic color pill for categorical values. Colors are auto-detected based on value:

| Color | Values |
|-------|--------|
| success (green) | active, approved, complete, success |
| warning (yellow) | pending, in progress, draft, waiting |
| danger (red) | failed, error, rejected, cancelled |
| info (blue) | new, info, created, open |
| neutral (gray) | default |

```html
<mj-pill [value]="record.Status"></mj-pill>
```

## Advanced Usage

### Infinite Scroll Pagination

```html
<mj-entity-data-grid
  [entityName]="'Contacts'"
  [PaginationMode]="'infinite'"
  [PageSize]="100"
  [CacheBlockSize]="100"
  [MaxBlocksInCache]="10">
</mj-entity-data-grid>
```

### State Persistence with User Views

```html
<mj-entity-data-grid
  [Params]="{ ViewID: myUserView.ID }"
  [AutoPersistState]="true"
  [StatePersistDebounce]="5000">
</mj-entity-data-grid>
```

## Unified View Studio (`mj-view-config-panel`) & Alternate Base View Integration

`ViewConfigPanelComponent` (`mj-view-config-panel`) is the full-screen **Unified View Studio** used by `mj-view-workspace` and `mj-entity-viewer` when creating or configuring a User View or customizing a user's `(Default)` layout.

### Progressive Disclosure: Regular Mode vs. Advanced Mode

- **Direct Entry Flow**: Clicking **+ Create New View** or **Configure View** opens the full-screen Unified View Studio directly (with explicit **Personal Default Layout** vs. **Save as Named View** intent switching when starting from `(Default)`), eliminating intermediate creation popups.
- **Regular Mode (`Advanced Mode: OFF`)**: Provides a clean, guided experience across all five tabs:
  - **Columns**: Focused active-columns list with on-demand **Add Columns** and **Column Inspector** drawers (hiding `__mj_*` system audit columns by default).
  - **Filters**: AI **Smart Filter** (natural-language prompt) and visual **Rule Builder** (`<mj-filter-builder>`).
  - **Sorting**: Multi-level sort pipeline with searchable field pickers and intuitive direction cards.
  - **Aggregates**: Two-card workbench (**Summary Cards** + **Column Totals**) with an integrated right-side **Slide-In Drawer** (`mj-aggregate-setup-dialog`).
  - **Display**: Visual choice cards for **Grid**, **Cards**, and **Timeline** layout preferences.
- **Advanced Mode (`Advanced Mode: ON`, persisted per user via `UserInfoEngine`)**: Unlocks power-user and data-engineering controls across all tabs:
  - **Data Source (Base View vs. Alternate SQL View)**: Lets view authors pin an entity's governed **Alternate Base View** (`DisplayState.alternateBaseView`) or keep the canonical `BaseView`, with live badge and SQL view metadata.
  - **SQL WHERE Clause Mode**: Third filter mode using `<mj-code-editor Language="sql">` that previews the generated SQL `WHERE` clause from Smart Filter or Rule Builder in read-only mode, with an explicit one-way **Override SQL WHERE Clause** toggle for custom hand-authored SQL.
  - **Custom SQL Aggregates, SQL Type Badges & System Audit Columns**: Exposes custom SQL aggregate expressions, SQL data-type pills (`nvarchar`, `datetimeoffset`, `bit`, etc.), `__mj_*` system columns, conditional formatting rules, and the bottom **Live Workbench** summary dock.

### Why Custom Rich Searchable Dropdowns & Choice Cards Are Used Instead of `<mj-combobox>` / `<mj-dropdown>`

Standard `<mj-combobox>` and `<mj-dropdown>` components render single-line text items. In the Unified View Studio (`Sorting` field picker, `Data Source` Alternate Base View picker, `Aggregates` drawer, and `Display` mode selectors), users need multi-line option cards that surface:
- Human-readable metadata descriptions (`EntityField.Description` and `EntityAlternateBaseView.Description`)
- SQL data-type pills and physical view names in Advanced Mode
- `__mj_*` system-field indicators
- Automatic viewport-aware flip-up positioning (`dropUp`) inside scrollable containers

Accordingly, these pickers intentionally use purpose-built custom searchable dropdowns (`role="listbox"` / `role="option"`) and visual choice cards (`role="radiogroup"` / `role="radio"`) with full keyboard navigation (`ArrowDown`/`ArrowUp`/`Enter`/`Escape` containment) rather than generic single-line comboboxes.

### Workspace Layout, Density, Inline Editing & Bulk Operations

- **`ViewWorkspaceComponent` (`<mj-view-workspace>`)**: Hosts `<mj-entity-viewer>` alongside an integrated record inspector drawer inside an accessible `<mj-split-pane>`, persists grid density (`compact` / `comfortable` / `spacious`) and drawer width via `UserInfoEngine.Instance` (`mj.dataExplorer.layout.v1`), exposes a `[workspaceActions]` toolbar content slot plus optional `ShowSaveAsListButton` / `ShowNewInStandardFormButton` actions, and resolves `BaseRecordDrawerDriver` via `MJGlobal.Instance.ClassFactory` with fallback to `<mj-entity-record-detail-panel>`.
- **FLS-Gated Inline Editing (`grid-edit-session.util.ts`)**: Precomputes `entityInfo.GetDeniedReadFields(user)` and `entityInfo.GetDeniedUpdateFields(user)` once per `(EntityInfo, UserInfo)` session, blocks PK/encrypted/virtual/auto-increment/read-only/FLS-denied fields, persists via `LoadFromData` -> `GetFieldByName` -> `Save()`, and surfaces optimistic `ConcurrencyConflict` rollback with one-click row reload recovery.
- **Grid Cell & Header Context Menu (`<mj-grid-context-menu>`)**: Provides WAI-ARIA `menu` actions for cell quick-filter, exclude, copy, FLS-gated inline edit, and open record, as well as column header sort, pin left/right/unpin, auto-size, and hide column.
- **Foreign Key Cell Editor (`<mj-grid-fk-cell-editor>`)**: Provider-scoped `RunView` lookup editor (`MaxRows: 20`) supporting keyboard navigation and nullable clearing.
- **Bulk Selection Bar & Dialog (`<mj-grid-bulk-action-bar>`, `<mj-grid-bulk-edit-dialog>`)**: Multi-select floating action bar and atomic `TransactionGroup` bulk editor (chunked up to `MAX_BULK_EDIT_RECORDS = 100` records per transaction group).

## Type Exports

```typescript
// Types
import {
  GridToolbarConfig,
  GridToolbarButton,
  GridSelectionMode,
  GridColumnConfig,
  ViewGridStateConfig,
  DataGridSortState,
  RecordSelectedEvent,
  RecordOpenedEvent
} from '@memberjunction/ng-entity-viewer';

// Event Args
import {
  BeforeRowSelectEventArgs,
  AfterRowSelectEventArgs,
  BeforeRowClickEventArgs,
  AfterRowClickEventArgs,
  BeforeDataLoadEventArgs,
  AfterDataLoadEventArgs,
  AfterSortEventArgs
} from '@memberjunction/ng-entity-viewer';

// Recycle Bin
import {
  RecycleBinComponent,
  RecycleBinChipComponent,
  RecycleBinEntry,
  BeforeRecycleBinOpenEventArgs,
  AfterRecycleBinOpenEventArgs,
  BeforeRecordRestoreEventArgs,
  AfterRecordRestoreEventArgs,
  BeforeRestoreCommitEventArgs,
  AfterRestoreCommitEventArgs
} from '@memberjunction/ng-entity-viewer';
```

## Dependencies

### Runtime Dependencies

| Package | Description |
|---------|-------------|
| `@memberjunction/core` | Core framework |
| `@memberjunction/core-entities` | Entity type definitions |
| `@memberjunction/global` | Global utilities |
| `@memberjunction/viewing-core` | Framework-agnostic L0 runtime (query planning, filter pills, edit sessions, projections, formatting) |
| `@memberjunction/export-engine` | Data export engine |
| `@memberjunction/ng-shared-generic` | Shared generic components |
| `@memberjunction/ng-timeline` | Timeline view component |
| `@memberjunction/ng-filter-builder` | Filter builder component |
| `@memberjunction/ng-export-service` | Export service and dialog |
| `@memberjunction/ng-charts` | Interactive SVG chart primitives (Bar, Area/Line, Donut/Pie) |
| `@memberjunction/ng-kanban` | Generic drag-and-drop Kanban board component |
| `@memberjunction/ng-resource-permissions` | Role and user resource permission editor |
| `@memberjunction/ng-record-changes` | Reusable restore preview panel for the Recycle Bin |
| `@memberjunction/ng-ui-components` | Provides `mj-slide-panel` for the Recycle Bin slide-in |

### Peer Dependencies

- `@angular/common` ^21.x
- `@angular/core` ^21.x
- `@angular/forms` ^21.x
- `@angular/animations` ^21.x
- `ag-grid-angular` ^35.x
- `ag-grid-community` ^35.x

## Build

```bash
cd packages/Angular/Generic/entity-viewer
npm run build
```

## License

Business Source License 1.1 — see [LICENSE](../../../../LICENSE) for details.

## Related Guides & Packages

- **[User Views & Data Explorer Architecture Guide](../../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** — Full `L0 → L5` Viewing System, 13+ modalities & Master-Detail showcase
- **[Queries, Query Builder & Bidirectional View ↔ Query Display Guide](../../../../guides/QUERIES_AND_DISPLAY_GUIDE.md)** — View ↔ Query drill-downs & Saved Query display states
- **[Viewing Components & `ComponentSpec` API Guide](../../../../guides/VIEWING_COMPONENTS_API_GUIDE.md)** — Complete L0–L3 API & TSX/JSX recipes
- **[Data Explorer Guide](../../../../guides/DATA_EXPLORER_GUIDE.md)** — Operational Command Studio walkthrough
- **[Filter Builder & Evaluation](../../../../guides/FILTER_BUILDER_AND_EVALUATION.md)** & **[Keyset Pagination Guide](../../../../guides/KEYSET_PAGINATION_GUIDE.md)**
- [`@memberjunction/ng-data-viewer`](../data-viewer/README.md) — L2A source-agnostic `<mj-data-viewer>` & `<mj-master-detail-prop-sheet>`
- [`@memberjunction/ng-query-viewer`](../query-viewer/README.md) — L3A Stored Query sibling package
- [`@memberjunction/viewing-core`](../../../UI/viewing-core/README.md) — L2/L3 headless viewing & interoperability runtime
- [`@memberjunction/display-core`](../../../UI/display-core/README.md) — L0/L1 pure display engines & Vanilla DOM controllers
