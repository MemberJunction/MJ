---
"@memberjunction/ai-agents": patch
"@memberjunction/integration-test-suite": patch
---

Fixes and behavioral updates to sub-agent upstream payload merging and `IT56.PG3`:

- **Downstream-scoped deletion baseline (`childStartPayload`):** `PayloadManager.MergeUpstreamPayload` now diffs deletions against the downstream payload handed to the sub-agent (captured pre-execution and reverse-scoped under `PayloadScope`). Behavior change: a sub-agent with narrowed `PayloadDownstreamPaths` / `PayloadScope` and a wildcard upstream grant that includes delete (e.g., `X.*`) **no longer deletes parent keys it never received** (and denied runs no longer emit false `'delete'` audit violations for omitted parent keys).
- **Full container-replacement permission enforcement:** Replacing a non-empty object or array with `{}`, `[]`, `null`, a primitive, or an opposite container kind (`{}` ↔ `[]`) no longer bypasses descendant `'delete'` checks as a single top-level `'update'`. Behavior change: replacing a non-empty container with `null`, a primitive, or a switched container kind now requires `'delete'` permission on every child element **and** `'update'` (or leaf `'add'`) permission on the container itself (`:update`-only or `:add,update` grants are refused), and emptying a container with `{}` / `[]` under a full grant (e.g., `analysis.*`) now executes and counts as `N` per-key deletions rather than `1` update.
- **Blocked-only violation audit persistence:** `AgentSubAgentExecutionHelper` now persists `upstreamMergeViolations` onto Sub-Agent step `OutputData` whenever `hasBlockedOperations` is true, even when nothing merged (`hasMergedChanges === false`).
- **Integration suite (`IT56.PG3` & `IT56.PG2`):** Seeded `IT: Payload Delete-Guard Child` and updated `PG3` with a non-delete control + delete violation check to prove real deletion blocking and causal audit logging without false scoping noise.
