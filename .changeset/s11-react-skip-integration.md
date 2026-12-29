---
"@memberjunction/core": minor
"@memberjunction/interactive-component-types": minor
"@memberjunction/ui-primitives-core": minor
"@memberjunction/display-core": minor
"@memberjunction/react-runtime": minor
"@memberjunction/react-linter": minor
"@memberjunction/ng-react": minor
---

Integrate L1R/L2R/L3R React & Skip TSX display support: auto-inject `props.primitives` and `props.displays` (all 13 pure display widgets plus `DataViewer`, `UserViewViewer`, and `QueryViewer`) across in-realm and iframe sandboxes, add `utilities.queries`, `utilities.views.SearchViews`, and policy-gated in-realm `utilities.ops` mirrored through `BridgeHostDispatcher` with FLS enforcement, derive TSX Gate G8 contracts directly from `ui-primitives-core` and `display-core` `ai-declarations.d.ts`, and replace forked generic TSX `user-view-viewer`, `kanban-board`, and `pivot-matrix` implementations with thin wrappers over `props.displays`.
