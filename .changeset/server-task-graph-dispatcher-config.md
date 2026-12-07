---
"@memberjunction/server": patch
---

`mj.config.cjs` `taskGraphDispatcher.maxConcurrentTasks` and `pollIntervalSeconds` now reach the task-graph dispatcher MJServer starts; unset keys keep its defaults (5 concurrent steps, 5s poll). A host with long durable steps can give short ones room instead of queueing them behind the long ones.
