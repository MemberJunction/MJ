/**
 * Thin `BaseSingleton` facade delegating OpenDocument (`.odt`, `.ods`, `.odp`) round-trip
 * import/patch/export to `@memberjunction/artifacts-core` (L0) with zero duplicated logic.
 */

import { BaseSingleton } from '@memberjunction/global';
import {
    OdfOpenDocumentAdapter as CoreOdfOpenDocumentAdapter,
    type OdpImportResult as CoreOdpImportResult,
    type OdsImportResult as CoreOdsImportResult,
    type OdtImportResult,
    type OdtWriteOptions,
    type OfficeFidelityReport,
    type SlideDeckSpec,
    type WorkbookSpec,
} from '@memberjunction/artifacts-core';

export type OdsImportResult = CoreOdsImportResult;
export type OdpImportResult = CoreOdpImportResult;

export class OdfOpenDocumentAdapter extends BaseSingleton<OdfOpenDocumentAdapter> {
    private readonly core = new CoreOdfOpenDocumentAdapter();

    public constructor() {
        super();
    }

    public static get Instance(): OdfOpenDocumentAdapter {
        return OdfOpenDocumentAdapter.getInstance<OdfOpenDocumentAdapter>();
    }

    public ImportFromOdtBytes(
        bytes: Uint8Array | ArrayBuffer,
        options?: { FileName?: string },
    ): OdtImportResult {
        return this.core.ImportFromOdtBytes(bytes, options);
    }

    public ExportToOdtBytes(
        markdown: string,
        options?: OdtWriteOptions,
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        return this.core.ExportToOdtBytes(markdown, options);
    }

    public PatchOdtBytes(
        originalBytes: Uint8Array | ArrayBuffer,
        updatedMarkdown: string,
        options?: OdtWriteOptions,
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        return this.core.PatchOdtBytes(originalBytes, updatedMarkdown, options);
    }

    public ImportFromOdsBytes(
        bytes: Uint8Array | ArrayBuffer,
        options?: { FileName?: string },
    ): OdsImportResult {
        return this.core.ImportFromOdsBytes(bytes, options);
    }

    public ExportToOdsBytes(
        workbook: WorkbookSpec,
        options?: OdtWriteOptions,
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        return this.core.ExportToOdsBytes(workbook, options);
    }

    public PatchOdsBytes(
        originalBytes: Uint8Array | ArrayBuffer,
        workbook: WorkbookSpec,
        options?: OdtWriteOptions,
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        return this.core.PatchOdsBytes(originalBytes, workbook, options);
    }

    public ImportFromOdpBytes(
        bytes: Uint8Array | ArrayBuffer,
        options?: { FileName?: string },
    ): OdpImportResult {
        return this.core.ImportFromOdpBytes(bytes, options);
    }

    public ExportToOdpBytes(
        deck: SlideDeckSpec,
        options?: OdtWriteOptions,
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        return this.core.ExportToOdpBytes(deck, options);
    }

    public PatchOdpBytes(
        originalBytes: Uint8Array | ArrayBuffer,
        deck: SlideDeckSpec,
        options?: OdtWriteOptions,
    ): { Bytes: Uint8Array; Report: OfficeFidelityReport } {
        return this.core.PatchOdpBytes(originalBytes, deck, options);
    }

    public ConvertOpenFormulaToExcel(formula: string): string {
        return this.core.ConvertOpenFormulaToExcel(formula);
    }

    public ConvertExcelToOpenFormula(formula: string): string {
        return this.core.ConvertExcelToOpenFormula(formula);
    }
}
