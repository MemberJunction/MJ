---
"@memberjunction/ai-core-plus": patch
"@memberjunction/ng-artifacts": patch
---

Move markdown document record-link parsing helpers into `@memberjunction/ai-core-plus` and share diagram PNG encoding from `@memberjunction/export-engine` so both `@memberjunction/ng-artifacts` and server-side messaging artifact exporters reuse the same implementations.
