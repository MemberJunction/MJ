import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output, ViewEncapsulation } from '@angular/core';
import { BaseAngularComponent } from '@memberjunction/ng-base-types';
import {
    ParseInAppLinkTokens,
    SplitInAppLinkSegments,
    type InAppLinkSegment,
    type InAppLinkTokenKind,
} from '@memberjunction/global';
import type { FormNavigationEvent } from '../types/navigation-events';
import { MjInlineLinkChipComponent } from './inline-link-chip.component';
import type { AppChipClickedEventArgs, RecordChipClickedEventArgs } from '@memberjunction/entity-forms-core';

/**
 * Read-mode renderer for multi-line text containing MJ in-app link tokens. Plain text keeps its
 * newlines; every record / app / mention token renders as a shared `<mj-inline-link-chip>`.
 *
 * Router-free (L3A): chip activations bubble out as {@link RecordChipClicked} /
 * {@link AppChipClicked} for the L4 host to route through `NavigationService`.
 */
@Component({
    standalone: true,
    selector: 'mj-inline-link-text',
    changeDetection: ChangeDetectionStrategy.OnPush,
    encapsulation: ViewEncapsulation.None,
    styleUrls: ['./inline-link-chip.css'],
    imports: [MjInlineLinkChipComponent],
    template: `
        <span class="mj-ilink-text">
            @for (seg of Segments; track $index) {
                @if (seg.Kind === 'token') {
                    <mj-inline-link-chip
                        [Token]="seg.Token"
                        [Provider]="Provider"
                        [EnablePreview]="EnablePreview"
                        [Interactive]="LinksEnabled && (seg.Token.Kind !== 'app' || AppLinksEnabled)"
                        (RecordChipClicked)="RecordChipClicked.emit($event)"
                        (AppChipClicked)="AppChipClicked.emit($event)"
                        (Navigate)="Navigate.emit($event)"></mj-inline-link-chip>
                } @else {
                    <span class="mj-ilink-text__run">{{ seg.Text }}</span>
                }
            }
        </span>
    `,
})
export class MjInlineLinkTextComponent extends BaseAngularComponent {
    private _text = '';
    private _kinds: readonly InAppLinkTokenKind[] | undefined;
    private _segments: InAppLinkSegment[] = [];

    /** Raw stored text (may contain `@{...}` / `[[...]]` tokens). */
    @Input()
    public set Text(value: string | null | undefined) {
        const next = value ?? '';
        if (next !== this._text) {
            this._text = next;
            this.reparse();
        }
    }
    public get Text(): string {
        return this._text;
    }

    /** Restrict which token kinds render as chips (others stay literal). Default: all. */
    @Input()
    public set Kinds(value: readonly InAppLinkTokenKind[] | undefined) {
        this._kinds = value;
        this.reparse();
    }
    public get Kinds(): readonly InAppLinkTokenKind[] | undefined {
        return this._kinds;
    }

    /** Enables the record hover-preview card on record chips. */
    @Input() EnablePreview = true;

    /** When false, chips render inert (no activation / preview) — e.g. dialog & slide-in forms. */
    @Input() LinksEnabled = true;

    /** When false, app-navigation chips render inert (host cannot route `Kind: 'app'`). */
    @Input() AppLinksEnabled = true;

    @Output() RecordChipClicked = new EventEmitter<RecordChipClickedEventArgs>();
    @Output() AppChipClicked = new EventEmitter<AppChipClickedEventArgs>();
    /** Navigation requested from a record hover-preview card. */
    @Output() Navigate = new EventEmitter<FormNavigationEvent>();

    /** Ordered text / token segments for the template. */
    public get Segments(): readonly InAppLinkSegment[] {
        return this._segments;
    }

    private reparse(): void {
        this._segments = SplitInAppLinkSegments(ParseInAppLinkTokens(this._text, { Kinds: this._kinds }));
    }
}
