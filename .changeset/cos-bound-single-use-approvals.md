---
"@memberjunction/core-actions": patch
"@memberjunction/ai-agents": patch
---

Add shared content-bound, single-use, concurrency-safe approval verification (`P2`) and enforce approval verification across all caller paths including non-agent callers (`P3`) for Chief of Staff email and calendar communication actions.

- Persist canonical SHA-256 content-binding digests on email and calendar approval requests and verify them in constant time against invocation parameters before execution.
- Atomically claim single-use approval consumption with per-request locking and conditional database `UPDATE` (`OUTPUT INSERTED` on SQL Server, `RETURNING` on PostgreSQL), with a serialized `BaseEntity.Save()` fallback for non-SQL providers.
- Enforce `VerifyAndConsumeBoundApprovalRequest` whenever policy evaluates to `RequireApproval` regardless of whether a calling agent context is present and across personal, utility, and organization mailboxes.
- Protect `[approval-binding:` requests against post-creation modification of `Request` or `Comments` in `MJAIAgentRequestEntityServer`.
