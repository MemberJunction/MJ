import {
    AfterViewInit,
    ChangeDetectionStrategy,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    Output,
    ViewChild,
    ViewEncapsulation,
} from '@angular/core';
import { MJButtonDirective } from '@memberjunction/ng-ui-components';
import { NormalizeHref } from './toolbar-config';

let nextEditorId = 0;

/**
 * The link editor: an inline popover under the toolbar, not a modal.
 *
 * Opens with the current link's address (or empty), takes focus, and closes on Apply,
 * Remove, Cancel, or Escape. The editor selection survives because the engine remembers
 * the last caret position it saw and acts on it when the command fires from here.
 */
@Component({
    selector: 'mj-html-editor-link-editor',
    standalone: true,
    imports: [MJButtonDirective],
    encapsulation: ViewEncapsulation.None,
    changeDetection: ChangeDetectionStrategy.OnPush,
    styleUrls: ['./html-editor-link-editor.component.css'],
    template: `
        <form class="mj-he-link-editor" (submit)="OnSubmit($event)" (keydown.escape)="OnCancel()">
            <label class="mj-he-link-editor-label" [for]="InputId">Link address</label>
            <input
                #input
                class="mj-input mj-he-link-editor-input"
                type="text"
                [id]="InputId"
                [value]="Href"
                [attr.aria-invalid]="ErrorMessage ? 'true' : null"
                [attr.aria-describedby]="ErrorMessage ? ErrorId : null"
                (input)="OnHrefInput($event)"
                placeholder="https://example.com"
                autocomplete="off"
                autocapitalize="off"
                spellcheck="false"
            />
            <!-- MJ button order: destructive far left, then the affirmative action, then Cancel. -->
            <div class="mj-he-link-editor-actions">
                @if (HasExistingLink) {
                    <button mjButton variant="danger" size="sm" type="button" (click)="OnRemove()">Remove</button>
                }
                <button mjButton variant="primary" size="sm" type="submit">Apply</button>
                <button mjButton variant="outline" size="sm" type="button" (click)="OnCancel()">Cancel</button>
            </div>
            @if (ErrorMessage) {
                <p class="mj-he-link-editor-error" [id]="ErrorId" role="alert">{{ ErrorMessage }}</p>
            }
        </form>
    `,
})
export class HtmlEditorLinkEditorComponent implements AfterViewInit {
    /** The address to start from — the selection's current link, if any. */
    @Input() set InitialHref(value: string | null) {
        this.Href = value ?? '';
        this.ErrorMessage = null;
    }
    get InitialHref(): string | null {
        return this.Href === '' ? null : this.Href;
    }

    /** Whether the selection is already a link, which enables Remove. */
    @Input() HasExistingLink = false;

    /** A normalized, safe address to apply (`<Noun><Verb>Requested` per UI layering guide). */
    @Output() LinkApplyRequested = new EventEmitter<string>();
    /** Take the link off the selection. */
    @Output() LinkRemoveRequested = new EventEmitter<void>();
    /** Close without changing anything. */
    @Output() LinkCancelRequested = new EventEmitter<void>();

    @ViewChild('input', { static: true }) private input!: ElementRef<HTMLInputElement>;

    /** The address as typed so far. */
    public Href = '';
    /** Validation feedback shown inline when the user submits a disallowed or malformed address. */
    public ErrorMessage: string | null = null;
    /** Unique id for the input, so the label can point at it. */
    public readonly InputId = `mj-he-link-input-${(nextEditorId += 1)}`;
    /** Unique id for the inline validation alert linked via `aria-describedby`. */
    public readonly ErrorId = `${this.InputId}-error`;

    public ngAfterViewInit(): void {
        this.FocusInput();
    }

    /** Move keyboard focus into the URL input and select its contents (used on open and repeated Cmd+K). */
    public FocusInput(): void {
        const element = this.input?.nativeElement;
        if (!element) {
            return;
        }
        element.focus();
        element.select();
    }

    /** Keep `Href` in step with the input and clear any prior validation message. */
    public OnHrefInput(event: Event): void {
        this.Href = (event.target as HTMLInputElement).value;
        this.ErrorMessage = null;
    }

    /**
     * Apply: normalize and emit; blank means Remove (if linked) or Cancel; a non-empty disallowed
     * address keeps the popover open with an accessible inline error message.
     */
    public OnSubmit(event: Event): void {
        event.preventDefault();
        if (this.Href.trim() === '') {
            this.ErrorMessage = null;
            if (this.HasExistingLink) {
                this.LinkRemoveRequested.emit();
            } else {
                this.LinkCancelRequested.emit();
            }
            return;
        }
        const href = NormalizeHref(this.Href);
        if (href === '') {
            this.ErrorMessage = 'Enter a valid http, https, mailto, tel, or relative address.';
            this.FocusInput();
            return;
        }
        this.ErrorMessage = null;
        this.LinkApplyRequested.emit(href);
    }

    /** Remove the existing link. */
    public OnRemove(): void {
        this.LinkRemoveRequested.emit();
    }

    /** Dismiss without changes. */
    public OnCancel(): void {
        this.LinkCancelRequested.emit();
    }
}
