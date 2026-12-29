/** Input payload for `Artifact.ImportDocument`. */
export interface ArtifactImportDocumentInput {
    /** Original uploaded filename including extension (e.g., `'proposal.docx'`, `'model.xlsx'`, `'deck.odp'`). */
    FileName: string;
    /** Base64-encoded raw file bytes. */
    Base64Bytes: string;
    /** Optional MIME type hint; server detects format via magic bytes first. */
    MimeType?: string | null;
    /** Optional target collection ID to link the imported artifact into. */
    CollectionID?: string | null;
    /** Optional existing artifact ID to create a new version on (instead of creating a new artifact). */
    ExistingArtifactID?: string | null;
    /** Optional custom artifact title (defaults to filename stem). */
    Title?: string | null;
    /** Optional version comment recorded on the new `MJ: Artifact Versions` row. */
    VersionComment?: string | null;
    /** When `true` (default), imports native comments as `MJ: Comments` and tracked changes as `suggestions`. */
    ImportCommentsAndSuggestions?: boolean;
    /** When `true` (default), preserves original archive bytes for lossless `Patch*Bytes` round-trip export. */
    PreserveSourceArchive?: boolean;
}
