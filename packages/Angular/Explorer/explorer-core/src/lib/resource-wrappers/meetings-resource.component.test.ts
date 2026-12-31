import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { BehaviorSubject, Subject } from 'rxjs';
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

const mockTriggerIcsDownload = vi.fn();
const mockReadScheduledBehavior = vi.fn((_meetingId: string): 'on_cue' | 'silent_scribe' | 'co_host' | null => null);

vi.mock('@memberjunction/ng-mj-livekit-room', async () => ({
  // The pure Meet Home row builders are framework-free: use the real ones (built dist) so badges stay honest here too.
  ...(await vi.importActual<typeof import('@memberjunction/ng-mj-livekit-room/dist/lib/widgets/meet-home-rows.js')>(
    '@memberjunction/ng-mj-livekit-room/dist/lib/widgets/meet-home-rows.js',
  )),
  // Real start-settings mapping; the saved-behavior read is driven per test (no UserInfoEngine here).
  ...(await vi.importActual<typeof import('@memberjunction/ng-mj-livekit-room/dist/lib/meetings/meet-scheduled-behavior.js')>(
    '@memberjunction/ng-mj-livekit-room/dist/lib/meetings/meet-scheduled-behavior.js',
  )),
  ReadMeetScheduledAgentBehavior: (...args: [string]) => mockReadScheduledBehavior(...args),
  ...(await vi.importActual<typeof import('@memberjunction/ng-mj-livekit-room/dist/lib/widgets/meet-pending-instant-meetings.js')>(
    '@memberjunction/ng-mj-livekit-room/dist/lib/widgets/meet-pending-instant-meetings.js',
  )),
  ...(await vi.importActual<typeof import('@memberjunction/ng-mj-livekit-room/dist/lib/meetings/meet-memory-feed.js')>(
    '@memberjunction/ng-mj-livekit-room/dist/lib/meetings/meet-memory-feed.js',
  )),
  TriggerIcsFileDownload: (...args: [string, string]) => mockTriggerIcsDownload(...args),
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
  HostListener: () => () => undefined,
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
      FromMetadataProvider: () => ({
        RunView: mockRunView,
        RunViews: (params: object[]) => Promise.all(params.map((p) => mockRunView(p))),
      }),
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

vi.mock('@memberjunction/ng-base-application', async () => {
  const fakes = await import('./__tests__/fake-meet-session');
  return {
    MEET_APPLICATION_ID: '4FBD1C76-BE86-448D-815F-42100DCEC010',
    CreateMeetSessionOwnerToken: fakes.FakeCreateMeetSessionOwnerToken,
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
    protected destroy$ = new Subject<void>();
    public getTabId(): string {
      return (this.Data?.Configuration?.['tabId'] as string | undefined) ?? '';
    }
    protected onTabIdRebound(_tabId: string): void {}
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

import { MJGlobal } from '@memberjunction/global';
import { FakeMeetSession } from './__tests__/fake-meet-session';
import { GraphQLMeetingClient } from '@memberjunction/graphql-dataprovider';
import { MeetPendingInstantMeetings } from '@memberjunction/ng-mj-livekit-room';
import {
  LoadMeetingsResource,
  MEET_LIBRARY_NAV_ITEM,
  MeetingsResource,
  ResolveMeetResourceView,
  type MeetConnectedCallSession,
} from './meetings-resource.component';
import { MeetLibraryResource } from './meet-library-resource.component';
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

  /** A connected-call snapshot for a meeting (what OnJoinConfirmed captures). */
  const connectedCallFor = (meeting: MeetingInfo): MeetConnectedCallSession => ({
    Meeting: meeting,
    RoomName: meeting.RoomName,
    RoomMode: 'join',
    AgentID: null,
    TargetAgentID: null,
    AgentName: null,
    BehaviorMode: null,
    ModelId: null,
    Voice: null,
    AvatarId: null,
    IsPrimaryHost: true,
    IsCoHost: false,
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

  it('opens the Library nav item onto past meetings & recaps', async () => {
    resource.Data = new ResourceData({
      Configuration: { View: 'library' },
    });

    resource.ngOnInit();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(resource.View).toBe('library');
    expect(resource.MemoryFilter).toBe('all');
    expect(resource.Phase).toBe('list');
  });

  it('keeps the Meetings nav item on the full Meet Home hub', async () => {
    resource.Data = new ResourceData({
      Configuration: { View: 'home' },
    });

    resource.ngOnInit();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(resource.View).toBe('home');
    expect(resource.Phase).toBe('list');
  });

  it('resolves the Meet view from configuration, defaulting unknown values to home', () => {
    expect(ResolveMeetResourceView({ View: 'library' })).toBe('library');
    expect(ResolveMeetResourceView({ View: ' Library ' })).toBe('library');
    expect(ResolveMeetResourceView({ View: 'something-else' })).toBe('home');
    expect(ResolveMeetResourceView(undefined)).toBe('home');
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

  it('confirms an edited meeting instead of forcing the Green Room', () => {
    resource.Phase = 'schedule';
    resource.EditingMeeting = sampleMeeting;

    resource.OnMeetingSaved(sampleMeeting);

    expect(resource.Phase).toBe('scheduled');
    expect(resource.ScheduledConfirmation?.IsEdit).toBe(true);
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

      // No scheduled agents on this meeting: the start carries no agent turn settings.
      expect(mockStartMeeting).toHaveBeenCalledWith('mtg-100', null);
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

      // No scheduled agents on this meeting: the start carries no agent turn settings.
      expect(mockStartMeeting).toHaveBeenCalledWith('mtg-100', null);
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

  it('goes to the post-call recap and resets the room when the call ends', () => {
    resource.ActiveMeeting = sampleMeeting;
    resource.LiveRoomName = 'mj-mtg-sample-123';
    resource.LiveCallActive = true;
    resource.Phase = 'live';

    resource.OnLiveRoomLeft();

    expect(resource.Phase).toBe('replay');
    expect(resource.ActiveMeeting).toEqual(sampleMeeting);
    expect(resource.LiveCallActive).toBe(false);
    expect(resource.LiveRoomName).toBe('');
    expect(mockUpdateQueryParams).toHaveBeenCalledWith({ meetingId: sampleMeeting.ID, phase: 'replay' });
  });

  it('returns to Meet Home when a call with no meeting ends', () => {
    resource.ActiveMeeting = null;
    resource.LiveCallActive = true;
    resource.Phase = 'live';
    resource.OnLiveRoomLeft();
    expect(resource.Phase).toBe('list');
  });

  it("shows why 'End meeting for everyone' failed once the user is on the recap (#7091)", () => {
    resource.ActiveMeeting = sampleMeeting;
    resource.LiveCallActive = true;
    resource.Phase = 'live';

    resource.OnLiveRoomError({ Kind: 'end-meeting', Message: "Couldn't end the meeting: Unauthorized." });
    resource.OnLiveRoomLeft();

    expect(resource.Phase).toBe('replay');
    expect(resource.EndError).toBe("Couldn't end the meeting: Unauthorized.");
  });

  it('ignores room errors that are not about ending the meeting', () => {
    resource.OnLiveRoomError({ Kind: 'device', Message: 'No camera.' });
    expect(resource.EndError).toBeNull();
  });

  it('computes display name and icon based on active meeting state', async () => {
    const dummyData = new ResourceData({});

    expect(await resource.GetResourceDisplayName(dummyData)).toBe('Meetings');
    expect(await resource.GetResourceDisplayName(new ResourceData({ Configuration: { View: 'library' } }))).toBe('Library');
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

    // A share-policy change from the room updates the CONNECTED call's meeting (and the browsed one when it is the same).
    resource.ConnectedCall = { ...connectedCallFor(resource.ActiveMeeting) };
    resource.OnRoomSharePolicyChanged('HostOnly');
    expect(resource.LiveMeeting?.ScreenSharePolicy).toBe('HostOnly');
    expect(resource.LiveSharePolicy).toBe('HostOnly');
    expect(resource.ActiveMeeting.ScreenSharePolicy).toBe('HostOnly');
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
      expect(resource.MemoryFilter).toBe('all');
      resource.SetMemoryFilter('video_recap');
      expect(resource.MemoryFilter).toBe('video_recap');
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
          Name: 'Weekly Product Sync (BizApps)',
          CoreMeetingID: 'aaaa1111-1111-1111-1111-111111111111', // case-insensitive UUID match
          StartsAt: '2026-10-04T10:00:00.000Z',
          Status: 'Scheduled',
        },
        {
          ID: 'biz-row-2',
          Name: 'Legacy Linked Review (BizApps)',
          VideoMeetingID: 'bbbb2222-2222-2222-2222-222222222222', // legacy fallback match
          StartsAt: '2026-10-05T10:00:00.000Z',
          Status: 'Scheduled',
        },
        {
          ID: 'biz-row-3',
          Name: 'In-Person Board Offsite',
          StartsAt: '2026-10-06T10:00:00.000Z',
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
        Fields: [
          { Name: 'Name' },
          { Name: 'Description' },
          { Name: 'Status' },
          { Name: 'StartsAt' },
          { Name: 'EndsAt' },
          { Name: 'TimeZone' },
          { Name: 'LocationType' },
          { Name: 'Visibility' },
          { Name: 'CoreMeetingID' },
          { Name: 'VideoMeetingID' },
        ],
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
          Name: sampleMeeting.Title,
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
        { ID: 'biz-dup-1', Name: 'Dup 1', CoreMeetingID: coreWithDeal.ID, Status: 'Scheduled' },
        { ID: 'biz-dup-2', Name: 'Dup 2', VideoMeetingID: coreWithDeal.ID, Status: 'Scheduled' },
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
        { Fields: [{ Name: 'Status' }, { Name: 'EndsAt' }] } as never,
        new Date('2026-12-15T12:00:00.000Z'),
      );
      expect(filter).toContain("Status IN ('Scheduled', 'InProgress')");
      expect(filter).toContain("EndsAt >= '2026-12-14T12:00:00.000Z'");

      // 3. SaveCoreMeetingToBizApps checks for existing row by CoreMeetingID and avoids creating a duplicate
      mockEntityByName.mockReturnValue({
        ID: 'biz-ent-id',
        Name: BIZAPPS_MEETINGS_ENTITY_NAME,
        Fields: [{ Name: 'ID' }, { Name: 'Name' }, { Name: 'Visibility' }, { Name: 'CoreMeetingID' }],
      });
      mockRunView.mockResolvedValueOnce({
        Success: true,
        Results: [{ ID: 'existing-biz-row-55', CoreMeetingID: coreWithDeal.ID, Visibility: 'Private' }],
      });
      mockGetEntityObject.mockClear();

      const dedupSave = await SaveCoreMeetingToBizApps(resource.ProviderToUse as never, coreWithDeal);
      expect(dedupSave).toEqual({ Success: true, BizAppsMeetingID: 'existing-biz-row-55' });
      expect(mockGetEntityObject).not.toHaveBeenCalled();

      // 4. Ongoing BizApps-only meeting (Status='InProgress', EndsAt in future) stays visible on AgendaRows (M10)
      mockMyMeetings.mockResolvedValueOnce([]);
      mockEntityByName.mockReturnValue({
        ID: 'biz-ent-id',
        Name: BIZAPPS_MEETINGS_ENTITY_NAME,
        Fields: [{ Name: 'ID' }, { Name: 'Name' }, { Name: 'Status' }, { Name: 'StartsAt' }, { Name: 'EndsAt' }],
      });
      mockRunView.mockResolvedValueOnce({
        Success: true,
        Results: [
          {
            ID: 'biz-ongoing-1',
            Name: 'Ongoing Executive Sync',
            Status: 'InProgress',
            StartsAt: new Date(Date.now() - 10 * 60_000).toISOString(),
            EndsAt: new Date(Date.now() + 20 * 60_000).toISOString(),
          },
        ],
      });
      await resource.LoadMeetHomeData();
      expect(resource.AgendaRows.map((r) => r.Title)).toContain('Ongoing Executive Sync');
      expect(resource.AgendaRows.find((r) => r.Title === 'Ongoing Executive Sync')?.IsLive).toBe(true);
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
    const instantMeeting: MeetingInfo = { ...sampleMeeting, ID: 'mtg-instant', Title: "Elena Vance's Instant Meeting", RoomName: 'mj-mtg-7df4bd1f', Status: 'Live' };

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

      /** Start meeting → Green Room → Join with the Green Room's AI co-host choice. */
      const startAndJoin = async (agentID: string | null, extra: Record<string, string | null> = {}) => {
        mockCreateInstantMeeting.mockResolvedValueOnce({ Success: true, Meeting: instantMeeting, RoomName: instantMeeting.RoomName });
        await resource.StartMeeting();
        expect(resource.Phase).toBe('lobby');
        await resource.OnJoinConfirmed({
          startWithAudio: true,
          startWithVideo: false,
          AgentID: agentID,
          BehaviorMode: 'co_host',
          ModelId: null,
          Voice: null,
          ...extra,
        } as Parameters<MeetingsResource['OnJoinConfirmed']>[0]);
      };

      it('starts the agent room with the co-agent as AgentID and the Green Room agent as the target', async () => {
        mockLoadMeetAgentCatalog.mockResolvedValue(CATALOG);
        await resource.LoadMeetHomeData();

        await startAndJoin('agent-sage');

        expect(mockCreateInstantMeeting).toHaveBeenCalledWith({ Title: 'Instant Meeting' });
        expect(resource.Phase).toBe('live');
        expect(resource.LiveRoomMode).toBe('agent');
        expect(resource.LiveAgentID).toBe('co-agent-1');
        expect(resource.SelectedAgentID).toBe('agent-sage');
        expect(resource.SelectedAgentName).toBe('Sage');
        expect(resource.SelectedBehaviorMode).toBe('co_host');
      });

      it('loads the co-agent before going live when Meet Home had not loaded it yet', async () => {
        resource.AvailableAgents = CATALOG.Targets;
        mockLoadMeetAgentCatalog.mockResolvedValue(CATALOG);

        await startAndJoin('agent-coach');

        expect(resource.LiveAgentID).toBe('co-agent-1');
        expect(resource.LiveRoomMode).toBe('agent');
      });

      it('still sends an AgentID (the chosen agent) when no Realtime co-agent is configured', async () => {
        resource.AvailableAgents = CATALOG.Targets;
        mockLoadMeetAgentCatalog.mockResolvedValue({ CoAgentID: null, Targets: CATALOG.Targets });

        await startAndJoin('agent-coach');

        expect(resource.LiveAgentID).toBe('agent-coach');
      });

      it('starts a people-only meeting in join mode, keeping the co-agent ready for agents added mid-call', async () => {
        mockLoadMeetAgentCatalog.mockResolvedValue(CATALOG);
        await resource.LoadMeetHomeData();

        await startAndJoin(null);

        expect(resource.LiveRoomMode).toBe('join');
        expect(resource.SelectedAgentID).toBeNull();
        expect(resource.SelectedAgentName).toBeNull();
        expect(resource.LiveAgentID).toBe('co-agent-1');
      });

      it('drops a chosen agent that is no longer offered after a refresh', async () => {
        resource.SelectedAgentID = 'agent-gone';
        mockLoadMeetAgentCatalog.mockResolvedValueOnce(CATALOG);
        await resource.LoadMeetHomeData();
        expect(resource.SelectedAgentID).toBeNull();
      });
    });

    describe('template contract (the decorator is mocked here, so the bindings are read from the source)', () => {
      const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'meetings-resource.component.ts'), 'utf8');
      const liveRoomTag = source.slice(source.indexOf('<mj-livekit-agent-room'), source.indexOf('></mj-livekit-agent-room>'));

      it('Bug 1/2: binds AgentID, the target, the agents to add, and turns agent management on in every live room', () => {
        // All from the connected-call snapshot (C1), never the Green Room's mutable selection.
        expect(liveRoomTag).toContain('[AgentID]="ConnectedCall?.AgentID ?? null"');
        expect(liveRoomTag).toContain('[TargetAgentID]="ConnectedCall?.TargetAgentID ?? null"');
        expect(liveRoomTag).toContain('[AgentName]="ConnectedCall?.AgentName ?? null"');
        expect(liveRoomTag).toContain('[AvailableAgents]="AvailableAgents"');
        expect(liveRoomTag).toContain('[EnableAgentManagement]="true"');
      });

      it('Bug 3: the AI co-host is picked in the Green Room (searchable picker inside the lobby), not a native select', () => {
        const lobbyTag = source.slice(source.indexOf('<mj-meeting-lobby'), source.indexOf('></mj-meeting-lobby>'));
        expect(lobbyTag).toContain('[AgentOptions]="AvailableAgents"');
        expect(lobbyTag).toContain('(SelectedAgentIDChange)="OnAgentSelected($event)"');
        expect(lobbyTag).toContain('(BehaviorModeChange)="OnBehaviorSelected($event)"');
        expect(source).not.toMatch(/<select[\s>]/);
      });

      it('Bug 5: no header-toast hack: the room handles Invite with its own dialog', () => {
        expect(source).not.toContain('meet-invite-copy-btn');
        expect(source).not.toContain('mj-mtg-toast-stack');
        expect(liveRoomTag).not.toContain('InvitePeopleRequested');
      });

      it("Bug 6: the room header gets the meeting's title", () => {
        expect(liveRoomTag).toContain('[Title]="LiveMeeting?.Title || null"');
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
      const lobbyTag = source.slice(source.indexOf('<mj-meeting-lobby'), source.indexOf('></mj-meeting-lobby>'));

      it('hands the live room the CONNECTED call model, voice and avatar, plus authorization and models', () => {
        expect(liveRoomTag).toContain('[RealtimeModelID]="ConnectedCall?.ModelId ?? null"');
        expect(liveRoomTag).toContain('[RealtimeVoice]="ConnectedCall?.Voice ?? null"');
        expect(liveRoomTag).toContain('[PreferredAvatarId]="ConnectedCall?.AvatarId ?? null"');
        expect(liveRoomTag).toContain('[CanPickModelVoice]="CanPickModelVoice"');
        expect(liveRoomTag).toContain('[AvailableModels]="RealtimeModels"');
      });

      it('hands the Green Room the models, authorization and current model/voice choice', () => {
        expect(lobbyTag).toContain('[RealtimeModels]="RealtimeModels"');
        expect(lobbyTag).toContain('[CanPickModelVoice]="CanPickModelVoice"');
        expect(lobbyTag).toContain('[ModelId]="SelectedModelId"');
        expect(lobbyTag).toContain('[Voice]="SelectedVoiceOption"');
        expect(lobbyTag).toContain('(VoiceChange)="OnVoicePicked($event)"');
        expect(lobbyTag).toContain('(ModelIdChange)="OnModelPicked($event)"');
      });
    });
  });

  describe('MJ Meet 2.0: unified launch, Green Room, honest memory, confirmation, immersive + PiP', () => {
    const STORE_KEY = '___SINGLETON__MeetActiveSessionService';
    let session: FakeMeetSession;
    const liveMeeting: MeetingInfo = { ...sampleMeeting, ID: 'mtg-live', Status: 'Live', RoomName: 'mj-mtg-live' };

    beforeEach(() => {
      session = new FakeMeetSession();
      const store = MJGlobal.Instance.GetGlobalObjectStore();
      if (store) {
        store[STORE_KEY] = session;
      }
    });
    afterEach(() => {
      const store = MJGlobal.Instance.GetGlobalObjectStore();
      if (store) {
        Reflect.deleteProperty(store, STORE_KEY);
      }
      vi.unstubAllGlobals();
    });

    const goLive = async (meeting: MeetingInfo = liveMeeting) => {
      resource.ActiveMeeting = meeting;
      resource.Phase = 'lobby';
      await resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: false });
    };
    type LiveState = Parameters<MeetingsResource['OnLiveRoomStateSync']>[0];
    type LiveRoom = Parameters<MeetingsResource['OnLiveRoomStateSync']>[1];
    type Participant = LiveState['Remote'][number];
    const fakeParticipant = (Identity: string, DisplayName: string, Role: Participant['Role'], IsLocal: boolean): Participant => ({
      Identity,
      DisplayName,
      IsLocal,
      Role,
      IsSpeaking: false,
      AudioLevel: 0,
      HasAudio: true,
      HasVideo: false,
      IsScreenSharing: false,
      ConnectionQuality: 'excellent',
      Raw: {} as Participant['Raw'],
    });
    const connectedState = (roomName: string): LiveState => ({
      Status: 'connected',
      RoomName: roomName,
      Local: fakeParticipant('me', 'Elena Vance', 'participant', true),
      Remote: [fakeParticipant('agent-sage', 'Sage', 'agent', false)],
      ActiveSpeakerIdentities: [],
      LocalMedia: { MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false },
      AudioPlaybackBlocked: false,
      NoiseFilterEnabled: false,
      BackgroundEffect: { Kind: 'none' },
      E2EEEnabled: false,
    });
    const fakeRoom = { ToggleMicrophone: vi.fn(), ToggleCamera: vi.fn(), LeaveRoom: vi.fn() } as Pick<LiveRoom, 'ToggleMicrophone' | 'ToggleCamera' | 'LeaveRoom'> as LiveRoom;

    describe('unified launch bar', () => {
      it('Start meeting always opens the Green Room, never the call', async () => {
        mockCreateInstantMeeting.mockResolvedValueOnce({ Success: true, Meeting: liveMeeting, RoomName: liveMeeting.RoomName });
        await resource.StartMeeting();
        expect(resource.Phase).toBe('lobby');
        expect(resource.LiveCallActive).toBe(false);
        expect(resource.ActiveMeeting?.ID).toBe('mtg-live');
        expect(session.ImmersiveHistory).toEqual([]);
        expect(session.HasActiveSession()).toBe(false);
      });

      it('Start meeting reports a failure on Meet Home', async () => {
        mockCreateInstantMeeting.mockResolvedValueOnce({ Success: false, ErrorMessage: 'No LiveKit server configured.' });
        await resource.StartMeeting();
        expect(resource.Phase).toBe('list');
        expect(resource.JoinError).toBe('No LiveKit server configured.');
      });

      it('Join with a meeting code resolves it and opens the Green Room', async () => {
        mockResolveGuestMeetingPreview.mockResolvedValueOnce({ Success: true, MeetingID: sampleMeeting.ID });
        mockGetMeeting.mockResolvedValueOnce(sampleMeeting);
        resource.JoinCodeInput = 'q4-renew 2026';
        await resource.JoinByCode();
        expect(mockResolveGuestMeetingPreview).toHaveBeenCalledWith({ joinCode: 'Q4RENEW2026' });
        expect(resource.Phase).toBe('lobby');
        expect(resource.JoinCodeInput).toBe('');
      });

      it('an unknown meeting code stays on Meet Home with the reason', async () => {
        mockResolveGuestMeetingPreview.mockResolvedValueOnce({ Success: false, ErrorMessage: 'Meeting not found for code.' });
        resource.JoinCodeInput = 'NOPE';
        await resource.JoinByCode();
        expect(resource.Phase).toBe('list');
        expect(resource.JoinError).toBe('Meeting not found for code.');
        expect(resource.JoinCodeInput).toBe('NOPE');
      });

      it('Schedule opens the schedule form with the invite sender and agent options bound', () => {
        resource.OnScheduleRequested();
        expect(resource.Phase).toBe('schedule');
        const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'meetings-resource.component.ts'), 'utf8');
        const panel = source.slice(source.indexOf('<mj-meet-schedule-panel'), source.indexOf('></mj-meet-schedule-panel>'));
        expect(panel).toContain('[InviteSender]="IcsInviteSender"');
        // Empty catalog → null, so the form loads the catalog itself instead of showing an empty picker (M4-R2).
        expect(panel).toContain('[AgentOptions]="ScheduleAgentOptions"');
        expect(resource.ScheduleAgentOptions).toBeNull();
        resource.AvailableAgents = [{ ID: 'agent-sage', Name: 'Sage' }];
        expect(resource.ScheduleAgentOptions).toEqual([{ ID: 'agent-sage', Name: 'Sage' }]);
        expect(panel).toContain('[ShowJoinAfterSave]="false"');
      });
    });

    describe('Green Room → live', () => {
      it("forwards the Green Room's agent, behavior, model, voice and avatar into the room", async () => {
        resource.AvailableAgents = [{ ID: 'agent-sage', Name: 'Sage' }];
        resource.RealtimeCoAgentID = 'co-agent-1';
        resource.ActiveMeeting = liveMeeting;
        resource.Phase = 'lobby';
        await resource.OnJoinConfirmed({
          startWithAudio: true,
          startWithVideo: true,
          AgentID: 'agent-sage',
          BehaviorMode: 'silent_scribe',
          ModelId: 'model-a',
          Voice: { ID: 'Puck', Name: 'Ben', AvatarID: 'ben-avatar' },
        } as Parameters<MeetingsResource['OnJoinConfirmed']>[0]);
        expect(resource.Phase).toBe('live');
        expect(resource.LiveRoomMode).toBe('agent');
        expect(resource.SelectedBehaviorMode).toBe('silent_scribe');
        expect(resource.SelectedModelId).toBe('model-a');
        expect(resource.SelectedVoice).toBe('Puck');
        expect(resource.SelectedAvatarId).toBe('ben-avatar');
      });

      it('binds recording, Explorer back, behavior and call start into the live room', () => {
        const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'meetings-resource.component.ts'), 'utf8');
        const liveRoomTag = source.slice(source.indexOf('<mj-livekit-agent-room'), source.indexOf('></mj-livekit-agent-room>'));
        expect(liveRoomTag).toContain('[EnableRecording]="LiveRecordingEnabled"');
        expect(liveRoomTag).toContain('[ShowExplorerBack]="true"');
        expect(liveRoomTag).toContain('(ExplorerBackRequested)="OnExplorerBackRequested()"');
        expect(liveRoomTag).toContain('[BehaviorMode]="ConnectedCall?.BehaviorMode ?? null"');
        expect(liveRoomTag).toContain('[MeetingID]="LiveMeeting?.ID ?? null"');
        expect(liveRoomTag).toContain('[ShortcutsActive]="LiveShortcutsActive"');
        expect(liveRoomTag).toContain('[ProposedActionExecutor]="ProposedActionExecutor"');
        // The room stays mounted while minimized: it renders outside the phase switch.
        expect(source.indexOf('<mj-livekit-agent-room')).toBeLessThan(source.indexOf('@switch (Phase)'));
      });

      it('turns recording off only when the meeting policy is Off', () => {
        resource.ActiveMeeting = { ...sampleMeeting, RecordingPolicy: 'Off' };
        expect(resource.EnableRecording).toBe(false);
        resource.ActiveMeeting = { ...sampleMeeting, RecordingPolicy: 'Automatic' };
        expect(resource.EnableRecording).toBe(true);
      });
    });

    describe('immersive mode and the compact PiP', () => {
      it('enters immersive mode when the call goes live', async () => {
        await goLive();
        expect(resource.LiveCallActive).toBe(true);
        expect(session.ImmersiveModeActive).toBe(true);
        // The session is owned before the room renders (C1-R2).
        expect(session.Current?.MeetingId).toBe('mtg-live');
      });

      it('refuses to go live while another resource owns the connected call, and never hijacks its PiP (C1-R2)', async () => {
        session.RegisterSession(
          {
            SessionId: 'room-x', RoomName: 'room-x', MeetingId: null, Title: 'Live Room', SourceDriverClass: 'LiveKitRoomResource',
            MicrophoneEnabled: false, CameraEnabled: false, ScreenShareEnabled: false, ActiveSpeakerName: null, ParticipantCount: 1,
            PreviewVideoStream: null,
          },
          'livekit-owner',
        );
        await goLive();
        expect(resource.Phase).toBe('lobby');
        expect(resource.LiveCallActive).toBe(false);
        expect(resource.ConnectedCall).toBeNull();
        expect(resource.StartError).toContain('Live Room');
        // A stray state sync can neither patch the other call nor keep a second room open.
        resource.OnLiveRoomStateSync(connectedState('mj-mtg-live'), fakeRoom);
        expect(session.Current?.Title).toBe('Live Room');
        expect(session.Current?.MicrophoneEnabled).toBe(false);
        expect(fakeRoom.LeaveRoom).toHaveBeenCalled();
        resource.ngOnDestroy();
        expect(session.Current?.Title).toBe('Live Room');
      });

      it('← Explorer minimizes to the PiP: immersive off, Meet Home shown, call and session kept', async () => {
        await goLive();
        resource.OnLiveRoomStateSync(connectedState('mj-mtg-live'), fakeRoom);

        resource.OnExplorerBackRequested();

        expect(resource.Phase).toBe('list');
        expect(resource.LiveCallActive).toBe(true);
        expect(session.ImmersiveModeActive).toBe(false);
        expect(session.HasActiveSession()).toBe(true);
      });

      it("the PiP's Return restores the live stage and immersive mode", async () => {
        await goLive();
        resource.OnLiveRoomStateSync(connectedState('mj-mtg-live'), fakeRoom);
        resource.OnExplorerBackRequested();

        await session.ReturnToCall();

        expect(resource.Phase).toBe('live');
        expect(session.ImmersiveModeActive).toBe(true);
      });

      it('registers the session with its nav item and AI status line', async () => {
        resource.AvailableAgents = [{ ID: 'agent-sage', Name: 'Sage' }];
        resource.SelectedAgentID = 'agent-sage';
        resource.SelectedBehaviorMode = 'co_host';
        await goLive();
        resource.OnLiveRoomStateSync(connectedState('mj-mtg-live'), fakeRoom);
        expect(session.Current?.SourceNavItemName).toBe('Meetings');
        expect(session.Current?.AiAgentStatus).toBe('Sage · Co-Host');
      });

      it('leaving the call clears immersive mode and the session', async () => {
        await goLive();
        resource.OnLiveRoomStateSync(connectedState('mj-mtg-live'), fakeRoom);
        resource.OnLiveRoomLeft();
        expect(session.ImmersiveModeActive).toBe(false);
        expect(session.HasActiveSession()).toBe(false);
        expect(resource.Phase).toBe('replay');
      });

      it('destroying the tab mid-call clears immersive mode', async () => {
        await goLive();
        resource.ngOnDestroy();
        expect(session.ImmersiveModeActive).toBe(false);
        expect(session.HasActiveSession()).toBe(false);
      });

      it('a tab with no call never touches immersive mode (e.g. the Library tab)', () => {
        resource.Phase = 'lobby';
        resource.Phase = 'list';
        resource.ngOnDestroy();
        expect(session.ImmersiveHistory).toEqual([]);
      });

      it('keeps the connected meeting when browsing another recap', async () => {
        await goLive();
        resource.OnExplorerBackRequested();

        resource.OnOpenReplayForMeeting({
          ...sampleMeeting,
          ID: 'mtg-other',
          Status: 'Ended',
        });

        resource.RestoreLiveCall();

        expect(resource.LiveRoomName).toBe(liveMeeting.RoomName);
        expect(resource.ActiveMeeting?.ID).toBe(liveMeeting.ID);
      });

      it('never retargets the live room while browsing: recap, schedule and another Green Room leave ConnectedCall alone (C1)', async () => {
        await goLive();
        resource.OnLiveRoomStateSync(connectedState('mj-mtg-live'), fakeRoom);
        resource.OnExplorerBackRequested();
        resource.OnOpenReplayForMeeting({ ...sampleMeeting, ID: 'mtg-other', RoomName: 'mj-mtg-other', Status: 'Ended' });
        expect(resource.LiveMeeting?.ID).toBe('mtg-live');
        resource.OnEditMeetingRequested({ ...sampleMeeting, ID: 'mtg-edit' });
        resource.OnJoinMeetingFromList({ ...sampleMeeting, ID: 'mtg-third', RoomName: 'mj-mtg-third' });
        expect(resource.Phase).toBe('lobby');
        expect(resource.ConnectedCall?.Meeting.ID).toBe('mtg-live');
        expect(resource.ConnectedCall?.RoomName).toBe('mj-mtg-live');
        expect(resource.LiveRoomName).toBe('mj-mtg-live');
        // A second join is refused until the current call is left.
        await resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: false });
        expect(resource.StartError).toContain('already in');
        expect(resource.ConnectedCall?.Meeting.ID).toBe('mtg-live');
        // The PiP's Return restores exactly the connected call.
        await session.ReturnToCall();
        expect(resource.Phase).toBe('live');
        expect(resource.ActiveMeeting?.ID).toBe('mtg-live');
      });

      it('leaving after browsing another recap recaps the CONNECTED meeting, not the browsed one (C1)', async () => {
        await goLive();
        resource.OnExplorerBackRequested();
        resource.OnOpenReplayForMeeting({ ...sampleMeeting, ID: 'mtg-other', Status: 'Ended' });
        mockGetMeeting.mockResolvedValueOnce({ ...liveMeeting, Status: 'Ended', TranscriptID: 'tr-1' });
        resource.OnLiveRoomLeft();
        expect(resource.Phase).toBe('replay');
        expect(resource.ActiveMeeting?.ID).toBe('mtg-live');
        await new Promise((r) => setTimeout(r, 0));
        // H9: the recap reloads the ended meeting so the new transcript shows.
        expect(mockGetMeeting).toHaveBeenCalledWith('mtg-live');
        expect(resource.ActiveMeeting?.TranscriptID).toBe('tr-1');
      });

      it('joining the meeting already connected just restores it', async () => {
        await goLive();
        resource.OnExplorerBackRequested();
        resource.OnJoinMeetingFromList(liveMeeting);
        expect(resource.Phase).toBe('live');
      });

      it('shortcuts are active only while the call is on screen AND the tab is in front (C2)', async () => {
        await goLive();
        expect(resource.LiveShortcutsActive).toBe(true);
        resource.SetTabForeground(false);
        expect(resource.LiveShortcutsActive).toBe(false);
        resource.SetTabForeground(true);
        resource.OnExplorerBackRequested();
        expect(resource.LiveShortcutsActive).toBe(false);
        resource.RestoreLiveCall();
        expect(resource.LiveShortcutsActive).toBe(true);
      });

      it('follows the workspace active tab through NavigationService.ObserveTabActive (C2)', () => {
        const active = new BehaviorSubject<boolean>(true);
        const observe = vi.fn(() => active.asObservable());
        Reflect.set(Reflect.get(resource, 'navigationService') as object, 'ObserveTabActive', observe);
        resource.Data = new ResourceData({ Configuration: { tabId: 'tab-meet-1' } });
        resource.ngOnInit();
        expect(observe).toHaveBeenCalledWith('tab-meet-1');
        expect(resource.IsTabForeground).toBe(true);
        active.next(false);
        expect(resource.IsTabForeground).toBe(false);
      });

      it('registers the exact tab hosting the call so the PiP Return never picks the Library tab (H1)', async () => {
        resource.Data = new ResourceData({ Configuration: { tabId: 'tab-meetings' } });
        await goLive();
        resource.OnLiveRoomStateSync(connectedState('mj-mtg-live'), fakeRoom);
        expect(session.Current?.SourceDriverClass).toBe('MeetingsResource');
        expect(session.Current?.SourceTabId).toBe('tab-meetings');
      });

      it('Explorer back is ignored when no call is running', () => {
        resource.Phase = 'replay';
        resource.OnExplorerBackRequested();
        expect(resource.Phase).toBe('replay');
      });
    });

    describe('Green Room join cancellation and instant-meeting lifecycle (H2)', () => {
      it('does not join after the lobby was cancelled', async () => {
        mockStartMeeting.mockResolvedValueOnce({
          Success: true,
          Meeting: liveMeeting,
        });

        resource.OnJoinMeetingFromList(sampleMeeting);

        const pending = resource.OnJoinConfirmed({
          startWithAudio: true,
          startWithVideo: true,
        });

        resource.OnLobbyCancelled();
        await pending;

        expect(resource.LiveCallActive).toBe(false);
        expect(resource.Phase).toBe('list');
      });

      it('does not join when the user opened another recap while the start was in flight', async () => {
        let settle: (r: { Success: boolean }) => void = () => undefined;
        mockStartMeeting.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
        resource.OnJoinMeetingFromList(sampleMeeting);
        const pending = resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: true });
        resource.OnOpenReplayForMeeting({ ...sampleMeeting, ID: 'mtg-other', Status: 'Ended' });
        settle({ Success: true });
        await pending;
        expect(resource.LiveCallActive).toBe(false);
        expect(resource.ConnectedCall).toBeNull();
        expect(resource.Phase).toBe('replay');
        expect(resource.ActiveMeeting?.ID).toBe('mtg-other');
      });

      it('stays in the Green Room with the reason when the start fails', async () => {
        mockStartMeeting.mockResolvedValueOnce({ Success: false, ErrorMessage: 'No LiveKit server.' });
        resource.OnJoinMeetingFromList(sampleMeeting);
        await resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: true });
        expect(resource.Phase).toBe('lobby');
        expect(resource.StartError).toBe('No LiveKit server.');
        expect(resource.ConnectedCall).toBeNull();
      });

      it('ends an unused instant meeting when its Green Room is abandoned, but keeps one that sent invites', async () => {
        const mockEndMeeting = vi.fn().mockResolvedValue({ Success: true });
        Reflect.set(GraphQLMeetingClient.prototype, 'EndMeeting', mockEndMeeting);
        try {
          mockCreateInstantMeeting.mockResolvedValueOnce({ Success: true, Meeting: liveMeeting, RoomName: liveMeeting.RoomName });
          await resource.StartMeeting();
          resource.OnLobbyCancelled();
          expect(mockEndMeeting).toHaveBeenCalledWith('mtg-live');

          mockEndMeeting.mockClear();
          mockCreateInstantMeeting.mockResolvedValueOnce({ Success: true, Meeting: { ...liveMeeting, ID: 'mtg-shared' }, RoomName: 'r' });
          await resource.StartMeeting();
          resource.OnGreenRoomInviteDelivered();
          resource.OnLobbyCancelled();
          expect(mockEndMeeting).not.toHaveBeenCalled();
        } finally {
          Reflect.deleteProperty(GraphQLMeetingClient.prototype, 'EndMeeting');
        }
      });

      it('Back (every Meet param removed) cancels a pending start: the call never goes live (H1-R2)', async () => {
        let settle: (r: { Success: boolean }) => void = () => undefined;
        mockStartMeeting.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
        resource.OnJoinMeetingFromList(sampleMeeting);
        const joining = resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: true });
        expect(resource.JoinInFlight).toBe(true);
        Reflect.apply(Reflect.get(resource, 'OnQueryParamsChanged') as (p: Record<string, string>, s: string) => void, resource, [{}, 'popstate']);
        settle({ Success: true });
        await joining;
        expect(resource.Phase).toBe('list');
        expect(resource.LiveCallActive).toBe(false);
        expect(resource.ConnectedCall).toBeNull();
        expect(resource.JoinInFlight).toBe(false);
      });

      it('moving the tab to the back cancels a pending start (H1-R2)', async () => {
        let settle: (r: { Success: boolean }) => void = () => undefined;
        mockStartMeeting.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
        resource.OnJoinMeetingFromList(sampleMeeting);
        const joining = resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: true });
        resource.SetTabForeground(false);
        settle({ Success: true });
        await joining;
        expect(resource.LiveCallActive).toBe(false);
        expect(resource.Phase).toBe('lobby');
        expect(resource.StartError).toContain('left this tab');
      });

      it('starts scheduled agents with the host\'s saved behavior (H3-R2)', async () => {
        mockReadScheduledBehavior.mockReturnValueOnce('silent_scribe');
        mockStartMeeting.mockResolvedValueOnce({ Success: true });
        const withAgent: MeetingInfo = {
          ...sampleMeeting,
          ID: 'mtg-agent',
          Participants: [{ ID: 'p-a', MeetingID: 'mtg-agent', AgentID: 'agent-sage', Role: 'Agent', InviteStatus: 'Accepted' }],
        };
        resource.OnJoinMeetingFromList(withAgent);
        expect(resource.SelectedBehaviorMode).toBe('silent_scribe');
        await resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: false });
        expect(mockStartMeeting).toHaveBeenCalledWith('mtg-agent', { AgentTurnMode: 'Passive', AgentTurnAddressing: 'Regex' });
      });

      it('ends a Quick Launch instant meeting whose Green Room is abandoned (H2-R2)', async () => {
        const mockEndMeeting = vi.fn().mockResolvedValue({ Success: true });
        Reflect.set(GraphQLMeetingClient.prototype, 'EndMeeting', mockEndMeeting);
        try {
          MeetPendingInstantMeetings.Instance.Register('mtg-quick');
          resource.OnJoinMeetingFromList({ ...liveMeeting, ID: 'mtg-quick' });
          expect(MeetPendingInstantMeetings.Instance.Has('mtg-quick')).toBe(false); // adopted by this Green Room
          resource.OnLobbyCancelled();
          expect(mockEndMeeting).toHaveBeenCalledWith('mtg-quick');
        } finally {
          Reflect.deleteProperty(GraphQLMeetingClient.prototype, 'EndMeeting');
        }
      });

      it('a FAILED invite never keeps an instant meeting; a real share (delivered / link created or copied) does (H2-R2)', async () => {
        const mockEndMeeting = vi.fn().mockResolvedValue({ Success: true });
        Reflect.set(GraphQLMeetingClient.prototype, 'EndMeeting', mockEndMeeting);
        try {
          mockCreateInstantMeeting.mockResolvedValueOnce({ Success: true, Meeting: { ...liveMeeting, ID: 'mtg-fail' }, RoomName: 'r' });
          await resource.StartMeeting();
          resource.OnGreenRoomInviteDelivered({ Status: 'failed' });
          resource.OnLobbyCancelled();
          expect(mockEndMeeting).toHaveBeenCalledWith('mtg-fail');

          mockEndMeeting.mockClear();
          mockCreateInstantMeeting.mockResolvedValueOnce({ Success: true, Meeting: { ...liveMeeting, ID: 'mtg-link' }, RoomName: 'r' });
          await resource.StartMeeting();
          resource.OnGreenRoomInviteShared();
          resource.OnLobbyCancelled();
          expect(mockEndMeeting).not.toHaveBeenCalled();
        } finally {
          Reflect.deleteProperty(GraphQLMeetingClient.prototype, 'EndMeeting');
        }
      });

      it('ends an instant meeting whose create finishes after the tab was closed (H2-R2)', async () => {
        const mockEndMeeting = vi.fn().mockResolvedValue({ Success: true });
        Reflect.set(GraphQLMeetingClient.prototype, 'EndMeeting', mockEndMeeting);
        try {
          let finish: (r: { Success: boolean; Meeting: MeetingInfo }) => void = () => undefined;
          mockCreateInstantMeeting.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
          const starting = resource.StartMeeting();
          resource.ngOnDestroy();
          finish({ Success: true, Meeting: { ...liveMeeting, ID: 'mtg-late' } });
          await starting;
          expect(mockEndMeeting).toHaveBeenCalledWith('mtg-late');
          expect(resource.Phase).not.toBe('lobby');
        } finally {
          Reflect.deleteProperty(GraphQLMeetingClient.prototype, 'EndMeeting');
        }
      });

      it('never ends an instant meeting once it was joined', async () => {
        const mockEndMeeting = vi.fn().mockResolvedValue({ Success: true });
        Reflect.set(GraphQLMeetingClient.prototype, 'EndMeeting', mockEndMeeting);
        try {
          mockCreateInstantMeeting.mockResolvedValueOnce({ Success: true, Meeting: liveMeeting, RoomName: liveMeeting.RoomName });
          await resource.StartMeeting();
          await resource.OnJoinConfirmed({ startWithAudio: true, startWithVideo: false });
          resource.ngOnDestroy();
          expect(mockEndMeeting).not.toHaveBeenCalled();
        } finally {
          Reflect.deleteProperty(GraphQLMeetingClient.prototype, 'EndMeeting');
        }
      });

      it('starts a different meeting\'s Green Room from clean AI co-host selections (H3)', () => {
        resource.OnJoinMeetingFromList(sampleMeeting);
        resource.SelectedAgentID = 'agent-sage';
        resource.SelectedBehaviorMode = 'silent_scribe';
        resource.SelectedModelId = 'model-a';
        resource.OnJoinMeetingFromList({ ...sampleMeeting, ID: 'mtg-200' });
        expect(resource.SelectedAgentID).toBeNull();
        expect(resource.SelectedBehaviorMode).toBe('on_cue');
        expect(resource.SelectedModelId).toBeNull();
      });
    });

    describe('deep links and shared links (M5)', () => {
      it('a meetingId deep link that cannot be opened falls back to the list AND loads the real meetings', async () => {
        mockGetMeeting.mockResolvedValueOnce(null);
        mockMyMeetings.mockClear();
        Reflect.set(resource, 'GetQueryParams', () => ({ meetingId: 'mtg-missing' }));
        resource.ngOnInit();
        await new Promise((r) => setTimeout(r, 10));
        expect(mockGetMeeting).toHaveBeenCalledWith('mtg-missing');
        expect(resource.Phase).toBe('list');
        expect(mockMyMeetings).toHaveBeenCalled();
      });

      it('an ended-meeting deep link falls back to the list and loads the real meetings', async () => {
        mockGetMeeting.mockResolvedValueOnce({ ...sampleMeeting, Status: 'Ended' });
        mockMyMeetings.mockClear();
        Reflect.set(resource, 'GetQueryParams', () => ({ meetingId: 'mtg-ended' }));
        resource.ngOnInit();
        await new Promise((r) => setTimeout(r, 10));
        expect(resource.Phase).toBe('list');
        expect(mockMyMeetings).toHaveBeenCalled();
      });

      it('a joinCode deep link that fails falls back to the list and loads the real meetings', async () => {
        mockResolveGuestMeetingPreview.mockResolvedValueOnce({ Success: false, ErrorMessage: 'No such code' });
        mockMyMeetings.mockClear();
        Reflect.set(resource, 'GetQueryParams', () => ({ joinCode: 'NOPE' }));
        resource.ngOnInit();
        await new Promise((r) => setTimeout(r, 10));
        expect(resource.Phase).toBe('list');
        expect(resource.JoinError).toContain('No such code');
        expect(mockMyMeetings).toHaveBeenCalled();
      });

      describe('a LATER query-param navigation in a tab that started in a recap (the list was never loaded)', () => {
        const startInRecap = async (): Promise<void> => {
          mockGetMeeting.mockResolvedValueOnce({ ...sampleMeeting, Status: 'Ended', TranscriptID: 'tr-1' });
          Reflect.set(resource, 'GetQueryParams', () => ({ phase: 'replay', meetingId: 'mtg-100' }));
          resource.ngOnInit();
          await new Promise((r) => setTimeout(r, 10));
          expect(resource.Phase).toBe('replay');
          expect(resource.ActiveMeeting?.ID).toBe('mtg-100');
          expect(mockMyMeetings).not.toHaveBeenCalled();
        };
        const navigate = async (params: Record<string, string>): Promise<void> => {
          Reflect.apply(Reflect.get(resource, 'OnQueryParamsChanged') as (p: Record<string, string>, s: string) => void, resource, [params, 'popstate']);
          await new Promise((r) => setTimeout(r, 10));
        };

        beforeEach(() => {
          mockMyMeetings.mockClear();
        });

        it('an unknown meetingId clears the stale recap, returns to the list, and loads the real meetings', async () => {
          await startInRecap();
          mockGetMeeting.mockResolvedValueOnce(null);
          await navigate({ meetingId: 'mtg-unknown', phase: 'replay' });
          expect(mockGetMeeting).toHaveBeenLastCalledWith('mtg-unknown');
          expect(resource.ActiveMeeting).toBeNull();
          expect(resource.Phase).toBe('list');
          expect(mockMyMeetings).toHaveBeenCalledTimes(1);
        });

        it('a meetingId whose lookup throws falls back the same way', async () => {
          await startInRecap();
          mockGetMeeting.mockRejectedValueOnce(new Error('network down'));
          await navigate({ meetingId: 'mtg-broken' });
          expect(resource.ActiveMeeting).toBeNull();
          expect(resource.Phase).toBe('list');
          expect(mockMyMeetings).toHaveBeenCalledTimes(1);
        });

        it('an invalid joinCode clears the stale recap, shows the reason on the list, and loads the real meetings', async () => {
          await startInRecap();
          mockResolveGuestMeetingPreview.mockResolvedValueOnce({ Success: false, ErrorMessage: 'No such code' });
          await navigate({ joinCode: 'NOPE' });
          expect(resource.ActiveMeeting).toBeNull();
          expect(resource.Phase).toBe('list');
          expect(resource.JoinError).toBe('No such code');
          expect(mockMyMeetings).toHaveBeenCalledTimes(1);
        });

        it('does not reload the list when it was already loaded', async () => {
          await startInRecap();
          await resource.LoadMeetHomeData();
          mockMyMeetings.mockClear();
          mockGetMeeting.mockResolvedValueOnce(null);
          await navigate({ meetingId: 'mtg-unknown' });
          expect(resource.Phase).toBe('list');
          expect(resource.ActiveMeeting).toBeNull();
          expect(mockMyMeetings).not.toHaveBeenCalled();
        });
      });

      it('a deep link that opens a meeting does not also load the list', async () => {
        mockGetMeeting.mockResolvedValueOnce({ ...sampleMeeting, HostUserID: 'USER-HOST' });
        mockMyMeetings.mockClear();
        Reflect.set(resource, 'GetQueryParams', () => ({ phase: 'replay', meetingId: 'mtg-100' }));
        resource.ngOnInit();
        await new Promise((r) => setTimeout(r, 10));
        expect(resource.Phase).toBe('replay');
        expect(mockMyMeetings).not.toHaveBeenCalled();
      });

      it('phase=schedule&meetingId opens the Edit form, not the Green Room', async () => {
        mockGetMeeting.mockResolvedValueOnce({ ...sampleMeeting, HostUserID: 'USER-HOST' });
        Reflect.set(resource, 'GetQueryParams', () => ({ phase: 'schedule', meetingId: 'mtg-100' }));
        resource.ngOnInit();
        await new Promise((r) => setTimeout(r, 10));
        expect(resource.Phase).toBe('schedule');
        expect(resource.EditingMeeting?.ID).toBe('mtg-100');
      });

      it('builds shared join links on the absolute origin + base path, never a relative /meet/...', () => {
        vi.stubGlobal('window', { location: { origin: 'https://mj.example.com' } });
        resource.ExplorerBaseUrl = '/explorer/';
        expect(resource.PublicMeetBaseUrl).toBe('https://mj.example.com/explorer');
        resource.OnSchedulePanelSaved({ Meeting: { ...sampleMeeting, JoinCode: 'Q4RENEW' }, IcsContent: 'BEGIN:VCALENDAR', InviteSent: false, SourceEntityID: null, SourceRecordID: null, CoHost: null } as Parameters<MeetingsResource['OnSchedulePanelSaved']>[0]);
        expect(resource.ScheduledConfirmation?.JoinUrl).toBe('https://mj.example.com/explorer/meet/Q4RENEW');
      });

      it('keeps the .ics download after an edit', () => {
        resource.OnScheduleFormSaved({ Meeting: sampleMeeting, IcsContent: 'BEGIN:VCALENDAR', InviteSent: false, SourceEntityID: null, SourceRecordID: null, CoHost: null } as Parameters<MeetingsResource['OnScheduleFormSaved']>[0]);
        expect(resource.ScheduledConfirmation?.IsEdit).toBe(true);
        expect(resource.ScheduledConfirmation?.IcsContent).toBe('BEGIN:VCALENDAR');
      });
    });

    describe('AI Memory and recap wiring (H5, H10, L1)', () => {
      it('binds a real executor and the recap Ask handler', () => {
        const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'meetings-resource.component.ts'), 'utf8');
        const replayTag = source.slice(source.indexOf('<mj-meeting-replay'), source.indexOf('></mj-meeting-replay>'));
        expect(replayTag).toContain('[AskAgentHandler]="RecapAskHandler"');
        expect(replayTag).toContain('(RecordOpened)="OnRecapRecordOpened($event)"');
        expect(typeof resource.ProposedActionExecutor).toBe('function');
      });

      it('opens linked records and recap decisions through NavigationService', async () => {
        await resource.OnLinkedRecordOpened({ EntityName: 'MJ_BizApps_Tasks: Meetings', RecordID: 'biz-1', Label: 'Acme' });
        await resource.OnRecapRecordOpened({ ID: 'd1', Title: 'Task', EntityName: 'MJ_BizApps_Tasks: Meetings', RecordID: 'biz-2' });
        expect(mockOpenEntityRecord).toHaveBeenCalledTimes(2);
        expect(mockOpenEntityRecord.mock.calls[0][0]).toBe('MJ_BizApps_Tasks: Meetings');
      });

      it('the recap Ask handler refuses a question for a recap that is no longer open', async () => {
        resource.ActiveMeeting = { ...sampleMeeting, ID: 'mtg-now' };
        const res = await resource.RecapAskHandler({ MeetingID: 'mtg-then', Question: 'x' });
        expect(res.Success).toBe(false);
      });

      it('compares the BizApps saving id UUID-safely', () => {
        resource.SavingBizAppsMeetingID = 'ABC-123';
        expect(resource.IsSavingToBizApps({ CoreMeeting: { ...sampleMeeting, ID: 'abc-123' } } as Parameters<MeetingsResource['IsSavingToBizApps']>[0])).toBe(true);
      });
    });

    describe('distinct Library identity (H1)', () => {
      it('the Library resource always shows the Library, under its own driver class', async () => {
        const library = new MeetLibraryResource();
        library.Data = new ResourceData({ Configuration: { View: 'home', tabId: 'tab-library' } });
        library.ngOnInit();
        await new Promise((r) => setTimeout(r, 10));
        expect(library.View).toBe('library');
        expect(Reflect.get(library, 'SourceDriverClass')).toBe('MeetLibraryResource');
        expect(await library.GetResourceDisplayName(new ResourceData({}))).toBe('Library');
        expect(Reflect.get(resource, 'SourceDriverClass')).toBe('MeetingsResource');
      });

      it('metadata gives Meetings and Library distinct driver classes, and both load lazily', () => {
        const root = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../../../..');
        const app = JSON.parse(readFileSync(resolve(root, 'metadata/applications/.meet-application.json'), 'utf8')) as Array<{
          fields: { DefaultNavItems: Array<{ Label: string; DriverClass: string; isDefault: boolean }> };
        }>;
        const nav = app[0].fields.DefaultNavItems.map((n) => [n.Label, n.DriverClass, n.isDefault]);
        expect(nav).toEqual([
          ['Meetings', 'MeetingsResource', true],
          ['Library', 'MeetLibraryResource', false],
        ]);
        const lazy = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'livekit-lazy-config.ts'), 'utf8');
        expect(lazy).toContain("'BaseResourceComponent::MeetLibraryResource'");
        expect(lazy).toContain("'BaseResourceComponent::MeetingsResource'");
      });
    });

    describe('schedule confirmation (never forces the Green Room)', () => {
      const scheduled: MeetingInfo = {
        ...sampleMeeting,
        ID: 'mtg-future',
        JoinCode: 'Q4RENEW',
        ScheduledStartAt: '2026-12-18T15:00:00.000Z',
        ScheduledEndAt: '2026-12-18T15:45:00.000Z',
      };
      const saved = (inviteSent: boolean) =>
        ({ Meeting: scheduled, IcsContent: 'BEGIN:VCALENDAR', InviteSent: inviteSent, SourceEntityID: null, SourceRecordID: null, CoHost: null }) as Parameters<
          MeetingsResource['OnSchedulePanelSaved']
        >[0];

      it('stays on the confirmation with the time, invite status, join link and .ics', () => {
        resource.OnSchedulePanelSaved(saved(false));
        expect(resource.Phase).toBe('scheduled');
        expect(resource.ScheduledConfirmation?.WhenLabel).toMatch(/Dec 18/);
        expect(resource.ScheduledConfirmation?.InviteStatus).toContain('not emailed');
        expect(resource.ScheduledConfirmation?.JoinUrl).toContain('/meet/Q4RENEW');
        resource.DownloadConfirmationIcs();
        expect(mockTriggerIcsDownload).toHaveBeenCalledWith('BEGIN:VCALENDAR', 'Architecture-Review.ics');
      });

      it('says invites were emailed when the sender delivered them', () => {
        resource.OnSchedulePanelSaved(saved(true));
        expect(resource.ScheduledConfirmation?.InviteStatus).toContain('emailed to your guests');
      });

      it('Done returns to Meet Home; Open Green Room opens the lobby', () => {
        resource.OnSchedulePanelSaved(saved(true));
        resource.OnConfirmationDone();
        expect(resource.Phase).toBe('list');
        expect(resource.ScheduledConfirmation).toBeNull();

        resource.OnSchedulePanelSaved(saved(true));
        resource.OnConfirmationOpenGreenRoom();
        expect(resource.Phase).toBe('lobby');
        expect(resource.ActiveMeeting?.ID).toBe('mtg-future');
      });

      it('copies the join link and flashes Copied', async () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        vi.stubGlobal('navigator', { clipboard: { writeText } });
        resource.OnSchedulePanelSaved(saved(true));
        await resource.CopyConfirmationJoinLink();
        expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/meet/Q4RENEW'));
        expect(resource.JoinLinkCopied).toBe(true);
      });
    });

    describe('Meet Home agenda + Recent Meeting Memory with honest badges', () => {
      const ended = (id: string, title: string, startedAt: string, extra: Partial<MeetingInfo> = {}): MeetingInfo => ({
        ...sampleMeeting,
        ID: id,
        Title: title,
        Status: 'Ended',
        StartedAt: startedAt,
        EndedAt: startedAt,
        ...extra,
      });

      beforeEach(() => {
        mockMyMeetings.mockResolvedValueOnce([
          { ...sampleMeeting, ID: 'up-1', Title: 'Weekly Customer Success Sync', ScheduledStartAt: '2099-01-01T16:00:00.000Z', ScheduledEndAt: '2099-01-01T16:30:00.000Z' },
          { ...sampleMeeting, ID: 'live-1', Title: 'Acme Corp Renewal', Status: 'Live', StartedAt: '2026-12-16T15:00:00.000Z' },
          ended('rec-1', 'Northstar Onboarding Kickoff', '2026-12-15T15:40:00.000Z'),
          ended('notes-1', 'Quick Pricing Huddle', '2026-12-14T11:15:00.000Z', { TranscriptID: 'tr-1' }),
          ended('none-1', 'Vendor Intro Call', '2026-12-13T14:00:00.000Z'),
        ]);
        mockRunView.mockImplementation(async (params: { EntityName: string }) =>
          params.EntityName === 'MJ: Meeting Recording Segments'
            ? { Success: true, Results: [{ MeetingID: 'rec-1', Status: 'Ready', FileID: 'file-1' }] }
            : { Success: true, Results: [] },
        );
      });
      afterEach(() => {
        mockRunView.mockReset();
        mockRunView.mockResolvedValue({ Success: true, Results: [] });
      });

      it('lists live then upcoming meetings on the agenda', async () => {
        await resource.LoadMeetHomeData();
        expect(resource.AgendaRows.map((r) => r.Title)).toEqual(['Acme Corp Renewal', 'Weekly Customer Success Sync']);
        expect(resource.AgendaRows[0].IsLive).toBe(true);
        expect(resource.TodaySummary).toBe('2 meetings on your agenda');
      });

      it('loads recording readiness in one query and never offers a replay without a recording', async () => {
        await resource.LoadMeetHomeData();
        const segmentQueries = mockRunView.mock.calls.filter(([p]) => (p as { EntityName: string }).EntityName === 'MJ: Meeting Recording Segments');
        expect(segmentQueries).toHaveLength(1);
        const byTitle = new Map(resource.MemoryRows.map((r) => [r.Title, r]));
        expect(byTitle.get('Northstar Onboarding Kickoff')?.Badge.Label).toBe('Video + Recap');
        expect(byTitle.get('Northstar Onboarding Kickoff')?.ActionLabel).toBe('Open Recap');
        expect(byTitle.get('Quick Pricing Huddle')?.Badge.Label).toBe('Notes only');
        expect(byTitle.get('Quick Pricing Huddle')?.ActionLabel).toBe('Read Notes');
        expect(byTitle.get('Vendor Intro Call')?.Badge.Label).toBe('No recording');
        // Never a replay without a recording — but the meeting still opens (saved boards / chat, or "nothing captured").
        expect(byTitle.get('Vendor Intro Call')?.ActionLabel).toBe('View details');
      });

      it('filters the Library by badge and title', async () => {
        await resource.LoadMeetHomeData();
        resource.SetMemoryFilter('notes_only');
        expect(resource.FilteredMemoryRows.map((r) => r.Title)).toEqual(['Quick Pricing Huddle']);
        resource.SetMemoryFilter('all');
        const searchEvent = new Event('input');
        Object.defineProperty(searchEvent, 'target', { value: { value: 'vendor' } });
        resource.OnMemorySearchInput(searchEvent);
        expect(resource.FilteredMemoryRows.map((r) => r.Title)).toEqual(['Vendor Intro Call']);
      });

      it('View all opens the Library nav item', async () => {
        const switchToApp = vi.fn().mockResolvedValue(undefined);
        Reflect.set(Reflect.get(resource, 'navigationService') as object, 'SwitchToApp', switchToApp);
        await resource.OpenLibrary();
        expect(switchToApp).toHaveBeenCalledWith('4FBD1C76-BE86-448D-815F-42100DCEC010', MEET_LIBRARY_NAV_ITEM);
      });

      it('moves business-meeting actions into one overflow menu per row', async () => {
        await resource.LoadMeetHomeData();
        resource.BizAppsInstalled = true;
        const key = resource.UnifiedMeetings[0].Key;
        expect(resource.OverflowActionsFor(key)).toMatchObject({ CanSaveToBizApps: true, CanOpenBusinessMeeting: false });
        resource.ToggleOverflow(key);
        expect(resource.OpenOverflowKey).toBe(key);
        resource.ToggleOverflow(key);
        expect(resource.OpenOverflowKey).toBeNull();
        const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'meetings-resource.component.ts'), 'utf8');
        expect(source.match(/data-testid="meet-save-to-bizapps-btn"/g)).toHaveLength(1);
      });

      it('dismisses the open row overflow menu on an outside click or Escape', async () => {
        await resource.LoadMeetHomeData();
        const key = resource.UnifiedMeetings[0].Key;
        resource.ToggleOverflow(key);
        expect(resource.OpenOverflowKey).toBe(key);
        resource.OnDocumentClick();
        expect(resource.OpenOverflowKey).toBeNull();

        resource.ToggleOverflow(key);
        mockMarkForCheck.mockClear();
        resource.OnDocumentEscape();
        expect(resource.OpenOverflowKey).toBeNull();
        expect(mockMarkForCheck).toHaveBeenCalled();

        // Nothing open: dismissal is a no-op (no extra change detection on every document click).
        mockMarkForCheck.mockClear();
        resource.OnDocumentClick();
        expect(mockMarkForCheck).not.toHaveBeenCalled();
      });

      it('wires the dismiss listeners and keeps trigger/menu clicks from reaching them (template contract)', () => {
        const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'meetings-resource.component.ts'), 'utf8');
        expect(source).toContain("@HostListener('document:click')");
        expect(source).toContain("@HostListener('document:keydown.escape')");
        expect(source).toContain('(click)="$event.stopPropagation(); ToggleOverflow(key)"');
        expect(source).toMatch(/class="mj-mtg-overflow__menu"[^>]*\(click\)="\$event\.stopPropagation\(\)"/);
        const item = source.slice(source.indexOf('.mj-mtg-overflow__item {'));
        expect(item.slice(0, item.indexOf('}'))).toContain('white-space: nowrap');
      });

      it('lays Recent Meeting Memory out as two-row cards in the narrow column, keeping Library rows horizontal', () => {
        const source = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), 'meetings-resource.component.ts'), 'utf8');
        expect(source).toContain('class="mj-mtg-rows mj-mtg-rows--compact" data-testid="meet-recent-memory-rows"');
        // Only the home side column is compact: the Library list keeps the plain horizontal rows.
        expect(source.match(/mj-mtg-rows--compact"/g)).toHaveLength(1);
        const rule = (selector: string) => {
          const at = source.indexOf(`${selector} {`);
          expect(at, selector).toBeGreaterThanOrEqual(0);
          return source.slice(at, source.indexOf('}', at));
        };
        expect(rule('.mj-mtg-rows--compact .mj-mtg-row--memory')).toContain('flex-wrap: wrap');
        expect(rule('.mj-mtg-rows--compact .mj-mtg-row--memory .mj-mtg-row__meta')).toContain('white-space: nowrap');
        expect(rule('.mj-mtg-rows--compact .mj-mtg-row--memory::after')).toContain('flex-basis: 100%');
        // Row edges stay visible in the dark theme.
        expect(rule('.mj-mtg-row')).toContain('border: 1px solid var(--mj-border-default)');
        // Back buttons align with the centered Schedule card and Green Room on ultrawide screens.
        expect(source).toContain('mj-mtg-resource-wrapper mj-mtg-resource-wrapper--schedule');
        expect(source).toContain('mj-mtg-resource-wrapper mj-mtg-resource-wrapper--lobby');
        expect(rule('.mj-mtg-resource-wrapper--schedule')).toContain('max-width: calc(680px + 2 * var(--mj-space-5, 24px))');
        // Meet-scoped secondary buttons: card-toned in both themes, via the directive's public properties.
        expect(source).toContain('--mj-button-secondary-bg: var(--mj-bg-surface-card)');
      });

      it('lets only the host or a co-host edit a scheduled meeting', () => {
        expect(resource.CanEditMeeting({ ...sampleMeeting, HostUserID: 'user-host' })).toBe(true);
        expect(resource.CanEditMeeting({ ...sampleMeeting, HostUserID: 'someone-else' })).toBe(false);
        expect(resource.CanEditMeeting({ ...sampleMeeting, HostUserID: 'user-host', Status: 'Live' })).toBe(false);
      });

      it('discards stale Meet Home responses, purges populated cache, and rejects row actions when ProviderToUse switches (R5-H5 & R6-H2)', async () => {
        const provA = {
          CurrentUser: { ID: 'user-a' },
          Entities: [],
          EntityByName: () => undefined,
        };
        const provB = {
          CurrentUser: { ID: 'user-b' },
          Entities: [],
          EntityByName: () => undefined,
        };

        let activeProvider: object = provA;
        Object.defineProperty(resource, 'ProviderToUse', {
          get: () => activeProvider,
          configurable: true,
        });

        // Step 1: Populate Meet Home under Provider A
        mockMyMeetings.mockReset();
        mockMyMeetings.mockResolvedValueOnce([{ ...sampleMeeting, ID: 'mtg-from-prov-a', Title: 'Secret Tenant A Call' }]);
        await resource.LoadMeetHomeData();
        expect(resource.UnifiedMeetings).toHaveLength(1);
        const staleKey = resource.UnifiedMeetings[0].Key;
        const staleItem = resource.UnifiedMeetings[0];

        // Step 2: Start a refresh under Provider A, then switch to Provider B before refresh resolves ->
        // BOTH the stale response AND Provider A's previously populated rows MUST be purged!
        let releaseProvA: (meetings: MeetingInfo[]) => void = () => undefined;
        mockMyMeetings.mockImplementationOnce(
          () =>
            new Promise<MeetingInfo[]>((resolve) => {
              releaseProvA = resolve;
            }),
        );
        const refreshA = resource.LoadMeetHomeData();
        activeProvider = provB;
        releaseProvA([{ ...sampleMeeting, ID: 'mtg-from-prov-a-2', Title: 'Secret Tenant A Refresh' }]);
        await refreshA;
        expect(resource.UnifiedMeetings).toHaveLength(0);

        // Step 3: Populate under Provider B with an OPEN meeting hosted by user-a (so export WOULD succeed without stale guard — R8-L1!),
        // then switch back to Provider A -> OverflowActionsFor purges cache AND retained provBItem MUST STILL be rejected by SaveMeetingToBizApps & OpenBusinessMeeting!
        const provAEntitySpy = vi.fn(async () => ({
          NewRecord: vi.fn(),
          LoadFromData: vi.fn(async () => true),
          Save: vi.fn(async () => true),
          PrimaryKey: { KeyValuePairs: [{ Value: 'should-never-save' }] },
        }));
        const provAWithBizApps = {
          CurrentUser: { ID: 'user-a', Type: 'Owner' },
          Entities: [{ ID: 'biz-ent-id', Name: BIZAPPS_MEETINGS_ENTITY_NAME }],
          EntityByName: (name: string) =>
            name === BIZAPPS_MEETINGS_ENTITY_NAME
              ? { ID: 'biz-ent-id', Name: BIZAPPS_MEETINGS_ENTITY_NAME, Fields: [{ Name: 'Name' }, { Name: 'CoreMeetingID' }] }
              : undefined,
          GetEntityObject: provAEntitySpy,
        };
        mockMyMeetings.mockResolvedValueOnce([
          {
            ...sampleMeeting,
            ID: 'mtg-from-prov-b',
            Title: 'Tenant B Open Call',
            HostUserID: 'user-a',
            AccessPolicy: 'Open',
            SourceEntityID: 'biz-ent-id',
            SourceRecordID: 'rec-b-1',
          },
        ]);
        await resource.LoadMeetHomeData();
        expect(resource.UnifiedMeetings).toHaveLength(1);
        const provBKey = resource.UnifiedMeetings[0].Key;
        const provBItem = resource.UnifiedMeetings[0];

        activeProvider = provAWithBizApps;
        mockOpenEntityRecord.mockClear();
        mockRunView.mockClear();
        expect(resource.OverflowActionsFor(provBKey)).toBeNull();
        expect(resource.UnifiedMeetings).toHaveLength(0);

        // Even AFTER clearMeetHomeCache() reset meetHomeLoadedScopeKey=null, retained provBItem MUST NOT trigger export or navigation!
        await resource.SaveMeetingToBizApps(provBItem);
        expect(provAEntitySpy).not.toHaveBeenCalled();
        expect(mockRunView).not.toHaveBeenCalled();
        await resource.OpenBusinessMeeting(provBItem);
        expect(mockOpenEntityRecord).not.toHaveBeenCalled();

        // Step 4 (R8-H1): Same provider AND same user-a, changing ONLY x-mj-organization-id in place ->
        // MUST invalidate cache AND reject stale retained row export/navigation!
        const orgHeaders = new Map<string, string>([['x-mj-organization-id', 'org-1']]);
        const orgEntitySpy = vi.fn(async () => ({
          NewRecord: vi.fn(),
          LoadFromData: vi.fn(async () => true),
          Save: vi.fn(async () => true),
          PrimaryKey: { KeyValuePairs: [{ Value: 'should-never-save-org2' }] },
        }));
        const orgScopedProvider = {
          CurrentUser: { ID: 'user-a', Type: 'Owner' },
          GetDynamicHeaders: () => orgHeaders,
          Entities: [{ ID: 'biz-ent-id', Name: BIZAPPS_MEETINGS_ENTITY_NAME }],
          EntityByName: (name: string) =>
            name === BIZAPPS_MEETINGS_ENTITY_NAME
              ? { ID: 'biz-ent-id', Name: BIZAPPS_MEETINGS_ENTITY_NAME, Fields: [{ Name: 'Name' }, { Name: 'CoreMeetingID' }] }
              : undefined,
          GetEntityObject: orgEntitySpy,
        };
        activeProvider = orgScopedProvider;
        mockMyMeetings.mockResolvedValueOnce([
          {
            ...sampleMeeting,
            ID: 'mtg-org-1',
            Title: 'Org 1 Open Call',
            HostUserID: 'user-a',
            AccessPolicy: 'Open',
            SourceEntityID: 'biz-ent-id',
            SourceRecordID: 'rec-org-1',
          },
        ]);
        await resource.LoadMeetHomeData();
        expect(resource.UnifiedMeetings).toHaveLength(1);
        const org1Key = resource.UnifiedMeetings[0].Key;
        const org1Item = resource.UnifiedMeetings[0];

        // Switch ONLY x-mj-organization-id in place on the SAME provider & user!
        orgHeaders.set('x-mj-organization-id', 'org-2');
        mockOpenEntityRecord.mockClear();
        mockRunView.mockClear();
        expect(resource.OverflowActionsFor(org1Key)).toBeNull();
        expect(resource.UnifiedMeetings).toHaveLength(0);
        await resource.SaveMeetingToBizApps(org1Item);
        expect(orgEntitySpy).not.toHaveBeenCalled();
        expect(mockRunView).not.toHaveBeenCalled();
        await resource.OpenBusinessMeeting(org1Item);
        expect(mockOpenEntityRecord).not.toHaveBeenCalled();

        // Step 5 (R8-H1 completion): Org switches IN PLACE while SaveMeetingToBizApps is awaiting Save() ->
        // MUST discard stale BizAppsNotice and MUST NOT attach org-1's BizAppsMeetingID onto org-2's matching row!
        orgHeaders.set('x-mj-organization-id', 'org-1');
        let releaseOrg1Save: () => void = () => undefined;
        orgEntitySpy.mockImplementationOnce(async () => ({
          NewRecord: vi.fn(),
          LoadFromData: vi.fn(async () => true),
          Save: vi.fn(
            () =>
              new Promise<boolean>((resolve) => {
                releaseOrg1Save = () => resolve(true);
              }),
          ),
          PrimaryKey: { KeyValuePairs: [{ Value: 'biz-from-org-1' }] },
        }));
        mockMyMeetings.mockResolvedValueOnce([
          { ...sampleMeeting, ID: 'mtg-shared-key', Title: 'Org 1 Secret Title', HostUserID: 'user-a', AccessPolicy: 'Open' },
        ]);
        await resource.LoadMeetHomeData();
        const org1LiveItem = resource.UnifiedMeetings[0];
        const inFlightExport = resource.SaveMeetingToBizApps(org1LiveItem);
        await vi.waitFor(() => expect(orgEntitySpy).toHaveBeenCalledTimes(1));

        // Switch org in place and load org-2's row with the same key BEFORE org-1's Save() resolves!
        orgHeaders.set('x-mj-organization-id', 'org-2');
        mockMyMeetings.mockResolvedValueOnce([
          { ...sampleMeeting, ID: 'mtg-shared-key', Title: 'Org 2 Row', HostUserID: 'user-a', AccessPolicy: 'Open' },
        ]);
        await resource.LoadMeetHomeData();
        releaseOrg1Save();
        await inFlightExport;

        expect(resource.BizAppsNotice).toBeNull();
        expect(resource.BizAppsError).toBeNull();
        expect(resource.UnifiedMeetings[0].BizAppsMeetingID).toBeNull();
        expect(staleKey).toBeTruthy();
        expect(staleItem).toBeTruthy();
      });
    });
  });
});
