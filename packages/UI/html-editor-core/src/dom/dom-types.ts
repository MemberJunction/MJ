/**
 * L1 DOM-typed extensions of `@memberjunction/html-editor-core` configuration and event classes.
 */

import {
    HtmlEditorCancelableEventArgs,
    type HtmlEditorConfigCore,
} from '../types.js';

// Re-export core types locally within the same package so internal engine modules can import from one place.
export {
    AfterPasteEventArgs,
    HtmlEditorCancelableEventArgs,
    HtmlEditorContentChangeEvent,
    HtmlEditorPathChangeEvent,
    HtmlEditorUndoStateChangeEvent,
    type HtmlEditorBrPolicy,
    type HtmlEditorCommand,
    type HtmlEditorCommandDescriptor,
    type HtmlEditorConfigCore,
    type HtmlEditorSanitizeProfile,
    type HtmlEditorToolbarButtonState,
    type HtmlEditorToolbarItem,
    type HtmlEditorToolbarRowModel,
} from '../types.js';

/** Clean-pipeline DOM element rewriter callback. */
export type HtmlEditorRewriter = (element: Element) => Node | null;

/** Full DOM-capable HTML editor engine configuration. */
export interface HtmlEditorConfig extends HtmlEditorConfigCore {
    SanitizeToDOMFragment?: (html: string) => DocumentFragment;
    Rewriters?: Readonly<Record<string, HtmlEditorRewriter>>;
}

/** Cancelable paste notification emitted by the engine before insertion. */
export class HtmlEditorWillPasteEvent {
    constructor(
        public readonly Fragment: DocumentFragment,
        public Cancel: boolean = false,
    ) {}
}

/** Emitted when the clipboard carries an image file. */
export class HtmlEditorPasteImageEvent {
    constructor(public readonly File: File) {}
}

/** Cancelable BEFORE paste event fired by editor controllers/components. */
export class BeforePasteEventArgs extends HtmlEditorCancelableEventArgs {
    constructor(public readonly Fragment: DocumentFragment) {
        super();
    }
}
