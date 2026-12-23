# @memberjunction/ng-calendar

Pure `L1A` standalone Angular calendar wrapping `@memberjunction/display-core`'s `CalendarPlacementEngine`. Zero `@memberjunction/core` and zero `@angular/router` dependencies.

## Features

- Month, week, day, and agenda modes (`Mode`) with optional mini-month navigator (`ShowMiniMonth`) and color legend (`ShowColorLegend`).
- Drag-to-reschedule (`AllowDragReschedule`), resize (`AllowResize`), quick create (`EnableQuickCreate`), and overflow popover lanes (`MaxVisibleLanes`).
- Full keyboard navigation across calendar cells and events with semantic `--mj-display-*` tokens.
- `ng-template` slots: `EventTemplate`, `AgendaItemTemplate`, `ToolbarTemplate`, `EmptyStateTemplate`.

## Usage

```html
<mj-calendar
  [Records]="events"
  [StartField]="'StartDate'"
  [EndField]="'EndDate'"
  [TitleField]="'Title'"
  [Mode]="'month'"
  [AllowDragReschedule]="true"
  (BeforeEventMove)="onBeforeMove($event)"
  (AfterEventMove)="onAfterMove($event)"
  (BeforeQuickCreate)="onBeforeCreate($event)">
</mj-calendar>
```

## Cancelable Events (`MJCancellableEventArgs`)

`BeforeDateNavigate`, `BeforeModeChange`, `BeforeEventSelect`, `BeforeEventMove`, `BeforeEventResize`, `BeforeQuickCreate` — each paired with an `After*` event.

## Imperative API (`@ViewChild(MJCalendarComponent)`)

`Previous()`, `Next()`, `Today()`, `JumpToDate()`, `ShiftMiniMonth()`, `SetMode()`, `SelectEvent()`, `ClearSelection()`, `MoveEventByDays()`, `ResizeEventByDays()`, `Refresh()`, `ToggleMiniMonth()`, `GetState()`, `ApplyState()`.

<!-- WIDGET_KEYBOARD_MAP:START -->
## Accessibility & Keyboard Navigation (WCAG 2.1 AA)

- **Root Role:** `region` · **Collection Role:** `grid` · **Item Role:** `gridcell`

| Key / Control | Action |
| --- | --- |
| `ArrowLeft / ArrowRight` | Move focus by one day |
| `ArrowUp / ArrowDown` | Move focus by one week (month view) or one time slot (week/day view) |
| `Home / End` | Jump to start or end of the current week |
| `PageUp / PageDown` | Navigate to previous or next month/period |
| `Enter` | Open event edit dialog (move/resize via date/time inputs) or quick-create on empty day |
| `+N more button` | Open accessible overflow popover listing all events on that day |
| `Escape` | Close overflow popover or event edit dialog and restore focus |

<!-- WIDGET_KEYBOARD_MAP:END -->

## Keyboard Navigation

<!-- MJ_KEYBOARD_MAP_START -->
| Key / Control | Action |
| --- | --- |
| `ArrowLeft / ArrowRight` | Move focus by one day |
| `ArrowUp / ArrowDown` | Move focus by one week (month view) or one time slot (week/day view) |
| `Home / End` | Jump to start or end of the current week |
| `PageUp / PageDown` | Navigate to previous or next month/period |
| `Enter` | Open event edit dialog (move/resize via date/time inputs) or quick-create on empty day |
| `+N more button` | Open accessible overflow popover listing all events on that day |
| `Escape` | Close overflow popover or event edit dialog and restore focus |
<!-- MJ_KEYBOARD_MAP_END -->
