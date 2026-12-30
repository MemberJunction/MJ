// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import axe from 'axe-core';
import {
  DisposeLiveAnnouncer,
  FlushLiveAnnouncements,
  GetLastLiveAnnouncement,
} from '@memberjunction/ui-primitives-core/core';
import type { IDatasetSchema } from '../../types/dataset-schema.js';
import {
  MJCalendarController,
  MJCardGalleryController,
  RenderRecordCardDom,
  MJChartController,
  MJClusterScatterController,
  MJGanttController,
  MJGraphController,
  MJGridController,
  MJHierarchyController,
  MJKanbanController,
  MJMapController,
  MJPivotController,
  MJTimelineController,
  MJTreeController,
  MJWordCloudController,
  WIDGET_KEYBOARD_MAP,
  FormatWidgetKeyboardMarkdown,
  type ChartVariant,
} from '../index.js';

const JSDOM_DISABLED_AXE_RULES = {
  'color-contrast': { enabled: false },
  region: { enabled: false },
  'landmark-one-main': { enabled: false },
  'page-has-heading-one': { enabled: false },
  bypass: { enabled: false },
};

async function expectZeroAxeViolations(container: HTMLElement, label: string): Promise<void> {
  const results = await axe.run(container, { rules: JSDOM_DISABLED_AXE_RULES });
  if (results.violations.length > 0) {
    const summary = results.violations
      .map((v) => `${v.id} [${v.impact}]: ${v.help} (${v.nodes.map((n) => n.target.join(' ')).join(', ')})`)
      .join('\n');
    throw new Error(`Axe violations in ${label}:\n${summary}`);
  }
}

const SAMPLE_SCHEMA: IDatasetSchema = {
  Name: 'Tasks',
  KeyFields: ['ID'],
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsPrimaryKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title', IsEditable: true },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'category' },
    { Name: 'Amount', DisplayName: 'Amount', DataType: 'number', SemanticRole: 'metric', IsEditable: true },
    { Name: 'StartDate', DisplayName: 'Start', DataType: 'date', IsDateOnly: true },
    { Name: 'EndDate', DisplayName: 'End', DataType: 'date', IsDateOnly: true },
  ],
};

function makeHost(): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  return host;
}

describe('Display Widget Accessibility Criteria — Part 1, Part 2, D1-D7, and axe-core (Light & Dark)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('data-theme');
    DisposeLiveAnnouncer(document);
  });

  afterEach(() => {
    DisposeLiveAnnouncer(document);
    vi.restoreAllMocks();
  });

  it('N1/N6/A1/A3/A4: enforces accessible names, warns once if unnamed, never uses role="application", uses singleton announcer, aria-busy & assertive errors', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const unnamedHost = makeHost();
    const unnamed = new MJCardGalleryController({
      Container: unnamedHost,
      Records: [{ ID: '1', Name: 'Alpha' }],
      Schema: SAMPLE_SCHEMA,
    });
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(unnamed.RootElement?.getAttribute('role')).toBe('region');
    expect(unnamed.RootElement?.getAttribute('role')).not.toBe('application');
    expect(unnamedHost.querySelector('[aria-live]')).toBeNull();
    unnamed.Destroy();

    // Named via AriaLabelledBy — zero warning
    warnSpy.mockClear();
    const heading = document.createElement('h2');
    heading.id = 'ext-heading';
    heading.textContent = 'Sales Pipeline';
    document.body.appendChild(heading);

    const namedHost = makeHost();
    const named = new MJCardGalleryController({
      Container: namedHost,
      Records: [{ ID: '1', Name: 'Deal A' }],
      Schema: SAMPLE_SCHEMA,
      AriaLabelledBy: 'ext-heading',
    });
    expect(warnSpy).not.toHaveBeenCalled();
    expect(named.RootElement?.getAttribute('aria-labelledby')).toBe('ext-heading');
    expect(named.RootElement?.hasAttribute('aria-label')).toBe(false);

    // A3: aria-busy + completion announce once
    named.SetLoading(true);
    expect(named.RootElement?.getAttribute('aria-busy')).toBe('true');
    named.SetLoading(false, 'Pipeline loaded with 1 deal.');
    expect(named.RootElement?.getAttribute('aria-busy')).toBe('false');
    FlushLiveAnnouncements(document);
    expect(GetLastLiveAnnouncement('polite', document)).toBe('Pipeline loaded with 1 deal.');

    // A4: assertive error announcement
    named.SetError('Unable to reach API.');
    FlushLiveAnnouncements(document);
    expect(GetLastLiveAnnouncement('assertive', document)).toBe('Unable to reach API.');
    expect(namedHost.querySelector('[data-mj-error-banner="true"]')?.textContent).toBe('Unable to reach API.');
    expect(namedHost.querySelectorAll('[aria-live], [role="alert"], [role="status"], [role="log"]').length).toBe(0);

    // Strictly ONE polite + ONE assertive live region across entire Document
    expect(document.querySelectorAll('[aria-live="polite"]').length).toBe(1);
    expect(document.querySelectorAll('[aria-live="assertive"]').length).toBe(1);
    named.Destroy();
  });

  it('F2/F3: retains focus on same record key across refresh and falls back to next -> previous -> container on delete (never body)', () => {
    const host = makeHost();
    const ctrl = new MJCardGalleryController({
      Container: host,
      AriaLabel: 'Items',
      Records: [
        { ID: 'a', Name: 'Alpha' },
        { ID: 'b', Name: 'Beta' },
        { ID: 'c', Name: 'Gamma' },
      ],
      Schema: SAMPLE_SCHEMA,
    });

    const cardB = host.querySelector<HTMLElement>('[data-mj-item-key="b"]')!;
    cardB.focus();
    expect(document.activeElement).toBe(cardB);

    // Refresh preserves focus on 'b'
    ctrl.Refresh();
    expect(document.activeElement?.getAttribute('data-mj-item-key')).toBe('b');

    // Delete 'b' -> focus moves to next ('c')
    ctrl.Records = [
      { ID: 'a', Name: 'Alpha' },
      { ID: 'c', Name: 'Gamma' },
    ];
    expect(document.activeElement?.getAttribute('data-mj-item-key')).toBe('c');

    // Delete 'c' (last item) -> focus moves to previous ('a')
    ctrl.Records = [{ ID: 'a', Name: 'Alpha' }];
    expect(document.activeElement?.getAttribute('data-mj-item-key')).toBe('a');

    // Delete final item -> focus moves to widget root container (NOT document.body)
    ctrl.Records = [];
    expect(document.activeElement).toBe(ctrl.RootElement);
    expect(document.activeElement).not.toBe(document.body);
    ctrl.Destroy();
  });

  it('Part 2 #1 Grid: role="grid", aria-sort, Select all N rows, master-detail aria-controls, MoveColumn & StepColumnWidth', () => {
    const host = makeHost();
    const grid = new MJGridController({
      Container: host,
      AriaLabel: 'Orders grid',
      UseSemanticTable: true,
      RowExpandable: true,
      Records: [
        { ID: '1', Name: 'Order 1', Status: 'Open', Amount: 100 },
        { ID: '2', Name: 'Order 2', Status: 'Closed', Amount: 250 },
      ],
      Schema: SAMPLE_SCHEMA,
    });

    expect(host.querySelector('[role="grid"]')).not.toBeNull();
    expect(host.querySelectorAll('tbody tr[tabindex="0"]').length).toBe(1);
    // Checkboxes stay hidden at rest until the user activates Select mode
    expect(host.querySelector('[data-mj-select-all="true"]')).toBeNull();
    const selectToggle = host.querySelector<HTMLButtonElement>('[data-mj-grid-select-toggle="true"]')!;
    expect(selectToggle).not.toBeNull();
    expect(selectToggle.getAttribute('aria-pressed')).toBe('false');
    selectToggle.click();
    const selectAll = host.querySelector<HTMLInputElement>('[data-mj-select-all="true"]')!;
    expect(selectAll).not.toBeNull();
    expect(selectAll.getAttribute('aria-label')).toBe('Select all 2 rows');
    selectAll.checked = true;
    selectAll.dispatchEvent(new Event('change', { bubbles: true }));
    expect(grid.SelectedKeys).toEqual(['1', '2']);

    // Master-detail expander links via aria-controls to row-labelled detail region
    const expander = host.querySelector<HTMLButtonElement>('[data-mj-expand-btn="1"]')!;
    expect(expander.getAttribute('aria-expanded')).toBe('false');
    const detailId = expander.getAttribute('aria-controls');
    expect(detailId).toBeTruthy();
    expander.click();
    const detailRegion = host.querySelector(`#${detailId}`);
    expect(detailRegion).not.toBeNull();
    expect(detailRegion?.getAttribute('aria-label')).toContain('1');

    // Column menu: MoveColumn & StepColumnWidth (K4/K5)
    expect(grid.MoveColumn('Amount', -1)).toBe(true);
    expect(grid.StepColumnWidth('Amount', 24)).toBeGreaterThanOrEqual(80);
    grid.OpenColumnMenu('Name');
    const dialog = host.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    dialog!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    grid.Destroy();
  });

  it('Part 2 #2 Cards: list/listitem roles, 2D arrows, direct sibling controls, title accessible name', () => {
    const host = makeHost();
    const cards = new MJCardGalleryController({
      Container: host,
      AriaLabel: 'Contacts',
      Records: [
        { ID: '1', Name: 'Alice' },
        { ID: '2', Name: 'Bob' },
        { ID: '3', Name: 'Carol' },
        { ID: '4', Name: 'Dan' },
      ],
      Schema: SAMPLE_SCHEMA,
      Config: { enableMultiSelect: true },
    });

    expect(host.querySelector('[role="list"]')).not.toBeNull();
    const items = Array.from(host.querySelectorAll<HTMLElement>('[role="listitem"]'));
    expect(items.length).toBe(4);
    expect(items[0]!.getAttribute('aria-label')).toBe('Alice');
    expect(items.filter((el) => el.getAttribute('tabindex') === '0').length).toBe(1);

    items[0]!.focus();
    items[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(document.activeElement).toBe(items[1]);
    items[0]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    expect(document.activeElement).toBe(items[3]);
    cards.Destroy();
  });

  it('Part 2 #3 Kanban + D6 + A2: group/list/listitem, Space pickup/drop & Move-to select share identical BeforeCardMove + CancelReason', () => {
    const host = makeHost();
    const beforeCalls: string[] = [];
    const kb = new MJKanbanController({
      Container: host,
      AriaLabel: 'Sprint board',
      Records: [
        { ID: 'c1', Name: 'Task One', Status: 'Todo' },
        { ID: 'c2', Name: 'Task Two', Status: 'Done' },
      ],
      Schema: SAMPLE_SCHEMA,
      Config: { columnField: 'Status', titleField: 'Name', allowCardDrag: true },
    });

    // Columns are labelled groups containing lists (NOT listbox!)
    expect(host.querySelector('[role="listbox"]')).toBeNull();
    expect(host.querySelectorAll('[role="group"]').length).toBeGreaterThanOrEqual(2);
    expect(host.querySelectorAll('[role="list"]').length).toBeGreaterThanOrEqual(2);

    // Block moves with CancelReason and verify BOTH keyboard grab-drop AND Move-to select announce CancelReason
    kb.On('BeforeCardMove', (ev) => {
      beforeCalls.push(`${ev.CardId}->${ev.ToColumnKey}`);
      ev.Cancel = true;
      ev.CancelReason = 'WIP limit reached in Done';
    });

    // Path 1: D6 Space pickup -> ArrowRight -> Space drop
    const grabBtn = host.querySelector<HTMLButtonElement>('[data-mj-grab-btn="c1"]')!;
    grabBtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    const grabbedBtn = host.querySelector<HTMLButtonElement>('[data-mj-grab-btn="c1"]')!;
    expect(grabbedBtn.getAttribute('aria-pressed')).toBe('true');
    grabbedBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    grabbedBtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(beforeCalls).toEqual(['c1->Done']);
    FlushLiveAnnouncements(document);
    expect(GetLastLiveAnnouncement('polite', document)).toContain('WIP limit reached in Done');

    // Path 2: Single-click Move to column <select>
    const moveSel = host.querySelector<HTMLSelectElement>('[data-mj-move-select="c1"]')!;
    moveSel.value = 'Done';
    moveSel.dispatchEvent(new Event('change', { bubbles: true }));
    expect(beforeCalls).toEqual(['c1->Done', 'c1->Done']);
    FlushLiveAnnouncements(document);
    expect(GetLastLiveAnnouncement('polite', document)).toContain('WIP limit reached in Done');
    kb.Destroy();
  });

  it('Part 2 #4 Chart + D1 + D2: figure role, aria-describedby summary, View as table toggle (HideTableToggle), D2 interactive marks gating', () => {
    const host = makeHost();
    const chart = new MJChartController({
      Container: host,
      AriaLabel: 'Revenue by Quarter',
      Summary: 'Q2 grew 100% over Q1.',
      Records: [
        { ID: '1', Status: 'Q1', Amount: 10 },
        { ID: '2', Status: 'Q2', Amount: 20 },
      ],
      Config: { categoryField: 'Status', valueField: 'Amount', op: 'sum' },
    });

    expect(chart.RootElement?.getAttribute('role')).toBe('figure');
    const summaryId = chart.RootElement?.getAttribute('aria-describedby');
    expect(summaryId).toBeTruthy();
    expect(host.querySelector(`#${summaryId}`)?.textContent).toBe('Q2 grew 100% over Q1.');

    // D2: Without click listener, marks are NOT in Tab order
    expect(host.querySelectorAll('.mj-chart-mark[tabindex="0"]').length).toBe(0);

    // Attach click listener -> marks become keyboard-navigable with value-bearing aria-label
    chart.On('AfterChartPointSelect', () => {});
    const activeMarks = host.querySelectorAll('.mj-chart-mark[tabindex="0"]');
    expect(activeMarks.length).toBe(1);
    expect(activeMarks[0]?.getAttribute('aria-label')).toContain('10');

    // D1: View as table toggle renders plain semantic <table>, and HideTableToggle hides it
    const toggleBtn = host.querySelector<HTMLButtonElement>('[data-mj-table-toggle="true"]')!;
    expect(toggleBtn).not.toBeNull();
    toggleBtn.click();
    expect(host.querySelector('[data-mj-visible-data-table="true"]')).not.toBeNull();

    chart.HideTableToggle = true;
    expect(host.querySelector('[data-mj-table-toggle="true"]')).toBeNull();
    chart.Destroy();
  });

  it('Part 2 #5 Pivot & #6 Timeline: Pivot field reorder + 1 Tab stop; Timeline list/article with date-first aria-label & PageUp/Down', () => {
    const pHost = makeHost();
    const pivot = new MJPivotController({
      Container: pHost,
      AriaLabel: 'Sales pivot',
      Records: [
        { ID: '1', Name: 'Alpha', Status: 'Open', Amount: 100 },
        { ID: '2', Name: 'Beta', Status: 'Closed', Amount: 200 },
      ],
      Schema: SAMPLE_SCHEMA,
      Config: { rowFields: ['Status'], columnFields: ['Name'], values: [{ field: 'Amount', op: 'sum' }] },
    });
    expect(pHost.querySelectorAll('tbody [tabindex="0"]').length).toBe(1);
    expect(pHost.querySelector('[data-mj-pivot-reorder="true"]')).not.toBeNull();
    pivot.OpenFieldReorderDialog();
    expect(pHost.querySelector('[role="dialog"]')).not.toBeNull();
    pivot.Destroy();

    const tlHost = makeHost();
    const tl = new MJTimelineController({
      Container: tlHost,
      AriaLabel: 'Release timeline',
      Records: [
        { ID: 't1', Name: 'Launch Alpha', StartDate: '2026-03-01' },
        { ID: 't2', Name: 'Launch Beta', StartDate: '2026-04-15' },
      ],
      Schema: SAMPLE_SCHEMA,
      Config: { dateField: 'StartDate', titleField: 'Name' },
    });
    expect(tlHost.querySelector('[role="feed"]')).toBeNull();
    expect(tlHost.querySelector('ol[role="list"]')).not.toBeNull();
    const articles = Array.from(tlHost.querySelectorAll<HTMLElement>('article[data-timeline-key]'));
    expect(articles.length).toBe(2);
    // Date announced FIRST
    expect(articles[0]!.getAttribute('aria-label')).toMatch(/2026.*Launch Alpha|Mar.*Launch Alpha/);
    tl.Destroy();
  });

  it('Part 2 #7 Gantt (D3/D6) & #8 Calendar: Gantt treegrid + aria-hidden bars + edit dialog; Calendar aria-current="date", event count, edit dialog', () => {
    const gHost = makeHost();
    const gantt = new MJGanttController({
      Container: gHost,
      AriaLabel: 'Project schedule',
      Records: [
        { ID: 'g1', Name: 'Design', StartDate: '2026-05-04', EndDate: '2026-05-08', ProgressPct: 50 },
        { ID: 'g2', Name: 'Build', StartDate: '2026-05-11', EndDate: '2026-05-15', ProgressPct: 20 },
      ],
      Config: { startDateField: 'StartDate', endDateField: 'EndDate', titleField: 'Name', progressField: 'ProgressPct', allowDragReschedule: true, allowDragResize: true },
    });
    expect(gHost.querySelector('[role="treegrid"]')).not.toBeNull();
    expect(gHost.querySelector('[data-mj-gantt-visual-bars="true"]')?.getAttribute('aria-hidden')).toBe('true');

    const reschedSpy = vi.fn();
    gantt.On('BeforeTaskReschedule', reschedSpy);
    gantt.OpenTaskEditDialog('g1');
    const startInput = gHost.querySelector<HTMLInputElement>('[data-mj-gantt-edit-start="g1"]')!;
    startInput.value = '2026-05-06';
    gHost.querySelector<HTMLButtonElement>('[data-mj-gantt-edit-save="g1"]')!.click();
    expect(reschedSpy).toHaveBeenCalledTimes(1);
    gantt.Destroy();

    const todayIso = new Date().toISOString().slice(0, 10);
    const cHost = makeHost();
    const cal = new MJCalendarController({
      Container: cHost,
      AriaLabel: 'Team calendar',
      Records: [{ ID: 'e1', Name: 'Standup', StartDate: todayIso, EndDate: todayIso }],
      Config: { startFieldName: 'StartDate', endFieldName: 'EndDate', titleField: 'Name', allowDragReschedule: true },
    });
    expect(cHost.querySelector('[role="grid"]')).not.toBeNull();
    const todayCell = cHost.querySelector('[aria-current="date"]');
    expect(todayCell).not.toBeNull();
    expect(todayCell?.getAttribute('aria-label')).toContain('event');

    const moveSpy = vi.fn();
    cal.On('BeforeEventMove', moveSpy);
    cal.OpenEventEditDialog('e1');
    const calStart = cHost.querySelector<HTMLInputElement>('[data-mj-cal-edit-start="e1"]')!;
    calStart.value = '2026-06-15';
    cHost.querySelector<HTMLButtonElement>('[data-mj-cal-edit-save="e1"]')!.click();
    expect(moveSpy).toHaveBeenCalledTimes(1);
    cal.Destroy();
  });

  it('Part 2 #9 Map (D4), #10 Cluster, #11 Tag Cloud, #12 Graph (D5), #13 Hierarchy & Tree (D6)', () => {
    // Map (D4): 1-Tab-stop viewport, markers not individual Tab stops, Select by list, View as table
    const mHost = makeHost();
    const map = new MJMapController({
      Container: mHost,
      AriaLabel: 'Office locations',
      Records: [
        { ID: 'm1', Name: 'NYC', Latitude: 40.71, Longitude: -74.0 },
        { ID: 'm2', Name: 'SFO', Latitude: 37.77, Longitude: -122.41 },
      ],
      Config: { latitudeField: 'Latitude', longitudeField: 'Longitude', labelField: 'Name' },
    });
    const viewport = mHost.querySelector<HTMLElement>('[data-mj-map-viewport="true"]')!;
    expect(viewport.getAttribute('tabindex')).toBe('0');
    expect(mHost.querySelectorAll('[data-pin-key][tabindex="0"]').length).toBe(0);
    viewport.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(mHost.querySelectorAll('[data-pin-key][tabindex="0"]').length).toBe(1);
    expect(mHost.querySelector('[data-mj-map-select-list="true"]')).not.toBeNull();
    expect(mHost.querySelector('[data-mj-table-toggle="true"]')).not.toBeNull();
    map.Destroy();

    // Cluster: figure role, distinct shapes, Select cluster button, View as table
    const clHost = makeHost();
    const cluster = new MJClusterScatterController({
      Container: clHost,
      AriaLabel: 'Customer segments',
      Records: [
        { ID: 'p1', Name: 'P1', X: 1, Y: 2, Cluster: 0 },
        { ID: 'p2', Name: 'P2', X: 10, Y: 12, Cluster: 1 },
      ],
      Config: { xField: 'X', yField: 'Y', labelField: 'Name', clusterField: 'Cluster' },
    });
    expect(cluster.RootElement?.getAttribute('role')).toBe('figure');
    expect(clHost.querySelectorAll('.mj-cluster-points [data-cluster-shape]').length).toBe(2);
    expect(clHost.querySelectorAll('.mj-cluster-legend [data-cluster-shape]').length).toBeGreaterThanOrEqual(1);
    expect(clHost.querySelector('[data-mj-select-cluster]')).not.toBeNull();
    expect(clHost.querySelector('[data-mj-table-toggle="true"]')).not.toBeNull();
    cluster.Destroy();

    // Tag Cloud: list/listitem + roving button with weight + View as table
    const wcHost = makeHost();
    const wc = new MJWordCloudController({
      Container: wcHost,
      AriaLabel: 'Popular tags',
      Records: [
        { ID: 'w1', Status: 'Predictive Studio' },
        { ID: 'w2', Status: 'Predictive Studio' },
        { ID: 'w3', Status: 'Workflows' },
      ],
      Config: { fieldName: 'Status' },
    });
    expect(wcHost.querySelector('[role="list"]')?.getAttribute('aria-label')).toContain('weight');
    expect(wcHost.querySelectorAll('[role="listitem"]').length).toBe(2);
    expect(wcHost.querySelectorAll('[data-tag][tabindex="0"]').length).toBe(1);
    expect(wcHost.querySelector('[data-mj-table-toggle="true"]')).not.toBeNull();
    wc.Destroy();

    // Graph (D5): neighbor Up/Down cycling, Enter travel, Backspace return, Pause/Resume layout, View as table
    const grHost = makeHost();
    const graph = new MJGraphController({
      Container: grHost,
      AriaLabel: 'Dependency graph',
      Nodes: [
        { ID: 'n1', Label: 'Alice', Category: 'Person' },
        { ID: 'n2', Label: 'Project X', Category: 'Project' },
      ],
      Edges: [{ ID: 'e1', SourceID: 'n1', TargetID: 'n2', Label: 'owns' }],
    });
    const node1 = grHost.querySelector<SVGElement>('[data-node-id="n1"]')!;
    expect(node1.getAttribute('aria-label')).toContain('Alice, Person, 1 connection');
    node1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    FlushLiveAnnouncements(document);
    expect(GetLastLiveAnnouncement('polite', document)).toContain('Project X');
    expect(GetLastLiveAnnouncement('polite', document)).toContain('owns');
    node1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(grHost.querySelector('[data-node-id="n2"]')?.getAttribute('tabindex')).toBe('0');
    const node2 = grHost.querySelector<SVGElement>('[data-node-id="n2"]')!;
    node2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', bubbles: true }));
    expect(grHost.querySelector('[data-node-id="n1"]')?.getAttribute('tabindex')).toBe('0');
    expect(grHost.querySelector('[data-mj-graph-pause="true"]')).not.toBeNull();
    expect(grHost.querySelector('[data-mj-table-toggle="true"]')).not.toBeNull();
    graph.Destroy();

    // Hierarchy & Tree (D6): aria-level, aria-setsize, aria-posinset, type-ahead, Move-to dialog, radial keeps tree semantics
    const hcHost = makeHost();
    const hc = new MJHierarchyController({
      Container: hcHost,
      AriaLabel: 'Org chart',
      Records: [
        { ID: 'r1', Name: 'CEO', ParentID: null },
        { ID: 'r2', Name: 'VP Eng', ParentID: 'r1' },
        { ID: 'r3', Name: 'VP Sales', ParentID: 'r1' },
      ],
      Config: { parentIdField: 'ParentID', labelField: 'Name', orientation: 'radial', allowDragDropReparent: true },
    });
    expect(hcHost.querySelector('[role="tree"]')).not.toBeNull();
    const r2 = hcHost.querySelector<HTMLElement>('[data-node-id="r2"]')!;
    expect(r2.getAttribute('aria-level')).toBe('2');
    expect(r2.getAttribute('aria-posinset')).toBe('1');
    expect(r2.getAttribute('aria-setsize')).toBe('2');
    const reparentSpy = vi.fn();
    hc.On('BeforeNodeReparent', reparentSpy);
    hc.OpenMoveNodeDialog('r3');
    const sel = hcHost.querySelector<HTMLSelectElement>('[data-mj-move-parent-select="r3"]')!;
    sel.value = 'r2';
    hcHost.querySelector<HTMLButtonElement>('[data-mj-move-confirm="r3"]')!.click();
    expect(reparentSpy).toHaveBeenCalledTimes(1);
    hc.Destroy();

    const trHost = makeHost();
    const tree = new MJTreeController({
      Container: trHost,
      AriaLabel: 'Folders',
      Records: [
        { ID: 'f1', Name: 'Docs', ParentID: null },
        { ID: 'f2', Name: 'Reports', ParentID: 'f1' },
      ],
      Config: { parentIdField: 'ParentID', labelField: 'Name', allowDragDropReparent: true },
    });
    expect(trHost.querySelector('[data-tree-node-id="f2"]')?.getAttribute('aria-posinset')).toBe('1');
    expect(trHost.querySelector('[data-tree-node-id="f2"]')?.getAttribute('aria-setsize')).toBe('1');
    tree.Destroy();
  });

  it('Part 3 #7: WIDGET_KEYBOARD_MAP covers all 13 display modalities (+ Tree) and all 9 Chart variants', () => {
    const requiredIds = [
      'grid', 'cards', 'kanban', 'chart', 'pivot', 'timeline',
      'gantt', 'calendar', 'map', 'cluster', 'tagcloud', 'graph', 'hierarchy', 'tree',
    ];
    for (const id of requiredIds) {
      const spec = WIDGET_KEYBOARD_MAP[id];
      expect(spec, `missing keyboard spec for ${id}`).toBeDefined();
      expect(spec!.Bindings.length).toBeGreaterThanOrEqual(4);
      expect(spec!.RootRole).not.toBe('application');
    }
    const chartVariants = WIDGET_KEYBOARD_MAP['chart']!.VariantBindings!.map((v) => v.Variant);
    expect(chartVariants).toEqual(['bar', 'column', 'line', 'area', 'pie', 'donut', 'scatter', 'bubble', 'combo']);
  });

  it('Part 3 #2: axe-core reports ZERO violations across all 14 L1 widgets in both Light and Dark themes', async () => {
    const todayIso = new Date().toISOString().slice(0, 10);

    for (const theme of ['light', 'dark'] as const) {
      if (theme === 'dark') {
        document.documentElement.setAttribute('data-theme', 'dark');
      } else {
        document.documentElement.removeAttribute('data-theme');
      }

      const cases: Array<{ Name: string; Mount: (host: HTMLElement) => { Destroy(): void } }> = [
        {
          Name: `Grid (${theme})`,
          Mount: (Container) => new MJGridController({ Container, AriaLabel: 'Grid', UseSemanticTable: true, Records: [{ ID: '1', Name: 'Row 1', Amount: 10 }], Schema: SAMPLE_SCHEMA }),
        },
        {
          Name: `Cards (${theme})`,
          Mount: (Container) => new MJCardGalleryController({ Container, AriaLabel: 'Cards', Records: [{ ID: '1', Name: 'Card 1' }], Schema: SAMPLE_SCHEMA }),
        },
        {
          Name: `Kanban (${theme})`,
          Mount: (Container) => new MJKanbanController({ Container, AriaLabel: 'Kanban', Records: [{ ID: '1', Name: 'Task 1', Status: 'Todo' }, { ID: '2', Name: 'Task 2', Status: 'Done' }], Schema: SAMPLE_SCHEMA, Config: { columnField: 'Status', titleField: 'Name' } }),
        },
        {
          Name: `Chart (${theme})`,
          Mount: (Container) => new MJChartController({ Container, AriaLabel: 'Chart', Records: [{ ID: '1', Status: 'Q1', Amount: 10 }], Config: { categoryField: 'Status', valueField: 'Amount', op: 'sum' } }),
        },
        {
          Name: `Pivot (${theme})`,
          Mount: (Container) => new MJPivotController({ Container, AriaLabel: 'Pivot', Records: [{ ID: '1', Name: 'A', Status: 'Open', Amount: 10 }], Schema: SAMPLE_SCHEMA, Config: { rowFields: ['Status'], columnFields: ['Name'], values: [{ field: 'Amount', op: 'sum' }] } }),
        },
        {
          Name: `Timeline (${theme})`,
          Mount: (Container) => new MJTimelineController({ Container, AriaLabel: 'Timeline', Records: [{ ID: '1', Name: 'Milestone', StartDate: '2026-03-01' }], Schema: SAMPLE_SCHEMA, Config: { dateField: 'StartDate', titleField: 'Name' } }),
        },
        {
          Name: `Gantt (${theme})`,
          Mount: (Container) => new MJGanttController({ Container, AriaLabel: 'Gantt', Records: [{ ID: '1', Name: 'Task 1', StartDate: '2026-05-04', EndDate: '2026-05-08', ProgressPct: 40 }], Config: { startDateField: 'StartDate', endDateField: 'EndDate', titleField: 'Name', progressField: 'ProgressPct' } }),
        },
        {
          Name: `Calendar (${theme})`,
          Mount: (Container) => new MJCalendarController({ Container, AriaLabel: 'Calendar', Records: [{ ID: '1', Name: 'Event 1', StartDate: todayIso, EndDate: todayIso }], Config: { startFieldName: 'StartDate', endFieldName: 'EndDate', titleField: 'Name' } }),
        },
        {
          Name: `Map (${theme})`,
          Mount: (Container) => new MJMapController({ Container, AriaLabel: 'Map', Records: [{ ID: '1', Name: 'NYC', Latitude: 40.71, Longitude: -74.0 }], Config: { latitudeField: 'Latitude', longitudeField: 'Longitude', labelField: 'Name' } }),
        },
        {
          Name: `Cluster (${theme})`,
          Mount: (Container) => new MJClusterScatterController({ Container, AriaLabel: 'Cluster', Records: [{ ID: '1', Name: 'P1', X: 1, Y: 2, Cluster: 0 }], Config: { xField: 'X', yField: 'Y', labelField: 'Name', clusterField: 'Cluster' } }),
        },
        {
          Name: `TagCloud (${theme})`,
          Mount: (Container) => new MJWordCloudController({ Container, AriaLabel: 'Tag Cloud', Records: [{ ID: '1', Status: 'AI' }], Config: { fieldName: 'Status' } }),
        },
        {
          Name: `Graph (${theme})`,
          Mount: (Container) => new MJGraphController({ Container, AriaLabel: 'Graph', Nodes: [{ ID: 'n1', Label: 'A', Category: 'Node' }, { ID: 'n2', Label: 'B', Category: 'Node' }], Edges: [{ ID: 'e1', SourceID: 'n1', TargetID: 'n2', Label: 'links' }] }),
        },
        {
          Name: `Hierarchy (${theme})`,
          Mount: (Container) => new MJHierarchyController({ Container, AriaLabel: 'Hierarchy', Records: [{ ID: 'r1', Name: 'Root', ParentID: null }, { ID: 'r2', Name: 'Child', ParentID: 'r1' }], Config: { parentIdField: 'ParentID', labelField: 'Name' } }),
        },
        {
          Name: `Tree (${theme})`,
          Mount: (Container) => new MJTreeController({ Container, AriaLabel: 'Tree', Records: [{ ID: 't1', Name: 'Root', ParentID: null }, { ID: 't2', Name: 'Child', ParentID: 't1' }], Config: { parentIdField: 'ParentID', labelField: 'Name' } }),
        },
      ];

      for (const tc of cases) {
        const host = makeHost();
        const ctrl = tc.Mount(host);
        expect(host.querySelector('[aria-live]'), `${tc.Name} must not embed per-widget aria-live`).toBeNull();
        await expectZeroAxeViolations(host, tc.Name);
        ctrl.Destroy();
        host.remove();
      }
    }
  }, 30000);
  it('Opus adversarial verification: C1 dialog survives refresh + focus never body, H3 Gantt Enter/E, H5 1-Tab-stop, H7 zero per-widget live roles, H8 standalone card, H9 unique chart patterns, M4/M5/M8/M9/M10', () => {
    // C1: Grid OpenColumnMenu stays open across MoveColumn/StepColumnWidth Refresh and restores focus (never body)
    const gridHost = makeHost();
    const grid = new MJGridController({
      Schema: SAMPLE_SCHEMA,
      Records: [{ ID: '1', Name: 'Alpha', Status: 'Open', Region: 'East', Amount: 100 }, { ID: '2', Name: 'Beta', Status: 'Done', Region: 'West', Amount: 200 }],
      AriaLabel: 'Orders grid',
      UseSemanticTable: true,
    });
    grid.Mount(gridHost);
    grid.OpenColumnMenu('Name');
    const dialogBefore = gridHost.querySelector('[data-mj-a11y-dialog="true"]');
    expect(dialogBefore).toBeTruthy();
    const widenBtn = dialogBefore?.querySelector<HTMLButtonElement>('button[aria-label*="Widen"]');
    widenBtn?.click();
    expect(gridHost.querySelector('[data-mj-a11y-dialog="true"]')).toBeTruthy(); // C1: dialog stayed open across Refresh!
    const doneBtn = Array.from(gridHost.querySelectorAll<HTMLButtonElement>('[data-mj-a11y-dialog="true"] button')).find((b) => b.textContent === 'Done');
    doneBtn?.click();
    expect(gridHost.querySelector('[data-mj-a11y-dialog="true"]')).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
    // H5: per-row checkboxes & header menu buttons have tabindex="-1"
    for (const cb of Array.from(gridHost.querySelectorAll('[data-mj-row-checkbox]'))) {
      expect(cb.getAttribute('tabindex')).toBe('-1');
    }
    for (const menuBtn of Array.from(gridHost.querySelectorAll('[data-mj-col-menu]'))) {
      expect(menuBtn.getAttribute('tabindex')).toBe('-1');
    }
    expect(gridHost.querySelectorAll('[aria-live], [role="alert"], [role="status"], [role="log"]').length).toBe(0);
    grid.Destroy();

    // H3 + C1 + M4: Gantt Enter/E opens edit dialog, Save restores focus to task row (not body), sibling posinset/setsize
    const ganttHost = makeHost();
    const gantt = new MJGanttController({
      Schema: SAMPLE_SCHEMA,
      Records: [
        { ID: 'p1', Name: 'Phase 1', StartDate: '2026-01-01', EndDate: '2026-01-20', Progress: 50, ParentID: null },
        { ID: 't1', Name: 'Task Alpha', StartDate: '2026-01-01', EndDate: '2026-01-05', Progress: 100, ParentID: 'p1' },
        { ID: 't2', Name: 'Task Beta', StartDate: '2026-01-06', EndDate: '2026-01-10', Progress: 20, ParentID: 'p1' },
      ],
      Config: { startDateField: 'StartDate', endDateField: 'EndDate', titleField: 'Name', progressField: 'Progress', parentIdField: 'ParentID' },
      AriaLabel: 'Roadmap gantt',
    });
    gantt.Mount(ganttHost);
    const rowT1 = ganttHost.querySelector<HTMLElement>('[data-task-id="t1"]');
    expect(rowT1?.getAttribute('aria-posinset')).toBe('1');
    expect(rowT1?.getAttribute('aria-setsize')).toBe('2');
    rowT1?.dispatchEvent(new KeyboardEvent('keydown', { key: 'e', bubbles: true }));
    expect(ganttHost.querySelector('[data-mj-a11y-dialog="true"]')).toBeTruthy();
    const ganttSave = Array.from(ganttHost.querySelectorAll<HTMLButtonElement>('[data-mj-a11y-dialog="true"] button')).find((b) => b.textContent === 'Save');
    ganttSave?.click();
    expect(document.activeElement).not.toBe(document.body);
    gantt.Destroy();

    // H8: Standalone RenderRecordCardDom omits role="listitem"
    const standaloneCard = RenderRecordCardDom(document, {
      Record: { ID: '1', Name: 'Alpha', Status: 'Open', Region: 'East', Amount: 100 },
      CardKey: '1',
      Schema: SAMPLE_SCHEMA,
      Selected: true,
    });
    expect(standaloneCard.getAttribute('role')).toBeNull();
    expect(standaloneCard.getAttribute('aria-label')).toContain('selected');

    // H9: Multi-series charts render unique per-instance pattern IDs and apply pattern overlays
    const chartHostA = makeHost();
    const chartHostB = makeHost();
    const chartCfg = { categoryField: 'Status', seriesField: 'Region', valueFields: ['Amount'] };
    const chartRecs = [
      { ID: '1', Status: 'Open', Region: 'East', Amount: 100 },
      { ID: '2', Status: 'Open', Region: 'West', Amount: 150 },
    ];
    const chartA = new MJChartController({ Schema: SAMPLE_SCHEMA, Records: chartRecs, Config: chartCfg, AriaLabel: 'Chart A' });
    const chartB = new MJChartController({ Schema: SAMPLE_SCHEMA, Records: chartRecs, Config: chartCfg, AriaLabel: 'Chart B' });
    chartA.Mount(chartHostA);
    chartB.Mount(chartHostB);
    const patIdsA = Array.from(chartHostA.querySelectorAll('pattern')).map((el) => el.id);
    const patIdsB = Array.from(chartHostB.querySelectorAll('pattern')).map((el) => el.id);
    expect(patIdsA.length).toBeGreaterThan(0);
    expect(patIdsA[0]).not.toBe(patIdsB[0]);
    expect(chartHostA.querySelectorAll('.mj-chart-pattern-overlay').length).toBeGreaterThan(0);
    chartA.Destroy();
    chartB.Destroy();

    // M5: Graph SelectNode sets aria-pressed and never aria-selected
    const graphHost = makeHost();
    const graph = new MJGraphController({
      Schema: SAMPLE_SCHEMA,
      Records: [{ ID: '1', Name: 'Alpha', Status: 'Open', Region: 'East', Amount: 100 }, { ID: '2', Name: 'Beta', Status: 'Done', Region: 'West', Amount: 200 }],
      Nodes: [
        { ID: 'n1', Label: 'Alpha', Category: 'Core' },
        { ID: 'n2', Label: 'Beta', Category: 'Edge' },
        { ID: 'n3', Label: 'Gamma', Category: 'Edge' },
      ],
      Edges: [
        { ID: 'edge-1', SourceID: 'n1', TargetID: 'n2', Label: 'links' },
        { ID: 'edge-2', SourceID: 'n2', TargetID: 'n3', Label: 'feeds' },
      ],
      AriaLabel: 'Dependency graph',
    });
    graph.Mount(graphHost);
    graph.SelectNode('n1');
    const n1El = graphHost.querySelector('[data-node-id="n1"]');
    expect(n1El?.getAttribute('aria-pressed')).toBe('true');
    expect(n1El?.getAttribute('aria-selected')).toBeNull();

    // F-7: Graph edges are keyboard focusable (roving tabindex) and activate via Enter / Space, clearing on Escape
    const edge1El = graphHost.querySelector<SVGElement>('.mj-edge-path[data-edge-id="edge-1"]')!;
    const edge2El = graphHost.querySelector<SVGElement>('.mj-edge-path[data-edge-id="edge-2"]')!;
    expect(edge1El.getAttribute('role')).toBe('button');
    expect(edge1El.getAttribute('tabindex')).toBe('0');
    expect(edge2El.getAttribute('tabindex')).toBe('-1');

    const selectedEdgeIds: string[] = [];
    graph.On('AfterGraphEdgeSelect', (args) => selectedEdgeIds.push(args.EdgeId));

    edge1El.focus();
    edge1El.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(graph.SelectedEdgeId).toBe('edge-1');
    expect(edge1El.getAttribute('aria-pressed')).toBe('true');
    expect(selectedEdgeIds).toEqual(['edge-1']);

    edge1El.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(edge2El.getAttribute('tabindex')).toBe('0');
    edge2El.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(graph.SelectedEdgeId).toBe('edge-2');
    expect(edge2El.getAttribute('aria-pressed')).toBe('true');
    expect(edge1El.getAttribute('aria-pressed')).toBe('false');
    expect(selectedEdgeIds).toEqual(['edge-1', 'edge-2']);

    edge2El.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(graph.SelectedEdgeId).toBeNull();
    expect(edge2El.getAttribute('aria-pressed')).toBe('false');
    graph.Destroy();

    // M8: Pivot MoveFieldToZone moving last value does not keep duplicate in values
    const pivotHost = makeHost();
    const pivot = new MJPivotController({
      Schema: SAMPLE_SCHEMA,
      Records: [{ ID: '1', Name: 'Alpha', Status: 'Open', Region: 'East', Amount: 100 }, { ID: '2', Name: 'Beta', Status: 'Done', Region: 'West', Amount: 200 }],
      Config: { rowFields: ['Region'], columnFields: ['Status'], values: [{ field: 'Amount', op: 'sum' }] },
      AriaLabel: 'Sales pivot',
    });
    pivot.Mount(pivotHost);
    pivot.MoveFieldToZone('Amount', 'rows');
    expect(pivot.Config.rowFields).toContain('Amount');
    expect((pivot.Config.values ?? []).some((v) => v.field === 'Amount')).toBe(false);
    pivot.Destroy();

    // M6: clearing AriaLabelledBy removes stale aria-labelledby and restores aria-label
    const lblHost = makeHost();
    const lblCtrl = new MJCardGalleryController({
      Schema: SAMPLE_SCHEMA,
      Records: [{ ID: '1', Name: 'Alpha', Status: 'Open', Region: 'East', Amount: 100 }],
      AriaLabel: 'Cards fallback',
      AriaLabelledBy: 'external-heading',
    });
    lblCtrl.Mount(lblHost);
    const rootEl = lblHost.querySelector('.mj-display-root');
    expect(rootEl?.getAttribute('aria-labelledby')).toBe('external-heading');
    lblCtrl.Update({ AriaLabelledBy: undefined });
    expect(rootEl?.getAttribute('aria-labelledby')).toBeNull();
    expect(rootEl?.getAttribute('aria-label')).toBe('Cards fallback');
    lblCtrl.Destroy();
  });
});
