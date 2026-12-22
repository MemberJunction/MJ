---
"@memberjunction/ng-map": patch
"@memberjunction/ng-map-view": patch
"@memberjunction/ng-cluster-scatter": patch
"@memberjunction/ng-clustering": patch
"@memberjunction/ng-timeline": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/codegen-lib": patch
"@memberjunction/ng-tree-view": patch
"@memberjunction/ng-hierarchy-canvas": patch
"@memberjunction/ng-hierarchy-tree": patch
"@memberjunction/ng-core-entity-forms": patch
---

Extract pure zero-MJ L1A Angular display widgets (`ng-map`, `ng-cluster-scatter`, `ng-timeline`, `ng-tree-view`, `ng-hierarchy-canvas`) with canonical `MJCancellableEventArgs` events, strict PascalCase APIs, zero `any`, `TemplateRef` slots, and WCAG 2.1 AA keyboard and screen-reader table accessibility. Refactor `ng-map-view`, `ng-clustering`, and `ng-hierarchy-tree` into thin L2A wrappers, and upgrade all 15 hierarchy form panels in `core-entity-forms` with persisted orientation and zoom support.
