---
'@memberjunction/code-execution': patch
'@memberjunction/remote-browser-cdp': patch
'@memberjunction/remote-browser-selfhost': patch
'@memberjunction/ai-mcp-client': patch
---

Align Agent Substrate `CreateActor` payload with upstream `actorTemplate` `ObjectRef` proto, add optional `ateApiToken` bearer auth across browser and code execution backends, add `warmIdleTtlSeconds` option (default 300s), and document the Day-1 portable disk/workspace persistence baseline.
