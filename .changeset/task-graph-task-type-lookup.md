---
"@memberjunction/task-graph": patch
---

`TaskGraphService` now treats a failed read of the `AI Workflow` task type as an error instead of "no such type". A transient read failure previously sent `ensureTaskType` on to insert a duplicate row, so Submit failed with `Cannot insert duplicate key row ... UQ_TaskType_Name`; and Cancel/Retry/breakpoint paths read a graph's children without their task-type scope. The operation is now refused with the real read error.
