---
"@memberjunction/core": minor
"@memberjunction/core-entities": minor
"@memberjunction/core-entities-server": minor
"@memberjunction/ai-agents": minor
"@memberjunction/ai-mcp-client": minor
"@memberjunction/storage": minor
"@memberjunction/open-app-engine": minor
"@memberjunction/cli": minor
"@memberjunction/server": minor
"@memberjunction/server-bootstrap": minor
"@memberjunction/server-bootstrap-lite": minor
"@memberjunction/ng-agents": minor
"@memberjunction/ng-conversations": minor
"@memberjunction/ng-file-storage": minor
"@memberjunction/ng-core-entity-forms": minor
---

Enforce default-deny when zero permission rows exist for root AI agents, AI skills, MCP server connections, and file storage accounts by introducing explicit `Type = 'Everyone'` grants (excluding anonymous principals) with upgrade backfill, server-side creator grants and permission-write authorization, Open App / `mj sync push` catalog backfill hooks, and narrow 6.3 `UI` role read hardening (`MJ: Actions.Code` FLS `No Access` and `MJ: API Key Usage Logs` per-user Read RLS).
