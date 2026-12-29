---
"@memberjunction/desktop-app": patch
"@memberjunction/pii-local-gliner": patch
"@memberjunction/pii-presidio": patch
---

Fix two pre-existing `next` CI checks: wait for the post-check policy refresh to complete before asserting manual `UpdateCheck` in `desktop-hardening-cs2.test.ts`, and remove unused internal `@memberjunction/*` `peerDependencies` from `@memberjunction/pii-local-gliner` and `@memberjunction/pii-presidio` so `check:peer-deps` passes.
