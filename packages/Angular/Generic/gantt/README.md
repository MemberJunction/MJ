# @memberjunction/ng-gantt

Pure `L1A` standalone Angular Gantt chart powered 100% by `@memberjunction/display-core`'s deterministic CPM, working-calendar, WBS rollup, baseline variance, and resource-load engines. **Zero `dhtmlx-gantt`**, zero third-party Gantt libraries, zero `@memberjunction/core`, and zero `@angular/router`.

## Features

- Virtualized split-pane: collapsible WBS task table (resizable columns & splitter) paired with SVG schedule bars and Bezier dependency arrows.
- Deterministic CPM critical path highlighting (`ShowCriticalPath`), `FS`/`SS`/`FF`/`SF` links with cascade `AutoSchedule`, baselines & variance badges (`ShowBaselines`), diamond milestones, Today marker, and resource-load strip (`ShowResourceLoad`).
- Zoom levels from Hour → Year plus `FitToView()`, interactive drag reschedule/resize, progress handle, and inline quick-add.
- Full keyboard editing equivalents, ARIA semantics, and screen-reader-friendly task navigation.

## Usage

```html
<mj-gantt-chart
  [Items]="tasks"
  [Links]="dependencies"
  [ShowCriticalPath]="true"
  [ShowBaselines]="true"
  [AutoSchedule]="true"
  (BeforeTaskReschedule)="onBeforeMove($event)"
  (AfterTaskReschedule)="onMoved($event)"
  (BeforeLinkCreate)="onBeforeLink($event)">
</mj-gantt-chart>
```

## Cancelable Events (`MJCancellableEventArgs`)

`BeforeZoomChange`, `BeforeGridResize`, `BeforeColumnResize`, `BeforeTaskReschedule`, `BeforeTaskResize`, `BeforeProgressChange`, `BeforeLinkCreate`, `BeforeLinkDelete`, `BeforeTaskSelect`, `BeforeTaskToggle`, `BeforeTaskAdd`, `BeforeExport` — each paired with an `After*` event.

## Imperative API (`@ViewChild(MjGanttChartComponent)`)

`Refresh()`, `FitToView()`, `ZoomIn()`, `ZoomOut()`, `SetZoomLevel()`, `ScrollToTask()`, `ScrollToToday()`, `ExpandAll()`, `CollapseAll()`, `ToggleTask()`, `SelectTask()`, `CreateLink()`, `DeleteLink()`, `AddQuickTask()`, `Export()`, `ToggleGridPane()`, `ToggleCriticalPath()`, `ToggleBaselines()`, `ToggleDependencies()`, `ToggleResourceLoad()`.

<!-- WIDGET_KEYBOARD_MAP:START -->
## Accessibility & Keyboard Navigation (WCAG 2.1 AA)

- **Root Role:** `region` · **Collection Role:** `treegrid` · **Item Role:** `row`

| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown` | Move focus between task rows in the WBS treegrid |
| `ArrowLeft / ArrowRight` | Collapse/expand summary tasks or move across task cells |
| `Home / End` | Jump to first or last visible task row |
| `Enter / E` | Open accessible Task Edit dialog to reschedule, resize, adjust progress, or edit predecessors |
| `Space` | Toggle task selection |
| `Escape` | Close task edit dialog or inline editor and restore focus to the task row |
| `Today / Zoom buttons` | Scroll to today or switch Day / Week / Month / Quarter scale |

<!-- WIDGET_KEYBOARD_MAP:END -->

## Keyboard Navigation

<!-- MJ_KEYBOARD_MAP_START -->
| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown` | Move focus between task rows in the WBS treegrid |
| `ArrowLeft / ArrowRight` | Collapse/expand summary tasks or move across task cells |
| `Home / End` | Jump to first or last visible task row |
| `Enter / E` | Open accessible Task Edit dialog to reschedule, resize, adjust progress, or edit predecessors |
| `Space` | Toggle task selection |
| `Escape` | Close task edit dialog or inline editor and restore focus to the task row |
| `Today / Zoom buttons` | Scroll to today or switch Day / Week / Month / Quarter scale |
<!-- MJ_KEYBOARD_MAP_END -->
