-- ============================================================================
-- MemberJunction PostgreSQL-only migration — Restore vwEntities, vwEntityFields,
-- EntityField metadata, and Entity CRUD functions for Field-Level Security
-- ============================================================================
-- WHY THIS FILE EXISTS
-- On PostgreSQL, app-owned views (`BaseViewGenerated = 0`) freeze an explicit
-- column list at CREATE time rather than expanding `SELECT e.*` like SQL Server.
--
-- 1. `V202609111002__v6.1.x__Entity_Field_Permissions.pg.sql` added
--    `Entity.EnableFieldLevelSecurity`, but subsequent recreations of
--    `__mj."vwEntities"` omitted it. Because `EntityInfo.EnableFieldLevelSecurity`
--    is loaded from `vwEntities`, field-level security was silently disabled for
--    every entity on PostgreSQL. Furthermore, `R__RefreshMetadata.pg-only.sql`
--    (`spDeleteUnneededEntityFields`) pruned the `EntityField` row because the
--    column was absent from `vwEntities`, and `spCreateEntity` / `spUpdateEntity`
--    did not persist `EnableFieldLevelSecurity`.
-- 2. `V202609212248__v6.2.x__EntityField_RelatedEntityFilter_OrderBy.pg.sql`
--    added `EntityField.RelatedEntityFilter` and `RelatedEntityOrderBy`, which
--    were likewise omitted from `__mj."vwEntityFields"` and pruned from
--    `__mj."EntityField"` by `spDeleteUnneededEntityFields`.
-- 3. `Entity.ExternalDataSourceID` and `Entity.ExternalObjectName` exist on
--    `__mj."Entity"` and `__mj."vwEntities"`, but their `EntityField` rows were
--    absent from the v5.46 PG baseline, causing `MJEntityEntity.Load()` to throw
--    `Field ExternalDataSourceID does not exist on MJ: Entities` on PostgreSQL.
--
-- DESIGN
-- - Appends the missing columns at the END of `vwEntities` and `vwEntityFields`
--   so `CREATE OR REPLACE VIEW` succeeds in place without `DROP VIEW CASCADE`
--   and is 100% idempotent on re-apply.
-- - Re-inserts the 5 missing `EntityField` rows with `IF NOT EXISTS` guards
--   using their canonical SQL Server GUIDs (kept permanently by
--   `R__RefreshMetadata` now that both base views expose every column).
-- - Updates `spCreateEntity` and `spUpdateEntity` (JSONB shape) to persist
--   `AutoUpdateDisplayName`, `EnableFieldLevelSecurity`, `ExternalDataSourceID`,
--   and `ExternalObjectName`.
--
-- See plans/pg-field-level-security-view-gap.md.
-- ============================================================================

SET search_path TO __mj, public;

-- ── 1. Recreate __mj."vwEntities" appending EnableFieldLevelSecurity ─────────
CREATE OR REPLACE VIEW __mj."vwEntities" AS
 SELECT e."ID",
    e."ParentID",
    e."Name",
    e."NameSuffix",
    e."Description",
    e."AutoUpdateDescription",
    e."BaseTable",
    e."BaseView",
    e."BaseViewGenerated",
    e."SchemaName",
    e."VirtualEntity",
    e."TrackRecordChanges",
    e."AuditRecordAccess",
    e."AuditViewRuns",
    e."IncludeInAPI",
    e."AllowAllRowsAPI",
    e."AllowUpdateAPI",
    e."AllowCreateAPI",
    e."AllowDeleteAPI",
    e."CustomResolverAPI",
    e."AllowUserSearchAPI",
    e."FullTextSearchEnabled",
    e."FullTextCatalog",
    e."FullTextCatalogGenerated",
    e."FullTextIndex",
    e."FullTextIndexGenerated",
    e."FullTextSearchFunction",
    e."FullTextSearchFunctionGenerated",
    e."UserViewMaxRows",
    e."spCreate",
    e."spUpdate",
    e."spDelete",
    e."spCreateGenerated",
    e."spUpdateGenerated",
    e."spDeleteGenerated",
    e."CascadeDeletes",
    e."DeleteType",
    e."AllowRecordMerge",
    e."spMatch",
    e."RelationshipDefaultDisplayType",
    e."UserFormGenerated",
    e."EntityObjectSubclassName",
    e."EntityObjectSubclassImport",
    e."PreferredCommunicationField",
    e."Icon",
    e."__mj_CreatedAt",
    e."__mj_UpdatedAt",
    e."ScopeDefault",
    e."RowsToPackWithSchema",
    e."RowsToPackSampleMethod",
    e."RowsToPackSampleCount",
    e."RowsToPackSampleOrder",
    e."AutoRowCountFrequency",
    e."RowCount",
    e."RowCountRunAt",
    e."Status",
    e."DisplayName",
    e."AllowMultipleSubtypes",
    e."AutoUpdateFullTextSearch",
    e."AutoUpdateAllowUserSearchAPI",
    e."TrustServerCacheCompletely",
    e."SupportsGeoCoding",
    e."AutoUpdateSupportsGeoCoding",
    e."AllowCaching",
    e."DetectExternalChanges",
    e."CodeName",
    e."ClassName",
    e."BaseTableCodeName",
    par."Name" AS "ParentEntity",
    par."BaseTable" AS "ParentBaseTable",
    par."BaseView" AS "ParentBaseView",
    si."CanonicalSchemaName",
    e."ExternalDataSourceID",
    e."ExternalObjectName",
    e."GeneratedBaseViewName",
    e."AllowDirectSQLInsert",
    e."AllowDirectSQLUpdate",
    e."AllowDirectSQLDelete",
    e."Configuration",
    e."SubtypeSelector",
    e."AutoUpdateDisplayName",
    e."EnableFieldLevelSecurity"
   FROM __mj."Entity" e
     LEFT JOIN __mj."Entity" par ON e."ParentID" = par."ID"
     LEFT JOIN __mj."SchemaInfo" si ON e."SchemaName"::text = si."SchemaName"::text;

GRANT SELECT ON __mj."vwEntities" TO "cdp_UI";
GRANT SELECT ON __mj."vwEntities" TO "cdp_Developer";
GRANT SELECT ON __mj."vwEntities" TO "cdp_Integration";

-- ── 2. Recreate __mj."vwEntityFields" appending RelatedEntityFilter/OrderBy ──
CREATE OR REPLACE VIEW __mj."vwEntityFields" AS
 SELECT ef."ID",
    ef."EntityID",
    ef."Sequence",
    ef."Name",
    ef."DisplayName",
    ef."Description",
    ef."AutoUpdateDescription",
    ef."IsPrimaryKey",
    ef."IsUnique",
    ef."Category",
    ef."Type",
    ef."Length",
    ef."Precision",
    ef."Scale",
    ef."AllowsNull",
    ef."DefaultValue",
    ef."AutoIncrement",
    ef."ValueListType",
    ef."ExtendedType",
    ef."CodeType",
    ef."DefaultInView",
    ef."ViewCellTemplate",
    ef."DefaultColumnWidth",
    ef."AllowUpdateAPI",
    ef."AllowUpdateInView",
    ef."IncludeInUserSearchAPI",
    ef."FullTextSearchEnabled",
    ef."UserSearchParamFormatAPI",
    ef."IncludeInGeneratedForm",
    ef."GeneratedFormSection",
    ef."IsVirtual",
    ef."IsNameField",
    ef."RelatedEntityID",
    ef."RelatedEntityFieldName",
    ef."IncludeRelatedEntityNameFieldInBaseView",
    ef."RelatedEntityNameFieldMap",
    ef."RelatedEntityDisplayType",
    ef."EntityIDFieldName",
    ef."__mj_CreatedAt",
    ef."__mj_UpdatedAt",
    ef."ScopeDefault",
    ef."AutoUpdateRelatedEntityInfo",
    ef."ValuesToPackWithSchema",
    ef."Status",
    ef."AutoUpdateIsNameField",
    ef."AutoUpdateDefaultInView",
    ef."AutoUpdateCategory",
    ef."AutoUpdateDisplayName",
    ef."AutoUpdateIncludeInUserSearchAPI",
    ef."Encrypt",
    ef."EncryptionKeyID",
    ef."AllowDecryptInAPI",
    ef."SendEncryptedValue",
    ef."IsSoftPrimaryKey",
    ef."IsSoftForeignKey",
    ef."RelatedEntityJoinFields",
    ef."JSONType",
    ef."JSONTypeIsArray",
    ef."JSONTypeDefinition",
    ef."UserSearchPredicateAPI",
    ef."AutoUpdateUserSearchPredicate",
    ef."AutoUpdateFullTextSearch",
    ef."AutoUpdateExtendedType",
    ef."IsComputed",
    ef."FieldCodeName",
    e."Name" AS "Entity",
    e."SchemaName",
    e."BaseTable",
    e."BaseView",
    e."CodeName" AS "EntityCodeName",
    e."ClassName" AS "EntityClassName",
    re."Name" AS "RelatedEntity",
    re."SchemaName" AS "RelatedEntitySchemaName",
    re."BaseTable" AS "RelatedEntityBaseTable",
    re."BaseView" AS "RelatedEntityBaseView",
    re."CodeName" AS "RelatedEntityCodeName",
    re."ClassName" AS "RelatedEntityClassName",
    ef."EmbeddedRecord",
    ef."Configuration",
    ef."RelatedEntityFilter",
    ef."RelatedEntityOrderBy"
   FROM __mj."EntityField" ef
     JOIN __mj."vwEntities" e ON ef."EntityID" = e."ID"
     LEFT JOIN __mj."vwEntities" re ON ef."RelatedEntityID" = re."ID";

GRANT SELECT ON __mj."vwEntityFields" TO "cdp_UI";
GRANT SELECT ON __mj."vwEntityFields" TO "cdp_Developer";
GRANT SELECT ON __mj."vwEntityFields" TO "cdp_Integration";

-- ── 3. Restore missing EntityField rows (canonical SQL Server GUIDs) ─────────
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM __mj."EntityField"
    WHERE "ID" = '0ca35a65-cf53-4b82-b4ad-e1f7fce6fdec'
       OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'EnableFieldLevelSecurity')
  ) THEN
    INSERT INTO __mj."EntityField" (
      "ID", "EntityID", "Sequence", "Name", "DisplayName", "Description",
      "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue",
      "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed",
      "RelatedEntityID", "RelatedEntityFieldName", "IsNameField",
      "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView",
      "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType",
      "__mj_CreatedAt", "__mj_UpdatedAt"
    ) VALUES (
      '0ca35a65-cf53-4b82-b4ad-e1f7fce6fdec',
      'E0238F34-2837-EF11-86D4-6045BDEE16E6', -- MJ: Entities
      (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6'),
      'EnableFieldLevelSecurity',
      'Enable Field Level Security',
      'When 1, field-level (column-level) security is enforced for this entity and every enforcement point consults EntityFieldPermission rows. When 0 (the default), field-level security is off entirely and any existing permission rows are retained but inactive. Enabling snapshots the entity''s current entity-level permissions into per-field rows, so turning it on changes no behavior until an administrator tightens a field; disabling preserves the rows so re-enabling does not lose the configuration.',
      'bit', 1, 1, 0, FALSE, '(0)',
      FALSE, TRUE, FALSE, FALSE,
      NULL, NULL, FALSE,
      FALSE, FALSE,
      FALSE, FALSE, FALSE, 'Search',
      NOW(), NOW()
    );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM __mj."EntityField"
    WHERE "ID" = '3c919dae-c8e3-46be-a0b7-a7c96b56dfa8'
       OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'ExternalDataSourceID')
  ) THEN
    INSERT INTO __mj."EntityField" (
      "ID", "EntityID", "Sequence", "Name", "DisplayName", "Description",
      "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue",
      "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed",
      "RelatedEntityID", "RelatedEntityFieldName", "IsNameField",
      "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView",
      "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType",
      "__mj_CreatedAt", "__mj_UpdatedAt"
    ) VALUES (
      '3c919dae-c8e3-46be-a0b7-a7c96b56dfa8',
      'E0238F34-2837-EF11-86D4-6045BDEE16E6', -- MJ: Entities
      (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6'),
      'ExternalDataSourceID',
      'External Data Source',
      NULL,
      'uniqueidentifier', 16, 0, 0, TRUE, NULL,
      FALSE, TRUE, FALSE, FALSE,
      '078E485B-0CC4-4E2A-ADB8-52FE8E571E88', 'ID', FALSE,
      FALSE, TRUE,
      FALSE, FALSE, FALSE, 'Search',
      NOW(), NOW()
    );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM __mj."EntityField"
    WHERE "ID" = 'f1ec0ed5-1bfa-4170-8ab5-67d57e63375e'
       OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'ExternalObjectName')
  ) THEN
    INSERT INTO __mj."EntityField" (
      "ID", "EntityID", "Sequence", "Name", "DisplayName", "Description",
      "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue",
      "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed",
      "RelatedEntityID", "RelatedEntityFieldName", "IsNameField",
      "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView",
      "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType",
      "__mj_CreatedAt", "__mj_UpdatedAt"
    ) VALUES (
      'f1ec0ed5-1bfa-4170-8ab5-67d57e63375e',
      'E0238F34-2837-EF11-86D4-6045BDEE16E6', -- MJ: Entities
      (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6'),
      'ExternalObjectName',
      'External Object Name',
      'Remote object name (table / view / collection) on the external system that backs this entity. Resolved against the data source DefaultSchema/DefaultDatabase when unqualified. Only meaningful when ExternalDataSourceID is set.',
      'nvarchar', 510, 0, 0, TRUE, NULL,
      FALSE, TRUE, FALSE, FALSE,
      NULL, NULL, FALSE,
      FALSE, FALSE,
      FALSE, FALSE, FALSE, 'Search',
      NOW(), NOW()
    );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM __mj."EntityField"
    WHERE "ID" = 'd66d3ff4-b743-4b07-a0a3-3491db80dc88'
       OR ("EntityID" = 'DF238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'RelatedEntityFilter')
  ) THEN
    INSERT INTO __mj."EntityField" (
      "ID", "EntityID", "Sequence", "Name", "DisplayName", "Description",
      "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue",
      "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed",
      "RelatedEntityID", "RelatedEntityFieldName", "IsNameField",
      "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView",
      "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType",
      "__mj_CreatedAt", "__mj_UpdatedAt"
    ) VALUES (
      'd66d3ff4-b743-4b07-a0a3-3491db80dc88',
      'DF238F34-2837-EF11-86D4-6045BDEE16E6', -- MJ: Entity Fields
      (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF238F34-2837-EF11-86D4-6045BDEE16E6'),
      'RelatedEntityFilter',
      'Related Entity Filter',
      'Optional SQL WHERE fragment applied to every lookup on this foreign key (e.g. Status = ''Active''), AND-ed with whatever the user types, on both the browse list and the search path. Lets a picker be scoped from metadata rather than from every form template that renders the field. Authored by hand — CodeGen never derives or overwrites it. NULL means no filter, which is the pre-feature behaviour.',
      'nvarchar', -1, 0, 0, TRUE, NULL,
      FALSE, TRUE, FALSE, FALSE,
      NULL, NULL, FALSE,
      FALSE, FALSE,
      FALSE, FALSE, FALSE, 'Search',
      NOW(), NOW()
    );
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM __mj."EntityField"
    WHERE "ID" = 'c0cfaf1e-d95b-4b46-996f-d00adfb2d31a'
       OR ("EntityID" = 'DF238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'RelatedEntityOrderBy')
  ) THEN
    INSERT INTO __mj."EntityField" (
      "ID", "EntityID", "Sequence", "Name", "DisplayName", "Description",
      "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue",
      "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed",
      "RelatedEntityID", "RelatedEntityFieldName", "IsNameField",
      "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView",
      "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType",
      "__mj_CreatedAt", "__mj_UpdatedAt"
    ) VALUES (
      'c0cfaf1e-d95b-4b46-996f-d00adfb2d31a',
      'DF238F34-2837-EF11-86D4-6045BDEE16E6', -- MJ: Entity Fields
      (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DF238F34-2837-EF11-86D4-6045BDEE16E6'),
      'RelatedEntityOrderBy',
      'Related Entity Order By',
      'Optional ORDER BY fragment for the empty-query browse list on this foreign key, e.g. [Name] or [LastActivityDate] DESC. Does not affect the typed-query path, which is ordered by search relevance. Authored by hand — CodeGen never derives or overwrites it. NULL means order by the related entity''s name field.',
      'nvarchar', 1000, 0, 0, TRUE, NULL,
      FALSE, TRUE, FALSE, FALSE,
      NULL, NULL, FALSE,
      FALSE, FALSE,
      FALSE, FALSE, FALSE, 'Search',
      NOW(), NOW()
    );
  END IF;
END $$;

-- ── 4. Update spCreateEntity and spUpdateEntity to persist FLS & metadata cols
CREATE OR REPLACE FUNCTION "__mj"."spCreateEntity"(p_data JSONB)
RETURNS SETOF "__mj"."vwEntities"
AS $$
DECLARE
    v_id UUID;
    v_field_name TEXT;
    v_cast_expr  TEXT;
    v_col_list   TEXT;
    v_val_list   TEXT;
    v_sql        TEXT;
BEGIN
    IF p_data ? 'ID' THEN
        v_id := (p_data->>'ID')::UUID;
    ELSE
        v_id := gen_random_uuid();
    END IF;

    v_col_list := quote_ident('ID');
    v_val_list := quote_literal(v_id) || '::UUID';

    FOREACH v_field_name IN ARRAY ARRAY[
        'ParentID', 'Name', 'NameSuffix', 'Description', 'AutoUpdateDescription',
        'BaseView', 'BaseViewGenerated', 'VirtualEntity', 'TrackRecordChanges',
        'AuditRecordAccess', 'AuditViewRuns', 'IncludeInAPI', 'AllowAllRowsAPI',
        'AllowUpdateAPI', 'AllowCreateAPI', 'AllowDeleteAPI', 'CustomResolverAPI',
        'AllowUserSearchAPI', 'FullTextSearchEnabled', 'FullTextCatalog',
        'FullTextCatalogGenerated', 'FullTextIndex', 'FullTextIndexGenerated',
        'FullTextSearchFunction', 'FullTextSearchFunctionGenerated', 'UserViewMaxRows',
        'spCreate', 'spUpdate', 'spDelete', 'spCreateGenerated', 'spUpdateGenerated',
        'spDeleteGenerated', 'CascadeDeletes', 'DeleteType', 'AllowRecordMerge',
        'spMatch', 'RelationshipDefaultDisplayType', 'UserFormGenerated',
        'EntityObjectSubclassName', 'EntityObjectSubclassImport',
        'PreferredCommunicationField', 'Icon', 'ScopeDefault', 'RowsToPackWithSchema',
        'RowsToPackSampleMethod', 'RowsToPackSampleCount', 'RowsToPackSampleOrder',
        'AutoRowCountFrequency', 'RowCount', 'RowCountRunAt', 'Status', 'DisplayName',
        'AllowMultipleSubtypes', 'AutoUpdateFullTextSearch',
        'AutoUpdateAllowUserSearchAPI', 'TrustServerCacheCompletely',
        'SupportsGeoCoding', 'AutoUpdateSupportsGeoCoding', 'AllowCaching',
        'DetectExternalChanges', 'ExternalDataSourceID', 'ExternalObjectName',
        'GeneratedBaseViewName', 'AllowDirectSQLInsert', 'AllowDirectSQLUpdate',
        'AllowDirectSQLDelete', 'Configuration', 'SubtypeSelector',
        'AutoUpdateDisplayName', 'EnableFieldLevelSecurity'
    ]
    LOOP
        IF p_data ? v_field_name THEN
            v_cast_expr := CASE v_field_name
        WHEN 'ParentID' THEN '($1->>''ParentID'')::UUID'
        WHEN 'Name' THEN '($1->>''Name'')'
        WHEN 'NameSuffix' THEN '($1->>''NameSuffix'')'
        WHEN 'Description' THEN '($1->>''Description'')'
        WHEN 'AutoUpdateDescription' THEN 'COALESCE(($1->>''AutoUpdateDescription'')::BOOLEAN, TRUE)'
        WHEN 'BaseView' THEN '($1->>''BaseView'')'
        WHEN 'BaseViewGenerated' THEN 'COALESCE(($1->>''BaseViewGenerated'')::BOOLEAN, TRUE)'
        WHEN 'VirtualEntity' THEN 'COALESCE(($1->>''VirtualEntity'')::BOOLEAN, FALSE)'
        WHEN 'TrackRecordChanges' THEN 'COALESCE(($1->>''TrackRecordChanges'')::BOOLEAN, TRUE)'
        WHEN 'AuditRecordAccess' THEN 'COALESCE(($1->>''AuditRecordAccess'')::BOOLEAN, TRUE)'
        WHEN 'AuditViewRuns' THEN 'COALESCE(($1->>''AuditViewRuns'')::BOOLEAN, TRUE)'
        WHEN 'IncludeInAPI' THEN 'COALESCE(($1->>''IncludeInAPI'')::BOOLEAN, FALSE)'
        WHEN 'AllowAllRowsAPI' THEN 'COALESCE(($1->>''AllowAllRowsAPI'')::BOOLEAN, FALSE)'
        WHEN 'AllowUpdateAPI' THEN 'COALESCE(($1->>''AllowUpdateAPI'')::BOOLEAN, FALSE)'
        WHEN 'AllowCreateAPI' THEN 'COALESCE(($1->>''AllowCreateAPI'')::BOOLEAN, FALSE)'
        WHEN 'AllowDeleteAPI' THEN 'COALESCE(($1->>''AllowDeleteAPI'')::BOOLEAN, FALSE)'
        WHEN 'CustomResolverAPI' THEN 'COALESCE(($1->>''CustomResolverAPI'')::BOOLEAN, FALSE)'
        WHEN 'AllowUserSearchAPI' THEN 'COALESCE(($1->>''AllowUserSearchAPI'')::BOOLEAN, FALSE)'
        WHEN 'FullTextSearchEnabled' THEN 'COALESCE(($1->>''FullTextSearchEnabled'')::BOOLEAN, FALSE)'
        WHEN 'FullTextCatalog' THEN '($1->>''FullTextCatalog'')'
        WHEN 'FullTextCatalogGenerated' THEN 'COALESCE(($1->>''FullTextCatalogGenerated'')::BOOLEAN, TRUE)'
        WHEN 'FullTextIndex' THEN '($1->>''FullTextIndex'')'
        WHEN 'FullTextIndexGenerated' THEN 'COALESCE(($1->>''FullTextIndexGenerated'')::BOOLEAN, TRUE)'
        WHEN 'FullTextSearchFunction' THEN '($1->>''FullTextSearchFunction'')'
        WHEN 'FullTextSearchFunctionGenerated' THEN 'COALESCE(($1->>''FullTextSearchFunctionGenerated'')::BOOLEAN, TRUE)'
        WHEN 'UserViewMaxRows' THEN '($1->>''UserViewMaxRows'')::INT'
        WHEN 'spCreate' THEN '($1->>''spCreate'')'
        WHEN 'spUpdate' THEN '($1->>''spUpdate'')'
        WHEN 'spDelete' THEN '($1->>''spDelete'')'
        WHEN 'spCreateGenerated' THEN 'COALESCE(($1->>''spCreateGenerated'')::BOOLEAN, TRUE)'
        WHEN 'spUpdateGenerated' THEN 'COALESCE(($1->>''spUpdateGenerated'')::BOOLEAN, TRUE)'
        WHEN 'spDeleteGenerated' THEN 'COALESCE(($1->>''spDeleteGenerated'')::BOOLEAN, TRUE)'
        WHEN 'CascadeDeletes' THEN 'COALESCE(($1->>''CascadeDeletes'')::BOOLEAN, FALSE)'
        WHEN 'DeleteType' THEN 'COALESCE(($1->>''DeleteType''), ''Hard'')'
        WHEN 'AllowRecordMerge' THEN 'COALESCE(($1->>''AllowRecordMerge'')::BOOLEAN, FALSE)'
        WHEN 'spMatch' THEN '($1->>''spMatch'')'
        WHEN 'RelationshipDefaultDisplayType' THEN 'COALESCE(($1->>''RelationshipDefaultDisplayType''), ''Search'')'
        WHEN 'UserFormGenerated' THEN 'COALESCE(($1->>''UserFormGenerated'')::BOOLEAN, TRUE)'
        WHEN 'EntityObjectSubclassName' THEN '($1->>''EntityObjectSubclassName'')'
        WHEN 'EntityObjectSubclassImport' THEN '($1->>''EntityObjectSubclassImport'')'
        WHEN 'PreferredCommunicationField' THEN '($1->>''PreferredCommunicationField'')'
        WHEN 'Icon' THEN '($1->>''Icon'')'
        WHEN 'ScopeDefault' THEN '($1->>''ScopeDefault'')'
        WHEN 'RowsToPackWithSchema' THEN 'COALESCE(($1->>''RowsToPackWithSchema''), ''None'')'
        WHEN 'RowsToPackSampleMethod' THEN 'COALESCE(($1->>''RowsToPackSampleMethod''), ''random'')'
        WHEN 'RowsToPackSampleCount' THEN 'COALESCE(($1->>''RowsToPackSampleCount'')::INT, 0)'
        WHEN 'RowsToPackSampleOrder' THEN '($1->>''RowsToPackSampleOrder'')'
        WHEN 'AutoRowCountFrequency' THEN '($1->>''AutoRowCountFrequency'')::INT'
        WHEN 'RowCount' THEN '($1->>''RowCount'')::BIGINT'
        WHEN 'RowCountRunAt' THEN '($1->>''RowCountRunAt'')::TIMESTAMPTZ'
        WHEN 'Status' THEN 'COALESCE(($1->>''Status''), ''Active'')'
        WHEN 'DisplayName' THEN '($1->>''DisplayName'')'
        WHEN 'AllowMultipleSubtypes' THEN 'COALESCE(($1->>''AllowMultipleSubtypes'')::BOOLEAN, FALSE)'
        WHEN 'AutoUpdateFullTextSearch' THEN 'COALESCE(($1->>''AutoUpdateFullTextSearch'')::BOOLEAN, TRUE)'
        WHEN 'AutoUpdateAllowUserSearchAPI' THEN 'COALESCE(($1->>''AutoUpdateAllowUserSearchAPI'')::BOOLEAN, TRUE)'
        WHEN 'TrustServerCacheCompletely' THEN 'COALESCE(($1->>''TrustServerCacheCompletely'')::BOOLEAN, TRUE)'
        WHEN 'SupportsGeoCoding' THEN 'COALESCE(($1->>''SupportsGeoCoding'')::BOOLEAN, FALSE)'
        WHEN 'AutoUpdateSupportsGeoCoding' THEN 'COALESCE(($1->>''AutoUpdateSupportsGeoCoding'')::BOOLEAN, TRUE)'
        WHEN 'AllowCaching' THEN 'COALESCE(($1->>''AllowCaching'')::BOOLEAN, FALSE)'
        WHEN 'DetectExternalChanges' THEN 'COALESCE(($1->>''DetectExternalChanges'')::BOOLEAN, FALSE)'
        WHEN 'ExternalDataSourceID' THEN '($1->>''ExternalDataSourceID'')::UUID'
        WHEN 'ExternalObjectName' THEN '($1->>''ExternalObjectName'')'
        WHEN 'GeneratedBaseViewName' THEN '($1->>''GeneratedBaseViewName'')'
        WHEN 'AllowDirectSQLInsert' THEN 'COALESCE(($1->>''AllowDirectSQLInsert'')::BOOLEAN, FALSE)'
        WHEN 'AllowDirectSQLUpdate' THEN 'COALESCE(($1->>''AllowDirectSQLUpdate'')::BOOLEAN, FALSE)'
        WHEN 'AllowDirectSQLDelete' THEN 'COALESCE(($1->>''AllowDirectSQLDelete'')::BOOLEAN, FALSE)'
        WHEN 'Configuration' THEN '($1->>''Configuration'')'
        WHEN 'SubtypeSelector' THEN '($1->>''SubtypeSelector'')'
        WHEN 'AutoUpdateDisplayName' THEN 'COALESCE(($1->>''AutoUpdateDisplayName'')::BOOLEAN, TRUE)'
        WHEN 'EnableFieldLevelSecurity' THEN 'COALESCE(($1->>''EnableFieldLevelSecurity'')::BOOLEAN, FALSE)'
            END;
            v_col_list := v_col_list || ', ' || quote_ident(v_field_name);
            v_val_list := v_val_list || ', ' || v_cast_expr;
        END IF;
    END LOOP;

    v_sql := format(
        'INSERT INTO "__mj"."Entity" (%s) VALUES (%s)',
        v_col_list,
        v_val_list
    );
    EXECUTE v_sql USING p_data;

    RETURN QUERY
    SELECT * FROM "__mj"."vwEntities"
    WHERE "ID" = v_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateEntity"(JSONB) TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateEntity"(JSONB) TO "cdp_Integration";

CREATE OR REPLACE FUNCTION "__mj"."spUpdateEntity"(p_data JSONB)
RETURNS SETOF "__mj"."vwEntities"
AS $$
DECLARE
    v_id UUID := (p_data->>'ID')::UUID;
    v_updated_count INTEGER;
BEGIN
    IF p_data IS NULL OR NOT (p_data ? 'ID') THEN
        RAISE EXCEPTION 'spUpdateEntity: p_data must include "ID"';
    END IF;

    UPDATE "__mj"."Entity"
    SET
        "ParentID" = CASE WHEN p_data ? 'ParentID' THEN (p_data->>'ParentID')::UUID ELSE "ParentID" END,
        "Name" = CASE WHEN p_data ? 'Name' THEN (p_data->>'Name') ELSE "Name" END,
        "NameSuffix" = CASE WHEN p_data ? 'NameSuffix' THEN (p_data->>'NameSuffix') ELSE "NameSuffix" END,
        "Description" = CASE WHEN p_data ? 'Description' THEN (p_data->>'Description') ELSE "Description" END,
        "AutoUpdateDescription" = CASE WHEN p_data ? 'AutoUpdateDescription' THEN (p_data->>'AutoUpdateDescription')::BOOLEAN ELSE "AutoUpdateDescription" END,
        "BaseView" = CASE WHEN p_data ? 'BaseView' THEN (p_data->>'BaseView') ELSE "BaseView" END,
        "BaseViewGenerated" = CASE WHEN p_data ? 'BaseViewGenerated' THEN (p_data->>'BaseViewGenerated')::BOOLEAN ELSE "BaseViewGenerated" END,
        "VirtualEntity" = CASE WHEN p_data ? 'VirtualEntity' THEN (p_data->>'VirtualEntity')::BOOLEAN ELSE "VirtualEntity" END,
        "TrackRecordChanges" = CASE WHEN p_data ? 'TrackRecordChanges' THEN (p_data->>'TrackRecordChanges')::BOOLEAN ELSE "TrackRecordChanges" END,
        "AuditRecordAccess" = CASE WHEN p_data ? 'AuditRecordAccess' THEN (p_data->>'AuditRecordAccess')::BOOLEAN ELSE "AuditRecordAccess" END,
        "AuditViewRuns" = CASE WHEN p_data ? 'AuditViewRuns' THEN (p_data->>'AuditViewRuns')::BOOLEAN ELSE "AuditViewRuns" END,
        "IncludeInAPI" = CASE WHEN p_data ? 'IncludeInAPI' THEN (p_data->>'IncludeInAPI')::BOOLEAN ELSE "IncludeInAPI" END,
        "AllowAllRowsAPI" = CASE WHEN p_data ? 'AllowAllRowsAPI' THEN (p_data->>'AllowAllRowsAPI')::BOOLEAN ELSE "AllowAllRowsAPI" END,
        "AllowUpdateAPI" = CASE WHEN p_data ? 'AllowUpdateAPI' THEN (p_data->>'AllowUpdateAPI')::BOOLEAN ELSE "AllowUpdateAPI" END,
        "AllowCreateAPI" = CASE WHEN p_data ? 'AllowCreateAPI' THEN (p_data->>'AllowCreateAPI')::BOOLEAN ELSE "AllowCreateAPI" END,
        "AllowDeleteAPI" = CASE WHEN p_data ? 'AllowDeleteAPI' THEN (p_data->>'AllowDeleteAPI')::BOOLEAN ELSE "AllowDeleteAPI" END,
        "CustomResolverAPI" = CASE WHEN p_data ? 'CustomResolverAPI' THEN (p_data->>'CustomResolverAPI')::BOOLEAN ELSE "CustomResolverAPI" END,
        "AllowUserSearchAPI" = CASE WHEN p_data ? 'AllowUserSearchAPI' THEN (p_data->>'AllowUserSearchAPI')::BOOLEAN ELSE "AllowUserSearchAPI" END,
        "FullTextSearchEnabled" = CASE WHEN p_data ? 'FullTextSearchEnabled' THEN (p_data->>'FullTextSearchEnabled')::BOOLEAN ELSE "FullTextSearchEnabled" END,
        "FullTextCatalog" = CASE WHEN p_data ? 'FullTextCatalog' THEN (p_data->>'FullTextCatalog') ELSE "FullTextCatalog" END,
        "FullTextCatalogGenerated" = CASE WHEN p_data ? 'FullTextCatalogGenerated' THEN (p_data->>'FullTextCatalogGenerated')::BOOLEAN ELSE "FullTextCatalogGenerated" END,
        "FullTextIndex" = CASE WHEN p_data ? 'FullTextIndex' THEN (p_data->>'FullTextIndex') ELSE "FullTextIndex" END,
        "FullTextIndexGenerated" = CASE WHEN p_data ? 'FullTextIndexGenerated' THEN (p_data->>'FullTextIndexGenerated')::BOOLEAN ELSE "FullTextIndexGenerated" END,
        "FullTextSearchFunction" = CASE WHEN p_data ? 'FullTextSearchFunction' THEN (p_data->>'FullTextSearchFunction') ELSE "FullTextSearchFunction" END,
        "FullTextSearchFunctionGenerated" = CASE WHEN p_data ? 'FullTextSearchFunctionGenerated' THEN (p_data->>'FullTextSearchFunctionGenerated')::BOOLEAN ELSE "FullTextSearchFunctionGenerated" END,
        "UserViewMaxRows" = CASE WHEN p_data ? 'UserViewMaxRows' THEN (p_data->>'UserViewMaxRows')::INT ELSE "UserViewMaxRows" END,
        "spCreate" = CASE WHEN p_data ? 'spCreate' THEN (p_data->>'spCreate') ELSE "spCreate" END,
        "spUpdate" = CASE WHEN p_data ? 'spUpdate' THEN (p_data->>'spUpdate') ELSE "spUpdate" END,
        "spDelete" = CASE WHEN p_data ? 'spDelete' THEN (p_data->>'spDelete') ELSE "spDelete" END,
        "spCreateGenerated" = CASE WHEN p_data ? 'spCreateGenerated' THEN (p_data->>'spCreateGenerated')::BOOLEAN ELSE "spCreateGenerated" END,
        "spUpdateGenerated" = CASE WHEN p_data ? 'spUpdateGenerated' THEN (p_data->>'spUpdateGenerated')::BOOLEAN ELSE "spUpdateGenerated" END,
        "spDeleteGenerated" = CASE WHEN p_data ? 'spDeleteGenerated' THEN (p_data->>'spDeleteGenerated')::BOOLEAN ELSE "spDeleteGenerated" END,
        "CascadeDeletes" = CASE WHEN p_data ? 'CascadeDeletes' THEN (p_data->>'CascadeDeletes')::BOOLEAN ELSE "CascadeDeletes" END,
        "DeleteType" = CASE WHEN p_data ? 'DeleteType' THEN (p_data->>'DeleteType') ELSE "DeleteType" END,
        "AllowRecordMerge" = CASE WHEN p_data ? 'AllowRecordMerge' THEN (p_data->>'AllowRecordMerge')::BOOLEAN ELSE "AllowRecordMerge" END,
        "spMatch" = CASE WHEN p_data ? 'spMatch' THEN (p_data->>'spMatch') ELSE "spMatch" END,
        "RelationshipDefaultDisplayType" = CASE WHEN p_data ? 'RelationshipDefaultDisplayType' THEN (p_data->>'RelationshipDefaultDisplayType') ELSE "RelationshipDefaultDisplayType" END,
        "UserFormGenerated" = CASE WHEN p_data ? 'UserFormGenerated' THEN (p_data->>'UserFormGenerated')::BOOLEAN ELSE "UserFormGenerated" END,
        "EntityObjectSubclassName" = CASE WHEN p_data ? 'EntityObjectSubclassName' THEN (p_data->>'EntityObjectSubclassName') ELSE "EntityObjectSubclassName" END,
        "EntityObjectSubclassImport" = CASE WHEN p_data ? 'EntityObjectSubclassImport' THEN (p_data->>'EntityObjectSubclassImport') ELSE "EntityObjectSubclassImport" END,
        "PreferredCommunicationField" = CASE WHEN p_data ? 'PreferredCommunicationField' THEN (p_data->>'PreferredCommunicationField') ELSE "PreferredCommunicationField" END,
        "Icon" = CASE WHEN p_data ? 'Icon' THEN (p_data->>'Icon') ELSE "Icon" END,
        "ScopeDefault" = CASE WHEN p_data ? 'ScopeDefault' THEN (p_data->>'ScopeDefault') ELSE "ScopeDefault" END,
        "RowsToPackWithSchema" = CASE WHEN p_data ? 'RowsToPackWithSchema' THEN (p_data->>'RowsToPackWithSchema') ELSE "RowsToPackWithSchema" END,
        "RowsToPackSampleMethod" = CASE WHEN p_data ? 'RowsToPackSampleMethod' THEN (p_data->>'RowsToPackSampleMethod') ELSE "RowsToPackSampleMethod" END,
        "RowsToPackSampleCount" = CASE WHEN p_data ? 'RowsToPackSampleCount' THEN (p_data->>'RowsToPackSampleCount')::INT ELSE "RowsToPackSampleCount" END,
        "RowsToPackSampleOrder" = CASE WHEN p_data ? 'RowsToPackSampleOrder' THEN (p_data->>'RowsToPackSampleOrder') ELSE "RowsToPackSampleOrder" END,
        "AutoRowCountFrequency" = CASE WHEN p_data ? 'AutoRowCountFrequency' THEN (p_data->>'AutoRowCountFrequency')::INT ELSE "AutoRowCountFrequency" END,
        "RowCount" = CASE WHEN p_data ? 'RowCount' THEN (p_data->>'RowCount')::BIGINT ELSE "RowCount" END,
        "RowCountRunAt" = CASE WHEN p_data ? 'RowCountRunAt' THEN (p_data->>'RowCountRunAt')::TIMESTAMPTZ ELSE "RowCountRunAt" END,
        "Status" = CASE WHEN p_data ? 'Status' THEN (p_data->>'Status') ELSE "Status" END,
        "DisplayName" = CASE WHEN p_data ? 'DisplayName' THEN (p_data->>'DisplayName') ELSE "DisplayName" END,
        "AllowMultipleSubtypes" = CASE WHEN p_data ? 'AllowMultipleSubtypes' THEN (p_data->>'AllowMultipleSubtypes')::BOOLEAN ELSE "AllowMultipleSubtypes" END,
        "AutoUpdateFullTextSearch" = CASE WHEN p_data ? 'AutoUpdateFullTextSearch' THEN (p_data->>'AutoUpdateFullTextSearch')::BOOLEAN ELSE "AutoUpdateFullTextSearch" END,
        "AutoUpdateAllowUserSearchAPI" = CASE WHEN p_data ? 'AutoUpdateAllowUserSearchAPI' THEN (p_data->>'AutoUpdateAllowUserSearchAPI')::BOOLEAN ELSE "AutoUpdateAllowUserSearchAPI" END,
        "TrustServerCacheCompletely" = CASE WHEN p_data ? 'TrustServerCacheCompletely' THEN (p_data->>'TrustServerCacheCompletely')::BOOLEAN ELSE "TrustServerCacheCompletely" END,
        "SupportsGeoCoding" = CASE WHEN p_data ? 'SupportsGeoCoding' THEN (p_data->>'SupportsGeoCoding')::BOOLEAN ELSE "SupportsGeoCoding" END,
        "AutoUpdateSupportsGeoCoding" = CASE WHEN p_data ? 'AutoUpdateSupportsGeoCoding' THEN (p_data->>'AutoUpdateSupportsGeoCoding')::BOOLEAN ELSE "AutoUpdateSupportsGeoCoding" END,
        "AllowCaching" = CASE WHEN p_data ? 'AllowCaching' THEN (p_data->>'AllowCaching')::BOOLEAN ELSE "AllowCaching" END,
        "DetectExternalChanges" = CASE WHEN p_data ? 'DetectExternalChanges' THEN (p_data->>'DetectExternalChanges')::BOOLEAN ELSE "DetectExternalChanges" END,
        "ExternalDataSourceID" = CASE WHEN p_data ? 'ExternalDataSourceID' THEN (p_data->>'ExternalDataSourceID')::UUID ELSE "ExternalDataSourceID" END,
        "ExternalObjectName" = CASE WHEN p_data ? 'ExternalObjectName' THEN (p_data->>'ExternalObjectName') ELSE "ExternalObjectName" END,
        "GeneratedBaseViewName" = CASE WHEN p_data ? 'GeneratedBaseViewName' THEN (p_data->>'GeneratedBaseViewName') ELSE "GeneratedBaseViewName" END,
        "AllowDirectSQLInsert" = CASE WHEN p_data ? 'AllowDirectSQLInsert' THEN (p_data->>'AllowDirectSQLInsert')::BOOLEAN ELSE "AllowDirectSQLInsert" END,
        "AllowDirectSQLUpdate" = CASE WHEN p_data ? 'AllowDirectSQLUpdate' THEN (p_data->>'AllowDirectSQLUpdate')::BOOLEAN ELSE "AllowDirectSQLUpdate" END,
        "AllowDirectSQLDelete" = CASE WHEN p_data ? 'AllowDirectSQLDelete' THEN (p_data->>'AllowDirectSQLDelete')::BOOLEAN ELSE "AllowDirectSQLDelete" END,
        "Configuration" = CASE WHEN p_data ? 'Configuration' THEN (p_data->>'Configuration') ELSE "Configuration" END,
        "SubtypeSelector" = CASE WHEN p_data ? 'SubtypeSelector' THEN (p_data->>'SubtypeSelector') ELSE "SubtypeSelector" END,
        "AutoUpdateDisplayName" = CASE WHEN p_data ? 'AutoUpdateDisplayName' THEN (p_data->>'AutoUpdateDisplayName')::BOOLEAN ELSE "AutoUpdateDisplayName" END,
        "EnableFieldLevelSecurity" = CASE WHEN p_data ? 'EnableFieldLevelSecurity' THEN (p_data->>'EnableFieldLevelSecurity')::BOOLEAN ELSE "EnableFieldLevelSecurity" END,
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = v_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        RETURN;
    END IF;

    RETURN QUERY
    SELECT * FROM "__mj"."vwEntities"
    WHERE "ID" = v_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateEntity"(JSONB) TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateEntity"(JSONB) TO "cdp_Integration";
