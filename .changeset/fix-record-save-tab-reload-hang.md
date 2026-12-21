---
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-base-application": patch
---

Fix browser tab hang after saving an existing entity record. Adds `TabContainerComponent.IsSameRecordId()`, which treats a bare id and its `ID|<uuid>` URL-segment form as the same record and compares case-insensitively, and uses it in both `reloadRecordsTabIfResourceChanged()` (records region) and `syncTabsWithConfiguration()` (main layout) instead of raw string inequality, so the id rewritten by `ResourceRecordSaved()` no longer triggers an infinite detach/reattach microtask loop. `WorkspaceStateManager.UpdateTabTitle()` and `TabContainerComponent.updateTabTitleFromResource()` also short-circuit when the tab title is unchanged to avoid redundant workspace configuration emissions.
