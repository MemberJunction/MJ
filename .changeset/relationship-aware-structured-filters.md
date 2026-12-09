---
"@memberjunction/core": patch
"@memberjunction/ng-filter-builder": patch
---

Harden `CompositeFilter.Evaluate` to fail closed on unrecognized filter node objects and non-`Date` plain object values, invalidate `LocalCacheManager` cache slots on maintenance errors or unrecognized structured filter nodes, and fix `@memberjunction/ng-filter-builder` to memoize `EffectiveFields` and respond to canonical PascalCase `[Filter]` and `[Sources]` input changes.
