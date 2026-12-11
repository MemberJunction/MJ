-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612111952__v6.3.x__Telemetry_Consent_Tables.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================= */ /* Telemetry consent tables (MJ share layer) */ /* ============================================================================= */ /* TelemetryConfig holds the consent tier, install ID, address and signing key link of this */ /* install. TelemetryWatermark holds the end of the last window sent for each payload section. */ /* TelemetryOutboundQueue holds signed packages until a sink accepts them. */ /* TelemetryAuditLog holds one row for each delivery attempt, with counts and the hash only. */ /* CodeGen owns __mj_CreatedAt, __mj_UpdatedAt and foreign-key indexes. */ /* ============================================================================= */
CREATE TABLE __mj."TelemetryConfig" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "InstallID" UUID NOT NULL,
  "ConsentTier" VARCHAR(50) NOT NULL DEFAULT (
    'Off'
  ),
  "EndpointURL" VARCHAR(500) NOT NULL DEFAULT (
    'https://telemetry.memberjunction.org/v1/package'
  ),
  "BatchCadenceMinutes" INT NOT NULL DEFAULT (
    (
      60
    )
  ),
  "SigningKeyCredentialID" UUID NULL,
  "KeyRegisteredAt" TIMESTAMPTZ NULL,
  "ConsentChangedAt" TIMESTAMPTZ NULL,
  "ConsentChangedByUserID" UUID NULL,
  CONSTRAINT "PK_TelemetryConfig" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_TelemetryConfig_InstallID" UNIQUE NULLS NOT DISTINCT (
    "InstallID"
  ),
  CONSTRAINT "FK_TelemetryConfig_SigningKeyCredential" FOREIGN KEY ("SigningKeyCredentialID") REFERENCES __mj."Credential" (
    "ID"
  ),
  CONSTRAINT "FK_TelemetryConfig_ConsentChangedByUser" FOREIGN KEY ("ConsentChangedByUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "CK_TelemetryConfig_ConsentTier" CHECK ("ConsentTier" IN ('Off', 'HealthOnly', 'HealthAndAggregatedUsage', 'HealthAndMetadataEvents')),
  CONSTRAINT "CK_TelemetryConfig_BatchCadenceMinutes" CHECK ("BatchCadenceMinutes" >= 5)
);

CREATE TABLE __mj."TelemetryWatermark" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "SectionKey" VARCHAR(100) NOT NULL,
  "LastSentThrough" TIMESTAMPTZ NOT NULL,
  CONSTRAINT "PK_TelemetryWatermark" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_TelemetryWatermark_SectionKey" UNIQUE NULLS NOT DISTINCT (
    "SectionKey"
  )
);

CREATE TABLE __mj."TelemetryOutboundQueue" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "SinkKey" VARCHAR(100) NOT NULL,
  "ConsentTier" VARCHAR(50) NOT NULL,
  "PayloadJSON" TEXT NOT NULL,
  "PayloadHash" VARCHAR(64) NOT NULL,
  "WindowEnd" TIMESTAMPTZ NOT NULL,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Pending'
  ),
  "AttemptCount" INT NOT NULL DEFAULT (
    (
      0
    )
  ),
  "NextAttemptAt" TIMESTAMPTZ NOT NULL,
  "DeliveredAt" TIMESTAMPTZ NULL,
  "LastError" VARCHAR(1000) NULL,
  CONSTRAINT "PK_TelemetryOutboundQueue" PRIMARY KEY ("ID"),
  CONSTRAINT "CK_TelemetryOutboundQueue_ConsentTier" CHECK ("ConsentTier" IN ('HealthOnly', 'HealthAndAggregatedUsage', 'HealthAndMetadataEvents')),
  CONSTRAINT "CK_TelemetryOutboundQueue_Status" CHECK ("Status" IN ('Pending', 'Delivered', 'DeadLetter'))
);

CREATE TABLE __mj."TelemetryAuditLog" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "OutboundQueueID" UUID NULL,
  "SinkKey" VARCHAR(100) NOT NULL,
  "ConsentTier" VARCHAR(50) NOT NULL,
  "PayloadHash" VARCHAR(64) NOT NULL,
  "ManifestJSON" TEXT NOT NULL,
  "DispatchedAt" TIMESTAMPTZ NOT NULL,
  "StatusCode" INT NOT NULL,
  "Success" BOOLEAN NOT NULL,
  CONSTRAINT "PK_TelemetryAuditLog" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_TelemetryAuditLog_OutboundQueue" FOREIGN KEY ("OutboundQueueID") REFERENCES __mj."TelemetryOutboundQueue" (
    "ID"
  ),
  CONSTRAINT "CK_TelemetryAuditLog_ConsentTier" CHECK ("ConsentTier" IN ('HealthOnly', 'HealthAndAggregatedUsage', 'HealthAndMetadataEvents'))
);

COMMENT ON TABLE __mj."TelemetryConfig" IS 'Telemetry consent and sending settings of this install. One row.';

COMMENT ON COLUMN __mj."TelemetryConfig"."InstallID" IS 'Opaque ID of this install, sent in the x-mj-install-id header.';

COMMENT ON COLUMN __mj."TelemetryConfig"."ConsentTier" IS 'Consent tier an admin selected. Off sends nothing.';

COMMENT ON COLUMN __mj."TelemetryConfig"."EndpointURL" IS 'Address the product sink sends packages to.';

COMMENT ON COLUMN __mj."TelemetryConfig"."BatchCadenceMinutes" IS 'Minutes between sends.';

COMMENT ON COLUMN __mj."TelemetryConfig"."SigningKeyCredentialID" IS 'MJ: Credentials record that holds the HMAC signing key.';

COMMENT ON COLUMN __mj."TelemetryConfig"."KeyRegisteredAt" IS 'When the receiver accepted the first package with the key.';

COMMENT ON COLUMN __mj."TelemetryConfig"."ConsentChangedAt" IS 'When and by whom the consent tier was last changed.';

COMMENT ON COLUMN __mj."TelemetryConfig"."ConsentChangedByUserID" IS 'When and by whom the consent tier was last changed.';

COMMENT ON TABLE __mj."TelemetryWatermark" IS 'End of the last window sent for each payload section.';

COMMENT ON COLUMN __mj."TelemetryWatermark"."SectionKey" IS 'Payload section key, or Core for the health and usage sections.';

COMMENT ON COLUMN __mj."TelemetryWatermark"."LastSentThrough" IS 'Rows before this time have been queued.';

COMMENT ON TABLE __mj."TelemetryOutboundQueue" IS 'Signed telemetry packages waiting for a sink to accept them.';

COMMENT ON COLUMN __mj."TelemetryOutboundQueue"."SinkKey" IS 'Key of the sink that sends this package.';

COMMENT ON COLUMN __mj."TelemetryOutboundQueue"."ConsentTier" IS 'Consent tier the package was built for.';

COMMENT ON COLUMN __mj."TelemetryOutboundQueue"."PayloadJSON" IS 'The exact document sent.';

COMMENT ON COLUMN __mj."TelemetryOutboundQueue"."PayloadHash" IS 'SHA-256 of PayloadJSON, hex.';

COMMENT ON COLUMN __mj."TelemetryOutboundQueue"."WindowEnd" IS 'End of the time window the package covers.';

COMMENT ON COLUMN __mj."TelemetryOutboundQueue"."Status" IS 'Delivery state of the package: Pending, Delivered or DeadLetter.';

COMMENT ON COLUMN __mj."TelemetryOutboundQueue"."AttemptCount" IS 'Number of delivery attempts made.';

COMMENT ON COLUMN __mj."TelemetryOutboundQueue"."NextAttemptAt" IS 'Earliest time of the next delivery attempt.';

COMMENT ON COLUMN __mj."TelemetryOutboundQueue"."DeliveredAt" IS 'When the sink accepted the package.';

COMMENT ON COLUMN __mj."TelemetryOutboundQueue"."LastError" IS 'Error of the last failed delivery attempt.';

COMMENT ON TABLE __mj."TelemetryAuditLog" IS 'One row for each delivery attempt. Holds counts and the hash, never the document.';

COMMENT ON COLUMN __mj."TelemetryAuditLog"."OutboundQueueID" IS 'Queued package this attempt delivered.';

COMMENT ON COLUMN __mj."TelemetryAuditLog"."SinkKey" IS 'Key of the sink that made the attempt.';

COMMENT ON COLUMN __mj."TelemetryAuditLog"."ConsentTier" IS 'Consent tier the package was built for.';

COMMENT ON COLUMN __mj."TelemetryAuditLog"."PayloadHash" IS 'SHA-256 of the sent document, hex.';

COMMENT ON COLUMN __mj."TelemetryAuditLog"."ManifestJSON" IS 'Section names and row counts of the package.';

COMMENT ON COLUMN __mj."TelemetryAuditLog"."DispatchedAt" IS 'When the attempt was made.';

COMMENT ON COLUMN __mj."TelemetryAuditLog"."StatusCode" IS 'HTTP status code the receiver returned.';

COMMENT ON COLUMN __mj."TelemetryAuditLog"."Success" IS 'Whether the receiver accepted the package.';

/* ============================================================================= */ /* ===== Everything below this line is CodeGen output ===== */ /* ============================================================================= */ /* Generated by the MemberJunction CodeGen tool for the four telemetry tables above: */ /* Entity, ApplicationEntity, EntityPermission, EntityField and EntityFieldValue rows, */ /* entity relationships and settings, foreign-key indexes, base views, spCreate/spUpdate/ */ /* spDelete procedures, update triggers, permission grants and the CHECK validator. */ /* Do NOT edit by hand. If the hand-written DDL above changes, re-run CodeGen and */ /* replace this whole section. */ /* ============================================================================= */ /* SQL generated to create new entity MJ: Telemetry Configs */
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
    '9af66544-e4bc-426f-b4b9-41540c2e6e24',
    'MJ: Telemetry Configs',
    'Telemetry Configs',
    'Telemetry consent and sending settings of this install. One row.',
    NULL,
    'TelemetryConfig',
    'vwTelemetryConfigs',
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
/* SQL generated to add entity MJ: Telemetry Configs to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '9af66544-e4bc-426f-b4b9-41540c2e6e24',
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
/* SQL generated to add new permission for entity MJ: Telemetry Configs for role UI */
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
  CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS UUID),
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
      "EntityID" = CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Telemetry Configs for role Developer */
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
  CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS UUID),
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
      "EntityID" = CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Telemetry Configs for role Integration */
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
  CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS UUID),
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
      "EntityID" = CAST('9af66544-e4bc-426f-b4b9-41540c2e6e24' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Telemetry Watermarks */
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
    '48188a03-a3fc-4796-a55b-16a210a8c969',
    'MJ: Telemetry Watermarks',
    'Telemetry Watermarks',
    'End of the last window sent for each payload section.',
    NULL,
    'TelemetryWatermark',
    'vwTelemetryWatermarks',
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
/* SQL generated to add entity MJ: Telemetry Watermarks to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '48188a03-a3fc-4796-a55b-16a210a8c969',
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
/* SQL generated to add new permission for entity MJ: Telemetry Watermarks for role UI */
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
  CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS UUID),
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
      "EntityID" = CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Telemetry Watermarks for role Developer */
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
  CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS UUID),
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
      "EntityID" = CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Telemetry Watermarks for role Integration */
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
  CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS UUID),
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
      "EntityID" = CAST('48188a03-a3fc-4796-a55b-16a210a8c969' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Telemetry Outbound Queues */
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
    'd8e188ec-b2e2-49ef-9e20-a4a9430d8ff7',
    'MJ: Telemetry Outbound Queues',
    'Telemetry Outbound Queues',
    'Signed telemetry packages waiting for a sink to accept them.',
    NULL,
    'TelemetryOutboundQueue',
    'vwTelemetryOutboundQueues',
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
/* SQL generated to add entity MJ: Telemetry Outbound Queues to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'd8e188ec-b2e2-49ef-9e20-a4a9430d8ff7',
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
/* SQL generated to add new permission for entity MJ: Telemetry Outbound Queues for role UI */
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
  CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS UUID),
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
      "EntityID" = CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Telemetry Outbound Queues for role Developer */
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
  CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS UUID),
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
      "EntityID" = CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Telemetry Outbound Queues for role Integration */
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
  CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS UUID),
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
      "EntityID" = CAST('d8e188ec-b2e2-49ef-9e20-a4a9430d8ff7' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Telemetry Audit Logs */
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
    '1ec981cc-74e7-4964-ade1-ec1c3e358cd3',
    'MJ: Telemetry Audit Logs',
    'Telemetry Audit Logs',
    'One row for each delivery attempt. Holds counts and the hash, never the document.',
    NULL,
    'TelemetryAuditLog',
    'vwTelemetryAuditLogs',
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
/* SQL generated to add entity MJ: Telemetry Audit Logs to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '1ec981cc-74e7-4964-ade1-ec1c3e358cd3',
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
/* SQL generated to add new permission for entity MJ: Telemetry Audit Logs for role UI */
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
  CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS UUID),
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
      "EntityID" = CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Telemetry Audit Logs for role Developer */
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
  CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS UUID),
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
      "EntityID" = CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Telemetry Audit Logs for role Integration */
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
  CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS UUID),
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
      "EntityID" = CAST('1ec981cc-74e7-4964-ade1-ec1c3e358cd3' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
ALTER TABLE __mj."TelemetryWatermark"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.TelemetryWatermark */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.TelemetryWatermark */
UPDATE __mj."TelemetryWatermark" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'TelemetryWatermark' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."TelemetryWatermark" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."TelemetryWatermark" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."TelemetryWatermark"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.TelemetryWatermark */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.TelemetryWatermark */
UPDATE __mj."TelemetryWatermark" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'TelemetryWatermark' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."TelemetryWatermark" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."TelemetryWatermark" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."TelemetryConfig"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.TelemetryConfig */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.TelemetryConfig */
UPDATE __mj."TelemetryConfig" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'TelemetryConfig' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."TelemetryConfig" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."TelemetryConfig" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."TelemetryConfig"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.TelemetryConfig */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.TelemetryConfig */
UPDATE __mj."TelemetryConfig" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'TelemetryConfig' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."TelemetryConfig" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."TelemetryConfig" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."TelemetryOutboundQueue"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.TelemetryOutboundQueue */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.TelemetryOutboundQueue */
UPDATE __mj."TelemetryOutboundQueue" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'TelemetryOutboundQueue' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."TelemetryOutboundQueue" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."TelemetryOutboundQueue" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."TelemetryOutboundQueue"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.TelemetryOutboundQueue */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.TelemetryOutboundQueue */
UPDATE __mj."TelemetryOutboundQueue" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'TelemetryOutboundQueue' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."TelemetryOutboundQueue" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."TelemetryOutboundQueue" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."TelemetryAuditLog"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.TelemetryAuditLog */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.TelemetryAuditLog */
UPDATE __mj."TelemetryAuditLog" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'TelemetryAuditLog' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."TelemetryAuditLog" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."TelemetryAuditLog" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."TelemetryAuditLog"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.TelemetryAuditLog */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.TelemetryAuditLog */
UPDATE __mj."TelemetryAuditLog" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'TelemetryAuditLog' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."TelemetryAuditLog" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."TelemetryAuditLog" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b8f3bb7b-3c01-4a45-a506-036221b9e3d1' OR ("EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b8f3bb7b-3c01-4a45-a506-036221b9e3d1', '48188A03-A3FC-4796-A55B-16A210A8C969' /* Entity: MJ: Telemetry Watermarks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9233a2b4-fa5b-41e5-9e9e-340a9768751e' OR ("EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969' AND "Name" = 'SectionKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9233a2b4-fa5b-41e5-9e9e-340a9768751e', '48188A03-A3FC-4796-A55B-16A210A8C969' /* Entity: MJ: Telemetry Watermarks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969'), 'SectionKey', 'Section Key', 'Payload section key, or Core for the health and usage sections.', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '60b6db54-fa9d-4cd0-972c-b0c6124916d8' OR ("EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969' AND "Name" = 'LastSentThrough')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('60b6db54-fa9d-4cd0-972c-b0c6124916d8', '48188A03-A3FC-4796-A55B-16A210A8C969' /* Entity: MJ: Telemetry Watermarks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969'), 'LastSentThrough', 'Last Sent Through', 'Rows before this time have been queued.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '392df4f9-48cc-4c3e-83a5-6b4f4d7bb701' OR ("EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('392df4f9-48cc-4c3e-83a5-6b4f4d7bb701', '48188A03-A3FC-4796-A55B-16A210A8C969' /* Entity: MJ: Telemetry Watermarks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fd0a7868-2cf7-485b-8d75-9c0552ff01b3' OR ("EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fd0a7868-2cf7-485b-8d75-9c0552ff01b3', '48188A03-A3FC-4796-A55B-16A210A8C969' /* Entity: MJ: Telemetry Watermarks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1cfaf407-01ef-4e39-8b6d-068bda80109e' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1cfaf407-01ef-4e39-8b6d-068bda80109e', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd2172117-3f83-4005-911d-0d71dd990ae0' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'InstallID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d2172117-3f83-4005-911d-0d71dd990ae0', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), 'InstallID', 'Install ID', 'Opaque ID of this install, sent in the x-mj-install-id header.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '31a0d697-b9a4-4ff5-b2e1-17337a583e7c' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'ConsentTier')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('31a0d697-b9a4-4ff5-b2e1-17337a583e7c', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), 'ConsentTier', 'Consent Tier', 'Consent tier an admin selected. Off sends nothing.', 'nvarchar', 100, 0, 0, FALSE, 'Off', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '35c403ce-0c75-42a2-91e5-8e940c99b28b' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'EndpointURL')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('35c403ce-0c75-42a2-91e5-8e940c99b28b', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), 'EndpointURL', 'Endpoint URL', 'Address the product sink sends packages to.', 'nvarchar', 1000, 0, 0, FALSE, 'https://telemetry.memberjunction.org/v1/package', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f2fe7dbe-3e1a-4a4d-bcda-2fc0285471cd' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'BatchCadenceMinutes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f2fe7dbe-3e1a-4a4d-bcda-2fc0285471cd', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), 'BatchCadenceMinutes', 'Batch Cadence Minutes', 'Minutes between sends.', 'int', 4, 10, 0, FALSE, '(60)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '85d1e647-27cb-4903-8999-0f0abe52d918' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'SigningKeyCredentialID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('85d1e647-27cb-4903-8999-0f0abe52d918', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), 'SigningKeyCredentialID', 'Signing Key Credential ID', 'MJ: Credentials record that holds the HMAC signing key.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'aeb70638-ba1b-458c-87bd-174d3908b160' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'KeyRegisteredAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('aeb70638-ba1b-458c-87bd-174d3908b160', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), 'KeyRegisteredAt', 'Key Registered At', 'When the receiver accepted the first package with the key.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '63cde070-dcc9-42e2-aee6-4db39ac656ec' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'ConsentChangedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('63cde070-dcc9-42e2-aee6-4db39ac656ec', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), 'ConsentChangedAt', 'Consent Changed At', 'When and by whom the consent tier was last changed.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f81925ec-c6c8-4848-bda8-2161e1a1d139' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'ConsentChangedByUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f81925ec-c6c8-4848-bda8-2161e1a1d139', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), 'ConsentChangedByUserID', 'Consent Changed By User ID', 'When and by whom the consent tier was last changed.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd64f2a90-a768-4720-9b53-781e7b1a6041' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d64f2a90-a768-4720-9b53-781e7b1a6041', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'be783310-72ee-4350-9805-b85178e9e7c0' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('be783310-72ee-4350-9805-b85178e9e7c0', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ce225303-a7c9-4f1a-8920-1b75842bd229' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ce225303-a7c9-4f1a-8920-1b75842bd229', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ba4cb7f0-086f-4adf-85c0-4c5f890d6bbb' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'SinkKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ba4cb7f0-086f-4adf-85c0-4c5f890d6bbb', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), 'SinkKey', 'Sink Key', 'Key of the sink that sends this package.', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f2eddd36-0a4f-4f83-a323-33f9b20904af' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'ConsentTier')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f2eddd36-0a4f-4f83-a323-33f9b20904af', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), 'ConsentTier', 'Consent Tier', 'Consent tier the package was built for.', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5b80c028-a368-4df3-b6bf-321c78d5c2d8' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'PayloadJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5b80c028-a368-4df3-b6bf-321c78d5c2d8', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), 'PayloadJSON', 'Payload JSON', 'The exact document sent.', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e23fa852-24be-4fa0-8a68-090c9f315f67' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'PayloadHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e23fa852-24be-4fa0-8a68-090c9f315f67', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), 'PayloadHash', 'Payload Hash', 'SHA-256 of PayloadJSON, hex.', 'nvarchar', 128, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '39dfb546-aac6-4492-9d12-a67268f974c7' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'WindowEnd')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('39dfb546-aac6-4492-9d12-a67268f974c7', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), 'WindowEnd', 'Window End', 'End of the time window the package covers.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7ca161d3-70e9-4a0a-b6df-d7c8e836f2f7' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7ca161d3-70e9-4a0a-b6df-d7c8e836f2f7', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), 'Status', 'Status', 'Delivery state of the package: Pending, Delivered or DeadLetter.', 'nvarchar', 40, 0, 0, FALSE, 'Pending', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1eef98f6-cf84-40d0-937e-20b58da4d7ff' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'AttemptCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1eef98f6-cf84-40d0-937e-20b58da4d7ff', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), 'AttemptCount', 'Attempt Count', 'Number of delivery attempts made.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f9625e4b-9453-49d6-8e21-b8787d8b2613' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'NextAttemptAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f9625e4b-9453-49d6-8e21-b8787d8b2613', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), 'NextAttemptAt', 'Next Attempt At', 'Earliest time of the next delivery attempt.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '97806ff6-802f-45c6-abf8-fa37020aad7e' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'DeliveredAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('97806ff6-802f-45c6-abf8-fa37020aad7e', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), 'DeliveredAt', 'Delivered At', 'When the sink accepted the package.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3abef1fe-799b-469c-bf2f-387cb20a1eba' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'LastError')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3abef1fe-799b-469c-bf2f-387cb20a1eba', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), 'LastError', 'Last Error', 'Error of the last failed delivery attempt.', 'nvarchar', 2000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2c6bf592-15da-46f4-a0a0-e2af53e09e6a' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2c6bf592-15da-46f4-a0a0-e2af53e09e6a', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a28cbfa0-67e7-47ce-bfa2-622514562b7e' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a28cbfa0-67e7-47ce-bfa2-622514562b7e', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' /* Entity: MJ: Telemetry Outbound Queues */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '30086296-0177-4968-a605-1137c9ba71ad' OR ("EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('30086296-0177-4968-a605-1137c9ba71ad', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' /* Entity: MJ: Telemetry Audit Logs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ab7cb1b6-3506-47c0-a6c6-08a5354f78b0' OR ("EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = 'OutboundQueueID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ab7cb1b6-3506-47c0-a6c6-08a5354f78b0', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' /* Entity: MJ: Telemetry Audit Logs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'), 'OutboundQueueID', 'Outbound Queue ID', 'Queued package this attempt delivered.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '36b3205f-3eaf-4bec-9e0f-0bc2744f9bcb' OR ("EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = 'SinkKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('36b3205f-3eaf-4bec-9e0f-0bc2744f9bcb', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' /* Entity: MJ: Telemetry Audit Logs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'), 'SinkKey', 'Sink Key', 'Key of the sink that made the attempt.', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '786288a6-665d-4bcb-b2f0-4e0b7379f929' OR ("EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = 'ConsentTier')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('786288a6-665d-4bcb-b2f0-4e0b7379f929', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' /* Entity: MJ: Telemetry Audit Logs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'), 'ConsentTier', 'Consent Tier', 'Consent tier the package was built for.', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5e4d57ee-16b9-41c2-9cd3-525569faf727' OR ("EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = 'PayloadHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5e4d57ee-16b9-41c2-9cd3-525569faf727', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' /* Entity: MJ: Telemetry Audit Logs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'), 'PayloadHash', 'Payload Hash', 'SHA-256 of the sent document, hex.', 'nvarchar', 128, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c16b5c97-7d9a-4247-a41d-c86d49c4dd5a' OR ("EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = 'ManifestJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c16b5c97-7d9a-4247-a41d-c86d49c4dd5a', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' /* Entity: MJ: Telemetry Audit Logs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'), 'ManifestJSON', 'Manifest JSON', 'Section names and row counts of the package.', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '49185a1c-06e0-41f9-912c-e210fc52a7df' OR ("EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = 'DispatchedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('49185a1c-06e0-41f9-912c-e210fc52a7df', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' /* Entity: MJ: Telemetry Audit Logs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'), 'DispatchedAt', 'Dispatched At', 'When the attempt was made.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9eec641f-1de0-4edf-ae8d-1d3b378ab4a7' OR ("EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = 'StatusCode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9eec641f-1de0-4edf-ae8d-1d3b378ab4a7', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' /* Entity: MJ: Telemetry Audit Logs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'), 'StatusCode', 'Status Code', 'HTTP status code the receiver returned.', 'int', 4, 10, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '329a7216-4935-4533-932d-5e6b1420eb36' OR ("EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = 'Success')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('329a7216-4935-4533-932d-5e6b1420eb36', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' /* Entity: MJ: Telemetry Audit Logs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'), 'Success', 'Success', 'Whether the receiver accepted the package.', 'bit', 1, 1, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bcbf76bd-2c55-412b-b903-31d3469eb917' OR ("EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bcbf76bd-2c55-412b-b903-31d3469eb917', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' /* Entity: MJ: Telemetry Audit Logs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cab03728-3cb9-434d-a927-0d264dff4d0f' OR ("EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cab03728-3cb9-434d-a927-0d264dff4d0f', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' /* Entity: MJ: Telemetry Audit Logs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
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
    'affbf4a6-cc16-4a04-a596-fe7fdecf6ec6',
    '48188A03-A3FC-4796-A55B-16A210A8C969',
    'UQ_TelemetryWatermark_SectionKey',
    'SectionKey',
    NULL
  );
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    'e0c03d81-8a18-4697-b30d-6dd99b91d2fd',
    '9AF66544-E4BC-426F-B4B9-41540C2E6E24',
    'UQ_TelemetryConfig_InstallID',
    'InstallID',
    NULL
  );
/* SQL text to sync entity indexes (6 added, 0 updated, 0 removed) */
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
  '950be084-60d1-4ccd-b154-9e0b167545ad',
  '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3',
  'PK_TelemetryAuditLog',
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
      "existing"."EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'
      AND "existing"."Name" = 'PK_TelemetryAuditLog'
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
  'cdf4d92a-19e5-4333-b704-b89ec5106564',
  "ei"."ID",
  '30086296-0177-4968-A605-1137C9BA71AD',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3'
  AND "ei"."Name" = 'PK_TelemetryAuditLog'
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
  '8130cf70-587e-4ab4-a475-556a822ed59a',
  '48188A03-A3FC-4796-A55B-16A210A8C969',
  'PK_TelemetryWatermark',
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
      "existing"."EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969'
      AND "existing"."Name" = 'PK_TelemetryWatermark'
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
  'ecc693aa-2fb8-488a-b4b3-917f96f27205',
  "ei"."ID",
  'B8F3BB7B-3C01-4A45-A506-036221B9E3D1',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969'
  AND "ei"."Name" = 'PK_TelemetryWatermark'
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
  '43e27ed0-10d9-4951-8cf1-d97870b33311',
  '48188A03-A3FC-4796-A55B-16A210A8C969',
  'UQ_TelemetryWatermark_SectionKey',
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
      "existing"."EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969'
      AND "existing"."Name" = 'UQ_TelemetryWatermark_SectionKey'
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
  'a4e030c9-3133-4ab3-b00d-0cd3f51b04ad',
  "ei"."ID",
  '9233A2B4-FA5B-41E5-9E9E-340A9768751E',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969'
  AND "ei"."Name" = 'UQ_TelemetryWatermark_SectionKey'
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
  '67bb8d83-d550-495d-bccb-725b615d2f39',
  '9AF66544-E4BC-426F-B4B9-41540C2E6E24',
  'PK_TelemetryConfig',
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
      "existing"."EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'
      AND "existing"."Name" = 'PK_TelemetryConfig'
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
  '5e91101d-b618-47be-8043-542c23954586',
  "ei"."ID",
  '1CFAF407-01EF-4E39-8B6D-068BDA80109E',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'
  AND "ei"."Name" = 'PK_TelemetryConfig'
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
  'd58bd9f8-344e-42df-951f-5e098b35ad81',
  '9AF66544-E4BC-426F-B4B9-41540C2E6E24',
  'UQ_TelemetryConfig_InstallID',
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
      "existing"."EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'
      AND "existing"."Name" = 'UQ_TelemetryConfig_InstallID'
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
  '4c42ab0d-c65b-48f5-a844-270cba029a2b',
  "ei"."ID",
  'D2172117-3F83-4005-911D-0D71DD990AE0',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'
  AND "ei"."Name" = 'UQ_TelemetryConfig_InstallID'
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
  '045a4300-2721-483f-ab7c-1a458c1e1644',
  'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7',
  'PK_TelemetryOutboundQueue',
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
      "existing"."EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'
      AND "existing"."Name" = 'PK_TelemetryOutboundQueue'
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
  'fe700bab-f7a2-4277-b7f1-627686ce463d',
  "ei"."ID",
  'CE225303-A7C9-4F1A-8920-1B75842BD229',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7'
  AND "ei"."Name" = 'PK_TelemetryOutboundQueue'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
/* SQL text to sync 4 entity field value row(s) for entity field ID 31A0D697-B9A4-4FF5-B2E1-17337A583E7C */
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
    'ab0ff697-5954-416c-b3ac-208ea5ca4a20',
    '31A0D697-B9A4-4FF5-B2E1-17337A583E7C',
    1,
    'HealthAndAggregatedUsage',
    'HealthAndAggregatedUsage',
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
    'e5ee93f2-62f7-46cc-94bb-8ef67d970ba7',
    '31A0D697-B9A4-4FF5-B2E1-17337A583E7C',
    2,
    'HealthAndMetadataEvents',
    'HealthAndMetadataEvents',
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
    '1db4be0d-558c-41b2-8779-4ef49394c4f6',
    '31A0D697-B9A4-4FF5-B2E1-17337A583E7C',
    3,
    'HealthOnly',
    'HealthOnly',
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
    'd8e6a04e-bb7d-470e-8230-91cbab2bed4a',
    '31A0D697-B9A4-4FF5-B2E1-17337A583E7C',
    4,
    'Off',
    'Off',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 31A0D697-B9A4-4FF5-B2E1-17337A583E7C */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '31A0D697-B9A4-4FF5-B2E1-17337A583E7C';
/* SQL text to sync 3 entity field value row(s) for entity field ID F2EDDD36-0A4F-4F83-A323-33F9B20904AF */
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
    '6cb031f3-d25a-4a88-8cb1-ff4e6712d8a1',
    'F2EDDD36-0A4F-4F83-A323-33F9B20904AF',
    1,
    'HealthAndAggregatedUsage',
    'HealthAndAggregatedUsage',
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
    'a2da5652-bb24-4003-9a38-f1d437548c96',
    'F2EDDD36-0A4F-4F83-A323-33F9B20904AF',
    2,
    'HealthAndMetadataEvents',
    'HealthAndMetadataEvents',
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
    '9db81991-d77c-4f5f-a1cb-35a50c8674f4',
    'F2EDDD36-0A4F-4F83-A323-33F9B20904AF',
    3,
    'HealthOnly',
    'HealthOnly',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID F2EDDD36-0A4F-4F83-A323-33F9B20904AF */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'F2EDDD36-0A4F-4F83-A323-33F9B20904AF';
/* SQL text to sync 3 entity field value row(s) for entity field ID 7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7 */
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
    'dceacc20-d0cf-4ebb-87b3-6696ace5a9af',
    '7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7',
    1,
    'DeadLetter',
    'DeadLetter',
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
    'c71df27f-7a12-4208-a580-c4a3cd30b5ef',
    '7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7',
    2,
    'Delivered',
    'Delivered',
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
    '25ef7eba-3c8d-4dfd-8c55-71b90f1cebeb',
    '7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7',
    3,
    'Pending',
    'Pending',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7';
/* SQL text to sync 3 entity field value row(s) for entity field ID 786288A6-665D-4BCB-B2F0-4E0B7379F929 */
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
    '00a7d2c5-441d-4175-9cb7-8dade825ed87',
    '786288A6-665D-4BCB-B2F0-4E0B7379F929',
    1,
    'HealthAndAggregatedUsage',
    'HealthAndAggregatedUsage',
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
    '05a7ac88-c77f-4a1c-9bcb-e90230fe6c60',
    '786288A6-665D-4BCB-B2F0-4E0B7379F929',
    2,
    'HealthAndMetadataEvents',
    'HealthAndMetadataEvents',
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
    '6be3c384-13ce-4638-8c5a-ee862632d835',
    '786288A6-665D-4BCB-B2F0-4E0B7379F929',
    3,
    'HealthOnly',
    'HealthOnly',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 786288A6-665D-4BCB-B2F0-4E0B7379F929 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '786288A6-665D-4BCB-B2F0-4E0B7379F929';
/* Create Entity Relationship: MJ: Users -> MJ: Telemetry Configs (One To Many via ConsentChangedByUserID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'acd5d4ed-193f-4219-b76e-9d4043cf0eaf' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "RelatedEntityJoinField" = 'ConsentChangedByUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('acd5d4ed-193f-4219-b76e-9d4043cf0eaf', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'ConsentChangedByUserID', 'One To Many', TRUE, TRUE, 167, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '4209e38c-7dd7-4f58-a833-5a2dff98e94c' OR ("EntityID" = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND "RelatedEntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "RelatedEntityJoinField" = 'SigningKeyCredentialID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4209e38c-7dd7-4f58-a833-5a2dff98e94c', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'SigningKeyCredentialID', 'One To Many', TRUE, TRUE, 21, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '8e27adfd-11d0-420c-9ffe-6a5d9a2552e1' OR ("EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "RelatedEntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "RelatedEntityJoinField" = 'OutboundQueueID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8e27adfd-11d0-420c-9ffe-6a5d9a2552e1', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', 'OutboundQueueID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

/* SQL text to update entity field related entity name field map */
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'SigningKeyCredential' WHERE "ID" = '85D1E647-27CB-4903-8999-0F0ABE52D918';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'ConsentChangedByUser' WHERE "ID" = 'F81925EC-C6C8-4848-BDA8-2161E1A1D139';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '17ca9b45-9ac3-4f5d-96f1-eb84faf619b4' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'SigningKeyCredential')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('17ca9b45-9ac3-4f5d-96f1-eb84faf619b4', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), 'SigningKeyCredential', 'Signing Key Credential', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ec826f4b-75c9-4821-8c4d-a6d2d3cfb7e2' OR ("EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'ConsentChangedByUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ec826f4b-75c9-4821-8c4d-a6d2d3cfb7e2', '9AF66544-E4BC-426F-B4B9-41540C2E6E24' /* Entity: MJ: Telemetry Configs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24'), 'ConsentChangedByUser', 'Consent Changed By User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "IsNameField" = TRUE
WHERE
  "ID" = '9233A2B4-FA5B-41E5-9E9E-340A9768751E' AND "AutoUpdateIsNameField" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "IsNameField" = TRUE
WHERE
  "ID" = '31A0D697-B9A4-4FF5-B2E1-17337A583E7C' AND "AutoUpdateIsNameField" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'AEB70638-BA1B-458C-87BD-174D3908B160'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = 'CE225303-A7C9-4F1A-8920-1B75842BD229'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '39DFB546-AAC6-4492-9D12-A67268F974C7'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '1EEF98F6-CF84-40D0-937E-20B58DA4D7FF'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set field properties for entity */
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '49185A1C-06E0-41F9-912C-E210FC52A7DF'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '9EEC641F-1DE0-4EDF-AE8D-1D3B378AB4A7'
  AND "AutoUpdateDefaultInView" = TRUE;
UPDATE __mj."EntityField" SET "DefaultInView" = TRUE
WHERE
  "ID" = '329A7216-4935-4533-932D-5E6B1420EB36'
  AND "AutoUpdateDefaultInView" = TRUE;

/* Set categories for 5 fields */ /* UPDATE Entity Field Category Info MJ: Telemetry Watermarks.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'B8F3BB7B-3C01-4A45-A506-036221B9E3D1';
/* UPDATE Entity Field Category Info MJ: Telemetry Watermarks.SectionKey */
UPDATE __mj."EntityField" SET "Category" = 'Watermark Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '9233A2B4-FA5B-41E5-9E9E-340A9768751E';
/* UPDATE Entity Field Category Info MJ: Telemetry Watermarks.LastSentThrough */
UPDATE __mj."EntityField" SET "Category" = 'Watermark Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '60B6DB54-FA9D-4CD0-972C-B0C6124916D8';
/* UPDATE Entity Field Category Info MJ: Telemetry Watermarks.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '392DF4F9-48CC-4C3E-83A5-6B4F4D7BB701';
/* UPDATE Entity Field Category Info MJ: Telemetry Watermarks.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'FD0A7868-2CF7-485B-8D75-9C0552FF01B3';

/* Set entity icon to fa fa-water */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-water', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = '48188A03-A3FC-4796-A55B-16A210A8C969';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1ec67f04-afb4-5b95-8ef1-31f17245f3af', '48188A03-A3FC-4796-A55B-16A210A8C969', 'FieldCategoryInfo', '{
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  },
  "Watermark Details": {
    "description": "Payload section keys and watermark timestamp tracking",
    "icon": "fa fa-clock"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6980e654-2a6f-5d5f-9e17-cbc99e3a4fe0', '48188A03-A3FC-4796-A55B-16A210A8C969', 'FieldCategoryIcons', '{
  "System Metadata": "fa fa-cog",
  "Watermark Details": "fa fa-clock"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=false for NEW entity (category: system, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = '48188A03-A3FC-4796-A55B-16A210A8C969';

/* Set categories for 13 fields */ /* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'CE225303-A7C9-4F1A-8920-1B75842BD229';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.SinkKey */
UPDATE __mj."EntityField" SET "Category" = 'Package Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'BA4CB7F0-086F-4ADF-85C0-4C5F890D6BBB';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.ConsentTier */
UPDATE __mj."EntityField" SET "Category" = 'Package Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'F2EDDD36-0A4F-4F83-A323-33F9B20904AF';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.PayloadJSON */
UPDATE __mj."EntityField" SET "Category" = 'Package Details', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = '5B80C028-A368-4DF3-B6BF-321C78D5C2D8';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.PayloadHash */
UPDATE __mj."EntityField" SET "Category" = 'Package Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'E23FA852-24BE-4FA0-8A68-090C9F315F67';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.WindowEnd */
UPDATE __mj."EntityField" SET "Category" = 'Package Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '39DFB546-AAC6-4492-9D12-A67268F974C7';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.Status */
UPDATE __mj."EntityField" SET "Category" = 'Delivery Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '7CA161D3-70E9-4A0A-B6DF-D7C8E836F2F7';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.AttemptCount */
UPDATE __mj."EntityField" SET "Category" = 'Delivery Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '1EEF98F6-CF84-40D0-937E-20B58DA4D7FF';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.NextAttemptAt */
UPDATE __mj."EntityField" SET "Category" = 'Delivery Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'F9625E4B-9453-49D6-8E21-B8787D8B2613';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.DeliveredAt */
UPDATE __mj."EntityField" SET "Category" = 'Delivery Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '97806FF6-802F-45C6-ABF8-FA37020AAD7E';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.LastError */
UPDATE __mj."EntityField" SET "Category" = 'Delivery Status', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '3ABEF1FE-799B-469C-BF2F-387CB20A1EBA';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '2C6BF592-15DA-46F4-A0A0-E2AF53E09E6A';
/* UPDATE Entity Field Category Info MJ: Telemetry Outbound Queues.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'A28CBFA0-67E7-47CE-BFA2-622514562B7E';

/* Set categories for 13 fields */ /* UPDATE Entity Field Category Info MJ: Telemetry Configs.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '1CFAF407-01EF-4E39-8B6D-068BDA80109E';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.InstallID */
UPDATE __mj."EntityField" SET "Category" = 'Telemetry Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D2172117-3F83-4005-911D-0D71DD990AE0';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.ConsentTier */
UPDATE __mj."EntityField" SET "Category" = 'Telemetry Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '31A0D697-B9A4-4FF5-B2E1-17337A583E7C';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.EndpointURL */
UPDATE __mj."EntityField" SET "Category" = 'Telemetry Configuration', "GeneratedFormSection" = 'Category', "ExtendedType" = 'URL'
WHERE
  "ID" = '35C403CE-0C75-42A2-91E5-8E940C99B28B';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.BatchCadenceMinutes */
UPDATE __mj."EntityField" SET "Category" = 'Telemetry Configuration', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'F2FE7DBE-3E1A-4A4D-BCDA-2FC0285471CD';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.SigningKeyCredentialID */
UPDATE __mj."EntityField" SET "Category" = 'Security and Credentials', "GeneratedFormSection" = 'Category', "DisplayName" = 'Signing Key Credential'
WHERE
  "ID" = '85D1E647-27CB-4903-8999-0F0ABE52D918';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.KeyRegisteredAt */
UPDATE __mj."EntityField" SET "Category" = 'Security and Credentials', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'AEB70638-BA1B-458C-87BD-174D3908B160';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.SigningKeyCredential */
UPDATE __mj."EntityField" SET "Category" = 'Security and Credentials', "GeneratedFormSection" = 'Category', "DisplayName" = 'Signing Key Credential Details'
WHERE
  "ID" = '17CA9B45-9AC3-4F5D-96F1-EB84FAF619B4';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.ConsentChangedAt */
UPDATE __mj."EntityField" SET "Category" = 'Audit and History', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '63CDE070-DCC9-42E2-AEE6-4DB39AC656EC';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.ConsentChangedByUserID */
UPDATE __mj."EntityField" SET "Category" = 'Audit and History', "GeneratedFormSection" = 'Category', "DisplayName" = 'Consent Changed By User'
WHERE
  "ID" = 'F81925EC-C6C8-4848-BDA8-2161E1A1D139';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.ConsentChangedByUser */
UPDATE __mj."EntityField" SET "Category" = 'Audit and History', "GeneratedFormSection" = 'Category', "DisplayName" = 'Consent Changed By User Details'
WHERE
  "ID" = 'EC826F4B-75C9-4821-8C4D-A6D2D3CFB7E2';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'D64F2A90-A768-4720-9B53-781E7B1A6041';
/* UPDATE Entity Field Category Info MJ: Telemetry Configs.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'BE783310-72EE-4350-9805-B85178E9E7C0';

/* Set entity icon to fa fa-paper-plane */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-paper-plane', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a4dad92e-749f-5c55-9049-600151feaa7f', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', 'FieldCategoryInfo', '{
  "Delivery Status": {
    "description": "Delivery tracking, attempt counts, scheduling, and error states",
    "icon": "fa fa-shipping-fast"
  },
  "Package Details": {
    "description": "Core contents, metadata, and configuration of the telemetry package",
    "icon": "fa fa-box"
  },
  "System Metadata": {
    "description": "System-managed audit and identification fields",
    "icon": "fa fa-cog"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('338c5971-544a-58a4-9a32-6e4b5f37d1b9', 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7', 'FieldCategoryIcons', '{
  "Delivery Status": "fa fa-shipping-fast",
  "Package Details": "fa fa-box",
  "System Metadata": "fa fa-cog"
}', NOW(), NOW());
  END IF;
END $$;

/* Set entity icon to fa fa-sliders-h */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-sliders-h', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24';

/* Set DefaultForNewUser=false for NEW entity (category: system, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = 'D8E188EC-B2E2-49EF-9E20-A4A9430D8FF7';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('827bff86-93ab-5234-8112-a6246d47aef4', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'FieldCategoryInfo', '{
  "Audit and History": {
    "description": "Tracking information on who changed consent settings and when",
    "icon": "fa fa-history"
  },
  "Security and Credentials": {
    "description": "HMAC signing keys and credential registration details",
    "icon": "fa fa-lock"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  },
  "Telemetry Configuration": {
    "description": "Settings governing telemetry collection, endpoints, and batching frequencies",
    "icon": "fa fa-sliders-h"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('24993736-957a-5694-a786-5004c0163d5c', '9AF66544-E4BC-426F-B4B9-41540C2E6E24', 'FieldCategoryIcons', '{
  "Audit and History": "fa fa-history",
  "Security and Credentials": "fa fa-lock",
  "System Metadata": "fa fa-cog",
  "Telemetry Configuration": "fa fa-sliders-h"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=false for NEW entity (category: system, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = '9AF66544-E4BC-426F-B4B9-41540C2E6E24';

/* Set categories for 11 fields */ /* UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.ID */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '30086296-0177-4968-A605-1137C9BA71AD';
/* UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.OutboundQueueID */
UPDATE __mj."EntityField" SET "Category" = 'Delivery Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'AB7CB1B6-3506-47C0-A6C6-08A5354F78B0';
/* UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.SinkKey */
UPDATE __mj."EntityField" SET "Category" = 'Delivery Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '36B3205F-3EAF-4BEC-9E0F-0BC2744F9BCB';
/* UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.ConsentTier */
UPDATE __mj."EntityField" SET "Category" = 'Delivery Details', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '786288A6-665D-4BCB-B2F0-4E0B7379F929';
/* UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.PayloadHash */
UPDATE __mj."EntityField" SET "Category" = 'Payload Information', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '5E4D57EE-16B9-41C2-9CD3-525569FAF727';
/* UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.ManifestJSON */
UPDATE __mj."EntityField" SET "Category" = 'Payload Information', "GeneratedFormSection" = 'Category', "ExtendedType" = 'JSON'
WHERE
  "ID" = 'C16B5C97-7D9A-4247-A41D-C86D49C4DD5A';
/* UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.DispatchedAt */
UPDATE __mj."EntityField" SET "Category" = 'Status and Timing', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '49185A1C-06E0-41F9-912C-E210FC52A7DF';
/* UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.StatusCode */
UPDATE __mj."EntityField" SET "Category" = 'Status and Timing', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '9EEC641F-1DE0-4EDF-AE8D-1D3B378AB4A7';
/* UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.Success */
UPDATE __mj."EntityField" SET "Category" = 'Status and Timing', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = '329A7216-4935-4533-932D-5E6B1420EB36';
/* UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.__mj_CreatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'BCBF76BD-2C55-412B-B903-31D3469EB917';
/* UPDATE Entity Field Category Info MJ: Telemetry Audit Logs.__mj_UpdatedAt */
UPDATE __mj."EntityField" SET "Category" = 'System Metadata', "GeneratedFormSection" = 'Category'
WHERE
  "ID" = 'CAB03728-3CB9-434D-A927-0D264DFF4D0F';

/* Set entity icon to fa fa-history */
UPDATE __mj."Entity" SET "Icon" = 'fa fa-history', "__mj_UpdatedAt" = NOW()
WHERE
  "ID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = 'FieldCategoryInfo') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('51579390-6e47-561f-a0de-8eb25641a32a', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', 'FieldCategoryInfo', '{
  "Delivery Details": {
    "description": "Information regarding the delivery attempt and queue parameters",
    "icon": "fa fa-paper-plane"
  },
  "Payload Information": {
    "description": "Details and cryptographic hashes of the payload contents",
    "icon": "fa fa-file-code"
  },
  "Status and Timing": {
    "description": "Execution timestamps, HTTP status codes, and success results",
    "icon": "fa fa-clock"
  },
  "System Metadata": {
    "description": "System-managed audit and tracking fields",
    "icon": "fa fa-cog"
  }
}', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntitySetting" WHERE "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3' AND "Name" = 'FieldCategoryIcons') THEN
    INSERT INTO __mj."EntitySetting" ("ID", "EntityID", "Name", "Value", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7115d6d4-c897-5432-be4f-c6af002ea162', '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3', 'FieldCategoryIcons', '{
  "Delivery Details": "fa fa-paper-plane",
  "Payload Information": "fa fa-file-code",
  "Status and Timing": "fa fa-clock",
  "System Metadata": "fa fa-cog"
}', NOW(), NOW());
  END IF;
END $$;

/* Set DefaultForNewUser=false for NEW entity (category: system, confidence: high) */
UPDATE __mj."ApplicationEntity" SET "DefaultForNewUser" = FALSE, "__mj_UpdatedAt" = NOW()
WHERE
  "EntityID" = '1EC981CC-74E7-4964-ADE1-EC1C3E358CD3';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."GeneratedCode" WHERE "CategoryID" = (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators') AND "LinkedEntityID" = 'DF238F34-2837-EF11-86D4-6045BDEE16E6' AND "LinkedRecordPrimaryKey" = 'F2FE7DBE-3E1A-4A4D-BCDA-2FC0285471CD') THEN
    INSERT INTO __mj."GeneratedCode" ("ID", "CategoryID", "GeneratedByModelID", "GeneratedAt", "Language", "Status", "Source", "Code", "Description", "Name", "LinkedEntityID", "LinkedRecordPrimaryKey") VALUES ('32dad724-5298-43b3-b0e0-b1225801eb6f', (SELECT "ID" FROM __mj."vwGeneratedCodeCategories" WHERE "Name" = 'CodeGen: Validators'), '18A12ED9-DABD-4432-85DC-08FEFD58B917', NOW(), 'TypeScript', 'Approved', '([BatchCadenceMinutes]>=(5))', 'public ValidateBatchCadenceMinutesMinimum(result: ValidationResult) {
	if (this.BatchCadenceMinutes < 5) {
		result.Errors.push(new ValidationErrorInfo(
			"BatchCadenceMinutes",
			"Batch cadence minutes must be at least 5.",
			this.BatchCadenceMinutes,
			ValidationErrorType.Failure
		));
	}
}', 'Batch cadence minutes must be at least 5 minutes', 'ValidateBatchCadenceMinutesMinimum', 'DF238F34-2837-EF11-86D4-6045BDEE16E6', 'F2FE7DBE-3E1A-4A4D-BCDA-2FC0285471CD');
  END IF;
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Audit Logs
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
          AND t.relname = 'TelemetryAuditLog'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OutboundQueueID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_telemetry_audit_log_outbound_queue_id"
            ON "__mj"."TelemetryAuditLog" ("OutboundQueueID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Audit Logs
-- Item: vwTelemetryAuditLogs
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Telemetry Audit Logs
-----               SCHEMA:      __mj
-----               BASE TABLE:  TelemetryAuditLog
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwTelemetryAuditLogs"
AS
SELECT
    t.*
FROM
    "__mj"."TelemetryAuditLog" AS t
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwTelemetryAuditLogs'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwTelemetryAuditLogs', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwTelemetryAuditLogs'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwTelemetryAuditLogs');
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
        AND tc.relname = 'vwTelemetryAuditLogs'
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
                           AND tc.relname = 'vwTelemetryAuditLogs'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwTelemetryAuditLogs" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwTelemetryAuditLogs', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwTelemetryAuditLogs'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwTelemetryAuditLogs');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryAuditLogs" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryAuditLogs" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryAuditLogs" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryAuditLogs" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryAuditLogs" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryAuditLogs" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryAuditLogs" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."TelemetryAuditLog" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwTelemetryAuditLogs'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Audit Logs
-- Item: spCreateTelemetryAuditLog
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR TelemetryAuditLog
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateTelemetryAuditLog'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateTelemetryAuditLog"(
    p_id UUID DEFAULT NULL,
    p_outboundqueueid_clear boolean DEFAULT false,
    p_outboundqueueid UUID DEFAULT NULL,
    p_sinkkey varchar(100) DEFAULT NULL,
    p_consenttier varchar(50) DEFAULT NULL,
    p_payloadhash varchar(64) DEFAULT NULL,
    p_manifestjson TEXT DEFAULT NULL,
    p_dispatchedat TIMESTAMPTZ DEFAULT NULL,
    p_statuscode int DEFAULT NULL,
    p_success BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwTelemetryAuditLogs" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."TelemetryAuditLog"
        (
            "ID",
            "OutboundQueueID",
                "SinkKey",
                "ConsentTier",
                "PayloadHash",
                "ManifestJSON",
                "DispatchedAt",
                "StatusCode",
                "Success"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_outboundqueueid_clear = true THEN NULL ELSE COALESCE(p_outboundqueueid, NULL) END,
                p_sinkkey,
                p_consenttier,
                p_payloadhash,
                p_manifestjson,
                p_dispatchedat,
                p_statuscode,
                p_success
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwTelemetryAuditLogs"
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
          AND p.proname = 'spCreateTelemetryAuditLog'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."TelemetryAuditLog" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TelemetryAuditLog" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateTelemetryAuditLog" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateTelemetryAuditLog" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Audit Logs
-- Item: spUpdateTelemetryAuditLog
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR TelemetryAuditLog
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateTelemetryAuditLog'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateTelemetryAuditLog"(
    p_id UUID,
    p_outboundqueueid_clear boolean DEFAULT false,
    p_outboundqueueid UUID DEFAULT NULL,
    p_sinkkey varchar(100) DEFAULT NULL,
    p_consenttier varchar(50) DEFAULT NULL,
    p_payloadhash varchar(64) DEFAULT NULL,
    p_manifestjson TEXT DEFAULT NULL,
    p_dispatchedat TIMESTAMPTZ DEFAULT NULL,
    p_statuscode int DEFAULT NULL,
    p_success BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwTelemetryAuditLogs" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."TelemetryAuditLog"
    SET
        "OutboundQueueID" = CASE WHEN p_outboundqueueid_clear = true THEN NULL ELSE COALESCE(p_outboundqueueid, "OutboundQueueID") END,
        "SinkKey" = COALESCE(p_sinkkey, "SinkKey"),
        "ConsentTier" = COALESCE(p_consenttier, "ConsentTier"),
        "PayloadHash" = COALESCE(p_payloadhash, "PayloadHash"),
        "ManifestJSON" = COALESCE(p_manifestjson, "ManifestJSON"),
        "DispatchedAt" = COALESCE(p_dispatchedat, "DispatchedAt"),
        "StatusCode" = COALESCE(p_statuscode, "StatusCode"),
        "Success" = COALESCE(p_success, "Success"),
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
    SELECT * FROM "__mj"."vwTelemetryAuditLogs"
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
          AND p.proname = 'spUpdateTelemetryAuditLog'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."TelemetryAuditLog" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."TelemetryAuditLog" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateTelemetryAuditLog" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "OutboundQueueID", "SinkKey", "ConsentTier", "PayloadHash", "ManifestJSON", "DispatchedAt", "StatusCode", "Success") ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateTelemetryAuditLog" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "OutboundQueueID", "SinkKey", "ConsentTier", "PayloadHash", "ManifestJSON", "DispatchedAt", "StatusCode", "Success") ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TelemetryAuditLog table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_telemetry_audit_log"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_telemetry_audit_log" ON "__mj"."TelemetryAuditLog";

CREATE TRIGGER "trg_update_telemetry_audit_log"
BEFORE UPDATE ON "__mj"."TelemetryAuditLog"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_telemetry_audit_log"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Audit Logs
-- Item: spDeleteTelemetryAuditLog
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR TelemetryAuditLog
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteTelemetryAuditLog'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteTelemetryAuditLog"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."TelemetryAuditLog"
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
          AND p.proname = 'spDeleteTelemetryAuditLog'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."TelemetryAuditLog" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."TelemetryAuditLog" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteTelemetryAuditLog" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteTelemetryAuditLog" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryAuditLog" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Configs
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
          AND t.relname = 'TelemetryConfig'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SigningKeyCredentialID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_telemetry_config_signing_key_credential_id"
            ON "__mj"."TelemetryConfig" ("SigningKeyCredentialID");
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
          AND t.relname = 'TelemetryConfig'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ConsentChangedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_telemetry_config_consent_changed_by_user_id"
            ON "__mj"."TelemetryConfig" ("ConsentChangedByUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Configs
-- Item: vwTelemetryConfigs
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Telemetry Configs
-----               SCHEMA:      __mj
-----               BASE TABLE:  TelemetryConfig
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwTelemetryConfigs"
AS
SELECT
    t.*,
    MJCredential_SigningKeyCredentialID."Name" AS "SigningKeyCredential",
    MJUser_ConsentChangedByUserID."Name" AS "ConsentChangedByUser"
FROM
    "__mj"."TelemetryConfig" AS t
LEFT OUTER JOIN
    "__mj"."Credential" AS MJCredential_SigningKeyCredentialID
  ON
    "t"."SigningKeyCredentialID" = MJCredential_SigningKeyCredentialID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_ConsentChangedByUserID
  ON
    "t"."ConsentChangedByUserID" = MJUser_ConsentChangedByUserID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwTelemetryConfigs'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwTelemetryConfigs', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwTelemetryConfigs'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwTelemetryConfigs');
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
        AND tc.relname = 'vwTelemetryConfigs'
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
                           AND tc.relname = 'vwTelemetryConfigs'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwTelemetryConfigs" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwTelemetryConfigs', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwTelemetryConfigs'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwTelemetryConfigs');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryConfigs" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryConfigs" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryConfigs" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryConfigs" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryConfigs" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryConfigs" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryConfigs" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."TelemetryConfig" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwTelemetryConfigs'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryConfig" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryConfig" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryConfig" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Configs
-- Item: spCreateTelemetryConfig
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR TelemetryConfig
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateTelemetryConfig'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateTelemetryConfig"(
    p_id UUID DEFAULT NULL,
    p_installid UUID DEFAULT NULL,
    p_consenttier varchar(50) DEFAULT NULL,
    p_endpointurl varchar(500) DEFAULT NULL,
    p_batchcadenceminutes int DEFAULT NULL,
    p_signingkeycredentialid_clear boolean DEFAULT false,
    p_signingkeycredentialid UUID DEFAULT NULL,
    p_keyregisteredat_clear boolean DEFAULT false,
    p_keyregisteredat TIMESTAMPTZ DEFAULT NULL,
    p_consentchangedat_clear boolean DEFAULT false,
    p_consentchangedat TIMESTAMPTZ DEFAULT NULL,
    p_consentchangedbyuserid_clear boolean DEFAULT false,
    p_consentchangedbyuserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwTelemetryConfigs" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."TelemetryConfig"
        (
            "ID",
            "InstallID",
                "ConsentTier",
                "EndpointURL",
                "BatchCadenceMinutes",
                "SigningKeyCredentialID",
                "KeyRegisteredAt",
                "ConsentChangedAt",
                "ConsentChangedByUserID"
        )
    VALUES
        (
            v_new_id,
            p_installid,
                COALESCE(p_consenttier, 'Off'),
                COALESCE(p_endpointurl, 'https://telemetry.memberjunction.org/v1/package'),
                COALESCE(p_batchcadenceminutes, 60),
                CASE WHEN p_signingkeycredentialid_clear = true THEN NULL ELSE COALESCE(p_signingkeycredentialid, NULL) END,
                CASE WHEN p_keyregisteredat_clear = true THEN NULL ELSE COALESCE(p_keyregisteredat, NULL) END,
                CASE WHEN p_consentchangedat_clear = true THEN NULL ELSE COALESCE(p_consentchangedat, NULL) END,
                CASE WHEN p_consentchangedbyuserid_clear = true THEN NULL ELSE COALESCE(p_consentchangedbyuserid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwTelemetryConfigs"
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
          AND p.proname = 'spCreateTelemetryConfig'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."TelemetryConfig" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TelemetryConfig" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateTelemetryConfig" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."TelemetryConfig" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryConfig" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateTelemetryConfig" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."TelemetryConfig" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryConfig" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Configs
-- Item: spUpdateTelemetryConfig
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR TelemetryConfig
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateTelemetryConfig'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateTelemetryConfig"(
    p_id UUID,
    p_installid UUID DEFAULT NULL,
    p_consenttier varchar(50) DEFAULT NULL,
    p_endpointurl varchar(500) DEFAULT NULL,
    p_batchcadenceminutes int DEFAULT NULL,
    p_signingkeycredentialid_clear boolean DEFAULT false,
    p_signingkeycredentialid UUID DEFAULT NULL,
    p_keyregisteredat_clear boolean DEFAULT false,
    p_keyregisteredat TIMESTAMPTZ DEFAULT NULL,
    p_consentchangedat_clear boolean DEFAULT false,
    p_consentchangedat TIMESTAMPTZ DEFAULT NULL,
    p_consentchangedbyuserid_clear boolean DEFAULT false,
    p_consentchangedbyuserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwTelemetryConfigs" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."TelemetryConfig"
    SET
        "InstallID" = COALESCE(p_installid, "InstallID"),
        "ConsentTier" = COALESCE(p_consenttier, "ConsentTier"),
        "EndpointURL" = COALESCE(p_endpointurl, "EndpointURL"),
        "BatchCadenceMinutes" = COALESCE(p_batchcadenceminutes, "BatchCadenceMinutes"),
        "SigningKeyCredentialID" = CASE WHEN p_signingkeycredentialid_clear = true THEN NULL ELSE COALESCE(p_signingkeycredentialid, "SigningKeyCredentialID") END,
        "KeyRegisteredAt" = CASE WHEN p_keyregisteredat_clear = true THEN NULL ELSE COALESCE(p_keyregisteredat, "KeyRegisteredAt") END,
        "ConsentChangedAt" = CASE WHEN p_consentchangedat_clear = true THEN NULL ELSE COALESCE(p_consentchangedat, "ConsentChangedAt") END,
        "ConsentChangedByUserID" = CASE WHEN p_consentchangedbyuserid_clear = true THEN NULL ELSE COALESCE(p_consentchangedbyuserid, "ConsentChangedByUserID") END,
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
    SELECT * FROM "__mj"."vwTelemetryConfigs"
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
          AND p.proname = 'spUpdateTelemetryConfig'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."TelemetryConfig" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."TelemetryConfig" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateTelemetryConfig" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."TelemetryConfig" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "InstallID", "ConsentTier", "EndpointURL", "BatchCadenceMinutes", "SigningKeyCredentialID", "KeyRegisteredAt", "ConsentChangedAt", "ConsentChangedByUserID") ON TABLE "__mj"."TelemetryConfig" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateTelemetryConfig" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."TelemetryConfig" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "InstallID", "ConsentTier", "EndpointURL", "BatchCadenceMinutes", "SigningKeyCredentialID", "KeyRegisteredAt", "ConsentChangedAt", "ConsentChangedByUserID") ON TABLE "__mj"."TelemetryConfig" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TelemetryConfig table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_telemetry_config"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_telemetry_config" ON "__mj"."TelemetryConfig";

CREATE TRIGGER "trg_update_telemetry_config"
BEFORE UPDATE ON "__mj"."TelemetryConfig"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_telemetry_config"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Configs
-- Item: spDeleteTelemetryConfig
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR TelemetryConfig
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteTelemetryConfig'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteTelemetryConfig"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."TelemetryConfig"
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
          AND p.proname = 'spDeleteTelemetryConfig'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."TelemetryConfig" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."TelemetryConfig" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteTelemetryConfig" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."TelemetryConfig" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryConfig" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteTelemetryConfig" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."TelemetryConfig" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryConfig" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Outbound Queues
-- Item: Index for Foreign Keys
-- ============================================================


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Outbound Queues
-- Item: vwTelemetryOutboundQueues
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Telemetry Outbound Queues
-----               SCHEMA:      __mj
-----               BASE TABLE:  TelemetryOutboundQueue
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwTelemetryOutboundQueues"
AS
SELECT
    t.*
FROM
    "__mj"."TelemetryOutboundQueue" AS t
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwTelemetryOutboundQueues'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwTelemetryOutboundQueues', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwTelemetryOutboundQueues'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwTelemetryOutboundQueues');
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
        AND tc.relname = 'vwTelemetryOutboundQueues'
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
                           AND tc.relname = 'vwTelemetryOutboundQueues'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwTelemetryOutboundQueues" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwTelemetryOutboundQueues', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwTelemetryOutboundQueues'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwTelemetryOutboundQueues');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryOutboundQueues" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryOutboundQueues" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryOutboundQueues" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryOutboundQueues" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryOutboundQueues" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryOutboundQueues" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryOutboundQueues" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."TelemetryOutboundQueue" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwTelemetryOutboundQueues'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Outbound Queues
-- Item: spCreateTelemetryOutboundQueue
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR TelemetryOutboundQueue
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateTelemetryOutboundQueue'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateTelemetryOutboundQueue"(
    p_id UUID DEFAULT NULL,
    p_sinkkey varchar(100) DEFAULT NULL,
    p_consenttier varchar(50) DEFAULT NULL,
    p_payloadjson TEXT DEFAULT NULL,
    p_payloadhash varchar(64) DEFAULT NULL,
    p_windowend TIMESTAMPTZ DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_attemptcount int DEFAULT NULL,
    p_nextattemptat TIMESTAMPTZ DEFAULT NULL,
    p_deliveredat_clear boolean DEFAULT false,
    p_deliveredat TIMESTAMPTZ DEFAULT NULL,
    p_lasterror_clear boolean DEFAULT false,
    p_lasterror varchar(1000) DEFAULT NULL
) RETURNS SETOF "__mj"."vwTelemetryOutboundQueues" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."TelemetryOutboundQueue"
        (
            "ID",
            "SinkKey",
                "ConsentTier",
                "PayloadJSON",
                "PayloadHash",
                "WindowEnd",
                "Status",
                "AttemptCount",
                "NextAttemptAt",
                "DeliveredAt",
                "LastError"
        )
    VALUES
        (
            v_new_id,
            p_sinkkey,
                p_consenttier,
                p_payloadjson,
                p_payloadhash,
                p_windowend,
                COALESCE(p_status, 'Pending'),
                COALESCE(p_attemptcount, 0),
                p_nextattemptat,
                CASE WHEN p_deliveredat_clear = true THEN NULL ELSE COALESCE(p_deliveredat, NULL) END,
                CASE WHEN p_lasterror_clear = true THEN NULL ELSE COALESCE(p_lasterror, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwTelemetryOutboundQueues"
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
          AND p.proname = 'spCreateTelemetryOutboundQueue'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."TelemetryOutboundQueue" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TelemetryOutboundQueue" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateTelemetryOutboundQueue" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateTelemetryOutboundQueue" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Outbound Queues
-- Item: spUpdateTelemetryOutboundQueue
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR TelemetryOutboundQueue
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateTelemetryOutboundQueue'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateTelemetryOutboundQueue"(
    p_id UUID,
    p_sinkkey varchar(100) DEFAULT NULL,
    p_consenttier varchar(50) DEFAULT NULL,
    p_payloadjson TEXT DEFAULT NULL,
    p_payloadhash varchar(64) DEFAULT NULL,
    p_windowend TIMESTAMPTZ DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_attemptcount int DEFAULT NULL,
    p_nextattemptat TIMESTAMPTZ DEFAULT NULL,
    p_deliveredat_clear boolean DEFAULT false,
    p_deliveredat TIMESTAMPTZ DEFAULT NULL,
    p_lasterror_clear boolean DEFAULT false,
    p_lasterror varchar(1000) DEFAULT NULL
) RETURNS SETOF "__mj"."vwTelemetryOutboundQueues" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."TelemetryOutboundQueue"
    SET
        "SinkKey" = COALESCE(p_sinkkey, "SinkKey"),
        "ConsentTier" = COALESCE(p_consenttier, "ConsentTier"),
        "PayloadJSON" = COALESCE(p_payloadjson, "PayloadJSON"),
        "PayloadHash" = COALESCE(p_payloadhash, "PayloadHash"),
        "WindowEnd" = COALESCE(p_windowend, "WindowEnd"),
        "Status" = COALESCE(p_status, "Status"),
        "AttemptCount" = COALESCE(p_attemptcount, "AttemptCount"),
        "NextAttemptAt" = COALESCE(p_nextattemptat, "NextAttemptAt"),
        "DeliveredAt" = CASE WHEN p_deliveredat_clear = true THEN NULL ELSE COALESCE(p_deliveredat, "DeliveredAt") END,
        "LastError" = CASE WHEN p_lasterror_clear = true THEN NULL ELSE COALESCE(p_lasterror, "LastError") END,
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
    SELECT * FROM "__mj"."vwTelemetryOutboundQueues"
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
          AND p.proname = 'spUpdateTelemetryOutboundQueue'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."TelemetryOutboundQueue" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."TelemetryOutboundQueue" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateTelemetryOutboundQueue" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "SinkKey", "ConsentTier", "PayloadJSON", "PayloadHash", "WindowEnd", "Status", "AttemptCount", "NextAttemptAt", "DeliveredAt", "LastError") ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateTelemetryOutboundQueue" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "SinkKey", "ConsentTier", "PayloadJSON", "PayloadHash", "WindowEnd", "Status", "AttemptCount", "NextAttemptAt", "DeliveredAt", "LastError") ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TelemetryOutboundQueue table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_telemetry_outbound_queue"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_telemetry_outbound_queue" ON "__mj"."TelemetryOutboundQueue";

CREATE TRIGGER "trg_update_telemetry_outbound_queue"
BEFORE UPDATE ON "__mj"."TelemetryOutboundQueue"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_telemetry_outbound_queue"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Outbound Queues
-- Item: spDeleteTelemetryOutboundQueue
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR TelemetryOutboundQueue
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteTelemetryOutboundQueue'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteTelemetryOutboundQueue"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."TelemetryOutboundQueue"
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
          AND p.proname = 'spDeleteTelemetryOutboundQueue'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."TelemetryOutboundQueue" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."TelemetryOutboundQueue" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteTelemetryOutboundQueue" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteTelemetryOutboundQueue" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryOutboundQueue" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Watermarks
-- Item: Index for Foreign Keys
-- ============================================================


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Watermarks
-- Item: vwTelemetryWatermarks
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Telemetry Watermarks
-----               SCHEMA:      __mj
-----               BASE TABLE:  TelemetryWatermark
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwTelemetryWatermarks"
AS
SELECT
    t.*
FROM
    "__mj"."TelemetryWatermark" AS t
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwTelemetryWatermarks'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwTelemetryWatermarks', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwTelemetryWatermarks'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwTelemetryWatermarks');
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
        AND tc.relname = 'vwTelemetryWatermarks'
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
                           AND tc.relname = 'vwTelemetryWatermarks'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwTelemetryWatermarks" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwTelemetryWatermarks', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwTelemetryWatermarks'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwTelemetryWatermarks');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryWatermarks" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryWatermarks" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryWatermarks" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwTelemetryWatermarks" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryWatermarks" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryWatermarks" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwTelemetryWatermarks" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."TelemetryWatermark" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwTelemetryWatermarks'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryWatermark" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Watermarks
-- Item: spCreateTelemetryWatermark
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR TelemetryWatermark
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateTelemetryWatermark'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateTelemetryWatermark"(
    p_id UUID DEFAULT NULL,
    p_sectionkey varchar(100) DEFAULT NULL,
    p_lastsentthrough TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwTelemetryWatermarks" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."TelemetryWatermark"
        (
            "ID",
            "SectionKey",
                "LastSentThrough"
        )
    VALUES
        (
            v_new_id,
            p_sectionkey,
                p_lastsentthrough
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwTelemetryWatermarks"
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
          AND p.proname = 'spCreateTelemetryWatermark'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."TelemetryWatermark" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."TelemetryWatermark" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateTelemetryWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateTelemetryWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Watermarks
-- Item: spUpdateTelemetryWatermark
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR TelemetryWatermark
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateTelemetryWatermark'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateTelemetryWatermark"(
    p_id UUID,
    p_sectionkey varchar(100) DEFAULT NULL,
    p_lastsentthrough TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwTelemetryWatermarks" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."TelemetryWatermark"
    SET
        "SectionKey" = COALESCE(p_sectionkey, "SectionKey"),
        "LastSentThrough" = COALESCE(p_lastsentthrough, "LastSentThrough"),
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
    SELECT * FROM "__mj"."vwTelemetryWatermarks"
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
          AND p.proname = 'spUpdateTelemetryWatermark'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."TelemetryWatermark" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."TelemetryWatermark" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateTelemetryWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "SectionKey", "LastSentThrough") ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateTelemetryWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "SectionKey", "LastSentThrough") ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the TelemetryWatermark table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_telemetry_watermark"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_telemetry_watermark" ON "__mj"."TelemetryWatermark";

CREATE TRIGGER "trg_update_telemetry_watermark"
BEFORE UPDATE ON "__mj"."TelemetryWatermark"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_telemetry_watermark"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Telemetry Watermarks
-- Item: spDeleteTelemetryWatermark
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR TelemetryWatermark
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteTelemetryWatermark'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteTelemetryWatermark"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."TelemetryWatermark"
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
          AND p.proname = 'spDeleteTelemetryWatermark'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."TelemetryWatermark" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."TelemetryWatermark" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteTelemetryWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteTelemetryWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."TelemetryWatermark" TO "cdp_Integration"';
    END IF;
END $$;
