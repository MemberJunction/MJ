---
"@memberjunction/task-graph": minor
"@memberjunction/core": minor
"@memberjunction/server": minor
"@memberjunction/integration-test-suite": minor
"@memberjunction/ai-cli-harnesses": minor
---

Workflow Human steps no longer retry forever when their inbox request cannot be created (#7921). A failed raise is now counted on the step and tried again with a growing delay, up to `limits.resourceGuards.maxHumanRequestRaiseAttempts` (default 10, about twelve minutes). After that the step is `Failed` with the reason, and `TaskGraph.RetryTask` asks again. It fails at once when a database security policy or a broken reference refuses the insert, or when the new request cannot be read back and may already be stored.

Also in the dispatcher: a step that was already asked is left waiting when its request cannot be seen, instead of being asked again; only one server notifies the assignee; and a workflow step stuck `In Progress` with no claim is reported once, with the operations that resolve it. Tasks outside workflows are no longer reported.

Breaking for code that uses the reconciliation API of `@memberjunction/task-graph` directly: the action `OrphanedInProgressReleased` is now `OrphanedInProgressReported`, and `TaskClaimStore.FindOrphanedInProgress` takes the workflow task type's ID as its second argument and returns `null` when the read failed.

`BaseEntityResult.AccessDenied` and `IsAccessDenied()` say when the database refused a save or delete on security grounds. `BaseEntityResult.CreatedRowNotReturned` says when a create ran but its row did not come back.
