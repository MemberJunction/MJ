---
"@memberjunction/integration-test-suite": patch
---

Remove the synthetic agent runs created by IT74 after their task graphs are deleted. Verify each removal so a failed teardown can be retried without touching unrelated runs.
