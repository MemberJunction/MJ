---
'@memberjunction/integration-test-suite': patch
---

The AI cost check AC11 no longer fails when a prompt run completes between its two counts: it reads again until the count is steady.
