/**
 * Thin `BaseSingleton` facade delegating headless `.docx` OpenXML round-trip import/patch/export
 * to `@memberjunction/artifacts-core` (L0) with zero duplicated implementation logic.
 */

import { BaseSingleton } from '@memberjunction/global';
import {
    DocxOpenXmlAdapter as CoreDocxOpenXmlAdapter,
    MJ_DOCX_CUSTOM_PROP_BLOCKS as CORE_MJ_DOCX_CUSTOM_PROP_BLOCKS,
    MJ_DOCX_CUSTOM_PROP_DESIGN as CORE_MJ_DOCX_CUSTOM_PROP_DESIGN,
    type DocxImportResult,
    type DocxWriteOptions,
    type OfficeFidelityReport,
} from '@memberjunction/artifacts-core';

export const MJ_DOCX_CUSTOM_PROP_BLOCKS = CORE_MJ_DOCX_CUSTOM_PROP_BLOCKS;
export const MJ_DOCX_CUSTOM_PROP_DESIGN = CORE_MJ_DOCX_CUSTOM_PROP_DESIGN;

export class DocxOpenXmlAdapter extends BaseSingleton<DocxOpenXmlAdapter> {
    private readonly core = new CoreDocxOpenXmlAdapter();

    public constructor() {
        super();
    }

    public static get Instance(): DocxOpenXmlAdapter {
        return DocxOpenXmlAdapter.getInstance<DocxOpenXmlAdapter>();
    }

    public ImportFromDocxBytes(
        bytes: Uint8Array | ArrayBuffer,
        options?: { FileName?: string },
    ): DocxImportResult {
        return this.core.ImportFromDocxBytes(bytes, options);
    }

    public PatchDocxBytes(
        originalDocxBytes: Uint8Array | ArrayBuffer,
        updatedMarkdown: string,
        options?: DocxWriteOptions,
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        return this.core.PatchDocxBytes(originalDocxBytes, updatedMarkdown, options);
    }

    public ExportToDocxBytes(
        markdown: string,
        options?: DocxWriteOptions,
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        return this.core.ExportToDocxBytes(markdown, options);
    }
}
