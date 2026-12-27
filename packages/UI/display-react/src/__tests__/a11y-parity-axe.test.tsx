// @vitest-environment jsdom
import { createElement } from 'react';
import { render, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import axe from 'axe-core';
import { DisposeLiveAnnouncer } from '@memberjunction/ui-primitives-core/core';
import type { IDatasetSchema } from '@memberjunction/display-core';
import {
  CalendarDisplay,
  CardGallery,
  ChartDisplay,
  ClusterScatter,
  DataGrid,
  GanttChart,
  GraphDisplay,
  HierarchyTree,
  KanbanBoard,
  MapDisplay,
  PivotTable,
  TimelineFeed,
  TreeView,
  WordCloud,
} from '../index.js';

const JSDOM_DISABLED_AXE_RULES = {
  'color-contrast': { enabled: false },
  region: { enabled: false },
  'landmark-one-main': { enabled: false },
  'page-has-heading-one': { enabled: false },
  bypass: { enabled: false },
};

const SCHEMA: IDatasetSchema = {
  Name: 'Items',
  KeyFields: ['ID'],
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsPrimaryKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'category' },
    { Name: 'Amount', DisplayName: 'Amount', DataType: 'number', SemanticRole: 'metric' },
    { Name: 'StartDate', DisplayName: 'Start', DataType: 'date', IsDateOnly: true },
    { Name: 'EndDate', DisplayName: 'End', DataType: 'date', IsDateOnly: true },
  ],
};

describe('L1R React Display Widgets — axe-core zero-violation parity (Light & Dark) + D1 HideTableToggle', () => {
  afterEach(() => {
    cleanup();
    document.documentElement.removeAttribute('data-theme');
    DisposeLiveAnnouncer(document);
  });

  it('passes axe-core with zero violations across all 14 L1R React widgets in Light and Dark themes', async () => {
    const todayIso = new Date().toISOString().slice(0, 10);
    const records = [
      { ID: '1', Name: 'Alpha', Status: 'Open', Amount: 100, StartDate: todayIso, EndDate: todayIso, Latitude: 40.71, Longitude: -74.0, X: 1, Y: 2, Cluster: 0, ParentID: null },
      { ID: '2', Name: 'Beta', Status: 'Done', Amount: 200, StartDate: todayIso, EndDate: todayIso, Latitude: 37.77, Longitude: -122.41, X: 5, Y: 8, Cluster: 1, ParentID: '1' },
    ];

    const widgets = [
      { Name: 'DataGrid', El: () => createElement(DataGrid, { Data: records, Schema: SCHEMA, AriaLabel: 'Grid' }) },
      { Name: 'CardGallery', El: () => createElement(CardGallery, { Data: records, Schema: SCHEMA, AriaLabel: 'Cards' }) },
      { Name: 'KanbanBoard', El: () => createElement(KanbanBoard, { Data: records, Schema: SCHEMA, AriaLabel: 'Kanban', Config: { columnField: 'Status', titleField: 'Name' } }) },
      { Name: 'ChartDisplay', El: () => createElement(ChartDisplay, { Data: records, Schema: SCHEMA, AriaLabel: 'Chart', Summary: 'Two statuses', Config: { categoryField: 'Status', valueField: 'Amount', op: 'sum' } }) },
      { Name: 'PivotTable', El: () => createElement(PivotTable, { Data: records, Schema: SCHEMA, AriaLabel: 'Pivot', Config: { rowFields: ['Status'], columnFields: ['Name'], values: [{ field: 'Amount', op: 'sum' }] } }) },
      { Name: 'TimelineFeed', El: () => createElement(TimelineFeed, { Data: records, Schema: SCHEMA, AriaLabel: 'Timeline', Config: { dateField: 'StartDate', titleField: 'Name' } }) },
      { Name: 'GanttChart', El: () => createElement(GanttChart, { Data: records, Schema: SCHEMA, AriaLabel: 'Gantt', Config: { startDateField: 'StartDate', endDateField: 'EndDate', titleField: 'Name' } }) },
      { Name: 'CalendarDisplay', El: () => createElement(CalendarDisplay, { Data: records, Schema: SCHEMA, AriaLabel: 'Calendar', Config: { startFieldName: 'StartDate', endFieldName: 'EndDate', titleField: 'Name' } }) },
      { Name: 'MapDisplay', El: () => createElement(MapDisplay, { Data: records, Schema: SCHEMA, AriaLabel: 'Map', Config: { latitudeField: 'Latitude', longitudeField: 'Longitude', labelField: 'Name' } }) },
      { Name: 'ClusterScatter', El: () => createElement(ClusterScatter, { Data: records, Schema: SCHEMA, AriaLabel: 'Cluster', Config: { xField: 'X', yField: 'Y', labelField: 'Name', clusterField: 'Cluster' } }) },
      { Name: 'WordCloud', El: () => createElement(WordCloud, { Data: records, Schema: SCHEMA, AriaLabel: 'WordCloud', Config: { fieldName: 'Status' } }) },
      { Name: 'GraphDisplay', El: () => createElement(GraphDisplay, { Data: records, Schema: SCHEMA, AriaLabel: 'Graph', Nodes: [{ ID: '1', Label: 'Alpha', Category: 'A' }, { ID: '2', Label: 'Beta', Category: 'B' }], Edges: [{ ID: 'e1', SourceID: '1', TargetID: '2', Label: 'to' }] }) },
      { Name: 'HierarchyTree', El: () => createElement(HierarchyTree, { Data: records, Schema: SCHEMA, AriaLabel: 'Hierarchy', Config: { parentIdField: 'ParentID', labelField: 'Name' } }) },
      { Name: 'TreeView', El: () => createElement(TreeView, { Data: records, Schema: SCHEMA, AriaLabel: 'Tree', Config: { parentIdField: 'ParentID', labelField: 'Name' } }) },
    ];

    for (const theme of ['light', 'dark'] as const) {
      if (theme === 'dark') document.documentElement.setAttribute('data-theme', 'dark');
      else document.documentElement.removeAttribute('data-theme');

      for (const w of widgets) {
        const { container, unmount } = render(w.El());
        expect(container.querySelector('[aria-live]'), `${w.Name} (${theme}) has per-widget aria-live`).toBeNull();
        const res = await axe.run(container, { rules: JSDOM_DISABLED_AXE_RULES });
        expect(res.violations, `${w.Name} (${theme}) axe violations: ${JSON.stringify(res.violations.map((v) => v.id))}`).toEqual([]);
        unmount();
      }
    }
  }, 30000);

  it('forwards HideTableToggle, Summary, and AriaLabelledBy cleanly from L1R props to L1 controller', () => {
    const { container, unmount } = render(
      createElement(ChartDisplay, {
        Data: [{ ID: '1', Status: 'Q1', Amount: 42 }],
        Schema: SCHEMA,
        AriaLabel: 'Revenue',
        Summary: 'Custom summary text',
        HideTableToggle: true,
        Config: { categoryField: 'Status', valueField: 'Amount', op: 'sum' },
      }),
    );
    expect(container.querySelector('[data-mj-summary="true"]')?.textContent).toBe('Custom summary text');
    expect(container.querySelector('[data-mj-table-toggle="true"]')).toBeNull();
    unmount();
  });
  it('isolates OnAnnouncement per widget via Source tagging (H10)', () => {
    const msgsA: string[] = [];
    const msgsB: string[] = [];
    const { container } = render(
      <>
        <ChartDisplay
          Data={[{ ID: '1', Status: 'Q1', Amount: 42 }]}
          Schema={SCHEMA}
          Config={{ categoryField: 'Status', valueField: 'Amount', op: 'sum' }}
          AriaLabel="Chart A"
          OnAnnouncement={(m) => msgsA.push(m)}
        />
        <ChartDisplay
          Data={[{ ID: '2', Status: 'Q2', Amount: 84 }]}
          Schema={SCHEMA}
          Config={{ categoryField: 'Status', valueField: 'Amount', op: 'sum' }}
          AriaLabel="Chart B"
          OnAnnouncement={(m) => msgsB.push(m)}
        />
      </>,
    );
    const toggleA = container.querySelectorAll<HTMLButtonElement>('[data-mj-table-toggle="true"]')[0];
    expect(toggleA).toBeTruthy();
    toggleA!.click();
    expect(msgsA.length).toBeGreaterThan(0);
    expect(msgsB.length).toBe(0);
  });
});
