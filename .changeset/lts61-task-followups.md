---
"@memberjunction/core-entities-server": patch
"@memberjunction/task-graph": patch
"@memberjunction/ai-agents": patch
"@memberjunction/server": patch
"@memberjunction/integration-test-suite": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
---

Security fix in task saves (follow-up).

- New `MJTaskTypeEntityServer` (`MJ: Task Types`). The `AI Workflow` task type can only be renamed or deleted by the system user, and only the system user can rename another task type to that name. Creating it, and every other task type, are unchanged. The task-type lookup in `MJTaskEntityServer` now reads past the cache.
- New `MJTaskDependencyEntityServer` (`MJ: Task Dependencies`). A dependency whose task is a workflow or workflow step can only be created, changed or deleted through the task graph. Dependencies of other tasks are unchanged.
- `MJTaskEntityServer` now refuses deleting a workflow or workflow step outside the task graph. `@memberjunction/task-graph` exports `DeleteAsTaskGraph`, the delete counterpart of `SaveAsTaskGraph`, and the integration checks' teardowns use it.
- `MJAIAgentRequestEntityServer`: a request naming a workflow step (`OriginatingTaskID`) can only be created through the task graph, and `OriginatingTaskID` cannot change once a request exists. Outside the task graph, such a request can only be changed by the user it is for (or an Owner-type user), its `Request` and `ResponseSchema` cannot change, `Response` and `ResponseData` are written only by the save that answers it, and its answer cannot change once given.
- The task-graph service saves its dependency edges, and the service and dispatcher save their requests, inside `SaveAsTaskGraph`.
- `@memberjunction/server` always loads the stored row before an update of `MJ: Task Dependencies`, `MJ: Task Types` or `MJ: AI Agent Requests`. The server class-registration manifests are regenerated to include the two new classes.
