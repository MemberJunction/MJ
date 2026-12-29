---
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-dashboard-viewer": patch
"@memberjunction/ng-artifacts": patch
"@memberjunction/ng-dashboards": patch
---

Add permission-aware hybrid semantic + keyword discovery helper and reusable `<mj-view-query-picker>` L3A component filtering User Views via `ResourcePermissionEngine` (`MJ: Resource Permissions`, `ResourceType = 'User Views'`) + owner + `IsShared` + entity `Read` permission and Queries via `Status === 'Approved'` + `UserHasRunPermissions`, merged with reciprocal-rank fusion (RRF). Wire into dashboard viewer config panels and add-panel dialog, Docs/Sheets/Slides universal embed picker, Data Explorer Views Library, and Query Browser with WCAG 2.1 AA combobox/listbox navigation and restricted-user test coverage.
