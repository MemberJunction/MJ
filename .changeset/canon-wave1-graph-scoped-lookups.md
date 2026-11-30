---
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/core-actions": patch
"@memberjunction/integration-test-suite": patch
---

Enforce strict graph-scoped concept lookups across `CanonGraphEngine`, `CanonGraphExpansionService`, and CoreActions (`Get Graph Context`, `Find Graph Path`, `Get Entity Details`): zero Draft/Proposed/unreadable shadowing, fail-closed unknown/inactive graph handling, and owning-graph seed expansion in `CanonContext`.

Decision D52 (no preferred graph):

- **Breaking (public method):** `CanonGraphEngine.ExplainConcept` now returns `ExplainConceptResult` (`Status: 'Found' | 'Ambiguous' | 'NotFound'`, `Explanation`, `Candidates`) instead of a single explanation or `null`. A name that matches in more than one visible graph, or several concepts in one graph, returns `Ambiguous` with every match, its graph, and its status; an exact concept ID still wins.
- With no graph named, `Get Graph Context`, `Find Graph Path`, and the `GraphFindPath` remote operation search every active Canon graph; the `GraphName` action params no longer default to `MJ Canon`.
- New `CanonGraphEngine.FindPathAcrossGraphs` resolves each endpoint across all the graphs in scope and returns `AmbiguousEndpoint` (with each candidate's graph) when a name matches in more than one graph; new `CanonGraphEngine.ResolveActiveGraphNames` lists the graphs a request covers.
- CoreActions helper `ResolveRequestedGraphScope` (returns `{ Explicit, Names }`) replaces `ResolveRequestedGraphNames`; action candidates now include `Status`.
- `Get Graph Context` records an ambiguity gap alert against the graph of its first candidate.
- IT199 checks cover the no-graph and multi-graph ambiguity paths.
