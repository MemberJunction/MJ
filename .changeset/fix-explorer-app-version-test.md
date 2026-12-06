---
"@memberjunction/ng-explorer-app": patch
---

Compare `@memberjunction/ui-primitives-core` dependency version against `package.json`'s own `version` in `explorer-app.test.ts` instead of a hardcoded `6.3.0-edge.2` string so version bumps on `next` do not break the unit test.
