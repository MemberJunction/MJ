---
"@memberjunction/integration-engine": patch
---

Pass `IgnoreMaxRows: true` on per-connection catalog reads (`CatalogScope`, `CatalogWriter`, `CompanyIntegrationCatalogStore`) so wide catalogs (>1,000 objects/fields) are not truncated by `UserViewMaxRows`, and add deterministic primary-key tie-breaking (`DefaultPkNameRank`) in `PickKeyFromStats` so equal-cardinality columns prefer `<objectName>id` / `id` over volatile, timestamp, or lookup columns.
