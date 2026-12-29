---
"@memberjunction/task-graph": patch
"@memberjunction/integration-test-suite": patch
---

A task graph dispatcher that is stopped while it is claiming a task now returns that task to Pending straight away. Before, the task stayed claimed by the stopped instance, and no other instance could run it until the claim expired.
