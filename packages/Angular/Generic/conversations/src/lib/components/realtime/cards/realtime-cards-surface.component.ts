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
import { RealtimeCardItemComponent } from './realtime-card-item.component';

/**
 * Surface component for the `Cards` realtime channel (`RealtimeCardsChannel`).
 *
 * Displays pinned cards at the top followed by chronological live assistance cards.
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

    /** Active cards sorted pinned-first, newest-first. */
    public PinnedCards: RealtimeCard[] = [];
    public RecentCards: RealtimeCard[] = [];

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

    /** Display name of the active co-agent (used in empty-state copy). */
    @Input() AgentName = 'Assistant';

    /** Read-only review mode (disables interactive pin/dismiss/feedback/action controls). */
    @Input() ReadOnly = false;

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
        this.engineSub?.unsubscribe();
        this.engineSub = null;
    }

    private applyCards(cards: RealtimeCard[]): void {
        this.PinnedCards = cards.filter((c) => c.Pinned);
        this.RecentCards = cards.filter((c) => !c.Pinned);
        this.cdr.markForCheck();
    }
}
