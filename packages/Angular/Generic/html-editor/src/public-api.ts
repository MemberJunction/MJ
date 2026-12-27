/*
 * Public API Surface of @memberjunction/ng-html-editor
 *
 * The DOM-native engine lives in `@memberjunction/html-editor-core` (L0) and
 * `@memberjunction/html-editor-core/dom` (L1); local facade bindings below preserve
 * backwards compatibility for existing Angular hosts.
 */

export * from './lib/html-editor.types';
export * from './lib/html-editor-core.facade';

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
