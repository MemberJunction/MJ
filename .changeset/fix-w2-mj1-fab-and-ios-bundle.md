---
"@memberjunction/ng-pagination": patch
"@memberjunction/ng-dashboards": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/mobile-app": patch
---

Keep the Data Explorer next-page control clear of the floating chat bubble, and trim two duplicated graphs out of the mobile Hermes bundle.

`mj-pagination` reads `--mj-pagination-padding-right`, which defaults to `--mj-space-3`, so grids and modals that do not set it stay compact. Data Explorer sets the variable on the entity canvas: the desktop inset is the bubble's right margin plus its diameter plus a small gap, and only while the record drawer is closed (the drawer already covers that corner). At 768px and below the split pane stacks, so the smaller phone bubble's inset applies whether or not the drawer is open. The sticky grid totals bar uses the same variable. The pager wraps instead of clipping when the inset and the controls no longer fit on one line.

The iOS Hermes entry already includes the ADR-3 entity trim. Two further cuts stay on the existing diet: `rxjs` and `rxjs/operators` both resolve to the esm5 entry (the cjs operator graph was a second copy of the same Observable), and `@memberjunction/viewing-core` modules that MobileApp does not call — pulled in only by the package barrel's `export *` — resolve to an empty ESM module. `FieldFormatterCore`, `ViewerQueryPlanner`, and the two modules they import stay intact. The package specifier itself is not stubbed.
