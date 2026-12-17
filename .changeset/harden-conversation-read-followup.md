---
"@memberjunction/core": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
---

Conversation read authorization follow-up: push the readable-set predicate into SQL before paging and `COUNT(*)`, scope and batch `Support & Compliance` read auditing, add positive controls and pagination/count tests, and surface operator upgrade notices at startup.

### Behaviour Changes & Upgrade Notes

- **Approved queries with no role list reading protected entities:** Approved stored queries without an explicit `MJ: Query Permissions` role list that read a `PostRunView`-protected entity (such as `MJ: Conversations` or `MJ: Conversation Details`) are refused for non-Owner/non-System callers. On upgrade, `GenericDatabaseProvider.LogUnscopedProtectedEntityQueriesAtStartup()` now logs a `[Security Startup Notice]` at server startup listing every affected host query name and protected entity so operators can assign roles before users hit runtime refusals.
- **Conversation-family grants for `Developer` and `Integration` roles:** Principals holding only `Developer` or `Integration` (without `UI` or `Owner`) no longer hold default CRUD permissions on `MJ: Conversations` and its child/IS-A entities. Grant `UI` to any human developer or API-key, MCP, Slack, or Teams service user that needs to create or read its own conversations.
- **`Support & Compliance` read access is explicitly scoped and batch-audited:** Ambient unscoped list/grid reads and `count_only` queries no longer activate cross-user `Support & Compliance` access or emit per-row audit spam. Callers must supply an explicit conversation ID or owner `UserID` scope (and optional stated reason via `AttachSupportComplianceAccessContext`), and each scoped read writes one batched `MJ: Audit Logs` entry.
