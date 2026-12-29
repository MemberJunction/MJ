import { BehaviorSubject, EMPTY, Subject } from 'rxjs';
import { describe, expect, it } from 'vitest';
import { Query, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    REALTIME_CAPTURE_OFFERS_NONE,
    REALTIME_CAPTURES_OFF,
    REALTIME_MICROPHONE_NONE,
    type BaseRealtimeChannelClient,
    type RealtimeConnectionState,
} from '@memberjunction/realtime-runtime';
import { RealtimeSessionService } from '../services/realtime-session.service';
import { NotetakerLiveAgentRailComponent } from './notetaker-live-agent-rail.component';

describe('NotetakerLiveAgentRailComponent (DOM)', () => {
    it('suppresses password-manager overlays on the Ask input, shows immediate Ask thinking feedback, and reveals channel tabs only on demand', () => {
        const connection$ = new BehaviorSubject<RealtimeConnectionState>('listening');
        const delegationProgress$ = new Subject<{ CallID: string; Step: string; Message: string }>();
        const delegationResult$ = new Subject<{ CallID: string; Success: boolean; Output: string }>();
        const inFlightClientTools$ = new BehaviorSubject<readonly string[]>([]);
        const channelActivity$ = new Subject<{ ChannelName: string }>();
        const activeChannels$ = new BehaviorSubject<readonly BaseRealtimeChannelClient[]>([]);

        const mockRuntime = {
            Captions$: EMPTY,
            ConnectionState$: connection$.asObservable(),
            DelegationProgress$: delegationProgress$.asObservable(),
            DelegationResult$: delegationResult$.asObservable(),
            DelegationNarration$: EMPTY,
            ThoughtNarration$: EMPTY,
            ModelName$: new BehaviorSubject<string | null>(null).asObservable(),
            Active$: new BehaviorSubject<boolean>(true).asObservable(),
            InFlightClientTools$: inFlightClientTools$.asObservable(),
            ChannelActivity$: channelActivity$.asObservable(),
            ChannelFocus$: EMPTY,
            ActiveChannels$: activeChannels$.asObservable(),
            get ActiveChannels(): readonly BaseRealtimeChannelClient[] {
                return activeChannels$.value;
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

        const fixture = RenderComponentFixture(NotetakerLiveAgentRailComponent, {
            inputs: {
                LeadAgentName: 'Chief of Staff',
                SelectedAgentIds: ['11111111-1111-4111-8111-111111111111'],
                IsActive: false,
            },
            providers: [{ provide: RealtimeSessionService, useValue: mockRuntime }],
        });
        fixture.detectChanges();

        // Password-manager suppression attributes on Ask input
        const askInput = Query(fixture, '.live-cards-rail__ask-input') as HTMLInputElement | null;
        expect(askInput).not.toBeNull();
        expect(askInput?.getAttribute('type')).toBe('search');
        expect(askInput?.getAttribute('name')).toBe('notetaker-live-agent-ask');
        expect(askInput?.getAttribute('autocomplete')).toBe('off');
        expect(askInput?.getAttribute('data-1p-ignore')).toBe('true');
        expect(askInput?.getAttribute('data-lpignore')).toBe('true');
        expect(askInput?.getAttribute('data-bwignore')).toBe('true');
        expect(askInput?.getAttribute('data-form-type')).toBe('other');

        // Channel tabs remain hidden while only Cards is active
        expect(fixture.componentInstance.ShowChannelTabs).toBe(false);
        channelActivity$.next({ ChannelName: 'Cards' });
        expect(fixture.componentInstance.ShowChannelTabs).toBe(false);
        channelActivity$.next({ ChannelName: 'Whiteboard' });
        expect(fixture.componentInstance.ShowChannelTabs).toBe(true);

        // Activate and submit an Ask prompt -> immediate working banner appears
        fixture.componentRef.setInput('IsActive', true);
        fixture.componentInstance.AskPrompt = 'Look up Acme renewal status';
        fixture.componentInstance.SubmitAskPrompt();
        fixture.detectChanges();

        const banner = Query(fixture, '.live-cards-rail__ask-banner');
        expect(banner).not.toBeNull();
        expect(banner?.textContent).toContain('Sent to Chief of Staff: "Look up Acme renewal status" — thinking…');

        // Model enters thinking then returns to listening -> Ask banner clears cleanly
        connection$.next('thinking');
        fixture.detectChanges();
        expect(Query(fixture, '.live-cards-rail__ask-banner')).not.toBeNull();

        connection$.next('listening');
        fixture.detectChanges();
        expect(Query(fixture, '.live-cards-rail__ask-banner')).toBeNull();
    });
});
