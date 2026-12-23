# @memberjunction/ng-kanban

Pure `L1A` generic Kanban board component for Angular applications. Zero `@memberjunction/core`, zero `@memberjunction/global`, and zero `@angular/router` dependencies — aligned to `@memberjunction/display-core`'s `KanbanBoardStateMachine` and canonical `MJCancellableEventArgs` / `MJEventArgs` hierarchy.

## Features

- Drag-and-drop card moves across columns and horizontal swimlanes with full keyboard equivalents (`ArrowLeft` / `ArrowRight` to move across columns, `ArrowUp` / `ArrowDown` to move focus between cards, `Enter` to activate, `Space` to toggle selection).
- Collapsible columns (44px vertical rails) and collapsible swimlanes.
- WIP limits with at-limit and over-limit status banners, plus column/swimlane summary metrics.
- Multi-select checkboxes with `Shift+click` range selection.
- Inline quick-add card composer with cancelable `BeforeQuickAdd` / `AfterQuickAdd` events.
- Full `ng-template` customization slots (`#cardTemplate`, `#cardBadgesTemplate`, `#columnHeaderTemplate`, `#columnFooterTemplate`, `#emptyColumnTemplate`).
- 100% `--mj-*` semantic design tokens and WCAG 2.1 AA compliance (`aria-live="polite"` announcements, `aria-describedby` keyboard help, `prefers-reduced-motion`).

## Usage

```html
<mj-kanban-board
  [Columns]="Columns"
  [Cards]="Cards"
  [Swimlanes]="Swimlanes"
  [EnableSelection]="true"
  [EnableQuickAdd]="true"
  (BeforeCardMove)="OnBeforeCardMove($event)"
  (AfterCardMove)="OnAfterCardMove($event)"
  (QuickAdd)="OnQuickAdd($event)">
</mj-kanban-board>
```

## Cancelable Events (`MJCancellableEventArgs`)

| Event | Type | Cancelable |
| --- | --- | --- |
| `BeforeCardMove` | `KanbanBeforeCardMoveEvent<T>` | Yes (`Cancel = true` vetoes move) |
| `AfterCardMove` | `KanbanAfterCardMoveEvent<T>` | No |
| `BeforeQuickAdd` | `KanbanBeforeQuickAddEvent` | Yes (`Cancel = true` vetoes add) |
| `AfterQuickAdd` | `KanbanQuickAddEvent` | No |
| `BeforeColumnCollapse` | `KanbanBeforeColumnCollapseEvent` | Yes (`Cancel = true` vetoes toggle) |
| `BeforeSwimlaneCollapse` | `KanbanBeforeSwimlaneCollapseEvent` | Yes (`Cancel = true` vetoes toggle) |

## Imperative API (`@ViewChild(MjKanbanBoardComponent)`)

- `MoveCard(cardID, toColumn, toSwimlane?)` — move a card programmatically through cancelable `BeforeCardMove` / `AfterCardMove`.
- `SelectCards(ids)` / `ClearSelection()` — update selection state programmatically.
- `ExpandAll()` / `CollapseAll()` — expand or collapse all columns and swimlanes.
- `Refresh()` — trigger change detection refresh.
- `GetState()` / `ApplyState(state)` — serialize or restore selected IDs and collapse states.

<!-- WIDGET_KEYBOARD_MAP:START -->
## Accessibility & Keyboard Navigation (WCAG 2.1 AA)

- **Root Role:** `region` · **Collection Role:** `list` · **Item Role:** `listitem`

| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown` | Move focus between cards inside the current column (or reorder while grabbed) |
| `ArrowLeft / ArrowRight` | Move focus between columns (or target column while grabbed) |
| `Home / End` | Jump to first or last card in the current column |
| `Space (on Grab control)` | Pick up card for keyboard move; press Space again to drop into target column |
| `Escape` | Cancel active keyboard drag or close Move-to-column menu and restore focus |
| `Move to column control` | Single-step menu to move card to any column with identical BeforeCardMove validation |
| `Enter` | Activate the focused card |

<!-- WIDGET_KEYBOARD_MAP:END -->

## Keyboard Navigation

<!-- MJ_KEYBOARD_MAP_START -->
| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown` | Move focus between cards inside the current column (or reorder while grabbed) |
| `ArrowLeft / ArrowRight` | Move focus between columns (or target column while grabbed) |
| `Home / End` | Jump to first or last card in the current column |
| `Space (on Grab) / M` | Pick up card and drop into target column with Space (Escape cancels), or press M to focus Move-to-column menu |
| `Escape` | Cancel active keyboard drag or close Move-to-column menu and restore focus |
| `Move to column control` | Single-step menu to move card to any column with identical BeforeCardMove validation |
| `Enter` | Activate the focused card |
<!-- MJ_KEYBOARD_MAP_END -->
