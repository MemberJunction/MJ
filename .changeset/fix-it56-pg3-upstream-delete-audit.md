---
"@memberjunction/ai-agents": patch
"@memberjunction/integration-test-suite": patch
---

Persist `upstreamMergeViolations` in `AgentSubAgentExecutionHelper` even when all child payload mutations/deletes are blocked (empty merge diff), and update `IT56.PG3` (`agent-payload-guards.PG3`) to require the recorded per-op `delete` violation on `analysis.x`.
