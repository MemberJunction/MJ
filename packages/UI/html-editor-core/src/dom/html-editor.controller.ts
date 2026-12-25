import { ZERO_WIDTH_SPACE_PATTERN } from '../constants.js';
import { DEFAULT_TOOLBAR_ITEMS } from '../toolbar-config.js';
import {
    AfterPasteEventArgs,
    HtmlEditorContentChangeEvent,
    type HtmlEditorPathChangeEvent,
    type HtmlEditorToolbarItem,
    type HtmlEditorUndoStateChangeEvent,
} from '../types.js';
import {
    BeforePasteEventArgs,
    type HtmlEditorConfig,
    type HtmlEditorPasteImageEvent,
} from './dom-types.js';
import { HtmlEditorEngine } from './engine/editor.js';
import { OwnerDocumentOf } from './engine/node/utils.js';
import { HtmlEditorToolbarView } from './toolbar-view.js';

const ALLOWED_DATA_URI_IMAGE_MIME = /^image\/(png|jpeg|gif|webp|svg\+xml)$/i;

/** Default maximum character length (~512 KB) for inlined data-URI pasted images to avoid unbounded payload bloat. */
export const DEFAULT_MAX_IMAGE_DATA_URI_CHARS = 512 * 1024; // ~512 KB safety cap when ImagePaste is 'data-uri'

/** Clipboard image handling strategy for {@link MJHtmlEditorController}. */
export type HtmlEditorImagePasteMode = 'event' | 'data-uri';

/** Configuration and event callbacks for {@link MJHtmlEditorController}. */
export interface MJHtmlEditorControllerOptions {
    /** Engine configuration passed to `HtmlEditorEngine`. Changing it rebuilds the engine over current content. */
    Config?: HtmlEditorConfig;
    /** Initial HTML loaded on mount without firing `OnContentChange`. */
    InitialHtml?: string;
    /** Ordered toolbar commands and `'separator'` entries; `null` / `undefined` renders `DEFAULT_TOOLBAR_ITEMS`. */
    ToolbarItems?: readonly HtmlEditorToolbarItem[] | null;
    /** Whether to render the formatting toolbar. Defaults to `true`. */
    ShowToolbar?: boolean;
    /** Placeholder text rendered while the surface is empty. */
    Placeholder?: string;
    /** Accessible name (`aria-label`) of the editing surface. Defaults to `'HTML editor'`. */
    AriaLabel?: string;
    /** Minimum CSS height of the editing surface. Defaults to `'10rem'`. */
    MinHeight?: string;
    /** Maximum CSS height of the editing surface; scrolls beyond it. `null` for unbounded. */
    MaxHeight?: string | null;
    /** Focus the editing surface immediately upon mount. Defaults to `false`. */
    AutoFocus?: boolean;
    /** `'event'` emits `OnPasteImage` only; `'data-uri'` also inlines allowed image MIME types. Defaults to `'event'`. */
    ImagePaste?: HtmlEditorImagePasteMode;
    /** Maximum inlined data-URI length when `ImagePaste === 'data-uri'`; `null` disables the limit. Defaults to 524,288. */
    MaxImageDataUriChars?: number | null;
    /** Disabled state: non-editable, toolbar disabled, dimmed, `aria-disabled="true"`. */
    Disabled?: boolean;
    /** Read-only state: non-editable, toolbar disabled, keyboard-focusable (`tabindex="0"`), `aria-readonly="true"`. */
    ReadOnly?: boolean;
    /** Optional framework zone escape hatch (e.g. Angular `NgZone.runOutsideAngular`) for engine & document listeners. */
    RunOutsideFrameworkZone?: <T>(fn: () => T) => T;
    /** Fired when content changes (`IsUserChange: true` for edits, `false` for `SetHTML`). */
    OnContentChange?: (event: HtmlEditorContentChangeEvent) => void;
    /** Fired when the selection moves to a structurally different path. */
    OnPathChange?: (event: HtmlEditorPathChangeEvent) => void;
    /** Fired when Undo/Redo availability changes. */
    OnUndoStateChange?: (event: HtmlEditorUndoStateChangeEvent) => void;
    /** Fired when an image file arrives on the clipboard. */
    OnPasteImage?: (event: HtmlEditorPasteImageEvent) => void;
    /** Cancelable callback fired before sanitized paste insertion. */
    OnBeforePaste?: (event: BeforePasteEventArgs) => void;
    /** Fired after an uncanceled paste has been inserted. */
    OnAfterPaste?: (event: AfterPasteEventArgs) => void;
    /** Fired with `true` on focus and `false` on blur. */
    OnFocusChange?: (hasFocus: boolean) => void;
    /** Optional notification whenever empty/focus visual state changes (useful for framework CD sync). */
    OnStateChange?: () => void;
}

/**
 * Single-Source-of-Truth L1 Vanilla DOM controller for the MemberJunction WYSIWYG HTML Editor.
 *
 * Owns the complete DOM tree (`.mj-he`, formatting toolbar with roving tabindex, inline link
 * editor popover, accessible `role="textbox"` editing surface, trailing-line affordance,
 * `Cmd/Ctrl+K` link shortcut, image paste data-URI handling, and `HtmlEditorEngine` lifecycle).
 * Mounted directly by both `@memberjunction/ng-html-editor` (L1A) and
 * `@memberjunction/html-editor-react` (L1R).
 */
export class MJHtmlEditorController {
    private readonly container: HTMLElement;
    private readonly doc: Document;
    private readonly rootEl: HTMLDivElement;
    private readonly surfaceEl: HTMLDivElement;
    private toolbarHostEl: HTMLDivElement | null = null;
    private toolbar: HtmlEditorToolbarView | null = null;
    private engine: HtmlEditorEngine | null = null;

    private config: HtmlEditorConfig;
    private toolbarItems: readonly HtmlEditorToolbarItem[] | null;
    private showToolbar: boolean;
    private placeholder: string;
    private ariaLabel: string;
    private minHeight: string;
    private maxHeight: string | null;
    private imagePaste: HtmlEditorImagePasteMode;
    private maxImageDataUriChars: number | null;
    private disabled: boolean;
    private readOnly: boolean;
    private readonly runOutsideZone: <T>(fn: () => T) => T;

    private onContentChange?: (event: HtmlEditorContentChangeEvent) => void;
    private onPathChange?: (event: HtmlEditorPathChangeEvent) => void;
    private onUndoStateChange?: (event: HtmlEditorUndoStateChangeEvent) => void;
    private onPasteImage?: (event: HtmlEditorPasteImageEvent) => void;
    private onBeforePaste?: (event: BeforePasteEventArgs) => void;
    private onAfterPaste?: (event: AfterPasteEventArgs) => void;
    private onFocusChange?: (hasFocus: boolean) => void;
    private onStateChange?: () => void;

    private isEmpty = true;
    private hasFocus = false;
    private lastKnownHtml = '';
    private afterPasteDue = false;
    private destroyed = false;

    constructor(container: HTMLElement, options: MJHtmlEditorControllerOptions = {}) {
        this.container = container;
        this.doc = OwnerDocumentOf(container);
        this.config = options.Config ?? {};
        this.toolbarItems = options.ToolbarItems ?? null;
        this.showToolbar = options.ShowToolbar ?? true;
        this.placeholder = options.Placeholder ?? '';
        this.ariaLabel = options.AriaLabel ?? 'HTML editor';
        this.minHeight = options.MinHeight ?? '10rem';
        this.maxHeight = options.MaxHeight ?? null;
        this.imagePaste = options.ImagePaste ?? 'event';
        this.maxImageDataUriChars =
            options.MaxImageDataUriChars === undefined ? DEFAULT_MAX_IMAGE_DATA_URI_CHARS : options.MaxImageDataUriChars;
        this.disabled = options.Disabled ?? false;
        this.readOnly = options.ReadOnly ?? false;
        this.runOutsideZone = options.RunOutsideFrameworkZone ?? (<T>(fn: () => T) => fn());
        this.applyCallbacks(options);

        this.rootEl = this.doc.createElement('div');
        this.rootEl.className = 'mj-he';
        this.rootEl.setAttribute('data-mj-ui-layer', 'L1');
        this.rootEl.setAttribute('data-mj-ui-name', 'MJHtmlEditorController');

        this.surfaceEl = this.createSurfaceElement();
        this.rootEl.appendChild(this.surfaceEl);
        this.container.appendChild(this.rootEl);

        this.createEngine();
        this.syncToolbarMount();
        this.syncSurfaceAttributes();
        this.syncRootClasses();

        if (options.InitialHtml !== undefined) {
            this.engine?.SetHTML(options.InitialHtml);
        }
        this.updateEmptyState();
        this.lastKnownHtml = this.serializeHtml();
        this.toolbar?.Refresh();

        if (options.AutoFocus) {
            this.Focus();
        }
    }

    // -----------------------------------------------------------------------
    // Public state & element accessors
    // -----------------------------------------------------------------------

    /** The underlying `HtmlEditorEngine`, or `null` after `Destroy()`. */
    public get Engine(): HtmlEditorEngine | null {
        return this.engine;
    }

    /** Root `.mj-he` container element. */
    public get RootElement(): HTMLDivElement {
        return this.rootEl;
    }

    /** Editable `.mj-he-surface` textbox element. */
    public get SurfaceElement(): HTMLDivElement {
        return this.surfaceEl;
    }

    /** True while the editing surface holds no visible content (drives placeholder). */
    public get IsEmpty(): boolean {
        return this.isEmpty;
    }

    /** True while the editing surface has keyboard focus. */
    public get HasFocus(): boolean {
        return this.hasFocus;
    }

    /** Current toolbar view instance, or `null` when `ShowToolbar` is false or destroyed. */
    public get Toolbar(): HtmlEditorToolbarView | null {
        return this.toolbar;
    }

    // -----------------------------------------------------------------------
    // Public imperative API
    // -----------------------------------------------------------------------

    /** Serialized HTML with caret ballast stripped. Returns `''` when the surface is empty. */
    public GetHTML(): string {
        return this.serializeHtml();
    }

    /**
     * Load sanitized HTML silently (does not fire `OnContentChange`).
     * Used by framework form adapters (`ControlValueAccessor.writeValue`, controlled value sync).
     */
    public WriteHTML(html: string | null | undefined): void {
        if (this.destroyed || !this.engine) {
            return;
        }
        this.engine.SetHTML(html ?? '');
        this.updateEmptyState();
        this.lastKnownHtml = this.serializeHtml();
        this.toolbar?.Refresh();
        this.onStateChange?.();
    }

    /**
     * Sync an externally bound HTML value while suppressing echo updates: if `html` matches
     * the last serialized HTML, this is a no-op that preserves caret position and undo history.
     */
    public SyncHtmlInput(html: string | null | undefined): void {
        const normalized = html ?? '';
        if (this.engine && normalized === this.lastKnownHtml) {
            return;
        }
        this.WriteHTML(normalized);
    }

    /** Replace content programmatically and fire `OnContentChange` with `IsUserChange: false`. */
    public SetHTML(html: string | null | undefined): void {
        this.WriteHTML(html ?? '');
        this.onContentChange?.(new HtmlEditorContentChangeEvent(this.lastKnownHtml, false));
    }

    /** Focus the editing surface, restoring the last caret position. */
    public Focus(): void {
        this.engine?.Focus();
    }

    /** Blur the editing surface. */
    public Blur(): void {
        this.engine?.Blur();
    }

    /** Open (or re-focus) the inline link editor when the toolbar is visible and enabled. */
    public OpenLinkEditor(): void {
        if (this.destroyed || !this.toolbar || this.disabled || this.readOnly) {
            return;
        }
        this.toolbar.OpenLinkEditor();
    }

    /** Incrementally update controller options without tearing down DOM or losing state. */
    public Update(patch: Partial<MJHtmlEditorControllerOptions>): void {
        if (this.destroyed) {
            return;
        }
        this.applyCallbacks(patch);
        this.applyOptionFields(patch);
        this.syncToolbarMount();
        this.syncSurfaceAttributes();
        this.syncRootClasses();
        this.applyEditable();
        this.toolbar?.SetItems(this.toolbarItems ?? DEFAULT_TOOLBAR_ITEMS);
        this.toolbar?.SetDisabled(this.disabled || this.readOnly);
    }

    /** Destroy engine, toolbar, event listeners, and remove rendered DOM cleanly. */
    public Destroy(): void {
        if (this.destroyed) {
            return;
        }
        this.destroyed = true;
        this.toolbar?.Destroy();
        this.toolbar = null;
        this.toolbarHostEl?.remove();
        this.toolbarHostEl = null;
        this.surfaceEl.removeEventListener('mousedown', this.handleSurfaceMouseDown);
        this.surfaceEl.removeEventListener('keydown', this.handleSurfaceKeydown);
        this.engine?.Destroy();
        this.engine = null;
        this.rootEl.remove();
    }

    // -----------------------------------------------------------------------
    // Internals
    // -----------------------------------------------------------------------

    private createSurfaceElement(): HTMLDivElement {
        const surface = this.doc.createElement('div');
        surface.className = 'mj-he-surface';
        surface.setAttribute('role', 'textbox');
        surface.setAttribute('aria-multiline', 'true');
        surface.addEventListener('mousedown', this.handleSurfaceMouseDown);
        surface.addEventListener('keydown', this.handleSurfaceKeydown);
        return surface;
    }

    private applyCallbacks(options: Partial<MJHtmlEditorControllerOptions>): void {
        if ('OnContentChange' in options) this.onContentChange = options.OnContentChange;
        if ('OnPathChange' in options) this.onPathChange = options.OnPathChange;
        if ('OnUndoStateChange' in options) this.onUndoStateChange = options.OnUndoStateChange;
        if ('OnPasteImage' in options) this.onPasteImage = options.OnPasteImage;
        if ('OnBeforePaste' in options) this.onBeforePaste = options.OnBeforePaste;
        if ('OnAfterPaste' in options) this.onAfterPaste = options.OnAfterPaste;
        if ('OnFocusChange' in options) this.onFocusChange = options.OnFocusChange;
        if ('OnStateChange' in options) this.onStateChange = options.OnStateChange;
    }

    private applyOptionFields(patch: Partial<MJHtmlEditorControllerOptions>): void {
        if ('ToolbarItems' in patch) this.toolbarItems = patch.ToolbarItems ?? null;
        if ('ShowToolbar' in patch && patch.ShowToolbar !== undefined) this.showToolbar = patch.ShowToolbar;
        if ('Placeholder' in patch && patch.Placeholder !== undefined) this.placeholder = patch.Placeholder;
        if ('AriaLabel' in patch && patch.AriaLabel !== undefined) this.ariaLabel = patch.AriaLabel;
        if ('MinHeight' in patch && patch.MinHeight !== undefined) this.minHeight = patch.MinHeight;
        if ('MaxHeight' in patch) this.maxHeight = patch.MaxHeight ?? null;
        if ('ImagePaste' in patch && patch.ImagePaste !== undefined) this.imagePaste = patch.ImagePaste;
        if ('MaxImageDataUriChars' in patch) {
            this.maxImageDataUriChars =
                patch.MaxImageDataUriChars === undefined ? DEFAULT_MAX_IMAGE_DATA_URI_CHARS : patch.MaxImageDataUriChars;
        }
        if ('Disabled' in patch && patch.Disabled !== undefined) this.disabled = patch.Disabled;
        if ('ReadOnly' in patch && patch.ReadOnly !== undefined) this.readOnly = patch.ReadOnly;

        if ('Config' in patch && patch.Config !== undefined && patch.Config !== this.config) {
            this.config = patch.Config;
            this.rebuildEnginePreservingHtml();
        }
    }

    private rebuildEnginePreservingHtml(): void {
        const currentHtml = this.engine ? this.engine.GetHTML() : '';
        this.createEngine();
        this.engine?.SetHTML(currentHtml);
        this.toolbar?.SetEngine(this.engine);
        this.updateEmptyState();
        this.lastKnownHtml = this.serializeHtml();
    }

    private createEngine(): void {
        this.engine?.Destroy();
        const engine = this.runOutsideZone(() => new HtmlEditorEngine(this.surfaceEl, this.config));
        this.wireEngineEvents(engine);
        this.engine = engine;
        this.applyEditable();
    }

    private wireEngineEvents(engine: HtmlEditorEngine): void {
        engine.On('input', () => this.handleEngineInput());
        engine.On('pathChange', (event) => {
            this.onPathChange?.(event);
        });
        engine.On('undoStateChange', (event) => {
            this.onUndoStateChange?.(event);
        });
        engine.On('pasteImage', (event) => {
            this.onPasteImage?.(event);
            if (this.imagePaste === 'data-uri') {
                this.insertAsDataUri(event.File);
            }
        });
        engine.On('willPaste', (event) => {
            const args = new BeforePasteEventArgs(event.Fragment);
            this.onBeforePaste?.(args);
            if (args.Cancel) {
                event.Cancel = true;
                return;
            }
            this.afterPasteDue = true;
        });
        engine.On('focus', () => {
            this.hasFocus = true;
            this.syncRootClasses();
            this.onFocusChange?.(true);
            this.onStateChange?.();
        });
        engine.On('blur', () => {
            this.hasFocus = false;
            this.syncRootClasses();
            this.onFocusChange?.(false);
            this.onStateChange?.();
        });
    }

    private handleEngineInput(): void {
        const wasEmpty = this.isEmpty;
        this.updateEmptyState();
        const html = this.serializeHtml();
        const htmlChanged = html !== this.lastKnownHtml;
        const pasteDue = this.afterPasteDue;
        if (!htmlChanged && !pasteDue && this.isEmpty === wasEmpty) {
            return;
        }
        this.lastKnownHtml = html;
        if (htmlChanged || pasteDue) {
            this.onContentChange?.(new HtmlEditorContentChangeEvent(html, true));
        }
        if (pasteDue) {
            this.afterPasteDue = false;
            this.onAfterPaste?.(new AfterPasteEventArgs(html));
        }
        this.onStateChange?.();
    }

    private syncToolbarMount(): void {
        if (this.showToolbar) {
            if (!this.toolbarHostEl) {
                this.toolbarHostEl = this.doc.createElement('div');
                this.toolbarHostEl.className = 'mj-he-toolbar-host';
                this.rootEl.insertBefore(this.toolbarHostEl, this.surfaceEl);
            }
            if (!this.toolbar) {
                this.toolbar = new HtmlEditorToolbarView(this.toolbarHostEl, {
                    Engine: this.engine,
                    Items: this.toolbarItems ?? DEFAULT_TOOLBAR_ITEMS,
                    Disabled: this.disabled || this.readOnly,
                    RunOutsideFrameworkZone: this.runOutsideZone,
                });
            }
        } else if (this.toolbar || this.toolbarHostEl) {
            this.toolbar?.Destroy();
            this.toolbar = null;
            this.toolbarHostEl?.remove();
            this.toolbarHostEl = null;
        }
    }

    private syncRootClasses(): void {
        this.rootEl.classList.toggle('mj-he--disabled', this.disabled);
        this.rootEl.classList.toggle('mj-he--readonly', this.readOnly);
        this.rootEl.classList.toggle('mj-he--focused', this.hasFocus);
        this.rootEl.classList.toggle('mj-he--no-toolbar', !this.showToolbar);
    }

    private syncSurfaceAttributes(): void {
        this.surfaceEl.classList.toggle('mj-he-surface--empty', this.isEmpty);
        this.surfaceEl.setAttribute('aria-label', this.ariaLabel);
        this.surfaceEl.setAttribute('data-placeholder', this.placeholder);
        setOrRemoveAttr(this.surfaceEl, 'aria-placeholder', this.placeholder || null);
        setOrRemoveAttr(this.surfaceEl, 'aria-disabled', this.disabled ? 'true' : null);
        setOrRemoveAttr(this.surfaceEl, 'aria-readonly', this.readOnly ? 'true' : null);
        setOrRemoveAttr(this.surfaceEl, 'tabindex', this.readOnly && !this.disabled ? '0' : null);
        this.surfaceEl.style.minHeight = this.minHeight;
        this.surfaceEl.style.maxHeight = this.maxHeight ?? '';
    }

    private applyEditable(): void {
        this.surfaceEl.setAttribute('contenteditable', this.disabled || this.readOnly ? 'false' : 'true');
    }

    private updateEmptyState(): void {
        this.isEmpty = this.isSurfaceEmpty();
        this.surfaceEl.classList.toggle('mj-he-surface--empty', this.isEmpty);
    }

    private isSurfaceEmpty(): boolean {
        const text = (this.surfaceEl.textContent ?? '').replace(ZERO_WIDTH_SPACE_PATTERN, '').trim();
        if (text !== '') {
            return false;
        }
        if (this.surfaceEl.querySelector('img,hr,table,iframe,svg,video,audio,style')) {
            return false;
        }
        for (let child: Node | null = this.surfaceEl.firstChild; child; child = child.nextSibling) {
            if (child.nodeType === Node.COMMENT_NODE) {
                return false;
            }
        }
        return true;
    }

    private serializeHtml(): string {
        if (!this.engine || this.isSurfaceEmpty()) {
            return '';
        }
        return this.engine.GetHTML();
    }

    private insertAsDataUri(file: File): void {
        if (!ALLOWED_DATA_URI_IMAGE_MIME.test(file.type)) {
            return;
        }
        const reader = new FileReader();
        reader.onload = () => {
            if (this.destroyed || !this.engine || typeof reader.result !== 'string') {
                return;
            }
            if (this.maxImageDataUriChars !== null && reader.result.length > this.maxImageDataUriChars) {
                return;
            }
            this.engine.InsertImage(reader.result, file.name);
        };
        reader.readAsDataURL(file);
    }

    private readonly handleSurfaceMouseDown = (event: MouseEvent): void => {
        if (
            event.target !== this.surfaceEl ||
            !this.engine ||
            this.disabled ||
            this.readOnly ||
            !this.engine.NeedsTrailingLine()
        ) {
            return;
        }
        const last = this.surfaceEl.lastElementChild;
        if (last && event.clientY <= last.getBoundingClientRect().bottom) {
            return;
        }
        event.preventDefault();
        this.engine.AppendTrailingLine();
        this.engine.Focus();
    };

    private readonly handleSurfaceKeydown = (event: KeyboardEvent): void => {
        const primary = event.metaKey || event.ctrlKey;
        if (!primary || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'k') {
            return;
        }
        if (!this.toolbar || this.disabled || this.readOnly) {
            return;
        }
        event.preventDefault();
        this.toolbar.OpenLinkEditor();
    };
}

function setOrRemoveAttr(element: HTMLElement, name: string, value: string | null): void {
    if (value === null) {
        element.removeAttribute(name);
    } else {
        element.setAttribute(name, value);
    }
}
