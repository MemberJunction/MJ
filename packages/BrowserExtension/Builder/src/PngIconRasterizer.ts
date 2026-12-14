/**
 * @fileoverview Pure Node.js RGBA PNG rasterizer for generating real 16x16, 32x32, 48x48,
 * and 128x128 white-label brand icons from `ThemeSeeds` without native image binaries.
 *
 * @module @memberjunction/browser-extension-builder
 */

import * as zlib from 'node:zlib';

/**
 * Standard Chrome/Edge/Firefox/Safari WebExtension icon pixel dimensions.
 */
export type BrandIconPixelSize = 16 | 32 | 48 | 128;

interface RgbColor {
    r: number;
    g: number;
    b: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Parses a `#RGB` or `#RRGGBB` hex color string into 8-bit RGB channels.
 */
function parseHexRgb(hex: string, fallback: RgbColor): RgbColor {
    const clean = hex.trim().replace(/^#/, '');
    if (clean.length === 3 && /^[0-9a-fA-F]{3}$/.test(clean)) {
        return {
            r: parseInt(clean[0] + clean[0], 16),
            g: parseInt(clean[1] + clean[1], 16),
            b: parseInt(clean[2] + clean[2], 16),
        };
    }
    if (clean.length === 6 && /^[0-9a-fA-F]{6}$/.test(clean)) {
        return {
            r: parseInt(clean.slice(0, 2), 16),
            g: parseInt(clean.slice(2, 4), 16),
            b: parseInt(clean.slice(4, 6), 16),
        };
    }
    return fallback;
}

function computeCrc32(buf: Buffer): number {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
        crc ^= buf[i];
        for (let j = 0; j < 8; j++) {
            crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
        }
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function buildPngChunk(type: string, data: Buffer): Buffer {
    const typeBuf = Buffer.from(type, 'ascii');
    const lengthBuf = Buffer.alloc(4);
    lengthBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(computeCrc32(crcInput), 0);
    return Buffer.concat([lengthBuf, typeBuf, data, crcBuf]);
}

function lerpChannel(a: number, b: number, t: number): number {
    return Math.max(0, Math.min(255, Math.round(a + (b - a) * t)));
}

/**
 * Rasterizes a real `size x size` RGBA PNG icon featuring a rounded-square brand gradient badge
 * derived from `primaryHex` / `accentHex` and a centered white geometric glyph.
 */
export function RasterizeBrandIconPng(
    size: number,
    primaryHex: string,
    accentHex?: string
): Buffer {
    const dim = Math.max(16, Math.round(size));
    const primary = parseHexRgb(primaryHex, { r: 0, g: 118, b: 182 });
    const accent = parseHexRgb(accentHex ?? primaryHex, {
        r: Math.min(255, primary.r + 48),
        g: Math.min(255, primary.g + 48),
        b: Math.min(255, primary.b + 48),
    });

    const stride = 1 + dim * 4;
    const raw = Buffer.alloc(stride * dim);
    const cornerRadius = dim * 0.22;
    const half = dim / 2;
    const innerBound = half - cornerRadius;
    const ringOuter = dim * 0.30;
    const ringInner = dim * 0.16;

    for (let y = 0; y < dim; y++) {
        const rowOffset = y * stride;
        raw[rowOffset] = 0; // PNG filter type 0 (None)
        const py = y + 0.5;
        const dy = Math.abs(py - half);

        for (let x = 0; x < dim; x++) {
            const px = x + 0.5;
            const dx = Math.abs(px - half);
            const pixelOffset = rowOffset + 1 + x * 4;

            // Signed distance to rounded-square edge for clean anti-aliased alpha
            const qx = Math.max(dx - innerBound, 0);
            const qy = Math.max(dy - innerBound, 0);
            const distFromEdge = Math.hypot(qx, qy) - cornerRadius;

            let alpha = 255;
            if (distFromEdge > 0.5) {
                alpha = 0;
            } else if (distFromEdge > -0.5) {
                alpha = Math.round((0.5 - distFromEdge) * 255);
            }

            if (alpha === 0) {
                raw[pixelOffset] = 0;
                raw[pixelOffset + 1] = 0;
                raw[pixelOffset + 2] = 0;
                raw[pixelOffset + 3] = 0;
                continue;
            }

            // Diagonal brand gradient from primary (top-left) to accent (bottom-right)
            const gradT = (px / dim + py / dim) * 0.5;
            let r = lerpChannel(primary.r, accent.r, gradT);
            let g = lerpChannel(primary.g, accent.g, gradT);
            let b = lerpChannel(primary.b, accent.b, gradT);

            // Centered crisp white ring/aperture mark for instant visual recognition at 16-128px
            const centerDist = Math.hypot(px - half, py - half);
            const isRing = centerDist <= ringOuter && centerDist >= ringInner;
            const isCenterDot = centerDist <= dim * 0.08;
            if (isRing || isCenterDot) {
                r = 255;
                g = 255;
                b = 255;
            }

            raw[pixelOffset] = r;
            raw[pixelOffset + 1] = g;
            raw[pixelOffset + 2] = b;
            raw[pixelOffset + 3] = alpha;
        }
    }

    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(dim, 0);
    ihdr.writeUInt32BE(dim, 4);
    ihdr[8] = 8; // bit depth: 8
    ihdr[9] = 6; // color type: RGBA
    ihdr[10] = 0; // compression: deflate
    ihdr[11] = 0; // filter: adaptive
    ihdr[12] = 0; // interlace: none

    const idatData = zlib.deflateSync(raw);

    return Buffer.concat([
        PNG_SIGNATURE,
        buildPngChunk('IHDR', ihdr),
        buildPngChunk('IDAT', idatData),
        buildPngChunk('IEND', Buffer.alloc(0)),
    ]);
}

/**
 * Reads the PNG header and returns `{ Width, Height }` after verifying the PNG signature and `IHDR` chunk.
 */
export function ParsePngDimensions(pngBuffer: Buffer): { Width: number; Height: number } {
    if (pngBuffer.length < 24 || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
        throw new Error('Invalid PNG binary signature.');
    }
    const chunkType = pngBuffer.subarray(12, 16).toString('ascii');
    if (chunkType !== 'IHDR') {
        throw new Error(`Expected IHDR chunk, found "${chunkType}".`);
    }
    return {
        Width: pngBuffer.readUInt32BE(16),
        Height: pngBuffer.readUInt32BE(20),
    };
}
