# Record Cloning Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/record-cloning/`)

Thin action wrappers over `@memberjunction/record-cloning` for deep-cloning single or multiple entity records—including configured child relationships, field overrides, and `DryRun` previewing—strictly under `ContextUser`'s entity permissions.

---

## Action Catalog (2 actions)

| Action Name | Class Name | Key Parameters | Result Codes | Notes |
|---|---|---|---|---|
| `Clone Record` | `CloneRecordAction` | `EntityName`, `RecordID`, `Options` (JSON/object), `DryRun` | `SUCCESS`, `MISSING_PARAMETERS`, `ENTITY_NOT_FOUND`, `INVALID_JSON`, `FAILED` | Deep-clones a single record and optional dependent graph |
| `Clone Records` | `CloneRecordsAction` | `EntityName`, `RecordIDs` (array or JSON), `Options` (JSON/object), `DryRun` | `SUCCESS`, `MISSING_PARAMETERS`, `ENTITY_NOT_FOUND`, `INVALID_JSON`, `FORBIDDEN`, `FAILED` | Batch-clones multiple records with caller permission enforcement |

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const preview = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Clone Record',
    Params: [
        { Name: 'EntityName', Value: 'Templates' },
        { Name: 'RecordID', Value: 'template-uuid' },
        { Name: 'DryRun', Value: true },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- Related: [CRUD Actions](../crud/README.md)
