# Entity CRUD Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/crud/`)

Generic, metadata-driven entity record Create, Read, Query, Update, Delete, and upsert-field actions. All actions enforce MemberJunction entity permissions, field-level security (FLS), and runtime agent data policies (`AgentDataPolicyGuard`) strictly under `params.ContextUser`.

---

## Sub-Area Deep-Dive

- **[Policy Guard & Mutation Architecture](./docs/policy-guard-and-mutations.md)** — `BaseRecordMutationAction`, `AgentDataPolicyGuard`, `CompositeKey` handling, field masking, and validation error analysis.

---

## Action Catalog

| Action Name | Class Name | Key Parameters | Returns / Result Codes | Notes |
|---|---|---|---|---|
| `CreateRecordAction` | `CreateRecordAction` | `EntityName`, `Fields` (object or JSON) | `SUCCESS`, `ENTITY_NOT_FOUND`, `PERMISSION_DENIED`, `INVALID_FIELD_NAMES`, `VALIDATION_ERROR`, `FAILED` | Extends `BaseRecordMutationAction` |
| `GetRecordAction` | `GetRecordAction` | `EntityName`, `PrimaryKey` (object, `CompositeKey`, or scalar) | `SUCCESS`, `RECORD_NOT_FOUND`, `ENTITY_NOT_FOUND`, `PERMISSION_DENIED` | Extends `BaseRecordMutationAction`; applies field masking for agent runs |
| `GetRecordsAction` | `GetRecordsAction` | `EntityName`, `Filter`, `OrderBy`, `AlternateBaseView`, `MaxRows`, `IncludeCount` | `SUCCESS`, `MISSING_ENTITY_NAME`, `INVALID_MAX_ROWS`, `ENTITY_NOT_FOUND`, `QUERY_FAILED`, `PERMISSION_DENIED` | Multi-record `RunView` wrapper with optional `AlternateBaseView` and policy guard |
| `UpdateRecordAction` | `UpdateRecordAction` | `EntityName`, `PrimaryKey`, `Fields` | `SUCCESS`, `NO_CHANGES`, `RECORD_NOT_FOUND`, `PERMISSION_DENIED`, `VALIDATION_ERROR` | Extends `BaseRecordMutationAction` |
| `DeleteRecordAction` | `DeleteRecordAction` | `EntityName`, `PrimaryKey` | `SUCCESS`, `RECORD_NOT_FOUND`, `ENTITY_NOT_FOUND`, `PERMISSION_DENIED` | Extends `BaseRecordMutationAction` |
| `WriteEntityFieldsAction` | `WriteEntityFieldsAction` | `EntityName`, `Fields`, `PrimaryKey` (optional), `CreateIfMissing` | Outputs: `AffectedPrimaryKey`, `Saved`; `SUCCESS`, `PERMISSION_DENIED` | Targeted field write / conditional upsert helper |

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const result = await ActionEngineServer.Instance.RunAction({
    ActionName: 'GetRecordsAction',
    Params: [
        { Name: 'EntityName', Value: 'Contacts' },
        { Name: 'Filter', Value: "Status = 'Active'" },
        { Name: 'OrderBy', Value: 'LastName ASC' },
        { Name: 'MaxRows', Value: 25 },
        { Name: 'IncludeCount', Value: true },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
- [Policy Guard & Mutation Architecture](./docs/policy-guard-and-mutations.md)
- Related: [Data & Querying](../data/README.md) | [Record Cloning](../record-cloning/README.md)
