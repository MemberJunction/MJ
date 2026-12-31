-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612302315__v6.3.x__Remote_Operation_Governance_And_Overrides.sql
-- -- Split-and-regenerate with INLINE NATIVE CodeGen baking
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

ALTER TABLE __mj."RemoteOperation"
  ADD COLUMN "ExposureTier" VARCHAR(30) NOT NULL DEFAULT 'Internal'
    CONSTRAINT "CK_RemoteOperation_ExposureTier" CHECK ("ExposureTier" IN ('Internal', 'AuthenticatedExternal', 'PublicAnonymous')),
  ADD COLUMN "ApplicationID" UUID NULL
    CONSTRAINT "FK_RemoteOperation_Application" REFERENCES __mj."Application" ("ID"),
  ADD COLUMN "AuthorizationID" UUID NULL
    CONSTRAINT "FK_RemoteOperation_Authorization" REFERENCES __mj."Authorization" ("ID"),
  ADD COLUMN "AllowedPrincipalClasses" VARCHAR(200) NULL,
  ADD COLUMN "SideEffectClass" VARCHAR(20) NOT NULL DEFAULT 'Write'
    CONSTRAINT "CK_RemoteOperation_SideEffectClass" CHECK ("SideEffectClass" IN ('Read', 'Write', 'Admin')),
  ADD COLUMN "MaxCallsPerMinute" INTEGER NULL
    CONSTRAINT "CK_RemoteOperation_MaxCallsPerMinute" CHECK ("MaxCallsPerMinute" > 0),
  ADD COLUMN "MaxInputBytes" INTEGER NULL
    CONSTRAINT "CK_RemoteOperation_MaxInputBytes" CHECK ("MaxInputBytes" > 0),
  ADD COLUMN "DefaultAuditLevel" VARCHAR(20) NOT NULL DEFAULT 'Errors'
    CONSTRAINT "CK_RemoteOperation_DefaultAuditLevel" CHECK ("DefaultAuditLevel" IN ('None', 'Errors', 'Always')),
  ADD COLUMN "OperatorExposureOverride" VARCHAR(30) NULL
    CONSTRAINT "CK_RemoteOperation_OperatorExposureOverride" CHECK ("OperatorExposureOverride" IN ('Internal', 'AuthenticatedExternal', 'PublicAnonymous')),
  ADD COLUMN "OperatorIsInvokableOverride" BOOLEAN NULL,
  ADD COLUMN "OperatorMaxCallsPerMinuteOverride" INTEGER NULL
    CONSTRAINT "CK_RemoteOperation_OperatorMaxCallsPerMinuteOverride" CHECK ("OperatorMaxCallsPerMinuteOverride" > 0);

COMMENT ON COLUMN __mj."RemoteOperation"."ExposureTier" IS 'Publication exposure tier for this Remote Operation: Internal (staff/server only), AuthenticatedExternal (authenticated external surfaces), or PublicAnonymous (publicly callable on external surfaces). Effective policy is Code Floor intersect Release Metadata intersect Operator Override.';

COMMENT ON COLUMN __mj."RemoteOperation"."ApplicationID" IS 'Optional foreign key to Application for application-level Remote Operation governance and scoping.';

COMMENT ON COLUMN __mj."RemoteOperation"."AuthorizationID" IS 'Optional foreign key to Authorization evaluated centrally via AuthorizationEvaluator before invoking this Remote Operation.';

COMMENT ON COLUMN __mj."RemoteOperation"."AllowedPrincipalClasses" IS 'Optional comma-delimited allowlist of principal authentication classes permitted to invoke this operation (UserJWT, APIKey, MagicLink, PublicAnonymous, System). NULL inherits tier defaults.';

COMMENT ON COLUMN __mj."RemoteOperation"."SideEffectClass" IS 'Coarse side-effect classification: Read, Write, or Admin. Drives HTTP GET eligibility (Read + PublicAnonymous only) and public exposure invariants.';

COMMENT ON COLUMN __mj."RemoteOperation"."MaxCallsPerMinute" IS 'Optional per-principal sliding-window rate limit (maximum calls per minute) enforced centrally in the Remote Operation dispatcher.';

COMMENT ON COLUMN __mj."RemoteOperation"."MaxInputBytes" IS 'Optional maximum serialized input payload size in bytes enforced before scope resolution and handler execution.';

COMMENT ON COLUMN __mj."RemoteOperation"."DefaultAuditLevel" IS 'Default audit-logging verbosity for invocations of this operation: None, Errors (log failures only), or Always (log every invocation).';

COMMENT ON COLUMN __mj."RemoteOperation"."OperatorExposureOverride" IS 'Sync-exempt operator exposure ceiling override (Internal, AuthenticatedExternal, or PublicAnonymous). Can only demote below Code Floor and Release Metadata; preserved across metadata sync.';

COMMENT ON COLUMN __mj."RemoteOperation"."OperatorIsInvokableOverride" IS 'Sync-exempt operator emergency kill-switch. When 0, invocation is refused across all channels even when Status is Active; preserved across metadata sync.';

COMMENT ON COLUMN __mj."RemoteOperation"."OperatorMaxCallsPerMinuteOverride" IS 'Sync-exempt operator rate-limit ceiling override (maximum calls per minute). Tightens below MaxCallsPerMinute when lower; preserved across metadata sync.';

/* Enforce per-user setting uniqueness on (UserID, Setting) so concurrent UserSettings.SetMine */
/* upserts are atomic across multi-instance server deployments (retaining the latest row if duplicates exist). */
WITH "RankedUserSettings" AS (
  SELECT
    "ID",
    ROW_NUMBER() OVER (
      PARTITION BY "UserID", "Setting"
      ORDER BY "__mj_UpdatedAt" DESC NULLS LAST, "ID" DESC NULLS LAST
    ) AS "RowNum",
    "ctid" AS "mj_ctid"
  FROM __mj."UserSetting"
)
DELETE FROM __mj."UserSetting"
WHERE
  "ctid" IN (
    SELECT
      "mj_ctid"
    FROM "RankedUserSettings"
    WHERE
      "RowNum" > 1
  );

-- Flush any pending deferred trigger events from prior DML so the index DDL below can proceed.
SET CONSTRAINTS ALL IMMEDIATE;
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = (SELECT nspname FROM pg_catalog.pg_namespace WHERE oid = to_regnamespace('__mj')) AND tablename = 'UserSetting' AND indexname = 'UQ_UserSetting_UserID_Setting') THEN
    CREATE UNIQUE INDEX "UQ_UserSetting_UserID_Setting" ON __mj."UserSetting"("UserID", "Setting") NULLS NOT DISTINCT;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b78759e6-b3b0-4755-9264-ae2b14ae1a5f' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'ExposureTier')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b78759e6-b3b0-4755-9264-ae2b14ae1a5f', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'ExposureTier', 'Exposure Tier', 'Publication exposure tier for this Remote Operation: Internal (staff/server only), AuthenticatedExternal (authenticated external surfaces), or PublicAnonymous (publicly callable on external surfaces). Effective policy is Code Floor intersect Release Metadata intersect Operator Override.', 'nvarchar', 60, 0, 0, FALSE, 'Internal', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '490d8b5b-ec6b-48cf-919e-428b0766d53b' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'ApplicationID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('490d8b5b-ec6b-48cf-919e-428b0766d53b', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'ApplicationID', 'Application ID', 'Optional foreign key to Application for application-level Remote Operation governance and scoping.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E8238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a8c7651a-a4c1-402d-b09c-4e2a6e4e4b9d' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'AuthorizationID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a8c7651a-a4c1-402d-b09c-4e2a6e4e4b9d', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'AuthorizationID', 'Authorization ID', 'Optional foreign key to Authorization evaluated centrally via AuthorizationEvaluator before invoking this Remote Operation.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'F9238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3d3de6e1-0bba-41e8-829f-0723fd318145' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'AllowedPrincipalClasses')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3d3de6e1-0bba-41e8-829f-0723fd318145', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'AllowedPrincipalClasses', 'Allowed Principal Classes', 'Optional comma-delimited allowlist of principal authentication classes permitted to invoke this operation (UserJWT, APIKey, MagicLink, PublicAnonymous, System). NULL inherits tier defaults.', 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1497f630-7124-4f27-a41a-4c3b12164cce' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'SideEffectClass')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1497f630-7124-4f27-a41a-4c3b12164cce', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'SideEffectClass', 'Side Effect Class', 'Coarse side-effect classification: Read, Write, or Admin. Drives HTTP GET eligibility (Read + PublicAnonymous only) and public exposure invariants.', 'nvarchar', 40, 0, 0, FALSE, 'Write', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '68f8c23c-01b7-4516-af5f-30ede9270e96' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'MaxCallsPerMinute')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('68f8c23c-01b7-4516-af5f-30ede9270e96', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'MaxCallsPerMinute', 'Max Calls Per Minute', 'Optional per-principal sliding-window rate limit (maximum calls per minute) enforced centrally in the Remote Operation dispatcher.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '05a1e4f7-a893-4ac4-a52f-f03d8b0dfaa0' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'MaxInputBytes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('05a1e4f7-a893-4ac4-a52f-f03d8b0dfaa0', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'MaxInputBytes', 'Max Input Bytes', 'Optional maximum serialized input payload size in bytes enforced before scope resolution and handler execution.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ba040135-92f4-42b3-aaab-d9fcf5d45519' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'DefaultAuditLevel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ba040135-92f4-42b3-aaab-d9fcf5d45519', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'DefaultAuditLevel', 'Default Audit Level', 'Default audit-logging verbosity for invocations of this operation: None, Errors (log failures only), or Always (log every invocation).', 'nvarchar', 40, 0, 0, FALSE, 'Errors', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '73951859-38e5-4873-8320-f8079aafb5be' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'OperatorExposureOverride')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('73951859-38e5-4873-8320-f8079aafb5be', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'OperatorExposureOverride', 'Operator Exposure Override', 'Sync-exempt operator exposure ceiling override (Internal, AuthenticatedExternal, or PublicAnonymous). Can only demote below Code Floor and Release Metadata; preserved across metadata sync.', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a4947982-3593-4f6b-bf9c-8a03edec08f3' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'OperatorIsInvokableOverride')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a4947982-3593-4f6b-bf9c-8a03edec08f3', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'OperatorIsInvokableOverride', 'Operator Is Invokable Override', 'Sync-exempt operator emergency kill-switch. When 0, invocation is refused across all channels even when Status is Active; preserved across metadata sync.', 'bit', 1, 1, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a6116033-fd09-45ea-a267-9e5a189c4e45' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'OperatorMaxCallsPerMinuteOverride')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a6116033-fd09-45ea-a267-9e5a189c4e45', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'OperatorMaxCallsPerMinuteOverride', 'Operator Max Calls Per Minute Override', 'Sync-exempt operator rate-limit ceiling override (maximum calls per minute). Tightens below MaxCallsPerMinute when lower; preserved across metadata sync.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync 3 entity field value row(s) for entity field ID B78759E6-B3B0-4755-9264-AE2B14AE1A5F */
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
    'c79d20cd-c063-4c92-b5cd-ddbed165da35',
    'B78759E6-B3B0-4755-9264-AE2B14AE1A5F',
    1,
    'AuthenticatedExternal',
    'AuthenticatedExternal',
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
    'b91a8ad8-35b0-4114-8933-d39373592ff1',
    'B78759E6-B3B0-4755-9264-AE2B14AE1A5F',
    2,
    'Internal',
    'Internal',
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
    'b659682e-4402-4b35-9eb2-99d89c3ee897',
    'B78759E6-B3B0-4755-9264-AE2B14AE1A5F',
    3,
    'PublicAnonymous',
    'PublicAnonymous',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID B78759E6-B3B0-4755-9264-AE2B14AE1A5F */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'B78759E6-B3B0-4755-9264-AE2B14AE1A5F';
/* SQL text to sync 3 entity field value row(s) for entity field ID 1497F630-7124-4F27-A41A-4C3B12164CCE */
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
    'b47de1b2-68a8-4a44-aaa6-96204c993da2',
    '1497F630-7124-4F27-A41A-4C3B12164CCE',
    1,
    'Admin',
    'Admin',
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
    '5ea96493-141f-45c9-b25b-b4d427f5e382',
    '1497F630-7124-4F27-A41A-4C3B12164CCE',
    2,
    'Read',
    'Read',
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
    '3f544f2c-fd0d-4712-b97d-4cd6f2750f33',
    '1497F630-7124-4F27-A41A-4C3B12164CCE',
    3,
    'Write',
    'Write',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 1497F630-7124-4F27-A41A-4C3B12164CCE */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '1497F630-7124-4F27-A41A-4C3B12164CCE';
/* SQL text to sync 3 entity field value row(s) for entity field ID BA040135-92F4-42B3-AAAB-D9FCF5D45519 */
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
    'e6893c56-215a-4201-a2d1-747ed4fe5169',
    'BA040135-92F4-42B3-AAAB-D9FCF5D45519',
    1,
    'Always',
    'Always',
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
    'ebb4fd16-e200-453e-9f53-8fa7202208e1',
    'BA040135-92F4-42B3-AAAB-D9FCF5D45519',
    2,
    'Errors',
    'Errors',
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
    '7ec0a1cf-aef9-4594-96aa-dae1ad6843bb',
    'BA040135-92F4-42B3-AAAB-D9FCF5D45519',
    3,
    'None',
    'None',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID BA040135-92F4-42B3-AAAB-D9FCF5D45519 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'BA040135-92F4-42B3-AAAB-D9FCF5D45519';
/* SQL text to sync 3 entity field value row(s) for entity field ID 73951859-38E5-4873-8320-F8079AAFB5BE */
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
    '85529f61-101a-48df-b639-4e06ad1d7984',
    '73951859-38E5-4873-8320-F8079AAFB5BE',
    1,
    'AuthenticatedExternal',
    'AuthenticatedExternal',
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
    '1cc237af-ac21-4319-9c8d-b6b908c2690e',
    '73951859-38E5-4873-8320-F8079AAFB5BE',
    2,
    'Internal',
    'Internal',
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
    '4b55cc78-a143-4659-961a-63843c26ebba',
    '73951859-38E5-4873-8320-F8079AAFB5BE',
    3,
    'PublicAnonymous',
    'PublicAnonymous',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 73951859-38E5-4873-8320-F8079AAFB5BE */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '73951859-38E5-4873-8320-F8079AAFB5BE';
/* Create Entity Relationship: MJ: Applications -> MJ: Remote Operations (One To Many via ApplicationID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'da69582b-4da9-4b4a-8cb1-2de51f68c519' OR ("EntityID" = 'E8238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "RelatedEntityJoinField" = 'ApplicationID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('da69582b-4da9-4b4a-8cb1-2de51f68c519', 'E8238F34-2837-EF11-86D4-6045BDEE16E6', '2758D216-C4D2-4FC4-8348-781372736159', 'ApplicationID', 'One To Many', TRUE, TRUE, 15, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'b49774f1-b540-4811-a959-73d72d84db4f' OR ("EntityID" = 'F9238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "RelatedEntityJoinField" = 'AuthorizationID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b49774f1-b540-4811-a959-73d72d84db4f', 'F9238F34-2837-EF11-86D4-6045BDEE16E6', '2758D216-C4D2-4FC4-8348-781372736159', 'AuthorizationID', 'One To Many', TRUE, TRUE, 7, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3d2666fc-bcf9-48ce-8ff3-1af892ed5ef6' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'Application')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3d2666fc-bcf9-48ce-8ff3-1af892ed5ef6', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'Application', 'Application', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1c29765b-5ae6-4e04-83b7-6eeed9f3f43a' OR ("EntityID" = '2758D216-C4D2-4FC4-8348-781372736159' AND "Name" = 'Authorization')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1c29765b-5ae6-4e04-83b7-6eeed9f3f43a', '2758D216-C4D2-4FC4-8348-781372736159' /* Entity: MJ: Remote Operations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2758D216-C4D2-4FC4-8348-781372736159'), 'Authorization', 'Authorization', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  PERFORM __mj."spUpdateEntityFieldRelatedEntityNameFieldMap"(
    p_entityfieldid => '490D8B5B-EC6B-48CF-919E-428B0766D53B',
    p_relatedentitynamefieldmap => 'Application'
  );
  PERFORM __mj."spUpdateEntityFieldRelatedEntityNameFieldMap"(
    p_entityfieldid => 'A8C7651A-A4C1-402D-B09C-4E2A6E4E4B9D',
    p_relatedentitynamefieldmap => 'Authorization'
  );
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Remote Operations
-- Item: Index for Foreign Keys
-- ============================================================
-- Skipped when another non-partial index already leads with the column.
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_index ix
        INNER JOIN pg_class t ON t.oid = ix.indrelid
        INNER JOIN pg_namespace n ON n.oid = t.relnamespace
        WHERE n.nspname = '__mj'
          AND t.relname = 'RemoteOperation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CategoryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_remote_operation_category_id"
            ON "__mj"."RemoteOperation" ("CategoryID");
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
        WHERE n.nspname = '__mj'
          AND t.relname = 'RemoteOperation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CodeApprovedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_remote_operation_code_approved_by_user_id"
            ON "__mj"."RemoteOperation" ("CodeApprovedByUserID");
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
        WHERE n.nspname = '__mj'
          AND t.relname = 'RemoteOperation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ApplicationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_remote_operation_application_id"
            ON "__mj"."RemoteOperation" ("ApplicationID");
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
        WHERE n.nspname = '__mj'
          AND t.relname = 'RemoteOperation'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AuthorizationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_remote_operation_authorization_id"
            ON "__mj"."RemoteOperation" ("AuthorizationID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Remote Operations
-- Item: vwRemoteOperations
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Remote Operations
-----               SCHEMA:      __mj
-----               BASE TABLE:  RemoteOperation
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwRemoteOperations"
AS
SELECT
    r.*,
    MJRemoteOperationCategory_CategoryID."Name" AS "Category",
    MJUser_CodeApprovedByUserID."Name" AS "CodeApprovedByUser",
    MJApplication_ApplicationID."Name" AS "Application",
    MJAuthorization_AuthorizationID."Name" AS "Authorization"
FROM
    "__mj"."RemoteOperation" AS r
LEFT OUTER JOIN
    "__mj"."RemoteOperationCategory" AS MJRemoteOperationCategory_CategoryID
  ON
    "r"."CategoryID" = MJRemoteOperationCategory_CategoryID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_CodeApprovedByUserID
  ON
    "r"."CodeApprovedByUserID" = MJUser_CodeApprovedByUserID."ID"
LEFT OUTER JOIN
    "__mj"."Application" AS MJApplication_ApplicationID
  ON
    "r"."ApplicationID" = MJApplication_ApplicationID."ID"
LEFT OUTER JOIN
    "__mj"."Authorization" AS MJAuthorization_AuthorizationID
  ON
    "r"."AuthorizationID" = MJAuthorization_AuthorizationID."ID"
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
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwRemoteOperations'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRemoteOperations', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRemoteOperations'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRemoteOperations');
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
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwRemoteOperations'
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
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwRemoteOperations'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwRemoteOperations', v_target_owner_name) AS label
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
      '__mj', 'vwRemoteOperations', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwRemoteOperations" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwRemoteOperations', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRemoteOperations', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRemoteOperations'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRemoteOperations');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwRemoteOperations" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRemoteOperations" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRemoteOperations" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRemoteOperations" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRemoteOperations" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRemoteOperations" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRemoteOperations" TO "cdp_UI"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."RemoteOperation" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwRemoteOperations'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RemoteOperation" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RemoteOperation" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RemoteOperation" TO "cdp_UI"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Remote Operations
-- Item: spCreateRemoteOperation
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR RemoteOperation
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateRemoteOperation'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateRemoteOperation"(
    p_id UUID DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_operationkey varchar(255) DEFAULT NULL,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_inputtypename_clear boolean DEFAULT false,
    p_inputtypename varchar(255) DEFAULT NULL,
    p_inputtypedefinition_clear boolean DEFAULT false,
    p_inputtypedefinition TEXT DEFAULT NULL,
    p_inputtypeisarray BOOLEAN DEFAULT NULL,
    p_outputtypename_clear boolean DEFAULT false,
    p_outputtypename varchar(255) DEFAULT NULL,
    p_outputtypedefinition_clear boolean DEFAULT false,
    p_outputtypedefinition TEXT DEFAULT NULL,
    p_outputtypeisarray BOOLEAN DEFAULT NULL,
    p_executionmode varchar(20) DEFAULT NULL,
    p_requiredscope_clear boolean DEFAULT false,
    p_requiredscope varchar(255) DEFAULT NULL,
    p_requiressystemuser BOOLEAN DEFAULT NULL,
    p_generationtype varchar(20) DEFAULT NULL,
    p_code_clear boolean DEFAULT false,
    p_code TEXT DEFAULT NULL,
    p_codeapprovalstatus varchar(20) DEFAULT NULL,
    p_codeapprovedbyuserid_clear boolean DEFAULT false,
    p_codeapprovedbyuserid UUID DEFAULT NULL,
    p_codeapprovedat_clear boolean DEFAULT false,
    p_codeapprovedat TIMESTAMPTZ DEFAULT NULL,
    p_contractfingerprint_clear boolean DEFAULT false,
    p_contractfingerprint varchar(100) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_cachettlseconds_clear boolean DEFAULT false,
    p_cachettlseconds int DEFAULT NULL,
    p_timeoutms_clear boolean DEFAULT false,
    p_timeoutms int DEFAULT NULL,
    p_maxconcurrency_clear boolean DEFAULT false,
    p_maxconcurrency int DEFAULT NULL,
    p_codelocked BOOLEAN DEFAULT NULL,
    p_codecomments_clear boolean DEFAULT false,
    p_codecomments TEXT DEFAULT NULL,
    p_libraries_clear boolean DEFAULT false,
    p_libraries TEXT DEFAULT NULL,
    p_exposuretier varchar(30) DEFAULT NULL,
    p_applicationid_clear boolean DEFAULT false,
    p_applicationid UUID DEFAULT NULL,
    p_authorizationid_clear boolean DEFAULT false,
    p_authorizationid UUID DEFAULT NULL,
    p_allowedprincipalclasses_clear boolean DEFAULT false,
    p_allowedprincipalclasses varchar(200) DEFAULT NULL,
    p_sideeffectclass varchar(20) DEFAULT NULL,
    p_maxcallsperminute_clear boolean DEFAULT false,
    p_maxcallsperminute int DEFAULT NULL,
    p_maxinputbytes_clear boolean DEFAULT false,
    p_maxinputbytes int DEFAULT NULL,
    p_defaultauditlevel varchar(20) DEFAULT NULL,
    p_operatorexposureoverride_clear boolean DEFAULT false,
    p_operatorexposureoverride varchar(30) DEFAULT NULL,
    p_operatorisinvokableoverride_clear boolean DEFAULT false,
    p_operatorisinvokableoverride BOOLEAN DEFAULT NULL,
    p_operatormaxcallsperminuteoverride_clear boolean DEFAULT false,
    p_operatormaxcallsperminuteoverride int DEFAULT NULL
) RETURNS SETOF "__mj"."vwRemoteOperations" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."RemoteOperation"
        (
            "ID",
            "Name",
                "OperationKey",
                "CategoryID",
                "Description",
                "InputTypeName",
                "InputTypeDefinition",
                "InputTypeIsArray",
                "OutputTypeName",
                "OutputTypeDefinition",
                "OutputTypeIsArray",
                "ExecutionMode",
                "RequiredScope",
                "RequiresSystemUser",
                "GenerationType",
                "Code",
                "CodeApprovalStatus",
                "CodeApprovedByUserID",
                "CodeApprovedAt",
                "ContractFingerprint",
                "Status",
                "CacheTTLSeconds",
                "TimeoutMS",
                "MaxConcurrency",
                "CodeLocked",
                "CodeComments",
                "Libraries",
                "ExposureTier",
                "ApplicationID",
                "AuthorizationID",
                "AllowedPrincipalClasses",
                "SideEffectClass",
                "MaxCallsPerMinute",
                "MaxInputBytes",
                "DefaultAuditLevel",
                "OperatorExposureOverride",
                "OperatorIsInvokableOverride",
                "OperatorMaxCallsPerMinuteOverride"
        )
    VALUES
        (
            v_new_id,
            p_name,
                p_operationkey,
                CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, NULL) END,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                CASE WHEN p_inputtypename_clear = true THEN NULL ELSE COALESCE(p_inputtypename, NULL) END,
                CASE WHEN p_inputtypedefinition_clear = true THEN NULL ELSE COALESCE(p_inputtypedefinition, NULL) END,
                COALESCE(p_inputtypeisarray, FALSE),
                CASE WHEN p_outputtypename_clear = true THEN NULL ELSE COALESCE(p_outputtypename, NULL) END,
                CASE WHEN p_outputtypedefinition_clear = true THEN NULL ELSE COALESCE(p_outputtypedefinition, NULL) END,
                COALESCE(p_outputtypeisarray, FALSE),
                COALESCE(p_executionmode, 'Sync'),
                CASE WHEN p_requiredscope_clear = true THEN NULL ELSE COALESCE(p_requiredscope, NULL) END,
                COALESCE(p_requiressystemuser, FALSE),
                COALESCE(p_generationtype, 'Manual'),
                CASE WHEN p_code_clear = true THEN NULL ELSE COALESCE(p_code, NULL) END,
                COALESCE(p_codeapprovalstatus, 'Pending'),
                CASE WHEN p_codeapprovedbyuserid_clear = true THEN NULL ELSE COALESCE(p_codeapprovedbyuserid, NULL) END,
                CASE WHEN p_codeapprovedat_clear = true THEN NULL ELSE COALESCE(p_codeapprovedat, NULL) END,
                CASE WHEN p_contractfingerprint_clear = true THEN NULL ELSE COALESCE(p_contractfingerprint, NULL) END,
                COALESCE(p_status, 'Pending'),
                CASE WHEN p_cachettlseconds_clear = true THEN NULL ELSE COALESCE(p_cachettlseconds, NULL) END,
                CASE WHEN p_timeoutms_clear = true THEN NULL ELSE COALESCE(p_timeoutms, NULL) END,
                CASE WHEN p_maxconcurrency_clear = true THEN NULL ELSE COALESCE(p_maxconcurrency, NULL) END,
                COALESCE(p_codelocked, FALSE),
                CASE WHEN p_codecomments_clear = true THEN NULL ELSE COALESCE(p_codecomments, NULL) END,
                CASE WHEN p_libraries_clear = true THEN NULL ELSE COALESCE(p_libraries, NULL) END,
                COALESCE(p_exposuretier, 'Internal'),
                CASE WHEN p_applicationid_clear = true THEN NULL ELSE COALESCE(p_applicationid, NULL) END,
                CASE WHEN p_authorizationid_clear = true THEN NULL ELSE COALESCE(p_authorizationid, NULL) END,
                CASE WHEN p_allowedprincipalclasses_clear = true THEN NULL ELSE COALESCE(p_allowedprincipalclasses, NULL) END,
                COALESCE(p_sideeffectclass, 'Write'),
                CASE WHEN p_maxcallsperminute_clear = true THEN NULL ELSE COALESCE(p_maxcallsperminute, NULL) END,
                CASE WHEN p_maxinputbytes_clear = true THEN NULL ELSE COALESCE(p_maxinputbytes, NULL) END,
                COALESCE(p_defaultauditlevel, 'Errors'),
                CASE WHEN p_operatorexposureoverride_clear = true THEN NULL ELSE COALESCE(p_operatorexposureoverride, NULL) END,
                CASE WHEN p_operatorisinvokableoverride_clear = true THEN NULL ELSE COALESCE(p_operatorisinvokableoverride, NULL) END,
                CASE WHEN p_operatormaxcallsperminuteoverride_clear = true THEN NULL ELSE COALESCE(p_operatormaxcallsperminuteoverride, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwRemoteOperations"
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
          AND p.proname = 'spCreateRemoteOperation'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."RemoteOperation" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."RemoteOperation" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateRemoteOperation" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."RemoteOperation" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RemoteOperation" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateRemoteOperation" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."RemoteOperation" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RemoteOperation" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Remote Operations
-- Item: spUpdateRemoteOperation
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR RemoteOperation
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateRemoteOperation'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateRemoteOperation"(
    p_id UUID,
    p_name varchar(255) DEFAULT NULL,
    p_operationkey varchar(255) DEFAULT NULL,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_inputtypename_clear boolean DEFAULT false,
    p_inputtypename varchar(255) DEFAULT NULL,
    p_inputtypedefinition_clear boolean DEFAULT false,
    p_inputtypedefinition TEXT DEFAULT NULL,
    p_inputtypeisarray BOOLEAN DEFAULT NULL,
    p_outputtypename_clear boolean DEFAULT false,
    p_outputtypename varchar(255) DEFAULT NULL,
    p_outputtypedefinition_clear boolean DEFAULT false,
    p_outputtypedefinition TEXT DEFAULT NULL,
    p_outputtypeisarray BOOLEAN DEFAULT NULL,
    p_executionmode varchar(20) DEFAULT NULL,
    p_requiredscope_clear boolean DEFAULT false,
    p_requiredscope varchar(255) DEFAULT NULL,
    p_requiressystemuser BOOLEAN DEFAULT NULL,
    p_generationtype varchar(20) DEFAULT NULL,
    p_code_clear boolean DEFAULT false,
    p_code TEXT DEFAULT NULL,
    p_codeapprovalstatus varchar(20) DEFAULT NULL,
    p_codeapprovedbyuserid_clear boolean DEFAULT false,
    p_codeapprovedbyuserid UUID DEFAULT NULL,
    p_codeapprovedat_clear boolean DEFAULT false,
    p_codeapprovedat TIMESTAMPTZ DEFAULT NULL,
    p_contractfingerprint_clear boolean DEFAULT false,
    p_contractfingerprint varchar(100) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_cachettlseconds_clear boolean DEFAULT false,
    p_cachettlseconds int DEFAULT NULL,
    p_timeoutms_clear boolean DEFAULT false,
    p_timeoutms int DEFAULT NULL,
    p_maxconcurrency_clear boolean DEFAULT false,
    p_maxconcurrency int DEFAULT NULL,
    p_codelocked BOOLEAN DEFAULT NULL,
    p_codecomments_clear boolean DEFAULT false,
    p_codecomments TEXT DEFAULT NULL,
    p_libraries_clear boolean DEFAULT false,
    p_libraries TEXT DEFAULT NULL,
    p_exposuretier varchar(30) DEFAULT NULL,
    p_applicationid_clear boolean DEFAULT false,
    p_applicationid UUID DEFAULT NULL,
    p_authorizationid_clear boolean DEFAULT false,
    p_authorizationid UUID DEFAULT NULL,
    p_allowedprincipalclasses_clear boolean DEFAULT false,
    p_allowedprincipalclasses varchar(200) DEFAULT NULL,
    p_sideeffectclass varchar(20) DEFAULT NULL,
    p_maxcallsperminute_clear boolean DEFAULT false,
    p_maxcallsperminute int DEFAULT NULL,
    p_maxinputbytes_clear boolean DEFAULT false,
    p_maxinputbytes int DEFAULT NULL,
    p_defaultauditlevel varchar(20) DEFAULT NULL,
    p_operatorexposureoverride_clear boolean DEFAULT false,
    p_operatorexposureoverride varchar(30) DEFAULT NULL,
    p_operatorisinvokableoverride_clear boolean DEFAULT false,
    p_operatorisinvokableoverride BOOLEAN DEFAULT NULL,
    p_operatormaxcallsperminuteoverride_clear boolean DEFAULT false,
    p_operatormaxcallsperminuteoverride int DEFAULT NULL
) RETURNS SETOF "__mj"."vwRemoteOperations" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."RemoteOperation"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "OperationKey" = COALESCE(p_operationkey, "OperationKey"),
        "CategoryID" = CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, "CategoryID") END,
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "InputTypeName" = CASE WHEN p_inputtypename_clear = true THEN NULL ELSE COALESCE(p_inputtypename, "InputTypeName") END,
        "InputTypeDefinition" = CASE WHEN p_inputtypedefinition_clear = true THEN NULL ELSE COALESCE(p_inputtypedefinition, "InputTypeDefinition") END,
        "InputTypeIsArray" = COALESCE(p_inputtypeisarray, "InputTypeIsArray"),
        "OutputTypeName" = CASE WHEN p_outputtypename_clear = true THEN NULL ELSE COALESCE(p_outputtypename, "OutputTypeName") END,
        "OutputTypeDefinition" = CASE WHEN p_outputtypedefinition_clear = true THEN NULL ELSE COALESCE(p_outputtypedefinition, "OutputTypeDefinition") END,
        "OutputTypeIsArray" = COALESCE(p_outputtypeisarray, "OutputTypeIsArray"),
        "ExecutionMode" = COALESCE(p_executionmode, "ExecutionMode"),
        "RequiredScope" = CASE WHEN p_requiredscope_clear = true THEN NULL ELSE COALESCE(p_requiredscope, "RequiredScope") END,
        "RequiresSystemUser" = COALESCE(p_requiressystemuser, "RequiresSystemUser"),
        "GenerationType" = COALESCE(p_generationtype, "GenerationType"),
        "Code" = CASE WHEN p_code_clear = true THEN NULL ELSE COALESCE(p_code, "Code") END,
        "CodeApprovalStatus" = COALESCE(p_codeapprovalstatus, "CodeApprovalStatus"),
        "CodeApprovedByUserID" = CASE WHEN p_codeapprovedbyuserid_clear = true THEN NULL ELSE COALESCE(p_codeapprovedbyuserid, "CodeApprovedByUserID") END,
        "CodeApprovedAt" = CASE WHEN p_codeapprovedat_clear = true THEN NULL ELSE COALESCE(p_codeapprovedat, "CodeApprovedAt") END,
        "ContractFingerprint" = CASE WHEN p_contractfingerprint_clear = true THEN NULL ELSE COALESCE(p_contractfingerprint, "ContractFingerprint") END,
        "Status" = COALESCE(p_status, "Status"),
        "CacheTTLSeconds" = CASE WHEN p_cachettlseconds_clear = true THEN NULL ELSE COALESCE(p_cachettlseconds, "CacheTTLSeconds") END,
        "TimeoutMS" = CASE WHEN p_timeoutms_clear = true THEN NULL ELSE COALESCE(p_timeoutms, "TimeoutMS") END,
        "MaxConcurrency" = CASE WHEN p_maxconcurrency_clear = true THEN NULL ELSE COALESCE(p_maxconcurrency, "MaxConcurrency") END,
        "CodeLocked" = COALESCE(p_codelocked, "CodeLocked"),
        "CodeComments" = CASE WHEN p_codecomments_clear = true THEN NULL ELSE COALESCE(p_codecomments, "CodeComments") END,
        "Libraries" = CASE WHEN p_libraries_clear = true THEN NULL ELSE COALESCE(p_libraries, "Libraries") END,
        "ExposureTier" = COALESCE(p_exposuretier, "ExposureTier"),
        "ApplicationID" = CASE WHEN p_applicationid_clear = true THEN NULL ELSE COALESCE(p_applicationid, "ApplicationID") END,
        "AuthorizationID" = CASE WHEN p_authorizationid_clear = true THEN NULL ELSE COALESCE(p_authorizationid, "AuthorizationID") END,
        "AllowedPrincipalClasses" = CASE WHEN p_allowedprincipalclasses_clear = true THEN NULL ELSE COALESCE(p_allowedprincipalclasses, "AllowedPrincipalClasses") END,
        "SideEffectClass" = COALESCE(p_sideeffectclass, "SideEffectClass"),
        "MaxCallsPerMinute" = CASE WHEN p_maxcallsperminute_clear = true THEN NULL ELSE COALESCE(p_maxcallsperminute, "MaxCallsPerMinute") END,
        "MaxInputBytes" = CASE WHEN p_maxinputbytes_clear = true THEN NULL ELSE COALESCE(p_maxinputbytes, "MaxInputBytes") END,
        "DefaultAuditLevel" = COALESCE(p_defaultauditlevel, "DefaultAuditLevel"),
        "OperatorExposureOverride" = CASE WHEN p_operatorexposureoverride_clear = true THEN NULL ELSE COALESCE(p_operatorexposureoverride, "OperatorExposureOverride") END,
        "OperatorIsInvokableOverride" = CASE WHEN p_operatorisinvokableoverride_clear = true THEN NULL ELSE COALESCE(p_operatorisinvokableoverride, "OperatorIsInvokableOverride") END,
        "OperatorMaxCallsPerMinuteOverride" = CASE WHEN p_operatormaxcallsperminuteoverride_clear = true THEN NULL ELSE COALESCE(p_operatormaxcallsperminuteoverride, "OperatorMaxCallsPerMinuteOverride") END,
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
    SELECT * FROM "__mj"."vwRemoteOperations"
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
          AND p.proname = 'spUpdateRemoteOperation'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."RemoteOperation" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."RemoteOperation" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRemoteOperation" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."RemoteOperation" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "OperationKey", "CategoryID", "Description", "InputTypeName", "InputTypeDefinition", "InputTypeIsArray", "OutputTypeName", "OutputTypeDefinition", "OutputTypeIsArray", "ExecutionMode", "RequiredScope", "RequiresSystemUser", "GenerationType", "Code", "CodeApprovalStatus", "CodeApprovedByUserID", "CodeApprovedAt", "ContractFingerprint", "Status", "CacheTTLSeconds", "TimeoutMS", "MaxConcurrency", "CodeLocked", "CodeComments", "Libraries", "ExposureTier", "ApplicationID", "AuthorizationID", "AllowedPrincipalClasses", "SideEffectClass", "MaxCallsPerMinute", "MaxInputBytes", "DefaultAuditLevel", "OperatorExposureOverride", "OperatorIsInvokableOverride", "OperatorMaxCallsPerMinuteOverride") ON TABLE "__mj"."RemoteOperation" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRemoteOperation" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."RemoteOperation" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "OperationKey", "CategoryID", "Description", "InputTypeName", "InputTypeDefinition", "InputTypeIsArray", "OutputTypeName", "OutputTypeDefinition", "OutputTypeIsArray", "ExecutionMode", "RequiredScope", "RequiresSystemUser", "GenerationType", "Code", "CodeApprovalStatus", "CodeApprovedByUserID", "CodeApprovedAt", "ContractFingerprint", "Status", "CacheTTLSeconds", "TimeoutMS", "MaxConcurrency", "CodeLocked", "CodeComments", "Libraries", "ExposureTier", "ApplicationID", "AuthorizationID", "AllowedPrincipalClasses", "SideEffectClass", "MaxCallsPerMinute", "MaxInputBytes", "DefaultAuditLevel", "OperatorExposureOverride", "OperatorIsInvokableOverride", "OperatorMaxCallsPerMinuteOverride") ON TABLE "__mj"."RemoteOperation" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the RemoteOperation table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_remote_operation"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_remote_operation" ON "__mj"."RemoteOperation";

CREATE TRIGGER "trg_update_remote_operation"
BEFORE UPDATE ON "__mj"."RemoteOperation"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_remote_operation"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Remote Operations
-- Item: spDeleteRemoteOperation
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR RemoteOperation
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteRemoteOperation'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteRemoteOperation"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."RemoteOperation"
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
          AND p.proname = 'spDeleteRemoteOperation'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."RemoteOperation" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."RemoteOperation" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRemoteOperation" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."RemoteOperation" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RemoteOperation" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRemoteOperation" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."RemoteOperation" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RemoteOperation" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Applications
-- Item: Index for Foreign Keys
-- ============================================================


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Applications
-- Item: vwApplications
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Applications
-----               SCHEMA:      __mj
-----               BASE TABLE:  Application
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwApplications"
AS
SELECT
    a.*
FROM
    "__mj"."Application" AS a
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
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwApplications'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwApplications', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwApplications'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwApplications');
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
      WHERE tn.nspname = '__mj'
        AND tc.relname = 'vwApplications'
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
                         WHERE tn.nspname = '__mj'
                           AND tc.relname = 'vwApplications'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwApplications', v_target_owner_name) AS label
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
      '__mj', 'vwApplications', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwApplications" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwApplications', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwApplications', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwApplications'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwApplications');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwApplications" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwApplications" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwApplications" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwApplications" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwApplications" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwApplications" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwApplications" TO "cdp_UI"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."Application" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwApplications'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."Application" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."Application" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."Application" TO "cdp_UI"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Applications
-- Item: spCreateApplication
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Application
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateApplication'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateApplication"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(500) DEFAULT NULL,
    p_defaultfornewuser BOOLEAN DEFAULT NULL,
    p_schemaautoaddnewentities_clear boolean DEFAULT false,
    p_schemaautoaddnewentities TEXT DEFAULT NULL,
    p_color_clear boolean DEFAULT false,
    p_color varchar(20) DEFAULT NULL,
    p_defaultnavitems_clear boolean DEFAULT false,
    p_defaultnavitems TEXT DEFAULT NULL,
    p_classname_clear boolean DEFAULT false,
    p_classname varchar(255) DEFAULT NULL,
    p_defaultsequence int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_navigationstyle varchar(20) DEFAULT NULL,
    p_topnavlocation_clear boolean DEFAULT false,
    p_topnavlocation varchar(30) DEFAULT NULL,
    p_hidenavbariconwhenactive BOOLEAN DEFAULT NULL,
    p_path varchar(100) DEFAULT NULL,
    p_autoupdatepath BOOLEAN DEFAULT NULL,
    p_agentsettings_clear boolean DEFAULT false,
    p_agentsettings TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwApplications" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."Application"
        (
            "ID",
            "Name",
                "Description",
                "Icon",
                "DefaultForNewUser",
                "SchemaAutoAddNewEntities",
                "Color",
                "DefaultNavItems",
                "ClassName",
                "DefaultSequence",
                "Status",
                "NavigationStyle",
                "TopNavLocation",
                "HideNavBarIconWhenActive",
                "Path",
                "AutoUpdatePath",
                "AgentSettings"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, NULL) END,
                COALESCE(p_defaultfornewuser, TRUE),
                CASE WHEN p_schemaautoaddnewentities_clear = true THEN NULL ELSE COALESCE(p_schemaautoaddnewentities, NULL) END,
                CASE WHEN p_color_clear = true THEN NULL ELSE COALESCE(p_color, NULL) END,
                CASE WHEN p_defaultnavitems_clear = true THEN NULL ELSE COALESCE(p_defaultnavitems, NULL) END,
                CASE WHEN p_classname_clear = true THEN NULL ELSE COALESCE(p_classname, NULL) END,
                COALESCE(p_defaultsequence, 100),
                COALESCE(p_status, 'Active'),
                COALESCE(p_navigationstyle, 'App Switcher'),
                CASE WHEN p_topnavlocation_clear = true THEN NULL ELSE COALESCE(p_topnavlocation, NULL) END,
                COALESCE(p_hidenavbariconwhenactive, FALSE),
                p_path,
                COALESCE(p_autoupdatepath, TRUE),
                CASE WHEN p_agentsettings_clear = true THEN NULL ELSE COALESCE(p_agentsettings, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwApplications"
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
          AND p.proname = 'spCreateApplication'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."Application" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."Application" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateApplication" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."Application" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."Application" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateApplication" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."Application" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."Application" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Applications
-- Item: spUpdateApplication
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Application
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateApplication'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateApplication"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(500) DEFAULT NULL,
    p_defaultfornewuser BOOLEAN DEFAULT NULL,
    p_schemaautoaddnewentities_clear boolean DEFAULT false,
    p_schemaautoaddnewentities TEXT DEFAULT NULL,
    p_color_clear boolean DEFAULT false,
    p_color varchar(20) DEFAULT NULL,
    p_defaultnavitems_clear boolean DEFAULT false,
    p_defaultnavitems TEXT DEFAULT NULL,
    p_classname_clear boolean DEFAULT false,
    p_classname varchar(255) DEFAULT NULL,
    p_defaultsequence int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_navigationstyle varchar(20) DEFAULT NULL,
    p_topnavlocation_clear boolean DEFAULT false,
    p_topnavlocation varchar(30) DEFAULT NULL,
    p_hidenavbariconwhenactive BOOLEAN DEFAULT NULL,
    p_path varchar(100) DEFAULT NULL,
    p_autoupdatepath BOOLEAN DEFAULT NULL,
    p_agentsettings_clear boolean DEFAULT false,
    p_agentsettings TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwApplications" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."Application"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "Icon" = CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, "Icon") END,
        "DefaultForNewUser" = COALESCE(p_defaultfornewuser, "DefaultForNewUser"),
        "SchemaAutoAddNewEntities" = CASE WHEN p_schemaautoaddnewentities_clear = true THEN NULL ELSE COALESCE(p_schemaautoaddnewentities, "SchemaAutoAddNewEntities") END,
        "Color" = CASE WHEN p_color_clear = true THEN NULL ELSE COALESCE(p_color, "Color") END,
        "DefaultNavItems" = CASE WHEN p_defaultnavitems_clear = true THEN NULL ELSE COALESCE(p_defaultnavitems, "DefaultNavItems") END,
        "ClassName" = CASE WHEN p_classname_clear = true THEN NULL ELSE COALESCE(p_classname, "ClassName") END,
        "DefaultSequence" = COALESCE(p_defaultsequence, "DefaultSequence"),
        "Status" = COALESCE(p_status, "Status"),
        "NavigationStyle" = COALESCE(p_navigationstyle, "NavigationStyle"),
        "TopNavLocation" = CASE WHEN p_topnavlocation_clear = true THEN NULL ELSE COALESCE(p_topnavlocation, "TopNavLocation") END,
        "HideNavBarIconWhenActive" = COALESCE(p_hidenavbariconwhenactive, "HideNavBarIconWhenActive"),
        "Path" = COALESCE(p_path, "Path"),
        "AutoUpdatePath" = COALESCE(p_autoupdatepath, "AutoUpdatePath"),
        "AgentSettings" = CASE WHEN p_agentsettings_clear = true THEN NULL ELSE COALESCE(p_agentsettings, "AgentSettings") END,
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
    SELECT * FROM "__mj"."vwApplications"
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
          AND p.proname = 'spUpdateApplication'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."Application" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."Application" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateApplication" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."Application" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "Icon", "DefaultForNewUser", "SchemaAutoAddNewEntities", "Color", "DefaultNavItems", "ClassName", "DefaultSequence", "Status", "NavigationStyle", "TopNavLocation", "HideNavBarIconWhenActive", "Path", "AutoUpdatePath", "AgentSettings") ON TABLE "__mj"."Application" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateApplication" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."Application" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "Icon", "DefaultForNewUser", "SchemaAutoAddNewEntities", "Color", "DefaultNavItems", "ClassName", "DefaultSequence", "Status", "NavigationStyle", "TopNavLocation", "HideNavBarIconWhenActive", "Path", "AutoUpdatePath", "AgentSettings") ON TABLE "__mj"."Application" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Application table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_application"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_application" ON "__mj"."Application";

CREATE TRIGGER "trg_update_application"
BEFORE UPDATE ON "__mj"."Application"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_application"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Applications
-- Item: spDeleteApplication
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Application
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteApplication'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteApplication"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Delete MJ: Application Entities records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ApplicationEntity"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteApplicationEntity"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Application Roles records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ApplicationRole"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteApplicationRole"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Application Settings records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ApplicationSetting"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteApplicationSetting"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Components.ApplicationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Component"
        WHERE "ApplicationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Component"
        SET "ApplicationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Conversation Widget Instances records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ConversationWidgetInstance"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteConversationWidgetInstance"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Conversations.ApplicationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Conversation"
        WHERE "ApplicationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Conversation"
        SET "ApplicationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Dashboard User Preferences records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."DashboardUserPreference"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteDashboardUserPreference"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Dashboards.ApplicationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Dashboard"
        WHERE "ApplicationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Dashboard"
        SET "ApplicationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Magic Link Invite Applications records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MagicLinkInviteApplication"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteMagicLinkInviteApplication"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Magic Link Invites records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MagicLinkInvite"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteMagicLinkInvite"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Metadata Overrides records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MetadataOverride"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteMetadataOverride"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Remote Operations.ApplicationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."RemoteOperation"
        WHERE "ApplicationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."RemoteOperation"
        SET "ApplicationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Tour Learning Paths.ApplicationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."TourLearningPath"
        WHERE "ApplicationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."TourLearningPath"
        SET "ApplicationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Tours.ApplicationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Tour"
        WHERE "ApplicationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Tour"
        SET "ApplicationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: User Applications records via ApplicationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."UserApplication"
        WHERE "ApplicationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteUserApplication"(v_rec."ID");
    END LOOP;

    
    DELETE FROM "__mj"."Application"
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
          AND p.proname = 'spDeleteApplication'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."Application" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."Application" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteApplication" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."Application" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."Application" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteApplication" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."Application" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."Application" TO "cdp_Integration"';
    END IF;
END $$;
