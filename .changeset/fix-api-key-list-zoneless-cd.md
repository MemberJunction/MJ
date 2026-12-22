---
"@memberjunction/ng-dashboards": patch
---

Fix `APIKeyListComponent` hanging on "Loading API keys..." in zoneless Angular mode by invoking `ChangeDetectorRef.markForCheck()` when `LoadKeys()` and `ApplyFilters()` complete, and mark view dirty on view/dialog state transitions in `APIKeysResourceComponent`.
