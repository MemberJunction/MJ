---
"@memberjunction/core-entities": patch
---

Default `forwardPath` to `'IndexSeek'` in `WeightedPathFinder.test.ts`'s `makeRefEdge` helper so `vitest --typecheck` passes on tests that omit `forwardPath`.
