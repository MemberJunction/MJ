---
"@memberjunction/ng-graph-view": patch
"@memberjunction/ng-kanban": patch
"@memberjunction/ng-charts": patch
"@memberjunction/ng-word-cloud": patch
"@memberjunction/ng-pagination": patch
"@memberjunction/ng-filter-builder": patch
"@memberjunction/ng-dashboards": patch
---

Upgrade `ng-graph-view` and polish `ng-kanban`, `ng-charts`, `ng-word-cloud`, `ng-pagination`, and `ng-filter-builder` to pure zero-MJ, zero-global `L1A` widgets powered by `@memberjunction/display-core`:

- Drop `@memberjunction/global` from `ng-graph-view` and `ng-kanban`, and drop `@memberjunction/core` from `ng-charts` and `ng-filter-builder`, declaring `"mjUILayer": "L1A"` on all six packages.
- Standardize `Before*`/`After*` events onto canonical L0 `MJCancellableEventArgs` / `MJEventArgs` with synchronous cancellation support and uniform imperative APIs (`Refresh`, `GetState`, `ApplyState`, export, selection/navigation helpers).
- Wire `@memberjunction/display-core` `GraphLayoutEngine` (all four layouts + N-hop neighborhood filtering + cycle/component stats) into `ng-graph-view` and refactor KnowledgeHub `SemanticGraphExplorerComponent` onto the upgraded upstream `L1A` contract.
- Add WCAG 2.1 AA accessibility across all six widgets: keyboard navigation equivalents, screen-reader fallback data tables (Graph, Chart, WordCloud), ARIA landmarks/roles, polite `aria-live` announcements, and `prefers-reduced-motion` support.
- Add missing READMEs for `ng-kanban` and `ng-pagination`, and update `ng-graph-view` documentation.
