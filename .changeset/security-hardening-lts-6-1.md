---
"@memberjunction/a2aserver": patch
"@memberjunction/actions": patch
"@memberjunction/actions-base": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/ai-vector-sync": patch
"@memberjunction/api-keys": patch
"@memberjunction/cli": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/communication-gmail": patch
"@memberjunction/communication-ms-graph": patch
"@memberjunction/communication-types": patch
"@memberjunction/core": patch
"@memberjunction/core-actions": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/credentials": patch
"@memberjunction/db-auto-doc": patch
"@memberjunction/encryption": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/global": patch
"@memberjunction/installer": patch
"@memberjunction/query-gen": patch
"@memberjunction/query-processor": patch
"@memberjunction/record-set-processor": patch
"@memberjunction/scheduling-actions": patch
"@memberjunction/scheduling-engine": patch
"@memberjunction/search-engine": patch
"@memberjunction/server": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/standards": patch
"@memberjunction/templates": patch
"@memberjunction/templates-base-types": patch
---

Backport core security hardening controls to the lts/6.1 release line across template compilation and rendering, action execution and write-time binding authorization, transport and GraphQL/REST/MCP/A2A boundaries, multi-tenancy fail-closed enforcement, encryption/credential diagnostics redaction, inbound sender authentication headers, CodeGen default role permissions, and standards checks.
