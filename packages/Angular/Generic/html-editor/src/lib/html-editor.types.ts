/**
 * Public contract for the HTML editor: configuration, toolbar commands, and event
 * payloads. Shared by the Angular-free engine and the Angular component layer, so this
 * module imports nothing from Angular either.
 *
 * Naming note: MemberJunction uses PascalCase for public API members (see
 * `.claude/rules/typescript-style.md`), so the config/event surface here is PascalCase
 * even though the engine's own internal helpers stay camelCase.
 */

// ---------------------------------------------------------------------------
// Sanitization
// ---------------------------------------------------------------------------

/**
 * Which sanitizer profile to apply.
 *
 * - `'strict'` — comments stripped. The default for ordinary MJ forms.
 * - `'email'` — comments preserved on the trusted `SetHTML` path only, so that Outlook
 *   conditional blocks (`<!--[if mso]>`) inside a quoted reply chain survive a round trip.
 *
 * Untrusted **paste** always strips comments regardless of profile: DOMPurify comment
 * retention is a documented mXSS foot-gun (cure53/DOMPurify #528, #932).
 */
export type HtmlEditorSanitizeProfile = 'email' | 'strict';

/**
 * How `cleanupBRs` treats `<br>` elements, selected per content source rather than
 * globally.
 *
 * - `'preserve'` — used on `SetHTML`. Trailing `<br>`s in loaded content are meaningful
 *   (they are frequently the blank lines of a quoted email) and are left alone.
 * - `'normalize'` — used on paste. Converts `<br>`-soup into real block structure.
 */
export type HtmlEditorBrPolicy = 'preserve' | 'normalize';

// ---------------------------------------------------------------------------
// Toolbar commands
// ---------------------------------------------------------------------------

/**
 * Every command the v1 toolbar can surface. `ToolbarConfig` is an ordered subset of
 * these; omitting the input shows the default set.
 */
export type HtmlEditorCommand =
    | 'bold'
    | 'italic'
    | 'underline'
    | 'strikethrough'
    | 'blockquote'
    | 'code'
    | 'orderedList'
    | 'bulletList'
    | 'heading1'
    | 'heading2'
    | 'heading3'
    | 'link'
    | 'removeFormat'
    | 'undo'
    | 'redo';

/**
 * A toolbar layout: an ordered list of commands, where the literal `'separator'`
 * renders a visual divider rather than a button.
 */
export type HtmlEditorToolbarItem = HtmlEditorCommand | 'separator';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

/**
 * A single entry in the clean pipeline's rewriter table — "when you see this element,
 * replace it with that one". Injectable so consumers can extend the defaults
 * (`STRONG`→`B`, `EM`→`I`, `SPAN[font-weight:bold]`→`B`, legacy `FONT`→styled span)
 * without the table being hardcoded in the engine.
 */
export type HtmlEditorRewriter = (element: Element) => Node | null;

/** Engine configuration. Every field is optional; the engine supplies the documented default. */
export interface HtmlEditorConfig {
    /**
     * Tag used for the default block and for every blank line. Defaults to `'DIV'`, which
     * makes a blank line `<div><br></div>` — identical to Gmail's composer, and one
     * line-height in every client including Outlook's Word engine. `<p>` carries
     * client-specific default margins, which is why it is not the default.
     */
    BlockTag?: string;

    /** Attributes stamped onto every default block the engine creates (e.g. `{ style: 'margin:0' }`). */
    BlockAttributes?: Readonly<Record<string, string>>;

    /** Per-tag attribute defaults applied when the engine creates that tag, keyed by uppercase tag name. */
    TagAttributes?: Readonly<Record<string, Readonly<Record<string, string>>>>;

    /** Maximum number of undo snapshots retained. Defaults to 50. */
    UndoLimit?: number;

    /** Skip snapshotting once the document exceeds this many characters of HTML. */
    UndoSizeThreshold?: number;

    /** Convert bare URLs to links as the user types past them. Defaults to `true`. */
    AddLinks?: boolean;

    /** Sanitizer profile. Defaults to `'strict'`. */
    SanitizeProfile?: HtmlEditorSanitizeProfile;

    /** `<br>` handling on the paste path. `SetHTML` always uses `'preserve'`. Defaults to `'normalize'`. */
    BrPolicy?: HtmlEditorBrPolicy;

    /**
     * Replace the built-in sanitize step wholesale. Receives the raw HTML, must return a
     * fragment. Use for hosts with their own audited sanitizer.
     */
    SanitizeToDOMFragment?: (html: string) => DocumentFragment;

    /** Additional/overriding rewriter entries for the clean pipeline, keyed by uppercase tag name. */
    Rewriters?: Readonly<Record<string, HtmlEditorRewriter>>;

    /** Tags the clean pipeline should unwrap to their children, in addition to the defaults. */
    Blacklist?: readonly string[];

    /**
     * Rewrite the HTML about to be placed on the clipboard by cut or copy. Receives the
     * serialized selection (with its inline/block context) and returns what to write.
     */
    WillCutCopy?: (html: string) => string;

    /**
     * Sink for exceptions thrown inside engine event handlers. Handler errors are caught
     * and routed here rather than escaping into the host's event loop; defaults to
     * `console.error`.
     */
    DidError?: (error: unknown) => void;
}

// ---------------------------------------------------------------------------
// Event payloads (classes per guides/UI_LAYERING_GUIDE.md §6)
// ---------------------------------------------------------------------------

/**
 * Emitted whenever the selection moves to a structurally different position.
 *
 * `Path` is a CSS-path string of the selection anchor (`'DIV>BLOCKQUOTE>B'`). Toolbars
 * string-match against it to derive pressed state, which is O(path length) rather than
 * a tree walk per button per selection change.
 */
export class HtmlEditorPathChangeEvent {
    constructor(public readonly Path: string) {}
}

/** Emitted after any operation that changes what `Undo`/`Redo` would do. */
export class HtmlEditorUndoStateChangeEvent {
    constructor(
        public readonly CanUndo: boolean,
        public readonly CanRedo: boolean,
    ) {}
}

/**
 * Emitted after sanitization but before the fragment is merged into the document.
 * Cancelable: setting `Cancel` to `true` aborts the paste. Mutating `Fragment` in place
 * is supported and is the intended extension point.
 */
export class HtmlEditorWillPasteEvent {
    constructor(
        public readonly Fragment: DocumentFragment,
        public Cancel: boolean = false,
    ) {}
}

/**
 * Emitted when the clipboard carries an image. The engine does not insert it — image
 * handling is a host decision (upload, reject, inline as data URI).
 */
export class HtmlEditorPasteImageEvent {
    constructor(public readonly File: File) {}
}

// ---------------------------------------------------------------------------
// Component event args (Before*/After* contract — see guides/UI_LAYERING_GUIDE.md)
// ---------------------------------------------------------------------------

/**
 * Base for the component's cancelable events. A listener sets `Cancel = true` to halt the
 * action; the matching `After*` event then does not fire.
 */
export class HtmlEditorCancelableEventArgs {
    public Cancel = false;
    public CancelReason?: string;
}

/**
 * Fired by `<mj-html-editor>` BEFORE pasted content is inserted, after sanitization.
 * `Fragment` may be mutated in place; set `Cancel` to drop the paste.
 */
export class BeforePasteEventArgs extends HtmlEditorCancelableEventArgs {
    constructor(public readonly Fragment: DocumentFragment) {
        super();
    }
}

/** Fired AFTER a paste was inserted. NOT fired when the Before event was canceled. */
export class AfterPasteEventArgs {
    constructor(public readonly Html: string) {}
}

/**
 * Emitted by the Angular component when the content changes.
 *
 * `IsUserChange` distinguishes a user edit from a programmatic `writeValue`, which is how
 * the ControlValueAccessor avoids echoing its own value back to the form.
 */
export class HtmlEditorContentChangeEvent {
    constructor(
        public readonly Html: string,
        public readonly IsUserChange: boolean,
    ) {}
}
