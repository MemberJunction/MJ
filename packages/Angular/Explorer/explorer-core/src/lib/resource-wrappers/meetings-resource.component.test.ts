import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { MeetingInfo } from '@memberjunction/graphql-dataprovider';
import { ResourceData } from '@memberjunction/core-entities';

const mockGetMeeting = vi.fn();
const mockMyMeetings = vi.fn().mockResolvedValue([]);
const mockCreateInstantMeeting = vi.fn();
const mockStartMeeting = vi.fn();
const mockCreateMeetingGuestInvite = vi.fn();
const mockResolveGuestMeetingPreview = vi.fn();
const mockUpdateQueryParams = vi.fn();
const mockMarkForCheck = vi.fn();
const mockDetectChanges = vi.fn();
const mockOpenEntityRecord = vi.fn();

const mockEntityByName = vi.fn();
const mockRunView = vi.fn().mockResolvedValue({ Success: true, Results: [] });
const mockGetEntityObject = vi.fn();
const mockLoadMeetAgentCatalog = vi.fn().mockResolvedValue({ CoAgentID: null, Targets: [] });

const mockResolveCanPick = vi.fn().mockResolvedValue(false);
const mockLoadRealtimeModels = vi.fn().mockResolvedValue([]);

vi.mock('@memberjunction/ng-mj-livekit-room', () => ({
  LoadMeetAgentCatalog: (...args: [object]) => mockLoadMeetAgentCatalog(...args),
  // The real pure helpers live in the Angular package (whose decorators this file mocks away); same contracts here.
  MeetVoiceAvatarId: (voice: { AvatarID?: string | null } | null | undefined) => voice?.AvatarID?.trim() || null,
  ShowMeetModelPicker: (canPick: boolean, models: readonly object[], allow: boolean | null | undefined) =>
    models.length > 0 && (canPick || models.length > 1) && allow !== false,
}));

vi.mock('./meet-model-voice-access', () => ({
  ResolveCanPickRealtimeModel: (...args: [object]) => mockResolveCanPick(...args),
  LoadMeetRealtimeModels: (...args: [object]) => mockLoadRealtimeModels(...args),
}));

vi.mock('@angular/core', () => ({
  Component: () => (target: Function) => target,
  Input: () => () => undefined,
  OnInit: class {},
  inject: vi.fn((token: { name?: string }) => {
    if (token?.name === 'NavigationService') {
      return { OpenEntityRecord: mockOpenEntityRecord };
    }
    return { markForCheck: mockMarkForCheck, detectChanges: mockDetectChanges };
  }),
  ChangeDetectorRef: class ChangeDetectorRef {},
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return {
    ...actual,
    Metadata: class {
      EntityByName(name: string) {
        return mockEntityByName(name);
      }
      EntityByID(id: string) {
        return id === 'biz-ent-id' ? { ID: 'biz-ent-id', Name: 'MJ_BizApps_Tasks: Meetings' } : undefined;
      }
    },
    RunView: {
      FromMetadataProvider: () => ({ RunView: mockRunView }),
    },
  };
});

vi.mock('@memberjunction/global', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/global')>();
  return {
    ...actual,
    RegisterClass: () => (target: Function) => target,
  };
});

vi.mock('@memberjunction/ng-shared', () => ({
  BaseResourceComponent: class {
    public Data: ResourceData | null = null;
    public ProviderToUse = {
      CurrentUser: { ID: 'USER-HOST' },
      Entities: [{ ID: 'biz-ent-id', Name: 'MJ_BizApps_Tasks: Meetings', FirstPrimaryKey: { Name: 'ID' } }],
      EntityByName: (name: string) => mockEntityByName(name),
      GetEntityObject: mockGetEntityObject,
    };
    protected navigationService = { OpenEntityRecord: mockOpenEntityRecord };
    protected NotifyLoadComplete(): void {}
    protected GetQueryParams(): Record<string, string> { return {}; }
    protected UpdateQueryParams(params: Record<string, string | null>): void { mockUpdateQueryParams(params); }
    public ngOnInit(): void {}
    public ngOnDestroy(): void {}
  },
  NavigationService: class NavigationService {},
}));

vi.mock('@memberjunction/graphql-dataprovider', () => {
  return {
    GraphQLDataProvider: {
      Instance: {},
    },
    GraphQLMeetingClient: class {
      MyMeetings = mockMyMeetings;
      GetMeeting = mockGetMeeting;
      CreateInstantMeeting = mockCreateInstantMeeting;
      StartMeeting = mockStartMeeting;
      CreateMeetingGuestInvite = mockCreateMeetingGuestInvite;
      ResolveGuestMeetingPreview = mockResolveGuestMeetingPreview;
    },
  };
});

import { LoadMeetingsResource, MeetingsResource } from './meetings-resource.component';
import {
  BIZAPPS_MEETINGS_ENTITY_NAME,
  BuildBizAppsUpcomingMeetingsFilter,
  LoadBizAppsUpcomingMeetings,
  MergeAndDeduplicateMeetHomeMeetings,
  SaveCoreMeetingToBizApps,
} from './meet-home-bizapps-merge';

describe('MeetingsResource', () => {
  let resource: MeetingsResource;

  const sampleMeeting: MeetingInfo = {
    ID: 'mtg-100',
    Title: 'Architecture Review',
    Description: 'Review telephony and rooms schema',
    RoomName: 'mj-mtg-sample-123',
    HostUserID: 'user-host',
    HostUserName: 'Jordan Host',
    ScheduledStartAt: '2026-10-04T10:00:00.000Z',
    ScheduledEndAt: '2026-10-04T11:00:00.000Z',
    Status: 'Scheduled',
    AllowPhoneDialIn: true,
    DialInCode: '123456',
    DialInPhoneNumber: '+15551234567',
    RecordingPolicy: 'Allowed',
    ChatPolicy: 'Everyone',
    Participants: [],
    CreatedAt: '2026-10-04T00:00:00.000Z',
    UpdatedAt: '2026-10-04T00:00:00.000Z',
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resource = new MeetingsResource();
  });

  it('starts in list phase and notifies load completion on init', async () => {
    const notifySpy = vi.spyOn(resource as unknown as { NotifyLoadComplete: () => void }, 'NotifyLoadComplete');
    expect(resource.Phase).toBe('list');
    expect(resource.ActiveMeeting).toBeNull();
    expect(resource.LiveRoomName).toBe('');

    resource.ngOnInit();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(notifySpy).toHaveBeenCalled();
    expect(resource.Phase).toBe('list');
  });

  it('resolves deep-link meeting and transitions to lobby phase', async () => {
    const notifySpy = vi.spyOn(resource as unknown as { NotifyLoadComplete: () => void }, 'NotifyLoadComplete');
    mockGetMeeting.mockResolvedValueOnce(sampleMeeting);
    resource.Data = new ResourceData({
      Configuration: { MeetingID: 'mtg-100' },
    });

    resource.ngOnInit();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(mockGetMeeting).toHaveBeenCalledWith('mtg-100');
    expect(resource.ActiveMeeting).toEqual(sampleMeeting);
    expect(resource.Phase).toBe('lobby');
    expect(notifySpy).toHaveBeenCalled();
  });

  it('handles schedule requested from list', () => {
    resource.OnScheduleRequested();
    expect(resource.Phase).toBe('schedule');
    expect(resource.EditingMeeting).toBeNull();
  });

  it('handles edit requested from list', () => {
    resource.OnEditMeetingRequested(sampleMeeting);
    expect(resource.Phase).toBe('schedule');
    expect(resource.EditingMeeting).toEqual(sampleMeeting);
  });

  it('handles meeting saved from schedule form', () => {
    resource.Phase = 'schedule';
    resource.EditingMeeting = sampleMeeting;

    resource.OnMeetingSaved(sampleMeeting);

    expect(resource.Phase).toBe('lobby');
    expect(resource.ActiveMeeting).toEqual(sampleMeeting);
    expect(resource.EditingMeeting).toBeNull();
  });

  it('handles schedule cancelled', () => {
    resource.Phase = 'schedule';
    resource.EditingMeeting = sampleMeeting;

    resource.OnScheduleCancelled();

    expect(resource.Phase).toBe('list');
    expect(resource.EditingMeeting).toBeNull();
  });

  it('handles join requested from list into lobby', () => {
    resource.OnJoinMeetingFromList(sampleMeeting);

    expect(resource.Phase).toBe('lobby');
    expect(resource.ActiveMeeting).toEqual(sampleMeeting);
  });

  it('transitions from lobby into live call when join is confirmed', async () => {
    mockStartMeeting.mockResolvedValueOnce({ Success: true, Meeting: { ...sampleMeeting, Status: 'Live' } });
    resource.ActiveMeeting = sampleMeeting;
    resource.Phase = 'lobby';

    await resource.OnJoinConfirmed({ startWithAudio: false, startWithVideo: true });

    expect(resource.Phase).toBe('live');
    expect(resource.StartWithMic).toBe(false);
    expect(resource.StartWithCam).toBe(true);
    expect(resource.LiveRoomName).toBe('mj-mtg-sample-123');
  });

  describe('starting the meeting on join (#7091)', () => {
    const attendeeMeeting: MeetingInfo = { ...sampleMeeting, HostUserID: 'someone-else' };

    it("starts a scheduled meeting when its host joins, so its agents join and it goes Live", async () => {
      const live = { ...sampleMeeting, Status: 'Live' as const };
      mockStartMeeting.mockResolvedValueOnce({ Success: true, Meeting: live });
      resource.ActiveMeeting = sampleMeeting;
      resource.Phase = 'lobby';

      await resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: false });

      expect(mockStartMeeting).toHaveBeenCalledWith('mtg-100');
      expect(resource.ActiveMeeting).toEqual(live);
      expect(resource.Phase).toBe('live');
      expect(resource.IsHostOrCoHost).toBe(true);
    });

    it('starts it when a co-host joins', async () => {
      mockStartMeeting.mockResolvedValueOnce({ Success: true });
      resource.ActiveMeeting = {
        ...attendeeMeeting,
        Participants: [{ ID: 'p1', MeetingID: 'mtg-100', UserID: 'user-host', Role: 'CoHost', InviteStatus: 'Accepted' }],
      };

      await resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: false });

      expect(mockStartMeeting).toHaveBeenCalledWith('mtg-100');
      expect(resource.Phase).toBe('live');
    });

    it('re-renders once the start settles, since the GraphQL reply does not trigger change detection', async () => {
      let settle: (r: { Success: boolean }) => void = () => undefined;
      mockStartMeeting.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
      resource.ActiveMeeting = sampleMeeting;
      resource.Phase = 'lobby';

      const joining = resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: false });
      expect(resource.Starting).toBe(true);
      mockMarkForCheck.mockClear();
      settle({ Success: true });
      await joining;

      expect(resource.Phase).toBe('live');
      expect(mockMarkForCheck).toHaveBeenCalled();
    });

    it('stays in the lobby with the reason when the start fails', async () => {
      mockStartMeeting.mockResolvedValueOnce({ Success: false, ErrorMessage: 'LiveKitTokenService is not configured.' });
      resource.ActiveMeeting = sampleMeeting;
      resource.Phase = 'lobby';

      await resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: false });

      expect(resource.Phase).toBe('lobby');
      expect(resource.LiveRoomName).toBe('');
      expect(resource.StartError).toBe('LiveKitTokenService is not configured.');
    });

    it('does not start the meeting for an attendee, who just joins', async () => {
      resource.ActiveMeeting = attendeeMeeting;

      await resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: false });

      expect(mockStartMeeting).not.toHaveBeenCalled();
      expect(resource.IsHostOrCoHost).toBe(false);
      expect(resource.Phase).toBe('live');
    });

    it('does not start a meeting that is already Live', async () => {
      resource.ActiveMeeting = { ...sampleMeeting, Status: 'Live' };

      await resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: false });

      expect(mockStartMeeting).not.toHaveBeenCalled();
      expect(resource.Phase).toBe('live');
    });
  });

  it('returns to list when lobby is cancelled', () => {
    resource.ActiveMeeting = sampleMeeting;
    resource.Phase = 'lobby';

    resource.OnLobbyCancelled();

    expect(resource.Phase).toBe('list');
    expect(resource.ActiveMeeting).toBeNull();
  });

  it('returns to list and resets room name when disconnected from live call', () => {
    resource.ActiveMeeting = sampleMeeting;
    resource.LiveRoomName = 'mj-mtg-sample-123';
    resource.Phase = 'live';

    resource.OnLiveRoomLeft();

    expect(resource.Phase).toBe('list');
    expect(resource.ActiveMeeting).toBeNull();
    expect(resource.LiveRoomName).toBe('');
  });

  it("shows why 'End meeting for everyone' failed once the user is back on the list (#7091)", () => {
    resource.ActiveMeeting = sampleMeeting;
    resource.Phase = 'live';

    resource.OnLiveRoomError({ Kind: 'end-meeting', Message: "Couldn't end the meeting: Unauthorized." });
    resource.OnLiveRoomLeft();

    expect(resource.Phase).toBe('list');
    expect(resource.EndError).toBe("Couldn't end the meeting: Unauthorized.");
  });

  it('ignores room errors that are not about ending the meeting', () => {
    resource.OnLiveRoomError({ Kind: 'device', Message: 'No camera.' });
    expect(resource.EndError).toBeNull();
  });

  it('computes display name and icon based on active meeting state', async () => {
    const dummyData = new ResourceData({});

    expect(await resource.GetResourceDisplayName(dummyData)).toBe('Meet Home');
    expect(await resource.GetResourceIconClass(dummyData)).toBe('fa-solid fa-video');

    resource.ActiveMeeting = sampleMeeting;
    expect(await resource.GetResourceDisplayName(dummyData)).toBe('Architecture Review');
  });

  it('distinguishes primary host, unbanned co-host, and regular attendees', () => {
    const baseMeeting: MeetingInfo = {
      ...sampleMeeting,
      HostUserID: 'other-host',
      AccessPolicy: 'Open',
      WaitingRoomEnabled: false,
      HasPasscode: false,
      ScreenSharePolicy: 'Everyone',
      LockState: 'Unlocked',
      Participants: [
        { ID: 'p-co', MeetingID: sampleMeeting.ID, UserID: 'cohost-1', Role: 'CoHost', InviteStatus: 'Accepted', CanShareScreen: true },
        { ID: 'p-ban', MeetingID: sampleMeeting.ID, UserID: 'banned-co', Role: 'CoHost', InviteStatus: 'Accepted', CanShareScreen: true, BannedAt: '2026-12-13T10:00:00Z' },
        { ID: 'p-att', MeetingID: sampleMeeting.ID, UserID: 'att-1', Role: 'Attendee', InviteStatus: 'Accepted', CanShareScreen: true },
      ],
    };

    // Primary host matches ProviderToUse.CurrentUser.ID ('USER-HOST', case-insensitive UUID match)
    resource.ActiveMeeting = { ...baseMeeting, HostUserID: 'user-host' };
    expect(resource.IsPrimaryHost).toBe(true);
    expect(resource.IsCoHost).toBe(false);
    expect(resource.IsHostOrCoHost).toBe(true);

    // Regular attendee (CurrentUser matches neither HostUserID nor CoHost participant)
    resource.ActiveMeeting = baseMeeting;
    expect(resource.IsPrimaryHost).toBe(false);
    expect(resource.IsCoHost).toBe(false);
    expect(resource.IsHostOrCoHost).toBe(false);

    // Unbanned CoHost
    resource.ActiveMeeting = {
      ...baseMeeting,
      Participants: [
        { ID: 'p-me', MeetingID: sampleMeeting.ID, UserID: 'user-host', Role: 'CoHost', InviteStatus: 'Accepted', CanShareScreen: true },
      ],
    };
    expect(resource.IsPrimaryHost).toBe(false);
    expect(resource.IsCoHost).toBe(true);
    expect(resource.IsHostOrCoHost).toBe(true);

    // Banned CoHost loses moderation rights
    resource.ActiveMeeting = {
      ...baseMeeting,
      Participants: [
        { ID: 'p-me-banned', MeetingID: sampleMeeting.ID, UserID: 'user-host', Role: 'CoHost', InviteStatus: 'Accepted', CanShareScreen: true, BannedAt: '2026-12-13T10:00:00Z' },
      ],
    };
    expect(resource.IsPrimaryHost).toBe(false);
    expect(resource.IsCoHost).toBe(false);
    expect(resource.IsHostOrCoHost).toBe(false);
  });

  it('forwards ScreenSharePolicy values (Everyone, HostOnly, Disabled) and mirrors room updates', () => {
    resource.ActiveMeeting = { ...sampleMeeting, ScreenSharePolicy: 'Everyone' };
    expect(resource.EffectiveInitialSharePolicy).toBe('Everyone');

    resource.ActiveMeeting = { ...sampleMeeting, ScreenSharePolicy: 'HostOnly' };
    expect(resource.EffectiveInitialSharePolicy).toBe('HostOnly');

    resource.ActiveMeeting = { ...sampleMeeting, ScreenSharePolicy: 'Disabled' };
    expect(resource.EffectiveInitialSharePolicy).toBe('Disabled');

    resource.OnRoomSharePolicyChanged('HostOnly');
    expect(resource.ActiveMeeting.ScreenSharePolicy).toBe('HostOnly');
  });

  it('binds InvitePeopleRequested to CreateMeetingGuestInvite and exposes the redemption URL', async () => {
    resource.ActiveMeeting = sampleMeeting;
    mockCreateMeetingGuestInvite.mockResolvedValueOnce({
      Success: true,
      InviteID: 'inv-1',
      RedemptionUrl: 'https://meet.example.com/invite/abc',
    });

    mockDetectChanges.mockClear();
    await resource.OnInvitePeopleRequested(sampleMeeting.RoomName);
    expect(mockCreateMeetingGuestInvite).toHaveBeenCalledWith({ MeetingID: sampleMeeting.ID });
    // The toast paints as soon as the async invite completes, not on the next unrelated event.
    expect(mockDetectChanges).toHaveBeenCalled();
    expect(resource.GeneratedInviteUrl).toBe('https://meet.example.com/invite/abc');
    // The toast states the outcome; it never prints the raw link (which carries a long redemption token).
    expect(resource.InviteNotice).toMatch(/^Invitation link (copied to clipboard|ready)$/);
    expect(resource.InviteError).toBeNull();

    // Switching back to a meeting list/join resets any stale invite link
    resource.OnLiveRoomLeft();
    expect(resource.GeneratedInviteUrl).toBeNull();
    expect(resource.InviteNotice).toBeNull();
  });

  it('never runs detectChanges for an invite that completes after the resource is destroyed', async () => {
    resource.ActiveMeeting = sampleMeeting;
    let resolveInvite: (v: { Success: boolean; InviteID: string; RedemptionUrl: string }) => void = () => undefined;
    mockCreateMeetingGuestInvite.mockReturnValueOnce(new Promise((r) => (resolveInvite = r)));
    const pending = resource.OnInvitePeopleRequested(sampleMeeting.RoomName);
    resource.ngOnDestroy();
    mockDetectChanges.mockClear();
    resolveInvite({ Success: true, InviteID: 'inv-late', RedemptionUrl: 'https://meet.example.com/invite/late' });
    await pending;
    expect(mockDetectChanges).not.toHaveBeenCalled();
  });

  it('surfaces errors cleanly when CreateMeetingGuestInvite fails', async () => {
    resource.ActiveMeeting = sampleMeeting;
    mockCreateMeetingGuestInvite.mockResolvedValueOnce({
      Success: false,
      ErrorMessage: 'Guest invitations are disabled.',
    });

    await resource.OnInvitePeopleRequested(sampleMeeting.RoomName);
    expect(resource.GeneratedInviteUrl).toBeNull();
    expect(resource.InviteError).toBe('Guest invitations are disabled.');
  });

  it('forwards non-root ExplorerBaseUrl and <base href> for subpath invite URL generation', () => {
    const subpathResource = new MeetingsResource();
    subpathResource.ExplorerBaseUrl = '/apps/explorer/';
    expect(subpathResource.ConfiguredExplorerBaseUrl).toBe('/apps/explorer/');

    subpathResource.ExplorerBaseUrl = '/';
    expect(subpathResource.ConfiguredExplorerBaseUrl).toBeNull();

    vi.stubGlobal('document', {
      querySelector: () => ({ getAttribute: () => '/sub/portal/' }),
    });
    try {
      const domBaseResource = new MeetingsResource();
      expect(domBaseResource.ConfiguredExplorerBaseUrl).toBe('/sub/portal/');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('returns to list and clears stale meetingId query params when deep-linked meeting is Ended or Cancelled', async () => {
    for (const terminalStatus of ['Ended', 'Cancelled'] as const) {
      vi.clearAllMocks();
      const staleResource = new MeetingsResource();
      mockGetMeeting.mockResolvedValueOnce({ ...sampleMeeting, Status: terminalStatus });
      staleResource.Data = new ResourceData({
        Configuration: { MeetingID: 'mtg-ended' },
      });

      staleResource.ngOnInit();
      await new Promise((resolve) => setTimeout(resolve, 10));

      expect(mockGetMeeting).toHaveBeenCalledWith('mtg-ended');
      expect(staleResource.ActiveMeeting).toBeNull();
      expect(staleResource.Phase).toBe('list');
      expect(mockUpdateQueryParams).toHaveBeenCalledWith({ meetingId: null, phase: null });
    }
  });

  it('handles joinCode and phase=replay query params for dashboard widget navigation (P1-6)', async () => {
    // 1. joinCode resolves via ResolveGuestMeetingPreview -> GetMeeting -> lobby
    mockResolveGuestMeetingPreview.mockResolvedValueOnce({
      Success: true,
      MeetingID: sampleMeeting.ID,
      JoinCode: 'ABCD234567',
    });
    mockGetMeeting.mockResolvedValueOnce(sampleMeeting);

    (resource as unknown as { OnQueryParamsChanged: (p: Record<string, string>, s: 'deeplink') => void })
      .OnQueryParamsChanged({ joinCode: 'abcd-234567' }, 'deeplink');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(mockResolveGuestMeetingPreview).toHaveBeenCalledWith({ joinCode: 'ABCD234567' });
    expect(mockGetMeeting).toHaveBeenCalledWith(sampleMeeting.ID);
    expect(resource.Phase).toBe('lobby');
    expect(resource.ActiveMeeting).toEqual(sampleMeeting);

    // 2. Unknown joinCode surfaces JoinError on list
    mockResolveGuestMeetingPreview.mockResolvedValueOnce({
      Success: false,
      ErrorMessage: 'Meeting not found for code.',
    });
    (resource as unknown as { OnQueryParamsChanged: (p: Record<string, string>, s: 'deeplink') => void })
      .OnQueryParamsChanged({ joinCode: 'INVALID999' }, 'deeplink');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(resource.Phase).toBe('list');
    expect(resource.JoinError).toBe('Meeting not found for code.');

    // 3. phase=replay opens an Ended meeting in replay phase instead of bouncing to list
    const endedMeeting: MeetingInfo = { ...sampleMeeting, ID: 'mtg-replay-42', Status: 'Ended', TranscriptID: 'tr-1' };
    mockGetMeeting.mockResolvedValueOnce(endedMeeting);
    (resource as unknown as { OnQueryParamsChanged: (p: Record<string, string>, s: 'deeplink') => void })
      .OnQueryParamsChanged({ meetingId: 'mtg-replay-42', phase: 'replay' }, 'deeplink');
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(resource.Phase).toBe('replay');
    expect(resource.ActiveMeeting).toEqual(endedMeeting);

    resource.OnReplayClosed();
    expect(resource.Phase).toBe('list');
    expect(resource.ActiveMeeting).toBeNull();
  });

  describe('P4-C Unified Meet Home Hub & Zero-Compile-Dep BizApps Merge', () => {
    it('exports LoadMeetingsResource tree-shake guard and defaults Meet Home tabs', () => {
      expect(typeof LoadMeetingsResource).toBe('function');
      expect(() => LoadMeetingsResource()).not.toThrow();
      expect(resource.ActiveHubTab).toBe('all');
      resource.SetHubTab('past');
      expect(resource.ActiveHubTab).toBe('past');
    });

    it('deduplicates Core MJ: Meetings with BizApps Meetings by CoreMeetingID and legacy VideoMeetingID fallback', () => {
      const core1: MeetingInfo = {
        ...sampleMeeting,
        ID: 'AAAA1111-1111-1111-1111-111111111111',
        Title: 'Weekly Product Sync',
      };
      const core2: MeetingInfo = {
        ...sampleMeeting,
        ID: 'BBBB2222-2222-2222-2222-222222222222',
        Title: 'Legacy Linked Review',
      };
      const core3: MeetingInfo = {
        ...sampleMeeting,
        ID: 'CCCC3333-3333-3333-3333-333333333333',
        Title: 'Ad-Hoc Quick Meet',
      };

      const bizAppsRows = [
        {
          ID: 'biz-row-1',
          Title: 'Weekly Product Sync (BizApps)',
          CoreMeetingID: 'aaaa1111-1111-1111-1111-111111111111', // case-insensitive UUID match
          StartTime: '2026-10-04T10:00:00.000Z',
          Status: 'Scheduled',
        },
        {
          ID: 'biz-row-2',
          Title: 'Legacy Linked Review (BizApps)',
          VideoMeetingID: 'bbbb2222-2222-2222-2222-222222222222', // legacy fallback match
          StartTime: '2026-10-05T10:00:00.000Z',
          Status: 'Scheduled',
        },
        {
          ID: 'biz-row-3',
          Title: 'In-Person Board Offsite',
          StartTime: '2026-10-06T10:00:00.000Z',
          Status: 'Scheduled',
        },
      ];

      const merged = MergeAndDeduplicateMeetHomeMeetings(
        [core1, core2, core3],
        bizAppsRows,
        { ID: 'biz-ent-id', Name: BIZAPPS_MEETINGS_ENTITY_NAME } as never,
      );

      // 3 core + 1 unmatched BizApps-only = 4 items total (ZERO duplicate tiles!)
      expect(merged).toHaveLength(4);

      const item1 = merged.find((i) => i.CoreMeeting?.ID === core1.ID);
      expect(item1?.BizAppsMeetingID).toBe('biz-row-1');
      expect(item1?.SourceEntityName).toBe(BIZAPPS_MEETINGS_ENTITY_NAME);
      expect(item1?.SourceRecordID).toBe('biz-row-1');
      expect(item1?.IsBizAppsOnly).toBe(false);

      const item2 = merged.find((i) => i.CoreMeeting?.ID === core2.ID);
      expect(item2?.BizAppsMeetingID).toBe('biz-row-2');
      expect(item2?.IsBizAppsOnly).toBe(false);

      const item3 = merged.find((i) => i.CoreMeeting?.ID === core3.ID);
      expect(item3?.BizAppsMeetingID).toBeNull();
      expect(item3?.CoreMeeting?.ID).toBe(core3.ID);

      const item4 = merged.find((i) => i.BizAppsMeetingID === 'biz-row-3');
      expect(item4?.IsBizAppsOnly).toBe(true);
      expect(item4?.CoreMeeting).toBeNull();
    });

    it('gracefully skips BizApps query when MJ_BizApps_Tasks: Meetings entity is not installed', async () => {
      mockEntityByName.mockReturnValueOnce(undefined);
      const rows = await LoadBizAppsUpcomingMeetings(resource.ProviderToUse as never);
      expect(rows).toEqual([]);
      expect(mockRunView).not.toHaveBeenCalled();
    });

    it('opens linked business meeting via NavigationService and supports Save to BizApps Meetings', async () => {
      const fakeEntity = {
        ID: 'new-biz-99',
        PrimaryKey: { KeyValuePairs: [{ FieldName: 'ID', Value: 'new-biz-99' }] },
        NewRecord: vi.fn(),
        LoadFromData: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(true),
      };
      mockGetEntityObject.mockResolvedValueOnce(fakeEntity);
      mockEntityByName.mockReturnValue({
        ID: 'biz-ent-id',
        Name: BIZAPPS_MEETINGS_ENTITY_NAME,
        FirstPrimaryKey: { Name: 'ID' },
        Fields: [{ Name: 'Title' }, { Name: 'Description' }, { Name: 'CoreMeetingID' }, { Name: 'VideoMeetingID' }],
      });

      const item = MergeAndDeduplicateMeetHomeMeetings(
        [sampleMeeting],
        [],
        { ID: 'biz-ent-id', Name: BIZAPPS_MEETINGS_ENTITY_NAME } as never,
      )[0];
      resource.UnifiedMeetings = [item];
      resource.BizAppsInstalled = true;

      await resource.SaveMeetingToBizApps(item);
      expect(fakeEntity.LoadFromData).toHaveBeenCalledWith(
        expect.objectContaining({
          Title: sampleMeeting.Title,
          CoreMeetingID: sampleMeeting.ID,
        }),
      );
      expect(resource.UnifiedMeetings[0].BizAppsMeetingID).toBe('new-biz-99');

      await resource.OpenBusinessMeeting(resource.UnifiedMeetings[0]);
      expect(mockOpenEntityRecord).toHaveBeenCalledWith(
        BIZAPPS_MEETINGS_ENTITY_NAME,
        expect.anything(),
      );

      // SaveCoreMeetingToBizApps helper directly verifies failure reporting
      const failingEntity = {
        ID: '',
        NewRecord: vi.fn(),
        LoadFromData: vi.fn().mockResolvedValue(true),
        Save: vi.fn().mockResolvedValue(false),
        LatestResult: { CompleteMessage: 'Permission denied' },
      };
      mockGetEntityObject.mockResolvedValueOnce(failingEntity);
      const failRes = await SaveCoreMeetingToBizApps(resource.ProviderToUse as never, sampleMeeting);
      expect(failRes.Success).toBe(false);
      expect(failRes.ErrorMessage).toBe('Permission denied');
    });

    it('navigates to whiteboard artifact when replay emits OpenWhiteboardRequested', async () => {
      await resource.OnReplayWhiteboardOpened({
        ArtifactID: 'art-77',
        VersionID: 'wb-77',
        Name: 'Architecture Sketch',
        CreatedAt: '2026-12-15T00:00:00Z',
      });
      expect(mockOpenEntityRecord).toHaveBeenCalledWith('MJ: Artifacts', expect.anything());
    });

    it('opens actual SourceEntityID entity (never mispairing BizApps entity name with non-BizApps SourceRecordID), consumes duplicate BizApps rows, filters upcoming queries, and deduplicates SaveToBizApps (P2)', async () => {
      // 1. Core meeting with non-BizApps provenance (e.g. Deals) + TWO BizApps rows linked to it
      const dealEntityId = 'deal-ent-uuid-1';
      const dealRecordId = 'deal-rec-999';
      const coreWithDeal: MeetingInfo = {
        ...sampleMeeting,
        ID: 'DDDD4444-4444-4444-4444-444444444444',
        Title: 'Enterprise Deal Review',
        SourceEntityID: dealEntityId,
        SourceRecordID: dealRecordId,
      };
      const duplicateBizRows = [
        { ID: 'biz-dup-1', Title: 'Dup 1', CoreMeetingID: coreWithDeal.ID, Status: 'Scheduled' },
        { ID: 'biz-dup-2', Title: 'Dup 2', VideoMeetingID: coreWithDeal.ID, Status: 'Scheduled' },
      ];

      const merged = MergeAndDeduplicateMeetHomeMeetings(
        [coreWithDeal],
        duplicateBizRows,
        (entityID) => (entityID === dealEntityId ? 'CRM: Deals' : null),
      );

      // BOTH matching BizApps rows consumed -> only 1 tile!
      expect(merged).toHaveLength(1);
      expect(merged[0].SourceEntityName).toBe('CRM: Deals');
      expect(merged[0].SourceRecordID).toBe(dealRecordId);
      expect(merged[0].BizAppsMeetingID).toBe('biz-dup-1');

      // OpenBusinessMeeting navigates to 'CRM: Deals' with dealRecordId (NOT BizApps!)
      await resource.OpenBusinessMeeting(merged[0]);
      expect(mockOpenEntityRecord).toHaveBeenCalledWith('CRM: Deals', expect.anything());

      // 2. BuildBizAppsUpcomingMeetingsFilter adds Status + recent cutoff filter
      const filter = BuildBizAppsUpcomingMeetingsFilter(
        { Fields: [{ Name: 'Status' }, { Name: 'EndTime' }] } as never,
        new Date('2026-12-15T12:00:00.000Z'),
      );
      expect(filter).toContain("Status IN ('Scheduled', 'In Progress', 'Live')");
      expect(filter).toContain("EndTime >= '2026-12-14T12:00:00.000Z'");

      // 3. SaveCoreMeetingToBizApps checks for existing row by CoreMeetingID and avoids creating a duplicate
      mockEntityByName.mockReturnValue({
        ID: 'biz-ent-id',
        Name: BIZAPPS_MEETINGS_ENTITY_NAME,
        Fields: [{ Name: 'ID' }, { Name: 'Title' }, { Name: 'CoreMeetingID' }],
      });
      mockRunView.mockResolvedValueOnce({ Success: true, Results: [{ ID: 'existing-biz-row-55' }] });
      mockGetEntityObject.mockClear();

      const dedupSave = await SaveCoreMeetingToBizApps(resource.ProviderToUse as never, coreWithDeal);
      expect(dedupSave).toEqual({ Success: true, BizAppsMeetingID: 'existing-biz-row-55' });
      expect(mockGetEntityObject).not.toHaveBeenCalled();
    });
  });

  describe('MJ Meet live-test fixes (PR #7041)', () => {
    const CATALOG = {
      CoAgentID: 'co-agent-1',
      Targets: [
        { ID: 'agent-sage', Name: 'Sage', Description: 'General assistant' },
        { ID: 'agent-coach', Name: 'Writing Coach', Description: null },
      ],
    };
    const instantMeeting: MeetingInfo = { ...sampleMeeting, ID: 'mtg-instant', Title: "Amith Nagarajan's Instant Meeting", RoomName: 'mj-mtg-7df4bd1f', Status: 'Live' };

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    });

    describe('Bug 1: starting a meeting with an agent sends an AgentID', () => {
      it('loads the agent catalog on Meet Home: call targets for the picker and the Realtime co-agent', async () => {
        mockLoadMeetAgentCatalog.mockResolvedValueOnce(CATALOG);
        await resource.LoadMeetHomeData();
        expect(mockLoadMeetAgentCatalog).toHaveBeenCalledWith(resource.ProviderToUse);
        expect(resource.AvailableAgents.map((a) => a.Name)).toEqual(['Sage', 'Writing Coach']);
        expect(resource.RealtimeCoAgentID).toBe('co-agent-1');
      });

      it('starts the agent room with the co-agent as AgentID and the chosen agent as the target', async () => {
        mockLoadMeetAgentCatalog.mockResolvedValueOnce(CATALOG);
        await resource.LoadMeetHomeData();
        resource.OnAgentSelected('agent-sage');
        mockCreateInstantMeeting.mockResolvedValueOnce({ Success: true, Meeting: instantMeeting, RoomName: instantMeeting.RoomName });

        await resource.StartInstantMeetWithOptionalAgent();

        expect(mockCreateInstantMeeting).toHaveBeenCalledWith({ Title: 'Meet with Sage' });
        expect(resource.Phase).toBe('live');
        expect(resource.LiveRoomMode).toBe('agent');
        expect(resource.LiveAgentID).toBe('co-agent-1');
        expect(resource.SelectedAgentID).toBe('agent-sage');
        expect(resource.SelectedAgentName).toBe('Sage');
      });

      it('loads the co-agent before going live when Meet Home had not loaded it yet', async () => {
        resource.AvailableAgents = CATALOG.Targets;
        resource.SelectedAgentID = 'agent-coach';
        mockLoadMeetAgentCatalog.mockResolvedValueOnce(CATALOG);
        mockCreateInstantMeeting.mockResolvedValueOnce({ Success: true, Meeting: instantMeeting, RoomName: instantMeeting.RoomName });

        await resource.StartInstantMeetWithOptionalAgent();

        expect(mockLoadMeetAgentCatalog).toHaveBeenCalledTimes(1);
        expect(resource.LiveAgentID).toBe('co-agent-1');
        expect(resource.LiveRoomMode).toBe('agent');
      });

      it('still sends an AgentID (the chosen agent) when no Realtime co-agent is configured', async () => {
        resource.AvailableAgents = CATALOG.Targets;
        resource.SelectedAgentID = 'agent-coach';
        mockLoadMeetAgentCatalog.mockResolvedValueOnce({ CoAgentID: null, Targets: CATALOG.Targets });
        mockCreateInstantMeeting.mockResolvedValueOnce({ Success: true, Meeting: instantMeeting, RoomName: instantMeeting.RoomName });

        await resource.StartInstantMeetWithOptionalAgent();

        expect(resource.LiveAgentID).toBe('agent-coach');
      });

      it('starts a people-only meeting in join mode, keeping the co-agent ready for agents added mid-call', async () => {
        mockLoadMeetAgentCatalog.mockResolvedValueOnce(CATALOG);
        await resource.LoadMeetHomeData();
        mockCreateInstantMeeting.mockResolvedValueOnce({ Success: true, Meeting: instantMeeting, RoomName: instantMeeting.RoomName });

        await resource.StartInstantMeetWithOptionalAgent();

        expect(mockCreateInstantMeeting).toHaveBeenCalledWith({ Title: 'Instant Meeting' });
        expect(resource.LiveRoomMode).toBe('join');
        expect(resource.SelectedAgentID).toBeNull();
        expect(resource.SelectedAgentName).toBeNull();
        expect(resource.LiveAgentID).toBe('co-agent-1');
        // No extra catalog load for a people-only start.
        expect(mockLoadMeetAgentCatalog).toHaveBeenCalledTimes(1);
      });

      it('drops a chosen agent that is no longer offered after a refresh', async () => {
        resource.SelectedAgentID = 'agent-gone';
        mockLoadMeetAgentCatalog.mockResolvedValueOnce(CATALOG);
        await resource.LoadMeetHomeData();
        expect(resource.SelectedAgentID).toBeNull();
      });
    });

    describe('Bug 5: the invitation link toast', () => {
      const LONG_URL = `https://meet.example.com/meet/redeem?token=mj_ml_${'x'.repeat(300)}`;
      const createInvite = async () => {
        resource.ActiveMeeting = instantMeeting;
        mockCreateMeetingGuestInvite.mockResolvedValueOnce({ Success: true, InviteID: 'inv-1', RedemptionUrl: LONG_URL });
        await resource.OnInvitePeopleRequested(instantMeeting.RoomName);
      };

      it('copies the new link to the clipboard and says so, without printing the token', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        await createInvite();
        expect(writeText).toHaveBeenCalledWith(LONG_URL);
        expect(resource.InviteNotice).toBe('Invitation link copied to clipboard');
        expect(resource.InviteNotice).not.toContain('token');
        expect(resource.GeneratedInviteUrl).toBe(LONG_URL);
      });

      it('says the link is ready when the browser blocks the clipboard', async () => {
        vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockRejectedValue(new Error('NotAllowedError')) } });
        await createInvite();
        expect(resource.InviteNotice).toBe('Invitation link ready');
      });

      it('re-copies the link from the toast and flashes "Copied!" briefly', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        await createInvite();
        vi.useFakeTimers();
        await resource.CopyInviteLink();
        expect(writeText).toHaveBeenCalledTimes(2);
        expect(resource.InviteLinkCopied).toBe(true);
        vi.advanceTimersByTime(2000);
        expect(resource.InviteLinkCopied).toBe(false);
      });

      it('dismisses the toast but keeps the link for the room', async () => {
        vi.stubGlobal('navigator', { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
        await createInvite();
        await resource.CopyInviteLink();
        resource.DismissInviteNotice();
        expect(resource.InviteNotice).toBeNull();
        expect(resource.InviteLinkCopied).toBe(false);
        expect(resource.GeneratedInviteUrl).toBe(LONG_URL);
      });
    });

    describe('template contract (the decorator is mocked here, so the bindings are read from the source)', () => {
      const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'meetings-resource.component.ts'), 'utf8');
      const liveRoomTag = source.slice(source.indexOf('<mj-livekit-agent-room'), source.indexOf('></mj-livekit-agent-room>'));

      it('Bug 1/2: binds AgentID, the target, the agents to add, and turns agent management on in every live room', () => {
        expect(liveRoomTag).toContain('[AgentID]="LiveAgentID"');
        expect(liveRoomTag).toContain('[TargetAgentID]="SelectedAgentID"');
        expect(liveRoomTag).toContain('[AgentName]="SelectedAgentName"');
        expect(liveRoomTag).toContain('[AvailableAgents]="AvailableAgents"');
        expect(liveRoomTag).toContain('[EnableAgentManagement]="true"');
      });

      it('Bug 3: Meet Home uses the searchable agent picker, not a native select', () => {
        expect(source).toContain('<mj-meet-agent-picker');
        expect(source).toMatch(/<mj-meet-agent-picker[^>]*data-testid="meet-home-agent-select"/);
        expect(source).toContain('(SelectedAgentIDChange)="OnAgentSelected($event)"');
        expect(source).not.toMatch(/<select[\s>]/);
      });

      it('Bug 5: the invitation toast floats over the room with Copy Link and dismiss, and never shows the URL', () => {
        expect(source).toContain('data-testid="meet-invite-copy-btn"');
        expect(source).toContain('(click)="CopyInviteLink()"');
        expect(source).toContain('(click)="DismissInviteNotice()"');
        expect(source).not.toContain('[Message]="InviteNotice"');
        expect(source).toMatch(/\.mj-mtg-toast-stack \{\s*position: absolute;/);
      });

      it("Bug 6: the room header gets the meeting's title", () => {
        expect(liveRoomTag).toContain('[Title]="ActiveMeeting?.Title || null"');
      });
    });
  });
  describe('Meet Home model & voice choice (matches the Realtime picker)', () => {
    const MODELS = [
      {
        ModelID: 'model-a',
        ModelName: 'Live',
        Voices: [
          { ID: 'Puck', Name: 'Puck', PersonaID: 'p-puck' },
          { ID: 'Puck', Name: 'Ben', PersonaID: 'p-ben', AvatarID: ' Ben ' },
        ],
      },
      { ModelID: 'model-b', ModelName: 'Fast', Voices: [{ ID: 'Sky', Name: 'Sky' }] },
    ];
    const AGENTS = [
      { ID: 'agent-sage', Name: 'Sage' },
      { ID: 'agent-locked', Name: 'Locked', AllowModelOverride: false },
    ];
    const flush = async () => {
      for (let i = 0; i < 5; i++) {
        await Promise.resolve();
      }
    };

    it('resolves the authorization and loads models + voices for every user on init', async () => {
      mockResolveCanPick.mockResolvedValueOnce(true);
      mockLoadRealtimeModels.mockResolvedValueOnce(MODELS);
      resource.ngOnInit();
      await flush();
      expect(mockResolveCanPick).toHaveBeenCalledWith(resource.ProviderToUse);
      expect(mockLoadRealtimeModels).toHaveBeenCalledWith(resource.ProviderToUse);
      expect(resource.CanPickModelVoice).toBe(true);
      expect(resource.RealtimeModels).toEqual(MODELS);
    });

    it('shows the model picker to authorized users, to everyone when there is a real choice, never for a locked agent', () => {
      resource.AvailableAgents = AGENTS;
      resource.RealtimeModels = [MODELS[0]];
      resource.SelectedAgentID = 'agent-sage';
      resource.CanPickModelVoice = false;
      expect(resource.ShowModelPicker).toBe(false);
      resource.CanPickModelVoice = true;
      expect(resource.ShowModelPicker).toBe(true);
      resource.CanPickModelVoice = false;
      resource.RealtimeModels = MODELS;
      expect(resource.ShowModelPicker).toBe(true);
      resource.CanPickModelVoice = true;
      resource.SelectedAgentID = 'agent-locked';
      expect(resource.SelectedAgentAllowsModelOverride).toBe(false);
      expect(resource.ShowModelPicker).toBe(false);
    });

    it('records the voice by identity with its id and trimmed avatar; a model switch clears them', () => {
      const ben = MODELS[0].Voices[1];
      resource.OnModelPicked('model-a');
      resource.OnVoicePicked(ben);
      expect(resource.SelectedVoiceOption).toBe(ben);
      expect(resource.SelectedVoice).toBe('Puck');
      expect(resource.SelectedAvatarId).toBe('Ben');
      resource.OnModelPicked('model-b');
      expect(resource.SelectedModelId).toBe('model-b');
      expect(resource.SelectedVoiceOption).toBeNull();
      expect(resource.SelectedVoice).toBeNull();
      expect(resource.SelectedAvatarId).toBeNull();
    });

    it('clears model, voice and avatar when "No AI agent" is chosen, and the model for an agent that forbids it', () => {
      resource.AvailableAgents = AGENTS;
      resource.OnAgentSelected('agent-sage');
      resource.OnModelPicked('model-a');
      resource.OnVoicePicked(MODELS[0].Voices[1]);
      resource.OnAgentSelected(null);
      expect([resource.SelectedModelId, resource.SelectedVoice, resource.SelectedVoiceOption, resource.SelectedAvatarId]).toEqual([null, null, null, null]);

      resource.OnAgentSelected('agent-sage');
      resource.OnModelPicked('model-a');
      resource.OnVoicePicked(MODELS[0].Voices[0]);
      resource.OnAgentSelected('agent-locked');
      expect(resource.SelectedModelId).toBeNull();
      expect(resource.SelectedVoice).toBeNull();
    });

    it('keeps a default-model voice when switching to an agent that forbids model choice', () => {
      resource.AvailableAgents = AGENTS;
      resource.OnAgentSelected('agent-sage');
      resource.OnVoicePicked(MODELS[0].Voices[0]);
      resource.OnAgentSelected('agent-locked');
      expect(resource.SelectedVoice).toBe('Puck');
    });

    describe('template contract', () => {
      const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'meetings-resource.component.ts'), 'utf8');
      const liveRoomTag = source.slice(source.indexOf('<mj-livekit-agent-room'), source.indexOf('></mj-livekit-agent-room>'));
      const agentCard = source.slice(source.indexOf('data-testid="meet-home-agent-picker"'), source.indexOf('data-testid="meet-home-start-with-agent-btn"'));

      it('hands the live room the model, voice, avatar, authorization and models', () => {
        expect(liveRoomTag).toContain('[RealtimeModelID]="SelectedModelId"');
        expect(liveRoomTag).toContain('[RealtimeVoice]="SelectedVoice"');
        expect(liveRoomTag).toContain('[PreferredAvatarId]="SelectedAvatarId"');
        expect(liveRoomTag).toContain('[CanPickModelVoice]="CanPickModelVoice"');
        expect(liveRoomTag).toContain('[AvailableModels]="RealtimeModels"');
      });

      it('renders the model/voice picker in the agent card, only once an agent is chosen, above the start button', () => {
        expect(agentCard).toMatch(/@if \(SelectedAgentID\) \{\s*<mj-meet-model-voice-picker/);
        expect(agentCard).toContain('[ShowModelPicker]="ShowModelPicker"');
        expect(agentCard).toContain('[Voice]="SelectedVoiceOption"');
        expect(agentCard).toContain('(VoiceChange)="OnVoicePicked($event)"');
        expect(agentCard).toContain('(ModelIdChange)="OnModelPicked($event)"');
      });
    });
  });
});
