# @memberjunction/ng-hierarchy-canvas

Pure `L1A` standalone Angular interactive hierarchy & org-chart canvas powered by `@memberjunction/display-core`. Zero `@memberjunction/core`, zero `EntityInfo`, and zero `@angular/router` dependencies.

## Features

- Multiple layouts (`Orientation`): top-down org chart, left-to-right taxonomy, and compact radial.
- Live search with ancestor expansion (`Search()`), subtree focus (`SetFocusRoot()`), zoom/pan (`ZoomIn()`, `ZoomOut()`, `FitToView()`), and cancelable drag-to-reparent (`AllowDragDropReparent`).
- Full keyboard reparenting (`StartKeyboardMove()`, `CancelKeyboardMove()`), accessible table alternative (`ShowDataTableAlternative`), and SVG export (`ExportAsSVG()`).
- `ng-template` slots: `NodeTemplate`, `NodeActionsTemplate`, `DetailDrawerTemplate`, `ToolbarActionsTemplate`, `EmptyTemplate`, `LoadingTemplate`.

## Usage

```html
<mj-hierarchy-canvas
  [Nodes]="nodes"
  [Orientation]="'top-to-bottom'"
  [AllowDragDropReparent]="true"
  [ShowSearch]="true"
  (BeforeNodeReparent)="onBeforeReparent($event)"
  (AfterNodeReparent)="onAfterReparent($event)">
</mj-hierarchy-canvas>
```

## Cancelable Events (`MJCancellableEventArgs`)

`BeforeNodeSelect`, `BeforeNodeExpand`, `BeforeNodeCollapse`, `BeforeNodeReparent`, `BeforeFocusChange` — each paired with an `After*` event.

## Imperative API (`@ViewChild(HierarchyCanvasComponent)`)

`Refresh()`, `SetOrientation()`, `ExpandAll()`, `CollapseAll()`, `ExpandNode()`, `CollapseNode()`, `ToggleNodeExpansion()`, `ExpandToNode()`, `SetFocusRoot()`, `ResetFocus()`, `SelectItems()`, `ClearSelection()`, `Search()`, `ClearSearch()`, `ZoomIn()`, `ZoomOut()`, `SetZoomLevel()`, `FitToView()`, `ResetViewport()`, `CenterOnNode()`, `ReparentNode()`, `StartKeyboardMove()`, `CancelKeyboardMove()`, `ToggleAccessibleTable()`, `ExportAsSVG()`, `GetState()`, `ApplyState()`.

<!-- WIDGET_KEYBOARD_MAP:START -->
## Accessibility & Keyboard Navigation (WCAG 2.1 AA)

- **Root Role:** `region` · **Collection Role:** `tree` · **Item Role:** `treeitem`

| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown` | Move focus to previous or next visible tree node (preserved across tree, org-chart, and radial layouts) |
| `ArrowRight` | Expand collapsed node, or move to its first child if already expanded |
| `ArrowLeft` | Collapse expanded node, or move to its parent node |
| `Home / End` | Jump to first or last visible tree node |
| `A-Z / 0-9` | Type-ahead focus jump to matching visible node |
| `Space (when reparent enabled)` | Pick up node for keyboard reparent; arrows choose target parent; Space drops; Escape cancels |
| `Move to picker` | Direct parent selection menu invoking identical BeforeNodeReparent validation |
| `Enter` | Activate or select the focused node |

<!-- WIDGET_KEYBOARD_MAP:END -->

## Keyboard Navigation

<!-- MJ_KEYBOARD_MAP_START -->
| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown` | Move focus to previous or next visible tree node (preserved across tree, org-chart, and radial layouts) |
| `ArrowRight` | Expand collapsed node, or move to its first child if already expanded |
| `ArrowLeft` | Collapse expanded node, or move to its parent node |
| `Home / End` | Jump to first or last visible tree node |
| `A-Z / 0-9` | Type-ahead focus jump to matching visible node |
| `Shift+Space / Space / M` | Shift+Space picks up node, arrows choose target parent, Space drops, Escape cancels; M opens Move-to parent dialog |
| `Move to picker` | Direct parent selection menu invoking identical BeforeNodeReparent validation |
| `Enter` | Activate or select the focused node |
<!-- MJ_KEYBOARD_MAP_END -->
