---
"@memberjunction/core": minor
"@memberjunction/storage": minor
"@memberjunction/server": minor
"@memberjunction/ng-file-storage": minor
"@memberjunction/integration-engine": minor
"@memberjunction/ai-mcp-server": minor
"@memberjunction/a2aserver": minor
"@memberjunction/core-actions": minor
---

Reads of per-user data now follow the records they describe. A read of one record by ID, through GraphQL, REST, the MCP entity tools or the A2A entity operations, runs the same read hooks as a view read, and a record the hooks remove is reported as not found; an update or delete of such a record through any of these paths, or as an item of a transaction group, changes nothing and is reported as not found. A mapped list of records leaves out each record the hooks remove. When `MJ: Files` is not already row-filtered for a caller, a file linked to records is readable only when the caller can read at least one of those records; files with no links and callers whose `MJ: Files` read is already row-filtered are unchanged. Record attachments store the full key of a record with a composite key. Peer sync refuses to page the change history of an entity unless the sync user is the system user or can read every record of that entity; a run records that refusal as a failure of that entity and continues with the other entities. The UI role metadata permissions scope reads to the caller's own diagnostic session chunks, agent run media, prompt run media, and own or shared agent examples, scope updates to the caller's own agent run media, and remove read access to diagnostic sender registrations. New core helpers `ParseStoredRecordKey`, `RecordKeyText`, `UserReadsEveryRecord`, `ReadableRecordKeyTexts`, `RecordPassesReadHooks`, `RowsPassingReadHooks` and `LoadRecordPassingReadHooks` check which stored record keys a user can read.
