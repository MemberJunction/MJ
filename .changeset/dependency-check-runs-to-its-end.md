---
"@memberjunction/mobile-app": patch
---

Declare `rxjs` in the mobile app, whose Metro configuration resolves it for the bundle. The required check "Detect missing and unused dependencies" now runs to its end: Knip may use 12 GB of memory, the check fails when Knip does not finish, and it also runs when a pull request changes only JavaScript files, `knip.json` or the workflow.
