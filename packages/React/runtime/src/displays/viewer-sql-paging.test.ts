/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, afterEach } from 'vitest';
import * as React from 'react';
import { flushSync } from 'react-dom';
import { createRoot, type Root } from 'react-dom/client';
import type { DisplayRecord, SortState } from '@memberjunction/display-core';
import type {
  ComponentUtilities,
  SimpleExecuteQueryParams,
  SimpleExecuteViewParams,
} from '@memberjunction/interactive-component-types';
import {
  CANONICAL_VIEW_TYPE_IDS,
  CreateMJDisplayRegistry,
  PURE_DISPLAY_COMPONENT_NAMES,
  type DisplayReactRuntime,
  type PureDisplayWidgetMap,
} from './mj-display-registry';
import {
  BuildQueryOrderByClauses,
  BuildViewOrderByClause,
  DEFAULT_VIEWER_MAX_CACHED_ROWS,
  IsQueryOrderByRefusalError,
  MAX_CACHED_VIEWER_PAGES,
  SortViewerRecordsInMemory,
  StorePageInCache,
} from './viewer-paging-controller';

interface InteractiveGridProps {
  Data: readonly DisplayRecord[];
  Page?: number;
  PageSize?: number;
  TotalRowCount?: number;
  ExternalPagination?: boolean;
  ExternalSort?: boolean;
  Sort?: readonly SortState[];
  Config?: Record<string, unknown>;
  OnPageChange?: (args: { Page: number; PageSize: number }) => void;
  OnSortChange?: (args: { FieldName: string | null; Direction: 'asc' | 'desc' | null; Sort: readonly SortState[] }) => void;
}

/**
 * Interactive test grid stand-in that mirrors `<DataGrid>`'s controlled pagination & sort contract
 * cleanly in jsdom without pulling in `@memberjunction/display-react` (which is a sibling package).
 */
function createInteractiveRegistry() {
  let lastGridProps: InteractiveGridProps | null = null;
  const widgets: Record<string, (props: Record<string, unknown>) => React.ReactElement> = {};
  for (const name of PURE_DISPLAY_COMPONENT_NAMES) {
    if (name === 'DataGrid') {
      widgets[name] = (rawProps: Record<string, unknown>) => {
        const p = rawProps as unknown as InteractiveGridProps;
        lastGridProps = p;
        const page = p.Page ?? 1;
        const pageSize = p.PageSize ?? 25;
        const total = p.TotalRowCount ?? p.Data.length;
        const totalPages = Math.max(1, Math.ceil(total / pageSize));
        const start = total === 0 || p.Data.length === 0 ? 0 : (page - 1) * pageSize + 1;
        const end = total === 0 || p.Data.length === 0 ? 0 : Math.min(start + p.Data.length - 1, total);
        const summary =
          total === 0 || p.Data.length === 0
            ? `Showing 0 of ${total.toLocaleString('en-US')}`
            : `Showing ${start.toLocaleString('en-US')}–${end.toLocaleString('en-US')} of ${total.toLocaleString('en-US')}`;

        return React.createElement(
          'div',
          { 'data-testid': 'mock-datagrid' },
          React.createElement('span', { 'data-testid': 'grid-summary' }, summary),
          React.createElement('span', { 'data-testid': 'grid-page-indicator' }, `Page ${page} of ${totalPages}`),
          React.createElement('span', { 'data-testid': 'grid-row-ids' }, p.Data.map((r) => String(r['ID'])).join(',')),
          React.createElement(
            'button',
            {
              type: 'button',
              'data-testid': 'btn-next',
              disabled: page >= totalPages,
              onClick: () => p.OnPageChange?.({ Page: page + 1, PageSize: pageSize }),
            },
            'Next',
          ),
          React.createElement(
            'button',
            {
              type: 'button',
              'data-testid': 'btn-prev',
              disabled: page <= 1,
              onClick: () => p.OnPageChange?.({ Page: page - 1, PageSize: pageSize }),
            },
            'Prev',
          ),
          React.createElement(
            'button',
            {
              type: 'button',
              'data-testid': 'btn-last',
              disabled: page >= totalPages,
              onClick: () => p.OnPageChange?.({ Page: totalPages, PageSize: pageSize }),
            },
            'Last',
          ),
          React.createElement(
            'button',
            {
              type: 'button',
              'data-testid': 'btn-sort-rank-desc',
              onClick: () =>
                p.OnSortChange?.({
                  FieldName: 'Rank',
                  Direction: 'desc',
                  Sort: [{ field: 'Rank', direction: 'desc' }],
                }),
            },
            'Sort Rank Desc',
          ),
          React.createElement(
            'button',
            {
              type: 'button',
              'data-testid': 'btn-sort-clear',
              onClick: () => p.OnSortChange?.({ FieldName: null, Direction: null, Sort: [] }),
            },
            'Clear Sort',
          ),
        );
      };
    } else {
      widgets[name] = (props: Record<string, unknown>) =>
        React.createElement('div', { 'data-widget': name, 'data-row-count': String((props['Data'] as unknown[] | undefined)?.length ?? 0) }, name);
    }
  }

  const registry = CreateMJDisplayRegistry(
    React as unknown as DisplayReactRuntime,
    widgets as unknown as PureDisplayWidgetMap,
  );
  return {
    registry,
    getLastGridProps: () => lastGridProps,
  };
}

/**
 * Virtual SQL table simulator supporting up to 100,000+ rows in O(pageSize) memory/time with
 * exact `StartRow`, `MaxRows`, `OrderBy`, and optional filter predicates.
 */
function createVirtualSqlDataset(totalRows: number, tag: string = 'all') {
  const getRowByRank = (rank: number): DisplayRecord => ({
    ID: `${tag}-${rank}`,
    Rank: rank,
    Name: `Item ${String(rank).padStart(6, '0')}`,
  });

  const querySlice = (params: {
    startRow?: number;
    maxRows?: number;
    desc?: boolean;
    totalOverride?: number;
  }): { rows: DisplayRecord[]; total: number } => {
    const total = params.totalOverride ?? totalRows;
    const start = Math.max(0, params.startRow ?? 0);
    const limit = Math.max(0, params.maxRows ?? total);
    const end = Math.min(total, start + limit);
    const rows: DisplayRecord[] = [];
    for (let idx = start; idx < end; idx++) {
      const rank = params.desc ? total - idx : idx + 1;
      rows.push(getRowByRank(rank));
    }
    return { rows, total };
  };

  return { querySlice };
}

function parseDescFromViewOrderBy(orderBy: string | null | undefined): boolean {
  return Boolean(orderBy && /desc/i.test(orderBy));
}

function parseDescFromQueryOrderBy(orderBy: SimpleExecuteQueryParams['orderBy']): boolean {
  return Boolean(orderBy && orderBy.length > 0 && orderBy[0]?.Direction === 'DESC');
}

async function waitForCondition(assertion: () => void, timeoutMs: number = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      assertion();
      return;
    } catch (err) {
      lastError = err;
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  throw lastError;
}

describe('MJ#8311 — viewer-paging-controller unit helpers', () => {
  it('StorePageInCache evicts oldest pages first once capacity is exceeded', () => {
    const cache = new Map<number, DisplayRecord[]>();
    for (let p = 1; p <= MAX_CACHED_VIEWER_PAGES + 2; p++) {
      StorePageInCache(cache, p, [{ ID: `p-${p}` }], MAX_CACHED_VIEWER_PAGES);
    }
    expect(cache.size).toBe(MAX_CACHED_VIEWER_PAGES);
    expect(cache.has(1)).toBe(false);
    expect(cache.has(2)).toBe(false);
    expect(cache.has(3)).toBe(true);
    expect(cache.has(MAX_CACHED_VIEWER_PAGES + 2)).toBe(true);
  });

  it('SortViewerRecordsInMemory sorts numbers, Dates, and strings with nulls always last', () => {
    const rows: DisplayRecord[] = [
      { ID: '1', Val: null },
      { ID: '2', Val: 30 },
      { ID: '3', Val: 5 },
      { ID: '4', Val: 100 },
    ];
    expect(SortViewerRecordsInMemory(rows, { Field: 'Val', Direction: 'asc' }).map((r) => r['ID'])).toEqual([
      '3', '2', '4', '1',
    ]);
    expect(SortViewerRecordsInMemory(rows, { Field: 'Val', Direction: 'desc' }).map((r) => r['ID'])).toEqual([
      '4', '2', '3', '1',
    ]);
  });

  it('builds View SQL OrderBy and Query structured OrderBy clauses and detects refusal errors', () => {
    expect(BuildViewOrderByClause({ Field: 'TotalAmount', Direction: 'desc' })).toBe('[TotalAmount] DESC');
    expect(BuildViewOrderByClause(null)).toBeUndefined();
    expect(BuildQueryOrderByClauses({ Field: 'TotalAmount', Direction: 'desc' })).toEqual([
      { Field: 'TotalAmount', Direction: 'DESC' },
    ]);
    expect(BuildQueryOrderByClauses(null)).toBeUndefined();
    expect(IsQueryOrderByRefusalError('OrderBy is not supported for queries using FOR JSON')).toBe(true);
    expect(IsQueryOrderByRefusalError('Network timeout')).toBe(false);
  });
});

describe('MJ#8311 — React <UserViewViewer> and <QueryViewer> adaptive caching & SQL paging/sorting', () => {
  const roots: Root[] = [];
  const containers: HTMLDivElement[] = [];

  function mount(element: React.ReactElement): { container: HTMLDivElement; rerender: (el: React.ReactElement) => void } {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    containers.push(container);
    roots.push(root);
    flushSync(() => root.render(element));
    return {
      container,
      rerender: (el: React.ReactElement) => flushSync(() => root.render(el)),
    };
  }

  afterEach(() => {
    while (roots.length > 0) {
      const r = roots.pop()!;
      flushSync(() => r.unmount());
    }
    while (containers.length > 0) {
      containers.pop()!.remove();
    }
  });

  for (const viewerKind of ['UserViewViewer', 'QueryViewer'] as const) {
    describe(`${viewerKind}`, () => {
      function buildViewerFixture(options: {
        totalRows: number;
        pageSize?: number;
        maxCachedRows?: number;
        onExecute?: (params: {
          startRow?: number;
          maxRows?: number;
          desc: boolean;
          extraFilter?: string | null;
          parameters?: Record<string, unknown>;
          callIndex: number;
        }) => Promise<{ rows: DisplayRecord[]; total: number; error?: string }> | { rows: DisplayRecord[]; total: number; error?: string };
      }) {
        const calls: Array<{
          startRow?: number;
          maxRows?: number;
          orderBy?: unknown;
          extraFilter?: string | null;
          parameters?: Record<string, unknown>;
        }> = [];
        const dataset = createVirtualSqlDataset(options.totalRows);
        const { registry, getLastGridProps } = createInteractiveRegistry();

        const runSimulated = async (req: {
          startRow?: number;
          maxRows?: number;
          orderBy?: unknown;
          desc: boolean;
          extraFilter?: string | null;
          parameters?: Record<string, unknown>;
        }) => {
          const callIndex = calls.length;
          calls.push({
            startRow: req.startRow,
            maxRows: req.maxRows,
            orderBy: req.orderBy,
            extraFilter: req.extraFilter,
            parameters: req.parameters,
          });
          if (options.onExecute) {
            return await options.onExecute({
              startRow: req.startRow,
              maxRows: req.maxRows,
              desc: req.desc,
              extraFilter: req.extraFilter,
              parameters: req.parameters,
              callIndex,
            });
          }
          return dataset.querySlice({ startRow: req.startRow, maxRows: req.maxRows, desc: req.desc });
        };

        const mockUtilities = {
          views: {
            ExecuteView: async (params: SimpleExecuteViewParams) => {
              const res = await runSimulated({
                startRow: params.startRow,
                maxRows: params.maxRows,
                orderBy: params.orderBy,
                desc: parseDescFromViewOrderBy(params.orderBy),
                extraFilter: params.extraFilter,
              });
              return {
                View: { ID: 'v-1', Name: 'Deals View', Entity: 'Deals', ViewTypeID: CANONICAL_VIEW_TYPE_IDS.Grid },
                RunViewResult: res.error
                  ? { Success: false, Results: [], TotalRowCount: 0, ErrorMessage: res.error }
                  : { Success: true, Results: res.rows, TotalRowCount: res.total },
                TotalRowCount: res.total,
                EffectiveFilter: null,
              };
            },
            ListViewsForEntity: async () => [],
            BuildFilterPills: () => [],
            RemoveFilterPill: () => null,
          },
          queries: {
            ExecuteQuery: async (params: SimpleExecuteQueryParams) => {
              const res = await runSimulated({
                startRow: params.startRow,
                maxRows: params.maxRows,
                orderBy: params.orderBy,
                desc: parseDescFromQueryOrderBy(params.orderBy),
                parameters: params.parameters,
              });
              return {
                Query: { ID: 'q-1', Name: 'Deals Query', ViewTypeID: CANONICAL_VIEW_TYPE_IDS.Grid },
                Schema: null,
                DisplayConfiguration: null,
                RunQueryResult: res.error
                  ? { Success: false, Results: [], TotalRowCount: 0, ErrorMessage: res.error }
                  : { Success: true, Results: res.rows, TotalRowCount: res.total },
                TotalRowCount: res.total,
              };
            },
            ListQueries: async () => [],
          },
        } as unknown as ComponentUtilities;

        const makeElement = (overrides: Record<string, unknown> = {}) => {
          const Comp = registry[viewerKind] as unknown as React.FunctionComponent<Record<string, unknown>>;
          const baseProps =
            viewerKind === 'UserViewViewer'
              ? { ViewID: 'v-1', EntityName: 'Deals', Utilities: mockUtilities }
              : { QueryID: 'q-1', QueryName: 'Deals Query', Utilities: mockUtilities };
          return React.createElement(Comp, {
            ...baseProps,
            ...(options.pageSize !== undefined ? { PageSize: options.pageSize } : {}),
            ...(options.maxCachedRows !== undefined ? { MaxCachedRows: options.maxCachedRows } : {}),
            ...overrides,
          });
        };

        return { calls, makeElement, getLastGridProps };
      }

      it('handles 0 rows and 1 row in full cache mode with exact SQL counts', async () => {
        // 0 rows
        const zero = buildViewerFixture({ totalRows: 0, pageSize: 10, maxCachedRows: 50 });
        const m0 = mount(zero.makeElement());
        await waitForCondition(() => {
          expect(m0.container.querySelector('[data-cache-mode="full"]')).toBeTruthy();
          expect(m0.container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 0 of 0');
        });
        expect(m0.container.querySelector('[data-testid="mj-viewer-partial-notice"]')).toBeNull();
        expect(zero.calls).toHaveLength(1);

        // 1 row
        const one = buildViewerFixture({ totalRows: 1, pageSize: 10, maxCachedRows: 50 });
        const m1 = mount(one.makeElement());
        await waitForCondition(() => {
          expect(m1.container.querySelector('[data-cache-mode="full"]')).toBeTruthy();
          expect(m1.container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–1 of 1');
        });
        expect(m1.container.querySelector('[data-testid="grid-row-ids"]')?.textContent).toBe('all-1');
        expect(m1.container.querySelector('[data-testid="mj-viewer-partial-notice"]')).toBeNull();
        expect(one.calls).toHaveLength(1);
      });

      it('handles exactly the cache limit (50 rows): full in-memory paging & global sort with zero extra SQL calls', async () => {
        const fixture = buildViewerFixture({ totalRows: 50, pageSize: 10, maxCachedRows: 50 });
        const { container, getLastGridProps } = { ...mount(fixture.makeElement()), getLastGridProps: fixture.getLastGridProps };

        await waitForCondition(() => {
          expect(container.querySelector('[data-cache-mode="full"]')).toBeTruthy();
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–10 of 50');
        });
        expect(fixture.calls).toHaveLength(1);
        expect(container.querySelector('[data-testid="mj-viewer-partial-notice"]')).toBeNull();

        // Reach every single row across pages 1..5 in memory (0 additional server calls)
        const seenIds: string[] = [];
        for (let p = 1; p <= 5; p++) {
          flushSync(() => getLastGridProps()!.OnPageChange!({ Page: p, PageSize: 10 }));
          const ids = (container.querySelector('[data-testid="grid-row-ids"]')?.textContent ?? '').split(',').filter(Boolean);
          seenIds.push(...ids);
        }
        expect(seenIds).toHaveLength(50);
        expect(seenIds[0]).toBe('all-1');
        expect(seenIds[49]).toBe('all-50');
        expect(fixture.calls).toHaveLength(1);

        // Sort DESC in memory -> returns global top 10 (50..41) on page 1 with 0 SQL calls
        flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="btn-sort-rank-desc"]')!.click());
        expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–10 of 50');
        expect(container.querySelector('[data-testid="grid-row-ids"]')?.textContent?.split(',')[0]).toBe('all-50');
        expect(fixture.calls).toHaveLength(1);

        // Clearing sort restores original order
        flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="btn-sort-clear"]')!.click());
        expect(container.querySelector('[data-testid="grid-row-ids"]')?.textContent?.split(',')[0]).toBe('all-1');
        expect(fixture.calls).toHaveLength(1);
      });

      it('handles limit + 1 (51 rows): enters partial SQL-paged mode, shows partial notice, reaches row 51 via StartRow=50', async () => {
        const fixture = buildViewerFixture({ totalRows: 51, pageSize: 10, maxCachedRows: 50 });
        const { container } = mount(fixture.makeElement());

        await waitForCondition(() => {
          expect(container.querySelector('[data-cache-mode="partial"]')).toBeTruthy();
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–10 of 51');
        });
        expect(container.querySelector('[data-testid="mj-viewer-partial-notice"]')).toBeTruthy();

        // Jump to final page (page 6 -> StartRow: 50, MaxRows: 10)
        flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="btn-last"]')!.click());
        await waitForCondition(() => {
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 51–51 of 51');
        });
        expect(container.querySelector('[data-testid="grid-row-ids"]')?.textContent).toBe('all-51');
        expect(fixture.calls.at(-1)).toMatchObject({ startRow: 50, maxRows: 10 });
      });

      it('handles 1,015 rows with default 1,000 cache limit: reaches page 41 and evicts oldest cached pages (FIFO > 10 pages)', async () => {
        const fixture = buildViewerFixture({ totalRows: 1015, pageSize: 25 });
        const { container } = mount(fixture.makeElement());

        await waitForCondition(() => {
          expect(container.querySelector('[data-cache-mode="partial"]')).toBeTruthy();
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–25 of 1,015');
        });
        expect(fixture.calls[0]?.maxRows).toBe(DEFAULT_VIEWER_MAX_CACHED_ROWS);

        // Jump to final page 41 -> rows 1,001–1,015
        flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="btn-last"]')!.click());
        await waitForCondition(() => {
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1,001–1,015 of 1,015');
        });
        const page41Ids = (container.querySelector('[data-testid="grid-row-ids"]')?.textContent ?? '').split(',');
        expect(page41Ids).toHaveLength(15);
        expect(page41Ids[0]).toBe('all-1001');
        expect(page41Ids[14]).toBe('all-1015');

        // Visit pages 2..11 (together with seeded page 1 & page 41 = 12 distinct pages > 10 cap -> page 1 evicted!)
        for (let p = 2; p <= 11; p++) {
          flushSync(() => fixture.getLastGridProps()!.OnPageChange!({ Page: p, PageSize: 25 }));
          await waitForCondition(() => {
            expect(container.querySelector('[data-testid="grid-page-indicator"]')?.textContent).toBe(`Page ${p} of 41`);
          });
        }
        const callsBeforeRevisit = fixture.calls.length;
        // Page 10 is still cached -> 0 new SQL calls
        flushSync(() => fixture.getLastGridProps()!.OnPageChange!({ Page: 10, PageSize: 25 }));
        expect(container.querySelector('[data-testid="grid-page-indicator"]')?.textContent).toBe('Page 10 of 41');
        expect(fixture.calls.length).toBe(callsBeforeRevisit);

        // Page 1 was the oldest and got evicted -> triggers a fresh SQL call (startRow: 0, maxRows: 25)
        flushSync(() => fixture.getLastGridProps()!.OnPageChange!({ Page: 1, PageSize: 25 }));
        await waitForCondition(() => {
          expect(container.querySelector('[data-testid="grid-page-indicator"]')?.textContent).toBe('Page 1 of 41');
        });
        expect(fixture.calls.length).toBe(callsBeforeRevisit + 1);
        expect(fixture.calls.at(-1)).toMatchObject({ startRow: 0, maxRows: 25 });
      });

      it('handles 100,000 rows: reaches page 4,000 and server-sorts globally above the limit clearing cache & returning to page 1', async () => {
        const fixture = buildViewerFixture({ totalRows: 100000, pageSize: 25 });
        const { container } = mount(fixture.makeElement());

        await waitForCondition(() => {
          expect(container.querySelector('[data-cache-mode="partial"]')).toBeTruthy();
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–25 of 100,000');
        });

        // Reach page 4,000 (rows 99,976..100,000)
        flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="btn-last"]')!.click());
        await waitForCondition(() => {
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 99,976–100,000 of 100,000');
        });
        expect(container.querySelector('[data-testid="grid-row-ids"]')?.textContent?.split(',')[24]).toBe('all-100000');

        // Trigger server-side sort DESC -> sends OrderBy to SQL, clears cache, returns to page 1 with global top 25 (100,000..99,976)
        const callsBeforeSort = fixture.calls.length;
        flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="btn-sort-rank-desc"]')!.click());
        await waitForCondition(() => {
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–25 of 100,000');
          expect(container.querySelector('[data-testid="grid-row-ids"]')?.textContent?.split(',')[0]).toBe('all-100000');
        });
        expect(fixture.calls.length).toBe(callsBeforeSort + 1);
        expect(fixture.calls.at(-1)?.startRow).toBe(0);
        expect(fixture.calls.at(-1)?.maxRows).toBe(25);
        expect(fixture.calls.at(-1)?.orderBy).toBeTruthy();
      });

      it('request sequence guard: rapid page clicks discard stale slow responses', async () => {
        const ds = createVirtualSqlDataset(200);
        let resolveSlowPage2!: (res: { rows: DisplayRecord[]; total: number }) => void;

        const fixture = buildViewerFixture({
          totalRows: 200,
          pageSize: 10,
          maxCachedRows: 50,
          onExecute: async (req) => {
            if (req.startRow === 10) {
              // Page 2 is intentionally slow
              return await new Promise<{ rows: DisplayRecord[]; total: number }>((resolve) => {
                resolveSlowPage2 = resolve;
              });
            }
            return ds.querySlice({ startRow: req.startRow, maxRows: req.maxRows, desc: req.desc });
          },
        });
        const { container } = mount(fixture.makeElement());

        await waitForCondition(() => {
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–10 of 200');
        });

        // Rapidly click Page 2 (slow) then Page 3 (fast)
        flushSync(() => fixture.getLastGridProps()!.OnPageChange!({ Page: 2, PageSize: 10 }));
        flushSync(() => fixture.getLastGridProps()!.OnPageChange!({ Page: 3, PageSize: 10 }));

        await waitForCondition(() => {
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 21–30 of 200');
        });

        // Now resolve the stale Page 2 response — must NEVER overwrite Page 3!
        resolveSlowPage2(ds.querySlice({ startRow: 10, maxRows: 10, desc: false }));
        await new Promise((r) => setTimeout(r, 40));

        expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 21–30 of 200');
        expect(container.querySelector('[data-testid="grid-row-ids"]')?.textContent?.split(',')[0]).toBe('all-21');
      });

      it('filter or parameter change resets cleanly to page 1 and clears cached pages', async () => {
        const fixture = buildViewerFixture({
          totalRows: 200,
          pageSize: 10,
          maxCachedRows: 50,
          onExecute: (req) => {
            const filtered = Boolean(req.extraFilter || req.parameters?.['Stage']);
            const ds = createVirtualSqlDataset(filtered ? 120 : 200, filtered ? 'filtered' : 'all');
            return ds.querySlice({ startRow: req.startRow, maxRows: req.maxRows, desc: req.desc });
          },
        });

        const mounted = mount(fixture.makeElement());
        await waitForCondition(() => {
          expect(mounted.container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–10 of 200');
        });

        // Move to page 3
        flushSync(() => fixture.getLastGridProps()!.OnPageChange!({ Page: 3, PageSize: 10 }));
        await waitForCondition(() => {
          expect(mounted.container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 21–30 of 200');
        });

        // Change ExtraFilter (UserViewViewer) or Parameters (QueryViewer) -> resets to page 1!
        mounted.rerender(
          fixture.makeElement(
            viewerKind === 'UserViewViewer'
              ? { ExtraFilter: "Stage = 'Open'" }
              : { Parameters: { Stage: 'Open' } },
          ),
        );
        await waitForCondition(() => {
          expect(mounted.container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–10 of 120');
        });
        expect(mounted.container.querySelector('[data-testid="grid-row-ids"]')?.textContent?.split(',')[0]).toBe('filtered-1');
      });

      it('server error on one page leaves the grid usable and allows retry or navigating to another page', async () => {
        const ds = createVirtualSqlDataset(200);
        let failPage2 = true;
        const fixture = buildViewerFixture({
          totalRows: 200,
          pageSize: 10,
          maxCachedRows: 50,
          onExecute: (req) => {
            if (req.startRow === 10 && failPage2) {
              return { rows: [], total: 0, error: 'Transient timeout on page 2' };
            }
            return ds.querySlice({ startRow: req.startRow, maxRows: req.maxRows, desc: req.desc });
          },
        });

        const { container } = mount(fixture.makeElement());
        await waitForCondition(() => {
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–10 of 200');
        });

        // Navigate to page 2 -> fails with alert + Retry button, while page 1 rows & TotalRowCount stay intact
        flushSync(() => fixture.getLastGridProps()!.OnPageChange!({ Page: 2, PageSize: 10 }));
        await waitForCondition(() => {
          expect(container.querySelector('[role="alert"]')?.textContent).toContain('Transient timeout on page 2');
        });
        expect(container.querySelector('[data-testid="mj-viewer-retry-btn"]')).toBeTruthy();
        expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–10 of 200');

        // Grid remains usable: user can jump directly to page 3
        flushSync(() => fixture.getLastGridProps()!.OnPageChange!({ Page: 3, PageSize: 10 }));
        await waitForCondition(() => {
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 21–30 of 200');
        });
        expect(container.querySelector('[role="alert"]')).toBeNull();

        // Trigger failure again on page 2, then recover via Retry button
        flushSync(() => fixture.getLastGridProps()!.OnPageChange!({ Page: 2, PageSize: 10 }));
        await waitForCondition(() => {
          expect(container.querySelector('[role="alert"]')?.textContent).toContain('Transient timeout on page 2');
        });
        failPage2 = false;
        flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="mj-viewer-retry-btn"]')!.click());
        await waitForCondition(() => {
          expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 11–20 of 200');
        });
        expect(container.querySelector('[role="alert"]')).toBeNull();
      });

      it('honors PageSize prop and allows explicit Config.pageSize to override', async () => {
        const fixture = buildViewerFixture({ totalRows: 100, pageSize: 40, maxCachedRows: 200 });
        const mounted = mount(fixture.makeElement());
        await waitForCondition(() => {
          expect(mounted.container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–40 of 100');
        });
        expect(fixture.getLastGridProps()?.PageSize).toBe(40);
        expect(fixture.getLastGridProps()?.Config?.['pageSize']).toBe(40);

        mounted.rerender(fixture.makeElement({ Config: { pageSize: 15 } }));
        await waitForCondition(() => {
          expect(mounted.container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–15 of 100');
        });
      });
    });
  }

  it('QueryViewer auto-recovers unsorted with a notice when the server refuses OrderBy', async () => {
    const ds = createVirtualSqlDataset(200);
    const { registry } = createInteractiveRegistry();
    const calls: SimpleExecuteQueryParams[] = [];

    const mockUtilities = {
      queries: {
        ExecuteQuery: async (params: SimpleExecuteQueryParams) => {
          calls.push(params);
          if (params.orderBy && params.orderBy.length > 0) {
            return {
              Query: { ID: 'q-json', Name: 'JSON Report', ViewTypeID: CANONICAL_VIEW_TYPE_IDS.Grid },
              Schema: null,
              DisplayConfiguration: null,
              RunQueryResult: {
                Success: false,
                Results: [],
                TotalRowCount: 0,
                ErrorMessage: 'OrderBy is not supported for queries using FOR JSON',
              },
              TotalRowCount: 0,
            };
          }
          const slice = ds.querySlice({ startRow: params.startRow, maxRows: params.maxRows, desc: false });
          return {
            Query: { ID: 'q-json', Name: 'JSON Report', ViewTypeID: CANONICAL_VIEW_TYPE_IDS.Grid },
            Schema: null,
            DisplayConfiguration: null,
            RunQueryResult: { Success: true, Results: slice.rows, TotalRowCount: slice.total },
            TotalRowCount: slice.total,
          };
        },
        ListQueries: async () => [],
      },
    } as unknown as ComponentUtilities;

    const Comp = registry.QueryViewer as unknown as React.FunctionComponent<Record<string, unknown>>;
    const { container } = mount(
      React.createElement(Comp, {
        QueryID: 'q-json',
        PageSize: 10,
        MaxCachedRows: 50,
        Utilities: mockUtilities,
      }),
    );

    await waitForCondition(() => {
      expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–10 of 200');
    });

    flushSync(() => container.querySelector<HTMLButtonElement>('[data-testid="btn-sort-rank-desc"]')!.click());
    await waitForCondition(() => {
      expect(container.querySelector('[data-testid="mj-viewer-notice"]')?.textContent).toContain('unsorted');
    });
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.querySelector('[data-testid="grid-summary"]')?.textContent).toBe('Showing 1–10 of 200');
    expect(calls.at(-1)?.orderBy).toBeUndefined();
  });
});
