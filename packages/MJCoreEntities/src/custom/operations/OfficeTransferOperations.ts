/**
 * Stable operation key for importing a single Office/ODF/text file into an MJ Artifact
 * while preserving the original binary archive for lossless `Patch*Bytes` round-trip export.
 */
export const ARTIFACT_IMPORT_DOCUMENT_KEY = 'Artifact.ImportDocument';

/**
 * Stable operation key for exporting a single MJ Artifact to OpenXML (`.docx`/`.xlsx`/`.pptx`),
 * OpenDocument (`.odt`/`.ods`/`.odp`), Markdown (`.md`), or CSV (`.csv`).
 */
export const ARTIFACT_EXPORT_DOCUMENT_KEY = 'Artifact.ExportDocument';

/**
 * Stable operation key for exporting an entire Library or nested Collection tree as a ZIP archive.
 */
export const LIBRARY_EXPORT_COLLECTION_KEY = 'Library.ExportCollection';

/**
 * Stable operation key for bulk-importing a folder tree or ZIP archive into nested MJ Collections.
 */
export const LIBRARY_IMPORT_FOLDER_KEY = 'Library.ImportFolder';

export {
    ArtifactImportDocumentOperation,
    ArtifactExportDocumentOperation,
    LibraryExportCollectionOperation,
    LibraryImportFolderOperation,
} from '../../generated/remote_operations.js';
