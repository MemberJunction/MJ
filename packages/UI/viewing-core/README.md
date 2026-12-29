# @memberjunction/viewing-core

> **Layer `L2` (MJ-Aware Headless Viewing Runtime) + Layer `L3` (`./datasources` Source-Bound Data Sources)** — **Framework-agnostic TypeScript.**
>
> The brain connecting MemberJunction metadata (`EntityInfo`, `QueryInfo`, `UserViewEntity`, Field-Level Security, and `RunView` / `RunQuery`) to all **13+ display modalities**, **4-channel inbound-FK Master-Detail**, **Form Contribution driver contracts**, and the **Bidirectional View ↔ Query Interoperability Kernel**.

![View to Query Drilldown — People 360 expanded to live Membership Status Query with @PersonID provenance pill](../../../guides/assets/viewing-and-queries/master-detail-people360-query-tab.png)

---

## Architecture

```mermaid
flowchart LR
    DC["@memberjunction/display-core (L0)\n13 Engines · DisplayConfig · Events"]
    MJ["@memberjunction/core & core-entities\nEntityInfo · QueryInfo · RunView · RunQuery · FLS"]

    subgraph VC["@memberjunction/viewing-core"]
        SA["Schema Adapters (L2)\nEntitySchemaAdapter · QuerySchemaAdapter · RuntimeSchemaAdapter"]
        PLAN["Query Planning & Editing (L2)\nViewerQueryPlanner (Columnar + AfterKey) · FilterPillAdapter · GridEditSessionCore"]
        REL["Master-Detail & Contributions (L2)\nDiscoverInboundRelationships (1:N · Multi-FK · M:N · Polymorphic)\nBaseFormDetailContributionDriver"]
        INTEROP["View ↔ Query Interop Kernel (L2)\nAnalyzeDatasetGrain (G1a/G1b/G2/G3) · DiscoverDrilldownTargets\nCompileQueryBindings · CompileViewFilterBindings (PlatformSQL)"]
        DS["./datasources (L3)\nEntityViewDataSource · SavedQueryDataSource · RuntimeDataSource"]
    end

    DC --> VC
    MJ --> VC
    VC --> ANG["Angular L2A / L3A\nng-data-viewer · ng-entity-viewer · ng-query-viewer"]
    VC --> CS["ComponentSpec Runtime\nreact-runtime · ng-react · React Showcase"]
```

---

## Key Modules & Exports

| Area | Key Exports | What It Solves |
|---|---|---|
| **Schema Adapters** | `EntitySchemaAdapter`, `QuerySchemaAdapter`, `RuntimeSchemaAdapter`, `IMJDatasetSchema` | Normalizes Entities, Saved Queries, and ad-hoc runtime arrays into one FLS-aware dataset schema |
| **View ↔ Query Interoperability** | `AnalyzeDatasetGrain`, `DiscoverDrilldownTargets`, `CompileQueryBindings`, `CompileViewFilterBindings`, `ResolveAccessibleQueryDetailConfig`, `GetIncludeNonApprovedDrilldownQueries`, `SetIncludeNonApprovedDrilldownQueries` | Classifies any dataset into `G1a` / `G1b` / `G2` / `G3`, separates sort-invariant Row Identity (`pk` vs `qk:hash`) from Entity Anchors, discovers ranked Views/Queries/Form Panels, and compiles dual-dialect `PlatformSQL` (`sqlserver` + `postgresql`) & `RunQuery` parameters |
| **4-Channel Inbound FK Discovery** | `DiscoverInboundRelationships`, `ResolveSavedViewDetailConfig` | Discovers 1:N, M:N, Multi-FK OR (`BillToPersonID OR ShipToPersonID`), and Polymorphic (`EntityIDFieldName`) relationships + accessible Saved `MJ: User Views` across all 13 modalities |
| **Form Contributions Contract** | `BaseFormDetailContributionDriver`, `FORM_DETAIL_CONTRIBUTION_DRIVER_KEY` | Zero-cycle driver seam allowing Grid Master-Detail rows (in both Views and Queries!) to mount compiled `BaseFormPanel`s and metadata form widgets |
| **Performance & Query Planning** | `ViewerQueryPlanner`, `FilterPillAdapter`, `GridEditSessionCore`, `WorkspaceDraftState` | `WireFormat: 'columnar'`, renderer-scoped field narrowing, `AfterKey` keyset pagination, count-fingerprint memoization, and FLS-guarded inline/bulk editing |
| **L3 Data Sources (`./datasources`)** | `EntityViewDataSource`, `SavedQueryDataSource`, `RuntimeDataSource`, `IViewingDataSource` | Uniform source-bound execution layer over `RunView`, `RunQuery`, and in-memory data |

---

## Installation

```bash
pnpm add @memberjunction/viewing-core
```

---

## Quick Start: Grain Analysis, Drill-Down Discovery & Dual-Dialect Binding

```typescript
import {
  QuerySchemaAdapter,
  AnalyzeDatasetGrain,
  DiscoverDrilldownTargets,
  CompileViewFilterBindings,
} from '@memberjunction/viewing-core';
import { EntityViewDataSource, SavedQueryDataSource } from '@memberjunction/viewing-core/datasources';
import { QueryEngine } from '@memberjunction/core-entities';
import { Metadata } from '@memberjunction/core';

// 1. Adapt any QueryInfo or EntityInfo into IMJDatasetSchema
const query = QueryEngine.Instance.Queries.find(q => q.Name === 'Canonical Member Directory')!;
const schema = QuerySchemaAdapter.FromQuery(query, Metadata.Provider);

// 2. Classify row grain (G1a / G1b / G2 / G3) and extract Entity Anchors
const grain = AnalyzeDatasetGrain(schema, sampleRows);
// grain.Grain === 'G1b', grain.EntityAnchors => [{ EntityName: 'MJ_BizApps_Common: People', KeyField: 'PersonID', ... }]

// 3. Discover ranked Views, Parameterized Queries, and Form Contributions (enforcing UserCanRun & FLS)
const targets = await DiscoverDrilldownTargets({
  Schema: schema,
  SampleRows: sampleRows,
  Provider: Metadata.Provider,
  ContextUser: Metadata.Provider.CurrentUser,
});

// 4. Compile dual-dialect PlatformSQL ExtraFilter (SQL Server + PostgreSQL) for Row 1
const compiled = CompileViewFilterBindings({
  Bindings: targets.RecommendedViews[0].SuggestedBindings,
  Row: sampleRows[0],
  Schema: schema,
});
```

---

## Related Guides & Packages

- **[Queries, Query Builder & Bidirectional View ↔ Query Display Guide](../../../guides/QUERIES_AND_DISPLAY_GUIDE.md)** — Deep dive on Four-Grain analysis, Binding Provenance Lattice, and 4-Direction Interoperability
- **[User Views & Data Explorer Architecture Guide](../../../guides/USER_VIEWS_AND_DATA_EXPLORER_GUIDE.md)** — Full `L0 → L5` Viewing System & Master-Detail architecture
- **[Viewing Components & `ComponentSpec` API Guide](../../../guides/VIEWING_COMPONENTS_API_GUIDE.md)** — Complete API & TSX/JSX reference
- [`@memberjunction/display-core`](../display-core/README.md) — L0/L1 Pure Display Core
- [`@memberjunction/ng-data-viewer`](../../Angular/Generic/data-viewer/README.md) — L2A Angular `<mj-data-viewer>`
- [`@memberjunction/ng-entity-viewer`](../../Angular/Generic/entity-viewer/README.md) — L3A `<mj-entity-viewer>`
- [`@memberjunction/ng-query-viewer`](../../Angular/Generic/query-viewer/README.md) — L3A `<mj-query-viewer>`
