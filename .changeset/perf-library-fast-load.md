---
"@memberjunction/core-entities": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/ng-conversations": patch
"@memberjunction/server": patch
---

Optimize Library workspace initial load and reload performance across server and client:

- Batch collection ancestry permission checks (`ResolveCollectionAncestryPermissionsBatch`) across bounded per-depth `RunViews` chunks with user-scoped request memoization, in-flight coalescing, defensive return copies, and synchronous cache invalidation (`InvalidatePermissionMemos`) on collection and share mutations.
- Preserve case sensitivity for non-UUID host primary keys in `ArtifactPermissionEngine` batch fallback resolution.
- Replace per-row N+1 permission loops in all six artifact and collection `PostRunView` server hooks (`MJ: Artifacts`, `MJ: Artifact Versions`, `MJ: Artifact Permissions`, `MJ: Collections`, `MJ: Collection Permissions`, `MJ: Collection Artifacts`) with batched permission resolution.
- Reduce Library initial load round-trips by parallelizing `ArtifactMetadataEngine.Config`, folding depth-1 child collection lookup into Batch 2, consolidating shared/collection version queries, and passing `SkipTotalRowCount: true` on non-paged auxiliary queries.
- Exclude `Configuration` blobs from initial Library version metadata queries and lazily hydrate card previews and poster URLs via `IntersectionObserver` as cards enter the viewport, with principal/environment scope isolation on change detection.
- Memoize `FilteredItems`/`FilteredCollections`, eliminate O(N^2) card selection checks, and apply `content-visibility: auto` to Library cards.
