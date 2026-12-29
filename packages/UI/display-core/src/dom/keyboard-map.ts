/**
 * Single canonical keyboard shortcut and ARIA role specification for all 13 MJ Display Widgets (+ Tree).
 *
 * Consumed by:
 * - Automated DOM accessibility tests (Part 3 #1-4)
 * - Widget README keyboard tables (Part 3 #7)
 * - `guides/MJ_WIDGET_LIBRARY_GUIDE.html` documentation generator
 *
 * Zero DOM dependencies — safe to import from both L0 `@memberjunction/display-core`
 * and L1 `@memberjunction/display-core/dom`.
 */

/** Single keyboard interaction entry for documentation and automated verification. */
export interface WidgetKeyboardBinding {
  readonly Keys: string;
  readonly Action: string;
  readonly Context?: string;
}

/** Variant-specific keyboard specification (used for the 9 Chart variants). */
export interface WidgetVariantKeyboardSpec {
  readonly Variant: string;
  readonly Bindings: readonly WidgetKeyboardBinding[];
}

/** Canonical accessibility and keyboard contract for one display widget. */
export interface WidgetKeyboardSpec {
  readonly WidgetId: string;
  readonly DisplayName: string;
  readonly RootRole: string;
  readonly CollectionRole: string;
  readonly ItemRole: string;
  readonly SupportsTableToggle: boolean;
  readonly Bindings: readonly WidgetKeyboardBinding[];
  readonly VariantBindings?: readonly WidgetVariantKeyboardSpec[];
}

/** Authoritative keyboard & ARIA map for every display modality (Part 2 + Part 3 #7). */
export const WIDGET_KEYBOARD_MAP: Readonly<Record<string, WidgetKeyboardSpec>> = {
  grid: {
    WidgetId: 'grid',
    DisplayName: 'Data Grid',
    RootRole: 'region',
    CollectionRole: 'grid',
    ItemRole: 'row',
    SupportsTableToggle: false,
    Bindings: [
      { Keys: 'ArrowUp / ArrowDown / ArrowLeft / ArrowRight', Action: 'Move focus between grid cells and headers' },
      { Keys: 'Home / End', Action: 'Jump to first or last cell in the current row (Ctrl+Home/End for grid edges)' },
      { Keys: 'PageUp / PageDown', Action: 'Scroll grid by one page of rows' },
      { Keys: 'Enter / F2', Action: 'Activate row or begin inline cell editing when editable' },
      { Keys: 'Space', Action: 'Toggle row selection checkbox or expand/collapse detail panel' },
      { Keys: 'Escape', Action: 'Cancel active cell edit or close column menu and restore focus' },
      { Keys: 'M / Shift+F10 / Column menu', Action: 'Open column order and width dialog (Move left/right, width stepper)' },
    ],
  },
  cards: {
    WidgetId: 'cards',
    DisplayName: 'Card Gallery',
    RootRole: 'region',
    CollectionRole: 'list',
    ItemRole: 'listitem',
    SupportsTableToggle: false,
    Bindings: [
      { Keys: 'ArrowLeft / ArrowRight', Action: 'Move focus horizontally across cards in the visual row' },
      { Keys: 'ArrowUp / ArrowDown', Action: 'Move focus vertically across visual card rows' },
      { Keys: 'Home / End', Action: 'Jump to first or last card in the gallery' },
      { Keys: 'Space', Action: 'Toggle card selection (when selection is enabled)' },
      { Keys: 'Enter', Action: 'Activate the focused card' },
      { Keys: 'Tab', Action: 'Move to sibling controls inside the card or exit the card collection' },
    ],
  },
  kanban: {
    WidgetId: 'kanban',
    DisplayName: 'Kanban Board',
    RootRole: 'region',
    CollectionRole: 'list',
    ItemRole: 'listitem',
    SupportsTableToggle: false,
    Bindings: [
      { Keys: 'ArrowUp / ArrowDown', Action: 'Move focus between cards inside the current column (or reorder while grabbed)' },
      { Keys: 'ArrowLeft / ArrowRight', Action: 'Move focus between columns (or target column while grabbed)' },
      { Keys: 'Home / End', Action: 'Jump to first or last card in the current column' },
      { Keys: 'Shift+Space / M', Action: 'Shift+Space picks up card (arrows choose column, Space drops, Escape cancels); M focuses Move-to-column menu (Escape returns to card)' },
      { Keys: 'Escape', Action: 'Cancel active keyboard drag or close Move-to-column menu and restore focus' },
      { Keys: 'Move to column control', Action: 'Single-step menu to move card to any column with identical BeforeCardMove validation' },
      { Keys: 'Enter', Action: 'Activate the focused card' },
    ],
  },
  chart: {
    WidgetId: 'chart',
    DisplayName: 'Chart Display',
    RootRole: 'figure',
    CollectionRole: 'group',
    ItemRole: 'button',
    SupportsTableToggle: true,
    Bindings: [
      { Keys: 'ArrowLeft / ArrowRight', Action: 'Step across data marks within the active series (when click action attached)' },
      { Keys: 'ArrowUp / ArrowDown', Action: 'Switch series or step points depending on chart variant' },
      { Keys: 'Home / End', Action: 'Jump to first or last mark in the series' },
      { Keys: 'Enter / Space', Action: 'Select or drill into the focused data mark' },
      { Keys: 'Escape', Action: 'Dismiss active chart tooltip without moving focus' },
      { Keys: 'View as table button', Action: 'Toggle plain semantic HTML data table alternative' },
      { Keys: 'Legend buttons', Action: 'Toggle individual series visibility (aria-pressed)' },
      { Keys: 'Zoom In / Zoom Out / Reset buttons', Action: 'Keyboard zoom and viewport reset controls' },
    ],
    VariantBindings: [
      { Variant: 'bar', Bindings: [{ Keys: 'ArrowUp / ArrowDown', Action: 'Step across horizontal category bars' }, { Keys: 'ArrowLeft / ArrowRight', Action: 'Step across series within category' }] },
      { Variant: 'column', Bindings: [{ Keys: 'ArrowLeft / ArrowRight', Action: 'Step across vertical category columns' }, { Keys: 'ArrowUp / ArrowDown', Action: 'Step across series within category' }] },
      { Variant: 'line', Bindings: [{ Keys: 'ArrowLeft / ArrowRight', Action: 'Step chronologically along line points' }, { Keys: 'ArrowUp / ArrowDown', Action: 'Switch active series' }] },
      { Variant: 'area', Bindings: [{ Keys: 'ArrowLeft / ArrowRight', Action: 'Step along area points' }, { Keys: 'ArrowUp / ArrowDown', Action: 'Switch stacked/layered series' }] },
      { Variant: 'pie', Bindings: [{ Keys: 'ArrowLeft / ArrowRight', Action: 'Step clockwise / counter-clockwise around slices' }] },
      { Variant: 'donut', Bindings: [{ Keys: 'ArrowLeft / ArrowRight', Action: 'Step clockwise / counter-clockwise around donut slices' }] },
      { Variant: 'scatter', Bindings: [{ Keys: 'ArrowLeft / ArrowRight', Action: 'Step across points ordered by X value' }, { Keys: 'ArrowUp / ArrowDown', Action: 'Switch series' }] },
      { Variant: 'bubble', Bindings: [{ Keys: 'ArrowLeft / ArrowRight', Action: 'Step across bubbles ordered by X value' }, { Keys: 'ArrowUp / ArrowDown', Action: 'Switch series' }] },
      { Variant: 'combo', Bindings: [{ Keys: 'ArrowLeft / ArrowRight', Action: 'Step across categories' }, { Keys: 'ArrowUp / ArrowDown', Action: 'Toggle between bar and line series marks' }] },
    ],
  },
  pivot: {
    WidgetId: 'pivot',
    DisplayName: 'Pivot Table',
    RootRole: 'region',
    CollectionRole: 'treegrid',
    ItemRole: 'gridcell',
    SupportsTableToggle: false,
    Bindings: [
      { Keys: 'ArrowUp / ArrowDown / ArrowLeft / ArrowRight', Action: 'Move focus cell-by-cell across rows and columns' },
      { Keys: 'Home / End', Action: 'Jump to first or last cell in the current row' },
      { Keys: 'Enter / Space', Action: 'Expand/collapse grouped row headers or drill into aggregate cell' },
      { Keys: 'Reorder fields button', Action: 'Open accessible field configuration dialog to move fields between Rows, Columns, and Values' },
      { Keys: 'Escape', Action: 'Close field reorder dialog and restore focus' },
    ],
  },
  timeline: {
    WidgetId: 'timeline',
    DisplayName: 'Timeline',
    RootRole: 'region',
    CollectionRole: 'list',
    ItemRole: 'article',
    SupportsTableToggle: false,
    Bindings: [
      { Keys: 'ArrowUp / ArrowDown', Action: 'Move focus between chronological timeline entries (date announced first)' },
      { Keys: 'PageUp / PageDown', Action: 'Jump across multiple timeline entries or period groups' },
      { Keys: 'Home / End', Action: 'Jump to earliest or latest visible entry' },
      { Keys: 'Enter / Space', Action: 'Activate or toggle expansion of the focused timeline entry' },
      { Keys: 'Load more button', Action: 'Load additional entries when lazy-loaded/truncated' },
    ],
  },
  gantt: {
    WidgetId: 'gantt',
    DisplayName: 'Gantt Chart',
    RootRole: 'region',
    CollectionRole: 'treegrid',
    ItemRole: 'row',
    SupportsTableToggle: false,
    Bindings: [
      { Keys: 'ArrowUp / ArrowDown', Action: 'Move focus between task rows in the WBS treegrid' },
      { Keys: 'ArrowLeft / ArrowRight', Action: 'Collapse/expand summary tasks or move across task cells' },
      { Keys: 'Home / End', Action: 'Jump to first or last visible task row' },
      { Keys: 'Enter / E', Action: 'Open accessible Task Edit dialog to reschedule, resize, adjust progress, or edit predecessors' },
      { Keys: 'Space', Action: 'Toggle task selection' },
      { Keys: 'Escape', Action: 'Close task edit dialog or inline editor and restore focus to the task row' },
      { Keys: 'Today / Zoom buttons', Action: 'Scroll to today or switch Day / Week / Month / Quarter scale' },
    ],
  },
  calendar: {
    WidgetId: 'calendar',
    DisplayName: 'Calendar',
    RootRole: 'region',
    CollectionRole: 'grid',
    ItemRole: 'gridcell',
    SupportsTableToggle: false,
    Bindings: [
      { Keys: 'ArrowLeft / ArrowRight', Action: 'Move focus by one day' },
      { Keys: 'ArrowUp / ArrowDown', Action: 'Move focus by one week (month view) or one time slot (week/day view)' },
      { Keys: 'Home / End', Action: 'Jump to start or end of the current week' },
      { Keys: 'PageUp / PageDown', Action: 'Navigate to previous or next month/period' },
      { Keys: 'Enter', Action: 'Open event edit dialog (move/resize via date/time inputs) or quick-create on empty day' },
      { Keys: '+N more button', Action: 'Open accessible overflow popover listing all events on that day' },
      { Keys: 'Escape', Action: 'Close overflow popover or event edit dialog and restore focus' },
    ],
  },
  map: {
    WidgetId: 'map',
    DisplayName: 'Map Display',
    RootRole: 'region',
    CollectionRole: 'list',
    ItemRole: 'listitem',
    SupportsTableToggle: true,
    Bindings: [
      { Keys: 'ArrowUp / ArrowDown / ArrowLeft / ArrowRight', Action: 'Pan map viewport when viewport is focused; step markers in roving marker mode' },
      { Keys: '+ / -', Action: 'Zoom in or zoom out when map viewport is focused' },
      { Keys: 'Enter / M (on viewport)', Action: 'Enter roving marker mode in bound-row order; press Enter on a marker to open its popup' },
      { Keys: 'Escape', Action: 'Close open marker popup (returning focus to marker) or exit roving marker mode to viewport' },
      { Keys: 'Select by list / View as table', Action: 'Accessible feature selection alternative to lasso and full tabular view' },
      { Keys: 'Zoom In / Zoom Out / Recenter buttons', Action: 'Dedicated toolbar viewport controls' },
    ],
  },
  cluster: {
    WidgetId: 'cluster',
    DisplayName: 'Cluster Scatter',
    RootRole: 'figure',
    CollectionRole: 'group',
    ItemRole: 'button',
    SupportsTableToggle: true,
    Bindings: [
      { Keys: 'ArrowLeft / ArrowRight', Action: 'Step across points within the active cluster' },
      { Keys: 'ArrowUp / ArrowDown / PageUp / PageDown', Action: 'Jump to the previous or next cluster group' },
      { Keys: 'Home / End', Action: 'Jump to first or last point in the active cluster' },
      { Keys: 'Enter / Space', Action: 'Select the focused data point' },
      { Keys: 'Select cluster buttons', Action: 'Accessible alternative to pointer lasso selection' },
      { Keys: 'View as table button', Action: 'Toggle plain semantic HTML table of points and cluster assignments' },
      { Keys: 'Escape', Action: 'Dismiss active point tooltip without moving focus' },
    ],
  },
  tagcloud: {
    WidgetId: 'tagcloud',
    DisplayName: 'Word / Tag Cloud',
    RootRole: 'region',
    CollectionRole: 'list',
    ItemRole: 'listitem',
    SupportsTableToggle: true,
    Bindings: [
      { Keys: 'ArrowLeft / ArrowRight / ArrowUp / ArrowDown', Action: 'Move roving focus across tags in deterministic order (weight descending or alphabetical)' },
      { Keys: 'Home / End', Action: 'Jump to first or last tag' },
      { Keys: 'Enter / Space', Action: 'Select or toggle the focused tag filter' },
      { Keys: 'Escape', Action: 'Dismiss tag tooltip without moving focus' },
      { Keys: 'View as table button', Action: 'Toggle plain semantic HTML table of tags, weights, and record counts' },
    ],
  },
  graph: {
    WidgetId: 'graph',
    DisplayName: 'Network Graph',
    RootRole: 'region',
    CollectionRole: 'group',
    ItemRole: 'button',
    SupportsTableToggle: true,
    Bindings: [
      { Keys: 'ArrowUp / ArrowDown', Action: 'Cycle ordered neighbors and incident edges of the active node' },
      { Keys: 'Enter', Action: 'Travel along the highlighted edge to the target neighbor node' },
      { Keys: 'Backspace / Alt+ArrowLeft', Action: 'Return to the previously visited node in traversal history' },
      { Keys: 'E / ArrowRight', Action: 'Expand neighbors of the focused node' },
      { Keys: 'Home / End', Action: 'Jump to first or last node in deterministic node order' },
      { Keys: 'Pause / Resume layout button', Action: 'Stop or resume force-directed simulation (auto-stopped under prefers-reduced-motion)' },
      { Keys: 'Legend toggle buttons', Action: 'Filter node categories (aria-pressed)' },
      { Keys: 'View as table button', Action: 'Toggle plain semantic HTML table of nodes and edges' },
    ],
  },
  hierarchy: {
    WidgetId: 'hierarchy',
    DisplayName: 'Hierarchy Tree / Org Chart',
    RootRole: 'region',
    CollectionRole: 'tree',
    ItemRole: 'treeitem',
    SupportsTableToggle: false,
    Bindings: [
      { Keys: 'ArrowUp / ArrowDown', Action: 'Move focus to previous or next visible tree node (preserved across tree, org-chart, and radial layouts)' },
      { Keys: 'ArrowRight', Action: 'Expand collapsed node, or move to its first child if already expanded' },
      { Keys: 'ArrowLeft', Action: 'Collapse expanded node, or move to its parent node' },
      { Keys: 'Home / End', Action: 'Jump to first or last visible tree node' },
      { Keys: 'A-Z / 0-9', Action: 'Type-ahead focus jump to matching visible node' },
      { Keys: 'Shift+Space / Space / M', Action: 'Shift+Space picks up node, arrows choose target parent, Space drops, Escape cancels; M opens Move-to parent dialog' },
      { Keys: 'F / I', Action: 'F focuses the selected node subtree; I opens the node details panel' },
      { Keys: 'Move to picker', Action: 'Direct parent selection menu invoking identical BeforeNodeReparent validation' },
      { Keys: 'Enter', Action: 'Activate or select the focused node' },
    ],
  },
  tree: {
    WidgetId: 'tree',
    DisplayName: 'Tree View',
    RootRole: 'region',
    CollectionRole: 'tree',
    ItemRole: 'treeitem',
    SupportsTableToggle: false,
    Bindings: [
      { Keys: 'ArrowUp / ArrowDown', Action: 'Move focus to previous or next visible tree node' },
      { Keys: 'ArrowRight', Action: 'Expand collapsed node, or move to its first child if already expanded' },
      { Keys: 'ArrowLeft', Action: 'Collapse expanded node, or move to its parent node' },
      { Keys: 'Home / End', Action: 'Jump to first or last visible tree node' },
      { Keys: 'A-Z / 0-9', Action: 'Type-ahead focus jump to matching visible node' },
      { Keys: 'Shift+Space / Space / M', Action: 'Shift+Space picks up node, arrows choose target parent, Space drops, Escape cancels; M opens Move-to parent dialog' },
      { Keys: 'Move to picker', Action: 'Direct parent selection menu invoking identical BeforeNodeReparent validation' },
      { Keys: 'Enter', Action: 'Activate or select the focused node' },
    ],
  },
};

/** Generates the canonical WCAG 2.1 AA accessibility & keyboard Markdown section for a widget spec. */
export function FormatWidgetKeyboardMarkdown(spec: WidgetKeyboardSpec): string {
  const lines: string[] = [
    '## Accessibility & Keyboard Navigation (WCAG 2.1 AA)',
    '',
    `- **ARIA Roles:** Root \`${spec.RootRole}\` · Collection \`${spec.CollectionRole}\` · Item \`${spec.ItemRole}\``,
  ];
  if (spec.SupportsTableToggle) {
    lines.push(
      '- **Tabular Alternative:** Ships with a generated `aria-describedby` summary (overridable via `Summary`) and a visible **View as table** toggle (suppressible via `HideTableToggle` when hosted alongside Grid).',
    );
  }
  lines.push('', '| Key / Control | Action |', '| --- | --- |');
  for (const b of spec.Bindings) {
    lines.push(`| \`${b.Keys}\` | ${b.Action} |`);
  }
  if (spec.VariantBindings && spec.VariantBindings.length > 0) {
    lines.push('', '### Per-Variant Keyboard Mapping', '', '| Variant | Key / Control | Action |', '| --- | --- | --- |');
    for (const v of spec.VariantBindings) {
      for (const b of v.Bindings) {
        lines.push(`| ${v.Variant} | \`${b.Keys}\` | ${b.Action} |`);
      }
    }
  }
  return lines.join('\n');
}
