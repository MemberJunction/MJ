---
"@memberjunction/core-entities": patch
"@memberjunction/integration-test-suite": patch
---

Apply graph-permission equivalence for `Preload` stored-edge caching on `MJ: Graph Edges` (when governed solely by per-graph `Graph: Accessible Edges` or RLS-exempt without API-key row filters, verified via `CheckGraphPermission`) and in `CanonGraphEngine.FilterReadableGraphs` (applying the identical per-graph `Read` rule directly instead of running `FilterNodesForUser` + `MJ: Graphs` `Visibility Evaluation` audit-row writes a second time when covered by `UI: Accessible Graphs` / RLS exemption without an `AuditCollector` or API-key row filter, falling back to the full `FilterNodesForUser` path otherwise), batch `HasActiveCanonGraphs` probe queries into a single `RunViews` roundtrip, load `Preload` concepts and stored edges concurrently in `Subgraph`, omit unused `EnsureEntityIndexesLoaded` in `EntityMetadataEdgeProvider` when `References` edges are not requested, and pin metadata filter hashes + add real-DB RLS-vs-graph-permission equivalence coverage (`IT211.W3A5`).
