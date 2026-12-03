---
'@memberjunction/core': patch
'@memberjunction/generic-database-provider': patch
'@memberjunction/sqlserver-dataprovider': patch
'@memberjunction/postgresql-dataprovider': patch
---

fix: a failed metadata dataset read no longer replaces loaded metadata with an empty set, and a member-change refresh waits for the ambient transaction (backport of MJ#4509)

`GetDatasetByName` treated a thrown data batch as an empty result: every uncached item reported Success with zero rows, the empty rows were written through to the cache, and for `MJ_Metadata` the provider installed a metadata cache with no entities, after which every `EntityByName` in the process failed until restart. A batch failure (a dropped connection, a request timeout) now fails the affected items and the dataset, carrying the error in `Status`, and caches nothing. `GetAllMetadata` additionally refuses an `Entities` item with no rows, keeping the metadata already loaded. The debounced refresh that runs after a write to a metadata-member entity now waits while the provider has a transaction open (`MetadataMemberRefreshMustWait`), re-arming its window for up to `MaxMetadataMemberRefreshWaits` windows (ten seconds by default) before it is dropped until the next member write, so it reads committed data instead of blocking on the transaction's locks or reading the pre-commit snapshot. Fixes MJ#4486.
