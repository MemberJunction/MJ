// @vitest-environment jsdom
import { render, cleanup } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { DisplayRecord, IDatasetSchema } from '@memberjunction/display-core';
import { PivotTable } from '../components/PivotTable.js';

const SCHEMA: IDatasetSchema = {
  Name: 'CompetitionEntries',
  KeyFields: ['ID'],
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsKey: true },
    { Name: 'Style', DisplayName: 'Style', DataType: 'string' },
    { Name: 'Award', DisplayName: 'Award', DataType: 'string' },
    { Name: 'Entries', DisplayName: 'Entries', DataType: 'number' },
  ],
};

const DATA: DisplayRecord[] = [
  { ID: '1', Style: 'Cheddar', Award: 'Gold', Entries: 12 },
  { ID: '2', Style: 'Cheddar', Award: 'Silver', Entries: 8 },
  { ID: '3', Style: 'Cheddar', Award: 'Bronze', Entries: 5 },
  { ID: '4', Style: 'Cheddar', Award: 'None', Entries: 2 },
];

describe('PivotTable Conditional Formatting (L1R Pure Containment)', () => {
  afterEach(() => {
    cleanup();
  });

  it('delegates colorScale, colorByColumn, columnRules, valueRanges, and iconSet straight to L1 MJPivotController', () => {
    const { container } = render(
      <PivotTable
        Data={DATA}
        Schema={SCHEMA}
        Config={{
          rowFields: ['Style'],
          columnFields: ['Award'],
          values: [{ field: 'Entries', op: 'sum', label: 'Entries' }],
          cellVisualization: 'databars',
          colorByColumn: true,
          iconSet: 'medals',
          columnRules: [{ columnKey: 'Silver', tone: 'info' }],
          valueRanges: [{ min: 10, tone: 'warning', icon: 'fa-solid fa-trophy', label: 'Top Award' }],
        }}
      />,
    );

    expect(container.querySelector('th[data-mj-pivot-col-tone="warning"]')).not.toBeNull();
    expect(container.querySelector('th[data-mj-pivot-col-tone="info"]')).not.toBeNull();
    expect(container.querySelector('th[data-mj-pivot-col-tone="accent-3"]')).not.toBeNull();
    expect(container.querySelector('th[data-mj-pivot-col-tone="neutral"]')).not.toBeNull();
    expect(container.querySelector('.mj-pivot-databar-bg[data-mj-pivot-tone="warning"]')).not.toBeNull();
    expect(container.querySelector('i.fa-trophy[data-mj-pivot-icon="true"]')).not.toBeNull();
  });

  it('renders traffic-light heatmap tints via L1 without duplicating formatting logic', () => {
    const { container } = render(
      <PivotTable
        Data={DATA}
        Schema={SCHEMA}
        Config={{
          rowFields: ['Style'],
          columnFields: ['Award'],
          values: [{ field: 'Entries', op: 'sum', label: 'Entries' }],
          cellVisualization: 'heatmap',
          colorScale: 'traffic-light',
          iconSet: 'arrows',
        }}
      />,
    );

    expect(container.querySelectorAll('td.mj-pivot-cell--heatmap').length).toBeGreaterThan(0);
    expect(container.querySelector('td[data-mj-pivot-tone="success"]')).not.toBeNull();
    expect(container.querySelector('td[data-mj-pivot-tone="danger"]')).not.toBeNull();
    expect(container.querySelector('i.fa-arrow-trend-up[data-mj-pivot-icon="true"]')).not.toBeNull();
  });
});
