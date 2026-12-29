-- @mj-pg-provenance: split-bake v1 source=V202612061500__v6.3.x__User_Connected_Account_Types_And_Bindings.sql source-sha256=ae727de21aecfd19530bba2724470f36f2f9a89fa83d44a345ab41654ee40047 mode=needs-hand-rebaked
-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612061500__v6.3.x__User_Connected_Account_Types_And_Bindings.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================= */
/* Metadata-Driven User Connected Account Types, Mandatory TypeID, and */
/* Polymorphic User Connected Account Bindings */
/* 1. UserConnectedAccountType (MJ: User Connected Account Types): */
/*    Metadata-driven registry of external account types (OAuth2 PKCE, OAuth2, */
/*    API Key, Personal Access Token) with Category, OAuthConfigJSON, */
/*    FieldSchemaJSON, OrgAppCredentialID, DriverClass, IsEnabledForOrg, */
/*    AllowMultiplePerUser, and Status. */
/*    Seeds the 4 built-in types (Microsoft 365, Google, Slack, Zoom) with */
/*    deterministic UUIDs matching metadata/user-connected-account-types/ so */
/*    existing UserConnectedAccount rows backfill cleanly on both fresh and */
/*    upgraded databases. */
/* 2. UserConnectedAccount (MJ: User Connected Accounts): */
/*    Adds mandatory TypeID (FK -> UserConnectedAccountType) and optional Label, */
/*    backfills TypeID from Provider, updates the immutable-ownership trigger, */
/*    drops legacy Provider column/constraints, and adds filtered unique index */
/*    UQ_UserConnectedAccount_User_Type_Ext on (UserID, TypeID, ExternalAccountID). */
/* 3. UserConnectedAccountBinding (MJ: User Connected Account Bindings): */
/*    Polymorphic binding table scoping a user's connected account to specific */
/*    AI Agents, Applications, or other MJ entities (TargetEntityID + */
/*    TargetRecordID), protected by owner-only Native DB RLS and an immutable */
/*    ownership trigger. */
/* ============================================================================= */
/* ----------------------------------------------------------------------------- */
/* 1. UserConnectedAccountType (Metadata-Driven Connected Account Type Registry) */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."UserConnectedAccountType" (
  "ID" UUID NOT NULL DEFAULT GEN_RANDOM_UUID(),
  "Name" VARCHAR(100) NOT NULL,
  "Code" VARCHAR(50) NOT NULL,
  "Category" VARCHAR(50) NOT NULL,
  "Description" TEXT NULL,
  "IconClass" VARCHAR(100) NULL,
  "LogoURL" VARCHAR(500) NULL,
  "AuthFlow" VARCHAR(30) NOT NULL DEFAULT 'OAuth2 PKCE',
  "OAuthConfigJSON" TEXT NULL,
  "FieldSchemaJSON" TEXT NULL,
  "OrgAppCredentialID" UUID NULL,
  "DriverClass" VARCHAR(255) NULL,
  "IsEnabledForOrg" BOOLEAN NOT NULL DEFAULT FALSE,
  "AllowMultiplePerUser" BOOLEAN NOT NULL DEFAULT FALSE,
  "Status" VARCHAR(20) NOT NULL DEFAULT 'Active',
  CONSTRAINT "PK_UserConnectedAccountType" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_UserConnectedAccountType_Name" UNIQUE NULLS NOT DISTINCT (
    "Name"
  ),
  CONSTRAINT "UQ_UserConnectedAccountType_Code" UNIQUE NULLS NOT DISTINCT (
    "Code"
  ),
  CONSTRAINT "FK_UserConnectedAccountType_OrgAppCredential" FOREIGN KEY ("OrgAppCredentialID") REFERENCES __mj."Credential" (
    "ID"
  ),
  CONSTRAINT "CK_UserConnectedAccountType_Category" CHECK ("Category" IN (
    'Productivity',
    'Communication',
    'Meetings',
    'CRM',
    'Developer Tools',
    'Project Management',
    'Other'
  )),
  CONSTRAINT "CK_UserConnectedAccountType_AuthFlow" CHECK ("AuthFlow" IN ('OAuth2 PKCE', 'OAuth2', 'API Key', 'Personal Access Token')),
  CONSTRAINT "CK_UserConnectedAccountType_Status" CHECK ("Status" IN ('Active', 'Deprecated', 'Disabled'))
);

COMMENT ON TABLE __mj."UserConnectedAccountType" IS 'Metadata-driven registry of supported external connected account types (OAuth2 PKCE, OAuth2, API Key, Personal Access Token) governing org enablement, auth flow configuration, and multi-account support.';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."Name" IS 'Human-readable display name of the connected account type (for example Microsoft 365, Google, Slack, Zoom).';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."Code" IS 'Unique URL-safe code used in OAuth routes and lookups (for example microsoft365, google, slack, zoom).';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."Category" IS 'Logical grouping category shown in the Connected Accounts UI (Productivity, Communication, Meetings, CRM, Developer Tools, Project Management, or Other).';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."Description" IS 'Plain-English description of what connecting this account type enables for the user.';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."IconClass" IS 'Font Awesome icon class displayed on connected account cards.';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."LogoURL" IS 'Optional brand logo image URL for this connected account type.';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."AuthFlow" IS 'Authentication mechanism used when a user connects an account of this type (OAuth2 PKCE, OAuth2, API Key, or Personal Access Token).';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."OAuthConfigJSON" IS 'JSON configuration defining OAuth endpoints, default scopes, extra authorize parameters, token auth method, and profile field mappings.';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."FieldSchemaJSON" IS 'JSON field schema describing user-supplied secret/identity form inputs for API Key and Personal Access Token account types.';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."OrgAppCredentialID" IS 'Optional MJ: Credentials record supplying the organization-level OAuth client ID, client secret, and tenant ID for this account type.';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."DriverClass" IS 'Optional ClassFactory driver key for custom connection verification or token refresh logic.';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."IsEnabledForOrg" IS 'Administrator toggle controlling whether users in this organization may connect accounts of this type (defaults to 0 / disabled).';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."AllowMultiplePerUser" IS 'Whether a single user may connect multiple distinct external accounts of this type simultaneously.';

COMMENT ON COLUMN __mj."UserConnectedAccountType"."Status" IS 'Lifecycle status of this connected account type (Active, Deprecated, or Disabled).';

/* Seed the 4 built-in types with deterministic UUIDs matching */
/* metadata/user-connected-account-types/.user-connected-account-types.json so */
/* existing UserConnectedAccount rows can be backfilled deterministically. */
INSERT INTO __mj."UserConnectedAccountType" (
  "ID",
  "Name",
  "Code",
  "Category",
  "Description",
  "IconClass",
  "AuthFlow",
  "OAuthConfigJSON",
  "IsEnabledForOrg",
  "AllowMultiplePerUser",
  "Status"
)
VALUES
  (
    '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
    'Microsoft 365',
    'microsoft365',
    'Productivity',
    'Connect your Microsoft 365 work account for delegated Outlook email, calendar scheduling, and Microsoft Teams integration.',
    'fa-brands fa-microsoft',
    'OAuth2 PKCE',
    '{"authorizeUrl":"https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/authorize","tokenUrl":"https://login.microsoftonline.com/{tenantId}/oauth2/v2.0/token","userInfoUrl":"https://graph.microsoft.com/v1.0/me","defaultScopes":"openid profile email offline_access User.Read Mail.ReadWrite Calendars.ReadWrite","scopeParam":"scope","extraAuthorizeParams":{"response_mode":"query","prompt":"select_account"},"tokenAuthMethod":"body","defaultTenantId":"common","envPrefix":"OAUTH_MICROSOFT365","credentialNames":["OAuth - Microsoft 365","ConnectedAccount:Microsoft 365","OAuth:microsoft365"],"profileMapping":{"externalAccountId":["id"],"externalEmail":["mail","userPrincipalName"],"displayName":["displayName"],"tenantId":[]},"availableScopes":[{"scope":"User.Read","label":"Profile","description":"Read your basic Microsoft 365 profile"},{"scope":"Mail.ReadWrite","label":"Mail (Read & Draft)","description":"Read Outlook messages and create drafts"},{"scope":"Calendars.ReadWrite","label":"Calendar","description":"Read and schedule Outlook calendar events"},{"scope":"OnlineMeetings.ReadWrite","label":"Teams Meetings","description":"Create and manage Microsoft Teams online meetings"},{"scope":"OnlineMeetingTranscript.Read.All","label":"Meeting Transcripts","description":"Retrieve transcripts from your Microsoft Teams meetings"},{"scope":"ChannelMessage.Read.All","label":"Teams Channels","description":"Observe messages in followed Microsoft Teams channels"}]}',
    FALSE,
    FALSE,
    'Active'
  ),
  (
    '152F51CD-B915-4F9A-8294-38B677A2BCBD',
    'Google',
    'google',
    'Productivity',
    'Connect your Google Workspace or Gmail account for delegated Gmail reading, draft composition, and Google Calendar access.',
    'fa-brands fa-google',
    'OAuth2 PKCE',
    '{"authorizeUrl":"https://accounts.google.com/o/oauth2/v2/auth","tokenUrl":"https://oauth2.googleapis.com/token","userInfoUrl":"https://www.googleapis.com/oauth2/v2/userinfo","defaultScopes":"openid email profile https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/calendar","scopeParam":"scope","extraAuthorizeParams":{"access_type":"offline","prompt":"consent"},"tokenAuthMethod":"body","envPrefix":"OAUTH_GOOGLE","credentialNames":["OAuth - Google","ConnectedAccount:Google","OAuth:google"],"profileMapping":{"externalAccountId":["id","sub"],"externalEmail":["email"],"displayName":["name"],"tenantId":["hd"]},"availableScopes":[{"scope":"https://www.googleapis.com/auth/gmail.readonly","label":"Gmail (Read Only)","description":"Read Gmail messages and threads"},{"scope":"https://www.googleapis.com/auth/gmail.compose","label":"Gmail (Compose Drafts)","description":"Create Gmail drafts without sending"},{"scope":"https://www.googleapis.com/auth/calendar","label":"Google Calendar","description":"View and manage Google Calendar events and Google Meet links"},{"scope":"https://www.googleapis.com/auth/meetings.space.readonly","label":"Google Meet Transcripts","description":"Retrieve Google Meet recordings and transcripts"}]}',
    FALSE,
    FALSE,
    'Active'
  ),
  (
    '5BD74A9F-AE6B-4B41-91C6-CEB34763F983',
    'Slack',
    'slack',
    'Communication',
    'Connect your Slack workspace account so authorized agents can observe selected channels and coordinate messages on your behalf.',
    'fa-brands fa-slack',
    'OAuth2 PKCE',
    '{"authorizeUrl":"https://slack.com/oauth/v2/authorize","tokenUrl":"https://slack.com/api/oauth.v2.access","userInfoUrl":"https://slack.com/api/auth.test","defaultScopes":"channels:read,channels:history,users:read","scopeParam":"user_scope","tokenAuthMethod":"body","tokenResponseRoot":"authed_user","envPrefix":"OAUTH_SLACK","credentialNames":["OAuth - Slack","ConnectedAccount:Slack","OAuth:slack"],"profileMapping":{"externalAccountId":["user_id","authed_user.id"],"externalEmail":[],"displayName":["user","team.name"],"tenantId":["team_id","team.id"]},"availableScopes":[{"scope":"channels:read","label":"List Channels","description":"View public channel metadata"},{"scope":"channels:history","label":"Channel History","description":"Read recent messages in followed channels"},{"scope":"users:read","label":"Workspace Directory","description":"Resolve Slack member names"}]}',
    FALSE,
    FALSE,
    'Active'
  ),
  (
    '9AEDAB74-7EAD-4151-9057-54B126A7CE7D',
    'Zoom',
    'zoom',
    'Meetings',
    'Connect your Zoom account to retrieve meeting recordings, transcripts, and schedule meetings directly as yourself.',
    'fa-solid fa-video',
    'OAuth2 PKCE',
    '{"authorizeUrl":"https://zoom.us/oauth/authorize","tokenUrl":"https://zoom.us/oauth/token","userInfoUrl":"https://api.zoom.us/v2/users/me","defaultScopes":"meeting:read meeting:write cloud_recording:read user:read","scopeParam":"scope","tokenAuthMethod":"basic","envPrefix":"OAUTH_ZOOM","credentialNames":["OAuth - Zoom","ConnectedAccount:Zoom","OAuth:zoom"],"profileMapping":{"externalAccountId":["id"],"externalEmail":["email"],"displayName":["first_name+last_name","display_name"],"tenantId":["account_id"]},"availableScopes":[{"scope":"user:read","label":"Profile","description":"Read your Zoom user profile"},{"scope":"meeting:read","label":"Meetings (Read)","description":"View meetings and transcripts"},{"scope":"meeting:write","label":"Meetings (Write)","description":"Create and update Zoom meetings"},{"scope":"cloud_recording:read","label":"Recordings & Transcripts","description":"Retrieve Zoom cloud recordings and meeting transcripts"}]}',
    FALSE,
    FALSE,
    'Active'
  );

ALTER TABLE __mj."UserConnectedAccount"
ADD COLUMN "TypeID" UUID NULL, ADD COLUMN "Label" VARCHAR(100) NULL /* ----------------------------------------------------------------------------- */ /* 2. UserConnectedAccount: Add Mandatory TypeID & Label, Backfill, Drop Provider */ /* ----------------------------------------------------------------------------- */;

UPDATE __mj."UserConnectedAccount" AS "a" SET "TypeID" = "t"."ID"
FROM __mj."UserConnectedAccountType" AS "t"
WHERE
  "t"."Name" = "a"."Provider";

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
    WHERE tc.relname = 'UserConnectedAccount' AND a.attname = 'TypeID'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."UserConnectedAccount" ALTER COLUMN "TypeID" TYPE UUID, ALTER COLUMN "TypeID" SET NOT NULL;

ALTER TABLE __mj."UserConnectedAccount"
  ADD CONSTRAINT "FK_UserConnectedAccount_Type" FOREIGN KEY ("TypeID") REFERENCES __mj."UserConnectedAccountType" (
    "ID"
  );

-- Update immutable-ownership trigger to guard UserID and TypeID before dropping Provider
CREATE OR REPLACE FUNCTION __mj."trgUserConnectedAccount_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."UserID" IS NOT DISTINCT FROM OLD."UserID"
       AND NEW."TypeID" IS NOT DISTINCT FROM OLD."TypeID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable ownership or account type columns (UserID, TypeID) on UserConnectedAccount cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgUserConnectedAccount_ImmutableOwnership" ON __mj."UserConnectedAccount";
CREATE TRIGGER "trgUserConnectedAccount_ImmutableOwnership"
BEFORE UPDATE ON __mj."UserConnectedAccount"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgUserConnectedAccount_ImmutableOwnership_func"();

ALTER TABLE __mj."UserConnectedAccount"
  DROP CONSTRAINT "UQ_UserConnectedAccount_User_Provider",
  DROP CONSTRAINT "CK_UserConnectedAccount_Provider";

DROP VIEW IF EXISTS __mj."vwUserConnectedAccounts" CASCADE;

ALTER TABLE __mj."UserConnectedAccount"
DROP COLUMN "Provider";

ALTER TABLE __mj."UserConnectedAccount"
  ADD CONSTRAINT "UQ_UserConnectedAccount_ID_UserID" UNIQUE ("ID", "UserID");

CREATE UNIQUE INDEX "UQ_UserConnectedAccount_User_Type_Ext" ON __mj."UserConnectedAccount"("UserID", "TypeID", "ExternalAccountID") NULLS NOT DISTINCT
WHERE
  NOT "ExternalAccountID" IS NULL;

COMMENT ON TABLE __mj."UserConnectedAccount" IS 'Per-user connected external account metadata typed via UserConnectedAccountType. Protected by owner-only Native DB RLS; secret OAuth tokens and API keys live strictly in UserConnectedAccountToken with zero API read grants.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."TypeID" IS 'Connected account type defining the external service and authentication flow for this connection.';

COMMENT ON COLUMN __mj."UserConnectedAccount"."Label" IS 'Optional user-friendly label distinguishing multiple connected accounts of the same type (for example Work Gmail vs Personal Gmail).';

/* ----------------------------------------------------------------------------- */
/* 3. UserConnectedAccountBinding (Polymorphic Agent / App Account Bindings) */
/* ----------------------------------------------------------------------------- */
CREATE TABLE __mj."UserConnectedAccountBinding" (
  "ID" UUID NOT NULL DEFAULT GEN_RANDOM_UUID(),
  "UserConnectedAccountID" UUID NOT NULL,
  "UserID" UUID NOT NULL,
  "TargetEntityID" UUID NOT NULL,
  "TargetRecordID" VARCHAR(255) NOT NULL,
  "IsEnabled" BOOLEAN NOT NULL DEFAULT TRUE,
  "AllowedScopesJSON" TEXT NULL,
  CONSTRAINT "PK_UserConnectedAccountBinding" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_UserConnectedAccountBinding_Account_Target" UNIQUE NULLS NOT DISTINCT (
    "UserConnectedAccountID",
    "TargetEntityID",
    "TargetRecordID"
  ),
  CONSTRAINT "FK_UserConnectedAccountBinding_Account" FOREIGN KEY ("UserConnectedAccountID", "UserID") REFERENCES __mj."UserConnectedAccount" (
    "ID",
    "UserID"
  ) ON DELETE CASCADE,
  CONSTRAINT "FK_UserConnectedAccountBinding_User" FOREIGN KEY ("UserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_UserConnectedAccountBinding_TargetEntity" FOREIGN KEY ("TargetEntityID") REFERENCES __mj."Entity" (
    "ID"
  )
);

CREATE UNIQUE INDEX "UQ_UserConnectedAccountBinding_Account_Target_CI" ON __mj."UserConnectedAccountBinding"("UserConnectedAccountID", "TargetEntityID", LOWER("TargetRecordID"));

CREATE INDEX "IDX_UserConnectedAccountBinding_User_Target" ON __mj."UserConnectedAccountBinding"("UserID", "TargetEntityID", "TargetRecordID");

COMMENT ON TABLE __mj."UserConnectedAccountBinding" IS 'Polymorphic per-user bindings granting specific AI Agents, Applications, or other MJ records scoped access to a user''s connected account. Protected by owner-only Native DB RLS.';

COMMENT ON COLUMN __mj."UserConnectedAccountBinding"."UserConnectedAccountID" IS 'Connected account being bound (ON DELETE CASCADE when the connected account is deleted).';

COMMENT ON COLUMN __mj."UserConnectedAccountBinding"."UserID" IS 'Denormalized owner UserID matching the parent UserConnectedAccount for owner-only Native DB RLS.';

COMMENT ON COLUMN __mj."UserConnectedAccountBinding"."TargetEntityID" IS 'Polymorphic target entity ID (for example MJ: AI Agents or MJ: Applications) that this binding applies to.';

COMMENT ON COLUMN __mj."UserConnectedAccountBinding"."TargetRecordID" IS 'Primary key of the target record in TargetEntityID granted access to the connected account.';

COMMENT ON COLUMN __mj."UserConnectedAccountBinding"."IsEnabled" IS 'Whether this binding is currently active and permits the target record to use the connected account.';

COMMENT ON COLUMN __mj."UserConnectedAccountBinding"."AllowedScopesJSON" IS 'Optional JSON array of scope strings narrowing the granted scopes that the target record may exercise on this connected account.';

CREATE OR REPLACE FUNCTION __mj."trgUserConnectedAccountBinding_ImmutableOwnership_func"()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, __mj, pg_temp
AS $fn$
BEGIN
    IF NEW."UserID" IS NOT DISTINCT FROM OLD."UserID"
       AND NEW."UserConnectedAccountID" IS NOT DISTINCT FROM OLD."UserConnectedAccountID"
       AND NEW."TargetEntityID" IS NOT DISTINCT FROM OLD."TargetEntityID"
       AND NEW."TargetRecordID" IS NOT DISTINCT FROM OLD."TargetRecordID" THEN
        RETURN NEW;
    END IF;
    IF __mj."fn_mj_rls_is_bypass_or_system"() THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Immutable ownership or binding target columns on UserConnectedAccountBinding cannot be modified.'
        USING ERRCODE = '42501';
END;
$fn$;

DROP TRIGGER IF EXISTS "trgUserConnectedAccountBinding_ImmutableOwnership" ON __mj."UserConnectedAccountBinding";
CREATE TRIGGER "trgUserConnectedAccountBinding_ImmutableOwnership"
BEFORE UPDATE ON __mj."UserConnectedAccountBinding"
FOR EACH ROW
EXECUTE FUNCTION __mj."trgUserConnectedAccountBinding_ImmutableOwnership_func"();

-- ===================== HAND-FINISHED (spDeleteEntityWithCoreDependencies) =====================
CREATE OR REPLACE FUNCTION __mj."spDeleteEntityWithCoreDependencies"(p_EntityID uuid)
RETURNS SETOF record
LANGUAGE plpgsql
AS $spdel$
DECLARE
    -- The policy's delete and null references (packages/CodeGenLib/src/__tests__/fixtures/entity-delete-fk-policy.json).
    v_handled  text[] := ARRAY[
        'AccessControlRule.EntityID',
        'ActionExecutionLog.TargetEntityID',
        'AIAgentContextItem.ItemEntityID',
        'AIAgentLearningCycleProposal.AppliedEntityID',
        'AIAgentLearningCycleProposal.PrimaryScopeEntityID',
        'AIAgentLearningCycleProposalSource.SourceEntityID',
        'AIAgentExample.PrimaryScopeEntityID',
        'AIAgentNote.PrimaryScopeEntityID',
        'AIAgentRun.PrimaryScopeEntityID',
        'AIAgentSession.LinkedEntityID',
        'ApplicationEntity.EntityID',
        'ArchiveConfigurationEntity.EntityID',
        'ArchiveRunDetail.EntityID',
        'Artifact.DelegateEntityID',
        'AuditLog.EntityID',
        'CalendarEventLink.EntityID',
        'ClusterAnalysis.EntityID',
        'CommunicationEndpointPrincipal.EntityID',
        'CommunicationLog.EntityID',
        'CommunicationPrincipal.EntityID',
        'CommunicationPrincipalPreference.EntityID',
        'CommunicationSenderType.EntityID',
        'CommunicationSuppression.EntityID',
        'CompanyIntegrationEntityMap.EntityID',
        'CompanyIntegrationRecordMap.EntityID',
        'CompanyIntegrationRunDetail.EntityID',
        'ContentSource.EntityID',
        'Conversation.LinkedEntityID',
        'ConversationDetail.SourceEntityID',
        'DataContextItem.EntityID',
        'DatasetItem.EntityID',
        'DuplicateRun.EntityID',
        'EntityAction.EntityID',
        'EntityAction.ScopeEntityID',
        'EntityAIAction.EntityID',
        'EntityAIAction.OutputEntityID',
        'EntityAlternateBaseView.EntityID',
        'EntityCommunicationMessageType.EntityID',
        'EntityDocument.EntityID',
        'EntityField.EntityID',
        'EntityField.RelatedEntityID',
        'EntityFormContribution.EntityID',
        'EntityFormContribution.RelatedEntityID',
        'EntityFormOverride.EntityID',
        'EntityIndex.EntityID',
        'EntityOrganicKey.EntityID',
        'EntityOrganicKeyRelatedEntity.RelatedEntityID',
        'EntityPermission.EntityID',
        'EntityRecordDocument.EntityID',
        'EntityRelationship.EntityID',
        'EntityRelationship.RelatedEntityID',
        'EntitySetting.EntityID',
        'EntityUniqueKey.EntityID',
        'FeatureValue.EntityID',
        'FieldSuggestion.EvidenceEntityID',
        'FileEntityRecordLink.EntityID',
        'FormChromeRule.EntityID',
        'FormChromeRule.RelatedEntityID',
        'GraphEdge.SourceEntityID',
        'GraphEdge.TargetEntityID',
        'GraphEdgeTypeEndpoint.EntityID',
        'GraphLink.EntityID',
        'GeneratedCode.LinkedEntityID',
        'IdentityClaim.EntityID',
        'IntegrationURLFormat.EntityID',
        'InteractionLink.EntityID',
        'List.EntityID',
        'MaterializedResult.GeneratedEntityID',
        'MaterializedResult.SourceEntityID',
        'MLModelScoringBinding.TargetEntityID',
        'MLScoringRun.ScopeEntityID',
        'MLTrainingPipeline.TargetEntityID',
        'NotetakerSession.HostEntityID',
        'NotetakerSessionParticipant.ParticipantEntityID',
        'NotetakerType.TargetEntityID',
        'ProcessRunDetail.EntityID',
        'ProcessRun.EntityID',
        'QueryEntity.EntityID',
        'QueryField.SourceEntityID',
        'RecommendationItem.DestinationEntityID',
        'Recommendation.SourceEntityID',
        'RecordArtifact.EntityID',
        'RecordChange.EntityID',
        'RecordCloneLogItem.EntityID',
        'RecordCloneLog.RootEntityID',
        'RecordGeoCode.EntityID',
        'RecordLink.SourceEntityID',
        'RecordLink.TargetEntityID',
        'RecordMergeLog.EntityID',
        'RecordProcess.EntityID',
        'RecordProcessWatermark.EntityID',
        'ResourceType.CategoryEntityID',
        'ResourceType.EntityID',
        'RubricEvaluation.ContextEntityID',
        'RubricEvaluation.SubjectEntityID',
        'ScopedNotificationConfig.PrimaryScopeEntityID',
        'ScopedPromptConfig.PrimaryScopeEntityID',
        'ScopedPromptPart.PrimaryScopeEntityID',
        'SearchScopeEntity.EntityID',
        'SignatureRequest.EntityID',
        'SystemEvent.EntityID',
        'TaggedItem.EntityID',
        'TagScope.ScopeEntityID',
        'TemplateParam.EntityID',
        'TestRun.TargetLogEntityID',
        'Transcript.HostEntityID',
        'TranscriptSegment.SpeakerEntityID',
        'UserApplicationEntity.EntityID',
        'UserConnectedAccountBinding.TargetEntityID',
        'UserFavorite.EntityID',
        'User.LinkedEntityID',
        'UserRecordLog.EntityID',
        'UserViewCategory.EntityID',
        'UserView.EntityID',
        'VersionLabel.EntityID',
        'VersionLabelItem.EntityID',
        'WorkActivity.SourceEntityID'
    ];
    v_ref      record;
    v_found    boolean;
    v_blockers text[] := ARRAY[]::text[];
    -- Rows this function deletes that other rows can reference, captured before any delete.
    v_EntityFieldIDs uuid[];
    v_EntityIndexIDs uuid[];
    v_UserViewIDs uuid[];
    v_UserViewCategoryIDs uuid[];
    v_UserViewRunIDs uuid[];
    v_ListIDs uuid[];
    v_EntityDocumentIDs uuid[];
    v_EntityRecordDocumentIDs uuid[];
    v_DuplicateRunIDs uuid[];
    v_DuplicateRunDetailIDs uuid[];
    v_EntityActionIDs uuid[];
    v_AlternateBaseViewIDs uuid[];
    v_MessageTypeIDs uuid[];
    v_OrganicKeyIDs uuid[];
    v_CommsPrincipalIDs uuid[];
    v_CommsPreferenceIDs uuid[];
    v_CommsSuppressionIDs uuid[];
    v_IntegrationEntityMapIDs uuid[];
    v_IntegrationRunDetailIDs uuid[];
    v_PipelineIDs uuid[];
    v_MLModelIDs uuid[];
    v_ProcessRunDetailIDs uuid[];
    v_RecommendationIDs uuid[];
    v_RecordCloneLogIDs uuid[];
    v_RecordMergeLogIDs uuid[];
    v_RecordProcessIDs uuid[];
    v_RubricEvaluationIDs uuid[];
    v_ResourceTypeIDs uuid[];
    v_AgentNoteIDs uuid[];
    v_AgentExampleIDs uuid[];
    v_ScopedPromptPartIDs uuid[];
    v_GraphEdgeIDs uuid[];
    v_ProposalIDs uuid[];
BEGIN
    -- ── Precondition: refuse to start if something not covered by the policy points at this entity ──
    -- Only NO ACTION / RESTRICT foreign keys can block the final DELETE (confdeltype 'a' / 'r');
    -- CASCADE, SET NULL and SET DEFAULT are cleared by PostgreSQL itself.
    FOR v_ref IN
        SELECT DISTINCT n.nspname AS sch, t.relname AS tbl, a.attname AS col
        FROM pg_constraint c
        JOIN pg_class t     ON t.oid = c.conrelid
        JOIN pg_namespace n ON n.oid = t.relnamespace
        JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f'
          AND c.confrelid = '__mj."Entity"'::regclass
          AND c.confdeltype IN ('a', 'r')
          AND NOT (n.nspname = '__mj' AND (t.relname || '.' || a.attname) = ANY (v_handled))
        ORDER BY 1, 2, 3
    LOOP
        EXECUTE format('SELECT EXISTS (SELECT 1 FROM %I.%I WHERE %I = $1)', v_ref.sch, v_ref.tbl, v_ref.col)
            INTO v_found USING p_EntityID;
        IF v_found THEN
            v_blockers := v_blockers || (v_ref.sch || '.' || v_ref.tbl || '.' || v_ref.col);
        END IF;
    END LOOP;

    IF cardinality(v_blockers) > 0 THEN
        RAISE EXCEPTION 'Cannot delete entity %: rows still reference it through foreign keys this procedure does not clear (%). Clear them first. Nothing has been deleted.',
            p_EntityID, left(array_to_string(v_blockers, ', '), 1600);
    END IF;

    -- ── Rows this function deletes that other rows can reference: capture their IDs up front ──
    v_EntityFieldIDs := ARRAY(SELECT "ID" FROM __mj."EntityField" WHERE "EntityID" = p_EntityID);

    v_EntityIndexIDs := ARRAY(SELECT "ID" FROM __mj."EntityIndex" WHERE "EntityID" = p_EntityID);

    v_UserViewIDs := ARRAY(SELECT "ID" FROM __mj."UserView" WHERE "EntityID" = p_EntityID);

    v_UserViewCategoryIDs := ARRAY(SELECT "ID" FROM __mj."UserViewCategory" WHERE "EntityID" = p_EntityID);

    v_UserViewRunIDs := ARRAY(SELECT "ID" FROM __mj."UserViewRun" WHERE "UserViewID" = ANY (v_UserViewIDs));

    v_ListIDs := ARRAY(SELECT "ID" FROM __mj."List" WHERE "EntityID" = p_EntityID);

    v_EntityDocumentIDs := ARRAY(SELECT "ID" FROM __mj."EntityDocument" WHERE "EntityID" = p_EntityID);

    v_EntityRecordDocumentIDs := ARRAY(SELECT "ID" FROM __mj."EntityRecordDocument"
        WHERE "EntityID" = p_EntityID OR "EntityDocumentID" = ANY (v_EntityDocumentIDs));

    v_DuplicateRunIDs := ARRAY(SELECT "ID" FROM __mj."DuplicateRun"
        WHERE "EntityID" = p_EntityID OR "EntityDocumentID" = ANY (v_EntityDocumentIDs));

    v_DuplicateRunDetailIDs := ARRAY(SELECT "ID" FROM __mj."DuplicateRunDetail"
        WHERE "DuplicateRunID" = ANY (v_DuplicateRunIDs));

    v_EntityActionIDs := ARRAY(SELECT "ID" FROM __mj."EntityAction"
        WHERE "EntityID" = p_EntityID OR "ScopeEntityID" = p_EntityID);

    v_AlternateBaseViewIDs := ARRAY(SELECT "ID" FROM __mj."EntityAlternateBaseView" WHERE "EntityID" = p_EntityID);

    v_MessageTypeIDs := ARRAY(SELECT "ID" FROM __mj."EntityCommunicationMessageType" WHERE "EntityID" = p_EntityID);
    -- Communications V2: rows keyed to a record of this entity
    v_CommsPrincipalIDs := ARRAY(SELECT "ID" FROM __mj."CommunicationPrincipal" WHERE "EntityID" = p_EntityID);
    v_CommsPreferenceIDs := ARRAY(SELECT "ID" FROM __mj."CommunicationPrincipalPreference" WHERE "EntityID" = p_EntityID);
    -- Only principal-only suppressions go with the entity. A suppression that also names an endpoint
    -- (a hard bounce or spam complaint recorded against a principal) keeps blocking that address.
    v_CommsSuppressionIDs := ARRAY(SELECT "ID" FROM __mj."CommunicationSuppression" WHERE "EntityID" = p_EntityID AND "CommunicationEndpointID" IS NULL);

    v_OrganicKeyIDs := ARRAY(SELECT "ID" FROM __mj."EntityOrganicKey" WHERE "EntityID" = p_EntityID);

    v_IntegrationEntityMapIDs := ARRAY(SELECT "ID" FROM __mj."CompanyIntegrationEntityMap" WHERE "EntityID" = p_EntityID);

    v_IntegrationRunDetailIDs := ARRAY(SELECT "ID" FROM __mj."CompanyIntegrationRunDetail" WHERE "EntityID" = p_EntityID);

    v_PipelineIDs := ARRAY(SELECT "ID" FROM __mj."MLTrainingPipeline" WHERE "TargetEntityID" = p_EntityID);

    v_MLModelIDs := ARRAY(SELECT "ID" FROM __mj."MLModel" WHERE "PipelineID" = ANY (v_PipelineIDs));

    v_ProcessRunDetailIDs := ARRAY(SELECT "ID" FROM __mj."ProcessRunDetail" WHERE "EntityID" = p_EntityID);

    v_RecommendationIDs := ARRAY(SELECT "ID" FROM __mj."Recommendation" WHERE "SourceEntityID" = p_EntityID);

    v_RecordCloneLogIDs := ARRAY(SELECT "ID" FROM __mj."RecordCloneLog" WHERE "RootEntityID" = p_EntityID);

    v_RecordMergeLogIDs := ARRAY(SELECT "ID" FROM __mj."RecordMergeLog" WHERE "EntityID" = p_EntityID);

    v_RecordProcessIDs := ARRAY(SELECT "ID" FROM __mj."RecordProcess" WHERE "EntityID" = p_EntityID);

    v_RubricEvaluationIDs := ARRAY(SELECT "ID" FROM __mj."RubricEvaluation" WHERE "SubjectEntityID" = p_EntityID);

    v_ResourceTypeIDs := ARRAY(SELECT "ID" FROM __mj."ResourceType" WHERE "EntityID" = p_EntityID);

    v_AgentNoteIDs := ARRAY(SELECT "ID" FROM __mj."AIAgentNote" WHERE "PrimaryScopeEntityID" = p_EntityID);

    v_AgentExampleIDs := ARRAY(SELECT "ID" FROM __mj."AIAgentExample" WHERE "PrimaryScopeEntityID" = p_EntityID);

    v_ScopedPromptPartIDs := ARRAY(SELECT "ID" FROM __mj."ScopedPromptPart" WHERE "PrimaryScopeEntityID" = p_EntityID);

    v_GraphEdgeIDs := ARRAY(SELECT "ID" FROM __mj."GraphEdge" WHERE "SourceEntityID" = p_EntityID OR "TargetEntityID" = p_EntityID);

    v_ProposalIDs := ARRAY(SELECT "ID" FROM __mj."AIAgentLearningCycleProposal" WHERE "PrimaryScopeEntityID" = p_EntityID);

    -- RecordChange can be large, so its doomed set stays a subquery instead of a table variable.

    -- ── Nullable references to this entity: cleared, the rows survive ──
    UPDATE __mj."ActionExecutionLog" SET "TargetEntityID" = NULL WHERE "TargetEntityID" = p_EntityID;
    UPDATE __mj."AIAgentLearningCycleProposal" SET "AppliedEntityID" = NULL, "AppliedRecordID" = NULL WHERE "AppliedEntityID" = p_EntityID;
    UPDATE __mj."AIAgentRun" SET "PrimaryScopeEntityID" = NULL WHERE "PrimaryScopeEntityID" = p_EntityID;
    -- CK_AIAgentSession_LinkBinding / CK_Conversation_LinkBinding / CK_Artifact_DelegateBinding: both columns or neither
    UPDATE __mj."AIAgentSession" SET "LinkedEntityID" = NULL, "LinkedRecordID" = NULL WHERE "LinkedEntityID" = p_EntityID;
    UPDATE __mj."Artifact" SET "DelegateEntityID" = NULL, "DelegateRecordID" = NULL WHERE "DelegateEntityID" = p_EntityID;
    UPDATE __mj."AuditLog" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."ClusterAnalysis" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."ContentSource" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    -- CK_CommunicationLog_PrincipalPair: EntityID and RecordID are set together or not at all
    UPDATE __mj."CommunicationLog" SET "EntityID" = NULL, "RecordID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."CommunicationSenderType" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    -- CK_Conversation_LinkBinding / CK_Conversation_AnchorLinkBinding: clear LinkedRecordID and anchor columns with LinkedEntityID
    UPDATE __mj."Conversation" SET "LinkedEntityID" = NULL, "LinkedRecordID" = NULL, "AnchorType" = NULL, "AnchorKey" = NULL, "AnchorMetadata" = NULL WHERE "LinkedEntityID" = p_EntityID;
    -- CK_ConversationDetail_SourcePair: both SourceEntityID and SourceRecordID or neither
    UPDATE __mj."ConversationDetail" SET "SourceEntityID" = NULL, "SourceRecordID" = NULL WHERE "SourceEntityID" = p_EntityID;
    UPDATE __mj."DataContextItem" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    -- Other entities' fields that point AT this entity (#3561)
    UPDATE __mj."EntityField" SET "RelatedEntityID" = NULL WHERE "RelatedEntityID" = p_EntityID;
    -- CK_FieldSuggestion_EvidencePair: clear EvidenceRecordID and EvidencePassageRef with EvidenceEntityID
    UPDATE __mj."FieldSuggestion" SET "EvidenceEntityID" = NULL, "EvidenceRecordID" = NULL, "EvidencePassageRef" = NULL WHERE "EvidenceEntityID" = p_EntityID;
    UPDATE __mj."NotetakerSession" SET "HostEntityID" = NULL, "HostRecordID" = NULL WHERE "HostEntityID" = p_EntityID;
    UPDATE __mj."NotetakerSessionParticipant" SET "ParticipantEntityID" = NULL, "ParticipantRecordID" = NULL WHERE "ParticipantEntityID" = p_EntityID;
    UPDATE __mj."NotetakerType" SET "TargetEntityID" = NULL WHERE "TargetEntityID" = p_EntityID;
    UPDATE __mj."Transcript" SET "HostEntityID" = NULL, "HostRecordID" = NULL WHERE "HostEntityID" = p_EntityID;
    UPDATE __mj."TranscriptSegment" SET "SpeakerEntityID" = NULL, "SpeakerRecordID" = NULL WHERE "SpeakerEntityID" = p_EntityID;
    UPDATE __mj."GeneratedCode" SET "LinkedEntityID" = NULL WHERE "LinkedEntityID" = p_EntityID;
    UPDATE __mj."IdentityClaim" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."MaterializedResult" SET "GeneratedEntityID" = NULL WHERE "GeneratedEntityID" = p_EntityID;
    UPDATE __mj."MaterializedResult" SET "SourceEntityID" = NULL WHERE "SourceEntityID" = p_EntityID;
    UPDATE __mj."MLModelScoringBinding" SET "TargetEntityID" = NULL WHERE "TargetEntityID" = p_EntityID;
    UPDATE __mj."ProcessRun" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."QueryField" SET "SourceEntityID" = NULL WHERE "SourceEntityID" = p_EntityID;
    -- ResourceType references Entity twice; EntityID is a delete (below), CategoryEntityID is cleared (#4483)
    UPDATE __mj."ResourceType" SET "CategoryEntityID" = NULL WHERE "CategoryEntityID" = p_EntityID;
    -- CK_RubricEvaluation_ContextPair: both columns or neither
    UPDATE __mj."RubricEvaluation" SET "ContextEntityID" = NULL, "ContextRecordID" = NULL WHERE "ContextEntityID" = p_EntityID;
    UPDATE __mj."SignatureRequest" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    -- SystemEvent has a physical FK but no entity, so generated metadata does not list it
    UPDATE __mj."SystemEvent" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."TemplateParam" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."TestRun" SET "TargetLogEntityID" = NULL WHERE "TargetLogEntityID" = p_EntityID;
    UPDATE __mj."User" SET "LinkedEntityID" = NULL WHERE "LinkedEntityID" = p_EntityID;
    UPDATE __mj."VersionLabel" SET "EntityID" = NULL WHERE "EntityID" = p_EntityID;
    -- CK_WorkActivity_SourcePair: both SourceEntityID and SourceRecordID or neither
    UPDATE __mj."WorkActivity" SET "SourceEntityID" = NULL, "SourceRecordID" = NULL WHERE "SourceEntityID" = p_EntityID;

    -- ── Nullable references to rows deleted below: cleared first ──
    UPDATE __mj."AIAgentNote" SET "ConsolidatedIntoNoteID" = NULL WHERE "ConsolidatedIntoNoteID" = ANY (v_AgentNoteIDs);
    UPDATE __mj."AIAgentNote" SET "OriginProposalID" = NULL WHERE "OriginProposalID" = ANY (v_ProposalIDs);
    UPDATE __mj."AISkill" SET "OriginProposalID" = NULL WHERE "OriginProposalID" = ANY (v_ProposalIDs);
    UPDATE __mj."AIAgentLearningCycleProposal" SET "SupersedesProposalID" = NULL WHERE "SupersedesProposalID" = ANY (v_ProposalIDs);
    UPDATE __mj."AIAgentLearningCycleProposal" SET "AppliedNoteID" = NULL WHERE "AppliedNoteID" = ANY (v_AgentNoteIDs);
    UPDATE __mj."AIAgentLearningCycleProposal" SET "AppliedGraphEdgeID" = NULL WHERE "AppliedGraphEdgeID" = ANY (v_GraphEdgeIDs);
    UPDATE __mj."ErrorLog" SET "CompanyIntegrationRunDetailID" = NULL WHERE "CompanyIntegrationRunDetailID" = ANY (v_IntegrationRunDetailIDs);
    UPDATE __mj."ActionExecutionLog" SET "EntityActionID" = NULL WHERE "EntityActionID" = ANY (v_EntityActionIDs);
    UPDATE __mj."EntityAlternateBaseView" SET "ParentID" = NULL WHERE "ParentID" = ANY (v_AlternateBaseViewIDs);
    UPDATE __mj."EntityCommunicationMessageType" SET "CommunicationPrincipalID" = NULL WHERE "CommunicationPrincipalID" = ANY (v_CommsPrincipalIDs);
    UPDATE __mj."QueryEntity" SET "AlternateBaseViewID" = NULL WHERE "AlternateBaseViewID" = ANY (v_AlternateBaseViewIDs);
    UPDATE __mj."ContentSource" SET "EntityDocumentID" = NULL WHERE "EntityDocumentID" = ANY (v_EntityDocumentIDs);
    UPDATE __mj."ContentItem" SET "EntityRecordDocumentID" = NULL WHERE "EntityRecordDocumentID" = ANY (v_EntityRecordDocumentIDs);
    UPDATE __mj."DuplicateRun" SET "SourceListID" = NULL WHERE "SourceListID" = ANY (v_ListIDs);
    UPDATE __mj."RecordProcess" SET "ScopeListID" = NULL WHERE "ScopeListID" = ANY (v_ListIDs);
    UPDATE __mj."MLTrainingRun" SET "ResultingModelID" = NULL WHERE "ResultingModelID" = ANY (v_MLModelIDs);
    UPDATE __mj."FeatureValue" SET "ProcessRunDetailID" = NULL WHERE "ProcessRunDetailID" = ANY (v_ProcessRunDetailIDs);
    UPDATE __mj."RecordChange" SET "RestoredFromID" = NULL
        WHERE "RestoredFromID" IN (SELECT "ID" FROM __mj."RecordChange" WHERE "EntityID" = p_EntityID);
    UPDATE __mj."DuplicateRunDetailMatch" SET "RecordMergeLogID" = NULL WHERE "RecordMergeLogID" = ANY (v_RecordMergeLogIDs);
    UPDATE __mj."FeatureValueCache" SET "RecordProcessID" = NULL WHERE "RecordProcessID" = ANY (v_RecordProcessIDs);
    UPDATE __mj."MLModelScoringBinding" SET "RecordProcessID" = NULL WHERE "RecordProcessID" = ANY (v_RecordProcessIDs);
    UPDATE __mj."ProcessRun" SET "RecordProcessID" = NULL WHERE "RecordProcessID" = ANY (v_RecordProcessIDs);
    UPDATE __mj."MagicLinkInvite" SET "ResourceTypeID" = NULL WHERE "ResourceTypeID" = ANY (v_ResourceTypeIDs);
    UPDATE __mj."UserNotification" SET "ResourceTypeID" = NULL WHERE "ResourceTypeID" = ANY (v_ResourceTypeIDs);
    UPDATE __mj."RubricEvaluation" SET "SupersedesEvaluationID" = NULL WHERE "SupersedesEvaluationID" = ANY (v_RubricEvaluationIDs);
    UPDATE __mj."UserView" SET "CategoryID" = NULL WHERE "CategoryID" = ANY (v_UserViewCategoryIDs);
    UPDATE __mj."UserViewCategory" SET "ParentID" = NULL WHERE "ParentID" = ANY (v_UserViewCategoryIDs);
    UPDATE __mj."DataContextItem" SET "ViewID" = NULL WHERE "ViewID" = ANY (v_UserViewIDs);
    UPDATE __mj."EntityRelationship" SET "DisplayUserViewID" = NULL WHERE "DisplayUserViewID" = ANY (v_UserViewIDs);
    UPDATE __mj."List" SET "SourceViewID" = NULL WHERE "SourceViewID" = ANY (v_UserViewIDs);
    UPDATE __mj."RecordProcess" SET "ScopeViewID" = NULL WHERE "ScopeViewID" = ANY (v_UserViewIDs);

    -- ── Deletes, children before parents ──

    -- Entity fields: values and permissions first; the EntityField rows go last, just before Entity
    DELETE FROM __mj."EntityFieldValue" WHERE "EntityFieldID" = ANY (v_EntityFieldIDs);
    DELETE FROM __mj."EntityFieldPermission" WHERE "EntityFieldID" = ANY (v_EntityFieldIDs);
    DELETE FROM __mj."EntityIndexField"
        WHERE "EntityFieldID" = ANY (v_EntityFieldIDs)
           OR "EntityIndexID" = ANY (v_EntityIndexIDs);
    DELETE FROM __mj."EntityIndex" WHERE "EntityID" = p_EntityID;
    UPDATE __mj."QueryField" SET "SourceEntityFieldID" = NULL WHERE "SourceEntityFieldID" = ANY (v_EntityFieldIDs);

    -- Saved-view run history
    DELETE FROM __mj."UserViewRunDetail" WHERE "UserViewRunID" = ANY (v_UserViewRunIDs);
    DELETE FROM __mj."UserViewRun" WHERE "UserViewID" = ANY (v_UserViewIDs);

    -- Lists
    DELETE FROM __mj."ListDetail" WHERE "ListID" = ANY (v_ListIDs);
    DELETE FROM __mj."ListInvitation" WHERE "ListID" = ANY (v_ListIDs);
    DELETE FROM __mj."ListShare" WHERE "ListID" = ANY (v_ListIDs);
    DELETE FROM __mj."List" WHERE "EntityID" = p_EntityID;

    -- Duplicate detection (a run is tied to the entity directly or through its entity document)
    DELETE FROM __mj."DuplicateRunDetailMatch" WHERE "DuplicateRunDetailID" = ANY (v_DuplicateRunDetailIDs);
    DELETE FROM __mj."DuplicateRunDetail" WHERE "DuplicateRunID" = ANY (v_DuplicateRunIDs);
    DELETE FROM __mj."DuplicateRun" WHERE "EntityID" = p_EntityID OR "EntityDocumentID" = ANY (v_EntityDocumentIDs);

    -- Entity documents
    DELETE FROM __mj."EntityDocumentRun" WHERE "EntityDocumentID" = ANY (v_EntityDocumentIDs);
    DELETE FROM __mj."EntityDocumentSetting" WHERE "EntityDocumentID" = ANY (v_EntityDocumentIDs);
    DELETE FROM __mj."EntityRecordDocument" WHERE "EntityID" = p_EntityID OR "EntityDocumentID" = ANY (v_EntityDocumentIDs);
    DELETE FROM __mj."EntityDocument" WHERE "EntityID" = p_EntityID;

    -- Entity actions (on this entity, or scoped to one of its records)
    DELETE FROM __mj."EntityActionFilter" WHERE "EntityActionID" = ANY (v_EntityActionIDs);
    DELETE FROM __mj."EntityActionInvocation" WHERE "EntityActionID" = ANY (v_EntityActionIDs);
    DELETE FROM __mj."EntityActionParam" WHERE "EntityActionID" = ANY (v_EntityActionIDs);
    DELETE FROM __mj."EntityAction" WHERE "EntityID" = p_EntityID OR "ScopeEntityID" = p_EntityID;

    -- Communication message types
    DELETE FROM __mj."EntityCommunicationField" WHERE "EntityCommunicationMessageTypeID" = ANY (v_MessageTypeIDs);
    DELETE FROM __mj."EntityCommunicationMessageType" WHERE "EntityID" = p_EntityID;

    -- Communications V2. Preferences and principal-only suppressions record a choice made by a
    -- record of this entity, so they go with it, and so do the consent audit rows that point at
    -- them (an audit row must reference exactly one of the two: CK_CommunicationConsentAuditLog_OneSubject).
    -- A suppression that also names an endpoint is kept, with its principal link cleared, so the
    -- address stays blocked; its consent audit rows are kept with it.
    -- trgCommunicationConsentAuditLog_AppendOnly refuses audit deletes unless mj.comms_audit_erase = '1'
    -- (SQL Server: SESSION_CONTEXT key MJ.CommsAuditErase). Set transaction-locally, and cleared right after,
    -- so it never survives this call (on error the transaction aborts, which also resets it).
    PERFORM set_config('mj.comms_audit_erase', '1', true);
    DELETE FROM __mj."CommunicationConsentAuditLog"
        WHERE "CommunicationPrincipalPreferenceID" = ANY (v_CommsPreferenceIDs)
           OR "CommunicationSuppressionID" = ANY (v_CommsSuppressionIDs);
    PERFORM set_config('mj.comms_audit_erase', '', true);
    DELETE FROM __mj."CommunicationPrincipalPreference" WHERE "EntityID" = p_EntityID;
    UPDATE __mj."CommunicationSuppression" SET "EntityID" = NULL, "RecordID" = NULL
        WHERE "EntityID" = p_EntityID AND "CommunicationEndpointID" IS NOT NULL;
    DELETE FROM __mj."CommunicationSuppression" WHERE "EntityID" = p_EntityID AND "CommunicationEndpointID" IS NULL;
    DELETE FROM __mj."CommunicationEndpointPrincipal" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."CommunicationPrincipal" WHERE "EntityID" = p_EntityID;

    -- Organic keys
    DELETE FROM __mj."EntityOrganicKeyRelatedEntity" WHERE "RelatedEntityID" = p_EntityID OR "EntityOrganicKeyID" = ANY (v_OrganicKeyIDs);
    DELETE FROM __mj."EntityOrganicKey" WHERE "EntityID" = p_EntityID;

    -- Company integrations
    DELETE FROM __mj."CompanyIntegrationFieldMap" WHERE "EntityMapID" = ANY (v_IntegrationEntityMapIDs);
    DELETE FROM __mj."CompanyIntegrationSyncWatermark" WHERE "EntityMapID" = ANY (v_IntegrationEntityMapIDs);
    DELETE FROM __mj."CompanyIntegrationEntityMap" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."CompanyIntegrationRecordMap" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."CompanyIntegrationRunDetail" WHERE "EntityID" = p_EntityID;

    -- ML pipelines targeting this entity, their models, runs and scoring bindings
    -- the serving ledger: the models' publish records and the runs' run-level refusals (ModelID NULL) are deleted; a
    -- surviving record that consumed one of their sign-offs, replaced one of the models or names one of the runs loses
    -- only the link.
    -- the only mutation of a publish record: spDeleteEntityWithCoreDependencies clears SignOffID/ReplacesModelID when the referenced row is removed with its entity
    UPDATE __mj."MLModelPublishRecord" SET "SignOffID" = NULL WHERE "SignOffID" IN (SELECT "ID" FROM __mj."MLModelPublishRecord" WHERE "ModelID" = ANY (v_MLModelIDs) OR ("ModelID" IS NULL AND "TrainingRunID" IN (SELECT "ID" FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs))));
    UPDATE __mj."MLModelPublishRecord" SET "ReplacesModelID" = NULL WHERE "ReplacesModelID" = ANY (v_MLModelIDs);
    DELETE FROM __mj."MLModelPublishRecord" WHERE "ModelID" = ANY (v_MLModelIDs) OR ("ModelID" IS NULL AND "TrainingRunID" IN (SELECT "ID" FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs)));
    -- the rows left that name one of the runs have a ModelID, so clearing TrainingRunID keeps CK_MLModelPublishRecord_Subject
    UPDATE __mj."MLModelPublishRecord" SET "TrainingRunID" = NULL WHERE "TrainingRunID" IN (SELECT "ID" FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs));
    -- another pipeline's model that names one of these runs or snapshots loses only the lineage link
    UPDATE __mj."MLModel" SET "TrainingRunID" = NULL WHERE "TrainingRunID" IN (SELECT "ID" FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs));
    UPDATE __mj."MLModel" SET "TrainingSnapshotID" = NULL WHERE "TrainingSnapshotID" IN (SELECT "ID" FROM __mj."MLTrainingSnapshot" WHERE "PipelineID" = ANY (v_PipelineIDs));
    -- the models' predictions are deleted before MLModelID is cleared on any other Feature Value
    DELETE FROM __mj."FeatureValue" WHERE "Source" = 'Model' AND "MLModelID" = ANY (v_MLModelIDs);
    UPDATE __mj."FeatureValue" SET "MLModelID" = NULL WHERE "MLModelID" = ANY (v_MLModelIDs);
    -- output bindings, scoring runs (CK_MLScoringRun_Model forbids clearing a run's model) and monitoring results
    DELETE FROM __mj."MLOutputBinding" WHERE "ModelID" = ANY (v_MLModelIDs);
    DELETE FROM __mj."FeatureValue" WHERE "MLScoringRunID" IN (SELECT "ID" FROM __mj."MLScoringRun" WHERE "ModelID" = ANY (v_MLModelIDs));
    DELETE FROM __mj."MLScoringRun" WHERE "ModelID" = ANY (v_MLModelIDs);
    UPDATE __mj."MLScoringRun" SET "MLModelScoringBindingID" = NULL WHERE "MLModelScoringBindingID" IN (SELECT "ID" FROM __mj."MLModelScoringBinding" WHERE "MLTrainingPipelineID" = ANY (v_PipelineIDs));
    DELETE FROM __mj."MLMonitoringResult" WHERE "ModelID" = ANY (v_MLModelIDs);
    UPDATE __mj."MLMonitoringResult" SET "ChallengerRunID" = NULL WHERE "ChallengerRunID" IN (SELECT "ID" FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs));
    DELETE FROM __mj."FeatureValue" WHERE "MLModelScoringBindingID" IN (SELECT "ID" FROM __mj."MLModelScoringBinding" WHERE "MLTrainingPipelineID" = ANY (v_PipelineIDs));
    DELETE FROM __mj."MLModelScoringBinding" WHERE "MLTrainingPipelineID" = ANY (v_PipelineIDs);
    DELETE FROM __mj."MLTrainingRun" WHERE "PipelineID" = ANY (v_PipelineIDs);
    DELETE FROM __mj."MLModel" WHERE "PipelineID" = ANY (v_PipelineIDs);
    -- the pipelines' training snapshots; a run of another pipeline that names one loses only the link
    UPDATE __mj."MLTrainingRun" SET "TrainingSnapshotID" = NULL WHERE "TrainingSnapshotID" IN (SELECT "ID" FROM __mj."MLTrainingSnapshot" WHERE "PipelineID" = ANY (v_PipelineIDs));
    DELETE FROM __mj."MLTrainingSnapshot" WHERE "PipelineID" = ANY (v_PipelineIDs);
    DELETE FROM __mj."MLTrainingPipeline" WHERE "TargetEntityID" = p_EntityID;
    -- scoring runs scoped to this entity, whatever model they ran (ScopeEntityID is NOT NULL)
    DELETE FROM __mj."FeatureValue" WHERE "MLScoringRunID" IN (SELECT "ID" FROM __mj."MLScoringRun" WHERE "ScopeEntityID" = p_EntityID);
    DELETE FROM __mj."MLScoringRun" WHERE "ScopeEntityID" = p_EntityID;

    -- Record processes and feature values
    DELETE FROM __mj."FeatureValue" WHERE "EntityID" = p_EntityID OR "RecordProcessID" = ANY (v_RecordProcessIDs);
    DELETE FROM __mj."FeaturePipelineVersion" WHERE "RecordProcessID" = ANY (v_RecordProcessIDs);
    DELETE FROM __mj."RecordProcessWatermark" WHERE "EntityID" = p_EntityID OR "RecordProcessID" = ANY (v_RecordProcessIDs);
    DELETE FROM __mj."RecordProcess" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."ProcessRunDetail" WHERE "EntityID" = p_EntityID;

    -- Recommendations
    DELETE FROM __mj."RecommendationItem" WHERE "DestinationEntityID" = p_EntityID OR "RecommendationID" = ANY (v_RecommendationIDs);
    DELETE FROM __mj."Recommendation" WHERE "SourceEntityID" = p_EntityID;

    -- Record history: version labels, changes, clone and merge logs
    DELETE FROM __mj."VersionLabelItem" WHERE "EntityID" = p_EntityID
        OR "RecordChangeID" IN (SELECT "ID" FROM __mj."RecordChange" WHERE "EntityID" = p_EntityID);
    DELETE FROM __mj."RecordChange" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."RecordCloneLogItem" WHERE "EntityID" = p_EntityID OR "RecordCloneLogID" = ANY (v_RecordCloneLogIDs);
    DELETE FROM __mj."RecordCloneLog" WHERE "RootEntityID" = p_EntityID;
    DELETE FROM __mj."RecordMergeDeletionLog" WHERE "RecordMergeLogID" = ANY (v_RecordMergeLogIDs);
    DELETE FROM __mj."RecordMergeLog" WHERE "EntityID" = p_EntityID;

    -- Rubric evaluations of this entity's records
    DELETE FROM __mj."RubricEvaluationScore" WHERE "EvaluationID" = ANY (v_RubricEvaluationIDs);
    DELETE FROM __mj."RubricEvaluation" WHERE "SubjectEntityID" = p_EntityID;

    -- Resource types for this entity, with their links, permissions and workspace items
    DELETE FROM __mj."ResourceLink" WHERE "ResourceTypeID" = ANY (v_ResourceTypeIDs);
    DELETE FROM __mj."ResourcePermission" WHERE "ResourceTypeID" = ANY (v_ResourceTypeIDs);
    DELETE FROM __mj."WorkspaceItem" WHERE "ResourceTypeID" = ANY (v_ResourceTypeIDs);
    DELETE FROM __mj."ResourceType" WHERE "EntityID" = p_EntityID;

    -- AI memory context items, proposal sources, note sources, and scoped learning proposals
    DELETE FROM __mj."AIAgentContextItem"
        WHERE "ItemEntityID" = p_EntityID
           OR "AgentNoteID" = ANY (v_AgentNoteIDs)
           OR "AgentExampleID" = ANY (v_AgentExampleIDs)
           OR "ScopedPromptPartID" = ANY (v_ScopedPromptPartIDs);
    DELETE FROM __mj."AIAgentLearningCycleProposalSource"
        WHERE "SourceEntityID" = p_EntityID
           OR "ProposalID" = ANY (v_ProposalIDs)
           OR "SourceNoteID" = ANY (v_AgentNoteIDs)
           OR "SourceGraphEdgeID" = ANY (v_GraphEdgeIDs);
    DELETE FROM __mj."AIAgentNoteSource"
        WHERE "NoteID" = ANY (v_AgentNoteIDs)
           OR "SourceNoteID" = ANY (v_AgentNoteIDs);
    DELETE FROM __mj."AIAgentProposalBlindReview" WHERE "ProposalID" = ANY (v_ProposalIDs);
    DELETE FROM __mj."AIAgentLearningCycleProposal" WHERE "PrimaryScopeEntityID" = p_EntityID;

    -- Scope columns whose NULL means "global": delete rather than widen the scope
    DELETE FROM __mj."AIAgentNote" WHERE "PrimaryScopeEntityID" = p_EntityID;
    DELETE FROM __mj."AIAgentExample" WHERE "PrimaryScopeEntityID" = p_EntityID;
    DELETE FROM __mj."ScopedNotificationConfig" WHERE "PrimaryScopeEntityID" = p_EntityID;
    DELETE FROM __mj."ScopedPromptConfig" WHERE "PrimaryScopeEntityID" = p_EntityID;
    DELETE FROM __mj."ScopedPromptPart" WHERE "PrimaryScopeEntityID" = p_EntityID;

    -- Datasets: bump the parent so cached datasets refresh, then drop the item
    UPDATE __mj."Dataset" SET "__mj_UpdatedAt" = NOW()
        WHERE "ID" IN (SELECT "DatasetID" FROM __mj."DatasetItem" WHERE "EntityID" = p_EntityID);
    DELETE FROM __mj."DatasetItem" WHERE "EntityID" = p_EntityID;

    -- Saved views, then their categories (UserView.CategoryID was cleared above)
    DELETE FROM __mj."UserView" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."UserViewCategory" WHERE "EntityID" = p_EntityID;

    -- Rows with no dependents of their own
    DELETE FROM __mj."AccessControlRule" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."ApplicationEntity" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."ArchiveConfigurationEntity" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."ArchiveRunDetail" WHERE "EntityID" = p_EntityID;
    UPDATE __mj."NotetakerSession" SET "CalendarEventLinkID" = NULL WHERE "CalendarEventLinkID" IN (SELECT "ID" FROM __mj."CalendarEventLink" WHERE "EntityID" = p_EntityID);
    DELETE FROM __mj."CalendarEventLink" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."EntityAIAction" WHERE "EntityID" = p_EntityID OR "OutputEntityID" = p_EntityID;
    DELETE FROM __mj."EntityAlternateBaseView" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."EntityFormContribution" WHERE "EntityID" = p_EntityID OR "RelatedEntityID" = p_EntityID;
    DELETE FROM __mj."EntityFormOverride" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."EntityPermission" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."EntityRelationship" WHERE "EntityID" = p_EntityID OR "RelatedEntityID" = p_EntityID;
    DELETE FROM __mj."EntitySetting" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."EntityUniqueKey" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."FileEntityRecordLink" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."FormChromeRule" WHERE "EntityID" = p_EntityID OR "RelatedEntityID" = p_EntityID;
    DELETE FROM __mj."IntegrationURLFormat" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."InteractionLink" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."QueryEntity" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."RecordArtifact" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."RecordGeoCode" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."RecordLink" WHERE "SourceEntityID" = p_EntityID OR "TargetEntityID" = p_EntityID;
    DELETE FROM __mj."GraphEdge" WHERE "SourceEntityID" = p_EntityID OR "TargetEntityID" = p_EntityID;
    DELETE FROM __mj."GraphEdgeTypeEndpoint" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."GraphLink" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."SearchScopeEntity" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."TaggedItem" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."TagScope" WHERE "ScopeEntityID" = p_EntityID;
    DELETE FROM __mj."UserApplicationEntity" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."UserConnectedAccountBinding" WHERE "TargetEntityID" = p_EntityID;
    DELETE FROM __mj."UserFavorite" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."UserRecordLog" WHERE "EntityID" = p_EntityID;

    -- The entity's own fields, then the entity
    DELETE FROM __mj."EntityField" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."Entity" WHERE "ID" = p_EntityID;

END
$spdel$;

GRANT EXECUTE ON FUNCTION __mj."spDeleteEntityWithCoreDependencies"(uuid) TO "cdp_Developer", "cdp_Integration";

/* ============================================================================= */
/* GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND */
/* Contains CodeGen output for: */
/*   - MJ: User Connected Account Types (Entity, EntityFields, EntityFieldValues, */
/*     EntityIndexes, EntityRelationships, BaseView, CRUD sprocs, permissions) */
/*   - MJ: User Connected Accounts (updated TypeID/Label/Type fields, BaseView, */
/*     CRUD sprocs, FK indexes, EntityRelationships, dropped Provider cleanup) */
/*   - MJ: User Connected Account Bindings (Entity, EntityFields, EntityIndexes, */
/*     EntityRelationships, BaseView, CRUD sprocs, permissions) */
/* Note: Unrelated fresh-install spDelete* regenerations (AIConfiguration, */
/* AIPromptRun, AIPrompt, Query) were excluded per migrations/CLAUDE.md. */
/* If the hand-written DDL above changes, re-run CodeGen and replace this entire */
/* generated section. */
/* ============================================================================= */
/* SQL generated to create new entity MJ: User Connected Account Types */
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
    'd549132e-82b8-4062-96f3-50064713610a',
    'MJ: User Connected Account Types',
    'User Connected Account Types',
    'Metadata-driven registry of supported external connected account types (OAuth2 PKCE, OAuth2, API Key, Personal Access Token) governing org enablement, auth flow configuration, and multi-account support.',
    NULL,
    'UserConnectedAccountType',
    'vwUserConnectedAccountTypes',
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
/* SQL generated to add entity MJ: User Connected Account Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'd549132e-82b8-4062-96f3-50064713610a',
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
/* SQL generated to add new permission for entity MJ: User Connected Account Types for role UI */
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
  CAST('d549132e-82b8-4062-96f3-50064713610a' AS UUID),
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
      "EntityID" = CAST('d549132e-82b8-4062-96f3-50064713610a' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: User Connected Account Types for role Developer */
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
  CAST('d549132e-82b8-4062-96f3-50064713610a' AS UUID),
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
      "EntityID" = CAST('d549132e-82b8-4062-96f3-50064713610a' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: User Connected Account Types for role Integration */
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
  CAST('d549132e-82b8-4062-96f3-50064713610a' AS UUID),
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
      "EntityID" = CAST('d549132e-82b8-4062-96f3-50064713610a' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: User Connected Account Bindings */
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
    '4c1492b5-6101-4041-bac1-91b0adb5e622',
    'MJ: User Connected Account Bindings',
    'User Connected Account Bindings',
    'Polymorphic per-user bindings granting specific AI Agents, Applications, or other MJ records scoped access to a user''s connected account. Protected by owner-only Native DB RLS.',
    NULL,
    'UserConnectedAccountBinding',
    'vwUserConnectedAccountBindings',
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
/* SQL generated to add entity MJ: User Connected Account Bindings to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '4c1492b5-6101-4041-bac1-91b0adb5e622',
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
/* SQL generated to add new permission for entity MJ: User Connected Account Bindings for role UI */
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
  CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS UUID),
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
      "EntityID" = CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: User Connected Account Bindings for role Developer */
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
  CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS UUID),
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
      "EntityID" = CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: User Connected Account Bindings for role Integration */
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
  CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS UUID),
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
      "EntityID" = CAST('4c1492b5-6101-4041-bac1-91b0adb5e622' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
ALTER TABLE __mj."UserConnectedAccountType"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.UserConnectedAccountType */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.UserConnectedAccountType */
UPDATE __mj."UserConnectedAccountType" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'UserConnectedAccountType' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."UserConnectedAccountType" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."UserConnectedAccountType" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."UserConnectedAccountType"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.UserConnectedAccountType */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.UserConnectedAccountType */
UPDATE __mj."UserConnectedAccountType" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'UserConnectedAccountType' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."UserConnectedAccountType" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."UserConnectedAccountType" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."UserConnectedAccountBinding"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity __mj.UserConnectedAccountBinding */;

/* SQL text to add special date field __mj_CreatedAt to entity __mj.UserConnectedAccountBinding */
UPDATE __mj."UserConnectedAccountBinding" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'UserConnectedAccountBinding' AND a.attname = '__mj_CreatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."UserConnectedAccountBinding" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."UserConnectedAccountBinding" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."UserConnectedAccountBinding"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity __mj.UserConnectedAccountBinding */;

/* SQL text to add special date field __mj_UpdatedAt to entity __mj.UserConnectedAccountBinding */
UPDATE __mj."UserConnectedAccountBinding" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'UserConnectedAccountBinding' AND a.attname = '__mj_UpdatedAt'
  LOOP
    EXECUTE format('DROP VIEW IF EXISTS %I.%I CASCADE', r.sch, r.vw);
  END LOOP;
END $$;
ALTER TABLE __mj."UserConnectedAccountBinding" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."UserConnectedAccountBinding" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '34e58196-7e79-4c20-ac50-bef01181560f' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('34e58196-7e79-4c20-ac50-bef01181560f', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '296a743a-e3e0-43c3-9228-03e41ca4d1c1' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('296a743a-e3e0-43c3-9228-03e41ca4d1c1', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'Name', 'Name', 'Human-readable display name of the connected account type (for example Microsoft 365, Google, Slack, Zoom).', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b71e51bd-8bea-4062-b12f-48231f55c87e' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'Code')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b71e51bd-8bea-4062-b12f-48231f55c87e', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'Code', 'Code', 'Unique URL-safe code used in OAuth routes and lookups (for example microsoft365, google, slack, zoom).', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9f121219-420c-4f85-8c94-1214c6e8374e' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'Category')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9f121219-420c-4f85-8c94-1214c6e8374e', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'Category', 'Category', 'Logical grouping category shown in the Connected Accounts UI (Productivity, Communication, Meetings, CRM, Developer Tools, Project Management, or Other).', 'nvarchar', 100, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7e4c0e5e-2401-4abf-922b-20bd7432b051' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7e4c0e5e-2401-4abf-922b-20bd7432b051', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'Description', 'Description', 'Plain-English description of what connecting this account type enables for the user.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fc7faff9-0c42-4f7b-847b-b89cb3f95d89' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'IconClass')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fc7faff9-0c42-4f7b-847b-b89cb3f95d89', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'IconClass', 'Icon Class', 'Font Awesome icon class displayed on connected account cards.', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '07c42926-38c6-40a5-b68c-af0a37a041f2' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'LogoURL')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('07c42926-38c6-40a5-b68c-af0a37a041f2', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'LogoURL', 'Logo URL', 'Optional brand logo image URL for this connected account type.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8dce733f-135d-41fa-993e-22f0d2a5432f' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'AuthFlow')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8dce733f-135d-41fa-993e-22f0d2a5432f', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'AuthFlow', 'Auth Flow', 'Authentication mechanism used when a user connects an account of this type (OAuth2 PKCE, OAuth2, API Key, or Personal Access Token).', 'nvarchar', 60, 0, 0, FALSE, 'OAuth2 PKCE', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '99123cf5-d808-40d6-a8e0-29c4e0957077' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'OAuthConfigJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('99123cf5-d808-40d6-a8e0-29c4e0957077', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'OAuthConfigJSON', 'O Auth Config JSON', 'JSON configuration defining OAuth endpoints, default scopes, extra authorize parameters, token auth method, and profile field mappings.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8e966705-d0d5-4996-9a8c-255ab533a78a' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'FieldSchemaJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8e966705-d0d5-4996-9a8c-255ab533a78a', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'FieldSchemaJSON', 'Field Schema JSON', 'JSON field schema describing user-supplied secret/identity form inputs for API Key and Personal Access Token account types.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3f5f1b6e-a81a-4cda-bcbc-a0c84be20dfa' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'OrgAppCredentialID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3f5f1b6e-a81a-4cda-bcbc-a0c84be20dfa', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'OrgAppCredentialID', 'Org App Credential ID', 'Optional MJ: Credentials record supplying the organization-level OAuth client ID, client secret, and tenant ID for this account type.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'df4cb29e-b89d-4cc6-92df-55c091c37ccb' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'DriverClass')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('df4cb29e-b89d-4cc6-92df-55c091c37ccb', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'DriverClass', 'Driver Class', 'Optional ClassFactory driver key for custom connection verification or token refresh logic.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1faf4bde-0dc8-49f3-99aa-fe18b8d42edd' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'IsEnabledForOrg')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1faf4bde-0dc8-49f3-99aa-fe18b8d42edd', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'IsEnabledForOrg', 'Is Enabled For Org', 'Administrator toggle controlling whether users in this organization may connect accounts of this type (defaults to 0 / disabled).', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6de041ae-0d46-4d5f-a95c-3f37c1811b27' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'AllowMultiplePerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6de041ae-0d46-4d5f-a95c-3f37c1811b27', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'AllowMultiplePerUser', 'Allow Multiple Per User', 'Whether a single user may connect multiple distinct external accounts of this type simultaneously.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a62b07f4-1352-483d-8e7a-2c59ce4b57a9' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a62b07f4-1352-483d-8e7a-2c59ce4b57a9', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'Status', 'Status', 'Lifecycle status of this connected account type (Active, Deprecated, or Disabled).', 'nvarchar', 40, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '270f510f-0e27-4095-a9cc-aac08220d00b' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('270f510f-0e27-4095-a9cc-aac08220d00b', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a99c19b4-367a-4ff4-8175-935f60ee5aae' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a99c19b4-367a-4ff4-8175-935f60ee5aae', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '496ae0b4-da5b-42a6-80a6-7111b9d5f662' OR ("EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('496ae0b4-da5b-42a6-80a6-7111b9d5f662', '4C1492B5-6101-4041-BAC1-91B0ADB5E622' /* Entity: MJ: User Connected Account Bindings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd0bef883-e565-489b-adb7-82403f73bb5d' OR ("EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "Name" = 'UserConnectedAccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d0bef883-e565-489b-adb7-82403f73bb5d', '4C1492B5-6101-4041-BAC1-91B0ADB5E622' /* Entity: MJ: User Connected Account Bindings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'), 'UserConnectedAccountID', 'User Connected Account ID', 'Connected account being bound (ON DELETE CASCADE when the connected account is deleted).', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'B37E9516-3933-4B91-899B-9B192F025C71', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3ef0480b-bc6b-4a4b-a38a-d879bad601fd' OR ("EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "Name" = 'UserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3ef0480b-bc6b-4a4b-a38a-d879bad601fd', '4C1492B5-6101-4041-BAC1-91B0ADB5E622' /* Entity: MJ: User Connected Account Bindings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'), 'UserID', 'User ID', 'Denormalized owner UserID matching the parent UserConnectedAccount for owner-only Native DB RLS.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b1610879-b404-4159-ada8-f983184789f2' OR ("EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "Name" = 'TargetEntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b1610879-b404-4159-ada8-f983184789f2', '4C1492B5-6101-4041-BAC1-91B0ADB5E622' /* Entity: MJ: User Connected Account Bindings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'), 'TargetEntityID', 'Target Entity ID', 'Polymorphic target entity ID (for example MJ: AI Agents or MJ: Applications) that this binding applies to.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c47f29b5-d139-46d2-95fc-6bab88424f5c' OR ("EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "Name" = 'TargetRecordID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c47f29b5-d139-46d2-95fc-6bab88424f5c', '4C1492B5-6101-4041-BAC1-91B0ADB5E622' /* Entity: MJ: User Connected Account Bindings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'), 'TargetRecordID', 'Target Record ID', 'Primary key of the target record in TargetEntityID granted access to the connected account.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '412e07d2-79ae-488a-9c86-320c2557de1b' OR ("EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "Name" = 'IsEnabled')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('412e07d2-79ae-488a-9c86-320c2557de1b', '4C1492B5-6101-4041-BAC1-91B0ADB5E622' /* Entity: MJ: User Connected Account Bindings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'), 'IsEnabled', 'Is Enabled', 'Whether this binding is currently active and permits the target record to use the connected account.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '673f4262-6c3c-4c56-b134-e49105102700' OR ("EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "Name" = 'AllowedScopesJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('673f4262-6c3c-4c56-b134-e49105102700', '4C1492B5-6101-4041-BAC1-91B0ADB5E622' /* Entity: MJ: User Connected Account Bindings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'), 'AllowedScopesJSON', 'Allowed Scopes JSON', 'Optional JSON array of scope strings narrowing the granted scopes that the target record may exercise on this connected account.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fdc8441a-0c51-4afa-9eb3-c9b18908c922' OR ("EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fdc8441a-0c51-4afa-9eb3-c9b18908c922', '4C1492B5-6101-4041-BAC1-91B0ADB5E622' /* Entity: MJ: User Connected Account Bindings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cebe51a0-1f01-40bf-a768-8780936030de' OR ("EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cebe51a0-1f01-40bf-a768-8780936030de', '4C1492B5-6101-4041-BAC1-91B0ADB5E622' /* Entity: MJ: User Connected Account Bindings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9bcbec72-d82a-4716-8082-527fbae3998f' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'TypeID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9bcbec72-d82a-4716-8082-527fbae3998f', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'TypeID', 'Type ID', 'Connected account type defining the external service and authentication flow for this connection.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'D549132E-82B8-4062-96F3-50064713610A', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4bb0a921-1359-4d77-ac0b-75c7c0b1d540' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'Label')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4bb0a921-1359-4d77-ac0b-75c7c0b1d540', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'Label', 'Label', 'Optional user-friendly label distinguishing multiple connected accounts of the same type (for example Work Gmail vs Personal Gmail).', 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (4 added, 0 updated, 1 removed) */
DELETE FROM __mj."EntityUniqueKey"
WHERE
  "ID" = '0EE0ADDC-5DEC-4B0E-9716-EE91B2E87171';
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    '99ccc92c-a5d1-41e2-b53a-1dd90b7e01ba',
    '4C1492B5-6101-4041-BAC1-91B0ADB5E622',
    'UQ_UserConnectedAccountBinding_Account_Target',
    'UserConnectedAccountID,TargetEntityID,TargetRecordID',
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
    '060ee86a-2980-4e13-ac4b-fb845e2dff6d',
    'B37E9516-3933-4B91-899B-9B192F025C71',
    'UQ_UserConnectedAccount_User_Type_Ext',
    'UserID,TypeID,ExternalAccountID',
    '([ExternalAccountID] IS NOT NULL)'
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
    'bded9364-4dff-444a-9ddd-098fce9e3470',
    'D549132E-82B8-4062-96F3-50064713610A',
    'UQ_UserConnectedAccountType_Code',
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
    '1193b7a3-6a41-4fe1-ab46-bcd377b00a3d',
    'D549132E-82B8-4062-96F3-50064713610A',
    'UQ_UserConnectedAccountType_Name',
    'Name',
    NULL
  );
/* SQL text to sync entity indexes (7 added, 0 updated, 1 removed) */
DELETE FROM __mj."EntityIndex"
WHERE
  "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND "Name" = 'UQ_UserConnectedAccount_User_Provider'
  AND "Status" = 'Active';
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
  'd44bb3c7-571d-474c-a13d-1f9a725c5b85',
  '4C1492B5-6101-4041-BAC1-91B0ADB5E622',
  'IDX_UserConnectedAccountBinding_User_Target',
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
      "existing"."EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
      AND "existing"."Name" = 'IDX_UserConnectedAccountBinding_User_Target'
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
  '86eb6870-6f39-49f3-8f70-fdb4e55368ae',
  "ei"."ID",
  '3EF0480B-BC6B-4A4B-A38A-D879BAD601FD',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
  AND "ei"."Name" = 'IDX_UserConnectedAccountBinding_User_Target'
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
  'ee8bbb40-6834-4bd7-8cc3-298f4ac12480',
  "ei"."ID",
  'B1610879-B404-4159-ADA8-F983184789F2',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
  AND "ei"."Name" = 'IDX_UserConnectedAccountBinding_User_Target'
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
  '434259b0-e443-468e-8570-be7bed1ea7e0',
  "ei"."ID",
  'C47F29B5-D139-46D2-95FC-6BAB88424F5C',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
  AND "ei"."Name" = 'IDX_UserConnectedAccountBinding_User_Target'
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
  'b475892f-603a-4ac3-9f21-839b9644e4e9',
  '4C1492B5-6101-4041-BAC1-91B0ADB5E622',
  'PK_UserConnectedAccountBinding',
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
      "existing"."EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
      AND "existing"."Name" = 'PK_UserConnectedAccountBinding'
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
  '4b1615ed-5a3c-4998-8f4c-2f93a6f0d7b2',
  "ei"."ID",
  '496AE0B4-DA5B-42A6-80A6-7111B9D5F662',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
  AND "ei"."Name" = 'PK_UserConnectedAccountBinding'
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
  'd04401d1-2abf-44e2-9336-8b3b2619ea42',
  '4C1492B5-6101-4041-BAC1-91B0ADB5E622',
  'UQ_UserConnectedAccountBinding_Account_Target',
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
      "existing"."EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
      AND "existing"."Name" = 'UQ_UserConnectedAccountBinding_Account_Target'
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
  '5e2fec11-2eab-4aa6-b8ab-621814fbb345',
  "ei"."ID",
  'D0BEF883-E565-489B-ADB7-82403F73BB5D',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
  AND "ei"."Name" = 'UQ_UserConnectedAccountBinding_Account_Target'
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
  '9b4c682a-5094-4d2b-a588-bf9ec177733f',
  "ei"."ID",
  'B1610879-B404-4159-ADA8-F983184789F2',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
  AND "ei"."Name" = 'UQ_UserConnectedAccountBinding_Account_Target'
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
  'acc8cf68-be0c-4286-9934-55d2231e4827',
  "ei"."ID",
  'C47F29B5-D139-46D2-95FC-6BAB88424F5C',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'
  AND "ei"."Name" = 'UQ_UserConnectedAccountBinding_Account_Target'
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
  '8c17ea5e-6921-4884-bebd-6ad82544c642',
  'B37E9516-3933-4B91-899B-9B192F025C71',
  'UQ_UserConnectedAccount_User_Type_Ext',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([ExternalAccountID] IS NOT NULL)',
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
      AND "existing"."Name" = 'UQ_UserConnectedAccount_User_Type_Ext'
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
  '357a78e1-365e-4bd3-97da-5341ee1078c4',
  "ei"."ID",
  '27AA51BB-1C72-49D2-B989-A33D8494598D',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND "ei"."Name" = 'UQ_UserConnectedAccount_User_Type_Ext'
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
  'e51924ac-4299-410f-bd0b-e30d7931669d',
  "ei"."ID",
  '9BCBEC72-D82A-4716-8082-527FBAE3998F',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND "ei"."Name" = 'UQ_UserConnectedAccount_User_Type_Ext'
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
  '38aa19c4-48b3-4f49-9411-d2179b9c9593',
  "ei"."ID",
  '22403823-2228-4025-8072-015834BF6B6A',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'
  AND "ei"."Name" = 'UQ_UserConnectedAccount_User_Type_Ext'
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
  '9a35cd7a-5d70-4cdc-bf48-98169ff7fccf',
  'D549132E-82B8-4062-96F3-50064713610A',
  'PK_UserConnectedAccountType',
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
      "existing"."EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'
      AND "existing"."Name" = 'PK_UserConnectedAccountType'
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
  '12aba6ad-ab95-40da-be54-bf72f354a983',
  "ei"."ID",
  '34E58196-7E79-4C20-AC50-BEF01181560F',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'
  AND "ei"."Name" = 'PK_UserConnectedAccountType'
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
  'dd3c5b50-d0b5-4f97-8e3f-1f88aec177eb',
  'D549132E-82B8-4062-96F3-50064713610A',
  'UQ_UserConnectedAccountType_Code',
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
      "existing"."EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'
      AND "existing"."Name" = 'UQ_UserConnectedAccountType_Code'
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
  'f2f9e5bc-64cf-405a-bbad-d056e0a9ef01',
  "ei"."ID",
  'B71E51BD-8BEA-4062-B12F-48231F55C87E',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'
  AND "ei"."Name" = 'UQ_UserConnectedAccountType_Code'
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
  '28ba8e63-de62-461f-8b63-55376b469913',
  'D549132E-82B8-4062-96F3-50064713610A',
  'UQ_UserConnectedAccountType_Name',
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
      "existing"."EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'
      AND "existing"."Name" = 'UQ_UserConnectedAccountType_Name'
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
  '847ea5eb-2446-40aa-b7c8-d39bbe4bdf27',
  "ei"."ID",
  '296A743A-E3E0-43C3-9228-03E41CA4D1C1',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'
  AND "ei"."Name" = 'UQ_UserConnectedAccountType_Name'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
/* SQL text to sync 7 entity field value row(s) for entity field ID 9F121219-420C-4F85-8C94-1214C6E8374E */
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
    'ff934444-ff0d-436f-b343-f74db66b87e7',
    '9F121219-420C-4F85-8C94-1214C6E8374E',
    1,
    'CRM',
    'CRM',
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
    '0c9ecc53-cfbe-46d1-b986-60f36a4fd0dd',
    '9F121219-420C-4F85-8C94-1214C6E8374E',
    2,
    'Communication',
    'Communication',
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
    '16d37714-764c-4783-8c0e-87b5b153d662',
    '9F121219-420C-4F85-8C94-1214C6E8374E',
    3,
    'Developer Tools',
    'Developer Tools',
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
    '4bd9c50c-9efa-4d9a-80c7-aeb73798a007',
    '9F121219-420C-4F85-8C94-1214C6E8374E',
    4,
    'Meetings',
    'Meetings',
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
    '641dc5c3-9806-4019-90e6-dac18e600359',
    '9F121219-420C-4F85-8C94-1214C6E8374E',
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
    'eecf7ca1-8390-4493-a537-128383a816d5',
    '9F121219-420C-4F85-8C94-1214C6E8374E',
    6,
    'Productivity',
    'Productivity',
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
    '32826644-c468-431a-8027-ced6771d9e53',
    '9F121219-420C-4F85-8C94-1214C6E8374E',
    7,
    'Project Management',
    'Project Management',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 9F121219-420C-4F85-8C94-1214C6E8374E */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '9F121219-420C-4F85-8C94-1214C6E8374E';
/* SQL text to sync 4 entity field value row(s) for entity field ID 8DCE733F-135D-41FA-993E-22F0D2A5432F */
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
    'cad42bab-fce7-467c-bb72-ef2643778e5f',
    '8DCE733F-135D-41FA-993E-22F0D2A5432F',
    1,
    'API Key',
    'API Key',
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
    '377f0a52-c4e5-4343-81bf-7520a13add1a',
    '8DCE733F-135D-41FA-993E-22F0D2A5432F',
    2,
    'OAuth2',
    'OAuth2',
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
    'a4ae63ca-dd8a-41a0-a774-8dbab2318a22',
    '8DCE733F-135D-41FA-993E-22F0D2A5432F',
    3,
    'OAuth2 PKCE',
    'OAuth2 PKCE',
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
    'b322a1df-1fc5-4805-a0cc-7923a30c9989',
    '8DCE733F-135D-41FA-993E-22F0D2A5432F',
    4,
    'Personal Access Token',
    'Personal Access Token',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 8DCE733F-135D-41FA-993E-22F0D2A5432F */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '8DCE733F-135D-41FA-993E-22F0D2A5432F';
/* SQL text to sync 3 entity field value row(s) for entity field ID A62B07F4-1352-483D-8E7A-2C59CE4B57A9 */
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
    'a1942577-361e-4cae-a495-58cd28709102',
    'A62B07F4-1352-483D-8E7A-2C59CE4B57A9',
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
    'fd73b551-5b60-4242-8cd8-2dad86cca266',
    'A62B07F4-1352-483D-8E7A-2C59CE4B57A9',
    2,
    'Deprecated',
    'Deprecated',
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
    'fdf63f17-e74c-4520-abaa-b9394abec3b4',
    'A62B07F4-1352-483D-8E7A-2C59CE4B57A9',
    3,
    'Disabled',
    'Disabled',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID A62B07F4-1352-483D-8E7A-2C59CE4B57A9 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'A62B07F4-1352-483D-8E7A-2C59CE4B57A9';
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
/* Create Entity Relationship: MJ: User Connected Account Types -> MJ: User Connected Accounts (One To Many via TypeID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '924e017b-3a14-4307-9b26-1f4f9942b41f' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "RelatedEntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "RelatedEntityJoinField" = 'TypeID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('924e017b-3a14-4307-9b26-1f4f9942b41f', 'D549132E-82B8-4062-96F3-50064713610A', 'B37E9516-3933-4B91-899B-9B192F025C71', 'TypeID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '00b71d6f-fb5a-43d5-a29b-f5d91dbdd327' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "RelatedEntityJoinField" = 'TargetEntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('00b71d6f-fb5a-43d5-a29b-f5d91dbdd327', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', 'TargetEntityID', 'One To Many', TRUE, TRUE, 117, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'fe3d8759-cd8e-4ac6-931e-c4fa71e1b94e' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "RelatedEntityJoinField" = 'UserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fe3d8759-cd8e-4ac6-931e-c4fa71e1b94e', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', 'UserID', 'One To Many', TRUE, TRUE, 165, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '616710f3-b7bd-4f91-917f-15c17809790d' OR ("EntityID" = '7E023DDF-82C6-4B0C-9650-8D35699B9FD0' AND "RelatedEntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "RelatedEntityJoinField" = 'OrgAppCredentialID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('616710f3-b7bd-4f91-917f-15c17809790d', '7E023DDF-82C6-4B0C-9650-8D35699B9FD0', 'D549132E-82B8-4062-96F3-50064713610A', 'OrgAppCredentialID', 'One To Many', TRUE, TRUE, 19, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'a8aa40a3-5f1a-4faa-bb14-e1c1fde366a4' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "RelatedEntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "RelatedEntityJoinField" = 'UserConnectedAccountID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a8aa40a3-5f1a-4faa-bb14-e1c1fde366a4', 'B37E9516-3933-4B91-899B-9B192F025C71', '4C1492B5-6101-4041-BAC1-91B0ADB5E622', 'UserConnectedAccountID', 'One To Many', TRUE, TRUE, 4, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6273d76d-e685-41f1-8eeb-427d6190d730' OR ("EntityID" = 'D549132E-82B8-4062-96F3-50064713610A' AND "Name" = 'OrgAppCredential')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6273d76d-e685-41f1-8eeb-427d6190d730', 'D549132E-82B8-4062-96F3-50064713610A' /* Entity: MJ: User Connected Account Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D549132E-82B8-4062-96F3-50064713610A'), 'OrgAppCredential', 'Org App Credential', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '65720e7b-e34b-46c0-8049-f2d0fa3eb5b3' OR ("EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "Name" = 'User')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('65720e7b-e34b-46c0-8049-f2d0fa3eb5b3', '4C1492B5-6101-4041-BAC1-91B0ADB5E622' /* Entity: MJ: User Connected Account Bindings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'), 'User', 'User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '06a517ef-731c-4155-9c6e-005076827751' OR ("EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622' AND "Name" = 'TargetEntity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('06a517ef-731c-4155-9c6e-005076827751', '4C1492B5-6101-4041-BAC1-91B0ADB5E622' /* Entity: MJ: User Connected Account Bindings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '4C1492B5-6101-4041-BAC1-91B0ADB5E622'), 'TargetEntity', 'Target Entity', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd7f1e140-2abd-4784-a8a0-2a61de8e5f41' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "Name" = 'Type')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d7f1e140-2abd-4784-a8a0-2a61de8e5f41', 'B37E9516-3933-4B91-899B-9B192F025C71' /* Entity: MJ: User Connected Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71'), 'Type', 'Type', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'User' WHERE "ID" = '3EF0480B-BC6B-4A4B-A38A-D879BAD601FD';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'OrgAppCredential' WHERE "ID" = '3F5F1B6E-A81A-4CDA-BCBC-A0C84BE20DFA';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'Type' WHERE "ID" = '9BCBEC72-D82A-4716-8082-527FBAE3998F';
UPDATE __mj."EntityField" SET "RelatedEntityNameFieldMap" = 'TargetEntity' WHERE "ID" = 'B1610879-B404-4159-ADA8-F983184789F2';

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Bindings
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
          AND t.relname = 'UserConnectedAccountBinding'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserConnectedAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_user_connected_account_binding_user_connected_"
            ON "__mj"."UserConnectedAccountBinding" ("UserConnectedAccountID");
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
          AND t.relname = 'UserConnectedAccountBinding'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_user_connected_account_binding_user_id"
            ON "__mj"."UserConnectedAccountBinding" ("UserID");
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
          AND t.relname = 'UserConnectedAccountBinding'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TargetEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_user_connected_account_binding_target_entity_i"
            ON "__mj"."UserConnectedAccountBinding" ("TargetEntityID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Bindings
-- Item: vwUserConnectedAccountBindings
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Connected Account Bindings
-----               SCHEMA:      __mj
-----               BASE TABLE:  UserConnectedAccountBinding
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwUserConnectedAccountBindings"
AS
SELECT
    u.*,
    MJUser_UserID."Name" AS "User",
    MJEntity_TargetEntityID."Name" AS "TargetEntity"
FROM
    "__mj"."UserConnectedAccountBinding" AS u
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "u"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_TargetEntityID
  ON
    "u"."TargetEntityID" = MJEntity_TargetEntityID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwUserConnectedAccountBindings'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwUserConnectedAccountBindings', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwUserConnectedAccountBindings'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwUserConnectedAccountBindings');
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
        AND tc.relname = 'vwUserConnectedAccountBindings'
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
                           AND tc.relname = 'vwUserConnectedAccountBindings'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwUserConnectedAccountBindings" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwUserConnectedAccountBindings', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwUserConnectedAccountBindings'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwUserConnectedAccountBindings');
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
GRANT SELECT ON "__mj"."vwUserConnectedAccountBindings" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwUserConnectedAccountBindings" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwUserConnectedAccountBindings" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Bindings
-- Item: spCreateUserConnectedAccountBinding
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR UserConnectedAccountBinding
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateUserConnectedAccountBinding'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateUserConnectedAccountBinding"(
    p_id UUID DEFAULT NULL,
    p_userconnectedaccountid UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_targetentityid UUID DEFAULT NULL,
    p_targetrecordid varchar(255) DEFAULT NULL,
    p_isenabled BOOLEAN DEFAULT NULL,
    p_allowedscopesjson_clear boolean DEFAULT false,
    p_allowedscopesjson TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserConnectedAccountBindings" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."UserConnectedAccountBinding"
        (
            "ID",
            "UserConnectedAccountID",
                "UserID",
                "TargetEntityID",
                "TargetRecordID",
                "IsEnabled",
                "AllowedScopesJSON"
        )
    VALUES
        (
            v_new_id,
            p_userconnectedaccountid,
                p_userid,
                p_targetentityid,
                p_targetrecordid,
                COALESCE(p_isenabled, TRUE),
                CASE WHEN p_allowedscopesjson_clear = true THEN NULL ELSE COALESCE(p_allowedscopesjson, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwUserConnectedAccountBindings"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccountBinding" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccountBinding" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Bindings
-- Item: spUpdateUserConnectedAccountBinding
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR UserConnectedAccountBinding
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateUserConnectedAccountBinding'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateUserConnectedAccountBinding"(
    p_id UUID,
    p_userconnectedaccountid UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_targetentityid UUID DEFAULT NULL,
    p_targetrecordid varchar(255) DEFAULT NULL,
    p_isenabled BOOLEAN DEFAULT NULL,
    p_allowedscopesjson_clear boolean DEFAULT false,
    p_allowedscopesjson TEXT DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserConnectedAccountBindings" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."UserConnectedAccountBinding"
    SET
        "UserConnectedAccountID" = COALESCE(p_userconnectedaccountid, "UserConnectedAccountID"),
        "UserID" = COALESCE(p_userid, "UserID"),
        "TargetEntityID" = COALESCE(p_targetentityid, "TargetEntityID"),
        "TargetRecordID" = COALESCE(p_targetrecordid, "TargetRecordID"),
        "IsEnabled" = COALESCE(p_isenabled, "IsEnabled"),
        "AllowedScopesJSON" = CASE WHEN p_allowedscopesjson_clear = true THEN NULL ELSE COALESCE(p_allowedscopesjson, "AllowedScopesJSON") END,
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
    SELECT * FROM "__mj"."vwUserConnectedAccountBindings"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccountBinding" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccountBinding" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserConnectedAccountBinding table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_user_connected_account_binding"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_user_connected_account_binding" ON "__mj"."UserConnectedAccountBinding";

CREATE TRIGGER "trg_update_user_connected_account_binding"
BEFORE UPDATE ON "__mj"."UserConnectedAccountBinding"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_user_connected_account_binding"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Bindings
-- Item: spDeleteUserConnectedAccountBinding
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR UserConnectedAccountBinding
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteUserConnectedAccountBinding'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteUserConnectedAccountBinding"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."UserConnectedAccountBinding"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccountBinding" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccountBinding" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Types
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
          AND t.relname = 'UserConnectedAccountType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OrgAppCredentialID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_user_connected_account_type_org_app_credential"
            ON "__mj"."UserConnectedAccountType" ("OrgAppCredentialID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Types
-- Item: vwUserConnectedAccountTypes
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Connected Account Types
-----               SCHEMA:      __mj
-----               BASE TABLE:  UserConnectedAccountType
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwUserConnectedAccountTypes"
AS
SELECT
    u.*,
    MJCredential_OrgAppCredentialID."Name" AS "OrgAppCredential"
FROM
    "__mj"."UserConnectedAccountType" AS u
LEFT OUTER JOIN
    "__mj"."Credential" AS MJCredential_OrgAppCredentialID
  ON
    "u"."OrgAppCredentialID" = MJCredential_OrgAppCredentialID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwUserConnectedAccountTypes'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwUserConnectedAccountTypes', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwUserConnectedAccountTypes'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwUserConnectedAccountTypes');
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
        AND tc.relname = 'vwUserConnectedAccountTypes'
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
                           AND tc.relname = 'vwUserConnectedAccountTypes'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwUserConnectedAccountTypes" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwUserConnectedAccountTypes', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwUserConnectedAccountTypes'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwUserConnectedAccountTypes');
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
GRANT SELECT ON "__mj"."vwUserConnectedAccountTypes" TO "cdp_UI";
GRANT SELECT ON "__mj"."vwUserConnectedAccountTypes" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwUserConnectedAccountTypes" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Types
-- Item: spCreateUserConnectedAccountType
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR UserConnectedAccountType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateUserConnectedAccountType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateUserConnectedAccountType"(
    p_id UUID DEFAULT NULL,
    p_name varchar(100) DEFAULT NULL,
    p_code varchar(50) DEFAULT NULL,
    p_category varchar(50) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_iconclass_clear boolean DEFAULT false,
    p_iconclass varchar(100) DEFAULT NULL,
    p_logourl_clear boolean DEFAULT false,
    p_logourl varchar(500) DEFAULT NULL,
    p_authflow varchar(30) DEFAULT NULL,
    p_oauthconfigjson_clear boolean DEFAULT false,
    p_oauthconfigjson TEXT DEFAULT NULL,
    p_fieldschemajson_clear boolean DEFAULT false,
    p_fieldschemajson TEXT DEFAULT NULL,
    p_orgappcredentialid_clear boolean DEFAULT false,
    p_orgappcredentialid UUID DEFAULT NULL,
    p_driverclass_clear boolean DEFAULT false,
    p_driverclass varchar(255) DEFAULT NULL,
    p_isenabledfororg BOOLEAN DEFAULT NULL,
    p_allowmultipleperuser BOOLEAN DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserConnectedAccountTypes" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."UserConnectedAccountType"
        (
            "ID",
            "Name",
                "Code",
                "Category",
                "Description",
                "IconClass",
                "LogoURL",
                "AuthFlow",
                "OAuthConfigJSON",
                "FieldSchemaJSON",
                "OrgAppCredentialID",
                "DriverClass",
                "IsEnabledForOrg",
                "AllowMultiplePerUser",
                "Status"
        )
    VALUES
        (
            v_new_id,
            p_name,
                p_code,
                p_category,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                CASE WHEN p_iconclass_clear = true THEN NULL ELSE COALESCE(p_iconclass, NULL) END,
                CASE WHEN p_logourl_clear = true THEN NULL ELSE COALESCE(p_logourl, NULL) END,
                COALESCE(p_authflow, 'OAuth2 PKCE'),
                CASE WHEN p_oauthconfigjson_clear = true THEN NULL ELSE COALESCE(p_oauthconfigjson, NULL) END,
                CASE WHEN p_fieldschemajson_clear = true THEN NULL ELSE COALESCE(p_fieldschemajson, NULL) END,
                CASE WHEN p_orgappcredentialid_clear = true THEN NULL ELSE COALESCE(p_orgappcredentialid, NULL) END,
                CASE WHEN p_driverclass_clear = true THEN NULL ELSE COALESCE(p_driverclass, NULL) END,
                COALESCE(p_isenabledfororg, FALSE),
                COALESCE(p_allowmultipleperuser, FALSE),
                COALESCE(p_status, 'Active')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwUserConnectedAccountTypes"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccountType" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccountType" TO "cdp_Integration";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Types
-- Item: spUpdateUserConnectedAccountType
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR UserConnectedAccountType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateUserConnectedAccountType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateUserConnectedAccountType"(
    p_id UUID,
    p_name varchar(100) DEFAULT NULL,
    p_code varchar(50) DEFAULT NULL,
    p_category varchar(50) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_iconclass_clear boolean DEFAULT false,
    p_iconclass varchar(100) DEFAULT NULL,
    p_logourl_clear boolean DEFAULT false,
    p_logourl varchar(500) DEFAULT NULL,
    p_authflow varchar(30) DEFAULT NULL,
    p_oauthconfigjson_clear boolean DEFAULT false,
    p_oauthconfigjson TEXT DEFAULT NULL,
    p_fieldschemajson_clear boolean DEFAULT false,
    p_fieldschemajson TEXT DEFAULT NULL,
    p_orgappcredentialid_clear boolean DEFAULT false,
    p_orgappcredentialid UUID DEFAULT NULL,
    p_driverclass_clear boolean DEFAULT false,
    p_driverclass varchar(255) DEFAULT NULL,
    p_isenabledfororg BOOLEAN DEFAULT NULL,
    p_allowmultipleperuser BOOLEAN DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserConnectedAccountTypes" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."UserConnectedAccountType"
    SET
        "Name" = COALESCE(p_name, "Name"),
        "Code" = COALESCE(p_code, "Code"),
        "Category" = COALESCE(p_category, "Category"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "IconClass" = CASE WHEN p_iconclass_clear = true THEN NULL ELSE COALESCE(p_iconclass, "IconClass") END,
        "LogoURL" = CASE WHEN p_logourl_clear = true THEN NULL ELSE COALESCE(p_logourl, "LogoURL") END,
        "AuthFlow" = COALESCE(p_authflow, "AuthFlow"),
        "OAuthConfigJSON" = CASE WHEN p_oauthconfigjson_clear = true THEN NULL ELSE COALESCE(p_oauthconfigjson, "OAuthConfigJSON") END,
        "FieldSchemaJSON" = CASE WHEN p_fieldschemajson_clear = true THEN NULL ELSE COALESCE(p_fieldschemajson, "FieldSchemaJSON") END,
        "OrgAppCredentialID" = CASE WHEN p_orgappcredentialid_clear = true THEN NULL ELSE COALESCE(p_orgappcredentialid, "OrgAppCredentialID") END,
        "DriverClass" = CASE WHEN p_driverclass_clear = true THEN NULL ELSE COALESCE(p_driverclass, "DriverClass") END,
        "IsEnabledForOrg" = COALESCE(p_isenabledfororg, "IsEnabledForOrg"),
        "AllowMultiplePerUser" = COALESCE(p_allowmultipleperuser, "AllowMultiplePerUser"),
        "Status" = COALESCE(p_status, "Status"),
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
    SELECT * FROM "__mj"."vwUserConnectedAccountTypes"
    WHERE "ID" = p_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccountType" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccountType" TO "cdp_Integration";


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the UserConnectedAccountType table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_user_connected_account_type"()
RETURNS TRIGGER AS $$
BEGIN
    NEW."__mj_UpdatedAt" := NOW() AT TIME ZONE 'UTC';
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_user_connected_account_type" ON "__mj"."UserConnectedAccountType";

CREATE TRIGGER "trg_update_user_connected_account_type"
BEFORE UPDATE ON "__mj"."UserConnectedAccountType"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_user_connected_account_type"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Account Types
-- Item: spDeleteUserConnectedAccountType
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR UserConnectedAccountType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteUserConnectedAccountType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteUserConnectedAccountType"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."UserConnectedAccountType"
    WHERE "ID" = p_id;

    GET DIAGNOSTICS v_affected_count = ROW_COUNT;

    IF v_affected_count = 0 THEN
        RETURN QUERY SELECT NULL::UUID AS "ID";
    ELSE
        RETURN QUERY SELECT p_id AS "ID";
    END IF;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccountType" TO "cdp_Developer";
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccountType" TO "cdp_Integration";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Accounts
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
          AND t.relname = 'UserConnectedAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_user_connected_account_user_id"
            ON "__mj"."UserConnectedAccount" ("UserID");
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
          AND t.relname = 'UserConnectedAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_user_connected_account_type_id"
            ON "__mj"."UserConnectedAccount" ("TypeID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Accounts
-- Item: vwUserConnectedAccounts
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: User Connected Accounts
-----               SCHEMA:      __mj
-----               BASE TABLE:  UserConnectedAccount
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwUserConnectedAccounts"
AS
SELECT
    u.*,
    MJUser_UserID."Name" AS "User",
    MJUserConnectedAccountType_TypeID."Name" AS "Type"
FROM
    "__mj"."UserConnectedAccount" AS u
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "u"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."UserConnectedAccountType" AS MJUserConnectedAccountType_TypeID
  ON
    "u"."TypeID" = MJUserConnectedAccountType_TypeID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwUserConnectedAccounts'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwUserConnectedAccounts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwUserConnectedAccounts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwUserConnectedAccounts');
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
        AND tc.relname = 'vwUserConnectedAccounts'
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
                           AND tc.relname = 'vwUserConnectedAccounts'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwUserConnectedAccounts" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwUserConnectedAccounts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwUserConnectedAccounts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwUserConnectedAccounts');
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
GRANT SELECT ON "__mj"."vwUserConnectedAccounts" TO "cdp_Developer";
GRANT SELECT ON "__mj"."vwUserConnectedAccounts" TO "cdp_Integration";
GRANT SELECT ON "__mj"."vwUserConnectedAccounts" TO "cdp_UI";

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Accounts
-- Item: spCreateUserConnectedAccount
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
    p_disconnectedat TIMESTAMPTZ DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_label_clear boolean DEFAULT false,
    p_label varchar(100) DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserConnectedAccounts" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."UserConnectedAccount"
        (
            "ID",
            "UserID",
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
                "DisconnectedAt",
                "TypeID",
                "Label"
        )
    VALUES
        (
            v_new_id,
            p_userid,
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
                CASE WHEN p_disconnectedat_clear = true THEN NULL ELSE COALESCE(p_disconnectedat, NULL) END,
                p_typeid,
                CASE WHEN p_label_clear = true THEN NULL ELSE COALESCE(p_label, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwUserConnectedAccounts"
    WHERE "ID" = v_new_id;
END;
$$ LANGUAGE plpgsql;
GRANT EXECUTE ON FUNCTION "__mj"."spCreateUserConnectedAccount" TO "cdp_UI";


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Accounts
-- Item: spUpdateUserConnectedAccount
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
    p_disconnectedat TIMESTAMPTZ DEFAULT NULL,
    p_typeid UUID DEFAULT NULL,
    p_label_clear boolean DEFAULT false,
    p_label varchar(100) DEFAULT NULL
) RETURNS SETOF "__mj"."vwUserConnectedAccounts" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."UserConnectedAccount"
    SET
        "UserID" = COALESCE(p_userid, "UserID"),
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
        "TypeID" = COALESCE(p_typeid, "TypeID"),
        "Label" = CASE WHEN p_label_clear = true THEN NULL ELSE COALESCE(p_label, "Label") END,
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
GRANT EXECUTE ON FUNCTION "__mj"."spUpdateUserConnectedAccount" TO "cdp_UI";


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



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: User Connected Accounts
-- Item: spDeleteUserConnectedAccount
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
GRANT EXECUTE ON FUNCTION "__mj"."spDeleteUserConnectedAccount" TO "cdp_UI";

-- =============================================================================
-- Post-CodeGen Security Lockdown (follows V202612041000 precedent so fresh DB
-- installs and upgrades have zero unguarded window prior to metadata sync:
-- Connected Account Types Read-Only for UI/Dev/Integration, Owner-Only RLS &
-- Grants for UserConnectedAccountBinding and UserConnectedAccount)
-- =============================================================================

-- 0. Lock down privileges on UserConnectedAccountType:
--    UI, Developer, and Integration are strictly read-only on vwUserConnectedAccountTypes;
--    zero non-System execute/table/write grants (only System + Owner REST route manage types).
REVOKE ALL ON TABLE __mj."UserConnectedAccountType" FROM "cdp_UI", "cdp_Developer", "cdp_Integration", PUBLIC;
REVOKE ALL ON __mj."vwUserConnectedAccountTypes" FROM PUBLIC;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON __mj."vwUserConnectedAccountTypes" FROM "cdp_UI", "cdp_Developer", "cdp_Integration";
GRANT SELECT ON __mj."vwUserConnectedAccountTypes" TO "cdp_UI", "cdp_Developer", "cdp_Integration";
DO $$
DECLARE
    r RECORD;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig, p.proname
        FROM pg_catalog.pg_proc p
        JOIN pg_catalog.pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = '__mj'
          AND p.proname IN (
              'spCreateUserConnectedAccountType',
              'spUpdateUserConnectedAccountType',
              'spDeleteUserConnectedAccountType'
          )
    LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM "cdp_UI", "cdp_Developer", "cdp_Integration", PUBLIC', r.sig);
    END LOOP;
END $$;

-- 1. Lock down DB privileges on owner-only UserConnectedAccountBinding objects
REVOKE ALL ON TABLE __mj."UserConnectedAccountBinding" FROM "cdp_UI", "cdp_Developer", "cdp_Integration", PUBLIC;
REVOKE ALL ON __mj."vwUserConnectedAccountBindings" FROM "cdp_Developer", "cdp_Integration", PUBLIC;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON __mj."vwUserConnectedAccountBindings" FROM "cdp_UI";
GRANT SELECT ON __mj."vwUserConnectedAccountBindings" TO "cdp_UI";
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
              'spCreateUserConnectedAccountBinding',
              'spUpdateUserConnectedAccountBinding',
              'spDeleteUserConnectedAccountBinding'
          )
    LOOP
        EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM "cdp_Developer", "cdp_Integration", PUBLIC', r.sig);
        EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO "cdp_UI"', r.sig);
    END LOOP;
END $$;

-- 2. Re-enforce owner-only DB privileges on regenerated UserConnectedAccount objects
REVOKE ALL ON TABLE __mj."UserConnectedAccount" FROM "cdp_UI", "cdp_Developer", "cdp_Integration", PUBLIC;
REVOKE ALL ON __mj."vwUserConnectedAccounts" FROM "cdp_Developer", "cdp_Integration", PUBLIC;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON __mj."vwUserConnectedAccounts" FROM "cdp_UI";
GRANT SELECT ON __mj."vwUserConnectedAccounts" TO "cdp_UI";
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

-- 3. Entity caching, tracking & API capability flags
UPDATE __mj."Entity"
SET "AllowCaching" = TRUE
WHERE "ID" = 'd549132e-82b8-4062-96f3-50064713610a';

UPDATE __mj."Entity"
SET "AllowCaching" = FALSE,
    "TrustServerCacheCompletely" = FALSE,
    "TrackRecordChanges" = FALSE
WHERE "ID" = '4c1492b5-6101-4041-bac1-91b0adb5e622';

-- Enable AllowCreateAPI/AllowUpdateAPI/AllowDeleteAPI on MJ: User Connected Account Tokens
-- so System-privileged BaseEntity.Save()/Delete() calls pass DatabaseProviderBase API-flag gates,
-- while keeping AllowAllRowsAPI/AllowUserSearchAPI/AllowCaching/TrackRecordChanges=FALSE, zero
-- non-System EntityPermission/DB grants, strict-deny Native DB RLS, and strict System-only
-- MJUserConnectedAccountTokenEntityServer + PreRunView read/write guards.
UPDATE __mj."Entity"
SET "IncludeInAPI" = TRUE,
    "AllowAllRowsAPI" = FALSE,
    "AllowCreateAPI" = TRUE,
    "AllowUpdateAPI" = TRUE,
    "AllowDeleteAPI" = TRUE,
    "AllowUserSearchAPI" = FALSE,
    "AllowCaching" = FALSE,
    "TrustServerCacheCompletely" = FALSE,
    "TrackRecordChanges" = FALSE
WHERE "ID" = '8ef0dde3-1b26-4be7-8b63-8819f5df9fad';

REVOKE ALL ON TABLE __mj."UserConnectedAccountToken" FROM "cdp_UI", "cdp_Developer", "cdp_Integration", PUBLIC;
REVOKE ALL ON __mj."vwUserConnectedAccountTokens" FROM "cdp_UI", "cdp_Developer", "cdp_Integration", PUBLIC;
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

-- 4. Seed owner-only RLS filter for MJ: User Connected Account Bindings
INSERT INTO __mj."RowLevelSecurityFilter" ("ID", "Name", "Description", "FilterText", "PlatformVariants")
SELECT
    'dc53835a-6798-4d76-9bcb-1b16b393f49e',
    'UI: User Connected Account Bindings - Owner Rows',
    'Restricts UserConnectedAccountBinding rows strictly to the owning user.',
    '[UserID] = ''{{UserID}}''',
    '{"FilterText":{"postgresql":"\"UserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"generator","sourceDialect":"sqlserver","verified":true}}'
WHERE NOT EXISTS (
    SELECT 1 FROM __mj."RowLevelSecurityFilter"
    WHERE "ID" = 'dc53835a-6798-4d76-9bcb-1b16b393f49e' OR "Name" = 'UI: User Connected Account Bindings - Owner Rows'
);

-- 5. EntityPermission lockdown for MJ: User Connected Account Types & Bindings
UPDATE __mj."EntityPermission" ep
SET "CanRead" = TRUE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE
FROM __mj."Role" r
WHERE ep."RoleID" = r."ID"
  AND ep."EntityID" = 'd549132e-82b8-4062-96f3-50064713610a'
  AND r."Name" = 'UI';

UPDATE __mj."EntityPermission" ep
SET "CanRead" = TRUE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE
FROM __mj."Role" r
WHERE ep."RoleID" = r."ID"
  AND ep."EntityID" = 'd549132e-82b8-4062-96f3-50064713610a'
  AND r."Name" = 'Developer';

UPDATE __mj."EntityPermission" ep
SET "CanRead" = TRUE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE
FROM __mj."Role" r
WHERE ep."RoleID" = r."ID"
  AND ep."EntityID" = 'd549132e-82b8-4062-96f3-50064713610a'
  AND r."Name" = 'Integration';

UPDATE __mj."EntityPermission" ep
SET "CanRead" = FALSE, "CanCreate" = FALSE, "CanUpdate" = FALSE, "CanDelete" = FALSE
FROM __mj."Role" r
WHERE ep."RoleID" = r."ID"
  AND ep."EntityID" = '4c1492b5-6101-4041-bac1-91b0adb5e622'
  AND r."Name" IN ('Developer', 'Integration');

UPDATE __mj."EntityPermission" ep
SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = TRUE,
    "ReadRLSFilterID" = 'dc53835a-6798-4d76-9bcb-1b16b393f49e',
    "CreateRLSFilterID" = 'dc53835a-6798-4d76-9bcb-1b16b393f49e',
    "UpdateRLSFilterID" = 'dc53835a-6798-4d76-9bcb-1b16b393f49e',
    "DeleteRLSFilterID" = 'dc53835a-6798-4d76-9bcb-1b16b393f49e'
FROM __mj."Role" r
WHERE ep."RoleID" = r."ID"
  AND ep."EntityID" = '4c1492b5-6101-4041-bac1-91b0adb5e622'
  AND r."Name" = 'UI';

INSERT INTO __mj."EntityPermission" ("ID", "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete")
SELECT '734599ee-8323-4564-ae32-7af2e3ad1074', 'd549132e-82b8-4062-96f3-50064713610a', r."ID", 'Allow', TRUE, TRUE, TRUE, TRUE
FROM __mj."Role" r
WHERE r."Name" = 'System'
  AND NOT EXISTS (
      SELECT 1 FROM __mj."EntityPermission" ep
      WHERE ep."EntityID" = 'd549132e-82b8-4062-96f3-50064713610a' AND ep."RoleID" = r."ID" AND ep."Type" = 'Allow'
  );

INSERT INTO __mj."EntityPermission" ("ID", "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete")
SELECT '0b440393-3ade-4bb3-be78-dc231eac17f0', '4c1492b5-6101-4041-bac1-91b0adb5e622', r."ID", 'Allow', TRUE, TRUE, TRUE, TRUE
FROM __mj."Role" r
WHERE r."Name" = 'System'
  AND NOT EXISTS (
      SELECT 1 FROM __mj."EntityPermission" ep
      WHERE ep."EntityID" = '4c1492b5-6101-4041-bac1-91b0adb5e622' AND ep."RoleID" = r."ID" AND ep."Type" = 'Allow'
  );
