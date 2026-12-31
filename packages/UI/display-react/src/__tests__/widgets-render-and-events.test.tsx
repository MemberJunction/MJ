/**
 * Functional & interaction tests across all 15 pure L1R containment widgets:
 * rendering via L1 DOM controllers, React portal slots, keyboard interactions,
 * synchronous MJCancellableEventArgs cancellation, FLS DeniedFields, and unmount cleanup.
 */

import { createRef } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MJCancellableEventArgs } from '@memberjunction/display-core';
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
  RecordCard,
  TimelineFeed,
  WordCloud,
  type DisplayWidgetHandle,
} from '../index.js';

describe('@memberjunction/display-react pure L1 containment widgets & cancellable events', () => {
  afterEach(() => {
    cleanup();
  });

  it('DataGrid supports master-detail React portal expansion and synchronous OnBeforeRowExpand cancellation', () => {
    let blockExpand = true;
    const onBeforeExpand = vi.fn((args: MJCancellableEventArgs<string>) => {
      if (blockExpand) args.Cancel = true;
    });
    const onAfterExpand = vi.fn();

    const { container } = render(
      <DataGrid
        Data={[
          { ID: '1', Name: 'Alpha', Amount: 100 },
          { ID: '2', Name: 'Beta', Amount: 250 },
        ]}
        RowExpandable={true}
        RenderDetailRow={({ RowKey, Collapse }) => (
          <div data-testid={`detail-${RowKey}`}>
            <span>Detail for {RowKey}</span>
            <button type="button" onClick={Collapse}>
              CloseDetail
            </button>
          </div>
        )}
        OnBeforeRowExpand={onBeforeExpand}
        OnAfterRowExpand={onAfterExpand}
      />,
    );

    const expandBtn = container.querySelector<HTMLButtonElement>('button[data-mj-expand-btn="1"]');
    expect(expandBtn).not.toBeNull();

    // Canceled expansion
    fireEvent.click(expandBtn!);
    expect(onBeforeExpand).toHaveBeenCalledTimes(1);
    expect(onAfterExpand).not.toHaveBeenCalled();
    expect(container.querySelector('[data-testid="detail-1"]')).toBeNull();

    // Allowed expansion mounts portal inside L1 detail container
    blockExpand = false;
    fireEvent.click(container.querySelector<HTMLButtonElement>('button[data-mj-expand-btn="1"]')!);
    expect(onAfterExpand).toHaveBeenCalledTimes(1);
    const detailPanel = container.querySelector('[data-testid="detail-1"]');
    expect(detailPanel).not.toBeNull();
    expect(detailPanel?.textContent).toContain('Detail for 1');

    // Portal Collapse callback delegates back to MJGridController.CollapseRow
    fireEvent.click(detailPanel!.querySelector('button')!);
    expect(container.querySelector('[data-testid="detail-1"]')).toBeNull();
  });

  it('DataGrid exports CSV/TSV respecting FLS DeniedFields and checks OnBeforeRowSelect cancellation', () => {
    const ref = createRef<DisplayWidgetHandle>();
    const onBeforeRowSelect = vi.fn((args: MJCancellableEventArgs<string>) => {
      args.Cancel = true;
    });
    const onAfterRowSelect = vi.fn();

    const { container } = render(
      <DataGrid
        ref={ref}
        Data={[{ ID: '1', Name: 'Alice', SecretSalary: 999999 }]}
        DeniedFields={['SecretSalary']}
        OnBeforeRowSelect={onBeforeRowSelect}
        OnAfterRowSelect={onAfterRowSelect}
      />,
    );

    expect(container.textContent).toContain('Alice');
    expect(container.textContent).not.toContain('999999');

    const row = container.querySelector<HTMLTableRowElement>('tbody tr[data-mj-row-key="1"]');
    expect(row).not.toBeNull();
    fireEvent.click(row!);
    expect(onBeforeRowSelect).toHaveBeenCalledTimes(1);
    expect(onAfterRowSelect).not.toHaveBeenCalled();

    const csv = ref.current!.Export('csv');
    expect(csv).toContain('Alice');
    expect(csv).not.toContain('SecretSalary');
    expect(csv).not.toContain('999999');

    const tsv = ref.current!.Export('tsv');
    expect(tsv).toContain('Alice');
    expect(tsv).not.toContain('SecretSalary');
  });

  it('KanbanBoard moves cards via Alt+ArrowRight and rolls back when OnBeforeCardMove cancels', () => {
    let cancelMove = true;
    const onBeforeMove = vi.fn((args: MJCancellableEventArgs<string>) => {
      if (cancelMove) args.Cancel = true;
    });
    const onAfterMove = vi.fn();

    const { container } = render(
      <KanbanBoard
        Data={[
          { ID: 'c1', Name: 'Design UI', Status: 'Todo' },
          { ID: 'c2', Name: 'Write Tests', Status: 'InProgress' },
        ]}
        Config={{ groupByField: 'Status', columnOrder: ['Todo', 'InProgress', 'Done'] }}
        OnBeforeCardMove={onBeforeMove}
        OnAfterCardMove={onAfterMove}
      />,
    );

    const card = container.querySelector<HTMLElement>('.mj-kb-card[data-card-id="c1"]');
    expect(card).not.toBeNull();

    // Canceled keyboard move
    fireEvent.keyDown(card!, { key: 'ArrowRight', altKey: true });
    expect(onBeforeMove).toHaveBeenCalledTimes(1);
    expect(onAfterMove).not.toHaveBeenCalled();

    // Allowed keyboard move
    cancelMove = false;
    fireEvent.keyDown(container.querySelector<HTMLElement>('.mj-kb-card[data-card-id="c1"]')!, {
      key: 'ArrowRight',
      altKey: true,
    });
    expect(onAfterMove).toHaveBeenCalledTimes(1);
    expect(onAfterMove.mock.calls[0]?.[0]?.ToColumnKey).toBe('InProgress');
  });

  it('ChartDisplay renders all 9 D3 chart variants cleanly inside L1 containment', () => {
    const data = [
      { Category: 'Q1', Series: 'North', Value: 120, Secondary: 30, X: 1, Y: 2 },
      { Category: 'Q2', Series: 'South', Value: 180, Secondary: 45, X: 2, Y: 4 },
      { Category: 'Q3', Series: 'North', Value: 90, Secondary: 20, X: 3, Y: 6 },
    ];
    const variants = [
      { chartType: 'bar' as const },
      { chartType: 'bar' as const, orientation: 'horizontal' as const },
      { chartType: 'line' as const },
      { chartType: 'area' as const },
      { chartType: 'pie' as const },
      { chartType: 'donut' as const },
      { chartType: 'stacked-bar' as const, seriesField: 'Series' },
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
      expect(container.querySelector('.mj-react-l1-host')).not.toBeNull();
      expect(container.querySelector('svg')).not.toBeNull();
      cleanup();
    }
  });

  it('PivotTable, TimelineFeed, CardGallery, RecordCard, CalendarDisplay, MapDisplay, ClusterScatter, WordCloud, and GraphDisplay render via L1 with cancellable callbacks and clean unmount', () => {
    // WordCloud
    const onTagCancel = vi.fn((args: MJCancellableEventArgs<string>) => {
      args.Cancel = true;
    });
    const onTagAfter = vi.fn();
    const { container: wcContainer, unmount: unmountWc } = render(
      <WordCloud
        Data={[{ Tags: 'react,typescript,react' }]}
        Config={{ fieldName: 'Tags' }}
        OnBeforeTagSelect={onTagCancel}
        OnAfterTagSelect={onTagAfter}
      />,
    );
    const tagEl = wcContainer.querySelector<HTMLElement>('[data-tag="react"]');
    expect(tagEl).not.toBeNull();
    fireEvent.click(tagEl!);
    expect(onTagCancel).toHaveBeenCalledTimes(1);
    expect(onTagAfter).not.toHaveBeenCalled();
    unmountWc();
    expect(wcContainer.innerHTML).toBe('');

    // PivotTable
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

    // CardGallery + standalone RecordCard
    const { container: cardContainer } = render(
      <CardGallery
        Data={[{ ID: '1', Name: 'Alpha Project', Status: 'Active', Secret: 'TOP_SECRET' }]}
        DeniedFields={['Secret']}
        Config={{ layout: 'magazine', enableMultiSelect: true }}
      />,
    );
    expect(cardContainer.textContent).toContain('Alpha Project');
    expect(cardContainer.textContent).not.toContain('TOP_SECRET');
    cleanup();

    const onCardActivate = vi.fn();
    const { container: rcContainer } = render(
      <RecordCard
        Record={{ ID: 'rc1', Name: 'Standalone Card', Secret: 'HIDDEN' }}
        RecordKey="rc1"
        DeniedFields={['Secret']}
        RenderCardActions={() => <span data-testid="rc-action-slot">CustomAction</span>}
        OnActivate={onCardActivate}
      />,
    );
    expect(rcContainer.textContent).toContain('Standalone Card');
    expect(rcContainer.textContent).not.toContain('HIDDEN');
    expect(rcContainer.querySelector('[data-testid="rc-action-slot"]')).not.toBeNull();
    cleanup();

    // TimelineFeed
    const { container: timelineContainer } = render(
      <TimelineFeed
        Data={[{ ID: '1', Name: 'Kickoff', Date: '2026-03-01' }]}
        Config={{ dateFieldName: 'Date', segmentGrouping: 'month' }}
      />,
    );
    expect(timelineContainer.textContent).toContain('Kickoff');
    cleanup();

    // CalendarDisplay
    const onCalMove = vi.fn();
    const { container: calContainer } = render(
      <CalendarDisplay
        Data={[{ ID: 'ev1', Name: 'Review', StartDate: '2026-05-10' }]}
        InitialDate={new Date(2026, 4, 1)}
        Config={{ startFieldName: 'StartDate', titleField: 'Name', mode: 'month' }}
        OnAfterCalendarEventMove={onCalMove}
      />,
    );
    const calTable = calContainer.querySelector('.mj-cal-month-table');
    expect(calTable).not.toBeNull();
    const weekRows = calTable!.querySelectorAll('tbody tr.mj-cal-week-tr');
    expect(weekRows.length).toBeGreaterThanOrEqual(4);
    const eventPill = calContainer.querySelector<HTMLElement>('[data-event-key="ev1"]');
    expect(eventPill).not.toBeNull();
    fireEvent.keyDown(eventPill!, { key: 'ArrowRight', altKey: true });
    expect(onCalMove).toHaveBeenCalledTimes(1);
    cleanup();

    // MapDisplay
    const { container: mapContainer } = render(
      <MapDisplay
        Data={[{ ID: 'p1', Name: 'SF', Latitude: 37.77, Longitude: -122.41 }]}
        Config={{ latitudeField: 'Latitude', longitudeField: 'Longitude', labelField: 'Name' }}
      />,
    );
    expect(mapContainer.querySelector('[data-mj-display="map"]')).not.toBeNull();
    cleanup();

    // ClusterScatter
    const { container: clusterContainer } = render(
      <ClusterScatter
        Data={[
          { ID: 'c1', Name: 'A', X: 0, Y: 0, ClusterId: 0 },
          { ID: 'c2', Name: 'B', X: 1, Y: 1, ClusterId: 0 },
          { ID: 'c3', Name: 'C', X: 0, Y: 2, ClusterId: 0 },
        ]}
      />,
    );
    expect(clusterContainer.querySelector('svg')).not.toBeNull();
    expect(clusterContainer.querySelector('path, polygon')).not.toBeNull();
    cleanup();

    // GraphDisplay
    const onGraphSelect = vi.fn();
    const { container: graphContainer } = render(
      <GraphDisplay
        Data={[]}
        Nodes={[{ ID: 'n1', Label: 'Hub' }, { ID: 'n2', Label: 'Spoke' }]}
        Edges={[{ ID: 'e1', SourceID: 'n1', TargetID: 'n2', Label: 'links' }]}
        OnAfterGraphNodeSelect={onGraphSelect}
      />,
    );
    const nodeEl = graphContainer.querySelector<Element>('[data-node-id="n1"]');
    expect(nodeEl).not.toBeNull();
    act(() => {
      fireEvent.click(nodeEl!);
    });
    expect(onGraphSelect).toHaveBeenCalledTimes(1);
  });
});
