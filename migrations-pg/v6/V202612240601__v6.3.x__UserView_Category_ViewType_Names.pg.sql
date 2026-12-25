-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612240601__v6.3.x__UserView_Category_ViewType_Names.sql
-- Split-and-regenerate with hand-finished app-owned vwUserViews view rebuild
-- (matching V202611161546) and inline EntityField metadata converted from the
-- deterministic `mj migrate convert --split --bake-codegen` output.
-- Applies standalone via `mj migrate` — no deploy codegen required.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

-- ===================== HAND-FINISHED (app-owned vwUserViews) =====================
-- MJ: User Views owns its base view (BaseViewGenerated = false), so CodeGen does not
-- regenerate vwUserViews. PostgreSQL froze the column list at creation (V202610231210),
-- and CREATE OR REPLACE VIEW may only append columns, so the 37 existing columns stay
-- in exact order and Category / ViewType are appended at the end with LEFT OUTER JOINs
-- because both CategoryID and ViewTypeID are nullable.
CREATE OR REPLACE VIEW __mj."vwUserViews" AS
SELECT uv."ID",
    uv."UserID",
    uv."EntityID",
    uv."Name",
    uv."Description",
    uv."CategoryID",
    uv."IsShared",
    uv."IsDefault",
    uv."GridState",
    uv."FilterState",
    uv."CustomFilterState",
    uv."SmartFilterEnabled",
    uv."SmartFilterPrompt",
    uv."SmartFilterWhereClause",
    uv."SmartFilterExplanation",
    uv."WhereClause",
    uv."CustomWhereClause",
    uv."SortState",
    uv."__mj_CreatedAt",
    uv."__mj_UpdatedAt",
    uv."Thumbnail",
    uv."CardState",
    uv."DisplayState",
    u."Name" AS "UserName",
    u."FirstLast" AS "UserFirstLast",
    u."Email" AS "UserEmail",
    u."Type" AS "UserType",
    e."Name" AS "Entity",
    e."BaseView" AS "EntityBaseView",
    uv."ViewTypeID",
    uv."Properties",
    uv."ApprovalStatus",
    uv."ApprovalComments",
    uv."ApprovedByUserID",
    uv."ApprovedAt",
    uv."ApprovedFingerprint",
    uv."DefinitionFingerprint",
    uvc."Name" AS "Category",
    vt."Name" AS "ViewType"
FROM __mj."UserView" uv
JOIN __mj."vwUsers" u ON uv."UserID" = u."ID"
JOIN __mj."Entity" e ON uv."EntityID" = e."ID"
LEFT OUTER JOIN __mj."UserViewCategory" uvc ON uv."CategoryID" = uvc."ID"
LEFT OUTER JOIN __mj."ViewType" vt ON uv."ViewTypeID" = vt."ID";

/* =====================================================================================
 * GENERATED CODE — DO NOT EDIT BELOW THIS LINE
 * =====================================================================================
 * Converted via `mj migrate convert --split --bake-codegen` for the virtual fields
 * added above (vwUserViews.Category and vwUserViews.ViewType):
 *   - EntityField inserts (with apply-time MAX(Sequence)+1 expressions)
 *   - RelatedEntityNameFieldMap update for UserView.ViewTypeID
 * ===================================================================================== */

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fc1909f4-1476-452c-8edb-1507d6cfa634' OR ("EntityID" = 'E4238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'Category')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fc1909f4-1476-452c-8edb-1507d6cfa634', 'E4238F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: User Views */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E4238F34-2837-EF11-86D4-6045BDEE16E6'), 'Category', 'Category', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '08bfe880-ff8a-4ec7-bc77-eedb0f584c4a' OR ("EntityID" = 'E4238F34-2837-EF11-86D4-6045BDEE16E6' AND "Name" = 'ViewType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('08bfe880-ff8a-4ec7-bc77-eedb0f584c4a', 'E4238F34-2837-EF11-86D4-6045BDEE16E6' /* Entity: MJ: User Views */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E4238F34-2837-EF11-86D4-6045BDEE16E6'), 'ViewType', 'View Type', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- Update RelatedEntityNameFieldMap for UserView.ViewTypeID
SELECT __mj."spUpdateEntityFieldRelatedEntityNameFieldMap"('2C22A535-A97A-4490-9A56-660A29D31890'::uuid, 'ViewType');
