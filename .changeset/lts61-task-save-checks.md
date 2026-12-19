---
"@memberjunction/ai-core-plus": patch
"@memberjunction/task-graph": patch
"@memberjunction/core-entities-server": patch
"@memberjunction/integration-test-suite": patch
"@memberjunction/server-bootstrap": patch
"@memberjunction/server-bootstrap-lite": patch
"@memberjunction/server": patch
---

Security fix in task saves.

- New `MJTaskEntityServer` (`MJ: Tasks`). Workflows and workflow steps can only be created through the task graph, and the task graph's fields on them (a step's status, input, output, action, agent, prompt, step type, parent, type and configuration; a workflow's input, output, user, agent run, conversation detail, environment, type and parent) can only be changed through it. Other fields, and tasks outside workflows, are unchanged.
- `@memberjunction/task-graph` saves its own task rows with the new `SaveAsTaskGraph`. `@memberjunction/ai-core-plus` exports `TASK_GRAPH_WORKFLOW_TYPE_NAME` and `TASK_GRAPH_WRITE_SCOPE_STORE_KEY`. The server class-registration manifests are regenerated to include `MJTaskEntityServer`.
- `@memberjunction/server` always loads the stored `MJ: Tasks` row before an update.
