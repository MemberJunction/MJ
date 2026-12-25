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
} from '@memberjunction/artifacts-core';

export type SlideDeckPptxExportOptions = Omit<
    CoreSlideDeckPptxExportOptions,
    'ContextUser' | 'Provider'
> & {
    ContextUser?: UserInfo | null;
    Provider?: IMetadataProvider | null;
};
export const HasValidPngDataUriInternal = CoreHasValidPngDataUriInternal;
export const ExportDeckToPptxBytesInternal = CoreExportDeckToPptxBytesInternal;
export const ImportDeckFromPptxBytesInternal = CoreImportDeckFromPptxBytesInternal;
