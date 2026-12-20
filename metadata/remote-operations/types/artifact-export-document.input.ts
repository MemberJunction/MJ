/** Input payload for `Artifact.ExportDocument`. */
export interface ArtifactExportDocumentInput {
    /** Target `MJ: Artifacts.ID` to export. */
    ArtifactID: string;
    /** Optional specific version number; defaults to the latest version. */
    VersionNumber?: number | null;
    /** Desired target format. When omitted, exports to the artifact's native or preserved source format. */
    TargetFormat?: 'docx' | 'xlsx' | 'pptx' | 'odt' | 'ods' | 'odp' | 'md' | 'csv' | null;
    /** Export fidelity mode: `'clean'` (default) or `'markup'` (native comments & tracked changes). */
    ExportMode?: 'clean' | 'markup' | null;
    /** When `true` (default in `'markup'` mode), includes anchored `MJ: Comments` threads as native comments. */
    IncludeComments?: boolean | null;
    /** When `true` (default in `'markup'` mode), includes pending suggestions as native tracked changes. */
    IncludeSuggestions?: boolean | null;
    /** Optional flag to include hidden slides when exporting presentations (defaults to `false`). */
    IncludeHiddenSlides?: boolean | null;
}
