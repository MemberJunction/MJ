# Attached File Transcript Provider (`AttachedFileTranscriptSource`)

Part of [`@memberjunction/meeting-providers`](../../../README.md).

## Registered Drivers

| Base Class | Driver Key | Purpose |
|---|---|---|
| `BaseTranscriptSource` | `AttachedFileTranscriptSource` | Ingest uploaded `MJ: Files` transcripts or inline WebVTT / SRT / JSON / plain-text transcripts |

## Behavior & Security

- **No external provider credentials required** (`RequiresProviderCredentials = false`).
- **Strict `MJ: Files` ACL enforcement:** Loads the `MJ: Files` row strictly as `contextUser` and resolves storage access via `FileStorageEngine.Instance.ResolveFileObject(..., 'Read', metadataProvider)`. Never bypasses `StorageAccessEvaluator` or falls back to an unrelated storage account.
- **Mutual exclusivity:** `TranscriptFileID` and `InlineContent` cannot both be supplied in the same request so inline content can never hijack a canonical `file:<id>` key.
- **Bounded payload size:** Enforces a 10 MiB cap on attached transcript files.
- **Recording catalog:** Inherits the default empty recording catalog (`FetchRecordingCatalog` returns `[]`) because attached files are local transcript inputs rather than cloud meeting platforms.
