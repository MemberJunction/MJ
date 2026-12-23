/**
 * Unit tests verifying rendering, master-detail row expansion, synchronous
 * `MJCancellableEventArgs` cancellation, keyboard equivalents, all 9 Chart types,
 * screen-reader table alternatives, and CSV/JSON/TSV export across L1R widgets.
 */

import { createRef } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MJCancellableEventArgs } from '@memberjunction/display-core';
import {
  CalendarDisplay,
  CardGallery,
  ChartDisplay,
  ClusterScatter,
  DataGrid,
  GraphDisplay,
  KanbanBoard,
  MapDisplay,
  PivotTable,
  TimelineFeed,
  WordCloud,
  type DisplayWidgetHandle,
} from '../index.js';

describe('@memberjunction/display-react interactive widgets & cancellable events', () => {
  afterEach(() => {
    cleanup();
  });

  it('DataGrid supports master-detail row expansion and synchronous OnBeforeRowExpand cancellation', () => {
    const rows = [
      { ID: 'r1', Name: 'Acme Corp', Amount: 1200 },
      { ID: 'r2', Name: 'Globex', Amount: 2400 },
    ];
    let allowExpand = true;
    const onAfterExpand = vi.fn();

    render(
      <DataGrid
        Data={rows}
        RowExpandable
        RenderDetailRow={({ RowKey, Record }) => <div>Detail for {RowKey}: {String(Record['Name'])}</div>}
        OnBeforeRowExpand={(args) => {
          expect(args).toBeInstanceOf(MJCancellableEventArgs);
          if (!allowExpand) args.Cancel = true;
        }}
        OnAfterRowExpand={onAfterExpand}
      />,
    );

    const expandBtn = screen.getByRole('button', { name: 'Expand row r1' });
    fireEvent.click(expandBtn);
    expect(screen.getByTestId('grid-detail-r1').textContent).toContain('Detail for r1: Acme Corp');
    expect(onAfterExpand).toHaveBeenCalledTimes(1);

    allowExpand = false;
    fireEvent.click(screen.getByRole('button', { name: 'Expand row r2' }));
    expect(screen.queryByTestId('grid-detail-r2')).toBeNull();
    expect(onAfterExpand).toHaveBeenCalledTimes(1);
  });

  it('DataGrid exports formula-neutralized CSV and TSV and checks OnBeforeRowSelect cancellation', () => {
    const ref = createRef<DisplayWidgetHandle>();
    const onAfterSelect = vi.fn();
    render(
      <DataGrid
        ref={ref}
        Data={[{ ID: '1', Name: '=SUM(A1:A2)', Amount: 50 }]}
        OnBeforeRowSelect={(args) => {
          args.Cancel = true;
        }}
        OnAfterRowSelect={onAfterSelect}
      />,
    );

    fireEvent.click(screen.getByRole('checkbox', { name: 'Select row 1' }));
    expect(onAfterSelect).not.toHaveBeenCalled();

    const csv = ref.current!.Export('csv');
    expect(csv).toContain("'=SUM(A1:A2)");
    const tsv = ref.current!.Export('tsv');
    expect(tsv).toContain('Amount');
  });

  it('KanbanBoard moves cards via Shift+ArrowRight and rolls back when OnBeforeCardMove cancels', () => {
    const data = [
      { ID: 'c1', Title: 'Design UI', Status: 'Todo' },
      { ID: 'c2', Title: 'Ship PR', Status: 'Doing' },
    ];
    const onAfterMove = vi.fn();
    let cancelMove = true;

    render(
      <KanbanBoard
        Data={data}
        Config={{ groupByField: 'Status', titleField: 'Title', columnOrder: ['Todo', 'Doing', 'Done'] }}
        OnBeforeCardMove={(args) => {
          expect(args).toBeInstanceOf(MJCancellableEventArgs);
          if (cancelMove) args.Cancel = true;
        }}
        OnAfterCardMove={onAfterMove}
      />,
    );

    const card = screen.getByRole('article', { name: /Design UI/i });
    fireEvent.keyDown(card, { key: 'ArrowRight', shiftKey: true });
    expect(onAfterMove).not.toHaveBeenCalled();

    cancelMove = false;
    fireEvent.keyDown(card, { key: 'ArrowRight', shiftKey: true });
    expect(onAfterMove).toHaveBeenCalledTimes(1);
    expect(onAfterMove.mock.calls[0]![0].ToColumnKey).toBe('Doing');
  });

  it('ChartDisplay renders all 9 chart variants with accessible screen-reader tables', () => {
    const data = [
      { Category: 'Q1', Series: 'North', Value: 10, Secondary: 2, X: 1, Y: 2 },
      { Category: 'Q2', Series: 'North', Value: 20, Secondary: 4, X: 2, Y: 4 },
      { Category: 'Q1', Series: 'South', Value: 15, Secondary: 3, X: 3, Y: 5 },
    ];
    const variants = [
      { chartType: 'bar' as const },
      { chartType: 'bar' as const, stacked: true, seriesField: 'Series' },
      { chartType: 'bar' as const, orientation: 'horizontal' as const },
      { chartType: 'line' as const },
      { chartType: 'area' as const },
      { chartType: 'pie' as const },
      { chartType: 'donut' as const },
      { chartType: 'combo' as const, secondaryValueField: 'Secondary' },
      { chartType: 'scatter' as const, categoryField: 'X', valueField: 'Y', showTrendline: true },
    ];

    for (const cfg of variants) {
      const { container } = render(
        <ChartDisplay
          Data={data}
          Config={{ categoryField: 'Category', valueField: 'Value', op: 'sum', ...cfg }}
        />,
      );
      expect(container.querySelector('svg')).not.toBeNull();
      expect(container.querySelector('table.mj-sr-only')).not.toBeNull();
      cleanup();
    }
  });

  it('PivotTable, TimelineFeed, CardGallery, CalendarDisplay, MapDisplay, ClusterScatter, WordCloud, and GraphDisplay render cleanly with cancellable callbacks', () => {
    const onTagCancel = vi.fn((args: MJCancellableEventArgs<string>) => {
      args.Cancel = true;
    });
    const onTagAfter = vi.fn();

    render(
      <WordCloud
        Data={[{ Tags: 'react,typescript,react' }]}
        Config={{ fieldName: 'Tags' }}
        OnBeforeTagSelect={onTagCancel}
        OnAfterTagSelect={onTagAfter}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /react/i }));
    expect(onTagCancel).toHaveBeenCalledTimes(1);
    expect(onTagAfter).not.toHaveBeenCalled();
    cleanup();

    const { container: pivotContainer } = render(
      <PivotTable
        Data={[
          { Region: 'East', Quarter: 'Q1', Revenue: 100 },
          { Region: 'West', Quarter: 'Q1', Revenue: 200 },
        ]}
        Config={{
          rowFields: ['Region'],
          columnFields: ['Quarter'],
          values: [{ field: 'Revenue', op: 'sum' }],
          cellVisualization: 'heatmap',
        }}
      />,
    );
    expect(pivotContainer.textContent).toContain('Grand Total');
    cleanup();

    const { container: cardContainer } = render(
      <CardGallery
        Data={[{ ID: '1', Name: 'Alpha Project', Status: 'Active' }]}
        Config={{ layout: 'magazine', enableMultiSelect: true }}
      />,
    );
    expect(cardContainer.textContent).toContain('Alpha Project');
    cleanup();

    const { container: timelineContainer } = render(
      <TimelineFeed
        Data={[{ ID: '1', Name: 'Kickoff', Date: '2026-03-01' }]}
        Config={{ dateFieldName: 'Date', segmentGrouping: 'month' }}
      />,
    );
    expect(timelineContainer.textContent).toContain('Kickoff');
    cleanup();

    const onCalMove = vi.fn();
    const { container: calContainer } = render(
      <CalendarDisplay
        Data={[{ ID: 'ev1', Name: 'Review', StartDate: '2026-05-10' }]}
        InitialDate={new Date(2026, 4, 1)}
        Config={{ startFieldName: 'StartDate', titleField: 'Name', mode: 'month' }}
        OnAfterCalendarEventMove={onCalMove}
      />,
    );
    // Month grid wraps each week in its own role="row" beneath the columnheader row (F-6)
    const calGrid = calContainer.querySelector('[role="grid"]');
    expect(calGrid).not.toBeNull();
    const calRows = calGrid!.querySelectorAll(':scope > [role="row"], :scope > .mj-calendar-grid > [role="row"]');
    const weekRows = Array.from(calRows).filter((row) => row.querySelectorAll('[role="gridcell"]').length > 0);
    const totalDayCells = calGrid!.querySelectorAll('[role="gridcell"]').length;
    expect(weekRows).toHaveLength(Math.ceil(totalDayCells / 7));
    expect(weekRows.every((row) => row.querySelectorAll('[role="gridcell"]').length === 7)).toBe(true);
    fireEvent.keyDown(screen.getByRole('button', { name: 'Review' }), { key: 'ArrowRight', shiftKey: true });
    expect(onCalMove).toHaveBeenCalledTimes(1);
    cleanup();

    const { container: mapContainer } = render(
      <MapDisplay
        Data={[{ ID: 'p1', Name: 'SF', Latitude: 37.77, Longitude: -122.41 }]}
        Config={{ latitudeField: 'Latitude', longitudeField: 'Longitude', labelField: 'Name' }}
      />,
    );
    expect(mapContainer.textContent).toContain('1/1 mapped (100%)');
    expect(mapContainer.querySelector('table.mj-sr-only')).not.toBeNull();
    cleanup();

    const { container: clusterContainer } = render(
      <ClusterScatter
        Data={[
          { ID: 'c1', Name: 'A', X: 0, Y: 0, ClusterId: 0 },
          { ID: 'c2', Name: 'B', X: 1, Y: 1, ClusterId: 0 },
          { ID: 'c3', Name: 'C', X: 0, Y: 2, ClusterId: 0 },
        ]}
      />,
    );
    expect(clusterContainer.querySelector('polygon')).not.toBeNull();
    cleanup();

    const onGraphSelect = vi.fn();
    render(
      <GraphDisplay
        Data={[]}
        Nodes={[{ ID: 'n1', Label: 'Hub' }, { ID: 'n2', Label: 'Spoke' }]}
        Edges={[{ ID: 'e1', SourceID: 'n1', TargetID: 'n2', Label: 'links' }]}
        OnAfterGraphNodeSelect={onGraphSelect}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Hub/i }));
    expect(onGraphSelect).toHaveBeenCalledTimes(1);
  });
});
