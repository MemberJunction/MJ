/** Fidelity diagnostic notice returned by document export. */
export interface ArtifactExportFidelityWarning {
    Severity: 'info' | 'warning';
    Code: string;
    Count: number;
    Message: string;
}

/** Fidelity and lossless pass-through summary for an exported artifact. */
export interface ArtifactExportFidelityReport {
    Format: 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp' | 'md' | 'csv';
    FileName: string;
    UsedLosslessPatch: boolean;
    PreservedPassThroughParts: string[];
    HeadingsCount: number;
    TablesCount: number;
    ItemCount: number;
    TrackedChangesCount: number;
    CommentsCount: number;
    RestoredMjBlocksCount: number;
    RestoredDesignPresetID?: string | null;
    Warnings: ArtifactExportFidelityWarning[];
    SummaryText: string;
}

/** Output payload for `Artifact.ExportDocument`. */
export interface ArtifactExportDocumentOutput {
    /** Exported artifact ID. */
    ArtifactID: string;
    /** Exported version number. */
    VersionNumber: number;
    /** Suggested download filename including extension. */
    FileName: string;
    /** Canonical MIME type of the returned bytes. */
    MimeType: string;
    /** Resolved exported format. */
    Format: 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp' | 'md' | 'csv';
    /** Base64-encoded exported file payload. */
    Base64Bytes: string;
    /** Raw payload byte length. */
    SizeBytes: number;
    /** True when the original source archive was patched losslessly instead of regenerated from scratch. */
    UsedLosslessPatch: boolean;
    /** Detailed fidelity and preserved pass-through summary. */
    FidelityReport: ArtifactExportFidelityReport;
}
