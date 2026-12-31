-- ============================================================================
-- MemberJunction PostgreSQL Migration — V202612300205__v6.3.x__Unified_Scheduling_And_Booking.sql
-- Split-and-regenerate with INLINE NATIVE CodeGen baking: hand-written DDL transpiled
-- (AST dialect), metadata DML inline, and CodeGen objects (views/sprocs/triggers/grants)
-- baked natively from `mj codegen`. Applies standalone via `mj migrate` — no deploy codegen.
-- ============================================================================

-- None required: UUID defaults use the built-in gen_random_uuid() (PostgreSQL 13+).
CREATE SCHEMA IF NOT EXISTS __mj;
SET search_path TO __mj, public;
SET standard_conforming_strings = on;

/* ============================================================================= */
/* MemberJunction Unified Multi-Account Availability, Governed AI Agent */
/* Scheduling & MJ Pages Public/Team Booking Links (/book/{profile}/{event}) */
/* Target file: migrations/v6/V202612300205__v6.3.x__Unified_Scheduling_And_Booking.sql */
/* Paired PG:   migrations-pg/v6/V202612300205__v6.3.x__Unified_Scheduling_And_Booking.pg.sql */
/*              (generated deterministically via `mj migrate convert --split --bake-codegen`) */
/* Scope (Lean 7-Table Core Scheduling & Booking Schema): */
/*   1. CalendarAvailabilityAccount      (MJ: Calendar Availability Accounts) */
/*   2. CalendarAvailabilityProjection   (MJ: Calendar Availability Projections — zero-title stored busy projection) */
/*   3. AvailabilitySchedule             (MJ: Availability Schedules) */
/*   4. SchedulingHostPool               (MJ: Scheduling Host Pools) */
/*   5. SchedulingHostPoolMember         (MJ: Scheduling Host Pool Members — explicit per-host consent + policy revision) */
/*   6. SchedulingEventType              (MJ: Scheduling Event Types — /book/{profile}/{event}) */
/*   7. SchedulingBooking                (MJ: Scheduling Bookings — atomic holds, DST anchors, risk verification, rev-bound tokens) */
/*   8. PublicEndpoint.ResourceType      CHECK extended to include 'Booking' */
/* Conventions (migrations/CLAUDE.md): */
/*   * Plain DDL + sp_addextendedproperty only (no existence guards). */
/*   * Every NVARCHAR column declares COLLATE SQL_Latin1_General_CP1_CI_AS. */
/*   * __mj_CreatedAt / __mj_UpdatedAt and single-column FK indexes are owned by CodeGen. */
/* ============================================================================= */
/* 1. CalendarAvailabilityAccount (MJ: Calendar Availability Accounts) */
CREATE TABLE __mj."CalendarAvailabilityAccount" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "OwnerUserID" UUID NOT NULL,
  "UserConnectedAccountID" UUID NULL,
  "InboxAccountID" UUID NULL,
  "ProviderKey" VARCHAR(64) NOT NULL DEFAULT (
    'LocalJson'
  ),
  "AccountIdentifier" VARCHAR(255) NOT NULL,
  "CalendarID" VARCHAR(255) NOT NULL DEFAULT (
    'primary'
  ),
  "DisplayName" VARCHAR(200) NOT NULL,
  "IncludeInFreeBusy" BOOLEAN NOT NULL DEFAULT TRUE,
  "AvailabilityScope" VARCHAR(20) NOT NULL DEFAULT (
    'Both'
  ),
  "ConflictCheckOnly" BOOLEAN NOT NULL DEFAULT FALSE,
  "IsDefaultWriteTarget" BOOLEAN NOT NULL DEFAULT FALSE,
  "BlockTentative" BOOLEAN NOT NULL DEFAULT TRUE,
  "BlockWorkingElsewhere" BOOLEAN NOT NULL DEFAULT FALSE,
  "ShadowSyncConfigJSON" TEXT NULL,
  "HealthStatus" VARCHAR(20) NOT NULL DEFAULT (
    'Healthy'
  ),
  "LastSyncedAt" TIMESTAMPTZ NULL,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Active'
  ),
  CONSTRAINT "PK_CalendarAvailabilityAccount" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_CalendarAvailabilityAccount_Owner_Acct_Cal" UNIQUE NULLS NOT DISTINCT (
    "OwnerUserID",
    "ProviderKey",
    "AccountIdentifier",
    "CalendarID"
  ),
  CONSTRAINT "FK_CalendarAvailabilityAccount_OwnerUser" FOREIGN KEY ("OwnerUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_CalendarAvailabilityAccount_UserConnectedAccount" FOREIGN KEY ("UserConnectedAccountID") REFERENCES __mj."UserConnectedAccount" (
    "ID"
  ),
  CONSTRAINT "FK_CalendarAvailabilityAccount_InboxAccount" FOREIGN KEY ("InboxAccountID") REFERENCES __mj."InboxAccount" (
    "ID"
  ),
  CONSTRAINT "CK_CalendarAvailabilityAccount_ProviderKey" CHECK ("ProviderKey" IN ('MSGraph', 'Google', 'CalDAV', 'LocalJson')),
  CONSTRAINT "CK_CalendarAvailabilityAccount_AvailabilityScope" CHECK ("AvailabilityScope" IN ('Both', 'PublicOnly', 'OwnerOnly')),
  CONSTRAINT "CK_CalendarAvailabilityAccount_HealthStatus" CHECK ("HealthStatus" IN ('Healthy', 'Stale', 'TokenExpired', 'Error')),
  CONSTRAINT "CK_CalendarAvailabilityAccount_Status" CHECK ("Status" IN ('Active', 'Paused', 'Disconnected')),
  CONSTRAINT "CK_CalendarAvailabilityAccount_ConflictOnlyWrite" CHECK ("ConflictCheckOnly" = FALSE OR "IsDefaultWriteTarget" = FALSE)
);

/* 2. CalendarAvailabilityProjection (MJ: Calendar Availability Projections) */
CREATE TABLE __mj."CalendarAvailabilityProjection" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "OwnerUserID" UUID NOT NULL,
  "AvailabilityAccountID" UUID NOT NULL,
  "StartAt" TIMESTAMPTZ NOT NULL,
  "EndAt" TIMESTAMPTZ NOT NULL,
  "BusyStatus" VARCHAR(20) NOT NULL DEFAULT (
    'Busy'
  ),
  "AvailabilityScope" VARCHAR(20) NOT NULL DEFAULT (
    'Both'
  ),
  "SourceHash" VARCHAR(64) NOT NULL,
  "ProjectedAt" TIMESTAMPTZ NOT NULL DEFAULT (
    NOW()
  ),
  CONSTRAINT "PK_CalendarAvailabilityProjection" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_CalendarAvailabilityProjection_Acct_Source" UNIQUE NULLS NOT DISTINCT (
    "AvailabilityAccountID",
    "SourceHash"
  ),
  CONSTRAINT "FK_CalendarAvailabilityProjection_OwnerUser" FOREIGN KEY ("OwnerUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_CalendarAvailabilityProjection_AvailabilityAccount" FOREIGN KEY ("AvailabilityAccountID") REFERENCES __mj."CalendarAvailabilityAccount" (
    "ID"
  ) ON DELETE CASCADE,
  CONSTRAINT "CK_CalendarAvailabilityProjection_BusyStatus" CHECK ("BusyStatus" IN ('Busy', 'Tentative', 'OOO', 'Unverified')),
  CONSTRAINT "CK_CalendarAvailabilityProjection_AvailabilityScope" CHECK ("AvailabilityScope" IN ('Both', 'PublicOnly', 'OwnerOnly')),
  CONSTRAINT "CK_CalendarAvailabilityProjection_Window" CHECK ("EndAt" > "StartAt")
);

CREATE INDEX "IX_CalendarAvailabilityProjection_Owner_Window" ON __mj."CalendarAvailabilityProjection"("OwnerUserID", "StartAt", "EndAt");

/* 3. AvailabilitySchedule (MJ: Availability Schedules) */
CREATE TABLE __mj."AvailabilitySchedule" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "OwnerUserID" UUID NOT NULL,
  "Name" VARCHAR(150) NOT NULL,
  "TimeZone" VARCHAR(100) NOT NULL DEFAULT (
    'America/Chicago'
  ),
  "WeekStartsOn" SMALLINT NOT NULL DEFAULT (
    0
  ),
  "IsDefault" BOOLEAN NOT NULL DEFAULT FALSE,
  "MaxBookingsPerDay" INT NULL,
  "MaxBookingsPerWeek" INT NULL,
  "WeeklyWindowsJSON" TEXT NOT NULL,
  "DateOverridesJSON" TEXT NULL,
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Active'
  ),
  CONSTRAINT "PK_AvailabilitySchedule" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_AvailabilitySchedule_Owner_Name" UNIQUE NULLS NOT DISTINCT (
    "OwnerUserID",
    "Name"
  ),
  CONSTRAINT "FK_AvailabilitySchedule_OwnerUser" FOREIGN KEY ("OwnerUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "CK_AvailabilitySchedule_WeekStartsOn" CHECK ("WeekStartsOn" >= 0 AND "WeekStartsOn" <= 6),
  CONSTRAINT "CK_AvailabilitySchedule_MaxBookingsPerDay" CHECK ("MaxBookingsPerDay" > 0),
  CONSTRAINT "CK_AvailabilitySchedule_MaxBookingsPerWeek" CHECK ("MaxBookingsPerWeek" > 0),
  CONSTRAINT "CK_AvailabilitySchedule_Status" CHECK ("Status" IN ('Active', 'Archived'))
);

/* 4. SchedulingHostPool (MJ: Scheduling Host Pools) */
CREATE TABLE __mj."SchedulingHostPool" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "OwnerUserID" UUID NOT NULL,
  "Name" VARCHAR(150) NOT NULL,
  "Description" VARCHAR(500) NULL,
  "HostMode" VARCHAR(20) NOT NULL DEFAULT (
    'OneOnOne'
  ),
  "DistributionPolicy" VARCHAR(20) NOT NULL DEFAULT (
    'Balanced'
  ),
  "FairnessWindowDays" INT NOT NULL DEFAULT (
    30
  ),
  "PolicyRevision" INT NOT NULL DEFAULT (
    1
  ),
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Active'
  ),
  CONSTRAINT "PK_SchedulingHostPool" PRIMARY KEY ("ID"),
  CONSTRAINT "FK_SchedulingHostPool_OwnerUser" FOREIGN KEY ("OwnerUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "CK_SchedulingHostPool_HostMode" CHECK ("HostMode" IN ('OneOnOne', 'Collective', 'RoundRobin')),
  CONSTRAINT "CK_SchedulingHostPool_DistributionPolicy" CHECK ("DistributionPolicy" IN ('Balanced', 'Weighted', 'Priority')),
  CONSTRAINT "CK_SchedulingHostPool_FairnessWindowDays" CHECK ("FairnessWindowDays" >= 1 AND "FairnessWindowDays" <= 365),
  CONSTRAINT "CK_SchedulingHostPool_PolicyRevision" CHECK ("PolicyRevision" >= 1),
  CONSTRAINT "CK_SchedulingHostPool_Status" CHECK ("Status" IN ('Active', 'Paused', 'Archived'))
);

/* 5. SchedulingHostPoolMember (MJ: Scheduling Host Pool Members) */
CREATE TABLE __mj."SchedulingHostPoolMember" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "HostPoolID" UUID NOT NULL,
  "UserID" UUID NOT NULL,
  "HostRole" VARCHAR(20) NOT NULL DEFAULT (
    'PoolMember'
  ),
  "WriteAvailabilityAccountID" UUID NULL,
  "AvailabilityScheduleID" UUID NULL,
  "Weight" INT NOT NULL DEFAULT (
    1
  ),
  "Priority" INT NOT NULL DEFAULT (
    100
  ),
  "ConsentStatus" VARCHAR(20) NOT NULL DEFAULT (
    'Pending'
  ),
  "ConsentedPolicyRevision" INT NULL,
  "ConsentedAt" TIMESTAMPTZ NULL,
  "LastAssignedAt" TIMESTAMPTZ NULL,
  "ColdStartBaselineCount" INT NOT NULL DEFAULT (
    0
  ),
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Active'
  ),
  CONSTRAINT "PK_SchedulingHostPoolMember" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_SchedulingHostPoolMember_Pool_User" UNIQUE NULLS NOT DISTINCT (
    "HostPoolID",
    "UserID"
  ),
  CONSTRAINT "FK_SchedulingHostPoolMember_HostPool" FOREIGN KEY ("HostPoolID") REFERENCES __mj."SchedulingHostPool" (
    "ID"
  ) ON DELETE CASCADE,
  CONSTRAINT "FK_SchedulingHostPoolMember_User" FOREIGN KEY ("UserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_SchedulingHostPoolMember_WriteAccount" FOREIGN KEY ("WriteAvailabilityAccountID") REFERENCES __mj."CalendarAvailabilityAccount" (
    "ID"
  ),
  CONSTRAINT "FK_SchedulingHostPoolMember_Schedule" FOREIGN KEY ("AvailabilityScheduleID") REFERENCES __mj."AvailabilitySchedule" (
    "ID"
  ),
  CONSTRAINT "CK_SchedulingHostPoolMember_HostRole" CHECK ("HostRole" IN ('Organizer', 'RequiredHost', 'PoolMember')),
  CONSTRAINT "CK_SchedulingHostPoolMember_Weight" CHECK ("Weight" >= 1 AND "Weight" <= 100),
  CONSTRAINT "CK_SchedulingHostPoolMember_Priority" CHECK ("Priority" >= 1 AND "Priority" <= 1000),
  CONSTRAINT "CK_SchedulingHostPoolMember_ConsentStatus" CHECK ("ConsentStatus" IN ('Pending', 'Accepted', 'Revoked')),
  CONSTRAINT "CK_SchedulingHostPoolMember_ConsentedPolicyRevision" CHECK ("ConsentedPolicyRevision" >= 1),
  CONSTRAINT "CK_SchedulingHostPoolMember_ColdStartBaselineCount" CHECK ("ColdStartBaselineCount" >= 0),
  CONSTRAINT "CK_SchedulingHostPoolMember_Status" CHECK ("Status" IN ('Active', 'Paused', 'Removed'))
);

/* 6. SchedulingEventType (MJ: Scheduling Event Types) */
CREATE TABLE __mj."SchedulingEventType" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "OwnerUserID" UUID NOT NULL,
  "HostPoolID" UUID NOT NULL,
  "DefaultScheduleID" UUID NULL,
  "PublicEndpointID" UUID NULL,
  "ProfileSlug" VARCHAR(100) NOT NULL,
  "EventSlug" VARCHAR(100) NOT NULL,
  "Name" VARCHAR(200) NOT NULL,
  "Description" VARCHAR(1000) NULL,
  "HostMode" VARCHAR(20) NOT NULL DEFAULT (
    'OneOnOne'
  ),
  "DefaultDurationMinutes" INT NOT NULL DEFAULT (
    30
  ),
  "AllowedDurationsJSON" VARCHAR(200) NOT NULL DEFAULT (
    '[30]'
  ),
  "StartIncrementMinutes" INT NOT NULL DEFAULT (
    15
  ),
  "BufferBeforeMinutes" INT NOT NULL DEFAULT (
    0
  ),
  "BufferAfterMinutes" INT NOT NULL DEFAULT (
    0
  ),
  "MinimumNoticeMinutes" INT NOT NULL DEFAULT (
    60
  ),
  "RollingHorizonDays" INT NOT NULL DEFAULT (
    30
  ),
  "MaxBookingsPerDay" INT NULL,
  "MaxBookingsPerWeek" INT NULL,
  "LocationMode" VARCHAR(30) NOT NULL DEFAULT (
    'AutoConference'
  ),
  "LocationDetails" VARCHAR(500) NULL,
  "VerificationPolicy" VARCHAR(20) NOT NULL DEFAULT (
    'RiskBased'
  ),
  "AllowGuests" BOOLEAN NOT NULL DEFAULT FALSE,
  "MaxAdditionalGuests" INT NOT NULL DEFAULT (
    0
  ),
  "AllowReschedule" BOOLEAN NOT NULL DEFAULT TRUE,
  "AllowCancel" BOOLEAN NOT NULL DEFAULT TRUE,
  "ChangeNoticeMinutes" INT NOT NULL DEFAULT (
    60
  ),
  "InlineQuestionsJSON" TEXT NULL,
  "LinkedFormID" UUID NULL,
  "PolicyRevision" INT NOT NULL DEFAULT (
    1
  ),
  "Status" VARCHAR(20) NOT NULL DEFAULT (
    'Published'
  ),
  CONSTRAINT "PK_SchedulingEventType" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_SchedulingEventType_Profile_Event" UNIQUE NULLS NOT DISTINCT (
    "ProfileSlug",
    "EventSlug"
  ),
  CONSTRAINT "FK_SchedulingEventType_OwnerUser" FOREIGN KEY ("OwnerUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_SchedulingEventType_HostPool" FOREIGN KEY ("HostPoolID") REFERENCES __mj."SchedulingHostPool" (
    "ID"
  ),
  CONSTRAINT "FK_SchedulingEventType_DefaultSchedule" FOREIGN KEY ("DefaultScheduleID") REFERENCES __mj."AvailabilitySchedule" (
    "ID"
  ),
  CONSTRAINT "FK_SchedulingEventType_PublicEndpoint" FOREIGN KEY ("PublicEndpointID") REFERENCES __mj."PublicEndpoint" (
    "ID"
  ),
  CONSTRAINT "CK_SchedulingEventType_HostMode" CHECK ("HostMode" IN ('OneOnOne', 'Collective', 'RoundRobin')),
  CONSTRAINT "CK_SchedulingEventType_DefaultDurationMinutes" CHECK ("DefaultDurationMinutes" >= 5 AND "DefaultDurationMinutes" <= 480),
  CONSTRAINT "CK_SchedulingEventType_StartIncrementMinutes" CHECK ("StartIncrementMinutes" >= 5 AND "StartIncrementMinutes" <= 120),
  CONSTRAINT "CK_SchedulingEventType_BufferBeforeMinutes" CHECK ("BufferBeforeMinutes" >= 0 AND "BufferBeforeMinutes" <= 180),
  CONSTRAINT "CK_SchedulingEventType_BufferAfterMinutes" CHECK ("BufferAfterMinutes" >= 0 AND "BufferAfterMinutes" <= 180),
  CONSTRAINT "CK_SchedulingEventType_MinimumNoticeMinutes" CHECK ("MinimumNoticeMinutes" >= 0),
  CONSTRAINT "CK_SchedulingEventType_RollingHorizonDays" CHECK ("RollingHorizonDays" >= 1 AND "RollingHorizonDays" <= 365),
  CONSTRAINT "CK_SchedulingEventType_MaxBookingsPerDay" CHECK ("MaxBookingsPerDay" > 0),
  CONSTRAINT "CK_SchedulingEventType_MaxBookingsPerWeek" CHECK ("MaxBookingsPerWeek" > 0),
  CONSTRAINT "CK_SchedulingEventType_LocationMode" CHECK ("LocationMode" IN ('AutoConference', 'Teams', 'GoogleMeet', 'MJMeet', 'InPerson', 'Phone', 'Custom')),
  CONSTRAINT "CK_SchedulingEventType_VerificationPolicy" CHECK ("VerificationPolicy" IN ('RiskBased', 'AlwaysVerify', 'RequestOnly')),
  CONSTRAINT "CK_SchedulingEventType_MaxAdditionalGuests" CHECK ("MaxAdditionalGuests" >= 0 AND "MaxAdditionalGuests" <= 10),
  CONSTRAINT "CK_SchedulingEventType_ChangeNoticeMinutes" CHECK ("ChangeNoticeMinutes" >= 0),
  CONSTRAINT "CK_SchedulingEventType_PolicyRevision" CHECK ("PolicyRevision" >= 1),
  CONSTRAINT "CK_SchedulingEventType_Status" CHECK ("Status" IN ('Draft', 'Published', 'Paused', 'Archived'))
);

/* 7. SchedulingBooking (MJ: Scheduling Bookings) */
CREATE TABLE __mj."SchedulingBooking" (
  "ID" UUID NOT NULL DEFAULT (
    GEN_RANDOM_UUID()
  ),
  "EventTypeID" UUID NULL,
  "HostPoolID" UUID NULL,
  "OrganizerUserID" UUID NOT NULL,
  "AssignedHostUserIDsJSON" TEXT NOT NULL,
  "WriteAvailabilityAccountID" UUID NULL,
  "Title" VARCHAR(255) NOT NULL,
  "StartAt" TIMESTAMPTZ NOT NULL,
  "EndAt" TIMESTAMPTZ NOT NULL,
  "ProtectedStartAt" TIMESTAMPTZ NOT NULL,
  "ProtectedEndAt" TIMESTAMPTZ NOT NULL,
  "AnchorTimeZone" VARCHAR(100) NOT NULL,
  "LocalStart" VARCHAR(32) NOT NULL,
  "BookingOffsetMinutes" INT NOT NULL,
  "HostLocalDate" VARCHAR(10) NOT NULL,
  "InviteeName" VARCHAR(200) NOT NULL,
  "InviteeEmail" VARCHAR(255) NOT NULL,
  "InviteeTimeZone" VARCHAR(100) NOT NULL DEFAULT (
    'UTC'
  ),
  "AdditionalGuestsJSON" TEXT NULL,
  "IntakeAnswersJSON" TEXT NULL,
  "DurationMinutes" INT NOT NULL,
  "Origin" VARCHAR(30) NOT NULL DEFAULT (
    'PublicBooking'
  ),
  "OperationKey" VARCHAR(128) NOT NULL,
  "Status" VARCHAR(30) NOT NULL DEFAULT (
    'Held'
  ),
  "RiskLevel" VARCHAR(20) NOT NULL DEFAULT (
    'Low'
  ),
  "VerificationStatus" VARCHAR(20) NOT NULL DEFAULT (
    'NotRequired'
  ),
  "VerificationCodeHash" VARCHAR(128) NULL,
  "HoldExpiresAt" TIMESTAMPTZ NULL,
  "ExternalEventID" VARCHAR(500) NULL,
  "ICalUID" VARCHAR(500) NULL,
  "ConferenceURL" VARCHAR(1000) NULL,
  "ConferenceStatus" VARCHAR(30) NOT NULL DEFAULT (
    'NotApplicable'
  ),
  "CancellationReason" VARCHAR(500) NULL,
  "Revision" INT NOT NULL DEFAULT (
    1
  ),
  CONSTRAINT "PK_SchedulingBooking" PRIMARY KEY ("ID"),
  CONSTRAINT "UQ_SchedulingBooking_OperationKey" UNIQUE NULLS NOT DISTINCT (
    "OperationKey"
  ),
  CONSTRAINT "FK_SchedulingBooking_EventType" FOREIGN KEY ("EventTypeID") REFERENCES __mj."SchedulingEventType" (
    "ID"
  ),
  CONSTRAINT "FK_SchedulingBooking_HostPool" FOREIGN KEY ("HostPoolID") REFERENCES __mj."SchedulingHostPool" (
    "ID"
  ),
  CONSTRAINT "FK_SchedulingBooking_OrganizerUser" FOREIGN KEY ("OrganizerUserID") REFERENCES __mj."User" (
    "ID"
  ),
  CONSTRAINT "FK_SchedulingBooking_WriteAccount" FOREIGN KEY ("WriteAvailabilityAccountID") REFERENCES __mj."CalendarAvailabilityAccount" (
    "ID"
  ),
  CONSTRAINT "CK_SchedulingBooking_Window" CHECK ("EndAt" > "StartAt"
  AND "ProtectedEndAt" >= "EndAt"
  AND "ProtectedStartAt" <= "StartAt"),
  CONSTRAINT "CK_SchedulingBooking_DurationMinutes" CHECK ("DurationMinutes" >= 5 AND "DurationMinutes" <= 480),
  CONSTRAINT "CK_SchedulingBooking_Origin" CHECK ("Origin" IN ('PublicBooking', 'InboxScheduler', 'AgentAction', 'TimePoll')),
  CONSTRAINT "CK_SchedulingBooking_Status" CHECK ("Status" IN (
    'Held',
    'PendingVerification',
    'Confirming',
    'Confirmed',
    'Rescheduled',
    'Cancelled',
    'Expired',
    'Failed'
  )),
  CONSTRAINT "CK_SchedulingBooking_RiskLevel" CHECK ("RiskLevel" IN ('Low', 'Elevated', 'High')),
  CONSTRAINT "CK_SchedulingBooking_VerificationStatus" CHECK ("VerificationStatus" IN ('NotRequired', 'Pending', 'Verified', 'Failed')),
  CONSTRAINT "CK_SchedulingBooking_ConferenceStatus" CHECK ("ConferenceStatus" IN ('NotApplicable', 'Provisioned', 'PendingRetry', 'Failed')),
  CONSTRAINT "CK_SchedulingBooking_Revision" CHECK ("Revision" >= 1)
);

CREATE INDEX "IX_SchedulingBooking_Organizer_Window" ON __mj."SchedulingBooking"("OrganizerUserID", "Status", "ProtectedStartAt", "ProtectedEndAt");

CREATE INDEX "IX_SchedulingBooking_Event_HostDate" ON __mj."SchedulingBooking"("EventTypeID", "HostLocalDate", "Status");

/* 8. Extend PublicEndpoint.ResourceType CHECK constraint to support 'Booking' */
DO $$
DECLARE
  v_rel regclass := to_regclass('__mj."PublicEndpoint"');
  v_con name;
BEGIN
  SELECT conname INTO v_con
  FROM pg_catalog.pg_constraint
  WHERE conrelid = v_rel
    AND conname IN ('CK_PublicEndpoint_ResourceType', 'ck_publicendpoint_resourcetype')
  ORDER BY CASE WHEN conname = 'CK_PublicEndpoint_ResourceType' THEN 0 ELSE 1 END
  LIMIT 1;
  IF v_con IS NULL THEN
    RAISE EXCEPTION 'constraint "%" (or "%") of relation % does not exist', 'CK_PublicEndpoint_ResourceType', 'ck_publicendpoint_resourcetype', COALESCE(v_rel::text, '__mj."PublicEndpoint"');
  END IF;
  EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', v_rel, v_con);
END $$;

ALTER TABLE __mj."PublicEndpoint"
  ADD CONSTRAINT "CK_PublicEndpoint_ResourceType" CHECK ("ResourceType" IN ('Form', 'Checkout', 'Page', 'Widget', 'Interview', 'Booking', 'Other'));

COMMENT ON TABLE __mj."CalendarAvailabilityAccount" IS 'Per-user connected calendar availability rules controlling unified multi-account free/busy inclusion, colleague vs. public scope, booking write eligibility, and optional shadow sync configuration.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."ProviderKey" IS 'Calendar provider key: MSGraph, Google, CalDAV, or LocalJson.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."AccountIdentifier" IS 'Provider mailbox or account identifier used for calendar operations.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."CalendarID" IS 'Calendar identifier within the provider account (default primary).';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."DisplayName" IS 'Human-friendly label for this calendar account (visible only to the owner).';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."IncludeInFreeBusy" IS 'Whether this calendar contributes privacy-stripped busy blocks to unified free/busy calculations.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."AvailabilityScope" IS 'Controls who may include this account in free/busy checks: Both (colleagues and public links), PublicOnly (hides cadence from internal colleagues), or OwnerOnly.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."ConflictCheckOnly" IS 'When true, calendar is used strictly for busy conflict checks and never accepts booking writes.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."IsDefaultWriteTarget" IS 'Marks this calendar as the owner default write target for newly scheduled events.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."BlockTentative" IS 'When true, Tentative events are projected as busy blocks.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."BlockWorkingElsewhere" IS 'When true, Working Elsewhere events are projected as busy blocks.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."ShadowSyncConfigJSON" IS 'Optional JSON configuration for opt-in Phase 5 busy-block shadow sync targeting another calendar account.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."HealthStatus" IS 'Current synchronization health of the calendar source: Healthy, Stale, TokenExpired, or Error.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."LastSyncedAt" IS 'UTC timestamp when this account last refreshed its stored busy projection.';

COMMENT ON COLUMN __mj."CalendarAvailabilityAccount"."Status" IS 'Lifecycle status of this availability account: Active, Paused, or Disconnected.';

COMMENT ON TABLE __mj."CalendarAvailabilityProjection" IS 'Privacy-stripped stored busy projection windows (StartAt, EndAt, BusyStatus) refreshed on sync so public booking endpoints never call external calendar APIs live and never expose event titles or attendees.';

COMMENT ON COLUMN __mj."CalendarAvailabilityProjection"."StartAt" IS 'UTC start instant of the projected busy window.';

COMMENT ON COLUMN __mj."CalendarAvailabilityProjection"."EndAt" IS 'UTC end instant of the projected busy window.';

COMMENT ON COLUMN __mj."CalendarAvailabilityProjection"."BusyStatus" IS 'Normalized free/busy status: Busy, Tentative, OOO, or Unverified.';

COMMENT ON COLUMN __mj."CalendarAvailabilityProjection"."AvailabilityScope" IS 'Inherited scope from the source CalendarAvailabilityAccount (Both, PublicOnly, or OwnerOnly).';

COMMENT ON COLUMN __mj."CalendarAvailabilityProjection"."SourceHash" IS 'Opaque SHA-256 hash identifying the source occurrence for idempotent upsert without storing external event IDs or titles.';

COMMENT ON COLUMN __mj."CalendarAvailabilityProjection"."ProjectedAt" IS 'UTC timestamp when this projection row was last written.';

COMMENT ON TABLE __mj."AvailabilitySchedule" IS 'Reusable per-user working-hours schedules with IANA timezone, weekly availability windows, date overrides, and daily/weekly booking caps.';

COMMENT ON COLUMN __mj."AvailabilitySchedule"."Name" IS 'Display name of this availability schedule.';

COMMENT ON COLUMN __mj."AvailabilitySchedule"."TimeZone" IS 'Authoritative IANA timezone identifier for evaluating working windows and date caps.';

COMMENT ON COLUMN __mj."AvailabilitySchedule"."WeekStartsOn" IS 'First day of week (0 = Sunday through 6 = Saturday).';

COMMENT ON COLUMN __mj."AvailabilitySchedule"."IsDefault" IS 'Whether this schedule is the owner default.';

COMMENT ON COLUMN __mj."AvailabilitySchedule"."MaxBookingsPerDay" IS 'Optional maximum confirmed bookings allowed per host local day.';

COMMENT ON COLUMN __mj."AvailabilitySchedule"."MaxBookingsPerWeek" IS 'Optional maximum confirmed bookings allowed per host local week.';

COMMENT ON COLUMN __mj."AvailabilitySchedule"."WeeklyWindowsJSON" IS 'Typed JSON array of weekly working-hour intervals in local wall-clock time.';

COMMENT ON COLUMN __mj."AvailabilitySchedule"."DateOverridesJSON" IS 'Optional typed JSON array of date-specific closed or replacement working windows.';

COMMENT ON COLUMN __mj."AvailabilitySchedule"."Status" IS 'Lifecycle status: Active or Archived.';

COMMENT ON TABLE __mj."SchedulingHostPool" IS 'Host pool grouping one or more consenting MJ users for OneOnOne, Collective, or RoundRobin scheduling.';

COMMENT ON COLUMN __mj."SchedulingHostPool"."Name" IS 'Human-friendly name of the scheduling host pool.';

COMMENT ON COLUMN __mj."SchedulingHostPool"."Description" IS 'Optional description of this host pool purpose.';

COMMENT ON COLUMN __mj."SchedulingHostPool"."HostMode" IS 'Allocation mode: OneOnOne, Collective (all hosts free), or RoundRobin (union of available hosts).';

COMMENT ON COLUMN __mj."SchedulingHostPool"."DistributionPolicy" IS 'RoundRobin assignment strategy: Balanced, Weighted, or Priority.';

COMMENT ON COLUMN __mj."SchedulingHostPool"."FairnessWindowDays" IS 'Rolling lookback window in days used to compute RoundRobin fairness load.';

COMMENT ON COLUMN __mj."SchedulingHostPool"."PolicyRevision" IS 'Monotonic policy revision; incrementing this invalidates member consents until hosts re-accept.';

COMMENT ON COLUMN __mj."SchedulingHostPool"."Status" IS 'Lifecycle status: Active, Paused, or Archived.';

COMMENT ON TABLE __mj."SchedulingHostPoolMember" IS 'Membership row linking an MJ user to a SchedulingHostPool with explicit per-host consent status and consented policy revision.';

COMMENT ON COLUMN __mj."SchedulingHostPoolMember"."HostRole" IS 'Role in the pool: Organizer, RequiredHost, or PoolMember.';

COMMENT ON COLUMN __mj."SchedulingHostPoolMember"."Weight" IS 'Relative assignment weight for Weighted RoundRobin distribution.';

COMMENT ON COLUMN __mj."SchedulingHostPoolMember"."Priority" IS 'Priority rank for Priority distribution and deterministic tie-breaking (lower value = higher priority).';

COMMENT ON COLUMN __mj."SchedulingHostPoolMember"."ConsentStatus" IS 'Explicit per-host consent status: Pending, Accepted, or Revoked. Unconsented hosts are never exposed in availability or booking.';

COMMENT ON COLUMN __mj."SchedulingHostPoolMember"."ConsentedPolicyRevision" IS 'Host pool policy revision that this member explicitly consented to; must match HostPool.PolicyRevision to be eligible.';

COMMENT ON COLUMN __mj."SchedulingHostPoolMember"."ConsentedAt" IS 'UTC timestamp when the member accepted consent for the current policy revision.';

COMMENT ON COLUMN __mj."SchedulingHostPoolMember"."LastAssignedAt" IS 'UTC timestamp of the most recent confirmed RoundRobin assignment for this host.';

COMMENT ON COLUMN __mj."SchedulingHostPoolMember"."ColdStartBaselineCount" IS 'Cold-start baseline load seeded at pool average when a host joins or returns from OOO to avoid Day-1 lead flooding.';

COMMENT ON COLUMN __mj."SchedulingHostPoolMember"."Status" IS 'Membership status: Active, Paused, or Removed.';

COMMENT ON TABLE __mj."SchedulingEventType" IS 'Publishable booking event type served at /book/{profile}/{event} and embeddable via MJ Pages islands with durations, buffers, caps, risk-based verification, and optional MJ Forms intake.';

COMMENT ON COLUMN __mj."SchedulingEventType"."ProfileSlug" IS 'URL profile segment in /book/{profile}/{event}.';

COMMENT ON COLUMN __mj."SchedulingEventType"."EventSlug" IS 'URL event segment in /book/{profile}/{event}.';

COMMENT ON COLUMN __mj."SchedulingEventType"."Name" IS 'Public display title of the booking event type.';

COMMENT ON COLUMN __mj."SchedulingEventType"."Description" IS 'Public description shown to booking visitors.';

COMMENT ON COLUMN __mj."SchedulingEventType"."HostMode" IS 'Booking host mode: OneOnOne, Collective, or RoundRobin.';

COMMENT ON COLUMN __mj."SchedulingEventType"."DefaultDurationMinutes" IS 'Default meeting duration in minutes.';

COMMENT ON COLUMN __mj."SchedulingEventType"."AllowedDurationsJSON" IS 'JSON array of allowed selectable durations in minutes (for example [15, 30, 45]).';

COMMENT ON COLUMN __mj."SchedulingEventType"."StartIncrementMinutes" IS 'Start-time slot grid increment in minutes.';

COMMENT ON COLUMN __mj."SchedulingEventType"."BufferBeforeMinutes" IS 'Conflict-only buffer minutes required before an adjacent busy event or booking (never clips working-hours start).';

COMMENT ON COLUMN __mj."SchedulingEventType"."BufferAfterMinutes" IS 'Conflict-only buffer minutes required after an adjacent busy event or booking.';

COMMENT ON COLUMN __mj."SchedulingEventType"."MinimumNoticeMinutes" IS 'Minimum lead time in minutes required before a slot can be booked.';

COMMENT ON COLUMN __mj."SchedulingEventType"."RollingHorizonDays" IS 'Rolling forward booking horizon in calendar days.';

COMMENT ON COLUMN __mj."SchedulingEventType"."MaxBookingsPerDay" IS 'Optional daily cap on confirmed bookings for this event type.';

COMMENT ON COLUMN __mj."SchedulingEventType"."MaxBookingsPerWeek" IS 'Optional weekly cap on confirmed bookings for this event type.';

COMMENT ON COLUMN __mj."SchedulingEventType"."LocationMode" IS 'Meeting location/conferencing strategy: AutoConference, Teams, GoogleMeet, MJMeet, InPerson, Phone, or Custom.';

COMMENT ON COLUMN __mj."SchedulingEventType"."LocationDetails" IS 'Optional physical address, phone number, or custom meeting location instructions.';

COMMENT ON COLUMN __mj."SchedulingEventType"."VerificationPolicy" IS 'Public visitor verification policy: RiskBased, AlwaysVerify, or RequestOnly.';

COMMENT ON COLUMN __mj."SchedulingEventType"."AllowGuests" IS 'Whether public invitees may add additional guest email addresses.';

COMMENT ON COLUMN __mj."SchedulingEventType"."MaxAdditionalGuests" IS 'Maximum number of additional guest emails allowed when AllowGuests is enabled.';

COMMENT ON COLUMN __mj."SchedulingEventType"."AllowReschedule" IS 'Whether invitees can reschedule confirmed bookings using signed revision-bound links.';

COMMENT ON COLUMN __mj."SchedulingEventType"."AllowCancel" IS 'Whether invitees can cancel confirmed bookings using signed revision-bound links.';

COMMENT ON COLUMN __mj."SchedulingEventType"."ChangeNoticeMinutes" IS 'Minimum notice in minutes required before start time for self-service reschedule or cancellation.';

COMMENT ON COLUMN __mj."SchedulingEventType"."InlineQuestionsJSON" IS 'Optional typed JSON definition of lightweight inline intake questions.';

COMMENT ON COLUMN __mj."SchedulingEventType"."LinkedFormID" IS 'Optional soft reference ID to an MJ Forms definition (bizapps-forms) for rich intake and routing.';

COMMENT ON COLUMN __mj."SchedulingEventType"."PolicyRevision" IS 'Monotonic policy revision incremented on material booking policy edits.';

COMMENT ON COLUMN __mj."SchedulingEventType"."Status" IS 'Publication lifecycle status: Draft, Published, Paused, or Archived.';

COMMENT ON TABLE __mj."SchedulingBooking" IS 'Authoritative scheduling booking and reservation hold ledger with DST-safe anchor timestamps, protected buffer windows, risk-based verification state, provider correlation IDs, and revision-bound capability tracking.';

COMMENT ON COLUMN __mj."SchedulingBooking"."AssignedHostUserIDsJSON" IS 'JSON array of assigned internal host UserIDs locked for this booking.';

COMMENT ON COLUMN __mj."SchedulingBooking"."Title" IS 'Meeting title recorded on the booking and host calendar event.';

COMMENT ON COLUMN __mj."SchedulingBooking"."StartAt" IS 'UTC start instant of the booked meeting.';

COMMENT ON COLUMN __mj."SchedulingBooking"."EndAt" IS 'UTC end instant of the booked meeting.';

COMMENT ON COLUMN __mj."SchedulingBooking"."ProtectedStartAt" IS 'UTC start instant including pre-buffer protection.';

COMMENT ON COLUMN __mj."SchedulingBooking"."ProtectedEndAt" IS 'UTC end instant including post-buffer protection.';

COMMENT ON COLUMN __mj."SchedulingBooking"."AnchorTimeZone" IS 'Authoritative IANA timezone anchored at booking creation for DST drift detection.';

COMMENT ON COLUMN __mj."SchedulingBooking"."LocalStart" IS 'Local wall-clock start timestamp (YYYY-MM-DDTHH:mm:ss) in AnchorTimeZone.';

COMMENT ON COLUMN __mj."SchedulingBooking"."BookingOffsetMinutes" IS 'UTC offset in minutes observed for AnchorTimeZone at booking time to detect tzdata DST law changes.';

COMMENT ON COLUMN __mj."SchedulingBooking"."HostLocalDate" IS 'Host local calendar date (YYYY-MM-DD) for fast daily booking cap queries.';

COMMENT ON COLUMN __mj."SchedulingBooking"."InviteeName" IS 'Primary invitee display name.';

COMMENT ON COLUMN __mj."SchedulingBooking"."InviteeEmail" IS 'Primary invitee email address.';

COMMENT ON COLUMN __mj."SchedulingBooking"."InviteeTimeZone" IS 'IANA timezone chosen by the invitee.';

COMMENT ON COLUMN __mj."SchedulingBooking"."AdditionalGuestsJSON" IS 'Optional JSON array of additional verified guest emails.';

COMMENT ON COLUMN __mj."SchedulingBooking"."IntakeAnswersJSON" IS 'Optional JSON object of submitted inline or linked intake form answers.';

COMMENT ON COLUMN __mj."SchedulingBooking"."DurationMinutes" IS 'Booked meeting duration in minutes.';

COMMENT ON COLUMN __mj."SchedulingBooking"."Origin" IS 'Originating surface: PublicBooking, InboxScheduler, AgentAction, or TimePoll.';

COMMENT ON COLUMN __mj."SchedulingBooking"."OperationKey" IS 'Deterministic idempotency key preventing duplicate bookings and duplicate external calendar events.';

COMMENT ON COLUMN __mj."SchedulingBooking"."Status" IS 'Booking lifecycle status: Held, PendingVerification, Confirming, Confirmed, Rescheduled, Cancelled, Expired, or Failed.';

COMMENT ON COLUMN __mj."SchedulingBooking"."RiskLevel" IS 'Evaluated abuse-risk tier: Low, Elevated, or High.';

COMMENT ON COLUMN __mj."SchedulingBooking"."VerificationStatus" IS 'Email verification state: NotRequired, Pending, Verified, or Failed.';

COMMENT ON COLUMN __mj."SchedulingBooking"."VerificationCodeHash" IS 'HMAC-SHA256 digest of the active 6-digit OTP verification code (never stored in plaintext).';

COMMENT ON COLUMN __mj."SchedulingBooking"."HoldExpiresAt" IS 'UTC expiry timestamp for temporary reservation holds.';

COMMENT ON COLUMN __mj."SchedulingBooking"."ExternalEventID" IS 'Provider-assigned external calendar event ID used for idempotent updates and reschedule self-conflict exclusion.';

COMMENT ON COLUMN __mj."SchedulingBooking"."ICalUID" IS 'iCalendar UID shared across attendees for cross-calendar correlation and self-conflict exclusion.';

COMMENT ON COLUMN __mj."SchedulingBooking"."ConferenceURL" IS 'Provisioned video conference join URL (Teams, Google Meet, or MJ Meet).';

COMMENT ON COLUMN __mj."SchedulingBooking"."ConferenceStatus" IS 'Asynchronous conferencing provisioning state: NotApplicable, Provisioned, PendingRetry, or Failed.';

COMMENT ON COLUMN __mj."SchedulingBooking"."CancellationReason" IS 'Optional reason recorded when a booking is cancelled.';

COMMENT ON COLUMN __mj."SchedulingBooking"."Revision" IS 'Monotonic booking revision incremented on every reschedule or cancel, automatically invalidating prior signed capability links.';

/* =====================================================================================
 * GENERATED CODE — DO NOT EDIT BELOW THIS LINE
 * =====================================================================================
 * Everything below was emitted by MemberJunction CodeGen for the schema changes above
 * (7 new scheduling/booking entities + PublicEndpoint.ResourceType 'Booking' CHECK sync):
 *   - Entity, ApplicationEntity, and default EntityPermission inserts
 *   - Special __mj_CreatedAt / __mj_UpdatedAt column DDL
 *   - EntityField inserts (apply-time MAX(Sequence)+1)
 *   - EntityUniqueKey, EntityIndex, EntityIndexField, EntityRelationship, and
 *     EntityFieldValue sync
 *   - Auto-FK indexes, vw* base views, spCreate / spUpdate / spDelete CRUD stored
 *     procedures, trgUpdate* triggers, and role grants
 *
 * Do NOT edit below by hand. If the hand-written DDL above changes, re-run CodeGen
 * and replace this entire generated section.
 * ===================================================================================== */
/* SQL generated to create new entity MJ: Scheduling Event Types */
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
    '846b31fb-7f11-45ca-aed8-694f84ac6da9',
    'MJ: Scheduling Event Types',
    'Scheduling Event Types',
    'Publishable booking event type served at /book/{profile}/{event} and embeddable via MJ Pages islands with durations, buffers, caps, risk-based verification, and optional MJ Forms intake.',
    NULL,
    'SchedulingEventType',
    'vwSchedulingEventTypes',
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
/* SQL generated to add entity MJ: Scheduling Event Types to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '846b31fb-7f11-45ca-aed8-694f84ac6da9',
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
/* SQL generated to add permission for entity MJ: Scheduling Event Types for role UI */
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
  CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS UUID),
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
      "EntityID" = CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Scheduling Event Types for role Developer */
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
  CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS UUID),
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
      "EntityID" = CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Scheduling Event Types for role Integration */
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
  CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS UUID),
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
      "EntityID" = CAST('846b31fb-7f11-45ca-aed8-694f84ac6da9' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Scheduling Bookings */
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
    'b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809',
    'MJ: Scheduling Bookings',
    'Scheduling Bookings',
    'Authoritative scheduling booking and reservation hold ledger with DST-safe anchor timestamps, protected buffer windows, risk-based verification state, provider correlation IDs, and revision-bound capability tracking.',
    NULL,
    'SchedulingBooking',
    'vwSchedulingBookings',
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
/* SQL generated to add entity MJ: Scheduling Bookings to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809',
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
/* SQL generated to add permission for entity MJ: Scheduling Bookings for role UI */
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
  CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS UUID),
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
      "EntityID" = CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Scheduling Bookings for role Developer */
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
  CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS UUID),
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
      "EntityID" = CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Scheduling Bookings for role Integration */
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
  CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS UUID),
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
      "EntityID" = CAST('b2e4fa7d-3cfa-4ffe-892b-4524a6e0f809' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Calendar Availability Accounts */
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
    'e6c7224a-1867-4afd-8942-c1213372e60d',
    'MJ: Calendar Availability Accounts',
    'Calendar Availability Accounts',
    'Per-user connected calendar availability rules controlling unified multi-account free/busy inclusion, colleague vs. public scope, booking write eligibility, and optional shadow sync configuration.',
    NULL,
    'CalendarAvailabilityAccount',
    'vwCalendarAvailabilityAccounts',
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
/* SQL generated to add entity MJ: Calendar Availability Accounts to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'e6c7224a-1867-4afd-8942-c1213372e60d',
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
/* SQL generated to add permission for entity MJ: Calendar Availability Accounts for role UI */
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
  CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS UUID),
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
      "EntityID" = CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Calendar Availability Accounts for role Developer */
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
  CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS UUID),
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
      "EntityID" = CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Calendar Availability Accounts for role Integration */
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
  CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS UUID),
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
      "EntityID" = CAST('e6c7224a-1867-4afd-8942-c1213372e60d' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Calendar Availability Projections */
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
    '40148653-124c-4c8b-84d5-3d5603987b4e',
    'MJ: Calendar Availability Projections',
    'Calendar Availability Projections',
    'Privacy-stripped stored busy projection windows (StartAt, EndAt, BusyStatus) refreshed on sync so public booking endpoints never call external calendar APIs live and never expose event titles or attendees.',
    NULL,
    'CalendarAvailabilityProjection',
    'vwCalendarAvailabilityProjections',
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
/* SQL generated to add entity MJ: Calendar Availability Projections to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '40148653-124c-4c8b-84d5-3d5603987b4e',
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
/* SQL generated to add permission for entity MJ: Calendar Availability Projections for role UI */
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
  CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS UUID),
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
      "EntityID" = CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Calendar Availability Projections for role Developer */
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
  CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS UUID),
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
      "EntityID" = CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Calendar Availability Projections for role Integration */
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
  CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS UUID),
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
      "EntityID" = CAST('40148653-124c-4c8b-84d5-3d5603987b4e' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Availability Schedules */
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
    '1ca46694-2076-474f-bf3a-b74acac82808',
    'MJ: Availability Schedules',
    'Availability Schedules',
    'Reusable per-user working-hours schedules with IANA timezone, weekly availability windows, date overrides, and daily/weekly booking caps.',
    NULL,
    'AvailabilitySchedule',
    'vwAvailabilitySchedules',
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
/* SQL generated to add entity MJ: Availability Schedules to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '1ca46694-2076-474f-bf3a-b74acac82808',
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
/* SQL generated to add permission for entity MJ: Availability Schedules for role UI */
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
  CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS UUID),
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
      "EntityID" = CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Availability Schedules for role Developer */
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
  CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS UUID),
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
      "EntityID" = CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Availability Schedules for role Integration */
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
  CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS UUID),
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
      "EntityID" = CAST('1ca46694-2076-474f-bf3a-b74acac82808' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Scheduling Host Pools */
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
    'fac5924a-43da-42e6-903b-135c3d04edea',
    'MJ: Scheduling Host Pools',
    'Scheduling Host Pools',
    'Host pool grouping one or more consenting MJ users for OneOnOne, Collective, or RoundRobin scheduling.',
    NULL,
    'SchedulingHostPool',
    'vwSchedulingHostPools',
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
/* SQL generated to add entity MJ: Scheduling Host Pools to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    'fac5924a-43da-42e6-903b-135c3d04edea',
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
/* SQL generated to add permission for entity MJ: Scheduling Host Pools for role UI */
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
  CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS UUID),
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
      "EntityID" = CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Scheduling Host Pools for role Developer */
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
  CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS UUID),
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
      "EntityID" = CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Scheduling Host Pools for role Integration */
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
  CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS UUID),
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
      "EntityID" = CAST('fac5924a-43da-42e6-903b-135c3d04edea' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to create new entity MJ: Scheduling Host Pool Members */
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
    '9e7a8052-38c8-4fda-b818-73f4cc5b43d7',
    'MJ: Scheduling Host Pool Members',
    'Scheduling Host Pool Members',
    'Membership row linking an MJ user to a SchedulingHostPool with explicit per-host consent status and consented policy revision.',
    NULL,
    'SchedulingHostPoolMember',
    'vwSchedulingHostPoolMembers',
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
/* SQL generated to add entity MJ: Scheduling Host Pool Members to application ID: 'EBA5CCEC-6A37-EF11-86D4-000D3A4E707E' */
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
    '9e7a8052-38c8-4fda-b818-73f4cc5b43d7',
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
/* SQL generated to add permission for entity MJ: Scheduling Host Pool Members for role UI */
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
  CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS UUID),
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
      "EntityID" = CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS UUID)
      AND "RoleID" = CAST('E0AFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Scheduling Host Pool Members for role Developer */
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
  CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS UUID),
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
      "EntityID" = CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS UUID)
      AND "RoleID" = CAST('DEAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
/* SQL generated to add permission for entity MJ: Scheduling Host Pool Members for role Integration */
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
  CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS UUID),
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
      "EntityID" = CAST('9e7a8052-38c8-4fda-b818-73f4cc5b43d7' AS UUID)
      AND "RoleID" = CAST('DFAFCCEC-6A37-EF11-86D4-000D3A4E707E' AS UUID)
      AND "Type" = 'Allow'
  );
ALTER TABLE __mj."SchedulingHostPool"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */
UPDATE __mj."SchedulingHostPool" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'SchedulingHostPool' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."SchedulingHostPool" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."SchedulingHostPool" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."SchedulingHostPool"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPool */
UPDATE __mj."SchedulingHostPool" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'SchedulingHostPool' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."SchedulingHostPool" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."SchedulingHostPool" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."CalendarAvailabilityProjection"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */
UPDATE __mj."CalendarAvailabilityProjection" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'CalendarAvailabilityProjection' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."CalendarAvailabilityProjection" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."CalendarAvailabilityProjection" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."CalendarAvailabilityProjection"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityProjection */
UPDATE __mj."CalendarAvailabilityProjection" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'CalendarAvailabilityProjection' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."CalendarAvailabilityProjection" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."CalendarAvailabilityProjection" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."SchedulingBooking"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */
UPDATE __mj."SchedulingBooking" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'SchedulingBooking' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."SchedulingBooking" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."SchedulingBooking" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."SchedulingBooking"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingBooking */
UPDATE __mj."SchedulingBooking" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'SchedulingBooking' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."SchedulingBooking" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."SchedulingBooking" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."SchedulingEventType"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */
UPDATE __mj."SchedulingEventType" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'SchedulingEventType' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."SchedulingEventType" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."SchedulingEventType" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."SchedulingEventType"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingEventType */
UPDATE __mj."SchedulingEventType" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'SchedulingEventType' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."SchedulingEventType" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."SchedulingEventType" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."SchedulingHostPoolMember"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */
UPDATE __mj."SchedulingHostPoolMember" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'SchedulingHostPoolMember' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."SchedulingHostPoolMember" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."SchedulingHostPoolMember" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."SchedulingHostPoolMember"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.SchedulingHostPoolMember */
UPDATE __mj."SchedulingHostPoolMember" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'SchedulingHostPoolMember' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."SchedulingHostPoolMember" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."SchedulingHostPoolMember" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."AvailabilitySchedule"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */
UPDATE __mj."AvailabilitySchedule" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'AvailabilitySchedule' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."AvailabilitySchedule" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."AvailabilitySchedule" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."AvailabilitySchedule"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.AvailabilitySchedule */
UPDATE __mj."AvailabilitySchedule" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'AvailabilitySchedule' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."AvailabilitySchedule" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."AvailabilitySchedule" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."CalendarAvailabilityAccount"
ADD COLUMN "__mj_CreatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */;

/* SQL text to add special date field __mj_CreatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */
UPDATE __mj."CalendarAvailabilityAccount" SET "__mj_CreatedAt" = NOW()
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
    WHERE tc.relname = 'CalendarAvailabilityAccount' AND a.attname = '__mj_CreatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."CalendarAvailabilityAccount" ALTER COLUMN "__mj_CreatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_CreatedAt" SET NOT NULL;

ALTER TABLE __mj."CalendarAvailabilityAccount" ALTER COLUMN "__mj_CreatedAt" SET DEFAULT NOW();

ALTER TABLE __mj."CalendarAvailabilityAccount"
ADD COLUMN "__mj_UpdatedAt" TIMESTAMPTZ NULL /* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */;

/* SQL text to add special date field __mj_UpdatedAt to entity ${flyway:defaultSchema}.CalendarAvailabilityAccount */
UPDATE __mj."CalendarAvailabilityAccount" SET "__mj_UpdatedAt" = NOW()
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
    WHERE tc.relname = 'CalendarAvailabilityAccount' AND a.attname = '__mj_UpdatedAt' AND tc.relnamespace = to_regnamespace('__mj')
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
ALTER TABLE __mj."CalendarAvailabilityAccount" ALTER COLUMN "__mj_UpdatedAt" TYPE TIMESTAMPTZ, ALTER COLUMN "__mj_UpdatedAt" SET NOT NULL;

ALTER TABLE __mj."CalendarAvailabilityAccount" ALTER COLUMN "__mj_UpdatedAt" SET DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3202249f-d16c-4aa6-9c2b-96c859600792' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3202249f-d16c-4aa6-9c2b-96c859600792', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b435276b-e6a5-4d7d-a5b1-a987d56620d4' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b435276b-e6a5-4d7d-a5b1-a987d56620d4', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), 'OwnerUserID', 'Owner User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '42291ae0-3a65-481b-8556-8709a99950e4' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('42291ae0-3a65-481b-8556-8709a99950e4', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), 'Name', 'Name', 'Human-friendly name of the scheduling host pool.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4693588c-14df-4b4f-b9b1-03f128add89a' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4693588c-14df-4b4f-b9b1-03f128add89a', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), 'Description', 'Description', 'Optional description of this host pool purpose.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2ca1b09a-998c-4097-81d7-ce2e04c5dfca' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = 'HostMode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2ca1b09a-998c-4097-81d7-ce2e04c5dfca', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), 'HostMode', 'Host Mode', 'Allocation mode: OneOnOne, Collective (all hosts free), or RoundRobin (union of available hosts).', 'nvarchar', 40, 0, 0, FALSE, 'OneOnOne', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7444cb61-f2f4-4f5e-b0fb-eba7bb73c2ff' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = 'DistributionPolicy')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7444cb61-f2f4-4f5e-b0fb-eba7bb73c2ff', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), 'DistributionPolicy', 'Distribution Policy', 'RoundRobin assignment strategy: Balanced, Weighted, or Priority.', 'nvarchar', 40, 0, 0, FALSE, 'Balanced', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3aef4a86-86a5-4672-9b3f-5c6d31e8a669' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = 'FairnessWindowDays')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3aef4a86-86a5-4672-9b3f-5c6d31e8a669', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), 'FairnessWindowDays', 'Fairness Window Days', 'Rolling lookback window in days used to compute RoundRobin fairness load.', 'int', 4, 10, 0, FALSE, '(30)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5156ad2b-90e4-4251-a52e-59541cf873fa' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = 'PolicyRevision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5156ad2b-90e4-4251-a52e-59541cf873fa', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), 'PolicyRevision', 'Policy Revision', 'Monotonic policy revision; incrementing this invalidates member consents until hosts re-accept.', 'int', 4, 10, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ff922410-006c-4bd0-9477-d6b9a6a5d942' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ff922410-006c-4bd0-9477-d6b9a6a5d942', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), 'Status', 'Status', 'Lifecycle status: Active, Paused, or Archived.', 'nvarchar', 40, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4e71270c-9d74-445c-955d-0e384976ae1a' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4e71270c-9d74-445c-955d-0e384976ae1a', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '57907a2c-1a37-4e73-9c52-6830241f6825' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('57907a2c-1a37-4e73-9c52-6830241f6825', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1d6bc209-86c6-4abc-bac9-e8e2847db8e7' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1d6bc209-86c6-4abc-bac9-e8e2847db8e7', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fdf03555-71bc-49d3-9b60-4405644621af' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fdf03555-71bc-49d3-9b60-4405644621af', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), 'OwnerUserID', 'Owner User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a8b0b19f-b153-4a40-ada0-aa67e7d833aa' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = 'AvailabilityAccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a8b0b19f-b153-4a40-ada0-aa67e7d833aa', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), 'AvailabilityAccountID', 'Availability Account ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a0018cde-918b-4b78-86f4-94fd465c146a' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = 'StartAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a0018cde-918b-4b78-86f4-94fd465c146a', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), 'StartAt', 'Start At', 'UTC start instant of the projected busy window.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b0749aa8-f066-457b-b8a7-b3eb4af967cc' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = 'EndAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b0749aa8-f066-457b-b8a7-b3eb4af967cc', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), 'EndAt', 'End At', 'UTC end instant of the projected busy window.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '114504a0-2306-4965-a158-bc5b53fdf5c9' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = 'BusyStatus')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('114504a0-2306-4965-a158-bc5b53fdf5c9', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), 'BusyStatus', 'Busy Status', 'Normalized free/busy status: Busy, Tentative, OOO, or Unverified.', 'nvarchar', 40, 0, 0, FALSE, 'Busy', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'de53f09c-85f6-4717-96e8-401b9197d43f' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = 'AvailabilityScope')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('de53f09c-85f6-4717-96e8-401b9197d43f', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), 'AvailabilityScope', 'Availability Scope', 'Inherited scope from the source CalendarAvailabilityAccount (Both, PublicOnly, or OwnerOnly).', 'nvarchar', 40, 0, 0, FALSE, 'Both', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b46935a5-c48a-4a13-a65a-ee8b96ff5e56' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = 'SourceHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b46935a5-c48a-4a13-a65a-ee8b96ff5e56', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), 'SourceHash', 'Source Hash', 'Opaque SHA-256 hash identifying the source occurrence for idempotent upsert without storing external event IDs or titles.', 'nvarchar', 128, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a39d0824-facc-4d11-8757-3d8bdb2f6b68' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = 'ProjectedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a39d0824-facc-4d11-8757-3d8bdb2f6b68', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), 'ProjectedAt', 'Projected At', 'UTC timestamp when this projection row was last written.', 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3e33f1cb-a2c2-402e-80ca-44facc91a72a' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3e33f1cb-a2c2-402e-80ca-44facc91a72a', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b521ecc1-4fe6-4cd8-9491-38c2de8361f1' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b521ecc1-4fe6-4cd8-9491-38c2de8361f1', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bb2aa8fc-8790-4d5a-b6d4-c7ddb45603e0' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bb2aa8fc-8790-4d5a-b6d4-c7ddb45603e0', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '791b8131-0356-462b-8cb1-42cf953cea0e' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'EventTypeID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('791b8131-0356-462b-8cb1-42cf953cea0e', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'EventTypeID', 'Event Type ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fed7a0e8-9677-45b5-9aba-6912f0ed6de7' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'HostPoolID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fed7a0e8-9677-45b5-9aba-6912f0ed6de7', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'HostPoolID', 'Host Pool ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2f7e49fb-23d9-4664-9f75-96d313097956' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'OrganizerUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2f7e49fb-23d9-4664-9f75-96d313097956', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'OrganizerUserID', 'Organizer User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ab13ee39-15e2-43d6-9b1a-25b2d54b9680' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'AssignedHostUserIDsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ab13ee39-15e2-43d6-9b1a-25b2d54b9680', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'AssignedHostUserIDsJSON', 'Assigned Host User I Ds JSON', 'JSON array of assigned internal host UserIDs locked for this booking.', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7d729d4f-f03f-4fd5-be72-1ba7aade9be9' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'WriteAvailabilityAccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7d729d4f-f03f-4fd5-be72-1ba7aade9be9', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'WriteAvailabilityAccountID', 'Write Availability Account ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '003743b6-f73f-475f-8334-ee0ac2850b24' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'Title')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('003743b6-f73f-475f-8334-ee0ac2850b24', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'Title', 'Title', 'Meeting title recorded on the booking and host calendar event.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '97423c13-6bdc-4039-a164-4b78e76cacad' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'StartAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('97423c13-6bdc-4039-a164-4b78e76cacad', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'StartAt', 'Start At', 'UTC start instant of the booked meeting.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2797eb69-5522-4e01-b92a-0fcd07970144' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'EndAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2797eb69-5522-4e01-b92a-0fcd07970144', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'EndAt', 'End At', 'UTC end instant of the booked meeting.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8892ce66-b7b7-4f30-a95e-d71abed0ff08' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'ProtectedStartAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8892ce66-b7b7-4f30-a95e-d71abed0ff08', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'ProtectedStartAt', 'Protected Start At', 'UTC start instant including pre-buffer protection.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e1260eb9-95c1-4bb0-aa58-447eebfab619' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'ProtectedEndAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e1260eb9-95c1-4bb0-aa58-447eebfab619', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'ProtectedEndAt', 'Protected End At', 'UTC end instant including post-buffer protection.', 'datetimeoffset', 10, 34, 7, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8a16bc22-fd10-4391-9e5d-961d9e9e18bc' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'AnchorTimeZone')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8a16bc22-fd10-4391-9e5d-961d9e9e18bc', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'AnchorTimeZone', 'Anchor Time Zone', 'Authoritative IANA timezone anchored at booking creation for DST drift detection.', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1b6309ee-e1c5-4451-a691-f2905cdbb1bf' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'LocalStart')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1b6309ee-e1c5-4451-a691-f2905cdbb1bf', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'LocalStart', 'Local Start', 'Local wall-clock start timestamp (YYYY-MM-DDTHH:mm:ss) in AnchorTimeZone.', 'nvarchar', 64, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '770864d7-7bb5-48b0-93be-6bbb363c2eed' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'BookingOffsetMinutes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('770864d7-7bb5-48b0-93be-6bbb363c2eed', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'BookingOffsetMinutes', 'Booking Offset Minutes', 'UTC offset in minutes observed for AnchorTimeZone at booking time to detect tzdata DST law changes.', 'int', 4, 10, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0c7e12c1-a655-4f53-9924-cd5a63c42ef6' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'HostLocalDate')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0c7e12c1-a655-4f53-9924-cd5a63c42ef6', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'HostLocalDate', 'Host Local Date', 'Host local calendar date (YYYY-MM-DD) for fast daily booking cap queries.', 'nvarchar', 20, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '101a96be-e79c-4686-94cc-6450712e0c48' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'InviteeName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('101a96be-e79c-4686-94cc-6450712e0c48', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'InviteeName', 'Invitee Name', 'Primary invitee display name.', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '09bbfd37-a921-4009-901b-f607d66dab31' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'InviteeEmail')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('09bbfd37-a921-4009-901b-f607d66dab31', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'InviteeEmail', 'Invitee Email', 'Primary invitee email address.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7e8caff5-31f6-453b-9597-0c56e2c08b7b' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'InviteeTimeZone')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7e8caff5-31f6-453b-9597-0c56e2c08b7b', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'InviteeTimeZone', 'Invitee Time Zone', 'IANA timezone chosen by the invitee.', 'nvarchar', 200, 0, 0, FALSE, 'UTC', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c3f62c1e-25a4-4ad0-9979-874ee940f0fd' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'AdditionalGuestsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c3f62c1e-25a4-4ad0-9979-874ee940f0fd', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'AdditionalGuestsJSON', 'Additional Guests JSON', 'Optional JSON array of additional verified guest emails.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cbc8d0c2-138e-4c49-9ce1-b20b157b4132' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'IntakeAnswersJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cbc8d0c2-138e-4c49-9ce1-b20b157b4132', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'IntakeAnswersJSON', 'Intake Answers JSON', 'Optional JSON object of submitted inline or linked intake form answers.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '45d217f1-81f5-4402-982b-1f10ce5073dd' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'DurationMinutes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('45d217f1-81f5-4402-982b-1f10ce5073dd', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'DurationMinutes', 'Duration Minutes', 'Booked meeting duration in minutes.', 'int', 4, 10, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '37c730c2-8fae-470b-99ec-a13fe80f1a29' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'Origin')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('37c730c2-8fae-470b-99ec-a13fe80f1a29', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'Origin', 'Origin', 'Originating surface: PublicBooking, InboxScheduler, AgentAction, or TimePoll.', 'nvarchar', 60, 0, 0, FALSE, 'PublicBooking', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'dc63cfad-1521-4a5e-b439-a6bc134cec07' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'OperationKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('dc63cfad-1521-4a5e-b439-a6bc134cec07', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'OperationKey', 'Operation Key', 'Deterministic idempotency key preventing duplicate bookings and duplicate external calendar events.', 'nvarchar', 256, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3dc28cbb-182a-4c4e-8e89-1538ed15fad1' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3dc28cbb-182a-4c4e-8e89-1538ed15fad1', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'Status', 'Status', 'Booking lifecycle status: Held, PendingVerification, Confirming, Confirmed, Rescheduled, Cancelled, Expired, or Failed.', 'nvarchar', 60, 0, 0, FALSE, 'Held', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3d038bbe-7cb2-44e0-98e1-992df74ef09a' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'RiskLevel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3d038bbe-7cb2-44e0-98e1-992df74ef09a', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'RiskLevel', 'Risk Level', 'Evaluated abuse-risk tier: Low, Elevated, or High.', 'nvarchar', 40, 0, 0, FALSE, 'Low', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '979721a5-f74a-4a93-8e03-c839d822f711' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'VerificationStatus')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('979721a5-f74a-4a93-8e03-c839d822f711', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'VerificationStatus', 'Verification Status', 'Email verification state: NotRequired, Pending, Verified, or Failed.', 'nvarchar', 40, 0, 0, FALSE, 'NotRequired', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '68c563a5-cbee-43bb-b92a-ae0a6be2913a' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'VerificationCodeHash')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('68c563a5-cbee-43bb-b92a-ae0a6be2913a', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'VerificationCodeHash', 'Verification Code Hash', 'HMAC-SHA256 digest of the active 6-digit OTP verification code (never stored in plaintext).', 'nvarchar', 256, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '31306321-f399-4a2d-af46-e26b7220fd50' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'HoldExpiresAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('31306321-f399-4a2d-af46-e26b7220fd50', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'HoldExpiresAt', 'Hold Expires At', 'UTC expiry timestamp for temporary reservation holds.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4dcbf5d1-915b-4c66-8f29-2335fbb4dc7f' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'ExternalEventID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4dcbf5d1-915b-4c66-8f29-2335fbb4dc7f', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'ExternalEventID', 'External Event ID', 'Provider-assigned external calendar event ID used for idempotent updates and reschedule self-conflict exclusion.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '63dae065-b0d1-406f-9af3-c47d3dc05094' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'ICalUID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('63dae065-b0d1-406f-9af3-c47d3dc05094', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'ICalUID', 'I Cal UID', 'iCalendar UID shared across attendees for cross-calendar correlation and self-conflict exclusion.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7f5f3f48-c049-49f7-b4ce-4169c180db44' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'ConferenceURL')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7f5f3f48-c049-49f7-b4ce-4169c180db44', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'ConferenceURL', 'Conference URL', 'Provisioned video conference join URL (Teams, Google Meet, or MJ Meet).', 'nvarchar', 2000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b764606a-779f-4586-a150-23afbb3b55c2' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'ConferenceStatus')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b764606a-779f-4586-a150-23afbb3b55c2', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'ConferenceStatus', 'Conference Status', 'Asynchronous conferencing provisioning state: NotApplicable, Provisioned, PendingRetry, or Failed.', 'nvarchar', 60, 0, 0, FALSE, 'NotApplicable', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '41bffefe-6b5a-4e62-97bd-d94e6605104b' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'CancellationReason')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('41bffefe-6b5a-4e62-97bd-d94e6605104b', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'CancellationReason', 'Cancellation Reason', 'Optional reason recorded when a booking is cancelled.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9bc27272-d776-49b9-88c4-a4621cd4d0c4' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'Revision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9bc27272-d776-49b9-88c4-a4621cd4d0c4', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'Revision', 'Revision', 'Monotonic booking revision incremented on every reschedule or cancel, automatically invalidating prior signed capability links.', 'int', 4, 10, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f0240769-2093-4833-8131-242b92cf2fe4' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f0240769-2093-4833-8131-242b92cf2fe4', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '163abc0f-d4b6-417b-8bf3-4a062172891d' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('163abc0f-d4b6-417b-8bf3-4a062172891d', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '22d89243-f31e-4083-a670-d8bb3e571de7' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('22d89243-f31e-4083-a670-d8bb3e571de7', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b57a1d3b-b147-4fc2-b444-b04aeb52b28c' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b57a1d3b-b147-4fc2-b444-b04aeb52b28c', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'OwnerUserID', 'Owner User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'cfd1f36d-2273-4366-adce-814e07622e51' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'HostPoolID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cfd1f36d-2273-4366-adce-814e07622e51', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'HostPoolID', 'Host Pool ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7ef244c7-bcdf-4060-93f1-3de642ecbb0b' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'DefaultScheduleID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7ef244c7-bcdf-4060-93f1-3de642ecbb0b', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'DefaultScheduleID', 'Default Schedule ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '1CA46694-2076-474F-BF3A-B74ACAC82808', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ac5381dc-0d6d-4651-831c-c805504fcaec' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'PublicEndpointID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ac5381dc-0d6d-4651-831c-c805504fcaec', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'PublicEndpointID', 'Public Endpoint ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '8B00BCF6-C9FC-47A4-8C9C-5EEA0A7CC34A', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '485a1b9f-84a8-4421-a50c-958ebf34b9ac' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'ProfileSlug')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('485a1b9f-84a8-4421-a50c-958ebf34b9ac', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'ProfileSlug', 'Profile Slug', 'URL profile segment in /book/{profile}/{event}.', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'aa6b5a19-045b-4503-a52b-74dc8a61e5a2' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'EventSlug')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('aa6b5a19-045b-4503-a52b-74dc8a61e5a2', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'EventSlug', 'Event Slug', 'URL event segment in /book/{profile}/{event}.', 'nvarchar', 200, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '61116f44-bd9a-4625-b5bb-6a7094c78e92' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('61116f44-bd9a-4625-b5bb-6a7094c78e92', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'Name', 'Name', 'Public display title of the booking event type.', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '629020c6-3eb9-4915-9ea8-106f46bb28b9' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'Description')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('629020c6-3eb9-4915-9ea8-106f46bb28b9', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'Description', 'Description', 'Public description shown to booking visitors.', 'nvarchar', 2000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c01fa7ff-6b14-4fe2-89df-5f6fd85d25ca' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'HostMode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c01fa7ff-6b14-4fe2-89df-5f6fd85d25ca', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'HostMode', 'Host Mode', 'Booking host mode: OneOnOne, Collective, or RoundRobin.', 'nvarchar', 40, 0, 0, FALSE, 'OneOnOne', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bf70e724-074c-407c-bf2f-e7998cd75063' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'DefaultDurationMinutes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bf70e724-074c-407c-bf2f-e7998cd75063', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'DefaultDurationMinutes', 'Default Duration Minutes', 'Default meeting duration in minutes.', 'int', 4, 10, 0, FALSE, '(30)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b9220783-8698-4217-b8e4-cb4c6bdff12e' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'AllowedDurationsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b9220783-8698-4217-b8e4-cb4c6bdff12e', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'AllowedDurationsJSON', 'Allowed Durations JSON', 'JSON array of allowed selectable durations in minutes (for example [15, 30, 45]).', 'nvarchar', 400, 0, 0, FALSE, '[30]', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e500a9e6-6a3a-44d6-82e7-e17313ab9b31' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'StartIncrementMinutes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e500a9e6-6a3a-44d6-82e7-e17313ab9b31', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'StartIncrementMinutes', 'Start Increment Minutes', 'Start-time slot grid increment in minutes.', 'int', 4, 10, 0, FALSE, '(15)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '75576807-3abf-4a89-8dd7-5e431052b7bf' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'BufferBeforeMinutes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('75576807-3abf-4a89-8dd7-5e431052b7bf', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'BufferBeforeMinutes', 'Buffer Before Minutes', 'Conflict-only buffer minutes required before an adjacent busy event or booking (never clips working-hours start).', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7a6053ed-f851-4697-ba41-c1c50770d4d1' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'BufferAfterMinutes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7a6053ed-f851-4697-ba41-c1c50770d4d1', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'BufferAfterMinutes', 'Buffer After Minutes', 'Conflict-only buffer minutes required after an adjacent busy event or booking.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0ec9a84f-2b2b-40d5-bcb9-2746b12bb094' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'MinimumNoticeMinutes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0ec9a84f-2b2b-40d5-bcb9-2746b12bb094', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'MinimumNoticeMinutes', 'Minimum Notice Minutes', 'Minimum lead time in minutes required before a slot can be booked.', 'int', 4, 10, 0, FALSE, '(60)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ee85334d-1f7f-465b-830d-7e2442ca42d8' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'RollingHorizonDays')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ee85334d-1f7f-465b-830d-7e2442ca42d8', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'RollingHorizonDays', 'Rolling Horizon Days', 'Rolling forward booking horizon in calendar days.', 'int', 4, 10, 0, FALSE, '(30)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '615f76a6-4468-4649-ac25-5d54c534ff68' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'MaxBookingsPerDay')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('615f76a6-4468-4649-ac25-5d54c534ff68', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'MaxBookingsPerDay', 'Max Bookings Per Day', 'Optional daily cap on confirmed bookings for this event type.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7a689a62-27db-429d-a6d7-6a652c1c22f4' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'MaxBookingsPerWeek')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7a689a62-27db-429d-a6d7-6a652c1c22f4', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'MaxBookingsPerWeek', 'Max Bookings Per Week', 'Optional weekly cap on confirmed bookings for this event type.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a5765203-4fc0-4260-bfaf-968c2ef4fdca' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'LocationMode')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a5765203-4fc0-4260-bfaf-968c2ef4fdca', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'LocationMode', 'Location Mode', 'Meeting location/conferencing strategy: AutoConference, Teams, GoogleMeet, MJMeet, InPerson, Phone, or Custom.', 'nvarchar', 60, 0, 0, FALSE, 'AutoConference', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7c69a38c-785d-4265-a191-8537cfcbe692' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'LocationDetails')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7c69a38c-785d-4265-a191-8537cfcbe692', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'LocationDetails', 'Location Details', 'Optional physical address, phone number, or custom meeting location instructions.', 'nvarchar', 1000, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9029ace6-ef5b-462f-8aa9-cf27604eff89' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'VerificationPolicy')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9029ace6-ef5b-462f-8aa9-cf27604eff89', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'VerificationPolicy', 'Verification Policy', 'Public visitor verification policy: RiskBased, AlwaysVerify, or RequestOnly.', 'nvarchar', 40, 0, 0, FALSE, 'RiskBased', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ad24450f-8e53-4784-b6e5-fcfa4e6527d2' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'AllowGuests')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ad24450f-8e53-4784-b6e5-fcfa4e6527d2', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'AllowGuests', 'Allow Guests', 'Whether public invitees may add additional guest email addresses.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'dac9919f-187e-43e3-8f4b-ebbb2631a916' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'MaxAdditionalGuests')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('dac9919f-187e-43e3-8f4b-ebbb2631a916', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'MaxAdditionalGuests', 'Max Additional Guests', 'Maximum number of additional guest emails allowed when AllowGuests is enabled.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7d26757c-0e29-4ae2-b560-97de4d143104' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'AllowReschedule')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7d26757c-0e29-4ae2-b560-97de4d143104', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'AllowReschedule', 'Allow Reschedule', 'Whether invitees can reschedule confirmed bookings using signed revision-bound links.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c330a57a-ec09-40d1-a8a0-b1968bceaacd' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'AllowCancel')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c330a57a-ec09-40d1-a8a0-b1968bceaacd', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'AllowCancel', 'Allow Cancel', 'Whether invitees can cancel confirmed bookings using signed revision-bound links.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4b98d06f-3ffb-4f22-8646-6d2cd8d90d8e' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'ChangeNoticeMinutes')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4b98d06f-3ffb-4f22-8646-6d2cd8d90d8e', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'ChangeNoticeMinutes', 'Change Notice Minutes', 'Minimum notice in minutes required before start time for self-service reschedule or cancellation.', 'int', 4, 10, 0, FALSE, '(60)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5b6f3e91-2a34-41c2-9fb8-95efe066025f' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'InlineQuestionsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5b6f3e91-2a34-41c2-9fb8-95efe066025f', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'InlineQuestionsJSON', 'Inline Questions JSON', 'Optional typed JSON definition of lightweight inline intake questions.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f6f89e02-c012-438f-b9a0-8532c8353ec8' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'LinkedFormID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f6f89e02-c012-438f-b9a0-8532c8353ec8', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'LinkedFormID', 'Linked Form ID', 'Optional soft reference ID to an MJ Forms definition (bizapps-forms) for rich intake and routing.', 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e8a8c2c8-028e-44b2-b8f5-ff4e77d982bd' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'PolicyRevision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e8a8c2c8-028e-44b2-b8f5-ff4e77d982bd', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'PolicyRevision', 'Policy Revision', 'Monotonic policy revision incremented on material booking policy edits.', 'int', 4, 10, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '55c9ca59-de07-4b39-b755-40dcaf0dccec' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('55c9ca59-de07-4b39-b755-40dcaf0dccec', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'Status', 'Status', 'Publication lifecycle status: Draft, Published, Paused, or Archived.', 'nvarchar', 40, 0, 0, FALSE, 'Published', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '0240f921-1daf-404c-8eab-1602f1bf91d3' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0240f921-1daf-404c-8eab-1602f1bf91d3', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'e099ff45-58b2-4b83-b61d-f0c21bb85a1c' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('e099ff45-58b2-4b83-b61d-f0c21bb85a1c', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f0dbad14-5ae0-442f-8de4-de06b4fcfb37' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f0dbad14-5ae0-442f-8de4-de06b4fcfb37', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '62dd5d14-3253-42d8-b182-29320c384a5c' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'HostPoolID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('62dd5d14-3253-42d8-b182-29320c384a5c', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'HostPoolID', 'Host Pool ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b4feff1f-b029-4984-9b8d-4b881bbdc5a1' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'UserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b4feff1f-b029-4984-9b8d-4b881bbdc5a1', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'UserID', 'User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '50c1e862-fde8-4e58-a906-01dfd56b9ed6' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'HostRole')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('50c1e862-fde8-4e58-a906-01dfd56b9ed6', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'HostRole', 'Host Role', 'Role in the pool: Organizer, RequiredHost, or PoolMember.', 'nvarchar', 40, 0, 0, FALSE, 'PoolMember', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '961aadb7-e02b-4bd6-9cab-0b285098a35d' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'WriteAvailabilityAccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('961aadb7-e02b-4bd6-9cab-0b285098a35d', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'WriteAvailabilityAccountID', 'Write Availability Account ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a32ef0ce-5c3a-441d-ada2-363c87b2057c' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'AvailabilityScheduleID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a32ef0ce-5c3a-441d-ada2-363c87b2057c', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'AvailabilityScheduleID', 'Availability Schedule ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '1CA46694-2076-474F-BF3A-B74ACAC82808', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8f8ffd39-25af-4b69-af7d-d37cf422a2b1' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'Weight')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8f8ffd39-25af-4b69-af7d-d37cf422a2b1', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'Weight', 'Weight', 'Relative assignment weight for Weighted RoundRobin distribution.', 'int', 4, 10, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8daa2a02-4c78-47c1-bb2e-7d11d82bf10d' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'Priority')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8daa2a02-4c78-47c1-bb2e-7d11d82bf10d', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'Priority', 'Priority', 'Priority rank for Priority distribution and deterministic tie-breaking (lower value = higher priority).', 'int', 4, 10, 0, FALSE, '(100)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4799f35a-7c96-4626-9295-1013900e3cb7' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'ConsentStatus')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4799f35a-7c96-4626-9295-1013900e3cb7', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'ConsentStatus', 'Consent Status', 'Explicit per-host consent status: Pending, Accepted, or Revoked. Unconsented hosts are never exposed in availability or booking.', 'nvarchar', 40, 0, 0, FALSE, 'Pending', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5729cba9-df40-44fb-9bb8-98a5d623d844' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'ConsentedPolicyRevision')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5729cba9-df40-44fb-9bb8-98a5d623d844', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'ConsentedPolicyRevision', 'Consented Policy Revision', 'Host pool policy revision that this member explicitly consented to; must match HostPool.PolicyRevision to be eligible.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '18b93d4f-d4b2-46fa-bb95-10fc067b10b7' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'ConsentedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('18b93d4f-d4b2-46fa-bb95-10fc067b10b7', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'ConsentedAt', 'Consented At', 'UTC timestamp when the member accepted consent for the current policy revision.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b34430a9-e514-49bb-b283-9eb1f6497d53' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'LastAssignedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b34430a9-e514-49bb-b283-9eb1f6497d53', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'LastAssignedAt', 'Last Assigned At', 'UTC timestamp of the most recent confirmed RoundRobin assignment for this host.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'fef1e21f-c546-4eaa-b66a-07e3b859c40b' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'ColdStartBaselineCount')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('fef1e21f-c546-4eaa-b66a-07e3b859c40b', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'ColdStartBaselineCount', 'Cold Start Baseline Count', 'Cold-start baseline load seeded at pool average when a host joins or returns from OOO to avoid Day-1 lead flooding.', 'int', 4, 10, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '34613122-ad9b-4b78-9104-bbabeb274de2' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('34613122-ad9b-4b78-9104-bbabeb274de2', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'Status', 'Status', 'Membership status: Active, Paused, or Removed.', 'nvarchar', 40, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'bcf1f878-cdf7-4981-81ff-33227e5355ff' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bcf1f878-cdf7-4981-81ff-33227e5355ff', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '15bbab81-4191-428e-acc1-688ccc0e151b' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('15bbab81-4191-428e-acc1-688ccc0e151b', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '15554e8e-5a46-41f8-8add-d9f730356d59' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('15554e8e-5a46-41f8-8add-d9f730356d59', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'dd16bf28-d3e7-4bd2-a157-668016ed1a3f' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('dd16bf28-d3e7-4bd2-a157-668016ed1a3f', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'OwnerUserID', 'Owner User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a164523a-56c8-4d31-a94b-be9479b861d2' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'Name')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a164523a-56c8-4d31-a94b-be9479b861d2', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'Name', 'Name', 'Display name of this availability schedule.', 'nvarchar', 300, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, TRUE, TRUE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '301e2b94-a489-488d-b92e-9a7af22e1971' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'TimeZone')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('301e2b94-a489-488d-b92e-9a7af22e1971', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'TimeZone', 'Time Zone', 'Authoritative IANA timezone identifier for evaluating working windows and date caps.', 'nvarchar', 200, 0, 0, FALSE, 'America/Chicago', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5c246007-ff26-4058-8429-d67e44bd5c52' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'WeekStartsOn')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5c246007-ff26-4058-8429-d67e44bd5c52', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'WeekStartsOn', 'Week Starts On', 'First day of week (0 = Sunday through 6 = Saturday).', 'tinyint', 1, 3, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f1cb03af-bc55-4dc3-8544-af36856b4fdb' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'IsDefault')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f1cb03af-bc55-4dc3-8544-af36856b4fdb', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'IsDefault', 'Is Default', 'Whether this schedule is the owner default.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '660d9edc-f182-485d-93e6-80a7bf2f8355' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'MaxBookingsPerDay')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('660d9edc-f182-485d-93e6-80a7bf2f8355', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'MaxBookingsPerDay', 'Max Bookings Per Day', 'Optional maximum confirmed bookings allowed per host local day.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b4889c18-af9b-4bc8-8658-2dc7588cd6e3' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'MaxBookingsPerWeek')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b4889c18-af9b-4bc8-8658-2dc7588cd6e3', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'MaxBookingsPerWeek', 'Max Bookings Per Week', 'Optional maximum confirmed bookings allowed per host local week.', 'int', 4, 10, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f2090a9b-15b1-47f4-aa24-10e37a5e576b' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'WeeklyWindowsJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f2090a9b-15b1-47f4-aa24-10e37a5e576b', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'WeeklyWindowsJSON', 'Weekly Windows JSON', 'Typed JSON array of weekly working-hour intervals in local wall-clock time.', 'nvarchar', -1, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'f42c6ac6-5f3f-41d2-9317-c4fc32109798' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'DateOverridesJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f42c6ac6-5f3f-41d2-9317-c4fc32109798', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'DateOverridesJSON', 'Date Overrides JSON', 'Optional typed JSON array of date-specific closed or replacement working windows.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '87c21f22-da17-4597-bfa5-6e1c97f3b272' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('87c21f22-da17-4597-bfa5-6e1c97f3b272', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'Status', 'Status', 'Lifecycle status: Active or Archived.', 'nvarchar', 40, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '8c188bce-3220-438e-8329-f7e96ea3d1f6' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('8c188bce-3220-438e-8329-f7e96ea3d1f6', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '19efd146-ae62-4659-9692-1fe6f99406f8' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('19efd146-ae62-4659-9692-1fe6f99406f8', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '711bd511-dfa7-4d31-a44a-949d9c9df87a' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'ID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('711bd511-dfa7-4d31-a44a-949d9c9df87a', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'ID', 'ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, 'newsequentialid()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, TRUE, TRUE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7442077b-4911-425f-a522-9cabfdc71228' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7442077b-4911-425f-a522-9cabfdc71228', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'OwnerUserID', 'Owner User ID', NULL, 'uniqueidentifier', 16, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ff0d8f71-3aac-4970-9702-b7a16297a188' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'UserConnectedAccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ff0d8f71-3aac-4970-9702-b7a16297a188', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'UserConnectedAccountID', 'User Connected Account ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, 'B37E9516-3933-4B91-899B-9B192F025C71', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ed82d435-0163-4019-a6c3-623b93c9934f' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'InboxAccountID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ed82d435-0163-4019-a6c3-623b93c9934f', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'InboxAccountID', 'Inbox Account ID', NULL, 'uniqueidentifier', 16, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, '732C52C9-E214-4011-9292-83C0BFBEB87D', 'ID', FALSE, FALSE, TRUE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '109f9458-c2f5-46e9-b3bd-c86e53ec3410' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'ProviderKey')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('109f9458-c2f5-46e9-b3bd-c86e53ec3410', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'ProviderKey', 'Provider Key', 'Calendar provider key: MSGraph, Google, CalDAV, or LocalJson.', 'nvarchar', 128, 0, 0, FALSE, 'LocalJson', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, TRUE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7ccd38f5-e05e-4b35-8f07-529bac450b92' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'AccountIdentifier')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7ccd38f5-e05e-4b35-8f07-529bac450b92', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'AccountIdentifier', 'Account Identifier', 'Provider mailbox or account identifier used for calendar operations.', 'nvarchar', 510, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '92798a15-284d-4bac-8710-e21b5be8dad5' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'CalendarID')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('92798a15-284d-4bac-8710-e21b5be8dad5', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'CalendarID', 'Calendar ID', 'Calendar identifier within the provider account (default primary).', 'nvarchar', 510, 0, 0, FALSE, 'primary', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'c57a2053-7785-4525-a9e4-ccc52af1c398' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'DisplayName')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c57a2053-7785-4525-a9e4-ccc52af1c398', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'DisplayName', 'Display Name', 'Human-friendly label for this calendar account (visible only to the owner).', 'nvarchar', 400, 0, 0, FALSE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '1add7c9b-516d-444b-9d2a-9acdf1de908d' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'IncludeInFreeBusy')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('1add7c9b-516d-444b-9d2a-9acdf1de908d', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'IncludeInFreeBusy', 'Include In Free Busy', 'Whether this calendar contributes privacy-stripped busy blocks to unified free/busy calculations.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '6e9022a3-5c14-4761-822e-49a59d8ebff1' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'AvailabilityScope')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6e9022a3-5c14-4761-822e-49a59d8ebff1', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'AvailabilityScope', 'Availability Scope', 'Controls who may include this account in free/busy checks: Both (colleagues and public links), PublicOnly (hides cadence from internal colleagues), or OwnerOnly.', 'nvarchar', 40, 0, 0, FALSE, 'Both', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '52928a15-129a-47a6-b5f9-bffbf20b354d' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'ConflictCheckOnly')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('52928a15-129a-47a6-b5f9-bffbf20b354d', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'ConflictCheckOnly', 'Conflict Check Only', 'When true, calendar is used strictly for busy conflict checks and never accepts booking writes.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a0b45403-447c-4aa8-9ab9-604c3287e7bf' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'IsDefaultWriteTarget')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a0b45403-447c-4aa8-9ab9-604c3287e7bf', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'IsDefaultWriteTarget', 'Is Default Write Target', 'Marks this calendar as the owner default write target for newly scheduled events.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '4559e39e-0c89-4db2-9d8f-09a29295061e' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'BlockTentative')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('4559e39e-0c89-4db2-9d8f-09a29295061e', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'BlockTentative', 'Block Tentative', 'When true, Tentative events are projected as busy blocks.', 'bit', 1, 1, 0, FALSE, '(1)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '3240d681-85f4-4b60-b96c-91662df739ed' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'BlockWorkingElsewhere')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('3240d681-85f4-4b60-b96c-91662df739ed', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'BlockWorkingElsewhere', 'Block Working Elsewhere', 'When true, Working Elsewhere events are projected as busy blocks.', 'bit', 1, 1, 0, FALSE, '(0)', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'df63ac0c-a84d-4b55-a8f1-7b3ea3d485bb' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'ShadowSyncConfigJSON')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('df63ac0c-a84d-4b55-a8f1-7b3ea3d485bb', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'ShadowSyncConfigJSON', 'Shadow Sync Config JSON', 'Optional JSON configuration for opt-in Phase 5 busy-block shadow sync targeting another calendar account.', 'nvarchar', -1, 0, 0, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '68bb4985-978c-4570-add9-97e9566e1231' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'HealthStatus')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('68bb4985-978c-4570-add9-97e9566e1231', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'HealthStatus', 'Health Status', 'Current synchronization health of the calendar source: Healthy, Stale, TokenExpired, or Error.', 'nvarchar', 40, 0, 0, FALSE, 'Healthy', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '01218295-e642-4bd2-9f13-bf9825bbe7b6' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'LastSyncedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('01218295-e642-4bd2-9f13-bf9825bbe7b6', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'LastSyncedAt', 'Last Synced At', 'UTC timestamp when this account last refreshed its stored busy projection.', 'datetimeoffset', 10, 34, 7, TRUE, NULL, FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'de9919b6-de80-48f6-b6a6-adc7bb934a03' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'Status')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('de9919b6-de80-48f6-b6a6-adc7bb934a03', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'Status', 'Status', 'Lifecycle status of this availability account: Active, Paused, or Disconnected.', 'nvarchar', 40, 0, 0, FALSE, 'Active', FALSE, TRUE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '94a91d0c-69e2-4b38-a20b-9bbd443246a5' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = '__mj_CreatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('94a91d0c-69e2-4b38-a20b-9bbd443246a5', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), '__mj_CreatedAt', 'Created At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '9681aada-75a8-4e53-b805-a2af07c62ca2' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = '__mj_UpdatedAt')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('9681aada-75a8-4e53-b805-a2af07c62ca2', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), '__mj_UpdatedAt', 'Updated At', NULL, 'datetimeoffset', 10, 34, 7, FALSE, 'getutcdate()', FALSE, FALSE, FALSE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

/* SQL text to sync entity unique keys (6 added, 0 updated, 0 removed) */
INSERT INTO __mj."EntityUniqueKey" (
  "ID",
  "EntityID",
  "Name",
  "FieldNames",
  "FilterDefinition"
)
VALUES
  (
    '6380e757-23d8-4b5f-8465-b8ffd9f44c91',
    '1CA46694-2076-474F-BF3A-B74ACAC82808',
    'UQ_AvailabilitySchedule_Owner_Name',
    'OwnerUserID,Name',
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
    '2ec976d8-a540-4a3f-bec1-d128381e51aa',
    '40148653-124C-4C8B-84D5-3D5603987B4E',
    'UQ_CalendarAvailabilityProjection_Acct_Source',
    'AvailabilityAccountID,SourceHash',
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
    'a1f8e629-de9b-41f2-9ea7-ce6d012f26d4',
    '846B31FB-7F11-45CA-AED8-694F84AC6DA9',
    'UQ_SchedulingEventType_Profile_Event',
    'ProfileSlug,EventSlug',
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
    'ee8e619d-5890-4b2b-bc12-0cbc5ddd6750',
    '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7',
    'UQ_SchedulingHostPoolMember_Pool_User',
    'HostPoolID,UserID',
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
    '957eb8f2-a33e-402b-9b75-623227687019',
    'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809',
    'UQ_SchedulingBooking_OperationKey',
    'OperationKey',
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
    '66c02245-b493-4471-8c3d-6d64e4e700ef',
    'E6C7224A-1867-4AFD-8942-C1213372E60D',
    'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal',
    'OwnerUserID,ProviderKey,AccountIdentifier,CalendarID',
    NULL
  );
/* SQL text to sync entity indexes (16 added, 0 updated, 0 removed) */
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
  '9bac9db7-a38b-44ec-9ea9-a369c0c76067',
  '1CA46694-2076-474F-BF3A-B74ACAC82808',
  'PK_AvailabilitySchedule',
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
      "existing"."EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'
      AND "existing"."Name" = 'PK_AvailabilitySchedule'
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
  'a4415053-d881-463e-bcae-912091e83576',
  "ei"."ID",
  '15554E8E-5A46-41F8-8ADD-D9F730356D59',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'
  AND "ei"."Name" = 'PK_AvailabilitySchedule'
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
  'cc52db8c-3941-47ba-876c-2bbe715e4946',
  '1CA46694-2076-474F-BF3A-B74ACAC82808',
  'UQ_AvailabilitySchedule_Owner_Name',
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
      "existing"."EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'
      AND "existing"."Name" = 'UQ_AvailabilitySchedule_Owner_Name'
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
  '7e26f4a9-d35b-469d-ac67-6bbc955f523f',
  "ei"."ID",
  'DD16BF28-D3E7-4BD2-A157-668016ED1A3F',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'
  AND "ei"."Name" = 'UQ_AvailabilitySchedule_Owner_Name'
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
  '3d289a87-6673-4ee5-84cd-e7e58b29ca41',
  "ei"."ID",
  'A164523A-56C8-4D31-A94B-BE9479B861D2',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'
  AND "ei"."Name" = 'UQ_AvailabilitySchedule_Owner_Name'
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
  '5b311414-3edb-4126-9822-9fbe8e9df08c',
  '40148653-124C-4C8B-84D5-3D5603987B4E',
  'IX_CalendarAvailabilityProjection_Owner_Window',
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
      "existing"."EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'
      AND "existing"."Name" = 'IX_CalendarAvailabilityProjection_Owner_Window'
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
  '0b10cae6-dcaf-49ef-9417-1a12e7ec8175',
  "ei"."ID",
  'FDF03555-71BC-49D3-9B60-4405644621AF',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'
  AND "ei"."Name" = 'IX_CalendarAvailabilityProjection_Owner_Window'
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
  'a1895a27-bfe3-4bdf-b965-de00196e4bf1',
  "ei"."ID",
  'A0018CDE-918B-4B78-86F4-94FD465C146A',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'
  AND "ei"."Name" = 'IX_CalendarAvailabilityProjection_Owner_Window'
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
  '00198f56-6666-43e7-8c1f-bd7e797cf599',
  "ei"."ID",
  'B0749AA8-F066-457B-B8A7-B3EB4AF967CC',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'
  AND "ei"."Name" = 'IX_CalendarAvailabilityProjection_Owner_Window'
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
  'a25205ec-d8c7-45e9-bc5b-b4bb9a9ff8d7',
  '40148653-124C-4C8B-84D5-3D5603987B4E',
  'PK_CalendarAvailabilityProjection',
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
      "existing"."EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'
      AND "existing"."Name" = 'PK_CalendarAvailabilityProjection'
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
  '19bf861a-3a1a-4443-b754-461a959b83a2',
  "ei"."ID",
  '1D6BC209-86C6-4ABC-BAC9-E8E2847DB8E7',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'
  AND "ei"."Name" = 'PK_CalendarAvailabilityProjection'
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
  'c39aa158-fe33-469f-9763-da77af6478f7',
  '40148653-124C-4C8B-84D5-3D5603987B4E',
  'UQ_CalendarAvailabilityProjection_Acct_Source',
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
      "existing"."EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'
      AND "existing"."Name" = 'UQ_CalendarAvailabilityProjection_Acct_Source'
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
  '2ff16ee5-8c16-4948-ae1f-25509623c3e3',
  "ei"."ID",
  'A8B0B19F-B153-4A40-ADA0-AA67E7D833AA',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'
  AND "ei"."Name" = 'UQ_CalendarAvailabilityProjection_Acct_Source'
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
  '0cc64d26-cfec-4d97-a98b-9d7ddba841b2',
  "ei"."ID",
  'B46935A5-C48A-4A13-A65A-EE8B96FF5E56',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'
  AND "ei"."Name" = 'UQ_CalendarAvailabilityProjection_Acct_Source'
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
  'e0ed0c19-561e-4cb4-98d2-d597d01c68c9',
  '846B31FB-7F11-45CA-AED8-694F84AC6DA9',
  'PK_SchedulingEventType',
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
      "existing"."EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'
      AND "existing"."Name" = 'PK_SchedulingEventType'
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
  '0f2c9fea-4bd8-4b0f-b854-567b7a16ef89',
  "ei"."ID",
  '22D89243-F31E-4083-A670-D8BB3E571DE7',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'
  AND "ei"."Name" = 'PK_SchedulingEventType'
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
  'bf3d665a-dd97-47de-83eb-885249d684a6',
  '846B31FB-7F11-45CA-AED8-694F84AC6DA9',
  'UQ_SchedulingEventType_Profile_Event',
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
      "existing"."EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'
      AND "existing"."Name" = 'UQ_SchedulingEventType_Profile_Event'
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
  '5ccb4cc0-0b7a-498a-8ece-52cc6c97e83b',
  "ei"."ID",
  '485A1B9F-84A8-4421-A50C-958EBF34B9AC',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'
  AND "ei"."Name" = 'UQ_SchedulingEventType_Profile_Event'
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
  'c10476ad-2db2-49b9-8f59-b83e10aaa1c7',
  "ei"."ID",
  'AA6B5A19-045B-4503-A52B-74DC8A61E5A2',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'
  AND "ei"."Name" = 'UQ_SchedulingEventType_Profile_Event'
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
  '853ba6b1-02d2-4240-b86b-030d43215688',
  '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7',
  'PK_SchedulingHostPoolMember',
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
      "existing"."EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'
      AND "existing"."Name" = 'PK_SchedulingHostPoolMember'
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
  'd05fdf77-aeb2-4232-b100-482f911feb91',
  "ei"."ID",
  'F0DBAD14-5AE0-442F-8DE4-DE06B4FCFB37',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'
  AND "ei"."Name" = 'PK_SchedulingHostPoolMember'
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
  'ebc4e400-e584-498e-a682-90da9243762e',
  '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7',
  'UQ_SchedulingHostPoolMember_Pool_User',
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
      "existing"."EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'
      AND "existing"."Name" = 'UQ_SchedulingHostPoolMember_Pool_User'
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
  '1fdc81fc-0215-4437-942b-17c528c3e947',
  "ei"."ID",
  '62DD5D14-3253-42D8-B182-29320C384A5C',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'
  AND "ei"."Name" = 'UQ_SchedulingHostPoolMember_Pool_User'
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
  '972de167-ce61-4eb0-a4d8-62085a37cc53',
  "ei"."ID",
  'B4FEFF1F-B029-4984-9B8D-4B881BBDC5A1',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'
  AND "ei"."Name" = 'UQ_SchedulingHostPoolMember_Pool_User'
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
  'e5aa81a7-97f5-4bdb-941f-30b2b2dcc21a',
  'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809',
  'IX_SchedulingBooking_Event_HostDate',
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
      "existing"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
      AND "existing"."Name" = 'IX_SchedulingBooking_Event_HostDate'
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
  '21d139ca-6a42-4608-9de5-bc5d8265382b',
  "ei"."ID",
  '791B8131-0356-462B-8CB1-42CF953CEA0E',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
  AND "ei"."Name" = 'IX_SchedulingBooking_Event_HostDate'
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
  '36b31308-b0b3-4c35-96e0-6a5fa83eb47d',
  "ei"."ID",
  '0C7E12C1-A655-4F53-9924-CD5A63C42EF6',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
  AND "ei"."Name" = 'IX_SchedulingBooking_Event_HostDate'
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
  '26dd605a-7bd3-49c5-8e05-d3e83f929665',
  "ei"."ID",
  '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
  AND "ei"."Name" = 'IX_SchedulingBooking_Event_HostDate'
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
  '6d1ef338-3f34-434a-b1e9-b04b3a738373',
  'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809',
  'IX_SchedulingBooking_Organizer_Window',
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
      "existing"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
      AND "existing"."Name" = 'IX_SchedulingBooking_Organizer_Window'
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
  '78687f0e-bc9e-4cc1-9bc3-6dd84c34f092',
  "ei"."ID",
  '2F7E49FB-23D9-4664-9F75-96D313097956',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
  AND "ei"."Name" = 'IX_SchedulingBooking_Organizer_Window'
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
  'd60ecf11-5608-4d6d-bf87-aba85345b5cf',
  "ei"."ID",
  '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
  AND "ei"."Name" = 'IX_SchedulingBooking_Organizer_Window'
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
  '041aea34-0355-4aee-8b8b-b7a3dd92d48c',
  "ei"."ID",
  '8892CE66-B7B7-4F30-A95E-D71ABED0FF08',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
  AND "ei"."Name" = 'IX_SchedulingBooking_Organizer_Window'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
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
  '76ba2a18-e29e-47bc-a6f1-904139b71abf',
  "ei"."ID",
  'E1260EB9-95C1-4BB0-AA58-447EEBFAB619',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
  AND "ei"."Name" = 'IX_SchedulingBooking_Organizer_Window'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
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
  '66a06f34-75f3-4bb3-b23d-ed4cd2619b53',
  'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809',
  'PK_SchedulingBooking',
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
      "existing"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
      AND "existing"."Name" = 'PK_SchedulingBooking'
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
  'b67f4bd2-0511-4ad7-9dfc-797dcaf02b41',
  "ei"."ID",
  'BB2AA8FC-8790-4D5A-B6D4-C7DDB45603E0',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
  AND "ei"."Name" = 'PK_SchedulingBooking'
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
  '7a096c4a-ed2f-4336-8688-6ef43b4f17b9',
  'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809',
  'UQ_SchedulingBooking_OperationKey',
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
      "existing"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
      AND "existing"."Name" = 'UQ_SchedulingBooking_OperationKey'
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
  '1ada5aad-943e-4829-95ba-351d32b8a489',
  "ei"."ID",
  'DC63CFAD-1521-4A5E-B439-A6BC134CEC07',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'
  AND "ei"."Name" = 'UQ_SchedulingBooking_OperationKey'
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
  '97ff4a91-3dab-4013-b60f-683b0b9d5de6',
  'E6C7224A-1867-4AFD-8942-C1213372E60D',
  'PK_CalendarAvailabilityAccount',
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
      "existing"."EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'
      AND "existing"."Name" = 'PK_CalendarAvailabilityAccount'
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
  '7b4f3569-8225-44d1-9e70-3fc732ee2f9a',
  "ei"."ID",
  '711BD511-DFA7-4D31-A44A-949D9C9DF87A',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'
  AND "ei"."Name" = 'PK_CalendarAvailabilityAccount'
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
  '9507735e-8a49-4d87-a05c-363269f21e8f',
  'E6C7224A-1867-4AFD-8942-C1213372E60D',
  'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal',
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
      "existing"."EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'
      AND "existing"."Name" = 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal'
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
  'f88e9e88-7a7d-42b0-a779-937de6d48831',
  "ei"."ID",
  '7442077B-4911-425F-A522-9CABFDC71228',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'
  AND "ei"."Name" = 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal'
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
  'd8aa168e-608f-4a0f-a3c6-7666ea984bf0',
  "ei"."ID",
  '109F9458-C2F5-46E9-B3BD-C86E53EC3410',
  NULL,
  2,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'
  AND "ei"."Name" = 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal'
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
  'b4ccfd6c-3f88-420a-abad-030e15646847',
  "ei"."ID",
  '7CCD38F5-E05E-4B35-8F07-529BAC450B92',
  NULL,
  3,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'
  AND "ei"."Name" = 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 3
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
  '43107173-72e5-4c59-845d-72acf3c03ab0',
  "ei"."ID",
  '92798A15-284D-4BAC-8710-E21B5BE8DAD5',
  NULL,
  4,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'
  AND "ei"."Name" = 'UQ_CalendarAvailabilityAccount_Owner_Acct_Cal'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 4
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
  'add0ecb4-5565-40bf-833a-79c6ec050e81',
  'FAC5924A-43DA-42E6-903B-135C3D04EDEA',
  'PK_SchedulingHostPool',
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
      "existing"."EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'
      AND "existing"."Name" = 'PK_SchedulingHostPool'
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
  '843eab00-70cd-4896-820d-fb7f9307089a',
  "ei"."ID",
  '3202249F-D16C-4AA6-9C2B-96C859600792',
  NULL,
  1,
  'Key',
  'ASC'
FROM __mj."EntityIndex" AS "ei"
WHERE
  "ei"."EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'
  AND "ei"."Name" = 'PK_SchedulingHostPool'
  AND "ei"."Status" = 'Active'
  AND NOT EXISTS(
    SELECT
      1
    FROM __mj."EntityIndexField" AS "existingField"
    WHERE
      "existingField"."EntityIndexID" = "ei"."ID" AND "existingField"."Sequence" = 1
  );
/* SQL text to sync 3 entity field value row(s) for entity field ID 50C1E862-FDE8-4E58-A906-01DFD56B9ED6 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'aad8d8d3-9294-44ca-8d1d-ab9a33c8181c',
    '50C1E862-FDE8-4E58-A906-01DFD56B9ED6',
    1,
    'Organizer',
    'Organizer',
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
    'bd10e269-a07d-451d-8977-6bae25b014dd',
    '50C1E862-FDE8-4E58-A906-01DFD56B9ED6',
    2,
    'PoolMember',
    'PoolMember',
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
    '6ad4fd47-a3f7-4ca7-a412-bebabc7ed3ec',
    '50C1E862-FDE8-4E58-A906-01DFD56B9ED6',
    3,
    'RequiredHost',
    'RequiredHost',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 50C1E862-FDE8-4E58-A906-01DFD56B9ED6 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '50C1E862-FDE8-4E58-A906-01DFD56B9ED6';
/* SQL text to sync 3 entity field value row(s) for entity field ID 4799F35A-7C96-4626-9295-1013900E3CB7 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '49cde219-6fe7-4ae5-8e43-ae916f641659',
    '4799F35A-7C96-4626-9295-1013900E3CB7',
    1,
    'Accepted',
    'Accepted',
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
    '3b2964a3-16be-40e2-918b-4714cc3fd15a',
    '4799F35A-7C96-4626-9295-1013900E3CB7',
    2,
    'Pending',
    'Pending',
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
    'e99f7554-36dc-45ac-a810-d92fdd4cd554',
    '4799F35A-7C96-4626-9295-1013900E3CB7',
    3,
    'Revoked',
    'Revoked',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 4799F35A-7C96-4626-9295-1013900E3CB7 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '4799F35A-7C96-4626-9295-1013900E3CB7';
/* SQL text to sync 3 entity field value row(s) for entity field ID 34613122-AD9B-4B78-9104-BBABEB274DE2 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '834f8a20-10da-45c2-a6b8-1778ee8fcf3f',
    '34613122-AD9B-4B78-9104-BBABEB274DE2',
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
    '4572ccf7-4858-4fc5-810e-1f5bb9b35e59',
    '34613122-AD9B-4B78-9104-BBABEB274DE2',
    2,
    'Paused',
    'Paused',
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
    '17f1003a-7d00-43d4-ba2d-fa4517fb2c06',
    '34613122-AD9B-4B78-9104-BBABEB274DE2',
    3,
    'Removed',
    'Removed',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 34613122-AD9B-4B78-9104-BBABEB274DE2 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '34613122-AD9B-4B78-9104-BBABEB274DE2';
/* SQL text to sync 3 entity field value row(s) for entity field ID C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'ac882e44-8d7c-4b1d-b20d-dcbea03ac10a',
    'C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA',
    1,
    'Collective',
    'Collective',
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
    '0ad29808-2cb4-459b-b90c-3f01f1f19d1a',
    'C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA',
    2,
    'OneOnOne',
    'OneOnOne',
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
    '171fd783-dd27-4f6a-8dbc-14fc705a615d',
    'C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA',
    3,
    'RoundRobin',
    'RoundRobin',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'C01FA7FF-6B14-4FE2-89DF-5F6FD85D25CA';
/* SQL text to sync 7 entity field value row(s) for entity field ID A5765203-4FC0-4260-BFAF-968C2EF4FDCA */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'eef2c910-c881-4a51-9cee-a9f9166f35e6',
    'A5765203-4FC0-4260-BFAF-968C2EF4FDCA',
    1,
    'AutoConference',
    'AutoConference',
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
    '5d1b4b3e-5566-4934-ba41-8e9b4bfc7e06',
    'A5765203-4FC0-4260-BFAF-968C2EF4FDCA',
    2,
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
    '8f6f26d5-2d04-4c77-8f1d-3ede5c2b9890',
    'A5765203-4FC0-4260-BFAF-968C2EF4FDCA',
    3,
    'GoogleMeet',
    'GoogleMeet',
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
    'b51a2191-2065-4222-b9a5-49f383103cf6',
    'A5765203-4FC0-4260-BFAF-968C2EF4FDCA',
    4,
    'InPerson',
    'InPerson',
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
    '37398426-4830-4964-884b-1aa9591cf28f',
    'A5765203-4FC0-4260-BFAF-968C2EF4FDCA',
    5,
    'MJMeet',
    'MJMeet',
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
    'eb0491ea-f634-4fa6-8463-3dc673470032',
    'A5765203-4FC0-4260-BFAF-968C2EF4FDCA',
    6,
    'Phone',
    'Phone',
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
    '571193a4-6046-4164-a535-fe6efd5c747d',
    'A5765203-4FC0-4260-BFAF-968C2EF4FDCA',
    7,
    'Teams',
    'Teams',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID A5765203-4FC0-4260-BFAF-968C2EF4FDCA */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'A5765203-4FC0-4260-BFAF-968C2EF4FDCA';
/* SQL text to sync 3 entity field value row(s) for entity field ID 9029ACE6-EF5B-462F-8AA9-CF27604EFF89 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'd9c41cef-1c42-41b3-ae19-062feabb5107',
    '9029ACE6-EF5B-462F-8AA9-CF27604EFF89',
    1,
    'AlwaysVerify',
    'AlwaysVerify',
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
    '366d4545-76e7-4399-8a11-93132f176d34',
    '9029ACE6-EF5B-462F-8AA9-CF27604EFF89',
    2,
    'RequestOnly',
    'RequestOnly',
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
    'fbc2fdda-f85a-40b8-9c47-c110a1a4498f',
    '9029ACE6-EF5B-462F-8AA9-CF27604EFF89',
    3,
    'RiskBased',
    'RiskBased',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 9029ACE6-EF5B-462F-8AA9-CF27604EFF89 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '9029ACE6-EF5B-462F-8AA9-CF27604EFF89';
/* SQL text to sync 4 entity field value row(s) for entity field ID 55C9CA59-DE07-4B39-B755-40DCAF0DCCEC */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '42fc52de-5727-43a9-b9a2-48de3762a70d',
    '55C9CA59-DE07-4B39-B755-40DCAF0DCCEC',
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
    'b525ab19-0113-4fa5-bd35-6fcc6a2aced0',
    '55C9CA59-DE07-4B39-B755-40DCAF0DCCEC',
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
    'e6308784-979e-4462-9101-2eb6b71fdecd',
    '55C9CA59-DE07-4B39-B755-40DCAF0DCCEC',
    3,
    'Paused',
    'Paused',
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
    '9dd5623d-b30d-40d1-8d5b-be1e73c9e349',
    '55C9CA59-DE07-4B39-B755-40DCAF0DCCEC',
    4,
    'Published',
    'Published',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 55C9CA59-DE07-4B39-B755-40DCAF0DCCEC */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '55C9CA59-DE07-4B39-B755-40DCAF0DCCEC';
/* SQL text to sync 4 entity field value row(s) for entity field ID 37C730C2-8FAE-470B-99EC-A13FE80F1A29 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'd69be76e-fb5a-4e99-aa84-5c5dfd543f91',
    '37C730C2-8FAE-470B-99EC-A13FE80F1A29',
    1,
    'AgentAction',
    'AgentAction',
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
    '9d525f75-a73c-412f-b356-6db0baf688d8',
    '37C730C2-8FAE-470B-99EC-A13FE80F1A29',
    2,
    'InboxScheduler',
    'InboxScheduler',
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
    '6c6c937b-3818-4af7-b247-8b58b7724110',
    '37C730C2-8FAE-470B-99EC-A13FE80F1A29',
    3,
    'PublicBooking',
    'PublicBooking',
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
    '07b0ace9-a627-454f-9e74-9e37069b4b70',
    '37C730C2-8FAE-470B-99EC-A13FE80F1A29',
    4,
    'TimePoll',
    'TimePoll',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 37C730C2-8FAE-470B-99EC-A13FE80F1A29 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '37C730C2-8FAE-470B-99EC-A13FE80F1A29';
/* SQL text to sync 8 entity field value row(s) for entity field ID 3DC28CBB-182A-4C4E-8E89-1538ED15FAD1 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '8866f876-f2de-4aaf-a31b-3414f9902ee7',
    '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1',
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
    '69c11a26-c1bd-4702-8834-6f40965cd812',
    '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1',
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
    '7a67741b-0fc5-49ec-8483-88f9e529acec',
    '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1',
    3,
    'Confirming',
    'Confirming',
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
    '3578d2b0-1da3-4fd8-a4a5-ab61599e4d83',
    '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1',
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
    'e28ea885-d284-4c29-8ee4-5f771d9cf930',
    '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1',
    5,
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
    'aff25bc3-8726-4b6f-8a81-9d82beb9a5d2',
    '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1',
    6,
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
    'eb6fc31b-2162-4323-9c18-a8168c7cb577',
    '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1',
    7,
    'PendingVerification',
    'PendingVerification',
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
    '09c06a8b-9418-465f-8e1a-ddd88222dfd2',
    '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1',
    8,
    'Rescheduled',
    'Rescheduled',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 3DC28CBB-182A-4C4E-8E89-1538ED15FAD1 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '3DC28CBB-182A-4C4E-8E89-1538ED15FAD1';
/* SQL text to sync 3 entity field value row(s) for entity field ID 3D038BBE-7CB2-44E0-98E1-992DF74EF09A */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '25595720-bdd2-4ef6-8683-4839dac9eeaf',
    '3D038BBE-7CB2-44E0-98E1-992DF74EF09A',
    1,
    'Elevated',
    'Elevated',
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
    '1bb6b404-e6f9-4118-9143-c78564973f91',
    '3D038BBE-7CB2-44E0-98E1-992DF74EF09A',
    2,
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
    'ea6431a4-3e84-4a71-8c84-406b67e68a56',
    '3D038BBE-7CB2-44E0-98E1-992DF74EF09A',
    3,
    'Low',
    'Low',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 3D038BBE-7CB2-44E0-98E1-992DF74EF09A */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '3D038BBE-7CB2-44E0-98E1-992DF74EF09A';
/* SQL text to sync 4 entity field value row(s) for entity field ID 979721A5-F74A-4A93-8E03-C839D822F711 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '974e3a16-b470-4ff1-b4a8-e6114e5a41f8',
    '979721A5-F74A-4A93-8E03-C839D822F711',
    1,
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
    'd757784e-f6bb-4136-aade-2dc92c44c7b2',
    '979721A5-F74A-4A93-8E03-C839D822F711',
    2,
    'NotRequired',
    'NotRequired',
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
    '68bd10ff-1dc4-4e82-a499-c31e1f3d458f',
    '979721A5-F74A-4A93-8E03-C839D822F711',
    3,
    'Pending',
    'Pending',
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
    'feaa955e-62e8-4742-8a13-dec045c9edf0',
    '979721A5-F74A-4A93-8E03-C839D822F711',
    4,
    'Verified',
    'Verified',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 979721A5-F74A-4A93-8E03-C839D822F711 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '979721A5-F74A-4A93-8E03-C839D822F711';
/* SQL text to sync 4 entity field value row(s) for entity field ID B764606A-779F-4586-A150-23AFBB3B55C2 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'fe4bd6fb-0962-4e86-a1bb-3845f55503cb',
    'B764606A-779F-4586-A150-23AFBB3B55C2',
    1,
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
    '08c361c9-7f82-431e-9c97-e983b757202d',
    'B764606A-779F-4586-A150-23AFBB3B55C2',
    2,
    'NotApplicable',
    'NotApplicable',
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
    '7f0e00c9-884f-49ba-b198-355eb396b33d',
    'B764606A-779F-4586-A150-23AFBB3B55C2',
    3,
    'PendingRetry',
    'PendingRetry',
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
    'bf362dcc-a09a-4c1e-b41e-6e07d7332ae1',
    'B764606A-779F-4586-A150-23AFBB3B55C2',
    4,
    'Provisioned',
    'Provisioned',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID B764606A-779F-4586-A150-23AFBB3B55C2 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'B764606A-779F-4586-A150-23AFBB3B55C2';
/* SQL text to sync 1 entity field value row(s) for entity field ID 29B5AE62-1358-441F-861E-7404F74D287A */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '72775e37-c4a8-4cee-9d26-a3bf0dac4f33',
    '29B5AE62-1358-441F-861E-7404F74D287A',
    1,
    'Booking',
    'Booking',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to sync 4 entity field value row(s) for entity field ID 109F9458-C2F5-46E9-B3BD-C86E53EC3410 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '61340d05-20c1-48fd-b648-5c4d0f356807',
    '109F9458-C2F5-46E9-B3BD-C86E53EC3410',
    1,
    'CalDAV',
    'CalDAV',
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
    '45bd5ace-7129-4f9f-8011-5034600c337a',
    '109F9458-C2F5-46E9-B3BD-C86E53EC3410',
    2,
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
    'cda1d8cd-b0dc-4ec2-96f2-b113880d5a7f',
    '109F9458-C2F5-46E9-B3BD-C86E53EC3410',
    3,
    'LocalJson',
    'LocalJson',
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
    '67ae7ef2-a062-47ad-bab6-9dce789fe1fe',
    '109F9458-C2F5-46E9-B3BD-C86E53EC3410',
    4,
    'MSGraph',
    'MSGraph',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 109F9458-C2F5-46E9-B3BD-C86E53EC3410 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '109F9458-C2F5-46E9-B3BD-C86E53EC3410';
/* SQL text to sync 3 entity field value row(s) for entity field ID 6E9022A3-5C14-4761-822E-49A59D8EBFF1 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'c85e7807-b814-4aa6-afa2-ecb3f6bad43b',
    '6E9022A3-5C14-4761-822E-49A59D8EBFF1',
    1,
    'Both',
    'Both',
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
    '6ac98436-2cdb-4c16-a74b-95ba4a1e6a54',
    '6E9022A3-5C14-4761-822E-49A59D8EBFF1',
    2,
    'OwnerOnly',
    'OwnerOnly',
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
    'd49f3cd6-82a7-410b-8690-7ff88c8fd095',
    '6E9022A3-5C14-4761-822E-49A59D8EBFF1',
    3,
    'PublicOnly',
    'PublicOnly',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 6E9022A3-5C14-4761-822E-49A59D8EBFF1 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '6E9022A3-5C14-4761-822E-49A59D8EBFF1';
/* SQL text to sync 4 entity field value row(s) for entity field ID 68BB4985-978C-4570-ADD9-97E9566E1231 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '0cf47b2e-cc08-40ef-84e2-3d700dcd2f4f',
    '68BB4985-978C-4570-ADD9-97E9566E1231',
    1,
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
    'e6326e0c-947a-4c90-b051-204dc0773d26',
    '68BB4985-978C-4570-ADD9-97E9566E1231',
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
    '98e33cb3-1d12-4c68-b69e-3538072043d3',
    '68BB4985-978C-4570-ADD9-97E9566E1231',
    3,
    'Stale',
    'Stale',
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
    'fd85e2af-556d-4ce4-8b08-d3b8c713c9d6',
    '68BB4985-978C-4570-ADD9-97E9566E1231',
    4,
    'TokenExpired',
    'TokenExpired',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 68BB4985-978C-4570-ADD9-97E9566E1231 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '68BB4985-978C-4570-ADD9-97E9566E1231';
/* SQL text to sync 3 entity field value row(s) for entity field ID DE9919B6-DE80-48F6-B6A6-ADC7BB934A03 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '54b65e3a-4b8e-47c7-8d11-51a71b8304ab',
    'DE9919B6-DE80-48F6-B6A6-ADC7BB934A03',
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
    'e3ce721a-7597-4c98-bd8d-69f8f3566254',
    'DE9919B6-DE80-48F6-B6A6-ADC7BB934A03',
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
    '753ad197-520c-48c2-83eb-88db29b0b018',
    'DE9919B6-DE80-48F6-B6A6-ADC7BB934A03',
    3,
    'Paused',
    'Paused',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID DE9919B6-DE80-48F6-B6A6-ADC7BB934A03 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'DE9919B6-DE80-48F6-B6A6-ADC7BB934A03';
/* SQL text to sync 4 entity field value row(s) for entity field ID 114504A0-2306-4965-A158-BC5B53FDF5C9 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '3abe09ca-1811-4df0-89b5-e0e2abc4f6eb',
    '114504A0-2306-4965-A158-BC5B53FDF5C9',
    1,
    'Busy',
    'Busy',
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
    '7953fd94-d5ad-4c64-9f81-4eb8ac6fcc2d',
    '114504A0-2306-4965-A158-BC5B53FDF5C9',
    2,
    'OOO',
    'OOO',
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
    '8639c9e9-feba-45e0-b257-82bd00ec524d',
    '114504A0-2306-4965-A158-BC5B53FDF5C9',
    3,
    'Tentative',
    'Tentative',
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
    'e22ab4b9-c2fb-4693-aee7-9419c4abbe48',
    '114504A0-2306-4965-A158-BC5B53FDF5C9',
    4,
    'Unverified',
    'Unverified',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 114504A0-2306-4965-A158-BC5B53FDF5C9 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '114504A0-2306-4965-A158-BC5B53FDF5C9';
/* SQL text to sync 3 entity field value row(s) for entity field ID DE53F09C-85F6-4717-96E8-401B9197D43F */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    'f745ac01-eb94-47bc-a6b3-89ec44aefc79',
    'DE53F09C-85F6-4717-96E8-401B9197D43F',
    1,
    'Both',
    'Both',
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
    '57e7d1b2-19b1-4fa3-826c-4a67fc1a7813',
    'DE53F09C-85F6-4717-96E8-401B9197D43F',
    2,
    'OwnerOnly',
    'OwnerOnly',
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
    'bb17d718-2284-4264-9cf8-303d1f79c5cc',
    'DE53F09C-85F6-4717-96E8-401B9197D43F',
    3,
    'PublicOnly',
    'PublicOnly',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID DE53F09C-85F6-4717-96E8-401B9197D43F */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'DE53F09C-85F6-4717-96E8-401B9197D43F';
/* SQL text to sync 2 entity field value row(s) for entity field ID 87C21F22-DA17-4597-BFA5-6E1C97F3B272 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '7dd69d0d-05fd-406f-a453-b4f3eb319d28',
    '87C21F22-DA17-4597-BFA5-6E1C97F3B272',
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
    'c82c9277-2b04-4c90-9bbc-b6222ad29416',
    '87C21F22-DA17-4597-BFA5-6E1C97F3B272',
    2,
    'Archived',
    'Archived',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 87C21F22-DA17-4597-BFA5-6E1C97F3B272 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '87C21F22-DA17-4597-BFA5-6E1C97F3B272';
/* SQL text to sync 3 entity field value row(s) for entity field ID 2CA1B09A-998C-4097-81D7-CE2E04C5DFCA */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '2b1d383f-e8bd-4791-b28a-71b574b4fbf0',
    '2CA1B09A-998C-4097-81D7-CE2E04C5DFCA',
    1,
    'Collective',
    'Collective',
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
    '1eb8bb96-c705-4115-b62a-8b492408cf98',
    '2CA1B09A-998C-4097-81D7-CE2E04C5DFCA',
    2,
    'OneOnOne',
    'OneOnOne',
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
    '73383736-845b-47ed-be50-110513ddd484',
    '2CA1B09A-998C-4097-81D7-CE2E04C5DFCA',
    3,
    'RoundRobin',
    'RoundRobin',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 2CA1B09A-998C-4097-81D7-CE2E04C5DFCA */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '2CA1B09A-998C-4097-81D7-CE2E04C5DFCA';
/* SQL text to sync 3 entity field value row(s) for entity field ID 7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '895558cb-1977-48bf-9ee3-ece2a9743120',
    '7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF',
    1,
    'Balanced',
    'Balanced',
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
    '3b39bace-2e95-4fe8-94a9-8185ba34c25a',
    '7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF',
    2,
    'Priority',
    'Priority',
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
    '8acf5e7d-7755-489c-89a8-d648b5a6eacd',
    '7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF',
    3,
    'Weighted',
    'Weighted',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID 7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = '7444CB61-F2F4-4F5E-B0FB-EBA7BB73C2FF';
/* SQL text to sync 3 entity field value row(s) for entity field ID FF922410-006C-4BD0-9477-D6B9A6A5D942 */
INSERT INTO __mj."EntityFieldValue" (
  "ID",
  "EntityFieldID",
  "Sequence",
  "Value",
  "Code",
  "Source",
  "__mj_CreatedAt",
  "__mj_UpdatedAt"
)
VALUES
  (
    '87cc7b02-0d1a-4905-83b7-0cffa4fa603b',
    'FF922410-006C-4BD0-9477-D6B9A6A5D942',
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
    '538634f2-ba75-4726-b517-f7055d816a7a',
    'FF922410-006C-4BD0-9477-D6B9A6A5D942',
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
    'c1f9b362-634a-4a79-96e5-e2f8c8189ec0',
    'FF922410-006C-4BD0-9477-D6B9A6A5D942',
    3,
    'Paused',
    'Paused',
    'Check',
    NOW(),
    NOW()
  );
/* SQL text to update ValueListType for entity field ID FF922410-006C-4BD0-9477-D6B9A6A5D942 */
UPDATE __mj."EntityField" SET "ValueListType" = 'List'
WHERE
  "ID" = 'FF922410-006C-4BD0-9477-D6B9A6A5D942';
/* Deterministic search-flag hygiene — seed name fields */
UPDATE __mj."EntityField" SET "IncludeInUserSearchAPI" = TRUE, "UserSearchPredicateAPI" = 'BeginsWith'
WHERE
  "ID" IN (
    SELECT
      "ranked"."ID"
    FROM (
      SELECT
        "f"."ID",
        ROW_NUMBER() OVER (
          PARTITION BY "f"."EntityID"
          ORDER BY "f"."Sequence" NULLS FIRST, "f"."Name" NULLS FIRST
        ) AS "rn"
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
/* Create Entity Relationship: MJ: Scheduling Host Pools -> MJ: Scheduling Bookings (One To Many via HostPoolID) */;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '73d6a91e-df4b-4451-a6cc-5e73e0ee6db7' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "RelatedEntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "RelatedEntityJoinField" = 'HostPoolID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('73d6a91e-df4b-4451-a6cc-5e73e0ee6db7', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'HostPoolID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '93e04ea1-5f7e-479f-b18d-df7701d73f01' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "RelatedEntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "RelatedEntityJoinField" = 'HostPoolID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('93e04ea1-5f7e-479f-b18d-df7701d73f01', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'HostPoolID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'f8a76ba4-7b56-423c-ab2e-9521fca0cbc1' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "RelatedEntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "RelatedEntityJoinField" = 'HostPoolID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f8a76ba4-7b56-423c-ab2e-9521fca0cbc1', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'HostPoolID', 'One To Many', TRUE, TRUE, 3, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'de12a9b6-0f8f-4e3d-a0c6-60000eeb8c45' OR ("EntityID" = '8B00BCF6-C9FC-47A4-8C9C-5EEA0A7CC34A' AND "RelatedEntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "RelatedEntityJoinField" = 'PublicEndpointID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('de12a9b6-0f8f-4e3d-a0c6-60000eeb8c45', '8B00BCF6-C9FC-47A4-8C9C-5EEA0A7CC34A', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'PublicEndpointID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ff042d00-1612-4596-9370-3dffd5d054b8' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "RelatedEntityJoinField" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ff042d00-1612-4596-9370-3dffd5d054b8', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA', 'OwnerUserID', 'One To Many', TRUE, TRUE, 192, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'f802d435-e8a4-4eae-9274-3ee4d6a7d9c1' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "RelatedEntityJoinField" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('f802d435-e8a4-4eae-9274-3ee4d6a7d9c1', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '40148653-124C-4C8B-84D5-3D5603987B4E', 'OwnerUserID', 'One To Many', TRUE, TRUE, 193, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'c2529ec0-d7c7-4783-ac8d-7f6a590cef48' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "RelatedEntityJoinField" = 'OrganizerUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('c2529ec0-d7c7-4783-ac8d-7f6a590cef48', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'OrganizerUserID', 'One To Many', TRUE, TRUE, 194, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'b4e238f0-f917-4c4c-bcc0-3bf1a9385b3b' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "RelatedEntityJoinField" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b4e238f0-f917-4c4c-bcc0-3bf1a9385b3b', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'OwnerUserID', 'One To Many', TRUE, TRUE, 195, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '0d5c54aa-87e6-4310-8788-f7eb4e6b1f9e' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "RelatedEntityJoinField" = 'UserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0d5c54aa-87e6-4310-8788-f7eb4e6b1f9e', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'UserID', 'One To Many', TRUE, TRUE, 196, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'b8c67681-2862-4d46-8299-68a1f5d39f2b' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "RelatedEntityJoinField" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b8c67681-2862-4d46-8299-68a1f5d39f2b', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', '1CA46694-2076-474F-BF3A-B74ACAC82808', 'OwnerUserID', 'One To Many', TRUE, TRUE, 197, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '6f71fae3-98f5-43ae-a646-2a7aaba4bd04' OR ("EntityID" = 'E1238F34-2837-EF11-86D4-6045BDEE16E6' AND "RelatedEntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "RelatedEntityJoinField" = 'OwnerUserID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('6f71fae3-98f5-43ae-a646-2a7aaba4bd04', 'E1238F34-2837-EF11-86D4-6045BDEE16E6', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'OwnerUserID', 'One To Many', TRUE, TRUE, 198, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'bbf87143-2161-4065-b4f4-c6e6024590fc' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "RelatedEntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "RelatedEntityJoinField" = 'EventTypeID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('bbf87143-2161-4065-b4f4-c6e6024590fc', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'EventTypeID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '599c5398-00db-482b-9c77-1167a8ecc12d' OR ("EntityID" = '732C52C9-E214-4011-9292-83C0BFBEB87D' AND "RelatedEntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "RelatedEntityJoinField" = 'InboxAccountID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('599c5398-00db-482b-9c77-1167a8ecc12d', '732C52C9-E214-4011-9292-83C0BFBEB87D', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'InboxAccountID', 'One To Many', TRUE, TRUE, 3, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'cc80d981-a776-4867-b538-e1c4d8d4bf1f' OR ("EntityID" = 'B37E9516-3933-4B91-899B-9B192F025C71' AND "RelatedEntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "RelatedEntityJoinField" = 'UserConnectedAccountID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('cc80d981-a776-4867-b538-e1c4d8d4bf1f', 'B37E9516-3933-4B91-899B-9B192F025C71', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'UserConnectedAccountID', 'One To Many', TRUE, TRUE, 6, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ed37f691-7ab3-414d-830c-eb2a076a4802' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "RelatedEntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "RelatedEntityJoinField" = 'DefaultScheduleID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ed37f691-7ab3-414d-830c-eb2a076a4802', '1CA46694-2076-474F-BF3A-B74ACAC82808', '846B31FB-7F11-45CA-AED8-694F84AC6DA9', 'DefaultScheduleID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'd2368778-8f70-450e-a9e7-687722eb03a0' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "RelatedEntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "RelatedEntityJoinField" = 'AvailabilityScheduleID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d2368778-8f70-450e-a9e7-687722eb03a0', '1CA46694-2076-474F-BF3A-B74ACAC82808', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'AvailabilityScheduleID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '229c3160-4e04-46fa-a481-5cc7649f1b3f' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "RelatedEntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "RelatedEntityJoinField" = 'AvailabilityAccountID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('229c3160-4e04-46fa-a481-5cc7649f1b3f', 'E6C7224A-1867-4AFD-8942-C1213372E60D', '40148653-124C-4C8B-84D5-3D5603987B4E', 'AvailabilityAccountID', 'One To Many', TRUE, TRUE, 1, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = 'ec0581e4-3c78-4c9a-bf69-3d571170e584' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "RelatedEntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "RelatedEntityJoinField" = 'WriteAvailabilityAccountID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ec0581e4-3c78-4c9a-bf69-3d571170e584', 'E6C7224A-1867-4AFD-8942-C1213372E60D', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809', 'WriteAvailabilityAccountID', 'One To Many', TRUE, TRUE, 2, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityRelationship" WHERE "ID" = '0cae1c61-5575-45e4-8061-448f833555c2' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "RelatedEntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "RelatedEntityJoinField" = 'WriteAvailabilityAccountID')) THEN
    INSERT INTO __mj."EntityRelationship" ("ID", "EntityID", "RelatedEntityID", "RelatedEntityJoinField", "Type", "BundleInAPI", "DisplayInForm", "Sequence", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('0cae1c61-5575-45e4-8061-448f833555c2', 'E6C7224A-1867-4AFD-8942-C1213372E60D', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7', 'WriteAvailabilityAccountID', 'One To Many', TRUE, TRUE, 3, NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a32cb2da-8b43-4b59-9ba7-388705f8b768' OR ("EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' AND "Name" = 'OwnerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a32cb2da-8b43-4b59-9ba7-388705f8b768', 'FAC5924A-43DA-42E6-903B-135C3D04EDEA' /* Entity: MJ: Scheduling Host Pools */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'FAC5924A-43DA-42E6-903B-135C3D04EDEA'), 'OwnerUser', 'Owner User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '5cdcc99e-7e1b-4fa8-8aa1-901fd323cbaa' OR ("EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E' AND "Name" = 'OwnerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('5cdcc99e-7e1b-4fa8-8aa1-901fd323cbaa', '40148653-124C-4C8B-84D5-3D5603987B4E' /* Entity: MJ: Calendar Availability Projections */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '40148653-124C-4C8B-84D5-3D5603987B4E'), 'OwnerUser', 'Owner User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '7d3bd5e8-4416-4f1c-be76-ca90213d2893' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'EventType')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('7d3bd5e8-4416-4f1c-be76-ca90213d2893', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'EventType', 'Event Type', NULL, 'nvarchar', 400, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'd3577872-cba5-418e-b883-bce5bc3a0e50' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'HostPool')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('d3577872-cba5-418e-b883-bce5bc3a0e50', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'HostPool', 'Host Pool', NULL, 'nvarchar', 300, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '36281100-ac22-45e0-8e31-9f42a789909a' OR ("EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' AND "Name" = 'OrganizerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('36281100-ac22-45e0-8e31-9f42a789909a', 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809' /* Entity: MJ: Scheduling Bookings */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'B2E4FA7D-3CFA-4FFE-892B-4524A6E0F809'), 'OrganizerUser', 'Organizer User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b574866b-9219-4e67-8328-227379d42fd7' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'OwnerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b574866b-9219-4e67-8328-227379d42fd7', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'OwnerUser', 'Owner User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'a0ae9bcb-9842-40fb-97b9-bab46dccacd2' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'HostPool')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('a0ae9bcb-9842-40fb-97b9-bab46dccacd2', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'HostPool', 'Host Pool', NULL, 'nvarchar', 300, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '95356b58-1512-41c3-959f-adb031f0bc6f' OR ("EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9' AND "Name" = 'DefaultSchedule')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('95356b58-1512-41c3-959f-adb031f0bc6f', '846B31FB-7F11-45CA-AED8-694F84AC6DA9' /* Entity: MJ: Scheduling Event Types */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '846B31FB-7F11-45CA-AED8-694F84AC6DA9'), 'DefaultSchedule', 'Default Schedule', NULL, 'nvarchar', 300, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '08cc8cad-2c35-4273-8a14-0a834e8e6fd4' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'HostPool')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('08cc8cad-2c35-4273-8a14-0a834e8e6fd4', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'HostPool', 'Host Pool', NULL, 'nvarchar', 300, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'ac598bb2-3317-470d-8e5c-a9b25966cfe4' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'User')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('ac598bb2-3317-470d-8e5c-a9b25966cfe4', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'User', 'User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '2d12e037-d576-4f34-8386-01876ca41d0f' OR ("EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' AND "Name" = 'AvailabilitySchedule')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('2d12e037-d576-4f34-8386-01876ca41d0f', '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7' /* Entity: MJ: Scheduling Host Pool Members */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '9E7A8052-38C8-4FDA-B818-73F4CC5B43D7'), 'AvailabilitySchedule', 'Availability Schedule', NULL, 'nvarchar', 300, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = 'b3e2c995-036e-49ed-be23-3d66915d6fbe' OR ("EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808' AND "Name" = 'OwnerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('b3e2c995-036e-49ed-be23-3d66915d6fbe', '1CA46694-2076-474F-BF3A-B74ACAC82808' /* Entity: MJ: Availability Schedules */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = '1CA46694-2076-474F-BF3A-B74ACAC82808'), 'OwnerUser', 'Owner User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM __mj."EntityField" WHERE "ID" = '32749840-9a19-4166-91ff-53e40fcf4e60' OR ("EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D' AND "Name" = 'OwnerUser')) THEN
    INSERT INTO __mj."EntityField" ("ID", "EntityID", "Sequence", "Name", "DisplayName", "Description", "Type", "Length", "Precision", "Scale", "AllowsNull", "DefaultValue", "AutoIncrement", "AllowUpdateAPI", "IsVirtual", "IsComputed", "RelatedEntityID", "RelatedEntityFieldName", "IsNameField", "IncludeInUserSearchAPI", "IncludeRelatedEntityNameFieldInBaseView", "DefaultInView", "IsPrimaryKey", "IsUnique", "RelatedEntityDisplayType", "__mj_CreatedAt", "__mj_UpdatedAt") VALUES ('32749840-9a19-4166-91ff-53e40fcf4e60', 'E6C7224A-1867-4AFD-8942-C1213372E60D' /* Entity: MJ: Calendar Availability Accounts */, (SELECT COALESCE(MAX("Sequence"), 0) + 1 FROM __mj."EntityField" WHERE "EntityID" = 'E6C7224A-1867-4AFD-8942-C1213372E60D'), 'OwnerUser', 'Owner User', NULL, 'nvarchar', 200, 0, 0, TRUE, NULL, FALSE, FALSE, TRUE, FALSE, NULL, NULL, FALSE, FALSE, FALSE, FALSE, FALSE, FALSE, 'Search', NOW(), NOW());
  END IF;
END $$;

-- ===================== CodeGen (native PG, baked) =====================

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Availability Schedules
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
          AND t.relname = 'AvailabilitySchedule'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_availability_schedule_owner_user_id"
            ON "__mj"."AvailabilitySchedule" ("OwnerUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Availability Schedules
-- Item: vwAvailabilitySchedules
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Availability Schedules
-----               SCHEMA:      __mj
-----               BASE TABLE:  AvailabilitySchedule
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwAvailabilitySchedules"
AS
SELECT
    a.*,
    MJUser_OwnerUserID."Name" AS "OwnerUser"
FROM
    "__mj"."AvailabilitySchedule" AS a
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "a"."OwnerUserID" = MJUser_OwnerUserID."ID"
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
    AND c.relname = 'vwAvailabilitySchedules'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAvailabilitySchedules', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAvailabilitySchedules'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAvailabilitySchedules');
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
        AND tc.relname = 'vwAvailabilitySchedules'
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
                           AND tc.relname = 'vwAvailabilitySchedules'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwAvailabilitySchedules', v_target_owner_name) AS label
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
      '__mj', 'vwAvailabilitySchedules', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwAvailabilitySchedules" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwAvailabilitySchedules', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwAvailabilitySchedules', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwAvailabilitySchedules'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwAvailabilitySchedules');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwAvailabilitySchedules" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAvailabilitySchedules" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAvailabilitySchedules" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwAvailabilitySchedules" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAvailabilitySchedules" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAvailabilitySchedules" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwAvailabilitySchedules" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."AvailabilitySchedule" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwAvailabilitySchedules'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Availability Schedules
-- Item: spCreateAvailabilitySchedule
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR AvailabilitySchedule
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateAvailabilitySchedule'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateAvailabilitySchedule"(
    p_id UUID DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_name varchar(150) DEFAULT NULL,
    p_timezone varchar(100) DEFAULT NULL,
    p_weekstartson SMALLINT DEFAULT NULL,
    p_isdefault BOOLEAN DEFAULT NULL,
    p_maxbookingsperday_clear boolean DEFAULT false,
    p_maxbookingsperday int DEFAULT NULL,
    p_maxbookingsperweek_clear boolean DEFAULT false,
    p_maxbookingsperweek int DEFAULT NULL,
    p_weeklywindowsjson TEXT DEFAULT NULL,
    p_dateoverridesjson_clear boolean DEFAULT false,
    p_dateoverridesjson TEXT DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwAvailabilitySchedules" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."AvailabilitySchedule"
        (
            "ID",
            "OwnerUserID",
                "Name",
                "TimeZone",
                "WeekStartsOn",
                "IsDefault",
                "MaxBookingsPerDay",
                "MaxBookingsPerWeek",
                "WeeklyWindowsJSON",
                "DateOverridesJSON",
                "Status"
        )
    VALUES
        (
            v_new_id,
            p_owneruserid,
                p_name,
                COALESCE(p_timezone, 'America/Chicago'),
                COALESCE(p_weekstartson, 0),
                COALESCE(p_isdefault, FALSE),
                CASE WHEN p_maxbookingsperday_clear = true THEN NULL ELSE COALESCE(p_maxbookingsperday, NULL) END,
                CASE WHEN p_maxbookingsperweek_clear = true THEN NULL ELSE COALESCE(p_maxbookingsperweek, NULL) END,
                p_weeklywindowsjson,
                CASE WHEN p_dateoverridesjson_clear = true THEN NULL ELSE COALESCE(p_dateoverridesjson, NULL) END,
                COALESCE(p_status, 'Active')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwAvailabilitySchedules"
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
          AND p.proname = 'spCreateAvailabilitySchedule'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."AvailabilitySchedule" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."AvailabilitySchedule" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAvailabilitySchedule" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateAvailabilitySchedule" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Availability Schedules
-- Item: spUpdateAvailabilitySchedule
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR AvailabilitySchedule
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateAvailabilitySchedule'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateAvailabilitySchedule"(
    p_id UUID,
    p_owneruserid UUID DEFAULT NULL,
    p_name varchar(150) DEFAULT NULL,
    p_timezone varchar(100) DEFAULT NULL,
    p_weekstartson SMALLINT DEFAULT NULL,
    p_isdefault BOOLEAN DEFAULT NULL,
    p_maxbookingsperday_clear boolean DEFAULT false,
    p_maxbookingsperday int DEFAULT NULL,
    p_maxbookingsperweek_clear boolean DEFAULT false,
    p_maxbookingsperweek int DEFAULT NULL,
    p_weeklywindowsjson TEXT DEFAULT NULL,
    p_dateoverridesjson_clear boolean DEFAULT false,
    p_dateoverridesjson TEXT DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwAvailabilitySchedules" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."AvailabilitySchedule"
    SET
        "OwnerUserID" = COALESCE(p_owneruserid, "OwnerUserID"),
        "Name" = COALESCE(p_name, "Name"),
        "TimeZone" = COALESCE(p_timezone, "TimeZone"),
        "WeekStartsOn" = COALESCE(p_weekstartson, "WeekStartsOn"),
        "IsDefault" = COALESCE(p_isdefault, "IsDefault"),
        "MaxBookingsPerDay" = CASE WHEN p_maxbookingsperday_clear = true THEN NULL ELSE COALESCE(p_maxbookingsperday, "MaxBookingsPerDay") END,
        "MaxBookingsPerWeek" = CASE WHEN p_maxbookingsperweek_clear = true THEN NULL ELSE COALESCE(p_maxbookingsperweek, "MaxBookingsPerWeek") END,
        "WeeklyWindowsJSON" = COALESCE(p_weeklywindowsjson, "WeeklyWindowsJSON"),
        "DateOverridesJSON" = CASE WHEN p_dateoverridesjson_clear = true THEN NULL ELSE COALESCE(p_dateoverridesjson, "DateOverridesJSON") END,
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
    SELECT * FROM "__mj"."vwAvailabilitySchedules"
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
          AND p.proname = 'spUpdateAvailabilitySchedule'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."AvailabilitySchedule" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."AvailabilitySchedule" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAvailabilitySchedule" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "Name", "TimeZone", "WeekStartsOn", "IsDefault", "MaxBookingsPerDay", "MaxBookingsPerWeek", "WeeklyWindowsJSON", "DateOverridesJSON", "Status") ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateAvailabilitySchedule" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "Name", "TimeZone", "WeekStartsOn", "IsDefault", "MaxBookingsPerDay", "MaxBookingsPerWeek", "WeeklyWindowsJSON", "DateOverridesJSON", "Status") ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the AvailabilitySchedule table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_availability_schedule"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_availability_schedule" ON "__mj"."AvailabilitySchedule";

CREATE TRIGGER "trg_update_availability_schedule"
BEFORE UPDATE ON "__mj"."AvailabilitySchedule"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_availability_schedule"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Availability Schedules
-- Item: spDeleteAvailabilitySchedule
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR AvailabilitySchedule
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteAvailabilitySchedule'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteAvailabilitySchedule"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."AvailabilitySchedule"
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
          AND p.proname = 'spDeleteAvailabilitySchedule'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."AvailabilitySchedule" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."AvailabilitySchedule" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAvailabilitySchedule" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteAvailabilitySchedule" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."AvailabilitySchedule" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Calendar Availability Accounts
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
          AND t.relname = 'CalendarAvailabilityAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_calendar_availability_account_owner_user_id"
            ON "__mj"."CalendarAvailabilityAccount" ("OwnerUserID");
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
          AND t.relname = 'CalendarAvailabilityAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserConnectedAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_calendar_availability_account_user_connected_a"
            ON "__mj"."CalendarAvailabilityAccount" ("UserConnectedAccountID");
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
          AND t.relname = 'CalendarAvailabilityAccount'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'InboxAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_calendar_availability_account_inbox_account_id"
            ON "__mj"."CalendarAvailabilityAccount" ("InboxAccountID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Calendar Availability Accounts
-- Item: vwCalendarAvailabilityAccounts
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Calendar Availability Accounts
-----               SCHEMA:      __mj
-----               BASE TABLE:  CalendarAvailabilityAccount
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwCalendarAvailabilityAccounts"
AS
SELECT
    c.*,
    MJUser_OwnerUserID."Name" AS "OwnerUser"
FROM
    "__mj"."CalendarAvailabilityAccount" AS c
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "c"."OwnerUserID" = MJUser_OwnerUserID."ID"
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
    AND c.relname = 'vwCalendarAvailabilityAccounts'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwCalendarAvailabilityAccounts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwCalendarAvailabilityAccounts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwCalendarAvailabilityAccounts');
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
        AND tc.relname = 'vwCalendarAvailabilityAccounts'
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
                           AND tc.relname = 'vwCalendarAvailabilityAccounts'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwCalendarAvailabilityAccounts', v_target_owner_name) AS label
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
      '__mj', 'vwCalendarAvailabilityAccounts', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwCalendarAvailabilityAccounts" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwCalendarAvailabilityAccounts', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwCalendarAvailabilityAccounts', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwCalendarAvailabilityAccounts'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwCalendarAvailabilityAccounts');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwCalendarAvailabilityAccounts" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCalendarAvailabilityAccounts" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCalendarAvailabilityAccounts" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCalendarAvailabilityAccounts" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCalendarAvailabilityAccounts" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCalendarAvailabilityAccounts" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCalendarAvailabilityAccounts" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."CalendarAvailabilityAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwCalendarAvailabilityAccounts'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Calendar Availability Accounts
-- Item: spCreateCalendarAvailabilityAccount
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR CalendarAvailabilityAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateCalendarAvailabilityAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateCalendarAvailabilityAccount"(
    p_id UUID DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_userconnectedaccountid_clear boolean DEFAULT false,
    p_userconnectedaccountid UUID DEFAULT NULL,
    p_inboxaccountid_clear boolean DEFAULT false,
    p_inboxaccountid UUID DEFAULT NULL,
    p_providerkey varchar(64) DEFAULT NULL,
    p_accountidentifier varchar(255) DEFAULT NULL,
    p_calendarid varchar(255) DEFAULT NULL,
    p_displayname varchar(200) DEFAULT NULL,
    p_includeinfreebusy BOOLEAN DEFAULT NULL,
    p_availabilityscope varchar(20) DEFAULT NULL,
    p_conflictcheckonly BOOLEAN DEFAULT NULL,
    p_isdefaultwritetarget BOOLEAN DEFAULT NULL,
    p_blocktentative BOOLEAN DEFAULT NULL,
    p_blockworkingelsewhere BOOLEAN DEFAULT NULL,
    p_shadowsyncconfigjson_clear boolean DEFAULT false,
    p_shadowsyncconfigjson TEXT DEFAULT NULL,
    p_healthstatus varchar(20) DEFAULT NULL,
    p_lastsyncedat_clear boolean DEFAULT false,
    p_lastsyncedat TIMESTAMPTZ DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwCalendarAvailabilityAccounts" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."CalendarAvailabilityAccount"
        (
            "ID",
            "OwnerUserID",
                "UserConnectedAccountID",
                "InboxAccountID",
                "ProviderKey",
                "AccountIdentifier",
                "CalendarID",
                "DisplayName",
                "IncludeInFreeBusy",
                "AvailabilityScope",
                "ConflictCheckOnly",
                "IsDefaultWriteTarget",
                "BlockTentative",
                "BlockWorkingElsewhere",
                "ShadowSyncConfigJSON",
                "HealthStatus",
                "LastSyncedAt",
                "Status"
        )
    VALUES
        (
            v_new_id,
            p_owneruserid,
                CASE WHEN p_userconnectedaccountid_clear = true THEN NULL ELSE COALESCE(p_userconnectedaccountid, NULL) END,
                CASE WHEN p_inboxaccountid_clear = true THEN NULL ELSE COALESCE(p_inboxaccountid, NULL) END,
                COALESCE(p_providerkey, 'LocalJson'),
                p_accountidentifier,
                COALESCE(p_calendarid, 'primary'),
                p_displayname,
                COALESCE(p_includeinfreebusy, TRUE),
                COALESCE(p_availabilityscope, 'Both'),
                COALESCE(p_conflictcheckonly, FALSE),
                COALESCE(p_isdefaultwritetarget, FALSE),
                COALESCE(p_blocktentative, TRUE),
                COALESCE(p_blockworkingelsewhere, FALSE),
                CASE WHEN p_shadowsyncconfigjson_clear = true THEN NULL ELSE COALESCE(p_shadowsyncconfigjson, NULL) END,
                COALESCE(p_healthstatus, 'Healthy'),
                CASE WHEN p_lastsyncedat_clear = true THEN NULL ELSE COALESCE(p_lastsyncedat, NULL) END,
                COALESCE(p_status, 'Active')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwCalendarAvailabilityAccounts"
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
          AND p.proname = 'spCreateCalendarAvailabilityAccount'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."CalendarAvailabilityAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."CalendarAvailabilityAccount" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateCalendarAvailabilityAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateCalendarAvailabilityAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Calendar Availability Accounts
-- Item: spUpdateCalendarAvailabilityAccount
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR CalendarAvailabilityAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateCalendarAvailabilityAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateCalendarAvailabilityAccount"(
    p_id UUID,
    p_owneruserid UUID DEFAULT NULL,
    p_userconnectedaccountid_clear boolean DEFAULT false,
    p_userconnectedaccountid UUID DEFAULT NULL,
    p_inboxaccountid_clear boolean DEFAULT false,
    p_inboxaccountid UUID DEFAULT NULL,
    p_providerkey varchar(64) DEFAULT NULL,
    p_accountidentifier varchar(255) DEFAULT NULL,
    p_calendarid varchar(255) DEFAULT NULL,
    p_displayname varchar(200) DEFAULT NULL,
    p_includeinfreebusy BOOLEAN DEFAULT NULL,
    p_availabilityscope varchar(20) DEFAULT NULL,
    p_conflictcheckonly BOOLEAN DEFAULT NULL,
    p_isdefaultwritetarget BOOLEAN DEFAULT NULL,
    p_blocktentative BOOLEAN DEFAULT NULL,
    p_blockworkingelsewhere BOOLEAN DEFAULT NULL,
    p_shadowsyncconfigjson_clear boolean DEFAULT false,
    p_shadowsyncconfigjson TEXT DEFAULT NULL,
    p_healthstatus varchar(20) DEFAULT NULL,
    p_lastsyncedat_clear boolean DEFAULT false,
    p_lastsyncedat TIMESTAMPTZ DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwCalendarAvailabilityAccounts" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."CalendarAvailabilityAccount"
    SET
        "OwnerUserID" = COALESCE(p_owneruserid, "OwnerUserID"),
        "UserConnectedAccountID" = CASE WHEN p_userconnectedaccountid_clear = true THEN NULL ELSE COALESCE(p_userconnectedaccountid, "UserConnectedAccountID") END,
        "InboxAccountID" = CASE WHEN p_inboxaccountid_clear = true THEN NULL ELSE COALESCE(p_inboxaccountid, "InboxAccountID") END,
        "ProviderKey" = COALESCE(p_providerkey, "ProviderKey"),
        "AccountIdentifier" = COALESCE(p_accountidentifier, "AccountIdentifier"),
        "CalendarID" = COALESCE(p_calendarid, "CalendarID"),
        "DisplayName" = COALESCE(p_displayname, "DisplayName"),
        "IncludeInFreeBusy" = COALESCE(p_includeinfreebusy, "IncludeInFreeBusy"),
        "AvailabilityScope" = COALESCE(p_availabilityscope, "AvailabilityScope"),
        "ConflictCheckOnly" = COALESCE(p_conflictcheckonly, "ConflictCheckOnly"),
        "IsDefaultWriteTarget" = COALESCE(p_isdefaultwritetarget, "IsDefaultWriteTarget"),
        "BlockTentative" = COALESCE(p_blocktentative, "BlockTentative"),
        "BlockWorkingElsewhere" = COALESCE(p_blockworkingelsewhere, "BlockWorkingElsewhere"),
        "ShadowSyncConfigJSON" = CASE WHEN p_shadowsyncconfigjson_clear = true THEN NULL ELSE COALESCE(p_shadowsyncconfigjson, "ShadowSyncConfigJSON") END,
        "HealthStatus" = COALESCE(p_healthstatus, "HealthStatus"),
        "LastSyncedAt" = CASE WHEN p_lastsyncedat_clear = true THEN NULL ELSE COALESCE(p_lastsyncedat, "LastSyncedAt") END,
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
    SELECT * FROM "__mj"."vwCalendarAvailabilityAccounts"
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
          AND p.proname = 'spUpdateCalendarAvailabilityAccount'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."CalendarAvailabilityAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."CalendarAvailabilityAccount" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateCalendarAvailabilityAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "UserConnectedAccountID", "InboxAccountID", "ProviderKey", "AccountIdentifier", "CalendarID", "DisplayName", "IncludeInFreeBusy", "AvailabilityScope", "ConflictCheckOnly", "IsDefaultWriteTarget", "BlockTentative", "BlockWorkingElsewhere", "ShadowSyncConfigJSON", "HealthStatus", "LastSyncedAt", "Status") ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateCalendarAvailabilityAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "UserConnectedAccountID", "InboxAccountID", "ProviderKey", "AccountIdentifier", "CalendarID", "DisplayName", "IncludeInFreeBusy", "AvailabilityScope", "ConflictCheckOnly", "IsDefaultWriteTarget", "BlockTentative", "BlockWorkingElsewhere", "ShadowSyncConfigJSON", "HealthStatus", "LastSyncedAt", "Status") ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the CalendarAvailabilityAccount table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_calendar_availability_account"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_calendar_availability_account" ON "__mj"."CalendarAvailabilityAccount";

CREATE TRIGGER "trg_update_calendar_availability_account"
BEFORE UPDATE ON "__mj"."CalendarAvailabilityAccount"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_calendar_availability_account"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Calendar Availability Accounts
-- Item: spDeleteCalendarAvailabilityAccount
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR CalendarAvailabilityAccount
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteCalendarAvailabilityAccount'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteCalendarAvailabilityAccount"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."CalendarAvailabilityAccount"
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
          AND p.proname = 'spDeleteCalendarAvailabilityAccount'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."CalendarAvailabilityAccount" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."CalendarAvailabilityAccount" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteCalendarAvailabilityAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteCalendarAvailabilityAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CalendarAvailabilityAccount" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Calendar Availability Projections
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
          AND t.relname = 'CalendarAvailabilityProjection'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_calendar_availability_projection_owner_user_id"
            ON "__mj"."CalendarAvailabilityProjection" ("OwnerUserID");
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
          AND t.relname = 'CalendarAvailabilityProjection'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AvailabilityAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_calendar_availability_projection_availability_"
            ON "__mj"."CalendarAvailabilityProjection" ("AvailabilityAccountID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Calendar Availability Projections
-- Item: vwCalendarAvailabilityProjections
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Calendar Availability Projections
-----               SCHEMA:      __mj
-----               BASE TABLE:  CalendarAvailabilityProjection
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwCalendarAvailabilityProjections"
AS
SELECT
    c.*,
    MJUser_OwnerUserID."Name" AS "OwnerUser"
FROM
    "__mj"."CalendarAvailabilityProjection" AS c
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "c"."OwnerUserID" = MJUser_OwnerUserID."ID"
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
    AND c.relname = 'vwCalendarAvailabilityProjections'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwCalendarAvailabilityProjections', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwCalendarAvailabilityProjections'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwCalendarAvailabilityProjections');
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
        AND tc.relname = 'vwCalendarAvailabilityProjections'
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
                           AND tc.relname = 'vwCalendarAvailabilityProjections'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwCalendarAvailabilityProjections', v_target_owner_name) AS label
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
      '__mj', 'vwCalendarAvailabilityProjections', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwCalendarAvailabilityProjections" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwCalendarAvailabilityProjections', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwCalendarAvailabilityProjections', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwCalendarAvailabilityProjections'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwCalendarAvailabilityProjections');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwCalendarAvailabilityProjections" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCalendarAvailabilityProjections" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCalendarAvailabilityProjections" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwCalendarAvailabilityProjections" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCalendarAvailabilityProjections" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCalendarAvailabilityProjections" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwCalendarAvailabilityProjections" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."CalendarAvailabilityProjection" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwCalendarAvailabilityProjections'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Calendar Availability Projections
-- Item: spCreateCalendarAvailabilityProjection
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR CalendarAvailabilityProjection
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateCalendarAvailabilityProjection'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateCalendarAvailabilityProjection"(
    p_id UUID DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_availabilityaccountid UUID DEFAULT NULL,
    p_startat TIMESTAMPTZ DEFAULT NULL,
    p_endat TIMESTAMPTZ DEFAULT NULL,
    p_busystatus varchar(20) DEFAULT NULL,
    p_availabilityscope varchar(20) DEFAULT NULL,
    p_sourcehash varchar(64) DEFAULT NULL,
    p_projectedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwCalendarAvailabilityProjections" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."CalendarAvailabilityProjection"
        (
            "ID",
            "OwnerUserID",
                "AvailabilityAccountID",
                "StartAt",
                "EndAt",
                "BusyStatus",
                "AvailabilityScope",
                "SourceHash",
                "ProjectedAt"
        )
    VALUES
        (
            v_new_id,
            p_owneruserid,
                p_availabilityaccountid,
                p_startat,
                p_endat,
                COALESCE(p_busystatus, 'Busy'),
                COALESCE(p_availabilityscope, 'Both'),
                p_sourcehash,
                COALESCE(p_projectedat, NOW())
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwCalendarAvailabilityProjections"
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
          AND p.proname = 'spCreateCalendarAvailabilityProjection'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."CalendarAvailabilityProjection" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."CalendarAvailabilityProjection" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateCalendarAvailabilityProjection" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateCalendarAvailabilityProjection" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Calendar Availability Projections
-- Item: spUpdateCalendarAvailabilityProjection
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR CalendarAvailabilityProjection
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateCalendarAvailabilityProjection'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateCalendarAvailabilityProjection"(
    p_id UUID,
    p_owneruserid UUID DEFAULT NULL,
    p_availabilityaccountid UUID DEFAULT NULL,
    p_startat TIMESTAMPTZ DEFAULT NULL,
    p_endat TIMESTAMPTZ DEFAULT NULL,
    p_busystatus varchar(20) DEFAULT NULL,
    p_availabilityscope varchar(20) DEFAULT NULL,
    p_sourcehash varchar(64) DEFAULT NULL,
    p_projectedat TIMESTAMPTZ DEFAULT NULL
) RETURNS SETOF "__mj"."vwCalendarAvailabilityProjections" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."CalendarAvailabilityProjection"
    SET
        "OwnerUserID" = COALESCE(p_owneruserid, "OwnerUserID"),
        "AvailabilityAccountID" = COALESCE(p_availabilityaccountid, "AvailabilityAccountID"),
        "StartAt" = COALESCE(p_startat, "StartAt"),
        "EndAt" = COALESCE(p_endat, "EndAt"),
        "BusyStatus" = COALESCE(p_busystatus, "BusyStatus"),
        "AvailabilityScope" = COALESCE(p_availabilityscope, "AvailabilityScope"),
        "SourceHash" = COALESCE(p_sourcehash, "SourceHash"),
        "ProjectedAt" = COALESCE(p_projectedat, "ProjectedAt"),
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
    SELECT * FROM "__mj"."vwCalendarAvailabilityProjections"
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
          AND p.proname = 'spUpdateCalendarAvailabilityProjection'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."CalendarAvailabilityProjection" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."CalendarAvailabilityProjection" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateCalendarAvailabilityProjection" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "AvailabilityAccountID", "StartAt", "EndAt", "BusyStatus", "AvailabilityScope", "SourceHash", "ProjectedAt") ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateCalendarAvailabilityProjection" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "AvailabilityAccountID", "StartAt", "EndAt", "BusyStatus", "AvailabilityScope", "SourceHash", "ProjectedAt") ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the CalendarAvailabilityProjection table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_calendar_availability_projection"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_calendar_availability_projection" ON "__mj"."CalendarAvailabilityProjection";

CREATE TRIGGER "trg_update_calendar_availability_projection"
BEFORE UPDATE ON "__mj"."CalendarAvailabilityProjection"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_calendar_availability_projection"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Calendar Availability Projections
-- Item: spDeleteCalendarAvailabilityProjection
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR CalendarAvailabilityProjection
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteCalendarAvailabilityProjection'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteCalendarAvailabilityProjection"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."CalendarAvailabilityProjection"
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
          AND p.proname = 'spDeleteCalendarAvailabilityProjection'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."CalendarAvailabilityProjection" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."CalendarAvailabilityProjection" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteCalendarAvailabilityProjection" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteCalendarAvailabilityProjection" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."CalendarAvailabilityProjection" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Public Endpoints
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
          AND t.relname = 'PublicEndpoint'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ResourceEntityID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_public_endpoint_resource_entity_id"
            ON "__mj"."PublicEndpoint" ("ResourceEntityID");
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
          AND t.relname = 'PublicEndpoint'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'ResourceRecordID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_public_endpoint_resource_record_id"
            ON "__mj"."PublicEndpoint" ("ResourceRecordID");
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
          AND t.relname = 'PublicEndpoint'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'CreatedByUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_public_endpoint_created_by_user_id"
            ON "__mj"."PublicEndpoint" ("CreatedByUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Public Endpoints
-- Item: vwPublicEndpoints
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Public Endpoints
-----               SCHEMA:      __mj
-----               BASE TABLE:  PublicEndpoint
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwPublicEndpoints"
AS
SELECT
    p.*,
    MJEntity_ResourceEntityID."Name" AS "ResourceEntity",
    MJUser_CreatedByUserID."Name" AS "CreatedByUser"
FROM
    "__mj"."PublicEndpoint" AS p
LEFT OUTER JOIN
    "__mj"."Entity" AS MJEntity_ResourceEntityID
  ON
    "p"."ResourceEntityID" = MJEntity_ResourceEntityID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_CreatedByUserID
  ON
    "p"."CreatedByUserID" = MJUser_CreatedByUserID."ID"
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
    AND c.relname = 'vwPublicEndpoints'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwPublicEndpoints', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwPublicEndpoints'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwPublicEndpoints');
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
        AND tc.relname = 'vwPublicEndpoints'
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
                           AND tc.relname = 'vwPublicEndpoints'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwPublicEndpoints', v_target_owner_name) AS label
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
      '__mj', 'vwPublicEndpoints', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwPublicEndpoints" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwPublicEndpoints', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwPublicEndpoints', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwPublicEndpoints'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwPublicEndpoints');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwPublicEndpoints" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwPublicEndpoints" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwPublicEndpoints" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwPublicEndpoints" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwPublicEndpoints" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwPublicEndpoints" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwPublicEndpoints" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."PublicEndpoint" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwPublicEndpoints'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."PublicEndpoint" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."PublicEndpoint" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."PublicEndpoint" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Public Endpoints
-- Item: spCreatePublicEndpoint
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR PublicEndpoint
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreatePublicEndpoint'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreatePublicEndpoint"(
    p_id UUID DEFAULT NULL,
    p_publickey varchar(100) DEFAULT NULL,
    p_slug_clear boolean DEFAULT false,
    p_slug varchar(128) DEFAULT NULL,
    p_resourcetype varchar(40) DEFAULT NULL,
    p_resourcetypedetails_clear boolean DEFAULT false,
    p_resourcetypedetails varchar(200) DEFAULT NULL,
    p_resourceentityid UUID DEFAULT NULL,
    p_resourcerecordid varchar(450) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_allowanyorigin BOOLEAN DEFAULT NULL,
    p_allowedorigins_clear boolean DEFAULT false,
    p_allowedorigins TEXT DEFAULT NULL,
    p_allowedframedomains_clear boolean DEFAULT false,
    p_allowedframedomains TEXT DEFAULT NULL,
    p_requireturnstile BOOLEAN DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_createdbyuserid_clear boolean DEFAULT false,
    p_createdbyuserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwPublicEndpoints" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."PublicEndpoint"
        (
            "ID",
            "PublicKey",
                "Slug",
                "ResourceType",
                "ResourceTypeDetails",
                "ResourceEntityID",
                "ResourceRecordID",
                "Status",
                "AllowAnyOrigin",
                "AllowedOrigins",
                "AllowedFrameDomains",
                "RequireTurnstile",
                "Configuration",
                "CreatedByUserID"
        )
    VALUES
        (
            v_new_id,
            p_publickey,
                CASE WHEN p_slug_clear = true THEN NULL ELSE COALESCE(p_slug, NULL) END,
                p_resourcetype,
                CASE WHEN p_resourcetypedetails_clear = true THEN NULL ELSE COALESCE(p_resourcetypedetails, NULL) END,
                p_resourceentityid,
                p_resourcerecordid,
                COALESCE(p_status, 'Active'),
                COALESCE(p_allowanyorigin, FALSE),
                CASE WHEN p_allowedorigins_clear = true THEN NULL ELSE COALESCE(p_allowedorigins, NULL) END,
                CASE WHEN p_allowedframedomains_clear = true THEN NULL ELSE COALESCE(p_allowedframedomains, NULL) END,
                COALESCE(p_requireturnstile, FALSE),
                CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, NULL) END,
                CASE WHEN p_createdbyuserid_clear = true THEN NULL ELSE COALESCE(p_createdbyuserid, NULL) END
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwPublicEndpoints"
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
          AND p.proname = 'spCreatePublicEndpoint'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."PublicEndpoint" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."PublicEndpoint" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreatePublicEndpoint" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."PublicEndpoint" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."PublicEndpoint" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreatePublicEndpoint" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."PublicEndpoint" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."PublicEndpoint" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Public Endpoints
-- Item: spUpdatePublicEndpoint
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR PublicEndpoint
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdatePublicEndpoint'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdatePublicEndpoint"(
    p_id UUID,
    p_publickey varchar(100) DEFAULT NULL,
    p_slug_clear boolean DEFAULT false,
    p_slug varchar(128) DEFAULT NULL,
    p_resourcetype varchar(40) DEFAULT NULL,
    p_resourcetypedetails_clear boolean DEFAULT false,
    p_resourcetypedetails varchar(200) DEFAULT NULL,
    p_resourceentityid UUID DEFAULT NULL,
    p_resourcerecordid varchar(450) DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL,
    p_allowanyorigin BOOLEAN DEFAULT NULL,
    p_allowedorigins_clear boolean DEFAULT false,
    p_allowedorigins TEXT DEFAULT NULL,
    p_allowedframedomains_clear boolean DEFAULT false,
    p_allowedframedomains TEXT DEFAULT NULL,
    p_requireturnstile BOOLEAN DEFAULT NULL,
    p_configuration_clear boolean DEFAULT false,
    p_configuration TEXT DEFAULT NULL,
    p_createdbyuserid_clear boolean DEFAULT false,
    p_createdbyuserid UUID DEFAULT NULL
) RETURNS SETOF "__mj"."vwPublicEndpoints" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."PublicEndpoint"
    SET
        "PublicKey" = COALESCE(p_publickey, "PublicKey"),
        "Slug" = CASE WHEN p_slug_clear = true THEN NULL ELSE COALESCE(p_slug, "Slug") END,
        "ResourceType" = COALESCE(p_resourcetype, "ResourceType"),
        "ResourceTypeDetails" = CASE WHEN p_resourcetypedetails_clear = true THEN NULL ELSE COALESCE(p_resourcetypedetails, "ResourceTypeDetails") END,
        "ResourceEntityID" = COALESCE(p_resourceentityid, "ResourceEntityID"),
        "ResourceRecordID" = COALESCE(p_resourcerecordid, "ResourceRecordID"),
        "Status" = COALESCE(p_status, "Status"),
        "AllowAnyOrigin" = COALESCE(p_allowanyorigin, "AllowAnyOrigin"),
        "AllowedOrigins" = CASE WHEN p_allowedorigins_clear = true THEN NULL ELSE COALESCE(p_allowedorigins, "AllowedOrigins") END,
        "AllowedFrameDomains" = CASE WHEN p_allowedframedomains_clear = true THEN NULL ELSE COALESCE(p_allowedframedomains, "AllowedFrameDomains") END,
        "RequireTurnstile" = COALESCE(p_requireturnstile, "RequireTurnstile"),
        "Configuration" = CASE WHEN p_configuration_clear = true THEN NULL ELSE COALESCE(p_configuration, "Configuration") END,
        "CreatedByUserID" = CASE WHEN p_createdbyuserid_clear = true THEN NULL ELSE COALESCE(p_createdbyuserid, "CreatedByUserID") END,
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
    SELECT * FROM "__mj"."vwPublicEndpoints"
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
          AND p.proname = 'spUpdatePublicEndpoint'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."PublicEndpoint" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."PublicEndpoint" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdatePublicEndpoint" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."PublicEndpoint" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "PublicKey", "Slug", "ResourceType", "ResourceTypeDetails", "ResourceEntityID", "ResourceRecordID", "Status", "AllowAnyOrigin", "AllowedOrigins", "AllowedFrameDomains", "RequireTurnstile", "Configuration", "CreatedByUserID") ON TABLE "__mj"."PublicEndpoint" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdatePublicEndpoint" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."PublicEndpoint" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "PublicKey", "Slug", "ResourceType", "ResourceTypeDetails", "ResourceEntityID", "ResourceRecordID", "Status", "AllowAnyOrigin", "AllowedOrigins", "AllowedFrameDomains", "RequireTurnstile", "Configuration", "CreatedByUserID") ON TABLE "__mj"."PublicEndpoint" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the PublicEndpoint table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_public_endpoint"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_public_endpoint" ON "__mj"."PublicEndpoint";

CREATE TRIGGER "trg_update_public_endpoint"
BEFORE UPDATE ON "__mj"."PublicEndpoint"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_public_endpoint"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Public Endpoints
-- Item: spDeletePublicEndpoint
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR PublicEndpoint
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeletePublicEndpoint'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeletePublicEndpoint"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."PublicEndpoint"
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
          AND p.proname = 'spDeletePublicEndpoint'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."PublicEndpoint" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."PublicEndpoint" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeletePublicEndpoint" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."PublicEndpoint" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."PublicEndpoint" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeletePublicEndpoint" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."PublicEndpoint" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."PublicEndpoint" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Bookings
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
          AND t.relname = 'SchedulingBooking'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'EventTypeID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_booking_event_type_id"
            ON "__mj"."SchedulingBooking" ("EventTypeID");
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
          AND t.relname = 'SchedulingBooking'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'HostPoolID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_booking_host_pool_id"
            ON "__mj"."SchedulingBooking" ("HostPoolID");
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
          AND t.relname = 'SchedulingBooking'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OrganizerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_booking_organizer_user_id"
            ON "__mj"."SchedulingBooking" ("OrganizerUserID");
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
          AND t.relname = 'SchedulingBooking'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'WriteAvailabilityAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_booking_write_availability_account_"
            ON "__mj"."SchedulingBooking" ("WriteAvailabilityAccountID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Bookings
-- Item: vwSchedulingBookings
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Scheduling Bookings
-----               SCHEMA:      __mj
-----               BASE TABLE:  SchedulingBooking
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwSchedulingBookings"
AS
SELECT
    s.*,
    MJSchedulingEventType_EventTypeID."Name" AS "EventType",
    MJSchedulingHostPool_HostPoolID."Name" AS "HostPool",
    MJUser_OrganizerUserID."Name" AS "OrganizerUser"
FROM
    "__mj"."SchedulingBooking" AS s
LEFT OUTER JOIN
    "__mj"."SchedulingEventType" AS MJSchedulingEventType_EventTypeID
  ON
    "s"."EventTypeID" = MJSchedulingEventType_EventTypeID."ID"
LEFT OUTER JOIN
    "__mj"."SchedulingHostPool" AS MJSchedulingHostPool_HostPoolID
  ON
    "s"."HostPoolID" = MJSchedulingHostPool_HostPoolID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OrganizerUserID
  ON
    "s"."OrganizerUserID" = MJUser_OrganizerUserID."ID"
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
    AND c.relname = 'vwSchedulingBookings'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwSchedulingBookings', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwSchedulingBookings'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwSchedulingBookings');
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
        AND tc.relname = 'vwSchedulingBookings'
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
                           AND tc.relname = 'vwSchedulingBookings'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwSchedulingBookings', v_target_owner_name) AS label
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
      '__mj', 'vwSchedulingBookings', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwSchedulingBookings" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwSchedulingBookings', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwSchedulingBookings', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwSchedulingBookings'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwSchedulingBookings');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingBookings" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingBookings" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingBookings" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingBookings" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingBookings" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingBookings" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingBookings" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."SchedulingBooking" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwSchedulingBookings'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingBooking" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingBooking" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingBooking" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Bookings
-- Item: spCreateSchedulingBooking
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR SchedulingBooking
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateSchedulingBooking'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateSchedulingBooking"(
    p_id UUID DEFAULT NULL,
    p_eventtypeid_clear boolean DEFAULT false,
    p_eventtypeid UUID DEFAULT NULL,
    p_hostpoolid_clear boolean DEFAULT false,
    p_hostpoolid UUID DEFAULT NULL,
    p_organizeruserid UUID DEFAULT NULL,
    p_assignedhostuseridsjson TEXT DEFAULT NULL,
    p_writeavailabilityaccountid_clear boolean DEFAULT false,
    p_writeavailabilityaccountid UUID DEFAULT NULL,
    p_title varchar(255) DEFAULT NULL,
    p_startat TIMESTAMPTZ DEFAULT NULL,
    p_endat TIMESTAMPTZ DEFAULT NULL,
    p_protectedstartat TIMESTAMPTZ DEFAULT NULL,
    p_protectedendat TIMESTAMPTZ DEFAULT NULL,
    p_anchortimezone varchar(100) DEFAULT NULL,
    p_localstart varchar(32) DEFAULT NULL,
    p_bookingoffsetminutes int DEFAULT NULL,
    p_hostlocaldate varchar(10) DEFAULT NULL,
    p_inviteename varchar(200) DEFAULT NULL,
    p_inviteeemail varchar(255) DEFAULT NULL,
    p_inviteetimezone varchar(100) DEFAULT NULL,
    p_additionalguestsjson_clear boolean DEFAULT false,
    p_additionalguestsjson TEXT DEFAULT NULL,
    p_intakeanswersjson_clear boolean DEFAULT false,
    p_intakeanswersjson TEXT DEFAULT NULL,
    p_durationminutes int DEFAULT NULL,
    p_origin varchar(30) DEFAULT NULL,
    p_operationkey varchar(128) DEFAULT NULL,
    p_status varchar(30) DEFAULT NULL,
    p_risklevel varchar(20) DEFAULT NULL,
    p_verificationstatus varchar(20) DEFAULT NULL,
    p_verificationcodehash_clear boolean DEFAULT false,
    p_verificationcodehash varchar(128) DEFAULT NULL,
    p_holdexpiresat_clear boolean DEFAULT false,
    p_holdexpiresat TIMESTAMPTZ DEFAULT NULL,
    p_externaleventid_clear boolean DEFAULT false,
    p_externaleventid varchar(500) DEFAULT NULL,
    p_icaluid_clear boolean DEFAULT false,
    p_icaluid varchar(500) DEFAULT NULL,
    p_conferenceurl_clear boolean DEFAULT false,
    p_conferenceurl varchar(1000) DEFAULT NULL,
    p_conferencestatus varchar(30) DEFAULT NULL,
    p_cancellationreason_clear boolean DEFAULT false,
    p_cancellationreason varchar(500) DEFAULT NULL,
    p_revision int DEFAULT NULL
) RETURNS SETOF "__mj"."vwSchedulingBookings" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."SchedulingBooking"
        (
            "ID",
            "EventTypeID",
                "HostPoolID",
                "OrganizerUserID",
                "AssignedHostUserIDsJSON",
                "WriteAvailabilityAccountID",
                "Title",
                "StartAt",
                "EndAt",
                "ProtectedStartAt",
                "ProtectedEndAt",
                "AnchorTimeZone",
                "LocalStart",
                "BookingOffsetMinutes",
                "HostLocalDate",
                "InviteeName",
                "InviteeEmail",
                "InviteeTimeZone",
                "AdditionalGuestsJSON",
                "IntakeAnswersJSON",
                "DurationMinutes",
                "Origin",
                "OperationKey",
                "Status",
                "RiskLevel",
                "VerificationStatus",
                "VerificationCodeHash",
                "HoldExpiresAt",
                "ExternalEventID",
                "ICalUID",
                "ConferenceURL",
                "ConferenceStatus",
                "CancellationReason",
                "Revision"
        )
    VALUES
        (
            v_new_id,
            CASE WHEN p_eventtypeid_clear = true THEN NULL ELSE COALESCE(p_eventtypeid, NULL) END,
                CASE WHEN p_hostpoolid_clear = true THEN NULL ELSE COALESCE(p_hostpoolid, NULL) END,
                p_organizeruserid,
                p_assignedhostuseridsjson,
                CASE WHEN p_writeavailabilityaccountid_clear = true THEN NULL ELSE COALESCE(p_writeavailabilityaccountid, NULL) END,
                p_title,
                p_startat,
                p_endat,
                p_protectedstartat,
                p_protectedendat,
                p_anchortimezone,
                p_localstart,
                p_bookingoffsetminutes,
                p_hostlocaldate,
                p_inviteename,
                p_inviteeemail,
                COALESCE(p_inviteetimezone, 'UTC'),
                CASE WHEN p_additionalguestsjson_clear = true THEN NULL ELSE COALESCE(p_additionalguestsjson, NULL) END,
                CASE WHEN p_intakeanswersjson_clear = true THEN NULL ELSE COALESCE(p_intakeanswersjson, NULL) END,
                p_durationminutes,
                COALESCE(p_origin, 'PublicBooking'),
                p_operationkey,
                COALESCE(p_status, 'Held'),
                COALESCE(p_risklevel, 'Low'),
                COALESCE(p_verificationstatus, 'NotRequired'),
                CASE WHEN p_verificationcodehash_clear = true THEN NULL ELSE COALESCE(p_verificationcodehash, NULL) END,
                CASE WHEN p_holdexpiresat_clear = true THEN NULL ELSE COALESCE(p_holdexpiresat, NULL) END,
                CASE WHEN p_externaleventid_clear = true THEN NULL ELSE COALESCE(p_externaleventid, NULL) END,
                CASE WHEN p_icaluid_clear = true THEN NULL ELSE COALESCE(p_icaluid, NULL) END,
                CASE WHEN p_conferenceurl_clear = true THEN NULL ELSE COALESCE(p_conferenceurl, NULL) END,
                COALESCE(p_conferencestatus, 'NotApplicable'),
                CASE WHEN p_cancellationreason_clear = true THEN NULL ELSE COALESCE(p_cancellationreason, NULL) END,
                COALESCE(p_revision, 1)
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwSchedulingBookings"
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
          AND p.proname = 'spCreateSchedulingBooking'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."SchedulingBooking" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."SchedulingBooking" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateSchedulingBooking" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."SchedulingBooking" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingBooking" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateSchedulingBooking" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."SchedulingBooking" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingBooking" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Bookings
-- Item: spUpdateSchedulingBooking
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR SchedulingBooking
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateSchedulingBooking'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateSchedulingBooking"(
    p_id UUID,
    p_eventtypeid_clear boolean DEFAULT false,
    p_eventtypeid UUID DEFAULT NULL,
    p_hostpoolid_clear boolean DEFAULT false,
    p_hostpoolid UUID DEFAULT NULL,
    p_organizeruserid UUID DEFAULT NULL,
    p_assignedhostuseridsjson TEXT DEFAULT NULL,
    p_writeavailabilityaccountid_clear boolean DEFAULT false,
    p_writeavailabilityaccountid UUID DEFAULT NULL,
    p_title varchar(255) DEFAULT NULL,
    p_startat TIMESTAMPTZ DEFAULT NULL,
    p_endat TIMESTAMPTZ DEFAULT NULL,
    p_protectedstartat TIMESTAMPTZ DEFAULT NULL,
    p_protectedendat TIMESTAMPTZ DEFAULT NULL,
    p_anchortimezone varchar(100) DEFAULT NULL,
    p_localstart varchar(32) DEFAULT NULL,
    p_bookingoffsetminutes int DEFAULT NULL,
    p_hostlocaldate varchar(10) DEFAULT NULL,
    p_inviteename varchar(200) DEFAULT NULL,
    p_inviteeemail varchar(255) DEFAULT NULL,
    p_inviteetimezone varchar(100) DEFAULT NULL,
    p_additionalguestsjson_clear boolean DEFAULT false,
    p_additionalguestsjson TEXT DEFAULT NULL,
    p_intakeanswersjson_clear boolean DEFAULT false,
    p_intakeanswersjson TEXT DEFAULT NULL,
    p_durationminutes int DEFAULT NULL,
    p_origin varchar(30) DEFAULT NULL,
    p_operationkey varchar(128) DEFAULT NULL,
    p_status varchar(30) DEFAULT NULL,
    p_risklevel varchar(20) DEFAULT NULL,
    p_verificationstatus varchar(20) DEFAULT NULL,
    p_verificationcodehash_clear boolean DEFAULT false,
    p_verificationcodehash varchar(128) DEFAULT NULL,
    p_holdexpiresat_clear boolean DEFAULT false,
    p_holdexpiresat TIMESTAMPTZ DEFAULT NULL,
    p_externaleventid_clear boolean DEFAULT false,
    p_externaleventid varchar(500) DEFAULT NULL,
    p_icaluid_clear boolean DEFAULT false,
    p_icaluid varchar(500) DEFAULT NULL,
    p_conferenceurl_clear boolean DEFAULT false,
    p_conferenceurl varchar(1000) DEFAULT NULL,
    p_conferencestatus varchar(30) DEFAULT NULL,
    p_cancellationreason_clear boolean DEFAULT false,
    p_cancellationreason varchar(500) DEFAULT NULL,
    p_revision int DEFAULT NULL
) RETURNS SETOF "__mj"."vwSchedulingBookings" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."SchedulingBooking"
    SET
        "EventTypeID" = CASE WHEN p_eventtypeid_clear = true THEN NULL ELSE COALESCE(p_eventtypeid, "EventTypeID") END,
        "HostPoolID" = CASE WHEN p_hostpoolid_clear = true THEN NULL ELSE COALESCE(p_hostpoolid, "HostPoolID") END,
        "OrganizerUserID" = COALESCE(p_organizeruserid, "OrganizerUserID"),
        "AssignedHostUserIDsJSON" = COALESCE(p_assignedhostuseridsjson, "AssignedHostUserIDsJSON"),
        "WriteAvailabilityAccountID" = CASE WHEN p_writeavailabilityaccountid_clear = true THEN NULL ELSE COALESCE(p_writeavailabilityaccountid, "WriteAvailabilityAccountID") END,
        "Title" = COALESCE(p_title, "Title"),
        "StartAt" = COALESCE(p_startat, "StartAt"),
        "EndAt" = COALESCE(p_endat, "EndAt"),
        "ProtectedStartAt" = COALESCE(p_protectedstartat, "ProtectedStartAt"),
        "ProtectedEndAt" = COALESCE(p_protectedendat, "ProtectedEndAt"),
        "AnchorTimeZone" = COALESCE(p_anchortimezone, "AnchorTimeZone"),
        "LocalStart" = COALESCE(p_localstart, "LocalStart"),
        "BookingOffsetMinutes" = COALESCE(p_bookingoffsetminutes, "BookingOffsetMinutes"),
        "HostLocalDate" = COALESCE(p_hostlocaldate, "HostLocalDate"),
        "InviteeName" = COALESCE(p_inviteename, "InviteeName"),
        "InviteeEmail" = COALESCE(p_inviteeemail, "InviteeEmail"),
        "InviteeTimeZone" = COALESCE(p_inviteetimezone, "InviteeTimeZone"),
        "AdditionalGuestsJSON" = CASE WHEN p_additionalguestsjson_clear = true THEN NULL ELSE COALESCE(p_additionalguestsjson, "AdditionalGuestsJSON") END,
        "IntakeAnswersJSON" = CASE WHEN p_intakeanswersjson_clear = true THEN NULL ELSE COALESCE(p_intakeanswersjson, "IntakeAnswersJSON") END,
        "DurationMinutes" = COALESCE(p_durationminutes, "DurationMinutes"),
        "Origin" = COALESCE(p_origin, "Origin"),
        "OperationKey" = COALESCE(p_operationkey, "OperationKey"),
        "Status" = COALESCE(p_status, "Status"),
        "RiskLevel" = COALESCE(p_risklevel, "RiskLevel"),
        "VerificationStatus" = COALESCE(p_verificationstatus, "VerificationStatus"),
        "VerificationCodeHash" = CASE WHEN p_verificationcodehash_clear = true THEN NULL ELSE COALESCE(p_verificationcodehash, "VerificationCodeHash") END,
        "HoldExpiresAt" = CASE WHEN p_holdexpiresat_clear = true THEN NULL ELSE COALESCE(p_holdexpiresat, "HoldExpiresAt") END,
        "ExternalEventID" = CASE WHEN p_externaleventid_clear = true THEN NULL ELSE COALESCE(p_externaleventid, "ExternalEventID") END,
        "ICalUID" = CASE WHEN p_icaluid_clear = true THEN NULL ELSE COALESCE(p_icaluid, "ICalUID") END,
        "ConferenceURL" = CASE WHEN p_conferenceurl_clear = true THEN NULL ELSE COALESCE(p_conferenceurl, "ConferenceURL") END,
        "ConferenceStatus" = COALESCE(p_conferencestatus, "ConferenceStatus"),
        "CancellationReason" = CASE WHEN p_cancellationreason_clear = true THEN NULL ELSE COALESCE(p_cancellationreason, "CancellationReason") END,
        "Revision" = COALESCE(p_revision, "Revision"),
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
    SELECT * FROM "__mj"."vwSchedulingBookings"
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
          AND p.proname = 'spUpdateSchedulingBooking'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."SchedulingBooking" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."SchedulingBooking" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateSchedulingBooking" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."SchedulingBooking" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "EventTypeID", "HostPoolID", "OrganizerUserID", "AssignedHostUserIDsJSON", "WriteAvailabilityAccountID", "Title", "StartAt", "EndAt", "ProtectedStartAt", "ProtectedEndAt", "AnchorTimeZone", "LocalStart", "BookingOffsetMinutes", "HostLocalDate", "InviteeName", "InviteeEmail", "InviteeTimeZone", "AdditionalGuestsJSON", "IntakeAnswersJSON", "DurationMinutes", "Origin", "OperationKey", "Status", "RiskLevel", "VerificationStatus", "VerificationCodeHash", "HoldExpiresAt", "ExternalEventID", "ICalUID", "ConferenceURL", "ConferenceStatus", "CancellationReason", "Revision") ON TABLE "__mj"."SchedulingBooking" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateSchedulingBooking" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."SchedulingBooking" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "EventTypeID", "HostPoolID", "OrganizerUserID", "AssignedHostUserIDsJSON", "WriteAvailabilityAccountID", "Title", "StartAt", "EndAt", "ProtectedStartAt", "ProtectedEndAt", "AnchorTimeZone", "LocalStart", "BookingOffsetMinutes", "HostLocalDate", "InviteeName", "InviteeEmail", "InviteeTimeZone", "AdditionalGuestsJSON", "IntakeAnswersJSON", "DurationMinutes", "Origin", "OperationKey", "Status", "RiskLevel", "VerificationStatus", "VerificationCodeHash", "HoldExpiresAt", "ExternalEventID", "ICalUID", "ConferenceURL", "ConferenceStatus", "CancellationReason", "Revision") ON TABLE "__mj"."SchedulingBooking" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SchedulingBooking table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_scheduling_booking"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_scheduling_booking" ON "__mj"."SchedulingBooking";

CREATE TRIGGER "trg_update_scheduling_booking"
BEFORE UPDATE ON "__mj"."SchedulingBooking"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_scheduling_booking"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Bookings
-- Item: spDeleteSchedulingBooking
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR SchedulingBooking
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteSchedulingBooking'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteSchedulingBooking"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."SchedulingBooking"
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
          AND p.proname = 'spDeleteSchedulingBooking'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."SchedulingBooking" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."SchedulingBooking" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteSchedulingBooking" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."SchedulingBooking" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingBooking" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteSchedulingBooking" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."SchedulingBooking" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingBooking" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Event Types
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
          AND t.relname = 'SchedulingEventType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_event_type_owner_user_id"
            ON "__mj"."SchedulingEventType" ("OwnerUserID");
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
          AND t.relname = 'SchedulingEventType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'HostPoolID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_event_type_host_pool_id"
            ON "__mj"."SchedulingEventType" ("HostPoolID");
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
          AND t.relname = 'SchedulingEventType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'DefaultScheduleID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_event_type_default_schedule_id"
            ON "__mj"."SchedulingEventType" ("DefaultScheduleID");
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
          AND t.relname = 'SchedulingEventType'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'PublicEndpointID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_event_type_public_endpoint_id"
            ON "__mj"."SchedulingEventType" ("PublicEndpointID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Event Types
-- Item: vwSchedulingEventTypes
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Scheduling Event Types
-----               SCHEMA:      __mj
-----               BASE TABLE:  SchedulingEventType
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwSchedulingEventTypes"
AS
SELECT
    s.*,
    MJUser_OwnerUserID."Name" AS "OwnerUser",
    MJSchedulingHostPool_HostPoolID."Name" AS "HostPool",
    MJAvailabilitySchedule_DefaultScheduleID."Name" AS "DefaultSchedule"
FROM
    "__mj"."SchedulingEventType" AS s
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "s"."OwnerUserID" = MJUser_OwnerUserID."ID"
LEFT OUTER JOIN
    "__mj"."SchedulingHostPool" AS MJSchedulingHostPool_HostPoolID
  ON
    "s"."HostPoolID" = MJSchedulingHostPool_HostPoolID."ID"
LEFT OUTER JOIN
    "__mj"."AvailabilitySchedule" AS MJAvailabilitySchedule_DefaultScheduleID
  ON
    "s"."DefaultScheduleID" = MJAvailabilitySchedule_DefaultScheduleID."ID"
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
    AND c.relname = 'vwSchedulingEventTypes'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwSchedulingEventTypes', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwSchedulingEventTypes'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwSchedulingEventTypes');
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
        AND tc.relname = 'vwSchedulingEventTypes'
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
                           AND tc.relname = 'vwSchedulingEventTypes'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwSchedulingEventTypes', v_target_owner_name) AS label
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
      '__mj', 'vwSchedulingEventTypes', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwSchedulingEventTypes" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwSchedulingEventTypes', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwSchedulingEventTypes', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwSchedulingEventTypes'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwSchedulingEventTypes');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingEventTypes" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingEventTypes" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingEventTypes" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingEventTypes" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingEventTypes" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingEventTypes" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingEventTypes" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."SchedulingEventType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwSchedulingEventTypes'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingEventType" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingEventType" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingEventType" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Event Types
-- Item: spCreateSchedulingEventType
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR SchedulingEventType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateSchedulingEventType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateSchedulingEventType"(
    p_id UUID DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_hostpoolid UUID DEFAULT NULL,
    p_defaultscheduleid_clear boolean DEFAULT false,
    p_defaultscheduleid UUID DEFAULT NULL,
    p_publicendpointid_clear boolean DEFAULT false,
    p_publicendpointid UUID DEFAULT NULL,
    p_profileslug varchar(100) DEFAULT NULL,
    p_eventslug varchar(100) DEFAULT NULL,
    p_name varchar(200) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(1000) DEFAULT NULL,
    p_hostmode varchar(20) DEFAULT NULL,
    p_defaultdurationminutes int DEFAULT NULL,
    p_alloweddurationsjson varchar(200) DEFAULT NULL,
    p_startincrementminutes int DEFAULT NULL,
    p_bufferbeforeminutes int DEFAULT NULL,
    p_bufferafterminutes int DEFAULT NULL,
    p_minimumnoticeminutes int DEFAULT NULL,
    p_rollinghorizondays int DEFAULT NULL,
    p_maxbookingsperday_clear boolean DEFAULT false,
    p_maxbookingsperday int DEFAULT NULL,
    p_maxbookingsperweek_clear boolean DEFAULT false,
    p_maxbookingsperweek int DEFAULT NULL,
    p_locationmode varchar(30) DEFAULT NULL,
    p_locationdetails_clear boolean DEFAULT false,
    p_locationdetails varchar(500) DEFAULT NULL,
    p_verificationpolicy varchar(20) DEFAULT NULL,
    p_allowguests BOOLEAN DEFAULT NULL,
    p_maxadditionalguests int DEFAULT NULL,
    p_allowreschedule BOOLEAN DEFAULT NULL,
    p_allowcancel BOOLEAN DEFAULT NULL,
    p_changenoticeminutes int DEFAULT NULL,
    p_inlinequestionsjson_clear boolean DEFAULT false,
    p_inlinequestionsjson TEXT DEFAULT NULL,
    p_linkedformid_clear boolean DEFAULT false,
    p_linkedformid UUID DEFAULT NULL,
    p_policyrevision int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwSchedulingEventTypes" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."SchedulingEventType"
        (
            "ID",
            "OwnerUserID",
                "HostPoolID",
                "DefaultScheduleID",
                "PublicEndpointID",
                "ProfileSlug",
                "EventSlug",
                "Name",
                "Description",
                "HostMode",
                "DefaultDurationMinutes",
                "AllowedDurationsJSON",
                "StartIncrementMinutes",
                "BufferBeforeMinutes",
                "BufferAfterMinutes",
                "MinimumNoticeMinutes",
                "RollingHorizonDays",
                "MaxBookingsPerDay",
                "MaxBookingsPerWeek",
                "LocationMode",
                "LocationDetails",
                "VerificationPolicy",
                "AllowGuests",
                "MaxAdditionalGuests",
                "AllowReschedule",
                "AllowCancel",
                "ChangeNoticeMinutes",
                "InlineQuestionsJSON",
                "LinkedFormID",
                "PolicyRevision",
                "Status"
        )
    VALUES
        (
            v_new_id,
            p_owneruserid,
                p_hostpoolid,
                CASE WHEN p_defaultscheduleid_clear = true THEN NULL ELSE COALESCE(p_defaultscheduleid, NULL) END,
                CASE WHEN p_publicendpointid_clear = true THEN NULL ELSE COALESCE(p_publicendpointid, NULL) END,
                p_profileslug,
                p_eventslug,
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_hostmode, 'OneOnOne'),
                COALESCE(p_defaultdurationminutes, 30),
                COALESCE(p_alloweddurationsjson, '[30]'),
                COALESCE(p_startincrementminutes, 15),
                COALESCE(p_bufferbeforeminutes, 0),
                COALESCE(p_bufferafterminutes, 0),
                COALESCE(p_minimumnoticeminutes, 60),
                COALESCE(p_rollinghorizondays, 30),
                CASE WHEN p_maxbookingsperday_clear = true THEN NULL ELSE COALESCE(p_maxbookingsperday, NULL) END,
                CASE WHEN p_maxbookingsperweek_clear = true THEN NULL ELSE COALESCE(p_maxbookingsperweek, NULL) END,
                COALESCE(p_locationmode, 'AutoConference'),
                CASE WHEN p_locationdetails_clear = true THEN NULL ELSE COALESCE(p_locationdetails, NULL) END,
                COALESCE(p_verificationpolicy, 'RiskBased'),
                COALESCE(p_allowguests, FALSE),
                COALESCE(p_maxadditionalguests, 0),
                COALESCE(p_allowreschedule, TRUE),
                COALESCE(p_allowcancel, TRUE),
                COALESCE(p_changenoticeminutes, 60),
                CASE WHEN p_inlinequestionsjson_clear = true THEN NULL ELSE COALESCE(p_inlinequestionsjson, NULL) END,
                CASE WHEN p_linkedformid_clear = true THEN NULL ELSE COALESCE(p_linkedformid, NULL) END,
                COALESCE(p_policyrevision, 1),
                COALESCE(p_status, 'Published')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwSchedulingEventTypes"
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
          AND p.proname = 'spCreateSchedulingEventType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."SchedulingEventType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."SchedulingEventType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateSchedulingEventType" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."SchedulingEventType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingEventType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateSchedulingEventType" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."SchedulingEventType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingEventType" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Event Types
-- Item: spUpdateSchedulingEventType
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR SchedulingEventType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateSchedulingEventType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateSchedulingEventType"(
    p_id UUID,
    p_owneruserid UUID DEFAULT NULL,
    p_hostpoolid UUID DEFAULT NULL,
    p_defaultscheduleid_clear boolean DEFAULT false,
    p_defaultscheduleid UUID DEFAULT NULL,
    p_publicendpointid_clear boolean DEFAULT false,
    p_publicendpointid UUID DEFAULT NULL,
    p_profileslug varchar(100) DEFAULT NULL,
    p_eventslug varchar(100) DEFAULT NULL,
    p_name varchar(200) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(1000) DEFAULT NULL,
    p_hostmode varchar(20) DEFAULT NULL,
    p_defaultdurationminutes int DEFAULT NULL,
    p_alloweddurationsjson varchar(200) DEFAULT NULL,
    p_startincrementminutes int DEFAULT NULL,
    p_bufferbeforeminutes int DEFAULT NULL,
    p_bufferafterminutes int DEFAULT NULL,
    p_minimumnoticeminutes int DEFAULT NULL,
    p_rollinghorizondays int DEFAULT NULL,
    p_maxbookingsperday_clear boolean DEFAULT false,
    p_maxbookingsperday int DEFAULT NULL,
    p_maxbookingsperweek_clear boolean DEFAULT false,
    p_maxbookingsperweek int DEFAULT NULL,
    p_locationmode varchar(30) DEFAULT NULL,
    p_locationdetails_clear boolean DEFAULT false,
    p_locationdetails varchar(500) DEFAULT NULL,
    p_verificationpolicy varchar(20) DEFAULT NULL,
    p_allowguests BOOLEAN DEFAULT NULL,
    p_maxadditionalguests int DEFAULT NULL,
    p_allowreschedule BOOLEAN DEFAULT NULL,
    p_allowcancel BOOLEAN DEFAULT NULL,
    p_changenoticeminutes int DEFAULT NULL,
    p_inlinequestionsjson_clear boolean DEFAULT false,
    p_inlinequestionsjson TEXT DEFAULT NULL,
    p_linkedformid_clear boolean DEFAULT false,
    p_linkedformid UUID DEFAULT NULL,
    p_policyrevision int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwSchedulingEventTypes" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."SchedulingEventType"
    SET
        "OwnerUserID" = COALESCE(p_owneruserid, "OwnerUserID"),
        "HostPoolID" = COALESCE(p_hostpoolid, "HostPoolID"),
        "DefaultScheduleID" = CASE WHEN p_defaultscheduleid_clear = true THEN NULL ELSE COALESCE(p_defaultscheduleid, "DefaultScheduleID") END,
        "PublicEndpointID" = CASE WHEN p_publicendpointid_clear = true THEN NULL ELSE COALESCE(p_publicendpointid, "PublicEndpointID") END,
        "ProfileSlug" = COALESCE(p_profileslug, "ProfileSlug"),
        "EventSlug" = COALESCE(p_eventslug, "EventSlug"),
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "HostMode" = COALESCE(p_hostmode, "HostMode"),
        "DefaultDurationMinutes" = COALESCE(p_defaultdurationminutes, "DefaultDurationMinutes"),
        "AllowedDurationsJSON" = COALESCE(p_alloweddurationsjson, "AllowedDurationsJSON"),
        "StartIncrementMinutes" = COALESCE(p_startincrementminutes, "StartIncrementMinutes"),
        "BufferBeforeMinutes" = COALESCE(p_bufferbeforeminutes, "BufferBeforeMinutes"),
        "BufferAfterMinutes" = COALESCE(p_bufferafterminutes, "BufferAfterMinutes"),
        "MinimumNoticeMinutes" = COALESCE(p_minimumnoticeminutes, "MinimumNoticeMinutes"),
        "RollingHorizonDays" = COALESCE(p_rollinghorizondays, "RollingHorizonDays"),
        "MaxBookingsPerDay" = CASE WHEN p_maxbookingsperday_clear = true THEN NULL ELSE COALESCE(p_maxbookingsperday, "MaxBookingsPerDay") END,
        "MaxBookingsPerWeek" = CASE WHEN p_maxbookingsperweek_clear = true THEN NULL ELSE COALESCE(p_maxbookingsperweek, "MaxBookingsPerWeek") END,
        "LocationMode" = COALESCE(p_locationmode, "LocationMode"),
        "LocationDetails" = CASE WHEN p_locationdetails_clear = true THEN NULL ELSE COALESCE(p_locationdetails, "LocationDetails") END,
        "VerificationPolicy" = COALESCE(p_verificationpolicy, "VerificationPolicy"),
        "AllowGuests" = COALESCE(p_allowguests, "AllowGuests"),
        "MaxAdditionalGuests" = COALESCE(p_maxadditionalguests, "MaxAdditionalGuests"),
        "AllowReschedule" = COALESCE(p_allowreschedule, "AllowReschedule"),
        "AllowCancel" = COALESCE(p_allowcancel, "AllowCancel"),
        "ChangeNoticeMinutes" = COALESCE(p_changenoticeminutes, "ChangeNoticeMinutes"),
        "InlineQuestionsJSON" = CASE WHEN p_inlinequestionsjson_clear = true THEN NULL ELSE COALESCE(p_inlinequestionsjson, "InlineQuestionsJSON") END,
        "LinkedFormID" = CASE WHEN p_linkedformid_clear = true THEN NULL ELSE COALESCE(p_linkedformid, "LinkedFormID") END,
        "PolicyRevision" = COALESCE(p_policyrevision, "PolicyRevision"),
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
    SELECT * FROM "__mj"."vwSchedulingEventTypes"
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
          AND p.proname = 'spUpdateSchedulingEventType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."SchedulingEventType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."SchedulingEventType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateSchedulingEventType" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."SchedulingEventType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "HostPoolID", "DefaultScheduleID", "PublicEndpointID", "ProfileSlug", "EventSlug", "Name", "Description", "HostMode", "DefaultDurationMinutes", "AllowedDurationsJSON", "StartIncrementMinutes", "BufferBeforeMinutes", "BufferAfterMinutes", "MinimumNoticeMinutes", "RollingHorizonDays", "MaxBookingsPerDay", "MaxBookingsPerWeek", "LocationMode", "LocationDetails", "VerificationPolicy", "AllowGuests", "MaxAdditionalGuests", "AllowReschedule", "AllowCancel", "ChangeNoticeMinutes", "InlineQuestionsJSON", "LinkedFormID", "PolicyRevision", "Status") ON TABLE "__mj"."SchedulingEventType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateSchedulingEventType" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."SchedulingEventType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "HostPoolID", "DefaultScheduleID", "PublicEndpointID", "ProfileSlug", "EventSlug", "Name", "Description", "HostMode", "DefaultDurationMinutes", "AllowedDurationsJSON", "StartIncrementMinutes", "BufferBeforeMinutes", "BufferAfterMinutes", "MinimumNoticeMinutes", "RollingHorizonDays", "MaxBookingsPerDay", "MaxBookingsPerWeek", "LocationMode", "LocationDetails", "VerificationPolicy", "AllowGuests", "MaxAdditionalGuests", "AllowReschedule", "AllowCancel", "ChangeNoticeMinutes", "InlineQuestionsJSON", "LinkedFormID", "PolicyRevision", "Status") ON TABLE "__mj"."SchedulingEventType" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SchedulingEventType table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_scheduling_event_type"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_scheduling_event_type" ON "__mj"."SchedulingEventType";

CREATE TRIGGER "trg_update_scheduling_event_type"
BEFORE UPDATE ON "__mj"."SchedulingEventType"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_scheduling_event_type"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Event Types
-- Item: spDeleteSchedulingEventType
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR SchedulingEventType
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteSchedulingEventType'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteSchedulingEventType"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."SchedulingEventType"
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
          AND p.proname = 'spDeleteSchedulingEventType'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."SchedulingEventType" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."SchedulingEventType" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteSchedulingEventType" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."SchedulingEventType" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingEventType" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteSchedulingEventType" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."SchedulingEventType" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingEventType" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Host Pool Members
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
          AND t.relname = 'SchedulingHostPoolMember'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'HostPoolID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_host_pool_member_host_pool_id"
            ON "__mj"."SchedulingHostPoolMember" ("HostPoolID");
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
          AND t.relname = 'SchedulingHostPoolMember'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'UserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_host_pool_member_user_id"
            ON "__mj"."SchedulingHostPoolMember" ("UserID");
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
          AND t.relname = 'SchedulingHostPoolMember'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'WriteAvailabilityAccountID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_host_pool_member_write_availability"
            ON "__mj"."SchedulingHostPoolMember" ("WriteAvailabilityAccountID");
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
          AND t.relname = 'SchedulingHostPoolMember'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'AvailabilityScheduleID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_host_pool_member_availability_sched"
            ON "__mj"."SchedulingHostPoolMember" ("AvailabilityScheduleID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Host Pool Members
-- Item: vwSchedulingHostPoolMembers
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Scheduling Host Pool Members
-----               SCHEMA:      __mj
-----               BASE TABLE:  SchedulingHostPoolMember
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwSchedulingHostPoolMembers"
AS
SELECT
    s.*,
    MJSchedulingHostPool_HostPoolID."Name" AS "HostPool",
    MJUser_UserID."Name" AS "User",
    MJAvailabilitySchedule_AvailabilityScheduleID."Name" AS "AvailabilitySchedule"
FROM
    "__mj"."SchedulingHostPoolMember" AS s
LEFT OUTER JOIN
    "__mj"."SchedulingHostPool" AS MJSchedulingHostPool_HostPoolID
  ON
    "s"."HostPoolID" = MJSchedulingHostPool_HostPoolID."ID"
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_UserID
  ON
    "s"."UserID" = MJUser_UserID."ID"
LEFT OUTER JOIN
    "__mj"."AvailabilitySchedule" AS MJAvailabilitySchedule_AvailabilityScheduleID
  ON
    "s"."AvailabilityScheduleID" = MJAvailabilitySchedule_AvailabilityScheduleID."ID"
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
    AND c.relname = 'vwSchedulingHostPoolMembers'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwSchedulingHostPoolMembers', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwSchedulingHostPoolMembers'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwSchedulingHostPoolMembers');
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
        AND tc.relname = 'vwSchedulingHostPoolMembers'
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
                           AND tc.relname = 'vwSchedulingHostPoolMembers'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwSchedulingHostPoolMembers', v_target_owner_name) AS label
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
      '__mj', 'vwSchedulingHostPoolMembers', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwSchedulingHostPoolMembers" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwSchedulingHostPoolMembers', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwSchedulingHostPoolMembers', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwSchedulingHostPoolMembers'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwSchedulingHostPoolMembers');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingHostPoolMembers" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingHostPoolMembers" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingHostPoolMembers" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingHostPoolMembers" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingHostPoolMembers" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingHostPoolMembers" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingHostPoolMembers" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."SchedulingHostPoolMember" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwSchedulingHostPoolMembers'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Host Pool Members
-- Item: spCreateSchedulingHostPoolMember
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR SchedulingHostPoolMember
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateSchedulingHostPoolMember'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateSchedulingHostPoolMember"(
    p_id UUID DEFAULT NULL,
    p_hostpoolid UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_hostrole varchar(20) DEFAULT NULL,
    p_writeavailabilityaccountid_clear boolean DEFAULT false,
    p_writeavailabilityaccountid UUID DEFAULT NULL,
    p_availabilityscheduleid_clear boolean DEFAULT false,
    p_availabilityscheduleid UUID DEFAULT NULL,
    p_weight int DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_consentstatus varchar(20) DEFAULT NULL,
    p_consentedpolicyrevision_clear boolean DEFAULT false,
    p_consentedpolicyrevision int DEFAULT NULL,
    p_consentedat_clear boolean DEFAULT false,
    p_consentedat TIMESTAMPTZ DEFAULT NULL,
    p_lastassignedat_clear boolean DEFAULT false,
    p_lastassignedat TIMESTAMPTZ DEFAULT NULL,
    p_coldstartbaselinecount int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwSchedulingHostPoolMembers" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."SchedulingHostPoolMember"
        (
            "ID",
            "HostPoolID",
                "UserID",
                "HostRole",
                "WriteAvailabilityAccountID",
                "AvailabilityScheduleID",
                "Weight",
                "Priority",
                "ConsentStatus",
                "ConsentedPolicyRevision",
                "ConsentedAt",
                "LastAssignedAt",
                "ColdStartBaselineCount",
                "Status"
        )
    VALUES
        (
            v_new_id,
            p_hostpoolid,
                p_userid,
                COALESCE(p_hostrole, 'PoolMember'),
                CASE WHEN p_writeavailabilityaccountid_clear = true THEN NULL ELSE COALESCE(p_writeavailabilityaccountid, NULL) END,
                CASE WHEN p_availabilityscheduleid_clear = true THEN NULL ELSE COALESCE(p_availabilityscheduleid, NULL) END,
                COALESCE(p_weight, 1),
                COALESCE(p_priority, 100),
                COALESCE(p_consentstatus, 'Pending'),
                CASE WHEN p_consentedpolicyrevision_clear = true THEN NULL ELSE COALESCE(p_consentedpolicyrevision, NULL) END,
                CASE WHEN p_consentedat_clear = true THEN NULL ELSE COALESCE(p_consentedat, NULL) END,
                CASE WHEN p_lastassignedat_clear = true THEN NULL ELSE COALESCE(p_lastassignedat, NULL) END,
                COALESCE(p_coldstartbaselinecount, 0),
                COALESCE(p_status, 'Active')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwSchedulingHostPoolMembers"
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
          AND p.proname = 'spCreateSchedulingHostPoolMember'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."SchedulingHostPoolMember" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."SchedulingHostPoolMember" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateSchedulingHostPoolMember" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateSchedulingHostPoolMember" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Host Pool Members
-- Item: spUpdateSchedulingHostPoolMember
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR SchedulingHostPoolMember
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateSchedulingHostPoolMember'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateSchedulingHostPoolMember"(
    p_id UUID,
    p_hostpoolid UUID DEFAULT NULL,
    p_userid UUID DEFAULT NULL,
    p_hostrole varchar(20) DEFAULT NULL,
    p_writeavailabilityaccountid_clear boolean DEFAULT false,
    p_writeavailabilityaccountid UUID DEFAULT NULL,
    p_availabilityscheduleid_clear boolean DEFAULT false,
    p_availabilityscheduleid UUID DEFAULT NULL,
    p_weight int DEFAULT NULL,
    p_priority int DEFAULT NULL,
    p_consentstatus varchar(20) DEFAULT NULL,
    p_consentedpolicyrevision_clear boolean DEFAULT false,
    p_consentedpolicyrevision int DEFAULT NULL,
    p_consentedat_clear boolean DEFAULT false,
    p_consentedat TIMESTAMPTZ DEFAULT NULL,
    p_lastassignedat_clear boolean DEFAULT false,
    p_lastassignedat TIMESTAMPTZ DEFAULT NULL,
    p_coldstartbaselinecount int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwSchedulingHostPoolMembers" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."SchedulingHostPoolMember"
    SET
        "HostPoolID" = COALESCE(p_hostpoolid, "HostPoolID"),
        "UserID" = COALESCE(p_userid, "UserID"),
        "HostRole" = COALESCE(p_hostrole, "HostRole"),
        "WriteAvailabilityAccountID" = CASE WHEN p_writeavailabilityaccountid_clear = true THEN NULL ELSE COALESCE(p_writeavailabilityaccountid, "WriteAvailabilityAccountID") END,
        "AvailabilityScheduleID" = CASE WHEN p_availabilityscheduleid_clear = true THEN NULL ELSE COALESCE(p_availabilityscheduleid, "AvailabilityScheduleID") END,
        "Weight" = COALESCE(p_weight, "Weight"),
        "Priority" = COALESCE(p_priority, "Priority"),
        "ConsentStatus" = COALESCE(p_consentstatus, "ConsentStatus"),
        "ConsentedPolicyRevision" = CASE WHEN p_consentedpolicyrevision_clear = true THEN NULL ELSE COALESCE(p_consentedpolicyrevision, "ConsentedPolicyRevision") END,
        "ConsentedAt" = CASE WHEN p_consentedat_clear = true THEN NULL ELSE COALESCE(p_consentedat, "ConsentedAt") END,
        "LastAssignedAt" = CASE WHEN p_lastassignedat_clear = true THEN NULL ELSE COALESCE(p_lastassignedat, "LastAssignedAt") END,
        "ColdStartBaselineCount" = COALESCE(p_coldstartbaselinecount, "ColdStartBaselineCount"),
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
    SELECT * FROM "__mj"."vwSchedulingHostPoolMembers"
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
          AND p.proname = 'spUpdateSchedulingHostPoolMember'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."SchedulingHostPoolMember" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."SchedulingHostPoolMember" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateSchedulingHostPoolMember" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "HostPoolID", "UserID", "HostRole", "WriteAvailabilityAccountID", "AvailabilityScheduleID", "Weight", "Priority", "ConsentStatus", "ConsentedPolicyRevision", "ConsentedAt", "LastAssignedAt", "ColdStartBaselineCount", "Status") ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateSchedulingHostPoolMember" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "HostPoolID", "UserID", "HostRole", "WriteAvailabilityAccountID", "AvailabilityScheduleID", "Weight", "Priority", "ConsentStatus", "ConsentedPolicyRevision", "ConsentedAt", "LastAssignedAt", "ColdStartBaselineCount", "Status") ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SchedulingHostPoolMember table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_scheduling_host_pool_member"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_scheduling_host_pool_member" ON "__mj"."SchedulingHostPoolMember";

CREATE TRIGGER "trg_update_scheduling_host_pool_member"
BEFORE UPDATE ON "__mj"."SchedulingHostPoolMember"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_scheduling_host_pool_member"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Host Pool Members
-- Item: spDeleteSchedulingHostPoolMember
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR SchedulingHostPoolMember
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteSchedulingHostPoolMember'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteSchedulingHostPoolMember"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."SchedulingHostPoolMember"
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
          AND p.proname = 'spDeleteSchedulingHostPoolMember'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."SchedulingHostPoolMember" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."SchedulingHostPoolMember" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteSchedulingHostPoolMember" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteSchedulingHostPoolMember" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingHostPoolMember" TO "cdp_Integration"';
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Host Pools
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
          AND t.relname = 'SchedulingHostPool'
          AND ix.indpred IS NULL
          AND ix.indnkeyatts >= 1
              AND ix.indkey[0] = (SELECT a.attnum FROM pg_attribute a WHERE a.attrelid = t.oid AND a.attname = 'OwnerUserID')
    ) THEN
        CREATE INDEX IF NOT EXISTS "idx_auto_mj_fkey_scheduling_host_pool_owner_user_id"
            ON "__mj"."SchedulingHostPool" ("OwnerUserID");
    END IF;
END
$$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Host Pools
-- Item: vwSchedulingHostPools
-- ============================================================

------------------------------------------------------------
----- BASE VIEW FOR ENTITY:      MJ: Scheduling Host Pools
-----               SCHEMA:      __mj
-----               BASE TABLE:  SchedulingHostPool
-----               PRIMARY KEY: ID
------------------------------------------------------------
DO $vw_regen$
DECLARE
  vsql CONSTANT TEXT := $vsql$CREATE OR REPLACE VIEW "__mj"."vwSchedulingHostPools"
AS
SELECT
    s.*,
    MJUser_OwnerUserID."Name" AS "OwnerUser"
FROM
    "__mj"."SchedulingHostPool" AS s
LEFT OUTER JOIN
    "__mj"."User" AS MJUser_OwnerUserID
  ON
    "s"."OwnerUserID" = MJUser_OwnerUserID."ID"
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
    AND c.relname = 'vwSchedulingHostPools'
    AND c.relkind = 'v';

  EXECUTE vsql;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwSchedulingHostPools', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwSchedulingHostPools'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwSchedulingHostPools');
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
        AND tc.relname = 'vwSchedulingHostPools'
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
                           AND tc.relname = 'vwSchedulingHostPools'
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
    SELECT format('view %I.%I (owner %I)', '__mj', 'vwSchedulingHostPools', v_target_owner_name) AS label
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
      '__mj', 'vwSchedulingHostPools', current_user, v_unrestorable_owners;
  END IF;

  DROP VIEW IF EXISTS "__mj"."vwSchedulingHostPools" CASCADE;
  EXECUTE vsql;
  IF v_target_owner_oid IS NOT NULL AND v_target_owner_oid <> v_current_user_oid THEN
    EXECUTE format('ALTER VIEW %I.%I OWNER TO %I', '__mj', 'vwSchedulingHostPools', v_target_owner_name);
  END IF;
  IF v_target_reloptions IS NOT NULL AND array_length(v_target_reloptions, 1) > 0 THEN
    EXECUTE format('ALTER VIEW %I.%I SET (%s)', '__mj', 'vwSchedulingHostPools', array_to_string(v_target_reloptions, ', '));
  END IF;
  SELECT EXISTS (
    WITH RECURSIVE ref_objs(obj_oid) AS (
      SELECT DISTINCT d.refobjid
      FROM pg_catalog.pg_class vc
      JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
      JOIN pg_catalog.pg_rewrite rw ON rw.ev_class = vc.oid
      JOIN pg_catalog.pg_depend d ON d.objid = rw.oid
      WHERE vn.nspname = '__mj'
        AND vc.relname = 'vwSchedulingHostPools'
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
    EXECUTE format('ALTER VIEW %I.%I SET (security_invoker = true, security_barrier = true)', '__mj', 'vwSchedulingHostPools');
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
REVOKE SELECT, INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingHostPools" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingHostPools" FROM "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingHostPools" FROM "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'REVOKE INSERT, UPDATE, DELETE ON "__mj"."vwSchedulingHostPools" FROM "cdp_Integration"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingHostPools" TO "cdp_UI"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingHostPools" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT SELECT ON "__mj"."vwSchedulingHostPools" TO "cdp_Integration"';
    END IF;
END $$;
REVOKE SELECT ON TABLE "__mj"."SchedulingHostPool" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_class vc
        JOIN pg_catalog.pg_namespace vn ON vn.oid = vc.relnamespace
        WHERE vn.nspname = '__mj'
          AND vc.relname = 'vwSchedulingHostPools'
          AND vc.relkind = 'v'
          AND EXISTS (
              SELECT 1
              FROM unnest(vc.reloptions) AS opt
              WHERE lower(opt) IN ('security_invoker=true', 'security_invoker=on', 'security_invoker=1')
          )
    ) THEN
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingHostPool" TO "cdp_UI"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Developer"';
        END IF;
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
            EXECUTE 'GRANT SELECT ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Integration"';
        END IF;
    END IF;
END $$;

-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Host Pools
-- Item: spCreateSchedulingHostPool
-- ============================================================

------------------------------------------------------------
----- CREATE FUNCTION FOR SchedulingHostPool
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spCreateSchedulingHostPool'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spCreateSchedulingHostPool"(
    p_id UUID DEFAULT NULL,
    p_owneruserid UUID DEFAULT NULL,
    p_name varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(500) DEFAULT NULL,
    p_hostmode varchar(20) DEFAULT NULL,
    p_distributionpolicy varchar(20) DEFAULT NULL,
    p_fairnesswindowdays int DEFAULT NULL,
    p_policyrevision int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwSchedulingHostPools" AS $$
DECLARE
    v_new_id UUID;
BEGIN
    v_new_id := COALESCE(p_id, gen_random_uuid());
    INSERT INTO "__mj"."SchedulingHostPool"
        (
            "ID",
            "OwnerUserID",
                "Name",
                "Description",
                "HostMode",
                "DistributionPolicy",
                "FairnessWindowDays",
                "PolicyRevision",
                "Status"
        )
    VALUES
        (
            v_new_id,
            p_owneruserid,
                p_name,
                CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, NULL) END,
                COALESCE(p_hostmode, 'OneOnOne'),
                COALESCE(p_distributionpolicy, 'Balanced'),
                COALESCE(p_fairnesswindowdays, 30),
                COALESCE(p_policyrevision, 1),
                COALESCE(p_status, 'Active')
        )
    ;

    RETURN QUERY
    SELECT * FROM "__mj"."vwSchedulingHostPools"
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
          AND p.proname = 'spCreateSchedulingHostPool'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE INSERT ON TABLE "__mj"."SchedulingHostPool" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE INSERT ON TABLE "__mj"."SchedulingHostPool" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateSchedulingHostPool" TO "cdp_Developer"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spCreateSchedulingHostPool" TO "cdp_Integration"';
        EXECUTE 'GRANT INSERT ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Integration"';
    END IF;
END $$;


-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Host Pools
-- Item: spUpdateSchedulingHostPool
-- ============================================================

------------------------------------------------------------
----- UPDATE FUNCTION FOR SchedulingHostPool
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spUpdateSchedulingHostPool'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spUpdateSchedulingHostPool"(
    p_id UUID,
    p_owneruserid UUID DEFAULT NULL,
    p_name varchar(150) DEFAULT NULL,
    p_description_clear boolean DEFAULT false,
    p_description varchar(500) DEFAULT NULL,
    p_hostmode varchar(20) DEFAULT NULL,
    p_distributionpolicy varchar(20) DEFAULT NULL,
    p_fairnesswindowdays int DEFAULT NULL,
    p_policyrevision int DEFAULT NULL,
    p_status varchar(20) DEFAULT NULL
) RETURNS SETOF "__mj"."vwSchedulingHostPools" AS $$
DECLARE
    v_updated_count INTEGER;
BEGIN
    UPDATE "__mj"."SchedulingHostPool"
    SET
        "OwnerUserID" = COALESCE(p_owneruserid, "OwnerUserID"),
        "Name" = COALESCE(p_name, "Name"),
        "Description" = CASE WHEN p_description_clear = true THEN NULL ELSE COALESCE(p_description, "Description") END,
        "HostMode" = COALESCE(p_hostmode, "HostMode"),
        "DistributionPolicy" = COALESCE(p_distributionpolicy, "DistributionPolicy"),
        "FairnessWindowDays" = COALESCE(p_fairnesswindowdays, "FairnessWindowDays"),
        "PolicyRevision" = COALESCE(p_policyrevision, "PolicyRevision"),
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
    SELECT * FROM "__mj"."vwSchedulingHostPools"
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
          AND p.proname = 'spUpdateSchedulingHostPool'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE UPDATE ON TABLE "__mj"."SchedulingHostPool" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE UPDATE ON TABLE "__mj"."SchedulingHostPool" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateSchedulingHostPool" TO "cdp_Developer"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "Name", "Description", "HostMode", "DistributionPolicy", "FairnessWindowDays", "PolicyRevision", "Status") ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spUpdateSchedulingHostPool" TO "cdp_Integration"';
        EXECUTE 'GRANT UPDATE ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID", "OwnerUserID", "Name", "Description", "HostMode", "DistributionPolicy", "FairnessWindowDays", "PolicyRevision", "Status") ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Integration"';
    END IF;
END $$;


------------------------------------------------------------
----- TRIGGER FOR __mj_UpdatedAt field for the SchedulingHostPool table
------------------------------------------------------------
CREATE OR REPLACE FUNCTION "__mj"."fn_trg_update_scheduling_host_pool"()
RETURNS TRIGGER AS $$
BEGIN
    IF NEW."__mj_UpdatedAt" IS NOT DISTINCT FROM OLD."__mj_UpdatedAt" THEN
        NEW."__mj_UpdatedAt" := NOW();
    END IF;
    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "trg_update_scheduling_host_pool" ON "__mj"."SchedulingHostPool";

CREATE TRIGGER "trg_update_scheduling_host_pool"
BEFORE UPDATE ON "__mj"."SchedulingHostPool"
FOR EACH ROW
EXECUTE FUNCTION "__mj"."fn_trg_update_scheduling_host_pool"();



-- ============================================================
-- PostgreSQL Generated SQL for Entity: MJ: Scheduling Host Pools
-- Item: spDeleteSchedulingHostPool
-- ============================================================

------------------------------------------------------------
----- DELETE FUNCTION FOR SchedulingHostPool
------------------------------------------------------------
DO $do$
DECLARE r RECORD;
BEGIN
    FOR r IN SELECT oid::regprocedure AS sig
             FROM pg_proc
             WHERE proname = 'spDeleteSchedulingHostPool'
               AND pronamespace = '__mj'::regnamespace
    LOOP
        EXECUTE 'DROP FUNCTION ' || r.sig::text;
    END LOOP;
END
$do$;

CREATE OR REPLACE FUNCTION "__mj"."spDeleteSchedulingHostPool"(
    p_id UUID
) RETURNS TABLE("ID" UUID) AS $$
#variable_conflict use_column
DECLARE
    v_affected_count INTEGER;
BEGIN

    DELETE FROM "__mj"."SchedulingHostPool"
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
          AND p.proname = 'spDeleteSchedulingHostPool'
          AND p.prokind IN ('f', 'p')
    LOOP
        EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM PUBLIC', r.sig);
        IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
            EXECUTE format('REVOKE EXECUTE ON ROUTINE %s FROM %I', r.sig, 'cdp_UI');
        END IF;
    END LOOP;
END $$;
REVOKE DELETE ON TABLE "__mj"."SchedulingHostPool" FROM PUBLIC;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_UI') THEN
        EXECUTE 'REVOKE DELETE ON TABLE "__mj"."SchedulingHostPool" FROM "cdp_UI"';
    END IF;
END $$;
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Developer') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteSchedulingHostPool" TO "cdp_Developer"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Developer"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Developer"';
    END IF;
    IF EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = 'cdp_Integration') THEN
        EXECUTE 'GRANT EXECUTE ON FUNCTION "__mj"."spDeleteSchedulingHostPool" TO "cdp_Integration"';
        EXECUTE 'GRANT DELETE ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Integration"';
        EXECUTE 'GRANT SELECT ("ID") ON TABLE "__mj"."SchedulingHostPool" TO "cdp_Integration"';
    END IF;
END $$;

-- Update spDeleteEntityWithCoreDependencies for SchedulingEventType.PublicEndpointID -> PublicEndpoint (rebased on V202612291835)
-- Update spDeleteEntityWithCoreDependencies for ProcessScheduleState & RecordDigestDocument FKs
-- =============================================================================
-- MemberJunction Unified Inbox v3: spDeleteEntityWithCoreDependencies FK Coverage
-- Adds InboxEntityLink.TargetEntityID (NOT NULL -> delete) to the entity-delete
-- policy stored procedure/function.
-- =============================================================================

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
        'InboxEntityLink.TargetEntityID',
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
        'ScopedNotificationTarget.PrimaryScopeEntityID',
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
    DELETE FROM __mj."ProcessScheduleState" WHERE "RecordProcessID" = ANY (v_RecordProcessIDs);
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
    UPDATE __mj."SplitTestRunScore" SET "RubricEvaluationID" = NULL WHERE "RubricEvaluationID" = ANY (v_RubricEvaluationIDs);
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
    DELETE FROM __mj."ScopedNotificationTarget" WHERE "PrimaryScopeEntityID" = p_EntityID;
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
    UPDATE __mj."RecordDigestDocument" SET "RecordArtifactID" = NULL WHERE "RecordArtifactID" IN (SELECT "ID" FROM __mj."RecordArtifact" WHERE "EntityID" = p_EntityID);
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
    UPDATE __mj."SchedulingEventType" SET "PublicEndpointID" = NULL WHERE "PublicEndpointID" IN (SELECT "ID" FROM __mj."PublicEndpoint" WHERE "ResourceEntityID" = p_EntityID);
    DELETE FROM __mj."PublicEndpoint" WHERE "ResourceEntityID" = p_EntityID;
    DELETE FROM __mj."SplitTestRunScore" WHERE "ObservationID" IN (SELECT "ID" FROM __mj."SplitTestRunObservation" WHERE "SplitTestAssignmentID" IN (SELECT "ID" FROM __mj."SplitTestAssignment" WHERE "EntityID" = p_EntityID));
    DELETE FROM __mj."SplitTestRunObservation" WHERE "SplitTestAssignmentID" IN (SELECT "ID" FROM __mj."SplitTestAssignment" WHERE "EntityID" = p_EntityID);
    DELETE FROM __mj."SplitTestAssignment" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."WorkflowEnrollment" WHERE "SubjectEntityID" = p_EntityID;

    -- The entity's own fields, then the entity
    DELETE FROM __mj."EntityField" WHERE "EntityID" = p_EntityID;
    DELETE FROM __mj."InboxEntityLink" WHERE "TargetEntityID" = p_EntityID;
    DELETE FROM __mj."Entity" WHERE "ID" = p_EntityID;

END
$function$;
GRANT EXECUTE ON FUNCTION __mj."spDeleteEntityWithCoreDependencies"(uuid) TO "cdp_Developer", "cdp_Integration";
