---
"@memberjunction/task-graph": patch
---

The dispatcher no longer overwrites a Human step its assignee has completed in a workflow with no agent, and no longer rewrites such a step on every poll while it waits. `ForceCompleteTask`'s refusal for a Human step now says how the step is completed: the assignee answers its request or, in a workflow with no agent, saves the step as Complete or Failed.
