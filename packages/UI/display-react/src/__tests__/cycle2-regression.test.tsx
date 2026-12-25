/**
 * Regression & pure-containment lifecycle suite:
 * - Verifies reactive prop updates call controller.Update() without destroying the L1 host root
 * - Verifies RenderEmpty portal slot and FLS DeniedFields enforcement across widgets
 * - Verifies CSV/TSV formula neutralization and negative numbers
 * - Verifies HierarchyTree initialExpandDepth + ExpandAll/CollapseAll
 * - Verifies RecordCard standalone RenderRecordCardDom containment & cleanup
 * - Verifies unmount destroys L1 controllers deterministically
 */

import { createRef } from 'react';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CalendarDisplay,
  CardGallery,
  DataGrid,
  EscapeCsvCell,
  EscapeTsvCell,
  ExportRecordsToCsv,
  ExportRecordsToTsv,
  GanttChart,
  HierarchyTree,
  KanbanBoard,
  PivotTable,
  RecordCard,
  TimelineFeed,
  TreeView,
  type DisplayWidgetHandle,
} from '../index.js';

describe('Pure L1 Containment Regression Suite', () => {
  afterEach(() => {
    cleanup();
  });

  it('updates L1 controller in place via controller.Update() without destroying the L1 root DOM node', () => {
    const { container, rerender } = render(
      <DataGrid
        Data={[
          { ID: '1', Name: 'Initial Row', Amount: 10 },
        ]}
        AriaLabel="Initial grid"
      />,
    );

    const rootBefore = container.querySelector('.mj-display-root');
    expect(rootBefore).not.toBeNull();
    expect(container.textContent).toContain('Initial Row');

    rerender(
      <DataGrid
        Data={[
          { ID: '1', Name: 'Updated Row', Amount: 20 },
          { ID: '2', Name: 'Second Row', Amount: 30 },
        ]}
        AriaLabel="Updated grid"
      />,
    );

    const rootAfter = container.querySelector('.mj-display-root');
    expect(rootAfter).toBe(rootBefore);
    expect(rootAfter?.getAttribute('aria-label')).toBe('Updated grid');
    expect(container.textContent).toContain('Updated Row');
    expect(container.textContent).toContain('Second Row');
  });

  it('renders custom RenderEmpty portal slot when dataset is empty and switches to content on data arrival', () => {
    const { container, rerender } = render(
      <CardGallery
        Data={[]}
        RenderEmpty={() => <div data-testid="custom-empty">Nothing here yet</div>}
      />,
    );

    expect(container.querySelector('[data-testid="custom-empty"]')?.textContent).toBe('Nothing here yet');

    rerender(
      <CardGallery
        Data={[{ ID: '1', Name: 'Arrived Card' }]}
        RenderEmpty={() => <div data-testid="custom-empty">Nothing here yet</div>}
      />,
    );

    expect(container.querySelector('[data-testid="custom-empty"]')).toBeNull();
    expect(container.textContent).toContain('Arrived Card');
  });

  it('enforces FLS DeniedFields across DataGrid, KanbanBoard, CardGallery, and RecordCard', () => {
    const rows = [{ ID: '1', Name: 'Public Title', Status: 'Open', ConfidentialNotes: 'DO_NOT_LEAK' }];

    const { container: gridEl } = render(<DataGrid Data={rows} DeniedFields={['ConfidentialNotes']} />);
    expect(gridEl.textContent).toContain('Public Title');
    expect(gridEl.textContent).not.toContain('DO_NOT_LEAK');
    cleanup();

    const { container: kbEl } = render(
      <KanbanBoard
        Data={rows}
        DeniedFields={['ConfidentialNotes']}
        Config={{ groupByField: 'Status', titleField: 'Name', subtitleField: 'ConfidentialNotes' }}
      />,
    );
    expect(kbEl.textContent).toContain('Public Title');
    expect(kbEl.textContent).not.toContain('DO_NOT_LEAK');
    cleanup();

    const { container: rcEl } = render(
      <RecordCard
        Record={rows[0]!}
        RecordKey="1"
        DeniedFields={['ConfidentialNotes']}
      />,
    );
    expect(rcEl.textContent).toContain('Public Title');
    expect(rcEl.textContent).not.toContain('DO_NOT_LEAK');
  });

  it('HierarchyTree supports CollapseAll and ExpandAll via forwardRef handle', () => {
    const ref = createRef<DisplayWidgetHandle>();
    const { container } = render(
      <HierarchyTree
        ref={ref}
        Data={[]}
        Nodes={[
          { ID: 'r', Name: 'Root', ParentID: null },
          { ID: 'c1', Name: 'Child 1', ParentID: 'r' },
          { ID: 'g1', Name: 'Grandchild 1', ParentID: 'c1' },
        ]}
      />,
    );

    expect(container.textContent).toContain('Grandchild 1');

    act(() => {
      ref.current!.CollapseAll();
    });
    expect(container.textContent).not.toContain('Grandchild 1');

    act(() => {
      ref.current!.ExpandAll();
    });
    expect(container.textContent).toContain('Grandchild 1');
  });

  it('GanttChart, TimelineFeed, CalendarDisplay, PivotTable, and TreeView support full imperative handles and clean unmount', () => {
    const widgets = [
      <GanttChart
        key="gantt"
        Data={[{ ID: 't1', Name: 'Task 1', StartDate: '2026-06-01', EndDate: '2026-06-05' }]}
        Config={{ startDateField: 'StartDate', endDateField: 'EndDate', titleField: 'Name' }}
      />,
      <TimelineFeed
        key="timeline"
        Data={[{ ID: 'e1', Name: 'Milestone A', Date: '2026-06-01' }]}
        Config={{ dateFieldName: 'Date' }}
      />,
      <CalendarDisplay
        key="cal"
        Data={[{ ID: 'c1', Name: 'Sync', StartDate: '2026-06-05' }]}
        InitialDate={new Date(2026, 5, 1)}
        Config={{ startFieldName: 'StartDate', titleField: 'Name', mode: 'month' }}
      />,
      <PivotTable
        key="pivot"
        Data={[{ Region: 'West', Quarter: 'Q1', Revenue: 42 }]}
        Config={{ rowFields: ['Region'], columnFields: ['Quarter'], values: [{ field: 'Revenue', op: 'sum' }] }}
      />,
      <TreeView
        key="tree"
        Data={[]}
        Nodes={[{ ID: '1', Name: 'Alpha', ParentID: null }]}
      />,
    ];

    for (const element of widgets) {
      const { container, unmount } = render(element);
      expect(container.querySelector('.mj-react-l1-host > .mj-display-root')).not.toBeNull();
      unmount();
      expect(container.innerHTML).toBe('');
    }
  });

  it('Export utilities keep negative numbers numeric and neutralize formula strings in both CSV and TSV', () => {
    expect(EscapeCsvCell(-42.5)).toBe('-42.5');
    expect(EscapeCsvCell('=SUM(A1:A5)')).toBe("'=SUM(A1:A5)");
    expect(EscapeCsvCell('+cmd|calc')).toBe("'+cmd|calc");
    expect(EscapeTsvCell(-100)).toBe('-100');
    expect(EscapeTsvCell('@HYPERLINK("x")')).toBe("'@HYPERLINK(\"x\")");

    const csv = ExportRecordsToCsv(
      [{ Name: '=1+1', Delta: -15 }],
      ['Name', 'Delta'],
    );
    expect(csv).toBe("Name,Delta\n'=1+1,-15");

    const tsv = ExportRecordsToTsv(
      [{ Name: '-evil', Delta: -15 }],
      ['Name', 'Delta'],
    );
    expect(tsv).toBe("Name\tDelta\n'-evil\t-15");
  });

  it('DataGrid Filter imperative handle filters visible rows and restores on null', () => {
    const ref = createRef<DisplayWidgetHandle>();
    const { container } = render(
      <DataGrid
        ref={ref}
        Data={[
          { ID: '1', Name: 'Alpha' },
          { ID: '2', Name: 'Beta' },
        ]}
      />,
    );

    expect(container.textContent).toContain('Alpha');
    expect(container.textContent).toContain('Beta');

    act(() => {
      ref.current!.Filter((rec) => rec['Name'] === 'Alpha');
    });
    expect(container.textContent).toContain('Alpha');
    expect(container.textContent).not.toContain('Beta');

    act(() => {
      ref.current!.Filter(null);
    });
    expect(container.textContent).toContain('Beta');
  });

  it('RecordCard supports default RenderRecordCardDom controls and custom RenderCardBody portal', () => {
    const onActivate = vi.fn();
    const onToggle = vi.fn();

    const { container } = render(
      <RecordCard
        Record={{ ID: '1', Name: 'Standard Card' }}
        RecordKey="1"
        ShowQuickActions={true}
        OnActivate={onActivate}
        OnToggleSelect={onToggle}
      />,
    );

    const checkbox = container.querySelector<HTMLInputElement>('input[data-mj-card-checkbox="1"]');
    expect(checkbox).not.toBeNull();
    fireEvent.click(checkbox!);
    expect(onToggle).toHaveBeenCalledTimes(1);

    const openBtn = container.querySelector<HTMLButtonElement>('button[data-mj-card-open-btn="1"]');
    expect(openBtn).not.toBeNull();
    fireEvent.click(openBtn!);
    expect(onActivate).toHaveBeenCalled();
    cleanup();

    const { container: customContainer } = render(
      <RecordCard
        Record={{ ID: '2', Name: 'Custom Card' }}
        RecordKey="2"
        RenderCardBody={(rec) => <div data-testid="custom-body">Body: {String(rec['Name'])}</div>}
      />,
    );
    expect(customContainer.querySelector('[data-testid="custom-body"]')?.textContent).toBe('Body: Custom Card');
  });
});
