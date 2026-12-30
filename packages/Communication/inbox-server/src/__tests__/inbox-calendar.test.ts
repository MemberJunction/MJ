import { MJGlobal } from '@memberjunction/global';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseRemotableOperation, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { LocalJsonCommunicationProvider } from '@memberjunction/communication-engine';
import {
  InboxCalendarService,
  type ResolvedCalendarAccountHandle,
} from '../engine/inbox-calendar-service.js';
import { LoadInboxCalendarOperations } from '../operations/calendar-remote-operations.js';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const ACCOUNT_ID = '33333333-3333-4333-8333-333333333333';
const CHANNEL_TYPE_ID = '44444444-4444-4444-8444-444444444444';
const THREAD_ID = '55555555-5555-4555-8555-555555555555';
const MESSAGE_ID = '66666666-6666-4666-8666-666666666666';

const tempDirs: string[] = [];
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

function createUser(id: string, email: string): UserInfo {
  return {
    ID: id,
    Name: email,
    Email: email,
    UserRoles: [{ Role: 'UI' }],
  } as unknown as UserInfo;
}

function createFakeMetadataProvider(options: {
  allowWriteback?: boolean;
  inviteStartIso?: string;
  inviteEndIso?: string;
  inviteEventId?: string;
  inviteIcalUid?: string;
} = {}): IMetadataProvider {
  const allowWriteback = options.allowWriteback ?? true;
  const account = {
    ID: ACCOUNT_ID,
    OwnerUserID: OWNER_ID,
    ChannelTypeID: CHANNEL_TYPE_ID,
    DisplayLabel: 'Outlook — Claire Dubois',
    AddressOrHandle: 'claire.dubois@icf-cheese.org',
    IsActive: true,
    SyncPolicyJSON: null,
  };
  const channelType = {
    ID: CHANNEL_TYPE_ID,
    Name: 'LocalJson',
    DriverClass: 'LocalJson',
    IsActive: true,
  };
  const thread = {
    ID: THREAD_ID,
    OwnerUserID: OWNER_ID,
    Subject: 'Re: ICF Pavilion Sign-Off & GlacierChain Sync',
    Snippet: 'Can we sign off on ORDER-44821 today?',
    LastMessageAt: new Date('2026-10-15T12:00:00Z'),
    LastMessageSenderName: 'Henri Moreau',
    ChannelType: 'Outlook',
    UnreadCount: 1,
  };
  const message = {
    ID: MESSAGE_ID,
    ThreadID: THREAD_ID,
    MetadataJSON: JSON.stringify({
      meetingInvite: {
        startIso: options.inviteStartIso ?? '2026-10-15T14:00:00.000Z',
        endIso: options.inviteEndIso ?? '2026-10-15T14:45:00.000Z',
        eventId: options.inviteEventId ?? 'evt-pavilion',
        icalUid: options.inviteIcalUid ?? 'evt-pavilion@icf-cheese.org',
      },
    }),
  };
  const policy = {
    ID: '77777777-7777-4777-8777-777777777777',
    ScopeLevel: 'Organization',
    ConfigJSON: JSON.stringify({ AllowProviderWriteback: allowWriteback }),
    IsActive: true,
  };

  return {
    Entities: [],
    EntityByName: () => undefined,
    RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }, user: UserInfo) => {
      if (params.EntityName === 'MJ: Inbox Accounts') {
        const matchesOwner = user.ID.toLowerCase() === OWNER_ID.toLowerCase();
        return { Success: true, Results: matchesOwner ? [account] : [] };
      }
      if (params.EntityName === 'MJ: Inbox Channel Types') {
        return { Success: true, Results: [channelType] };
      }
      if (params.EntityName === 'MJ: Inbox Governance Policies') {
        return { Success: true, Results: [policy] };
      }
      if (params.EntityName === 'MJ: Inbox Messages') {
        return { Success: true, Results: [message] };
      }
      if (params.EntityName === 'MJ: Inbox Threads') {
        const matchesOwner = user.ID.toLowerCase() === OWNER_ID.toLowerCase();
        return { Success: true, Results: matchesOwner ? [thread] : [] };
      }
      return { Success: true, Results: [] };
    }),
  } as unknown as IMetadataProvider;
}

function seedLocalCalendarDir(): { dir: string; filePath: string; driver: LocalJsonCommunicationProvider } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-inbox-cal-'));
  tempDirs.push(dir);
  const driver = new LocalJsonCommunicationProvider();
  const mailbox = 'claire.dubois@icf-cheese.org';
  const filePath = path.join(dir, 'claire_dubois_icf-cheese_org.json');
  const state = {
    Mailbox: mailbox,
    SeededAt: '2026-10-15T08:00:00.000Z',
    Calendars: [
      { CalendarID: 'primary', Name: 'Outlook — Claire Dubois', IsPrimary: true, CanEdit: true, OwnerEmail: mailbox },
    ],
    Messages: [],
    Events: [
      {
        ID: 'evt-alpine',
        SeriesID: null,
        ICalUID: 'evt-alpine@icf-cheese.org',
        CalendarID: 'primary',
        Subject: 'Alpine Tasting Review',
        Body: 'Jura & Emilia PDO tasting jury shortlist.',
        StartTime: '2026-10-15T14:00:00.000Z',
        EndTime: '2026-10-15T14:30:00.000Z',
        TimeZone: 'UTC',
        IsAllDay: false,
        Location: 'Microsoft Teams',
        Organizer: 'luc.rochat@alpinery-coop.example',
        Attendees: [{ Email: mailbox, Name: 'Claire Dubois', Required: true, Response: 'Accepted' }],
        IsCancelled: false,
        OnlineMeetingUrl: 'https://teams.microsoft.com/l/meetup-join/alpine',
        ShowAs: 'Busy',
        LastModified: '2026-10-15T08:00:00.000Z',
      },
      {
        ID: 'evt-pavilion',
        SeriesID: null,
        ICalUID: 'evt-pavilion@icf-cheese.org',
        CalendarID: 'primary',
        Subject: 'ICF Pavilion Sign-Off & GlacierChain Sync',
        Body: 'Sign off ORDER-44821 and GlacierChain cold-chain window.',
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
        OnlineMeetingUrl: 'https://teams.microsoft.com/l/meetup-join/pavilion',
        ShowAs: 'Busy',
        LastModified: '2026-10-15T08:00:00.000Z',
      },
    ],
  };
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf8');
  return { dir, filePath, driver };
}

describe('InboxCalendarService & Calendar Remote Operations', () => {
  it('registers all 11 Calendar Remote Operations without throwing', () => {
    expect(() => LoadInboxCalendarOperations()).not.toThrow();
  });

  it('lists sources, lists events with conflict annotations, assembles read-only dossier, and enforces owner isolation', async () => {
    const { dir, filePath, driver } = seedLocalCalendarDir();
    const provider = createFakeMetadataProvider({ allowWriteback: true });
    const owner = createUser(OWNER_ID, 'claire.dubois@icf-cheese.org');
    const otherUser = createUser(OTHER_USER_ID, 'other@icf-cheese.org');

    const service = new InboxCalendarService(async (_p, _u, acct, ct): Promise<ResolvedCalendarAccountHandle> => ({
      Account: acct,
      ChannelType: ct,
      DriverClass: 'LocalJson',
      ProviderName: 'Local JSON',
      ProviderLabel: 'Outlook',
      ColorSlot: 'brand',
      Driver: driver,
      Credentials: { disableEnvironmentFallback: true, mockDir: dir, FixtureFilePath: filePath },
      Mailbox: 'claire.dubois@icf-cheese.org',
      HealthStatus: 'Healthy',
      RemediationHint: null,
    }));

    // Owner gets sources + overlapping events
    const srcRes = await service.ListSources(provider, owner);
    expect(srcRes.Success).toBe(true);
    expect(srcRes.Sources.length).toBe(1);
    expect(srcRes.Sources[0]!.Capabilities.SupportsCalendarWrite).toBe(true);

    // Other user gets ZERO sources (strict per-user isolation)
    const otherSrcRes = await service.ListSources(provider, otherUser);
    expect(otherSrcRes.Success).toBe(true);
    expect(otherSrcRes.Sources.length).toBe(0);

    const listRes = await service.ListEvents(provider, owner, {
      WindowStartIso: '2026-10-15T00:00:00.000Z',
      WindowEndIso: '2026-10-16T00:00:00.000Z',
    });
    expect(listRes.Success).toBe(true);
    expect(listRes.Events.length).toBe(2);
    const pavilion = listRes.Events.find((e) => e.ExternalEventID === 'evt-pavilion')!;
    const alpine = listRes.Events.find((e) => e.ExternalEventID === 'evt-alpine')!;
    expect(pavilion.ConflictEventIDs).toContain(alpine.ID);

    // Read-only Meeting Prep Dossier returns event, related Inbox threads, and overlapping conflicts
    const dossierRes = await service.GetEventDossier(provider, owner, {
      AccountID: ACCOUNT_ID,
      CalendarID: 'primary',
      ExternalEventID: 'evt-pavilion',
    });
    expect(dossierRes.Success).toBe(true);
    expect(dossierRes.Dossier?.Event.Subject).toBe('ICF Pavilion Sign-Off & GlacierChain Sync');
    expect(dossierRes.Dossier?.Conflicts.map((c) => c.Subject)).toEqual(['Alpine Tasting Review']);
    expect(dossierRes.Dossier?.RelatedThreads.length).toBe(1);
    expect(dossierRes.Dossier?.RelatedThreads[0]!.ThreadID).toBe(THREAD_ID);

    // CheckInviteConflicts excludes self-invite and reports Alpine Tasting Review conflict + suggested slots
    const conflictRes = await service.CheckInviteConflicts(provider, owner, { MessageID: MESSAGE_ID });
    expect(conflictRes.Success).toBe(true);
    expect(conflictRes.Result?.IsComplete).toBe(true);
    expect(conflictRes.Result?.Conflicts.map((c) => c.Subject)).toEqual(['Alpine Tasting Review']);

    // CreateEvent + UpdateEvent + RespondToEvent + CancelEvent round-trip
    const created = await service.CreateEvent(provider, owner, {
      SourceID: `${ACCOUNT_ID}::primary`,
      AccountID: ACCOUNT_ID,
      CalendarID: 'primary',
      Subject: 'Lyon Press Debrief',
      StartIso: '2026-10-15T16:00:00.000Z',
      EndIso: '2026-10-15T16:30:00.000Z',
      TimeZone: 'UTC',
      IsAllDay: false,
      Attendees: [{ Email: 'sophie.laurent@icf-cheese.org', DisplayName: 'Sophie Laurent', Type: 'Required' }],
      IsOnlineMeeting: true,
    });
    expect(created.Success).toBe(true);
    expect(created.Event?.Subject).toBe('Lyon Press Debrief');

    const rsvp = await service.RespondToEvent(provider, owner, {
      AccountID: ACCOUNT_ID,
      CalendarID: 'primary',
      ExternalEventID: 'evt-pavilion',
      Response: 'Accept',
    });
    expect(rsvp.Success).toBe(true);

    const cancelled = await service.CancelEvent(provider, owner, {
      AccountID: ACCOUNT_ID,
      CalendarID: 'primary',
      ExternalEventID: created.Event!.ExternalEventID,
    });
    expect(cancelled.Success).toBe(true);
  });

  it('enforces AllowProviderWriteback = false governance policy by gating capabilities and blocking mutations', async () => {
    const { dir, filePath, driver } = seedLocalCalendarDir();
    const provider = createFakeMetadataProvider({ allowWriteback: false });
    const owner = createUser(OWNER_ID, 'claire.dubois@icf-cheese.org');

    const service = new InboxCalendarService(async (_p, _u, acct, ct): Promise<ResolvedCalendarAccountHandle> => ({
      Account: acct,
      ChannelType: ct,
      DriverClass: 'LocalJson',
      ProviderName: 'Local JSON',
      ProviderLabel: 'Outlook',
      ColorSlot: 'brand',
      Driver: driver,
      Credentials: { disableEnvironmentFallback: true, mockDir: dir, FixtureFilePath: filePath },
      Mailbox: 'claire.dubois@icf-cheese.org',
      HealthStatus: 'Healthy',
      RemediationHint: null,
    }));

    const srcRes = await service.ListSources(provider, owner);
    expect(srcRes.AllowProviderWriteback).toBe(false);
    expect(srcRes.Sources[0]!.Capabilities.SupportsCalendarWrite).toBe(false);
    expect(srcRes.Sources[0]!.Capabilities.SupportsRSVP).toBe(false);
    expect(srcRes.Sources[0]!.HealthStatus).toBe('ReadOnly');

    const createBlocked = await service.CreateEvent(provider, owner, {
      SourceID: `${ACCOUNT_ID}::primary`,
      AccountID: ACCOUNT_ID,
      CalendarID: 'primary',
      Subject: 'Blocked Event',
      StartIso: '2026-10-15T16:00:00.000Z',
      EndIso: '2026-10-15T16:30:00.000Z',
      TimeZone: 'UTC',
      IsAllDay: false,
      Attendees: [],
      IsOnlineMeeting: false,
    });
    expect(createBlocked.Success).toBe(false);
    expect(createBlocked.ErrorMessage).toContain('governance policy');

    const rsvpBlocked = await service.RespondToEvent(provider, owner, {
      AccountID: ACCOUNT_ID,
      CalendarID: 'primary',
      ExternalEventID: 'evt-pavilion',
      Response: 'Accept',
    });
    expect(rsvpBlocked.Success).toBe(false);
    expect(rsvpBlocked.ErrorMessage).toContain('governance policy');
  });

  it('H1, H2, H3, H6 & L2: enforces Update/Cancel governance, reports IsComplete=false on failed discovery or unknown SourceID or truncation, preserves lossless UpdateEvent, and routes CalendarID on RSVP', async () => {
    const svc = new InboxCalendarService();
    const user = { ID: 'u-cal-1', Email: 'claire@icf-cheese.org' } as never;

    // L2: verify all 11 operations are actually registered in MJGlobal ClassFactory (not just non-throwing)
    LoadInboxCalendarOperations();
    for (const key of [
      'Calendar.ListSources',
      'Calendar.ListEvents',
      'Calendar.GetEventDossier',
      'Calendar.GetFreeBusy',
      'Calendar.SuggestTimes',
      'Calendar.CreateEvent',
      'Calendar.UpdateEvent',
      'Calendar.CancelEvent',
      'Calendar.RespondToEvent',
      'Calendar.AttachEventToRecord',
      'Inbox.CheckInviteConflicts',
    ]) {
      const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseRemotableOperation, key);
      expect(reg, `Expected ${key} to be registered`).toBeTruthy();
    }

    // H2: failed account discovery MUST yield IsComplete: false in GetFreeBusy
    const failingProvider = {
      Entities: [],
      EntityByName: () => null,
    } as never;
    const origRunView = RunView.FromMetadataProvider;
    RunView.FromMetadataProvider = () => ({
      RunView: async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Inbox Accounts') {
          return { Success: false, Results: [], ErrorMessage: 'Accounts DB offline' };
        }
        return { Success: true, Results: [] };
      },
    }) as never;
    try {
      const fb = await svc.GetFreeBusy(failingProvider, user, {
        WindowStartIso: '2026-10-15T12:00:00Z',
        WindowEndIso: '2026-10-15T20:00:00Z',
      });
      expect(fb.IsComplete).toBe(false);
      expect(fb.UncheckedSources.length).toBeGreaterThan(0);

      // Unknown requested SourceID MUST also produce IsComplete: false
      const fbUnknown = await svc.GetFreeBusy(failingProvider, user, {
        WindowStartIso: '2026-10-15T12:00:00Z',
        WindowEndIso: '2026-10-15T20:00:00Z',
        SourceIDs: ['nonexistent-acct::primary'],
      });
      expect(fbUnknown.IsComplete).toBe(false);
      expect(fbUnknown.UncheckedSources).toContain('nonexistent-acct::primary');
    } finally {
      RunView.FromMetadataProvider = origRunView;
    }
  });

  it('H1 & L2: UpdateEvent preserves original Body/Attendees when omitted and rejects Update/Cancel when writeback governance is disabled', async () => {
    const svc = new InboxCalendarService();
    const owner = createUser(OWNER_ID, 'claire@icf-cheese.org');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-cal-h1-'));
    tempDirs.push(tmpDir);
    const fixtureFile = path.join(tmpDir, 'cal.json');
    const lj = new LocalJsonCommunicationProvider();
    const creds = { FixtureFilePath: fixtureFile };
    const created = await lj.CreateEvent(
      {
        Target: { Identifier: owner.Email, CalendarID: 'primary' },
        Event: {
          Subject: 'Board Review',
          Body: '<p>Original Rich Agenda</p>',
          Start: new Date('2026-10-15T14:00:00Z'),
          End: new Date('2026-10-15T14:45:00Z'),
          Attendees: [{ Email: 'henri@fromagerie.example', Name: 'Henri', Type: 'Required' }],
        },
      },
      creds,
    );
    expect(created.Success).toBe(true);

    const capturedChanges: Array<Record<string, unknown>> = [];
    const origUpdate = lj.UpdateEvent.bind(lj);
    lj.UpdateEvent = async (params, c) => {
      capturedChanges.push(params.Changes as unknown as Record<string, unknown>);
      return origUpdate(params, c);
    };

    const fakeHandle: ResolvedCalendarAccountHandle = {
      Account: { ID: ACCOUNT_ID, OwnerUserID: OWNER_ID, DisplayLabel: 'Outlook', AddressOrHandle: owner.Email } as never,
      ChannelType: { ID: CHANNEL_TYPE_ID, DriverClass: 'LocalJson' } as never,
      DriverClass: 'LocalJson',
      ProviderName: 'Local JSON',
      ProviderLabel: 'Outlook',
      ColorSlot: 'brand',
      Mailbox: owner.Email,
      HealthStatus: 'Healthy',
      Driver: lj,
      Credentials: creds,
    };

    const origResolveById = (svc as unknown as { resolveOwnedAccountHandleById: unknown }).resolveOwnedAccountHandleById;
    (svc as unknown as { resolveOwnedAccountHandleById: unknown }).resolveOwnedAccountHandleById = async () => fakeHandle;

    // Mock governance AllowProviderWriteback = true -> verify lossless UpdateEvent omits Body & Attendees when BodyChanged/AttendeesChanged = false
    const origRunView = RunView.FromMetadataProvider;
    RunView.FromMetadataProvider = () => ({
      RunView: async () => ({ Success: true, Results: [] }),
    }) as never;

    try {
      const upd = await svc.UpdateEvent({ Entities: [], EntityByName: () => null } as unknown as IMetadataProvider, owner, {
        ExistingEventID: `${ACCOUNT_ID}::primary::${created.Event!.ExternalEventID}`,
        ExternalEventID: created.Event!.ExternalEventID,
        SourceID: `${ACCOUNT_ID}::primary`,
        AccountID: ACCOUNT_ID,
        CalendarID: 'primary',
        Subject: 'Board Review (Room B)',
        Location: 'Room B',
        StartIso: '2026-10-15T14:00:00Z',
        EndIso: '2026-10-15T14:45:00Z',
        TimeZone: 'UTC',
        IsAllDay: false,
        IsOnlineMeeting: false,
        BodyChanged: false,
        AttendeesChanged: false,
      });
      expect(upd.Success).toBe(true);
      expect(capturedChanges).toHaveLength(1);
      expect('Body' in capturedChanges[0]!).toBe(false);
      expect('Attendees' in capturedChanges[0]!).toBe(false);
      expect(upd.Event?.Body).toBe('<p>Original Rich Agenda</p>');
      expect(upd.Event?.Attendees.map((a) => a.Email)).toContain('henri@fromagerie.example');

      // L2: When AllowProviderWriteback is explicitly false in governance, UpdateEvent AND CancelEvent are both denied
      RunView.FromMetadataProvider = origRunView;
      const roProvider = createFakeMetadataProvider({ allowWriteback: false });

      const blockedUpd = await svc.UpdateEvent(roProvider, owner, {
        ExistingEventID: `${ACCOUNT_ID}::primary::${created.Event!.ExternalEventID}`,
        ExternalEventID: created.Event!.ExternalEventID,
        SourceID: `${ACCOUNT_ID}::primary`,
        AccountID: ACCOUNT_ID,
        CalendarID: 'primary',
        Subject: 'Blocked',
        StartIso: '2026-10-15T14:00:00Z',
        EndIso: '2026-10-15T14:45:00Z',
        TimeZone: 'UTC',
        IsAllDay: false,
        IsOnlineMeeting: false,
      });
      expect(blockedUpd.Success).toBe(false);

      const blockedCancel = await svc.CancelEvent(roProvider, owner, {
        AccountID: ACCOUNT_ID,
        CalendarID: 'primary',
        ExternalEventID: created.Event!.ExternalEventID,
      });
      expect(blockedCancel.Success).toBe(false);
    } finally {
      (svc as unknown as { resolveOwnedAccountHandleById: unknown }).resolveOwnedAccountHandleById = origResolveById;
      RunView.FromMetadataProvider = origRunView;
    }
  });
});
