---
"@memberjunction/ai-mcp-server": patch
---

MCP server OAuth proxy: client registrations survive restarts and no longer expire after 24 hours.

- With `auth.proxy.jwtSigningSecret` (or `MCP_JWT_SECRET`) set, a dynamically registered client's ID now carries its registration, signed with a key derived from that secret. The server stores nothing, so a client that registered before a restart or redeploy is still recognized after it, on every instance that shares the secret. Until now registrations were held in memory: every restart made each MCP client "unknown" (`invalid_client` on its next token refresh) and its user had to connect again.
- `auth.proxy.clientTtlMs` is now applied. It was accepted in config but never reached the registry, which always used 24 hours. Unset, signed registrations never expire and in-memory ones (no signing secret) still last 24 hours; `0` means never.
- The login and consent pages show the name a client registered instead of its client ID.
