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

<!-- WIDGET_KEYBOARD_MAP:START -->
## Accessibility & Keyboard Navigation (WCAG 2.1 AA)

- **Root Role:** `region` · **Collection Role:** `tree` · **Item Role:** `treeitem`

| Key / Control | Action |
| --- | --- |
| `ArrowUp / ArrowDown` | Move focus to previous or next visible tree node |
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
| `ArrowUp / ArrowDown` | Move focus to previous or next visible tree node |
| `ArrowRight` | Expand collapsed node, or move to its first child if already expanded |
| `ArrowLeft` | Collapse expanded node, or move to its parent node |
| `Home / End` | Jump to first or last visible tree node |
| `A-Z / 0-9` | Type-ahead focus jump to matching visible node |
| `Shift+Space / Space / M` | Shift+Space picks up node, arrows choose target parent, Space drops, Escape cancels; M opens Move-to parent dialog |
| `Move to picker` | Direct parent selection menu invoking identical BeforeNodeReparent validation |
| `Enter` | Activate or select the focused node |
<!-- MJ_KEYBOARD_MAP_END -->
