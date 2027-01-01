/**
 * @fileoverview Pure Node.js PNG generator for Windows taskbar overlay badges and
 * brand-preserving unread tray badge compositing (zero external native image dependencies).
 *
 * Electron's `nativeImage.createFromDataURL()` decodes PNG/JPEG/ICO only (not SVG), so
 * producing genuine RGBA PNG buffers via `node:zlib` guarantees crisp rendering on Windows 10/11
 * without leaking generic branding onto white-label tray icons.
 */

import { deflateSync } from 'node:zlib';

const PNG_SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);
const OVERLAY_SIZE_PX = 16; // Windows taskbar overlay icons are rendered at 16x16 logical px
const RGBA_CHANNELS = 4; // 8-bit Red, Green, Blue, Alpha per pixel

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
