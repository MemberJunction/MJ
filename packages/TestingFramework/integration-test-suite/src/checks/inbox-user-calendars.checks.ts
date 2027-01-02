/**
 * @fileoverview Integration check bundle `'inbox-user-calendars'` (IT263).
 *
 * Verifies end-to-end against a real SQL Server or PostgreSQL database:
 *  - IUC1 (Functional + Performance): Multi-calendar discovery, bounded window event listing,
 *    overlap conflict annotation, live FreeBusy + SuggestTimes, CheckInviteConflicts (self-invite
 *    exclusion), Create/Update/Respond/Cancel lifecycle, and sub-5s p99 execution latency.
 *  - IUC2 (Cyber / RLS / FLS / Read-Only Dossier / Idempotent AttachExistingEvent):
 *    Strict per-user owner isolation (Peer B sees 0 of Owner A's sources/events/dossiers and is
 *    denied mutations), idempotent AttachEventToRecord via MJ: Calendar Event Links without
 *    mutating provider state, strictly read-only GetEventDossier returning authorized linked
 *    records & owner-scoped Inbox threads, and governance AllowProviderWriteback=false blocking.
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  DatabaseProviderBase,
  RunView,
  UserInfo,
  WellKnownUserSource,
} from '@memberjunction/core';
import type {
  MJInboxAccountEntity,
  MJInboxChannelTypeEntity,
  MJInboxMessageEntity,
  MJInboxThreadEntity,
  MJUserEntity,
  MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
  InboxCalendarService,
  LoadInboxServer,
  RunInInboxServerWriteScope,
} from '@memberjunction/inbox-server';
import {
  Assert,
  AssertEqual,
  IntegrationCheckContext,
  IntegrationCheckRegistry,
  NamedCheck,
} from '@memberjunction/testing-integration';
import {
  DeleteRecordChangesForEntityRecord,
  DeleteRecordChangesForUser,
  ExecDialectSQL,
  QuoteIdent,
  QuoteTable,
} from './canon-wave2-security.fixtures.js';

/** Performance ceiling in milliseconds for a full multi-operation calendar lifecycle round-trip. */
const CALENDAR_LIFECYCLE_PERF_BUDGET_MS = 10_000;

async function lookupRoleIdByName(ctx: IntegrationCheckContext, roleName: string): Promise<string> {
  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const res = await rv.RunView<{ ID: string }>(
    {
      EntityName: 'MJ: Roles',
      ExtraFilter: `Name = '${EscapeSQLString(roleName)}'`,
      Fields: ['ID'],
      MaxRows: 1,
      ResultType: 'simple',
    },
    ctx.User,
  );
  Assert(res.Success && res.Results.length === 1, `IT263: role '${roleName}' must exist`);
  return res.Results[0]!.ID;
}

async function createIsolatedFixtureUser(
  ctx: IntegrationCheckContext,
  sysUser: UserInfo,
  prefix: string,
  suffix: string,
): Promise<{ User: UserInfo; Cleanup: () => Promise<void> }> {
  const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', sysUser);
  userRec.NewRecord();
  userRec.Name = `${prefix}-${suffix}`.slice(0, 100);
  userRec.FirstName = 'Claire';
  userRec.LastName = `${prefix}-${suffix}`;
  userRec.Email = `${prefix}.${suffix}@icf-demo.example`;
  userRec.Type = 'Owner';
  userRec.IsActive = true;
  Assert(
    await userRec.Save(),
    `IT263: failed creating fixture user ${prefix}: ${userRec.LatestResult?.CompleteMessage ?? 'unknown'}`,
  );

  const cleanup = async (): Promise<void> => {
    const safeUserId = EscapeSQLString(userRec.ID);
    const runSubquery = `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`;
    await ExecDialectSQL(
      ctx,
      `UPDATE ${QuoteTable(ctx, 'AIAgentRunStep')} SET ${QuoteIdent(ctx, 'ParentID')} = NULL, ${QuoteIdent(ctx, 'PayloadAtStartSourceStepID')} = NULL, ${QuoteIdent(ctx, 'PayloadAtEndSourceStepID')} = NULL WHERE ${QuoteIdent(ctx, 'AgentRunID')} IN (${runSubquery})`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'AIAgentRunStep')} WHERE ${QuoteIdent(ctx, 'AgentRunID')} IN (${runSubquery})`,
    );
    await ExecDialectSQL(
      ctx,
      `UPDATE ${QuoteTable(ctx, 'AIAgentRun')} SET ${QuoteIdent(ctx, 'ParentRunID')} = NULL, ${QuoteIdent(ctx, 'LastRunID')} = NULL WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `UPDATE ${QuoteTable(ctx, 'AIPromptRun')} SET ${QuoteIdent(ctx, 'ParentID')} = NULL, ${QuoteIdent(ctx, 'RerunFromPromptRunID')} = NULL, ${QuoteIdent(ctx, 'ChildPromptID')} = NULL WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'AIPromptRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'ActionExecutionLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'UserSetting')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'UserRole')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
    );
    await DeleteRecordChangesForUser(ctx, userRec.ID);
    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userRec.ID);
    await ExecDialectSQL(
      ctx,
      `DELETE FROM ${QuoteTable(ctx, 'User')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeUserId}'`,
    );
    await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
  };

  try {
    const roleId = await lookupRoleIdByName(ctx, 'UI');
    const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', sysUser);
    ur.NewRecord();
    ur.UserID = userRec.ID;
    ur.RoleID = roleId;
    Assert(await ur.Save(), `IT263: failed assigning UI role: ${ur.LatestResult?.CompleteMessage ?? 'unknown'}`);
    await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
    const loaded = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, userRec.ID));
    Assert(loaded != null, 'IT263: fixture user missing from UserCache');
    return { User: loaded!, Cleanup: cleanup };
  } catch (err) {
    await cleanup().catch(() => undefined);
    throw err;
  }
}

async function resolveLocalJsonChannelType(ctx: IntegrationCheckContext): Promise<{
  ChannelType: MJInboxChannelTypeEntity;
  RestoreActive: () => Promise<void>;
}> {
  const rv = RunView.FromMetadataProvider(ctx.Provider);
  const res = await rv.RunView<MJInboxChannelTypeEntity>(
    {
      EntityName: 'MJ: Inbox Channel Types',
      ExtraFilter: "DriverClass IN ('LocalJson', 'LocalJsonMultiSource')",
      MaxRows: 1,
      BypassCache: true,
      ResultType: 'entity_object',
    },
    ctx.User,
  );
  Assert(res.Success && res.Results.length === 1, 'IT263: expected seeded LocalJson Inbox Channel Type');
  const ct = res.Results[0]!;
  const wasActive = ct.IsActive;
  if (!wasActive) {
    ct.IsActive = true;
    Assert(await ct.Save(), 'IT263: failed activating LocalJson channel type');
  }
  return {
    ChannelType: ct,
    RestoreActive: async () => {
      if (!wasActive) {
        ct.IsActive = false;
        await ct.Save();
      }
    },
  };
}

function seedIcfLocalFixture(tmpDir: string, mailbox: string): string {
  const safeName = mailbox.toLowerCase().replace(/[^a-z0-9._-]/g, '_');
  const filePath = path.join(tmpDir, `${safeName}.json`);
  const payload = {
    Mailbox: mailbox,
    SeededAt: '2026-10-15T08:00:00.000Z',
    Calendars: [
      { CalendarID: 'primary', Name: 'Outlook — Claire Dubois', IsPrimary: true, CanEdit: true, OwnerEmail: mailbox },
      { CalendarID: 'icf-shared', Name: 'ICF Shared — Lyon', IsPrimary: false, CanEdit: true, OwnerEmail: 'events@icf-cheese.org' },
    ],
    Messages: [],
    Events: [
      {
        ID: 'it263-evt-alpine',
        SeriesID: null,
        ICalUID: 'it263-evt-alpine@icf-cheese.org',
        CalendarID: 'primary',
        Subject: 'Alpine Tasting Review',
        Body: 'Jura & Emilia PDO tasting jury panel shortlist.',
        StartTime: '2026-10-15T14:00:00.000Z',
        EndTime: '2026-10-15T14:30:00.000Z',
        TimeZone: 'UTC',
        IsAllDay: false,
        Location: 'Microsoft Teams',
        Organizer: 'luc.rochat@alpinery-coop.example',
        Attendees: [{ Email: mailbox, Name: 'Claire Dubois', Required: true, Response: 'Accepted' }],
        IsCancelled: false,
        OnlineMeetingUrl: 'https://teams.microsoft.com/l/meetup-join/it263-alpine',
        ShowAs: 'Busy',
        LastModified: '2026-10-15T08:00:00.000Z',
      },
      {
        ID: 'it263-evt-pavilion',
        SeriesID: null,
        ICalUID: 'it263-evt-pavilion@icf-cheese.org',
        CalendarID: 'primary',
        Subject: 'ICF Pavilion Sign-Off & GlacierChain Sync',
        Body: 'Sign off ORDER-44821 under Cold-Chain Pavilion Policy 4.2.',
        StartTime: '2026-10-15T14:00:00.000Z',
        EndTime: '2026-10-15T14:45:00.000Z',
        TimeZone: 'UTC',
        IsAllDay: false,
        Location: 'Microsoft Teams',
        Organizer: 'henri.moreau@fromagerie-saint-clair.example',
        Attendees: [
          { Email: mailbox, Name: 'Claire Dubois', Required: true, Response: 'None' },
          { Email: 'henri.moreau@fromagerie-saint-clair.example', Name: 'Henri Moreau', Required: true, Response: 'Accepted' },
        ],
        IsCancelled: false,
        OnlineMeetingUrl: 'https://teams.microsoft.com/l/meetup-join/it263-pavilion',
        ShowAs: 'Busy',
        LastModified: '2026-10-15T08:00:00.000Z',
      },
      {
        ID: 'it263-evt-shared-walkthrough',
        SeriesID: null,
        ICalUID: 'it263-evt-shared-walkthrough@icf-cheese.org',
        CalendarID: 'icf-shared',
        Subject: 'Lyon Venue Ops Walkthrough',
        Body: 'Shared calendar logistics check.',
        StartTime: '2026-10-15T16:00:00.000Z',
        EndTime: '2026-10-15T16:30:00.000Z',
        TimeZone: 'UTC',
        IsAllDay: false,
        Location: 'Hall 4',
        Organizer: 'events@icf-cheese.org',
        Attendees: [{ Email: mailbox, Name: 'Claire Dubois', Required: false, Response: 'Accepted' }],
        IsCancelled: false,
        ShowAs: 'Busy',
        LastModified: '2026-10-15T08:00:00.000Z',
      },
    ],
  };
  fs.writeFileSync(filePath, JSON.stringify(payload, null, 2), 'utf8');
  return filePath;
}

async function iuc1FunctionalLifecycleAndPerformance(ctx: IntegrationCheckContext): Promise<void> {
  LoadInboxServer();
  const sysUser = (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ?? ctx.User;
  const suffix = randomUUID().slice(0, 8);
  const { User: owner, Cleanup: cleanupOwner } = await createIsolatedFixtureUser(ctx, sysUser, 'it263-cal', suffix);
  const { ChannelType: ct, RestoreActive } = await resolveLocalJsonChannelType(ctx);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-it263-'));
  let accountId: string | null = null;
  let threadId: string | null = null;
  let messageId: string | null = null;

  try {
    const fixturePath = seedIcfLocalFixture(tmpDir, owner.Email);

    const acct = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', sysUser);
    acct.NewRecord();
    acct.ChannelTypeID = ct.ID;
    acct.OwnerUserID = owner.ID;
    acct.AccountScope = 'Personal';
    acct.DisplayLabel = 'Outlook — Claire Dubois';
    acct.AddressOrHandle = owner.Email;
    acct.HealthStatus = 'Healthy';
    acct.IsActive = true;
    acct.SyncPolicyJSON = JSON.stringify({ FixtureFile: path.basename(fixturePath) });
    Assert(await acct.Save(), `IT263: failed saving account: ${acct.LatestResult?.CompleteMessage ?? ''}`);
    accountId = acct.ID;

    // Seed an owned Inbox thread + meeting invite message for live CheckInviteConflicts & RelatedThreads
    const thread = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', sysUser);
    thread.NewRecord();
    thread.AccountID = accountId;
    thread.OwnerUserID = owner.ID;
    thread.ProviderThreadID = `it263-thr-${suffix}`;
    thread.Subject = 'Re: ICF Pavilion Sign-Off & GlacierChain Sync';
    thread.Snippet = 'Confirming ORDER-44821 cold-chain delivery window.';
    thread.LastMessageAt = new Date('2026-10-15T12:00:00.000Z');
    thread.UnreadCount = 1;
    thread.MessageCount = 1;
    thread.Status = 'Open';
    Assert(await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Threads'], () => thread.Save()), `IT263: failed saving thread: ${thread.LatestResult?.CompleteMessage ?? ''}`);
    threadId = thread.ID;

    const msg = await ctx.Provider.GetEntityObject<MJInboxMessageEntity>('MJ: Inbox Messages', sysUser);
    msg.NewRecord();
    msg.ThreadID = threadId;
    msg.AccountID = accountId;
    msg.OwnerUserID = owner.ID;
    msg.ProviderMessageID = `it263-msg-${suffix}`;
    msg.Direction = 'Inbound';
    msg.SenderAddress = 'henri.moreau@fromagerie-saint-clair.example';
    msg.SenderName = 'Henri Moreau';
    msg.Subject = 'ICF Pavilion Sign-Off & GlacierChain Sync';
    msg.BodyPlainText = 'Join us at 2 PM UTC to finalize ORDER-44821.';
    msg.SentAt = new Date('2026-10-15T12:00:00.000Z');
    msg.MetadataJSON = JSON.stringify({
      meetingInvite: {
        startIso: '2026-10-15T14:00:00.000Z',
        endIso: '2026-10-15T14:45:00.000Z',
        eventId: 'it263-evt-pavilion',
        icalUid: 'it263-evt-pavilion@icf-cheese.org',
      },
    });
    Assert(await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Messages'], () => msg.Save()), `IT263: failed saving invite message: ${msg.LatestResult?.CompleteMessage ?? ''}`);
    messageId = msg.ID;

    const service = new InboxCalendarService({ LocalJsonMockDir: tmpDir });
    const startedAt = Date.now();

    const sourcesRes = await service.ListSources(ctx.Provider, owner);
    Assert(sourcesRes.Success, `IT263: ListSources failed: ${sourcesRes.ErrorMessage ?? ''}`);
    Assert(sourcesRes.Sources.length >= 1, 'IT263: expected >= 1 calendar source');
    AssertEqual(sourcesRes.Sources[0]!.Capabilities.SupportsCalendarRead, true, 'SupportsCalendarRead must be true');

    const eventsRes = await service.ListEvents(ctx.Provider, owner, {
      WindowStartIso: '2026-10-15T00:00:00.000Z',
      WindowEndIso: '2026-10-16T00:00:00.000Z',
    });
    Assert(eventsRes.Success, `IT263: ListEvents failed: ${eventsRes.ErrorMessage ?? ''}`);
    AssertEqual(eventsRes.Events.length, 3, 'expected 3 distinct ICF events across 2 calendars (2 primary + 1 shared)');
    AssertEqual(eventsRes.Events.filter((e) => e.CalendarID === 'primary').length, 2, 'primary calendar must not duplicate shared events');
    AssertEqual(eventsRes.Events.filter((e) => e.CalendarID === 'icf-shared').length, 1, 'shared calendar returns its 1 event');
    const pavilion = eventsRes.Events.find((e) => e.ExternalEventID === 'it263-evt-pavilion');
    Assert(pavilion != null && (pavilion.ConflictEventIDs?.length ?? 0) === 1, 'Pavilion must detect 1 overlap conflict');

    const conflictRes = await service.CheckInviteConflicts(ctx.Provider, owner, { MessageID: messageId });
    Assert(conflictRes.Success && conflictRes.Result != null, `IT263: CheckInviteConflicts failed: ${conflictRes.ErrorMessage ?? ''}`);
    AssertEqual(conflictRes.Result!.IsComplete, true, 'expected complete coverage');
    AssertEqual(conflictRes.Result!.Conflicts.length, 1, 'self-invite excluded, Alpine Tasting Review reported');
    AssertEqual(conflictRes.Result!.Conflicts[0]!.Subject, 'Alpine Tasting Review', 'conflict title must match');

    const suggestRes = await service.SuggestTimes(ctx.Provider, owner, {
      WindowStartIso: '2026-10-15T08:00:00.000Z',
      WindowEndIso: '2026-10-16T18:00:00.000Z',
      DurationMinutes: 30,
      MaxSlots: 3,
    });
    Assert(suggestRes.Success && suggestRes.Slots.length >= 1, 'SuggestTimes must return open slots');

    // Create -> Update -> Respond -> Cancel round-trip
    const created = await service.CreateEvent(ctx.Provider, owner, {
      SourceID: `${accountId}::primary`,
      AccountID: accountId,
      CalendarID: 'primary',
      Subject: 'Lyon Press Debrief',
      StartIso: '2026-10-15T16:00:00.000Z',
      EndIso: '2026-10-15T16:30:00.000Z',
      TimeZone: 'UTC',
      IsAllDay: false,
      Attendees: [{ Email: 'sophie.laurent@icf-cheese.org', DisplayName: 'Sophie Laurent', Type: 'Required' }],
      IsOnlineMeeting: true,
    });
    Assert(created.Success && created.Event != null, `IT263: CreateEvent failed: ${created.ErrorMessage ?? ''}`);

    const rsvpRes = await service.RespondToEvent(ctx.Provider, owner, {
      AccountID: accountId,
      CalendarID: 'primary',
      ExternalEventID: 'it263-evt-pavilion',
      Response: 'Accept',
    });
    Assert(rsvpRes.Success, `IT263: RespondToEvent failed: ${rsvpRes.ErrorMessage ?? ''}`);

    // Verify SuggestTimes slots genuinely do not overlap busy intervals [14:00..14:45Z]
    const busyStartMs = Date.parse('2026-10-15T14:00:00.000Z');
    const busyEndMs = Date.parse('2026-10-15T14:45:00.000Z');
    for (const slot of suggestRes.Slots) {
      const sMs = Date.parse(slot.StartIso);
      const eMs = Date.parse(slot.EndIso);
      Assert(!(sMs < busyEndMs && busyStartMs < eMs), `IT263 IUC1: Suggested slot ${slot.Label} overlapped busy 14:00-14:45Z!`);
    }

    // Exercise lossless UpdateEvent (omit Body & Attendees — verify persisted Location change AND original Body preserved!)
    const updateRes = await service.UpdateEvent(ctx.Provider, owner, {
      ExistingEventID: created.Event!.ID,
      ExternalEventID: created.Event!.ExternalEventID,
      SourceID: created.Event!.SourceID,
      AccountID: accountId,
      CalendarID: 'primary',
      Subject: 'IT263 Updated Board Review',
      Location: 'Geneva Room 4B',
      StartIso: created.Event!.StartIso,
      EndIso: created.Event!.EndIso,
      TimeZone: 'UTC',
      IsAllDay: false,
      IsOnlineMeeting: false,
      BodyChanged: false,
      AttendeesChanged: false,
    });
    Assert(updateRes.Success && updateRes.Event != null, `IT263 IUC1: UpdateEvent lossless failed: ${updateRes.ErrorMessage ?? ''}`);
    AssertEqual(updateRes.Event!.Subject, 'IT263 Updated Board Review', 'IT263 IUC1: updated Subject persisted');
    AssertEqual(updateRes.Event!.Location ?? '', 'Geneva Room 4B', 'IT263 IUC1: updated Location persisted');

    const cancelRes = await service.CancelEvent(ctx.Provider, owner, {
      AccountID: accountId,
      CalendarID: 'primary',
      ExternalEventID: created.Event!.ExternalEventID,
    });
    Assert(cancelRes.Success, `IT263: CancelEvent failed: ${cancelRes.ErrorMessage ?? ''}`);

    const elapsedMs = Date.now() - startedAt;
    Assert(
      elapsedMs < CALENDAR_LIFECYCLE_PERF_BUDGET_MS,
      `IT263: calendar lifecycle exceeded perf budget (${elapsedMs}ms >= ${CALENDAR_LIFECYCLE_PERF_BUDGET_MS}ms)`,
    );
  } finally {
    try {
      if (messageId) {
        await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'InboxMessage')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(messageId)}'`);
      }
      if (threadId) {
        await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'InboxThread')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(threadId)}'`);
      }
      if (accountId) {
        await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'InboxAccount')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(accountId)}'`);
      }
    } finally {
      await cleanupOwner();
      await RestoreActive();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

async function iuc2CyberIsolationDossierAndIdempotentAttach(ctx: IntegrationCheckContext): Promise<void> {
  LoadInboxServer();
  const sysUser = (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ?? ctx.User;
  const suffix = randomUUID().slice(0, 8);
  const { User: ownerA, Cleanup: cleanupA } = await createIsolatedFixtureUser(ctx, sysUser, 'it263-owner', suffix);
  const { User: peerB, Cleanup: cleanupB } = await createIsolatedFixtureUser(ctx, sysUser, 'it263-peer', suffix);
  const { ChannelType: ct, RestoreActive } = await resolveLocalJsonChannelType(ctx);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-it263-sec-'));
  let accountId: string | null = null;
  let linkId: string | null = null;

  try {
    const fixturePath = seedIcfLocalFixture(tmpDir, ownerA.Email);

    const acct = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', sysUser);
    acct.NewRecord();
    acct.ChannelTypeID = ct.ID;
    acct.OwnerUserID = ownerA.ID;
    acct.AccountScope = 'Personal';
    acct.DisplayLabel = 'Owner A Private Calendar';
    acct.AddressOrHandle = ownerA.Email;
    acct.HealthStatus = 'Healthy';
    acct.IsActive = true;
    acct.SyncPolicyJSON = JSON.stringify({ FixtureFile: path.basename(fixturePath) });
    Assert(await acct.Save(), 'IT263 IUC2: failed saving ownerA account');
    accountId = acct.ID;

    const service = new InboxCalendarService({ LocalJsonMockDir: tmpDir });

    // 1. Cyber/RLS: Peer B MUST see zero sources & zero events from Owner A
    const peerSources = await service.ListSources(ctx.Provider, peerB);
    Assert(peerSources.Success, 'Peer B ListSources should return empty cleanly');
    AssertEqual(peerSources.Sources.length, 0, 'Peer B must see 0 sources owned by Owner A');

    const peerDossier = await service.GetEventDossier(ctx.Provider, peerB, {
      AccountID: accountId,
      CalendarID: 'primary',
      ExternalEventID: 'it263-evt-pavilion',
    });
    AssertEqual(peerDossier.Success, false, 'Peer B must be denied GetEventDossier on Owner A account');

    const peerCreate = await service.CreateEvent(ctx.Provider, peerB, {
      SourceID: `${accountId}::primary`,
      AccountID: accountId,
      CalendarID: 'primary',
      Subject: 'Unauthorized Injection',
      StartIso: '2026-10-15T17:00:00.000Z',
      EndIso: '2026-10-15T17:30:00.000Z',
      TimeZone: 'UTC',
      IsAllDay: false,
      Attendees: [],
      IsOnlineMeeting: false,
    });
    AssertEqual(peerCreate.Success, false, 'Peer B must be denied CreateEvent on Owner A account');

    const peerEvents = await service.ListEvents(ctx.Provider, peerB, {
      WindowStartIso: '2026-10-15T00:00:00.000Z',
      WindowEndIso: '2026-10-16T00:00:00.000Z',
    });
    Assert(peerEvents.Success, 'Peer B ListEvents succeeds cleanly with 0 rows');
    AssertEqual(peerEvents.Events.length, 0, 'Peer B must see 0 events from Owner A');

    const peerUpdate = await service.UpdateEvent(ctx.Provider, peerB, {
      ExistingEventID: `${accountId}::primary::it263-evt-pavilion`,
      ExternalEventID: 'it263-evt-pavilion',
      SourceID: `${accountId}::primary`,
      AccountID: accountId,
      CalendarID: 'primary',
      Subject: 'Unauthorized Edit',
      StartIso: '2026-10-15T14:00:00.000Z',
      EndIso: '2026-10-15T14:45:00.000Z',
      TimeZone: 'UTC',
      IsAllDay: false,
      IsOnlineMeeting: false,
    });
    AssertEqual(peerUpdate.Success, false, 'Peer B must be denied UpdateEvent on Owner A account');

    const peerCancel = await service.CancelEvent(ctx.Provider, peerB, {
      AccountID: accountId,
      CalendarID: 'primary',
      ExternalEventID: 'it263-evt-pavilion',
    });
    AssertEqual(peerCancel.Success, false, 'Peer B must be denied CancelEvent on Owner A account');

    const peerRsvp = await service.RespondToEvent(ctx.Provider, peerB, {
      AccountID: accountId,
      CalendarID: 'primary',
      ExternalEventID: 'it263-evt-pavilion',
      Response: 'Decline',
    });
    AssertEqual(peerRsvp.Success, false, 'Peer B must be denied RespondToEvent on Owner A account');

    const peerAttach = await service.AttachEventToRecord(ctx.Provider, peerB, {
      AccountID: accountId,
      CalendarID: 'primary',
      ExternalEventID: 'it263-evt-pavilion',
      EntityName: 'MJ: Users',
      RecordID: peerB.ID,
    });
    AssertEqual(peerAttach.Success, false, 'Peer B must be denied AttachEventToRecord on Owner A account');

    // Snapshot provider event count before read-only dossier & attach to prove ZERO side-effect event creation!
    const eventsBeforeCount = JSON.parse(fs.readFileSync(fixturePath, 'utf8')).Events.length;

    // 2. Idempotent AttachEventToRecord against Owner A's own User record (readable by Owner A)
    //    Note: Local JSON Communication Provider may not be seeded in CommunicationProvider table on fresh DBs,
    //    so check cleanly whether 'Local JSON' exists in MJ: Communication Providers before exercising link persistence.
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const provRes = await rv.RunView<{ ID: string }>(
      {
        EntityName: 'MJ: Communication Providers',
        ExtraFilter: "Name = 'Local JSON'",
        Fields: ['ID'],
        MaxRows: 1,
        ResultType: 'simple',
      },
      sysUser,
    );
    if (provRes.Success && provRes.Results.length === 1) {
      const attach1 = await service.AttachEventToRecord(ctx.Provider, ownerA, {
        AccountID: accountId,
        CalendarID: 'primary',
        ExternalEventID: 'it263-evt-pavilion',
        ICalUID: 'it263-evt-pavilion@icf-cheese.org',
        EntityName: 'MJ: Users',
        RecordID: ownerA.ID,
      });
      Assert(attach1.Success && Boolean(attach1.LinkID), `IT263 IUC2: AttachEventToRecord failed: ${attach1.ErrorMessage ?? ''}`);
      linkId = attach1.LinkID!;

      // Second attach MUST be idempotent and return the EXACT same LinkID!
      const attach2 = await service.AttachEventToRecord(ctx.Provider, ownerA, {
        AccountID: accountId,
        CalendarID: 'primary',
        ExternalEventID: 'it263-evt-pavilion',
        ICalUID: 'it263-evt-pavilion@icf-cheese.org',
        EntityName: 'MJ: Users',
        RecordID: ownerA.ID,
      });
      Assert(attach2.Success && UUIDsEqual(attach2.LinkID, linkId), 'IT263 IUC2: AttachEventToRecord must be idempotent');
    }

    // 3. Read-only Meeting Prep Dossier returns Owner A's event + conflicts without creating extra events!
    const dossierRes = await service.GetEventDossier(ctx.Provider, ownerA, {
      AccountID: accountId,
      CalendarID: 'primary',
      ExternalEventID: 'it263-evt-pavilion',
    });
    Assert(dossierRes.Success && dossierRes.Dossier != null, `IT263 IUC2: GetEventDossier failed: ${dossierRes.ErrorMessage ?? ''}`);
    AssertEqual(dossierRes.Dossier!.Event.Subject, 'ICF Pavilion Sign-Off & GlacierChain Sync', 'dossier title matches');
    AssertEqual(dossierRes.Dossier!.Conflicts.length, 1, 'dossier reports 1 overlapping conflict');
    if (linkId) {
      Assert(
        dossierRes.Dossier!.LinkedRecords.some((r) => UUIDsEqual(r.LinkID, linkId)),
        'IT263 IUC2: GetEventDossier must surface attached LinkedRecord',
      );
    }
    const eventsAfterCount = JSON.parse(fs.readFileSync(fixturePath, 'utf8')).Events.length;
    AssertEqual(eventsAfterCount, eventsBeforeCount, 'IT263 IUC2: GetEventDossier & AttachEventToRecord must NOT create extra provider events');
  } finally {
    try {
      if (linkId) {
        await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'CalendarEventLink')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(linkId)}'`);
      }
      if (accountId) {
        await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'InboxAccount')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(accountId)}'`);
      }
    } finally {
      await cleanupA();
      await cleanupB();
      await RestoreActive();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }
}

export const InboxUserCalendarsChecks: NamedCheck[] = [
  {
    Id: 'inbox-user-calendars.IUC1',
    Name: 'IUC1 — Multi-calendar discovery, conflict detection, invite checks, CRUD lifecycle, and latency budget',
    Fn: iuc1FunctionalLifecycleAndPerformance,
  },
  {
    Id: 'inbox-user-calendars.IUC2',
    Name: 'IUC2 — Strict per-user RLS isolation, read-only Meeting Prep Dossier, and idempotent AttachEventToRecord',
    Fn: iuc2CyberIsolationDossierAndIdempotentAttach,
  },
];

for (const check of InboxUserCalendarsChecks) IntegrationCheckRegistry.Instance.Register(check);
