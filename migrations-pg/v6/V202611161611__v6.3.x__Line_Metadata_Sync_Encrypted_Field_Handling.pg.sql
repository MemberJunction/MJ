-- Line-only metadata sync for the encrypted field handling fix. On next these values reach databases
-- through the release metadata sync of metadata/entities/.credentials-encryption-fields.json, which
-- can't come to the line, and line hosts get metadata only through `mj migrate`.
--
-- WHAT IT UPDATES (data only, no DDL, no creates or deletes):
--   - MJ: Entity Fields  AllowDecryptInAPI = false, SendEncryptedValue = false on MJ: Credentials.Values
--
-- Stored credentials are not touched and server-side code still reads them decrypted.
--
-- LINE-ONLY, NOT ON next. The entity and field are looked up by Name, as the metadata JSON's @lookup
-- does; nothing changes when the lookup finds nothing. Re-running sets the same values. Classified
-- `metadata-migration` (§12): data only, no DDL.

UPDATE ${flyway:defaultSchema}."EntityField" f
SET
  "AllowDecryptInAPI" = FALSE,
  "SendEncryptedValue" = FALSE
FROM
  ${flyway:defaultSchema}."Entity" e
WHERE
  e."ID" = f."EntityID"
  AND e."Name" = 'MJ: Credentials'
  AND f."Name" = 'Values';
