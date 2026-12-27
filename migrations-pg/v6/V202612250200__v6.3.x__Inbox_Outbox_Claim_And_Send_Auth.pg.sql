-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612250200__v6.3.x__Inbox_Outbox_Claim_And_Send_Auth.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

ALTER TABLE __mj."InboxMessage"
DROP CONSTRAINT "CK_InboxMessage_OutboxState" /* ============================================================================= */ /* MemberJunction Unified Inbox v3 — Atomic Outbox Claim & Draft Send Auth */ /* ============================================================================= */ /* Additive schema updates for InboxMessage: */ /*   1. Extend CK_InboxMessage_OutboxState with 'Sending' and 'Failed' so */ /*      multi-instance dispatchers can atomically claim rows and record */ /*      terminal/non-retriable dispatch failures without infinite retries. */ /*   2. Add OutboxClaimedAt, OutboxError, and SendAuthorizedByUserID columns */ /*      (preserving InitiatedByAgentRunID for authoring audit while tracking */ /*      who authorized sending separately). */ /* ============================================================================= */;

ALTER TABLE __mj."InboxMessage"
  ADD CONSTRAINT "CK_InboxMessage_OutboxState" CHECK ("OutboxState" IN (
    'None',
    'Queued Undo',
    'Sending',
    'Sent',
    'Failed',
    'Cancelled',
    'Pending Approval'
  ));

ALTER TABLE __mj."InboxMessage"
  ADD COLUMN "OutboxClaimedAt" TIMESTAMPTZ NULL,
  ADD COLUMN "OutboxError" TEXT NULL,
  ADD COLUMN "SendAuthorizedByUserID" UUID NULL;

ALTER TABLE __mj."InboxMessage"
  ADD CONSTRAINT "FK_InboxMessage_SendAuthorizedByUser" FOREIGN KEY ("SendAuthorizedByUserID") REFERENCES __mj."User" (
    "ID"
  );

COMMENT ON COLUMN __mj."InboxMessage"."OutboxClaimedAt" IS 'Timestamp when an InboxOutboxDispatcher worker atomically claimed this message into Sending state.';

COMMENT ON COLUMN __mj."InboxMessage"."OutboxError" IS 'Last dispatch failure or ambiguous post-dispatch persistence error recorded by the outbox dispatcher.';

COMMENT ON COLUMN __mj."InboxMessage"."SendAuthorizedByUserID" IS 'User who explicitly authorized sending this message (distinct from InitiatedByAgentRunID when a human sends an agent-authored draft).';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9bbd2a33-b831-4f37-aa1f-acdb5f9e10ce' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'OutboxClaimedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9bbd2a33-b831-4f37-aa1f-acdb5f9e10ce', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'OutboxClaimedAt', 'Outbox Claimed At', 'Timestamp when an InboxOutboxDispatcher worker atomically claimed this message into Sending state.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0c95f1fe-9578-43d7-bdb4-fb80c6d647db' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'OutboxError')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0c95f1fe-9578-43d7-bdb4-fb80c6d647db', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'OutboxError', 'Outbox Error', 'Last dispatch failure or ambiguous post-dispatch persistence error recorded by the outbox dispatcher.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bd052644-657e-41d7-ba72-9c0e65432b48' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'SendAuthorizedByUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bd052644-657e-41d7-ba72-9c0e65432b48', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'SendAuthorizedByUserID', 'Send Authorized By User ID', 'User who explicitly authorized sending this message (distinct from InitiatedByAgentRunID when a human sends an agent-authored draft).', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync 6 entity field value row(s) for entity field ID AE136949-A22A-470E-92F5-1F2DBD048417 */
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
    '7ef68cef-98be-4849-8b2b-f988286610f1',
    'AE136949-A22A-470E-92F5-1F2DBD048417',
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
    '9f9fe163-95b2-4612-af41-7feef38f697c',
    'AE136949-A22A-470E-92F5-1F2DBD048417',
    6,
    'Sending',
    'Sending',
    'Check',
    NOW(),
    NOW()
  );
UPDATE __mj."EntityFieldValue" SET "Sequence" = 3
WHERE
  "ID" = '2DC2922A-9AFE-43C5-AE1D-CC001FD830E6';
UPDATE __mj."EntityFieldValue" SET "Sequence" = 4
WHERE
  "ID" = 'E7DFA35B-5D0F-4891-9664-114221B727BF';
UPDATE __mj."EntityFieldValue" SET "Sequence" = 5
WHERE
  "ID" = '3D401D01-0D40-4579-B6C9-4DB9C7304606';
UPDATE __mj."EntityFieldValue" SET "Sequence" = 7
WHERE
  "ID" = '00E74E20-8F78-4D74-A74C-0D94BF18347E';
/* Create Entity Relationship: MJ: Users -> MJ: Inbox Messages (One To Many via SendAuthorizedByUserID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '99528cc8-60ac-4737-b338-7ede7669383c' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "RelatedEntityJoinField" = 'SendAuthorizedByUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('99528cc8-60ac-4737-b338-7ede7669383c', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '70907986-0493-4DF3-BB58-F475214FABE3', 'SendAuthorizedByUserID', 'One To Many', TRUE, TRUE, 190, NOW(), NOW());
  END IF;
END $$;


DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '47a40108-cf68-48fe-a485-7c9b62450236' OR ("EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3' AND "Name" = 'SendAuthorizedByUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('47a40108-cf68-48fe-a485-7c9b62450236', '70907986-0493-4DF3-BB58-F475214FABE3' /* Entity: MJ: Inbox Messages */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'), 'SendAuthorizedByUser', 'Send Authorized By User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- Ported from SQL Server EXECUTE [__mj].[spUpdateEntityFieldRelatedEntityNameFieldMap]
UPDATE __mj."EntityField"
   SET "RelatedEntityNameFieldMap" = 'SendAuthorizedByUser',
       "__mj_UpdatedAt" = NOW()
 WHERE "EntityID" = '70907986-0493-4DF3-BB58-F475214FABE3'
   AND "Name" = 'SendAuthorizedByUserID';

-- Updated native PG view & CRUD functions for OutboxClaimedAt, OutboxError, SendAuthorizedByUserID
DROP FUNCTION IF EXISTS __mj."spCreateInboxMessage"(p_id uuid, p_threadid uuid, p_accountid uuid, p_owneruserid uuid, p_providermessageid character varying, p_direction character varying, p_messagekind character varying, p_authoredby character varying, p_sourcechannelkind character varying, p_sendername_clear boolean, p_sendername character varying, p_senderaddress_clear boolean, p_senderaddress character varying, p_recipientsjson_clear boolean, p_recipientsjson text, p_subject_clear boolean, p_subject character varying, p_bodyplaintext_clear boolean, p_bodyplaintext text, p_bodyhtml_clear boolean, p_bodyhtml text, p_canonicaldigest_clear boolean, p_canonicaldigest character varying, p_attachmentsjson_clear boolean, p_attachmentsjson text, p_sentat_clear boolean, p_sentat timestamp with time zone, p_receivedat_clear boolean, p_receivedat timestamp with time zone, p_isread boolean, p_isdraft boolean, p_outboxstate character varying, p_outboxsendsat_clear boolean, p_outboxsendsat timestamp with time zone, p_audiencehash_clear boolean, p_audiencehash character varying, p_externalacknowledged boolean, p_initiatedbyagentrunid_clear boolean, p_initiatedbyagentrunid uuid, p_actionexecutionlogid_clear boolean, p_actionexecutionlogid uuid, p_approvalrequestid_clear boolean, p_approvalrequestid uuid, p_governancedecisionjson_clear boolean, p_governancedecisionjson text, p_metadatajson_clear boolean, p_metadatajson text);
DROP FUNCTION IF EXISTS __mj."spUpdateInboxMessage"(p_id uuid, p_threadid uuid, p_accountid uuid, p_owneruserid uuid, p_providermessageid character varying, p_direction character varying, p_messagekind character varying, p_authoredby character varying, p_sourcechannelkind character varying, p_sendername_clear boolean, p_sendername character varying, p_senderaddress_clear boolean, p_senderaddress character varying, p_recipientsjson_clear boolean, p_recipientsjson text, p_subject_clear boolean, p_subject character varying, p_bodyplaintext_clear boolean, p_bodyplaintext text, p_bodyhtml_clear boolean, p_bodyhtml text, p_canonicaldigest_clear boolean, p_canonicaldigest character varying, p_attachmentsjson_clear boolean, p_attachmentsjson text, p_sentat_clear boolean, p_sentat timestamp with time zone, p_receivedat_clear boolean, p_receivedat timestamp with time zone, p_isread boolean, p_isdraft boolean, p_outboxstate character varying, p_outboxsendsat_clear boolean, p_outboxsendsat timestamp with time zone, p_audiencehash_clear boolean, p_audiencehash character varying, p_externalacknowledged boolean, p_initiatedbyagentrunid_clear boolean, p_initiatedbyagentrunid uuid, p_actionexecutionlogid_clear boolean, p_actionexecutionlogid uuid, p_approvalrequestid_clear boolean, p_approvalrequestid uuid, p_governancedecisionjson_clear boolean, p_governancedecisionjson text, p_metadatajson_clear boolean, p_metadatajson text);
CREATE OR REPLACE VIEW __mj."vwInboxMessages" AS
SELECT i."ID",
    i."ThreadID",
    i."AccountID",
    i."OwnerUserID",
    i."ProviderMessageID",
    i."Direction",
    i."MessageKind",
    i."AuthoredBy",
    i."SourceChannelKind",
    i."SenderName",
    i."SenderAddress",
    i."RecipientsJSON",
    i."Subject",
    i."BodyPlainText",
    i."BodyHTML",
    i."CanonicalDigest",
    i."AttachmentsJSON",
    i."SentAt",
    i."ReceivedAt",
    i."IsRead",
    i."IsDraft",
    i."OutboxState",
    i."OutboxSendsAt",
    i."AudienceHash",
    i."ExternalAcknowledged",
    i."InitiatedByAgentRunID",
    i."ActionExecutionLogID",
    i."ApprovalRequestID",
    i."GovernanceDecisionJSON",
    i."MetadataJSON",
    i."__mj_CreatedAt",
    i."__mj_UpdatedAt",
    mjuser_owneruserid."Name" AS "OwnerUser",
    mjaiagentrun_initiatedbyagentrunid."RunName" AS "InitiatedByAgentRun",
    mjactionexecutionlog_actionexecutionlogid."Action" AS "ActionExecutionLog",
    i."OutboxClaimedAt",
    i."OutboxError",
    i."SendAuthorizedByUserID",
    u_auth."Name" AS "SendAuthorizedByUser"
   FROM __mj."InboxMessage" i
     LEFT JOIN __mj."User" mjuser_owneruserid ON i."OwnerUserID" = mjuser_owneruserid."ID"
     LEFT JOIN __mj."AIAgentRun" mjaiagentrun_initiatedbyagentrunid ON i."InitiatedByAgentRunID" = mjaiagentrun_initiatedbyagentrunid."ID"
     LEFT JOIN __mj."vwActionExecutionLogs" mjactionexecutionlog_actionexecutionlogid ON i."ActionExecutionLogID" = mjactionexecutionlog_actionexecutionlogid."ID"
  LEFT JOIN __mj."User" u_auth ON i."SendAuthorizedByUserID" = u_auth."ID";

CREATE OR REPLACE FUNCTION __mj."spCreateInboxMessage"(p_id uuid DEFAULT NULL::uuid, p_threadid uuid DEFAULT NULL::uuid, p_accountid uuid DEFAULT NULL::uuid, p_owneruserid uuid DEFAULT NULL::uuid, p_providermessageid character varying DEFAULT NULL::character varying, p_direction character varying DEFAULT NULL::character varying, p_messagekind character varying DEFAULT NULL::character varying, p_authoredby character varying DEFAULT NULL::character varying, p_sourcechannelkind character varying DEFAULT NULL::character varying, p_sendername_clear boolean DEFAULT false, p_sendername character varying DEFAULT NULL::character varying, p_senderaddress_clear boolean DEFAULT false, p_senderaddress character varying DEFAULT NULL::character varying, p_recipientsjson_clear boolean DEFAULT false, p_recipientsjson text DEFAULT NULL::text, p_subject_clear boolean DEFAULT false, p_subject character varying DEFAULT NULL::character varying, p_bodyplaintext_clear boolean DEFAULT false, p_bodyplaintext text DEFAULT NULL::text, p_bodyhtml_clear boolean DEFAULT false, p_bodyhtml text DEFAULT NULL::text, p_canonicaldigest_clear boolean DEFAULT false, p_canonicaldigest character varying DEFAULT NULL::character varying, p_attachmentsjson_clear boolean DEFAULT false, p_attachmentsjson text DEFAULT NULL::text, p_sentat_clear boolean DEFAULT false, p_sentat timestamp with time zone DEFAULT NULL::timestamp with time zone, p_receivedat_clear boolean DEFAULT false, p_receivedat timestamp with time zone DEFAULT NULL::timestamp with time zone, p_isread boolean DEFAULT NULL::boolean, p_isdraft boolean DEFAULT NULL::boolean, p_outboxstate character varying DEFAULT NULL::character varying, p_outboxsendsat_clear boolean DEFAULT false, p_outboxsendsat timestamp with time zone DEFAULT NULL::timestamp with time zone, p_outboxclaimedat timestamp with time zone DEFAULT NULL::timestamp with time zone, p_outboxerror text DEFAULT NULL::text, p_sendauthorizedbyuserid uuid DEFAULT NULL::uuid, p_audiencehash_clear boolean DEFAULT false, p_audiencehash character varying DEFAULT NULL::character varying, p_externalacknowledged boolean DEFAULT NULL::boolean, p_initiatedbyagentrunid_clear boolean DEFAULT false, p_initiatedbyagentrunid uuid DEFAULT NULL::uuid, p_actionexecutionlogid_clear boolean DEFAULT false, p_actionexecutionlogid uuid DEFAULT NULL::uuid, p_approvalrequestid_clear boolean DEFAULT false, p_approvalrequestid uuid DEFAULT NULL::uuid, p_governancedecisionjson_clear boolean DEFAULT false, p_governancedecisionjson text DEFAULT NULL::text, p_metadatajson_clear boolean DEFAULT false, p_metadatajson text DEFAULT NULL::text)
 RETURNS SETOF __mj."vwInboxMessages"
 LANGUAGE plpgsql
AS $function$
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
                "OutboxSendsAt", "OutboxClaimedAt", "OutboxError", "SendAuthorizedByUserID",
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
                CASE WHEN p_outboxsendsat_clear = true THEN NULL ELSE COALESCE(p_outboxsendsat, p_outboxclaimedat, p_outboxerror, p_sendauthorizedbyuserid, NULL) END,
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
$function$;

CREATE OR REPLACE FUNCTION __mj."spUpdateInboxMessage"(p_id uuid, p_threadid uuid DEFAULT NULL::uuid, p_accountid uuid DEFAULT NULL::uuid, p_owneruserid uuid DEFAULT NULL::uuid, p_providermessageid character varying DEFAULT NULL::character varying, p_direction character varying DEFAULT NULL::character varying, p_messagekind character varying DEFAULT NULL::character varying, p_authoredby character varying DEFAULT NULL::character varying, p_sourcechannelkind character varying DEFAULT NULL::character varying, p_sendername_clear boolean DEFAULT false, p_sendername character varying DEFAULT NULL::character varying, p_senderaddress_clear boolean DEFAULT false, p_senderaddress character varying DEFAULT NULL::character varying, p_recipientsjson_clear boolean DEFAULT false, p_recipientsjson text DEFAULT NULL::text, p_subject_clear boolean DEFAULT false, p_subject character varying DEFAULT NULL::character varying, p_bodyplaintext_clear boolean DEFAULT false, p_bodyplaintext text DEFAULT NULL::text, p_bodyhtml_clear boolean DEFAULT false, p_bodyhtml text DEFAULT NULL::text, p_canonicaldigest_clear boolean DEFAULT false, p_canonicaldigest character varying DEFAULT NULL::character varying, p_attachmentsjson_clear boolean DEFAULT false, p_attachmentsjson text DEFAULT NULL::text, p_sentat_clear boolean DEFAULT false, p_sentat timestamp with time zone DEFAULT NULL::timestamp with time zone, p_receivedat_clear boolean DEFAULT false, p_receivedat timestamp with time zone DEFAULT NULL::timestamp with time zone, p_isread boolean DEFAULT NULL::boolean, p_isdraft boolean DEFAULT NULL::boolean, p_outboxstate character varying DEFAULT NULL::character varying, p_outboxsendsat_clear boolean DEFAULT false, p_outboxsendsat timestamp with time zone DEFAULT NULL::timestamp with time zone, p_outboxclaimedat_clear boolean DEFAULT false, p_outboxclaimedat timestamp with time zone DEFAULT NULL::timestamp with time zone, p_outboxerror_clear boolean DEFAULT false, p_outboxerror text DEFAULT NULL::text, p_sendauthorizedbyuserid_clear boolean DEFAULT false, p_sendauthorizedbyuserid uuid DEFAULT NULL::uuid, p_audiencehash_clear boolean DEFAULT false, p_audiencehash character varying DEFAULT NULL::character varying, p_externalacknowledged boolean DEFAULT NULL::boolean, p_initiatedbyagentrunid_clear boolean DEFAULT false, p_initiatedbyagentrunid uuid DEFAULT NULL::uuid, p_actionexecutionlogid_clear boolean DEFAULT false, p_actionexecutionlogid uuid DEFAULT NULL::uuid, p_approvalrequestid_clear boolean DEFAULT false, p_approvalrequestid uuid DEFAULT NULL::uuid, p_governancedecisionjson_clear boolean DEFAULT false, p_governancedecisionjson text DEFAULT NULL::text, p_metadatajson_clear boolean DEFAULT false, p_metadatajson text DEFAULT NULL::text)
 RETURNS SETOF __mj."vwInboxMessages"
 LANGUAGE plpgsql
AS $function$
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
        "OutboxClaimedAt" = CASE WHEN p_outboxclaimedat_clear = true THEN NULL ELSE COALESCE(p_outboxclaimedat, "OutboxClaimedAt") END,
        "OutboxError" = CASE WHEN p_outboxerror_clear = true THEN NULL ELSE COALESCE(p_outboxerror, "OutboxError") END,
        "SendAuthorizedByUserID" = CASE WHEN p_sendauthorizedbyuserid_clear = true THEN NULL ELSE COALESCE(p_sendauthorizedbyuserid, "SendAuthorizedByUserID") END,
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
$function$;
