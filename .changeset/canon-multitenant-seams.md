---
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/core-actions": patch
"@memberjunction/content-pipeline": patch
"@memberjunction/search-engine": patch
"@memberjunction/ai-agents": patch
---

Add multi-tenant Canon extension seams:

- Export `GRAPH_PERMISSION_PROVIDER_KEY`, `GetGraphPermissionProvider()`, and `HasCustomGraphPermissionProvider()` in `@memberjunction/core-entities`, route all 16 `GraphPermissionProvider` instantiations across `MJCoreEntities`, `MJCoreEntitiesServer`, `CoreActions`, and `ContentPipeline` through `ClassFactory`, and bypass the 3 stock RLS-equivalence fast-paths in `GraphEngine` and `CanonGraphEngine` whenever a custom `GraphPermissionProvider` is registered so host `PreRunView` security hooks always run.
- Export all 5 stock Graph Read-RLS filter ID constants (`UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID`, `UI_ACCESSIBLE_GRAPH_LINKS_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_CONCEPTS_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID`, `GRAPH_ACCESSIBLE_CONTRADICTION_SWEEP_VERDICTS_RLS_FILTER_ID`) and `GRAPH_SUBSUMED_READ_RLS_FILTER_IDS` in `@memberjunction/core-entities` for downstream `AttachServerSecurityPredicate(..., { SubsumesRoleFilter: true })` hooks.
- Support opt-in dynamic multi-tenant graph narrowing (`ScopeConfig.graphIdDimension` and `ScopeConfig.tenantScopedGraphs` / `includeGlobalGraphs`) in `SearchEngine` and `GraphSearchProvider` with fail-closed defaults and strict intersection against governed `MJ: Search Scope Graphs` rows.
- Support optional `ExplicitCitedConceptIDs` in `RecordCitedCanonConcepts` (strictly intersected with `InjectedConcepts`) for hosts whose user-facing citation format forbids internal `[[MJ: Graph Concepts|ID|Name]]` wikilinks.
- Scope `RunCanonRetrospectiveProposals` and `CanonScorecard` (`LoadGraphContextItemMetrics`) context-item queries in SQL using deduplicated 200-ID batched `[GraphConceptID] IN (...)` `RunViews` calls instead of unbatched or full-table scans.
