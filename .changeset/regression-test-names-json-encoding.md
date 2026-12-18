---
"@memberjunction/cli": patch
---

Encode regression `TEST_NAMES` as a JSON string array across `mj test regression up`, the test-runner entrypoints, and the regression lanes so test names containing commas no longer fail test selection.
