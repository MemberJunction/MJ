---
"@memberjunction/core": patch
"@memberjunction/actions-base": patch
"@memberjunction/actions": patch
"@memberjunction/communication-types": patch
"@memberjunction/encryption": patch
"@memberjunction/server": patch
"@memberjunction/credentials": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/ng-record-changes": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/a2aserver": patch
"@memberjunction/core-actions": patch
"@memberjunction/ai-agents": patch
---

Security fix in secret value handling (#6781).

- Record Changes store the encrypted-value sentinel for fields marked for encryption, in the change JSON, the change description and create and update snapshots; a delete snapshot keeps the stored ciphertext. On PostgreSQL a delete snapshot uses the record's old values, as on SQL Server. The restore preview skips masked fields. Enable Field Encryption also scrubs earlier plaintext values of the field from Record Changes.
- Reads of Record Changes mask unencrypted values of the recorded entity's encrypted fields and keep a stored encrypted value only for fields that send encrypted values or allow decryption in the API; the change description reads as the sentinel where it may describe a masked value. This covers RunView, record loads, the record history lookup and GraphQL. A Record Changes read that lists its columns also returns EntityID. Aggregates and ad-hoc SQL over `MJ: Record Changes` are refused for non-system callers; read change history with RunView.
- A save never stores the sentinel: an update keeps the stored value and a create stores null. An update always passes the primary key to the update procedure.
- GraphQL reads send a value of an encrypted field that is not yet encrypted only when the field allows decryption in the API; otherwise they send its ciphertext (when configured) or the sentinel. This includes the cached view read (`RunViewsWithCacheCheck`) the record the delete mutation returns, and transaction group results.
- The same encrypted-field rule applies to the REST entity and view endpoints, the MCP entity tools, A2A entity operations, the Get Record, Get Records and Delete Record actions and agent data preloading, through a new `ProjectEntityValuesForUser` / `ProjectEntityValueRowsForUser` helper in core. REST views and agent data sources return plain rows. REST views check that a saved view belongs to the named entity.
- Action Execution Logs do not store the values of secret-named parameters or of secret-named keys inside object parameters.
- A message marked `ContainsSecrets` is logged without its body; magic-link invites set it.
- Metadata (and the line migration `V202611161610`) encrypts the MCP server OAuth client secret, the OAuth client registration secret, access token and registration response, and MCP connection environment variables. The UI role no longer reads Credentials, O Auth Client Registrations or Communication Logs, and reads only its own Action Execution Logs.
- On the server, `CredentialEngine` loads its shared credential cache as the MJ system user (`GetSystemUserLookup`), and MJAPI registers that lookup on both SQL Server and PostgreSQL.
