-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612291910__v6.3.x__Rubric_Criterion_Examples_And_SplitTest_Form.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL +
-- PL/pgSQL triggers + native PG CodeGen objects. Applies standalone via `mj migrate`.
-- ============================================================================

CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================ */
/* MJ Core — Rubric Criterion Graded Examples + SplitTest TargetKind 'Form'     */
/* ============================================================================ */

CREATE TABLE __mj."RubricCriterionExample" (
  "ID" UUID NOT NULL DEFAULT GEN_RANDOM_UUID(),
  "RubricCriterionID" UUID NOT NULL,
  "ScaleLevelID" UUID NULL,
  "NumericValue" DECIMAL(18, 6) NULL,
  "SampleAnswer" TEXT NOT NULL,
  "Rationale" TEXT NOT NULL,
  "Sequence" INT NOT NULL DEFAULT 0,
  CONSTRAINT "PK_RubricCriterionExample" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_RubricCriterionExample_RubricCriterion" FOREIGN KEY ("RubricCriterionID") REFERENCES __mj."RubricCriterion" ("ID"),
  CONSTRAINT "FK_RubricCriterionExample_ScaleLevel" FOREIGN KEY ("ScaleLevelID") REFERENCES __mj."RubricScaleLevel" ("ID"),
  CONSTRAINT "CK_RubricCriterionExample_OneScore" CHECK (
    ("ScaleLevelID" IS NOT NULL AND "NumericValue" IS NULL)
    OR ("ScaleLevelID" IS NULL AND "NumericValue" IS NOT NULL)
  )
);

-- Immutability trigger: graded examples of a non-draft rubric version are frozen.
CREATE OR REPLACE FUNCTION __mj."trgRubricCriterionExample_Immutable_fn"() RETURNS TRIGGER AS $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM __mj."RubricCriterion" c
         INNER JOIN __mj."RubricVersion" v ON v."ID" = c."RubricVersionID"
         WHERE v."Status" <> 'Draft'
           AND c."ID" IN (CASE WHEN TG_OP <> 'INSERT' THEN OLD."RubricCriterionID" END,
                          CASE WHEN TG_OP <> 'DELETE' THEN NEW."RubricCriterionID" END)
    ) THEN
        RAISE EXCEPTION 'Graded examples of a published rubric version cannot be added, changed or removed. Create a new draft version.';
    END IF;
    RETURN NULL;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "trgRubricCriterionExample_Immutable" ON __mj."RubricCriterionExample";
CREATE TRIGGER "trgRubricCriterionExample_Immutable" AFTER INSERT OR UPDATE OR DELETE ON __mj."RubricCriterionExample"
    FOR EACH ROW EXECUTE FUNCTION __mj."trgRubricCriterionExample_Immutable_fn"();

-- Update draft version delete trigger to clean up graded examples before deleting criteria.
CREATE OR REPLACE FUNCTION __mj."trgRubricVersion_Delete_fn"() RETURNS TRIGGER AS $$
BEGIN
    IF OLD."Status" <> 'Draft' THEN
        RAISE EXCEPTION 'A published or retired rubric version cannot be deleted.';
    END IF;

    DELETE FROM __mj."RubricEvaluationScore" sc
     USING __mj."RubricEvaluation" e
     WHERE e."ID" = sc."EvaluationID" AND e."RubricVersionID" = OLD."ID" AND e."Status" = 'Draft';

    DELETE FROM __mj."RubricEvaluation" e
     WHERE e."RubricVersionID" = OLD."ID" AND e."Status" = 'Draft';

    DELETE FROM __mj."RubricCriterionExample" ex
     USING __mj."RubricCriterion" c
     WHERE c."ID" = ex."RubricCriterionID" AND c."RubricVersionID" = OLD."ID";

    DELETE FROM __mj."RubricCriterionLevel" cl
     USING __mj."RubricCriterion" c
     WHERE c."ID" = cl."CriterionID" AND c."RubricVersionID" = OLD."ID";

    UPDATE __mj."RubricCriterion" SET "ParentID" = NULL
     WHERE "RubricVersionID" = OLD."ID" AND "ParentID" IS NOT NULL;

    DELETE FROM __mj."RubricCriterion" WHERE "RubricVersionID" = OLD."ID";

    DELETE FROM __mj."RubricBand" WHERE "RubricVersionID" = OLD."ID";

    RETURN OLD;
END;
$$ LANGUAGE plpgsql;

DO $$
DECLARE
  v_rel regclass := to_regclass('__mj."SplitTest"');
  v_con name;
BEGIN
  SELECT conname INTO v_con
  FROM pg_catalog.pg_constraint
  WHERE conrelid = v_rel
    AND conname IN ('CK_SplitTest_TargetKind', 'ck_splittest_targetkind')
  ORDER BY CASE WHEN conname = 'CK_SplitTest_TargetKind' THEN 0 ELSE 1 END
  LIMIT 1;
  IF v_con IS NULL THEN
    RAISE EXCEPTION 'constraint "%" (or "%") of relation % does not exist', 'CK_SplitTest_TargetKind', 'ck_splittest_targetkind', COALESCE(v_rel::text, '__mj."SplitTest"');
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_rel, v_con);
END $$;

ALTER TABLE __mj."SplitTest"
  ADD CONSTRAINT "CK_SplitTest_TargetKind" CHECK ("TargetKind" IN ('Page', 'Email', 'Prompt', 'Agent', 'Tour', 'Checkout', 'Form', 'Custom'));

COMMENT ON TABLE __mj."RubricCriterionExample" IS 'Graded anchor examples for a rubric criterion, rendered into judge prompts to calibrate scoring and guard against verbosity bias.';
COMMENT ON COLUMN __mj."RubricCriterionExample"."RubricCriterionID" IS 'Foreign key to RubricCriterion owning this graded example.';
COMMENT ON COLUMN __mj."RubricCriterionExample"."ScaleLevelID" IS 'Target RubricScaleLevel for this example when the owning criterion uses a Levels scale. Mutually exclusive with NumericValue.';
COMMENT ON COLUMN __mj."RubricCriterionExample"."NumericValue" IS 'Numeric score for this example when the owning criterion uses a Numeric scale. Mutually exclusive with ScaleLevelID.';
COMMENT ON COLUMN __mj."RubricCriterionExample"."SampleAnswer" IS 'Representative sample answer illustrating the target score level or numeric value.';
COMMENT ON COLUMN __mj."RubricCriterionExample"."Rationale" IS 'Explanation of why the sample answer deserves its assigned score.';
COMMENT ON COLUMN __mj."RubricCriterionExample"."Sequence" IS 'Display and prompt presentation order of graded examples within a criterion.';

-- Deterministic Entity seed matching SQL Server EntityID so CodeGen adopts the exact same ID on PostgreSQL.
INSERT INTO __mj."Entity" (
  "ID", "Name", "DisplayName", "Description", "NameSuffix", "BaseTable", "BaseView", "SchemaName",
  "IncludeInAPI", "AllowUserSearchAPI", "AllowCaching", "TrackRecordChanges", "AuditRecordAccess",
  "AuditViewRuns", "AllowAllRowsAPI", "AllowCreateAPI", "AllowUpdateAPI", "AllowDeleteAPI",
  "UserViewMaxRows", "__mj_CreatedAt", "__mj_UpdatedAt"
)
SELECT
  CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS UUID),
  'MJ: Rubric Criterion Examples',
  'Rubric Criterion Examples',
  'Graded anchor examples for a rubric criterion, rendered into judge prompts to calibrate scoring and guard against verbosity bias.',
  NULL, 'RubricCriterionExample', 'vwRubricCriterionExamples', '__mj',
  TRUE, TRUE, TRUE, TRUE, FALSE, FALSE, FALSE, TRUE, TRUE, TRUE, 1000, NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."Entity" WHERE "BaseTable" = 'RubricCriterionExample' AND "SchemaName" = '__mj'
);

-- ApplicationEntity + EntityPermission rows matching SQL Server CodeGen (UI read-only, Developer & Integration full CRUD).
INSERT INTO __mj."ApplicationEntity" (
  "ApplicationID", "EntityID", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt"
)
SELECT
  CAST('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS UUID),
  (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."ApplicationEntity" WHERE "ApplicationID" = CAST('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)),
  NOW(),
  NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."ApplicationEntity"
  WHERE "ApplicationID" = CAST('EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
    AND "EntityID" = CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS UUID)
);

INSERT INTO __mj."EntityPermission" (
  "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt"
)
SELECT CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS UUID), CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID), 'Allow', TRUE, FALSE, FALSE, FALSE, NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."EntityPermission"
  WHERE "EntityID" = CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS UUID)
    AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
    AND "Type" = 'Allow'
);

INSERT INTO __mj."EntityPermission" (
  "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt"
)
SELECT CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS UUID), CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID), 'Allow', TRUE, TRUE, TRUE, TRUE, NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."EntityPermission"
  WHERE "EntityID" = CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS UUID)
    AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
    AND "Type" = 'Allow'
);

INSERT INTO __mj."EntityPermission" (
  "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt"
)
SELECT CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS UUID), CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID), 'Allow', TRUE, TRUE, TRUE, TRUE, NOW(), NOW()
WHERE NOT EXISTS (
  SELECT 1 FROM __mj."EntityPermission"
  WHERE "EntityID" = CAST('e8387769-1b48-406d-ac4f-23e7f716af06' AS UUID)
    AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
    AND "Type" = 'Allow'
);

-- ============================================================================
-- CodeGen objects (native PostgreSQL — baked inline via pg-migrate-v2)
-- ============================================================================

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RubricCriterionExample */
ALTER TABLE "${flyway:defaultSchema}"."RubricCriterionExample" ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW();

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RubricCriterionExample */
ALTER TABLE "${flyway:defaultSchema}"."RubricCriterionExample" ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW();

INSERT INTO "${flyway:defaultSchema}"."EntityField"
         (
            "ID",
            "EntityID",
            "Sequence",
            "Name",
            "DisplayName",
            "Description",
            "Type",
            "Length",
            "Precision",
            "Scale",
            "AllowsNull",
            "DefaultValue",
            "AutoIncrement",
            "AllowUpdateAPI",
            "IsVirtual",
            "IsComputed",
            "RelatedEntityID",
            "RelatedEntityFieldName",
            "IsNameField",
            "IncludeInUserSearchAPI",
            "IncludeRelatedEntityNameFieldInBaseView",
            "DefaultInView",
            "IsPrimaryKey",
            "IsUnique",
            "RelatedEntityDisplayType",
            "__mj_CreatedAt",
            "__mj_UpdatedAt"
         )
         VALUES
         (
            '82daa802-13fb-4855-a26a-3238f6c35b82',
            'e8387769-1b48-406d-ac4f-23e7f716af06', -- Entity: MJ: Rubric Criterion Examples
            (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "${flyway:defaultSchema}"."EntityField" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06'),
            'ID',
            'ID',
            NULL,
            'uniqueidentifier',
            16,
            0,
            0,
            false,
            '(newsequentialid())',
            false,
            false,
            false,
            false,
            NULL,
            NULL,
            false,
            false,
            false,
            false,
            true,
            true,
            'Search',
            NOW(),
            NOW()
         )
      ON CONFLICT DO NOTHING;

INSERT INTO "${flyway:defaultSchema}"."EntityField"
         (
            "ID",
            "EntityID",
            "Sequence",
            "Name",
            "DisplayName",
            "Description",
            "Type",
            "Length",
            "Precision",
            "Scale",
            "AllowsNull",
            "DefaultValue",
            "AutoIncrement",
            "AllowUpdateAPI",
            "IsVirtual",
            "IsComputed",
            "RelatedEntityID",
            "RelatedEntityFieldName",
            "IsNameField",
            "IncludeInUserSearchAPI",
            "IncludeRelatedEntityNameFieldInBaseView",
            "DefaultInView",
            "IsPrimaryKey",
            "IsUnique",
            "RelatedEntityDisplayType",
            "__mj_CreatedAt",
            "__mj_UpdatedAt"
         )
         VALUES
         (
            '51fb643f-cd95-4310-8ca7-24c0a44810e7',
            'e8387769-1b48-406d-ac4f-23e7f716af06', -- Entity: MJ: Rubric Criterion Examples
            (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "${flyway:defaultSchema}"."EntityField" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06'),
            'RubricCriterionID',
            'Rubric Criterion ID',
            'Foreign key to RubricCriterion owning this graded example.',
            'uniqueidentifier',
            16,
            0,
            0,
            false,
            NULL,
            false,
            true,
            false,
            false,
            '49d89cdd-b89f-45d7-a5bb-04fc1c10e71d',
            'ID',
            false,
            false,
            true,
            false,
            false,
            false,
            'Search',
            NOW(),
            NOW()
         )
      ON CONFLICT DO NOTHING;

INSERT INTO "${flyway:defaultSchema}"."EntityField"
         (
            "ID",
            "EntityID",
            "Sequence",
            "Name",
            "DisplayName",
            "Description",
            "Type",
            "Length",
            "Precision",
            "Scale",
            "AllowsNull",
            "DefaultValue",
            "AutoIncrement",
            "AllowUpdateAPI",
            "IsVirtual",
            "IsComputed",
            "RelatedEntityID",
            "RelatedEntityFieldName",
            "IsNameField",
            "IncludeInUserSearchAPI",
            "IncludeRelatedEntityNameFieldInBaseView",
            "DefaultInView",
            "IsPrimaryKey",
            "IsUnique",
            "RelatedEntityDisplayType",
            "__mj_CreatedAt",
            "__mj_UpdatedAt"
         )
         VALUES
         (
            '09f2e335-6a12-4d0b-be3a-9ec11b706043',
            'e8387769-1b48-406d-ac4f-23e7f716af06', -- Entity: MJ: Rubric Criterion Examples
            (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "${flyway:defaultSchema}"."EntityField" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06'),
            'ScaleLevelID',
            'Scale Level ID',
            'Target RubricScaleLevel for this example when the owning criterion uses a Levels scale. Mutually exclusive with NumericValue.',
            'uniqueidentifier',
            16,
            0,
            0,
            true,
            NULL,
            false,
            true,
            false,
            false,
            '2e9627b0-8dc7-4cad-b5a9-a0e0180a660e',
            'ID',
            false,
            false,
            true,
            false,
            false,
            false,
            'Search',
            NOW(),
            NOW()
         )
      ON CONFLICT DO NOTHING;

INSERT INTO "${flyway:defaultSchema}"."EntityField"
         (
            "ID",
            "EntityID",
            "Sequence",
            "Name",
            "DisplayName",
            "Description",
            "Type",
            "Length",
            "Precision",
            "Scale",
            "AllowsNull",
            "DefaultValue",
            "AutoIncrement",
            "AllowUpdateAPI",
            "IsVirtual",
            "IsComputed",
            "RelatedEntityID",
            "RelatedEntityFieldName",
            "IsNameField",
            "IncludeInUserSearchAPI",
            "IncludeRelatedEntityNameFieldInBaseView",
            "DefaultInView",
            "IsPrimaryKey",
            "IsUnique",
            "RelatedEntityDisplayType",
            "__mj_CreatedAt",
            "__mj_UpdatedAt"
         )
         VALUES
         (
            'e8966d7d-321b-41dc-bf35-860e3ac3bab8',
            'e8387769-1b48-406d-ac4f-23e7f716af06', -- Entity: MJ: Rubric Criterion Examples
            (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "${flyway:defaultSchema}"."EntityField" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06'),
            'NumericValue',
            'Numeric Value',
            'Numeric score for this example when the owning criterion uses a Numeric scale. Mutually exclusive with ScaleLevelID.',
            'decimal',
            9,
            18,
            6,
            true,
            NULL,
            false,
            true,
            false,
            false,
            NULL,
            NULL,
            false,
            false,
            false,
            true,
            false,
            false,
            'Search',
            NOW(),
            NOW()
         )
      ON CONFLICT DO NOTHING;

INSERT INTO "${flyway:defaultSchema}"."EntityField"
         (
            "ID",
            "EntityID",
            "Sequence",
            "Name",
            "DisplayName",
            "Description",
            "Type",
            "Length",
            "Precision",
            "Scale",
            "AllowsNull",
            "DefaultValue",
            "AutoIncrement",
            "AllowUpdateAPI",
            "IsVirtual",
            "IsComputed",
            "RelatedEntityID",
            "RelatedEntityFieldName",
            "IsNameField",
            "IncludeInUserSearchAPI",
            "IncludeRelatedEntityNameFieldInBaseView",
            "DefaultInView",
            "IsPrimaryKey",
            "IsUnique",
            "RelatedEntityDisplayType",
            "__mj_CreatedAt",
            "__mj_UpdatedAt"
         )
         VALUES
         (
            '58e68d88-a740-4560-9528-bd01e7c0a442',
            'e8387769-1b48-406d-ac4f-23e7f716af06', -- Entity: MJ: Rubric Criterion Examples
            (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "${flyway:defaultSchema}"."EntityField" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06'),
            'SampleAnswer',
            'Sample Answer',
            'Representative sample answer illustrating the target score level or numeric value.',
            'nvarchar',
            -1,
            0,
            0,
            false,
            NULL,
            false,
            true,
            false,
            false,
            NULL,
            NULL,
            false,
            false,
            false,
            true,
            false,
            false,
            'Search',
            NOW(),
            NOW()
         )
      ON CONFLICT DO NOTHING;

INSERT INTO "${flyway:defaultSchema}"."EntityField"
         (
            "ID",
            "EntityID",
            "Sequence",
            "Name",
            "DisplayName",
            "Description",
            "Type",
            "Length",
            "Precision",
            "Scale",
            "AllowsNull",
            "DefaultValue",
            "AutoIncrement",
            "AllowUpdateAPI",
            "IsVirtual",
            "IsComputed",
            "RelatedEntityID",
            "RelatedEntityFieldName",
            "IsNameField",
            "IncludeInUserSearchAPI",
            "IncludeRelatedEntityNameFieldInBaseView",
            "DefaultInView",
            "IsPrimaryKey",
            "IsUnique",
            "RelatedEntityDisplayType",
            "__mj_CreatedAt",
            "__mj_UpdatedAt"
         )
         VALUES
         (
            '7d5e9d25-f682-4061-ad75-53a6d451463b',
            'e8387769-1b48-406d-ac4f-23e7f716af06', -- Entity: MJ: Rubric Criterion Examples
            (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "${flyway:defaultSchema}"."EntityField" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06'),
            'Rationale',
            'Rationale',
            'Explanation of why the sample answer deserves its assigned score.',
            'nvarchar',
            -1,
            0,
            0,
            false,
            NULL,
            false,
            true,
            false,
            false,
            NULL,
            NULL,
            false,
            false,
            false,
            false,
            false,
            false,
            'Search',
            NOW(),
            NOW()
         )
      ON CONFLICT DO NOTHING;

INSERT INTO "${flyway:defaultSchema}"."EntityField"
         (
            "ID",
            "EntityID",
            "Sequence",
            "Name",
            "DisplayName",
            "Description",
            "Type",
            "Length",
            "Precision",
            "Scale",
            "AllowsNull",
            "DefaultValue",
            "AutoIncrement",
            "AllowUpdateAPI",
            "IsVirtual",
            "IsComputed",
            "RelatedEntityID",
            "RelatedEntityFieldName",
            "IsNameField",
            "IncludeInUserSearchAPI",
            "IncludeRelatedEntityNameFieldInBaseView",
            "DefaultInView",
            "IsPrimaryKey",
            "IsUnique",
            "RelatedEntityDisplayType",
            "__mj_CreatedAt",
            "__mj_UpdatedAt"
         )
         VALUES
         (
            'd88b3091-a364-4ffc-95aa-7bbb6f6062d5',
            'e8387769-1b48-406d-ac4f-23e7f716af06', -- Entity: MJ: Rubric Criterion Examples
            (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "${flyway:defaultSchema}"."EntityField" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06'),
            'Sequence',
            'Sequence',
            'Display and prompt presentation order of graded examples within a criterion.',
            'int',
            4,
            10,
            0,
            false,
            '((0))',
            false,
            true,
            false,
            false,
            NULL,
            NULL,
            false,
            false,
            false,
            false,
            false,
            false,
            'Search',
            NOW(),
            NOW()
         )
      ON CONFLICT DO NOTHING;

INSERT INTO "${flyway:defaultSchema}"."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'e03fc07e-b04a-43e8-af0d-3f01a84c09ad', 'e8387769-1b48-406d-ac4f-23e7f716af06', 'PK_RubricCriterionExample', 'BTree', 'btree', true, true, false, NULL, false, 'Database', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM "${flyway:defaultSchema}"."EntityIndex" existing WHERE existing."EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06' AND existing."Name" = 'PK_RubricCriterionExample');

INSERT INTO "${flyway:defaultSchema}"."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'dbb645bd-ad02-4c8e-9cea-8a334980d5b6', ei."ID", '82daa802-13fb-4855-a26a-3238f6c35b82', NULL, 1, 'Key', 'ASC' FROM "${flyway:defaultSchema}"."EntityIndex" ei WHERE ei."EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06' AND ei."Name" = 'PK_RubricCriterionExample' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM "${flyway:defaultSchema}"."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);

/* SQL text to sync 4 entity field value row(s) for entity field ID 4f0115e7-7af1-44f9-8804-aaba599135ff */
INSERT INTO "${flyway:defaultSchema}"."EntityFieldValue"
                                       ("ID", "EntityFieldID", "Sequence", "Value", "Code", "Source", "__mj_CreatedAt", "__mj_UpdatedAt")
                                    VALUES
                                       ('c4cd2482-261a-480d-99fd-597fc74b148b', '4f0115e7-7af1-44f9-8804-aaba599135ff', 5, 'Form', 'Form', 'Check', NOW(), NOW());

/* Create Entity Relationship: MJ: Rubric Scale Levels -> MJ: Rubric Criterion Examples (One To Many via ScaleLevelID) */
   DO $$ BEGIN
   IF NOT EXISTS (SELECT 1 FROM "${flyway:defaultSchema}"."EntityRelationship" WHERE "ID" = '26d7bf85-f496-40c0-8f16-8db2934f5eab' OR ("EntityID" = '2e9627b0-8dc7-4cad-b5a9-a0e0180a660e' AND "RelatedEntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06' AND "RelatedEntityJoinField" = 'ScaleLevelID')) THEN
      INSERT INTO "${flyway:defaultSchema}"."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt")
                    VALUES ('26d7bf85-f496-40c0-8f16-8db2934f5eab', '2e9627b0-8dc7-4cad-b5a9-a0e0180a660e', 'e8387769-1b48-406d-ac4f-23e7f716af06', 'ScaleLevelID', 'One To Many', true, true, 3, NOW(), NOW());
   END IF;
END $$;

/* Create Entity Relationship: MJ: Rubric Criteria -> MJ: Rubric Criterion Examples (One To Many via RubricCriterionID) */
   DO $$ BEGIN
   IF NOT EXISTS (SELECT 1 FROM "${flyway:defaultSchema}"."EntityRelationship" WHERE "ID" = 'ea66eb8f-d1f6-4fd9-a116-0f061ec9dedf' OR ("EntityID" = '49d89cdd-b89f-45d7-a5bb-04fc1c10e71d' AND "RelatedEntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06' AND "RelatedEntityJoinField" = 'RubricCriterionID')) THEN
      INSERT INTO "${flyway:defaultSchema}"."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt")
                    VALUES ('ea66eb8f-d1f6-4fd9-a116-0f061ec9dedf', '49d89cdd-b89f-45d7-a5bb-04fc1c10e71d', 'e8387769-1b48-406d-ac4f-23e7f716af06', 'RubricCriterionID', 'One To Many', true, true, 4, NOW(), NOW());
   END IF;
END $$;

/* Index for Foreign Keys for RubricCriterionExample */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Rubric Criterion Examples
-- Item: Index for Foreign Keys
-- Generated at: 2026-12-30T01:17:50.179Z
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '${flyway:defaultSchema}'
          AND t.relname = 'RubricCriterionExample'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RubricCriterionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_rubric_criterion_example_rubric_criterion_id"
            ON "${flyway:defaultSchema}"."RubricCriterionExample" ("RubricCriterionID");
    END IF;
END
$$;

-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '${flyway:defaultSchema}'
          AND t.relname = 'RubricCriterionExample'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ScaleLevelID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_rubric_criterion_example_scale_level_id"
            ON "${flyway:defaultSchema}"."RubricCriterionExample" ("ScaleLevelID");
    END IF;
END
$$;

/* Base View SQL for MJ: Rubric Criterion Examples */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Rubric Criterion Examples
-- Item: vwRubricCriterionExamples
-- Generated at: 2026-12-30T01:17:50.184Z
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Rubric Criterion Examples
-----               SCHEMA:      ${flyway:defaultSchema}
-----               BASE TABLE:  RubricCriterionExample
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "${flyway:defaultSchema}"."vwRubricCriterionExamples"
AS
SELECT
    r.*,
    MJRubricCriterion_RubricCriterionID."Name" AS "RubricCriterion",
    MJRubricScaleLevel_ScaleLevelID."Label" AS "ScaleLevel"
FROM
    "${flyway:defaultSchema}"."RubricCriterionExample" AS r
LEFT OUTER JOIN
    "${flyway:defaultSchema}"."RubricCriterion" AS MJRubricCriterion_RubricCriterionID
  ON
    "r"."RubricCriterionID" = MJRubricCriterion_RubricCriterionID."ID"
LEFT OUTER JOIN
    "${flyway:defaultSchema}"."RubricScaleLevel" AS MJRubricScaleLevel_ScaleLevelID
  ON
    "r"."ScaleLevelID" = MJRubricScaleLevel_ScaleLevelID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner)
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '${flyway:defaultSchema}'
    AND c.relname = 'vwRubricCriterionExamples'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '${flyway:defaultSchema}', 'vwRubricCriterionExamples', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '${flyway:defaultSchema}'
        AND vc.relname = 'vwRubricCriterionExamples'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '${flyway:defaultSchema}', 'vwRubricCriterionExamples');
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
  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  CREATE TEMP TABLE _vw_regen_deps (
    schema_name TEXT,
    view_name   TEXT,
    relkind     CHAR(1),
    relispop    BOOLEAN,
    owner_oid   OID,
    owner_name  TEXT,
    definition  TEXT,
    grants_sql  TEXT[],
    reloptions  TEXT[],
    depth       INT
  ) ON COMMIT DROP;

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
      WHERE tn.nspname = '${flyway:defaultSchema}'
        AND tc.relname = 'vwRubricCriterionExamples'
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
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
  CREATE TEMP TABLE _vw_regen_fn_deps (
    schema_name   TEXT,
    fn_name       TEXT,
    fn_oid        OID,
    identity_args TEXT,
    prokind       CHAR(1),
    owner_oid     OID,
    owner_name    TEXT,
    definition    TEXT,
    grants_sql    TEXT[]
  ) ON COMMIT DROP;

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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, depth)
  SELECT
      dn.nspname,
      dc.relname,
      dc.relkind,
      dc.relispopulated,
      dc.relowner,
      pg_catalog.pg_get_userbyid(dc.relowner),
      rtrim(btrim(pg_catalog.pg_get_viewdef(dc.oid), E' \t\r\n'), ';'),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' || quote_ident(dn.nspname) || '.' || quote_ident(dc.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(dc.relacl, pg_catalog.acldefault('r', dc.relowner))) g
        WHERE g.grantee <> dc.relowner
      ), ARRAY[]::TEXT[]),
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
  -- Capture effective target ACL via coalesce(pp.proacl, acldefault('f', pp.proowner))
  -- so both explicit ACLs and proacl IS NULL get an exact target, and after recreate we
  -- revoke all non-owner grantees added by ALTER DEFAULT PRIVILEGES before replaying.
  INSERT INTO _vw_regen_fn_deps (schema_name, fn_name, fn_oid, identity_args, prokind, owner_oid, owner_name, definition, grants_sql)
  SELECT DISTINCT
      pn.nspname,
      pp.proname,
      pp.oid,
      pg_catalog.pg_get_function_identity_arguments(pp.oid),
      pp.prokind,
      pp.proowner,
      pg_catalog.pg_get_userbyid(pp.proowner),
      pg_catalog.pg_get_functiondef(pp.oid),
      COALESCE((
        SELECT array_agg(
          'GRANT ' || g.privilege_type || ' ON ' ||
          (CASE WHEN pp.prokind = 'p' THEN 'PROCEDURE ' ELSE 'FUNCTION ' END) ||
          quote_ident(pn.nspname) || '.' || quote_ident(pp.proname) ||
          '(' || pg_catalog.pg_get_function_identity_arguments(pp.oid) || ')' ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
          ORDER BY g.grantee, g.privilege_type
        )
        FROM pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
        WHERE g.grantee <> pp.proowner
          AND g.privilege_type IN ('EXECUTE')
      ), ARRAY[]::TEXT[])
  FROM pg_proc pp
  JOIN pg_namespace pn ON pn.oid = pp.pronamespace
  WHERE pp.prokind IN ('f', 'p')
    AND EXISTS (
      SELECT 1
      FROM pg_class c
      WHERE (c.oid IN (SELECT view_oid FROM _vw_regen_dep_oids)
             OR c.oid = (SELECT tc.oid FROM pg_class tc
                         JOIN pg_namespace tn ON tn.oid = tc.relnamespace
                         WHERE tn.nspname = '${flyway:defaultSchema}'
                           AND tc.relname = 'vwRubricCriterionExamples'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  -- Pre-flight ownership check: refuse 42P16 CASCADE before dropping anything if the
  -- target view or any captured dependent view or routine is owned by a role whose
  -- privileges current_user does not inherit (USAGE), so OWNER TO and subsequent
  -- reloptions/REVOKE/GRANT statements succeed cleanly.
  SELECT r.oid INTO v_current_user_oid
  FROM pg_catalog.pg_roles r
  WHERE r.rolname = current_user;

  SELECT string_agg(label, ', ' ORDER BY label)
    INTO v_unrestorable_owners
  FROM (
    SELECT format('view %I.%I (owner %I)', '${flyway:defaultSchema}', 'vwRubricCriterionExamples', v_target_owner_name) AS label
    WHERE v_target_owner_oid IS NOT NULL
      AND v_target_owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v_target_owner_oid, 'USAGE')
    UNION ALL
    SELECT format('view %I.%I (owner %I)', v.schema_name, v.view_name, v.owner_name) AS label
    FROM _vw_regen_deps v
    WHERE v.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, v.owner_oid, 'USAGE')
    UNION ALL
    SELECT format('%s %I.%I(%s) (owner %I)', CASE WHEN f.prokind = 'p' THEN 'procedure' ELSE 'function' END, f.schema_name, f.fn_name, f.identity_args, f.owner_name) AS label
    FROM _vw_regen_fn_deps f
    WHERE f.owner_oid <> v_current_user_oid
      AND NOT pg_catalog.pg_has_role(current_user, f.owner_oid, 'USAGE')
  ) u;

  IF v_unrestorable_owners IS NOT NULL THEN
    DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
    DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
    DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
    RAISE EXCEPTION 'vw_regen(%.%): refusing 42P16 CASCADE because current_user (%) cannot restore ownership for: %',
      '${flyway:defaultSchema}', 'vwRubricCriterionExamples', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "${flyway:defaultSchema}"."vwRubricCriterionExamples" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '${flyway:defaultSchema}', 'vwRubricCriterionExamples', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '${flyway:defaultSchema}', 'vwRubricCriterionExamples', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '${flyway:defaultSchema}'
        AND vc.relname = 'vwRubricCriterionExamples'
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
          AND COALESCE(pg_catalog.obj_description(p.oid, 'pg_policy'), '') NOT LIKE '%| PassThrough (%'
      )
  ) INTO v_needs_rls_opts;
  IF v_needs_rls_opts THEN
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '${flyway:defaultSchema}', 'vwRubricCriterionExamples');
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions FROM _vw_regen_deps ORDER BY depth, view_name LOOP
    BEGIN
      IF rec.relkind = 'm' THEN
        -- When the matview belongs to another role, create it WITH NO DATA first,
        -- restore ownership, then REFRESH MATERIALIZED VIEW so PostgreSQL executes
        -- the matview query under the restored owner rather than current_user.
        EXECUTE format(
          'CREATE MATERIALIZED VIEW %I.%I AS %s%s',
          rec.schema_name,
          rec.view_name,
          rec.definition,
          CASE WHEN rec.relispop AND rec.owner_oid = v_current_user_oid THEN '' ELSE ' WITH NO DATA' END
        );
      ELSE
        EXECUTE format('CREATE VIEW %I.%I AS %s', rec.schema_name, rec.view_name, rec.definition);
      END IF;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format(
        'ALTER %s %I.%I OWNER TO %I',
        CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END,
        rec.schema_name,
        rec.view_name,
        rec.owner_name
      );
      IF rec.relkind = 'm' AND rec.relispop THEN
        BEGIN
          EXECUTE format('REFRESH MATERIALIZED VIEW %I.%I', rec.schema_name, rec.view_name);
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort refresh skipped dependent matview %.%: %', rec.schema_name, rec.view_name, SQLERRM;
        END;
      END IF;
    END IF;

    IF rec.relkind = 'v' AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      BEGIN
        IF rec.reloptions IS NOT NULL AND array_length(rec.reloptions, 1) > 0 THEN
          EXECUTE format('ALTER VIEW %I.%I SET (%s)', rec.schema_name, rec.view_name, array_to_string(rec.reloptions, ', '));
        END IF;
        IF v_needs_rls_opts AND rec.view_name NOT ILIKE '%!_Unfiltered' ESCAPE '!' THEN
          EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', rec.schema_name, rec.view_name);
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort reloptions restore skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_class c
      JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
      WHERE n.nspname = rec.schema_name
        AND c.relname = rec.view_name
        AND g.grantee <> c.relowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', rec.schema_name, rec.view_name);
        ELSE
          EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', rec.schema_name, rec.view_name, pg_catalog.pg_get_userbyid(v_revoke_grantee));
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent %.%: %', rec.schema_name, rec.view_name, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent %.% (%): %', rec.schema_name, rec.view_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  -- Replay captured dependent functions AFTER all dependent views are
  -- restored — most codegen-emitted sp* functions reference both the
  -- target view AND the dependent views in their bodies/return types.
  -- Wrapped per-function in its own savepoint so a single failure
  -- doesn't poison subsequent restores or the just-recreated target.
  -- Ownership restoration runs without swallowing errors; exact ACL replay
  -- revokes all non-owner grantees added by default privileges (including PUBLIC)
  -- before replaying the captured target grants.
  FOR rec IN SELECT schema_name, fn_name, identity_args, prokind, owner_oid, owner_name, definition, grants_sql FROM _vw_regen_fn_deps LOOP
    BEGIN
      EXECUTE rec.definition;
    EXCEPTION WHEN OTHERS THEN
      RAISE NOTICE 'Best-effort restore skipped dependent function %.%: %', rec.schema_name, rec.fn_name, SQLERRM;
    END;

    IF rec.owner_oid <> v_current_user_oid AND EXISTS (
      SELECT 1
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
    ) THEN
      EXECUTE format(
        'ALTER %s %I.%I(%s) OWNER TO %I',
        CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
        rec.schema_name,
        rec.fn_name,
        rec.identity_args,
        rec.owner_name
      );
    END IF;

    FOR v_revoke_grantee IN
      SELECT DISTINCT g.grantee
      FROM pg_catalog.pg_proc pp
      JOIN pg_catalog.pg_namespace pn ON pn.oid = pp.pronamespace
      CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(pp.proacl, pg_catalog.acldefault('f', pp.proowner))) g
      WHERE pn.nspname = rec.schema_name
        AND pp.proname = rec.fn_name
        AND pg_catalog.pg_get_function_identity_arguments(pp.oid) = rec.identity_args
        AND g.grantee <> pp.proowner
    LOOP
      BEGIN
        IF v_revoke_grantee = 0 THEN
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM PUBLIC',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args
          );
        ELSE
          EXECUTE format(
            'REVOKE ALL ON %s %I.%I(%s) FROM %I',
            CASE WHEN rec.prokind = 'p' THEN 'PROCEDURE' ELSE 'FUNCTION' END,
            rec.schema_name,
            rec.fn_name,
            rec.identity_args,
            pg_catalog.pg_get_userbyid(v_revoke_grantee)
          );
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE NOTICE 'Best-effort revoke skipped dependent function %.%(%): %', rec.schema_name, rec.fn_name, rec.identity_args, SQLERRM;
      END;
    END LOOP;

    IF rec.grants_sql IS NOT NULL AND array_length(rec.grants_sql, 1) > 0 THEN
      FOREACH v_grant_stmt IN ARRAY rec.grants_sql LOOP
        BEGIN
          EXECUTE v_grant_stmt;
        EXCEPTION WHEN OTHERS THEN
          RAISE NOTICE 'Best-effort grant restore skipped dependent function %.% (%): %', rec.schema_name, rec.fn_name, v_grant_stmt, SQLERRM;
        END;
      END LOOP;
    END IF;
  END LOOP;

  DROP TABLE IF EXISTS pg_temp._vw_regen_deps;
  DROP TABLE IF EXISTS pg_temp._vw_regen_dep_oids;
  DROP TABLE IF EXISTS pg_temp._vw_regen_fn_deps;
END $vw_regen$;

REVOKE SELECT, INSERT, UPDATE, DELETE ON "${flyway:defaultSchema}"."vwRubricCriterionExamples" FROM PUBLIC;
REVOKE SELECT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "${flyway:defaultSchema}"."vwRubricCriterionExamples" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "${flyway:defaultSchema}"."vwRubricCriterionExamples" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "${flyway:defaultSchema}"."vwRubricCriterionExamples" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Integration"';
    END IF;
END $$;

/* Base View Permissions SQL for MJ: Rubric Criterion Examples */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Rubric Criterion Examples
-- Item: Permissions for vwRubricCriterionExamples
-- ============================================================
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "${flyway:defaultSchema}"."vwRubricCriterionExamples" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "${flyway:defaultSchema}"."vwRubricCriterionExamples" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "${flyway:defaultSchema}"."vwRubricCriterionExamples" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Integration"';
    END IF;
END $$;

/* spCreate SQL for MJ: Rubric Criterion Examples */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Rubric Criterion Examples
-- Item: spCreateRubricCriterionExample
-- Generated at: 2026-12-30T01:17:50.184Z
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR RubricCriterionExample
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateRubricCriterionExample'
               AND pronamespace = '${flyway:defaultSchema}'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "${flyway:defaultSchema}"."spCreateRubricCriterionExample"(
    p_id UUID DEFAULT NULL,
    p_rubriccriterionid UUID DEFAULT NULL,
    p_scalelevelid_clear boolean DEFAULT false,
    p_scalelevelid UUID DEFAULT NULL,
    p_numericvalue_clear boolean DEFAULT false,
    p_numericvalue decimal(18, 6) DEFAULT NULL,
    p_sampleanswer TEXT DEFAULT NULL,
    p_rationale TEXT DEFAULT NULL,
    p_sequence int DEFAULT NULL
) RETURNS SETOF "${flyway:defaultSchema}"."vwRubricCriterionExamples" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "${flyway:defaultSchema}"."RubricCriterionExample"
        (
            "ID",
            "RubricCriterionID",
                "ScaleLevelID",
                "NumericValue",
                "SampleAnswer",
                "Rationale",
                "Sequence"
        )
    VALUES
        (
            v_new_id,
            p_rubriccriterionid,
                CASE WHEN p_scalelevelid_clear = true THEN NULL ELSE COALESCE(p_scalelevelid, NULL) END,
                CASE WHEN p_numericvalue_clear = true THEN NULL ELSE COALESCE(p_numericvalue, NULL) END,
                p_sampleanswer,
                p_rationale,
                COALESCE(p_sequence, 0)
        )
    ;

    RETURN QUERY
    SELECT * FROM "${flyway:defaultSchema}"."vwRubricCriterionExamples"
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
        WHERE n.nspname = '${flyway:defaultSchema}'
          AND p.proname = 'spCreateRubricCriterionExample'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;

REVOKE INSERT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_Integration"';
    END IF;
END $$;

/* spCreate Permissions for MJ: Rubric Criterion Examples */
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '${flyway:defaultSchema}'
          AND p.proname = 'spCreateRubricCriterionExample'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;

REVOKE INSERT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT INSERT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT INSERT ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Integration"';
    END IF;
END $$;

/* spUpdate SQL for MJ: Rubric Criterion Examples */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Rubric Criterion Examples
-- Item: spUpdateRubricCriterionExample
-- Generated at: 2026-12-30T01:17:50.185Z
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR RubricCriterionExample
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateRubricCriterionExample'
               AND pronamespace = '${flyway:defaultSchema}'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "${flyway:defaultSchema}"."spUpdateRubricCriterionExample"(
    p_id UUID,
    p_rubriccriterionid UUID DEFAULT NULL,
    p_scalelevelid_clear boolean DEFAULT false,
    p_scalelevelid UUID DEFAULT NULL,
    p_numericvalue_clear boolean DEFAULT false,
    p_numericvalue decimal(18, 6) DEFAULT NULL,
    p_sampleanswer TEXT DEFAULT NULL,
    p_rationale TEXT DEFAULT NULL,
    p_sequence int DEFAULT NULL
) RETURNS SETOF "${flyway:defaultSchema}"."vwRubricCriterionExamples" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "${flyway:defaultSchema}"."RubricCriterionExample"
    SET
        "RubricCriterionID" = COALESCE(p_rubriccriterionid, "RubricCriterionID"),
        "ScaleLevelID" = CASE WHEN p_scalelevelid_clear = true THEN NULL ELSE COALESCE(p_scalelevelid, "ScaleLevelID") END,
        "NumericValue" = CASE WHEN p_numericvalue_clear = true THEN NULL ELSE COALESCE(p_numericvalue, "NumericValue") END,
        "SampleAnswer" = COALESCE(p_sampleanswer, "SampleAnswer"),
        "Rationale" = COALESCE(p_rationale, "Rationale"),
        "Sequence" = COALESCE(p_sequence, "Sequence"),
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
    SELECT * FROM "${flyway:defaultSchema}"."vwRubricCriterionExamples"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION "${flyway:defaultSchema}"."fn_trg_update_rubric_criterion_example"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_rubric_criterion_example" ON "${flyway:defaultSchema}"."RubricCriterionExample";

CREATE TRIGGER "trg_update_rubric_criterion_example"
BEFORE UPDATE ON "${flyway:defaultSchema}"."RubricCriterionExample"
FOR EACH ROW
EXECUTE FUNCTION "${flyway:defaultSchema}"."fn_trg_update_rubric_criterion_example"();

DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '${flyway:defaultSchema}'
          AND p.proname = 'spUpdateRubricCriterionExample'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;

REVOKE UPDATE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_Integration"';
    END IF;
END $$;

/* spUpdate Permissions for MJ: Rubric Criterion Examples */
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '${flyway:defaultSchema}'
          AND p.proname = 'spUpdateRubricCriterionExample'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;

REVOKE UPDATE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT UPDATE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT UPDATE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Integration"';
    END IF;
END $$;

/* spDelete SQL for MJ: Rubric Criterion Examples */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Rubric Criterion Examples
-- Item: spDeleteRubricCriterionExample
-- Generated at: 2026-12-30T01:17:50.185Z
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR RubricCriterionExample
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteRubricCriterionExample'
               AND pronamespace = '${flyway:defaultSchema}'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "${flyway:defaultSchema}"."spDeleteRubricCriterionExample"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "${flyway:defaultSchema}"."RubricCriterionExample"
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
        WHERE n.nspname = '${flyway:defaultSchema}'
          AND p.proname = 'spDeleteRubricCriterionExample'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;

REVOKE DELETE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_Integration"';
    END IF;
END $$;

/* spDelete Permissions for MJ: Rubric Criterion Examples */
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '${flyway:defaultSchema}'
          AND p.proname = 'spDeleteRubricCriterionExample'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO %I', r.sig, 'cdp_Developer');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('GRANT EXECUTE ON ROUTINE %s TO %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;

REVOKE DELETE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM PUBLIC;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT DELETE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT DELETE ON TABLE "${flyway:defaultSchema}"."RubricCriterionExample" TO "cdp_Integration"';
    END IF;
END $$;

/* SQL text to insert 5 new entity field(s) */

      
         INSERT INTO "${flyway:defaultSchema}"."EntityField"
         (
            "ID",
            "EntityID",
            "Sequence",
            "Name",
            "DisplayName",
            "Description",
            "Type",
            "Length",
            "Precision",
            "Scale",
            "AllowsNull",
            "DefaultValue",
            "AutoIncrement",
            "AllowUpdateAPI",
            "IsVirtual",
            "IsComputed",
            "RelatedEntityID",
            "RelatedEntityFieldName",
            "IsNameField",
            "IncludeInUserSearchAPI",
            "IncludeRelatedEntityNameFieldInBaseView",
            "DefaultInView",
            "IsPrimaryKey",
            "IsUnique",
            "RelatedEntityDisplayType",
            "__mj_CreatedAt",
            "__mj_UpdatedAt"
         )
         VALUES
         (
            '5cd2a8aa-ddd7-4a10-9fb6-95f07e8abb5c',
            'e8387769-1b48-406d-ac4f-23e7f716af06', -- Entity: MJ: Rubric Criterion Examples
            (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "${flyway:defaultSchema}"."EntityField" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06'),
            '__mj_CreatedAt',
            'Created At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            false,
            '(sysdatetimeoffset())',
            false,
            false,
            false,
            false,
            NULL,
            NULL,
            false,
            false,
            false,
            false,
            false,
            false,
            'Search',
            NOW(),
            NOW()
         )
      ON CONFLICT DO NOTHING;

INSERT INTO "${flyway:defaultSchema}"."EntityField"
         (
            "ID",
            "EntityID",
            "Sequence",
            "Name",
            "DisplayName",
            "Description",
            "Type",
            "Length",
            "Precision",
            "Scale",
            "AllowsNull",
            "DefaultValue",
            "AutoIncrement",
            "AllowUpdateAPI",
            "IsVirtual",
            "IsComputed",
            "RelatedEntityID",
            "RelatedEntityFieldName",
            "IsNameField",
            "IncludeInUserSearchAPI",
            "IncludeRelatedEntityNameFieldInBaseView",
            "DefaultInView",
            "IsPrimaryKey",
            "IsUnique",
            "RelatedEntityDisplayType",
            "__mj_CreatedAt",
            "__mj_UpdatedAt"
         )
         VALUES
         (
            '127b547e-d9b6-48f2-b44b-d9de58a974b7',
            'e8387769-1b48-406d-ac4f-23e7f716af06', -- Entity: MJ: Rubric Criterion Examples
            (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "${flyway:defaultSchema}"."EntityField" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06'),
            '__mj_UpdatedAt',
            'Updated At',
            NULL,
            'datetimeoffset',
            10,
            34,
            7,
            false,
            '(sysdatetimeoffset())',
            false,
            false,
            false,
            false,
            NULL,
            NULL,
            false,
            false,
            false,
            false,
            false,
            false,
            'Search',
            NOW(),
            NOW()
         )
      ON CONFLICT DO NOTHING;

INSERT INTO "${flyway:defaultSchema}"."EntityField"
         (
            "ID",
            "EntityID",
            "Sequence",
            "Name",
            "DisplayName",
            "Description",
            "Type",
            "Length",
            "Precision",
            "Scale",
            "AllowsNull",
            "DefaultValue",
            "AutoIncrement",
            "AllowUpdateAPI",
            "IsVirtual",
            "IsComputed",
            "RelatedEntityID",
            "RelatedEntityFieldName",
            "IsNameField",
            "IncludeInUserSearchAPI",
            "IncludeRelatedEntityNameFieldInBaseView",
            "DefaultInView",
            "IsPrimaryKey",
            "IsUnique",
            "RelatedEntityDisplayType",
            "__mj_CreatedAt",
            "__mj_UpdatedAt"
         )
         VALUES
         (
            'b141bea2-1aa6-4f51-8705-e0648481bb33',
            'e8387769-1b48-406d-ac4f-23e7f716af06', -- Entity: MJ: Rubric Criterion Examples
            (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "${flyway:defaultSchema}"."EntityField" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06'),
            'RubricCriterion',
            'Rubric Criterion',
            NULL,
            'nvarchar',
            510,
            0,
            0,
            true,
            NULL,
            false,
            false,
            true,
            false,
            NULL,
            NULL,
            false,
            false,
            false,
            false,
            false,
            false,
            'Search',
            NOW(),
            NOW()
         )
      ON CONFLICT DO NOTHING;

INSERT INTO "${flyway:defaultSchema}"."EntityField"
         (
            "ID",
            "EntityID",
            "Sequence",
            "Name",
            "DisplayName",
            "Description",
            "Type",
            "Length",
            "Precision",
            "Scale",
            "AllowsNull",
            "DefaultValue",
            "AutoIncrement",
            "AllowUpdateAPI",
            "IsVirtual",
            "IsComputed",
            "RelatedEntityID",
            "RelatedEntityFieldName",
            "IsNameField",
            "IncludeInUserSearchAPI",
            "IncludeRelatedEntityNameFieldInBaseView",
            "DefaultInView",
            "IsPrimaryKey",
            "IsUnique",
            "RelatedEntityDisplayType",
            "__mj_CreatedAt",
            "__mj_UpdatedAt"
         )
         VALUES
         (
            '594efda5-bd1b-4a12-9ad5-ad50f194c84c',
            'e8387769-1b48-406d-ac4f-23e7f716af06', -- Entity: MJ: Rubric Criterion Examples
            (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM "${flyway:defaultSchema}"."EntityField" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06'),
            'ScaleLevel',
            'Scale Level',
            NULL,
            'nvarchar',
            200,
            0,
            0,
            true,
            NULL,
            false,
            false,
            true,
            false,
            NULL,
            NULL,
            false,
            false,
            false,
            false,
            false,
            false,
            'Search',
            NOW(),
            NOW()
         )
      ON CONFLICT DO NOTHING;

INSERT INTO "${flyway:defaultSchema}"."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT '6bef141f-1e74-4971-9d55-ed2165320b2e', 'e8387769-1b48-406d-ac4f-23e7f716af06', 'idx_auto_mj_fkey_rubric_criterion_example_rubric_criterion_id', 'BTree', 'btree', false, false, false, NULL, false, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM "${flyway:defaultSchema}"."EntityIndex" existing WHERE existing."EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06' AND existing."Name" = 'idx_auto_mj_fkey_rubric_criterion_example_rubric_criterion_id');

INSERT INTO "${flyway:defaultSchema}"."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT '15713b29-2840-4134-b6ab-3f01fe60ff89', ei."ID", '51fb643f-cd95-4310-8ca7-24c0a44810e7', NULL, 1, 'Key', 'ASC' FROM "${flyway:defaultSchema}"."EntityIndex" ei WHERE ei."EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06' AND ei."Name" = 'idx_auto_mj_fkey_rubric_criterion_example_rubric_criterion_id' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM "${flyway:defaultSchema}"."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);

INSERT INTO "${flyway:defaultSchema}"."EntityIndex" ("ID", "EntityID", "Name", "IndexType", "NativeType", "IsUnique", "IsPrimaryKey", "IsClustered", "FilterDefinition", "HasExpressions", "Source", "Status", "Description") SELECT 'c0a4be8c-dae1-476c-8b16-04fbad42d06d', 'e8387769-1b48-406d-ac4f-23e7f716af06', 'idx_auto_mj_fkey_rubric_criterion_example_scale_level_id', 'BTree', 'btree', false, false, false, NULL, false, 'CodeGen', 'Active', NULL WHERE NOT EXISTS (SELECT 1 FROM "${flyway:defaultSchema}"."EntityIndex" existing WHERE existing."EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06' AND existing."Name" = 'idx_auto_mj_fkey_rubric_criterion_example_scale_level_id');

INSERT INTO "${flyway:defaultSchema}"."EntityIndexField" ("ID", "EntityIndexID", "EntityFieldID", "Expression", "Sequence", "Role", "SortDirection") SELECT 'a7074386-8eeb-4919-a1a8-3ffcaef60e8f', ei."ID", '09f2e335-6a12-4d0b-be3a-9ec11b706043', NULL, 1, 'Key', 'ASC' FROM "${flyway:defaultSchema}"."EntityIndex" ei WHERE ei."EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06' AND ei."Name" = 'idx_auto_mj_fkey_rubric_criterion_example_scale_level_id' AND ei."Status" = 'Active' AND NOT EXISTS (SELECT 1 FROM "${flyway:defaultSchema}"."EntityIndexField" existingField WHERE existingField."EntityIndexID" = ei."ID" AND existingField."Sequence" = 1);

/* Set entity icon to fa fa-award */

               UPDATE "${flyway:defaultSchema}"."Entity"
               SET "Icon" = 'fa fa-award', "__mj_UpdatedAt" = NOW()
               WHERE "ID" = 'e8387769-1b48-406d-ac4f-23e7f716af06';

/* Insert FieldCategoryInfo setting for entity */
DO $$ BEGIN
   IF NOT EXISTS (SELECT 1 FROM "${flyway:defaultSchema}"."EntitySetting" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06' AND "Name" = 'FieldCategoryInfo') THEN
      INSERT INTO "${flyway:defaultSchema}"."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt")
               VALUES ('db936810-2ab3-5ad2-b956-21fa4aa20d2c', 'e8387769-1b48-406d-ac4f-23e7f716af06', 'FieldCategoryInfo', '{
  "Criterion Mapping": {
    "description": "Associations linking the graded example to its rubric criterion",
    "icon": "fa fa-link"
  },
  "Example Content": {
    "description": "Sample answer text, rationale, and display sequence",
    "icon": "fa fa-file-alt"
  },
  "Scoring Calibration": {
    "description": "Target scale level or numeric value for calibration",
    "icon": "fa fa-sliders-h"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  }
}', NOW(), NOW());
   END IF;
END $$;

/* Insert FieldCategoryIcons setting (legacy) */
DO $$ BEGIN
   IF NOT EXISTS (SELECT 1 FROM "${flyway:defaultSchema}"."EntitySetting" WHERE "EntityID" = 'e8387769-1b48-406d-ac4f-23e7f716af06' AND "Name" = 'FieldCategoryIcons') THEN
      INSERT INTO "${flyway:defaultSchema}"."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt")
               VALUES ('7e29a076-fca0-5f5d-a87a-19cafb4b45f5', 'e8387769-1b48-406d-ac4f-23e7f716af06', 'FieldCategoryIcons', '{
  "Criterion Mapping": "fa fa-link",
  "Example Content": "fa fa-file-alt",
  "Scoring Calibration": "fa fa-sliders-h",
  "System Metadata": "fa fa-cog"
}', NOW(), NOW());
   END IF;
END $$;
