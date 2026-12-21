/** Per-file outcome returned by `Library.ImportFolder`. */
export interface LibraryImportFileResult {
    /** Normalized folder-relative source path. */
    RelativePath: string;
    /** Original filename. */
    FileName: string;
    /** Import outcome status. */
    Status: 'Imported' | 'UpdatedVersion' | 'Renamed' | 'Skipped' | 'Failed';
    /** Created or updated `MJ: Artifacts.ID` (when not skipped/failed). */
    ArtifactID?: string | null;
    /** Created `MJ: Artifact Versions.ID` (when not skipped/failed). */
    ArtifactVersionID?: string | null;
    /** Destination `MJ: Collections.ID` (when linked to a folder collection). */
    CollectionID?: string | null;
    /** Detected format. */
    DetectedFormat?: 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp' | 'md' | 'csv' | null;
    /** Number of imported native comments. */
    ImportedCommentsCount: number;
    /** Number of imported native tracked changes/suggestions. */
    ImportedSuggestionsCount: number;
    /** Number of preserved pass-through archive parts recorded. */
    PreservedPartsCount: number;
    /** Optional error or skip reason message. */
    Message?: string | null;
}

/** Output payload for `Library.ImportFolder`. */
export interface LibraryImportFolderOutput {
    /** Total files discovered inside the upload or ZIP archive. */
    TotalFiles: number;
    /** Files created as new artifacts (including renamed copies). */
    ImportedCount: number;
    /** Existing artifacts updated with a new version under `'NewVersion'` policy. */
    UpdatedVersionCount: number;
    /** Files skipped cleanly (unsupported extension, manifest, or `'Skip'` conflict). */
    SkippedCount: number;
    /** Files that failed to import. */
    FailedCount: number;
    /** Number of new nested `MJ: Collections` rows created for folder paths. */
    CollectionsCreated: number;
    /** Number of existing `MJ: Collections` rows reused for folder paths. */
    CollectionsReused: number;
    /** Per-file transfer results in deterministic path order. */
    Results: LibraryImportFileResult[];
    /** Aggregate fidelity summary across all imported files. */
    FidelitySummary: string;
}
