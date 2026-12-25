/**
 * Thin `BaseSingleton` facade delegating lossless `.pptx` surgical patching & comment sync
 * to `@memberjunction/artifacts-core` (L0) with zero duplicated implementation logic.
 */

import { BaseSingleton } from '@memberjunction/global';
import {
    PptxPatchAdapter as CorePptxPatchAdapter,
    type OfficeAnchoredCommentItem,
    type OfficeFidelityReport,
    type PptxPatchOptions as CorePptxPatchOptions,
    type SlideDeckSpec,
} from '@memberjunction/artifacts-core';

export type PptxPatchOptions = CorePptxPatchOptions;

export class PptxPatchAdapter extends BaseSingleton<PptxPatchAdapter> {
    private readonly core = new CorePptxPatchAdapter();

    public constructor() {
        super();
    }

    public static get Instance(): PptxPatchAdapter {
        return PptxPatchAdapter.getInstance<PptxPatchAdapter>();
    }

    public ParsePptxComments(pptxBytes: Uint8Array | ArrayBuffer): OfficeAnchoredCommentItem[] {
        return this.core.ParsePptxComments(pptxBytes);
    }

    public PatchPptxBytes(
        originalPptxBytes: Uint8Array | ArrayBuffer,
        updatedDeck: SlideDeckSpec,
        options?: PptxPatchOptions,
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        return this.core.PatchPptxBytes(originalPptxBytes, updatedDeck, options);
    }
}
