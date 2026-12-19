---
"@memberjunction/core": patch
"@memberjunction/actions-base": patch
"@memberjunction/communication-types": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/encryption": patch
"@memberjunction/server": patch
"@memberjunction/ai-agent-harness": patch
"@memberjunction/generic-database-provider": patch
"@memberjunction/sqlserver-dataprovider": patch
"@memberjunction/postgresql-dataprovider": patch
"@memberjunction/ng-record-changes": patch
"@memberjunction/ai-mcp-server": patch
"@memberjunction/a2aserver": patch
---

Security fix in secret value handling (#6781).

- Record Changes store the encrypted-value sentinel for fields marked for encryption, in the change JSON, the change description and create and update snapshots; a delete snapshot keeps the stored ciphertext. Reads of Record Changes mask unencrypted values of encrypted fields, and the restore preview skips masked fields. Enable Field Encryption also scrubs earlier plaintext values of the field from Record Changes.
- A save never stores the sentinel: an update keeps the stored value and a create stores null. An update always passes the primary key to the update procedure.
- GraphQL reads send a value of an encrypted field that is not yet encrypted only when the field allows decryption in the API; otherwise they send its ciphertext (when configured) or the sentinel.
- Security fix in the REST entity and view endpoints, the MCP entity tools and A2A entity operations. REST view endpoints return plain rows.
- Security fix in GraphQL cached view reads, the GraphQL delete response and transaction group results, and in Record Changes reads by saved view.
- Aggregates and ad-hoc SQL over `MJ: Record Changes` are refused for non-system callers; read change history with RunView.
- Action Execution Logs do not store the values of secret-named parameters or of secret-named keys inside object parameters.
- A message marked `ContainsSecrets` is logged without its body; magic-link invites and identity-claim emails set it.
- Agent harness runs read granted credentials through the credential engine.
- Metadata (and the line migration `V202611161610`) encrypts the MCP server OAuth client secret, the OAuth client registration secret, access token and registration response, and MCP connection environment variables. The UI role no longer reads Credentials, O Auth Client Registrations or Communication Logs, and reads only its own Action Execution Logs.
