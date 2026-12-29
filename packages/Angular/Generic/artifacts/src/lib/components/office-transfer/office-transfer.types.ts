import type {
    ArtifactExportDocumentOutput,
    ArtifactImportDocumentOutput,
    LibraryExportCollectionOutput,
    LibraryImportFolderOutput,
    OfficeExportMode,
    OfficeFileFormat,
} from '@memberjunction/core-entities';

/** Supported modal/panel modes for `<mj-library-transfer-panel>` and `<mj-artifact-transfer-dialog>`. */
export type OfficeTransferMode = 'import' | 'export';

/** Scope selected when exporting from the Library or an artifact viewer. */
export type OfficeExportScope = 'artifact' | 'selection' | 'collection' | 'library';

/** Conflict policy when importing duplicate filenames into a collection. */
export type OfficeImportConflictPolicy = 'NewVersion' | 'Skip' | 'Rename';

/** Format badge metadata for displaying queued import files. */
export interface QueuedImportFilePreview {
    /** Folder-relative path inside the dropped folder or ZIP. */
    RelativePath: string;
    /** Leaf filename with extension. */
    FileName: string;
    /** Raw file byte length. */
    SizeBytes: number;
    /** Detected extension label (e.g. `'DOCX'`, `'ODP'`, `'ZIP'`). */
    FormatBadge: string;
    /** Browser `File` handle used to encode base64 on submit. */
    FileRef: File;
}

/** Folder tree summary bucket displayed before running `Library.ImportFolder`. */
export interface QueuedImportFolderSummary {
    FolderPath: string;
    FileCount: number;
}

/** Aggregate result emitted after an import or export completes. */
export interface OfficeTransferCompletedEventArgs {
    Mode: OfficeTransferMode;
    SingleImportResult?: ArtifactImportDocumentOutput | null;
    SingleExportResult?: ArtifactExportDocumentOutput | null;
    LibraryImportResult?: LibraryImportFolderOutput | null;
    LibraryExportResult?: LibraryExportCollectionOutput | null;
}

/** Target format selection state for Library/Collection export. */
export interface LibraryExportFormatSelection {
    Doc: 'docx' | 'odt' | 'md';
    Sheet: 'xlsx' | 'ods' | 'csv';
    Slide: 'pptx' | 'odp';
    SingleFormat: OfficeFileFormat;
    ExportMode: OfficeExportMode;
    IncludeSubcollections: boolean;
    IncludeManifest: boolean;
}

/** Maps a filename extension to a crisp uppercase badge label. */
export function GetImportFormatBadge(fileName: string): string {
    const ext = fileName.split('.').pop()?.trim().toLowerCase() ?? '';
    switch (ext) {
        case 'docx':
        case 'xlsx':
        case 'pptx':
        case 'odt':
        case 'ods':
        case 'odp':
        case 'md':
        case 'csv':
        case 'zip':
            return ext.toUpperCase();
        default:
            return 'FILE';
    }
}

/** Summarizes queued files by format extension for compact preview chips. */
export function SummarizeQueuedFormats(files: readonly QueuedImportFilePreview[]): Array<{ Label: string; Count: number }> {
    const counts = new Map<string, number>();
    for (const f of files) {
        counts.set(f.FormatBadge, (counts.get(f.FormatBadge) ?? 0) + 1);
    }
    return Array.from(counts.entries())
        .map(([Label, Count]) => ({ Label, Count }))
        .sort((a, b) => b.Count - a.Count || a.Label.localeCompare(b.Label));
}

/** Summarizes queued files by folder path so users see the nested `MJ: Collections` tree that will be created. */
export function SummarizeQueuedFolders(files: readonly QueuedImportFilePreview[]): QueuedImportFolderSummary[] {
    const counts = new Map<string, number>();
    for (const f of files) {
        const parts = f.RelativePath.replace(/\\/g, '/').split('/').filter(Boolean);
        const folderPath = parts.length > 1 ? parts.slice(0, -1).join(' / ') : '(Root Collection)';
        counts.set(folderPath, (counts.get(folderPath) ?? 0) + 1);
    }
    return Array.from(counts.entries())
        .map(([FolderPath, FileCount]) => ({ FolderPath, FileCount }))
        .sort((a, b) => a.FolderPath.localeCompare(b.FolderPath));
}

/** Formats byte counts into crisp human labels (`14 KB`, `2.3 MB`). */
export function FormatTransferByteSize(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/** Triggers a standard browser download from base64 payload bytes. */
export function TriggerBrowserBase64Download(base64Bytes: string, fileName: string, mimeType: string): void {
    const binary = atob(base64Bytes);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
    }
    const blob = new Blob([bytes], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
