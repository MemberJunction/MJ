/** Fidelity diagnostic notice returned by document import/export operations. */
export interface ArtifactTransferFidelityWarning {
    /** Diagnostic severity (`'info' | 'warning'`). */
    Severity: 'info' | 'warning';
    /** Machine-readable diagnostic code. */
    Code: string;
    /** Number of affected elements or archive parts. */
    Count: number;
    /** Human-readable description. */
    Message: string;
}

/** Fidelity and pass-through preservation summary for a single transferred document. */
export interface ArtifactTransferFidelityReport {
    /** Detected or exported format (`'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp' | 'md' | 'csv'`). */
    Format: 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp' | 'md' | 'csv';
    /** File name inspected or produced. */
    FileName: string;
    /** True when export patched an original preserved source archive byte-for-byte. */
    UsedLosslessPatch: boolean;
    /** Archive member paths preserved byte-for-byte from the source file. */
    PreservedPassThroughParts: string[];
    /** Heading count parsed or emitted. */
    HeadingsCount: number;
    /** Table count parsed or emitted. */
    TablesCount: number;
    /** Slide or worksheet count parsed or emitted. */
    ItemCount: number;
    /** Tracked changes / suggestions count imported or emitted. */
    TrackedChangesCount: number;
    /** Native comments count imported or emitted. */
    CommentsCount: number;
    /** Restored MJ live/frozen block count. */
    RestoredMjBlocksCount: number;
    /** Restored MJ design preset ID, if any. */
    RestoredDesignPresetID?: string | null;
    /** Detailed preservation notices and warnings. */
    Warnings: ArtifactTransferFidelityWarning[];
    /** Concise single-line human summary. */
    SummaryText: string;
}

/** Output payload for `Artifact.ImportDocument`. */
export interface ArtifactImportDocumentOutput {
    /** Created or updated `MJ: Artifacts.ID`. */
    ArtifactID: string;
    /** Created `MJ: Artifact Versions.ID`. */
    ArtifactVersionID: string;
    /** Created version number. */
    VersionNumber: number;
    /** Resolved artifact display name. */
    Name: string;
    /** Resolved MJ Artifact Type name (`'Markdown Document' | 'Excel Spreadsheet' | 'Presentation'`). */
    ArtifactTypeName: string;
    /** Detected source file format. */
    DetectedFormat: 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp' | 'md' | 'csv';
    /** True when the original archive bytes were preserved for future lossless round-trip export. */
    SourceArchivePreserved: boolean;
    /** Number of anchored `MJ: Comments` threads created from native comments. */
    ImportedCommentsCount: number;
    /** Number of structured suggestions persisted from native tracked changes. */
    ImportedSuggestionsCount: number;
    /** Detailed fidelity summary. */
    FidelityReport: ArtifactTransferFidelityReport;
}
