# `@memberjunction/display-core`

Pure **L0** display core for MemberJunction's 13 data visualization modalities — **zero MemberJunction runtime**, **zero framework**, and **zero DOM** dependencies.

## What's Inside

- **Events (`./events`)**: Re-exports `MJEventArgs` and `MJCancellableEventArgs` directly from `@memberjunction/ui-primitives-core/core` with preserved class identity.
- **Canonical Dataset Schema**: `IDatasetSchema`, `IDataFieldSchema`, `DataFieldSemanticRole`, `InferDatasetSchema`, `ResolveSmartDisplayDefaults`, `EvaluateDisplayAvailability`.
- **Persisted Display Configuration**: `IDisplayConfiguration`, `IUniversalDisplaySettings`, `IFieldDisplayOverride`, `IViewTypeConfigEntry`, and strict camelCase `*ViewConfigSpec` contracts for all 13 view types (`Grid`, `Cards`, `Kanban`, `Chart`, `Pivot`, `Timeline`, `Gantt`, `Calendar`, `Map`, `Cluster`, `TagCloud`, `Graph`, `Hierarchy`).
- **13 Pure Projection & Layout Engines**: Grid, Cards, Kanban, Chart (9 chart types), Pivot, Timeline, deterministic CPM **Gantt** (zero `dhtmlx-gantt`), Calendar, Map/Spatial, Cluster geometry, Tag Cloud, **Graph** (force/circular/hierarchy/grid + N-hop), and **Hierarchy** (top-down, left-to-right, compact radial + path search + cycle guard).
- **Design Tokens & Catalog (`./display-tokens.css`, `./catalog`)**: Pure `--mj-display-*` tokens and deterministic catalog + Gates G1–G7.

## Scripts

```bash
pnpm run build
pnpm test
pnpm run test:types
pnpm run catalog:generate
pnpm run gates:run
```
