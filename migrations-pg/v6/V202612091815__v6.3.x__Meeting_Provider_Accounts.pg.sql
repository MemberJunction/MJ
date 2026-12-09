-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612091815__v6.3.x__Meeting_Provider_Accounts.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================= */
/* Meeting Provider Accounts (MJ: Meeting Provider Accounts) */
/* ============================================================================= */
/* Additive table allowing administrators to configure one or more named accounts */
/* per registered MJ: Meeting Providers platform (Zoom, Microsoft Teams, Google */
/* Meet), binding an optional MJ: Credentials record, default MJStorage recording */
/* destination (DefaultStorageAccountID, DefaultBaseDirectory), and JSON */
/* configuration (default media selection, directory mode, naming templates). */
/* CodeGen owns __mj_CreatedAt, __mj_UpdatedAt, and foreign-key indexes */
/* (IDX_AUTO_MJ_FKEY_MeetingProviderAccount_*). */
/* ============================================================================= */
CREATE TABLE __mj."MeetingProviderAccount" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "MeetingProviderID" UUID NOT NULL,
  "CredentialID" UUID NULL,
  "Name" VARCHAR(200) NOT NULL,
  "Description" TEXT NULL,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Active'
  ),
  "IsDefault" BOOLEAN NOT NULL DEFAULT FALSE,
  "DefaultStorageAccountID" UUID NULL,
  "DefaultBaseDirectory" VARCHAR(500) NULL,
  "Configuration" TEXT NULL,
  "LastVerifiedAt" TIMESTAMPTZ NULL,
  "LastErrorMessage" TEXT NULL,
  CONSTRAINT "PK_MeetingProviderAccount" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_MeetingProviderAccount_MeetingProvider" FOREIGN KEY ("MeetingProviderID") REFERENCES __mj."MeetingProvider" (
    "ID"
  ),
  CONSTRAINT "FK_MeetingProviderAccount_Credential" FOREIGN KEY ("CredentialID") REFERENCES __mj."Credential" (
    "ID"
  ),
  CONSTRAINT "FK_MeetingProviderAccount_DefaultStorageAccount" FOREIGN KEY ("DefaultStorageAccountID") REFERENCES __mj."FileStorageAccount" (
    "ID"
  ),
  CONSTRAINT "CK_MeetingProviderAccount_Status" CHECK ("Status" IN ('Active', 'Inactive', 'Pending', 'Error'))
);

CREATE UNIQUE INDEX "UX_MeetingProviderAccount_DefaultPerProvider" ON __mj."MeetingProviderAccount"("MeetingProviderID") NULLS NOT DISTINCT
WHERE
  "IsDefault" = TRUE AND "Status" = 'Active';

COMMENT ON TABLE __mj."MeetingProviderAccount" IS 'Named meeting provider accounts (for example corporate Zoom, divisional Teams, or regional Google Meet tenants) linked to MJ: Meeting Providers, optional MJ: Credentials, and default MJStorage recording sync destinations.';

COMMENT ON COLUMN __mj."MeetingProviderAccount"."MeetingProviderID" IS 'Meeting platform registry entry (MJ: Meeting Providers) that this account belongs to.';

COMMENT ON COLUMN __mj."MeetingProviderAccount"."CredentialID" IS 'Optional MJ: Credentials record supplying organization-wide API credentials for this meeting provider account.';

COMMENT ON COLUMN __mj."MeetingProviderAccount"."Name" IS 'Human-readable display name identifying this meeting provider account.';

COMMENT ON COLUMN __mj."MeetingProviderAccount"."Description" IS 'Optional description of this meeting provider account, its tenant scope, and intended usage.';

COMMENT ON COLUMN __mj."MeetingProviderAccount"."Status" IS 'Operational lifecycle status of this meeting provider account (Active, Inactive, Pending, or Error).';

COMMENT ON COLUMN __mj."MeetingProviderAccount"."IsDefault" IS 'Indicates whether this active account is the default account for its MeetingProviderID when callers do not pass an explicit MeetingProviderAccountID.';

COMMENT ON COLUMN __mj."MeetingProviderAccount"."DefaultStorageAccountID" IS 'Optional default MJ: File Storage Accounts record where recordings pulled through this meeting provider account are archived.';

COMMENT ON COLUMN __mj."MeetingProviderAccount"."DefaultBaseDirectory" IS 'Optional default base directory prefix inside DefaultStorageAccountID used when syncing recordings from this account.';

COMMENT ON COLUMN __mj."MeetingProviderAccount"."Configuration" IS 'Optional JSON configuration specifying account-level defaults such as media selection, directory mode, naming templates, date format, and max file size.';

COMMENT ON COLUMN __mj."MeetingProviderAccount"."LastVerifiedAt" IS 'Timestamp when connectivity and credentials for this meeting provider account were last verified.';

COMMENT ON COLUMN __mj."MeetingProviderAccount"."LastErrorMessage" IS 'Most recent non-secret error message recorded during verification or meeting/recording operations for this account.';

/* ============================================================================= */
/* GENERATED BY MEMBERJUNCTION CODEGEN TOOL — DO NOT EDIT BELOW THIS LINE */
/* ============================================================================= */
/* Contains CodeGen-generated Entity, ApplicationEntity, EntityPermission, */
/* __mj_CreatedAt/__mj_UpdatedAt columns, EntityField, EntityFieldValue, */
/* EntityUniqueKey, EntityIndex/EntityIndexField, EntityRelationship, */
/* IDX_AUTO_MJ_FKEY_* indexes, vwMeetingProviderAccounts, */
/* spCreate/spUpdate/spDelete/trgUpdate routines, and role GRANT statements */
/* strictly scoped to MJ: Meeting Provider Accounts (unrelated fresh-install */
/* regenerations from other entities excluded per migrations/CLAUDE.md). */
/* If the hand-written DDL above changes, re-run CodeGen and replace this block. */
/* ============================================================================= */
/* SQL generated to create new entity MJ: Meeting Provider Accounts */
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
    'dd09538e-3f56-458d-908d-e71e3c749d9e',
    'MJ: Meeting Provider Accounts',
    'Meeting Provider Accounts',
    'Named meeting provider accounts (for example corporate Zoom, divisional Teams, or regional Google Meet tenants) linked to MJ: Meeting Providers, optional MJ: Credentials, and default MJStorage recording sync destinations.',
    NULL,
    'MeetingProviderAccount',
    'vwMeetingProviderAccounts',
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
/* SQL generated to add entity MJ: Meeting Provider Accounts to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'dd09538e-3f56-458d-908d-e71e3c749d9e',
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
/* SQL generated to add new permission for entity MJ: Meeting Provider Accounts for role UI */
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
  CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS UUID),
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
      "EntityID" = CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Meeting Provider Accounts for role Developer */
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
  CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS UUID),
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
      "EntityID" = CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Meeting Provider Accounts for role Integration */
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
  CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS UUID),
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
      "EntityID" = CAST('dd09538e-3f56-458d-908d-e71e3c749d9e' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
ALTER TABLE __mj."MeetingProviderAccount"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.MeetingProviderAccount */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.MeetingProviderAccount */
UPDATE __mj."MeetingProviderAccount" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'MeetingProviderAccount' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."MeetingProviderAccount" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."MeetingProviderAccount" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."MeetingProviderAccount"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.MeetingProviderAccount */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.MeetingProviderAccount */
UPDATE __mj."MeetingProviderAccount" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'MeetingProviderAccount' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."MeetingProviderAccount" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."MeetingProviderAccount" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b0b8f6bb-bf1c-4363-afb5-0b1fb6c1cacc' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b0b8f6bb-bf1c-4363-afb5-0b1fb6c1cacc', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f476914a-4cc8-4f24-99db-568d53837c08' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'MeetingProviderID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f476914a-4cc8-4f24-99db-568d53837c08', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'MeetingProviderID', 'Meeting Provider ID', 'Meeting platform registry entry (MJ: Meeting Providers) that this account belongs to.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b9833a9f-7308-4360-89c6-1683b0a1692e' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'CredentialID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b9833a9f-7308-4360-89c6-1683b0a1692e', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'CredentialID', 'Credential ID', 'Optional MJ: Credentials record supplying organization-wide API credentials for this meeting provider account.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '57853182-7363-4231-9f92-8fe656f8811c' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('57853182-7363-4231-9f92-8fe656f8811c', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'Name', 'Name', 'Human-readable display name identifying this meeting provider account.', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'dc7a3a1f-404a-43cf-9896-e8c9ee11ff10' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('dc7a3a1f-404a-43cf-9896-e8c9ee11ff10', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'Description', 'Description', 'Optional description of this meeting provider account, its tenant scope, and intended usage.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7936e2e5-0d45-49ec-bac5-96c356fe1e9c' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7936e2e5-0d45-49ec-bac5-96c356fe1e9c', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'Status', 'Status', 'Operational lifecycle status of this meeting provider account (Active, Inactive, Pending, or Error).', 'nvarchar', 40, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '510db576-424c-4537-9044-d38b3f415359' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'IsDefault')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('510db576-424c-4537-9044-d38b3f415359', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'IsDefault', 'Is Default', 'Indicates whether this active account is the default account for its MeetingProviderID when callers do not pass an explicit MeetingProviderAccountID.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '17d0ee11-c9e2-483d-805d-cb5e2e9108fa' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'DefaultStorageAccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('17d0ee11-c9e2-483d-805d-cb5e2e9108fa', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'DefaultStorageAccountID', 'Default Storage Account ID', 'Optional default MJ: File Storage Accounts record where recordings pulled through this meeting provider account are archived.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '18033543-B80D-4BF7-ADAF-DE1AA2CF70D0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '79d1acbf-1b5f-4e2d-8698-332d8304becb' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'DefaultBaseDirectory')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('79d1acbf-1b5f-4e2d-8698-332d8304becb', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'DefaultBaseDirectory', 'Default Base Directory', 'Optional default base directory prefix inside DefaultStorageAccountID used when syncing recordings from this account.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '968030f6-a0ce-4ef6-9567-602db71cde32' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'Configuration')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('968030f6-a0ce-4ef6-9567-602db71cde32', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'Configuration', 'Configuration', 'Optional JSON configuration specifying account-level defaults such as media selection, directory mode, naming templates, date format, and max file size.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '83689ca2-bfe2-438f-9da6-7623e2d22dbc' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'LastVerifiedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('83689ca2-bfe2-438f-9da6-7623e2d22dbc', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'LastVerifiedAt', 'Last Verified At', 'Timestamp when connectivity and credentials for this meeting provider account were last verified.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b9978987-f129-474e-8c38-77077dc3a804' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'LastErrorMessage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b9978987-f129-474e-8c38-77077dc3a804', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'LastErrorMessage', 'Last Error Message', 'Most recent non-secret error message recorded during verification or meeting/recording operations for this account.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '10b6ebd2-016b-4fed-96ed-9c42fafe6b2e' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('10b6ebd2-016b-4fed-96ed-9c42fafe6b2e', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '91b0fd7b-bd31-4801-9ffd-6fd13df39fce' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('91b0fd7b-bd31-4801-9ffd-6fd13df39fce', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (2 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    'c43cad63-d2a3-4951-afe2-0050f691c443',
    'DD09538E-3F56-458D-908D-E71E3C749D9E',
    'UX_MeetingProviderAccount_DefaultPerProvider',
    'MeetingProviderID',
    '([IsDefault]=(1) AND [Status]=N''Active'')'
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
  'b22782a6-9d48-4f76-b4c0-c56ef1559498',
  'DD09538E-3F56-458D-908D-E71E3C749D9E',
  'PK_MeetingProviderAccount',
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
      "existing"."EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'
      AND "existing"."Name" = 'PK_MeetingProviderAccount'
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
  '3017cffe-25fd-4af4-83dd-43de4abf3388',
  "ei"."ID",
  'B0B8F6BB-BF1C-4363-AFB5-0B1FB6C1CACC',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'
  AND "ei"."Name" = 'PK_MeetingProviderAccount'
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
  '146a1b5e-26d7-40d8-b69c-3ffebad2c658',
  'DD09538E-3F56-458D-908D-E71E3C749D9E',
  'UX_MeetingProviderAccount_DefaultPerProvider',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([IsDefault]=(1) AND [Status]=N''Active'')',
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
      "existing"."EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'
      AND "existing"."Name" = 'UX_MeetingProviderAccount_DefaultPerProvider'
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
  '4f08369c-98cb-430d-8fbc-cb92d0347d56',
  "ei"."ID",
  'F476914A-4CC8-4F24-99DB-568D53837C08',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'
  AND "ei"."Name" = 'UX_MeetingProviderAccount_DefaultPerProvider'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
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
    '7a3c0fc8-eacf-4a06-93ca-d05df032a56a',
    '7936E2E5-0D45-49EC-BAC5-96C356FE1E9C',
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
    'b70d0614-8320-418a-9879-a1fa83a77cab',
    '7936E2E5-0D45-49EC-BAC5-96C356FE1E9C',
    2,
    'Error',
    'Error',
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
    '4d861d2c-47b0-4246-8fbc-2d6bd296a495',
    '7936E2E5-0D45-49EC-BAC5-96C356FE1E9C',
    3,
    'Inactive',
    'Inactive',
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
    'fb095b01-8b2e-467d-ae14-5d64f78ddf9f',
    '7936E2E5-0D45-49EC-BAC5-96C356FE1E9C',
    4,
    'Pending',
    'Pending',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 7936E2E5-0D45-49EC-BAC5-96C356FE1E9C */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '7936E2E5-0D45-49EC-BAC5-96C356FE1E9C';
/* Create Entity Relationship: MJ: Meeting Providers -> MJ: Meeting Provider Accounts (One To Many via MeetingProviderID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '2c37aec4-ef8f-4427-9731-762f08a3c478' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "RelatedEntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "RelatedEntityJoinField" = 'MeetingProviderID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2c37aec4-ef8f-4427-9731-762f08a3c478', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'MeetingProviderID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '1b6f27de-a6de-4dd2-93df-d693b2940fa4' OR ("EntityID" = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND "RelatedEntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "RelatedEntityJoinField" = 'CredentialID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1b6f27de-a6de-4dd2-93df-d693b2940fa4', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'CredentialID', 'One To Many', TRUE, TRUE, 20, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'f5271b21-787a-4086-8369-9a75e02a8fbf' OR ("EntityID" = '18033543-B80D-4BF7-ADAF-DE1AA2CF70D0' AND "RelatedEntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "RelatedEntityJoinField" = 'DefaultStorageAccountID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f5271b21-787a-4086-8369-9a75e02a8fbf', '18033543-B80D-4BF7-ADAF-DE1AA2CF70D0', 'DD09538E-3F56-458D-908D-E71E3C749D9E', 'DefaultStorageAccountID', 'One To Many', TRUE, TRUE, 7, NOW(), NOW());
  END IF;
END $$;

UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'MeetingProvider' WHERE "ID" = 'F476914A-4CC8-4F24-99DB-568D53837C08';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'Credential' WHERE "ID" = 'B9833A9F-7308-4360-89C6-1683B0A1692E';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'DefaultStorageAccount' WHERE "ID" = '17D0EE11-C9E2-483D-805D-CB5E2E9108FA';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f1c7dbf7-f8ff-4251-a3cb-7190544c553c' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'MeetingProvider')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f1c7dbf7-f8ff-4251-a3cb-7190544c553c', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'MeetingProvider', 'Meeting Provider', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1854375d-9ff3-4687-87f6-9e18dbea9a96' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'Credential')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1854375d-9ff3-4687-87f6-9e18dbea9a96', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'Credential', 'Credential', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9bf1f8c8-b412-48ee-bd26-c73727bfdaea' OR ("EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E' AND "Name" = 'DefaultStorageAccount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9bf1f8c8-b412-48ee-bd26-c73727bfdaea', 'DD09538E-3F56-458D-908D-E71E3C749D9E' /* Entity: MJ: Meeting Provider Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DD09538E-3F56-458D-908D-E71E3C749D9E'), 'DefaultStorageAccount', 'Default Storage Account', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Provider Accounts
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
          AND t.relname = 'MeetingProviderAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'MeetingProviderID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_provider_account_meeting_provider_id"
            ON "__mj"."MeetingProviderAccount" ("MeetingProviderID");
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
          AND t.relname = 'MeetingProviderAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CredentialID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_provider_account_credential_id"
            ON "__mj"."MeetingProviderAccount" ("CredentialID");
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
          AND t.relname = 'MeetingProviderAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultStorageAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_provider_account_default_storage_accou"
            ON "__mj"."MeetingProviderAccount" ("DefaultStorageAccountID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Provider Accounts
-- Item: vwMeetingProviderAccounts
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meeting Provider Accounts
-----               SCHEMA:      __mj
-----               BASE TABLE:  MeetingProviderAccount
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwMeetingProviderAccounts"
AS
SELECT
    m.*,
    MJMeetingProvider_MeetingProviderID."Name" AS "MeetingProvider",
    MJCredential_CredentialID."Name" AS "Credential",
    MJFileStorageAccount_DefaultStorageAccountID."Name" AS "DefaultStorageAccount"
FROM
    "__mj"."MeetingProviderAccount" AS m
LEFT OUTER JOIN
    "__mj"."MeetingProvider" AS MJMeetingProvider_MeetingProviderID
  ON
    "m"."MeetingProviderID" = MJMeetingProvider_MeetingProviderID."ID"
LEFT OUTER JOIN
    "__mj"."Credential" AS MJCredential_CredentialID
  ON
    "m"."CredentialID" = MJCredential_CredentialID."ID"
LEFT OUTER JOIN
    "__mj"."FileStorageAccount" AS MJFileStorageAccount_DefaultStorageAccountID
  ON
    "m"."DefaultStorageAccountID" = MJFileStorageAccount_DefaultStorageAccountID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwMeetingProviderAccounts'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetingProviderAccounts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetingProviderAccounts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetingProviderAccounts');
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
        AND tc.relname = 'vwMeetingProviderAccounts'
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
                           AND tc.relname = 'vwMeetingProviderAccounts'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwMeetingProviderAccounts" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetingProviderAccounts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetingProviderAccounts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetingProviderAccounts');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwMeetingProviderAccounts" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingProviderAccounts" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingProviderAccounts" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingProviderAccounts" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingProviderAccounts" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingProviderAccounts" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingProviderAccounts" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."MeetingProviderAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwMeetingProviderAccounts'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Provider Accounts
-- Item: spCreateMeetingProviderAccount
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR MeetingProviderAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateMeetingProviderAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateMeetingProviderAccount"(
    p_id UUID DEFAULT NULL,
    p_meetingproviderid UUID DEFAULT NULL,
    p_credentialid_clear boolean DEFAULT false,
    p_credentialid UUID DEFAULT NULL,
    p_name varchar(200) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_isdefault BOOLEAN DEFAULT NULL,
    p_defaultstorageaccountid_clear boolean DEFAULT false,
    p_defaultstorageaccountid UUID DEFAULT NULL,
    p_defaultbasedirectory_clear boolean DEFAULT false,
    p_defaultbasedirectory varchar(500) DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_lastverifiedat_clear boolean DEFAULT false,
    p_lastverifiedat TIMESTAMPTZ DEFAULT NULL,
    p_lasterrormessage_clear boolean DEFAULT false,
    p_lasterrormessage TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetingProviderAccounts" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."MeetingProviderAccount"
        (
            "ID",
            "MeetingProviderID",
                "CredentialID",
                "Name",
                "Description",
                "Status",
                "IsDefault",
                "DefaultStorageAccountID",
                "DefaultBaseDirectory",
                "Configuration",
                "LastVerifiedAt",
                "LastErrorMessage"
        )
    VALUES
        (
            v_new_id,
            p_meetingproviderid,
                CASE WHEN p_credentialid_clear = true THEN NULL ELSE COALESCE(p_credentialid, NULL) END,
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_status, 'Active'),
                COALESCE(p_isdefault, FALSE),
                CASE WHEN p_defaultstorageaccountid_clear = true THEN NULL ELSE COALESCE(p_defaultstorageaccountid, NULL) END,
                CASE WHEN p_defaultbasedirectory_clear = true THEN NULL ELSE COALESCE(p_defaultbasedirectory, NULL) END,
                CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, NULL) END,
                CASE WHEN p_lastverifiedat_clear = true THEN NULL ELSE COALESCE(p_lastverifiedat, NULL) END,
                CASE WHEN p_lasterrormessage_clear = true THEN NULL ELSE COALESCE(p_lasterrormessage, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwMeetingProviderAccounts"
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
          AND p.proname = 'spCreateMeetingProviderAccount'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."MeetingProviderAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MeetingProviderAccount" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeetingProviderAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeetingProviderAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Provider Accounts
-- Item: spUpdateMeetingProviderAccount
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR MeetingProviderAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateMeetingProviderAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateMeetingProviderAccount"(
    p_id UUID,
    p_meetingproviderid UUID DEFAULT NULL,
    p_credentialid_clear boolean DEFAULT false,
    p_credentialid UUID DEFAULT NULL,
    p_name varchar(200) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_isdefault BOOLEAN DEFAULT NULL,
    p_defaultstorageaccountid_clear boolean DEFAULT false,
    p_defaultstorageaccountid UUID DEFAULT NULL,
    p_defaultbasedirectory_clear boolean DEFAULT false,
    p_defaultbasedirectory varchar(500) DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_lastverifiedat_clear boolean DEFAULT false,
    p_lastverifiedat TIMESTAMPTZ DEFAULT NULL,
    p_lasterrormessage_clear boolean DEFAULT false,
    p_lasterrormessage TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetingProviderAccounts" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."MeetingProviderAccount"
    SET
        "MeetingProviderID" = COALESCE(p_meetingproviderid, "MeetingProviderID"),
        "CredentialID" = CASE WHEN p_credentialid_clear = true THEN NULL ELSE COALESCE(p_credentialid, "CredentialID") END,
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "Status" = COALESCE(p_status, "Status"),
        "IsDefault" = COALESCE(p_isdefault, "IsDefault"),
        "DefaultStorageAccountID" = CASE WHEN p_defaultstorageaccountid_clear = true THEN NULL ELSE COALESCE(p_defaultstorageaccountid, "DefaultStorageAccountID") END,
        "DefaultBaseDirectory" = CASE WHEN p_defaultbasedirectory_clear = true THEN NULL ELSE COALESCE(p_defaultbasedirectory, "DefaultBaseDirectory") END,
        "Configuration" = CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, "Configuration") END,
        "LastVerifiedAt" = CASE WHEN p_lastverifiedat_clear = true THEN NULL ELSE COALESCE(p_lastverifiedat, "LastVerifiedAt") END,
        "LastErrorMessage" = CASE WHEN p_lasterrormessage_clear = true THEN NULL ELSE COALESCE(p_lasterrormessage, "LastErrorMessage") END,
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
    SELECT * FROM "__mj"."vwMeetingProviderAccounts"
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
          AND p.proname = 'spUpdateMeetingProviderAccount'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."MeetingProviderAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."MeetingProviderAccount" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingProviderAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "MeetingProviderID", "CredentialID", "Name", "Description", "Status", "IsDefault", "DefaultStorageAccountID", "DefaultBaseDirectory", "Configuration", "LastVerifiedAt", "LastErrorMessage") ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingProviderAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "MeetingProviderID", "CredentialID", "Name", "Description", "Status", "IsDefault", "DefaultStorageAccountID", "DefaultBaseDirectory", "Configuration", "LastVerifiedAt", "LastErrorMessage") ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingProviderAccount table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_meeting_provider_account"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_meeting_provider_account" ON "__mj"."MeetingProviderAccount";

CREATE TRIGGER "trg_update_meeting_provider_account"
BEFORE UPDATE ON "__mj"."MeetingProviderAccount"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_meeting_provider_account"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Provider Accounts
-- Item: spDeleteMeetingProviderAccount
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR MeetingProviderAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteMeetingProviderAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteMeetingProviderAccount"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."MeetingProviderAccount"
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
          AND p.proname = 'spDeleteMeetingProviderAccount'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."MeetingProviderAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."MeetingProviderAccount" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingProviderAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingProviderAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingProviderAccount" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Providers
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
          AND t.relname = 'MeetingProvider'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserCredentialTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_provider_user_credential_type_id"
            ON "__mj"."MeetingProvider" ("UserCredentialTypeID");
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
          AND t.relname = 'MeetingProvider'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OrgCredentialTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_provider_org_credential_type_id"
            ON "__mj"."MeetingProvider" ("OrgCredentialTypeID");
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
          AND t.relname = 'MeetingProvider'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OrgCredentialID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_provider_org_credential_id"
            ON "__mj"."MeetingProvider" ("OrgCredentialID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Providers
-- Item: vwMeetingProviders
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meeting Providers
-----               SCHEMA:      __mj
-----               BASE TABLE:  MeetingProvider
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwMeetingProviders"
AS
SELECT
    m.*,
    MJCredentialType_UserCredentialTypeID."Name" AS "UserCredentialType",
    MJCredentialType_OrgCredentialTypeID."Name" AS "OrgCredentialType",
    MJCredential_OrgCredentialID."Name" AS "OrgCredential"
FROM
    "__mj"."MeetingProvider" AS m
LEFT OUTER JOIN
    "__mj"."CredentialType" AS MJCredentialType_UserCredentialTypeID
  ON
    "m"."UserCredentialTypeID" = MJCredentialType_UserCredentialTypeID."ID"
LEFT OUTER JOIN
    "__mj"."CredentialType" AS MJCredentialType_OrgCredentialTypeID
  ON
    "m"."OrgCredentialTypeID" = MJCredentialType_OrgCredentialTypeID."ID"
LEFT OUTER JOIN
    "__mj"."Credential" AS MJCredential_OrgCredentialID
  ON
    "m"."OrgCredentialID" = MJCredential_OrgCredentialID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwMeetingProviders'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetingProviders', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetingProviders'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetingProviders');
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
        AND tc.relname = 'vwMeetingProviders'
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
                           AND tc.relname = 'vwMeetingProviders'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwMeetingProviders" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetingProviders', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetingProviders'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetingProviders');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwMeetingProviders" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingProviders" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingProviders" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingProviders" FROM "cdp_Developer"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingProviders" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingProviders" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingProviders" TO "cdp_Developer"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."MeetingProvider" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwMeetingProviders'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingProvider" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingProvider" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingProvider" TO "cdp_Developer"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Providers
-- Item: spCreateMeetingProvider
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR MeetingProvider
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateMeetingProvider'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateMeetingProvider"(
    p_id UUID DEFAULT NULL,
    p_code varchar(50) DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_iconclass_clear boolean DEFAULT false,
    p_iconclass varchar(100) DEFAULT NULL,
    p_connectedaccountprovider_clear boolean DEFAULT false,
    p_connectedaccountprovider varchar(50) DEFAULT NULL,
    p_usercredentialtypeid_clear boolean DEFAULT false,
    p_usercredentialtypeid UUID DEFAULT NULL,
    p_orgcredentialtypeid_clear boolean DEFAULT false,
    p_orgcredentialtypeid UUID DEFAULT NULL,
    p_orgcredentialid_clear boolean DEFAULT false,
    p_orgcredentialid UUID DEFAULT NULL,
    p_configschema_clear boolean DEFAULT false,
    p_configschema TEXT DEFAULT NULL,
    p_defaultconfiguration_clear boolean DEFAULT false,
    p_defaultconfiguration TEXT DEFAULT NULL,
    p_transcriptdriverclass_clear boolean DEFAULT false,
    p_transcriptdriverclass varchar(255) DEFAULT NULL,
    p_supportstranscriptreadynotification BOOLEAN DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL,
    p_meetingdriverclass_clear boolean DEFAULT false,
    p_meetingdriverclass varchar(255) DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetingProviders" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."MeetingProvider"
        (
            "ID",
            "Code",
                "Name",
                "Description",
                "IconClass",
                "ConnectedAccountProvider",
                "UserCredentialTypeID",
                "OrgCredentialTypeID",
                "OrgCredentialID",
                "ConfigSchema",
                "DefaultConfiguration",
                "TranscriptDriverClass",
                "SupportsTranscriptReadyNotification",
                "IsActive",
                "MeetingDriverClass"
        )
    VALUES
        (
            v_new_id,
            p_code,
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                CASE WHEN p_iconclass_clear = true THEN NULL ELSE COALESCE(p_iconclass, NULL) END,
                CASE WHEN p_connectedaccountprovider_clear = true THEN NULL ELSE COALESCE(p_connectedaccountprovider, NULL) END,
                CASE WHEN p_usercredentialtypeid_clear = true THEN NULL ELSE COALESCE(p_usercredentialtypeid, NULL) END,
                CASE WHEN p_orgcredentialtypeid_clear = true THEN NULL ELSE COALESCE(p_orgcredentialtypeid, NULL) END,
                CASE WHEN p_orgcredentialid_clear = true THEN NULL ELSE COALESCE(p_orgcredentialid, NULL) END,
                CASE WHEN p_configschema_clear = true THEN NULL ELSE COALESCE(p_configschema, NULL) END,
                CASE WHEN p_defaultconfiguration_clear = true THEN NULL ELSE COALESCE(p_defaultconfiguration, NULL) END,
                CASE WHEN p_transcriptdriverclass_clear = true THEN NULL ELSE COALESCE(p_transcriptdriverclass, NULL) END,
                COALESCE(p_supportstranscriptreadynotification, FALSE),
                COALESCE(p_isactive, TRUE),
                CASE WHEN p_meetingdriverclass_clear = true THEN NULL ELSE COALESCE(p_meetingdriverclass, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwMeetingProviders"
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
          AND p.proname = 'spCreateMeetingProvider'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."MeetingProvider" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MeetingProvider" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MeetingProvider" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeetingProvider" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."MeetingProvider" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingProvider" TO "cdp_Developer"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Providers
-- Item: spUpdateMeetingProvider
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR MeetingProvider
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateMeetingProvider'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateMeetingProvider"(
    p_id UUID,
    p_code varchar(50) DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_iconclass_clear boolean DEFAULT false,
    p_iconclass varchar(100) DEFAULT NULL,
    p_connectedaccountprovider_clear boolean DEFAULT false,
    p_connectedaccountprovider varchar(50) DEFAULT NULL,
    p_usercredentialtypeid_clear boolean DEFAULT false,
    p_usercredentialtypeid UUID DEFAULT NULL,
    p_orgcredentialtypeid_clear boolean DEFAULT false,
    p_orgcredentialtypeid UUID DEFAULT NULL,
    p_orgcredentialid_clear boolean DEFAULT false,
    p_orgcredentialid UUID DEFAULT NULL,
    p_configschema_clear boolean DEFAULT false,
    p_configschema TEXT DEFAULT NULL,
    p_defaultconfiguration_clear boolean DEFAULT false,
    p_defaultconfiguration TEXT DEFAULT NULL,
    p_transcriptdriverclass_clear boolean DEFAULT false,
    p_transcriptdriverclass varchar(255) DEFAULT NULL,
    p_supportstranscriptreadynotification BOOLEAN DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL,
    p_meetingdriverclass_clear boolean DEFAULT false,
    p_meetingdriverclass varchar(255) DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetingProviders" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."MeetingProvider"
    SET
        "Code" = COALESCE(p_code, "Code"),
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "IconClass" = CASE WHEN p_iconclass_clear = true THEN NULL ELSE COALESCE(p_iconclass, "IconClass") END,
        "ConnectedAccountProvider" = CASE WHEN p_connectedaccountprovider_clear = true THEN NULL ELSE COALESCE(p_connectedaccountprovider, "ConnectedAccountProvider") END,
        "UserCredentialTypeID" = CASE WHEN p_usercredentialtypeid_clear = true THEN NULL ELSE COALESCE(p_usercredentialtypeid, "UserCredentialTypeID") END,
        "OrgCredentialTypeID" = CASE WHEN p_orgcredentialtypeid_clear = true THEN NULL ELSE COALESCE(p_orgcredentialtypeid, "OrgCredentialTypeID") END,
        "OrgCredentialID" = CASE WHEN p_orgcredentialid_clear = true THEN NULL ELSE COALESCE(p_orgcredentialid, "OrgCredentialID") END,
        "ConfigSchema" = CASE WHEN p_configschema_clear = true THEN NULL ELSE COALESCE(p_configschema, "ConfigSchema") END,
        "DefaultConfiguration" = CASE WHEN p_defaultconfiguration_clear = true THEN NULL ELSE COALESCE(p_defaultconfiguration, "DefaultConfiguration") END,
        "TranscriptDriverClass" = CASE WHEN p_transcriptdriverclass_clear = true THEN NULL ELSE COALESCE(p_transcriptdriverclass, "TranscriptDriverClass") END,
        "SupportsTranscriptReadyNotification" = COALESCE(p_supportstranscriptreadynotification, "SupportsTranscriptReadyNotification"),
        "IsActive" = COALESCE(p_isactive, "IsActive"),
        "MeetingDriverClass" = CASE WHEN p_meetingdriverclass_clear = true THEN NULL ELSE COALESCE(p_meetingdriverclass, "MeetingDriverClass") END,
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
    SELECT * FROM "__mj"."vwMeetingProviders"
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
          AND p.proname = 'spUpdateMeetingProvider'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_Integration');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."MeetingProvider" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."MeetingProvider" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."MeetingProvider" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingProvider" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MeetingProvider" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Code", "Name", "Description", "IconClass", "ConnectedAccountProvider", "UserCredentialTypeID", "OrgCredentialTypeID", "OrgCredentialID", "ConfigSchema", "DefaultConfiguration", "TranscriptDriverClass", "SupportsTranscriptReadyNotification", "IsActive", "MeetingDriverClass") ON TABLE "__mj"."MeetingProvider" TO "cdp_Developer"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingProvider table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_meeting_provider"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_meeting_provider" ON "__mj"."MeetingProvider";

CREATE TRIGGER "trg_update_meeting_provider"
BEFORE UPDATE ON "__mj"."MeetingProvider"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_meeting_provider"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Providers
-- Item: spDeleteMeetingProvider
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR MeetingProvider
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteMeetingProvider'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteMeetingProvider"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."MeetingProvider"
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
          AND p.proname = 'spDeleteMeetingProvider'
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
REVOKE DELETE ON TABLE "__mj"."MeetingProvider" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."MeetingProvider" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."MeetingProvider" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."MeetingProvider" FROM "cdp_Integration"';
    END IF;
END $$;
