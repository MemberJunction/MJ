---
"@memberjunction/diagram-core": patch
"@memberjunction/ng-flow-editor": patch
"@memberjunction/global": patch
---

Extract the Visio/Lucidchart obstacle-avoiding orthogonal routing engine, label-aware hierarchical auto-layout, viewport fit math, and deep-cloning undo/redo history from `@memberjunction/ng-flow-editor` into the new framework-agnostic L0/L1 `@memberjunction/diagram-core` package (`@memberjunction/diagram-core` + `@memberjunction/diagram-core/dom` + semantic token `diagram-canvas.css`), adding curved/straight routers, spatial route caching, alignment/distribution/snap guides, swimlanes/groups, and SVG/Mermaid/JSON export. Expose a generic `<mj-diagram-canvas>` Angular wrapper in `@memberjunction/ng-flow-editor` and delegate all flow-editor routing, layout, viewport, and history services cleanly to `@memberjunction/diagram-core`.
