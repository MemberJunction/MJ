---
"@memberjunction/ng-entity-viewer": patch
---

Resolve per-platform `PlatformSQL` `OrderBy` objects (`{ default, postgresql, sqlserver }`) using the active provider's database platform via `ResolvePlatformKey` instead of always returning `default` in `EntityDataGridComponent`. (#5813)
