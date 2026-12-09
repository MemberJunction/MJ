import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from '@angular/core';
import { CommonModule } from '@angular/common';
import {
    IsSafeRealtimeCardUrl,
    type RealtimeCard,
    type RealtimeCardAppLink,
    type RealtimeCardEntityLink,
    type RealtimeCardFeedback,
    type RealtimeCardKind,
    type RealtimeCardProposedAction,
    type RealtimeCardProposedActionStyle,
} from '@memberjunction/ai-core-plus';
import { UUIDsEqual } from '@memberjunction/global';
import { MJSafeRealtimeCardHtmlPipe } from '@memberjunction/ng-shared-generic';
import { MJButtonDirective, type MjButtonVariant } from '@memberjunction/ng-ui-components';

/**
 * Presentational (L1) renderer for a single live assistance card.
 *
 * Supports both Level 1 structured typed fields and Level 2 strictly-sanitized,
 * CSS-contained HTML cards with `[data-mj-action-id]` click delegation validated
 * strictly against the card's `ProposedActions[]` array.
 *
 * Pure L1 widget: zero data access, zero `@angular/router` or Explorer imports,
 * and 100% `--mj-*` semantic design tokens + `mjButton`.
 */
@Component({
    standalone: true,
    selector: 'mj-realtime-card-item',
    imports: [CommonModule, MJButtonDirective, MJSafeRealtimeCardHtmlPipe],
    changeDetection: ChangeDetectionStrategy.OnPush,
    templateUrl: './realtime-card-item.component.html',
    styleUrl: './realtime-card-item.component.css',
})
export class RealtimeCardItemComponent {
    /** The card model to render. */
    @Input({ required: true }) Card!: RealtimeCard;

    /** When `true`, hides interactive pin/dismiss/feedback/action controls (review mode). */
    @Input() ReadOnly = false;

    /** Emitted when the user pins or unpins this card. */
    @Output() PinToggled = new EventEmitter<boolean>();

    /** Emitted when the user dismisses this card. */
    @Output() DismissClicked = new EventEmitter<void>();

    /** Emitted when the user rates this card up or down. */
    @Output() FeedbackSelected = new EventEmitter<RealtimeCardFeedback>();

    /** Emitted when the user opens/inspects this card. */
    @Output() CardOpened = new EventEmitter<void>();

    /** Emitted when the user clicks a server-verified entity link on this card. */
    @Output() EntityLinkClicked = new EventEmitter<RealtimeCardEntityLink>();

    /** Emitted when the user clicks an application link on this card. */
    @Output() AppLinkClicked = new EventEmitter<RealtimeCardAppLink>();

    /** Emitted when the user clicks a validated proposed action (button or delegated Level 2 HTML element). */
    @Output() ProposedActionClicked = new EventEmitter<RealtimeCardProposedAction>();

    /** Tracks the field label that was just copied so the icon flashes confirmation briefly. */
    public CopiedFieldLabel: string | null = null;

    /** Font Awesome icon class matching {@link Card.Kind}. */
    public get KindIcon(): string {
        return this.resolveKindIcon(this.Card?.Kind ?? 'info');
    }

    /** Human-readable badge label for {@link Card.Kind}. */
    public get KindLabel(): string {
        switch (this.Card?.Kind) {
            case 'suggestion':
                return 'Suggestion';
            case 'coaching':
                return 'Coaching';
            case 'warning':
                return 'Warning';
            case 'info':
            default:
                return 'Context';
        }
    }

    /** Maps a proposed action style onto the canonical `mjButton` directive variant. */
    public ActionButtonVariant(style?: RealtimeCardProposedActionStyle): MjButtonVariant {
        switch (style) {
            case 'primary':
                return 'primary';
            case 'danger':
                return 'danger';
            case 'secondary':
            default:
                return 'secondary';
        }
    }

    /** Whether a proposed action is currently allowed to trigger on click. */
    public IsActionDisabled(action: RealtimeCardProposedAction): boolean {
        if (this.ReadOnly) {
            return true;
        }
        if (action.Kind === 'open-entity') {
            return action.Verified !== true || !action.EntityName || !action.RecordID;
        }
        if (action.Kind === 'open-url') {
            return !IsSafeRealtimeCardUrl(action.Url);
        }
        return false;
    }

    public OnTogglePin(event: MouseEvent): void {
        event.stopPropagation();
        if (this.ReadOnly) {
            return;
        }
        this.PinToggled.emit(!this.Card.Pinned);
    }

    public OnDismiss(event: MouseEvent): void {
        event.stopPropagation();
        if (this.ReadOnly) {
            return;
        }
        this.DismissClicked.emit();
    }

    public OnFeedback(feedback: RealtimeCardFeedback, event: MouseEvent): void {
        event.stopPropagation();
        if (this.ReadOnly) {
            return;
        }
        this.FeedbackSelected.emit(feedback);
    }

    public OnEntityLinkClick(event: MouseEvent): void {
        event.stopPropagation();
        const link = this.Card.EntityLink;
        if (!link || link.Verified !== true) {
            return;
        }
        this.CardOpened.emit();
        this.EntityLinkClicked.emit(link);
    }

    public OnAppLinkClick(event: MouseEvent): void {
        event.stopPropagation();
        const appLink = this.Card.AppLink;
        if (!appLink) {
            return;
        }
        this.CardOpened.emit();
        this.AppLinkClicked.emit(appLink);
    }

    public OnProposedActionClick(action: RealtimeCardProposedAction, event?: MouseEvent): void {
        event?.stopPropagation();
        if (this.IsActionDisabled(action)) {
            return;
        }
        this.ProposedActionClicked.emit(action);
    }

    /**
     * Click delegation for Level 2 sanitized HTML cards: resolves `[data-mj-action-id]`
     * strictly against `Card.ProposedActions[]` so arbitrary HTML can never trigger
     * undeclared or unverified actions.
     */
    public OnHtmlContainerClick(event: MouseEvent): void {
        if (this.ReadOnly) {
            return;
        }
        const target = event.target as HTMLElement | null;
        const actionEl = target?.closest<HTMLElement>('[data-mj-action-id]');
        if (!actionEl) {
            return;
        }
        const actionID = actionEl.getAttribute('data-mj-action-id')?.trim();
        if (!actionID) {
            return;
        }
        const action = (this.Card.ProposedActions ?? []).find((a) => UUIDsEqual(a.ID, actionID));
        if (!action || this.IsActionDisabled(action)) {
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        this.ProposedActionClicked.emit(action);
    }

    public async OnCopyFieldValue(label: string, value: string, event: MouseEvent): Promise<void> {
        event.stopPropagation();
        if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
            try {
                await navigator.clipboard.writeText(value);
                this.CopiedFieldLabel = label;
                setTimeout(() => {
                    if (this.CopiedFieldLabel === label) {
                        this.CopiedFieldLabel = null;
                    }
                }, 1500);
            } catch {
                // Best-effort clipboard copy
            }
        }
    }

    private resolveKindIcon(kind: RealtimeCardKind): string {
        switch (kind) {
            case 'suggestion':
                return 'fa-solid fa-lightbulb';
            case 'coaching':
                return 'fa-solid fa-compass';
            case 'warning':
                return 'fa-solid fa-triangle-exclamation';
            case 'info':
            default:
                return 'fa-solid fa-circle-info';
        }
    }
}
