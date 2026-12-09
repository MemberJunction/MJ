import { ChangeDetectionStrategy, ChangeDetectorRef, Component, EventEmitter, Input, OnDestroy, Output, inject } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Subscription } from 'rxjs';
import type {
    RealtimeCard,
    RealtimeCardAppLink,
    RealtimeCardEntityLink,
    RealtimeCardFeedback,
    RealtimeCardProposedAction,
} from '@memberjunction/ai-core-plus';
import type { CardsChannelStateEngine } from '@memberjunction/realtime-runtime';
import { FormatElapsed } from '../realtime-session-state';
import { RealtimeCardItemComponent } from './realtime-card-item.component';

/** Interval (ms) between live elapsed-counter ticks while the agent is actively working. */
const WORKING_ELAPSED_TICK_MS = 1000;

/**
 * Live working/delegation status shown as an in-progress banner at the top of the Cards rail
 * while the realtime listener is thinking or awaiting background sub-agent/tool results.
 */
export interface RealtimeCardsWorkingState {
    /** True while the realtime session is `'thinking'` or has at least one in-flight delegation/tool call. */
    IsWorking: boolean;
    /** Display names of currently running delegated agents or tools (e.g. `['Query Builder', 'Research Agent']`). */
    ActiveLabels: string[];
    /** Epoch ms when the current working burst began (drives the live elapsed counter). */
    StartedAtMs: number | null;
    /** Optional latest status message from the active delegation. */
    DetailText?: string | null;
}

/**
 * Surface component for the `Cards` realtime channel (`RealtimeCardsChannel`).
 *
 * Displays an in-progress working indicator while the agent is thinking or delegating,
 * followed by pinned cards at the top and chronological live assistance cards below.
 * Pure L1/L2 widget: zero `@angular/router` or Explorer imports, 100% `--mj-*` tokens.
 */
@Component({
    standalone: true,
    selector: 'mj-realtime-cards-surface',
    imports: [CommonModule, RealtimeCardItemComponent],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './realtime-cards-surface.component.html',
    styleUrl: './realtime-cards-surface.component.css',
})
export class RealtimeCardsSurfaceComponent implements OnDestroy {
    private readonly cdr = inject(ChangeDetectorRef);
    private engine: CardsChannelStateEngine | null = null;
    private engineSub: Subscription | null = null;
    private workingState: RealtimeCardsWorkingState | null = null;
    private workingTimer: ReturnType<typeof setInterval> | null = null;
    private readOnly = false;

    /** Active cards sorted pinned-first, newest-first. */
    public PinnedCards: RealtimeCard[] = [];
    public RecentCards: RealtimeCard[] = [];

    /** Live elapsed duration text (e.g. `'14s'`, `'1m 04s'`) while the agent is working. */
    public WorkingElapsedLabel = '';

    /** Reactive state engine driving this surface. */
    @Input()
    set Engine(value: CardsChannelStateEngine | null) {
        if (value === this.engine) {
            return;
        }
        this.engineSub?.unsubscribe();
        this.engineSub = null;
        this.engine = value;
        if (value) {
            this.engineSub = value.ActiveCards$.subscribe((cards) => this.applyCards(cards));
        } else {
            this.applyCards([]);
        }
    }
    get Engine(): CardsChannelStateEngine | null {
        return this.engine;
    }

    /** Display name of the active co-agent (used in empty-state & working copy). */
    @Input() AgentName = 'Assistant';

    /** Read-only review mode (disables interactive controls and hides live working state). */
    @Input()
    set ReadOnly(value: boolean) {
        this.readOnly = Boolean(value);
        this.syncWorkingTimer();
        this.cdr.markForCheck();
    }
    get ReadOnly(): boolean {
        return this.readOnly;
    }

    /** Live working/delegation state driving the top in-progress banner on the Cards rail. */
    @Input()
    set WorkingState(value: RealtimeCardsWorkingState | null) {
        this.workingState = value;
        this.updateWorkingElapsedLabel();
        this.syncWorkingTimer();
        this.cdr.markForCheck();
    }
    get WorkingState(): RealtimeCardsWorkingState | null {
        return this.workingState;
    }

    @Output() CardPinToggled = new EventEmitter<{ CardID: string; Pinned: boolean }>();
    @Output() CardDismissed = new EventEmitter<string>();
    @Output() CardFeedback = new EventEmitter<{ CardID: string; Feedback: RealtimeCardFeedback }>();
    @Output() CardOpened = new EventEmitter<string>();
    @Output() EntityLinkClicked = new EventEmitter<{ CardID: string; Link: RealtimeCardEntityLink }>();
    @Output() AppLinkClicked = new EventEmitter<{ CardID: string; Link: RealtimeCardAppLink }>();
    @Output() ProposedActionClicked = new EventEmitter<{ CardID: string; Action: RealtimeCardProposedAction }>();

    /** Total number of active (non-dismissed) cards displayed. */
    public get TotalActiveCount(): number {
        return this.PinnedCards.length + this.RecentCards.length;
    }

    /** True when the in-progress working banner should render at the top of the Cards rail. */
    public get ShowWorkingBanner(): boolean {
        return !this.readOnly && Boolean(this.workingState?.IsWorking);
    }

    /** Primary human-readable label inside the working banner. */
    public get WorkingSummaryLabel(): string {
        const labels = this.workingState?.ActiveLabels ?? [];
        if (labels.length > 0) {
            return `Working with ${labels.join(', ')}…`;
        }
        return `${this.AgentName || 'Assistant'} is thinking…`;
    }

    /** Optional secondary progress detail line (suppressed if empty or identical to the summary). */
    public get WorkingDetailText(): string | null {
        const detail = this.workingState?.DetailText?.trim() ?? '';
        if (!detail || detail === this.WorkingSummaryLabel) {
            return null;
        }
        return detail;
    }

    public OnCardPinToggled(cardID: string, pinned: boolean): void {
        this.CardPinToggled.emit({ CardID: cardID, Pinned: pinned });
    }

    public OnCardDismissed(cardID: string): void {
        this.CardDismissed.emit(cardID);
    }

    public OnCardFeedback(cardID: string, feedback: RealtimeCardFeedback): void {
        this.CardFeedback.emit({ CardID: cardID, Feedback: feedback });
    }

    public OnCardOpened(cardID: string): void {
        this.CardOpened.emit(cardID);
    }

    public OnEntityLinkClicked(cardID: string, link: RealtimeCardEntityLink): void {
        this.EntityLinkClicked.emit({ CardID: cardID, Link: link });
    }

    public OnAppLinkClicked(cardID: string, link: RealtimeCardAppLink): void {
        this.AppLinkClicked.emit({ CardID: cardID, Link: link });
    }

    public OnProposedActionClicked(cardID: string, action: RealtimeCardProposedAction): void {
        this.ProposedActionClicked.emit({ CardID: cardID, Action: action });
    }

    public ngOnDestroy(): void {
        this.stopWorkingTimer();
        this.engineSub?.unsubscribe();
        this.engineSub = null;
    }

    private applyCards(cards: RealtimeCard[]): void {
        this.PinnedCards = cards.filter((c) => c.Pinned);
        this.RecentCards = cards.filter((c) => !c.Pinned);
        this.cdr.markForCheck();
    }

    private syncWorkingTimer(): void {
        if (!this.ShowWorkingBanner) {
            this.stopWorkingTimer();
            this.WorkingElapsedLabel = '';
            return;
        }
        this.updateWorkingElapsedLabel();
        if (this.workingTimer === null) {
            this.workingTimer = setInterval(() => {
                this.updateWorkingElapsedLabel();
                this.cdr.markForCheck();
            }, WORKING_ELAPSED_TICK_MS);
        }
    }

    private stopWorkingTimer(): void {
        if (this.workingTimer !== null) {
            clearInterval(this.workingTimer);
            this.workingTimer = null;
        }
    }

    private updateWorkingElapsedLabel(): void {
        const startedAt = this.workingState?.StartedAtMs;
        if (!this.ShowWorkingBanner || typeof startedAt !== 'number' || !Number.isFinite(startedAt)) {
            this.WorkingElapsedLabel = '';
            return;
        }
        this.WorkingElapsedLabel = FormatElapsed(Math.max(0, Date.now() - startedAt));
    }
}
