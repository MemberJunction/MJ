# Governed Collaborative Artifacts Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/artifacts/`)

Thin action wrappers over `GovernedArtifactService` (`@memberjunction/ai-agents`) for creating, inspecting, listing, and live-mutating collaborative **`MJ: Artifacts`** (`Markdown Document`, `Presentation`, `Excel Spreadsheet`). All four actions extend `BaseGovernedArtifactAction` (`base-governed-artifact.action.ts`), enforce per-user ACL checks under `ContextUser`, hydrate uncompacted edits from active Yjs rooms, persist immutable versions, and broadcast spoof-proof server-side agent awareness/presence events.

> **Artifacts vs. Binary Documents:** Use this branch for live, collaborative workspace artifacts in `MJ: Artifacts`. For one-off binary `.pdf`/`.docx`/`.xlsx` exports saved to `MJ: Files`, see [`files/`](../files/docs/document-authoring-and-parsing.md).

---

## Action Catalog

| Action Name (`DriverClass`) | Class Name | Key Parameters | Returns / Result Codes | Notes |
|---|---|---|---|---|
| `__CreateGovernedArtifact` | `CreateGovernedArtifactAction` | `Title`, `ArtifactType` (or `Type`), `Description`, `CollectionID`, `EnvironmentID`, `Content`, `SheetNames` | `SUCCESS`, `MISSING_CONTEXT_USER`, `MISSING_PARAMETER`, `CREATE_FAILED` | Creates permission-checked artifact and persists Version 1 |
| `__InspectGovernedArtifact` | `InspectGovernedArtifactAction` | `ArtifactID`, `Tool` (optional read-only tool such as `get_outline`, `get_workbook_outline`, `read_deck`, `get_sheets`, `read_range`, `search_cells`) | `SUCCESS`, `MISSING_CONTEXT_USER`, `MISSING_PARAMETER`, `INSPECT_FAILED` | Hydrates uncompacted live Yjs room state before reading |
| `__MutateGovernedArtifact` | `MutateGovernedArtifactAction` | `ArtifactID`, single (`Tool` + `Input`) or batched (`Operations`) domain mutations (`upsert_live_table`, `write_cells`, `format_range`, `add_sheet`, `upsert_chart`, `insert_block_after`, `replace_block`, `add_slide`, `upsert_slide_element`) | `SUCCESS`, `MISSING_CONTEXT_USER`, `MISSING_PARAMETER`, `MUTATE_FAILED` | Reconciles with live Yjs room, persists new version, emits agent presence |
| `__ListWorkspaceArtifacts` | `ListWorkspaceArtifactsAction` | `CollectionID`, `TypeFilter`, `Search`, `MaxResults` | `SUCCESS`, `MISSING_CONTEXT_USER`, `LIST_FAILED` | Projects JSON-safe DTOs (excludes live `BaseEntity` handles) readable by `ContextUser` |

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const created = await ActionEngineServer.Instance.RunAction({
    ActionName: '__CreateGovernedArtifact',
    Params: [
        { Name: 'Title', Value: 'Q4 Operating Plan' },
        { Name: 'ArtifactType', Value: 'Markdown Document' },
        { Name: 'Content', Value: '# Q4 Operating Plan\n\nInitial draft.' },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- Related: [Utilities — Refresh & Snapshot Artifact](../utilities/docs/document-renderers-and-vectors.md) | [Files — Document Authoring](../files/docs/document-authoring-and-parsing.md)
