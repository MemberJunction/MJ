-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612161522__v6.3.x__Add_Page_Widget_Types.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================ */
/* MJ Pages — PageWidgetType Registry Table (v6.3.x) */
/* ============================================================================ */
/* Adds __mj.PageWidgetType so Open Apps and extensions can */
/* declaratively register first-class MJ Pages widget blocks (metadata, island */
/* script/custom-element binding, prop schema, default props, optional Angular */
/* config driver class, and conversion beacon event type). */
/* Conventions (migrations/CLAUDE.md & guides/SCHEMA_AND_CODE_AUTHORING_GUIDE.md): */
/*   * Plain DDL + sp_addextendedproperty only (no existence guards). */
/*   * Every NVARCHAR column declares COLLATE SQL_Latin1_General_CP1_CI_AS. */
/*   * __mj_CreatedAt / __mj_UpdatedAt, base views, CRUD stored procedures, and */
/*     Entity/EntityField/EntityFieldValue metadata are owned by CodeGen. */
/* ============================================================================ */
CREATE TABLE __mj."PageWidgetType" (
  "ID" UUID NOT NULL DEFAULT GEN_RANDOM_UUID(),
  "Code" VARCHAR(100) NOT NULL,
  "DisplayName" VARCHAR(200) NOT NULL,
  "Description" TEXT NULL,
  "Category" VARCHAR(50) NOT NULL DEFAULT 'embed',
  "Icon" VARCHAR(100) NULL,
  "IslandKind" VARCHAR(30) NOT NULL DEFAULT 'custom',
  "IslandScriptPath" VARCHAR(500) NULL,
  "CustomElementTag" VARCHAR(150) NULL,
  "PropsSchemaJSON" TEXT NULL,
  "DefaultPropsJSON" TEXT NULL,
  "ConfigDriverClass" VARCHAR(255) NULL,
  "ConversionEventType" VARCHAR(50) NULL,
  "Aliases" VARCHAR(500) NULL,
  "PackageName" VARCHAR(255) NULL,
  "Status" VARCHAR(30) NOT NULL DEFAULT 'Active',
  CONSTRAINT "PK_PageWidgetType" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_PageWidgetType_Code" UNIQUE NULLS NOT DISTINCT (
    "Code"
  ),
  CONSTRAINT "CK_PageWidgetType_Category" CHECK ("Category" IN ('layout', 'content', 'conversion', 'embed', 'navigation')),
  CONSTRAINT "CK_PageWidgetType_IslandKind" CHECK ("IslandKind" IN ('form', 'checkout', 'widget', 'custom')),
  CONSTRAINT "CK_PageWidgetType_Status" CHECK ("Status" IN ('Active', 'Deprecated'))
);

COMMENT ON TABLE __mj."PageWidgetType" IS 'Registry of external and Open App widget block types available in MJ Pages SSR rendering, AI page authoring, and Web Studio.';

COMMENT ON COLUMN __mj."PageWidgetType"."Code" IS 'Canonical kebab-case block type code registered in BlockRegistry (for example event-registration).';

COMMENT ON COLUMN __mj."PageWidgetType"."DisplayName" IS 'Human-friendly name shown in the Web Studio block palette and inspector.';

COMMENT ON COLUMN __mj."PageWidgetType"."Description" IS 'Optional description of what the widget renders and when authors or AI agents should use it.';

COMMENT ON COLUMN __mj."PageWidgetType"."Category" IS 'Palette category grouping: layout, content, conversion, embed, or navigation.';

COMMENT ON COLUMN __mj."PageWidgetType"."Icon" IS 'Optional Font Awesome icon class (for example fa-solid fa-calendar-check) rendered in the block palette.';

COMMENT ON COLUMN __mj."PageWidgetType"."IslandKind" IS 'Island hydration category emitted on mj-page-island: form, checkout, widget, or custom.';

COMMENT ON COLUMN __mj."PageWidgetType"."IslandScriptPath" IS 'Relative path or allowlisted origin URL of the ES module script that hydrates this widget island.';

COMMENT ON COLUMN __mj."PageWidgetType"."CustomElementTag" IS 'Optional custom element tag name (for example mj-event-registration) mounted inside the island.';

COMMENT ON COLUMN __mj."PageWidgetType"."PropsSchemaJSON" IS 'JSON object mapping prop names to BlockPropSchema definitions used for validation, sanitization, and fallback editor forms.';

COMMENT ON COLUMN __mj."PageWidgetType"."DefaultPropsJSON" IS 'Optional JSON object of default prop values applied when adding a new instance of this widget block.';

COMMENT ON COLUMN __mj."PageWidgetType"."ConfigDriverClass" IS 'Optional MJ ClassFactory registration key for a custom BasePageWidgetConfigComponent inspector UI in Web Studio.';

COMMENT ON COLUMN __mj."PageWidgetType"."ConversionEventType" IS 'Optional default conversion engagement event type emitted by this widget (for example Form Submit, Checkout Start, or Widget Open).';

COMMENT ON COLUMN __mj."PageWidgetType"."Aliases" IS 'Optional comma-separated alternate type names resolved to this widget in BlockRegistry.';

COMMENT ON COLUMN __mj."PageWidgetType"."PackageName" IS 'Optional npm package or Open App identifier that owns this widget type.';

COMMENT ON COLUMN __mj."PageWidgetType"."Status" IS 'Lifecycle status of the widget type: Active or Deprecated.';

/* ============================================================================ */
/* GENERATED CODE BELOW — DO NOT EDIT BY HAND */
/* ============================================================================ */
/* Everything below this banner was generated by the MemberJunction CodeGen */
/* tool for the new MJ: Page Widget Types entity (PageWidgetType table): */
/*   * Entity, ApplicationEntity, and EntityPermission metadata inserts */
/*   * __mj_CreatedAt / __mj_UpdatedAt columns and defaults */
/*   * EntityField inserts (with apply-time MAX(Sequence)+1) */
/*   * EntityUniqueKey, EntityIndex, EntityIndexField metadata inserts */
/*   * EntityFieldValue inserts and ValueListType updates from CHECK constraints */
/*   * vwPageWidgetTypes base view, spCreate/spUpdate/spDelete stored procedures, */
/*     trgUpdatePageWidgetType trigger, and database role permission grants */
/* Unrelated fresh-install regenerations for pre-existing entities were */
/* excluded per migrations/CLAUDE.md. If the hand-written DDL above changes, */
/* re-run CodeGen and replace this entire generated section. */
/* ============================================================================ */
/* SQL generated to create new entity MJ: Page Widget Types */
INSERT INTO __mj."Entity" (
  "ID",
  "Name",
  "DisplayName",
  "Description",
  "NameSuffix",
  "BaseTable",
  "BaseView",
  "SchemaName",
  "IncludeInAPI",
  "AllowUserSearchAPI",
  "AllowCaching",
  "TrackRecordChanges",
  "AuditRecordAccess",
  "AuditViewRuns",
  "AllowAllRowsAPI",
  "AllowCreateAPI",
  "AllowUpdateAPI",
  "AllowDeleteAPI",
  "UserViewMaxRows",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '1a5cfb3f-c584-4258-a849-60784027f6be',
    'MJ: Page Widget Types',
    'Page Widget Types',
    'Registry of external and Open App widget block types available in MJ Pages SSR rendering, AI page authoring, and Web Studio.',
    NULL,
    'PageWidgetType',
    'vwPageWidgetTypes',
    '__mj',
    TRUE,
    TRUE,
    TRUE,
    TRUE,
    FALSE,
    FALSE,
    FALSE,
    TRUE,
    TRUE,
    TRUE,
    1000,
    NOW(),
    NOW()
  );
/* SQL generated to add entity MJ: Page Widget Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID",
  "EntityID",
  "Sequence",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E',
    '1a5cfb3f-c584-4258-a849-60784027f6be',
    (
      SELECT
        COALESCE(MAX("Sequence"), 0) + 1
      FROM __mj."ApplicationEntity"
      WHERE
        "ApplicationID" = 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E'
    ),
    NOW(),
    NOW()
  );
/* SQL generated to add new permission for entity MJ: Page Widget Types for role UI */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  FALSE,
  FALSE,
  FALSE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Page Widget Types for role Developer */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Page Widget Types for role Integration */
INSERT INTO __mj."EntityPermission" (
  "EntityID",
  "RoleID",
  "Type",
  "CanRead",
  "CanCreate",
  "CanUpdate",
  "CanDelete",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
SELECT
  CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  TRUE,
  TRUE,
  TRUE,
  TRUE,
  NOW(),
  NOW()
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityPermission"
    WHERE
      "EntityID" = CAST('1a5cfb3f-c584-4258-a849-60784027f6be' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
ALTER TABLE __mj."PageWidgetType"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.PageWidgetType */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.PageWidgetType */
UPDATE __mj."PageWidgetType" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'PageWidgetType' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."PageWidgetType" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."PageWidgetType" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."PageWidgetType"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.PageWidgetType */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.PageWidgetType */
UPDATE __mj."PageWidgetType" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'PageWidgetType' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."PageWidgetType" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."PageWidgetType" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2183dea2-059c-47d7-be3a-d2abffde2d1a' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2183dea2-059c-47d7-be3a-d2abffde2d1a', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '87283969-56f6-480b-bd12-7ab2571e2fab' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'Code')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('87283969-56f6-480b-bd12-7ab2571e2fab', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'Code', 'Code', 'Canonical kebab-case block type code registered in BlockRegistry (for example event-registration).', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '40f801e5-5e1d-47ca-bf21-8582a352b763' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'DisplayName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('40f801e5-5e1d-47ca-bf21-8582a352b763', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'DisplayName', 'Display Name', 'Human-friendly name shown in the Web Studio block palette and inspector.', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f46b97ed-4d30-46ed-92d6-8a87d0d634d3' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f46b97ed-4d30-46ed-92d6-8a87d0d634d3', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'Description', 'Description', 'Optional description of what the widget renders and when authors or AI agents should use it.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a17e5b8c-24f8-451f-8c2e-7031d82e7441' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'Category')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a17e5b8c-24f8-451f-8c2e-7031d82e7441', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'Category', 'Category', 'Palette category grouping: layout, content, conversion, embed, or navigation.', 'nvarchar', 100, 0, 0, FALSE, 'embed', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e97f63d4-d344-488b-b4c9-c10679570045' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'Icon')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e97f63d4-d344-488b-b4c9-c10679570045', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'Icon', 'Icon', 'Optional Font Awesome icon class (for example fa-solid fa-calendar-check) rendered in the block palette.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c28ab69b-50a9-4043-8fe5-e0b8f22b29a0' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'IslandKind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c28ab69b-50a9-4043-8fe5-e0b8f22b29a0', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'IslandKind', 'Island Kind', 'Island hydration category emitted on mj-page-island: form, checkout, widget, or custom.', 'nvarchar', 60, 0, 0, FALSE, 'custom', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7aaab891-33d0-45d2-9355-15f355844f50' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'IslandScriptPath')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7aaab891-33d0-45d2-9355-15f355844f50', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'IslandScriptPath', 'Island Script Path', 'Relative path or allowlisted origin URL of the ES module script that hydrates this widget island.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7dc10c3b-d079-4b66-81da-f44dc38bd2d8' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'CustomElementTag')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7dc10c3b-d079-4b66-81da-f44dc38bd2d8', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'CustomElementTag', 'Custom Element Tag', 'Optional custom element tag name (for example mj-event-registration) mounted inside the island.', 'nvarchar', 300, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4e266b6a-3b34-4e94-849f-1790c9b2720b' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'PropsSchemaJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4e266b6a-3b34-4e94-849f-1790c9b2720b', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'PropsSchemaJSON', 'Props Schema JSON', 'JSON object mapping prop names to BlockPropSchema definitions used for validation, sanitization, and fallback editor forms.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3b6e2ded-3436-4c7a-a243-9b9dc02f2c1e' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'DefaultPropsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3b6e2ded-3436-4c7a-a243-9b9dc02f2c1e', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'DefaultPropsJSON', 'Default Props JSON', 'Optional JSON object of default prop values applied when adding a new instance of this widget block.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5d444b8a-fc35-467d-bcff-c3fd36e18bea' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'ConfigDriverClass')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5d444b8a-fc35-467d-bcff-c3fd36e18bea', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'ConfigDriverClass', 'Config Driver Class', 'Optional MJ ClassFactory registration key for a custom BasePageWidgetConfigComponent inspector UI in Web Studio.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '088b38dd-c115-4cfb-9b5d-7faeb06cc363' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'ConversionEventType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('088b38dd-c115-4cfb-9b5d-7faeb06cc363', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'ConversionEventType', 'Conversion Event Type', 'Optional default conversion engagement event type emitted by this widget (for example Form Submit, Checkout Start, or Widget Open).', 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '758bcba4-9938-4859-80fc-a253375546b2' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'Aliases')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('758bcba4-9938-4859-80fc-a253375546b2', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'Aliases', 'Aliases', 'Optional comma-separated alternate type names resolved to this widget in BlockRegistry.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b5ee1946-746f-434a-a69f-2f18a2988c71' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'PackageName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b5ee1946-746f-434a-a69f-2f18a2988c71', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'PackageName', 'Package Name', 'Optional npm package or Open App identifier that owns this widget type.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '901e4373-1934-45bd-a1ea-b9fc8afcd619' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('901e4373-1934-45bd-a1ea-b9fc8afcd619', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), 'Status', 'Status', 'Lifecycle status of the widget type: Active or Deprecated.', 'nvarchar', 60, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3a098961-2cc9-4286-a568-fa1159ba3b25' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3a098961-2cc9-4286-a568-fa1159ba3b25', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b8224f2b-829d-47c0-b9f2-41e0696c4573' OR ("EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b8224f2b-829d-47c0-b9f2-41e0696c4573', '1A5CFB3F-C584-4258-A849-60784027F6BE' /* Entity: MJ: Page Widget Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (1 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    'c409ffe5-3596-4753-ab3d-97dcf43010ea',
    '1A5CFB3F-C584-4258-A849-60784027F6BE',
    'UQ_PageWidgetType_Code',
    'Code',
    NULL
  );
/* SQL text to sync entity indexes for MJ: Page Widget Types */
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '987afbb2-82fb-4386-9158-393651b59130',
  '1A5CFB3F-C584-4258-A849-60784027F6BE',
  'PK_PageWidgetType',
  'BTree',
  'CLUSTERED',
  TRUE,
  TRUE,
  TRUE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'
      AND "existing"."Name" = 'PK_PageWidgetType'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  'c83555b4-6d75-4b7c-889c-b35fde693cf6',
  "ei"."ID",
  '2183DEA2-059C-47D7-BE3A-D2ABFFDE2D1A',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'
  AND "ei"."Name" = 'PK_PageWidgetType'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
INSERT INTO __mj."EntityIndex" (
  "ID",
  "EntityID",
  "Name",
  "IndexType",
  "NativeType",
  "IsUnique",
  "IsPrimaryKey",
  "IsClustered",
  "FilterDefinition",
  "HasExpressions",
  "Source",
  "Status",
  "Description"
)
SELECT
  '89a9e1ae-1b03-4516-96c9-8d021273ef0c',
  '1A5CFB3F-C584-4258-A849-60784027F6BE',
  'UQ_PageWidgetType_Code',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  NULL,
  FALSE,
  'Database',
  'Active',
  NULL
WHERE
  NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndex" AS "existing"
    WHERE
      "existing"."EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'
      AND "existing"."Name" = 'UQ_PageWidgetType_Code'
  );
INSERT INTO __mj."EntityIndexField" (
  "ID",
  "EntityIndexID",
  "EntityFieldID",
  "Expression",
  "Sequence",
  "Role",
  "SortDirection"
)
SELECT
  '2dc26a6c-15c5-42ff-b94b-b09427c7e4f2',
  "ei"."ID",
  '87283969-56F6-480B-BD12-7AB2571E2FAB',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '1A5CFB3F-C584-4258-A849-60784027F6BE'
  AND "ei"."Name" = 'UQ_PageWidgetType_Code'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
/* SQL text to sync 5 entity field value row(s) for entity field ID A17E5B8C-24F8-451F-8C2E-7031D82E7441 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '916ecb4e-39c4-40b7-b9d8-536c07c938fe',
    'A17E5B8C-24F8-451F-8C2E-7031D82E7441',
    1,
    'content',
    'content',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '261d7080-539a-4a91-b4b8-8faf7959f6d4',
    'A17E5B8C-24F8-451F-8C2E-7031D82E7441',
    2,
    'conversion',
    'conversion',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '198b8e95-2de4-4c4e-b0d3-08e8c35cbf97',
    'A17E5B8C-24F8-451F-8C2E-7031D82E7441',
    3,
    'embed',
    'embed',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '0b69f189-b7cf-4f37-a2e3-50ad82867314',
    'A17E5B8C-24F8-451F-8C2E-7031D82E7441',
    4,
    'layout',
    'layout',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '3cec7651-3fd0-40f6-805b-bd1650c83ac5',
    'A17E5B8C-24F8-451F-8C2E-7031D82E7441',
    5,
    'navigation',
    'navigation',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID A17E5B8C-24F8-451F-8C2E-7031D82E7441 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'A17E5B8C-24F8-451F-8C2E-7031D82E7441';
/* SQL text to sync 4 entity field value row(s) for entity field ID C28AB69B-50A9-4043-8FE5-E0B8F22B29A0 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'ef78dce1-920e-479f-9215-11bbe14a3f47',
    'C28AB69B-50A9-4043-8FE5-E0B8F22B29A0',
    1,
    'checkout',
    'checkout',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '32553ef9-1804-44b3-bd59-d203780314f4',
    'C28AB69B-50A9-4043-8FE5-E0B8F22B29A0',
    2,
    'custom',
    'custom',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '5afab695-8bae-4791-9742-098707bdae88',
    'C28AB69B-50A9-4043-8FE5-E0B8F22B29A0',
    3,
    'form',
    'form',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '09d01e4d-cecb-4c3c-8d32-d6a6dc03f2da',
    'C28AB69B-50A9-4043-8FE5-E0B8F22B29A0',
    4,
    'widget',
    'widget',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID C28AB69B-50A9-4043-8FE5-E0B8F22B29A0 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'C28AB69B-50A9-4043-8FE5-E0B8F22B29A0';
/* SQL text to sync 2 entity field value row(s) for entity field ID 901E4373-1934-45BD-A1EA-B9FC8AFCD619 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'c157a21c-af06-4e1f-8105-600f06f839a9',
    '901E4373-1934-45BD-A1EA-B9FC8AFCD619',
    1,
    'Active',
    'Active',
    'Check',
    NOW(),
    NOW()
  );
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '7cdeaca4-ae23-409f-8c97-fe04af5407e7',
    '901E4373-1934-45BD-A1EA-B9FC8AFCD619',
    2,
    'Deprecated',
    'Deprecated',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 901E4373-1934-45BD-A1EA-B9FC8AFCD619 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '901E4373-1934-45BD-A1EA-B9FC8AFCD619';

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Page Widget Types
-- Item: Index for Foreign Keys
-- ============================================================


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Page Widget Types
-- Item: vwPageWidgetTypes
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Page Widget Types
-----               SCHEMA:      __mj
-----               BASE TABLE:  PageWidgetType
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwPageWidgetTypes"
AS
SELECT
    p.*
FROM
    "__mj"."PageWidgetType" AS p
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwPageWidgetTypes'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwPageWidgetTypes', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwPageWidgetTypes'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwPageWidgetTypes');
  END IF;
EXCEPTION WHEN invalid_table_definition THEN
  -- 42P16: column rename/reorder/type change. CREATE OR REPLACE can't handle
  -- non-additive shape changes — must DROP CASCADE + recreate. CASCADE drops
  -- every dependent view (anything that JOINs this view in its body), so we
  -- capture each dependent's definition + grants + reloptions BEFORE the drop and replay
  -- them afterward (best-effort). Without this, on a fresh-DB replay where
  -- one entity's wrapper triggers (e.g. vwAIModelTypes shape changed since
  -- baseline V202605021056), CASCADE wipes downstream views (vwAIModels)
  -- that the wrapper for this entity doesn't know how to recreate, and
  -- those views stay permanently missing.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    definition  TEXT,
    grants_sql  TEXT,
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_deps;

  -- Every view that DROP ... CASCADE removes: direct dependents AND theirs, transitively.
  -- Capturing only direct dependents restored vwTestRuns after a vwTestSuiteRuns regen but
  -- not vwConversations / vwConversationDetails, which select from vwTestRuns — they and their
  -- CRUD functions stayed permanently missing. depth is the LONGEST path from the target, so
  -- replaying in depth order always recreates a view after every view it reads.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_dep_oids (
    view_oid OID,
    depth    INT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_dep_oids;
  INSERT INTO _vw_regen_dep_oids (view_oid, depth)
  WITH RECURSIVE deps(view_oid, depth) AS (
      SELECT DISTINCT dc.oid, 1
      FROM pg_depend d
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      JOIN pg_class tc ON tc.oid = d.refobjid
      JOIN pg_namespace tn ON tn.oid = tc.relnamespace
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwPageWidgetTypes'
        AND tc.relkind IN ('v', 'm')
        AND dc.oid <> tc.oid
    UNION
      SELECT dc.oid, deps.depth + 1
      FROM deps
      JOIN pg_depend d ON d.refobjid = deps.view_oid
      JOIN pg_rewrite r ON r.oid = d.objid AND d.classid = 'pg_rewrite'::regclass
      JOIN pg_class dc ON dc.oid = r.ev_class AND dc.relkind IN ('v', 'm')
      WHERE dc.oid <> deps.view_oid
        AND deps.depth < 50
  )
  SELECT view_oid, MAX(depth) FROM deps GROUP BY view_oid;

  -- Capture dependent FUNCTIONS too. CASCADE drops every function with
  -- RETURNS SETOF <view> (the codegen-emitted spCreate/spUpdate/spDelete
  -- pattern) when the target view is dropped. Without restoring them,
  -- post-codegen CRUD validation reports those routines as missing —
  -- e.g. "MJ: Recommendation Items → missing create routine
  -- spCreateRecommendationItem" — even though the next codegen pass
  -- emits them. The restored definitions are pg_get_functiondef() output
  -- which is a complete CREATE OR REPLACE FUNCTION statement plus a
  -- trailing semicolon; replaying them verbatim recreates the function
  -- with its original body, parameter list, and return type.
  CREATE TEMP TABLE IF NOT EXISTS _vw_regen_fn_deps (
    schema_name TEXT,
    fn_name     TEXT,
    fn_oid      OID,
    definition  TEXT
  ) ON COMMIT DROP;
  DELETE FROM _vw_regen_fn_deps;

  -- Capture dependents. NOTES on the grants_sql build:
  --   - Resolve role name via pg_get_userbyid(oid) — returns the bare,
  --     unquoted role name (or 'unknown (OID=N)' if the oid no longer
  --     exists). pg_get_userbyid is a public catalog function available to
  --     every database user, including unprivileged accounts on managed
  --     PostgreSQL services (Amazon RDS, Azure Database for PostgreSQL,
  --     Cloud SQL) where pg_authid is restricted to the rds_superuser /
  --     azure_pg_admin / cloudsqlsuperuser group. Earlier revisions joined
  --     to pg_authid which works on self-hosted PG but fails with
  --     "permission denied for table pg_authid" on managed services.
  --   - The earlier (broken) approach cast (aclexplode).grantee::regrole::text
  --     which RETURNS the role name pre-quoted when it contains uppercase
  --     (e.g. cdp_Developer comes back already wrapped); calling quote_ident
  --     on the already-quoted string double-wrapped and the GRANT failed at
  --     replay with "role does not exist". Using
  --     pg_get_userbyid returns a bare name and lets quote_ident wrap it
  --     correctly exactly once.
  --   - PUBLIC is grantee oid 0; pg_get_userbyid(0) returns 'unknown
  --     (OID=0)' so handle the PUBLIC case explicitly and use it as the
  --     literal 'PUBLIC' rather than quote_ident on the synthetic name.
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      pg_get_viewdef(dc.oid),
      (SELECT string_agg(
          'GRANT ' || g.privilege || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee_oid = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(g.grantee_oid)) END) || ';',
          E'
')
       FROM (
           SELECT (aclexplode(dc.relacl)).grantee AS grantee_oid,
                  (aclexplode(dc.relacl)).privilege_type AS privilege
       ) g
       WHERE g.privilege IN ('SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER')),
      dc.reloptions,
      o.depth
  FROM _vw_regen_dep_oids o
  JOIN pg_class dc ON dc.oid = o.view_oid
  JOIN pg_namespace dn ON dn.oid = dc.relnamespace;

  -- Capture dependent functions. Two paths matter on PG:
  --   1. Functions whose RETURN type references the view (RETURNS SETOF
  --      <view>) — pg_depend records this as type=pg_type → pg_class.
  --   2. Functions whose body references the view (used by sql functions
  --      and by some plpgsql edge cases) — pg_depend records this as
  --      pg_proc → pg_class.
  -- pg_get_functiondef returns a complete CREATE OR REPLACE FUNCTION
  -- statement that we replay verbatim. We DO include RETURNS-only
  -- references because that's the dominant codegen pattern (sp* CRUD
  -- functions all RETURNS SETOF the matching vwX).
  -- The set is the target view plus every view captured above, because CASCADE drops the
  -- functions of each of them, not only the target's.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, definition)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_get_functiondef(pp.oid)
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwPageWidgetTypes'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwPageWidgetTypes" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwPageWidgetTypes', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwPageWidgetTypes'
        AND vc.relkind = 'v'
        AND d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> vc.oid
      UNION
      SELECT DISTINCT d.refobjid
      FROM ref_objs ro
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = ro.obj_oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
        AND d.refclassid = 'pg_catalog.pg_class'::regclass
        AND d.deptype = 'n'
        AND d.refobjid <> ro.obj_oid
    )
    SELECT 1
    FROM ref_objs ro
    JOIN pg_catalog.pg_class tc ON tc.oid = ro.obj_oid
    WHERE tc.relkind IN ('r', 'p')
      AND tc.relrowsecurity = TRUE
      AND EXISTS (
        SELECT 1 FROM pg_catalog.pg_policy p
        WHERE p.polrelid = tc.oid
          AND p.polname LIKE 'pol_rls_%'
          AND p.polcmd = 'r'
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%PassThrough%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwPageWidgetTypes');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: the CREATE VIEW and the GRANTs run in SEPARATE inner BEGIN
  -- blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit savepoint
  -- and rolls back EVERY statement in the block on any exception. If we
  -- combined CREATE+GRANT in one block and a GRANT failed (e.g. role not
  -- present in target environment), the just-recreated VIEW would also
  -- get rolled back and stay missing — the exact failure mode this
  -- wrapper exists to prevent.
  FOR rec IN SELECT schema_name, view_name, relkind, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        EXECUTE 'CREATE MATERIALIZED VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
      ELSE
        EXECUTE 'CREATE VIEW ' || quote_ident(rec.schema_name) || '.' || quote_ident(rec.view_name) || ' AS ' || rec.definition;
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%_Unfiltered' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.grants_sql IS NOT NULL THEN
      BEGIN
        EXECUTE rec.grants_sql;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort grant restore skipped %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  FOR rec IN SELECT schema_name, fn_name, definition FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;
  END LOOP;

  DROP TABLE _vw_regen_deps;
  DROP TABLE _vw_regen_dep_oids;
  DROP TABLE _vw_regen_fn_deps;
END $vw_regen$;
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwPageWidgetTypes" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwPageWidgetTypes" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwPageWidgetTypes" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwPageWidgetTypes" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwPageWidgetTypes" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwPageWidgetTypes" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwPageWidgetTypes" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."PageWidgetType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwPageWidgetTypes'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."PageWidgetType" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."PageWidgetType" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."PageWidgetType" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Page Widget Types
-- Item: spCreatePageWidgetType
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR PageWidgetType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreatePageWidgetType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreatePageWidgetType"(
    p_id UUID DEFAULT NULL,
    p_code varchar(100) DEFAULT NULL,
    p_displayname varchar(200) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_category varchar(50) DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(100) DEFAULT NULL,
    p_islandkind varchar(30) DEFAULT NULL,
    p_islandscriptpath_clear boolean DEFAULT false,
    p_islandscriptpath varchar(500) DEFAULT NULL,
    p_customelementtag_clear boolean DEFAULT false,
    p_customelementtag varchar(150) DEFAULT NULL,
    p_propsschemajson_clear boolean DEFAULT false,
    p_propsschemajson TEXT DEFAULT NULL,
    p_defaultpropsjson_clear boolean DEFAULT false,
    p_defaultpropsjson TEXT DEFAULT NULL,
    p_configdriverclass_clear boolean DEFAULT false,
    p_configdriverclass varchar(255) DEFAULT NULL,
    p_conversioneventtype_clear boolean DEFAULT false,
    p_conversioneventtype varchar(50) DEFAULT NULL,
    p_aliases_clear boolean DEFAULT false,
    p_aliases varchar(500) DEFAULT NULL,
    p_packagename_clear boolean DEFAULT false,
    p_packagename varchar(255) DEFAULT NULL,
    p_status varchar(30) DEFAULT NULL
) RETURNS SETOF "__mj"."vwPageWidgetTypes" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."PageWidgetType"
        (
            "ID",
            "Code",
                "DisplayName",
                "Description",
                "Category",
                "Icon",
                "IslandKind",
                "IslandScriptPath",
                "CustomElementTag",
                "PropsSchemaJSON",
                "DefaultPropsJSON",
                "ConfigDriverClass",
                "ConversionEventType",
                "Aliases",
                "PackageName",
                "Status"
        )
    VALUES
        (
            v_new_id,
            p_code,
                p_displayname,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_category, 'embed'),
                CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, NULL) END,
                COALESCE(p_islandkind, 'custom'),
                CASE WHEN p_islandscriptpath_clear = true THEN NULL ELSE COALESCE(p_islandscriptpath, NULL) END,
                CASE WHEN p_customelementtag_clear = true THEN NULL ELSE COALESCE(p_customelementtag, NULL) END,
                CASE WHEN p_propsschemajson_clear = true THEN NULL ELSE COALESCE(p_propsschemajson, NULL) END,
                CASE WHEN p_defaultpropsjson_clear = true THEN NULL ELSE COALESCE(p_defaultpropsjson, NULL) END,
                CASE WHEN p_configdriverclass_clear = true THEN NULL ELSE COALESCE(p_configdriverclass, NULL) END,
                CASE WHEN p_conversioneventtype_clear = true THEN NULL ELSE COALESCE(p_conversioneventtype, NULL) END,
                CASE WHEN p_aliases_clear = true THEN NULL ELSE COALESCE(p_aliases, NULL) END,
                CASE WHEN p_packagename_clear = true THEN NULL ELSE COALESCE(p_packagename, NULL) END,
                COALESCE(p_status, 'Active')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwPageWidgetTypes"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spCreatePageWidgetType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."PageWidgetType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."PageWidgetType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreatePageWidgetType" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."PageWidgetType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."PageWidgetType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreatePageWidgetType" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."PageWidgetType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."PageWidgetType" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Page Widget Types
-- Item: spUpdatePageWidgetType
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR PageWidgetType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdatePageWidgetType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdatePageWidgetType"(
    p_id UUID,
    p_code varchar(100) DEFAULT NULL,
    p_displayname varchar(200) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_category varchar(50) DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(100) DEFAULT NULL,
    p_islandkind varchar(30) DEFAULT NULL,
    p_islandscriptpath_clear boolean DEFAULT false,
    p_islandscriptpath varchar(500) DEFAULT NULL,
    p_customelementtag_clear boolean DEFAULT false,
    p_customelementtag varchar(150) DEFAULT NULL,
    p_propsschemajson_clear boolean DEFAULT false,
    p_propsschemajson TEXT DEFAULT NULL,
    p_defaultpropsjson_clear boolean DEFAULT false,
    p_defaultpropsjson TEXT DEFAULT NULL,
    p_configdriverclass_clear boolean DEFAULT false,
    p_configdriverclass varchar(255) DEFAULT NULL,
    p_conversioneventtype_clear boolean DEFAULT false,
    p_conversioneventtype varchar(50) DEFAULT NULL,
    p_aliases_clear boolean DEFAULT false,
    p_aliases varchar(500) DEFAULT NULL,
    p_packagename_clear boolean DEFAULT false,
    p_packagename varchar(255) DEFAULT NULL,
    p_status varchar(30) DEFAULT NULL
) RETURNS SETOF "__mj"."vwPageWidgetTypes" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."PageWidgetType"
    SET
        "Code" = COALESCE(p_code, "Code"),
        "DisplayName" = COALESCE(p_displayname, "DisplayName"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "Category" = COALESCE(p_category, "Category"),
        "Icon" = CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, "Icon") END,
        "IslandKind" = COALESCE(p_islandkind, "IslandKind"),
        "IslandScriptPath" = CASE WHEN p_islandscriptpath_clear = true THEN NULL ELSE COALESCE(p_islandscriptpath, "IslandScriptPath") END,
        "CustomElementTag" = CASE WHEN p_customelementtag_clear = true THEN NULL ELSE COALESCE(p_customelementtag, "CustomElementTag") END,
        "PropsSchemaJSON" = CASE WHEN p_propsschemajson_clear = true THEN NULL ELSE COALESCE(p_propsschemajson, "PropsSchemaJSON") END,
        "DefaultPropsJSON" = CASE WHEN p_defaultpropsjson_clear = true THEN NULL ELSE COALESCE(p_defaultpropsjson, "DefaultPropsJSON") END,
        "ConfigDriverClass" = CASE WHEN p_configdriverclass_clear = true THEN NULL ELSE COALESCE(p_configdriverclass, "ConfigDriverClass") END,
        "ConversionEventType" = CASE WHEN p_conversioneventtype_clear = true THEN NULL ELSE COALESCE(p_conversioneventtype, "ConversionEventType") END,
        "Aliases" = CASE WHEN p_aliases_clear = true THEN NULL ELSE COALESCE(p_aliases, "Aliases") END,
        "PackageName" = CASE WHEN p_packagename_clear = true THEN NULL ELSE COALESCE(p_packagename, "PackageName") END,
        "Status" = COALESCE(p_status, "Status"),
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwPageWidgetTypes"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spUpdatePageWidgetType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."PageWidgetType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."PageWidgetType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdatePageWidgetType" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."PageWidgetType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Code", "DisplayName", "Description", "Category", "Icon", "IslandKind", "IslandScriptPath", "CustomElementTag", "PropsSchemaJSON", "DefaultPropsJSON", "ConfigDriverClass", "ConversionEventType", "Aliases", "PackageName", "Status") ON TABLE "__mj"."PageWidgetType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdatePageWidgetType" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."PageWidgetType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Code", "DisplayName", "Description", "Category", "Icon", "IslandKind", "IslandScriptPath", "CustomElementTag", "PropsSchemaJSON", "DefaultPropsJSON", "ConfigDriverClass", "ConversionEventType", "Aliases", "PackageName", "Status") ON TABLE "__mj"."PageWidgetType" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the PageWidgetType table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_page_widget_type"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_page_widget_type" ON "__mj"."PageWidgetType";

CREATE TRIGGER "trg_update_page_widget_type"
BEFORE UPDATE ON "__mj"."PageWidgetType"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_page_widget_type"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Page Widget Types
-- Item: spDeletePageWidgetType
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR PageWidgetType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeletePageWidgetType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeletePageWidgetType"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."PageWidgetType"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname = 'spDeletePageWidgetType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."PageWidgetType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."PageWidgetType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeletePageWidgetType" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."PageWidgetType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."PageWidgetType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeletePageWidgetType" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."PageWidgetType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."PageWidgetType" TO "cdp_Integration"';
    END IF;
END $$;
