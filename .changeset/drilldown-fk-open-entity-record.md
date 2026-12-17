---
"@memberjunction/ng-entity-viewer": patch
---

Fix foreign-key links in chart, pivot, map and tag-cloud drill-down grids doing nothing when clicked. `<mj-drilldown-tabs-pane>` now forwards the inner grid's `(ForeignKeyClick)` as `OpenRelatedRecordRequested`, and each hosting renderer re-emits it as `OpenRelatedRecordRequested`, so EntityViewer → ViewPart / ViewWorkspace opens the related record (e.g. a Person or Organization from a pie-slice drill-down on a dashboard).

`IViewRenderer` gains the PascalCase `OpenRelatedRecordRequested` output, and `GridViewRendererComponent` now emits on it. The camelCase `openRelatedRecordRequested` is kept as a `@deprecated` alias on `IViewRenderer` and `GridViewRendererComponent`, and EntityViewer still honors it from external renderer plug-ins. A renderer that exposes one emitter under both names is subscribed once.
