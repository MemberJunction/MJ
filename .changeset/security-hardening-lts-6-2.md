---
"@memberjunction/a2aserver": patch
"@memberjunction/actions": patch
"@memberjunction/actions-base": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-core-plus": patch
"@memberjunction/ai-mcp-server": patch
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
"@memberjunction/entity-documents": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/installer": patch
"@memberjunction/integration-test-suite": patch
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
"@memberjunction/task-graph": patch
"@memberjunction/templates": patch
"@memberjunction/templates-base-types": patch
---

Backport core security hardening controls across template rendering, action and scheduled-job authorization, write-time entity security, API key scope evaluation, transport and query limits, multi-tenant write hooks, error redaction, diagnostic redaction, inbound email authentication headers, and pinned Nunjucks dependency resolution.
