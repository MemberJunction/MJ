---
"@memberjunction/task-graph": minor
"@memberjunction/core": minor
"@memberjunction/server": minor
---

Workflow Human steps no longer retry forever when their inbox request cannot be created (#7921). A failed raise is now counted on the step and tried again with a growing delay, up to `limits.resourceGuards.maxHumanRequestRaiseAttempts` (default 10, about twelve minutes). After that, or at once when a database security policy or a broken reference refuses the insert, the step is `Failed` with the reason, and `TaskGraph.RetryTask` asks again.

Also in the dispatcher: a step that was already asked is left waiting when its request cannot be seen, instead of being asked again; only one server notifies the assignee; and a workflow step stuck `In Progress` with no claim is reported once, as `OrphanedInProgressReported`, with the operations that resolve it. Tasks outside workflows are no longer reported.

`BaseEntityResult.AccessDenied` and `IsAccessDenied()` say when the database refused a save or delete on security grounds.
