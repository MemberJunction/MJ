---
"@memberjunction/ai-mcp-server": patch
"@memberjunction/generic-database-provider": patch
---

MCP server: authenticate every request on an open session, so a deactivated user or a changed role takes effect within about a minute instead of when the session ends.

- A request on an open session (`/mcp` and the legacy `/mcp/messages`) must carry valid credentials for the user the session was opened for. Until now only the request that opened a session was authenticated. **Clients that sent credentials only on the first request must now send them on every request**, as the MCP authorization spec requires.
- A session's tools run as the user's current record and roles, not the copy captured when the session opened.
- Before authenticating, the server compares its cached users and roles with the database when that cache is older than the new `mcpServerSettings.userCacheMaxAgeSeconds` (default 60, `0` turns it off). `UserCache.RefreshIfChangedInDatabase` takes a `force` argument for this.
- Messages on the legacy SSE transport (`/mcp/messages`) no longer fail with `400 Invalid message` when the OAuth proxy is enabled. The proxy's router had already read the request body.
- A request for a session ID the server does not have (after a restart, a redeploy or an idle timeout) gets HTTP 404, the Streamable HTTP signal to start a new session, instead of 400. The client re-initializes with the credentials it already holds.
