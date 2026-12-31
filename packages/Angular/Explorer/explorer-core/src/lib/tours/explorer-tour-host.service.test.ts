import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import {
  MemoryProgressStore,
  TourSession,
  TourTriggerCoordinator,
  type ITourAnchorDomBridge,
  type TourDefinition,
  type TourResolvedAnchorInfo,
  type TourRunRecord,
  type TourStepDefinition,
} from '@memberjunction/tours-runtime';
import type { MJTourHostComponent, TourPendingOffer } from '@memberjunction/ng-tours';

interface MockAgentRecord {
  ID: string;
  Name: string;
  Status: string;
  TypeID?: string | null;
}

interface MockAgentTypeRecord {
  ID: string;
  Name: string;
}

interface ResourceLoadedMockEvent {
  ResourceType: string;
  AppId?: string;
  DriverClass?: string;
  RecordId?: string;
}

const mocks = vi.hoisted(() => {
  const setMinimized = vi.fn<(minimized: boolean) => void>();
  const setActive = { fn: null as ((val: boolean) => void) | null };
  const emitSessionStarted = {
    fn: null as ((val: { sessionId: string; channelNames: string[] }) => void) | null,
  };

  const endRealtimeSession = vi.fn<(reason?: 'explicit' | 'error' | 'deadline') => Promise<void>>(
    async () => {
      setActive.fn?.(false);
    },
  );
  const startRealtimeSession = vi.fn<(...args: unknown[]) => Promise<void>>(async () => {
    // Simulates beginSessionStart resetting minimized -> false and flipping Active$ -> true
    setMinimized(false);
    setActive.fn?.(true);
    emitSessionStarted.fn?.({ sessionId: 'session-1', channelNames: ['ClientContext', 'Tours'] });
  });

  const realtimeSession = {
    Active$: null as unknown as Observable<boolean>,
    SessionStarted$: null as unknown as Observable<{ sessionId: string; channelNames: string[] }>,
    CurrentAgentName: 'Sage',
    Provider: null as unknown,
    LastStartError: null as Error | null,
    SetMinimized: setMinimized,
    StartRealtimeSession: startRealtimeSession,
    EndRealtimeSession: endRealtimeSession,
  };
  const requestExpandOverlay = vi.fn();
  const conversationBridge = {
    RequestExpandOverlay: requestExpandOverlay,
  };

  const agents: MockAgentRecord[] = [
    { ID: 'agent-other', Name: 'Analyst', Status: 'Active', TypeID: 'type-loop' },
    { ID: 'agent-sage', Name: 'Sage', Status: 'Active', TypeID: 'type-loop' },
  ];
  const agentTypes: MockAgentTypeRecord[] = [
    { ID: 'type-loop', Name: 'Loop' },
    { ID: 'type-realtime', Name: 'Realtime' },
  ];

  const aiEngineConfig = vi.fn<() => Promise<void>>(async () => undefined);
  const loadTourChannel = vi.fn<() => void>();
  const openEntityRecord = vi.fn();
  const findNavItem = vi.fn(async () => ({ Label: 'Tours' }));
  const switchToApp = vi.fn<
    (appId: string, navLabel?: string, queryParams?: Record<string, string>) => Promise<void>
  >(async () => undefined);

  const mockTourEngine = {
    IsSageVoiceGuideEnabled: false,
    Config: vi.fn(async () => undefined),
    GetTours: vi.fn(async (): Promise<TourDefinition[]> => []),
    GetTourByKey: vi.fn(async (_tourKey: string): Promise<TourDefinition | null> => null),
    GetRuns: vi.fn<() => Promise<TourRunRecord[]>>(async () => []),
    RecordEvents: vi.fn(async () => undefined),
  };

  const mockUserInfoEngine = {
    Loaded: true,
    Config: vi.fn<(...args: unknown[]) => Promise<void>>(async () => undefined),
    GetSetting: vi.fn<(key: string) => string | undefined>(() => undefined),
    SetSetting: vi.fn<(key: string, value: string, contextUser?: unknown) => Promise<boolean>>(async () => true),
    SetSettingDebounced: vi.fn(),
  };

  const logError = vi.fn();

  const createSimpleNotification = vi.fn();

  const tokenServices = new Map<unknown, unknown>();

  return {
    setActive,
    emitSessionStarted,
    setMinimized,
    endRealtimeSession,
    startRealtimeSession,
    realtimeSession,
    requestExpandOverlay,
    conversationBridge,
    agents,
    agentTypes,
    aiEngineConfig,
    loadTourChannel,
    openEntityRecord,
    findNavItem,
    switchToApp,
    mockTourEngine,
    mockUserInfoEngine,
    logError,
    createSimpleNotification,
    tokenServices,
  };
});

vi.mock('@angular/core', () => ({
  Injectable: () => <T>(target: T): T => target,
  InjectionToken: class {
    constructor(public readonly desc: string) {}
  },
  inject: (token: unknown) => mocks.tokenServices.get(token) ?? null,
}));

vi.mock('@memberjunction/core', () => ({
  Metadata: {
    Provider: {
      CurrentUser: { ID: 'user-1', UserRoles: [] },
      Entities: [],
      EntityByName: () => undefined,
    },
  },
  RunView: {
    FromMetadataProvider: () => ({
      RunViews: async () => [],
    }),
  },
  CompositeKey: {
    FromURLSegment: (_entityInfo: unknown, segment: string) => ({
      KeyValuePairs: [{ FieldName: 'ID', Value: segment }],
      ToURLSegment: () => segment,
    }),
  },
  LogError: mocks.logError,
  LogStatus: vi.fn(),
}));

vi.mock('@memberjunction/core-entities', () => ({
  TourEngine: {
    GetProviderInstance: () => mocks.mockTourEngine,
  },
  UserInfoEngine: {
    GetProviderInstance: () => mocks.mockUserInfoEngine,
  },
}));

vi.mock('@memberjunction/ai-engine-base', () => ({
  AIEngineBase: {
    Instance: {
      Config: mocks.aiEngineConfig,
      get Agents(): MockAgentRecord[] {
        return mocks.agents;
      },
      get AgentTypes(): MockAgentTypeRecord[] {
        return mocks.agentTypes;
      },
    },
  },
}));

vi.mock('@memberjunction/ng-base-application', () => ({
  ApplicationManager: class {},
  WorkspaceStateManager: class {},
}));

vi.mock('@memberjunction/ng-shared', () => ({
  NavigationService: class {},
}));

vi.mock('@memberjunction/ng-notifications', () => ({
  MJNotificationService: {
    Instance: {
      CreateSimpleNotification: mocks.createSimpleNotification,
    },
  },
}));

vi.mock('@memberjunction/ng-conversations', () => ({
  ConversationBridgeService: class {},
  LoadTourChannel: mocks.loadTourChannel,
  RealtimeSessionService: class {},
}));

import { Metadata, type IMetadataProvider } from '@memberjunction/core';
import { ApplicationManager, WorkspaceStateManager } from '@memberjunction/ng-base-application';
import { NavigationService } from '@memberjunction/ng-shared';
import { ConversationBridgeService, RealtimeSessionService } from '@memberjunction/ng-conversations';
import { ExplorerTourHost } from './explorer-tour-host.service';

const initialLoadTourChannelCalls = mocks.loadTourChannel.mock.calls.length;

const active$ = new BehaviorSubject<boolean>(false);
const sessionStarted$ = new Subject<{ sessionId: string; channelNames: string[] }>();
const resourceLoaded$ = new Subject<ResourceLoadedMockEvent>();
mocks.setActive.fn = (val: boolean) => active$.next(val);
mocks.emitSessionStarted.fn = (val: { sessionId: string; channelNames: string[] }) => sessionStarted$.next(val);
mocks.realtimeSession.Active$ = active$.asObservable();
mocks.realtimeSession.SessionStarted$ = sessionStarted$.asObservable();

describe('ExplorerTourHost — Wave 2 Sage & DemonstrateStep', () => {
  const activeApp$ = new BehaviorSubject<{ ID: string; Name: string } | null>({
    ID: 'app-home',
    Name: 'Home',
  });
  const config$ = new BehaviorSubject<{
    tabs: Array<{ id: string; applicationId: string; resourceRecordId?: string; configuration?: Record<string, unknown> }>;
    activeTabId: string | null;
  } | null>({
    tabs: [],
    activeTabId: null,
  });

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.mockTourEngine.IsSageVoiceGuideEnabled = false;
    mocks.mockTourEngine.GetTours.mockResolvedValue([]);
    mocks.mockTourEngine.GetTourByKey.mockResolvedValue(null);
    mocks.mockTourEngine.GetRuns.mockResolvedValue([]);
    mocks.mockUserInfoEngine.Loaded = true;
    mocks.mockUserInfoEngine.Config.mockReset();
    mocks.mockUserInfoEngine.Config.mockResolvedValue(undefined);
    mocks.mockUserInfoEngine.GetSetting.mockReset();
    mocks.mockUserInfoEngine.GetSetting.mockReturnValue(undefined);
    mocks.mockUserInfoEngine.SetSetting.mockReset();
    mocks.mockUserInfoEngine.SetSetting.mockResolvedValue(true);
    mocks.mockUserInfoEngine.SetSettingDebounced.mockReset();
    mocks.realtimeSession.LastStartError = null;
    active$.next(false);
    mocks.agents.splice(0, mocks.agents.length,
      { ID: 'agent-other', Name: 'Analyst', Status: 'Active' },
      { ID: 'agent-sage', Name: 'Sage', Status: 'Active' },
    );

    mocks.tokenServices.clear();
    mocks.tokenServices.set(ApplicationManager, {
      ActiveApp: activeApp$.asObservable(),
      GetAllApps: () => [{ ID: 'app-home', Name: 'Home' }],
      GetAppById: (id: string) => (id === 'app-home' ? { ID: 'app-home', Name: 'Home' } : undefined),
      GetAppByName: (name: string) => (name === 'Home' ? { ID: 'app-home', Name: 'Home' } : undefined),
      GetActiveApp: () => ({ ID: 'app-home', Name: 'Home' }),
    });
    mocks.tokenServices.set(WorkspaceStateManager, {
      Configuration: config$.asObservable(),
    });
    mocks.tokenServices.set(NavigationService, {
      OpenEntityRecord: mocks.openEntityRecord,
      FindNavItem: mocks.findNavItem,
      SwitchToApp: vi.fn(async (appId: string, navLabel?: string, queryParams?: Record<string, string>) => {
        await mocks.switchToApp(appId, navLabel, queryParams);
        resourceLoaded$.next({ ResourceType: 'Custom', AppId: appId, DriverClass: 'HomeDashboard' });
      }),
      ResourceLoaded$: resourceLoaded$.asObservable(),
    });
    mocks.tokenServices.set(RealtimeSessionService, mocks.realtimeSession);
    mocks.tokenServices.set(ConversationBridgeService, mocks.conversationBridge);
  });

  it('registers TourChannel at module load and gates IsVoiceGuideAvailable on TourEngine.IsSageVoiceGuideEnabled (false by default)', async () => {
    const host = new ExplorerTourHost();
    expect(initialLoadTourChannelCalls).toBe(1);
    expect(host.IsVoiceGuideAvailable).toBe(false);
    expect(await host.RequestVoiceGuide(true)).toBe(false);

    mocks.mockTourEngine.IsSageVoiceGuideEnabled = true;
    expect(host.IsVoiceGuideAvailable).toBe(true);
    expect(host.TourVoiceAgentName).toBe('Sage');
    host.ngOnDestroy();
  });

  it('DemonstrateStep navigates, resolves anchor, highlights it, and fails cleanly when missing', async () => {
    const host = new ExplorerTourHost();
    const resolveAnchor = vi.fn<() => Promise<TourResolvedAnchorInfo>>(async () => ({
      Found: true,
      Resolution: 'Registered',
      AnchorKey: 'core.shell.apps',
    }));
    const highlightAnchor = vi.fn(async () => ({ Success: true }));
    const bridge: ITourAnchorDomBridge = {
      ResolveAnchor: resolveAnchor,
      GetVisibleAnchors: () => [],
      HighlightAnchor: highlightAnchor,
    };
    host.AttachTourHostComponent(undefined, bridge);

    const step: TourStepDefinition = {
      StepKey: 'open-apps',
      Sequence: 1,
      StepType: 'Spotlight',
      Title: 'Open App Switcher',
      Body: 'Click here to switch apps.',
      Placement: 'bottom',
      Mode: 'Guide',
      OnMissing: 'Skip',
      IsOptional: false,
      Configuration: {},
      Completion: { Checks: [{ Type: 'NextButton' }] },
      Anchor: { Strategy: 'Registered', Key: 'core.shell.apps' },
      Prepare: {
        ApplicationID: 'app-home',
        DriverClass: 'HomeDashboard',
      },
    };

    const okResult = await host.DemonstrateStep(step);
    expect(okResult).toEqual({ Success: true });
    expect(mocks.switchToApp).toHaveBeenCalledWith('app-home', 'Tours', undefined);
    expect(resolveAnchor).toHaveBeenCalledWith(step.Anchor, 2500);
    expect(highlightAnchor).toHaveBeenCalledWith('core.shell.apps', 'Open App Switcher');

    resolveAnchor.mockResolvedValueOnce({
      Found: false,
      Resolution: 'Failed',
      FailureReason: 'Anchor not rendered',
    });
    const missingResult = await host.DemonstrateStep(step);
    expect(missingResult).toEqual({ Success: false, ErrorMessage: 'Anchor not rendered' });
    host.ngOnDestroy();
  });

  it('minimizes an already-active Sage realtime session when a tour starts (seamless handoff)', async () => {
    active$.next(true);
    const host = new ExplorerTourHost();

    const voiceStates: boolean[] = [];
    const sub = host.VoiceGuideActive$.subscribe((v) => voiceStates.push(v));

    const sampleTour: TourDefinition = {
      ID: 'tour-1',
      TourKey: 'intro.tour',
      Name: 'Explorer Intro',
      CurrentVersionID: 'ver-1',
      Status: 'Active',
      DefaultGuideMode: 'Visual',
      RunInAuthenticatedHosts: true,
      AllowAgentActions: false,
      Steps: [
        {
          StepKey: 'step-1',
          Sequence: 1,
          StepType: 'Modal',
          Title: 'Welcome',
          Body: 'Welcome to Explorer.',
          Placement: 'center',
          Mode: 'Show',
          OnMissing: 'Center',
          IsOptional: false,
          Configuration: {},
          Completion: { Checks: [{ Type: 'NextButton' }] },
        },
      ],
      Paths: [],
    };
    mocks.mockTourEngine.GetTourByKey.mockResolvedValueOnce(sampleTour);

    const session = await host.StartTour('intro.tour', { LaunchSource: 'Launcher' });
    expect(session).not.toBeNull();
    expect(mocks.setMinimized).toHaveBeenCalledWith(true);
    expect(voiceStates[voiceStates.length - 1]).toBe(true);

    await host.StopActiveTour('done');
    expect(voiceStates[voiceStates.length - 1]).toBe(false);

    sub.unsubscribe();
    host.ngOnDestroy();
  });

  it('RequestVoiceGuide(true) starts Sage with ClientContextChannel + TourChannel and minimizes overlay; ExpandVoiceOverlay restores it', async () => {
    mocks.mockTourEngine.IsSageVoiceGuideEnabled = true;
    const host = new ExplorerTourHost();
    const started = await host.RequestVoiceGuide(true);

    expect(started).toBe(true);
    expect(mocks.aiEngineConfig).toHaveBeenCalledTimes(1);
    expect(mocks.startRealtimeSession).toHaveBeenCalledTimes(1);
    const callArgs = mocks.startRealtimeSession.mock.calls[0];
    expect(callArgs[0]).toBe('agent-sage');
    expect(callArgs[3]).toBe('Sage');
    expect(callArgs[10]).toBe('app-home');
    expect(callArgs[12]).toEqual({
      HostChannels: [
        { ClientPluginClass: 'ClientContextChannel' },
        { ClientPluginClass: 'TourChannel' },
      ],
    });
    expect(mocks.setMinimized).toHaveBeenLastCalledWith(true);

    host.ExpandVoiceOverlay();
    expect(mocks.setMinimized).toHaveBeenLastCalledWith(false);
    expect(mocks.requestExpandOverlay).toHaveBeenCalledTimes(1);

    const stopped = await host.RequestVoiceGuide(false);
    expect(stopped).toBe(true);
    expect(mocks.endRealtimeSession).toHaveBeenCalledWith('explicit');
    host.ngOnDestroy();
  });

  it('surfaces mic/start failures with a notification toast, tracks VoiceGuideConnecting$, and ends tour-launched voice on dismiss', async () => {
    mocks.mockTourEngine.IsSageVoiceGuideEnabled = true;
    const host = new ExplorerTourHost();
    const connectingStates: boolean[] = [];
    const sub = host.VoiceGuideConnecting$.subscribe((v) => connectingStates.push(v));

    // Simulate mic denial caught internally by RealtimeSessionRuntime (StartRealtimeSession resolves without activating)
    const deniedErr = new Error('Permission denied');
    deniedErr.name = 'NotAllowedError';
    mocks.startRealtimeSession.mockImplementationOnce(async () => {
      mocks.realtimeSession.LastStartError = deniedErr;
    });

    const failed = await host.RequestVoiceGuide(true);
    expect(failed).toBe(false);
    expect(connectingStates).toEqual([false, true, false]);
    expect(mocks.createSimpleNotification).toHaveBeenCalledWith(
      expect.stringContaining('Microphone permission'),
      'error',
      6000,
    );

    // Now start a tour and launch voice from the tour; dismissing the tour should close the tour-started voice session
    mocks.realtimeSession.LastStartError = null;
    const tourDef: TourDefinition = {
      ID: 'tour-voice-teardown',
      TourKey: 'voice.teardown',
      Name: 'Voice Teardown',
      Status: 'Active',
      Steps: [{ StepKey: 's1', Sequence: 1, StepType: 'Modal', Title: 'Welcome' }],
      Paths: [],
    };
    mocks.mockTourEngine.GetTourByKey.mockResolvedValueOnce(tourDef);
    const session = await host.StartTour('voice.teardown', { LaunchSource: 'Launcher' });
    expect(session).not.toBeNull();
    expect(await host.RequestVoiceGuide(true)).toBe(true);
    expect(mocks.endRealtimeSession).not.toHaveBeenCalled();

    await host.StopActiveTour('user');
    expect(mocks.endRealtimeSession).toHaveBeenCalledWith('explicit');

    // Dismissing a tour MID-CONNECT unwinds the in-flight realtime session with zero error toast (no hot mic)
    mocks.endRealtimeSession.mockClear();
    mocks.createSimpleNotification.mockClear();
    let resolveConnect!: () => void;
    mocks.startRealtimeSession.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          active$.next(true);
          resolveConnect = resolve;
        }),
    );
    mocks.mockTourEngine.GetTourByKey.mockResolvedValueOnce(tourDef);
    await host.StartTour('voice.teardown', { LaunchSource: 'Launcher' });
    const connectPromise = host.RequestVoiceGuide(true);
    await vi.waitFor(() => {
      expect(mocks.startRealtimeSession).toHaveBeenCalledTimes(3);
    });
    await host.StopActiveTour('user');
    resolveConnect();
    expect(await connectPromise).toBe(false);
    expect(mocks.endRealtimeSession).toHaveBeenCalledWith('explicit');
    expect(mocks.createSimpleNotification).not.toHaveBeenCalledWith(expect.anything(), 'error', expect.anything());

    // Completing a tour transfers ongoing call ownership so dismissing a *later* tour does not hang up the call
    mocks.endRealtimeSession.mockClear();
    active$.next(false);
    mocks.mockTourEngine.GetTourByKey.mockResolvedValueOnce(tourDef);
    const completedSession = await host.StartTour('voice.teardown', { LaunchSource: 'Launcher' });
    expect(await host.RequestVoiceGuide(true)).toBe(true);
    await completedSession!.CompleteCurrentStepAndFinish();
    expect(mocks.endRealtimeSession).not.toHaveBeenCalled();

    mocks.mockTourEngine.GetTourByKey.mockResolvedValueOnce(tourDef);
    await host.StartTour('voice.teardown', { LaunchSource: 'Launcher' });
    await host.StopActiveTour('user');
    expect(mocks.endRealtimeSession).not.toHaveBeenCalled();

    // Fallback agent resolution skips Pending/Disabled and Realtime-type co-agents
    active$.next(false);
    mocks.startRealtimeSession.mockClear();
    mocks.agents.splice(
      0,
      mocks.agents.length,
      { ID: 'agent-pending', Name: 'Sage', Status: 'Pending', TypeID: 'type-loop' },
      { ID: 'agent-coagent', Name: 'Realtime Co-Agent', Status: 'Active', TypeID: 'type-realtime' },
      { ID: 'agent-active', Name: 'Analyst', Status: 'Active', TypeID: 'type-loop' },
    );
    expect(await host.RequestVoiceGuide(true)).toBe(true);
    expect(mocks.startRealtimeSession.mock.calls[0][0]).toBe('agent-active');

    sub.unsubscribe();
    host.ngOnDestroy();
  });

  it('syncs active tour back to Visual when realtime ends externally and waits for in-flight step transition before launching voice', async () => {
    mocks.mockTourEngine.IsSageVoiceGuideEnabled = true;
    const host = new ExplorerTourHost();

    let resolveStep2Anchor!: (info: TourResolvedAnchorInfo) => void;
    const bridge: ITourAnchorDomBridge = {
      ResolveAnchor: vi.fn(
        (anchor) =>
          new Promise<TourResolvedAnchorInfo>((resolve) => {
            if (anchor.Key === 'step2.anchor') {
              resolveStep2Anchor = resolve;
            } else {
              resolve({ Found: true, Resolution: 'Registered', AnchorKey: anchor.Key });
            }
          }),
      ),
      GetVisibleAnchors: () => [],
    };
    host.AttachTourHostComponent(undefined, bridge);

    const snapshotStepKeys: Array<string | undefined> = [];
    host.AttachAgentBridge({
      RegisterGlobalTools: vi.fn(),
      RegisterSessionTools: vi.fn(),
      ClearSessionTools: vi.fn(),
      UpdateContextSnapshot: vi.fn((snapshot) => {
        snapshotStepKeys.push(snapshot.ActiveTour?.StepKey);
      }),
    });

    const twoStepTour: TourDefinition = {
      ID: 'tour-two-step',
      TourKey: 'voice.transition',
      Name: 'Transition Tour',
      Status: 'Active',
      Steps: [
        {
          StepKey: 'welcome',
          Sequence: 1,
          StepType: 'Modal',
          Title: 'Welcome',
          Completion: { Checks: [{ Type: 'NextButton' }] },
        },
        {
          StepKey: 'app-switcher',
          Sequence: 2,
          StepType: 'Spotlight',
          Title: 'App Switcher',
          Anchor: { Strategy: 'Registered', Key: 'step2.anchor' },
          Completion: { Checks: [{ Type: 'NextButton' }] },
        },
      ],
      Paths: [{ FromStepKey: 'welcome', ToStepKey: 'app-switcher' }],
    };
    mocks.mockTourEngine.GetTourByKey.mockResolvedValueOnce(twoStepTour);
    const session = await host.StartTour('voice.transition', { LaunchSource: 'Launcher' });
    expect(session).not.toBeNull();
    expect(session!.SessionView.CurrentStep?.StepKey).toBe('welcome');

    // Mirror ModalStepRenderer.OnPrimary(): RequestNext() followed synchronously by RequestVoiceGuide(true)
    session!.RequestNext();
    const voicePromise = host.RequestVoiceGuide(true);

    // Wait until TourSession enters the Step 1 -> Step 2 transition and awaits step2.anchor
    await vi.waitFor(() => {
      expect(resolveStep2Anchor).toBeTypeOf('function');
    });
    // StartRealtimeSession must wait for the step transition to finish instead of minting against Step 1
    expect(mocks.startRealtimeSession).not.toHaveBeenCalled();

    resolveStep2Anchor({ Found: true, Resolution: 'Registered', AnchorKey: 'step2.anchor' });
    expect(await voicePromise).toBe(true);
    expect(mocks.startRealtimeSession).toHaveBeenCalledTimes(1);
    expect(snapshotStepKeys[snapshotStepKeys.length - 1]).toBe('app-switcher');
    expect(session!.SessionView.GuideMode).toBe('Voice');
    expect(session!.SessionView.DirectorType).toBe('Voice');

    // Ending realtime externally (e.g. clicking red Stop voice guide in #tourSageBar) syncs TourSession back to Visual
    active$.next(false);
    expect(session!.SessionView.GuideMode).toBe('Visual');
    expect(session!.SessionView.DirectorType).toBe('Visual');

    await host.StopActiveTour('user');
    host.ngOnDestroy();
  });

  it('routes agent StartTour tool calls through ExplorerTourHost.StartTour so mj-tour-host renders the tour visibly in Voice mode during a live call', async () => {
    mocks.mockTourEngine.IsSageVoiceGuideEnabled = true;
    active$.next(true);

    const voiceTour: TourDefinition = {
      ID: 'tour-agent-start',
      TourKey: 'data.explorer',
      Name: 'Explore Data & Views',
      Status: 'Active',
      Steps: [{ StepKey: 'welcome', Sequence: 1, StepType: 'Modal', Title: 'Welcome to Data Explorer' }],
      Paths: [],
    };
    mocks.mockTourEngine.GetTourByKey.mockResolvedValue(voiceTour);
    mocks.mockTourEngine.GetTours.mockResolvedValue([voiceTour]);

    const host = new ExplorerTourHost();
    let mountedSession: TourSession | null = null;
    const hostStart = vi.fn(
      async (
        tour: string | TourDefinition,
        opts?: { GuideMode?: 'Visual' | 'Chat' | 'Voice'; LaunchSource?: string },
      ) => {
        const def = typeof tour === 'string' ? voiceTour : tour;
        mountedSession = new TourSession({
          Tour: def,
          Host: host,
          GuideMode: opts?.GuideMode ?? 'Visual',
          LaunchSource: (opts?.LaunchSource as 'Agent' | 'Launcher') ?? 'Agent',
          ProgressStore: new MemoryProgressStore(),
        });
        mountedSession.AttachDirector(opts?.GuideMode ?? 'Visual');
        return mountedSession.Start();
      },
    );
    const stubHostComponent: Pick<MJTourHostComponent, 'Start' | 'Stop' | 'ActiveSession' | 'ActiveDirectorToken'> = {
      Start: hostStart,
      Stop: vi.fn(async (reason?: string) => {
        await mountedSession?.Dismiss(reason);
      }),
      get ActiveSession() {
        return mountedSession;
      },
      ActiveDirectorToken: 'dir-token-1',
    };
    host.AttachTourHostComponent(stubHostComponent as MJTourHostComponent);

    const toolkit = await host.EnsureToolkit();
    const startTool = toolkit.GetGlobalTools().find((t) => t.Name === 'StartTour')!;
    const result = await startTool.Handler({ TourKey: 'data.explorer' });

    expect(result['Success']).toBe(true);
    expect(result['Mode']).toBe('Voice');
    expect(hostStart).toHaveBeenCalledTimes(1);
    expect(hostStart.mock.calls[0][1]).toMatchObject({
      GuideMode: 'Voice',
      LaunchSource: 'Agent',
    });
    expect(mountedSession).not.toBeNull();
    expect(mountedSession!.SessionView.GuideMode).toBe('Voice');
    expect(mocks.setMinimized).toHaveBeenCalledWith(true);

    // Calling agent StartTour again for the already-active TourKey deduplicates instead of creating a second run
    const duplicateRes = await startTool.Handler({ TourKey: 'data.explorer' });
    expect(duplicateRes['Success']).toBe(true);
    expect(duplicateRes['RunID']).toBe(result['RunID']);
    expect(hostStart).toHaveBeenCalledTimes(1);

    await host.StopActiveTour('user');
    host.ngOnDestroy();
  });

  it('preserves a tour-launched voice call and suppresses dismiss toast when switching tours, and coalesces concurrent StartTour calls', async () => {
    mocks.mockTourEngine.IsSageVoiceGuideEnabled = true;
    const tourA: TourDefinition = {
      ID: 'tour-a',
      TourKey: 'core.welcome',
      Name: 'Welcome Tour',
      Status: 'Active',
      Steps: [{ StepKey: 's1', Sequence: 1, StepType: 'Modal', Title: 'Welcome' }],
      Paths: [],
    };
    const tourB: TourDefinition = {
      ID: 'tour-b',
      TourKey: 'core.views-filters',
      Name: 'Explore Data & Views',
      Status: 'Active',
      Steps: [{ StepKey: 'de-welcome', Sequence: 1, StepType: 'Modal', Title: 'Welcome to Data Explorer' }],
      Paths: [],
    };
    mocks.mockTourEngine.GetTourByKey.mockImplementation(async (key: string) =>
      key === 'core.welcome' ? tourA : key === 'core.views-filters' ? tourB : null,
    );
    mocks.mockTourEngine.GetTours.mockResolvedValue([tourA, tourB]);

    const host = new ExplorerTourHost();
    let mountedSession: TourSession | null = null;
    const hostStart = vi.fn(
      async (
        tour: string | TourDefinition,
        opts?: { GuideMode?: 'Visual' | 'Chat' | 'Voice'; LaunchSource?: string },
      ) => {
        // Mirror MJTourHostComponent.Start(): dismiss the previous tour before mounting the new one
        if (mountedSession) {
          await mountedSession.Dismiss('replaced');
        }
        const def = typeof tour === 'string' ? (tour === 'core.welcome' ? tourA : tourB) : tour;
        mountedSession = new TourSession({
          Tour: def,
          Host: host,
          GuideMode: opts?.GuideMode ?? 'Visual',
          LaunchSource: (opts?.LaunchSource as 'Agent' | 'Launcher') ?? 'Launcher',
          ProgressStore: new MemoryProgressStore(),
        });
        mountedSession.AttachDirector(opts?.GuideMode ?? 'Visual');
        return mountedSession.Start();
      },
    );
    const stubHostComponent: Pick<
      MJTourHostComponent,
      'Start' | 'Stop' | 'SetGuideMode' | 'ActiveSession' | 'ActiveDirectorToken'
    > = {
      Start: hostStart,
      Stop: vi.fn(async (reason?: string) => {
        await mountedSession?.Dismiss(reason);
        mountedSession = null;
      }),
      SetGuideMode: vi.fn((mode) => mountedSession?.AttachDirector(mode) ?? null),
      get ActiveSession() {
        return mountedSession;
      },
      ActiveDirectorToken: 'dir-token-switch',
    };
    host.AttachTourHostComponent(stubHostComponent as MJTourHostComponent);

    // Start Tour A and launch Sage Voice Guide from the tour (voiceStartedByTour = true)
    const sessionA = await host.StartTour('core.welcome', { LaunchSource: 'Launcher' });
    expect(sessionA).not.toBeNull();
    expect(await host.RequestVoiceGuide(true)).toBe(true);

    mocks.endRealtimeSession.mockClear();
    mocks.createSimpleNotification.mockClear();

    // Concurrent StartTour calls for Tour B coalesce to a single start, preserve the live voice call,
    // and suppress the dismiss hint toast when Tour A is dismissed during replacement
    const [sessionB1, sessionB2] = await Promise.all([
      host.StartTour('core.views-filters', { LaunchSource: 'Agent', Mode: 'Voice' }),
      host.StartTour('core.views-filters', { LaunchSource: 'Agent', Mode: 'Voice' }),
    ]);
    expect(sessionB1).not.toBeNull();
    expect(sessionB2).toBe(sessionB1);
    expect(hostStart).toHaveBeenCalledTimes(2); // once for Tour A, once for Tour B
    expect(mocks.endRealtimeSession).not.toHaveBeenCalled();
    expect(mocks.createSimpleNotification).not.toHaveBeenCalled();

    // Explicitly dismissing Tour B later still closes the tour-launched voice session cleanly
    await host.StopActiveTour('user');
    expect(mocks.endRealtimeSession).toHaveBeenCalledWith('explicit');

    host.ngOnDestroy();
  });

  it('ends a tour-launched voice call on non-agent failed tour switches, hands off on agent failed switches, and formats NotFoundError/NotReadableError mic errors', async () => {
    mocks.mockTourEngine.IsSageVoiceGuideEnabled = true;
    const tourA: TourDefinition = {
      ID: 'tour-fail-a',
      TourKey: 'core.welcome',
      Name: 'Welcome Tour',
      Status: 'Active',
      Steps: [{ StepKey: 's1', Sequence: 1, StepType: 'Modal', Title: 'Welcome' }],
      Paths: [],
    };
    const tourB: TourDefinition = {
      ID: 'tour-fail-b',
      TourKey: 'core.broken',
      Name: 'Broken Tour',
      Status: 'Active',
      Steps: [{ StepKey: 'b1', Sequence: 1, StepType: 'Modal', Title: 'Broken' }],
      Paths: [],
    };
    mocks.mockTourEngine.GetTourByKey.mockImplementation(async (key: string) =>
      key === 'core.welcome' ? tourA : key === 'core.broken' ? tourB : null,
    );
    mocks.mockTourEngine.GetTours.mockResolvedValue([tourA, tourB]);

    const host = new ExplorerTourHost();
    let mountedSession: TourSession | null = null;
    const hostStart = vi.fn(
      async (
        tour: string | TourDefinition,
        opts?: { GuideMode?: 'Visual' | 'Chat' | 'Voice'; LaunchSource?: string },
      ) => {
        if (mountedSession) {
          await mountedSession.Dismiss('replaced');
          mountedSession = null;
        }
        const def = typeof tour === 'string' ? (tour === 'core.welcome' ? tourA : tourB) : tour;
        if (def.TourKey === 'core.broken') {
          return false;
        }
        mountedSession = new TourSession({
          Tour: def,
          Host: host,
          GuideMode: opts?.GuideMode ?? 'Visual',
          LaunchSource: (opts?.LaunchSource as 'Agent' | 'Launcher') ?? 'Launcher',
          ProgressStore: new MemoryProgressStore(),
        });
        mountedSession.AttachDirector(opts?.GuideMode ?? 'Visual');
        return mountedSession.Start();
      },
    );
    const stubHostComponent: Pick<
      MJTourHostComponent,
      'Start' | 'Stop' | 'SetGuideMode' | 'ActiveSession' | 'ActiveDirectorToken'
    > = {
      Start: hostStart,
      Stop: vi.fn(async (reason?: string) => {
        await mountedSession?.Dismiss(reason);
        mountedSession = null;
      }),
      SetGuideMode: vi.fn((mode) => mountedSession?.AttachDirector(mode) ?? null),
      get ActiveSession() {
        return mountedSession;
      },
      ActiveDirectorToken: 'dir-token-fail',
    };
    host.AttachTourHostComponent(stubHostComponent as MJTourHostComponent);

    // 1. Non-agent failed switch closes tour-launched voice call so the mic is not left open
    await host.StartTour('core.welcome', { LaunchSource: 'Launcher' });
    expect(await host.RequestVoiceGuide(true)).toBe(true);
    mocks.endRealtimeSession.mockClear();
    expect(await host.StartTour('core.broken', { LaunchSource: 'Launcher' })).toBeNull();
    expect(mocks.endRealtimeSession).toHaveBeenCalledWith('explicit');

    // 2. Agent-initiated failed switch preserves the call (handing off to normal overlay so Sage can explain)
    active$.next(false);
    await host.StartTour('core.welcome', { LaunchSource: 'Launcher' });
    expect(await host.RequestVoiceGuide(true)).toBe(true);
    mocks.endRealtimeSession.mockClear();
    expect(await host.StartTour('core.broken', { LaunchSource: 'Agent', Mode: 'Voice' })).toBeNull();
    expect(mocks.endRealtimeSession).not.toHaveBeenCalled();

    // 2b. Even if the replacement session mounts via SyncFromTourHostComponent and dismisses mid-Start(),
    // an agent-initiated switch defers teardown to handleFailedTourStartCleanup instead of hanging up early
    active$.next(false);
    await host.StartTour('core.welcome', { LaunchSource: 'Launcher' });
    expect(await host.RequestVoiceGuide(true)).toBe(true);
    mocks.endRealtimeSession.mockClear();
    hostStart.mockImplementationOnce(async () => {
      if (mountedSession) {
        await mountedSession.Dismiss('replaced');
      }
      mountedSession = new TourSession({
        Tour: tourB,
        Host: host,
        GuideMode: 'Voice',
        LaunchSource: 'Agent',
        ProgressStore: new MemoryProgressStore(),
      });
      mountedSession.AttachDirector('Voice');
      host.SyncFromTourHostComponent();
      await mountedSession.Dismiss('driver_aborted');
      mountedSession = null;
      return false;
    });
    expect(await host.StartTour('core.broken', { LaunchSource: 'Agent', Mode: 'Voice' })).toBeNull();
    expect(mocks.endRealtimeSession).not.toHaveBeenCalled();

    // 3. NotFoundError and NotReadableError surface clear microphone guidance
    active$.next(false);
    mocks.createSimpleNotification.mockClear();
    const notFoundErr = new Error('Requested device not found');
    notFoundErr.name = 'NotFoundError';
    mocks.startRealtimeSession.mockRejectedValueOnce(notFoundErr);
    expect(await host.RequestVoiceGuide(true)).toBe(false);
    expect(mocks.createSimpleNotification).toHaveBeenCalledWith(
      expect.stringContaining('No microphone was found'),
      'error',
      6000,
    );

    mocks.createSimpleNotification.mockClear();
    const busyErr = new Error('Could not start audio source');
    busyErr.name = 'NotReadableError';
    mocks.startRealtimeSession.mockRejectedValueOnce(busyErr);
    expect(await host.RequestVoiceGuide(true)).toBe(false);
    expect(mocks.createSimpleNotification).toHaveBeenCalledWith(
      expect.stringContaining('currently in use'),
      'error',
      6000,
    );

    host.ngOnDestroy();
  });

  it('emits PendingOffer$ on FirstVisit to Home, launches with Trigger on AcceptPendingOffer, and suppresses repeats on DismissPendingOffer', async () => {
    const homeFirstVisitTour: TourDefinition = {
      ID: 'tour-home-1',
      TourKey: 'home.welcome',
      Name: 'Home Welcome Tour',
      Description: 'Explore your Home workspace.',
      EstimatedMinutes: 2,
      ApplicationName: 'Home',
      CurrentVersionID: 'ver-home-1',
      Status: 'Active',
      DefaultGuideMode: 'Visual',
      RunInAuthenticatedHosts: true,
      AllowAgentActions: false,
      Steps: [
        {
          StepKey: 'welcome',
          Sequence: 1,
          StepType: 'Modal',
          Title: 'Welcome Home',
          Body: 'Start here.',
          Placement: 'center',
          Mode: 'Show',
          OnMissing: 'Center',
          IsOptional: false,
          Configuration: {},
          Completion: { Checks: [{ Type: 'NextButton' }] },
        },
      ],
      Paths: [],
      Triggers: [
        {
          ID: 'trig-home-1',
          TriggerType: 'FirstVisit',
          Delivery: 'Offer',
          Status: 'Active',
          Configuration: { ApplicationName: 'Home' },
        },
      ],
    };

    mocks.mockTourEngine.GetTours.mockResolvedValue([homeFirstVisitTour]);
    mocks.mockTourEngine.GetTourByKey.mockResolvedValue(homeFirstVisitTour);
    mocks.mockTourEngine.GetRuns.mockResolvedValue([]);

    const host = new ExplorerTourHost();
    let activeHostSession: TourSession | null = null;
    const stubHostComponent: Pick<MJTourHostComponent, 'Start' | 'Stop' | 'ActiveSession' | 'ActiveDirectorToken'> = {
      Start: vi.fn(async (tour: string | TourDefinition, opts?: { LaunchSource?: 'Trigger' | 'Launcher' }) => {
        const def = typeof tour === 'string' ? homeFirstVisitTour : tour;
        activeHostSession = new TourSession({
          Tour: def,
          Host: host,
          LaunchSource: opts?.LaunchSource ?? 'Launcher',
          ProgressStore: new MemoryProgressStore(),
        });
        activeHostSession.AttachDirector('Visual');
        return activeHostSession.Start();
      }),
      Stop: vi.fn(async (reason?: string) => {
        await activeHostSession?.Dismiss(reason);
      }),
      get ActiveSession() {
        return activeHostSession;
      },
      ActiveDirectorToken: null,
    };
    const seenOffers: Array<TourPendingOffer | null> = [];
    const sub = host.PendingOffer$.subscribe((offer) => seenOffers.push(offer));

    // Proactive triggers wait until mj-tour-host attaches, then publish PendingOffer$
    host.AttachTourHostComponent(stubHostComponent as MJTourHostComponent);
    await vi.waitFor(() => {
      expect(seenOffers[seenOffers.length - 1]).not.toBeNull();
    });

    const latestOffer = seenOffers[seenOffers.length - 1];
    expect(latestOffer).toEqual({
      TourKey: 'home.welcome',
      Title: 'Home Welcome Tour',
      Description: 'Explore your Home workspace.',
      EstimatedMinutes: 2,
      StepCount: 1,
      Delivery: 'Offer',
    });

    // Accepting clears PendingOffer$ and launches with LaunchSource = 'Trigger'
    const session = await host.AcceptPendingOffer('home.welcome');
    expect(session).not.toBeNull();
    expect(session?.GetRunRecord().LaunchSource).toBe('Trigger');
    expect(seenOffers[seenOffers.length - 1]).toBeNull();

    await host.StopActiveTour('done');

    // Dismissing an offer clears it without showing a toast and suppresses repeat offers in the same session
    mocks.createSimpleNotification.mockClear();
    host.DismissPendingOffer('home.welcome');
    expect(mocks.createSimpleNotification).not.toHaveBeenCalled();
    await host.EvaluateProactiveTriggers();
    expect(seenOffers[seenOffers.length - 1]).toBeNull();

    sub.unsubscribe();
    host.ngOnDestroy();
  });

  it('GetAllToursByApplication groups eligible tours by app (active app, Core Workspace, alphabetical) with completion badges', async () => {
    mocks.tokenServices.set(ApplicationManager, {
      ActiveApp: activeApp$.asObservable(),
      GetAllApps: () => [
        { ID: 'app-home', Name: 'Home' },
        { ID: 'app-admin', Name: 'Admin' },
        { ID: 'app-sales', Name: 'Sales' },
      ],
      GetAppById: (id: string) =>
        [
          { ID: 'app-home', Name: 'Home' },
          { ID: 'app-admin', Name: 'Admin' },
          { ID: 'app-sales', Name: 'Sales' },
        ].find((a) => a.ID === id),
      GetAppByName: (name: string) =>
        [
          { ID: 'app-home', Name: 'Home' },
          { ID: 'app-admin', Name: 'Admin' },
          { ID: 'app-sales', Name: 'Sales' },
        ].find((a) => a.Name === name),
      GetActiveApp: () => ({ ID: 'app-home', Name: 'Home' }),
    });

    const makeTour = (tourKey: string, name: string, appName?: string): TourDefinition => ({
      ID: `id-${tourKey}`,
      TourKey: tourKey,
      Name: name,
      ApplicationName: appName ?? null,
      CurrentVersionID: `ver-${tourKey}`,
      Status: 'Active',
      DefaultGuideMode: 'Visual',
      RunInAuthenticatedHosts: true,
      AllowAgentActions: false,
      Steps: [
        {
          StepKey: 's1',
          Sequence: 1,
          StepType: 'Modal',
          Title: 'Step 1',
          Body: 'Body',
          Placement: 'center',
          Mode: 'Show',
          OnMissing: 'Center',
          IsOptional: false,
          Configuration: {},
          Completion: { Checks: [{ Type: 'NextButton' }] },
        },
      ],
      Paths: [],
    });

    const tours: TourDefinition[] = [
      makeTour('sales.deals', 'Sales Pipeline'),
      makeTour('home.start', 'Home Basics', 'Home'),
      makeTour('core.omnibar', 'Workspace Omnibar'),
      makeTour('admin.roles', 'Role Setup', 'Admin'),
    ];
    // Give sales.deals a StartLocation.ApplicationName instead of ApplicationName
    tours[0].StartLocation = { ApplicationName: 'Sales' };

    mocks.mockTourEngine.GetTours.mockResolvedValue(tours);
    mocks.mockTourEngine.GetRuns.mockResolvedValue([
      {
        RunID: 'run-1',
        TourID: 'id-home.start',
        TourKey: 'home.start',
        TourVersionID: 'ver-home.start',
        Status: 'Completed',
        LaunchSource: 'Launcher',
        GuideMode: 'Visual',
        DirectorType: 'Visual',
        CurrentStepKey: null,
        StartedAt: '2026-11-24T09:58:00.000Z',
        CompletedAt: '2026-11-24T10:00:00.000Z',
        GoalMetAt: '2026-11-24T10:00:00.000Z',
        PathTaken: ['s1'],
        Steps: [],
        IsHoldout: false,
      },
      {
        RunID: 'run-2',
        TourID: 'id-sales.deals',
        TourKey: 'sales.deals',
        TourVersionID: 'ver-sales.deals',
        Status: 'In Progress',
        LaunchSource: 'Launcher',
        GuideMode: 'Visual',
        DirectorType: 'Visual',
        CurrentStepKey: 's1',
        StartedAt: '2026-11-24T10:05:00.000Z',
        PathTaken: ['s1'],
        Steps: [],
        IsHoldout: false,
      },
    ]);

    const host = new ExplorerTourHost();
    const groups = await host.GetAllToursByApplication();

    expect(groups.map((g) => g.ApplicationName)).toEqual([
      'Home',
      'Core Workspace',
      'Admin',
      'Sales',
    ]);
    expect(groups[0].Tours[0]).toMatchObject({
      Completed: true,
      InProgress: false,
      CompletedAt: '2026-11-24T10:00:00.000Z',
    });
    expect(groups[1].Tours[0]).toMatchObject({ Completed: false, InProgress: false });
    expect(groups[3].Tours[0]).toMatchObject({ Completed: false, InProgress: true });

    host.ngOnDestroy();
  });

  it('Navigate short-circuits immediately without calling SwitchToApp when already on target app and DriverClass', async () => {
    const host = new ExplorerTourHost();
    config$.next({
      tabs: [
        {
          id: 'tab-home',
          applicationId: 'app-home',
          configuration: { driverClass: 'HomeDashboard' },
        },
      ],
      activeTabId: 'tab-home',
    });

    const okSame = await host.Navigate({ ApplicationID: 'app-home', DriverClass: 'HomeDashboard' });
    expect(okSame).toBe(true);
    expect(mocks.switchToApp).not.toHaveBeenCalled();

    // Changing DriverClass or passing QueryParams must still invoke SwitchToApp
    const okQuery = await host.Navigate({
      ApplicationID: 'app-home',
      DriverClass: 'HomeDashboard',
      QueryParams: { filter: 'active' },
    });
    expect(okQuery).toBe(true);
    expect(mocks.switchToApp).toHaveBeenCalledTimes(1);

    host.ngOnDestroy();
  });

  it('blocks RequireOpenRecord tours when no record is open, allows with an open record or TourOverride, and passes EligibleTourKeys to mj-tour-host', async () => {
    mocks.createSimpleNotification.mockClear();
    const recordTour: TourDefinition = {
      ID: 'tour-records',
      TourKey: 'core.records',
      Name: 'Working with a Record',
      Status: 'Active',
      StartLocation: { RequireOpenRecord: true },
      Steps: [{ StepKey: 's1', Sequence: 10, StepType: 'Modal', Title: 'Record step' }],
      Paths: [],
    };
    const restrictedTour: TourDefinition = {
      ID: 'tour-lists',
      TourKey: 'lists.create-refresh',
      Name: 'Lists Tour',
      ApplicationName: 'Lists',
      Status: 'Active',
      Steps: [{ StepKey: 's1', Sequence: 10, StepType: 'Modal', Title: 'Lists' }],
      Paths: [],
    };
    mocks.mockTourEngine.GetTourByKey.mockResolvedValue(recordTour);
    mocks.mockTourEngine.GetTours.mockResolvedValue([recordTour, restrictedTour]);
    mocks.mockTourEngine.GetRuns.mockResolvedValue([]);

    config$.next({
      tabs: [{ id: 'tab-home', applicationId: 'app-home', configuration: {} }],
      activeTabId: 'tab-home',
    });

    const host = new ExplorerTourHost();
    const blocked = await host.StartTour('core.records', { LaunchSource: 'Launcher' });
    expect(blocked).toBeNull();
    expect(mocks.createSimpleNotification).toHaveBeenCalledWith(
      'Open any record to start this tour.',
      'info',
      4000,
    );

    const capturedOptions: Array<{ EligibleTourKeys?: ReadonlySet<string> }> = [];
    const hostStart = vi.fn(
      async (_tour: string | TourDefinition, opts?: { EligibleTourKeys?: ReadonlySet<string> }) => {
        if (opts) {
          capturedOptions.push(opts);
        }
        return true;
      },
    );
    const stubHostComponent: Pick<MJTourHostComponent, 'Start' | 'ActiveSession' | 'ActiveDirectorToken'> = {
      Start: hostStart,
      ActiveSession: null,
      ActiveDirectorToken: null,
    };
    host.AttachTourHostComponent(stubHostComponent as MJTourHostComponent);

    // TourOverride bypasses RequireOpenRecord (for Tour Studio preview) and passes filtered EligibleTourKeys
    await host.StartTour('core.records', { TourOverride: recordTour });
    expect(hostStart).toHaveBeenCalledTimes(1);
    expect(capturedOptions[0].EligibleTourKeys?.has('core.records')).toBe(true);
    expect(capturedOptions[0].EligibleTourKeys?.has('lists.create-refresh')).toBe(false);

    host.ngOnDestroy();
  });

  it('opens fallback user record for RequireOpenRecord tours with EntityName/RecordId and preserves an already-open record', async () => {
    mocks.openEntityRecord.mockClear();
    mocks.createSimpleNotification.mockClear();
    const recordTourWithFallback: TourDefinition = {
      ID: 'tour-records',
      TourKey: 'core.records',
      Name: 'Working with a Record',
      Status: 'Active',
      StartLocation: {
        RequireOpenRecord: true,
        EntityName: 'MJ: Users',
        RecordId: '{{Context.User.ID}}',
      },
      Steps: [{ StepKey: 's1', Sequence: 10, StepType: 'Modal', Title: 'Record step' }],
      Paths: [],
    };
    mocks.mockTourEngine.GetTourByKey.mockResolvedValue(recordTourWithFallback);
    mocks.mockTourEngine.GetTours.mockResolvedValue([recordTourWithFallback]);

    const navSvc = mocks.tokenServices.get(NavigationService) as {
      OpenEntityRecord: ReturnType<typeof vi.fn>;
    };
    navSvc.OpenEntityRecord = vi.fn((entityName: string, key: { ToURLSegment: () => string }) => {
      mocks.openEntityRecord(entityName, key);
      resourceLoaded$.next({ ResourceType: 'Records', RecordId: key.ToURLSegment() });
    });

    config$.next({
      tabs: [{ id: 'tab-home', applicationId: 'app-home', configuration: {} }],
      activeTabId: 'tab-home',
    });

    const host = new ExplorerTourHost();
    const session = await host.StartTour('core.records', { LaunchSource: 'Launcher' });
    expect(session).not.toBeNull();
    expect(mocks.openEntityRecord).toHaveBeenCalledTimes(1);
    expect(mocks.openEntityRecord.mock.calls[0][0]).toBe('MJ: Users');
    expect(host.GetCurrentLocation().EntityName).toBe('MJ: Users');
    expect(host.GetCurrentLocation().RecordId).toBe('user-1');

    // When a record is already open, do not navigate away to MJ: Users
    mocks.openEntityRecord.mockClear();
    config$.next({
      tabs: [
        {
          id: 'tab-rec',
          applicationId: 'app-home',
          resourceRecordId: 'agent-99',
          configuration: { Entity: 'AI Agents', recordId: 'agent-99' },
        },
      ],
      activeTabId: 'tab-rec',
    });
    const session2 = await host.StartTour('core.records', { LaunchSource: 'Launcher' });
    expect(session2).not.toBeNull();
    expect(mocks.openEntityRecord).not.toHaveBeenCalled();
    expect(host.GetCurrentLocation().EntityName).toBe('AI Agents');

    host.ngOnDestroy();
  });

  it('defers proactive triggers until mj-tour-host attaches and closes cleanly without a toast on user dismiss', async () => {
    mocks.createSimpleNotification.mockClear();
    const welcomeTour: TourDefinition = {
      ID: 'tour-welcome',
      TourKey: 'core.welcome',
      Name: 'Welcome to MemberJunction',
      Status: 'Active',
      Priority: 100,
      Steps: [{ StepKey: 's1', Sequence: 1, StepType: 'Modal', Title: 'Welcome' }],
      Paths: [],
      Triggers: [
        {
          TriggerType: 'FirstVisit',
          Delivery: 'Auto',
          Status: 'Active',
          Configuration: { Application: 'Home' },
        },
      ],
    };
    mocks.mockTourEngine.GetTours.mockResolvedValue([welcomeTour]);
    mocks.mockTourEngine.GetTourByKey.mockResolvedValue(welcomeTour);
    mocks.mockTourEngine.GetRuns.mockResolvedValue([]);

    const host = new ExplorerTourHost();
    // Early boot evaluation before mj-tour-host attaches must be a no-op (must not start headless or burn budget)
    await host.EvaluateProactiveTriggers();
    expect(mocks.mockTourEngine.GetTours).not.toHaveBeenCalled();

    let createdSession: TourSession | null = null;
    const hostStart = vi.fn(async (tour: string | TourDefinition) => {
      const def = typeof tour === 'string' ? welcomeTour : tour;
      createdSession = new TourSession({
        Tour: def,
        Host: host,
        ProgressStore: new MemoryProgressStore(),
      });
      createdSession.AttachDirector('Visual');
      return createdSession.Start();
    });
    const stubHostComponent: Pick<MJTourHostComponent, 'Start' | 'Stop' | 'ActiveSession' | 'ActiveDirectorToken'> = {
      Start: hostStart,
      Stop: vi.fn(async (reason?: string) => {
        await createdSession?.Dismiss(reason);
      }),
      get ActiveSession() {
        return createdSession;
      },
      ActiveDirectorToken: null,
    };

    host.AttachTourHostComponent(stubHostComponent as MJTourHostComponent);
    await vi.waitFor(() => {
      expect(hostStart).toHaveBeenCalledTimes(1);
    });

    // User dismissing the tour closes cleanly without showing a sticky hint toast
    await host.StopActiveTour('user');
    expect(mocks.createSimpleNotification).not.toHaveBeenCalled();

    host.ngOnDestroy();
  });

  describe('Opt-out & dismissal persistence', () => {
    function makeOfferTour(tourKey: string, delivery: 'Offer' | 'Beacon' = 'Offer'): TourDefinition {
      return {
        ID: `tour-${tourKey}`,
        TourKey: tourKey,
        Name: `Tour ${tourKey}`,
        Status: 'Active',
        Priority: 100,
        Steps: [{ StepKey: 's1', Sequence: 1, StepType: 'Modal', Title: 'Step 1' }],
        Paths: [],
        Triggers: [
          {
            TriggerType: 'FirstVisit',
            Delivery: delivery,
            Status: 'Active',
            Configuration: { Application: 'Home' },
          },
        ],
      };
    }

    function attachStubHost(host: ExplorerTourHost): void {
      const stubHostComponent: Pick<MJTourHostComponent, 'Start' | 'ActiveSession' | 'ActiveDirectorToken'> = {
        Start: vi.fn(async () => true),
        ActiveSession: null,
        ActiveDirectorToken: null,
      };
      host.AttachTourHostComponent(stubHostComponent as MJTourHostComponent);
    }

    it('Bug 1: awaits UserInfoEngine.Config on cold load and fails closed when UserInfoEngine fails or is not loaded', async () => {
      const offerTour = makeOfferTour('core.welcome', 'Offer');
      mocks.mockTourEngine.GetTours.mockResolvedValue([offerTour]);
      mocks.mockTourEngine.GetRuns.mockResolvedValue([]);

      // Cold start: UserInfoEngine is not yet loaded, then finishes loading with OffersEnabled: false
      let persistedRaw: string | undefined = undefined;
      mocks.mockUserInfoEngine.Loaded = false;
      mocks.mockUserInfoEngine.GetSetting.mockImplementation(() => persistedRaw);
      let resolveConfig!: () => void;
      mocks.mockUserInfoEngine.Config.mockImplementationOnce(
        () =>
          new Promise<void>((resolve) => {
            resolveConfig = () => {
              persistedRaw = JSON.stringify({
                OffersEnabled: false,
                PreferredGuideMode: 'Visual',
                ShowBeacons: true,
              });
              mocks.mockUserInfoEngine.Loaded = true;
              resolve();
            };
          }),
      );

      const host = new ExplorerTourHost();
      const observedOffers: Array<TourPendingOffer | null> = [];
      const sub = host.PendingOffer$.subscribe((offer) => observedOffers.push(offer));
      attachStubHost(host);

      // Attach triggers EvaluateProactiveTriggers which must wait for UserInfoEngine.Config
      expect(mocks.mockUserInfoEngine.Config).toHaveBeenCalledTimes(1);
      expect(observedOffers.every((o) => o === null)).toBe(true);

      resolveConfig();
      await vi.waitFor(() => {
        expect(mocks.mockTourEngine.GetTours).toHaveBeenCalledTimes(1);
      });
      await new Promise((r) => setTimeout(r, 10));

      expect(observedOffers.every((o) => o === null)).toBe(true);
      expect(host.GetPreferences().OffersEnabled).toBe(false);
      sub.unsubscribe();
      host.ngOnDestroy();

      // Fail-closed when UserInfoEngine.Config rejects (isolated settlement + verifies GetTours never reached)
      mocks.mockTourEngine.GetTours.mockClear();
      mocks.mockUserInfoEngine.Loaded = false;
      mocks.mockUserInfoEngine.GetSetting.mockReturnValue(undefined);
      let rejectConfig!: (err: Error) => void;
      mocks.mockUserInfoEngine.Config.mockImplementationOnce(
        () =>
          new Promise<void>((_resolve, reject) => {
            rejectConfig = reject;
          }),
      );
      const hostReject = new ExplorerTourHost();
      const rejectState: { offer: TourPendingOffer | null } = { offer: null };
      const rejectSub = hostReject.PendingOffer$.subscribe((o) => (rejectState.offer = o));
      attachStubHost(hostReject);
      rejectConfig(new Error('Network down'));
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.mockTourEngine.GetTours).not.toHaveBeenCalled();
      expect(rejectState.offer).toBeNull();
      rejectSub.unsubscribe();
      hostReject.ngOnDestroy();

      // Fail-closed when Config resolves but engine.Loaded remains false
      mocks.mockTourEngine.GetTours.mockClear();
      mocks.mockUserInfoEngine.Loaded = false;
      mocks.mockUserInfoEngine.Config.mockResolvedValue(undefined);
      const hostUnloaded = new ExplorerTourHost();
      const unloadedState: { offer: TourPendingOffer | null } = { offer: null };
      const unloadedSub = hostUnloaded.PendingOffer$.subscribe((o) => (unloadedState.offer = o));
      attachStubHost(hostUnloaded);
      await new Promise((r) => setTimeout(r, 20));
      expect(mocks.mockTourEngine.GetTours).not.toHaveBeenCalled();
      expect(unloadedState.offer).toBeNull();
      unloadedSub.unsubscribe();
      hostUnloaded.ngOnDestroy();

      // EnsurePreferencesLoaded hydrates and emits loaded preferences
      mocks.mockUserInfoEngine.Loaded = true;
      mocks.mockUserInfoEngine.GetSetting.mockReturnValue(
        JSON.stringify({ OffersEnabled: false, PreferredGuideMode: 'Chat', ShowBeacons: false }),
      );
      const hostHydrate = new ExplorerTourHost();
      const loaded = await hostHydrate.EnsurePreferencesLoaded();
      expect(loaded).toEqual({
        OffersEnabled: false,
        PreferredGuideMode: 'Chat',
        ShowBeacons: false,
      });

      hostHydrate.ngOnDestroy();
    });

    it('Bug 2: DismissPendingOffer persists DismissedTourKeys across fresh ExplorerTourHost instances and ResetDismissedOffers restores them', async () => {
      const offerTour = makeOfferTour('core.welcome', 'Offer');
      mocks.mockTourEngine.GetTours.mockResolvedValue([offerTour]);
      mocks.mockTourEngine.GetRuns.mockResolvedValue([]);

      let storedJson: string | undefined = undefined;
      mocks.mockUserInfoEngine.GetSetting.mockImplementation(() => storedJson);
      mocks.mockUserInfoEngine.SetSetting.mockImplementation(async (_key: string, value: string) => {
        storedJson = value;
        return true;
      });

      const host1 = new ExplorerTourHost();
      let latestOffer1: TourPendingOffer | null = null;
      const sub1 = host1.PendingOffer$.subscribe((o) => (latestOffer1 = o));
      attachStubHost(host1);
      await vi.waitFor(() => {
        expect(latestOffer1?.TourKey).toBe('core.welcome');
      });

      host1.DismissPendingOffer();
      expect(latestOffer1).toBeNull();
      expect(host1.GetPreferences().DismissedTourKeys).toEqual(['core.welcome']);
      await vi.waitFor(() => {
        expect(storedJson).toBeDefined();
      });
      expect(JSON.parse(storedJson!).DismissedTourKeys).toEqual(['core.welcome']);

      // Simulate page reload with a brand-new ExplorerTourHost instance reading persisted settings
      mocks.mockTourEngine.GetTours.mockClear();
      const host2 = new ExplorerTourHost();
      let latestOffer2: TourPendingOffer | null = null;
      const sub2 = host2.PendingOffer$.subscribe((o) => (latestOffer2 = o));
      attachStubHost(host2);
      await vi.waitFor(() => {
        expect(mocks.mockTourEngine.GetTours).toHaveBeenCalledTimes(1);
      });
      // Let evaluation settle and confirm dismissed tour stays suppressed
      await Promise.resolve();
      expect(latestOffer2).toBeNull();
      expect(host2.GetPreferences().DismissedTourKeys).toEqual(['core.welcome']);

      // ResetDismissedOffers clears both in-memory suppression and persisted DismissedTourKeys
      host2.ResetDismissedOffers();
      expect(host2.GetPreferences().DismissedTourKeys).toBeUndefined();
      await vi.waitFor(() => {
        expect(JSON.parse(storedJson!).DismissedTourKeys).toBeUndefined();
      });

      await host2.EvaluateProactiveTriggers();
      await vi.waitFor(() => {
        expect(latestOffer2?.TourKey).toBe('core.welcome');
      });

      sub1.unsubscribe();
      sub2.unsubscribe();
      host1.ngOnDestroy();
      host2.ngOnDestroy();
    });

    it('Bug 3: SavePreferences persists immediately via SetSetting, caches against stale reads while in flight, and rolls back cache on save failure', async () => {
      let storedJson: string | undefined = JSON.stringify({
        OffersEnabled: true,
        PreferredGuideMode: 'Visual',
        ShowBeacons: true,
      });
      mocks.mockUserInfoEngine.GetSetting.mockImplementation(() => storedJson);

      const pendingResolvers: Array<() => void> = [];
      const savedPayloads: string[] = [];
      mocks.mockUserInfoEngine.SetSetting.mockImplementation(
        (_key: string, value: string) =>
          new Promise<boolean>((resolve) => {
            pendingResolvers.push(() => {
              savedPayloads.push(value);
              storedJson = value;
              resolve(true);
            });
          }),
      );

      const host = new ExplorerTourHost();
      host.SavePreferences({
        OffersEnabled: false,
        PreferredGuideMode: 'Visual',
        ShowBeacons: true,
      });

      // Immediate SetSetting used instead of SetSettingDebounced
      expect(mocks.mockUserInfoEngine.SetSettingDebounced).not.toHaveBeenCalled();
      expect(mocks.mockUserInfoEngine.SetSetting).toHaveBeenCalledTimes(1);

      // Immediate read 1ms later while SetSetting is still in flight returns newly saved value
      expect(host.GetPreferences().OffersEnabled).toBe(false);

      // Second rapid toggle queues cleanly behind the first write
      host.SavePreferences({
        OffersEnabled: false,
        PreferredGuideMode: 'Visual',
        ShowBeacons: false,
      });
      expect(host.GetPreferences().ShowBeacons).toBe(false);

      // Complete both writes in order
      await vi.waitFor(() => expect(pendingResolvers.length).toBe(1));
      pendingResolvers[0]();
      await vi.waitFor(() => expect(pendingResolvers.length).toBe(2));
      pendingResolvers[1]();
      await vi.waitFor(() => expect(savedPayloads.length).toBe(2));

      expect(JSON.parse(savedPayloads[0]).ShowBeacons).toBe(true);
      expect(JSON.parse(savedPayloads[1]).ShowBeacons).toBe(false);

      // Failed SetSetting logs error and rolls back stale override cache
      mocks.logError.mockClear();
      mocks.mockUserInfoEngine.SetSetting.mockResolvedValueOnce(false);
      host.SavePreferences({
        OffersEnabled: true,
        PreferredGuideMode: 'Visual',
        ShowBeacons: true,
      });
      await vi.waitFor(() => expect(mocks.logError).toHaveBeenCalled());
      expect(host.GetPreferences().OffersEnabled).toBe(false);
      expect(host.GetPreferences().ShowBeacons).toBe(false);

      host.ngOnDestroy();
    });

    it('Bug 4: ShowBeacons: false clears an active Beacon offer and OffersEnabled: false clears an active Offer independently', async () => {
      const beaconTour = makeOfferTour('core.beacon', 'Beacon');
      const offerTour = makeOfferTour('core.offer', 'Offer');

      let storedJson: string | undefined = undefined;
      mocks.mockUserInfoEngine.GetSetting.mockImplementation(() => storedJson);
      mocks.mockUserInfoEngine.SetSetting.mockImplementation(async (_key: string, value: string) => {
        storedJson = value;
        return true;
      });

      // 1. Active Beacon offer: OffersEnabled: false leaves it; ShowBeacons: false clears it
      mocks.mockTourEngine.GetTours.mockResolvedValue([beaconTour]);
      mocks.mockTourEngine.GetRuns.mockResolvedValue([]);

      const beaconHost = new ExplorerTourHost();
      const beaconState: { offer: TourPendingOffer | null } = { offer: null };
      const bSub = beaconHost.PendingOffer$.subscribe((o) => (beaconState.offer = o));
      attachStubHost(beaconHost);
      await vi.waitFor(() => {
        expect(beaconState.offer?.Delivery).toBe('Beacon');
      });

      beaconHost.SavePreferences({
        OffersEnabled: false,
        PreferredGuideMode: 'Visual',
        ShowBeacons: true,
      });
      expect(beaconState.offer?.Delivery).toBe('Beacon');

      beaconHost.SavePreferences({
        OffersEnabled: false,
        PreferredGuideMode: 'Visual',
        ShowBeacons: false,
      });
      expect(beaconState.offer).toBeNull();
      await vi.waitFor(() => {
        expect(storedJson).toBeDefined();
        expect(JSON.parse(storedJson!).ShowBeacons).toBe(false);
      });

      // 2. Active Offer: ShowBeacons: false leaves it; OffersEnabled: false clears it
      storedJson = undefined;
      mocks.mockTourEngine.GetTours.mockResolvedValue([offerTour]);

      const offerHost = new ExplorerTourHost();
      const offerState: { offer: TourPendingOffer | null } = { offer: null };
      const oSub = offerHost.PendingOffer$.subscribe((o) => (offerState.offer = o));
      attachStubHost(offerHost);
      await vi.waitFor(() => {
        expect(offerState.offer?.Delivery).toBe('Offer');
      });

      offerHost.SavePreferences({
        OffersEnabled: true,
        PreferredGuideMode: 'Visual',
        ShowBeacons: false,
      });
      expect(offerState.offer?.Delivery).toBe('Offer');

      offerHost.SavePreferences({
        OffersEnabled: false,
        PreferredGuideMode: 'Visual',
        ShowBeacons: false,
      });
      expect(offerState.offer).toBeNull();

      bSub.unsubscribe();
      oSub.unsubscribe();
      beaconHost.ngOnDestroy();
      offerHost.ngOnDestroy();
    });

    it('preserves previously persisted opt-outs and dismissals when an edit occurs during cold boot before hydration', async () => {
      let storedJson: string | undefined = undefined;
      mocks.mockUserInfoEngine.Loaded = false;
      mocks.mockUserInfoEngine.GetSetting.mockImplementation(() => storedJson);
      mocks.mockUserInfoEngine.Config.mockImplementationOnce(async () => {
        mocks.mockUserInfoEngine.Loaded = true;
        storedJson = JSON.stringify({
          OffersEnabled: false,
          PreferredGuideMode: 'Chat',
          ShowBeacons: true,
          DismissedTourKeys: ['core.welcome'],
        });
      });
      mocks.mockUserInfoEngine.SetSetting.mockImplementation(async (_key: string, value: string) => {
        storedJson = value;
        return true;
      });

      const host = new ExplorerTourHost();
      host.SavePreferences({ ...host.GetPreferences(), ShowBeacons: false });
      host.SavePreferences({ ...host.GetPreferences(), PreferredGuideMode: 'Voice' });

      await vi.waitFor(() => {
        expect(mocks.mockUserInfoEngine.SetSetting).toHaveBeenCalledTimes(2);
      });
      expect(JSON.parse(storedJson!)).toMatchObject({
        OffersEnabled: false,
        PreferredGuideMode: 'Voice',
        ShowBeacons: false,
        DismissedTourKeys: ['core.welcome'],
      });
      expect(host.GetPreferences()).toMatchObject({
        OffersEnabled: false,
        PreferredGuideMode: 'Voice',
        ShowBeacons: false,
        DismissedTourKeys: ['core.welcome'],
      });

      host.ngOnDestroy();
    });

    it('rejects stale dismissals and refreshes Preferences$ on synchronous user change, and fails closed if readiness drops during GetTours', async () => {
      const md = Metadata.Provider;
      const originalUser = md.CurrentUser;
      const offerTour = makeOfferTour('core.welcome', 'Offer');
      mocks.mockTourEngine.GetTours.mockResolvedValue([offerTour]);
      mocks.mockTourEngine.GetRuns.mockResolvedValue([]);

      const host = new ExplorerTourHost();
      const offerState: { offer: TourPendingOffer | null } = { offer: null };
      const sub = host.PendingOffer$.subscribe((o) => (offerState.offer = o));

      try {
        mocks.mockUserInfoEngine.GetSetting.mockReturnValue(
          JSON.stringify({ OffersEnabled: true, PreferredGuideMode: 'Visual', ShowBeacons: true }),
        );
        attachStubHost(host);
        await vi.waitFor(() => {
          expect(offerState.offer?.TourKey).toBe('core.welcome');
        });
        const oldKey = offerState.offer!.TourKey;

        // Switching CurrentUser on the same provider rejects stale dismissal for old user
        Object.assign(md, { CurrentUser: { ID: 'user-2', UserRoles: [] } });
        mocks.mockUserInfoEngine.GetSetting.mockReturnValue(
          JSON.stringify({ OffersEnabled: false, PreferredGuideMode: 'Chat', ShowBeacons: false }),
        );
        host.DismissPendingOffer(oldKey);
        expect(mocks.mockUserInfoEngine.SetSetting).not.toHaveBeenCalled();

        // Synchronous GetPreferences() after another user switch also refreshes Preferences$
        Object.assign(md, { CurrentUser: { ID: 'user-3', UserRoles: [] } });
        mocks.mockUserInfoEngine.GetSetting.mockReturnValue(
          JSON.stringify({ OffersEnabled: true, PreferredGuideMode: 'Voice', ShowBeacons: true }),
        );
        expect(host.GetPreferences().PreferredGuideMode).toBe('Voice');
        let latestEmittedMode: string | undefined;
        host.Preferences$.subscribe((p) => (latestEmittedMode = p.PreferredGuideMode)).unsubscribe();
        expect(latestEmittedMode).toBe('Voice');

        // Proactive evaluation fails closed if UserInfoEngine becomes unloaded during GetTours()
        const hostUnloadMidEval = new ExplorerTourHost();
        const midState: { offer: TourPendingOffer | null } = { offer: null };
        const midSub = hostUnloadMidEval.PendingOffer$.subscribe((o) => (midState.offer = o));
        mocks.mockUserInfoEngine.Loaded = true;
        mocks.mockTourEngine.GetTours.mockImplementationOnce(async () => {
          mocks.mockUserInfoEngine.Loaded = false;
          return [offerTour];
        });
        attachStubHost(hostUnloadMidEval);
        await new Promise((r) => setTimeout(r, 20));
        expect(midState.offer).toBeNull();
        midSub.unsubscribe();
        hostUnloadMidEval.ngOnDestroy();
      } finally {
        Object.assign(md, { CurrentUser: originalUser });
        sub.unsubscribe();
        host.ngOnDestroy();
      }
    });

    it('resets pending offers and coordinator state on same-provider CurrentUser change and ignores stale user writes', async () => {
      const md = Metadata.Provider;
      const originalUser = md.CurrentUser;
      const offerTour = makeOfferTour('core.welcome', 'Offer');
      mocks.mockTourEngine.GetTours.mockResolvedValue([offerTour]);
      mocks.mockTourEngine.GetRuns.mockResolvedValue([]);

      let resolveSlowSave!: () => void;
      mocks.mockUserInfoEngine.SetSetting.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            resolveSlowSave = () => resolve(true);
          }),
      );

      const host = new ExplorerTourHost();
      const offerState: { offer: TourPendingOffer | null } = { offer: null };
      const sub = host.PendingOffer$.subscribe((o) => (offerState.offer = o));

      try {
        host.SetProvider(md);
        attachStubHost(host);
        await vi.waitFor(() => {
          expect(offerState.offer?.TourKey).toBe('core.welcome');
        });

        // Switch CurrentUser on the SAME provider instance to a user who opted out
        Object.assign(md, { CurrentUser: { ID: 'user-2', UserRoles: [] } });
        mocks.mockUserInfoEngine.GetSetting.mockReturnValue(
          JSON.stringify({ OffersEnabled: false, PreferredGuideMode: 'Visual', ShowBeacons: true }),
        );
        host.SetProvider(md);
        await host.EnsurePreferencesLoaded();

        expect(offerState.offer).toBeNull();
        expect(host.GetPreferences().OffersEnabled).toBe(false);

        // Queue a write for user-2 while a previous write is in flight, then switch user before queued write runs
        host.SavePreferences({ OffersEnabled: false, PreferredGuideMode: 'Visual', ShowBeacons: false });
        host.SavePreferences({ OffersEnabled: true, PreferredGuideMode: 'Visual', ShowBeacons: true });
        Object.assign(md, { CurrentUser: { ID: 'user-3', UserRoles: [] } });
        resolveSlowSave();
        await new Promise((r) => setTimeout(r, 20));
        // Only the first in-flight SetSetting was dispatched; the queued second write saw user changed and aborted
        expect(mocks.mockUserInfoEngine.SetSetting).toHaveBeenCalledTimes(1);
      } finally {
        Object.assign(md, { CurrentUser: originalUser });
        sub.unsubscribe();
        host.ngOnDestroy();
      }
    });

    it('preserves in-flight optimistic preferences across A -> B -> A provider switches and retires cache after write settles', async () => {
      const makeProvider = (userId: string): IMetadataProvider => {
        const user = Object.assign(Object.create(Metadata.Provider.CurrentUser), {
          ID: userId,
          UserRoles: [],
        });
        return Object.assign(Object.create(Metadata.Provider), { CurrentUser: user });
      };
      const providerA = makeProvider('user-a');
      const providerB = makeProvider('user-b');

      let providerASetting: string | undefined = JSON.stringify({
        OffersEnabled: true,
        PreferredGuideMode: 'Visual',
        ShowBeacons: true,
      });
      mocks.mockUserInfoEngine.GetSetting.mockImplementation(() => providerASetting);

      let finishSaveA!: () => void;
      mocks.mockUserInfoEngine.SetSetting.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            finishSaveA = () => resolve(true);
          }),
      );

      const host = new ExplorerTourHost();
      host.SetProvider(providerA);
      host.SavePreferences({
        OffersEnabled: false,
        PreferredGuideMode: 'Visual',
        ShowBeacons: true,
      });

      // Switch to B and back to A before A's write completes: A keeps its optimistic opt-out without leaking to B
      host.SetProvider(providerB);
      expect(host.GetPreferences().OffersEnabled).toBe(true);
      host.SetProvider(providerA);
      expect(host.GetPreferences().OffersEnabled).toBe(false);

      // Once A's write settles, optimistic cache retires so subsequent persisted updates are observed
      finishSaveA();
      await new Promise((r) => setTimeout(r, 20));
      providerASetting = JSON.stringify({
        OffersEnabled: false,
        PreferredGuideMode: 'Voice',
        ShowBeacons: false,
      });
      const refreshed = await host.EnsurePreferencesLoaded();
      expect(refreshed.PreferredGuideMode).toBe('Voice');
      expect(refreshed.ShowBeacons).toBe(false);

      host.ngOnDestroy();
    });

    it('guards unhydrated cache from proactive eval, preserves re-entrant write order, and rejects stale reset after user switch', async () => {
      const md = Metadata.Provider;
      const originalUser = md.CurrentUser;
      const host = new ExplorerTourHost();

      try {
        // 1. Re-entrant synchronous Preferences$ subscriber serializes strictly AFTER the triggering write
        const savedOrder: boolean[] = [];
        mocks.mockUserInfoEngine.Loaded = true;
        mocks.mockUserInfoEngine.SetSetting.mockImplementation(async (_k: string, val: string) => {
          savedOrder.push(Boolean(JSON.parse(val).OffersEnabled));
          return true;
        });
        let triggered = false;
        const sub = host.Preferences$.subscribe((p) => {
          if (!triggered && p.OffersEnabled === false) {
            triggered = true;
            host.SavePreferences({ ...p, OffersEnabled: true });
          }
        });
        host.SavePreferences({ OffersEnabled: false, PreferredGuideMode: 'Visual', ShowBeacons: true });
        await vi.waitFor(() => expect(savedOrder.length).toBe(2));
        expect(savedOrder).toEqual([false, true]);
        sub.unsubscribe();

        // 2. Stale ResetDismissedOffers() after same-provider user change does not clear new user's dismissals
        mocks.mockUserInfoEngine.SetSetting.mockClear();
        Object.assign(md, { CurrentUser: { ID: 'user-2', UserRoles: [] } });
        mocks.mockUserInfoEngine.GetSetting.mockReturnValue(
          JSON.stringify({ OffersEnabled: true, PreferredGuideMode: 'Visual', ShowBeacons: true, DismissedTourKeys: ['b.tour'] }),
        );
        host.ResetDismissedOffers();
        expect(mocks.mockUserInfoEngine.SetSetting).not.toHaveBeenCalled();

        // 3. Unhydrated pending cold cache reports IsPreferencesLoaded() === false until merge completes
        let resolveColdConfig!: () => void;
        mocks.mockUserInfoEngine.Loaded = false;
        mocks.mockUserInfoEngine.Config.mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              resolveColdConfig = () => {
                mocks.mockUserInfoEngine.Loaded = true;
                resolve();
              };
            }),
        );
        host.SavePreferences({ ...host.GetPreferences(), ShowBeacons: false });
        mocks.mockUserInfoEngine.Loaded = true;
        expect(host.IsPreferencesLoaded()).toBe(false);
        resolveColdConfig();
        await vi.waitFor(() => expect(host.IsPreferencesLoaded()).toBe(true));

        // 4. Silent CurrentUser switch during active eval drops queued signal for previous user
        const evalSpy = vi.spyOn(TourTriggerCoordinator.prototype, 'EvaluateForContext');
        const hostSignal = new ExplorerTourHost();
        try {
          mocks.mockTourEngine.GetTours.mockResolvedValue([makeOfferTour('sig.tour', 'Offer')]);
          mocks.mockUserInfoEngine.Loaded = true;
          mocks.mockUserInfoEngine.GetSetting.mockReturnValue(
            JSON.stringify({ OffersEnabled: true, PreferredGuideMode: 'Visual', ShowBeacons: true }),
          );
          attachStubHost(hostSignal);
          void hostSignal.EvaluateProactiveTriggers({ SignalKey: 'userA.only' });
          Object.assign(md, { CurrentUser: { ID: 'user-3', UserRoles: [] } });
          await new Promise((r) => setTimeout(r, 20));
          expect(evalSpy.mock.calls.map(([args]) => args.SignalKey)).not.toContain('userA.only');
        } finally {
          evalSpy.mockRestore();
          hostSignal.ngOnDestroy();
        }

        // 5. Failed beacon opt-in rollback clears any pending beacon shown during in-flight write
        const hostRollback = new ExplorerTourHost();
        const rbState: { offer: TourPendingOffer | null } = { offer: null };
        const rbSub = hostRollback.PendingOffer$.subscribe((o) => (rbState.offer = o));
        try {
          mocks.mockTourEngine.GetTours.mockResolvedValue([makeOfferTour('hint.tour', 'Beacon')]);
          mocks.mockUserInfoEngine.Loaded = true;
          mocks.mockUserInfoEngine.GetSetting.mockReturnValue(
            JSON.stringify({ OffersEnabled: true, PreferredGuideMode: 'Visual', ShowBeacons: false }),
          );
          let failBeaconOptIn!: () => void;
          mocks.mockUserInfoEngine.SetSetting.mockImplementationOnce(
            () =>
              new Promise<boolean>((resolve) => {
                failBeaconOptIn = () => resolve(false);
              }),
          );
          hostRollback.SavePreferences({ OffersEnabled: true, PreferredGuideMode: 'Visual', ShowBeacons: true });
          attachStubHost(hostRollback);
          await vi.waitFor(() => expect(rbState.offer?.Delivery).toBe('Beacon'));
          failBeaconOptIn();
          await vi.waitFor(() => expect(rbState.offer).toBeNull());
        } finally {
          rbSub.unsubscribe();
          hostRollback.ngOnDestroy();
        }
      } finally {
        Object.assign(md, { CurrentUser: originalUser });
        host.ngOnDestroy();
      }
    });
  });
});
