---
"@memberjunction/task-graph": patch
"@memberjunction/server": patch
---

perf(task-graph): stop re-reading idle workflow graphs on every dispatcher poll. A graph whose last two passes loaded identical rows and claimed nothing now rests for 10s, 20s, 40s, then up to `IdleGraphMaxBackoffSeconds` (default 60; a value no greater than `PollIntervalSeconds` turns resting off). A kick, a step finishing on this instance, a control verb (cancel, skip, force-complete, input update, debugger writes), a released expired claim, or a local save of the graph's tasks, a dependency or any agent request wakes it at once. Graphs with reached waiting steps, an unpersisted pause checkpoint or a past-due unclaimed retry never rest, and a scheduled step retry caps the rest. MJServer reads the cap from `mj.config` `taskGraphDispatcher.idleGraphMaxBackoffSeconds` or `MJ_TASK_GRAPH_IDLE_MAX_BACKOFF_SECONDS`; in an `api`/`worker` deployment it also bounds how late user actions are seen. In production the per-poll `MJ: Tasks WHERE ParentID=…` read of long-waiting graphs was most of the database's load.
