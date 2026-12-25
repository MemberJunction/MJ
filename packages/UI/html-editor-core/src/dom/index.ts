/**
 * L1 Vanilla DOM entry point for `@memberjunction/html-editor-core/dom`.
 * Ships the full DOM-native WYSIWYG engine (`HtmlEditorEngine`, sanitization, paste cleaning,
 * and semantic HTML diff).
 */

export * from './dom-types.js';

// Document boundary — load and serialize
export { SetHTML, GetHTML } from './engine/html.js';

// Clean pipeline entry points and the sanitize profiles behind them
export { CleanForLoad, CleanForPaste } from './engine/clean/pipeline.js';
export type { CleanOptions } from './engine/clean/pipeline.js';
export type { CleanSource, SanitizeOptions } from './engine/clean/sanitize.js';

// Block model
export { DEFAULT_BLOCK_SPEC } from './engine/node/block.js';
export type { DefaultBlockSpec } from './engine/node/block.js';

// Fidelity test harness
export { DiffHtml, IsSemanticallyEqual, FormatDifferences } from './engine/testing/semantic-diff.js';
export type {
    SemanticDiffOptions,
    SemanticDiffResult,
    SemanticDifference,
} from './engine/testing/semantic-diff.js';

// The engine — one instance per contenteditable root
export { HtmlEditorEngine } from './engine/editor.js';
export type {
    HtmlEditorEngineEventMap,
    HtmlEditorEngineEventName,
    HtmlEditorEngineEventHandler,
} from './engine/events.js';

// Inline formats
export type { InlineFormat } from './engine/format/inline.js';
export { INLINE_FORMAT_ALIASES } from './engine/format/inline.js';

// Block transforms
export type { BlockTransform, TagAttributeTable, ListTag, ListSelection } from './engine/format/block.js';
export {
    IncreaseQuoteLevel,
    DecreaseQuoteLevel,
    MakeList,
    RemoveList,
    IncreaseListLevel,
    DecreaseListLevel,
    GetListSelection,
    SetBlockType,
} from './engine/format/block.js';

// Clipboard plumbing
export type { ClipboardHost, ClipboardDataLike, ClipboardEventLike } from './engine/clipboard/clipboard.js';
export { FragmentToPlainText, PlainTextToHtml } from './engine/clipboard/plain-text.js';
export { InsertTreeFragmentIntoRange } from './engine/range/insert-fragment.js';
export { DetectMacPlatform } from './engine/keyboard/keys.js';

// Undo & selection snapshot shapes
export type { UndoSnapshot, UndoStackOptions } from './engine/undo.js';
export type { SerializedSelection } from './engine/path.js';

// Single-Source-of-Truth L1 DOM Controller, Toolbar, and Inline Link Editor
export {
    MJHtmlEditorController,
    DEFAULT_MAX_IMAGE_DATA_URI_CHARS,
} from './html-editor.controller.js';
export type {
    MJHtmlEditorControllerOptions,
    HtmlEditorImagePasteMode,
} from './html-editor.controller.js';
export { HtmlEditorToolbarView } from './toolbar-view.js';
export type {
    HtmlEditorToolbarRow,
    HtmlEditorToolbarViewOptions,
} from './toolbar-view.js';
export { HtmlEditorLinkEditorPopover } from './link-editor-popover.js';
export type { HtmlEditorLinkEditorOptions } from './link-editor-popover.js';
