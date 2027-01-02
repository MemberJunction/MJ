/**
 * L1 browser DOM export helpers for user-facing CSV, Excel (`.xlsx`), and chart PNG downloads.
 * Shared across display widgets, React viewers, and the `<Exportable>` wrapper.
 */

import type { DisplayRecord } from '../types/dataset-schema.js';
import {
  BuildExportFileName,
  ExportTabularToCsv,
  ExportTabularToXlsx,
  type TabularExportSnapshot,
} from '../utils/export-workbook.util.js';

/** User-facing download formats offered in the shared display export menu. */
export type ExportMenuFormat = 'csv' | 'xlsx' | 'png';

/** Legend entry extracted from a mounted chart's HTML legend and painted onto PNG exports. */
export interface ExportLegendItem {
  readonly Label: string;
  readonly Color: string;
  readonly LineStyle?: boolean;
  readonly Muted?: boolean;
}

/** Options controlling SVG-to-PNG rasterization in {@link RasterizeSvgElementToPngBlob}. */
export interface RasterizeSvgOptions {
  readonly BackgroundColor?: string;
  readonly Scale?: number;
  readonly LegendItems?: readonly ExportLegendItem[];
  readonly TextColor?: string;
  readonly FontFamily?: string;
}

/** Lightweight export capability interface registered by mounted L1 display controllers. */
export interface DisplayExportProvider {
  readonly ExportTitle: string;
  readonly SupportsImageExport: boolean;
  GetExportSnapshot(): TabularExportSnapshot;
  /** Projects arbitrary rows (e.g. full server-fetched viewer rows) through the widget's active filter, sort, hidden-series, and aggregation state. */
  GetExportSnapshotForRecords?(records: readonly DisplayRecord[]): TabularExportSnapshot;
  ExportImageBlob(): Promise<Blob | null>;
}

const EXPORT_PROVIDER_BY_ROOT = new WeakMap<HTMLElement, DisplayExportProvider>();

/** Registers a mounted display widget root element so parent viewers can query its live export snapshot. */
export function RegisterDisplayExportProvider(rootElement: HTMLElement, provider: DisplayExportProvider): void {
  EXPORT_PROVIDER_BY_ROOT.set(rootElement, provider);
}

/** Removes a display widget root element from the export provider registry on destroy. */
export function UnregisterDisplayExportProvider(rootElement: HTMLElement): void {
  EXPORT_PROVIDER_BY_ROOT.delete(rootElement);
}

/** Finds the live {@link DisplayExportProvider} on `element` or its first `[data-mj-display]` descendant. */
export function GetDisplayExportProvider(
  element: HTMLElement | null | undefined,
): DisplayExportProvider | null {
  if (!element) return null;
  const direct = EXPORT_PROVIDER_BY_ROOT.get(element);
  if (direct) return direct;
  if (typeof element.querySelector === 'function') {
    const root = element.querySelector<HTMLElement>('[data-mj-display]');
    if (root) {
      return EXPORT_PROVIDER_BY_ROOT.get(root) ?? null;
    }
  }
  return null;
}

/** Metadata and bytes passed to {@link TriggerBrowserDownload}. */
export interface ExportDownloadPayload {
  readonly FileName: string;
  readonly MimeType: string;
  readonly Format: ExportMenuFormat;
  readonly Content: Blob | Uint8Array | string;
  readonly RowCount?: number;
}

/** Accepted image sources for chart PNG exports. */
export type ExportableImageSource =
  | Blob
  | Uint8Array
  | string
  | HTMLCanvasElement
  | SVGSVGElement
  | HTMLElement
  | null
  | undefined;

export const CSV_MIME_TYPE = 'text/csv;charset=utf-8';
export const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
export const PNG_MIME_TYPE = 'image/png';
export const EXPORT_DOWNLOAD_EVENT_NAME = 'mj-display-export-download';
const UTF8_BOM = '\uFEFF'; // UTF-8 byte-order mark so Excel opens accented and non-Latin CSV text cleanly

const DEFAULT_PNG_WIDTH_PX = 800; // Fallback SVG rasterization width when layout size is unavailable
const DEFAULT_PNG_HEIGHT_PX = 450; // Fallback SVG rasterization height when layout size is unavailable
const DEFAULT_PNG_SCALE = 2; // Retina 2x rasterization scale factor for crisp chart PNGs
const URL_REVOKE_DELAY_MS = 1_000; // Delay before revoking object URL so browser download starts cleanly
const DEFAULT_PNG_BACKGROUND = '#ffffff'; // Fallback opaque surface when container background is transparent
const DEFAULT_LEGEND_TEXT_COLOR = '#1f2937'; // Fallback legend text color when computed color is unavailable
const DEFAULT_LEGEND_FONT_FAMILY = 'system-ui, -apple-system, sans-serif'; // Fallback sans-serif legend font
const DEFAULT_SWATCH_COLOR = '#3b82f6'; // Fallback swatch color when computed swatch color is unresolved
const LEGEND_FONT_SIZE_PX = 12; // Legend label font size in CSS pixels
const LEGEND_ROW_HEIGHT_PX = 22; // Vertical pitch per wrapped legend row
const LEGEND_PAD_X_PX = 16; // Horizontal inset around rendered legend block
const LEGEND_PAD_TOP_PX = 12; // Top padding between chart plot and rendered legend
const LEGEND_PAD_BOTTOM_PX = 12; // Bottom margin below rendered legend
const LEGEND_SWATCH_SIZE_PX = 10; // Square swatch side length in CSS pixels
const LEGEND_LINE_SWATCH_WIDTH_PX = 16; // Line swatch width in CSS pixels
const LEGEND_SWATCH_GAP_PX = 6; // Spacing between swatch and label text
const LEGEND_ITEM_GAP_PX = 18; // Horizontal spacing between consecutive legend items
const LEGEND_CHAR_WIDTH_FALLBACK_PX = 7; // Average character width fallback if measureText is absent
const LEGEND_MUTED_ALPHA = 0.45; // Opacity applied to hidden/muted legend entries
const LEGEND_DIVIDER_ALPHA = 0.16; // Subtle divider opacity separating plot and legend

/** SVG presentation and typography CSS properties copied onto cloned SVGs before standalone rasterization. */
const SVG_COMPUTED_STYLE_PROPS: readonly string[] = [
  'fill',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-opacity',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'opacity',
  'color',
  'stop-color',
  'stop-opacity',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'letter-spacing',
  'visibility',
  'display',
];

const SVG_ATTR_VAR_PROPS: readonly string[] = ['fill', 'stroke', 'color', 'stop-color'];
const SVG_NON_STYLED_TAGS = new Set(['style', 'title', 'desc', 'metadata']);

/** Valid minimal 1x1 transparent PNG fallback used only in non-canvas headless environments (e.g. jsdom). */
const MINIMAL_FALLBACK_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // PNG signature
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, // IHDR length + type
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // 1x1 dimensions
  0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4, 0x89, // 8-bit RGBA + CRC
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41, 0x54, // IDAT length + type
  0x78, 0x9c, 0x63, 0x60, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01, // zlib-compressed pixel
  0xe2, 0x21, 0xbc, 0x33, // IDAT CRC
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, // IEND length + type
  0xae, 0x42, 0x60, 0x82, // IEND CRC
]);

function toBlob(content: Blob | Uint8Array | string, mimeType: string): Blob {
  if (typeof Blob !== 'undefined' && content instanceof Blob) {
    return content.type ? content : new Blob([content], { type: mimeType });
  }
  if (content instanceof Uint8Array) {
    const copy = new Uint8Array(content.byteLength);
    copy.set(content);
    return new Blob([copy.buffer], { type: mimeType });
  }
  return new Blob([content], { type: mimeType });
}

function decodeBase64ToBytesStrict(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  if (cleaned.length === 0) {
    throw new Error('Failed to decode empty base64 image data.');
  }
  if (typeof atob === 'function') {
    let bin: string;
    try {
      bin = atob(cleaned);
    } catch {
      throw new Error('Failed to decode base64 image data.');
    }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(cleaned, 'base64'));
  }
  throw new Error('Base64 decoding is unavailable in this environment.');
}

function isTransparentCssColor(color: string | null | undefined): boolean {
  if (!color) return true;
  const compact = color.trim().toLowerCase().replace(/\s+/g, '');
  return (
    compact === '' ||
    compact === 'transparent' ||
    compact === 'none' ||
    compact === 'rgba(0,0,0,0)' ||
    compact === 'rgb(0,0,0,0)'
  );
}

/**
 * Rewrites Chromium's resolved absolute paint server URLs (e.g. `url("http://host/page#pat-1")`)
 * back to local fragment URLs (`url(#pat-1)`) so `<pattern>` / `<linearGradient>` fills still resolve
 * when the cloned SVG is rasterized as a standalone image.
 */
function normalizeLocalPaintUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed.startsWith('url(') || !trimmed.endsWith(')')) {
    return trimmed;
  }
  let inner = trimmed.slice(4, -1).trim();
  if (
    (inner.startsWith('"') && inner.endsWith('"')) ||
    (inner.startsWith("'") && inner.endsWith("'"))
  ) {
    inner = inner.slice(1, -1).trim();
  }
  const hashIdx = inner.indexOf('#');
  if (hashIdx >= 0 && hashIdx < inner.length - 1) {
    return `url(${inner.slice(hashIdx)})`;
  }
  return trimmed;
}

/**
 * Copies computed SVG presentation & typography styles (resolving CSS custom properties such as
 * `var(--mj-...)` and `color-mix(...)`) from the live DOM SVG tree onto its standalone clone.
 */
function inlineComputedSvgStyles(sourceSvg: SVGSVGElement, cloneSvg: SVGSVGElement): void {
  const win = sourceSvg.ownerDocument?.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function') {
    return;
  }
  const srcNodes: Element[] = [sourceSvg, ...Array.from(sourceSvg.querySelectorAll('*'))];
  const dstNodes: Element[] = [cloneSvg, ...Array.from(cloneSvg.querySelectorAll('*'))];
  const count = Math.min(srcNodes.length, dstNodes.length);

  for (let i = 0; i < count; i++) {
    const src = srcNodes[i]!;
    const dst = dstNodes[i]!;
    if (SVG_NON_STYLED_TAGS.has(src.tagName.toLowerCase())) continue;

    const computed = win.getComputedStyle(src);
    const dstStyle = (dst as SVGElement).style;
    if (!dstStyle) continue;

    for (const prop of SVG_COMPUTED_STYLE_PROPS) {
      const raw = computed.getPropertyValue(prop).trim();
      if (!raw || raw.includes('var(')) continue;
      const normalized = raw.includes('url(') ? normalizeLocalPaintUrl(raw) : raw;
      dstStyle.setProperty(prop, normalized);
    }

    for (const attr of SVG_ATTR_VAR_PROPS) {
      const existing = dst.getAttribute(attr);
      if (existing && existing.includes('var(')) {
        const resolved = dstStyle.getPropertyValue(attr).trim();
        if (resolved && !resolved.includes('var(')) {
          dst.setAttribute(attr, resolved);
        } else {
          dst.removeAttribute(attr);
        }
      }
    }
  }
}

function resolveExportBackgroundColor(el: Element | null | undefined): string {
  const win = el?.ownerDocument?.defaultView;
  if (!el || !win || typeof win.getComputedStyle !== 'function') {
    return DEFAULT_PNG_BACKGROUND;
  }
  let cur: Element | null = el;
  while (cur) {
    const bg = win.getComputedStyle(cur).backgroundColor;
    if (!isTransparentCssColor(bg)) {
      return bg;
    }
    cur = cur.parentElement;
  }
  const bodyBg = el.ownerDocument?.body ? win.getComputedStyle(el.ownerDocument.body).backgroundColor : '';
  if (!isTransparentCssColor(bodyBg)) {
    return bodyBg;
  }
  return DEFAULT_PNG_BACKGROUND;
}

function resolveExportTextStyle(el: Element | null | undefined): { TextColor: string; FontFamily: string } {
  const win = el?.ownerDocument?.defaultView;
  if (!el || !win || typeof win.getComputedStyle !== 'function') {
    return { TextColor: DEFAULT_LEGEND_TEXT_COLOR, FontFamily: DEFAULT_LEGEND_FONT_FAMILY };
  }
  const computed = win.getComputedStyle(el);
  const color = computed.color && !isTransparentCssColor(computed.color) ? computed.color : DEFAULT_LEGEND_TEXT_COLOR;
  const fontFamily = computed.fontFamily?.trim() || DEFAULT_LEGEND_FONT_FAMILY;
  return { TextColor: color, FontFamily: fontFamily };
}

function resolveElementColor(el: Element | null | undefined, prop: 'backgroundColor' | 'fill' | 'color' | 'borderTopColor'): string | null {
  if (!el) return null;
  const win = el.ownerDocument?.defaultView;
  if (win && typeof win.getComputedStyle === 'function') {
    const computed = win.getComputedStyle(el);
    const val = computed[prop];
    if (val && !isTransparentCssColor(val) && !val.includes('var(')) {
      return val;
    }
  }
  const inline = (el as HTMLElement).style?.[prop];
  if (inline && !isTransparentCssColor(inline) && !inline.includes('var(')) {
    return inline;
  }
  if (prop === 'fill') {
    const attr = el.getAttribute('fill');
    if (attr && !isTransparentCssColor(attr) && !attr.includes('var(')) {
      return attr;
    }
  }
  return null;
}

/** Extracts visible/muted HTML legend entries from ChartDisplay or ClusterScatter DOM containers. */
export function ExtractLegendItemsFromContainer(container: HTMLElement | null | undefined): ExportLegendItem[] {
  if (!container || typeof container.querySelector !== 'function') return [];
  const items: ExportLegendItem[] = [];

  const chartLegend = container.querySelector<HTMLElement>('[data-mj-chart-legend="true"], .mj-chart-legend');
  if (chartLegend) {
    const buttons = Array.from(chartLegend.querySelectorAll<HTMLElement>('.mj-chart-legend-btn'));
    for (const btn of buttons) {
      const swatch = btn.querySelector<HTMLElement>('.mj-chart-swatch');
      const spans = Array.from(btn.querySelectorAll<HTMLElement>('span'));
      const labelSpan = spans.find((s) => s !== swatch);
      const label = (labelSpan?.textContent ?? btn.textContent ?? '').trim();
      if (!label) continue;
      const lineStyle = Boolean(swatch?.classList.contains('mj-chart-swatch-line'));
      const muted =
        btn.classList.contains('mj-chart-legend-btn-muted') ||
        btn.getAttribute('aria-pressed') === 'false';
      const color =
        resolveElementColor(swatch, 'backgroundColor') ??
        (lineStyle ? resolveElementColor(swatch, 'color') : null) ??
        DEFAULT_SWATCH_COLOR;
      items.push({ Label: label, Color: color, LineStyle: lineStyle, Muted: muted });
    }
    const refItems = Array.from(chartLegend.querySelectorAll<HTMLElement>('.mj-chart-legend-reference'));
    for (const refEl of refItems) {
      const swatch = refEl.querySelector<HTMLElement>('.mj-chart-swatch-reference');
      const spans = Array.from(refEl.querySelectorAll<HTMLElement>('span'));
      const labelSpan = spans.find((s) => s !== swatch);
      const label = (labelSpan?.textContent ?? refEl.textContent ?? '').trim();
      if (!label) continue;
      const color =
        resolveElementColor(swatch, 'borderTopColor') ??
        resolveElementColor(swatch, 'backgroundColor') ??
        DEFAULT_LEGEND_TEXT_COLOR;
      items.push({ Label: label, Color: color, LineStyle: true, Muted: false });
    }
    return items;
  }

  const clusterLegend = container.querySelector<HTMLElement>('[data-mj-cluster-legend="true"], .mj-cluster-legend');
  if (clusterLegend) {
    const entries = Array.from(clusterLegend.querySelectorAll<HTMLElement>('.mj-cluster-legend-btn'));
    for (const entry of entries) {
      const labelText = entry.querySelector<HTMLElement>('.legend-label')?.textContent?.trim() ?? '';
      if (!labelText) continue;
      const countText = entry.querySelector<HTMLElement>('.mj-cluster-legend-count')?.textContent?.trim() ?? '';
      const label = countText ? `${labelText} (${countText})` : labelText;
      const muted = entry.classList.contains('is-hidden');
      const dot = entry.querySelector<HTMLElement>('.mj-cluster-legend-dot');
      const shapePath = entry.querySelector<SVGElement>('svg.mj-cluster-legend-shape path');
      const color =
        resolveElementColor(dot, 'backgroundColor') ??
        resolveElementColor(shapePath, 'fill') ??
        DEFAULT_SWATCH_COLOR;
      items.push({ Label: label, Color: color, LineStyle: false, Muted: muted });
    }
  }

  return items;
}

/** Triggers a browser file download via Blob URL + hidden `<a download>` and notifies listeners. */
export function TriggerBrowserDownload(doc: Document | null | undefined, payload: ExportDownloadPayload): void {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc) return;

  const blob = toBlob(payload.Content, payload.MimeType);

  if (typeof CustomEvent === 'function' && typeof targetDoc.dispatchEvent === 'function') {
    targetDoc.dispatchEvent(
      new CustomEvent<ExportDownloadPayload>(EXPORT_DOWNLOAD_EVENT_NAME, {
        detail: { ...payload, Content: blob },
        bubbles: true,
      }),
    );
  }

  const urlApi = targetDoc.defaultView?.URL ?? (typeof URL !== 'undefined' ? URL : undefined);
  if (!urlApi || typeof urlApi.createObjectURL !== 'function') {
    return;
  }

  const objectUrl = urlApi.createObjectURL(blob);
  const anchor = targetDoc.createElement('a');
  anchor.href = objectUrl;
  anchor.download = payload.FileName;
  anchor.style.display = 'none';
  anchor.setAttribute('data-mj-export-anchor', 'true');
  const host = targetDoc.body ?? targetDoc.documentElement;
  host?.appendChild(anchor);
  try {
    anchor.click();
  } finally {
    anchor.remove();
    if (typeof urlApi.revokeObjectURL === 'function') {
      const win = targetDoc.defaultView;
      if (win && typeof win.setTimeout === 'function') {
        win.setTimeout(() => urlApi.revokeObjectURL(objectUrl), URL_REVOKE_DELAY_MS);
      } else {
        urlApi.revokeObjectURL(objectUrl);
      }
    }
  }
}

function measureSvgDimensions(svg: SVGSVGElement): { Width: number; Height: number } {
  const viewBox = svg.getAttribute('viewBox');
  if (viewBox) {
    const parts = viewBox.trim().split(/[\s,]+/).map(Number);
    if (parts.length === 4 && Number.isFinite(parts[2]) && Number.isFinite(parts[3]) && parts[2]! > 0 && parts[3]! > 0) {
      return { Width: Math.round(parts[2]!), Height: Math.round(parts[3]!) };
    }
  }
  const attrW = Number(svg.getAttribute('width'));
  const attrH = Number(svg.getAttribute('height'));
  if (Number.isFinite(attrW) && attrW > 0 && Number.isFinite(attrH) && attrH > 0) {
    return { Width: Math.round(attrW), Height: Math.round(attrH) };
  }
  if (typeof svg.getBoundingClientRect === 'function') {
    const rect = svg.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return { Width: Math.round(rect.width), Height: Math.round(rect.height) };
    }
  }
  return { Width: DEFAULT_PNG_WIDTH_PX, Height: DEFAULT_PNG_HEIGHT_PX };
}

function serializeSvgForRaster(svg: SVGSVGElement, width: number, height: number): string {
  const clone = svg.cloneNode(true) as SVGSVGElement;
  inlineComputedSvgStyles(svg, clone);
  if (!clone.getAttribute('xmlns')) {
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  if (typeof XMLSerializer !== 'undefined') {
    return new XMLSerializer().serializeToString(clone);
  }
  return clone.outerHTML;
}

interface PositionedLegendEntry {
  readonly Item: ExportLegendItem;
  readonly X: number;
  readonly Row: number;
}

function layoutLegendEntries(
  ctx: CanvasRenderingContext2D,
  items: readonly ExportLegendItem[],
  maxWidth: number,
  font: string,
): { readonly Entries: PositionedLegendEntry[]; readonly BlockHeight: number } {
  if (items.length === 0) {
    return { Entries: [], BlockHeight: 0 };
  }
  ctx.font = font;
  const usableWidth = Math.max(120, maxWidth - LEGEND_PAD_X_PX * 2);
  const entries: PositionedLegendEntry[] = [];
  let cursorX = LEGEND_PAD_X_PX;
  let row = 0;

  for (const item of items) {
    const swatchW = item.LineStyle ? LEGEND_LINE_SWATCH_WIDTH_PX : LEGEND_SWATCH_SIZE_PX;
    const textW =
      typeof ctx.measureText === 'function'
        ? ctx.measureText(item.Label).width
        : item.Label.length * LEGEND_CHAR_WIDTH_FALLBACK_PX;
    const itemW = swatchW + LEGEND_SWATCH_GAP_PX + textW;
    if (cursorX > LEGEND_PAD_X_PX && cursorX + itemW > LEGEND_PAD_X_PX + usableWidth) {
      row += 1;
      cursorX = LEGEND_PAD_X_PX;
    }
    entries.push({ Item: item, X: cursorX, Row: row });
    cursorX += itemW + LEGEND_ITEM_GAP_PX;
  }

  const rowCount = row + 1;
  const blockHeight = LEGEND_PAD_TOP_PX + rowCount * LEGEND_ROW_HEIGHT_PX + LEGEND_PAD_BOTTOM_PX;
  return { Entries: entries, BlockHeight: blockHeight };
}

function drawLegendOnCanvas(
  ctx: CanvasRenderingContext2D,
  entries: readonly PositionedLegendEntry[],
  chartHeight: number,
  canvasWidth: number,
  textColor: string,
  font: string,
): void {
  if (entries.length === 0) return;

  ctx.save();
  // Subtle divider separating plot from legend
  ctx.globalAlpha = LEGEND_DIVIDER_ALPHA;
  ctx.strokeStyle = textColor;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(LEGEND_PAD_X_PX, chartHeight + 4);
  ctx.lineTo(canvasWidth - LEGEND_PAD_X_PX, chartHeight + 4);
  ctx.stroke();

  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';

  for (const entry of entries) {
    const item = entry.Item;
    const centerY = chartHeight + LEGEND_PAD_TOP_PX + entry.Row * LEGEND_ROW_HEIGHT_PX + LEGEND_ROW_HEIGHT_PX / 2;
    ctx.globalAlpha = item.Muted ? LEGEND_MUTED_ALPHA : 1;

    if (item.LineStyle) {
      ctx.strokeStyle = item.Color;
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(entry.X, centerY);
      ctx.lineTo(entry.X + LEGEND_LINE_SWATCH_WIDTH_PX, centerY);
      ctx.stroke();
      ctx.fillStyle = textColor;
      ctx.fillText(item.Label, entry.X + LEGEND_LINE_SWATCH_WIDTH_PX + LEGEND_SWATCH_GAP_PX, centerY);
    } else {
      ctx.fillStyle = item.Color;
      ctx.fillRect(
        entry.X,
        centerY - LEGEND_SWATCH_SIZE_PX / 2,
        LEGEND_SWATCH_SIZE_PX,
        LEGEND_SWATCH_SIZE_PX,
      );
      ctx.fillStyle = textColor;
      ctx.fillText(item.Label, entry.X + LEGEND_SWATCH_SIZE_PX + LEGEND_SWATCH_GAP_PX, centerY);
    }
  }
  ctx.restore();
}

/** Rasterizes an `SVGSVGElement` to a 2x PNG `Blob` with inlined computed styles, opaque background, and optional legend. */
export async function RasterizeSvgElementToPngBlob(
  svg: SVGSVGElement,
  options: RasterizeSvgOptions = {},
): Promise<Blob> {
  const doc = svg.ownerDocument;
  const { Width, Height } = measureSvgDimensions(svg);
  const scale = options.Scale ?? DEFAULT_PNG_SCALE;
  const canvas = doc.createElement('canvas');

  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d');
  } catch {
    ctx = null;
  }

  if (!ctx) {
    // Non-canvas headless environment (e.g. jsdom without node-canvas): return valid minimal PNG bytes
    return toBlob(MINIMAL_FALLBACK_PNG_BYTES, PNG_MIME_TYPE);
  }

  const ImageCtor = doc.defaultView?.Image ?? (typeof Image !== 'undefined' ? Image : null);
  if (!ImageCtor) {
    throw new Error('Image rasterization is unavailable in this environment.');
  }

  const svgMarkup = serializeSvgForRaster(svg, Width, Height);
  const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;

  const loadedImage = await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new ImageCtor();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = svgDataUrl;
  });

  if (!loadedImage) {
    throw new Error('Failed to load SVG image for PNG export.');
  }

  const legendItems = options.LegendItems ?? [];
  const textStyle = resolveExportTextStyle(svg);
  const textColor = options.TextColor ?? textStyle.TextColor;
  const fontFamily = options.FontFamily ?? textStyle.FontFamily;
  const legendFont = `${LEGEND_FONT_SIZE_PX}px ${fontFamily}`;
  const legendLayout = layoutLegendEntries(ctx, legendItems, Width, legendFont);

  const totalHeight = Height + legendLayout.BlockHeight;
  canvas.width = Width * scale;
  canvas.height = totalHeight * scale;

  const bgColor = options.BackgroundColor ?? resolveExportBackgroundColor(svg);

  ctx.save();
  ctx.scale(scale, scale);
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, Width, totalHeight);
  ctx.drawImage(loadedImage, 0, 0, Width, Height);
  if (legendLayout.Entries.length > 0) {
    drawLegendOnCanvas(ctx, legendLayout.Entries, Height, Width, textColor, legendFont);
  }
  ctx.restore();

  return await canvasToPngBlob(canvas, true);
}

function hasCanvas2dContext(canvas: HTMLCanvasElement): boolean {
  try {
    return canvas.getContext('2d') !== null;
  } catch {
    return false;
  }
}

async function canvasToPngBlob(canvas: HTMLCanvasElement, strict: boolean): Promise<Blob> {
  if (typeof canvas.toBlob === 'function') {
    const fromToBlob = await new Promise<Blob | null>((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob), PNG_MIME_TYPE);
      } catch {
        resolve(null);
      }
    });
    if (fromToBlob) return fromToBlob;
  }
  if (typeof canvas.toDataURL === 'function') {
    try {
      const dataUrl = canvas.toDataURL(PNG_MIME_TYPE);
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx >= 0 && dataUrl.slice(commaIdx + 1).trim().length > 0) {
        return toBlob(decodeBase64ToBytesStrict(dataUrl.slice(commaIdx + 1)), PNG_MIME_TYPE);
      }
    } catch {
      // Handled below based on strict mode
    }
  }
  if (strict) {
    throw new Error('Failed to encode PNG image from canvas.');
  }
  return toBlob(MINIMAL_FALLBACK_PNG_BYTES, PNG_MIME_TYPE);
}

/**
 * Strips leading XML processing instructions (`<?xml ...?>`) and XML/HTML comments (`<!-- ... -->`)
 * using linear `indexOf` scanning (zero regex backtracking) and returns SVG markup if it starts with `<svg`.
 */
function extractSvgMarkup(raw: string): string | null {
  let idx = 0;
  const len = raw.length;
  while (idx < len) {
    while (idx < len && /\s/.test(raw[idx]!)) idx++;
    if (raw.startsWith('<?', idx)) {
      const end = raw.indexOf('?>', idx + 2);
      if (end < 0) return null;
      idx = end + 2;
      continue;
    }
    if (raw.startsWith('<!--', idx)) {
      const end = raw.indexOf('-->', idx + 4);
      if (end < 0) return null;
      idx = end + 3;
      continue;
    }
    break;
  }
  const rest = raw.slice(idx);
  if (rest.length >= 4 && rest.slice(0, 4).toLowerCase() === '<svg') {
    const ch = rest[4];
    if (ch === undefined || ch === '>' || ch === '/' || /\s/.test(ch)) {
      return rest;
    }
  }
  return null;
}

async function rasterizeSvgMarkupString(svgMarkup: string, doc: Document | null): Promise<Blob> {
  const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
  if (!targetDoc) {
    throw new Error('Document is unavailable for SVG-to-PNG rasterization.');
  }
  const wrapper = targetDoc.createElement('div');
  wrapper.innerHTML = svgMarkup;
  const svg = wrapper.querySelector('svg');
  if (!svg) {
    throw new Error('Invalid SVG markup for PNG export.');
  }
  return RasterizeSvgElementToPngBlob(svg, { BackgroundColor: DEFAULT_PNG_BACKGROUND });
}

function findPrimaryVisualElement(container: HTMLElement): HTMLCanvasElement | SVGSVGElement | null {
  if (typeof container.querySelectorAll !== 'function') return null;
  const canvases = Array.from(container.querySelectorAll<HTMLCanvasElement>('canvas'));
  for (const c of canvases) {
    if (!c.closest?.('[data-mj-export-menu]')) return c;
  }
  const preferredSvg = container.querySelector<SVGSVGElement>(
    'svg.mj-chart-svg, svg.mj-cluster-svg, .mj-display-visual-host > svg, .mj-display-visual-host svg.mj-chart-svg, .mj-display-visual-host svg.mj-cluster-svg',
  );
  if (preferredSvg) return preferredSvg;

  const svgs = Array.from(container.querySelectorAll<SVGSVGElement>('svg'));
  for (const s of svgs) {
    if (
      s.closest?.('[data-mj-export-menu]') ||
      s.closest?.('[data-mj-chart-legend]') ||
      s.closest?.('[data-mj-cluster-legend]') ||
      s.closest?.('button')
    ) {
      continue;
    }
    return s;
  }
  return null;
}

/** Normalizes any chart image source (`Blob`, `Uint8Array`, data URL, SVG markup, `<svg>`, `<canvas>`, or container element) to a PNG `Blob`. */
export async function CoerceImageResultToPngBlob(
  source: ExportableImageSource,
  doc?: Document | null,
): Promise<Blob | null> {
  if (!source) return null;
  if (typeof Blob !== 'undefined' && source instanceof Blob) {
    return source.type ? source : new Blob([source], { type: PNG_MIME_TYPE });
  }
  if (source instanceof Uint8Array) {
    return toBlob(source, PNG_MIME_TYPE);
  }
  if (typeof source === 'string') {
    const trimmed = source.trim();
    if (trimmed.length === 0) return null;
    if (trimmed.toLowerCase().startsWith('data:')) {
      const commaIdx = trimmed.indexOf(',');
      if (commaIdx < 0) {
        throw new Error('Invalid image data URL for PNG export.');
      }
      const header = trimmed.slice(5, commaIdx).toLowerCase();
      const payload = trimmed.slice(commaIdx + 1);
      if (header.includes('image/svg+xml')) {
        let svgText: string;
        if (header.includes(';base64')) {
          const svgBytes = decodeBase64ToBytesStrict(payload);
          svgText = new TextDecoder('utf-8').decode(svgBytes);
        } else {
          svgText = decodeURIComponent(payload);
        }
        const extracted = extractSvgMarkup(svgText);
        if (!extracted) {
          throw new Error('Invalid SVG data URL for PNG export.');
        }
        return rasterizeSvgMarkupString(extracted, doc ?? null);
      }
      if (header.includes(';base64')) {
        return toBlob(decodeBase64ToBytesStrict(payload), PNG_MIME_TYPE);
      }
      throw new Error('Unsupported data URL format for PNG export.');
    }
    const svgMarkup = extractSvgMarkup(trimmed);
    if (svgMarkup) {
      return rasterizeSvgMarkupString(svgMarkup, doc ?? null);
    }
    throw new Error('Unsupported image source for PNG export.');
  }

  // DOM Element (canvas, svg, or container holding canvas/svg)
  const elem = source as HTMLCanvasElement | SVGSVGElement | HTMLElement;
  const tagName = typeof elem.tagName === 'string' ? elem.tagName.toLowerCase() : '';
  if (tagName === 'canvas') {
    const canvas = elem as HTMLCanvasElement;
    return canvasToPngBlob(canvas, hasCanvas2dContext(canvas));
  }
  if (tagName === 'svg') {
    const svg = elem as SVGSVGElement;
    return RasterizeSvgElementToPngBlob(svg, { BackgroundColor: resolveExportBackgroundColor(svg) });
  }
  const containerEl = elem as HTMLElement;
  const visual = findPrimaryVisualElement(containerEl);
  if (!visual) {
    return null;
  }
  if (visual.tagName.toLowerCase() === 'canvas') {
    const canvas = visual as HTMLCanvasElement;
    return canvasToPngBlob(canvas, hasCanvas2dContext(canvas));
  }
  const svg = visual as SVGSVGElement;
  const legendItems = ExtractLegendItemsFromContainer(containerEl);
  const textStyle = resolveExportTextStyle(containerEl);
  return RasterizeSvgElementToPngBlob(svg, {
    BackgroundColor: resolveExportBackgroundColor(containerEl),
    LegendItems: legendItems,
    TextColor: textStyle.TextColor,
    FontFamily: textStyle.FontFamily,
  });
}

/** Builds a CSV (with UTF-8 BOM for Excel) or Excel `.xlsx` file from `snapshot` and triggers browser download. */
export function ExecuteTabularExportDownload(
  doc: Document | null | undefined,
  format: 'csv' | 'xlsx',
  snapshot: TabularExportSnapshot,
  title: string,
  date: Date = new Date(),
): ExportDownloadPayload {
  const fileName = BuildExportFileName(title, format, date);
  const payload: ExportDownloadPayload =
    format === 'xlsx'
      ? {
          FileName: fileName,
          MimeType: XLSX_MIME_TYPE,
          Format: 'xlsx',
          Content: ExportTabularToXlsx(snapshot.Rows, snapshot.Columns, { SheetName: title }),
          RowCount: snapshot.Rows.length,
        }
      : {
          FileName: fileName,
          MimeType: CSV_MIME_TYPE,
          Format: 'csv',
          Content: `${UTF8_BOM}${ExportTabularToCsv(snapshot.Rows, snapshot.Columns)}`,
          RowCount: snapshot.Rows.length,
        };
  TriggerBrowserDownload(doc, payload);
  return payload;
}

/** Coerces a chart image source to a PNG `Blob` and triggers browser download; throws when unavailable or rasterization fails. */
export async function ExecuteImageExportDownload(
  doc: Document | null | undefined,
  imageSource: ExportableImageSource,
  title: string,
  date: Date = new Date(),
): Promise<ExportDownloadPayload> {
  const blob = await CoerceImageResultToPngBlob(imageSource, doc);
  if (!blob) {
    throw new Error('Image export is not available in the current view.');
  }
  const payload: ExportDownloadPayload = {
    FileName: BuildExportFileName(title, 'png', date),
    MimeType: PNG_MIME_TYPE,
    Format: 'png',
    Content: blob,
  };
  TriggerBrowserDownload(doc, payload);
  return payload;
}
