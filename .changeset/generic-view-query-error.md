---
"@memberjunction/server": patch
"@memberjunction/ai-mcp-server": patch
---

When a view query fails, the GraphQL RunView resolvers (RunViewByName, RunViewByID, RunDynamicView, RunViews, RunViewsWithCacheCheck), the REST view endpoints and the MCP server's view tools now return a fixed message, whether the provider returns the failure or throws it. The provider's message is written to the server log.
