-- Line-only metadata sync for the #6781 backport (secret value handling). On next these values
-- reach databases through the release metadata sync of metadata/entities/.mcp-secrets-encryption-fields.json
-- and metadata/entity-permissions/.secret-store-permissions.json, which can't come to the line, and
-- line hosts get metadata only through `mj migrate`.
--
-- WHAT IT UPDATES (data only, no DDL, no creates or deletes):
--   - MJ: Entity Fields  Encrypt = true, EncryptionKeyID = Base Encryption Key, AllowDecryptInAPI = false,
--                        SendEncryptedValue = false on
--                          MJ: MCP Servers.OAuthClientSecretEncrypted
--                          MJ: O Auth Client Registrations.ClientSecretEncrypted
--                          MJ: O Auth Client Registrations.RegistrationAccessToken
--                          MJ: O Auth Client Registrations.RegistrationResponse
--                          MJ: MCP Server Connections.EnvironmentVars
--   - MJ: Entity Permissions (role UI, Type Allow)
--                          CanRead = false on MJ: Credentials, MJ: O Auth Client Registrations, MJ: Communication Logs
--                          ReadRLSFilterID = Magic Link: Own Rows by UserID on MJ: Action Execution Logs
--
-- Existing plaintext values in the newly encrypted fields stay as they are; run the Enable Field
-- Encryption action for each field to encrypt them. Nothing here encrypts data.
--
-- LINE-ONLY, NOT ON next. Entities, fields, roles, the key and the filter are looked up by Name,
-- as the metadata JSON's @lookup does; a row whose lookup finds nothing is left alone. Re-running
-- sets the same values. Classified `metadata-migration` (§12): data only, no DDL.

UPDATE ${flyway:defaultSchema}."EntityField" f
SET
  "Encrypt" = TRUE,
  "EncryptionKeyID" = CAST(k."ID" AS uuid),
  "AllowDecryptInAPI" = FALSE,
  "SendEncryptedValue" = FALSE
FROM
  ${flyway:defaultSchema}."Entity" e,
  ${flyway:defaultSchema}."EncryptionKey" k
WHERE
  e."ID" = f."EntityID"
  AND k."Name" = 'Base Encryption Key'
  AND (
    (e."Name" = 'MJ: MCP Servers' AND f."Name" = 'OAuthClientSecretEncrypted')
    OR (e."Name" = 'MJ: O Auth Client Registrations' AND f."Name" IN ('ClientSecretEncrypted', 'RegistrationAccessToken', 'RegistrationResponse'))
    OR (e."Name" = 'MJ: MCP Server Connections' AND f."Name" = 'EnvironmentVars')
  );

UPDATE ${flyway:defaultSchema}."EntityPermission" p
SET
  "CanRead" = FALSE
FROM
  ${flyway:defaultSchema}."Entity" e,
  ${flyway:defaultSchema}."Role" r
WHERE
  e."ID" = p."EntityID"
  AND r."ID" = p."RoleID"
  AND r."Name" = 'UI'
  AND p."Type" = 'Allow'
  AND e."Name" IN ('MJ: Credentials', 'MJ: O Auth Client Registrations', 'MJ: Communication Logs');

UPDATE ${flyway:defaultSchema}."EntityPermission" p
SET
  "ReadRLSFilterID" = CAST(rls."ID" AS uuid)
FROM
  ${flyway:defaultSchema}."Entity" e,
  ${flyway:defaultSchema}."Role" r,
  ${flyway:defaultSchema}."RowLevelSecurityFilter" rls
WHERE
  e."ID" = p."EntityID"
  AND r."ID" = p."RoleID"
  AND r."Name" = 'UI'
  AND p."Type" = 'Allow'
  AND e."Name" = 'MJ: Action Execution Logs'
  AND rls."Name" = 'Magic Link: Own Rows by UserID';
