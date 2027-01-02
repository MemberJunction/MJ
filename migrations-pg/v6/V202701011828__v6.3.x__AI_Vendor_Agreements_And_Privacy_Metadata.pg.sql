-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202701011828__v6.3.x__AI_Vendor_Agreements_And_Privacy_Metadata.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ===================================================================================== */
/* AI Vendor Agreements, Dated Privacy Terms, Credential Agreement Links, and */
/* AI Privacy Requirements */
/* Introduces four new core tables (each with a typed JSONType Configuration column): */
/*   1. [${flyway:defaultSchema}].[AIVendorAgreement]            (MJ: AI Vendor Agreements) */
/*   2. [${flyway:defaultSchema}].[AIVendorAgreementTerm]        (MJ: AI Vendor Agreement Terms) */
/*   3. [${flyway:defaultSchema}].[AIVendorAgreementCredential]  (MJ: AI Vendor Agreement Credentials) */
/*   4. [${flyway:defaultSchema}].[AIPrivacyRequirement]         (MJ: AI Privacy Requirements) */
/* Alters five existing tables (100% additive; zero behavior change until a requirement is set): */
/*   - AIModelVendor:    HostingType */
/*   - AIConfiguration:  DefaultPrivacyRequirementID */
/*   - AIAgent:          PrivacyRequirementID */
/*   - AIPrompt:         PrivacyRequirementID */
/*   - AIPromptRun:      CredentialID, PrivacyRequirementID, VendorAgreementTermID, */
/*                       DeveloperAgreementTermID, PrivacyEvaluationJSON */
/* NOTE: __mj_CreatedAt, __mj_UpdatedAt, update triggers, FK indexes, base views, and */
/* CRUD sprocs are NOT hand-authored here; CodeGen generates them automatically. */
/* ===================================================================================== */
/* ------------------------------------------------------------------------------------- */
/* 1. AIVendorAgreement (MJ: AI Vendor Agreements) */
/* ------------------------------------------------------------------------------------- */
CREATE TABLE __mj."AIVendorAgreement" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "VendorID" UUID NOT NULL,
  "Name" VARCHAR(255) NOT NULL,
  "Description" TEXT NULL,
  "AgreementType" VARCHAR(20) NOT NULL DEFAULT (
    'Standard'
  ),
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Draft'
  ),
  "DocumentURL" VARCHAR(1000) NULL,
  "EffectiveFrom" TIMESTAMPTZ NULL,
  "EffectiveTo" TIMESTAMPTZ NULL,
  "Configuration" TEXT NULL,
  CONSTRAINT "PK_AIVendorAgreement" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_AIVendorAgreement_Vendor" FOREIGN KEY ("VendorID") REFERENCES __mj."AIVendor" (
    "ID"
  ),
  CONSTRAINT "CK_AIVendorAgreement_AgreementType" CHECK ("AgreementType" IN ('Standard', 'Custom')),
  CONSTRAINT "CK_AIVendorAgreement_Status" CHECK ("Status" IN ('Draft', 'Active', 'Ended')),
  CONSTRAINT "CK_AIVendorAgreement_EffectiveDates" CHECK ("EffectiveTo" IS NULL
  OR "EffectiveFrom" IS NULL
  OR "EffectiveTo" > "EffectiveFrom")
);

/* Enforce at most one Active Standard agreement per vendor */
CREATE UNIQUE INDEX "UX_AIVendorAgreement_ActiveStandardPerVendor" ON __mj."AIVendorAgreement"("VendorID") NULLS NOT DISTINCT
WHERE
  "AgreementType" = 'Standard' AND "Status" = 'Active';

/* ------------------------------------------------------------------------------------- */
/* 2. AIVendorAgreementTerm (MJ: AI Vendor Agreement Terms) */
/* ------------------------------------------------------------------------------------- */
CREATE TABLE __mj."AIVendorAgreementTerm" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "AgreementID" UUID NOT NULL,
  "ModelID" UUID NULL,
  "AppliesOnAllPlatforms" BOOLEAN NOT NULL DEFAULT FALSE,
  "MaxRetentionDays" INT NULL,
  "CacheStorage" VARCHAR(30) NULL,
  "TrainsOnData" BOOLEAN NULL,
  "HumanReview" VARCHAR(30) NULL,
  "ClaimsContentRights" BOOLEAN NULL,
  "EffectiveFrom" TIMESTAMPTZ NOT NULL,
  "EffectiveTo" TIMESTAMPTZ NULL,
  "SourceURL" VARCHAR(1000) NULL,
  "LastVerifiedAt" TIMESTAMPTZ NULL,
  "VerifiedByUserID" UUID NULL,
  "Notes" TEXT NULL,
  "Configuration" TEXT NULL,
  CONSTRAINT "PK_AIVendorAgreementTerm" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_AIVendorAgreementTerm_Agreement" FOREIGN KEY ("AgreementID") REFERENCES __mj."AIVendorAgreement" (
    "ID"
  ),
  CONSTRAINT "FK_AIVendorAgreementTerm_Model" FOREIGN KEY ("ModelID") REFERENCES __mj."AIModel" (
    "ID"
  ),
  CONSTRAINT "FK_AIVendorAgreementTerm_VerifiedByUser" FOREIGN KEY ("VerifiedByUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "CK_AIVendorAgreementTerm_MaxRetentionDays" CHECK ("MaxRetentionDays" >= 0),
  CONSTRAINT "CK_AIVendorAgreementTerm_CacheStorage" CHECK ("CacheStorage" IN ('None', 'Memory Only', 'Persisted')),
  CONSTRAINT "CK_AIVendorAgreementTerm_HumanReview" CHECK ("HumanReview" IN ('Never', 'When Flagged', 'Allowed')),
  CONSTRAINT "CK_AIVendorAgreementTerm_EffectiveDates" CHECK ("EffectiveTo" IS NULL OR "EffectiveTo" > "EffectiveFrom"),
  CONSTRAINT "CK_AIVendorAgreementTerm_AllPlatformsRequiresModel" CHECK ("AppliesOnAllPlatforms" = FALSE OR NOT "ModelID" IS NULL)
);

/* Enforce at most one open-ended (current) general term row per agreement (SQL Server + PG16 parity) */
CREATE UNIQUE INDEX "UX_AIVendorAgreementTerm_CurrentGeneral" ON __mj."AIVendorAgreementTerm"("AgreementID") NULLS NOT DISTINCT
WHERE
  "ModelID" IS NULL AND "EffectiveTo" IS NULL;

/* Enforce at most one open-ended (current) model-exception term row per (agreement, model) */
CREATE UNIQUE INDEX "UX_AIVendorAgreementTerm_CurrentModel" ON __mj."AIVendorAgreementTerm"("AgreementID", "ModelID") NULLS NOT DISTINCT
WHERE
  NOT "ModelID" IS NULL AND "EffectiveTo" IS NULL;

/* ------------------------------------------------------------------------------------- */
/* 3. AIVendorAgreementCredential (MJ: AI Vendor Agreement Credentials) */
/* ------------------------------------------------------------------------------------- */
CREATE TABLE __mj."AIVendorAgreementCredential" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "AgreementID" UUID NOT NULL,
  "CredentialID" UUID NOT NULL,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Active'
  ),
  "EffectiveFrom" TIMESTAMPTZ NULL,
  "EffectiveTo" TIMESTAMPTZ NULL,
  "Notes" TEXT NULL,
  "Configuration" TEXT NULL,
  CONSTRAINT "PK_AIVendorAgreementCredential" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_AIVendorAgreementCredential_Agreement" FOREIGN KEY ("AgreementID") REFERENCES __mj."AIVendorAgreement" (
    "ID"
  ),
  CONSTRAINT "FK_AIVendorAgreementCredential_Credential" FOREIGN KEY ("CredentialID") REFERENCES __mj."Credential" (
    "ID"
  ),
  CONSTRAINT "CK_AIVendorAgreementCredential_Status" CHECK ("Status" IN ('Active', 'Ended')),
  CONSTRAINT "CK_AIVendorAgreementCredential_EffectiveDates" CHECK ("EffectiveTo" IS NULL
  OR "EffectiveFrom" IS NULL
  OR "EffectiveTo" > "EffectiveFrom")
);

/* Enforce at most one Active agreement per credential */
CREATE UNIQUE INDEX "UX_AIVendorAgreementCredential_ActivePerCredential" ON __mj."AIVendorAgreementCredential"("CredentialID") NULLS NOT DISTINCT
WHERE
  "Status" = 'Active';

/* ------------------------------------------------------------------------------------- */
/* 4. AIPrivacyRequirement (MJ: AI Privacy Requirements) */
/* ------------------------------------------------------------------------------------- */
CREATE TABLE __mj."AIPrivacyRequirement" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "Name" VARCHAR(100) NOT NULL,
  "Description" TEXT NULL,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Active'
  ),
  "MaxRetentionDays" INT NULL,
  "MaxCacheStorage" VARCHAR(30) NULL,
  "AllowTraining" BOOLEAN NOT NULL DEFAULT FALSE,
  "MaxHumanReview" VARCHAR(30) NULL,
  "AllowContentRights" BOOLEAN NOT NULL DEFAULT FALSE,
  "AllowPartnerHosted" BOOLEAN NOT NULL DEFAULT FALSE,
  "AllowProxied" BOOLEAN NOT NULL DEFAULT FALSE,
  "AllowVendorAddOnFeatures" BOOLEAN NOT NULL DEFAULT FALSE,
  "RequireCredentialAgreement" BOOLEAN NOT NULL DEFAULT FALSE,
  "MaxTermAgeDays" INT NULL,
  "Configuration" TEXT NULL,
  CONSTRAINT "PK_AIPrivacyRequirement" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_AIPrivacyRequirement_Name" UNIQUE NULLS NOT DISTINCT (
    "Name"
  ),
  CONSTRAINT "CK_AIPrivacyRequirement_Status" CHECK ("Status" IN ('Active', 'Disabled')),
  CONSTRAINT "CK_AIPrivacyRequirement_MaxRetentionDays" CHECK ("MaxRetentionDays" >= 0),
  CONSTRAINT "CK_AIPrivacyRequirement_MaxCacheStorage" CHECK ("MaxCacheStorage" IN ('None', 'Memory Only', 'Persisted')),
  CONSTRAINT "CK_AIPrivacyRequirement_MaxHumanReview" CHECK ("MaxHumanReview" IN ('Never', 'When Flagged', 'Allowed')),
  CONSTRAINT "CK_AIPrivacyRequirement_MaxTermAgeDays" CHECK ("MaxTermAgeDays" >= 1)
);

ALTER TABLE __mj."AIModelVendor"
  ADD COLUMN "HostingType" VARCHAR(30) NOT NULL DEFAULT (
    'Unknown'
  ),
  ADD CONSTRAINT "CK_AIModelVendor_HostingType" CHECK ("HostingType" IN ('Self-Hosted', 'Partner-Hosted', 'Proxied', 'Unknown'))
 /* ------------------------------------------------------------------------------------- */ /* 5. Alter Existing AI Tables (Additive Only) */ /* ------------------------------------------------------------------------------------- */ /* 5a. AIModelVendor: HostingType */;

ALTER TABLE __mj."AIConfiguration"
  ADD COLUMN "DefaultPrivacyRequirementID" UUID NULL,
  ADD CONSTRAINT "FK_AIConfiguration_DefaultPrivacyRequirement" FOREIGN KEY ("DefaultPrivacyRequirementID") REFERENCES __mj."AIPrivacyRequirement" (
    "ID"
  )
 /* 5b. AIConfiguration: DefaultPrivacyRequirementID */;

ALTER TABLE __mj."AIAgent"
  ADD COLUMN "PrivacyRequirementID" UUID NULL,
  ADD CONSTRAINT "FK_AIAgent_PrivacyRequirement" FOREIGN KEY ("PrivacyRequirementID") REFERENCES __mj."AIPrivacyRequirement" (
    "ID"
  )
 /* 5c. AIAgent: PrivacyRequirementID */;

ALTER TABLE __mj."AIPrompt"
  ADD COLUMN "PrivacyRequirementID" UUID NULL,
  ADD CONSTRAINT "FK_AIPrompt_PrivacyRequirement" FOREIGN KEY ("PrivacyRequirementID") REFERENCES __mj."AIPrivacyRequirement" (
    "ID"
  )
 /* 5d. AIPrompt: PrivacyRequirementID */;

ALTER TABLE __mj."AIPromptRun"
  ADD COLUMN "CredentialID" UUID NULL,
  ADD COLUMN "PrivacyRequirementID" UUID NULL,
  ADD COLUMN "VendorAgreementTermID" UUID NULL,
  ADD COLUMN "DeveloperAgreementTermID" UUID NULL,
  ADD COLUMN "PrivacyEvaluationJSON" TEXT NULL,
  ADD CONSTRAINT "FK_AIPromptRun_Credential" FOREIGN KEY ("CredentialID") REFERENCES __mj."Credential" (
    "ID"
  ),
  ADD CONSTRAINT "FK_AIPromptRun_PrivacyRequirement" FOREIGN KEY ("PrivacyRequirementID") REFERENCES __mj."AIPrivacyRequirement" (
    "ID"
  ),
  ADD CONSTRAINT "FK_AIPromptRun_VendorAgreementTerm" FOREIGN KEY ("VendorAgreementTermID") REFERENCES __mj."AIVendorAgreementTerm" (
    "ID"
  ),
  ADD CONSTRAINT "FK_AIPromptRun_DeveloperAgreementTerm" FOREIGN KEY ("DeveloperAgreementTermID") REFERENCES __mj."AIVendorAgreementTerm" (
    "ID"
  )
 /* 5e. AIPromptRun: Credential & Privacy Audit Basis */;

COMMENT ON TABLE __mj."AIVendorAgreement" IS 'Contractual or public privacy agreements between the deployment and an AI vendor (either the vendor''s Standard public terms or a signed Custom deal such as a ZDR addendum or BAA).';

COMMENT ON COLUMN __mj."AIVendorAgreement"."Name" IS 'Human-readable name of the vendor agreement (e.g., "Standard API Terms" or "Enterprise ZDR Addendum 2027").';

COMMENT ON COLUMN __mj."AIVendorAgreement"."Description" IS 'Detailed summary or notes describing the scope of this vendor agreement.';

COMMENT ON COLUMN __mj."AIVendorAgreement"."AgreementType" IS 'Whether this agreement represents the vendor''s default public Standard terms (at most one Active Standard per vendor) or a negotiated Custom agreement.';

COMMENT ON COLUMN __mj."AIVendorAgreement"."Status" IS 'Lifecycle status of the agreement: Draft (not used at runtime), Active (eligible for runtime resolution), or Ended (historical).';

COMMENT ON COLUMN __mj."AIVendorAgreement"."DocumentURL" IS 'Link to the signed contract document, internal legal archive, or public vendor terms page.';

COMMENT ON COLUMN __mj."AIVendorAgreement"."EffectiveFrom" IS 'Optional UTC timestamp when the overall agreement takes effect.';

COMMENT ON COLUMN __mj."AIVendorAgreement"."EffectiveTo" IS 'Optional UTC timestamp when the overall agreement expires or ends (exclusive). NULL means open-ended.';

COMMENT ON COLUMN __mj."AIVendorAgreement"."Configuration" IS 'Optional structured JSON configuration for extensible agreement metadata (AccountIdentifier, ContractReference, RenewalReminderDays, etc.), typed via MJ JSONType.';

COMMENT ON TABLE __mj."AIVendorAgreementTerm" IS 'Append-only, effective-dated privacy terms under an AI Vendor Agreement. Rows with ModelID NULL define the agreement''s general terms; rows with ModelID set define model-specific exceptions or developer platform-wide mandates. NULL privacy fields mean Unknown and never satisfy a requirement.';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."AppliesOnAllPlatforms" IS 'When true on a Model Developer''s Standard agreement model row, indicates the developer imposes these terms wherever the model is hosted (e.g., third-party cloud hosting platforms) unless overridden by a Custom model-specific exemption.';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."MaxRetentionDays" IS 'Maximum days prompts and outputs may be retained after response completion. 0 means zero data retention (ZDR). NULL means unknown.';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."CacheStorage" IS 'How prompt/prefix caches are stored: None, Memory Only (volatile RAM/GPU cache acceptable under ZDR), or Persisted (written to disk/storage). NULL means unknown.';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."TrainsOnData" IS 'Whether the vendor may train models on submitted inputs or generated outputs (0 = No, 1 = Yes, NULL = Unknown).';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."HumanReview" IS 'Whether human personnel may inspect prompts or outputs: Never, When Flagged (e.g., abuse/trust & safety classifiers), or Allowed. NULL means unknown.';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."ClaimsContentRights" IS 'Whether the agreement grants the vendor rights to reuse, license, or own submitted content or outputs (0 = No, 1 = Yes, NULL = Unknown).';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."EffectiveFrom" IS 'Inclusive UTC timestamp when this version of the terms becomes effective.';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."EffectiveTo" IS 'Exclusive UTC timestamp when this version of the terms ceased to apply. NULL means currently open-ended.';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."SourceURL" IS 'URL to the exact terms page, changelog, or signed amendment from which these values were recorded.';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."LastVerifiedAt" IS 'UTC timestamp when a human reviewer last verified these terms against the vendor source.';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."Notes" IS 'Optional explanatory notes, legal references, or exemption approval details.';

COMMENT ON COLUMN __mj."AIVendorAgreementTerm"."Configuration" IS 'Optional structured JSON configuration for extensible term metadata (ExemptionApprovalReference, VerificationNotes, etc.), typed via MJ JSONType.';

COMMENT ON TABLE __mj."AIVendorAgreementCredential" IS 'Links an MJ: Credentials record to the AI Vendor Agreement governing the account behind that key. Keeps MJ: Credentials generic across non-AI secrets while enforcing at most one Active agreement per credential.';

COMMENT ON COLUMN __mj."AIVendorAgreementCredential"."Status" IS 'Link lifecycle status: Active (used at runtime; unique per CredentialID) or Ended (historical).';

COMMENT ON COLUMN __mj."AIVendorAgreementCredential"."EffectiveFrom" IS 'Optional UTC timestamp when this credential began operating under the linked agreement.';

COMMENT ON COLUMN __mj."AIVendorAgreementCredential"."EffectiveTo" IS 'Optional UTC timestamp when this credential stopped operating under the linked agreement (exclusive).';

COMMENT ON COLUMN __mj."AIVendorAgreementCredential"."Notes" IS 'Optional notes about account ID, org ID, or contract binding for this credential.';

COMMENT ON COLUMN __mj."AIVendorAgreementCredential"."Configuration" IS 'Optional structured JSON configuration for extensible credential-agreement binding metadata (ProviderOrganizationId, BillingProjectId, RegionBinding, etc.), typed via MJ JSONType.';

COMMENT ON TABLE __mj."AIPrivacyRequirement" IS 'Named minimum privacy standards that an AI Configuration, AI Agent, AI Prompt, or individual run can demand (e.g., True ZDR, No Training). Multiple applicable requirements compose monotonically by taking the strictest limit for every field.';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."Name" IS 'Unique human-readable name of the privacy requirement (e.g., "True ZDR", "No Training").';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."Description" IS 'Plain-language explanation of the privacy guarantees demanded by this requirement.';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."Status" IS 'Lifecycle status of the privacy requirement: Active or Disabled. Referencing a Disabled requirement at runtime fails closed.';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."MaxRetentionDays" IS 'Maximum acceptable vendor data retention in days (0 = zero data retention). NULL means no retention cap is imposed by this requirement.';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."MaxCacheStorage" IS 'Maximum acceptable cache persistence: None, Memory Only, or Persisted. NULL means any cache storage is acceptable.';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."AllowTraining" IS 'Whether vendor training on submitted inputs or outputs is permitted (0 = prohibited, 1 = allowed).';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."MaxHumanReview" IS 'Maximum acceptable human review level: Never, When Flagged, or Allowed. NULL means any human review level is acceptable.';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."AllowContentRights" IS 'Whether the vendor is permitted to claim reuse or content rights over inputs or outputs (0 = prohibited, 1 = allowed).';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."AllowPartnerHosted" IS 'Whether Partner-Hosted inference endpoints (AIModelVendor.HostingType = ''Partner-Hosted'') are permitted under this requirement.';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."AllowProxied" IS 'Whether Proxied/aggregator inference endpoints (AIModelVendor.HostingType = ''Proxied'') are permitted under this requirement.';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."AllowVendorAddOnFeatures" IS 'Whether provider-hosted add-on tools (e.g., web search grounding, file search, code interpreter) whose retention may differ from base model terms are permitted.';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."RequireCredentialAgreement" IS 'When true, keys without a linked MJ: Credentials agreement record (such as raw environment variables or runtime apiKeys) fail closed as Unknown instead of falling back to the vendor''s Standard agreement.';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."MaxTermAgeDays" IS 'Optional maximum age in days since AIVendorAgreementTerm.LastVerifiedAt before terms are treated as stale/unknown and fail closed. NULL disables hard expiry (warnings only).';

COMMENT ON COLUMN __mj."AIPrivacyRequirement"."Configuration" IS 'Optional structured JSON configuration for extensible privacy requirement metadata (StaleTermWarningDays, AuditTag, etc.), typed via MJ JSONType.';

COMMENT ON COLUMN __mj."AIModelVendor"."HostingType" IS 'Describes who operates the inference infrastructure for this model-vendor endpoint: Self-Hosted (vendor''s own GPUs/infrastructure), Partner-Hosted (run by a third-party sub-processor), Proxied (routed through an aggregator/gateway), or Unknown.';

COMMENT ON COLUMN __mj."AIPromptRun"."PrivacyEvaluationJSON" IS 'JSON audit snapshot of the privacy policy evaluation performed for this run, including all contributing requirement IDs, effective merged limits, hosting type, resolved terms fields, verification timestamps, configuration metadata, and whether a custom exemption overrode developer terms.';

/* =====================================================================================
 * CODEGEN-GENERATED SQL BELOW — DO NOT EDIT BY HAND
 *
 * Everything below this banner was generated by the MemberJunction CodeGen tool
 * (mj codegen --skipfiles) for the 4 new entities (MJ: AI Vendor Agreements,
 * MJ: AI Vendor Agreement Terms, MJ: AI Vendor Agreement Credentials,
 * MJ: AI Privacy Requirements) and 5 altered entities (MJ: AI Model Vendors,
 * MJ: AI Configurations, MJ: AI Agents, MJ: AI Prompts, MJ: AI Prompt Runs):
 *   - Entity, EntityPermission, EntityField, EntityFieldValue, EntityUniqueKey,
 *     EntityIndex, and EntityRelationship metadata
 *   - __mj_CreatedAt / __mj_UpdatedAt columns and update triggers
 *   - Foreign-key indexes (IDX_AUTO_MJ_FKEY_*), base views, hierarchy functions,
 *     CRUD stored procedures (spCreate / spUpdate / spDelete), and role grants
 *
 * Unrelated fresh-install regenerations for untouched entities were excluded.
 * If the hand-written DDL above changes, re-run CodeGen and replace this entire block.
 * ===================================================================================== */
/* SQL generated to create new entity MJ: AI Vendor Agreements */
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
    '63f9743a-471e-47dc-bf63-15b3541144bc',
    'MJ: AI Vendor Agreements',
    'AI Vendor Agreements',
    'Contractual or public privacy agreements between the deployment and an AI vendor (either the vendor''s Standard public terms or a signed Custom deal such as a ZDR addendum or BAA).',
    NULL,
    'AIVendorAgreement',
    'vwAIVendorAgreements',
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
/* SQL generated to add entity MJ: AI Vendor Agreements to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '63f9743a-471e-47dc-bf63-15b3541144bc',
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
/* SQL generated to add permission for entity MJ: AI Vendor Agreements for role Developer */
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
  CAST('63f9743a-471e-47dc-bf63-15b3541144bc' AS UUID),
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
      "EntityID" = CAST('63f9743a-471e-47dc-bf63-15b3541144bc' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: AI Vendor Agreements for role Integration */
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
  CAST('63f9743a-471e-47dc-bf63-15b3541144bc' AS UUID),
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
      "EntityID" = CAST('63f9743a-471e-47dc-bf63-15b3541144bc' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: AI Vendor Agreement Terms */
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
    '375a0ef3-712c-4e4d-8357-3712629eddd9',
    'MJ: AI Vendor Agreement Terms',
    'AI Vendor Agreement Terms',
    'Append-only, effective-dated privacy terms under an AI Vendor Agreement. Rows with ModelID NULL define the agreement''s general terms; rows with ModelID set define model-specific exceptions or developer platform-wide mandates. NULL privacy fields mean Unknown and never satisfy a requirement.',
    NULL,
    'AIVendorAgreementTerm',
    'vwAIVendorAgreementTerms',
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
/* SQL generated to add entity MJ: AI Vendor Agreement Terms to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '375a0ef3-712c-4e4d-8357-3712629eddd9',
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
/* SQL generated to add permission for entity MJ: AI Vendor Agreement Terms for role Developer */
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
  CAST('375a0ef3-712c-4e4d-8357-3712629eddd9' AS UUID),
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
      "EntityID" = CAST('375a0ef3-712c-4e4d-8357-3712629eddd9' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: AI Vendor Agreement Terms for role Integration */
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
  CAST('375a0ef3-712c-4e4d-8357-3712629eddd9' AS UUID),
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
      "EntityID" = CAST('375a0ef3-712c-4e4d-8357-3712629eddd9' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: AI Vendor Agreement Credentials */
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
    'eedf5f17-40e7-4647-81c8-4cd478224ca7',
    'MJ: AI Vendor Agreement Credentials',
    'AI Vendor Agreement Credentials',
    'Links an MJ: Credentials record to the AI Vendor Agreement governing the account behind that key. Keeps MJ: Credentials generic across non-AI secrets while enforcing at most one Active agreement per credential.',
    NULL,
    'AIVendorAgreementCredential',
    'vwAIVendorAgreementCredentials',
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
/* SQL generated to add entity MJ: AI Vendor Agreement Credentials to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'eedf5f17-40e7-4647-81c8-4cd478224ca7',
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
/* SQL generated to add permission for entity MJ: AI Vendor Agreement Credentials for role Developer */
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
  CAST('eedf5f17-40e7-4647-81c8-4cd478224ca7' AS UUID),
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
      "EntityID" = CAST('eedf5f17-40e7-4647-81c8-4cd478224ca7' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: AI Vendor Agreement Credentials for role Integration */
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
  CAST('eedf5f17-40e7-4647-81c8-4cd478224ca7' AS UUID),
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
      "EntityID" = CAST('eedf5f17-40e7-4647-81c8-4cd478224ca7' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: AI Privacy Requirements */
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
    'ad703f9a-8940-468b-9157-a45de6a5cd97',
    'MJ: AI Privacy Requirements',
    'AI Privacy Requirements',
    'Named minimum privacy standards that an AI Configuration, AI Agent, AI Prompt, or individual run can demand (e.g., True ZDR, No Training). Multiple applicable requirements compose monotonically by taking the strictest limit for every field.',
    NULL,
    'AIPrivacyRequirement',
    'vwAIPrivacyRequirements',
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
/* SQL generated to add entity MJ: AI Privacy Requirements to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'ad703f9a-8940-468b-9157-a45de6a5cd97',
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
/* SQL generated to add permission for entity MJ: AI Privacy Requirements for role Developer */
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
  CAST('ad703f9a-8940-468b-9157-a45de6a5cd97' AS UUID),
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
      "EntityID" = CAST('ad703f9a-8940-468b-9157-a45de6a5cd97' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: AI Privacy Requirements for role Integration */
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
  CAST('ad703f9a-8940-468b-9157-a45de6a5cd97' AS UUID),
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
      "EntityID" = CAST('ad703f9a-8940-468b-9157-a45de6a5cd97' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
ALTER TABLE __mj."AIVendorAgreement"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIVendorAgreement */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIVendorAgreement */
UPDATE __mj."AIVendorAgreement" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
  dep RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw, dv.oid AS vw_oid, dv.reltype AS vw_reltype
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'AIVendorAgreement' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
  LOOP
    FOR dep IN
      SELECT DISTINCT pn.nspname AS psch, p.proname AS pname
      FROM pg_depend pd
      JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE pd.refobjid IN (r.vw_reltype, r.vw_oid)
    LOOP
      RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;
    END LOOP;
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."AIVendorAgreement" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."AIVendorAgreement" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."AIVendorAgreement"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIVendorAgreement */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIVendorAgreement */
UPDATE __mj."AIVendorAgreement" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
  dep RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw, dv.oid AS vw_oid, dv.reltype AS vw_reltype
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'AIVendorAgreement' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
  LOOP
    FOR dep IN
      SELECT DISTINCT pn.nspname AS psch, p.proname AS pname
      FROM pg_depend pd
      JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE pd.refobjid IN (r.vw_reltype, r.vw_oid)
    LOOP
      RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;
    END LOOP;
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."AIVendorAgreement" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."AIVendorAgreement" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."AIVendorAgreementTerm"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIVendorAgreementTerm */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIVendorAgreementTerm */
UPDATE __mj."AIVendorAgreementTerm" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
  dep RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw, dv.oid AS vw_oid, dv.reltype AS vw_reltype
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'AIVendorAgreementTerm' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
  LOOP
    FOR dep IN
      SELECT DISTINCT pn.nspname AS psch, p.proname AS pname
      FROM pg_depend pd
      JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE pd.refobjid IN (r.vw_reltype, r.vw_oid)
    LOOP
      RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;
    END LOOP;
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."AIVendorAgreementTerm" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."AIVendorAgreementTerm" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."AIVendorAgreementTerm"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIVendorAgreementTerm */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIVendorAgreementTerm */
UPDATE __mj."AIVendorAgreementTerm" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
  dep RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw, dv.oid AS vw_oid, dv.reltype AS vw_reltype
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'AIVendorAgreementTerm' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
  LOOP
    FOR dep IN
      SELECT DISTINCT pn.nspname AS psch, p.proname AS pname
      FROM pg_depend pd
      JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE pd.refobjid IN (r.vw_reltype, r.vw_oid)
    LOOP
      RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;
    END LOOP;
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."AIVendorAgreementTerm" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."AIVendorAgreementTerm" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."AIVendorAgreementCredential"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIVendorAgreementCredential */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIVendorAgreementCredential */
UPDATE __mj."AIVendorAgreementCredential" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
  dep RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw, dv.oid AS vw_oid, dv.reltype AS vw_reltype
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'AIVendorAgreementCredential' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
  LOOP
    FOR dep IN
      SELECT DISTINCT pn.nspname AS psch, p.proname AS pname
      FROM pg_depend pd
      JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE pd.refobjid IN (r.vw_reltype, r.vw_oid)
    LOOP
      RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;
    END LOOP;
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."AIVendorAgreementCredential" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."AIVendorAgreementCredential" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."AIVendorAgreementCredential"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIVendorAgreementCredential */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIVendorAgreementCredential */
UPDATE __mj."AIVendorAgreementCredential" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
  dep RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw, dv.oid AS vw_oid, dv.reltype AS vw_reltype
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'AIVendorAgreementCredential' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
  LOOP
    FOR dep IN
      SELECT DISTINCT pn.nspname AS psch, p.proname AS pname
      FROM pg_depend pd
      JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE pd.refobjid IN (r.vw_reltype, r.vw_oid)
    LOOP
      RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;
    END LOOP;
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."AIVendorAgreementCredential" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."AIVendorAgreementCredential" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."AIPrivacyRequirement"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIPrivacyRequirement */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AIPrivacyRequirement */
UPDATE __mj."AIPrivacyRequirement" SET "__mj_CreatedAt" = NOW()
WHERE
  "__mj_CreatedAt" IS NULL;

DO $$
DECLARE r RECORD;
  dep RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw, dv.oid AS vw_oid, dv.reltype AS vw_reltype
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'AIPrivacyRequirement' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
  LOOP
    FOR dep IN
      SELECT DISTINCT pn.nspname AS psch, p.proname AS pname
      FROM pg_depend pd
      JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE pd.refobjid IN (r.vw_reltype, r.vw_oid)
    LOOP
      RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;
    END LOOP;
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."AIPrivacyRequirement" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."AIPrivacyRequirement" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."AIPrivacyRequirement"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIPrivacyRequirement */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AIPrivacyRequirement */
UPDATE __mj."AIPrivacyRequirement" SET "__mj_UpdatedAt" = NOW()
WHERE
  "__mj_UpdatedAt" IS NULL;

DO $$
DECLARE r RECORD;
  dep RECORD;
BEGIN
  FOR r IN
    SELECT DISTINCT ns.nspname AS sch, dv.relname AS vw, dv.oid AS vw_oid, dv.reltype AS vw_reltype
    FROM pg_depend d
    JOIN pg_rewrite rw ON rw.oid = d.objid
    JOIN pg_class dv ON dv.oid = rw.ev_class AND dv.relkind = 'v'
    JOIN pg_namespace ns ON ns.oid = dv.relnamespace
    JOIN pg_class tc ON tc.oid = d.refobjid
    JOIN pg_attribute a ON a.attrelid = tc.oid AND a.attnum = d.refobjsubid
    WHERE tc.relname = 'AIPrivacyRequirement' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
  LOOP
    FOR dep IN
      SELECT DISTINCT pn.nspname AS psch, p.proname AS pname
      FROM pg_depend pd
      JOIN pg_proc p ON p.oid = pd.objid AND pd.classid = 'pg_proc'::regclass
      JOIN pg_namespace pn ON pn.oid = p.pronamespace
      WHERE pd.refobjid IN (r.vw_reltype, r.vw_oid)
    LOOP
      RAISE WARNING 'Dropping view %.% CASCADE also drops dependent routine %.%', r.sch, r.vw, dep.psch, dep.pname;
    END LOOP;
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."AIPrivacyRequirement" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."AIPrivacyRequirement" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd8ae8326-6e5b-4363-ba71-5ca39bc03c5c' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d8ae8326-6e5b-4363-ba71-5ca39bc03c5c', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fa028c98-6304-479b-9c91-6c186ce7f41d' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = 'VendorID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fa028c98-6304-479b-9c91-6c186ce7f41d', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), 'VendorID', 'Vendor ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'D95A17EE-5750-4218-86AD-10F06E4DFBCA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5704088b-e6a8-49ae-808f-0c76bad7a6e4' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5704088b-e6a8-49ae-808f-0c76bad7a6e4', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), 'Name', 'Name', 'Human-readable name of the vendor agreement (e.g., "Standard API Terms" or "Enterprise ZDR Addendum 2027").', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fd8dc685-6f8f-4e9b-b541-40d6be409129' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fd8dc685-6f8f-4e9b-b541-40d6be409129', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), 'Description', 'Description', 'Detailed summary or notes describing the scope of this vendor agreement.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ea156daf-084b-4676-b405-a58b92caf651' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = 'AgreementType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ea156daf-084b-4676-b405-a58b92caf651', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), 'AgreementType', 'Agreement Type', 'Whether this agreement represents the vendor''s default public Standard terms (at most one Active Standard per vendor) or a negotiated Custom agreement.', 'nvarchar', 40, 0, 0, FALSE, 'Standard', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ad138bc7-d3eb-41b7-a32b-1fba60fa65fe' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ad138bc7-d3eb-41b7-a32b-1fba60fa65fe', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), 'Status', 'Status', 'Lifecycle status of the agreement: Draft (not used at runtime), Active (eligible for runtime resolution), or Ended (historical).', 'nvarchar', 40, 0, 0, FALSE, 'Draft', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e86f6b6b-f246-49cc-8911-ba944d7c5e34' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = 'DocumentURL')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e86f6b6b-f246-49cc-8911-ba944d7c5e34', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), 'DocumentURL', 'Document URL', 'Link to the signed contract document, internal legal archive, or public vendor terms page.', 'nvarchar', 2000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bb0202d7-69f8-4d96-a4d5-04e05936c4cb' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = 'EffectiveFrom')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bb0202d7-69f8-4d96-a4d5-04e05936c4cb', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), 'EffectiveFrom', 'Effective From', 'Optional UTC timestamp when the overall agreement takes effect.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '538f32e7-12c4-4e6f-8439-a81c78bed788' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = 'EffectiveTo')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('538f32e7-12c4-4e6f-8439-a81c78bed788', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), 'EffectiveTo', 'Effective To', 'Optional UTC timestamp when the overall agreement expires or ends (exclusive). NULL means open-ended.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e86408a9-006d-4ad3-8e26-b2c23e5657b5' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = 'Configuration')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e86408a9-006d-4ad3-8e26-b2c23e5657b5', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), 'Configuration', 'Configuration', 'Optional structured JSON configuration for extensible agreement metadata (AccountIdentifier, ContractReference, RenewalReminderDays, etc.), typed via MJ JSONType.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b75344aa-263c-4443-9b14-660673dff044' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b75344aa-263c-4443-9b14-660673dff044', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fba88c75-dbee-455b-a61b-ed4acb80ad58' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fba88c75-dbee-455b-a61b-ed4acb80ad58', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9d76533a-8c01-47d1-81d3-0a11fd4b48d1' OR ("EntityID" = '6AE1BBF0-2085-4D2F-B724-219DC4212026' AND "Name" = 'DefaultPrivacyRequirementID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9d76533a-8c01-47d1-81d3-0a11fd4b48d1', '6AE1BBF0-2085-4D2F-B724-219DC4212026' /* Entity: MJ: AI Configurations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6AE1BBF0-2085-4D2F-B724-219DC4212026'), 'DefaultPrivacyRequirementID', 'Default Privacy Requirement ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'AD703F9A-8940-468B-9157-A45DE6A5CD97', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '20eb42e8-9f97-4a51-860f-d6b67b9abf2c' OR ("EntityID" = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND "Name" = 'PrivacyRequirementID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('20eb42e8-9f97-4a51-860f-d6b67b9abf2c', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' /* Entity: MJ: AI Agents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1'), 'PrivacyRequirementID', 'Privacy Requirement ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'AD703F9A-8940-468B-9157-A45DE6A5CD97', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '37a29ae8-6915-452a-b383-788be5890ad0' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('37a29ae8-6915-452a-b383-788be5890ad0', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4a89fe2e-c0cd-465a-b051-ee5103c81629' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'AgreementID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4a89fe2e-c0cd-465a-b051-ee5103c81629', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'AgreementID', 'Agreement ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '63F9743A-471E-47DC-BF63-15B3541144BC', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '893ba581-0add-4fe0-94e0-891ce05eb257' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'ModelID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('893ba581-0add-4fe0-94e0-891ce05eb257', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'ModelID', 'Model ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'FD238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b8f65f34-68d6-439b-99c7-b7afbd13534d' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'AppliesOnAllPlatforms')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b8f65f34-68d6-439b-99c7-b7afbd13534d', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'AppliesOnAllPlatforms', 'Applies On All Platforms', 'When true on a Model Developer''s Standard agreement model row, indicates the developer imposes these terms wherever the model is hosted (e.g., third-party cloud hosting platforms) unless overridden by a Custom model-specific exemption.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fa9507d6-3c37-40da-b54b-17e6f6132109' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'MaxRetentionDays')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fa9507d6-3c37-40da-b54b-17e6f6132109', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'MaxRetentionDays', 'Max Retention Days', 'Maximum days prompts and outputs may be retained after response completion. 0 means zero data retention (ZDR). NULL means unknown.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3e462ae7-f585-455e-adbb-95db53a977b1' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'CacheStorage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3e462ae7-f585-455e-adbb-95db53a977b1', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'CacheStorage', 'Cache Storage', 'How prompt/prefix caches are stored: None, Memory Only (volatile RAM/GPU cache acceptable under ZDR), or Persisted (written to disk/storage). NULL means unknown.', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1afd904a-d5e8-48e9-b0b2-b1efb87a4977' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'TrainsOnData')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1afd904a-d5e8-48e9-b0b2-b1efb87a4977', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'TrainsOnData', 'Trains On Data', 'Whether the vendor may train models on submitted inputs or generated outputs (0 = No, 1 = Yes, NULL = Unknown).', 'bit', 1, 1, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '27b85f30-bf46-4406-ac33-1e86677e3907' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'HumanReview')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('27b85f30-bf46-4406-ac33-1e86677e3907', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'HumanReview', 'Human Review', 'Whether human personnel may inspect prompts or outputs: Never, When Flagged (e.g., abuse/trust & safety classifiers), or Allowed. NULL means unknown.', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bb58bd7e-fcab-4d2f-b192-9acab3d448a7' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'ClaimsContentRights')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bb58bd7e-fcab-4d2f-b192-9acab3d448a7', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'ClaimsContentRights', 'Claims Content Rights', 'Whether the agreement grants the vendor rights to reuse, license, or own submitted content or outputs (0 = No, 1 = Yes, NULL = Unknown).', 'bit', 1, 1, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cdf56c14-8d9f-441a-a7b8-a17873a9198f' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'EffectiveFrom')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cdf56c14-8d9f-441a-a7b8-a17873a9198f', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'EffectiveFrom', 'Effective From', 'Inclusive UTC timestamp when this version of the terms becomes effective.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'dbb6507c-5450-4b1e-b323-0a81ee3d9f53' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'EffectiveTo')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('dbb6507c-5450-4b1e-b323-0a81ee3d9f53', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'EffectiveTo', 'Effective To', 'Exclusive UTC timestamp when this version of the terms ceased to apply. NULL means currently open-ended.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3d7968f7-b4be-49f4-81b3-b7b8ae79dab1' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'SourceURL')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3d7968f7-b4be-49f4-81b3-b7b8ae79dab1', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'SourceURL', 'Source URL', 'URL to the exact terms page, changelog, or signed amendment from which these values were recorded.', 'nvarchar', 2000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7727fa3c-583d-443f-9557-0fd3707c54c8' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'LastVerifiedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7727fa3c-583d-443f-9557-0fd3707c54c8', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'LastVerifiedAt', 'Last Verified At', 'UTC timestamp when a human reviewer last verified these terms against the vendor source.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4bec2885-64fe-4a11-a25e-9c6f39d31acd' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'VerifiedByUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4bec2885-64fe-4a11-a25e-9c6f39d31acd', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'VerifiedByUserID', 'Verified By User ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9f47060d-534a-4999-94a1-54312e836246' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'Notes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9f47060d-534a-4999-94a1-54312e836246', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'Notes', 'Notes', 'Optional explanatory notes, legal references, or exemption approval details.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd2759cab-5644-4562-a586-1f835bdad8d1' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'Configuration')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d2759cab-5644-4562-a586-1f835bdad8d1', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'Configuration', 'Configuration', 'Optional structured JSON configuration for extensible term metadata (ExemptionApprovalReference, VerificationNotes, etc.), typed via MJ JSONType.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '68d7fb19-228d-467c-babb-1d71cd6a2f41' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('68d7fb19-228d-467c-babb-1d71cd6a2f41', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e8e76b5b-89fc-4a7e-aa5e-908bd51705f9' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e8e76b5b-89fc-4a7e-aa5e-908bd51705f9', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ebc13782-f8cc-41c3-b84f-9af03e51c469' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ebc13782-f8cc-41c3-b84f-9af03e51c469', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'aaa4b4b4-dffa-477b-92e1-8ca09160905c' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = 'AgreementID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('aaa4b4b4-dffa-477b-92e1-8ca09160905c', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), 'AgreementID', 'Agreement ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '63F9743A-471E-47DC-BF63-15B3541144BC', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fcf6e176-d2c6-4215-be90-7bb857288e93' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = 'CredentialID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fcf6e176-d2c6-4215-be90-7bb857288e93', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), 'CredentialID', 'Credential ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fa1b3817-cb98-46fa-8c77-7402eb819f55' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fa1b3817-cb98-46fa-8c77-7402eb819f55', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), 'Status', 'Status', 'Link lifecycle status: Active (used at runtime; unique per CredentialID) or Ended (historical).', 'nvarchar', 40, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '16181b8e-a2b4-43d8-94d4-2de5a4a6c423' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = 'EffectiveFrom')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('16181b8e-a2b4-43d8-94d4-2de5a4a6c423', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), 'EffectiveFrom', 'Effective From', 'Optional UTC timestamp when this credential began operating under the linked agreement.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c0de151c-e0e2-4b32-a113-44fd0a6fbb88' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = 'EffectiveTo')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c0de151c-e0e2-4b32-a113-44fd0a6fbb88', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), 'EffectiveTo', 'Effective To', 'Optional UTC timestamp when this credential stopped operating under the linked agreement (exclusive).', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '454d4f52-c0cd-427c-ac1e-b7018cd61f25' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = 'Notes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('454d4f52-c0cd-427c-ac1e-b7018cd61f25', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), 'Notes', 'Notes', 'Optional notes about account ID, org ID, or contract binding for this credential.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '22dc7624-79ad-47d6-8b4a-31db3b7907a3' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = 'Configuration')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('22dc7624-79ad-47d6-8b4a-31db3b7907a3', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), 'Configuration', 'Configuration', 'Optional structured JSON configuration for extensible credential-agreement binding metadata (ProviderOrganizationId, BillingProjectId, RegionBinding, etc.), typed via MJ JSONType.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6d129408-095d-4faf-a3bf-217b079beb9a' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6d129408-095d-4faf-a3bf-217b079beb9a', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'af8fbce2-40eb-4603-bb3d-23b5d28ffb99' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('af8fbce2-40eb-4603-bb3d-23b5d28ffb99', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '693b436e-c69a-48b4-b1b7-2d42a14c936d' OR ("EntityID" = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND "Name" = 'PrivacyRequirementID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('693b436e-c69a-48b4-b1b7-2d42a14c936d', '73AD0238-8B56-EF11-991A-6045BDEBA539' /* Entity: MJ: AI Prompts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73AD0238-8B56-EF11-991A-6045BDEBA539'), 'PrivacyRequirementID', 'Privacy Requirement ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'AD703F9A-8940-468B-9157-A45DE6A5CD97', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2ab93db8-ace1-4253-8985-1ed648d8ab8e' OR ("EntityID" = 'F386546E-EC07-46E6-B780-6B1FEA5892E6' AND "Name" = 'HostingType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2ab93db8-ace1-4253-8985-1ed648d8ab8e', 'F386546E-EC07-46E6-B780-6B1FEA5892E6' /* Entity: MJ: AI Model Vendors */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'F386546E-EC07-46E6-B780-6B1FEA5892E6'), 'HostingType', 'Hosting Type', 'Describes who operates the inference infrastructure for this model-vendor endpoint: Self-Hosted (vendor''s own GPUs/infrastructure), Partner-Hosted (run by a third-party sub-processor), Proxied (routed through an aggregator/gateway), or Unknown.', 'nvarchar', 60, 0, 0, FALSE, 'Unknown', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9f5ec700-3f8e-46ee-beaa-b62680da468f' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9f5ec700-3f8e-46ee-beaa-b62680da468f', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2e5a2712-9140-4765-aae8-c58aafce3b48' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2e5a2712-9140-4765-aae8-c58aafce3b48', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'Name', 'Name', 'Unique human-readable name of the privacy requirement (e.g., "True ZDR", "No Training").', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8cbfb611-5fdd-4f7a-a989-4ec1b86be352' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8cbfb611-5fdd-4f7a-a989-4ec1b86be352', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'Description', 'Description', 'Plain-language explanation of the privacy guarantees demanded by this requirement.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd71db22a-c174-409b-87d7-96563239a455' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d71db22a-c174-409b-87d7-96563239a455', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'Status', 'Status', 'Lifecycle status of the privacy requirement: Active or Disabled. Referencing a Disabled requirement at runtime fails closed.', 'nvarchar', 40, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'eecba95a-bead-4c64-8d6a-434039ba9fff' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'MaxRetentionDays')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('eecba95a-bead-4c64-8d6a-434039ba9fff', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'MaxRetentionDays', 'Max Retention Days', 'Maximum acceptable vendor data retention in days (0 = zero data retention). NULL means no retention cap is imposed by this requirement.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd374330d-880c-4143-b5b6-495fbee0f6e8' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'MaxCacheStorage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d374330d-880c-4143-b5b6-495fbee0f6e8', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'MaxCacheStorage', 'Max Cache Storage', 'Maximum acceptable cache persistence: None, Memory Only, or Persisted. NULL means any cache storage is acceptable.', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a3b5a9cd-eac0-4f9c-a719-51eefefce3ba' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'AllowTraining')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a3b5a9cd-eac0-4f9c-a719-51eefefce3ba', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'AllowTraining', 'Allow Training', 'Whether vendor training on submitted inputs or outputs is permitted (0 = prohibited, 1 = allowed).', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fa914d2b-89e9-433a-9789-6fef5de282cf' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'MaxHumanReview')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fa914d2b-89e9-433a-9789-6fef5de282cf', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'MaxHumanReview', 'Max Human Review', 'Maximum acceptable human review level: Never, When Flagged, or Allowed. NULL means any human review level is acceptable.', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3d1b8d53-f675-4025-b620-e0df33240b07' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'AllowContentRights')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3d1b8d53-f675-4025-b620-e0df33240b07', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'AllowContentRights', 'Allow Content Rights', 'Whether the vendor is permitted to claim reuse or content rights over inputs or outputs (0 = prohibited, 1 = allowed).', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c4d26643-a467-4bcd-81df-82e032571042' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'AllowPartnerHosted')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c4d26643-a467-4bcd-81df-82e032571042', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'AllowPartnerHosted', 'Allow Partner Hosted', 'Whether Partner-Hosted inference endpoints (AIModelVendor.HostingType = ''Partner-Hosted'') are permitted under this requirement.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e3025e45-ba96-49d4-b380-82b2a5d966d1' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'AllowProxied')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e3025e45-ba96-49d4-b380-82b2a5d966d1', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'AllowProxied', 'Allow Proxied', 'Whether Proxied/aggregator inference endpoints (AIModelVendor.HostingType = ''Proxied'') are permitted under this requirement.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '57302807-13aa-4e6a-ab47-88ad5c58f042' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'AllowVendorAddOnFeatures')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('57302807-13aa-4e6a-ab47-88ad5c58f042', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'AllowVendorAddOnFeatures', 'Allow Vendor Add On Features', 'Whether provider-hosted add-on tools (e.g., web search grounding, file search, code interpreter) whose retention may differ from base model terms are permitted.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '92e67d29-483f-4c19-ba5b-1e8924fc646f' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'RequireCredentialAgreement')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('92e67d29-483f-4c19-ba5b-1e8924fc646f', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'RequireCredentialAgreement', 'Require Credential Agreement', 'When true, keys without a linked MJ: Credentials agreement record (such as raw environment variables or runtime apiKeys) fail closed as Unknown instead of falling back to the vendor''s Standard agreement.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd19090c8-8098-469b-bc20-3498a6128f02' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'MaxTermAgeDays')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d19090c8-8098-469b-bc20-3498a6128f02', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'MaxTermAgeDays', 'Max Term Age Days', 'Optional maximum age in days since AIVendorAgreementTerm.LastVerifiedAt before terms are treated as stale/unknown and fail closed. NULL disables hard expiry (warnings only).', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f965c5e7-956f-4fe9-ad99-41dfa263e734' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = 'Configuration')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f965c5e7-956f-4fe9-ad99-41dfa263e734', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), 'Configuration', 'Configuration', 'Optional structured JSON configuration for extensible privacy requirement metadata (StaleTermWarningDays, AuditTag, etc.), typed via MJ JSONType.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '76375f51-e085-4681-91d5-824b80b78ac3' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('76375f51-e085-4681-91d5-824b80b78ac3', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'adbe18b3-34e2-43e5-b9c3-30f8f2b597af' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('adbe18b3-34e2-43e5-b9c3-30f8f2b597af', 'AD703F9A-8940-468B-9157-A45DE6A5CD97' /* Entity: MJ: AI Privacy Requirements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '370ab92b-c5aa-42bf-8eb6-5a16f796c856' OR ("EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "Name" = 'CredentialID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('370ab92b-c5aa-42bf-8eb6-5a16f796c856', '7C1C98D0-3978-4CE8-8E3F-C90301E59767' /* Entity: MJ: AI Prompt Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767'), 'CredentialID', 'Credential ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b65f6144-17a2-439a-87a9-7c1816a12062' OR ("EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "Name" = 'PrivacyRequirementID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b65f6144-17a2-439a-87a9-7c1816a12062', '7C1C98D0-3978-4CE8-8E3F-C90301E59767' /* Entity: MJ: AI Prompt Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767'), 'PrivacyRequirementID', 'Privacy Requirement ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'AD703F9A-8940-468B-9157-A45DE6A5CD97', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '312a19ce-ec44-4f0e-9495-1c51d9a7adb1' OR ("EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "Name" = 'VendorAgreementTermID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('312a19ce-ec44-4f0e-9495-1c51d9a7adb1', '7C1C98D0-3978-4CE8-8E3F-C90301E59767' /* Entity: MJ: AI Prompt Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767'), 'VendorAgreementTermID', 'Vendor Agreement Term ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '375A0EF3-712C-4E4D-8357-3712629EDDD9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b3e8f6a1-eb41-43a4-b364-2e5e89b32738' OR ("EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "Name" = 'DeveloperAgreementTermID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b3e8f6a1-eb41-43a4-b364-2e5e89b32738', '7C1C98D0-3978-4CE8-8E3F-C90301E59767' /* Entity: MJ: AI Prompt Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767'), 'DeveloperAgreementTermID', 'Developer Agreement Term ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '375A0EF3-712C-4E4D-8357-3712629EDDD9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '249162b4-4e91-4d60-87a4-6a65db8d3069' OR ("EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "Name" = 'PrivacyEvaluationJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('249162b4-4e91-4d60-87a4-6a65db8d3069', '7C1C98D0-3978-4CE8-8E3F-C90301E59767' /* Entity: MJ: AI Prompt Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767'), 'PrivacyEvaluationJSON', 'Privacy Evaluation JSON', 'JSON audit snapshot of the privacy policy evaluation performed for this run, including all contributing requirement IDs, effective merged limits, hosting type, resolved terms fields, verification timestamps, configuration metadata, and whether a custom exemption overrode developer terms.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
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
    '8296060b-45b3-4caf-8eec-380ccaaeed22',
    '375A0EF3-712C-4E4D-8357-3712629EDDD9',
    'UX_AIVendorAgreementTerm_CurrentGeneral',
    'AgreementID',
    '([ModelID] IS NULL AND [EffectiveTo] IS NULL)'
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
    '636c7f63-9f25-4f2d-b0eb-513684cc64f3',
    '375A0EF3-712C-4E4D-8357-3712629EDDD9',
    'UX_AIVendorAgreementTerm_CurrentModel',
    'AgreementID,ModelID',
    '([ModelID] IS NOT NULL AND [EffectiveTo] IS NULL)'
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
    '0b220eba-3447-4516-a394-16abafc4ce0a',
    '63F9743A-471E-47DC-BF63-15B3541144BC',
    'UX_AIVendorAgreement_ActiveStandardPerVendor',
    'VendorID',
    '([AgreementType]=N''Standard'' AND [Status]=N''Active'')'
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
    '7d0c5ec6-2f1f-4199-9ce0-308283b19fe0',
    'AD703F9A-8940-468B-9157-A45DE6A5CD97',
    'UQ_AIPrivacyRequirement_Name',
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
    '986a16c8-3529-4203-b877-630d59dc5733',
    'EEDF5F17-40E7-4647-81C8-4CD478224CA7',
    'UX_AIVendorAgreementCredential_ActivePerCredential',
    'CredentialID',
    '([Status]=N''Active'')'
  );
/* SQL text to sync entity indexes (177 added, 17 updated, 0 removed) */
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
  '36c77421-1387-49d3-8207-f84b2d3a97bb',
  '375A0EF3-712C-4E4D-8357-3712629EDDD9',
  'PK_AIVendorAgreementTerm',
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
      "existing"."EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'
      AND "existing"."Name" = 'PK_AIVendorAgreementTerm'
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
  'ccd69578-190f-4aea-be09-98422b5ae1f6',
  "ei"."ID",
  '37A29AE8-6915-452A-B383-788BE5890AD0',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'
  AND "ei"."Name" = 'PK_AIVendorAgreementTerm'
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
  '421b0d81-d56d-46af-ab75-a15e6d4cd02f',
  '375A0EF3-712C-4E4D-8357-3712629EDDD9',
  'UX_AIVendorAgreementTerm_CurrentGeneral',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([ModelID] IS NULL AND [EffectiveTo] IS NULL)',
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
      "existing"."EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'
      AND "existing"."Name" = 'UX_AIVendorAgreementTerm_CurrentGeneral'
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
  'c9c7d3df-4e66-47d0-bc2e-a9e853d56f8e',
  "ei"."ID",
  '4A89FE2E-C0CD-465A-B051-EE5103C81629',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'
  AND "ei"."Name" = 'UX_AIVendorAgreementTerm_CurrentGeneral'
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
  'a7ee6f96-deac-4868-a17c-bf6e395dc875',
  '375A0EF3-712C-4E4D-8357-3712629EDDD9',
  'UX_AIVendorAgreementTerm_CurrentModel',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([ModelID] IS NOT NULL AND [EffectiveTo] IS NULL)',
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
      "existing"."EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'
      AND "existing"."Name" = 'UX_AIVendorAgreementTerm_CurrentModel'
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
  'aa769270-d19b-4768-be70-62fc531e669e',
  "ei"."ID",
  '4A89FE2E-C0CD-465A-B051-EE5103C81629',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'
  AND "ei"."Name" = 'UX_AIVendorAgreementTerm_CurrentModel'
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
  '28dfe8d3-ad76-4771-a7c1-39988b8183f0',
  "ei"."ID",
  '893BA581-0ADD-4FE0-94E0-891CE05EB257',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'
  AND "ei"."Name" = 'UX_AIVendorAgreementTerm_CurrentModel'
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
  '4fd1b2ea-eff2-4231-bd08-2a1ea62b6340',
  '63F9743A-471E-47DC-BF63-15B3541144BC',
  'PK_AIVendorAgreement',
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
      "existing"."EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'
      AND "existing"."Name" = 'PK_AIVendorAgreement'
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
  '45c88152-3ef6-430b-91ba-065794fe5c84',
  "ei"."ID",
  'D8AE8326-6E5B-4363-BA71-5CA39BC03C5C',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'
  AND "ei"."Name" = 'PK_AIVendorAgreement'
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
  '91e07b0e-a532-43ac-ba7f-9d8ab4366e85',
  '63F9743A-471E-47DC-BF63-15B3541144BC',
  'UX_AIVendorAgreement_ActiveStandardPerVendor',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([AgreementType]=N''Standard'' AND [Status]=N''Active'')',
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
      "existing"."EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'
      AND "existing"."Name" = 'UX_AIVendorAgreement_ActiveStandardPerVendor'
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
  '7f9f9354-c8ca-42ee-986c-da0dd9042789',
  "ei"."ID",
  'FA028C98-6304-479B-9C91-6C186CE7F41D',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'
  AND "ei"."Name" = 'UX_AIVendorAgreement_ActiveStandardPerVendor'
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
  '2baa0c81-6da7-4dc0-b5c2-b68da4697e03',
  'AD703F9A-8940-468B-9157-A45DE6A5CD97',
  'PK_AIPrivacyRequirement',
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
      "existing"."EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'
      AND "existing"."Name" = 'PK_AIPrivacyRequirement'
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
  'b49de6d0-916a-4697-8f41-4d4bb42ad4c2',
  "ei"."ID",
  '9F5EC700-3F8E-46EE-BEAA-B62680DA468F',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'
  AND "ei"."Name" = 'PK_AIPrivacyRequirement'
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
  '7e31f9ca-970c-4179-a338-6a2f5346e3e6',
  'AD703F9A-8940-468B-9157-A45DE6A5CD97',
  'UQ_AIPrivacyRequirement_Name',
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
      "existing"."EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'
      AND "existing"."Name" = 'UQ_AIPrivacyRequirement_Name'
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
  '134a23e3-44f9-4d7a-968b-6645d733851a',
  "ei"."ID",
  '2E5A2712-9140-4765-AAE8-C58AAFCE3B48',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97'
  AND "ei"."Name" = 'UQ_AIPrivacyRequirement_Name'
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
  '737f9b44-ca2a-4840-b8c9-d2d641d14e00',
  'EEDF5F17-40E7-4647-81C8-4CD478224CA7',
  'PK_AIVendorAgreementCredential',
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
      "existing"."EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'
      AND "existing"."Name" = 'PK_AIVendorAgreementCredential'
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
  'd0beceb6-7bb8-4944-8a61-1179e561ba4b',
  "ei"."ID",
  'EBC13782-F8CC-41C3-B84F-9AF03E51C469',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'
  AND "ei"."Name" = 'PK_AIVendorAgreementCredential'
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
  '5926a54f-fc63-4b07-8fab-cf30ff8d120f',
  'EEDF5F17-40E7-4647-81C8-4CD478224CA7',
  'UX_AIVendorAgreementCredential_ActivePerCredential',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([Status]=N''Active'')',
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
      "existing"."EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'
      AND "existing"."Name" = 'UX_AIVendorAgreementCredential_ActivePerCredential'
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
  'e97f2a04-804b-4875-bc43-cf84930bb917',
  "ei"."ID",
  'FCF6E176-D2C6-4215-BE90-7BB857288E93',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'
  AND "ei"."Name" = 'UX_AIVendorAgreementCredential_ActivePerCredential'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );

/* SQL text to sync 2 entity field value row(s) for entity field ID EA156DAF-084B-4676-B405-A58B92CAF651 */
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
    'c62208f7-f96d-4bbb-9bca-c14a81038a2c',
    'EA156DAF-084B-4676-B405-A58B92CAF651',
    1,
    'Custom',
    'Custom',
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
    '6d21b07d-2055-4417-80ff-c1d84e271bac',
    'EA156DAF-084B-4676-B405-A58B92CAF651',
    2,
    'Standard',
    'Standard',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID EA156DAF-084B-4676-B405-A58B92CAF651 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'EA156DAF-084B-4676-B405-A58B92CAF651';
/* SQL text to sync 3 entity field value row(s) for entity field ID AD138BC7-D3EB-41B7-A32B-1FBA60FA65FE */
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
    '09a347fa-8b18-4136-96a4-92c489c1e0d3',
    'AD138BC7-D3EB-41B7-A32B-1FBA60FA65FE',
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
    'd473f926-38ad-4894-ae52-74a547edb753',
    'AD138BC7-D3EB-41B7-A32B-1FBA60FA65FE',
    2,
    'Draft',
    'Draft',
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
    'f4885e68-c55f-4589-882c-467bd5528ee4',
    'AD138BC7-D3EB-41B7-A32B-1FBA60FA65FE',
    3,
    'Ended',
    'Ended',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID AD138BC7-D3EB-41B7-A32B-1FBA60FA65FE */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'AD138BC7-D3EB-41B7-A32B-1FBA60FA65FE';
/* SQL text to sync 3 entity field value row(s) for entity field ID 3E462AE7-F585-455E-ADBB-95DB53A977B1 */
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
    '3e3479dc-13bc-4878-9ddf-79e647fbb0cc',
    '3E462AE7-F585-455E-ADBB-95DB53A977B1',
    1,
    'Memory Only',
    'Memory Only',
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
    '5eeaba5a-e7e9-4d0e-8cc6-2f5a7609af0d',
    '3E462AE7-F585-455E-ADBB-95DB53A977B1',
    2,
    'None',
    'None',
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
    '1dbd94c3-21c7-4206-b14c-5c03ec44fcee',
    '3E462AE7-F585-455E-ADBB-95DB53A977B1',
    3,
    'Persisted',
    'Persisted',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 3E462AE7-F585-455E-ADBB-95DB53A977B1 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '3E462AE7-F585-455E-ADBB-95DB53A977B1';
/* SQL text to sync 3 entity field value row(s) for entity field ID 27B85F30-BF46-4406-AC33-1E86677E3907 */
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
    '2abbb753-2084-4140-a23c-f250e4d289f4',
    '27B85F30-BF46-4406-AC33-1E86677E3907',
    1,
    'Allowed',
    'Allowed',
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
    '607633ad-63df-49d8-934f-494b8b7e1eb0',
    '27B85F30-BF46-4406-AC33-1E86677E3907',
    2,
    'Never',
    'Never',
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
    'ea24f70f-c05a-43c3-b791-0783f7c6a330',
    '27B85F30-BF46-4406-AC33-1E86677E3907',
    3,
    'When Flagged',
    'When Flagged',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 27B85F30-BF46-4406-AC33-1E86677E3907 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '27B85F30-BF46-4406-AC33-1E86677E3907';
/* SQL text to sync 2 entity field value row(s) for entity field ID FA1B3817-CB98-46FA-8C77-7402EB819F55 */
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
    '3e8dc777-c6cd-432f-9c81-1ed081c3e29d',
    'FA1B3817-CB98-46FA-8C77-7402EB819F55',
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
    'c742582e-a989-4e6a-8abf-ba46822aa42f',
    'FA1B3817-CB98-46FA-8C77-7402EB819F55',
    2,
    'Ended',
    'Ended',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID FA1B3817-CB98-46FA-8C77-7402EB819F55 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'FA1B3817-CB98-46FA-8C77-7402EB819F55';
/* SQL text to sync 2 entity field value row(s) for entity field ID D71DB22A-C174-409B-87D7-96563239A455 */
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
    '300058a6-26d3-4818-beb3-61b6a44c9174',
    'D71DB22A-C174-409B-87D7-96563239A455',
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
    'db50d9d0-9f98-41a6-bec5-2ef348de4ec0',
    'D71DB22A-C174-409B-87D7-96563239A455',
    2,
    'Disabled',
    'Disabled',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID D71DB22A-C174-409B-87D7-96563239A455 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'D71DB22A-C174-409B-87D7-96563239A455';
/* SQL text to sync 3 entity field value row(s) for entity field ID D374330D-880C-4143-B5B6-495FBEE0F6E8 */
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
    '3315f3dd-3a75-4e4e-9d12-3fc2ea4b6a5c',
    'D374330D-880C-4143-B5B6-495FBEE0F6E8',
    1,
    'Memory Only',
    'Memory Only',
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
    '47f5c04f-20c9-43eb-9903-680678a54e75',
    'D374330D-880C-4143-B5B6-495FBEE0F6E8',
    2,
    'None',
    'None',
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
    '8f192ea4-79ce-440e-93bb-df0cc147bba8',
    'D374330D-880C-4143-B5B6-495FBEE0F6E8',
    3,
    'Persisted',
    'Persisted',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID D374330D-880C-4143-B5B6-495FBEE0F6E8 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'D374330D-880C-4143-B5B6-495FBEE0F6E8';
/* SQL text to sync 3 entity field value row(s) for entity field ID FA914D2B-89E9-433A-9789-6FEF5DE282CF */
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
    '8dd4bcff-af8b-4977-a342-768e19be4b2f',
    'FA914D2B-89E9-433A-9789-6FEF5DE282CF',
    1,
    'Allowed',
    'Allowed',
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
    '11059ba3-a5b8-45ec-9442-ccc57ebea9aa',
    'FA914D2B-89E9-433A-9789-6FEF5DE282CF',
    2,
    'Never',
    'Never',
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
    '9d2fa84f-9cc7-4ecb-a27d-231674f16d56',
    'FA914D2B-89E9-433A-9789-6FEF5DE282CF',
    3,
    'When Flagged',
    'When Flagged',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID FA914D2B-89E9-433A-9789-6FEF5DE282CF */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'FA914D2B-89E9-433A-9789-6FEF5DE282CF';
/* SQL text to sync 4 entity field value row(s) for entity field ID 2AB93DB8-ACE1-4253-8985-1ED648D8AB8E */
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
    'ddc88734-1b6c-4b9c-8298-5c9fbf184bc7',
    '2AB93DB8-ACE1-4253-8985-1ED648D8AB8E',
    1,
    'Partner-Hosted',
    'Partner-Hosted',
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
    '0672806a-26ae-4344-a870-636b27e04889',
    '2AB93DB8-ACE1-4253-8985-1ED648D8AB8E',
    2,
    'Proxied',
    'Proxied',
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
    'c3cd3cd8-1e83-45c2-b524-97f33274c81f',
    '2AB93DB8-ACE1-4253-8985-1ED648D8AB8E',
    3,
    'Self-Hosted',
    'Self-Hosted',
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
    '30b6d9c5-68e7-49d1-af3b-8e2c6398b503',
    '2AB93DB8-ACE1-4253-8985-1ED648D8AB8E',
    4,
    'Unknown',
    'Unknown',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 2AB93DB8-ACE1-4253-8985-1ED648D8AB8E */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '2AB93DB8-ACE1-4253-8985-1ED648D8AB8E';
/* Create Entity Relationship: MJ: AI Vendors -> MJ: AI Vendor Agreements (One To Many via VendorID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'fccd50ca-423d-4c5b-a59d-8e0498e9118d' OR ("EntityID" = 'D95A17EE-5750-4218-86AD-10F06E4DFBCA' AND "RelatedEntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "RelatedEntityJoinField" = 'VendorID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fccd50ca-423d-4c5b-a59d-8e0498e9118d', 'D95A17EE-5750-4218-86AD-10F06E4DFBCA', '63F9743A-471E-47DC-BF63-15B3541144BC', 'VendorID', 'One To Many', TRUE, TRUE, 12, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '490f93f1-8f22-432b-9873-95d1696bfc50' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "RelatedEntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "RelatedEntityJoinField" = 'AgreementID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('490f93f1-8f22-432b-9873-95d1696bfc50', '63F9743A-471E-47DC-BF63-15B3541144BC', '375A0EF3-712C-4E4D-8357-3712629EDDD9', 'AgreementID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'b6925113-6faa-4704-8ebe-0ca57e7d41a6' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "RelatedEntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "RelatedEntityJoinField" = 'AgreementID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b6925113-6faa-4704-8ebe-0ca57e7d41a6', '63F9743A-471E-47DC-BF63-15B3541144BC', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7', 'AgreementID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'cc5ef4f5-dc81-437b-acb6-b7c11fd520f7' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "RelatedEntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "RelatedEntityJoinField" = 'VendorAgreementTermID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cc5ef4f5-dc81-437b-acb6-b7c11fd520f7', '375A0EF3-712C-4E4D-8357-3712629EDDD9', '7C1C98D0-3978-4CE8-8E3F-C90301E59767', 'VendorAgreementTermID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '9eb7c299-1a8b-4800-878c-6522f9016592' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "RelatedEntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "RelatedEntityJoinField" = 'DeveloperAgreementTermID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9eb7c299-1a8b-4800-878c-6522f9016592', '375A0EF3-712C-4E4D-8357-3712629EDDD9', '7C1C98D0-3978-4CE8-8E3F-C90301E59767', 'DeveloperAgreementTermID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '55ab3cb9-9932-4551-ae85-d230c09de167' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "RelatedEntityJoinField" = 'VerifiedByUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('55ab3cb9-9932-4551-ae85-d230c09de167', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '375A0EF3-712C-4E4D-8357-3712629EDDD9', 'VerifiedByUserID', 'One To Many', TRUE, TRUE, 207, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '2fce3c50-11d8-4dad-9aae-dcea91fb07cc' OR ("EntityID" = 'FD238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "RelatedEntityJoinField" = 'ModelID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2fce3c50-11d8-4dad-9aae-dcea91fb07cc', 'FD238F34-2837-EF11-86D4-6045BDEE16E6', '375A0EF3-712C-4E4D-8357-3712629EDDD9', 'ModelID', 'One To Many', TRUE, TRUE, 35, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'e7ed503a-c240-4b5b-bd5f-70a84a5997b3' OR ("EntityID" = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND "RelatedEntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "RelatedEntityJoinField" = 'CredentialID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e7ed503a-c240-4b5b-bd5f-70a84a5997b3', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7', 'CredentialID', 'One To Many', TRUE, TRUE, 24, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '638ad58b-1961-4755-b50a-8235aaf6cac7' OR ("EntityID" = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND "RelatedEntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "RelatedEntityJoinField" = 'CredentialID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('638ad58b-1961-4755-b50a-8235aaf6cac7', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', '7C1C98D0-3978-4CE8-8E3F-C90301E59767', 'CredentialID', 'One To Many', TRUE, TRUE, 25, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '2d08bca3-6c18-4ae4-9417-0d39ec9f327a' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "RelatedEntityID" = '6AE1BBF0-2085-4D2F-B724-219DC4212026' AND "RelatedEntityJoinField" = 'DefaultPrivacyRequirementID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2d08bca3-6c18-4ae4-9417-0d39ec9f327a', 'AD703F9A-8940-468B-9157-A45DE6A5CD97', '6AE1BBF0-2085-4D2F-B724-219DC4212026', 'DefaultPrivacyRequirementID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'a107140b-b067-4ae6-a5a8-cc6502b83147' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "RelatedEntityID" = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND "RelatedEntityJoinField" = 'PrivacyRequirementID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a107140b-b067-4ae6-a5a8-cc6502b83147', 'AD703F9A-8940-468B-9157-A45DE6A5CD97', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', 'PrivacyRequirementID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'a3b776eb-70ff-4ff0-bda8-6cd1732962a0' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "RelatedEntityID" = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND "RelatedEntityJoinField" = 'PrivacyRequirementID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a3b776eb-70ff-4ff0-bda8-6cd1732962a0', 'AD703F9A-8940-468B-9157-A45DE6A5CD97', '73AD0238-8B56-EF11-991A-6045BDEBA539', 'PrivacyRequirementID', 'One To Many', TRUE, TRUE, 3, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '2f5c3e92-a665-432d-90d1-61510a0c2417' OR ("EntityID" = 'AD703F9A-8940-468B-9157-A45DE6A5CD97' AND "RelatedEntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "RelatedEntityJoinField" = 'PrivacyRequirementID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2f5c3e92-a665-432d-90d1-61510a0c2417', 'AD703F9A-8940-468B-9157-A45DE6A5CD97', '7C1C98D0-3978-4CE8-8E3F-C90301E59767', 'PrivacyRequirementID', 'One To Many', TRUE, TRUE, 4, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '37320481-3183-4867-98e9-647ddd4cbdbc' OR ("EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC' AND "Name" = 'Vendor')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('37320481-3183-4867-98e9-647ddd4cbdbc', '63F9743A-471E-47DC-BF63-15B3541144BC' /* Entity: MJ: AI Vendor Agreements */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '63F9743A-471E-47DC-BF63-15B3541144BC'), 'Vendor', 'Vendor', NULL, 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ffdeeb30-c2f0-49e6-9436-e59a032afb81' OR ("EntityID" = '6AE1BBF0-2085-4D2F-B724-219DC4212026' AND "Name" = 'DefaultPrivacyRequirement')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ffdeeb30-c2f0-49e6-9436-e59a032afb81', '6AE1BBF0-2085-4D2F-B724-219DC4212026' /* Entity: MJ: AI Configurations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6AE1BBF0-2085-4D2F-B724-219DC4212026'), 'DefaultPrivacyRequirement', 'Default Privacy Requirement', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7b61ef47-0a69-4309-82fe-30f147df2e5b' OR ("EntityID" = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND "Name" = 'PrivacyRequirement')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7b61ef47-0a69-4309-82fe-30f147df2e5b', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' /* Entity: MJ: AI Agents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1'), 'PrivacyRequirement', 'Privacy Requirement', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1662ce87-1c87-4be6-b04e-7ea2d92a4428' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'Agreement')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1662ce87-1c87-4be6-b04e-7ea2d92a4428', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'Agreement', 'Agreement', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '17eefbf1-199d-45a1-a43d-93baa84932df' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'Model')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('17eefbf1-199d-45a1-a43d-93baa84932df', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'Model', 'Model', NULL, 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4beddacc-f4f6-478d-9aa3-20003d9680ec' OR ("EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9' AND "Name" = 'VerifiedByUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4beddacc-f4f6-478d-9aa3-20003d9680ec', '375A0EF3-712C-4E4D-8357-3712629EDDD9' /* Entity: MJ: AI Vendor Agreement Terms */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '375A0EF3-712C-4E4D-8357-3712629EDDD9'), 'VerifiedByUser', 'Verified By User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6b28e511-bd2d-4a58-9510-030219471a79' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = 'Agreement')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6b28e511-bd2d-4a58-9510-030219471a79', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), 'Agreement', 'Agreement', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'af9f92bc-e659-474e-bd34-3b7ee21a7476' OR ("EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' AND "Name" = 'Credential')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('af9f92bc-e659-474e-bd34-3b7ee21a7476', 'EEDF5F17-40E7-4647-81C8-4CD478224CA7' /* Entity: MJ: AI Vendor Agreement Credentials */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'EEDF5F17-40E7-4647-81C8-4CD478224CA7'), 'Credential', 'Credential', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f3253dc0-5fe9-4252-89d1-995a2b3350a3' OR ("EntityID" = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND "Name" = 'PrivacyRequirement')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f3253dc0-5fe9-4252-89d1-995a2b3350a3', '73AD0238-8B56-EF11-991A-6045BDEBA539' /* Entity: MJ: AI Prompts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '73AD0238-8B56-EF11-991A-6045BDEBA539'), 'PrivacyRequirement', 'Privacy Requirement', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'de6a3e7c-a91b-441e-87c8-3ccf7985bada' OR ("EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "Name" = 'Credential')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('de6a3e7c-a91b-441e-87c8-3ccf7985bada', '7C1C98D0-3978-4CE8-8E3F-C90301E59767' /* Entity: MJ: AI Prompt Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767'), 'Credential', 'Credential', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1d9ba623-440b-4a23-a5aa-087e8f052c2a' OR ("EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "Name" = 'PrivacyRequirement')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1d9ba623-440b-4a23-a5aa-087e8f052c2a', '7C1C98D0-3978-4CE8-8E3F-C90301E59767' /* Entity: MJ: AI Prompt Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767'), 'PrivacyRequirement', 'Privacy Requirement', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Model Vendors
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
          AND t.relname = 'AIModelVendor'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ModelID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_model_vendor_model_id"
            ON "__mj"."AIModelVendor" ("ModelID");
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
          AND t.relname = 'AIModelVendor'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'VendorID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_model_vendor_vendor_id"
            ON "__mj"."AIModelVendor" ("VendorID");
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
          AND t.relname = 'AIModelVendor'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_model_vendor_type_id"
            ON "__mj"."AIModelVendor" ("TypeID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Model Vendors
-- Item: vwAIModelVendors
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Model Vendors
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIModelVendor
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIModelVendors"
AS
SELECT
    a.*,
    MJAIModel_ModelID."Name" AS "Model",
    MJAIVendor_VendorID."Name" AS "Vendor",
    MJAIVendorTypeDefinition_TypeID."Name" AS "Type"
FROM
    "__mj"."AIModelVendor" AS a
LEFT OUTER JOIN
    "__mj"."AIModel" AS MJAIModel_ModelID
  ON
    "a"."ModelID" = MJAIModel_ModelID."ID"
LEFT OUTER JOIN
    "__mj"."AIVendor" AS MJAIVendor_VendorID
  ON
    "a"."VendorID" = MJAIVendor_VendorID."ID"
LEFT OUTER JOIN
    "__mj"."AIVendorTypeDefinition" AS MJAIVendorTypeDefinition_TypeID
  ON
    "a"."TypeID" = MJAIVendorTypeDefinition_TypeID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_target_grants TEXT[];
  v_target_comment TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner), pg_catalog.obj_description(c.oid, 'pg_class'),
      ARRAY(
        SELECT 'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
        FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
        WHERE g.grantee <> c.relowner
        ORDER BY g.grantee, g.privilege_type
      )
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name, v_target_comment, v_target_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIModelVendors'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIModelVendors', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIModelVendors'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIModelVendors');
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
    comment     TEXT,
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
        AND tc.relname = 'vwAIModelVendors'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment, depth)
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
      pg_catalog.obj_description(dc.oid, 'pg_class'),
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
                           AND tc.relname = 'vwAIModelVendors'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAIModelVendors', v_target_owner_name) AS label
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
      '__mj', 'vwAIModelVendors', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAIModelVendors" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAIModelVendors', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIModelVendors', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIModelVendors'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIModelVendors');
  END IF;

  -- Give the target back the grants and comment that the drop removed, without what default
  -- privileges added. CodeGen's own GRANTs, which follow the block, cover only the roles it knows.
  FOR v_revoke_grantee IN
    SELECT DISTINCT g.grantee
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
    WHERE n.nspname = '__mj'
      AND c.relname = 'vwAIModelVendors'
      AND g.grantee <> c.relowner
  LOOP
    IF v_revoke_grantee = 0 THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', '__mj', 'vwAIModelVendors');
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', '__mj', 'vwAIModelVendors', pg_catalog.pg_get_userbyid(v_revoke_grantee));
    END IF;
  END LOOP;
  FOREACH v_grant_stmt IN ARRAY COALESCE(v_target_grants, ARRAY[]::TEXT[]) LOOP
    EXECUTE v_grant_stmt;
  END LOOP;
  IF v_target_comment IS NOT NULL THEN
    EXECUTE format('COMMENT ON VIEW %I.%I IS %L', '__mj', 'vwAIModelVendors', v_target_comment);
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment FROM _vw_regen_deps ORDER BY depth, view_name LOOP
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

    IF rec.comment IS NOT NULL AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format('COMMENT ON %s %I.%I IS %L', CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END, rec.schema_name, rec.view_name, rec.comment);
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIModelVendors" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIModelVendors" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIModelVendors" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIModelVendors" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIModelVendors" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIModelVendors" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIModelVendors" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AIModelVendor" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAIModelVendors'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIModelVendor" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIModelVendor" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIModelVendor" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Model Vendors
-- Item: spCreateAIModelVendor
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIModelVendor
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIModelVendor'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIModelVendor"(
    p_id UUID DEFAULT NULL,
    p_modelid UUID DEFAULT NULL,
    p_vendorid UUID DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_driverclass_clear boolean DEFAULT false,
    p_driverclass varchar(100) DEFAULT NULL,
    p_driverimportpath_clear boolean DEFAULT false,
    p_driverimportpath varchar(255) DEFAULT NULL,
    p_apiname_clear boolean DEFAULT false,
    p_apiname varchar(100) DEFAULT NULL,
    p_maxinputtokens_clear boolean DEFAULT false,
    p_maxinputtokens int DEFAULT NULL,
    p_maxoutputtokens_clear boolean DEFAULT false,
    p_maxoutputtokens int DEFAULT NULL,
    p_supportedresponseformats varchar(100) DEFAULT NULL,
    p_supportseffortlevel BOOLEAN DEFAULT NULL,
    p_supportsstreaming BOOLEAN DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_supportsprefill_clear boolean DEFAULT false,
    p_supportsprefill BOOLEAN DEFAULT NULL,
    p_prefillfallbacktext_clear boolean DEFAULT false,
    p_prefillfallbacktext TEXT DEFAULT NULL,
    p_modelconfiguration_clear boolean DEFAULT false,
    p_modelconfiguration TEXT DEFAULT NULL,
    p_hostingtype varchar(30) DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIModelVendors" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIModelVendor"
        (
            "ID",
            "ModelID",
                "VendorID",
                "Priority",
                "Status",
                "DriverClass",
                "DriverImportPath",
                "APIName",
                "MaxInputTokens",
                "MaxOutputTokens",
                "SupportedResponseFormats",
                "SupportsEffortLevel",
                "SupportsStreaming",
                "TypeID",
                "SupportsPrefill",
                "PrefillFallbackText",
                "ModelConfiguration",
                "HostingType"
        )
    VALUES
        (
            v_new_id,
            p_modelid,
                p_vendorid,
                COALESCE(p_priority, 0),
                COALESCE(p_status, 'Active'),
                CASE WHEN p_driverclass_clear = true THEN NULL ELSE COALESCE(p_driverclass, NULL) END,
                CASE WHEN p_driverimportpath_clear = true THEN NULL ELSE COALESCE(p_driverimportpath, NULL) END,
                CASE WHEN p_apiname_clear = true THEN NULL ELSE COALESCE(p_apiname, NULL) END,
                CASE WHEN p_maxinputtokens_clear = true THEN NULL ELSE COALESCE(p_maxinputtokens, NULL) END,
                CASE WHEN p_maxoutputtokens_clear = true THEN NULL ELSE COALESCE(p_maxoutputtokens, NULL) END,
                COALESCE(p_supportedresponseformats, 'Any'),
                COALESCE(p_supportseffortlevel, FALSE),
                COALESCE(p_supportsstreaming, FALSE),
                p_typeid,
                CASE WHEN p_supportsprefill_clear = true THEN NULL ELSE COALESCE(p_supportsprefill, NULL) END,
                CASE WHEN p_prefillfallbacktext_clear = true THEN NULL ELSE COALESCE(p_prefillfallbacktext, NULL) END,
                CASE WHEN p_modelconfiguration_clear = true THEN NULL ELSE COALESCE(p_modelconfiguration, NULL) END,
                COALESCE(p_hostingtype, 'Unknown')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIModelVendors"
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
          AND p.proname = 'spCreateAIModelVendor'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."AIModelVendor" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AIModelVendor" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIModelVendor" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIModelVendor" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIModelVendor" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIModelVendor" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIModelVendor" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIModelVendor" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Model Vendors
-- Item: spUpdateAIModelVendor
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIModelVendor
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIModelVendor'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIModelVendor"(
    p_id UUID,
    p_modelid UUID DEFAULT NULL,
    p_vendorid UUID DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_driverclass_clear boolean DEFAULT false,
    p_driverclass varchar(100) DEFAULT NULL,
    p_driverimportpath_clear boolean DEFAULT false,
    p_driverimportpath varchar(255) DEFAULT NULL,
    p_apiname_clear boolean DEFAULT false,
    p_apiname varchar(100) DEFAULT NULL,
    p_maxinputtokens_clear boolean DEFAULT false,
    p_maxinputtokens int DEFAULT NULL,
    p_maxoutputtokens_clear boolean DEFAULT false,
    p_maxoutputtokens int DEFAULT NULL,
    p_supportedresponseformats varchar(100) DEFAULT NULL,
    p_supportseffortlevel BOOLEAN DEFAULT NULL,
    p_supportsstreaming BOOLEAN DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_supportsprefill_clear boolean DEFAULT false,
    p_supportsprefill BOOLEAN DEFAULT NULL,
    p_prefillfallbacktext_clear boolean DEFAULT false,
    p_prefillfallbacktext TEXT DEFAULT NULL,
    p_modelconfiguration_clear boolean DEFAULT false,
    p_modelconfiguration TEXT DEFAULT NULL,
    p_hostingtype varchar(30) DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIModelVendors" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIModelVendor"
    SET
        "ModelID" = COALESCE(p_modelid, "ModelID"),
        "VendorID" = COALESCE(p_vendorid, "VendorID"),
        "Priority" = COALESCE(p_priority, "Priority"),
        "Status" = COALESCE(p_status, "Status"),
        "DriverClass" = CASE WHEN p_driverclass_clear = true THEN NULL ELSE COALESCE(p_driverclass, "DriverClass") END,
        "DriverImportPath" = CASE WHEN p_driverimportpath_clear = true THEN NULL ELSE COALESCE(p_driverimportpath, "DriverImportPath") END,
        "APIName" = CASE WHEN p_apiname_clear = true THEN NULL ELSE COALESCE(p_apiname, "APIName") END,
        "MaxInputTokens" = CASE WHEN p_maxinputtokens_clear = true THEN NULL ELSE COALESCE(p_maxinputtokens, "MaxInputTokens") END,
        "MaxOutputTokens" = CASE WHEN p_maxoutputtokens_clear = true THEN NULL ELSE COALESCE(p_maxoutputtokens, "MaxOutputTokens") END,
        "SupportedResponseFormats" = COALESCE(p_supportedresponseformats, "SupportedResponseFormats"),
        "SupportsEffortLevel" = COALESCE(p_supportseffortlevel, "SupportsEffortLevel"),
        "SupportsStreaming" = COALESCE(p_supportsstreaming, "SupportsStreaming"),
        "TypeID" = COALESCE(p_typeid, "TypeID"),
        "SupportsPrefill" = CASE WHEN p_supportsprefill_clear = true THEN NULL ELSE COALESCE(p_supportsprefill, "SupportsPrefill") END,
        "PrefillFallbackText" = CASE WHEN p_prefillfallbacktext_clear = true THEN NULL ELSE COALESCE(p_prefillfallbacktext, "PrefillFallbackText") END,
        "ModelConfiguration" = CASE WHEN p_modelconfiguration_clear = true THEN NULL ELSE COALESCE(p_modelconfiguration, "ModelConfiguration") END,
        "HostingType" = COALESCE(p_hostingtype, "HostingType"),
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
    SELECT * FROM "__mj"."vwAIModelVendors"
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
          AND p.proname = 'spUpdateAIModelVendor'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AIModelVendor" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AIModelVendor" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIModelVendor" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIModelVendor" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "ModelID", "VendorID", "Priority", "Status", "DriverClass", "DriverImportPath", "APIName", "MaxInputTokens", "MaxOutputTokens", "SupportedResponseFormats", "SupportsEffortLevel", "SupportsStreaming", "TypeID", "SupportsPrefill", "PrefillFallbackText", "ModelConfiguration", "HostingType") ON TABLE "__mj"."AIModelVendor" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIModelVendor" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIModelVendor" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "ModelID", "VendorID", "Priority", "Status", "DriverClass", "DriverImportPath", "APIName", "MaxInputTokens", "MaxOutputTokens", "SupportedResponseFormats", "SupportsEffortLevel", "SupportsStreaming", "TypeID", "SupportsPrefill", "PrefillFallbackText", "ModelConfiguration", "HostingType") ON TABLE "__mj"."AIModelVendor" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIModelVendor table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_model_vendor"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_model_vendor" ON "__mj"."AIModelVendor";

CREATE TRIGGER "trg_update_ai_model_vendor"
BEFORE UPDATE ON "__mj"."AIModelVendor"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_model_vendor"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Model Vendors
-- Item: spDeleteAIModelVendor
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIModelVendor
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIModelVendor'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIModelVendor"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AIModelVendor"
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
          AND p.proname = 'spDeleteAIModelVendor'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."AIModelVendor" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIModelVendor" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIModelVendor" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIModelVendor" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIModelVendor" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIModelVendor" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIModelVendor" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIModelVendor" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Privacy Requirements
-- Item: Index for Foreign Keys
-- ============================================================


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Privacy Requirements
-- Item: vwAIPrivacyRequirements
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Privacy Requirements
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIPrivacyRequirement
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIPrivacyRequirements"
AS
SELECT
    a.*
FROM
    "__mj"."AIPrivacyRequirement" AS a
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_target_grants TEXT[];
  v_target_comment TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner), pg_catalog.obj_description(c.oid, 'pg_class'),
      ARRAY(
        SELECT 'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
        FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
        WHERE g.grantee <> c.relowner
        ORDER BY g.grantee, g.privilege_type
      )
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name, v_target_comment, v_target_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIPrivacyRequirements'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIPrivacyRequirements', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIPrivacyRequirements'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIPrivacyRequirements');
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
    comment     TEXT,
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
        AND tc.relname = 'vwAIPrivacyRequirements'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment, depth)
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
      pg_catalog.obj_description(dc.oid, 'pg_class'),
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
                           AND tc.relname = 'vwAIPrivacyRequirements'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAIPrivacyRequirements', v_target_owner_name) AS label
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
      '__mj', 'vwAIPrivacyRequirements', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAIPrivacyRequirements" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAIPrivacyRequirements', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIPrivacyRequirements', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIPrivacyRequirements'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIPrivacyRequirements');
  END IF;

  -- Give the target back the grants and comment that the drop removed, without what default
  -- privileges added. CodeGen's own GRANTs, which follow the block, cover only the roles it knows.
  FOR v_revoke_grantee IN
    SELECT DISTINCT g.grantee
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
    WHERE n.nspname = '__mj'
      AND c.relname = 'vwAIPrivacyRequirements'
      AND g.grantee <> c.relowner
  LOOP
    IF v_revoke_grantee = 0 THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', '__mj', 'vwAIPrivacyRequirements');
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', '__mj', 'vwAIPrivacyRequirements', pg_catalog.pg_get_userbyid(v_revoke_grantee));
    END IF;
  END LOOP;
  FOREACH v_grant_stmt IN ARRAY COALESCE(v_target_grants, ARRAY[]::TEXT[]) LOOP
    EXECUTE v_grant_stmt;
  END LOOP;
  IF v_target_comment IS NOT NULL THEN
    EXECUTE format('COMMENT ON VIEW %I.%I IS %L', '__mj', 'vwAIPrivacyRequirements', v_target_comment);
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment FROM _vw_regen_deps ORDER BY depth, view_name LOOP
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

    IF rec.comment IS NOT NULL AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format('COMMENT ON %s %I.%I IS %L', CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END, rec.schema_name, rec.view_name, rec.comment);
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIPrivacyRequirements" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIPrivacyRequirements" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIPrivacyRequirements" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIPrivacyRequirements" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIPrivacyRequirements" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIPrivacyRequirements" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AIPrivacyRequirement" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE SELECT ON TABLE "__mj"."AIPrivacyRequirement" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAIPrivacyRequirements'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Privacy Requirements
-- Item: spCreateAIPrivacyRequirement
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIPrivacyRequirement
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIPrivacyRequirement'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIPrivacyRequirement"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_maxretentiondays_clear boolean DEFAULT false,
    p_maxretentiondays int DEFAULT NULL,
    p_maxcachestorage_clear boolean DEFAULT false,
    p_maxcachestorage varchar(30) DEFAULT NULL,
    p_allowtraining BOOLEAN DEFAULT NULL,
    p_maxhumanreview_clear boolean DEFAULT false,
    p_maxhumanreview varchar(30) DEFAULT NULL,
    p_allowcontentrights BOOLEAN DEFAULT NULL,
    p_allowpartnerhosted BOOLEAN DEFAULT NULL,
    p_allowproxied BOOLEAN DEFAULT NULL,
    p_allowvendoraddonfeatures BOOLEAN DEFAULT NULL,
    p_requirecredentialagreement BOOLEAN DEFAULT NULL,
    p_maxtermagedays_clear boolean DEFAULT false,
    p_maxtermagedays int DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIPrivacyRequirements" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIPrivacyRequirement"
        (
            "ID",
            "Name",
                "Description",
                "Status",
                "MaxRetentionDays",
                "MaxCacheStorage",
                "AllowTraining",
                "MaxHumanReview",
                "AllowContentRights",
                "AllowPartnerHosted",
                "AllowProxied",
                "AllowVendorAddOnFeatures",
                "RequireCredentialAgreement",
                "MaxTermAgeDays",
                "Configuration"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_status, 'Active'),
                CASE WHEN p_maxretentiondays_clear = true THEN NULL ELSE COALESCE(p_maxretentiondays, NULL) END,
                CASE WHEN p_maxcachestorage_clear = true THEN NULL ELSE COALESCE(p_maxcachestorage, NULL) END,
                COALESCE(p_allowtraining, FALSE),
                CASE WHEN p_maxhumanreview_clear = true THEN NULL ELSE COALESCE(p_maxhumanreview, NULL) END,
                COALESCE(p_allowcontentrights, FALSE),
                COALESCE(p_allowpartnerhosted, FALSE),
                COALESCE(p_allowproxied, FALSE),
                COALESCE(p_allowvendoraddonfeatures, FALSE),
                COALESCE(p_requirecredentialagreement, FALSE),
                CASE WHEN p_maxtermagedays_clear = true THEN NULL ELSE COALESCE(p_maxtermagedays, NULL) END,
                CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIPrivacyRequirements"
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
          AND p.proname = 'spCreateAIPrivacyRequirement'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."AIPrivacyRequirement" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AIPrivacyRequirement" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIPrivacyRequirement" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIPrivacyRequirement" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Privacy Requirements
-- Item: spUpdateAIPrivacyRequirement
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIPrivacyRequirement
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIPrivacyRequirement'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIPrivacyRequirement"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_maxretentiondays_clear boolean DEFAULT false,
    p_maxretentiondays int DEFAULT NULL,
    p_maxcachestorage_clear boolean DEFAULT false,
    p_maxcachestorage varchar(30) DEFAULT NULL,
    p_allowtraining BOOLEAN DEFAULT NULL,
    p_maxhumanreview_clear boolean DEFAULT false,
    p_maxhumanreview varchar(30) DEFAULT NULL,
    p_allowcontentrights BOOLEAN DEFAULT NULL,
    p_allowpartnerhosted BOOLEAN DEFAULT NULL,
    p_allowproxied BOOLEAN DEFAULT NULL,
    p_allowvendoraddonfeatures BOOLEAN DEFAULT NULL,
    p_requirecredentialagreement BOOLEAN DEFAULT NULL,
    p_maxtermagedays_clear boolean DEFAULT false,
    p_maxtermagedays int DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIPrivacyRequirements" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIPrivacyRequirement"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "Status" = COALESCE(p_status, "Status"),
        "MaxRetentionDays" = CASE WHEN p_maxretentiondays_clear = true THEN NULL ELSE COALESCE(p_maxretentiondays, "MaxRetentionDays") END,
        "MaxCacheStorage" = CASE WHEN p_maxcachestorage_clear = true THEN NULL ELSE COALESCE(p_maxcachestorage, "MaxCacheStorage") END,
        "AllowTraining" = COALESCE(p_allowtraining, "AllowTraining"),
        "MaxHumanReview" = CASE WHEN p_maxhumanreview_clear = true THEN NULL ELSE COALESCE(p_maxhumanreview, "MaxHumanReview") END,
        "AllowContentRights" = COALESCE(p_allowcontentrights, "AllowContentRights"),
        "AllowPartnerHosted" = COALESCE(p_allowpartnerhosted, "AllowPartnerHosted"),
        "AllowProxied" = COALESCE(p_allowproxied, "AllowProxied"),
        "AllowVendorAddOnFeatures" = COALESCE(p_allowvendoraddonfeatures, "AllowVendorAddOnFeatures"),
        "RequireCredentialAgreement" = COALESCE(p_requirecredentialagreement, "RequireCredentialAgreement"),
        "MaxTermAgeDays" = CASE WHEN p_maxtermagedays_clear = true THEN NULL ELSE COALESCE(p_maxtermagedays, "MaxTermAgeDays") END,
        "Configuration" = CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, "Configuration") END,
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
    SELECT * FROM "__mj"."vwAIPrivacyRequirements"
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
          AND p.proname = 'spUpdateAIPrivacyRequirement'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AIPrivacyRequirement" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AIPrivacyRequirement" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIPrivacyRequirement" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "Status", "MaxRetentionDays", "MaxCacheStorage", "AllowTraining", "MaxHumanReview", "AllowContentRights", "AllowPartnerHosted", "AllowProxied", "AllowVendorAddOnFeatures", "RequireCredentialAgreement", "MaxTermAgeDays", "Configuration") ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIPrivacyRequirement" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "Status", "MaxRetentionDays", "MaxCacheStorage", "AllowTraining", "MaxHumanReview", "AllowContentRights", "AllowPartnerHosted", "AllowProxied", "AllowVendorAddOnFeatures", "RequireCredentialAgreement", "MaxTermAgeDays", "Configuration") ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIPrivacyRequirement table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_privacy_requirement"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_privacy_requirement" ON "__mj"."AIPrivacyRequirement";

CREATE TRIGGER "trg_update_ai_privacy_requirement"
BEFORE UPDATE ON "__mj"."AIPrivacyRequirement"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_privacy_requirement"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Privacy Requirements
-- Item: spDeleteAIPrivacyRequirement
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIPrivacyRequirement
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIPrivacyRequirement'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIPrivacyRequirement"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AIPrivacyRequirement"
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
          AND p.proname = 'spDeleteAIPrivacyRequirement'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."AIPrivacyRequirement" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIPrivacyRequirement" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIPrivacyRequirement" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIPrivacyRequirement" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIPrivacyRequirement" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_prompt_id"
            ON "__mj"."AIPromptRun" ("PromptID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ModelID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_model_id"
            ON "__mj"."AIPromptRun" ("ModelID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'VendorID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_vendor_id"
            ON "__mj"."AIPromptRun" ("VendorID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_agent_id"
            ON "__mj"."AIPromptRun" ("AgentID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ConfigurationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_configuration_id"
            ON "__mj"."AIPromptRun" ("ConfigurationID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_parent_id"
            ON "__mj"."AIPromptRun" ("ParentID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OriginalModelID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_original_model_id"
            ON "__mj"."AIPromptRun" ("OriginalModelID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RerunFromPromptRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_rerun_from_prompt_run_id"
            ON "__mj"."AIPromptRun" ("RerunFromPromptRunID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'JudgeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_judge_id"
            ON "__mj"."AIPromptRun" ("JudgeID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ChildPromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_child_prompt_id"
            ON "__mj"."AIPromptRun" ("ChildPromptID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TestRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_test_run_id"
            ON "__mj"."AIPromptRun" ("TestRunID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UsageTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_usage_type_id"
            ON "__mj"."AIPromptRun" ("UsageTypeID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_user_id"
            ON "__mj"."AIPromptRun" ("UserID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CredentialID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_credential_id"
            ON "__mj"."AIPromptRun" ("CredentialID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PrivacyRequirementID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_privacy_requirement_id"
            ON "__mj"."AIPromptRun" ("PrivacyRequirementID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'VendorAgreementTermID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_vendor_agreement_term_id"
            ON "__mj"."AIPromptRun" ("VendorAgreementTermID");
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
          AND t.relname = 'AIPromptRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DeveloperAgreementTermID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_run_developer_agreement_term_id"
            ON "__mj"."AIPromptRun" ("DeveloperAgreementTermID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: fn_ai_prompt_run_parent_id_get_hierarchy_meta
-- ============================================================

------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: AIPromptRun.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_prompt_run_parent_id_get_hierarchy_meta"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS TABLE (
    "RootID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIPromptRun"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.depth + 1 AS depth,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIPromptRun" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.depth < 100
    )
    SELECT
        a."ID" AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM "__mj"."AIPromptRun"
        WHERE "ParentID" = p_record_id
    ) ch
    WHERE
        a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: fn_ai_prompt_run_parent_id_get_descendants
-- ============================================================

------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: AIPromptRun.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_prompt_run_parent_id_get_descendants"(
    p_root_id UUID,
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            "ID",
            "ParentID",
            0 AS relative_depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIPromptRun"
        WHERE
            "ID" = p_root_id

        UNION ALL

        SELECT
            c."ID",
            c."ParentID",
            p.relative_depth + 1 AS relative_depth,
            p.path || c."ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIPromptRun" c
        INNER JOIN
            cte_descendants p ON c."ParentID" = p."ID"
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d."ID" AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM "__mj"."AIPromptRun" WHERE "ParentID" = d."ID"))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM "__mj"."AIPromptRun" WHERE "ParentID" = d."ID") AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: fn_ai_prompt_run_parent_id_get_ancestors
-- ============================================================

------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: AIPromptRun.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_prompt_run_parent_id_get_ancestors"(
    p_record_id UUID
) RETURNS TABLE (
    "ID" UUID,
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS level_up,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIPromptRun"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.level_up + 1 AS level_up,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIPromptRun" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.level_up < 100
    )
    SELECT
        a."ID" AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: fn_ai_prompt_run_parent_id_get_root_id
-- ============================================================

------------------------------------------------------------
----- ROOT ID FUNCTION FOR: AIPromptRun.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_prompt_run_parent_id_get_root_id"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS UUID AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            "ID",
            "ParentID",
            "ID" AS root_parent_id,
            0 AS depth
        FROM
            "__mj"."AIPromptRun"
        WHERE
            "ID" = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c."ID",
            c."ParentID",
            c."ID" AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            "__mj"."AIPromptRun" c
        INNER JOIN
            cte_root_parent p ON c."ID" = p."ParentID"
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE "ParentID" IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: vwAIPromptRuns
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Prompt Runs
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIPromptRun
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIPromptRuns"
AS
SELECT
    a.*,
    MJAIPrompt_PromptID."Name" AS "Prompt",
    MJAIModel_ModelID."Name" AS "Model",
    MJAIVendor_VendorID."Name" AS "Vendor",
    MJAIAgent_AgentID."Name" AS "Agent",
    MJAIConfiguration_ConfigurationID."Name" AS "Configuration",
    MJAIPromptRun_ParentID."RunName" AS "Parent",
    MJAIModel_OriginalModelID."Name" AS "OriginalModel",
    MJAIPromptRun_RerunFromPromptRunID."RunName" AS "RerunFromPromptRun",
    MJAIPrompt_JudgeID."Name" AS "Judge",
    MJAIPrompt_ChildPromptID."Name" AS "ChildPrompt",
    MJTestRun_TestRunID."Test" AS "TestRun",
    MJAIUsageType_UsageTypeID."Name" AS "UsageType",
    MJUser_UserID."Name" AS "User",
    MJCredential_CredentialID."Name" AS "Credential",
    MJAIPrivacyRequirement_PrivacyRequirementID."Name" AS "PrivacyRequirement",
    hier_ParentID."RootID" AS "RootParentID",
    hier_ParentID."Depth" AS "ParentIDDepth",
    hier_ParentID."Path" AS "ParentIDPath",
    hier_ParentID."IsLeaf" AS "ParentIDIsLeaf",
    hier_ParentID."ChildCount" AS "ParentIDChildCount"
FROM
    "__mj"."AIPromptRun" AS a
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_PromptID
  ON
    "a"."PromptID" = MJAIPrompt_PromptID."ID"
LEFT OUTER JOIN
    "__mj"."AIModel" AS MJAIModel_ModelID
  ON
    "a"."ModelID" = MJAIModel_ModelID."ID"
LEFT OUTER JOIN
    "__mj"."AIVendor" AS MJAIVendor_VendorID
  ON
    "a"."VendorID" = MJAIVendor_VendorID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_AgentID
  ON
    "a"."AgentID" = MJAIAgent_AgentID."ID"
LEFT OUTER JOIN
    "__mj"."AIConfiguration" AS MJAIConfiguration_ConfigurationID
  ON
    "a"."ConfigurationID" = MJAIConfiguration_ConfigurationID."ID"
LEFT OUTER JOIN
    "__mj"."AIPromptRun" AS MJAIPromptRun_ParentID
  ON
    "a"."ParentID" = MJAIPromptRun_ParentID."ID"
LEFT OUTER JOIN
    "__mj"."AIModel" AS MJAIModel_OriginalModelID
  ON
    "a"."OriginalModelID" = MJAIModel_OriginalModelID."ID"
LEFT OUTER JOIN
    "__mj"."AIPromptRun" AS MJAIPromptRun_RerunFromPromptRunID
  ON
    "a"."RerunFromPromptRunID" = MJAIPromptRun_RerunFromPromptRunID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_JudgeID
  ON
    "a"."JudgeID" = MJAIPrompt_JudgeID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_ChildPromptID
  ON
    "a"."ChildPromptID" = MJAIPrompt_ChildPromptID."ID"
LEFT OUTER JOIN
    "__mj"."vwTestRuns" AS MJTestRun_TestRunID
  ON
    "a"."TestRunID" = MJTestRun_TestRunID."ID"
LEFT OUTER JOIN
    "__mj"."AIUsageType" AS MJAIUsageType_UsageTypeID
  ON
    "a"."UsageTypeID" = MJAIUsageType_UsageTypeID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "a"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."Credential" AS MJCredential_CredentialID
  ON
    "a"."CredentialID" = MJCredential_CredentialID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrivacyRequirement" AS MJAIPrivacyRequirement_PrivacyRequirementID
  ON
    "a"."PrivacyRequirementID" = MJAIPrivacyRequirement_PrivacyRequirementID."ID"

LEFT JOIN LATERAL "__mj"."fn_ai_prompt_run_parent_id_get_hierarchy_meta"(a."ID", a."ParentID") AS hier_ParentID ON true
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_target_grants TEXT[];
  v_target_comment TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner), pg_catalog.obj_description(c.oid, 'pg_class'),
      ARRAY(
        SELECT 'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
        FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
        WHERE g.grantee <> c.relowner
        ORDER BY g.grantee, g.privilege_type
      )
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name, v_target_comment, v_target_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIPromptRuns'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIPromptRuns', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIPromptRuns'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIPromptRuns');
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
    comment     TEXT,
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
        AND tc.relname = 'vwAIPromptRuns'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment, depth)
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
      pg_catalog.obj_description(dc.oid, 'pg_class'),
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
                           AND tc.relname = 'vwAIPromptRuns'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAIPromptRuns', v_target_owner_name) AS label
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
      '__mj', 'vwAIPromptRuns', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAIPromptRuns" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAIPromptRuns', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIPromptRuns', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIPromptRuns'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIPromptRuns');
  END IF;

  -- Give the target back the grants and comment that the drop removed, without what default
  -- privileges added. CodeGen's own GRANTs, which follow the block, cover only the roles it knows.
  FOR v_revoke_grantee IN
    SELECT DISTINCT g.grantee
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
    WHERE n.nspname = '__mj'
      AND c.relname = 'vwAIPromptRuns'
      AND g.grantee <> c.relowner
  LOOP
    IF v_revoke_grantee = 0 THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', '__mj', 'vwAIPromptRuns');
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', '__mj', 'vwAIPromptRuns', pg_catalog.pg_get_userbyid(v_revoke_grantee));
    END IF;
  END LOOP;
  FOREACH v_grant_stmt IN ARRAY COALESCE(v_target_grants, ARRAY[]::TEXT[]) LOOP
    EXECUTE v_grant_stmt;
  END LOOP;
  IF v_target_comment IS NOT NULL THEN
    EXECUTE format('COMMENT ON VIEW %I.%I IS %L', '__mj', 'vwAIPromptRuns', v_target_comment);
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment FROM _vw_regen_deps ORDER BY depth, view_name LOOP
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

    IF rec.comment IS NOT NULL AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format('COMMENT ON %s %I.%I IS %L', CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END, rec.schema_name, rec.view_name, rec.comment);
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIPromptRuns" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIPromptRuns" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIPromptRuns" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIPromptRuns" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIPromptRuns" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIPromptRuns" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIPromptRuns" TO "cdp_UI"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AIPromptRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAIPromptRuns'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIPromptRun" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIPromptRun" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIPromptRun" TO "cdp_UI"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: spCreateAIPromptRun
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIPromptRun (JSON-arg shape)
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIPromptRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIPromptRun"(p_data JSONB)
RETURNS TABLE("ID" UUID, "__mj_CreatedAt" TIMESTAMPTZ, "__mj_UpdatedAt" TIMESTAMPTZ)
AS $$
#variable_conflict use_column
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

    -- Build column / value lists from keys present in p_data. Absent keys are
    -- omitted entirely so the column's DEFAULT applies (matching the typed-arg
    -- sproc's default-substitution semantics).
    FOREACH v_field_name IN ARRAY ARRAY['PromptID', 'ModelID', 'VendorID', 'AgentID', 'ConfigurationID', 'RunAt', 'CompletedAt', 'ExecutionTimeMS', 'Messages', 'Result', 'TokensUsed', 'TokensPrompt', 'TokensCompletion', 'TotalCost', 'Success', 'ErrorMessage', 'ParentID', 'RunType', 'ExecutionOrder', 'Cost', 'CostCurrency', 'TokensUsedRollup', 'TokensPromptRollup', 'TokensCompletionRollup', 'Temperature', 'TopP', 'TopK', 'MinP', 'FrequencyPenalty', 'PresencePenalty', 'Seed', 'StopSequences', 'ResponseFormat', 'LogProbs', 'TopLogProbs', 'DescendantCost', 'ValidationAttemptCount', 'SuccessfulValidationCount', 'FinalValidationPassed', 'ValidationBehavior', 'RetryStrategy', 'MaxRetriesConfigured', 'FinalValidationError', 'ValidationErrorCount', 'CommonValidationError', 'FirstAttemptAt', 'LastAttemptAt', 'TotalRetryDurationMS', 'ValidationAttempts', 'ValidationSummary', 'FailoverAttempts', 'FailoverErrors', 'FailoverDurations', 'OriginalModelID', 'OriginalRequestStartTime', 'TotalFailoverDuration', 'RerunFromPromptRunID', 'ModelSelection', 'Status', 'Cancelled', 'CancellationReason', 'ModelPowerRank', 'SelectionStrategy', 'CacheHit', 'CacheKey', 'JudgeID', 'JudgeScore', 'WasSelectedResult', 'StreamingEnabled', 'FirstTokenTime', 'ErrorDetails', 'ChildPromptID', 'QueueTime', 'PromptTime', 'CompletionTime', 'ModelSpecificResponseDetails', 'EffortLevel', 'RunName', 'Comments', 'TestRunID', 'AssistantPrefill', 'TokensCacheRead', 'TokensCacheWrite', 'TokensCacheReadRollup', 'TokensCacheWriteRollup', 'InputUnitsUsed', 'OutputUnitsUsed', 'UsageTypeID', 'ToolCallingMode', 'UserID', 'TokensThinking', 'TokensThinkingRollup', 'CredentialID', 'PrivacyRequirementID', 'VendorAgreementTermID', 'DeveloperAgreementTermID', 'PrivacyEvaluationJSON']
    LOOP
        IF p_data ? v_field_name THEN
            v_cast_expr := CASE v_field_name
        WHEN 'PromptID' THEN '($1->>''PromptID'')::UUID'
        WHEN 'ModelID' THEN '($1->>''ModelID'')::UUID'
        WHEN 'VendorID' THEN '($1->>''VendorID'')::UUID'
        WHEN 'AgentID' THEN '($1->>''AgentID'')::UUID'
        WHEN 'ConfigurationID' THEN '($1->>''ConfigurationID'')::UUID'
        WHEN 'RunAt' THEN 'COALESCE(($1->>''RunAt'')::TIMESTAMPTZ, NOW())'
        WHEN 'CompletedAt' THEN '($1->>''CompletedAt'')::TIMESTAMPTZ'
        WHEN 'ExecutionTimeMS' THEN '($1->>''ExecutionTimeMS'')::INT'
        WHEN 'Messages' THEN '($1->>''Messages'')'
        WHEN 'Result' THEN '($1->>''Result'')'
        WHEN 'TokensUsed' THEN '($1->>''TokensUsed'')::INT'
        WHEN 'TokensPrompt' THEN '($1->>''TokensPrompt'')::INT'
        WHEN 'TokensCompletion' THEN '($1->>''TokensCompletion'')::INT'
        WHEN 'TotalCost' THEN '($1->>''TotalCost'')::DECIMAL(19, 8)'
        WHEN 'Success' THEN 'COALESCE(($1->>''Success'')::BOOLEAN, FALSE)'
        WHEN 'ErrorMessage' THEN '($1->>''ErrorMessage'')'
        WHEN 'ParentID' THEN '($1->>''ParentID'')::UUID'
        WHEN 'RunType' THEN 'COALESCE(($1->>''RunType''), ''Single'')'
        WHEN 'ExecutionOrder' THEN '($1->>''ExecutionOrder'')::INT'
        WHEN 'Cost' THEN '($1->>''Cost'')::DECIMAL(19, 8)'
        WHEN 'CostCurrency' THEN '($1->>''CostCurrency'')'
        WHEN 'TokensUsedRollup' THEN '($1->>''TokensUsedRollup'')::INT'
        WHEN 'TokensPromptRollup' THEN '($1->>''TokensPromptRollup'')::INT'
        WHEN 'TokensCompletionRollup' THEN '($1->>''TokensCompletionRollup'')::INT'
        WHEN 'Temperature' THEN '($1->>''Temperature'')::DECIMAL(3, 2)'
        WHEN 'TopP' THEN '($1->>''TopP'')::DECIMAL(3, 2)'
        WHEN 'TopK' THEN '($1->>''TopK'')::INT'
        WHEN 'MinP' THEN '($1->>''MinP'')::DECIMAL(3, 2)'
        WHEN 'FrequencyPenalty' THEN '($1->>''FrequencyPenalty'')::DECIMAL(3, 2)'
        WHEN 'PresencePenalty' THEN '($1->>''PresencePenalty'')::DECIMAL(3, 2)'
        WHEN 'Seed' THEN '($1->>''Seed'')::INT'
        WHEN 'StopSequences' THEN '($1->>''StopSequences'')'
        WHEN 'ResponseFormat' THEN '($1->>''ResponseFormat'')'
        WHEN 'LogProbs' THEN '($1->>''LogProbs'')::BOOLEAN'
        WHEN 'TopLogProbs' THEN '($1->>''TopLogProbs'')::INT'
        WHEN 'DescendantCost' THEN '($1->>''DescendantCost'')::DECIMAL(19, 8)'
        WHEN 'ValidationAttemptCount' THEN '($1->>''ValidationAttemptCount'')::INT'
        WHEN 'SuccessfulValidationCount' THEN '($1->>''SuccessfulValidationCount'')::INT'
        WHEN 'FinalValidationPassed' THEN '($1->>''FinalValidationPassed'')::BOOLEAN'
        WHEN 'ValidationBehavior' THEN '($1->>''ValidationBehavior'')'
        WHEN 'RetryStrategy' THEN '($1->>''RetryStrategy'')'
        WHEN 'MaxRetriesConfigured' THEN '($1->>''MaxRetriesConfigured'')::INT'
        WHEN 'FinalValidationError' THEN '($1->>''FinalValidationError'')'
        WHEN 'ValidationErrorCount' THEN '($1->>''ValidationErrorCount'')::INT'
        WHEN 'CommonValidationError' THEN '($1->>''CommonValidationError'')'
        WHEN 'FirstAttemptAt' THEN '($1->>''FirstAttemptAt'')::TIMESTAMPTZ'
        WHEN 'LastAttemptAt' THEN '($1->>''LastAttemptAt'')::TIMESTAMPTZ'
        WHEN 'TotalRetryDurationMS' THEN '($1->>''TotalRetryDurationMS'')::INT'
        WHEN 'ValidationAttempts' THEN '($1->>''ValidationAttempts'')'
        WHEN 'ValidationSummary' THEN '($1->>''ValidationSummary'')'
        WHEN 'FailoverAttempts' THEN '($1->>''FailoverAttempts'')::INT'
        WHEN 'FailoverErrors' THEN '($1->>''FailoverErrors'')'
        WHEN 'FailoverDurations' THEN '($1->>''FailoverDurations'')'
        WHEN 'OriginalModelID' THEN '($1->>''OriginalModelID'')::UUID'
        WHEN 'OriginalRequestStartTime' THEN '($1->>''OriginalRequestStartTime'')::TIMESTAMPTZ'
        WHEN 'TotalFailoverDuration' THEN '($1->>''TotalFailoverDuration'')::INT'
        WHEN 'RerunFromPromptRunID' THEN '($1->>''RerunFromPromptRunID'')::UUID'
        WHEN 'ModelSelection' THEN '($1->>''ModelSelection'')'
        WHEN 'Status' THEN 'COALESCE(($1->>''Status''), ''Pending'')'
        WHEN 'Cancelled' THEN 'COALESCE(($1->>''Cancelled'')::BOOLEAN, FALSE)'
        WHEN 'CancellationReason' THEN '($1->>''CancellationReason'')'
        WHEN 'ModelPowerRank' THEN '($1->>''ModelPowerRank'')::INT'
        WHEN 'SelectionStrategy' THEN '($1->>''SelectionStrategy'')'
        WHEN 'CacheHit' THEN 'COALESCE(($1->>''CacheHit'')::BOOLEAN, FALSE)'
        WHEN 'CacheKey' THEN '($1->>''CacheKey'')'
        WHEN 'JudgeID' THEN '($1->>''JudgeID'')::UUID'
        WHEN 'JudgeScore' THEN '($1->>''JudgeScore'')::FLOAT(53)'
        WHEN 'WasSelectedResult' THEN 'COALESCE(($1->>''WasSelectedResult'')::BOOLEAN, FALSE)'
        WHEN 'StreamingEnabled' THEN 'COALESCE(($1->>''StreamingEnabled'')::BOOLEAN, FALSE)'
        WHEN 'FirstTokenTime' THEN '($1->>''FirstTokenTime'')::INT'
        WHEN 'ErrorDetails' THEN '($1->>''ErrorDetails'')'
        WHEN 'ChildPromptID' THEN '($1->>''ChildPromptID'')::UUID'
        WHEN 'QueueTime' THEN '($1->>''QueueTime'')::INT'
        WHEN 'PromptTime' THEN '($1->>''PromptTime'')::INT'
        WHEN 'CompletionTime' THEN '($1->>''CompletionTime'')::INT'
        WHEN 'ModelSpecificResponseDetails' THEN '($1->>''ModelSpecificResponseDetails'')'
        WHEN 'EffortLevel' THEN '($1->>''EffortLevel'')::INT'
        WHEN 'RunName' THEN '($1->>''RunName'')'
        WHEN 'Comments' THEN '($1->>''Comments'')'
        WHEN 'TestRunID' THEN '($1->>''TestRunID'')::UUID'
        WHEN 'AssistantPrefill' THEN '($1->>''AssistantPrefill'')'
        WHEN 'TokensCacheRead' THEN '($1->>''TokensCacheRead'')::INT'
        WHEN 'TokensCacheWrite' THEN '($1->>''TokensCacheWrite'')::INT'
        WHEN 'TokensCacheReadRollup' THEN '($1->>''TokensCacheReadRollup'')::INT'
        WHEN 'TokensCacheWriteRollup' THEN '($1->>''TokensCacheWriteRollup'')::INT'
        WHEN 'InputUnitsUsed' THEN '($1->>''InputUnitsUsed'')::DECIMAL(19, 8)'
        WHEN 'OutputUnitsUsed' THEN '($1->>''OutputUnitsUsed'')::DECIMAL(19, 8)'
        WHEN 'UsageTypeID' THEN '($1->>''UsageTypeID'')::UUID'
        WHEN 'ToolCallingMode' THEN '($1->>''ToolCallingMode'')'
        WHEN 'UserID' THEN '($1->>''UserID'')::UUID'
        WHEN 'TokensThinking' THEN '($1->>''TokensThinking'')::INT'
        WHEN 'TokensThinkingRollup' THEN '($1->>''TokensThinkingRollup'')::INT'
        WHEN 'CredentialID' THEN '($1->>''CredentialID'')::UUID'
        WHEN 'PrivacyRequirementID' THEN '($1->>''PrivacyRequirementID'')::UUID'
        WHEN 'VendorAgreementTermID' THEN '($1->>''VendorAgreementTermID'')::UUID'
        WHEN 'DeveloperAgreementTermID' THEN '($1->>''DeveloperAgreementTermID'')::UUID'
        WHEN 'PrivacyEvaluationJSON' THEN '($1->>''PrivacyEvaluationJSON'')'
            END;
            v_col_list := v_col_list || ', ' || quote_ident(v_field_name);
            v_val_list := v_val_list || ', ' || v_cast_expr;
        END IF;
    END LOOP;

    v_sql := format(
        'INSERT INTO "__mj"."AIPromptRun" (%s) VALUES (%s)',
        v_col_list,
        v_val_list
    );
    -- Pass p_data as a positional parameter so the cast expressions inside
    -- v_val_list (which reference $1) can read the JSONB payload.
    EXECUTE v_sql USING p_data;

    RETURN QUERY
    SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM "__mj"."AIPromptRun"
    WHERE "ID" = v_id;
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
          AND p.proname = 'spCreateAIPromptRun'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."AIPromptRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIPromptRun" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIPromptRun" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt") ON TABLE "__mj"."AIPromptRun" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIPromptRun" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIPromptRun" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt") ON TABLE "__mj"."AIPromptRun" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIPromptRun" TO "cdp_UI"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIPromptRun" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt") ON TABLE "__mj"."AIPromptRun" TO "cdp_UI"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: spUpdateAIPromptRun
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIPromptRun (JSON-arg shape)
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIPromptRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIPromptRun"(p_data JSONB)
RETURNS TABLE("ID" UUID, "__mj_CreatedAt" TIMESTAMPTZ, "__mj_UpdatedAt" TIMESTAMPTZ)
AS $$
#variable_conflict use_column
DECLARE
    v_id UUID := (p_data->>'ID')::UUID;
    v_updated_count INTEGER;
BEGIN
    IF p_data IS NULL OR NOT (p_data ? 'ID') THEN
        RAISE EXCEPTION 'spUpdateAIPromptRun: p_data must include "ID"';
    END IF;

    UPDATE "__mj"."AIPromptRun"
    SET
        "PromptID" = CASE WHEN p_data ? 'PromptID' THEN (p_data->>'PromptID')::UUID ELSE "PromptID" END,
        "ModelID" = CASE WHEN p_data ? 'ModelID' THEN (p_data->>'ModelID')::UUID ELSE "ModelID" END,
        "VendorID" = CASE WHEN p_data ? 'VendorID' THEN (p_data->>'VendorID')::UUID ELSE "VendorID" END,
        "AgentID" = CASE WHEN p_data ? 'AgentID' THEN (p_data->>'AgentID')::UUID ELSE "AgentID" END,
        "ConfigurationID" = CASE WHEN p_data ? 'ConfigurationID' THEN (p_data->>'ConfigurationID')::UUID ELSE "ConfigurationID" END,
        "RunAt" = CASE WHEN p_data ? 'RunAt' THEN (p_data->>'RunAt')::TIMESTAMPTZ ELSE "RunAt" END,
        "CompletedAt" = CASE WHEN p_data ? 'CompletedAt' THEN (p_data->>'CompletedAt')::TIMESTAMPTZ ELSE "CompletedAt" END,
        "ExecutionTimeMS" = CASE WHEN p_data ? 'ExecutionTimeMS' THEN (p_data->>'ExecutionTimeMS')::INT ELSE "ExecutionTimeMS" END,
        "Messages" = CASE WHEN p_data ? 'Messages' THEN (p_data->>'Messages') ELSE "Messages" END,
        "Result" = CASE WHEN p_data ? 'Result' THEN (p_data->>'Result') ELSE "Result" END,
        "TokensUsed" = CASE WHEN p_data ? 'TokensUsed' THEN (p_data->>'TokensUsed')::INT ELSE "TokensUsed" END,
        "TokensPrompt" = CASE WHEN p_data ? 'TokensPrompt' THEN (p_data->>'TokensPrompt')::INT ELSE "TokensPrompt" END,
        "TokensCompletion" = CASE WHEN p_data ? 'TokensCompletion' THEN (p_data->>'TokensCompletion')::INT ELSE "TokensCompletion" END,
        "TotalCost" = CASE WHEN p_data ? 'TotalCost' THEN (p_data->>'TotalCost')::DECIMAL(19, 8) ELSE "TotalCost" END,
        "Success" = CASE WHEN p_data ? 'Success' THEN (p_data->>'Success')::BOOLEAN ELSE "Success" END,
        "ErrorMessage" = CASE WHEN p_data ? 'ErrorMessage' THEN (p_data->>'ErrorMessage') ELSE "ErrorMessage" END,
        "ParentID" = CASE WHEN p_data ? 'ParentID' THEN (p_data->>'ParentID')::UUID ELSE "ParentID" END,
        "RunType" = CASE WHEN p_data ? 'RunType' THEN (p_data->>'RunType') ELSE "RunType" END,
        "ExecutionOrder" = CASE WHEN p_data ? 'ExecutionOrder' THEN (p_data->>'ExecutionOrder')::INT ELSE "ExecutionOrder" END,
        "Cost" = CASE WHEN p_data ? 'Cost' THEN (p_data->>'Cost')::DECIMAL(19, 8) ELSE "Cost" END,
        "CostCurrency" = CASE WHEN p_data ? 'CostCurrency' THEN (p_data->>'CostCurrency') ELSE "CostCurrency" END,
        "TokensUsedRollup" = CASE WHEN p_data ? 'TokensUsedRollup' THEN (p_data->>'TokensUsedRollup')::INT ELSE "TokensUsedRollup" END,
        "TokensPromptRollup" = CASE WHEN p_data ? 'TokensPromptRollup' THEN (p_data->>'TokensPromptRollup')::INT ELSE "TokensPromptRollup" END,
        "TokensCompletionRollup" = CASE WHEN p_data ? 'TokensCompletionRollup' THEN (p_data->>'TokensCompletionRollup')::INT ELSE "TokensCompletionRollup" END,
        "Temperature" = CASE WHEN p_data ? 'Temperature' THEN (p_data->>'Temperature')::DECIMAL(3, 2) ELSE "Temperature" END,
        "TopP" = CASE WHEN p_data ? 'TopP' THEN (p_data->>'TopP')::DECIMAL(3, 2) ELSE "TopP" END,
        "TopK" = CASE WHEN p_data ? 'TopK' THEN (p_data->>'TopK')::INT ELSE "TopK" END,
        "MinP" = CASE WHEN p_data ? 'MinP' THEN (p_data->>'MinP')::DECIMAL(3, 2) ELSE "MinP" END,
        "FrequencyPenalty" = CASE WHEN p_data ? 'FrequencyPenalty' THEN (p_data->>'FrequencyPenalty')::DECIMAL(3, 2) ELSE "FrequencyPenalty" END,
        "PresencePenalty" = CASE WHEN p_data ? 'PresencePenalty' THEN (p_data->>'PresencePenalty')::DECIMAL(3, 2) ELSE "PresencePenalty" END,
        "Seed" = CASE WHEN p_data ? 'Seed' THEN (p_data->>'Seed')::INT ELSE "Seed" END,
        "StopSequences" = CASE WHEN p_data ? 'StopSequences' THEN (p_data->>'StopSequences') ELSE "StopSequences" END,
        "ResponseFormat" = CASE WHEN p_data ? 'ResponseFormat' THEN (p_data->>'ResponseFormat') ELSE "ResponseFormat" END,
        "LogProbs" = CASE WHEN p_data ? 'LogProbs' THEN (p_data->>'LogProbs')::BOOLEAN ELSE "LogProbs" END,
        "TopLogProbs" = CASE WHEN p_data ? 'TopLogProbs' THEN (p_data->>'TopLogProbs')::INT ELSE "TopLogProbs" END,
        "DescendantCost" = CASE WHEN p_data ? 'DescendantCost' THEN (p_data->>'DescendantCost')::DECIMAL(19, 8) ELSE "DescendantCost" END,
        "ValidationAttemptCount" = CASE WHEN p_data ? 'ValidationAttemptCount' THEN (p_data->>'ValidationAttemptCount')::INT ELSE "ValidationAttemptCount" END,
        "SuccessfulValidationCount" = CASE WHEN p_data ? 'SuccessfulValidationCount' THEN (p_data->>'SuccessfulValidationCount')::INT ELSE "SuccessfulValidationCount" END,
        "FinalValidationPassed" = CASE WHEN p_data ? 'FinalValidationPassed' THEN (p_data->>'FinalValidationPassed')::BOOLEAN ELSE "FinalValidationPassed" END,
        "ValidationBehavior" = CASE WHEN p_data ? 'ValidationBehavior' THEN (p_data->>'ValidationBehavior') ELSE "ValidationBehavior" END,
        "RetryStrategy" = CASE WHEN p_data ? 'RetryStrategy' THEN (p_data->>'RetryStrategy') ELSE "RetryStrategy" END,
        "MaxRetriesConfigured" = CASE WHEN p_data ? 'MaxRetriesConfigured' THEN (p_data->>'MaxRetriesConfigured')::INT ELSE "MaxRetriesConfigured" END,
        "FinalValidationError" = CASE WHEN p_data ? 'FinalValidationError' THEN (p_data->>'FinalValidationError') ELSE "FinalValidationError" END,
        "ValidationErrorCount" = CASE WHEN p_data ? 'ValidationErrorCount' THEN (p_data->>'ValidationErrorCount')::INT ELSE "ValidationErrorCount" END,
        "CommonValidationError" = CASE WHEN p_data ? 'CommonValidationError' THEN (p_data->>'CommonValidationError') ELSE "CommonValidationError" END,
        "FirstAttemptAt" = CASE WHEN p_data ? 'FirstAttemptAt' THEN (p_data->>'FirstAttemptAt')::TIMESTAMPTZ ELSE "FirstAttemptAt" END,
        "LastAttemptAt" = CASE WHEN p_data ? 'LastAttemptAt' THEN (p_data->>'LastAttemptAt')::TIMESTAMPTZ ELSE "LastAttemptAt" END,
        "TotalRetryDurationMS" = CASE WHEN p_data ? 'TotalRetryDurationMS' THEN (p_data->>'TotalRetryDurationMS')::INT ELSE "TotalRetryDurationMS" END,
        "ValidationAttempts" = CASE WHEN p_data ? 'ValidationAttempts' THEN (p_data->>'ValidationAttempts') ELSE "ValidationAttempts" END,
        "ValidationSummary" = CASE WHEN p_data ? 'ValidationSummary' THEN (p_data->>'ValidationSummary') ELSE "ValidationSummary" END,
        "FailoverAttempts" = CASE WHEN p_data ? 'FailoverAttempts' THEN (p_data->>'FailoverAttempts')::INT ELSE "FailoverAttempts" END,
        "FailoverErrors" = CASE WHEN p_data ? 'FailoverErrors' THEN (p_data->>'FailoverErrors') ELSE "FailoverErrors" END,
        "FailoverDurations" = CASE WHEN p_data ? 'FailoverDurations' THEN (p_data->>'FailoverDurations') ELSE "FailoverDurations" END,
        "OriginalModelID" = CASE WHEN p_data ? 'OriginalModelID' THEN (p_data->>'OriginalModelID')::UUID ELSE "OriginalModelID" END,
        "OriginalRequestStartTime" = CASE WHEN p_data ? 'OriginalRequestStartTime' THEN (p_data->>'OriginalRequestStartTime')::TIMESTAMPTZ ELSE "OriginalRequestStartTime" END,
        "TotalFailoverDuration" = CASE WHEN p_data ? 'TotalFailoverDuration' THEN (p_data->>'TotalFailoverDuration')::INT ELSE "TotalFailoverDuration" END,
        "RerunFromPromptRunID" = CASE WHEN p_data ? 'RerunFromPromptRunID' THEN (p_data->>'RerunFromPromptRunID')::UUID ELSE "RerunFromPromptRunID" END,
        "ModelSelection" = CASE WHEN p_data ? 'ModelSelection' THEN (p_data->>'ModelSelection') ELSE "ModelSelection" END,
        "Status" = CASE WHEN p_data ? 'Status' THEN (p_data->>'Status') ELSE "Status" END,
        "Cancelled" = CASE WHEN p_data ? 'Cancelled' THEN (p_data->>'Cancelled')::BOOLEAN ELSE "Cancelled" END,
        "CancellationReason" = CASE WHEN p_data ? 'CancellationReason' THEN (p_data->>'CancellationReason') ELSE "CancellationReason" END,
        "ModelPowerRank" = CASE WHEN p_data ? 'ModelPowerRank' THEN (p_data->>'ModelPowerRank')::INT ELSE "ModelPowerRank" END,
        "SelectionStrategy" = CASE WHEN p_data ? 'SelectionStrategy' THEN (p_data->>'SelectionStrategy') ELSE "SelectionStrategy" END,
        "CacheHit" = CASE WHEN p_data ? 'CacheHit' THEN (p_data->>'CacheHit')::BOOLEAN ELSE "CacheHit" END,
        "CacheKey" = CASE WHEN p_data ? 'CacheKey' THEN (p_data->>'CacheKey') ELSE "CacheKey" END,
        "JudgeID" = CASE WHEN p_data ? 'JudgeID' THEN (p_data->>'JudgeID')::UUID ELSE "JudgeID" END,
        "JudgeScore" = CASE WHEN p_data ? 'JudgeScore' THEN (p_data->>'JudgeScore')::FLOAT(53) ELSE "JudgeScore" END,
        "WasSelectedResult" = CASE WHEN p_data ? 'WasSelectedResult' THEN (p_data->>'WasSelectedResult')::BOOLEAN ELSE "WasSelectedResult" END,
        "StreamingEnabled" = CASE WHEN p_data ? 'StreamingEnabled' THEN (p_data->>'StreamingEnabled')::BOOLEAN ELSE "StreamingEnabled" END,
        "FirstTokenTime" = CASE WHEN p_data ? 'FirstTokenTime' THEN (p_data->>'FirstTokenTime')::INT ELSE "FirstTokenTime" END,
        "ErrorDetails" = CASE WHEN p_data ? 'ErrorDetails' THEN (p_data->>'ErrorDetails') ELSE "ErrorDetails" END,
        "ChildPromptID" = CASE WHEN p_data ? 'ChildPromptID' THEN (p_data->>'ChildPromptID')::UUID ELSE "ChildPromptID" END,
        "QueueTime" = CASE WHEN p_data ? 'QueueTime' THEN (p_data->>'QueueTime')::INT ELSE "QueueTime" END,
        "PromptTime" = CASE WHEN p_data ? 'PromptTime' THEN (p_data->>'PromptTime')::INT ELSE "PromptTime" END,
        "CompletionTime" = CASE WHEN p_data ? 'CompletionTime' THEN (p_data->>'CompletionTime')::INT ELSE "CompletionTime" END,
        "ModelSpecificResponseDetails" = CASE WHEN p_data ? 'ModelSpecificResponseDetails' THEN (p_data->>'ModelSpecificResponseDetails') ELSE "ModelSpecificResponseDetails" END,
        "EffortLevel" = CASE WHEN p_data ? 'EffortLevel' THEN (p_data->>'EffortLevel')::INT ELSE "EffortLevel" END,
        "RunName" = CASE WHEN p_data ? 'RunName' THEN (p_data->>'RunName') ELSE "RunName" END,
        "Comments" = CASE WHEN p_data ? 'Comments' THEN (p_data->>'Comments') ELSE "Comments" END,
        "TestRunID" = CASE WHEN p_data ? 'TestRunID' THEN (p_data->>'TestRunID')::UUID ELSE "TestRunID" END,
        "AssistantPrefill" = CASE WHEN p_data ? 'AssistantPrefill' THEN (p_data->>'AssistantPrefill') ELSE "AssistantPrefill" END,
        "TokensCacheRead" = CASE WHEN p_data ? 'TokensCacheRead' THEN (p_data->>'TokensCacheRead')::INT ELSE "TokensCacheRead" END,
        "TokensCacheWrite" = CASE WHEN p_data ? 'TokensCacheWrite' THEN (p_data->>'TokensCacheWrite')::INT ELSE "TokensCacheWrite" END,
        "TokensCacheReadRollup" = CASE WHEN p_data ? 'TokensCacheReadRollup' THEN (p_data->>'TokensCacheReadRollup')::INT ELSE "TokensCacheReadRollup" END,
        "TokensCacheWriteRollup" = CASE WHEN p_data ? 'TokensCacheWriteRollup' THEN (p_data->>'TokensCacheWriteRollup')::INT ELSE "TokensCacheWriteRollup" END,
        "InputUnitsUsed" = CASE WHEN p_data ? 'InputUnitsUsed' THEN (p_data->>'InputUnitsUsed')::DECIMAL(19, 8) ELSE "InputUnitsUsed" END,
        "OutputUnitsUsed" = CASE WHEN p_data ? 'OutputUnitsUsed' THEN (p_data->>'OutputUnitsUsed')::DECIMAL(19, 8) ELSE "OutputUnitsUsed" END,
        "UsageTypeID" = CASE WHEN p_data ? 'UsageTypeID' THEN (p_data->>'UsageTypeID')::UUID ELSE "UsageTypeID" END,
        "ToolCallingMode" = CASE WHEN p_data ? 'ToolCallingMode' THEN (p_data->>'ToolCallingMode') ELSE "ToolCallingMode" END,
        "UserID" = CASE WHEN p_data ? 'UserID' THEN (p_data->>'UserID')::UUID ELSE "UserID" END,
        "TokensThinking" = CASE WHEN p_data ? 'TokensThinking' THEN (p_data->>'TokensThinking')::INT ELSE "TokensThinking" END,
        "TokensThinkingRollup" = CASE WHEN p_data ? 'TokensThinkingRollup' THEN (p_data->>'TokensThinkingRollup')::INT ELSE "TokensThinkingRollup" END,
        "CredentialID" = CASE WHEN p_data ? 'CredentialID' THEN (p_data->>'CredentialID')::UUID ELSE "CredentialID" END,
        "PrivacyRequirementID" = CASE WHEN p_data ? 'PrivacyRequirementID' THEN (p_data->>'PrivacyRequirementID')::UUID ELSE "PrivacyRequirementID" END,
        "VendorAgreementTermID" = CASE WHEN p_data ? 'VendorAgreementTermID' THEN (p_data->>'VendorAgreementTermID')::UUID ELSE "VendorAgreementTermID" END,
        "DeveloperAgreementTermID" = CASE WHEN p_data ? 'DeveloperAgreementTermID' THEN (p_data->>'DeveloperAgreementTermID')::UUID ELSE "DeveloperAgreementTermID" END,
        "PrivacyEvaluationJSON" = CASE WHEN p_data ? 'PrivacyEvaluationJSON' THEN (p_data->>'PrivacyEvaluationJSON') ELSE "PrivacyEvaluationJSON" END,
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = v_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM "__mj"."AIPromptRun"
    WHERE "ID" = v_id;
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
          AND p.proname = 'spUpdateAIPromptRun'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AIPromptRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIPromptRun" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIPromptRun" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt", "PromptID", "ModelID", "VendorID", "AgentID", "ConfigurationID", "RunAt", "CompletedAt", "ExecutionTimeMS", "Messages", "Result", "TokensUsed", "TokensPrompt", "TokensCompletion", "TotalCost", "Success", "ErrorMessage", "ParentID", "RunType", "ExecutionOrder", "Cost", "CostCurrency", "TokensUsedRollup", "TokensPromptRollup", "TokensCompletionRollup", "Temperature", "TopP", "TopK", "MinP", "FrequencyPenalty", "PresencePenalty", "Seed", "StopSequences", "ResponseFormat", "LogProbs", "TopLogProbs", "DescendantCost", "ValidationAttemptCount", "SuccessfulValidationCount", "FinalValidationPassed", "ValidationBehavior", "RetryStrategy", "MaxRetriesConfigured", "FinalValidationError", "ValidationErrorCount", "CommonValidationError", "FirstAttemptAt", "LastAttemptAt", "TotalRetryDurationMS", "ValidationAttempts", "ValidationSummary", "FailoverAttempts", "FailoverErrors", "FailoverDurations", "OriginalModelID", "OriginalRequestStartTime", "TotalFailoverDuration", "RerunFromPromptRunID", "ModelSelection", "Status", "Cancelled", "CancellationReason", "ModelPowerRank", "SelectionStrategy", "CacheHit", "CacheKey", "JudgeID", "JudgeScore", "WasSelectedResult", "StreamingEnabled", "FirstTokenTime", "ErrorDetails", "ChildPromptID", "QueueTime", "PromptTime", "CompletionTime", "ModelSpecificResponseDetails", "EffortLevel", "RunName", "Comments", "TestRunID", "AssistantPrefill", "TokensCacheRead", "TokensCacheWrite", "TokensCacheReadRollup", "TokensCacheWriteRollup", "InputUnitsUsed", "OutputUnitsUsed", "UsageTypeID", "ToolCallingMode", "UserID", "TokensThinking", "TokensThinkingRollup", "CredentialID", "PrivacyRequirementID", "VendorAgreementTermID", "DeveloperAgreementTermID", "PrivacyEvaluationJSON") ON TABLE "__mj"."AIPromptRun" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIPromptRun" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIPromptRun" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt", "PromptID", "ModelID", "VendorID", "AgentID", "ConfigurationID", "RunAt", "CompletedAt", "ExecutionTimeMS", "Messages", "Result", "TokensUsed", "TokensPrompt", "TokensCompletion", "TotalCost", "Success", "ErrorMessage", "ParentID", "RunType", "ExecutionOrder", "Cost", "CostCurrency", "TokensUsedRollup", "TokensPromptRollup", "TokensCompletionRollup", "Temperature", "TopP", "TopK", "MinP", "FrequencyPenalty", "PresencePenalty", "Seed", "StopSequences", "ResponseFormat", "LogProbs", "TopLogProbs", "DescendantCost", "ValidationAttemptCount", "SuccessfulValidationCount", "FinalValidationPassed", "ValidationBehavior", "RetryStrategy", "MaxRetriesConfigured", "FinalValidationError", "ValidationErrorCount", "CommonValidationError", "FirstAttemptAt", "LastAttemptAt", "TotalRetryDurationMS", "ValidationAttempts", "ValidationSummary", "FailoverAttempts", "FailoverErrors", "FailoverDurations", "OriginalModelID", "OriginalRequestStartTime", "TotalFailoverDuration", "RerunFromPromptRunID", "ModelSelection", "Status", "Cancelled", "CancellationReason", "ModelPowerRank", "SelectionStrategy", "CacheHit", "CacheKey", "JudgeID", "JudgeScore", "WasSelectedResult", "StreamingEnabled", "FirstTokenTime", "ErrorDetails", "ChildPromptID", "QueueTime", "PromptTime", "CompletionTime", "ModelSpecificResponseDetails", "EffortLevel", "RunName", "Comments", "TestRunID", "AssistantPrefill", "TokensCacheRead", "TokensCacheWrite", "TokensCacheReadRollup", "TokensCacheWriteRollup", "InputUnitsUsed", "OutputUnitsUsed", "UsageTypeID", "ToolCallingMode", "UserID", "TokensThinking", "TokensThinkingRollup", "CredentialID", "PrivacyRequirementID", "VendorAgreementTermID", "DeveloperAgreementTermID", "PrivacyEvaluationJSON") ON TABLE "__mj"."AIPromptRun" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIPromptRun" TO "cdp_UI"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIPromptRun" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt", "PromptID", "ModelID", "VendorID", "AgentID", "ConfigurationID", "RunAt", "CompletedAt", "ExecutionTimeMS", "Messages", "Result", "TokensUsed", "TokensPrompt", "TokensCompletion", "TotalCost", "Success", "ErrorMessage", "ParentID", "RunType", "ExecutionOrder", "Cost", "CostCurrency", "TokensUsedRollup", "TokensPromptRollup", "TokensCompletionRollup", "Temperature", "TopP", "TopK", "MinP", "FrequencyPenalty", "PresencePenalty", "Seed", "StopSequences", "ResponseFormat", "LogProbs", "TopLogProbs", "DescendantCost", "ValidationAttemptCount", "SuccessfulValidationCount", "FinalValidationPassed", "ValidationBehavior", "RetryStrategy", "MaxRetriesConfigured", "FinalValidationError", "ValidationErrorCount", "CommonValidationError", "FirstAttemptAt", "LastAttemptAt", "TotalRetryDurationMS", "ValidationAttempts", "ValidationSummary", "FailoverAttempts", "FailoverErrors", "FailoverDurations", "OriginalModelID", "OriginalRequestStartTime", "TotalFailoverDuration", "RerunFromPromptRunID", "ModelSelection", "Status", "Cancelled", "CancellationReason", "ModelPowerRank", "SelectionStrategy", "CacheHit", "CacheKey", "JudgeID", "JudgeScore", "WasSelectedResult", "StreamingEnabled", "FirstTokenTime", "ErrorDetails", "ChildPromptID", "QueueTime", "PromptTime", "CompletionTime", "ModelSpecificResponseDetails", "EffortLevel", "RunName", "Comments", "TestRunID", "AssistantPrefill", "TokensCacheRead", "TokensCacheWrite", "TokensCacheReadRollup", "TokensCacheWriteRollup", "InputUnitsUsed", "OutputUnitsUsed", "UsageTypeID", "ToolCallingMode", "UserID", "TokensThinking", "TokensThinkingRollup", "CredentialID", "PrivacyRequirementID", "VendorAgreementTermID", "DeveloperAgreementTermID", "PrivacyEvaluationJSON") ON TABLE "__mj"."AIPromptRun" TO "cdp_UI"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIPromptRun table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_prompt_run"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_prompt_run" ON "__mj"."AIPromptRun";

CREATE TRIGGER "trg_update_ai_prompt_run"
BEFORE UPDATE ON "__mj"."AIPromptRun"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_prompt_run"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompt Runs
-- Item: spDeleteAIPromptRun
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIPromptRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIPromptRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIPromptRun"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Delete MJ: AI Prompt Run Medias records via PromptRunID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRunMedia"
        WHERE "PromptRunID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIPromptRunMedia"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.ParentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "ParentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "ParentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.RerunFromPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "RerunFromPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "RerunFromPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Result Cache.PromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIResultCache"
        WHERE "PromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIResultCache"
        SET "PromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Agent Decision Logs.PromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AgentDecisionLog"
        WHERE "PromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AgentDecisionLog"
        SET "PromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Content Item Tags.AIPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ContentItemTag"
        WHERE "AIPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."ContentItemTag"
        SET "AIPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Content Process Run Prompt Runs records via AIPromptRunID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ContentProcessRunPromptRun"
        WHERE "AIPromptRunID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteContentProcessRunPromptRun"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Conversation Compaction Runs records via PromptRunID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ConversationCompactionRun"
        WHERE "PromptRunID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteConversationCompactionRun"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Duplicate Run Detail Matches.AIPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."DuplicateRunDetailMatch"
        WHERE "AIPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."DuplicateRunDetailMatch"
        SET "AIPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Field Suggestions.AIPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."FieldSuggestion"
        WHERE "AIPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."FieldSuggestion"
        SET "AIPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Graph Contradiction Sweep Verdicts.PromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."GraphContradictionSweepVerdict"
        WHERE "PromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."GraphContradictionSweepVerdict"
        SET "PromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    -- WARNING: GraphExtractionEvaluationItem has nullable FK to AIPromptRun but doesn't allow update API - cascade operation will fail
    -- This will cause the delete operation to fail due to referential integrity
        -- Cascade: Set MJ: Inbox Threads.TriagePromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."InboxThread"
        WHERE "TriagePromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."InboxThread"
        SET "TriagePromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Notetaker Notes.AIPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."NotetakerNote"
        WHERE "AIPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."NotetakerNote"
        SET "AIPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Rubric Evaluations.AIPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."RubricEvaluation"
        WHERE "AIPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."RubricEvaluation"
        SET "AIPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    -- WARNING: MJ: Split Test Run Observations.PromptRunID is part of composite unique constraint but entity doesn't allow delete API - cascade operation may fail due to unique constraint violation
        -- Cascade: Set MJ: Split Test Run Scores.JudgePromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."SplitTestRunScore"
        WHERE "JudgePromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."SplitTestRunScore"
        SET "JudgePromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Transcription Runs.AIPromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."TranscriptionRun"
        WHERE "AIPromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."TranscriptionRun"
        SET "AIPromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: User Routine Runs.PromptRunID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."UserRoutineRun"
        WHERE "PromptRunID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."UserRoutineRun"
        SET "PromptRunID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    DELETE FROM "__mj"."AIPromptRun"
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
          AND p.proname = 'spDeleteAIPromptRun'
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
REVOKE DELETE ON TABLE "__mj"."AIPromptRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIPromptRun" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIPromptRun" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIPromptRun" FROM "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreement Credentials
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
          AND t.relname = 'AIVendorAgreementCredential'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AgreementID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_vendor_agreement_credential_agreement_id"
            ON "__mj"."AIVendorAgreementCredential" ("AgreementID");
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
          AND t.relname = 'AIVendorAgreementCredential'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CredentialID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_vendor_agreement_credential_credential_id"
            ON "__mj"."AIVendorAgreementCredential" ("CredentialID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreement Credentials
-- Item: vwAIVendorAgreementCredentials
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Vendor Agreement Credentials
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIVendorAgreementCredential
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIVendorAgreementCredentials"
AS
SELECT
    a.*,
    MJAIVendorAgreement_AgreementID."Name" AS "Agreement",
    MJCredential_CredentialID."Name" AS "Credential"
FROM
    "__mj"."AIVendorAgreementCredential" AS a
LEFT OUTER JOIN
    "__mj"."AIVendorAgreement" AS MJAIVendorAgreement_AgreementID
  ON
    "a"."AgreementID" = MJAIVendorAgreement_AgreementID."ID"
LEFT OUTER JOIN
    "__mj"."Credential" AS MJCredential_CredentialID
  ON
    "a"."CredentialID" = MJCredential_CredentialID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_target_grants TEXT[];
  v_target_comment TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner), pg_catalog.obj_description(c.oid, 'pg_class'),
      ARRAY(
        SELECT 'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
        FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
        WHERE g.grantee <> c.relowner
        ORDER BY g.grantee, g.privilege_type
      )
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name, v_target_comment, v_target_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIVendorAgreementCredentials'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIVendorAgreementCredentials', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIVendorAgreementCredentials'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIVendorAgreementCredentials');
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
    comment     TEXT,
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
        AND tc.relname = 'vwAIVendorAgreementCredentials'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment, depth)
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
      pg_catalog.obj_description(dc.oid, 'pg_class'),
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
                           AND tc.relname = 'vwAIVendorAgreementCredentials'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAIVendorAgreementCredentials', v_target_owner_name) AS label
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
      '__mj', 'vwAIVendorAgreementCredentials', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAIVendorAgreementCredentials" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAIVendorAgreementCredentials', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIVendorAgreementCredentials', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIVendorAgreementCredentials'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIVendorAgreementCredentials');
  END IF;

  -- Give the target back the grants and comment that the drop removed, without what default
  -- privileges added. CodeGen's own GRANTs, which follow the block, cover only the roles it knows.
  FOR v_revoke_grantee IN
    SELECT DISTINCT g.grantee
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
    WHERE n.nspname = '__mj'
      AND c.relname = 'vwAIVendorAgreementCredentials'
      AND g.grantee <> c.relowner
  LOOP
    IF v_revoke_grantee = 0 THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', '__mj', 'vwAIVendorAgreementCredentials');
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', '__mj', 'vwAIVendorAgreementCredentials', pg_catalog.pg_get_userbyid(v_revoke_grantee));
    END IF;
  END LOOP;
  FOREACH v_grant_stmt IN ARRAY COALESCE(v_target_grants, ARRAY[]::TEXT[]) LOOP
    EXECUTE v_grant_stmt;
  END LOOP;
  IF v_target_comment IS NOT NULL THEN
    EXECUTE format('COMMENT ON VIEW %I.%I IS %L', '__mj', 'vwAIVendorAgreementCredentials', v_target_comment);
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment FROM _vw_regen_deps ORDER BY depth, view_name LOOP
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

    IF rec.comment IS NOT NULL AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format('COMMENT ON %s %I.%I IS %L', CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END, rec.schema_name, rec.view_name, rec.comment);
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreementCredentials" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreementCredentials" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreementCredentials" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreementCredentials" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIVendorAgreementCredentials" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIVendorAgreementCredentials" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AIVendorAgreementCredential" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE SELECT ON TABLE "__mj"."AIVendorAgreementCredential" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAIVendorAgreementCredentials'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreement Credentials
-- Item: spCreateAIVendorAgreementCredential
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIVendorAgreementCredential
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIVendorAgreementCredential'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIVendorAgreementCredential"(
    p_id UUID DEFAULT NULL,
    p_agreementid UUID DEFAULT NULL,
    p_credentialid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_effectivefrom_clear boolean DEFAULT false,
    p_effectivefrom TIMESTAMPTZ DEFAULT NULL,
    p_effectiveto_clear boolean DEFAULT false,
    p_effectiveto TIMESTAMPTZ DEFAULT NULL,
    p_notes_clear boolean DEFAULT false,
    p_notes TEXT DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIVendorAgreementCredentials" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIVendorAgreementCredential"
        (
            "ID",
            "AgreementID",
                "CredentialID",
                "Status",
                "EffectiveFrom",
                "EffectiveTo",
                "Notes",
                "Configuration"
        )
    VALUES
        (
            v_new_id,
            p_agreementid,
                p_credentialid,
                COALESCE(p_status, 'Active'),
                CASE WHEN p_effectivefrom_clear = true THEN NULL ELSE COALESCE(p_effectivefrom, NULL) END,
                CASE WHEN p_effectiveto_clear = true THEN NULL ELSE COALESCE(p_effectiveto, NULL) END,
                CASE WHEN p_notes_clear = true THEN NULL ELSE COALESCE(p_notes, NULL) END,
                CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIVendorAgreementCredentials"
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
          AND p.proname = 'spCreateAIVendorAgreementCredential'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."AIVendorAgreementCredential" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AIVendorAgreementCredential" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIVendorAgreementCredential" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIVendorAgreementCredential" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreement Credentials
-- Item: spUpdateAIVendorAgreementCredential
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIVendorAgreementCredential
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIVendorAgreementCredential'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIVendorAgreementCredential"(
    p_id UUID,
    p_agreementid UUID DEFAULT NULL,
    p_credentialid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_effectivefrom_clear boolean DEFAULT false,
    p_effectivefrom TIMESTAMPTZ DEFAULT NULL,
    p_effectiveto_clear boolean DEFAULT false,
    p_effectiveto TIMESTAMPTZ DEFAULT NULL,
    p_notes_clear boolean DEFAULT false,
    p_notes TEXT DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIVendorAgreementCredentials" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIVendorAgreementCredential"
    SET
        "AgreementID" = COALESCE(p_agreementid, "AgreementID"),
        "CredentialID" = COALESCE(p_credentialid, "CredentialID"),
        "Status" = COALESCE(p_status, "Status"),
        "EffectiveFrom" = CASE WHEN p_effectivefrom_clear = true THEN NULL ELSE COALESCE(p_effectivefrom, "EffectiveFrom") END,
        "EffectiveTo" = CASE WHEN p_effectiveto_clear = true THEN NULL ELSE COALESCE(p_effectiveto, "EffectiveTo") END,
        "Notes" = CASE WHEN p_notes_clear = true THEN NULL ELSE COALESCE(p_notes, "Notes") END,
        "Configuration" = CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, "Configuration") END,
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
    SELECT * FROM "__mj"."vwAIVendorAgreementCredentials"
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
          AND p.proname = 'spUpdateAIVendorAgreementCredential'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AIVendorAgreementCredential" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AIVendorAgreementCredential" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIVendorAgreementCredential" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "AgreementID", "CredentialID", "Status", "EffectiveFrom", "EffectiveTo", "Notes", "Configuration") ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIVendorAgreementCredential" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "AgreementID", "CredentialID", "Status", "EffectiveFrom", "EffectiveTo", "Notes", "Configuration") ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIVendorAgreementCredential table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_vendor_agreement_credential"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_vendor_agreement_credential" ON "__mj"."AIVendorAgreementCredential";

CREATE TRIGGER "trg_update_ai_vendor_agreement_credential"
BEFORE UPDATE ON "__mj"."AIVendorAgreementCredential"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_vendor_agreement_credential"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreement Credentials
-- Item: spDeleteAIVendorAgreementCredential
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIVendorAgreementCredential
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIVendorAgreementCredential'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIVendorAgreementCredential"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AIVendorAgreementCredential"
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
          AND p.proname = 'spDeleteAIVendorAgreementCredential'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."AIVendorAgreementCredential" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIVendorAgreementCredential" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIVendorAgreementCredential" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIVendorAgreementCredential" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreementCredential" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreement Terms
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
          AND t.relname = 'AIVendorAgreementTerm'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AgreementID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_vendor_agreement_term_agreement_id"
            ON "__mj"."AIVendorAgreementTerm" ("AgreementID");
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
          AND t.relname = 'AIVendorAgreementTerm'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ModelID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_vendor_agreement_term_model_id"
            ON "__mj"."AIVendorAgreementTerm" ("ModelID");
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
          AND t.relname = 'AIVendorAgreementTerm'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'VerifiedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_vendor_agreement_term_verified_by_user_id"
            ON "__mj"."AIVendorAgreementTerm" ("VerifiedByUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreement Terms
-- Item: vwAIVendorAgreementTerms
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Vendor Agreement Terms
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIVendorAgreementTerm
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIVendorAgreementTerms"
AS
SELECT
    a.*,
    MJAIVendorAgreement_AgreementID."Name" AS "Agreement",
    MJAIModel_ModelID."Name" AS "Model",
    MJUser_VerifiedByUserID."Name" AS "VerifiedByUser"
FROM
    "__mj"."AIVendorAgreementTerm" AS a
LEFT OUTER JOIN
    "__mj"."AIVendorAgreement" AS MJAIVendorAgreement_AgreementID
  ON
    "a"."AgreementID" = MJAIVendorAgreement_AgreementID."ID"
LEFT OUTER JOIN
    "__mj"."AIModel" AS MJAIModel_ModelID
  ON
    "a"."ModelID" = MJAIModel_ModelID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_VerifiedByUserID
  ON
    "a"."VerifiedByUserID" = MJUser_VerifiedByUserID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_target_grants TEXT[];
  v_target_comment TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner), pg_catalog.obj_description(c.oid, 'pg_class'),
      ARRAY(
        SELECT 'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
        FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
        WHERE g.grantee <> c.relowner
        ORDER BY g.grantee, g.privilege_type
      )
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name, v_target_comment, v_target_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIVendorAgreementTerms'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIVendorAgreementTerms', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIVendorAgreementTerms'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIVendorAgreementTerms');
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
    comment     TEXT,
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
        AND tc.relname = 'vwAIVendorAgreementTerms'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment, depth)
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
      pg_catalog.obj_description(dc.oid, 'pg_class'),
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
                           AND tc.relname = 'vwAIVendorAgreementTerms'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAIVendorAgreementTerms', v_target_owner_name) AS label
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
      '__mj', 'vwAIVendorAgreementTerms', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAIVendorAgreementTerms" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAIVendorAgreementTerms', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIVendorAgreementTerms', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIVendorAgreementTerms'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIVendorAgreementTerms');
  END IF;

  -- Give the target back the grants and comment that the drop removed, without what default
  -- privileges added. CodeGen's own GRANTs, which follow the block, cover only the roles it knows.
  FOR v_revoke_grantee IN
    SELECT DISTINCT g.grantee
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
    WHERE n.nspname = '__mj'
      AND c.relname = 'vwAIVendorAgreementTerms'
      AND g.grantee <> c.relowner
  LOOP
    IF v_revoke_grantee = 0 THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', '__mj', 'vwAIVendorAgreementTerms');
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', '__mj', 'vwAIVendorAgreementTerms', pg_catalog.pg_get_userbyid(v_revoke_grantee));
    END IF;
  END LOOP;
  FOREACH v_grant_stmt IN ARRAY COALESCE(v_target_grants, ARRAY[]::TEXT[]) LOOP
    EXECUTE v_grant_stmt;
  END LOOP;
  IF v_target_comment IS NOT NULL THEN
    EXECUTE format('COMMENT ON VIEW %I.%I IS %L', '__mj', 'vwAIVendorAgreementTerms', v_target_comment);
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment FROM _vw_regen_deps ORDER BY depth, view_name LOOP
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

    IF rec.comment IS NOT NULL AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format('COMMENT ON %s %I.%I IS %L', CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END, rec.schema_name, rec.view_name, rec.comment);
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreementTerms" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreementTerms" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreementTerms" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreementTerms" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIVendorAgreementTerms" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIVendorAgreementTerms" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AIVendorAgreementTerm" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE SELECT ON TABLE "__mj"."AIVendorAgreementTerm" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAIVendorAgreementTerms'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreement Terms
-- Item: spCreateAIVendorAgreementTerm
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIVendorAgreementTerm
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIVendorAgreementTerm'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIVendorAgreementTerm"(
    p_id UUID DEFAULT NULL,
    p_agreementid UUID DEFAULT NULL,
    p_modelid_clear boolean DEFAULT false,
    p_modelid UUID DEFAULT NULL,
    p_appliesonallplatforms BOOLEAN DEFAULT NULL,
    p_maxretentiondays_clear boolean DEFAULT false,
    p_maxretentiondays int DEFAULT NULL,
    p_cachestorage_clear boolean DEFAULT false,
    p_cachestorage varchar(30) DEFAULT NULL,
    p_trainsondata_clear boolean DEFAULT false,
    p_trainsondata BOOLEAN DEFAULT NULL,
    p_humanreview_clear boolean DEFAULT false,
    p_humanreview varchar(30) DEFAULT NULL,
    p_claimscontentrights_clear boolean DEFAULT false,
    p_claimscontentrights BOOLEAN DEFAULT NULL,
    p_effectivefrom TIMESTAMPTZ DEFAULT NULL,
    p_effectiveto_clear boolean DEFAULT false,
    p_effectiveto TIMESTAMPTZ DEFAULT NULL,
    p_sourceurl_clear boolean DEFAULT false,
    p_sourceurl varchar(1000) DEFAULT NULL,
    p_lastverifiedat_clear boolean DEFAULT false,
    p_lastverifiedat TIMESTAMPTZ DEFAULT NULL,
    p_verifiedbyuserid_clear boolean DEFAULT false,
    p_verifiedbyuserid UUID DEFAULT NULL,
    p_notes_clear boolean DEFAULT false,
    p_notes TEXT DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIVendorAgreementTerms" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIVendorAgreementTerm"
        (
            "ID",
            "AgreementID",
                "ModelID",
                "AppliesOnAllPlatforms",
                "MaxRetentionDays",
                "CacheStorage",
                "TrainsOnData",
                "HumanReview",
                "ClaimsContentRights",
                "EffectiveFrom",
                "EffectiveTo",
                "SourceURL",
                "LastVerifiedAt",
                "VerifiedByUserID",
                "Notes",
                "Configuration"
        )
    VALUES
        (
            v_new_id,
            p_agreementid,
                CASE WHEN p_modelid_clear = true THEN NULL ELSE COALESCE(p_modelid, NULL) END,
                COALESCE(p_appliesonallplatforms, FALSE),
                CASE WHEN p_maxretentiondays_clear = true THEN NULL ELSE COALESCE(p_maxretentiondays, NULL) END,
                CASE WHEN p_cachestorage_clear = true THEN NULL ELSE COALESCE(p_cachestorage, NULL) END,
                CASE WHEN p_trainsondata_clear = true THEN NULL ELSE COALESCE(p_trainsondata, NULL) END,
                CASE WHEN p_humanreview_clear = true THEN NULL ELSE COALESCE(p_humanreview, NULL) END,
                CASE WHEN p_claimscontentrights_clear = true THEN NULL ELSE COALESCE(p_claimscontentrights, NULL) END,
                p_effectivefrom,
                CASE WHEN p_effectiveto_clear = true THEN NULL ELSE COALESCE(p_effectiveto, NULL) END,
                CASE WHEN p_sourceurl_clear = true THEN NULL ELSE COALESCE(p_sourceurl, NULL) END,
                CASE WHEN p_lastverifiedat_clear = true THEN NULL ELSE COALESCE(p_lastverifiedat, NULL) END,
                CASE WHEN p_verifiedbyuserid_clear = true THEN NULL ELSE COALESCE(p_verifiedbyuserid, NULL) END,
                CASE WHEN p_notes_clear = true THEN NULL ELSE COALESCE(p_notes, NULL) END,
                CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIVendorAgreementTerms"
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
          AND p.proname = 'spCreateAIVendorAgreementTerm'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."AIVendorAgreementTerm" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AIVendorAgreementTerm" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIVendorAgreementTerm" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIVendorAgreementTerm" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreement Terms
-- Item: spUpdateAIVendorAgreementTerm
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIVendorAgreementTerm
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIVendorAgreementTerm'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIVendorAgreementTerm"(
    p_id UUID,
    p_agreementid UUID DEFAULT NULL,
    p_modelid_clear boolean DEFAULT false,
    p_modelid UUID DEFAULT NULL,
    p_appliesonallplatforms BOOLEAN DEFAULT NULL,
    p_maxretentiondays_clear boolean DEFAULT false,
    p_maxretentiondays int DEFAULT NULL,
    p_cachestorage_clear boolean DEFAULT false,
    p_cachestorage varchar(30) DEFAULT NULL,
    p_trainsondata_clear boolean DEFAULT false,
    p_trainsondata BOOLEAN DEFAULT NULL,
    p_humanreview_clear boolean DEFAULT false,
    p_humanreview varchar(30) DEFAULT NULL,
    p_claimscontentrights_clear boolean DEFAULT false,
    p_claimscontentrights BOOLEAN DEFAULT NULL,
    p_effectivefrom TIMESTAMPTZ DEFAULT NULL,
    p_effectiveto_clear boolean DEFAULT false,
    p_effectiveto TIMESTAMPTZ DEFAULT NULL,
    p_sourceurl_clear boolean DEFAULT false,
    p_sourceurl varchar(1000) DEFAULT NULL,
    p_lastverifiedat_clear boolean DEFAULT false,
    p_lastverifiedat TIMESTAMPTZ DEFAULT NULL,
    p_verifiedbyuserid_clear boolean DEFAULT false,
    p_verifiedbyuserid UUID DEFAULT NULL,
    p_notes_clear boolean DEFAULT false,
    p_notes TEXT DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIVendorAgreementTerms" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIVendorAgreementTerm"
    SET
        "AgreementID" = COALESCE(p_agreementid, "AgreementID"),
        "ModelID" = CASE WHEN p_modelid_clear = true THEN NULL ELSE COALESCE(p_modelid, "ModelID") END,
        "AppliesOnAllPlatforms" = COALESCE(p_appliesonallplatforms, "AppliesOnAllPlatforms"),
        "MaxRetentionDays" = CASE WHEN p_maxretentiondays_clear = true THEN NULL ELSE COALESCE(p_maxretentiondays, "MaxRetentionDays") END,
        "CacheStorage" = CASE WHEN p_cachestorage_clear = true THEN NULL ELSE COALESCE(p_cachestorage, "CacheStorage") END,
        "TrainsOnData" = CASE WHEN p_trainsondata_clear = true THEN NULL ELSE COALESCE(p_trainsondata, "TrainsOnData") END,
        "HumanReview" = CASE WHEN p_humanreview_clear = true THEN NULL ELSE COALESCE(p_humanreview, "HumanReview") END,
        "ClaimsContentRights" = CASE WHEN p_claimscontentrights_clear = true THEN NULL ELSE COALESCE(p_claimscontentrights, "ClaimsContentRights") END,
        "EffectiveFrom" = COALESCE(p_effectivefrom, "EffectiveFrom"),
        "EffectiveTo" = CASE WHEN p_effectiveto_clear = true THEN NULL ELSE COALESCE(p_effectiveto, "EffectiveTo") END,
        "SourceURL" = CASE WHEN p_sourceurl_clear = true THEN NULL ELSE COALESCE(p_sourceurl, "SourceURL") END,
        "LastVerifiedAt" = CASE WHEN p_lastverifiedat_clear = true THEN NULL ELSE COALESCE(p_lastverifiedat, "LastVerifiedAt") END,
        "VerifiedByUserID" = CASE WHEN p_verifiedbyuserid_clear = true THEN NULL ELSE COALESCE(p_verifiedbyuserid, "VerifiedByUserID") END,
        "Notes" = CASE WHEN p_notes_clear = true THEN NULL ELSE COALESCE(p_notes, "Notes") END,
        "Configuration" = CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, "Configuration") END,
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
    SELECT * FROM "__mj"."vwAIVendorAgreementTerms"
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
          AND p.proname = 'spUpdateAIVendorAgreementTerm'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AIVendorAgreementTerm" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AIVendorAgreementTerm" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIVendorAgreementTerm" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "AgreementID", "ModelID", "AppliesOnAllPlatforms", "MaxRetentionDays", "CacheStorage", "TrainsOnData", "HumanReview", "ClaimsContentRights", "EffectiveFrom", "EffectiveTo", "SourceURL", "LastVerifiedAt", "VerifiedByUserID", "Notes", "Configuration") ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIVendorAgreementTerm" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "AgreementID", "ModelID", "AppliesOnAllPlatforms", "MaxRetentionDays", "CacheStorage", "TrainsOnData", "HumanReview", "ClaimsContentRights", "EffectiveFrom", "EffectiveTo", "SourceURL", "LastVerifiedAt", "VerifiedByUserID", "Notes", "Configuration") ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIVendorAgreementTerm table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_vendor_agreement_term"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_vendor_agreement_term" ON "__mj"."AIVendorAgreementTerm";

CREATE TRIGGER "trg_update_ai_vendor_agreement_term"
BEFORE UPDATE ON "__mj"."AIVendorAgreementTerm"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_vendor_agreement_term"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreement Terms
-- Item: spDeleteAIVendorAgreementTerm
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIVendorAgreementTerm
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIVendorAgreementTerm'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIVendorAgreementTerm"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AIVendorAgreementTerm"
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
          AND p.proname = 'spDeleteAIVendorAgreementTerm'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."AIVendorAgreementTerm" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIVendorAgreementTerm" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIVendorAgreementTerm" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIVendorAgreementTerm" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreementTerm" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreements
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
          AND t.relname = 'AIVendorAgreement'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'VendorID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_vendor_agreement_vendor_id"
            ON "__mj"."AIVendorAgreement" ("VendorID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreements
-- Item: vwAIVendorAgreements
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Vendor Agreements
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIVendorAgreement
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIVendorAgreements"
AS
SELECT
    a.*,
    MJAIVendor_VendorID."Name" AS "Vendor"
FROM
    "__mj"."AIVendorAgreement" AS a
LEFT OUTER JOIN
    "__mj"."AIVendor" AS MJAIVendor_VendorID
  ON
    "a"."VendorID" = MJAIVendor_VendorID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_target_grants TEXT[];
  v_target_comment TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner), pg_catalog.obj_description(c.oid, 'pg_class'),
      ARRAY(
        SELECT 'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
        FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
        WHERE g.grantee <> c.relowner
        ORDER BY g.grantee, g.privilege_type
      )
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name, v_target_comment, v_target_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIVendorAgreements'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIVendorAgreements', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIVendorAgreements'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIVendorAgreements');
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
    comment     TEXT,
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
        AND tc.relname = 'vwAIVendorAgreements'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment, depth)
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
      pg_catalog.obj_description(dc.oid, 'pg_class'),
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
                           AND tc.relname = 'vwAIVendorAgreements'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAIVendorAgreements', v_target_owner_name) AS label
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
      '__mj', 'vwAIVendorAgreements', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAIVendorAgreements" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAIVendorAgreements', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIVendorAgreements', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIVendorAgreements'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIVendorAgreements');
  END IF;

  -- Give the target back the grants and comment that the drop removed, without what default
  -- privileges added. CodeGen's own GRANTs, which follow the block, cover only the roles it knows.
  FOR v_revoke_grantee IN
    SELECT DISTINCT g.grantee
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
    WHERE n.nspname = '__mj'
      AND c.relname = 'vwAIVendorAgreements'
      AND g.grantee <> c.relowner
  LOOP
    IF v_revoke_grantee = 0 THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', '__mj', 'vwAIVendorAgreements');
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', '__mj', 'vwAIVendorAgreements', pg_catalog.pg_get_userbyid(v_revoke_grantee));
    END IF;
  END LOOP;
  FOREACH v_grant_stmt IN ARRAY COALESCE(v_target_grants, ARRAY[]::TEXT[]) LOOP
    EXECUTE v_grant_stmt;
  END LOOP;
  IF v_target_comment IS NOT NULL THEN
    EXECUTE format('COMMENT ON VIEW %I.%I IS %L', '__mj', 'vwAIVendorAgreements', v_target_comment);
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment FROM _vw_regen_deps ORDER BY depth, view_name LOOP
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

    IF rec.comment IS NOT NULL AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format('COMMENT ON %s %I.%I IS %L', CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END, rec.schema_name, rec.view_name, rec.comment);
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreements" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreements" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreements" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIVendorAgreements" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIVendorAgreements" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIVendorAgreements" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AIVendorAgreement" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE SELECT ON TABLE "__mj"."AIVendorAgreement" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAIVendorAgreements'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreements
-- Item: spCreateAIVendorAgreement
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIVendorAgreement
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIVendorAgreement'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIVendorAgreement"(
    p_id UUID DEFAULT NULL,
    p_vendorid UUID DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_agreementtype varchar(20) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_documenturl_clear boolean DEFAULT false,
    p_documenturl varchar(1000) DEFAULT NULL,
    p_effectivefrom_clear boolean DEFAULT false,
    p_effectivefrom TIMESTAMPTZ DEFAULT NULL,
    p_effectiveto_clear boolean DEFAULT false,
    p_effectiveto TIMESTAMPTZ DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIVendorAgreements" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIVendorAgreement"
        (
            "ID",
            "VendorID",
                "Name",
                "Description",
                "AgreementType",
                "Status",
                "DocumentURL",
                "EffectiveFrom",
                "EffectiveTo",
                "Configuration"
        )
    VALUES
        (
            v_new_id,
            p_vendorid,
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_agreementtype, 'Standard'),
                COALESCE(p_status, 'Draft'),
                CASE WHEN p_documenturl_clear = true THEN NULL ELSE COALESCE(p_documenturl, NULL) END,
                CASE WHEN p_effectivefrom_clear = true THEN NULL ELSE COALESCE(p_effectivefrom, NULL) END,
                CASE WHEN p_effectiveto_clear = true THEN NULL ELSE COALESCE(p_effectiveto, NULL) END,
                CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIVendorAgreements"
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
          AND p.proname = 'spCreateAIVendorAgreement'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."AIVendorAgreement" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AIVendorAgreement" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIVendorAgreement" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIVendorAgreement" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreements
-- Item: spUpdateAIVendorAgreement
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIVendorAgreement
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIVendorAgreement'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIVendorAgreement"(
    p_id UUID,
    p_vendorid UUID DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_agreementtype varchar(20) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_documenturl_clear boolean DEFAULT false,
    p_documenturl varchar(1000) DEFAULT NULL,
    p_effectivefrom_clear boolean DEFAULT false,
    p_effectivefrom TIMESTAMPTZ DEFAULT NULL,
    p_effectiveto_clear boolean DEFAULT false,
    p_effectiveto TIMESTAMPTZ DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIVendorAgreements" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIVendorAgreement"
    SET
        "VendorID" = COALESCE(p_vendorid, "VendorID"),
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "AgreementType" = COALESCE(p_agreementtype, "AgreementType"),
        "Status" = COALESCE(p_status, "Status"),
        "DocumentURL" = CASE WHEN p_documenturl_clear = true THEN NULL ELSE COALESCE(p_documenturl, "DocumentURL") END,
        "EffectiveFrom" = CASE WHEN p_effectivefrom_clear = true THEN NULL ELSE COALESCE(p_effectivefrom, "EffectiveFrom") END,
        "EffectiveTo" = CASE WHEN p_effectiveto_clear = true THEN NULL ELSE COALESCE(p_effectiveto, "EffectiveTo") END,
        "Configuration" = CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, "Configuration") END,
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
    SELECT * FROM "__mj"."vwAIVendorAgreements"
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
          AND p.proname = 'spUpdateAIVendorAgreement'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AIVendorAgreement" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AIVendorAgreement" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIVendorAgreement" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "VendorID", "Name", "Description", "AgreementType", "Status", "DocumentURL", "EffectiveFrom", "EffectiveTo", "Configuration") ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIVendorAgreement" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "VendorID", "Name", "Description", "AgreementType", "Status", "DocumentURL", "EffectiveFrom", "EffectiveTo", "Configuration") ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIVendorAgreement table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_vendor_agreement"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_vendor_agreement" ON "__mj"."AIVendorAgreement";

CREATE TRIGGER "trg_update_ai_vendor_agreement"
BEFORE UPDATE ON "__mj"."AIVendorAgreement"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_vendor_agreement"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Vendor Agreements
-- Item: spDeleteAIVendorAgreement
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIVendorAgreement
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIVendorAgreement'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIVendorAgreement"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AIVendorAgreement"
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
          AND p.proname = 'spDeleteAIVendorAgreement'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."AIVendorAgreement" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIVendorAgreement" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIVendorAgreement" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIVendorAgreement" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIVendorAgreement" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_parent_id"
            ON "__mj"."AIAgent" ("ParentID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ContextCompressionPromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_context_compression_prompt_id"
            ON "__mj"."AIAgent" ("ContextCompressionPromptID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_type_id"
            ON "__mj"."AIAgent" ("TypeID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultArtifactTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_default_artifact_type_id"
            ON "__mj"."AIAgent" ("DefaultArtifactTypeID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_owner_user_id"
            ON "__mj"."AIAgent" ("OwnerUserID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AttachmentStorageProviderID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_attachment_storage_provider_id"
            ON "__mj"."AIAgent" ("AttachmentStorageProviderID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CategoryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_category_id"
            ON "__mj"."AIAgent" ("CategoryID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultStorageAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_default_storage_account_id"
            ON "__mj"."AIAgent" ("DefaultStorageAccountID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultCoAgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_default_co_agent_id"
            ON "__mj"."AIAgent" ("DefaultCoAgentID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordingStorageProviderID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_recording_storage_provider_id"
            ON "__mj"."AIAgent" ("RecordingStorageProviderID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultMediaCollectionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_default_media_collection_id"
            ON "__mj"."AIAgent" ("DefaultMediaCollectionID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ConversationSummaryPromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_conversation_summary_prompt_id"
            ON "__mj"."AIAgent" ("ConversationSummaryPromptID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'BaseAgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_base_agent_id"
            ON "__mj"."AIAgent" ("BaseAgentID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RedactionModeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_redaction_mode_id"
            ON "__mj"."AIAgent" ("RedactionModeID");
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
          AND t.relname = 'AIAgent'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PrivacyRequirementID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_agent_privacy_requirement_id"
            ON "__mj"."AIAgent" ("PrivacyRequirementID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_parent_id_get_hierarchy_meta
-- ============================================================

------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: AIAgent.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_parent_id_get_hierarchy_meta"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS TABLE (
    "RootID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.depth + 1 AS depth,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIAgent" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.depth < 100
    )
    SELECT
        a."ID" AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM "__mj"."AIAgent"
        WHERE "ParentID" = p_record_id
    ) ch
    WHERE
        a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_parent_id_get_descendants
-- ============================================================

------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: AIAgent.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_parent_id_get_descendants"(
    p_root_id UUID,
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            "ID",
            "ParentID",
            0 AS relative_depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_root_id

        UNION ALL

        SELECT
            c."ID",
            c."ParentID",
            p.relative_depth + 1 AS relative_depth,
            p.path || c."ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent" c
        INNER JOIN
            cte_descendants p ON c."ParentID" = p."ID"
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d."ID" AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM "__mj"."AIAgent" WHERE "ParentID" = d."ID"))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM "__mj"."AIAgent" WHERE "ParentID" = d."ID") AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_parent_id_get_ancestors
-- ============================================================

------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: AIAgent.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_parent_id_get_ancestors"(
    p_record_id UUID
) RETURNS TABLE (
    "ID" UUID,
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS level_up,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.level_up + 1 AS level_up,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIAgent" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.level_up < 100
    )
    SELECT
        a."ID" AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_parent_id_get_root_id
-- ============================================================

------------------------------------------------------------
----- ROOT ID FUNCTION FOR: AIAgent.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_parent_id_get_root_id"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS UUID AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            "ID",
            "ParentID",
            "ID" AS root_parent_id,
            0 AS depth
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c."ID",
            c."ParentID",
            c."ID" AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            "__mj"."AIAgent" c
        INNER JOIN
            cte_root_parent p ON c."ID" = p."ParentID"
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE "ParentID" IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_base_agent_id_get_hierarchy_meta
-- ============================================================

------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: AIAgent.BaseAgentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_base_agent_id_get_hierarchy_meta"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS TABLE (
    "RootID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "BaseAgentID",
            0 AS depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."BaseAgentID",
            c.depth + 1 AS depth,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIAgent" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."BaseAgentID"
        WHERE
            c.depth < 100
    )
    SELECT
        a."ID" AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM "__mj"."AIAgent"
        WHERE "BaseAgentID" = p_record_id
    ) ch
    WHERE
        a."BaseAgentID" IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_base_agent_id_get_descendants
-- ============================================================

------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: AIAgent.BaseAgentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_base_agent_id_get_descendants"(
    p_root_id UUID,
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            "ID",
            "BaseAgentID",
            0 AS relative_depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_root_id

        UNION ALL

        SELECT
            c."ID",
            c."BaseAgentID",
            p.relative_depth + 1 AS relative_depth,
            p.path || c."ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent" c
        INNER JOIN
            cte_descendants p ON c."BaseAgentID" = p."ID"
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d."ID" AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM "__mj"."AIAgent" WHERE "BaseAgentID" = d."ID"))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM "__mj"."AIAgent" WHERE "BaseAgentID" = d."ID") AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_base_agent_id_get_ancestors
-- ============================================================

------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: AIAgent.BaseAgentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_base_agent_id_get_ancestors"(
    p_record_id UUID
) RETURNS TABLE (
    "ID" UUID,
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "BaseAgentID",
            0 AS level_up,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."BaseAgentID",
            c.level_up + 1 AS level_up,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIAgent" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."BaseAgentID"
        WHERE
            c.level_up < 100
    )
    SELECT
        a."ID" AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: fn_ai_agent_base_agent_id_get_root_id
-- ============================================================

------------------------------------------------------------
----- ROOT ID FUNCTION FOR: AIAgent.BaseAgentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_agent_base_agent_id_get_root_id"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS UUID AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            "ID",
            "BaseAgentID",
            "ID" AS root_parent_id,
            0 AS depth
        FROM
            "__mj"."AIAgent"
        WHERE
            "ID" = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c."ID",
            c."BaseAgentID",
            c."ID" AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            "__mj"."AIAgent" c
        INNER JOIN
            cte_root_parent p ON c."ID" = p."BaseAgentID"
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE "BaseAgentID" IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: vwAIAgents
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Agents
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIAgent
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIAgents"
AS
SELECT
    a.*,
    MJAIAgent_ParentID."Name" AS "Parent",
    MJAIPrompt_ContextCompressionPromptID."Name" AS "ContextCompressionPrompt",
    MJAIAgentType_TypeID."Name" AS "Type",
    MJArtifactType_DefaultArtifactTypeID."Name" AS "DefaultArtifactType",
    MJUser_OwnerUserID."Name" AS "OwnerUser",
    MJFileStorageProvider_AttachmentStorageProviderID."Name" AS "AttachmentStorageProvider",
    MJAIAgentCategory_CategoryID."Name" AS "Category",
    MJFileStorageAccount_DefaultStorageAccountID."Name" AS "DefaultStorageAccount",
    MJAIAgent_DefaultCoAgentID."Name" AS "DefaultCoAgent",
    MJFileStorageProvider_RecordingStorageProviderID."Name" AS "RecordingStorageProvider",
    MJCollection_DefaultMediaCollectionID."Name" AS "DefaultMediaCollection",
    MJAIPrompt_ConversationSummaryPromptID."Name" AS "ConversationSummaryPrompt",
    MJAIAgent_BaseAgentID."Name" AS "BaseAgent",
    MJRedactionMode_RedactionModeID."Name" AS "RedactionMode",
    MJAIPrivacyRequirement_PrivacyRequirementID."Name" AS "PrivacyRequirement",
    hier_ParentID."RootID" AS "RootParentID",
    hier_ParentID."Depth" AS "ParentIDDepth",
    hier_ParentID."Path" AS "ParentIDPath",
    hier_ParentID."IsLeaf" AS "ParentIDIsLeaf",
    hier_ParentID."ChildCount" AS "ParentIDChildCount",
    hier_BaseAgentID."RootID" AS "RootBaseAgentID",
    hier_BaseAgentID."Depth" AS "BaseAgentIDDepth",
    hier_BaseAgentID."Path" AS "BaseAgentIDPath",
    hier_BaseAgentID."IsLeaf" AS "BaseAgentIDIsLeaf",
    hier_BaseAgentID."ChildCount" AS "BaseAgentIDChildCount"
FROM
    "__mj"."AIAgent" AS a
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_ParentID
  ON
    "a"."ParentID" = MJAIAgent_ParentID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_ContextCompressionPromptID
  ON
    "a"."ContextCompressionPromptID" = MJAIPrompt_ContextCompressionPromptID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgentType" AS MJAIAgentType_TypeID
  ON
    "a"."TypeID" = MJAIAgentType_TypeID."ID"
LEFT OUTER JOIN
    "__mj"."ArtifactType" AS MJArtifactType_DefaultArtifactTypeID
  ON
    "a"."DefaultArtifactTypeID" = MJArtifactType_DefaultArtifactTypeID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "a"."OwnerUserID" = MJUser_OwnerUserID."ID"
LEFT OUTER JOIN
    "__mj"."FileStorageProvider" AS MJFileStorageProvider_AttachmentStorageProviderID
  ON
    "a"."AttachmentStorageProviderID" = MJFileStorageProvider_AttachmentStorageProviderID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgentCategory" AS MJAIAgentCategory_CategoryID
  ON
    "a"."CategoryID" = MJAIAgentCategory_CategoryID."ID"
LEFT OUTER JOIN
    "__mj"."FileStorageAccount" AS MJFileStorageAccount_DefaultStorageAccountID
  ON
    "a"."DefaultStorageAccountID" = MJFileStorageAccount_DefaultStorageAccountID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_DefaultCoAgentID
  ON
    "a"."DefaultCoAgentID" = MJAIAgent_DefaultCoAgentID."ID"
LEFT OUTER JOIN
    "__mj"."FileStorageProvider" AS MJFileStorageProvider_RecordingStorageProviderID
  ON
    "a"."RecordingStorageProviderID" = MJFileStorageProvider_RecordingStorageProviderID."ID"
LEFT OUTER JOIN
    "__mj"."Collection" AS MJCollection_DefaultMediaCollectionID
  ON
    "a"."DefaultMediaCollectionID" = MJCollection_DefaultMediaCollectionID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_ConversationSummaryPromptID
  ON
    "a"."ConversationSummaryPromptID" = MJAIPrompt_ConversationSummaryPromptID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_BaseAgentID
  ON
    "a"."BaseAgentID" = MJAIAgent_BaseAgentID."ID"
LEFT OUTER JOIN
    "__mj"."RedactionMode" AS MJRedactionMode_RedactionModeID
  ON
    "a"."RedactionModeID" = MJRedactionMode_RedactionModeID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrivacyRequirement" AS MJAIPrivacyRequirement_PrivacyRequirementID
  ON
    "a"."PrivacyRequirementID" = MJAIPrivacyRequirement_PrivacyRequirementID."ID"

LEFT JOIN LATERAL "__mj"."fn_ai_agent_parent_id_get_hierarchy_meta"(a."ID", a."ParentID") AS hier_ParentID ON true
LEFT JOIN LATERAL "__mj"."fn_ai_agent_base_agent_id_get_hierarchy_meta"(a."ID", a."BaseAgentID") AS hier_BaseAgentID ON true
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_target_grants TEXT[];
  v_target_comment TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner), pg_catalog.obj_description(c.oid, 'pg_class'),
      ARRAY(
        SELECT 'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
        FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
        WHERE g.grantee <> c.relowner
        ORDER BY g.grantee, g.privilege_type
      )
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name, v_target_comment, v_target_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIAgents'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIAgents', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIAgents'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIAgents');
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
    comment     TEXT,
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
        AND tc.relname = 'vwAIAgents'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment, depth)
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
      pg_catalog.obj_description(dc.oid, 'pg_class'),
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
                           AND tc.relname = 'vwAIAgents'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAIAgents', v_target_owner_name) AS label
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
      '__mj', 'vwAIAgents', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAIAgents" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAIAgents', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIAgents', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIAgents'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIAgents');
  END IF;

  -- Give the target back the grants and comment that the drop removed, without what default
  -- privileges added. CodeGen's own GRANTs, which follow the block, cover only the roles it knows.
  FOR v_revoke_grantee IN
    SELECT DISTINCT g.grantee
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
    WHERE n.nspname = '__mj'
      AND c.relname = 'vwAIAgents'
      AND g.grantee <> c.relowner
  LOOP
    IF v_revoke_grantee = 0 THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', '__mj', 'vwAIAgents');
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', '__mj', 'vwAIAgents', pg_catalog.pg_get_userbyid(v_revoke_grantee));
    END IF;
  END LOOP;
  FOREACH v_grant_stmt IN ARRAY COALESCE(v_target_grants, ARRAY[]::TEXT[]) LOOP
    EXECUTE v_grant_stmt;
  END LOOP;
  IF v_target_comment IS NOT NULL THEN
    EXECUTE format('COMMENT ON VIEW %I.%I IS %L', '__mj', 'vwAIAgents', v_target_comment);
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment FROM _vw_regen_deps ORDER BY depth, view_name LOOP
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

    IF rec.comment IS NOT NULL AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format('COMMENT ON %s %I.%I IS %L', CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END, rec.schema_name, rec.view_name, rec.comment);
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIAgents" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIAgents" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIAgents" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIAgents" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIAgents" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIAgents" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIAgents" TO "cdp_UI"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AIAgent" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAIAgents'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIAgent" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIAgent" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIAgent" TO "cdp_UI"';
        END IF;
    END IF;
END $$;
DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwAIAgentsActive"') IS NOT NULL THEN
    EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIAgentsActive" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Developer'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIAgentsActive" FROM "cdp_Developer"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Integration'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIAgentsActive" FROM "cdp_Integration"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_UI'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIAgentsActive" FROM "cdp_UI"'';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Developer'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwAIAgentsActive" TO "cdp_Developer"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Integration'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwAIAgentsActive" TO "cdp_Integration"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_UI'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwAIAgentsActive" TO "cdp_UI"'';
    END IF;
END $$;';
  END IF;
END
$if_view_exists$;


DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwAIAgentsActive"') IS NOT NULL THEN
    EXECUTE 'SELECT "__mj"."spRebindLayeredOuterView"(''__mj'', ''vwAIAgentsActive'', ''vwAIAgents'');';
  END IF;
END
$if_view_exists$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: spCreateAIAgent
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIAgent (JSON-arg shape)
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIAgent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIAgent"(p_data JSONB)
RETURNS SETOF "__mj"."vwAIAgents"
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

    -- Build column / value lists from keys present in p_data. Absent keys are
    -- omitted entirely so the column's DEFAULT applies (matching the typed-arg
    -- sproc's default-substitution semantics).
    FOREACH v_field_name IN ARRAY ARRAY['Name', 'Description', 'LogoURL', 'ParentID', 'ExposeAsAction', 'ExecutionOrder', 'ExecutionMode', 'EnableContextCompression', 'ContextCompressionMessageThreshold', 'ContextCompressionPromptID', 'ContextCompressionMessageRetentionCount', 'TypeID', 'Status', 'DriverClass', 'IconClass', 'ModelSelectionMode', 'PayloadDownstreamPaths', 'PayloadUpstreamPaths', 'PayloadSelfReadPaths', 'PayloadSelfWritePaths', 'PayloadScope', 'FinalPayloadValidation', 'FinalPayloadValidationMode', 'FinalPayloadValidationMaxRetries', 'MaxCostPerRun', 'MaxTokensPerRun', 'MaxIterationsPerRun', 'MaxTimePerRun', 'MinExecutionsPerRun', 'MaxExecutionsPerRun', 'StartingPayloadValidation', 'StartingPayloadValidationMode', 'DefaultPromptEffortLevel', 'ChatHandlingOption', 'DefaultArtifactTypeID', 'OwnerUserID', 'InvocationMode', 'ArtifactCreationMode', 'FunctionalRequirements', 'TechnicalDesign', 'InjectNotes', 'MaxNotesToInject', 'NoteInjectionStrategy', 'InjectExamples', 'MaxExamplesToInject', 'ExampleInjectionStrategy', 'IsRestricted', 'MessageMode', 'MaxMessages', 'AttachmentStorageProviderID', 'AttachmentRootPath', 'InlineStorageThresholdBytes', 'AgentTypePromptParams', 'ScopeConfig', 'NoteRetentionDays', 'ExampleRetentionDays', 'AutoArchiveEnabled', 'RerankerConfiguration', 'CategoryID', 'AllowEphemeralClientTools', 'DefaultStorageAccountID', 'SearchScopeAccess', 'AcceptUnregisteredFiles', 'DefaultCoAgentID', 'TypeConfiguration', 'AllowMemoryWrite', 'RecordingDefault', 'RecordingStorageProviderID', 'DefaultMediaCollectionID', 'SupportsPlanMode', 'AcceptsSkills', 'SkillActivationMode', 'RequirePlanMode', 'ContextWindowMaxTokens', 'CompactionTriggerPercent', 'CompactionTargetPercent', 'ConversationSummaryPromptID', 'DeclareActionsAsNativeTools', 'MaxSubAgentConsultRounds', 'Isolation', 'BaseAgentID', 'InstantiationMode', 'AdditionalInstructions', 'IsPrimaryInstance', 'Configuration', 'AllowInFlightMemorySearch', 'RedactionModeID', 'EmailAddress', 'PhoneNumber', 'PrivacyRequirementID']
    LOOP
        IF p_data ? v_field_name THEN
            v_cast_expr := CASE v_field_name
        WHEN 'Name' THEN '($1->>''Name'')'
        WHEN 'Description' THEN '($1->>''Description'')'
        WHEN 'LogoURL' THEN '($1->>''LogoURL'')'
        WHEN 'ParentID' THEN '($1->>''ParentID'')::UUID'
        WHEN 'ExposeAsAction' THEN 'COALESCE(($1->>''ExposeAsAction'')::BOOLEAN, FALSE)'
        WHEN 'ExecutionOrder' THEN 'COALESCE(($1->>''ExecutionOrder'')::INT, 0)'
        WHEN 'ExecutionMode' THEN 'COALESCE(($1->>''ExecutionMode''), ''Sequential'')'
        WHEN 'EnableContextCompression' THEN 'COALESCE(($1->>''EnableContextCompression'')::BOOLEAN, FALSE)'
        WHEN 'ContextCompressionMessageThreshold' THEN '($1->>''ContextCompressionMessageThreshold'')::INT'
        WHEN 'ContextCompressionPromptID' THEN '($1->>''ContextCompressionPromptID'')::UUID'
        WHEN 'ContextCompressionMessageRetentionCount' THEN '($1->>''ContextCompressionMessageRetentionCount'')::INT'
        WHEN 'TypeID' THEN '($1->>''TypeID'')::UUID'
        WHEN 'Status' THEN 'COALESCE(($1->>''Status''), ''Pending'')'
        WHEN 'DriverClass' THEN '($1->>''DriverClass'')'
        WHEN 'IconClass' THEN '($1->>''IconClass'')'
        WHEN 'ModelSelectionMode' THEN 'COALESCE(($1->>''ModelSelectionMode''), ''Agent Type'')'
        WHEN 'PayloadDownstreamPaths' THEN 'COALESCE(($1->>''PayloadDownstreamPaths''), ''["*"]'')'
        WHEN 'PayloadUpstreamPaths' THEN 'COALESCE(($1->>''PayloadUpstreamPaths''), ''["*"]'')'
        WHEN 'PayloadSelfReadPaths' THEN '($1->>''PayloadSelfReadPaths'')'
        WHEN 'PayloadSelfWritePaths' THEN '($1->>''PayloadSelfWritePaths'')'
        WHEN 'PayloadScope' THEN '($1->>''PayloadScope'')'
        WHEN 'FinalPayloadValidation' THEN '($1->>''FinalPayloadValidation'')'
        WHEN 'FinalPayloadValidationMode' THEN 'COALESCE(($1->>''FinalPayloadValidationMode''), ''Retry'')'
        WHEN 'FinalPayloadValidationMaxRetries' THEN 'COALESCE(($1->>''FinalPayloadValidationMaxRetries'')::INT, 3)'
        WHEN 'MaxCostPerRun' THEN '($1->>''MaxCostPerRun'')::DECIMAL(10, 4)'
        WHEN 'MaxTokensPerRun' THEN '($1->>''MaxTokensPerRun'')::INT'
        WHEN 'MaxIterationsPerRun' THEN '($1->>''MaxIterationsPerRun'')::INT'
        WHEN 'MaxTimePerRun' THEN '($1->>''MaxTimePerRun'')::INT'
        WHEN 'MinExecutionsPerRun' THEN '($1->>''MinExecutionsPerRun'')::INT'
        WHEN 'MaxExecutionsPerRun' THEN '($1->>''MaxExecutionsPerRun'')::INT'
        WHEN 'StartingPayloadValidation' THEN '($1->>''StartingPayloadValidation'')'
        WHEN 'StartingPayloadValidationMode' THEN 'COALESCE(($1->>''StartingPayloadValidationMode''), ''Fail'')'
        WHEN 'DefaultPromptEffortLevel' THEN '($1->>''DefaultPromptEffortLevel'')::INT'
        WHEN 'ChatHandlingOption' THEN '($1->>''ChatHandlingOption'')'
        WHEN 'DefaultArtifactTypeID' THEN '($1->>''DefaultArtifactTypeID'')::UUID'
        WHEN 'OwnerUserID' THEN 'CASE WHEN ($1->>''OwnerUserID'')::UUID = ''00000000-0000-0000-0000-000000000000''::uuid THEN ''ECAFCCEC-6A37-EF11-86D4-000D3A4E707E'' ELSE COALESCE(($1->>''OwnerUserID'')::UUID, ''ECAFCCEC-6A37-EF11-86D4-000D3A4E707E'') END'
        WHEN 'InvocationMode' THEN 'COALESCE(($1->>''InvocationMode''), ''Any'')'
        WHEN 'ArtifactCreationMode' THEN 'COALESCE(($1->>''ArtifactCreationMode''), ''Always'')'
        WHEN 'FunctionalRequirements' THEN '($1->>''FunctionalRequirements'')'
        WHEN 'TechnicalDesign' THEN '($1->>''TechnicalDesign'')'
        WHEN 'InjectNotes' THEN 'COALESCE(($1->>''InjectNotes'')::BOOLEAN, TRUE)'
        WHEN 'MaxNotesToInject' THEN 'COALESCE(($1->>''MaxNotesToInject'')::INT, 5)'
        WHEN 'NoteInjectionStrategy' THEN 'COALESCE(($1->>''NoteInjectionStrategy''), ''Relevant'')'
        WHEN 'InjectExamples' THEN 'COALESCE(($1->>''InjectExamples'')::BOOLEAN, FALSE)'
        WHEN 'MaxExamplesToInject' THEN 'COALESCE(($1->>''MaxExamplesToInject'')::INT, 3)'
        WHEN 'ExampleInjectionStrategy' THEN 'COALESCE(($1->>''ExampleInjectionStrategy''), ''Semantic'')'
        WHEN 'IsRestricted' THEN 'COALESCE(($1->>''IsRestricted'')::BOOLEAN, FALSE)'
        WHEN 'MessageMode' THEN 'COALESCE(($1->>''MessageMode''), ''None'')'
        WHEN 'MaxMessages' THEN '($1->>''MaxMessages'')::INT'
        WHEN 'AttachmentStorageProviderID' THEN '($1->>''AttachmentStorageProviderID'')::UUID'
        WHEN 'AttachmentRootPath' THEN '($1->>''AttachmentRootPath'')'
        WHEN 'InlineStorageThresholdBytes' THEN '($1->>''InlineStorageThresholdBytes'')::INT'
        WHEN 'AgentTypePromptParams' THEN '($1->>''AgentTypePromptParams'')'
        WHEN 'ScopeConfig' THEN '($1->>''ScopeConfig'')'
        WHEN 'NoteRetentionDays' THEN '($1->>''NoteRetentionDays'')::INT'
        WHEN 'ExampleRetentionDays' THEN '($1->>''ExampleRetentionDays'')::INT'
        WHEN 'AutoArchiveEnabled' THEN 'COALESCE(($1->>''AutoArchiveEnabled'')::BOOLEAN, TRUE)'
        WHEN 'RerankerConfiguration' THEN '($1->>''RerankerConfiguration'')'
        WHEN 'CategoryID' THEN '($1->>''CategoryID'')::UUID'
        WHEN 'AllowEphemeralClientTools' THEN 'COALESCE(($1->>''AllowEphemeralClientTools'')::BOOLEAN, TRUE)'
        WHEN 'DefaultStorageAccountID' THEN '($1->>''DefaultStorageAccountID'')::UUID'
        WHEN 'SearchScopeAccess' THEN 'COALESCE(($1->>''SearchScopeAccess''), ''None'')'
        WHEN 'AcceptUnregisteredFiles' THEN 'COALESCE(($1->>''AcceptUnregisteredFiles'')::BOOLEAN, FALSE)'
        WHEN 'DefaultCoAgentID' THEN '($1->>''DefaultCoAgentID'')::UUID'
        WHEN 'TypeConfiguration' THEN '($1->>''TypeConfiguration'')'
        WHEN 'AllowMemoryWrite' THEN 'COALESCE(($1->>''AllowMemoryWrite'')::BOOLEAN, TRUE)'
        WHEN 'RecordingDefault' THEN '($1->>''RecordingDefault'')'
        WHEN 'RecordingStorageProviderID' THEN '($1->>''RecordingStorageProviderID'')::UUID'
        WHEN 'DefaultMediaCollectionID' THEN '($1->>''DefaultMediaCollectionID'')::UUID'
        WHEN 'SupportsPlanMode' THEN 'COALESCE(($1->>''SupportsPlanMode'')::BOOLEAN, TRUE)'
        WHEN 'AcceptsSkills' THEN 'COALESCE(($1->>''AcceptsSkills''), ''None'')'
        WHEN 'SkillActivationMode' THEN 'COALESCE(($1->>''SkillActivationMode''), ''RequestedOnly'')'
        WHEN 'RequirePlanMode' THEN 'COALESCE(($1->>''RequirePlanMode'')::BOOLEAN, FALSE)'
        WHEN 'ContextWindowMaxTokens' THEN '($1->>''ContextWindowMaxTokens'')::INT'
        WHEN 'CompactionTriggerPercent' THEN '($1->>''CompactionTriggerPercent'')::INT'
        WHEN 'CompactionTargetPercent' THEN '($1->>''CompactionTargetPercent'')::INT'
        WHEN 'ConversationSummaryPromptID' THEN '($1->>''ConversationSummaryPromptID'')::UUID'
        WHEN 'DeclareActionsAsNativeTools' THEN 'COALESCE(($1->>''DeclareActionsAsNativeTools'')::BOOLEAN, TRUE)'
        WHEN 'MaxSubAgentConsultRounds' THEN '($1->>''MaxSubAgentConsultRounds'')::INT'
        WHEN 'Isolation' THEN 'COALESCE(($1->>''Isolation''), ''InProcess'')'
        WHEN 'BaseAgentID' THEN '($1->>''BaseAgentID'')::UUID'
        WHEN 'InstantiationMode' THEN 'COALESCE(($1->>''InstantiationMode''), ''None'')'
        WHEN 'AdditionalInstructions' THEN '($1->>''AdditionalInstructions'')'
        WHEN 'IsPrimaryInstance' THEN 'COALESCE(($1->>''IsPrimaryInstance'')::BOOLEAN, FALSE)'
        WHEN 'Configuration' THEN '($1->>''Configuration'')'
        WHEN 'AllowInFlightMemorySearch' THEN 'COALESCE(($1->>''AllowInFlightMemorySearch'')::BOOLEAN, FALSE)'
        WHEN 'RedactionModeID' THEN '($1->>''RedactionModeID'')::UUID'
        WHEN 'EmailAddress' THEN '($1->>''EmailAddress'')'
        WHEN 'PhoneNumber' THEN '($1->>''PhoneNumber'')'
        WHEN 'PrivacyRequirementID' THEN '($1->>''PrivacyRequirementID'')::UUID'
            END;
            v_col_list := v_col_list || ', ' || quote_ident(v_field_name);
            v_val_list := v_val_list || ', ' || v_cast_expr;
        END IF;
    END LOOP;

    v_sql := format(
        'INSERT INTO "__mj"."AIAgent" (%s) VALUES (%s)',
        v_col_list,
        v_val_list
    );
    -- Pass p_data as a positional parameter so the cast expressions inside
    -- v_val_list (which reference $1) can read the JSONB payload.
    EXECUTE v_sql USING p_data;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIAgents"
    WHERE "ID" = v_id;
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
          AND p.proname = 'spCreateAIAgent'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."AIAgent" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIAgent" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIAgent" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAgent" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIAgent" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIAgent" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAgent" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIAgent" TO "cdp_UI"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIAgent" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAgent" TO "cdp_UI"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: spUpdateAIAgent
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIAgent (JSON-arg shape)
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIAgent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIAgent"(p_data JSONB)
RETURNS SETOF "__mj"."vwAIAgents"
AS $$
DECLARE
    v_id UUID := (p_data->>'ID')::UUID;
    v_updated_count INTEGER;
BEGIN
    IF p_data IS NULL OR NOT (p_data ? 'ID') THEN
        RAISE EXCEPTION 'spUpdateAIAgent: p_data must include "ID"';
    END IF;

    UPDATE "__mj"."AIAgent"
    SET
        "Name" = CASE WHEN p_data ? 'Name' THEN (p_data->>'Name') ELSE "Name" END,
        "Description" = CASE WHEN p_data ? 'Description' THEN (p_data->>'Description') ELSE "Description" END,
        "LogoURL" = CASE WHEN p_data ? 'LogoURL' THEN (p_data->>'LogoURL') ELSE "LogoURL" END,
        "ParentID" = CASE WHEN p_data ? 'ParentID' THEN (p_data->>'ParentID')::UUID ELSE "ParentID" END,
        "ExposeAsAction" = CASE WHEN p_data ? 'ExposeAsAction' THEN (p_data->>'ExposeAsAction')::BOOLEAN ELSE "ExposeAsAction" END,
        "ExecutionOrder" = CASE WHEN p_data ? 'ExecutionOrder' THEN (p_data->>'ExecutionOrder')::INT ELSE "ExecutionOrder" END,
        "ExecutionMode" = CASE WHEN p_data ? 'ExecutionMode' THEN (p_data->>'ExecutionMode') ELSE "ExecutionMode" END,
        "EnableContextCompression" = CASE WHEN p_data ? 'EnableContextCompression' THEN (p_data->>'EnableContextCompression')::BOOLEAN ELSE "EnableContextCompression" END,
        "ContextCompressionMessageThreshold" = CASE WHEN p_data ? 'ContextCompressionMessageThreshold' THEN (p_data->>'ContextCompressionMessageThreshold')::INT ELSE "ContextCompressionMessageThreshold" END,
        "ContextCompressionPromptID" = CASE WHEN p_data ? 'ContextCompressionPromptID' THEN (p_data->>'ContextCompressionPromptID')::UUID ELSE "ContextCompressionPromptID" END,
        "ContextCompressionMessageRetentionCount" = CASE WHEN p_data ? 'ContextCompressionMessageRetentionCount' THEN (p_data->>'ContextCompressionMessageRetentionCount')::INT ELSE "ContextCompressionMessageRetentionCount" END,
        "TypeID" = CASE WHEN p_data ? 'TypeID' THEN (p_data->>'TypeID')::UUID ELSE "TypeID" END,
        "Status" = CASE WHEN p_data ? 'Status' THEN (p_data->>'Status') ELSE "Status" END,
        "DriverClass" = CASE WHEN p_data ? 'DriverClass' THEN (p_data->>'DriverClass') ELSE "DriverClass" END,
        "IconClass" = CASE WHEN p_data ? 'IconClass' THEN (p_data->>'IconClass') ELSE "IconClass" END,
        "ModelSelectionMode" = CASE WHEN p_data ? 'ModelSelectionMode' THEN (p_data->>'ModelSelectionMode') ELSE "ModelSelectionMode" END,
        "PayloadDownstreamPaths" = CASE WHEN p_data ? 'PayloadDownstreamPaths' THEN (p_data->>'PayloadDownstreamPaths') ELSE "PayloadDownstreamPaths" END,
        "PayloadUpstreamPaths" = CASE WHEN p_data ? 'PayloadUpstreamPaths' THEN (p_data->>'PayloadUpstreamPaths') ELSE "PayloadUpstreamPaths" END,
        "PayloadSelfReadPaths" = CASE WHEN p_data ? 'PayloadSelfReadPaths' THEN (p_data->>'PayloadSelfReadPaths') ELSE "PayloadSelfReadPaths" END,
        "PayloadSelfWritePaths" = CASE WHEN p_data ? 'PayloadSelfWritePaths' THEN (p_data->>'PayloadSelfWritePaths') ELSE "PayloadSelfWritePaths" END,
        "PayloadScope" = CASE WHEN p_data ? 'PayloadScope' THEN (p_data->>'PayloadScope') ELSE "PayloadScope" END,
        "FinalPayloadValidation" = CASE WHEN p_data ? 'FinalPayloadValidation' THEN (p_data->>'FinalPayloadValidation') ELSE "FinalPayloadValidation" END,
        "FinalPayloadValidationMode" = CASE WHEN p_data ? 'FinalPayloadValidationMode' THEN (p_data->>'FinalPayloadValidationMode') ELSE "FinalPayloadValidationMode" END,
        "FinalPayloadValidationMaxRetries" = CASE WHEN p_data ? 'FinalPayloadValidationMaxRetries' THEN (p_data->>'FinalPayloadValidationMaxRetries')::INT ELSE "FinalPayloadValidationMaxRetries" END,
        "MaxCostPerRun" = CASE WHEN p_data ? 'MaxCostPerRun' THEN (p_data->>'MaxCostPerRun')::DECIMAL(10, 4) ELSE "MaxCostPerRun" END,
        "MaxTokensPerRun" = CASE WHEN p_data ? 'MaxTokensPerRun' THEN (p_data->>'MaxTokensPerRun')::INT ELSE "MaxTokensPerRun" END,
        "MaxIterationsPerRun" = CASE WHEN p_data ? 'MaxIterationsPerRun' THEN (p_data->>'MaxIterationsPerRun')::INT ELSE "MaxIterationsPerRun" END,
        "MaxTimePerRun" = CASE WHEN p_data ? 'MaxTimePerRun' THEN (p_data->>'MaxTimePerRun')::INT ELSE "MaxTimePerRun" END,
        "MinExecutionsPerRun" = CASE WHEN p_data ? 'MinExecutionsPerRun' THEN (p_data->>'MinExecutionsPerRun')::INT ELSE "MinExecutionsPerRun" END,
        "MaxExecutionsPerRun" = CASE WHEN p_data ? 'MaxExecutionsPerRun' THEN (p_data->>'MaxExecutionsPerRun')::INT ELSE "MaxExecutionsPerRun" END,
        "StartingPayloadValidation" = CASE WHEN p_data ? 'StartingPayloadValidation' THEN (p_data->>'StartingPayloadValidation') ELSE "StartingPayloadValidation" END,
        "StartingPayloadValidationMode" = CASE WHEN p_data ? 'StartingPayloadValidationMode' THEN (p_data->>'StartingPayloadValidationMode') ELSE "StartingPayloadValidationMode" END,
        "DefaultPromptEffortLevel" = CASE WHEN p_data ? 'DefaultPromptEffortLevel' THEN (p_data->>'DefaultPromptEffortLevel')::INT ELSE "DefaultPromptEffortLevel" END,
        "ChatHandlingOption" = CASE WHEN p_data ? 'ChatHandlingOption' THEN (p_data->>'ChatHandlingOption') ELSE "ChatHandlingOption" END,
        "DefaultArtifactTypeID" = CASE WHEN p_data ? 'DefaultArtifactTypeID' THEN (p_data->>'DefaultArtifactTypeID')::UUID ELSE "DefaultArtifactTypeID" END,
        "OwnerUserID" = CASE WHEN p_data ? 'OwnerUserID' THEN (p_data->>'OwnerUserID')::UUID ELSE "OwnerUserID" END,
        "InvocationMode" = CASE WHEN p_data ? 'InvocationMode' THEN (p_data->>'InvocationMode') ELSE "InvocationMode" END,
        "ArtifactCreationMode" = CASE WHEN p_data ? 'ArtifactCreationMode' THEN (p_data->>'ArtifactCreationMode') ELSE "ArtifactCreationMode" END,
        "FunctionalRequirements" = CASE WHEN p_data ? 'FunctionalRequirements' THEN (p_data->>'FunctionalRequirements') ELSE "FunctionalRequirements" END,
        "TechnicalDesign" = CASE WHEN p_data ? 'TechnicalDesign' THEN (p_data->>'TechnicalDesign') ELSE "TechnicalDesign" END,
        "InjectNotes" = CASE WHEN p_data ? 'InjectNotes' THEN (p_data->>'InjectNotes')::BOOLEAN ELSE "InjectNotes" END,
        "MaxNotesToInject" = CASE WHEN p_data ? 'MaxNotesToInject' THEN (p_data->>'MaxNotesToInject')::INT ELSE "MaxNotesToInject" END,
        "NoteInjectionStrategy" = CASE WHEN p_data ? 'NoteInjectionStrategy' THEN (p_data->>'NoteInjectionStrategy') ELSE "NoteInjectionStrategy" END,
        "InjectExamples" = CASE WHEN p_data ? 'InjectExamples' THEN (p_data->>'InjectExamples')::BOOLEAN ELSE "InjectExamples" END,
        "MaxExamplesToInject" = CASE WHEN p_data ? 'MaxExamplesToInject' THEN (p_data->>'MaxExamplesToInject')::INT ELSE "MaxExamplesToInject" END,
        "ExampleInjectionStrategy" = CASE WHEN p_data ? 'ExampleInjectionStrategy' THEN (p_data->>'ExampleInjectionStrategy') ELSE "ExampleInjectionStrategy" END,
        "IsRestricted" = CASE WHEN p_data ? 'IsRestricted' THEN (p_data->>'IsRestricted')::BOOLEAN ELSE "IsRestricted" END,
        "MessageMode" = CASE WHEN p_data ? 'MessageMode' THEN (p_data->>'MessageMode') ELSE "MessageMode" END,
        "MaxMessages" = CASE WHEN p_data ? 'MaxMessages' THEN (p_data->>'MaxMessages')::INT ELSE "MaxMessages" END,
        "AttachmentStorageProviderID" = CASE WHEN p_data ? 'AttachmentStorageProviderID' THEN (p_data->>'AttachmentStorageProviderID')::UUID ELSE "AttachmentStorageProviderID" END,
        "AttachmentRootPath" = CASE WHEN p_data ? 'AttachmentRootPath' THEN (p_data->>'AttachmentRootPath') ELSE "AttachmentRootPath" END,
        "InlineStorageThresholdBytes" = CASE WHEN p_data ? 'InlineStorageThresholdBytes' THEN (p_data->>'InlineStorageThresholdBytes')::INT ELSE "InlineStorageThresholdBytes" END,
        "AgentTypePromptParams" = CASE WHEN p_data ? 'AgentTypePromptParams' THEN (p_data->>'AgentTypePromptParams') ELSE "AgentTypePromptParams" END,
        "ScopeConfig" = CASE WHEN p_data ? 'ScopeConfig' THEN (p_data->>'ScopeConfig') ELSE "ScopeConfig" END,
        "NoteRetentionDays" = CASE WHEN p_data ? 'NoteRetentionDays' THEN (p_data->>'NoteRetentionDays')::INT ELSE "NoteRetentionDays" END,
        "ExampleRetentionDays" = CASE WHEN p_data ? 'ExampleRetentionDays' THEN (p_data->>'ExampleRetentionDays')::INT ELSE "ExampleRetentionDays" END,
        "AutoArchiveEnabled" = CASE WHEN p_data ? 'AutoArchiveEnabled' THEN (p_data->>'AutoArchiveEnabled')::BOOLEAN ELSE "AutoArchiveEnabled" END,
        "RerankerConfiguration" = CASE WHEN p_data ? 'RerankerConfiguration' THEN (p_data->>'RerankerConfiguration') ELSE "RerankerConfiguration" END,
        "CategoryID" = CASE WHEN p_data ? 'CategoryID' THEN (p_data->>'CategoryID')::UUID ELSE "CategoryID" END,
        "AllowEphemeralClientTools" = CASE WHEN p_data ? 'AllowEphemeralClientTools' THEN (p_data->>'AllowEphemeralClientTools')::BOOLEAN ELSE "AllowEphemeralClientTools" END,
        "DefaultStorageAccountID" = CASE WHEN p_data ? 'DefaultStorageAccountID' THEN (p_data->>'DefaultStorageAccountID')::UUID ELSE "DefaultStorageAccountID" END,
        "SearchScopeAccess" = CASE WHEN p_data ? 'SearchScopeAccess' THEN (p_data->>'SearchScopeAccess') ELSE "SearchScopeAccess" END,
        "AcceptUnregisteredFiles" = CASE WHEN p_data ? 'AcceptUnregisteredFiles' THEN (p_data->>'AcceptUnregisteredFiles')::BOOLEAN ELSE "AcceptUnregisteredFiles" END,
        "DefaultCoAgentID" = CASE WHEN p_data ? 'DefaultCoAgentID' THEN (p_data->>'DefaultCoAgentID')::UUID ELSE "DefaultCoAgentID" END,
        "TypeConfiguration" = CASE WHEN p_data ? 'TypeConfiguration' THEN (p_data->>'TypeConfiguration') ELSE "TypeConfiguration" END,
        "AllowMemoryWrite" = CASE WHEN p_data ? 'AllowMemoryWrite' THEN (p_data->>'AllowMemoryWrite')::BOOLEAN ELSE "AllowMemoryWrite" END,
        "RecordingDefault" = CASE WHEN p_data ? 'RecordingDefault' THEN (p_data->>'RecordingDefault') ELSE "RecordingDefault" END,
        "RecordingStorageProviderID" = CASE WHEN p_data ? 'RecordingStorageProviderID' THEN (p_data->>'RecordingStorageProviderID')::UUID ELSE "RecordingStorageProviderID" END,
        "DefaultMediaCollectionID" = CASE WHEN p_data ? 'DefaultMediaCollectionID' THEN (p_data->>'DefaultMediaCollectionID')::UUID ELSE "DefaultMediaCollectionID" END,
        "SupportsPlanMode" = CASE WHEN p_data ? 'SupportsPlanMode' THEN (p_data->>'SupportsPlanMode')::BOOLEAN ELSE "SupportsPlanMode" END,
        "AcceptsSkills" = CASE WHEN p_data ? 'AcceptsSkills' THEN (p_data->>'AcceptsSkills') ELSE "AcceptsSkills" END,
        "SkillActivationMode" = CASE WHEN p_data ? 'SkillActivationMode' THEN (p_data->>'SkillActivationMode') ELSE "SkillActivationMode" END,
        "RequirePlanMode" = CASE WHEN p_data ? 'RequirePlanMode' THEN (p_data->>'RequirePlanMode')::BOOLEAN ELSE "RequirePlanMode" END,
        "ContextWindowMaxTokens" = CASE WHEN p_data ? 'ContextWindowMaxTokens' THEN (p_data->>'ContextWindowMaxTokens')::INT ELSE "ContextWindowMaxTokens" END,
        "CompactionTriggerPercent" = CASE WHEN p_data ? 'CompactionTriggerPercent' THEN (p_data->>'CompactionTriggerPercent')::INT ELSE "CompactionTriggerPercent" END,
        "CompactionTargetPercent" = CASE WHEN p_data ? 'CompactionTargetPercent' THEN (p_data->>'CompactionTargetPercent')::INT ELSE "CompactionTargetPercent" END,
        "ConversationSummaryPromptID" = CASE WHEN p_data ? 'ConversationSummaryPromptID' THEN (p_data->>'ConversationSummaryPromptID')::UUID ELSE "ConversationSummaryPromptID" END,
        "DeclareActionsAsNativeTools" = CASE WHEN p_data ? 'DeclareActionsAsNativeTools' THEN (p_data->>'DeclareActionsAsNativeTools')::BOOLEAN ELSE "DeclareActionsAsNativeTools" END,
        "MaxSubAgentConsultRounds" = CASE WHEN p_data ? 'MaxSubAgentConsultRounds' THEN (p_data->>'MaxSubAgentConsultRounds')::INT ELSE "MaxSubAgentConsultRounds" END,
        "Isolation" = CASE WHEN p_data ? 'Isolation' THEN (p_data->>'Isolation') ELSE "Isolation" END,
        "BaseAgentID" = CASE WHEN p_data ? 'BaseAgentID' THEN (p_data->>'BaseAgentID')::UUID ELSE "BaseAgentID" END,
        "InstantiationMode" = CASE WHEN p_data ? 'InstantiationMode' THEN (p_data->>'InstantiationMode') ELSE "InstantiationMode" END,
        "AdditionalInstructions" = CASE WHEN p_data ? 'AdditionalInstructions' THEN (p_data->>'AdditionalInstructions') ELSE "AdditionalInstructions" END,
        "IsPrimaryInstance" = CASE WHEN p_data ? 'IsPrimaryInstance' THEN (p_data->>'IsPrimaryInstance')::BOOLEAN ELSE "IsPrimaryInstance" END,
        "Configuration" = CASE WHEN p_data ? 'Configuration' THEN (p_data->>'Configuration') ELSE "Configuration" END,
        "AllowInFlightMemorySearch" = CASE WHEN p_data ? 'AllowInFlightMemorySearch' THEN (p_data->>'AllowInFlightMemorySearch')::BOOLEAN ELSE "AllowInFlightMemorySearch" END,
        "RedactionModeID" = CASE WHEN p_data ? 'RedactionModeID' THEN (p_data->>'RedactionModeID')::UUID ELSE "RedactionModeID" END,
        "EmailAddress" = CASE WHEN p_data ? 'EmailAddress' THEN (p_data->>'EmailAddress') ELSE "EmailAddress" END,
        "PhoneNumber" = CASE WHEN p_data ? 'PhoneNumber' THEN (p_data->>'PhoneNumber') ELSE "PhoneNumber" END,
        "PrivacyRequirementID" = CASE WHEN p_data ? 'PrivacyRequirementID' THEN (p_data->>'PrivacyRequirementID')::UUID ELSE "PrivacyRequirementID" END,
        "__mj_UpdatedAt" = NOW()
    WHERE
        "ID" = v_id;

    GET DIAGNOSTICS v_updated_count = ROW_COUNT;

    IF v_updated_count = 0 THEN
        -- Nothing was updated, return empty result set
        RETURN;
    END IF;

    -- Return the updated record from the base view
    RETURN QUERY
    SELECT * FROM "__mj"."vwAIAgents"
    WHERE "ID" = v_id;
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
          AND p.proname = 'spUpdateAIAgent'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AIAgent" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIAgent" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIAgent" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "LogoURL", "ParentID", "ExposeAsAction", "ExecutionOrder", "ExecutionMode", "EnableContextCompression", "ContextCompressionMessageThreshold", "ContextCompressionPromptID", "ContextCompressionMessageRetentionCount", "TypeID", "Status", "DriverClass", "IconClass", "ModelSelectionMode", "PayloadDownstreamPaths", "PayloadUpstreamPaths", "PayloadSelfReadPaths", "PayloadSelfWritePaths", "PayloadScope", "FinalPayloadValidation", "FinalPayloadValidationMode", "FinalPayloadValidationMaxRetries", "MaxCostPerRun", "MaxTokensPerRun", "MaxIterationsPerRun", "MaxTimePerRun", "MinExecutionsPerRun", "MaxExecutionsPerRun", "StartingPayloadValidation", "StartingPayloadValidationMode", "DefaultPromptEffortLevel", "ChatHandlingOption", "DefaultArtifactTypeID", "OwnerUserID", "InvocationMode", "ArtifactCreationMode", "FunctionalRequirements", "TechnicalDesign", "InjectNotes", "MaxNotesToInject", "NoteInjectionStrategy", "InjectExamples", "MaxExamplesToInject", "ExampleInjectionStrategy", "IsRestricted", "MessageMode", "MaxMessages", "AttachmentStorageProviderID", "AttachmentRootPath", "InlineStorageThresholdBytes", "AgentTypePromptParams", "ScopeConfig", "NoteRetentionDays", "ExampleRetentionDays", "AutoArchiveEnabled", "RerankerConfiguration", "CategoryID", "AllowEphemeralClientTools", "DefaultStorageAccountID", "SearchScopeAccess", "AcceptUnregisteredFiles", "DefaultCoAgentID", "TypeConfiguration", "AllowMemoryWrite", "RecordingDefault", "RecordingStorageProviderID", "DefaultMediaCollectionID", "SupportsPlanMode", "AcceptsSkills", "SkillActivationMode", "RequirePlanMode", "ContextWindowMaxTokens", "CompactionTriggerPercent", "CompactionTargetPercent", "ConversationSummaryPromptID", "DeclareActionsAsNativeTools", "MaxSubAgentConsultRounds", "Isolation", "BaseAgentID", "InstantiationMode", "AdditionalInstructions", "IsPrimaryInstance", "Configuration", "AllowInFlightMemorySearch", "RedactionModeID", "EmailAddress", "PhoneNumber", "PrivacyRequirementID") ON TABLE "__mj"."AIAgent" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIAgent" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIAgent" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "LogoURL", "ParentID", "ExposeAsAction", "ExecutionOrder", "ExecutionMode", "EnableContextCompression", "ContextCompressionMessageThreshold", "ContextCompressionPromptID", "ContextCompressionMessageRetentionCount", "TypeID", "Status", "DriverClass", "IconClass", "ModelSelectionMode", "PayloadDownstreamPaths", "PayloadUpstreamPaths", "PayloadSelfReadPaths", "PayloadSelfWritePaths", "PayloadScope", "FinalPayloadValidation", "FinalPayloadValidationMode", "FinalPayloadValidationMaxRetries", "MaxCostPerRun", "MaxTokensPerRun", "MaxIterationsPerRun", "MaxTimePerRun", "MinExecutionsPerRun", "MaxExecutionsPerRun", "StartingPayloadValidation", "StartingPayloadValidationMode", "DefaultPromptEffortLevel", "ChatHandlingOption", "DefaultArtifactTypeID", "OwnerUserID", "InvocationMode", "ArtifactCreationMode", "FunctionalRequirements", "TechnicalDesign", "InjectNotes", "MaxNotesToInject", "NoteInjectionStrategy", "InjectExamples", "MaxExamplesToInject", "ExampleInjectionStrategy", "IsRestricted", "MessageMode", "MaxMessages", "AttachmentStorageProviderID", "AttachmentRootPath", "InlineStorageThresholdBytes", "AgentTypePromptParams", "ScopeConfig", "NoteRetentionDays", "ExampleRetentionDays", "AutoArchiveEnabled", "RerankerConfiguration", "CategoryID", "AllowEphemeralClientTools", "DefaultStorageAccountID", "SearchScopeAccess", "AcceptUnregisteredFiles", "DefaultCoAgentID", "TypeConfiguration", "AllowMemoryWrite", "RecordingDefault", "RecordingStorageProviderID", "DefaultMediaCollectionID", "SupportsPlanMode", "AcceptsSkills", "SkillActivationMode", "RequirePlanMode", "ContextWindowMaxTokens", "CompactionTriggerPercent", "CompactionTargetPercent", "ConversationSummaryPromptID", "DeclareActionsAsNativeTools", "MaxSubAgentConsultRounds", "Isolation", "BaseAgentID", "InstantiationMode", "AdditionalInstructions", "IsPrimaryInstance", "Configuration", "AllowInFlightMemorySearch", "RedactionModeID", "EmailAddress", "PhoneNumber", "PrivacyRequirementID") ON TABLE "__mj"."AIAgent" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIAgent" TO "cdp_UI"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIAgent" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "LogoURL", "ParentID", "ExposeAsAction", "ExecutionOrder", "ExecutionMode", "EnableContextCompression", "ContextCompressionMessageThreshold", "ContextCompressionPromptID", "ContextCompressionMessageRetentionCount", "TypeID", "Status", "DriverClass", "IconClass", "ModelSelectionMode", "PayloadDownstreamPaths", "PayloadUpstreamPaths", "PayloadSelfReadPaths", "PayloadSelfWritePaths", "PayloadScope", "FinalPayloadValidation", "FinalPayloadValidationMode", "FinalPayloadValidationMaxRetries", "MaxCostPerRun", "MaxTokensPerRun", "MaxIterationsPerRun", "MaxTimePerRun", "MinExecutionsPerRun", "MaxExecutionsPerRun", "StartingPayloadValidation", "StartingPayloadValidationMode", "DefaultPromptEffortLevel", "ChatHandlingOption", "DefaultArtifactTypeID", "OwnerUserID", "InvocationMode", "ArtifactCreationMode", "FunctionalRequirements", "TechnicalDesign", "InjectNotes", "MaxNotesToInject", "NoteInjectionStrategy", "InjectExamples", "MaxExamplesToInject", "ExampleInjectionStrategy", "IsRestricted", "MessageMode", "MaxMessages", "AttachmentStorageProviderID", "AttachmentRootPath", "InlineStorageThresholdBytes", "AgentTypePromptParams", "ScopeConfig", "NoteRetentionDays", "ExampleRetentionDays", "AutoArchiveEnabled", "RerankerConfiguration", "CategoryID", "AllowEphemeralClientTools", "DefaultStorageAccountID", "SearchScopeAccess", "AcceptUnregisteredFiles", "DefaultCoAgentID", "TypeConfiguration", "AllowMemoryWrite", "RecordingDefault", "RecordingStorageProviderID", "DefaultMediaCollectionID", "SupportsPlanMode", "AcceptsSkills", "SkillActivationMode", "RequirePlanMode", "ContextWindowMaxTokens", "CompactionTriggerPercent", "CompactionTargetPercent", "ConversationSummaryPromptID", "DeclareActionsAsNativeTools", "MaxSubAgentConsultRounds", "Isolation", "BaseAgentID", "InstantiationMode", "AdditionalInstructions", "IsPrimaryInstance", "Configuration", "AllowInFlightMemorySearch", "RedactionModeID", "EmailAddress", "PhoneNumber", "PrivacyRequirementID") ON TABLE "__mj"."AIAgent" TO "cdp_UI"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAgent table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_agent"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_agent" ON "__mj"."AIAgent";

CREATE TRIGGER "trg_update_ai_agent"
BEFORE UPDATE ON "__mj"."AIAgent"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_agent"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Agents
-- Item: spDeleteAIAgent
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIAgent
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIAgent'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIAgent"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Set MJ: AI Agent Actions.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentAction"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentAction"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Artifact Types records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentArtifactType"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentArtifactType"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Channel Rate Ledgers records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentChannelRateLedger"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentChannelRateLedger"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Client Tools records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentClientTool"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentClientTool"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Co Agents records via CoAgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentCoAgent"
        WHERE "CoAgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentCoAgent"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Co Agents.TargetAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentCoAgent"
        WHERE "TargetAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentCoAgent"
        SET "TargetAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Configurations records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentConfiguration"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentConfiguration"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Credentials records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentCredential"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentCredential"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Data Sources records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentDataSource"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentDataSource"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Examples records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentExample"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentExample"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Learning Cycle Proposals.TargetAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentLearningCycleProposal"
        WHERE "TargetAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentLearningCycleProposal"
        SET "TargetAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Learning Cycles records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentLearningCycle"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentLearningCycle"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Modalities records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentModality"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentModality"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Models.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentModel"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentModel"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agent Notes.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentNote"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentNote"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Permissions records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentPermission"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentPermission"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Personas records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentPersona"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentPersona"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Prompts records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentPrompt"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentPrompt"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Relationships records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRelationship"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRelationship"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Relationships records via SubAgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRelationship"
        WHERE "SubAgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRelationship"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Requests records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRequest"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRequest"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Rhythm Templates records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRhythmTemplate"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRhythmTemplate"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Rubrics records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRubric"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRubric"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Runs records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRun"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentRun"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Search Scopes records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentSearchScope"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentSearchScope"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Sessions records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentSession"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentSession"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Skills records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentSkill"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentSkill"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Steps records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentStep"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentStep"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Steps.SubAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentStep"
        WHERE "SubAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentStep"
        SET "SubAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Suggestions records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentSuggestion"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentSuggestion"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Agent User Policies records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentUserPolicy"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentUserPolicy"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agents.ParentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgent"
        WHERE "ParentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgent"
        SET "ParentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agents.DefaultCoAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgent"
        WHERE "DefaultCoAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgent"
        SET "DefaultCoAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agents.BaseAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgent"
        WHERE "BaseAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgent"
        SET "BaseAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Bridge Agent Identities records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIBridgeAgentIdentity"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIBridgeAgentIdentity"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Result Cache.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIResultCache"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIResultCache"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Skill Sub Agents records via SubAgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AISkillSubAgent"
        WHERE "SubAgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAISkillSubAgent"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Actions.CreatedByAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Action"
        WHERE "CreatedByAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Action"
        SET "CreatedByAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Agent Channel Participants records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AgentChannelParticipant"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAgentChannelParticipant"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Conversation Details.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ConversationDetail"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."ConversationDetail"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Conversation Widget Instances records via PinnedAgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ConversationWidgetInstance"
        WHERE "PinnedAgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteConversationWidgetInstance"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Conversations.DefaultAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Conversation"
        WHERE "DefaultAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Conversation"
        SET "DefaultAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Entity Documents.ReasoningAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."EntityDocument"
        WHERE "ReasoningAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."EntityDocument"
        SET "ReasoningAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Inbox Accounts.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."InboxAccount"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."InboxAccount"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Inbox Agent Extensions.AIAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."InboxAgentExtension"
        WHERE "AIAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."InboxAgentExtension"
        SET "AIAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Interaction Events.ActorAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."InteractionEvent"
        WHERE "ActorAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."InteractionEvent"
        SET "ActorAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Interaction Offers.OfferedByAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."InteractionOffer"
        WHERE "OfferedByAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."InteractionOffer"
        SET "OfferedByAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Meeting Chat Messages.SenderAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MeetingChatMessage"
        WHERE "SenderAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."MeetingChatMessage"
        SET "SenderAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Meeting Participants.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MeetingParticipant"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."MeetingParticipant"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Messaging App Agents records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."MessagingAppAgent"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteMessagingAppAgent"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Record Digest Types.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."RecordDigestType"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."RecordDigestType"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Record Processes.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."RecordProcess"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."RecordProcess"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Search Execution Logs.AIAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."SearchExecutionLog"
        WHERE "AIAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."SearchExecutionLog"
        SET "AIAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Tasks.AgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Task"
        WHERE "AgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Task"
        SET "AgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Tours.GuideAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Tour"
        WHERE "GuideAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Tour"
        SET "GuideAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: User Notifications.SourceAgentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."UserNotification"
        WHERE "SourceAgentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."UserNotification"
        SET "SourceAgentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Workflow Enrollments records via AgentID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."WorkflowEnrollment"
        WHERE "AgentID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteWorkflowEnrollment"(v_rec."ID");
    END LOOP;

    
    DELETE FROM "__mj"."AIAgent"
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
          AND p.proname = 'spDeleteAIAgent'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."AIAgent" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIAgent" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIAgent" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAgent" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIAgent" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIAgent" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAgent" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIAgent" TO "cdp_UI"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIAgent" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAgent" TO "cdp_UI"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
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
          AND t.relname = 'AIConfiguration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultPromptForContextCompressionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_configuration_default_prompt_for_context_co"
            ON "__mj"."AIConfiguration" ("DefaultPromptForContextCompressionID");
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
          AND t.relname = 'AIConfiguration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultPromptForContextSummarizationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_configuration_default_prompt_for_context_su"
            ON "__mj"."AIConfiguration" ("DefaultPromptForContextSummarizationID");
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
          AND t.relname = 'AIConfiguration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultStorageProviderID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_configuration_default_storage_provider_id"
            ON "__mj"."AIConfiguration" ("DefaultStorageProviderID");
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
          AND t.relname = 'AIConfiguration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_configuration_parent_id"
            ON "__mj"."AIConfiguration" ("ParentID");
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
          AND t.relname = 'AIConfiguration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultRedactionModeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_configuration_default_redaction_mode_id"
            ON "__mj"."AIConfiguration" ("DefaultRedactionModeID");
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
          AND t.relname = 'AIConfiguration'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultPrivacyRequirementID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_configuration_default_privacy_requirement_i"
            ON "__mj"."AIConfiguration" ("DefaultPrivacyRequirementID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: fn_ai_configuration_parent_id_get_hierarchy_meta
-- ============================================================

------------------------------------------------------------
----- HIERARCHY METADATA FUNCTION FOR: AIConfiguration.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_configuration_parent_id_get_hierarchy_meta"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS TABLE (
    "RootID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIConfiguration"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.depth + 1 AS depth,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIConfiguration" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.depth < 100
    )
    SELECT
        a."ID" AS "RootID",
        a.depth::INTEGER AS "Depth",
        a.path::TEXT AS "Path",
        (ch.child_count = 0)::BOOLEAN AS "IsLeaf",
        ch.child_count AS "ChildCount"
    FROM
        cte_ancestors a
    CROSS JOIN LATERAL (
        SELECT COUNT(1)::INTEGER AS child_count
        FROM "__mj"."AIConfiguration"
        WHERE "ParentID" = p_record_id
    ) ch
    WHERE
        a."ParentID" IS NULL OR p_parent_id IS NULL
    ORDER BY
        a.depth DESC
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: fn_ai_configuration_parent_id_get_descendants
-- ============================================================

------------------------------------------------------------
----- DESCENDANTS FUNCTION FOR: AIConfiguration.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_configuration_parent_id_get_descendants"(
    p_root_id UUID,
    p_max_depth INTEGER DEFAULT NULL
) RETURNS TABLE (
    "ID" UUID,
    "Depth" INTEGER,
    "Path" TEXT,
    "IsLeaf" BOOLEAN,
    "ChildCount" INTEGER
) AS $$
    WITH RECURSIVE cte_descendants AS (
        SELECT
            "ID",
            "ParentID",
            0 AS relative_depth,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIConfiguration"
        WHERE
            "ID" = p_root_id

        UNION ALL

        SELECT
            c."ID",
            c."ParentID",
            p.relative_depth + 1 AS relative_depth,
            p.path || c."ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIConfiguration" c
        INNER JOIN
            cte_descendants p ON c."ParentID" = p."ID"
        WHERE
            (p_max_depth IS NULL OR p.relative_depth < p_max_depth)
            AND p.relative_depth < 100
    )
    SELECT
        d."ID" AS "ID",
        d.relative_depth AS "Depth",
        d.path AS "Path",
        (NOT EXISTS (SELECT 1 FROM "__mj"."AIConfiguration" WHERE "ParentID" = d."ID"))::BOOLEAN AS "IsLeaf",
        (SELECT COUNT(1)::INTEGER FROM "__mj"."AIConfiguration" WHERE "ParentID" = d."ID") AS "ChildCount"
    FROM
        cte_descendants d;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: fn_ai_configuration_parent_id_get_ancestors
-- ============================================================

------------------------------------------------------------
----- ANCESTORS FUNCTION FOR: AIConfiguration.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_configuration_parent_id_get_ancestors"(
    p_record_id UUID
) RETURNS TABLE (
    "ID" UUID,
    "LevelUp" INTEGER,
    "Path" TEXT
) AS $$
    WITH RECURSIVE cte_ancestors AS (
        SELECT
            "ID",
            "ParentID",
            0 AS level_up,
            '/' || "ID"::TEXT || '/' AS path
        FROM
            "__mj"."AIConfiguration"
        WHERE
            "ID" = p_record_id

        UNION ALL

        SELECT
            p."ID",
            p."ParentID",
            c.level_up + 1 AS level_up,
            '/' || p."ID"::TEXT || c.path AS path
        FROM
            "__mj"."AIConfiguration" p
        INNER JOIN
            cte_ancestors c ON p."ID" = c."ParentID"
        WHERE
            c.level_up < 100
    )
    SELECT
        a."ID" AS "ID",
        a.level_up AS "LevelUp",
        a.path AS "Path"
    FROM
        cte_ancestors a;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: fn_ai_configuration_parent_id_get_root_id
-- ============================================================

------------------------------------------------------------
----- ROOT ID FUNCTION FOR: AIConfiguration.ParentID
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_ai_configuration_parent_id_get_root_id"(
    p_record_id UUID,
    p_parent_id UUID
) RETURNS UUID AS $$
    WITH RECURSIVE cte_root_parent AS (
        -- Anchor: Start from p_parent_id if not null, otherwise start from p_record_id
        SELECT
            "ID",
            "ParentID",
            "ID" AS root_parent_id,
            0 AS depth
        FROM
            "__mj"."AIConfiguration"
        WHERE
            "ID" = COALESCE(p_parent_id, p_record_id)

        UNION ALL

        -- Recursive: Keep going up the hierarchy
        SELECT
            c."ID",
            c."ParentID",
            c."ID" AS root_parent_id,
            p.depth + 1 AS depth
        FROM
            "__mj"."AIConfiguration" c
        INNER JOIN
            cte_root_parent p ON c."ID" = p."ParentID"
        WHERE
            p.depth < 100  -- Prevent infinite loops
    )
    SELECT root_parent_id
    FROM cte_root_parent
    WHERE "ParentID" IS NULL
    ORDER BY root_parent_id
    LIMIT 1;
$$ LANGUAGE sql STABLE;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: vwAIConfigurations
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Configurations
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIConfiguration
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIConfigurations"
AS
SELECT
    a.*,
    MJAIPrompt_DefaultPromptForContextCompressionID."Name" AS "DefaultPromptForContextCompression",
    MJAIPrompt_DefaultPromptForContextSummarizationID."Name" AS "DefaultPromptForContextSummarization",
    MJFileStorageProvider_DefaultStorageProviderID."Name" AS "DefaultStorageProvider",
    MJAIConfiguration_ParentID."Name" AS "Parent",
    MJRedactionMode_DefaultRedactionModeID."Name" AS "DefaultRedactionMode",
    MJAIPrivacyRequirement_DefaultPrivacyRequirementID."Name" AS "DefaultPrivacyRequirement",
    hier_ParentID."RootID" AS "RootParentID",
    hier_ParentID."Depth" AS "ParentIDDepth",
    hier_ParentID."Path" AS "ParentIDPath",
    hier_ParentID."IsLeaf" AS "ParentIDIsLeaf",
    hier_ParentID."ChildCount" AS "ParentIDChildCount"
FROM
    "__mj"."AIConfiguration" AS a
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_DefaultPromptForContextCompressionID
  ON
    "a"."DefaultPromptForContextCompressionID" = MJAIPrompt_DefaultPromptForContextCompressionID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_DefaultPromptForContextSummarizationID
  ON
    "a"."DefaultPromptForContextSummarizationID" = MJAIPrompt_DefaultPromptForContextSummarizationID."ID"
LEFT OUTER JOIN
    "__mj"."FileStorageProvider" AS MJFileStorageProvider_DefaultStorageProviderID
  ON
    "a"."DefaultStorageProviderID" = MJFileStorageProvider_DefaultStorageProviderID."ID"
LEFT OUTER JOIN
    "__mj"."AIConfiguration" AS MJAIConfiguration_ParentID
  ON
    "a"."ParentID" = MJAIConfiguration_ParentID."ID"
LEFT OUTER JOIN
    "__mj"."RedactionMode" AS MJRedactionMode_DefaultRedactionModeID
  ON
    "a"."DefaultRedactionModeID" = MJRedactionMode_DefaultRedactionModeID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrivacyRequirement" AS MJAIPrivacyRequirement_DefaultPrivacyRequirementID
  ON
    "a"."DefaultPrivacyRequirementID" = MJAIPrivacyRequirement_DefaultPrivacyRequirementID."ID"

LEFT JOIN LATERAL "__mj"."fn_ai_configuration_parent_id_get_hierarchy_meta"(a."ID", a."ParentID") AS hier_ParentID ON true
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_target_grants TEXT[];
  v_target_comment TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner), pg_catalog.obj_description(c.oid, 'pg_class'),
      ARRAY(
        SELECT 'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
        FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
        WHERE g.grantee <> c.relowner
        ORDER BY g.grantee, g.privilege_type
      )
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name, v_target_comment, v_target_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIConfigurations'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIConfigurations', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIConfigurations'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIConfigurations');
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
    comment     TEXT,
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
        AND tc.relname = 'vwAIConfigurations'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment, depth)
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
      pg_catalog.obj_description(dc.oid, 'pg_class'),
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
                           AND tc.relname = 'vwAIConfigurations'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAIConfigurations', v_target_owner_name) AS label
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
      '__mj', 'vwAIConfigurations', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAIConfigurations" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAIConfigurations', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIConfigurations', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIConfigurations'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIConfigurations');
  END IF;

  -- Give the target back the grants and comment that the drop removed, without what default
  -- privileges added. CodeGen's own GRANTs, which follow the block, cover only the roles it knows.
  FOR v_revoke_grantee IN
    SELECT DISTINCT g.grantee
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
    WHERE n.nspname = '__mj'
      AND c.relname = 'vwAIConfigurations'
      AND g.grantee <> c.relowner
  LOOP
    IF v_revoke_grantee = 0 THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', '__mj', 'vwAIConfigurations');
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', '__mj', 'vwAIConfigurations', pg_catalog.pg_get_userbyid(v_revoke_grantee));
    END IF;
  END LOOP;
  FOREACH v_grant_stmt IN ARRAY COALESCE(v_target_grants, ARRAY[]::TEXT[]) LOOP
    EXECUTE v_grant_stmt;
  END LOOP;
  IF v_target_comment IS NOT NULL THEN
    EXECUTE format('COMMENT ON VIEW %I.%I IS %L', '__mj', 'vwAIConfigurations', v_target_comment);
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment FROM _vw_regen_deps ORDER BY depth, view_name LOOP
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

    IF rec.comment IS NOT NULL AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format('COMMENT ON %s %I.%I IS %L', CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END, rec.schema_name, rec.view_name, rec.comment);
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIConfigurations" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIConfigurations" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIConfigurations" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIConfigurations" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIConfigurations" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIConfigurations" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIConfigurations" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AIConfiguration" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAIConfigurations'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIConfiguration" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIConfiguration" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIConfiguration" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: spCreateAIConfiguration
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIConfiguration
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIConfiguration'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIConfiguration"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_isdefault BOOLEAN DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_defaultpromptforcontextcompressionid_clear boolean DEFAULT false,
    p_defaultpromptforcontextcompressionid UUID DEFAULT NULL,
    p_defaultpromptforcontextsummarizationid_clear boolean DEFAULT false,
    p_defaultpromptforcontextsummarizationid UUID DEFAULT NULL,
    p_defaultstorageproviderid_clear boolean DEFAULT false,
    p_defaultstorageproviderid UUID DEFAULT NULL,
    p_defaultstoragerootpath_clear boolean DEFAULT false,
    p_defaultstoragerootpath varchar(500) DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL,
    p_defaultredactionmodeid_clear boolean DEFAULT false,
    p_defaultredactionmodeid UUID DEFAULT NULL,
    p_defaultprivacyrequirementid_clear boolean DEFAULT false,
    p_defaultprivacyrequirementid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIConfigurations" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIConfiguration"
        (
            "ID",
            "Name",
                "Description",
                "IsDefault",
                "Status",
                "DefaultPromptForContextCompressionID",
                "DefaultPromptForContextSummarizationID",
                "DefaultStorageProviderID",
                "DefaultStorageRootPath",
                "ParentID",
                "DefaultRedactionModeID",
                "DefaultPrivacyRequirementID"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_isdefault, FALSE),
                COALESCE(p_status, 'Active'),
                CASE WHEN p_defaultpromptforcontextcompressionid_clear = true THEN NULL ELSE COALESCE(p_defaultpromptforcontextcompressionid, NULL) END,
                CASE WHEN p_defaultpromptforcontextsummarizationid_clear = true THEN NULL ELSE COALESCE(p_defaultpromptforcontextsummarizationid, NULL) END,
                CASE WHEN p_defaultstorageproviderid_clear = true THEN NULL ELSE COALESCE(p_defaultstorageproviderid, NULL) END,
                CASE WHEN p_defaultstoragerootpath_clear = true THEN NULL ELSE COALESCE(p_defaultstoragerootpath, NULL) END,
                CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, NULL) END,
                CASE WHEN p_defaultredactionmodeid_clear = true THEN NULL ELSE COALESCE(p_defaultredactionmodeid, NULL) END,
                CASE WHEN p_defaultprivacyrequirementid_clear = true THEN NULL ELSE COALESCE(p_defaultprivacyrequirementid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIConfigurations"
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
          AND p.proname = 'spCreateAIConfiguration'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."AIConfiguration" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AIConfiguration" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIConfiguration" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIConfiguration" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIConfiguration" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIConfiguration" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIConfiguration" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIConfiguration" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: spUpdateAIConfiguration
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIConfiguration
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIConfiguration'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIConfiguration"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_isdefault BOOLEAN DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_defaultpromptforcontextcompressionid_clear boolean DEFAULT false,
    p_defaultpromptforcontextcompressionid UUID DEFAULT NULL,
    p_defaultpromptforcontextsummarizationid_clear boolean DEFAULT false,
    p_defaultpromptforcontextsummarizationid UUID DEFAULT NULL,
    p_defaultstorageproviderid_clear boolean DEFAULT false,
    p_defaultstorageproviderid UUID DEFAULT NULL,
    p_defaultstoragerootpath_clear boolean DEFAULT false,
    p_defaultstoragerootpath varchar(500) DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL,
    p_defaultredactionmodeid_clear boolean DEFAULT false,
    p_defaultredactionmodeid UUID DEFAULT NULL,
    p_defaultprivacyrequirementid_clear boolean DEFAULT false,
    p_defaultprivacyrequirementid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIConfigurations" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIConfiguration"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "IsDefault" = COALESCE(p_isdefault, "IsDefault"),
        "Status" = COALESCE(p_status, "Status"),
        "DefaultPromptForContextCompressionID" = CASE WHEN p_defaultpromptforcontextcompressionid_clear = true THEN NULL ELSE COALESCE(p_defaultpromptforcontextcompressionid, "DefaultPromptForContextCompressionID") END,
        "DefaultPromptForContextSummarizationID" = CASE WHEN p_defaultpromptforcontextsummarizationid_clear = true THEN NULL ELSE COALESCE(p_defaultpromptforcontextsummarizationid, "DefaultPromptForContextSummarizationID") END,
        "DefaultStorageProviderID" = CASE WHEN p_defaultstorageproviderid_clear = true THEN NULL ELSE COALESCE(p_defaultstorageproviderid, "DefaultStorageProviderID") END,
        "DefaultStorageRootPath" = CASE WHEN p_defaultstoragerootpath_clear = true THEN NULL ELSE COALESCE(p_defaultstoragerootpath, "DefaultStorageRootPath") END,
        "ParentID" = CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, "ParentID") END,
        "DefaultRedactionModeID" = CASE WHEN p_defaultredactionmodeid_clear = true THEN NULL ELSE COALESCE(p_defaultredactionmodeid, "DefaultRedactionModeID") END,
        "DefaultPrivacyRequirementID" = CASE WHEN p_defaultprivacyrequirementid_clear = true THEN NULL ELSE COALESCE(p_defaultprivacyrequirementid, "DefaultPrivacyRequirementID") END,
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
    SELECT * FROM "__mj"."vwAIConfigurations"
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
          AND p.proname = 'spUpdateAIConfiguration'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AIConfiguration" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AIConfiguration" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIConfiguration" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIConfiguration" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "IsDefault", "Status", "DefaultPromptForContextCompressionID", "DefaultPromptForContextSummarizationID", "DefaultStorageProviderID", "DefaultStorageRootPath", "ParentID", "DefaultRedactionModeID", "DefaultPrivacyRequirementID") ON TABLE "__mj"."AIConfiguration" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIConfiguration" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIConfiguration" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "IsDefault", "Status", "DefaultPromptForContextCompressionID", "DefaultPromptForContextSummarizationID", "DefaultStorageProviderID", "DefaultStorageRootPath", "ParentID", "DefaultRedactionModeID", "DefaultPrivacyRequirementID") ON TABLE "__mj"."AIConfiguration" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIConfiguration table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_configuration"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_configuration" ON "__mj"."AIConfiguration";

CREATE TRIGGER "trg_update_ai_configuration"
BEFORE UPDATE ON "__mj"."AIConfiguration"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_configuration"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Configurations
-- Item: spDeleteAIConfiguration
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIConfiguration
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIConfiguration'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIConfiguration"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Set MJ: AI Agent Configurations.AIConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentConfiguration"
        WHERE "AIConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentConfiguration"
        SET "AIConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Prompts records via ConfigurationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentPrompt"
        WHERE "ConfigurationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentPrompt"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Rhythm Templates.DefaultAgentConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRhythmTemplate"
        WHERE "DefaultAgentConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentRhythmTemplate"
        SET "DefaultAgentConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agent Runs.ConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentRun"
        WHERE "ConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentRun"
        SET "ConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Configuration Params records via ConfigurationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIConfigurationParam"
        WHERE "ConfigurationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIConfigurationParam"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Configurations.ParentID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIConfiguration"
        WHERE "ParentID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIConfiguration"
        SET "ParentID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Prompt Models records via ConfigurationID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptModel"
        WHERE "ConfigurationID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIPromptModel"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.ConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "ConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "ConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Result Cache.ConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIResultCache"
        WHERE "ConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIResultCache"
        SET "ConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Graph Contradiction Sweep Verdicts.AIConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."GraphContradictionSweepVerdict"
        WHERE "AIConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."GraphContradictionSweepVerdict"
        SET "AIConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    -- WARNING: GraphExtractionEvaluationRun has nullable FK to AIConfiguration but doesn't allow update API - cascade operation will fail
    -- This will cause the delete operation to fail due to referential integrity
        -- Cascade: Set MJ: Scoped Prompt Configs.ConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ScopedPromptConfig"
        WHERE "ConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."ScopedPromptConfig"
        SET "ConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: User Routines.AgentConfigurationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."UserRoutine"
        WHERE "AgentConfigurationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."UserRoutine"
        SET "AgentConfigurationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    DELETE FROM "__mj"."AIConfiguration"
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
          AND p.proname = 'spDeleteAIConfiguration'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."AIConfiguration" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIConfiguration" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIConfiguration" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIConfiguration" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIConfiguration" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIConfiguration" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIConfiguration" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIConfiguration" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompts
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
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TemplateID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_template_id"
            ON "__mj"."AIPrompt" ("TemplateID");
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
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CategoryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_category_id"
            ON "__mj"."AIPrompt" ("CategoryID");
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
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_type_id"
            ON "__mj"."AIPrompt" ("TypeID");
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
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AIModelTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_ai_model_type_id"
            ON "__mj"."AIPrompt" ("AIModelTypeID");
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
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ResultSelectorPromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_result_selector_prompt_id"
            ON "__mj"."AIPrompt" ("ResultSelectorPromptID");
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
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RedactionModeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_redaction_mode_id"
            ON "__mj"."AIPrompt" ("RedactionModeID");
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
          AND t.relname = 'AIPrompt'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PrivacyRequirementID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_prompt_privacy_requirement_id"
            ON "__mj"."AIPrompt" ("PrivacyRequirementID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompts
-- Item: vwAIPrompts
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Prompts
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIPrompt
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIPrompts"
AS
SELECT
    a.*,
    MJTemplate_TemplateID."Name" AS "Template",
    MJAIPromptCategory_CategoryID."Name" AS "Category",
    MJAIPromptType_TypeID."Name" AS "Type",
    MJAIModelType_AIModelTypeID."Name" AS "AIModelType",
    MJAIPrompt_ResultSelectorPromptID."Name" AS "ResultSelectorPrompt",
    MJRedactionMode_RedactionModeID."Name" AS "RedactionMode",
    MJAIPrivacyRequirement_PrivacyRequirementID."Name" AS "PrivacyRequirement"
FROM
    "__mj"."AIPrompt" AS a
LEFT OUTER JOIN
    "__mj"."Template" AS MJTemplate_TemplateID
  ON
    "a"."TemplateID" = MJTemplate_TemplateID."ID"
LEFT OUTER JOIN
    "__mj"."AIPromptCategory" AS MJAIPromptCategory_CategoryID
  ON
    "a"."CategoryID" = MJAIPromptCategory_CategoryID."ID"
LEFT OUTER JOIN
    "__mj"."AIPromptType" AS MJAIPromptType_TypeID
  ON
    "a"."TypeID" = MJAIPromptType_TypeID."ID"
LEFT OUTER JOIN
    "__mj"."AIModelType" AS MJAIModelType_AIModelTypeID
  ON
    "a"."AIModelTypeID" = MJAIModelType_AIModelTypeID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_ResultSelectorPromptID
  ON
    "a"."ResultSelectorPromptID" = MJAIPrompt_ResultSelectorPromptID."ID"
LEFT OUTER JOIN
    "__mj"."RedactionMode" AS MJRedactionMode_RedactionModeID
  ON
    "a"."RedactionModeID" = MJRedactionMode_RedactionModeID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrivacyRequirement" AS MJAIPrivacyRequirement_PrivacyRequirementID
  ON
    "a"."PrivacyRequirementID" = MJAIPrivacyRequirement_PrivacyRequirementID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_target_owner_oid OID;
  v_target_owner_name TEXT;
  v_target_grants TEXT[];
  v_target_comment TEXT;
  v_needs_rls_opts BOOLEAN := FALSE;
  v_current_user_oid OID;
  v_revoke_grantee OID;
  v_unrestorable_owners TEXT;
  v_grant_stmt TEXT;
  rec RECORD;
BEGIN
  SELECT c.reloptions, c.relowner, pg_catalog.pg_get_userbyid(c.relowner), pg_catalog.obj_description(c.oid, 'pg_class'),
      ARRAY(
        SELECT 'GRANT ' || g.privilege_type || ' ON ' || quote_ident(n.nspname) || '.' || quote_ident(c.relname) ||
          ' TO ' || (CASE WHEN g.grantee = 0 THEN 'PUBLIC' ELSE quote_ident(pg_catalog.pg_get_userbyid(g.grantee)) END) ||
          (CASE WHEN g.is_grantable THEN ' WITH GRANT OPTION' ELSE '' END)
        FROM pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
        WHERE g.grantee <> c.relowner
        ORDER BY g.grantee, g.privilege_type
      )
    INTO v_target_reloptions, v_target_owner_oid, v_target_owner_name, v_target_comment, v_target_grants
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwAIPrompts'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIPrompts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIPrompts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIPrompts');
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
    comment     TEXT,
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
        AND tc.relname = 'vwAIPrompts'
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
  INSERT INTO _vw_regen_deps (schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment, depth)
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
      pg_catalog.obj_description(dc.oid, 'pg_class'),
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
                           AND tc.relname = 'vwAIPrompts'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAIPrompts', v_target_owner_name) AS label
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
      '__mj', 'vwAIPrompts', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAIPrompts" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAIPrompts', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIPrompts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIPrompts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIPrompts');
  END IF;

  -- Give the target back the grants and comment that the drop removed, without what default
  -- privileges added. CodeGen's own GRANTs, which follow the block, cover only the roles it knows.
  FOR v_revoke_grantee IN
    SELECT DISTINCT g.grantee
    FROM pg_catalog.pg_class c
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL pg_catalog.aclexplode(coalesce(c.relacl, pg_catalog.acldefault('r', c.relowner))) g
    WHERE n.nspname = '__mj'
      AND c.relname = 'vwAIPrompts'
      AND g.grantee <> c.relowner
  LOOP
    IF v_revoke_grantee = 0 THEN
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM PUBLIC', '__mj', 'vwAIPrompts');
    ELSE
      EXECUTE format('REVOKE ALL ON TABLE %I.%I FROM %I', '__mj', 'vwAIPrompts', pg_catalog.pg_get_userbyid(v_revoke_grantee));
    END IF;
  END LOOP;
  FOREACH v_grant_stmt IN ARRAY COALESCE(v_target_grants, ARRAY[]::TEXT[]) LOOP
    EXECUTE v_grant_stmt;
  END LOOP;
  IF v_target_comment IS NOT NULL THEN
    EXECUTE format('COMMENT ON VIEW %I.%I IS %L', '__mj', 'vwAIPrompts', v_target_comment);
  END IF;

  -- Replay captured dependents. Best-effort: log + continue on failure.
  -- IMPORTANT: CREATE VIEW, reloptions, and each REVOKE/GRANT run in SEPARATE
  -- inner BEGIN blocks. PL/pgSQL's BEGIN ... EXCEPTION creates an implicit
  -- savepoint and rolls back EVERY statement in the block on any exception.
  -- Ownership restoration runs unwrapped so failed ownership handover rolls
  -- back loudly. Exact ACL replay revokes all non-owner grantees added by
  -- default privileges (including PUBLIC) before replaying captured grants.
  FOR rec IN SELECT schema_name, view_name, relkind, relispop, owner_oid, owner_name, definition, grants_sql, reloptions, comment FROM _vw_regen_deps ORDER BY depth, view_name LOOP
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

    IF rec.comment IS NOT NULL AND to_regclass(format('%I.%I', rec.schema_name, rec.view_name)) IS NOT NULL THEN
      EXECUTE format('COMMENT ON %s %I.%I IS %L', CASE WHEN rec.relkind = 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END, rec.schema_name, rec.view_name, rec.comment);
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIPrompts" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIPrompts" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIPrompts" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIPrompts" FROM "cdp_Developer"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIPrompts" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIPrompts" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIPrompts" TO "cdp_Developer"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AIPrompt" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAIPrompts'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIPrompt" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIPrompt" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIPrompt" TO "cdp_Developer"';
        END IF;
    END IF;
END $$;
DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwAIPromptsActive"') IS NOT NULL THEN
    EXECUTE 'REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIPromptsActive" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Integration'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIPromptsActive" FROM "cdp_Integration"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_UI'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIPromptsActive" FROM "cdp_UI"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Developer'') THEN
        EXECUTE ''REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIPromptsActive" FROM "cdp_Developer"'';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Integration'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwAIPromptsActive" TO "cdp_Integration"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_UI'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwAIPromptsActive" TO "cdp_UI"'';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ''cdp_Developer'') THEN
        EXECUTE ''GRANT SELECT ON "__mj"."vwAIPromptsActive" TO "cdp_Developer"'';
    END IF;
END $$;';
  END IF;
END
$if_view_exists$;


DO $if_view_exists$
BEGIN
  IF to_regclass('"__mj"."vwAIPromptsActive"') IS NOT NULL THEN
    EXECUTE 'SELECT "__mj"."spRebindLayeredOuterView"(''__mj'', ''vwAIPromptsActive'', ''vwAIPrompts'');';
  END IF;
END
$if_view_exists$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompts
-- Item: spCreateAIPrompt
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIPrompt
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIPrompt'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIPrompt"(
    p_id UUID DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_templateid UUID DEFAULT NULL,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_status varchar(50) DEFAULT NULL,
    p_responseformat varchar(20) DEFAULT NULL,
    p_modelspecificresponseformat_clear boolean DEFAULT false,
    p_modelspecificresponseformat TEXT DEFAULT NULL,
    p_aimodeltypeid_clear boolean DEFAULT false,
    p_aimodeltypeid UUID DEFAULT NULL,
    p_minpowerrank_clear boolean DEFAULT false,
    p_minpowerrank int DEFAULT NULL,
    p_selectionstrategy varchar(20) DEFAULT NULL,
    p_powerpreference varchar(20) DEFAULT NULL,
    p_parallelizationmode varchar(20) DEFAULT NULL,
    p_parallelcount_clear boolean DEFAULT false,
    p_parallelcount int DEFAULT NULL,
    p_parallelconfigparam_clear boolean DEFAULT false,
    p_parallelconfigparam varchar(100) DEFAULT NULL,
    p_outputtype varchar(50) DEFAULT NULL,
    p_outputexample_clear boolean DEFAULT false,
    p_outputexample TEXT DEFAULT NULL,
    p_validationbehavior varchar(50) DEFAULT NULL,
    p_maxretries int DEFAULT NULL,
    p_retrydelayms int DEFAULT NULL,
    p_retrystrategy varchar(20) DEFAULT NULL,
    p_resultselectorpromptid_clear boolean DEFAULT false,
    p_resultselectorpromptid UUID DEFAULT NULL,
    p_enablecaching BOOLEAN DEFAULT NULL,
    p_cachettlseconds_clear boolean DEFAULT false,
    p_cachettlseconds int DEFAULT NULL,
    p_cachematchtype varchar(20) DEFAULT NULL,
    p_cachesimilaritythreshold_clear boolean DEFAULT false,
    p_cachesimilaritythreshold float(53) DEFAULT NULL,
    p_cachemustmatchmodel BOOLEAN DEFAULT NULL,
    p_cachemustmatchvendor BOOLEAN DEFAULT NULL,
    p_cachemustmatchagent BOOLEAN DEFAULT NULL,
    p_cachemustmatchconfig BOOLEAN DEFAULT NULL,
    p_promptrole varchar(20) DEFAULT NULL,
    p_promptposition varchar(20) DEFAULT NULL,
    p_temperature_clear boolean DEFAULT false,
    p_temperature decimal(3, 2) DEFAULT NULL,
    p_topp_clear boolean DEFAULT false,
    p_topp decimal(3, 2) DEFAULT NULL,
    p_topk_clear boolean DEFAULT false,
    p_topk int DEFAULT NULL,
    p_minp_clear boolean DEFAULT false,
    p_minp decimal(3, 2) DEFAULT NULL,
    p_frequencypenalty_clear boolean DEFAULT false,
    p_frequencypenalty decimal(3, 2) DEFAULT NULL,
    p_presencepenalty_clear boolean DEFAULT false,
    p_presencepenalty decimal(3, 2) DEFAULT NULL,
    p_seed_clear boolean DEFAULT false,
    p_seed int DEFAULT NULL,
    p_stopsequences_clear boolean DEFAULT false,
    p_stopsequences varchar(1000) DEFAULT NULL,
    p_includelogprobs_clear boolean DEFAULT false,
    p_includelogprobs BOOLEAN DEFAULT NULL,
    p_toplogprobs_clear boolean DEFAULT false,
    p_toplogprobs int DEFAULT NULL,
    p_failoverstrategy varchar(50) DEFAULT NULL,
    p_failovermaxattempts_clear boolean DEFAULT false,
    p_failovermaxattempts int DEFAULT NULL,
    p_failoverdelayseconds_clear boolean DEFAULT false,
    p_failoverdelayseconds int DEFAULT NULL,
    p_failovermodelstrategy varchar(50) DEFAULT NULL,
    p_failovererrorscope varchar(50) DEFAULT NULL,
    p_effortlevel_clear boolean DEFAULT false,
    p_effortlevel int DEFAULT NULL,
    p_assistantprefill_clear boolean DEFAULT false,
    p_assistantprefill TEXT DEFAULT NULL,
    p_prefillfallbackmode varchar(20) DEFAULT NULL,
    p_requirespecificmodels BOOLEAN DEFAULT NULL,
    p_promptconfiguration_clear boolean DEFAULT false,
    p_promptconfiguration TEXT DEFAULT NULL,
    p_templatedatacapture_clear boolean DEFAULT false,
    p_templatedatacapture varchar(20) DEFAULT NULL,
    p_timeoutms_clear boolean DEFAULT false,
    p_timeoutms int DEFAULT NULL,
    p_redactionmodeid_clear boolean DEFAULT false,
    p_redactionmodeid UUID DEFAULT NULL,
    p_privacyrequirementid_clear boolean DEFAULT false,
    p_privacyrequirementid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIPrompts" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIPrompt"
        (
            "ID",
            "Name",
                "Description",
                "TemplateID",
                "CategoryID",
                "TypeID",
                "Status",
                "ResponseFormat",
                "ModelSpecificResponseFormat",
                "AIModelTypeID",
                "MinPowerRank",
                "SelectionStrategy",
                "PowerPreference",
                "ParallelizationMode",
                "ParallelCount",
                "ParallelConfigParam",
                "OutputType",
                "OutputExample",
                "ValidationBehavior",
                "MaxRetries",
                "RetryDelayMS",
                "RetryStrategy",
                "ResultSelectorPromptID",
                "EnableCaching",
                "CacheTTLSeconds",
                "CacheMatchType",
                "CacheSimilarityThreshold",
                "CacheMustMatchModel",
                "CacheMustMatchVendor",
                "CacheMustMatchAgent",
                "CacheMustMatchConfig",
                "PromptRole",
                "PromptPosition",
                "Temperature",
                "TopP",
                "TopK",
                "MinP",
                "FrequencyPenalty",
                "PresencePenalty",
                "Seed",
                "StopSequences",
                "IncludeLogProbs",
                "TopLogProbs",
                "FailoverStrategy",
                "FailoverMaxAttempts",
                "FailoverDelaySeconds",
                "FailoverModelStrategy",
                "FailoverErrorScope",
                "EffortLevel",
                "AssistantPrefill",
                "PrefillFallbackMode",
                "RequireSpecificModels",
                "PromptConfiguration",
                "TemplateDataCapture",
                "TimeoutMS",
                "RedactionModeID",
                "PrivacyRequirementID"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_templateid,
                CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, NULL) END,
                p_typeid,
                p_status,
                COALESCE(p_responseformat, 'Any'),
                CASE WHEN p_modelspecificresponseformat_clear = true THEN NULL ELSE COALESCE(p_modelspecificresponseformat, NULL) END,
                CASE WHEN p_aimodeltypeid_clear = true THEN NULL ELSE COALESCE(p_aimodeltypeid, NULL) END,
                CASE WHEN p_minpowerrank_clear = true THEN NULL ELSE COALESCE(p_minpowerrank, 0) END,
                COALESCE(p_selectionstrategy, 'Default'),
                COALESCE(p_powerpreference, 'Highest'),
                COALESCE(p_parallelizationmode, 'None'),
                CASE WHEN p_parallelcount_clear = true THEN NULL ELSE COALESCE(p_parallelcount, NULL) END,
                CASE WHEN p_parallelconfigparam_clear = true THEN NULL ELSE COALESCE(p_parallelconfigparam, NULL) END,
                COALESCE(p_outputtype, 'string'),
                CASE WHEN p_outputexample_clear = true THEN NULL ELSE COALESCE(p_outputexample, NULL) END,
                COALESCE(p_validationbehavior, 'Warn'),
                COALESCE(p_maxretries, 0),
                COALESCE(p_retrydelayms, 0),
                COALESCE(p_retrystrategy, 'Fixed'),
                CASE WHEN p_resultselectorpromptid_clear = true THEN NULL ELSE COALESCE(p_resultselectorpromptid, NULL) END,
                COALESCE(p_enablecaching, FALSE),
                CASE WHEN p_cachettlseconds_clear = true THEN NULL ELSE COALESCE(p_cachettlseconds, NULL) END,
                COALESCE(p_cachematchtype, 'Exact'),
                CASE WHEN p_cachesimilaritythreshold_clear = true THEN NULL ELSE COALESCE(p_cachesimilaritythreshold, NULL) END,
                COALESCE(p_cachemustmatchmodel, TRUE),
                COALESCE(p_cachemustmatchvendor, TRUE),
                COALESCE(p_cachemustmatchagent, FALSE),
                COALESCE(p_cachemustmatchconfig, FALSE),
                COALESCE(p_promptrole, 'System'),
                COALESCE(p_promptposition, 'First'),
                CASE WHEN p_temperature_clear = true THEN NULL ELSE COALESCE(p_temperature, NULL) END,
                CASE WHEN p_topp_clear = true THEN NULL ELSE COALESCE(p_topp, NULL) END,
                CASE WHEN p_topk_clear = true THEN NULL ELSE COALESCE(p_topk, NULL) END,
                CASE WHEN p_minp_clear = true THEN NULL ELSE COALESCE(p_minp, NULL) END,
                CASE WHEN p_frequencypenalty_clear = true THEN NULL ELSE COALESCE(p_frequencypenalty, NULL) END,
                CASE WHEN p_presencepenalty_clear = true THEN NULL ELSE COALESCE(p_presencepenalty, NULL) END,
                CASE WHEN p_seed_clear = true THEN NULL ELSE COALESCE(p_seed, NULL) END,
                CASE WHEN p_stopsequences_clear = true THEN NULL ELSE COALESCE(p_stopsequences, NULL) END,
                CASE WHEN p_includelogprobs_clear = true THEN NULL ELSE COALESCE(p_includelogprobs, FALSE) END,
                CASE WHEN p_toplogprobs_clear = true THEN NULL ELSE COALESCE(p_toplogprobs, NULL) END,
                COALESCE(p_failoverstrategy, 'SameModelDifferentVendor'),
                CASE WHEN p_failovermaxattempts_clear = true THEN NULL ELSE COALESCE(p_failovermaxattempts, 3) END,
                CASE WHEN p_failoverdelayseconds_clear = true THEN NULL ELSE COALESCE(p_failoverdelayseconds, 5) END,
                COALESCE(p_failovermodelstrategy, 'PreferSameModel'),
                COALESCE(p_failovererrorscope, 'All'),
                CASE WHEN p_effortlevel_clear = true THEN NULL ELSE COALESCE(p_effortlevel, NULL) END,
                CASE WHEN p_assistantprefill_clear = true THEN NULL ELSE COALESCE(p_assistantprefill, NULL) END,
                COALESCE(p_prefillfallbackmode, 'Ignore'),
                COALESCE(p_requirespecificmodels, FALSE),
                CASE WHEN p_promptconfiguration_clear = true THEN NULL ELSE COALESCE(p_promptconfiguration, NULL) END,
                CASE WHEN p_templatedatacapture_clear = true THEN NULL ELSE COALESCE(p_templatedatacapture, NULL) END,
                CASE WHEN p_timeoutms_clear = true THEN NULL ELSE COALESCE(p_timeoutms, NULL) END,
                CASE WHEN p_redactionmodeid_clear = true THEN NULL ELSE COALESCE(p_redactionmodeid, NULL) END,
                CASE WHEN p_privacyrequirementid_clear = true THEN NULL ELSE COALESCE(p_privacyrequirementid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIPrompts"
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
          AND p.proname = 'spCreateAIPrompt'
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
REVOKE INSERT ON TABLE "__mj"."AIPrompt" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AIPrompt" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AIPrompt" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIPrompt" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIPrompt" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIPrompt" TO "cdp_Developer"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompts
-- Item: spUpdateAIPrompt
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIPrompt
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIPrompt'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIPrompt"(
    p_id UUID,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_templateid UUID DEFAULT NULL,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_status varchar(50) DEFAULT NULL,
    p_responseformat varchar(20) DEFAULT NULL,
    p_modelspecificresponseformat_clear boolean DEFAULT false,
    p_modelspecificresponseformat TEXT DEFAULT NULL,
    p_aimodeltypeid_clear boolean DEFAULT false,
    p_aimodeltypeid UUID DEFAULT NULL,
    p_minpowerrank_clear boolean DEFAULT false,
    p_minpowerrank int DEFAULT NULL,
    p_selectionstrategy varchar(20) DEFAULT NULL,
    p_powerpreference varchar(20) DEFAULT NULL,
    p_parallelizationmode varchar(20) DEFAULT NULL,
    p_parallelcount_clear boolean DEFAULT false,
    p_parallelcount int DEFAULT NULL,
    p_parallelconfigparam_clear boolean DEFAULT false,
    p_parallelconfigparam varchar(100) DEFAULT NULL,
    p_outputtype varchar(50) DEFAULT NULL,
    p_outputexample_clear boolean DEFAULT false,
    p_outputexample TEXT DEFAULT NULL,
    p_validationbehavior varchar(50) DEFAULT NULL,
    p_maxretries int DEFAULT NULL,
    p_retrydelayms int DEFAULT NULL,
    p_retrystrategy varchar(20) DEFAULT NULL,
    p_resultselectorpromptid_clear boolean DEFAULT false,
    p_resultselectorpromptid UUID DEFAULT NULL,
    p_enablecaching BOOLEAN DEFAULT NULL,
    p_cachettlseconds_clear boolean DEFAULT false,
    p_cachettlseconds int DEFAULT NULL,
    p_cachematchtype varchar(20) DEFAULT NULL,
    p_cachesimilaritythreshold_clear boolean DEFAULT false,
    p_cachesimilaritythreshold float(53) DEFAULT NULL,
    p_cachemustmatchmodel BOOLEAN DEFAULT NULL,
    p_cachemustmatchvendor BOOLEAN DEFAULT NULL,
    p_cachemustmatchagent BOOLEAN DEFAULT NULL,
    p_cachemustmatchconfig BOOLEAN DEFAULT NULL,
    p_promptrole varchar(20) DEFAULT NULL,
    p_promptposition varchar(20) DEFAULT NULL,
    p_temperature_clear boolean DEFAULT false,
    p_temperature decimal(3, 2) DEFAULT NULL,
    p_topp_clear boolean DEFAULT false,
    p_topp decimal(3, 2) DEFAULT NULL,
    p_topk_clear boolean DEFAULT false,
    p_topk int DEFAULT NULL,
    p_minp_clear boolean DEFAULT false,
    p_minp decimal(3, 2) DEFAULT NULL,
    p_frequencypenalty_clear boolean DEFAULT false,
    p_frequencypenalty decimal(3, 2) DEFAULT NULL,
    p_presencepenalty_clear boolean DEFAULT false,
    p_presencepenalty decimal(3, 2) DEFAULT NULL,
    p_seed_clear boolean DEFAULT false,
    p_seed int DEFAULT NULL,
    p_stopsequences_clear boolean DEFAULT false,
    p_stopsequences varchar(1000) DEFAULT NULL,
    p_includelogprobs_clear boolean DEFAULT false,
    p_includelogprobs BOOLEAN DEFAULT NULL,
    p_toplogprobs_clear boolean DEFAULT false,
    p_toplogprobs int DEFAULT NULL,
    p_failoverstrategy varchar(50) DEFAULT NULL,
    p_failovermaxattempts_clear boolean DEFAULT false,
    p_failovermaxattempts int DEFAULT NULL,
    p_failoverdelayseconds_clear boolean DEFAULT false,
    p_failoverdelayseconds int DEFAULT NULL,
    p_failovermodelstrategy varchar(50) DEFAULT NULL,
    p_failovererrorscope varchar(50) DEFAULT NULL,
    p_effortlevel_clear boolean DEFAULT false,
    p_effortlevel int DEFAULT NULL,
    p_assistantprefill_clear boolean DEFAULT false,
    p_assistantprefill TEXT DEFAULT NULL,
    p_prefillfallbackmode varchar(20) DEFAULT NULL,
    p_requirespecificmodels BOOLEAN DEFAULT NULL,
    p_promptconfiguration_clear boolean DEFAULT false,
    p_promptconfiguration TEXT DEFAULT NULL,
    p_templatedatacapture_clear boolean DEFAULT false,
    p_templatedatacapture varchar(20) DEFAULT NULL,
    p_timeoutms_clear boolean DEFAULT false,
    p_timeoutms int DEFAULT NULL,
    p_redactionmodeid_clear boolean DEFAULT false,
    p_redactionmodeid UUID DEFAULT NULL,
    p_privacyrequirementid_clear boolean DEFAULT false,
    p_privacyrequirementid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIPrompts" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIPrompt"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "TemplateID" = COALESCE(p_templateid, "TemplateID"),
        "CategoryID" = CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, "CategoryID") END,
        "TypeID" = COALESCE(p_typeid, "TypeID"),
        "Status" = COALESCE(p_status, "Status"),
        "ResponseFormat" = COALESCE(p_responseformat, "ResponseFormat"),
        "ModelSpecificResponseFormat" = CASE WHEN p_modelspecificresponseformat_clear = true THEN NULL ELSE COALESCE(p_modelspecificresponseformat, "ModelSpecificResponseFormat") END,
        "AIModelTypeID" = CASE WHEN p_aimodeltypeid_clear = true THEN NULL ELSE COALESCE(p_aimodeltypeid, "AIModelTypeID") END,
        "MinPowerRank" = CASE WHEN p_minpowerrank_clear = true THEN NULL ELSE COALESCE(p_minpowerrank, "MinPowerRank") END,
        "SelectionStrategy" = COALESCE(p_selectionstrategy, "SelectionStrategy"),
        "PowerPreference" = COALESCE(p_powerpreference, "PowerPreference"),
        "ParallelizationMode" = COALESCE(p_parallelizationmode, "ParallelizationMode"),
        "ParallelCount" = CASE WHEN p_parallelcount_clear = true THEN NULL ELSE COALESCE(p_parallelcount, "ParallelCount") END,
        "ParallelConfigParam" = CASE WHEN p_parallelconfigparam_clear = true THEN NULL ELSE COALESCE(p_parallelconfigparam, "ParallelConfigParam") END,
        "OutputType" = COALESCE(p_outputtype, "OutputType"),
        "OutputExample" = CASE WHEN p_outputexample_clear = true THEN NULL ELSE COALESCE(p_outputexample, "OutputExample") END,
        "ValidationBehavior" = COALESCE(p_validationbehavior, "ValidationBehavior"),
        "MaxRetries" = COALESCE(p_maxretries, "MaxRetries"),
        "RetryDelayMS" = COALESCE(p_retrydelayms, "RetryDelayMS"),
        "RetryStrategy" = COALESCE(p_retrystrategy, "RetryStrategy"),
        "ResultSelectorPromptID" = CASE WHEN p_resultselectorpromptid_clear = true THEN NULL ELSE COALESCE(p_resultselectorpromptid, "ResultSelectorPromptID") END,
        "EnableCaching" = COALESCE(p_enablecaching, "EnableCaching"),
        "CacheTTLSeconds" = CASE WHEN p_cachettlseconds_clear = true THEN NULL ELSE COALESCE(p_cachettlseconds, "CacheTTLSeconds") END,
        "CacheMatchType" = COALESCE(p_cachematchtype, "CacheMatchType"),
        "CacheSimilarityThreshold" = CASE WHEN p_cachesimilaritythreshold_clear = true THEN NULL ELSE COALESCE(p_cachesimilaritythreshold, "CacheSimilarityThreshold") END,
        "CacheMustMatchModel" = COALESCE(p_cachemustmatchmodel, "CacheMustMatchModel"),
        "CacheMustMatchVendor" = COALESCE(p_cachemustmatchvendor, "CacheMustMatchVendor"),
        "CacheMustMatchAgent" = COALESCE(p_cachemustmatchagent, "CacheMustMatchAgent"),
        "CacheMustMatchConfig" = COALESCE(p_cachemustmatchconfig, "CacheMustMatchConfig"),
        "PromptRole" = COALESCE(p_promptrole, "PromptRole"),
        "PromptPosition" = COALESCE(p_promptposition, "PromptPosition"),
        "Temperature" = CASE WHEN p_temperature_clear = true THEN NULL ELSE COALESCE(p_temperature, "Temperature") END,
        "TopP" = CASE WHEN p_topp_clear = true THEN NULL ELSE COALESCE(p_topp, "TopP") END,
        "TopK" = CASE WHEN p_topk_clear = true THEN NULL ELSE COALESCE(p_topk, "TopK") END,
        "MinP" = CASE WHEN p_minp_clear = true THEN NULL ELSE COALESCE(p_minp, "MinP") END,
        "FrequencyPenalty" = CASE WHEN p_frequencypenalty_clear = true THEN NULL ELSE COALESCE(p_frequencypenalty, "FrequencyPenalty") END,
        "PresencePenalty" = CASE WHEN p_presencepenalty_clear = true THEN NULL ELSE COALESCE(p_presencepenalty, "PresencePenalty") END,
        "Seed" = CASE WHEN p_seed_clear = true THEN NULL ELSE COALESCE(p_seed, "Seed") END,
        "StopSequences" = CASE WHEN p_stopsequences_clear = true THEN NULL ELSE COALESCE(p_stopsequences, "StopSequences") END,
        "IncludeLogProbs" = CASE WHEN p_includelogprobs_clear = true THEN NULL ELSE COALESCE(p_includelogprobs, "IncludeLogProbs") END,
        "TopLogProbs" = CASE WHEN p_toplogprobs_clear = true THEN NULL ELSE COALESCE(p_toplogprobs, "TopLogProbs") END,
        "FailoverStrategy" = COALESCE(p_failoverstrategy, "FailoverStrategy"),
        "FailoverMaxAttempts" = CASE WHEN p_failovermaxattempts_clear = true THEN NULL ELSE COALESCE(p_failovermaxattempts, "FailoverMaxAttempts") END,
        "FailoverDelaySeconds" = CASE WHEN p_failoverdelayseconds_clear = true THEN NULL ELSE COALESCE(p_failoverdelayseconds, "FailoverDelaySeconds") END,
        "FailoverModelStrategy" = COALESCE(p_failovermodelstrategy, "FailoverModelStrategy"),
        "FailoverErrorScope" = COALESCE(p_failovererrorscope, "FailoverErrorScope"),
        "EffortLevel" = CASE WHEN p_effortlevel_clear = true THEN NULL ELSE COALESCE(p_effortlevel, "EffortLevel") END,
        "AssistantPrefill" = CASE WHEN p_assistantprefill_clear = true THEN NULL ELSE COALESCE(p_assistantprefill, "AssistantPrefill") END,
        "PrefillFallbackMode" = COALESCE(p_prefillfallbackmode, "PrefillFallbackMode"),
        "RequireSpecificModels" = COALESCE(p_requirespecificmodels, "RequireSpecificModels"),
        "PromptConfiguration" = CASE WHEN p_promptconfiguration_clear = true THEN NULL ELSE COALESCE(p_promptconfiguration, "PromptConfiguration") END,
        "TemplateDataCapture" = CASE WHEN p_templatedatacapture_clear = true THEN NULL ELSE COALESCE(p_templatedatacapture, "TemplateDataCapture") END,
        "TimeoutMS" = CASE WHEN p_timeoutms_clear = true THEN NULL ELSE COALESCE(p_timeoutms, "TimeoutMS") END,
        "RedactionModeID" = CASE WHEN p_redactionmodeid_clear = true THEN NULL ELSE COALESCE(p_redactionmodeid, "RedactionModeID") END,
        "PrivacyRequirementID" = CASE WHEN p_privacyrequirementid_clear = true THEN NULL ELSE COALESCE(p_privacyrequirementid, "PrivacyRequirementID") END,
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
    SELECT * FROM "__mj"."vwAIPrompts"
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
          AND p.proname = 'spUpdateAIPrompt'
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
REVOKE UPDATE ON TABLE "__mj"."AIPrompt" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AIPrompt" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AIPrompt" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIPrompt" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIPrompt" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "TemplateID", "CategoryID", "TypeID", "Status", "ResponseFormat", "ModelSpecificResponseFormat", "AIModelTypeID", "MinPowerRank", "SelectionStrategy", "PowerPreference", "ParallelizationMode", "ParallelCount", "ParallelConfigParam", "OutputType", "OutputExample", "ValidationBehavior", "MaxRetries", "RetryDelayMS", "RetryStrategy", "ResultSelectorPromptID", "EnableCaching", "CacheTTLSeconds", "CacheMatchType", "CacheSimilarityThreshold", "CacheMustMatchModel", "CacheMustMatchVendor", "CacheMustMatchAgent", "CacheMustMatchConfig", "PromptRole", "PromptPosition", "Temperature", "TopP", "TopK", "MinP", "FrequencyPenalty", "PresencePenalty", "Seed", "StopSequences", "IncludeLogProbs", "TopLogProbs", "FailoverStrategy", "FailoverMaxAttempts", "FailoverDelaySeconds", "FailoverModelStrategy", "FailoverErrorScope", "EffortLevel", "AssistantPrefill", "PrefillFallbackMode", "RequireSpecificModels", "PromptConfiguration", "TemplateDataCapture", "TimeoutMS", "RedactionModeID", "PrivacyRequirementID") ON TABLE "__mj"."AIPrompt" TO "cdp_Developer"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIPrompt table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_prompt"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_prompt" ON "__mj"."AIPrompt";

CREATE TRIGGER "trg_update_ai_prompt"
BEFORE UPDATE ON "__mj"."AIPrompt"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_prompt"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Prompts
-- Item: spDeleteAIPrompt
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIPrompt
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIPrompt'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIPrompt"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
    v_rec RECORD;
BEGIN
    -- Cascade: Set MJ: AI Agent Actions.CompactPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentAction"
        WHERE "CompactPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentAction"
        SET "CompactPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Agent Prompts records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentPrompt"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIAgentPrompt"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Agent Steps.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentStep"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentStep"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agent Types.SystemPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentType"
        WHERE "SystemPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentType"
        SET "SystemPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agent Types.ContextCompressionPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentType"
        WHERE "ContextCompressionPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentType"
        SET "ContextCompressionPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agent Types.ConversationSummaryPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgentType"
        WHERE "ConversationSummaryPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgentType"
        SET "ConversationSummaryPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agents.ContextCompressionPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgent"
        WHERE "ContextCompressionPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgent"
        SET "ContextCompressionPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Agents.ConversationSummaryPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIAgent"
        WHERE "ConversationSummaryPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIAgent"
        SET "ConversationSummaryPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Configurations.DefaultPromptForContextCompressionID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIConfiguration"
        WHERE "DefaultPromptForContextCompressionID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIConfiguration"
        SET "DefaultPromptForContextCompressionID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Configurations.DefaultPromptForContextSummarizationID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIConfiguration"
        WHERE "DefaultPromptForContextSummarizationID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIConfiguration"
        SET "DefaultPromptForContextSummarizationID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Prompt Models records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptModel"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIPromptModel"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: AI Prompt Runs records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIPromptRun"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.JudgeID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "JudgeID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "JudgeID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Prompt Runs.ChildPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPromptRun"
        WHERE "ChildPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPromptRun"
        SET "ChildPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: AI Prompts.ResultSelectorPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIPrompt"
        WHERE "ResultSelectorPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."AIPrompt"
        SET "ResultSelectorPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: AI Result Cache records via AIPromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."AIResultCache"
        WHERE "AIPromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteAIResultCache"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Actions.DefaultCompactPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Action"
        WHERE "DefaultCompactPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Action"
        SET "DefaultCompactPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Entity Documents.ReasoningPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."EntityDocument"
        WHERE "ReasoningPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."EntityDocument"
        SET "ReasoningPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Feature Pipeline Versions.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."FeaturePipelineVersion"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."FeaturePipelineVersion"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Feature Value Caches records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."FeatureValueCache"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteFeatureValueCache"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Feature Values.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."FeatureValue"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."FeatureValue"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    -- WARNING: GraphExtractionEvaluationRun has nullable FK to AIPrompt but doesn't allow update API - cascade operation will fail
    -- This will cause the delete operation to fail due to referential integrity
        -- Cascade: Set MJ: Inbox Governance Policies.DefaultTriagePromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."InboxGovernancePolicy"
        WHERE "DefaultTriagePromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."InboxGovernancePolicy"
        SET "DefaultTriagePromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Inbox Governance Policies.DefaultDraftPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."InboxGovernancePolicy"
        WHERE "DefaultDraftPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."InboxGovernancePolicy"
        SET "DefaultDraftPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Inbox Governance Policies.DefaultEntityLinkPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."InboxGovernancePolicy"
        WHERE "DefaultEntityLinkPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."InboxGovernancePolicy"
        SET "DefaultEntityLinkPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Notetaker Types.EnhancementPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."NotetakerType"
        WHERE "EnhancementPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."NotetakerType"
        SET "EnhancementPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Notetaker Types.LiveAssistPromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."NotetakerType"
        WHERE "LiveAssistPromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."NotetakerType"
        SET "LiveAssistPromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Record Digest Types.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."RecordDigestType"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."RecordDigestType"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Set MJ: Record Processes.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."RecordProcess"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."RecordProcess"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

        -- Cascade: Delete MJ: Scoped Prompt Configs records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ScopedPromptConfig"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteScopedPromptConfig"(v_rec."ID");
    END LOOP;

        -- Cascade: Delete MJ: Scoped Prompt Parts records via PromptID
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."ScopedPromptPart"
        WHERE "PromptID" = p_id
    LOOP
        PERFORM "__mj"."spDeleteScopedPromptPart"(v_rec."ID");
    END LOOP;

        -- Cascade: Set MJ: Tasks.PromptID to NULL
    FOR v_rec IN
        SELECT "ID"
        FROM "__mj"."Task"
        WHERE "PromptID" = p_id
    LOOP
        -- Update related record to set FK to NULL
        UPDATE "__mj"."Task"
        SET "PromptID" = NULL
        WHERE "ID" = v_rec."ID";
    END LOOP;

    
    DELETE FROM "__mj"."AIPrompt"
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
          AND p.proname = 'spDeleteAIPrompt'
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
REVOKE DELETE ON TABLE "__mj"."AIPrompt" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIPrompt" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIPrompt" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIPrompt" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIPrompt" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIPrompt" TO "cdp_Developer"';
    END IF;
END $$;
