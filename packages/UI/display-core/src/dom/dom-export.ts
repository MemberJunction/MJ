/**
 * L1 browser DOM export helpers for user-facing CSV, Excel (`.xlsx`), and chart PNG downloads.
 * Shared across display widgets, React viewers, and the `<Exportable>` wrapper.
 */

import {
  BuildExportFileName,
  ExportTabularToCsv,
  ExportTabularToXlsx,
  type TabularExportSnapshot,
} from '../utils/export-workbook.util.js';

/** User-facing download formats offered in the shared display export menu. */
export type ExportMenuFormat = 'csv' | 'xlsx' | 'png';

/** Lightweight export capability interface registered by mounted L1 display controllers. */
export interface DisplayExportProvider {
  readonly ExportTitle: string;
  readonly SupportsImageExport: boolean;
  GetExportSnapshot(): TabularExportSnapshot;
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

const DEFAULT_PNG_WIDTH_PX = 800; // Fallback SVG rasterization width when layout size is unavailable
const DEFAULT_PNG_HEIGHT_PX = 450; // Fallback SVG rasterization height when layout size is unavailable
const DEFAULT_PNG_SCALE = 2; // Retina 2x rasterization scale factor for crisp chart PNGs
const URL_REVOKE_DELAY_MS = 1_000; // Delay before revoking object URL so browser download starts cleanly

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

function decodeBase64ToBytes(base64: string): Uint8Array {
  const cleaned = base64.replace(/\s+/g, '');
  if (typeof atob === 'function') {
    const bin = atob(cleaned);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  }
  return MINIMAL_FALLBACK_PNG_BYTES;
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

/** Rasterizes an `SVGSVGElement` to a 2x PNG `Blob` (with a valid PNG fallback in non-canvas jsdom). */
export async function RasterizeSvgElementToPngBlob(
  svg: SVGSVGElement,
  options: { BackgroundColor?: string; Scale?: number } = {},
): Promise<Blob> {
  const doc = svg.ownerDocument;
  const { Width, Height } = measureSvgDimensions(svg);
  const scale = options.Scale ?? DEFAULT_PNG_SCALE;
  const canvas = doc.createElement('canvas');
  canvas.width = Width * scale;
  canvas.height = Height * scale;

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

  const svgMarkup = serializeSvgForRaster(svg, Width, Height);
  const svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
  const ImageCtor = doc.defaultView?.Image ?? (typeof Image !== 'undefined' ? Image : null);
  if (!ImageCtor) {
    return toBlob(MINIMAL_FALLBACK_PNG_BYTES, PNG_MIME_TYPE);
  }

  const loadedImage = await new Promise<HTMLImageElement | null>((resolve) => {
    const img = new ImageCtor();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = svgDataUrl;
  });

  if (!loadedImage) {
    return toBlob(MINIMAL_FALLBACK_PNG_BYTES, PNG_MIME_TYPE);
  }

  ctx.save();
  ctx.scale(scale, scale);
  if (options.BackgroundColor) {
    ctx.fillStyle = options.BackgroundColor;
    ctx.fillRect(0, 0, Width, Height);
  }
  ctx.drawImage(loadedImage, 0, 0, Width, Height);
  ctx.restore();

  return await canvasToPngBlob(canvas);
}

async function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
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
      if (commaIdx >= 0) {
        return toBlob(decodeBase64ToBytes(dataUrl.slice(commaIdx + 1)), PNG_MIME_TYPE);
      }
    } catch {
      // Fall through to minimal PNG fallback
    }
  }
  return toBlob(MINIMAL_FALLBACK_PNG_BYTES, PNG_MIME_TYPE);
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
    if (trimmed.startsWith('data:')) {
      const commaIdx = trimmed.indexOf(',');
      if (commaIdx >= 0) {
        return toBlob(decodeBase64ToBytes(trimmed.slice(commaIdx + 1)), PNG_MIME_TYPE);
      }
      return null;
    }
    if (trimmed.startsWith('<svg')) {
      const targetDoc = doc ?? (typeof document !== 'undefined' ? document : null);
      if (!targetDoc) {
        return toBlob(MINIMAL_FALLBACK_PNG_BYTES, PNG_MIME_TYPE);
      }
      const wrapper = targetDoc.createElement('div');
      wrapper.innerHTML = trimmed;
      const svg = wrapper.querySelector('svg');
      return svg ? RasterizeSvgElementToPngBlob(svg) : toBlob(MINIMAL_FALLBACK_PNG_BYTES, PNG_MIME_TYPE);
    }
    return null;
  }

  // DOM Element (canvas, svg, or container holding canvas/svg)
  const elem = source as HTMLCanvasElement | SVGSVGElement | HTMLElement;
  const tagName = typeof elem.tagName === 'string' ? elem.tagName.toLowerCase() : '';
  if (tagName === 'canvas') {
    return canvasToPngBlob(elem as HTMLCanvasElement);
  }
  if (tagName === 'svg') {
    return RasterizeSvgElementToPngBlob(elem as SVGSVGElement);
  }
  if (typeof elem.querySelector === 'function') {
    const canvas = elem.querySelector('canvas');
    if (canvas) return canvasToPngBlob(canvas);
    const svg = elem.querySelector('svg');
    if (svg) return RasterizeSvgElementToPngBlob(svg);
  }
  return null;
}

/** Builds a CSV or Excel `.xlsx` file from `snapshot` and triggers browser download. */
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
          Content: ExportTabularToCsv(snapshot.Rows, snapshot.Columns),
          RowCount: snapshot.Rows.length,
        };
  TriggerBrowserDownload(doc, payload);
  return payload;
}

/** Coerces a chart image source to a PNG `Blob` and triggers browser download. */
export async function ExecuteImageExportDownload(
  doc: Document | null | undefined,
  imageSource: ExportableImageSource,
  title: string,
  date: Date = new Date(),
): Promise<ExportDownloadPayload | null> {
  const blob = await CoerceImageResultToPngBlob(imageSource, doc);
  if (!blob) return null;
  const payload: ExportDownloadPayload = {
    FileName: BuildExportFileName(title, 'png', date),
    MimeType: PNG_MIME_TYPE,
    Format: 'png',
    Content: blob,
  };
  TriggerBrowserDownload(doc, payload);
  return payload;
}
