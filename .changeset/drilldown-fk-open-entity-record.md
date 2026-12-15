---
"@memberjunction/ng-entity-viewer": patch
---

Fix foreign-key links in chart, pivot, map and tag-cloud drill-down grids doing nothing when clicked. `<mj-drilldown-tabs-pane>` now forwards the inner grid's `(ForeignKeyClick)` as `OpenRelatedRecordRequested`, and each hosting renderer re-emits it as `openRelatedRecordRequested`, so EntityViewer → ViewPart / ViewWorkspace opens the related record (e.g. a Person or Organization from a pie-slice drill-down on a dashboard).
