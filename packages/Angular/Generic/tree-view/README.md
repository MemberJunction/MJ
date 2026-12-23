# @memberjunction/ng-tree-view

Pure `L1A` standalone Angular TreeView widget with WAI-ARIA tree keyboard navigation and canonical `MJCancellableEventArgs` events. Zero `@memberjunction/core` and zero `@angular/router` dependencies.

## Features

- Single and multi-selection modes (`SelectionMode`, `SelectableTypes`), configurable default expansion (`DefaultExpansion`), icons, descriptions, and badges.
- Full WAI-ARIA `tree` / `treeitem` keyboard navigation (`ArrowUp`, `ArrowDown`, `ArrowLeft`, `ArrowRight`, `Home`, `End`, `Enter`, `Space`).
- Built-in filtering (`Filter()`, `ResetFilter()`), expand/collapse all toolbar, and `ng-template` slots (`NodeTemplate`, `EmptyTemplate`, `LoadingTemplate`).
- Semantic `--mj-display-*` tokens and `prefers-reduced-motion` support.

## Usage

```html
<mj-tree-view
  [Nodes]="nodes"
  [SelectionMode]="'single'"
  [ShowExpandCollapseAll]="true"
  (BeforeNodeSelect)="onBeforeSelect($event)"
  (AfterNodeSelect)="onAfterSelect($event)"
  (BeforeNodeExpand)="onBeforeExpand($event)">
</mj-tree-view>
```

## Cancelable Events (`MJCancellableEventArgs`)

`BeforeNodeSelect`, `BeforeNodeDeselect`, `BeforeNodeExpand`, `BeforeNodeCollapse`, `BeforeNodeClick`, `BeforeKeyboardNavigate` — each paired with an `After*` event.

## Imperative API (`@ViewChild(TreeViewComponent)`)

`GetSelectedNodes()`, `GetSelectedIDs()`, `SelectItems()`, `ClearSelection()`, `ExpandAll()`, `CollapseAll()`, `ExpandToNode()`, `FindNode()`, `FindNodes()`, `Filter()`, `ResetFilter()`, `GetState()`, `ApplyState()`.
