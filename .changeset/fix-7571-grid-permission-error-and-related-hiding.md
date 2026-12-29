---
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-base-forms": patch
---

Distinguish permission/authorization refusals from transient server errors in `EntityDataGridComponent` (#7571): show an "Access denied" empty state with a lock icon, `warning` variant, a clear permission message, and no Retry button while preserving the raw error detail. Also hide `DisplayInForm` related-entity sections in `MjRecordFormContainerComponent` when the current user lacks `CanRead` permission on the related entity.
