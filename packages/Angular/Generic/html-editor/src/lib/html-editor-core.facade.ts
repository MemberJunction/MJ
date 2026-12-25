/**
 * Thin compatibility facade delegating the DOM-native HTML editing engine
 * to `@memberjunction/html-editor-core` and `@memberjunction/html-editor-core/dom`.
 */

import {
    FindLinks as CoreFindLinks,
    FindTrailingLink as CoreFindTrailingLink,
    type LinkMatch as CoreLinkMatch,
} from '@memberjunction/html-editor-core';
import {
    CleanForLoad as CoreCleanForLoad,
    CleanForPaste as CoreCleanForPaste,
    DEFAULT_BLOCK_SPEC as CORE_DEFAULT_BLOCK_SPEC,
    DecreaseListLevel as CoreDecreaseListLevel,
    DecreaseQuoteLevel as CoreDecreaseQuoteLevel,
    DiffHtml as CoreDiffHtml,
    FormatDifferences as CoreFormatDifferences,
    FragmentToPlainText as CoreFragmentToPlainText,
    GetHTML as CoreGetHTML,
    GetListSelection as CoreGetListSelection,
    HtmlEditorEngine as CoreHtmlEditorEngine,
    INLINE_FORMAT_ALIASES as CORE_INLINE_FORMAT_ALIASES,
    IncreaseListLevel as CoreIncreaseListLevel,
    IncreaseQuoteLevel as CoreIncreaseQuoteLevel,
    InsertTreeFragmentIntoRange as CoreInsertTreeFragmentIntoRange,
    IsSemanticallyEqual as CoreIsSemanticallyEqual,
    MakeList as CoreMakeList,
    PlainTextToHtml as CorePlainTextToHtml,
    RemoveList as CoreRemoveList,
    SetBlockType as CoreSetBlockType,
    SetHTML as CoreSetHTML,
    type BlockTransform as CoreBlockTransform,
    type CleanOptions as CoreCleanOptions,
    type CleanSource as CoreCleanSource,
    type ClipboardDataLike as CoreClipboardDataLike,
    type ClipboardEventLike as CoreClipboardEventLike,
    type ClipboardHost as CoreClipboardHost,
    type DefaultBlockSpec as CoreDefaultBlockSpec,
    type HtmlEditorEngineEventHandler as CoreHtmlEditorEngineEventHandler,
    type HtmlEditorEngineEventMap as CoreHtmlEditorEngineEventMap,
    type HtmlEditorEngineEventName as CoreHtmlEditorEngineEventName,
    type InlineFormat as CoreInlineFormat,
    type ListSelection as CoreListSelection,
    type ListTag as CoreListTag,
    type SanitizeOptions as CoreSanitizeOptions,
    type SemanticDiffOptions as CoreSemanticDiffOptions,
    type SemanticDiffResult as CoreSemanticDiffResult,
    type SemanticDifference as CoreSemanticDifference,
    type SerializedSelection as CoreSerializedSelection,
    type TagAttributeTable as CoreTagAttributeTable,
    type UndoSnapshot as CoreUndoSnapshot,
    type UndoStackOptions as CoreUndoStackOptions,
} from '@memberjunction/html-editor-core/dom';

export const SetHTML = CoreSetHTML;
export const GetHTML = CoreGetHTML;
export const CleanForLoad = CoreCleanForLoad;
export const CleanForPaste = CoreCleanForPaste;
export type CleanOptions = CoreCleanOptions;
export type CleanSource = CoreCleanSource;
export type SanitizeOptions = CoreSanitizeOptions;
export const DEFAULT_BLOCK_SPEC = CORE_DEFAULT_BLOCK_SPEC;
export type DefaultBlockSpec = CoreDefaultBlockSpec;
export const DiffHtml = CoreDiffHtml;
export const IsSemanticallyEqual = CoreIsSemanticallyEqual;
export const FormatDifferences = CoreFormatDifferences;
export type SemanticDiffOptions = CoreSemanticDiffOptions;
export type SemanticDiffResult = CoreSemanticDiffResult;
export type SemanticDifference = CoreSemanticDifference;
export const HtmlEditorEngine = CoreHtmlEditorEngine;
export type HtmlEditorEngine = CoreHtmlEditorEngine;
export type HtmlEditorEngineEventMap = CoreHtmlEditorEngineEventMap;
export type HtmlEditorEngineEventName = CoreHtmlEditorEngineEventName;
export type HtmlEditorEngineEventHandler<K extends HtmlEditorEngineEventName> = CoreHtmlEditorEngineEventHandler<K>;
export type InlineFormat = CoreInlineFormat;
export const INLINE_FORMAT_ALIASES = CORE_INLINE_FORMAT_ALIASES;
export type BlockTransform = CoreBlockTransform;
export type TagAttributeTable = CoreTagAttributeTable;
export type ListTag = CoreListTag;
export type ListSelection = CoreListSelection;
export const IncreaseQuoteLevel = CoreIncreaseQuoteLevel;
export const DecreaseQuoteLevel = CoreDecreaseQuoteLevel;
export const MakeList = CoreMakeList;
export const RemoveList = CoreRemoveList;
export const IncreaseListLevel = CoreIncreaseListLevel;
export const DecreaseListLevel = CoreDecreaseListLevel;
export const GetListSelection = CoreGetListSelection;
export const SetBlockType = CoreSetBlockType;
export type ClipboardHost = CoreClipboardHost;
export type ClipboardDataLike = CoreClipboardDataLike;
export type ClipboardEventLike = CoreClipboardEventLike;
export const FragmentToPlainText = CoreFragmentToPlainText;
export const PlainTextToHtml = CorePlainTextToHtml;
export const InsertTreeFragmentIntoRange = CoreInsertTreeFragmentIntoRange;
export const FindLinks = CoreFindLinks;
export const FindTrailingLink = CoreFindTrailingLink;
export type LinkMatch = CoreLinkMatch;
export type UndoSnapshot = CoreUndoSnapshot;
export type UndoStackOptions = CoreUndoStackOptions;
export type SerializedSelection = CoreSerializedSelection;
