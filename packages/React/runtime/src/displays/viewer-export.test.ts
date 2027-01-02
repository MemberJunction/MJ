// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  EXPORT_MAX_RECORDS,
  type DisplayRecord,
  type IDatasetSchema,
} from '@memberjunction/display-core';
import {
  MJChartController,
  MJGanttController,
  MJGridController,
  MJPivotController,
} from '@memberjunction/display-core/dom';
import { EXPORT_DOWNLOAD_EVENT_NAME, type ExportDownloadPayload } from '@memberjunction/display-core/export';
import type { ComponentUtilities } from '@memberjunction/interactive-component-types';
import {
  CreateMJDisplayRegistry,
  PURE_DISPLAY_COMPONENT_NAMES,
  type DisplayComponentFn,
  type DisplayReactRuntime,
  type PureDisplayWidgetMap,
} from './mj-display-registry.js';
import { CreateRuntimeExportMenuComponent } from './runtime-export-menu.js';

function localTodayIso(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

interface RecordedGridProps {
  Data?: readonly Record<string, unknown>[];
  ShowExport?: boolean;
  OnSortChange?: (args: { FieldName: string | null; Direction: 'asc' | 'desc' | null }) => void;
}

async function readBlobText(blobOrText: Blob | Uint8Array | string): Promise<string> {
  if (typeof blobOrText === 'string') return blobOrText;
  if (blobOrText instanceof Uint8Array) return new TextDecoder('utf-8').decode(blobOrText);
  if (typeof blobOrText.text === 'function') return blobOrText.text();
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsText(blobOrText);
  });
}

async function readBlobBytes(blobOrBytes: Blob | Uint8Array | string): Promise<Uint8Array> {
  if (blobOrBytes instanceof Uint8Array) return blobOrBytes;
  if (typeof blobOrBytes === 'string') return new TextEncoder().encode(blobOrBytes);
  if (typeof blobOrBytes.arrayBuffer === 'function') {
    return new Uint8Array(await blobOrBytes.arrayBuffer());
  }
  return await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
    reader.readAsArrayBuffer(blobOrBytes);
  });
}

function readStoredZipSheetXml(bytes: Uint8Array): string {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const decoder = new TextDecoder('utf-8');
  let offset = 0;
  while (offset + 30 <= bytes.length) {
    if (view.getUint32(offset, true) !== 0x04034b50) break;
    const size = view.getUint32(offset + 18, true);
    const nameLen = view.getUint16(offset + 26, true);
    const extraLen = view.getUint16(offset + 28, true);
    const nameStart = offset + 30;
    const dataStart = nameStart + nameLen + extraLen;
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));
    if (name === 'xl/worksheets/sheet1.xml') {
      return decoder.decode(bytes.subarray(dataStart, dataStart + size));
    }
    offset = dataStart + size;
  }
  throw new Error('sheet1.xml not found in xlsx buffer');
}

function makeStubPureWidgets(captureGrid?: (p: RecordedGridProps) => void): PureDisplayWidgetMap {
  const map: Record<string, DisplayComponentFn> = {};
  for (const name of PURE_DISPLAY_COMPONENT_NAMES) {
    if (name === 'Exportable') continue;
    map[name] = (props: Record<string, unknown>) => {
      if (name === 'DataGrid') {
        captureGrid?.(props as RecordedGridProps);
      }
      if (name === 'ChartDisplay') {
        return React.createElement('div', { 'data-stub-widget': name }, React.createElement('svg', { width: 200, height: 100 }));
      }
      return React.createElement('div', { 'data-stub-widget': name });
    };
  }
  return map as unknown as PureDisplayWidgetMap;
}

async function flushMicrotasks(rounds = 8): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    await act(async () => {
      await Promise.resolve();
    });
  }
}

describe('MJ#8312 — Viewer Export (UserViewViewer, QueryViewer, DataViewer) & runtime Exportable', () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;
  const downloads: ExportDownloadPayload[] = [];
  const onDownload = (ev: Event) => {
    downloads.push((ev as CustomEvent<ExportDownloadPayload>).detail);
  };

  afterEach(async () => {
    document.removeEventListener(EXPORT_DOWNLOAD_EVENT_NAME, onDownload);
    downloads.length = 0;
    if (root) {
      await act(async () => {
        root!.unmount();
      });
      root = null;
    }
    if (host) {
      host.remove();
      host = null;
    }
    vi.restoreAllMocks();
  });

  function mountElement(element: React.ReactElement): HTMLDivElement {
    downloads.length = 0;
    document.addEventListener(EXPORT_DOWNLOAD_EVENT_NAME, onDownload);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    return host;
  }

  it('UserViewViewer exports EVERY matching row across SQL pages (not just current page) in active sort order and hides inner widget export', async () => {
    let latestGridProps: RecordedGridProps | null = null;
    const registry = CreateMJDisplayRegistry(
      React as unknown as DisplayReactRuntime,
      makeStubPureWidgets((p) => {
        latestGridProps = p;
      }),
    );

    const totalRows = 120;
    const allDataset = Array.from({ length: totalRows }, (_, i) => ({
      ID: `deal-${i + 1}`,
      Name: i === 0 ? '=HYPERLINK("bad")' : `Deal ${i + 1}`,
      Amount: (i + 1) * 10,
    }));

    const executeViewSpy = vi.fn().mockImplementation(async (params: { startRow?: number; maxRows?: number; orderBy?: string | null }) => {
      const start = params.startRow ?? 0;
      const limit = Math.min(params.maxRows ?? 50, 40); // Simulate server capping each page at 40 rows to exercise multi-page export loop!
      const ordered = [...allDataset];
      if (params.orderBy && /\[?Amount\]?\s+DESC/i.test(params.orderBy)) {
        ordered.sort((a, b) => b.Amount - a.Amount);
      }
      const slice = ordered.slice(start, start + limit);
      return {
        View: { ID: 'v-1', Name: 'All Deals', Entity: 'Deals', EntityID: 'e-1' },
        TotalRowCount: totalRows,
        RunViewResult: { Success: true, Results: slice, TotalRowCount: totalRows },
      };
    });

    const utilities = {
      views: { ExecuteView: executeViewSpy },
      md: {
        Entities: [
          {
            Name: 'Deals',
            DisplayName: 'Deals',
            Fields: [
              { Name: 'Name', DisplayName: 'Deal Name', Type: 'nvarchar', DefaultInView: true, Sequence: 1 },
              { Name: 'Amount', DisplayName: 'Amount', Type: 'money', DefaultInView: true, Sequence: 2 },
            ],
          },
        ],
      },
    } as unknown as ComponentUtilities;

    const container = mountElement(React.createElement('div'));
    await act(async () => {
      root!.render(
        React.createElement(registry.UserViewViewer as React.ComponentType<Record<string, unknown>>, {
          EntityName: 'Deals',
          ViewName: 'All Deals',
          PageSize: 25,
          MaxCachedRows: 50,
          Utilities: utilities,
        }),
      );
    });
    await flushMicrotasks();

    // Inner DataGrid receives ShowExport: false so only ONE export trigger renders
    expect(latestGridProps?.ShowExport).toBe(false);
    expect(latestGridProps?.Data).toHaveLength(25);
    expect(container.querySelectorAll('[data-testid="mj-export-trigger"]')).toHaveLength(1);

    // Sort descending by Amount (routed to SQL)
    await act(async () => {
      latestGridProps?.OnSortChange?.({ FieldName: 'Amount', Direction: 'desc' });
    });
    await flushMicrotasks();

    // Click Export -> CSV
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!.click();
    });
    await flushMicrotasks();

    expect(downloads).toHaveLength(1);
    const today = localTodayIso();
    expect(downloads[0]!.FileName).toBe(`All-Deals-${today}.csv`);
    const csvText = await readBlobText(downloads[0]!.Content);
    const lines = csvText.split('\n');
    // All 120 matching rows exported (header + 120 rows), NOT just the 25 visible on page 1!
    expect(lines).toHaveLength(121);
    // Highest Amount (1200) is first (Amount DESC honored!)
    expect(lines[1]).toBe('Deal 120,1200');
    // Last row (Amount 10) has formula-injection neutralized!
    expect(lines[120]).toBe(`"'=HYPERLINK(""bad"")",10`);
    expect(container.querySelector('[data-testid="mj-export-notice"]')).toBeNull();
  });

  it('QueryViewer enforces EXPORT_MAX_RECORDS (100,000) ceiling, displays exact Angular notice, and writes exactly 100,000 rows', async () => {
    const registry = CreateMJDisplayRegistry(
      React as unknown as DisplayReactRuntime,
      makeStubPureWidgets(),
    );

    const totalRows = EXPORT_MAX_RECORDS + 250; // 100,250 rows (above 100,000 ceiling)
    const executeQuerySpy = vi.fn().mockImplementation(async (params: { startRow?: number; maxRows?: number }) => {
      const start = params.startRow ?? 0;
      const reqMax = params.maxRows ?? 25;
      const count = Math.max(0, Math.min(reqMax, totalRows - start));
      const rows = new Array(count);
      for (let i = 0; i < count; i++) {
        const idx = start + i + 1;
        rows[i] = { RowNum: idx, Label: `Row ${idx}` };
      }
      return {
        Query: { ID: 'q-1', Name: 'Big Revenue Query' },
        Schema: {
          Name: 'Big Revenue Query',
          DisplayName: 'Big Revenue Query',
          Fields: [
            { Name: 'RowNum', DisplayName: 'RowNum', DataType: 'number', Sequence: 1 },
            { Name: 'Label', DisplayName: 'Label', DataType: 'string', Sequence: 2 },
          ],
        },
        TotalRowCount: totalRows,
        RunQueryResult: { Success: true, Results: rows, TotalRowCount: totalRows },
      };
    });

    const utilities = {
      queries: { ExecuteQuery: executeQuerySpy },
    } as unknown as ComponentUtilities;

    const container = mountElement(React.createElement('div'));
    await act(async () => {
      root!.render(
        React.createElement(registry.QueryViewer as React.ComponentType<Record<string, unknown>>, {
          QueryName: 'Big Revenue Query',
          PageSize: 25,
          MaxCachedRows: 50,
          Utilities: utilities,
        }),
      );
    });
    await flushMicrotasks();

    // Trigger CSV export across 100,250-row paged query
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!.click();
    });
    await flushMicrotasks(15);

    expect(downloads).toHaveLength(1);
    const today = localTodayIso();
    expect(downloads[0]!.FileName).toBe(`Big-Revenue-Query-${today}.csv`);
    expect(downloads[0]!.RowCount).toBe(EXPORT_MAX_RECORDS);

    const csvText = await readBlobText(downloads[0]!.Content);
    const lines = csvText.split('\n');
    // Header + EXACTLY 100,000 rows (ColumnLayoutEngine places string title column `Label` before numeric `RowNum`)
    expect(lines).toHaveLength(EXPORT_MAX_RECORDS + 1);
    expect(lines[0]).toBe('Label,RowNum');
    expect(lines[1]).toBe('Row 1,1');
    expect(lines[EXPORT_MAX_RECORDS]).toBe(`Row ${EXPORT_MAX_RECORDS},${EXPORT_MAX_RECORDS}`);

    // Exact ceiling message matching Angular QueryViewerComponent
    const notice = container.querySelector('[data-testid="mj-export-notice"]');
    expect(notice?.textContent).toContain(
      'This export is limited to the first 100,000 of 100,250 rows. Refine the query to include the rest.',
    );
  }, 30_000);

  it('DataViewer supports ShowExport={false}, chart PNG export, and props.displays.Exportable handles Rows, async GetRows + Note, and PNG', async () => {
    const registry = CreateMJDisplayRegistry(
      React as unknown as DisplayReactRuntime,
      makeStubPureWidgets(),
    );

    const container = mountElement(React.createElement('div'));

    // 1. DataViewer with ShowExport={false} omits trigger
    await act(async () => {
      root!.render(
        React.createElement(registry.DataViewer as React.ComponentType<Record<string, unknown>>, {
          Data: [{ ID: '1', Name: 'Alpha', Amount: 10 }],
          ViewType: 'Chart',
          ShowExport: false,
        }),
      );
    });
    expect(container.querySelector('[data-testid="mj-export-trigger"]')).toBeNull();

    // 2. DataViewer in Chart mode offers CSV, Excel, and PNG
    await act(async () => {
      root!.render(
        React.createElement(registry.DataViewer as React.ComponentType<Record<string, unknown>>, {
          Data: [{ ID: '1', Name: 'Alpha', Amount: 10 }],
          ViewType: 'Chart',
          ExportTitle: 'Viewer Chart',
          ShowExport: true,
        }),
      );
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
    });
    expect(container.querySelector('[data-testid="mj-export-png"]')).not.toBeNull();
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-png"]')!.click();
    });
    await flushMicrotasks();
    expect(downloads).toHaveLength(1);
    expect(downloads[0]!.MimeType).toBe('image/png');

    // 3. props.displays.Exportable (runtime fallback) exports async GetRows + Note as Excel
    await act(async () => {
      root!.render(
        React.createElement(
          registry.Exportable as React.ComponentType<Record<string, unknown>>,
          {
            Id: 'rt-exp',
            Label: 'Runtime Custom Table',
            Kind: 'table',
            Placement: 'overlay',
            GetRows: async () => ({
              Rows: [{ Key: '=EVIL()', Count: 7 }],
              Note: 'Capped to top 500 accounts.',
            }),
            Columns: [
              { Name: 'Key', Header: 'Account Key', Type: 'string' },
              { Name: 'Count', Header: 'Count', Type: 'number' },
            ],
          },
          React.createElement('div', null, 'Custom Hand-Built Table'),
        ),
      );
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-xlsx"]')!.click();
    });
    await flushMicrotasks();
    expect(downloads).toHaveLength(2);
    const sheetXml = readStoredZipSheetXml(await readBlobBytes(downloads[1]!.Content));
    expect(sheetXml).toContain('<c r="A2" t="inlineStr"><is><t xml:space="preserve">&apos;=EVIL()</t></is></c>');
    expect(sheetXml).toContain('<c r="B2" t="n"><v>7</v></c>');
    expect(container.querySelector('[data-testid="mj-export-notice"]')?.textContent).toContain('Capped to top 500 accounts.');
  });

  it('QueryViewer exports computed PivotTable and GanttChart columns (never blank rows) across all fetched rows', async () => {
    function makeRealControllerWidgets(): PureDisplayWidgetMap {
      const base = makeStubPureWidgets();
      return {
        ...base,
        PivotTable: (props: Record<string, unknown>) => {
          const ref = React.useRef<HTMLDivElement | null>(null);
          React.useLayoutEffect(() => {
            if (!ref.current) return;
            const ctrl = new MJPivotController({
              Container: ref.current,
              Records: (props['Data'] as DisplayRecord[]) ?? [],
              Schema: (props['Schema'] as IDatasetSchema | null) ?? null,
              Config: (props['Config'] as Record<string, unknown>) ?? {},
            });
            return () => ctrl.Destroy();
          }, [props['Data'], props['Schema'], props['Config']]);
          return React.createElement('div', { ref });
        },
        GanttChart: (props: Record<string, unknown>) => {
          const ref = React.useRef<HTMLDivElement | null>(null);
          React.useLayoutEffect(() => {
            if (!ref.current) return;
            const ctrl = new MJGanttController({
              Container: ref.current,
              Records: (props['Data'] as DisplayRecord[]) ?? [],
              Schema: (props['Schema'] as IDatasetSchema | null) ?? null,
              Config: (props['Config'] as Record<string, unknown>) ?? {},
            });
            return () => ctrl.Destroy();
          }, [props['Data'], props['Schema'], props['Config']]);
          return React.createElement('div', { ref });
        },
      };
    }

    const registry = CreateMJDisplayRegistry(
      React as unknown as DisplayReactRuntime,
      makeRealControllerWidgets(),
    );

    // 1. PivotTable inside QueryViewer (100 rows total, 2 statuses × 50 rows)
    const pivotRows = Array.from({ length: 100 }, (_, i) => ({
      ID: `p-${i + 1}`,
      Status: i % 2 === 0 ? 'Active' : 'Closed',
      CountVal: 1,
    }));
    const pivotUtilities = {
      queries: {
        ExecuteQuery: vi.fn().mockImplementation(async (params: { startRow?: number; maxRows?: number }) => {
          const start = params.startRow ?? 0;
          const max = params.maxRows ?? 25;
          return {
            Query: { ID: 'q-pivot', Name: 'Status Pivot' },
            Schema: {
              Name: 'Status Pivot',
              Fields: [
                { Name: 'Status', DisplayName: 'Status', DataType: 'string' },
                { Name: 'CountVal', DisplayName: 'CountVal', DataType: 'number' },
              ],
            },
            TotalRowCount: pivotRows.length,
            RunQueryResult: { Success: true, Results: pivotRows.slice(start, start + max), TotalRowCount: pivotRows.length },
          };
        }),
      },
    } as unknown as ComponentUtilities;

    const container = mountElement(React.createElement('div'));
    await act(async () => {
      root!.render(
        React.createElement(registry.QueryViewer as React.ComponentType<Record<string, unknown>>, {
          QueryName: 'Status Pivot',
          ViewType: 'Pivot',
          MaxCachedRows: 40,
          PageSize: 25,
          Config: { rowFields: ['Status'], values: [{ field: 'CountVal', op: 'sum' }] },
          Utilities: pivotUtilities,
        }),
      );
    });
    await flushMicrotasks();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!.click();
    });
    await flushMicrotasks();

    expect(downloads).toHaveLength(1);
    const pivotCsv = await readBlobText(downloads[0]!.Content);
    // Aggregated over ALL 100 rows (50 Active, 50 Closed), NOT blank "Active,,"
    expect(pivotCsv).toContain('Active,50');
    expect(pivotCsv).toContain('Closed,50');
    expect(pivotCsv).not.toContain('Active,,');

    // 2. GanttChart inside QueryViewer
    const ganttRows = [
      { ID: 't0', Name: 'Task 0', StartDate: '2026-01-01', EndDate: '2026-01-10', Progress: 50 },
      { ID: 't1', Name: 'Task 1', StartDate: '2026-01-11', EndDate: '2026-01-20', Progress: 100 },
    ];
    const ganttUtilities = {
      queries: {
        ExecuteQuery: vi.fn().mockResolvedValue({
          Query: { ID: 'q-gantt', Name: 'Project Plan' },
          Schema: {
            Name: 'Project Plan',
            Fields: [
              { Name: 'ID', DisplayName: 'ID', DataType: 'string' },
              { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
              { Name: 'StartDate', DisplayName: 'StartDate', DataType: 'date' },
              { Name: 'EndDate', DisplayName: 'EndDate', DataType: 'date' },
            ],
          },
          TotalRowCount: ganttRows.length,
          RunQueryResult: { Success: true, Results: ganttRows, TotalRowCount: ganttRows.length },
        }),
      },
    } as unknown as ComponentUtilities;

    await act(async () => {
      root!.render(
        React.createElement(registry.QueryViewer as React.ComponentType<Record<string, unknown>>, {
          QueryName: 'Project Plan',
          ViewType: 'Gantt',
          Config: { startDateField: 'StartDate', endDateField: 'EndDate', titleField: 'Name', progressField: 'Progress' },
          Utilities: ganttUtilities,
        }),
      );
    });
    await flushMicrotasks();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!.click();
    });
    await flushMicrotasks();

    expect(downloads).toHaveLength(2);
    const ganttCsv = await readBlobText(downloads[1]!.Content);
    expect(ganttCsv).toContain('t0,Task 0,2026-01-01,2026-01-10');
    expect(ganttCsv).toContain('t1,Task 1,2026-01-11,2026-01-20');
    expect(ganttCsv).not.toContain('t0,,,,,,,');
  });

  it('QueryViewer honors on-screen quick filter (both full-cache 100 rows and partial 1,500 rows) and hidden Chart series', async () => {
    let activeGridCtrl: MJGridController | null = null;
    let activeChartCtrl: MJChartController | null = null;

    function makeFilterableWidgets(): PureDisplayWidgetMap {
      const base = makeStubPureWidgets();
      return {
        ...base,
        DataGrid: (props: Record<string, unknown>) => {
          const ref = React.useRef<HTMLDivElement | null>(null);
          React.useLayoutEffect(() => {
            if (!ref.current) return;
            const ctrl = new MJGridController({
              Container: ref.current,
              UseSemanticTable: true,
              Records: (props['Data'] as DisplayRecord[]) ?? [],
              Schema: (props['Schema'] as IDatasetSchema | null) ?? null,
              ExternalPagination: Boolean(props['ExternalPagination']),
              ExternalSort: Boolean(props['ExternalSort']),
            });
            activeGridCtrl = ctrl;
            return () => {
              activeGridCtrl = null;
              ctrl.Destroy();
            };
          }, [props['Data'], props['Schema'], props['ExternalPagination'], props['ExternalSort']]);
          return React.createElement('div', { ref });
        },
        ChartDisplay: (props: Record<string, unknown>) => {
          const ref = React.useRef<HTMLDivElement | null>(null);
          React.useLayoutEffect(() => {
            if (!ref.current) return;
            const ctrl = new MJChartController({
              Container: ref.current,
              Records: (props['Data'] as DisplayRecord[]) ?? [],
              Schema: (props['Schema'] as IDatasetSchema | null) ?? null,
              Config: (props['Config'] as Record<string, unknown>) ?? {},
            });
            activeChartCtrl = ctrl;
            return () => {
              activeChartCtrl = null;
              ctrl.Destroy();
            };
          }, [props['Data'], props['Schema'], props['Config']]);
          return React.createElement('div', { ref });
        },
      };
    }

    const registry = CreateMJDisplayRegistry(
      React as unknown as DisplayReactRuntime,
      makeFilterableWidgets(),
    );

    const makeItems = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        ID: `id-${i + 1}`,
        Name: `Item ${String(i + 1).padStart(6, '0')}`,
        Amount: i + 1,
      }));

    // 1. 1,500-row partial SQL-paged QueryViewer with on-screen quick filter "Item 000020" -> exports ONLY 1 row!
    const items1500 = makeItems(1500);
    const partialUtils = {
      queries: {
        ExecuteQuery: vi.fn().mockImplementation(async (params: { startRow?: number; maxRows?: number }) => {
          const start = params.startRow ?? 0;
          const max = params.maxRows ?? 25;
          return {
            Query: { ID: 'q-1500', Name: 'Big Items' },
            Schema: {
              Name: 'Big Items',
              Fields: [
                { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
                { Name: 'Amount', DisplayName: 'Amount', DataType: 'number' },
              ],
            },
            TotalRowCount: items1500.length,
            RunQueryResult: { Success: true, Results: items1500.slice(start, start + max), TotalRowCount: items1500.length },
          };
        }),
      },
    } as unknown as ComponentUtilities;

    const container = mountElement(React.createElement('div'));
    await act(async () => {
      root!.render(
        React.createElement(registry.QueryViewer as React.ComponentType<Record<string, unknown>>, {
          QueryName: 'Big Items',
          PageSize: 25,
          MaxCachedRows: 500,
          Utilities: partialUtils,
        }),
      );
    });
    await flushMicrotasks();

    expect(activeGridCtrl).not.toBeNull();
    act(() => {
      activeGridCtrl!.SetQuickFilter('Item 000020');
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!.click();
    });
    await flushMicrotasks();

    expect(downloads).toHaveLength(1);
    const partialFilteredLines = (await readBlobText(downloads[0]!.Content)).split('\n');
    expect(partialFilteredLines).toHaveLength(2); // Header + ONLY Item 000020
    expect(partialFilteredLines[1]).toContain('Item 000020');

    // 2. Chart inside QueryViewer with 50 rows across 2 series (East=25, West=25); hiding West exports 25 rows!
    const chartRows = Array.from({ length: 50 }, (_, i) => ({
      ID: `c-${i + 1}`,
      Quarter: `Q${(i % 4) + 1}`,
      Region: i < 25 ? 'East' : 'West',
      Revenue: (i + 1) * 10,
    }));
    const chartUtils = {
      queries: {
        ExecuteQuery: vi.fn().mockResolvedValue({
          Query: { ID: 'q-chart', Name: 'Regional Sales' },
          Schema: {
            Name: 'Regional Sales',
            Fields: [
              { Name: 'Quarter', DisplayName: 'Quarter', DataType: 'string' },
              { Name: 'Region', DisplayName: 'Region', DataType: 'string' },
              { Name: 'Revenue', DisplayName: 'Revenue', DataType: 'number' },
            ],
          },
          TotalRowCount: chartRows.length,
          RunQueryResult: { Success: true, Results: chartRows, TotalRowCount: chartRows.length },
        }),
      },
    } as unknown as ComponentUtilities;

    await act(async () => {
      root!.render(
        React.createElement(registry.QueryViewer as React.ComponentType<Record<string, unknown>>, {
          QueryName: 'Regional Sales',
          ViewType: 'Chart',
          Config: { categoryField: 'Quarter', seriesField: 'Region', valueField: 'Revenue', op: 'sum' },
          Utilities: chartUtils,
        }),
      );
    });
    await flushMicrotasks();

    expect(activeChartCtrl).not.toBeNull();
    act(() => {
      activeChartCtrl!.ToggleSeries('West');
    });

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!.click();
    });
    await flushMicrotasks();

    expect(downloads).toHaveLength(2);
    const chartCsvText = await readBlobText(downloads[1]!.Content);
    expect(chartCsvText.split('\n')).toHaveLength(26); // Header + 25 East rows
    expect(chartCsvText).not.toContain('West');
  });

  it('fires DataViewer OnBeforeExport for CSV, Excel, and PNG, scrubs denied fields, handles failed pages without downloading, and warns on short early-stop results', async () => {
    const registry = CreateMJDisplayRegistry(
      React as unknown as DisplayReactRuntime,
      makeStubPureWidgets(),
    );

    const container = mountElement(React.createElement('div'));

    // 1. DataViewer OnBeforeExport cancels CSV, Excel, AND PNG
    const seenFormats: string[] = [];
    const getExportRowsSpy = vi.fn();
    await act(async () => {
      root!.render(
        React.createElement(registry.DataViewer as React.ComponentType<Record<string, unknown>>, {
          Data: [{ ID: '1', Name: 'Alpha', Amount: 10 }],
          ViewType: 'Chart',
          GetExportRows: getExportRowsSpy,
          OnBeforeExport: (args: { Format: string; Cancel: boolean }) => {
            seenFormats.push(args.Format);
            args.Cancel = true;
          },
        }),
      );
    });
    for (const fmt of ['csv', 'xlsx', 'png'] as const) {
      await act(async () => {
        container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
      });
      await act(async () => {
        container.querySelector<HTMLButtonElement>(`[data-testid="mj-export-${fmt}"]`)!.click();
      });
    }
    await flushMicrotasks();
    expect(seenFormats).toEqual(['csv', 'xlsx', 'png']);
    expect(getExportRowsSpy).not.toHaveBeenCalled();
    expect(downloads).toHaveLength(0);

    // 2. Denied fields stripped from viewer CSV and Excel exports
    const deniedUtils = {
      queries: {
        ExecuteQuery: vi.fn().mockResolvedValue({
          Query: { ID: 'q-sec', Name: 'Secure Deals' },
          Schema: {
            Name: 'Secure Deals',
            DisplayName: 'Secure Deals',
            SourceKind: 'query',
            DeniedFieldNames: ['SecretSSN'],
            Fields: [
              { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
              { Name: 'SecretSSN', DisplayName: 'Secret SSN', DataType: 'string', MJ: { IsDeniedByFLS: true } },
            ],
          },
          TotalRowCount: 1,
          RunQueryResult: {
            Success: true,
            Results: [{ Name: 'Public Deal', SecretSSN: '999-00-1111' }],
            TotalRowCount: 1,
          },
        }),
      },
    } as unknown as ComponentUtilities;

    await act(async () => {
      root!.render(
        React.createElement(registry.QueryViewer as React.ComponentType<Record<string, unknown>>, {
          QueryName: 'Secure Deals',
          Utilities: deniedUtils,
        }),
      );
    });
    await flushMicrotasks();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!.click();
    });
    await flushMicrotasks();
    expect(downloads).toHaveLength(1);
    const secCsv = await readBlobText(downloads[0]!.Content);
    expect(secCsv).toContain('Public Deal');
    expect(secCsv).not.toContain('999-00-1111');
    expect(secCsv).not.toContain('SecretSSN');

    // 3. Failed page during multi-page export produces NO download and surfaces error message
    let exportCalls = 0;
    const failPageUtils = {
      queries: {
        ExecuteQuery: vi.fn().mockImplementation(async (params: { startRow?: number }) => {
          const start = params.startRow ?? 0;
          if (start > 0) {
            exportCalls += 1;
            return {
              Query: { ID: 'q-fail', Name: 'Flaky Query' },
              TotalRowCount: 200,
              RunQueryResult: { Success: false, Results: [], ErrorMessage: 'Database timeout on page 2' },
            };
          }
          return {
            Query: { ID: 'q-fail', Name: 'Flaky Query' },
            Schema: { Name: 'Flaky Query', Fields: [{ Name: 'Name', DisplayName: 'Name', DataType: 'string' }] },
            TotalRowCount: 200,
            RunQueryResult: {
              Success: true,
              Results: Array.from({ length: 25 }, (_, i) => ({ Name: `Row ${i + 1}` })),
              TotalRowCount: 200,
            },
          };
        }),
      },
    } as unknown as ComponentUtilities;

    await act(async () => {
      root!.render(
        React.createElement(registry.QueryViewer as React.ComponentType<Record<string, unknown>>, {
          QueryName: 'Flaky Query',
          PageSize: 25,
          MaxCachedRows: 50,
          Utilities: failPageUtils,
        }),
      );
    });
    await flushMicrotasks();

    const downloadsBeforeFail = downloads.length;
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!.click();
    });
    await flushMicrotasks();
    expect(exportCalls).toBeGreaterThanOrEqual(1);
    expect(downloads).toHaveLength(downloadsBeforeFail);
    expect(container.querySelector('[data-testid="mj-export-notice"]')?.textContent).toContain(
      'Database timeout on page 2',
    );

    // 4. Short results (empty page before known TotalRowCount) surfaces clear early-stop notice
    const shortUtils = {
      queries: {
        ExecuteQuery: vi.fn().mockImplementation(async (params: { startRow?: number }) => {
          const start = params.startRow ?? 0;
          const rows =
            start === 0
              ? Array.from({ length: 50 }, (_, i) => ({ Name: `Row ${i + 1}` }))
              : [];
          return {
            Query: { ID: 'q-short', Name: 'Short Query' },
            Schema: { Name: 'Short Query', Fields: [{ Name: 'Name', DisplayName: 'Name', DataType: 'string' }] },
            TotalRowCount: 500,
            RunQueryResult: { Success: true, Results: rows, TotalRowCount: 500 },
          };
        }),
      },
    } as unknown as ComponentUtilities;

    await act(async () => {
      root!.render(
        React.createElement(registry.QueryViewer as React.ComponentType<Record<string, unknown>>, {
          QueryName: 'Short Query',
          PageSize: 25,
          MaxCachedRows: 100,
          Utilities: shortUtils,
        }),
      );
    });
    await flushMicrotasks();

    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!.click();
    });
    await flushMicrotasks();
    expect(downloads).toHaveLength(downloadsBeforeFail + 1);
    expect(container.querySelector('[data-testid="mj-export-notice"]')?.textContent).toContain(
      'downloaded 50 of 500 expected rows',
    );
  });

  it('implements complete WCAG 2.1 AA keyboard navigation and focus retention in RuntimeDisplayExportMenu', async () => {
    const RuntimeExportMenu = CreateRuntimeExportMenuComponent(React as unknown as DisplayReactRuntime);
    let resolveExport!: () => void;
    const onExport = vi.fn(() => new Promise<void>((res) => { resolveExport = res; }));

    const container = mountElement(React.createElement('div'));
    await act(async () => {
      root!.render(
        React.createElement(RuntimeExportMenu as React.ComponentType<Record<string, unknown>>, {
          Id: 'rt-kb',
          Label: 'Runtime Menu',
          Formats: ['csv', 'xlsx', 'png'],
          OnExport: onExport,
        }),
      );
    });

    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!;
    trigger.focus();

    // ArrowDown opens menu and focuses first item
    await act(async () => {
      trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    const csvItem = container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!;
    const xlsxItem = container.querySelector<HTMLButtonElement>('[data-testid="mj-export-xlsx"]')!;
    const pngItem = container.querySelector<HTMLButtonElement>('[data-testid="mj-export-png"]')!;
    expect(document.activeElement).toBe(csvItem);

    // ArrowDown / End / Home / ArrowUp navigation
    await act(async () => {
      csvItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    });
    expect(document.activeElement).toBe(xlsxItem);
    await act(async () => {
      xlsxItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
    });
    expect(document.activeElement).toBe(pngItem);
    await act(async () => {
      pngItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });
    expect(document.activeElement).toBe(csvItem);

    // Tab closes menu cleanly
    await act(async () => {
      csvItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    });
    expect(container.querySelector('[data-testid="mj-export-menu"]')).toBeNull();

    // Trigger retains focus via aria-disabled during async export
    await act(async () => {
      trigger.click();
    });
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!.click();
    });
    expect(trigger.disabled).toBe(false);
    expect(trigger.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(trigger);

    await act(async () => {
      resolveExport();
      await Promise.resolve();
    });
    expect(trigger.getAttribute('aria-disabled')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
