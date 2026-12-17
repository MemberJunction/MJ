import { BehaviorSubject, EMPTY, Subject } from 'rxjs';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    REALTIME_CAPTURE_OFFERS_NONE,
    REALTIME_CAPTURES_OFF,
    REALTIME_MICROPHONE_NONE,
    type BaseRealtimeChannelClient,
    type RealtimeConnectionState,
} from '@memberjunction/realtime-runtime';
import {
    RealtimeSessionReviewService,
    type RealtimeSessionReview,
} from '../services/realtime-session-review.service';
import { RealtimeSessionService } from '../services/realtime-session.service';
import { NotetakerCallAgentTabComponent } from './notetaker-call-agent-tab.component';

const ROOT_SESSION_ID = '11111111-1111-4111-8111-111111111111';
const DEBRIEF_1_ID = '22222222-2222-4222-8222-222222222222';
const DEBRIEF_2_ID = '33333333-3333-4333-8333-333333333333';
const AGENT_ID = '44444444-4444-4444-8444-444444444444';

function makeReview(sessionId: string, label: string): RealtimeSessionReview {
    const turn = {
        ID: `turn-${sessionId}`,
        Role: 'User' as const,
        Text: `Transcript for ${label}`,
        Message: `Transcript for ${label}`,
        __mj_CreatedAt: new Date('2026-12-09T12:57:00Z'),
        At: new Date('2026-12-09T12:57:00Z'),
        UtteranceStartMs: null,
        UtteranceEndMs: null,
    };
    return {
        SessionID: sessionId,
        AgentID: AGENT_ID,
        AgentName: 'Chief of Staff',
        TargetAgentID: AGENT_ID,
        Status: 'Closed',
        ConversationID: null,
        StartedAt: new Date('2026-12-09T12:56:00Z'),
        LastActiveAt: new Date('2026-12-09T13:02:00Z'),
        ClosedAt: new Date('2026-12-09T13:02:00Z'),
        CloseReason: 'Explicit',
        RecordingFileID: null,
        RecordingStartedAt: null,
        RecordingMedia: null,
        Turns: [turn],
        DelegatedRuns: [],
        DirectActions: [],
        ChannelStates: [],
        Legs: [
            {
                SessionID: sessionId,
                StartedAt: new Date('2026-12-09T12:56:00Z'),
                ClosedAt: new Date('2026-12-09T13:02:00Z'),
                CloseReason: 'Explicit',
                Turns: [turn],
                DelegatedRuns: [],
                DirectActions: [],
            },
        ],
        Artifacts: [],
    };
}

function createMockRealtimeService(): RealtimeSessionService {
    return {
        Captions$: EMPTY,
        ConnectionState$: new BehaviorSubject<RealtimeConnectionState>('closed').asObservable(),
        DelegationProgress$: new Subject().asObservable(),
        DelegationResult$: new Subject().asObservable(),
        DelegationNarration$: EMPTY,
        ThoughtNarration$: EMPTY,
        ModelName$: new BehaviorSubject<string | null>(null).asObservable(),
        Active$: new BehaviorSubject<boolean>(false).asObservable(),
        InFlightClientTools$: new BehaviorSubject<readonly string[]>([]).asObservable(),
        ChannelActivity$: new Subject().asObservable(),
        ChannelFocus$: EMPTY,
        ActiveChannels$: new BehaviorSubject<readonly BaseRealtimeChannelClient[]>([]).asObservable(),
        get ActiveChannels(): readonly BaseRealtimeChannelClient[] {
            return [];
        },
        VideoSources$: new BehaviorSubject([]).asObservable(),
        Captures$: new BehaviorSubject(REALTIME_CAPTURES_OFF).asObservable(),
        CaptureOffers$: new BehaviorSubject(REALTIME_CAPTURE_OFFERS_NONE).asObservable(),
        Microphone$: new BehaviorSubject(REALTIME_MICROPHONE_NONE).asObservable(),
        MicrophoneMuted$: new BehaviorSubject(false).asObservable(),
        AvatarNotice$: new BehaviorSubject(null).asObservable(),
        get IsActive(): boolean {
            return false;
        },
        CurrentAgentSessionId: null,
        HasChannelBeenUsed: (): boolean => false,
        SetFocusedChannel: (): void => undefined,
        GetAudioActivity: () => null,
        ToggleMute: (): boolean => false,
        SendText: (): void => undefined,
        SetMinimized: (): void => undefined,
        EndRealtimeSession: async (): Promise<void> => undefined,
        CancelDelegation: async (): Promise<boolean> => true,
    } as unknown as RealtimeSessionService;
}

describe('NotetakerCallAgentTabComponent (DOM)', () => {
    it('renders chained session pills, switches review on click, emits latest chain ID for debrief, and hides the duplicate inner Resume session button', async () => {
        const provider = {
            CurrentUser: { ID: '99999999-9999-4999-8999-999999999999', Name: 'Amith' } as UserInfo,
            RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
                const filter = params.ExtraFilter ?? '';
                if (filter.includes(`ID = '${ROOT_SESSION_ID}'`)) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: ROOT_SESSION_ID,
                                AgentID: AGENT_ID,
                                Agent: 'Chief of Staff',
                                LastSessionID: null,
                                ClosedAt: '2026-12-09T13:00:00Z',
                                __mj_CreatedAt: '2026-12-09T12:56:00Z',
                            },
                        ],
                    };
                }
                if (filter.includes(`LastSessionID IN ('${ROOT_SESSION_ID}')`)) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: DEBRIEF_1_ID,
                                AgentID: AGENT_ID,
                                Agent: 'Chief of Staff',
                                LastSessionID: ROOT_SESSION_ID,
                                ClosedAt: '2026-12-09T13:08:00Z',
                                __mj_CreatedAt: '2026-12-09T13:04:00Z',
                            },
                        ],
                    };
                }
                if (filter.includes(`LastSessionID IN ('${DEBRIEF_1_ID}')`)) {
                    return {
                        Success: true,
                        Results: [
                            {
                                ID: DEBRIEF_2_ID,
                                AgentID: AGENT_ID,
                                Agent: 'Chief of Staff',
                                LastSessionID: DEBRIEF_1_ID,
                                ClosedAt: '2026-12-09T13:20:00Z',
                                __mj_CreatedAt: '2026-12-09T13:15:00Z',
                            },
                        ],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const loadReviewSpy = vi.fn(async (sessionId: string) => makeReview(sessionId, sessionId));
        const reviewServiceMock = {
            LoadSessionReview: loadReviewSpy,
        } as unknown as RealtimeSessionReviewService;

        const fixture = RenderComponentFixture(NotetakerCallAgentTabComponent, {
            inputs: {
                Provider: provider,
                LiveAgentSessionID: ROOT_SESSION_ID,
                DebriefAgentName: 'Chief of Staff',
            },
            providers: [
                { provide: RealtimeSessionReviewService, useValue: reviewServiceMock },
                { provide: RealtimeSessionService, useValue: createMockRealtimeService() },
            ],
        });

        // Allow async chain walk + review load to resolve
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
        fixture.detectChanges();

        // 1. Session-chain pills render for Live Call, Debrief #1, Debrief #2
        const pills = QueryAll(fixture, '.call-agent-tab__chain-pill');
        expect(pills).toHaveLength(3);
        expect(pills[0].textContent).toContain('Live Call');
        expect(pills[1].textContent).toContain('Debrief #1');
        expect(pills[2].textContent).toContain('Debrief #2');

        // 2. Duplicate inner "Resume session" button is suppressed (AllowStartLive = false)
        expect(Query(fixture, '.start-live-pill')).toBeNull();

        // 3. Clicking Debrief #1 loads its review data
        (pills[1] as HTMLButtonElement).click();
        await Promise.resolve();
        await new Promise((resolve) => setTimeout(resolve, 0));
        fixture.detectChanges();
        expect(fixture.componentInstance.SelectedSessionID).toBe(DEBRIEF_1_ID);
        expect(loadReviewSpy).toHaveBeenCalledWith(DEBRIEF_1_ID, provider);

        // 4. Clicking the single Debrief CTA emits the LATEST session in the chain (DEBRIEF_2_ID)
        const emittedTargets: Array<string | null> = [];
        fixture.componentInstance.StartDebriefRequested.subscribe((id) => emittedTargets.push(id));
        const debriefBtn = Query(fixture, '.call-agent-tab__actions button') as HTMLButtonElement | null;
        expect(debriefBtn?.textContent).toContain('Debrief with Agent (Interactive)');
        debriefBtn!.click();
        expect(emittedTargets).toEqual([DEBRIEF_2_ID]);

        fixture.destroy();
    });
});
