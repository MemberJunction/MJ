---
"@memberjunction/core-entities": patch
"@memberjunction/integration-test-suite": patch
---

Wait for saved view deletion to finish before reporting success or refreshing permissions. Return the provider's actual result, pass through deletion options, and verify that the original view ID disappears from the engine after a successful delete.
