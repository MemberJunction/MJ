// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createElement, createRef } from 'react';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import axe from 'axe-core';
import { DisposeLiveAnnouncer } from '@memberjunction/ui-primitives-core/core';
import type { IDatasetSchema } from '@memberjunction/display-core';
import {
  EXPORT_DOWNLOAD_EVENT_NAME,
  MJGridController,
  type ExportDownloadPayload,
} from '@memberjunction/display-core/dom';
import {
  BeforeExportEventArgs,
  CalendarDisplay,
  CardGallery,
  ChartDisplay,
  ClusterScatter,
  DataGrid,
  DisplayExportMenu,
  Exportable,
  GanttChart,
  GraphDisplay,
  HierarchyTree,
  KanbanBoard,
  MapDisplay,
  PivotTable,
  TimelineFeed,
  TreeView,
  WordCloud,
  type DisplayWidgetHandle,
} from '../index.js';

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

const SCHEMA: IDatasetSchema = {
  Name: 'Deals',
  DisplayName: 'Sales Pipeline',
  KeyFields: ['ID'],
  TitleField: 'Name',
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsKey: true, Capabilities: { DefaultVisible: false } },
    { Name: 'Name', DisplayName: 'Deal Name', DataType: 'string', SemanticRole: 'title', Sequence: 1 },
    { Name: 'Stage', DisplayName: 'Stage', DataType: 'string', SemanticRole: 'category', Sequence: 2 },
    { Name: 'Amount', DisplayName: 'Amount', DataType: 'currency', SemanticRole: 'metric', Sequence: 3 },
    { Name: 'StartDate', DisplayName: 'Start', DataType: 'date', IsDateOnly: true, Sequence: 4 },
    { Name: 'EndDate', DisplayName: 'End', DataType: 'date', IsDateOnly: true, Sequence: 5 },
    { Name: 'Won', DisplayName: 'Won', DataType: 'boolean', Sequence: 6 },
    { Name: 'SecretMargin', DisplayName: 'Secret Margin', DataType: 'number', Sequence: 7 },
  ],
};

const NOW_LOCAL = new Date();
const TODAY_ISO = `${NOW_LOCAL.getFullYear()}-${String(NOW_LOCAL.getMonth() + 1).padStart(2, '0')}-${String(NOW_LOCAL.getDate()).padStart(2, '0')}`;

const SAMPLE_ROWS = [
  {
    ID: '1',
    Name: 'Charlie Deal',
    Stage: 'Negotiation',
    Amount: 300,
    Won: true,
    StartDate: '2026-05-01',
    EndDate: '2026-05-15',
    SecretMargin: 99,
    Latitude: 40.71,
    Longitude: -74.0,
    X: 1,
    Y: 2,
    Cluster: 0,
    ParentID: null,
  },
  {
    ID: '2',
    Name: '=SUM(A1:A2)',
    Stage: 'Closed',
    Amount: 900,
    Won: false,
    StartDate: '2026-06-01',
    EndDate: '2026-06-15',
    SecretMargin: 88,
    Latitude: 37.77,
    Longitude: -122.41,
    X: 5,
    Y: 8,
    Cluster: 1,
    ParentID: '1',
  },
  {
    ID: '3',
    Name: 'Alpha Deal',
    Stage: 'Closed',
    Amount: 100,
    Won: true,
    StartDate: '2026-04-01',
    EndDate: '2026-04-10',
    SecretMargin: 77,
    Latitude: 41.88,
    Longitude: -87.63,
    X: 3,
    Y: 4,
    Cluster: 0,
    ParentID: '1',
  },
];

describe('MJ#8312 — Display Widgets & <Exportable> User-Facing Export', () => {
  const capturedDownloads: ExportDownloadPayload[] = [];
  const downloadListener = (ev: Event) => {
    capturedDownloads.push((ev as CustomEvent<ExportDownloadPayload>).detail);
  };

  afterEach(() => {
    document.removeEventListener(EXPORT_DOWNLOAD_EVENT_NAME, downloadListener);
    capturedDownloads.length = 0;
    cleanup();
    DisposeLiveAnnouncer(document);
    vi.restoreAllMocks();
  });

  function captureDownloads(): ExportDownloadPayload[] {
    capturedDownloads.length = 0;
    document.addEventListener(EXPORT_DOWNLOAD_EVENT_NAME, downloadListener);
    return capturedDownloads;
  }

  it('shows the Export control by default on all 14 L1R display widgets and hides it when ShowExport={false}', () => {
    const widgetFactories: ReadonlyArray<{
      Name: string;
      ExpectPng: boolean;
      Build: (showExport?: boolean) => ReturnType<typeof createElement>;
    }> = [
      { Name: 'DataGrid', ExpectPng: false, Build: (s) => createElement(DataGrid, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Grid', ShowExport: s }) },
      { Name: 'CardGallery', ExpectPng: false, Build: (s) => createElement(CardGallery, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Cards', ShowExport: s }) },
      { Name: 'KanbanBoard', ExpectPng: false, Build: (s) => createElement(KanbanBoard, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Kanban', ShowExport: s, Config: { columnField: 'Stage', titleField: 'Name' } }) },
      { Name: 'ChartDisplay', ExpectPng: true, Build: (s) => createElement(ChartDisplay, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Chart', ShowExport: s, Config: { categoryField: 'Stage', valueField: 'Amount', op: 'sum' } }) },
      { Name: 'PivotTable', ExpectPng: false, Build: (s) => createElement(PivotTable, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Pivot', ShowExport: s, Config: { rowFields: ['Stage'], columnFields: ['Won'], values: [{ field: 'Amount', op: 'sum' }] } }) },
      { Name: 'TimelineFeed', ExpectPng: false, Build: (s) => createElement(TimelineFeed, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Timeline', ShowExport: s, Config: { dateField: 'StartDate', titleField: 'Name' } }) },
      { Name: 'GanttChart', ExpectPng: false, Build: (s) => createElement(GanttChart, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Gantt', ShowExport: s, Config: { startDateField: 'StartDate', endDateField: 'EndDate', titleField: 'Name' } }) },
      { Name: 'CalendarDisplay', ExpectPng: false, Build: (s) => createElement(CalendarDisplay, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Calendar', ShowExport: s, Config: { startFieldName: 'StartDate', endFieldName: 'EndDate', titleField: 'Name' } }) },
      { Name: 'MapDisplay', ExpectPng: false, Build: (s) => createElement(MapDisplay, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Map', ShowExport: s, Config: { latitudeField: 'Latitude', longitudeField: 'Longitude', labelField: 'Name' } }) },
      { Name: 'ClusterScatter', ExpectPng: true, Build: (s) => createElement(ClusterScatter, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Cluster', ShowExport: s, Config: { xField: 'X', yField: 'Y', labelField: 'Name', clusterField: 'Cluster' } }) },
      { Name: 'WordCloud', ExpectPng: false, Build: (s) => createElement(WordCloud, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'WordCloud', ShowExport: s, Config: { fieldName: 'Stage' } }) },
      { Name: 'GraphDisplay', ExpectPng: false, Build: (s) => createElement(GraphDisplay, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Graph', ShowExport: s, Nodes: [{ ID: '1', Label: 'A' }, { ID: '2', Label: 'B' }], Edges: [{ ID: 'e1', SourceID: '1', TargetID: '2' }] }) },
      { Name: 'HierarchyTree', ExpectPng: false, Build: (s) => createElement(HierarchyTree, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Hierarchy', ShowExport: s, Config: { parentIdField: 'ParentID', labelField: 'Name' } }) },
      { Name: 'TreeView', ExpectPng: false, Build: (s) => createElement(TreeView, { Data: SAMPLE_ROWS, Schema: SCHEMA, AriaLabel: 'Tree', ShowExport: s, ParentField: 'ParentID', NameField: 'Name' }) },
    ];

    for (const w of widgetFactories) {
      // Default: export control present with CSV + Excel (plus PNG for charts)
      const onView = render(w.Build(undefined));
      const trigger = onView.container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]');
      expect(trigger, `${w.Name} missing export trigger`).not.toBeNull();
      fireEvent.click(trigger!);
      expect(onView.container.querySelector('[data-testid="mj-export-csv"]'), `${w.Name} missing CSV item`).not.toBeNull();
      expect(onView.container.querySelector('[data-testid="mj-export-xlsx"]'), `${w.Name} missing Excel item`).not.toBeNull();
      if (w.ExpectPng) {
        expect(onView.container.querySelector('[data-testid="mj-export-png"]'), `${w.Name} missing PNG item`).not.toBeNull();
      } else {
        expect(onView.container.querySelector('[data-testid="mj-export-png"]'), `${w.Name} unexpected PNG item`).toBeNull();
      }
      onView.unmount();

      // Switched off: ShowExport={false} omits the control completely
      const offView = render(w.Build(false));
      expect(offView.container.querySelector('[data-testid="mj-export-trigger"]'), `${w.Name} should hide export when ShowExport={false}`).toBeNull();
      offView.unmount();
    }
  });

  it('DataGrid CSV and Excel downloads reflect visible column order, active sort, active filter, typed Excel cells, formula escaping, and title+date filename', async () => {
    const downloads = captureDownloads();
    const gridRef = createRef<DisplayWidgetHandle>();

    const { container } = render(
      createElement(DataGrid, {
        ref: gridRef,
        Data: SAMPLE_ROWS,
        Schema: SCHEMA,
        DeniedFields: ['SecretMargin'],
        Sort: [{ field: 'Amount', direction: 'desc' }],
        ExportTitle: 'Q4 Deals Report',
        AriaLabel: 'Q4 Deals Grid',
      }),
    );

    // Apply a filter excluding "Charlie Deal" -> leaves "=SUM(A1:A2)" (Amount 900) and "Alpha Deal" (Amount 100)
    act(() => {
      gridRef.current?.Filter((rec) => rec['Stage'] === 'Closed');
    });

    // Download CSV
    fireEvent.click(container.querySelector('[data-testid="mj-export-trigger"]')!);
    fireEvent.click(container.querySelector('[data-testid="mj-export-csv"]')!);

    await waitFor(() => expect(downloads).toHaveLength(1));
    const csvDownload = downloads[0]!;
    expect(csvDownload.FileName).toBe(`Q4-Deals-Report-${TODAY_ISO}.csv`);
    expect(csvDownload.MimeType).toBe('text/csv;charset=utf-8');
    const csvText = await readBlobText(csvDownload.Content);
    const csvLines = csvText.split('\n');

    // Visible columns match the rendered grid column order:
    // Capabilities.DefaultVisible: false (`ID`) and FLS-denied (`SecretMargin`) are excluded!
    const renderedHeaders = Array.from(container.querySelectorAll('thead th[data-field]')).map(
      (th) => th.querySelector('span')?.textContent ?? '',
    );
    expect(renderedHeaders).toEqual(['Deal Name', 'Stage', 'Amount', 'Start', 'End', 'Won']);
    expect(csvLines[0]).toBe('Deal Name,Stage,Amount,Start,End,Won');
    expect(csvLines).toHaveLength(3); // 1 header + 2 filtered rows
    // Sorted by Amount DESC: 900 (=SUM formula escaped) comes BEFORE 100 (Alpha Deal)
    expect(csvLines[1]).toBe("'=SUM(A1:A2),Closed,900,2026-06-01,2026-06-15,false");
    expect(csvLines[2]).toBe('Alpha Deal,Closed,100,2026-04-01,2026-04-10,true');
    expect(csvText).not.toContain('Charlie Deal');
    expect(csvText).not.toContain('SecretMargin');

    // Download Excel (.xlsx)
    fireEvent.click(container.querySelector('[data-testid="mj-export-trigger"]')!);
    fireEvent.click(container.querySelector('[data-testid="mj-export-xlsx"]')!);

    await waitFor(() => expect(downloads).toHaveLength(2));
    const xlsxDownload = downloads[1]!;
    expect(xlsxDownload.FileName).toBe(`Q4-Deals-Report-${TODAY_ISO}.xlsx`);
    expect(xlsxDownload.MimeType).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    const xlsxBytes = await readBlobBytes(xlsxDownload.Content);
    const sheetXml = readStoredZipSheetXml(xlsxBytes);

    // Ordered visible columns on row 1 (A=Deal Name, B=Stage, C=Amount, D=Start, E=End, F=Won)
    expect(sheetXml).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Deal Name</t></is></c>');
    expect(sheetXml).toContain('<c r="C1" s="1" t="inlineStr"><is><t xml:space="preserve">Amount</t></is></c>');
    // Row 2 (Amount 900 first): formula-escaped string, typed currency number, typed date, boolean false
    expect(sheetXml).toContain('<c r="A2" t="inlineStr"><is><t xml:space="preserve">&apos;=SUM(A1:A2)</t></is></c>');
    expect(sheetXml).toContain('<c r="C2" t="n" s="4"><v>900</v></c>');
    expect(sheetXml).toContain('<c r="F2" t="b"><v>0</v></c>');
    // Row 3 (Amount 100 second): typed currency number, boolean true
    expect(sheetXml).toContain('<c r="A3" t="inlineStr"><is><t xml:space="preserve">Alpha Deal</t></is></c>');
    expect(sheetXml).toContain('<c r="C3" t="n" s="4"><v>100</v></c>');
    expect(sheetXml).toContain('<c r="F3" t="b"><v>1</v></c>');
    expect(sheetXml).not.toContain('Charlie Deal');
    expect(sheetXml).not.toContain('SecretMargin');
  });

  it('ChartDisplay downloads a valid PNG image named from widget title and date', async () => {
    const downloads = captureDownloads();

    const { container } = render(
      createElement(ChartDisplay, {
        Data: SAMPLE_ROWS,
        Schema: SCHEMA,
        ExportTitle: 'Stage Revenue Chart',
        AriaLabel: 'Stage Revenue',
        Config: { categoryField: 'Stage', valueField: 'Amount', op: 'sum' },
      }),
    );

    fireEvent.click(container.querySelector('[data-testid="mj-export-trigger"]')!);
    fireEvent.click(container.querySelector('[data-testid="mj-export-png"]')!);

    await waitFor(() => expect(downloads).toHaveLength(1));
    const pngDownload = downloads[0]!;
    expect(pngDownload.FileName).toBe(`Stage-Revenue-Chart-${TODAY_ISO}.png`);
    expect(pngDownload.MimeType).toBe('image/png');
    const pngBytes = await readBlobBytes(pngDownload.Content);
    // PNG magic signature: 89 50 4E 47 0D 0A 1A 0A
    expect(Array.from(pngBytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  });

  it('<Exportable> exports static Rows, sync GetRows, async GetRows with user Note, chart PNG, overlay/toolbar placements, and passes axe-core', async () => {
    const downloads = captureDownloads();

    // 1. Static Rows + Columns + toolbar placement
    const staticView = render(
      createElement(
        Exportable,
        {
          Id: 'hand-table',
          Label: 'Custom Metrics',
          Kind: 'table',
          Placement: 'toolbar',
          Rows: [
            { Metric: '=1+1', Value: 42.5, Active: true },
            { Metric: 'Conversion', Value: 0.75, Active: false },
          ],
          Columns: [
            { Name: 'Metric', Header: 'Metric Name', Type: 'string' },
            { Name: 'Value', Header: 'Metric Value', Type: 'number' },
            { Name: 'Active', Header: 'Active Flag', Type: 'boolean' },
          ],
        },
        createElement('table', null, createElement('tbody', null, createElement('tr', null, createElement('td', null, 'Custom')))),
      ),
    );

    expect(staticView.container.querySelector('[data-testid="mj-exportable-toolbar"]')).not.toBeNull();
    const axeRes = await axe.run(staticView.container, {
      rules: { 'color-contrast': { enabled: false }, region: { enabled: false }, 'landmark-one-main': { enabled: false }, 'page-has-heading-one': { enabled: false }, bypass: { enabled: false } },
    });
    expect(axeRes.violations).toEqual([]);

    fireEvent.click(staticView.container.querySelector('[data-testid="mj-export-trigger"]')!);
    fireEvent.click(staticView.container.querySelector('[data-testid="mj-export-csv"]')!);
    await waitFor(() => expect(downloads).toHaveLength(1));
    expect(downloads[0]!.FileName).toBe(`Custom-Metrics-${TODAY_ISO}.csv`);
    expect(await readBlobText(downloads[0]!.Content)).toBe("Metric Name,Metric Value,Active Flag\n'=1+1,42.5,true\nConversion,0.75,false");

    fireEvent.click(staticView.container.querySelector('[data-testid="mj-export-trigger"]')!);
    fireEvent.click(staticView.container.querySelector('[data-testid="mj-export-xlsx"]')!);
    await waitFor(() => expect(downloads).toHaveLength(2));
    const staticSheet = readStoredZipSheetXml(await readBlobBytes(downloads[1]!.Content));
    expect(staticSheet).toContain('<c r="A2" t="inlineStr"><is><t xml:space="preserve">&apos;=1+1</t></is></c>');
    expect(staticSheet).toContain('<c r="B2" t="n"><v>42.5</v></c>');
    expect(staticSheet).toContain('<c r="C2" t="b"><v>1</v></c>');
    staticView.unmount();

    // 2. Sync GetRows
    const syncGetRows = vi.fn(() => [{ Region: 'West', Total: 500 }]);
    const syncView = render(
      createElement(
        Exportable,
        {
          Id: 'sync-table',
          Label: 'Sync Table',
          Kind: 'table',
          GetRows: syncGetRows,
          Columns: [
            { Name: 'Region', Header: 'Region', Type: 'string' },
            { Name: 'Total', Header: 'Total', Type: 'currency' },
          ],
        },
        createElement('div', null, 'Sync UI'),
      ),
    );
    fireEvent.click(syncView.container.querySelector('[data-testid="mj-export-trigger"]')!);
    fireEvent.click(syncView.container.querySelector('[data-testid="mj-export-csv"]')!);
    await waitFor(() => expect(downloads).toHaveLength(3));
    expect(syncGetRows).toHaveBeenCalledTimes(1);
    expect(await readBlobText(downloads[2]!.Content)).toBe('Region,Total\nWest,500');
    syncView.unmount();

    // 3. Async GetRows returning { Rows, Note } + overlay placement
    const asyncView = render(
      createElement(
        Exportable,
        {
          Id: 'async-table',
          Label: 'Async Report',
          Kind: 'table',
          Placement: 'overlay',
          GetRows: async () => ({
            Rows: [{ Quarter: 'Q1', Revenue: 120000 }],
            Note: 'Showing aggregated summary rows for fiscal year 2026.',
          }),
          Columns: [
            { Name: 'Quarter', Header: 'Quarter', Type: 'string' },
            { Name: 'Revenue', Header: 'Revenue', Type: 'currency' },
          ],
        },
        createElement('div', null, 'Async UI'),
      ),
    );
    expect(asyncView.container.querySelector('[data-testid="mj-exportable-overlay"]')).not.toBeNull();
    fireEvent.click(asyncView.container.querySelector('[data-testid="mj-export-trigger"]')!);
    fireEvent.click(asyncView.container.querySelector('[data-testid="mj-export-csv"]')!);
    await waitFor(() => expect(downloads).toHaveLength(4));
    expect(await readBlobText(downloads[3]!.Content)).toBe('Quarter,Revenue\nQ1,120000');
    await waitFor(() => {
      const notice = asyncView.container.querySelector('[data-testid="mj-export-notice"]');
      expect(notice?.textContent).toContain('Showing aggregated summary rows for fiscal year 2026.');
    });
    asyncView.unmount();

    // 4. Kind="chart" PNG via async GetImage
    const pngSignatureBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const getImageSpy = vi.fn(async () => new Blob([pngSignatureBytes], { type: 'image/png' }));
    const chartView = render(
      createElement(
        Exportable,
        {
          Id: 'custom-svg-chart',
          Label: 'Custom Funnel',
          Kind: 'chart',
          Placement: 'overlay',
          GetImage: getImageSpy,
        },
        createElement('svg', { width: 320, height: 200 }),
      ),
    );
    fireEvent.click(chartView.container.querySelector('[data-testid="mj-export-trigger"]')!);
    expect(chartView.container.querySelector('[data-testid="mj-export-png"]')).not.toBeNull();
    expect(chartView.container.querySelector('[data-testid="mj-export-csv"]')).toBeNull();
    fireEvent.click(chartView.container.querySelector('[data-testid="mj-export-png"]')!);
    await waitFor(() => expect(downloads).toHaveLength(5));
    expect(getImageSpy).toHaveBeenCalledTimes(1);
    expect(downloads[4]!.FileName).toBe(`Custom-Funnel-${TODAY_ISO}.png`);
    expect(downloads[4]!.MimeType).toBe('image/png');
    const exportedPngBytes = await readBlobBytes(downloads[4]!.Content);
    expect(Array.from(exportedPngBytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    chartView.unmount();
  });

  it('exports ALL rows from a paged real AG Grid (including ref.Export) and omits expanded detail rows (__mjDetailForKey)', async () => {
    // 1. Real AG Grid (UseSemanticTable: false) with 60 rows paged at 25/page + 3 expanded detail rows
    const host = document.createElement('div');
    document.body.appendChild(host);
    const sixtyRows = Array.from({ length: 60 }, (_, i) => ({
      ID: `row-${i + 1}`,
      Name: `Account ${i + 1}`,
      Amount: (i + 1) * 100,
    }));
    const gridCtrl = new MJGridController({
      Container: host,
      UseSemanticTable: false,
      Records: sixtyRows,
      KeyField: 'ID',
      RowExpandable: true,
      Slots: { RenderDetailRow: (slot, rec) => { slot.textContent = String(rec['Name'] ?? ''); } },
      Config: { showPager: true, pageSize: 25 },
      Page: 1,
      PageSize: 25,
    });
    // Expand 3 rows so AG Grid rowData includes __mjDetailForKey detail rows
    gridCtrl.ToggleRowExpand('row-1');
    gridCtrl.ToggleRowExpand('row-2');
    gridCtrl.ToggleRowExpand('row-3');

    const snapshot = gridCtrl.GetExportSnapshot();
    expect(snapshot.Rows).toHaveLength(60);
    expect(snapshot.Rows.every((r) => !('__mjDetailForKey' in r) && typeof r['Name'] === 'string')).toBe(true);

    // Imperative Export('csv') also returns all 60 rows with zero blank lines
    const csvLines = gridCtrl.Export('csv').split('\n');
    expect(csvLines).toHaveLength(61); // 1 header + 60 data rows
    expect(csvLines.some((line) => /^,+$/.test(line))).toBe(false);
    gridCtrl.Destroy();
    host.remove();

    // 2. React <DataGrid> paged 1-25 of 60 downloads all 60 rows via Export menu & ref.Export('csv')
    const downloads = captureDownloads();
    const gridRef = createRef<DisplayWidgetHandle>();
    const view = render(
      createElement(DataGrid, {
        ref: gridRef,
        Data: sixtyRows,
        Page: 1,
        PageSize: 25,
        Config: { showPager: true, pageSize: 25 },
        ExportTitle: 'Paged Accounts',
        AriaLabel: 'Paged Accounts',
      }),
    );
    expect(gridRef.current?.Export('csv').split('\n')).toHaveLength(61);

    fireEvent.click(view.container.querySelector('[data-testid="mj-export-trigger"]')!);
    fireEvent.click(view.container.querySelector('[data-testid="mj-export-csv"]')!);
    await waitFor(() => expect(downloads).toHaveLength(1));
    const downloadedCsv = await readBlobText(downloads[0]!.Content);
    expect(downloadedCsv.split('\n')).toHaveLength(61);
    view.unmount();
  });

  it('fires OnBeforeExport for CSV, Excel, AND PNG on widgets and blocks all three when canceled', async () => {
    const downloads = captureDownloads();
    const seenFormats: string[] = [];
    const onBeforeExport = vi.fn((args: BeforeExportEventArgs) => {
      seenFormats.push(args.Format);
      args.Cancel = true;
      args.CancelReason = `Blocked ${args.Format}`;
    });

    const { container } = render(
      createElement(ChartDisplay, {
        Data: SAMPLE_ROWS,
        Schema: SCHEMA,
        AriaLabel: 'Guarded Chart',
        Config: { categoryField: 'Stage', valueField: 'Amount', op: 'sum' },
        OnBeforeExport: onBeforeExport,
      }),
    );

    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!;
    for (const fmt of ['csv', 'xlsx', 'png'] as const) {
      fireEvent.click(trigger);
      fireEvent.click(container.querySelector(`[data-testid="mj-export-${fmt}"]`)!);
      await waitFor(() => expect(trigger.getAttribute('aria-disabled')).toBeNull());
    }

    await waitFor(() => expect(seenFormats).toEqual(['csv', 'xlsx', 'png']));
    expect(downloads).toHaveLength(0);
  });

  it('shows an error notice instead of doing nothing when PNG export is requested on a chart switched to View as table, and rasterizes SVG data URLs / <?xml SVG in Exportable', async () => {
    const downloads = captureDownloads();

    // 1. Chart switched to "View as table" -> PNG shows user-facing error notice
    const chartView = render(
      createElement(ChartDisplay, {
        Data: SAMPLE_ROWS,
        Schema: SCHEMA,
        AriaLabel: 'Toggle Chart',
        Config: { categoryField: 'Stage', valueField: 'Amount', op: 'sum' },
      }),
    );
    const toggleBtn = chartView.container.querySelector<HTMLButtonElement>('[data-mj-table-toggle="true"]');
    expect(toggleBtn).not.toBeNull();
    fireEvent.click(toggleBtn!);

    fireEvent.click(chartView.container.querySelector('[data-testid="mj-export-trigger"]')!);
    fireEvent.click(chartView.container.querySelector('[data-testid="mj-export-png"]')!);

    await waitFor(() => {
      expect(chartView.container.querySelector('[data-testid="mj-export-notice"]')?.textContent).toContain(
        'Image export is not available in the current view.',
      );
    });
    expect(downloads).toHaveLength(0);
    chartView.unmount();

    // 2. <Exportable> with base64 SVG data URL & <?xml SVG string both produce real PNG bytes
    const svgText = '<?xml version="1.0" encoding="UTF-8"?><svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="blue"/></svg>';
    const svgDataUrl = `data:image/svg+xml;base64,${Buffer.from(svgText, 'utf8').toString('base64')}`;

    const expView = render(
      createElement(
        Exportable,
        {
          Id: 'svg-url-chart',
          Label: 'SVG Data URL Chart',
          Kind: 'chart',
          GetImage: () => svgDataUrl,
        },
        createElement('div', null, 'Chart'),
      ),
    );
    fireEvent.click(expView.container.querySelector('[data-testid="mj-export-trigger"]')!);
    fireEvent.click(expView.container.querySelector('[data-testid="mj-export-png"]')!);
    await waitFor(() => expect(downloads).toHaveLength(1));
    const pngBytes = await readBlobBytes(downloads[0]!.Content);
    expect(Array.from(pngBytes.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    expView.unmount();
  });

  it('implements complete WCAG 2.1 AA keyboard navigation and focus retention in DisplayExportMenu', async () => {
    let resolveExport!: () => void;
    const onExport = vi.fn(() => new Promise<void>((res) => { resolveExport = res; }));

    const { container } = render(
      createElement(DisplayExportMenu, {
        Id: 'kb-menu',
        Label: 'Keyboard Report',
        Formats: ['csv', 'xlsx', 'png'],
        OnExport: onExport,
      }),
    );

    const trigger = container.querySelector<HTMLButtonElement>('[data-testid="mj-export-trigger"]')!;
    trigger.focus();

    // ArrowDown opens menu and moves focus to first menuitem
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    const csvItem = container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!;
    const xlsxItem = container.querySelector<HTMLButtonElement>('[data-testid="mj-export-xlsx"]')!;
    const pngItem = container.querySelector<HTMLButtonElement>('[data-testid="mj-export-png"]')!;
    expect(document.activeElement).toBe(csvItem);

    // ArrowDown / ArrowUp / End / Home navigation
    fireEvent.keyDown(csvItem, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(xlsxItem);
    fireEvent.keyDown(xlsxItem, { key: 'End' });
    expect(document.activeElement).toBe(pngItem);
    fireEvent.keyDown(pngItem, { key: 'Home' });
    expect(document.activeElement).toBe(csvItem);
    fireEvent.keyDown(csvItem, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(pngItem);

    // Returning focus to trigger while open: ArrowDown focuses first, ArrowUp focuses last
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(csvItem);
    trigger.focus();
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(pngItem);

    // Tab closes menu cleanly without trapping focus
    fireEvent.keyDown(pngItem, { key: 'Tab' });
    expect(container.querySelector('[data-testid="mj-export-menu"]')).toBeNull();

    // Selecting an async export uses aria-disabled (not disabled) and keeps focus on trigger
    fireEvent.click(trigger);
    const activeCsv = container.querySelector<HTMLButtonElement>('[data-testid="mj-export-csv"]')!;
    fireEvent.click(activeCsv);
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

  it('keeps export menu z-index strictly above MapDisplay toolbar z-index', () => {
    const exportCss = readFileSync(
      resolve(import.meta.dirname, '../../../display-core/styles/widgets/export-menu.css'),
      'utf8',
    );
    const mapCss = readFileSync(
      resolve(import.meta.dirname, '../../../display-core/styles/widgets/map.css'),
      'utf8',
    );
    const mapToolbarZ = Number(mapCss.match(/\.mj-map-toolbar[\s\S]*?z-index:\s*(\d+)/)?.[1] ?? 0);
    const dropdownZ = Number(exportCss.match(/\.mj-export-dropdown[\s\S]*?z-index:\s*(\d+)/)?.[1] ?? 0);
    const slotZ = Number(exportCss.match(/\.mj-display-export-slot[\s\S]*?z-index:\s*(\d+)/)?.[1] ?? 0);
    expect(mapToolbarZ).toBeGreaterThan(0);
    expect(dropdownZ).toBeGreaterThan(mapToolbarZ);
    expect(slotZ).toBeGreaterThan(mapToolbarZ);
  });
});
