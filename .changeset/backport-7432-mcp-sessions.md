---
"@memberjunction/ai-mcp-server": patch
"@memberjunction/generic-database-provider": patch
---

Security fix in MCP server sessions (#7432).

- Clients must send credentials on every request to `/mcp` and `/mcp/messages`, as the MCP authorization spec requires.
- A request for a session ID the server does not have, or a session opened for another user, gets HTTP 404 (the Streamable HTTP signal to start a new session) instead of 400.
- New setting `mcpServerSettings.userCacheMaxAgeSeconds` (default 60, `0` turns it off): before authenticating, the server compares its cached users and roles with the database when that cache is older than this. `UserCache.RefreshIfChangedInDatabase` takes a `force` argument for this.
- Messages on the legacy SSE transport (`/mcp/messages`) no longer fail with `400 Invalid message` when the OAuth proxy is enabled.
