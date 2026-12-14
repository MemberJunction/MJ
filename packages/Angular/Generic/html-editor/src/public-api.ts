/*
 * Public API Surface of @memberjunction/ng-html-editor
 */

// Configuration, toolbar command vocabulary, and event payloads
export * from './lib/html-editor.types';

// The Angular component, its toolbar, and the link editor
export { HtmlEditorComponent } from './lib/html-editor.component';
export { HtmlEditorToolbarComponent } from './lib/toolbar/html-editor-toolbar.component';
export type { HtmlEditorToolbarRow } from './lib/toolbar/html-editor-toolbar.component';
export { HtmlEditorLinkEditorComponent } from './lib/toolbar/html-editor-link-editor.component';
export {
    DEFAULT_TOOLBAR_ITEMS,
    HTML_EDITOR_COMMAND_DESCRIPTORS,
    DescribeCommand,
    NormalizeHref,
} from './lib/toolbar/toolbar-config';
export type { HtmlEditorCommandDescriptor } from './lib/toolbar/toolbar-config';

// Document boundary — load and serialize
export { SetHTML, GetHTML } from './lib/engine/html';

// Clean pipeline entry points and the sanitize profiles behind them
export { CleanForLoad, CleanForPaste } from './lib/engine/clean/pipeline';
export type { CleanOptions } from './lib/engine/clean/pipeline';
export type { CleanSource, SanitizeOptions } from './lib/engine/clean/sanitize';

// Block model, exposed because BlockTag/BlockAttributes callers need the shape
export { DEFAULT_BLOCK_SPEC } from './lib/engine/node/block';
export type { DefaultBlockSpec } from './lib/engine/node/block';

// Fidelity test harness. Exported so downstream packages can assert the same contract
// against their own content; it has no runtime cost for consumers that don't import it.
export { DiffHtml, IsSemanticallyEqual, FormatDifferences } from './lib/engine/testing/semantic-diff';
export type {
    SemanticDiffOptions,
    SemanticDiffResult,
    SemanticDifference,
} from './lib/engine/testing/semantic-diff';

// The engine — one instance per contenteditable root
export { HtmlEditorEngine } from './lib/engine/editor';
export type {
    HtmlEditorEngineEventMap,
    HtmlEditorEngineEventName,
    HtmlEditorEngineEventHandler,
} from './lib/engine/events';

// Inline formats, for hosts that want to query or apply something beyond the toolbar set
export type { InlineFormat } from './lib/engine/format/inline';
export { INLINE_FORMAT_ALIASES } from './lib/engine/format/inline';

// Block transforms, for hosts composing their own block commands via ModifyBlocks
export type { BlockTransform, TagAttributeTable, ListTag, ListSelection } from './lib/engine/format/block';
export {
    IncreaseQuoteLevel,
    DecreaseQuoteLevel,
    MakeList,
    RemoveList,
    IncreaseListLevel,
    DecreaseListLevel,
    GetListSelection,
    SetBlockType,
} from './lib/engine/format/block';

// Clipboard plumbing, for hosts driving paste/drop themselves or supplying fakes in tests
export type { ClipboardHost, ClipboardDataLike, ClipboardEventLike } from './lib/engine/clipboard/clipboard';
export { FragmentToPlainText, PlainTextToHtml } from './lib/engine/clipboard/plain-text';
export { InsertTreeFragmentIntoRange } from './lib/engine/range/insert-fragment';
export { FindLinks, FindTrailingLink } from './lib/engine/format/links';
export type { LinkMatch } from './lib/engine/format/links';

// Undo snapshot shape, for hosts persisting or inspecting history
export type { UndoSnapshot, UndoStackOptions } from './lib/engine/undo';
export type { SerializedSelection } from './lib/engine/path';

// The remaining engine internals (node/, most of range/, keyboard/, clean/ stages) stay
// unexported: they are implementation detail, and per MJ convention this file never
// re-exports another package's symbols.
