-- Line-only metadata sync for the #6781 backport (secret value handling). On next these values
-- reach databases through the release metadata sync of metadata/entities/.mcp-secrets-encryption-fields.json
-- and metadata/entity-permissions/.secret-store-permissions.json, which can't come to the line, and
-- line hosts get metadata only through `mj migrate`.
--
-- WHAT IT UPDATES (data only, no DDL, no creates or deletes):
--   - MJ: Entity Fields  Encrypt = 1, EncryptionKeyID = Base Encryption Key, AllowDecryptInAPI = 0,
--                        SendEncryptedValue = 0 on
--                          MJ: MCP Servers.OAuthClientSecretEncrypted
--                          MJ: O Auth Client Registrations.ClientSecretEncrypted
--                          MJ: O Auth Client Registrations.RegistrationAccessToken
--                          MJ: O Auth Client Registrations.RegistrationResponse
--                          MJ: MCP Server Connections.EnvironmentVars
--   - MJ: Entity Permissions (role UI, Type Allow)
--                          CanRead = 0 on MJ: Credentials, MJ: O Auth Client Registrations, MJ: Communication Logs
--                          ReadRLSFilterID = Magic Link: Own Rows by UserID on MJ: Action Execution Logs
--
-- Existing plaintext values in the newly encrypted fields stay as they are; run the Enable Field
-- Encryption action for each field to encrypt them. Nothing here encrypts data.
--
-- LINE-ONLY, NOT ON next. Entities, fields, roles, the key and the filter are looked up by Name,
-- as the metadata JSON's @lookup does; a row whose lookup finds nothing is left alone. Re-running
-- sets the same values. Classified `metadata-migration` (§12): data only, no DDL.

UPDATE f
SET
  f.[Encrypt] = 1,
  f.[EncryptionKeyID] = k.[ID],
  f.[AllowDecryptInAPI] = 0,
  f.[SendEncryptedValue] = 0
FROM
  [${flyway:defaultSchema}].[EntityField] f
  INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = f.[EntityID]
  INNER JOIN [${flyway:defaultSchema}].[EncryptionKey] k ON k.[Name] = N'Base Encryption Key'
WHERE
  (e.[Name] = N'MJ: MCP Servers' AND f.[Name] = N'OAuthClientSecretEncrypted')
  OR (e.[Name] = N'MJ: O Auth Client Registrations' AND f.[Name] IN (N'ClientSecretEncrypted', N'RegistrationAccessToken', N'RegistrationResponse'))
  OR (e.[Name] = N'MJ: MCP Server Connections' AND f.[Name] = N'EnvironmentVars');

UPDATE p
SET
  p.[CanRead] = 0
FROM
  [${flyway:defaultSchema}].[EntityPermission] p
  INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = p.[EntityID]
  INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = p.[RoleID]
WHERE
  r.[Name] = N'UI'
  AND p.[Type] = N'Allow'
  AND e.[Name] IN (N'MJ: Credentials', N'MJ: O Auth Client Registrations', N'MJ: Communication Logs');

UPDATE p
SET
  p.[ReadRLSFilterID] = rls.[ID]
FROM
  [${flyway:defaultSchema}].[EntityPermission] p
  INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = p.[EntityID]
  INNER JOIN [${flyway:defaultSchema}].[Role] r ON r.[ID] = p.[RoleID]
  INNER JOIN [${flyway:defaultSchema}].[RowLevelSecurityFilter] rls ON rls.[Name] = N'Magic Link: Own Rows by UserID'
WHERE
  r.[Name] = N'UI'
  AND p.[Type] = N'Allow'
  AND e.[Name] = N'MJ: Action Execution Logs';
