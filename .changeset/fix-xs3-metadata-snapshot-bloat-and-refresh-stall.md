---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
---

Exclude `ApplicationEntityInfo.EntityInfo` back-references from serialized metadata snapshots (resolving `.EntityInfo` lazily via `MetadataProviderFor`), cutting cached metadata payload size in half, and skip redundant synchronous RLS rollout validation and process-wide protected-query SQL scans across unchanged `GenericDatabaseProvider.Config()` refreshes and secondary provider instances.
