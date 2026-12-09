---
"@memberjunction/ng-explorer-core": patch
"@memberjunction/ng-base-application": patch
---

Fix browser tab hang after saving an existing entity record in the records region. `TabContainerComponent.reloadRecordsTabIfResourceChanged()` now compares record IDs with `TabContainerComponent.IsSameRecordId()` instead of raw string inequality, and `IsSameRecordId()` compares case-insensitively so bare vs. `ID|<uuid>` and lowercase vs. uppercase UUIDs returned after save do not trigger an infinite detach/reattach microtask loop. `WorkspaceStateManager.UpdateTabTitle()` and `TabContainerComponent.updateTabTitleFromResource()` also short-circuit when the tab title is unchanged to avoid redundant workspace configuration emissions.
