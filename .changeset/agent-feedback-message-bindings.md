---
"@memberjunction/ng-conversations": patch
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
---

When a chat agent asks for input, keep its actionable request and suppress competing completion notices for the same turn. Intermediate handoffs also stop announcing that work is finished. The deterministic conversation suite now checks that SQL Server binds Unicode message text with a stable input width during permission checks.
