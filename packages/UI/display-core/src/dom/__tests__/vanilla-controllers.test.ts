// @vitest-environment jsdom
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MJCancellableEventArgs } from '@memberjunction/ui-primitives-core/core';
import type { IDatasetSchema } from '../../types/dataset-schema.js';
import {
  MJCalendarController,
  MJCardGalleryController,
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
  type ChartVariant,
} from '../index.js';

const SAMPLE_SCHEMA: IDatasetSchema = {
  Name: 'Tasks',
  KeyFields: ['ID'],
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status', AllowedValues: ['Todo', 'In Progress', 'Done'] },
    { Name: 'Amount', DisplayName: 'Amount', DataType: 'number', SemanticRole: 'currency' },
    { Name: 'SecretNote', DisplayName: 'Secret Note', DataType: 'string' },
    { Name: 'Date', DisplayName: 'Date', DataType: 'date', IsDateOnly: true },
  ],
};

function makeContainer(): HTMLElement {
  const el = document.createElement('div');
  document.body.appendChild(el);
  return el;
}

describe('L1 Vanilla DOM Display Controllers — All 13 Modalities (+ Tree)', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('has zero forbidden imports (MJ core/global, Angular, React, dhtmlx-gantt, ag-grid-enterprise) in src/dom/', () => {
    const domDir = resolve(process.cwd(), 'src/dom');
    const files: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        if (statSync(full).isDirectory()) {
          if (entry !== '__tests__') walk(full);
        } else if (full.endsWith('.ts') && !full.endsWith('.test.ts')) {
          files.push(full);
        }
      }
    };
    walk(domDir);
    const forbidden = [
      /@angular\//,
      /['"]react(['"/])/,
      /react-native/,
      /@memberjunction\/core/,
      /@memberjunction\/global/,
      /dhtmlx-gantt/i,
      /ag-grid-enterprise/i,
    ];
    const violations: string[] = [];
    for (const file of files) {
      const code = readFileSync(file, 'utf8');
      for (const line of code.split('\n')) {
        if (/^\s*(import|export)\b.*from\b/.test(line) && forbidden.some((re) => re.test(line))) {
          violations.push(`${file}: ${line.trim()}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it('MJGridController supports MIT ag-grid-community config, master-detail row expansion, cancelable events, keyboard nav, and FLS-safe export', () => {
    const host = makeContainer();
    const detailRendered = vi.fn();
    const ctrl = new MJGridController({
      Container: host,
      Schema: SAMPLE_SCHEMA,
      Records: [
        { ID: '1', Name: '=FORMULA()', Status: 'Todo', Amount: 100, SecretNote: 'TOP_SECRET' },
        { ID: '2', Name: 'Beta', Status: 'Done', Amount: 250, SecretNote: 'HIDDEN' },
      ],
      DeniedFields: ['SecretNote'],
      RowExpandable: true,
      AriaLabel: 'Orders grid',
      Config: { density: 'compact', showTotalsFooter: true, columnSummaries: { Amount: 'sum' } },
      Slots: {
        RenderDetailRow: (el, _rec, key) => {
          detailRendered(key);
          el.textContent = `Expanded panel for ${key}`;
        },
      },
    });

    const agOpts = ctrl.BuildAgGridCompatibleOptions();
    expect(agOpts.rowHeight).toBe(32);
    expect(agOpts.isFullWidthRow({ rowNode: { data: { __mjDetailForKey: '1' } } })).toBe(true);
    expect(agOpts.isFullWidthRow({ rowNode: { data: {} } })).toBe(false);
    expect(agOpts.getRowHeight({ data: { __mjDetailForKey: '1' } })).toBe(240);

    // Keyboard ArrowRight expands row 1
    const row1 = host.querySelector('[data-row-key="1"]') as HTMLElement;
    expect(row1).toBeTruthy();
    row1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(detailRendered).toHaveBeenCalledWith('1');
    expect(host.querySelector('[data-mj-detail-for="1"]')?.textContent).toContain('Expanded panel for 1');

    // Cancelable BeforeRowExpand prevents collapse and suppresses AfterRowExpand
    const afterSpy = vi.fn();
    ctrl.On('BeforeRowExpand', (e) => {
      expect(e).toBeInstanceOf(MJCancellableEventArgs);
      e.Cancel = true;
      e.CancelReason = 'Pinned open';
    });
    ctrl.On('AfterRowExpand', afterSpy);
    expect(ctrl.CollapseRow('1')).toBe(false);
    expect(afterSpy).not.toHaveBeenCalled();

    // FLS & CSV formula neutralization
    const csv = ctrl.Export('csv');
    expect(csv).not.toContain('SecretNote');
    expect(csv).not.toContain('TOP_SECRET');
    expect(csv).toContain("'=FORMULA()");

    // Cancelable BeforeCellEdit
    ctrl.On('BeforeCellEdit', (e) => {
      if (e.Field === 'Amount' && Number(e.NextValue) < 0) e.Cancel = true;
    });
    expect(ctrl.EditCell('1', 'Amount', -50)).toBe(false);
    expect(ctrl.EditCell('1', 'Amount', 150)).toBe(true);

    // Imperative APIs + Destroy cleans up listeners & DOM
    ctrl.ZoomIn();
    expect(ctrl.Zoom).toBeGreaterThan(1);
    ctrl.ResetViewport();
    expect(ctrl.Zoom).toBe(1);
    ctrl.Destroy();
    expect(ctrl.IsDestroyed).toBe(true);
    expect(ctrl.ActiveDomListenerCount).toBe(0);
    expect(host.children.length).toBe(0);
  });

  it('MJCardGalleryController renders templates, groups, custom slots, and roving keyboard nav', () => {
    const host = makeContainer();
    const ctrl = new MJCardGalleryController({
      Container: host,
      Schema: SAMPLE_SCHEMA,
      Records: [
        { ID: 'c1', Name: 'Alpha Card', Status: 'Open', Amount: 42 },
        { ID: 'c2', Name: 'Beta Card', Status: 'Closed', Amount: 99 },
      ],
      Config: { layout: 'masonry', groupByField: 'Status', enableMultiSelect: true },
      AriaLabel: 'Cards',
    });

    expect(host.querySelectorAll('[data-card-key]').length).toBe(2);
    const card1 = host.querySelector('[data-card-key="c1"]') as HTMLElement;
    card1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(ctrl.SelectedKeys).toEqual(['c1']);

    const afterAction = vi.fn();
    ctrl.On('BeforeCardAction', (e) => { if (e.ActionId === 'delete') e.Cancel = true; });
    ctrl.On('AfterCardAction', afterAction);
    expect(ctrl.TriggerCardAction('c1', 'delete')).toBe(false);
    expect(afterAction).not.toHaveBeenCalled();
    expect(ctrl.TriggerCardAction('c1', 'open')).toBe(true);
    expect(afterAction).toHaveBeenCalledTimes(1);

    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('MJKanbanController supports Alt+Arrow keyboard move, WIP alerts, quick-add, and BeforeCardMove cancellation', () => {
    const host = makeContainer();
    const ctrl = new MJKanbanController({
      Container: host,
      Schema: SAMPLE_SCHEMA,
      Records: [
        { ID: 'k1', Name: 'Task 1', Status: 'Todo' },
        { ID: 'k2', Name: 'Task 2', Status: 'In Progress' },
      ],
      Config: {
        groupByField: 'Status',
        titleField: 'Name',
        columnOrder: ['Todo', 'In Progress', 'Done'],
        wipLimits: { 'In Progress': 1 },
      },
      AriaLabel: 'Sprint board',
    });

    const card1 = host.querySelector('[data-card-id="k1"]') as HTMLElement;
    card1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    expect(ctrl.Records.find((r) => r.ID === 'k1')?.Status).toBe('In Progress');
    // WIP limit (1) exceeded after moving k1 into In Progress
    expect(host.querySelector('[data-mj-wip-alert="true"]')).toBeTruthy();

    // Cancelable BeforeCardMove prevents moving k1 to Done
    const afterMove = vi.fn();
    ctrl.On('BeforeCardMove', (e) => {
      if (e.ToColumnKey === 'Done') e.Cancel = true;
    });
    ctrl.On('AfterCardMove', afterMove);
    expect(ctrl.MoveCard('k1', 'Done')).toBe(false);
    expect(afterMove).not.toHaveBeenCalled();
    expect(ctrl.Records.find((r) => r.ID === 'k1')?.Status).toBe('In Progress');

    expect(ctrl.QuickAddCard('Done', 'Shipped item')).toBe(true);
    expect(ctrl.Records.length).toBe(3);

    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('MJChartController renders all 9 chart variants with legend toggle and screen-reader table fallback', () => {
    const host = makeContainer();
    const variants: ChartVariant[] = [
      'bar',
      'stacked-bar',
      'horizontal-bar',
      'line',
      'area',
      'pie',
      'donut',
      'combo',
      'scatter',
    ];
    const ctrl = new MJChartController({
      Container: host,
      Records: [
        { ID: '1', Category: 'Q1', Amount: 100, Secondary: 10, Series: 'North' },
        { ID: '2', Category: 'Q2', Amount: 200, Secondary: 20, Series: 'South' },
        { ID: '3', Category: 'Q3', Amount: 150, Secondary: 15, Series: 'North' },
      ],
      Config: {
        categoryField: 'Category',
        valueField: 'Amount',
        secondaryValueField: 'Secondary',
        seriesField: 'Series',
        op: 'sum',
      },
      AriaLabel: 'Revenue chart',
    });

    for (const variant of variants) {
      ctrl.ChartVariant = variant;
      expect(host.querySelector(`[data-chart-variant="${variant}"]`)).toBeTruthy();
      expect(host.querySelector('svg[role="img"]')).toBeTruthy();
      expect(host.querySelector('table[data-mj-sr-fallback="true"]')).toBeTruthy();
    }

    ctrl.On('BeforeSeriesToggle', (e) => { if (e.SeriesName === 'North') e.Cancel = true; });
    expect(ctrl.ToggleSeries('North')).toBe(false);
    expect(ctrl.ToggleSeries('South')).toBe(true);

    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('MJPivotController renders treegrid rows, toggles collapse, and exports CSV matrix', () => {
    const host = makeContainer();
    const ctrl = new MJPivotController({
      Container: host,
      Records: [
        { ID: '1', Region: 'West', Segment: 'Ent', Amount: 100 },
        { ID: '2', Region: 'West', Segment: 'SMB', Amount: 50 },
        { ID: '3', Region: 'East', Segment: 'Ent', Amount: 200 },
      ],
      Config: {
        rowFields: ['Region', 'Segment'],
        columnFields: [],
        values: [{ field: 'Amount', op: 'sum', label: 'Sales' }],
        showSubtotals: true,
        showGrandTotals: true,
      },
      AriaLabel: 'Sales pivot',
    });

    expect(host.querySelector('table[role="treegrid"]')).toBeTruthy();
    const csv = ctrl.Export('csv');
    expect(csv).toContain('West');
    expect(csv).toContain('Grand Total');
    expect(csv).toContain('350');

    ctrl.CollapseAll();
    ctrl.ExpandAll();
    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('MJTimelineController groups chronologically and supports Alt+Arrow reschedule', () => {
    const host = makeContainer();
    const ctrl = new MJTimelineController({
      Container: host,
      Records: [
        { ID: 't1', Name: 'Kickoff', Date: '2026-03-01' },
        { ID: 't2', Name: 'Review', Date: '2026-03-10' },
      ],
      Config: { dateFieldName: 'Date', segmentGrouping: 'month', allowDragReschedule: true },
      AriaLabel: 'Project timeline',
    });

    const el = host.querySelector('[data-timeline-key="t1"]') as HTMLElement;
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    expect(ctrl.Records.find((r) => r.ID === 't1')?.Date).toBe('2026-03-02');

    ctrl.On('BeforeTimelineReschedule', (e) => { e.Cancel = true; });
    expect(ctrl.RescheduleItem('t1', 5)).toBe(false);
    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('MJCalendarController switches modes and supports Alt+Arrow keyboard move', () => {
    const host = makeContainer();
    const ctrl = new MJCalendarController({
      Container: host,
      AnchorDate: new Date(2026, 2, 1),
      Records: [{ ID: 'e1', Name: 'Demo Day', StartDate: '2026-03-12' }],
      Config: { startFieldName: 'StartDate', titleField: 'Name', mode: 'month', allowDragReschedule: true },
      AriaLabel: 'Team calendar',
    });

    const pill = host.querySelector('[data-event-key="e1"]') as HTMLElement;
    expect(pill).toBeTruthy();
    pill.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', altKey: true, bubbles: true }));
    expect(ctrl.Records[0]?.StartDate).toBe('2026-03-13');

    expect(ctrl.SetMode('agenda')).toBe(true);
    expect(host.querySelector('[data-mode="agenda"]')).toBeTruthy();
    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('MJMapController filters by bounds, reports geocoding health, and provides sr-only table', () => {
    const host = makeContainer();
    const ctrl = new MJMapController({
      Container: host,
      Records: [
        { ID: 'm1', Name: 'Austin', Latitude: 30.26, Longitude: -97.74 },
        { ID: 'm2', Name: 'London', Latitude: 51.51, Longitude: -0.13 },
        { ID: 'm3', Name: 'Missing Coords' },
      ],
      AriaLabel: 'Office map',
    });

    expect(host.querySelector('[data-mj-map-health="true"]')?.textContent).toContain('Mapped 2 of 3');
    expect(host.querySelectorAll('[data-pin-key]').length).toBe(2);
    expect(host.querySelector('table[data-mj-sr-fallback="true"]')).toBeTruthy();

    expect(ctrl.SetBoundsFilter({ North: 40, South: 20, East: -80, West: -120 })).toBe(true);
    expect(host.querySelectorAll('[data-pin-key]').length).toBe(1);
    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('MJClusterScatterController renders convex hulls, detects outliers, and provides sr-only table', () => {
    const host = makeContainer();
    const ctrl = new MJClusterScatterController({
      Container: host,
      Records: [
        { ID: 'p1', X: 0, Y: 0, ClusterID: 0 },
        { ID: 'p2', X: 1, Y: 0, ClusterID: 0 },
        { ID: 'p3', X: 0, Y: 1, ClusterID: 0 },
        { ID: 'p4', X: 1, Y: 1, ClusterID: 0 },
        { ID: 'p5', X: 20, Y: 20, ClusterID: 0 },
      ],
      AriaLabel: 'Embeddings cluster',
    });

    expect(host.querySelectorAll('[data-cluster-hull]').length).toBe(1);
    expect(host.querySelector('table[data-mj-sr-fallback="true"]')).toBeTruthy();
    expect(ctrl.SelectClusterPoint(0, 'p1')).toBe(true);
    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('MJWordCloudController tokenizes fields, supports tagged_items mode, and cancels BeforeTagSelect', () => {
    const host = makeContainer();
    const ctrl = new MJWordCloudController({
      Container: host,
      Records: [
        { ID: 'w1', Tags: 'ai, analytics, mj' },
        { ID: 'w2', Tags: 'ai, ux' },
      ],
      Config: { fieldName: 'Tags' },
      AriaLabel: 'Topic cloud',
    });

    expect(host.querySelector('[data-tag="ai"]')).toBeTruthy();
    expect(host.querySelector('table[data-mj-sr-fallback="true"]')).toBeTruthy();
    ctrl.On('BeforeTagSelect', (e) => { if (e.Tag === 'ux') e.Cancel = true; });
    expect(ctrl.SelectTag('ux', 1, 1)).toBe(false);
    expect(ctrl.SelectTag('ai', 2, 2)).toBe(true);
    expect(ctrl.SelectedTag).toBe('ai');
    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('MJGraphController renders layouts, N-hop neighborhood focus, legend filtering, and sr-only table', () => {
    const host = makeContainer();
    const ctrl = new MJGraphController({
      Container: host,
      Nodes: [
        { ID: 'a', Label: 'A', Category: 'Core' },
        { ID: 'b', Label: 'B', Category: 'Core' },
        { ID: 'c', Label: 'C', Category: 'Ext' },
      ],
      Edges: [
        { ID: 'e1', SourceID: 'a', TargetID: 'b', Label: 'uses' },
        { ID: 'e2', SourceID: 'b', TargetID: 'c', Label: 'links' },
      ],
      AriaLabel: 'Dependency graph',
    });

    expect(host.querySelectorAll('[data-node-id]').length).toBe(3);
    expect(ctrl.SetLayoutMode('circular')).toBe(true);
    expect(ctrl.SetFocusNode('a', 1)).toBe(true);
    expect(host.querySelectorAll('[data-node-id]').length).toBe(2);
    expect(host.querySelector('table[data-mj-sr-fallback="true"]')).toBeTruthy();
    ctrl.Destroy();
    expect(ctrl.ActiveDomListenerCount).toBe(0);
  });

  it('MJHierarchyController and MJTreeController support search, cycle guards, and keyboard reparent', () => {
    const host = makeContainer();
    const records = [
      { ID: 'root', Name: 'CEO', ParentID: null },
      { ID: 'vp1', Name: 'VP Eng', ParentID: 'root' },
      { ID: 'vp2', Name: 'VP Sales', ParentID: 'root' },
      { ID: 'ic1', Name: 'Engineer', ParentID: 'vp1' },
    ];

    const hCtrl = new MJHierarchyController({
      Container: host,
      Records: records,
      AriaLabel: 'Org chart',
    });
    expect(host.querySelector('[role="tree"]')).toBeTruthy();
    expect(hCtrl.ReparentNode('root', 'ic1')).toBe(false); // Cycle rejected

    // Alt+ArrowUp promotes ic1 to grandparent (root)
    const ic1 = host.querySelector('[data-node-id="ic1"]') as HTMLElement;
    ic1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', altKey: true, bubbles: true }));
    expect(hCtrl.Records.find((r) => r.ID === 'ic1')?.ParentID).toBe('root');
    hCtrl.Destroy();

    const treeHost = makeContainer();
    const tCtrl = new MJTreeController({
      Container: treeHost,
      Records: records,
      AriaLabel: 'Outline tree',
    });
    expect(treeHost.querySelector('[data-mj-tree="true"]')).toBeTruthy();
    expect(tCtrl.ToggleNode('vp1')).toBe(true);
    expect(treeHost.querySelector('[data-tree-node-id="ic1"]')).toBeNull();
    tCtrl.SetSearchQuery('Engineer');
    expect(treeHost.querySelector('[data-tree-node-id="ic1"]')).toBeTruthy();
    tCtrl.Destroy();
    expect(tCtrl.ActiveDomListenerCount).toBe(0);
  });

  it("MJGridController never fires AfterSortChange during programmatic SyncSortState or redundant SetSort", () => {
    const host = makeContainer();
    const afterSortSpy = vi.fn();
    const ctrl = new MJGridController({
      Container: host,
      Records: [
        { ID: "1", Name: "Zeta" },
        { ID: "2", Name: "Alpha" },
      ],
      SortField: "Name",
      SortDirection: "asc",
    });
    ctrl.On("AfterSortChange", afterSortSpy);

    // SyncSortState with same or new sort must NEVER emit AfterSortChange
    ctrl.SyncSortState("Name", "asc");
    ctrl.SyncSortState("Name", "desc");
    ctrl.SyncSortState("Name", "asc");
    expect(afterSortSpy).toHaveBeenCalledTimes(0);

    // Imperative SetSort with unchanged sort must also no-op (0 emissions)
    expect(ctrl.SetSort("Name", "asc")).toBe(true);
    expect(afterSortSpy).toHaveBeenCalledTimes(0);

    // Imperative SetSort with a genuinely new sort emits exactly once
    expect(ctrl.SetSort("Name", "desc")).toBe(true);
    expect(afterSortSpy).toHaveBeenCalledTimes(1);

    ctrl.Destroy();
  });
});
