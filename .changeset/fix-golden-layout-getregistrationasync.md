---
"@memberjunction/ng-dashboard-viewer": patch
---

Fix two Golden Layout bugs in `@memberjunction/ng-dashboard-viewer`:

1. Resolve dashboard part and config panel classes via `MJGlobal.Instance.ClassFactory.GetRegistrationAsync(...)` (`reg?.SubClass`) instead of `CreateInstanceAsync(...)` in `DashboardViewerComponent`, `EditPartDialogComponent`, and `AddPanelDialogComponent`, preventing Angular `NG0203` errors when mounting components that use `inject()` field initializers (such as `ComponentPartComponent`) on Golden Layout.
2. Check `LayoutConfig.isResolved(savedLayout)` in `GoldenLayoutWrapperService.buildLayoutConfig` before calling `LayoutConfig.fromResolved(savedLayout)` so unresolved `LayoutConfig` trees (with string sizes such as `'52%'` and no `resolved: true`) load directly without crashing in Golden Layout's `formatSize()`.
