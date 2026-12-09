import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, OnInit, Optional, Output } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Subscription } from 'rxjs';
import type {
    RealtimeOpenAppEvent,
    RealtimeOpenEntityRecordEvent,
    RealtimeOpenUrlEvent,
    RealtimeRunProposedActionEvent,
} from '@memberjunction/ai-core-plus';
import type { UserInfo } from '@memberjunction/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import type { INotetakerAudioTap, RealtimeConnectionState } from '@memberjunction/realtime-runtime';
import { RealtimeCardsChannel } from '../components/realtime/cards/realtime-cards-channel';
import { RealtimeSessionOverlayComponent } from '../components/realtime/realtime-session-overlay.component';
import { FormatElapsed } from '../components/realtime/realtime-session-state';
import { RealtimeSessionService } from '../services/realtime-session.service';
import type { BrowserNotetakerActiveSpeakerState } from './browser-notetaker-audio-tap';
import { NOTETAKER_LIVE_CALL_ALLOWED_CHANNELS } from './notetaker-live-agent-prefs';

/** Interval (ms) for updating the immediate Ask Agent elapsed counter. */
const ASK_ELAPSED_TICK_MS = 1000;
/** Safety timeout (ms) after which the immediate Ask Agent working banner auto-clears if no card/turn completion arrives. */
const ASK_FEEDBACK_TIMEOUT_MS = 25_000;
/** Maximum characters shown in the inline Ask prompt preview before truncating with an ellipsis. */
const ASK_PROMPT_PREVIEW_MAX_CHARS = 72;

/**
 * Side-by-side Live Cards Rail embedded inside Notetaker Studio during active recording.
 *
 * Hosts `<mj-realtime-session-overlay>` in compact surface-only/cards-rail mode
 * (`chrome: 'console'`, `showOrb: false`, `showTranscript: false`, `showHeader: false`,
 * `showComposer: false`, `showChannelTabs: false`, `showSurfacePanel: true`,
 * `outputMode: 'listen-only'`, `toolPolicy: 'read-only'`, `allowedChannels: ['Cards', 'ClientContextChannel']`)
 * alongside a password-manager-safe "Ask Agent" prompt bar with immediate thinking feedback.
 *
 * Strictly L2: zero Router or Explorer imports; all card navigation/action intents bubble via `@Output()`.
 */
@Component({
    standalone: true,
    selector: 'mj-notetaker-live-agent-rail',
    imports: [FormsModule, MJButtonDirective, RealtimeSessionOverlayComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <aside class="live-cards-rail" aria-label="Live Call Agent cards">
            <header class="live-cards-rail__header">
                <div class="live-cards-rail__identity">
                    <span
                        class="live-cards-rail__dot"
                        [class.live-cards-rail__dot--active]="IsActive && !IsAgentWorking"
                        [class.live-cards-rail__dot--working]="IsActive && IsAgentWorking"
                        aria-hidden="true">
                    </span>
                    <div class="live-cards-rail__titles">
                        <h3 class="live-cards-rail__title">
                            <i class="fa-solid fa-layer-group" aria-hidden="true"></i>
                            Live Call Agent
                        </h3>
                        <span class="live-cards-rail__meta">
                            {{ LeadAgentName }}
                            @if (ColleagueCount > 0) {
                                <span>+{{ ColleagueCount }} {{ ColleagueCount === 1 ? 'colleague' : 'colleagues' }}</span>
                            }
                            · {{ StatusLabel }}
                        </span>
                    </div>
                </div>

                <div class="live-cards-rail__actions">
                    @if (IsActive && ActiveSpeakerState !== 'silence') {
                        <span class="live-cards-rail__speaker-pill" [attr.data-speaker]="ActiveSpeakerState">
                            <i class="fa-solid fa-wave-square" aria-hidden="true"></i>
                            {{ SpeakerBadgeLabel }}
                        </span>
                    }

                    @if (IsActive) {
                        <button
                            mjButton
                            variant="outline"
                            size="sm"
                            [disabled]="IsStarting"
                            (click)="StopRequested.emit()">
                            <i class="fa-solid fa-stop" aria-hidden="true"></i>
                            Stop Agent
                        </button>
                    } @else {
                        <button
                            mjButton
                            variant="primary"
                            size="sm"
                            [disabled]="IsStarting || SelectedAgentIds.length === 0"
                            (click)="StartRequested.emit()">
                            @if (IsStarting) {
                                <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                                Connecting…
                            } @else {
                                <i class="fa-solid fa-wand-magic-sparkles" aria-hidden="true"></i>
                                Start Agent
                            }
                        </button>
                    }
                </div>
            </header>

            @if (ErrorMessage) {
                <div class="live-cards-rail__error" role="alert">
                    <i class="fa-solid fa-triangle-exclamation" aria-hidden="true"></i>
                    <span>{{ ErrorMessage }}</span>
                </div>
            }

            @if (IsActive && PendingAskPrompt) {
                <div class="live-cards-rail__ask-banner" role="status" aria-live="polite">
                    <span class="live-cards-rail__ask-pulse" aria-hidden="true"></span>
                    <span class="live-cards-rail__ask-status">
                        Sent to {{ LeadAgentName }}: "{{ PendingAskPreview }}" — thinking…
                    </span>
                    <span class="live-cards-rail__ask-elapsed">({{ PendingAskElapsedLabel }})</span>
                </div>
            }

            <div class="live-cards-rail__surface">
                @if (IsActive) {
                    <mj-realtime-session-overlay
                        class="live-cards-rail__overlay"
                        [Provider]="Provider"
                        [CurrentUser]="CurrentUser"
                        [AgentName]="LeadAgentName"
                        [Chrome]="'console'"
                        [Compact]="true"
                        [ShowHeader]="false"
                        [ShowOrb]="false"
                        [ShowTranscript]="false"
                        [ShowComposer]="false"
                        [ShowChannelTabs]="ShowChannelTabs"
                        [ShowChannels]="false"
                        [ShowActivityRail]="false"
                        [ShowSurfacePanel]="true"
                        [ShowMinimize]="false"
                        [ShowEnd]="false"
                        [AllowTextReveal]="false"
                        [AllowTyping]="false"
                        [AllowResize]="false"
                        [OutputMode]="'listen-only'"
                        [ToolPolicy]="'read-only'"
                        [AllowedChannels]="AllowedChannels"
                        [ExternalAudioTap]="ExternalAudioTap"
                        [AgentIds]="SelectedAgentIds"
                        (OpenEntityRecord)="OpenEntityRecord.emit($event)"
                        (OpenApp)="OpenApp.emit($event)"
                        (OpenUrl)="OpenUrl.emit($event)"
                        (RunProposedAction)="RunProposedAction.emit($event)"
                        (Ended)="SessionEnded.emit()">
                    </mj-realtime-session-overlay>
                } @else {
                    <div class="live-cards-rail__idle">
                        <i class="fa-solid fa-wand-magic-sparkles live-cards-rail__idle-icon" aria-hidden="true"></i>
                        <p class="live-cards-rail__idle-title">Silent Live Call Assistant</p>
                        <p class="live-cards-rail__idle-copy">
                            Start the Live Call Agent to receive silent, read-only cards with verified record lookups,
                            talking points, and follow-up suggestions while recording continues uninterrupted.
                        </p>
                    </div>
                }
            </div>

            <footer class="live-cards-rail__ask-bar">
                <input
                    type="search"
                    name="notetaker-live-agent-ask"
                    class="live-cards-rail__ask-input"
                    placeholder="Ask agent silently for a lookup or card…"
                    autocomplete="off"
                    data-1p-ignore="true"
                    data-lpignore="true"
                    data-bwignore="true"
                    data-form-type="other"
                    spellcheck="true"
                    [disabled]="!IsActive"
                    [(ngModel)]="AskPrompt"
                    (keydown.enter)="SubmitAskPrompt()" />
                <button
                    mjButton
                    variant="secondary"
                    size="sm"
                    [disabled]="!IsActive || !AskPrompt.trim()"
                    (click)="SubmitAskPrompt()">
                    <i class="fa-solid fa-paper-plane" aria-hidden="true"></i>
                    Ask
                </button>
            </footer>
        </aside>
    `,
    styles: [`
        :host {
            display: flex;
            flex-direction: column;
            min-height: 0;
            min-width: 0;
            height: 100%;
        }
        .live-cards-rail {
            display: flex;
            flex-direction: column;
            flex: 1;
            min-height: 0;
            background: var(--mj-bg-surface);
            border: 1px solid var(--mj-border-default);
            border-radius: 10px;
            overflow: hidden;
        }
        .live-cards-rail__header {
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 8px;
            padding: 10px 12px;
            border-bottom: 1px solid var(--mj-border-subtle);
            background: var(--mj-bg-surface-card);
        }
        .live-cards-rail__identity {
            display: flex;
            align-items: center;
            gap: 8px;
            min-width: 0;
        }
        .live-cards-rail__dot {
            width: 8px;
            height: 8px;
            border-radius: 50%;
            flex-shrink: 0;
            background: var(--mj-border-strong);
        }
        .live-cards-rail__dot--active {
            background: var(--mj-status-success);
        }
        .live-cards-rail__dot--working {
            background: var(--mj-brand-primary);
            box-shadow: 0 0 0 0 color-mix(in srgb, var(--mj-brand-primary) 45%, transparent);
            animation: live-rail-working-pulse 1.5s ease-in-out infinite;
        }
        @keyframes live-rail-working-pulse {
            0%, 100% {
                opacity: 1;
                box-shadow: 0 0 0 0 color-mix(in srgb, var(--mj-brand-primary) 45%, transparent);
            }
            50% {
                opacity: 0.6;
                box-shadow: 0 0 0 5px color-mix(in srgb, var(--mj-brand-primary) 0%, transparent);
            }
        }
        .live-cards-rail__titles {
            display: flex;
            flex-direction: column;
            min-width: 0;
        }
        .live-cards-rail__title {
            margin: 0;
            font-size: 13px;
            font-weight: 600;
            color: var(--mj-text-primary);
            display: flex;
            align-items: center;
            gap: 6px;
        }
        .live-cards-rail__title i {
            color: var(--mj-brand-primary);
        }
        .live-cards-rail__meta {
            font-size: 11px;
            color: var(--mj-text-muted);
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
        }
        .live-cards-rail__actions {
            display: flex;
            align-items: center;
            gap: 6px;
            flex-shrink: 0;
        }
        .live-cards-rail__speaker-pill {
            display: inline-flex;
            align-items: center;
            gap: 4px;
            padding: 2px 7px;
            border-radius: 999px;
            font-size: 11px;
            font-weight: 600;
            background: var(--mj-status-info-bg);
            color: var(--mj-status-info-text);
            border: 1px solid var(--mj-status-info-border);
        }
        .live-cards-rail__error {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 8px 12px;
            font-size: 12px;
            background: var(--mj-status-error-bg);
            color: var(--mj-status-error-text);
            border-bottom: 1px solid var(--mj-status-error-border);
        }
        .live-cards-rail__ask-banner {
            display: flex;
            align-items: center;
            gap: 7px;
            padding: 7px 12px;
            font-size: 12px;
            background: color-mix(in srgb, var(--mj-brand-primary) 10%, var(--mj-bg-surface));
            color: var(--mj-text-primary);
            border-bottom: 1px solid color-mix(in srgb, var(--mj-brand-primary) 26%, var(--mj-border-subtle));
        }
        .live-cards-rail__ask-pulse {
            width: 7px;
            height: 7px;
            border-radius: 50%;
            flex-shrink: 0;
            background: var(--mj-brand-primary);
            animation: live-rail-working-pulse 1.5s ease-in-out infinite;
        }
        .live-cards-rail__ask-status {
            flex: 1;
            min-width: 0;
            overflow: hidden;
            text-overflow: ellipsis;
            white-space: nowrap;
            font-weight: 500;
        }
        .live-cards-rail__ask-elapsed {
            flex-shrink: 0;
            font-variant-numeric: tabular-nums;
            font-size: 11px;
            color: var(--mj-text-secondary);
        }
        .live-cards-rail__surface {
            position: relative;
            flex: 1;
            min-height: 220px;
            overflow: hidden;
            display: flex;
            flex-direction: column;
        }
        .live-cards-rail__overlay {
            position: relative;
            flex: 1;
            min-height: 0;
            display: block;
            height: 100%;
        }
        .live-cards-rail__idle {
            flex: 1;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            gap: 8px;
            padding: 24px 18px;
            text-align: center;
        }
        .live-cards-rail__idle-icon {
            font-size: 22px;
            color: var(--mj-brand-primary);
        }
        .live-cards-rail__idle-title {
            margin: 0;
            font-size: 13px;
            font-weight: 600;
            color: var(--mj-text-primary);
        }
        .live-cards-rail__idle-copy {
            margin: 0;
            max-width: 260px;
            font-size: 12px;
            line-height: 1.45;
            color: var(--mj-text-muted);
        }
        .live-cards-rail__ask-bar {
            display: flex;
            align-items: center;
            gap: 6px;
            padding: 8px 10px;
            border-top: 1px solid var(--mj-border-subtle);
            background: var(--mj-bg-surface-card);
        }
        .live-cards-rail__ask-input {
            flex: 1;
            min-width: 0;
            padding: 6px 9px;
            border-radius: 6px;
            border: 1px solid var(--mj-border-default);
            background: var(--mj-bg-surface);
            color: var(--mj-text-primary);
            font-size: 12px;
        }
        .live-cards-rail__ask-input:focus {
            outline: none;
            border-color: var(--mj-border-focus);
            box-shadow: 0 0 0 3px color-mix(in srgb, var(--mj-brand-primary) 15%, transparent);
        }
        .live-cards-rail__ask-input:disabled {
            opacity: 0.6;
            cursor: not-allowed;
        }
    `],
})
export class NotetakerLiveAgentRailComponent extends BaseAngularComponent implements OnInit, OnDestroy {
    private readonly subs = new Subscription();
    private cardsEngineSub: Subscription | null = null;
    private readonly activeDelegationIds = new Set<string>();
    private readonly activeSurfaceChannels = new Set<string>(['cards']);
    private inFlightClientToolCount = 0;
    private connectionState: RealtimeConnectionState = 'closed';
    private _isActive = false;

    private askElapsedTimer: ReturnType<typeof setInterval> | null = null;
    private askTimeoutHandle: ReturnType<typeof setTimeout> | null = null;
    private askStartedAtMs: number | null = null;
    private askObservedBusy = false;

    constructor(
        @Optional() private readonly cdr?: ChangeDetectorRef,
        @Optional() private readonly realtimeSession?: RealtimeSessionService,
    ) {
        super();
    }

    @Input() public CurrentUser: UserInfo | null = null;
    @Input() public LeadAgentName = 'Assistant';
    @Input() public SelectedAgentIds: string[] = [];
    @Input()
    public set IsActive(value: boolean) {
        this._isActive = Boolean(value);
        if (!this._isActive) {
            this.clearPendingAsk();
            this.resetActiveSurfaceChannels();
        }
    }
    public get IsActive(): boolean {
        return this._isActive;
    }
    @Input() public IsStarting = false;
    @Input() public ErrorMessage: string | null = null;
    @Input() public ExternalAudioTap: INotetakerAudioTap | null = null;
    @Input() public ActiveSpeakerState: BrowserNotetakerActiveSpeakerState = 'silence';

    @Output() public StartRequested = new EventEmitter<void>();
    @Output() public StopRequested = new EventEmitter<void>();
    @Output() public SessionEnded = new EventEmitter<void>();
    @Output() public AskAgentSubmitted = new EventEmitter<string>();

    @Output() public OpenEntityRecord = new EventEmitter<RealtimeOpenEntityRecordEvent>();
    @Output() public OpenApp = new EventEmitter<RealtimeOpenAppEvent>();
    @Output() public OpenUrl = new EventEmitter<RealtimeOpenUrlEvent>();
    @Output() public RunProposedAction = new EventEmitter<RealtimeRunProposedActionEvent>();

    public readonly AllowedChannels: string[] = [...NOTETAKER_LIVE_CALL_ALLOWED_CHANNELS];
    public AskPrompt = '';

    /** Most recently submitted Ask prompt awaiting a card or turn completion (null when idle). */
    public PendingAskPrompt: string | null = null;
    /** Formatted live elapsed duration for {@link PendingAskPrompt}. */
    public PendingAskElapsedLabel = '0s';

    /** Truncated prompt preview shown in the immediate Ask feedback banner. */
    public get PendingAskPreview(): string {
        const raw = this.PendingAskPrompt ?? '';
        if (raw.length <= ASK_PROMPT_PREVIEW_MAX_CHARS) {
            return raw;
        }
        return `${raw.slice(0, ASK_PROMPT_PREVIEW_MAX_CHARS - 1).trimEnd()}…`;
    }

    /** True once a second surface channel (e.g. Whiteboard, ArtifactWorkspace, InteractiveComponent) becomes active. */
    public get ShowChannelTabs(): boolean {
        return this.activeSurfaceChannels.size > 1;
    }

    /** True while the active realtime session is thinking, running client/delegated tools, or awaiting an Ask prompt. */
    public get IsAgentWorking(): boolean {
        return (
            this.IsActive &&
            (this.connectionState === 'thinking' ||
                this.activeDelegationIds.size > 0 ||
                this.inFlightClientToolCount > 0 ||
                this.PendingAskPrompt !== null)
        );
    }

    public ngOnInit(): void {
        if (!this.realtimeSession) {
            return;
        }
        this.subs.add(
            this.realtimeSession.ConnectionState$.subscribe((state) => {
                this.connectionState = state;
                if (state === 'closed' || state === 'error') {
                    this.activeDelegationIds.clear();
                    this.inFlightClientToolCount = 0;
                    this.clearPendingAsk();
                    this.resetActiveSurfaceChannels();
                } else if (state === 'thinking' || state === 'speaking') {
                    if (this.PendingAskPrompt !== null) {
                        this.askObservedBusy = true;
                    }
                } else if (
                    state === 'listening' &&
                    this.PendingAskPrompt !== null &&
                    this.askObservedBusy &&
                    this.activeDelegationIds.size === 0 &&
                    this.inFlightClientToolCount === 0
                ) {
                    this.clearPendingAsk();
                }
                this.cdr?.markForCheck();
            }),
        );
        this.subs.add(
            this.realtimeSession.DelegationProgress$.subscribe((progress) => {
                if (progress.CallID) {
                    this.activeDelegationIds.add(progress.CallID);
                    if (this.PendingAskPrompt !== null) {
                        this.askObservedBusy = true;
                    }
                    this.cdr?.markForCheck();
                }
            }),
        );
        this.subs.add(
            this.realtimeSession.DelegationResult$.subscribe((result) => {
                if (result.CallID) {
                    this.activeDelegationIds.delete(result.CallID);
                    if (
                        this.PendingAskPrompt !== null &&
                        this.activeDelegationIds.size === 0 &&
                        this.connectionState === 'listening' &&
                        this.inFlightClientToolCount === 0
                    ) {
                        this.clearPendingAsk();
                    }
                    this.cdr?.markForCheck();
                }
            }),
        );
        if (this.realtimeSession.InFlightClientTools$) {
            this.subs.add(
                this.realtimeSession.InFlightClientTools$.subscribe((tools) => {
                    this.inFlightClientToolCount = tools.length;
                    if (tools.length > 0 && this.PendingAskPrompt !== null) {
                        this.askObservedBusy = true;
                    }
                    this.cdr?.markForCheck();
                }),
            );
        }
        if (this.realtimeSession.ChannelActivity$) {
            this.subs.add(
                this.realtimeSession.ChannelActivity$.subscribe((plugin) => {
                    const key = plugin?.ChannelName?.trim().toLowerCase() ?? '';
                    if (key && key !== 'clientcontextchannel') {
                        this.activeSurfaceChannels.add(key);
                        this.cdr?.markForCheck();
                    }
                }),
            );
        }
        if (this.realtimeSession.ActiveChannels$) {
            this.subs.add(
                this.realtimeSession.ActiveChannels$.subscribe((channels) => {
                    this.cardsEngineSub?.unsubscribe();
                    this.cardsEngineSub = null;
                    const cardsChannel = channels.find((ch) => ch instanceof RealtimeCardsChannel);
                    if (cardsChannel instanceof RealtimeCardsChannel) {
                        this.cardsEngineSub = cardsChannel.Engine.Changed$.subscribe(() => {
                            if (this.PendingAskPrompt !== null) {
                                this.clearPendingAsk();
                                this.cdr?.markForCheck();
                            }
                        });
                    }
                }),
            );
        }
    }

    public ngOnDestroy(): void {
        this.clearPendingAsk();
        this.cardsEngineSub?.unsubscribe();
        this.cardsEngineSub = null;
        this.subs.unsubscribe();
    }

    public get ColleagueCount(): number {
        return Math.max(0, this.SelectedAgentIds.length - 1);
    }

    public get StatusLabel(): string {
        if (this.IsStarting) {
            return 'Connecting…';
        }
        if (this.IsAgentWorking) {
            return 'Working…';
        }
        return this.IsActive ? 'Listening silently' : 'Ready';
    }

    public get SpeakerBadgeLabel(): string {
        switch (this.ActiveSpeakerState) {
            case 'user':
                return 'You';
            case 'remote':
                return 'Remote';
            case 'both':
                return 'Both';
            default:
                return '';
        }
    }

    public SubmitAskPrompt(): void {
        const text = this.AskPrompt.trim();
        if (!this.IsActive || !text) {
            return;
        }
        this.AskPrompt = '';
        this.beginPendingAsk(text);
        this.AskAgentSubmitted.emit(text);
    }

    private beginPendingAsk(prompt: string): void {
        this.clearPendingAsk();
        this.PendingAskPrompt = prompt;
        this.askStartedAtMs = Date.now();
        this.PendingAskElapsedLabel = '0s';
        this.askObservedBusy = this.connectionState === 'thinking' || this.activeDelegationIds.size > 0;
        this.askElapsedTimer = setInterval(() => {
            if (this.askStartedAtMs !== null) {
                this.PendingAskElapsedLabel = FormatElapsed(Math.max(0, Date.now() - this.askStartedAtMs));
                this.cdr?.markForCheck();
            }
        }, ASK_ELAPSED_TICK_MS);
        this.askTimeoutHandle = setTimeout(() => {
            this.clearPendingAsk();
            this.cdr?.markForCheck();
        }, ASK_FEEDBACK_TIMEOUT_MS);
        this.cdr?.markForCheck();
    }

    private resetActiveSurfaceChannels(): void {
        this.activeSurfaceChannels.clear();
        this.activeSurfaceChannels.add('cards');
    }

    private clearPendingAsk(): void {
        if (this.askElapsedTimer !== null) {
            clearInterval(this.askElapsedTimer);
            this.askElapsedTimer = null;
        }
        if (this.askTimeoutHandle !== null) {
            clearTimeout(this.askTimeoutHandle);
            this.askTimeoutHandle = null;
        }
        this.PendingAskPrompt = null;
        this.askStartedAtMs = null;
        this.PendingAskElapsedLabel = '0s';
        this.askObservedBusy = false;
    }
}
