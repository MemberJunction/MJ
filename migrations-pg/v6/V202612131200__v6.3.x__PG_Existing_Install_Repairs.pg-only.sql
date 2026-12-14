-- ============================================================================
-- PostgreSQL only, written by hand (not converter output). Issue #6570.
--
-- Three repairs that a PostgreSQL database needs and that no earlier migration makes.
-- SQL Server has neither problem, so there is no T-SQL file (same as V202612101000).
--
-- 1. Restores 8 virtual EntityField rows that a database upgraded from 6.1.x, 6.2.x or
--    6.3.0-edge.0 is missing: ParentIDDepth/Path/IsLeaf/ChildCount of MJ: AI Agent Categories
--    and MJ: Artifact Types. V202608201800 inserts them; R__RefreshMetadata deletes them at the
--    end of each 6.1.x/6.2.x/edge.0 run, because those releases' vwAIAgentCategories and
--    vwArtifactTypes do not have the columns; V202611271804 and V202611131724 add the columns
--    back but not the rows. A fresh install keeps them. V202612101000 restored the other 36 rows
--    of this kind; its list predates these two views. Values match a fresh install. A row is
--    skipped when its ID, or its EntityID and Name, already exists, so this does nothing on a
--    fresh install. Sequence is evaluated at apply time (migrations/CLAUDE.md); R__RefreshMetadata
--    then renumbers the entity from its view.
--
-- 2. Recreates 25 unique indexes and constraints with NULLS NOT DISTINCT (#5194). SQL Server
--    treats NULLs as equal in a unique index; PostgreSQL treats them as distinct unless told
--    otherwise, so each of these accepts duplicates on PostgreSQL that SQL Server refuses — for
--    example two Active Global form contributions for the same entity and key. Each one has a
--    nullable key column that its predicate does not exclude; the predicates are the same as on
--    SQL Server. They were converted before the converter emitted NULLS NOT DISTINCT
--    (SQLConverter ExpressionHelpers.ts). Names, columns and predicates are kept.
--    - An index already NULLS NOT DISTINCT is left alone.
--    - The name is matched case-insensitively: V202602171919 created UQ_OpenApp_Schema unquoted,
--      so a database installed before the v5.34 baseline has it as uq_openapp_schema. The index
--      is recreated under the name a fresh install has.
--    - The table is locked against writes (SHARE ROW EXCLUSIVE, held until the migration commits)
--      before the duplicate check, so a row written during the migration cannot slip in between
--      the check and the new index.
--    - If the table already holds rows that the new index would refuse, the index is left as it
--      is and a WARNING names it and the number of duplicate keys. No row is changed or deleted:
--      which duplicate to keep is the owner's decision. Re-run this block by hand after resolving
--      them.
--    - If a foreign key depends on the index (a customer or Open App table can reference one of
--      these columns), the index is left as it is with a WARNING; dropping it would need the
--      foreign key dropped too, which is the owner's call.
--    - An index of any other shape than CREATE takes back unchanged (INCLUDE columns,
--      expressions, DESC or NULLS FIRST/LAST, a non-btree method, a non-default operator class or
--      collation, a deferrable constraint) is left alone with a WARNING, so nothing a customer
--      changed is lost.
--    WARNINGs go to the PostgreSQL server log (log_min_messages defaults to warning); `mj migrate`
--    does not print server messages. scripts/pg-migrate-only-invariants.sql lists every index
--    still left NULLS DISTINCT.
--    NULLS NOT DISTINCT needs PostgreSQL 15 or later, as do the converter's own counterparts
--    (for example V202612041000).
--
-- 3. Gives back AllowsNull = false to 7 fields of the read-only virtual entity MJ: Latest Feature
--    Values. V202611231001 inserts them NOT NULL (the FeatureValue columns behind its view are
--    NOT NULL, as on SQL Server). Until this release R__RefreshMetadata copied AllowsNull from
--    information_schema for every entity, and a PostgreSQL view column always reports
--    is_nullable = YES, so it set them to true. The CodeGen field sync that R__RefreshMetadata now
--    runs skips virtual entities, as SQL Server's does, so it does not change them back.
-- ============================================================================

-- 1. Restore the 8 pruned hierarchy EntityField rows
DO $restore_pruned_hierarchy_fields$
DECLARE
  v_row JSONB;
BEGIN
  FOR v_row IN SELECT value FROM jsonb_array_elements('[
  {"ID": "ab7b5b47-1c6e-4b4a-9a10-b45f6a2ba774", "Name": "ParentIDDepth", "Type": "int", "Scale": 0, "Length": 4, "Status": "Active", "Encrypt": false, "Category": null, "CodeType": null, "EntityID": "6b8a7c62-c13b-4283-9c81-17d9233a4a69", "IsUnique": false, "JSONType": null, "Sequence": 25, "IsVirtual": true, "Precision": 10, "AllowsNull": true, "IsComputed": false, "Description": null, "DisplayName": "Parent ID Depth", "IsNameField": false, "DefaultValue": null, "ExtendedType": null, "IsPrimaryKey": false, "ScopeDefault": null, "AutoIncrement": false, "Configuration": null, "DefaultInView": false, "FieldCodeName": "ParentIDDepth", "ValueListType": "None", "AllowUpdateAPI": false, "EmbeddedRecord": null, "EncryptionKeyID": null, "JSONTypeIsArray": false, "RelatedEntityID": null, "IsSoftForeignKey": false, "IsSoftPrimaryKey": false, "ViewCellTemplate": null, "AllowDecryptInAPI": false, "AllowUpdateInView": true, "EntityIDFieldName": null, "AutoUpdateCategory": true, "DefaultColumnWidth": null, "JSONTypeDefinition": null, "SendEncryptedValue": false, "RelatedEntityFilter": null, "GeneratedFormSection": "Details", "RelatedEntityOrderBy": null, "AutoUpdateDescription": true, "AutoUpdateDisplayName": true, "AutoUpdateIsNameField": true, "FullTextSearchEnabled": false, "AutoUpdateExtendedType": true, "IncludeInGeneratedForm": true, "IncludeInUserSearchAPI": false, "RelatedEntityFieldName": null, "UserSearchPredicateAPI": "Contains", "ValuesToPackWithSchema": "Auto", "AutoUpdateDefaultInView": true, "RelatedEntityJoinFields": null, "AutoUpdateFullTextSearch": true, "RelatedEntityDisplayType": "Search", "UserSearchParamFormatAPI": null, "RelatedEntityNameFieldMap": null, "AutoUpdateRelatedEntityInfo": true, "AutoUpdateUserSearchPredicate": true, "AutoUpdateIncludeInUserSearchAPI": true, "IncludeRelatedEntityNameFieldInBaseView": false},
  {"ID": "c13019bf-aafa-41f7-9dcc-c5811a4e3db1", "Name": "ParentIDPath", "Type": "nvarchar", "Scale": 0, "Length": -1, "Status": "Active", "Encrypt": false, "Category": null, "CodeType": null, "EntityID": "6b8a7c62-c13b-4283-9c81-17d9233a4a69", "IsUnique": false, "JSONType": null, "Sequence": 39, "IsVirtual": true, "Precision": 0, "AllowsNull": true, "IsComputed": false, "Description": null, "DisplayName": "Parent ID Path", "IsNameField": false, "DefaultValue": null, "ExtendedType": null, "IsPrimaryKey": false, "ScopeDefault": null, "AutoIncrement": false, "Configuration": null, "DefaultInView": false, "FieldCodeName": "ParentIDPath", "ValueListType": "None", "AllowUpdateAPI": false, "EmbeddedRecord": null, "EncryptionKeyID": null, "JSONTypeIsArray": false, "RelatedEntityID": null, "IsSoftForeignKey": false, "IsSoftPrimaryKey": false, "ViewCellTemplate": null, "AllowDecryptInAPI": false, "AllowUpdateInView": true, "EntityIDFieldName": null, "AutoUpdateCategory": true, "DefaultColumnWidth": null, "JSONTypeDefinition": null, "SendEncryptedValue": false, "RelatedEntityFilter": null, "GeneratedFormSection": "Details", "RelatedEntityOrderBy": null, "AutoUpdateDescription": true, "AutoUpdateDisplayName": true, "AutoUpdateIsNameField": true, "FullTextSearchEnabled": false, "AutoUpdateExtendedType": true, "IncludeInGeneratedForm": true, "IncludeInUserSearchAPI": false, "RelatedEntityFieldName": null, "UserSearchPredicateAPI": "Contains", "ValuesToPackWithSchema": "Auto", "AutoUpdateDefaultInView": true, "RelatedEntityJoinFields": null, "AutoUpdateFullTextSearch": true, "RelatedEntityDisplayType": "Search", "UserSearchParamFormatAPI": null, "RelatedEntityNameFieldMap": null, "AutoUpdateRelatedEntityInfo": true, "AutoUpdateUserSearchPredicate": true, "AutoUpdateIncludeInUserSearchAPI": true, "IncludeRelatedEntityNameFieldInBaseView": false},
  {"ID": "dbbec8b6-3e78-4e17-84f5-bff8224ba257", "Name": "ParentIDIsLeaf", "Type": "bit", "Scale": 0, "Length": 1, "Status": "Active", "Encrypt": false, "Category": null, "CodeType": null, "EntityID": "6b8a7c62-c13b-4283-9c81-17d9233a4a69", "IsUnique": false, "JSONType": null, "Sequence": 54, "IsVirtual": true, "Precision": 1, "AllowsNull": true, "IsComputed": false, "Description": null, "DisplayName": "Parent ID Is Leaf", "IsNameField": false, "DefaultValue": null, "ExtendedType": null, "IsPrimaryKey": false, "ScopeDefault": null, "AutoIncrement": false, "Configuration": null, "DefaultInView": false, "FieldCodeName": "ParentIDIsLeaf", "ValueListType": "None", "AllowUpdateAPI": false, "EmbeddedRecord": null, "EncryptionKeyID": null, "JSONTypeIsArray": false, "RelatedEntityID": null, "IsSoftForeignKey": false, "IsSoftPrimaryKey": false, "ViewCellTemplate": null, "AllowDecryptInAPI": false, "AllowUpdateInView": true, "EntityIDFieldName": null, "AutoUpdateCategory": true, "DefaultColumnWidth": null, "JSONTypeDefinition": null, "SendEncryptedValue": false, "RelatedEntityFilter": null, "GeneratedFormSection": "Details", "RelatedEntityOrderBy": null, "AutoUpdateDescription": true, "AutoUpdateDisplayName": true, "AutoUpdateIsNameField": true, "FullTextSearchEnabled": false, "AutoUpdateExtendedType": true, "IncludeInGeneratedForm": true, "IncludeInUserSearchAPI": false, "RelatedEntityFieldName": null, "UserSearchPredicateAPI": "Contains", "ValuesToPackWithSchema": "Auto", "AutoUpdateDefaultInView": true, "RelatedEntityJoinFields": null, "AutoUpdateFullTextSearch": true, "RelatedEntityDisplayType": "Search", "UserSearchParamFormatAPI": null, "RelatedEntityNameFieldMap": null, "AutoUpdateRelatedEntityInfo": true, "AutoUpdateUserSearchPredicate": true, "AutoUpdateIncludeInUserSearchAPI": true, "IncludeRelatedEntityNameFieldInBaseView": false},
  {"ID": "1f2dbea9-f150-4565-b43a-75ef3b94f2bf", "Name": "ParentIDChildCount", "Type": "int", "Scale": 0, "Length": 4, "Status": "Active", "Encrypt": false, "Category": null, "CodeType": null, "EntityID": "6b8a7c62-c13b-4283-9c81-17d9233a4a69", "IsUnique": false, "JSONType": null, "Sequence": 70, "IsVirtual": true, "Precision": 10, "AllowsNull": true, "IsComputed": false, "Description": null, "DisplayName": "Parent ID Child Count", "IsNameField": false, "DefaultValue": null, "ExtendedType": null, "IsPrimaryKey": false, "ScopeDefault": null, "AutoIncrement": false, "Configuration": null, "DefaultInView": false, "FieldCodeName": "ParentIDChildCount", "ValueListType": "None", "AllowUpdateAPI": false, "EmbeddedRecord": null, "EncryptionKeyID": null, "JSONTypeIsArray": false, "RelatedEntityID": null, "IsSoftForeignKey": false, "IsSoftPrimaryKey": false, "ViewCellTemplate": null, "AllowDecryptInAPI": false, "AllowUpdateInView": true, "EntityIDFieldName": null, "AutoUpdateCategory": true, "DefaultColumnWidth": null, "JSONTypeDefinition": null, "SendEncryptedValue": false, "RelatedEntityFilter": null, "GeneratedFormSection": "Details", "RelatedEntityOrderBy": null, "AutoUpdateDescription": true, "AutoUpdateDisplayName": true, "AutoUpdateIsNameField": true, "FullTextSearchEnabled": false, "AutoUpdateExtendedType": true, "IncludeInGeneratedForm": true, "IncludeInUserSearchAPI": false, "RelatedEntityFieldName": null, "UserSearchPredicateAPI": "Contains", "ValuesToPackWithSchema": "Auto", "AutoUpdateDefaultInView": true, "RelatedEntityJoinFields": null, "AutoUpdateFullTextSearch": true, "RelatedEntityDisplayType": "Search", "UserSearchParamFormatAPI": null, "RelatedEntityNameFieldMap": null, "AutoUpdateRelatedEntityInfo": true, "AutoUpdateUserSearchPredicate": true, "AutoUpdateIncludeInUserSearchAPI": true, "IncludeRelatedEntityNameFieldInBaseView": false},
  {"ID": "38f08cc8-ae8f-41c2-891b-fe051416fe37", "Name": "ParentIDDepth", "Type": "int", "Scale": 0, "Length": 4, "Status": "Active", "Encrypt": false, "Category": null, "CodeType": null, "EntityID": "91797885-7128-4b71-8c4b-81c5fee24f38", "IsUnique": false, "JSONType": null, "Sequence": 37, "IsVirtual": true, "Precision": 10, "AllowsNull": true, "IsComputed": false, "Description": null, "DisplayName": "Parent ID Depth", "IsNameField": false, "DefaultValue": null, "ExtendedType": null, "IsPrimaryKey": false, "ScopeDefault": null, "AutoIncrement": false, "Configuration": null, "DefaultInView": false, "FieldCodeName": "ParentIDDepth", "ValueListType": "None", "AllowUpdateAPI": false, "EmbeddedRecord": null, "EncryptionKeyID": null, "JSONTypeIsArray": false, "RelatedEntityID": null, "IsSoftForeignKey": false, "IsSoftPrimaryKey": false, "ViewCellTemplate": null, "AllowDecryptInAPI": false, "AllowUpdateInView": true, "EntityIDFieldName": null, "AutoUpdateCategory": true, "DefaultColumnWidth": null, "JSONTypeDefinition": null, "SendEncryptedValue": false, "RelatedEntityFilter": null, "GeneratedFormSection": "Details", "RelatedEntityOrderBy": null, "AutoUpdateDescription": true, "AutoUpdateDisplayName": true, "AutoUpdateIsNameField": true, "FullTextSearchEnabled": false, "AutoUpdateExtendedType": true, "IncludeInGeneratedForm": true, "IncludeInUserSearchAPI": false, "RelatedEntityFieldName": null, "UserSearchPredicateAPI": "Contains", "ValuesToPackWithSchema": "Auto", "AutoUpdateDefaultInView": true, "RelatedEntityJoinFields": null, "AutoUpdateFullTextSearch": true, "RelatedEntityDisplayType": "Search", "UserSearchParamFormatAPI": null, "RelatedEntityNameFieldMap": null, "AutoUpdateRelatedEntityInfo": true, "AutoUpdateUserSearchPredicate": true, "AutoUpdateIncludeInUserSearchAPI": true, "IncludeRelatedEntityNameFieldInBaseView": false},
  {"ID": "a3b04001-1fc5-4706-85f6-99f4e4c474cc", "Name": "ParentIDPath", "Type": "nvarchar", "Scale": 0, "Length": -1, "Status": "Active", "Encrypt": false, "Category": null, "CodeType": null, "EntityID": "91797885-7128-4b71-8c4b-81c5fee24f38", "IsUnique": false, "JSONType": null, "Sequence": 57, "IsVirtual": true, "Precision": 0, "AllowsNull": true, "IsComputed": false, "Description": null, "DisplayName": "Parent ID Path", "IsNameField": false, "DefaultValue": null, "ExtendedType": null, "IsPrimaryKey": false, "ScopeDefault": null, "AutoIncrement": false, "Configuration": null, "DefaultInView": false, "FieldCodeName": "ParentIDPath", "ValueListType": "None", "AllowUpdateAPI": false, "EmbeddedRecord": null, "EncryptionKeyID": null, "JSONTypeIsArray": false, "RelatedEntityID": null, "IsSoftForeignKey": false, "IsSoftPrimaryKey": false, "ViewCellTemplate": null, "AllowDecryptInAPI": false, "AllowUpdateInView": true, "EntityIDFieldName": null, "AutoUpdateCategory": true, "DefaultColumnWidth": null, "JSONTypeDefinition": null, "SendEncryptedValue": false, "RelatedEntityFilter": null, "GeneratedFormSection": "Details", "RelatedEntityOrderBy": null, "AutoUpdateDescription": true, "AutoUpdateDisplayName": true, "AutoUpdateIsNameField": true, "FullTextSearchEnabled": false, "AutoUpdateExtendedType": true, "IncludeInGeneratedForm": true, "IncludeInUserSearchAPI": false, "RelatedEntityFieldName": null, "UserSearchPredicateAPI": "Contains", "ValuesToPackWithSchema": "Auto", "AutoUpdateDefaultInView": true, "RelatedEntityJoinFields": null, "AutoUpdateFullTextSearch": true, "RelatedEntityDisplayType": "Search", "UserSearchParamFormatAPI": null, "RelatedEntityNameFieldMap": null, "AutoUpdateRelatedEntityInfo": true, "AutoUpdateUserSearchPredicate": true, "AutoUpdateIncludeInUserSearchAPI": true, "IncludeRelatedEntityNameFieldInBaseView": false},
  {"ID": "1203e754-01a6-4227-84c5-114aae598a67", "Name": "ParentIDIsLeaf", "Type": "bit", "Scale": 0, "Length": 1, "Status": "Active", "Encrypt": false, "Category": null, "CodeType": null, "EntityID": "91797885-7128-4b71-8c4b-81c5fee24f38", "IsUnique": false, "JSONType": null, "Sequence": 78, "IsVirtual": true, "Precision": 1, "AllowsNull": true, "IsComputed": false, "Description": null, "DisplayName": "Parent ID Is Leaf", "IsNameField": false, "DefaultValue": null, "ExtendedType": null, "IsPrimaryKey": false, "ScopeDefault": null, "AutoIncrement": false, "Configuration": null, "DefaultInView": false, "FieldCodeName": "ParentIDIsLeaf", "ValueListType": "None", "AllowUpdateAPI": false, "EmbeddedRecord": null, "EncryptionKeyID": null, "JSONTypeIsArray": false, "RelatedEntityID": null, "IsSoftForeignKey": false, "IsSoftPrimaryKey": false, "ViewCellTemplate": null, "AllowDecryptInAPI": false, "AllowUpdateInView": true, "EntityIDFieldName": null, "AutoUpdateCategory": true, "DefaultColumnWidth": null, "JSONTypeDefinition": null, "SendEncryptedValue": false, "RelatedEntityFilter": null, "GeneratedFormSection": "Details", "RelatedEntityOrderBy": null, "AutoUpdateDescription": true, "AutoUpdateDisplayName": true, "AutoUpdateIsNameField": true, "FullTextSearchEnabled": false, "AutoUpdateExtendedType": true, "IncludeInGeneratedForm": true, "IncludeInUserSearchAPI": false, "RelatedEntityFieldName": null, "UserSearchPredicateAPI": "Contains", "ValuesToPackWithSchema": "Auto", "AutoUpdateDefaultInView": true, "RelatedEntityJoinFields": null, "AutoUpdateFullTextSearch": true, "RelatedEntityDisplayType": "Search", "UserSearchParamFormatAPI": null, "RelatedEntityNameFieldMap": null, "AutoUpdateRelatedEntityInfo": true, "AutoUpdateUserSearchPredicate": true, "AutoUpdateIncludeInUserSearchAPI": true, "IncludeRelatedEntityNameFieldInBaseView": false},
  {"ID": "57874d41-b03b-4164-90ba-ab5a47194644", "Name": "ParentIDChildCount", "Type": "int", "Scale": 0, "Length": 4, "Status": "Active", "Encrypt": false, "Category": null, "CodeType": null, "EntityID": "91797885-7128-4b71-8c4b-81c5fee24f38", "IsUnique": false, "JSONType": null, "Sequence": 100, "IsVirtual": true, "Precision": 10, "AllowsNull": true, "IsComputed": false, "Description": null, "DisplayName": "Parent ID Child Count", "IsNameField": false, "DefaultValue": null, "ExtendedType": null, "IsPrimaryKey": false, "ScopeDefault": null, "AutoIncrement": false, "Configuration": null, "DefaultInView": false, "FieldCodeName": "ParentIDChildCount", "ValueListType": "None", "AllowUpdateAPI": false, "EmbeddedRecord": null, "EncryptionKeyID": null, "JSONTypeIsArray": false, "RelatedEntityID": null, "IsSoftForeignKey": false, "IsSoftPrimaryKey": false, "ViewCellTemplate": null, "AllowDecryptInAPI": false, "AllowUpdateInView": true, "EntityIDFieldName": null, "AutoUpdateCategory": true, "DefaultColumnWidth": null, "JSONTypeDefinition": null, "SendEncryptedValue": false, "RelatedEntityFilter": null, "GeneratedFormSection": "Details", "RelatedEntityOrderBy": null, "AutoUpdateDescription": true, "AutoUpdateDisplayName": true, "AutoUpdateIsNameField": true, "FullTextSearchEnabled": false, "AutoUpdateExtendedType": true, "IncludeInGeneratedForm": true, "IncludeInUserSearchAPI": false, "RelatedEntityFieldName": null, "UserSearchPredicateAPI": "Contains", "ValuesToPackWithSchema": "Auto", "AutoUpdateDefaultInView": true, "RelatedEntityJoinFields": null, "AutoUpdateFullTextSearch": true, "RelatedEntityDisplayType": "Search", "UserSearchParamFormatAPI": null, "RelatedEntityNameFieldMap": null, "AutoUpdateRelatedEntityInfo": true, "AutoUpdateUserSearchPredicate": true, "AutoUpdateIncludeInUserSearchAPI": true, "IncludeRelatedEntityNameFieldInBaseView": false}
]'::jsonb) LOOP
    IF NOT EXISTS (
      SELECT 1 FROM __mj."EntityField"
       WHERE "ID" = (v_row->>'ID')::UUID
          OR ("EntityID" = (v_row->>'EntityID')::UUID AND "Name" = v_row->>'Name')
    ) THEN
      INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "AutoUpdateDescription", "IsPrimaryKey", "IsUnique", "Category", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "ValueListType", "ExtendedType", "CodeType", "DefaultInView", "ViewCellTemplate", "DefaultColumnWidth", "AllowUpdateAPI", "AllowUpdateInView", "IncludeInUserSearchAPI", "FullTextSearchEnabled", "UserSearchParamFormatAPI", "IncludeInGeneratedForm", "GeneratedFormSection", "IsVirtual", "IsNameField", "RelatedEntityID", "RelatedEntityFieldName", "IncludeRelatedEntityNameFieldInBaseView", "RelatedEntityNameFieldMap", "RelatedEntityDisplayType", "EntityIDFieldName", "ScopeDefault", "AutoUpdateRelatedEntityInfo", "ValuesToPackWithSchema", "Status", "AutoUpdateIsNameField", "AutoUpdateDefaultInView", "AutoUpdateCategory", "AutoUpdateDisplayName", "AutoUpdateIncludeInUserSearchAPI", "Encrypt", "EncryptionKeyID", "AllowDecryptInAPI", "SendEncryptedValue", "IsSoftPrimaryKey", "IsSoftForeignKey", "RelatedEntityJoinFields", "JSONType", "JSONTypeIsArray", "JSONTypeDefinition", "UserSearchPredicateAPI", "AutoUpdateUserSearchPredicate", "AutoUpdateFullTextSearch", "AutoUpdateExtendedType", "IsComputed", "EmbeddedRecord", "Configuration", "RelatedEntityFilter", "RelatedEntityOrderBy", "FieldCodeName")
      SELECT r."ID", r."EntityID", (SELECT COALESCE(MAX(x."Sequence"), 0) + 1 FROM __mj."EntityField" x WHERE x."EntityID" = r."EntityID"), r."Name", r."DisplayName", r."Description", r."AutoUpdateDescription", r."IsPrimaryKey", r."IsUnique", r."Category", r."Type", r."Length", r."Precision", r."Scale", r."AllowsNull", r."DefaultValue", r."AutoIncrement", r."ValueListType", r."ExtendedType", r."CodeType", r."DefaultInView", r."ViewCellTemplate", r."DefaultColumnWidth", r."AllowUpdateAPI", r."AllowUpdateInView", r."IncludeInUserSearchAPI", r."FullTextSearchEnabled", r."UserSearchParamFormatAPI", r."IncludeInGeneratedForm", r."GeneratedFormSection", r."IsVirtual", r."IsNameField", r."RelatedEntityID", r."RelatedEntityFieldName", r."IncludeRelatedEntityNameFieldInBaseView", r."RelatedEntityNameFieldMap", r."RelatedEntityDisplayType", r."EntityIDFieldName", r."ScopeDefault", r."AutoUpdateRelatedEntityInfo", r."ValuesToPackWithSchema", r."Status", r."AutoUpdateIsNameField", r."AutoUpdateDefaultInView", r."AutoUpdateCategory", r."AutoUpdateDisplayName", r."AutoUpdateIncludeInUserSearchAPI", r."Encrypt", r."EncryptionKeyID", r."AllowDecryptInAPI", r."SendEncryptedValue", r."IsSoftPrimaryKey", r."IsSoftForeignKey", r."RelatedEntityJoinFields", r."JSONType", r."JSONTypeIsArray", r."JSONTypeDefinition", r."UserSearchPredicateAPI", r."AutoUpdateUserSearchPredicate", r."AutoUpdateFullTextSearch", r."AutoUpdateExtendedType", r."IsComputed", r."EmbeddedRecord", r."Configuration", r."RelatedEntityFilter", r."RelatedEntityOrderBy", r."FieldCodeName"
        FROM jsonb_populate_record(NULL::__mj."EntityField", v_row) r;
    END IF;
  END LOOP;
END
$restore_pruned_hierarchy_fields$;

-- 2. Unique indexes: NULLs equal, as on SQL Server
DO $unique_nulls_not_distinct$
DECLARE
  v_name TEXT;
  v_actual_name TEXT;
  v_index_oid OID;
  v_table TEXT;
  v_cols TEXT;
  v_predicate TEXT;
  v_nulls_not_distinct BOOLEAN;
  v_plain_shape BOOLEAN;
  v_constraint TEXT;
  v_duplicate_keys BIGINT;
BEGIN
  FOREACH v_name IN ARRAY ARRAY[
    'IX_AIAgentDataSource_AgentID_Name_Destination',
    'IX_DashboardUserPreference_App_Default',
    'IX_DashboardUserPreference_App_User',
    'UQ_AIAgentPrompt_Agent_Prompt_Config',
    'UQ_AIPromptModel_Prompt_Model_Vendor_ConfigID',
    'UQ_APIApplicationScope',
    'UQ_APIKeyScope',
    'UQ_APIScope_ParentName',
    'UQ_ActionContext_ActionID_ContextTypeID',
    'UQ_Action_Name_CategoryID_ParentID',
    'UQ_ApplicationSetting_ApplicationID_Name',
    'UQ_CalendarSyncState_Calendar',
    'UQ_DashboardCategoryLink_Dashboard_User_Category',
    'UQ_EntityFormContribution_Key',
    'UQ_EntityFormContribution_RelatedClaim',
    'UQ_FeatureValueCache_PromptScoped',
    'UQ_FeatureValueCache_Scoped',
    'UQ_FormChromeRule_Contribution',
    'UQ_FormChromeRule_Relationship',
    'UQ_MCPServerConnection_CompanyName',
    'UQ_OpenApp_Schema',
    'UQ_RubricVersion_Number',
    'UQ_SchemaInfo_EntityNamePrefixSuffix',
    'UQ_VideoArchetype_CompanyID_Name',
    'UX_ComponentLibrary_Name_Version'
  ] LOOP
    -- SELECT INTO with no row sets every target to NULL, so nothing carries over between names.
    SELECT i.indexrelid,
           c.relname,
           format('%I.%I', tn.nspname, tc.relname),
           (SELECT string_agg(quote_ident(a.attname), ', ' ORDER BY k.ord)
              FROM unnest(i.indkey) WITH ORDINALITY k(attnum, ord)
              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum),
           pg_get_expr(i.indpred, i.indrelid),
           i.indnullsnotdistinct,
           -- Only a shape that CREATE below rebuilds exactly: plain key columns, ascending btree,
           -- default operator classes and collations, not deferrable.
           (i.indnatts = i.indnkeyatts
            AND i.indexprs IS NULL
            AND NOT (0 = ANY (i.indkey::int2[]))
            AND (SELECT am.amname FROM pg_am am WHERE am.oid = c.relam) = 'btree'
            AND NOT EXISTS (SELECT 1 FROM unnest(i.indoption::int2[]) o(opt) WHERE o.opt <> 0)
            AND NOT EXISTS (SELECT 1 FROM unnest(i.indclass::oid[]) oc(opc)
                              JOIN pg_opclass op ON op.oid = oc.opc WHERE NOT op.opcdefault)
            AND NOT EXISTS (SELECT 1 FROM unnest(i.indcollation::oid[], i.indkey::int2[]) x(coll, attnum)
                              JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = x.attnum
                             WHERE x.coll <> 0 AND x.coll <> a.attcollation)
            AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid AND con.condeferrable))
      INTO v_index_oid, v_actual_name, v_table, v_cols, v_predicate, v_nulls_not_distinct, v_plain_shape
      FROM pg_index i
      JOIN pg_class c ON c.oid = i.indexrelid
      JOIN pg_namespace n ON n.oid = c.relnamespace
      JOIN pg_class tc ON tc.oid = i.indrelid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
     WHERE n.nspname = '__mj' AND lower(c.relname) = lower(v_name) AND i.indisunique
     ORDER BY (c.relname = v_name) DESC
     LIMIT 1;

    IF v_index_oid IS NULL THEN
      RAISE NOTICE 'Unique index % not found; skipped.', v_name;
      CONTINUE;
    END IF;
    IF v_nulls_not_distinct THEN
      CONTINUE;
    END IF;
    IF NOT v_plain_shape THEN
      RAISE WARNING 'Unique index % has a shape this migration does not rebuild (INCLUDE columns, expressions, sort options, a non-default operator class or collation, or a deferrable constraint); left NULLS DISTINCT. Recreate it by hand with NULLS NOT DISTINCT.', v_actual_name;
      CONTINUE;
    END IF;

    EXECUTE format('LOCK TABLE %s IN SHARE ROW EXCLUSIVE MODE', v_table);
    -- GROUP BY puts NULLs in one group, which is exactly what NULLS NOT DISTINCT will enforce.
    EXECUTE format('SELECT count(*) FROM (SELECT 1 FROM %s%s GROUP BY %s HAVING count(*) > 1) d',
                   v_table, CASE WHEN v_predicate IS NULL THEN '' ELSE ' WHERE ' || v_predicate END, v_cols)
       INTO v_duplicate_keys;
    IF v_duplicate_keys > 0 THEN
      RAISE WARNING 'Unique index % on % left NULLS DISTINCT: % key(s) of (%) already have more than one row. Resolve them, then recreate the index with NULLS NOT DISTINCT.',
                    v_actual_name, v_table, v_duplicate_keys, v_cols;
      CONTINUE;
    END IF;

    SELECT con.conname INTO v_constraint
      FROM pg_constraint con WHERE con.conindid = v_index_oid AND con.contype = 'u';
    BEGIN
      IF v_constraint IS NOT NULL THEN
        EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_table, v_constraint);
        EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I UNIQUE NULLS NOT DISTINCT (%s)', v_table, v_name, v_cols);
      ELSE
        EXECUTE format('DROP INDEX %I.%I', '__mj', v_actual_name);
        EXECUTE format('CREATE UNIQUE INDEX %I ON %s (%s) NULLS NOT DISTINCT%s',
                       v_name, v_table, v_cols, CASE WHEN v_predicate IS NULL THEN '' ELSE ' WHERE ' || v_predicate END);
      END IF;
    EXCEPTION WHEN dependent_objects_still_exist THEN
      -- The drop is rolled back with this block, so the original index stays in place.
      RAISE WARNING 'Unique index % on % left NULLS DISTINCT: a foreign key depends on it (%). Recreate it with NULLS NOT DISTINCT together with that foreign key.',
                    v_actual_name, v_table, SQLERRM;
      CONTINUE;
    END;
    RAISE NOTICE 'Unique index % on % now treats NULLs as equal.', v_name, v_table;
  END LOOP;
END
$unique_nulls_not_distinct$;

-- 3. MJ: Latest Feature Values: AllowsNull as inserted
UPDATE __mj."EntityField"
   SET "AllowsNull" = FALSE
 WHERE "EntityID" = '1ac777d7-eee8-485f-83db-2127dbb4bfb7'
   AND "ID" IN ('e3cb8070-e989-462a-acc9-07547455634d', 'b7f56029-cf28-434c-b31e-4c236fe48ed5',
                '1d765f7a-d8f0-445d-b486-8f460efa9d26', 'd6dfc99b-3dbc-4d7e-8e9b-ca20265e1a03',
                'f121d621-9b0a-412d-ad72-99e6d95ae363', '9f933a69-6aab-4f53-848c-84118e48e113',
                '56a1a22f-5536-4ad4-af40-73bdc7d97469')
   AND "AllowsNull" = TRUE;
