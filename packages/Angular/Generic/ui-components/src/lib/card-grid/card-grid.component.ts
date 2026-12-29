import {
    Component,
    Directive,
    Input,
    Output,
    EventEmitter,
    TemplateRef,
    ContentChild,
    HostListener,
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    inject,
    OnInit,
    OnDestroy,
    OnChanges,
    SimpleChanges
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { BehaviorSubject, Subscription } from 'rxjs';
import { ComputeCardProps } from '@memberjunction/ui-primitives-core/core';

let nextCardId = 0;

/**
 * Directive to provide a custom template for the Card Title.
 */
@Directive({
    selector: '[mjGridCardTitle], [mjCardTitle]',
    standalone: true,
})
export class MJCardTitleDirective {
    constructor(public templateRef: TemplateRef<unknown>) {}  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}

/**
 * Directive to provide custom action controls in the Card Header.
 */
@Directive({
    selector: '[mjGridCardActions], [mjCardActions]',
    standalone: true,
})
export class MJCardActionsDirective {
    constructor(public templateRef: TemplateRef<unknown>) {}  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}

/**
 * Directive to provide custom tools/badges in the Card Header.
 */
@Directive({
    selector: '[mjGridCardTools], [mjCardTools]',
    standalone: true,
})
export class MJCardToolsDirective {
    constructor(public templateRef: TemplateRef<unknown>) {}  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}

/**
 * Directive to provide a custom template for the Card Footer.
 * Scoped to `ng-template[mjCardFooter]` for legacy compatibility so it never collides
 * with `@memberjunction/ui-primitives-core/angular`'s `[mjCardFooter]` slot directive.
 */
@Directive({
    selector: '[mjGridCardFooter], ng-template[mjCardFooter]',
    standalone: true,
})
export class MJCardFooterDirective {
    constructor(public templateRef: TemplateRef<unknown>) {}  // case-violation-ok-legacy-back-compat: object literals are assigned to this class, so an accessor stub changes what they must supply
}

/**
 * Responsive Card Grid container that manages responsive layout and card maximization state.
 */
@Component({
    selector: 'mj-card-grid',
    standalone: true,
    imports: [CommonModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="mj-card-grid"
             [class.mj-card-grid--has-maximized]="!!MaximizedCardId"
             [style.--mj-card-grid-columns]="Columns"
             [style.--mj-card-grid-gap]="Gap">
            <ng-content></ng-content>
        </div>
    `,
})
export class MJCardGridComponent implements OnChanges {
    private cdr = inject(ChangeDetectorRef);

    /** Stream of the currently maximized card ID across all children. */
    public readonly MaximizedCard$ = new BehaviorSubject<string | null>(null);

    /** @deprecated Use {@link MaximizedCard$}. */
    public get maximizedCard$() {
        return this.MaximizedCard$;
    }

    /** Number of columns for standard layout (defaults to 2). */
    @Input() Columns: number | string = 2;

    /** CSS gap between cards (defaults to var(--mj-space-4)). */
    @Input() Gap = 'var(--mj-space-4, 16px)';

    /** Currently maximized card ID. When set, only this card is shown full-width. */
    @Input() MaximizedCardId: string | null = null;

    /** Emits when the maximized card ID changes (two-way binding support). */
    @Output() MaximizedCardIdChange = new EventEmitter<string | null>();

    /** Emits the card ID when a card is maximized. */
    @Output() CardMaximized = new EventEmitter<string>();

    /** Emits when the maximized card is restored back to the grid view. */
    @Output() CardRestored = new EventEmitter<void>();

    public ngOnChanges(changes: SimpleChanges): void {
        if (changes['MaximizedCardId'] && !changes['MaximizedCardId'].firstChange) {
            this.MaximizedCard$.next(this.MaximizedCardId);
        }
    }

    /** Pressing Escape restores the grid view if a card is maximized. */
    @HostListener('window:keydown.escape')
    public OnEscape(): void {
        if (this.MaximizedCardId) {
            this.Restore();
        }
    }

    public MaximizeCard(cardId: string): void {
        this.MaximizedCardId = cardId;
        this.MaximizedCard$.next(cardId);
        this.MaximizedCardIdChange.emit(cardId);
        this.CardMaximized.emit(cardId);
        this.cdr.markForCheck();
    }

    public Restore(): void {
        if (!this.MaximizedCardId) return;
        this.MaximizedCardId = null;
        this.MaximizedCard$.next(null);
        this.MaximizedCardIdChange.emit(null);
        this.CardRestored.emit();
        this.cdr.markForCheck();
    }

    public IsCardMaximized(cardId: string): boolean {
        return this.MaximizedCardId === cardId;
    }

    public IsCardHidden(cardId: string): boolean {
        return !!this.MaximizedCardId && this.MaximizedCardId !== cardId;
    }
}

/**
 * Modular expandable card component (`<mj-grid-card>`) for use inside `<mj-card-grid>`,
 * with header title, icon, actions, and maximize/restore capability.
 *
 * Delegates base card surface classes and ARIA attributes to `@memberjunction/ui-primitives-core`'s
 * `ComputeCardProps` while keeping `<mj-card>` reserved exclusively for `@memberjunction/ui-primitives-core/angular`.
 */
@Component({
    selector: 'mj-grid-card',
    standalone: true,
    imports: [CommonModule],
    changeDetection: ChangeDetectionStrategy.OnPush,
    template: `
        <div class="mj-grid-card"
             [class]="CardSurfaceClass"
             [class.mj-card--maximized]="IsMaximized"
             [class.mj-grid-card--maximized]="IsMaximized"
             [class.mj-card--hidden]="IsHidden"
             [class.mj-grid-card--hidden]="IsHidden"
             [attr.role]="CardAriaRole"
             [attr.aria-label]="CardAriaLabel">
            
            <!-- Card Header -->
            @if (ShowHeader) {
                <div class="mj-card__header">
                    <div class="mj-card__title-group">
                        <div class="mj-card__title-row">
                            @if (Icon) {
                                <span class="mj-card__icon" aria-hidden="true">
                                    <i [class]="Icon"></i>
                                </span>
                            }
                            @if (TitleTemplate) {
                                <ng-container [ngTemplateOutlet]="TitleTemplate.templateRef"></ng-container>
                            } @else if (Title) {
                                <h3 class="mj-card__title">{{ Title }}</h3>
                            }
                        </div>
                        @if (Subtitle) {
                            <span class="mj-card__subtitle">{{ Subtitle }}</span>
                        }
                    </div>

                    <div class="mj-card__actions">
                        @if (ToolsTemplate) {
                            <ng-container [ngTemplateOutlet]="ToolsTemplate.templateRef"></ng-container>
                        }
                        @if (ActionsTemplate) {
                            <ng-container [ngTemplateOutlet]="ActionsTemplate.templateRef"></ng-container>
                        }
                        @if (AllowMaximize) {
                            <button type="button"
                                    class="mj-card__toggle-btn"
                                    [title]="IsMaximized ? RestoreTooltip : MaximizeTooltip"
                                    [attr.aria-label]="IsMaximized ? RestoreTooltip : MaximizeTooltip"
                                    (click)="ToggleMaximize($event)">
                                @if (IsMaximized) {
                                    <i class="fa-solid fa-compress" aria-hidden="true"></i>
                                } @else {
                                    <i class="fa-solid fa-expand" aria-hidden="true"></i>
                                }
                            </button>
                        }
                    </div>
                </div>
            }

            <!-- Card Body -->
            <div class="mj-card__body">
                <ng-content></ng-content>
            </div>

            <!-- Card Footer -->
            @if (FooterTemplate) {
                <div class="mj-card__footer">
                    <ng-container [ngTemplateOutlet]="FooterTemplate.templateRef"></ng-container>
                </div>
            }
        </div>
    `,
})
export class MJGridCardComponent implements OnInit, OnDestroy {
    private grid = inject(MJCardGridComponent, { optional: true });
    private cdr = inject(ChangeDetectorRef);
    private sub?: Subscription;

    @Input() CardId = `mj-grid-card-${++nextCardId}`;
    @Input() Title?: string;
    @Input() Subtitle?: string;
    @Input() Icon?: string;
    @Input() Level = 'elevated';
    @Input() Elevation = 'sm';
    @Input() AllowMaximize = true;
    @Input() MaximizeTooltip = 'Expand card';
    @Input() RestoreTooltip = 'Restore view';
    @Input() ShowHeader = true;

    @Output() Maximize = new EventEmitter<void>();
    @Output() Restore = new EventEmitter<void>();

    @ContentChild(MJCardTitleDirective) TitleTemplate?: MJCardTitleDirective;
    @ContentChild(MJCardActionsDirective) ActionsTemplate?: MJCardActionsDirective;
    @ContentChild(MJCardToolsDirective) ToolsTemplate?: MJCardToolsDirective;
    @ContentChild(MJCardFooterDirective) FooterTemplate?: MJCardFooterDirective;

    /** Base card classes computed by `@memberjunction/ui-primitives-core`'s `ComputeCardProps`. */
    public get CardSurfaceClass(): string {
        return this.computePrimitiveProps().ClassName;
    }

    /** ARIA role computed by `@memberjunction/ui-primitives-core`'s `ComputeCardProps`. */
    public get CardAriaRole(): string {
        return this.computePrimitiveProps().AriaRole ?? 'region';
    }

    /** ARIA label computed by `@memberjunction/ui-primitives-core`'s `ComputeCardProps`. */
    public get CardAriaLabel(): string {
        return this.computePrimitiveProps().AriaLabel ?? 'Card';
    }

    public get IsMaximized(): boolean {
        if (this.grid) {
            return this.grid.IsCardMaximized(this.CardId);
        }
        return false;
    }

    public get IsHidden(): boolean {
        if (this.grid) {
            return this.grid.IsCardHidden(this.CardId);
        }
        return false;
    }

    public ngOnInit(): void {
        if (!this.CardId) {
            this.CardId = `mj-grid-card-${++nextCardId}`;
        }
        if (this.grid) {
            this.sub = this.grid.MaximizedCard$.subscribe(() => {
                this.cdr.markForCheck();
            });
        }
    }

    public ngOnDestroy(): void {
        this.sub?.unsubscribe();
    }

    public ToggleMaximize(event?: MouseEvent): void {
        if (event) {
            event.stopPropagation();
        }
        if (this.IsMaximized) {
            this.grid?.Restore();
            this.Restore.emit();
        } else {
            this.grid?.MaximizeCard(this.CardId);
            this.Maximize.emit();
        }
        this.cdr.markForCheck();
    }

    private computePrimitiveProps() {
        return ComputeCardProps({
            Level: this.Level,
            Elevation: this.IsMaximized ? 'lg' : this.Elevation,
            AriaLabel: this.Title || 'Card',
        });
    }
}

/**
 * @deprecated Use {@link MJGridCardComponent} (`<mj-grid-card>`) for expandable grid cards.
 * For the base card primitive (`<mj-card>`), import `MJCardComponent` from `@memberjunction/ui-primitives-core/angular`.
 */
export { MJGridCardComponent as MJCardComponent };
