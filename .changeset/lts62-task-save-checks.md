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

- New `MJTaskEntityServer` (`MJ: Tasks`). Workflows and workflow steps can only be created through the task graph: creating one, adding a child to a workflow, or turning a task into either with an ordinary save is refused. Any child of a workflow counts as a step, whatever its type, and a task cannot be saved under a parent the saving user cannot read.
- The task graph's fields can only be changed through the task graph. On a step: `InputPayload`, `OutputPayload`, `Name`, `Description`, `Status`, `UserID`, `StepType`, `ActionID`, `AgentID`, `PromptID`, `ParentID`, `TypeID` and `Configuration` (apart from its `layout` key). On a workflow: `InputPayload`, `OutputPayload`, `AgentRunID`, `AgentID`, `UserID`, `ConversationDetailID`, `TypeID`, `EnvironmentID`, `StepType`, `ParentID` and `Configuration`. This applies to every user, Owner-type and system users included. Other fields, and tasks outside workflows, are unchanged.
- Completing a Human step: in a workflow started by an agent, the assignee answers the request in their inbox, as before. In a workflow with no agent (for example one submitted with `TaskGraph.Submit`), the assignee may still save their own Pending Human step as `Complete` or `Failed` with an output; none of the other step fields above may change in that save. The dispatcher no longer overwrites such a step after its assignee completes it, and no longer rewrites it on every poll while it waits.
- Server code that creates or changes workflow rows must save them with `SaveAsTaskGraph` from `@memberjunction/task-graph`, as the task graph and the integration checks now do. `@memberjunction/ai-core-plus` exports `TASK_GRAPH_WORKFLOW_TYPE_NAME` and `TASK_GRAPH_WRITE_SCOPE_STORE_KEY`. The server class-registration manifests are regenerated to include `MJTaskEntityServer`.
- `@memberjunction/server` always loads the stored `MJ: Tasks` row before an update.
