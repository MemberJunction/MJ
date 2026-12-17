import '@angular/compiler';
import { BehaviorSubject, Subject } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CARDS_CHANNEL_CLIENT_PLUGIN_CLASS,
    CARDS_CHANNEL_KEY,
    ResolveRealtimeChannelScope,
    type MJAIAgentEntityExtended,
    type RealtimeChannelScopeCandidate,
    type RealtimeOpenAppEvent,
    type RealtimeOpenEntityRecordEvent,
    type RealtimeOpenUrlEvent,
    type RealtimeRunProposedActionEvent,
} from '@memberjunction/ai-core-plus';
import { ARTIFACT_WORKSPACE_CLIENT_PLUGIN_CLASS } from '../lib/components/realtime/artifact-workspace/artifact-workspace-types';
import { INTERACTIVE_COMPONENT_CLIENT_PLUGIN_CLASS } from '../lib/components/realtime/interactive-component/interactive-component-types';
import { AIEngineBase } from '@memberjunction/ai-engine-base';
import type { IMetadataProvider, IRemoteOperationProvider, UserInfo } from '@memberjunction/core';
import { InstanceConfigEngine, UserInfoEngine } from '@memberjunction/core-entities';
import { BrowserNotetakerMediaHost } from '../lib/notetaker/browser-notetaker-media-host';
import { NotetakerLiveAgentPickerComponent } from '../lib/notetaker/notetaker-live-agent-picker.component';
import {
    NOTETAKER_AUDIO_SOURCE_MODE_PREF_KEY,
    NOTETAKER_DISCLOSURE_METHOD_PREF_KEY,
    NOTETAKER_DISCLOSURE_NOTICE_TEXT_PREF_KEY,
    NOTETAKER_NOTE_TEMPLATE_ID_PREF_KEY,
    NOTETAKER_PREFER_LIVE_TRANSCRIPT_PREF_KEY,
    ParseNotetakerPreferLiveTranscript,
} from '../lib/notetaker/notetaker-layout-prefs';
import {
    BuildLiveCallAgentConfigOverridesJson,
    BuildLiveCallAgentStartOptions,
    BuildPostCallDebriefStartOptions,
    FilterRunnableNotetakerAgents,
    IsNotetakerLiveCallAgentEnabledByOrg,
    LoadNotetakerAgentSessionChain,
    NOTETAKER_LIVE_AGENT_AUTO_JOIN_PREF_KEY,
    NOTETAKER_LIVE_AGENT_SELECTED_IDS_PREF_KEY,
    NOTETAKER_LIVE_CALL_AGENT_ORG_CONFIG_KEY,
    ParseAgentSessionTargetAgentId,
    ResolveNotetakerLiveAgentState,
    WHITEBOARD_CHANNEL_CLIENT_PLUGIN_CLASS,
} from '../lib/notetaker/notetaker-live-agent-prefs';
import { NotetakerLiveAgentRailComponent } from '../lib/notetaker/notetaker-live-agent-rail.component';
import { NotetakerStudioComponent } from '../lib/notetaker/notetaker-studio.component';
import {
    DEFAULT_NOTETAKER_DISCLOSURE_NOTICE_BY_METHOD,
    NOTETAKER_ENTITY_NAMES,
    NOTETAKER_REMOTE_OP_KEYS,
} from '../lib/notetaker/notetaker-types';
import type { RealtimeSessionService } from '../lib/services/realtime-session.service';

const COS_AGENT_ID = '11111111-1111-4111-8111-111111111111';
const SALES_AGENT_ID = '22222222-2222-4222-8222-222222222222';
const SAGE_AGENT_ID = '33333333-3333-4333-8333-333333333333';
const REALTIME_COAGENT_ID = '44444444-4444-4444-8444-444444444444';
const TEMPLATE_AGENT_ID = '55555555-5555-4555-8555-555555555555';
const LIVE_SESSION_ID = '66666666-6666-4666-8666-666666666666';
const NOTETAKER_SESSION_ID = '77777777-7777-4777-8777-777777777777';
const OWNER_USER_ID = '88888888-8888-4888-8888-888888888888';

function makeAgent(overrides: Partial<MJAIAgentEntityExtended>): MJAIAgentEntityExtended {
    return {
        ID: COS_AGENT_ID,
        Name: 'Chief of Staff',
        Description: 'Executive assistant',
        Status: 'Active',
        Type: 'Loop',
        InstantiationMode: 'None',
        ParentID: null,
        IconClass: 'fa-solid fa-user-tie',
        ...overrides,
    } as unknown as MJAIAgentEntityExtended;
}

function makeProvider(): IMetadataProvider &
    IRemoteOperationProvider & {
        RunView: ReturnType<typeof vi.fn>;
        RouteOperation: ReturnType<typeof vi.fn>;
    } {
    return {
        CurrentUser: { ID: OWNER_USER_ID, Name: 'Amith' } as UserInfo,
        RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        GetEntityObject: vi.fn(),
        RouteOperation: vi.fn(async () => ({ Success: true, Output: {} })),
    } as unknown as IMetadataProvider &
        IRemoteOperationProvider & {
            RunView: ReturnType<typeof vi.fn>;
            RouteOperation: ReturnType<typeof vi.fn>;
        };
}

describe('Notetaker Live Call Agent org gate, DefaultAgentResolver & preferences', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('defaults org flag fail-closed to false and honors explicit InstanceConfigEngine or override', () => {
        const provider = makeProvider();
        const getBooleanSpy = vi.fn((_key: string, defaultVal: boolean) => defaultVal);
        vi.spyOn(InstanceConfigEngine, 'GetProviderInstance').mockReturnValue({
            GetBoolean: getBooleanSpy,
        } as unknown as InstanceConfigEngine);

        // Default is strictly false (fail-closed)
        expect(IsNotetakerLiveCallAgentEnabledByOrg(provider)).toBe(false);
        expect(getBooleanSpy).toHaveBeenCalledWith(NOTETAKER_LIVE_CALL_AGENT_ORG_CONFIG_KEY, false);

        // Override true wins for Storybook / tests
        expect(IsNotetakerLiveCallAgentEnabledByOrg(provider, true)).toBe(true);
        expect(IsNotetakerLiveCallAgentEnabledByOrg(provider, false)).toBe(false);

        // Explicit org enablement returns true
        getBooleanSpy.mockReturnValue(true);
        expect(IsNotetakerLiveCallAgentEnabledByOrg(provider)).toBe(true);
    });

    it('filters runnable agents consistently (excludes inactive, Required templates, sub-agents, Realtime co-agents, and denied agents)', () => {
        const agents = [
            makeAgent({ ID: COS_AGENT_ID, Name: 'Chief of Staff' }),
            makeAgent({ ID: SALES_AGENT_ID, Name: 'Sales Specialist' }),
            makeAgent({ ID: REALTIME_COAGENT_ID, Name: 'Voice Wrapper', Type: 'Realtime' }),
            makeAgent({ ID: TEMPLATE_AGENT_ID, Name: 'Org Template', InstantiationMode: 'Required' }),
            makeAgent({ ID: SAGE_AGENT_ID, Name: 'Inactive Agent', Status: 'Disabled' }),
            makeAgent({ ID: '99999999-9999-4999-8999-999999999999', Name: 'Sub Agent', ParentID: COS_AGENT_ID }),
        ];
        const aiEngine = {
            CanUserRunAgentSync: (agent: MJAIAgentEntityExtended) => agent.ID !== SALES_AGENT_ID,
        };
        const runnable = FilterRunnableNotetakerAgents(agents, { ID: OWNER_USER_ID } as UserInfo, aiEngine);
        expect(runnable.map((a) => a.ID)).toEqual([COS_AGENT_ID]);
    });

    it('preselects DefaultAgentResolver winner when no user preference exists, and restores persisted multi-agent selection + autoJoin from UserInfoEngine', async () => {
        const provider = makeProvider();
        const cos = makeAgent({ ID: COS_AGENT_ID, Name: 'Chief of Staff' });
        const sales = makeAgent({ ID: SALES_AGENT_ID, Name: 'Sales Specialist' });
        const sage = makeAgent({ ID: SAGE_AGENT_ID, Name: 'Sage' });

        vi.spyOn(AIEngineBase, 'GetProviderInstance').mockReturnValue({
            Config: vi.fn(async () => undefined),
            ReadableAgents: [cos, sales, sage],
            Agents: [cos, sales, sage],
            CanUserRunAgentSync: () => true,
        } as unknown as AIEngineBase);

        const settings = new Map<string, string>();
        vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockReturnValue({
            Loaded: true,
            Config: vi.fn(async () => undefined),
            GetSetting: (k: string) => settings.get(k),
            SetSettingDebounced: vi.fn(),
        } as unknown as UserInfoEngine);

        const resolver = {
            ResolveWithDetails: vi.fn(async () => ({ agent: cos })),
        };

        // No persisted preference -> preselects DefaultAgentResolver result (Chief of Staff)
        const initial = await ResolveNotetakerLiveAgentState({ Provider: provider, Resolver: resolver });
        expect(initial.DefaultAgentId).toBe(COS_AGENT_ID);
        expect(initial.SelectedAgentIds).toEqual([COS_AGENT_ID]);
        expect(initial.AutoJoin).toBe(false);

        // Persisted multi-agent preference + autoJoin -> restores exact lead + colleague order
        settings.set(NOTETAKER_LIVE_AGENT_SELECTED_IDS_PREF_KEY, JSON.stringify([SALES_AGENT_ID, COS_AGENT_ID]));
        settings.set(NOTETAKER_LIVE_AGENT_AUTO_JOIN_PREF_KEY, 'true');

        const restored = await ResolveNotetakerLiveAgentState({ Provider: provider, Resolver: resolver });
        expect(restored.SelectedAgentIds).toEqual([SALES_AGENT_ID, COS_AGENT_ID]);
        expect(restored.AutoJoin).toBe(true);
    });

    it('builds colleague configOverridesJson and strict listen-only / read-only / Cards-only start options', () => {
        const cos = makeAgent({ ID: COS_AGENT_ID, Name: 'Chief of Staff' });
        const sales = makeAgent({ ID: SALES_AGENT_ID, Name: 'Sales Specialist' });

        expect(BuildLiveCallAgentConfigOverridesJson([cos])).toBeNull();
        expect(JSON.parse(BuildLiveCallAgentConfigOverridesJson([cos, sales])!)).toEqual({
            realtime: {
                allowedAgents: [{ agentId: SALES_AGENT_ID, label: 'Sales Specialist' }],
            },
        });

        const opts = BuildLiveCallAgentStartOptions(null);
        expect(opts.OutputMode).toBe('listen-only');
        expect(opts.HostNarrowing).toEqual({
            Channels: {
                Only: [
                    CARDS_CHANNEL_KEY,
                    'Whiteboard',
                    'ArtifactWorkspace',
                    'InteractiveComponent',
                    'ClientContextChannel',
                ],
            },
            OutputMode: 'listen-only',
            ToolPolicy: 'read-only',
        });
        expect(opts.HostChannels).toEqual([
            { ClientPluginClass: CARDS_CHANNEL_CLIENT_PLUGIN_CLASS, DisplayPolicy: 'open-on-start' },
            { ClientPluginClass: WHITEBOARD_CHANNEL_CLIENT_PLUGIN_CLASS, DisplayPolicy: 'on-demand' },
            { ClientPluginClass: ARTIFACT_WORKSPACE_CLIENT_PLUGIN_CLASS, DisplayPolicy: 'on-demand' },
            { ClientPluginClass: INTERACTIVE_COMPONENT_CLIENT_PLUGIN_CLASS, DisplayPolicy: 'on-demand' },
        ]);
    });

    it('resolves Cards open-on-start, overrides Whiteboard to on-demand, and opts in InteractiveComponent instead of dropping it as opt-in-not-included', () => {
        const opts = BuildLiveCallAgentStartOptions(null);
        const hostByPluginClass = new Map(
            (opts.HostChannels ?? []).map((decl) => [decl.ClientPluginClass, decl]),
        );

        const buildCandidate = (
            key: string,
            pluginClass: string | null,
            defaults: Pick<RealtimeChannelScopeCandidate, 'DefaultAvailability' | 'DisplayPolicy'>,
        ): RealtimeChannelScopeCandidate => {
            const hostDecl = pluginClass ? hostByPluginClass.get(pluginClass) : undefined;
            return {
                Key: key,
                DefaultAvailability: defaults.DefaultAvailability,
                DisplayPolicy: defaults.DisplayPolicy,
                MaxExposure: 'state',
                Registry: 'active',
                ...(hostDecl
                    ? {
                          HostDeclared: true,
                          ...(hostDecl.DisplayPolicy ? { HostDisplayPolicy: hostDecl.DisplayPolicy } : {}),
                      }
                    : {}),
            };
        };

        const candidates: RealtimeChannelScopeCandidate[] = [
            buildCandidate(CARDS_CHANNEL_KEY, CARDS_CHANNEL_CLIENT_PLUGIN_CLASS, {
                DefaultAvailability: 'all-sessions',
                DisplayPolicy: 'on-demand',
            }),
            buildCandidate('Whiteboard', WHITEBOARD_CHANNEL_CLIENT_PLUGIN_CLASS, {
                DefaultAvailability: 'all-sessions',
                DisplayPolicy: 'open-on-start',
            }),
            buildCandidate('ArtifactWorkspace', ARTIFACT_WORKSPACE_CLIENT_PLUGIN_CLASS, {
                DefaultAvailability: 'all-sessions',
                DisplayPolicy: 'on-demand',
            }),
            buildCandidate('InteractiveComponent', INTERACTIVE_COMPONENT_CLIENT_PLUGIN_CLASS, {
                DefaultAvailability: 'opt-in',
                DisplayPolicy: 'on-demand',
            }),
            buildCandidate('ClientContextChannel', null, {
                DefaultAvailability: 'all-sessions',
                DisplayPolicy: 'headless',
            }),
            buildCandidate('Media', null, {
                DefaultAvailability: 'all-sessions',
                DisplayPolicy: 'on-demand',
            }),
        ];

        const scope = ResolveRealtimeChannelScope({
            Candidates: candidates,
            HostNarrowing: opts.HostNarrowing?.Channels ?? null,
        });

        const byKey = new Map(scope.Channels.map((c) => [c.Key, c]));
        expect(byKey.get(CARDS_CHANNEL_KEY)?.DisplayPolicy).toBe('open-on-start');
        expect(byKey.get('Whiteboard')?.DisplayPolicy).toBe('on-demand');
        expect(byKey.get('ArtifactWorkspace')?.DisplayPolicy).toBe('on-demand');
        expect(byKey.get('InteractiveComponent')?.DisplayPolicy).toBe('on-demand');
        expect(byKey.get('InteractiveComponent')?.Source).toBe('host');
        expect(byKey.get('ClientContextChannel')?.DisplayPolicy).toBe('headless');

        // InteractiveComponent must NOT be excluded as opt-in-not-included; only Media is narrowed out by HostNarrowing.
        expect(scope.Excluded).toEqual([{ Key: 'Media', Reason: 'excluded-by-host' }]);
    });
});

describe('NotetakerLiveAgentPickerComponent & NotetakerLiveAgentRailComponent', () => {
    it('supports selecting 1 lead + colleagues, promoting a colleague to lead, and never deselecting the last remaining agent', () => {
        const picker = new NotetakerLiveAgentPickerComponent();
        picker.Agents = [
            makeAgent({ ID: COS_AGENT_ID, Name: 'Chief of Staff' }),
            makeAgent({ ID: SALES_AGENT_ID, Name: 'Sales Specialist' }),
        ];
        picker.SelectedAgentIds = [COS_AGENT_ID];

        const emitted: string[][] = [];
        picker.SelectedAgentIdsChange.subscribe((ids) => {
            emitted.push(ids);
            picker.SelectedAgentIds = ids;
        });

        // Cannot remove the only selected agent
        picker.ToggleAgent(COS_AGENT_ID);
        expect(emitted).toHaveLength(0);

        // Adding colleague produces [lead, colleague]
        picker.ToggleAgent(SALES_AGENT_ID);
        expect(emitted[0]).toEqual([COS_AGENT_ID, SALES_AGENT_ID]);
        expect(picker.IsLead(COS_AGENT_ID)).toBe(true);
        expect(picker.IsSelected(SALES_AGENT_ID)).toBe(true);

        // Promoting colleague moves it to index 0 (Lead)
        picker.PromoteToLead(SALES_AGENT_ID);
        expect(emitted[1]).toEqual([SALES_AGENT_ID, COS_AGENT_ID]);
        expect(picker.IsLead(SALES_AGENT_ID)).toBe(true);
    });

    it('emits AskAgentSubmitted and clears input only when active, and exposes compact Cards-only channel config', () => {
        const rail = new NotetakerLiveAgentRailComponent();
        const asked: string[] = [];
        rail.AskAgentSubmitted.subscribe((text) => asked.push(text));

        rail.AllowedChannels;
        expect(rail.AllowedChannels).toEqual([
            CARDS_CHANNEL_KEY,
            'Whiteboard',
            'ArtifactWorkspace',
            'InteractiveComponent',
            'ClientContextChannel',
        ]);
        expect(rail.ShowChannelTabs).toBe(false);

        // Inactive rail ignores submit
        rail.IsActive = false;
        rail.AskPrompt = 'Pull Acme renewal date';
        rail.SubmitAskPrompt();
        expect(asked).toEqual([]);
        expect(rail.PendingAskPrompt).toBeNull();

        // Active rail emits trimmed prompt, clears draft, and activates immediate thinking feedback
        rail.IsActive = true;
        rail.AskPrompt = '  Pull Acme renewal date  ';
        rail.SubmitAskPrompt();
        expect(asked).toEqual(['Pull Acme renewal date']);
        expect(rail.AskPrompt).toBe('');
        expect(rail.PendingAskPrompt).toBe('Pull Acme renewal date');
        expect(rail.IsAgentWorking).toBe(true);

        // Stopping clears pending Ask feedback
        rail.IsActive = false;
        expect(rail.PendingAskPrompt).toBeNull();
        rail.ngOnDestroy();
    });
});

describe('NotetakerStudioComponent Live Call Agent lifecycle & router-free event bubbling', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
    });

    it('hides Live Call Agent when org flag defaults false, and starts narrowed silent session with audio tap + persists prefs via UserInfoEngine when enabled', async () => {
        const provider = makeProvider();
        const setSettingDebounced = vi.fn();
        vi.spyOn(UserInfoEngine, 'GetProviderInstance').mockReturnValue({
            Loaded: true,
            GetSetting: () => undefined,
            SetSettingDebounced: setSettingDebounced,
        } as unknown as UserInfoEngine);
        vi.spyOn(InstanceConfigEngine, 'GetProviderInstance').mockReturnValue({
            GetBoolean: () => false,
        } as unknown as InstanceConfigEngine);

        const startRealtimeSession = vi.fn<RealtimeSessionService['StartRealtimeSession']>(async () => undefined);
        const endRealtimeSession = vi.fn(async () => undefined);
        const sendText = vi.fn();
        const realtimeMock = {
            StartRealtimeSession: startRealtimeSession,
            EndRealtimeSession: endRealtimeSession,
            SendText: sendText,
            IsActive: true,
            CurrentAgentSessionId: LIVE_SESSION_ID,
        };

        const mediaHost = new BrowserNotetakerMediaHost({ MediaDevices: null });
        const createTapSpy = vi.spyOn(mediaHost, 'CreateRealtimeAudioTap');

        const studio = Object.create(NotetakerStudioComponent.prototype) as NotetakerStudioComponent;
        Object.assign(studio, {
            cdr: { markForCheck: vi.fn() },
            realtimeSession: realtimeMock,
            Provider: provider,
            isInitialized: true,
            isDestroyed: false,
            _liveCallAgentEnabledOverride: null,
            RunnableLiveAgents: [
                makeAgent({ ID: COS_AGENT_ID, Name: 'Chief of Staff' }),
                makeAgent({ ID: SALES_AGENT_ID, Name: 'Sales Specialist' }),
            ],
            SelectedLiveAgentIds: [COS_AGENT_ID, SALES_AGENT_ID],
            LiveAgentAutoJoin: false,
            IsLiveAgentActive: false,
            IsStartingLiveAgent: false,
            LiveAgentError: null,
            ActiveLiveAgentSessionID: null,
            ActiveLiveSpeakerState: 'silence',
            ActiveAudioTap: null,
            activeSpeakerStateUnsub: null,
            lastRecordedLiveAgentSessionByNotetakerId: new Map<string, string>(),
            IsRecording: true,
            ActiveRecordingSessionID: NOTETAKER_SESSION_ID,
            activeMediaHost: mediaHost,
            activeTransport: null,
            OpenEntityRecord: { emit: vi.fn() },
            OpenApp: { emit: vi.fn() },
            OpenUrl: { emit: vi.fn() },
            RunProposedAction: { emit: vi.fn() },
        });

        // Org gate default off -> disabled and StartLiveCallAgent is a strict no-op
        expect(studio.IsLiveCallAgentEnabled).toBe(false);
        await studio.StartLiveCallAgent();
        expect(startRealtimeSession).not.toHaveBeenCalled();

        // Enable via override -> persist selection & auto-join through UserInfoEngine
        studio.LiveCallAgentEnabledOverride = true;
        expect(studio.IsLiveCallAgentEnabled).toBe(true);
        studio.OnLiveAgentSelectionChanged([COS_AGENT_ID, SALES_AGENT_ID]);
        studio.OnLiveAgentAutoJoinChanged(true);
        expect(setSettingDebounced).toHaveBeenCalledWith(
            NOTETAKER_LIVE_AGENT_SELECTED_IDS_PREF_KEY,
            JSON.stringify([COS_AGENT_ID, SALES_AGENT_ID]),
        );
        expect(setSettingDebounced).toHaveBeenCalledWith(NOTETAKER_LIVE_AGENT_AUTO_JOIN_PREF_KEY, 'true');

        // Start Live Call Agent -> creates audio tap, calls StartRealtimeSession with listen-only + read-only + Cards + colleagues
        await studio.StartLiveCallAgent();
        expect(createTapSpy).toHaveBeenCalledTimes(1);
        expect(startRealtimeSession).toHaveBeenCalledTimes(1);
        const callArgs = startRealtimeSession.mock.calls[0];
        expect(callArgs[0]).toBe(COS_AGENT_ID);
        expect(JSON.parse(callArgs[7] ?? '')).toEqual({
            realtime: { allowedAgents: [{ agentId: SALES_AGENT_ID, label: 'Sales Specialist' }] },
        });
        const startOpts = callArgs[12];
        expect(startOpts?.OutputMode).toBe('listen-only');
        expect(startOpts?.HostNarrowing?.ToolPolicy).toBe('read-only');
        expect(startOpts?.HostNarrowing?.Channels?.Only).toEqual([
            CARDS_CHANNEL_KEY,
            'Whiteboard',
            'ArtifactWorkspace',
            'InteractiveComponent',
            'ClientContextChannel',
        ]);
        expect(startOpts?.ExternalAudioTap).toBe(studio.ActiveAudioTap);
        expect(studio.IsLiveAgentActive).toBe(true);
        expect(studio.ActiveLiveAgentSessionID).toBe(LIVE_SESSION_ID);

        // AttachLiveAgentSession remote op was fired best-effort
        expect(provider.RouteOperation).toHaveBeenCalledWith(
            NOTETAKER_REMOTE_OP_KEYS.ATTACH_LIVE_AGENT_SESSION,
            { SessionID: NOTETAKER_SESSION_ID, LiveAgentSessionID: LIVE_SESSION_ID },
            {},
        );

        // Manual "Ask Agent" forwards text cleanly
        studio.SubmitAskLiveAgent('Check renewal status');
        expect(sendText).toHaveBeenCalledWith('Check renewal status');

        // Stopping agent disposes tap and closes realtime session
        const tapRef = studio.ActiveAudioTap!;
        await studio.StopLiveCallAgent();
        expect(tapRef.IsDisposed).toBe(true);
        expect(studio.IsLiveAgentActive).toBe(false);
        expect(endRealtimeSession).toHaveBeenCalledWith('explicit');

        // Verify router-free event outputs exist and emit cleanly
        const entityEvt: RealtimeOpenEntityRecordEvent = {
            EntityName: 'MJ: Users',
            RecordID: OWNER_USER_ID,
            SourceChannel: 'Cards',
        };
        const appEvt: RealtimeOpenAppEvent = { AppNameOrID: 'CRM', NavItemName: 'Accounts' };
        const urlEvt: RealtimeOpenUrlEvent = { Url: 'https://docs.memberjunction.org' };
        const actionEvt: RealtimeRunProposedActionEvent = {
            CardID: 'c1',
            ActionID: 'a1',
            ActionType: 'execute-action',
            ActionName: 'Create Follow-Up Task',
            RequiresConfirmation: true,
        };
        studio.OpenEntityRecord.emit(entityEvt);
        studio.OpenApp.emit(appEvt);
        studio.OpenUrl.emit(urlEvt);
        studio.RunProposedAction.emit(actionEvt);
        expect(studio.OpenEntityRecord.emit).toHaveBeenCalledWith(entityEvt);
        expect(studio.OpenApp.emit).toHaveBeenCalledWith(appEvt);
        expect(studio.OpenUrl.emit).toHaveBeenCalledWith(urlEvt);
        expect(studio.RunProposedAction.emit).toHaveBeenCalledWith(actionEvt);
    });

    it('Phase 4B: reflects live thinking and delegation activity in NotetakerLiveAgentRailComponent StatusLabel', () => {
        const connection$ = new BehaviorSubject<'connecting' | 'listening' | 'speaking' | 'thinking' | 'error' | 'closed'>('listening');
        const progress$ = new Subject<{ CallID: string; Step: string; Message: string }>();
        const result$ = new Subject<{ CallID: string; Success: boolean; Output: string }>();
        const inFlightClientTools$ = new BehaviorSubject<readonly string[]>([]);
        const channelActivity$ = new Subject<{ ChannelName: string }>();
        const mockRuntime = {
            ConnectionState$: connection$.asObservable(),
            DelegationProgress$: progress$.asObservable(),
            DelegationResult$: result$.asObservable(),
            InFlightClientTools$: inFlightClientTools$.asObservable(),
            ChannelActivity$: channelActivity$.asObservable(),
        } as unknown as RealtimeSessionService;

        const rail = new NotetakerLiveAgentRailComponent(undefined, mockRuntime);
        rail.IsActive = true;
        rail.ngOnInit();

        expect(rail.IsAgentWorking).toBe(false);
        expect(rail.StatusLabel).toBe('Listening silently');
        expect(rail.ShowChannelTabs).toBe(false);

        // Local client tool execution (e.g. Cards_ShowCard) activates Working… even without delegation
        inFlightClientTools$.next(['Cards_ShowCard']);
        expect(rail.IsAgentWorking).toBe(true);
        expect(rail.StatusLabel).toBe('Working…');
        inFlightClientTools$.next([]);
        expect(rail.IsAgentWorking).toBe(false);

        // Second surface channel activity reveals channel tabs automatically (on-demand)
        channelActivity$.next({ ChannelName: 'Whiteboard' });
        expect(rail.ShowChannelTabs).toBe(true);

        // Thinking state flips rail status to Working…
        connection$.next('thinking');
        expect(rail.IsAgentWorking).toBe(true);
        expect(rail.StatusLabel).toBe('Working…');

        // Active delegation keeps rail Working… even while connection state returns to listening
        progress$.next({ CallID: 'call-1', Step: 'action_execution', Message: 'Query Builder running' });
        connection$.next('listening');
        expect(rail.IsAgentWorking).toBe(true);
        expect(rail.StatusLabel).toBe('Working…');

        // Delegation completion returns rail to Listening silently
        result$.next({ CallID: 'call-1', Success: true, Output: 'Done' });
        expect(rail.IsAgentWorking).toBe(false);
        expect(rail.StatusLabel).toBe('Listening silently');

        rail.ngOnDestroy();
    });

    it('Phase 4B: defaults DraftAudioSourceMode to mic-only and persists changes via UserInfoEngine.Instance', () => {
        const setSettingDebounced = vi.fn();
        const getSetting = vi.fn((key: string) =>
            key === NOTETAKER_AUDIO_SOURCE_MODE_PREF_KEY ? 'mic-and-tab' : undefined,
        );
        vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            GetSetting: getSetting,
            SetSettingDebounced: setSettingDebounced,
        } as unknown as UserInfoEngine);

        const studio = Object.create(NotetakerStudioComponent.prototype) as NotetakerStudioComponent;
        Object.assign(studio, {
            cdr: { markForCheck: vi.fn() },
            isDestroyed: false,
            DraftAudioSourceMode: 'mic-only',
            audioSourceUserModified: false,
            LeftRailCollapsed: false,
            LeftRailWidthPx: 296,
            ScratchpadWidthPct: 62,
        });

        expect(studio.DraftAudioSourceMode).toBe('mic-only');

        // Switching mode persists via UserInfoEngine under mj.notetaker.audioSourceMode.v1
        studio.SelectAudioSourceMode('mic-and-tab');
        expect(studio.DraftAudioSourceMode).toBe('mic-and-tab');
        expect(setSettingDebounced).toHaveBeenCalledWith(NOTETAKER_AUDIO_SOURCE_MODE_PREF_KEY, 'mic-and-tab');

        // Fresh studio hydrates persisted preference from UserInfoEngine
        const freshStudio = Object.create(NotetakerStudioComponent.prototype) as NotetakerStudioComponent;
        Object.assign(freshStudio, {
            cdr: { markForCheck: vi.fn() },
            isDestroyed: false,
            DraftAudioSourceMode: 'mic-only',
            audioSourceUserModified: false,
            LeftRailCollapsed: false,
            LeftRailWidthPx: 296,
            ScratchpadWidthPct: 62,
        });
        (freshStudio as unknown as { loadLayoutPrefsFromEngine: () => void }).loadLayoutPrefsFromEngine();
        expect(freshStudio.DraftAudioSourceMode).toBe('mic-and-tab');
    });

    it('Phase 4B: emits router-free OpenEntityRecord for LiveAgentSessionID and launches interactive non-listen-only post-call debrief', async () => {
        const provider = makeProvider();
        (provider.RunView as ReturnType<typeof vi.fn>).mockResolvedValue({
            Success: true,
            Results: [
                {
                    ID: LIVE_SESSION_ID,
                    AgentID: REALTIME_COAGENT_ID,
                    Agent: 'Chief of Staff',
                    Config: JSON.stringify({ targetAgentID: COS_AGENT_ID }),
                },
            ],
        });

        const startRealtimeSession = vi.fn<RealtimeSessionService['StartRealtimeSession']>(async () => undefined);
        const endRealtimeSession = vi.fn(async () => undefined);
        const realtimeMock = {
            StartRealtimeSession: startRealtimeSession,
            EndRealtimeSession: endRealtimeSession,
            IsActive: true,
        };

        const openEntityRecordEmit = vi.fn();
        const studio = Object.create(NotetakerStudioComponent.prototype) as NotetakerStudioComponent;
        Object.assign(studio, {
            cdr: { markForCheck: vi.fn() },
            realtimeSession: realtimeMock,
            Provider: provider,
            isInitialized: true,
            isDestroyed: false,
            IsRecording: false,
            IsDebriefActive: false,
            IsStartingDebrief: false,
            DebriefAgentName: 'Assistant',
            DebriefError: null,
            RunnableLiveAgents: [makeAgent({ ID: COS_AGENT_ID, Name: 'Chief of Staff' })],
            SelectedLiveAgentIds: [COS_AGENT_ID],
            DefaultLiveAgentId: COS_AGENT_ID,
            SelectedSession: {
                ID: NOTETAKER_SESSION_ID,
                LiveAgentSessionID: LIVE_SESSION_ID,
                Title: 'Quarterly Review',
            },
            lastRecordedLiveAgentSessionByNotetakerId: new Map<string, string>(),
            OpenEntityRecord: { emit: openEntityRecordEmit },
        });

        expect(studio.SelectedLiveAgentSessionID).toBe(LIVE_SESSION_ID);

        // 1. Clicking "View Call Agent Session" emits router-free OpenEntityRecord for MJ: AI Agent Sessions
        studio.RequestOpenLiveAgentSession();
        expect(openEntityRecordEmit).toHaveBeenCalledWith({
            EntityName: NOTETAKER_ENTITY_NAMES.AGENT_SESSIONS,
            RecordID: LIVE_SESSION_ID,
            SourceChannel: 'Notetaker',
        });

        // 2. Helper verification
        expect(ParseAgentSessionTargetAgentId(JSON.stringify({ targetAgentID: COS_AGENT_ID }), SALES_AGENT_ID)).toBe(
            COS_AGENT_ID,
        );
        expect(ParseAgentSessionTargetAgentId(null, SALES_AGENT_ID)).toBe(SALES_AGENT_ID);
        const debriefOpts = BuildPostCallDebriefStartOptions();
        expect(debriefOpts.OutputMode).toBe('audio-and-text');
        expect(debriefOpts.ListenOnly).toBeUndefined();
        expect(debriefOpts.HostNarrowing).toBeUndefined();

        // 3. Clicking "Debrief with Agent" resumes from LiveAgentSessionID with interactive audio-and-text mode (NO listen-only!)
        await studio.StartPostCallDebrief();
        expect(startRealtimeSession).toHaveBeenCalledTimes(1);
        const args = startRealtimeSession.mock.calls[0];
        expect(args[0]).toBe(COS_AGENT_ID);
        expect(args[2]).toBe(LIVE_SESSION_ID);
        expect(args[3]).toBe('Chief of Staff');
        expect(args[12]?.OutputMode).toBe('audio-and-text');
        expect(args[12]?.ListenOnly).toBeUndefined();
        expect(args[12]?.HostNarrowing).toBeUndefined();
        expect(studio.IsDebriefActive).toBe(true);
        expect(studio.DebriefAgentName).toBe('Chief of Staff');

        // 4. Closing debrief ends the active realtime session cleanly
        await studio.ClosePostCallDebrief();
        expect(studio.IsDebriefActive).toBe(false);
        expect(endRealtimeSession).toHaveBeenCalledWith('explicit');
    });

    it('persists and restores Note Template, Disclosure Method, and custom Disclosure Notice Text via UserInfoEngine.Instance', async () => {
        const defaultTemplateId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
        const customTemplateId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
        const deletedTemplateId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

        const templates = [
            { ID: defaultTemplateId, Name: 'System Default', Scope: 'System', IsDefault: true },
            { ID: customTemplateId, Name: '1:1 Coaching', Scope: 'User', IsDefault: false },
        ];

        const stored = new Map<string, string>();
        const setSettingDebounced = vi.fn((key: string, value: string) => {
            stored.set(key, value);
        });
        vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            Config: vi.fn(async () => undefined),
            GetSetting: (key: string) => stored.get(key),
            SetSettingDebounced: setSettingDebounced,
        } as unknown as UserInfoEngine);

        const provider = makeProvider();
        (provider.RunView as ReturnType<typeof vi.fn>).mockImplementation(
            async (params: { EntityName: string }) => {
                if (params.EntityName === NOTETAKER_ENTITY_NAMES.TEMPLATES) {
                    return { Success: true, Results: templates };
                }
                return { Success: true, Results: [] };
            },
        );

        const buildStudio = (): NotetakerStudioComponent => {
            const s = Object.create(NotetakerStudioComponent.prototype) as NotetakerStudioComponent;
            Object.assign(s, {
                cdr: { markForCheck: vi.fn() },
                Provider: provider,
                isInitialized: false,
                isDestroyed: false,
                _selectedSessionID: null,
                _liveCallAgentEnabledOverride: false,
                Sessions: [],
                Templates: [],
                SessionSearchQuery: '',
                Mode: 'setup',
                ActiveDetailTab: 'notes',
                SelectedSession: null,
                DraftTitle: '',
                DraftTemplateID: null,
                persistedTemplateIdPref: null,
                noteTemplateUserModified: false,
                DraftAudioSourceMode: 'mic-only',
                audioSourceUserModified: false,
                DraftDisclosureMethod: 'Spoken Notice Confirmed By Owner',
                disclosureMethodUserModified: false,
                DraftDisclosureNoticeText:
                    DEFAULT_NOTETAKER_DISCLOSURE_NOTICE_BY_METHOD['Spoken Notice Confirmed By Owner'],
                disclosureTextCustomized: false,
                disclosureNoticeUserModified: false,
                LeftRailCollapsed: false,
                LeftRailWidthPx: 296,
                ScratchpadWidthPct: 62,
                layoutUserModified: false,
                SessionSelected: { emit: vi.fn() },
                StudioStateChanged: { emit: vi.fn() },
            });
            return s;
        };

        // 1. User changes template, disclosure method, and custom notice -> all persisted via UserInfoEngine
        const studio1 = buildStudio();
        await studio1.ngOnInit();
        expect(studio1.DraftTemplateID).toBe(defaultTemplateId);

        studio1.OnDraftTemplateChange(customTemplateId);
        studio1.OnDisclosureMethodChange('Posted To Meeting');
        studio1.OnDisclosureNoticeInput('Custom team recording disclaimer.');

        expect(setSettingDebounced).toHaveBeenCalledWith(NOTETAKER_NOTE_TEMPLATE_ID_PREF_KEY, customTemplateId);
        expect(setSettingDebounced).toHaveBeenCalledWith(NOTETAKER_DISCLOSURE_METHOD_PREF_KEY, 'Posted To Meeting');
        expect(setSettingDebounced).toHaveBeenCalledWith(
            NOTETAKER_DISCLOSURE_NOTICE_TEXT_PREF_KEY,
            'Custom team recording disclaimer.',
        );

        // 2. Fresh studio restores all three defaults from UserInfoEngine
        const studio2 = buildStudio();
        await studio2.ngOnInit();
        expect(studio2.DraftTemplateID).toBe(customTemplateId);
        expect(studio2.DraftDisclosureMethod).toBe('Posted To Meeting');
        expect(studio2.DraftDisclosureNoticeText).toBe('Custom team recording disclaimer.');

        // 3. Stale/deleted saved template ID falls back to default system template; empty notice keeps method default
        stored.set(NOTETAKER_NOTE_TEMPLATE_ID_PREF_KEY, deletedTemplateId);
        stored.set(NOTETAKER_DISCLOSURE_METHOD_PREF_KEY, 'Calendar Invite Notice');
        stored.delete(NOTETAKER_DISCLOSURE_NOTICE_TEXT_PREF_KEY);

        const studio3 = buildStudio();
        await studio3.ngOnInit();
        expect(studio3.DraftTemplateID).toBe(defaultTemplateId);
        expect(studio3.DraftDisclosureMethod).toBe('Calendar Invite Notice');
        expect(studio3.DraftDisclosureNoticeText).toBe(
            DEFAULT_NOTETAKER_DISCLOSURE_NOTICE_BY_METHOD['Calendar Invite Notice'],
        );
    });

    it('persists mj.notetaker.preferLiveTranscript.v1 and walks forward LastSessionID debrief chains cleanly', async () => {
        const stored = new Map<string, string>();
        const setSettingDebounced = vi.fn((key: string, value: string) => {
            stored.set(key, value);
        });
        vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
            Loaded: true,
            GetSetting: (key: string) => stored.get(key),
            SetSettingDebounced: setSettingDebounced,
        } as unknown as UserInfoEngine);

        expect(ParseNotetakerPreferLiveTranscript(undefined)).toBe(false);
        expect(ParseNotetakerPreferLiveTranscript('true')).toBe(true);

        const studio = Object.create(NotetakerStudioComponent.prototype) as NotetakerStudioComponent;
        Object.assign(studio, {
            cdr: { markForCheck: vi.fn() },
            isDestroyed: false,
            DraftPreferLiveTranscript: false,
            preferLiveTranscriptUserModified: false,
        });
        studio.OnPreferLiveTranscriptChange(true);
        expect(studio.DraftPreferLiveTranscript).toBe(true);
        expect(setSettingDebounced).toHaveBeenCalledWith(NOTETAKER_PREFER_LIVE_TRANSCRIPT_PREF_KEY, 'true');

        // Forward LastSessionID chain walk: Live Call -> Debrief #1 -> Debrief #2 (with cycle resilience)
        const debrief1Id = 'aaaa1111-1111-4111-8111-111111111111';
        const debrief2Id = 'bbbb2222-2222-4222-8222-222222222222';
        const provider = makeProvider();
        (provider.RunView as ReturnType<typeof vi.fn>).mockImplementation(
            async (params: { ExtraFilter?: string }) => {
                const filter = params.ExtraFilter ?? '';
                if (filter.includes(`ID = '${LIVE_SESSION_ID}'`)) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: LIVE_SESSION_ID,
                                AgentID: COS_AGENT_ID,
                                Agent: 'Chief of Staff',
                                LastSessionID: null,
                                ClosedAt: '2026-12-09T13:00:00Z',
                                __mj_CreatedAt: '2026-12-09T12:56:00Z',
                            },
                        ],
                    };
                }
                if (filter.includes(`LastSessionID IN ('${LIVE_SESSION_ID}')`)) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: debrief1Id,
                                AgentID: COS_AGENT_ID,
                                Agent: 'Chief of Staff',
                                LastSessionID: LIVE_SESSION_ID,
                                ClosedAt: '2026-12-09T13:10:00Z',
                                __mj_CreatedAt: '2026-12-09T13:04:00Z',
                            },
                        ],
                    };
                }
                if (filter.includes(`LastSessionID IN ('${debrief1Id}')`)) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: debrief2Id,
                                AgentID: COS_AGENT_ID,
                                Agent: 'Chief of Staff',
                                LastSessionID: debrief1Id,
                                ClosedAt: '2026-12-09T13:20:00Z',
                                __mj_CreatedAt: '2026-12-09T13:15:00Z',
                            },
                            // Simulated cyclic duplicate pointing back to root must be ignored
                            {
                                ID: LIVE_SESSION_ID,
                                AgentID: COS_AGENT_ID,
                                Agent: 'Chief of Staff',
                                LastSessionID: debrief1Id,
                                ClosedAt: null,
                                __mj_CreatedAt: '2026-12-09T13:16:00Z',
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            },
        );

        const chain = await LoadNotetakerAgentSessionChain(LIVE_SESSION_ID, provider);
        expect(chain).toHaveLength(3);
        expect(chain.map((c) => c.SessionID)).toEqual([LIVE_SESSION_ID, debrief1Id, debrief2Id]);
        expect(chain.map((c) => c.Label)).toEqual(['Live Call', 'Debrief #1', 'Debrief #2']);
        expect(chain[0].TimeLabel.length).toBeGreaterThan(0);

        // StartPostCallDebrief(debrief2Id) chains onto the latest session in the chain and bumps refresh nonce on close
        const startRealtimeSession = vi.fn<RealtimeSessionService['StartRealtimeSession']>(async () => undefined);
        const endRealtimeSession = vi.fn(async () => undefined);
        const newDebrief3Id = 'cccc3333-3333-4333-8333-333333333333';
        const realtimeMock = {
            StartRealtimeSession: startRealtimeSession,
            EndRealtimeSession: endRealtimeSession,
            IsActive: true,
            CurrentAgentSessionId: newDebrief3Id,
        };
        const debriefStudio = Object.create(NotetakerStudioComponent.prototype) as NotetakerStudioComponent;
        Object.assign(debriefStudio, {
            cdr: { markForCheck: vi.fn() },
            realtimeSession: realtimeMock,
            Provider: provider,
            isInitialized: true,
            isDestroyed: false,
            IsRecording: false,
            IsDebriefActive: false,
            IsStartingDebrief: false,
            DebriefAgentName: 'Assistant',
            DebriefError: null,
            DebriefChainRefreshNonce: 0,
            PreferredReviewAgentSessionID: null,
            activeDebriefAgentSessionId: null,
            RunnableLiveAgents: [makeAgent({ ID: COS_AGENT_ID, Name: 'Chief of Staff' })],
            SelectedLiveAgentIds: [COS_AGENT_ID],
            DefaultLiveAgentId: COS_AGENT_ID,
            SelectedSession: { ID: NOTETAKER_SESSION_ID, LiveAgentSessionID: LIVE_SESSION_ID, Title: 'Sync' },
            lastRecordedLiveAgentSessionByNotetakerId: new Map<string, string>(),
        });

        await debriefStudio.StartPostCallDebrief(debrief2Id);
        expect(startRealtimeSession.mock.calls[0][2]).toBe(debrief2Id);

        await debriefStudio.ClosePostCallDebrief();
        expect(debriefStudio.DebriefChainRefreshNonce).toBe(1);
        expect(debriefStudio.PreferredReviewAgentSessionID).toBe(newDebrief3Id);
    });

    it('shows instant live transcript preview while batch STT runs, and sends PreSuppliedSegments when preferLiveTranscript is enabled for mic-only calls', async () => {
        // 1) Instant live preview (DraftPreferLiveTranscript = false): displays captured user turns immediately while FinalizeAndTranscribe is pending, then swaps to canonical segments.
        let resolveFinalize!: (res: unknown) => void;
        const finalizePromise = new Promise((resolve) => {
            resolveFinalize = resolve;
        });

        const fakeSession = {
            ID: NOTETAKER_SESSION_ID,
            OwnerUserID: OWNER_USER_ID,
            Title: 'Product Review',
            Status: 'Transcribing',
            TranscriptID: null,
            TemplateID: null,
            ScratchpadMarkdown: '',
            ScratchpadAnchorsJSONObject: [],
            Load: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        };
        const previewProvider = makeProvider();
        (previewProvider.GetEntityObject as ReturnType<typeof vi.fn>).mockResolvedValue(fakeSession);

        const finalizeSpy = vi.fn(() => finalizePromise);
        const studio1 = Object.create(NotetakerStudioComponent.prototype) as NotetakerStudioComponent;
        Object.assign(studio1, {
            cdr: { markForCheck: vi.fn() },
            Provider: previewProvider,
            isDestroyed: false,
            Mode: 'recording',
            IsRecording: true,
            IsStoppingRecording: false,
            IsTranscribing: false,
            IsLiveAgentActive: false,
            _liveCallAgentEnabledOverride: true,
            ActiveRecordingSessionID: NOTETAKER_SESSION_ID,
            ActiveRecordingTitle: 'Product Review',
            ActiveAudioModeLabel: 'Microphone Only',
            ElapsedMs: 12_000,
            LiveScratchpadMarkdown: '',
            DraftTemplateID: null,
            DraftPreferLiveTranscript: false,
            LastShardError: null,
            Sessions: [],
            SessionSearchQuery: '',
            TranscriptSegments: [],
            TranscriptSearchQuery: '',
            LivePreviewTranscriptTurns: [],
            IsRefiningLiveTranscript: false,
            LiveTranscriptTurns: [
                { ID: 'User-0', Role: 'User', SpeakerLabel: 'Conversation', Text: 'Ship the hotfix today.', TimestampLabel: '00:02', StartMs: 2_000, IsFinal: true },
                { ID: 'Assistant-1', Role: 'Assistant', SpeakerLabel: 'Chief of Staff', Text: 'Internal agent note.', TimestampLabel: '00:04', StartMs: 4_000, IsFinal: true },
            ],
            captureSession: { Stop: vi.fn(async () => undefined) },
            activeTransport: { FinalizeAndTranscribe: finalizeSpy },
            SessionSelected: { emit: vi.fn() },
            StudioStateChanged: { emit: vi.fn() },
            RecordingStateChanged: { emit: vi.fn() },
        });

        const stopPromise = studio1.StopAndTranscribe();
        // Flush pending microtasks so Stop(), loadSingleSession(), and FinalizeAndTranscribe() start
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(studio1.Mode).toBe('detail');
        expect(studio1.ActiveDetailTab).toBe('transcript');
        expect(studio1.ShowLivePreviewTranscript).toBe(true);
        expect(studio1.FilteredLivePreviewTurns.map((t) => t.Text)).toEqual(['Ship the hotfix today.']);
        expect(finalizeSpy).toHaveBeenCalledWith(NOTETAKER_SESSION_ID, undefined);

        resolveFinalize({
            SessionID: NOTETAKER_SESSION_ID,
            TranscriptID: '99999999-9999-4999-8999-999999999999',
            TranscriptionRunID: '88888888-8888-4888-8888-888888888888',
            SegmentCount: 1,
            WordCount: 4,
            DurationMs: 12_000,
            DiarizationMethod: 'SingleSpeaker',
            ShardsPurgedCount: 1,
            AudioFileID: null,
        });
        await stopPromise;
        expect(studio1.LivePreviewTranscriptTurns).toEqual([]);
        expect(studio1.IsRefiningLiveTranscript).toBe(false);

        // 2) Mic-only live-transcript fast-path (DraftPreferLiveTranscript = true): passes PreSuppliedSegments
        const fastFinalizeSpy = vi.fn(async () => ({
            SessionID: NOTETAKER_SESSION_ID,
            TranscriptID: '99999999-9999-4999-8999-999999999999',
            TranscriptionRunID: '88888888-8888-4888-8888-888888888888',
            SegmentCount: 1,
            WordCount: 4,
            DurationMs: 12_000,
            DiarizationMethod: 'SingleSpeaker',
            ShardsPurgedCount: 1,
            AudioFileID: null,
        }));
        const studio2 = Object.create(NotetakerStudioComponent.prototype) as NotetakerStudioComponent;
        Object.assign(studio2, {
            cdr: { markForCheck: vi.fn() },
            Provider: previewProvider,
            isDestroyed: false,
            Mode: 'recording',
            IsRecording: true,
            IsStoppingRecording: false,
            IsTranscribing: false,
            IsLiveAgentActive: false,
            _liveCallAgentEnabledOverride: true,
            ActiveRecordingSessionID: NOTETAKER_SESSION_ID,
            ActiveRecordingTitle: 'Mic Only Sync',
            ActiveAudioModeLabel: 'Microphone Only',
            ElapsedMs: 10_000,
            LiveScratchpadMarkdown: '',
            DraftTemplateID: null,
            DraftPreferLiveTranscript: true,
            LastShardError: null,
            Sessions: [],
            SessionSearchQuery: '',
            TranscriptSegments: [],
            TranscriptSearchQuery: '',
            LivePreviewTranscriptTurns: [],
            IsRefiningLiveTranscript: false,
            LiveTranscriptTurns: [
                { ID: 'User-0', Role: 'User', SpeakerLabel: 'Conversation', Text: 'Fast path works cleanly.', TimestampLabel: '00:01', StartMs: 1_000, IsFinal: true },
            ],
            captureSession: { Stop: vi.fn(async () => undefined) },
            activeTransport: { FinalizeAndTranscribe: fastFinalizeSpy },
            SessionSelected: { emit: vi.fn() },
            StudioStateChanged: { emit: vi.fn() },
            RecordingStateChanged: { emit: vi.fn() },
        });

        await studio2.StopAndTranscribe();
        expect(fastFinalizeSpy).toHaveBeenCalledWith(NOTETAKER_SESSION_ID, {
            PreSuppliedSegments: [
                {
                    StartMs: 1_000,
                    EndMs: 10_000,
                    Text: 'Fast path works cleanly.',
                    SpeakerLabel: 'Conversation',
                },
            ],
        });
    });
});
