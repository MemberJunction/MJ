---
"@memberjunction/actions": patch
"@memberjunction/ai-agent-manager": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/server": patch
"@memberjunction/core": patch
"@memberjunction/task-graph": patch
---

Preserve workflow budgets, compensation, mixed routing and step policies when saving and dispatching Flow agents. Durable flows can now invoke pinned child definitions, resume loops after a restart, signal loop exhaustion and run cleanup after cancellation. Action handlers can verify their trusted task context and provider, and human reviews can carry provider-verified approval.

Recognize SQL Server’s built-in OPENJSON in saved queries so GetAgentRunTree can read loop iterations for workflow cost reporting. Input field permissions and relation checks still apply.

Explicit Human assignments in child flows can now use the original submitting run for provider authorization across restarts without sharing its run identity.

Hosts can register individual agents and Custom actions for progress-based inactivity windows. Verified, distinct milestones renew the window during active work, including durable workflows on registered workers. Explicit action deadlines and upstream cancellation remain in force.
