---
"@memberjunction/task-graph": patch
---

`TaskGraphDispatcher` no longer reads and parses the `InputPayload` of every graph that settled in the last 24 hours on every poll pass. The rescue for graphs that reached terminal without settling now runs on the reconcile timer (and, as before, in the wide startup sweep) and queues what it finds for the next pass, so a pass's cost scales with open work rather than recent throughput. Graphs this instance is mid-retry on are still reviewed every pass.
