# @memberjunction/viewing-core

Framework-agnostic L0 runtime (`"mjUILayer": "runtime"`) providing query planning, filter AST pill formatting, inline/bulk edit sessions, view-type metadata resolution, workspace draft/preference state, field formatting, and multi-view record projections for MemberJunction entity viewing components.

## Architecture

`@memberjunction/viewing-core` isolates pure TypeScript viewing logic from UI framework runtimes (Angular, React, Web Components). It depends exclusively on `@memberjunction/core`, `@memberjunction/core-entities`, and `@memberjunction/global`, with zero DOM, `@angular/*`, or `react` dependencies.

```mermaid
flowchart TB
    L0["@memberjunction/viewing-core (L0 Runtime)"]
    Core["@memberjunction/core · @memberjunction/core-entities · @memberjunction/global"]
    NgViewer["@memberjunction/ng-entity-viewer (L1/L2 Angular)"]
    Dashboards["@memberjunction/ng-dashboards · @memberjunction/ng-explorer-core · @memberjunction/ng-base-forms"]

    Core --> L0
    L0 --> NgViewer
    L0 --> Dashboards
    NgViewer --> Dashboards
```

## Installation

```bash
pnpm add @memberjunction/viewing-core
```

## Key Modules & APIs

| Module | Primary Exports | Purpose |
|---|---|---|
| Query Planning | `ViewerQueryPlanner` | Builds typed `RunViewParams` (`WireFormat: 'columnar'`, FLS `Fields` omission, PK-only `AfterKey` cursor vs `StartRow` fallback), two-path `ViewID` vs dynamic `Filter` AST routing, `CountFingerprint` total-row memoization, and `BuildAggregateParams(...)`. |
| Filter Pills & AST | `FilterPillAdapter`, `CollectListFilterIds`, `HasExtendedFilterNodes` | Converts structured `CompositeFilterDescriptor` trees (including relative dates, related-entity quantifiers, and list membership filters) into read-only pill badges while suppressing FLS-denied columns. |
| Inline & Bulk Editing | `GridEditSessionCore`, `BuildEntityFieldEditEligibilityCache`, `SaveInlineCellEdit`, `ExecuteBulkFieldEdit` | Per-session field editability cache combining entity metadata, RLS update checks, and FLS denied-field sets; optimistic-concurrency-aware inline cell saves; batched `TransactionGroup` bulk updates. |
| Workspace State & Prefs | `WorkspaceDraftState`, `ReadDataExplorerLayoutPrefs`, `WriteDataExplorerLayoutPrefsDebounced` | Immutable dirty tracking for draft filters, column layouts, sorts, aggregates, alternate base views, and view types; bounded layout/density preferences stored via `UserInfoEngine.Instance`. |
| View Type Registry | `ViewTypeRegistryCore`, `BaseViewTypeMetadataDescriptor` | `BaseEngine` singleton loading `MJ: View Types` metadata and pure row availability resolution (`ResolveAvailableRows`, `PrepareAvailabilityData`). |
| Multi-View Projections | `KanbanGroupingEngine`, `PivotAggregatorEngine`, `ChartSeriesEngine`, `CalendarPlacement` | Pure projections turning entity record sets into Kanban columns, pivot cross-tabulations, chart series/scatter datasets, and calendar grids with FLS protection and SQL `date` handling. |
| Formatting & Record Utils | `FieldFormatterCore`, `ColumnLayoutCore`, `CardTemplateEngine`, `HighlightUtil`, `PillColorUtil`, `BuildCompositeKey`, `ComputeFieldsList`, `AggregateField`, `ExportColumnTypeForSQLType` | Date-only-safe formatting, `ColumnFormat`/`ColumnTextStyle` conversion, importance-ranked column layouts, auto-generated card templates, wildcard search highlighting, and composite PK helpers. |

## Usage Examples

### Planning a Paginated Entity Query

```ts
import { ViewerQueryPlanner } from '@memberjunction/viewing-core';

const plan = ViewerQueryPlanner.Plan({
  EntityInfo: entity,
  User: currentUser,
  ViewEntity: activeView,
  Properties: hostViewProperties,
  DraftFilter: workspaceState.DraftFilter,
  HasDraftChanges: workspaceState.HasDraftChanges,
  SortState: { field: 'UpdatedAt', direction: 'desc' },
  MaxRows: 50,
  AfterKey: previousEndKey,
  PreviousCountFingerprint: lastFingerprint,
  PreviousTotalRowCount: cachedTotalRows,
});

const rowsResult = await rv.RunView(plan.DataParams);
```

### Converting Filter AST Nodes into Removable Pills

```ts
import { FilterPillAdapter, CollectListFilterIds } from '@memberjunction/viewing-core';

const listIds = CollectListFilterIds(filterAst);
const pills = FilterPillAdapter.ToPills(filterAst, {
  EntityInfo: entity,
  User: currentUser,
  ResolveListName: (id) => listNameLookup.get(id),
});

const updatedAst = FilterPillAdapter.RemovePill(filterAst, pills[0].Path);
```

### Checking Inline Edit Eligibility & Saving

```ts
import { GridEditSessionCore } from '@memberjunction/viewing-core';

const cache = GridEditSessionCore.BuildEligibilityCache(entity, currentUser);
const check = GridEditSessionCore.CanInlineEditField(cache, 'Status');
if (check.editable) {
  const result = await GridEditSessionCore.SaveInlineCellEdit({
    entityInfo: entity,
    user: currentUser,
    eligibilityCache: cache,
    rowSnapshot: row,
    fieldName: 'Status',
    newValue: 'Active',
    originalValue: row.Status,
  });
}
```

## Layering Invariants

- `"mjUILayer": "runtime"` — no DOM globals required for core execution, and zero `@angular/*` or `react` imports.
- Structured filters (`CompositeFilterDescriptor` / `CompositeFilter`) are passed as objects on `RunViewParams.Filter` without JSON serialization.
- Views declaring server-evaluated `Properties`, `CustomWhereClause`, or `SmartFilterEnabled` retain `ViewID` / `ViewEntity` alongside host `Properties`.
- User layout preferences persist exclusively through `UserInfoEngine.Instance`.

For the full end-to-end architecture across L0, Angular, `ComponentSpec`, and AI agent integration, see [`guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md).
