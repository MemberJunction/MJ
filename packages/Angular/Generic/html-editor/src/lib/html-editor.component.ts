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
import {
    DEFAULT_MAX_IMAGE_DATA_URI_CHARS,
    HtmlEditorEngine,
    MJHtmlEditorController,
    type HtmlEditorImagePasteMode,
} from '@memberjunction/html-editor-core/dom';
import {
    AfterPasteEventArgs,
    BeforePasteEventArgs,
    HtmlEditorConfig,
    HtmlEditorContentChangeEvent,
    HtmlEditorPasteImageEvent,
    HtmlEditorPathChangeEvent,
    HtmlEditorToolbarItem,
    HtmlEditorUndoStateChangeEvent,
} from './html-editor.types';
import { DEFAULT_TOOLBAR_ITEMS } from './toolbar/toolbar-config';

/**
 * `<mj-html-editor>` — thin L1A Angular host over {@link MJHtmlEditorController}
 * (`@memberjunction/html-editor-core/dom`).
 *
 * Mounts the single-source-of-truth L1 DOM controller inside `#host`, bridges Angular
 * `@Input()` / `@Output()` bindings, and implements `ControlValueAccessor` for
 * `[(ngModel)]` and reactive forms. All toolbar, inline link-editor popover, editing
 * surface, keyboard shortcut, and accessibility behavior lives in `MJHtmlEditorController`.
 */
@Component({
    selector: 'mj-html-editor',
    host: { 'data-mj-ui-layer': 'L1A', 'data-mj-ui-name': 'mj-html-editor' },
    standalone: true,
    imports: [],
    templateUrl: './html-editor.component.html',
    styleUrls: ['../../node_modules/@memberjunction/html-editor-core/styles/html-editor.css'],
    encapsulation: ViewEncapsulation.None,
    changeDetection: ChangeDetectionStrategy.OnPush,
    providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => HtmlEditorComponent), multi: true }],
})
export class HtmlEditorComponent implements OnInit, OnDestroy, ControlValueAccessor {
    private readonly changeDetector = inject(ChangeDetectorRef);
    private readonly ngZone = inject(NgZone);

    @ViewChild('host', { static: true }) private host!: ElementRef<HTMLElement>;

    private controller: MJHtmlEditorController | null = null;
    private config: HtmlEditorConfig = {};
    private toolbarItems: readonly HtmlEditorToolbarItem[] | null = null;
    private showToolbar = true;
    private placeholder = '';
    private ariaLabel = 'HTML editor';
    private minHeight = '10rem';
    private maxHeight: string | null = null;
    private autoFocus = false;
    private imagePaste: HtmlEditorImagePasteMode = 'event';
    private maxImageDataUriChars: number | null = DEFAULT_MAX_IMAGE_DATA_URI_CHARS;
    private disabled = false;
    private readOnly = false;
    /** A value written before the controller mounted; applied during `ngOnInit`. */
    private pendingValue: string | null = null;
    private onChange: (value: string) => void = () => undefined;
    private onTouched: () => void = () => undefined;

    /** The toolbar layout used when `ToolbarItems` is null. */
    public readonly DefaultToolbar = DEFAULT_TOOLBAR_ITEMS;

    /** True while the surface holds nothing the user would see; drives the placeholder. */
    public get IsEmpty(): boolean {
        return this.controller?.IsEmpty ?? true;
    }

    /** True while the editing surface has keyboard focus. */
    public get HasFocus(): boolean {
        return this.controller?.HasFocus ?? false;
    }

    /** Engine configuration. Applied on mount; changing it rebuilds the engine over current content. */
    @Input() set Config(value: HtmlEditorConfig | null) {
        this.config = value ?? {};
        this.controller?.Update({ Config: this.config });
    }
    get Config(): HtmlEditorConfig {
        return this.config;
    }

    /**
     * Content, for templates that bind a value directly rather than through a form control.
     * Re-binding the same HTML the editor just emitted is a no-op so caret and undo survive.
     */
    @Input() set Html(value: string | null | undefined) {
        const html = value ?? '';
        if (!this.controller) {
            this.pendingValue = html;
            return;
        }
        this.controller.SyncHtmlInput(html);
        this.changeDetector.markForCheck();
    }
    get Html(): string {
        return this.GetHTML();
    }

    /** Toolbar layout. `null` shows the default set. */
    @Input() set ToolbarItems(value: readonly HtmlEditorToolbarItem[] | null) {
        this.toolbarItems = value;
        this.controller?.Update({ ToolbarItems: value });
    }
    get ToolbarItems(): readonly HtmlEditorToolbarItem[] | null {
        return this.toolbarItems;
    }

    /** Whether to render the toolbar at all. */
    @Input() set ShowToolbar(value: boolean) {
        this.showToolbar = value ?? true;
        this.controller?.Update({ ShowToolbar: value });
    }
    get ShowToolbar(): boolean {
        return this.showToolbar;
    }

    /** Shown while the document is empty. */
    @Input() set Placeholder(value: string) {
        this.placeholder = value ?? '';
        this.controller?.Update({ Placeholder: value });
    }
    get Placeholder(): string {
        return this.placeholder;
    }

    /** Accessible name of the editing surface. */
    @Input() set AriaLabel(value: string) {
        this.ariaLabel = value ?? 'HTML editor';
        this.controller?.Update({ AriaLabel: value });
    }
    get AriaLabel(): string {
        return this.ariaLabel;
    }

    /** Minimum height of the editing surface, as a CSS length. */
    @Input() set MinHeight(value: string) {
        this.minHeight = value ?? '10rem';
        this.controller?.Update({ MinHeight: value });
    }
    get MinHeight(): string {
        return this.minHeight;
    }

    /** Maximum height of the editing surface, as a CSS length; the surface scrolls beyond it. `null` for unbounded. */
    @Input() set MaxHeight(value: string | null) {
        this.maxHeight = value ?? null;
        this.controller?.Update({ MaxHeight: value });
    }
    get MaxHeight(): string | null {
        return this.maxHeight;
    }

    /** Focus the surface once it is ready. */
    @Input() set AutoFocus(value: boolean) {
        this.autoFocus = value ?? false;
    }
    get AutoFocus(): boolean {
        return this.autoFocus;
    }

    /** Clipboard image handling: `'event'` emits `PasteImage` only; `'data-uri'` also inlines allowed image MIME types. */
    @Input() set ImagePaste(value: HtmlEditorImagePasteMode) {
        this.imagePaste = value ?? 'event';
        this.controller?.Update({ ImagePaste: value });
    }
    get ImagePaste(): HtmlEditorImagePasteMode {
        return this.imagePaste;
    }

    /** Maximum length (in characters) of an inlined data URI when `ImagePaste === 'data-uri'`; `null` disables the cap. */
    @Input() set MaxImageDataUriChars(value: number | null) {
        this.maxImageDataUriChars = value === undefined ? DEFAULT_MAX_IMAGE_DATA_URI_CHARS : value;
        this.controller?.Update({ MaxImageDataUriChars: value });
    }
    get MaxImageDataUriChars(): number | null {
        return this.maxImageDataUriChars;
    }

    /** Disabled: no editing, no toolbar, dimmed. Also driven by the form via `setDisabledState`. */
    @Input() set Disabled(value: boolean | undefined) {
        this.disabled = value ?? false;
        this.controller?.Update({ Disabled: value });
    }
    get Disabled(): boolean {
        return this.disabled;
    }

    /** Read-only: no editing, no toolbar, presented as keyboard-focusable content rather than dimmed. */
    @Input() set ReadOnly(value: boolean | undefined) {
        this.readOnly = value ?? false;
        this.controller?.Update({ ReadOnly: value });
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
    /** Fired before pasted content is inserted, after sanitization. Mutate `Fragment` or set `Cancel` to drop. */
    @Output() BeforePaste = new EventEmitter<BeforePasteEventArgs>();
    /** Fired after a paste was inserted, with the resulting document HTML. */
    @Output() AfterPaste = new EventEmitter<AfterPasteEventArgs>();
    /** True on focus, false on blur. */
    @Output() FocusChange = new EventEmitter<boolean>();

    /** The underlying engine, for hosts that need more than the toolbar offers. */
    public get Engine(): HtmlEditorEngine | null {
        return this.controller?.Engine ?? null;
    }

    public ngOnInit(): void {
        const initialHtml = this.pendingValue ?? undefined;
        this.pendingValue = null;

        this.controller = new MJHtmlEditorController(this.host.nativeElement, {
            Config: this.config,
            InitialHtml: initialHtml,
            ToolbarItems: this.toolbarItems,
            ShowToolbar: this.showToolbar,
            Placeholder: this.placeholder,
            AriaLabel: this.ariaLabel,
            MinHeight: this.minHeight,
            MaxHeight: this.maxHeight,
            AutoFocus: this.autoFocus,
            ImagePaste: this.imagePaste,
            MaxImageDataUriChars: this.maxImageDataUriChars,
            Disabled: this.disabled,
            ReadOnly: this.readOnly,
            RunOutsideFrameworkZone: (fn) => this.ngZone.runOutsideAngular(fn),
            OnContentChange: (event) => {
                this.runInZone(() => {
                    if (event.IsUserChange) {
                        this.onChange(event.Html);
                    }
                    this.ContentChange.emit(event);
                    this.changeDetector.markForCheck();
                });
            },
            OnPathChange: (event) => {
                if (this.PathChange.observed) {
                    this.runInZone(() => this.PathChange.emit(event));
                }
            },
            OnUndoStateChange: (event) => {
                if (this.UndoStateChange.observed) {
                    this.runInZone(() => this.UndoStateChange.emit(event));
                }
            },
            OnPasteImage: (event) => {
                this.runInZone(() => this.PasteImage.emit(event));
            },
            OnBeforePaste: (event) => {
                this.runInZone(() => this.BeforePaste.emit(event));
            },
            OnAfterPaste: (event) => {
                this.runInZone(() => this.AfterPaste.emit(event));
            },
            OnFocusChange: (focused) => {
                this.runInZone(() => {
                    if (!focused) {
                        this.onTouched();
                    }
                    this.FocusChange.emit(focused);
                    this.changeDetector.markForCheck();
                });
            },
            OnStateChange: () => {
                this.runInZone(() => this.changeDetector.markForCheck());
            },
        });
    }

    public ngOnDestroy(): void {
        this.controller?.Destroy();
        this.controller = null;
    }

    // -----------------------------------------------------------------------
    // Public surface
    // -----------------------------------------------------------------------

    /** Serialized content, with caret ballast stripped. Returns `''` when the surface is empty. */
    public GetHTML(): string {
        if (!this.controller) {
            return this.pendingValue ?? '';
        }
        return this.controller.GetHTML();
    }

    /** Replace the content programmatically. Emits `ContentChange` with `IsUserChange: false`. */
    public SetHTML(html: string | null | undefined): void {
        if (!this.controller) {
            const value = html ?? '';
            this.pendingValue = value;
            this.ContentChange.emit(new HtmlEditorContentChangeEvent(value, false));
            return;
        }
        this.controller.SetHTML(html ?? '');
    }

    /** Focus the editing surface, restoring the last caret position. */
    public Focus(): void {
        this.controller?.Focus();
    }

    // -----------------------------------------------------------------------
    // ControlValueAccessor
    // -----------------------------------------------------------------------

    public writeValue(value: string | null | undefined): void {
        const html = value ?? '';
        if (!this.controller) {
            this.pendingValue = html;
            return;
        }
        this.controller.WriteHTML(html);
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

    private runInZone(fn: () => void): void {
        if (NgZone.isInAngularZone()) {
            fn();
        } else {
            this.ngZone.run(fn);
        }
    }
}
