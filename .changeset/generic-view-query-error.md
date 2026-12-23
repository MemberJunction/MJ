---
"@memberjunction/server": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/a2aserver": patch
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/entity-communications-server": patch
"@memberjunction/integration-test-suite": patch
---

When a view query fails, the GraphQL RunView resolvers (RunViewByName, RunViewByID, RunDynamicView, RunViews, RunViewsWithCacheCheck), the REST view endpoints, the MCP server's view tools, the A2A server's entity query and the entity communication recipient view now return a fixed message, whether the provider returns the failure or throws it. The provider's message is written to the server log. A field-level security refusal keeps its own message: the provider now marks a refusal it returns in a batch or cache-check result (`MarkFieldSecurityRefusal` / `IsFieldSecurityRefusal` in `@memberjunction/core`) so the fixed message does not replace it.
