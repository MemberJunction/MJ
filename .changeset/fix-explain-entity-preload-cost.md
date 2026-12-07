---
"@memberjunction/core-entities": patch
"@memberjunction/integration-test-suite": patch
---

Restore `Preload` stored-edge caching on `MJ: Graph Edges` when governed solely by per-graph `Graph: Accessible Edges` RLS (verified via `CheckGraphPermission` and excluding API-key row filters), skip redundant `FilterNodesForUser` + `AuditLog` writes on `MJ: Graphs` when governed solely by `UI: Accessible Graphs`, batch `HasActiveCanonGraphs` probe queries into a single `RunViews` roundtrip, load `Preload` concepts and stored edges concurrently in `Subgraph`, skip `EnsureEntityIndexesLoaded` in `EntityMetadataEdgeProvider` when `References` edges are not requested, and pin metadata filter hashes + add real-DB RLS-vs-preload parity coverage (`IT211.W3A5`).
