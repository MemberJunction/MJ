---
"@memberjunction/core": patch
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/search-engine": minor
"@memberjunction/content-pipeline": patch
"@memberjunction/ai-agents": minor
"@memberjunction/core-actions": minor
---

Canon Wave 4 (scope, ledger, retrieval, and instance precedence) plus Wave 3 access-control release notes:

- **Wave 3 access-control behavior note (Finding 399)**: After Wave 3, a Developer who is not an Owner cannot rename, edit, or delete an existing `MJ: Graphs` record until granted `Approve` on that graph. Shipped graphs keep `Read` for the `UI` role and `Use` for `Developer` and `Integration`; newly created graphs grant `Approve` to their creator and nothing to other users or roles until granted.
- **Slice 4.1 (U4 / D8)**: Added the governed `Graph` lane (`MJ: Search Scope Graphs`) to `SearchEngineBase`, `SearchEngine`, `ScopeExplanation`, and `GraphSearchProvider`. Scopes with no graph rows reach no graph (`ScopeConfig.graphNames` remains a legacy fallback only when no governed rows exist), and `ExplainScope` reports bound `Graph` lanes and readable index-backed graphs.
- **Wave 3 carry-over hardenings**: Closed findings 382, 385–388, 395–398, and Wave 3 Review 3 non-blocking items (allow-list edge record-change endpoint visibility, dropping redacted concept hits from vector/external-index lanes, audience `IsRedacted` propagation, paged visibility provenance reads past 5,000 rows, batched admin graph permission checks, hidden parent `ParentID` scrubbing, and fail-closed system-user and write-check handling).
