-- Line-only metadata sync for the encrypted field handling fix. On next these values reach databases
-- through the release metadata sync of metadata/entities/.credentials-encryption-fields.json, which
-- can't come to the line, and line hosts get metadata only through `mj migrate`.
--
-- WHAT IT UPDATES (data only, no DDL, no creates or deletes):
--   - MJ: Entity Fields  AllowDecryptInAPI = 0, SendEncryptedValue = 0 on MJ: Credentials.Values
--
-- Stored credentials are not touched and server-side code still reads them decrypted.
--
-- LINE-ONLY, NOT ON next. The entity and field are looked up by Name, as the metadata JSON's @lookup
-- does; nothing changes when the lookup finds nothing. Re-running sets the same values. Classified
-- `metadata-migration` (§12): data only, no DDL.

UPDATE f
SET
  f.[AllowDecryptInAPI] = 0,
  f.[SendEncryptedValue] = 0
FROM
  [${flyway:defaultSchema}].[EntityField] f
  INNER JOIN [${flyway:defaultSchema}].[Entity] e ON e.[ID] = f.[EntityID]
WHERE
  e.[Name] = N'MJ: Credentials'
  AND f.[Name] = N'Values';
