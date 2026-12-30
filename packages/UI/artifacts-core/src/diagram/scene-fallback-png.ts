/**
 * Pure L0 legible structural PNG rasterizer for `ProjectedFrozenDiagramScene` OOXML `<a:blip>`
 * fallback companions alongside `<asvg:svgBlip>` vector artwork (§3.3).
 *
 * Uses zero external libraries or DOM/Canvas APIs — renders groups, connectors, shapes, card masks,
 * and crisp 5x7 pixel-bitmap labels into RGBA pixels and encodes an RFC-2083 PNG via existing
 * `ComputeZipCrc32` and `DeflateRawFixedHuffman` utilities.
 */

import { ComputeZipCrc32, DeflateRawFixedHuffman } from '../office/office-zip-util.js';
import type { ProjectedFrozenDiagramScene } from './project-for-freeze.js';

/** Default width (px) for legible OOXML SVG fallback PNG previews. */
export const DEFAULT_FALLBACK_PNG_WIDTH_PX = 480; // Crisp structural preview width for viewers ignoring <asvg:svgBlip>
/** Default height (px) for legible OOXML SVG fallback PNG previews. */
export const DEFAULT_FALLBACK_PNG_HEIGHT_PX = 300; // Crisp 16:10 structural preview height for Office fallback blips
/** Inset padding (px) around rendered diagram geometry inside the fallback PNG. */
const FALLBACK_PADDING_PX = 18; // Prevents edge clipping on fallback frame borders
/** Header bar height (px) reserved at top of structural preview for title and source type. */
const HEADER_BAR_HEIGHT_PX = 28; // Legible title bar inside fallback raster preview

type RgbaColor = readonly [number, number, number, number];

const FALLBACK_BG: RgbaColor = [248, 250, 252, 255];
const FALLBACK_HEADER_BG: RgbaColor = [226, 232, 240, 255];
const FALLBACK_BORDER: RgbaColor = [100, 116, 139, 255];
const FALLBACK_NODE_FILL: RgbaColor = [255, 255, 255, 255];
const FALLBACK_GROUP_FILL: RgbaColor = [241, 245, 249, 255];
const FALLBACK_MASK_FILL: RgbaColor = [254, 243, 199, 255];
const FALLBACK_TEXT: RgbaColor = [15, 23, 42, 255];
const FALLBACK_ACCENT: RgbaColor = [38, 79, 175, 255];

/** Compact 5x7 uppercase/ASCII bitmap glyphs for legible structural labels with zero font dependencies. */
const BITMAP_FONT_5X7: Readonly<Record<string, readonly string[]>> = {
    A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
    B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
    C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
    D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
    E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
    F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
    G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
    H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
    I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
    J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
    K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
    L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
    M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
    N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
    O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
    P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
    Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
    R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
    S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
    T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
    U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
    V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
    W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
    X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
    Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
    Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
    '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
    '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
    '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
    '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
    '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
    '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
    '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
    '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
    '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
    '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
    ':': ['00000', '00100', '00100', '00000', '00100', '00100', '00000'],
    '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
    '.': ['00000', '00000', '00000', '00000', '00000', '00100', '00100'],
    '/': ['00001', '00010', '00100', '00100', '01000', '10000', '00000'],
    '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
    ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
    ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
};

function parseHexRgba(css: string | undefined, fallback: RgbaColor): RgbaColor {
    if (!css) return fallback;
    const trimmed = css.trim();
    const hex6 = /^#([0-9a-f]{6})$/i.exec(trimmed);
    if (hex6) {
        const v = parseInt(hex6[1], 16);
        return [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff, 255];
    }
    const hex3 = /^#([0-9a-f]{3})$/i.exec(trimmed);
    if (hex3) {
        const h = hex3[1];
        return [parseInt(h[0] + h[0], 16), parseInt(h[1] + h[1], 16), parseInt(h[2] + h[2], 16), 255];
    }
    return fallback;
}

function setPixel(buf: Uint8Array, w: number, h: number, x: number, y: number, c: RgbaColor): void {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || iy < 0 || ix >= w || iy >= h) return;
    const idx = (iy * w + ix) * 4;
    buf[idx] = c[0];
    buf[idx + 1] = c[1];
    buf[idx + 2] = c[2];
    buf[idx + 3] = c[3];
}

function fillRect(
    buf: Uint8Array,
    w: number,
    h: number,
    x: number,
    y: number,
    rw: number,
    rh: number,
    c: RgbaColor,
): void {
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(w, Math.ceil(x + rw));
    const y1 = Math.min(h, Math.ceil(y + rh));
    for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) {
            const idx = (py * w + px) * 4;
            buf[idx] = c[0];
            buf[idx + 1] = c[1];
            buf[idx + 2] = c[2];
            buf[idx + 3] = c[3];
        }
    }
}

function strokeRect(
    buf: Uint8Array,
    w: number,
    h: number,
    x: number,
    y: number,
    rw: number,
    rh: number,
    c: RgbaColor,
    thickness = 1,
): void {
    fillRect(buf, w, h, x, y, rw, thickness, c);
    fillRect(buf, w, h, x, y + rh - thickness, rw, thickness, c);
    fillRect(buf, w, h, x, y, thickness, rh, c);
    fillRect(buf, w, h, x + rw - thickness, y, thickness, rh, c);
}

function drawLine(
    buf: Uint8Array,
    w: number,
    h: number,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    c: RgbaColor,
): void {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
    for (let i = 0; i <= steps; i++) {
        const px = x0 + (dx * i) / steps;
        const py = y0 + (dy * i) / steps;
        setPixel(buf, w, h, px, py, c);
        setPixel(buf, w, h, px + 1, py, c);
        setPixel(buf, w, h, px, py + 1, c);
    }
}

function drawText(
    buf: Uint8Array,
    w: number,
    h: number,
    text: string,
    x: number,
    y: number,
    maxWidth: number,
    c: RgbaColor,
    scale = 1,
): void {
    const clean = text.toUpperCase().replace(/[^A-Z0-9:\-./() ]/g, ' ').trim();
    const charStep = 6 * scale;
    const maxChars = Math.max(0, Math.floor(maxWidth / charStep));
    const clipped = clean.length > maxChars && maxChars > 3 ? clean.slice(0, maxChars - 1) + '.' : clean.slice(0, maxChars);
    for (let i = 0; i < clipped.length; i++) {
        const glyph = BITMAP_FONT_5X7[clipped[i]] ?? BITMAP_FONT_5X7[' '];
        const gx = x + i * charStep;
        for (let row = 0; row < glyph.length; row++) {
            const bits = glyph[row];
            for (let col = 0; col < bits.length; col++) {
                if (bits[col] === '1') {
                    fillRect(buf, w, h, gx + col * scale, y + row * scale, scale, scale, c);
                }
            }
        }
    }
}

function parsePathVertices(pathD: string): Array<{ X: number; Y: number }> {
    const pts: Array<{ X: number; Y: number }> = [];
    const regex = /[ML]\s*(-?\d+(?:\.\d+)?)[,\s]+(-?\d+(?:\.\d+)?)/gi;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(pathD)) !== null) {
        const x = Number(m[1]);
        const y = Number(m[2]);
        if (Number.isFinite(x) && Number.isFinite(y)) {
            pts.push({ X: x, Y: y });
        }
    }
    return pts;
}

function computeAdler32(data: Uint8Array): number {
    let a = 1;
    let b = 0;
    const mod = 65521;
    for (let i = 0; i < data.length; i++) {
        a = (a + data[i]) % mod;
        b = (b + a) % mod;
    }
    return ((b << 16) | a) >>> 0;
}

function writeU32Be(arr: Uint8Array, offset: number, value: number): void {
    arr[offset] = (value >>> 24) & 0xff;
    arr[offset + 1] = (value >>> 16) & 0xff;
    arr[offset + 2] = (value >>> 8) & 0xff;
    arr[offset + 3] = value & 0xff;
}

function makePngChunk(type: string, payload: Uint8Array): Uint8Array {
    const chunk = new Uint8Array(12 + payload.length);
    writeU32Be(chunk, 0, payload.length);
    for (let i = 0; i < 4; i++) {
        chunk[4 + i] = type.charCodeAt(i);
    }
    chunk.set(payload, 8);
    const crc = ComputeZipCrc32(chunk.subarray(4, 8 + payload.length));
    writeU32Be(chunk, 8 + payload.length, crc);
    return chunk;
}

/** Encodes a raw RGBA pixel buffer into a valid RFC-2083 PNG byte buffer using pure L0 zlib/CRC. */
export function EncodeRgbaToPngPure(width: number, height: number, rgba: Uint8Array): Uint8Array {
    const rowStride = width * 4 + 1;
    const raw = new Uint8Array(rowStride * height);
    for (let y = 0; y < height; y++) {
        raw[y * rowStride] = 0; // PNG filter type 0 (None)
        raw.set(rgba.subarray(y * width * 4, (y + 1) * width * 4), y * rowStride + 1);
    }
    const deflated = DeflateRawFixedHuffman(raw);
    const zlib = new Uint8Array(2 + deflated.length + 4);
    zlib[0] = 0x78; // CMF: deflate, 32K window
    zlib[1] = 0x01; // FLG: fastest, FCHECK valid ((0x78 * 256 + 0x01) % 31 === 0)
    zlib.set(deflated, 2);
    writeU32Be(zlib, 2 + deflated.length, computeAdler32(raw));

    const ihdr = new Uint8Array(13);
    writeU32Be(ihdr, 0, width);
    writeU32Be(ihdr, 4, height);
    ihdr[8] = 8; // bit depth
    ihdr[9] = 6; // color type RGBA
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
    const chunks = [sig, makePngChunk('IHDR', ihdr), makePngChunk('IDAT', zlib), makePngChunk('IEND', new Uint8Array(0))];
    const total = chunks.reduce((sum, c) => sum + c.length, 0);
    const out = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
        out.set(c, offset);
        offset += c.length;
    }
    return out;
}

/**
 * Renders a legible structural PNG raster preview of `scene` (groups, connectors, nodes, card masks,
 * and bitmap labels) for OOXML `<a:blip>` fallback alongside `<asvg:svgBlip>`.
 */
export function RenderProjectedFrozenSceneToFallbackPng(
    scene: ProjectedFrozenDiagramScene | null | undefined,
    width = DEFAULT_FALLBACK_PNG_WIDTH_PX,
    height = DEFAULT_FALLBACK_PNG_HEIGHT_PX,
): Uint8Array {
    const w = Math.max(160, Math.min(1200, Math.round(width)));
    const h = Math.max(100, Math.min(800, Math.round(height)));
    const rgba = new Uint8Array(w * h * 4);

    const bg = parseHexRgba(scene?.Theme.Background, FALLBACK_BG);
    const surface = parseHexRgba(scene?.Theme.Surface, FALLBACK_NODE_FILL);
    const surfaceCard = parseHexRgba(scene?.Theme.SurfaceCard, FALLBACK_GROUP_FILL);
    const border = parseHexRgba(scene?.Theme.BorderStrong, FALLBACK_BORDER);
    const textCol = parseHexRgba(scene?.Theme.TextPrimary, FALLBACK_TEXT);
    const accent = parseHexRgba(scene?.Theme.Accent, FALLBACK_ACCENT);
    const edgeCol = parseHexRgba(scene?.Theme.EdgeStroke, FALLBACK_BORDER);

    fillRect(rgba, w, h, 0, 0, w, h, bg);
    fillRect(rgba, w, h, 0, 0, w, HEADER_BAR_HEIGHT_PX, scene ? surfaceCard : FALLBACK_HEADER_BG);
    fillRect(rgba, w, h, 0, HEADER_BAR_HEIGHT_PX - 2, w, 2, accent);
    strokeRect(rgba, w, h, 0, 0, w, h, border, 2);

    if (!scene) {
        drawText(rgba, w, h, 'DIAGRAM VECTOR PREVIEW', 12, 10, w - 24, textCol, 1);
        drawText(rgba, w, h, 'OPEN IN SVG-CAPABLE VIEWER', 12, Math.floor(h / 2) - 4, w - 24, border, 1);
        return EncodeRgbaToPngPure(w, h, rgba);
    }

    const headerLabel = `${scene.SourceType}: ${scene.Title || scene.Primitives.PageName || scene.PageID}`;
    drawText(rgba, w, h, headerLabel, 10, 10, w - 20, textCol, 1);

    const vb = scene.Bounds;
    const availW = Math.max(1, w - FALLBACK_PADDING_PX * 2);
    const availH = Math.max(1, h - HEADER_BAR_HEIGHT_PX - FALLBACK_PADDING_PX * 2);
    const srcW = Math.max(1, vb.Width);
    const srcH = Math.max(1, vb.Height);
    const scale = Math.min(availW / srcW, availH / srcH);
    const offX = FALLBACK_PADDING_PX + (availW - srcW * scale) / 2 - vb.X * scale;
    const offY = HEADER_BAR_HEIGHT_PX + FALLBACK_PADDING_PX + (availH - srcH * scale) / 2 - vb.Y * scale;

    const tx = (sx: number): number => sx * scale + offX;
    const ty = (sy: number): number => sy * scale + offY;

    for (const g of scene.Groups) {
        const gx = tx(g.Bounds.X);
        const gy = ty(g.Bounds.Y);
        const gw = Math.max(16, g.Bounds.Width * scale);
        const gh = Math.max(16, g.Bounds.Height * scale);
        fillRect(rgba, w, h, gx, gy, gw, gh, surfaceCard);
        strokeRect(rgba, w, h, gx, gy, gw, gh, border, 1);
        if (g.Label) {
            drawText(rgba, w, h, g.Label, gx + 4, gy + 4, gw - 8, textCol, 1);
        }
    }

    for (const e of scene.Edges) {
        const pts = parsePathVertices(e.LinePathD || e.PathD);
        const strokeCol = parseHexRgba(e.Color, edgeCol);
        for (let i = 1; i < pts.length; i++) {
            drawLine(rgba, w, h, tx(pts[i - 1].X), ty(pts[i - 1].Y), tx(pts[i].X), ty(pts[i].Y), strokeCol);
        }
    }

    for (const n of scene.Nodes) {
        const nx = tx(n.Bounds.X);
        const ny = ty(n.Bounds.Y);
        const nw = Math.max(20, n.Bounds.Width * scale);
        const nh = Math.max(14, n.Bounds.Height * scale);
        fillRect(rgba, w, h, nx, ny, nw, nh, n.HasMaskedCard ? FALLBACK_MASK_FILL : surface);
        strokeRect(rgba, w, h, nx, ny, nw, nh, n.HasMaskedCard ? border : accent, 2);
        drawText(rgba, w, h, n.Label, nx + 4, ny + Math.max(3, Math.floor((nh - 7) / 2)), nw - 8, textCol, 1);
    }

    for (const a of scene.Annotations) {
        const ax = tx(a.Bounds.X);
        const ay = ty(a.Bounds.Y);
        const aw = Math.max(18, a.Bounds.Width * scale);
        const ah = Math.max(12, a.Bounds.Height * scale);
        fillRect(rgba, w, h, ax, ay, aw, ah, FALLBACK_MASK_FILL);
        strokeRect(rgba, w, h, ax, ay, aw, ah, border, 1);
        drawText(rgba, w, h, a.Text, ax + 3, ay + 3, aw - 6, textCol, 1);
    }

    return EncodeRgbaToPngPure(w, h, rgba);
}
