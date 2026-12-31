import { ShouldSkipNonBlockingCalendarEvent } from '../scheduling/live-scheduling-adapters.js';
import { ResolveIndependentSchedulingProvider } from '../scheduling/scheduling-lock.js';
import { describe, it, expect, vi } from 'vitest';
import { RunActionParams } from '@memberjunction/actions-base';
import { UserInfo, type IMetadataProvider } from '@memberjunction/core';
import {
  AcquireSchedulingResourceLockInTx,
  AvailabilityProjectionService,
  BookingTransactionService,
  BuildSortedSchedulingLockKeys,
  FindMutualMeetingTimesAction,
  FindUnifiedAvailabilityAction,
  GenerateBookingOtpCode,
  GetMaxOtpAttempts,
  InboxGetUnifiedAvailabilityServerOperation,
  IncrementOtpHashAttempts,
  RescheduleOrCancelBookingAction,
  ScheduleCalendarInviteAction,
  SignSchedulingCapabilityToken,
  VerifyBookingOtpCode,
  VerifySchedulingCapabilityToken,
  type CalendarDispatchEventRequest,
  type ICalendarDispatchAdapter,
  type LiveCalendarFreeBusyFetcher,
} from '../scheduling/index.js';

function makeUser(id: string, name: string, type: 'User' | 'Owner' = 'User'): UserInfo {
  const u = new UserInfo();
  u.ID = id;
  u.Name = name;
  u.Email = `${name.toLowerCase().replace(/\s+/g, '.')}@cheese-fed.org`;
  u.Type = type;
  return u;
}

describe('Scheduling Locks & Signed Capability Tokens (Cyber + Concurrency)', () => {
  it('sorts lock keys deterministically in ascending UUID order to prevent multi-host deadlocks', () => {
    const keys = BuildSortedSchedulingLockKeys(
      ['BBBBBBBB-BBBB-BBBB-BBBB-BBBBBBBBBBBB', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa'],
      'cccccccc-cccc-cccc-cccc-cccccccccccc',
    );
    expect(keys).toEqual([
      'mj:sched:event:cccccccc-cccc-cccc-cccc-cccccccccccc',
      'mj:sched:host:aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
      'mj:sched:host:bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    ]);
  });

  it('issues sp_getapplock on SQL Server and pg_advisory_xact_lock on PostgreSQL', async () => {
    const sqlCalls: string[] = [];
    const user = makeUser('11111111-1111-1111-1111-111111111111', 'Claire');

    const ssProvider = {
      PlatformKey: 'sqlserver',
      ExecuteSQL: vi.fn(async (sql: string) => {
        sqlCalls.push(sql);
        return [{ LockResult: 0 }];
      }),
    } as unknown as IMetadataProvider;
    await AcquireSchedulingResourceLockInTx('mj:sched:host:1111', user, ssProvider);
    expect(sqlCalls.some((s) => s.includes('sp_getapplock'))).toBe(true);

    const pgCalls: string[] = [];
    const pgProvider = {
      PlatformKey: 'postgresql',
      ExecuteSQL: vi.fn(async (sql: string) => {
        pgCalls.push(sql);
        return [];
      }),
    } as unknown as IMetadataProvider;
    await AcquireSchedulingResourceLockInTx('mj:sched:host:1111', user, pgProvider);
    expect(pgCalls.some((s) => s.includes('pg_advisory_xact_lock'))).toBe(true);
  });

  it('rejects tampered, wrong-purpose, expired, and revision-superseded HMAC tokens (tamper sweep)', () => {
    const secret = 'test-signing-secret-0123456789';
    const token = SignSchedulingCapabilityToken(
      {
        Purpose: 'reschedule',
        BookingID: '99999999-9999-9999-9999-999999999999',
        Revision: 1,
        TtlSeconds: 300,
        NowMs: 1_700_000_000_000,
      },
      secret,
    );

    const ok = VerifySchedulingCapabilityToken(token, {
      ExpectedPurpose: 'reschedule',
      ExpectedRevision: 1,
      NowMs: 1_700_000_100_000,
      Secret: secret,
    });
    expect(ok.Valid).toBe(true);

    // Tamper signature character
    const tampered = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A');
    expect(VerifySchedulingCapabilityToken(tampered, { ExpectedPurpose: 'reschedule', NowMs: 1_700_000_100_000, Secret: secret }).Valid).toBe(false);

    // Wrong purpose (cannot cancel using a reschedule-only token!)
    expect(VerifySchedulingCapabilityToken(token, { ExpectedPurpose: 'cancel', NowMs: 1_700_000_100_000, Secret: secret }).Valid).toBe(false);

    // Revision bumped (single-use invalidation!)
    expect(VerifySchedulingCapabilityToken(token, { ExpectedPurpose: 'reschedule', ExpectedRevision: 2, NowMs: 1_700_000_100_000, Secret: secret }).Valid).toBe(false);

    // Expired
    expect(VerifySchedulingCapabilityToken(token, { ExpectedPurpose: 'reschedule', NowMs: 1_700_001_000_000, Secret: secret }).Valid).toBe(false);
  });

  it('verifies 6-digit OTP via constant-time booking-bound HMAC and rejects wrong booking or code', () => {
    const otp = GenerateBookingOtpCode('bk-1', 'secret');
    expect(otp.Code).toMatch(/^\d{6}$/);
    expect(VerifyBookingOtpCode('bk-1', otp.Code, otp.Hash, 'secret')).toBe(true);
    expect(VerifyBookingOtpCode('bk-1', '000000', otp.Hash, 'secret')).toBe(false);
    expect(VerifyBookingOtpCode('bk-other', otp.Code, otp.Hash, 'secret')).toBe(false);
  });
});

describe('Governed AI Agent Actions — Strict Negative Authorization & Consent Enforcement', () => {
  it('refuses EVERY scheduling agent action when ContextUser is missing (never falls back to system user)', async () => {
    const actions = [
      new FindUnifiedAvailabilityAction(),
      new FindMutualMeetingTimesAction(),
      new ScheduleCalendarInviteAction(),
      new RescheduleOrCancelBookingAction(),
    ];
    for (const action of actions) {
      const params = new RunActionParams();
      params.Params = [];
      const res = await action.Run(params);
      expect(res.Success).toBe(false);
      expect(res.ResultCode).toBe('MISSING_CONTEXT_USER');
    }
  });

  it('blocks an AI Agent from peeking at an unconsented colleague calendar (CONSENT_REQUIRED)', async () => {
    const alice = makeUser('11111111-1111-1111-1111-111111111111', 'Alice');
    const bobID = '22222222-2222-2222-2222-222222222222';

    const mockProvider = {
      RunViews: vi.fn(async () => [
        { Success: true, Results: [] }, // Bob has NO accepted host pool member rows
        { Success: true, Results: [] },
      ]),
    } as unknown as IMetadataProvider;

    const action = new FindUnifiedAvailabilityAction();
    const params = new RunActionParams() as RunActionParams & { Provider?: IMetadataProvider };
    params.ContextUser = alice;
    params.Provider = mockProvider;
    params.Params = [
      { Name: 'StartDate', Type: 'Input', Value: '2027-01-14T14:00:00Z' },
      { Name: 'EndDate', Type: 'Input', Value: '2027-01-14T22:00:00Z' },
      { Name: 'TargetUserIDs', Type: 'Input', Value: JSON.stringify([bobID]) },
    ];

    const res = await action.Run(params);
    expect(res.Success).toBe(false);
    expect(res.ResultCode).toBe('CONSENT_REQUIRED');
    expect(res.Message).toContain('CONSENT_REQUIRED');
  });

  it('enforces AvailabilityScope=OwnerOnly & PublicOnly exclusion when querying a consented colleague', async () => {
    const alice = makeUser('11111111-1111-1111-1111-111111111111', 'Alice');
    const bobID = '22222222-2222-2222-2222-222222222222';

    const mockProvider = {
      RunViews: vi.fn(async (views: Array<{ EntityName: string }>) => {
        if (views[0]?.EntityName === 'MJ: Scheduling Host Pool Members') {
          return [
            { Success: true, Results: [{ HostPoolID: 'pool-1', UserID: bobID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 2 }] },
            { Success: true, Results: [{ HostPoolID: 'pool-1', UserID: alice.ID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 2 }] },
            { Success: true, Results: [{ ID: 'pool-1', OwnerUserID: bobID, PolicyRevision: 2, Status: 'Active' }] },
          ];
        }
        return [
          {
            Success: true,
            Results: [
              { ID: 'acct-work', OwnerUserID: bobID, AvailabilityScope: 'Both', HealthStatus: 'Healthy', IncludeInFreeBusy: true },
              { ID: 'acct-personal', OwnerUserID: bobID, AvailabilityScope: 'PublicOnly', HealthStatus: 'Healthy', IncludeInFreeBusy: true },
              { ID: 'acct-secret', OwnerUserID: bobID, AvailabilityScope: 'OwnerOnly', HealthStatus: 'Healthy', IncludeInFreeBusy: true },
            ],
          },
          {
            Success: true,
            Results: [
              { AvailabilityAccountID: 'acct-work', StartAt: new Date('2027-01-14T16:00:00Z'), EndAt: new Date('2027-01-14T17:00:00Z'), BusyStatus: 'Busy', AvailabilityScope: 'Both' },
              { AvailabilityAccountID: 'acct-personal', StartAt: new Date('2027-01-14T17:00:00Z'), EndAt: new Date('2027-01-14T18:00:00Z'), BusyStatus: 'OOO', AvailabilityScope: 'PublicOnly' },
              { AvailabilityAccountID: 'acct-secret', StartAt: new Date('2027-01-14T18:00:00Z'), EndAt: new Date('2027-01-14T19:00:00Z'), BusyStatus: 'Busy', AvailabilityScope: 'OwnerOnly' },
            ],
          },
          { Success: true, Results: [] },
          { Success: true, Results: [] },
        ];
      }),
    } as unknown as IMetadataProvider;

    const svc = new AvailabilityProjectionService(mockProvider);
    const out = await svc.QueryUnifiedAvailability({
      TargetUserIDs: [bobID],
      RangeStart: new Date('2027-01-14T15:00:00Z'),
      RangeEnd: new Date('2027-01-14T22:00:00Z'),
      DurationMinutes: 30,
      ContextUser: alice,
    });

    expect(out.Success).toBe(true);
    expect(out.Audience).toBe('Colleague');
    // ONLY acct-work ('Both') appears — PublicOnly and OwnerOnly are strictly hidden from Alice!
    expect(out.Blocks).toHaveLength(1);
    expect(out.Blocks[0]?.StartIso).toBe('2027-01-14T16:00:00.000Z');
    expect(out.Blocks[0]?.Scope).toBe('Both');
    expect(JSON.stringify(out)).not.toContain('acct-personal');
    expect(JSON.stringify(out)).not.toContain('acct-secret');
  });

  it('creates host-only calendar event WITHOUT attendees first, commits DB, then patches attendees — and skips attendee patch on synthetic mj-pending fallback (R2-M5)', async () => {
    const callOrder: string[] = [];
    const alice = makeUser('11111111-1111-1111-1111-111111111111', 'Alice');

    const adapter: ICalendarDispatchAdapter = {
      VerifyLiveFreeBusy: vi.fn(async () => {
        callOrder.push('verify-live');
        return { Free: true };
      }),
      CreateHostOnlyEvent: vi.fn(async (req: CalendarDispatchEventRequest) => {
        callOrder.push(`create-host-only:attendees=${req.Attendees.length}`);
        expect(req.Attendees).toHaveLength(0);
        return {
          ExternalEventID: 'real-evt-teams-1',
          ExternalEventCreated: true,
          ICalUID: 'real-evt-teams-1@outlook.com',
          ConferenceURL: null,
          ConferenceStatus: 'PendingRetry' as const,
        };
      }),
      PatchEventAttendees: vi.fn(async (p) => {
        callOrder.push(`patch-attendees:count=${p.Attendees.length}`);
      }),
      UpdateOrCancelEvent: vi.fn(async () => {}),
    };

    const fakeBooking: Record<string, unknown> = {
      ID: 'bk-new-1',
      Save: vi.fn(async () => {
        callOrder.push('db-commit');
        return true;
      }),
    };

    const mockProvider = {
      RunView: vi.fn(async () => ({ Success: true, Results: [] })),
      GetEntityObject: vi.fn(async () => fakeBooking),
      BeginTransaction: vi.fn(async () => {}),
      CommitTransaction: vi.fn(async () => {}),
      RollbackTransaction: vi.fn(async () => {}),
    } as unknown as IMetadataProvider;

    const svc = new BookingTransactionService(mockProvider, adapter);
    const res = await svc.DispatchDirectBooking(
      {
        Title: 'Board Intro',
        StartAtIso: '2027-01-14T16:30:00Z',
        DurationMinutes: 30,
        InviteeName: 'Devon Brooks',
        InviteeEmail: 'dbrooks@acme.example',
        LocationMode: 'Teams',
        Origin: 'AgentAction',
      },
      alice,
    );

    expect(res.Success).toBe(true);
    expect(res.ConferenceStatus).toBe('PendingRetry');
    expect(callOrder).toEqual([
      'verify-live',
      'create-host-only:attendees=0',
      'db-commit',
      'patch-attendees:count=1',
    ]);

    // R2-M5: When CreateHostOnlyEvent throws and falls back to synthetic mj-pending-*, booking still commits
    // with PendingRetry and NEVER calls PatchEventAttendees with the synthetic event ID.
    const fallbackOrder: string[] = [];
    const failingAdapter: ICalendarDispatchAdapter = {
      VerifyLiveFreeBusy: vi.fn(async () => {
        fallbackOrder.push('verify-live');
        return { Free: true };
      }),
      CreateHostOnlyEvent: vi.fn(async (req: CalendarDispatchEventRequest) => {
        fallbackOrder.push(`create-host-only:attendees=${req.Attendees.length}`);
        throw new Error('Transient Teams API outage');
      }),
      PatchEventAttendees: vi.fn(async (p) => {
        fallbackOrder.push(`patch-attendees:count=${p.Attendees.length}`);
      }),
      UpdateOrCancelEvent: vi.fn(async () => {}),
    };
    const svcFallback = new BookingTransactionService(mockProvider, failingAdapter);
    const fallbackRes = await svcFallback.DispatchDirectBooking(
      {
        Title: 'Board Intro Outage',
        StartAtIso: '2027-01-15T16:30:00Z',
        DurationMinutes: 30,
        InviteeName: 'Devon Brooks',
        InviteeEmail: 'dbrooks@acme.example',
        LocationMode: 'Teams',
        Origin: 'AgentAction',
      },
      alice,
    );
    expect(fallbackRes.Success).toBe(true);
    expect(fallbackRes.ConferenceStatus).toBe('PendingRetry');
    expect(failingAdapter.PatchEventAttendees).not.toHaveBeenCalled();
  });
});

describe('scheduling-lock async provider isolation regression', () => {
  it('awaits async CreateIndependentInstance() so RunView receives a live provider, not a Promise', async () => {
    const isolated = { RunViews: () => Promise.resolve([]) } as unknown as import('@memberjunction/core').IMetadataProvider;
    const shared = {
      CreateIndependentInstance: async () => isolated,
    } as unknown as import('@memberjunction/core').IMetadataProvider;
    const resolved = await ResolveIndependentSchedulingProvider(shared);
    expect(resolved).toBe(isolated);
    expect(typeof (resolved as unknown as { RunViews?: unknown }).RunViews).toBe('function');
  });
});

describe('Opus 5.6 H3 & H4 security regressions', () => {
  it('H3: locks out persisted OTP hash after 5 failed verification attempts', () => {
    const otp = GenerateBookingOtpCode('bk-lockout', 'secret');
    let hash = otp.Hash;
    for (let i = 1; i < GetMaxOtpAttempts(); i++) {
      const next = IncrementOtpHashAttempts(hash);
      expect(next.LockedOut).toBe(false);
      hash = next.NextHash;
      expect(VerifyBookingOtpCode('bk-lockout', otp.Code, hash, 'secret')).toBe(true);
    }
    const finalInc = IncrementOtpHashAttempts(hash);
    expect(finalInc.LockedOut).toBe(true);
    expect(VerifyBookingOtpCode('bk-lockout', otp.Code, finalInc.NextHash, 'secret')).toBe(false);
  });

  it('H4: refuses colleague availability when caller does NOT own or co-member the consented host pool', async () => {
    const provider = {
      RunViews: vi.fn(async (views: Array<{ EntityName: string; ExtraFilter?: string }>) =>
        views.map((v) => {
          if (v.EntityName === 'MJ: Scheduling Host Pool Members') {
            if (v.ExtraFilter?.includes('user-outsider')) {
              return { Success: true, Results: [] }; // Outsider is NOT a member of pool-1
            }
            return { Success: true, Results: [{ HostPoolID: 'pool-1', UserID: 'user-claire', ConsentStatus: 'Accepted', ConsentedPolicyRevision: 2, Status: 'Active' }] };
          }
          if (v.EntityName === 'MJ: Scheduling Host Pools') {
            return { Success: true, Results: [{ ID: 'pool-1', OwnerUserID: 'user-claire', PolicyRevision: 2, Status: 'Active' }] };
          }
          return { Success: true, Results: [] };
        }),
      ),
    } as unknown as import('@memberjunction/core').IMetadataProvider;

    const svc = new AvailabilityProjectionService(provider);
    const outsider = { ID: 'user-outsider', Name: 'Outsider', Email: 'out@example.com', Type: 'User' } as import('@memberjunction/core').UserInfo;
    const allowed = await svc.HasActiveColleagueAvailabilityConsent('user-claire', outsider);
    expect(allowed).toBe(false);
  });
});


describe('Live Scheduling Adapters — R4-1 Non-Blocking Event Filter', () => {
  it('skips Graph showAs=free and Google transparency=transparent events so holidays/birthdays never block bookings', () => {
    const acct = { BlockTentative: true, BlockWorkingElsewhere: true };
    expect(ShouldSkipNonBlockingCalendarEvent({ showAs: 'free' }, acct)).toBe(true);
    expect(ShouldSkipNonBlockingCalendarEvent({ transparency: 'transparent' }, acct)).toBe(true);
    expect(ShouldSkipNonBlockingCalendarEvent({ showAs: 'busy' }, acct)).toBe(false);
    expect(ShouldSkipNonBlockingCalendarEvent(undefined, acct)).toBe(false);
  });

  it('honors account BlockTentative and BlockWorkingElsewhere flags', () => {
    expect(ShouldSkipNonBlockingCalendarEvent({ showAs: 'tentative' }, { BlockTentative: false, BlockWorkingElsewhere: false })).toBe(true);
    expect(ShouldSkipNonBlockingCalendarEvent({ showAs: 'tentative' }, { BlockTentative: true, BlockWorkingElsewhere: false })).toBe(false);
    expect(ShouldSkipNonBlockingCalendarEvent({ showAs: 'workingElsewhere' }, { BlockTentative: true, BlockWorkingElsewhere: false })).toBe(true);
    expect(ShouldSkipNonBlockingCalendarEvent({ eventType: 'workingLocation' }, { BlockTentative: true, BlockWorkingElsewhere: false })).toBe(true);
    expect(ShouldSkipNonBlockingCalendarEvent({ showAs: 'workingElsewhere' }, { BlockTentative: true, BlockWorkingElsewhere: true })).toBe(false);
  });
});

describe('Connected Calendar Auto-Inclusion & Live Privacy-Stripped Free/Busy Fallback', () => {
  it('auto-includes connected M365/Google accounts from MJ: User Connected Accounts (ignoring Slack) and falls back to privacy-stripped live free/busy', async () => {
    const claire = makeUser('11111111-1111-1111-1111-111111111111', 'Claire Dubois');
    const ucaM365Id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const ucaSlackId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const m365TypeId = '48ab30ef-a276-4296-a6cb-2fde7dadfa85';
    const slackTypeId = '5bd74a9f-ae6b-4b41-91c6-ceb34763f983';

    const persistedAvailabilityAccounts: Array<Record<string, unknown>> = [];
    const persistedProjections: Array<Record<string, unknown>> = [];

    const mockProvider = {
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Calendar Availability Accounts') {
          return { Success: true, Results: persistedAvailabilityAccounts };
        }
        if (params.EntityName === 'MJ: User Connected Accounts') {
          return {
            Success: true,
            Results: [
              {
                ID: ucaM365Id,
                UserID: claire.ID,
                TypeID: m365TypeId,
                Type: 'Microsoft 365',
                ExternalEmail: 'claire.dubois@cheese-fed.org',
                DisplayName: 'Claire M365',
                Label: 'Work M365',
                Status: 'Connected',
              },
              {
                ID: ucaSlackId,
                UserID: claire.ID,
                TypeID: slackTypeId,
                Type: 'Slack',
                ExternalEmail: 'claire.dubois@cheese-fed.org',
                DisplayName: 'Cheese Slack',
                Label: 'Slack',
                Status: 'Connected',
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: User Connected Account Types') {
          return {
            Success: true,
            Results: [
              { ID: m365TypeId, Code: 'microsoft365', Name: 'Microsoft 365' },
              { ID: slackTypeId, Code: 'slack', Name: 'Slack' },
            ],
          };
        }
        if (params.EntityName === 'MJ: Calendar Availability Projections') {
          return { Success: true, Results: persistedProjections };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn(async (views: Array<{ EntityName: string }>) =>
        views.map((v) => {
          if (v.EntityName === 'MJ: Calendar Availability Accounts') {
            return { Success: true, Results: persistedAvailabilityAccounts };
          }
          if (v.EntityName === 'MJ: Calendar Availability Projections') {
            return { Success: true, Results: persistedProjections };
          }
          return { Success: true, Results: [] };
        }),
      ),
      GetEntityObject: vi.fn(async (entityName: string) => {
        if (entityName === 'MJ: Calendar Availability Accounts') {
          const rec: Record<string, unknown> = {
            ID: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
            LastSyncedAt: null,
            Load: vi.fn(async (id: string) => {
              const found = persistedAvailabilityAccounts.find((a) => a['ID'] === id);
              if (found) {
                Object.assign(rec, found);
                return true;
              }
              return false;
            }),
            Save: vi.fn(async () => {
              const idx = persistedAvailabilityAccounts.findIndex((a) => a['ID'] === rec['ID']);
              if (idx >= 0) {
                persistedAvailabilityAccounts[idx] = { ...rec };
              } else {
                persistedAvailabilityAccounts.push({ ...rec });
              }
              return true;
            }),
          };
          return rec;
        }
        if (entityName === 'MJ: Calendar Availability Projections') {
          const projRec: Record<string, unknown> = {
            ID: `proj-${persistedProjections.length + 1}`,
            Save: vi.fn(async () => {
              persistedProjections.push({ ...projRec });
              return true;
            }),
            Delete: vi.fn(async () => true),
          };
          return projRec;
        }
        return { Save: vi.fn(async () => true) };
      }),
    } as unknown as IMetadataProvider;

    const liveFetcher: LiveCalendarFreeBusyFetcher = vi.fn(async ({ Accounts }) => ({
      Success: true,
      IsComplete: true,
      Blocks: [
        {
          AccountID: Accounts[0]?.ID,
          StartAt: new Date('2027-01-14T16:00:00Z'),
          EndAt: new Date('2027-01-14T17:00:00Z'),
          Status: 'Busy',
          SourceKey: 'evt-confidential-board-1',
        },
      ],
    }));

    const svc = new AvailabilityProjectionService(mockProvider, liveFetcher);
    const ensured = await svc.EnsureConnectedCalendarAccountsForUser(claire.ID, claire, { PersistNewAccounts: true });
    expect(ensured).toHaveLength(1);
    expect(ensured[0]?.ProviderKey).toBe('MSGraph');
    expect(ensured[0]?.AccountIdentifier).toBe('claire.dubois@cheese-fed.org');
    expect(ensured[0]?.DisplayName).toBe('Work M365');
    expect(ensured[0]?.UserConnectedAccountID).toBe(ucaM365Id);

    const avail = await svc.QueryUnifiedAvailability({
      TargetUserIDs: [claire.ID],
      RangeStart: new Date('2027-01-14T14:00:00Z'),
      RangeEnd: new Date('2027-01-14T22:00:00Z'),
      DurationMinutes: 30,
      ContextUser: claire,
    });

    expect(avail.Success).toBe(true);
    expect(avail.Audience).toBe('Owner');
    expect(avail.HasUnverifiedSource).toBe(false);
    expect(avail.Blocks).toHaveLength(1);
    expect(avail.Blocks[0]?.StartIso).toBe('2027-01-14T16:00:00.000Z');
    expect(avail.Blocks[0]?.Status).toBe('Busy');
    expect(persistedProjections).toHaveLength(1);
    // Privacy invariant: SourceKey/titles are NEVER stored verbatim in projections
    expect(JSON.stringify(persistedProjections)).not.toContain('evt-confidential-board-1');
  });

  it('includes consented colleague connected Google calendar with strict Colleague privacy-stripping (zero titles/account IDs leaked)', async () => {
    const alice = makeUser('11111111-1111-1111-1111-111111111111', 'Alice');
    const bobId = '22222222-2222-2222-2222-222222222222';
    const ucaGoogleId = 'dddddddd-dddd-dddd-dddd-dddddddddddd';
    const googleTypeId = '152f51cd-b915-4f9a-8294-38b677a2bcbd';

    const mockProvider = {
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: User Connected Accounts') {
          return {
            Success: true,
            Results: [
              {
                ID: ucaGoogleId,
                UserID: bobId,
                TypeID: googleTypeId,
                Type: 'Google',
                ExternalEmail: 'bob.secret@gmail.com',
                DisplayName: 'Bob Private Gmail',
                Label: 'Bob Google',
                Status: 'Connected',
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: User Connected Account Types') {
          return { Success: true, Results: [{ ID: googleTypeId, Code: 'google', Name: 'Google' }] };
        }
        if (params.EntityName === 'MJ: Users') {
          return { Success: true, Results: [{ ID: bobId, Name: 'Bob', Email: 'bob@cheese-fed.org' }] };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn(async (views: Array<{ EntityName: string }>) => {
        if (views[0]?.EntityName === 'MJ: Scheduling Host Pool Members') {
          return [
            { Success: true, Results: [{ HostPoolID: 'pool-1', UserID: bobId, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 1 }] },
            { Success: true, Results: [{ HostPoolID: 'pool-1', UserID: alice.ID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 1 }] },
            { Success: true, Results: [{ ID: 'pool-1', OwnerUserID: alice.ID, PolicyRevision: 1, Status: 'Active' }] },
          ];
        }
        return [
          { Success: true, Results: [] },
          { Success: true, Results: [] },
          { Success: true, Results: [] },
          { Success: true, Results: [] },
        ];
      }),
    } as unknown as IMetadataProvider;

    const liveFetcher: LiveCalendarFreeBusyFetcher = vi.fn(async ({ Accounts }) => ({
      Success: true,
      IsComplete: true,
      Blocks: [
        {
          AccountID: Accounts[0]?.ID,
          StartAt: new Date('2027-01-14T18:00:00Z'),
          EndAt: new Date('2027-01-14T19:00:00Z'),
          Status: 'Tentative',
          SourceKey: 'google-confidential-medical-appt',
        },
      ],
    }));

    const svc = new AvailabilityProjectionService(mockProvider, liveFetcher);
    const out = await svc.QueryUnifiedAvailability({
      TargetUserIDs: [bobId],
      RangeStart: new Date('2027-01-14T15:00:00Z'),
      RangeEnd: new Date('2027-01-14T22:00:00Z'),
      DurationMinutes: 30,
      ContextUser: alice,
    });

    expect(out.Success).toBe(true);
    expect(out.Audience).toBe('Colleague');
    expect(out.Blocks).toHaveLength(1);
    expect(out.Blocks[0]).toEqual({
      UserID: bobId,
      StartIso: '2027-01-14T18:00:00.000Z',
      EndIso: '2027-01-14T19:00:00.000Z',
      Status: 'Tentative',
      Scope: 'Both',
    });
    const serialized = JSON.stringify(out);
    expect(serialized).not.toContain('google-confidential-medical-appt');
    expect(serialized).not.toContain('bob.secret@gmail.com');
    expect(serialized).not.toContain('Bob Private Gmail');
    expect(serialized).not.toContain(ucaGoogleId);
  });

  it('returns connected accounts from InboxGetUnifiedAvailabilityServerOperation and respects explicitly excluded accounts', async () => {
    const claire = makeUser('11111111-1111-1111-1111-111111111111', 'Claire Dubois');
    const ucaActiveId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const ucaPausedId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';

    const existingAccounts = [
      {
        ID: 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee',
        OwnerUserID: claire.ID,
        UserConnectedAccountID: ucaPausedId,
        InboxAccountID: null,
        ProviderKey: 'Google' as const,
        AccountIdentifier: 'claire.personal@gmail.com',
        CalendarID: 'primary',
        DisplayName: 'Personal Google (Paused)',
        IncludeInFreeBusy: false,
        AvailabilityScope: 'OwnerOnly' as const,
        ConflictCheckOnly: false,
        IsDefaultWriteTarget: false,
        BlockTentative: true,
        BlockWorkingElsewhere: false,
        HealthStatus: 'Healthy' as const,
        LastSyncedAt: new Date('2027-01-14T10:00:00Z'),
        Status: 'Paused' as const,
      },
    ];

    const mockProvider = {
      RunView: vi.fn(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Calendar Availability Accounts') {
          return { Success: true, Results: existingAccounts };
        }
        if (params.EntityName === 'MJ: User Connected Accounts') {
          return {
            Success: true,
            Results: [
              {
                ID: ucaActiveId,
                UserID: claire.ID,
                TypeID: 'type-m365',
                Type: 'Microsoft 365',
                ExternalEmail: 'claire@cheese-fed.org',
                DisplayName: 'Claire Work M365',
                Label: 'Claire Work M365',
                Status: 'Connected',
              },
              {
                ID: ucaPausedId,
                UserID: claire.ID,
                TypeID: 'type-google',
                Type: 'Google',
                ExternalEmail: 'claire.personal@gmail.com',
                DisplayName: 'Personal Google',
                Label: 'Personal Google',
                Status: 'Connected',
              },
            ],
          };
        }
        if (params.EntityName === 'MJ: User Connected Account Types') {
          return {
            Success: true,
            Results: [
              { ID: 'type-m365', Code: 'microsoft365', Name: 'Microsoft 365' },
              { ID: 'type-google', Code: 'google', Name: 'Google' },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn(async (views: Array<{ EntityName: string }>) =>
        views.map(() => ({ Success: true, Results: [] })),
      ),
    } as unknown as IMetadataProvider;

    const op = new InboxGetUnifiedAvailabilityServerOperation();
    const res = await (
      op as unknown as {
        InternalExecute: (
          input: Record<string, unknown>,
          provider: IMetadataProvider,
          user: UserInfo,
        ) => Promise<{
          Success: boolean;
          Accounts: Array<{ AccountIdentifier: string; ProviderKey: string }>;
        }>;
      }
    ).InternalExecute(
      { DateIso: '2027-01-14', TimeZone: 'America/Chicago', Perspective: 'Owner', DurationMinutes: 30 },
      mockProvider,
      claire,
    );

    expect(res.Success).toBe(true);
    // Active connected M365 account IS included; explicitly Paused Google account is NOT re-injected!
    expect(res.Accounts).toHaveLength(1);
    expect(res.Accounts[0]?.ProviderKey).toBe('MSGraph');
    expect(res.Accounts[0]?.AccountIdentifier).toBe('claire@cheese-fed.org');
  });

  it('never calls live free/busy fetcher during public /book/ ComputePublicEventSlotsFromProjection', async () => {
    const claire = makeUser('11111111-1111-1111-1111-111111111111', 'Claire Dubois');
    const liveFetcher = vi.fn(async () => ({ Success: true, IsComplete: true, Blocks: [] }));
    const mockProvider = {
      RunViews: vi.fn(async (views: Array<{ EntityName: string }>) => {
        if (views[0]?.EntityName === 'MJ: Scheduling Host Pools') {
          return [
            { Success: true, Results: [{ ID: 'pool-1', OwnerUserID: claire.ID, DistributionPolicy: 'Balanced', FairnessWindowDays: 30, PolicyRevision: 1, Status: 'Active' }] },
            { Success: true, Results: [{ HostPoolID: 'pool-1', UserID: claire.ID, ConsentStatus: 'Accepted', ConsentedPolicyRevision: 1, Weight: 1, Priority: 100, ColdStartBaselineCount: 0, Status: 'Active' }] },
          ];
        }
        return [
          { Success: true, Results: [] },
          { Success: true, Results: [] },
          { Success: true, Results: [] },
          { Success: true, Results: [] },
        ];
      }),
    } as unknown as IMetadataProvider;

    const svc = new AvailabilityProjectionService(mockProvider, liveFetcher);
    await svc.ComputePublicEventSlotsFromProjection({
      EventType: {
        HostPoolID: 'pool-1',
        DefaultScheduleID: null,
        HostMode: 'OneOnOne',
        DefaultDurationMinutes: 30,
        StartIncrementMinutes: 15,
        BufferBeforeMinutes: 0,
        BufferAfterMinutes: 0,
        MinimumNoticeMinutes: 0,
        MaxBookingsPerDay: null,
        MaxBookingsPerWeek: null,
        RollingHorizonDays: 30,
      } as unknown as import('@memberjunction/core-entities').MJSchedulingEventTypeEntity,
      RangeStart: new Date('2027-01-14T14:00:00Z'),
      RangeEnd: new Date('2027-01-14T22:00:00Z'),
      ContextUser: claire,
    });

    expect(liveFetcher).not.toHaveBeenCalled();
  });
});
