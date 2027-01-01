/**
 * @fileoverview Backward-compatible stubs for the markdown code-range and wiki-citation scanner.
 *
 * The implementation moved to `@memberjunction/global` (`inAppLinks/MarkdownCodeAndWikiTokens`)
 * so every surface — Chat, form fields, Tasks, Comments, MobileApp, server — shares ONE in-app
 * link token parser. Import from `@memberjunction/global` directly in new code.
 *
 * @module @memberjunction/ai-core-plus
 */

import {
    FindMarkdownCodeRanges as globalFindMarkdownCodeRanges,
    IsIndexInCodeRange as globalIsIndexInCodeRange,
    ParseWikiCitationKeys as globalParseWikiCitationKeys,
    ReplaceWikiCitationsWithPlainText as globalReplaceWikiCitationsWithPlainText,
    ScanWikiCitationTokens as globalScanWikiCitationTokens,
    type RawWikiCitationMatch as GlobalRawWikiCitationMatch,
    type TextRange as GlobalTextRange,
} from '@memberjunction/global';

// Deprecated aliases kept so existing `@memberjunction/ai-core-plus` imports keep compiling
// within this major version. Same shapes as the global types.

/** @deprecated Use `TextRange` from `@memberjunction/global`. */
export type TextRange = GlobalTextRange;
/** @deprecated Use `RawWikiCitationMatch` from `@memberjunction/global`. */
export type RawWikiCitationMatch = GlobalRawWikiCitationMatch;

/** @deprecated Use `FindMarkdownCodeRanges` from `@memberjunction/global`. */
export function FindMarkdownCodeRanges(text: string): TextRange[] {
    return globalFindMarkdownCodeRanges(text);
}

/** @deprecated Use `IsIndexInCodeRange` from `@memberjunction/global`. */
export function IsIndexInCodeRange(pos: number, codeRanges: readonly TextRange[]): boolean {
    return globalIsIndexInCodeRange(pos, codeRanges);
}

/** @deprecated Use `ParseWikiCitationKeys` from `@memberjunction/global`. */
export function ParseWikiCitationKeys(recordId: string): Record<string, string | number> {
    return globalParseWikiCitationKeys(recordId);
}

/** @deprecated Use `ScanWikiCitationTokens` from `@memberjunction/global`. */
export function ScanWikiCitationTokens(text: string, precomputedCodeRanges?: readonly TextRange[]): RawWikiCitationMatch[] {
    return globalScanWikiCitationTokens(text, precomputedCodeRanges);
}

/** @deprecated Use `ReplaceWikiCitationsWithPlainText` from `@memberjunction/global`. */
export function ReplaceWikiCitationsWithPlainText(text: string): string {
    return globalReplaceWikiCitationsWithPlainText(text);
}
