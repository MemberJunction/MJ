-- ============================================================================
-- Canon Follow-up Slice 11: PostgreSQL Metadata & View Parity Cleanup
--
-- Resolves pre-existing PostgreSQL-only metadata & view parity gaps:
--   1. Removes stale v5 baseline MJ: System Events Entity row (preserving physical SystemEvent table).
--   2. Fixes MJ: AI Personas.Name EntityField.Length from 100 to 200 (matching SQL Server NVARCHAR(100) byte length).
--   3. Upgrades 12 recursive-FK base views from fn_*_get_root_id to fn_*_get_hierarchy_meta
--      and adds their 48 virtual Depth/Path/IsLeaf/ChildCount EntityField rows.
--   4. Updates vwIdentityClaims with ClaimType/Entity/ClaimedByUser joins and inserts the 7
--      missing virtual FK display EntityField rows on vwArtifactGuestShareLinks, vwIdentityClaims,
--      and vwUserViewRunDetails (apply-time MAX(Sequence)+1, never literal Sequence).
-- ============================================================================

-- 1. Remove stale v5 PG-only MJ: System Events metadata row (SQL Server has no Entity row for SystemEvent)
DO $$
DECLARE
    v_entity_id uuid := 'f368e049-e5e9-4d35-b7f4-eff78e83f231'::uuid;
BEGIN
    IF EXISTS (SELECT 1 FROM __mj."Entity" WHERE "ID" = v_entity_id) THEN
        IF to_regclass('__mj."EntityIndexField"') IS NOT NULL THEN
            DELETE FROM __mj."EntityIndexField"
             WHERE "EntityIndexID" IN (SELECT "ID" FROM __mj."EntityIndex" WHERE "EntityID" = v_entity_id);
        END IF;
        IF to_regclass('__mj."EntityIndex"') IS NOT NULL THEN
            DELETE FROM __mj."EntityIndex" WHERE "EntityID" = v_entity_id;
        END IF;
        DELETE FROM __mj."ApplicationEntity" WHERE "EntityID" = v_entity_id;
        DELETE FROM __mj."EntityPermission" WHERE "EntityID" = v_entity_id;
        DELETE FROM __mj."EntityRelationship" WHERE "EntityID" = v_entity_id OR "RelatedEntityID" = v_entity_id;
        DELETE FROM __mj."EntityFieldValue"
         WHERE "EntityFieldID" IN (SELECT "ID" FROM __mj."EntityField" WHERE "EntityID" = v_entity_id);
        DELETE FROM __mj."EntityField" WHERE "EntityID" = v_entity_id;
        DELETE FROM __mj."Entity" WHERE "ID" = v_entity_id;
    END IF;
END $$;

-- 2. Fix MJ: AI Personas.Name Length (NVARCHAR(100) byte length = 200)
UPDATE __mj."EntityField"
SET "Length" = 200
WHERE "EntityID" = (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: AI Personas')
  AND "Name" = 'Name'
  AND "Length" = 100;

-- 3. Upgrade 12 recursive-FK views to fn_*_get_hierarchy_meta and add 48 virtual EntityFields
-- MJ: Action Categories (ActionCategory / vwActionCategories)
CREATE OR REPLACE FUNCTION __mj.fn_action_category_parent_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."ActionCategory"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."ActionCategory" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."ActionCategory" WHERE "ParentID" = p_record_id
    ) ch
    WHERE a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_action_category_parent_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwActionCategories" AS
SELECT a."ID",
    a."Name",
    a."Description",
    a."ParentID",
    a."Status",
    a."__mj_CreatedAt",
    a."__mj_UpdatedAt",
    mjactioncategory_parentid."Name" AS "Parent",
    hier_parentid."RootID" AS "RootParentID",
    hier_parentid."Depth" AS "ParentIDDepth",
    hier_parentid."Path" AS "ParentIDPath",
    hier_parentid."IsLeaf" AS "ParentIDIsLeaf",
    hier_parentid."ChildCount" AS "ParentIDChildCount"
   FROM __mj."ActionCategory" a
     LEFT JOIN __mj."ActionCategory" mjactioncategory_parentid ON a."ParentID" = mjactioncategory_parentid."ID"
     LEFT JOIN LATERAL __mj.fn_action_category_parent_id_get_hierarchy_meta(a."ID", a."ParentID") hier_parentid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwActionCategories" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'FF537A1D-2D24-488C-9EBD-E955775FDD24'::uuid, '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDDepth', 'Parent ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '14285CEF-7B21-4C81-AEA8-70B7024F885D'::uuid, '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDPath', 'Parent ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '058A8FBF-A886-40DD-A1F8-C4D064FAA762'::uuid, '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDIsLeaf', 'Parent ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'B15A982D-26D9-4C85-A2AD-FE1D3D2F210F'::uuid, '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDChildCount', 'Parent ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '33248f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDChildCount');

-- MJ: AI Architectures (AIArchitecture / vwAIArchitectures)
CREATE OR REPLACE FUNCTION __mj.fn_ai_architecture_parent_architecture_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentArchitectureID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."AIArchitecture"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentArchitectureID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."AIArchitecture" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentArchitectureID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."AIArchitecture" WHERE "ParentArchitectureID" = p_record_id
    ) ch
    WHERE a."ParentArchitectureID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_ai_architecture_parent_architecture_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwAIArchitectures" AS
SELECT a."ID",
    a."Name",
    a."Description",
    a."Category",
    a."ParentArchitectureID",
    a."WikipediaURL",
    a."YearIntroduced",
    a."KeyPaper",
    a."__mj_CreatedAt",
    a."__mj_UpdatedAt",
    mjaiarchitecture_parentarchitectureid."Name" AS "ParentArchitecture",
    hier_parentarchitectureid."RootID" AS "RootParentArchitectureID",
    hier_parentarchitectureid."Depth" AS "ParentArchitectureIDDepth",
    hier_parentarchitectureid."Path" AS "ParentArchitectureIDPath",
    hier_parentarchitectureid."IsLeaf" AS "ParentArchitectureIDIsLeaf",
    hier_parentarchitectureid."ChildCount" AS "ParentArchitectureIDChildCount"
   FROM __mj."AIArchitecture" a
     LEFT JOIN __mj."AIArchitecture" mjaiarchitecture_parentarchitectureid ON a."ParentArchitectureID" = mjaiarchitecture_parentarchitectureid."ID"
     LEFT JOIN LATERAL __mj.fn_ai_architecture_parent_architecture_id_get_hierarchy_meta(a."ID", a."ParentArchitectureID") hier_parentarchitectureid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwAIArchitectures" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '28E5798A-1898-4EBF-ACFC-326E471824FF'::uuid, '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid), 0) + 1, 'ParentArchitectureIDDepth', 'Parent Architecture ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid AND "Name" = 'ParentArchitectureIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'C910275F-FB3C-415F-B512-9972B4EB9A7B'::uuid, '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid), 0) + 1, 'ParentArchitectureIDPath', 'Parent Architecture ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid AND "Name" = 'ParentArchitectureIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '71205328-1862-475A-A661-603AD9067928'::uuid, '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid), 0) + 1, 'ParentArchitectureIDIsLeaf', 'Parent Architecture ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid AND "Name" = 'ParentArchitectureIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'A7F0CA52-80D1-41AE-B394-638E2604039D'::uuid, '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid), 0) + 1, 'ParentArchitectureIDChildCount', 'Parent Architecture ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '4f35743a-2413-47fb-9a36-b5becb038bbf'::uuid AND "Name" = 'ParentArchitectureIDChildCount');

-- MJ: AI Prompt Categories (AIPromptCategory / vwAIPromptCategories)
CREATE OR REPLACE FUNCTION __mj.fn_ai_prompt_category_parent_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."AIPromptCategory"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."AIPromptCategory" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."AIPromptCategory" WHERE "ParentID" = p_record_id
    ) ch
    WHERE a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_ai_prompt_category_parent_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwAIPromptCategories" AS
SELECT a."ID",
    a."Name",
    a."ParentID",
    a."Description",
    a."__mj_CreatedAt",
    a."__mj_UpdatedAt",
    mjaipromptcategory_parentid."Name" AS "Parent",
    hier_parentid."RootID" AS "RootParentID",
    hier_parentid."Depth" AS "ParentIDDepth",
    hier_parentid."Path" AS "ParentIDPath",
    hier_parentid."IsLeaf" AS "ParentIDIsLeaf",
    hier_parentid."ChildCount" AS "ParentIDChildCount"
   FROM __mj."AIPromptCategory" a
     LEFT JOIN __mj."AIPromptCategory" mjaipromptcategory_parentid ON a."ParentID" = mjaipromptcategory_parentid."ID"
     LEFT JOIN LATERAL __mj.fn_ai_prompt_category_parent_id_get_hierarchy_meta(a."ID", a."ParentID") hier_parentid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwAIPromptCategories" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'C9B95EC4-0BA6-4B93-AC9C-A941C1EB8C44'::uuid, '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid), 0) + 1, 'ParentIDDepth', 'Parent ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid AND "Name" = 'ParentIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '864F1C7B-FDF1-4FEB-A03D-7ED1B7196E5C'::uuid, '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid), 0) + 1, 'ParentIDPath', 'Parent ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid AND "Name" = 'ParentIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'F82D3161-5E87-459E-B38C-20D1FC36BDF6'::uuid, '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid), 0) + 1, 'ParentIDIsLeaf', 'Parent ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid AND "Name" = 'ParentIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '5B9D6523-FB03-4B76-A8AE-B05A7CE02244'::uuid, '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid), 0) + 1, 'ParentIDChildCount', 'Parent ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '7dad0238-8b56-ef11-991a-6045bdeba539'::uuid AND "Name" = 'ParentIDChildCount');

-- MJ: API Scopes (APIScope / vwAPIScopes)
CREATE OR REPLACE FUNCTION __mj.fn_api_scope_parent_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."APIScope"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."APIScope" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."APIScope" WHERE "ParentID" = p_record_id
    ) ch
    WHERE a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_api_scope_parent_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwAPIScopes" AS
SELECT a."ID",
    a."Name",
    a."Category",
    a."Description",
    a."__mj_CreatedAt",
    a."__mj_UpdatedAt",
    a."ParentID",
    a."FullPath",
    a."ResourceType",
    a."IsActive",
    a."UIConfig",
    mjapiscope_parentid."Name" AS "Parent",
    hier_parentid."RootID" AS "RootParentID",
    hier_parentid."Depth" AS "ParentIDDepth",
    hier_parentid."Path" AS "ParentIDPath",
    hier_parentid."IsLeaf" AS "ParentIDIsLeaf",
    hier_parentid."ChildCount" AS "ParentIDChildCount"
   FROM __mj."APIScope" a
     LEFT JOIN __mj."APIScope" mjapiscope_parentid ON a."ParentID" = mjapiscope_parentid."ID"
     LEFT JOIN LATERAL __mj.fn_api_scope_parent_id_get_hierarchy_meta(a."ID", a."ParentID") hier_parentid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwAPIScopes" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'F56A21C0-ED04-4A55-9BF4-C89E8620312A'::uuid, '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid), 0) + 1, 'ParentIDDepth', 'Parent ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid AND "Name" = 'ParentIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '72595A09-4E94-4F56-A291-4A98AA3E264A'::uuid, '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid), 0) + 1, 'ParentIDPath', 'Parent ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid AND "Name" = 'ParentIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '8BBADF59-967D-40DB-869A-42A67EE833DF'::uuid, '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid), 0) + 1, 'ParentIDIsLeaf', 'Parent ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid AND "Name" = 'ParentIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '28EF5FE8-1478-427D-8AB8-8A03A6288AF3'::uuid, '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid), 0) + 1, 'ParentIDChildCount', 'Parent ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '12a68dbd-84a6-4c13-9cc1-bacfcc850d9b'::uuid AND "Name" = 'ParentIDChildCount');

-- MJ: Audit Log Types (AuditLogType / vwAuditLogTypes)
CREATE OR REPLACE FUNCTION __mj.fn_audit_log_type_parent_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."AuditLogType"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."AuditLogType" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."AuditLogType" WHERE "ParentID" = p_record_id
    ) ch
    WHERE a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_audit_log_type_parent_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwAuditLogTypes" AS
SELECT a."ID",
    a."Name",
    a."Description",
    a."ParentID",
    a."AuthorizationID",
    a."__mj_CreatedAt",
    a."__mj_UpdatedAt",
    mjauditlogtype_parentid."Name" AS "Parent",
    mjauthorization_authorizationid."Name" AS "Authorization",
    hier_parentid."RootID" AS "RootParentID",
    hier_parentid."Depth" AS "ParentIDDepth",
    hier_parentid."Path" AS "ParentIDPath",
    hier_parentid."IsLeaf" AS "ParentIDIsLeaf",
    hier_parentid."ChildCount" AS "ParentIDChildCount"
   FROM __mj."AuditLogType" a
     LEFT JOIN __mj."AuditLogType" mjauditlogtype_parentid ON a."ParentID" = mjauditlogtype_parentid."ID"
     LEFT JOIN __mj."Authorization" mjauthorization_authorizationid ON a."AuthorizationID" = mjauthorization_authorizationid."ID"
     LEFT JOIN LATERAL __mj.fn_audit_log_type_parent_id_get_hierarchy_meta(a."ID", a."ParentID") hier_parentid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwAuditLogTypes" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'CE7529FC-D0B5-4481-BBC5-287BC7B7DE00'::uuid, 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDDepth', 'Parent ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'C52CC0D2-7B86-4D0C-8DB4-441EBD39877A'::uuid, 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDPath', 'Parent ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '36ED5EDC-9293-4935-90EE-74C61C16287F'::uuid, 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDIsLeaf', 'Parent ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'D29C79B5-73FD-426A-8311-0827BD56E552'::uuid, 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDChildCount', 'Parent ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'fb238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDChildCount');

-- MJ: Authorizations (Authorization / vwAuthorizations)
CREATE OR REPLACE FUNCTION __mj.fn_authorization_parent_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."Authorization"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."Authorization" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."Authorization" WHERE "ParentID" = p_record_id
    ) ch
    WHERE a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_authorization_parent_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwAuthorizations" AS
SELECT a."ID",
    a."ParentID",
    a."Name",
    a."IsActive",
    a."UseAuditLog",
    a."Description",
    a."__mj_CreatedAt",
    a."__mj_UpdatedAt",
    mjauthorization_parentid."Name" AS "Parent",
    hier_parentid."RootID" AS "RootParentID",
    hier_parentid."Depth" AS "ParentIDDepth",
    hier_parentid."Path" AS "ParentIDPath",
    hier_parentid."IsLeaf" AS "ParentIDIsLeaf",
    hier_parentid."ChildCount" AS "ParentIDChildCount"
   FROM __mj."Authorization" a
     LEFT JOIN __mj."Authorization" mjauthorization_parentid ON a."ParentID" = mjauthorization_parentid."ID"
     LEFT JOIN LATERAL __mj.fn_authorization_parent_id_get_hierarchy_meta(a."ID", a."ParentID") hier_parentid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwAuthorizations" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '909D1072-2ED8-47A3-B30C-5E6A506E360F'::uuid, 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDDepth', 'Parent ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'AF8B460A-3257-406A-90CD-23133035AB88'::uuid, 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDPath', 'Parent ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '786068EE-8CA2-4E19-82C9-723EFA6D103A'::uuid, 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDIsLeaf', 'Parent ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '7D1DAD36-FB59-4A9E-9C98-A584BC6759DC'::uuid, 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDChildCount', 'Parent ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'f9238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDChildCount');

-- MJ: Credential Categories (CredentialCategory / vwCredentialCategories)
CREATE OR REPLACE FUNCTION __mj.fn_credential_category_parent_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."CredentialCategory"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."CredentialCategory" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."CredentialCategory" WHERE "ParentID" = p_record_id
    ) ch
    WHERE a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_credential_category_parent_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwCredentialCategories" AS
SELECT c."ID",
    c."Name",
    c."Description",
    c."ParentID",
    c."IconClass",
    c."__mj_CreatedAt",
    c."__mj_UpdatedAt",
    mjcredentialcategory_parentid."Name" AS "Parent",
    hier_parentid."RootID" AS "RootParentID",
    hier_parentid."Depth" AS "ParentIDDepth",
    hier_parentid."Path" AS "ParentIDPath",
    hier_parentid."IsLeaf" AS "ParentIDIsLeaf",
    hier_parentid."ChildCount" AS "ParentIDChildCount"
   FROM __mj."CredentialCategory" c
     LEFT JOIN __mj."CredentialCategory" mjcredentialcategory_parentid ON c."ParentID" = mjcredentialcategory_parentid."ID"
     LEFT JOIN LATERAL __mj.fn_credential_category_parent_id_get_hierarchy_meta(c."ID", c."ParentID") hier_parentid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwCredentialCategories" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '3A2778EA-4DD1-4CFF-9F10-0F122870FFD6'::uuid, '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid), 0) + 1, 'ParentIDDepth', 'Parent ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid AND "Name" = 'ParentIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'DC54FDF7-DFF2-4F85-AC27-911A1D798004'::uuid, '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid), 0) + 1, 'ParentIDPath', 'Parent ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid AND "Name" = 'ParentIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '3842234A-7037-4136-80E1-876DE147309E'::uuid, '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid), 0) + 1, 'ParentIDIsLeaf', 'Parent ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid AND "Name" = 'ParentIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '644494EF-E3C0-4E07-8818-FAB01215CB32'::uuid, '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid), 0) + 1, 'ParentIDChildCount', 'Parent ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '31027859-1b84-4a79-9769-c6ae13aeb5a6'::uuid AND "Name" = 'ParentIDChildCount');

-- MJ: File Categories (FileCategory / vwFileCategories)
CREATE OR REPLACE FUNCTION __mj.fn_file_category_parent_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."FileCategory"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."FileCategory" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."FileCategory" WHERE "ParentID" = p_record_id
    ) ch
    WHERE a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_file_category_parent_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwFileCategories" AS
SELECT f."ID",
    f."Name",
    f."ParentID",
    f."Description",
    f."__mj_CreatedAt",
    f."__mj_UpdatedAt",
    mjfilecategory_parentid."Name" AS "Parent",
    hier_parentid."RootID" AS "RootParentID",
    hier_parentid."Depth" AS "ParentIDDepth",
    hier_parentid."Path" AS "ParentIDPath",
    hier_parentid."IsLeaf" AS "ParentIDIsLeaf",
    hier_parentid."ChildCount" AS "ParentIDChildCount"
   FROM __mj."FileCategory" f
     LEFT JOIN __mj."FileCategory" mjfilecategory_parentid ON f."ParentID" = mjfilecategory_parentid."ID"
     LEFT JOIN LATERAL __mj.fn_file_category_parent_id_get_hierarchy_meta(f."ID", f."ParentID") hier_parentid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwFileCategories" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'F3F13748-0B8F-4681-822C-6B3DF6EBAD4C'::uuid, '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDDepth', 'Parent ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'CB8738CC-FDC4-40A8-8250-23126712EA9B'::uuid, '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDPath', 'Parent ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '7BE8DFE3-5C14-49AA-886D-0E31D2A0A07D'::uuid, '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDIsLeaf', 'Parent ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'E39C35D7-F7C9-42C1-8BBB-396108873E6F'::uuid, '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDChildCount', 'Parent ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '2a248f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDChildCount');

-- MJ: Generated Code Categories (GeneratedCodeCategory / vwGeneratedCodeCategories)
CREATE OR REPLACE FUNCTION __mj.fn_generated_code_category_parent_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."GeneratedCodeCategory"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."GeneratedCodeCategory" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."GeneratedCodeCategory" WHERE "ParentID" = p_record_id
    ) ch
    WHERE a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_generated_code_category_parent_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwGeneratedCodeCategories" AS
SELECT g."ID",
    g."Name",
    g."Description",
    g."ParentID",
    g."__mj_CreatedAt",
    g."__mj_UpdatedAt",
    mjgeneratedcodecategory_parentid."Name" AS "Parent",
    hier_parentid."RootID" AS "RootParentID",
    hier_parentid."Depth" AS "ParentIDDepth",
    hier_parentid."Path" AS "ParentIDPath",
    hier_parentid."IsLeaf" AS "ParentIDIsLeaf",
    hier_parentid."ChildCount" AS "ParentIDChildCount"
   FROM __mj."GeneratedCodeCategory" g
     LEFT JOIN __mj."GeneratedCodeCategory" mjgeneratedcodecategory_parentid ON g."ParentID" = mjgeneratedcodecategory_parentid."ID"
     LEFT JOIN LATERAL __mj.fn_generated_code_category_parent_id_get_hierarchy_meta(g."ID", g."ParentID") hier_parentid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwGeneratedCodeCategories" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '1CD358B5-0A33-4107-8606-5484145DD1B8'::uuid, '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid), 0) + 1, 'ParentIDDepth', 'Parent ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid AND "Name" = 'ParentIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '3D8B5B1E-582D-4033-A033-73D26016BA2D'::uuid, '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid), 0) + 1, 'ParentIDPath', 'Parent ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid AND "Name" = 'ParentIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'A15D4871-CE0D-4503-A1BF-606D384490F3'::uuid, '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid), 0) + 1, 'ParentIDIsLeaf', 'Parent ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid AND "Name" = 'ParentIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '49BA035C-1135-4264-B327-4DAA1D7BE208'::uuid, '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid), 0) + 1, 'ParentIDChildCount', 'Parent ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '49770e19-d6d0-485d-a03f-01c39fdfb6d1'::uuid AND "Name" = 'ParentIDChildCount');

-- MJ: Record Process Categories (RecordProcessCategory / vwRecordProcessCategories)
CREATE OR REPLACE FUNCTION __mj.fn_record_process_category_parent_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."RecordProcessCategory"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."RecordProcessCategory" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."RecordProcessCategory" WHERE "ParentID" = p_record_id
    ) ch
    WHERE a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_record_process_category_parent_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwRecordProcessCategories" AS
SELECT r."ID",
    r."Name",
    r."Description",
    r."ParentID",
    r."__mj_CreatedAt",
    r."__mj_UpdatedAt",
    mjrecordprocesscategory_parentid."Name" AS "Parent",
    hier_parentid."RootID" AS "RootParentID",
    hier_parentid."Depth" AS "ParentIDDepth",
    hier_parentid."Path" AS "ParentIDPath",
    hier_parentid."IsLeaf" AS "ParentIDIsLeaf",
    hier_parentid."ChildCount" AS "ParentIDChildCount"
   FROM __mj."RecordProcessCategory" r
     LEFT JOIN __mj."RecordProcessCategory" mjrecordprocesscategory_parentid ON r."ParentID" = mjrecordprocesscategory_parentid."ID"
     LEFT JOIN LATERAL __mj.fn_record_process_category_parent_id_get_hierarchy_meta(r."ID", r."ParentID") hier_parentid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwRecordProcessCategories" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'FDEB82DE-629E-45E0-9D56-260278F071BE'::uuid, 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid), 0) + 1, 'ParentIDDepth', 'Parent ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid AND "Name" = 'ParentIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'E0C00295-638D-45B0-B68E-E4EF56E8FB8F'::uuid, 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid), 0) + 1, 'ParentIDPath', 'Parent ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid AND "Name" = 'ParentIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'E6BF3EE7-8D34-4E70-915B-4200F6A5B37F'::uuid, 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid), 0) + 1, 'ParentIDIsLeaf', 'Parent ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid AND "Name" = 'ParentIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '9FB0BA7D-450F-4251-AC53-59846A1E6B62'::uuid, 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid), 0) + 1, 'ParentIDChildCount', 'Parent ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'ecaff493-a864-4d15-bea0-2f5051efcf00'::uuid AND "Name" = 'ParentIDChildCount');

-- MJ: Remote Operation Categories (RemoteOperationCategory / vwRemoteOperationCategories)
CREATE OR REPLACE FUNCTION __mj.fn_remote_operation_category_parent_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."RemoteOperationCategory"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."RemoteOperationCategory" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."RemoteOperationCategory" WHERE "ParentID" = p_record_id
    ) ch
    WHERE a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_remote_operation_category_parent_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwRemoteOperationCategories" AS
SELECT r."ID",
    r."Name",
    r."Description",
    r."ParentID",
    r."__mj_CreatedAt",
    r."__mj_UpdatedAt",
    mjremoteoperationcategory_parentid."Name" AS "Parent",
    hier_parentid."RootID" AS "RootParentID",
    hier_parentid."Depth" AS "ParentIDDepth",
    hier_parentid."Path" AS "ParentIDPath",
    hier_parentid."IsLeaf" AS "ParentIDIsLeaf",
    hier_parentid."ChildCount" AS "ParentIDChildCount"
   FROM __mj."RemoteOperationCategory" r
     LEFT JOIN __mj."RemoteOperationCategory" mjremoteoperationcategory_parentid ON r."ParentID" = mjremoteoperationcategory_parentid."ID"
     LEFT JOIN LATERAL __mj.fn_remote_operation_category_parent_id_get_hierarchy_meta(r."ID", r."ParentID") hier_parentid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwRemoteOperationCategories" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '7AA512E4-0E1B-4814-A456-5AC4BFE3F559'::uuid, '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid), 0) + 1, 'ParentIDDepth', 'Parent ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid AND "Name" = 'ParentIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '508E990A-A43D-4084-9ECD-8FAC4F23CDD1'::uuid, '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid), 0) + 1, 'ParentIDPath', 'Parent ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid AND "Name" = 'ParentIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'AD892AD1-28C3-4FD2-AB37-54E6563770EA'::uuid, '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid), 0) + 1, 'ParentIDIsLeaf', 'Parent ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid AND "Name" = 'ParentIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'DFA6B78F-98FB-45CB-9051-9B1FF32E5ADE'::uuid, '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid), 0) + 1, 'ParentIDChildCount', 'Parent ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '65e0bdfb-b7fa-4ba3-a17f-be997ce45eab'::uuid AND "Name" = 'ParentIDChildCount');

-- MJ: Skills (Skill / vwSkills)
CREATE OR REPLACE FUNCTION __mj.fn_skill_parent_id_get_hierarchy_meta(p_record_id uuid, p_parent_id uuid)
RETURNS TABLE("RootID" uuid, "Depth" integer, "Path" text, "IsLeaf" boolean, "ChildCount" integer)
LANGUAGE sql STABLE AS $function$
    WITH RECURSIVE cte_ancestors AS (
        SELECT "ID", "ParentID", 0 AS depth, '/' || "ID"::TEXT || '/' AS path
        FROM __mj."Skill"
        WHERE "ID" = p_record_id
        UNION ALL
        SELECT p."ID", p."ParentID", c.depth + 1 AS depth, '/' || p."ID"::TEXT || c.path AS path
        FROM __mj."Skill" p
        INNER JOIN cte_ancestors c ON p."ID" = c."ParentID"
        WHERE c.depth < 100
    )
    SELECT a."ID" AS "RootID", a.depth::INTEGER AS "Depth", a.path::TEXT AS "Path",
           (ch.child_count = 0)::BOOLEAN AS "IsLeaf", ch.child_count AS "ChildCount"
    FROM cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count FROM __mj."Skill" WHERE "ParentID" = p_record_id
    ) ch
    WHERE a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY a.depth DESC LIMIT 1;
$function$;
GRANT EXECUTE ON FUNCTION __mj.fn_skill_parent_id_get_hierarchy_meta(uuid, uuid) TO "cdp_UI", "cdp_Developer", "cdp_Integration";
CREATE OR REPLACE VIEW __mj."vwSkills" AS
SELECT s."ID",
    s."Name",
    s."ParentID",
    s."__mj_CreatedAt",
    s."__mj_UpdatedAt",
    mjskill_parentid."Name" AS "Parent",
    hier_parentid."RootID" AS "RootParentID",
    hier_parentid."Depth" AS "ParentIDDepth",
    hier_parentid."Path" AS "ParentIDPath",
    hier_parentid."IsLeaf" AS "ParentIDIsLeaf",
    hier_parentid."ChildCount" AS "ParentIDChildCount"
   FROM __mj."Skill" s
     LEFT JOIN __mj."Skill" mjskill_parentid ON s."ParentID" = mjskill_parentid."ID"
     LEFT JOIN LATERAL __mj.fn_skill_parent_id_get_hierarchy_meta(s."ID", s."ParentID") hier_parentid("RootID", "Depth", "Path", "IsLeaf", "ChildCount") ON true;
GRANT SELECT ON __mj."vwSkills" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'EE415DE8-1552-4E52-849C-74AE0886D066'::uuid, 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDDepth', 'Parent ID Depth', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDDepth');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'F9F3510B-4018-4BD2-AB1A-5FFB8879CCA6'::uuid, 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDPath', 'Parent ID Path', 'nvarchar', -1, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDPath');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'FE18767D-04E1-4820-B4C2-06FCF774993A'::uuid, 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDIsLeaf', 'Parent ID Is Leaf', 'bit', 1, 1, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDIsLeaf');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '4EF20904-7D21-4DAB-A6BE-8F3E8911C159'::uuid, 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'ParentIDChildCount', 'Parent ID Child Count', 'int', 4, 10, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'db238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'ParentIDChildCount');

-- 4. Update vwIdentityClaims with ClaimType/Entity/ClaimedByUser joins and insert 7 missing virtual EntityField rows
CREATE OR REPLACE VIEW __mj."vwIdentityClaims" AS
SELECT
    i."ID",
    i."ClaimTypeID",
    i."NormalizedEmail",
    i."EntityID",
    i."RecordID",
    i."PayloadJSON",
    i."Status",
    i."ExpiresAt",
    i."ClaimedAt",
    i."ClaimedByUserID",
    i."MagicLinkInviteID",
    i."MetadataJSON",
    i."__mj_CreatedAt",
    i."__mj_UpdatedAt",
    mjidentityclaimtype_claimtypeid."Name" AS "ClaimType",
    mjentity_entityid."Name" AS "Entity",
    mjuser_claimedbyuserid."Name" AS "ClaimedByUser"
FROM __mj."IdentityClaim" i
LEFT OUTER JOIN __mj."IdentityClaimType" mjidentityclaimtype_claimtypeid ON i."ClaimTypeID" = mjidentityclaimtype_claimtypeid."ID"
LEFT OUTER JOIN __mj."Entity" mjentity_entityid ON i."EntityID" = mjentity_entityid."ID"
LEFT OUTER JOIN __mj."User" mjuser_claimedbyuserid ON i."ClaimedByUserID" = mjuser_claimedbyuserid."ID";
GRANT SELECT ON __mj."vwIdentityClaims" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
ALTER VIEW __mj."vwIdentityClaims" SET (security_invoker = true, security_barrier = true);

INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '38A577DD-D694-4A2D-B495-09DFB1E3F351'::uuid, '1ae4fed7-b3ec-425b-bd9a-26f17a6f7222'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '1ae4fed7-b3ec-425b-bd9a-26f17a6f7222'::uuid), 0) + 1, 'Artifact', 'Artifact', 'nvarchar', 510, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '1ae4fed7-b3ec-425b-bd9a-26f17a6f7222'::uuid AND "Name" = 'Artifact');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'B58B606C-B7DE-44EE-BD0D-4D420D7989D2'::uuid, '1ae4fed7-b3ec-425b-bd9a-26f17a6f7222'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '1ae4fed7-b3ec-425b-bd9a-26f17a6f7222'::uuid), 0) + 1, 'ArtifactVersion', 'Artifact Version', 'nvarchar', 510, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '1ae4fed7-b3ec-425b-bd9a-26f17a6f7222'::uuid AND "Name" = 'ArtifactVersion');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT '61066DD4-A6E5-403A-B0AE-9E7EFF6E266B'::uuid, '1ae4fed7-b3ec-425b-bd9a-26f17a6f7222'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '1ae4fed7-b3ec-425b-bd9a-26f17a6f7222'::uuid), 0) + 1, 'CreatedByUser', 'Created By User', 'nvarchar', 200, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '1ae4fed7-b3ec-425b-bd9a-26f17a6f7222'::uuid AND "Name" = 'CreatedByUser');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'D6D5CCA4-4101-49F6-AD3D-9592A6DEA1FB'::uuid, '58c8c895-e3aa-48c2-ba68-808337235873'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '58c8c895-e3aa-48c2-ba68-808337235873'::uuid), 0) + 1, 'ClaimType', 'Claim Type', 'nvarchar', 200, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '58c8c895-e3aa-48c2-ba68-808337235873'::uuid AND "Name" = 'ClaimType');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'F26EB01D-3D6E-48CE-9D9D-7DAABEDC3F87'::uuid, '58c8c895-e3aa-48c2-ba68-808337235873'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '58c8c895-e3aa-48c2-ba68-808337235873'::uuid), 0) + 1, 'Entity', 'Entity', 'nvarchar', 510, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '58c8c895-e3aa-48c2-ba68-808337235873'::uuid AND "Name" = 'Entity');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'D618A107-A545-4ADF-BD07-75FD0F904C05'::uuid, '58c8c895-e3aa-48c2-ba68-808337235873'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = '58c8c895-e3aa-48c2-ba68-808337235873'::uuid), 0) + 1, 'ClaimedByUser', 'Claimed By User', 'nvarchar', 200, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = '58c8c895-e3aa-48c2-ba68-808337235873'::uuid AND "Name" = 'ClaimedByUser');
INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Type", "Length", "Precision", "Scale", "AllowsNull", "IsVirtual", "IsPrimaryKey", "AutoIncrement", "AllowUpdateAPI", "IsNameField", "IncludeInUserSearchAPI", "DefaultInView", "IsUnique")
SELECT 'C7C46426-6809-43E8-B096-D429F3066F02'::uuid, 'f1238f34-2837-ef11-86d4-6045bdee16e6'::uuid, COALESCE((SELECT MAX("Sequence") FROM __mj."EntityField" WHERE "EntityID" = 'f1238f34-2837-ef11-86d4-6045bdee16e6'::uuid), 0) + 1, 'UserViewRun', 'User View Run', 'nvarchar', 200, 0, 0, TRUE, TRUE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE
WHERE NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "EntityID" = 'f1238f34-2837-ef11-86d4-6045bdee16e6'::uuid AND "Name" = 'UserViewRun');


-- ---------------------------------------------------------------------------
-- 5. CommunicationLog update-timestamp trigger parity with SQL Server
--    SQL Server's trgUpdateCommunicationLog guards `IF NOT UPDATE([__mj_UpdatedAt])`
--    so explicit timestamp updates (e.g., stale-log recovery tests and migration
--    backfills) are preserved instead of overwritten. PostgreSQL previously had
--    both a legacy duplicate trigger (`trg_update_communication_log`) and an
--    unguarded `trgUpdateCommunicationLog_func()`.
-- ---------------------------------------------------------------------------
DROP TRIGGER IF EXISTS trg_update_communication_log ON __mj."CommunicationLog";

CREATE OR REPLACE FUNCTION __mj."trgUpdateCommunicationLog_func"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" = NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE TRIGGER "trgUpdateCommunicationLog"
    BEFORE UPDATE ON __mj."CommunicationLog"
    FOR EACH ROW
    EXECUTE FUNCTION __mj."trgUpdateCommunicationLog_func"();
