// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { IDatasetSchema } from '../../types/dataset-schema.js';
import {
  MJCalendarController,
  MJCardGalleryController,
  MJChartController,
  MJGanttController,
  MJGraphController,
  MJGridController,
  MJHierarchyController,
  MJKanbanController,
  MJMapController,
  MJPivotController,
  MJTreeController,
  type ChartVariant,
} from '../index.js';

const SCHEMA: IDatasetSchema = {
  Name: 'Items',
  KeyFields: ['ID'],
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status' },
    { Name: 'Amount', DisplayName: 'Amount', DataType: 'number', IsEditable: true },
    { Name: 'Secret', DisplayName: 'Secret', DataType: 'string' },
    { Name: 'Assignee', DisplayName: 'Assignee', DataType: 'string' },
    { Name: 'StartDate', DisplayName: 'Start', DataType: 'date', IsDateOnly: true },
    { Name: 'EndDate', DisplayName: 'End', DataType: 'date', IsDateOnly: true },
  ],
};

function makeHost(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

describe('Cycle 2 Regression Suite (F-1 through F-10)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  // ── F-1: Gantt virtualization scroll container, spacers & global keyboard nav ──
  it('F-1: reaches task 100 of 100 via DOM scroll and keyboard events with aligned spacers', () => {
    const host = makeHost();
    const tasks = Array.from({ length: 100 }, (_, i) => ({
      ID: `t${i}`,
      Name: `Task ${i}`,
      ParentID: null,
      StartDate: '2026-03-02',
      EndDate: '2026-03-05',
      ProgressPct: 25,
    }));

    const ctrl = new MJGanttController({
      Container: host,
      Records: tasks,
      RowHeightPx: 36,
      ViewportHeightPx: 360,
      OverscanRows: 2,
      Today: new Date(2026, 2, 2),
    });

    const viewport = host.querySelector('[data-mj-gantt-viewport="true"]') as HTMLElement;
    expect(viewport).toBeTruthy();
    expect(host.querySelector('[data-mj-gantt-spacer="bottom"]')).toBeTruthy();
    expect(host.querySelector('[data-task-id="t99"]')).toBeNull();

    // Reach t99 via DOM scroll event only (no SetScrollTop)
    viewport.scrollTop = 100 * 36;
    viewport.dispatchEvent(new Event('scroll'));
    expect(host.querySelector('[data-task-id="t99"]')).toBeTruthy();
    expect(host.querySelector('[data-mj-gantt-spacer="top"]')).toBeTruthy();
    expect(host.querySelector('[data-mj-gantt-spacer="bottom"]')).toBeNull();

    // Home returns to t0 and focuses it; End reaches t99 and focuses it
    const t99 = host.querySelector('[data-task-id="t99"]') as HTMLElement;
    t99.focus();
    t99.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    expect(document.activeElement?.getAttribute('data-task-id')).toBe('t0');

    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    expect(document.activeElement?.getAttribute('data-task-id')).toBe('t99');

    // Pressing ArrowDown repeatedly from t0 does NOT wrap; moves cleanly to t99
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    for (let i = 0; i < 20; i++) {
      (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    }
    expect(document.activeElement?.getAttribute('data-task-id')).toBe('t20');

    // ArrowDown on last row stays on t99 (no wrap to t0)
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement?.getAttribute('data-task-id')).toBe('t99');

    ctrl.Destroy();
  });

  // ── F-2: Focus & roving tabindex restored after Refresh() ──
  it('F-2: preserves document.activeElement across consecutive keyboard operations in Grid and Kanban', () => {
    const gridHost = makeHost();
    const grid = new MJGridController({
      Container: gridHost,
      Schema: SCHEMA,
      Records: [
        { ID: 'r1', Name: 'Row 1', Amount: 10 },
        { ID: 'r2', Name: 'Row 2', Amount: 20 },
      ],
      RowExpandable: true,
    });

    const row2 = gridHost.querySelector('[data-row-key="r2"]') as HTMLElement;
    row2.focus();
    row2.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(gridHost.querySelector('[data-mj-detail-for="r2"]')).toBeTruthy();
    expect(document.activeElement?.getAttribute('data-row-key')).toBe('r2');
    expect(document.activeElement?.getAttribute('tabindex')).toBe('0');

    // Second consecutive keyboard op without re-querying collapses the row
    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    expect(gridHost.querySelector('[data-mj-detail-for="r2"]')).toBeNull();
    expect(document.activeElement?.getAttribute('data-row-key')).toBe('r2');
    grid.Destroy();

    const kbHost = makeHost();
    const kb = new MJKanbanController({
      Container: kbHost,
      Schema: SCHEMA,
      Records: [{ ID: 'k1', Name: 'Card 1', Status: 'Todo' }],
      Config: { groupByField: 'Status', columnOrder: ['Todo', 'Doing', 'Done'] },
    });

    const card1 = kbHost.querySelector('[data-card-id="k1"]') as HTMLElement;
    card1.focus();
    card1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    expect(kb.Records[0]?.Status).toBe('Doing');
    expect(document.activeElement?.getAttribute('data-card-id')).toBe('k1');

    (document.activeElement as HTMLElement).dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    expect(kb.Records[0]?.Status).toBe('Done');
    expect(document.activeElement?.getAttribute('data-card-id')).toBe('k1');
    kb.Destroy();
  });

  // ── F-3: BeforeStateApply veto blocks subclass state mutations ──
  it('F-3: canceled BeforeStateApply leaves subclass-specific state unchanged', () => {
    const grid = new MJGridController({
      Container: makeHost(),
      Records: [{ ID: '1', Name: 'A' }],
      SortField: 'Name',
      SortDirection: 'asc',
    });
    grid.On('BeforeStateApply', (e) => { e.Cancel = true; });
    expect(grid.ApplyState({ sortField: 'ID', sortDirection: 'desc' })).toBe(false);
    expect(grid.SortField).toBe('Name');
    expect(grid.SortDirection).toBe('asc');
    grid.Destroy();

    const gantt = new MJGanttController({
      Container: makeHost(),
      Records: [{ ID: 't1', Name: 'Task', StartDate: '2026-03-02', EndDate: '2026-03-05' }],
      Config: { zoomLevel: 'week' },
    });
    gantt.On('BeforeStateApply', (e) => { e.Cancel = true; });
    expect(gantt.ApplyState({ zoomLevel: 'year', splitPaneWidthPx: 500 })).toBe(false);
    expect(gantt.ZoomLevel).toBe('week');
    expect(gantt.SplitPaneWidthPx).toBe(320);
    gantt.Destroy();
  });

  // ── F-4: Kanban JSON state round-trip & Config setter resync ──
  it('F-4: Kanban GetState -> JSON -> ApplyState preserves collapsedColumns and Config setter resyncs mirrors', () => {
    const records = [
      { ID: 'k1', Name: 'One', Status: 'Todo' },
      { ID: 'k2', Name: 'Two', Status: 'Done' },
    ];
    const k1 = new MJKanbanController({
      Container: makeHost(),
      Records: records,
      Config: { groupByField: 'Status', columnOrder: ['Todo', 'Done'] },
    });
    expect(k1.ToggleColumn('Todo')).toBe(true);
    const json = JSON.stringify(k1.GetState());
    k1.Destroy();

    const host2 = makeHost();
    const k2 = new MJKanbanController({
      Container: host2,
      Records: records,
      Config: { groupByField: 'Status', columnOrder: ['Todo', 'Done'] },
    });
    expect(k2.ApplyState(JSON.parse(json))).toBe(true);
    expect(host2.querySelector('[data-column-key="Todo"]')?.getAttribute('data-collapsed')).toBe('true');

    // Config setter resyncs private collapsedColumns
    k2.Config = { groupByField: 'Status', columnOrder: ['Todo', 'Done'], collapsedColumns: ['Done'] };
    expect(host2.querySelector('[data-column-key="Todo"]')?.getAttribute('data-collapsed')).toBe('false');
    expect(host2.querySelector('[data-column-key="Done"]')?.getAttribute('data-collapsed')).toBe('true');
    k2.Destroy();

    // Config setter resyncs Gantt zoomLevel
    const ganttHost = makeHost();
    const gantt = new MJGanttController({
      Container: ganttHost,
      Records: [{ ID: 't1', Name: 'Task', StartDate: '2026-03-02', EndDate: '2026-03-05' }],
      Config: { zoomLevel: 'week' },
    });
    gantt.Config = { ...gantt.Config, zoomLevel: 'quarter' };
    expect(gantt.ZoomLevel).toBe('quarter');
    expect(ganttHost.querySelector('[data-mj-gantt="true"]')?.getAttribute('data-zoom-level')).toBe('quarter');
    gantt.Destroy();
  });

  // ── F-5: DeniedFields enforcement across titles, assignees, graph & exports ──
  it('F-5: hides denied title/assignee/source fields from DOM, rowData, and Gantt CSV/JSON exports', () => {
    const SECRET_TITLE = 'ULTRA_SECRET_TITLE_XYZ';
    const SECRET_ASSIGNEE = 'SECRET_AGENT_007';
    const SECRET_SOURCE = 'CLASSIFIED_NODE_SRC';
    const rec = {
      ID: '1',
      Name: SECRET_TITLE,
      Status: 'Todo',
      Amount: 100,
      Secret: 'HIDDEN_VALUE',
      Assignee: SECRET_ASSIGNEE,
      StartDate: '2026-03-02',
      EndDate: '2026-03-04',
      ParentID: null,
    };

    const kbHost = makeHost();
    const kb = new MJKanbanController({ Container: kbHost, Schema: SCHEMA, Records: [rec], DeniedFields: ['Name'], Config: { groupByField: 'Status', titleField: 'Name' } });
    expect(kbHost.textContent).not.toContain(SECRET_TITLE);
    kb.Destroy();

    const cardHost = makeHost();
    const cards = new MJCardGalleryController({ Container: cardHost, Schema: SCHEMA, Records: [rec], DeniedFields: ['Name'] });
    expect(cardHost.textContent).not.toContain(SECRET_TITLE);
    cards.Destroy();

    const treeHost = makeHost();
    const tree = new MJTreeController({ Container: treeHost, Records: [rec], DeniedFields: ['Name'] });
    expect(treeHost.textContent).not.toContain(SECRET_TITLE);
    tree.Destroy();

    const hHost = makeHost();
    const hier = new MJHierarchyController({ Container: hHost, Records: [rec], DeniedFields: ['Name'] });
    expect(hHost.textContent).not.toContain(SECRET_TITLE);
    hier.Destroy();

    const calHost = makeHost();
    const cal = new MJCalendarController({ Container: calHost, AnchorDate: new Date(2026, 2, 2), Records: [rec], DeniedFields: ['Name'], Config: { startFieldName: 'StartDate', titleField: 'Name' } });
    expect(calHost.textContent).not.toContain(SECRET_TITLE);
    cal.Destroy();

    const gHost = makeHost();
    const gantt = new MJGanttController({ Container: gHost, Records: [rec], DeniedFields: ['Name', 'Assignee'] });
    expect(gHost.textContent).not.toContain(SECRET_TITLE);
    expect(gHost.textContent).not.toContain(SECRET_ASSIGNEE);
    expect(gantt.Export('csv')).not.toContain(SECRET_TITLE);
    expect(gantt.Export('csv')).not.toContain(SECRET_ASSIGNEE);
    expect(gantt.Export('json')).not.toContain(SECRET_ASSIGNEE);
    gantt.Destroy();

    const mapHost = makeHost();
    const map = new MJMapController({ Container: mapHost, Records: [{ ...rec, Latitude: 30, Longitude: -97 }], DeniedFields: ['Name'] });
    expect(mapHost.textContent).not.toContain(SECRET_TITLE);
    map.Destroy();

    const graphHost = makeHost();
    const graph = new MJGraphController({
      Container: graphHost,
      Records: [{ ID: 'e1', SourceID: SECRET_SOURCE, TargetID: 'B', Label: 'uses' }],
      DeniedFields: ['SourceID'],
    });
    expect(graphHost.textContent).not.toContain(SECRET_SOURCE);
    expect(graphHost.querySelector('.mj-graph-restricted')).toBeTruthy();
    graph.Destroy();

    const gridHost = makeHost();
    const grid = new MJGridController({ Container: gridHost, Schema: SCHEMA, Records: [rec], DeniedFields: ['Secret'] });
    const rowData = grid.BuildAgGridCompatibleOptions().rowData;
    expect('Secret' in (rowData[0] ?? {})).toBe(false);
    grid.Destroy();
  });

  // ── F-6: Nested interactive controls are not hijacked by item keydown/click ──
  it('F-6: ignores keydown from nested controls and stops card action click bubbling', () => {
    const cardHost = makeHost();
    const onAction = vi.fn();
    const cards = new MJCardGalleryController({
      Container: cardHost,
      Records: [{ ID: 'c1', Name: 'Card 1' }],
      Slots: {
        RenderCardActions: (container, _rec, key) => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.setAttribute('data-action-btn', key);
          btn.textContent = 'Act';
          btn.addEventListener('click', onAction);
          container.appendChild(btn);

          const input = document.createElement('input');
          input.type = 'text';
          input.setAttribute('data-slot-input', key);
          container.appendChild(input);
        },
      },
    });

    const actionBtn = cardHost.querySelector('[data-action-btn="c1"]') as HTMLButtonElement;
    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    actionBtn.dispatchEvent(enterEvent);
    expect(enterEvent.defaultPrevented).toBe(false);
    expect(cards.SelectedKeys).toEqual([]);

    const slotInput = cardHost.querySelector('[data-slot-input="c1"]') as HTMLInputElement;
    const spaceEvent = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true });
    slotInput.dispatchEvent(spaceEvent);
    expect(spaceEvent.defaultPrevented).toBe(false);

    actionBtn.click();
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(cards.SelectedKeys).toEqual([]);
    cards.Destroy();

    const gridHost = makeHost();
    const grid = new MJGridController({
      Container: gridHost,
      Records: [{ ID: 'r1', Name: 'Row 1' }],
      RowExpandable: true,
    });
    const expandBtn = gridHost.querySelector('[data-mj-expand-btn="r1"]') as HTMLButtonElement;
    const btnEnter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    expandBtn.dispatchEvent(btnEnter);
    expect(btnEnter.defaultPrevented).toBe(false);
    expect(grid.SelectedKeys).toEqual([]);
    grid.Destroy();
  });

  // ── F-7: Missing keyboard equivalents (Chart, Grid sort + inline edit, Pivot, Calendar) ──
  it('F-7: supports keyboard selection on all Chart marks, Grid sort & inline edit, Pivot drill-down, Calendar quick-create', () => {
    const chartHost = makeHost();
    const chart = new MJChartController({
      Container: chartHost,
      Records: [
        { ID: '1', Category: 'Q1', Amount: 10, Secondary: 5, Series: 'A' },
        { ID: '2', Category: 'Q2', Amount: 20, Secondary: 15, Series: 'A' },
      ],
      Config: { categoryField: 'Category', valueField: 'Amount', secondaryValueField: 'Secondary', seriesField: 'Series', op: 'sum' },
    });
    const selectedSpy = vi.fn();
    chart.On('AfterChartPointSelect', selectedSpy);

    const variants: ChartVariant[] = ['bar', 'stacked-bar', 'horizontal-bar', 'pie', 'donut', 'line', 'area', 'combo'];
    for (const v of variants) {
      selectedSpy.mockClear();
      chart.ChartVariant = v;
      const mark = chartHost.querySelector('svg [role="button"][tabindex="0"]') as SVGElement;
      expect(mark, `variant ${v} should have focusable mark`).toBeTruthy();
      mark.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      expect(selectedSpy, `variant ${v} Enter should select point`).toHaveBeenCalledTimes(1);
    }
    chart.Destroy();

    // Scatter variant with numeric X/Y axes
    const scatterHost = makeHost();
    const scatter = new MJChartController({
      Container: scatterHost,
      Records: [
        { ID: 's1', X: 1, Y: 10, Series: 'A' },
        { ID: 's2', X: 2, Y: 20, Series: 'A' },
      ],
      Config: { chartType: 'scatter', categoryField: 'X', valueField: 'Y', seriesField: 'Series' },
    });
    const scatterSpy = vi.fn();
    scatter.On('AfterChartPointSelect', scatterSpy);
    const scatterMark = scatterHost.querySelector('svg circle[role="button"][tabindex="0"]') as SVGElement;
    expect(scatterMark).toBeTruthy();
    scatterMark.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(scatterSpy).toHaveBeenCalledTimes(1);
    scatter.Destroy();

    // Grid keyboard sort & inline cell editing
    const gridHost = makeHost();
    const grid = new MJGridController({
      Container: gridHost,
      Schema: SCHEMA,
      Records: [
        { ID: '1', Name: 'Beta', Amount: 50 },
        { ID: '2', Name: 'Alpha', Amount: 25 },
      ],
      Config: { enableInlineEdit: true },
    });
    const nameHeader = gridHost.querySelector('th[data-mj-sort-header="Name"]') as HTMLElement;
    expect(nameHeader.getAttribute('tabindex')).toBeTruthy();
    nameHeader.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(grid.SortField).toBe('Name');
    expect(grid.SortDirection).toBe('asc');

    const amountCell = gridHost.querySelector('td[data-mj-cell-key="1:Amount"]') as HTMLElement;
    amountCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'F2', bubbles: true }));
    const editor = gridHost.querySelector('input[data-mj-inline-editor="true"]') as HTMLInputElement;
    expect(editor).toBeTruthy();
    editor.value = '999';
    editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(grid.Records.find((r) => r.ID === '1')?.Amount).toBe(999);

    // Escape cancels inline edit
    const amountCell2 = gridHost.querySelector('td[data-mj-cell-key="1:Amount"]') as HTMLElement;
    amountCell2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    const editor2 = gridHost.querySelector('input[data-mj-inline-editor="true"]') as HTMLInputElement;
    editor2.value = '123';
    editor2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(grid.Records.find((r) => r.ID === '1')?.Amount).toBe(999);
    grid.Destroy();

    // Pivot keyboard drill-down
    const pivotHost = makeHost();
    const pivot = new MJPivotController({
      Container: pivotHost,
      Records: [{ ID: '1', Region: 'West', Amount: 100 }],
      Config: { rowFields: ['Region'], columnFields: [], values: [{ field: 'Amount', op: 'sum', label: 'Sales' }] },
    });
    const pivotSpy = vi.fn();
    pivot.On('AfterPivotCellSelect', pivotSpy);
    const pivotCell = pivotHost.querySelector('td[role="gridcell"][tabindex="0"]') as HTMLElement;
    expect(pivotCell).toBeTruthy();
    pivotCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(pivotSpy).toHaveBeenCalledTimes(1);
    pivot.Destroy();

    // Calendar keyboard quick-create
    const calHost = makeHost();
    const cal = new MJCalendarController({
      Container: calHost,
      AnchorDate: new Date(2026, 2, 1),
      Records: [{ ID: 'e1', Name: 'Existing', StartDate: '2026-03-05' }],
      Config: { startFieldName: 'StartDate', enableQuickCreate: true },
    });
    const createSpy = vi.fn();
    cal.On('AfterCalendarCreate', createSpy);
    const dayCell = calHost.querySelector('td[role="gridcell"][tabindex="0"]') as HTMLElement;
    expect(dayCell).toBeTruthy();
    dayCell.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(createSpy).toHaveBeenCalledTimes(1);
    cal.Destroy();
  });

  // ── F-8: Pointer & drag handlers call cancelable controller methods ──
  it('F-8: supports Gantt pointer reschedule/resize/progress/link and Kanban/Calendar/Hierarchy drag-and-drop', () => {
    const gHost = makeHost();
    const gantt = new MJGanttController({
      Container: gHost,
      Records: [
        { ID: 't1', Name: 'Task 1', StartDate: '2026-03-02', EndDate: '2026-03-05', ProgressPct: 20 },
        { ID: 't2', Name: 'Task 2', StartDate: '2026-03-06', EndDate: '2026-03-09', ProgressPct: 0 },
      ],
      Today: new Date(2026, 2, 2),
    });

    // Pointer reschedule
    const bar1 = gHost.querySelector('[data-gantt-bar-id="t1"]') as SVGElement;
    bar1.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, bubbles: true }));
    document.dispatchEvent(new MouseEvent('pointerup', { clientX: 200, bubbles: true }));
    expect(gantt.Records.find((r) => r.ID === 't1')?.StartDate).not.toBe('2026-03-02');

    // Pointer resize
    const resize1 = gHost.querySelector('[data-gantt-resize-handle="t1"]') as SVGElement;
    const endBefore = gantt.Records.find((r) => r.ID === 't1')?.EndDate;
    resize1.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, bubbles: true }));
    document.dispatchEvent(new MouseEvent('pointerup', { clientX: 180, bubbles: true }));
    expect(gantt.Records.find((r) => r.ID === 't1')?.EndDate).not.toBe(endBefore);

    // Pointer progress handle
    const prog1 = gHost.querySelector('[data-gantt-progress-handle="t1"]') as SVGElement;
    prog1.dispatchEvent(new MouseEvent('pointerdown', { clientX: 100, bubbles: true }));
    document.dispatchEvent(new MouseEvent('pointerup', { clientX: 140, bubbles: true }));
    expect(gantt.Records.find((r) => r.ID === 't1')?.ProgressPct).not.toBe(20);

    // Drag-to-link
    const link1 = gHost.querySelector('[data-gantt-link-handle="t1"]') as SVGElement;
    const bar2 = gHost.querySelector('[data-gantt-bar-id="t2"]') as SVGElement;
    link1.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    bar2.dispatchEvent(new MouseEvent('pointerup', { bubbles: true }));
    expect(gantt.Links.some((l) => l.PredecessorID === 't1' && l.SuccessorID === 't2')).toBe(true);
    gantt.Destroy();

    // Kanban drag-and-drop
    const kbHost = makeHost();
    const kb = new MJKanbanController({
      Container: kbHost,
      Records: [{ ID: 'k1', Name: 'Move me', Status: 'Todo' }],
      Config: { groupByField: 'Status', columnOrder: ['Todo', 'Done'] },
    });
    kbHost.querySelector('[data-card-id="k1"]')!.dispatchEvent(new Event('dragstart', { bubbles: true }));
    kbHost.querySelector('[data-column-key="Done"]')!.dispatchEvent(new Event('drop', { bubbles: true }));
    expect(kb.Records[0]?.Status).toBe('Done');
    kb.Destroy();

    // Calendar drag-and-drop
    const calHost = makeHost();
    const cal = new MJCalendarController({
      Container: calHost,
      AnchorDate: new Date(2026, 2, 1),
      Records: [{ ID: 'e1', Name: 'Event', StartDate: '2026-03-02' }],
      Config: { startFieldName: 'StartDate', mode: 'month' },
    });
    calHost.querySelector('[data-event-key="e1"]')!.dispatchEvent(new Event('dragstart', { bubbles: true }));
    calHost.querySelector('td[data-date="2026-03-05"]')!.dispatchEvent(new Event('drop', { bubbles: true }));
    expect(cal.Records[0]?.StartDate).toBe('2026-03-05');
    cal.Destroy();

    // Hierarchy drag-and-drop reparent
    const hHost = makeHost();
    const hier = new MJHierarchyController({
      Container: hHost,
      Records: [
        { ID: 'a', Name: 'A', ParentID: null },
        { ID: 'b', Name: 'B', ParentID: null },
      ],
    });
    hHost.querySelector('[data-node-id="b"]')!.dispatchEvent(new Event('dragstart', { bubbles: true }));
    hHost.querySelector('[data-node-id="a"]')!.dispatchEvent(new Event('drop', { bubbles: true }));
    expect(hier.Records.find((r) => r.ID === 'b')?.ParentID).toBe('a');
    hier.Destroy();
  });

  // ── F-9: Calendar Week and Day modes render exact visible day cell counts ──
  it('F-9: Calendar renders 7 day cells in week mode, 1 in day mode, and shifts cells on Next()', () => {
    const host = makeHost();
    const cal = new MJCalendarController({
      Container: host,
      AnchorDate: new Date(2026, 2, 10),
      Records: [{ ID: 'e1', Name: 'Check-in', StartDate: '2026-03-10' }],
      Config: { startFieldName: 'StartDate', mode: 'month' },
    });
    expect(host.querySelectorAll('td[data-date]').length).toBeGreaterThanOrEqual(28);

    expect(cal.SetMode('week')).toBe(true);
    expect(host.querySelectorAll('td[data-date]').length).toBe(7);
    const firstWeekDay = host.querySelector('td[data-date]')?.getAttribute('data-date');
    cal.Next();
    expect(host.querySelector('td[data-date]')?.getAttribute('data-date')).not.toBe(firstWeekDay);

    expect(cal.SetMode('day')).toBe(true);
    expect(host.querySelectorAll('td[data-date]').length).toBe(1);
    const firstDay = host.querySelector('td[data-date]')?.getAttribute('data-date');
    cal.Next();
    expect(host.querySelector('td[data-date]')?.getAttribute('data-date')).not.toBe(firstDay);
    cal.Destroy();
  });

  // ── F-10: Shared case-insensitive cycle guard in Tree and Hierarchy ──
  it('F-10: prevents cycles in MJTreeController and mixed-case UUID cycles in MJHierarchyController', () => {
    const tree = new MJTreeController({
      Container: makeHost(),
      Records: [
        { ID: 'a', Name: 'A', ParentID: null },
        { ID: 'b', Name: 'B', ParentID: 'a' },
      ],
    });
    expect(tree.ReparentNode('a', 'b')).toBe(false);
    expect(tree.Records.find((r) => r.ID === 'a')?.ParentID).toBeNull();
    tree.Destroy();

    const rootId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
    const childId = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
    const grandChildId = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
    const hier = new MJHierarchyController({
      Container: makeHost(),
      Records: [
        { ID: rootId, Name: 'Root', ParentID: null },
        { ID: childId, Name: 'Child', ParentID: rootId.toUpperCase() },
        { ID: grandChildId, Name: 'Grandchild', ParentID: childId.toUpperCase() },
      ],
    });
    expect(hier.ReparentNode(rootId, grandChildId.toUpperCase())).toBe(false);
    expect(hier.Records.find((r) => r.ID === rootId)?.ParentID).toBeNull();
    hier.Destroy();
  });
});
