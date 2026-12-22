---
"@memberjunction/ng-tabstrip": patch
---

Ensure `MJTabBodyComponent` drives its own change detection when `TabVisible` updates so `mj-tab-strip` no longer triggers Angular `NG0100` on `[hidden]` in dev mode.
