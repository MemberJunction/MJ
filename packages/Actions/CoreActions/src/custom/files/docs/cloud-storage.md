# Cloud File Storage Actions

> [Core Actions Root](../../../../README.md) / [Files](../README.md) / **Cloud File Storage**

All 15 cloud storage actions extend `BaseFileStorageAction` (`base-file-storage.action.ts`) and delegate to `@memberjunction/storage` (`FileStorageEngine`), supporting **Azure Blob Storage**, **AWS S3**, **Google Cloud Storage**, **Google Drive**, **Dropbox**, **Box.com**, and **SharePoint** through a single uniform interface.

---

## Security & Storage Gate (`BaseFileStorageAction`)

- **Caller-scoped account authorization:** Every call resolves `StorageAccount` under `params.ContextUser`. If the caller lacks permission to use an account—or if the account name does not exist—`BaseFileStorageAction` returns the **exact same refusal code** so account existence is never leaked.
- **Enterprise credential model:** Storage account credentials live in `MJ: File Storage Accounts` + `MJ: Credentials` managed at the organization level; action callers never supply raw cloud keys.
- **Smart LLM extraction (`File Storage: Get File Content`):** Automatically downloads the object and extracts LLM-ready content (UTF-8 text for documents/code/PDF/Office, base64 for images), returning `ContentType`, `Format`, `Content`, `Size`, `ExtractionMethod`, and `Warning`.

---

## Usage Examples

### List & Smart-Read a File

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

// List files under a prefix
const list = await ActionEngineServer.Instance.RunAction({
    ActionName: 'File Storage: List Objects',
    Params: [
        { Name: 'StorageAccount', Value: 'Azure Blob Storage' },
        { Name: 'Prefix', Value: 'reports/2026/' },
    ],
    ContextUser: currentUser,
});

// Read LLM-ready extracted content
const content = await ActionEngineServer.Instance.RunAction({
    ActionName: 'File Storage: Get File Content',
    Params: [
        { Name: 'StorageAccount', Value: 'Azure Blob Storage' },
        { Name: 'ObjectName', Value: 'reports/2026/q1-summary.pdf' },
    ],
    ContextUser: currentUser,
});
```

### Native Cross-Provider Search

```typescript
const matches = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Search Storage Files',
    Params: [
        { Name: 'Query', Value: 'Master Services Agreement' },
        { Name: 'SearchContent', Value: true },
        { Name: 'FileTypes', Value: ['pdf', 'docx'] },
        { Name: 'MaxResults', Value: 20 },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to Files README](../README.md)
- [Document Authoring & Parsing Guide](./document-authoring-and-parsing.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
