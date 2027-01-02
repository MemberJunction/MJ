/**
 * Controlled pagination, total-count summary, and external sort tests for React `<DataGrid />` (#8311).
 */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DisplayRecord, SortState } from '@memberjunction/display-core';
import { MJGridController } from '@memberjunction/display-core/dom';
import { DataGrid, type AfterSortChangeEventArgs, type PageChangeEventArgs } from '../index.js';

function makeRows(count: number, startIdx: number = 0): DisplayRecord[] {
  return Array.from({ length: count }, (_, i) => {
    const n = startIdx + i + 1;
    return { ID: `id-${n}`, Name: `Row ${n}`, Amount: n * 10 };
  });
}

describe('MJ#8311 — React <DataGrid /> controlled page, sort, and total-count props', () => {
  afterEach(() => {
    cleanup();
  });

  it('omits the pagination bar by default when showPager and controlled pagination props are absent', () => {
    const { container } = render(<DataGrid Data={makeRows(5)} />);
    expect(container.querySelector('[data-mj-grid-pager="true"]')).toBeNull();
    expect(container.querySelectorAll('tbody tr').length).toBe(5);
  });

  it('renders Showing X–Y of Total and emits OnPageChange across first/prev/next/last and page-size changes', () => {
    const pageEvents: Array<{ Page: number; PageSize: number }> = [];
    const onPageChange = vi.fn((args: PageChangeEventArgs) => {
      pageEvents.push({ Page: args.Page, PageSize: args.PageSize });
    });

    const { container, rerender } = render(
      <DataGrid
        Data={makeRows(25, 0)}
        Page={1}
        PageSize={25}
        TotalRowCount={1015}
        ExternalPagination={true}
        OnPageChange={onPageChange}
      />,
    );

    const summary = () => container.querySelector('[data-mj-grid-pager-summary="true"]')?.textContent;
    const indicator = () => container.querySelector('[data-mj-grid-page-indicator="true"]')?.textContent;
    expect(summary()).toBe('Showing 1–25 of 1,015');
    expect(indicator()).toBe('Page 1 of 41');
    expect(container.querySelector<HTMLButtonElement>('[data-mj-grid-page-first="true"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('[data-mj-grid-page-prev="true"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('[data-mj-grid-page-next="true"]')?.disabled).toBe(false);
    expect(container.querySelector<HTMLButtonElement>('[data-mj-grid-page-last="true"]')?.disabled).toBe(false);

    // Click Next -> Page 2
    fireEvent.click(container.querySelector('[data-mj-grid-page-next="true"]')!);
    expect(pageEvents.at(-1)).toEqual({ Page: 2, PageSize: 25 });

    // Click Last -> Page 41
    fireEvent.click(container.querySelector('[data-mj-grid-page-last="true"]')!);
    expect(pageEvents.at(-1)).toEqual({ Page: 41, PageSize: 25 });

    // Rerender on page 41 (final partial page of 15 rows)
    rerender(
      <DataGrid
        Data={makeRows(15, 1000)}
        Page={41}
        PageSize={25}
        TotalRowCount={1015}
        ExternalPagination={true}
        OnPageChange={onPageChange}
      />,
    );
    expect(summary()).toBe('Showing 1,001–1,015 of 1,015');
    expect(indicator()).toBe('Page 41 of 41');
    expect(container.querySelector<HTMLButtonElement>('[data-mj-grid-page-next="true"]')?.disabled).toBe(true);
    expect(container.querySelector<HTMLButtonElement>('[data-mj-grid-page-last="true"]')?.disabled).toBe(true);

    // Click Prev -> Page 40 and First -> Page 1
    fireEvent.click(container.querySelector('[data-mj-grid-page-prev="true"]')!);
    expect(pageEvents.at(-1)).toEqual({ Page: 40, PageSize: 25 });
    fireEvent.click(container.querySelector('[data-mj-grid-page-first="true"]')!);
    expect(pageEvents.at(-1)).toEqual({ Page: 1, PageSize: 25 });

    // Change page size -> resets to Page 1 with new PageSize
    const select = container.querySelector<HTMLSelectElement>('[data-mj-grid-page-size="true"]')!;
    fireEvent.change(select, { target: { value: '50' } });
    expect(pageEvents.at(-1)).toEqual({ Page: 1, PageSize: 50 });
  });

  it('preserves server row order under ExternalSort=true, emits OnSortChange on header click, and syncs cleared Sort=[] without feedback loops', () => {
    const sortEvents: Array<{ FieldName: string | null; Direction: 'asc' | 'desc' | null; Sort: readonly SortState[] }> = [];
    const onSortChange = vi.fn((args: AfterSortChangeEventArgs) => {
      sortEvents.push({ FieldName: args.FieldName, Direction: args.Direction, Sort: args.Sort });
    });

    // Deliberately unsorted locally to prove ExternalSort preserves exact server order
    const serverOrder: DisplayRecord[] = [
      { ID: '1', Name: 'Zeta', Amount: 300 },
      { ID: '2', Name: 'Alpha', Amount: 100 },
      { ID: '3', Name: 'Mid', Amount: 200 },
    ];

    const { container, rerender } = render(
      <DataGrid
        Data={serverOrder}
        Sort={[{ field: 'Name', direction: 'asc' }]}
        ExternalSort={true}
        OnSortChange={onSortChange}
      />,
    );

    const renderedNames = () =>
      Array.from(container.querySelectorAll('tbody td[data-field="Name"]')).map((el) => el.textContent?.trim());

    // Exact server order preserved even though Sort says Name asc
    expect(renderedNames()).toEqual(['Zeta', 'Alpha', 'Mid']);
    // No feedback loop on initial controlled Sort prop
    expect(onSortChange).not.toHaveBeenCalled();

    // Clicking the Name header cycles asc -> desc and notifies parent
    const nameHeader = container.querySelector('th[data-field="Name"]')!;
    expect(nameHeader.getAttribute('aria-sort')).toBe('ascending');
    fireEvent.click(nameHeader);
    expect(sortEvents).toEqual([
      { FieldName: 'Name', Direction: 'desc', Sort: [{ field: 'Name', direction: 'desc' }] },
    ]);

    // Syncing Sort=[] programmatically clears aria-sort without firing OnSortChange
    onSortChange.mockClear();
    rerender(
      <DataGrid
        Data={serverOrder}
        Sort={[]}
        ExternalSort={true}
        OnSortChange={onSortChange}
      />,
    );
    expect(container.querySelector('th[data-field="Name"]')?.getAttribute('aria-sort')).toBe('none');
    expect(onSortChange).not.toHaveBeenCalled();
  });

  it('formats 100,000-row final page summary accurately', () => {
    const { container } = render(
      <DataGrid
        Data={makeRows(25, 99975)}
        Page={4000}
        PageSize={25}
        TotalRowCount={100000}
        ExternalPagination={true}
      />,
    );
    expect(container.querySelector('[data-mj-grid-pager-summary="true"]')?.textContent).toBe(
      'Showing 99,976–100,000 of 100,000',
    );
    expect(container.querySelector('[data-mj-grid-page-indicator="true"]')?.textContent).toBe('Page 4,000 of 4,000');
  });

  it('filters and totals across ALL in-memory rows when !ExternalPagination, and labels page-scoped filter/totals when ExternalPagination is true', () => {
    // 100 rows where Amount = 1..100 (sum = 5,050; first 25 sum = 325)
    const hundredRows: DisplayRecord[] = Array.from({ length: 100 }, (_, i) => ({
      ID: `id-${i + 1}`,
      Name: `Item ${String(i + 1).padStart(6, '0')}`,
      Amount: i + 1,
    }));

    const { container, rerender } = render(
      <DataGrid
        Data={hundredRows}
        Config={{
          showPager: true,
          pageSize: 25,
          showTotalsFooter: true,
          columnSummaries: { Amount: 'sum' },
        }}
      />,
    );

    // On page 1 (25 rows displayed), footer total covers ALL 100 in-memory rows (5,050), not just 325!
    expect(container.querySelectorAll('tbody tr').length).toBe(25);
    const footer = container.querySelector('[data-mj-grid-footer="true"]');
    expect(footer?.getAttribute('data-mj-footer-scope')).toBe('all');
    expect(footer?.textContent).toContain('5,050');

    // Quick-filtering for an item on page 4 finds it immediately from page 1
    const searchInput = container.querySelector<HTMLInputElement>('[data-mj-grid-search="true"]')!;
    expect(searchInput.placeholder).toBe('Filter rows…');
    fireEvent.input(searchInput, { target: { value: 'Item 000080' } });
    expect(container.querySelectorAll('tbody tr').length).toBe(1);
    expect(container.querySelector('tbody')?.textContent).toContain('Item 000080');
    expect(container.querySelector('[data-mj-grid-footer="true"]')?.textContent).toContain('80');

    // Clear filter on the live search input, then switch to ExternalPagination (partial) mode: filter & totals clearly indicate page scope
    const liveSearchInput = container.querySelector<HTMLInputElement>('[data-mj-grid-search="true"]')!;
    fireEvent.input(liveSearchInput, { target: { value: '' } });
    rerender(
      <DataGrid
        Data={hundredRows.slice(0, 25)}
        Page={1}
        PageSize={25}
        TotalRowCount={1500}
        ExternalPagination={true}
        Config={{
          showPager: true,
          pageSize: 25,
          showTotalsFooter: true,
          columnSummaries: { Amount: 'sum' },
        }}
      />,
    );
    expect(container.querySelector<HTMLInputElement>('[data-mj-grid-search="true"]')?.placeholder).toBe('Filter this page…');
    const partialFooter = container.querySelector('[data-mj-grid-footer="true"]');
    expect(partialFooter?.getAttribute('data-mj-footer-scope')).toBe('page');
    expect(partialFooter?.textContent).toContain('Page total');
    expect(partialFooter?.textContent).toContain('325');
  });

  it('preserves keyboard focus on the pager Next button across page changes and moves focus to Previous at the last page', () => {
    const { container } = render(
      <DataGrid Data={makeRows(75)} Config={{ showPager: true, pageSize: 25 }} />,
    );

    const nextBtn1 = container.querySelector<HTMLButtonElement>('[data-mj-grid-page-next="true"]')!;
    nextBtn1.focus();
    expect(document.activeElement).toBe(nextBtn1);

    // Page 1 -> Page 2: focus stays on Next button
    fireEvent.click(nextBtn1);
    expect(container.querySelector('[data-mj-grid-page-indicator="true"]')?.textContent).toBe('Page 2 of 3');
    const nextBtn2 = container.querySelector<HTMLButtonElement>('[data-mj-grid-page-next="true"]')!;
    expect(document.activeElement).toBe(nextBtn2);

    // Page 2 -> Page 3 (last page): Next becomes disabled, so focus moves smoothly to Previous button (not body)
    fireEvent.click(nextBtn2);
    expect(container.querySelector('[data-mj-grid-page-indicator="true"]')?.textContent).toBe('Page 3 of 3');
    const prevBtn3 = container.querySelector<HTMLButtonElement>('[data-mj-grid-page-prev="true"]')!;
    expect(document.activeElement).toBe(prevBtn3);
  });

  it('refreshes displayed rows when <DataGrid Page={1} OnPageChange={...}> has uncontrolled PageSize and user picks 10 / page', () => {
    const onPageChange = vi.fn();
    const { container } = render(
      <DataGrid Data={makeRows(50)} Page={1} OnPageChange={onPageChange} />,
    );
    expect(container.querySelectorAll('tbody tr').length).toBe(25);
    const sizeSelect = container.querySelector<HTMLSelectElement>('[data-mj-grid-page-size="true"]')!;
    fireEvent.change(sizeSelect, { target: { value: '10' } });
    expect(onPageChange).toHaveBeenCalledWith(expect.objectContaining({ Page: 1, PageSize: 10 }));
    expect(container.querySelectorAll('tbody tr').length).toBe(10);
  });

  it('prunes stale selections on local Data reload while preserving cross-page selections in ExternalPagination mode until explicitly cleared', () => {
    // 1. Local mode (!ExternalPagination): selecting row id-1 and reloading with rows 10..15 drops stale selection
    const local = render(<DataGrid Data={makeRows(5, 0)} />);
    const row1 = local.container.querySelector<HTMLTableRowElement>('tbody tr[data-mj-row-key="id-1"]')!;
    fireEvent.click(row1);
    expect(local.container.querySelector('[data-mj-grid-count="true"]')?.textContent).toContain('1 selected');

    local.rerender(<DataGrid Data={makeRows(5, 10)} />);
    expect(local.container.querySelector('[data-mj-grid-count="true"]')?.textContent).not.toContain('selected');
    local.unmount();

    // 2. ExternalPagination mode: selecting id-1 on Page 1 survives switching to Page 2, and clears when SelectedKeys=[]
    const ext = render(
      <DataGrid
        Data={makeRows(5, 0)}
        Page={1}
        PageSize={5}
        TotalRowCount={20}
        ExternalPagination={true}
      />,
    );
    fireEvent.click(ext.container.querySelector<HTMLTableRowElement>('tbody tr[data-mj-row-key="id-1"]')!);
    expect(ext.container.querySelector('[data-mj-grid-count="true"]')?.textContent).toContain('1 selected');

    ext.rerender(
      <DataGrid
        Data={makeRows(5, 5)}
        Page={2}
        PageSize={5}
        TotalRowCount={20}
        ExternalPagination={true}
      />,
    );
    expect(ext.container.querySelector('[data-mj-grid-count="true"]')?.textContent).toContain('1 selected');

    ext.rerender(
      <DataGrid
        Data={makeRows(5, 10)}
        Page={1}
        PageSize={5}
        TotalRowCount={20}
        ExternalPagination={true}
        SelectedKeys={[]}
      />,
    );
    expect(ext.container.querySelector('[data-mj-grid-count="true"]')?.textContent).not.toContain('selected');
  });

  it('exercises real AG Grid mode (UseSemanticTable: false): column filter searches across ALL in-memory pages, updates totals, and labels page-only placeholder in ExternalPagination mode', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    // 100 rows: Amount = 1..100 (sum = 5,050; first 25 sum = 325)
    const hundredRows: DisplayRecord[] = Array.from({ length: 100 }, (_, i) => ({
      ID: `id-${i + 1}`,
      Name: `Item ${String(i + 1).padStart(4, '0')}`,
      Amount: i + 1,
    }));

    const ctrl = new MJGridController({
      Container: host,
      Records: hundredRows,
      AriaLabel: 'Deals grid',
      UseSemanticTable: false,
      Config: {
        showPager: true,
        pageSize: 25,
        showColumnFilters: true,
        showTotalsFooter: true,
        columnSummaries: { Amount: 'sum' },
      },
    });

    try {
      const api = ctrl.GetGridApi();
      expect(api).not.toBeNull();

      // Page 1 shows 25 rows, footer total covers ALL 100 rows (5,050)
      const initialRowData = api!.getGridOption('rowData') ?? [];
      expect(initialRowData).toHaveLength(25);
      const initialFooter = api!.getGridOption('pinnedBottomRowData') ?? [];
      expect(String(initialFooter[0]?.['Amount'] ?? '')).toContain('5,050');

      // Apply an AG Grid column filter targeting a row on Page 4 (Item 0080): MUST find it across all 100 in-memory rows!
      api!.setFilterModel({
        Name: { filterType: 'text', type: 'contains', filter: 'Item 0080' },
      });
      await new Promise((r) => setTimeout(r, 20));
      const filteredRowData = api!.getGridOption('rowData') ?? [];
      expect(filteredRowData).toHaveLength(1);
      expect(filteredRowData[0]?.['Name']).toBe('Item 0080');
      const filteredFooter = api!.getGridOption('pinnedBottomRowData') ?? [];
      expect(String(filteredFooter[0]?.['Amount'] ?? '')).toContain('80');
      expect(host.querySelector('[data-mj-grid-pager-summary="true"]')?.textContent).toBe('Showing 1–1 of 1');

      // Clearing the AG Grid column filter restores all 100 rows (page 1 = 25 rows, total 5,050)
      api!.setFilterModel(null);
      await new Promise((r) => setTimeout(r, 20));
      expect((api!.getGridOption('rowData') ?? []).length).toBe(25);
      expect(host.querySelector('[data-mj-grid-pager-summary="true"]')?.textContent).toBe('Showing 1–25 of 100');

      // Switching to ExternalPagination mode adds page-only filterPlaceholder on filterable column defs & page-only footer label
      ctrl.SyncPaginationState({
        Page: 1,
        PageSize: 25,
        TotalRowCount: 1500,
        ExternalPagination: true,
        ExternalSort: true,
      });
      ctrl.Records = hundredRows.slice(0, 25);

      const colDefs = api!.getGridOption('columnDefs') as Array<{ field?: string; filterParams?: { filterPlaceholder?: string } }>;
      const nameCol = colDefs.find((c) => c.field === 'Name');
      expect(nameCol?.filterParams?.filterPlaceholder).toBe('Filter this page…');
      const partialFooter = api!.getGridOption('pinnedBottomRowData') ?? [];
      expect(Object.values(partialFooter[0] ?? {}).some((v) => String(v).includes('Page'))).toBe(true);
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('matches unpaged AG Grid exactly across date/time, Date object, boolean True/False, text, and number column filters, and emits AfterSelectionChange when stale selections are pruned', async () => {
    const rows: DisplayRecord[] = Array.from({ length: 60 }, (_, i) => {
      const day = Math.floor(i / 4) + 1; // Jan 1..15 (4 rows per day across pages 1..3)
      const hour = (i % 4) * 5 + 3; // 03:00, 08:00, 13:00, 18:00
      const pad = (n: number) => String(n).padStart(2, '0');
      return {
        ID: `r-${i + 1}`,
        Name: `Record ${pad(i + 1)}`,
        Amount: (i + 1) * 10,
        Active: i % 2 === 0,
        StampText: `2026-01-${pad(day)} ${pad(hour)}:30:00`,
        StampDate: new Date(2026, 0, day, hour, 30, 0),
      };
    });

    const hostUnpaged = document.createElement('div');
    const hostPaged = document.createElement('div');
    document.body.appendChild(hostUnpaged);
    document.body.appendChild(hostPaged);

    const unpaged = new MJGridController({
      Container: hostUnpaged,
      Records: rows,
      AriaLabel: 'Unpaged parity grid',
      UseSemanticTable: false,
      Config: { showPager: false, showColumnFilters: true },
    });
    const paged = new MJGridController({
      Container: hostPaged,
      Records: rows,
      AriaLabel: 'Paged parity grid',
      UseSemanticTable: false,
      Config: { showPager: true, pageSize: 20, showColumnFilters: true },
    });

    try {
      const uApi = unpaged.GetGridApi()!;
      const pApi = paged.GetGridApi()!;

      const filterModels: Array<Record<string, unknown>> = [
        // Date+time same-day range (Jan 5 00:00..23:59 -> 4 rows)
        { StampText: { filterType: 'date', type: 'inRange', dateFrom: '2026-01-05 00:00:00', dateTo: '2026-01-05 23:59:00' } },
        // Date+time mid-day greaterThan (after Jan 13 09:30 -> 10 rows across pages 2 & 3)
        { StampText: { filterType: 'date', type: 'greaterThan', dateFrom: '2026-01-13 09:30:00' } },
        // Native Date object greaterThan (after Jan 13 00:00)
        { StampDate: { filterType: 'date', type: 'greaterThan', dateFrom: '2026-01-13 00:00:00' } },
        // Boolean False across all pages (30 rows)
        { Active: { filterType: 'text', type: 'false' } },
        // Boolean True across all pages (30 rows)
        { Active: { filterType: 'text', type: 'true' } },
        // Number range
        { Amount: { filterType: 'number', type: 'inRange', filter: 250, filterTo: 450 } },
      ];

      for (const model of filterModels) {
        uApi.setFilterModel(model);
        pApi.setFilterModel(model);
        await new Promise((r) => setTimeout(r, 20));

        const expectedIds: string[] = [];
        uApi.forEachNodeAfterFilter((n) => {
          if (n.data?.['ID']) expectedIds.push(String(n.data['ID']));
        });
        expect(expectedIds.length).toBeGreaterThan(0);

        // Paged grid's page 1 rows must equal the exact first page of unpaged AG Grid's filtered rows,
        // and the pager total must match expectedIds.length!
        const pagedVisibleIds: string[] = [];
        pApi.forEachNodeAfterFilter((n) => {
          if (n.data?.['ID']) pagedVisibleIds.push(String(n.data['ID']));
        });
        expect(pagedVisibleIds).toEqual(expectedIds.slice(0, 20));
        expect(hostPaged.querySelector('[data-mj-grid-pager-summary="true"]')?.textContent).toContain(
          `of ${expectedIds.length}`,
        );
      }

      // Selection pruning via Records setter AND Update({ Records }) must emit AfterSelectionChange to notify hosts
      const selectionEvents: Array<readonly string[]> = [];
      unpaged.On('AfterSelectionChange', (ev) => selectionEvents.push([...ev.SelectedKeys]));
      unpaged.SelectItems(['r-1', 'r-2']);
      selectionEvents.length = 0;

      // Replace Records via Update({ Records }) dropping r-1 & r-2 -> emits AfterSelectionChange([])
      unpaged.Update({ Records: rows.slice(10, 20) });
      expect(selectionEvents).toEqual([[]]);

      // Replace Records via setter keeping r-11 and dropping r-12 -> emits AfterSelectionChange(['r-11'])
      unpaged.SelectItems(['r-11', 'r-12']);
      selectionEvents.length = 0;
      unpaged.Records = [rows[10]!, rows[20]!];
      expect(selectionEvents).toEqual([['r-11']]);
    } finally {
      unpaged.Destroy();
      paged.Destroy();
      hostUnpaged.remove();
      hostPaged.remove();
    }
  });
});
