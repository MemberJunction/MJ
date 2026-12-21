---
"@memberjunction/lists": minor
"@memberjunction/server": minor
"@memberjunction/integration-test-suite": minor
---

Fix Lists GraphQL delta-token startup configuration and case-insensitive UUID matching, and add the IT238 full-stack GraphQL Lists & User Views integration test suite:
- Initialize `MJ_LIST_DELTA_SECRET` during `MJServer` boot via `ConfigureListDeltaSecret()` (honoring `MJ_LIST_DELTA_SECRET` when set, generating a per-process ephemeral 256-bit key in non-production single-instance dev/CI, and failing closed in production when unset) so `ComposeLists`, `PreviewListDelta`, `PreviewListRefresh`, and `ApplyListDelta` work out of the box in dev and CI.
- Replace case-sensitive `Set`/`Map`/`===` UUID comparisons with `UUIDSet`, `UUIDMap`, and `UUIDsEqual` in `ListOperations` (`ComputeDelta`, `ComputeSetOp`, `applySetOp`, `verifyTargetNotDrifted`) and `ListSharing` (`ResolveEffectivePermission`, `GetListsSharedWithUser`).
- Add `IT238 - Lists & User Views Full Stack (GraphQL)` (`lists-and-views-graphql`, `LVG1`–`LVG6`) covering multi-entity User Views CRUD + `RunView` + `UserViewEngine` cache coherence, Lists & Categories CRUD, `MJ: List Details` single/bulk/duplicate/status/remove operations, GraphQL set operations (`ComposeLists` / `ApplyListDelta` with drop-guard), view-backed list materialization & `ApproveSource` Sync reconciliation, and cross-user sharing + RLS enforcement via a secondary `UI`-role API key.
