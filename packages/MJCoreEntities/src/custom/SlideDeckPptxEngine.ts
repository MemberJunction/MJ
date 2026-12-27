/**
 * Thin `@memberjunction/core-entities` facade delegating headless `.pptx` export/import
 * to `@memberjunction/artifacts-core` (L0) with zero duplicated implementation logic.
 */

import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import {
    ExportDeckToPptxBytesInternal as CoreExportDeckToPptxBytesInternal,
    HasValidPngDataUriInternal as CoreHasValidPngDataUriInternal,
    ImportDeckFromPptxBytesInternal as CoreImportDeckFromPptxBytesInternal,
    type SlideDeckPptxExportOptions as CoreSlideDeckPptxExportOptions,
    type SlideDeckSpec,
} from '@memberjunction/artifacts-core';

export type SlideDeckPptxExportOptions = Omit<
    CoreSlideDeckPptxExportOptions,
    'ContextUser' | 'Provider'
> & {
    ContextUser?: UserInfo | null;
    Provider?: IMetadataProvider | null;
};
export const HasValidPngDataUriInternal = CoreHasValidPngDataUriInternal;
export const ImportDeckFromPptxBytesInternal = CoreImportDeckFromPptxBytesInternal;

/**
 * Headlessly exports a {@link SlideDeckSpec} to `.pptx` bytes with narrowed MemberJunction
 * `UserInfo` and `IMetadataProvider` option types.
 */
export function ExportDeckToPptxBytesInternal(
    deck: SlideDeckSpec,
    options?: SlideDeckPptxExportOptions,
): Uint8Array {
    return CoreExportDeckToPptxBytesInternal(deck, options);
}
