---
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/core-actions": patch
"@memberjunction/content-pipeline": patch
"@memberjunction/search-engine": patch
"@memberjunction/ai-agents": patch
---

Add multi-tenant Canon extension seams:

- Export `GRAPH_PERMISSION_PROVIDER_KEY` and `GetGraphPermissionProvider()` in `@memberjunction/core-entities` and route all 16 `GraphPermissionProvider` instantiations across `MJCoreEntities`, `MJCoreEntitiesServer`, `CoreActions`, and `ContentPipeline` through `ClassFactory` so downstream multi-tenant layers (such as BCSaaS) can subclass and register entitlement-aware graph permission providers.
- Support opt-in dynamic multi-tenant graph narrowing (`ScopeConfig.graphIdDimension` and `ScopeConfig.tenantScopedGraphs` / `includeGlobalGraphs`) in `SearchEngine` and `GraphSearchProvider` with fail-closed defaults and strict intersection against governed `MJ: Search Scope Graphs` rows.
- Support optional `ExplicitCitedConceptIDs` in `RecordCitedCanonConcepts` (strictly intersected with `InjectedConcepts`) for hosts whose user-facing citation format forbids internal `[[MJ: Graph Concepts|ID|Name]]` wikilinks.
- Scope `RunCanonRetrospectiveProposals` context-item queries in SQL using batched `[GraphConceptID] IN (...)` clauses instead of scanning all tenants' `MJ: AI Agent Context Items` rows into memory.
