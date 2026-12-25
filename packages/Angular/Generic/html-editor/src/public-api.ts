/*
 * Public API Surface of @memberjunction/ng-html-editor
 *
 * The DOM-native engine and single-source-of-truth L1 controller (`MJHtmlEditorController`)
 * live in `@memberjunction/html-editor-core` (L0) and `@memberjunction/html-editor-core/dom` (L1);
 * local facade bindings below preserve backwards compatibility for existing Angular hosts.
 */

export * from './lib/html-editor.types';
export * from './lib/html-editor-core.facade';

// The thin L1A Angular host component over MJHtmlEditorController
export { HtmlEditorComponent } from './lib/html-editor.component';
export {
    DEFAULT_TOOLBAR_ITEMS,
    HTML_EDITOR_COMMAND_DESCRIPTORS,
    DescribeCommand,
    NormalizeHref,
} from './lib/toolbar/toolbar-config';
export type { HtmlEditorCommandDescriptor } from './lib/toolbar/toolbar-config';
