# Files, Cloud Storage & Document Authoring Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/files/`)

Covers two complementary capabilities (25 files, 23 actions):
1. **Cloud File Storage (`BaseFileStorageAction`)** — 15 provider-agnostic storage actions spanning Azure Blob Storage, AWS S3, Google Cloud Storage, Google Drive, Dropbox, Box.com, and SharePoint via `@memberjunction/storage`.
2. **Incremental Document Authoring, Extraction & Compression (`BaseFileHandlerAction`)** — 8 actions for multi-turn binary document building (`.pdf`, `.docx`, `.xlsx`), PDF extraction (`pdfjs-dist`), Excel parsing (`exceljs`), and ZIP compression/decompression.

---

## Sub-Area Deep-Dives

| Area | Documentation | Components |
|---|---|---|
| **Cloud File Storage** | [Cloud File Storage Guide](./docs/cloud-storage.md) | `BaseFileStorageAction` + all 15 `File Storage: *`, `List Storage Providers`, and `Search Storage Files` actions |
| **Document Authoring, Parsing & Compression** | [Document Authoring & Parsing Guide](./docs/document-authoring-and-parsing.md) | `__CreateDocument`, `__AddDocumentContent`, `__ModifyDocumentSection`, `__PreviewDocument`, `__FinalizeDocument`, `__PDFExtractor`, `__ExcelReader`, `File Compress` |

---

## Quick Action Catalog

### Cloud File Storage (15 actions)

| Action Name | Class Name | Key Parameters | Outputs |
|---|---|---|---|
| `List Storage Providers` | `ListStorageAccountsAction` | `SearchSupportedOnly` | Configured storage accounts visible to caller |
| `Search Storage Files` | `SearchStorageFilesAction` | `Query`, `MaxResults`, `PathPrefix`, `SearchContent`, `ModifiedAfter`, `ModifiedBefore`, `FileTypes` | Provider-native search results (Drive, SharePoint, Dropbox, Box, etc.) |
| `File Storage: List Objects` | `ListObjectsAction` | `StorageAccount`, path/prefix | `Objects`, `Prefixes`, `ObjectCount`, `DirectoryCount` |
| `File Storage: Get File Content` | `GetFileContentAction` | `StorageAccount`, `ObjectID` or `ObjectName` | `ContentType`, `Format`, `Content`, `Size`, `ExtractionMethod`, `Warning` |
| `File Storage: Get Object` | `GetObjectAction` | `StorageAccount`, `ObjectID` or `ObjectName` | `Content`, `Size` |
| `File Storage: Get Object Metadata` | `GetMetadataAction` | `StorageAccount`, `ObjectID` or `ObjectName` | `Name`, `Path`, `FullPath`, `Size`, `ContentType`, `LastModified`, `IsDirectory`, `ETag`, `CustomMetadata` |
| `File Storage: Get Download URL` | `GetDownloadUrlAction` | `StorageAccount`, `ObjectName` | `DownloadUrl` |
| `File Storage: Get Upload URL` | `GetUploadUrlAction` | `StorageAccount`, `ObjectName` | `UploadUrl`, `ProviderKey` |
| `File Storage: Check Object Exists` | `ObjectExistsAction` | `StorageAccount`, `ObjectName` | `Exists` |
| `File Storage: Check Directory Exists` | `DirectoryExistsAction` | `StorageAccount`, `DirectoryPath` | `Exists` |
| `File Storage: Copy Object` | `CopyObjectAction` | `StorageAccount`, `SourceObjectName`, `DestinationObjectName` | `Success` |
| `File Storage: Move Object` | `MoveObjectAction` | `StorageAccount`, `SourceObjectName`, `DestinationObjectName` | `Success` |
| `File Storage: Delete Object` | `DeleteObjectAction` | `StorageAccount`, `ObjectName` | `Success` |
| `File Storage: Create Directory` | `CreateDirectoryAction` | `StorageAccount`, `DirectoryPath` | `Success` |
| `File Storage: Delete Directory` | `DeleteDirectoryAction` | `StorageAccount`, `DirectoryPath`, `Recursive` | `Success` |

### Document Authoring, Extraction & Compression (8 actions)

| Action Name | Class Name | Purpose |
|---|---|---|
| `__CreateDocument` | `CreateDocumentAction` | Start an in-progress binary document and receive a `Handle` |
| `__AddDocumentContent` | `AddDocumentContentAction` | Append structured content operations as a section onto `Handle` |
| `__ModifyDocumentSection` | `ModifyDocumentSectionAction` | Replace or remove a previously added `SectionID` |
| `__PreviewDocument` | `PreviewDocumentAction` | Inspect document outline, section IDs, and summary before finalizing |
| `__FinalizeDocument` | `FinalizeDocumentAction` | Render binary output (`.pdf`/`.docx`/`.xlsx`), save to MJ Storage, emit `FileOutput` |
| `__PDFExtractor` | `PDFExtractorAction` | Extract text, metadata, or specific pages via `pdfjs-dist` |
| `__ExcelReader` | `ExcelReaderAction` | Parse Excel workbooks/sheets/ranges into JSON via `exceljs` |
| `File Compress` | `FileCompressAction` | Compress or decompress ZIP archives (`archiver` / `unzipper`) |

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- [Cloud File Storage Guide](./docs/cloud-storage.md)
- [Document Authoring & Parsing Guide](./docs/document-authoring-and-parsing.md)
- Related: [Governed Collaborative Artifacts](../artifacts/README.md) | [Utilities — Renderers](../utilities/docs/document-renderers-and-vectors.md)
