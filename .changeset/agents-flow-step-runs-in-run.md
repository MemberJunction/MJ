---
"@memberjunction/ai-agents": patch
---

A Flow agent run as a task-graph step of a graph no agent submitted (a schedule, an app's durable workflow) now runs in-run. It had no parent run, so it chose `dispatch` and re-submitted the flow as a second graph: the step's payload never reached it and the step was reported done before any of it ran. A run carrying a task-graph `SecurityEnvelope` runs in-run unless dispatch is requested explicitly.
