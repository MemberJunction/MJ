---
"@memberjunction/ng-gantt": patch
"@memberjunction/ng-entity-viewer": patch
"@memberjunction/ng-tasks": patch
"@memberjunction/ng-explorer-app": patch
"mj_explorer": patch
---

Replace `dhtmlx-gantt` (`GPL-2.0`) completely with a 100% MJ-owned pure L0/L1A `<mj-gantt-chart>` component powered by `@memberjunction/display-core`. Adds virtualized split-pane WBS treegrid, deterministic CPM critical path highlighting, summary brackets, diamond milestones, baselines with variance badges, `FS`/`SS`/`FF`/`SF` Bezier dependency arrows, Today marker, working calendar shading, resource load / over-allocation strip, cancelable `MJCancellableEventArgs` lifecycle events, full keyboard editing equivalents, ARIA treegrid + screen-reader schedule table alternative, SVG/PNG/CSV/JSON export, and semantic `--mj-*` design tokens. Migrates `@memberjunction/ng-tasks` to `<mj-gantt-chart>` and drops `dhtmlx-gantt` from `MJExplorer` and `ng-explorer-app`.
