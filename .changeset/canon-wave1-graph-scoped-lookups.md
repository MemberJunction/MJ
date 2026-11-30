---
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/core-actions": minor
"@memberjunction/integration-test-suite": minor
---

Enforce strict graph-scoped concept lookups across `CanonGraphEngine`, `CanonGraphExpansionService`, `GraphFindPathServerOperation`, and CoreActions (`Get Graph Context`, `Find Graph Path`, `Get Entity Details`): zero Draft/Proposed/unreadable shadowing, fail-closed unknown/inactive/blank graph handling, and owning-graph seed expansion in `CanonContext`.

Decision D52 (no preferred graph):

- **Breaking (public method):** `CanonGraphEngine.ExplainConcept` now returns `ExplainConceptResult` (`Status: 'Matched' | 'Ambiguous' | 'NoMatch'`, `Explanation`, `Candidates`) instead of a single explanation or `null`. A name that matches in more than one visible graph, or several concepts in one graph, returns `Ambiguous` with every match, its graph, and its status; an exact concept ID still wins.
- With no graph named, `CanonGraphEngine.ResolveReadableActiveGraphs` centralizes the default scope to the active Canon graphs the caller can read (never preferring `MJ Canon` and never naming unnamed or unreadable graphs in `Get Graph Context`, `Find Graph Path`, `ExplainEntity`, or `Graph.FindPath`); the `GraphName` action and remote-operation descriptions no longer default to `MJ Canon`.
- `CanonGraphEngine.FindPathAcrossGraphs` resolves each named endpoint once across all readable graphs in scope and classifies once (consistent with `ResolveConcepts`), returning `AmbiguousEndpoint` with candidate `GraphName`, `GraphID`, and `Status` across both `Find Graph Path` and `Graph.FindPath`.
- `Graph.FindPath` fails closed with `GraphNotFound` on present-but-blank `GraphName`, and `Find Graph Path` / `Get Graph Context` ambiguity messages direct callers to pass the chosen candidate's `RecordID` or specify `GraphName`.
- CoreActions helper `ResolveRequestedGraphScope` (returns `{ Explicit, Names }`) replaces `ResolveRequestedGraphNames`; action and remote-op candidates include `GraphName`, `GraphID`, and `Status`.
- `Get Graph Context` records an ambiguity gap alert against the graph of its first candidate.
- IT199 checks cover the no-graph, multi-graph ambiguity, and candidate-ID retry paths.
- The graph readability gate behind every lookup by name fails closed: a provider that cannot run the row-level check (not a graph data provider), or metadata without `MJ: Graphs`, yields no readable graphs rather than every graph.
