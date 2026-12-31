/**
 * @fileoverview Backward-compatible stubs for the Chat App Navigation chip parser.
 *
 * The implementation moved to `@memberjunction/global` (`inAppLinks/AppNavTokens`) so every
 * surface — Chat, form fields, Tasks, Comments, MobileApp, server — shares ONE in-app link token
 * parser. Import from `@memberjunction/global` directly in new code; the types and `MAX_APP_NAV_*`
 * limits below are deprecated aliases of the global ones.
 *
 * @module @memberjunction/ai-core-plus
 */

import {
    BuildBraceScanIndex as globalBuildBraceScanIndex,
    FindMatchingClosingBrace as globalFindMatchingClosingBrace,
    FormatAppNavAgentContext as globalFormatAppNavAgentContext,
    NormalizeAppNavPayload as globalNormalizeAppNavPayload,
    ParseAppNavQueryString as globalParseAppNavQueryString,
    QuoteUnquotedJsonObjectKeys as globalQuoteUnquotedJsonObjectKeys,
    ReplaceWikiAppNavTokensForAgentContext as globalReplaceWikiAppNavTokensForAgentContext,
    ReplaceWikiAppNavTokensWithPlainText as globalReplaceWikiAppNavTokensWithPlainText,
    SanitizeAppNavParams as globalSanitizeAppNavParams,
    ScanWikiAppNavTokens as globalScanWikiAppNavTokens,
    MAX_APP_NAV_IDENTIFIER_LENGTH as globalMaxAppNavIdentifierLength,
    MAX_APP_NAV_LABEL_LENGTH as globalMaxAppNavLabelLength,
    MAX_APP_NAV_PARAM_KEY_LENGTH as globalMaxAppNavParamKeyLength,
    MAX_APP_NAV_PARAM_VALUE_LENGTH as globalMaxAppNavParamValueLength,
    MAX_APP_NAV_PARAMS as globalMaxAppNavParams,
    type AppNavChipPayload as GlobalAppNavChipPayload,
    type BraceScanIndex as GlobalBraceScanIndex,
    type RawWikiAppNavMatch as GlobalRawWikiAppNavMatch,
    type TextRange,
} from '@memberjunction/global';

// Deprecated aliases kept so existing `@memberjunction/ai-core-plus` imports keep compiling
// within this major version (publish-then-no-breaking-changes). Same values / shapes as global.

/** @deprecated Use `AppNavChipPayload` from `@memberjunction/global`. */
export type AppNavChipPayload = GlobalAppNavChipPayload;
/** @deprecated Use `RawWikiAppNavMatch` from `@memberjunction/global`. */
export type RawWikiAppNavMatch = GlobalRawWikiAppNavMatch;
/** @deprecated Use `BraceScanIndex` from `@memberjunction/global`. */
export type BraceScanIndex = GlobalBraceScanIndex;
/** @deprecated Use `MAX_APP_NAV_PARAMS` from `@memberjunction/global`. */
export const MAX_APP_NAV_PARAMS = globalMaxAppNavParams;
/** @deprecated Use `MAX_APP_NAV_PARAM_KEY_LENGTH` from `@memberjunction/global`. */
export const MAX_APP_NAV_PARAM_KEY_LENGTH = globalMaxAppNavParamKeyLength;
/** @deprecated Use `MAX_APP_NAV_PARAM_VALUE_LENGTH` from `@memberjunction/global`. */
export const MAX_APP_NAV_PARAM_VALUE_LENGTH = globalMaxAppNavParamValueLength;
/** @deprecated Use `MAX_APP_NAV_IDENTIFIER_LENGTH` from `@memberjunction/global`. */
export const MAX_APP_NAV_IDENTIFIER_LENGTH = globalMaxAppNavIdentifierLength;
/** @deprecated Use `MAX_APP_NAV_LABEL_LENGTH` from `@memberjunction/global`. */
export const MAX_APP_NAV_LABEL_LENGTH = globalMaxAppNavLabelLength;

/** @deprecated Use `SanitizeAppNavParams` from `@memberjunction/global`. */
export function SanitizeAppNavParams(raw: unknown): Record<string, string> | undefined {
    return globalSanitizeAppNavParams(raw);
}

/** @deprecated Use `ParseAppNavQueryString` from `@memberjunction/global`. */
export function ParseAppNavQueryString(rawParams: string): Record<string, string> | undefined {
    return globalParseAppNavQueryString(rawParams);
}

/** @deprecated Use `NormalizeAppNavPayload` from `@memberjunction/global`. */
export function NormalizeAppNavPayload(raw: Record<string, unknown>): AppNavChipPayload | null {
    return globalNormalizeAppNavPayload(raw);
}

/** @deprecated Use `QuoteUnquotedJsonObjectKeys` from `@memberjunction/global`. */
export function QuoteUnquotedJsonObjectKeys(jsonText: string): string {
    return globalQuoteUnquotedJsonObjectKeys(jsonText);
}

/** @deprecated Use `ScanWikiAppNavTokens` from `@memberjunction/global`. */
export function ScanWikiAppNavTokens(text: string, precomputedCodeRanges?: readonly TextRange[]): RawWikiAppNavMatch[] {
    return globalScanWikiAppNavTokens(text, precomputedCodeRanges);
}

/** @deprecated Use `BuildBraceScanIndex` from `@memberjunction/global`. */
export function BuildBraceScanIndex(text: string): BraceScanIndex {
    return globalBuildBraceScanIndex(text);
}

/** @deprecated Use `FindMatchingClosingBrace` from `@memberjunction/global`. */
export function FindMatchingClosingBrace(text: string, openBraceIndex: number, scanIndex?: BraceScanIndex): number {
    return globalFindMatchingClosingBrace(text, openBraceIndex, scanIndex);
}

/** @deprecated Use `FormatAppNavAgentContext` from `@memberjunction/global`. */
export function FormatAppNavAgentContext(payload: AppNavChipPayload): string {
    return globalFormatAppNavAgentContext(payload);
}

/** @deprecated Use `ReplaceWikiAppNavTokensWithPlainText` from `@memberjunction/global`. */
export function ReplaceWikiAppNavTokensWithPlainText(text: string): string {
    return globalReplaceWikiAppNavTokensWithPlainText(text);
}

/** @deprecated Use `ReplaceWikiAppNavTokensForAgentContext` from `@memberjunction/global`. */
export function ReplaceWikiAppNavTokensForAgentContext(text: string): string {
    return globalReplaceWikiAppNavTokensForAgentContext(text);
}
