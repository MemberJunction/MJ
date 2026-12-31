// @vitest-environment jsdom
import * as React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EXPORT_MAX_RECORDS } from '@memberjunction/display-core';
import { EXPORT_DOWNLOAD_EVENT_NAME, type ExportDownloadPayload } from '@memberjunction/display-core/export';
import type { ComponentUtilities } from '@memberjunction/interactive-component-types';
import {
  CreateMJDisplayRegistry,
  PURE_DISPLAY_COMPONENT_NAMES,
  type DisplayComponentFn,
  type DisplayReactRuntime,
  type PureDisplayWidgetMap,
} from './mj-display-registry.js';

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
    const today = new Date().toISOString().slice(0, 10);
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
    const today = new Date().toISOString().slice(0, 10);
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
});
