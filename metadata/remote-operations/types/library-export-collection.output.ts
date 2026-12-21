/** Manifest record describing a single artifact exported inside a Library ZIP archive. */
export interface LibraryExportItemSummary {
    ArtifactID: string;
    Name: string;
    ArchivePath: string;
    Format: 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp' | 'md' | 'csv';
    VersionNumber: number;
    UsedLosslessPatch: boolean;
    SizeBytes: number;
    CommentsCount: number;
    TrackedChangesCount: number;
}

/** Output payload for `Library.ExportCollection`. */
export interface LibraryExportCollectionOutput {
    /** Suggested ZIP download filename. */
    FileName: string;
    /** Always `'application/zip'`. */
    MimeType: string;
    /** Base64-encoded ZIP archive bytes. */
    ZipBase64Bytes: string;
    /** Raw ZIP archive byte length. */
    SizeBytes: number;
    /** Number of artifacts successfully exported. */
    ExportedCount: number;
    /** Number of artifacts exported via lossless `Patch*Bytes` round-trip. */
    LosslessPatchedCount: number;
    /** Number of unauthorized artifacts skipped safely under `ArtifactPermissionEngine`. */
    SkippedUnauthorizedCount: number;
    /** Number of artifacts that failed to export with a non-fatal error. */
    FailedCount: number;
    /** Number of nested collection folders represented inside the archive. */
    CollectionsIncludedCount: number;
    /** Per-artifact export details. */
    Items: LibraryExportItemSummary[];
    /** Non-fatal warnings (e.g., skipped artifacts or fallback conversions). */
    Warnings: string[];
}
