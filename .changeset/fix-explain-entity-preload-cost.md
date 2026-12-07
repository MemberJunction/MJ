---
"@memberjunction/core-entities": patch
"@memberjunction/integration-test-suite": patch
---

Restore `Preload` stored-edge caching on `MJ: Graph Edges` when governed solely by per-graph `Graph: Accessible Edges` RLS (verified via `CheckGraphPermission` and excluding API-key row filters), skip redundant `FilterNodesForUser` + `MJ: Graphs` `Visibility Evaluation` audit-row writes when principals are exempt from RLS on `MJ: Graphs` (without an API-key row filter) or `MJ: Graphs` is governed solely by `UI: Accessible Graphs` and no `AuditCollector` is passed (callers passing `AuditCollector` still take the audited path), batch `HasActiveCanonGraphs` probe queries into a single `RunViews` roundtrip, load `Preload` concepts and stored edges concurrently in `Subgraph`, skip `EnsureEntityIndexesLoaded` in `EntityMetadataEdgeProvider` when `References` edges are not requested, and pin metadata filter hashes + add real-DB RLS-vs-preload parity coverage (`IT211.W3A5`).
