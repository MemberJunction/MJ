---
"@memberjunction/ng-ui-components": patch
"@memberjunction/ng-entity-relationship-diagram": patch
"@memberjunction/ng-dashboards": patch
---

Fix the Entity Admin ERD full-height layout regression inside Admin → Data & Schema by propagating flex-column height sizing through `.admin-content-surface`, `EntityAdminDashboardComponent`, `ERDCompositeComponent`, and `MJEntityERDComponent`, and add opt-in desktop drag-to-resize and collapse/expand support to `MJLeftNavComponent` and `BaseAdminContainerComponent` persisted per user via `UserInfoEngine`.
