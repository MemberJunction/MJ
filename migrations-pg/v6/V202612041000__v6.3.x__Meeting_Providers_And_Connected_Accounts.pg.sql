-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612041000__v6.3.x__Meeting_Providers_And_Connected_Accounts.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================= */
/* Chief of Staff Workstream D & E (6-pre-sources): Unified Meeting Provider */
/* Registry, Transcript Platform Deduplication Columns, and Per-User Connected */
/* Accounts (MJ Core — MJ PR #7139 Sections 8 & 8A) */
/* 1. MeetingProvider (MJ: Meeting Providers): */
/*    Shared registry for meeting platforms (Zoom, Microsoft Teams, Google Meet) */
/*    seeded with fixed IDs in metadata/meeting-providers/. Holds both per-user */
/*    OAuth and organization-wide credential types, settings schema, */
/*    TranscriptDriverClass, and SupportsTranscriptReadyNotification. */
/*    (MeetingDriverClass is deferred to Wave 8.) */
/* 2. UserConnectedAccount (MJ: User Connected Accounts): */
/*    Per-user connected account metadata (one connection per user & provider: */
/*    Microsoft 365, Google, Slack, Zoom), owner-only under Native DB RLS. */
/* 3. UserConnectedAccountToken (MJ: User Connected Account Tokens): */
/*    1:1 encrypted secret payload (Encrypt=1 via Base Encryption Key, */
/*    AllowCreateAPI/UpdateAPI/DeleteAPI/UserSearchAPI/Caching/TrackRecordChanges=0, */
/*    AllowDecryptInAPI=0, SendEncryptedValue=0, zero non-System DB/entity grants, */
/*    fail-closed GraphQL/PreRunView/InnerLoad guards, strict-deny Native DB RLS, */
/*    ON DELETE CASCADE + unconditional purge on disconnect). */
/* 4. Transcript additive columns: */
/*    Nullable MeetingProviderID (FK -> MeetingProvider) and server-set */
/*    ExternalTranscriptKey with filtered unique index when both are set. */
/* 5. DB-layer immutable ownership triggers for UserConnectedAccount, */
/*    UserConnectedAccountToken, and updated Transcript trigger guarding */
/*    MeetingProviderID / ExternalTranscriptKey. */
/* ============================================================================= */
/* ----------------------------------------------------------------------------- */
/* 1. MeetingProvider (Unified Meeting Platform Registry) */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."MeetingProvider" (
  "ID" UUID NOT NULL DEFAULT GEN_RANDOM_UUID(),
  "Code" VARCHAR(50) NOT NULL,
  "Name" VARCHAR(100) NOT NULL,
  "Description" TEXT NULL,
  "IconClass" VARCHAR(100) NULL,
  "ConnectedAccountProvider" VARCHAR(50) NULL,
  "UserCredentialTypeID" UUID NULL,
  "OrgCredentialTypeID" UUID NULL,
  "OrgCredentialID" UUID NULL,
  "ConfigSchema" TEXT NULL,
  "DefaultConfiguration" TEXT NULL,
  "TranscriptDriverClass" VARCHAR(255) NULL,
  "SupportsTranscriptReadyNotification" BOOLEAN NOT NULL DEFAULT FALSE,
  "IsActive" BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT "PK_MeetingProvider" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_MeetingProvider_Code" UNIQUE NULLS NOT DISTINCT (
    "Code"
  ),
  CONSTRAINT "UQ_MeetingProvider_Name" UNIQUE NULLS NOT DISTINCT (
    "Name"
  ),
  CONSTRAINT "FK_MeetingProvider_UserCredentialType" FOREIGN KEY ("UserCredentialTypeID") REFERENCES __mj."CredentialType" (
    "ID"
  ),
  CONSTRAINT "FK_MeetingProvider_OrgCredentialType" FOREIGN KEY ("OrgCredentialTypeID") REFERENCES __mj."CredentialType" (
    "ID"
  ),
  CONSTRAINT "FK_MeetingProvider_OrgCredential" FOREIGN KEY ("OrgCredentialID") REFERENCES __mj."Credential" (
    "ID"
  ),
  CONSTRAINT "CK_MeetingProvider_ConnectedAccountProvider" CHECK ("ConnectedAccountProvider" IS NULL
  OR "ConnectedAccountProvider" IN ('Microsoft 365', 'Google', 'Slack', 'Zoom'))
);

COMMENT ON TABLE __mj."MeetingProvider" IS 'Unified registry of supported meeting platforms (Zoom, Microsoft Teams, Google Meet) holding per-user and organization-wide credential types, settings schema, and capability driver keys.';

COMMENT ON COLUMN __mj."MeetingProvider"."Code" IS 'Unique stable code identifying the meeting provider (for example Zoom, Teams, GoogleMeet).';

COMMENT ON COLUMN __mj."MeetingProvider"."Name" IS 'Human-readable display name of the meeting platform.';

COMMENT ON COLUMN __mj."MeetingProvider"."Description" IS 'Optional description of the meeting provider, prerequisites, and supported capabilities.';

COMMENT ON COLUMN __mj."MeetingProvider"."IconClass" IS 'Font Awesome icon class displayed in UI surfaces for this meeting provider.';

COMMENT ON COLUMN __mj."MeetingProvider"."ConnectedAccountProvider" IS 'Provider key in UserConnectedAccount used to resolve a caller''s per-user OAuth connection (for example Microsoft 365 for Teams, Google for Google Meet, Zoom for Zoom).';

COMMENT ON COLUMN __mj."MeetingProvider"."UserCredentialTypeID" IS 'CredentialType defining the per-user OAuth sign-in schema for this meeting provider.';

COMMENT ON COLUMN __mj."MeetingProvider"."OrgCredentialTypeID" IS 'CredentialType defining the administrator-configured organization-wide credential schema (Zoom Server-to-Server OAuth, Microsoft Graph application permissions, Google Workspace domain-wide delegation).';

COMMENT ON COLUMN __mj."MeetingProvider"."OrgCredentialID" IS 'Optional MJ: Credentials record supplying the organization-wide credential when configured by an administrator.';

COMMENT ON COLUMN __mj."MeetingProvider"."ConfigSchema" IS 'JSON Schema describing non-secret provider configuration options.';

COMMENT ON COLUMN __mj."MeetingProvider"."DefaultConfiguration" IS 'Default JSON configuration for this meeting provider.';

COMMENT ON COLUMN __mj."MeetingProvider"."TranscriptDriverClass" IS 'ClassFactory key registered under BaseTranscriptSource for retrieving transcripts from this meeting platform.';

COMMENT ON COLUMN __mj."MeetingProvider"."SupportsTranscriptReadyNotification" IS 'Whether this platform supports push notifications when a meeting transcript becomes ready.';

COMMENT ON COLUMN __mj."MeetingProvider"."IsActive" IS 'Whether this meeting provider is active and available for use.';

/* ----------------------------------------------------------------------------- */
/* 2. UserConnectedAccount (Per-User Connected Account Metadata) */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."UserConnectedAccount" (
  "ID" UUID NOT NULL DEFAULT GEN_RANDOM_UUID(),
  "UserID" UUID NOT NULL,
  "Provider" VARCHAR(50) NOT NULL,
  "ExternalAccountID" VARCHAR(255) NULL,
  "ExternalEmail" VARCHAR(320) NULL,
  "DisplayName" VARCHAR(255) NULL,
  "TenantID" VARCHAR(255) NULL,
  "GrantedScopes" TEXT NULL,
  "Status" VARCHAR(30) NOT NULL DEFAULT 'Connected',
  "ConnectedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "LastRefreshedAt" TIMESTAMPTZ NULL,
  "ExpiresAt" TIMESTAMPTZ NULL,
  "LastError" TEXT NULL,
  "DisconnectedAt" TIMESTAMPTZ NULL,
  CONSTRAINT "PK_UserConnectedAccount" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_UserConnectedAccount_User_Provider" UNIQUE NULLS NOT DISTINCT (
    "UserID",
    "Provider"
  ),
  CONSTRAINT "FK_UserConnectedAccount_User" FOREIGN KEY ("UserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "CK_UserConnectedAccount_Provider" CHECK ("Provider" IN ('Microsoft 365', 'Google', 'Slack', 'Zoom')),
  CONSTRAINT "CK_UserConnectedAccount_Status" CHECK ("Status" IN ('Connected', 'Expired', 'Revoked', 'Error', 'Disconnected'))
);

CREATE INDEX "IDX_UserConnectedAccount_UserID_Status" ON __mj."UserConnectedAccount"("UserID", "Status");

COMMENT ON TABLE __mj."UserConnectedAccount" IS 'Per-user connected external account metadata (one connection per user and provider: Microsoft 365, Google, Slack, Zoom). Protected by owner-only Native DB RLS; secret OAuth tokens live strictly in UserConnectedAccountToken with zero API read grants.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."UserID" IS 'MemberJunction user who owns this connected account.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."Provider" IS 'External identity and collaboration provider (Microsoft 365, Google, Slack, or Zoom).';

COMMENT ON COLUMN __mj."UserConnectedAccount"."ExternalAccountID" IS 'Provider-assigned account or subject identifier.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."ExternalEmail" IS 'Email address associated with the connected external account.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."DisplayName" IS 'Human-readable label for the connected external account.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."TenantID" IS 'External workspace, organization, or tenant identifier (for example Azure AD tenant ID or Slack workspace ID).';

COMMENT ON COLUMN __mj."UserConnectedAccount"."GrantedScopes" IS 'Space-delimited or JSON list of OAuth scopes granted by the user.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."Status" IS 'Current connection lifecycle status (Connected, Expired, Revoked, Error, or Disconnected).';

COMMENT ON COLUMN __mj."UserConnectedAccount"."ConnectedAt" IS 'Timestamp when the user completed connecting this account.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."LastRefreshedAt" IS 'Timestamp of the most recent OAuth token refresh.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."ExpiresAt" IS 'Access token expiration timestamp.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."LastError" IS 'Last non-secret error message recorded during token refresh or verification.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."DisconnectedAt" IS 'Timestamp when the user disconnected this account.';

/* ----------------------------------------------------------------------------- */
/* 3. UserConnectedAccountToken (Server-Only Encrypted Token Vault, Zero API Read) */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."UserConnectedAccountToken" (
  "ID" UUID NOT NULL DEFAULT GEN_RANDOM_UUID(),
  "UserConnectedAccountID" UUID NOT NULL,
  "EncryptedTokenJSON" TEXT NOT NULL,
  "TokenType" VARCHAR(50) NOT NULL DEFAULT 'Bearer',
  "RefreshCount" INT NOT NULL DEFAULT 0,
  "LastRefreshedAt" TIMESTAMPTZ NULL,
  CONSTRAINT "PK_UserConnectedAccountToken" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_UserConnectedAccountToken_Account" UNIQUE NULLS NOT DISTINCT (
    "UserConnectedAccountID"
  ),
  CONSTRAINT "FK_UserConnectedAccountToken_Account" FOREIGN KEY ("UserConnectedAccountID") REFERENCES __mj."UserConnectedAccount" (
    "ID"
  ) ON DELETE CASCADE,
  CONSTRAINT "CK_UserConnectedAccountToken_RefreshCount" CHECK ("RefreshCount" >= 0)
);

COMMENT ON TABLE __mj."UserConnectedAccountToken" IS 'Server-only encrypted OAuth token vault for UserConnectedAccount. Encrypted at rest via MJ EncryptionEngine, excluded from APIs and caching, zero non-System permissions, strict-deny Native DB RLS, and deleted unconditionally on disconnect.';

COMMENT ON COLUMN __mj."UserConnectedAccountToken"."UserConnectedAccountID" IS '1:1 parent UserConnectedAccount record (ON DELETE CASCADE).';

COMMENT ON COLUMN __mj."UserConnectedAccountToken"."EncryptedTokenJSON" IS 'Encrypted JSON payload holding OAuth access/refresh tokens via MJ Base Encryption Key. Never exposed to API clients or any non-System role.';

COMMENT ON COLUMN __mj."UserConnectedAccountToken"."TokenType" IS 'OAuth token type (for example Bearer).';

COMMENT ON COLUMN __mj."UserConnectedAccountToken"."RefreshCount" IS 'Total number of times the token has been refreshed.';

COMMENT ON COLUMN __mj."UserConnectedAccountToken"."LastRefreshedAt" IS 'Timestamp when the token payload was last refreshed.';

ALTER TABLE __mj."Transcript"
  ADD COLUMN "MeetingProviderID" UUID NULL,
  ADD COLUMN "ExternalTranscriptKey" VARCHAR(500) NULL
 /* ----------------------------------------------------------------------------- */ /* 4. Transcript: Nullable MeetingProviderID & Server-Set ExternalTranscriptKey */ /* ----------------------------------------------------------------------------- */;

ALTER TABLE __mj."Transcript"
  ADD CONSTRAINT "FK_Transcript_MeetingProvider" FOREIGN KEY ("MeetingProviderID") REFERENCES __mj."MeetingProvider" (
    "ID"
  );

CREATE UNIQUE INDEX "UX_Transcript_MeetingProvider_ExternalKey" ON __mj."Transcript"("MeetingProviderID", "ExternalTranscriptKey") NULLS NOT DISTINCT
WHERE
  NOT "MeetingProviderID" IS NULL AND NOT "ExternalTranscriptKey" IS NULL;

COMMENT ON COLUMN __mj."Transcript"."MeetingProviderID" IS 'Optional MeetingProvider that produced this transcript (NULL for local notetaker captures and attached files).';

COMMENT ON COLUMN __mj."Transcript"."ExternalTranscriptKey" IS 'Server-set provider-unique key identifying the external transcript (unique with MeetingProviderID when both are set for idempotent retrieval).';

/* ----------------------------------------------------------------------------- */
/* 5. DB-Layer Immutable Ownership Triggers (PostgreSQL BEFORE UPDATE)           */
/* ----------------------------------------------------------------------------- */
-- Updated Transcript trigger: also guards MeetingProviderID and ExternalTranscriptKey
-- so non-System callers cannot rewrite platform deduplication keys.
CREATE OR REPLACE FUNCTION __mj."trgTranscript_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."OwnerUserID" IS NOT DISTINCT FROM OLD."OwnerUserID"
       AND NEW."MeetingProviderID" IS NOT DISTINCT FROM OLD."MeetingProviderID"
       AND NEW."ExternalTranscriptKey" IS NOT DISTINCT FROM OLD."ExternalTranscriptKey" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable ownership or server-set provider key columns (OwnerUserID, MeetingProviderID, ExternalTranscriptKey) on Transcript cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgTranscript_ImmutableOwnership" ON __mj."Transcript";
CREATE TRIGGER "trgTranscript_ImmutableOwnership"
BEFORE UPDATE ON __mj."Transcript"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgTranscript_ImmutableOwnership_func"();

-- UserConnectedAccount: immutable UserID and Provider
CREATE OR REPLACE FUNCTION __mj."trgUserConnectedAccount_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."UserID" IS NOT DISTINCT FROM OLD."UserID"
       AND NEW."Provider" IS NOT DISTINCT FROM OLD."Provider" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable ownership columns (UserID, Provider) on UserConnectedAccount cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgUserConnectedAccount_ImmutableOwnership" ON __mj."UserConnectedAccount";
CREATE TRIGGER "trgUserConnectedAccount_ImmutableOwnership"
BEFORE UPDATE ON __mj."UserConnectedAccount"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgUserConnectedAccount_ImmutableOwnership_func"();

-- UserConnectedAccountToken: immutable UserConnectedAccountID
CREATE OR REPLACE FUNCTION __mj."trgUserConnectedAccountToken_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."UserConnectedAccountID" IS NOT DISTINCT FROM OLD."UserConnectedAccountID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable parent column UserConnectedAccountID on UserConnectedAccountToken cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgUserConnectedAccountToken_ImmutableOwnership" ON __mj."UserConnectedAccountToken";
CREATE TRIGGER "trgUserConnectedAccountToken_ImmutableOwnership"
BEFORE UPDATE ON __mj."UserConnectedAccountToken"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgUserConnectedAccountToken_ImmutableOwnership_func"();

/* ============================================================================= */
/* GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND */
/* ============================================================================= */
/* SQL generated to create new entity MJ: Meeting Providers */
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
    '73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9',
    'MJ: Meeting Providers',
    'Meeting Providers',
    'Unified registry of supported meeting platforms (Zoom, Microsoft Teams, Google Meet) holding per-user and organization-wide credential types, settings schema, and capability driver keys.',
    NULL,
    'MeetingProvider',
    'vwMeetingProviders',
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
/* SQL generated to add entity MJ: Meeting Providers to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9',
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
/* SQL generated to add new permission for entity MJ: Meeting Providers for role UI */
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
  CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS UUID),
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
      "EntityID" = CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Meeting Providers for role Developer */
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
  CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS UUID),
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
      "EntityID" = CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Meeting Providers for role Integration */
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
  CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS UUID),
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
      "EntityID" = CAST('73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: User Connected Accounts */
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
    'b37e9516-3933-4b91-899b-9b192f025c71',
    'MJ: User Connected Accounts',
    'User Connected Accounts',
    'Per-user connected external account metadata (one connection per user and provider: Microsoft 365, Google, Slack, Zoom). Protected by owner-only Native DB RLS; secret OAuth tokens live strictly in UserConnectedAccountToken with zero API read grants.',
    NULL,
    'UserConnectedAccount',
    'vwUserConnectedAccounts',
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
/* SQL generated to add entity MJ: User Connected Accounts to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'b37e9516-3933-4b91-899b-9b192f025c71',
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
/* SQL generated to add new permission for entity MJ: User Connected Accounts for role UI */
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
  CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS UUID),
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
      "EntityID" = CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: User Connected Accounts for role Developer */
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
  CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS UUID),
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
      "EntityID" = CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: User Connected Accounts for role Integration */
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
  CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS UUID),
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
      "EntityID" = CAST('b37e9516-3933-4b91-899b-9b192f025c71' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: User Connected Account Tokens */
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
    '8ef0dde3-1b26-4be7-8b63-8819f5df9fad',
    'MJ: User Connected Account Tokens',
    'User Connected Account Tokens',
    'Server-only encrypted OAuth token vault for UserConnectedAccount. Encrypted at rest via MJ EncryptionEngine, excluded from APIs and caching, zero non-System permissions, strict-deny Native DB RLS, and deleted unconditionally on disconnect.',
    NULL,
    'UserConnectedAccountToken',
    'vwUserConnectedAccountTokens',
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
/* SQL generated to add entity MJ: User Connected Account Tokens to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '8ef0dde3-1b26-4be7-8b63-8819f5df9fad',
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
/* SQL generated to add new permission for entity MJ: User Connected Account Tokens for role UI */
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
  CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS UUID),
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
      "EntityID" = CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: User Connected Account Tokens for role Developer */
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
  CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS UUID),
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
      "EntityID" = CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: User Connected Account Tokens for role Integration */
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
  CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS UUID),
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
      "EntityID" = CAST('8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
ALTER TABLE __mj."MeetingProvider"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.MeetingProvider */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.MeetingProvider */
UPDATE __mj."MeetingProvider" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'MeetingProvider' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."MeetingProvider" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."MeetingProvider" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."MeetingProvider"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.MeetingProvider */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.MeetingProvider */
UPDATE __mj."MeetingProvider" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'MeetingProvider' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."MeetingProvider" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."MeetingProvider" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."UserConnectedAccountToken"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.UserConnectedAccountToken */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.UserConnectedAccountToken */
UPDATE __mj."UserConnectedAccountToken" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'UserConnectedAccountToken' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."UserConnectedAccountToken" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."UserConnectedAccountToken" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."UserConnectedAccountToken"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.UserConnectedAccountToken */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.UserConnectedAccountToken */
UPDATE __mj."UserConnectedAccountToken" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'UserConnectedAccountToken' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."UserConnectedAccountToken" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."UserConnectedAccountToken" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."UserConnectedAccount"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.UserConnectedAccount */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.UserConnectedAccount */
UPDATE __mj."UserConnectedAccount" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'UserConnectedAccount' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."UserConnectedAccount" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."UserConnectedAccount" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."UserConnectedAccount"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.UserConnectedAccount */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.UserConnectedAccount */
UPDATE __mj."UserConnectedAccount" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'UserConnectedAccount' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."UserConnectedAccount" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."UserConnectedAccount" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7c7dec37-3389-4ecd-b03a-8868e9b6abec' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7c7dec37-3389-4ecd-b03a-8868e9b6abec', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd7deb30f-25f0-4686-9d25-d0ffbfe997df' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'Code')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d7deb30f-25f0-4686-9d25-d0ffbfe997df', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'Code', 'Code', 'Unique stable code identifying the meeting provider (for example Zoom, Teams, GoogleMeet).', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7965a005-d597-47af-9e50-8e601fbbb083' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7965a005-d597-47af-9e50-8e601fbbb083', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'Name', 'Name', 'Human-readable display name of the meeting platform.', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '56be9a11-6081-4b8d-9c51-f098f9a8cced' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('56be9a11-6081-4b8d-9c51-f098f9a8cced', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'Description', 'Description', 'Optional description of the meeting provider, prerequisites, and supported capabilities.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '748adf26-a9ef-44cf-957b-b09a589d9f5e' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'IconClass')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('748adf26-a9ef-44cf-957b-b09a589d9f5e', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'IconClass', 'Icon Class', 'Font Awesome icon class displayed in UI surfaces for this meeting provider.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '370aa19d-bb38-4db7-81a1-6b7a590180e9' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'ConnectedAccountProvider')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('370aa19d-bb38-4db7-81a1-6b7a590180e9', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'ConnectedAccountProvider', 'Connected Account Provider', 'Provider key in UserConnectedAccount used to resolve a caller''s per-user OAuth connection (for example Microsoft 365 for Teams, Google for Google Meet, Zoom for Zoom).', 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f987b43f-6a72-480d-840a-90c5a11a0ed3' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'UserCredentialTypeID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f987b43f-6a72-480d-840a-90c5a11a0ed3', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'UserCredentialTypeID', 'User Credential Type ID', 'CredentialType defining the per-user OAuth sign-in schema for this meeting provider.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'D512FF2E-A140-45A2-979A-20657AB77137', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5d4f302a-a977-4d82-a322-3e28c7daf9ca' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'OrgCredentialTypeID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5d4f302a-a977-4d82-a322-3e28c7daf9ca', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'OrgCredentialTypeID', 'Org Credential Type ID', 'CredentialType defining the administrator-configured organization-wide credential schema (Zoom Server-to-Server OAuth, Microsoft Graph application permissions, Google Workspace domain-wide delegation).', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'D512FF2E-A140-45A2-979A-20657AB77137', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '364ca8c4-0792-4add-93d0-76c4f2f08d3e' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'OrgCredentialID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('364ca8c4-0792-4add-93d0-76c4f2f08d3e', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'OrgCredentialID', 'Org Credential ID', 'Optional MJ: Credentials record supplying the organization-wide credential when configured by an administrator.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '17b19cbe-7bdd-4641-8c7d-e9611cf51787' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'ConfigSchema')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('17b19cbe-7bdd-4641-8c7d-e9611cf51787', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'ConfigSchema', 'Config Schema', 'JSON Schema describing non-secret provider configuration options.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '88cca6e3-5f26-4ee6-bfe6-f9c6b4ba7b47' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'DefaultConfiguration')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('88cca6e3-5f26-4ee6-bfe6-f9c6b4ba7b47', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'DefaultConfiguration', 'Default Configuration', 'Default JSON configuration for this meeting provider.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cec800ee-5bb4-49a9-9951-b7c8a75377e7' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'TranscriptDriverClass')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cec800ee-5bb4-49a9-9951-b7c8a75377e7', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'TranscriptDriverClass', 'Transcript Driver Class', 'ClassFactory key registered under BaseTranscriptSource for retrieving transcripts from this meeting platform.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3bc2f2aa-835c-4572-8ffc-9da92b6b7430' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'SupportsTranscriptReadyNotification')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3bc2f2aa-835c-4572-8ffc-9da92b6b7430', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'SupportsTranscriptReadyNotification', 'Supports Transcript Ready Notification', 'Whether this platform supports push notifications when a meeting transcript becomes ready.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '36345552-c7a0-49ed-ba23-94e6815d1148' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'IsActive')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('36345552-c7a0-49ed-ba23-94e6815d1148', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'IsActive', 'Is Active', 'Whether this meeting provider is active and available for use.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'dd07478b-9aef-4a5d-8cb3-f2dfb60083f3' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('dd07478b-9aef-4a5d-8cb3-f2dfb60083f3', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '13df36a1-b13d-4fae-aa99-479a05dcfa18' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('13df36a1-b13d-4fae-aa99-479a05dcfa18', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd231d3be-8b5e-45ca-aa69-f600698520c8' OR ("EntityID" = (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts') AND "Name" = 'MeetingProviderID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d231d3be-8b5e-45ca-aa69-f600698520c8', (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts') /* Entity: MJ: Transcripts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts')), 'MeetingProviderID', 'Meeting Provider ID', 'Optional MeetingProvider that produced this transcript (NULL for local notetaker captures and attached files).', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '837665de-6ce9-4a9b-82c4-494215cdc11d' OR ("EntityID" = (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts') AND "Name" = 'ExternalTranscriptKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('837665de-6ce9-4a9b-82c4-494215cdc11d', (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts') /* Entity: MJ: Transcripts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts')), 'ExternalTranscriptKey', 'External Transcript Key', 'Server-set provider-unique key identifying the external transcript (unique with MeetingProviderID when both are set for idempotent retrieval).', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6f5bcc2f-ab74-4e17-8133-eb6e6037c948' OR ("EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6f5bcc2f-ab74-4e17-8133-eb6e6037c948', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' /* Entity: MJ: User Connected Account Tokens */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6f209c63-43b3-4f1a-94a5-579ab343e4f2' OR ("EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND "Name" = 'UserConnectedAccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6f209c63-43b3-4f1a-94a5-579ab343e4f2', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' /* Entity: MJ: User Connected Account Tokens */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'), 'UserConnectedAccountID', 'User Connected Account ID', '1:1 parent UserConnectedAccount record (ON DELETE CASCADE).', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'B37E9516-3933-4B91-899B-9B192F025C71', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd31f798b-e766-4523-b8d6-b6d47192a7d1' OR ("EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND "Name" = 'EncryptedTokenJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d31f798b-e766-4523-b8d6-b6d47192a7d1', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' /* Entity: MJ: User Connected Account Tokens */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'), 'EncryptedTokenJSON', 'Encrypted Token JSON', 'Encrypted JSON payload holding OAuth access/refresh tokens via MJ Base Encryption Key. Never exposed to API clients or any non-System role.', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e51e4101-1893-4f9f-980f-f4c472e8648f' OR ("EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND "Name" = 'TokenType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e51e4101-1893-4f9f-980f-f4c472e8648f', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' /* Entity: MJ: User Connected Account Tokens */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'), 'TokenType', 'Token Type', 'OAuth token type (for example Bearer).', 'nvarchar', 100, 0, 0, FALSE, 'Bearer', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6e8d778c-1b8e-4b70-8ff0-3692847da416' OR ("EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND "Name" = 'RefreshCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6e8d778c-1b8e-4b70-8ff0-3692847da416', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' /* Entity: MJ: User Connected Account Tokens */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'), 'RefreshCount', 'Refresh Count', 'Total number of times the token has been refreshed.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fbff2923-4776-4e3f-ba07-94951ace10b3' OR ("EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND "Name" = 'LastRefreshedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fbff2923-4776-4e3f-ba07-94951ace10b3', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' /* Entity: MJ: User Connected Account Tokens */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'), 'LastRefreshedAt', 'Last Refreshed At', 'Timestamp when the token payload was last refreshed.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5037eb17-deac-45c7-82d9-504ca0b3a18e' OR ("EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5037eb17-deac-45c7-82d9-504ca0b3a18e', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' /* Entity: MJ: User Connected Account Tokens */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6365c4a8-9e0b-45d0-87b6-d1e3882b28af' OR ("EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6365c4a8-9e0b-45d0-87b6-d1e3882b28af', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' /* Entity: MJ: User Connected Account Tokens */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '457e1569-fab4-4fbb-8dc2-80f2827fbd6b' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('457e1569-fab4-4fbb-8dc2-80f2827fbd6b', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '27aa51bb-1c72-49d2-b989-a33d8494598d' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'UserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('27aa51bb-1c72-49d2-b989-a33d8494598d', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'UserID', 'User ID', 'MemberJunction user who owns this connected account.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '88122bfa-e38e-4dcd-b81f-81ae575df480' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'Provider')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('88122bfa-e38e-4dcd-b81f-81ae575df480', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'Provider', 'Provider', 'External identity and collaboration provider (Microsoft 365, Google, Slack, or Zoom).', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '22403823-2228-4025-8072-015834bf6b6a' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'ExternalAccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('22403823-2228-4025-8072-015834bf6b6a', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'ExternalAccountID', 'External Account ID', 'Provider-assigned account or subject identifier.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ea0f0a2e-29b6-409a-a5fd-351898155d1b' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'ExternalEmail')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ea0f0a2e-29b6-409a-a5fd-351898155d1b', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'ExternalEmail', 'External Email', 'Email address associated with the connected external account.', 'nvarchar', 640, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'acb40724-8df6-4b54-94c8-3227a5c9c833' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'DisplayName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('acb40724-8df6-4b54-94c8-3227a5c9c833', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'DisplayName', 'Display Name', 'Human-readable label for the connected external account.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5cc8438d-47d2-4b49-a17e-cdbb1f216a81' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'TenantID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5cc8438d-47d2-4b49-a17e-cdbb1f216a81', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'TenantID', 'Tenant ID', 'External workspace, organization, or tenant identifier (for example Azure AD tenant ID or Slack workspace ID).', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bba3c6fc-5c4e-4a11-9b7f-2a0802be6f06' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'GrantedScopes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bba3c6fc-5c4e-4a11-9b7f-2a0802be6f06', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'GrantedScopes', 'Granted Scopes', 'Space-delimited or JSON list of OAuth scopes granted by the user.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b6655850-b145-4a70-85c8-18c3625ad507' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b6655850-b145-4a70-85c8-18c3625ad507', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'Status', 'Status', 'Current connection lifecycle status (Connected, Expired, Revoked, Error, or Disconnected).', 'nvarchar', 60, 0, 0, FALSE, 'Connected', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd4b53278-558f-4e8a-a818-6ba3aa26a303' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'ConnectedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d4b53278-558f-4e8a-a818-6ba3aa26a303', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'ConnectedAt', 'Connected At', 'Timestamp when the user completed connecting this account.', 'datetimeoffset', 10, 34, 7, FALSE, 'sysdatetimeoffset()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '23d4530a-e399-408d-9d79-e0eb97818640' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'LastRefreshedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('23d4530a-e399-408d-9d79-e0eb97818640', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'LastRefreshedAt', 'Last Refreshed At', 'Timestamp of the most recent OAuth token refresh.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ebaa404e-9321-42be-9497-8bee985f7d49' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'ExpiresAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ebaa404e-9321-42be-9497-8bee985f7d49', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'ExpiresAt', 'Expires At', 'Access token expiration timestamp.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '85473ebc-fbc7-44e9-9530-6f86b4db5e77' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'LastError')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('85473ebc-fbc7-44e9-9530-6f86b4db5e77', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'LastError', 'Last Error', 'Last non-secret error message recorded during token refresh or verification.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b4740a95-08de-4478-a080-a028d6f075fb' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'DisconnectedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b4740a95-08de-4478-a080-a028d6f075fb', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'DisconnectedAt', 'Disconnected At', 'Timestamp when the user disconnected this account.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4646c316-cbdf-4466-ab9a-7b2e9c9ab3fa' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4646c316-cbdf-4466-ab9a-7b2e9c9ab3fa', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5b81cca0-43c3-4a0d-902a-a5e942ec2aa8' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5b81cca0-43c3-4a0d-902a-a5e942ec2aa8', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (5 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    'f16903ea-66f2-42f9-bca3-56bdff4ed630',
    (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts'),
    'UX_Transcript_MeetingProvider_ExternalKey',
    'MeetingProviderID,ExternalTranscriptKey',
    '([MeetingProviderID] IS NOT NULL AND [ExternalTranscriptKey] IS NOT NULL)'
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
    'a584e38d-d5bf-4ff1-a43b-c15e103d579d',
    '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9',
    'UQ_MeetingProvider_Code',
    'Code',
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
    'fcac91b1-c917-42fe-9e59-0d2b83313d7e',
    '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9',
    'UQ_MeetingProvider_Name',
    'Name',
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
    '16fcd80c-291a-4d18-8f44-3f11b9ae1794',
    '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD',
    'UQ_UserConnectedAccountToken_Account',
    'UserConnectedAccountID',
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
    '0ee0addc-5dec-4b0e-9716-ee91b2e87171',
    'B37E9516-3933-4B91-899B-9B192F025C71',
    'UQ_UserConnectedAccount_User_Provider',
    'UserID,Provider',
    NULL
  );
/* SQL text to sync entity indexes (9 added, 0 updated, 0 removed) */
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
  '27f86601-1cc8-4804-a023-8dd68adcf727',
  (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts'),
  'UX_Transcript_MeetingProvider_ExternalKey',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([MeetingProviderID] IS NOT NULL AND [ExternalTranscriptKey] IS NOT NULL)',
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
      "existing"."EntityID" = (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts')
      AND "existing"."Name" = 'UX_Transcript_MeetingProvider_ExternalKey'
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
  '985ecea1-964a-4bb9-bb05-f8bc498a6ad0',
  "ei"."ID",
  'D231D3BE-8B5E-45CA-AA69-F600698520C8',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts')
  AND "ei"."Name" = 'UX_Transcript_MeetingProvider_ExternalKey'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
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
  '6b273f08-ab9e-47d2-a650-3529de90db07',
  "ei"."ID",
  '837665DE-6CE9-4A9B-82C4-494215CDC11D',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts')
  AND "ei"."Name" = 'UX_Transcript_MeetingProvider_ExternalKey'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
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
  'fd98b7a3-5ae1-4267-a82e-8928ffb50333',
  '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9',
  'PK_MeetingProvider',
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
      "existing"."EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'
      AND "existing"."Name" = 'PK_MeetingProvider'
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
  '227eaa74-739b-4196-b0a1-e97d3ee70639',
  "ei"."ID",
  '7C7DEC37-3389-4ECD-B03A-8868E9B6ABEC',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'
  AND "ei"."Name" = 'PK_MeetingProvider'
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
  '85d45d68-ab3b-4b58-912d-2883b85800ac',
  '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9',
  'UQ_MeetingProvider_Code',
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
      "existing"."EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'
      AND "existing"."Name" = 'UQ_MeetingProvider_Code'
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
  '0cf6f6db-fdfe-4c94-880b-27b183e54788',
  "ei"."ID",
  'D7DEB30F-25F0-4686-9D25-D0FFBFE997DF',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'
  AND "ei"."Name" = 'UQ_MeetingProvider_Code'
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
  'c028b730-ad98-422b-8e01-393e1d940b8a',
  '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9',
  'UQ_MeetingProvider_Name',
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
      "existing"."EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'
      AND "existing"."Name" = 'UQ_MeetingProvider_Name'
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
  '79271246-3b80-4012-a5dc-0d552d93ac70',
  "ei"."ID",
  '7965A005-D597-47AF-9E50-8E601FBBB083',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'
  AND "ei"."Name" = 'UQ_MeetingProvider_Name'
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
  '11fe72af-a231-4a50-af5d-a68f3c789000',
  '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD',
  'PK_UserConnectedAccountToken',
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
      "existing"."EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'
      AND "existing"."Name" = 'PK_UserConnectedAccountToken'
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
  'ee151385-1e28-4660-8266-64f60e7344a5',
  "ei"."ID",
  '6F5BCC2F-AB74-4E17-8133-EB6E6037C948',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'
  AND "ei"."Name" = 'PK_UserConnectedAccountToken'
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
  '80f58c4c-aae4-4821-a055-13c923c3fd3e',
  '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD',
  'UQ_UserConnectedAccountToken_Account',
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
      "existing"."EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'
      AND "existing"."Name" = 'UQ_UserConnectedAccountToken_Account'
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
  'cf3fbe16-daa0-4f06-a486-0a7ea88ea897',
  "ei"."ID",
  '6F209C63-43B3-4F1A-94A5-579AB343E4F2',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD'
  AND "ei"."Name" = 'UQ_UserConnectedAccountToken_Account'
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
  '07248915-484c-4980-b746-ae1edd8a49c8',
  'B37E9516-3933-4B91-899B-9B192F025C71',
  'IDX_UserConnectedAccount_UserID_Status',
  'BTree',
  'NONCLUSTERED',
  FALSE,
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
      "existing"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
      AND "existing"."Name" = 'IDX_UserConnectedAccount_UserID_Status'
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
  '035711fe-9107-4c5c-9571-6f2e78adc04b',
  "ei"."ID",
  '27AA51BB-1C72-49D2-B989-A33D8494598D',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND "ei"."Name" = 'IDX_UserConnectedAccount_UserID_Status'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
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
  '01ea3e1f-dbd5-4523-b07b-8b9ce1aa4fb8',
  "ei"."ID",
  'B6655850-B145-4A70-85C8-18C3625AD507',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND "ei"."Name" = 'IDX_UserConnectedAccount_UserID_Status'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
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
  'cdff925f-64e5-462c-9da8-c5238b0f516a',
  'B37E9516-3933-4B91-899B-9B192F025C71',
  'PK_UserConnectedAccount',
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
      "existing"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
      AND "existing"."Name" = 'PK_UserConnectedAccount'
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
  '3b995cd2-59b1-4be5-a276-1ca6a715a71f',
  "ei"."ID",
  '457E1569-FAB4-4FBB-8DC2-80F2827FBD6B',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND "ei"."Name" = 'PK_UserConnectedAccount'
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
  'cb31e4f3-5025-41a7-83af-671eaf933d02',
  'B37E9516-3933-4B91-899B-9B192F025C71',
  'UQ_UserConnectedAccount_User_Provider',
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
      "existing"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
      AND "existing"."Name" = 'UQ_UserConnectedAccount_User_Provider'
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
  'c1fe339a-88c8-4326-afe6-941c544befc7',
  "ei"."ID",
  '27AA51BB-1C72-49D2-B989-A33D8494598D',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND "ei"."Name" = 'UQ_UserConnectedAccount_User_Provider'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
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
  'f6aa42b5-0b48-4d4d-8bb9-2307cc530334',
  "ei"."ID",
  '88122BFA-E38E-4DCD-B81F-81AE575DF480',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND "ei"."Name" = 'UQ_UserConnectedAccount_User_Provider'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
  );
/* SQL text to sync 4 entity field value row(s) for entity field ID 370AA19D-BB38-4DB7-81A1-6B7A590180E9 */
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
    '711da649-d0e9-453b-90eb-160ea6ef9a6c',
    '370AA19D-BB38-4DB7-81A1-6B7A590180E9',
    1,
    'Google',
    'Google',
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
    '115c58f1-336f-4e96-8545-253d0aa8e21f',
    '370AA19D-BB38-4DB7-81A1-6B7A590180E9',
    2,
    'Microsoft 365',
    'Microsoft 365',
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
    'd22ae268-d2f8-4cd9-a68d-47882166b33f',
    '370AA19D-BB38-4DB7-81A1-6B7A590180E9',
    3,
    'Slack',
    'Slack',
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
    '6af78e9a-251a-43a0-a0aa-6b1ac3afa11c',
    '370AA19D-BB38-4DB7-81A1-6B7A590180E9',
    4,
    'Zoom',
    'Zoom',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 370AA19D-BB38-4DB7-81A1-6B7A590180E9 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '370AA19D-BB38-4DB7-81A1-6B7A590180E9';
/* SQL text to sync 4 entity field value row(s) for entity field ID 88122BFA-E38E-4DCD-B81F-81AE575DF480 */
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
    '60193c6f-9575-49c9-9a43-c18d9fe959f7',
    '88122BFA-E38E-4DCD-B81F-81AE575DF480',
    1,
    'Google',
    'Google',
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
    '40e37e45-738e-4dee-889f-a7932ff9c74e',
    '88122BFA-E38E-4DCD-B81F-81AE575DF480',
    2,
    'Microsoft 365',
    'Microsoft 365',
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
    '6ed213cb-ee07-429d-a67a-f813a2dd220a',
    '88122BFA-E38E-4DCD-B81F-81AE575DF480',
    3,
    'Slack',
    'Slack',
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
    '1d4d5a6e-2e0e-44a6-826f-38f46849e9d2',
    '88122BFA-E38E-4DCD-B81F-81AE575DF480',
    4,
    'Zoom',
    'Zoom',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 88122BFA-E38E-4DCD-B81F-81AE575DF480 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '88122BFA-E38E-4DCD-B81F-81AE575DF480';
/* SQL text to sync 5 entity field value row(s) for entity field ID B6655850-B145-4A70-85C8-18C3625AD507 */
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
    '51a2be2e-391f-4cc8-abfe-425722513108',
    'B6655850-B145-4A70-85C8-18C3625AD507',
    1,
    'Connected',
    'Connected',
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
    'aace523f-eafd-4dc7-a389-b5411e4a1c90',
    'B6655850-B145-4A70-85C8-18C3625AD507',
    2,
    'Disconnected',
    'Disconnected',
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
    'bed544df-a9da-48bc-ab41-c421a99691e5',
    'B6655850-B145-4A70-85C8-18C3625AD507',
    3,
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
    '9cf248b7-d4c4-414e-ab5a-39e50c85365f',
    'B6655850-B145-4A70-85C8-18C3625AD507',
    4,
    'Expired',
    'Expired',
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
    '73437cd5-1a9f-4954-a5e2-6ef0ebfcda35',
    'B6655850-B145-4A70-85C8-18C3625AD507',
    5,
    'Revoked',
    'Revoked',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID B6655850-B145-4A70-85C8-18C3625AD507 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'B6655850-B145-4A70-85C8-18C3625AD507';
/* Deterministic search-flag hygiene — seed name fields */
UPDATE __mj."EntityField" SET "IncludeInUserSearchAPI" = TRUE, "UserSearchPredicateAPI" = 'BeginsWith'
WHERE
  "ID" IN (
    SELECT
      "ranked"."ID"
    FROM (
      SELECT
        "f"."ID",
        ROW_NUMBER() OVER (PARTITION BY "f"."EntityID" ORDER BY "f"."Sequence", "f"."Name") AS "rn"
      FROM __mj."EntityField" AS "f"
      INNER JOIN __mj."Entity" AS "e"
        ON "e"."ID" = "f"."EntityID"
      WHERE
        LOWER("f"."Name") IN (
          'name',
          'title',
          'firstname',
          'lastname',
          'middlename',
          'displayname',
          'fullname',
          'label'
        )
        AND "f"."AutoUpdateIncludeInUserSearchAPI" = TRUE
        AND "f"."IncludeInUserSearchAPI" = FALSE
        AND COALESCE("f"."IsPrimaryKey", FALSE) = FALSE
        AND COALESCE("f"."IsVirtual", FALSE) = FALSE
        AND LOWER("f"."Type") IN ('nvarchar', 'varchar', 'char', 'nchar')
        AND COALESCE("f"."Length", 0) <> -1
        AND "e"."VirtualEntity" = FALSE
        AND "e"."AllowUserSearchAPI" = TRUE
        AND COALESCE("e"."FullTextSearchEnabled", FALSE) = FALSE
        AND NOT (
          (
            "e"."Name" = 'Logs' OR "e"."Name" LIKE '% Logs'
          )
          OR (
            "e"."Name" = 'Log' OR "e"."Name" LIKE '% Log'
          )
          OR (
            "e"."Name" = 'Runs' OR "e"."Name" LIKE '% Runs'
          )
          OR (
            "e"."Name" = 'Run' OR "e"."Name" LIKE '% Run'
          )
          OR (
            "e"."Name" = 'Run History' OR "e"."Name" LIKE '% Run History'
          )
          OR (
            "e"."Name" = 'Run Steps' OR "e"."Name" LIKE '% Run Steps'
          )
          OR (
            "e"."Name" = 'Run Messages' OR "e"."Name" LIKE '% Run Messages'
          )
          OR (
            "e"."Name" = 'Execution Logs' OR "e"."Name" LIKE '% Execution Logs'
          )
          OR (
            "e"."Name" = 'Details' OR "e"."Name" LIKE '% Details'
          )
          OR (
            "e"."Name" = 'Detail' OR "e"."Name" LIKE '% Detail'
          )
          OR (
            "e"."Name" = 'Lines' OR "e"."Name" LIKE '% Lines'
          )
          OR (
            "e"."Name" = 'Line' OR "e"."Name" LIKE '% Line'
          )
          OR (
            "e"."Name" = 'Items' OR "e"."Name" LIKE '% Items'
          )
          OR (
            "e"."Name" = 'Item' OR "e"."Name" LIKE '% Item'
          )
          OR (
            "e"."Name" = 'Steps' OR "e"."Name" LIKE '% Steps'
          )
          OR (
            "e"."Name" = 'Step' OR "e"."Name" LIKE '% Step'
          )
          OR (
            "e"."Name" = 'Params' OR "e"."Name" LIKE '% Params'
          )
          OR (
            "e"."Name" = 'Param' OR "e"."Name" LIKE '% Param'
          )
          OR (
            "e"."Name" = 'Mappings' OR "e"."Name" LIKE '% Mappings'
          )
          OR (
            "e"."Name" = 'Mapping' OR "e"."Name" LIKE '% Mapping'
          )
          OR (
            "e"."Name" = 'Audit'
            OR "e"."Name" LIKE 'Audit %'
            OR "e"."Name" LIKE '% Audit'
            OR "e"."Name" LIKE '% Audit %'
          )
          OR (
            "e"."Name" = 'Record Change'
            OR "e"."Name" LIKE 'Record Change %'
            OR "e"."Name" LIKE '% Record Change'
            OR "e"."Name" LIKE '% Record Change %'
          )
        )
        AND NOT "e"."SchemaName" IN ('sys', 'staging')
        AND NOT EXISTS(
          SELECT
            1
          FROM __mj."EntityField" AS "f2"
          WHERE
            "f2"."EntityID" = "e"."ID" AND "f2"."IncludeInUserSearchAPI" = TRUE
        )
    ) AS "ranked"
    WHERE
      "ranked"."rn" <= 3
  );
/* Deterministic search-flag hygiene — clear AllowUserSearchAPI */
UPDATE __mj."Entity" SET "AllowUserSearchAPI" = FALSE
WHERE
  "ID" IN (
    SELECT
      "e"."ID"
    FROM __mj."Entity" AS "e"
    WHERE
      "e"."AllowUserSearchAPI" = TRUE
      AND "e"."AutoUpdateAllowUserSearchAPI" = TRUE
      AND "e"."VirtualEntity" = FALSE
      AND COALESCE("e"."FullTextSearchEnabled", FALSE) = FALSE
      AND NOT "e"."SchemaName" IN ('sys', 'staging')
      AND NOT EXISTS(
        SELECT
          1
        FROM __mj."EntityField" AS "f2"
        WHERE
          "f2"."EntityID" = "e"."ID" AND "f2"."IncludeInUserSearchAPI" = TRUE
      )
  );
/* Create Entity Relationship: MJ: Credential Types -> MJ: Meeting Providers (One To Many via UserCredentialTypeID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ff75e583-7cfb-4da7-9394-adcc45a76e95' OR ("EntityID" = 'D512FF2E-A140-45A2-979A-20657AB77137' AND "RelatedEntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "RelatedEntityJoinField" = 'UserCredentialTypeID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ff75e583-7cfb-4da7-9394-adcc45a76e95', 'D512FF2E-A140-45A2-979A-20657AB77137', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'UserCredentialTypeID', 'One To Many', TRUE, TRUE, 6, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'd1cf49c2-1132-4483-975d-5529feb93f91' OR ("EntityID" = 'D512FF2E-A140-45A2-979A-20657AB77137' AND "RelatedEntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "RelatedEntityJoinField" = 'OrgCredentialTypeID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d1cf49c2-1132-4483-975d-5529feb93f91', 'D512FF2E-A140-45A2-979A-20657AB77137', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'OrgCredentialTypeID', 'One To Many', TRUE, TRUE, 7, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'a45e26d9-afc3-4c2a-93b9-58945fce6371' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "RelatedEntityID" = (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts') AND "RelatedEntityJoinField" = 'MeetingProviderID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a45e26d9-afc3-4c2a-93b9-58945fce6371', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts'), 'MeetingProviderID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '2a31e811-de0c-4b23-b285-a550f80bb359' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "RelatedEntityJoinField" = 'UserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2a31e811-de0c-4b23-b285-a550f80bb359', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'B37E9516-3933-4B91-899B-9B192F025C71', 'UserID', 'One To Many', TRUE, TRUE, 159, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ed0c2c03-c13e-4532-a7b5-a5e9763803f4' OR ("EntityID" = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND "RelatedEntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "RelatedEntityJoinField" = 'OrgCredentialID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ed0c2c03-c13e-4532-a7b5-a5e9763803f4', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9', 'OrgCredentialID', 'One To Many', TRUE, TRUE, 18, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '10301de2-b2db-40b9-b6a3-bcb884dd0fa0' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "RelatedEntityID" = '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD' AND "RelatedEntityJoinField" = 'UserConnectedAccountID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('10301de2-b2db-40b9-b6a3-bcb884dd0fa0', 'B37E9516-3933-4B91-899B-9B192F025C71', '8EF0DDE3-1B26-4BE7-8B63-8819F5DF9FAD', 'UserConnectedAccountID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

/* RelatedEntityNameFieldMap updates for FK columns */
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'UserCredentialType' WHERE "ID" = 'f987b43f-6a72-480d-840a-90c5a11a0ed3';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'OrgCredentialType' WHERE "ID" = '5d4f302a-a977-4d82-a322-3e28c7daf9ca';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'OrgCredential' WHERE "ID" = '364ca8c4-0792-4add-93d0-76c4f2f08d3e';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'MeetingProvider' WHERE "ID" = 'd231d3be-8b5e-45ca-aa69-f600698520c8';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'User' WHERE "ID" = '27aa51bb-1c72-49d2-b989-a33d8494598d';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c1829636-74ab-4465-8521-043e93e95479' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'UserCredentialType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c1829636-74ab-4465-8521-043e93e95479', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'UserCredentialType', 'User Credential Type', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7799aa40-9145-4c58-9310-e94c0b3c9a93' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'OrgCredentialType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7799aa40-9145-4c58-9310-e94c0b3c9a93', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'OrgCredentialType', 'Org Credential Type', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '18441940-a6b2-42e0-9118-97b970c79b33' OR ("EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' AND "Name" = 'OrgCredential')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('18441940-a6b2-42e0-9118-97b970c79b33', '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9' /* Entity: MJ: Meeting Providers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73D6F8FB-F3B6-4894-B0AB-3A68F0864EF9'), 'OrgCredential', 'Org Credential', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a0bc3447-17f5-4949-88a8-0155681d4e2f' OR ("EntityID" = (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts') AND "Name" = 'MeetingProvider')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a0bc3447-17f5-4949-88a8-0155681d4e2f', (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts') /* Entity: MJ: Transcripts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = (SELECT "ID" FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts')), 'MeetingProvider', 'Meeting Provider', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '55a3ede9-0dbb-41ca-b942-2efb67c4fc72' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'User')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('55a3ede9-0dbb-41ca-b942-2efb67c4fc72', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'User', 'User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;


-- ============================================================================
-- Baked Native PostgreSQL CodeGen Objects (Indexes, UpdatedAt Triggers, Views,
-- Stored Procedures, and Grants)
-- ============================================================================

/* Foreign Key Indexes */
CREATE INDEX IF NOT EXISTS "IDX_AUTO_MJ_FKEY_MeetingProvider_UserCredentialTypeID"
    ON __mj."MeetingProvider" ("UserCredentialTypeID");
CREATE INDEX IF NOT EXISTS "IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialTypeID"
    ON __mj."MeetingProvider" ("OrgCredentialTypeID");
CREATE INDEX IF NOT EXISTS "IDX_AUTO_MJ_FKEY_MeetingProvider_OrgCredentialID"
    ON __mj."MeetingProvider" ("OrgCredentialID");
CREATE INDEX IF NOT EXISTS "IDX_AUTO_MJ_FKEY_Transcript_MeetingProviderID"
    ON __mj."Transcript" ("MeetingProviderID");

/* Base View SQL for MJ: Meeting Providers */
CREATE OR REPLACE VIEW __mj."vwMeetingProviders"
AS
SELECT
    m.*,
    MJCredentialType_UserCredentialTypeID."Name" AS "UserCredentialType",
    MJCredentialType_OrgCredentialTypeID."Name" AS "OrgCredentialType",
    MJCredential_OrgCredentialID."Name" AS "OrgCredential"
FROM
    __mj."MeetingProvider" AS m
LEFT OUTER JOIN
    __mj."CredentialType" AS MJCredentialType_UserCredentialTypeID
  ON
    m."UserCredentialTypeID" = MJCredentialType_UserCredentialTypeID."ID"
LEFT OUTER JOIN
    __mj."CredentialType" AS MJCredentialType_OrgCredentialTypeID
  ON
    m."OrgCredentialTypeID" = MJCredentialType_OrgCredentialTypeID."ID"
LEFT OUTER JOIN
    __mj."Credential" AS MJCredential_OrgCredentialID
  ON
    m."OrgCredentialID" = MJCredential_OrgCredentialID."ID";

GRANT SELECT ON __mj."vwMeetingProviders" TO "cdp_UI", "cdp_Developer", "cdp_Integration";

/* Base View SQL for MJ: User Connected Accounts */
CREATE OR REPLACE VIEW __mj."vwUserConnectedAccounts"
AS
SELECT
    u.*,
    MJUser_UserID."Name" AS "User"
FROM
    __mj."UserConnectedAccount" AS u
LEFT OUTER JOIN
    __mj."User" AS MJUser_UserID
  ON
    u."UserID" = MJUser_UserID."ID";

GRANT SELECT ON __mj."vwUserConnectedAccounts" TO "cdp_UI", "cdp_Developer", "cdp_Integration";

/* Base View SQL for MJ: User Connected Account Tokens */
CREATE OR REPLACE VIEW __mj."vwUserConnectedAccountTokens"
AS
SELECT
    u.*
FROM
    __mj."UserConnectedAccountToken" AS u;

GRANT SELECT ON __mj."vwUserConnectedAccountTokens" TO "cdp_UI", "cdp_Developer", "cdp_Integration";

/* spCreate SQL for MJ: Meeting Providers */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Providers
-- Item: spCreateMeetingProvider
-- Generated at: 2026-12-04T21:23:23.818Z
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
    p_isactive BOOLEAN DEFAULT NULL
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
                "IsActive"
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
                COALESCE(p_isactive, TRUE)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwMeetingProviders"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeetingProvider" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeetingProvider" TO "cdp_Integration";

/* spCreate Permissions for MJ: Meeting Providers */
GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeetingProvider" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeetingProvider" TO "cdp_Integration";

/* spUpdate SQL for MJ: Meeting Providers */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Providers
-- Item: spUpdateMeetingProvider
-- Generated at: 2026-12-04T21:23:23.818Z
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
    p_isactive BOOLEAN DEFAULT NULL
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
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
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
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingProvider" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingProvider" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingProvider table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_meeting_provider"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_meeting_provider" ON "__mj"."MeetingProvider";

CREATE TRIGGER "trg_update_meeting_provider"
BEFORE UPDATE ON "__mj"."MeetingProvider"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_meeting_provider"();

/* spUpdate Permissions for MJ: Meeting Providers */
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingProvider" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingProvider" TO "cdp_Integration";

/* spDelete SQL for MJ: Meeting Providers */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Providers
-- Item: spDeleteMeetingProvider
-- Generated at: 2026-12-04T21:23:23.820Z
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
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingProvider" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingProvider" TO "cdp_Integration";

/* spDelete Permissions for MJ: Meeting Providers */
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingProvider" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingProvider" TO "cdp_Integration";


/* spCreate SQL for MJ: User Connected Accounts */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Accounts
-- Item: spCreateUserConnectedAccount
-- Generated at: 2026-12-04T21:23:24.268Z
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR UserConnectedAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateUserConnectedAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateUserConnectedAccount"(
    p_id UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_provider varchar(50) DEFAULT NULL,
    p_externalaccountid_clear boolean DEFAULT false,
    p_externalaccountid varchar(255) DEFAULT NULL,
    p_externalemail_clear boolean DEFAULT false,
    p_externalemail varchar(320) DEFAULT NULL,
    p_displayname_clear boolean DEFAULT false,
    p_displayname varchar(255) DEFAULT NULL,
    p_tenantid_clear boolean DEFAULT false,
    p_tenantid varchar(255) DEFAULT NULL,
    p_grantedscopes_clear boolean DEFAULT false,
    p_grantedscopes TEXT DEFAULT NULL,
    p_status varchar(30) DEFAULT NULL,
    p_connectedat TIMESTAMPTZ DEFAULT NULL,
    p_lastrefreshedat_clear boolean DEFAULT false,
    p_lastrefreshedat TIMESTAMPTZ DEFAULT NULL,
    p_expiresat_clear boolean DEFAULT false,
    p_expiresat TIMESTAMPTZ DEFAULT NULL,
    p_lasterror_clear boolean DEFAULT false,
    p_lasterror TEXT DEFAULT NULL,
    p_disconnectedat_clear boolean DEFAULT false,
    p_disconnectedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserConnectedAccounts" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."UserConnectedAccount"
        (
            "ID",
            "UserID",
                "Provider",
                "ExternalAccountID",
                "ExternalEmail",
                "DisplayName",
                "TenantID",
                "GrantedScopes",
                "Status",
                "ConnectedAt",
                "LastRefreshedAt",
                "ExpiresAt",
                "LastError",
                "DisconnectedAt"
        )
    VALUES
        (
            v_new_id,
            p_userid,
                p_provider,
                CASE WHEN p_externalaccountid_clear = true THEN NULL ELSE COALESCE(p_externalaccountid, NULL) END,
                CASE WHEN p_externalemail_clear = true THEN NULL ELSE COALESCE(p_externalemail, NULL) END,
                CASE WHEN p_displayname_clear = true THEN NULL ELSE COALESCE(p_displayname, NULL) END,
                CASE WHEN p_tenantid_clear = true THEN NULL ELSE COALESCE(p_tenantid, NULL) END,
                CASE WHEN p_grantedscopes_clear = true THEN NULL ELSE COALESCE(p_grantedscopes, NULL) END,
                COALESCE(p_status, 'Connected'),
                COALESCE(p_connectedat, NOW() AT TIME ZONE 'UTC'),
                CASE WHEN p_lastrefreshedat_clear = true THEN NULL ELSE COALESCE(p_lastrefreshedat, NULL) END,
                CASE WHEN p_expiresat_clear = true THEN NULL ELSE COALESCE(p_expiresat, NULL) END,
                CASE WHEN p_lasterror_clear = true THEN NULL ELSE COALESCE(p_lasterror, NULL) END,
                CASE WHEN p_disconnectedat_clear = true THEN NULL ELSE COALESCE(p_disconnectedat, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwUserConnectedAccounts"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccount" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccount" TO "cdp_Integration";

/* spCreate Permissions for MJ: User Connected Accounts */
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccount" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccount" TO "cdp_Integration";

/* spUpdate SQL for MJ: User Connected Accounts */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Accounts
-- Item: spUpdateUserConnectedAccount
-- Generated at: 2026-12-04T21:23:24.268Z
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR UserConnectedAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateUserConnectedAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateUserConnectedAccount"(
    p_id UUID,
    p_userid UUID DEFAULT NULL,
    p_provider varchar(50) DEFAULT NULL,
    p_externalaccountid_clear boolean DEFAULT false,
    p_externalaccountid varchar(255) DEFAULT NULL,
    p_externalemail_clear boolean DEFAULT false,
    p_externalemail varchar(320) DEFAULT NULL,
    p_displayname_clear boolean DEFAULT false,
    p_displayname varchar(255) DEFAULT NULL,
    p_tenantid_clear boolean DEFAULT false,
    p_tenantid varchar(255) DEFAULT NULL,
    p_grantedscopes_clear boolean DEFAULT false,
    p_grantedscopes TEXT DEFAULT NULL,
    p_status varchar(30) DEFAULT NULL,
    p_connectedat TIMESTAMPTZ DEFAULT NULL,
    p_lastrefreshedat_clear boolean DEFAULT false,
    p_lastrefreshedat TIMESTAMPTZ DEFAULT NULL,
    p_expiresat_clear boolean DEFAULT false,
    p_expiresat TIMESTAMPTZ DEFAULT NULL,
    p_lasterror_clear boolean DEFAULT false,
    p_lasterror TEXT DEFAULT NULL,
    p_disconnectedat_clear boolean DEFAULT false,
    p_disconnectedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserConnectedAccounts" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."UserConnectedAccount"
    SET
        "UserID" = COALESCE(p_userid, "UserID"),
        "Provider" = COALESCE(p_provider, "Provider"),
        "ExternalAccountID" = CASE WHEN p_externalaccountid_clear = true THEN NULL ELSE COALESCE(p_externalaccountid, "ExternalAccountID") END,
        "ExternalEmail" = CASE WHEN p_externalemail_clear = true THEN NULL ELSE COALESCE(p_externalemail, "ExternalEmail") END,
        "DisplayName" = CASE WHEN p_displayname_clear = true THEN NULL ELSE COALESCE(p_displayname, "DisplayName") END,
        "TenantID" = CASE WHEN p_tenantid_clear = true THEN NULL ELSE COALESCE(p_tenantid, "TenantID") END,
        "GrantedScopes" = CASE WHEN p_grantedscopes_clear = true THEN NULL ELSE COALESCE(p_grantedscopes, "GrantedScopes") END,
        "Status" = COALESCE(p_status, "Status"),
        "ConnectedAt" = COALESCE(p_connectedat, "ConnectedAt"),
        "LastRefreshedAt" = CASE WHEN p_lastrefreshedat_clear = true THEN NULL ELSE COALESCE(p_lastrefreshedat, "LastRefreshedAt") END,
        "ExpiresAt" = CASE WHEN p_expiresat_clear = true THEN NULL ELSE COALESCE(p_expiresat, "ExpiresAt") END,
        "LastError" = CASE WHEN p_lasterror_clear = true THEN NULL ELSE COALESCE(p_lasterror, "LastError") END,
        "DisconnectedAt" = CASE WHEN p_disconnectedat_clear = true THEN NULL ELSE COALESCE(p_disconnectedat, "DisconnectedAt") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwUserConnectedAccounts"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccount" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccount" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserConnectedAccount table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_user_connected_account"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_user_connected_account" ON "__mj"."UserConnectedAccount";

CREATE TRIGGER "trg_update_user_connected_account"
BEFORE UPDATE ON "__mj"."UserConnectedAccount"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_user_connected_account"();

/* spUpdate Permissions for MJ: User Connected Accounts */
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccount" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccount" TO "cdp_Integration";

/* spDelete SQL for MJ: User Connected Accounts */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Accounts
-- Item: spDeleteUserConnectedAccount
-- Generated at: 2026-12-04T21:23:24.269Z
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR UserConnectedAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteUserConnectedAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteUserConnectedAccount"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."UserConnectedAccount"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccount" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccount" TO "cdp_Integration";

/* spDelete Permissions for MJ: User Connected Accounts */
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccount" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccount" TO "cdp_Integration";


/* spCreate SQL for MJ: User Connected Account Tokens */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Tokens
-- Item: spCreateUserConnectedAccountToken
-- Generated at: 2026-12-04T21:23:24.473Z
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR UserConnectedAccountToken
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateUserConnectedAccountToken'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateUserConnectedAccountToken"(
    p_id UUID DEFAULT NULL,
    p_userconnectedaccountid UUID DEFAULT NULL,
    p_encryptedtokenjson TEXT DEFAULT NULL,
    p_tokentype varchar(50) DEFAULT NULL,
    p_refreshcount int DEFAULT NULL,
    p_lastrefreshedat_clear boolean DEFAULT false,
    p_lastrefreshedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserConnectedAccountTokens" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."UserConnectedAccountToken"
        (
            "ID",
            "UserConnectedAccountID",
                "EncryptedTokenJSON",
                "TokenType",
                "RefreshCount",
                "LastRefreshedAt"
        )
    VALUES
        (
            v_new_id,
            p_userconnectedaccountid,
                p_encryptedtokenjson,
                COALESCE(p_tokentype, 'Bearer'),
                COALESCE(p_refreshcount, 0),
                CASE WHEN p_lastrefreshedat_clear = true THEN NULL ELSE COALESCE(p_lastrefreshedat, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwUserConnectedAccountTokens"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccountToken" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccountToken" TO "cdp_Integration";

/* spCreate Permissions for MJ: User Connected Account Tokens */
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccountToken" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccountToken" TO "cdp_Integration";

/* spUpdate SQL for MJ: User Connected Account Tokens */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Tokens
-- Item: spUpdateUserConnectedAccountToken
-- Generated at: 2026-12-04T21:23:24.473Z
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR UserConnectedAccountToken
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateUserConnectedAccountToken'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateUserConnectedAccountToken"(
    p_id UUID,
    p_userconnectedaccountid UUID DEFAULT NULL,
    p_encryptedtokenjson TEXT DEFAULT NULL,
    p_tokentype varchar(50) DEFAULT NULL,
    p_refreshcount int DEFAULT NULL,
    p_lastrefreshedat_clear boolean DEFAULT false,
    p_lastrefreshedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserConnectedAccountTokens" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."UserConnectedAccountToken"
    SET
        "UserConnectedAccountID" = COALESCE(p_userconnectedaccountid, "UserConnectedAccountID"),
        "EncryptedTokenJSON" = COALESCE(p_encryptedtokenjson, "EncryptedTokenJSON"),
        "TokenType" = COALESCE(p_tokentype, "TokenType"),
        "RefreshCount" = COALESCE(p_refreshcount, "RefreshCount"),
        "LastRefreshedAt" = CASE WHEN p_lastrefreshedat_clear = true THEN NULL ELSE COALESCE(p_lastrefreshedat, "LastRefreshedAt") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwUserConnectedAccountTokens"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccountToken" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccountToken" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserConnectedAccountToken table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_user_connected_account_token"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_user_connected_account_token" ON "__mj"."UserConnectedAccountToken";

CREATE TRIGGER "trg_update_user_connected_account_token"
BEFORE UPDATE ON "__mj"."UserConnectedAccountToken"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_user_connected_account_token"();

/* spUpdate Permissions for MJ: User Connected Account Tokens */
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccountToken" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccountToken" TO "cdp_Integration";

/* spDelete SQL for MJ: User Connected Account Tokens */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Tokens
-- Item: spDeleteUserConnectedAccountToken
-- Generated at: 2026-12-04T21:23:24.474Z
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR UserConnectedAccountToken
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteUserConnectedAccountToken'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteUserConnectedAccountToken"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."UserConnectedAccountToken"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccountToken" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccountToken" TO "cdp_Integration";

/* spDelete Permissions for MJ: User Connected Account Tokens */
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccountToken" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccountToken" TO "cdp_Integration";


/* Base View SQL for MJ: Transcripts */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Transcripts
-- Item: vwTranscripts
-- Generated at: 2026-12-04T21:23:24.835Z
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Transcripts
-----               SCHEMA:      __mj
-----               BASE TABLE:  Transcript
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwTranscripts"
AS
SELECT
    t.*,
    MJUser_OwnerUserID."Name" AS "OwnerUser",
    MJEntity_HostEntityID."Name" AS "HostEntity",
    MJMeetingProvider_MeetingProviderID."Name" AS "MeetingProvider"
FROM
    "__mj"."Transcript" AS t
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "t"."OwnerUserID" = MJUser_OwnerUserID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_HostEntityID
  ON
    "t"."HostEntityID" = MJEntity_HostEntityID."ID"
LEFT OUTER JOIN
    "__mj"."MeetingProvider" AS MJMeetingProvider_MeetingProviderID
  ON
    "t"."MeetingProviderID" = MJMeetingProvider_MeetingProviderID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwTranscripts'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwTranscripts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwTranscripts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwTranscripts');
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
        AND tc.relname = 'vwTranscripts'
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
                           AND tc.relname = 'vwTranscripts'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwTranscripts" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwTranscripts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwTranscripts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwTranscripts');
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
GRANT SELECT ON "__mj"."vwTranscripts" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwTranscripts" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwTranscripts" TO "cdp_Integration";

/* Base View Permissions SQL for MJ: Transcripts */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Transcripts
-- Item: Permissions for vwTranscripts
-- Generated at: 2026-12-04T21:23:24.835Z
-- ============================================================
GRANT SELECT ON "__mj"."vwTranscripts" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwTranscripts" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwTranscripts" TO "cdp_Integration";

/* spCreate SQL for MJ: Transcripts */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Transcripts
-- Item: spCreateTranscript
-- Generated at: 2026-12-04T21:23:24.835Z
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Transcript
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateTranscript'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateTranscript"(
    p_id UUID DEFAULT NULL,
    p_title_clear boolean DEFAULT false,
    p_title varchar(255) DEFAULT NULL,
    p_sourcekind varchar(40) DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_visibilityscope varchar(30) DEFAULT NULL,
    p_hostentityid_clear boolean DEFAULT false,
    p_hostentityid UUID DEFAULT NULL,
    p_hostrecordid_clear boolean DEFAULT false,
    p_hostrecordid varchar(450) DEFAULT NULL,
    p_languagecode_clear boolean DEFAULT false,
    p_languagecode varchar(20) DEFAULT NULL,
    p_durationms_clear boolean DEFAULT false,
    p_durationms int DEFAULT NULL,
    p_segmentcount int DEFAULT NULL,
    p_wordcount int DEFAULT NULL,
    p_status varchar(30) DEFAULT NULL,
    p_activetranscriptionrunid_clear boolean DEFAULT false,
    p_activetranscriptionrunid UUID DEFAULT NULL,
    p_metadatajson_clear boolean DEFAULT false,
    p_metadatajson TEXT DEFAULT NULL,
    p_meetingproviderid_clear boolean DEFAULT false,
    p_meetingproviderid UUID DEFAULT NULL,
    p_externaltranscriptkey_clear boolean DEFAULT false,
    p_externaltranscriptkey varchar(500) DEFAULT NULL
) RETURNS SETOF "__mj"."vwTranscripts" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."Transcript"
        (
            "ID",
            "Title",
                "SourceKind",
                "OwnerUserID",
                "VisibilityScope",
                "HostEntityID",
                "HostRecordID",
                "LanguageCode",
                "DurationMs",
                "SegmentCount",
                "WordCount",
                "Status",
                "ActiveTranscriptionRunID",
                "MetadataJSON",
                "MeetingProviderID",
                "ExternalTranscriptKey"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_title_clear = true THEN NULL ELSE COALESCE(p_title, NULL) END,
                COALESCE(p_sourcekind, 'Notetaker'),
                p_owneruserid,
                COALESCE(p_visibilityscope, 'Private'),
                CASE WHEN p_hostentityid_clear = true THEN NULL ELSE COALESCE(p_hostentityid, NULL) END,
                CASE WHEN p_hostrecordid_clear = true THEN NULL ELSE COALESCE(p_hostrecordid, NULL) END,
                CASE WHEN p_languagecode_clear = true THEN NULL ELSE COALESCE(p_languagecode, NULL) END,
                CASE WHEN p_durationms_clear = true THEN NULL ELSE COALESCE(p_durationms, NULL) END,
                COALESCE(p_segmentcount, 0),
                COALESCE(p_wordcount, 0),
                COALESCE(p_status, 'Pending'),
                CASE WHEN p_activetranscriptionrunid_clear = true THEN NULL ELSE COALESCE(p_activetranscriptionrunid, NULL) END,
                CASE WHEN p_metadatajson_clear = true THEN NULL ELSE COALESCE(p_metadatajson, NULL) END,
                CASE WHEN p_meetingproviderid_clear = true THEN NULL ELSE COALESCE(p_meetingproviderid, NULL) END,
                CASE WHEN p_externaltranscriptkey_clear = true THEN NULL ELSE COALESCE(p_externaltranscriptkey, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwTranscripts"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateTranscript" TO "cdp_UI";

/* spCreate Permissions for MJ: Transcripts */
GRANT EXECUTE ON FUNCTION "__mj"."spCreateTranscript" TO "cdp_UI";

/* spUpdate SQL for MJ: Transcripts */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Transcripts
-- Item: spUpdateTranscript
-- Generated at: 2026-12-04T21:23:24.835Z
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Transcript
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateTranscript'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateTranscript"(
    p_id UUID,
    p_title_clear boolean DEFAULT false,
    p_title varchar(255) DEFAULT NULL,
    p_sourcekind varchar(40) DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_visibilityscope varchar(30) DEFAULT NULL,
    p_hostentityid_clear boolean DEFAULT false,
    p_hostentityid UUID DEFAULT NULL,
    p_hostrecordid_clear boolean DEFAULT false,
    p_hostrecordid varchar(450) DEFAULT NULL,
    p_languagecode_clear boolean DEFAULT false,
    p_languagecode varchar(20) DEFAULT NULL,
    p_durationms_clear boolean DEFAULT false,
    p_durationms int DEFAULT NULL,
    p_segmentcount int DEFAULT NULL,
    p_wordcount int DEFAULT NULL,
    p_status varchar(30) DEFAULT NULL,
    p_activetranscriptionrunid_clear boolean DEFAULT false,
    p_activetranscriptionrunid UUID DEFAULT NULL,
    p_metadatajson_clear boolean DEFAULT false,
    p_metadatajson TEXT DEFAULT NULL,
    p_meetingproviderid_clear boolean DEFAULT false,
    p_meetingproviderid UUID DEFAULT NULL,
    p_externaltranscriptkey_clear boolean DEFAULT false,
    p_externaltranscriptkey varchar(500) DEFAULT NULL
) RETURNS SETOF "__mj"."vwTranscripts" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."Transcript"
    SET
        "Title" = CASE WHEN p_title_clear = true THEN NULL ELSE COALESCE(p_title, "Title") END,
        "SourceKind" = COALESCE(p_sourcekind, "SourceKind"),
        "OwnerUserID" = COALESCE(p_owneruserid, "OwnerUserID"),
        "VisibilityScope" = COALESCE(p_visibilityscope, "VisibilityScope"),
        "HostEntityID" = CASE WHEN p_hostentityid_clear = true THEN NULL ELSE COALESCE(p_hostentityid, "HostEntityID") END,
        "HostRecordID" = CASE WHEN p_hostrecordid_clear = true THEN NULL ELSE COALESCE(p_hostrecordid, "HostRecordID") END,
        "LanguageCode" = CASE WHEN p_languagecode_clear = true THEN NULL ELSE COALESCE(p_languagecode, "LanguageCode") END,
        "DurationMs" = CASE WHEN p_durationms_clear = true THEN NULL ELSE COALESCE(p_durationms, "DurationMs") END,
        "SegmentCount" = COALESCE(p_segmentcount, "SegmentCount"),
        "WordCount" = COALESCE(p_wordcount, "WordCount"),
        "Status" = COALESCE(p_status, "Status"),
        "ActiveTranscriptionRunID" = CASE WHEN p_activetranscriptionrunid_clear = true THEN NULL ELSE COALESCE(p_activetranscriptionrunid, "ActiveTranscriptionRunID") END,
        "MetadataJSON" = CASE WHEN p_metadatajson_clear = true THEN NULL ELSE COALESCE(p_metadatajson, "MetadataJSON") END,
        "MeetingProviderID" = CASE WHEN p_meetingproviderid_clear = true THEN NULL ELSE COALESCE(p_meetingproviderid, "MeetingProviderID") END,
        "ExternalTranscriptKey" = CASE WHEN p_externaltranscriptkey_clear = true THEN NULL ELSE COALESCE(p_externaltranscriptkey, "ExternalTranscriptKey") END,
        "__mj_UpdatedAt" = (NOW() AT TIME ZONE 'UTC')
    WHERE
        "ID" = p_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwTranscripts"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateTranscript" TO "cdp_UI";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Transcript table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_transcript"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_transcript" ON "__mj"."Transcript";

CREATE TRIGGER "trg_update_transcript"
BEFORE UPDATE ON "__mj"."Transcript"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_transcript"();

/* spUpdate Permissions for MJ: Transcripts */
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateTranscript" TO "cdp_UI";

/* spDelete SQL for MJ: Transcripts */
-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Transcripts
-- Item: spDeleteTranscript
-- Generated at: 2026-12-04T21:23:24.835Z
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Transcript
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteTranscript'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteTranscript"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."Transcript"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteTranscript" TO "cdp_UI";

/* spDelete Permissions for MJ: Transcripts */
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteTranscript" TO "cdp_UI";


/* Normalize MJ: Transcripts EntityField sequence to match physical view column order */
DO $$
DECLARE
    v_transcript_entity_id UUID;
BEGIN
    SELECT "ID" INTO v_transcript_entity_id FROM __mj."Entity" WHERE "Name" = 'MJ: Transcripts';
    IF v_transcript_entity_id IS NOT NULL THEN
        UPDATE __mj."EntityField"
        SET "Sequence" = "Sequence" + 10000
        WHERE "EntityID" = v_transcript_entity_id
          AND "Name" IN ('MeetingProviderID', 'ExternalTranscriptKey', 'OwnerUser', 'HostEntity', 'MeetingProvider');

        UPDATE __mj."EntityField" SET "Sequence" = 17 WHERE "EntityID" = v_transcript_entity_id AND "Name" = 'MeetingProviderID';
        UPDATE __mj."EntityField" SET "Sequence" = 18 WHERE "EntityID" = v_transcript_entity_id AND "Name" = 'ExternalTranscriptKey';
        UPDATE __mj."EntityField" SET "Sequence" = 19 WHERE "EntityID" = v_transcript_entity_id AND "Name" = 'OwnerUser';
        UPDATE __mj."EntityField" SET "Sequence" = 20 WHERE "EntityID" = v_transcript_entity_id AND "Name" = 'HostEntity';
        UPDATE __mj."EntityField" SET "Sequence" = 21 WHERE "EntityID" = v_transcript_entity_id AND "Name" = 'MeetingProvider';
    END IF;
END $$;

-- ============================================================================
-- Post-CodeGen Security Lockdown (Zero Non-System Token Vault Grants &
-- Immediate Pre-Sync Hardening for UserConnectedAccount / Token / MeetingProvider)
-- ============================================================================

-- 1. Revoke all non-System database privileges on UserConnectedAccountToken objects
REVOKE SELECT ON __mj."vwUserConnectedAccountTokens" FROM "cdp_UI", "cdp_Developer", "cdp_Integration";
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname IN (
              'spCreateUserConnectedAccountToken',
              'spUpdateUserConnectedAccountToken',
              'spDeleteUserConnectedAccountToken'
          )
    LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration", PUBLIC', r.sig);
    END LOOP;
END $$;

-- 2. Revoke Developer/Integration database privileges on owner-only UserConnectedAccount objects
REVOKE SELECT ON __mj."vwUserConnectedAccounts" FROM "cdp_Developer", "cdp_Integration";
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname IN (
              'spCreateUserConnectedAccount',
              'spUpdateUserConnectedAccount',
              'spDeleteUserConnectedAccount'
          )
    LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM "cdp_Developer", "cdp_Integration", PUBLIC', r.sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO "cdp_UI"', r.sig);
    END LOOP;
END $$;

-- 3. Lock down MJ: User Connected Account Tokens entity, field encryption, and parent relationship
UPDATE __mj."Entity"
SET "IncludeInAPI" = TRUE,
    "AllowAllRowsAPI" = FALSE,
    "AllowCreateAPI" = FALSE,
    "AllowUpdateAPI" = FALSE,
    "AllowDeleteAPI" = FALSE,
    "AllowUserSearchAPI" = FALSE,
    "AllowCaching" = FALSE,
    "TrustServerCacheCompletely" = FALSE,
    "TrackRecordChanges" = FALSE
WHERE "ID" = '8ef0dde3-1b26-4be7-8b63-8819f5df9fad';

UPDATE __mj."EntityField"
SET "Encrypt" = TRUE,
    "EncryptionKeyID" = (SELECT "ID" FROM __mj."EncryptionKey" WHERE "Name" = 'Base Encryption Key' LIMIT 1),
    "AllowDecryptInAPI" = FALSE,
    "SendEncryptedValue" = FALSE
WHERE "EntityID" = '8ef0dde3-1b26-4be7-8b63-8819f5df9fad'
  AND "Name" = 'EncryptedTokenJSON';

UPDATE __mj."EntityRelationship"
SET "DisplayInForm" = FALSE,
    "BundleInAPI" = FALSE
WHERE "EntityID" = 'b37e9516-3933-4b91-899b-9b192f025c71'
  AND "RelatedEntityID" = '8ef0dde3-1b26-4be7-8b63-8819f5df9fad'
  AND "RelatedEntityJoinField" = 'UserConnectedAccountID';

-- 4. Seed owner-only RLS filter for MJ: User Connected Accounts (matches metadata/row-level-security-filters/)
INSERT INTO __mj."RowLevelSecurityFilter" ("ID", "Name", "Description", "FilterText", "PlatformVariants")
SELECT
    '91f4d2c8-3a67-4e51-b8d2-6e4c1a9f7031',
    'UI: User Connected Accounts - Owner Rows',
    'Restricts UserConnectedAccount rows strictly to the owning user.',
    '[UserID] = ''{{UserID}}''',
    '{"FilterText":{"postgresql":"\"UserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM __mj."RowLevelSecurityFilter"
    WHERE "ID" = '91f4d2c8-3a67-4e51-b8d2-6e4c1a9f7031' OR "Name" = 'UI: User Connected Accounts - Owner Rows'
);

-- 5. Lock down EntityPermission rows immediately (zero non-System grants on token vault, owner-only RLS on connected accounts)
UPDATE __mj."EntityPermission" ep
SET "CanRead" = FALSE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE
FROM __mj."Role" r
WHERE ep."RoleID" = r."ID"
  AND ep."EntityID" = '8ef0dde3-1b26-4be7-8b63-8819f5df9fad'
  AND r."Name" IN ('UI', 'Developer', 'Integration');

UPDATE __mj."EntityPermission" ep
SET "CanRead" = FALSE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE
FROM __mj."Role" r
WHERE ep."RoleID" = r."ID"
  AND ep."EntityID" = 'b37e9516-3933-4b91-899b-9b192f025c71'
  AND r."Name" IN ('Developer', 'Integration');

UPDATE __mj."EntityPermission" ep
SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = TRUE,
    "ReadRLSFilterID" = '91f4d2c8-3a67-4e51-b8d2-6e4c1a9f7031',
    "CreateRLSFilterID" = '91f4d2c8-3a67-4e51-b8d2-6e4c1a9f7031',
    "UpdateRLSFilterID" = '91f4d2c8-3a67-4e51-b8d2-6e4c1a9f7031',
    "DeleteRLSFilterID" = '91f4d2c8-3a67-4e51-b8d2-6e4c1a9f7031'
FROM __mj."Role" r
WHERE ep."RoleID" = r."ID"
  AND ep."EntityID" = 'b37e9516-3933-4b91-899b-9b192f025c71'
  AND r."Name" = 'UI';

UPDATE __mj."EntityPermission" ep
SET "CanRead" = TRUE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE
FROM __mj."Role" r
WHERE ep."RoleID" = r."ID"
  AND ep."EntityID" = '73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9'
  AND r."Name" IN ('UI', 'Integration');

UPDATE __mj."EntityPermission" ep
SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = FALSE
FROM __mj."Role" r
WHERE ep."RoleID" = r."ID"
  AND ep."EntityID" = '73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9'
  AND r."Name" = 'Developer';

-- Ensure System role has full CRUD on all three entities
INSERT INTO __mj."EntityPermission" ("ID", "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete")
SELECT '5a1d7e23-4b89-4f01-9c2e-6a7b8d109e01', '73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9', r."ID", 'Allow', TRUE, TRUE, TRUE, TRUE
FROM __mj."Role" r
WHERE r."Name" = 'System'
  AND NOT EXISTS (
      SELECT 1 FROM __mj."EntityPermission" ep
      WHERE ep."EntityID" = '73d6f8fb-f3b6-4894-b0ab-3a68f0864ef9' AND ep."RoleID" = r."ID" AND ep."Type" = 'Allow'
  );

INSERT INTO __mj."EntityPermission" ("ID", "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete")
SELECT '6b2e8f34-5c9a-4e12-ad3f-7b8c9e21af02', 'b37e9516-3933-4b91-899b-9b192f025c71', r."ID", 'Allow', TRUE, TRUE, TRUE, TRUE
FROM __mj."Role" r
WHERE r."Name" = 'System'
  AND NOT EXISTS (
      SELECT 1 FROM __mj."EntityPermission" ep
      WHERE ep."EntityID" = 'b37e9516-3933-4b91-899b-9b192f025c71' AND ep."RoleID" = r."ID" AND ep."Type" = 'Allow'
  );

INSERT INTO __mj."EntityPermission" ("ID", "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete")
SELECT '7c3f9045-6dab-4d23-be4a-8c9daf32b003', '8ef0dde3-1b26-4be7-8b63-8819f5df9fad', r."ID", 'Allow', TRUE, TRUE, TRUE, TRUE
FROM __mj."Role" r
WHERE r."Name" = 'System'
  AND NOT EXISTS (
      SELECT 1 FROM __mj."EntityPermission" ep
      WHERE ep."EntityID" = '8ef0dde3-1b26-4be7-8b63-8819f5df9fad' AND ep."RoleID" = r."ID" AND ep."Type" = 'Allow'
  );
