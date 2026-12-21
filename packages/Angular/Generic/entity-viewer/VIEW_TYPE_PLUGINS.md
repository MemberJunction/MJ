# Entity Viewer — View-Type Plug-in Architecture

`mj-entity-viewer` renders a set of entity records and lets the user switch between **view types** —
Grid, Cards, Timeline, Map, Calendar, **Kanban**, **Chart**, **Pivot**, **Cluster**, **Tag Cloud**, and anything a third party contributes. View types are a
**plug-in system**: a view type is a class registered with MemberJunction's `ClassFactory` plus a row
in the `MJ: View Types` metadata table. The host discovers them at runtime via `ViewTypeRegistryCore`
(`@memberjunction/viewing-core`) and `ViewTypeEngine` / `AngularViewTypeHostRegistry`, asks each whether it's
available for the current entity, renders a switcher, and mounts the selected one.

This document explains the architecture and shows **how to add your own view type with zero changes to
the host**. For the broader end-to-end User Views & Data Explorer stack, see
[`guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md`](../../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md).

---

## 1. The moving parts

| Piece | Where | Responsibility |
|---|---|---|
| **`IViewTypeDescriptor`** | `view-types/view-type.contracts.ts` | Metadata (name/icon) + availability predicate + the components to mount. |
| **`IViewRenderer`** | `view-types/view-type.contracts.ts` | The contract a renderer component honors so the host can feed it data + listen for events uniformly (including optional `GetRequiredFields` and `SavedViewID`). |
| **`IViewPropSheet`** | `view-types/view-type.contracts.ts` | The contract a configuration prop-sheet honors. |
| **`BaseViewTypeDescriptor`** | `view-types/view-type.contracts.ts` | Abstract base; subclasses carry `@RegisterClass(BaseViewTypeDescriptor, '<DriverClass>')`. |
| **`ViewTypeEngine` / `AngularViewTypeHostRegistry`** | `view-types/view-type.engine.ts` | Loads `MJ: View Types` rows, resolves descriptors via `ViewTypeRegistryCore` and ClassFactory, returns the ones available for an entity. |
| **`MJ: View Types`** | metadata (`metadata/view-types/.view-types.json`) | One row per view type: `Name`, `DisplayName`, `DriverClass`, `PropertySheetDriverClass`, `Icon`, `Sequence`, `IsActive`. |
| **The host** | `entity-viewer/entity-viewer.component.*` | Renders the switcher, mounts the active renderer dynamically, persists the selection. |

### How a view type is resolved (runtime)

```
MJ: View Types row ──DriverClass──▶ ClassFactory.CreateInstance(BaseViewTypeDescriptor, DriverClass)
        │                                          │
        │                                          ▼
        │                              descriptor.IsAvailableFor(entity)?  ──no──▶ hidden from switcher
        │                                          │ yes
        ▼                                          ▼
   switcher entry  ◀───────────────  available view type (icon + label + descriptor)
```

The DriverClass string is the single source of truth that links the **metadata row** to the
**registered class**. `'ClusterViewType'` in the metadata row's `DriverClass` column must match
`@RegisterClass(BaseViewTypeDescriptor, 'ClusterViewType')` on the descriptor class.

---

## 2. Dynamic Pluggable Rendering Path

Every view type — including **Grid**, **Cards**, **Timeline**, **Map**, **Calendar**, **Kanban**, **Chart**, **Pivot**, **Cluster**, **Tag Cloud**, and third-party types — renders through the unified **dynamic-mount path**: the host calls `ViewContainerRef.createComponent(descriptor.RendererComponent)`, binds the `IViewRenderer` inputs via `setInput` (including `SavedViewID`, `provider`, pagination state, and `config`), optionally asks `GetRequiredFields(entity, config)` to narrow wire payload fields via `ViewerQueryPlanner`, and subscribes to its outputs. **This is the extension point — a new view type needs no host changes.** It appears in the switcher and mounts automatically as soon as its descriptor is registered and its `MJ: View Types` row exists.

> The switcher renders as an **icon strip** while there are few view types and collapses to a compact
> **dropdown** (showing the active type's icon + label) once there are more than five, to save space.

---

## 3. The contracts

### `IViewTypeDescriptor`

```typescript
export interface IViewTypeDescriptor {
  readonly Name: string;                 // == MJ: View Types.DriverClass, e.g. "ClusterViewType"
  readonly DisplayName: string;          // switcher label, e.g. "Cluster"
  readonly Icon: string;                 // Font Awesome class, e.g. "fa-solid fa-diagram-project"
  readonly RendererComponent: Type<unknown>;     // the component the host mounts
  readonly PropSheetComponent?: Type<unknown>;   // optional config component
  IsAvailableFor(entity: EntityInfo, provider?: IMetadataProvider): boolean;
  EnsureAvailabilityData?(provider?: IMetadataProvider): Promise<void>;  // optional async preload
}
```

`IsAvailableFor` is **synchronous**. If your availability depends on data (e.g. "does this entity have
vectors?"), load it in `EnsureAvailabilityData` — the host awaits that once before computing
availability, so the predicate can read from a now-populated cache.

### `IViewRenderer`

The host binds these inputs (by these exact names, via `setInput`) and subscribes to these
outputs:

```typescript
export interface IViewRenderer<TConfig = unknown> {
  entity: EntityInfo | null;
  records: Record<string, unknown>[];
  selectedRecordId: string | null;
  filterText: string | null;
  config: TConfig;
  provider?: IMetadataProvider | null;
  SavedViewID?: string | null;
  GetRequiredFields?(entity: EntityInfo, config: TConfig): string[] | null;
  recordSelected: EventEmitter<unknown>;
  recordOpened: EventEmitter<unknown>;
  configChanged: EventEmitter<TConfig>;
}
```

### `IViewPropSheet`

```typescript
export interface IViewPropSheet<TConfig = unknown> {
  entity: EntityInfo | null;
  config: TConfig;
  configChange: EventEmitter<TConfig>;
}
```

---

## 4. Configuration & persistence

- The **active** view type is persisted on **`UserView.ViewTypeID`** (the source of truth; supersedes
  the legacy `DisplayState.defaultMode`).
- **Per-view-type config** is persisted in **`UserView.DisplayState.viewTypeConfigs`** — an array of
  `{ viewTypeId, config }` keyed by the `MJ: View Types` row ID, so each type keeps its own settings in
  parallel (switching Map↔Timeline↔Kanban↔Chart and back preserves each one's config).
- The host treats `config` **opaquely** (`Record<string, unknown>`). Each plug-in owns the shape of its
  own config and parses it with its own typed interface (e.g. `ClusterViewConfig`, `KanbanViewConfig`, `ChartViewConfig`, `PivotViewConfig`). The host emits
  `viewTypeConfigChange` when a renderer/prop-sheet mutates config; the host app persists it.

---

## 5. How to add a new view type (worked example)

Suppose you want a custom **Status Board** view type for entities that have a status field.

### Step 1 — Renderer component (implements `IViewRenderer`)

```typescript
@Component({ standalone: false, selector: 'my-status-board-renderer', template: `...` })
export class StatusBoardRendererComponent implements IViewRenderer<Record<string, unknown>> {
  @Input() entity: EntityInfo | null = null;
  @Input() records: Record<string, unknown>[] = [];
  @Input() selectedRecordId: string | null = null;
  @Input() filterText: string | null = null;
  @Input() config: Record<string, unknown> = {};

  @Output() recordSelected = new EventEmitter<unknown>();
  @Output() recordOpened = new EventEmitter<unknown>();
  @Output() configChanged = new EventEmitter<Record<string, unknown>>();

  // ...group `records` into columns by the status field, render lanes, emit on click...
}
```

### Step 2 — (optional) Prop-sheet component (implements `IViewPropSheet`)

```typescript
@Component({ standalone: false, selector: 'my-status-board-prop-sheet', template: `...` })
export class StatusBoardPropSheetComponent implements IViewPropSheet<Record<string, unknown>> {
  @Input() entity: EntityInfo | null = null;
  @Input() config: Record<string, unknown> = {};
  @Output() configChange = new EventEmitter<Record<string, unknown>>();
  // ...let the user pick which field is the "status" column...
}
```

### Step 3 — Descriptor (registered with the ClassFactory)

```typescript
@RegisterClass(BaseViewTypeDescriptor, 'StatusBoardViewType')
export class StatusBoardViewType extends BaseViewTypeDescriptor {
  readonly Name = 'StatusBoardViewType';
  readonly DisplayName = 'Status Board';
  readonly Icon = 'fa-solid fa-table-columns';
  readonly RendererComponent: Type<unknown> = StatusBoardRendererComponent;
  override readonly PropSheetComponent: Type<unknown> = StatusBoardPropSheetComponent;

  override IsAvailableFor(entity: EntityInfo): boolean {
    return entity.Fields.some(f => f.Name.toLowerCase() === 'status');
  }
}

export function LoadStatusBoardViewType(): void { /* tree-shaking guard */ }
```

Declare the two components in your module, and call `LoadStatusBoardViewType()` (matching `LoadViewTypeDescriptors()` in `view-types/index.ts`) so the `@RegisterClass` side effect survives bundling.

### Step 4 — Seed the `MJ: View Types` metadata row

Add to `metadata/view-types/.view-types.json` (then `mj sync push`):

```json
{
  "fields": {
    "Name": "StatusBoard",
    "DisplayName": "Status Board",
    "DriverClass": "StatusBoardViewType",
    "PropertySheetDriverClass": "StatusBoardViewType",
    "Icon": "fa-solid fa-table-columns",
    "Sequence": 100,
    "IsActive": 1,
    "SupportsConfiguration": 1
  }
}
```

That's it. The view type now appears in the switcher for any entity with a `status` field — **no
changes to `mj-entity-viewer`.**

---

## 6. Reference implementations

- **L0-Backed Built-In Plug-Ins (`@memberjunction/ng-entity-viewer` + `@memberjunction/viewing-core`)**: `GridViewType`, `CardsViewType`, `TimelineViewType`, `MapViewType`, `CalendarViewType`, `KanbanViewType` (`KanbanGroupingEngine`), `ChartViewType` (`ChartSeriesEngine`), and `PivotViewType` (`PivotAggregatorEngine`).
- **External Package Plug-In (`@memberjunction/ng-clustering`)**:
  - `view-type/cluster-view-type.ts` — the descriptor.
  - `view-type/cluster-view-renderer.component.ts` — `IViewRenderer` wrapper over `mj-cluster-scatter` that runs the shared `ClusteringService` pipeline.
  - `view-type/cluster-view-prop-sheet.component.ts` — `IViewPropSheet` for algorithm / K / 2D-3D / color-by / record cap / AI naming.
  - `view-type/entity-document-availability.engine.ts` — a `BaseEngine` cache of active `MJ: Entity Documents`; `IsAvailableFor` returns true only for entities that have vectors, and `EnsureAvailabilityData` preloads it.
