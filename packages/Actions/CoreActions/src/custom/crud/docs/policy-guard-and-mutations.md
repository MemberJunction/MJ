# CRUD Policy Guard & Base Mutation Architecture

> [Core Actions Root](../../../../README.md) / [CRUD](../README.md) / **Policy Guard & Mutations**

Details the shared security and mutation infrastructure under `src/custom/crud/`.

---

## 1. `BaseRecordMutationAction` (`base-record-mutation.action.ts`)

Abstract base class inherited by `CreateRecordAction`, `GetRecordAction`, `UpdateRecordAction`, and `DeleteRecordAction`:

- **Parameter Extraction:** Consistently parses `EntityName`, `PrimaryKey` (supporting serialized `CompositeKey` `{ KeyValuePairs: [{ FieldName, Value }] }`, plain key objects, or single-key values), and `Fields`.
- **Metadata & Entity Loading:** Resolves entity metadata strictly through `params.Provider` / `Metadata` and loads entity objects under `params.ContextUser`.
- **Field & Validation Analysis:** Detects unknown field names (`INVALID_FIELD_NAMES`), surfaces structured entity validation errors (`VALIDATION_ERROR`), and distinguishes `RECORD_NOT_FOUND` vs. `PERMISSION_DENIED`.

---

## 2. `AgentDataPolicyGuard` (`agent-data-policy-guard.ts`)

Shared runtime guard wired into CRUD actions and data query actions whenever an action executes on behalf of an AI agent (`params.Context.AgentID`):

1. **Entity Access Evaluation:** Calls `AgentUserPolicyEngine.EvaluateEntityAccess(...)` to verify the calling user's `MJ: AI Agent User Policies` allows the requested operation (`Read`, `Create`, `Update`, `Delete`) on the target entity. Denied requests return `ResultCode: 'PERMISSION_DENIED'` before any database read/write occurs.
2. **Field Masking:** Calls `AgentUserPolicyEngine.MaskRecordFields(...)` on returned records so sensitive/restricted columns are masked according to the user's agent policy before returning data to the LLM context.

---

## 3. `WriteEntityFieldsAction` (`write-entity-fields.action.ts`)

Provides an idempotent-friendly field writer:
- Accepts `EntityName`, `Fields`, optional `PrimaryKey`, and `CreateIfMissing`.
- Loads and updates an existing record when `PrimaryKey` matches, or creates a new record when `CreateIfMissing` is enabled.
- Outputs `AffectedPrimaryKey` and `Saved` (boolean).

---

## Navigation

- [Back to CRUD README](../README.md)
- [Back to `@memberjunction/core-actions` Root README](../../../../README.md)
