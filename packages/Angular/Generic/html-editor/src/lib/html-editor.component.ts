import {
    ChangeDetectionStrategy,
    ChangeDetectorRef,
    Component,
    ElementRef,
    EventEmitter,
    Input,
    NgZone,
    OnDestroy,
    OnInit,
    Output,
    ViewChild,
    ViewEncapsulation,
    forwardRef,
    inject,
} from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';
import { ZERO_WIDTH_SPACE_PATTERN } from '@memberjunction/html-editor-core';
import { HtmlEditorEngine } from '@memberjunction/html-editor-core/dom';
import {
    AfterPasteEventArgs,
    BeforePasteEventArgs,
    HtmlEditorContentChangeEvent,
    HtmlEditorConfig,
    HtmlEditorPasteImageEvent,
    HtmlEditorPathChangeEvent,
    HtmlEditorToolbarItem,
    HtmlEditorUndoStateChangeEvent,
} from './html-editor.types';
import { HtmlEditorToolbarComponent } from './toolbar/html-editor-toolbar.component';
import { DEFAULT_TOOLBAR_ITEMS } from './toolbar/toolbar-config';

/**
 * `<mj-html-editor>` — the Angular face of the engine.
 *
 * A thin wrapper: it owns one `HtmlEditorEngine` over the editable surface, forwards the
 * engine's events as `@Output`s, and speaks `ControlValueAccessor` so it drops into
 * `[(ngModel)]` and reactive forms. Everything about editing lives in the engine; this class
 * holds only what Angular needs — inputs, outputs, and the form contract.
 *
 * ```html
 * <mj-html-editor
 *     [(ngModel)]="draft"
 *     [Config]="{ SanitizeProfile: 'email' }"
 *     Placeholder="Write your reply…"
 *     (PasteImage)="upload($event.File)"
 * />
 * ```
 */
const ALLOWED_DATA_URI_IMAGE_MIME = /^image\/(png|jpeg|gif|webp|svg\+xml)$/i;

@Component({
    selector: 'mj-html-editor',
    standalone: true,
    imports: [HtmlEditorToolbarComponent],
    templateUrl: './html-editor.component.html',
    styleUrls: ['./html-editor.component.css'],
    encapsulation: ViewEncapsulation.None,
    changeDetection: ChangeDetectionStrategy.OnPush,
    providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => HtmlEditorComponent), multi: true }],
})
export class HtmlEditorComponent implements OnInit, OnDestroy, ControlValueAccessor {
    private readonly changeDetector = inject(ChangeDetectorRef);
    private readonly ngZone = inject(NgZone);

    @ViewChild('surface', { static: true }) private surface!: ElementRef<HTMLElement>;
    @ViewChild(HtmlEditorToolbarComponent) private toolbar?: HtmlEditorToolbarComponent;

    private engine: HtmlEditorEngine | null = null;
    private config: HtmlEditorConfig = {};
    private disabled = false;
    private readOnly = false;
    /** A value written before the engine existed; applied when it does. */
    private pendingValue: string | null = null;
    /** Cached last serialized HTML so `[Html]` echo bindings skip a second clone+serialize pass. */
    private lastKnownHtml = '';
    private onChange: (value: string) => void = () => undefined;
    private onTouched: () => void = () => undefined;

    /** True while the surface holds nothing the user would see; drives the placeholder. */
    public IsEmpty = true;
    /** True while the editing surface has keyboard focus. */
    public HasFocus = false;
    /** The toolbar layout used when `ToolbarItems` is null. */
    public readonly DefaultToolbar = DEFAULT_TOOLBAR_ITEMS;
    /** A paste passed `BeforePaste` uncanceled; the next content change is its `AfterPaste`. */
    private afterPasteDue = false;

    /**
     * Engine configuration. Applied when the engine is created; changing it afterwards
     * rebuilds the engine over the current content.
     */
    @Input() set Config(value: HtmlEditorConfig | null) {
        this.config = value ?? {};
        if (this.engine) {
            const html = this.engine.GetHTML();
            this.createEngine();
            this.engine.SetHTML(html);
        }
    }
    get Config(): HtmlEditorConfig {
        return this.config;
    }

    /**
     * Content, for templates that bind a value directly rather than through a form control.
     * Re-binding the same HTML the editor just emitted is a no-op, so `[Html]="value"` with
     * `(ContentChange)="value = $event.Html"` does not disturb the caret or the undo history.
     */
    @Input() set Html(value: string | null | undefined) {
        const html = value ?? '';
        if (this.engine && html === this.lastKnownHtml) {
            return;
        }
        this.writeValue(html);
    }
    get Html(): string {
        return this.GetHTML();
    }

    /** Toolbar layout. `null` shows the default set. */
    @Input() ToolbarItems: readonly HtmlEditorToolbarItem[] | null = null;

    /** Whether to render the toolbar at all. */
    @Input() ShowToolbar = true;

    /** Shown while the document is empty. */
    @Input() Placeholder = '';

    /** Accessible name of the editing surface. */
    @Input() AriaLabel = 'HTML editor';

    /** Minimum height of the editing surface, as a CSS length. */
    @Input() MinHeight = '10rem';

    /** Maximum height of the editing surface, as a CSS length; the surface scrolls beyond it. `null` for unbounded. */
    @Input() MaxHeight: string | null = null;

    /** Focus the surface once it is ready. */
    @Input() AutoFocus = false;

    /**
     * What happens to an image on the clipboard. `'event'` (default) only emits `PasteImage`
     * and inserts nothing — the host uploads it and calls `Engine.InsertImage`. `'data-uri'`
     * inlines it as a data URI, subject to {@link MaxImageDataUriChars} and safe image MIME
     * filtering.
     */
    @Input() ImagePaste: 'event' | 'data-uri' = 'event';

    /**
     * Maximum length (in characters) of a data URI inlined when `ImagePaste === 'data-uri'`.
     * Defaults to 524,288 (~512 KB) to prevent unbounded inline bloat; set to `null` to disable.
     */
    @Input() MaxImageDataUriChars: number | null = 512 * 1024;

    /** Disabled: no editing, no toolbar, dimmed. Also driven by the form via `setDisabledState`. */
    @Input() set Disabled(value: boolean) {
        this.disabled = value;
        this.applyEditable();
    }
    get Disabled(): boolean {
        return this.disabled;
    }

    /** Read-only: no editing, no toolbar, but presented as content rather than dimmed. */
    @Input() set ReadOnly(value: boolean) {
        this.readOnly = value;
        this.applyEditable();
    }
    get ReadOnly(): boolean {
        return this.readOnly;
    }

    /** Content changed. `IsUserChange` is false for programmatic writes. */
    @Output() ContentChange = new EventEmitter<HtmlEditorContentChangeEvent>();
    /** The selection moved to a structurally different position. */
    @Output() PathChange = new EventEmitter<HtmlEditorPathChangeEvent>();
    /** What Undo and Redo would do has changed. */
    @Output() UndoStateChange = new EventEmitter<HtmlEditorUndoStateChangeEvent>();
    /** An image arrived on the clipboard; the host decides what to do with it. */
    @Output() PasteImage = new EventEmitter<HtmlEditorPasteImageEvent>();
    /**
     * Fired before pasted content is inserted, after sanitization. Mutate `Fragment` in place
     * or set `Cancel` to drop the paste; a canceled paste fires no `AfterPaste`.
     */
    @Output() BeforePaste = new EventEmitter<BeforePasteEventArgs>();
    /** Fired after a paste was inserted, with the resulting document HTML. */
    @Output() AfterPaste = new EventEmitter<AfterPasteEventArgs>();
    /** True on focus, false on blur. */
    @Output() FocusChange = new EventEmitter<boolean>();

    /** The engine, for hosts that need more than the toolbar offers. */
    get Engine(): HtmlEditorEngine | null {
        return this.engine;
    }

    public ngOnInit(): void {
        this.createEngine();
        if (this.pendingValue !== null) {
            this.engine?.SetHTML(this.pendingValue);
            this.pendingValue = null;
        }
        this.updateEmptyState();
        this.lastKnownHtml = this.serializeHtml();
        if (this.AutoFocus) {
            this.Focus();
        }
    }

    public ngOnDestroy(): void {
        this.engine?.Destroy();
        this.engine = null;
    }

    // -----------------------------------------------------------------------
    // Public surface
    // -----------------------------------------------------------------------

    /** Serialized content, with caret ballast stripped. Returns `''` when the surface is empty. */
    public GetHTML(): string {
        if (!this.engine) {
            return this.pendingValue ?? '';
        }
        return this.serializeHtml();
    }

    /** Replace the content programmatically. Emits `ContentChange` with `IsUserChange: false`. */
    public SetHTML(html: string | null | undefined): void {
        this.writeValue(html ?? '');
        this.ContentChange.emit(new HtmlEditorContentChangeEvent(this.lastKnownHtml, false));
    }

    /** Focus the editing surface, restoring the last caret position. */
    public Focus(): void {
        this.engine?.Focus();
    }

    // -----------------------------------------------------------------------
    // ControlValueAccessor
    // -----------------------------------------------------------------------

    public writeValue(value: string | null | undefined): void {
        const html = value ?? '';
        if (!this.engine) {
            this.pendingValue = html;
            return;
        }
        this.engine.SetHTML(html);
        this.updateEmptyState();
        this.lastKnownHtml = this.serializeHtml();
        this.changeDetector.markForCheck();
    }

    public registerOnChange(fn: (value: string) => void): void {
        this.onChange = fn;
    }

    public registerOnTouched(fn: () => void): void {
        this.onTouched = fn;
    }

    public setDisabledState(isDisabled: boolean): void {
        this.Disabled = isDisabled;
        this.changeDetector.markForCheck();
    }

    // -----------------------------------------------------------------------
    // Internals
    // -----------------------------------------------------------------------

    private createEngine(): void {
        this.engine?.Destroy();
        // Construct outside NgZone so the engine's document-level `selectionchange` and DOM
        // editing listeners never schedule app-wide Angular change detection on unrelated
        // caret moves elsewhere in the page. Re-enter NgZone only where Angular state changes.
        const engine = this.ngZone.runOutsideAngular(
            () => new HtmlEditorEngine(this.surface.nativeElement, this.config),
        );
        engine.On('input', () => {
            const wasEmpty = this.IsEmpty;
            this.updateEmptyState();
            const html = this.serializeHtml();
            const htmlChanged = html !== this.lastKnownHtml;
            const pasteDue = this.afterPasteDue;
            if (!htmlChanged && !pasteDue && this.IsEmpty === wasEmpty) {
                return;
            }
            this.lastKnownHtml = html;
            this.runInZone(() => {
                if (htmlChanged || pasteDue) {
                    this.onChange(html);
                    this.ContentChange.emit(new HtmlEditorContentChangeEvent(html, true));
                }
                if (pasteDue) {
                    this.afterPasteDue = false;
                    this.AfterPaste.emit(new AfterPasteEventArgs(html));
                }
                this.changeDetector.markForCheck();
            });
        });
        engine.On('pathChange', (event) => {
            if (this.PathChange.observed) {
                this.runInZone(() => this.PathChange.emit(event));
            }
        });
        engine.On('undoStateChange', (event) => {
            if (this.UndoStateChange.observed) {
                this.runInZone(() => this.UndoStateChange.emit(event));
            }
        });
        engine.On('pasteImage', (event) => {
            this.runInZone(() => {
                this.PasteImage.emit(event);
                if (this.ImagePaste === 'data-uri') {
                    this.insertAsDataUri(event.File);
                }
            });
        });
        engine.On('willPaste', (event) => {
            // Translate the engine's notification into the Before/After pair hosts expect.
            const args = new BeforePasteEventArgs(event.Fragment);
            this.runInZone(() => this.BeforePaste.emit(args));
            if (args.Cancel) {
                event.Cancel = true;
                return;
            }
            this.afterPasteDue = true;
        });
        engine.On('focus', () => {
            this.runInZone(() => {
                this.HasFocus = true;
                this.FocusChange.emit(true);
                this.changeDetector.markForCheck();
            });
        });
        engine.On('blur', () => {
            this.runInZone(() => {
                this.HasFocus = false;
                this.onTouched();
                this.FocusChange.emit(false);
                this.changeDetector.markForCheck();
            });
        });
        this.engine = engine;
        this.applyEditable();
    }

    /**
     * A click on the surface's padding below the last block. When that block is a quote,
     * list, table, or code block, the caret has nowhere to go, so add a line there. This is
     * the user asking for the line — not an automatic pass over the document.
     */
    public OnSurfaceMouseDown(event: MouseEvent): void {
        const surface = this.surface.nativeElement;
        if (event.target !== surface || !this.engine || this.disabled || this.readOnly || !this.engine.NeedsTrailingLine()) {
            return;
        }
        const last = surface.lastElementChild;
        if (last && event.clientY <= last.getBoundingClientRect().bottom) {
            return;
        }
        event.preventDefault();
        this.engine.AppendTrailingLine();
        this.engine.Focus();
    }

    /** Ctrl/Cmd+K opens the link editor; the toolbar owns it. */
    public OnSurfaceKeydown(event: KeyboardEvent): void {
        const primary = event.metaKey || event.ctrlKey;
        if (!primary || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') {
            return;
        }
        if (!this.toolbar || this.disabled || this.readOnly) {
            return;
        }
        event.preventDefault();
        this.toolbar.OpenLinkEditor();
    }

    private insertAsDataUri(file: File): void {
        if (!ALLOWED_DATA_URI_IMAGE_MIME.test(file.type)) {
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            if (!this.engine || typeof reader.result !== 'string') {
                return;
            }
            if (this.MaxImageDataUriChars !== null && reader.result.length > this.MaxImageDataUriChars) {
                return;
            }
            this.engine.InsertImage(reader.result, file.name);
        };
        reader.readAsDataURL(file);
    }

    private applyEditable(): void {
        const surface = this.surface?.nativeElement;
        if (!surface) {
            return;
        }
        surface.setAttribute('contenteditable', this.disabled || this.readOnly ? 'false' : 'true');
    }

    /** Empty means nothing renders: filler `<br>`s and caret ballast do not count. */
    private updateEmptyState(): void {
        this.IsEmpty = this.isSurfaceEmpty();
    }

    private isSurfaceEmpty(): boolean {
        const surface = this.surface.nativeElement;
        const text = (surface.textContent ?? '').replace(ZERO_WIDTH_SPACE_PATTERN, '').trim();
        if (text !== '') {
            return false;
        }
        if (surface.querySelector('img,hr,table,iframe,svg,video,audio,style')) {
            return false;
        }
        for (let child: Node | null = surface.firstChild; child; child = child.nextSibling) {
            if (child.nodeType === Node.COMMENT_NODE) {
                return false;
            }
        }
        return true;
    }

    /**
     * Return `''` when the surface holds only empty placeholder markup (`<div><br></div>`),
     * so cleared fields do not persist phantom markup or falsely satisfy required validation.
     */
    private serializeHtml(): string {
        if (!this.engine) {
            return '';
        }
        if (this.isSurfaceEmpty()) {
            return '';
        }
        return this.engine.GetHTML();
    }

    private runInZone(fn: () => void): void {
        if (NgZone.isInAngularZone()) {
            fn();
        } else {
            this.ngZone.run(fn);
        }
    }
}
