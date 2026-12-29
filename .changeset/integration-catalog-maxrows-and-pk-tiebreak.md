---
"@memberjunction/integration-engine": patch
"@memberjunction/server": patch
---

Read the full per-connection catalog and choose a stable primary key during discovery.

- Catalog reads (`CatalogScope`, `CatalogWriter`, `CompanyIntegrationCatalogStore`), the entity-map load of a sync, and the catalog reads of `IntegrationDeleteConnection` pass `IgnoreMaxRows: true`, so a connection with more than 1,000 objects, fields, or entity maps is not cut off by `UserViewMaxRows`.
- `PickKeyFromStats` and the soft key pick order columns of equal distinct count by name (`DefaultPkNameRank`): the object's own `<objectName>id`, then a source `ID`/`Id`/`id`/`uuid`/`guid`/`pk` in any letter case, then other id-suffixed columns. The name never overrides the distinct count, and the order does not depend on column order or host locale.
- The content-hash `ID` that the REST connector adds to a record without a key is marked, so discovery uses it as the key only when no source column qualifies and never as a parent key.
- A key that discovery names replaces an earlier discovered key instead of joining it in a composite key.
- Connectors can override `DiscoveryPkOptions` to supply their own key-pick options.
