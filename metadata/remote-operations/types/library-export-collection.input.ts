/** Per-artifact-type target format selection for bulk Library/Collection ZIP export. */
export interface LibraryExportTargetFormats {
    /** Format for `Markdown Document` artifacts (`'docx' | 'odt' | 'md'`). Defaults to preserved source or `'docx'`. */
    Doc?: 'docx' | 'odt' | 'md' | null;
    /** Format for `Excel Spreadsheet` artifacts (`'xlsx' | 'ods' | 'csv'`). Defaults to preserved source or `'xlsx'`. */
    Sheet?: 'xlsx' | 'ods' | 'csv' | null;
    /** Format for `Presentation` artifacts (`'pptx' | 'odp'`). Defaults to preserved source or `'pptx'`. */
    Slide?: 'pptx' | 'odp' | null;
}

/** Input payload for `Library.ExportCollection`. */
export interface LibraryExportCollectionInput {
    /** Root `MJ: Collections.ID` to export. Omit to export the entire readable Library. */
    CollectionID?: string | null;
    /** When `true` (default), recursively includes nested subcollections and preserves folder paths. */
    IncludeSubcollections?: boolean | null;
    /** Optional explicit list of `MJ: Artifacts.ID` values to export instead of walking a collection. */
    ArtifactIDs?: string[] | null;
    /** Per-type target export formats. */
    TargetFormats?: LibraryExportTargetFormats | null;
    /** `'clean'` (default) or `'markup'` (includes anchored comments & tracked changes). */
    ExportMode?: 'clean' | 'markup' | null;
    /** When `true` (default), writes `.mj-library-manifest.json` inside the ZIP root. */
    IncludeManifest?: boolean | null;
}
