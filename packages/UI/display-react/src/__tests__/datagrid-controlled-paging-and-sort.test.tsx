/**
 * Controlled pagination, total-count summary, and external sort tests for React `<DataGrid />` (#8311).
 */
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DisplayRecord, SortState } from '@memberjunction/display-core';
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
});
