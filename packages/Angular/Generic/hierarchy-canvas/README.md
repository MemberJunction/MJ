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
