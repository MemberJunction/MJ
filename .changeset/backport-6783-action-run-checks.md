---
"@memberjunction/actions-base": patch
"@memberjunction/actions": patch
"@memberjunction/core-actions": patch
"@memberjunction/task-graph": patch
"@memberjunction/server": patch
---

Security fix in action run checks (#6783).

- The action run authorization policy is shared code in `@memberjunction/actions-base` (`EvaluateActionRunAuthorization`, `CheckActionRunAuthorization`, `ActionClassAuthorizesCaller`). `@memberjunction/server` re-exports the first two from its old path.
- `TaskGraph.Submit` refuses a graph that names an action the user may not run, and the dispatcher checks again before it runs each action (action steps, loop body actions and multi-step loop steps). An action bound to the submitting agent run (or one of its parent runs, for the same user) or to the durable entity-action binding that submitted the graph needs no authorization of the user. Magic Link sessions cannot call `TaskGraph.Submit`.
- `TaskGraph.Cancel` and `TaskGraph.GetStatus` accept only a UUID as the workflow run ID, and only from the run's owner or an Owner-type user.
- Test Runtime Action tests only Runtime actions (`NOT_RUNTIME_ACTION` otherwise) that the caller may run (`NOT_AUTHORIZED` otherwise). Inline code needs an Owner-type caller; anyone else gets `OWNER_REQUIRED` and nothing runs.
