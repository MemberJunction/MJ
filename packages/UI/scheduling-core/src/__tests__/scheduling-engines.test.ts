import { describe, it, expect, vi } from 'vitest';
import {
  AssessBookingRisk,
  BuildDstAnchor,
  BuildIcfBookingWidgetFixture,
  BuildIcfTeamSchedulerFixture,
  BuildNeutralBookingIcs,
  ComputeColdStartBaselineCount,
  ComputeEventSlots,
  ComputeHostFreeWindows,
  ComputeMutualMeetingSlots,
  DetectDstAnchorDrift,
  FormatHostLocalDate,
  IsHostConsentValid,
  ProjectBusyBlocksForAudience,
  ResolveLocalWallTimeToUtcMs,
  SelectRoundRobinHost,
  type SchedulingHostAvailabilityInput,
  type SchedulingWorkingSchedule,
} from '../index.js';
import { BookingWidgetController, TeamSchedulerController } from '../dom/index.js';

const weekdaySchedule: SchedulingWorkingSchedule = {
  TimeZone: 'America/Chicago',
  WeeklyWindows: [
    { DayOfWeek: 1, StartTime: '09:00', EndTime: '17:00' },
    { DayOfWeek: 2, StartTime: '09:00', EndTime: '17:00' },
    { DayOfWeek: 3, StartTime: '09:00', EndTime: '17:00' },
    { DayOfWeek: 4, StartTime: '09:00', EndTime: '17:00' },
    { DayOfWeek: 5, StartTime: '09:00', EndTime: '17:00' },
  ],
  MaxBookingsPerDay: 4,
};

function makeHost(overrides: Partial<SchedulingHostAvailabilityInput> = {}): SchedulingHostAvailabilityInput {
  return {
    UserID: '11111111-1111-1111-1111-111111111111',
    DisplayName: 'Claire Donovan',
    ConsentStatus: 'Accepted',
    ConsentedPolicyRevision: 2,
    RequiredPolicyRevision: 2,
    Weight: 1,
    Priority: 10,
    RecentConfirmedCount: 0,
    ColdStartBaselineCount: 0,
    Schedule: weekdaySchedule,
    BusyBlocks: [],
    ExistingBookings: [],
    ...overrides,
  };
}

describe('DST & Timezone Engine', () => {
  it('handles US spring-forward nonexistent gap (2027-03-14 02:30 America/Chicago shifts forward to 03:00 CDT)', () => {
    const resolved = ResolveLocalWallTimeToUtcMs('2027-03-14', '02:30', 'America/Chicago', 'earlier');
    // 2027-03-14 03:00 CDT is 08:00 UTC
    expect(new Date(resolved).toISOString()).toBe('2027-03-14T08:00:00.000Z');
  });

  it('handles US fall-back ambiguous hour (2027-11-07 01:30 America/Chicago earlier vs later)', () => {
    const earlier = ResolveLocalWallTimeToUtcMs('2027-11-07', '01:30', 'America/Chicago', 'earlier');
    const later = ResolveLocalWallTimeToUtcMs('2027-11-07', '01:30', 'America/Chicago', 'later');
    // CDT (UTC-5) = 06:30Z, CST (UTC-6) = 07:30Z
    expect(new Date(earlier).toISOString()).toBe('2027-11-07T06:30:00.000Z');
    expect(new Date(later).toISOString()).toBe('2027-11-07T07:30:00.000Z');
    expect(later - earlier).toBe(60 * 60_000);
  });

  it('builds DST-safe anchor and detects offset drift cleanly', () => {
    const startMs = Date.parse('2027-01-14T16:30:00Z');
    const endMs = Date.parse('2027-01-14T17:00:00Z');
    const anchor = BuildDstAnchor(startMs, endMs, 'America/Chicago');
    expect(anchor.LocalStart).toBe('2027-01-14T10:30:00');
    expect(anchor.BookingOffsetMinutes).toBe(-360);
    expect(anchor.HostLocalDate).toBe('2027-01-14');
    expect(DetectDstAnchorDrift(anchor).HasDrifted).toBe(false);

    const drifted = DetectDstAnchorDrift({ ...anchor, BookingOffsetMinutes: -300 });
    expect(drifted.HasDrifted).toBe(true);
    expect(drifted.DriftMinutes).toBe(-60);
  });

  it('computes HostLocalDate accurately across midnight boundaries', () => {
    // 2027-01-15T03:00:00Z is 2027-01-14 21:00 CST in America/Chicago
    expect(FormatHostLocalDate(Date.parse('2027-01-15T03:00:00Z'), 'America/Chicago')).toBe('2027-01-14');
  });
});

describe('Privacy Projection, Buffers, Consent & Round-Robin Engine', () => {
  it('strips OwnerTitle & AccountID for Colleague/Public and collapses Unverified to Busy', () => {
    const blocks = [
      {
        StartMs: 1000,
        EndMs: 2000,
        Status: 'Busy' as const,
        Scope: 'Both' as const,
        AccountID: 'acct-board',
        OwnerTitle: 'Secret Board M&A Vote',
      },
      {
        StartMs: 2000,
        EndMs: 3000,
        Status: 'OOO' as const,
        Scope: 'PublicOnly' as const,
        AccountID: 'acct-personal',
        OwnerTitle: 'Personal Therapy',
      },
      {
        StartMs: 3000,
        EndMs: 4000,
        Status: 'Unverified' as const,
        Scope: 'Both' as const,
        AccountID: 'acct-expired',
        OwnerTitle: 'Expired External M365',
      },
      {
        StartMs: 4000,
        EndMs: 5000,
        Status: 'Busy' as const,
        Scope: 'OwnerOnly' as const,
        AccountID: 'acct-private',
        OwnerTitle: 'Private Journal',
      },
    ];

    const colleague = ProjectBusyBlocksForAudience(blocks, 'Colleague');
    expect(colleague).toHaveLength(2);
    expect(colleague.every((b) => b.OwnerTitle === undefined && b.AccountID === undefined)).toBe(true);
    expect(colleague[1]?.Status).toBe('Busy');

    const pub = ProjectBusyBlocksForAudience(blocks, 'Public');
    expect(pub).toHaveLength(3); // Both + PublicOnly, excluding OwnerOnly
    expect(pub.every((b) => b.Status === 'Busy' && b.OwnerTitle === undefined)).toBe(true);
  });

  it('applies conflict-only buffers WITHOUT clipping working-hours 9:00 AM start (Opus 5.6 catch)', () => {
    const host = makeHost({
      BusyBlocks: [
        {
          StartMs: Date.parse('2027-01-14T16:00:00Z'), // 10:00 AM CST
          EndMs: Date.parse('2027-01-14T17:00:00Z'),   // 11:00 AM CST
          Status: 'Busy',
          Scope: 'Both',
        },
      ],
    });
    const slots = ComputeEventSlots({
      HostMode: 'OneOnOne',
      DistributionPolicy: 'Balanced',
      Hosts: [host],
      RangeStartMs: Date.parse('2027-01-14T14:00:00Z'),
      RangeEndMs: Date.parse('2027-01-14T23:00:00Z'),
      DurationMinutes: 30,
      StartIncrementMinutes: 15,
      BufferBeforeMinutes: 15,
      BufferAfterMinutes: 15,
      MinimumNoticeMinutes: 0,
      NowMs: Date.parse('2027-01-14T12:00:00Z'),
      Audience: 'Public',
    });

    // 9:00 AM CST (15:00Z) MUST remain bookable despite 15m BufferBefore!
    expect(slots.some((s) => s.StartIso === '2027-01-14T15:00:00.000Z')).toBe(true);
    // 9:30 AM CST (15:30Z - 16:00Z) touches 10:00 AM busy with 15m post-buffer -> blocked!
    expect(slots.some((s) => s.StartIso === '2027-01-14T15:30:00.000Z')).toBe(false);
    // 11:00 AM CST (17:00Z) touches 11:00 AM busy end with 15m pre-buffer -> blocked!
    expect(slots.some((s) => s.StartIso === '2027-01-14T17:00:00.000Z')).toBe(false);
    // 11:15 AM CST (17:15Z) is clear after 15m buffer -> bookable!
    expect(slots.some((s) => s.StartIso === '2027-01-14T17:15:00.000Z')).toBe(true);
  });

  it('enforces explicit per-host consent + policy revision lock on Collective and OneOnOne pools', () => {
    const consented = makeHost({ UserID: 'u-1', ConsentStatus: 'Accepted', ConsentedPolicyRevision: 3, RequiredPolicyRevision: 3 });
    const staleConsent = makeHost({ UserID: 'u-2', ConsentStatus: 'Accepted', ConsentedPolicyRevision: 2, RequiredPolicyRevision: 3 });
    const pending = makeHost({ UserID: 'u-3', ConsentStatus: 'Pending', ConsentedPolicyRevision: null, RequiredPolicyRevision: 3 });

    expect(IsHostConsentValid(consented)).toBe(true);
    expect(IsHostConsentValid(staleConsent)).toBe(false);
    expect(IsHostConsentValid(pending)).toBe(false);

    // Collective pool with 1 unconsented host returns ZERO slots (fail closed)
    const collectiveSlots = ComputeEventSlots({
      HostMode: 'Collective',
      DistributionPolicy: 'Balanced',
      Hosts: [consented, staleConsent],
      RangeStartMs: Date.parse('2027-01-14T14:00:00Z'),
      RangeEndMs: Date.parse('2027-01-14T23:00:00Z'),
      DurationMinutes: 30,
      StartIncrementMinutes: 30,
      BufferBeforeMinutes: 0,
      BufferAfterMinutes: 0,
      MinimumNoticeMinutes: 0,
      NowMs: Date.parse('2027-01-14T12:00:00Z'),
      Audience: 'Public',
    });
    expect(collectiveSlots).toHaveLength(0);
  });

  it('excludes own booking on reschedule so 10:00-10:30 can slide to 10:15-10:45 cleanly', () => {
    const host = makeHost({
      ExistingBookings: [
        {
          BookingID: 'bk-self',
          StartMs: Date.parse('2027-01-14T16:00:00Z'),
          EndMs: Date.parse('2027-01-14T16:30:00Z'),
          ProtectedStartMs: Date.parse('2027-01-14T16:00:00Z'),
          ProtectedEndMs: Date.parse('2027-01-14T16:30:00Z'),
          HostLocalDate: '2027-01-14',
          ExternalEventID: 'ext-123',
        },
      ],
    });
    const withoutExclude = ComputeHostFreeWindows(host, {
      RangeStartMs: Date.parse('2027-01-14T15:00:00Z'),
      RangeEndMs: Date.parse('2027-01-14T18:00:00Z'),
      Audience: 'Public',
      BufferBeforeMinutes: 0,
      BufferAfterMinutes: 0,
    });
    expect(withoutExclude.some((w) => w.StartMs <= Date.parse('2027-01-14T16:15:00Z') && w.EndMs >= Date.parse('2027-01-14T16:45:00Z'))).toBe(false);

    const withExclude = ComputeHostFreeWindows(host, {
      RangeStartMs: Date.parse('2027-01-14T15:00:00Z'),
      RangeEndMs: Date.parse('2027-01-14T18:00:00Z'),
      Audience: 'Public',
      BufferBeforeMinutes: 0,
      BufferAfterMinutes: 0,
      ExcludeBookingID: 'bk-self',
    });
    expect(withExclude.some((w) => w.StartMs <= Date.parse('2027-01-14T16:15:00Z') && w.EndMs >= Date.parse('2027-01-14T16:45:00Z'))).toBe(true);
  });

  it('balances Round-Robin with weighted fairness & cold-start pool-average seeding', () => {
    expect(ComputeColdStartBaselineCount([10, 14, 12])).toBe(12);
    const repA = makeHost({ UserID: 'a', Weight: 2, RecentConfirmedCount: 8, ColdStartBaselineCount: 0 }); // load 4
    const repB = makeHost({ UserID: 'b', Weight: 1, RecentConfirmedCount: 5, ColdStartBaselineCount: 0 }); // load 5
    const repNew = makeHost({ UserID: 'c', Weight: 1, RecentConfirmedCount: 0, ColdStartBaselineCount: 6 }); // seeded at pool avg -> load 6
    const picked = SelectRoundRobinHost([repA, repB, repNew], 'Weighted');
    expect(picked?.UserID).toBe('a');
  });

  it('computes mutual meeting windows across multiple internal hosts and notes external attendee', () => {
    const h1 = makeHost({ UserID: 'u1' });
    const h2 = makeHost({
      UserID: 'u2',
      BusyBlocks: [
        { StartMs: Date.parse('2027-01-14T15:00:00Z'), EndMs: Date.parse('2027-01-14T16:00:00Z'), Status: 'Busy', Scope: 'Both' },
      ],
    });
    const ext = makeHost({ UserID: 'ext1', IsExternal: true });
    const mutual = ComputeMutualMeetingSlots({
      Hosts: [h1, h2, ext],
      RangeStartMs: Date.parse('2027-01-14T15:00:00Z'),
      RangeEndMs: Date.parse('2027-01-14T18:00:00Z'),
      DurationMinutes: 30,
      StartIncrementMinutes: 30,
      BufferBeforeMinutes: 0,
      BufferAfterMinutes: 0,
      NowMs: Date.parse('2027-01-14T12:00:00Z'),
    });
    expect(mutual.length).toBeGreaterThan(0);
    expect(mutual[0]?.StartIso).toBe('2027-01-14T16:00:00.000Z');
    expect(mutual[0]?.Note).toContain('External attendee unverified');
  });
});

describe('Risk-Based Verification & Neutral ICS Engine', () => {
  it('classifies low risk as instant host-only + ICS, elevated risk as OTP hold, and AlwaysVerify as High', () => {
    const low = AssessBookingRisk({
      VerificationPolicy: 'RiskBased',
      InviteeEmail: 'dbrooks@vermontcreamery.example',
      AdditionalGuestCount: 0,
      RecentRequestsFromIp: 1,
      TurnstileVerified: true,
    });
    expect(low.RiskLevel).toBe('Low');
    expect(low.RequiresOtp).toBe(false);
    expect(low.DispatchMode).toBe('HostOnlyPlusIcsEmail');

    const elev = AssessBookingRisk({
      VerificationPolicy: 'RiskBased',
      InviteeEmail: 'anon@mailinator.com',
      AdditionalGuestCount: 1,
      RecentRequestsFromIp: 5,
      TurnstileVerified: true,
    });
    expect(elev.RiskLevel).toBe('Elevated');
    expect(elev.RequiresOtp).toBe(true);

    const exec = AssessBookingRisk({
      VerificationPolicy: 'AlwaysVerify',
      InviteeEmail: 'ceo@acme.example',
      AdditionalGuestCount: 0,
      RecentRequestsFromIp: 0,
      TurnstileVerified: true,
    });
    expect(exec.RiskLevel).toBe('High');
    expect(exec.RequiresOtp).toBe(true);
  });

  it('generates RFC 5545 neutral ICS without leaking visitor-supplied text into SUMMARY', () => {
    const ics = BuildNeutralBookingIcs({
      ICalUID: 'mj-booking-123@memberjunction.org',
      EventTypeName: 'Partnership Discovery Call',
      HostDisplayName: 'Claire Donovan',
      StartAtIso: '2027-01-14T16:30:00Z',
      EndAtIso: '2027-01-14T17:00:00Z',
      LocationOrConferenceUrl: 'https://teams.microsoft.com/l/meetup/demo',
      ManageUrl: 'https://book.cheese-fed.org/booking/v1/manage/tok',
    });
    expect(ics).toContain('BEGIN:VCALENDAR');
    expect(ics).toContain('SUMMARY:Partnership Discovery Call with Claire Donovan');
    expect(ics).toContain('UID:mj-booking-123@memberjunction.org');
  });
});

describe('L1 Vanilla DOM Controllers', () => {
  it('mounts TeamSchedulerController and strips Owner titles in Colleague view', () => {
    const host = document.createElement('div');
    const model = BuildIcfTeamSchedulerFixture();
    const onPersp = vi.fn();
    const ctrl = new TeamSchedulerController(host, model, { OnPerspectiveChange: onPersp });

    expect(host.textContent).toContain('Board Gov.');
    expect(host.textContent).toContain('Dental');

    const colBtn = host.querySelector('[data-testid="sched-perspective-colleague"]') as HTMLButtonElement;
    colBtn.click();
    expect(onPersp).toHaveBeenCalledWith('Colleague');

    ctrl.Update({ ...model, Perspective: 'Colleague' });
    expect(host.textContent).not.toContain('Board Gov.');
    expect(host.textContent).not.toContain('Dental');
    expect(host.textContent).toContain('Sanitized BusyOnly');
    ctrl.Destroy();
  });

  it('mounts BookingWidgetController and emits confirmation callback cleanly', () => {
    const host = document.createElement('div');
    const model = BuildIcfBookingWidgetFixture('OneOnOne');
    const onConfirm = vi.fn();
    const ctrl = new BookingWidgetController(host, model, { OnConfirmBooking: onConfirm }, { ShowShowcaseToolbar: true });

    expect(host.textContent).toContain('/book/claire/30min');
    expect(host.textContent).toContain('Stored Busy Projection');
    const btn = host.querySelector('[data-testid="booking-confirm-btn"]') as HTMLButtonElement;
    btn.click();
    expect(onConfirm).toHaveBeenCalledTimes(1);
    ctrl.Destroy();
  });
});

describe('Opus 5.6 C5 Performance Regression & H7 Horizon/Weekly Caps', () => {
  it('computes 60-day multi-host (5 hosts) slots well under 250ms (cached Intl.DateTimeFormat + O(1) DST math)', () => {
    const startMs = Date.parse('2027-01-11T00:00:00.000Z');
    const endMs = startMs + 60 * 24 * 60 * 60 * 1000;
    const hosts = Array.from({ length: 5 }, (_, idx) => ({
      UserID: `host-${idx}`,
      DisplayName: `Host ${idx}`,
      ConsentStatus: 'Accepted' as const,
      ConsentedPolicyRevision: 1,
      RequiredPolicyRevision: 1,
      Weight: 1,
      Priority: idx + 1,
      RecentConfirmedCount: idx,
      ColdStartBaselineCount: 0,
      Schedule: {
        TimeZone: idx % 2 === 0 ? 'America/Chicago' : 'America/New_York',
        WeeklyWindows: [
          { DayOfWeek: 1, StartTime: '09:00', EndTime: '17:00' },
          { DayOfWeek: 2, StartTime: '09:00', EndTime: '17:00' },
          { DayOfWeek: 3, StartTime: '09:00', EndTime: '17:00' },
          { DayOfWeek: 4, StartTime: '09:00', EndTime: '17:00' },
          { DayOfWeek: 5, StartTime: '09:00', EndTime: '17:00' },
        ],
      },
      BusyBlocks: [],
      ExistingBookings: [],
    }));
    const t0 = performance.now();
    const slots = ComputeEventSlots({
      HostMode: 'RoundRobin',
      DistributionPolicy: 'Balanced',
      Hosts: hosts,
      RangeStartMs: startMs,
      RangeEndMs: endMs,
      NowMs: startMs,
      DurationMinutes: 30,
      StartIncrementMinutes: 30,
      BufferBeforeMinutes: 15,
      BufferAfterMinutes: 15,
      MinimumNoticeMinutes: 0,
      Audience: 'Public',
    });
    const elapsedMs = performance.now() - t0;
    expect(slots.length).toBeGreaterThan(250); // No 200-slot truncation!
    expect(elapsedMs).toBeLessThan(250); // Down from 4100ms!
  });

  it('enforces RollingHorizonDays and MaxBookingsPerWeek strictly', () => {
    const startMs = Date.parse('2027-01-11T00:00:00.000Z');
    const host = {
      UserID: 'host-cap',
      DisplayName: 'Cap Host',
      ConsentStatus: 'Accepted' as const,
      ConsentedPolicyRevision: 1,
      RequiredPolicyRevision: 1,
      Weight: 1,
      Priority: 1,
      RecentConfirmedCount: 1,
      ColdStartBaselineCount: 0,
      Schedule: {
        TimeZone: 'America/Chicago',
        WeeklyWindows: [{ DayOfWeek: 1, StartTime: '09:00', EndTime: '17:00' }],
        MaxBookingsPerWeek: 1,
      },
      BusyBlocks: [],
      ExistingBookings: [
        {
          BookingID: 'existing-1',
          StartMs: Date.parse('2027-01-11T15:00:00.000Z'),
          EndMs: Date.parse('2027-01-11T15:30:00.000Z'),
          ProtectedStartMs: Date.parse('2027-01-11T15:00:00.000Z'),
          ProtectedEndMs: Date.parse('2027-01-11T15:30:00.000Z'),
          HostLocalDate: '2027-01-11',
        },
      ],
    };
    const slots = ComputeEventSlots({
      HostMode: 'OneOnOne',
      DistributionPolicy: 'Balanced',
      Hosts: [host],
      RangeStartMs: startMs,
      RangeEndMs: startMs + 30 * 24 * 60 * 60 * 1000,
      NowMs: startMs,
      DurationMinutes: 30,
      StartIncrementMinutes: 30,
      BufferBeforeMinutes: 0,
      BufferAfterMinutes: 0,
      MinimumNoticeMinutes: 0,
      RollingHorizonDays: 5,
      Audience: 'Public',
    });
    expect(slots).toHaveLength(0); // Week 1 capped by MaxBookingsPerWeek=1, Week 2 blocked by RollingHorizonDays=5
  });
});
