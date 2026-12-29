-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612250100__v6.3.x__Unified_Inbox_Core_Primitive.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================= */
/* MemberJunction Unified Inbox v3 — Core Primitive Schema Migration (Final DDL) */
/* Target file: migrations/v6/V202612250100__v6.3.x__Unified_Inbox_Core_Primitive.sql */
/* Paired PG:   migrations-pg/v6/V202612250100__v6.3.x__Unified_Inbox_Core_Primitive.pg.sql */
/*              (generated deterministically via `mj migrate convert --split --bake-codegen`) */
/* Conventions enforced (migrations/CLAUDE.md & .mj-standards.json): */
/*   - Plain DDL + sp_addextendedproperty only (no IF OBJECT_ID / existence guards). */
/*   - COLLATE SQL_Latin1_General_CP1_CI_AS on every NVARCHAR column. */
/*   - Human-readable spaced CHECK values (readable-status-values standard). */
/*   - UNIQUEIDENTIFIER PKs with DEFAULT (NEWSEQUENTIALID()). */
/*   - __mj_CreatedAt / __mj_UpdatedAt and single-column FK indexes owned by CodeGen. */
/*   - Only composite / unique / filtered indexes authored here. */
/*   - All 4 plugin axes modeled uniformly as MJ Type Tables + @RegisterClass: */
/*       1. InboxChannelType     (BaseInboxChannelProvider) */
/*       2. InboxEntityResolver  (BaseInboxEntityResolver) */
/*       3. InboxPromotionSink   (BaseInboxPromotionSink) */
/*       4. InboxAgentExtension  (BaseInboxAgentExtension — strictly above primitive) */
/*   - Hierarchical Org + User categories modeled in InboxCategory (MJ: Inbox Categories). */
/*   - Thread tagging uses MJ's native MJ: Tags & MJ: Tagged Items (zero TagsJSON blob). */
/*   - Polymorphic FK: InboxEntityLink.TargetRecordID -> TargetEntityID declared in metadata. */
/*   - Operational tables configured with TrackRecordChanges=0, AllowCaching=0, */
/*     and strict principal/owner RLS in the CodeGen/metadata tail. */
/* ============================================================================= */
/* ----------------------------------------------------------------------------- */
/* 1. InboxChannelType (MJ: Inbox Channel Types) — Axis 1 Plugin Registry */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."InboxChannelType" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "Name" VARCHAR(100) NOT NULL,
  "DisplayName" VARCHAR(150) NOT NULL,
  "Description" TEXT NULL,
  "DriverClass" VARCHAR(255) NOT NULL,
  "Category" VARCHAR(30) NOT NULL DEFAULT (
    'First Party'
  ),
  "AuthMode" VARCHAR(30) NOT NULL DEFAULT (
    'OAuth Delegated'
  ),
  "UserConnectedAccountTypeID" UUID NULL,
  "CapabilitiesJSON" TEXT NOT NULL,
  "Icon" VARCHAR(100) NULL,
  "BrandToken" VARCHAR(100) NULL,
  "DefaultRetentionDays" INT NOT NULL DEFAULT (
    90
  ),
  "MaxCacheDays" INT NOT NULL DEFAULT (
    180
  ),
  "ProviderDocsURL" VARCHAR(500) NULL,
  "IsActive" BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT "PK_InboxChannelType" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_InboxChannelType_Name" UNIQUE NULLS NOT DISTINCT (
    "Name"
  ),
  CONSTRAINT "UQ_InboxChannelType_DriverClass" UNIQUE NULLS NOT DISTINCT (
    "DriverClass"
  ),
  CONSTRAINT "FK_InboxChannelType_UserConnectedAccountType" FOREIGN KEY ("UserConnectedAccountTypeID") REFERENCES __mj."UserConnectedAccountType" (
    "ID"
  ),
  CONSTRAINT "CK_InboxChannelType_Category" CHECK ("Category" IN ('First Party', 'Open App', 'Custom')),
  CONSTRAINT "CK_InboxChannelType_AuthMode" CHECK ("AuthMode" IN (
    'OAuth Delegated',
    'OAuth Org Scoped',
    'Native MJ Auth',
    'Socket App Token',
    'Local Fixture',
    'Custom'
  )),
  CONSTRAINT "CK_InboxChannelType_DefaultRetentionDays" CHECK ("DefaultRetentionDays" >= 0),
  CONSTRAINT "CK_InboxChannelType_MaxCacheDays" CHECK ("MaxCacheDays" >= 0)
);

/* ----------------------------------------------------------------------------- */
/* 2. InboxAccount (MJ: Inbox Accounts) */
/*    Ties directly to My Connected Accounts (UserConnectedAccountID) or */
/*    Org-Shared Credentials (CredentialID) or Native Virtual MJ channels. */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."InboxAccount" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "ChannelTypeID" UUID NOT NULL,
  "OwnerUserID" UUID NULL,
  "UserConnectedAccountID" UUID NULL,
  "CredentialID" UUID NULL,
  "AccountScope" VARCHAR(30) NOT NULL DEFAULT (
    'Personal'
  ),
  "DisplayLabel" VARCHAR(200) NOT NULL,
  "AddressOrHandle" VARCHAR(320) NULL,
  "SyncCursorJSON" TEXT NULL,
  "SyncPolicyJSON" TEXT NULL,
  "HealthStatus" VARCHAR(30) NOT NULL DEFAULT (
    'Healthy'
  ),
  "LastSyncError" TEXT NULL,
  "LastSyncedAt" TIMESTAMPTZ NULL,
  "IsActive" BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT "PK_InboxAccount" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_InboxAccount_ChannelType" FOREIGN KEY ("ChannelTypeID") REFERENCES __mj."InboxChannelType" (
    "ID"
  ),
  CONSTRAINT "FK_InboxAccount_OwnerUser" FOREIGN KEY ("OwnerUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_InboxAccount_UserConnectedAccount" FOREIGN KEY ("UserConnectedAccountID") REFERENCES __mj."UserConnectedAccount" (
    "ID"
  ),
  CONSTRAINT "FK_InboxAccount_Credential" FOREIGN KEY ("CredentialID") REFERENCES __mj."Credential" (
    "ID"
  ),
  CONSTRAINT "CK_InboxAccount_AccountScope" CHECK ("AccountScope" IN ('Personal', 'Org Shared', 'Native Virtual')),
  CONSTRAINT "CK_InboxAccount_HealthStatus" CHECK ("HealthStatus" IN ('Healthy', 'Reauth Required', 'Throttled', 'Disconnected')),
  CONSTRAINT "CK_InboxAccount_OwnerRequiredForPersonal" CHECK ("AccountScope" <> 'Personal' OR NOT "OwnerUserID" IS NULL)
);

CREATE INDEX "IX_InboxAccount_OwnerUserID_IsActive" ON __mj."InboxAccount"("OwnerUserID", "IsActive")
WHERE
  NOT "OwnerUserID" IS NULL;

CREATE UNIQUE INDEX "UQ_InboxAccount_ConnectedAccount_ChannelType" ON __mj."InboxAccount"("UserConnectedAccountID", "ChannelTypeID") NULLS NOT DISTINCT
WHERE
  NOT "UserConnectedAccountID" IS NULL;

/* ----------------------------------------------------------------------------- */
/* 3. InboxCategory (MJ: Inbox Categories) */
/*    Hierarchical standard (OwnerUserID IS NULL) and user-custom */
/*    (OwnerUserID IS NOT NULL) inbox categories dynamically injected into the */
/*    swappable `Inbox: Categorize & Prioritize Message` AI prompt. */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."InboxCategory" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "Name" VARCHAR(100) NOT NULL,
  "Description" VARCHAR(500) NULL,
  "ParentID" UUID NULL,
  "Icon" VARCHAR(100) NULL,
  "ColorToken" VARCHAR(50) NULL,
  "SortOrder" INT NOT NULL DEFAULT (
    0
  ),
  "OwnerUserID" UUID NULL,
  CONSTRAINT "PK_InboxCategory" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_InboxCategory_Parent" FOREIGN KEY ("ParentID") REFERENCES __mj."InboxCategory" (
    "ID"
  ),
  CONSTRAINT "FK_InboxCategory_OwnerUser" FOREIGN KEY ("OwnerUserID") REFERENCES __mj."User" (
    "ID"
  )
);

CREATE UNIQUE INDEX "UQ_InboxCategory_OrgName" ON __mj."InboxCategory"("Name") NULLS NOT DISTINCT
WHERE
  "OwnerUserID" IS NULL;

CREATE UNIQUE INDEX "UQ_InboxCategory_UserName" ON __mj."InboxCategory"("OwnerUserID", "Name") NULLS NOT DISTINCT
WHERE
  NOT "OwnerUserID" IS NULL;

/* ----------------------------------------------------------------------------- */
/* 4. InboxThread (MJ: Inbox Threads) */
/*    Unified principal-scoped conversation/thread header across all channels. */
/*    References InboxCategory via TriageCategoryID. */
/*    Uses MJ native MJ: Tags & MJ: Tagged Items for tagging (zero TagsJSON). */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."InboxThread" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "AccountID" UUID NOT NULL,
  "OwnerUserID" UUID NOT NULL,
  "ProviderThreadID" VARCHAR(450) NOT NULL,
  "Subject" VARCHAR(500) NULL,
  "Snippet" VARCHAR(1000) NULL,
  "LastMessageAt" TIMESTAMPTZ NOT NULL DEFAULT (
    NOW()
  ),
  "UnreadCount" INT NOT NULL DEFAULT (
    0
  ),
  "MessageCount" INT NOT NULL DEFAULT (
    0
  ),
  "IsRead" BOOLEAN NOT NULL DEFAULT FALSE,
  "IsArchived" BOOLEAN NOT NULL DEFAULT FALSE,
  "IsStarred" BOOLEAN NOT NULL DEFAULT FALSE,
  "NeedsReply" BOOLEAN NOT NULL DEFAULT FALSE,
  "SnoozedUntil" TIMESTAMPTZ NULL,
  "IsExternalAudience" BOOLEAN NOT NULL DEFAULT FALSE,
  "ExternalParticipantsJSON" TEXT NULL,
  "AssignedUserID" UUID NULL,
  "CollapsedCount" INT NOT NULL DEFAULT (
    0
  ),
  "TriageCategoryID" UUID NULL,
  "TriagePriority" VARCHAR(20) NULL,
  "TriageSummary" VARCHAR(1000) NULL,
  "TriagePromptRunID" UUID NULL,
  "PromotionState" VARCHAR(30) NOT NULL DEFAULT (
    'None'
  ),
  "DeletionState" VARCHAR(30) NOT NULL DEFAULT (
    'Active'
  ),
  "FirstConfirmAt" TIMESTAMPTZ NULL,
  "LegalHold" BOOLEAN NOT NULL DEFAULT FALSE,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Open'
  ),
  CONSTRAINT "PK_InboxThread" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_InboxThread_Account_ProviderThread" UNIQUE NULLS NOT DISTINCT (
    "AccountID",
    "ProviderThreadID"
  ),
  CONSTRAINT "FK_InboxThread_Account" FOREIGN KEY ("AccountID") REFERENCES __mj."InboxAccount" (
    "ID"
  ),
  CONSTRAINT "FK_InboxThread_OwnerUser" FOREIGN KEY ("OwnerUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_InboxThread_AssignedUser" FOREIGN KEY ("AssignedUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_InboxThread_TriageCategory" FOREIGN KEY ("TriageCategoryID") REFERENCES __mj."InboxCategory" (
    "ID"
  ),
  CONSTRAINT "FK_InboxThread_TriagePromptRun" FOREIGN KEY ("TriagePromptRunID") REFERENCES __mj."AIPromptRun" (
    "ID"
  ),
  CONSTRAINT "CK_InboxThread_TriagePriority" CHECK ("TriagePriority" IN ('Urgent', 'High', 'Normal', 'Low')),
  CONSTRAINT "CK_InboxThread_PromotionState" CHECK ("PromotionState" IN ('None', 'Private Link', 'Shared Snapshot')),
  CONSTRAINT "CK_InboxThread_DeletionState" CHECK ("DeletionState" IN ('Active', 'Hidden Pending Confirm', 'Purged')),
  CONSTRAINT "CK_InboxThread_Status" CHECK ("Status" IN ('Open', 'Archived', 'Snoozed', 'Trash')),
  CONSTRAINT "CK_InboxThread_UnreadCount" CHECK ("UnreadCount" >= 0),
  CONSTRAINT "CK_InboxThread_MessageCount" CHECK ("MessageCount" >= 0),
  CONSTRAINT "CK_InboxThread_CollapsedCount" CHECK ("CollapsedCount" >= 0)
);

CREATE INDEX "IX_InboxThread_OwnerUser_Status_LastMessageAt" ON __mj."InboxThread"("OwnerUserID", "Status", "LastMessageAt" DESC NULLS LAST)
WHERE
  "DeletionState" = 'Active';

/* ----------------------------------------------------------------------------- */
/* 5. InboxMessage (MJ: Inbox Messages) */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."InboxMessage" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "ThreadID" UUID NOT NULL,
  "AccountID" UUID NOT NULL,
  "OwnerUserID" UUID NOT NULL,
  "ProviderMessageID" VARCHAR(450) NOT NULL,
  "Direction" VARCHAR(20) NOT NULL DEFAULT (
    'Inbound'
  ),
  "MessageKind" VARCHAR(20) NOT NULL DEFAULT (
    'Original'
  ),
  "AuthoredBy" VARCHAR(30) NOT NULL DEFAULT (
    'External Sender'
  ),
  "SourceChannelKind" VARCHAR(30) NOT NULL DEFAULT (
    'Email'
  ),
  "SenderName" VARCHAR(255) NULL,
  "SenderAddress" VARCHAR(320) NULL,
  "RecipientsJSON" TEXT NULL,
  "Subject" VARCHAR(500) NULL,
  "BodyPlainText" TEXT NULL,
  "BodyHTML" TEXT NULL,
  "CanonicalDigest" VARCHAR(128) NULL,
  "AttachmentsJSON" TEXT NULL,
  "SentAt" TIMESTAMPTZ NULL,
  "ReceivedAt" TIMESTAMPTZ NULL,
  "IsRead" BOOLEAN NOT NULL DEFAULT FALSE,
  "IsDraft" BOOLEAN NOT NULL DEFAULT FALSE,
  "OutboxState" VARCHAR(20) NOT NULL DEFAULT (
    'None'
  ),
  "OutboxSendsAt" TIMESTAMPTZ NULL,
  "AudienceHash" VARCHAR(128) NULL,
  "ExternalAcknowledged" BOOLEAN NOT NULL DEFAULT FALSE,
  "InitiatedByAgentRunID" UUID NULL,
  "ActionExecutionLogID" UUID NULL,
  "ApprovalRequestID" UUID NULL,
  "GovernanceDecisionJSON" TEXT NULL,
  "MetadataJSON" TEXT NULL,
  CONSTRAINT "PK_InboxMessage" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_InboxMessage_Account_ProviderMessage" UNIQUE NULLS NOT DISTINCT (
    "AccountID",
    "ProviderMessageID"
  ),
  CONSTRAINT "FK_InboxMessage_Thread" FOREIGN KEY ("ThreadID") REFERENCES __mj."InboxThread" (
    "ID"
  ),
  CONSTRAINT "FK_InboxMessage_Account" FOREIGN KEY ("AccountID") REFERENCES __mj."InboxAccount" (
    "ID"
  ),
  CONSTRAINT "FK_InboxMessage_OwnerUser" FOREIGN KEY ("OwnerUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_InboxMessage_InitiatedByAgentRun" FOREIGN KEY ("InitiatedByAgentRunID") REFERENCES __mj."AIAgentRun" (
    "ID"
  ),
  CONSTRAINT "FK_InboxMessage_ActionExecutionLog" FOREIGN KEY ("ActionExecutionLogID") REFERENCES __mj."ActionExecutionLog" (
    "ID"
  ),
  CONSTRAINT "FK_InboxMessage_ApprovalRequest" FOREIGN KEY ("ApprovalRequestID") REFERENCES __mj."AIAgentRequest" (
    "ID"
  ),
  CONSTRAINT "CK_InboxMessage_Direction" CHECK ("Direction" IN ('Inbound', 'Outbound')),
  CONSTRAINT "CK_InboxMessage_MessageKind" CHECK ("MessageKind" IN ('Original', 'Reply', 'Reply All', 'Forward', 'Draft')),
  CONSTRAINT "CK_InboxMessage_AuthoredBy" CHECK ("AuthoredBy" IN (
    'Human',
    'Agent Draft Unedited',
    'Agent Draft Edited',
    'Agent Auto Send',
    'External Sender'
  )),
  CONSTRAINT "CK_InboxMessage_SourceChannelKind" CHECK ("SourceChannelKind" IN (
    'Email',
    'Calendar',
    'Slack',
    'Teams',
    'Collaboration',
    'Shared Mailbox',
    'Community',
    'Portal',
    'Ticket',
    'Other'
  )),
  CONSTRAINT "CK_InboxMessage_OutboxState" CHECK ("OutboxState" IN ('None', 'Queued Undo', 'Sent', 'Cancelled', 'Pending Approval'))
);

CREATE INDEX "IX_InboxMessage_ThreadID_ReceivedAt" ON __mj."InboxMessage"("ThreadID", "ReceivedAt" ASC);

CREATE INDEX "IX_InboxMessage_OutboxState_SendsAt" ON __mj."InboxMessage"("OutboxState", "OutboxSendsAt" ASC)
WHERE
  "OutboxState" = 'Queued Undo';

/* ----------------------------------------------------------------------------- */
/* 6. InboxEntityResolver (MJ: Inbox Entity Resolvers) — Axis 2 Plugin Registry */
/*    Classic MJ Type Table + DriverClass registry for BaseInboxEntityResolver */
/*    (e.g., DeterministicT0 built-in $0 resolver, optional BizApps/AI resolvers). */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."InboxEntityResolver" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "Name" VARCHAR(100) NOT NULL,
  "Description" VARCHAR(500) NULL,
  "DriverClass" VARCHAR(255) NOT NULL,
  "Priority" INT NOT NULL DEFAULT (
    100
  ),
  "IsEnabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "ConfigurationJSON" TEXT NULL,
  CONSTRAINT "PK_InboxEntityResolver" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_InboxEntityResolver_Name" UNIQUE NULLS NOT DISTINCT (
    "Name"
  ),
  CONSTRAINT "UQ_InboxEntityResolver_DriverClass" UNIQUE NULLS NOT DISTINCT (
    "DriverClass"
  )
);

/* ----------------------------------------------------------------------------- */
/* 7. InboxPromotionSink (MJ: Inbox Promotion Sinks) — Axis 3 Plugin Registry */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."InboxPromotionSink" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "Name" VARCHAR(100) NOT NULL,
  "DisplayName" VARCHAR(150) NOT NULL,
  "Description" TEXT NULL,
  "DriverClass" VARCHAR(255) NOT NULL,
  "TargetEntitiesJSON" TEXT NULL,
  "SupportsRedaction" BOOLEAN NOT NULL DEFAULT TRUE,
  "SupportsWORM" BOOLEAN NOT NULL DEFAULT FALSE,
  "IsActive" BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT "PK_InboxPromotionSink" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_InboxPromotionSink_Name" UNIQUE NULLS NOT DISTINCT (
    "Name"
  ),
  CONSTRAINT "UQ_InboxPromotionSink_DriverClass" UNIQUE NULLS NOT DISTINCT (
    "DriverClass"
  )
);

/* ----------------------------------------------------------------------------- */
/* 8. InboxEntityLink (MJ: Inbox Entity Links) */
/*    Principal-bound inline T0 entity self-links, owner-only Private Link */
/*    attachments, and team-visible redacted Shared Snapshot promotions. */
/*    References InboxEntityResolver via ResolverID (zero raw DriverClass string). */
/*    Polymorphic FK: TargetRecordID -> TargetEntityID (declared in metadata). */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."InboxEntityLink" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "ThreadID" UUID NOT NULL,
  "MessageID" UUID NULL,
  "ResolvedForUserID" UUID NOT NULL,
  "TargetEntityID" UUID NOT NULL,
  "TargetRecordID" VARCHAR(450) NOT NULL,
  "TargetDisplayName" VARCHAR(255) NULL,
  "LinkKind" VARCHAR(30) NOT NULL DEFAULT (
    'Inline T0'
  ),
  "ResolverID" UUID NOT NULL,
  "TextQuoteAnchorJSON" TEXT NULL,
  "Confidence" DECIMAL(5, 4) NOT NULL DEFAULT (
    1.0000
  ),
  "State" VARCHAR(20) NOT NULL DEFAULT (
    'Active'
  ),
  "PromotionSinkID" UUID NULL,
  "SinkRecordID" VARCHAR(450) NULL,
  "RedactedSnapshotText" TEXT NULL,
  "RedactionsJSON" TEXT NULL,
  "PreflightWarningsJSON" TEXT NULL,
  "PromotedAt" TIMESTAMPTZ NULL,
  CONSTRAINT "PK_InboxEntityLink" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_InboxEntityLink_Thread" FOREIGN KEY ("ThreadID") REFERENCES __mj."InboxThread" (
    "ID"
  ),
  CONSTRAINT "FK_InboxEntityLink_Message" FOREIGN KEY ("MessageID") REFERENCES __mj."InboxMessage" (
    "ID"
  ),
  CONSTRAINT "FK_InboxEntityLink_ResolvedForUser" FOREIGN KEY ("ResolvedForUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_InboxEntityLink_TargetEntity" FOREIGN KEY ("TargetEntityID") REFERENCES __mj."Entity" (
    "ID"
  ),
  CONSTRAINT "FK_InboxEntityLink_Resolver" FOREIGN KEY ("ResolverID") REFERENCES __mj."InboxEntityResolver" (
    "ID"
  ),
  CONSTRAINT "FK_InboxEntityLink_PromotionSink" FOREIGN KEY ("PromotionSinkID") REFERENCES __mj."InboxPromotionSink" (
    "ID"
  ),
  CONSTRAINT "CK_InboxEntityLink_LinkKind" CHECK ("LinkKind" IN ('Inline T0', 'Private Link', 'Shared Snapshot')),
  CONSTRAINT "CK_InboxEntityLink_State" CHECK ("State" IN ('Active', 'Confirmed', 'Dismissed', 'Corrected', 'Retracted')),
  CONSTRAINT "CK_InboxEntityLink_Confidence" CHECK ("Confidence" >= 0.0000 AND "Confidence" <= 1.0000)
);

CREATE INDEX "IX_InboxEntityLink_TargetEntity_Record_Kind" ON __mj."InboxEntityLink"("TargetEntityID", "TargetRecordID", "LinkKind");

CREATE INDEX "IX_InboxEntityLink_Thread_ResolvedForUser" ON __mj."InboxEntityLink"("ThreadID", "ResolvedForUserID");

/* ----------------------------------------------------------------------------- */
/* 9. InboxRule (MJ: Inbox Rules) */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."InboxRule" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "OwnerUserID" UUID NULL,
  "Scope" VARCHAR(20) NOT NULL DEFAULT (
    'User'
  ),
  "Name" VARCHAR(150) NOT NULL,
  "Description" VARCHAR(500) NULL,
  "Priority" INT NOT NULL DEFAULT (
    100
  ),
  "ConditionsJSON" TEXT NOT NULL,
  "ActionsJSON" TEXT NOT NULL,
  "IsActive" BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT "PK_InboxRule" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_InboxRule_OwnerUser" FOREIGN KEY ("OwnerUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "CK_InboxRule_Scope" CHECK ("Scope" IN ('User', 'Org Default', 'Org Lock')),
  CONSTRAINT "CK_InboxRule_OwnerRequiredForUserScope" CHECK ("Scope" <> 'User' OR NOT "OwnerUserID" IS NULL)
);

CREATE INDEX "IX_InboxRule_Scope_Owner_Priority" ON __mj."InboxRule"("Scope", "OwnerUserID", "Priority" ASC)
WHERE
  "IsActive" = TRUE;

/* ----------------------------------------------------------------------------- */
/* 10. InboxAgentExtension (MJ: Inbox Agent Extensions) — Axis 4 Plugin Registry */
/*     Strictly ABOVE the primitive. Default IsEnabled = 0 (0px AI chrome at rest). */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."InboxAgentExtension" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "Name" VARCHAR(100) NOT NULL,
  "DisplayName" VARCHAR(150) NOT NULL,
  "Description" TEXT NULL,
  "DriverClass" VARCHAR(255) NOT NULL,
  "AIAgentID" UUID NULL,
  "UISlotsJSON" TEXT NOT NULL,
  "SubscribedEventsJSON" TEXT NOT NULL,
  "RequiredScopesJSON" TEXT NOT NULL,
  "Priority" INT NOT NULL DEFAULT (
    100
  ),
  "IsEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
  CONSTRAINT "PK_InboxAgentExtension" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_InboxAgentExtension_Name" UNIQUE NULLS NOT DISTINCT (
    "Name"
  ),
  CONSTRAINT "UQ_InboxAgentExtension_DriverClass" UNIQUE NULLS NOT DISTINCT (
    "DriverClass"
  ),
  CONSTRAINT "FK_InboxAgentExtension_AIAgent" FOREIGN KEY ("AIAgentID") REFERENCES __mj."AIAgent" (
    "ID"
  )
);

/* ----------------------------------------------------------------------------- */
/* 11. InboxGovernancePolicy (MJ: Inbox Governance Policies) */
/*     3-Tier Monotonic Governance & Inbox Configuration: */
/*       Tier 1: Organization -> Tier 2: Department / Role -> Tier 3: User */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."InboxGovernancePolicy" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "Name" VARCHAR(150) NOT NULL,
  "Description" VARCHAR(500) NULL,
  "ScopeLevel" VARCHAR(20) NOT NULL DEFAULT (
    'Organization'
  ),
  "RoleID" UUID NULL,
  "UserID" UUID NULL,
  "DepartmentKey" VARCHAR(150) NULL,
  "Priority" INT NOT NULL DEFAULT (
    100
  ),
  "AllowExternalAutoSend" BOOLEAN NOT NULL DEFAULT FALSE,
  "AllowInternalAutoSend" BOOLEAN NOT NULL DEFAULT FALSE,
  "AllowAgentDrafting" BOOLEAN NOT NULL DEFAULT TRUE,
  "RequireApprovalForExternal" BOOLEAN NOT NULL DEFAULT TRUE,
  "MaxAutoSendsPerHour" INT NOT NULL DEFAULT (
    0
  ),
  "UndoWindowSeconds" INT NOT NULL DEFAULT (
    10
  ),
  "ReadDwellMs" INT NOT NULL DEFAULT (
    1500
  ),
  "BusyChatCollapseThreshold" INT NOT NULL DEFAULT (
    5
  ),
  "BodyRetentionDays" INT NOT NULL DEFAULT (
    90
  ),
  "AllowedChannelTypeIDsJSON" TEXT NULL,
  "EnableAITriage" BOOLEAN NOT NULL DEFAULT FALSE,
  "DefaultTriagePromptID" UUID NULL,
  "DefaultDraftPromptID" UUID NULL,
  "DefaultEntityLinkPromptID" UUID NULL,
  "ConfigJSON" TEXT NULL,
  "IsActive" BOOLEAN NOT NULL DEFAULT TRUE,
  CONSTRAINT "PK_InboxGovernancePolicy" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_InboxGovernancePolicy_Role" FOREIGN KEY ("RoleID") REFERENCES __mj."Role" (
    "ID"
  ),
  CONSTRAINT "FK_InboxGovernancePolicy_User" FOREIGN KEY ("UserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_InboxGovernancePolicy_DefaultTriagePrompt" FOREIGN KEY ("DefaultTriagePromptID") REFERENCES __mj."AIPrompt" (
    "ID"
  ),
  CONSTRAINT "FK_InboxGovernancePolicy_DefaultDraftPrompt" FOREIGN KEY ("DefaultDraftPromptID") REFERENCES __mj."AIPrompt" (
    "ID"
  ),
  CONSTRAINT "FK_InboxGovernancePolicy_DefaultEntityLinkPrompt" FOREIGN KEY ("DefaultEntityLinkPromptID") REFERENCES __mj."AIPrompt" (
    "ID"
  ),
  CONSTRAINT "CK_InboxGovernancePolicy_ScopeLevel" CHECK ("ScopeLevel" IN ('Organization', 'Department', 'Role', 'User')),
  CONSTRAINT "CK_InboxGovernancePolicy_ScopeTarget" CHECK ((
    "ScopeLevel" = 'Organization'
    AND "RoleID" IS NULL
    AND "UserID" IS NULL
    AND "DepartmentKey" IS NULL
  )
  OR (
    "ScopeLevel" = 'Department'
    AND NOT "DepartmentKey" IS NULL
    AND "RoleID" IS NULL
    AND "UserID" IS NULL
  )
  OR (
    "ScopeLevel" = 'Role'
    AND NOT "RoleID" IS NULL
    AND "UserID" IS NULL
    AND "DepartmentKey" IS NULL
  )
  OR (
    "ScopeLevel" = 'User'
    AND NOT "UserID" IS NULL
    AND "RoleID" IS NULL
    AND "DepartmentKey" IS NULL
  )),
  CONSTRAINT "CK_InboxGovernancePolicy_MaxAutoSendsPerHour" CHECK ("MaxAutoSendsPerHour" >= 0),
  CONSTRAINT "CK_InboxGovernancePolicy_UndoWindowSeconds" CHECK ("UndoWindowSeconds" >= 0 AND "UndoWindowSeconds" <= 300),
  CONSTRAINT "CK_InboxGovernancePolicy_ReadDwellMs" CHECK ("ReadDwellMs" >= 0),
  CONSTRAINT "CK_InboxGovernancePolicy_BusyChatCollapseThreshold" CHECK ("BusyChatCollapseThreshold" >= 1),
  CONSTRAINT "CK_InboxGovernancePolicy_BodyRetentionDays" CHECK ("BodyRetentionDays" >= 0)
);

CREATE UNIQUE INDEX "UQ_InboxGovernancePolicy_ActiveOrg" ON __mj."InboxGovernancePolicy"("ScopeLevel") NULLS NOT DISTINCT
WHERE
  "ScopeLevel" = 'Organization' AND "IsActive" = TRUE;

CREATE UNIQUE INDEX "UQ_InboxGovernancePolicy_ActiveUser" ON __mj."InboxGovernancePolicy"("UserID") NULLS NOT DISTINCT
WHERE
  "ScopeLevel" = 'User' AND NOT "UserID" IS NULL AND "IsActive" = TRUE;

CREATE INDEX "IX_InboxGovernancePolicy_Scope_Active" ON __mj."InboxGovernancePolicy"("ScopeLevel", "IsActive", "Priority" ASC);

/* =====================================================================================
 * GENERATED CODE — DO NOT EDIT BELOW THIS LINE
 * =====================================================================================
 * Everything below was emitted by MemberJunction CodeGen against MJ_SWF_UnifiedInbox_20261224
 * for the 11 Unified Inbox v3 Core Primitive tables created above:
 *   - Entity inserts (with AllowCaching=0, TrackRecordChanges=0 on operational entities)
 *   - ApplicationEntity & EntityPermission inserts
 *   - EntityField inserts (apply-time MAX(Sequence)+1; base columns before virtual)
 *   - EntityFieldValue & ValueListType sync from CHECK constraints
 *   - EntityUniqueKey, EntityIndex, and FK index definitions
 *   - Special __mj_CreatedAt / __mj_UpdatedAt column DDL & generated base views
 *   - spCreate / spUpdate / spDelete CRUD stored procedures and role grants
 *
 * Do NOT edit below by hand. If the hand-written DDL above changes, re-run CodeGen
 * and replace this entire generated section.
 * ===================================================================================== */
/* SQL generated to create new entity MJ: Inbox Messages */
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
    '70907986-0493-4df3-bb58-f475214fabe3',
    'MJ: Inbox Messages',
    'Inbox Messages',
    'Individual message, draft, or queued outbound reply inside an InboxThread, including keyed HMAC anchor digest, 10s Server Undo Outbox tracking, External-Audience hash, and agent governance audit trail.',
    NULL,
    'InboxMessage',
    'vwInboxMessages',
    '__mj',
    TRUE,
    TRUE,
    FALSE,
    FALSE,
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
/* SQL generated to add entity MJ: Inbox Messages to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '70907986-0493-4df3-bb58-f475214fabe3',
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
/* SQL generated to add permission for entity MJ: Inbox Messages for role UI */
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
  CAST('70907986-0493-4df3-bb58-f475214fabe3' AS UUID),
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
      "EntityID" = CAST('70907986-0493-4df3-bb58-f475214fabe3' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Messages for role Developer */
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
  CAST('70907986-0493-4df3-bb58-f475214fabe3' AS UUID),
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
      "EntityID" = CAST('70907986-0493-4df3-bb58-f475214fabe3' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Messages for role Integration */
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
  CAST('70907986-0493-4df3-bb58-f475214fabe3' AS UUID),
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
      "EntityID" = CAST('70907986-0493-4df3-bb58-f475214fabe3' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Inbox Entity Resolvers */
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
    '4fef4c30-ee53-4e32-80dc-286d9c07e75a',
    'MJ: Inbox Entity Resolvers',
    'Inbox Entity Resolvers',
    'Metadata type table registering pluggable Inbox entity-linking resolvers resolved via ClassFactory(BaseInboxEntityResolver, DriverClass), executing strictly under principal RLS/FLS.',
    NULL,
    'InboxEntityResolver',
    'vwInboxEntityResolvers',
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
/* SQL generated to add entity MJ: Inbox Entity Resolvers to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '4fef4c30-ee53-4e32-80dc-286d9c07e75a',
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
/* SQL generated to add permission for entity MJ: Inbox Entity Resolvers for role UI */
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
  CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS UUID),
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
      "EntityID" = CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Entity Resolvers for role Developer */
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
  CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS UUID),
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
      "EntityID" = CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Entity Resolvers for role Integration */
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
  CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS UUID),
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
      "EntityID" = CAST('4fef4c30-ee53-4e32-80dc-286d9c07e75a' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Inbox Promotion Sinks */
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
    '2971f8e0-adbd-4037-aa1f-4dbd7b89f70d',
    'MJ: Inbox Promotion Sinks',
    'Inbox Promotion Sinks',
    'Metadata registry of pluggable Attach-to-Record promotion sinks resolved via ClassFactory(BaseInboxPromotionSink, DriverClass).',
    NULL,
    'InboxPromotionSink',
    'vwInboxPromotionSinks',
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
/* SQL generated to add entity MJ: Inbox Promotion Sinks to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '2971f8e0-adbd-4037-aa1f-4dbd7b89f70d',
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
/* SQL generated to add permission for entity MJ: Inbox Promotion Sinks for role UI */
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
  CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS UUID),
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
      "EntityID" = CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Promotion Sinks for role Developer */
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
  CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS UUID),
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
      "EntityID" = CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Promotion Sinks for role Integration */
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
  CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS UUID),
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
      "EntityID" = CAST('2971f8e0-adbd-4037-aa1f-4dbd7b89f70d' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Inbox Entity Links */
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
    'fc27a550-5abc-44dd-a4d8-681547ec45e8',
    'MJ: Inbox Entity Links',
    'Inbox Entity Links',
    'Principal-bound inline T0 entity self-links, owner-only Private Link bindings, and team-visible click-to-redact Shared Snapshot promotions connecting Inbox threads to MJ business records.',
    NULL,
    'InboxEntityLink',
    'vwInboxEntityLinks',
    '__mj',
    TRUE,
    TRUE,
    FALSE,
    FALSE,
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
/* SQL generated to add entity MJ: Inbox Entity Links to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'fc27a550-5abc-44dd-a4d8-681547ec45e8',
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
/* SQL generated to add permission for entity MJ: Inbox Entity Links for role UI */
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
  CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS UUID),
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
      "EntityID" = CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Entity Links for role Developer */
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
  CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS UUID),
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
      "EntityID" = CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Entity Links for role Integration */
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
  CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS UUID),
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
      "EntityID" = CAST('fc27a550-5abc-44dd-a4d8-681547ec45e8' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Inbox Rules */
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
    'b4838040-5c2f-4d48-b4b9-d3af08ef6f47',
    'MJ: Inbox Rules',
    'Inbox Rules',
    'Deterministic zero-AI inbox automation rules (filter -> categorize, tag via MJ: Tagged Items, prioritize, collapse, snooze, archive, or auto-link) evaluated in priority order.',
    NULL,
    'InboxRule',
    'vwInboxRules',
    '__mj',
    TRUE,
    TRUE,
    FALSE,
    FALSE,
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
/* SQL generated to add entity MJ: Inbox Rules to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'b4838040-5c2f-4d48-b4b9-d3af08ef6f47',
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
/* SQL generated to add permission for entity MJ: Inbox Rules for role UI */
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
  CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS UUID),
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
      "EntityID" = CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Rules for role Developer */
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
  CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS UUID),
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
      "EntityID" = CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Rules for role Integration */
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
  CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS UUID),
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
      "EntityID" = CAST('b4838040-5c2f-4d48-b4b9-d3af08ef6f47' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Inbox Agent Extensions */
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
    '41135d66-6af2-4fd1-8561-90ce5e37eb5c',
    'MJ: Inbox Agent Extensions',
    'Inbox Agent Extensions',
    'Opt-in registry of agent extensions attaching strictly above the Unified Inbox primitive via UI Contribution Slots, Principal-Scoped Tools, and Event Hooks (default disabled -> 0px AI chrome).',
    NULL,
    'InboxAgentExtension',
    'vwInboxAgentExtensions',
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
/* SQL generated to add entity MJ: Inbox Agent Extensions to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '41135d66-6af2-4fd1-8561-90ce5e37eb5c',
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
/* SQL generated to add permission for entity MJ: Inbox Agent Extensions for role UI */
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
  CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS UUID),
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
      "EntityID" = CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Agent Extensions for role Developer */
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
  CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS UUID),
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
      "EntityID" = CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Agent Extensions for role Integration */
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
  CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS UUID),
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
      "EntityID" = CAST('41135d66-6af2-4fd1-8561-90ce5e37eb5c' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Inbox Governance Policies */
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
    '00047fdd-0029-4ffa-8f7b-f17aff34355e',
    'MJ: Inbox Governance Policies',
    'Inbox Governance Policies',
    '3-tier monotonic governance policy and Inbox configuration (Organization -> Department/Role -> User). Lower tiers may tighten restrictions or pick preferences within upper ceilings, never weaken upper-tier prohibitions.',
    NULL,
    'InboxGovernancePolicy',
    'vwInboxGovernancePolicies',
    '__mj',
    TRUE,
    TRUE,
    FALSE,
    FALSE,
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
/* SQL generated to add entity MJ: Inbox Governance Policies to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '00047fdd-0029-4ffa-8f7b-f17aff34355e',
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
/* SQL generated to add permission for entity MJ: Inbox Governance Policies for role UI */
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
  CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS UUID),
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
      "EntityID" = CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Governance Policies for role Developer */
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
  CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS UUID),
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
      "EntityID" = CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Governance Policies for role Integration */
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
  CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS UUID),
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
      "EntityID" = CAST('00047fdd-0029-4ffa-8f7b-f17aff34355e' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Inbox Channel Types */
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
    '6f39480f-4906-4558-941f-29f431b3ba3e',
    'MJ: Inbox Channel Types',
    'Inbox Channel Types',
    'Metadata type table registering first-party, OpenApp, and custom Unified Inbox channel provider plugins resolved via ClassFactory(BaseInboxChannelProvider, DriverClass).',
    NULL,
    'InboxChannelType',
    'vwInboxChannelTypes',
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
/* SQL generated to add entity MJ: Inbox Channel Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '6f39480f-4906-4558-941f-29f431b3ba3e',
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
/* SQL generated to add permission for entity MJ: Inbox Channel Types for role UI */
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
  CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS UUID),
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
      "EntityID" = CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Channel Types for role Developer */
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
  CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS UUID),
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
      "EntityID" = CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Channel Types for role Integration */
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
  CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS UUID),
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
      "EntityID" = CAST('6f39480f-4906-4558-941f-29f431b3ba3e' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Inbox Accounts */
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
    '732c52c9-e214-4011-9292-83c0bfbeb87d',
    'MJ: Inbox Accounts',
    'Inbox Accounts',
    'User-owned, org-shared, or native virtual channel accounts bound into the Unified Inbox sync spine. Ties directly to MJ: User Connected Accounts when using delegated OAuth; never stores raw OAuth tokens.',
    NULL,
    'InboxAccount',
    'vwInboxAccounts',
    '__mj',
    TRUE,
    TRUE,
    FALSE,
    FALSE,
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
/* SQL generated to add entity MJ: Inbox Accounts to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '732c52c9-e214-4011-9292-83c0bfbeb87d',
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
/* SQL generated to add permission for entity MJ: Inbox Accounts for role UI */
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
  CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS UUID),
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
      "EntityID" = CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Accounts for role Developer */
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
  CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS UUID),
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
      "EntityID" = CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Accounts for role Integration */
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
  CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS UUID),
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
      "EntityID" = CAST('732c52c9-e214-4011-9292-83c0bfbeb87d' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Inbox Categories */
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
    'a693997f-a5b9-4b0c-9b74-62fce91131cd',
    'MJ: Inbox Categories',
    'Inbox Categories',
    'Hierarchical metadata table of standard org/BizApp-shipped (OwnerUserID IS NULL) and user-custom (OwnerUserID IS NOT NULL) Inbox triage categories, injected dynamically into the swappable triage AI prompt.',
    NULL,
    'InboxCategory',
    'vwInboxCategories',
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
/* SQL generated to add entity MJ: Inbox Categories to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'a693997f-a5b9-4b0c-9b74-62fce91131cd',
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
/* SQL generated to add permission for entity MJ: Inbox Categories for role UI */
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
  CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS UUID),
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
      "EntityID" = CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Categories for role Developer */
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
  CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS UUID),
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
      "EntityID" = CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Categories for role Integration */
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
  CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS UUID),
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
      "EntityID" = CAST('a693997f-a5b9-4b0c-9b74-62fce91131cd' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Inbox Threads */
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
    '42acaeef-0dcc-4a2c-b974-388634ae3c5f',
    'MJ: Inbox Threads',
    'Inbox Threads',
    'Principal-scoped unified conversation thread spanning mail, calendar, chat, collaboration spaces, and OpenApp channels. Tagged natively via MJ: Tags and MJ: Tagged Items.',
    NULL,
    'InboxThread',
    'vwInboxThreads',
    '__mj',
    TRUE,
    TRUE,
    FALSE,
    FALSE,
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
/* SQL generated to add entity MJ: Inbox Threads to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '42acaeef-0dcc-4a2c-b974-388634ae3c5f',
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
/* SQL generated to add permission for entity MJ: Inbox Threads for role UI */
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
  CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS UUID),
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
      "EntityID" = CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Threads for role Developer */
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
  CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS UUID),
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
      "EntityID" = CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Inbox Threads for role Integration */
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
  CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS UUID),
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
      "EntityID" = CAST('42acaeef-0dcc-4a2c-b974-388634ae3c5f' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
ALTER TABLE __mj."InboxEntityResolver"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxEntityResolver */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxEntityResolver */
UPDATE __mj."InboxEntityResolver" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'InboxEntityResolver' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxEntityResolver" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxEntityResolver" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxEntityResolver"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxEntityResolver */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxEntityResolver */
UPDATE __mj."InboxEntityResolver" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'InboxEntityResolver' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxEntityResolver" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxEntityResolver" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxChannelType"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxChannelType */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxChannelType */
UPDATE __mj."InboxChannelType" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'InboxChannelType' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxChannelType" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxChannelType" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxChannelType"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxChannelType */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxChannelType */
UPDATE __mj."InboxChannelType" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'InboxChannelType' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxChannelType" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxChannelType" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxThread"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxThread */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxThread */
UPDATE __mj."InboxThread" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'InboxThread' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxThread" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxThread" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxThread"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxThread */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxThread */
UPDATE __mj."InboxThread" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'InboxThread' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxThread" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxThread" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxPromotionSink"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxPromotionSink */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxPromotionSink */
UPDATE __mj."InboxPromotionSink" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'InboxPromotionSink' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxPromotionSink" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxPromotionSink" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxPromotionSink"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxPromotionSink */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxPromotionSink */
UPDATE __mj."InboxPromotionSink" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'InboxPromotionSink' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxPromotionSink" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxPromotionSink" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxCategory"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxCategory */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxCategory */
UPDATE __mj."InboxCategory" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'InboxCategory' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxCategory" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxCategory" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxCategory"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxCategory */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxCategory */
UPDATE __mj."InboxCategory" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'InboxCategory' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxCategory" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxCategory" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxEntityLink"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxEntityLink */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxEntityLink */
UPDATE __mj."InboxEntityLink" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'InboxEntityLink' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxEntityLink" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxEntityLink" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxEntityLink"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxEntityLink */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxEntityLink */
UPDATE __mj."InboxEntityLink" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'InboxEntityLink' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxEntityLink" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxEntityLink" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxAccount"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxAccount */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxAccount */
UPDATE __mj."InboxAccount" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'InboxAccount' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxAccount" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxAccount" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxAccount"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxAccount */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxAccount */
UPDATE __mj."InboxAccount" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'InboxAccount' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxAccount" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxAccount" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxAgentExtension"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxAgentExtension */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxAgentExtension */
UPDATE __mj."InboxAgentExtension" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'InboxAgentExtension' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxAgentExtension" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxAgentExtension" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxAgentExtension"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxAgentExtension */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxAgentExtension */
UPDATE __mj."InboxAgentExtension" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'InboxAgentExtension' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxAgentExtension" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxAgentExtension" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxRule"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxRule */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxRule */
UPDATE __mj."InboxRule" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'InboxRule' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxRule" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxRule" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxRule"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxRule */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxRule */
UPDATE __mj."InboxRule" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'InboxRule' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxRule" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxRule" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxGovernancePolicy"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxGovernancePolicy */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxGovernancePolicy */
UPDATE __mj."InboxGovernancePolicy" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'InboxGovernancePolicy' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxGovernancePolicy" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxGovernancePolicy" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxGovernancePolicy"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxGovernancePolicy */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxGovernancePolicy */
UPDATE __mj."InboxGovernancePolicy" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'InboxGovernancePolicy' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxGovernancePolicy" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxGovernancePolicy" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxMessage"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxMessage */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.InboxMessage */
UPDATE __mj."InboxMessage" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'InboxMessage' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxMessage" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxMessage" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."InboxMessage"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxMessage */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.InboxMessage */
UPDATE __mj."InboxMessage" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'InboxMessage' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."InboxMessage" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."InboxMessage" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '22dd48a0-42cf-453a-ae20-2bdddf53bef9' OR ("EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('22dd48a0-42cf-453a-ae20-2bdddf53bef9', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' /* Entity: MJ: Inbox Entity Resolvers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c8c18741-a91f-4e76-baf8-f2e39f1c7b74' OR ("EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c8c18741-a91f-4e76-baf8-f2e39f1c7b74', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' /* Entity: MJ: Inbox Entity Resolvers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'), 'Name', 'Name', 'Canonical unique name of the entity resolver (e.g., Deterministic T0 Resolver).', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'be23c932-8aae-44ac-8a38-e3156ac76a75' OR ("EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('be23c932-8aae-44ac-8a38-e3156ac76a75', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' /* Entity: MJ: Inbox Entity Resolvers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'), 'Description', 'Description', 'Summary of matching strategy, entity scope, and cost characteristics for this resolver.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e13b17f8-3a5f-43b8-bdd2-6ea69db488e2' OR ("EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND "Name" = 'DriverClass')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e13b17f8-3a5f-43b8-bdd2-6ea69db488e2', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' /* Entity: MJ: Inbox Entity Resolvers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'), 'DriverClass', 'Driver Class', 'ClassFactory registration key implementing BaseInboxEntityResolver via @RegisterClass.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'df6133c9-f4f0-402d-a55f-b12f6fbc14ff' OR ("EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND "Name" = 'Priority')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('df6133c9-f4f0-402d-a55f-b12f6fbc14ff', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' /* Entity: MJ: Inbox Entity Resolvers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'), 'Priority', 'Priority', 'Execution priority order across active resolvers (lower numbers run first).', 'int', 4, 10, 0, FALSE, '(100)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e7718240-c51f-4dce-917a-d6c68d13f358' OR ("EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND "Name" = 'IsEnabled')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e7718240-c51f-4dce-917a-d6c68d13f358', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' /* Entity: MJ: Inbox Entity Resolvers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'), 'IsEnabled', 'Is Enabled', 'Whether this entity resolver is enabled for message hydration and self-linking passes.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd96d48e4-c9b5-4bf3-b93d-17029634c72d' OR ("EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND "Name" = 'ConfigurationJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d96d48e4-c9b5-4bf3-b93d-17029634c72d', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' /* Entity: MJ: Inbox Entity Resolvers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'), 'ConfigurationJSON', 'Configuration JSON', 'Optional JSON configuration controlling candidate entity sets, code regex patterns, or confidence thresholds.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e83a32c1-c1ed-4efa-9897-e1778c79aa27' OR ("EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e83a32c1-c1ed-4efa-9897-e1778c79aa27', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' /* Entity: MJ: Inbox Entity Resolvers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fb608e94-0481-47dd-aa49-bffa91edc63b' OR ("EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fb608e94-0481-47dd-aa49-bffa91edc63b', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' /* Entity: MJ: Inbox Entity Resolvers */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7f21f7e8-7ff8-4665-9c6e-94ca4ea8ab70' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7f21f7e8-7ff8-4665-9c6e-94ca4ea8ab70', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4392e7e0-001d-42d4-b7f7-41abbbab996a' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4392e7e0-001d-42d4-b7f7-41abbbab996a', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'Name', 'Name', 'Canonical unique name of the inbox channel type (e.g., Outlook, Teams Delegated Chat, MJ Collaboration, BizApps Community Forum).', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'da7ab9e2-309f-4e4f-bfc2-469a89703b12' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'DisplayName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('da7ab9e2-309f-4e4f-bfc2-469a89703b12', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'DisplayName', 'Display Name', 'Human-facing label rendered in the Inbox navigation rail and Connected Accounts registry.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1aa97f82-713f-4ff5-bd2a-8910a385b1ff' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1aa97f82-713f-4ff5-bd2a-8910a385b1ff', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'Description', 'Description', 'Optional administrative description of this channel plugin and its operating characteristics.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cdf90acc-1993-407f-a98b-99bea35e43a0' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'DriverClass')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cdf90acc-1993-407f-a98b-99bea35e43a0', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'DriverClass', 'Driver Class', 'ClassFactory registration key implementing BaseInboxChannelProvider via @RegisterClass.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c34bb1ce-88c5-412e-92cd-a10745aa429c' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'Category')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c34bb1ce-88c5-412e-92cd-a10745aa429c', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'Category', 'Category', 'Origin category of the channel plugin: First Party, Open App, or Custom.', 'nvarchar', 60, 0, 0, FALSE, 'First Party', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '426ac88b-c51a-40df-b815-fea2521db0be' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'AuthMode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('426ac88b-c51a-40df-b815-fea2521db0be', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'AuthMode', 'Auth Mode', 'Authentication model required by this channel: OAuth Delegated, OAuth Org Scoped, Native MJ Auth, Socket App Token, Local Fixture, or Custom.', 'nvarchar', 60, 0, 0, FALSE, 'OAuth Delegated', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f32c5fdc-0c7d-4c45-85d5-77e5d7663c5e' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'UserConnectedAccountTypeID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f32c5fdc-0c7d-4c45-85d5-77e5d7663c5e', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'UserConnectedAccountTypeID', 'User Connected Account Type ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'D549132E-82B8-4062-96F3-50064713610A', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5d1a4226-3300-4364-8249-c7b79da57364' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'CapabilitiesJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5d1a4226-3300-4364-8249-c7b79da57364', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'CapabilitiesJSON', 'Capabilities JSON', 'JSON capability contract declaring channel shape, read-state granularity, push transport, cache policy, deletion semantics, and external audience awareness.', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd493b8d7-f9e6-4086-acd4-4db440abaf37' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'Icon')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d493b8d7-f9e6-4086-acd4-4db440abaf37', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'Icon', 'Icon', 'FontAwesome icon class or semantic channel icon identifier displayed in Inbox surfaces.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '04cb33a4-2ff4-4d52-9f73-749946eeb5d5' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'BrandToken')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('04cb33a4-2ff4-4d52-9f73-749946eeb5d5', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'BrandToken', 'Brand Token', 'CSS semantic design token name (e.g., --mj-inbox-channel-outlook) for tasteful channel micro-accenting.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fbda57e3-4458-4025-8606-9c479ee9a8ee' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'DefaultRetentionDays')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fbda57e3-4458-4025-8606-9c479ee9a8ee', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'DefaultRetentionDays', 'Default Retention Days', 'Default encrypted body cache retention window in days (0 for native no-cache MJ channels).', 'int', 4, 10, 0, FALSE, '(90)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f8df2c69-40d4-4e57-ba1b-3fd06502c965' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'MaxCacheDays')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f8df2c69-40d4-4e57-ba1b-3fd06502c965', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'MaxCacheDays', 'Max Cache Days', 'Hard ceiling on body cache retention in days enforced by provider policy or terms of service.', 'int', 4, 10, 0, FALSE, '(180)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '55f1ddcb-c71c-4d44-8fa6-26dac128f798' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'ProviderDocsURL')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('55f1ddcb-c71c-4d44-8fa6-26dac128f798', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'ProviderDocsURL', 'Provider Docs URL', 'Documentation URL for configuring or extending this channel provider.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9f8a22cf-eb42-4f3a-a4bb-76eeca59b3e3' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'IsActive')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9f8a22cf-eb42-4f3a-a4bb-76eeca59b3e3', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'IsActive', 'Is Active', 'Whether this channel type is active and available for account provisioning and sync.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7cb41346-d326-4404-974d-1134dcf32483' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7cb41346-d326-4404-974d-1134dcf32483', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3b733e8b-e5b3-466c-9648-6fd7a6403cbb' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3b733e8b-e5b3-466c-9648-6fd7a6403cbb', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2bad81bc-5513-4ef7-969d-890993660244' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2bad81bc-5513-4ef7-969d-890993660244', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'af050841-99d9-417b-8369-0c0e9d88f98a' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'AccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('af050841-99d9-417b-8369-0c0e9d88f98a', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'AccountID', 'Account ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '732C52C9-E214-4011-9292-83C0BFBEB87D', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b2bf4f4f-c59a-4049-8075-804fd8b6d8b6' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b2bf4f4f-c59a-4049-8075-804fd8b6d8b6', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'OwnerUserID', 'Owner User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'be678764-d5a7-4bdb-99d2-d6715c6e6ee4' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'ProviderThreadID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('be678764-d5a7-4bdb-99d2-d6715c6e6ee4', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'ProviderThreadID', 'Provider Thread ID', 'Immutable provider-assigned thread or conversation identifier scoped to AccountID.', 'nvarchar', 900, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6d3ceb52-3ce0-4925-b7fe-771059f7c55f' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'Subject')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6d3ceb52-3ce0-4925-b7fe-771059f7c55f', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'Subject', 'Subject', 'Display subject or channel conversation title.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4aa1508c-4e90-4b14-a24e-82c71ed5132a' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'Snippet')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4aa1508c-4e90-4b14-a24e-82c71ed5132a', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'Snippet', 'Snippet', 'Short plain-text preview snippet of the latest message in the thread.', 'nvarchar', 2000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a2cabbb5-4dba-4e62-89ec-8c5d17204706' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'LastMessageAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a2cabbb5-4dba-4e62-89ec-8c5d17204706', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'LastMessageAt', 'Last Message At', 'Timestamp with offset of the most recent message in this thread, driving stream sort order.', 'datetimeoffset', 10, 34, 7, FALSE, 'sysdatetimeoffset()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ac76aef8-9766-400b-95b0-a1f5f06022bc' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'UnreadCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ac76aef8-9766-400b-95b0-a1f5f06022bc', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'UnreadCount', 'Unread Count', 'Number of unread messages currently in this thread for the owner.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '05d8fe8d-ffa0-4b54-9eaa-f656cec4dabc' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'MessageCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('05d8fe8d-ffa0-4b54-9eaa-f656cec4dabc', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'MessageCount', 'Message Count', 'Total number of messages hydrated or indexed in this thread.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'eec66535-84e1-4f88-a584-cfef1ab5e3c2' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'IsRead')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('eec66535-84e1-4f88-a584-cfef1ab5e3c2', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'IsRead', 'Is Read', 'Whether all rendered messages in the thread are marked read.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bd970b03-bc6b-451d-b4b3-e038a12dc83b' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'IsArchived')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bd970b03-bc6b-451d-b4b3-e038a12dc83b', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'IsArchived', 'Is Archived', 'Whether the thread has been archived out of the primary Inbox view.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ad4749ee-7aa4-4e5b-a197-5459789e981d' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'IsStarred')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ad4749ee-7aa4-4e5b-a197-5459789e981d', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'IsStarred', 'Is Starred', 'Whether the user starred/flagged this thread for quick recall.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'aa7a9b1f-c796-4ec0-a810-cb52182885a6' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'NeedsReply')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('aa7a9b1f-c796-4ec0-a810-cb52182885a6', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'NeedsReply', 'Needs Reply', 'Whether deterministic rules or optional triage flagged this thread as awaiting a reply.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '164ae1ac-0853-431d-ac05-5e9cdc5c7e0e' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'SnoozedUntil')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('164ae1ac-0853-431d-ac05-5e9cdc5c7e0e', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'SnoozedUntil', 'Snoozed Until', 'Optional timestamp until which a snoozed thread remains hidden from the active Inbox view.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '42b9dec0-4fc7-44b3-b4c9-da44d19712d1' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'IsExternalAudience')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('42b9dec0-4fc7-44b3-b4c9-da44d19712d1', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'IsExternalAudience', 'Is External Audience', 'Whether one or more participants are external to the organization, activating the External-Audience Guardrail.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '29b58ca9-c2cf-4d1e-b697-9bf258dead3e' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'ExternalParticipantsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('29b58ca9-c2cf-4d1e-b697-9bf258dead3e', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'ExternalParticipantsJSON', 'External Participants JSON', 'JSON array of external participant descriptors (name, email, organization) rendered in the External-Audience banner.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '311011d1-1776-4daf-9a46-339232abd8cd' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'AssignedUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('311011d1-1776-4daf-9a46-339232abd8cd', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'AssignedUserID', 'Assigned User ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '43f7869d-3c74-45d2-a795-c45251d5ff6d' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'CollapsedCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('43f7869d-3c74-45d2-a795-c45251d5ff6d', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'CollapsedCount', 'Collapsed Count', 'Count of low-noise messages folded under deterministic busy-chat restraint.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cee32f1a-67fd-41ef-b33b-49102541160d' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'TriageCategoryID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cee32f1a-67fd-41ef-b33b-49102541160d', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'TriageCategoryID', 'Triage Category ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '95dce02f-ba94-4cec-96f9-6dacf3183f41' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'TriagePriority')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('95dce02f-ba94-4cec-96f9-6dacf3183f41', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'TriagePriority', 'Triage Priority', 'Optional priority classification produced by triage: Urgent, High, Normal, or Low.', 'nvarchar', 40, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2db014c2-7275-4a92-84fc-323c0b999248' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'TriageSummary')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2db014c2-7275-4a92-84fc-323c0b999248', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'TriageSummary', 'Triage Summary', 'Optional concise summary of busy threads produced by the swappable MJ: AI Prompts triage pass.', 'nvarchar', 2000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '163c0298-9ffc-4b58-b842-fe37e8106820' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'TriagePromptRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('163c0298-9ffc-4b58-b842-fe37e8106820', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'TriagePromptRunID', 'Triage Prompt Run ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '7C1C98D0-3978-4CE8-8E3F-C90301E59767', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '77c6dc3d-251b-47f4-b5ae-05e59148c82e' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'PromotionState')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('77c6dc3d-251b-47f4-b5ae-05e59148c82e', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'PromotionState', 'Promotion State', 'Highest record-attachment governance state on this thread: None, Private Link, or Shared Snapshot.', 'nvarchar', 60, 0, 0, FALSE, 'None', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a4ea21f7-4e25-461e-85a2-50d93a7f713e' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'DeletionState')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a4ea21f7-4e25-461e-85a2-50d93a7f713e', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'DeletionState', 'Deletion State', 'Double-confirmed source deletion lifecycle state: Active, Hidden Pending Confirm, or Purged.', 'nvarchar', 60, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '19be20ec-9bbe-414e-b722-606f053547c9' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'FirstConfirmAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('19be20ec-9bbe-414e-b722-606f053547c9', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'FirstConfirmAt', 'First Confirm At', 'Timestamp of the first witnessed provider-not-found probe before the 24h second-confirmation purge window.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ac4303aa-e8ac-4ef3-ab30-3766580c4f11' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'LegalHold')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ac4303aa-e8ac-4ef3-ab30-3766580c4f11', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'LegalHold', 'Legal Hold', 'When set to 1, supersedes all TTL eviction, deletion sweeps, and disconnect purge paths.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3fcbf403-3c93-4e11-892e-4a55d601d9ff' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3fcbf403-3c93-4e11-892e-4a55d601d9ff', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'Status', 'Status', 'Operational mailbox bucket for this thread: Open, Archived, Snoozed, or Trash.', 'nvarchar', 40, 0, 0, FALSE, 'Open', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f1e82024-1727-4e69-93f0-972613695b13' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f1e82024-1727-4e69-93f0-972613695b13', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2a20b190-705b-489a-bfd1-3f67de590672' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2a20b190-705b-489a-bfd1-3f67de590672', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '034e7296-f1ba-4c69-adfb-6a99aade6660' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('034e7296-f1ba-4c69-adfb-6a99aade6660', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' /* Entity: MJ: Inbox Promotion Sinks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '808ee7aa-be76-4336-bf28-509f5ed6785e' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('808ee7aa-be76-4336-bf28-509f5ed6785e', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' /* Entity: MJ: Inbox Promotion Sinks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'), 'Name', 'Name', 'Canonical unique name of the promotion sink.', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '56c95d03-d431-4439-b5c6-16d460cb2b01' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "Name" = 'DisplayName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('56c95d03-d431-4439-b5c6-16d460cb2b01', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' /* Entity: MJ: Inbox Promotion Sinks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'), 'DisplayName', 'Display Name', 'Human-facing label rendered in the Attach-to-Record sink selector.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'be70987e-d1fc-415e-b2f4-0a267fd2513a' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('be70987e-d1fc-415e-b2f4-0a267fd2513a', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' /* Entity: MJ: Inbox Promotion Sinks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'), 'Description', 'Description', 'Description of where and how promoted immutable snapshots are persisted by this sink.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3ac644c2-0297-4f24-b147-171ef531ac41' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "Name" = 'DriverClass')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3ac644c2-0297-4f24-b147-171ef531ac41', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' /* Entity: MJ: Inbox Promotion Sinks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'), 'DriverClass', 'Driver Class', 'ClassFactory registration key implementing BaseInboxPromotionSink via @RegisterClass.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e7e9a402-985e-47a3-8292-29d7b1558179' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "Name" = 'TargetEntitiesJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e7e9a402-985e-47a3-8292-29d7b1558179', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' /* Entity: MJ: Inbox Promotion Sinks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'), 'TargetEntitiesJSON', 'Target Entities JSON', 'Optional JSON allowlist of target entity names supported by this sink (NULL allows any readable entity).', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '710d7097-7657-48af-a129-b9fae0465426' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "Name" = 'SupportsRedaction')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('710d7097-7657-48af-a129-b9fae0465426', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' /* Entity: MJ: Inbox Promotion Sinks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'), 'SupportsRedaction', 'Supports Redaction', 'Whether this sink supports click-to-redact TextQuoteAnchor redactions on promoted snapshots.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '89ef3369-288d-4466-9e96-c9e0ccbf09a6' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "Name" = 'SupportsWORM')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('89ef3369-288d-4466-9e96-c9e0ccbf09a6', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' /* Entity: MJ: Inbox Promotion Sinks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'), 'SupportsWORM', 'Supports WORM', 'Whether this sink enforces write-once-read-many archival retention semantics.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f95b54ee-5c6d-452c-a25c-c7ad3819b60f' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "Name" = 'IsActive')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f95b54ee-5c6d-452c-a25c-c7ad3819b60f', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' /* Entity: MJ: Inbox Promotion Sinks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'), 'IsActive', 'Is Active', 'Whether this promotion sink is active and selectable during Attach-to-Record flows.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'eca29104-7416-4405-9fda-4038c999323d' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('eca29104-7416-4405-9fda-4038c999323d', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' /* Entity: MJ: Inbox Promotion Sinks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f4841e0b-a9eb-4c55-a49c-d87d56208475' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f4841e0b-a9eb-4c55-a49c-d87d56208475', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' /* Entity: MJ: Inbox Promotion Sinks */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fbae8814-7cd4-41f6-86dc-246d8d900a87' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fbae8814-7cd4-41f6-86dc-246d8d900a87', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ee98b971-93e0-4c68-9e7b-d72e773ff713' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ee98b971-93e0-4c68-9e7b-d72e773ff713', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), 'Name', 'Name', 'Display name of the inbox category (e.g., Action Required, Waiting On, Member Inquiry, Deal / Renewal).', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6d0b2191-d4a3-4778-82d3-d504073eafe4' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6d0b2191-d4a3-4778-82d3-d504073eafe4', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), 'Description', 'Description', 'Classification criteria and description passed to triage rules and prompts so categorization stays crisp and consistent.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e879f9f4-7adc-4cdf-921b-57eaa38aa125' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = 'ParentID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e879f9f4-7adc-4cdf-921b-57eaa38aa125', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), 'ParentID', 'Parent ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '894e5975-62a1-4799-bd57-405f1972e912' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = 'Icon')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('894e5975-62a1-4799-bd57-405f1972e912', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), 'Icon', 'Icon', 'FontAwesome icon class rendered beside this category in filters and badges.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '95c6e365-3cd2-458e-8b52-3b5edb5735f7' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = 'ColorToken')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('95c6e365-3cd2-458e-8b52-3b5edb5735f7', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), 'ColorToken', 'Color Token', 'Semantic CSS design token name (e.g., --mj-status-warning, --mj-brand-primary) used for category accents.', 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fc037e81-473f-4620-ab68-fdf44c50f55d' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = 'SortOrder')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fc037e81-473f-4620-ab68-fdf44c50f55d', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), 'SortOrder', 'Sort Order', 'Display sort order within the category list (lower appears first).', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6d65dcb5-0fd8-485c-8df4-cab30b8719b9' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6d65dcb5-0fd8-485c-8df4-cab30b8719b9', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), 'OwnerUserID', 'Owner User ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '09518135-93e4-4751-bd22-75feea7fee01' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('09518135-93e4-4751-bd22-75feea7fee01', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3ca9f21d-4ac6-4773-b886-134789f0192f' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3ca9f21d-4ac6-4773-b886-134789f0192f', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '33cc92d5-aede-4eb4-828b-14db813f83d5' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('33cc92d5-aede-4eb4-828b-14db813f83d5', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '84f886e2-34c5-4902-b0c7-e0eafa15eeba' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'ThreadID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('84f886e2-34c5-4902-b0c7-e0eafa15eeba', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'ThreadID', 'Thread ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7719585a-dfb6-4dea-88d3-ce0f5b652741' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'MessageID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7719585a-dfb6-4dea-88d3-ce0f5b652741', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'MessageID', 'Message ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '70907986-0493-4DF3-BB58-F475214FABE3', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '46fcad68-4c6a-4239-95a2-5b78598505e4' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'ResolvedForUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('46fcad68-4c6a-4239-95a2-5b78598505e4', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'ResolvedForUserID', 'Resolved For User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '87a7e36b-c79f-42fe-9ff0-6bb2d8facb9f' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'TargetEntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('87a7e36b-c79f-42fe-9ff0-6bb2d8facb9f', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'TargetEntityID', 'Target Entity ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b6239eac-5dad-48d3-9868-052ac05d2510' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'TargetRecordID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b6239eac-5dad-48d3-9868-052ac05d2510', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'TargetRecordID', 'Target Record ID', 'Polymorphic target business record primary key paired with TargetEntityID (EntityIDFieldName declared in metadata).', 'nvarchar', 900, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2258b687-b3b3-484d-a753-362af870eb24' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'TargetDisplayName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2258b687-b3b3-484d-a753-362af870eb24', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'TargetDisplayName', 'Target Display Name', 'Cached display label of the linked target record; always re-verified under live RLS/FLS prior to rendering.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e50e3d3d-5d51-45c1-916e-e1f978d24d75' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'LinkKind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e50e3d3d-5d51-45c1-916e-e1f978d24d75', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'LinkKind', 'Link Kind', 'Visibility and binding tier: Inline T0 (owner overlay), Private Link (owner-only record pointer), or Shared Snapshot (immutable team record).', 'nvarchar', 60, 0, 0, FALSE, 'Inline T0', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '28bec94c-49fc-4d74-be9f-2e44ae8e8619' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'ResolverID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('28bec94c-49fc-4d74-be9f-2e44ae8e8619', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'ResolverID', 'Resolver ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7044f823-4f7f-4bfa-bc42-a40cc392789e' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'TextQuoteAnchorJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7044f823-4f7f-4bfa-bc42-a40cc392789e', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'TextQuoteAnchorJSON', 'Text Quote Anchor JSON', 'W3C TextQuoteAnchor JSON (Exact, Prefix, Suffix, and keyed HMAC-SHA-256 CanonicalDigest) surviving message edits via Reanchor().', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4e181465-b7e3-4e79-bd13-f78e42bed773' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'Confidence')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4e181465-b7e3-4e79-bd13-f78e42bed773', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'Confidence', 'Confidence', 'Normalized match confidence between 0.0000 and 1.0000.', 'decimal', 5, 5, 4, FALSE, '(1.0000)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd382e2f0-bc30-4bce-a8a5-1ccfbfb22582' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'State')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d382e2f0-bc30-4bce-a8a5-1ccfbfb22582', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'State', 'State', 'Link lifecycle and user feedback state: Active, Confirmed, Dismissed, Corrected, or Retracted.', 'nvarchar', 40, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '21236337-695d-4346-8000-7780684c057a' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'PromotionSinkID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('21236337-695d-4346-8000-7780684c057a', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'PromotionSinkID', 'Promotion Sink ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f326fc94-10a1-4fc1-87b3-f52c37ef8df9' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'SinkRecordID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f326fc94-10a1-4fc1-87b3-f52c37ef8df9', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'SinkRecordID', 'Sink Record ID', 'Record identifier returned by the target BaseInboxPromotionSink upon Shared Snapshot persistence.', 'nvarchar', 900, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fa0a51ba-7525-41f6-9ca7-68ce0b57a116' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'RedactedSnapshotText')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fa0a51ba-7525-41f6-9ca7-68ce0b57a116', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'RedactedSnapshotText', 'Redacted Snapshot Text', 'Immutable post-redaction snapshot body written for Shared Snapshot promotions (with owner inline links stripped).', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b02f9f26-0ab8-4fef-a62e-745ea84b0a55' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'RedactionsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b02f9f26-0ab8-4fef-a62e-745ea84b0a55', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'RedactionsJSON', 'Redactions JSON', 'JSON array of applied click-to-redact TextQuoteAnchor spans and replacement labels.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '31935eb3-0850-4e5a-969f-0cc3ea99e056' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'PreflightWarningsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('31935eb3-0850-4e5a-969f-0cc3ea99e056', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'PreflightWarningsJSON', 'Preflight Warnings JSON', 'JSON array of Pre-Flight governance scan findings (Blocking/Warning) and human acknowledgments recorded at promotion time.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '53e9bdb2-4fa9-4016-90dd-57456b5762e0' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'PromotedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('53e9bdb2-4fa9-4016-90dd-57456b5762e0', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'PromotedAt', 'Promoted At', 'Timestamp with offset when this link was promoted to a Shared Snapshot.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '229101e2-aeb2-4f35-8541-32ee8a8510b3' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('229101e2-aeb2-4f35-8541-32ee8a8510b3', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'daa72986-e7d6-4249-84b4-6163a8feb545' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('daa72986-e7d6-4249-84b4-6163a8feb545', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a1e27426-944b-40ea-b565-31d8ba9e51a5' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a1e27426-944b-40ea-b565-31d8ba9e51a5', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9294fb10-c737-4870-8502-7a5690cb29ad' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'ChannelTypeID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9294fb10-c737-4870-8502-7a5690cb29ad', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'ChannelTypeID', 'Channel Type ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '6F39480F-4906-4558-941F-29F431B3BA3E', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '98f01a22-a782-47cb-8d13-bb81bc8910aa' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('98f01a22-a782-47cb-8d13-bb81bc8910aa', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'OwnerUserID', 'Owner User ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6ff1b96c-cd74-4cde-8ca3-911eea60f1f2' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'UserConnectedAccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6ff1b96c-cd74-4cde-8ca3-911eea60f1f2', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'UserConnectedAccountID', 'User Connected Account ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'B37E9516-3933-4B91-899B-9B192F025C71', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '102914b4-b328-4b5e-bec2-7c88d43e65c3' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'CredentialID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('102914b4-b328-4b5e-bec2-7c88d43e65c3', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'CredentialID', 'Credential ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '105b8cf1-8ff6-4edd-90b1-b096bb6d3d0b' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'AccountScope')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('105b8cf1-8ff6-4edd-90b1-b096bb6d3d0b', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'AccountScope', 'Account Scope', 'Ownership scope of the account: Personal (owner-only), Org Shared (RBAC-governed shared mailbox/queue), or Native Virtual (native MJ Collaboration/OpenApp).', 'nvarchar', 60, 0, 0, FALSE, 'Personal', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b19189b6-e137-41cb-9993-9ae21cade001' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'DisplayLabel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b19189b6-e137-41cb-9993-9ae21cade001', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'DisplayLabel', 'Display Label', 'Human-readable label shown in the Inbox left rail and compose account selector.', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '657ecd51-e11d-4d98-bf0c-23bd973af0fc' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'AddressOrHandle')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('657ecd51-e11d-4d98-bf0c-23bd973af0fc', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'AddressOrHandle', 'Address Or Handle', 'Email address, workspace handle, or virtual channel identifier for this account.', 'nvarchar', 640, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3167e373-750f-4f50-9a6b-8b6b61d3de0a' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'SyncCursorJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3167e373-750f-4f50-9a6b-8b6b61d3de0a', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'SyncCursorJSON', 'Sync Cursor JSON', 'Provider-specific incremental delta sync cursor or watermark JSON.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cce684a1-8cb9-490f-ad7a-31718b7bed04' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'SyncPolicyJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cce684a1-8cb9-490f-ad7a-31718b7bed04', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'SyncPolicyJSON', 'Sync Policy JSON', 'Per-account sync options JSON (read-sync clamp, folder allowlist, local fixture path/source kind, cache TTL override).', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd11bb272-6e86-4e05-9292-9d90343eeacc' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'HealthStatus')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d11bb272-6e86-4e05-9292-9d90343eeacc', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'HealthStatus', 'Health Status', 'Current sync health status: Healthy, Reauth Required, Throttled, or Disconnected.', 'nvarchar', 60, 0, 0, FALSE, 'Healthy', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3dace963-e8de-4831-8577-10ff67b7377c' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'LastSyncError')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3dace963-e8de-4831-8577-10ff67b7377c', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'LastSyncError', 'Last Sync Error', 'Sanitized diagnostic error from the most recent failed sync attempt, if any.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e3bc04db-f4bf-44e9-b8a5-f9d5aa0b4535' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'LastSyncedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e3bc04db-f4bf-44e9-b8a5-f9d5aa0b4535', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'LastSyncedAt', 'Last Synced At', 'Timestamp with offset of the last successful incremental sync.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'be6e032b-c83d-4548-8d32-09059f06eed0' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'IsActive')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('be6e032b-c83d-4548-8d32-09059f06eed0', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'IsActive', 'Is Active', 'Whether this connected inbox account is active and participating in sync and stream queries.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6d123553-1684-44b6-8121-f14f05a24be2' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6d123553-1684-44b6-8121-f14f05a24be2', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ae5710c0-54dd-4ef1-a783-cc8e19109b6a' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ae5710c0-54dd-4ef1-a783-cc8e19109b6a', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9bf0a020-5caf-4a1c-8ea9-d92b3a7c6a2b' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9bf0a020-5caf-4a1c-8ea9-d92b3a7c6a2b', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd72b249b-54e6-4910-88e6-2ac91ef01350' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d72b249b-54e6-4910-88e6-2ac91ef01350', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'Name', 'Name', 'Canonical unique name of the inbox agent extension.', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fffef235-e6cb-4249-9072-2994b6afd274' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'DisplayName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fffef235-e6cb-4249-9072-2994b6afd274', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'DisplayName', 'Display Name', 'Human-facing extension title shown in the opt-in Agent Extensions menu.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3a6d4e4f-7833-4f69-ae56-8f0109c326b2' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3a6d4e4f-7833-4f69-ae56-8f0109c326b2', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'Description', 'Description', 'Description of what this agent extension contributes when explicitly enabled.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7fb1d672-d607-4bdc-96da-924f457cc079' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'DriverClass')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7fb1d672-d607-4bdc-96da-924f457cc079', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'DriverClass', 'Driver Class', 'ClassFactory registration key implementing BaseInboxAgentExtension via @RegisterClass.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fca054a9-217c-481e-a3b6-168183ebd5cd' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'AIAgentID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fca054a9-217c-481e-a3b6-168183ebd5cd', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'AIAgentID', 'AI Agent ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1a85b2f3-2ba5-4074-bbd5-ec1e33a7cc83' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'UISlotsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1a85b2f3-2ba5-4074-bbd5-ec1e33a7cc83', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'UISlotsJSON', 'UI Slots JSON', 'JSON array of UI Contribution Slots targeted by this extension (TopBannerSlot, InlineThreadSlot, RightRailSlot).', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3af390eb-af52-45b8-9776-9e97d3add1d2' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'SubscribedEventsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3af390eb-af52-45b8-9776-9e97d3add1d2', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'SubscribedEventsJSON', 'Subscribed Events JSON', 'JSON array of typed Inbox lifecycle events subscribed by this extension.', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '01eb2ae3-303e-4143-ae72-48b856e33726' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'RequiredScopesJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('01eb2ae3-303e-4143-ae72-48b856e33726', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'RequiredScopesJSON', 'Required Scopes JSON', 'JSON array of principal-scoped permission scopes requested by this extension (never permits bypassing server monotonic governance).', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9c0ee53b-a410-4266-964f-3c2d83ee378d' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'Priority')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9c0ee53b-a410-4266-964f-3c2d83ee378d', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'Priority', 'Priority', 'Slot rendering and event dispatch priority order (lower executes first).', 'int', 4, 10, 0, FALSE, '(100)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd8b17645-30ef-441d-81a7-4815bb815509' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'IsEnabled')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d8b17645-30ef-441d-81a7-4815bb815509', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'IsEnabled', 'Is Enabled', 'Opt-in enable switch (defaults to 0 so Pure Primitive renders 0px AI chrome when unused).', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0fb17f19-b924-4b50-bb74-76629a5812ae' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0fb17f19-b924-4b50-bb74-76629a5812ae', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'be5ef4fe-2f6d-4217-874d-cd9e35bb0ed2' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('be5ef4fe-2f6d-4217-874d-cd9e35bb0ed2', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd08abbaa-4074-4b29-a114-f7e05c1c8ab7' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d08abbaa-4074-4b29-a114-f7e05c1c8ab7', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2606d26a-d9bc-49ee-80d0-a34d3a226770' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2606d26a-d9bc-49ee-80d0-a34d3a226770', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), 'OwnerUserID', 'Owner User ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '484b364a-b71e-40a3-bbe7-2d061c51c7b3' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = 'Scope')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('484b364a-b71e-40a3-bbe7-2d061c51c7b3', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), 'Scope', 'Scope', 'Rule governance scope: User (personal), Org Default (overridable), or Org Lock (non-overridable).', 'nvarchar', 40, 0, 0, FALSE, 'User', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'dd0712f0-0121-4132-bbb2-856e147ed4dd' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('dd0712f0-0121-4132-bbb2-856e147ed4dd', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), 'Name', 'Name', 'Human-readable rule title displayed in the Deterministic Inbox Rules panel.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '14114600-a364-4425-9fb1-d7db200a6cea' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('14114600-a364-4425-9fb1-d7db200a6cea', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), 'Description', 'Description', 'Optional explanation of the rule purpose and trigger criteria.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '92475603-337a-468e-a060-33c96eeee1c7' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = 'Priority')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('92475603-337a-468e-a060-33c96eeee1c7', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), 'Priority', 'Priority', 'Deterministic evaluation order (lower numbers execute first).', 'int', 4, 10, 0, FALSE, '(100)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '20f3877c-62fa-493e-832c-35248219e111' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = 'ConditionsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('20f3877c-62fa-493e-832c-35248219e111', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), 'ConditionsJSON', 'Conditions JSON', 'Structured JSON predicate specification matching sender domain, channel type, subject, headers, or mention flags.', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a54516e2-fd8f-4e5e-8247-5628f9865470' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = 'ActionsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a54516e2-fd8f-4e5e-8247-5628f9865470', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), 'ActionsJSON', 'Actions JSON', 'Structured JSON action list applied deterministically when ConditionsJSON matches.', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c6702dfe-7bd4-418a-a450-b87d56bf05cf' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = 'IsActive')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c6702dfe-7bd4-418a-a450-b87d56bf05cf', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), 'IsActive', 'Is Active', 'Whether this deterministic rule is currently active.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'dc9d27d3-bfbc-4779-93a6-a20c9bdb9070' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('dc9d27d3-bfbc-4779-93a6-a20c9bdb9070', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '787d92fc-126a-447e-9b3a-dddff7949bf0' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('787d92fc-126a-447e-9b3a-dddff7949bf0', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a65b865c-4932-41f2-ad19-31c92f8fb295' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a65b865c-4932-41f2-ad19-31c92f8fb295', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '950275bb-3f99-49ed-a3fb-18aa1ec6e4fb' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('950275bb-3f99-49ed-a3fb-18aa1ec6e4fb', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'Name', 'Name', 'Human-readable policy name (e.g., Organization Default Policy, Sales Department Policy, User Override).', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b111380d-3d22-440f-8716-565fba7cb25f' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b111380d-3d22-440f-8716-565fba7cb25f', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'Description', 'Description', 'Administrative summary of the governance rules and intent captured by this policy tier.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c800f04e-23c5-481e-8baa-a2dc8e31980b' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'ScopeLevel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c800f04e-23c5-481e-8baa-a2dc8e31980b', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'ScopeLevel', 'Scope Level', 'Monotonic hierarchy tier: Organization (highest ceiling), Department, Role, or User (narrowest override).', 'nvarchar', 40, 0, 0, FALSE, 'Organization', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '97bc43aa-f96f-4213-836f-52a5589a37b6' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'RoleID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('97bc43aa-f96f-4213-836f-52a5589a37b6', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'RoleID', 'Role ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'DA238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b1f3cb4d-935f-4c5f-8ca5-596a79a02578' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'UserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b1f3cb4d-935f-4c5f-8ca5-596a79a02578', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'UserID', 'User ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '09cd1d0b-aa4d-42e8-a6cf-84f6dffa2c83' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'DepartmentKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('09cd1d0b-aa4d-42e8-a6cf-84f6dffa2c83', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'DepartmentKey', 'Department Key', 'Department identifier targeted when ScopeLevel is Department (NULL for other scope levels).', 'nvarchar', 300, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9fde2988-baf0-4be0-9662-9c1a1bfc6a92' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'Priority')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9fde2988-baf0-4be0-9662-9c1a1bfc6a92', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'Priority', 'Priority', 'Tie-breaking priority among peer policies within the same tier (lower executes first; monotonic intersection takes the strictest bound across all matching tiers).', 'int', 4, 10, 0, FALSE, '(100)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'aebbafff-75c4-493d-aea7-2ea04f0d6706' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'AllowExternalAutoSend')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('aebbafff-75c4-493d-aea7-2ea04f0d6706', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'AllowExternalAutoSend', 'Allow External Auto Send', 'Whether autonomous agents may send messages to external recipients without prior approval (monotonic AND across tiers; defaults to 0).', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd24ecec6-a342-476d-8e39-708984ceb127' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'AllowInternalAutoSend')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d24ecec6-a342-476d-8e39-708984ceb127', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'AllowInternalAutoSend', 'Allow Internal Auto Send', 'Whether autonomous agents may send messages to internal recipients (monotonic AND across tiers; defaults to 0).', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '26dbd967-1e9e-4d42-b080-11772bfdf1c1' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'AllowAgentDrafting')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('26dbd967-1e9e-4d42-b080-11772bfdf1c1', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'AllowAgentDrafting', 'Allow Agent Drafting', 'Whether agents and the composer Draft Reply button may generate editable reply drafts (monotonic AND across tiers).', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b33613f2-f293-4bdc-9022-16d572b56fe1' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'RequireApprovalForExternal')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b33613f2-f293-4bdc-9022-16d572b56fe1', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'RequireApprovalForExternal', 'Require Approval For External', 'Whether external sends initiated by agents require an explicit human approval request before dispatch (monotonic OR across tiers; defaults to 1).', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ce9d555a-00f7-43a0-be6e-f1c5b7431ff2' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'MaxAutoSendsPerHour')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ce9d555a-00f7-43a0-be6e-f1c5b7431ff2', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'MaxAutoSendsPerHour', 'Max Auto Sends Per Hour', 'Hourly cap on agent-initiated sends per user (monotonic MIN across tiers; 0 disables autonomous sends).', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3e43fe76-2487-45d8-b307-ca64c3e94e7e' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'UndoWindowSeconds')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3e43fe76-2487-45d8-b307-ca64c3e94e7e', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'UndoWindowSeconds', 'Undo Window Seconds', 'Minimum Server Undo Outbox grace period in seconds before outbound delivery dispatches (monotonic MAX across tiers; defaults to 10s).', 'int', 4, 10, 0, FALSE, '(10)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cee19d35-b7d8-405d-9f84-86b6e735c309' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'ReadDwellMs')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cee19d35-b7d8-405d-9f84-86b6e735c309', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'ReadDwellMs', 'Read Dwell Ms', 'Dwell duration in milliseconds before opening a thread triggers bidirectional mark-as-read (defaults to 1500ms).', 'int', 4, 10, 0, FALSE, '(1500)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1b4316c5-244e-4a13-bc88-ddd95441fdf0' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'BusyChatCollapseThreshold')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1b4316c5-244e-4a13-bc88-ddd95441fdf0', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'BusyChatCollapseThreshold', 'Busy Chat Collapse Threshold', 'Minimum unmentioned chat messages per hour in a room before busy-chat collapse activates (defaults to 5).', 'int', 4, 10, 0, FALSE, '(5)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e5aa4a3e-a546-4c38-8473-73c30444df8f' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'BodyRetentionDays')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e5aa4a3e-a546-4c38-8473-73c30444df8f', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'BodyRetentionDays', 'Body Retention Days', 'Maximum encrypted body cache retention days (monotonic MIN across tiers; defaults to 90 days).', 'int', 4, 10, 0, FALSE, '(90)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'be9a3639-0385-4312-a617-d16048e14dbc' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'AllowedChannelTypeIDsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('be9a3639-0385-4312-a617-d16048e14dbc', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'AllowedChannelTypeIDsJSON', 'Allowed Channel Type I Ds JSON', 'Optional JSON array of InboxChannelType IDs permitted by this policy tier (monotonic set intersection across tiers; NULL = unrestricted at this tier).', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a9313d47-018d-4b64-80b3-487a6f2fb5ff' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'EnableAITriage')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a9313d47-018d-4b64-80b3-487a6f2fb5ff', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'EnableAITriage', 'Enable AI Triage', 'Whether the fast swappable MJ: AI Prompts triage pass runs after message hydration (0 = pure $0 deterministic mode; monotonic AND if Org disables AI triage).', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '251bd908-661c-4f0a-8f1d-2896e784d99d' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'DefaultTriagePromptID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('251bd908-661c-4f0a-8f1d-2896e784d99d', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'DefaultTriagePromptID', 'Default Triage Prompt ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '73AD0238-8B56-EF11-991A-6045BDEBA539', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '551f33d3-7378-491d-994d-e037bac53478' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'DefaultDraftPromptID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('551f33d3-7378-491d-994d-e037bac53478', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'DefaultDraftPromptID', 'Default Draft Prompt ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '73AD0238-8B56-EF11-991A-6045BDEBA539', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8d589f89-9dc7-466b-ac44-6991eca533e1' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'DefaultEntityLinkPromptID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8d589f89-9dc7-466b-ac44-6991eca533e1', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'DefaultEntityLinkPromptID', 'Default Entity Link Prompt ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '73AD0238-8B56-EF11-991A-6045BDEBA539', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '91470144-15b1-469a-a482-7d16f8e60a37' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'ConfigJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('91470144-15b1-469a-a482-7d16f8e60a37', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'ConfigJSON', 'Config JSON', 'Additional extensible policy configuration JSON (e.g., internal domain list, custom DLP patterns, quiet hours).', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '15de9038-5c80-41a2-ab43-307e7a2a5dc4' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'IsActive')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('15de9038-5c80-41a2-ab43-307e7a2a5dc4', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'IsActive', 'Is Active', 'Whether this governance policy record is active during effective policy resolution.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f59efec3-5a97-4962-b5a9-ca56ed683aaf' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f59efec3-5a97-4962-b5a9-ca56ed683aaf', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'aecb2182-e179-437e-aa40-065e84fc5078' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('aecb2182-e179-437e-aa40-065e84fc5078', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4316e68d-8f92-42b2-9238-b4be2eb1d87b' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4316e68d-8f92-42b2-9238-b4be2eb1d87b', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'feb72978-b934-438e-a9ab-af76c8528e31' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'ThreadID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('feb72978-b934-438e-a9ab-af76c8528e31', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'ThreadID', 'Thread ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ef505017-4447-4ccc-b6e5-0f7c96014ded' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'AccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ef505017-4447-4ccc-b6e5-0f7c96014ded', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'AccountID', 'Account ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, '732C52C9-E214-4011-9292-83C0BFBEB87D', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3ce6cb45-1b19-48f8-aef6-346882134a42' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3ce6cb45-1b19-48f8-aef6-346882134a42', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'OwnerUserID', 'Owner User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fc9921fd-76d2-41e0-974e-5967f3009fac' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'ProviderMessageID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fc9921fd-76d2-41e0-974e-5967f3009fac', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'ProviderMessageID', 'Provider Message ID', 'Immutable provider message identifier (e.g., Graph ImmutableId, Gmail message ID, Slack ts, or local fixture ID) scoped to AccountID.', 'nvarchar', 900, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f4ee1f31-acb7-4cd5-9bfe-09a9a58c9a40' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'Direction')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f4ee1f31-acb7-4cd5-9bfe-09a9a58c9a40', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'Direction', 'Direction', 'Message traffic direction: Inbound or Outbound.', 'nvarchar', 40, 0, 0, FALSE, 'Inbound', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8cde5fc5-44ca-4881-9dcc-bcde0d6506b4' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'MessageKind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8cde5fc5-44ca-4881-9dcc-bcde0d6506b4', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'MessageKind', 'Message Kind', 'Composition kind: Original (new compose), Reply, Reply All, Forward, or Draft.', 'nvarchar', 40, 0, 0, FALSE, 'Original', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '09db84cf-5bd7-485b-b501-2e4e1de74acd' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'AuthoredBy')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('09db84cf-5bd7-485b-b501-2e4e1de74acd', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'AuthoredBy', 'Authored By', 'Authorship provenance for governance & DLP enforcement: Human, Agent Draft Unedited, Agent Draft Edited, Agent Auto Send, or External Sender.', 'nvarchar', 60, 0, 0, FALSE, 'External Sender', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6bcd71d5-e5a6-4d2b-a6e4-4ffebadd2233' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'SourceChannelKind')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6bcd71d5-e5a6-4d2b-a6e4-4ffebadd2233', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'SourceChannelKind', 'Source Channel Kind', 'Normalized source modality: Email, Calendar, Slack, Teams, Collaboration, Shared Mailbox, Community, Portal, Ticket, or Other.', 'nvarchar', 60, 0, 0, FALSE, 'Email', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9769bae8-8847-4c85-9238-67c80f69b6de' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'SenderName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9769bae8-8847-4c85-9238-67c80f69b6de', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'SenderName', 'Sender Name', 'Display name of the message sender.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '271f0d26-81ba-4512-ae0b-7ed8ac7108b4' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'SenderAddress')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('271f0d26-81ba-4512-ae0b-7ed8ac7108b4', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'SenderAddress', 'Sender Address', 'Email address, handle, or channel address of the message sender.', 'nvarchar', 640, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '301d3d3a-230b-4678-bb35-ac334e2cef9c' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'RecipientsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('301d3d3a-230b-4678-bb35-ac334e2cef9c', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'RecipientsJSON', 'Recipients JSON', 'JSON object containing To, CC, and BCC recipient arrays with name, address, and external classification.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd4729acc-79f7-4eda-9a8c-9512165599f1' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'Subject')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d4729acc-79f7-4eda-9a8c-9512165599f1', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'Subject', 'Subject', 'Message-level subject line.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b6ea44ed-6fcf-47c7-9821-e9a930252109' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'BodyPlainText')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b6ea44ed-6fcf-47c7-9821-e9a930252109', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'BodyPlainText', 'Body Plain Text', 'Canonical plain-text body used for deterministic T0 entity anchoring, search, and pre-flight scanning.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '36205417-5f58-4a2a-a5f9-0e6ea209e5df' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'BodyHTML')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('36205417-5f58-4a2a-a5f9-0e6ea209e5df', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'BodyHTML', 'Body HTML', 'Sanitized HTML body rendered inside a strict sandboxed container.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6c750dd8-027a-44ca-8ece-d3371217b591' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'CanonicalDigest')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6c750dd8-027a-44ca-8ece-d3371217b591', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'CanonicalDigest', 'Canonical Digest', 'Keyed HMAC-SHA-256 digest of BodyPlainText used to verify TextQuoteAnchor integrity and trigger re-anchoring on edited messages.', 'nvarchar', 256, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0f60cac3-c1a9-44be-b365-2e0f000250e5' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'AttachmentsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0f60cac3-c1a9-44be-b365-2e0f000250e5', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'AttachmentsJSON', 'Attachments JSON', 'JSON array of attachment metadata (opaque AttachmentKey, filename, MIME type, byte size, AV scan status).', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '966bcabb-cadc-4b27-b4d5-96b29ec74f46' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'SentAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('966bcabb-cadc-4b27-b4d5-96b29ec74f46', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'SentAt', 'Sent At', 'Timestamp with offset when the message was sent by its author.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1e23e52f-6abe-439a-854a-67551086466c' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'ReceivedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1e23e52f-6abe-439a-854a-67551086466c', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'ReceivedAt', 'Received At', 'Timestamp with offset when the message was received or ingested.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9ede075e-a6cb-4270-8bad-2a30bc9a7a66' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'IsRead')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9ede075e-a6cb-4270-8bad-2a30bc9a7a66', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'IsRead', 'Is Read', 'Per-message read flag synchronized according to the channel provider ReadState capability.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ee2aaa5d-ce23-412f-94ae-07aa23b2c859' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'IsDraft')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ee2aaa5d-ce23-412f-94ae-07aa23b2c859', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'IsDraft', 'Is Draft', 'Whether this record represents an unsent draft (human-authored or AI-drafted).', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ae136949-a22a-470e-92f5-1f2dbd048417' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'OutboxState')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ae136949-a22a-470e-92f5-1f2dbd048417', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'OutboxState', 'Outbox State', 'Server Undo Outbox & approval pipeline state: None, Queued Undo, Sent, Cancelled, or Pending Approval.', 'nvarchar', 40, 0, 0, FALSE, 'None', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e7d30941-b1e4-4cba-86b3-837218dbef0c' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'OutboxSendsAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e7d30941-b1e4-4cba-86b3-837218dbef0c', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'OutboxSendsAt', 'Outbox Sends At', 'Scheduled dispatch timestamp after the configurable Server Undo Outbox grace window elapses.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0bcf36b0-aade-4af0-adf8-a2691feb524b' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'AudienceHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0bcf36b0-aade-4af0-adf8-a2691feb524b', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'AudienceHash', 'Audience Hash', 'Server-computed HMAC over the normalized recipient set verified at send time to defeat TOCTOU external-recipient changes.', 'nvarchar', 256, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '64457ddb-d408-427b-ad89-b46f9cfb33ed' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'ExternalAcknowledged')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('64457ddb-d408-427b-ad89-b46f9cfb33ed', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'ExternalAcknowledged', 'External Acknowledged', 'Whether the human sender explicitly acknowledged the External-Audience Guardrail prior to queueing outbound delivery.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bd34bd68-ad87-451b-9d97-93b8e22071f5' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'InitiatedByAgentRunID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bd34bd68-ad87-451b-9d97-93b8e22071f5', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'InitiatedByAgentRunID', 'Initiated By Agent Run ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '5190AF93-4C39-4429-BDAA-0AEB492A0256', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b9b38d0f-7e94-492b-b51f-bcbf75060de3' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'ActionExecutionLogID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b9b38d0f-7e94-492b-b51f-bcbf75060de3', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'ActionExecutionLogID', 'Action Execution Log ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '3E248F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '71fffc1d-0b80-42b0-b669-67161d14f4f4' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'ApprovalRequestID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('71fffc1d-0b80-42b0-b669-67161d14f4f4', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'ApprovalRequestID', 'Approval Request ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'F3C49FE2-B5D9-40D4-8562-6596261772A0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b9174662-9d4d-4042-9a73-3e53dcc20a12' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'GovernanceDecisionJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b9174662-9d4d-4042-9a73-3e53dcc20a12', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'GovernanceDecisionJSON', 'Governance Decision JSON', 'Immutable JSON snapshot of the resolved 3-tier monotonic governance policy decision recorded at draft/send time.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7630c366-0451-4303-b7ab-14752d2e9c9d' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'MetadataJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7630c366-0451-4303-b7ab-14752d2e9c9d', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'MetadataJSON', 'Metadata JSON', 'Provider-specific structured metadata JSON (e.g., calendar start/end/RSVP, Slack channel/ts, Teams chat ID, quoted history snippet).', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e94af39b-3556-4dc0-a50f-ff2966d1a1e6' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e94af39b-3556-4dc0-a50f-ff2966d1a1e6', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9471c428-b07d-47d3-9b78-8056f15f3ba6' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9471c428-b07d-47d3-9b78-8056f15f3ba6', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (15 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    '4bd546e8-ba7b-45a0-aeee-d7b5174dfb69',
    '00047FDD-0029-4FFA-8F7B-F17AFF34355E',
    'UQ_InboxGovernancePolicy_ActiveOrg',
    'ScopeLevel',
    '([ScopeLevel]=N''Organization'' AND [IsActive]=(1))'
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
    '066758ba-a34a-4794-a26f-aefad81e4928',
    '00047FDD-0029-4FFA-8F7B-F17AFF34355E',
    'UQ_InboxGovernancePolicy_ActiveUser',
    'UserID',
    '([ScopeLevel]=N''User'' AND [UserID] IS NOT NULL AND [IsActive]=(1))'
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
    '1a76e535-ef3c-471c-97ea-6cd4c2493263',
    '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D',
    'UQ_InboxPromotionSink_DriverClass',
    'DriverClass',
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
    '6079458c-bfc8-4e9a-8b92-07960e0fd151',
    '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D',
    'UQ_InboxPromotionSink_Name',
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
    'af8e45fc-0c83-455e-b01c-b6c13f38a8cd',
    '41135D66-6AF2-4FD1-8561-90CE5E37EB5C',
    'UQ_InboxAgentExtension_DriverClass',
    'DriverClass',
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
    '8724bdef-3042-40ab-9a74-397c7e93b7eb',
    '41135D66-6AF2-4FD1-8561-90CE5E37EB5C',
    'UQ_InboxAgentExtension_Name',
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
    '5e647361-2d13-40e8-9b1c-9a69db977a5e',
    '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F',
    'UQ_InboxThread_Account_ProviderThread',
    'AccountID,ProviderThreadID',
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
    'eb595235-f785-4315-a4f3-fafa4d7f9668',
    '4FEF4C30-EE53-4E32-80DC-286D9C07E75A',
    'UQ_InboxEntityResolver_DriverClass',
    'DriverClass',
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
    'd3a0a2ca-8762-4a23-973b-b0ba56511129',
    '4FEF4C30-EE53-4E32-80DC-286D9C07E75A',
    'UQ_InboxEntityResolver_Name',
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
    'c05828e5-5469-4863-bd00-409fd70bf081',
    '6F39480F-4906-4558-941F-29F431B3BA3E',
    'UQ_InboxChannelType_DriverClass',
    'DriverClass',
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
    'a8e16cda-3047-4fa5-ab24-01d39d176905',
    '6F39480F-4906-4558-941F-29F431B3BA3E',
    'UQ_InboxChannelType_Name',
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
    '851c48b5-5ea3-4639-8775-1738ab0cd4fd',
    '70907986-0493-4DF3-BB58-F475214FABE3',
    'UQ_InboxMessage_Account_ProviderMessage',
    'AccountID,ProviderMessageID',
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
    '8ab8d55e-45fa-48c9-adba-c47fac4cdf00',
    '732C52C9-E214-4011-9292-83C0BFBEB87D',
    'UQ_InboxAccount_ConnectedAccount_ChannelType',
    'UserConnectedAccountID,ChannelTypeID',
    '([UserConnectedAccountID] IS NOT NULL)'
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
    '1afa3be3-75c0-40eb-bbaa-40b1c7368c29',
    'A693997F-A5B9-4B0C-9B74-62FCE91131CD',
    'UQ_InboxCategory_OrgName',
    'Name',
    '([OwnerUserID] IS NULL)'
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
    '6f7d451c-16b2-4d38-b1e2-f17eafe4f9ce',
    'A693997F-A5B9-4B0C-9B74-62FCE91131CD',
    'UQ_InboxCategory_UserName',
    'OwnerUserID,Name',
    '([OwnerUserID] IS NOT NULL)'
  );
/* SQL text to sync entity indexes (168 added, 0 updated, 0 removed) */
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
  'ac821ec3-b626-446d-ac76-f749b3bf8359',
  '00047FDD-0029-4FFA-8F7B-F17AFF34355E',
  'IX_InboxGovernancePolicy_Scope_Active',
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
      "existing"."EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'
      AND "existing"."Name" = 'IX_InboxGovernancePolicy_Scope_Active'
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
  '178d040e-6b83-45da-a802-c3a3660fed23',
  "ei"."ID",
  'C800F04E-23C5-481E-8BAA-A2DC8E31980B',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'
  AND "ei"."Name" = 'IX_InboxGovernancePolicy_Scope_Active'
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
  'da5c6cae-9a65-4963-89c3-5254f250446f',
  "ei"."ID",
  '15DE9038-5C80-41A2-AB43-307E7A2A5DC4',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'
  AND "ei"."Name" = 'IX_InboxGovernancePolicy_Scope_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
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
  '78c35063-9c1e-4ea2-8b65-2c4d69fd3ac5',
  "ei"."ID",
  '9FDE2988-BAF0-4BE0-9662-9C1A1BFC6A92',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'
  AND "ei"."Name" = 'IX_InboxGovernancePolicy_Scope_Active'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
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
  'cdfe5624-a842-4e82-9d26-9f94d03dcfc3',
  '00047FDD-0029-4FFA-8F7B-F17AFF34355E',
  'PK_InboxGovernancePolicy',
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
      "existing"."EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'
      AND "existing"."Name" = 'PK_InboxGovernancePolicy'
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
  'cfc2d6ef-3fbb-44b5-9b0b-1995ce723b1c',
  "ei"."ID",
  'A65B865C-4932-41F2-AD19-31C92F8FB295',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'
  AND "ei"."Name" = 'PK_InboxGovernancePolicy'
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
  '4012d35c-2593-4546-aaa6-53b726d5b1c6',
  '00047FDD-0029-4FFA-8F7B-F17AFF34355E',
  'UQ_InboxGovernancePolicy_ActiveOrg',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([ScopeLevel]=N''Organization'' AND [IsActive]=(1))',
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
      "existing"."EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'
      AND "existing"."Name" = 'UQ_InboxGovernancePolicy_ActiveOrg'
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
  '086471f5-611b-4846-adb2-b56d27200ce3',
  "ei"."ID",
  'C800F04E-23C5-481E-8BAA-A2DC8E31980B',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'
  AND "ei"."Name" = 'UQ_InboxGovernancePolicy_ActiveOrg'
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
  'ade7b8d5-5713-452a-b879-380a818f01b6',
  '00047FDD-0029-4FFA-8F7B-F17AFF34355E',
  'UQ_InboxGovernancePolicy_ActiveUser',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([ScopeLevel]=N''User'' AND [UserID] IS NOT NULL AND [IsActive]=(1))',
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
      "existing"."EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'
      AND "existing"."Name" = 'UQ_InboxGovernancePolicy_ActiveUser'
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
  '29daabad-4112-4c82-b82f-6818526a218e',
  "ei"."ID",
  'B1F3CB4D-935F-4C5F-8CA5-596A79A02578',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'
  AND "ei"."Name" = 'UQ_InboxGovernancePolicy_ActiveUser'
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
  'a7ac0b7b-35b9-448a-957a-c20759466749',
  '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D',
  'PK_InboxPromotionSink',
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
      "existing"."EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'
      AND "existing"."Name" = 'PK_InboxPromotionSink'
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
  '325defbb-0c0b-4f7c-9d58-106364257cc2',
  "ei"."ID",
  '034E7296-F1BA-4C69-ADFB-6A99AADE6660',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'
  AND "ei"."Name" = 'PK_InboxPromotionSink'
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
  'f8498a98-fdf4-4a72-bda1-d9a1f25d23ff',
  '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D',
  'UQ_InboxPromotionSink_DriverClass',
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
      "existing"."EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'
      AND "existing"."Name" = 'UQ_InboxPromotionSink_DriverClass'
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
  'e374a0e5-7911-4190-93ad-48cc6ceb05d1',
  "ei"."ID",
  '3AC644C2-0297-4F24-B147-171EF531AC41',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'
  AND "ei"."Name" = 'UQ_InboxPromotionSink_DriverClass'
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
  'fd6a0af0-d6c4-4c72-85a5-f037821dc7f0',
  '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D',
  'UQ_InboxPromotionSink_Name',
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
      "existing"."EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'
      AND "existing"."Name" = 'UQ_InboxPromotionSink_Name'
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
  '251be3bc-5d75-4abe-9407-00c74a842eda',
  "ei"."ID",
  '808EE7AA-BE76-4336-BF28-509F5ED6785E',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D'
  AND "ei"."Name" = 'UQ_InboxPromotionSink_Name'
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
  '8fdbb438-745a-4dc5-8317-b9474898bb58',
  '41135D66-6AF2-4FD1-8561-90CE5E37EB5C',
  'PK_InboxAgentExtension',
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
      "existing"."EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'
      AND "existing"."Name" = 'PK_InboxAgentExtension'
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
  '52e87b82-67c6-4715-9e79-428ea0499ebd',
  "ei"."ID",
  '9BF0A020-5CAF-4A1C-8EA9-D92B3A7C6A2B',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'
  AND "ei"."Name" = 'PK_InboxAgentExtension'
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
  '74abc73d-7994-4ccb-b6cd-2dca6e394817',
  '41135D66-6AF2-4FD1-8561-90CE5E37EB5C',
  'UQ_InboxAgentExtension_DriverClass',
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
      "existing"."EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'
      AND "existing"."Name" = 'UQ_InboxAgentExtension_DriverClass'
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
  'b0fa4995-2647-4d2a-a50c-2a8ddc3d60d9',
  "ei"."ID",
  '7FB1D672-D607-4BDC-96DA-924F457CC079',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'
  AND "ei"."Name" = 'UQ_InboxAgentExtension_DriverClass'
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
  '13e7f714-09fc-4674-a34a-afb76207a8e1',
  '41135D66-6AF2-4FD1-8561-90CE5E37EB5C',
  'UQ_InboxAgentExtension_Name',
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
      "existing"."EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'
      AND "existing"."Name" = 'UQ_InboxAgentExtension_Name'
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
  '9ac95ba9-e1c3-42b2-80c9-c910bccceb55',
  "ei"."ID",
  'D72B249B-54E6-4910-88E6-2AC91EF01350',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'
  AND "ei"."Name" = 'UQ_InboxAgentExtension_Name'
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
  'd5bfb951-1c83-41ab-ba5f-4110abd7e124',
  '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F',
  'IX_InboxThread_OwnerUser_Status_LastMessageAt',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([DeletionState]=N''Active'')',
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
      "existing"."EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'
      AND "existing"."Name" = 'IX_InboxThread_OwnerUser_Status_LastMessageAt'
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
  '9cf1ca1b-8b6c-4940-8516-1178acf6dda3',
  "ei"."ID",
  'B2BF4F4F-C59A-4049-8075-804FD8B6D8B6',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'
  AND "ei"."Name" = 'IX_InboxThread_OwnerUser_Status_LastMessageAt'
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
  '0fde61bd-3ecc-46a0-941c-c286e7cbfb1a',
  "ei"."ID",
  '3FCBF403-3C93-4E11-892E-4A55D601D9FF',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'
  AND "ei"."Name" = 'IX_InboxThread_OwnerUser_Status_LastMessageAt'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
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
  '84c19a92-3482-422d-85bc-959e8550002d',
  "ei"."ID",
  'A2CABBB5-4DBA-4E62-89EC-8C5D17204706',
  NULL,
  3,
  'Key',
  'DESC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'
  AND "ei"."Name" = 'IX_InboxThread_OwnerUser_Status_LastMessageAt'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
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
  '845476d0-9f3e-44e4-950a-7d3dbe787318',
  '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F',
  'PK_InboxThread',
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
      "existing"."EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'
      AND "existing"."Name" = 'PK_InboxThread'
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
  '38aa063a-62bd-429a-ad39-24034608897a',
  "ei"."ID",
  '2BAD81BC-5513-4EF7-969D-890993660244',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'
  AND "ei"."Name" = 'PK_InboxThread'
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
  '4286b2c9-762f-4bff-8090-b76d32687c47',
  '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F',
  'UQ_InboxThread_Account_ProviderThread',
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
      "existing"."EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'
      AND "existing"."Name" = 'UQ_InboxThread_Account_ProviderThread'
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
  'd21802fd-4ebb-48ad-b466-64dc3e468fc3',
  "ei"."ID",
  'AF050841-99D9-417B-8369-0C0E9D88F98A',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'
  AND "ei"."Name" = 'UQ_InboxThread_Account_ProviderThread'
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
  'f2060578-36a5-4342-9c95-3804ec6c5f2d',
  "ei"."ID",
  'BE678764-D5A7-4BDB-99D2-D6715C6E6EE4',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'
  AND "ei"."Name" = 'UQ_InboxThread_Account_ProviderThread'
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
  'ca01d6ef-dc16-439a-9fd3-f65270c4b91d',
  '4FEF4C30-EE53-4E32-80DC-286D9C07E75A',
  'PK_InboxEntityResolver',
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
      "existing"."EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'
      AND "existing"."Name" = 'PK_InboxEntityResolver'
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
  '41d28f12-939e-4e19-8560-03187d92d9a1',
  "ei"."ID",
  '22DD48A0-42CF-453A-AE20-2BDDDF53BEF9',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'
  AND "ei"."Name" = 'PK_InboxEntityResolver'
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
  'e273d943-8710-4741-82dd-8a62a29e5490',
  '4FEF4C30-EE53-4E32-80DC-286D9C07E75A',
  'UQ_InboxEntityResolver_DriverClass',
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
      "existing"."EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'
      AND "existing"."Name" = 'UQ_InboxEntityResolver_DriverClass'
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
  'cf2d86c0-cb5d-4afe-a73a-52989c4c1757',
  "ei"."ID",
  'E13B17F8-3A5F-43B8-BDD2-6EA69DB488E2',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'
  AND "ei"."Name" = 'UQ_InboxEntityResolver_DriverClass'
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
  'c53c90e7-9caa-463d-a571-45d2efa4df5a',
  '4FEF4C30-EE53-4E32-80DC-286D9C07E75A',
  'UQ_InboxEntityResolver_Name',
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
      "existing"."EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'
      AND "existing"."Name" = 'UQ_InboxEntityResolver_Name'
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
  'cafffa29-9b9e-4d19-89c9-c0c9faab4645',
  "ei"."ID",
  'C8C18741-A91F-4E76-BAF8-F2E39F1C7B74',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A'
  AND "ei"."Name" = 'UQ_InboxEntityResolver_Name'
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
  '261e4086-945f-41d3-ac68-fccd07c8d917',
  '6F39480F-4906-4558-941F-29F431B3BA3E',
  'PK_InboxChannelType',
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
      "existing"."EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'
      AND "existing"."Name" = 'PK_InboxChannelType'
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
  'c405dfaf-d299-4277-9dca-df0fcaa54da8',
  "ei"."ID",
  '7F21F7E8-7FF8-4665-9C6E-94CA4EA8AB70',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'
  AND "ei"."Name" = 'PK_InboxChannelType'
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
  'bcda7be6-0cc2-40bf-9715-6b850e825caa',
  '6F39480F-4906-4558-941F-29F431B3BA3E',
  'UQ_InboxChannelType_DriverClass',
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
      "existing"."EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'
      AND "existing"."Name" = 'UQ_InboxChannelType_DriverClass'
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
  'b958bede-efe4-4e28-b696-fa3b1f6f8b27',
  "ei"."ID",
  'CDF90ACC-1993-407F-A98B-99BEA35E43A0',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'
  AND "ei"."Name" = 'UQ_InboxChannelType_DriverClass'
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
  'cd6a5276-d0e3-46e1-b2b0-77f12ee42193',
  '6F39480F-4906-4558-941F-29F431B3BA3E',
  'UQ_InboxChannelType_Name',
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
      "existing"."EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'
      AND "existing"."Name" = 'UQ_InboxChannelType_Name'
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
  'f4c29318-5b61-45e2-b99d-33b4de1a2bad',
  "ei"."ID",
  '4392E7E0-001D-42D4-B7F7-41ABBBAB996A',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'
  AND "ei"."Name" = 'UQ_InboxChannelType_Name'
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
  '293cb58d-4188-4eed-b495-d0ea646c5713',
  '70907986-0493-4DF3-BB58-F475214FABE3',
  'IX_InboxMessage_OutboxState_SendsAt',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([OutboxState]=N''Queued Undo'')',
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
      "existing"."EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
      AND "existing"."Name" = 'IX_InboxMessage_OutboxState_SendsAt'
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
  '896d799d-779d-4c07-9263-c03d8d93f102',
  "ei"."ID",
  'AE136949-A22A-470E-92F5-1F2DBD048417',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
  AND "ei"."Name" = 'IX_InboxMessage_OutboxState_SendsAt'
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
  '71a047f9-d61a-44d5-a066-fe415e53dc3c',
  "ei"."ID",
  'E7D30941-B1E4-4CBA-86B3-837218DBEF0C',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
  AND "ei"."Name" = 'IX_InboxMessage_OutboxState_SendsAt'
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
  '9f01b421-c24e-4fd0-b5e2-af6b730135c5',
  '70907986-0493-4DF3-BB58-F475214FABE3',
  'IX_InboxMessage_ThreadID_ReceivedAt',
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
      "existing"."EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
      AND "existing"."Name" = 'IX_InboxMessage_ThreadID_ReceivedAt'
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
  'a07be958-3285-462e-b86b-af77f403d23f',
  "ei"."ID",
  'FEB72978-B934-438E-A9AB-AF76C8528E31',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
  AND "ei"."Name" = 'IX_InboxMessage_ThreadID_ReceivedAt'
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
  '2fccc657-d41c-48a0-86de-c7e252b59ec8',
  "ei"."ID",
  '1E23E52F-6ABE-439A-854A-67551086466C',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
  AND "ei"."Name" = 'IX_InboxMessage_ThreadID_ReceivedAt'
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
  'bef468c1-7889-4ec3-bb0d-513388888e80',
  '70907986-0493-4DF3-BB58-F475214FABE3',
  'PK_InboxMessage',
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
      "existing"."EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
      AND "existing"."Name" = 'PK_InboxMessage'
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
  'ef185b2d-7900-46e4-af43-b16ce28068e6',
  "ei"."ID",
  '4316E68D-8F92-42B2-9238-B4BE2EB1D87B',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
  AND "ei"."Name" = 'PK_InboxMessage'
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
  '3c5b9f36-f311-4d0c-abde-2a589acf445e',
  '70907986-0493-4DF3-BB58-F475214FABE3',
  'UQ_InboxMessage_Account_ProviderMessage',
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
      "existing"."EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
      AND "existing"."Name" = 'UQ_InboxMessage_Account_ProviderMessage'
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
  '9dc8e050-3022-47b4-b929-940d20c53f94',
  "ei"."ID",
  'EF505017-4447-4CCC-B6E5-0F7C96014DED',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
  AND "ei"."Name" = 'UQ_InboxMessage_Account_ProviderMessage'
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
  '533d9c43-8ccd-4ae4-a983-5f4b9b854dc3',
  "ei"."ID",
  'FC9921FD-76D2-41E0-974E-5967F3009FAC',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
  AND "ei"."Name" = 'UQ_InboxMessage_Account_ProviderMessage'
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
  '2edee0f2-dcc9-4cb3-8552-02842043828b',
  '732C52C9-E214-4011-9292-83C0BFBEB87D',
  'IX_InboxAccount_OwnerUserID_IsActive',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([OwnerUserID] IS NOT NULL)',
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
      "existing"."EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'
      AND "existing"."Name" = 'IX_InboxAccount_OwnerUserID_IsActive'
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
  '76d47e07-d5f0-487a-a240-86a9191ae8a6',
  "ei"."ID",
  '98F01A22-A782-47CB-8D13-BB81BC8910AA',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'
  AND "ei"."Name" = 'IX_InboxAccount_OwnerUserID_IsActive'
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
  '910e1fa1-6b8c-435b-bda4-590125cf791e',
  "ei"."ID",
  'BE6E032B-C83D-4548-8D32-09059F06EED0',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'
  AND "ei"."Name" = 'IX_InboxAccount_OwnerUserID_IsActive'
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
  'ccbfd73b-6411-4f90-ab5c-1a49ede57448',
  '732C52C9-E214-4011-9292-83C0BFBEB87D',
  'PK_InboxAccount',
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
      "existing"."EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'
      AND "existing"."Name" = 'PK_InboxAccount'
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
  '34185f70-81b7-4328-aba3-0f3077e2a3c9',
  "ei"."ID",
  'A1E27426-944B-40EA-B565-31D8BA9E51A5',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'
  AND "ei"."Name" = 'PK_InboxAccount'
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
  '0e6c64c9-b3f6-4a5b-972a-854e91c6dffe',
  '732C52C9-E214-4011-9292-83C0BFBEB87D',
  'UQ_InboxAccount_ConnectedAccount_ChannelType',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([UserConnectedAccountID] IS NOT NULL)',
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
      "existing"."EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'
      AND "existing"."Name" = 'UQ_InboxAccount_ConnectedAccount_ChannelType'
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
  '9537eea9-0238-4eca-8f86-a2fc7bbebaab',
  "ei"."ID",
  '6FF1B96C-CD74-4CDE-8CA3-911EEA60F1F2',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'
  AND "ei"."Name" = 'UQ_InboxAccount_ConnectedAccount_ChannelType'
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
  'cb46ec36-055c-43d7-9dee-8eb915a2acd8',
  "ei"."ID",
  '9294FB10-C737-4870-8502-7A5690CB29AD',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'
  AND "ei"."Name" = 'UQ_InboxAccount_ConnectedAccount_ChannelType'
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
  'cd5c5307-b765-442e-92e0-fcf264d79351',
  'A693997F-A5B9-4B0C-9B74-62FCE91131CD',
  'PK_InboxCategory',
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
      "existing"."EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'
      AND "existing"."Name" = 'PK_InboxCategory'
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
  '9286db9b-074d-4885-8047-b95c383c4146',
  "ei"."ID",
  'FBAE8814-7CD4-41F6-86DC-246D8D900A87',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'
  AND "ei"."Name" = 'PK_InboxCategory'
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
  'df44c6fe-d2bd-4099-a0dc-fd82981c39cc',
  'A693997F-A5B9-4B0C-9B74-62FCE91131CD',
  'UQ_InboxCategory_OrgName',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([OwnerUserID] IS NULL)',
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
      "existing"."EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'
      AND "existing"."Name" = 'UQ_InboxCategory_OrgName'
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
  '5e8017a3-98ba-4392-9c03-0e9a1ea9ffe9',
  "ei"."ID",
  'EE98B971-93E0-4C68-9E7B-D72E773FF713',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'
  AND "ei"."Name" = 'UQ_InboxCategory_OrgName'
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
  'aed7da85-efc4-43d2-ae1e-502be72bddee',
  'A693997F-A5B9-4B0C-9B74-62FCE91131CD',
  'UQ_InboxCategory_UserName',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([OwnerUserID] IS NOT NULL)',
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
      "existing"."EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'
      AND "existing"."Name" = 'UQ_InboxCategory_UserName'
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
  'ee5d1c14-79b2-44b8-94d9-a28d1bfe2a8a',
  "ei"."ID",
  '6D65DCB5-0FD8-485C-8DF4-CAB30B8719B9',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'
  AND "ei"."Name" = 'UQ_InboxCategory_UserName'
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
  'd3aba4fb-f5e7-44f3-a292-75731d58cb08',
  "ei"."ID",
  'EE98B971-93E0-4C68-9E7B-D72E773FF713',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'
  AND "ei"."Name" = 'UQ_InboxCategory_UserName'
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
  '0ce1e1f4-6e7f-4fad-b9fb-f168ca5369c8',
  'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47',
  'IX_InboxRule_Scope_Owner_Priority',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([IsActive]=(1))',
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
      "existing"."EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'
      AND "existing"."Name" = 'IX_InboxRule_Scope_Owner_Priority'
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
  '537ae4da-e809-449e-b2d7-6a8f813053b1',
  "ei"."ID",
  '484B364A-B71E-40A3-BBE7-2D061C51C7B3',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'
  AND "ei"."Name" = 'IX_InboxRule_Scope_Owner_Priority'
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
  'd4737f4c-c4ed-47ba-a497-ffe7eed8017a',
  "ei"."ID",
  '2606D26A-D9BC-49EE-80D0-A34D3A226770',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'
  AND "ei"."Name" = 'IX_InboxRule_Scope_Owner_Priority'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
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
  '9c9bbd8b-36fa-4aae-b9d4-0d4d47d3c9d7',
  "ei"."ID",
  '92475603-337A-468E-A060-33C96EEEE1C7',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'
  AND "ei"."Name" = 'IX_InboxRule_Scope_Owner_Priority'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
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
  '5e6ad37c-3d18-4949-b9e0-46a91e3d699e',
  'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47',
  'PK_InboxRule',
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
      "existing"."EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'
      AND "existing"."Name" = 'PK_InboxRule'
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
  'ba9966ec-a086-4f3e-a924-466f14d9bcab',
  "ei"."ID",
  'D08ABBAA-4074-4B29-A114-F7E05C1C8AB7',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'
  AND "ei"."Name" = 'PK_InboxRule'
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
  '84c75428-b58d-460c-b653-04689b86ceb3',
  'FC27A550-5ABC-44DD-A4D8-681547EC45E8',
  'IX_InboxEntityLink_TargetEntity_Record_Kind',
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
      "existing"."EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'
      AND "existing"."Name" = 'IX_InboxEntityLink_TargetEntity_Record_Kind'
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
  '2fe6c3f2-1bbd-44c6-b0d2-5138aef9f9fd',
  "ei"."ID",
  '87A7E36B-C79F-42FE-9FF0-6BB2D8FACB9F',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'
  AND "ei"."Name" = 'IX_InboxEntityLink_TargetEntity_Record_Kind'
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
  'd399d5b4-b54c-4c7e-8ef3-a78fed832378',
  "ei"."ID",
  'B6239EAC-5DAD-48D3-9868-052AC05D2510',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'
  AND "ei"."Name" = 'IX_InboxEntityLink_TargetEntity_Record_Kind'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 2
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
  '411fab18-102c-41c0-98dd-6c90b0a80d92',
  "ei"."ID",
  'E50E3D3D-5D51-45C1-916E-E1F978D24D75',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'
  AND "ei"."Name" = 'IX_InboxEntityLink_TargetEntity_Record_Kind'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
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
  '8a870c52-872f-4d5d-9a14-8812e470adce',
  'FC27A550-5ABC-44DD-A4D8-681547EC45E8',
  'IX_InboxEntityLink_Thread_ResolvedForUser',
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
      "existing"."EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'
      AND "existing"."Name" = 'IX_InboxEntityLink_Thread_ResolvedForUser'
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
  '04a3fb02-99bb-4efc-b7ee-4cf321610234',
  "ei"."ID",
  '84F886E2-34C5-4902-B0C7-E0EAFA15EEBA',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'
  AND "ei"."Name" = 'IX_InboxEntityLink_Thread_ResolvedForUser'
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
  '1309a7a5-6f53-4ae3-bc94-fa1d65ec610c',
  "ei"."ID",
  '46FCAD68-4C6A-4239-95A2-5B78598505E4',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'
  AND "ei"."Name" = 'IX_InboxEntityLink_Thread_ResolvedForUser'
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
  'd11bf2a5-91bd-4a9d-afee-bdceaf40ba44',
  'FC27A550-5ABC-44DD-A4D8-681547EC45E8',
  'PK_InboxEntityLink',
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
      "existing"."EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'
      AND "existing"."Name" = 'PK_InboxEntityLink'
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
  '4ab2a538-e86f-4fd7-9a0f-e472c8c21989',
  "ei"."ID",
  '33CC92D5-AEDE-4EB4-828B-14DB813F83D5',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'
  AND "ei"."Name" = 'PK_InboxEntityLink'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
/* SQL text to sync 4 entity field value row(s) for entity field ID 95DCE02F-BA94-4CEC-96F9-6DACF3183F41 */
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
    'd363f9b9-597c-489b-a003-bb785903792c',
    '95DCE02F-BA94-4CEC-96F9-6DACF3183F41',
    1,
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
    'fc44931f-fb96-4c08-b5b2-e21fd22eb992',
    '95DCE02F-BA94-4CEC-96F9-6DACF3183F41',
    2,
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
    '9990276e-f5b7-4111-9ec4-3570e154affe',
    '95DCE02F-BA94-4CEC-96F9-6DACF3183F41',
    3,
    'Normal',
    'Normal',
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
    '8f72be3d-ed40-4c81-a3ee-37c66a898da8',
    '95DCE02F-BA94-4CEC-96F9-6DACF3183F41',
    4,
    'Urgent',
    'Urgent',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 95DCE02F-BA94-4CEC-96F9-6DACF3183F41 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '95DCE02F-BA94-4CEC-96F9-6DACF3183F41';
/* SQL text to sync 3 entity field value row(s) for entity field ID 77C6DC3D-251B-47F4-B5AE-05E59148C82E */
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
    '5c9a914e-95e4-4dad-a8d9-fdc570f5c0d3',
    '77C6DC3D-251B-47F4-B5AE-05E59148C82E',
    1,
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
    'ab1172d0-14b0-4d02-8977-71233b9ddbcb',
    '77C6DC3D-251B-47F4-B5AE-05E59148C82E',
    2,
    'Private Link',
    'Private Link',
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
    '9c52db1e-e163-472d-90c0-4cfc83b1ba4c',
    '77C6DC3D-251B-47F4-B5AE-05E59148C82E',
    3,
    'Shared Snapshot',
    'Shared Snapshot',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 77C6DC3D-251B-47F4-B5AE-05E59148C82E */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '77C6DC3D-251B-47F4-B5AE-05E59148C82E';
/* SQL text to sync 3 entity field value row(s) for entity field ID A4EA21F7-4E25-461E-85A2-50D93A7F713E */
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
    'de33987a-be70-4689-a97e-4b8a823c7d36',
    'A4EA21F7-4E25-461E-85A2-50D93A7F713E',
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
    '1ae1a1c7-0f8d-484e-8223-202c0492b186',
    'A4EA21F7-4E25-461E-85A2-50D93A7F713E',
    2,
    'Hidden Pending Confirm',
    'Hidden Pending Confirm',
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
    'c6a4456f-a77c-4fc1-864c-d39b6832d3d2',
    'A4EA21F7-4E25-461E-85A2-50D93A7F713E',
    3,
    'Purged',
    'Purged',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID A4EA21F7-4E25-461E-85A2-50D93A7F713E */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'A4EA21F7-4E25-461E-85A2-50D93A7F713E';
/* SQL text to sync 4 entity field value row(s) for entity field ID 3FCBF403-3C93-4E11-892E-4A55D601D9FF */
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
    '8bf9a0c7-9fc0-4bc9-b86f-da907be35ea0',
    '3FCBF403-3C93-4E11-892E-4A55D601D9FF',
    1,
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
    'ca261183-7ec0-4aac-8fb0-bfca96f208e0',
    '3FCBF403-3C93-4E11-892E-4A55D601D9FF',
    2,
    'Open',
    'Open',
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
    '5a1ed946-4ef0-4e52-9fb7-73c6917f5463',
    '3FCBF403-3C93-4E11-892E-4A55D601D9FF',
    3,
    'Snoozed',
    'Snoozed',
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
    '59c1b6a5-3e65-4a57-bbec-4d4e1c53cbe7',
    '3FCBF403-3C93-4E11-892E-4A55D601D9FF',
    4,
    'Trash',
    'Trash',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 3FCBF403-3C93-4E11-892E-4A55D601D9FF */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '3FCBF403-3C93-4E11-892E-4A55D601D9FF';
/* SQL text to sync 2 entity field value row(s) for entity field ID F4EE1F31-ACB7-4CD5-9BFE-09A9A58C9A40 */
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
    '27c2229c-c420-4842-a6bf-59ae60b747d8',
    'F4EE1F31-ACB7-4CD5-9BFE-09A9A58C9A40',
    1,
    'Inbound',
    'Inbound',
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
    '3c2e6e37-58bf-49c4-9f58-dabd93b11c95',
    'F4EE1F31-ACB7-4CD5-9BFE-09A9A58C9A40',
    2,
    'Outbound',
    'Outbound',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID F4EE1F31-ACB7-4CD5-9BFE-09A9A58C9A40 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'F4EE1F31-ACB7-4CD5-9BFE-09A9A58C9A40';
/* SQL text to sync 5 entity field value row(s) for entity field ID 8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4 */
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
    '098d0628-f157-45c8-96d1-309762b19b22',
    '8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4',
    1,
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
    '4ac23628-a525-4c7e-800a-d467ce12d4f0',
    '8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4',
    2,
    'Forward',
    'Forward',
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
    '49a54c9e-0d74-446a-b6d0-2815f157d3ca',
    '8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4',
    3,
    'Original',
    'Original',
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
    '784728b7-a0dc-459c-9122-555eb0a5d918',
    '8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4',
    4,
    'Reply',
    'Reply',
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
    'd3452290-e529-469a-a5f6-7b6a837b1b67',
    '8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4',
    5,
    'Reply All',
    'Reply All',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '8CDE5FC5-44CA-4881-9DCC-BCDE0D6506B4';
/* SQL text to sync 5 entity field value row(s) for entity field ID 09DB84CF-5BD7-485B-B501-2E4E1DE74ACD */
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
    '586fc146-3b63-4e7c-984f-2f2b2d537b31',
    '09DB84CF-5BD7-485B-B501-2E4E1DE74ACD',
    1,
    'Agent Auto Send',
    'Agent Auto Send',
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
    '11aa8339-b62f-4d19-96ea-c894e993ee93',
    '09DB84CF-5BD7-485B-B501-2E4E1DE74ACD',
    2,
    'Agent Draft Edited',
    'Agent Draft Edited',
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
    'eb6c621d-7676-4c1e-a27c-cfa57859aeb4',
    '09DB84CF-5BD7-485B-B501-2E4E1DE74ACD',
    3,
    'Agent Draft Unedited',
    'Agent Draft Unedited',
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
    'e7a816ea-ac36-4ad6-a8cb-1368e97e3851',
    '09DB84CF-5BD7-485B-B501-2E4E1DE74ACD',
    4,
    'External Sender',
    'External Sender',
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
    'f38fb8bf-1885-4f36-921c-9de991986c4a',
    '09DB84CF-5BD7-485B-B501-2E4E1DE74ACD',
    5,
    'Human',
    'Human',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 09DB84CF-5BD7-485B-B501-2E4E1DE74ACD */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '09DB84CF-5BD7-485B-B501-2E4E1DE74ACD';
/* SQL text to sync 10 entity field value row(s) for entity field ID 6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233 */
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
    '282ad56f-d696-45a4-8903-2bfce7ca8d63',
    '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233',
    1,
    'Calendar',
    'Calendar',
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
    '43c41247-40e8-4ebe-b886-7039eabcde8a',
    '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233',
    2,
    'Collaboration',
    'Collaboration',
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
    'b2385aaa-c99f-43a2-978e-d7945cee8a19',
    '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233',
    3,
    'Community',
    'Community',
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
    'dab119a4-17ed-475a-9c42-62b015281b69',
    '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233',
    4,
    'Email',
    'Email',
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
    '86711a04-190a-4f90-a727-fb67946f7830',
    '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233',
    5,
    'Other',
    'Other',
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
    '7c3be63c-6a02-4f0c-930a-76055df1aa3b',
    '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233',
    6,
    'Portal',
    'Portal',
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
    '3133f682-233c-429f-8806-12e35a00c5ac',
    '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233',
    7,
    'Shared Mailbox',
    'Shared Mailbox',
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
    'a16dc420-85f1-42ed-9524-875f4b5444f4',
    '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233',
    8,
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
    'bcf03287-fbbd-4c26-a7f1-3bd7581e4543',
    '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233',
    9,
    'Teams',
    'Teams',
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
    '5a31a978-1ec8-4671-99a9-03fcfa780b87',
    '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233',
    10,
    'Ticket',
    'Ticket',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '6BCD71D5-E5A6-4D2B-A6E4-4FFEBADD2233';
/* SQL text to sync 5 entity field value row(s) for entity field ID AE136949-A22A-470E-92F5-1F2DBD048417 */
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
    '353397a9-c27d-4c3e-bd44-b936fb1bef84',
    'AE136949-A22A-470E-92F5-1F2DBD048417',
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
    '2dc2922a-9afe-43c5-ae1d-cc001fd830e6',
    'AE136949-A22A-470E-92F5-1F2DBD048417',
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
    'e7dfa35b-5d0f-4891-9664-114221b727bf',
    'AE136949-A22A-470E-92F5-1F2DBD048417',
    3,
    'Pending Approval',
    'Pending Approval',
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
    '3d401d01-0d40-4579-b6c9-4db9c7304606',
    'AE136949-A22A-470E-92F5-1F2DBD048417',
    4,
    'Queued Undo',
    'Queued Undo',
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
    '00e74e20-8f78-4d74-a74c-0d94bf18347e',
    'AE136949-A22A-470E-92F5-1F2DBD048417',
    5,
    'Sent',
    'Sent',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID AE136949-A22A-470E-92F5-1F2DBD048417 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'AE136949-A22A-470E-92F5-1F2DBD048417';
/* SQL text to sync 3 entity field value row(s) for entity field ID E50E3D3D-5D51-45C1-916E-E1F978D24D75 */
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
    '5b849c0e-06b1-4488-bea3-559abee0bae5',
    'E50E3D3D-5D51-45C1-916E-E1F978D24D75',
    1,
    'Inline T0',
    'Inline T0',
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
    'b8d66e0a-bf56-472a-a479-9fa8ff33bada',
    'E50E3D3D-5D51-45C1-916E-E1F978D24D75',
    2,
    'Private Link',
    'Private Link',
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
    '8394c1da-3362-47c3-8cb4-12ce804cfa28',
    'E50E3D3D-5D51-45C1-916E-E1F978D24D75',
    3,
    'Shared Snapshot',
    'Shared Snapshot',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID E50E3D3D-5D51-45C1-916E-E1F978D24D75 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'E50E3D3D-5D51-45C1-916E-E1F978D24D75';
/* SQL text to sync 5 entity field value row(s) for entity field ID D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582 */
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
    '7bcd3147-379d-4ece-a44e-5edc43c11923',
    'D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582',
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
    '7b023a0b-9c42-4e5a-97ea-e8aaaa933eb3',
    'D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582',
    2,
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
    '83159e6a-e3a1-4990-a257-42ab54595e82',
    'D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582',
    3,
    'Corrected',
    'Corrected',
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
    '30e8cc1c-ea20-419f-94ba-410c53343b6c',
    'D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582',
    4,
    'Dismissed',
    'Dismissed',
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
    '51bd7ff1-2651-47f9-9b35-c1a389d4a78f',
    'D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582',
    5,
    'Retracted',
    'Retracted',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'D382E2F0-BC30-4BCE-A8A5-1CCFBFB22582';
/* SQL text to sync 3 entity field value row(s) for entity field ID 484B364A-B71E-40A3-BBE7-2D061C51C7B3 */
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
    'd350a050-29a4-4589-abb2-3ca08fe1071e',
    '484B364A-B71E-40A3-BBE7-2D061C51C7B3',
    1,
    'Org Default',
    'Org Default',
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
    'eeeee8b3-b66f-4052-88b5-028d791a42d6',
    '484B364A-B71E-40A3-BBE7-2D061C51C7B3',
    2,
    'Org Lock',
    'Org Lock',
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
    'c3976b3c-514b-4c4b-9e22-951efa1e90ac',
    '484B364A-B71E-40A3-BBE7-2D061C51C7B3',
    3,
    'User',
    'User',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 484B364A-B71E-40A3-BBE7-2D061C51C7B3 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '484B364A-B71E-40A3-BBE7-2D061C51C7B3';
/* SQL text to sync 3 entity field value row(s) for entity field ID C34BB1CE-88C5-412E-92CD-A10745AA429C */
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
    'fe06051e-f322-4b86-97d9-925176dbe709',
    'C34BB1CE-88C5-412E-92CD-A10745AA429C',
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
    '10375aaa-640a-4e94-a12b-0d47e1738406',
    'C34BB1CE-88C5-412E-92CD-A10745AA429C',
    2,
    'First Party',
    'First Party',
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
    'aa30eec6-c660-4f36-817f-9890f32e4f49',
    'C34BB1CE-88C5-412E-92CD-A10745AA429C',
    3,
    'Open App',
    'Open App',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID C34BB1CE-88C5-412E-92CD-A10745AA429C */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'C34BB1CE-88C5-412E-92CD-A10745AA429C';
/* SQL text to sync 6 entity field value row(s) for entity field ID 426AC88B-C51A-40DF-B815-FEA2521DB0BE */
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
    '5b71b335-4642-48a8-af05-337d6dd1126d',
    '426AC88B-C51A-40DF-B815-FEA2521DB0BE',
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
    'e5ae5404-c6b2-4ad1-bd43-f86679eefb79',
    '426AC88B-C51A-40DF-B815-FEA2521DB0BE',
    2,
    'Local Fixture',
    'Local Fixture',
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
    '966b9be5-368c-45c0-844a-8edee7a489fe',
    '426AC88B-C51A-40DF-B815-FEA2521DB0BE',
    3,
    'Native MJ Auth',
    'Native MJ Auth',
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
    '6ae73af7-a975-4bd8-915e-660a7e2bbd2c',
    '426AC88B-C51A-40DF-B815-FEA2521DB0BE',
    4,
    'OAuth Delegated',
    'OAuth Delegated',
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
    'dc933506-73bc-4b9a-9ef7-e2e1a13e3e5b',
    '426AC88B-C51A-40DF-B815-FEA2521DB0BE',
    5,
    'OAuth Org Scoped',
    'OAuth Org Scoped',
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
    '2e7fc845-f1e8-424b-a198-353fb597a98a',
    '426AC88B-C51A-40DF-B815-FEA2521DB0BE',
    6,
    'Socket App Token',
    'Socket App Token',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 426AC88B-C51A-40DF-B815-FEA2521DB0BE */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '426AC88B-C51A-40DF-B815-FEA2521DB0BE';
/* SQL text to sync 4 entity field value row(s) for entity field ID C800F04E-23C5-481E-8BAA-A2DC8E31980B */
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
    '2f847d1c-4a6d-4c7c-b313-b9aef9e116c8',
    'C800F04E-23C5-481E-8BAA-A2DC8E31980B',
    1,
    'Department',
    'Department',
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
    '94733723-c21d-49d5-a37c-782783977882',
    'C800F04E-23C5-481E-8BAA-A2DC8E31980B',
    2,
    'Organization',
    'Organization',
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
    'd5729014-a81b-42e2-94c4-5ef752e932f1',
    'C800F04E-23C5-481E-8BAA-A2DC8E31980B',
    3,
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
    'ec6553b9-f6ee-48ed-88f7-910c7ac711ca',
    'C800F04E-23C5-481E-8BAA-A2DC8E31980B',
    4,
    'User',
    'User',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID C800F04E-23C5-481E-8BAA-A2DC8E31980B */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'C800F04E-23C5-481E-8BAA-A2DC8E31980B';
/* SQL text to sync 3 entity field value row(s) for entity field ID 105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B */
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
    '889492d0-3673-44ff-8605-47297ff0e5a1',
    '105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B',
    1,
    'Native Virtual',
    'Native Virtual',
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
    '4e466735-c5d8-4090-9176-01e205c73255',
    '105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B',
    2,
    'Org Shared',
    'Org Shared',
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
    '1aea3100-51a0-4508-9612-0c2d6b92c624',
    '105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B',
    3,
    'Personal',
    'Personal',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '105B8CF1-8FF6-4EDD-90B1-B096BB6D3D0B';
/* SQL text to sync 4 entity field value row(s) for entity field ID D11BB272-6E86-4E05-9292-9D90343EEACC */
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
    '87551781-23cd-48b8-9824-056d4b5b94dc',
    'D11BB272-6E86-4E05-9292-9D90343EEACC',
    1,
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
    '179842a4-8035-4619-a74e-dcf66527c85c',
    'D11BB272-6E86-4E05-9292-9D90343EEACC',
    2,
    'Healthy',
    'Healthy',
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
    'e4231d3a-4a90-49aa-9ef9-921e8b97560b',
    'D11BB272-6E86-4E05-9292-9D90343EEACC',
    3,
    'Reauth Required',
    'Reauth Required',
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
    'ba81fb59-6d2b-461a-bca3-321361e6fb80',
    'D11BB272-6E86-4E05-9292-9D90343EEACC',
    4,
    'Throttled',
    'Throttled',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID D11BB272-6E86-4E05-9292-9D90343EEACC */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'D11BB272-6E86-4E05-9292-9D90343EEACC';
/* Create Entity Relationship: MJ: AI Agent Runs -> MJ: Inbox Messages (One To Many via InitiatedByAgentRunID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '965f499a-ee73-4632-8574-6576c2bf4725' OR ("EntityID" = '5190AF93-4C39-4429-BDAA-0AEB492A0256' AND "RelatedEntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "RelatedEntityJoinField" = 'InitiatedByAgentRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('965f499a-ee73-4632-8574-6576c2bf4725', '5190AF93-4C39-4429-BDAA-0AEB492A0256', '70907986-0493-4DF3-BB58-F475214FABE3', 'InitiatedByAgentRunID', 'One To Many', TRUE, TRUE, 25, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'cfe6c0f9-9023-4526-ad80-b48c1361d562' OR ("EntityID" = 'CDB135CC-6D3C-480B-90AE-25B7805F82C1' AND "RelatedEntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "RelatedEntityJoinField" = 'AIAgentID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cfe6c0f9-9023-4526-ad80-b48c1361d562', 'CDB135CC-6D3C-480B-90AE-25B7805F82C1', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C', 'AIAgentID', 'One To Many', TRUE, TRUE, 54, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'bf8088d4-f92b-420d-ad39-5cfac490d0c1' OR ("EntityID" = '4FEF4C30-EE53-4E32-80DC-286D9C07E75A' AND "RelatedEntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "RelatedEntityJoinField" = 'ResolverID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bf8088d4-f92b-420d-ad39-5cfac490d0c1', '4FEF4C30-EE53-4E32-80DC-286D9C07E75A', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'ResolverID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '2cc576a2-30b5-4da8-b6c6-726880b3741c' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "RelatedEntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "RelatedEntityJoinField" = 'ChannelTypeID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2cc576a2-30b5-4da8-b6c6-726880b3741c', '6F39480F-4906-4558-941F-29F431B3BA3E', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'ChannelTypeID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '82757955-fe2d-42fb-9178-8c7c058ec285' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "RelatedEntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "RelatedEntityJoinField" = 'ThreadID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('82757955-fe2d-42fb-9178-8c7c058ec285', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'ThreadID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'bb7f91dd-54ad-4e8b-84ac-25168513c60d' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "RelatedEntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "RelatedEntityJoinField" = 'ThreadID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bb7f91dd-54ad-4e8b-84ac-25168513c60d', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', '70907986-0493-4DF3-BB58-F475214FABE3', 'ThreadID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ee912788-ecb9-46e1-b701-86ff0f76ae33' OR ("EntityID" = '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D' AND "RelatedEntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "RelatedEntityJoinField" = 'PromotionSinkID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ee912788-ecb9-46e1-b701-86ff0f76ae33', '2971F8E0-ADBD-4037-AA1F-4DBD7B89F70D', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'PromotionSinkID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'a3f6c935-6a11-4dfd-b850-0eee374fdbc0' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "RelatedEntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "RelatedEntityJoinField" = 'UserConnectedAccountTypeID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a3f6c935-6a11-4dfd-b850-0eee374fdbc0', 'D549132E-82B8-4062-96F3-50064713610A', '6F39480F-4906-4558-941F-29F431B3BA3E', 'UserConnectedAccountTypeID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '28b5b1b5-439b-48dc-84dc-9a3364d7c5e5' OR ("EntityID" = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND "RelatedEntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "RelatedEntityJoinField" = 'DefaultTriagePromptID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('28b5b1b5-439b-48dc-84dc-9a3364d7c5e5', '73AD0238-8B56-EF11-991A-6045BDEBA539', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'DefaultTriagePromptID', 'One To Many', TRUE, TRUE, 29, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'c1af174d-229d-46e6-bb4e-04a32090293f' OR ("EntityID" = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND "RelatedEntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "RelatedEntityJoinField" = 'DefaultDraftPromptID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c1af174d-229d-46e6-bb4e-04a32090293f', '73AD0238-8B56-EF11-991A-6045BDEBA539', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'DefaultDraftPromptID', 'One To Many', TRUE, TRUE, 30, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '864c4a79-9ddc-4720-9999-17db260a6e89' OR ("EntityID" = '73AD0238-8B56-EF11-991A-6045BDEBA539' AND "RelatedEntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "RelatedEntityJoinField" = 'DefaultEntityLinkPromptID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('864c4a79-9ddc-4720-9999-17db260a6e89', '73AD0238-8B56-EF11-991A-6045BDEBA539', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'DefaultEntityLinkPromptID', 'One To Many', TRUE, TRUE, 31, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '056c6b04-0f80-4783-98fd-ba470e047737' OR ("EntityID" = 'DA238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "RelatedEntityJoinField" = 'RoleID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('056c6b04-0f80-4783-98fd-ba470e047737', 'DA238F34-2837-EF11-86D4-6045BDEE16E6', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'RoleID', 'One To Many', TRUE, TRUE, 24, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '91e67ed5-3f82-438b-b18c-d69861f28b44' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "RelatedEntityJoinField" = 'TargetEntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('91e67ed5-3f82-438b-b18c-d69861f28b44', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'TargetEntityID', 'One To Many', TRUE, TRUE, 138, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '15980264-ed40-4c4c-b358-1a77111b3420' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "RelatedEntityJoinField" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('15980264-ed40-4c4c-b358-1a77111b3420', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'OwnerUserID', 'One To Many', TRUE, TRUE, 182, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'f93543d1-757b-4101-b8a5-7f97b0342043' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "RelatedEntityJoinField" = 'AssignedUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f93543d1-757b-4101-b8a5-7f97b0342043', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'AssignedUserID', 'One To Many', TRUE, TRUE, 183, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '5b76ba7a-12f4-4915-b45b-110bbc021536' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "RelatedEntityJoinField" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5b76ba7a-12f4-4915-b45b-110bbc021536', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'OwnerUserID', 'One To Many', TRUE, TRUE, 184, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '30de524a-6452-43cc-9a68-1a09fd7e8b87' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "RelatedEntityJoinField" = 'ResolvedForUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('30de524a-6452-43cc-9a68-1a09fd7e8b87', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'ResolvedForUserID', 'One To Many', TRUE, TRUE, 185, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'bc60c581-bb39-4d1b-b156-104a57a6c879' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "RelatedEntityJoinField" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bc60c581-bb39-4d1b-b156-104a57a6c879', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'OwnerUserID', 'One To Many', TRUE, TRUE, 186, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '0efbacbc-79be-4a31-a306-a16d2a5ec011' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "RelatedEntityJoinField" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0efbacbc-79be-4a31-a306-a16d2a5ec011', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47', 'OwnerUserID', 'One To Many', TRUE, TRUE, 187, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '9545e253-18fa-4b92-9f58-5edf7752d6a7' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "RelatedEntityJoinField" = 'UserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9545e253-18fa-4b92-9f58-5edf7752d6a7', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '00047FDD-0029-4FFA-8F7B-F17AFF34355E', 'UserID', 'One To Many', TRUE, TRUE, 188, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '123c05d2-bdc8-47f0-a81f-b0199087a4d3' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "RelatedEntityJoinField" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('123c05d2-bdc8-47f0-a81f-b0199087a4d3', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '70907986-0493-4DF3-BB58-F475214FABE3', 'OwnerUserID', 'One To Many', TRUE, TRUE, 189, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '1bd92953-2063-4543-8392-1a0c552a2417' OR ("EntityID" = '3E248F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "RelatedEntityJoinField" = 'ActionExecutionLogID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1bd92953-2063-4543-8392-1a0c552a2417', '3E248F34-2837-EF11-86D4-6045BDEE16E6', '70907986-0493-4DF3-BB58-F475214FABE3', 'ActionExecutionLogID', 'One To Many', TRUE, TRUE, 3, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '376029b6-5301-49af-a97a-929cc64cfdd0' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "RelatedEntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "RelatedEntityJoinField" = 'TriageCategoryID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('376029b6-5301-49af-a97a-929cc64cfdd0', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'TriageCategoryID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '75ea7127-e94b-4199-82d3-97811e6f4984' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "RelatedEntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "RelatedEntityJoinField" = 'ParentID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('75ea7127-e94b-4199-82d3-97811e6f4984', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD', 'ParentID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '4ec7d1ed-6983-4923-9110-fd582c3e03ca' OR ("EntityID" = 'F3C49FE2-B5D9-40D4-8562-6596261772A0' AND "RelatedEntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "RelatedEntityJoinField" = 'ApprovalRequestID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4ec7d1ed-6983-4923-9110-fd582c3e03ca', 'F3C49FE2-B5D9-40D4-8562-6596261772A0', '70907986-0493-4DF3-BB58-F475214FABE3', 'ApprovalRequestID', 'One To Many', TRUE, TRUE, 5, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '4a5c784f-3d09-4daf-8c6c-8c4377bf6cc4' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "RelatedEntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "RelatedEntityJoinField" = 'AccountID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4a5c784f-3d09-4daf-8c6c-8c4377bf6cc4', '732C52C9-E214-4011-9292-83C0BFBEB87D', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'AccountID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '50c3f54d-1202-4d0e-a6b1-44551b20bf07' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "RelatedEntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "RelatedEntityJoinField" = 'AccountID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('50c3f54d-1202-4d0e-a6b1-44551b20bf07', '732C52C9-E214-4011-9292-83C0BFBEB87D', '70907986-0493-4DF3-BB58-F475214FABE3', 'AccountID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'c43c6e3a-4887-4f78-a1db-700af2a8b3fd' OR ("EntityID" = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND "RelatedEntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "RelatedEntityJoinField" = 'CredentialID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c43c6e3a-4887-4f78-a1db-700af2a8b3fd', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'CredentialID', 'One To Many', TRUE, TRUE, 23, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ecb07d10-901c-4e21-bc90-dc92da014cb5' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "RelatedEntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "RelatedEntityJoinField" = 'UserConnectedAccountID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ecb07d10-901c-4e21-bc90-dc92da014cb5', 'B37E9516-3933-4B91-899B-9B192F025C71', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'UserConnectedAccountID', 'One To Many', TRUE, TRUE, 5, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '7fdbc75d-bf85-41b3-bbb6-22094c784285' OR ("EntityID" = '7C1C98D0-3978-4CE8-8E3F-C90301E59767' AND "RelatedEntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "RelatedEntityJoinField" = 'TriagePromptRunID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7fdbc75d-bf85-41b3-bbb6-22094c784285', '7C1C98D0-3978-4CE8-8E3F-C90301E59767', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F', 'TriagePromptRunID', 'One To Many', TRUE, TRUE, 19, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'd3fcc9fa-412b-423d-a86b-e65e83506e5d' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "RelatedEntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "RelatedEntityJoinField" = 'MessageID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d3fcc9fa-412b-423d-a86b-e65e83506e5d', '70907986-0493-4DF3-BB58-F475214FABE3', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8', 'MessageID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ea11e76b-ee14-45a7-9529-35cfab167b97' OR ("EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E' AND "Name" = 'UserConnectedAccountType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ea11e76b-ee14-45a7-9529-35cfab167b97', '6F39480F-4906-4558-941F-29F431B3BA3E' /* Entity: MJ: Inbox Channel Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '6F39480F-4906-4558-941F-29F431B3BA3E'), 'UserConnectedAccountType', 'User Connected Account Type', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a9559c07-2a9d-4b12-a480-7d8fab09a9f7' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'OwnerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a9559c07-2a9d-4b12-a480-7d8fab09a9f7', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'OwnerUser', 'Owner User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '573fb57c-e445-47eb-93bd-bc975bfeee3e' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'AssignedUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('573fb57c-e445-47eb-93bd-bc975bfeee3e', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'AssignedUser', 'Assigned User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '22bcfc1b-cfc0-4d1b-95a5-344d35e251c2' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'TriageCategory')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('22bcfc1b-cfc0-4d1b-95a5-344d35e251c2', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'TriageCategory', 'Triage Category', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b8348108-d508-427e-a289-20b185759b58' OR ("EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' AND "Name" = 'TriagePromptRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b8348108-d508-427e-a289-20b185759b58', '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F' /* Entity: MJ: Inbox Threads */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '42ACAEEF-0DCC-4A2C-B974-388634AE3C5F'), 'TriagePromptRun', 'Triage Prompt Run', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2d77cc44-b8a2-44e4-8147-546620392f91' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = 'Parent')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2d77cc44-b8a2-44e4-8147-546620392f91', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), 'Parent', 'Parent', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '85cf879b-8310-42a5-9100-93ac7501fd96' OR ("EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' AND "Name" = 'OwnerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('85cf879b-8310-42a5-9100-93ac7501fd96', 'A693997F-A5B9-4B0C-9B74-62FCE91131CD' /* Entity: MJ: Inbox Categories */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'A693997F-A5B9-4B0C-9B74-62FCE91131CD'), 'OwnerUser', 'Owner User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b2a3964b-2598-48d8-a92b-a36d05ff5ec6' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'ResolvedForUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b2a3964b-2598-48d8-a92b-a36d05ff5ec6', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'ResolvedForUser', 'Resolved For User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e20e8bc3-12f6-4e57-acf9-810cfeb35b96' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'TargetEntity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e20e8bc3-12f6-4e57-acf9-810cfeb35b96', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'TargetEntity', 'Target Entity', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cbaa99b4-dd69-49ff-ab5f-eb8d2674d9f8' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'Resolver')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cbaa99b4-dd69-49ff-ab5f-eb8d2674d9f8', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'Resolver', 'Resolver', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ce08bbeb-9fff-43d8-be32-2c67fcc12151' OR ("EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' AND "Name" = 'PromotionSink')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ce08bbeb-9fff-43d8-be32-2c67fcc12151', 'FC27A550-5ABC-44DD-A4D8-681547EC45E8' /* Entity: MJ: Inbox Entity Links */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FC27A550-5ABC-44DD-A4D8-681547EC45E8'), 'PromotionSink', 'Promotion Sink', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '298b0908-d972-46f6-b910-39e9736dcec6' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'ChannelType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('298b0908-d972-46f6-b910-39e9736dcec6', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'ChannelType', 'Channel Type', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1f1cad3c-e68b-42e4-9fe6-353af2964d7d' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'OwnerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1f1cad3c-e68b-42e4-9fe6-353af2964d7d', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'OwnerUser', 'Owner User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bd366b4b-d803-4c6d-918b-add0eab65d56' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "Name" = 'Credential')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bd366b4b-d803-4c6d-918b-add0eab65d56', '732C52C9-E214-4011-9292-83C0BFBEB87D' /* Entity: MJ: Inbox Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D'), 'Credential', 'Credential', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '619e9567-2d1e-4d05-b2ba-a4fe70bfbe55' OR ("EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' AND "Name" = 'AIAgent')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('619e9567-2d1e-4d05-b2ba-a4fe70bfbe55', '41135D66-6AF2-4FD1-8561-90CE5E37EB5C' /* Entity: MJ: Inbox Agent Extensions */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '41135D66-6AF2-4FD1-8561-90CE5E37EB5C'), 'AIAgent', 'AI Agent', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a6db6e9b-2ba7-46a2-9a19-9ce506be53ac' OR ("EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' AND "Name" = 'OwnerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a6db6e9b-2ba7-46a2-9a19-9ce506be53ac', 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47' /* Entity: MJ: Inbox Rules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B4838040-5C2F-4D48-B4B9-D3AF08EF6F47'), 'OwnerUser', 'Owner User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '195c7797-5e7f-487a-b277-6387c317144a' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'Role')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('195c7797-5e7f-487a-b277-6387c317144a', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'Role', 'Role', NULL, 'nvarchar', 100, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '191ac500-3ff6-4d4e-b5ff-129c20dbf2ad' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'User')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('191ac500-3ff6-4d4e-b5ff-129c20dbf2ad', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'User', 'User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '173396f7-79c8-405c-99eb-9dfe8a5b2318' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'DefaultTriagePrompt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('173396f7-79c8-405c-99eb-9dfe8a5b2318', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'DefaultTriagePrompt', 'Default Triage Prompt', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2891257f-0bd8-4daa-899a-667f1c2c3c6e' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'DefaultDraftPrompt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2891257f-0bd8-4daa-899a-667f1c2c3c6e', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'DefaultDraftPrompt', 'Default Draft Prompt', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '11b6e9a4-95df-4937-89ee-344db04fbd78' OR ("EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E' AND "Name" = 'DefaultEntityLinkPrompt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('11b6e9a4-95df-4937-89ee-344db04fbd78', '00047FDD-0029-4FFA-8F7B-F17AFF34355E' /* Entity: MJ: Inbox Governance Policies */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '00047FDD-0029-4FFA-8F7B-F17AFF34355E'), 'DefaultEntityLinkPrompt', 'Default Entity Link Prompt', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '89cacbb5-f9c8-40cc-8cc6-00ab66f75859' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'OwnerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('89cacbb5-f9c8-40cc-8cc6-00ab66f75859', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'OwnerUser', 'Owner User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '98e0645a-b7ab-4538-823c-0664a660eca4' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'InitiatedByAgentRun')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('98e0645a-b7ab-4538-823c-0664a660eca4', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'InitiatedByAgentRun', 'Initiated By Agent Run', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '511f59cf-2598-4fd1-9f16-37fb0201157b' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'ActionExecutionLog')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('511f59cf-2598-4fd1-9f16-37fb0201157b', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'ActionExecutionLog', 'Action Execution Log', NULL, 'nvarchar', 850, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Accounts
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
          AND t.relname = 'InboxAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ChannelTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_account_channel_type_id"
            ON "__mj"."InboxAccount" ("ChannelTypeID");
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
          AND t.relname = 'InboxAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_account_owner_user_id"
            ON "__mj"."InboxAccount" ("OwnerUserID");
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
          AND t.relname = 'InboxAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserConnectedAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_account_user_connected_account_id"
            ON "__mj"."InboxAccount" ("UserConnectedAccountID");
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
          AND t.relname = 'InboxAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CredentialID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_account_credential_id"
            ON "__mj"."InboxAccount" ("CredentialID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Accounts
-- Item: vwInboxAccounts
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Accounts
-----               SCHEMA:      __mj
-----               BASE TABLE:  InboxAccount
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwInboxAccounts"
AS
SELECT
    i.*,
    MJInboxChannelType_ChannelTypeID."Name" AS "ChannelType",
    MJUser_OwnerUserID."Name" AS "OwnerUser",
    MJCredential_CredentialID."Name" AS "Credential"
FROM
    "__mj"."InboxAccount" AS i
LEFT OUTER JOIN
    "__mj"."InboxChannelType" AS MJInboxChannelType_ChannelTypeID
  ON
    "i"."ChannelTypeID" = MJInboxChannelType_ChannelTypeID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "i"."OwnerUserID" = MJUser_OwnerUserID."ID"
LEFT OUTER JOIN
    "__mj"."Credential" AS MJCredential_CredentialID
  ON
    "i"."CredentialID" = MJCredential_CredentialID."ID"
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
    AND c.relname = 'vwInboxAccounts'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxAccounts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxAccounts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxAccounts');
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
        AND tc.relname = 'vwInboxAccounts'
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
                           AND tc.relname = 'vwInboxAccounts'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwInboxAccounts', v_target_owner_name) AS label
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
      '__mj', 'vwInboxAccounts', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwInboxAccounts" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwInboxAccounts', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxAccounts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxAccounts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxAccounts');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxAccounts" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxAccounts" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxAccounts" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxAccounts" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxAccounts" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxAccounts" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxAccounts" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."InboxAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwInboxAccounts'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxAccount" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxAccount" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxAccount" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Accounts
-- Item: spCreateInboxAccount
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR InboxAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateInboxAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateInboxAccount"(
    p_id UUID DEFAULT NULL,
    p_channeltypeid UUID DEFAULT NULL,
    p_owneruserid_clear boolean DEFAULT false,
    p_owneruserid UUID DEFAULT NULL,
    p_userconnectedaccountid_clear boolean DEFAULT false,
    p_userconnectedaccountid UUID DEFAULT NULL,
    p_credentialid_clear boolean DEFAULT false,
    p_credentialid UUID DEFAULT NULL,
    p_accountscope varchar(30) DEFAULT NULL,
    p_displaylabel varchar(200) DEFAULT NULL,
    p_addressorhandle_clear boolean DEFAULT false,
    p_addressorhandle varchar(320) DEFAULT NULL,
    p_synccursorjson_clear boolean DEFAULT false,
    p_synccursorjson TEXT DEFAULT NULL,
    p_syncpolicyjson_clear boolean DEFAULT false,
    p_syncpolicyjson TEXT DEFAULT NULL,
    p_healthstatus varchar(30) DEFAULT NULL,
    p_lastsyncerror_clear boolean DEFAULT false,
    p_lastsyncerror TEXT DEFAULT NULL,
    p_lastsyncedat_clear boolean DEFAULT false,
    p_lastsyncedat TIMESTAMPTZ DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxAccounts" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."InboxAccount"
        (
            "ID",
            "ChannelTypeID",
                "OwnerUserID",
                "UserConnectedAccountID",
                "CredentialID",
                "AccountScope",
                "DisplayLabel",
                "AddressOrHandle",
                "SyncCursorJSON",
                "SyncPolicyJSON",
                "HealthStatus",
                "LastSyncError",
                "LastSyncedAt",
                "IsActive"
        )
    VALUES
        (
            v_new_id,
            p_channeltypeid,
                CASE WHEN p_owneruserid_clear = true THEN NULL ELSE COALESCE(p_owneruserid, NULL) END,
                CASE WHEN p_userconnectedaccountid_clear = true THEN NULL ELSE COALESCE(p_userconnectedaccountid, NULL) END,
                CASE WHEN p_credentialid_clear = true THEN NULL ELSE COALESCE(p_credentialid, NULL) END,
                COALESCE(p_accountscope, 'Personal'),
                p_displaylabel,
                CASE WHEN p_addressorhandle_clear = true THEN NULL ELSE COALESCE(p_addressorhandle, NULL) END,
                CASE WHEN p_synccursorjson_clear = true THEN NULL ELSE COALESCE(p_synccursorjson, NULL) END,
                CASE WHEN p_syncpolicyjson_clear = true THEN NULL ELSE COALESCE(p_syncpolicyjson, NULL) END,
                COALESCE(p_healthstatus, 'Healthy'),
                CASE WHEN p_lastsyncerror_clear = true THEN NULL ELSE COALESCE(p_lastsyncerror, NULL) END,
                CASE WHEN p_lastsyncedat_clear = true THEN NULL ELSE COALESCE(p_lastsyncedat, NULL) END,
                COALESCE(p_isactive, TRUE)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwInboxAccounts"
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
          AND p.proname = 'spCreateInboxAccount'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."InboxAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxAccount" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxAccount" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxAccount" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Accounts
-- Item: spUpdateInboxAccount
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR InboxAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateInboxAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateInboxAccount"(
    p_id UUID,
    p_channeltypeid UUID DEFAULT NULL,
    p_owneruserid_clear boolean DEFAULT false,
    p_owneruserid UUID DEFAULT NULL,
    p_userconnectedaccountid_clear boolean DEFAULT false,
    p_userconnectedaccountid UUID DEFAULT NULL,
    p_credentialid_clear boolean DEFAULT false,
    p_credentialid UUID DEFAULT NULL,
    p_accountscope varchar(30) DEFAULT NULL,
    p_displaylabel varchar(200) DEFAULT NULL,
    p_addressorhandle_clear boolean DEFAULT false,
    p_addressorhandle varchar(320) DEFAULT NULL,
    p_synccursorjson_clear boolean DEFAULT false,
    p_synccursorjson TEXT DEFAULT NULL,
    p_syncpolicyjson_clear boolean DEFAULT false,
    p_syncpolicyjson TEXT DEFAULT NULL,
    p_healthstatus varchar(30) DEFAULT NULL,
    p_lastsyncerror_clear boolean DEFAULT false,
    p_lastsyncerror TEXT DEFAULT NULL,
    p_lastsyncedat_clear boolean DEFAULT false,
    p_lastsyncedat TIMESTAMPTZ DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxAccounts" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."InboxAccount"
    SET
        "ChannelTypeID" = COALESCE(p_channeltypeid, "ChannelTypeID"),
        "OwnerUserID" = CASE WHEN p_owneruserid_clear = true THEN NULL ELSE COALESCE(p_owneruserid, "OwnerUserID") END,
        "UserConnectedAccountID" = CASE WHEN p_userconnectedaccountid_clear = true THEN NULL ELSE COALESCE(p_userconnectedaccountid, "UserConnectedAccountID") END,
        "CredentialID" = CASE WHEN p_credentialid_clear = true THEN NULL ELSE COALESCE(p_credentialid, "CredentialID") END,
        "AccountScope" = COALESCE(p_accountscope, "AccountScope"),
        "DisplayLabel" = COALESCE(p_displaylabel, "DisplayLabel"),
        "AddressOrHandle" = CASE WHEN p_addressorhandle_clear = true THEN NULL ELSE COALESCE(p_addressorhandle, "AddressOrHandle") END,
        "SyncCursorJSON" = CASE WHEN p_synccursorjson_clear = true THEN NULL ELSE COALESCE(p_synccursorjson, "SyncCursorJSON") END,
        "SyncPolicyJSON" = CASE WHEN p_syncpolicyjson_clear = true THEN NULL ELSE COALESCE(p_syncpolicyjson, "SyncPolicyJSON") END,
        "HealthStatus" = COALESCE(p_healthstatus, "HealthStatus"),
        "LastSyncError" = CASE WHEN p_lastsyncerror_clear = true THEN NULL ELSE COALESCE(p_lastsyncerror, "LastSyncError") END,
        "LastSyncedAt" = CASE WHEN p_lastsyncedat_clear = true THEN NULL ELSE COALESCE(p_lastsyncedat, "LastSyncedAt") END,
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
    SELECT * FROM "__mj"."vwInboxAccounts"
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
          AND p.proname = 'spUpdateInboxAccount'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."InboxAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."InboxAccount" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "ChannelTypeID", "OwnerUserID", "UserConnectedAccountID", "CredentialID", "AccountScope", "DisplayLabel", "AddressOrHandle", "SyncCursorJSON", "SyncPolicyJSON", "HealthStatus", "LastSyncError", "LastSyncedAt", "IsActive") ON TABLE "__mj"."InboxAccount" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "ChannelTypeID", "OwnerUserID", "UserConnectedAccountID", "CredentialID", "AccountScope", "DisplayLabel", "AddressOrHandle", "SyncCursorJSON", "SyncPolicyJSON", "HealthStatus", "LastSyncError", "LastSyncedAt", "IsActive") ON TABLE "__mj"."InboxAccount" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxAccount table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_inbox_account"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_inbox_account" ON "__mj"."InboxAccount";

CREATE TRIGGER "trg_update_inbox_account"
BEFORE UPDATE ON "__mj"."InboxAccount"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_inbox_account"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Accounts
-- Item: spDeleteInboxAccount
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR InboxAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteInboxAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteInboxAccount"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."InboxAccount"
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
          AND p.proname = 'spDeleteInboxAccount'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."InboxAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."InboxAccount" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxAccount" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxAccount" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Agent Extensions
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
          AND t.relname = 'InboxAgentExtension'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AIAgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_agent_extension_ai_agent_id"
            ON "__mj"."InboxAgentExtension" ("AIAgentID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Agent Extensions
-- Item: vwInboxAgentExtensions
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Agent Extensions
-----               SCHEMA:      __mj
-----               BASE TABLE:  InboxAgentExtension
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwInboxAgentExtensions"
AS
SELECT
    i.*,
    MJAIAgent_AIAgentID."Name" AS "AIAgent"
FROM
    "__mj"."InboxAgentExtension" AS i
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_AIAgentID
  ON
    "i"."AIAgentID" = MJAIAgent_AIAgentID."ID"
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
    AND c.relname = 'vwInboxAgentExtensions'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxAgentExtensions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxAgentExtensions'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxAgentExtensions');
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
        AND tc.relname = 'vwInboxAgentExtensions'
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
                           AND tc.relname = 'vwInboxAgentExtensions'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwInboxAgentExtensions', v_target_owner_name) AS label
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
      '__mj', 'vwInboxAgentExtensions', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwInboxAgentExtensions" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwInboxAgentExtensions', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxAgentExtensions', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxAgentExtensions'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxAgentExtensions');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxAgentExtensions" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxAgentExtensions" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxAgentExtensions" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxAgentExtensions" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxAgentExtensions" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxAgentExtensions" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxAgentExtensions" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."InboxAgentExtension" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwInboxAgentExtensions'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxAgentExtension" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Agent Extensions
-- Item: spCreateInboxAgentExtension
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR InboxAgentExtension
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateInboxAgentExtension'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateInboxAgentExtension"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_displayname varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_driverclass varchar(255) DEFAULT NULL,
    p_aiagentid_clear boolean DEFAULT false,
    p_aiagentid UUID DEFAULT NULL,
    p_uislotsjson TEXT DEFAULT NULL,
    p_subscribedeventsjson TEXT DEFAULT NULL,
    p_requiredscopesjson TEXT DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_isenabled BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxAgentExtensions" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."InboxAgentExtension"
        (
            "ID",
            "Name",
                "DisplayName",
                "Description",
                "DriverClass",
                "AIAgentID",
                "UISlotsJSON",
                "SubscribedEventsJSON",
                "RequiredScopesJSON",
                "Priority",
                "IsEnabled"
        )
    VALUES
        (
            v_new_id,
            p_name,
                p_displayname,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_driverclass,
                CASE WHEN p_aiagentid_clear = true THEN NULL ELSE COALESCE(p_aiagentid, NULL) END,
                p_uislotsjson,
                p_subscribedeventsjson,
                p_requiredscopesjson,
                COALESCE(p_priority, 100),
                COALESCE(p_isenabled, FALSE)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwInboxAgentExtensions"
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
          AND p.proname = 'spCreateInboxAgentExtension'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."InboxAgentExtension" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxAgentExtension" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxAgentExtension" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxAgentExtension" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Agent Extensions
-- Item: spUpdateInboxAgentExtension
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR InboxAgentExtension
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateInboxAgentExtension'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateInboxAgentExtension"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_displayname varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_driverclass varchar(255) DEFAULT NULL,
    p_aiagentid_clear boolean DEFAULT false,
    p_aiagentid UUID DEFAULT NULL,
    p_uislotsjson TEXT DEFAULT NULL,
    p_subscribedeventsjson TEXT DEFAULT NULL,
    p_requiredscopesjson TEXT DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_isenabled BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxAgentExtensions" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."InboxAgentExtension"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "DisplayName" = COALESCE(p_displayname, "DisplayName"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "DriverClass" = COALESCE(p_driverclass, "DriverClass"),
        "AIAgentID" = CASE WHEN p_aiagentid_clear = true THEN NULL ELSE COALESCE(p_aiagentid, "AIAgentID") END,
        "UISlotsJSON" = COALESCE(p_uislotsjson, "UISlotsJSON"),
        "SubscribedEventsJSON" = COALESCE(p_subscribedeventsjson, "SubscribedEventsJSON"),
        "RequiredScopesJSON" = COALESCE(p_requiredscopesjson, "RequiredScopesJSON"),
        "Priority" = COALESCE(p_priority, "Priority"),
        "IsEnabled" = COALESCE(p_isenabled, "IsEnabled"),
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
    SELECT * FROM "__mj"."vwInboxAgentExtensions"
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
          AND p.proname = 'spUpdateInboxAgentExtension'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."InboxAgentExtension" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."InboxAgentExtension" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxAgentExtension" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "DisplayName", "Description", "DriverClass", "AIAgentID", "UISlotsJSON", "SubscribedEventsJSON", "RequiredScopesJSON", "Priority", "IsEnabled") ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxAgentExtension" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "DisplayName", "Description", "DriverClass", "AIAgentID", "UISlotsJSON", "SubscribedEventsJSON", "RequiredScopesJSON", "Priority", "IsEnabled") ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxAgentExtension table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_inbox_agent_extension"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_inbox_agent_extension" ON "__mj"."InboxAgentExtension";

CREATE TRIGGER "trg_update_inbox_agent_extension"
BEFORE UPDATE ON "__mj"."InboxAgentExtension"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_inbox_agent_extension"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Agent Extensions
-- Item: spDeleteInboxAgentExtension
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR InboxAgentExtension
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteInboxAgentExtension'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteInboxAgentExtension"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."InboxAgentExtension"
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
          AND p.proname = 'spDeleteInboxAgentExtension'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."InboxAgentExtension" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."InboxAgentExtension" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxAgentExtension" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxAgentExtension" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxAgentExtension" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Categories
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
          AND t.relname = 'InboxCategory'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ParentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_category_parent_id"
            ON "__mj"."InboxCategory" ("ParentID");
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
          AND t.relname = 'InboxCategory'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_category_owner_user_id"
            ON "__mj"."InboxCategory" ("OwnerUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Categories
-- Item: vwInboxCategories
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Categories
-----               SCHEMA:      __mj
-----               BASE TABLE:  InboxCategory
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwInboxCategories"
AS
SELECT
    i.*,
    MJInboxCategory_ParentID."Name" AS "Parent",
    MJUser_OwnerUserID."Name" AS "OwnerUser"
FROM
    "__mj"."InboxCategory" AS i
LEFT OUTER JOIN
    "__mj"."InboxCategory" AS MJInboxCategory_ParentID
  ON
    "i"."ParentID" = MJInboxCategory_ParentID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "i"."OwnerUserID" = MJUser_OwnerUserID."ID"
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
    AND c.relname = 'vwInboxCategories'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxCategories', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxCategories'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxCategories');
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
        AND tc.relname = 'vwInboxCategories'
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
                           AND tc.relname = 'vwInboxCategories'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwInboxCategories', v_target_owner_name) AS label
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
      '__mj', 'vwInboxCategories', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwInboxCategories" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwInboxCategories', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxCategories', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxCategories'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxCategories');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxCategories" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxCategories" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxCategories" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxCategories" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxCategories" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxCategories" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxCategories" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."InboxCategory" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwInboxCategories'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxCategory" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxCategory" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxCategory" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Categories
-- Item: spCreateInboxCategory
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR InboxCategory
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateInboxCategory'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateInboxCategory"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(500) DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(100) DEFAULT NULL,
    p_colortoken_clear boolean DEFAULT false,
    p_colortoken varchar(50) DEFAULT NULL,
    p_sortorder int DEFAULT NULL,
    p_owneruserid_clear boolean DEFAULT false,
    p_owneruserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxCategories" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."InboxCategory"
        (
            "ID",
            "Name",
                "Description",
                "ParentID",
                "Icon",
                "ColorToken",
                "SortOrder",
                "OwnerUserID"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, NULL) END,
                CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, NULL) END,
                CASE WHEN p_colortoken_clear = true THEN NULL ELSE COALESCE(p_colortoken, NULL) END,
                COALESCE(p_sortorder, 0),
                CASE WHEN p_owneruserid_clear = true THEN NULL ELSE COALESCE(p_owneruserid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwInboxCategories"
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
          AND p.proname = 'spCreateInboxCategory'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."InboxCategory" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxCategory" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxCategory" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxCategory" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxCategory" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxCategory" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxCategory" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxCategory" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Categories
-- Item: spUpdateInboxCategory
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR InboxCategory
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateInboxCategory'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateInboxCategory"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(500) DEFAULT NULL,
    p_parentid_clear boolean DEFAULT false,
    p_parentid UUID DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(100) DEFAULT NULL,
    p_colortoken_clear boolean DEFAULT false,
    p_colortoken varchar(50) DEFAULT NULL,
    p_sortorder int DEFAULT NULL,
    p_owneruserid_clear boolean DEFAULT false,
    p_owneruserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxCategories" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."InboxCategory"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "ParentID" = CASE WHEN p_parentid_clear = true THEN NULL ELSE COALESCE(p_parentid, "ParentID") END,
        "Icon" = CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, "Icon") END,
        "ColorToken" = CASE WHEN p_colortoken_clear = true THEN NULL ELSE COALESCE(p_colortoken, "ColorToken") END,
        "SortOrder" = COALESCE(p_sortorder, "SortOrder"),
        "OwnerUserID" = CASE WHEN p_owneruserid_clear = true THEN NULL ELSE COALESCE(p_owneruserid, "OwnerUserID") END,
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
    SELECT * FROM "__mj"."vwInboxCategories"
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
          AND p.proname = 'spUpdateInboxCategory'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."InboxCategory" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."InboxCategory" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxCategory" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxCategory" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "ParentID", "Icon", "ColorToken", "SortOrder", "OwnerUserID") ON TABLE "__mj"."InboxCategory" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxCategory" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxCategory" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "ParentID", "Icon", "ColorToken", "SortOrder", "OwnerUserID") ON TABLE "__mj"."InboxCategory" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxCategory table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_inbox_category"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_inbox_category" ON "__mj"."InboxCategory";

CREATE TRIGGER "trg_update_inbox_category"
BEFORE UPDATE ON "__mj"."InboxCategory"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_inbox_category"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Categories
-- Item: spDeleteInboxCategory
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR InboxCategory
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteInboxCategory'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteInboxCategory"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."InboxCategory"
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
          AND p.proname = 'spDeleteInboxCategory'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."InboxCategory" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."InboxCategory" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxCategory" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxCategory" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxCategory" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxCategory" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxCategory" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxCategory" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Channel Types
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
          AND t.relname = 'InboxChannelType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserConnectedAccountTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_channel_type_user_connected_account_type"
            ON "__mj"."InboxChannelType" ("UserConnectedAccountTypeID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Channel Types
-- Item: vwInboxChannelTypes
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Channel Types
-----               SCHEMA:      __mj
-----               BASE TABLE:  InboxChannelType
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwInboxChannelTypes"
AS
SELECT
    i.*,
    MJUserConnectedAccountType_UserConnectedAccountTypeID."Name" AS "UserConnectedAccountType"
FROM
    "__mj"."InboxChannelType" AS i
LEFT OUTER JOIN
    "__mj"."UserConnectedAccountType" AS MJUserConnectedAccountType_UserConnectedAccountTypeID
  ON
    "i"."UserConnectedAccountTypeID" = MJUserConnectedAccountType_UserConnectedAccountTypeID."ID"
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
    AND c.relname = 'vwInboxChannelTypes'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxChannelTypes', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxChannelTypes'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxChannelTypes');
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
        AND tc.relname = 'vwInboxChannelTypes'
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
                           AND tc.relname = 'vwInboxChannelTypes'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwInboxChannelTypes', v_target_owner_name) AS label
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
      '__mj', 'vwInboxChannelTypes', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwInboxChannelTypes" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwInboxChannelTypes', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxChannelTypes', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxChannelTypes'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxChannelTypes');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxChannelTypes" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxChannelTypes" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxChannelTypes" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxChannelTypes" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxChannelTypes" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxChannelTypes" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxChannelTypes" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."InboxChannelType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwInboxChannelTypes'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxChannelType" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxChannelType" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxChannelType" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Channel Types
-- Item: spCreateInboxChannelType
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR InboxChannelType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateInboxChannelType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateInboxChannelType"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_displayname varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_driverclass varchar(255) DEFAULT NULL,
    p_category varchar(30) DEFAULT NULL,
    p_authmode varchar(30) DEFAULT NULL,
    p_userconnectedaccounttypeid_clear boolean DEFAULT false,
    p_userconnectedaccounttypeid UUID DEFAULT NULL,
    p_capabilitiesjson TEXT DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(100) DEFAULT NULL,
    p_brandtoken_clear boolean DEFAULT false,
    p_brandtoken varchar(100) DEFAULT NULL,
    p_defaultretentiondays int DEFAULT NULL,
    p_maxcachedays int DEFAULT NULL,
    p_providerdocsurl_clear boolean DEFAULT false,
    p_providerdocsurl varchar(500) DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxChannelTypes" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."InboxChannelType"
        (
            "ID",
            "Name",
                "DisplayName",
                "Description",
                "DriverClass",
                "Category",
                "AuthMode",
                "UserConnectedAccountTypeID",
                "CapabilitiesJSON",
                "Icon",
                "BrandToken",
                "DefaultRetentionDays",
                "MaxCacheDays",
                "ProviderDocsURL",
                "IsActive"
        )
    VALUES
        (
            v_new_id,
            p_name,
                p_displayname,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_driverclass,
                COALESCE(p_category, 'First Party'),
                COALESCE(p_authmode, 'OAuth Delegated'),
                CASE WHEN p_userconnectedaccounttypeid_clear = true THEN NULL ELSE COALESCE(p_userconnectedaccounttypeid, NULL) END,
                p_capabilitiesjson,
                CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, NULL) END,
                CASE WHEN p_brandtoken_clear = true THEN NULL ELSE COALESCE(p_brandtoken, NULL) END,
                COALESCE(p_defaultretentiondays, 90),
                COALESCE(p_maxcachedays, 180),
                CASE WHEN p_providerdocsurl_clear = true THEN NULL ELSE COALESCE(p_providerdocsurl, NULL) END,
                COALESCE(p_isactive, TRUE)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwInboxChannelTypes"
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
          AND p.proname = 'spCreateInboxChannelType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."InboxChannelType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxChannelType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxChannelType" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxChannelType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxChannelType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxChannelType" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxChannelType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxChannelType" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Channel Types
-- Item: spUpdateInboxChannelType
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR InboxChannelType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateInboxChannelType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateInboxChannelType"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_displayname varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_driverclass varchar(255) DEFAULT NULL,
    p_category varchar(30) DEFAULT NULL,
    p_authmode varchar(30) DEFAULT NULL,
    p_userconnectedaccounttypeid_clear boolean DEFAULT false,
    p_userconnectedaccounttypeid UUID DEFAULT NULL,
    p_capabilitiesjson TEXT DEFAULT NULL,
    p_icon_clear boolean DEFAULT false,
    p_icon varchar(100) DEFAULT NULL,
    p_brandtoken_clear boolean DEFAULT false,
    p_brandtoken varchar(100) DEFAULT NULL,
    p_defaultretentiondays int DEFAULT NULL,
    p_maxcachedays int DEFAULT NULL,
    p_providerdocsurl_clear boolean DEFAULT false,
    p_providerdocsurl varchar(500) DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxChannelTypes" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."InboxChannelType"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "DisplayName" = COALESCE(p_displayname, "DisplayName"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "DriverClass" = COALESCE(p_driverclass, "DriverClass"),
        "Category" = COALESCE(p_category, "Category"),
        "AuthMode" = COALESCE(p_authmode, "AuthMode"),
        "UserConnectedAccountTypeID" = CASE WHEN p_userconnectedaccounttypeid_clear = true THEN NULL ELSE COALESCE(p_userconnectedaccounttypeid, "UserConnectedAccountTypeID") END,
        "CapabilitiesJSON" = COALESCE(p_capabilitiesjson, "CapabilitiesJSON"),
        "Icon" = CASE WHEN p_icon_clear = true THEN NULL ELSE COALESCE(p_icon, "Icon") END,
        "BrandToken" = CASE WHEN p_brandtoken_clear = true THEN NULL ELSE COALESCE(p_brandtoken, "BrandToken") END,
        "DefaultRetentionDays" = COALESCE(p_defaultretentiondays, "DefaultRetentionDays"),
        "MaxCacheDays" = COALESCE(p_maxcachedays, "MaxCacheDays"),
        "ProviderDocsURL" = CASE WHEN p_providerdocsurl_clear = true THEN NULL ELSE COALESCE(p_providerdocsurl, "ProviderDocsURL") END,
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
    SELECT * FROM "__mj"."vwInboxChannelTypes"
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
          AND p.proname = 'spUpdateInboxChannelType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."InboxChannelType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."InboxChannelType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxChannelType" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxChannelType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "DisplayName", "Description", "DriverClass", "Category", "AuthMode", "UserConnectedAccountTypeID", "CapabilitiesJSON", "Icon", "BrandToken", "DefaultRetentionDays", "MaxCacheDays", "ProviderDocsURL", "IsActive") ON TABLE "__mj"."InboxChannelType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxChannelType" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxChannelType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "DisplayName", "Description", "DriverClass", "Category", "AuthMode", "UserConnectedAccountTypeID", "CapabilitiesJSON", "Icon", "BrandToken", "DefaultRetentionDays", "MaxCacheDays", "ProviderDocsURL", "IsActive") ON TABLE "__mj"."InboxChannelType" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxChannelType table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_inbox_channel_type"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_inbox_channel_type" ON "__mj"."InboxChannelType";

CREATE TRIGGER "trg_update_inbox_channel_type"
BEFORE UPDATE ON "__mj"."InboxChannelType"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_inbox_channel_type"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Channel Types
-- Item: spDeleteInboxChannelType
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR InboxChannelType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteInboxChannelType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteInboxChannelType"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."InboxChannelType"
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
          AND p.proname = 'spDeleteInboxChannelType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."InboxChannelType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."InboxChannelType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxChannelType" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxChannelType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxChannelType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxChannelType" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxChannelType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxChannelType" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Entity Links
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
          AND t.relname = 'InboxEntityLink'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ThreadID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_entity_link_thread_id"
            ON "__mj"."InboxEntityLink" ("ThreadID");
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
          AND t.relname = 'InboxEntityLink'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'MessageID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_entity_link_message_id"
            ON "__mj"."InboxEntityLink" ("MessageID");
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
          AND t.relname = 'InboxEntityLink'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ResolvedForUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_entity_link_resolved_for_user_id"
            ON "__mj"."InboxEntityLink" ("ResolvedForUserID");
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
          AND t.relname = 'InboxEntityLink'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TargetEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_entity_link_target_entity_id"
            ON "__mj"."InboxEntityLink" ("TargetEntityID");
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
          AND t.relname = 'InboxEntityLink'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ResolverID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_entity_link_resolver_id"
            ON "__mj"."InboxEntityLink" ("ResolverID");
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
          AND t.relname = 'InboxEntityLink'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PromotionSinkID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_entity_link_promotion_sink_id"
            ON "__mj"."InboxEntityLink" ("PromotionSinkID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Entity Links
-- Item: vwInboxEntityLinks
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Entity Links
-----               SCHEMA:      __mj
-----               BASE TABLE:  InboxEntityLink
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwInboxEntityLinks"
AS
SELECT
    i.*,
    MJUser_ResolvedForUserID."Name" AS "ResolvedForUser",
    MJEntity_TargetEntityID."Name" AS "TargetEntity",
    MJInboxEntityResolver_ResolverID."Name" AS "Resolver",
    MJInboxPromotionSink_PromotionSinkID."Name" AS "PromotionSink"
FROM
    "__mj"."InboxEntityLink" AS i
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_ResolvedForUserID
  ON
    "i"."ResolvedForUserID" = MJUser_ResolvedForUserID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_TargetEntityID
  ON
    "i"."TargetEntityID" = MJEntity_TargetEntityID."ID"
LEFT OUTER JOIN
    "__mj"."InboxEntityResolver" AS MJInboxEntityResolver_ResolverID
  ON
    "i"."ResolverID" = MJInboxEntityResolver_ResolverID."ID"
LEFT OUTER JOIN
    "__mj"."InboxPromotionSink" AS MJInboxPromotionSink_PromotionSinkID
  ON
    "i"."PromotionSinkID" = MJInboxPromotionSink_PromotionSinkID."ID"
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
    AND c.relname = 'vwInboxEntityLinks'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxEntityLinks', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxEntityLinks'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxEntityLinks');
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
        AND tc.relname = 'vwInboxEntityLinks'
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
                           AND tc.relname = 'vwInboxEntityLinks'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwInboxEntityLinks', v_target_owner_name) AS label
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
      '__mj', 'vwInboxEntityLinks', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwInboxEntityLinks" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwInboxEntityLinks', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxEntityLinks', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxEntityLinks'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxEntityLinks');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxEntityLinks" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxEntityLinks" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxEntityLinks" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxEntityLinks" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxEntityLinks" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxEntityLinks" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxEntityLinks" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."InboxEntityLink" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwInboxEntityLinks'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxEntityLink" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxEntityLink" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxEntityLink" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Entity Links
-- Item: spCreateInboxEntityLink
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR InboxEntityLink
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateInboxEntityLink'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateInboxEntityLink"(
    p_id UUID DEFAULT NULL,
    p_threadid UUID DEFAULT NULL,
    p_messageid_clear boolean DEFAULT false,
    p_messageid UUID DEFAULT NULL,
    p_resolvedforuserid UUID DEFAULT NULL,
    p_targetentityid UUID DEFAULT NULL,
    p_targetrecordid varchar(450) DEFAULT NULL,
    p_targetdisplayname_clear boolean DEFAULT false,
    p_targetdisplayname varchar(255) DEFAULT NULL,
    p_linkkind varchar(30) DEFAULT NULL,
    p_resolverid UUID DEFAULT NULL,
    p_textquoteanchorjson_clear boolean DEFAULT false,
    p_textquoteanchorjson TEXT DEFAULT NULL,
    p_confidence decimal(5, 4) DEFAULT NULL,
    p_state varchar(20) DEFAULT NULL,
    p_promotionsinkid_clear boolean DEFAULT false,
    p_promotionsinkid UUID DEFAULT NULL,
    p_sinkrecordid_clear boolean DEFAULT false,
    p_sinkrecordid varchar(450) DEFAULT NULL,
    p_redactedsnapshottext_clear boolean DEFAULT false,
    p_redactedsnapshottext TEXT DEFAULT NULL,
    p_redactionsjson_clear boolean DEFAULT false,
    p_redactionsjson TEXT DEFAULT NULL,
    p_preflightwarningsjson_clear boolean DEFAULT false,
    p_preflightwarningsjson TEXT DEFAULT NULL,
    p_promotedat_clear boolean DEFAULT false,
    p_promotedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxEntityLinks" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."InboxEntityLink"
        (
            "ID",
            "ThreadID",
                "MessageID",
                "ResolvedForUserID",
                "TargetEntityID",
                "TargetRecordID",
                "TargetDisplayName",
                "LinkKind",
                "ResolverID",
                "TextQuoteAnchorJSON",
                "Confidence",
                "State",
                "PromotionSinkID",
                "SinkRecordID",
                "RedactedSnapshotText",
                "RedactionsJSON",
                "PreflightWarningsJSON",
                "PromotedAt"
        )
    VALUES
        (
            v_new_id,
            p_threadid,
                CASE WHEN p_messageid_clear = true THEN NULL ELSE COALESCE(p_messageid, NULL) END,
                p_resolvedforuserid,
                p_targetentityid,
                p_targetrecordid,
                CASE WHEN p_targetdisplayname_clear = true THEN NULL ELSE COALESCE(p_targetdisplayname, NULL) END,
                COALESCE(p_linkkind, 'Inline T0'),
                p_resolverid,
                CASE WHEN p_textquoteanchorjson_clear = true THEN NULL ELSE COALESCE(p_textquoteanchorjson, NULL) END,
                COALESCE(p_confidence, 1.0000),
                COALESCE(p_state, 'Active'),
                CASE WHEN p_promotionsinkid_clear = true THEN NULL ELSE COALESCE(p_promotionsinkid, NULL) END,
                CASE WHEN p_sinkrecordid_clear = true THEN NULL ELSE COALESCE(p_sinkrecordid, NULL) END,
                CASE WHEN p_redactedsnapshottext_clear = true THEN NULL ELSE COALESCE(p_redactedsnapshottext, NULL) END,
                CASE WHEN p_redactionsjson_clear = true THEN NULL ELSE COALESCE(p_redactionsjson, NULL) END,
                CASE WHEN p_preflightwarningsjson_clear = true THEN NULL ELSE COALESCE(p_preflightwarningsjson, NULL) END,
                CASE WHEN p_promotedat_clear = true THEN NULL ELSE COALESCE(p_promotedat, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwInboxEntityLinks"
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
          AND p.proname = 'spCreateInboxEntityLink'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."InboxEntityLink" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxEntityLink" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxEntityLink" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxEntityLink" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxEntityLink" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxEntityLink" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxEntityLink" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxEntityLink" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Entity Links
-- Item: spUpdateInboxEntityLink
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR InboxEntityLink
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateInboxEntityLink'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateInboxEntityLink"(
    p_id UUID,
    p_threadid UUID DEFAULT NULL,
    p_messageid_clear boolean DEFAULT false,
    p_messageid UUID DEFAULT NULL,
    p_resolvedforuserid UUID DEFAULT NULL,
    p_targetentityid UUID DEFAULT NULL,
    p_targetrecordid varchar(450) DEFAULT NULL,
    p_targetdisplayname_clear boolean DEFAULT false,
    p_targetdisplayname varchar(255) DEFAULT NULL,
    p_linkkind varchar(30) DEFAULT NULL,
    p_resolverid UUID DEFAULT NULL,
    p_textquoteanchorjson_clear boolean DEFAULT false,
    p_textquoteanchorjson TEXT DEFAULT NULL,
    p_confidence decimal(5, 4) DEFAULT NULL,
    p_state varchar(20) DEFAULT NULL,
    p_promotionsinkid_clear boolean DEFAULT false,
    p_promotionsinkid UUID DEFAULT NULL,
    p_sinkrecordid_clear boolean DEFAULT false,
    p_sinkrecordid varchar(450) DEFAULT NULL,
    p_redactedsnapshottext_clear boolean DEFAULT false,
    p_redactedsnapshottext TEXT DEFAULT NULL,
    p_redactionsjson_clear boolean DEFAULT false,
    p_redactionsjson TEXT DEFAULT NULL,
    p_preflightwarningsjson_clear boolean DEFAULT false,
    p_preflightwarningsjson TEXT DEFAULT NULL,
    p_promotedat_clear boolean DEFAULT false,
    p_promotedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxEntityLinks" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."InboxEntityLink"
    SET
        "ThreadID" = COALESCE(p_threadid, "ThreadID"),
        "MessageID" = CASE WHEN p_messageid_clear = true THEN NULL ELSE COALESCE(p_messageid, "MessageID") END,
        "ResolvedForUserID" = COALESCE(p_resolvedforuserid, "ResolvedForUserID"),
        "TargetEntityID" = COALESCE(p_targetentityid, "TargetEntityID"),
        "TargetRecordID" = COALESCE(p_targetrecordid, "TargetRecordID"),
        "TargetDisplayName" = CASE WHEN p_targetdisplayname_clear = true THEN NULL ELSE COALESCE(p_targetdisplayname, "TargetDisplayName") END,
        "LinkKind" = COALESCE(p_linkkind, "LinkKind"),
        "ResolverID" = COALESCE(p_resolverid, "ResolverID"),
        "TextQuoteAnchorJSON" = CASE WHEN p_textquoteanchorjson_clear = true THEN NULL ELSE COALESCE(p_textquoteanchorjson, "TextQuoteAnchorJSON") END,
        "Confidence" = COALESCE(p_confidence, "Confidence"),
        "State" = COALESCE(p_state, "State"),
        "PromotionSinkID" = CASE WHEN p_promotionsinkid_clear = true THEN NULL ELSE COALESCE(p_promotionsinkid, "PromotionSinkID") END,
        "SinkRecordID" = CASE WHEN p_sinkrecordid_clear = true THEN NULL ELSE COALESCE(p_sinkrecordid, "SinkRecordID") END,
        "RedactedSnapshotText" = CASE WHEN p_redactedsnapshottext_clear = true THEN NULL ELSE COALESCE(p_redactedsnapshottext, "RedactedSnapshotText") END,
        "RedactionsJSON" = CASE WHEN p_redactionsjson_clear = true THEN NULL ELSE COALESCE(p_redactionsjson, "RedactionsJSON") END,
        "PreflightWarningsJSON" = CASE WHEN p_preflightwarningsjson_clear = true THEN NULL ELSE COALESCE(p_preflightwarningsjson, "PreflightWarningsJSON") END,
        "PromotedAt" = CASE WHEN p_promotedat_clear = true THEN NULL ELSE COALESCE(p_promotedat, "PromotedAt") END,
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
    SELECT * FROM "__mj"."vwInboxEntityLinks"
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
          AND p.proname = 'spUpdateInboxEntityLink'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."InboxEntityLink" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."InboxEntityLink" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxEntityLink" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxEntityLink" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "ThreadID", "MessageID", "ResolvedForUserID", "TargetEntityID", "TargetRecordID", "TargetDisplayName", "LinkKind", "ResolverID", "TextQuoteAnchorJSON", "Confidence", "State", "PromotionSinkID", "SinkRecordID", "RedactedSnapshotText", "RedactionsJSON", "PreflightWarningsJSON", "PromotedAt") ON TABLE "__mj"."InboxEntityLink" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxEntityLink" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxEntityLink" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "ThreadID", "MessageID", "ResolvedForUserID", "TargetEntityID", "TargetRecordID", "TargetDisplayName", "LinkKind", "ResolverID", "TextQuoteAnchorJSON", "Confidence", "State", "PromotionSinkID", "SinkRecordID", "RedactedSnapshotText", "RedactionsJSON", "PreflightWarningsJSON", "PromotedAt") ON TABLE "__mj"."InboxEntityLink" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxEntityLink table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_inbox_entity_link"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_inbox_entity_link" ON "__mj"."InboxEntityLink";

CREATE TRIGGER "trg_update_inbox_entity_link"
BEFORE UPDATE ON "__mj"."InboxEntityLink"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_inbox_entity_link"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Entity Links
-- Item: spDeleteInboxEntityLink
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR InboxEntityLink
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteInboxEntityLink'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteInboxEntityLink"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."InboxEntityLink"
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
          AND p.proname = 'spDeleteInboxEntityLink'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."InboxEntityLink" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."InboxEntityLink" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxEntityLink" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxEntityLink" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxEntityLink" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxEntityLink" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxEntityLink" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxEntityLink" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Entity Resolvers
-- Item: Index for Foreign Keys
-- ============================================================


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Entity Resolvers
-- Item: vwInboxEntityResolvers
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Entity Resolvers
-----               SCHEMA:      __mj
-----               BASE TABLE:  InboxEntityResolver
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwInboxEntityResolvers"
AS
SELECT
    i.*
FROM
    "__mj"."InboxEntityResolver" AS i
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
    AND c.relname = 'vwInboxEntityResolvers'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxEntityResolvers', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxEntityResolvers'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxEntityResolvers');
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
        AND tc.relname = 'vwInboxEntityResolvers'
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
                           AND tc.relname = 'vwInboxEntityResolvers'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwInboxEntityResolvers', v_target_owner_name) AS label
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
      '__mj', 'vwInboxEntityResolvers', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwInboxEntityResolvers" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwInboxEntityResolvers', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxEntityResolvers', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxEntityResolvers'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxEntityResolvers');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxEntityResolvers" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxEntityResolvers" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxEntityResolvers" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxEntityResolvers" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxEntityResolvers" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxEntityResolvers" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxEntityResolvers" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."InboxEntityResolver" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwInboxEntityResolvers'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxEntityResolver" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Entity Resolvers
-- Item: spCreateInboxEntityResolver
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR InboxEntityResolver
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateInboxEntityResolver'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateInboxEntityResolver"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(500) DEFAULT NULL,
    p_driverclass varchar(255) DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_isenabled BOOLEAN DEFAULT NULL,
    p_configurationjson_clear boolean DEFAULT false,
    p_configurationjson TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxEntityResolvers" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."InboxEntityResolver"
        (
            "ID",
            "Name",
                "Description",
                "DriverClass",
                "Priority",
                "IsEnabled",
                "ConfigurationJSON"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_driverclass,
                COALESCE(p_priority, 100),
                COALESCE(p_isenabled, TRUE),
                CASE WHEN p_configurationjson_clear = true THEN NULL ELSE COALESCE(p_configurationjson, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwInboxEntityResolvers"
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
          AND p.proname = 'spCreateInboxEntityResolver'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."InboxEntityResolver" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxEntityResolver" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxEntityResolver" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxEntityResolver" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Entity Resolvers
-- Item: spUpdateInboxEntityResolver
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR InboxEntityResolver
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateInboxEntityResolver'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateInboxEntityResolver"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(500) DEFAULT NULL,
    p_driverclass varchar(255) DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_isenabled BOOLEAN DEFAULT NULL,
    p_configurationjson_clear boolean DEFAULT false,
    p_configurationjson TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxEntityResolvers" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."InboxEntityResolver"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "DriverClass" = COALESCE(p_driverclass, "DriverClass"),
        "Priority" = COALESCE(p_priority, "Priority"),
        "IsEnabled" = COALESCE(p_isenabled, "IsEnabled"),
        "ConfigurationJSON" = CASE WHEN p_configurationjson_clear = true THEN NULL ELSE COALESCE(p_configurationjson, "ConfigurationJSON") END,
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
    SELECT * FROM "__mj"."vwInboxEntityResolvers"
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
          AND p.proname = 'spUpdateInboxEntityResolver'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."InboxEntityResolver" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."InboxEntityResolver" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxEntityResolver" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "DriverClass", "Priority", "IsEnabled", "ConfigurationJSON") ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxEntityResolver" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "DriverClass", "Priority", "IsEnabled", "ConfigurationJSON") ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxEntityResolver table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_inbox_entity_resolver"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_inbox_entity_resolver" ON "__mj"."InboxEntityResolver";

CREATE TRIGGER "trg_update_inbox_entity_resolver"
BEFORE UPDATE ON "__mj"."InboxEntityResolver"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_inbox_entity_resolver"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Entity Resolvers
-- Item: spDeleteInboxEntityResolver
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR InboxEntityResolver
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteInboxEntityResolver'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteInboxEntityResolver"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."InboxEntityResolver"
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
          AND p.proname = 'spDeleteInboxEntityResolver'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."InboxEntityResolver" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."InboxEntityResolver" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxEntityResolver" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxEntityResolver" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxEntityResolver" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Governance Policies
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
          AND t.relname = 'InboxGovernancePolicy'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'RoleID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_governance_policy_role_id"
            ON "__mj"."InboxGovernancePolicy" ("RoleID");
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
          AND t.relname = 'InboxGovernancePolicy'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_governance_policy_user_id"
            ON "__mj"."InboxGovernancePolicy" ("UserID");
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
          AND t.relname = 'InboxGovernancePolicy'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultTriagePromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_governance_policy_default_triage_prompt_"
            ON "__mj"."InboxGovernancePolicy" ("DefaultTriagePromptID");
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
          AND t.relname = 'InboxGovernancePolicy'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultDraftPromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_governance_policy_default_draft_prompt_i"
            ON "__mj"."InboxGovernancePolicy" ("DefaultDraftPromptID");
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
          AND t.relname = 'InboxGovernancePolicy'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultEntityLinkPromptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_governance_policy_default_entity_link_pr"
            ON "__mj"."InboxGovernancePolicy" ("DefaultEntityLinkPromptID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Governance Policies
-- Item: vwInboxGovernancePolicies
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Governance Policies
-----               SCHEMA:      __mj
-----               BASE TABLE:  InboxGovernancePolicy
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwInboxGovernancePolicies"
AS
SELECT
    i.*,
    MJRole_RoleID."Name" AS "Role",
    MJUser_UserID."Name" AS "User",
    MJAIPrompt_DefaultTriagePromptID."Name" AS "DefaultTriagePrompt",
    MJAIPrompt_DefaultDraftPromptID."Name" AS "DefaultDraftPrompt",
    MJAIPrompt_DefaultEntityLinkPromptID."Name" AS "DefaultEntityLinkPrompt"
FROM
    "__mj"."InboxGovernancePolicy" AS i
LEFT OUTER JOIN
    "__mj"."Role" AS MJRole_RoleID
  ON
    "i"."RoleID" = MJRole_RoleID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "i"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_DefaultTriagePromptID
  ON
    "i"."DefaultTriagePromptID" = MJAIPrompt_DefaultTriagePromptID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_DefaultDraftPromptID
  ON
    "i"."DefaultDraftPromptID" = MJAIPrompt_DefaultDraftPromptID."ID"
LEFT OUTER JOIN
    "__mj"."AIPrompt" AS MJAIPrompt_DefaultEntityLinkPromptID
  ON
    "i"."DefaultEntityLinkPromptID" = MJAIPrompt_DefaultEntityLinkPromptID."ID"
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
    AND c.relname = 'vwInboxGovernancePolicies'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxGovernancePolicies', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxGovernancePolicies'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxGovernancePolicies');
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
        AND tc.relname = 'vwInboxGovernancePolicies'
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
                           AND tc.relname = 'vwInboxGovernancePolicies'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwInboxGovernancePolicies', v_target_owner_name) AS label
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
      '__mj', 'vwInboxGovernancePolicies', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwInboxGovernancePolicies" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwInboxGovernancePolicies', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxGovernancePolicies', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxGovernancePolicies'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxGovernancePolicies');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxGovernancePolicies" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxGovernancePolicies" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxGovernancePolicies" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxGovernancePolicies" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxGovernancePolicies" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxGovernancePolicies" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxGovernancePolicies" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."InboxGovernancePolicy" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwInboxGovernancePolicies'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Governance Policies
-- Item: spCreateInboxGovernancePolicy
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR InboxGovernancePolicy
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateInboxGovernancePolicy'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateInboxGovernancePolicy"(
    p_id UUID DEFAULT NULL,
    p_name varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(500) DEFAULT NULL,
    p_scopelevel varchar(20) DEFAULT NULL,
    p_roleid_clear boolean DEFAULT false,
    p_roleid UUID DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_departmentkey_clear boolean DEFAULT false,
    p_departmentkey varchar(150) DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_allowexternalautosend BOOLEAN DEFAULT NULL,
    p_allowinternalautosend BOOLEAN DEFAULT NULL,
    p_allowagentdrafting BOOLEAN DEFAULT NULL,
    p_requireapprovalforexternal BOOLEAN DEFAULT NULL,
    p_maxautosendsperhour int DEFAULT NULL,
    p_undowindowseconds int DEFAULT NULL,
    p_readdwellms int DEFAULT NULL,
    p_busychatcollapsethreshold int DEFAULT NULL,
    p_bodyretentiondays int DEFAULT NULL,
    p_allowedchanneltypeidsjson_clear boolean DEFAULT false,
    p_allowedchanneltypeidsjson TEXT DEFAULT NULL,
    p_enableaitriage BOOLEAN DEFAULT NULL,
    p_defaulttriagepromptid_clear boolean DEFAULT false,
    p_defaulttriagepromptid UUID DEFAULT NULL,
    p_defaultdraftpromptid_clear boolean DEFAULT false,
    p_defaultdraftpromptid UUID DEFAULT NULL,
    p_defaultentitylinkpromptid_clear boolean DEFAULT false,
    p_defaultentitylinkpromptid UUID DEFAULT NULL,
    p_configjson_clear boolean DEFAULT false,
    p_configjson TEXT DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxGovernancePolicies" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."InboxGovernancePolicy"
        (
            "ID",
            "Name",
                "Description",
                "ScopeLevel",
                "RoleID",
                "UserID",
                "DepartmentKey",
                "Priority",
                "AllowExternalAutoSend",
                "AllowInternalAutoSend",
                "AllowAgentDrafting",
                "RequireApprovalForExternal",
                "MaxAutoSendsPerHour",
                "UndoWindowSeconds",
                "ReadDwellMs",
                "BusyChatCollapseThreshold",
                "BodyRetentionDays",
                "AllowedChannelTypeIDsJSON",
                "EnableAITriage",
                "DefaultTriagePromptID",
                "DefaultDraftPromptID",
                "DefaultEntityLinkPromptID",
                "ConfigJSON",
                "IsActive"
        )
    VALUES
        (
            v_new_id,
            p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_scopelevel, 'Organization'),
                CASE WHEN p_roleid_clear = true THEN NULL ELSE COALESCE(p_roleid, NULL) END,
                CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, NULL) END,
                CASE WHEN p_departmentkey_clear = true THEN NULL ELSE COALESCE(p_departmentkey, NULL) END,
                COALESCE(p_priority, 100),
                COALESCE(p_allowexternalautosend, FALSE),
                COALESCE(p_allowinternalautosend, FALSE),
                COALESCE(p_allowagentdrafting, TRUE),
                COALESCE(p_requireapprovalforexternal, TRUE),
                COALESCE(p_maxautosendsperhour, 0),
                COALESCE(p_undowindowseconds, 10),
                COALESCE(p_readdwellms, 1500),
                COALESCE(p_busychatcollapsethreshold, 5),
                COALESCE(p_bodyretentiondays, 90),
                CASE WHEN p_allowedchanneltypeidsjson_clear = true THEN NULL ELSE COALESCE(p_allowedchanneltypeidsjson, NULL) END,
                COALESCE(p_enableaitriage, FALSE),
                CASE WHEN p_defaulttriagepromptid_clear = true THEN NULL ELSE COALESCE(p_defaulttriagepromptid, NULL) END,
                CASE WHEN p_defaultdraftpromptid_clear = true THEN NULL ELSE COALESCE(p_defaultdraftpromptid, NULL) END,
                CASE WHEN p_defaultentitylinkpromptid_clear = true THEN NULL ELSE COALESCE(p_defaultentitylinkpromptid, NULL) END,
                CASE WHEN p_configjson_clear = true THEN NULL ELSE COALESCE(p_configjson, NULL) END,
                COALESCE(p_isactive, TRUE)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwInboxGovernancePolicies"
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
          AND p.proname = 'spCreateInboxGovernancePolicy'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."InboxGovernancePolicy" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxGovernancePolicy" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxGovernancePolicy" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxGovernancePolicy" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Governance Policies
-- Item: spUpdateInboxGovernancePolicy
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR InboxGovernancePolicy
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateInboxGovernancePolicy'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateInboxGovernancePolicy"(
    p_id UUID,
    p_name varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(500) DEFAULT NULL,
    p_scopelevel varchar(20) DEFAULT NULL,
    p_roleid_clear boolean DEFAULT false,
    p_roleid UUID DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_departmentkey_clear boolean DEFAULT false,
    p_departmentkey varchar(150) DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_allowexternalautosend BOOLEAN DEFAULT NULL,
    p_allowinternalautosend BOOLEAN DEFAULT NULL,
    p_allowagentdrafting BOOLEAN DEFAULT NULL,
    p_requireapprovalforexternal BOOLEAN DEFAULT NULL,
    p_maxautosendsperhour int DEFAULT NULL,
    p_undowindowseconds int DEFAULT NULL,
    p_readdwellms int DEFAULT NULL,
    p_busychatcollapsethreshold int DEFAULT NULL,
    p_bodyretentiondays int DEFAULT NULL,
    p_allowedchanneltypeidsjson_clear boolean DEFAULT false,
    p_allowedchanneltypeidsjson TEXT DEFAULT NULL,
    p_enableaitriage BOOLEAN DEFAULT NULL,
    p_defaulttriagepromptid_clear boolean DEFAULT false,
    p_defaulttriagepromptid UUID DEFAULT NULL,
    p_defaultdraftpromptid_clear boolean DEFAULT false,
    p_defaultdraftpromptid UUID DEFAULT NULL,
    p_defaultentitylinkpromptid_clear boolean DEFAULT false,
    p_defaultentitylinkpromptid UUID DEFAULT NULL,
    p_configjson_clear boolean DEFAULT false,
    p_configjson TEXT DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxGovernancePolicies" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."InboxGovernancePolicy"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "ScopeLevel" = COALESCE(p_scopelevel, "ScopeLevel"),
        "RoleID" = CASE WHEN p_roleid_clear = true THEN NULL ELSE COALESCE(p_roleid, "RoleID") END,
        "UserID" = CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, "UserID") END,
        "DepartmentKey" = CASE WHEN p_departmentkey_clear = true THEN NULL ELSE COALESCE(p_departmentkey, "DepartmentKey") END,
        "Priority" = COALESCE(p_priority, "Priority"),
        "AllowExternalAutoSend" = COALESCE(p_allowexternalautosend, "AllowExternalAutoSend"),
        "AllowInternalAutoSend" = COALESCE(p_allowinternalautosend, "AllowInternalAutoSend"),
        "AllowAgentDrafting" = COALESCE(p_allowagentdrafting, "AllowAgentDrafting"),
        "RequireApprovalForExternal" = COALESCE(p_requireapprovalforexternal, "RequireApprovalForExternal"),
        "MaxAutoSendsPerHour" = COALESCE(p_maxautosendsperhour, "MaxAutoSendsPerHour"),
        "UndoWindowSeconds" = COALESCE(p_undowindowseconds, "UndoWindowSeconds"),
        "ReadDwellMs" = COALESCE(p_readdwellms, "ReadDwellMs"),
        "BusyChatCollapseThreshold" = COALESCE(p_busychatcollapsethreshold, "BusyChatCollapseThreshold"),
        "BodyRetentionDays" = COALESCE(p_bodyretentiondays, "BodyRetentionDays"),
        "AllowedChannelTypeIDsJSON" = CASE WHEN p_allowedchanneltypeidsjson_clear = true THEN NULL ELSE COALESCE(p_allowedchanneltypeidsjson, "AllowedChannelTypeIDsJSON") END,
        "EnableAITriage" = COALESCE(p_enableaitriage, "EnableAITriage"),
        "DefaultTriagePromptID" = CASE WHEN p_defaulttriagepromptid_clear = true THEN NULL ELSE COALESCE(p_defaulttriagepromptid, "DefaultTriagePromptID") END,
        "DefaultDraftPromptID" = CASE WHEN p_defaultdraftpromptid_clear = true THEN NULL ELSE COALESCE(p_defaultdraftpromptid, "DefaultDraftPromptID") END,
        "DefaultEntityLinkPromptID" = CASE WHEN p_defaultentitylinkpromptid_clear = true THEN NULL ELSE COALESCE(p_defaultentitylinkpromptid, "DefaultEntityLinkPromptID") END,
        "ConfigJSON" = CASE WHEN p_configjson_clear = true THEN NULL ELSE COALESCE(p_configjson, "ConfigJSON") END,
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
    SELECT * FROM "__mj"."vwInboxGovernancePolicies"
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
          AND p.proname = 'spUpdateInboxGovernancePolicy'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."InboxGovernancePolicy" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."InboxGovernancePolicy" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxGovernancePolicy" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "ScopeLevel", "RoleID", "UserID", "DepartmentKey", "Priority", "AllowExternalAutoSend", "AllowInternalAutoSend", "AllowAgentDrafting", "RequireApprovalForExternal", "MaxAutoSendsPerHour", "UndoWindowSeconds", "ReadDwellMs", "BusyChatCollapseThreshold", "BodyRetentionDays", "AllowedChannelTypeIDsJSON", "EnableAITriage", "DefaultTriagePromptID", "DefaultDraftPromptID", "DefaultEntityLinkPromptID", "ConfigJSON", "IsActive") ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxGovernancePolicy" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "Description", "ScopeLevel", "RoleID", "UserID", "DepartmentKey", "Priority", "AllowExternalAutoSend", "AllowInternalAutoSend", "AllowAgentDrafting", "RequireApprovalForExternal", "MaxAutoSendsPerHour", "UndoWindowSeconds", "ReadDwellMs", "BusyChatCollapseThreshold", "BodyRetentionDays", "AllowedChannelTypeIDsJSON", "EnableAITriage", "DefaultTriagePromptID", "DefaultDraftPromptID", "DefaultEntityLinkPromptID", "ConfigJSON", "IsActive") ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxGovernancePolicy table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_inbox_governance_policy"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_inbox_governance_policy" ON "__mj"."InboxGovernancePolicy";

CREATE TRIGGER "trg_update_inbox_governance_policy"
BEFORE UPDATE ON "__mj"."InboxGovernancePolicy"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_inbox_governance_policy"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Governance Policies
-- Item: spDeleteInboxGovernancePolicy
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR InboxGovernancePolicy
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteInboxGovernancePolicy'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteInboxGovernancePolicy"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."InboxGovernancePolicy"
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
          AND p.proname = 'spDeleteInboxGovernancePolicy'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."InboxGovernancePolicy" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."InboxGovernancePolicy" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxGovernancePolicy" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxGovernancePolicy" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxGovernancePolicy" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Messages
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
          AND t.relname = 'InboxMessage'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ThreadID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_message_thread_id"
            ON "__mj"."InboxMessage" ("ThreadID");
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
          AND t.relname = 'InboxMessage'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_message_account_id"
            ON "__mj"."InboxMessage" ("AccountID");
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
          AND t.relname = 'InboxMessage'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_message_owner_user_id"
            ON "__mj"."InboxMessage" ("OwnerUserID");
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
          AND t.relname = 'InboxMessage'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'InitiatedByAgentRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_message_initiated_by_agent_run_id"
            ON "__mj"."InboxMessage" ("InitiatedByAgentRunID");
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
          AND t.relname = 'InboxMessage'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ActionExecutionLogID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_message_action_execution_log_id"
            ON "__mj"."InboxMessage" ("ActionExecutionLogID");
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
          AND t.relname = 'InboxMessage'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ApprovalRequestID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_message_approval_request_id"
            ON "__mj"."InboxMessage" ("ApprovalRequestID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Messages
-- Item: vwInboxMessages
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Messages
-----               SCHEMA:      __mj
-----               BASE TABLE:  InboxMessage
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwInboxMessages"
AS
SELECT
    i.*,
    MJUser_OwnerUserID."Name" AS "OwnerUser",
    MJAIAgentRun_InitiatedByAgentRunID."RunName" AS "InitiatedByAgentRun",
    MJActionExecutionLog_ActionExecutionLogID."Action" AS "ActionExecutionLog"
FROM
    "__mj"."InboxMessage" AS i
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "i"."OwnerUserID" = MJUser_OwnerUserID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgentRun" AS MJAIAgentRun_InitiatedByAgentRunID
  ON
    "i"."InitiatedByAgentRunID" = MJAIAgentRun_InitiatedByAgentRunID."ID"
LEFT OUTER JOIN
    "__mj"."vwActionExecutionLogs" AS MJActionExecutionLog_ActionExecutionLogID
  ON
    "i"."ActionExecutionLogID" = MJActionExecutionLog_ActionExecutionLogID."ID"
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
    AND c.relname = 'vwInboxMessages'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxMessages', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxMessages'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxMessages');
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
        AND tc.relname = 'vwInboxMessages'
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
                           AND tc.relname = 'vwInboxMessages'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwInboxMessages', v_target_owner_name) AS label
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
      '__mj', 'vwInboxMessages', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwInboxMessages" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwInboxMessages', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxMessages', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxMessages'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxMessages');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxMessages" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxMessages" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxMessages" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxMessages" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxMessages" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxMessages" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxMessages" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."InboxMessage" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwInboxMessages'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxMessage" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxMessage" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxMessage" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Messages
-- Item: spCreateInboxMessage
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR InboxMessage
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateInboxMessage'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateInboxMessage"(
    p_id UUID DEFAULT NULL,
    p_threadid UUID DEFAULT NULL,
    p_accountid UUID DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_providermessageid varchar(450) DEFAULT NULL,
    p_direction varchar(20) DEFAULT NULL,
    p_messagekind varchar(20) DEFAULT NULL,
    p_authoredby varchar(30) DEFAULT NULL,
    p_sourcechannelkind varchar(30) DEFAULT NULL,
    p_sendername_clear boolean DEFAULT false,
    p_sendername varchar(255) DEFAULT NULL,
    p_senderaddress_clear boolean DEFAULT false,
    p_senderaddress varchar(320) DEFAULT NULL,
    p_recipientsjson_clear boolean DEFAULT false,
    p_recipientsjson TEXT DEFAULT NULL,
    p_subject_clear boolean DEFAULT false,
    p_subject varchar(500) DEFAULT NULL,
    p_bodyplaintext_clear boolean DEFAULT false,
    p_bodyplaintext TEXT DEFAULT NULL,
    p_bodyhtml_clear boolean DEFAULT false,
    p_bodyhtml TEXT DEFAULT NULL,
    p_canonicaldigest_clear boolean DEFAULT false,
    p_canonicaldigest varchar(128) DEFAULT NULL,
    p_attachmentsjson_clear boolean DEFAULT false,
    p_attachmentsjson TEXT DEFAULT NULL,
    p_sentat_clear boolean DEFAULT false,
    p_sentat TIMESTAMPTZ DEFAULT NULL,
    p_receivedat_clear boolean DEFAULT false,
    p_receivedat TIMESTAMPTZ DEFAULT NULL,
    p_isread BOOLEAN DEFAULT NULL,
    p_isdraft BOOLEAN DEFAULT NULL,
    p_outboxstate varchar(20) DEFAULT NULL,
    p_outboxsendsat_clear boolean DEFAULT false,
    p_outboxsendsat TIMESTAMPTZ DEFAULT NULL,
    p_audiencehash_clear boolean DEFAULT false,
    p_audiencehash varchar(128) DEFAULT NULL,
    p_externalacknowledged BOOLEAN DEFAULT NULL,
    p_initiatedbyagentrunid_clear boolean DEFAULT false,
    p_initiatedbyagentrunid UUID DEFAULT NULL,
    p_actionexecutionlogid_clear boolean DEFAULT false,
    p_actionexecutionlogid UUID DEFAULT NULL,
    p_approvalrequestid_clear boolean DEFAULT false,
    p_approvalrequestid UUID DEFAULT NULL,
    p_governancedecisionjson_clear boolean DEFAULT false,
    p_governancedecisionjson TEXT DEFAULT NULL,
    p_metadatajson_clear boolean DEFAULT false,
    p_metadatajson TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxMessages" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."InboxMessage"
        (
            "ID",
            "ThreadID",
                "AccountID",
                "OwnerUserID",
                "ProviderMessageID",
                "Direction",
                "MessageKind",
                "AuthoredBy",
                "SourceChannelKind",
                "SenderName",
                "SenderAddress",
                "RecipientsJSON",
                "Subject",
                "BodyPlainText",
                "BodyHTML",
                "CanonicalDigest",
                "AttachmentsJSON",
                "SentAt",
                "ReceivedAt",
                "IsRead",
                "IsDraft",
                "OutboxState",
                "OutboxSendsAt",
                "AudienceHash",
                "ExternalAcknowledged",
                "InitiatedByAgentRunID",
                "ActionExecutionLogID",
                "ApprovalRequestID",
                "GovernanceDecisionJSON",
                "MetadataJSON"
        )
    VALUES
        (
            v_new_id,
            p_threadid,
                p_accountid,
                p_owneruserid,
                p_providermessageid,
                COALESCE(p_direction, 'Inbound'),
                COALESCE(p_messagekind, 'Original'),
                COALESCE(p_authoredby, 'External Sender'),
                COALESCE(p_sourcechannelkind, 'Email'),
                CASE WHEN p_sendername_clear = true THEN NULL ELSE COALESCE(p_sendername, NULL) END,
                CASE WHEN p_senderaddress_clear = true THEN NULL ELSE COALESCE(p_senderaddress, NULL) END,
                CASE WHEN p_recipientsjson_clear = true THEN NULL ELSE COALESCE(p_recipientsjson, NULL) END,
                CASE WHEN p_subject_clear = true THEN NULL ELSE COALESCE(p_subject, NULL) END,
                CASE WHEN p_bodyplaintext_clear = true THEN NULL ELSE COALESCE(p_bodyplaintext, NULL) END,
                CASE WHEN p_bodyhtml_clear = true THEN NULL ELSE COALESCE(p_bodyhtml, NULL) END,
                CASE WHEN p_canonicaldigest_clear = true THEN NULL ELSE COALESCE(p_canonicaldigest, NULL) END,
                CASE WHEN p_attachmentsjson_clear = true THEN NULL ELSE COALESCE(p_attachmentsjson, NULL) END,
                CASE WHEN p_sentat_clear = true THEN NULL ELSE COALESCE(p_sentat, NULL) END,
                CASE WHEN p_receivedat_clear = true THEN NULL ELSE COALESCE(p_receivedat, NULL) END,
                COALESCE(p_isread, FALSE),
                COALESCE(p_isdraft, FALSE),
                COALESCE(p_outboxstate, 'None'),
                CASE WHEN p_outboxsendsat_clear = true THEN NULL ELSE COALESCE(p_outboxsendsat, NULL) END,
                CASE WHEN p_audiencehash_clear = true THEN NULL ELSE COALESCE(p_audiencehash, NULL) END,
                COALESCE(p_externalacknowledged, FALSE),
                CASE WHEN p_initiatedbyagentrunid_clear = true THEN NULL ELSE COALESCE(p_initiatedbyagentrunid, NULL) END,
                CASE WHEN p_actionexecutionlogid_clear = true THEN NULL ELSE COALESCE(p_actionexecutionlogid, NULL) END,
                CASE WHEN p_approvalrequestid_clear = true THEN NULL ELSE COALESCE(p_approvalrequestid, NULL) END,
                CASE WHEN p_governancedecisionjson_clear = true THEN NULL ELSE COALESCE(p_governancedecisionjson, NULL) END,
                CASE WHEN p_metadatajson_clear = true THEN NULL ELSE COALESCE(p_metadatajson, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwInboxMessages"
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
          AND p.proname = 'spCreateInboxMessage'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."InboxMessage" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxMessage" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxMessage" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxMessage" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxMessage" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxMessage" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxMessage" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxMessage" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Messages
-- Item: spUpdateInboxMessage
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR InboxMessage
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateInboxMessage'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateInboxMessage"(
    p_id UUID,
    p_threadid UUID DEFAULT NULL,
    p_accountid UUID DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_providermessageid varchar(450) DEFAULT NULL,
    p_direction varchar(20) DEFAULT NULL,
    p_messagekind varchar(20) DEFAULT NULL,
    p_authoredby varchar(30) DEFAULT NULL,
    p_sourcechannelkind varchar(30) DEFAULT NULL,
    p_sendername_clear boolean DEFAULT false,
    p_sendername varchar(255) DEFAULT NULL,
    p_senderaddress_clear boolean DEFAULT false,
    p_senderaddress varchar(320) DEFAULT NULL,
    p_recipientsjson_clear boolean DEFAULT false,
    p_recipientsjson TEXT DEFAULT NULL,
    p_subject_clear boolean DEFAULT false,
    p_subject varchar(500) DEFAULT NULL,
    p_bodyplaintext_clear boolean DEFAULT false,
    p_bodyplaintext TEXT DEFAULT NULL,
    p_bodyhtml_clear boolean DEFAULT false,
    p_bodyhtml TEXT DEFAULT NULL,
    p_canonicaldigest_clear boolean DEFAULT false,
    p_canonicaldigest varchar(128) DEFAULT NULL,
    p_attachmentsjson_clear boolean DEFAULT false,
    p_attachmentsjson TEXT DEFAULT NULL,
    p_sentat_clear boolean DEFAULT false,
    p_sentat TIMESTAMPTZ DEFAULT NULL,
    p_receivedat_clear boolean DEFAULT false,
    p_receivedat TIMESTAMPTZ DEFAULT NULL,
    p_isread BOOLEAN DEFAULT NULL,
    p_isdraft BOOLEAN DEFAULT NULL,
    p_outboxstate varchar(20) DEFAULT NULL,
    p_outboxsendsat_clear boolean DEFAULT false,
    p_outboxsendsat TIMESTAMPTZ DEFAULT NULL,
    p_audiencehash_clear boolean DEFAULT false,
    p_audiencehash varchar(128) DEFAULT NULL,
    p_externalacknowledged BOOLEAN DEFAULT NULL,
    p_initiatedbyagentrunid_clear boolean DEFAULT false,
    p_initiatedbyagentrunid UUID DEFAULT NULL,
    p_actionexecutionlogid_clear boolean DEFAULT false,
    p_actionexecutionlogid UUID DEFAULT NULL,
    p_approvalrequestid_clear boolean DEFAULT false,
    p_approvalrequestid UUID DEFAULT NULL,
    p_governancedecisionjson_clear boolean DEFAULT false,
    p_governancedecisionjson TEXT DEFAULT NULL,
    p_metadatajson_clear boolean DEFAULT false,
    p_metadatajson TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxMessages" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."InboxMessage"
    SET
        "ThreadID" = COALESCE(p_threadid, "ThreadID"),
        "AccountID" = COALESCE(p_accountid, "AccountID"),
        "OwnerUserID" = COALESCE(p_owneruserid, "OwnerUserID"),
        "ProviderMessageID" = COALESCE(p_providermessageid, "ProviderMessageID"),
        "Direction" = COALESCE(p_direction, "Direction"),
        "MessageKind" = COALESCE(p_messagekind, "MessageKind"),
        "AuthoredBy" = COALESCE(p_authoredby, "AuthoredBy"),
        "SourceChannelKind" = COALESCE(p_sourcechannelkind, "SourceChannelKind"),
        "SenderName" = CASE WHEN p_sendername_clear = true THEN NULL ELSE COALESCE(p_sendername, "SenderName") END,
        "SenderAddress" = CASE WHEN p_senderaddress_clear = true THEN NULL ELSE COALESCE(p_senderaddress, "SenderAddress") END,
        "RecipientsJSON" = CASE WHEN p_recipientsjson_clear = true THEN NULL ELSE COALESCE(p_recipientsjson, "RecipientsJSON") END,
        "Subject" = CASE WHEN p_subject_clear = true THEN NULL ELSE COALESCE(p_subject, "Subject") END,
        "BodyPlainText" = CASE WHEN p_bodyplaintext_clear = true THEN NULL ELSE COALESCE(p_bodyplaintext, "BodyPlainText") END,
        "BodyHTML" = CASE WHEN p_bodyhtml_clear = true THEN NULL ELSE COALESCE(p_bodyhtml, "BodyHTML") END,
        "CanonicalDigest" = CASE WHEN p_canonicaldigest_clear = true THEN NULL ELSE COALESCE(p_canonicaldigest, "CanonicalDigest") END,
        "AttachmentsJSON" = CASE WHEN p_attachmentsjson_clear = true THEN NULL ELSE COALESCE(p_attachmentsjson, "AttachmentsJSON") END,
        "SentAt" = CASE WHEN p_sentat_clear = true THEN NULL ELSE COALESCE(p_sentat, "SentAt") END,
        "ReceivedAt" = CASE WHEN p_receivedat_clear = true THEN NULL ELSE COALESCE(p_receivedat, "ReceivedAt") END,
        "IsRead" = COALESCE(p_isread, "IsRead"),
        "IsDraft" = COALESCE(p_isdraft, "IsDraft"),
        "OutboxState" = COALESCE(p_outboxstate, "OutboxState"),
        "OutboxSendsAt" = CASE WHEN p_outboxsendsat_clear = true THEN NULL ELSE COALESCE(p_outboxsendsat, "OutboxSendsAt") END,
        "AudienceHash" = CASE WHEN p_audiencehash_clear = true THEN NULL ELSE COALESCE(p_audiencehash, "AudienceHash") END,
        "ExternalAcknowledged" = COALESCE(p_externalacknowledged, "ExternalAcknowledged"),
        "InitiatedByAgentRunID" = CASE WHEN p_initiatedbyagentrunid_clear = true THEN NULL ELSE COALESCE(p_initiatedbyagentrunid, "InitiatedByAgentRunID") END,
        "ActionExecutionLogID" = CASE WHEN p_actionexecutionlogid_clear = true THEN NULL ELSE COALESCE(p_actionexecutionlogid, "ActionExecutionLogID") END,
        "ApprovalRequestID" = CASE WHEN p_approvalrequestid_clear = true THEN NULL ELSE COALESCE(p_approvalrequestid, "ApprovalRequestID") END,
        "GovernanceDecisionJSON" = CASE WHEN p_governancedecisionjson_clear = true THEN NULL ELSE COALESCE(p_governancedecisionjson, "GovernanceDecisionJSON") END,
        "MetadataJSON" = CASE WHEN p_metadatajson_clear = true THEN NULL ELSE COALESCE(p_metadatajson, "MetadataJSON") END,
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
    SELECT * FROM "__mj"."vwInboxMessages"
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
          AND p.proname = 'spUpdateInboxMessage'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."InboxMessage" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."InboxMessage" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxMessage" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxMessage" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "ThreadID", "AccountID", "OwnerUserID", "ProviderMessageID", "Direction", "MessageKind", "AuthoredBy", "SourceChannelKind", "SenderName", "SenderAddress", "RecipientsJSON", "Subject", "BodyPlainText", "BodyHTML", "CanonicalDigest", "AttachmentsJSON", "SentAt", "ReceivedAt", "IsRead", "IsDraft", "OutboxState", "OutboxSendsAt", "AudienceHash", "ExternalAcknowledged", "InitiatedByAgentRunID", "ActionExecutionLogID", "ApprovalRequestID", "GovernanceDecisionJSON", "MetadataJSON") ON TABLE "__mj"."InboxMessage" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxMessage" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxMessage" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "ThreadID", "AccountID", "OwnerUserID", "ProviderMessageID", "Direction", "MessageKind", "AuthoredBy", "SourceChannelKind", "SenderName", "SenderAddress", "RecipientsJSON", "Subject", "BodyPlainText", "BodyHTML", "CanonicalDigest", "AttachmentsJSON", "SentAt", "ReceivedAt", "IsRead", "IsDraft", "OutboxState", "OutboxSendsAt", "AudienceHash", "ExternalAcknowledged", "InitiatedByAgentRunID", "ActionExecutionLogID", "ApprovalRequestID", "GovernanceDecisionJSON", "MetadataJSON") ON TABLE "__mj"."InboxMessage" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxMessage table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_inbox_message"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_inbox_message" ON "__mj"."InboxMessage";

CREATE TRIGGER "trg_update_inbox_message"
BEFORE UPDATE ON "__mj"."InboxMessage"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_inbox_message"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Messages
-- Item: spDeleteInboxMessage
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR InboxMessage
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteInboxMessage'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteInboxMessage"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."InboxMessage"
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
          AND p.proname = 'spDeleteInboxMessage'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."InboxMessage" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."InboxMessage" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxMessage" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxMessage" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxMessage" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxMessage" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxMessage" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxMessage" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Promotion Sinks
-- Item: Index for Foreign Keys
-- ============================================================


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Promotion Sinks
-- Item: vwInboxPromotionSinks
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Promotion Sinks
-----               SCHEMA:      __mj
-----               BASE TABLE:  InboxPromotionSink
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwInboxPromotionSinks"
AS
SELECT
    i.*
FROM
    "__mj"."InboxPromotionSink" AS i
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
    AND c.relname = 'vwInboxPromotionSinks'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxPromotionSinks', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxPromotionSinks'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxPromotionSinks');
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
        AND tc.relname = 'vwInboxPromotionSinks'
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
                           AND tc.relname = 'vwInboxPromotionSinks'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwInboxPromotionSinks', v_target_owner_name) AS label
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
      '__mj', 'vwInboxPromotionSinks', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwInboxPromotionSinks" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwInboxPromotionSinks', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxPromotionSinks', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxPromotionSinks'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxPromotionSinks');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxPromotionSinks" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxPromotionSinks" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxPromotionSinks" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxPromotionSinks" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxPromotionSinks" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxPromotionSinks" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxPromotionSinks" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."InboxPromotionSink" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwInboxPromotionSinks'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxPromotionSink" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Promotion Sinks
-- Item: spCreateInboxPromotionSink
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR InboxPromotionSink
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateInboxPromotionSink'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateInboxPromotionSink"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_displayname varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_driverclass varchar(255) DEFAULT NULL,
    p_targetentitiesjson_clear boolean DEFAULT false,
    p_targetentitiesjson TEXT DEFAULT NULL,
    p_supportsredaction BOOLEAN DEFAULT NULL,
    p_supportsworm BOOLEAN DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxPromotionSinks" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."InboxPromotionSink"
        (
            "ID",
            "Name",
                "DisplayName",
                "Description",
                "DriverClass",
                "TargetEntitiesJSON",
                "SupportsRedaction",
                "SupportsWORM",
                "IsActive"
        )
    VALUES
        (
            v_new_id,
            p_name,
                p_displayname,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_driverclass,
                CASE WHEN p_targetentitiesjson_clear = true THEN NULL ELSE COALESCE(p_targetentitiesjson, NULL) END,
                COALESCE(p_supportsredaction, TRUE),
                COALESCE(p_supportsworm, FALSE),
                COALESCE(p_isactive, TRUE)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwInboxPromotionSinks"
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
          AND p.proname = 'spCreateInboxPromotionSink'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."InboxPromotionSink" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxPromotionSink" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxPromotionSink" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxPromotionSink" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Promotion Sinks
-- Item: spUpdateInboxPromotionSink
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR InboxPromotionSink
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateInboxPromotionSink'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateInboxPromotionSink"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_displayname varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_driverclass varchar(255) DEFAULT NULL,
    p_targetentitiesjson_clear boolean DEFAULT false,
    p_targetentitiesjson TEXT DEFAULT NULL,
    p_supportsredaction BOOLEAN DEFAULT NULL,
    p_supportsworm BOOLEAN DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxPromotionSinks" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."InboxPromotionSink"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "DisplayName" = COALESCE(p_displayname, "DisplayName"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "DriverClass" = COALESCE(p_driverclass, "DriverClass"),
        "TargetEntitiesJSON" = CASE WHEN p_targetentitiesjson_clear = true THEN NULL ELSE COALESCE(p_targetentitiesjson, "TargetEntitiesJSON") END,
        "SupportsRedaction" = COALESCE(p_supportsredaction, "SupportsRedaction"),
        "SupportsWORM" = COALESCE(p_supportsworm, "SupportsWORM"),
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
    SELECT * FROM "__mj"."vwInboxPromotionSinks"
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
          AND p.proname = 'spUpdateInboxPromotionSink'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."InboxPromotionSink" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."InboxPromotionSink" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxPromotionSink" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "DisplayName", "Description", "DriverClass", "TargetEntitiesJSON", "SupportsRedaction", "SupportsWORM", "IsActive") ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxPromotionSink" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Name", "DisplayName", "Description", "DriverClass", "TargetEntitiesJSON", "SupportsRedaction", "SupportsWORM", "IsActive") ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxPromotionSink table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_inbox_promotion_sink"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_inbox_promotion_sink" ON "__mj"."InboxPromotionSink";

CREATE TRIGGER "trg_update_inbox_promotion_sink"
BEFORE UPDATE ON "__mj"."InboxPromotionSink"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_inbox_promotion_sink"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Promotion Sinks
-- Item: spDeleteInboxPromotionSink
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR InboxPromotionSink
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteInboxPromotionSink'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteInboxPromotionSink"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."InboxPromotionSink"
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
          AND p.proname = 'spDeleteInboxPromotionSink'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."InboxPromotionSink" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."InboxPromotionSink" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxPromotionSink" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxPromotionSink" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxPromotionSink" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Rules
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
          AND t.relname = 'InboxRule'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_rule_owner_user_id"
            ON "__mj"."InboxRule" ("OwnerUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Rules
-- Item: vwInboxRules
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Rules
-----               SCHEMA:      __mj
-----               BASE TABLE:  InboxRule
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwInboxRules"
AS
SELECT
    i.*,
    MJUser_OwnerUserID."Name" AS "OwnerUser"
FROM
    "__mj"."InboxRule" AS i
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "i"."OwnerUserID" = MJUser_OwnerUserID."ID"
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
    AND c.relname = 'vwInboxRules'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxRules', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxRules'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxRules');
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
        AND tc.relname = 'vwInboxRules'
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
                           AND tc.relname = 'vwInboxRules'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwInboxRules', v_target_owner_name) AS label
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
      '__mj', 'vwInboxRules', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwInboxRules" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwInboxRules', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxRules', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxRules'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxRules');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxRules" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxRules" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxRules" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxRules" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxRules" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxRules" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxRules" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."InboxRule" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwInboxRules'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxRule" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxRule" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxRule" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Rules
-- Item: spCreateInboxRule
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR InboxRule
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateInboxRule'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateInboxRule"(
    p_id UUID DEFAULT NULL,
    p_owneruserid_clear boolean DEFAULT false,
    p_owneruserid UUID DEFAULT NULL,
    p_scope varchar(20) DEFAULT NULL,
    p_name varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(500) DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_conditionsjson TEXT DEFAULT NULL,
    p_actionsjson TEXT DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxRules" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."InboxRule"
        (
            "ID",
            "OwnerUserID",
                "Scope",
                "Name",
                "Description",
                "Priority",
                "ConditionsJSON",
                "ActionsJSON",
                "IsActive"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_owneruserid_clear = true THEN NULL ELSE COALESCE(p_owneruserid, NULL) END,
                COALESCE(p_scope, 'User'),
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_priority, 100),
                p_conditionsjson,
                p_actionsjson,
                COALESCE(p_isactive, TRUE)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwInboxRules"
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
          AND p.proname = 'spCreateInboxRule'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."InboxRule" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxRule" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxRule" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxRule" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxRule" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxRule" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxRule" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxRule" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Rules
-- Item: spUpdateInboxRule
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR InboxRule
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateInboxRule'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateInboxRule"(
    p_id UUID,
    p_owneruserid_clear boolean DEFAULT false,
    p_owneruserid UUID DEFAULT NULL,
    p_scope varchar(20) DEFAULT NULL,
    p_name varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(500) DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_conditionsjson TEXT DEFAULT NULL,
    p_actionsjson TEXT DEFAULT NULL,
    p_isactive BOOLEAN DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxRules" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."InboxRule"
    SET
        "OwnerUserID" = CASE WHEN p_owneruserid_clear = true THEN NULL ELSE COALESCE(p_owneruserid, "OwnerUserID") END,
        "Scope" = COALESCE(p_scope, "Scope"),
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "Priority" = COALESCE(p_priority, "Priority"),
        "ConditionsJSON" = COALESCE(p_conditionsjson, "ConditionsJSON"),
        "ActionsJSON" = COALESCE(p_actionsjson, "ActionsJSON"),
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
    SELECT * FROM "__mj"."vwInboxRules"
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
          AND p.proname = 'spUpdateInboxRule'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."InboxRule" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."InboxRule" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxRule" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxRule" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "Scope", "Name", "Description", "Priority", "ConditionsJSON", "ActionsJSON", "IsActive") ON TABLE "__mj"."InboxRule" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxRule" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxRule" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "Scope", "Name", "Description", "Priority", "ConditionsJSON", "ActionsJSON", "IsActive") ON TABLE "__mj"."InboxRule" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxRule table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_inbox_rule"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_inbox_rule" ON "__mj"."InboxRule";

CREATE TRIGGER "trg_update_inbox_rule"
BEFORE UPDATE ON "__mj"."InboxRule"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_inbox_rule"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Rules
-- Item: spDeleteInboxRule
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR InboxRule
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteInboxRule'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteInboxRule"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."InboxRule"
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
          AND p.proname = 'spDeleteInboxRule'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."InboxRule" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."InboxRule" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxRule" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxRule" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxRule" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxRule" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxRule" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxRule" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Threads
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
          AND t.relname = 'InboxThread'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_thread_account_id"
            ON "__mj"."InboxThread" ("AccountID");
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
          AND t.relname = 'InboxThread'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_thread_owner_user_id"
            ON "__mj"."InboxThread" ("OwnerUserID");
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
          AND t.relname = 'InboxThread'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AssignedUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_thread_assigned_user_id"
            ON "__mj"."InboxThread" ("AssignedUserID");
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
          AND t.relname = 'InboxThread'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TriageCategoryID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_thread_triage_category_id"
            ON "__mj"."InboxThread" ("TriageCategoryID");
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
          AND t.relname = 'InboxThread'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TriagePromptRunID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_inbox_thread_triage_prompt_run_id"
            ON "__mj"."InboxThread" ("TriagePromptRunID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Threads
-- Item: vwInboxThreads
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Inbox Threads
-----               SCHEMA:      __mj
-----               BASE TABLE:  InboxThread
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwInboxThreads"
AS
SELECT
    i.*,
    MJUser_OwnerUserID."Name" AS "OwnerUser",
    MJUser_AssignedUserID."Name" AS "AssignedUser",
    MJInboxCategory_TriageCategoryID."Name" AS "TriageCategory",
    MJAIPromptRun_TriagePromptRunID."RunName" AS "TriagePromptRun"
FROM
    "__mj"."InboxThread" AS i
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "i"."OwnerUserID" = MJUser_OwnerUserID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_AssignedUserID
  ON
    "i"."AssignedUserID" = MJUser_AssignedUserID."ID"
LEFT OUTER JOIN
    "__mj"."InboxCategory" AS MJInboxCategory_TriageCategoryID
  ON
    "i"."TriageCategoryID" = MJInboxCategory_TriageCategoryID."ID"
LEFT OUTER JOIN
    "__mj"."AIPromptRun" AS MJAIPromptRun_TriagePromptRunID
  ON
    "i"."TriagePromptRunID" = MJAIPromptRun_TriagePromptRunID."ID"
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
    AND c.relname = 'vwInboxThreads'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxThreads', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxThreads'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxThreads');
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
        AND tc.relname = 'vwInboxThreads'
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
                           AND tc.relname = 'vwInboxThreads'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwInboxThreads', v_target_owner_name) AS label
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
      '__mj', 'vwInboxThreads', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwInboxThreads" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwInboxThreads', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwInboxThreads', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwInboxThreads'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwInboxThreads');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwInboxThreads" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxThreads" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxThreads" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwInboxThreads" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxThreads" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxThreads" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwInboxThreads" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."InboxThread" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwInboxThreads'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxThread" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxThread" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."InboxThread" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Threads
-- Item: spCreateInboxThread
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR InboxThread
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateInboxThread'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateInboxThread"(
    p_id UUID DEFAULT NULL,
    p_accountid UUID DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_providerthreadid varchar(450) DEFAULT NULL,
    p_subject_clear boolean DEFAULT false,
    p_subject varchar(500) DEFAULT NULL,
    p_snippet_clear boolean DEFAULT false,
    p_snippet varchar(1000) DEFAULT NULL,
    p_lastmessageat TIMESTAMPTZ DEFAULT NULL,
    p_unreadcount int DEFAULT NULL,
    p_messagecount int DEFAULT NULL,
    p_isread BOOLEAN DEFAULT NULL,
    p_isarchived BOOLEAN DEFAULT NULL,
    p_isstarred BOOLEAN DEFAULT NULL,
    p_needsreply BOOLEAN DEFAULT NULL,
    p_snoozeduntil_clear boolean DEFAULT false,
    p_snoozeduntil TIMESTAMPTZ DEFAULT NULL,
    p_isexternalaudience BOOLEAN DEFAULT NULL,
    p_externalparticipantsjson_clear boolean DEFAULT false,
    p_externalparticipantsjson TEXT DEFAULT NULL,
    p_assigneduserid_clear boolean DEFAULT false,
    p_assigneduserid UUID DEFAULT NULL,
    p_collapsedcount int DEFAULT NULL,
    p_triagecategoryid_clear boolean DEFAULT false,
    p_triagecategoryid UUID DEFAULT NULL,
    p_triagepriority_clear boolean DEFAULT false,
    p_triagepriority varchar(20) DEFAULT NULL,
    p_triagesummary_clear boolean DEFAULT false,
    p_triagesummary varchar(1000) DEFAULT NULL,
    p_triagepromptrunid_clear boolean DEFAULT false,
    p_triagepromptrunid UUID DEFAULT NULL,
    p_promotionstate varchar(30) DEFAULT NULL,
    p_deletionstate varchar(30) DEFAULT NULL,
    p_firstconfirmat_clear boolean DEFAULT false,
    p_firstconfirmat TIMESTAMPTZ DEFAULT NULL,
    p_legalhold BOOLEAN DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxThreads" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."InboxThread"
        (
            "ID",
            "AccountID",
                "OwnerUserID",
                "ProviderThreadID",
                "Subject",
                "Snippet",
                "LastMessageAt",
                "UnreadCount",
                "MessageCount",
                "IsRead",
                "IsArchived",
                "IsStarred",
                "NeedsReply",
                "SnoozedUntil",
                "IsExternalAudience",
                "ExternalParticipantsJSON",
                "AssignedUserID",
                "CollapsedCount",
                "TriageCategoryID",
                "TriagePriority",
                "TriageSummary",
                "TriagePromptRunID",
                "PromotionState",
                "DeletionState",
                "FirstConfirmAt",
                "LegalHold",
                "Status"
        )
    VALUES
        (
            v_new_id,
            p_accountid,
                p_owneruserid,
                p_providerthreadid,
                CASE WHEN p_subject_clear = true THEN NULL ELSE COALESCE(p_subject, NULL) END,
                CASE WHEN p_snippet_clear = true THEN NULL ELSE COALESCE(p_snippet, NULL) END,
                COALESCE(p_lastmessageat, NOW()),
                COALESCE(p_unreadcount, 0),
                COALESCE(p_messagecount, 0),
                COALESCE(p_isread, FALSE),
                COALESCE(p_isarchived, FALSE),
                COALESCE(p_isstarred, FALSE),
                COALESCE(p_needsreply, FALSE),
                CASE WHEN p_snoozeduntil_clear = true THEN NULL ELSE COALESCE(p_snoozeduntil, NULL) END,
                COALESCE(p_isexternalaudience, FALSE),
                CASE WHEN p_externalparticipantsjson_clear = true THEN NULL ELSE COALESCE(p_externalparticipantsjson, NULL) END,
                CASE WHEN p_assigneduserid_clear = true THEN NULL ELSE COALESCE(p_assigneduserid, NULL) END,
                COALESCE(p_collapsedcount, 0),
                CASE WHEN p_triagecategoryid_clear = true THEN NULL ELSE COALESCE(p_triagecategoryid, NULL) END,
                CASE WHEN p_triagepriority_clear = true THEN NULL ELSE COALESCE(p_triagepriority, NULL) END,
                CASE WHEN p_triagesummary_clear = true THEN NULL ELSE COALESCE(p_triagesummary, NULL) END,
                CASE WHEN p_triagepromptrunid_clear = true THEN NULL ELSE COALESCE(p_triagepromptrunid, NULL) END,
                COALESCE(p_promotionstate, 'None'),
                COALESCE(p_deletionstate, 'Active'),
                CASE WHEN p_firstconfirmat_clear = true THEN NULL ELSE COALESCE(p_firstconfirmat, NULL) END,
                COALESCE(p_legalhold, FALSE),
                COALESCE(p_status, 'Open')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwInboxThreads"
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
          AND p.proname = 'spCreateInboxThread'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."InboxThread" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."InboxThread" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxThread" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxThread" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxThread" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateInboxThread" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."InboxThread" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxThread" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Threads
-- Item: spUpdateInboxThread
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR InboxThread
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateInboxThread'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateInboxThread"(
    p_id UUID,
    p_accountid UUID DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_providerthreadid varchar(450) DEFAULT NULL,
    p_subject_clear boolean DEFAULT false,
    p_subject varchar(500) DEFAULT NULL,
    p_snippet_clear boolean DEFAULT false,
    p_snippet varchar(1000) DEFAULT NULL,
    p_lastmessageat TIMESTAMPTZ DEFAULT NULL,
    p_unreadcount int DEFAULT NULL,
    p_messagecount int DEFAULT NULL,
    p_isread BOOLEAN DEFAULT NULL,
    p_isarchived BOOLEAN DEFAULT NULL,
    p_isstarred BOOLEAN DEFAULT NULL,
    p_needsreply BOOLEAN DEFAULT NULL,
    p_snoozeduntil_clear boolean DEFAULT false,
    p_snoozeduntil TIMESTAMPTZ DEFAULT NULL,
    p_isexternalaudience BOOLEAN DEFAULT NULL,
    p_externalparticipantsjson_clear boolean DEFAULT false,
    p_externalparticipantsjson TEXT DEFAULT NULL,
    p_assigneduserid_clear boolean DEFAULT false,
    p_assigneduserid UUID DEFAULT NULL,
    p_collapsedcount int DEFAULT NULL,
    p_triagecategoryid_clear boolean DEFAULT false,
    p_triagecategoryid UUID DEFAULT NULL,
    p_triagepriority_clear boolean DEFAULT false,
    p_triagepriority varchar(20) DEFAULT NULL,
    p_triagesummary_clear boolean DEFAULT false,
    p_triagesummary varchar(1000) DEFAULT NULL,
    p_triagepromptrunid_clear boolean DEFAULT false,
    p_triagepromptrunid UUID DEFAULT NULL,
    p_promotionstate varchar(30) DEFAULT NULL,
    p_deletionstate varchar(30) DEFAULT NULL,
    p_firstconfirmat_clear boolean DEFAULT false,
    p_firstconfirmat TIMESTAMPTZ DEFAULT NULL,
    p_legalhold BOOLEAN DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwInboxThreads" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."InboxThread"
    SET
        "AccountID" = COALESCE(p_accountid, "AccountID"),
        "OwnerUserID" = COALESCE(p_owneruserid, "OwnerUserID"),
        "ProviderThreadID" = COALESCE(p_providerthreadid, "ProviderThreadID"),
        "Subject" = CASE WHEN p_subject_clear = true THEN NULL ELSE COALESCE(p_subject, "Subject") END,
        "Snippet" = CASE WHEN p_snippet_clear = true THEN NULL ELSE COALESCE(p_snippet, "Snippet") END,
        "LastMessageAt" = COALESCE(p_lastmessageat, "LastMessageAt"),
        "UnreadCount" = COALESCE(p_unreadcount, "UnreadCount"),
        "MessageCount" = COALESCE(p_messagecount, "MessageCount"),
        "IsRead" = COALESCE(p_isread, "IsRead"),
        "IsArchived" = COALESCE(p_isarchived, "IsArchived"),
        "IsStarred" = COALESCE(p_isstarred, "IsStarred"),
        "NeedsReply" = COALESCE(p_needsreply, "NeedsReply"),
        "SnoozedUntil" = CASE WHEN p_snoozeduntil_clear = true THEN NULL ELSE COALESCE(p_snoozeduntil, "SnoozedUntil") END,
        "IsExternalAudience" = COALESCE(p_isexternalaudience, "IsExternalAudience"),
        "ExternalParticipantsJSON" = CASE WHEN p_externalparticipantsjson_clear = true THEN NULL ELSE COALESCE(p_externalparticipantsjson, "ExternalParticipantsJSON") END,
        "AssignedUserID" = CASE WHEN p_assigneduserid_clear = true THEN NULL ELSE COALESCE(p_assigneduserid, "AssignedUserID") END,
        "CollapsedCount" = COALESCE(p_collapsedcount, "CollapsedCount"),
        "TriageCategoryID" = CASE WHEN p_triagecategoryid_clear = true THEN NULL ELSE COALESCE(p_triagecategoryid, "TriageCategoryID") END,
        "TriagePriority" = CASE WHEN p_triagepriority_clear = true THEN NULL ELSE COALESCE(p_triagepriority, "TriagePriority") END,
        "TriageSummary" = CASE WHEN p_triagesummary_clear = true THEN NULL ELSE COALESCE(p_triagesummary, "TriageSummary") END,
        "TriagePromptRunID" = CASE WHEN p_triagepromptrunid_clear = true THEN NULL ELSE COALESCE(p_triagepromptrunid, "TriagePromptRunID") END,
        "PromotionState" = COALESCE(p_promotionstate, "PromotionState"),
        "DeletionState" = COALESCE(p_deletionstate, "DeletionState"),
        "FirstConfirmAt" = CASE WHEN p_firstconfirmat_clear = true THEN NULL ELSE COALESCE(p_firstconfirmat, "FirstConfirmAt") END,
        "LegalHold" = COALESCE(p_legalhold, "LegalHold"),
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
    SELECT * FROM "__mj"."vwInboxThreads"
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
          AND p.proname = 'spUpdateInboxThread'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."InboxThread" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."InboxThread" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxThread" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxThread" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "AccountID", "OwnerUserID", "ProviderThreadID", "Subject", "Snippet", "LastMessageAt", "UnreadCount", "MessageCount", "IsRead", "IsArchived", "IsStarred", "NeedsReply", "SnoozedUntil", "IsExternalAudience", "ExternalParticipantsJSON", "AssignedUserID", "CollapsedCount", "TriageCategoryID", "TriagePriority", "TriageSummary", "TriagePromptRunID", "PromotionState", "DeletionState", "FirstConfirmAt", "LegalHold", "Status") ON TABLE "__mj"."InboxThread" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateInboxThread" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."InboxThread" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "AccountID", "OwnerUserID", "ProviderThreadID", "Subject", "Snippet", "LastMessageAt", "UnreadCount", "MessageCount", "IsRead", "IsArchived", "IsStarred", "NeedsReply", "SnoozedUntil", "IsExternalAudience", "ExternalParticipantsJSON", "AssignedUserID", "CollapsedCount", "TriageCategoryID", "TriagePriority", "TriageSummary", "TriagePromptRunID", "PromotionState", "DeletionState", "FirstConfirmAt", "LegalHold", "Status") ON TABLE "__mj"."InboxThread" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the InboxThread table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_inbox_thread"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_inbox_thread" ON "__mj"."InboxThread";

CREATE TRIGGER "trg_update_inbox_thread"
BEFORE UPDATE ON "__mj"."InboxThread"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_inbox_thread"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Inbox Threads
-- Item: spDeleteInboxThread
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR InboxThread
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteInboxThread'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteInboxThread"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."InboxThread"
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
          AND p.proname = 'spDeleteInboxThread'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."InboxThread" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."InboxThread" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxThread" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxThread" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxThread" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteInboxThread" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."InboxThread" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."InboxThread" TO "cdp_Integration"';
    END IF;
END $$;
