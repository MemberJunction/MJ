/**
 * @fileoverview Backward-compatible stubs for the Chat App Navigation chip parser.
 *
 * The implementation moved to `@memberjunction/global` (`inAppLinks/AppNavTokens`) so every
 * surface — Chat, form fields, Tasks, Comments, MobileApp, server — shares ONE in-app link token
 * parser. Import from `@memberjunction/global` directly in new code (types such as
 * `AppNavChipPayload`, `RawWikiAppNavMatch`, `BraceScanIndex` and the `MAX_APP_NAV_*` limits live
 * there too).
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
    type AppNavChipPayload,
    type BraceScanIndex,
    type RawWikiAppNavMatch,
    type TextRange,
} from '@memberjunction/global';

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
