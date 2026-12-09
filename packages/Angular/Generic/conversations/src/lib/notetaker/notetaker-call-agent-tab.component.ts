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
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import { MJAlertComponent, MJButtonDirective, MJEmptyStateComponent } from '@memberjunction/ng-ui-components';
import { RealtimeSessionOverlayComponent } from '../components/realtime/realtime-session-overlay.component';
import {
    RealtimeSessionReview,
    RealtimeSessionReviewService,
} from '../services/realtime-session-review.service';

/**
 * Embedded `Call Agent` detail tab for completed Notetaker sessions with a linked `LiveAgentSessionID`.
 *
 * Reuses the exact same `RealtimeSessionReviewService` + `<mj-realtime-session-overlay>` prior-session
 * viewer that Chat uses for reviewing past `MJ: AI Agent Sessions` (cards, transcript, delegated runs,
 * artifacts), while hosting the interactive **"Debrief with Agent (Interactive)"** action cleanly
 * inside the tab to resume in full `'audio-and-text'` mode.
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
                            [disabled]="IsStartingDebrief || !LiveAgentSessionID"
                            (click)="StartDebriefRequested.emit()">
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
                        [AllowStartLive]="true"
                        [ShowMinimize]="false"
                        (StartLiveRequested)="StartDebriefRequested.emit()"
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

    /** Linked `MJ: AI Agent Sessions.ID` loaded into the embedded session review viewer. */
    @Input()
    public set LiveAgentSessionID(value: string | null) {
        const normalized = value?.trim() || null;
        if (normalized === this._liveAgentSessionID) {
            return;
        }
        this._liveAgentSessionID = normalized;
        void this.loadReviewData(normalized);
    }
    public get LiveAgentSessionID(): string | null {
        return this._liveAgentSessionID;
    }

    @Output() public StartDebriefRequested = new EventEmitter<void>();
    @Output() public CloseDebriefRequested = new EventEmitter<void>();
    @Output() public DebriefEnded = new EventEmitter<void>();
    @Output() public DebriefErrorDismissed = new EventEmitter<void>();
    @Output() public OpenEntityRecord = new EventEmitter<RealtimeOpenEntityRecordEvent>();
    @Output() public OpenApp = new EventEmitter<RealtimeOpenAppEvent>();
    @Output() public OpenUrl = new EventEmitter<RealtimeOpenUrlEvent>();
    @Output() public RunProposedAction = new EventEmitter<RealtimeRunProposedActionEvent>();

    public ReviewData: RealtimeSessionReview | null = null;
    public IsLoadingReview = false;
    public LoadErrorMessage: string | null = null;

    public get ResolvedAgentName(): string {
        return this.ReviewData?.AgentName?.trim() || this.DebriefAgentName || 'Assistant';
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
