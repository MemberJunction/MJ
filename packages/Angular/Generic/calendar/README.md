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
