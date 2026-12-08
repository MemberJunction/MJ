---
"@memberjunction/task-graph": patch
---

perf(task-graph): stop re-reading idle workflow graphs on every dispatcher poll. A graph whose last two passes loaded identical rows and claimed nothing now rests for 10s, 20s, 40s, then up to `IdleGraphMaxBackoffSeconds` (default 60; a value no greater than `PollIntervalSeconds` turns resting off). A kick, a step finishing on this instance, or a local save of the graph's tasks, a dependency or any agent request wakes it at once. Graphs with reached waiting steps or a settlement retry never rest, and a scheduled step retry caps the rest. In production the per-poll `MJ: Tasks WHERE ParentID=…` read of long-waiting graphs was most of the database's load.
