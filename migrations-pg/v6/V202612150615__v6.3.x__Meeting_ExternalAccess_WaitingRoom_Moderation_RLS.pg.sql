-- @mj-pg-provenance: split-bake v1 source=V202612150615__v6.3.x__Meeting_ExternalAccess_WaitingRoom_Moderation_RLS.sql source-sha256=f360a97fb1225f3e8dfb09e2e4fda7b3d060c92b2fa389f371e1a93ab45e2177 mode=needs-hand-rebaked
-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612150615__v6.3.x__Meeting_ExternalAccess_WaitingRoom_Moderation_RLS.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

ALTER TABLE __mj."Meeting"
  ADD COLUMN "JoinCode" VARCHAR(16) NULL,
  ADD COLUMN "AccessPolicy" VARCHAR(30) NOT NULL DEFAULT 'AuthenticatedOnly',
  ADD COLUMN "WaitingRoomEnabled" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "PasscodeHash" VARCHAR(255) NULL,
  ADD COLUMN "ScreenSharePolicy" VARCHAR(20) NOT NULL DEFAULT 'Everyone',
  ADD COLUMN "LockState" VARCHAR(20) NOT NULL DEFAULT 'Unlocked',
  ADD COLUMN "SourceEntityID" UUID NULL,
  ADD COLUMN "SourceRecordID" VARCHAR(500) NULL
 /*
 * Migration: External Meeting Access, Waiting Room, Moderation, Provenance & RLS Hardening
 *
 * Adds external-access policies, 10-char collision-safe JoinCodes, scrypt PasscodeHash,
 * ScreenSharePolicy, LockState, and polymorphic provenance (SourceEntityID/SourceRecordID)
 * on Meeting; adds moderation fields (CanShareScreen, PromotedToCoHostAt, BannedAt) and
 * 'Guest' Role on MeetingParticipant; introduces MeetingWaitingRoomEntry for fail-closed
 * pre-JWT waiting room gating and lobby chat; and pairs with declarative RLS filters
 * closing the V202610032200 permission gap across Meeting, MeetingParticipant, and
 * MeetingWaitingRoomEntry.
 */ /* ============================================================================= */ /* 1. Extend Meeting with external access, moderation policies, and provenance */ /* ============================================================================= */;

ALTER TABLE __mj."Meeting"
  ADD CONSTRAINT "CK_Meeting_AccessPolicy" CHECK ("AccessPolicy" IN ('AuthenticatedOnly', 'InvitedOnly', 'Passcode', 'MagicLink', 'Open')),
  ADD CONSTRAINT "CK_Meeting_ScreenSharePolicy" CHECK ("ScreenSharePolicy" IN ('Everyone', 'HostOnly', 'Disabled')),
  ADD CONSTRAINT "CK_Meeting_LockState" CHECK ("LockState" IN ('Unlocked', 'Locked')),
  ADD CONSTRAINT "CK_Meeting_JoinCode_Length" CHECK ("JoinCode" IS NULL OR LENGTH(CAST("JoinCode" AS TEXT)) >= 6),
  ADD CONSTRAINT "FK_Meeting_SourceEntityID" FOREIGN KEY ("SourceEntityID") REFERENCES __mj."Entity" (
    "ID"
  );

CREATE UNIQUE INDEX "UQ_Meeting_JoinCode" ON __mj."Meeting"("JoinCode") NULLS NOT DISTINCT
WHERE
  NOT "JoinCode" IS NULL;

CREATE INDEX "IX_Meeting_SourceEntity_SourceRecord" ON __mj."Meeting"("SourceEntityID", "SourceRecordID")
WHERE
  NOT "SourceEntityID" IS NULL AND NOT "SourceRecordID" IS NULL;

ALTER TABLE __mj."MeetingParticipant"
  ADD COLUMN "CanShareScreen" BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN "PromotedToCoHostAt" TIMESTAMPTZ NULL,
  ADD COLUMN "BannedAt" TIMESTAMPTZ NULL
 /* ============================================================================= */ /* 2. Extend MeetingParticipant for Guest role, screen-share permission & bans */ /* ============================================================================= */;

ALTER TABLE __mj."MeetingParticipant"
DROP CONSTRAINT "CK_MeetingParticipant_Role";

ALTER TABLE __mj."MeetingParticipant"
  ADD CONSTRAINT "CK_MeetingParticipant_Role" CHECK ("Role" IN ('Host', 'CoHost', 'Attendee', 'Agent', 'Guest'));

ALTER TABLE __mj."MeetingParticipant"
DROP CONSTRAINT "CK_MeetingParticipant_ExactlyOneKind";

ALTER TABLE __mj."MeetingParticipant"
  ADD CONSTRAINT "CK_MeetingParticipant_ExactlyOneKind" CHECK ((
    CASE WHEN NOT "UserID" IS NULL THEN 1 ELSE 0 END
  ) + (
    CASE WHEN NOT "AgentID" IS NULL THEN 1 ELSE 0 END
  ) + (
    CASE
      WHEN NOT "ExternalName" IS NULL
      OR NOT "ExternalEmail" IS NULL
      OR NOT "ExternalPhone" IS NULL
      THEN 1
      ELSE 0
    END
  ) = 1);

/* ============================================================================= */ /* 3. Create MeetingWaitingRoomEntry for pre-JWT external & gated admission */ /* ============================================================================= */
CREATE TABLE __mj."MeetingWaitingRoomEntry" (
  "ID" UUID NOT NULL CONSTRAINT "PK_MeetingWaitingRoomEntry" PRIMARY KEY DEFAULT GEN_RANDOM_UUID(),
  "MeetingID" UUID NOT NULL,
  "MeetingParticipantID" UUID NULL,
  "GuestDisplayName" VARCHAR(200) NOT NULL,
  "GuestEmail" VARCHAR(320) NULL,
  "SessionNonceHash" VARCHAR(128) NOT NULL,
  "Status" VARCHAR(20) NOT NULL DEFAULT 'Waiting',
  "LobbyMessagesJSON" TEXT NULL,
  "RequestedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "DecidedAt" TIMESTAMPTZ NULL,
  "DecidedByUserID" UUID NULL,
  "DecisionNote" VARCHAR(500) NULL,
  "__mj_CreatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "__mj_UpdatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "FK_MeetingWaitingRoomEntry_MeetingID" FOREIGN KEY ("MeetingID") REFERENCES __mj."Meeting" (
    "ID"
  ) ON DELETE CASCADE,
  CONSTRAINT "FK_MeetingWaitingRoomEntry_MeetingParticipantID" FOREIGN KEY ("MeetingParticipantID") REFERENCES __mj."MeetingParticipant" (
    "ID"
  ),
  CONSTRAINT "FK_MeetingWaitingRoomEntry_DecidedByUserID" FOREIGN KEY ("DecidedByUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "CK_MeetingWaitingRoomEntry_Status" CHECK ("Status" IN ('Waiting', 'Admitted', 'Denied', 'Left'))
);

CREATE INDEX "IX_MeetingWaitingRoomEntry_MeetingID_Status" ON __mj."MeetingWaitingRoomEntry"("MeetingID", "Status", "RequestedAt");

CREATE INDEX "IX_MeetingWaitingRoomEntry_MeetingParticipantID" ON __mj."MeetingWaitingRoomEntry"("MeetingParticipantID")
WHERE
  NOT "MeetingParticipantID" IS NULL;

/* GENERATED BY MemberJunction CodeGen — DO NOT EDIT BY HAND */ /* SQL generated to create new entity MJ: Meeting Waiting Room Entries */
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
    '282a8d90-f751-4a9b-9713-62fb04d454f9',
    'MJ: Meeting Waiting Room Entries',
    'Meeting Waiting Room Entries',
    'Pre-admission Waiting Room queue entries holding guest metadata, lobby chat, and admission status prior to LiveKit JWT issuance.',
    NULL,
    'MeetingWaitingRoomEntry',
    'vwMeetingWaitingRoomEntries',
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
/* SQL generated to add entity MJ: Meeting Waiting Room Entries to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '282a8d90-f751-4a9b-9713-62fb04d454f9',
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
/* SQL generated to add new permission for entity MJ: Meeting Waiting Room Entries for role UI */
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
  CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS UUID),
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
      "EntityID" = CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Meeting Waiting Room Entries for role Developer */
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
  CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS UUID),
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
      "EntityID" = CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add new permission for entity MJ: Meeting Waiting Room Entries for role Integration */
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
  CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS UUID),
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
      "EntityID" = CAST('282a8d90-f751-4a9b-9713-62fb04d454f9' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );



DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'AB026D2B-4EDD-4232-835E-76BACB2FD3A1' OR ("EntityID" = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND "Name" = 'CanShareScreen')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('AB026D2B-4EDD-4232-835E-76BACB2FD3A1', 'DB511323-5673-45F9-A47F-5A4604FB19B0', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DB511323-5673-45F9-A47F-5A4604FB19B0'), 'CanShareScreen', 'Can Share Screen', 'Whether this participant is permitted to publish screen-share tracks.', 'bit', 1, 1, 0, FALSE, '((1))', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9AAAF63A-EF39-4FAF-8A67-06EEFE5CDA30' OR ("EntityID" = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND "Name" = 'PromotedToCoHostAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('9AAAF63A-EF39-4FAF-8A67-06EEFE5CDA30', 'DB511323-5673-45F9-A47F-5A4604FB19B0', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DB511323-5673-45F9-A47F-5A4604FB19B0'), 'PromotedToCoHostAt', 'Promoted To Co Host At', 'Timestamp when the participant was promoted to CoHost by the meeting Host.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'CF8E349B-6AD8-4048-B4BB-8967CB19918F' OR ("EntityID" = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND "Name" = 'BannedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('CF8E349B-6AD8-4048-B4BB-8967CB19918F', 'DB511323-5673-45F9-A47F-5A4604FB19B0', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'DB511323-5673-45F9-A47F-5A4604FB19B0'), 'BannedAt', 'Banned At', 'Timestamp when the participant was removed and banned from rejoining this meeting.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2CE6B577-4E9F-4F79-ACCF-6A1A8B0EC60D' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('2CE6B577-4E9F-4F79-ACCF-6A1A8B0EC60D', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, '(newsequentialid())', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '16579553-686B-416C-BE68-0C5963DEECFE' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'MeetingID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('16579553-686B-416C-BE68-0C5963DEECFE', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'MeetingID', 'Meeting ID', 'FK to the Meeting this guest is requesting admission to.', 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'D2A67D87-F495-43E3-A91B-5A46E5553C31', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'A5040A20-2708-4E3C-ADA7-3461B818EFD2' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'MeetingParticipantID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('A5040A20-2708-4E3C-ADA7-3461B818EFD2', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'MeetingParticipantID', 'Meeting Participant ID', 'Optional FK to the MeetingParticipant row linked upon admission or denial.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'DB511323-5673-45F9-A47F-5A4604FB19B0', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'F3232748-2155-405B-91D5-F02D32F41FD2' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'GuestDisplayName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('F3232748-2155-405B-91D5-F02D32F41FD2', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'GuestDisplayName', 'Guest Display Name', 'Self-entered or invited display name shown to the Host in the Waiting Room.', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '38906863-6D78-46ED-919E-9A20B17E0C9E' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'GuestEmail')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('38906863-6D78-46ED-919E-9A20B17E0C9E', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'GuestEmail', 'Guest Email', 'Optional email address provided by the guest during waiting room entry.', 'nvarchar', 640, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'C3282067-EAE3-40CF-8D22-1742A739DDA1' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'SessionNonceHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('C3282067-EAE3-40CF-8D22-1742A739DDA1', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'SessionNonceHash', 'Session Nonce Hash', 'SHA-256 hash of the guest session nonce used to bind polling and lobby chat to the requesting browser session.', 'nvarchar', 256, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('61D193B7-8314-4EFF-A158-D5B5CA0BC8E6', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'Status', 'Status', 'Admission state: Waiting, Admitted, Denied, or Left.', 'nvarchar', 40, 0, 0, FALSE, '(N''Waiting'')', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'DD0C5799-7773-47F8-9CE7-5AA4C6397A4F' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'LobbyMessagesJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('DD0C5799-7773-47F8-9CE7-5AA4C6397A4F', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'LobbyMessagesJSON', 'Lobby Messages JSON', 'JSON array of pre-admission lobby messages exchanged between Host and Waiting guest.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'B208F7A9-FA00-4AB0-95B0-6E8824F31B6D' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'RequestedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('B208F7A9-FA00-4AB0-95B0-6E8824F31B6D', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'RequestedAt', 'Requested At', 'UTC timestamp when the guest requested waiting room admission.', 'datetimeoffset', 10, 34, 7, FALSE, '(getutcdate())', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '96D9739D-C687-4DB3-8FD9-61FBB66704FD' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'DecidedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('96D9739D-C687-4DB3-8FD9-61FBB66704FD', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'DecidedAt', 'Decided At', 'UTC timestamp when the Host/CoHost admitted or denied this waiting room entry.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '69482ED0-B3C3-4655-B813-99D9F07CAF11' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'DecidedByUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('69482ED0-B3C3-4655-B813-99D9F07CAF11', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'DecidedByUserID', 'Decided By User ID', 'FK to User who admitted or denied this waiting room entry.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'D4BCE382-D1D6-4A39-8F44-EC21180CC88E' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'DecisionNote')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('D4BCE382-D1D6-4A39-8F44-EC21180CC88E', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'DecisionNote', 'Decision Note', 'Optional host message attached when denying or admitting the waiting room guest.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ED0C6206-A85F-48FF-AA4E-8B1CC64A3D78' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('ED0C6206-A85F-48FF-AA4E-8B1CC64A3D78', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, '(getutcdate())', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'C7E4E5A9-5896-4898-BFFD-3E9DE1C3C6E3' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('C7E4E5A9-5896-4898-BFFD-3E9DE1C3C6E3', '282A8D90-F751-4A9B-9713-62FB04D454F9', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, '(getutcdate())', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'EFBE3905-ACA6-465A-84EB-0078527D790B' OR ("EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "Name" = 'JoinCode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('EFBE3905-ACA6-465A-84EB-0078527D790B', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'JoinCode', 'Join Code', 'Short collision-safe alphanumeric join code used in /meet/:code URLs and passcode-protected guest entry.', 'nvarchar', 32, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'DE440D19-8776-4C64-82C7-B3F0C6978D44' OR ("EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "Name" = 'AccessPolicy')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('DE440D19-8776-4C64-82C7-B3F0C6978D44', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'AccessPolicy', 'Access Policy', 'Access policy governing who can join: AuthenticatedOnly, InvitedOnly, Passcode, MagicLink, or Open.', 'nvarchar', 60, 0, 0, FALSE, '(N''AuthenticatedOnly'')', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '62D79050-99AF-4D62-9377-3F162DB57AAE' OR ("EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "Name" = 'WaitingRoomEnabled')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('62D79050-99AF-4D62-9377-3F162DB57AAE', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'WaitingRoomEnabled', 'Waiting Room Enabled', 'When 1, guests and non-host entrants must wait in MeetingWaitingRoomEntry until explicitly admitted.', 'bit', 1, 1, 0, FALSE, '((0))', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9AAD24D4-D1D9-4F83-A539-96408F9F02FA' OR ("EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "Name" = 'PasscodeHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('9AAD24D4-D1D9-4F83-A539-96408F9F02FA', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'PasscodeHash', 'Passcode Hash', 'Salted scrypt hash of optional meeting passcode. Never returned to GraphQL or client callers.', 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'E3BA9AD8-FD06-4F8D-AACE-4E80E7494415' OR ("EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "Name" = 'ScreenSharePolicy')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('E3BA9AD8-FD06-4F8D-AACE-4E80E7494415', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'ScreenSharePolicy', 'Screen Share Policy', 'Policy governing participant screen sharing: Everyone, HostOnly, or Disabled.', 'nvarchar', 40, 0, 0, FALSE, '(N''Everyone'')', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'FC4B5DBB-45B3-4695-86AC-5167878315B0' OR ("EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "Name" = 'LockState')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('FC4B5DBB-45B3-4695-86AC-5167878315B0', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'LockState', 'Lock State', 'Live room lock state controlled by Host/CoHost: Unlocked or Locked.', 'nvarchar', 40, 0, 0, FALSE, '(N''Unlocked'')', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '88296397-3EA9-4896-B467-10C7AC786A52' OR ("EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "Name" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('88296397-3EA9-4896-B467-10C7AC786A52', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'SourceEntityID', 'Source Entity ID', 'Optional FK to Entity identifying the origin domain entity for polymorphic provenance links.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0787A5BE-70CF-4261-B187-AC7C14B30D9C' OR ("EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "Name" = 'SourceRecordID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt")
    VALUES ('0787A5BE-70CF-4261-B187-AC7C14B30D9C', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'SourceRecordID', 'Source Record ID', 'Optional record primary key within SourceEntityID for polymorphic provenance links.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (1 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    '524c5107-cc0e-4df8-95e7-5ee8a51f4afc',
    'D2A67D87-F495-43E3-A91B-5A46E5553C31',
    'UQ_Meeting_JoinCode',
    'JoinCode',
    '([JoinCode] IS NOT NULL)'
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
  'f2a15a80-b85d-4549-b540-2ccd952af71d',
  '282A8D90-F751-4A9B-9713-62FB04D454F9',
  'IX_MeetingWaitingRoomEntry_MeetingID_Status',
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
      "existing"."EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'
      AND "existing"."Name" = 'IX_MeetingWaitingRoomEntry_MeetingID_Status'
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
  '3138a8c8-4665-461a-aa02-c537414bfd39',
  "ei"."ID",
  '16579553-686B-416C-BE68-0C5963DEECFE',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'
  AND "ei"."Name" = 'IX_MeetingWaitingRoomEntry_MeetingID_Status'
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
  '9079c33b-342a-4bee-bad9-e098713fb9f6',
  "ei"."ID",
  '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'
  AND "ei"."Name" = 'IX_MeetingWaitingRoomEntry_MeetingID_Status'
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
  '6477bd17-c6b7-49cf-ba96-61e6f1897c90',
  "ei"."ID",
  'B208F7A9-FA00-4AB0-95B0-6E8824F31B6D',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'
  AND "ei"."Name" = 'IX_MeetingWaitingRoomEntry_MeetingID_Status'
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
  '33430de8-175e-414d-bc6a-b6a7cd680805',
  '282A8D90-F751-4A9B-9713-62FB04D454F9',
  'IX_MeetingWaitingRoomEntry_MeetingParticipantID',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([MeetingParticipantID] IS NOT NULL)',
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
      "existing"."EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'
      AND "existing"."Name" = 'IX_MeetingWaitingRoomEntry_MeetingParticipantID'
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
  '2788a23b-efdc-4572-bcd4-d2e4fdd80a19',
  "ei"."ID",
  'A5040A20-2708-4E3C-ADA7-3461B818EFD2',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'
  AND "ei"."Name" = 'IX_MeetingWaitingRoomEntry_MeetingParticipantID'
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
  '846a9dfe-2225-4869-81ce-ddc33f2f9818',
  '282A8D90-F751-4A9B-9713-62FB04D454F9',
  'PK_MeetingWaitingRoomEntry',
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
      "existing"."EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'
      AND "existing"."Name" = 'PK_MeetingWaitingRoomEntry'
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
  '8df757a9-af31-4419-9b6f-ec101c53e7c9',
  "ei"."ID",
  '2CE6B577-4E9F-4F79-ACCF-6A1A8B0EC60D',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'
  AND "ei"."Name" = 'PK_MeetingWaitingRoomEntry'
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
  '5470403d-f34b-459e-9bd6-53de5399fa56',
  'D2A67D87-F495-43E3-A91B-5A46E5553C31',
  'IX_Meeting_SourceEntity_SourceRecord',
  'BTree',
  'NONCLUSTERED',
  FALSE,
  FALSE,
  FALSE,
  '([SourceEntityID] IS NOT NULL AND [SourceRecordID] IS NOT NULL)',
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
      "existing"."EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'
      AND "existing"."Name" = 'IX_Meeting_SourceEntity_SourceRecord'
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
  '62c32605-3788-4965-b82a-0fd40a4ae24e',
  "ei"."ID",
  '88296397-3EA9-4896-B467-10C7AC786A52',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'
  AND "ei"."Name" = 'IX_Meeting_SourceEntity_SourceRecord'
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
  '9cd8281f-eff1-486f-b02c-d61e8497a3f5',
  "ei"."ID",
  '0787A5BE-70CF-4261-B187-AC7C14B30D9C',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'
  AND "ei"."Name" = 'IX_Meeting_SourceEntity_SourceRecord'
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
  '58228d02-ccae-482f-bbb0-7a4720a6a35d',
  'D2A67D87-F495-43E3-A91B-5A46E5553C31',
  'UQ_Meeting_JoinCode',
  'BTree',
  'NONCLUSTERED',
  TRUE,
  FALSE,
  FALSE,
  '([JoinCode] IS NOT NULL)',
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
      "existing"."EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'
      AND "existing"."Name" = 'UQ_Meeting_JoinCode'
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
  '9dd51d6a-fa22-49d6-9393-60d4332ba9a4',
  "ei"."ID",
  'EFBE3905-ACA6-465A-84EB-0078527D790B',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'
  AND "ei"."Name" = 'UQ_Meeting_JoinCode'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
/* SQL text to sync 5 entity field value row(s) for entity field ID DE440D19-8776-4C64-82C7-B3F0C6978D44 */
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
    '0e158632-f184-4d95-93a4-d010fed198b6',
    'DE440D19-8776-4C64-82C7-B3F0C6978D44',
    1,
    'AuthenticatedOnly',
    'AuthenticatedOnly',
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
    '4fca1300-cf3a-4398-ac5b-ef9b14d34303',
    'DE440D19-8776-4C64-82C7-B3F0C6978D44',
    2,
    'InvitedOnly',
    'InvitedOnly',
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
    'bc5f7216-f82b-4933-a49c-373626de1fa5',
    'DE440D19-8776-4C64-82C7-B3F0C6978D44',
    3,
    'MagicLink',
    'MagicLink',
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
    'eec22f35-f818-4fce-a20d-76f05797b3d0',
    'DE440D19-8776-4C64-82C7-B3F0C6978D44',
    4,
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
    'a10b7102-2137-4ed3-82e5-af984f3a42c6',
    'DE440D19-8776-4C64-82C7-B3F0C6978D44',
    5,
    'Passcode',
    'Passcode',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID DE440D19-8776-4C64-82C7-B3F0C6978D44 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'DE440D19-8776-4C64-82C7-B3F0C6978D44';
/* SQL text to sync 3 entity field value row(s) for entity field ID E3BA9AD8-FD06-4F8D-AACE-4E80E7494415 */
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
    'cb023348-bc32-4439-a192-a933cc2bba50',
    'E3BA9AD8-FD06-4F8D-AACE-4E80E7494415',
    1,
    'Disabled',
    'Disabled',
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
    '236b6fa8-3967-4e5b-b80c-68907aa8dc80',
    'E3BA9AD8-FD06-4F8D-AACE-4E80E7494415',
    2,
    'Everyone',
    'Everyone',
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
    '098647bd-0f50-433b-8462-54e5e9daf46e',
    'E3BA9AD8-FD06-4F8D-AACE-4E80E7494415',
    3,
    'HostOnly',
    'HostOnly',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID E3BA9AD8-FD06-4F8D-AACE-4E80E7494415 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'E3BA9AD8-FD06-4F8D-AACE-4E80E7494415';
/* SQL text to sync 2 entity field value row(s) for entity field ID FC4B5DBB-45B3-4695-86AC-5167878315B0 */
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
    '76badb79-cac7-4c96-962a-8cd737bf872f',
    'FC4B5DBB-45B3-4695-86AC-5167878315B0',
    1,
    'Locked',
    'Locked',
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
    '5eea0dc5-735a-47ca-ad7a-7e21fc4377b1',
    'FC4B5DBB-45B3-4695-86AC-5167878315B0',
    2,
    'Unlocked',
    'Unlocked',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID FC4B5DBB-45B3-4695-86AC-5167878315B0 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'FC4B5DBB-45B3-4695-86AC-5167878315B0';
/* SQL text to sync 2 entity field value row(s) for entity field ID 1627E4DF-796A-4E73-BA99-FC9FBE9F1981 */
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
    'b26f3fc3-360a-4f48-8ee1-9a88688d9e35',
    '1627E4DF-796A-4E73-BA99-FC9FBE9F1981',
    4,
    'Guest',
    'Guest',
    'Check',
    NOW(),
    NOW()
  );
UPDATE __mj."EntityFieldValue" SET "Sequence" = 5
WHERE
  "ID" = 'CD8F2B13-5CA1-4606-9780-3D440814E6ED';
/* SQL text to sync 4 entity field value row(s) for entity field ID 61D193B7-8314-4EFF-A158-D5B5CA0BC8E6 */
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
    '4ed7b12f-0d81-47aa-8742-1f13200fad05',
    '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6',
    1,
    'Admitted',
    'Admitted',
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
    '35e6f532-7176-4994-a68b-d92362132751',
    '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6',
    2,
    'Denied',
    'Denied',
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
    '1b73e62e-27a7-413b-affb-255592730bd8',
    '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6',
    3,
    'Left',
    'Left',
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
    'bb041d9f-8eeb-4027-ab7d-481a754cc0df',
    '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6',
    4,
    'Waiting',
    'Waiting',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 61D193B7-8314-4EFF-A158-D5B5CA0BC8E6 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '61D193B7-8314-4EFF-A158-D5B5CA0BC8E6';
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
/* Create Entity Relationship: MJ: Meeting Participants -> MJ: Meeting Waiting Room Entries (One To Many via MeetingParticipantID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '2de43a40-c129-42e5-8c21-598fb7e736f1' OR ("EntityID" = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND "RelatedEntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "RelatedEntityJoinField" = 'MeetingParticipantID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2de43a40-c129-42e5-8c21-598fb7e736f1', 'DB511323-5673-45F9-A47F-5A4604FB19B0', '282A8D90-F751-4A9B-9713-62FB04D454F9', 'MeetingParticipantID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '8249c9c1-fca2-4be4-a9a3-8c7822bc362f' OR ("EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "RelatedEntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "RelatedEntityJoinField" = 'MeetingID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8249c9c1-fca2-4be4-a9a3-8c7822bc362f', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', '282A8D90-F751-4A9B-9713-62FB04D454F9', 'MeetingID', 'One To Many', TRUE, TRUE, 3, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '1775ff84-7c59-463e-bf0b-67150769cac7' OR ("EntityID" = 'E0238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "RelatedEntityJoinField" = 'SourceEntityID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1775ff84-7c59-463e-bf0b-67150769cac7', 'E0238F34-2837-EF11-86D4-6045BDEE16E6', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', 'SourceEntityID', 'One To Many', TRUE, TRUE, 126, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '69bab7d0-354d-40f7-90d7-dfd14eb00548' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "RelatedEntityJoinField" = 'DecidedByUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('69bab7d0-354d-40f7-90d7-dfd14eb00548', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '282A8D90-F751-4A9B-9713-62FB04D454F9', 'DecidedByUserID', 'One To Many', TRUE, TRUE, 170, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5bbd1644-cb8a-4aba-9e0f-60b0dc1dccde' OR ("EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND "Name" = 'SourceEntity')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5bbd1644-cb8a-4aba-9e0f-60b0dc1dccde', 'D2A67D87-F495-43E3-A91B-5A46E5553C31' /* Entity: MJ: Meetings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'), 'SourceEntity', 'Source Entity', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b957cfa3-ad2d-4305-b2ee-6bba359d497d' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'Meeting')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b957cfa3-ad2d-4305-b2ee-6bba359d497d', '282A8D90-F751-4A9B-9713-62FB04D454F9' /* Entity: MJ: Meeting Waiting Room Entries */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'Meeting', 'Meeting', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '088f2ccf-37aa-4e78-b070-83202a313737' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'MeetingParticipant')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('088f2ccf-37aa-4e78-b070-83202a313737', '282A8D90-F751-4A9B-9713-62FB04D454F9' /* Entity: MJ: Meeting Waiting Room Entries */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'MeetingParticipant', 'Meeting Participant', NULL, 'nvarchar', 510, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c7c1b8cb-e09c-409c-aa44-5fd0b62dca97' OR ("EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND "Name" = 'DecidedByUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c7c1b8cb-e09c-409c-aa44-5fd0b62dca97', '282A8D90-F751-4A9B-9713-62FB04D454F9' /* Entity: MJ: Meeting Waiting Room Entries */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'), 'DecidedByUser', 'Decided By User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* Ensure RecordAccessModel is LegacyRowFilter for Meeting entities protected by ReadRLSFilterID */
UPDATE __mj."Entity" SET "RecordAccessModel" = 'LegacyRowFilter', "__mj_UpdatedAt" = NOW()
WHERE
  "Name" IN ('MJ: Meetings', 'MJ: Meeting Participants', 'MJ: Meeting Waiting Room Entries')
  AND "RecordAccessModel" <> 'LegacyRowFilter';


COMMENT ON COLUMN __mj."Meeting"."JoinCode" IS 'Short collision-safe alphanumeric join code used in /meet/:code URLs and passcode-protected guest entry.';
COMMENT ON COLUMN __mj."Meeting"."AccessPolicy" IS 'Access policy governing who can join: AuthenticatedOnly, InvitedOnly, Passcode, MagicLink, or Open.';
COMMENT ON COLUMN __mj."Meeting"."WaitingRoomEnabled" IS 'When 1, guests and non-host entrants must wait in MeetingWaitingRoomEntry until explicitly admitted.';
COMMENT ON COLUMN __mj."Meeting"."PasscodeHash" IS 'Salted scrypt hash of optional meeting passcode. Never returned to GraphQL or client callers.';
COMMENT ON COLUMN __mj."Meeting"."ScreenSharePolicy" IS 'Policy governing participant screen sharing: Everyone, HostOnly, or Disabled.';
COMMENT ON COLUMN __mj."Meeting"."LockState" IS 'Live room lock state controlled by Host/CoHost: Unlocked or Locked.';
COMMENT ON COLUMN __mj."Meeting"."SourceEntityID" IS 'Optional FK to Entity identifying the origin domain entity for polymorphic provenance links.';
COMMENT ON COLUMN __mj."Meeting"."SourceRecordID" IS 'Optional record primary key within SourceEntityID for polymorphic provenance links.';
COMMENT ON COLUMN __mj."MeetingParticipant"."CanShareScreen" IS 'Whether this participant is permitted to publish screen-share tracks.';
COMMENT ON COLUMN __mj."MeetingParticipant"."PromotedToCoHostAt" IS 'Timestamp when the participant was promoted to CoHost by the meeting Host.';
COMMENT ON COLUMN __mj."MeetingParticipant"."BannedAt" IS 'Timestamp when the participant was removed and banned from rejoining this meeting.';
COMMENT ON TABLE __mj."MeetingWaitingRoomEntry" IS 'Pre-admission Waiting Room queue entries holding guest metadata, lobby chat, and admission status prior to LiveKit JWT issuance.';
COMMENT ON COLUMN __mj."MeetingWaitingRoomEntry"."MeetingID" IS 'FK to the Meeting this guest is requesting admission to.';
COMMENT ON COLUMN __mj."MeetingWaitingRoomEntry"."MeetingParticipantID" IS 'Optional FK to the MeetingParticipant row linked upon admission or denial.';
COMMENT ON COLUMN __mj."MeetingWaitingRoomEntry"."GuestDisplayName" IS 'Self-entered or invited display name shown to the Host in the Waiting Room.';
COMMENT ON COLUMN __mj."MeetingWaitingRoomEntry"."GuestEmail" IS 'Optional email address provided by the guest during waiting room entry.';
COMMENT ON COLUMN __mj."MeetingWaitingRoomEntry"."SessionNonceHash" IS 'SHA-256 hash of the guest session nonce used to bind polling and lobby chat to the requesting browser session.';
COMMENT ON COLUMN __mj."MeetingWaitingRoomEntry"."Status" IS 'Admission state: Waiting, Admitted, Denied, or Left.';
COMMENT ON COLUMN __mj."MeetingWaitingRoomEntry"."LobbyMessagesJSON" IS 'JSON array of pre-admission lobby messages exchanged between Host and Waiting guest.';
COMMENT ON COLUMN __mj."MeetingWaitingRoomEntry"."RequestedAt" IS 'UTC timestamp when the guest requested waiting room admission.';
COMMENT ON COLUMN __mj."MeetingWaitingRoomEntry"."DecidedAt" IS 'UTC timestamp when the Host/CoHost admitted or denied this waiting room entry.';
COMMENT ON COLUMN __mj."MeetingWaitingRoomEntry"."DecidedByUserID" IS 'FK to User who admitted or denied this waiting room entry.';
COMMENT ON COLUMN __mj."MeetingWaitingRoomEntry"."DecisionNote" IS 'Optional host message attached when denying or admitting the waiting room guest.';

-- Declarative metadata parity (ResourceType, Entity caching, EntityField metadata, RLS filters, EntityPermissions)
INSERT INTO __mj."ResourceType" (
  "ID", "Name", "DisplayName", "Description", "Icon", "EntityID", "CategoryEntityID", "DriverClass", "__mj_CreatedAt", "__mj_UpdatedAt"
) VALUES (
  '4EA358F2-87DC-453D-9CC2-64990F687A89',
  'MJ: Meetings',
  'Meetings',
  'LiveKit-backed meetings supporting external guest invitations via Magic Link scopes',
  'fa-solid fa-video',
  'D2A67D87-F495-43E3-A91B-5A46E5553C31',
  NULL,
  NULL,
  NOW(),
  NOW()
) ON CONFLICT ("ID") DO UPDATE
  SET "DisplayName" = EXCLUDED."DisplayName",
      "Description" = EXCLUDED."Description",
      "Icon" = EXCLUDED."Icon",
      "EntityID" = EXCLUDED."EntityID",
      "__mj_UpdatedAt" = NOW();

UPDATE __mj."Entity"
   SET "AllowCaching" = FALSE,
       "RecordAccessModel" = 'LegacyRowFilter',
       "__mj_UpdatedAt" = NOW()
 WHERE "ID" IN (
   'D2A67D87-F495-43E3-A91B-5A46E5553C31',
   'DB511323-5673-45F9-A47F-5A4604FB19B0',
   '282A8D90-F751-4A9B-9713-62FB04D454F9'
 );

UPDATE __mj."Entity"
   SET "TrackRecordChanges" = FALSE,
       "__mj_UpdatedAt" = NOW()
 WHERE "ID" = '282A8D90-F751-4A9B-9713-62FB04D454F9';

UPDATE __mj."EntityField"
   SET "EntityIDFieldName" = 'SourceEntityID',
       "IsNameField" = FALSE,
       "AutoUpdateIsNameField" = FALSE,
       "__mj_UpdatedAt" = NOW()
 WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'
   AND "Name" = 'SourceRecordID';

UPDATE __mj."EntityField"
   SET "IncludeInGeneratedForm" = FALSE,
       "DefaultInView" = FALSE,
       "IncludeInUserSearchAPI" = FALSE,
       "__mj_UpdatedAt" = NOW()
 WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'
   AND "Name" = 'PasscodeHash';

UPDATE __mj."EntityField"
   SET "IncludeInGeneratedForm" = FALSE,
       "DefaultInView" = FALSE,
       "IncludeInUserSearchAPI" = FALSE,
       "__mj_UpdatedAt" = NOW()
 WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'
   AND "Name" = 'SessionNonceHash';

UPDATE __mj."EntityField"
   SET "JSONType" = 'IMeetingWaitingRoomLobbyMessage',
       "JSONTypeIsArray" = TRUE,
       "JSONTypeDefinition" = $jsontype$export interface IMeetingWaitingRoomLobbyMessage {
  MessageID: string;
  SenderRole: 'Guest' | 'Host' | 'CoHost';
  SenderName: string;
  Body: string;
  SentAt: string;
}$jsontype$,
       "__mj_UpdatedAt" = NOW()
 WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'
   AND "Name" = 'LobbyMessagesJSON';

INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID", "Name", "Description", "FilterText", "PlatformVariants", "EnforcementAnalysis", "EnforcementLayer", "EnforcementAnalyzedAt", "__mj_CreatedAt", "__mj_UpdatedAt"
) VALUES (
  'FF5FD717-C80C-4359-AF39-C8F7DAE8115B',
  'UI: Meetings - Readable Rows',
  'Allows reading MJ: Meetings only when the caller is HostUserID or an unbanned MeetingParticipant.',
  '([HostUserID] = ''{{UserID}}'' OR [ID] IN (SELECT [mp].[MeetingID] FROM [__mj].[MeetingParticipant] [mp] WHERE [mp].[UserID] = ''{{UserID}}'' AND [mp].[BannedAt] IS NULL))',
  '{"FilterText":{"postgresql":"(\"HostUserID\" = ''{{UserID}}'' OR \"ID\" IN (SELECT mp.\"MeetingID\" FROM \"__mj\".\"MeetingParticipant\" mp WHERE mp.\"UserID\" = ''{{UserID}}'' AND mp.\"BannedAt\" IS NULL))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}',
  '{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.273Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"ID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID","ID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt"],"Reason":"Subquery semi-join projected key in RLS predicate"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"ID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID","ID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt"],"Reason":"Subquery semi-join projected key in RLS predicate"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meetings"]}',
  'Native',
  '2026-12-13T18:51:52.273Z'::timestamptz,
  NOW(),
  NOW()
) ON CONFLICT ("ID") DO UPDATE
  SET "Description" = EXCLUDED."Description",
      "FilterText" = EXCLUDED."FilterText",
      "PlatformVariants" = EXCLUDED."PlatformVariants",
      "EnforcementAnalysis" = EXCLUDED."EnforcementAnalysis",
      "EnforcementLayer" = EXCLUDED."EnforcementLayer",
      "EnforcementAnalyzedAt" = EXCLUDED."EnforcementAnalyzedAt",
      "__mj_UpdatedAt" = NOW();

INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID", "Name", "Description", "FilterText", "PlatformVariants", "EnforcementAnalysis", "EnforcementLayer", "EnforcementAnalyzedAt", "__mj_CreatedAt", "__mj_UpdatedAt"
) VALUES (
  'DD8CFCE4-2D7F-483D-9E29-9908EBCF14E7',
  'UI: Meetings - Creatable Rows',
  'Allows creating MJ: Meetings rows only when HostUserID matches the caller.',
  '[HostUserID] = ''{{UserID}}''',
  '{"FilterText":{"postgresql":"\"HostUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}',
  '{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.271Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meetings"]}',
  'Native',
  '2026-12-13T18:51:52.271Z'::timestamptz,
  NOW(),
  NOW()
) ON CONFLICT ("ID") DO UPDATE
  SET "Description" = EXCLUDED."Description",
      "FilterText" = EXCLUDED."FilterText",
      "PlatformVariants" = EXCLUDED."PlatformVariants",
      "EnforcementAnalysis" = EXCLUDED."EnforcementAnalysis",
      "EnforcementLayer" = EXCLUDED."EnforcementLayer",
      "EnforcementAnalyzedAt" = EXCLUDED."EnforcementAnalyzedAt",
      "__mj_UpdatedAt" = NOW();

INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID", "Name", "Description", "FilterText", "PlatformVariants", "EnforcementAnalysis", "EnforcementLayer", "EnforcementAnalyzedAt", "__mj_CreatedAt", "__mj_UpdatedAt"
) VALUES (
  'D488FE0B-84DE-4B7E-A5EE-FB8778C195A0',
  'UI: Meetings - Updatable Rows',
  'Allows updating MJ: Meetings rows only for the meeting HostUserID (Co-Host moderation mutations enforce membership server-side).',
  '[HostUserID] = ''{{UserID}}''',
  '{"FilterText":{"postgresql":"\"HostUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}',
  '{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.274Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meetings"]}',
  'Native',
  '2026-12-13T18:51:52.274Z'::timestamptz,
  NOW(),
  NOW()
) ON CONFLICT ("ID") DO UPDATE
  SET "Description" = EXCLUDED."Description",
      "FilterText" = EXCLUDED."FilterText",
      "PlatformVariants" = EXCLUDED."PlatformVariants",
      "EnforcementAnalysis" = EXCLUDED."EnforcementAnalysis",
      "EnforcementLayer" = EXCLUDED."EnforcementLayer",
      "EnforcementAnalyzedAt" = EXCLUDED."EnforcementAnalyzedAt",
      "__mj_UpdatedAt" = NOW();

INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID", "Name", "Description", "FilterText", "PlatformVariants", "EnforcementAnalysis", "EnforcementLayer", "EnforcementAnalyzedAt", "__mj_CreatedAt", "__mj_UpdatedAt"
) VALUES (
  '8807AA3E-8489-4795-8908-56C2AAF1B9AF',
  'UI: Meetings - Host Deletable Rows',
  'Allows deleting MJ: Meetings rows only for the meeting HostUserID.',
  '[HostUserID] = ''{{UserID}}''',
  '{"FilterText":{"postgresql":"\"HostUserID\" = ''{{UserID}}''"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}',
  '{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.269Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[],"ReferencedColumns":[{"TableOrAlias":null,"Column":"HostUserID","TargetScope":"EntityBaseTable"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["HostUserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Filtered by RLS predicate on ''MJ: Meetings''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meetings"]}',
  'Native',
  '2026-12-13T18:51:52.269Z'::timestamptz,
  NOW(),
  NOW()
) ON CONFLICT ("ID") DO UPDATE
  SET "Description" = EXCLUDED."Description",
      "FilterText" = EXCLUDED."FilterText",
      "PlatformVariants" = EXCLUDED."PlatformVariants",
      "EnforcementAnalysis" = EXCLUDED."EnforcementAnalysis",
      "EnforcementLayer" = EXCLUDED."EnforcementLayer",
      "EnforcementAnalyzedAt" = EXCLUDED."EnforcementAnalyzedAt",
      "__mj_UpdatedAt" = NOW();

INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID", "Name", "Description", "FilterText", "PlatformVariants", "EnforcementAnalysis", "EnforcementLayer", "EnforcementAnalyzedAt", "__mj_CreatedAt", "__mj_UpdatedAt"
) VALUES (
  'C6B09C33-CB4E-41A7-AFFF-350319155847',
  'UI: Meeting Participants - Readable Rows',
  'Allows reading MJ: Meeting Participants only for the caller''s own unbanned row or for the parent Meeting HostUserID.',
  '(([UserID] = ''{{UserID}}'' AND [BannedAt] IS NULL) OR [MeetingID] IN (SELECT [m].[ID] FROM [__mj].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}''))',
  '{"FilterText":{"postgresql":"((\"UserID\" = ''{{UserID}}'' AND \"BannedAt\" IS NULL) OR \"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}''))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}',
  '{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.263Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"UserID","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"BannedAt","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["BannedAt","MeetingID","UserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["UserID","MeetingID","BannedAt"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Participants''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"UserID","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"BannedAt","TargetScope":"EntityBaseTable"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["BannedAt","MeetingID","UserID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["UserID","MeetingID","BannedAt"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Participants''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Participants"]}',
  'Native',
  '2026-12-13T18:51:52.263Z'::timestamptz,
  NOW(),
  NOW()
) ON CONFLICT ("ID") DO UPDATE
  SET "Description" = EXCLUDED."Description",
      "FilterText" = EXCLUDED."FilterText",
      "PlatformVariants" = EXCLUDED."PlatformVariants",
      "EnforcementAnalysis" = EXCLUDED."EnforcementAnalysis",
      "EnforcementLayer" = EXCLUDED."EnforcementLayer",
      "EnforcementAnalyzedAt" = EXCLUDED."EnforcementAnalyzedAt",
      "__mj_UpdatedAt" = NOW();

INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID", "Name", "Description", "FilterText", "PlatformVariants", "EnforcementAnalysis", "EnforcementLayer", "EnforcementAnalyzedAt", "__mj_CreatedAt", "__mj_UpdatedAt"
) VALUES (
  '3771C549-19BE-4DEA-A5B0-FA29137EBEFA',
  'UI: Meeting Participants - Host Writable Rows',
  'Restricts creating, updating, and deleting MJ: Meeting Participants to the parent Meeting HostUserID (Co-Host moderation mutations enforce membership server-side).',
  '[MeetingID] IN (SELECT [m].[ID] FROM [__mj].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}'')',
  '{"FilterText":{"postgresql":"\"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}'')"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}',
  '{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.274Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Participants''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Participants''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Participants"]}',
  'Native',
  '2026-12-13T18:51:52.274Z'::timestamptz,
  NOW(),
  NOW()
) ON CONFLICT ("ID") DO UPDATE
  SET "Description" = EXCLUDED."Description",
      "FilterText" = EXCLUDED."FilterText",
      "PlatformVariants" = EXCLUDED."PlatformVariants",
      "EnforcementAnalysis" = EXCLUDED."EnforcementAnalysis",
      "EnforcementLayer" = EXCLUDED."EnforcementLayer",
      "EnforcementAnalyzedAt" = EXCLUDED."EnforcementAnalyzedAt",
      "__mj_UpdatedAt" = NOW();

INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID", "Name", "Description", "FilterText", "PlatformVariants", "EnforcementAnalysis", "EnforcementLayer", "EnforcementAnalyzedAt", "__mj_CreatedAt", "__mj_UpdatedAt"
) VALUES (
  '71E7A6B9-6E9E-4038-8DBA-C1978693AB8A',
  'UI: Meeting Waiting Room Entries - Readable Rows',
  'Allows reading MJ: Meeting Waiting Room Entries only for the parent Meeting Host/CoHost or the entry''s linked MeetingParticipant user.',
  '([MeetingID] IN (SELECT [m].[ID] FROM [__mj].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}'') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [__mj].[MeetingParticipant] [mp] WHERE [mp].[UserID] = ''{{UserID}}'' AND [mp].[Role] IN (N''Host'', N''CoHost'') AND [mp].[BannedAt] IS NULL) OR [MeetingParticipantID] IN (SELECT [mp2].[ID] FROM [__mj].[MeetingParticipant] [mp2] WHERE [mp2].[UserID] = ''{{UserID}}'' AND [mp2].[BannedAt] IS NULL))',
  '{"FilterText":{"postgresql":"(\"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}'') OR \"MeetingID\" IN (SELECT mp.\"MeetingID\" FROM \"__mj\".\"MeetingParticipant\" mp WHERE mp.\"UserID\" = ''{{UserID}}'' AND mp.\"Role\" IN (''Host'', ''CoHost'') AND mp.\"BannedAt\" IS NULL) OR \"MeetingParticipantID\" IN (SELECT mp2.\"ID\" FROM \"__mj\".\"MeetingParticipant\" mp2 WHERE mp2.\"UserID\" = ''{{UserID}}'' AND mp2.\"BannedAt\" IS NULL))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}',
  '{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.272Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingParticipantID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp2","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp2","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp2","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID","MeetingParticipantID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID","MeetingParticipantID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingParticipantID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp2","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp2","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp2","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID","MeetingParticipantID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID","MeetingParticipantID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Waiting Room Entries"]}',
  'Native',
  '2026-12-13T18:51:52.272Z'::timestamptz,
  NOW(),
  NOW()
) ON CONFLICT ("ID") DO UPDATE
  SET "Description" = EXCLUDED."Description",
      "FilterText" = EXCLUDED."FilterText",
      "PlatformVariants" = EXCLUDED."PlatformVariants",
      "EnforcementAnalysis" = EXCLUDED."EnforcementAnalysis",
      "EnforcementLayer" = EXCLUDED."EnforcementLayer",
      "EnforcementAnalyzedAt" = EXCLUDED."EnforcementAnalyzedAt",
      "__mj_UpdatedAt" = NOW();

INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID", "Name", "Description", "FilterText", "PlatformVariants", "EnforcementAnalysis", "EnforcementLayer", "EnforcementAnalyzedAt", "__mj_CreatedAt", "__mj_UpdatedAt"
) VALUES (
  'AFB4D3D0-F50C-49B2-824A-69444B2EEED9',
  'UI: Meeting Waiting Room Entries - Creatable Rows',
  'Allows creating MJ: Meeting Waiting Room Entries only for parent Meeting Host or an unbanned CoHost (external guests enter via server-side GuestMeetingResolver).',
  '([MeetingID] IN (SELECT [m].[ID] FROM [__mj].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}'') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [__mj].[MeetingParticipant] [mp] WHERE [mp].[UserID] = ''{{UserID}}'' AND [mp].[Role] IN (N''Host'', N''CoHost'') AND [mp].[BannedAt] IS NULL))',
  '{"FilterText":{"postgresql":"(\"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}'') OR \"MeetingID\" IN (SELECT mp.\"MeetingID\" FROM \"__mj\".\"MeetingParticipant\" mp WHERE mp.\"UserID\" = ''{{UserID}}'' AND mp.\"Role\" IN (''Host'', ''CoHost'') AND mp.\"BannedAt\" IS NULL))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}',
  '{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.270Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Waiting Room Entries"]}',
  'Native',
  '2026-12-13T18:51:52.270Z'::timestamptz,
  NOW(),
  NOW()
) ON CONFLICT ("ID") DO UPDATE
  SET "Description" = EXCLUDED."Description",
      "FilterText" = EXCLUDED."FilterText",
      "PlatformVariants" = EXCLUDED."PlatformVariants",
      "EnforcementAnalysis" = EXCLUDED."EnforcementAnalysis",
      "EnforcementLayer" = EXCLUDED."EnforcementLayer",
      "EnforcementAnalyzedAt" = EXCLUDED."EnforcementAnalyzedAt",
      "__mj_UpdatedAt" = NOW();

INSERT INTO __mj."RowLevelSecurityFilter" (
  "ID", "Name", "Description", "FilterText", "PlatformVariants", "EnforcementAnalysis", "EnforcementLayer", "EnforcementAnalyzedAt", "__mj_CreatedAt", "__mj_UpdatedAt"
) VALUES (
  'B2E6EB65-6C8F-40B8-8440-FBEE99D49691',
  'UI: Meeting Waiting Room Entries - Host Writable Rows',
  'Restricts admitting, denying, or deleting MJ: Meeting Waiting Room Entries to the parent Meeting Host or an unbanned CoHost.',
  '([MeetingID] IN (SELECT [m].[ID] FROM [__mj].[Meeting] [m] WHERE [m].[HostUserID] = ''{{UserID}}'') OR [MeetingID] IN (SELECT [mp].[MeetingID] FROM [__mj].[MeetingParticipant] [mp] WHERE [mp].[UserID] = ''{{UserID}}'' AND [mp].[Role] IN (N''Host'', N''CoHost'') AND [mp].[BannedAt] IS NULL))',
  '{"FilterText":{"postgresql":"(\"MeetingID\" IN (SELECT m.\"ID\" FROM \"__mj\".\"Meeting\" m WHERE m.\"HostUserID\" = ''{{UserID}}'') OR \"MeetingID\" IN (SELECT mp.\"MeetingID\" FROM \"__mj\".\"MeetingParticipant\" mp WHERE mp.\"UserID\" = ''{{UserID}}'' AND mp.\"Role\" IN (''Host'', ''CoHost'') AND mp.\"BannedAt\" IS NULL))"},"_meta":{"translatedBy":"manual","sourceDialect":"sqlserver","verified":true}}',
  '{"ClassifierVersion":"1.1.0","AnalyzedAt":"2026-12-13T18:51:52.275Z","Platforms":{"sqlserver":{"Platform":"sqlserver","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false},"postgresql":{"Platform":"postgresql","Layer":"Native","Reasons":[],"ReferencedObjects":[{"Schema":"__mj","Name":"Meeting","Kind":"Table","IsSelfReference":false},{"Schema":"__mj","Name":"MeetingParticipant","Kind":"Table","IsSelfReference":false}],"ReferencedColumns":[{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"m","Column":"ID","TargetScope":"SubqueryObject"},{"TableOrAlias":"m","Column":"HostUserID","TargetScope":"SubqueryObject"},{"TableOrAlias":null,"Column":"MeetingID","TargetScope":"EntityBaseTable"},{"TableOrAlias":"mp","Column":"MeetingID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"UserID","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"Role","TargetScope":"SubqueryObject"},{"TableOrAlias":"mp","Column":"BannedAt","TargetScope":"SubqueryObject"}],"Tokens":["UserID"],"BaseTableColumnsUsed":["MeetingID"],"RequiredParentJoins":[],"RewritableViews":[],"RequiredIndexes":[{"SchemaName":"__mj","TableName":"Meeting","Columns":["HostUserID"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingParticipant","Columns":["MeetingID","UserID","BannedAt","Role"],"Reason":"Subquery semi-join projected key in RLS predicate"},{"SchemaName":"__mj","TableName":"MeetingWaitingRoomEntry","Columns":["MeetingID"],"Reason":"Filtered by RLS predicate on ''MJ: Meeting Waiting Room Entries''"}],"RequiresSelfReferenceHelper":false}},"BoundEntities":["MJ: Meeting Waiting Room Entries"]}',
  'Native',
  '2026-12-13T18:51:52.275Z'::timestamptz,
  NOW(),
  NOW()
) ON CONFLICT ("ID") DO UPDATE
  SET "Description" = EXCLUDED."Description",
      "FilterText" = EXCLUDED."FilterText",
      "PlatformVariants" = EXCLUDED."PlatformVariants",
      "EnforcementAnalysis" = EXCLUDED."EnforcementAnalysis",
      "EnforcementLayer" = EXCLUDED."EnforcementLayer",
      "EnforcementAnalyzedAt" = EXCLUDED."EnforcementAnalyzedAt",
      "__mj_UpdatedAt" = NOW();

UPDATE __mj."EntityPermission"
   SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = TRUE,
       "ReadRLSFilterID" = 'ff5fd717-c80c-4359-af39-c8f7dae8115b',
       "CreateRLSFilterID" = 'dd8cfce4-2d7f-483d-9e29-9908ebcf14e7',
       "UpdateRLSFilterID" = 'd488fe0b-84de-4b7e-a5ee-fb8778c195a0',
       "DeleteRLSFilterID" = '8807aa3e-8489-4795-8908-56c2aaf1b9af',
       "__mj_UpdatedAt" = NOW()
 WHERE "EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31'
   AND "RoleID" IN (SELECT "ID" FROM __mj."Role" WHERE LOWER("Name") IN ('ui', 'developer', 'integration'))
   AND LOWER("Type") = 'allow';

UPDATE __mj."EntityPermission"
   SET "CanRead" = TRUE, "CanCreate" = TRUE, "CanUpdate" = TRUE, "CanDelete" = TRUE,
       "ReadRLSFilterID" = 'c6b09c33-cb4e-41a7-afff-350319155847',
       "CreateRLSFilterID" = '3771c549-19be-4dea-a5b0-fa29137ebefa',
       "UpdateRLSFilterID" = '3771c549-19be-4dea-a5b0-fa29137ebefa',
       "DeleteRLSFilterID" = '3771c549-19be-4dea-a5b0-fa29137ebefa',
       "__mj_UpdatedAt" = NOW()
 WHERE "EntityID" = 'DB511323-5673-45F9-A47F-5A4604FB19B0'
   AND "RoleID" IN (SELECT "ID" FROM __mj."Role" WHERE LOWER("Name") IN ('ui', 'developer', 'integration'))
   AND LOWER("Type") = 'allow';

UPDATE __mj."EntityPermission"
   SET "CanRead" = TRUE, "CanCreate" = FALSE, "CanUpdate" = TRUE, "CanDelete" = TRUE,
       "ReadRLSFilterID" = '71e7a6b9-6e9e-4038-8dba-c1978693ab8a',
       "CreateRLSFilterID" = 'afb4d3d0-f50c-49b2-824a-69444b2eeed9',
       "UpdateRLSFilterID" = 'b2e6eb65-6c8f-40b8-8440-fbee99d49691',
       "DeleteRLSFilterID" = 'b2e6eb65-6c8f-40b8-8440-fbee99d49691',
       "__mj_UpdatedAt" = NOW()
 WHERE "EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9'
   AND "RoleID" IN (SELECT "ID" FROM __mj."Role" WHERE LOWER("Name") IN ('ui', 'developer', 'integration'))
   AND LOWER("Type") = 'allow';

INSERT INTO __mj."EntityPermission" ("ID", "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt")
SELECT 'ef0262a7-c1f0-4e73-837b-090c8cc0d9fe', 'D2A67D87-F495-43E3-A91B-5A46E5553C31', r."ID", 'Allow', TRUE, TRUE, TRUE, TRUE, NOW(), NOW()
  FROM __mj."Role" r WHERE LOWER(r."Name") = 'system'
   AND NOT EXISTS (SELECT 1 FROM __mj."EntityPermission" ep WHERE ep."EntityID" = 'D2A67D87-F495-43E3-A91B-5A46E5553C31' AND ep."RoleID" = r."ID" AND LOWER(ep."Type") = 'allow');

INSERT INTO __mj."EntityPermission" ("ID", "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt")
SELECT 'a32b74fd-fe5a-4ed7-b029-cd13b51b7f2b', 'DB511323-5673-45F9-A47F-5A4604FB19B0', r."ID", 'Allow', TRUE, TRUE, TRUE, TRUE, NOW(), NOW()
  FROM __mj."Role" r WHERE LOWER(r."Name") = 'system'
   AND NOT EXISTS (SELECT 1 FROM __mj."EntityPermission" ep WHERE ep."EntityID" = 'DB511323-5673-45F9-A47F-5A4604FB19B0' AND ep."RoleID" = r."ID" AND LOWER(ep."Type") = 'allow');

INSERT INTO __mj."EntityPermission" ("ID", "EntityID", "RoleID", "Type", "CanRead", "CanCreate", "CanUpdate", "CanDelete", "__mj_CreatedAt", "__mj_UpdatedAt")
SELECT '7a1842e1-49a5-4d91-81a0-21c4b689137a', '282A8D90-F751-4A9B-9713-62FB04D454F9', r."ID", 'Allow', TRUE, TRUE, TRUE, TRUE, NOW(), NOW()
  FROM __mj."Role" r WHERE LOWER(r."Name") = 'system'
   AND NOT EXISTS (SELECT 1 FROM __mj."EntityPermission" ep WHERE ep."EntityID" = '282A8D90-F751-4A9B-9713-62FB04D454F9' AND ep."RoleID" = r."ID" AND LOWER(ep."Type") = 'allow');

/* Enable Field-Level Security on MJ: Meetings and MJ: Meeting Waiting Room Entries and restrict PasscodeHash / SessionNonceHash to System only */
UPDATE __mj."Entity"
   SET "EnableFieldLevelSecurity" = TRUE,
       "__mj_UpdatedAt" = NOW()
 WHERE "Name" IN ('MJ: Meetings', 'MJ: Meeting Waiting Room Entries')
   AND "EnableFieldLevelSecurity" IS DISTINCT FROM TRUE;

INSERT INTO __mj."EntityFieldPermission" ("EntityFieldID", "RoleID", "ReadAccess", "UpdateAccess", "CreateAccess", "__mj_CreatedAt", "__mj_UpdatedAt")
SELECT
    ef."ID",
    ep."RoleID",
    CASE
        WHEN ef."Name" IN ('PasscodeHash', 'SessionNonceHash') AND r."Name" <> 'System' THEN 'No Access'
        WHEN ep."CanRead" = TRUE THEN 'Allow'
        ELSE 'No Access'
    END AS "ReadAccess",
    CASE
        WHEN ef."Name" IN ('PasscodeHash', 'SessionNonceHash') AND r."Name" <> 'System' THEN 'No Access'
        WHEN ep."CanRead" = TRUE AND ep."CanUpdate" = TRUE AND ef."AllowUpdateAPI" = TRUE THEN 'Allow'
        ELSE 'No Access'
    END AS "UpdateAccess",
    CASE
        WHEN ef."Name" IN ('PasscodeHash', 'SessionNonceHash') AND r."Name" <> 'System' THEN 'No Access'
        WHEN ep."CanRead" = TRUE AND ep."CanCreate" = TRUE AND ef."AllowUpdateAPI" = TRUE THEN 'Allow'
        ELSE 'No Access'
    END AS "CreateAccess",
    NOW(),
    NOW()
FROM __mj."Entity" e
INNER JOIN __mj."EntityField" ef ON ef."EntityID" = e."ID"
INNER JOIN __mj."EntityPermission" ep ON ep."EntityID" = e."ID" AND LOWER(ep."Type") = 'allow'
INNER JOIN __mj."Role" r ON r."ID" = ep."RoleID"
WHERE e."Name" IN ('MJ: Meetings', 'MJ: Meeting Waiting Room Entries')
  AND ef."IsPrimaryKey" = FALSE
  AND ef."Name" NOT LIKE '\_\_mj\_%' ESCAPE '\'
ON CONFLICT ("EntityFieldID", "RoleID") DO UPDATE
  SET "ReadAccess" = CASE
          WHEN (SELECT ef2."Name" FROM __mj."EntityField" ef2 WHERE ef2."ID" = EXCLUDED."EntityFieldID") IN ('PasscodeHash', 'SessionNonceHash')
          THEN CASE WHEN (SELECT r2."Name" FROM __mj."Role" r2 WHERE r2."ID" = EXCLUDED."RoleID") = 'System' THEN 'Allow' ELSE 'No Access' END
          ELSE __mj."EntityFieldPermission"."ReadAccess"
      END,
      "UpdateAccess" = CASE
          WHEN (SELECT ef2."Name" FROM __mj."EntityField" ef2 WHERE ef2."ID" = EXCLUDED."EntityFieldID") IN ('PasscodeHash', 'SessionNonceHash')
          THEN CASE WHEN (SELECT r2."Name" FROM __mj."Role" r2 WHERE r2."ID" = EXCLUDED."RoleID") = 'System' THEN 'Allow' ELSE 'No Access' END
          ELSE __mj."EntityFieldPermission"."UpdateAccess"
      END,
      "CreateAccess" = CASE
          WHEN (SELECT ef2."Name" FROM __mj."EntityField" ef2 WHERE ef2."ID" = EXCLUDED."EntityFieldID") IN ('PasscodeHash', 'SessionNonceHash')
          THEN CASE WHEN (SELECT r2."Name" FROM __mj."Role" r2 WHERE r2."ID" = EXCLUDED."RoleID") = 'System' THEN 'Allow' ELSE 'No Access' END
          ELSE __mj."EntityFieldPermission"."CreateAccess"
      END,
      "__mj_UpdatedAt" = NOW();

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Participants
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
          AND t.relname = 'MeetingParticipant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'MeetingID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_participant_meeting_id"
            ON "__mj"."MeetingParticipant" ("MeetingID");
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
          AND t.relname = 'MeetingParticipant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_participant_user_id"
            ON "__mj"."MeetingParticipant" ("UserID");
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
          AND t.relname = 'MeetingParticipant'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AgentID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_participant_agent_id"
            ON "__mj"."MeetingParticipant" ("AgentID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Participants
-- Item: vwMeetingParticipants
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meeting Participants
-----               SCHEMA:      __mj
-----               BASE TABLE:  MeetingParticipant
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwMeetingParticipants"
AS
SELECT
    m.*,
    MJMeeting_MeetingID."Title" AS "Meeting",
    MJUser_UserID."Name" AS "User",
    MJAIAgent_AgentID."Name" AS "Agent"
FROM
    "__mj"."MeetingParticipant" AS m
LEFT OUTER JOIN
    "__mj"."Meeting" AS MJMeeting_MeetingID
  ON
    "m"."MeetingID" = MJMeeting_MeetingID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "m"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."AIAgent" AS MJAIAgent_AgentID
  ON
    "m"."AgentID" = MJAIAgent_AgentID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwMeetingParticipants'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetingParticipants', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetingParticipants'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetingParticipants');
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
        AND tc.relname = 'vwMeetingParticipants'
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
                           AND tc.relname = 'vwMeetingParticipants'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwMeetingParticipants" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetingParticipants', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetingParticipants'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetingParticipants');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwMeetingParticipants" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingParticipants" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingParticipants" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingParticipants" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingParticipants" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingParticipants" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingParticipants" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."MeetingParticipant" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwMeetingParticipants'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingParticipant" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingParticipant" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingParticipant" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Participants
-- Item: spCreateMeetingParticipant
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR MeetingParticipant
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateMeetingParticipant'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateMeetingParticipant"(
    p_id UUID DEFAULT NULL,
    p_meetingid UUID DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_agentid_clear boolean DEFAULT false,
    p_agentid UUID DEFAULT NULL,
    p_externalname_clear boolean DEFAULT false,
    p_externalname varchar(255) DEFAULT NULL,
    p_externalemail_clear boolean DEFAULT false,
    p_externalemail varchar(255) DEFAULT NULL,
    p_externalphone_clear boolean DEFAULT false,
    p_externalphone varchar(20) DEFAULT NULL,
    p_role varchar(20) DEFAULT NULL,
    p_invitestatus varchar(20) DEFAULT NULL,
    p_joinedat_clear boolean DEFAULT false,
    p_joinedat TIMESTAMPTZ DEFAULT NULL,
    p_leftat_clear boolean DEFAULT false,
    p_leftat TIMESTAMPTZ DEFAULT NULL,
    p_cansharescreen BOOLEAN DEFAULT NULL,
    p_promotedtocohostat_clear boolean DEFAULT false,
    p_promotedtocohostat TIMESTAMPTZ DEFAULT NULL,
    p_bannedat_clear boolean DEFAULT false,
    p_bannedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetingParticipants" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."MeetingParticipant"
        (
            "ID",
            "MeetingID",
                "UserID",
                "AgentID",
                "ExternalName",
                "ExternalEmail",
                "ExternalPhone",
                "Role",
                "InviteStatus",
                "JoinedAt",
                "LeftAt",
                "CanShareScreen",
                "PromotedToCoHostAt",
                "BannedAt"
        )
    VALUES
        (
            v_new_id,
            p_meetingid,
                CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, NULL) END,
                CASE WHEN p_agentid_clear = true THEN NULL ELSE COALESCE(p_agentid, NULL) END,
                CASE WHEN p_externalname_clear = true THEN NULL ELSE COALESCE(p_externalname, NULL) END,
                CASE WHEN p_externalemail_clear = true THEN NULL ELSE COALESCE(p_externalemail, NULL) END,
                CASE WHEN p_externalphone_clear = true THEN NULL ELSE COALESCE(p_externalphone, NULL) END,
                COALESCE(p_role, 'Attendee'),
                COALESCE(p_invitestatus, 'Invited'),
                CASE WHEN p_joinedat_clear = true THEN NULL ELSE COALESCE(p_joinedat, NULL) END,
                CASE WHEN p_leftat_clear = true THEN NULL ELSE COALESCE(p_leftat, NULL) END,
                COALESCE(p_cansharescreen, TRUE),
                CASE WHEN p_promotedtocohostat_clear = true THEN NULL ELSE COALESCE(p_promotedtocohostat, NULL) END,
                CASE WHEN p_bannedat_clear = true THEN NULL ELSE COALESCE(p_bannedat, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwMeetingParticipants"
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
          AND p.proname = 'spCreateMeetingParticipant'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."MeetingParticipant" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeetingParticipant" TO "cdp_UI"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."MeetingParticipant" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingParticipant" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeetingParticipant" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."MeetingParticipant" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingParticipant" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeetingParticipant" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."MeetingParticipant" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingParticipant" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Participants
-- Item: spUpdateMeetingParticipant
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR MeetingParticipant
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateMeetingParticipant'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateMeetingParticipant"(
    p_id UUID,
    p_meetingid UUID DEFAULT NULL,
    p_userid_clear boolean DEFAULT false,
    p_userid UUID DEFAULT NULL,
    p_agentid_clear boolean DEFAULT false,
    p_agentid UUID DEFAULT NULL,
    p_externalname_clear boolean DEFAULT false,
    p_externalname varchar(255) DEFAULT NULL,
    p_externalemail_clear boolean DEFAULT false,
    p_externalemail varchar(255) DEFAULT NULL,
    p_externalphone_clear boolean DEFAULT false,
    p_externalphone varchar(20) DEFAULT NULL,
    p_role varchar(20) DEFAULT NULL,
    p_invitestatus varchar(20) DEFAULT NULL,
    p_joinedat_clear boolean DEFAULT false,
    p_joinedat TIMESTAMPTZ DEFAULT NULL,
    p_leftat_clear boolean DEFAULT false,
    p_leftat TIMESTAMPTZ DEFAULT NULL,
    p_cansharescreen BOOLEAN DEFAULT NULL,
    p_promotedtocohostat_clear boolean DEFAULT false,
    p_promotedtocohostat TIMESTAMPTZ DEFAULT NULL,
    p_bannedat_clear boolean DEFAULT false,
    p_bannedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetingParticipants" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."MeetingParticipant"
    SET
        "MeetingID" = COALESCE(p_meetingid, "MeetingID"),
        "UserID" = CASE WHEN p_userid_clear = true THEN NULL ELSE COALESCE(p_userid, "UserID") END,
        "AgentID" = CASE WHEN p_agentid_clear = true THEN NULL ELSE COALESCE(p_agentid, "AgentID") END,
        "ExternalName" = CASE WHEN p_externalname_clear = true THEN NULL ELSE COALESCE(p_externalname, "ExternalName") END,
        "ExternalEmail" = CASE WHEN p_externalemail_clear = true THEN NULL ELSE COALESCE(p_externalemail, "ExternalEmail") END,
        "ExternalPhone" = CASE WHEN p_externalphone_clear = true THEN NULL ELSE COALESCE(p_externalphone, "ExternalPhone") END,
        "Role" = COALESCE(p_role, "Role"),
        "InviteStatus" = COALESCE(p_invitestatus, "InviteStatus"),
        "JoinedAt" = CASE WHEN p_joinedat_clear = true THEN NULL ELSE COALESCE(p_joinedat, "JoinedAt") END,
        "LeftAt" = CASE WHEN p_leftat_clear = true THEN NULL ELSE COALESCE(p_leftat, "LeftAt") END,
        "CanShareScreen" = COALESCE(p_cansharescreen, "CanShareScreen"),
        "PromotedToCoHostAt" = CASE WHEN p_promotedtocohostat_clear = true THEN NULL ELSE COALESCE(p_promotedtocohostat, "PromotedToCoHostAt") END,
        "BannedAt" = CASE WHEN p_bannedat_clear = true THEN NULL ELSE COALESCE(p_bannedat, "BannedAt") END,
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
    SELECT * FROM "__mj"."vwMeetingParticipants"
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
          AND p.proname = 'spUpdateMeetingParticipant'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."MeetingParticipant" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingParticipant" TO "cdp_UI"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MeetingParticipant" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID", "MeetingID", "UserID", "AgentID", "ExternalName", "ExternalEmail", "ExternalPhone", "Role", "InviteStatus", "JoinedAt", "LeftAt", "CanShareScreen", "PromotedToCoHostAt", "BannedAt") ON TABLE "__mj"."MeetingParticipant" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingParticipant" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MeetingParticipant" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "MeetingID", "UserID", "AgentID", "ExternalName", "ExternalEmail", "ExternalPhone", "Role", "InviteStatus", "JoinedAt", "LeftAt", "CanShareScreen", "PromotedToCoHostAt", "BannedAt") ON TABLE "__mj"."MeetingParticipant" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingParticipant" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MeetingParticipant" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "MeetingID", "UserID", "AgentID", "ExternalName", "ExternalEmail", "ExternalPhone", "Role", "InviteStatus", "JoinedAt", "LeftAt", "CanShareScreen", "PromotedToCoHostAt", "BannedAt") ON TABLE "__mj"."MeetingParticipant" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingParticipant table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_meeting_participant"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_meeting_participant" ON "__mj"."MeetingParticipant";

CREATE TRIGGER "trg_update_meeting_participant"
BEFORE UPDATE ON "__mj"."MeetingParticipant"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_meeting_participant"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Participants
-- Item: spDeleteMeetingParticipant
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR MeetingParticipant
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteMeetingParticipant'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteMeetingParticipant"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."MeetingParticipant"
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
          AND p.proname = 'spDeleteMeetingParticipant'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."MeetingParticipant" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingParticipant" TO "cdp_UI"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."MeetingParticipant" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingParticipant" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingParticipant" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."MeetingParticipant" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingParticipant" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingParticipant" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."MeetingParticipant" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingParticipant" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Waiting Room Entries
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
          AND t.relname = 'MeetingWaitingRoomEntry'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'MeetingID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_waiting_room_entry_meeting_id"
            ON "__mj"."MeetingWaitingRoomEntry" ("MeetingID");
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
          AND t.relname = 'MeetingWaitingRoomEntry'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'MeetingParticipantID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_waiting_room_entry_meeting_participant"
            ON "__mj"."MeetingWaitingRoomEntry" ("MeetingParticipantID");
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
          AND t.relname = 'MeetingWaitingRoomEntry'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DecidedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_waiting_room_entry_decided_by_user_id"
            ON "__mj"."MeetingWaitingRoomEntry" ("DecidedByUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Waiting Room Entries
-- Item: vwMeetingWaitingRoomEntries
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meeting Waiting Room Entries
-----               SCHEMA:      __mj
-----               BASE TABLE:  MeetingWaitingRoomEntry
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwMeetingWaitingRoomEntries"
AS
SELECT
    m.*,
    MJMeeting_MeetingID."Title" AS "Meeting",
    MJMeetingParticipant_MeetingParticipantID."ExternalName" AS "MeetingParticipant",
    MJUser_DecidedByUserID."Name" AS "DecidedByUser"
FROM
    "__mj"."MeetingWaitingRoomEntry" AS m
LEFT OUTER JOIN
    "__mj"."Meeting" AS MJMeeting_MeetingID
  ON
    "m"."MeetingID" = MJMeeting_MeetingID."ID"
LEFT OUTER JOIN
    "__mj"."MeetingParticipant" AS MJMeetingParticipant_MeetingParticipantID
  ON
    "m"."MeetingParticipantID" = MJMeetingParticipant_MeetingParticipantID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_DecidedByUserID
  ON
    "m"."DecidedByUserID" = MJUser_DecidedByUserID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwMeetingWaitingRoomEntries'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetingWaitingRoomEntries', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetingWaitingRoomEntries'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetingWaitingRoomEntries');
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
        AND tc.relname = 'vwMeetingWaitingRoomEntries'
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
                           AND tc.relname = 'vwMeetingWaitingRoomEntries'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwMeetingWaitingRoomEntries" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetingWaitingRoomEntries', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetingWaitingRoomEntries'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetingWaitingRoomEntries');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwMeetingWaitingRoomEntries" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingWaitingRoomEntries" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingWaitingRoomEntries" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetingWaitingRoomEntries" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingWaitingRoomEntries" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingWaitingRoomEntries" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetingWaitingRoomEntries" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."MeetingWaitingRoomEntry" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwMeetingWaitingRoomEntries'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Waiting Room Entries
-- Item: spCreateMeetingWaitingRoomEntry
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR MeetingWaitingRoomEntry
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateMeetingWaitingRoomEntry'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateMeetingWaitingRoomEntry"(
    p_id UUID DEFAULT NULL,
    p_meetingid UUID DEFAULT NULL,
    p_meetingparticipantid_clear boolean DEFAULT false,
    p_meetingparticipantid UUID DEFAULT NULL,
    p_guestdisplayname varchar(200) DEFAULT NULL,
    p_guestemail_clear boolean DEFAULT false,
    p_guestemail varchar(320) DEFAULT NULL,
    p_sessionnoncehash varchar(128) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_lobbymessagesjson_clear boolean DEFAULT false,
    p_lobbymessagesjson TEXT DEFAULT NULL,
    p_requestedat TIMESTAMPTZ DEFAULT NULL,
    p_decidedat_clear boolean DEFAULT false,
    p_decidedat TIMESTAMPTZ DEFAULT NULL,
    p_decidedbyuserid_clear boolean DEFAULT false,
    p_decidedbyuserid UUID DEFAULT NULL,
    p_decisionnote_clear boolean DEFAULT false,
    p_decisionnote varchar(500) DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetingWaitingRoomEntries" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."MeetingWaitingRoomEntry"
        (
            "ID",
            "MeetingID",
                "MeetingParticipantID",
                "GuestDisplayName",
                "GuestEmail",
                "SessionNonceHash",
                "Status",
                "LobbyMessagesJSON",
                "RequestedAt",
                "DecidedAt",
                "DecidedByUserID",
                "DecisionNote"
        )
    VALUES
        (
            v_new_id,
            p_meetingid,
                CASE WHEN p_meetingparticipantid_clear = true THEN NULL ELSE COALESCE(p_meetingparticipantid, NULL) END,
                p_guestdisplayname,
                CASE WHEN p_guestemail_clear = true THEN NULL ELSE COALESCE(p_guestemail, NULL) END,
                p_sessionnoncehash,
                COALESCE(p_status, 'Waiting'),
                CASE WHEN p_lobbymessagesjson_clear = true THEN NULL ELSE COALESCE(p_lobbymessagesjson, NULL) END,
                COALESCE(p_requestedat, NOW()),
                CASE WHEN p_decidedat_clear = true THEN NULL ELSE COALESCE(p_decidedat, NULL) END,
                CASE WHEN p_decidedbyuserid_clear = true THEN NULL ELSE COALESCE(p_decidedbyuserid, NULL) END,
                CASE WHEN p_decisionnote_clear = true THEN NULL ELSE COALESCE(p_decisionnote, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwMeetingWaitingRoomEntries"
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
          AND p.proname = 'spCreateMeetingWaitingRoomEntry'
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
REVOKE INSERT ON TABLE "__mj"."MeetingWaitingRoomEntry" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MeetingWaitingRoomEntry" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MeetingWaitingRoomEntry" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."MeetingWaitingRoomEntry" FROM "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Waiting Room Entries
-- Item: spUpdateMeetingWaitingRoomEntry
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR MeetingWaitingRoomEntry
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateMeetingWaitingRoomEntry'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateMeetingWaitingRoomEntry"(
    p_id UUID,
    p_meetingid UUID DEFAULT NULL,
    p_meetingparticipantid_clear boolean DEFAULT false,
    p_meetingparticipantid UUID DEFAULT NULL,
    p_guestdisplayname varchar(200) DEFAULT NULL,
    p_guestemail_clear boolean DEFAULT false,
    p_guestemail varchar(320) DEFAULT NULL,
    p_sessionnoncehash varchar(128) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_lobbymessagesjson_clear boolean DEFAULT false,
    p_lobbymessagesjson TEXT DEFAULT NULL,
    p_requestedat TIMESTAMPTZ DEFAULT NULL,
    p_decidedat_clear boolean DEFAULT false,
    p_decidedat TIMESTAMPTZ DEFAULT NULL,
    p_decidedbyuserid_clear boolean DEFAULT false,
    p_decidedbyuserid UUID DEFAULT NULL,
    p_decisionnote_clear boolean DEFAULT false,
    p_decisionnote varchar(500) DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetingWaitingRoomEntries" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."MeetingWaitingRoomEntry"
    SET
        "MeetingID" = COALESCE(p_meetingid, "MeetingID"),
        "MeetingParticipantID" = CASE WHEN p_meetingparticipantid_clear = true THEN NULL ELSE COALESCE(p_meetingparticipantid, "MeetingParticipantID") END,
        "GuestDisplayName" = COALESCE(p_guestdisplayname, "GuestDisplayName"),
        "GuestEmail" = CASE WHEN p_guestemail_clear = true THEN NULL ELSE COALESCE(p_guestemail, "GuestEmail") END,
        "SessionNonceHash" = COALESCE(p_sessionnoncehash, "SessionNonceHash"),
        "Status" = COALESCE(p_status, "Status"),
        "LobbyMessagesJSON" = CASE WHEN p_lobbymessagesjson_clear = true THEN NULL ELSE COALESCE(p_lobbymessagesjson, "LobbyMessagesJSON") END,
        "RequestedAt" = COALESCE(p_requestedat, "RequestedAt"),
        "DecidedAt" = CASE WHEN p_decidedat_clear = true THEN NULL ELSE COALESCE(p_decidedat, "DecidedAt") END,
        "DecidedByUserID" = CASE WHEN p_decidedbyuserid_clear = true THEN NULL ELSE COALESCE(p_decidedbyuserid, "DecidedByUserID") END,
        "DecisionNote" = CASE WHEN p_decisionnote_clear = true THEN NULL ELSE COALESCE(p_decisionnote, "DecisionNote") END,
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
    SELECT * FROM "__mj"."vwMeetingWaitingRoomEntries"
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
          AND p.proname = 'spUpdateMeetingWaitingRoomEntry'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."MeetingWaitingRoomEntry" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingWaitingRoomEntry" TO "cdp_UI"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID", "MeetingID", "MeetingParticipantID", "GuestDisplayName", "GuestEmail", "SessionNonceHash", "Status", "LobbyMessagesJSON", "RequestedAt", "DecidedAt", "DecidedByUserID", "DecisionNote") ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingWaitingRoomEntry" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "MeetingID", "MeetingParticipantID", "GuestDisplayName", "GuestEmail", "SessionNonceHash", "Status", "LobbyMessagesJSON", "RequestedAt", "DecidedAt", "DecidedByUserID", "DecisionNote") ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeetingWaitingRoomEntry" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "MeetingID", "MeetingParticipantID", "GuestDisplayName", "GuestEmail", "SessionNonceHash", "Status", "LobbyMessagesJSON", "RequestedAt", "DecidedAt", "DecidedByUserID", "DecisionNote") ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the MeetingWaitingRoomEntry table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_meeting_waiting_room_entry"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_meeting_waiting_room_entry" ON "__mj"."MeetingWaitingRoomEntry";

CREATE TRIGGER "trg_update_meeting_waiting_room_entry"
BEFORE UPDATE ON "__mj"."MeetingWaitingRoomEntry"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_meeting_waiting_room_entry"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meeting Waiting Room Entries
-- Item: spDeleteMeetingWaitingRoomEntry
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR MeetingWaitingRoomEntry
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteMeetingWaitingRoomEntry'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteMeetingWaitingRoomEntry"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."MeetingWaitingRoomEntry"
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
          AND p.proname = 'spDeleteMeetingWaitingRoomEntry'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."MeetingWaitingRoomEntry" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingWaitingRoomEntry" TO "cdp_UI"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingWaitingRoomEntry" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeetingWaitingRoomEntry" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."MeetingWaitingRoomEntry" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meetings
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
          AND t.relname = 'Meeting'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'HostUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_host_user_id"
            ON "__mj"."Meeting" ("HostUserID");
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
          AND t.relname = 'Meeting'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DialInPhoneNumberID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_dial_in_phone_number_id"
            ON "__mj"."Meeting" ("DialInPhoneNumberID");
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
          AND t.relname = 'Meeting'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ConversationID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_conversation_id"
            ON "__mj"."Meeting" ("ConversationID");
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
          AND t.relname = 'Meeting'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'TranscriptID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_transcript_id"
            ON "__mj"."Meeting" ("TranscriptID");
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
          AND t.relname = 'Meeting'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CaptionsFileID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_captions_file_id"
            ON "__mj"."Meeting" ("CaptionsFileID");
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
          AND t.relname = 'Meeting'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SourceEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_source_entity_id"
            ON "__mj"."Meeting" ("SourceEntityID");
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
          AND t.relname = 'Meeting'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'SourceRecordID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_meeting_source_record_id"
            ON "__mj"."Meeting" ("SourceRecordID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meetings
-- Item: vwMeetings
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Meetings
-----               SCHEMA:      __mj
-----               BASE TABLE:  Meeting
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwMeetings"
AS
SELECT
    m.*,
    MJUser_HostUserID."Name" AS "HostUser",
    MJPhoneNumber_DialInPhoneNumberID."Number" AS "DialInPhoneNumber",
    MJConversation_ConversationID."Name" AS "Conversation",
    MJTranscript_TranscriptID."Title" AS "Transcript",
    MJFile_CaptionsFileID."Name" AS "CaptionsFile",
    MJEntity_SourceEntityID."Name" AS "SourceEntity"
FROM
    "__mj"."Meeting" AS m
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_HostUserID
  ON
    "m"."HostUserID" = MJUser_HostUserID."ID"
LEFT OUTER JOIN
    "__mj"."PhoneNumber" AS MJPhoneNumber_DialInPhoneNumberID
  ON
    "m"."DialInPhoneNumberID" = MJPhoneNumber_DialInPhoneNumberID."ID"
LEFT OUTER JOIN
    "__mj"."Conversation" AS MJConversation_ConversationID
  ON
    "m"."ConversationID" = MJConversation_ConversationID."ID"
LEFT OUTER JOIN
    "__mj"."Transcript" AS MJTranscript_TranscriptID
  ON
    "m"."TranscriptID" = MJTranscript_TranscriptID."ID"
LEFT OUTER JOIN
    "__mj"."File" AS MJFile_CaptionsFileID
  ON
    "m"."CaptionsFileID" = MJFile_CaptionsFileID."ID"
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_SourceEntityID
  ON
    "m"."SourceEntityID" = MJEntity_SourceEntityID."ID"
$vsql$;
  v_target_reloptions TEXT[];
  v_needs_rls_opts BOOLEAN := FALSE;
  rec RECORD;
BEGIN
  SELECT c.reloptions INTO v_target_reloptions
  FROM pg_catalog.pg_class c
  JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = '__mj'
    AND c.relname = 'vwMeetings'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetings', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetings'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetings');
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
        AND tc.relname = 'vwMeetings'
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
                           AND tc.relname = 'vwMeetings'
                           AND tc.relkind IN ('v', 'm')))
        AND (pp.prorettype = c.reltype
             OR EXISTS (SELECT 1 FROM pg_depend d
                        WHERE d.classid = 'pg_proc'::regclass
                          AND d.objid = pp.oid
                          AND d.refobjid = c.oid))
  );

  DROP VIEW IF EXISTS "__mj"."vwMeetings" CASCADE;
  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwMeetings', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwMeetings'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwMeetings');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwMeetings" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetings" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetings" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwMeetings" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetings" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetings" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwMeetings" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."Meeting" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwMeetings'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."Meeting" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."Meeting" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."Meeting" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meetings
-- Item: spCreateMeeting
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR Meeting
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateMeeting'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateMeeting"(
    p_id UUID DEFAULT NULL,
    p_title varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_hostuserid UUID DEFAULT NULL,
    p_roomname varchar(255) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_scheduledstartat_clear boolean DEFAULT false,
    p_scheduledstartat TIMESTAMPTZ DEFAULT NULL,
    p_scheduledendat_clear boolean DEFAULT false,
    p_scheduledendat TIMESTAMPTZ DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_endedat_clear boolean DEFAULT false,
    p_endedat TIMESTAMPTZ DEFAULT NULL,
    p_allowphonedialin BOOLEAN DEFAULT NULL,
    p_dialinphonenumberid_clear boolean DEFAULT false,
    p_dialinphonenumberid UUID DEFAULT NULL,
    p_dialincode_clear boolean DEFAULT false,
    p_dialincode varchar(20) DEFAULT NULL,
    p_recordingpolicy varchar(20) DEFAULT NULL,
    p_conversationid_clear boolean DEFAULT false,
    p_conversationid UUID DEFAULT NULL,
    p_chatpolicy varchar(20) DEFAULT NULL,
    p_transcriptid_clear boolean DEFAULT false,
    p_transcriptid UUID DEFAULT NULL,
    p_captionsfileid_clear boolean DEFAULT false,
    p_captionsfileid UUID DEFAULT NULL,
    p_joincode_clear boolean DEFAULT false,
    p_joincode varchar(16) DEFAULT NULL,
    p_accesspolicy varchar(30) DEFAULT NULL,
    p_waitingroomenabled BOOLEAN DEFAULT NULL,
    p_passcodehash_clear boolean DEFAULT false,
    p_passcodehash varchar(255) DEFAULT NULL,
    p_screensharepolicy varchar(20) DEFAULT NULL,
    p_lockstate varchar(20) DEFAULT NULL,
    p_sourceentityid_clear boolean DEFAULT false,
    p_sourceentityid UUID DEFAULT NULL,
    p_sourcerecordid_clear boolean DEFAULT false,
    p_sourcerecordid varchar(500) DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetings" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."Meeting"
        (
            "ID",
            "Title",
                "Description",
                "HostUserID",
                "RoomName",
                "Status",
                "ScheduledStartAt",
                "ScheduledEndAt",
                "StartedAt",
                "EndedAt",
                "AllowPhoneDialIn",
                "DialInPhoneNumberID",
                "DialInCode",
                "RecordingPolicy",
                "ConversationID",
                "ChatPolicy",
                "TranscriptID",
                "CaptionsFileID",
                "JoinCode",
                "AccessPolicy",
                "WaitingRoomEnabled",
                "PasscodeHash",
                "ScreenSharePolicy",
                "LockState",
                "SourceEntityID",
                "SourceRecordID"
        )
    VALUES
        (
            v_new_id,
            p_title,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                p_hostuserid,
                p_roomname,
                COALESCE(p_status, 'Scheduled'),
                CASE WHEN p_scheduledstartat_clear = true THEN NULL ELSE COALESCE(p_scheduledstartat, NULL) END,
                CASE WHEN p_scheduledendat_clear = true THEN NULL ELSE COALESCE(p_scheduledendat, NULL) END,
                CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, NULL) END,
                CASE WHEN p_endedat_clear = true THEN NULL ELSE COALESCE(p_endedat, NULL) END,
                COALESCE(p_allowphonedialin, FALSE),
                CASE WHEN p_dialinphonenumberid_clear = true THEN NULL ELSE COALESCE(p_dialinphonenumberid, NULL) END,
                CASE WHEN p_dialincode_clear = true THEN NULL ELSE COALESCE(p_dialincode, NULL) END,
                COALESCE(p_recordingpolicy, 'Off'),
                CASE WHEN p_conversationid_clear = true THEN NULL ELSE COALESCE(p_conversationid, NULL) END,
                COALESCE(p_chatpolicy, 'Everyone'),
                CASE WHEN p_transcriptid_clear = true THEN NULL ELSE COALESCE(p_transcriptid, NULL) END,
                CASE WHEN p_captionsfileid_clear = true THEN NULL ELSE COALESCE(p_captionsfileid, NULL) END,
                CASE WHEN p_joincode_clear = true THEN NULL ELSE COALESCE(p_joincode, NULL) END,
                COALESCE(p_accesspolicy, 'AuthenticatedOnly'),
                COALESCE(p_waitingroomenabled, FALSE),
                CASE WHEN p_passcodehash_clear = true THEN NULL ELSE COALESCE(p_passcodehash, NULL) END,
                COALESCE(p_screensharepolicy, 'Everyone'),
                COALESCE(p_lockstate, 'Unlocked'),
                CASE WHEN p_sourceentityid_clear = true THEN NULL ELSE COALESCE(p_sourceentityid, NULL) END,
                CASE WHEN p_sourcerecordid_clear = true THEN NULL ELSE COALESCE(p_sourcerecordid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwMeetings"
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
          AND p.proname = 'spCreateMeeting'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."Meeting" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeeting" TO "cdp_UI"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."Meeting" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."Meeting" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeeting" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."Meeting" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."Meeting" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateMeeting" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."Meeting" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."Meeting" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meetings
-- Item: spUpdateMeeting
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR Meeting
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateMeeting'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateMeeting"(
    p_id UUID,
    p_title varchar(255) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description TEXT DEFAULT NULL,
    p_hostuserid UUID DEFAULT NULL,
    p_roomname varchar(255) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_scheduledstartat_clear boolean DEFAULT false,
    p_scheduledstartat TIMESTAMPTZ DEFAULT NULL,
    p_scheduledendat_clear boolean DEFAULT false,
    p_scheduledendat TIMESTAMPTZ DEFAULT NULL,
    p_startedat_clear boolean DEFAULT false,
    p_startedat TIMESTAMPTZ DEFAULT NULL,
    p_endedat_clear boolean DEFAULT false,
    p_endedat TIMESTAMPTZ DEFAULT NULL,
    p_allowphonedialin BOOLEAN DEFAULT NULL,
    p_dialinphonenumberid_clear boolean DEFAULT false,
    p_dialinphonenumberid UUID DEFAULT NULL,
    p_dialincode_clear boolean DEFAULT false,
    p_dialincode varchar(20) DEFAULT NULL,
    p_recordingpolicy varchar(20) DEFAULT NULL,
    p_conversationid_clear boolean DEFAULT false,
    p_conversationid UUID DEFAULT NULL,
    p_chatpolicy varchar(20) DEFAULT NULL,
    p_transcriptid_clear boolean DEFAULT false,
    p_transcriptid UUID DEFAULT NULL,
    p_captionsfileid_clear boolean DEFAULT false,
    p_captionsfileid UUID DEFAULT NULL,
    p_joincode_clear boolean DEFAULT false,
    p_joincode varchar(16) DEFAULT NULL,
    p_accesspolicy varchar(30) DEFAULT NULL,
    p_waitingroomenabled BOOLEAN DEFAULT NULL,
    p_passcodehash_clear boolean DEFAULT false,
    p_passcodehash varchar(255) DEFAULT NULL,
    p_screensharepolicy varchar(20) DEFAULT NULL,
    p_lockstate varchar(20) DEFAULT NULL,
    p_sourceentityid_clear boolean DEFAULT false,
    p_sourceentityid UUID DEFAULT NULL,
    p_sourcerecordid_clear boolean DEFAULT false,
    p_sourcerecordid varchar(500) DEFAULT NULL
) RETURNS SETOF "__mj"."vwMeetings" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."Meeting"
    SET
        "Title" = COALESCE(p_title, "Title"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "HostUserID" = COALESCE(p_hostuserid, "HostUserID"),
        "RoomName" = COALESCE(p_roomname, "RoomName"),
        "Status" = COALESCE(p_status, "Status"),
        "ScheduledStartAt" = CASE WHEN p_scheduledstartat_clear = true THEN NULL ELSE COALESCE(p_scheduledstartat, "ScheduledStartAt") END,
        "ScheduledEndAt" = CASE WHEN p_scheduledendat_clear = true THEN NULL ELSE COALESCE(p_scheduledendat, "ScheduledEndAt") END,
        "StartedAt" = CASE WHEN p_startedat_clear = true THEN NULL ELSE COALESCE(p_startedat, "StartedAt") END,
        "EndedAt" = CASE WHEN p_endedat_clear = true THEN NULL ELSE COALESCE(p_endedat, "EndedAt") END,
        "AllowPhoneDialIn" = COALESCE(p_allowphonedialin, "AllowPhoneDialIn"),
        "DialInPhoneNumberID" = CASE WHEN p_dialinphonenumberid_clear = true THEN NULL ELSE COALESCE(p_dialinphonenumberid, "DialInPhoneNumberID") END,
        "DialInCode" = CASE WHEN p_dialincode_clear = true THEN NULL ELSE COALESCE(p_dialincode, "DialInCode") END,
        "RecordingPolicy" = COALESCE(p_recordingpolicy, "RecordingPolicy"),
        "ConversationID" = CASE WHEN p_conversationid_clear = true THEN NULL ELSE COALESCE(p_conversationid, "ConversationID") END,
        "ChatPolicy" = COALESCE(p_chatpolicy, "ChatPolicy"),
        "TranscriptID" = CASE WHEN p_transcriptid_clear = true THEN NULL ELSE COALESCE(p_transcriptid, "TranscriptID") END,
        "CaptionsFileID" = CASE WHEN p_captionsfileid_clear = true THEN NULL ELSE COALESCE(p_captionsfileid, "CaptionsFileID") END,
        "JoinCode" = CASE WHEN p_joincode_clear = true THEN NULL ELSE COALESCE(p_joincode, "JoinCode") END,
        "AccessPolicy" = COALESCE(p_accesspolicy, "AccessPolicy"),
        "WaitingRoomEnabled" = COALESCE(p_waitingroomenabled, "WaitingRoomEnabled"),
        "PasscodeHash" = CASE WHEN p_passcodehash_clear = true THEN NULL ELSE COALESCE(p_passcodehash, "PasscodeHash") END,
        "ScreenSharePolicy" = COALESCE(p_screensharepolicy, "ScreenSharePolicy"),
        "LockState" = COALESCE(p_lockstate, "LockState"),
        "SourceEntityID" = CASE WHEN p_sourceentityid_clear = true THEN NULL ELSE COALESCE(p_sourceentityid, "SourceEntityID") END,
        "SourceRecordID" = CASE WHEN p_sourcerecordid_clear = true THEN NULL ELSE COALESCE(p_sourcerecordid, "SourceRecordID") END,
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
    SELECT * FROM "__mj"."vwMeetings"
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
          AND p.proname = 'spUpdateMeeting'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."Meeting" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeeting" TO "cdp_UI"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."Meeting" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID", "Title", "Description", "HostUserID", "RoomName", "Status", "ScheduledStartAt", "ScheduledEndAt", "StartedAt", "EndedAt", "AllowPhoneDialIn", "DialInPhoneNumberID", "DialInCode", "RecordingPolicy", "ConversationID", "ChatPolicy", "TranscriptID", "CaptionsFileID", "JoinCode", "AccessPolicy", "WaitingRoomEnabled", "PasscodeHash", "ScreenSharePolicy", "LockState", "SourceEntityID", "SourceRecordID") ON TABLE "__mj"."Meeting" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeeting" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."Meeting" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "Title", "Description", "HostUserID", "RoomName", "Status", "ScheduledStartAt", "ScheduledEndAt", "StartedAt", "EndedAt", "AllowPhoneDialIn", "DialInPhoneNumberID", "DialInCode", "RecordingPolicy", "ConversationID", "ChatPolicy", "TranscriptID", "CaptionsFileID", "JoinCode", "AccessPolicy", "WaitingRoomEnabled", "PasscodeHash", "ScreenSharePolicy", "LockState", "SourceEntityID", "SourceRecordID") ON TABLE "__mj"."Meeting" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateMeeting" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."Meeting" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "Title", "Description", "HostUserID", "RoomName", "Status", "ScheduledStartAt", "ScheduledEndAt", "StartedAt", "EndedAt", "AllowPhoneDialIn", "DialInPhoneNumberID", "DialInCode", "RecordingPolicy", "ConversationID", "ChatPolicy", "TranscriptID", "CaptionsFileID", "JoinCode", "AccessPolicy", "WaitingRoomEnabled", "PasscodeHash", "ScreenSharePolicy", "LockState", "SourceEntityID", "SourceRecordID") ON TABLE "__mj"."Meeting" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the Meeting table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_meeting"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_meeting" ON "__mj"."Meeting";

CREATE TRIGGER "trg_update_meeting"
BEFORE UPDATE ON "__mj"."Meeting"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_meeting"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Meetings
-- Item: spDeleteMeeting
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR Meeting
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteMeeting'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteMeeting"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."Meeting"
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
          AND p.proname = 'spDeleteMeeting'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."Meeting" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeeting" TO "cdp_UI"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."Meeting" TO "cdp_UI"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."Meeting" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeeting" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."Meeting" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."Meeting" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteMeeting" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."Meeting" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."Meeting" TO "cdp_Integration"';
    END IF;
END $$;

-- Native PostgreSQL Row-Level Security enforcement for MJ: Meetings, Meeting Participants, and Meeting Waiting Room Entries

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        BEGIN
            CREATE ROLE "mj_rls_bypass" NOLOGIN BYPASSRLS;
        EXCEPTION
            WHEN insufficient_privilege THEN
                RAISE NOTICE 'Skipping CREATE ROLE mj_rls_bypass (insufficient_privilege).';
        END;
    END IF;
END $$;

-- Native PostgreSQL RLS enforcement for MJ: Meeting Participants (__mj.MeetingParticipant) [ops: Read, Create, Update, Delete]
-- @mj-rls-rule-hash: 4b27dfce15f9a91219f00690db9b0c08ef5bbde60a9d405dc34b4ba2f3bd5f9b

ALTER TABLE "__mj"."MeetingParticipant" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."MeetingParticipant" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_meetingparticipant_select" ON "__mj"."MeetingParticipant";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_meetingparticipant_select_check"(p_bannedat timestamptz, p_meetingid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
COST 1000
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $mj_rls_fn$
    -- @mj-rls-rule-hash: 4b27dfce15f9a91219f00690db9b0c08ef5bbde60a9d405dc34b4ba2f3bd5f9b
    -- Entity: MJ: Meeting Participants | Operation: Read | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows]
DECLARE
    v_role_ids text[];
BEGIN
    IF NULLIF(current_setting('mj.user_id', true), '') IS NULL THEN
        RETURN FALSE;
    END IF;
    v_role_ids := string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',');
    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
    IF v_role_ids && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] THEN
        RETURN TRUE;
    END IF;
    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Participants - Readable Rows */
    IF v_role_ids && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[] THEN
        IF COALESCE((
            ((p_userid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND p_bannedat IS NULL))
        ), FALSE) THEN
            RETURN TRUE;
        END IF;
        IF COALESCE((
            p_meetingid IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))
        ), FALSE) THEN
            RETURN TRUE;
        END IF;
    END IF;
    RETURN FALSE;
END;
$mj_rls_fn$;

REVOKE ALL ON FUNCTION "__mj"."fn_rls_meetingparticipant_select_check"(timestamptz, uuid, uuid) FROM PUBLIC;

DO $mj_rls_owner$
DECLARE
    v_grantee RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        IF to_regclass('"__mj"."Meeting"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."Meeting" TO "mj_rls_bypass"';
        END IF;
        IF to_regclass('"__mj"."MeetingParticipant"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."MeetingParticipant" TO "mj_rls_bypass"';
        END IF;
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_meetingparticipant_select_check"(timestamptz, uuid, uuid) OWNER TO "mj_rls_bypass"';
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meetingparticipant_select_check"(timestamptz, uuid, uuid) TO "mj_rls_bypass"';
    END IF;
    -- Grant EXECUTE only to roles that already hold DML privilege on the protected table
    -- (never PUBLIC), so unrelated database logins cannot invoke SECURITY DEFINER RLS helpers.
    FOR v_grantee IN
        SELECT r.rolname
        FROM pg_catalog.pg_roles r
        WHERE r.rolname NOT LIKE 'pg\_%' ESCAPE '\'
          AND (
              has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'SELECT')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'INSERT')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'UPDATE')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'DELETE')
              OR r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')
          )
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meetingparticipant_select_check"(timestamptz, uuid, uuid) TO %I', v_grantee.rolname);
    END LOOP;
END $mj_rls_owner$;

-- Entity: MJ: Meeting Participants | Operation: Read | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows]
CREATE POLICY "pol_rls_meetingparticipant_select" ON "__mj"."MeetingParticipant"
FOR SELECT
USING (
    (
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR "__mj"."fn_rls_meetingparticipant_select_check"("MeetingParticipant"."BannedAt", "MeetingParticipant"."MeetingID", "MeetingParticipant"."UserID")
    )
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingParticipant' AND p.polname = 'pol_rls_meetingparticipant_select';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingparticipant_select', '__mj', 'MeetingParticipant',
        '@mj-rls-rule-hash: 4b27dfce15f9a91219f00690db9b0c08ef5bbde60a9d405dc34b4ba2f3bd5f9b | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Readable Rows]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meetingparticipant_insert" ON "__mj"."MeetingParticipant";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_meetingparticipant_insert_check"(p_bannedat timestamptz, p_meetingid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
COST 1000
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $mj_rls_fn$
    -- @mj-rls-rule-hash: 4b27dfce15f9a91219f00690db9b0c08ef5bbde60a9d405dc34b4ba2f3bd5f9b
    -- Entity: MJ: Meeting Participants | Operation: Create | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]
DECLARE
    v_role_ids text[];
BEGIN
    IF NULLIF(current_setting('mj.user_id', true), '') IS NULL THEN
        RETURN FALSE;
    END IF;
    v_role_ids := string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',');
    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
    IF v_role_ids && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] THEN
        RETURN TRUE;
    END IF;
    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Participants - Host Writable Rows */
    IF v_role_ids && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[] THEN
        IF COALESCE((
            p_meetingid IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))
        ), FALSE) THEN
            RETURN TRUE;
        END IF;
    END IF;
    RETURN FALSE;
END;
$mj_rls_fn$;

REVOKE ALL ON FUNCTION "__mj"."fn_rls_meetingparticipant_insert_check"(timestamptz, uuid, uuid) FROM PUBLIC;

DO $mj_rls_owner$
DECLARE
    v_grantee RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        IF to_regclass('"__mj"."Meeting"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."Meeting" TO "mj_rls_bypass"';
        END IF;
        IF to_regclass('"__mj"."MeetingParticipant"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."MeetingParticipant" TO "mj_rls_bypass"';
        END IF;
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_meetingparticipant_insert_check"(timestamptz, uuid, uuid) OWNER TO "mj_rls_bypass"';
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meetingparticipant_insert_check"(timestamptz, uuid, uuid) TO "mj_rls_bypass"';
    END IF;
    -- Grant EXECUTE only to roles that already hold DML privilege on the protected table
    -- (never PUBLIC), so unrelated database logins cannot invoke SECURITY DEFINER RLS helpers.
    FOR v_grantee IN
        SELECT r.rolname
        FROM pg_catalog.pg_roles r
        WHERE r.rolname NOT LIKE 'pg\_%' ESCAPE '\'
          AND (
              has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'SELECT')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'INSERT')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'UPDATE')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'DELETE')
              OR r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')
          )
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meetingparticipant_insert_check"(timestamptz, uuid, uuid) TO %I', v_grantee.rolname);
    END LOOP;
END $mj_rls_owner$;

-- Entity: MJ: Meeting Participants | Operation: Create | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]
CREATE POLICY "pol_rls_meetingparticipant_insert" ON "__mj"."MeetingParticipant"
FOR INSERT
WITH CHECK (
    (
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR "__mj"."fn_rls_meetingparticipant_insert_check"("MeetingParticipant"."BannedAt", "MeetingParticipant"."MeetingID", "MeetingParticipant"."UserID")
    )
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingParticipant' AND p.polname = 'pol_rls_meetingparticipant_insert';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingparticipant_insert', '__mj', 'MeetingParticipant',
        '@mj-rls-rule-hash: 4b27dfce15f9a91219f00690db9b0c08ef5bbde60a9d405dc34b4ba2f3bd5f9b | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meetingparticipant_update" ON "__mj"."MeetingParticipant";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_meetingparticipant_update_check"(p_bannedat timestamptz, p_meetingid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
COST 1000
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $mj_rls_fn$
    -- @mj-rls-rule-hash: 4b27dfce15f9a91219f00690db9b0c08ef5bbde60a9d405dc34b4ba2f3bd5f9b
    -- Entity: MJ: Meeting Participants | Operation: Update | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]
DECLARE
    v_role_ids text[];
BEGIN
    IF NULLIF(current_setting('mj.user_id', true), '') IS NULL THEN
        RETURN FALSE;
    END IF;
    v_role_ids := string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',');
    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
    IF v_role_ids && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] THEN
        RETURN TRUE;
    END IF;
    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Participants - Host Writable Rows */
    IF v_role_ids && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[] THEN
        IF COALESCE((
            p_meetingid IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))
        ), FALSE) THEN
            RETURN TRUE;
        END IF;
    END IF;
    RETURN FALSE;
END;
$mj_rls_fn$;

REVOKE ALL ON FUNCTION "__mj"."fn_rls_meetingparticipant_update_check"(timestamptz, uuid, uuid) FROM PUBLIC;

DO $mj_rls_owner$
DECLARE
    v_grantee RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        IF to_regclass('"__mj"."Meeting"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."Meeting" TO "mj_rls_bypass"';
        END IF;
        IF to_regclass('"__mj"."MeetingParticipant"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."MeetingParticipant" TO "mj_rls_bypass"';
        END IF;
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_meetingparticipant_update_check"(timestamptz, uuid, uuid) OWNER TO "mj_rls_bypass"';
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meetingparticipant_update_check"(timestamptz, uuid, uuid) TO "mj_rls_bypass"';
    END IF;
    -- Grant EXECUTE only to roles that already hold DML privilege on the protected table
    -- (never PUBLIC), so unrelated database logins cannot invoke SECURITY DEFINER RLS helpers.
    FOR v_grantee IN
        SELECT r.rolname
        FROM pg_catalog.pg_roles r
        WHERE r.rolname NOT LIKE 'pg\_%' ESCAPE '\'
          AND (
              has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'SELECT')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'INSERT')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'UPDATE')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'DELETE')
              OR r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')
          )
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meetingparticipant_update_check"(timestamptz, uuid, uuid) TO %I', v_grantee.rolname);
    END LOOP;
END $mj_rls_owner$;

-- Entity: MJ: Meeting Participants | Operation: Update | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]
CREATE POLICY "pol_rls_meetingparticipant_update" ON "__mj"."MeetingParticipant"
FOR UPDATE
USING (
    (
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR "__mj"."fn_rls_meetingparticipant_update_check"("MeetingParticipant"."BannedAt", "MeetingParticipant"."MeetingID", "MeetingParticipant"."UserID")
    )
)
WITH CHECK (
    (
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR "__mj"."fn_rls_meetingparticipant_update_check"("MeetingParticipant"."BannedAt", "MeetingParticipant"."MeetingID", "MeetingParticipant"."UserID")
    )
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingParticipant' AND p.polname = 'pol_rls_meetingparticipant_update';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingparticipant_update', '__mj', 'MeetingParticipant',
        '@mj-rls-rule-hash: 4b27dfce15f9a91219f00690db9b0c08ef5bbde60a9d405dc34b4ba2f3bd5f9b | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meetingparticipant_delete" ON "__mj"."MeetingParticipant";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_meetingparticipant_delete_check"(p_bannedat timestamptz, p_meetingid uuid, p_userid uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
COST 1000
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $mj_rls_fn$
    -- @mj-rls-rule-hash: 4b27dfce15f9a91219f00690db9b0c08ef5bbde60a9d405dc34b4ba2f3bd5f9b
    -- Entity: MJ: Meeting Participants | Operation: Delete | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]
DECLARE
    v_role_ids text[];
BEGIN
    IF NULLIF(current_setting('mj.user_id', true), '') IS NULL THEN
        RETURN FALSE;
    END IF;
    v_role_ids := string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',');
    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
    IF v_role_ids && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] THEN
        RETURN TRUE;
    END IF;
    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Participants - Host Writable Rows */
    IF v_role_ids && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[] THEN
        IF COALESCE((
            p_meetingid IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))
        ), FALSE) THEN
            RETURN TRUE;
        END IF;
    END IF;
    RETURN FALSE;
END;
$mj_rls_fn$;

REVOKE ALL ON FUNCTION "__mj"."fn_rls_meetingparticipant_delete_check"(timestamptz, uuid, uuid) FROM PUBLIC;

DO $mj_rls_owner$
DECLARE
    v_grantee RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        IF to_regclass('"__mj"."Meeting"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."Meeting" TO "mj_rls_bypass"';
        END IF;
        IF to_regclass('"__mj"."MeetingParticipant"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."MeetingParticipant" TO "mj_rls_bypass"';
        END IF;
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_meetingparticipant_delete_check"(timestamptz, uuid, uuid) OWNER TO "mj_rls_bypass"';
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meetingparticipant_delete_check"(timestamptz, uuid, uuid) TO "mj_rls_bypass"';
    END IF;
    -- Grant EXECUTE only to roles that already hold DML privilege on the protected table
    -- (never PUBLIC), so unrelated database logins cannot invoke SECURITY DEFINER RLS helpers.
    FOR v_grantee IN
        SELECT r.rolname
        FROM pg_catalog.pg_roles r
        WHERE r.rolname NOT LIKE 'pg\_%' ESCAPE '\'
          AND (
              has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'SELECT')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'INSERT')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'UPDATE')
              OR has_table_privilege(r.oid, '"__mj"."MeetingParticipant"', 'DELETE')
              OR r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')
          )
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meetingparticipant_delete_check"(timestamptz, uuid, uuid) TO %I', v_grantee.rolname);
    END LOOP;
END $mj_rls_owner$;

-- Entity: MJ: Meeting Participants | Operation: Delete | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]
CREATE POLICY "pol_rls_meetingparticipant_delete" ON "__mj"."MeetingParticipant"
FOR DELETE
USING (
    (
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR "__mj"."fn_rls_meetingparticipant_delete_check"("MeetingParticipant"."BannedAt", "MeetingParticipant"."MeetingID", "MeetingParticipant"."UserID")
    )
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingParticipant' AND p.polname = 'pol_rls_meetingparticipant_delete';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingparticipant_delete', '__mj', 'MeetingParticipant',
        '@mj-rls-rule-hash: 4b27dfce15f9a91219f00690db9b0c08ef5bbde60a9d405dc34b4ba2f3bd5f9b | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Participants - Host Writable Rows]'
    );
END $mj_rls_comment$;

ALTER VIEW IF EXISTS "__mj"."vwMeetingParticipants" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwMeetingWaitingRoomEntries" SET (security_invoker = true, security_barrier = true);

DO $mj_rls_depviews$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'MeetingParticipant'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $mj_rls_depviews$;

CREATE INDEX IF NOT EXISTS "idx_rls_meeting_hostuserid" ON "__mj"."Meeting" ("HostUserID");
CREATE INDEX IF NOT EXISTS "idx_rls_meetingparticipant_userid_meetingid_bannedat" ON "__mj"."MeetingParticipant" ("UserID", "MeetingID", "BannedAt");

-- Native PostgreSQL RLS enforcement for MJ: Meetings (__mj.Meeting) [ops: Read, Create, Update, Delete]
-- @mj-rls-rule-hash: 7eabbaf43b35b0a35c303514ddcd30f6cbff1dc0e47fa67e84baab74b83c5cf5

ALTER TABLE "__mj"."Meeting" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."Meeting" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_meeting_select" ON "__mj"."Meeting";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_meeting_select_check"(p_hostuserid uuid, p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
COST 1000
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $mj_rls_fn$
    -- @mj-rls-rule-hash: 7eabbaf43b35b0a35c303514ddcd30f6cbff1dc0e47fa67e84baab74b83c5cf5
    -- Entity: MJ: Meetings | Operation: Read | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows]
DECLARE
    v_role_ids text[];
BEGIN
    IF NULLIF(current_setting('mj.user_id', true), '') IS NULL THEN
        RETURN FALSE;
    END IF;
    v_role_ids := string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',');
    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
    IF v_role_ids && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] THEN
        RETURN TRUE;
    END IF;
    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meetings - Readable Rows */
    IF v_role_ids && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[] THEN
        IF COALESCE((
            (p_hostuserid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))
        ), FALSE) THEN
            RETURN TRUE;
        END IF;
        IF COALESCE((
            p_id IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND mp."BannedAt" IS NULL)
        ), FALSE) THEN
            RETURN TRUE;
        END IF;
    END IF;
    RETURN FALSE;
END;
$mj_rls_fn$;

REVOKE ALL ON FUNCTION "__mj"."fn_rls_meeting_select_check"(uuid, uuid) FROM PUBLIC;

DO $mj_rls_owner$
DECLARE
    v_grantee RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        IF to_regclass('"__mj"."Meeting"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."Meeting" TO "mj_rls_bypass"';
        END IF;
        IF to_regclass('"__mj"."MeetingParticipant"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."MeetingParticipant" TO "mj_rls_bypass"';
        END IF;
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_meeting_select_check"(uuid, uuid) OWNER TO "mj_rls_bypass"';
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meeting_select_check"(uuid, uuid) TO "mj_rls_bypass"';
    END IF;
    -- Grant EXECUTE only to roles that already hold DML privilege on the protected table
    -- (never PUBLIC), so unrelated database logins cannot invoke SECURITY DEFINER RLS helpers.
    FOR v_grantee IN
        SELECT r.rolname
        FROM pg_catalog.pg_roles r
        WHERE r.rolname NOT LIKE 'pg\_%' ESCAPE '\'
          AND (
              has_table_privilege(r.oid, '"__mj"."Meeting"', 'SELECT')
              OR has_table_privilege(r.oid, '"__mj"."Meeting"', 'INSERT')
              OR has_table_privilege(r.oid, '"__mj"."Meeting"', 'UPDATE')
              OR has_table_privilege(r.oid, '"__mj"."Meeting"', 'DELETE')
              OR r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')
          )
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meeting_select_check"(uuid, uuid) TO %I', v_grantee.rolname);
    END LOOP;
END $mj_rls_owner$;

-- Entity: MJ: Meetings | Operation: Read | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows]
CREATE POLICY "pol_rls_meeting_select" ON "__mj"."Meeting"
FOR SELECT
USING (
    (
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR "__mj"."fn_rls_meeting_select_check"("Meeting"."HostUserID", "Meeting"."ID")
    )
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'Meeting' AND p.polname = 'pol_rls_meeting_select';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meeting_select', '__mj', 'Meeting',
        '@mj-rls-rule-hash: 7eabbaf43b35b0a35c303514ddcd30f6cbff1dc0e47fa67e84baab74b83c5cf5 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Readable Rows]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meeting_insert" ON "__mj"."Meeting";

-- Entity: MJ: Meetings | Operation: Create | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Creatable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Creatable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Creatable Rows]
CREATE POLICY "pol_rls_meeting_insert" ON "__mj"."Meeting"
FOR INSERT
WITH CHECK (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]
                )
                OR (
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meetings - Creatable Rows */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[]
                    AND ("HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))
                )
            )
        )
    ), FALSE)
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'Meeting' AND p.polname = 'pol_rls_meeting_insert';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meeting_insert', '__mj', 'Meeting',
        '@mj-rls-rule-hash: 7eabbaf43b35b0a35c303514ddcd30f6cbff1dc0e47fa67e84baab74b83c5cf5 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Creatable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Creatable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Creatable Rows]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meeting_update" ON "__mj"."Meeting";

CREATE OR REPLACE FUNCTION "__mj"."fn_rls_meeting_update_check"(p_hostuserid uuid, p_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
COST 1000
SECURITY DEFINER
SET search_path = pg_catalog, "__mj", pg_temp
AS $mj_rls_fn$
    -- @mj-rls-rule-hash: 7eabbaf43b35b0a35c303514ddcd30f6cbff1dc0e47fa67e84baab74b83c5cf5
    -- Entity: MJ: Meetings | Operation: Update | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows]
DECLARE
    v_role_ids text[];
BEGIN
    IF NULLIF(current_setting('mj.user_id', true), '') IS NULL THEN
        RETURN FALSE;
    END IF;
    v_role_ids := string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',');
    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
    IF v_role_ids && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[] THEN
        RETURN TRUE;
    END IF;
    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meetings - Updatable Rows */
    IF v_role_ids && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[] THEN
        IF COALESCE((
            (p_hostuserid = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))
        ), FALSE) THEN
            RETURN TRUE;
        END IF;
    END IF;
    RETURN FALSE;
END;
$mj_rls_fn$;

REVOKE ALL ON FUNCTION "__mj"."fn_rls_meeting_update_check"(uuid, uuid) FROM PUBLIC;

DO $mj_rls_owner$
DECLARE
    v_grantee RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') THEN
        EXECUTE 'GRANT USAGE ON SCHEMA "__mj" TO "mj_rls_bypass"';
        IF to_regclass('"__mj"."Meeting"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."Meeting" TO "mj_rls_bypass"';
        END IF;
        IF to_regclass('"__mj"."MeetingParticipant"') IS NOT NULL THEN
            EXECUTE 'GRANT SELECT ON "__mj"."MeetingParticipant" TO "mj_rls_bypass"';
        END IF;
        EXECUTE 'ALTER FUNCTION "__mj"."fn_rls_meeting_update_check"(uuid, uuid) OWNER TO "mj_rls_bypass"';
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meeting_update_check"(uuid, uuid) TO "mj_rls_bypass"';
    END IF;
    -- Grant EXECUTE only to roles that already hold DML privilege on the protected table
    -- (never PUBLIC), so unrelated database logins cannot invoke SECURITY DEFINER RLS helpers.
    FOR v_grantee IN
        SELECT r.rolname
        FROM pg_catalog.pg_roles r
        WHERE r.rolname NOT LIKE 'pg\_%' ESCAPE '\'
          AND (
              has_table_privilege(r.oid, '"__mj"."Meeting"', 'SELECT')
              OR has_table_privilege(r.oid, '"__mj"."Meeting"', 'INSERT')
              OR has_table_privilege(r.oid, '"__mj"."Meeting"', 'UPDATE')
              OR has_table_privilege(r.oid, '"__mj"."Meeting"', 'DELETE')
              OR r.rolname IN ('cdp_UI', 'cdp_Developer', 'cdp_Integration')
          )
    LOOP
        EXECUTE format('GRANT EXECUTE ON FUNCTION "__mj"."fn_rls_meeting_update_check"(uuid, uuid) TO %I', v_grantee.rolname);
    END LOOP;
END $mj_rls_owner$;

-- Entity: MJ: Meetings | Operation: Update | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows]
CREATE POLICY "pol_rls_meeting_update" ON "__mj"."Meeting"
FOR UPDATE
USING (
    (
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR "__mj"."fn_rls_meeting_update_check"("Meeting"."HostUserID", "Meeting"."ID")
    )
)
WITH CHECK (
    (
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR "__mj"."fn_rls_meeting_update_check"("Meeting"."HostUserID", "Meeting"."ID")
    )
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'Meeting' AND p.polname = 'pol_rls_meeting_update';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meeting_update', '__mj', 'Meeting',
        '@mj-rls-rule-hash: 7eabbaf43b35b0a35c303514ddcd30f6cbff1dc0e47fa67e84baab74b83c5cf5 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Updatable Rows]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meeting_delete" ON "__mj"."Meeting";

-- Entity: MJ: Meetings | Operation: Delete | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Host Deletable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Host Deletable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Host Deletable Rows]
CREATE POLICY "pol_rls_meeting_delete" ON "__mj"."Meeting"
FOR DELETE
USING (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]
                )
                OR (
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meetings - Host Deletable Rows */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[]
                    AND ("HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END))
                )
            )
        )
    ), FALSE)
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'Meeting' AND p.polname = 'pol_rls_meeting_delete';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meeting_delete', '__mj', 'Meeting',
        '@mj-rls-rule-hash: 7eabbaf43b35b0a35c303514ddcd30f6cbff1dc0e47fa67e84baab74b83c5cf5 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Host Deletable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Host Deletable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meetings - Host Deletable Rows]'
    );
END $mj_rls_comment$;

ALTER VIEW IF EXISTS "__mj"."vwMeetingChatMessages" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwMeetingParticipants" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwMeetings" SET (security_invoker = true, security_barrier = true);

ALTER VIEW IF EXISTS "__mj"."vwMeetingWaitingRoomEntries" SET (security_invoker = true, security_barrier = true);

DO $mj_rls_depviews$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'Meeting'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $mj_rls_depviews$;

CREATE INDEX IF NOT EXISTS "idx_rls_meeting_hostuserid" ON "__mj"."Meeting" ("HostUserID");
CREATE INDEX IF NOT EXISTS "idx_rls_meetingparticipant_meetingid_userid_bannedat_role" ON "__mj"."MeetingParticipant" ("MeetingID", "UserID", "BannedAt", "Role");

-- Native PostgreSQL RLS enforcement for MJ: Meeting Waiting Room Entries (__mj.MeetingWaitingRoomEntry) [ops: Read, Create, Update, Delete]
-- @mj-rls-rule-hash: 1403729733c636b0dc9fe199ff27a1eda5e798ed5393b375b7546a62fc0e6130

ALTER TABLE "__mj"."MeetingWaitingRoomEntry" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "__mj"."MeetingWaitingRoomEntry" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "pol_rls_meetingwaitingroomentry_select" ON "__mj"."MeetingWaitingRoomEntry";

-- Entity: MJ: Meeting Waiting Room Entries | Operation: Read | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Readable Rows]
CREATE POLICY "pol_rls_meetingwaitingroomentry_select" ON "__mj"."MeetingWaitingRoomEntry"
FOR SELECT
USING (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]
                )
                OR (
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Waiting Room Entries - Readable Rows */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[]
                    AND (("MeetingID" IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR "MeetingID" IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND mp."Role" IN ('Host', 'CoHost') AND mp."BannedAt" IS NULL) OR "MeetingParticipantID" IN (SELECT mp2."ID" FROM "__mj"."MeetingParticipant" mp2 WHERE mp2."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND mp2."BannedAt" IS NULL)))
                )
            )
        )
    ), FALSE)
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingWaitingRoomEntry' AND p.polname = 'pol_rls_meetingwaitingroomentry_select';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingwaitingroomentry_select', '__mj', 'MeetingWaitingRoomEntry',
        '@mj-rls-rule-hash: 1403729733c636b0dc9fe199ff27a1eda5e798ed5393b375b7546a62fc0e6130 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Readable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Readable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Readable Rows]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meetingwaitingroomentry_insert" ON "__mj"."MeetingWaitingRoomEntry";

-- Entity: MJ: Meeting Waiting Room Entries | Operation: Create | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Creatable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Creatable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Creatable Rows]
CREATE POLICY "pol_rls_meetingwaitingroomentry_insert" ON "__mj"."MeetingWaitingRoomEntry"
FOR INSERT
WITH CHECK (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]
                )
                OR (
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Waiting Room Entries - Creatable Rows */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[]
                    AND (("MeetingID" IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR "MeetingID" IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND mp."Role" IN ('Host', 'CoHost') AND mp."BannedAt" IS NULL)))
                )
            )
        )
    ), FALSE)
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingWaitingRoomEntry' AND p.polname = 'pol_rls_meetingwaitingroomentry_insert';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingwaitingroomentry_insert', '__mj', 'MeetingWaitingRoomEntry',
        '@mj-rls-rule-hash: 1403729733c636b0dc9fe199ff27a1eda5e798ed5393b375b7546a62fc0e6130 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Creatable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Creatable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Creatable Rows]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meetingwaitingroomentry_update" ON "__mj"."MeetingWaitingRoomEntry";

-- Entity: MJ: Meeting Waiting Room Entries | Operation: Update | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows]
CREATE POLICY "pol_rls_meetingwaitingroomentry_update" ON "__mj"."MeetingWaitingRoomEntry"
FOR UPDATE
USING (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]
                )
                OR (
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Waiting Room Entries - Host Writable Rows */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[]
                    AND (("MeetingID" IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR "MeetingID" IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND mp."Role" IN ('Host', 'CoHost') AND mp."BannedAt" IS NULL)))
                )
            )
        )
    ), FALSE)
)
WITH CHECK (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]
                )
                OR (
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Waiting Room Entries - Host Writable Rows */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[]
                    AND (("MeetingID" IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR "MeetingID" IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND mp."Role" IN ('Host', 'CoHost') AND mp."BannedAt" IS NULL)))
                )
            )
        )
    ), FALSE)
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingWaitingRoomEntry' AND p.polname = 'pol_rls_meetingwaitingroomentry_update';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingwaitingroomentry_update', '__mj', 'MeetingWaitingRoomEntry',
        '@mj-rls-rule-hash: 1403729733c636b0dc9fe199ff27a1eda5e798ed5393b375b7546a62fc0e6130 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows]'
    );
END $mj_rls_comment$;

DROP POLICY IF EXISTS "pol_rls_meetingwaitingroomentry_delete" ON "__mj"."MeetingWaitingRoomEntry";

-- Entity: MJ: Meeting Waiting Room Entries | Operation: Delete | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows]
CREATE POLICY "pol_rls_meetingwaitingroomentry_delete" ON "__mj"."MeetingWaitingRoomEntry"
FOR DELETE
USING (
    COALESCE((
        (EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'mj_rls_bypass') AND pg_has_role(current_user, 'mj_rls_bypass', 'MEMBER')) /* Bypass role: mj_rls_bypass */
        OR (
            NULLIF(current_setting('mj.user_id', true), '') IS NOT NULL
            AND (
                (
                    /* Role: d372ee5d-e56d-472c-b2e7-3d26b81548c1 (exempt — no filter) */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['d372ee5d-e56d-472c-b2e7-3d26b81548c1']::text[]
                )
                OR (
                    /* Roles: deafccec-6a37-ef11-86d4-000d3a4e707e, dfafccec-6a37-ef11-86d4-000d3a4e707e, e0afccec-6a37-ef11-86d4-000d3a4e707e | Filter: UI: Meeting Waiting Room Entries - Host Writable Rows */
                    string_to_array(LOWER(COALESCE(current_setting('mj.role_ids', true), '')), ',') && ARRAY['deafccec-6a37-ef11-86d4-000d3a4e707e', 'dfafccec-6a37-ef11-86d4-000d3a4e707e', 'e0afccec-6a37-ef11-86d4-000d3a4e707e']::text[]
                    AND (("MeetingID" IN (SELECT m."ID" FROM "__mj"."Meeting" m WHERE m."HostUserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END)) OR "MeetingID" IN (SELECT mp."MeetingID" FROM "__mj"."MeetingParticipant" mp WHERE mp."UserID" = (CASE WHEN NULLIF(current_setting('mj.user_id', true), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (NULLIF(current_setting('mj.user_id', true), ''))::uuid ELSE NULL END) AND mp."Role" IN ('Host', 'CoHost') AND mp."BannedAt" IS NULL)))
                )
            )
        )
    ), FALSE)
);

DO $mj_rls_comment$
DECLARE
    v_expr_md5 TEXT;
BEGIN
    SELECT md5(
        COALESCE(pg_catalog.pg_get_expr(p.polqual, p.polrelid), '') || E'\x1f' ||
        COALESCE(pg_catalog.pg_get_expr(p.polwithcheck, p.polrelid), '') || E'\x1f' ||
        p.polcmd::text || E'\x1f' ||
        p.polpermissive::text || E'\x1f' ||
        COALESCE(
            (SELECT string_agg(pg_catalog.pg_get_functiondef(fn.oid), E'\x1e' ORDER BY fn.oid)
             FROM pg_catalog.pg_proc fn
             WHERE fn.pronamespace = c.relnamespace
               AND fn.proname = 'fn_rls_' || regexp_replace(lower(c.relname), '[^a-z0-9_]', '_', 'g') || '_' ||
                   CASE p.polcmd WHEN 'r' THEN 'select' WHEN 'a' THEN 'insert' WHEN 'w' THEN 'update' WHEN 'd' THEN 'delete' ELSE p.polcmd::text END || '_check'),
            ''
        )
    )
    INTO v_expr_md5
    FROM pg_catalog.pg_policy p
    JOIN pg_catalog.pg_class c ON c.oid = p.polrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = '__mj' AND c.relname = 'MeetingWaitingRoomEntry' AND p.polname = 'pol_rls_meetingwaitingroomentry_delete';
    EXECUTE format(
        'COMMENT ON POLICY %I ON %I.%I IS %L',
        'pol_rls_meetingwaitingroomentry_delete', '__mj', 'MeetingWaitingRoomEntry',
        '@mj-rls-rule-hash: 1403729733c636b0dc9fe199ff27a1eda5e798ed5393b375b7546a62fc0e6130 | @mj-rls-expr-md5: ' || COALESCE(v_expr_md5, '') || ' | Exempt=[d372ee5d-e56d-472c-b2e7-3d26b81548c1] | Filtered=[deafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; dfafccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows; e0afccec-6a37-ef11-86d4-000d3a4e707e: UI: Meeting Waiting Room Entries - Host Writable Rows]'
    );
END $mj_rls_comment$;

ALTER VIEW IF EXISTS "__mj"."vwMeetingWaitingRoomEntries" SET (security_invoker = true, security_barrier = true);

DO $mj_rls_depviews$
DECLARE
    v_rec RECORD;
BEGIN
    FOR v_rec IN
        WITH RECURSIVE dep_views(view_oid) AS (
            SELECT DISTINCT rw.ev_class
            FROM pg_catalog.pg_depend d
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            JOIN pg_catalog.pg_class src ON src.oid = d.refobjid
            JOIN pg_catalog.pg_namespace src_ns ON src_ns.oid = src.relnamespace
            WHERE src_ns.nspname = '__mj'
              AND src.relname = 'MeetingWaitingRoomEntry'
              AND d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
            UNION
            SELECT DISTINCT rw.ev_class
            FROM dep_views dv
            JOIN pg_catalog.pg_depend d ON d.refobjid = dv.view_oid
            JOIN pg_catalog.pg_rewrite rw ON rw.oid = d.objid
            WHERE d.classid = 'pg_catalog.pg_rewrite'::regclass
              AND d.refclassid = 'pg_catalog.pg_class'::regclass
              AND d.deptype = 'n'
        )
        SELECT n.nspname AS schema_name, c.relname AS view_name
        FROM dep_views dv
        JOIN pg_catalog.pg_class c ON c.oid = dv.view_oid AND c.relkind = 'v'
        JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND c.relname NOT ILIKE '%_Unfiltered'
    LOOP
        EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', v_rec.schema_name, v_rec.view_name);
    END LOOP;
END $mj_rls_depviews$;

CREATE INDEX IF NOT EXISTS "idx_rls_meeting_hostuserid" ON "__mj"."Meeting" ("HostUserID");
CREATE INDEX IF NOT EXISTS "idx_rls_meetingparticipant_meetingid_userid_bannedat_role" ON "__mj"."MeetingParticipant" ("MeetingID", "UserID", "BannedAt", "Role");
CREATE INDEX IF NOT EXISTS "idx_rls_meetingwaitingroomentry_meetingid_meetingparticipantid" ON "__mj"."MeetingWaitingRoomEntry" ("MeetingID", "MeetingParticipantID");

-- ===================== HAND-FINISHED (spDeleteEntityWithCoreDependencies) =====================
CREATE OR REPLACE FUNCTION __mj."spDeleteEntityWithCoreDependencies"(p_entityid uuid)
 RETURNS SETOF record
 LANGUAGE plpgsql
AS $function$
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
        'Meeting.SourceEntityID',
        'MetadataOverride.EntityID',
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
        'EntityAccessPolicy.EntityID',
        'EntityAccessPolicy.SourceEntityID',
        'PrincipalGroupMember.PrincipalHierarchyEntityID',
        'PrincipalGroupMember.SourceEntityID',
        'RecordAccessGrant.EntityID',
        'RecordAccessGrant.SourceEntityID',
        'RecordHierarchyClosure.EntityID',
        'Brand.EntityID', 'CommunicationEndpoint.OwnerPrincipalEntityID',
        'EngagementEvent.PrincipalEntityID', 'EngagementEvent.SourceEntityID',
        'Graph.ScopeEntityID', 'PublicEndpoint.ResourceEntityID',
        'SplitTest.OwnerEntityID', 'SplitTestAssignment.EntityID',
        'Visitor.PrincipalEntityID', 'WorkflowEnrollment.SubjectEntityID',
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
    v_CommunicationSuppressionListIDs uuid[];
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
    v_CommunicationSuppressionListIDs := ARRAY(SELECT "ID" FROM __mj."CommunicationSuppressionList" WHERE "ListID" = ANY (v_ListIDs));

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
    UPDATE __mj."Meeting" SET "SourceEntityID" = NULL, "SourceRecordID" = NULL WHERE "SourceEntityID" = p_EntityID;
    UPDATE __mj."MetadataOverride" SET "EntityID" = NULL, "Status" = 'Orphaned', "ValidationErrorMessage" = 'Target entity was retired.', "LastCoreChangeDetectedAt" = NOW() WHERE "EntityID" = p_EntityID;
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
    UPDATE __mj."CommunicationSuppression" SET "CommunicationSuppressionListID" = NULL WHERE "CommunicationSuppressionListID" = ANY (v_CommunicationSuppressionListIDs);
    UPDATE __mj."SplitTest" SET "HoldoutListID" = NULL WHERE "HoldoutListID" = ANY (v_ListIDs);
    UPDATE __mj."SplitTestVariant" SET "TargetListID" = NULL WHERE "TargetListID" = ANY (v_ListIDs);
    UPDATE __mj."WorkflowEnrollment" SET "SourceListID" = NULL WHERE "SourceListID" = ANY (v_ListIDs);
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
    DELETE FROM __mj."CommunicationSuppressionList" WHERE "ListID" = ANY (v_ListIDs);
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

    -- Record access & hierarchy RLS substrate (purge SourceEntityID rows before unlinking PrincipalHierarchyEntityID)
    DELETE FROM __mj."EntityAccessPolicy" WHERE "EntityID" = p_EntityID OR "SourceEntityID" = p_EntityID;
    DELETE FROM __mj."PrincipalGroupMember" WHERE "SourceEntityID" = p_EntityID;
    UPDATE __mj."PrincipalGroupMember" SET "PrincipalHierarchyEntityID" = NULL WHERE "PrincipalHierarchyEntityID" = p_EntityID;
    DELETE FROM __mj."RecordAccessGrant" WHERE "EntityID" = p_EntityID OR "SourceEntityID" = p_EntityID;
    DELETE FROM __mj."RecordHierarchyClosure" WHERE "EntityID" = p_EntityID;

    -- Marketing Core Primitives & MJ Pages
    UPDATE __mj."Brand" SET "EntityID" = NULL, "RecordID" = NULL WHERE "EntityID" = p_EntityID;
    UPDATE __mj."CommunicationEndpoint" SET "OwnerPrincipalEntityID" = NULL, "OwnerPrincipalRecordID" = NULL WHERE "OwnerPrincipalEntityID" = p_EntityID;
    UPDATE __mj."EngagementEvent" SET "PrincipalEntityID" = NULL, "PrincipalRecordID" = NULL WHERE "PrincipalEntityID" = p_EntityID;
    UPDATE __mj."EngagementEvent" SET "SourceEntityID" = NULL, "SourceRecordID" = NULL WHERE "SourceEntityID" = p_EntityID;
    UPDATE __mj."Graph" SET "ScopeEntityID" = NULL, "ScopeRecordID" = NULL WHERE "ScopeEntityID" = p_EntityID;
    UPDATE __mj."SplitTest" SET "OwnerEntityID" = NULL, "OwnerRecordID" = NULL WHERE "OwnerEntityID" = p_EntityID;
    UPDATE __mj."Visitor" SET "PrincipalEntityID" = NULL, "PrincipalRecordID" = NULL WHERE "PrincipalEntityID" = p_EntityID;
    DELETE FROM __mj."PublicEndpoint" WHERE "ResourceEntityID" = p_EntityID;
    DELETE FROM __mj."SplitTestAssignment" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."WorkflowEnrollment" WHERE "SubjectEntityID" = p_EntityID;

    -- The entity's own fields, then the entity
    DELETE FROM __mj."EntityField" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."Entity" WHERE "ID" = p_EntityID;

END
$function$;
GRANT EXECUTE ON FUNCTION __mj."spDeleteEntityWithCoreDependencies"(uuid) TO "cdp_Developer", "cdp_Integration";
