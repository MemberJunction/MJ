/**
 * @fileoverview Integration check bundle `'unified-scheduling-booking'` (`IT265`) — 3-Layer
 * (Functional, Performance/Concurrency, Cyber/Privacy/AuthZ) real-database deterministic
 * verification on BOTH SQL Server and PostgreSQL for:
 *   - Stored Busy Projection (`MJ: Calendar Availability Projections`) & multi-account scopes
 *   - Host Modes (`OneOnOne`, `Collective`, `RoundRobin`) & DST-safe anchors
 *   - Hold-First → 6-Digit OTP Verification → Two-Phase Booking Commit → Reschedule (self-conflict excluded) → Cancel
 *   - Concurrency Lock Proof: parallel `Promise.all` double-booking race protected by sorted
 *     `sp_getapplock` / `pg_advisory_xact_lock` admits EXACTLY 1 booking and rejects competitors
 *   - Governed AI Agent Scheduling Actions (`FindUnifiedAvailabilityAction`, `FindMutualMeetingTimesAction`,
 *     `ScheduleCalendarInviteAction`, `RescheduleOrCancelBookingAction`) + negative authz proofs for
 *     per-host `ConsentStatus`, `PolicyRevision` bump invalidation, `OwnerOnly` isolation, and
 *     replayed HMAC capability tokens.
 */
import { randomUUID } from 'node:crypto';
import { CompositeKey, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    InboxApprovePendingBookingOperation,
    InboxDispatchTeamBookingOperation,
    InboxFindMutualMeetingTimesOperation,
    InboxGetUnifiedAvailabilityOperation,
    InboxSaveCalendarAvailabilityAccountOperation,
    type MJAvailabilityScheduleEntity,
    type MJCalendarAvailabilityAccountEntity,
    type MJCalendarAvailabilityProjectionEntity,
    type MJSchedulingBookingEntity,
    type MJSchedulingEventTypeEntity,
    type MJSchedulingHostPoolEntity,
    type MJSchedulingHostPoolMemberEntity,
    type MJUserEntity,
    type MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, MJGlobal, UUIDSet } from '@memberjunction/global';
import { BaseAction } from '@memberjunction/actions';
import type { ActionParam } from '@memberjunction/actions-base';
import {
    AvailabilityProjectionService,
    BookingTransactionService,
    CommunicationEngineCalendarDispatchAdapter,
    CommunicationEngineSchedulingNotifier,
    LoadInboxServer,
    RegisterLiveSchedulingAdapters,
} from '@memberjunction/inbox-server';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    DeleteRecordChangesForEntityRecord,
    DeleteRecordChangesForUser,
} from './canon-wave2-security.fixtures.js';

const BUNDLE_NAME = 'unified-scheduling-booking';
const CONCURRENT_RACE_COMPETITORS = 4; // Parallel racing hold requests to prove sorted DB lock exclusivity
const DEFAULT_MEETING_DURATION_MIN = 30; // Standard 30-minute slot duration used across IT265 fixtures
const WEEKLY_WINDOWS_JSON = JSON.stringify([
    { DayOfWeek: 1, StartTime: '09:00', EndTime: '17:00' },
    { DayOfWeek: 2, StartTime: '09:00', EndTime: '17:00' },
    { DayOfWeek: 3, StartTime: '09:00', EndTime: '17:00' },
    { DayOfWeek: 4, StartTime: '09:00', EndTime: '17:00' },
    { DayOfWeek: 5, StartTime: '09:00', EndTime: '17:00' },
]);

interface FixtureWorld {
    SysUser: UserInfo;
    ClaireUser: UserInfo;
    MarcusUser: UserInfo;
    CreatedUserIDs: string[];
    CreatedBookingIDs: string[];
    CreatedEventTypeIDs: string[];
    CreatedPoolMemberIDs: string[];
    CreatedPoolIDs: string[];
    CreatedScheduleIDs: string[];
    CreatedProjectionIDs: string[];
    CreatedAccountIDs: string[];
    CreatedUserRoleIDs: string[];
}

async function resolveSystemUser(ctx: IntegrationCheckContext): Promise<UserInfo> {
    const sys =
        (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ??
        UserCache.Instance.GetSystemUser();
    Assert(sys != null, 'IT265: system user must be available');
    return sys;
}

async function createDisposableUser(
    ctx: IntegrationCheckContext,
    sysUser: UserInfo,
    prefix: string,
    world: FixtureWorld,
): Promise<UserInfo> {
    const suffix = randomUUID().slice(0, 8).toLowerCase();
    const email = `it265-${prefix}-${suffix}@unified-sched.test`;
    const userEnt = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', sysUser);
    userEnt.NewRecord();
    userEnt.Name = `IT265 ${prefix} ${suffix}`;
    userEnt.FirstName = prefix;
    userEnt.LastName = suffix;
    userEnt.Email = email;
    userEnt.Type = 'User';
    userEnt.IsActive = true;
    const saved = await userEnt.Save();
    Assert(saved, `IT265: failed to save disposable user ${email}: ${userEnt.LatestResult?.Message ?? ''}`);
    world.CreatedUserIDs.push(userEnt.ID);

    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const roleRes = await rv.RunView<{ ID: string; Name: string }>(
        {
            EntityName: 'MJ: Roles',
            ExtraFilter: `Name = 'UI'`,
            Fields: ['ID', 'Name'],
            ResultType: 'simple',
            MaxRows: 1,
        },
        sysUser,
    );
    if (roleRes.Success && roleRes.Results.length > 0) {
        const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', sysUser);
        ur.NewRecord();
        ur.UserID = userEnt.ID;
        ur.RoleID = roleRes.Results[0].ID;
        if (await ur.Save()) {
            world.CreatedUserRoleIDs.push(ur.ID);
        }
    }

    return new UserInfo(ctx.Provider, {
        ID: userEnt.ID,
        Name: userEnt.Name,
        Email: userEnt.Email,
        FirstName: userEnt.FirstName,
        LastName: userEnt.LastName,
        IsActive: true,
        Type: 'User',
        UserRoles: [{ UserID: userEnt.ID, RoleName: 'UI', RoleID: roleRes.Results[0]?.ID ?? '' }],
    });
}

async function createSchedule(
    ctx: IntegrationCheckContext,
    world: FixtureWorld,
    ownerUserID: string,
    name: string,
): Promise<MJAvailabilityScheduleEntity> {
    const sched = await ctx.Provider.GetEntityObject<MJAvailabilityScheduleEntity>(
        'MJ: Availability Schedules',
        world.SysUser,
    );
    sched.NewRecord();
    sched.OwnerUserID = ownerUserID;
    sched.Name = name;
    sched.TimeZone = 'America/Chicago';
    sched.WeekStartsOn = 0;
    sched.IsDefault = true;
    sched.WeeklyWindowsJSON = WEEKLY_WINDOWS_JSON;
    sched.Status = 'Active';
    const ok = await sched.Save();
    Assert(ok, `IT265: failed to save schedule: ${sched.LatestResult?.Message ?? ''}`);
    world.CreatedScheduleIDs.push(sched.ID);
    return sched;
}

async function createCalendarAccount(
    ctx: IntegrationCheckContext,
    world: FixtureWorld,
    ownerUserID: string,
    displayName: string,
    scope: 'Both' | 'PublicOnly' | 'OwnerOnly',
    isDefaultWrite: boolean,
): Promise<MJCalendarAvailabilityAccountEntity> {
    const acc = await ctx.Provider.GetEntityObject<MJCalendarAvailabilityAccountEntity>(
        'MJ: Calendar Availability Accounts',
        world.SysUser,
    );
    acc.NewRecord();
    acc.OwnerUserID = ownerUserID;
    acc.ProviderKey = 'LocalJson';
    acc.AccountIdentifier = `${displayName.toLowerCase().replace(/[^a-z0-9]/g, '-')}-${randomUUID().slice(0, 6)}@it265.test`;
    acc.CalendarID = 'primary';
    acc.DisplayName = displayName;
    acc.AvailabilityScope = scope;
    acc.IncludeInFreeBusy = true;
    acc.ConflictCheckOnly = !isDefaultWrite;
    acc.IsDefaultWriteTarget = isDefaultWrite;
    acc.BlockTentative = true;
    acc.BlockWorkingElsewhere = false;
    acc.HealthStatus = 'Healthy';
    acc.Status = 'Active';
    const ok = await acc.Save();
    Assert(ok, `IT265: failed to save calendar account: ${acc.LatestResult?.Message ?? ''}`);
    world.CreatedAccountIDs.push(acc.ID);
    return acc;
}

async function createProjectionWindow(
    ctx: IntegrationCheckContext,
    world: FixtureWorld,
    ownerUserID: string,
    accountID: string,
    scope: 'Both' | 'PublicOnly' | 'OwnerOnly',
    startIso: string,
    endIso: string,
): Promise<MJCalendarAvailabilityProjectionEntity> {
    const proj = await ctx.Provider.GetEntityObject<MJCalendarAvailabilityProjectionEntity>(
        'MJ: Calendar Availability Projections',
        world.SysUser,
    );
    proj.NewRecord();
    proj.OwnerUserID = ownerUserID;
    proj.AvailabilityAccountID = accountID;
    proj.StartAt = new Date(startIso);
    proj.EndAt = new Date(endIso);
    proj.BusyStatus = 'Busy';
    proj.AvailabilityScope = scope;
    proj.SourceHash = `hash-${randomUUID().slice(0, 12)}`;
    proj.ProjectedAt = new Date();
    const ok = await proj.Save();
    Assert(ok, `IT265: failed to save projection window: ${proj.LatestResult?.Message ?? ''}`);
    world.CreatedProjectionIDs.push(proj.ID);
    return proj;
}

async function createHostPoolWithMembers(
    ctx: IntegrationCheckContext,
    world: FixtureWorld,
    options: {
        Name: string;
        HostMode: 'OneOnOne' | 'Collective' | 'RoundRobin';
        PolicyRevision: number;
        Members: Array<{
            UserID: string;
            ScheduleID: string;
            ConsentStatus: 'Pending' | 'Accepted' | 'Revoked';
            ConsentedPolicyRevision: number | null;
        }>;
    },
): Promise<MJSchedulingHostPoolEntity> {
    const pool = await ctx.Provider.GetEntityObject<MJSchedulingHostPoolEntity>(
        'MJ: Scheduling Host Pools',
        world.SysUser,
    );
    pool.NewRecord();
    pool.OwnerUserID = world.ClaireUser.ID;
    pool.Name = options.Name;
    pool.HostMode = options.HostMode;
    pool.DistributionPolicy = 'Balanced';
    pool.FairnessWindowDays = 30;
    pool.PolicyRevision = options.PolicyRevision;
    pool.Status = 'Active';
    Assert(await pool.Save(), `IT265: pool save failed: ${pool.LatestResult?.Message ?? ''}`);
    world.CreatedPoolIDs.push(pool.ID);

    for (const m of options.Members) {
        const member = await ctx.Provider.GetEntityObject<MJSchedulingHostPoolMemberEntity>(
            'MJ: Scheduling Host Pool Members',
            world.SysUser,
        );
        member.NewRecord();
        member.HostPoolID = pool.ID;
        member.UserID = m.UserID;
        member.HostRole = 'RequiredHost';
        member.AvailabilityScheduleID = m.ScheduleID;
        member.Weight = 1;
        member.Priority = 1;
        member.ConsentStatus = m.ConsentStatus;
        member.ConsentedPolicyRevision = m.ConsentedPolicyRevision;
        member.ColdStartBaselineCount = 0;
        member.Status = 'Active';
        Assert(await member.Save(), `IT265: member save failed: ${member.LatestResult?.Message ?? ''}`);
        world.CreatedPoolMemberIDs.push(member.ID);
    }

    return pool;
}

async function cleanupWorld(ctx: IntegrationCheckContext, world: FixtureWorld): Promise<void> {
    const delAll = async (entityName: string, ids: string[]) => {
        for (const id of [...ids].reverse()) {
            try {
                await DeleteRecordChangesForEntityRecord(ctx, entityName, id);
                const ent = await ctx.Provider.GetEntityObject(entityName, world.SysUser);
                if (await ent.InnerLoad(CompositeKey.FromID(id))) {
                    await ent.Delete();
                }
            } catch {
                // Best-effort cleanup
            }
        }
    };

    const createdBookingSet = new UUIDSet(world.CreatedBookingIDs);
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    for (const etID of world.CreatedEventTypeIDs) {
        const bRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Scheduling Bookings',
                ExtraFilter: `EventTypeID = '${EscapeSQLString(etID)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
            },
            world.SysUser,
        );
        if (bRes.Success) {
            for (const row of bRes.Results) {
                if (!createdBookingSet.Has(row.ID)) {
                    createdBookingSet.Add(row.ID);
                    world.CreatedBookingIDs.push(row.ID);
                }
            }
        }
    }
    for (const uid of world.CreatedUserIDs) {
        const bRes = await rv.RunView<{ ID: string }>(
            {
                EntityName: 'MJ: Scheduling Bookings',
                ExtraFilter: `OrganizerUserID = '${EscapeSQLString(uid)}'`,
                Fields: ['ID'],
                ResultType: 'simple',
            },
            world.SysUser,
        );
        if (bRes.Success) {
            for (const row of bRes.Results) {
                if (!createdBookingSet.Has(row.ID)) {
                    createdBookingSet.Add(row.ID);
                    world.CreatedBookingIDs.push(row.ID);
                }
            }
        }
    }

    await delAll('MJ: Scheduling Bookings', world.CreatedBookingIDs);
    await delAll('MJ: Scheduling Event Types', world.CreatedEventTypeIDs);
    await delAll('MJ: Scheduling Host Pool Members', world.CreatedPoolMemberIDs);
    await delAll('MJ: Scheduling Host Pools', world.CreatedPoolIDs);
    await delAll('MJ: Calendar Availability Projections', world.CreatedProjectionIDs);
    await delAll('MJ: Calendar Availability Accounts', world.CreatedAccountIDs);
    await delAll('MJ: Availability Schedules', world.CreatedScheduleIDs);
    await delAll('MJ: User Roles', world.CreatedUserRoleIDs);
    for (const uid of world.CreatedUserIDs) {
        try {
            await DeleteRecordChangesForUser(ctx, uid);
        } catch {
            // Ignore
        }
    }
    await delAll('MJ: Users', world.CreatedUserIDs);
}

/** Picks a fixed future Wednesday (21 days out, shifted to Wednesday) so Mon-Fri working hours apply cleanly. */
function nextFutureWednesdayUtcDateStr(): string {
    const d = new Date(Date.now() + 21 * 24 * 60 * 60 * 1000);
    const day = d.getUTCDay();
    const delta = (3 - day + 7) % 7;
    d.setUTCDate(d.getUTCDate() + delta);
    return d.toISOString().slice(0, 10);
}

async function setupWorld(ctx: IntegrationCheckContext): Promise<FixtureWorld> {
    LoadInboxServer();
    const sysUser = await resolveSystemUser(ctx);
    const world: FixtureWorld = {
        SysUser: sysUser,
        ClaireUser: sysUser,
        MarcusUser: sysUser,
        CreatedUserIDs: [],
        CreatedBookingIDs: [],
        CreatedEventTypeIDs: [],
        CreatedPoolMemberIDs: [],
        CreatedPoolIDs: [],
        CreatedScheduleIDs: [],
        CreatedProjectionIDs: [],
        CreatedAccountIDs: [],
        CreatedUserRoleIDs: [],
    };
    world.ClaireUser = await createDisposableUser(ctx, sysUser, 'Claire', world);
    world.MarcusUser = await createDisposableUser(ctx, sysUser, 'Marcus', world);
    return world;
}

const usb1FunctionalProjectionAndModes: NamedCheck = {
    Id: `${BUNDLE_NAME}.USB1`,
    Name: 'Functional: Stored Busy Projection, Multi-Account Scopes & Collective Slot Computation',
    Fn: async (ctx) => {
        const world = await setupWorld(ctx);
        try {
            const wedDate = nextFutureWednesdayUtcDateStr();
            const schedClaire = await createSchedule(ctx, world, world.ClaireUser.ID, 'Claire Core Hours');
            const schedMarcus = await createSchedule(ctx, world, world.MarcusUser.ID, 'Marcus Core Hours');

            const accWork = await createCalendarAccount(ctx, world, world.ClaireUser.ID, 'Claire Work M365', 'Both', true);
            const accPrivate = await createCalendarAccount(ctx, world, world.ClaireUser.ID, 'Claire Private Personal', 'OwnerOnly', false);
            const accMarcus = await createCalendarAccount(ctx, world, world.MarcusUser.ID, 'Marcus Google', 'Both', true);

            await createProjectionWindow(ctx, world, world.ClaireUser.ID, accWork.ID, 'Both', `${wedDate}T16:00:00.000Z`, `${wedDate}T17:00:00.000Z`);
            await createProjectionWindow(ctx, world, world.ClaireUser.ID, accPrivate.ID, 'OwnerOnly', `${wedDate}T18:00:00.000Z`, `${wedDate}T19:00:00.000Z`);
            await createProjectionWindow(ctx, world, world.MarcusUser.ID, accMarcus.ID, 'Both', `${wedDate}T17:00:00.000Z`, `${wedDate}T18:00:00.000Z`);

            const pool = await createHostPoolWithMembers(ctx, world, {
                Name: `IT265 Collective Pool ${randomUUID().slice(0, 6)}`,
                HostMode: 'Collective',
                PolicyRevision: 1,
                Members: [
                    { UserID: world.ClaireUser.ID, ScheduleID: schedClaire.ID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 1 },
                    { UserID: world.MarcusUser.ID, ScheduleID: schedMarcus.ID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 1 },
                ],
            });

            const suffix = randomUUID().slice(0, 6).toLowerCase();
            const et = await ctx.Provider.GetEntityObject<MJSchedulingEventTypeEntity>('MJ: Scheduling Event Types', world.SysUser);
            et.NewRecord();
            et.OwnerUserID = world.ClaireUser.ID;
            et.HostPoolID = pool.ID;
            et.DefaultScheduleID = schedClaire.ID;
            et.Name = 'IT265 Collective Partner Panel';
            et.ProfileSlug = `it265-${suffix}`;
            et.EventSlug = 'panel';
            et.HostMode = 'Collective';
            et.DefaultDurationMinutes = DEFAULT_MEETING_DURATION_MIN;
            et.AllowedDurationsJSON = JSON.stringify([30, 45]);
            et.StartIncrementMinutes = 15;
            et.BufferBeforeMinutes = 15;
            et.BufferAfterMinutes = 15;
            et.MinimumNoticeMinutes = 0;
            et.RollingHorizonDays = 60;
            et.LocationMode = 'AutoConference';
            et.VerificationPolicy = 'RiskBased';
            et.AllowGuests = false;
            et.MaxAdditionalGuests = 0;
            et.AllowReschedule = true;
            et.AllowCancel = true;
            et.ChangeNoticeMinutes = 0;
            et.PolicyRevision = 1;
            et.Status = 'Published';
            Assert(await et.Save(), `USB1: eventType save failed: ${et.LatestResult?.Message ?? ''}`);
            world.CreatedEventTypeIDs.push(et.ID);

            const projSvc = new AvailabilityProjectionService(ctx.Provider);
            const slotsRes = await projSvc.ComputePublicEventSlotsFromProjection({
                EventType: et,
                RangeStart: new Date(`${wedDate}T00:00:00.000Z`),
                RangeEnd: new Date(`${wedDate}T23:59:59.000Z`),
                DurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                ContextUser: world.SysUser,
            });
            AssertEqual(slotsRes.ConsentedHostCount, 2, 'USB1: both Collective hosts must be counted as consented');
            Assert(slotsRes.Slots.length > 0, 'USB1: Collective event must yield open mutual slots');
            const overlappingBusy = slotsRes.Slots.filter(
                (s) => s.StartIso >= `${wedDate}T16:00:00.000Z` && s.StartIso < `${wedDate}T18:00:00.000Z`,
            );
            AssertEqual(overlappingBusy.length, 0, 'USB1: Collective slots must exclude both Claire and Marcus busy windows');

            // Opus 5.6 H4: Marking a host account Stale must fail closed and yield 0 public slots!
            accWork.HealthStatus = 'Stale';
            Assert(await accWork.Save(), 'USB1 (H4): failed setting HealthStatus=Stale');
            const staleRes = await projSvc.ComputePublicEventSlotsFromProjection({
                EventType: et,
                RangeStart: new Date(`${wedDate}T00:00:00.000Z`),
                RangeEnd: new Date(`${wedDate}T23:59:59.000Z`),
                DurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                ContextUser: world.SysUser,
            });
            AssertEqual(staleRes.Slots.length, 0, 'USB1 (H4): Stale account must fail closed and yield 0 slots');
            accWork.HealthStatus = 'Healthy';
            Assert(await accWork.Save(), 'USB1 (H4): failed restoring HealthStatus=Healthy');
        } finally {
            await cleanupWorld(ctx, world);
        }
    },
};

const usb2HoldOtpCommitRescheduleCancel: NamedCheck = {
    Id: `${BUNDLE_NAME}.USB2`,
    Name: 'Functional: Hold-First -> OTP Verify -> Two-Phase Commit -> Reschedule (Self-Conflict Free) -> Cancel',
    Fn: async (ctx) => {
        const world = await setupWorld(ctx);
        try {
            const wedDate = nextFutureWednesdayUtcDateStr();
            const sched = await createSchedule(ctx, world, world.ClaireUser.ID, 'Claire Core');
            await createCalendarAccount(ctx, world, world.ClaireUser.ID, 'Claire Primary', 'Both', true);
            const pool = await createHostPoolWithMembers(ctx, world, {
                Name: `IT265 OneOnOne Pool ${randomUUID().slice(0, 6)}`,
                HostMode: 'OneOnOne',
                PolicyRevision: 1,
                Members: [
                    { UserID: world.ClaireUser.ID, ScheduleID: sched.ID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 1 },
                ],
            });

            const suffix = randomUUID().slice(0, 6).toLowerCase();
            const et = await ctx.Provider.GetEntityObject<MJSchedulingEventTypeEntity>('MJ: Scheduling Event Types', world.SysUser);
            et.NewRecord();
            et.OwnerUserID = world.ClaireUser.ID;
            et.HostPoolID = pool.ID;
            et.DefaultScheduleID = sched.ID;
            et.Name = 'IT265 Executive Brief';
            et.ProfileSlug = `it265-exec-${suffix}`;
            et.EventSlug = 'brief';
            et.HostMode = 'OneOnOne';
            et.DefaultDurationMinutes = DEFAULT_MEETING_DURATION_MIN;
            et.AllowedDurationsJSON = '[30]';
            et.StartIncrementMinutes = 15;
            et.BufferBeforeMinutes = 0;
            et.BufferAfterMinutes = 0;
            et.MinimumNoticeMinutes = 0;
            et.RollingHorizonDays = 60;
            et.LocationMode = 'AutoConference';
            et.VerificationPolicy = 'AlwaysVerify';
            et.AllowGuests = false;
            et.MaxAdditionalGuests = 0;
            et.AllowReschedule = true;
            et.AllowCancel = true;
            et.ChangeNoticeMinutes = 0;
            et.PolicyRevision = 1;
            et.Status = 'Published';
            Assert(await et.Save(), `USB2: eventType save failed: ${et.LatestResult?.Message ?? ''}`);
            world.CreatedEventTypeIDs.push(et.ID);

            const bookingSvc = new BookingTransactionService(ctx.Provider);
            const hold = await bookingSvc.CreatePublicHold(
                {
                    EventTypeID: et.ID,
                    StartAtIso: `${wedDate}T16:00:00.000Z`,
                    DurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                    InviteeName: 'Alex Mercer',
                    InviteeEmail: 'alex@partnercorp.com',
                    InviteeTimeZone: 'America/New_York',
                    TurnstileVerified: true,
                    RecentRequestsFromIp: 0,
                },
                world.SysUser,
            );
            Assert(hold.Success && !!hold.BookingID, `USB2: CreatePublicHold failed: ${hold.ErrorMessage ?? ''}`);
            world.CreatedBookingIDs.push(hold.BookingID!);
            AssertEqual(Boolean(hold.Risk?.RequiresOtp), true, 'USB2: AlwaysVerify event must require OTP verification');
            Assert(!!hold.DevOtpCode && hold.DevOtpCode.length === 6, 'USB2: 6-digit OTP code must be generated');

            // Confirm before OTP verify must fail
            const preVerifyConfirm = await bookingSvc.ConfirmPublicHold(hold.BookingID!, world.SysUser);
            AssertEqual(preVerifyConfirm.Success, false, 'USB2: unverified AlwaysVerify hold must NOT confirm');
            AssertEqual(preVerifyConfirm.ErrorCode, 'VERIFICATION_REQUIRED', 'USB2: error code must be VERIFICATION_REQUIRED');

            // Wrong OTP rejected
            const wrongOtp = await bookingSvc.VerifyHoldOtp(
                hold.BookingID!,
                hold.DevOtpCode === '000000' ? '111111' : '000000',
                world.SysUser,
            );
            AssertEqual(wrongOtp.Success, false, 'USB2: wrong OTP must be rejected');

            // Correct OTP accepted
            const rightOtp = await bookingSvc.VerifyHoldOtp(hold.BookingID!, hold.DevOtpCode!, world.SysUser);
            Assert(rightOtp.Success, `USB2: correct OTP must succeed: ${rightOtp.ErrorMessage ?? ''}`);

            // Confirm booking
            const confirmed = await bookingSvc.ConfirmPublicHold(hold.BookingID!, world.SysUser);
            Assert(confirmed.Success, `USB2: ConfirmPublicHold failed: ${confirmed.ErrorMessage ?? ''}`);
            AssertEqual(confirmed.Status, 'Confirmed', 'USB2: status must be Confirmed');
            Assert(!!confirmed.RescheduleToken && !!confirmed.CancelToken, 'USB2: signed single-use manage tokens must be emitted');
            Assert(!!confirmed.NeutralIcs && confirmed.NeutralIcs.includes('BEGIN:VCALENDAR'), 'USB2: neutral RFC 5545 ICS must be generated');

            // Opus 5.6 H2: Re-posting HoldID to ConfirmPublicHold on an already-Confirmed booking MUST fail (no token re-minting!)
            const replayConfirm = await bookingSvc.ConfirmPublicHold(hold.BookingID!, world.SysUser);
            AssertEqual(replayConfirm.Success, false, 'USB2 (H2): re-confirming an already Confirmed HoldID must be rejected');

            // Reschedule overlapping its own original slot by 15 min -> must succeed (self-conflict excluded!)
            const rescheduled = await bookingSvc.RescheduleOrCancelBooking({
                SignedToken: confirmed.RescheduleToken!,
                Operation: 'Reschedule',
                NewStartAtIso: `${wedDate}T16:15:00.000Z`,
                NewDurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                ContextUser: world.SysUser,
            });
            Assert(rescheduled.Success, `USB2: self-overlapping reschedule must succeed: ${rescheduled.ErrorMessage ?? ''}`);

            // Replay old Revision-1 token -> MUST be rejected!
            const replayAttempt = await bookingSvc.RescheduleOrCancelBooking({
                SignedToken: confirmed.RescheduleToken!,
                Operation: 'Reschedule',
                NewStartAtIso: `${wedDate}T17:00:00.000Z`,
                ContextUser: world.SysUser,
            });
            AssertEqual(replayAttempt.Success, false, 'USB2: replayed single-use token from prior Revision must be rejected');

            // Cancel using fresh Revision-2 RescheduleToken (Opus 5.6 H8: single 'manage' token supports BOTH reschedule & cancel!)
            const cancelled = await bookingSvc.RescheduleOrCancelBooking({
                SignedToken: rescheduled.RescheduleToken!,
                Operation: 'Cancel',
                Reason: 'IT265 test cleanup cancel',
                ContextUser: world.SysUser,
            });
            Assert(cancelled.Success && cancelled.Status === 'Cancelled', `USB2 (H8): manage-token cancel failed: ${cancelled.ErrorMessage ?? ''}`);

            // Opus 5.6 H6: Rescheduling a Cancelled booking MUST be refused
            const reviveAttempt = await bookingSvc.RescheduleOrCancelBooking({
                BookingID: hold.BookingID!,
                Operation: 'Reschedule',
                NewStartAtIso: `${wedDate}T18:00:00.000Z`,
                NewDurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                ContextUser: world.SysUser,
            });
            AssertEqual(reviveAttempt.Success, false, 'USB2 (H6): rescheduling a Cancelled booking must be refused');

            // Opus 5.6 H1: 5 wrong OTP guesses must lock out and cancel the hold
            const lockoutHold = await bookingSvc.CreatePublicHold(
                {
                    EventTypeID: et.ID,
                    StartAtIso: `${wedDate}T19:00:00.000Z`,
                    DurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                    InviteeName: 'Lockout Probe',
                    InviteeEmail: 'lockout@partnercorp.com',
                    InviteeTimeZone: 'America/New_York',
                    TurnstileVerified: true,
                    RecentRequestsFromIp: 0,
                },
                world.SysUser,
            );
            Assert(lockoutHold.Success && !!lockoutHold.BookingID, `USB2 (H1): lockout hold failed: ${lockoutHold.ErrorMessage ?? ''}`);
            world.CreatedBookingIDs.push(lockoutHold.BookingID!);
            const wrongCode = lockoutHold.DevOtpCode === '999999' ? '888888' : '999999';
            for (let attempt = 1; attempt <= 5; attempt++) {
                const bad = await bookingSvc.VerifyHoldOtp(lockoutHold.BookingID!, wrongCode, world.SysUser);
                AssertEqual(bad.Success, false, `USB2 (H1): wrong OTP attempt ${attempt} must fail`);
            }
            const lockedBk = await ctx.Provider.GetEntityObject<MJSchedulingBookingEntity>('MJ: Scheduling Bookings', world.SysUser);
            Assert(await lockedBk.Load(lockoutHold.BookingID!), 'USB2 (H1): failed loading locked booking');
            AssertEqual(lockedBk.Status, 'Cancelled', 'USB2 (H1): 5th wrong OTP must cancel the hold');

            // Opus 5.6 H6: RoundRobin reschedule onto a slot where the ASSIGNED host is busy (even if sibling host is free) MUST be rejected!
            const schedMarcus = await createSchedule(ctx, world, world.MarcusUser.ID, 'Marcus RR Core');
            const marcusAcct = await createCalendarAccount(ctx, world, world.MarcusUser.ID, 'Marcus RR Primary', 'Both', true);
            const rrPool = await createHostPoolWithMembers(ctx, world, {
                Name: `IT265 RR Pool ${randomUUID().slice(0, 6)}`,
                HostMode: 'RoundRobin',
                PolicyRevision: 1,
                Members: [
                    { UserID: world.ClaireUser.ID, ScheduleID: sched.ID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 1 },
                    { UserID: world.MarcusUser.ID, ScheduleID: schedMarcus.ID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 1 },
                ],
            });
            const rrEt = await ctx.Provider.GetEntityObject<MJSchedulingEventTypeEntity>('MJ: Scheduling Event Types', world.SysUser);
            rrEt.NewRecord();
            rrEt.OwnerUserID = world.ClaireUser.ID;
            rrEt.HostPoolID = rrPool.ID;
            rrEt.DefaultScheduleID = sched.ID;
            rrEt.Name = 'IT265 RR Reschedule Guard';
            rrEt.ProfileSlug = `it265-rr-${suffix}`;
            rrEt.EventSlug = 'demo';
            rrEt.HostMode = 'RoundRobin';
            rrEt.DefaultDurationMinutes = DEFAULT_MEETING_DURATION_MIN;
            rrEt.AllowedDurationsJSON = '[30]';
            rrEt.StartIncrementMinutes = 15;
            rrEt.BufferBeforeMinutes = 0;
            rrEt.BufferAfterMinutes = 0;
            rrEt.MinimumNoticeMinutes = 0;
            rrEt.RollingHorizonDays = 60;
            rrEt.LocationMode = 'AutoConference';
            rrEt.VerificationPolicy = 'RiskBased';
            rrEt.AllowGuests = false;
            rrEt.MaxAdditionalGuests = 0;
            rrEt.AllowReschedule = true;
            rrEt.AllowCancel = true;
            rrEt.ChangeNoticeMinutes = 0;
            rrEt.PolicyRevision = 1;
            rrEt.Status = 'Published';
            Assert(await rrEt.Save(), 'USB2 (H6): RR eventType save failed');
            world.CreatedEventTypeIDs.push(rrEt.ID);

            const rrHold = await bookingSvc.CreatePublicHold(
                {
                    EventTypeID: rrEt.ID,
                    StartAtIso: `${wedDate}T15:00:00.000Z`,
                    DurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                    InviteeName: 'RR Guest',
                    InviteeEmail: 'rr@partnercorp.com',
                    InviteeTimeZone: 'America/New_York',
                    TurnstileVerified: true,
                    RecentRequestsFromIp: 0,
                },
                world.SysUser,
            );
            Assert(rrHold.Success && !!rrHold.BookingID, `USB2 (H6): RR hold failed: ${rrHold.ErrorMessage ?? ''}`);
            world.CreatedBookingIDs.push(rrHold.BookingID!);
            const rrConf = await bookingSvc.ConfirmPublicHold(rrHold.BookingID!, world.SysUser);
            Assert(Boolean(rrConf.Success && rrConf.AssignedHostUserIDs && rrConf.AssignedHostUserIDs.length === 1), 'USB2 (H6): RR confirm failed');
            const assignedHostId = rrConf.AssignedHostUserIDs![0]!;
            const assignedAcctId = assignedHostId.toLowerCase() === world.MarcusUser.ID.toLowerCase() ? marcusAcct.ID : world.CreatedAccountIDs[0]!;
            // Block ONLY the assigned host at 17:00 UTC (sibling host stays free!)
            const busyProj = await ctx.Provider.GetEntityObject<MJCalendarAvailabilityProjectionEntity>('MJ: Calendar Availability Projections', world.SysUser);
            busyProj.NewRecord();
            busyProj.OwnerUserID = assignedHostId;
            busyProj.AvailabilityAccountID = assignedAcctId;
            busyProj.StartAt = new Date(`${wedDate}T17:00:00.000Z`);
            busyProj.EndAt = new Date(`${wedDate}T17:30:00.000Z`);
            busyProj.BusyStatus = 'Busy';
            busyProj.AvailabilityScope = 'Both';
            busyProj.SourceHash = `rr-busy-${randomUUID().slice(0, 12)}`;
            busyProj.ProjectedAt = new Date();
            Assert(await busyProj.Save(), 'USB2 (H6): failed saving busy projection for assigned RR host');
            world.CreatedProjectionIDs.push(busyProj.ID);

            const rrBusyReschedule = await bookingSvc.RescheduleOrCancelBooking({
                SignedToken: rrConf.RescheduleToken!,
                Operation: 'Reschedule',
                NewStartAtIso: `${wedDate}T17:00:00.000Z`,
                NewDurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                ContextUser: world.SysUser,
            });
            AssertEqual(rrBusyReschedule.Success, false, 'USB2 (H6): RoundRobin reschedule onto busy assigned host must be rejected');
            AssertEqual(rrBusyReschedule.ErrorCode, 'SLOT_CONFLICT', 'USB2 (H6): RoundRobin busy assigned host must return SLOT_CONFLICT');
        } finally {
            await cleanupWorld(ctx, world);
        }
    },
};

const usb3ConcurrentDoubleBookingLockRace: NamedCheck = {
    Id: `${BUNDLE_NAME}.USB3`,
    Name: 'Performance & Concurrency: Sorted DB Locks Prevent Double-Booking Under Parallel Race',
    Fn: async (ctx) => {
        const world = await setupWorld(ctx);
        try {
            const wedDate = nextFutureWednesdayUtcDateStr();
            const sched = await createSchedule(ctx, world, world.ClaireUser.ID, 'Claire Race Hours');
            await createCalendarAccount(ctx, world, world.ClaireUser.ID, 'Claire Race Cal', 'Both', true);
            const pool = await createHostPoolWithMembers(ctx, world, {
                Name: `IT265 Race Pool ${randomUUID().slice(0, 6)}`,
                HostMode: 'OneOnOne',
                PolicyRevision: 1,
                Members: [
                    { UserID: world.ClaireUser.ID, ScheduleID: sched.ID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 1 },
                ],
            });

            const suffix = randomUUID().slice(0, 6).toLowerCase();
            const et = await ctx.Provider.GetEntityObject<MJSchedulingEventTypeEntity>('MJ: Scheduling Event Types', world.SysUser);
            et.NewRecord();
            et.OwnerUserID = world.ClaireUser.ID;
            et.HostPoolID = pool.ID;
            et.DefaultScheduleID = sched.ID;
            et.Name = 'IT265 Concurrency Race Event';
            et.ProfileSlug = `it265-race-${suffix}`;
            et.EventSlug = 'race';
            et.HostMode = 'OneOnOne';
            et.DefaultDurationMinutes = DEFAULT_MEETING_DURATION_MIN;
            et.AllowedDurationsJSON = '[30]';
            et.StartIncrementMinutes = 15;
            et.BufferBeforeMinutes = 0;
            et.BufferAfterMinutes = 0;
            et.MinimumNoticeMinutes = 0;
            et.RollingHorizonDays = 60;
            et.LocationMode = 'AutoConference';
            et.VerificationPolicy = 'RiskBased';
            et.AllowGuests = false;
            et.MaxAdditionalGuests = 0;
            et.AllowReschedule = true;
            et.AllowCancel = true;
            et.ChangeNoticeMinutes = 0;
            et.PolicyRevision = 1;
            et.Status = 'Published';
            Assert(await et.Save(), `USB3: eventType save failed: ${et.LatestResult?.Message ?? ''}`);
            world.CreatedEventTypeIDs.push(et.ID);

            const bookingSvc = new BookingTransactionService(ctx.Provider);
            const contenders = Array.from({ length: CONCURRENT_RACE_COMPETITORS }, (_, idx) =>
                bookingSvc.CreatePublicHold(
                    {
                        EventTypeID: et.ID,
                        StartAtIso: `${wedDate}T19:00:00.000Z`,
                        DurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                        InviteeName: `Contender ${idx + 1}`,
                        InviteeEmail: `contender${idx + 1}@acmecorp.com`,
                        InviteeTimeZone: 'America/Chicago',
                        TurnstileVerified: true,
                        RecentRequestsFromIp: 0,
                    },
                    world.SysUser,
                ),
            );
            const results = await Promise.all(contenders);
            for (const r of results) {
                if (r.BookingID) {
                    world.CreatedBookingIDs.push(r.BookingID);
                }
            }
            const winners = results.filter((r) => r.Success);
            const conflicts = results.filter((r) => !r.Success && r.ErrorCode === 'SLOT_CONFLICT');
            AssertEqual(winners.length, 1, `USB3: exactly 1 of ${CONCURRENT_RACE_COMPETITORS} parallel holds must win (got ${winners.length})`);
            AssertEqual(
                conflicts.length,
                CONCURRENT_RACE_COMPETITORS - 1,
                `USB3: remaining ${CONCURRENT_RACE_COMPETITORS - 1} parallel holds must fail with SLOT_CONFLICT (got ${conflicts.length})`,
            );
        } finally {
            await cleanupWorld(ctx, world);
        }
    },
};

const usb4CyberAgentActionsConsentAndZeroLeak: NamedCheck = {
    Id: `${BUNDLE_NAME}.USB4`,
    Name: 'Cyber & AuthZ: AI Agent Scheduling Actions, PolicyRevision Consent Gate & OwnerOnly Zero-Leak',
    Fn: async (ctx) => {
        const world = await setupWorld(ctx);
        try {
            const wedDate = nextFutureWednesdayUtcDateStr();
            const schedClaire = await createSchedule(ctx, world, world.ClaireUser.ID, 'Claire Cyber Hours');
            const accWork = await createCalendarAccount(ctx, world, world.ClaireUser.ID, 'Claire Corporate', 'Both', true);
            const accOwnerOnly = await createCalendarAccount(ctx, world, world.ClaireUser.ID, 'Claire Private Medical', 'OwnerOnly', false);

            await createProjectionWindow(ctx, world, world.ClaireUser.ID, accWork.ID, 'Both', `${wedDate}T16:00:00.000Z`, `${wedDate}T17:00:00.000Z`);
            await createProjectionWindow(ctx, world, world.ClaireUser.ID, accOwnerOnly.ID, 'OwnerOnly', `${wedDate}T18:00:00.000Z`, `${wedDate}T19:00:00.000Z`);

            // 1. Negative AuthZ: Marcus querying Claire BEFORE Claire has active host pool consent -> CONSENT_REQUIRED!
            const findAvailAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(BaseAction, 'FindUnifiedAvailabilityAction');
            Assert(findAvailAction != null, 'USB4: FindUnifiedAvailabilityAction must be registered');
            const unconsentedParams: ActionParam[] = [
                { Name: 'TargetUserIDs', Value: JSON.stringify([world.ClaireUser.ID]), Type: 'Input' },
                { Name: 'StartDate', Value: `${wedDate}T15:00:00.000Z`, Type: 'Input' },
                { Name: 'EndDate', Value: `${wedDate}T20:00:00.000Z`, Type: 'Input' },
                { Name: 'TimeZone', Value: 'America/Chicago', Type: 'Input' },
            ];
            const unconsentedRes = await findAvailAction!.Run({
                Action: { ID: 'it265-find-avail-unconsented', Name: 'Find Unified Availability' } as never,
                ContextUser: world.MarcusUser,
                Params: unconsentedParams,
                Filters: [],
            });
            AssertEqual(unconsentedRes.Success, false, 'USB4: colleague MUST NOT peek at unconsented user availability');
            AssertEqual(unconsentedRes.ResultCode, 'CONSENT_REQUIRED', 'USB4: unconsented peek must fail with CONSENT_REQUIRED');

            // 2. Create Host Pool at PolicyRevision 2 with Claire only consented at stale Revision 1 -> STILL REFUSED!
            const pool = await createHostPoolWithMembers(ctx, world, {
                Name: `IT265 Consent Gate Pool ${randomUUID().slice(0, 6)}`,
                HostMode: 'Collective',
                PolicyRevision: 2,
                Members: [
                    { UserID: world.ClaireUser.ID, ScheduleID: schedClaire.ID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 1 },
                    { UserID: world.MarcusUser.ID, ScheduleID: schedClaire.ID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 2 },
                ],
            });

            const suffix = randomUUID().slice(0, 6).toLowerCase();
            const et = await ctx.Provider.GetEntityObject<MJSchedulingEventTypeEntity>('MJ: Scheduling Event Types', world.SysUser);
            et.NewRecord();
            et.OwnerUserID = world.ClaireUser.ID;
            et.HostPoolID = pool.ID;
            et.DefaultScheduleID = schedClaire.ID;
            et.Name = 'IT265 Stale Consent Event';
            et.ProfileSlug = `it265-consent-${suffix}`;
            et.EventSlug = 'gated';
            et.HostMode = 'Collective';
            et.DefaultDurationMinutes = DEFAULT_MEETING_DURATION_MIN;
            et.AllowedDurationsJSON = '[30]';
            et.StartIncrementMinutes = 15;
            et.BufferBeforeMinutes = 0;
            et.BufferAfterMinutes = 0;
            et.MinimumNoticeMinutes = 0;
            et.RollingHorizonDays = 60;
            et.LocationMode = 'AutoConference';
            et.VerificationPolicy = 'RiskBased';
            et.AllowGuests = false;
            et.MaxAdditionalGuests = 0;
            et.AllowReschedule = true;
            et.AllowCancel = true;
            et.ChangeNoticeMinutes = 0;
            et.PolicyRevision = 2;
            et.Status = 'Published';
            Assert(await et.Save(), 'USB4: consent eventType save failed');
            world.CreatedEventTypeIDs.push(et.ID);

            const bookingSvc = new BookingTransactionService(ctx.Provider);
            const blockedHold = await bookingSvc.CreatePublicHold(
                {
                    EventTypeID: et.ID,
                    StartAtIso: `${wedDate}T20:00:00.000Z`,
                    DurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                    InviteeName: 'External Caller',
                    InviteeEmail: 'ext@acmecorp.com',
                    InviteeTimeZone: 'America/Chicago',
                    TurnstileVerified: true,
                    RecentRequestsFromIp: 0,
                },
                world.SysUser,
            );
            AssertEqual(blockedHold.Success, false, 'USB4: host pool with stale ConsentedPolicyRevision MUST refuse booking');
            AssertEqual(blockedHold.ErrorCode, 'CONSENT_REQUIRED', 'USB4: stale consent must return CONSENT_REQUIRED');

            // 3. Re-consent via RespondHostPoolConsent -> colleague availability succeeds AND strips OwnerOnly!
            const reconsented = await bookingSvc.RespondHostPoolConsent(pool.ID, 'Accepted', world.ClaireUser);
            Assert(reconsented.Success, `USB4: RespondHostPoolConsent failed: ${reconsented.ErrorMessage ?? ''}`);

            const consentedParams: ActionParam[] = [
                { Name: 'TargetUserIDs', Value: JSON.stringify([world.ClaireUser.ID]), Type: 'Input' },
                { Name: 'StartDate', Value: `${wedDate}T15:00:00.000Z`, Type: 'Input' },
                { Name: 'EndDate', Value: `${wedDate}T20:00:00.000Z`, Type: 'Input' },
                { Name: 'TimeZone', Value: 'America/Chicago', Type: 'Input' },
            ];
            const consentedRes = await findAvailAction!.Run({
                Action: { ID: 'it265-find-avail-consented', Name: 'Find Unified Availability' } as never,
                ContextUser: world.MarcusUser,
                Params: consentedParams,
                Filters: [],
            });
            Assert(consentedRes.Success, `USB4: FindUnifiedAvailabilityAction after consent failed: ${consentedRes.Message ?? ''}`);
            const busyWindowsParam = consentedParams.find((p) => p.Name === 'BusyWindows');
            const rawBusyJson = JSON.stringify(busyWindowsParam?.Value ?? []);
            Assert(rawBusyJson.includes('16:00:00'), 'USB4: Both-scope busy window (16:00 UTC) MUST appear in BusyWindows (guards against vacuous check)');
            Assert(!rawBusyJson.includes('Private Medical'), 'USB4: OwnerOnly account label MUST NOT leak to colleague');
            Assert(!rawBusyJson.includes('18:00:00'), 'USB4: OwnerOnly busy window (18:00 UTC) MUST NOT leak to colleague');

            // 4. Booking after re-consent succeeds
            const allowedHold = await bookingSvc.CreatePublicHold(
                {
                    EventTypeID: et.ID,
                    StartAtIso: `${wedDate}T20:00:00.000Z`,
                    DurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                    InviteeName: 'External Caller',
                    InviteeEmail: 'ext@acmecorp.com',
                    InviteeTimeZone: 'America/Chicago',
                    TurnstileVerified: true,
                    RecentRequestsFromIp: 0,
                },
                world.SysUser,
            );
            Assert(allowedHold.Success && !!allowedHold.BookingID, `USB4: booking after re-consent must succeed: ${allowedHold.ErrorMessage ?? ''}`);
            world.CreatedBookingIDs.push(allowedHold.BookingID!);

            // 5. Agent Action: FindMutualMeetingTimesAction
            const mutualAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(BaseAction, 'FindMutualMeetingTimesAction');
            Assert(mutualAction != null, 'USB4: FindMutualMeetingTimesAction must be registered');
            const mutualParams: ActionParam[] = [
                { Name: 'ParticipantUserIDs', Value: JSON.stringify([world.ClaireUser.ID]), Type: 'Input' },
                { Name: 'StartDate', Value: `${wedDate}T14:00:00.000Z`, Type: 'Input' },
                { Name: 'EndDate', Value: `${wedDate}T22:00:00.000Z`, Type: 'Input' },
                { Name: 'DurationMinutes', Value: 30, Type: 'Input' },
                { Name: 'TimeZone', Value: 'America/Chicago', Type: 'Input' },
            ];
            const mutualRes = await mutualAction!.Run({
                Action: { ID: 'it265-mutual', Name: 'Find Mutual Meeting Times' } as never,
                ContextUser: world.ClaireUser,
                Params: mutualParams,
                Filters: [],
            });
            Assert(mutualRes.Success, `USB4: FindMutualMeetingTimesAction failed: ${mutualRes.Message ?? ''}`);
            const mutualSlots = mutualParams.find((p) => p.Name === 'MutualSlots')?.Value as unknown[];
            Assert(Array.isArray(mutualSlots) && mutualSlots.length > 0, 'USB4 (H2): consented FindMutualMeetingTimesAction must return > 0 mutual slots');

            // 5b. Opus 5.6 H5: 61-day range MUST be rejected in BOTH actions AND BOTH remote ops!
            const rangeStart61 = new Date(`${wedDate}T14:00:00.000Z`);
            const rangeEnd61 = new Date(rangeStart61.getTime() + 61 * 24 * 60 * 60 * 1000);
            const overAvail = await findAvailAction!.Run({
                Action: { ID: 'it265-61d-avail', Name: 'Find Unified Availability' } as never,
                ContextUser: world.ClaireUser,
                Params: [
                    { Name: 'StartDate', Value: rangeStart61.toISOString(), Type: 'Input' },
                    { Name: 'EndDate', Value: rangeEnd61.toISOString(), Type: 'Input' },
                ],
                Filters: [],
            });
            AssertEqual(overAvail.Success, false, 'USB4 (H5): FindUnifiedAvailabilityAction must reject 61-day range');
            const overMutual = await mutualAction!.Run({
                Action: { ID: 'it265-61d-mutual', Name: 'Find Mutual Meeting Times' } as never,
                ContextUser: world.ClaireUser,
                Params: [
                    { Name: 'ParticipantUserIDs', Value: JSON.stringify([world.ClaireUser.ID]), Type: 'Input' },
                    { Name: 'StartDate', Value: rangeStart61.toISOString(), Type: 'Input' },
                    { Name: 'EndDate', Value: rangeEnd61.toISOString(), Type: 'Input' },
                ],
                Filters: [],
            });
            AssertEqual(overMutual.Success, false, 'USB4 (H5): FindMutualMeetingTimesAction must reject 61-day range');
            const roMutual = new InboxFindMutualMeetingTimesOperation();
            const overRoMutual = await roMutual.Execute(
                {
                    ParticipantUserIDs: [world.ClaireUser.ID],
                    StartIso: rangeStart61.toISOString(),
                    EndIso: rangeEnd61.toISOString(),
                    DurationMinutes: 30,
                },
                { provider: ctx.Provider, user: world.ClaireUser },
            );
            AssertEqual(Boolean(overRoMutual.Output?.Success), false, 'USB4 (H5): Inbox.FindMutualMeetingTimes remote op must reject 61-day range');

            // 5c. Opus 5.6 H3 + H9: UI-role user (with C4 UI-deny entity permissions!) can read, save own account, dispatch booking, and approve RequestOnly hold!
            const roGetAvail = new InboxGetUnifiedAvailabilityOperation();
            const uiAvailRes = await roGetAvail.Execute(
                { DateIso: wedDate, TimeZone: 'America/Chicago', Perspective: 'Owner', DurationMinutes: 30 },
                { provider: ctx.Provider, user: world.ClaireUser },
            );
            Assert(Boolean(uiAvailRes.Success && uiAvailRes.Output?.Success), `USB4 (H3): UI-role Inbox.GetUnifiedAvailability failed: ${uiAvailRes.ErrorMessage ?? uiAvailRes.Output?.ErrorMessage ?? ''}`);

            const roSaveAcct = new InboxSaveCalendarAvailabilityAccountOperation();
            const uiSaveRes = await roSaveAcct.Execute(
                {
                    ProviderKey: 'LocalJson',
                    AccountIdentifier: `claire-ui-${suffix}@unified-sched.test`,
                    DisplayName: 'Claire UI Role Account',
                    IncludeInFreeBusy: true,
                    AvailabilityScope: 'Both',
                    ConflictCheckOnly: false,
                    IsDefaultWriteTarget: false,
                },
                { provider: ctx.Provider, user: world.ClaireUser },
            );
            Assert(Boolean(uiSaveRes.Success && uiSaveRes.Output?.Success && uiSaveRes.Output?.AccountID), `USB4 (H3): UI-role Inbox.SaveCalendarAvailabilityAccount failed: ${uiSaveRes.ErrorMessage ?? uiSaveRes.Output?.ErrorMessage ?? ''}`);
            world.CreatedAccountIDs.push(uiSaveRes.Output!.AccountID!);

            const roDispatch = new InboxDispatchTeamBookingOperation();
            const uiDispRes = await roDispatch.Execute(
                {
                    Title: 'IT265 UI-Role Team Dispatch',
                    StartIso: `${wedDate}T21:30:00.000Z`,
                    DurationMinutes: 30,
                    InviteeName: 'UI Guest',
                    InviteeEmail: 'ui-guest@acmecorp.com',
                    TimeZone: 'America/Chicago',
                },
                { provider: ctx.Provider, user: world.ClaireUser },
            );
            Assert(Boolean(uiDispRes.Success && uiDispRes.Output?.Success && uiDispRes.Output?.BookingID), `USB4 (H3): UI-role Inbox.DispatchTeamBooking failed: ${uiDispRes.ErrorMessage ?? uiDispRes.Output?.ErrorMessage ?? ''}`);
            world.CreatedBookingIDs.push(uiDispRes.Output!.BookingID!);

            // RequestOnly host approval via Inbox.ApprovePendingBooking remote op (Opus 5.6 H9)
            const reqEt = await ctx.Provider.GetEntityObject<MJSchedulingEventTypeEntity>('MJ: Scheduling Event Types', world.SysUser);
            reqEt.NewRecord();
            reqEt.OwnerUserID = world.ClaireUser.ID;
            reqEt.HostPoolID = pool.ID;
            reqEt.DefaultScheduleID = schedClaire.ID;
            reqEt.Name = 'IT265 Board RequestOnly';
            reqEt.ProfileSlug = `it265-req-${suffix}`;
            reqEt.EventSlug = 'board';
            reqEt.HostMode = 'Collective';
            reqEt.DefaultDurationMinutes = DEFAULT_MEETING_DURATION_MIN;
            reqEt.AllowedDurationsJSON = '[30]';
            reqEt.StartIncrementMinutes = 15;
            reqEt.BufferBeforeMinutes = 0;
            reqEt.BufferAfterMinutes = 0;
            reqEt.MinimumNoticeMinutes = 0;
            reqEt.RollingHorizonDays = 60;
            reqEt.LocationMode = 'AutoConference';
            reqEt.VerificationPolicy = 'RequestOnly';
            reqEt.AllowGuests = false;
            reqEt.MaxAdditionalGuests = 0;
            reqEt.AllowReschedule = true;
            reqEt.AllowCancel = true;
            reqEt.ChangeNoticeMinutes = 0;
            reqEt.PolicyRevision = 2;
            reqEt.Status = 'Published';
            Assert(await reqEt.Save(), 'USB4 (H9): RequestOnly eventType save failed');
            world.CreatedEventTypeIDs.push(reqEt.ID);

            // Opus 5.6 N1: Unverified RequestOnly hold starts at <= 5 min, requires OTP first, and cannot be approved before OTP verify!
            const beforeHoldMs = Date.now();
            const reqHold = await bookingSvc.CreatePublicHold(
                {
                    EventTypeID: reqEt.ID,
                    StartAtIso: `${wedDate}T20:30:00.000Z`,
                    DurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                    InviteeName: 'VIP Guest',
                    InviteeEmail: 'vip@acmecorp.com',
                    InviteeTimeZone: 'America/Chicago',
                    TurnstileVerified: true,
                    RecentRequestsFromIp: 0,
                },
                world.SysUser,
            );
            Assert(reqHold.Success && !!reqHold.BookingID && Boolean(reqHold.Risk?.RequiresApproval), 'USB4 (H9/N1): RequestOnly hold must require approval');
            Assert(!!reqHold.DevOtpCode && reqHold.DevOtpCode.length === 6, 'USB4 (N1): RequestOnly hold must generate 6-digit OTP before extending to 48h');
            const initialExpiryMs = Date.parse(reqHold.HoldExpiresAtIso ?? '');
            Assert(initialExpiryMs - beforeHoldMs <= 6 * 60 * 1000, 'USB4 (N1): unverified RequestOnly hold must NOT exceed 5-minute TTL');
            world.CreatedBookingIDs.push(reqHold.BookingID!);

            const unapprovedConfirm = await bookingSvc.ConfirmPublicHold(reqHold.BookingID!, world.SysUser);
            AssertEqual(unapprovedConfirm.Success, false, 'USB4 (H9): RequestOnly hold must NOT self-confirm before host approval');
            const roApprove = new InboxApprovePendingBookingOperation();
            const preOtpApprove = await roApprove.Execute(
                { BookingID: reqHold.BookingID! },
                { provider: ctx.Provider, user: world.ClaireUser },
            );
            AssertEqual(Boolean(preOtpApprove.Output?.Success), false, 'USB4 (N1): host cannot approve RequestOnly hold before email OTP verification');

            const otpVerified = await bookingSvc.VerifyHoldOtp(reqHold.BookingID!, reqHold.DevOtpCode!, world.SysUser);
            Assert(otpVerified.Success && Boolean(otpVerified.ApprovalRequired), 'USB4 (N1): OTP verify on RequestOnly must succeed with ApprovalRequired=true');
            const extendedExpiryMs = Date.parse(otpVerified.HoldExpiresAtIso ?? '');
            Assert(extendedExpiryMs - beforeHoldMs > 24 * 60 * 60 * 1000, 'USB4 (N1): verified RequestOnly hold must extend to 48h window');

            // Opus 5.6 N2: Two parallel approvals produce EXACTLY 1 confirmation and 1 rejection!
            const [aprA, aprB] = await Promise.all([
                roApprove.Execute({ BookingID: reqHold.BookingID! }, { provider: ctx.Provider, user: world.ClaireUser }),
                roApprove.Execute({ BookingID: reqHold.BookingID! }, { provider: ctx.Provider, user: world.MarcusUser }),
            ]);
            const aprWins = [aprA, aprB].filter((r) => Boolean(r.Success && r.Output?.Success && r.Output?.Status === 'Confirmed'));
            AssertEqual(aprWins.length, 1, 'USB4 (N2): two parallel approvals must produce EXACTLY 1 confirmation');

            // Opus 5.6 N2: Approval racing a cancel NEVER revives a cancelled booking!
            const raceHold = await bookingSvc.CreatePublicHold(
                {
                    EventTypeID: reqEt.ID,
                    StartAtIso: `${wedDate}T19:30:00.000Z`,
                    DurationMinutes: DEFAULT_MEETING_DURATION_MIN,
                    InviteeName: 'Race Guest',
                    InviteeEmail: 'race@acmecorp.com',
                    InviteeTimeZone: 'America/Chicago',
                    TurnstileVerified: true,
                    RecentRequestsFromIp: 0,
                },
                world.SysUser,
            );
            Assert(raceHold.Success && !!raceHold.BookingID && !!raceHold.DevOtpCode, 'USB4 (N2): race hold creation failed');
            world.CreatedBookingIDs.push(raceHold.BookingID!);
            const raceOtp = await bookingSvc.VerifyHoldOtp(raceHold.BookingID!, raceHold.DevOtpCode!, world.SysUser);
            Assert(raceOtp.Success, 'USB4 (N2): race hold OTP verify failed');

            const [raceApprove, raceCancel] = await Promise.all([
                bookingSvc.ApprovePendingBooking(raceHold.BookingID!, world.ClaireUser),
                bookingSvc.RescheduleOrCancelBooking({
                    BookingID: raceHold.BookingID!,
                    Operation: 'Cancel',
                    Reason: 'IT265 N2 approval-vs-cancel race',
                    ContextUser: world.ClaireUser,
                }),
            ]);
            const finalRaceBk = await ctx.Provider.GetEntityObject<MJSchedulingBookingEntity>('MJ: Scheduling Bookings', world.SysUser);
            Assert(await finalRaceBk.Load(raceHold.BookingID!), 'USB4 (N2): failed loading race booking');
            if (raceCancel.Success && !raceApprove.Success) {
                AssertEqual(finalRaceBk.Status, 'Cancelled', 'USB4 (N2): cancelled booking must remain Cancelled');
                const postCancelApprove = await bookingSvc.ApprovePendingBooking(raceHold.BookingID!, world.ClaireUser);
                AssertEqual(postCancelApprove.Success, false, 'USB4 (N2): approval after cancel must never revive booking');
            } else {
                Assert(raceApprove.Success, 'USB4 (N2): either approve or cancel must win cleanly');
                // Even if approve won first and cancel ran second, a follow-up approve MUST fail!
                const afterRaceApprove = await bookingSvc.ApprovePendingBooking(raceHold.BookingID!, world.ClaireUser);
                AssertEqual(afterRaceApprove.Success, false, 'USB4 (N2): repeat approval after race must be rejected');
            }

            // Opus 5.6 H10: Startup composition root registers real CommunicationEngine-backed adapter & notifier even under NODE_ENV=production!
            const prevNodeEnv = process.env.NODE_ENV;
            try {
                process.env.NODE_ENV = 'production';
                RegisterLiveSchedulingAdapters();
                Assert(
                    BookingTransactionService.GetDefaultAdapter() instanceof CommunicationEngineCalendarDispatchAdapter,
                    'USB4 (H10): startup must register CommunicationEngineCalendarDispatchAdapter',
                );
                Assert(
                    BookingTransactionService.GetDefaultNotifier() instanceof CommunicationEngineSchedulingNotifier,
                    'USB4 (H10): startup must register CommunicationEngineSchedulingNotifier',
                );
            } finally {
                BookingTransactionService.SetDefaultAdapter(null);
                BookingTransactionService.SetDefaultNotifier(null);
                process.env.NODE_ENV = prevNodeEnv;
            }

            // 6. Agent Action: ScheduleCalendarInviteAction + RescheduleOrCancelBookingAction
            const schedAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(BaseAction, 'ScheduleCalendarInviteAction');
            Assert(schedAction != null, 'USB4: ScheduleCalendarInviteAction must be registered');
            const schedParams: ActionParam[] = [
                { Name: 'Title', Value: 'IT265 Agent Sync', Type: 'Input' },
                { Name: 'StartAt', Value: `${wedDate}T21:00:00.000Z`, Type: 'Input' },
                { Name: 'DurationMinutes', Value: 30, Type: 'Input' },
                { Name: 'InviteeName', Value: 'Partner Guest', Type: 'Input' },
                { Name: 'InviteeEmail', Value: 'partner@acmecorp.com', Type: 'Input' },
                { Name: 'TimeZone', Value: 'America/Chicago', Type: 'Input' },
            ];
            const schedRes = await schedAction!.Run({
                Action: { ID: 'it265-sched', Name: 'Schedule Calendar Invite' } as never,
                ContextUser: world.ClaireUser,
                Params: schedParams,
                Filters: [],
            });
            Assert(schedRes.Success, `USB4: ScheduleCalendarInviteAction failed: ${schedRes.Message ?? ''}`);
            const createdBookingID = String(schedParams.find((p) => p.Name === 'BookingID')?.Value ?? '');
            Assert(!!createdBookingID, 'USB4: ScheduleCalendarInviteAction must return BookingID');
            world.CreatedBookingIDs.push(createdBookingID);

            const cancelAction = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(BaseAction, 'RescheduleOrCancelBookingAction');
            Assert(cancelAction != null, 'USB4: RescheduleOrCancelBookingAction must be registered');
            const cancelParams: ActionParam[] = [
                { Name: 'BookingID', Value: createdBookingID, Type: 'Input' },
                { Name: 'Operation', Value: 'Cancel', Type: 'Input' },
                { Name: 'Reason', Value: 'IT265 agent cancel test', Type: 'Input' },
            ];
            const cancelRes = await cancelAction!.Run({
                Action: { ID: 'it265-cancel', Name: 'Reschedule or Cancel Booking' } as never,
                ContextUser: world.ClaireUser,
                Params: cancelParams,
                Filters: [],
            });
            Assert(cancelRes.Success, `USB4: RescheduleOrCancelBookingAction failed: ${cancelRes.Message ?? ''}`);
        } finally {
            await cleanupWorld(ctx, world);
        }
    },
};

export const UnifiedSchedulingBookingChecks: readonly NamedCheck[] = [
    usb1FunctionalProjectionAndModes,
    usb2HoldOtpCommitRescheduleCancel,
    usb3ConcurrentDoubleBookingLockRace,
    usb4CyberAgentActionsConsentAndZeroLeak,
];

for (const check of UnifiedSchedulingBookingChecks) IntegrationCheckRegistry.Instance.Register(check);
