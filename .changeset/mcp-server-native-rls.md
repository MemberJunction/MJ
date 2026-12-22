---
"@memberjunction/ai-mcp-server": patch
---

Fix protected tables reading as empty through the MCP server. The server now applies `rlsEnforcement` from `mj.config.cjs` (default `sensitive`, as in MJAPI), so the database knows which user is asking. Before, a database with native row security returned no `MJ: Files`, `MJ: Conversations` or other protected rows to any MCP user, with no error.
