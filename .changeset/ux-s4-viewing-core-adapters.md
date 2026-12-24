---
"@memberjunction/core": patch
"@memberjunction/display-core": patch
"@memberjunction/viewing-core": patch
---

Re-wire `@memberjunction/viewing-core` onto `@memberjunction/display-core` (L0) with `"mjUILayer": "L2"` and per-subpath `"mjUILayerExports"` (`"." -> L2`, `"./datasources" -> L3`). Add `IMJDatasetSchema` with `EntitySchemaAdapter`, `QuerySchemaAdapter` (including `MJ: Query Fields` lineage, polymorphic FK, currency/date/value-list inheritance, FLS denial masking, and `RunQueryResult.Fields` fallback), and `RuntimeSchemaAdapter`. Add `IViewingDataSource<TRow>` implementations (`EntityViewDataSource`, `SavedQueryDataSource`, `RuntimeDataSource`), upgrade `ViewTypeRegistryCore` to evaluate all 13 built-in view types dynamically (including `Gantt`, `Graph`, and `Hierarchy`), and add optional `RunQueryResultFieldMetadata` / `RunQueryResult.Fields` to `@memberjunction/core`. Also fix three edge-case bugs uncovered in `@memberjunction/display-core` (`SanitizePreviewSvg` unclosed `<` skip, `TagCloudEngine.BuildFromTaggedItems` honoring `link.Weight`, `ChartSeriesEngine` malformed runtime config guards, and `PivotAggregatorEngine.FormatValue` `WeakMap` formatter cache).
