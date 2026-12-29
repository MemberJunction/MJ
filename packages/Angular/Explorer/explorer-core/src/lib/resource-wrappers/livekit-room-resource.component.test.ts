/**
 * The past-meeting transcript reads the room conversation's Main rows (a bridge session writes
 * Main): the Main predicate over `MJ: Conversation Details` in `Sequence` order.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

interface ViewCall {
  EntityName: string;
  ExtraFilter?: string;
  OrderBy?: string;
}

const hoisted = vi.hoisted(() => {
  const user = { ID: 'user-1' };
  return {
    user,
    provider: { CurrentUser: user },
    views: [] as ViewCall[],
    detailRows: [] as Array<Record<string, unknown>>,
    detectChanges: vi.fn(),
  };
});

vi.mock('@angular/core', () => ({
  Component: () => (target: Function) => target,
  OnInit: class {},
  OnDestroy: class {},
  AfterViewInit: class {},
  ChangeDetectorRef: class {},
  inject: () => ({ detectChanges: hoisted.detectChanges, markForCheck: vi.fn() }),
}));

vi.mock('@memberjunction/global', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/global')>();
  return {
    ...actual,
    RegisterClass: () => (target: Function) => target,
  };
});

vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();
  return {
    ...actual,
    RunView: {
      FromMetadataProvider: () => ({
        RunView: async (params: ViewCall) => {
          hoisted.views.push(params);
          return { Success: true, Results: hoisted.detailRows };
        },
      }),
    },
  };
});

vi.mock('@memberjunction/ng-shared', () => ({
  BaseResourceComponent: class {
    public ProviderToUse = hoisted.provider;
    protected NotifyLoadComplete(): void {}
    public ngOnDestroy(): void {}
  },
}));

vi.mock('@memberjunction/graphql-dataprovider', () => ({
  GraphQLDataProvider: class {},
  GraphQLLiveKitClient: class {},
}));

vi.mock('@memberjunction/ng-conversations', () => ({
  UserHoldsAuthorization: () => false,
  REALTIME_ADVANCED_SESSION_CONTROLS: 'Realtime: Advanced Session Controls',
}));

vi.mock('@memberjunction/ng-mj-livekit-room', () => ({
  ParseTurnAddressing: () => null,
  ParseTurnMode: () => null,
  TURN_ADDRESSING_OPTIONS: [],
  TURN_MODE_OPTIONS: [],
}));

vi.mock('@memberjunction/ng-base-application', async () => {
  const fakes = await import('./__tests__/fake-meet-session');
  return { CreateMeetSessionOwnerToken: fakes.FakeCreateMeetSessionOwnerToken };
});

vi.mock('@memberjunction/ai-engine-base', () => ({
  AIEngineBase: { Instance: { Agents: [{ ID: 'agent-1', Name: 'Sage' }] } },
}));

import { MJGlobal } from '@memberjunction/global';
import { FakeMeetSession } from './__tests__/fake-meet-session';
import { LiveKitRoomResource } from './livekit-room-resource.component';

const ROOM = { ConversationID: 'conv-1', Name: 'Standup' };

describe('LiveKitRoomResource.OpenTranscript', () => {
  let resource: LiveKitRoomResource;

  beforeEach(() => {
    hoisted.views.length = 0;
    hoisted.detailRows = [
      { Role: 'User', Message: 'hi', AgentID: null, Error: null },
      { Role: 'AI', Message: 'hello', AgentID: 'agent-1', Error: null },
    ];
    resource = new LiveKitRoomResource();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the Main rows in Sequence order', async () => {
    await resource.OpenTranscript(ROOM);

    expect(hoisted.views).toHaveLength(1);
    expect(hoisted.views[0].EntityName).toBe('MJ: Conversation Details');
    expect(hoisted.views[0].ExtraFilter).toBe("[ConversationID]='conv-1' AND [BranchID] IS NULL");
    expect(hoisted.views[0].OrderBy).toBe('Sequence ASC');
    expect(resource.HistoryTranscript).toEqual([
      { Kind: 'human', Speaker: 'Participant', Message: 'hi' },
      { Kind: 'agent', Speaker: 'Sage', Message: 'hello' },
    ]);
    expect(resource.LoadingTranscript).toBe(false);
  });
});

describe('LiveKitRoomResource: MJ Meet immersive mode', () => {
  const STORE_KEY = '___SINGLETON__MeetActiveSessionService';
  let session: FakeMeetSession;
  let resource: LiveKitRoomResource;
  type SyncState = Parameters<LiveKitRoomResource['OnRoomStateSync']>[0];
  type SyncRoom = Parameters<LiveKitRoomResource['OnRoomStateSync']>[1];
  const room = { ToggleMicrophone: vi.fn(), ToggleCamera: vi.fn(), LeaveRoom: vi.fn() } as Pick<SyncRoom, 'ToggleMicrophone' | 'ToggleCamera' | 'LeaveRoom'> as SyncRoom;
  const state: SyncState = {
    Status: 'connected',
    RoomName: 'mj-room-1',
    Local: {
      Identity: 'me',
      DisplayName: 'Priya Nair',
      IsLocal: true,
      Role: 'participant',
      IsSpeaking: false,
      AudioLevel: 0,
      HasAudio: true,
      HasVideo: false,
      IsScreenSharing: false,
      ConnectionQuality: 'excellent',
      Raw: {} as NonNullable<SyncState['Local']>['Raw'],
    },
    Remote: [],
    ActiveSpeakerIdentities: [],
    LocalMedia: { MicrophoneEnabled: true, CameraEnabled: false, ScreenShareEnabled: false },
    AudioPlaybackBlocked: false,
    NoiseFilterEnabled: false,
    BackgroundEffect: { Kind: 'none' },
    E2EEEnabled: false,
  };

  beforeEach(() => {
    session = new FakeMeetSession();
    const store = MJGlobal.Instance.GetGlobalObjectStore();
    if (store) {
      store[STORE_KEY] = session;
    }
    resource = new LiveKitRoomResource();
    Reflect.set(resource, 'UpdateQueryParams', vi.fn());
    Reflect.set(resource, 'cdr', { markForCheck: vi.fn(), detectChanges: vi.fn() });
    vi.mocked(room.LeaveRoom).mockClear();
  });
  afterEach(() => {
    const store = MJGlobal.Instance.GetGlobalObjectStore();
    if (store) {
      Reflect.deleteProperty(store, STORE_KEY);
    }
  });

  it('owns the session before rendering the room, enters immersive mode, and Return restores it', () => {
    resource.JoinExistingRoom('mj-room-1');
    expect(resource.Phase).toBe('live');
    expect(session.HasActiveSession()).toBe(true);
    expect(session.ImmersiveModeActive).toBe(true);
    resource.OnRoomStateSync(state, room);
    expect(session.Current?.RoomName).toBe('mj-room-1');
    expect(session.Current?.MicrophoneEnabled).toBe(true);
    resource.OnExplorerBackRequested();
    expect(session.ImmersiveModeActive).toBe(false);
    void session.ReturnToCall();
    expect(session.ImmersiveModeActive).toBe(true);
  });

  it('← Explorer minimizes like Meet: stage hidden, shortcuts off, Return restores it (M4)', () => {
    resource.JoinExistingRoom('mj-room-1');
    resource.OnRoomStateSync(state, room);
    resource.OnExplorerBackRequested();
    expect(resource.Minimized).toBe(true);
    resource.RestoreImmersiveCall();
    expect(resource.Minimized).toBe(false);
    resource.OnExplorerBackRequested();
    resource.OnRoomLeft();
    expect(resource.Minimized).toBe(false);
  });

  it('leaves immersive mode and releases the session when the call ends', () => {
    resource.JoinExistingRoom('mj-room-1');
    resource.OnRoomStateSync(state, room);
    resource.OnRoomLeft();
    expect(session.ImmersiveModeActive).toBe(false);
    expect(session.HasActiveSession()).toBe(false);
  });

  it('refuses to open a second room while another resource owns the connected call (C1-R2)', () => {
    expect(
      session.RegisterSession(
        {
          SessionId: 'mtg-a', RoomName: 'mj-mtg-a', MeetingId: 'mtg-a', Title: 'Call A', SourceDriverClass: 'MeetingsResource',
          MicrophoneEnabled: false, CameraEnabled: false, ScreenShareEnabled: false, ActiveSpeakerName: null, ParticipantCount: 2,
          PreviewVideoStream: null,
        },
        'meetings-owner',
      ),
    ).toBe(true);
    resource.Phase = 'landing';
    resource.JoinExistingRoom('mj-room-1');
    expect(resource.Phase).toBe('landing');
    expect(resource.CallBlockedMessage).toContain('Call A');
    // A stray state sync from this resource can neither hijack A's PiP nor keep a second call running.
    resource.OnRoomStateSync(state, room);
    expect(session.Current?.Title).toBe('Call A');
    expect(session.Current?.MicrophoneEnabled).toBe(false);
    expect(room.LeaveRoom).toHaveBeenCalled();
    // Tearing this resource down never clears A's session.
    resource.ngOnDestroy();
    expect(session.Current?.Title).toBe('Call A');
  });
});
