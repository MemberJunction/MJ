# Workflow Control Actions

> Part of [`@memberjunction/core-actions`](../../../README.md) (`src/custom/workflow/`)

Control-flow primitives for orchestrating multi-step action workflows: conditional branching, collection iteration, bounded parallel execution, exponential-backoff retries, and delays. Shared execution scoping lives in `workflow-run-scope.ts`.

---

## Action Catalog (5 actions)

| Action Name | Class Name | Key Parameters | Result Codes | Notes |
|---|---|---|---|---|
| `Conditional` | `ConditionalAction` | `Condition`, `Context`, `TrueAction`, `FalseAction`, `PassThroughContext` | `MISSING_CONDITION`, `INVALID_CONDITION`, `CONDITION_ERROR`, `ACTION_EXECUTION_ERROR`, `CONDITIONAL_FAILED` | Evaluates condition against `Context` and dispatches `TrueAction` or `FalseAction` |
| `Loop` | `LoopAction` | `Items`, `ItemVariableName`, `IndexVariableName`, `Action`, `Parallel`, `MaxConcurrent`, `ContinueOnError`, `IncludeContext` | `MISSING_ITEMS`, `INVALID_ITEMS`, `MISSING_ACTION`, `INVALID_ACTION`, `ITERATION_ERROR`, `LOOP_FAILED` | Sequential or bounded-concurrency iteration over arrays |
| `Parallel Execute` | `ParallelExecuteAction` | `Actions`, `WaitForAll`, `ContinueOnError`, `MaxConcurrent`, `Timeout`, `IncludeContext` | `FIRST_SUCCESS`, `ALL_FAILED`, `TIMEOUT`, `INVALID_ACTIONS`, `INVALID_ACTION_CONFIG`, `PARALLEL_FAILED` | Runs multiple actions concurrently with optional first-success short-circuit and timeout |
| `Retry` | `RetryAction` | `Action`, `MaxRetries`, `RetryDelay`, `BackoffMultiplier`, `MaxDelay`, `UseJitter`, `RetryOn`, `GiveUpOn` | `SUCCESS_WITH_RETRIES`, `EXECUTION_ERROR`, `RETRY_FAILED`, `INVALID_MAX_RETRIES`, `INVALID_RETRY_DELAY` | Retries transient failures with configurable exponential backoff & jitter |
| `Delay` | `DelayAction` | `DelayType` (fixed \| random), `DelayMs`, `MinDelayMs`, `MaxDelayMs`, `Message` | `DELAY_COMPLETED`, `INVALID_DELAY`, `INVALID_DELAY_RANGE`, `DELAY_FAILED` | Pauses workflow execution for a fixed or randomized interval |

---

## Usage Example

```typescript
import { ActionEngineServer } from '@memberjunction/actions';

const result = await ActionEngineServer.Instance.RunAction({
    ActionName: 'Retry',
    Params: [
        { Name: 'Action', Value: { ActionName: 'HTTP Request', Params: { URL: 'https://api.example.com/status' } } },
        { Name: 'MaxRetries', Value: 3 },
        { Name: 'RetryDelay', Value: 1000 },
        { Name: 'BackoffMultiplier', Value: 2 },
        { Name: 'UseJitter', Value: true },
    ],
    ContextUser: currentUser,
});
```

---

## Navigation

- [Back to `@memberjunction/core-actions` Root README](../../../README.md)
