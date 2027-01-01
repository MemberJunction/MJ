/**
 * @fileoverview Pure Node.js PNG generator for the official MemberJunction bowtie/infinity
 * tray icons, Windows taskbar overlay badges, and brand-preserving unread tray badge
 * compositing (zero external native image dependencies).
 *
 * Electron's `nativeImage.createFromDataURL()` decodes PNG/JPEG/ICO only (not SVG), so
 * producing genuine RGBA PNG buffers via `node:zlib` guarantees crisp rendering across
 * macOS (`setTemplateImage(true)`), Windows, and Linux without leaking generic branding.
 */

import { deflateSync } from 'node:zlib';

const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const OVERLAY_SIZE_PX = 16; // Windows taskbar overlay icons are rendered at 16x16 logical px
const RGBA_CHANNELS = 4; // 8-bit Red, Green, Blue, Alpha per pixel
const BOWTIE_BEZIER_STEPS = 8; // Cubic Bezier flattening resolution per curve segment for crisp 16px/32px rasterization
const BOWTIE_SUPERSAMPLE = 8; // 8x8 supersampled anti-aliasing grid per output pixel

/**
 * Official MemberJunction bowtie/infinity SVG path geometry (sourced verbatim from
 * `packages/DesktopApp/renderer-app/app/desktop-brand-logo.component.ts` and
 * `packages/MJExplorer/src/favicon.svg`, `viewBox="0 0 230 230"`).
 */
export const MJ_BOWTIE_VIEWBOX_SIZE = 230;
export const MJ_BOWTIE_SVG_PATHS: readonly { readonly d: string; readonly tx: number; readonly ty: number }[] =
    Object.freeze([
        {
            d: 'M0 0 C1.197 0.668 2.394 1.336 3.592 2.004 C12.234 6.837 20.792 11.805 29.327 16.824 C37.26 21.476 45.269 25.98 53.312 30.438 C53.91 30.769 54.507 31.1 55.122 31.441 C61.234 34.87 61.234 34.87 67.438 38.125 C69.709 37.16 69.709 37.16 72.258 35.652 C73.255 35.09 74.253 34.527 75.281 33.948 C76.364 33.325 77.447 32.703 78.562 32.062 C79.685 31.426 80.808 30.789 81.965 30.133 C90.435 25.322 98.84 20.401 107.239 15.469 C118.242 9.027 129.394 2.857 140.566 -3.286 C142.41 -4.306 144.248 -5.338 146.079 -6.382 C146.869 -6.832 147.659 -7.282 148.473 -7.746 C149.148 -8.136 149.824 -8.526 150.52 -8.927 C156.448 -11.856 163.036 -11.676 169.188 -9.625 C175.638 -6.152 178.915 -2.712 181.438 4.125 C181.951 7.259 181.946 10.308 181.892 13.479 C181.892 14.377 181.893 15.276 181.893 16.201 C181.891 19.145 181.86 22.088 181.828 25.031 C181.821 27.082 181.815 29.134 181.811 31.185 C181.796 36.564 181.757 41.943 181.712 47.322 C181.671 52.819 181.653 58.316 181.633 63.812 C181.59 74.584 181.522 85.354 181.438 96.125 C178.573 94.739 175.729 93.326 172.901 91.867 C170.644 90.732 168.349 89.671 166.018 88.7 C162.628 87.127 160.12 85.736 157.438 83.125 C155.741 78.082 155.893 73.244 156.047 68.004 C156.047 66.534 156.041 65.064 156.031 63.595 C156.018 59.745 156.076 55.899 156.15 52.049 C156.213 48.114 156.207 44.18 156.207 40.244 C156.217 32.536 156.303 24.832 156.438 17.125 C152.485 19.335 148.534 21.546 144.582 23.758 C143.476 24.376 142.37 24.995 141.231 25.632 C131.895 30.857 122.601 36.151 113.321 41.472 C107.737 44.673 102.15 47.868 96.562 51.062 C95.965 51.404 95.367 51.746 94.751 52.098 C86.826 56.629 78.889 61.14 70.938 65.625 C62.527 70.37 54.133 75.144 45.75 79.938 C45.166 80.271 44.581 80.605 43.979 80.95 C37.987 84.375 31.996 87.803 26.011 91.241 C14.366 97.93 2.707 104.594 -9.062 111.062 C-9.97 111.565 -10.878 112.067 -11.814 112.585 C-12.649 113.04 -13.484 113.496 -14.344 113.965 C-15.066 114.36 -15.789 114.756 -16.533 115.164 C-22.269 117.881 -28.602 117.949 -34.625 116.125 C-39.398 114.15 -42.881 110.491 -45.562 106.125 C-45.562 104.805 -45.562 103.485 -45.562 102.125 C-45.022 101.835 -44.481 101.545 -43.924 101.246 C-32.122 94.897 -20.456 88.363 -8.907 81.566 C-0.017 76.35 8.975 71.333 18.003 66.362 C24.427 62.82 30.777 59.186 37.065 55.408 C39.438 54.125 39.438 54.125 41.438 54.125 C41.438 53.465 41.438 52.805 41.438 52.125 C40.704 51.843 39.971 51.561 39.216 51.271 C36.702 50.234 34.368 49.093 31.98 47.797 C30.7 47.102 30.7 47.102 29.395 46.394 C28.481 45.892 27.567 45.391 26.625 44.875 C25.666 44.351 24.707 43.826 23.719 43.286 C14.477 38.202 5.37 32.897 -3.719 27.547 C-8.103 24.968 -12.509 22.431 -16.928 19.911 C-17.89 19.362 -17.89 19.362 -18.871 18.802 C-20.435 17.909 -21.999 17.017 -23.562 16.125 C-23.525 16.942 -23.487 17.759 -23.448 18.601 C-23.106 26.338 -22.848 34.071 -22.682 41.814 C-22.593 45.794 -22.474 49.768 -22.28 53.745 C-21.06 79.461 -21.06 79.461 -25.205 85.53 C-29.148 89.11 -33.517 90.996 -38.581 92.49 C-41.159 93.316 -43.282 94.688 -45.562 96.125 C-46.222 96.125 -46.882 96.125 -47.562 96.125 C-47.655 84.546 -47.726 72.967 -47.77 61.388 C-47.791 56.01 -47.819 50.633 -47.864 45.256 C-47.908 40.062 -47.932 34.869 -47.942 29.675 C-47.949 27.698 -47.964 25.721 -47.985 23.744 C-48.015 20.965 -48.018 18.187 -48.017 15.408 C-48.031 14.599 -48.045 13.79 -48.06 12.956 C-48.013 6.348 -46.391 0.196 -41.823 -4.764 C-27.895 -17.466 -13.817 -7.747 0 0 Z',
            tx: 47.5625,
            ty: 61.875,
        },
        {
            d: 'M0 0 C2.051 0.961 2.051 0.961 4.098 2.16 C5.278 2.843 5.278 2.843 6.481 3.541 C7.333 4.043 8.185 4.545 9.062 5.062 C10.954 6.16 12.846 7.258 14.738 8.355 C16.255 9.24 16.255 9.24 17.803 10.142 C22.848 13.074 27.913 15.969 32.979 18.863 C34.753 19.877 36.525 20.892 38.297 21.907 C44.243 25.311 50.205 28.681 56.203 31.992 C57.347 32.625 58.491 33.258 59.669 33.911 C61.837 35.108 64.008 36.299 66.183 37.484 C67.154 38.02 68.125 38.557 69.125 39.109 C69.973 39.573 70.821 40.037 71.695 40.515 C74.149 42.096 76.015 43.87 78 46 C74.984 51.808 72.395 55.457 66.25 58.25 C54.159 61.04 44.857 55.778 34.625 49.75 C32.781 48.681 30.938 47.612 29.094 46.543 C28.114 45.972 27.134 45.402 26.125 44.814 C21.068 41.878 15.989 38.98 10.91 36.082 C9.13 35.065 7.35 34.048 5.57 33.03 C-5.598 26.648 -16.794 20.315 -28 14 C-28 13.34 -28 12.68 -28 12 C-24.284 9.789 -20.551 7.61 -16.812 5.438 C-15.757 4.809 -14.702 4.181 -13.615 3.533 C-12.083 2.649 -12.083 2.649 -10.52 1.746 C-9.582 1.196 -8.645 0.646 -7.679 0.08 C-4.518 -1.194 -3.196 -1.069 0 0 Z',
            tx: 150,
            ty: 120,
        },
    ]);

interface Point2D {
    readonly x: number;
    readonly y: number;
}

interface PolygonEdge {
    readonly x0: number;
    readonly y0: number;
    readonly x1: number;
    readonly y1: number;
}

let cachedBowtiePolygons: readonly (readonly Point2D[])[] | null = null;

function flattenSvgPathToPolygon(d: string, tx: number, ty: number): readonly Point2D[] {
    const tokens = d.match(/[MCZ]|-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? [];
    const points: Point2D[] = [];
    let i = 0;
    let curX = 0;
    let curY = 0;

    while (i < tokens.length) {
        const cmd = tokens[i++]!;
        if (cmd === 'M') {
            curX = Number(tokens[i++]);
            curY = Number(tokens[i++]);
            points.push({ x: curX + tx, y: curY + ty });
        } else if (cmd === 'C') {
            const x1 = Number(tokens[i++]);
            const y1 = Number(tokens[i++]);
            const x2 = Number(tokens[i++]);
            const y2 = Number(tokens[i++]);
            const x3 = Number(tokens[i++]);
            const y3 = Number(tokens[i++]);
            const x0 = curX;
            const y0 = curY;
            for (let step = 1; step <= BOWTIE_BEZIER_STEPS; step++) {
                const t = step / BOWTIE_BEZIER_STEPS;
                const mt = 1 - t;
                const mt2 = mt * mt;
                const t2 = t * t;
                const px = mt2 * mt * x0 + 3 * mt2 * t * x1 + 3 * mt * t2 * x2 + t2 * t * x3;
                const py = mt2 * mt * y0 + 3 * mt2 * t * y1 + 3 * mt * t2 * y2 + t2 * t * y3;
                points.push({ x: px + tx, y: py + ty });
            }
            curX = x3;
            curY = y3;
        }
    }
    return points;
}

function getBowtiePolygons(): readonly (readonly Point2D[])[] {
    if (!cachedBowtiePolygons) {
        cachedBowtiePolygons = MJ_BOWTIE_SVG_PATHS.map((p) => flattenSvgPathToPolygon(p.d, p.tx, p.ty));
    }
    return cachedBowtiePolygons;
}

/**
 * Renders the official MemberJunction bowtie/infinity mark into a raw RGBA pixel buffer
 * (`size * size * 4` bytes) using 8x8 supersampled scanline rasterization.
 *
 * - `'template'`: macOS menu-bar template icon (pure black RGB `#000000` with anti-aliased alpha
 *   so macOS `setTemplateImage(true)` adapts crisply to light and dark menu bars).
 * - `'color'`: Windows/Linux rounded brand badge (`#264FAF`) with crisp white bowtie mark.
 */
export function RenderMemberJunctionBowtieTrayRgba(
    size: number,
    mode: 'template' | 'color' = 'template'
): Uint8Array {
    const dim = Math.max(8, Math.round(size));
    const rgba = new Uint8Array(dim * dim * RGBA_CHANNELS);
    const polygons = getBowtiePolygons();

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const poly of polygons) {
        for (const pt of poly) {
            if (pt.x < minX) minX = pt.x;
            if (pt.x > maxX) maxX = pt.x;
            if (pt.y < minY) minY = pt.y;
            if (pt.y > maxY) maxY = pt.y;
        }
    }
    const contentW = Math.max(1, maxX - minX);
    const contentH = Math.max(1, maxY - minY);
    const padRatio = mode === 'template' ? 0.05 : 0.16;
    const avail = dim * (1 - padRatio * 2);
    const scale = Math.min(avail / contentW, avail / contentH);
    const offsetX = (dim - contentW * scale) / 2 - minX * scale;
    const offsetY = (dim - contentH * scale) / 2 - minY * scale;

    const edges: PolygonEdge[] = [];
    for (const poly of polygons) {
        const n = poly.length;
        for (let i = 0; i < n; i++) {
            const a = poly[i]!;
            const b = poly[(i + 1) % n]!;
            const x0 = a.x * scale + offsetX;
            const y0 = a.y * scale + offsetY;
            const x1 = b.x * scale + offsetX;
            const y1 = b.y * scale + offsetY;
            if (y0 !== y1) {
                edges.push({ x0, y0, x1, y1 });
            }
        }
    }

    // Coverage buffer accumulated across 8x8 sub-pixel samples
    const coverage = new Uint16Array(dim * dim);
    const subRows = dim * BOWTIE_SUPERSAMPLE;
    const invSub = 1 / BOWTIE_SUPERSAMPLE;
    const xs: number[] = [];

    for (let sr = 0; sr < subRows; sr++) {
        const sy = (sr + 0.5) * invSub;
        const py = Math.floor(sr / BOWTIE_SUPERSAMPLE);
        xs.length = 0;
        for (let e = 0; e < edges.length; e++) {
            const edge = edges[e]!;
            if ((edge.y0 <= sy && edge.y1 > sy) || (edge.y1 <= sy && edge.y0 > sy)) {
                const t = (sy - edge.y0) / (edge.y1 - edge.y0);
                xs.push(edge.x0 + t * (edge.x1 - edge.x0));
            }
        }
        if (xs.length < 2) {
            continue;
        }
        xs.sort((a, b) => a - b);
        const rowBase = py * dim;
        for (let k = 0; k + 1 < xs.length; k += 2) {
            const xStart = xs[k]!;
            const xEnd = xs[k + 1]!;
            const scStart = Math.max(0, Math.ceil(xStart * BOWTIE_SUPERSAMPLE - 0.5));
            const scEnd = Math.min(dim * BOWTIE_SUPERSAMPLE - 1, Math.floor(xEnd * BOWTIE_SUPERSAMPLE - 0.5));
            for (let sc = scStart; sc <= scEnd; sc++) {
                const px = Math.floor(sc / BOWTIE_SUPERSAMPLE);
                coverage[rowBase + px] = coverage[rowBase + px]! + 1;
            }
        }
    }

    const maxSamples = BOWTIE_SUPERSAMPLE * BOWTIE_SUPERSAMPLE;
    const unitScale = dim / 16;

    for (let y = 0; y < dim; y++) {
        for (let x = 0; x < dim; x++) {
            const glyphAlpha = coverage[y * dim + x]! / maxSamples;
            const idx = (y * dim + x) * RGBA_CHANNELS;
            if (mode === 'template') {
                // macOS template image: pure black RGB (#000000) + anti-aliased alpha mask
                rgba[idx] = 0;
                rgba[idx + 1] = 0;
                rgba[idx + 2] = 0;
                rgba[idx + 3] = Math.round(glyphAlpha * 255);
            } else {
                // Windows/Linux: rounded MemberJunction blue badge (#264FAF) with crisp white bowtie mark
                const ux = (x + 0.5) / unitScale;
                const uy = (y + 0.5) / unitScale;
                const cx = Math.abs(ux - 8);
                const cy = Math.abs(uy - 8);
                const corner = Math.hypot(Math.max(cx - 4.8, 0), Math.max(cy - 4.8, 0));
                const bgAlpha = Math.max(0, Math.min(1, 2.7 - corner));
                if (bgAlpha <= 0) {
                    continue;
                }
                const rBg = 38; // #264FAF
                const gBg = 79;
                const bBg = 175;
                rgba[idx] = Math.round(rBg * (1 - glyphAlpha) + 255 * glyphAlpha);
                rgba[idx + 1] = Math.round(gBg * (1 - glyphAlpha) + 255 * glyphAlpha);
                rgba[idx + 2] = Math.round(bBg * (1 - glyphAlpha) + 255 * glyphAlpha);
                rgba[idx + 3] = Math.round(bgAlpha * 255);
            }
        }
    }

    return rgba;
}

/**
 * Generates a deterministic PNG buffer of the official MemberJunction bowtie/infinity
 * tray icon (`16x16` / `32x32` macOS template or `32x32` Windows/Linux color badge).
 */
export function BuildMemberJunctionBowtieTrayIconPng(
    size: number = 16,
    mode: 'template' | 'color' = 'template'
): Buffer {
    const dim = Math.max(8, Math.round(size));
    const rgba = RenderMemberJunctionBowtieTrayRgba(dim, mode);
    return EncodeRgbaToPng(rgba, dim, dim);
}

/** Convenience data-URL wrapper for {@link BuildMemberJunctionBowtieTrayIconPng}. */
export function BuildMemberJunctionBowtieTrayIconDataUrl(
    size: number = 16,
    mode: 'template' | 'color' = 'template'
): string {
    return `data:image/png;base64,${BuildMemberJunctionBowtieTrayIconPng(size, mode).toString('base64')}`;
}

/** 3x5 pixel glyphs for compact 16x16 taskbar overlay badge numerals (`0`-`9` and `+`). */
const GLYPHS_3X5: Readonly<Record<string, readonly string[]>> = {
    '0': ['111', '101', '101', '101', '111'],
    '1': ['010', '110', '010', '010', '111'],
    '2': ['111', '001', '111', '100', '111'],
    '3': ['111', '001', '111', '001', '111'],
    '4': ['101', '101', '111', '001', '001'],
    '5': ['111', '100', '111', '001', '111'],
    '6': ['111', '100', '111', '101', '111'],
    '7': ['111', '001', '010', '010', '010'],
    '8': ['111', '101', '111', '101', '111'],
    '9': ['111', '101', '111', '001', '111'],
    '+': ['000', '010', '111', '010', '000'],
};

const CRC32_TABLE: Uint32Array = buildCrc32Table();

function buildCrc32Table(): Uint32Array {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[n] = c >>> 0;
    }
    return table;
}

function crc32(bytes: Uint8Array): number {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC32_TABLE[(crc ^ bytes[i]!) & 0xff]! ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function makePngChunk(type: string, data: Uint8Array): Uint8Array {
    const chunk = new Uint8Array(12 + data.length);
    const view = new DataView(chunk.buffer);
    view.setUint32(0, data.length, false);
    chunk[4] = type.charCodeAt(0);
    chunk[5] = type.charCodeAt(1);
    chunk[6] = type.charCodeAt(2);
    chunk[7] = type.charCodeAt(3);
    chunk.set(data, 8);
    const crc = crc32(chunk.subarray(4, 8 + data.length));
    view.setUint32(8 + data.length, crc, false);
    return chunk;
}

/** Encodes raw RGBA pixels (`width * height * 4` bytes) into a standard 8-bit RGBA PNG buffer. */
export function EncodeRgbaToPng(rgba: Uint8Array, width: number, height: number): Buffer {
    const stride = width * RGBA_CHANNELS;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        const rowOffset = y * (stride + 1);
        raw[rowOffset] = 0; // PNG filter type 0 (None)
        raw.set(rgba.subarray(y * stride, (y + 1) * stride), rowOffset + 1);
    }
    const compressed = deflateSync(raw);

    const ihdr = new Uint8Array(13);
    const ihdrView = new DataView(ihdr.buffer);
    ihdrView.setUint32(0, width, false);
    ihdrView.setUint32(4, height, false);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // RGBA color type
    ihdr[10] = 0; // deflate compression
    ihdr[11] = 0; // adaptive filter method
    ihdr[12] = 0; // non-interlaced

    const ihdrChunk = makePngChunk('IHDR', ihdr);
    const idatChunk = makePngChunk('IDAT', compressed);
    const iendChunk = makePngChunk('IEND', new Uint8Array(0));
    return Buffer.concat([PNG_SIGNATURE, ihdrChunk, idatChunk, iendChunk]);
}

function setPixel(
    rgba: Uint8Array,
    width: number,
    height: number,
    x: number,
    y: number,
    r: number,
    g: number,
    b: number,
    a: number
): void {
    if (x < 0 || y < 0 || x >= width || y >= height) {
        return;
    }
    const idx = (y * width + x) * RGBA_CHANNELS;
    rgba[idx] = r;
    rgba[idx + 1] = g;
    rgba[idx + 2] = b;
    rgba[idx + 3] = a;
}

/**
 * Generates a real 16x16 RGBA PNG (`data:image/png;base64,...`) displaying a red circular
 * unread badge (`1`..`9` or `9+`) for Windows `BrowserWindow.setOverlayIcon()`.
 */
export function BuildWindowsTaskbarOverlayBadgePng(count: number): Buffer | null {
    const clamped = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
    if (clamped <= 0) {
        return null;
    }
    const rgba = new Uint8Array(OVERLAY_SIZE_PX * OVERLAY_SIZE_PX * RGBA_CHANNELS);
    const center = (OVERLAY_SIZE_PX - 1) / 2;
    const radius = 7.4;

    for (let y = 0; y < OVERLAY_SIZE_PX; y++) {
        for (let x = 0; x < OVERLAY_SIZE_PX; x++) {
            const dx = x - center;
            const dy = y - center;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist <= radius) {
                const alpha = dist > radius - 1 ? Math.round(Math.max(0, Math.min(1, radius - dist)) * 255) : 255;
                // High-contrast crimson unread indicator (#DC2626)
                setPixel(rgba, OVERLAY_SIZE_PX, OVERLAY_SIZE_PX, x, y, 220, 38, 38, alpha);
            }
        }
    }

    const label = clamped > 9 ? '9+' : String(clamped);
    const totalWidth = label.length * 3 + (label.length - 1);
    const startX = Math.floor((OVERLAY_SIZE_PX - totalWidth) / 2);
    const startY = Math.floor((OVERLAY_SIZE_PX - 5) / 2);

    let cursorX = startX;
    for (const ch of label) {
        const glyph = GLYPHS_3X5[ch];
        if (glyph) {
            for (let row = 0; row < glyph.length; row++) {
                const line = glyph[row]!;
                for (let col = 0; col < line.length; col++) {
                    if (line[col] === '1') {
                        setPixel(rgba, OVERLAY_SIZE_PX, OVERLAY_SIZE_PX, cursorX + col, startY + row, 255, 255, 255, 255);
                    }
                }
            }
        }
        cursorX += 4;
    }

    return EncodeRgbaToPng(rgba, OVERLAY_SIZE_PX, OVERLAY_SIZE_PX);
}

/** Convenience data-URL wrapper for {@link BuildWindowsTaskbarOverlayBadgePng}. */
export function BuildWindowsTaskbarOverlayBadgeDataUrl(count: number): string | null {
    const png = BuildWindowsTaskbarOverlayBadgePng(count);
    return png ? `data:image/png;base64,${png.toString('base64')}` : null;
}

/**
 * Composites a crisp red unread indicator dot with a white border onto a copy of an existing
 * BGRA/RGBA Electron `nativeImage.toBitmap()` buffer, preserving any white-label brand tray icon
 * without leaking MemberJunction colors.
 */
export function CompositeUnreadDotOntoBitmap(
    sourceBitmap: Uint8Array,
    width: number,
    height: number,
    bgraOrder: boolean = true
): Buffer {
    const out = Buffer.from(sourceBitmap);
    if (width <= 0 || height <= 0 || out.length < width * height * RGBA_CHANNELS) {
        return out;
    }
    const dotRadius = Math.max(3, Math.round(Math.min(width, height) * 0.24));
    const ringRadius = dotRadius + 1.25;
    const cx = width - dotRadius - 1;
    const cy = dotRadius + 1;

    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            const dx = x - cx;
            const dy = y - cy;
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist > ringRadius) {
                continue;
            }
            const idx = (y * width + x) * RGBA_CHANNELS;
            const isInnerDot = dist <= dotRadius;
            const r = isInnerDot ? 220 : 255;
            const g = isInnerDot ? 38 : 255;
            const b = isInnerDot ? 38 : 255;
            out[idx] = bgraOrder ? b : r;
            out[idx + 1] = g;
            out[idx + 2] = bgraOrder ? r : b;
            out[idx + 3] = 255;
        }
    }
    return out;
}
