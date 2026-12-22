---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/core-entities": patch
"@memberjunction/lists": patch
"@memberjunction/core-actions": patch
"@memberjunction/actions": patch
"@memberjunction/ai-agent-manager": patch
"@memberjunction/ai-agents": patch
"@memberjunction/ai-mcp-client": patch
"@memberjunction/clustering-engine": patch
"@memberjunction/tag-engine": patch
"@memberjunction/record-cloning": patch
"@memberjunction/record-comparison": patch
"@memberjunction/scheduling-actions": patch
"@memberjunction/scheduling-engine": patch
"@memberjunction/templates": patch
---

Security fix in key and ID value checks (#6787).

- Caller-supplied keys and IDs are validated before they are used in server-built filters. A record load refuses a value for a UUID key that is not a well-formed UUID.
- `CompositeKey.ToWhereClause` accepts only field names in identifier form (plain, `[bracketed]` or `"quoted"` parts joined by `.`) and only string, number, bigint, boolean, Date or empty values, and throws for any other key before it builds text.
- RunView refuses a ViewID that is not a UUID when it looks up the entity of a view, and escapes a ViewName in that lookup.
- List actions, List Detail, Lists server operations, Template.Run, skill export, MCP client lookups, agent spec sync, architect agent, entity action list IDs, scheduling actions, cluster analysis, tag engine, user management actions, record comparison and record clone refuse a non-UUID ID where they expect one, escape the other values they put in a filter, and screen caller filters before they run.
- These paths no longer return database error text to the caller; it is logged on the server instead.
