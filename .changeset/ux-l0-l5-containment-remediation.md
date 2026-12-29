---
"@memberjunction/display-core": minor
"@memberjunction/display-react": minor
"@memberjunction/viewing-core": minor
"@memberjunction/ng-data-grid": minor
"@memberjunction/ng-pivot": minor
"@memberjunction/ng-card-gallery": minor
"@memberjunction/ng-calendar": minor
"@memberjunction/ng-tree-view": minor
"@memberjunction/ng-timeline": minor
"@memberjunction/ng-kanban": minor
"@memberjunction/ng-word-cloud": minor
"@memberjunction/ng-gantt": minor
"@memberjunction/ng-hierarchy-canvas": minor
"@memberjunction/ng-charts": minor
"@memberjunction/ng-graph-view": minor
"@memberjunction/ng-map": minor
"@memberjunction/ng-cluster-scatter": minor
"@memberjunction/ng-entity-viewer": minor
"@memberjunction/ng-query-viewer": minor
"@memberjunction/ng-trees": minor
"@memberjunction/react-display-showcase": minor
"@memberjunction/server-bootstrap-lite": minor
"mj_explorer": minor
---

Implement true L0 -> L1 -> thin L1A (Angular) & L1R (React) containment across all 14 display widgets and eliminate L3 split-brain:
- Lift all 14 production L1 controllers in `@memberjunction/display-core/dom` (real MIT `ag-grid-community` with full-width master-detail rows, `d3` Charts/Graph/Hierarchy `<foreignObject>` cards/Cluster Scatter, `leaflet` OpenStreetMap Map, Pure MJ Gantt, plus lifted `origin/next` Pivot/Cards/Calendar/Timeline/Kanban/TreeView/WordCloud) backed by one shared `--mj-*` token stylesheet (`@memberjunction/display-core/display-widgets.css`).
- Convert all 15 React `L1R` components (`@memberjunction/display-react`) and all 14 Angular `L1A` packages (`ng-*`) into pure containment shells over `@memberjunction/display-core/dom` with portal / `EmbeddedViewRef` slot projection and synchronous `MJCancellableEventArgs` bridging.
- Unify `<mj-entity-viewer>` (`DataViewerMode = "always"`, deleting 9 duplicate legacy view renderers) and `<mj-query-viewer>` (removing the hardcoded Grid bypass) onto the exact same `<mj-data-viewer> -> L1A -> L1 -> L0` path; delegate `<mj-tree>` to `<mj-tree-view>`; deduplicate all 5 remaining `viewing-core` engines onto `@memberjunction/display-core`.
