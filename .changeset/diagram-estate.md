---
"@memberjunction/diagram-core": patch
"@memberjunction/display-core": patch
"@memberjunction/ng-entity-relationship-diagram": patch
"@memberjunction/ng-hierarchy-canvas": patch
"@memberjunction/ng-hierarchy-tree": patch
"@memberjunction/ng-data-viewer": patch
"@memberjunction/ng-core-entity-forms": patch
"@memberjunction/ng-dashboards": patch
---

Delegate Hierarchy Canvas TB/LR placement, explicit Department/Division group sizing (`AutoSizeDiagramGroups`), orthogonal link routing (`ComputeDiagramRoutes`), viewport pan/zoom/fit math, and concrete SVG / browser Canvas 2D PNG exports in `@memberjunction/display-core` and `@memberjunction/ng-hierarchy-canvas` to `@memberjunction/diagram-core` while preserving radial/focus semantics, public Angular `@Input`/`@Output` compatibility, cancelable drag/keyboard reparenting, and Explorer ERD & hierarchy consumer contracts (`@memberjunction/ng-hierarchy-tree`, `@memberjunction/ng-data-viewer`, `@memberjunction/ng-core-entity-forms`, `@memberjunction/ng-dashboards`).
