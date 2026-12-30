-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612291835__v6.3.x__Record_Digests_And_Processes.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================= */
/* MemberJunction Core — Record Digests & Distributed Record Processes */
/* Target file: migrations/v6/V202612291835__v6.3.x__Record_Digests_And_Processes.sql */
/* Paired PG:   migrations-pg/v6/V202612291835__v6.3.x__Record_Digests_And_Processes.pg.sql */
/*              (generated deterministically via `mj migrate convert --split --bake-codegen`) */
/* Scope (Lean v1 Staging): */
/*   1. Core Record Digests entities: */
/*      - RecordDigestType       (MJ: Record Digest Types) */
/*      - RecordDigestTypeSource (MJ: Record Digest Type Sources) */
/*      - RecordDigestEpoch      (MJ: Record Digest Epochs) */
/*      - RecordDigestDocument   (MJ: Record Digest Documents) */
/*      - RecordDigest           (MJ: Record Digests) */
/*      - RecordDigestCitation   (MJ: Record Digest Citations) */
/*      - RecordDigestRequest    (MJ: Record Digest Requests) */
/*   2. Record Process queue execution, RSP-1 control intent & spread scheduling: */
/*      - Extends RecordProcess (ExecutionMode, WorkQueueTopicID, WorkQueueSubscriptionID, */
/*        RunAsUserID, RunCostCapUSD, CostCurrency, ScheduleMode, SpreadSlotSeed, */
/*        MissedRunPolicy, WorkType += Record Digest) */
/*      - Extends ProcessRun (ControlIntent, ControlGeneration, ExecutionMode, */
/*        CostCapUSD, ReservedCostUSD, SettledCostUSD, UnchangedSkippedCount, */
/*        ReviewHoldCount, SourceType += Queue) */
/*      - Creates ProcessRunItem       (MJ: Process Run Items) */
/*      - Creates ProcessScheduleState (MJ: Process Schedule States) */
/* ============================================================================= */
CREATE TABLE __mj."RecordDigestType" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "EntityID" UUID NOT NULL,
  "TypeKey" VARCHAR(150) NOT NULL,
  "Name" VARCHAR(255) NOT NULL,
  "Description" TEXT NULL,
  "Purpose" VARCHAR(1000) NOT NULL,
  "Instructions" TEXT NULL,
  "TargetWords" INT NOT NULL DEFAULT (
    500
  ),
  "AgentID" UUID NULL,
  "PromptID" UUID NULL,
  "RunAsUserID" UUID NOT NULL,
  "ReaderRoleID" UUID NOT NULL,
  "BuilderRoleID" UUID NULL,
  "OwnerApp" VARCHAR(150) NOT NULL DEFAULT (
    'MJ Core'
  ),
  "MaxCostUSD" DECIMAL(18, 6) NOT NULL DEFAULT (
    0.350000
  ),
  "MaxDurationSeconds" INT NOT NULL DEFAULT (
    60
  ),
  "MaxDepth" INT NOT NULL DEFAULT (
    2
  ),
  "MaxRecords" INT NOT NULL DEFAULT (
    50
  ),
  "IdentityMatchThreshold" DECIMAL(5, 4) NOT NULL DEFAULT (
    0.8500
  ),
  "AllowPartialResults" BOOLEAN NOT NULL DEFAULT FALSE,
  "PolicyJSON" TEXT NULL,
  "Revision" INT NOT NULL DEFAULT (
    1
  ),
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Draft'
  ),
  CONSTRAINT "PK_RecordDigestType" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_RecordDigestType_Entity_TypeKey" UNIQUE NULLS NOT DISTINCT (
    "EntityID",
    "TypeKey"
  ),
  CONSTRAINT "FK_RecordDigestType_Entity" FOREIGN KEY ("EntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestType_Agent" FOREIGN KEY ("AgentID") REFERENCES __mj."AIAgent" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestType_Prompt" FOREIGN KEY ("PromptID") REFERENCES __mj."AIPrompt" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestType_RunAsUser" FOREIGN KEY ("RunAsUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestType_ReaderRole" FOREIGN KEY ("ReaderRoleID") REFERENCES __mj."Role" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestType_BuilderRole" FOREIGN KEY ("BuilderRoleID") REFERENCES __mj."Role" (
    "ID"
  ),
  CONSTRAINT "CK_RecordDigestType_Status" CHECK ("Status" IN ('Draft', 'Active', 'Archived')),
  CONSTRAINT "CK_RecordDigestType_Bounds" CHECK ("TargetWords" > 0
  AND "MaxCostUSD" >= 0
  AND "MaxDurationSeconds" > 0
  AND "MaxDepth" >= 0
  AND "MaxRecords" > 0
  AND "IdentityMatchThreshold" >= 0
  AND "IdentityMatchThreshold" <= 1
  AND "Revision" >= 1)
);

CREATE TABLE __mj."RecordDigestTypeSource" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "RecordDigestTypeID" UUID NOT NULL,
  "SourceKey" VARCHAR(150) NOT NULL,
  "OwnerApp" VARCHAR(150) NOT NULL DEFAULT (
    'MJ Core'
  ),
  "Kind" VARCHAR(30) NOT NULL,
  "ProviderKey" VARCHAR(150) NULL,
  "ProviderVersion" VARCHAR(50) NULL,
  "SourceEntityID" UUID NULL,
  "PathExpression" VARCHAR(500) NULL,
  "FilterExpression" VARCHAR(1000) NULL,
  "AllowedFieldsJSON" TEXT NULL,
  "Guidance" TEXT NULL,
  "Sequence" INT NOT NULL DEFAULT (
    100
  ),
  "TrustTier" VARCHAR(20) NOT NULL DEFAULT (
    'Medium'
  ),
  "IdentityThreshold" DECIMAL(5, 4) NULL,
  "MaxRecords" INT NULL,
  "MaxDepth" INT NULL,
  "MaxCostUSD" DECIMAL(18, 6) NULL,
  "ConfigurationJSON" TEXT NULL,
  "Enabled" BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT "PK_RecordDigestTypeSource" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_RecordDigestTypeSource_Type_App_Key" UNIQUE NULLS NOT DISTINCT (
    "RecordDigestTypeID",
    "OwnerApp",
    "SourceKey"
  ),
  CONSTRAINT "FK_RecordDigestTypeSource_Type" FOREIGN KEY ("RecordDigestTypeID") REFERENCES __mj."RecordDigestType" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestTypeSource_SourceEntity" FOREIGN KEY ("SourceEntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "CK_RecordDigestTypeSource_Kind" CHECK ("Kind" IN ('ForeignKey', 'Graph', 'Semantic', 'Web', 'Plugin')),
  CONSTRAINT "CK_RecordDigestTypeSource_TrustTier" CHECK ("TrustTier" IN ('High', 'Medium', 'Low', 'External', 'First Person'))
);

CREATE TABLE __mj."RecordDigestEpoch" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "ScopeKind" VARCHAR(40) NOT NULL,
  "ScopeKey" VARCHAR(255) NOT NULL,
  "Generation" BIGINT NOT NULL DEFAULT (
    1
  ),
  "LastReason" VARCHAR(500) NULL,
  "AdvancedByUserID" UUID NULL,
  "AdvancedAt" TIMESTAMPTZ NOT NULL DEFAULT (
    NOW()
  ),
  CONSTRAINT "PK_RecordDigestEpoch" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_RecordDigestEpoch_Scope" UNIQUE NULLS NOT DISTINCT (
    "ScopeKind",
    "ScopeKey"
  ),
  CONSTRAINT "FK_RecordDigestEpoch_User" FOREIGN KEY ("AdvancedByUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "CK_RecordDigestEpoch_ScopeKind" CHECK ("ScopeKind" IN (
    'Global',
    'Entity',
    'Role',
    'App',
    'Source',
    'Subject',
    'Consent',
    'License',
    'Purpose'
  )),
  CONSTRAINT "CK_RecordDigestEpoch_Generation" CHECK ("Generation" >= 1)
);

CREATE TABLE __mj."RecordDigestDocument" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "RecordDigestTypeID" UUID NOT NULL,
  "EntityID" UUID NOT NULL,
  "RecordID" VARCHAR(450) NOT NULL,
  "ProfileHash" VARCHAR(64) NOT NULL,
  "AudienceProfileJSON" TEXT NULL,
  "ArtifactID" UUID NULL,
  "RecordArtifactID" UUID NULL,
  "LatestDigestID" UUID NULL,
  "LatestArtifactVersionID" UUID NULL,
  "CurrentGeneration" BIGINT NOT NULL DEFAULT (
    0
  ),
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Active'
  ),
  CONSTRAINT "PK_RecordDigestDocument" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_RecordDigestDocument_Identity" UNIQUE NULLS NOT DISTINCT (
    "RecordDigestTypeID",
    "EntityID",
    "RecordID",
    "ProfileHash"
  ),
  CONSTRAINT "FK_RecordDigestDocument_Type" FOREIGN KEY ("RecordDigestTypeID") REFERENCES __mj."RecordDigestType" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestDocument_Entity" FOREIGN KEY ("EntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestDocument_Artifact" FOREIGN KEY ("ArtifactID") REFERENCES __mj."Artifact" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestDocument_RecordArtifact" FOREIGN KEY ("RecordArtifactID") REFERENCES __mj."RecordArtifact" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestDocument_LatestArtifactVersion" FOREIGN KEY ("LatestArtifactVersionID") REFERENCES __mj."ArtifactVersion" (
    "ID"
  ),
  CONSTRAINT "CK_RecordDigestDocument_Status" CHECK ("Status" IN ('Active', 'Revoked', 'Archived'))
);

CREATE TABLE __mj."RecordDigest" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "DocumentID" UUID NOT NULL,
  "RecordDigestTypeID" UUID NOT NULL,
  "EntityID" UUID NOT NULL,
  "RecordID" VARCHAR(450) NOT NULL,
  "Generation" BIGINT NOT NULL DEFAULT (
    1
  ),
  "VersionNumber" INT NOT NULL DEFAULT (
    1
  ),
  "RequestedByUserID" UUID NOT NULL,
  "BuiltAsUserID" UUID NOT NULL,
  "ProcessRunID" UUID NULL,
  "AgentRunID" UUID NULL,
  "ArtifactVersionID" UUID NULL,
  "SourceHash" VARCHAR(64) NULL,
  "RecipeHash" VARCHAR(64) NULL,
  "PolicyHash" VARCHAR(64) NULL,
  "EpochVectorJSON" TEXT NULL,
  "InputManifestJSON" TEXT NULL,
  "PendingDisambiguationsJSON" TEXT NULL,
  "CheckpointJSON" TEXT NULL,
  "Status" VARCHAR(30) NOT NULL DEFAULT (
    'Queued'
  ),
  "LimitReason" VARCHAR(30) NULL,
  "EstimatedCostUSD" DECIMAL(18, 6) NOT NULL DEFAULT (
    0
  ),
  "ActualCostUSD" DECIMAL(18, 6) NOT NULL DEFAULT (
    0
  ),
  "RecordsExamined" INT NOT NULL DEFAULT (
    0
  ),
  "SourceCount" INT NOT NULL DEFAULT (
    0
  ),
  "StartedAt" TIMESTAMPTZ NULL,
  "CompletedAt" TIMESTAMPTZ NULL,
  "AsOfAt" TIMESTAMPTZ NULL,
  "ErrorMessage" TEXT NULL,
  CONSTRAINT "PK_RecordDigest" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_RecordDigest_Document_Generation" UNIQUE NULLS NOT DISTINCT (
    "DocumentID",
    "Generation"
  ),
  CONSTRAINT "FK_RecordDigest_Document" FOREIGN KEY ("DocumentID") REFERENCES __mj."RecordDigestDocument" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigest_Type" FOREIGN KEY ("RecordDigestTypeID") REFERENCES __mj."RecordDigestType" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigest_Entity" FOREIGN KEY ("EntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigest_RequestedByUser" FOREIGN KEY ("RequestedByUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigest_BuiltAsUser" FOREIGN KEY ("BuiltAsUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigest_ProcessRun" FOREIGN KEY ("ProcessRunID") REFERENCES __mj."ProcessRun" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigest_AgentRun" FOREIGN KEY ("AgentRunID") REFERENCES __mj."AIAgentRun" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigest_ArtifactVersion" FOREIGN KEY ("ArtifactVersionID") REFERENCES __mj."ArtifactVersion" (
    "ID"
  ),
  CONSTRAINT "CK_RecordDigest_Status" CHECK ("Status" IN (
    'Queued',
    'Collecting',
    'Identity Review',
    'Writing',
    'Ready',
    'Unchanged',
    'Limited',
    'Failed',
    'Cancelled',
    'Revoked'
  )),
  CONSTRAINT "CK_RecordDigest_LimitReason" CHECK ("LimitReason" IN ('None', 'Cost Cap', 'Time Limit', 'Depth Limit', 'Record Limit'))
);

CREATE INDEX "IX_RecordDigest_Status" ON __mj."RecordDigest"("Status");

CREATE TABLE __mj."RecordDigestCitation" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "RecordDigestID" UUID NOT NULL,
  "ClaimNumber" INT NOT NULL,
  "Sequence" INT NOT NULL DEFAULT (
    1
  ),
  "SourceKey" VARCHAR(150) NOT NULL,
  "SourceKind" VARCHAR(30) NOT NULL,
  "OwnerApp" VARCHAR(150) NOT NULL DEFAULT (
    'MJ Core'
  ),
  "SourceEntityID" UUID NULL,
  "SourceRecordID" VARCHAR(450) NULL,
  "SourceURI" VARCHAR(2000) NULL,
  "EvidenceLocator" VARCHAR(500) NULL,
  "EvidenceFingerprint" VARCHAR(64) NOT NULL,
  "ClaimText" TEXT NOT NULL,
  "ExcerptText" TEXT NOT NULL,
  "SourceDate" TIMESTAMPTZ NULL,
  "ObservedAt" TIMESTAMPTZ NOT NULL DEFAULT (
    NOW()
  ),
  "IdentityStatus" VARCHAR(30) NOT NULL DEFAULT (
    'Confirmed'
  ),
  "ConfidenceScore" DECIMAL(5, 4) NOT NULL DEFAULT (
    1.0000
  ),
  "TrustTier" VARCHAR(20) NOT NULL DEFAULT (
    'High'
  ),
  "AccessRuleLabel" VARCHAR(255) NULL,
  "ConflictDisposition" VARCHAR(500) NULL,
  CONSTRAINT "PK_RecordDigestCitation" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_RecordDigestCitation_Digest_Claim_Seq" UNIQUE NULLS NOT DISTINCT (
    "RecordDigestID",
    "ClaimNumber",
    "Sequence"
  ),
  CONSTRAINT "FK_RecordDigestCitation_Digest" FOREIGN KEY ("RecordDigestID") REFERENCES __mj."RecordDigest" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestCitation_SourceEntity" FOREIGN KEY ("SourceEntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "CK_RecordDigestCitation_SourceKind" CHECK ("SourceKind" IN ('ForeignKey', 'Graph', 'Semantic', 'Web', 'Plugin')),
  CONSTRAINT "CK_RecordDigestCitation_IdentityStatus" CHECK ("IdentityStatus" IN ('Internal', 'Confirmed', 'User Confirmed', 'Held', 'Rejected')),
  CONSTRAINT "CK_RecordDigestCitation_TrustTier" CHECK ("TrustTier" IN ('High', 'Medium', 'Low', 'External', 'First Person'))
);

CREATE TABLE __mj."RecordDigestRequest" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "DocumentID" UUID NOT NULL,
  "RecordDigestID" UUID NULL,
  "RequestedByUserID" UUID NOT NULL,
  "IdempotencyKey" VARCHAR(150) NOT NULL,
  "MaxAgeSeconds" INT NULL,
  "ForceRefresh" BOOLEAN NOT NULL DEFAULT FALSE,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Pending'
  ),
  "CompletedAt" TIMESTAMPTZ NULL,
  CONSTRAINT "PK_RecordDigestRequest" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_RecordDigestRequest_User_Idempotency" UNIQUE NULLS NOT DISTINCT (
    "RequestedByUserID",
    "IdempotencyKey"
  ),
  CONSTRAINT "FK_RecordDigestRequest_Document" FOREIGN KEY ("DocumentID") REFERENCES __mj."RecordDigestDocument" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestRequest_Digest" FOREIGN KEY ("RecordDigestID") REFERENCES __mj."RecordDigest" (
    "ID"
  ),
  CONSTRAINT "FK_RecordDigestRequest_User" FOREIGN KEY ("RequestedByUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "CK_RecordDigestRequest_Status" CHECK ("Status" IN ('Pending', 'Joined', 'Completed', 'Cancelled', 'Failed'))
);

ALTER TABLE __mj."RecordProcess"
  ADD COLUMN "ExecutionMode" VARCHAR(20) NOT NULL DEFAULT (
    'InMemory'
  ),
  ADD COLUMN "WorkQueueTopicID" UUID NULL,
  ADD COLUMN "WorkQueueSubscriptionID" UUID NULL,
  ADD COLUMN "RunAsUserID" UUID NULL,
  ADD COLUMN "RunCostCapUSD" DECIMAL(18, 6) NULL,
  ADD COLUMN "CostCurrency" VARCHAR(10) NOT NULL DEFAULT (
    'USD'
  ),
  ADD COLUMN "ScheduleMode" VARCHAR(30) NOT NULL DEFAULT (
    'Cron'
  ),
  ADD COLUMN "SpreadSlotSeed" VARCHAR(128) NULL,
  ADD COLUMN "MissedRunPolicy" VARCHAR(20) NOT NULL DEFAULT (
    'RunOnce'
  ),
  ADD CONSTRAINT "FK_RecordProcess_WorkQueueTopic" FOREIGN KEY ("WorkQueueTopicID") REFERENCES __mj."WorkQueueTopic" (
    "ID"
  ),
  ADD CONSTRAINT "FK_RecordProcess_WorkQueueSubscription" FOREIGN KEY ("WorkQueueSubscriptionID") REFERENCES __mj."WorkQueueSubscription" (
    "ID"
  ),
  ADD CONSTRAINT "FK_RecordProcess_RunAsUser" FOREIGN KEY ("RunAsUserID") REFERENCES __mj."User" (
    "ID"
  ),
  ADD CONSTRAINT "CK_RecordProcess_ExecutionMode" CHECK ("ExecutionMode" IN ('InMemory', 'Queue')),
  ADD CONSTRAINT "CK_RecordProcess_ScheduleMode" CHECK ("ScheduleMode" IN (
    'Cron',
    'LastDay',
    'Evenly Spread Weekly',
    'Evenly Spread Monthly',
    'Evenly Spread Quarterly'
  )),
  ADD CONSTRAINT "CK_RecordProcess_MissedRunPolicy" CHECK ("MissedRunPolicy" IN ('Skip', 'RunOnce', 'RunAll'))
 /* ============================================================================= */ /* Record Processes: Queue Execution, RSP-1 Control Intent & Spread Scheduling */ /* ============================================================================= */;

DO $$
DECLARE
  v_rel regclass := to_regclass('__mj."RecordProcess"');
  v_con name;
BEGIN
  SELECT conname INTO v_con
  FROM pg_catalog.pg_constraint
  WHERE conrelid = v_rel
    AND conname IN ('CK_RecordProcess_WorkType', 'ck_recordprocess_worktype')
  ORDER BY CASE WHEN conname = 'CK_RecordProcess_WorkType' THEN 0 ELSE 1 END
  LIMIT 1;
  IF v_con IS NULL THEN
    RAISE EXCEPTION 'constraint "%" (or "%") of relation % does not exist', 'CK_RecordProcess_WorkType', 'ck_recordprocess_worktype', COALESCE(v_rel::text, '__mj."RecordProcess"');
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_rel, v_con);
END $$;

ALTER TABLE __mj."RecordProcess"
  ADD CONSTRAINT "CK_RecordProcess_WorkType" CHECK ("WorkType" IN (
    'Action',
    'Agent',
    'Clone',
    'FieldRules',
    'Infer',
    'ML Model',
    'Pipeline Stage',
    'Record Digest'
  ));

ALTER TABLE __mj."ProcessRun"
  ADD COLUMN "ControlIntent" VARCHAR(20) NOT NULL DEFAULT (
    'None'
  ),
  ADD COLUMN "ControlGeneration" BIGINT NOT NULL DEFAULT (
    1
  ),
  ADD COLUMN "ExecutionMode" VARCHAR(20) NOT NULL DEFAULT (
    'InMemory'
  ),
  ADD COLUMN "CostCapUSD" DECIMAL(18, 6) NULL,
  ADD COLUMN "ReservedCostUSD" DECIMAL(18, 6) NOT NULL DEFAULT (
    0
  ),
  ADD COLUMN "SettledCostUSD" DECIMAL(18, 6) NOT NULL DEFAULT (
    0
  ),
  ADD COLUMN "UnchangedSkippedCount" INT NOT NULL DEFAULT (
    0
  ),
  ADD COLUMN "ReviewHoldCount" INT NOT NULL DEFAULT (
    0
  ),
  ADD CONSTRAINT "CK_ProcessRun_ControlIntent" CHECK ("ControlIntent" IN ('None', 'Pause', 'Cancel')),
  ADD CONSTRAINT "CK_ProcessRun_ExecutionMode" CHECK ("ExecutionMode" IN ('InMemory', 'Queue'));

DO $$
DECLARE
  v_rel regclass := to_regclass('__mj."ProcessRun"');
  v_con name;
BEGIN
  SELECT conname INTO v_con
  FROM pg_catalog.pg_constraint
  WHERE conrelid = v_rel
    AND conname IN ('CK_ProcessRun_SourceType', 'ck_processrun_sourcetype')
  ORDER BY CASE WHEN conname = 'CK_ProcessRun_SourceType' THEN 0 ELSE 1 END
  LIMIT 1;
  IF v_con IS NULL THEN
    RAISE EXCEPTION 'constraint "%" (or "%") of relation % does not exist', 'CK_ProcessRun_SourceType', 'ck_processrun_sourcetype', COALESCE(v_rel::text, '__mj."ProcessRun"');
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_rel, v_con);
END $$;

ALTER TABLE __mj."ProcessRun"
  ADD CONSTRAINT "CK_ProcessRun_SourceType" CHECK ("SourceType" IN ('Array', 'Filter', 'Keyset', 'List', 'Queue', 'SingleRecord', 'View'));

CREATE TABLE __mj."ProcessRunItem" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "ProcessRunID" UUID NOT NULL,
  "EntityID" UUID NOT NULL,
  "RecordID" VARCHAR(450) NOT NULL,
  "Sequence" INT NOT NULL DEFAULT (
    0
  ),
  "LogicalItemKey" VARCHAR(200) NOT NULL,
  "Status" VARCHAR(25) NOT NULL DEFAULT (
    'Queued'
  ),
  "AttemptCount" INT NOT NULL DEFAULT (
    0
  ),
  "WorkerID" VARCHAR(150) NULL,
  "LeaseToken" VARCHAR(128) NULL,
  "LeaseExpiresAt" TIMESTAMPTZ NULL,
  "FencedGeneration" BIGINT NOT NULL DEFAULT (
    1
  ),
  "ReservedCostUSD" DECIMAL(18, 6) NOT NULL DEFAULT (
    0
  ),
  "SettledCostUSD" DECIMAL(18, 6) NOT NULL DEFAULT (
    0
  ),
  "SourceHash" VARCHAR(64) NULL,
  "ResultPayloadJSON" TEXT NULL,
  "ErrorMessage" TEXT NULL,
  "StartedAt" TIMESTAMPTZ NULL,
  "CompletedAt" TIMESTAMPTZ NULL,
  CONSTRAINT "PK_ProcessRunItem" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_ProcessRunItem_Run_Key" UNIQUE NULLS NOT DISTINCT (
    "ProcessRunID",
    "LogicalItemKey"
  ),
  CONSTRAINT "FK_ProcessRunItem_ProcessRun" FOREIGN KEY ("ProcessRunID") REFERENCES __mj."ProcessRun" (
    "ID"
  ),
  CONSTRAINT "FK_ProcessRunItem_Entity" FOREIGN KEY ("EntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "CK_ProcessRunItem_Status" CHECK ("Status" IN (
    'Queued',
    'Leased',
    'Completed',
    'Skipped Unchanged',
    'Review Hold',
    'Failed',
    'Cancelled'
  ))
);

CREATE INDEX "IX_ProcessRunItem_Status" ON __mj."ProcessRunItem"("Status");

CREATE TABLE __mj."ProcessScheduleState" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "RecordProcessID" UUID NOT NULL,
  "PeriodKey" VARCHAR(40) NOT NULL,
  "SlotIndex" INT NOT NULL DEFAULT (
    0
  ),
  "SlotCount" INT NOT NULL DEFAULT (
    1
  ),
  "Timezone" VARCHAR(100) NOT NULL DEFAULT (
    'UTC'
  ),
  "OccurrenceKey" VARCHAR(150) NOT NULL,
  "ProcessRunID" UUID NULL,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Scheduled'
  ),
  "ScheduledForAt" TIMESTAMPTZ NOT NULL,
  "CompletedAt" TIMESTAMPTZ NULL,
  "PlannedRecordCount" INT NOT NULL DEFAULT (
    0
  ),
  "ProcessedRecordCount" INT NOT NULL DEFAULT (
    0
  ),
  CONSTRAINT "PK_ProcessScheduleState" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_ProcessScheduleState_Process_Occurrence" UNIQUE NULLS NOT DISTINCT (
    "RecordProcessID",
    "OccurrenceKey"
  ),
  CONSTRAINT "FK_ProcessScheduleState_RecordProcess" FOREIGN KEY ("RecordProcessID") REFERENCES __mj."RecordProcess" (
    "ID"
  ),
  CONSTRAINT "FK_ProcessScheduleState_ProcessRun" FOREIGN KEY ("ProcessRunID") REFERENCES __mj."ProcessRun" (
    "ID"
  ),
  CONSTRAINT "CK_ProcessScheduleState_Status" CHECK ("Status" IN ('Scheduled', 'Running', 'Completed', 'Skipped', 'Failed'))
);

COMMENT ON TABLE __mj."RecordDigestType" IS 'Reusable recipe defining how to synthesize a dated, cited Record Digest for a target entity and purpose.';

COMMENT ON COLUMN __mj."RecordDigestType"."TypeKey" IS 'Stable unique key identifying this digest type within its target entity (for example common.person.professional).';

COMMENT ON COLUMN __mj."RecordDigestType"."Name" IS 'Display name for this Record Digest type.';

COMMENT ON COLUMN __mj."RecordDigestType"."Description" IS 'Optional administrative description of this digest type.';

COMMENT ON COLUMN __mj."RecordDigestType"."Purpose" IS 'Intended purpose governing evidence selection, conflict resolution, and audience suitability.';

COMMENT ON COLUMN __mj."RecordDigestType"."Instructions" IS 'Synthesis instructions provided to the digest writer.';

COMMENT ON COLUMN __mj."RecordDigestType"."TargetWords" IS 'Target length of the synthesized digest document in words.';

COMMENT ON COLUMN __mj."RecordDigestType"."OwnerApp" IS 'Owning application or OpenApp package that installed this digest type.';

COMMENT ON COLUMN __mj."RecordDigestType"."MaxCostUSD" IS 'Maximum authorized USD cost ceiling for building one digest instance.';

COMMENT ON COLUMN __mj."RecordDigestType"."MaxDurationSeconds" IS 'Maximum wall-clock duration in seconds before evidence collection halts.';

COMMENT ON COLUMN __mj."RecordDigestType"."MaxDepth" IS 'Maximum relationship traversal depth permitted during evidence collection.';

COMMENT ON COLUMN __mj."RecordDigestType"."MaxRecords" IS 'Maximum total related records examined per digest build.';

COMMENT ON COLUMN __mj."RecordDigestType"."IdentityMatchThreshold" IS 'Minimum identity match confidence required (default 0.85) before external or semantic evidence enters the digest.';

COMMENT ON COLUMN __mj."RecordDigestType"."AllowPartialResults" IS 'Whether a run that hits a cost, time, depth, or record limit may publish a clearly labeled partial digest.';

COMMENT ON COLUMN __mj."RecordDigestType"."PolicyJSON" IS 'Optional JSON policy configuration (exclusions, audience projections, field redaction rules).';

COMMENT ON COLUMN __mj."RecordDigestType"."Revision" IS 'Monotonically increasing revision number of this digest type recipe.';

COMMENT ON COLUMN __mj."RecordDigestType"."Status" IS 'Lifecycle status of the digest type (Draft, Active, Archived).';

COMMENT ON TABLE __mj."RecordDigestTypeSource" IS 'Explicitly allowlisted evidence source contributed by MJ Core or an OpenApp to a Record Digest Type.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."SourceKey" IS 'Stable identifier for this source within the digest type and owning app.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."OwnerApp" IS 'Owning application or OpenApp package that contributed this source.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."Kind" IS 'Evidence source family (ForeignKey, Graph, Semantic, Web, Plugin).';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."ProviderKey" IS 'Registered IRecordDigestSourceProvider key implementing this source.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."ProviderVersion" IS 'Version string of the registered source provider.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."PathExpression" IS 'Allowlisted relationship path expression (for example Entity.JoinField) for ForeignKey or Graph traversal.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."FilterExpression" IS 'Optional safe filter predicate restricting candidate records from this source.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."AllowedFieldsJSON" IS 'JSON array of explicitly allowlisted field names permitted for projection from this source.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."Guidance" IS 'Source-specific guidance provided to the evidence ranker and writer.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."Sequence" IS 'Execution and display priority order (lower values run first).';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."TrustTier" IS 'Trust classification of evidence produced by this source.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."IdentityThreshold" IS 'Optional stricter identity match threshold overriding the parent digest type threshold.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."MaxRecords" IS 'Optional per-source maximum records limit (cannot exceed parent type MaxRecords).';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."MaxDepth" IS 'Optional per-source maximum traversal depth (cannot exceed parent type MaxDepth).';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."MaxCostUSD" IS 'Optional per-source cost ceiling in USD (cannot exceed parent type MaxCostUSD).';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."ConfigurationJSON" IS 'Provider-specific JSON configuration payload.';

COMMENT ON COLUMN __mj."RecordDigestTypeSource"."Enabled" IS 'Whether this contributed source is enabled for digest generation.';

COMMENT ON TABLE __mj."RecordDigestEpoch" IS 'Monotonically increasing revocation epoch generations used for fail-closed invalidation of Record Digests.';

COMMENT ON COLUMN __mj."RecordDigestEpoch"."ScopeKind" IS 'Scope category of this revocation epoch (Global, Entity, Role, App, Source, Subject, Consent, License, Purpose).';

COMMENT ON COLUMN __mj."RecordDigestEpoch"."ScopeKey" IS 'Identifier of the scoped subject, role, app, entity, or source.';

COMMENT ON COLUMN __mj."RecordDigestEpoch"."Generation" IS 'Current monotonic generation number; advancing invalidates digests bound to older generations.';

COMMENT ON COLUMN __mj."RecordDigestEpoch"."LastReason" IS 'Reason recorded when this epoch was last advanced.';

COMMENT ON COLUMN __mj."RecordDigestEpoch"."AdvancedAt" IS 'UTC timestamp when this epoch generation was last advanced.';

COMMENT ON TABLE __mj."RecordDigestDocument" IS 'Persistent identity binding one target record, digest type, and audience profile to its managed MJ Doc artifact.';

COMMENT ON COLUMN __mj."RecordDigestDocument"."RecordID" IS 'Compact serialized primary key of the target record (paired with EntityID).';

COMMENT ON COLUMN __mj."RecordDigestDocument"."ProfileHash" IS 'SHA-256 hash of the audience, purpose, exclusions, and security partition isolating separate digest histories.';

COMMENT ON COLUMN __mj."RecordDigestDocument"."AudienceProfileJSON" IS 'Canonical JSON representation of the audience and exclusion profile bound to this document.';

COMMENT ON COLUMN __mj."RecordDigestDocument"."LatestDigestID" IS 'Identifier of the latest published RecordDigest row for this document.';

COMMENT ON COLUMN __mj."RecordDigestDocument"."CurrentGeneration" IS 'Monotonically increasing build generation counter used for single-flight coalescing and stale-worker fencing.';

COMMENT ON COLUMN __mj."RecordDigestDocument"."Status" IS 'Lifecycle status of the document identity (Active, Revoked, Archived).';

COMMENT ON TABLE __mj."RecordDigest" IS 'Immutable record of a single Record Digest generation attempt, its source/policy hashes, cost, and published MJ Doc version.';

COMMENT ON COLUMN __mj."RecordDigest"."RecordID" IS 'Compact serialized primary key of the target record (paired with EntityID).';

COMMENT ON COLUMN __mj."RecordDigest"."Generation" IS 'Monotonic build generation number within the parent RecordDigestDocument.';

COMMENT ON COLUMN __mj."RecordDigest"."VersionNumber" IS 'Published document version number associated with this digest.';

COMMENT ON COLUMN __mj."RecordDigest"."SourceHash" IS 'Deterministic SHA-256 fingerprint of all collected approved evidence used to skip unchanged synthesis runs.';

COMMENT ON COLUMN __mj."RecordDigest"."RecipeHash" IS 'SHA-256 fingerprint of the frozen digest type recipe and enabled sources.';

COMMENT ON COLUMN __mj."RecordDigest"."PolicyHash" IS 'SHA-256 fingerprint of the effective permission intersection and exclusion policy.';

COMMENT ON COLUMN __mj."RecordDigest"."EpochVectorJSON" IS 'Frozen JSON map of revocation epoch generations verified at build and checked fail-closed on every read.';

COMMENT ON COLUMN __mj."RecordDigest"."InputManifestJSON" IS 'JSON manifest of approved evidence identifiers and source counts collected for this build.';

COMMENT ON COLUMN __mj."RecordDigest"."PendingDisambiguationsJSON" IS 'JSON array of unconfirmed namesake or low-confidence candidates held out of the dossier pending disambiguation.';

COMMENT ON COLUMN __mj."RecordDigest"."CheckpointJSON" IS 'Folded resumable checkpoint payload recording collection progress and stop boundary.';

COMMENT ON COLUMN __mj."RecordDigest"."Status" IS 'Lifecycle status of the digest generation run.';

COMMENT ON COLUMN __mj."RecordDigest"."LimitReason" IS 'First bound reached if collection halted early (None, Cost Cap, Time Limit, Depth Limit, Record Limit).';

COMMENT ON COLUMN __mj."RecordDigest"."EstimatedCostUSD" IS 'Estimated USD cost prior to synthesis.';

COMMENT ON COLUMN __mj."RecordDigest"."ActualCostUSD" IS 'Actual settled USD cost of generating this digest.';

COMMENT ON COLUMN __mj."RecordDigest"."RecordsExamined" IS 'Total number of source records examined during collection.';

COMMENT ON COLUMN __mj."RecordDigest"."SourceCount" IS 'Number of enabled sources that contributed evidence.';

COMMENT ON COLUMN __mj."RecordDigest"."StartedAt" IS 'UTC timestamp when the build started.';

COMMENT ON COLUMN __mj."RecordDigest"."CompletedAt" IS 'UTC timestamp when the build reached a terminal state.';

COMMENT ON COLUMN __mj."RecordDigest"."AsOfAt" IS 'Effective knowledge cutoff date represented by this digest version.';

COMMENT ON COLUMN __mj."RecordDigest"."ErrorMessage" IS 'Diagnostic error message if the build failed.';

COMMENT ON TABLE __mj."RecordDigestCitation" IS 'Verbatim evidence provenance backing an individual factual claim in a published Record Digest.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."ClaimNumber" IS '1-based claim number within the digest document.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."Sequence" IS 'Display sequence of this citation within the claim.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."SourceKey" IS 'Source key that supplied this evidence item.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."SourceKind" IS 'Source family of the supporting evidence.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."OwnerApp" IS 'Owning application that contributed the cited evidence.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."SourceRecordID" IS 'Compact serialized primary key of the cited source record (paired with SourceEntityID).';

COMMENT ON COLUMN __mj."RecordDigestCitation"."SourceURI" IS 'External URL or URI for web or external citations.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."EvidenceLocator" IS 'Stable locator within the evidence item (field path, paragraph anchor, or artifact version ref).';

COMMENT ON COLUMN __mj."RecordDigestCitation"."EvidenceFingerprint" IS 'SHA-256 fingerprint of the verbatim evidence excerpt.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."ClaimText" IS 'Factual claim statement grounded by this citation.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."ExcerptText" IS 'Sanitized verbatim evidence excerpt supporting the claim.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."SourceDate" IS 'Publication or event date of the underlying source record or web page.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."ObservedAt" IS 'UTC timestamp when this evidence was observed during collection.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."IdentityStatus" IS 'Identity confirmation disposition for the evidence source.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."ConfidenceScore" IS 'Numeric confidence score between 0 and 1 for identity and source reliability.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."TrustTier" IS 'Trust tier assigned to the source.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."AccessRuleLabel" IS 'Human-readable label describing the permission rule permitting this derived citation.';

COMMENT ON COLUMN __mj."RecordDigestCitation"."ConflictDisposition" IS 'Optional note explaining how conflicting dated sources were reconciled.';

COMMENT ON TABLE __mj."RecordDigestRequest" IS 'Caller-specific idempotent request and subscription record enabling safe multi-caller coalescing on active digest builds.';

COMMENT ON COLUMN __mj."RecordDigestRequest"."IdempotencyKey" IS 'Caller-supplied idempotency key preventing duplicate builds.';

COMMENT ON COLUMN __mj."RecordDigestRequest"."MaxAgeSeconds" IS 'Maximum acceptable age in seconds for reusing a recent authorized digest version.';

COMMENT ON COLUMN __mj."RecordDigestRequest"."ForceRefresh" IS 'Whether the caller requested forced source recollection regardless of age.';

COMMENT ON COLUMN __mj."RecordDigestRequest"."Status" IS 'Lifecycle status of the individual caller subscription.';

COMMENT ON COLUMN __mj."RecordDigestRequest"."CompletedAt" IS 'UTC timestamp when this caller request completed or was withdrawn.';

COMMENT ON COLUMN __mj."RecordProcess"."ExecutionMode" IS 'Execution mode for the Record Process (InMemory or Queue).';

COMMENT ON COLUMN __mj."RecordProcess"."RunCostCapUSD" IS 'Hard run-level cost ceiling in USD enforced before admitting work items.';

COMMENT ON COLUMN __mj."RecordProcess"."CostCurrency" IS 'ISO currency code for the process cost cap (default USD).';

COMMENT ON COLUMN __mj."RecordProcess"."ScheduleMode" IS 'Calendar scheduling mode (Cron, LastDay, Evenly Spread Weekly, Evenly Spread Monthly, Evenly Spread Quarterly).';

COMMENT ON COLUMN __mj."RecordProcess"."SpreadSlotSeed" IS 'Fixed deterministic seed used to hash records into list-edit-stable spread slots.';

COMMENT ON COLUMN __mj."RecordProcess"."MissedRunPolicy" IS 'Missed-run recovery policy applied after downtime (Skip, RunOnce, RunAll).';

COMMENT ON COLUMN __mj."ProcessRun"."ControlIntent" IS 'Distinct durable control intent separating resumable Pause from terminal Cancel (RSP-1).';

COMMENT ON COLUMN __mj."ProcessRun"."ControlGeneration" IS 'Monotonic control generation incremented on pause, resume, or cancel to fence stale workers.';

COMMENT ON COLUMN __mj."ProcessRun"."ExecutionMode" IS 'Execution mode active for this Process Run (InMemory or Queue).';

COMMENT ON COLUMN __mj."ProcessRun"."CostCapUSD" IS 'Hard USD cost ceiling enforced for this Process Run.';

COMMENT ON COLUMN __mj."ProcessRun"."ReservedCostUSD" IS 'USD cost currently reserved by in-flight work items.';

COMMENT ON COLUMN __mj."ProcessRun"."SettledCostUSD" IS 'USD cost settled across completed work items in this run.';

COMMENT ON COLUMN __mj."ProcessRun"."UnchangedSkippedCount" IS 'Count of items skipped cleanly due to matching SourceHash or watermark.';

COMMENT ON COLUMN __mj."ProcessRun"."ReviewHoldCount" IS 'Count of items held for human or identity disambiguation review.';

COMMENT ON TABLE __mj."ProcessRunItem" IS 'Durable per-record logical work item, worker lease, and cost settlement record for queue-backed Process Runs.';

COMMENT ON COLUMN __mj."ProcessRunItem"."RecordID" IS 'Compact serialized primary key of the target record (paired with EntityID).';

COMMENT ON COLUMN __mj."ProcessRunItem"."Sequence" IS 'Deterministic ordering sequence of this item within the run.';

COMMENT ON COLUMN __mj."ProcessRunItem"."LogicalItemKey" IS 'Idempotent logical item key preventing duplicate logical work or double billing across queue retries.';

COMMENT ON COLUMN __mj."ProcessRunItem"."Status" IS 'Current durable lifecycle status of this work item.';

COMMENT ON COLUMN __mj."ProcessRunItem"."AttemptCount" IS 'Number of worker delivery attempts made for this item.';

COMMENT ON COLUMN __mj."ProcessRunItem"."WorkerID" IS 'Identifier of the worker instance currently holding or completing this item.';

COMMENT ON COLUMN __mj."ProcessRunItem"."LeaseToken" IS 'Fencing lease token verified on heartbeat renewal and completion.';

COMMENT ON COLUMN __mj."ProcessRunItem"."LeaseExpiresAt" IS 'UTC timestamp when the current worker lease expires.';

COMMENT ON COLUMN __mj."ProcessRunItem"."FencedGeneration" IS 'Control generation fenced at the time this item was leased.';

COMMENT ON COLUMN __mj."ProcessRunItem"."ReservedCostUSD" IS 'USD cost reserved from the run budget for this item.';

COMMENT ON COLUMN __mj."ProcessRunItem"."SettledCostUSD" IS 'Final settled USD cost charged by this item.';

COMMENT ON COLUMN __mj."ProcessRunItem"."SourceHash" IS 'Canonical SourceHash recorded when this item completed or skipped unchanged.';

COMMENT ON COLUMN __mj."ProcessRunItem"."ResultPayloadJSON" IS 'Structured JSON outcome payload returned by the item processor.';

COMMENT ON COLUMN __mj."ProcessRunItem"."ErrorMessage" IS 'Error diagnostic captured if this item failed.';

COMMENT ON COLUMN __mj."ProcessRunItem"."StartedAt" IS 'UTC timestamp when worker execution began for this item.';

COMMENT ON COLUMN __mj."ProcessRunItem"."CompletedAt" IS 'UTC timestamp when this item reached a terminal status.';

COMMENT ON TABLE __mj."ProcessScheduleState" IS 'Durable calendar occurrence cursor tracking LastDay and deterministic evenly-spread Record Process schedules.';

COMMENT ON COLUMN __mj."ProcessScheduleState"."PeriodKey" IS 'Calendar period identifier (for example 2026-12, 2026-W52, or 2026-Q4).';

COMMENT ON COLUMN __mj."ProcessScheduleState"."SlotIndex" IS '0-based day slot index within the calendar period.';

COMMENT ON COLUMN __mj."ProcessScheduleState"."SlotCount" IS 'Total number of day slots in the calendar period (handles 28/29/30/31-day months and leap years).';

COMMENT ON COLUMN __mj."ProcessScheduleState"."Timezone" IS 'IANA timezone name used to evaluate civil calendar boundaries and LastDay.';

COMMENT ON COLUMN __mj."ProcessScheduleState"."OccurrenceKey" IS 'Unique occurrence key preventing duplicate period-slot execution across restarts.';

COMMENT ON COLUMN __mj."ProcessScheduleState"."Status" IS 'Lifecycle status of this scheduled slot occurrence.';

COMMENT ON COLUMN __mj."ProcessScheduleState"."ScheduledForAt" IS 'UTC timestamp for which this occurrence was scheduled.';

COMMENT ON COLUMN __mj."ProcessScheduleState"."CompletedAt" IS 'UTC timestamp when this scheduled occurrence completed.';

COMMENT ON COLUMN __mj."ProcessScheduleState"."PlannedRecordCount" IS 'Number of records assigned to this slot at occurrence evaluation time.';

COMMENT ON COLUMN __mj."ProcessScheduleState"."ProcessedRecordCount" IS 'Number of records actually processed in this slot occurrence.';

/* =====================================================================================
 * GENERATED CODE — DO NOT EDIT BELOW THIS LINE
 * =====================================================================================
 * Everything below was emitted by MemberJunction CodeGen for the schema changes above
 * (9 new Record Digests & Process Queue/Schedule entities + RecordProcess & ProcessRun
 * column/CHECK extensions). Unrelated fresh-install regenerations were excluded.
 *   - Entity, ApplicationEntity, and scoped EntityPermission inserts (sensitive digest
 *     tables locked down to zero default UI/Developer/Integration grants)
 *   - Special __mj_CreatedAt / __mj_UpdatedAt column DDL
 *   - EntityField inserts (apply-time MAX(Sequence)+1)
 *   - EntityUniqueKey, EntityIndex, EntityIndexField, EntityFieldValue, EntityRelationship
 *   - Base views, spCreate/spUpdate/spDelete procedures, __mj_UpdatedAt triggers, and FK indexes
 * Do NOT edit by hand — if the hand-written DDL above changes, re-run CodeGen and replace
 * this entire generated section.
 * ===================================================================================== */
/* SQL generated to create new entity MJ: Process Run Items */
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
    '4d0841b0-3387-421c-b236-aba07cf71474',
    'MJ: Process Run Items',
    'Process Run Items',
    'Durable per-record logical work item, worker lease, and cost settlement record for queue-backed Process Runs.',
    NULL,
    'ProcessRunItem',
    'vwProcessRunItems',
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
/* SQL generated to add entity MJ: Process Run Items to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '4d0841b0-3387-421c-b236-aba07cf71474',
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
/* SQL generated to add permission for entity MJ: Process Run Items for role UI */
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
  CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS UUID),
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
      "EntityID" = CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Process Run Items for role Developer */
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
  CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS UUID),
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
      "EntityID" = CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Process Run Items for role Integration */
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
  CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS UUID),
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
      "EntityID" = CAST('4d0841b0-3387-421c-b236-aba07cf71474' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Record Digest Types */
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
    'd734f874-b381-47fa-9f8c-8f350f67f303',
    'MJ: Record Digest Types',
    'Record Digest Types',
    'Reusable recipe defining how to synthesize a dated, cited Record Digest for a target entity and purpose.',
    NULL,
    'RecordDigestType',
    'vwRecordDigestTypes',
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
/* SQL generated to add entity MJ: Record Digest Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'd734f874-b381-47fa-9f8c-8f350f67f303',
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
/* SQL generated to add permission for entity MJ: Record Digest Types for role UI */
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
  CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS UUID),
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
      "EntityID" = CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Types for role Developer */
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
  CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS UUID),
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
      "EntityID" = CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Types for role Integration */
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
  CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS UUID),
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
      "EntityID" = CAST('d734f874-b381-47fa-9f8c-8f350f67f303' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Process Schedule States */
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
    '03eb8d5c-ccf8-4d63-9e6b-754225dde817',
    'MJ: Process Schedule States',
    'Process Schedule States',
    'Durable calendar occurrence cursor tracking LastDay and deterministic evenly-spread Record Process schedules.',
    NULL,
    'ProcessScheduleState',
    'vwProcessScheduleStates',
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
/* SQL generated to add entity MJ: Process Schedule States to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '03eb8d5c-ccf8-4d63-9e6b-754225dde817',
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
/* SQL generated to add permission for entity MJ: Process Schedule States for role UI */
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
  CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS UUID),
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
      "EntityID" = CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Process Schedule States for role Developer */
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
  CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS UUID),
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
      "EntityID" = CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Process Schedule States for role Integration */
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
  CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS UUID),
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
      "EntityID" = CAST('03eb8d5c-ccf8-4d63-9e6b-754225dde817' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Record Digest Type Sources */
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
    'bafad614-b8ff-41b9-bbbd-cd819d204479',
    'MJ: Record Digest Type Sources',
    'Record Digest Type Sources',
    'Explicitly allowlisted evidence source contributed by MJ Core or an OpenApp to a Record Digest Type.',
    NULL,
    'RecordDigestTypeSource',
    'vwRecordDigestTypeSources',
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
/* SQL generated to add entity MJ: Record Digest Type Sources to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'bafad614-b8ff-41b9-bbbd-cd819d204479',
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
/* SQL generated to add permission for entity MJ: Record Digest Type Sources for role UI */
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
  CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS UUID),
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
      "EntityID" = CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Type Sources for role Developer */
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
  CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS UUID),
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
      "EntityID" = CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Type Sources for role Integration */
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
  CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS UUID),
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
      "EntityID" = CAST('bafad614-b8ff-41b9-bbbd-cd819d204479' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Record Digest Epoches */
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
    '07e4c260-3592-4e14-9293-d0d22bf22620',
    'MJ: Record Digest Epoches',
    'Record Digest Epoches',
    'Monotonically increasing revocation epoch generations used for fail-closed invalidation of Record Digests.',
    NULL,
    'RecordDigestEpoch',
    'vwRecordDigestEpoches',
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
/* SQL generated to add entity MJ: Record Digest Epoches to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '07e4c260-3592-4e14-9293-d0d22bf22620',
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
/* SQL generated to add permission for entity MJ: Record Digest Epoches for role UI */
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
  CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Epoches for role Developer */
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
  CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Epoches for role Integration */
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
  CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('07e4c260-3592-4e14-9293-d0d22bf22620' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Record Digest Documents */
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
    '8ad0cea3-eed4-46c6-804b-f0371c36fedb',
    'MJ: Record Digest Documents',
    'Record Digest Documents',
    'Persistent identity binding one target record, digest type, and audience profile to its managed MJ Doc artifact.',
    NULL,
    'RecordDigestDocument',
    'vwRecordDigestDocuments',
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
/* SQL generated to add entity MJ: Record Digest Documents to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '8ad0cea3-eed4-46c6-804b-f0371c36fedb',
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
/* SQL generated to add permission for entity MJ: Record Digest Documents for role UI */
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
  CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Documents for role Developer */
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
  CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Documents for role Integration */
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
  CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('8ad0cea3-eed4-46c6-804b-f0371c36fedb' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Record Digests */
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
    '09d47ab2-d5de-4db5-83b4-a89497635a85',
    'MJ: Record Digests',
    'Record Digests',
    'Immutable record of a single Record Digest generation attempt, its source/policy hashes, cost, and published MJ Doc version.',
    NULL,
    'RecordDigest',
    'vwRecordDigests',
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
/* SQL generated to add entity MJ: Record Digests to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '09d47ab2-d5de-4db5-83b4-a89497635a85',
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
/* SQL generated to add permission for entity MJ: Record Digests for role UI */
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
  CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digests for role Developer */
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
  CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digests for role Integration */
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
  CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('09d47ab2-d5de-4db5-83b4-a89497635a85' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Record Digest Citations */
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
    '91ed37af-1573-4054-9bd8-0f04538cf92e',
    'MJ: Record Digest Citations',
    'Record Digest Citations',
    'Verbatim evidence provenance backing an individual factual claim in a published Record Digest.',
    NULL,
    'RecordDigestCitation',
    'vwRecordDigestCitations',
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
/* SQL generated to add entity MJ: Record Digest Citations to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '91ed37af-1573-4054-9bd8-0f04538cf92e',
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
/* SQL generated to add permission for entity MJ: Record Digest Citations for role UI */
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
  CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Citations for role Developer */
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
  CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Citations for role Integration */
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
  CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('91ed37af-1573-4054-9bd8-0f04538cf92e' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Record Digest Requests */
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
    '4e898b67-6db6-4f44-a4dc-b77c5d3fd090',
    'MJ: Record Digest Requests',
    'Record Digest Requests',
    'Caller-specific idempotent request and subscription record enabling safe multi-caller coalescing on active digest builds.',
    NULL,
    'RecordDigestRequest',
    'vwRecordDigestRequests',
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
/* SQL generated to add entity MJ: Record Digest Requests to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '4e898b67-6db6-4f44-a4dc-b77c5d3fd090',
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
/* SQL generated to add permission for entity MJ: Record Digest Requests for role UI */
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
  CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS UUID),
  CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Requests for role Developer */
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
  CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS UUID),
  CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Record Digest Requests for role Integration */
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
  CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS UUID),
  CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID),
  'Allow',
  FALSE,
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
      "EntityID" = CAST('4e898b67-6db6-4f44-a4dc-b77c5d3fd090' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
ALTER TABLE __mj."RecordDigestCitation"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */
UPDATE __mj."RecordDigestCitation" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestCitation' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestCitation" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestCitation" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigestCitation"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestCitation */
UPDATE __mj."RecordDigestCitation" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestCitation' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestCitation" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestCitation" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."ProcessScheduleState"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */
UPDATE __mj."ProcessScheduleState" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'ProcessScheduleState' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."ProcessScheduleState" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."ProcessScheduleState" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."ProcessScheduleState"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessScheduleState */
UPDATE __mj."ProcessScheduleState" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'ProcessScheduleState' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."ProcessScheduleState" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."ProcessScheduleState" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigestType"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestType */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestType */
UPDATE __mj."RecordDigestType" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestType' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestType" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestType" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigestType"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestType */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestType */
UPDATE __mj."RecordDigestType" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestType' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestType" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestType" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigest"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigest */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigest */
UPDATE __mj."RecordDigest" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigest' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigest" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigest" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigest"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigest */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigest */
UPDATE __mj."RecordDigest" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigest' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigest" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigest" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."ProcessRunItem"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */
UPDATE __mj."ProcessRunItem" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'ProcessRunItem' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."ProcessRunItem" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."ProcessRunItem" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."ProcessRunItem"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.ProcessRunItem */
UPDATE __mj."ProcessRunItem" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'ProcessRunItem' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."ProcessRunItem" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."ProcessRunItem" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigestRequest"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */
UPDATE __mj."RecordDigestRequest" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestRequest' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestRequest" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestRequest" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigestRequest"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestRequest */
UPDATE __mj."RecordDigestRequest" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestRequest' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestRequest" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestRequest" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigestTypeSource"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */
UPDATE __mj."RecordDigestTypeSource" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestTypeSource' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestTypeSource" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestTypeSource" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigestTypeSource"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestTypeSource */
UPDATE __mj."RecordDigestTypeSource" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestTypeSource' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestTypeSource" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestTypeSource" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigestEpoch"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */
UPDATE __mj."RecordDigestEpoch" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestEpoch' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestEpoch" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestEpoch" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigestEpoch"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestEpoch */
UPDATE __mj."RecordDigestEpoch" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestEpoch' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestEpoch" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestEpoch" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigestDocument"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */
UPDATE __mj."RecordDigestDocument" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestDocument' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestDocument" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestDocument" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."RecordDigestDocument"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.RecordDigestDocument */
UPDATE __mj."RecordDigestDocument" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'RecordDigestDocument' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."RecordDigestDocument" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."RecordDigestDocument" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3d57bab7-1e01-4519-b099-9a8ee2cef29d' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3d57bab7-1e01-4519-b099-9a8ee2cef29d', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '19962717-cb85-4897-bad5-782680d427a5' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'RecordDigestID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('19962717-cb85-4897-bad5-782680d427a5', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'RecordDigestID', 'Record Digest ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '29a913bb-6f91-4e00-bb72-b7ab5dcae4aa' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'ClaimNumber')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('29a913bb-6f91-4e00-bb72-b7ab5dcae4aa', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'ClaimNumber', 'Claim Number', '1-based claim number within the digest document.', 'int', 4, 10, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3c07ffa1-b410-4f11-a941-32d685a2bf40' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'Sequence')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3c07ffa1-b410-4f11-a941-32d685a2bf40', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'Sequence', 'Sequence', 'Display sequence of this citation within the claim.', 'int', 4, 10, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '677bee71-6c0d-452f-8e4c-1d3c76696627' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'SourceKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('677bee71-6c0d-452f-8e4c-1d3c76696627', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'SourceKey', 'Source Key', 'Source key that supplied this evidence item.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a5657ec4-6a0d-49bd-ae61-27afa37f7408' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'SourceKind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a5657ec4-6a0d-49bd-ae61-27afa37f7408', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'SourceKind', 'Source Kind', 'Source family of the supporting evidence.', 'nvarchar', 60, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f455cb6d-2ff2-4bcf-a164-76f8146456ea' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'OwnerApp')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f455cb6d-2ff2-4bcf-a164-76f8146456ea', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'OwnerApp', 'Owner App', 'Owning application that contributed the cited evidence.', 'nvarchar', 300, 0, 0, FALSE, 'MJ Core', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fb90d6fc-b0de-4426-a135-2f10dba26eca' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fb90d6fc-b0de-4426-a135-2f10dba26eca', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'SourceEntityID', 'Source Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a066ce25-0e95-4820-91f7-57afc7b0474f' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'SourceRecordID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a066ce25-0e95-4820-91f7-57afc7b0474f', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'SourceRecordID', 'Source Record ID', 'Compact serialized primary key of the cited source record (paired with SourceEntityID).', 'nvarchar', 900, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a761de2c-0a5a-4fef-9df6-cb1250fb6219' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'SourceURI')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a761de2c-0a5a-4fef-9df6-cb1250fb6219', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'SourceURI', 'Source URI', 'External URL or URI for web or external citations.', 'nvarchar', 4000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7b506158-383f-480a-ac58-c61278c49386' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'EvidenceLocator')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7b506158-383f-480a-ac58-c61278c49386', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'EvidenceLocator', 'Evidence Locator', 'Stable locator within the evidence item (field path, paragraph anchor, or artifact version ref).', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bb6a2c55-61c0-4eb1-a18b-6a2cc19b7905' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'EvidenceFingerprint')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bb6a2c55-61c0-4eb1-a18b-6a2cc19b7905', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'EvidenceFingerprint', 'Evidence Fingerprint', 'SHA-256 fingerprint of the verbatim evidence excerpt.', 'nvarchar', 128, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '137795b9-972d-4a4d-afa1-3400a4654523' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'ClaimText')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('137795b9-972d-4a4d-afa1-3400a4654523', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'ClaimText', 'Claim Text', 'Factual claim statement grounded by this citation.', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '02fba06c-ade0-4605-9f84-19af75369cdd' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'ExcerptText')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('02fba06c-ade0-4605-9f84-19af75369cdd', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'ExcerptText', 'Excerpt Text', 'Sanitized verbatim evidence excerpt supporting the claim.', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '35586fa5-a308-4770-b7c6-a81e022dfe76' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'SourceDate')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('35586fa5-a308-4770-b7c6-a81e022dfe76', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'SourceDate', 'Source Date', 'Publication or event date of the underlying source record or web page.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f6ab1551-5e93-4c54-affd-088e839f811d' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'ObservedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f6ab1551-5e93-4c54-affd-088e839f811d', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'ObservedAt', 'Observed At', 'UTC timestamp when this evidence was observed during collection.', 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f25923bf-34e4-4375-adeb-2e4043261c14' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'IdentityStatus')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f25923bf-34e4-4375-adeb-2e4043261c14', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'IdentityStatus', 'Identity Status', 'Identity confirmation disposition for the evidence source.', 'nvarchar', 60, 0, 0, FALSE, 'Confirmed', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8464cac2-5805-4444-a337-ebba95652ca8' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'ConfidenceScore')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8464cac2-5805-4444-a337-ebba95652ca8', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'ConfidenceScore', 'Confidence Score', 'Numeric confidence score between 0 and 1 for identity and source reliability.', 'decimal', 5, 5, 4, FALSE, '(1.0000)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3e576408-c73a-489a-8316-aa55f0d6ed92' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'TrustTier')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3e576408-c73a-489a-8316-aa55f0d6ed92', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'TrustTier', 'Trust Tier', 'Trust tier assigned to the source.', 'nvarchar', 40, 0, 0, FALSE, 'High', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1603fc1b-88ea-436f-8c6b-79468e1cc730' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'AccessRuleLabel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1603fc1b-88ea-436f-8c6b-79468e1cc730', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'AccessRuleLabel', 'Access Rule Label', 'Human-readable label describing the permission rule permitting this derived citation.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f7e9a86f-514a-4278-a945-9fe8d030b13d' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = 'ConflictDisposition')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f7e9a86f-514a-4278-a945-9fe8d030b13d', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), 'ConflictDisposition', 'Conflict Disposition', 'Optional note explaining how conflicting dated sources were reconciled.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'edf70efc-b30b-4491-a74e-1528b96b96d7' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('edf70efc-b30b-4491-a74e-1528b96b96d7', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'eb69f354-bc25-4d6d-b9e9-50d63247adfc' OR ("EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('eb69f354-bc25-4d6d-b9e9-50d63247adfc', '91ED37AF-1573-4054-9BD8-0F04538CF92E' /* Entity: MJ: Record Digest Citations */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '41d84b65-ccd8-4a40-b8cf-eb6002f31791' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('41d84b65-ccd8-4a40-b8cf-eb6002f31791', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '193fe93d-0b4b-4b27-9ad9-ac3ecae71f5e' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'RecordProcessID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('193fe93d-0b4b-4b27-9ad9-ac3ecae71f5e', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'RecordProcessID', 'Record Process ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7a7f6b32-d43d-43fb-8a31-084f7c9e9089' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'PeriodKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7a7f6b32-d43d-43fb-8a31-084f7c9e9089', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'PeriodKey', 'Period Key', 'Calendar period identifier (for example 2026-12, 2026-W52, or 2026-Q4).', 'nvarchar', 80, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bc239341-0695-40de-93c7-6d22bdb90435' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'SlotIndex')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bc239341-0695-40de-93c7-6d22bdb90435', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'SlotIndex', 'Slot Index', '0-based day slot index within the calendar period.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '230e0f07-ae16-478f-827b-0d59e0727abd' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'SlotCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('230e0f07-ae16-478f-827b-0d59e0727abd', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'SlotCount', 'Slot Count', 'Total number of day slots in the calendar period (handles 28/29/30/31-day months and leap years).', 'int', 4, 10, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '84b5a4db-ff03-4a57-9487-517f27f92774' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'Timezone')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('84b5a4db-ff03-4a57-9487-517f27f92774', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'Timezone', 'Timezone', 'IANA timezone name used to evaluate civil calendar boundaries and LastDay.', 'nvarchar', 200, 0, 0, FALSE, 'UTC', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c6591a91-e6fc-4747-89f7-4dbdbcad97af' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'OccurrenceKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c6591a91-e6fc-4747-89f7-4dbdbcad97af', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'OccurrenceKey', 'Occurrence Key', 'Unique occurrence key preventing duplicate period-slot execution across restarts.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '01874b70-2587-4296-bbc7-51c2d6a7c869' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'ProcessRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('01874b70-2587-4296-bbc7-51c2d6a7c869', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'ProcessRunID', 'Process Run ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '9989A9A4-5546-4552-A765-B27EE399BFEA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '29617860-e42c-4132-ba4d-2e0173450ed3' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('29617860-e42c-4132-ba4d-2e0173450ed3', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'Status', 'Status', 'Lifecycle status of this scheduled slot occurrence.', 'nvarchar', 40, 0, 0, FALSE, 'Scheduled', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1d532633-f02b-4ef1-8e5e-d71b895e6a22' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'ScheduledForAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1d532633-f02b-4ef1-8e5e-d71b895e6a22', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'ScheduledForAt', 'Scheduled For At', 'UTC timestamp for which this occurrence was scheduled.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd21ab5db-bd9e-41b9-9552-571671c92157' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'CompletedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d21ab5db-bd9e-41b9-9552-571671c92157', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'CompletedAt', 'Completed At', 'UTC timestamp when this scheduled occurrence completed.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '11a4a94c-30af-4abf-898f-878211a2e57b' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'PlannedRecordCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('11a4a94c-30af-4abf-898f-878211a2e57b', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'PlannedRecordCount', 'Planned Record Count', 'Number of records assigned to this slot at occurrence evaluation time.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6b273491-915c-4730-aa86-668580f77f36' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = 'ProcessedRecordCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6b273491-915c-4730-aa86-668580f77f36', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), 'ProcessedRecordCount', 'Processed Record Count', 'Number of records actually processed in this slot occurrence.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '56a397c0-134b-46d4-ba8e-3990a0bc408b' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('56a397c0-134b-46d4-ba8e-3990a0bc408b', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1c38df9a-1a80-4ea5-9abc-d79a0450d35e' OR ("EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1c38df9a-1a80-4ea5-9abc-d79a0450d35e', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' /* Entity: MJ: Process Schedule States */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '66a62722-8172-473d-bc59-0570d0ea8b6a' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('66a62722-8172-473d-bc59-0570d0ea8b6a', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cc34abb4-787a-4f9f-8334-c7e8cc14e647' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'EntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cc34abb4-787a-4f9f-8334-c7e8cc14e647', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'EntityID', 'Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'eebbbc83-e195-43db-965a-b5d3846f6773' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'TypeKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('eebbbc83-e195-43db-965a-b5d3846f6773', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'TypeKey', 'Type Key', 'Stable unique key identifying this digest type within its target entity (for example common.person.professional).', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '66891346-5844-4c87-87f2-f5cf5790bb97' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('66891346-5844-4c87-87f2-f5cf5790bb97', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'Name', 'Name', 'Display name for this Record Digest type.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a0b0cb4a-abe5-4554-ac7a-3d88ec8e7996' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a0b0cb4a-abe5-4554-ac7a-3d88ec8e7996', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'Description', 'Description', 'Optional administrative description of this digest type.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4731eb39-a2e2-46f9-b9e2-6f034f6a2dd9' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'Purpose')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4731eb39-a2e2-46f9-b9e2-6f034f6a2dd9', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'Purpose', 'Purpose', 'Intended purpose governing evidence selection, conflict resolution, and audience suitability.', 'nvarchar', 2000, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e377b6b4-0838-47c6-80b2-3c19ca648c57' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'Instructions')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e377b6b4-0838-47c6-80b2-3c19ca648c57', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'Instructions', 'Instructions', 'Synthesis instructions provided to the digest writer.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5edccda3-5918-42f4-bf04-e0e55d82c10f' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'TargetWords')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5edccda3-5918-42f4-bf04-e0e55d82c10f', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'TargetWords', 'Target Words', 'Target length of the synthesized digest document in words.', 'int', 4, 10, 0, FALSE, '(500)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '862f4706-7ff0-4fed-b3f2-114028909ee6' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'AgentID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('862f4706-7ff0-4fed-b3f2-114028909ee6', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'AgentID', 'Agent ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1f8dc812-5ffb-4e30-9dac-b0b842e1581b' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'PromptID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1f8dc812-5ffb-4e30-9dac-b0b842e1581b', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'PromptID', 'Prompt ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '73AD0238-8B56-EF11-991A-6045BDEBA539', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b8c86120-f538-4022-8365-940a8c2d7ae6' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'RunAsUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b8c86120-f538-4022-8365-940a8c2d7ae6', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'RunAsUserID', 'Run As User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7f4787cb-a04e-4d46-bc6b-9216467b2587' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'ReaderRoleID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7f4787cb-a04e-4d46-bc6b-9216467b2587', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'ReaderRoleID', 'Reader Role ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'DA238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a830caab-b0fd-47c7-b6cc-58ced22c0fe8' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'BuilderRoleID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a830caab-b0fd-47c7-b6cc-58ced22c0fe8', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'BuilderRoleID', 'Builder Role ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'DA238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ca9ee60f-bf6f-46c4-b451-a151adfe2edb' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'OwnerApp')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ca9ee60f-bf6f-46c4-b451-a151adfe2edb', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'OwnerApp', 'Owner App', 'Owning application or OpenApp package that installed this digest type.', 'nvarchar', 300, 0, 0, FALSE, 'MJ Core', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5d9dd56e-f21b-4238-ba49-3e7051fb098e' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'MaxCostUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5d9dd56e-f21b-4238-ba49-3e7051fb098e', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'MaxCostUSD', 'Max Cost USD', 'Maximum authorized USD cost ceiling for building one digest instance.', 'decimal', 9, 18, 6, FALSE, '(0.350000)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b721eca5-4cce-4300-a91a-dc26c32bb56e' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'MaxDurationSeconds')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b721eca5-4cce-4300-a91a-dc26c32bb56e', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'MaxDurationSeconds', 'Max Duration Seconds', 'Maximum wall-clock duration in seconds before evidence collection halts.', 'int', 4, 10, 0, FALSE, '(60)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9793d7af-907e-447e-9516-ea39d664c77e' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'MaxDepth')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9793d7af-907e-447e-9516-ea39d664c77e', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'MaxDepth', 'Max Depth', 'Maximum relationship traversal depth permitted during evidence collection.', 'int', 4, 10, 0, FALSE, '(2)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f9a855ae-58de-4da8-a92a-cb4f73bdd774' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'MaxRecords')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f9a855ae-58de-4da8-a92a-cb4f73bdd774', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'MaxRecords', 'Max Records', 'Maximum total related records examined per digest build.', 'int', 4, 10, 0, FALSE, '(50)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f5cf793a-2424-494b-a01a-c086abcb8bdd' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'IdentityMatchThreshold')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f5cf793a-2424-494b-a01a-c086abcb8bdd', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'IdentityMatchThreshold', 'Identity Match Threshold', 'Minimum identity match confidence required (default 0.85) before external or semantic evidence enters the digest.', 'decimal', 5, 5, 4, FALSE, '(0.8500)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a4c22fba-82f0-4eef-b041-af13fc11a368' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'AllowPartialResults')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a4c22fba-82f0-4eef-b041-af13fc11a368', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'AllowPartialResults', 'Allow Partial Results', 'Whether a run that hits a cost, time, depth, or record limit may publish a clearly labeled partial digest.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '03b5992b-466b-4353-bee7-290c5b75da20' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'PolicyJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('03b5992b-466b-4353-bee7-290c5b75da20', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'PolicyJSON', 'Policy JSON', 'Optional JSON policy configuration (exclusions, audience projections, field redaction rules).', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b14d3c1f-73e0-4467-8ca1-66f91ce7d10f' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'Revision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b14d3c1f-73e0-4467-8ca1-66f91ce7d10f', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'Revision', 'Revision', 'Monotonically increasing revision number of this digest type recipe.', 'int', 4, 10, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '153e6a42-a479-4d73-8a74-357737380056' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('153e6a42-a479-4d73-8a74-357737380056', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), 'Status', 'Status', 'Lifecycle status of the digest type (Draft, Active, Archived).', 'nvarchar', 40, 0, 0, FALSE, 'Draft', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e3b4341a-57a1-4c6d-9850-5ff62fbdebfc' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e3b4341a-57a1-4c6d-9850-5ff62fbdebfc', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3049fccd-acff-4f9c-a825-f58ca8ac4887' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3049fccd-acff-4f9c-a825-f58ca8ac4887', 'D734F874-B381-47FA-9F8C-8F350F67F303' /* Entity: MJ: Record Digest Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a4229b8c-ff9f-4cfc-a5f4-d0709c94e939' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a4229b8c-ff9f-4cfc-a5f4-d0709c94e939', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5cedd14b-9222-40c8-8815-68a680df7167' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'DocumentID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5cedd14b-9222-40c8-8815-68a680df7167', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'DocumentID', 'Document ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '65f2896f-092a-4bbe-9c49-5d46f3450610' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'RecordDigestTypeID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('65f2896f-092a-4bbe-9c49-5d46f3450610', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'RecordDigestTypeID', 'Record Digest Type ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'D734F874-B381-47FA-9F8C-8F350F67F303', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '06425bf8-fa19-4372-9db4-50dd99a952e2' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'EntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('06425bf8-fa19-4372-9db4-50dd99a952e2', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'EntityID', 'Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '47da5e9a-21b0-443f-9e9e-db17c0216ead' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'RecordID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('47da5e9a-21b0-443f-9e9e-db17c0216ead', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'RecordID', 'Record ID', 'Compact serialized primary key of the target record (paired with EntityID).', 'nvarchar', 900, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c909d743-f4b6-49d1-b254-8be90cfa260a' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'Generation')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c909d743-f4b6-49d1-b254-8be90cfa260a', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'Generation', 'Generation', 'Monotonic build generation number within the parent RecordDigestDocument.', 'bigint', 8, 19, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd0eefd75-f332-4249-981a-5afedd40cfeb' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'VersionNumber')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d0eefd75-f332-4249-981a-5afedd40cfeb', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'VersionNumber', 'Version Number', 'Published document version number associated with this digest.', 'int', 4, 10, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '01b7c05e-f8f8-4476-af3a-1be746adef59' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'RequestedByUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('01b7c05e-f8f8-4476-af3a-1be746adef59', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'RequestedByUserID', 'Requested By User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '40b1df15-d9e8-4b74-bfd0-7e75167142d4' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'BuiltAsUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('40b1df15-d9e8-4b74-bfd0-7e75167142d4', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'BuiltAsUserID', 'Built As User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '738ebd4f-8352-4df4-a7e3-1e97b64bbb68' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'ProcessRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('738ebd4f-8352-4df4-a7e3-1e97b64bbb68', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'ProcessRunID', 'Process Run ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '9989A9A4-5546-4552-A765-B27EE399BFEA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c32b85cf-561a-4f87-8a1e-8eaf5d2baa74' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'AgentRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c32b85cf-561a-4f87-8a1e-8eaf5d2baa74', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'AgentRunID', 'Agent Run ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '5190AF93-4C39-4429-BDAA-0AEB492A0256', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4afdba59-0e69-4de6-9bec-6e2a1472b9bd' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'ArtifactVersionID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4afdba59-0e69-4de6-9bec-6e2a1472b9bd', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'ArtifactVersionID', 'Artifact Version ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ae120443-abb1-4ce5-9964-c2b0519a632a' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'SourceHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ae120443-abb1-4ce5-9964-c2b0519a632a', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'SourceHash', 'Source Hash', 'Deterministic SHA-256 fingerprint of all collected approved evidence used to skip unchanged synthesis runs.', 'nvarchar', 128, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '71bed3ae-6cdd-482b-bf7f-eb52619841e4' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'RecipeHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('71bed3ae-6cdd-482b-bf7f-eb52619841e4', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'RecipeHash', 'Recipe Hash', 'SHA-256 fingerprint of the frozen digest type recipe and enabled sources.', 'nvarchar', 128, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5c7cc24d-b586-4aa8-bf80-72d62007066a' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'PolicyHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5c7cc24d-b586-4aa8-bf80-72d62007066a', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'PolicyHash', 'Policy Hash', 'SHA-256 fingerprint of the effective permission intersection and exclusion policy.', 'nvarchar', 128, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '89246c1c-95ef-4a05-9b6a-637989cbfbc4' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'EpochVectorJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('89246c1c-95ef-4a05-9b6a-637989cbfbc4', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'EpochVectorJSON', 'Epoch Vector JSON', 'Frozen JSON map of revocation epoch generations verified at build and checked fail-closed on every read.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1b8ef82e-a1c2-44ec-9e72-20876d60422c' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'InputManifestJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1b8ef82e-a1c2-44ec-9e72-20876d60422c', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'InputManifestJSON', 'Input Manifest JSON', 'JSON manifest of approved evidence identifiers and source counts collected for this build.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '273004a8-6bd8-4e86-95eb-a4ec3552f76a' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'PendingDisambiguationsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('273004a8-6bd8-4e86-95eb-a4ec3552f76a', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'PendingDisambiguationsJSON', 'Pending Disambiguations JSON', 'JSON array of unconfirmed namesake or low-confidence candidates held out of the dossier pending disambiguation.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4c0f3d10-f96b-4cc1-9679-fcf5d6b9cd0c' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'CheckpointJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4c0f3d10-f96b-4cc1-9679-fcf5d6b9cd0c', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'CheckpointJSON', 'Checkpoint JSON', 'Folded resumable checkpoint payload recording collection progress and stop boundary.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0d63ff0d-7290-42ce-9c0f-1a0eae09bc9a' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0d63ff0d-7290-42ce-9c0f-1a0eae09bc9a', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'Status', 'Status', 'Lifecycle status of the digest generation run.', 'nvarchar', 60, 0, 0, FALSE, 'Queued', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6fb87ba3-d1d5-410f-8556-714d50891a16' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'LimitReason')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6fb87ba3-d1d5-410f-8556-714d50891a16', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'LimitReason', 'Limit Reason', 'First bound reached if collection halted early (None, Cost Cap, Time Limit, Depth Limit, Record Limit).', 'nvarchar', 60, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'dfa57d7e-c5c1-48c2-8299-ce30ef10283f' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'EstimatedCostUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('dfa57d7e-c5c1-48c2-8299-ce30ef10283f', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'EstimatedCostUSD', 'Estimated Cost USD', 'Estimated USD cost prior to synthesis.', 'decimal', 9, 18, 6, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '41cdbce2-cd97-410c-9e1d-f671199de54e' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'ActualCostUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('41cdbce2-cd97-410c-9e1d-f671199de54e', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'ActualCostUSD', 'Actual Cost USD', 'Actual settled USD cost of generating this digest.', 'decimal', 9, 18, 6, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f59c8dac-37b2-4fac-842b-32daeb396384' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'RecordsExamined')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f59c8dac-37b2-4fac-842b-32daeb396384', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'RecordsExamined', 'Records Examined', 'Total number of source records examined during collection.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c5de67b9-8d56-439a-86ac-fe5581c7eecf' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'SourceCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c5de67b9-8d56-439a-86ac-fe5581c7eecf', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'SourceCount', 'Source Count', 'Number of enabled sources that contributed evidence.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8eef0a22-f1eb-4ea8-837e-0a8362125f9b' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'StartedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8eef0a22-f1eb-4ea8-837e-0a8362125f9b', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'StartedAt', 'Started At', 'UTC timestamp when the build started.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '803f37ff-ec31-4bfa-8da0-b06525ef305b' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'CompletedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('803f37ff-ec31-4bfa-8da0-b06525ef305b', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'CompletedAt', 'Completed At', 'UTC timestamp when the build reached a terminal state.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'dcf587ec-0012-48ba-9074-04dff9f420b1' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'AsOfAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('dcf587ec-0012-48ba-9074-04dff9f420b1', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'AsOfAt', 'As Of At', 'Effective knowledge cutoff date represented by this digest version.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7152c98c-07fa-420a-a0bf-e7fd64683fa6' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = 'ErrorMessage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7152c98c-07fa-420a-a0bf-e7fd64683fa6', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), 'ErrorMessage', 'Error Message', 'Diagnostic error message if the build failed.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a47228b7-1aad-4851-bcaf-bb0e80253f79' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a47228b7-1aad-4851-bcaf-bb0e80253f79', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '658112e8-3e54-486e-ace6-10430b7e836b' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('658112e8-3e54-486e-ace6-10430b7e836b', '09D47AB2-D5DE-4DB5-83B4-A89497635A85' /* Entity: MJ: Record Digests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '94fea863-2583-477e-82c1-8f63780c4f3c' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('94fea863-2583-477e-82c1-8f63780c4f3c', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6a3ca5d8-2b7b-4e1f-be85-d65b5c637f15' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'ProcessRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6a3ca5d8-2b7b-4e1f-be85-d65b5c637f15', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'ProcessRunID', 'Process Run ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '9989A9A4-5546-4552-A765-B27EE399BFEA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e18ba1fd-cf83-4ea9-a0f7-78d3278a6c0e' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'EntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e18ba1fd-cf83-4ea9-a0f7-78d3278a6c0e', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'EntityID', 'Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4acd28d7-3a7a-4713-b4b5-b313daf8e978' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'RecordID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4acd28d7-3a7a-4713-b4b5-b313daf8e978', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'RecordID', 'Record ID', 'Compact serialized primary key of the target record (paired with EntityID).', 'nvarchar', 900, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2538c6dd-0479-4a7b-97ce-b5119a57bad4' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'Sequence')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2538c6dd-0479-4a7b-97ce-b5119a57bad4', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'Sequence', 'Sequence', 'Deterministic ordering sequence of this item within the run.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2d170cef-0b71-4607-b5e7-f7a73398a4d6' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'LogicalItemKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2d170cef-0b71-4607-b5e7-f7a73398a4d6', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'LogicalItemKey', 'Logical Item Key', 'Idempotent logical item key preventing duplicate logical work or double billing across queue retries.', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ff03928d-9fed-4f06-a605-a1fef16a5e2a' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ff03928d-9fed-4f06-a605-a1fef16a5e2a', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'Status', 'Status', 'Current durable lifecycle status of this work item.', 'nvarchar', 50, 0, 0, FALSE, 'Queued', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '07d15660-b2d6-40a9-a885-95cf1d838715' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'AttemptCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('07d15660-b2d6-40a9-a885-95cf1d838715', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'AttemptCount', 'Attempt Count', 'Number of worker delivery attempts made for this item.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5ca52388-5833-4540-8fa5-27e5072ebee7' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'WorkerID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5ca52388-5833-4540-8fa5-27e5072ebee7', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'WorkerID', 'Worker ID', 'Identifier of the worker instance currently holding or completing this item.', 'nvarchar', 300, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b441351b-413a-46f1-b625-057c13e911e1' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'LeaseToken')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b441351b-413a-46f1-b625-057c13e911e1', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'LeaseToken', 'Lease Token', 'Fencing lease token verified on heartbeat renewal and completion.', 'nvarchar', 256, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5b2aae26-0f44-49ee-a9b7-41354ab247ce' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'LeaseExpiresAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5b2aae26-0f44-49ee-a9b7-41354ab247ce', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'LeaseExpiresAt', 'Lease Expires At', 'UTC timestamp when the current worker lease expires.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'be7e88eb-3e50-4559-a62b-60147d8aeeb7' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'FencedGeneration')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('be7e88eb-3e50-4559-a62b-60147d8aeeb7', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'FencedGeneration', 'Fenced Generation', 'Control generation fenced at the time this item was leased.', 'bigint', 8, 19, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b618c185-0035-447c-8808-f148cf350e1b' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'ReservedCostUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b618c185-0035-447c-8808-f148cf350e1b', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'ReservedCostUSD', 'Reserved Cost USD', 'USD cost reserved from the run budget for this item.', 'decimal', 9, 18, 6, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8b2d709d-82da-4970-bddb-58e9af78ae99' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'SettledCostUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8b2d709d-82da-4970-bddb-58e9af78ae99', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'SettledCostUSD', 'Settled Cost USD', 'Final settled USD cost charged by this item.', 'decimal', 9, 18, 6, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b9d96455-9d1c-4ffe-aac6-d04521d57327' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'SourceHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b9d96455-9d1c-4ffe-aac6-d04521d57327', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'SourceHash', 'Source Hash', 'Canonical SourceHash recorded when this item completed or skipped unchanged.', 'nvarchar', 128, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e72aad98-2b7a-486b-aac1-1a57c0eddf5f' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'ResultPayloadJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e72aad98-2b7a-486b-aac1-1a57c0eddf5f', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'ResultPayloadJSON', 'Result Payload JSON', 'Structured JSON outcome payload returned by the item processor.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f6684d26-136e-4705-b597-bcdb2084ea85' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'ErrorMessage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f6684d26-136e-4705-b597-bcdb2084ea85', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'ErrorMessage', 'Error Message', 'Error diagnostic captured if this item failed.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '85921055-4688-49f1-b9b0-2440b44fe694' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'StartedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('85921055-4688-49f1-b9b0-2440b44fe694', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'StartedAt', 'Started At', 'UTC timestamp when worker execution began for this item.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f9d833cd-e1d4-4c0b-a5dd-e83167b79dae' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = 'CompletedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f9d833cd-e1d4-4c0b-a5dd-e83167b79dae', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), 'CompletedAt', 'Completed At', 'UTC timestamp when this item reached a terminal status.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b3b862b0-ba76-4cc2-969c-3c6d6062457d' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b3b862b0-ba76-4cc2-969c-3c6d6062457d', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b6fa5c38-5139-427c-9dac-b2585ea6fd81' OR ("EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b6fa5c38-5139-427c-9dac-b2585ea6fd81', '4D0841B0-3387-421C-B236-ABA07CF71474' /* Entity: MJ: Process Run Items */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a903d68c-9520-47ea-9fec-8c9bc48d94de' OR ("EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND "Name" = 'ControlIntent')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a903d68c-9520-47ea-9fec-8c9bc48d94de', '9989A9A4-5546-4552-A765-B27EE399BFEA' /* Entity: MJ: Process Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA'), 'ControlIntent', 'Control Intent', 'Distinct durable control intent separating resumable Pause from terminal Cancel (RSP-1).', 'nvarchar', 40, 0, 0, FALSE, 'None', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '94ed72d1-41e4-4c15-bebe-265c9d1b9e49' OR ("EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND "Name" = 'ControlGeneration')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('94ed72d1-41e4-4c15-bebe-265c9d1b9e49', '9989A9A4-5546-4552-A765-B27EE399BFEA' /* Entity: MJ: Process Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA'), 'ControlGeneration', 'Control Generation', 'Monotonic control generation incremented on pause, resume, or cancel to fence stale workers.', 'bigint', 8, 19, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a9f60927-6aba-46a1-8fbf-391cbfbf8baa' OR ("EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND "Name" = 'ExecutionMode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a9f60927-6aba-46a1-8fbf-391cbfbf8baa', '9989A9A4-5546-4552-A765-B27EE399BFEA' /* Entity: MJ: Process Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA'), 'ExecutionMode', 'Execution Mode', 'Execution mode active for this Process Run (InMemory or Queue).', 'nvarchar', 40, 0, 0, FALSE, 'InMemory', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7dafbc05-dde9-4146-852c-f9e05e333add' OR ("EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND "Name" = 'CostCapUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7dafbc05-dde9-4146-852c-f9e05e333add', '9989A9A4-5546-4552-A765-B27EE399BFEA' /* Entity: MJ: Process Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA'), 'CostCapUSD', 'Cost Cap USD', 'Hard USD cost ceiling enforced for this Process Run.', 'decimal', 9, 18, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd1d6ad5d-e63e-4fb5-97ab-11964b51cc87' OR ("EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND "Name" = 'ReservedCostUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d1d6ad5d-e63e-4fb5-97ab-11964b51cc87', '9989A9A4-5546-4552-A765-B27EE399BFEA' /* Entity: MJ: Process Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA'), 'ReservedCostUSD', 'Reserved Cost USD', 'USD cost currently reserved by in-flight work items.', 'decimal', 9, 18, 6, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a9ca2f9f-2377-487d-aa53-9329496ee250' OR ("EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND "Name" = 'SettledCostUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a9ca2f9f-2377-487d-aa53-9329496ee250', '9989A9A4-5546-4552-A765-B27EE399BFEA' /* Entity: MJ: Process Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA'), 'SettledCostUSD', 'Settled Cost USD', 'USD cost settled across completed work items in this run.', 'decimal', 9, 18, 6, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5548486d-99a8-493f-bb14-985cffd51459' OR ("EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND "Name" = 'UnchangedSkippedCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5548486d-99a8-493f-bb14-985cffd51459', '9989A9A4-5546-4552-A765-B27EE399BFEA' /* Entity: MJ: Process Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA'), 'UnchangedSkippedCount', 'Unchanged Skipped Count', 'Count of items skipped cleanly due to matching SourceHash or watermark.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7db64121-b4f2-45f5-a919-f42ee4493ba9' OR ("EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND "Name" = 'ReviewHoldCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7db64121-b4f2-45f5-a919-f42ee4493ba9', '9989A9A4-5546-4552-A765-B27EE399BFEA' /* Entity: MJ: Process Runs */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA'), 'ReviewHoldCount', 'Review Hold Count', 'Count of items held for human or identity disambiguation review.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'caf04a12-7319-4321-b032-5632d8de3773' OR ("EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('caf04a12-7319-4321-b032-5632d8de3773', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' /* Entity: MJ: Record Digest Requests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c3f808de-a6c7-41e8-a411-2368e9f837be' OR ("EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "Name" = 'DocumentID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c3f808de-a6c7-41e8-a411-2368e9f837be', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' /* Entity: MJ: Record Digest Requests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'), 'DocumentID', 'Document ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7a3ac637-1015-4704-adec-ff25f976723b' OR ("EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "Name" = 'RecordDigestID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7a3ac637-1015-4704-adec-ff25f976723b', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' /* Entity: MJ: Record Digest Requests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'), 'RecordDigestID', 'Record Digest ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '97679a00-df4e-424e-a95c-9dc2659cc4de' OR ("EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "Name" = 'RequestedByUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('97679a00-df4e-424e-a95c-9dc2659cc4de', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' /* Entity: MJ: Record Digest Requests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'), 'RequestedByUserID', 'Requested By User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4036ac74-7399-4673-b825-36bed8bd21fc' OR ("EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "Name" = 'IdempotencyKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4036ac74-7399-4673-b825-36bed8bd21fc', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' /* Entity: MJ: Record Digest Requests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'), 'IdempotencyKey', 'Idempotency Key', 'Caller-supplied idempotency key preventing duplicate builds.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0ea647ab-826f-4a09-8229-1ef30fed797f' OR ("EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "Name" = 'MaxAgeSeconds')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0ea647ab-826f-4a09-8229-1ef30fed797f', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' /* Entity: MJ: Record Digest Requests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'), 'MaxAgeSeconds', 'Max Age Seconds', 'Maximum acceptable age in seconds for reusing a recent authorized digest version.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'de7405ea-600a-42a4-946c-15595dd73764' OR ("EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "Name" = 'ForceRefresh')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('de7405ea-600a-42a4-946c-15595dd73764', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' /* Entity: MJ: Record Digest Requests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'), 'ForceRefresh', 'Force Refresh', 'Whether the caller requested forced source recollection regardless of age.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1b459a50-e173-4b64-8ee3-cab182970217' OR ("EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1b459a50-e173-4b64-8ee3-cab182970217', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' /* Entity: MJ: Record Digest Requests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'), 'Status', 'Status', 'Lifecycle status of the individual caller subscription.', 'nvarchar', 40, 0, 0, FALSE, 'Pending', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '066ccf60-5e88-4257-9f12-9580e3ca867e' OR ("EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "Name" = 'CompletedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('066ccf60-5e88-4257-9f12-9580e3ca867e', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' /* Entity: MJ: Record Digest Requests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'), 'CompletedAt', 'Completed At', 'UTC timestamp when this caller request completed or was withdrawn.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1d28a1fa-13d2-4e71-99e7-0f5f9c0d0d73' OR ("EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1d28a1fa-13d2-4e71-99e7-0f5f9c0d0d73', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' /* Entity: MJ: Record Digest Requests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '92a1611b-2834-48c3-b499-6da7fc4eaa71' OR ("EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('92a1611b-2834-48c3-b499-6da7fc4eaa71', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' /* Entity: MJ: Record Digest Requests */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'df5fc6e4-d7c5-4602-a3dd-7882982b0356' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('df5fc6e4-d7c5-4602-a3dd-7882982b0356', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1578b6c9-9241-4794-ab48-b2aaacc5f1fe' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'RecordDigestTypeID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1578b6c9-9241-4794-ab48-b2aaacc5f1fe', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'RecordDigestTypeID', 'Record Digest Type ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'D734F874-B381-47FA-9F8C-8F350F67F303', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3d34af95-f90f-46a9-b469-07c7637c61ee' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'SourceKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3d34af95-f90f-46a9-b469-07c7637c61ee', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'SourceKey', 'Source Key', 'Stable identifier for this source within the digest type and owning app.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '309415b5-e8c8-4d13-9ac3-75f80cdf6c6c' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'OwnerApp')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('309415b5-e8c8-4d13-9ac3-75f80cdf6c6c', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'OwnerApp', 'Owner App', 'Owning application or OpenApp package that contributed this source.', 'nvarchar', 300, 0, 0, FALSE, 'MJ Core', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'de41babb-c3e0-4204-b304-6ed712be015f' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'Kind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('de41babb-c3e0-4204-b304-6ed712be015f', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'Kind', 'Kind', 'Evidence source family (ForeignKey, Graph, Semantic, Web, Plugin).', 'nvarchar', 60, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b6367100-ce02-4c9b-ae8e-3e952dd97af6' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'ProviderKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b6367100-ce02-4c9b-ae8e-3e952dd97af6', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'ProviderKey', 'Provider Key', 'Registered IRecordDigestSourceProvider key implementing this source.', 'nvarchar', 300, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '813e1d0f-3850-4503-8216-e104de538095' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'ProviderVersion')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('813e1d0f-3850-4503-8216-e104de538095', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'ProviderVersion', 'Provider Version', 'Version string of the registered source provider.', 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '325cbc8f-fe18-46ee-9d10-96fe83d58eaf' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('325cbc8f-fe18-46ee-9d10-96fe83d58eaf', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'SourceEntityID', 'Source Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c7a8f3eb-c78c-4b12-8ac9-77863c6bcc28' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'PathExpression')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c7a8f3eb-c78c-4b12-8ac9-77863c6bcc28', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'PathExpression', 'Path Expression', 'Allowlisted relationship path expression (for example Entity.JoinField) for ForeignKey or Graph traversal.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '65eec46e-e360-4da7-aa5f-9d03d8d5779d' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'FilterExpression')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('65eec46e-e360-4da7-aa5f-9d03d8d5779d', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'FilterExpression', 'Filter Expression', 'Optional safe filter predicate restricting candidate records from this source.', 'nvarchar', 2000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4fe71c9a-726f-4680-a7c3-b4c91d45afad' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'AllowedFieldsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4fe71c9a-726f-4680-a7c3-b4c91d45afad', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'AllowedFieldsJSON', 'Allowed Fields JSON', 'JSON array of explicitly allowlisted field names permitted for projection from this source.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '151d92d3-5412-49a9-a685-3844b2e9e075' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'Guidance')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('151d92d3-5412-49a9-a685-3844b2e9e075', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'Guidance', 'Guidance', 'Source-specific guidance provided to the evidence ranker and writer.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c756c467-3c2e-4993-9b59-12058c12f608' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'Sequence')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c756c467-3c2e-4993-9b59-12058c12f608', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'Sequence', 'Sequence', 'Execution and display priority order (lower values run first).', 'int', 4, 10, 0, FALSE, '(100)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5f854612-99f5-4be9-93ad-ee722357745f' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'TrustTier')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5f854612-99f5-4be9-93ad-ee722357745f', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'TrustTier', 'Trust Tier', 'Trust classification of evidence produced by this source.', 'nvarchar', 40, 0, 0, FALSE, 'Medium', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '18cd8e2b-a960-444a-8b44-256296013793' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'IdentityThreshold')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('18cd8e2b-a960-444a-8b44-256296013793', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'IdentityThreshold', 'Identity Threshold', 'Optional stricter identity match threshold overriding the parent digest type threshold.', 'decimal', 5, 5, 4, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '58ea6019-6d71-4e11-be4a-d9384fa286f3' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'MaxRecords')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('58ea6019-6d71-4e11-be4a-d9384fa286f3', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'MaxRecords', 'Max Records', 'Optional per-source maximum records limit (cannot exceed parent type MaxRecords).', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '97fe19f0-43a5-4a43-be03-d96ba640d754' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'MaxDepth')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('97fe19f0-43a5-4a43-be03-d96ba640d754', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'MaxDepth', 'Max Depth', 'Optional per-source maximum traversal depth (cannot exceed parent type MaxDepth).', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '60b425d2-4d70-43cc-bb17-d0590f782c2e' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'MaxCostUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('60b425d2-4d70-43cc-bb17-d0590f782c2e', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'MaxCostUSD', 'Max Cost USD', 'Optional per-source cost ceiling in USD (cannot exceed parent type MaxCostUSD).', 'decimal', 9, 18, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bfe95242-653d-43d0-95a7-b3df379cffca' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'ConfigurationJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bfe95242-653d-43d0-95a7-b3df379cffca', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'ConfigurationJSON', 'Configuration JSON', 'Provider-specific JSON configuration payload.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e5e7e376-54a1-4b30-9fa7-9ba423eda48f' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = 'Enabled')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e5e7e376-54a1-4b30-9fa7-9ba423eda48f', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), 'Enabled', 'Enabled', 'Whether this contributed source is enabled for digest generation.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4b6d40bc-0de1-4beb-b74c-d07e6437689b' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4b6d40bc-0de1-4beb-b74c-d07e6437689b', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '91cddead-d971-4f15-a375-a917e2a8f6c3' OR ("EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('91cddead-d971-4f15-a375-a917e2a8f6c3', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' /* Entity: MJ: Record Digest Type Sources */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6644e35a-8abb-45fb-878c-b51ae9964f08' OR ("EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6644e35a-8abb-45fb-878c-b51ae9964f08', '07E4C260-3592-4E14-9293-D0D22BF22620' /* Entity: MJ: Record Digest Epoches */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '73328f8f-3cbd-4cdc-b44b-4450423a4d05' OR ("EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620' AND "Name" = 'ScopeKind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('73328f8f-3cbd-4cdc-b44b-4450423a4d05', '07E4C260-3592-4E14-9293-D0D22BF22620' /* Entity: MJ: Record Digest Epoches */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620'), 'ScopeKind', 'Scope Kind', 'Scope category of this revocation epoch (Global, Entity, Role, App, Source, Subject, Consent, License, Purpose).', 'nvarchar', 80, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cbf43815-7805-4327-ae13-428ba76b9cb9' OR ("EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620' AND "Name" = 'ScopeKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cbf43815-7805-4327-ae13-428ba76b9cb9', '07E4C260-3592-4E14-9293-D0D22BF22620' /* Entity: MJ: Record Digest Epoches */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620'), 'ScopeKey', 'Scope Key', 'Identifier of the scoped subject, role, app, entity, or source.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '55c03b36-2dad-45ed-a07c-44311c45dc28' OR ("EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620' AND "Name" = 'Generation')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('55c03b36-2dad-45ed-a07c-44311c45dc28', '07E4C260-3592-4E14-9293-D0D22BF22620' /* Entity: MJ: Record Digest Epoches */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620'), 'Generation', 'Generation', 'Current monotonic generation number; advancing invalidates digests bound to older generations.', 'bigint', 8, 19, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0b927436-6838-43df-8642-27560eaae5a0' OR ("EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620' AND "Name" = 'LastReason')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0b927436-6838-43df-8642-27560eaae5a0', '07E4C260-3592-4E14-9293-D0D22BF22620' /* Entity: MJ: Record Digest Epoches */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620'), 'LastReason', 'Last Reason', 'Reason recorded when this epoch was last advanced.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '03e4df85-4be4-4fd8-b501-64a9dd7fc0b3' OR ("EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620' AND "Name" = 'AdvancedByUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('03e4df85-4be4-4fd8-b501-64a9dd7fc0b3', '07E4C260-3592-4E14-9293-D0D22BF22620' /* Entity: MJ: Record Digest Epoches */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620'), 'AdvancedByUserID', 'Advanced By User ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8a37cee2-0968-42d7-aa69-87eabb74546c' OR ("EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620' AND "Name" = 'AdvancedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8a37cee2-0968-42d7-aa69-87eabb74546c', '07E4C260-3592-4E14-9293-D0D22BF22620' /* Entity: MJ: Record Digest Epoches */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620'), 'AdvancedAt', 'Advanced At', 'UTC timestamp when this epoch generation was last advanced.', 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ca8ce36d-ffa7-4f7b-be17-38a081f9bbb0' OR ("EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ca8ce36d-ffa7-4f7b-be17-38a081f9bbb0', '07E4C260-3592-4E14-9293-D0D22BF22620' /* Entity: MJ: Record Digest Epoches */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '65d3a403-40f2-42c5-85a5-57434c843c89' OR ("EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('65d3a403-40f2-42c5-85a5-57434c843c89', '07E4C260-3592-4E14-9293-D0D22BF22620' /* Entity: MJ: Record Digest Epoches */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '79d719a8-dbdd-41d2-94c4-344433ddc85e' OR ("EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "Name" = 'ExecutionMode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('79d719a8-dbdd-41d2-94c4-344433ddc85e', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' /* Entity: MJ: Record Processes */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'), 'ExecutionMode', 'Execution Mode', 'Execution mode for the Record Process (InMemory or Queue).', 'nvarchar', 40, 0, 0, FALSE, 'InMemory', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b4c08371-f9e7-41e1-be9a-b741ae28a8d6' OR ("EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "Name" = 'WorkQueueTopicID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b4c08371-f9e7-41e1-be9a-b741ae28a8d6', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' /* Entity: MJ: Record Processes */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'), 'WorkQueueTopicID', 'Work Queue Topic ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'F4D03836-2513-4E94-9BA4-0CD3D968B849', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bdb99d2b-8361-4094-b6f0-9fee81043a60' OR ("EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "Name" = 'WorkQueueSubscriptionID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bdb99d2b-8361-4094-b6f0-9fee81043a60', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' /* Entity: MJ: Record Processes */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'), 'WorkQueueSubscriptionID', 'Work Queue Subscription ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'F75584C0-1BB2-4645-AA4C-24D35B43D45A', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '62d6f434-7984-47e3-9b00-913a32749e31' OR ("EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "Name" = 'RunAsUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('62d6f434-7984-47e3-9b00-913a32749e31', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' /* Entity: MJ: Record Processes */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'), 'RunAsUserID', 'Run As User ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7e3bfe1f-03f9-47ba-9a7f-72ac4b1d6c0a' OR ("EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "Name" = 'RunCostCapUSD')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7e3bfe1f-03f9-47ba-9a7f-72ac4b1d6c0a', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' /* Entity: MJ: Record Processes */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'), 'RunCostCapUSD', 'Run Cost Cap USD', 'Hard run-level cost ceiling in USD enforced before admitting work items.', 'decimal', 9, 18, 6, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c10e89af-26a8-46c7-ac72-a023c94e2200' OR ("EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "Name" = 'CostCurrency')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c10e89af-26a8-46c7-ac72-a023c94e2200', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' /* Entity: MJ: Record Processes */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'), 'CostCurrency', 'Cost Currency', 'ISO currency code for the process cost cap (default USD).', 'nvarchar', 20, 0, 0, FALSE, 'USD', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '18e5ea9b-f815-4df5-a889-fb9abc48c596' OR ("EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "Name" = 'ScheduleMode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('18e5ea9b-f815-4df5-a889-fb9abc48c596', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' /* Entity: MJ: Record Processes */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'), 'ScheduleMode', 'Schedule Mode', 'Calendar scheduling mode (Cron, LastDay, Evenly Spread Weekly, Evenly Spread Monthly, Evenly Spread Quarterly).', 'nvarchar', 60, 0, 0, FALSE, 'Cron', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '74e8eb01-673c-4ec1-99dc-a4f402a1c78b' OR ("EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "Name" = 'SpreadSlotSeed')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('74e8eb01-673c-4ec1-99dc-a4f402a1c78b', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' /* Entity: MJ: Record Processes */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'), 'SpreadSlotSeed', 'Spread Slot Seed', 'Fixed deterministic seed used to hash records into list-edit-stable spread slots.', 'nvarchar', 256, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '24969333-557a-407b-9f28-f9f7addebd50' OR ("EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "Name" = 'MissedRunPolicy')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('24969333-557a-407b-9f28-f9f7addebd50', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' /* Entity: MJ: Record Processes */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB'), 'MissedRunPolicy', 'Missed Run Policy', 'Missed-run recovery policy applied after downtime (Skip, RunOnce, RunAll).', 'nvarchar', 40, 0, 0, FALSE, 'RunOnce', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'aed037b9-ee3e-468c-b2a4-66605b2d47d4' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('aed037b9-ee3e-468c-b2a4-66605b2d47d4', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c3d1fce3-1efc-4d7d-a851-51802ac76df3' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'RecordDigestTypeID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c3d1fce3-1efc-4d7d-a851-51802ac76df3', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'RecordDigestTypeID', 'Record Digest Type ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'D734F874-B381-47FA-9F8C-8F350F67F303', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e0278eb2-87fe-447f-a2dc-7a8808d52c9b' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'EntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e0278eb2-87fe-447f-a2dc-7a8808d52c9b', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'EntityID', 'Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd480a640-d18d-47ba-a0ed-05535de67075' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'RecordID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d480a640-d18d-47ba-a0ed-05535de67075', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'RecordID', 'Record ID', 'Compact serialized primary key of the target record (paired with EntityID).', 'nvarchar', 900, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '317c7ab6-677f-4e41-93b9-65cf4f2767a1' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'ProfileHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('317c7ab6-677f-4e41-93b9-65cf4f2767a1', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'ProfileHash', 'Profile Hash', 'SHA-256 hash of the audience, purpose, exclusions, and security partition isolating separate digest histories.', 'nvarchar', 128, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '51bd3f52-ee60-4ef5-8b13-93bbd0e7187d' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'AudienceProfileJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('51bd3f52-ee60-4ef5-8b13-93bbd0e7187d', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'AudienceProfileJSON', 'Audience Profile JSON', 'Canonical JSON representation of the audience and exclusion profile bound to this document.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '49474f73-767c-4d4d-8bb6-f560a2adf151' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'ArtifactID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('49474f73-767c-4d4d-8bb6-f560a2adf151', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'ArtifactID', 'Artifact ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'F48D2341-8667-40BB-BCA8-87D7F80E16CD', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '942a2d06-23e9-4646-aaa5-1f0f3da0793f' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'RecordArtifactID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('942a2d06-23e9-4646-aaa5-1f0f3da0793f', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'RecordArtifactID', 'Record Artifact ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E70CB104-6DDB-4590-938B-988D5ECCBA80', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd3529f20-d087-4de1-a2e2-425c945717e4' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'LatestDigestID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d3529f20-d087-4de1-a2e2-425c945717e4', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'LatestDigestID', 'Latest Digest ID', 'Identifier of the latest published RecordDigest row for this document.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ba43ec2a-abce-401b-a4c4-72190d383a40' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'LatestArtifactVersionID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ba43ec2a-abce-401b-a4c4-72190d383a40', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'LatestArtifactVersionID', 'Latest Artifact Version ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c003a04b-7be3-4dca-821a-91caa53d7cff' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'CurrentGeneration')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c003a04b-7be3-4dca-821a-91caa53d7cff', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'CurrentGeneration', 'Current Generation', 'Monotonically increasing build generation counter used for single-flight coalescing and stale-worker fencing.', 'bigint', 8, 19, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c2b343d7-ad3e-477c-90d4-849eaaafeda2' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c2b343d7-ad3e-477c-90d4-849eaaafeda2', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), 'Status', 'Status', 'Lifecycle status of the document identity (Active, Revoked, Archived).', 'nvarchar', 40, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '02aa5cea-e7fa-495a-81cd-e0fc48037f9b' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('02aa5cea-e7fa-495a-81cd-e0fc48037f9b', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1cb138f3-b94c-4e32-8e27-e16b84900657' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1cb138f3-b94c-4e32-8e27-e16b84900657', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' /* Entity: MJ: Record Digest Documents */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (12 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    '2c345f01-776e-4478-b356-af8c158eaf6f',
    '03EB8D5C-CCF8-4D63-9E6B-754225DDE817',
    'UQ_ProcessScheduleState_Process_Occurrence',
    'RecordProcessID,OccurrenceKey',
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
    'a238c536-f780-451c-97a3-691ca7f27cdf',
    '07E4C260-3592-4E14-9293-D0D22BF22620',
    'UQ_RecordDigestEpoch_Scope',
    'ScopeKind,ScopeKey',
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
    '115d2c54-d1d1-4f5c-85e4-e633cbf6b613',
    '09D47AB2-D5DE-4DB5-83B4-A89497635A85',
    'UQ_RecordDigest_Document_Generation',
    'DocumentID,Generation',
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
    'ad160573-989f-4d2a-8724-b5b1449107bb',
    '4D0841B0-3387-421C-B236-ABA07CF71474',
    'UQ_ProcessRunItem_Run_Key',
    'ProcessRunID,LogicalItemKey',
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
    '0edaa22f-6f19-43d9-9213-73b59b04df25',
    '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090',
    'UQ_RecordDigestRequest_User_Idempotency',
    'RequestedByUserID,IdempotencyKey',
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
    'df990162-47ef-4159-a3b4-aa6e40eebcb5',
    '732C52C9-E214-4011-9292-83C0BFBEB87D',
    'UQ_InboxAccount_NativeVirtual_Owner_ChannelType',
    'OwnerUserID,ChannelTypeID',
    '([AccountScope]=N''Native Virtual'' AND [OwnerUserID] IS NOT NULL)'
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
    '66325ea1-7349-47b0-9e3c-ccdeb5015842',
    '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB',
    'UQ_RecordDigestDocument_Identity',
    'RecordDigestTypeID,EntityID,RecordID,ProfileHash',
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
    '399b4776-23d5-47dd-854e-5be61d473962',
    '91ED37AF-1573-4054-9BD8-0F04538CF92E',
    'UQ_RecordDigestCitation_Digest_Claim_Seq',
    'RecordDigestID,ClaimNumber,Sequence',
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
    'a6748139-f5b9-4106-9631-b163be9a9941',
    'BAFAD614-B8FF-41B9-BBBD-CD819D204479',
    'UQ_RecordDigestTypeSource_Type_App_Key',
    'RecordDigestTypeID,OwnerApp,SourceKey',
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
    '0ae4f9fb-50ef-472b-b167-969865b2d422',
    'D734F874-B381-47FA-9F8C-8F350F67F303',
    'UQ_RecordDigestType_Entity_TypeKey',
    'EntityID,TypeKey',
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
    'a8061b4e-98ea-4ecc-aea1-4a334a2539dc',
    'E70CB104-6DDB-4590-938B-988D5ECCBA80',
    'UQ_RecordArtifact_WorkflowDraft',
    'EntityID,RecordID',
    '([Role]=N''Workflow Draft'')'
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
    'f7906487-6d30-4a5c-93a1-960ddf3e3ca2',
    'E70CB104-6DDB-4590-938B-988D5ECCBA80',
    'UQ_RecordArtifact_WorkflowDraft_Artifact',
    'ArtifactID',
    '([Role]=N''Workflow Draft'')'
  );
/* SQL text to sync entity indexes (208 added, 0 updated, 0 removed) */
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
  '20b3d7d3-8623-40ce-9a38-b1bd263f47d5',
  '03EB8D5C-CCF8-4D63-9E6B-754225DDE817',
  'PK_ProcessScheduleState',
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
      "existing"."EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'
      AND "existing"."Name" = 'PK_ProcessScheduleState'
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
  '2b290125-de1b-4016-b262-e163fe9a1e55',
  '03EB8D5C-CCF8-4D63-9E6B-754225DDE817',
  'UQ_ProcessScheduleState_Process_Occurrence',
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
      "existing"."EntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817'
      AND "existing"."Name" = 'UQ_ProcessScheduleState_Process_Occurrence'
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
  '11074104-7ecd-430d-a04a-d3988297b94a',
  '4D0841B0-3387-421C-B236-ABA07CF71474',
  'IX_ProcessRunItem_Status',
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
      "existing"."EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'
      AND "existing"."Name" = 'IX_ProcessRunItem_Status'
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
  'c77afc6d-e9ec-4e51-b812-8485933621d5',
  '4D0841B0-3387-421C-B236-ABA07CF71474',
  'PK_ProcessRunItem',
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
      "existing"."EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'
      AND "existing"."Name" = 'PK_ProcessRunItem'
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
  '24f4c984-df82-47ae-9ace-a3285a23e4bd',
  '4D0841B0-3387-421C-B236-ABA07CF71474',
  'UQ_ProcessRunItem_Run_Key',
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
      "existing"."EntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474'
      AND "existing"."Name" = 'UQ_ProcessRunItem_Run_Key'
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
  '2406838d-279c-41c4-be54-7b99ca669b95',
  'BAFAD614-B8FF-41B9-BBBD-CD819D204479',
  'PK_RecordDigestTypeSource',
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
      "existing"."EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'
      AND "existing"."Name" = 'PK_RecordDigestTypeSource'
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
  '8a2a1034-e56e-4efb-856c-087855dbe97e',
  'BAFAD614-B8FF-41B9-BBBD-CD819D204479',
  'UQ_RecordDigestTypeSource_Type_App_Key',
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
      "existing"."EntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479'
      AND "existing"."Name" = 'UQ_RecordDigestTypeSource_Type_App_Key'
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
  '69074928-c3a3-42d8-9e2e-a03a05a489d7',
  'D734F874-B381-47FA-9F8C-8F350F67F303',
  'PK_RecordDigestType',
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
      "existing"."EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'
      AND "existing"."Name" = 'PK_RecordDigestType'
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
  '003c5df3-ac71-4d6c-9737-2b2a705f35d4',
  'D734F874-B381-47FA-9F8C-8F350F67F303',
  'UQ_RecordDigestType_Entity_TypeKey',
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
      "existing"."EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303'
      AND "existing"."Name" = 'UQ_RecordDigestType_Entity_TypeKey'
  );
/* SQL text to sync 2 entity field value row(s) for entity field ID 79D719A8-DBDD-41D2-94C4-344433DDC85E */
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
    'eb554a69-2928-4647-93b2-d68f4398a398',
    '79D719A8-DBDD-41D2-94C4-344433DDC85E',
    1,
    'InMemory',
    'InMemory',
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
    '01801f5d-a3f8-4dcf-a5be-e90f83060757',
    '79D719A8-DBDD-41D2-94C4-344433DDC85E',
    2,
    'Queue',
    'Queue',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 79D719A8-DBDD-41D2-94C4-344433DDC85E */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '79D719A8-DBDD-41D2-94C4-344433DDC85E';
/* SQL text to sync 5 entity field value row(s) for entity field ID 18E5EA9B-F815-4DF5-A889-FB9ABC48C596 */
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
    '2dd6c6ea-3498-4603-9d04-59922b550448',
    '18E5EA9B-F815-4DF5-A889-FB9ABC48C596',
    1,
    'Cron',
    'Cron',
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
    'daa1e7c0-071f-4307-aa9c-14884173b867',
    '18E5EA9B-F815-4DF5-A889-FB9ABC48C596',
    2,
    'Evenly Spread Monthly',
    'Evenly Spread Monthly',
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
    'f69e9407-008a-460e-b1bb-cf7748529e0c',
    '18E5EA9B-F815-4DF5-A889-FB9ABC48C596',
    3,
    'Evenly Spread Quarterly',
    'Evenly Spread Quarterly',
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
    'e38f0740-b850-4ed2-9dab-b037c95ff618',
    '18E5EA9B-F815-4DF5-A889-FB9ABC48C596',
    4,
    'Evenly Spread Weekly',
    'Evenly Spread Weekly',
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
    '75430330-00fd-46d5-8e72-a45623a8ae6e',
    '18E5EA9B-F815-4DF5-A889-FB9ABC48C596',
    5,
    'LastDay',
    'LastDay',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 18E5EA9B-F815-4DF5-A889-FB9ABC48C596 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '18E5EA9B-F815-4DF5-A889-FB9ABC48C596';
/* SQL text to sync 3 entity field value row(s) for entity field ID 24969333-557A-407B-9F28-F9F7ADDEBD50 */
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
    '451613e2-edda-4429-bfce-f84ce64be2a9',
    '24969333-557A-407B-9F28-F9F7ADDEBD50',
    1,
    'RunAll',
    'RunAll',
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
    'f450f455-d387-4869-9ae3-a99b4d089766',
    '24969333-557A-407B-9F28-F9F7ADDEBD50',
    2,
    'RunOnce',
    'RunOnce',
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
    '76710f7b-0925-4d5f-94f2-150ef21818ef',
    '24969333-557A-407B-9F28-F9F7ADDEBD50',
    3,
    'Skip',
    'Skip',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 24969333-557A-407B-9F28-F9F7ADDEBD50 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '24969333-557A-407B-9F28-F9F7ADDEBD50';
/* SQL text to sync 1 entity field value row(s) for entity field ID 58345D95-711E-470F-BD28-1AA4AD8214D2 */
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
    '02a6a711-df63-43ee-b549-a66718f20d41',
    '58345D95-711E-470F-BD28-1AA4AD8214D2',
    8,
    'Record Digest',
    'Record Digest',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to sync 3 entity field value row(s) for entity field ID A903D68C-9520-47EA-9FEC-8C9BC48D94DE */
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
    '5a9b5e5c-ec13-4c5d-8825-466601e09ccd',
    'A903D68C-9520-47EA-9FEC-8C9BC48D94DE',
    1,
    'Cancel',
    'Cancel',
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
    '01f28029-cabf-46b0-9e32-3207463b25ee',
    'A903D68C-9520-47EA-9FEC-8C9BC48D94DE',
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
    '8beb5d92-a2c3-4dd3-b3aa-5c0f42050110',
    'A903D68C-9520-47EA-9FEC-8C9BC48D94DE',
    3,
    'Pause',
    'Pause',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID A903D68C-9520-47EA-9FEC-8C9BC48D94DE */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'A903D68C-9520-47EA-9FEC-8C9BC48D94DE';
/* SQL text to sync 2 entity field value row(s) for entity field ID A9F60927-6ABA-46A1-8FBF-391CBFBF8BAA */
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
    'f4e76fcb-4038-437e-9be4-e8644e2221ad',
    'A9F60927-6ABA-46A1-8FBF-391CBFBF8BAA',
    1,
    'InMemory',
    'InMemory',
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
    'ef1a3ad9-d26e-4a1f-9a89-65875f468aff',
    'A9F60927-6ABA-46A1-8FBF-391CBFBF8BAA',
    2,
    'Queue',
    'Queue',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID A9F60927-6ABA-46A1-8FBF-391CBFBF8BAA */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'A9F60927-6ABA-46A1-8FBF-391CBFBF8BAA';
/* SQL text to sync 3 entity field value row(s) for entity field ID FF84A6E8-620E-4AB1-844D-90D5F8A6BE40 */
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
    '882ecd8d-cbf1-4ff4-980b-a2299ffb46ac',
    'FF84A6E8-620E-4AB1-844D-90D5F8A6BE40',
    5,
    'Queue',
    'Queue',
    'Check',
    NOW(),
    NOW()
  );
UPDATE __mj."EntityFieldValue" SET "Sequence" = 6
WHERE
  "ID" = '77A7617B-B3E9-4330-911C-2959FB29DB18';
UPDATE __mj."EntityFieldValue" SET "Sequence" = 7
WHERE
  "ID" = '04C87753-BF1B-4AC9-B255-EEB39E204A45';
/* SQL text to sync 7 entity field value row(s) for entity field ID FF03928D-9FED-4F06-A605-A1FEF16A5E2A */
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
    'c0deea56-ee9d-423c-a42d-03976c4827d8',
    'FF03928D-9FED-4F06-A605-A1FEF16A5E2A',
    1,
    'Cancelled',
    'Cancelled',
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
    'aa0a6bb2-870a-48ef-bf4f-143f9af796f3',
    'FF03928D-9FED-4F06-A605-A1FEF16A5E2A',
    2,
    'Completed',
    'Completed',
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
    '21377d94-822e-4b01-b1c7-9a1c09fcd531',
    'FF03928D-9FED-4F06-A605-A1FEF16A5E2A',
    3,
    'Failed',
    'Failed',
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
    'f3dcd10f-6a7c-4c73-8a5f-121626f78bb6',
    'FF03928D-9FED-4F06-A605-A1FEF16A5E2A',
    4,
    'Leased',
    'Leased',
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
    '6f6f89ff-543c-4222-9e96-1c213cd31dd4',
    'FF03928D-9FED-4F06-A605-A1FEF16A5E2A',
    5,
    'Queued',
    'Queued',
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
    '4a0b87b7-6e73-4296-87fd-8429fea3bcfe',
    'FF03928D-9FED-4F06-A605-A1FEF16A5E2A',
    6,
    'Review Hold',
    'Review Hold',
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
    '40223e17-a79a-4c41-8b93-4f1e8f344af1',
    'FF03928D-9FED-4F06-A605-A1FEF16A5E2A',
    7,
    'Skipped Unchanged',
    'Skipped Unchanged',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID FF03928D-9FED-4F06-A605-A1FEF16A5E2A */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'FF03928D-9FED-4F06-A605-A1FEF16A5E2A';
/* SQL text to sync 5 entity field value row(s) for entity field ID 29617860-E42C-4132-BA4D-2E0173450ED3 */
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
    'd06ce77f-0b03-4099-b9c7-2cfbb5c50c2c',
    '29617860-E42C-4132-BA4D-2E0173450ED3',
    1,
    'Completed',
    'Completed',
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
    'ffdf7b23-c9ab-4710-a63d-d9b7e3a7fc5c',
    '29617860-E42C-4132-BA4D-2E0173450ED3',
    2,
    'Failed',
    'Failed',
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
    '1a563397-5316-46c9-b8a0-6f28a437410b',
    '29617860-E42C-4132-BA4D-2E0173450ED3',
    3,
    'Running',
    'Running',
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
    'be8a5cc4-acc8-4726-81ee-63d44f25e9bd',
    '29617860-E42C-4132-BA4D-2E0173450ED3',
    4,
    'Scheduled',
    'Scheduled',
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
    'fbad34b2-8e54-4cda-afcd-de9d557705d1',
    '29617860-E42C-4132-BA4D-2E0173450ED3',
    5,
    'Skipped',
    'Skipped',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 29617860-E42C-4132-BA4D-2E0173450ED3 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '29617860-E42C-4132-BA4D-2E0173450ED3';
/* SQL text to sync 3 entity field value row(s) for entity field ID 153E6A42-A479-4D73-8A74-357737380056 */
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
    '4efe03b8-affe-410e-8812-245199c7e2f6',
    '153E6A42-A479-4D73-8A74-357737380056',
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
    'd46c0197-c249-4c63-b4f1-87c7453b2932',
    '153E6A42-A479-4D73-8A74-357737380056',
    2,
    'Archived',
    'Archived',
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
    '030d874b-7c17-4243-9157-5e8e4c7e5748',
    '153E6A42-A479-4D73-8A74-357737380056',
    3,
    'Draft',
    'Draft',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 153E6A42-A479-4D73-8A74-357737380056 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '153E6A42-A479-4D73-8A74-357737380056';
/* SQL text to sync 5 entity field value row(s) for entity field ID DE41BABB-C3E0-4204-B304-6ED712BE015F */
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
    'd71a2aed-7ad1-41d3-b75b-3d8a62221bc9',
    'DE41BABB-C3E0-4204-B304-6ED712BE015F',
    1,
    'ForeignKey',
    'ForeignKey',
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
    '4a3f8d0b-0849-46e0-9629-6b5cd9958c9d',
    'DE41BABB-C3E0-4204-B304-6ED712BE015F',
    2,
    'Graph',
    'Graph',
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
    'd7ac248f-9b9e-4f73-8665-97f8b5362895',
    'DE41BABB-C3E0-4204-B304-6ED712BE015F',
    3,
    'Plugin',
    'Plugin',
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
    '42ae8b56-5d52-418f-bebb-d078778cc048',
    'DE41BABB-C3E0-4204-B304-6ED712BE015F',
    4,
    'Semantic',
    'Semantic',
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
    '0839b029-33f8-425e-a408-6013e0a27da7',
    'DE41BABB-C3E0-4204-B304-6ED712BE015F',
    5,
    'Web',
    'Web',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID DE41BABB-C3E0-4204-B304-6ED712BE015F */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'DE41BABB-C3E0-4204-B304-6ED712BE015F';
/* SQL text to sync 5 entity field value row(s) for entity field ID 5F854612-99F5-4BE9-93AD-EE722357745F */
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
    '810293cb-3f8a-4869-88fa-c367542a615d',
    '5F854612-99F5-4BE9-93AD-EE722357745F',
    1,
    'External',
    'External',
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
    'c3b1b1f3-41bb-487c-982f-9f94e3dfb1af',
    '5F854612-99F5-4BE9-93AD-EE722357745F',
    2,
    'First Person',
    'First Person',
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
    '97d1accb-0c7c-4e79-8bc2-0db92c8b705f',
    '5F854612-99F5-4BE9-93AD-EE722357745F',
    3,
    'High',
    'High',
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
    'a899a682-74c4-4728-ab5c-fbe1cca188d5',
    '5F854612-99F5-4BE9-93AD-EE722357745F',
    4,
    'Low',
    'Low',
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
    '9c3ee91f-3a4b-4382-9698-ef994214ae34',
    '5F854612-99F5-4BE9-93AD-EE722357745F',
    5,
    'Medium',
    'Medium',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 5F854612-99F5-4BE9-93AD-EE722357745F */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '5F854612-99F5-4BE9-93AD-EE722357745F';
/* SQL text to sync 9 entity field value row(s) for entity field ID 73328F8F-3CBD-4CDC-B44B-4450423A4D05 */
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
    '9e56f276-cfb1-4ae2-93b0-c625828319f4',
    '73328F8F-3CBD-4CDC-B44B-4450423A4D05',
    1,
    'App',
    'App',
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
    '5c95530a-74b2-4078-a75f-d7546b71a3db',
    '73328F8F-3CBD-4CDC-B44B-4450423A4D05',
    2,
    'Consent',
    'Consent',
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
    '8a124cf0-0b04-4793-b080-11d0b379183e',
    '73328F8F-3CBD-4CDC-B44B-4450423A4D05',
    3,
    'Entity',
    'Entity',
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
    '202dfd08-9cc2-4ae4-8624-e28acb3fd0f5',
    '73328F8F-3CBD-4CDC-B44B-4450423A4D05',
    4,
    'Global',
    'Global',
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
    '5d6d160a-4a7c-416a-993c-d56be4c35e65',
    '73328F8F-3CBD-4CDC-B44B-4450423A4D05',
    5,
    'License',
    'License',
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
    'a57bd1ef-44ea-46bd-968b-ffa45617e9bc',
    '73328F8F-3CBD-4CDC-B44B-4450423A4D05',
    6,
    'Purpose',
    'Purpose',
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
    '8cad97ed-96db-4e1a-a345-6bdddcb12104',
    '73328F8F-3CBD-4CDC-B44B-4450423A4D05',
    7,
    'Role',
    'Role',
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
    'c0193063-73c0-4058-933a-ee02b165fcec',
    '73328F8F-3CBD-4CDC-B44B-4450423A4D05',
    8,
    'Source',
    'Source',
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
    '70f7019a-374f-4989-a2e9-16136c985d1a',
    '73328F8F-3CBD-4CDC-B44B-4450423A4D05',
    9,
    'Subject',
    'Subject',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 73328F8F-3CBD-4CDC-B44B-4450423A4D05 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '73328F8F-3CBD-4CDC-B44B-4450423A4D05';
/* SQL text to sync 3 entity field value row(s) for entity field ID C2B343D7-AD3E-477C-90D4-849EAAAFEDA2 */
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
    'd59ba64b-46e0-4be6-9cc5-e3f656ed60de',
    'C2B343D7-AD3E-477C-90D4-849EAAAFEDA2',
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
    'aa959387-e480-4fb0-9302-14323e90b20b',
    'C2B343D7-AD3E-477C-90D4-849EAAAFEDA2',
    2,
    'Archived',
    'Archived',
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
    '6d23f84b-d9bd-4365-adb8-3b936176e395',
    'C2B343D7-AD3E-477C-90D4-849EAAAFEDA2',
    3,
    'Revoked',
    'Revoked',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID C2B343D7-AD3E-477C-90D4-849EAAAFEDA2 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'C2B343D7-AD3E-477C-90D4-849EAAAFEDA2';
/* SQL text to sync 10 entity field value row(s) for entity field ID 0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A */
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
    'ad11a2f7-3535-4b01-b956-75ec2dd18957',
    '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A',
    1,
    'Cancelled',
    'Cancelled',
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
    '629d04a1-d8f1-4d42-ad71-789f0431301f',
    '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A',
    2,
    'Collecting',
    'Collecting',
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
    'c5bb404a-473d-4c1c-be77-106657c00e7b',
    '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A',
    3,
    'Failed',
    'Failed',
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
    'd41d33c4-7c5b-494a-bfd5-cca9aa4b3595',
    '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A',
    4,
    'Identity Review',
    'Identity Review',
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
    '755d29e2-a599-4325-a6bb-1f30fba7f9a8',
    '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A',
    5,
    'Limited',
    'Limited',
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
    '13af1a1d-c32d-4f56-9abe-3e4a996c3e55',
    '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A',
    6,
    'Queued',
    'Queued',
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
    '287a7498-f381-4b40-9724-f04da913ae66',
    '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A',
    7,
    'Ready',
    'Ready',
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
    '27dfe9f2-f0af-4e01-95e3-4ff295fdda11',
    '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A',
    8,
    'Revoked',
    'Revoked',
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
    'fdfb5070-0d70-4c2f-babf-227d7ddea60d',
    '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A',
    9,
    'Unchanged',
    'Unchanged',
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
    '8ece7013-15db-4a74-9672-35fd55e5a1ea',
    '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A',
    10,
    'Writing',
    'Writing',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '0D63FF0D-7290-42CE-9C0F-1A0EAE09BC9A';
/* SQL text to sync 5 entity field value row(s) for entity field ID 6FB87BA3-D1D5-410F-8556-714D50891A16 */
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
    '1c5148ea-269b-4cfe-8b02-92b6b4f3bd4d',
    '6FB87BA3-D1D5-410F-8556-714D50891A16',
    1,
    'Cost Cap',
    'Cost Cap',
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
    'a29050c8-9697-497b-88bc-57168dfb5356',
    '6FB87BA3-D1D5-410F-8556-714D50891A16',
    2,
    'Depth Limit',
    'Depth Limit',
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
    '4ce34257-0c00-47ec-8e2e-833db3f71528',
    '6FB87BA3-D1D5-410F-8556-714D50891A16',
    3,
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
    'f4c47ac1-21a3-416e-bc98-b985419d5a71',
    '6FB87BA3-D1D5-410F-8556-714D50891A16',
    4,
    'Record Limit',
    'Record Limit',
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
    '0ff77690-2ca7-4406-8ae4-07eb2e027d2c',
    '6FB87BA3-D1D5-410F-8556-714D50891A16',
    5,
    'Time Limit',
    'Time Limit',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 6FB87BA3-D1D5-410F-8556-714D50891A16 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '6FB87BA3-D1D5-410F-8556-714D50891A16';
/* SQL text to sync 5 entity field value row(s) for entity field ID A5657EC4-6A0D-49BD-AE61-27AFA37F7408 */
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
    'f7608482-442e-49ac-9546-6b4a93855068',
    'A5657EC4-6A0D-49BD-AE61-27AFA37F7408',
    1,
    'ForeignKey',
    'ForeignKey',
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
    'c451e82d-0c3c-4f04-8ee3-b82415660483',
    'A5657EC4-6A0D-49BD-AE61-27AFA37F7408',
    2,
    'Graph',
    'Graph',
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
    '2670132e-6798-44bf-b848-452390a41346',
    'A5657EC4-6A0D-49BD-AE61-27AFA37F7408',
    3,
    'Plugin',
    'Plugin',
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
    'dd26a401-3860-48ea-9267-da4a6cbc5e3a',
    'A5657EC4-6A0D-49BD-AE61-27AFA37F7408',
    4,
    'Semantic',
    'Semantic',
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
    '6cfa70f6-3f78-4b98-b530-ecf71d4d20ba',
    'A5657EC4-6A0D-49BD-AE61-27AFA37F7408',
    5,
    'Web',
    'Web',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID A5657EC4-6A0D-49BD-AE61-27AFA37F7408 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'A5657EC4-6A0D-49BD-AE61-27AFA37F7408';
/* SQL text to sync 5 entity field value row(s) for entity field ID F25923BF-34E4-4375-ADEB-2E4043261C14 */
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
    '2a425c17-2fab-466d-b2c1-e8f10caca229',
    'F25923BF-34E4-4375-ADEB-2E4043261C14',
    1,
    'Confirmed',
    'Confirmed',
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
    '67b6490a-0f9c-4d94-ba3f-6dcc068e7a1a',
    'F25923BF-34E4-4375-ADEB-2E4043261C14',
    2,
    'Held',
    'Held',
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
    '820edf13-e1a2-43d4-92c6-8236a2bf2eec',
    'F25923BF-34E4-4375-ADEB-2E4043261C14',
    3,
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
    '944de799-b055-41a8-ad2c-4fa040daa973',
    'F25923BF-34E4-4375-ADEB-2E4043261C14',
    4,
    'Rejected',
    'Rejected',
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
    '87ec5236-c382-45d8-85dd-66fa93f1898f',
    'F25923BF-34E4-4375-ADEB-2E4043261C14',
    5,
    'User Confirmed',
    'User Confirmed',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID F25923BF-34E4-4375-ADEB-2E4043261C14 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'F25923BF-34E4-4375-ADEB-2E4043261C14';
/* SQL text to sync 5 entity field value row(s) for entity field ID 3E576408-C73A-489A-8316-AA55F0D6ED92 */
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
    'fbc94f53-30cb-4303-bc4d-9f14cce053dc',
    '3E576408-C73A-489A-8316-AA55F0D6ED92',
    1,
    'External',
    'External',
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
    '03d415b5-4be8-4955-b355-bcc350cbe81c',
    '3E576408-C73A-489A-8316-AA55F0D6ED92',
    2,
    'First Person',
    'First Person',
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
    'a36957d1-f35f-4a9f-ba89-876cc705f984',
    '3E576408-C73A-489A-8316-AA55F0D6ED92',
    3,
    'High',
    'High',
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
    'b6f5957c-a92b-41bf-9f74-76ce266ba6f8',
    '3E576408-C73A-489A-8316-AA55F0D6ED92',
    4,
    'Low',
    'Low',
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
    '015c2eaa-d8f9-4947-9cea-b5d57353a068',
    '3E576408-C73A-489A-8316-AA55F0D6ED92',
    5,
    'Medium',
    'Medium',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 3E576408-C73A-489A-8316-AA55F0D6ED92 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '3E576408-C73A-489A-8316-AA55F0D6ED92';
/* SQL text to sync 5 entity field value row(s) for entity field ID 1B459A50-E173-4B64-8EE3-CAB182970217 */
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
    'e4148c4d-6145-497f-9cd9-c42d1dd49e3a',
    '1B459A50-E173-4B64-8EE3-CAB182970217',
    1,
    'Cancelled',
    'Cancelled',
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
    'd4d96f67-c4b4-4b38-a60a-a8603a9b0eee',
    '1B459A50-E173-4B64-8EE3-CAB182970217',
    2,
    'Completed',
    'Completed',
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
    '3a0d56c0-d020-4bee-90d1-e964fe69f620',
    '1B459A50-E173-4B64-8EE3-CAB182970217',
    3,
    'Failed',
    'Failed',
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
    '29e02276-4c8f-46e8-8927-b64edd09c3ec',
    '1B459A50-E173-4B64-8EE3-CAB182970217',
    4,
    'Joined',
    'Joined',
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
    '0d2dbf4e-ee27-4774-893c-eb22c19829e3',
    '1B459A50-E173-4B64-8EE3-CAB182970217',
    5,
    'Pending',
    'Pending',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 1B459A50-E173-4B64-8EE3-CAB182970217 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '1B459A50-E173-4B64-8EE3-CAB182970217';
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
/* Create Entity Relationship: MJ: AI Agent Runs -> MJ: Record Digests (One To Many via AgentRunID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '9abe465e-8cdd-4480-9df5-2a9976b6a265' OR ("EntityID" = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND "RelatedEntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "RelatedEntityJoinField" = 'AgentRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9abe465e-8cdd-4480-9df5-2a9976b6a265', '5190AF93-4C39-4429-BDAA-0AEB492A0256', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'AgentRunID', 'One To Many', TRUE, TRUE, 26, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'e40d0fa2-4398-4c9f-bd42-c20c28873e79' OR ("EntityID" = 'F4D03836-2513-4E94-9BA4-0CD3D968B849' AND "RelatedEntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "RelatedEntityJoinField" = 'WorkQueueTopicID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e40d0fa2-4398-4c9f-bd42-c20c28873e79', 'F4D03836-2513-4E94-9BA4-0CD3D968B849', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', 'WorkQueueTopicID', 'One To Many', TRUE, TRUE, 4, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '9a9571c1-e77c-41d8-a4fa-e0f9b0d35ae7' OR ("EntityID" = 'F75584C0-1BB2-4645-AA4C-24D35B43D45A' AND "RelatedEntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "RelatedEntityJoinField" = 'WorkQueueSubscriptionID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9a9571c1-e77c-41d8-a4fa-e0f9b0d35ae7', 'F75584C0-1BB2-4645-AA4C-24D35B43D45A', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', 'WorkQueueSubscriptionID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '11e8f21a-248f-49f3-9e8b-51d631e9546e' OR ("EntityID" = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND "RelatedEntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "RelatedEntityJoinField" = 'AgentID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('11e8f21a-248f-49f3-9e8b-51d631e9546e', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'AgentID', 'One To Many', TRUE, TRUE, 55, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '7d92facd-b97a-4f5e-9e4a-0058347dd696' OR ("EntityID" = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND "RelatedEntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "RelatedEntityJoinField" = 'PromptID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7d92facd-b97a-4f5e-9e4a-0058347dd696', '73AD0238-8B56-EF11-991A-6045BDEBA539', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'PromptID', 'One To Many', TRUE, TRUE, 32, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '2edce28a-dbde-4a81-be57-bf16a6cb80e3' OR ("EntityID" = 'DA238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "RelatedEntityJoinField" = 'ReaderRoleID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2edce28a-dbde-4a81-be57-bf16a6cb80e3', 'DA238F34-2837-EF11-86D4-6045BDEE16E6', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'ReaderRoleID', 'One To Many', TRUE, TRUE, 25, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ae45825c-c4d9-4ab0-afe1-ff13c33376b9' OR ("EntityID" = 'DA238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "RelatedEntityJoinField" = 'BuilderRoleID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ae45825c-c4d9-4ab0-afe1-ff13c33376b9', 'DA238F34-2837-EF11-86D4-6045BDEE16E6', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'BuilderRoleID', 'One To Many', TRUE, TRUE, 26, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'd183c62b-4ebe-41b6-8db6-a859cd3e6d0e' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "RelatedEntityJoinField" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d183c62b-4ebe-41b6-8db6-a859cd3e6d0e', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '91ED37AF-1573-4054-9BD8-0F04538CF92E', 'SourceEntityID', 'One To Many', TRUE, TRUE, 139, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'c6750856-5497-4a57-9980-0309126921e7' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "RelatedEntityJoinField" = 'EntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c6750856-5497-4a57-9980-0309126921e7', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'EntityID', 'One To Many', TRUE, TRUE, 140, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '19f6d7a6-f840-453c-a40f-4ed644790295' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "RelatedEntityJoinField" = 'EntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('19f6d7a6-f840-453c-a40f-4ed644790295', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'EntityID', 'One To Many', TRUE, TRUE, 141, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '085f487f-7788-44a7-9071-c55409ea2894' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "RelatedEntityJoinField" = 'EntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('085f487f-7788-44a7-9071-c55409ea2894', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '4D0841B0-3387-421C-B236-ABA07CF71474', 'EntityID', 'One To Many', TRUE, TRUE, 142, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'd95dfbbc-3122-4381-901f-835ecc1b61eb' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "RelatedEntityJoinField" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d95dfbbc-3122-4381-901f-835ecc1b61eb', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479', 'SourceEntityID', 'One To Many', TRUE, TRUE, 143, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'f25d16c8-031d-4240-999f-0d9b2bc236eb' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "RelatedEntityJoinField" = 'EntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f25d16c8-031d-4240-999f-0d9b2bc236eb', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'EntityID', 'One To Many', TRUE, TRUE, 144, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '9683bbb7-a94d-4871-825a-5fc3538f583b' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "RelatedEntityJoinField" = 'RunAsUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9683bbb7-a94d-4871-825a-5fc3538f583b', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'RunAsUserID', 'One To Many', TRUE, TRUE, 192, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '7d469430-1394-461e-b891-eb51a6841a3a' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "RelatedEntityJoinField" = 'RequestedByUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7d469430-1394-461e-b891-eb51a6841a3a', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'RequestedByUserID', 'One To Many', TRUE, TRUE, 193, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '50a786c0-4747-4fc9-9c47-6c64824e63ed' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "RelatedEntityJoinField" = 'BuiltAsUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('50a786c0-4747-4fc9-9c47-6c64824e63ed', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'BuiltAsUserID', 'One To Many', TRUE, TRUE, 194, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '30fd8d42-446f-4c6d-ba86-753e7b7c035d' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "RelatedEntityJoinField" = 'RequestedByUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('30fd8d42-446f-4c6d-ba86-753e7b7c035d', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', 'RequestedByUserID', 'One To Many', TRUE, TRUE, 195, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '0a417434-de14-4a2a-86d0-06f1463a0885' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '07E4C260-3592-4E14-9293-D0D22BF22620' AND "RelatedEntityJoinField" = 'AdvancedByUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0a417434-de14-4a2a-86d0-06f1463a0885', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '07E4C260-3592-4E14-9293-D0D22BF22620', 'AdvancedByUserID', 'One To Many', TRUE, TRUE, 196, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'c8d861b0-00f3-4d55-ab00-d7b4853f4d63' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "RelatedEntityJoinField" = 'RunAsUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c8d861b0-00f3-4d55-ab00-d7b4853f4d63', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', 'RunAsUserID', 'One To Many', TRUE, TRUE, 197, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '98aed597-0fbe-43ee-ab8f-c53af36a248c' OR ("EntityID" = 'F48D2341-8667-40BB-BCA8-87D7F80E16CD' AND "RelatedEntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "RelatedEntityJoinField" = 'ArtifactID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('98aed597-0fbe-43ee-ab8f-c53af36a248c', 'F48D2341-8667-40BB-BCA8-87D7F80E16CD', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'ArtifactID', 'One To Many', TRUE, TRUE, 8, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '1d14c952-58e5-4c52-95f0-0360fc60a746' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "RelatedEntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "RelatedEntityJoinField" = 'RecordDigestTypeID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1d14c952-58e5-4c52-95f0-0360fc60a746', 'D734F874-B381-47FA-9F8C-8F350F67F303', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'RecordDigestTypeID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '88d6de9c-a69e-4048-a4f7-a7bfe5973a3a' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "RelatedEntityID" = 'BAFAD614-B8FF-41B9-BBBD-CD819D204479' AND "RelatedEntityJoinField" = 'RecordDigestTypeID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('88d6de9c-a69e-4048-a4f7-a7bfe5973a3a', 'D734F874-B381-47FA-9F8C-8F350F67F303', 'BAFAD614-B8FF-41B9-BBBD-CD819D204479', 'RecordDigestTypeID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '8c3ac685-833f-4b39-99c6-c6d1f347ad0e' OR ("EntityID" = 'D734F874-B381-47FA-9F8C-8F350F67F303' AND "RelatedEntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "RelatedEntityJoinField" = 'RecordDigestTypeID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8c3ac685-833f-4b39-99c6-c6d1f347ad0e', 'D734F874-B381-47FA-9F8C-8F350F67F303', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'RecordDigestTypeID', 'One To Many', TRUE, TRUE, 3, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '0e0d022a-9d1d-45e7-82b9-a3a14f4b54d8' OR ("EntityID" = 'E70CB104-6DDB-4590-938B-988D5ECCBA80' AND "RelatedEntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "RelatedEntityJoinField" = 'RecordArtifactID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0e0d022a-9d1d-45e7-82b9-a3a14f4b54d8', 'E70CB104-6DDB-4590-938B-988D5ECCBA80', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'RecordArtifactID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '8449130e-f360-4cd5-b693-5b77ffa4361a' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "RelatedEntityID" = '91ED37AF-1573-4054-9BD8-0F04538CF92E' AND "RelatedEntityJoinField" = 'RecordDigestID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8449130e-f360-4cd5-b693-5b77ffa4361a', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', '91ED37AF-1573-4054-9BD8-0F04538CF92E', 'RecordDigestID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'bc926d6e-ef62-4e7b-9292-5f9c20cbbba7' OR ("EntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "RelatedEntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "RelatedEntityJoinField" = 'RecordDigestID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bc926d6e-ef62-4e7b-9292-5f9c20cbbba7', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', 'RecordDigestID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '2a567e82-ac98-4f78-a8c5-1f9e49011dff' OR ("EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND "RelatedEntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "RelatedEntityJoinField" = 'ProcessRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2a567e82-ac98-4f78-a8c5-1f9e49011dff', '9989A9A4-5546-4552-A765-B27EE399BFEA', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', 'ProcessRunID', 'One To Many', TRUE, TRUE, 6, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '269b0501-f1b4-4723-8f97-2c76344b317f' OR ("EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND "RelatedEntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "RelatedEntityJoinField" = 'ProcessRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('269b0501-f1b4-4723-8f97-2c76344b317f', '9989A9A4-5546-4552-A765-B27EE399BFEA', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'ProcessRunID', 'One To Many', TRUE, TRUE, 7, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '7c317633-5a69-4470-8253-dc619b318132' OR ("EntityID" = '9989A9A4-5546-4552-A765-B27EE399BFEA' AND "RelatedEntityID" = '4D0841B0-3387-421C-B236-ABA07CF71474' AND "RelatedEntityJoinField" = 'ProcessRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7c317633-5a69-4470-8253-dc619b318132', '9989A9A4-5546-4552-A765-B27EE399BFEA', '4D0841B0-3387-421C-B236-ABA07CF71474', 'ProcessRunID', 'One To Many', TRUE, TRUE, 8, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '2c996730-6c3f-4f37-8930-5b948a22caa8' OR ("EntityID" = 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01' AND "RelatedEntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "RelatedEntityJoinField" = 'ArtifactVersionID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2c996730-6c3f-4f37-8930-5b948a22caa8', 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'ArtifactVersionID', 'One To Many', TRUE, TRUE, 11, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '617ec422-a326-426e-a05e-fadaf0e32461' OR ("EntityID" = 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01' AND "RelatedEntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "RelatedEntityJoinField" = 'LatestArtifactVersionID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('617ec422-a326-426e-a05e-fadaf0e32461', 'AEB408D2-162A-49AE-9DC2-DBE9A21A3C01', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', 'LatestArtifactVersionID', 'One To Many', TRUE, TRUE, 12, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '5fc6975c-22cd-4bd9-9265-e64f2784935d' OR ("EntityID" = 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB' AND "RelatedEntityID" = '03EB8D5C-CCF8-4D63-9E6B-754225DDE817' AND "RelatedEntityJoinField" = 'RecordProcessID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5fc6975c-22cd-4bd9-9265-e64f2784935d', 'BDE34DF9-7B59-4921-9B80-E94BC013A5BB', '03EB8D5C-CCF8-4D63-9E6B-754225DDE817', 'RecordProcessID', 'One To Many', TRUE, TRUE, 7, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'd0c9dcb0-9a03-4755-a87d-7c0da86c1d37' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "RelatedEntityID" = '09D47AB2-D5DE-4DB5-83B4-A89497635A85' AND "RelatedEntityJoinField" = 'DocumentID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d0c9dcb0-9a03-4755-a87d-7c0da86c1d37', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', '09D47AB2-D5DE-4DB5-83B4-A89497635A85', 'DocumentID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '504f4f38-31a4-4674-84c9-1474706ab07b' OR ("EntityID" = '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB' AND "RelatedEntityID" = '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090' AND "RelatedEntityJoinField" = 'DocumentID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('504f4f38-31a4-4674-84c9-1474706ab07b', '8AD0CEA3-EED4-46C6-804B-F0371C36FEDB', '4E898B67-6DB6-4F44-A4DC-B77C5D3FD090', 'DocumentID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Actions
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
          AND t.relname = 'AIAction'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultModelID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_ai_action_default_model_id"
            ON "__mj"."AIAction" ("DefaultModelID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Actions
-- Item: vwAIActions
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: AI Actions
-----               SCHEMA:      __mj
-----               BASE TABLE:  AIAction
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAIActions"
AS
SELECT
    a.*,
    MJAIModel_DefaultModelID."Name" AS "DefaultModel"
FROM
    "__mj"."AIAction" AS a
LEFT OUTER JOIN
    "__mj"."AIModel" AS MJAIModel_DefaultModelID
  ON
    "a"."DefaultModelID" = MJAIModel_DefaultModelID."ID"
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
    AND c.relname = 'vwAIActions'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIActions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIActions'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIActions');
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
        AND tc.relname = 'vwAIActions'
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
                           AND tc.relname = 'vwAIActions'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAIActions', v_target_owner_name) AS label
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
      '__mj', 'vwAIActions', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAIActions" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAIActions', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAIActions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAIActions'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAIActions');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAIActions" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIActions" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIActions" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAIActions" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIActions" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIActions" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAIActions" TO "cdp_UI"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AIAction" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAIActions'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIAction" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIAction" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AIAction" TO "cdp_UI"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Actions
-- Item: spCreateAIAction
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AIAction
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAIAction'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAIAction"(
    p_id UUID DEFAULT NULL,
    p_name varchar(50) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_defaultprompt_clear boolean DEFAULT false,
    p_defaultprompt TEXT DEFAULT NULL,
    p_defaultmodelid_clear boolean DEFAULT false,
    p_defaultmodelid UUID DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIActions" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AIAction"
        (
            "ID",
            "Name",
                "Description",
                "DefaultPrompt",
                "DefaultModelID",
                "IsActive"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                CASE WHEN p_defaultprompt_clear = true THEN NULL ELSE COALESCE(p_defaultprompt, NULL) END,
                CASE WHEN p_defaultmodelid_clear = true THEN NULL ELSE COALESCE(p_defaultmodelid, NULL) END,
                COALESCE(p_isactive, TRUE)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAIActions"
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
          AND p.proname = 'spCreateAIAction'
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
REVOKE INSERT ON TABLE "__mj"."AIAction" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AIAction" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AIAction" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAIAction" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AIAction" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAction" TO "cdp_Developer"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Actions
-- Item: spUpdateAIAction
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AIAction
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAIAction'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAIAction"(
    p_id UUID,
    p_name varchar(50) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_defaultprompt_clear boolean DEFAULT false,
    p_defaultprompt TEXT DEFAULT NULL,
    p_defaultmodelid_clear boolean DEFAULT false,
    p_defaultmodelid UUID DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwAIActions" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AIAction"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "DefaultPrompt" = CASE WHEN p_defaultprompt_clear = true THEN NULL ELSE COALESCE(p_defaultprompt, "DefaultPrompt") END,
        "DefaultModelID" = CASE WHEN p_defaultmodelid_clear = true THEN NULL ELSE COALESCE(p_defaultmodelid, "DefaultModelID") END,
        "IsActive" = COALESCE(p_isactive, "IsActive"),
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
    SELECT * FROM "__mj"."vwAIActions"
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
          AND p.proname = 'spUpdateAIAction'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AIAction" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AIAction" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIAction" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIAction" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "DefaultPrompt", "DefaultModelID", "IsActive") ON TABLE "__mj"."AIAction" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAIAction" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AIAction" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "DefaultPrompt", "DefaultModelID", "IsActive") ON TABLE "__mj"."AIAction" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AIAction table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_ai_action"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_ai_action" ON "__mj"."AIAction";

CREATE TRIGGER "trg_update_ai_action"
BEFORE UPDATE ON "__mj"."AIAction"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_ai_action"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: AI Actions
-- Item: spDeleteAIAction
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AIAction
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAIAction'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAIAction"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AIAction"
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
          AND p.proname = 'spDeleteAIAction'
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
REVOKE DELETE ON TABLE "__mj"."AIAction" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIAction" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AIAction" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAIAction" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AIAction" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AIAction" TO "cdp_Developer"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Run Details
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
          AND t.relname = 'ProcessRunDetail'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ProcessRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_run_detail_process_run_id"
            ON "__mj"."ProcessRunDetail" ("ProcessRunID");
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
          AND t.relname = 'ProcessRunDetail'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_run_detail_entity_id"
            ON "__mj"."ProcessRunDetail" ("EntityID");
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
          AND t.relname = 'ProcessRunDetail'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_run_detail_record_id"
            ON "__mj"."ProcessRunDetail" ("RecordID");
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
          AND t.relname = 'ProcessRunDetail'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ActionExecutionLogID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_run_detail_action_execution_log_id"
            ON "__mj"."ProcessRunDetail" ("ActionExecutionLogID");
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
          AND t.relname = 'ProcessRunDetail'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AIAgentRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_run_detail_ai_agent_run_id"
            ON "__mj"."ProcessRunDetail" ("AIAgentRunID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Run Details
-- Item: vwProcessRunDetails
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Process Run Details
-----               SCHEMA:      __mj
-----               BASE TABLE:  ProcessRunDetail
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwProcessRunDetails"
AS
SELECT
    p.*,
    MJEntity_EntityID."Name" AS "Entity",
    MJActionExecutionLog_ActionExecutionLogID."Action" AS "ActionExecutionLog",
    MJAIAgentRun_AIAgentRunID."RunName" AS "AIAgentRun"
FROM
    "__mj"."ProcessRunDetail" AS p
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "p"."EntityID" = MJEntity_EntityID."ID"
LEFT OUTER JOIN
    "__mj"."vwActionExecutionLogs" AS MJActionExecutionLog_ActionExecutionLogID
  ON
    "p"."ActionExecutionLogID" = MJActionExecutionLog_ActionExecutionLogID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgentRun" AS MJAIAgentRun_AIAgentRunID
  ON
    "p"."AIAgentRunID" = MJAIAgentRun_AIAgentRunID."ID"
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
    AND c.relname = 'vwProcessRunDetails'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwProcessRunDetails', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwProcessRunDetails'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwProcessRunDetails');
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
        AND tc.relname = 'vwProcessRunDetails'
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
                           AND tc.relname = 'vwProcessRunDetails'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwProcessRunDetails', v_target_owner_name) AS label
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
      '__mj', 'vwProcessRunDetails', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwProcessRunDetails" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwProcessRunDetails', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwProcessRunDetails', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwProcessRunDetails'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwProcessRunDetails');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwProcessRunDetails" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessRunDetails" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessRunDetails" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessRunDetails" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessRunDetails" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessRunDetails" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessRunDetails" TO "cdp_UI"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."ProcessRunDetail" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwProcessRunDetails'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessRunDetail" TO "cdp_UI"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Run Details
-- Item: spCreateProcessRunDetail
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR ProcessRunDetail
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateProcessRunDetail'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateProcessRunDetail"(
    p_id UUID DEFAULT NULL,
    p_processrunid UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_recordid varchar(450) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL,
    p_durationms_clear boolean DEFAULT false,
    p_durationms int DEFAULT NULL,
    p_attemptcount int DEFAULT NULL,
    p_resultpayload_clear boolean DEFAULT false,
    p_resultpayload TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL,
    p_actionexecutionlogid_clear boolean DEFAULT false,
    p_actionexecutionlogid UUID DEFAULT NULL,
    p_aiagentrunid_clear boolean DEFAULT false,
    p_aiagentrunid UUID DEFAULT NULL,
    p_warnings_clear boolean DEFAULT false,
    p_warnings TEXT DEFAULT NULL
) RETURNS TABLE("ID" UUID, "__mj_CreatedAt" TIMESTAMPTZ, "__mj_UpdatedAt" TIMESTAMPTZ) AS $$
#variable_conflict use_column
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."ProcessRunDetail"
        (
            "ID",
            "ProcessRunID",
                "EntityID",
                "RecordID",
                "Status",
                "StartedAt",
                "CompletedAt",
                "DurationMs",
                "AttemptCount",
                "ResultPayload",
                "ErrorMessage",
                "ActionExecutionLogID",
                "AIAgentRunID",
                "Warnings"
        )
    VALUES
        (
            v_new_id,
            p_processrunid,
                p_entityid,
                p_recordid,
                COALESCE(p_status, 'Pending'),
                CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, NULL) END,
                CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, NULL) END,
                CASE WHEN p_durationms_clear = true THEN NULL ELSE COALESCE(p_durationms, NULL) END,
                COALESCE(p_attemptcount, 0),
                CASE WHEN p_resultpayload_clear = true THEN NULL ELSE COALESCE(p_resultpayload, NULL) END,
                CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, NULL) END,
                CASE WHEN p_actionexecutionlogid_clear = true THEN NULL ELSE COALESCE(p_actionexecutionlogid, NULL) END,
                CASE WHEN p_aiagentrunid_clear = true THEN NULL ELSE COALESCE(p_aiagentrunid, NULL) END,
                CASE WHEN p_warnings_clear = true THEN NULL ELSE COALESCE(p_warnings, NULL) END
        )
    ;

    RETURN QUERY
    SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM "__mj"."ProcessRunDetail"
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
          AND p.proname = 'spCreateProcessRunDetail'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."ProcessRunDetail" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."ProcessRunDetail" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateProcessRunDetail" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt") ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateProcessRunDetail" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt") ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Run Details
-- Item: spUpdateProcessRunDetail
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR ProcessRunDetail
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateProcessRunDetail'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateProcessRunDetail"(
    p_id UUID,
    p_processrunid UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_recordid varchar(450) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL,
    p_durationms_clear boolean DEFAULT false,
    p_durationms int DEFAULT NULL,
    p_attemptcount int DEFAULT NULL,
    p_resultpayload_clear boolean DEFAULT false,
    p_resultpayload TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL,
    p_actionexecutionlogid_clear boolean DEFAULT false,
    p_actionexecutionlogid UUID DEFAULT NULL,
    p_aiagentrunid_clear boolean DEFAULT false,
    p_aiagentrunid UUID DEFAULT NULL,
    p_warnings_clear boolean DEFAULT false,
    p_warnings TEXT DEFAULT NULL
) RETURNS TABLE("ID" UUID, "__mj_CreatedAt" TIMESTAMPTZ, "__mj_UpdatedAt" TIMESTAMPTZ) AS $$
#variable_conflict use_column
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."ProcessRunDetail"
    SET
        "ProcessRunID" = COALESCE(p_processrunid, "ProcessRunID"),
        "EntityID" = COALESCE(p_entityid, "EntityID"),
        "RecordID" = COALESCE(p_recordid, "RecordID"),
        "Status" = COALESCE(p_status, "Status"),
        "StartedAt" = CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, "StartedAt") END,
        "CompletedAt" = CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, "CompletedAt") END,
        "DurationMs" = CASE WHEN p_durationms_clear = true THEN NULL ELSE COALESCE(p_durationms, "DurationMs") END,
        "AttemptCount" = COALESCE(p_attemptcount, "AttemptCount"),
        "ResultPayload" = CASE WHEN p_resultpayload_clear = true THEN NULL ELSE COALESCE(p_resultpayload, "ResultPayload") END,
        "ErrorMessage" = CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, "ErrorMessage") END,
        "ActionExecutionLogID" = CASE WHEN p_actionexecutionlogid_clear = true THEN NULL ELSE COALESCE(p_actionexecutionlogid, "ActionExecutionLogID") END,
        "AIAgentRunID" = CASE WHEN p_aiagentrunid_clear = true THEN NULL ELSE COALESCE(p_aiagentrunid, "AIAgentRunID") END,
        "Warnings" = CASE WHEN p_warnings_clear = true THEN NULL ELSE COALESCE(p_warnings, "Warnings") END,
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
    SELECT "ID", "__mj_CreatedAt", "__mj_UpdatedAt" FROM "__mj"."ProcessRunDetail"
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
          AND p.proname = 'spUpdateProcessRunDetail'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."ProcessRunDetail" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."ProcessRunDetail" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateProcessRunDetail" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt", "ProcessRunID", "EntityID", "RecordID", "Status", "StartedAt", "CompletedAt", "DurationMs", "AttemptCount", "ResultPayload", "ErrorMessage", "ActionExecutionLogID", "AIAgentRunID", "Warnings") ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateProcessRunDetail" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "__mj_CreatedAt", "__mj_UpdatedAt", "ProcessRunID", "EntityID", "RecordID", "Status", "StartedAt", "CompletedAt", "DurationMs", "AttemptCount", "ResultPayload", "ErrorMessage", "ActionExecutionLogID", "AIAgentRunID", "Warnings") ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ProcessRunDetail table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_process_run_detail"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_process_run_detail" ON "__mj"."ProcessRunDetail";

CREATE TRIGGER "trg_update_process_run_detail"
BEFORE UPDATE ON "__mj"."ProcessRunDetail"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_process_run_detail"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Run Details
-- Item: spDeleteProcessRunDetail
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR ProcessRunDetail
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteProcessRunDetail'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteProcessRunDetail"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."ProcessRunDetail"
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
          AND p.proname = 'spDeleteProcessRunDetail'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."ProcessRunDetail" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."ProcessRunDetail" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteProcessRunDetail" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteProcessRunDetail" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessRunDetail" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Run Items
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
          AND t.relname = 'ProcessRunItem'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ProcessRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_run_item_process_run_id"
            ON "__mj"."ProcessRunItem" ("ProcessRunID");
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
          AND t.relname = 'ProcessRunItem'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_run_item_entity_id"
            ON "__mj"."ProcessRunItem" ("EntityID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Run Items
-- Item: vwProcessRunItems
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Process Run Items
-----               SCHEMA:      __mj
-----               BASE TABLE:  ProcessRunItem
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwProcessRunItems"
AS
SELECT
    p.*,
    MJEntity_EntityID."Name" AS "Entity"
FROM
    "__mj"."ProcessRunItem" AS p
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "p"."EntityID" = MJEntity_EntityID."ID"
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
    AND c.relname = 'vwProcessRunItems'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwProcessRunItems', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwProcessRunItems'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwProcessRunItems');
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
        AND tc.relname = 'vwProcessRunItems'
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
                           AND tc.relname = 'vwProcessRunItems'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwProcessRunItems', v_target_owner_name) AS label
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
      '__mj', 'vwProcessRunItems', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwProcessRunItems" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwProcessRunItems', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwProcessRunItems', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwProcessRunItems'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwProcessRunItems');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwProcessRunItems" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessRunItems" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessRunItems" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessRunItems" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessRunItems" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessRunItems" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessRunItems" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."ProcessRunItem" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwProcessRunItems'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessRunItem" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessRunItem" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessRunItem" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Run Items
-- Item: spCreateProcessRunItem
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR ProcessRunItem
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateProcessRunItem'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateProcessRunItem"(
    p_id UUID DEFAULT NULL,
    p_processrunid UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_recordid varchar(450) DEFAULT NULL,
    p_sequence int DEFAULT NULL,
    p_logicalitemkey varchar(200) DEFAULT NULL,
    p_status varchar(25) DEFAULT NULL,
    p_attemptcount int DEFAULT NULL,
    p_workerid_clear boolean DEFAULT false,
    p_workerid varchar(150) DEFAULT NULL,
    p_leasetoken_clear boolean DEFAULT false,
    p_leasetoken varchar(128) DEFAULT NULL,
    p_leaseexpiresat_clear boolean DEFAULT false,
    p_leaseexpiresat TIMESTAMPTZ DEFAULT NULL,
    p_fencedgeneration bigint DEFAULT NULL,
    p_reservedcostusd decimal(18, 6) DEFAULT NULL,
    p_settledcostusd decimal(18, 6) DEFAULT NULL,
    p_sourcehash_clear boolean DEFAULT false,
    p_sourcehash varchar(64) DEFAULT NULL,
    p_resultpayloadjson_clear boolean DEFAULT false,
    p_resultpayloadjson TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwProcessRunItems" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."ProcessRunItem"
        (
            "ID",
            "ProcessRunID",
                "EntityID",
                "RecordID",
                "Sequence",
                "LogicalItemKey",
                "Status",
                "AttemptCount",
                "WorkerID",
                "LeaseToken",
                "LeaseExpiresAt",
                "FencedGeneration",
                "ReservedCostUSD",
                "SettledCostUSD",
                "SourceHash",
                "ResultPayloadJSON",
                "ErrorMessage",
                "StartedAt",
                "CompletedAt"
        )
    VALUES
        (
            v_new_id,
            p_processrunid,
                p_entityid,
                p_recordid,
                COALESCE(p_sequence, 0),
                p_logicalitemkey,
                COALESCE(p_status, 'Queued'),
                COALESCE(p_attemptcount, 0),
                CASE WHEN p_workerid_clear = true THEN NULL ELSE COALESCE(p_workerid, NULL) END,
                CASE WHEN p_leasetoken_clear = true THEN NULL ELSE COALESCE(p_leasetoken, NULL) END,
                CASE WHEN p_leaseexpiresat_clear = true THEN NULL ELSE COALESCE(p_leaseexpiresat, NULL) END,
                COALESCE(p_fencedgeneration, 1),
                COALESCE(p_reservedcostusd, 0),
                COALESCE(p_settledcostusd, 0),
                CASE WHEN p_sourcehash_clear = true THEN NULL ELSE COALESCE(p_sourcehash, NULL) END,
                CASE WHEN p_resultpayloadjson_clear = true THEN NULL ELSE COALESCE(p_resultpayloadjson, NULL) END,
                CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, NULL) END,
                CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, NULL) END,
                CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwProcessRunItems"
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
          AND p.proname = 'spCreateProcessRunItem'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."ProcessRunItem" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."ProcessRunItem" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateProcessRunItem" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ProcessRunItem" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessRunItem" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateProcessRunItem" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ProcessRunItem" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessRunItem" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Run Items
-- Item: spUpdateProcessRunItem
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR ProcessRunItem
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateProcessRunItem'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateProcessRunItem"(
    p_id UUID,
    p_processrunid UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_recordid varchar(450) DEFAULT NULL,
    p_sequence int DEFAULT NULL,
    p_logicalitemkey varchar(200) DEFAULT NULL,
    p_status varchar(25) DEFAULT NULL,
    p_attemptcount int DEFAULT NULL,
    p_workerid_clear boolean DEFAULT false,
    p_workerid varchar(150) DEFAULT NULL,
    p_leasetoken_clear boolean DEFAULT false,
    p_leasetoken varchar(128) DEFAULT NULL,
    p_leaseexpiresat_clear boolean DEFAULT false,
    p_leaseexpiresat TIMESTAMPTZ DEFAULT NULL,
    p_fencedgeneration bigint DEFAULT NULL,
    p_reservedcostusd decimal(18, 6) DEFAULT NULL,
    p_settledcostusd decimal(18, 6) DEFAULT NULL,
    p_sourcehash_clear boolean DEFAULT false,
    p_sourcehash varchar(64) DEFAULT NULL,
    p_resultpayloadjson_clear boolean DEFAULT false,
    p_resultpayloadjson TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwProcessRunItems" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."ProcessRunItem"
    SET
        "ProcessRunID" = COALESCE(p_processrunid, "ProcessRunID"),
        "EntityID" = COALESCE(p_entityid, "EntityID"),
        "RecordID" = COALESCE(p_recordid, "RecordID"),
        "Sequence" = COALESCE(p_sequence, "Sequence"),
        "LogicalItemKey" = COALESCE(p_logicalitemkey, "LogicalItemKey"),
        "Status" = COALESCE(p_status, "Status"),
        "AttemptCount" = COALESCE(p_attemptcount, "AttemptCount"),
        "WorkerID" = CASE WHEN p_workerid_clear = true THEN NULL ELSE COALESCE(p_workerid, "WorkerID") END,
        "LeaseToken" = CASE WHEN p_leasetoken_clear = true THEN NULL ELSE COALESCE(p_leasetoken, "LeaseToken") END,
        "LeaseExpiresAt" = CASE WHEN p_leaseexpiresat_clear = true THEN NULL ELSE COALESCE(p_leaseexpiresat, "LeaseExpiresAt") END,
        "FencedGeneration" = COALESCE(p_fencedgeneration, "FencedGeneration"),
        "ReservedCostUSD" = COALESCE(p_reservedcostusd, "ReservedCostUSD"),
        "SettledCostUSD" = COALESCE(p_settledcostusd, "SettledCostUSD"),
        "SourceHash" = CASE WHEN p_sourcehash_clear = true THEN NULL ELSE COALESCE(p_sourcehash, "SourceHash") END,
        "ResultPayloadJSON" = CASE WHEN p_resultpayloadjson_clear = true THEN NULL ELSE COALESCE(p_resultpayloadjson, "ResultPayloadJSON") END,
        "ErrorMessage" = CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, "ErrorMessage") END,
        "StartedAt" = CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, "StartedAt") END,
        "CompletedAt" = CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, "CompletedAt") END,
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
    SELECT * FROM "__mj"."vwProcessRunItems"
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
          AND p.proname = 'spUpdateProcessRunItem'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."ProcessRunItem" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."ProcessRunItem" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateProcessRunItem" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ProcessRunItem" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "ProcessRunID", "EntityID", "RecordID", "Sequence", "LogicalItemKey", "Status", "AttemptCount", "WorkerID", "LeaseToken", "LeaseExpiresAt", "FencedGeneration", "ReservedCostUSD", "SettledCostUSD", "SourceHash", "ResultPayloadJSON", "ErrorMessage", "StartedAt", "CompletedAt") ON TABLE "__mj"."ProcessRunItem" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateProcessRunItem" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ProcessRunItem" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "ProcessRunID", "EntityID", "RecordID", "Sequence", "LogicalItemKey", "Status", "AttemptCount", "WorkerID", "LeaseToken", "LeaseExpiresAt", "FencedGeneration", "ReservedCostUSD", "SettledCostUSD", "SourceHash", "ResultPayloadJSON", "ErrorMessage", "StartedAt", "CompletedAt") ON TABLE "__mj"."ProcessRunItem" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ProcessRunItem table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_process_run_item"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_process_run_item" ON "__mj"."ProcessRunItem";

CREATE TRIGGER "trg_update_process_run_item"
BEFORE UPDATE ON "__mj"."ProcessRunItem"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_process_run_item"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Run Items
-- Item: spDeleteProcessRunItem
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR ProcessRunItem
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteProcessRunItem'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteProcessRunItem"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."ProcessRunItem"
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
          AND p.proname = 'spDeleteProcessRunItem'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."ProcessRunItem" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."ProcessRunItem" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteProcessRunItem" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ProcessRunItem" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessRunItem" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteProcessRunItem" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ProcessRunItem" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessRunItem" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Runs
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
          AND t.relname = 'ProcessRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordProcessID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_run_record_process_id"
            ON "__mj"."ProcessRun" ("RecordProcessID");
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
          AND t.relname = 'ProcessRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_run_entity_id"
            ON "__mj"."ProcessRun" ("EntityID");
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
          AND t.relname = 'ProcessRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ScheduledJobRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_run_scheduled_job_run_id"
            ON "__mj"."ProcessRun" ("ScheduledJobRunID");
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
          AND t.relname = 'ProcessRun'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'StartedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_run_started_by_user_id"
            ON "__mj"."ProcessRun" ("StartedByUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Runs
-- Item: vwProcessRuns
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Process Runs
-----               SCHEMA:      __mj
-----               BASE TABLE:  ProcessRun
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwProcessRuns"
AS
SELECT
    p.*,
    MJRecordProcess_RecordProcessID."Name" AS "RecordProcess",
    MJEntity_EntityID."Name" AS "Entity",
    MJScheduledJobRun_ScheduledJobRunID."ScheduledJob" AS "ScheduledJobRun",
    MJUser_StartedByUserID."Name" AS "StartedByUser"
FROM
    "__mj"."ProcessRun" AS p
LEFT OUTER JOIN
    "__mj"."RecordProcess" AS MJRecordProcess_RecordProcessID
  ON
    "p"."RecordProcessID" = MJRecordProcess_RecordProcessID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "p"."EntityID" = MJEntity_EntityID."ID"
LEFT OUTER JOIN
    "__mj"."vwScheduledJobRuns" AS MJScheduledJobRun_ScheduledJobRunID
  ON
    "p"."ScheduledJobRunID" = MJScheduledJobRun_ScheduledJobRunID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_StartedByUserID
  ON
    "p"."StartedByUserID" = MJUser_StartedByUserID."ID"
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
    AND c.relname = 'vwProcessRuns'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwProcessRuns', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwProcessRuns'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwProcessRuns');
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
        AND tc.relname = 'vwProcessRuns'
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
                           AND tc.relname = 'vwProcessRuns'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwProcessRuns', v_target_owner_name) AS label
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
      '__mj', 'vwProcessRuns', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwProcessRuns" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwProcessRuns', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwProcessRuns', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwProcessRuns'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwProcessRuns');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwProcessRuns" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessRuns" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessRuns" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessRuns" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessRuns" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessRuns" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessRuns" TO "cdp_UI"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."ProcessRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwProcessRuns'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessRun" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessRun" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessRun" TO "cdp_UI"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Runs
-- Item: spCreateProcessRun
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR ProcessRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateProcessRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateProcessRun"(
    p_id UUID DEFAULT NULL,
    p_recordprocessid_clear boolean DEFAULT false,
    p_recordprocessid UUID DEFAULT NULL,
    p_entityid_clear boolean DEFAULT false,
    p_entityid UUID DEFAULT NULL,
    p_triggeredby varchar(20) DEFAULT NULL,
    p_sourcetype varchar(20) DEFAULT NULL,
    p_sourceid_clear boolean DEFAULT false,
    p_sourceid UUID DEFAULT NULL,
    p_sourcefilter_clear boolean DEFAULT false,
    p_sourcefilter TEXT DEFAULT NULL,
    p_scheduledjobrunid_clear boolean DEFAULT false,
    p_scheduledjobrunid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_starttime_clear boolean DEFAULT false,
    p_starttime TIMESTAMPTZ DEFAULT NULL,
    p_endtime_clear boolean DEFAULT false,
    p_endtime TIMESTAMPTZ DEFAULT NULL,
    p_totalitemcount_clear boolean DEFAULT false,
    p_totalitemcount int DEFAULT NULL,
    p_processeditems int DEFAULT NULL,
    p_successcount int DEFAULT NULL,
    p_errorcount int DEFAULT NULL,
    p_skippedcount int DEFAULT NULL,
    p_lastprocessedoffset_clear boolean DEFAULT false,
    p_lastprocessedoffset int DEFAULT NULL,
    p_lastprocessedkey_clear boolean DEFAULT false,
    p_lastprocessedkey varchar(450) DEFAULT NULL,
    p_batchsize_clear boolean DEFAULT false,
    p_batchsize int DEFAULT NULL,
    p_cancellationrequested BOOLEAN DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL,
    p_startedbyuserid_clear boolean DEFAULT false,
    p_startedbyuserid UUID DEFAULT NULL,
    p_dryrun BOOLEAN DEFAULT NULL,
    p_resultsummary_clear boolean DEFAULT false,
    p_resultsummary TEXT DEFAULT NULL,
    p_controlintent varchar(20) DEFAULT NULL,
    p_controlgeneration bigint DEFAULT NULL,
    p_executionmode varchar(20) DEFAULT NULL,
    p_costcapusd_clear boolean DEFAULT false,
    p_costcapusd decimal(18, 6) DEFAULT NULL,
    p_reservedcostusd decimal(18, 6) DEFAULT NULL,
    p_settledcostusd decimal(18, 6) DEFAULT NULL,
    p_unchangedskippedcount int DEFAULT NULL,
    p_reviewholdcount int DEFAULT NULL
) RETURNS SETOF "__mj"."vwProcessRuns" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."ProcessRun"
        (
            "ID",
            "RecordProcessID",
                "EntityID",
                "TriggeredBy",
                "SourceType",
                "SourceID",
                "SourceFilter",
                "ScheduledJobRunID",
                "Status",
                "StartTime",
                "EndTime",
                "TotalItemCount",
                "ProcessedItems",
                "SuccessCount",
                "ErrorCount",
                "SkippedCount",
                "LastProcessedOffset",
                "LastProcessedKey",
                "BatchSize",
                "CancellationRequested",
                "Configuration",
                "ErrorMessage",
                "StartedByUserID",
                "DryRun",
                "ResultSummary",
                "ControlIntent",
                "ControlGeneration",
                "ExecutionMode",
                "CostCapUSD",
                "ReservedCostUSD",
                "SettledCostUSD",
                "UnchangedSkippedCount",
                "ReviewHoldCount"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_recordprocessid_clear = true THEN NULL ELSE COALESCE(p_recordprocessid, NULL) END,
                CASE WHEN p_entityid_clear = true THEN NULL ELSE COALESCE(p_entityid, NULL) END,
                p_triggeredby,
                p_sourcetype,
                CASE WHEN p_sourceid_clear = true THEN NULL ELSE COALESCE(p_sourceid, NULL) END,
                CASE WHEN p_sourcefilter_clear = true THEN NULL ELSE COALESCE(p_sourcefilter, NULL) END,
                CASE WHEN p_scheduledjobrunid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobrunid, NULL) END,
                COALESCE(p_status, 'Pending'),
                CASE WHEN p_starttime_clear = true THEN NULL ELSE COALESCE(p_starttime, NULL) END,
                CASE WHEN p_endtime_clear = true THEN NULL ELSE COALESCE(p_endtime, NULL) END,
                CASE WHEN p_totalitemcount_clear = true THEN NULL ELSE COALESCE(p_totalitemcount, NULL) END,
                COALESCE(p_processeditems, 0),
                COALESCE(p_successcount, 0),
                COALESCE(p_errorcount, 0),
                COALESCE(p_skippedcount, 0),
                CASE WHEN p_lastprocessedoffset_clear = true THEN NULL ELSE COALESCE(p_lastprocessedoffset, NULL) END,
                CASE WHEN p_lastprocessedkey_clear = true THEN NULL ELSE COALESCE(p_lastprocessedkey, NULL) END,
                CASE WHEN p_batchsize_clear = true THEN NULL ELSE COALESCE(p_batchsize, NULL) END,
                COALESCE(p_cancellationrequested, FALSE),
                CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, NULL) END,
                CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, NULL) END,
                CASE WHEN p_startedbyuserid_clear = true THEN NULL ELSE COALESCE(p_startedbyuserid, NULL) END,
                COALESCE(p_dryrun, FALSE),
                CASE WHEN p_resultsummary_clear = true THEN NULL ELSE COALESCE(p_resultsummary, NULL) END,
                COALESCE(p_controlintent, 'None'),
                COALESCE(p_controlgeneration, 1),
                COALESCE(p_executionmode, 'InMemory'),
                CASE WHEN p_costcapusd_clear = true THEN NULL ELSE COALESCE(p_costcapusd, NULL) END,
                COALESCE(p_reservedcostusd, 0),
                COALESCE(p_settledcostusd, 0),
                COALESCE(p_unchangedskippedcount, 0),
                COALESCE(p_reviewholdcount, 0)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwProcessRuns"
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
          AND p.proname = 'spCreateProcessRun'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."ProcessRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."ProcessRun" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateProcessRun" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ProcessRun" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessRun" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateProcessRun" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ProcessRun" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessRun" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Runs
-- Item: spUpdateProcessRun
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR ProcessRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateProcessRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateProcessRun"(
    p_id UUID,
    p_recordprocessid_clear boolean DEFAULT false,
    p_recordprocessid UUID DEFAULT NULL,
    p_entityid_clear boolean DEFAULT false,
    p_entityid UUID DEFAULT NULL,
    p_triggeredby varchar(20) DEFAULT NULL,
    p_sourcetype varchar(20) DEFAULT NULL,
    p_sourceid_clear boolean DEFAULT false,
    p_sourceid UUID DEFAULT NULL,
    p_sourcefilter_clear boolean DEFAULT false,
    p_sourcefilter TEXT DEFAULT NULL,
    p_scheduledjobrunid_clear boolean DEFAULT false,
    p_scheduledjobrunid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_starttime_clear boolean DEFAULT false,
    p_starttime TIMESTAMPTZ DEFAULT NULL,
    p_endtime_clear boolean DEFAULT false,
    p_endtime TIMESTAMPTZ DEFAULT NULL,
    p_totalitemcount_clear boolean DEFAULT false,
    p_totalitemcount int DEFAULT NULL,
    p_processeditems int DEFAULT NULL,
    p_successcount int DEFAULT NULL,
    p_errorcount int DEFAULT NULL,
    p_skippedcount int DEFAULT NULL,
    p_lastprocessedoffset_clear boolean DEFAULT false,
    p_lastprocessedoffset int DEFAULT NULL,
    p_lastprocessedkey_clear boolean DEFAULT false,
    p_lastprocessedkey varchar(450) DEFAULT NULL,
    p_batchsize_clear boolean DEFAULT false,
    p_batchsize int DEFAULT NULL,
    p_cancellationrequested BOOLEAN DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_errormessage_clear boolean DEFAULT false,
    p_errormessage TEXT DEFAULT NULL,
    p_startedbyuserid_clear boolean DEFAULT false,
    p_startedbyuserid UUID DEFAULT NULL,
    p_dryrun BOOLEAN DEFAULT NULL,
    p_resultsummary_clear boolean DEFAULT false,
    p_resultsummary TEXT DEFAULT NULL,
    p_controlintent varchar(20) DEFAULT NULL,
    p_controlgeneration bigint DEFAULT NULL,
    p_executionmode varchar(20) DEFAULT NULL,
    p_costcapusd_clear boolean DEFAULT false,
    p_costcapusd decimal(18, 6) DEFAULT NULL,
    p_reservedcostusd decimal(18, 6) DEFAULT NULL,
    p_settledcostusd decimal(18, 6) DEFAULT NULL,
    p_unchangedskippedcount int DEFAULT NULL,
    p_reviewholdcount int DEFAULT NULL
) RETURNS SETOF "__mj"."vwProcessRuns" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."ProcessRun"
    SET
        "RecordProcessID" = CASE WHEN p_recordprocessid_clear = true THEN NULL ELSE COALESCE(p_recordprocessid, "RecordProcessID") END,
        "EntityID" = CASE WHEN p_entityid_clear = true THEN NULL ELSE COALESCE(p_entityid, "EntityID") END,
        "TriggeredBy" = COALESCE(p_triggeredby, "TriggeredBy"),
        "SourceType" = COALESCE(p_sourcetype, "SourceType"),
        "SourceID" = CASE WHEN p_sourceid_clear = true THEN NULL ELSE COALESCE(p_sourceid, "SourceID") END,
        "SourceFilter" = CASE WHEN p_sourcefilter_clear = true THEN NULL ELSE COALESCE(p_sourcefilter, "SourceFilter") END,
        "ScheduledJobRunID" = CASE WHEN p_scheduledjobrunid_clear = true THEN NULL ELSE COALESCE(p_scheduledjobrunid, "ScheduledJobRunID") END,
        "Status" = COALESCE(p_status, "Status"),
        "StartTime" = CASE WHEN p_starttime_clear = true THEN NULL ELSE COALESCE(p_starttime, "StartTime") END,
        "EndTime" = CASE WHEN p_endtime_clear = true THEN NULL ELSE COALESCE(p_endtime, "EndTime") END,
        "TotalItemCount" = CASE WHEN p_totalitemcount_clear = true THEN NULL ELSE COALESCE(p_totalitemcount, "TotalItemCount") END,
        "ProcessedItems" = COALESCE(p_processeditems, "ProcessedItems"),
        "SuccessCount" = COALESCE(p_successcount, "SuccessCount"),
        "ErrorCount" = COALESCE(p_errorcount, "ErrorCount"),
        "SkippedCount" = COALESCE(p_skippedcount, "SkippedCount"),
        "LastProcessedOffset" = CASE WHEN p_lastprocessedoffset_clear = true THEN NULL ELSE COALESCE(p_lastprocessedoffset, "LastProcessedOffset") END,
        "LastProcessedKey" = CASE WHEN p_lastprocessedkey_clear = true THEN NULL ELSE COALESCE(p_lastprocessedkey, "LastProcessedKey") END,
        "BatchSize" = CASE WHEN p_batchsize_clear = true THEN NULL ELSE COALESCE(p_batchsize, "BatchSize") END,
        "CancellationRequested" = COALESCE(p_cancellationrequested, "CancellationRequested"),
        "Configuration" = CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, "Configuration") END,
        "ErrorMessage" = CASE WHEN p_errormessage_clear = true THEN NULL ELSE COALESCE(p_errormessage, "ErrorMessage") END,
        "StartedByUserID" = CASE WHEN p_startedbyuserid_clear = true THEN NULL ELSE COALESCE(p_startedbyuserid, "StartedByUserID") END,
        "DryRun" = COALESCE(p_dryrun, "DryRun"),
        "ResultSummary" = CASE WHEN p_resultsummary_clear = true THEN NULL ELSE COALESCE(p_resultsummary, "ResultSummary") END,
        "ControlIntent" = COALESCE(p_controlintent, "ControlIntent"),
        "ControlGeneration" = COALESCE(p_controlgeneration, "ControlGeneration"),
        "ExecutionMode" = COALESCE(p_executionmode, "ExecutionMode"),
        "CostCapUSD" = CASE WHEN p_costcapusd_clear = true THEN NULL ELSE COALESCE(p_costcapusd, "CostCapUSD") END,
        "ReservedCostUSD" = COALESCE(p_reservedcostusd, "ReservedCostUSD"),
        "SettledCostUSD" = COALESCE(p_settledcostusd, "SettledCostUSD"),
        "UnchangedSkippedCount" = COALESCE(p_unchangedskippedcount, "UnchangedSkippedCount"),
        "ReviewHoldCount" = COALESCE(p_reviewholdcount, "ReviewHoldCount"),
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
    SELECT * FROM "__mj"."vwProcessRuns"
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
          AND p.proname = 'spUpdateProcessRun'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."ProcessRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."ProcessRun" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateProcessRun" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ProcessRun" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "RecordProcessID", "EntityID", "TriggeredBy", "SourceType", "SourceID", "SourceFilter", "ScheduledJobRunID", "Status", "StartTime", "EndTime", "TotalItemCount", "ProcessedItems", "SuccessCount", "ErrorCount", "SkippedCount", "LastProcessedOffset", "LastProcessedKey", "BatchSize", "CancellationRequested", "Configuration", "ErrorMessage", "StartedByUserID", "DryRun", "ResultSummary", "ControlIntent", "ControlGeneration", "ExecutionMode", "CostCapUSD", "ReservedCostUSD", "SettledCostUSD", "UnchangedSkippedCount", "ReviewHoldCount") ON TABLE "__mj"."ProcessRun" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateProcessRun" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ProcessRun" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "RecordProcessID", "EntityID", "TriggeredBy", "SourceType", "SourceID", "SourceFilter", "ScheduledJobRunID", "Status", "StartTime", "EndTime", "TotalItemCount", "ProcessedItems", "SuccessCount", "ErrorCount", "SkippedCount", "LastProcessedOffset", "LastProcessedKey", "BatchSize", "CancellationRequested", "Configuration", "ErrorMessage", "StartedByUserID", "DryRun", "ResultSummary", "ControlIntent", "ControlGeneration", "ExecutionMode", "CostCapUSD", "ReservedCostUSD", "SettledCostUSD", "UnchangedSkippedCount", "ReviewHoldCount") ON TABLE "__mj"."ProcessRun" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ProcessRun table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_process_run"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_process_run" ON "__mj"."ProcessRun";

CREATE TRIGGER "trg_update_process_run"
BEFORE UPDATE ON "__mj"."ProcessRun"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_process_run"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Runs
-- Item: spDeleteProcessRun
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR ProcessRun
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteProcessRun'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteProcessRun"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."ProcessRun"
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
          AND p.proname = 'spDeleteProcessRun'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."ProcessRun" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."ProcessRun" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteProcessRun" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ProcessRun" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessRun" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteProcessRun" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ProcessRun" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessRun" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Schedule States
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
          AND t.relname = 'ProcessScheduleState'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordProcessID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_schedule_state_record_process_id"
            ON "__mj"."ProcessScheduleState" ("RecordProcessID");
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
          AND t.relname = 'ProcessScheduleState'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ProcessRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_process_schedule_state_process_run_id"
            ON "__mj"."ProcessScheduleState" ("ProcessRunID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Schedule States
-- Item: vwProcessScheduleStates
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Process Schedule States
-----               SCHEMA:      __mj
-----               BASE TABLE:  ProcessScheduleState
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwProcessScheduleStates"
AS
SELECT
    p.*,
    MJRecordProcess_RecordProcessID."Name" AS "RecordProcess"
FROM
    "__mj"."ProcessScheduleState" AS p
LEFT OUTER JOIN
    "__mj"."RecordProcess" AS MJRecordProcess_RecordProcessID
  ON
    "p"."RecordProcessID" = MJRecordProcess_RecordProcessID."ID"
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
    AND c.relname = 'vwProcessScheduleStates'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwProcessScheduleStates', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwProcessScheduleStates'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwProcessScheduleStates');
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
        AND tc.relname = 'vwProcessScheduleStates'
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
                           AND tc.relname = 'vwProcessScheduleStates'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwProcessScheduleStates', v_target_owner_name) AS label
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
      '__mj', 'vwProcessScheduleStates', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwProcessScheduleStates" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwProcessScheduleStates', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwProcessScheduleStates', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwProcessScheduleStates'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwProcessScheduleStates');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwProcessScheduleStates" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessScheduleStates" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessScheduleStates" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwProcessScheduleStates" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessScheduleStates" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessScheduleStates" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwProcessScheduleStates" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."ProcessScheduleState" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwProcessScheduleStates'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessScheduleState" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Schedule States
-- Item: spCreateProcessScheduleState
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR ProcessScheduleState
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateProcessScheduleState'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateProcessScheduleState"(
    p_id UUID DEFAULT NULL,
    p_recordprocessid UUID DEFAULT NULL,
    p_periodkey varchar(40) DEFAULT NULL,
    p_slotindex int DEFAULT NULL,
    p_slotcount int DEFAULT NULL,
    p_timezone varchar(100) DEFAULT NULL,
    p_occurrencekey varchar(150) DEFAULT NULL,
    p_processrunid_clear boolean DEFAULT false,
    p_processrunid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_scheduledforat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL,
    p_plannedrecordcount int DEFAULT NULL,
    p_processedrecordcount int DEFAULT NULL
) RETURNS SETOF "__mj"."vwProcessScheduleStates" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."ProcessScheduleState"
        (
            "ID",
            "RecordProcessID",
                "PeriodKey",
                "SlotIndex",
                "SlotCount",
                "Timezone",
                "OccurrenceKey",
                "ProcessRunID",
                "Status",
                "ScheduledForAt",
                "CompletedAt",
                "PlannedRecordCount",
                "ProcessedRecordCount"
        )
    VALUES
        (
            v_new_id,
            p_recordprocessid,
                p_periodkey,
                COALESCE(p_slotindex, 0),
                COALESCE(p_slotcount, 1),
                COALESCE(p_timezone, 'UTC'),
                p_occurrencekey,
                CASE WHEN p_processrunid_clear = true THEN NULL ELSE COALESCE(p_processrunid, NULL) END,
                COALESCE(p_status, 'Scheduled'),
                p_scheduledforat,
                CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, NULL) END,
                COALESCE(p_plannedrecordcount, 0),
                COALESCE(p_processedrecordcount, 0)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwProcessScheduleStates"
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
          AND p.proname = 'spCreateProcessScheduleState'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."ProcessScheduleState" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."ProcessScheduleState" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateProcessScheduleState" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateProcessScheduleState" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Schedule States
-- Item: spUpdateProcessScheduleState
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR ProcessScheduleState
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateProcessScheduleState'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateProcessScheduleState"(
    p_id UUID,
    p_recordprocessid UUID DEFAULT NULL,
    p_periodkey varchar(40) DEFAULT NULL,
    p_slotindex int DEFAULT NULL,
    p_slotcount int DEFAULT NULL,
    p_timezone varchar(100) DEFAULT NULL,
    p_occurrencekey varchar(150) DEFAULT NULL,
    p_processrunid_clear boolean DEFAULT false,
    p_processrunid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_scheduledforat TIMESTAMPTZ DEFAULT NULL,
    p_completedat_clear boolean DEFAULT false,
    p_completedat TIMESTAMPTZ DEFAULT NULL,
    p_plannedrecordcount int DEFAULT NULL,
    p_processedrecordcount int DEFAULT NULL
) RETURNS SETOF "__mj"."vwProcessScheduleStates" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."ProcessScheduleState"
    SET
        "RecordProcessID" = COALESCE(p_recordprocessid, "RecordProcessID"),
        "PeriodKey" = COALESCE(p_periodkey, "PeriodKey"),
        "SlotIndex" = COALESCE(p_slotindex, "SlotIndex"),
        "SlotCount" = COALESCE(p_slotcount, "SlotCount"),
        "Timezone" = COALESCE(p_timezone, "Timezone"),
        "OccurrenceKey" = COALESCE(p_occurrencekey, "OccurrenceKey"),
        "ProcessRunID" = CASE WHEN p_processrunid_clear = true THEN NULL ELSE COALESCE(p_processrunid, "ProcessRunID") END,
        "Status" = COALESCE(p_status, "Status"),
        "ScheduledForAt" = COALESCE(p_scheduledforat, "ScheduledForAt"),
        "CompletedAt" = CASE WHEN p_completedat_clear = true THEN NULL ELSE COALESCE(p_completedat, "CompletedAt") END,
        "PlannedRecordCount" = COALESCE(p_plannedrecordcount, "PlannedRecordCount"),
        "ProcessedRecordCount" = COALESCE(p_processedrecordcount, "ProcessedRecordCount"),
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
    SELECT * FROM "__mj"."vwProcessScheduleStates"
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
          AND p.proname = 'spUpdateProcessScheduleState'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."ProcessScheduleState" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."ProcessScheduleState" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateProcessScheduleState" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "RecordProcessID", "PeriodKey", "SlotIndex", "SlotCount", "Timezone", "OccurrenceKey", "ProcessRunID", "Status", "ScheduledForAt", "CompletedAt", "PlannedRecordCount", "ProcessedRecordCount") ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateProcessScheduleState" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "RecordProcessID", "PeriodKey", "SlotIndex", "SlotCount", "Timezone", "OccurrenceKey", "ProcessRunID", "Status", "ScheduledForAt", "CompletedAt", "PlannedRecordCount", "ProcessedRecordCount") ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the ProcessScheduleState table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_process_schedule_state"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_process_schedule_state" ON "__mj"."ProcessScheduleState";

CREATE TRIGGER "trg_update_process_schedule_state"
BEFORE UPDATE ON "__mj"."ProcessScheduleState"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_process_schedule_state"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Process Schedule States
-- Item: spDeleteProcessScheduleState
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR ProcessScheduleState
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteProcessScheduleState'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteProcessScheduleState"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."ProcessScheduleState"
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
          AND p.proname = 'spDeleteProcessScheduleState'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."ProcessScheduleState" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."ProcessScheduleState" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteProcessScheduleState" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteProcessScheduleState" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."ProcessScheduleState" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Digest Type Sources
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
          AND t.relname = 'RecordDigestTypeSource'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordDigestTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_digest_type_source_record_digest_type_i"
            ON "__mj"."RecordDigestTypeSource" ("RecordDigestTypeID");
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
          AND t.relname = 'RecordDigestTypeSource'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SourceEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_digest_type_source_source_entity_id"
            ON "__mj"."RecordDigestTypeSource" ("SourceEntityID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Digest Type Sources
-- Item: vwRecordDigestTypeSources
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Digest Type Sources
-----               SCHEMA:      __mj
-----               BASE TABLE:  RecordDigestTypeSource
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwRecordDigestTypeSources"
AS
SELECT
    r.*,
    MJRecordDigestType_RecordDigestTypeID."Name" AS "RecordDigestType",
    MJEntity_SourceEntityID."Name" AS "SourceEntity"
FROM
    "__mj"."RecordDigestTypeSource" AS r
LEFT OUTER JOIN
    "__mj"."RecordDigestType" AS MJRecordDigestType_RecordDigestTypeID
  ON
    "r"."RecordDigestTypeID" = MJRecordDigestType_RecordDigestTypeID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_SourceEntityID
  ON
    "r"."SourceEntityID" = MJEntity_SourceEntityID."ID"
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
    AND c.relname = 'vwRecordDigestTypeSources'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordDigestTypeSources', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordDigestTypeSources'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordDigestTypeSources');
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
        AND tc.relname = 'vwRecordDigestTypeSources'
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
                           AND tc.relname = 'vwRecordDigestTypeSources'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwRecordDigestTypeSources', v_target_owner_name) AS label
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
      '__mj', 'vwRecordDigestTypeSources', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwRecordDigestTypeSources" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwRecordDigestTypeSources', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordDigestTypeSources', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordDigestTypeSources'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordDigestTypeSources');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwRecordDigestTypeSources" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordDigestTypeSources" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordDigestTypeSources" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordDigestTypeSources" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordDigestTypeSources" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordDigestTypeSources" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordDigestTypeSources" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."RecordDigestTypeSource" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwRecordDigestTypeSources'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Digest Type Sources
-- Item: spCreateRecordDigestTypeSource
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR RecordDigestTypeSource
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateRecordDigestTypeSource'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateRecordDigestTypeSource"(
    p_id UUID DEFAULT NULL,
    p_recorddigesttypeid UUID DEFAULT NULL,
    p_sourcekey varchar(150) DEFAULT NULL,
    p_ownerapp varchar(150) DEFAULT NULL,
    p_kind varchar(30) DEFAULT NULL,
    p_providerkey_clear boolean DEFAULT false,
    p_providerkey varchar(150) DEFAULT NULL,
    p_providerversion_clear boolean DEFAULT false,
    p_providerversion varchar(50) DEFAULT NULL,
    p_sourceentityid_clear boolean DEFAULT false,
    p_sourceentityid UUID DEFAULT NULL,
    p_pathexpression_clear boolean DEFAULT false,
    p_pathexpression varchar(500) DEFAULT NULL,
    p_filterexpression_clear boolean DEFAULT false,
    p_filterexpression varchar(1000) DEFAULT NULL,
    p_allowedfieldsjson_clear boolean DEFAULT false,
    p_allowedfieldsjson TEXT DEFAULT NULL,
    p_guidance_clear boolean DEFAULT false,
    p_guidance TEXT DEFAULT NULL,
    p_sequence int DEFAULT NULL,
    p_trusttier varchar(20) DEFAULT NULL,
    p_identitythreshold_clear boolean DEFAULT false,
    p_identitythreshold decimal(5, 4) DEFAULT NULL,
    p_maxrecords_clear boolean DEFAULT false,
    p_maxrecords int DEFAULT NULL,
    p_maxdepth_clear boolean DEFAULT false,
    p_maxdepth int DEFAULT NULL,
    p_maxcostusd_clear boolean DEFAULT false,
    p_maxcostusd decimal(18, 6) DEFAULT NULL,
    p_configurationjson_clear boolean DEFAULT false,
    p_configurationjson TEXT DEFAULT NULL,
    p_enabled BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwRecordDigestTypeSources" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."RecordDigestTypeSource"
        (
            "ID",
            "RecordDigestTypeID",
                "SourceKey",
                "OwnerApp",
                "Kind",
                "ProviderKey",
                "ProviderVersion",
                "SourceEntityID",
                "PathExpression",
                "FilterExpression",
                "AllowedFieldsJSON",
                "Guidance",
                "Sequence",
                "TrustTier",
                "IdentityThreshold",
                "MaxRecords",
                "MaxDepth",
                "MaxCostUSD",
                "ConfigurationJSON",
                "Enabled"
        )
    VALUES
        (
            v_new_id,
            p_recorddigesttypeid,
                p_sourcekey,
                COALESCE(p_ownerapp, 'MJ Core'),
                p_kind,
                CASE WHEN p_providerkey_clear = true THEN NULL ELSE COALESCE(p_providerkey, NULL) END,
                CASE WHEN p_providerversion_clear = true THEN NULL ELSE COALESCE(p_providerversion, NULL) END,
                CASE WHEN p_sourceentityid_clear = true THEN NULL ELSE COALESCE(p_sourceentityid, NULL) END,
                CASE WHEN p_pathexpression_clear = true THEN NULL ELSE COALESCE(p_pathexpression, NULL) END,
                CASE WHEN p_filterexpression_clear = true THEN NULL ELSE COALESCE(p_filterexpression, NULL) END,
                CASE WHEN p_allowedfieldsjson_clear = true THEN NULL ELSE COALESCE(p_allowedfieldsjson, NULL) END,
                CASE WHEN p_guidance_clear = true THEN NULL ELSE COALESCE(p_guidance, NULL) END,
                COALESCE(p_sequence, 100),
                COALESCE(p_trusttier, 'Medium'),
                CASE WHEN p_identitythreshold_clear = true THEN NULL ELSE COALESCE(p_identitythreshold, NULL) END,
                CASE WHEN p_maxrecords_clear = true THEN NULL ELSE COALESCE(p_maxrecords, NULL) END,
                CASE WHEN p_maxdepth_clear = true THEN NULL ELSE COALESCE(p_maxdepth, NULL) END,
                CASE WHEN p_maxcostusd_clear = true THEN NULL ELSE COALESCE(p_maxcostusd, NULL) END,
                CASE WHEN p_configurationjson_clear = true THEN NULL ELSE COALESCE(p_configurationjson, NULL) END,
                COALESCE(p_enabled, TRUE)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwRecordDigestTypeSources"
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
          AND p.proname = 'spCreateRecordDigestTypeSource'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."RecordDigestTypeSource" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."RecordDigestTypeSource" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateRecordDigestTypeSource" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateRecordDigestTypeSource" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Digest Type Sources
-- Item: spUpdateRecordDigestTypeSource
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR RecordDigestTypeSource
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateRecordDigestTypeSource'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateRecordDigestTypeSource"(
    p_id UUID,
    p_recorddigesttypeid UUID DEFAULT NULL,
    p_sourcekey varchar(150) DEFAULT NULL,
    p_ownerapp varchar(150) DEFAULT NULL,
    p_kind varchar(30) DEFAULT NULL,
    p_providerkey_clear boolean DEFAULT false,
    p_providerkey varchar(150) DEFAULT NULL,
    p_providerversion_clear boolean DEFAULT false,
    p_providerversion varchar(50) DEFAULT NULL,
    p_sourceentityid_clear boolean DEFAULT false,
    p_sourceentityid UUID DEFAULT NULL,
    p_pathexpression_clear boolean DEFAULT false,
    p_pathexpression varchar(500) DEFAULT NULL,
    p_filterexpression_clear boolean DEFAULT false,
    p_filterexpression varchar(1000) DEFAULT NULL,
    p_allowedfieldsjson_clear boolean DEFAULT false,
    p_allowedfieldsjson TEXT DEFAULT NULL,
    p_guidance_clear boolean DEFAULT false,
    p_guidance TEXT DEFAULT NULL,
    p_sequence int DEFAULT NULL,
    p_trusttier varchar(20) DEFAULT NULL,
    p_identitythreshold_clear boolean DEFAULT false,
    p_identitythreshold decimal(5, 4) DEFAULT NULL,
    p_maxrecords_clear boolean DEFAULT false,
    p_maxrecords int DEFAULT NULL,
    p_maxdepth_clear boolean DEFAULT false,
    p_maxdepth int DEFAULT NULL,
    p_maxcostusd_clear boolean DEFAULT false,
    p_maxcostusd decimal(18, 6) DEFAULT NULL,
    p_configurationjson_clear boolean DEFAULT false,
    p_configurationjson TEXT DEFAULT NULL,
    p_enabled BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwRecordDigestTypeSources" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."RecordDigestTypeSource"
    SET
        "RecordDigestTypeID" = COALESCE(p_recorddigesttypeid, "RecordDigestTypeID"),
        "SourceKey" = COALESCE(p_sourcekey, "SourceKey"),
        "OwnerApp" = COALESCE(p_ownerapp, "OwnerApp"),
        "Kind" = COALESCE(p_kind, "Kind"),
        "ProviderKey" = CASE WHEN p_providerkey_clear = true THEN NULL ELSE COALESCE(p_providerkey, "ProviderKey") END,
        "ProviderVersion" = CASE WHEN p_providerversion_clear = true THEN NULL ELSE COALESCE(p_providerversion, "ProviderVersion") END,
        "SourceEntityID" = CASE WHEN p_sourceentityid_clear = true THEN NULL ELSE COALESCE(p_sourceentityid, "SourceEntityID") END,
        "PathExpression" = CASE WHEN p_pathexpression_clear = true THEN NULL ELSE COALESCE(p_pathexpression, "PathExpression") END,
        "FilterExpression" = CASE WHEN p_filterexpression_clear = true THEN NULL ELSE COALESCE(p_filterexpression, "FilterExpression") END,
        "AllowedFieldsJSON" = CASE WHEN p_allowedfieldsjson_clear = true THEN NULL ELSE COALESCE(p_allowedfieldsjson, "AllowedFieldsJSON") END,
        "Guidance" = CASE WHEN p_guidance_clear = true THEN NULL ELSE COALESCE(p_guidance, "Guidance") END,
        "Sequence" = COALESCE(p_sequence, "Sequence"),
        "TrustTier" = COALESCE(p_trusttier, "TrustTier"),
        "IdentityThreshold" = CASE WHEN p_identitythreshold_clear = true THEN NULL ELSE COALESCE(p_identitythreshold, "IdentityThreshold") END,
        "MaxRecords" = CASE WHEN p_maxrecords_clear = true THEN NULL ELSE COALESCE(p_maxrecords, "MaxRecords") END,
        "MaxDepth" = CASE WHEN p_maxdepth_clear = true THEN NULL ELSE COALESCE(p_maxdepth, "MaxDepth") END,
        "MaxCostUSD" = CASE WHEN p_maxcostusd_clear = true THEN NULL ELSE COALESCE(p_maxcostusd, "MaxCostUSD") END,
        "ConfigurationJSON" = CASE WHEN p_configurationjson_clear = true THEN NULL ELSE COALESCE(p_configurationjson, "ConfigurationJSON") END,
        "Enabled" = COALESCE(p_enabled, "Enabled"),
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
    SELECT * FROM "__mj"."vwRecordDigestTypeSources"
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
          AND p.proname = 'spUpdateRecordDigestTypeSource'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."RecordDigestTypeSource" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."RecordDigestTypeSource" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRecordDigestTypeSource" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "RecordDigestTypeID", "SourceKey", "OwnerApp", "Kind", "ProviderKey", "ProviderVersion", "SourceEntityID", "PathExpression", "FilterExpression", "AllowedFieldsJSON", "Guidance", "Sequence", "TrustTier", "IdentityThreshold", "MaxRecords", "MaxDepth", "MaxCostUSD", "ConfigurationJSON", "Enabled") ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRecordDigestTypeSource" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "RecordDigestTypeID", "SourceKey", "OwnerApp", "Kind", "ProviderKey", "ProviderVersion", "SourceEntityID", "PathExpression", "FilterExpression", "AllowedFieldsJSON", "Guidance", "Sequence", "TrustTier", "IdentityThreshold", "MaxRecords", "MaxDepth", "MaxCostUSD", "ConfigurationJSON", "Enabled") ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the RecordDigestTypeSource table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_record_digest_type_source"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_record_digest_type_source" ON "__mj"."RecordDigestTypeSource";

CREATE TRIGGER "trg_update_record_digest_type_source"
BEFORE UPDATE ON "__mj"."RecordDigestTypeSource"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_record_digest_type_source"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Digest Type Sources
-- Item: spDeleteRecordDigestTypeSource
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR RecordDigestTypeSource
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteRecordDigestTypeSource'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteRecordDigestTypeSource"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."RecordDigestTypeSource"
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
          AND p.proname = 'spDeleteRecordDigestTypeSource'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."RecordDigestTypeSource" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."RecordDigestTypeSource" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRecordDigestTypeSource" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRecordDigestTypeSource" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordDigestTypeSource" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Digest Types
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
          AND t.relname = 'RecordDigestType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_digest_type_entity_id"
            ON "__mj"."RecordDigestType" ("EntityID");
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
          AND t.relname = 'RecordDigestType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_digest_type_agent_id"
            ON "__mj"."RecordDigestType" ("AgentID");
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
          AND t.relname = 'RecordDigestType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_digest_type_prompt_id"
            ON "__mj"."RecordDigestType" ("PromptID");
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
          AND t.relname = 'RecordDigestType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RunAsUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_digest_type_run_as_user_id"
            ON "__mj"."RecordDigestType" ("RunAsUserID");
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
          AND t.relname = 'RecordDigestType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ReaderRoleID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_digest_type_reader_role_id"
            ON "__mj"."RecordDigestType" ("ReaderRoleID");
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
          AND t.relname = 'RecordDigestType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'BuilderRoleID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_digest_type_builder_role_id"
            ON "__mj"."RecordDigestType" ("BuilderRoleID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Digest Types
-- Item: vwRecordDigestTypes
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Digest Types
-----               SCHEMA:      __mj
-----               BASE TABLE:  RecordDigestType
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwRecordDigestTypes"
AS
SELECT
    r.*,
    MJEntity_EntityID."Name" AS "Entity",
    MJAIAgent_AgentID."Name" AS "Agent",
    MJAIPrompt_PromptID."Name" AS "Prompt",
    MJUser_RunAsUserID."Name" AS "RunAsUser",
    MJRole_ReaderRoleID."Name" AS "ReaderRole",
    MJRole_BuilderRoleID."Name" AS "BuilderRole"
FROM
    "__mj"."RecordDigestType" AS r
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "r"."EntityID" = MJEntity_EntityID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_AgentID
  ON
    "r"."AgentID" = MJAIAgent_AgentID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_PromptID
  ON
    "r"."PromptID" = MJAIPrompt_PromptID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_RunAsUserID
  ON
    "r"."RunAsUserID" = MJUser_RunAsUserID."ID"
LEFT OUTER JOIN
    "__mj"."Role" AS MJRole_ReaderRoleID
  ON
    "r"."ReaderRoleID" = MJRole_ReaderRoleID."ID"
LEFT OUTER JOIN
    "__mj"."Role" AS MJRole_BuilderRoleID
  ON
    "r"."BuilderRoleID" = MJRole_BuilderRoleID."ID"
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
    AND c.relname = 'vwRecordDigestTypes'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordDigestTypes', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordDigestTypes'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordDigestTypes');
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
        AND tc.relname = 'vwRecordDigestTypes'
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
                           AND tc.relname = 'vwRecordDigestTypes'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwRecordDigestTypes', v_target_owner_name) AS label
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
      '__mj', 'vwRecordDigestTypes', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwRecordDigestTypes" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwRecordDigestTypes', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordDigestTypes', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordDigestTypes'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordDigestTypes');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwRecordDigestTypes" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordDigestTypes" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordDigestTypes" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordDigestTypes" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordDigestTypes" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordDigestTypes" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordDigestTypes" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."RecordDigestType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwRecordDigestTypes'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordDigestType" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordDigestType" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordDigestType" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Digest Types
-- Item: spCreateRecordDigestType
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR RecordDigestType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateRecordDigestType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateRecordDigestType"(
    p_id UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_typekey varchar(150) DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_purpose varchar(1000) DEFAULT NULL,
    p_instructions_clear boolean DEFAULT false,
    p_instructions TEXT DEFAULT NULL,
    p_targetwords int DEFAULT NULL,
    p_agentid_clear boolean DEFAULT false,
    p_agentid UUID DEFAULT NULL,
    p_promptid_clear boolean DEFAULT false,
    p_promptid UUID DEFAULT NULL,
    p_runasuserid UUID DEFAULT NULL,
    p_readerroleid UUID DEFAULT NULL,
    p_builderroleid_clear boolean DEFAULT false,
    p_builderroleid UUID DEFAULT NULL,
    p_ownerapp varchar(150) DEFAULT NULL,
    p_maxcostusd decimal(18, 6) DEFAULT NULL,
    p_maxdurationseconds int DEFAULT NULL,
    p_maxdepth int DEFAULT NULL,
    p_maxrecords int DEFAULT NULL,
    p_identitymatchthreshold decimal(5, 4) DEFAULT NULL,
    p_allowpartialresults BOOLEAN DEFAULT NULL,
    p_policyjson_clear boolean DEFAULT false,
    p_policyjson TEXT DEFAULT NULL,
    p_revision int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwRecordDigestTypes" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."RecordDigestType"
        (
            "ID",
            "EntityID",
                "TypeKey",
                "Name",
                "Description",
                "Purpose",
                "Instructions",
                "TargetWords",
                "AgentID",
                "PromptID",
                "RunAsUserID",
                "ReaderRoleID",
                "BuilderRoleID",
                "OwnerApp",
                "MaxCostUSD",
                "MaxDurationSeconds",
                "MaxDepth",
                "MaxRecords",
                "IdentityMatchThreshold",
                "AllowPartialResults",
                "PolicyJSON",
                "Revision",
                "Status"
        )
    VALUES
        (
            v_new_id,
            p_entityid,
                p_typekey,
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_purpose,
                CASE WHEN p_instructions_clear = true THEN NULL ELSE COALESCE(p_instructions, NULL) END,
                COALESCE(p_targetwords, 500),
                CASE WHEN p_agentid_clear = true THEN NULL ELSE COALESCE(p_agentid, NULL) END,
                CASE WHEN p_promptid_clear = true THEN NULL ELSE COALESCE(p_promptid, NULL) END,
                p_runasuserid,
                p_readerroleid,
                CASE WHEN p_builderroleid_clear = true THEN NULL ELSE COALESCE(p_builderroleid, NULL) END,
                COALESCE(p_ownerapp, 'MJ Core'),
                COALESCE(p_maxcostusd, 0.350000),
                COALESCE(p_maxdurationseconds, 60),
                COALESCE(p_maxdepth, 2),
                COALESCE(p_maxrecords, 50),
                COALESCE(p_identitymatchthreshold, 0.8500),
                COALESCE(p_allowpartialresults, FALSE),
                CASE WHEN p_policyjson_clear = true THEN NULL ELSE COALESCE(p_policyjson, NULL) END,
                COALESCE(p_revision, 1),
                COALESCE(p_status, 'Draft')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwRecordDigestTypes"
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
          AND p.proname = 'spCreateRecordDigestType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."RecordDigestType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."RecordDigestType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateRecordDigestType" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."RecordDigestType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordDigestType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateRecordDigestType" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."RecordDigestType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordDigestType" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Digest Types
-- Item: spUpdateRecordDigestType
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR RecordDigestType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateRecordDigestType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateRecordDigestType"(
    p_id UUID,
    p_entityid UUID DEFAULT NULL,
    p_typekey varchar(150) DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_purpose varchar(1000) DEFAULT NULL,
    p_instructions_clear boolean DEFAULT false,
    p_instructions TEXT DEFAULT NULL,
    p_targetwords int DEFAULT NULL,
    p_agentid_clear boolean DEFAULT false,
    p_agentid UUID DEFAULT NULL,
    p_promptid_clear boolean DEFAULT false,
    p_promptid UUID DEFAULT NULL,
    p_runasuserid UUID DEFAULT NULL,
    p_readerroleid UUID DEFAULT NULL,
    p_builderroleid_clear boolean DEFAULT false,
    p_builderroleid UUID DEFAULT NULL,
    p_ownerapp varchar(150) DEFAULT NULL,
    p_maxcostusd decimal(18, 6) DEFAULT NULL,
    p_maxdurationseconds int DEFAULT NULL,
    p_maxdepth int DEFAULT NULL,
    p_maxrecords int DEFAULT NULL,
    p_identitymatchthreshold decimal(5, 4) DEFAULT NULL,
    p_allowpartialresults BOOLEAN DEFAULT NULL,
    p_policyjson_clear boolean DEFAULT false,
    p_policyjson TEXT DEFAULT NULL,
    p_revision int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwRecordDigestTypes" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."RecordDigestType"
    SET
        "EntityID" = COALESCE(p_entityid, "EntityID"),
        "TypeKey" = COALESCE(p_typekey, "TypeKey"),
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "Purpose" = COALESCE(p_purpose, "Purpose"),
        "Instructions" = CASE WHEN p_instructions_clear = true THEN NULL ELSE COALESCE(p_instructions, "Instructions") END,
        "TargetWords" = COALESCE(p_targetwords, "TargetWords"),
        "AgentID" = CASE WHEN p_agentid_clear = true THEN NULL ELSE COALESCE(p_agentid, "AgentID") END,
        "PromptID" = CASE WHEN p_promptid_clear = true THEN NULL ELSE COALESCE(p_promptid, "PromptID") END,
        "RunAsUserID" = COALESCE(p_runasuserid, "RunAsUserID"),
        "ReaderRoleID" = COALESCE(p_readerroleid, "ReaderRoleID"),
        "BuilderRoleID" = CASE WHEN p_builderroleid_clear = true THEN NULL ELSE COALESCE(p_builderroleid, "BuilderRoleID") END,
        "OwnerApp" = COALESCE(p_ownerapp, "OwnerApp"),
        "MaxCostUSD" = COALESCE(p_maxcostusd, "MaxCostUSD"),
        "MaxDurationSeconds" = COALESCE(p_maxdurationseconds, "MaxDurationSeconds"),
        "MaxDepth" = COALESCE(p_maxdepth, "MaxDepth"),
        "MaxRecords" = COALESCE(p_maxrecords, "MaxRecords"),
        "IdentityMatchThreshold" = COALESCE(p_identitymatchthreshold, "IdentityMatchThreshold"),
        "AllowPartialResults" = COALESCE(p_allowpartialresults, "AllowPartialResults"),
        "PolicyJSON" = CASE WHEN p_policyjson_clear = true THEN NULL ELSE COALESCE(p_policyjson, "PolicyJSON") END,
        "Revision" = COALESCE(p_revision, "Revision"),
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
    SELECT * FROM "__mj"."vwRecordDigestTypes"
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
          AND p.proname = 'spUpdateRecordDigestType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."RecordDigestType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."RecordDigestType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRecordDigestType" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."RecordDigestType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "EntityID", "TypeKey", "Name", "Description", "Purpose", "Instructions", "TargetWords", "AgentID", "PromptID", "RunAsUserID", "ReaderRoleID", "BuilderRoleID", "OwnerApp", "MaxCostUSD", "MaxDurationSeconds", "MaxDepth", "MaxRecords", "IdentityMatchThreshold", "AllowPartialResults", "PolicyJSON", "Revision", "Status") ON TABLE "__mj"."RecordDigestType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRecordDigestType" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."RecordDigestType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "EntityID", "TypeKey", "Name", "Description", "Purpose", "Instructions", "TargetWords", "AgentID", "PromptID", "RunAsUserID", "ReaderRoleID", "BuilderRoleID", "OwnerApp", "MaxCostUSD", "MaxDurationSeconds", "MaxDepth", "MaxRecords", "IdentityMatchThreshold", "AllowPartialResults", "PolicyJSON", "Revision", "Status") ON TABLE "__mj"."RecordDigestType" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the RecordDigestType table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_record_digest_type"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_record_digest_type" ON "__mj"."RecordDigestType";

CREATE TRIGGER "trg_update_record_digest_type"
BEFORE UPDATE ON "__mj"."RecordDigestType"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_record_digest_type"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Digest Types
-- Item: spDeleteRecordDigestType
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR RecordDigestType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteRecordDigestType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteRecordDigestType"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."RecordDigestType"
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
          AND p.proname = 'spDeleteRecordDigestType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."RecordDigestType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."RecordDigestType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRecordDigestType" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."RecordDigestType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordDigestType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRecordDigestType" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."RecordDigestType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordDigestType" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Process Watermarks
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
          AND t.relname = 'RecordProcessWatermark'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordProcessID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_watermark_record_process_id"
            ON "__mj"."RecordProcessWatermark" ("RecordProcessID");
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
          AND t.relname = 'RecordProcessWatermark'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_watermark_entity_id"
            ON "__mj"."RecordProcessWatermark" ("EntityID");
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
          AND t.relname = 'RecordProcessWatermark'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RecordID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_watermark_record_id"
            ON "__mj"."RecordProcessWatermark" ("RecordID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Process Watermarks
-- Item: vwRecordProcessWatermarks
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Process Watermarks
-----               SCHEMA:      __mj
-----               BASE TABLE:  RecordProcessWatermark
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwRecordProcessWatermarks"
AS
SELECT
    r.*,
    MJRecordProcess_RecordProcessID."Name" AS "RecordProcess",
    MJEntity_EntityID."Name" AS "Entity"
FROM
    "__mj"."RecordProcessWatermark" AS r
LEFT OUTER JOIN
    "__mj"."RecordProcess" AS MJRecordProcess_RecordProcessID
  ON
    "r"."RecordProcessID" = MJRecordProcess_RecordProcessID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "r"."EntityID" = MJEntity_EntityID."ID"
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
    AND c.relname = 'vwRecordProcessWatermarks'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordProcessWatermarks', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordProcessWatermarks'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordProcessWatermarks');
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
        AND tc.relname = 'vwRecordProcessWatermarks'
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
                           AND tc.relname = 'vwRecordProcessWatermarks'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwRecordProcessWatermarks', v_target_owner_name) AS label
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
      '__mj', 'vwRecordProcessWatermarks', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwRecordProcessWatermarks" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwRecordProcessWatermarks', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordProcessWatermarks', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordProcessWatermarks'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordProcessWatermarks');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwRecordProcessWatermarks" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordProcessWatermarks" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordProcessWatermarks" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordProcessWatermarks" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordProcessWatermarks" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordProcessWatermarks" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordProcessWatermarks" TO "cdp_UI"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."RecordProcessWatermark" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwRecordProcessWatermarks'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_UI"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Process Watermarks
-- Item: spCreateRecordProcessWatermark
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR RecordProcessWatermark
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateRecordProcessWatermark'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateRecordProcessWatermark"(
    p_id UUID DEFAULT NULL,
    p_recordprocessid UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_recordid varchar(450) DEFAULT NULL,
    p_hash varchar(128) DEFAULT NULL,
    p_lastprocessedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwRecordProcessWatermarks" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."RecordProcessWatermark"
        (
            "ID",
            "RecordProcessID",
                "EntityID",
                "RecordID",
                "Hash",
                "LastProcessedAt"
        )
    VALUES
        (
            v_new_id,
            p_recordprocessid,
                p_entityid,
                p_recordid,
                p_hash,
                p_lastprocessedat
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwRecordProcessWatermarks"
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
          AND p.proname = 'spCreateRecordProcessWatermark'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."RecordProcessWatermark" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."RecordProcessWatermark" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateRecordProcessWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateRecordProcessWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Process Watermarks
-- Item: spUpdateRecordProcessWatermark
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR RecordProcessWatermark
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateRecordProcessWatermark'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateRecordProcessWatermark"(
    p_id UUID,
    p_recordprocessid UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_recordid varchar(450) DEFAULT NULL,
    p_hash varchar(128) DEFAULT NULL,
    p_lastprocessedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwRecordProcessWatermarks" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."RecordProcessWatermark"
    SET
        "RecordProcessID" = COALESCE(p_recordprocessid, "RecordProcessID"),
        "EntityID" = COALESCE(p_entityid, "EntityID"),
        "RecordID" = COALESCE(p_recordid, "RecordID"),
        "Hash" = COALESCE(p_hash, "Hash"),
        "LastProcessedAt" = COALESCE(p_lastprocessedat, "LastProcessedAt"),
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
    SELECT * FROM "__mj"."vwRecordProcessWatermarks"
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
          AND p.proname = 'spUpdateRecordProcessWatermark'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."RecordProcessWatermark" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."RecordProcessWatermark" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRecordProcessWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "RecordProcessID", "EntityID", "RecordID", "Hash", "LastProcessedAt") ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRecordProcessWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "RecordProcessID", "EntityID", "RecordID", "Hash", "LastProcessedAt") ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the RecordProcessWatermark table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_record_process_watermark"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_record_process_watermark" ON "__mj"."RecordProcessWatermark";

CREATE TRIGGER "trg_update_record_process_watermark"
BEFORE UPDATE ON "__mj"."RecordProcessWatermark"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_record_process_watermark"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Process Watermarks
-- Item: spDeleteRecordProcessWatermark
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR RecordProcessWatermark
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteRecordProcessWatermark'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteRecordProcessWatermark"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."RecordProcessWatermark"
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
          AND p.proname = 'spDeleteRecordProcessWatermark'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."RecordProcessWatermark" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."RecordProcessWatermark" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRecordProcessWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRecordProcessWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordProcessWatermark" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Processes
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
          AND t.relname = 'RecordProcess'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CategoryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_category_id"
            ON "__mj"."RecordProcess" ("CategoryID");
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
          AND t.relname = 'RecordProcess'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_entity_id"
            ON "__mj"."RecordProcess" ("EntityID");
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
          AND t.relname = 'RecordProcess'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ActionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_action_id"
            ON "__mj"."RecordProcess" ("ActionID");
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
          AND t.relname = 'RecordProcess'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_agent_id"
            ON "__mj"."RecordProcess" ("AgentID");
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
          AND t.relname = 'RecordProcess'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_prompt_id"
            ON "__mj"."RecordProcess" ("PromptID");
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
          AND t.relname = 'RecordProcess'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ScopeViewID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_scope_view_id"
            ON "__mj"."RecordProcess" ("ScopeViewID");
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
          AND t.relname = 'RecordProcess'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ScopeListID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_scope_list_id"
            ON "__mj"."RecordProcess" ("ScopeListID");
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
          AND t.relname = 'RecordProcess'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RedactionModeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_redaction_mode_id"
            ON "__mj"."RecordProcess" ("RedactionModeID");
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
          AND t.relname = 'RecordProcess'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'WorkQueueTopicID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_work_queue_topic_id"
            ON "__mj"."RecordProcess" ("WorkQueueTopicID");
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
          AND t.relname = 'RecordProcess'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'WorkQueueSubscriptionID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_work_queue_subscription_id"
            ON "__mj"."RecordProcess" ("WorkQueueSubscriptionID");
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
          AND t.relname = 'RecordProcess'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RunAsUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_record_process_run_as_user_id"
            ON "__mj"."RecordProcess" ("RunAsUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Processes
-- Item: vwRecordProcesses
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Record Processes
-----               SCHEMA:      __mj
-----               BASE TABLE:  RecordProcess
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwRecordProcesses"
AS
SELECT
    r.*,
    MJRecordProcessCategory_CategoryID."Name" AS "Category",
    MJEntity_EntityID."Name" AS "Entity",
    MJAction_ActionID."Name" AS "Action",
    MJAIAgent_AgentID."Name" AS "Agent",
    MJAIPrompt_PromptID."Name" AS "Prompt",
    MJUserView_ScopeViewID."Name" AS "ScopeView",
    MJList_ScopeListID."Name" AS "ScopeList",
    MJRedactionMode_RedactionModeID."Name" AS "RedactionMode",
    MJWorkQueueTopic_WorkQueueTopicID."Name" AS "WorkQueueTopic",
    MJWorkQueueSubscription_WorkQueueSubscriptionID."Name" AS "WorkQueueSubscription",
    MJUser_RunAsUserID."Name" AS "RunAsUser"
FROM
    "__mj"."RecordProcess" AS r
LEFT OUTER JOIN
    "__mj"."RecordProcessCategory" AS MJRecordProcessCategory_CategoryID
  ON
    "r"."CategoryID" = MJRecordProcessCategory_CategoryID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_EntityID
  ON
    "r"."EntityID" = MJEntity_EntityID."ID"
LEFT OUTER JOIN
    "__mj"."Action" AS MJAction_ActionID
  ON
    "r"."ActionID" = MJAction_ActionID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_AgentID
  ON
    "r"."AgentID" = MJAIAgent_AgentID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_PromptID
  ON
    "r"."PromptID" = MJAIPrompt_PromptID."ID"
LEFT OUTER JOIN
    "__mj"."UserView" AS MJUserView_ScopeViewID
  ON
    "r"."ScopeViewID" = MJUserView_ScopeViewID."ID"
LEFT OUTER JOIN
    "__mj"."List" AS MJList_ScopeListID
  ON
    "r"."ScopeListID" = MJList_ScopeListID."ID"
LEFT OUTER JOIN
    "__mj"."RedactionMode" AS MJRedactionMode_RedactionModeID
  ON
    "r"."RedactionModeID" = MJRedactionMode_RedactionModeID."ID"
LEFT OUTER JOIN
    "__mj"."WorkQueueTopic" AS MJWorkQueueTopic_WorkQueueTopicID
  ON
    "r"."WorkQueueTopicID" = MJWorkQueueTopic_WorkQueueTopicID."ID"
LEFT OUTER JOIN
    "__mj"."WorkQueueSubscription" AS MJWorkQueueSubscription_WorkQueueSubscriptionID
  ON
    "r"."WorkQueueSubscriptionID" = MJWorkQueueSubscription_WorkQueueSubscriptionID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_RunAsUserID
  ON
    "r"."RunAsUserID" = MJUser_RunAsUserID."ID"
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
    AND c.relname = 'vwRecordProcesses'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordProcesses', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordProcesses'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordProcesses');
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
        AND tc.relname = 'vwRecordProcesses'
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
                           AND tc.relname = 'vwRecordProcesses'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwRecordProcesses', v_target_owner_name) AS label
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
      '__mj', 'vwRecordProcesses', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwRecordProcesses" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwRecordProcesses', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwRecordProcesses', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwRecordProcesses'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwRecordProcesses');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwRecordProcesses" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordProcesses" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordProcesses" FROM "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwRecordProcesses" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordProcesses" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordProcesses" TO "cdp_Integration"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwRecordProcesses" TO "cdp_UI"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."RecordProcess" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwRecordProcesses'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordProcess" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordProcess" TO "cdp_Integration"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."RecordProcess" TO "cdp_UI"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Processes
-- Item: spCreateRecordProcess
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR RecordProcess
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateRecordProcess'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateRecordProcess"(
    p_id UUID DEFAULT NULL,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_worktype varchar(20) DEFAULT NULL,
    p_actionid_clear boolean DEFAULT false,
    p_actionid UUID DEFAULT NULL,
    p_agentid_clear boolean DEFAULT false,
    p_agentid UUID DEFAULT NULL,
    p_promptid_clear boolean DEFAULT false,
    p_promptid UUID DEFAULT NULL,
    p_scopetype varchar(20) DEFAULT NULL,
    p_scopeviewid_clear boolean DEFAULT false,
    p_scopeviewid UUID DEFAULT NULL,
    p_scopelistid_clear boolean DEFAULT false,
    p_scopelistid UUID DEFAULT NULL,
    p_scopefilter_clear boolean DEFAULT false,
    p_scopefilter TEXT DEFAULT NULL,
    p_onchangeenabled BOOLEAN DEFAULT NULL,
    p_onchangeinvocationtype_clear boolean DEFAULT false,
    p_onchangeinvocationtype varchar(30) DEFAULT NULL,
    p_onchangefilter_clear boolean DEFAULT false,
    p_onchangefilter TEXT DEFAULT NULL,
    p_scheduleenabled BOOLEAN DEFAULT NULL,
    p_cronexpression_clear boolean DEFAULT false,
    p_cronexpression varchar(120) DEFAULT NULL,
    p_timezone_clear boolean DEFAULT false,
    p_timezone varchar(100) DEFAULT NULL,
    p_ondemandenabled BOOLEAN DEFAULT NULL,
    p_inputmapping_clear boolean DEFAULT false,
    p_inputmapping TEXT DEFAULT NULL,
    p_outputmapping_clear boolean DEFAULT false,
    p_outputmapping TEXT DEFAULT NULL,
    p_skipunchanged BOOLEAN DEFAULT NULL,
    p_watermarkstrategy_clear boolean DEFAULT false,
    p_watermarkstrategy varchar(20) DEFAULT NULL,
    p_batchsize_clear boolean DEFAULT false,
    p_batchsize int DEFAULT NULL,
    p_maxconcurrency_clear boolean DEFAULT false,
    p_maxconcurrency int DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_challengerconfiguration_clear boolean DEFAULT false,
    p_challengerconfiguration TEXT DEFAULT NULL,
    p_redactionmodeid_clear boolean DEFAULT false,
    p_redactionmodeid UUID DEFAULT NULL,
    p_executionmode varchar(20) DEFAULT NULL,
    p_workqueuetopicid_clear boolean DEFAULT false,
    p_workqueuetopicid UUID DEFAULT NULL,
    p_workqueuesubscriptionid_clear boolean DEFAULT false,
    p_workqueuesubscriptionid UUID DEFAULT NULL,
    p_runasuserid_clear boolean DEFAULT false,
    p_runasuserid UUID DEFAULT NULL,
    p_runcostcapusd_clear boolean DEFAULT false,
    p_runcostcapusd decimal(18, 6) DEFAULT NULL,
    p_costcurrency varchar(10) DEFAULT NULL,
    p_schedulemode varchar(30) DEFAULT NULL,
    p_spreadslotseed_clear boolean DEFAULT false,
    p_spreadslotseed varchar(128) DEFAULT NULL,
    p_missedrunpolicy varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwRecordProcesses" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."RecordProcess"
        (
            "ID",
            "Name",
                "Description",
                "CategoryID",
                "EntityID",
                "Status",
                "WorkType",
                "ActionID",
                "AgentID",
                "PromptID",
                "ScopeType",
                "ScopeViewID",
                "ScopeListID",
                "ScopeFilter",
                "OnChangeEnabled",
                "OnChangeInvocationType",
                "OnChangeFilter",
                "ScheduleEnabled",
                "CronExpression",
                "Timezone",
                "OnDemandEnabled",
                "InputMapping",
                "OutputMapping",
                "SkipUnchanged",
                "WatermarkStrategy",
                "BatchSize",
                "MaxConcurrency",
                "Configuration",
                "ChallengerConfiguration",
                "RedactionModeID",
                "ExecutionMode",
                "WorkQueueTopicID",
                "WorkQueueSubscriptionID",
                "RunAsUserID",
                "RunCostCapUSD",
                "CostCurrency",
                "ScheduleMode",
                "SpreadSlotSeed",
                "MissedRunPolicy"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, NULL) END,
                p_entityid,
                COALESCE(p_status, 'Draft'),
                p_worktype,
                CASE WHEN p_actionid_clear = true THEN NULL ELSE COALESCE(p_actionid, NULL) END,
                CASE WHEN p_agentid_clear = true THEN NULL ELSE COALESCE(p_agentid, NULL) END,
                CASE WHEN p_promptid_clear = true THEN NULL ELSE COALESCE(p_promptid, NULL) END,
                p_scopetype,
                CASE WHEN p_scopeviewid_clear = true THEN NULL ELSE COALESCE(p_scopeviewid, NULL) END,
                CASE WHEN p_scopelistid_clear = true THEN NULL ELSE COALESCE(p_scopelistid, NULL) END,
                CASE WHEN p_scopefilter_clear = true THEN NULL ELSE COALESCE(p_scopefilter, NULL) END,
                COALESCE(p_onchangeenabled, FALSE),
                CASE WHEN p_onchangeinvocationtype_clear = true THEN NULL ELSE COALESCE(p_onchangeinvocationtype, NULL) END,
                CASE WHEN p_onchangefilter_clear = true THEN NULL ELSE COALESCE(p_onchangefilter, NULL) END,
                COALESCE(p_scheduleenabled, FALSE),
                CASE WHEN p_cronexpression_clear = true THEN NULL ELSE COALESCE(p_cronexpression, NULL) END,
                CASE WHEN p_timezone_clear = true THEN NULL ELSE COALESCE(p_timezone, 'UTC') END,
                COALESCE(p_ondemandenabled, TRUE),
                CASE WHEN p_inputmapping_clear = true THEN NULL ELSE COALESCE(p_inputmapping, NULL) END,
                CASE WHEN p_outputmapping_clear = true THEN NULL ELSE COALESCE(p_outputmapping, NULL) END,
                COALESCE(p_skipunchanged, TRUE),
                CASE WHEN p_watermarkstrategy_clear = true THEN NULL ELSE COALESCE(p_watermarkstrategy, NULL) END,
                CASE WHEN p_batchsize_clear = true THEN NULL ELSE COALESCE(p_batchsize, 100) END,
                CASE WHEN p_maxconcurrency_clear = true THEN NULL ELSE COALESCE(p_maxconcurrency, 1) END,
                CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, NULL) END,
                CASE WHEN p_challengerconfiguration_clear = true THEN NULL ELSE COALESCE(p_challengerconfiguration, NULL) END,
                CASE WHEN p_redactionmodeid_clear = true THEN NULL ELSE COALESCE(p_redactionmodeid, NULL) END,
                COALESCE(p_executionmode, 'InMemory'),
                CASE WHEN p_workqueuetopicid_clear = true THEN NULL ELSE COALESCE(p_workqueuetopicid, NULL) END,
                CASE WHEN p_workqueuesubscriptionid_clear = true THEN NULL ELSE COALESCE(p_workqueuesubscriptionid, NULL) END,
                CASE WHEN p_runasuserid_clear = true THEN NULL ELSE COALESCE(p_runasuserid, NULL) END,
                CASE WHEN p_runcostcapusd_clear = true THEN NULL ELSE COALESCE(p_runcostcapusd, NULL) END,
                COALESCE(p_costcurrency, 'USD'),
                COALESCE(p_schedulemode, 'Cron'),
                CASE WHEN p_spreadslotseed_clear = true THEN NULL ELSE COALESCE(p_spreadslotseed, NULL) END,
                COALESCE(p_missedrunpolicy, 'RunOnce')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwRecordProcesses"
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
          AND p.proname = 'spCreateRecordProcess'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."RecordProcess" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."RecordProcess" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateRecordProcess" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."RecordProcess" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordProcess" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateRecordProcess" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."RecordProcess" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordProcess" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Processes
-- Item: spUpdateRecordProcess
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR RecordProcess
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateRecordProcess'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateRecordProcess"(
    p_id UUID,
    p_name varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_categoryid_clear boolean DEFAULT false,
    p_categoryid UUID DEFAULT NULL,
    p_entityid UUID DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_worktype varchar(20) DEFAULT NULL,
    p_actionid_clear boolean DEFAULT false,
    p_actionid UUID DEFAULT NULL,
    p_agentid_clear boolean DEFAULT false,
    p_agentid UUID DEFAULT NULL,
    p_promptid_clear boolean DEFAULT false,
    p_promptid UUID DEFAULT NULL,
    p_scopetype varchar(20) DEFAULT NULL,
    p_scopeviewid_clear boolean DEFAULT false,
    p_scopeviewid UUID DEFAULT NULL,
    p_scopelistid_clear boolean DEFAULT false,
    p_scopelistid UUID DEFAULT NULL,
    p_scopefilter_clear boolean DEFAULT false,
    p_scopefilter TEXT DEFAULT NULL,
    p_onchangeenabled BOOLEAN DEFAULT NULL,
    p_onchangeinvocationtype_clear boolean DEFAULT false,
    p_onchangeinvocationtype varchar(30) DEFAULT NULL,
    p_onchangefilter_clear boolean DEFAULT false,
    p_onchangefilter TEXT DEFAULT NULL,
    p_scheduleenabled BOOLEAN DEFAULT NULL,
    p_cronexpression_clear boolean DEFAULT false,
    p_cronexpression varchar(120) DEFAULT NULL,
    p_timezone_clear boolean DEFAULT false,
    p_timezone varchar(100) DEFAULT NULL,
    p_ondemandenabled BOOLEAN DEFAULT NULL,
    p_inputmapping_clear boolean DEFAULT false,
    p_inputmapping TEXT DEFAULT NULL,
    p_outputmapping_clear boolean DEFAULT false,
    p_outputmapping TEXT DEFAULT NULL,
    p_skipunchanged BOOLEAN DEFAULT NULL,
    p_watermarkstrategy_clear boolean DEFAULT false,
    p_watermarkstrategy varchar(20) DEFAULT NULL,
    p_batchsize_clear boolean DEFAULT false,
    p_batchsize int DEFAULT NULL,
    p_maxconcurrency_clear boolean DEFAULT false,
    p_maxconcurrency int DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_challengerconfiguration_clear boolean DEFAULT false,
    p_challengerconfiguration TEXT DEFAULT NULL,
    p_redactionmodeid_clear boolean DEFAULT false,
    p_redactionmodeid UUID DEFAULT NULL,
    p_executionmode varchar(20) DEFAULT NULL,
    p_workqueuetopicid_clear boolean DEFAULT false,
    p_workqueuetopicid UUID DEFAULT NULL,
    p_workqueuesubscriptionid_clear boolean DEFAULT false,
    p_workqueuesubscriptionid UUID DEFAULT NULL,
    p_runasuserid_clear boolean DEFAULT false,
    p_runasuserid UUID DEFAULT NULL,
    p_runcostcapusd_clear boolean DEFAULT false,
    p_runcostcapusd decimal(18, 6) DEFAULT NULL,
    p_costcurrency varchar(10) DEFAULT NULL,
    p_schedulemode varchar(30) DEFAULT NULL,
    p_spreadslotseed_clear boolean DEFAULT false,
    p_spreadslotseed varchar(128) DEFAULT NULL,
    p_missedrunpolicy varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwRecordProcesses" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."RecordProcess"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "CategoryID" = CASE WHEN p_categoryid_clear = true THEN NULL ELSE COALESCE(p_categoryid, "CategoryID") END,
        "EntityID" = COALESCE(p_entityid, "EntityID"),
        "Status" = COALESCE(p_status, "Status"),
        "WorkType" = COALESCE(p_worktype, "WorkType"),
        "ActionID" = CASE WHEN p_actionid_clear = true THEN NULL ELSE COALESCE(p_actionid, "ActionID") END,
        "AgentID" = CASE WHEN p_agentid_clear = true THEN NULL ELSE COALESCE(p_agentid, "AgentID") END,
        "PromptID" = CASE WHEN p_promptid_clear = true THEN NULL ELSE COALESCE(p_promptid, "PromptID") END,
        "ScopeType" = COALESCE(p_scopetype, "ScopeType"),
        "ScopeViewID" = CASE WHEN p_scopeviewid_clear = true THEN NULL ELSE COALESCE(p_scopeviewid, "ScopeViewID") END,
        "ScopeListID" = CASE WHEN p_scopelistid_clear = true THEN NULL ELSE COALESCE(p_scopelistid, "ScopeListID") END,
        "ScopeFilter" = CASE WHEN p_scopefilter_clear = true THEN NULL ELSE COALESCE(p_scopefilter, "ScopeFilter") END,
        "OnChangeEnabled" = COALESCE(p_onchangeenabled, "OnChangeEnabled"),
        "OnChangeInvocationType" = CASE WHEN p_onchangeinvocationtype_clear = true THEN NULL ELSE COALESCE(p_onchangeinvocationtype, "OnChangeInvocationType") END,
        "OnChangeFilter" = CASE WHEN p_onchangefilter_clear = true THEN NULL ELSE COALESCE(p_onchangefilter, "OnChangeFilter") END,
        "ScheduleEnabled" = COALESCE(p_scheduleenabled, "ScheduleEnabled"),
        "CronExpression" = CASE WHEN p_cronexpression_clear = true THEN NULL ELSE COALESCE(p_cronexpression, "CronExpression") END,
        "Timezone" = CASE WHEN p_timezone_clear = true THEN NULL ELSE COALESCE(p_timezone, "Timezone") END,
        "OnDemandEnabled" = COALESCE(p_ondemandenabled, "OnDemandEnabled"),
        "InputMapping" = CASE WHEN p_inputmapping_clear = true THEN NULL ELSE COALESCE(p_inputmapping, "InputMapping") END,
        "OutputMapping" = CASE WHEN p_outputmapping_clear = true THEN NULL ELSE COALESCE(p_outputmapping, "OutputMapping") END,
        "SkipUnchanged" = COALESCE(p_skipunchanged, "SkipUnchanged"),
        "WatermarkStrategy" = CASE WHEN p_watermarkstrategy_clear = true THEN NULL ELSE COALESCE(p_watermarkstrategy, "WatermarkStrategy") END,
        "BatchSize" = CASE WHEN p_batchsize_clear = true THEN NULL ELSE COALESCE(p_batchsize, "BatchSize") END,
        "MaxConcurrency" = CASE WHEN p_maxconcurrency_clear = true THEN NULL ELSE COALESCE(p_maxconcurrency, "MaxConcurrency") END,
        "Configuration" = CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, "Configuration") END,
        "ChallengerConfiguration" = CASE WHEN p_challengerconfiguration_clear = true THEN NULL ELSE COALESCE(p_challengerconfiguration, "ChallengerConfiguration") END,
        "RedactionModeID" = CASE WHEN p_redactionmodeid_clear = true THEN NULL ELSE COALESCE(p_redactionmodeid, "RedactionModeID") END,
        "ExecutionMode" = COALESCE(p_executionmode, "ExecutionMode"),
        "WorkQueueTopicID" = CASE WHEN p_workqueuetopicid_clear = true THEN NULL ELSE COALESCE(p_workqueuetopicid, "WorkQueueTopicID") END,
        "WorkQueueSubscriptionID" = CASE WHEN p_workqueuesubscriptionid_clear = true THEN NULL ELSE COALESCE(p_workqueuesubscriptionid, "WorkQueueSubscriptionID") END,
        "RunAsUserID" = CASE WHEN p_runasuserid_clear = true THEN NULL ELSE COALESCE(p_runasuserid, "RunAsUserID") END,
        "RunCostCapUSD" = CASE WHEN p_runcostcapusd_clear = true THEN NULL ELSE COALESCE(p_runcostcapusd, "RunCostCapUSD") END,
        "CostCurrency" = COALESCE(p_costcurrency, "CostCurrency"),
        "ScheduleMode" = COALESCE(p_schedulemode, "ScheduleMode"),
        "SpreadSlotSeed" = CASE WHEN p_spreadslotseed_clear = true THEN NULL ELSE COALESCE(p_spreadslotseed, "SpreadSlotSeed") END,
        "MissedRunPolicy" = COALESCE(p_missedrunpolicy, "MissedRunPolicy"),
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
    SELECT * FROM "__mj"."vwRecordProcesses"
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
          AND p.proname = 'spUpdateRecordProcess'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."RecordProcess" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."RecordProcess" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRecordProcess" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."RecordProcess" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "CategoryID", "EntityID", "Status", "WorkType", "ActionID", "AgentID", "PromptID", "ScopeType", "ScopeViewID", "ScopeListID", "ScopeFilter", "OnChangeEnabled", "OnChangeInvocationType", "OnChangeFilter", "ScheduleEnabled", "CronExpression", "Timezone", "OnDemandEnabled", "InputMapping", "OutputMapping", "SkipUnchanged", "WatermarkStrategy", "BatchSize", "MaxConcurrency", "Configuration", "ChallengerConfiguration", "RedactionModeID", "ExecutionMode", "WorkQueueTopicID", "WorkQueueSubscriptionID", "RunAsUserID", "RunCostCapUSD", "CostCurrency", "ScheduleMode", "SpreadSlotSeed", "MissedRunPolicy") ON TABLE "__mj"."RecordProcess" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateRecordProcess" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."RecordProcess" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "CategoryID", "EntityID", "Status", "WorkType", "ActionID", "AgentID", "PromptID", "ScopeType", "ScopeViewID", "ScopeListID", "ScopeFilter", "OnChangeEnabled", "OnChangeInvocationType", "OnChangeFilter", "ScheduleEnabled", "CronExpression", "Timezone", "OnDemandEnabled", "InputMapping", "OutputMapping", "SkipUnchanged", "WatermarkStrategy", "BatchSize", "MaxConcurrency", "Configuration", "ChallengerConfiguration", "RedactionModeID", "ExecutionMode", "WorkQueueTopicID", "WorkQueueSubscriptionID", "RunAsUserID", "RunCostCapUSD", "CostCurrency", "ScheduleMode", "SpreadSlotSeed", "MissedRunPolicy") ON TABLE "__mj"."RecordProcess" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the RecordProcess table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_record_process"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_record_process" ON "__mj"."RecordProcess";

CREATE TRIGGER "trg_update_record_process"
BEFORE UPDATE ON "__mj"."RecordProcess"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_record_process"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Record Processes
-- Item: spDeleteRecordProcess
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR RecordProcess
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteRecordProcess'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteRecordProcess"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."RecordProcess"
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
          AND p.proname = 'spDeleteRecordProcess'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."RecordProcess" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."RecordProcess" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRecordProcess" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."RecordProcess" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordProcess" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteRecordProcess" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."RecordProcess" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."RecordProcess" TO "cdp_Integration"';
    END IF;
END $$;
