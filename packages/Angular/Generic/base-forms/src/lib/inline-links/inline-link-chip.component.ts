import { ChangeDetectionStrategy, Component, ElementRef, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, ViewEncapsulation, inject } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import type { InAppLinkToken } from '@memberjunction/global';
import { MjRecordPreviewPopoverService } from '../preview-popover/record-preview-popover.service';
import type { FormNavigationEvent } from '../types/navigation-events';
import {
    AppChipClickedEventArgs,
    BuildChipActivation,
    RecordChipClickedEventArgs,
    ResolveInAppLinkChipView,
    ResolveRecordChipCompositeKey,
    type InAppLinkChipView,
} from '@memberjunction/entity-forms-core';
import { IsOpenInNewTabGesture } from '@memberjunction/entity-forms-core/inline-links-dom';

let chipInstanceCounter = 0;

/** True when the event originated on (or inside) the chip's `×` remove button. */
function isFromRemoveButton(event: Event): boolean {
    const target = event.target;
    return target instanceof Element && target.closest('.mj-ilink-chip__remove') != null;
}

/**
 * Shared inline pill for one in-app link token (record / app / agent / user / entity / query).
 *
 * L2/L3-safe: never navigates. Activation (click, Enter/Space) emits {@link RecordChipClicked}
 * or {@link AppChipClicked}; the L4 host maps them onto `NavigationService`. Record chips show
 * the shared MJ record hover-preview card. The label is text-bound — never `innerHTML`.
 */
@Component({
    standalone: true,
    selector: 'mj-inline-link-chip',
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
    styleUrls: ['./inline-link-chip.css'],
    template: `
        @if (Token) {
            <span
                class="mj-ilink-chip"
                [class]="'mj-ilink-chip ' + View.KindClass"
                [class.mj-ilink-chip--navigable]="IsActivatable"
                [class.mj-ilink-chip--unavailable]="Token.Kind === 'record' && !View.Navigable"
                [attr.role]="IsActivatable ? 'link' : null"
                [attr.tabindex]="IsActivatable ? 0 : null"
                [attr.title]="View.Title"
                [attr.aria-label]="View.Title"
                [attr.data-ilink-kind]="Token.Kind"
                (click)="OnActivate($event)"
                (auxclick)="OnAuxClick($event)"
                (keydown)="OnKeydown($event)"
                (mouseenter)="OnHoverStart($event)"
                (mouseleave)="OnHoverEnd()"
                (focusin)="OnHoverStart($event)"
                (focusout)="OnHoverEnd()">
                <i class="mj-ilink-chip__icon" [class]="'mj-ilink-chip__icon ' + View.IconClass" aria-hidden="true"></i>
                <span class="mj-ilink-chip__label">{{ View.Label }}</span>
                @if (Removable) {
                    <button type="button" class="mj-ilink-chip__remove" [attr.aria-label]="'Remove ' + View.Label"
                        (click)="OnRemove($event)">&times;</button>
                }
            </span>
        }
    `,
})
export class MjInlineLinkChipComponent extends BaseAngularComponent implements OnChanges, OnDestroy {
    private readonly previewService = inject(MjRecordPreviewPopoverService, { optional: true });
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
    private readonly sourceId = `mj-ilink-chip-${++chipInstanceCounter}`;
    private _token: InAppLinkToken | null = null;
    private _view: InAppLinkChipView | null = null;

    /** The parsed token to render (from `ParseInAppLinkTokens` in `@memberjunction/global`). */
    @Input()
    public set Token(value: InAppLinkToken | null) {
        this._token = value;
        this._view = null;
    }

    ngOnChanges(changes: SimpleChanges): void {
        if (changes['Provider']) {
            this._view = null; // icon / label / navigability depend on the provider's metadata
        }
    }
    public get Token(): InAppLinkToken | null {
        return this._token;
    }

    /** Shows an `×` button that emits {@link RemoveRequested}. */
    @Input() Removable = false;

    /** Enables the record hover-preview card (default on). */
    @Input() EnablePreview = true;

    /**
     * When false the chip is inert — rendered, but not focusable / clickable and without a hover
     * preview (e.g. forms in dialogs / slide-ins, whose `EnableRecordLinks` is off).
     */
    @Input() Interactive = true;

    /** The user activated a record chip. */
    @Output() RecordChipClicked = new EventEmitter<RecordChipClickedEventArgs>();
    /** The user activated an app-navigation chip. */
    @Output() AppChipClicked = new EventEmitter<AppChipClickedEventArgs>();
    /** The user clicked the chip's `×`. */
    @Output() RemoveRequested = new EventEmitter<InAppLinkToken>();
    /** Navigation requested from inside the hover-preview card (e.g. "Open record"). */
    @Output() Navigate = new EventEmitter<FormNavigationEvent>();

    /** Resolved presentation (memoized per token). */
    public get View(): InAppLinkChipView {
        if (!this._view && this._token) {
            this._view = ResolveInAppLinkChipView(this._token, this.ProviderToUse);
        }
        return this._view ?? { KindClass: '', IconClass: '', Label: '', Title: '', Navigable: false };
    }

    /** True when activation is allowed (interactive host + a navigable target). */
    public get IsActivatable(): boolean {
        return this.Interactive && this.View.Navigable;
    }

    public OnActivate(event: MouseEvent): void {
        if (!this.IsActivatable || isFromRemoveButton(event)) {
            return; // inert / unavailable chips let clicks behave natively (text selection, ancestors)
        }
        event.preventDefault();
        event.stopPropagation();
        this.activate(IsOpenInNewTabGesture(event));
    }

    public OnAuxClick(event: MouseEvent): void {
        if (event.button === 1 && this.IsActivatable) {
            event.preventDefault();
            this.activate(true);
        }
    }

    public OnKeydown(event: KeyboardEvent): void {
        if (!this.IsActivatable || isFromRemoveButton(event)) {
            return; // Enter / Space on the focused × must press the button, not open the chip
        }
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.activate(IsOpenInNewTabGesture(event));
        }
    }

    public OnRemove(event: MouseEvent): void {
        event.preventDefault();
        event.stopPropagation();
        if (this._token) {
            this.RemoveRequested.emit(this._token);
        }
    }

    public OnHoverStart(event: Event): void {
        const token = this._token;
        if (!this.Interactive || !this.EnablePreview || !this.previewService || !token || token.Kind !== 'record' || !token.EntityName) {
            return;
        }
        const key = ResolveRecordChipCompositeKey(token, this.ProviderToUse);
        if (!key) {
            return;
        }
        this.previewService.RequestOpen({
            SourceID: this.sourceId,
            EntityName: token.EntityName,
            PrimaryKey: key,
            DisplayName: token.DisplayLabel,
            AnchorElement: (event.currentTarget as HTMLElement | null) ?? this.host.nativeElement,
            Provider: this.Provider,
            OnNavigate: e => this.Navigate.emit(e),
        });
    }

    public OnHoverEnd(): void {
        this.previewService?.RequestClose(this.sourceId);
    }

    ngOnDestroy(): void {
        this.previewService?.RequestClose(this.sourceId, 0);
    }

    private activate(openInNewTab: boolean): void {
        if (!this._token || !this.Interactive) {
            return;
        }
        const args = BuildChipActivation(this._token, this.ProviderToUse, openInNewTab);
        if (args instanceof RecordChipClickedEventArgs) {
            this.RecordChipClicked.emit(args);
        } else if (args instanceof AppChipClickedEventArgs) {
            this.AppChipClicked.emit(args);
        }
    }
}
