---
"@memberjunction/generic-database-provider": patch
"@memberjunction/server": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/a2aserver": patch
"@memberjunction/core-entities-server": patch
---

Security fix in change history reads. Filters and sorts on the change payload columns of `MJ: Record Changes` are refused for non-system callers; filter on Entity, EntityID, RecordID, Type or ChangedAt.
