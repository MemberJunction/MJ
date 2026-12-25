/**
 * Pure L0 public contract for the HTML editor: sanitizer profiles, toolbar commands,
 * non-DOM configuration fields, and framework-free event payload classes.
 */

export type HtmlEditorSanitizeProfile = 'email' | 'strict';

export type HtmlEditorBrPolicy = 'preserve' | 'normalize';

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

export type HtmlEditorToolbarItem = HtmlEditorCommand | 'separator';

/** Non-DOM subset of editor configuration usable in pure L0 contexts. */
export interface HtmlEditorConfigCore {
    BlockTag?: string;
    BlockAttributes?: Readonly<Record<string, string>>;
    TagAttributes?: Readonly<Record<string, Readonly<Record<string, string>>>>;
    UndoLimit?: number;
    UndoSizeThreshold?: number;
    AddLinks?: boolean;
    SanitizeProfile?: HtmlEditorSanitizeProfile;
    BrPolicy?: HtmlEditorBrPolicy;
    Blacklist?: readonly string[];
    WillCutCopy?: (html: string) => string;
    DidError?: (error: unknown) => void;
}

/** Emitted whenever the selection moves to a structurally different position. */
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

/** Base for cancelable editor events. Set `Cancel = true` synchronously to veto. */
export class HtmlEditorCancelableEventArgs {
    public Cancel = false;
    public CancelReason?: string;
}

/** Fired AFTER a paste was inserted. NOT fired when the Before event was canceled. */
export class AfterPasteEventArgs {
    constructor(public readonly Html: string) {}
}

/** Emitted when editor content changes (`IsUserChange: false` for programmatic writes). */
export class HtmlEditorContentChangeEvent {
    constructor(
        public readonly Html: string,
        public readonly IsUserChange: boolean,
    ) {}
}

/** Pure L0 snapshot of toolbar button pressed/disabled states. */
export interface HtmlEditorToolbarButtonState {
    Command: HtmlEditorCommand;
    Active: boolean;
    Disabled: boolean;
    AriaPressed: 'true' | 'false' | null;
}

/** One entry in a resolved toolbar row model. */
export type HtmlEditorToolbarRowModel =
    | { Kind: 'separator' }
    | {
        Kind: 'command';
        Descriptor: HtmlEditorCommandDescriptor;
        Title: string;
        KeyShortcuts: string | null;
    };

/** Declarative metadata for a single formatting toolbar command. */
export interface HtmlEditorCommandDescriptor {
    Command: HtmlEditorCommand;
    Label: string;
    Icon: string;
    Badge?: string;
    Shortcut?: string;
    IsToggle: boolean;
}
