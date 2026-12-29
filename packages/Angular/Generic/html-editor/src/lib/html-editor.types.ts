/**
 * Thin Angular-layer facade over `@memberjunction/html-editor-core` types & event classes,
 * preserving `@memberjunction/ng-html-editor`'s public TypeScript surface with zero breaking changes.
 */

import {
    AfterPasteEventArgs as CoreAfterPasteEventArgs,
    HtmlEditorCancelableEventArgs as CoreHtmlEditorCancelableEventArgs,
    HtmlEditorContentChangeEvent as CoreHtmlEditorContentChangeEvent,
    HtmlEditorPathChangeEvent as CoreHtmlEditorPathChangeEvent,
    HtmlEditorUndoStateChangeEvent as CoreHtmlEditorUndoStateChangeEvent,
    type HtmlEditorBrPolicy as CoreHtmlEditorBrPolicy,
    type HtmlEditorCommand as CoreHtmlEditorCommand,
    type HtmlEditorSanitizeProfile as CoreHtmlEditorSanitizeProfile,
    type HtmlEditorToolbarItem as CoreHtmlEditorToolbarItem,
} from '@memberjunction/html-editor-core';
import {
    BeforePasteEventArgs as CoreBeforePasteEventArgs,
    HtmlEditorPasteImageEvent as CoreHtmlEditorPasteImageEvent,
    HtmlEditorWillPasteEvent as CoreHtmlEditorWillPasteEvent,
    type HtmlEditorConfig as CoreHtmlEditorConfig,
    type HtmlEditorRewriter as CoreHtmlEditorRewriter,
} from '@memberjunction/html-editor-core/dom';

export type HtmlEditorSanitizeProfile = CoreHtmlEditorSanitizeProfile;
export type HtmlEditorBrPolicy = CoreHtmlEditorBrPolicy;
export type HtmlEditorCommand = CoreHtmlEditorCommand;
export type HtmlEditorToolbarItem = CoreHtmlEditorToolbarItem;
export type HtmlEditorRewriter = CoreHtmlEditorRewriter;
export type HtmlEditorConfig = CoreHtmlEditorConfig;

export const HtmlEditorPathChangeEvent = CoreHtmlEditorPathChangeEvent;
export type HtmlEditorPathChangeEvent = CoreHtmlEditorPathChangeEvent;
export const HtmlEditorUndoStateChangeEvent = CoreHtmlEditorUndoStateChangeEvent;
export type HtmlEditorUndoStateChangeEvent = CoreHtmlEditorUndoStateChangeEvent;
export const HtmlEditorWillPasteEvent = CoreHtmlEditorWillPasteEvent;
export type HtmlEditorWillPasteEvent = CoreHtmlEditorWillPasteEvent;
export const HtmlEditorPasteImageEvent = CoreHtmlEditorPasteImageEvent;
export type HtmlEditorPasteImageEvent = CoreHtmlEditorPasteImageEvent;
export const HtmlEditorCancelableEventArgs = CoreHtmlEditorCancelableEventArgs;
export type HtmlEditorCancelableEventArgs = CoreHtmlEditorCancelableEventArgs;
export const BeforePasteEventArgs = CoreBeforePasteEventArgs;
export type BeforePasteEventArgs = CoreBeforePasteEventArgs;
export const AfterPasteEventArgs = CoreAfterPasteEventArgs;
export type AfterPasteEventArgs = CoreAfterPasteEventArgs;
export const HtmlEditorContentChangeEvent = CoreHtmlEditorContentChangeEvent;
export type HtmlEditorContentChangeEvent = CoreHtmlEditorContentChangeEvent;
