import { BehaviorSubject, EMPTY, Subject } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, IRemoteOperationProvider, UserInfo } from '@memberjunction/core';
import { Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    REALTIME_CAPTURE_OFFERS_NONE,
    REALTIME_CAPTURES_OFF,
    REALTIME_MICROPHONE_NONE,
    type BaseRealtimeChannelClient,
    type RealtimeCaption,
    type RealtimeConnectionState,
} from '@memberjunction/realtime-runtime';
import { RealtimeSessionService } from '../services/realtime-session.service';
import { NotetakerStudioComponent } from './notetaker-studio.component';

const OWNER_USER_ID = '11111111-1111-4111-8111-111111111111';

function createMockProvider(): IMetadataProvider & IRemoteOperationProvider {
    return {
        CurrentUser: { ID: OWNER_USER_ID, Name: 'Amith' } as UserInfo,
        RunView: vi.fn(async () => ({ Success: true, Results: [] })),
        GetEntityObject: vi.fn(),
        RouteOperation: vi.fn(async () => ({ Success: true, Output: {} })),
    } as unknown as IMetadataProvider & IRemoteOperationProvider;
}

function createMockRealtimeService(captions$: BehaviorSubject<RealtimeCaption[]>): RealtimeSessionService {
    return {
        Captions$: captions$.asObservable(),
        ConnectionState$: new BehaviorSubject<RealtimeConnectionState>('listening').asObservable(),
        DelegationProgress$: new Subject().asObservable(),
        DelegationResult$: new Subject().asObservable(),
        DelegationNarration$: EMPTY,
        ThoughtNarration$: EMPTY,
        ModelName$: new BehaviorSubject<string | null>(null).asObservable(),
        Active$: new BehaviorSubject<boolean>(true).asObservable(),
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
            return true;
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

describe('NotetakerStudioComponent Live Transcript Auto-Scroll & Fresh Highlight (DOM)', () => {
    beforeEach(() => {
        vi.useFakeTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('auto-scrolls on new/grown entries, highlights fresh entries for 2.5s, pauses on manual scroll-up with Jump-to-latest button, scrolls on tab switch, and cleans timers on destroy', () => {
        const captions$ = new BehaviorSubject<RealtimeCaption[]>([]);
        const mockRuntime = createMockRealtimeService(captions$);
        const provider = createMockProvider();

        // Execute requestAnimationFrame synchronously via fake timers so scroll checks are deterministic.
        vi.spyOn(globalThis, 'requestAnimationFrame').mockImplementation((cb: FrameRequestCallback) => {
            return setTimeout(() => cb(Date.now()), 0) as unknown as number;
        });
        vi.spyOn(globalThis, 'cancelAnimationFrame').mockImplementation((id: number) => {
            clearTimeout(id as unknown as ReturnType<typeof setTimeout>);
        });

        const fixture = RenderComponentFixture(NotetakerStudioComponent, {
            inputs: {
                Provider: provider,
                LiveCallAgentEnabledOverride: false,
            },
            providers: [{ provide: RealtimeSessionService, useValue: mockRuntime }],
        });
        const comp = fixture.componentInstance;

        // Enter live recording mode on the Live Transcript tab and wire the caption subscription.
        comp.Mode = 'recording';
        comp.IsRecording = true;
        comp.IsLiveAgentActive = true;
        comp.ActiveRecordingLeftTab = 'transcript';
        (comp as unknown as { subscribeLiveTranscript: () => void }).subscribeLiveTranscript();
        fixture.detectChanges();

        const scroller = Query(fixture, '.live-transcript-pane') as HTMLElement | null;
        expect(scroller).not.toBeNull();
        const scrollToSpy = vi.fn();
        Object.defineProperty(scroller!, 'scrollTo', { value: scrollToSpy, configurable: true });
        Object.defineProperty(scroller!, 'scrollHeight', { value: 600, configurable: true });
        Object.defineProperty(scroller!, 'clientHeight', { value: 200, configurable: true });
        Object.defineProperty(scroller!, 'scrollTop', { value: 400, writable: true, configurable: true });

        // 1. New entry arrives -> highlighted with .nt-transcript-entry--fresh and smooth auto-scrolled to bottom.
        captions$.next([{ Role: 'User', Text: 'First speaker turn' }]);
        fixture.detectChanges();
        vi.advanceTimersByTime(16);

        let rows = QueryAll(fixture, '.live-transcript-row');
        expect(rows).toHaveLength(1);
        expect(rows[0].classList.contains('nt-transcript-entry--fresh')).toBe(true);
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 600, behavior: 'smooth' });

        // 2. Entry grows before 2.5s elapses -> timer resets and auto-scroll triggers again.
        vi.advanceTimersByTime(1500);
        scrollToSpy.mockClear();
        captions$.next([{ Role: 'User', Text: 'First speaker turn — expanded with more words' }]);
        fixture.detectChanges();
        vi.advanceTimersByTime(16);

        expect(comp.IsLiveTranscriptTurnFresh('User-0')).toBe(true);
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 600, behavior: 'smooth' });

        // 3. After full 2.5s window from last update, highlight clears automatically.
        vi.advanceTimersByTime(2500);
        fixture.detectChanges();
        rows = QueryAll(fixture, '.live-transcript-row');
        expect(comp.IsLiveTranscriptTurnFresh('User-0')).toBe(false);
        expect(rows[0].classList.contains('nt-transcript-entry--fresh')).toBe(false);

        // 4. User scrolls up >48px from bottom -> auto-scroll pauses and floating "Jump to latest" button appears.
        scrollToSpy.mockClear();
        scroller!.scrollTop = 100; // distanceFromBottom = 600 - 100 - 200 = 300 > 48
        scroller!.dispatchEvent(new Event('scroll'));
        fixture.detectChanges();

        expect(comp.IsLiveTranscriptAutoScrollActive).toBe(false);
        expect(comp.ShowJumpToLatestTranscript).toBe(true);
        const jumpBtn = Query(fixture, '.live-transcript-jump-wrap button') as HTMLButtonElement | null;
        expect(jumpBtn).not.toBeNull();
        expect(jumpBtn?.textContent).toContain('Jump to latest');

        // Incoming entry while paused does NOT auto-scroll, but still highlights as fresh.
        captions$.next([
            { Role: 'User', Text: 'First speaker turn — expanded with more words' },
            { Role: 'User', Text: 'Second speaker turn' },
        ]);
        fixture.detectChanges();
        vi.advanceTimersByTime(16);

        expect(scrollToSpy).not.toHaveBeenCalled();
        expect(comp.IsLiveTranscriptTurnFresh('User-1')).toBe(true);

        // 5. Clicking "Jump to latest" scrolls smoothly to bottom, re-engages auto-scroll, and hides button.
        jumpBtn!.click();
        fixture.detectChanges();

        expect(comp.IsLiveTranscriptAutoScrollActive).toBe(true);
        expect(scrollToSpy).toHaveBeenCalledWith({ top: 600, behavior: 'smooth' });
        expect(Query(fixture, '.live-transcript-jump-wrap button')).toBeNull();

        // 6. Switching from Scratchpad back to Live Transcript scrolls straight to latest when auto-scroll is active.
        comp.SetActiveRecordingLeftTab('scratchpad');
        fixture.detectChanges();

        comp.SetActiveRecordingLeftTab('transcript');
        fixture.detectChanges();
        const scrollerAfterSwitch = Query(fixture, '.live-transcript-pane') as HTMLElement | null;
        const switchScrollSpy = vi.fn();
        Object.defineProperty(scrollerAfterSwitch!, 'scrollTo', { value: switchScrollSpy, configurable: true });
        Object.defineProperty(scrollerAfterSwitch!, 'scrollHeight', { value: 720, configurable: true });
        vi.advanceTimersByTime(16);

        expect(switchScrollSpy).toHaveBeenCalledWith({ top: 720, behavior: 'auto' });

        // 7. ngOnDestroy cleans up all pending highlight timers so zero timers leak.
        captions$.next([
            { Role: 'User', Text: 'First speaker turn — expanded with more words' },
            { Role: 'User', Text: 'Second speaker turn' },
            { Role: 'User', Text: 'Third turn right before destroy' },
        ]);
        expect(comp.IsLiveTranscriptTurnFresh('User-2')).toBe(true);
        expect(vi.getTimerCount()).toBeGreaterThan(0);

        fixture.destroy();
        expect(comp.IsLiveTranscriptTurnFresh('User-2')).toBe(false);
        expect(vi.getTimerCount()).toBe(0);
    });

    it('filters out agent side-channel turns by default and reveals them when "Show agent turns" is toggled on', () => {
        const captions$ = new BehaviorSubject<RealtimeCaption[]>([]);
        const mockRuntime = createMockRealtimeService(captions$);
        const provider = createMockProvider();

        const fixture = RenderComponentFixture(NotetakerStudioComponent, {
            inputs: {
                Provider: provider,
                LiveCallAgentEnabledOverride: false,
            },
            providers: [{ provide: RealtimeSessionService, useValue: mockRuntime }],
        });
        const comp = fixture.componentInstance;

        comp.Mode = 'recording';
        comp.IsRecording = true;
        comp.IsLiveAgentActive = true;
        comp.ActiveRecordingLeftTab = 'transcript';
        (comp as unknown as { subscribeLiveTranscript: () => void }).subscribeLiveTranscript();

        captions$.next([
            { Role: 'User', Text: 'We should finalize Q3 pricing today.' },
            { Role: 'Assistant', Text: 'Surfacing pricing sheet card silently.' },
            { Role: 'User', Text: 'Agreed, let us review tier discounts.' },
        ]);
        fixture.detectChanges();

        // Default: only User turns are visible; assistant side-channel turns are filtered out
        expect(comp.ShowAgentLiveTranscriptTurns).toBe(false);
        expect(comp.AgentLiveTranscriptTurnCount).toBe(1);
        expect(QueryAll(fixture, '.live-transcript-row')).toHaveLength(2);

        // Toggle "Show agent turns" checkbox on -> assistant turn appears
        const toggleInput = Query(fixture, '.live-transcript-agent-toggle input[type="checkbox"]') as HTMLInputElement | null;
        expect(toggleInput).not.toBeNull();
        comp.ToggleShowAgentLiveTranscriptTurns(true);
        fixture.detectChanges();
        expect(QueryAll(fixture, '.live-transcript-row')).toHaveLength(3);

        fixture.destroy();
    });
});
