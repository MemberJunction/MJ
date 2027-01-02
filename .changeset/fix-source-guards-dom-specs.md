---
"@memberjunction/ng-projects": patch
"@memberjunction/projects-core": patch
"@memberjunction/ng-inbox-workspace": patch
---

Relocate `.dom.test.ts` specs out of `__tests__/` beside their source files in `@memberjunction/ng-projects` and `@memberjunction/projects-core`, add component DOM specs for `ProjectPillComponent` and `ProjectCardComponent` to satisfy the Angular Generic DOM coverage ratchet (`<= 134`), and replace `as never` test doubles in `@memberjunction/ng-inbox-workspace` with strongly typed capability and channel-context fixtures.
