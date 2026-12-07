---
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-agents": patch
"@memberjunction/core-actions": patch
---

Add shared content-bound, single-use, concurrency-safe approval verification (`P2`) and enforce approval verification across all caller paths including non-agent callers (`P3`) for Chief of Staff email and calendar communication actions.

- Persist canonical HMAC-SHA256 content-binding digests on email and calendar approval requests (including `ProviderName` and `IsHTML`) and verify them in constant time against invocation parameters before execution.
- Atomically claim single-use approval consumption with per-request locking and conditional database `UPDATE` (`DECLARE @Claimed ... OUTPUT INSERTED.[ID] INTO @Claimed; SELECT [ID] FROM @Claimed` on SQL Server, `RETURNING "ID"` on PostgreSQL), with a server-authority-scoped `BaseEntity.Save()` fallback for non-SQL providers.
- Enforce `VerifyAndConsumeBoundApprovalRequest` whenever policy evaluates to `RequireApproval` regardless of whether a calling agent context is present and across personal, utility, and organization mailboxes.
- Persist server-bound pending approval requests during active agent turns and attach inline approval cards in `AgentFeedbackCoordinator` directly to that pending server-bound row without creating unbound duplicates.
- Harden `MJAIAgentRequestEntityServer` validation to require server authority for creating bound approval requests, refuse direct creation in `Approved` status, and freeze `Request`, `Comments`, `Status`, and `ResponseData` once a request has left `Requested` status (permitting `ResponseData` consumption marks solely under server consumption authority).
