-- Predictive Studio: the schema's column fingerprint, applied-migration count, and newest entity-metadata change
-- (PostgreSQL variant of predictive-studio-schema-fingerprint.sql).
--
-- Returns an integer ColumnChecksum (matching SQL Server CHECKSUM_AGG(CHECKSUM(...))) computed over
-- every live pg_attribute column's relation OID, name, ordinal, and type OID so any column add/drop/
-- rename/retype changes the checksum. Always returns one row. Single statement.
SELECT
    (SELECT COUNT(*)::integer FROM pg_attribute WHERE attnum > 0 AND NOT attisdropped) AS "ColumnCount",
    (SELECT hashtext(COALESCE(string_agg(concat_ws('|', attrelid::text, attname, attnum::text, atttypid::text), ',' ORDER BY attrelid, attnum), ''))
       FROM pg_attribute WHERE attnum > 0 AND NOT attisdropped) AS "ColumnChecksum",
    (SELECT COUNT(*)::integer FROM __mj."flyway_schema_history") AS "MigrationCount",
    (SELECT MAX("__mj_UpdatedAt") FROM __mj."Entity") AS "EntityMetadataUpdatedAt"
