// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IDatasetSchema } from '../../types/dataset-schema.js';
import {
  CoerceImageResultToPngBlob,
  EXPORT_DOWNLOAD_EVENT_NAME,
  ExecuteImageExportDownload,
  ExecuteTabularExportDownload,
  ExtractLegendItemsFromContainer,
  RasterizeSvgElementToPngBlob,
  type ExportDownloadPayload,
} from '../dom-export.js';
import { MJChartController } from '../chart.controller.js';
import { MJGanttController } from '../gantt.controller.js';
import { MJGraphController } from '../graph.controller.js';
import { MJHierarchyController } from '../hierarchy.controller.js';
import { MJPivotController } from '../pivot.controller.js';
import { MJTreeController } from '../tree.controller.js';

const PNG_MAGIC = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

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

function createMockCanvasEnv(options: {
  FailImageLoad?: boolean;
  FailCanvasEncode?: boolean;
  OnSvgDataUrl?: (dataUrl: string) => void;
  OnFillRect?: (fillStyle: string, x: number, y: number, w: number, h: number) => void;
  OnFillText?: (text: string, x: number, y: number) => void;
}) {
  const realCreateElement = document.createElement.bind(document);
  const fakePngBytes = new Uint8Array([...PNG_MAGIC, 0x00, 0x01, 0x02]);
  const fillCalls: Array<{ FillStyle: string; X: number; Y: number; W: number; H: number }> = [];
  const textCalls: Array<{ Text: string; X: number; Y: number }> = [];

  const mockCtx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textBaseline: 'alphabetic',
    textAlign: 'left',
    save: vi.fn(),
    restore: vi.fn(),
    scale: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    drawImage: vi.fn(),
    measureText: vi.fn((text: string) => ({ width: text.length * 7 })),
    fillRect: vi.fn((x: number, y: number, w: number, h: number) => {
      fillCalls.push({ FillStyle: String(mockCtx.fillStyle), X: x, Y: y, W: w, H: h });
      options.OnFillRect?.(String(mockCtx.fillStyle), x, y, w, h);
    }),
    fillText: vi.fn((text: string, x: number, y: number) => {
      textCalls.push({ Text: text, X: x, Y: y });
      options.OnFillText?.(text, x, y);
    }),
  };

  vi.spyOn(document, 'createElement').mockImplementation(((tagName: string, opts?: ElementCreationOptions) => {
    const el = realCreateElement(tagName, opts);
    if (tagName.toLowerCase() === 'canvas') {
      const canvas = el as HTMLCanvasElement;
      canvas.getContext = vi.fn(() => mockCtx as unknown as CanvasRenderingContext2D) as HTMLCanvasElement['getContext'];
      canvas.toBlob = vi.fn((cb: BlobCallback) => {
        if (options.FailCanvasEncode) {
          cb(null);
          return;
        }
        cb(new Blob([fakePngBytes], { type: 'image/png' }));
      });
      canvas.toDataURL = vi.fn(() => {
        if (options.FailCanvasEncode) {
          throw new Error('SecurityError: tainted canvas');
        }
        return 'data:image/png;base64,iVBORw0KGgo=';
      });
    }
    return el;
  }) as typeof document.createElement);

  const OrigImage = window.Image;
  class MockImage {
    public onload: (() => void) | null = null;
    public onerror: (() => void) | null = null;
    private _src = '';
    public get src(): string {
      return this._src;
    }
    public set src(value: string) {
      this._src = value;
      options.OnSvgDataUrl?.(value);
      queueMicrotask(() => {
        if (options.FailImageLoad) {
          this.onerror?.();
        } else {
          this.onload?.();
        }
      });
    }
  }
  Object.defineProperty(window, 'Image', { value: MockImage, configurable: true, writable: true });

  return {
    MockCtx: mockCtx,
    FillCalls: fillCalls,
    TextCalls: textCalls,
    RestoreImage: () => {
      Object.defineProperty(window, 'Image', { value: OrigImage, configurable: true, writable: true });
    },
  };
}

describe('MJ#8312 — DOM Export (PNG computed styles, legend, errors, BOM) & Controller Snapshots', () => {
  let restoreImage: (() => void) | null = null;

  afterEach(() => {
    restoreImage?.();
    restoreImage = null;
    document.body.innerHTML = '';
    vi.restoreAllMocks();
  });

  it('inlines resolved computed SVG styles, normalizes pattern url(#id), paints background, and draws HTML legend on PNG canvas', async () => {
    let capturedSvgDataUrl = '';
    const env = createMockCanvasEnv({
      OnSvgDataUrl: (url) => {
        capturedSvgDataUrl = url;
      },
    });
    restoreImage = env.RestoreImage;

    const host = document.createElement('div');
    host.style.backgroundColor = 'rgb(250, 250, 252)';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'mj-chart-svg');
    svg.setAttribute('viewBox', '0 0 400 200');
    const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    rect.setAttribute('fill', 'var(--mj-chart-series-1)');
    rect.setAttribute('class', 'mj-chart-area-fill');
    const patOverlay = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    patOverlay.setAttribute('fill', 'url(#chart-pat-0)');
    svg.appendChild(rect);
    svg.appendChild(patOverlay);
    host.appendChild(svg);

    const legend = document.createElement('div');
    legend.setAttribute('data-mj-chart-legend', 'true');
    legend.className = 'mj-chart-legend';
    const btn1 = document.createElement('button');
    btn1.className = 'mj-chart-legend-btn';
    const sw1 = document.createElement('span');
    sw1.className = 'mj-chart-swatch';
    sw1.style.backgroundColor = 'rgb(37, 99, 235)';
    const lbl1 = document.createElement('span');
    lbl1.textContent = 'Revenue';
    btn1.append(sw1, lbl1);
    legend.appendChild(btn1);
    host.appendChild(legend);
    document.body.appendChild(host);

    const origGetComputedStyle = window.getComputedStyle.bind(window);
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
      const base = origGetComputedStyle(el);
      if (el === rect) {
        return {
          ...base,
          getPropertyValue: (prop: string) => {
            if (prop === 'fill') return 'rgb(37, 99, 235)';
            if (prop === 'fill-opacity') return '0.16';
            if (prop === 'stroke') return 'rgb(29, 78, 216)';
            return base.getPropertyValue(prop);
          },
        } as unknown as CSSStyleDeclaration;
      }
      if (el === patOverlay) {
        return {
          ...base,
          getPropertyValue: (prop: string) => {
            if (prop === 'fill') return 'url("http://localhost:4200/dashboard#chart-pat-0")';
            return base.getPropertyValue(prop);
          },
        } as unknown as CSSStyleDeclaration;
      }
      return base;
    });

    const legendItems = ExtractLegendItemsFromContainer(host);
    expect(legendItems).toEqual([
      { Label: 'Revenue', Color: 'rgb(37, 99, 235)', LineStyle: false, Muted: false },
    ]);

    const blob = await CoerceImageResultToPngBlob(host, document);
    expect(blob).not.toBeNull();
    const bytes = await readBlobBytes(blob!);
    expect(Array.from(bytes.subarray(0, 8))).toEqual(PNG_MAGIC);

    // Serialized SVG data URL must have resolved rgb() color, fill-opacity, normalized local url(#id), and zero raw var(--mj-...)
    const decodedSvg = decodeURIComponent(capturedSvgDataUrl.replace('data:image/svg+xml;charset=utf-8,', ''));
    expect(decodedSvg).toContain('rgb(37, 99, 235)');
    expect(decodedSvg).toContain('fill-opacity: 0.16');
    expect(decodedSvg).toContain('url(#chart-pat-0)');
    expect(decodedSvg).not.toContain('var(--mj-chart-series-1)');
    expect(decodedSvg).not.toContain('http://localhost:4200');

    // Background painted on canvas & HTML legend rendered below chart
    expect(env.FillCalls.some((c) => c.FillStyle === 'rgb(250, 250, 252)' && c.W === 400 && c.H > 200)).toBe(true);
    expect(env.TextCalls.some((t) => t.Text === 'Revenue' && t.Y > 200)).toBe(true);
  });

  it('rasterizes base64 SVG data URLs and <?xml ...?> SVG strings into real PNG bytes instead of saving SVG', async () => {
    const env = createMockCanvasEnv({});
    restoreImage = env.RestoreImage;

    const rawSvg = '<?xml version="1.0" encoding="UTF-8"?><!-- chart --><svg xmlns="http://www.w3.org/2000/svg" width="120" height="60"><rect width="120" height="60" fill="#2563eb"/></svg>';
    const base64SvgUrl = `data:image/svg+xml;base64,${Buffer.from(rawSvg, 'utf8').toString('base64')}`;

    const fromDataUrl = await CoerceImageResultToPngBlob(base64SvgUrl, document);
    expect(fromDataUrl).not.toBeNull();
    expect(fromDataUrl!.type).toBe('image/png');
    const dataUrlBytes = await readBlobBytes(fromDataUrl!);
    expect(Array.from(dataUrlBytes.subarray(0, 8))).toEqual(PNG_MAGIC);
    expect(new TextDecoder().decode(dataUrlBytes)).not.toContain('<svg');

    const fromXmlSvg = await CoerceImageResultToPngBlob(rawSvg, document);
    expect(fromXmlSvg).not.toBeNull();
    expect(Array.from((await readBlobBytes(fromXmlSvg!)).subarray(0, 8))).toEqual(PNG_MAGIC);
  });

  it('throws descriptive errors instead of silently doing nothing or downloading 1x1 PNG when SVG load, canvas encode, or visual fails', async () => {
    await expect(ExecuteImageExportDownload(document, null, 'Empty')).rejects.toThrow(
      'Image export is not available in the current view.',
    );

    const failImgEnv = createMockCanvasEnv({ FailImageLoad: true });
    restoreImage = failImgEnv.RestoreImage;
    const svg1 = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg1.setAttribute('width', '100');
    svg1.setAttribute('height', '100');
    await expect(RasterizeSvgElementToPngBlob(svg1)).rejects.toThrow('Failed to load SVG image for PNG export.');

    failImgEnv.RestoreImage();
    vi.restoreAllMocks();

    const failCanvasEnv = createMockCanvasEnv({ FailCanvasEncode: true });
    restoreImage = failCanvasEnv.RestoreImage;
    const svg2 = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg2.setAttribute('width', '100');
    svg2.setAttribute('height', '100');
    await expect(RasterizeSvgElementToPngBlob(svg2)).rejects.toThrow('Failed to encode PNG image from canvas.');
  });

  it('prepends UTF-8 BOM (0xEF 0xBB 0xBF) on downloaded CSV Blobs for Excel UTF-8 compatibility', async () => {
    const downloads: ExportDownloadPayload[] = [];
    const onDownload = (ev: Event) => downloads.push((ev as CustomEvent<ExportDownloadPayload>).detail);
    document.addEventListener(EXPORT_DOWNLOAD_EVENT_NAME, onDownload);
    try {
      ExecuteTabularExportDownload(
        document,
        'csv',
        {
          Columns: [{ Name: 'Title', Header: 'Title', Type: 'string' }],
          Rows: [{ Title: 'Résumé — 売上' }],
        },
        'Résumé',
        new Date(2026, 4, 15),
      );
      expect(downloads).toHaveLength(1);
      expect(downloads[0]!.FileName).toBe('Résumé-2026-05-15.csv');
      const rawBytes = await readBlobBytes(downloads[0]!.Content);
      expect(Array.from(rawBytes.subarray(0, 3))).toEqual([0xef, 0xbb, 0xbf]);
      const decoded = new TextDecoder('utf-8').decode(rawBytes);
      expect(decoded).toBe('Title\nRésumé — 売上');
    } finally {
      document.removeEventListener(EXPORT_DOWNLOAD_EVENT_NAME, onDownload);
    }
  });

  it('exports local calendar dates in GanttChart (no UTC shift) and supports GetExportSnapshotForRecords', () => {
    const gantt = new MJGanttController({
      Records: [
        { ID: 't1', Name: 'Kickoff', StartDate: '2026-01-01', EndDate: '2026-01-05', Progress: 50, Assignee: 'Alice' },
      ],
      Config: { startDateField: 'StartDate', endDateField: 'EndDate', titleField: 'Name', progressField: 'Progress', assigneeField: 'Assignee' },
    });
    const snap = gantt.GetExportSnapshot();
    expect(snap.Rows).toHaveLength(1);
    expect(snap.Rows[0]!['StartDate']).toBe('2026-01-01');
    expect(snap.Rows[0]!['EndDate']).toBe('2026-01-05');

    const extraSnap = gantt.GetExportSnapshotForRecords([
      { ID: 't1', Name: 'Kickoff', StartDate: '2026-01-01', EndDate: '2026-01-05' },
      { ID: 't2', Name: 'Launch', StartDate: '2026-02-10', EndDate: '2026-02-20' },
    ]);
    expect(extraSnap.Rows.map((r) => [r['ID'], r['StartDate'], r['EndDate']])).toEqual([
      ['t1', '2026-01-01', '2026-01-05'],
      ['t2', '2026-02-10', '2026-02-20'],
    ]);
    gantt.Destroy();
  });

  it('exports GraphDisplay explicit Nodes/Edges, keeps all visible nodes in TreeView/HierarchyTree during search highlight, and returns null ExportImageBlob in chart table view', async () => {
    // 1. GraphDisplay given explicit Nodes + Edges (empty Records)
    const graph = new MJGraphController({
      Records: [],
      Nodes: [
        { ID: 'n1', Label: 'Alpha Service', Category: 'Core', Weight: 5 },
        { ID: 'n2', Label: 'Beta Service', Category: 'Edge', Weight: 2 },
      ],
      Edges: [{ ID: 'e1', SourceID: 'n1', TargetID: 'n2', Label: 'calls' }],
    });
    const graphSnap = graph.GetExportSnapshot();
    expect(graphSnap.Rows).toHaveLength(2);
    expect(graphSnap.Rows.map((r) => [r['ID'], r['Label'], r['Degree']])).toEqual([
      ['n1', 'Alpha Service', 1],
      ['n2', 'Beta Service', 1],
    ]);
    graph.ToggleCategory('Edge');
    expect(graph.GetExportSnapshot().Rows.map((r) => r['ID'])).toEqual(['n1']);
    graph.Destroy();

    // 2. TreeView & HierarchyTree search only highlights, so all 4 visible nodes stay in export
    const treeSchema: IDatasetSchema = {
      Name: 'Regions',
      DisplayName: 'Regions',
      KeyFields: ['ID'],
      TitleField: 'Name',
      Fields: [
        { Name: 'ID', DisplayName: 'ID', DataType: 'string', IsKey: true },
        { Name: 'Name', DisplayName: 'Name', DataType: 'string' },
        { Name: 'ParentID', DisplayName: 'Parent', DataType: 'string' },
      ],
    };
    const treeRows = [
      { ID: '1', Name: 'Global', ParentID: null },
      { ID: '2', Name: 'East US', ParentID: '1' },
      { ID: '3', Name: 'East EU', ParentID: '1' },
      { ID: '4', Name: 'West US', ParentID: '1' },
    ];

    const tree = new MJTreeController({ Records: treeRows, Schema: treeSchema });
    tree.SetSearchQuery('east');
    expect(tree.GetExportSnapshot().Rows).toHaveLength(4);
    tree.Destroy();

    const hier = new MJHierarchyController({ Records: treeRows, Schema: treeSchema });
    hier.SetSearchQuery('east');
    expect(hier.GetExportSnapshot().Rows).toHaveLength(4);
    hier.Destroy();

    // 3. PivotTable & ChartDisplay GetExportSnapshotForRecords
    const pivot = new MJPivotController({
      Records: [{ Status: 'Active', Value: 10 }],
      Config: { rowFields: ['Status'], values: [{ field: 'Value', op: 'sum' }] },
    });
    const pivotSnap = pivot.GetExportSnapshotForRecords([
      { Status: 'Active', Value: 20 },
      { Status: 'Active', Value: 30 },
      { Status: 'Closed', Value: 5 },
    ]);
    expect(pivotSnap.Rows.some((r) => r['Status'] === 'Active' && Object.values(r).includes(50))).toBe(true);
    pivot.Destroy();

    // 4. ChartDisplay hidden series + table-view ExportImageBlob returns null
    const chartHost = document.createElement('div');
    document.body.appendChild(chartHost);
    const chart = new MJChartController({
      Container: chartHost,
      Records: [
        { Category: 'Q1', Region: 'East', Amount: 100 },
        { Category: 'Q1', Region: 'West', Amount: 200 },
      ],
      Config: { categoryField: 'Category', seriesField: 'Region', valueField: 'Amount', op: 'sum' },
    });
    chart.ToggleSeries('West');
    const chartSnap = chart.GetExportSnapshotForRecords([
      { Category: 'Q1', Region: 'East', Amount: 100 },
      { Category: 'Q1', Region: 'West', Amount: 200 },
      { Category: 'Q2', Region: 'East', Amount: 300 },
      { Category: 'Q2', Region: 'West', Amount: 400 },
    ]);
    expect(chartSnap.Rows).toHaveLength(2);
    expect(chartSnap.Rows.every((r) => r['Region'] === 'East')).toBe(true);

    // Switching chart to "View as table" makes ExportImageBlob return null so menu surfaces an error
    const tableToggle = chartHost.querySelector<HTMLButtonElement>('[data-mj-table-toggle="true"]');
    expect(tableToggle).not.toBeNull();
    tableToggle!.click();
    expect(await chart.ExportImageBlob()).toBeNull();
    chart.Destroy();
  });
});
