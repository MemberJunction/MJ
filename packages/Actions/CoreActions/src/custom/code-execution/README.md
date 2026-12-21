# Sandboxed Code Execution Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/code-execution/`)

Exposes sandboxed code execution to AI agents and workflows as a thin action wrapper over `@memberjunction/code-execution`.

---

## Components & Action Catalog

| Action Name | Class Name | Key Parameters | Outputs / Result Codes | Notes |
|---|---|---|---|---|
| `__ExecuteCode` | `ExecuteCodeAction` | `Code` (required), `Language`, `InputData` (JSON or object), `Timeout`, `MemoryLimit` | Outputs: `Output`, `Logs`, `ExecutionTimeMs`. Codes: `SUCCESS`, `MISSING_CODE`, `INVALID_INPUT_DATA`, `UNEXPECTED_ERROR` | Delegates all execution to `ExecuteCodeServiceProvider` |

### Supporting Singleton
- **`ExecuteCodeServiceProvider`** (`execute-code-service-provider.ts`): `BaseSingleton` implementing `IShutdownable` (registered with `ShutdownRegistry`) that owns a shared, persistent `CodeExecutionService` instance across action invocations and tears down sandbox resources cleanly on server shutdown.

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const result = await ActionEngineServer.Instance.RunAction({
    ActionName: '__ExecuteCode',
    Params: [
        { Name: 'Language', Value: 'javascript' },
        { Name: 'Code', Value: 'output = input.values.reduce((a, b) => a + b, 0);' },
        { Name: 'InputData', Value: { values: [10, 20, 30] } },
        { Name: 'Timeout', Value: 5000 },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
