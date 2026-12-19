---
"@memberjunction/ai-agent-manager": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/server": patch
"@memberjunction/task-graph": patch
---

Preserve workflow budgets, compensation, mixed routing and step policies when saving and dispatching Flow agents. Durable flows can now invoke pinned child definitions, resume loops after a restart, signal loop exhaustion and run cleanup after cancellation. Action handlers can verify their trusted task context and provider, and human reviews can carry provider-verified approval.
