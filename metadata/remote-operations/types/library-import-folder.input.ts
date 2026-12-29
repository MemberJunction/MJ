/** Single uploaded file entry for recursive folder import into MJ Library collections. */
export interface LibraryImportFileEntry {
    /** Folder-relative path inside the selected root (e.g., `'Q4 Plan/Finance/budget.xlsx'`). */
    RelativePath: string;
    /** Original filename including extension. */
    FileName: string;
    /** Base64-encoded raw file bytes. */
    Base64Bytes: string;
    /** Optional MIME type hint. */
    MimeType?: string | null;
}

/** Input payload for `Library.ImportFolder`. */
export interface LibraryImportFolderInput {
    /** Optional parent `MJ: Collections.ID` under which imported folders are created. */
    TargetCollectionID?: string | null;
    /** Explicit list of files with relative folder paths (e.g. from `webkitdirectory` or drag-and-drop). */
    Files?: LibraryImportFileEntry[] | null;
    /** Optional base64-encoded ZIP archive containing nested folders and Office/ODF/text files. */
    ZipBase64Bytes?: string | null;
    /** Behavior when an artifact with the same name already exists in the destination collection. */
    ConflictPolicy: 'Skip' | 'NewVersion' | 'Rename';
    /** When `true` (default), imports native Office/ODF comments and tracked changes. */
    ImportCommentsAndSuggestions?: boolean | null;
    /** When `true` (default), preserves original archive bytes for future lossless round-trip export. */
    PreserveSourceArchive?: boolean | null;
}
