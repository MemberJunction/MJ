import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    EventEmitter,
    Input,
    Optional,
    Output,
} from '@angular/core';
import type {
    RealtimeOpenAppEvent,
    RealtimeOpenEntityRecordEvent,
    RealtimeOpenUrlEvent,
    RealtimeRunProposedActionEvent,
} from '@memberjunction/ai-core-plus';
import type { UserInfo } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJAlertComponent, MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { RealtimeSessionOverlayComponent } from '../components/realtime/realtime-session-overlay.component';
import {
    RealtimeSessionReview,
    RealtimeSessionReviewService,
} from '../services/realtime-session-review.service';
import {
    LoadNotetakerAgentSessionChain,
    type NotetakerAgentSessionChainItem,
} from './notetaker-live-agent-prefs';

/**
 * Embedded `Call Agent` detail tab for completed Notetaker sessions with a linked `LiveAgentSessionID`.
 *
 * Walks the forward `LastSessionID` chain (`Live Call` -> `Debrief #1` -> `Debrief #2` ...) so users can
 * inspect any session leg's full review (transcript, Whiteboard, Live Cards) via a compact selector bar,
 * while exposing a single clear **"Debrief with Agent (Interactive)"** action that chains onto the latest
 * session in the chain (suppressing the inner review widget's duplicate `Resume session` button).
 *
 * Strictly L2: zero Router or Explorer imports; all navigation/action intents bubble via `@Output()`.
 */
@Component({
    standalone: true,
    selector: 'mj-notetaker-call-agent-tab',
    imports: [MJAlertComponent, MJButtonDirective, MJEmptyStateComponent, RealtimeSessionOverlayComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="call-agent-tab">
            <div class="call-agent-tab__toolbar">
                <div class="call-agent-tab__identity">
                    <i class="fa-solid fa-layer-group call-agent-tab__icon" aria-hidden="true"></i>
                    <div class="call-agent-tab__copy">
                        <span class="call-agent-tab__title">
                            @if (IsDebriefActive) {
                                Interactive Debrief · {{ DebriefAgentName }}
                            } @else {
                                Call Agent Session · {{ ResolvedAgentName }}
                            }
                        </span>
                        <span class="call-agent-tab__subtitle">
                            @if (IsDebriefActive) {
                                Speak or type to debrief with full call context and Cards history.
                            } @else {
                                Review cards, lookups, and transcript captured by your Live Call Agent.
                            }
                        </span>
                    </div>
                </div>

                <div class="call-agent-tab__actions">
                    @if (IsDebriefActive) {
                        <button
                            mjButton
                            variant="outline"
                            size="sm"
                            (click)="CloseDebriefRequested.emit()">
                            <i class="fa-solid fa-xmark" aria-hidden="true"></i>
                            End Debrief
                        </button>
                    } @else {
                        <button
                            mjButton
                            variant="primary"
                            size="sm"
                            [disabled]="IsStartingDebrief || !LatestChainSessionID"
                            (click)="RequestStartDebrief()">
                            @if (IsStartingDebrief) {
                                <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                                Starting Debrief…
                            } @else {
                                <i class="fa-solid fa-comments" aria-hidden="true"></i>
                                Debrief with Agent (Interactive)
                            }
                        </button>
                    }
                </div>
            </div>

            @if (!IsDebriefActive && SessionChain.length > 1) {
                <div class="call-agent-tab__chain" role="tablist" aria-label="Call Agent session chain">
                    @for (item of SessionChain; track item.SessionID) {
                        <button
                            type="button"
                            role="tab"
                            class="call-agent-tab__chain-pill"
                            [class.call-agent-tab__chain-pill--active]="IsChainItemSelected(item.SessionID)"
                            [attr.aria-selected]="IsChainItemSelected(item.SessionID)"
                            (click)="SelectChainSession(item.SessionID)">
                            <i
                                class="fa-solid"
                                [class.fa-tower-broadcast]="item.ChainIndex === 0"
                                [class.fa-comments]="item.ChainIndex > 0"
                                aria-hidden="true"></i>
                            <span>{{ item.Label }}</span>
                            @if (item.TimeLabel) {
                                <span class="call-agent-tab__chain-time">· {{ item.TimeLabel }}</span>
                            }
                        </button>
                    }
                </div>
            }

            @if (DebriefError) {
                <mj-alert Variant="error" [Dismissible]="true" (Dismissed)="DebriefErrorDismissed.emit()">
                    {{ DebriefError }}
                </mj-alert>
            }

            <div class="call-agent-tab__body">
                @if (IsDebriefActive) {
                    <mj-realtime-session-overlay
                        class="call-agent-tab__overlay"
                        [Provider]="Provider"
                        [CurrentUser]="CurrentUser"
                        [AgentName]="DebriefAgentName"
                        [Chrome]="'console'"
                        [ShowHeader]="true"
                        [ShowOrb]="true"
                        [ShowTranscript]="true"
                        [ShowComposer]="true"
                        [ShowSurfacePanel]="true"
                        [ShowMinimize]="false"
                        [ShowEnd]="true"
                        [OutputMode]="'audio-and-text'"
                        (OpenEntityRecord)="OpenEntityRecord.emit($event)"
                        (OpenApp)="OpenApp.emit($event)"
                        (OpenUrl)="OpenUrl.emit($event)"
                        (RunProposedAction)="RunProposedAction.emit($event)"
                        (Ended)="DebriefEnded.emit()">
                    </mj-realtime-session-overlay>
                } @else if (IsLoadingReview) {
                    <div class="call-agent-tab__loading" role="status">
                        <i class="fa-solid fa-spinner fa-spin" aria-hidden="true"></i>
                        <span>Loading Call Agent session history…</span>
                    </div>
                } @else if (ReviewData; as review) {
                    <mj-realtime-session-overlay
                        class="call-agent-tab__overlay"
                        [Provider]="Provider"
                        [CurrentUser]="CurrentUser"
                        [AgentName]="review.AgentName"
                        [ReviewData]="review"
                        [Chrome]="'console'"
                        [AllowStartLive]="false"
                        [ShowMinimize]="false"
                        (OpenEntityRecord)="OpenEntityRecord.emit($event)"
                        (OpenApp)="OpenApp.emit($event)"
                        (OpenUrl)="OpenUrl.emit($event)"
                        (RunProposedAction)="RunProposedAction.emit($event)">
                    </mj-realtime-session-overlay>
                } @else {
                    <mj-empty-state
                        Icon="fa-solid fa-layer-group"
                        Title="Call Agent session unavailable"
                        [Message]="LoadErrorMessage || 'Could not load the linked Call Agent session history. You can still start an interactive debrief above.'">
                    </mj-empty-state>
                }
            </div>
        </div>
    `,
    styles: [`
        :host {
            display: flex;
            flex-direction: column;
            flex: 1;
            min-height: 0;
            height: 100%;
        }
        .call-agent-tab {
            display: flex;
            flex-direction: column;
            flex: 1;
            min-height: 460px;
            gap: 10px;
        }
        .call-agent-tab__toolbar {
            display: flex;
            align-items: center;
            justify-content: space-between;
            flex-wrap: wrap;
            gap: 10px;
            padding: 10px 14px;
            border-radius: 10px;
            border: 1px solid var(--mj-border-default);
            background: var(--mj-bg-surface);
        }
        .call-agent-tab__identity {
            display: flex;
            align-items: center;
            gap: 10px;
            min-width: 0;
        }
        .call-agent-tab__icon {
            font-size: 15px;
            color: var(--mj-brand-primary);
            flex-shrink: 0;
        }
        .call-agent-tab__copy {
            display: flex;
            flex-direction: column;
            min-width: 0;
        }
        .call-agent-tab__title {
            font-size: 13px;
            font-weight: 600;
            color: var(--mj-text-primary);
        }
        .call-agent-tab__subtitle {
            font-size: 12px;
            color: var(--mj-text-secondary);
        }
        .call-agent-tab__actions {
            display: flex;
            align-items: center;
            gap: 8px;
            flex-shrink: 0;
        }
        .call-agent-tab__chain {
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 6px;
            padding: 6px 10px;
            border-radius: 8px;
            border: 1px solid var(--mj-border-subtle);
            background: var(--mj-bg-surface-card);
        }
        .call-agent-tab__chain-pill {
            display: inline-flex;
            align-items: center;
            gap: 6px;
            padding: 4px 10px;
            border-radius: var(--mj-radius-full, 9999px);
            border: 1px solid var(--mj-border-default);
            background: var(--mj-bg-surface);
            color: var(--mj-text-secondary);
            font-size: 12px;
            font-weight: 500;
            cursor: pointer;
            transition: background-color 120ms ease, border-color 120ms ease, color 120ms ease;
        }
        .call-agent-tab__chain-pill:hover {
            background: var(--mj-bg-surface-hover);
            color: var(--mj-text-primary);
        }
        .call-agent-tab__chain-pill--active {
            border-color: var(--mj-brand-primary);
            background: color-mix(in srgb, var(--mj-brand-primary) 12%, var(--mj-bg-surface));
            color: var(--mj-brand-primary);
            font-weight: 600;
        }
        .call-agent-tab__chain-time {
            font-size: 11px;
            color: var(--mj-text-muted);
        }
        .call-agent-tab__chain-pill--active .call-agent-tab__chain-time {
            color: var(--mj-brand-primary);
        }
        .call-agent-tab__body {
            position: relative;
            flex: 1;
            min-height: 420px;
            border-radius: 10px;
            border: 1px solid var(--mj-border-default);
            background: var(--mj-bg-surface);
            overflow: hidden;
            display: flex;
            flex-direction: column;
        }
        .call-agent-tab__overlay {
            position: relative;
            display: block;
            width: 100%;
            height: 100%;
            flex: 1;
            min-height: 420px;
        }
        .call-agent-tab__loading {
            flex: 1;
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            padding: 36px;
            font-size: 13px;
            color: var(--mj-text-muted);
        }
    `],
})
export class NotetakerCallAgentTabComponent extends BaseAngularComponent {
    private _liveAgentSessionID: string | null = null;
    private _preferredSessionID: string | null = null;
    private _chainRefreshNonce = 0;
    private chainSequence = 0;
    private loadSequence = 0;

    constructor(
        @Optional() private readonly cdr?: ChangeDetectorRef,
        @Optional() private readonly reviewService?: RealtimeSessionReviewService,
    ) {
        super();
    }

    @Input() public CurrentUser: UserInfo | null = null;
    @Input() public IsDebriefActive = false;
    @Input() public IsStartingDebrief = false;
    @Input() public DebriefAgentName = 'Assistant';
    @Input() public DebriefError: string | null = null;

    /** Optional session ID to auto-select after reloading the chain (e.g. a newly completed debrief). */
    @Input()
    public set PreferredSessionID(value: string | null) {
        this._preferredSessionID = value?.trim() || null;
    }
    public get PreferredSessionID(): string | null {
        return this._preferredSessionID;
    }

    /** Incrementing nonce triggered when a debrief completes so the chain reloads and focuses the newest debrief. */
    @Input()
    public set ChainRefreshNonce(value: number) {
        const next = Number.isFinite(value) ? value : 0;
        if (next === this._chainRefreshNonce) {
            return;
        }
        this._chainRefreshNonce = next;
        if (this._liveAgentSessionID) {
            void this.loadSessionChainAndReview(this._liveAgentSessionID, true);
        }
    }
    public get ChainRefreshNonce(): number {
        return this._chainRefreshNonce;
    }

    /** Root `MJ: AI Agent Sessions.ID` linked on the Notetaker session. */
    @Input()
    public set LiveAgentSessionID(value: string | null) {
        const normalized = value?.trim() || null;
        if (normalized === this._liveAgentSessionID) {
            return;
        }
        this._liveAgentSessionID = normalized;
        void this.loadSessionChainAndReview(normalized, false);
    }
    public get LiveAgentSessionID(): string | null {
        return this._liveAgentSessionID;
    }

    /** Emits the latest session ID in the chain to resume from when launching an interactive debrief. */
    @Output() public StartDebriefRequested = new EventEmitter<string | null>();
    @Output() public CloseDebriefRequested = new EventEmitter<void>();
    @Output() public DebriefEnded = new EventEmitter<void>();
    @Output() public DebriefErrorDismissed = new EventEmitter<void>();
    @Output() public OpenEntityRecord = new EventEmitter<RealtimeOpenEntityRecordEvent>();
    @Output() public OpenApp = new EventEmitter<RealtimeOpenAppEvent>();
    @Output() public OpenUrl = new EventEmitter<RealtimeOpenUrlEvent>();
    @Output() public RunProposedAction = new EventEmitter<RealtimeRunProposedActionEvent>();

    public SessionChain: NotetakerAgentSessionChainItem[] = [];
    public SelectedSessionID: string | null = null;
    public ReviewData: RealtimeSessionReview | null = null;
    public IsLoadingReview = false;
    public LoadErrorMessage: string | null = null;

    /** Latest session ID in the loaded chain (or root session fallback) — target for new debrief continuation. */
    public get LatestChainSessionID(): string | null {
        if (this.SessionChain.length > 0) {
            return this.SessionChain[this.SessionChain.length - 1].SessionID;
        }
        return this._liveAgentSessionID;
    }

    public get ResolvedAgentName(): string {
        return this.ReviewData?.AgentName?.trim() || this.DebriefAgentName || 'Assistant';
    }

    public IsChainItemSelected(sessionId: string): boolean {
        return Boolean(this.SelectedSessionID && UUIDsEqual(this.SelectedSessionID, sessionId));
    }

    public SelectChainSession(sessionId: string): void {
        if (!sessionId || this.IsChainItemSelected(sessionId)) {
            return;
        }
        this.SelectedSessionID = sessionId;
        this.cdr?.markForCheck();
        void this.loadReviewData(sessionId);
    }

    public RequestStartDebrief(): void {
        this.StartDebriefRequested.emit(this.LatestChainSessionID);
    }

    private async loadSessionChainAndReview(rootSessionId: string | null, selectLatestOnRefresh: boolean): Promise<void> {
        const seq = ++this.chainSequence;
        if (!rootSessionId) {
            this.SessionChain = [];
            this.SelectedSessionID = null;
            this.ReviewData = null;
            this.LoadErrorMessage = null;
            this.IsLoadingReview = false;
            this.cdr?.markForCheck();
            return;
        }

        let chain: NotetakerAgentSessionChainItem[] = [];
        try {
            chain = await LoadNotetakerAgentSessionChain(rootSessionId, this.ProviderToUse, this.CurrentUser);
        } catch {
            chain = [];
        }
        if (seq !== this.chainSequence) {
            return;
        }

        this.SessionChain = chain;
        const targetSessionId = this.resolveInitialSelection(rootSessionId, chain, selectLatestOnRefresh);
        this.SelectedSessionID = targetSessionId;
        this.cdr?.markForCheck();
        await this.loadReviewData(targetSessionId);
    }

    private resolveInitialSelection(
        rootSessionId: string,
        chain: ReadonlyArray<NotetakerAgentSessionChainItem>,
        selectLatestOnRefresh: boolean,
    ): string {
        if (this._preferredSessionID) {
            const matched = chain.find((item) => UUIDsEqual(item.SessionID, this._preferredSessionID!));
            if (matched) {
                return matched.SessionID;
            }
        }
        if (selectLatestOnRefresh && chain.length > 0) {
            return chain[chain.length - 1].SessionID;
        }
        return chain[0]?.SessionID ?? rootSessionId;
    }

    private async loadReviewData(sessionId: string | null): Promise<void> {
        const seq = ++this.loadSequence;
        this.ReviewData = null;
        this.LoadErrorMessage = null;
        if (!sessionId || !this.reviewService) {
            this.IsLoadingReview = false;
            this.cdr?.markForCheck();
            return;
        }

        this.IsLoadingReview = true;
        this.cdr?.markForCheck();

        try {
            const loaded = await this.reviewService.LoadSessionReview(sessionId, this.ProviderToUse);
            if (seq !== this.loadSequence) {
                return;
            }
            this.ReviewData = loaded;
            if (!loaded) {
                this.LoadErrorMessage = 'No saved Call Agent session history was found for this meeting.';
            }
        } catch (error) {
            if (seq !== this.loadSequence) {
                return;
            }
            this.LoadErrorMessage =
                error instanceof Error && error.message.trim()
                    ? error.message
                    : 'Unable to load the Call Agent session history.';
        } finally {
            if (seq === this.loadSequence) {
                this.IsLoadingReview = false;
                this.cdr?.markForCheck();
            }
        }
    }
}
