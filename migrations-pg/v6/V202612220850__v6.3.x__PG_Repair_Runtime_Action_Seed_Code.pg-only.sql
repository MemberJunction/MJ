-- =============================================================================
-- Repair stock Runtime action seed rows from v5 PostgreSQL baselines
--
-- Aligns the three stock Runtime action rows seeded by v5 PostgreSQL baselines
-- with metadata/actions/runtime/:
--   1. Entity Data Quality Report: restore '// bridge; with allowAnyEntity=true'
--   2. Find Similar Records: restore '// providers (nvarchar, varchar, text, string, etc.)'
--   3. Weekly Entity Digest: normalize embedded Send Single Message UUID to lowercase
-- =============================================================================

UPDATE __mj."Action"
SET "Code" = REPLACE("Code", '// bridgeWITH allowAnyEntity=true', '// bridge; with allowAnyEntity=true')
WHERE "ID" = '1fa27c4c-34a7-4e1c-8134-6736f3781c8f'
  AND "Code" LIKE '%// bridgeWITH allowAnyEntity=true%';

UPDATE __mj."Action"
SET "Code" = REPLACE("Code", '// providers (TEXT, varchar, text, string, etc.)', '// providers (nvarchar, varchar, text, string, etc.)')
WHERE "ID" = '8785e9aa-af9d-41ef-a8b8-7ca524785da6'
  AND "Code" LIKE '%// providers (TEXT, varchar, text, string, etc.)%';

UPDATE __mj."Action"
SET "RuntimeActionConfiguration" = REPLACE(
  "RuntimeActionConfiguration",
  '"id": "DC4C7E64-2D93-43E4-9F02-F5D7E702784A"',
  '"id": "dc4c7e64-2d93-43e4-9f02-f5d7e702784a"'
)
WHERE "ID" = 'b57be9de-fdba-4545-822b-32ea6c4e706a'
  AND "RuntimeActionConfiguration" LIKE '%"id": "DC4C7E64-2D93-43E4-9F02-F5D7E702784A"%';
