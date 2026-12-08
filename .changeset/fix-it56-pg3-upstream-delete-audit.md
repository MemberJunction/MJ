---
"@memberjunction/ai-agents": patch
"@memberjunction/integration-test-suite": patch
---

Scope `PayloadManager.MergeUpstreamPayload` deletion diffing to the downstream payload handed to the sub-agent (preventing false `delete` audit violations on omitted parent keys), defer all non-empty container collapses/replacements (`{}`, `[]`, `null`, primitives, or container-kind swaps) to per-child delete permission checks (noting that under a full `analysis.*` grant, resetting an object with `{}` now counts as `N` per-key deletions instead of 1 update), persist `upstreamMergeViolations` when every child operation is blocked, and update `IT56.PG3` (`agent-payload-guards.PG3`) with a dedicated `IT: Payload Delete-Guard Child` and non-delete control to prove genuine `analysis.x` delete blocking and audit logging.
