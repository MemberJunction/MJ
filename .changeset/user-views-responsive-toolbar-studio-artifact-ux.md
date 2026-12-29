---
"@memberjunction/ng-resource-permissions": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-artifacts": patch
---

Improve responsive UX across User Views and Data Explorer:

- Add CSS container-query responsive toolbar layout (`grid-toolbar`, `entity-viewer`, `workspace-toolbar`) with `white-space: nowrap` and progressive compact breakpoints so grid toolbar buttons and Recycle Bin chips never wrap onto multiple lines at narrow widths.
- Redesign `ResourcePermissionsComponent` with a horizontal CSS Grid add-permission bar, filterable User/Role dropdowns, pill badges, a polished empty state, `DirtyChange` tracking, and `try/finally` loading-state cleanup in `SavePermissions()` (fixing `NG0100` in `ngAfterViewInit`).
- Polish View Studio tabs (Sorting, Sharing, Properties, Display, and footer Chat-FAB clearance) so `Apply Access Changes` only appears when permission edits are dirty and every tab shares consistent card chrome.
- Deduplicate and compact inline `DataArtifactViewerComponent` User View chrome via container queries (`artifact-view`) and `EntityViewerConfig` grid-toolbar overrides, eliminating duplicate Recycle Bin, Refresh, and row-count bars in narrow Chat artifact panes while preserving full labels on wide displays.
- Refresh all 10 User Views guide screenshots under a generic demo user account.
