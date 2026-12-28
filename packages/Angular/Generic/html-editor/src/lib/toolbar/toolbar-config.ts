/**
 * Thin Angular-layer facade delegating toolbar metadata & URI normalization
 * to `@memberjunction/html-editor-core` (L0).
 */

import {
    AriaKeyShortcuts as CoreAriaKeyShortcuts,
    DEFAULT_TOOLBAR_ITEMS as CORE_DEFAULT_TOOLBAR_ITEMS,
    DescribeCommand as CoreDescribeCommand,
    HTML_EDITOR_COMMAND_DESCRIPTORS as CORE_HTML_EDITOR_COMMAND_DESCRIPTORS,
    NormalizeHref as CoreNormalizeHref,
    type HtmlEditorCommandDescriptor as CoreHtmlEditorCommandDescriptor,
} from '@memberjunction/html-editor-core';

export type HtmlEditorCommandDescriptor = CoreHtmlEditorCommandDescriptor;
export const DEFAULT_TOOLBAR_ITEMS = CORE_DEFAULT_TOOLBAR_ITEMS;
export const HTML_EDITOR_COMMAND_DESCRIPTORS = CORE_HTML_EDITOR_COMMAND_DESCRIPTORS;

export function DescribeCommand(descriptor: HtmlEditorCommandDescriptor, isMac: boolean): string {
    return CoreDescribeCommand(descriptor, isMac);
}

export function AriaKeyShortcuts(descriptor: HtmlEditorCommandDescriptor, isMac: boolean): string | null {
    return CoreAriaKeyShortcuts(descriptor, isMac);
}

export function NormalizeHref(input: string): string {
    return CoreNormalizeHref(input);
}
