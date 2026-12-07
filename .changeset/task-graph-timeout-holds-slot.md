---
"@memberjunction/task-graph": patch
---

A step that outlives `policy.timeoutSeconds` keeps its concurrency slot until its body stops running, and `Stop()` waits for such bodies up to its drain deadline. The runners cannot be cancelled, so the body keeps running after the step is recorded `Failed` with `TIMEOUT`; it now counts against `MaxConcurrentTasks`, and the step's error message says its effects may still land.
