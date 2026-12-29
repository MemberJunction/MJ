/**
 * @fileoverview Deterministic cross-platform native icon, splash, adaptive foreground,
 * tray template, `.ico`, and `.icns` generator for `@memberjunction/native-brand-builder`.
 *
 * Supports both `.svg` and `.png` sources:
 * - Uses `@resvg/resvg-js` for deterministic, cross-platform, alpha-preserving SVG rasterization
 * - Includes a self-contained pure-Node RGBA PNG decoder/resizer/encoder, multi-size `.ico`
 *   encoder, `.icns` encoder, and deterministic brand-badge rasterizer for omitted optional assets.
 *
 * @module @memberjunction/native-brand-builder
 */

import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { Resvg } from '@resvg/resvg-js';
import {
    ResolveContainedBrandAssetPath,
    type BrandStampTarget,
    type NativeBrandAppConfig,
    type StampedDesktopAssets,
    type StampedExtensionAssets,
    type StampedMobileAssets,
} from './BrandAppSchema.js';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_IHDR_DATA_LENGTH = 13; // PNG specification fixed IHDR payload length in bytes
const PNG_MIN_HEADER_BYTES = 33; // 8B signature + 4B len + 4B 'IHDR' + 13B data + 4B CRC32
const MIN_ICON_PIXEL_SIZE = 1; // Minimum valid 1x1 pixel image dimension
const MAX_ICON_PIXEL_SIZE = 2048; // Upper safety bound for rasterized native icon/splash dimensions
const ICO_HEADER_BYTES = 6; // Windows ICO specification fixed file header length
const ICO_ENTRY_BYTES = 16; // Windows ICO specification fixed directory entry length
const ICNS_HEADER_BYTES = 8; // Apple ICNS specification 4-byte magic + 4-byte length header
const MOBILE_ICON_SIZE = 1024; // Apple App Store & Expo standard square app icon dimension
const MOBILE_SPLASH_ICON_SIZE = 1024; // Expo splash-icon square asset dimension
const MOBILE_NOTIFICATION_ICON_SIZE = 96; // Android/Expo high-DPI notification icon dimension
const MOBILE_FAVICON_SIZE = 48; // Standard favicon PNG dimension
const DESKTOP_ROOT_PNG_SIZE = 512; // Standard desktop 512x512 icon.png dimension
const TRAY_ICON_SIZE = 32; // Standard Windows/Linux tray icon dimension
const TRAY_TEMPLATE_1X_SIZE = 16; // macOS menu-bar 1x template icon dimension
const TRAY_TEMPLATE_2X_SIZE = 32; // macOS Retina menu-bar @2x template icon dimension

const EXTENSION_ICON_SIZES: readonly [16, 32, 48, 128] = [16, 32, 48, 128]; // Standard MV3 WebExtension toolbar and store icon dimensions
const LINUX_ICON_SIZES: readonly number[] = [16, 32, 48, 64, 128, 256, 512];
const ICO_SIZES: readonly number[] = [16, 24, 32, 48, 64, 128, 256];
const ICNS_ICONSET_ENTRIES: ReadonlyArray<{ readonly Name: string; readonly Size: number }> = [
    { Name: 'icon_16x16.png', Size: 16 },
    { Name: 'icon_16x16@2x.png', Size: 32 },
    { Name: 'icon_32x32.png', Size: 32 },
    { Name: 'icon_32x32@2x.png', Size: 64 },
    { Name: 'icon_128x128.png', Size: 128 },
    { Name: 'icon_128x128@2x.png', Size: 256 },
    { Name: 'icon_256x256.png', Size: 256 },
    { Name: 'icon_256x256@2x.png', Size: 512 },
    { Name: 'icon_512x512.png', Size: 512 },
    { Name: 'icon_512x512@2x.png', Size: 1024 },
];

interface RgbColor {
    readonly R: number;
    readonly G: number;
    readonly B: number;
}

interface RgbaImage {
    readonly Width: number;
    readonly Height: number;
    readonly Data: Uint8Array;
}

/** Input options for {@link GenerateExtensionIconSet}. */
export interface GenerateExtensionIconSetOptions {
    /** Path to a square `.svg` or `.png` source icon, or `null` to rasterize a deterministic fallback badge. */
    readonly SourcePath: string | null;
    /** Target directory receiving `icon-16.png`, `icon-32.png`, `icon-48.png`, and `icon-128.png`. */
    readonly OutputDir: string;
    /** Primary hex fallback color when `SourcePath` is `null`. */
    readonly FallbackPrimaryColor: string;
    /** Optional accent hex fallback color when `SourcePath` is `null`. */
    readonly FallbackAccentColor?: string;
}

/** Input options for {@link GenerateNativeBrandAssets}. */
export interface GenerateNativeBrandAssetsOptions {
    /** Validated brand app configuration. */
    readonly Config: NativeBrandAppConfig;
    /** Directory containing `brand-app.config.json` for resolving relative asset paths. */
    readonly ConfigDir: string;
    /** Target output root directory (assets are written under `<OutputDir>/assets/...`). */
    readonly OutputDir: string;
    /** Target platform subset (`'mobile' | 'desktop' | 'extension' | 'all'`). */
    readonly Target: BrandStampTarget;
}

/** Result returned by {@link GenerateNativeBrandAssets}. */
export interface GeneratedNativeBrandAssetsResult {
    readonly Mobile?: StampedMobileAssets;
    readonly Desktop?: StampedDesktopAssets;
    readonly Extension?: StampedExtensionAssets;
    readonly GeneratedFiles: readonly string[];
}

function parseHexRgb(hex: string, fallback: RgbColor): RgbColor {
    const clean = (hex ?? '').trim().replace(/^#/, '');
    if (clean.length === 3 && /^[0-9a-fA-F]{3}$/.test(clean)) {
        return {
            R: parseInt(clean[0] + clean[0], 16),
            G: parseInt(clean[1] + clean[1], 16),
            B: parseInt(clean[2] + clean[2], 16),
        };
    }
    if (clean.length === 6 && /^[0-9a-fA-F]{6}$/.test(clean)) {
        return {
            R: parseInt(clean.slice(0, 2), 16),
            G: parseInt(clean.slice(2, 4), 16),
            B: parseInt(clean.slice(4, 6), 16),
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
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(computeCrc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lengthBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaToPng(image: RgbaImage): Buffer {
    const { Width, Height, Data } = image;
    const stride = 1 + Width * 4;
    const raw = Buffer.alloc(stride * Height);
    for (let y = 0; y < Height; y++) {
        const rowOffset = y * stride;
        raw[rowOffset] = 0;
        const srcStart = y * Width * 4;
        raw.set(Data.subarray(srcStart, srcStart + Width * 4), rowOffset + 1);
    }
    const ihdr = Buffer.alloc(PNG_IHDR_DATA_LENGTH);
    ihdr.writeUInt32BE(Width, 0);
    ihdr.writeUInt32BE(Height, 4);
    ihdr[8] = 8; // 8-bit depth
    ihdr[9] = 6; // RGBA color type
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const idatData = zlib.deflateSync(raw, { level: 9 });
    return Buffer.concat([
        PNG_SIGNATURE,
        buildPngChunk('IHDR', ihdr),
        buildPngChunk('IDAT', idatData),
        buildPngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function paethPredictor(a: number, b: number, c: number): number {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    if (pb <= pc) return b;
    return c;
}

function decodePngToRgba(pngBuffer: Buffer): RgbaImage | null {
    const { Width, Height } = ParsePngDimensions(pngBuffer);
    const bitDepth = pngBuffer[24];
    const colorType = pngBuffer[25];
    const interlace = pngBuffer[28];
    if (bitDepth !== 8 || interlace !== 0) {
        return null;
    }

    const channelsByType: Readonly<Record<number, number>> = { 0: 1, 2: 3, 4: 2, 6: 4 };
    const bpp = channelsByType[colorType];
    if (!bpp) {
        return null;
    }

    const idatChunks: Buffer[] = [];
    let offset = 8;
    while (offset + 12 <= pngBuffer.length) {
        const length = pngBuffer.readUInt32BE(offset);
        const type = pngBuffer.subarray(offset + 4, offset + 8).toString('ascii');
        const dataStart = offset + 8;
        const dataEnd = dataStart + length;
        if (dataEnd + 4 > pngBuffer.length) {
            break;
        }
        if (type === 'IDAT') {
            idatChunks.push(pngBuffer.subarray(dataStart, dataEnd));
        } else if (type === 'IEND') {
            break;
        }
        offset = dataEnd + 4;
    }

    const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
    const rowBytes = Width * bpp;
    const reconstructed = new Uint8Array(Height * rowBytes);
    unfilterPngScanlines(inflated, reconstructed, Height, rowBytes, bpp);

    const rgba = new Uint8Array(Width * Height * 4);
    for (let i = 0; i < Width * Height; i++) {
        const src = i * bpp;
        const dst = i * 4;
        if (colorType === 6) {
            rgba[dst] = reconstructed[src];
            rgba[dst + 1] = reconstructed[src + 1];
            rgba[dst + 2] = reconstructed[src + 2];
            rgba[dst + 3] = reconstructed[src + 3];
        } else if (colorType === 2) {
            rgba[dst] = reconstructed[src];
            rgba[dst + 1] = reconstructed[src + 1];
            rgba[dst + 2] = reconstructed[src + 2];
            rgba[dst + 3] = 255;
        } else if (colorType === 4) {
            rgba[dst] = reconstructed[src];
            rgba[dst + 1] = reconstructed[src];
            rgba[dst + 2] = reconstructed[src];
            rgba[dst + 3] = reconstructed[src + 1];
        } else {
            rgba[dst] = reconstructed[src];
            rgba[dst + 1] = reconstructed[src];
            rgba[dst + 2] = reconstructed[src];
            rgba[dst + 3] = 255;
        }
    }
    return { Width, Height, Data: rgba };
}

function unfilterPngScanlines(
    inflated: Buffer,
    out: Uint8Array,
    height: number,
    rowBytes: number,
    bpp: number
): void {
    const stride = rowBytes + 1;
    for (let y = 0; y < height; y++) {
        const filterType = inflated[y * stride];
        const dstRow = y * rowBytes;
        const prevRow = (y - 1) * rowBytes;
        for (let x = 0; x < rowBytes; x++) {
            const rawByte = inflated[y * stride + 1 + x];
            const a = x >= bpp ? out[dstRow + x - bpp] : 0;
            const b = y > 0 ? out[prevRow + x] : 0;
            const c = x >= bpp && y > 0 ? out[prevRow + x - bpp] : 0;
            let value = rawByte;
            if (filterType === 1) value = (rawByte + a) & 0xff;
            else if (filterType === 2) value = (rawByte + b) & 0xff;
            else if (filterType === 3) value = (rawByte + ((a + b) >> 1)) & 0xff;
            else if (filterType === 4) value = (rawByte + paethPredictor(a, b, c)) & 0xff;
            out[dstRow + x] = value;
        }
    }
}

function resizeRgbaBilinear(src: RgbaImage, targetWidth: number, targetHeight: number): RgbaImage {
    if (src.Width === targetWidth && src.Height === targetHeight) {
        return src;
    }
    const dst = new Uint8Array(targetWidth * targetHeight * 4);
    const scaleX = src.Width / targetWidth;
    const scaleY = src.Height / targetHeight;

    for (let y = 0; y < targetHeight; y++) {
        const srcY = Math.max(0, Math.min(src.Height - 1, (y + 0.5) * scaleY - 0.5));
        const y0 = Math.floor(srcY);
        const y1 = Math.min(src.Height - 1, y0 + 1);
        const wy = srcY - y0;

        for (let x = 0; x < targetWidth; x++) {
            const srcX = Math.max(0, Math.min(src.Width - 1, (x + 0.5) * scaleX - 0.5));
            const x0 = Math.floor(srcX);
            const x1 = Math.min(src.Width - 1, x0 + 1);
            const wx = srcX - x0;

            const idx00 = (y0 * src.Width + x0) * 4;
            const idx10 = (y0 * src.Width + x1) * 4;
            const idx01 = (y1 * src.Width + x0) * 4;
            const idx11 = (y1 * src.Width + x1) * 4;
            const outIdx = (y * targetWidth + x) * 4;

            for (let ch = 0; ch < 4; ch++) {
                const top = src.Data[idx00 + ch] * (1 - wx) + src.Data[idx10 + ch] * wx;
                const bottom = src.Data[idx01 + ch] * (1 - wx) + src.Data[idx11 + ch] * wx;
                dst[outIdx + ch] = Math.round(top * (1 - wy) + bottom * wy);
            }
        }
    }
    return { Width: targetWidth, Height: targetHeight, Data: dst };
}

function convertRgbaToMonochromeTemplate(src: RgbaImage): RgbaImage {
    const out = new Uint8Array(src.Data.length);
    for (let i = 0; i < src.Width * src.Height; i++) {
        const idx = i * 4;
        const alpha = src.Data[idx + 3];
        out[idx] = 0;
        out[idx + 1] = 0;
        out[idx + 2] = 0;
        out[idx + 3] = alpha;
    }
    return { Width: src.Width, Height: src.Height, Data: out };
}

function assertValidPixelSize(size: number): void {
    if (
        typeof size !== 'number' ||
        !Number.isFinite(size) ||
        !Number.isInteger(size) ||
        size < MIN_ICON_PIXEL_SIZE ||
        size > MAX_ICON_PIXEL_SIZE
    ) {
        throw new RangeError(
            `Icon size must be an integer between ${MIN_ICON_PIXEL_SIZE} and ${MAX_ICON_PIXEL_SIZE} (received ${String(size)}).`
        );
    }
}

/**
 * Deterministically rasterizes a crisp `size x size` rounded-square brand badge RGBA PNG
 * from `primaryHex` and `accentHex` using pure Node.js (zero native binaries).
 */
export function RasterizeBadgePng(size: number, primaryHex: string, accentHex?: string): Buffer {
    assertValidPixelSize(size);
    const primary = parseHexRgb(primaryHex, { R: 0, G: 118, B: 182 });
    const accent = parseHexRgb(accentHex ?? primaryHex, {
        R: Math.min(255, primary.R + 48),
        G: Math.min(255, primary.G + 48),
        B: Math.min(255, primary.B + 48),
    });

    const data = new Uint8Array(size * size * 4);
    const cornerRadius = size * 0.22;
    const half = size / 2;
    const innerBound = half - cornerRadius;
    const ringOuter = size * 0.30;
    const ringInner = size * 0.16;

    for (let y = 0; y < size; y++) {
        const py = y + 0.5;
        const dy = Math.abs(py - half);
        for (let x = 0; x < size; x++) {
            const px = x + 0.5;
            const dx = Math.abs(px - half);
            const idx = (y * size + x) * 4;
            const distFromEdge = Math.hypot(Math.max(dx - innerBound, 0), Math.max(dy - innerBound, 0)) - cornerRadius;

            let alpha = 255;
            if (distFromEdge > 0.5) alpha = 0;
            else if (distFromEdge > -0.5) alpha = Math.round((0.5 - distFromEdge) * 255);
            if (alpha === 0) continue;

            const gradT = (px / size + py / size) * 0.5;
            let r = Math.round(primary.R + (accent.R - primary.R) * gradT);
            let g = Math.round(primary.G + (accent.G - primary.G) * gradT);
            let b = Math.round(primary.B + (accent.B - primary.B) * gradT);

            const centerDist = Math.hypot(px - half, py - half);
            if ((centerDist <= ringOuter && centerDist >= ringInner) || centerDist <= size * 0.08) {
                r = 255;
                g = 255;
                b = 255;
            }
            data[idx] = r;
            data[idx + 1] = g;
            data[idx + 2] = b;
            data[idx + 3] = alpha;
        }
    }
    return encodeRgbaToPng({ Width: size, Height: size, Data: data });
}

/**
 * Deterministically rasterizes a monochrome alpha-mask tray/notification template PNG
 * (`rgba(0, 0, 0, alpha)`) suitable for macOS menu-bar template images and Android status icons.
 */
export function RasterizeMonochromeTemplatePng(size: number): Buffer {
    assertValidPixelSize(size);
    const data = new Uint8Array(size * size * 4);
    const half = size / 2;
    const outerRadius = size * 0.38;
    const innerRadius = size * 0.22;
    const dotRadius = size * 0.11;

    for (let y = 0; y < size; y++) {
        const py = y + 0.5;
        for (let x = 0; x < size; x++) {
            const px = x + 0.5;
            const dist = Math.hypot(px - half, py - half);
            const inRing = dist <= outerRadius && dist >= innerRadius;
            const inDot = dist <= dotRadius;
            if (inRing || inDot) {
                const idx = (y * size + x) * 4;
                data[idx + 3] = 255;
            }
        }
    }
    return encodeRgbaToPng({ Width: size, Height: size, Data: data });
}

/**
 * Reads and verifies the 33-byte PNG signature, IHDR length, chunk type, and CRC32 checksum,
 * returning `{ Width, Height }`.
 */
export function ParsePngDimensions(pngBuffer: Buffer): { readonly Width: number; readonly Height: number } {
    if (pngBuffer.length < PNG_MIN_HEADER_BYTES || !pngBuffer.subarray(0, 8).equals(PNG_SIGNATURE)) {
        throw new Error('Invalid PNG binary signature or truncated IHDR header.');
    }
    const ihdrLength = pngBuffer.readUInt32BE(8);
    if (ihdrLength !== PNG_IHDR_DATA_LENGTH) {
        throw new Error(`Invalid IHDR chunk length: expected ${PNG_IHDR_DATA_LENGTH}, found ${ihdrLength}.`);
    }
    const chunkType = pngBuffer.subarray(12, 16).toString('ascii');
    if (chunkType !== 'IHDR') {
        throw new Error(`Expected IHDR chunk, found "${chunkType}".`);
    }
    const expectedCrc = computeCrc32(pngBuffer.subarray(12, 29));
    const actualCrc = pngBuffer.readUInt32BE(29);
    if (expectedCrc !== actualCrc) {
        throw new Error('Invalid IHDR CRC32 checksum.');
    }
    const width = pngBuffer.readUInt32BE(16);
    const height = pngBuffer.readUInt32BE(20);
    if (width === 0 || height === 0) {
        throw new Error(`Invalid PNG dimensions: ${width}x${height}.`);
    }
    return { Width: width, Height: height };
}

/**
 * Encodes a multi-resolution Windows `.ico` container wrapping PNG frames (Vista+ standard).
 */
export function EncodeMultiSizeIco(
    pngFrames: ReadonlyArray<{ readonly Size: number; readonly Png: Buffer }>
): Buffer {
    const count = pngFrames.length;
    const dirSize = ICO_HEADER_BYTES + count * ICO_ENTRY_BYTES;
    const header = Buffer.alloc(ICO_HEADER_BYTES);
    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(count, 4);

    const entries: Buffer[] = [];
    const payloads: Buffer[] = [];
    let offset = dirSize;

    for (const frame of pngFrames) {
        const entry = Buffer.alloc(ICO_ENTRY_BYTES);
        entry[0] = frame.Size >= 256 ? 0 : frame.Size;
        entry[1] = frame.Size >= 256 ? 0 : frame.Size;
        entry[2] = 0;
        entry[3] = 0;
        entry.writeUInt16LE(1, 4);
        entry.writeUInt16LE(32, 6);
        entry.writeUInt32LE(frame.Png.length, 8);
        entry.writeUInt32LE(offset, 12);
        entries.push(entry);
        payloads.push(frame.Png);
        offset += frame.Png.length;
    }

    return Buffer.concat([header, ...entries, ...payloads]);
}

/**
 * Encodes a macOS `.icns` container directly from PNG buffers (`icp4`..`ic10` chunks).
 */
export function EncodeIcnsFromPngMap(pngBySize: ReadonlyMap<number, Buffer>): Buffer {
    const typeBySize: ReadonlyArray<readonly [number, string]> = [
        [16, 'icp4'],
        [32, 'icp5'],
        [64, 'icp6'],
        [128, 'ic07'],
        [256, 'ic08'],
        [512, 'ic09'],
        [1024, 'ic10'],
    ];
    const chunks: Buffer[] = [];
    for (const [size, osType] of typeBySize) {
        const png = pngBySize.get(size);
        if (!png) continue;
        const chunkHeader = Buffer.alloc(ICNS_HEADER_BYTES);
        chunkHeader.write(osType, 0, 4, 'ascii');
        chunkHeader.writeUInt32BE(ICNS_HEADER_BYTES + png.length, 4);
        chunks.push(chunkHeader, png);
    }
    const body = Buffer.concat(chunks);
    const fileHeader = Buffer.alloc(ICNS_HEADER_BYTES);
    fileHeader.write('icns', 0, 4, 'ascii');
    fileHeader.writeUInt32BE(ICNS_HEADER_BYTES + body.length, 4);
    return Buffer.concat([fileHeader, body]);
}

/** Verifies basic binary integrity of a Windows `.ico` buffer and returns its frame count. */
export function VerifyIcoBuffer(icoBuffer: Buffer): { readonly FrameCount: number } {
    if (icoBuffer.length < ICO_HEADER_BYTES) {
        throw new Error('ICO buffer is truncated.');
    }
    const reserved = icoBuffer.readUInt16LE(0);
    const type = icoBuffer.readUInt16LE(2);
    const frameCount = icoBuffer.readUInt16LE(4);
    if (reserved !== 0 || type !== 1 || frameCount === 0) {
        throw new Error(`Invalid ICO header (reserved=${reserved}, type=${type}, count=${frameCount}).`);
    }
    return { FrameCount: frameCount };
}

/** Verifies basic binary integrity of a macOS `.icns` buffer and returns its declared byte length. */
export function VerifyIcnsBuffer(icnsBuffer: Buffer): { readonly ByteLength: number } {
    if (icnsBuffer.length < ICNS_HEADER_BYTES) {
        throw new Error('ICNS buffer is truncated.');
    }
    const magic = icnsBuffer.subarray(0, 4).toString('ascii');
    const declaredLength = icnsBuffer.readUInt32BE(4);
    if (magic !== 'icns' || declaredLength !== icnsBuffer.length) {
        throw new Error(
            `Invalid ICNS container (magic="${magic}", declared=${declaredLength}, actual=${icnsBuffer.length}).`
        );
    }
    return { ByteLength: declaredLength };
}

function fitRgbaOntoSquareCanvas(src: RgbaImage, size: number): RgbaImage {
    if (src.Width === size && src.Height === size) {
        return src;
    }
    const scale = Math.min(size / src.Width, size / src.Height);
    const scaledW = Math.max(1, Math.min(size, Math.round(src.Width * scale)));
    const scaledH = Math.max(1, Math.min(size, Math.round(src.Height * scale)));
    const resized = resizeRgbaBilinear(src, scaledW, scaledH);
    const canvas = new Uint8Array(size * size * 4);
    const offsetX = Math.floor((size - scaledW) / 2);
    const offsetY = Math.floor((size - scaledH) / 2);
    for (let y = 0; y < scaledH; y++) {
        const srcStart = y * scaledW * 4;
        const dstStart = ((y + offsetY) * size + offsetX) * 4;
        canvas.set(resized.Data.subarray(srcStart, srcStart + scaledW * 4), dstStart);
    }
    return { Width: size, Height: size, Data: canvas };
}

function rasterizeSvgToSizes(svgPath: string, sizes: readonly number[]): Map<number, Buffer> {
    const svgContent = fs.readFileSync(svgPath, 'utf8');
    if (svgContent.trim().length === 0) {
        throw new Error(`Brand SVG source "${svgPath}" is empty.`);
    }

    const results = new Map<number, Buffer>();
    for (const size of sizes) {
        assertValidPixelSize(size);
        try {
            const resvg = new Resvg(svgContent, {
                fitTo: { mode: 'width', value: size },
                font: { loadSystemFonts: false },
            });
            const rendered = resvg.render();
            if (rendered.width <= 0 || rendered.height <= 0) {
                throw new Error(`SVG rendered empty dimensions (${rendered.width}x${rendered.height}).`);
            }
            const pngBuffer = Buffer.from(rendered.asPng());
            if (rendered.width === size && rendered.height === size) {
                results.set(size, pngBuffer);
            } else {
                const decoded = decodePngToRgba(pngBuffer);
                if (!decoded) {
                    throw new Error('Could not decode rasterized SVG PNG buffer to RGBA.');
                }
                results.set(size, encodeRgbaToPng(fitRgbaOntoSquareCanvas(decoded, size)));
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            throw new Error(`Failed to rasterize brand SVG "${svgPath}" at ${size}x${size}: ${msg}`);
        }
    }
    return results;
}

function resizePngBufferToSizes(
    pngBuffer: Buffer,
    sizes: readonly number[],
    tempDir?: string
): Map<number, Buffer> {
    const decoded = decodePngToRgba(pngBuffer);
    const results = new Map<number, Buffer>();
    if (decoded) {
        for (const size of sizes) {
            const resized = resizeRgbaBilinear(decoded, size, size);
            results.set(size, encodeRgbaToPng(resized));
        }
        return results;
    }

    // Fallback for indexed/16-bit PNGs on macOS using `sips`
    if (process.platform === 'darwin') {
        const scratch = tempDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-png-'));
        const ownScratch = tempDir === undefined;
        try {
            const masterPath = path.join(scratch, 'master.png');
            fs.writeFileSync(masterPath, pngBuffer);
            for (const size of sizes) {
                const outPath = path.join(scratch, `resized-${size}.png`);
                execFileSync('sips', ['-z', String(size), String(size), masterPath, '--out', outPath], {
                    stdio: 'pipe',
                });
                results.set(size, fs.readFileSync(outPath));
            }
            return results;
        } finally {
            if (ownScratch) {
                fs.rmSync(scratch, { recursive: true, force: true });
            }
        }
    }

    throw new Error('Unsupported PNG color type or bit depth; supply an 8-bit RGB/RGBA PNG or SVG.');
}

function rasterizeSourceToSizes(
    sourcePath: string | null,
    sizes: readonly number[],
    fallbackPrimary: string,
    fallbackAccent: string | undefined,
    monochromeTemplate: boolean
): Map<number, Buffer> {
    const uniqueSizes = Array.from(new Set(sizes)).sort((a, b) => a - b);

    if (sourcePath) {
        if (!fs.existsSync(sourcePath)) {
            throw new Error(`Brand source asset not found: ${sourcePath}`);
        }
        const ext = path.extname(sourcePath).toLowerCase();
        let rendered: Map<number, Buffer>;
        if (ext === '.png') {
            rendered = resizePngBufferToSizes(fs.readFileSync(sourcePath), uniqueSizes);
        } else if (ext === '.svg') {
            rendered = rasterizeSvgToSizes(sourcePath, uniqueSizes);
        } else {
            throw new Error(`Unsupported brand source asset extension "${ext}" for "${sourcePath}".`);
        }

        if (!monochromeTemplate) {
            return rendered;
        }
        const mono = new Map<number, Buffer>();
        for (const [size, buf] of rendered.entries()) {
            const decoded = decodePngToRgba(buf);
            if (!decoded) {
                throw new Error(`Failed to decode rasterized monochrome template image for "${sourcePath}" (${size}x${size}).`);
            }
            mono.set(size, encodeRgbaToPng(convertRgbaToMonochromeTemplate(decoded)));
        }
        return mono;
    }

    const fallbackMap = new Map<number, Buffer>();
    for (const size of uniqueSizes) {
        fallbackMap.set(
            size,
            monochromeTemplate
                ? RasterizeMonochromeTemplatePng(size)
                : RasterizeBadgePng(size, fallbackPrimary, fallbackAccent)
        );
    }
    return fallbackMap;
}

function writeIcnsFile(icnsPath: string, pngBySize: ReadonlyMap<number, Buffer>): void {
    if (process.platform === 'darwin') {
        const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-native-brand-icns-'));
        try {
            const iconsetDir = path.join(tempDir, 'brand.iconset');
            fs.mkdirSync(iconsetDir, { recursive: true });
            for (const entry of ICNS_ICONSET_ENTRIES) {
                const buf = pngBySize.get(entry.Size);
                if (buf) {
                    fs.writeFileSync(path.join(iconsetDir, entry.Name), buf);
                }
            }
            execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', icnsPath], { stdio: 'pipe' });
            return;
        } catch {
            // Fall through cleanly to pure-JS ICNS encoder
        } finally {
            fs.rmSync(tempDir, { recursive: true, force: true });
        }
    }
    fs.writeFileSync(icnsPath, EncodeIcnsFromPngMap(pngBySize));
}

function resolveOptionalAssetPath(configDir: string, relativePath: string | undefined, fieldName: string): string | null {
    if (!relativePath || relativePath.trim().length === 0) {
        return null;
    }
    return ResolveContainedBrandAssetPath(configDir, relativePath, fieldName);
}

/**
 * Shared `@resvg/resvg-js` SVG / RGBA PNG single-size rasterizer exported for reuse by
 * both `NativeBrandBuilder` and `@memberjunction/browser-extension-builder` (zero parallel clones).
 */
export function RasterizeBrandSourceToPng(
    sourcePath: string | null,
    size: number,
    fallbackColor: string,
    fallbackAccentColor?: string
): Buffer {
    assertValidPixelSize(size);
    const rendered = rasterizeSourceToSizes(
        sourcePath,
        [size],
        fallbackColor,
        fallbackAccentColor,
        false
    );
    return rendered.get(size)!;
}

/**
 * Generates the standard 16/32/48/128px WebExtension PNG icon set (`icon-16.png`..`icon-128.png`)
 * from an `.svg`/`.png` source (via `@resvg/resvg-js`) or deterministic fallback badge.
 */
export function GenerateExtensionIconSet(
    options: GenerateExtensionIconSetOptions
): StampedExtensionAssets {
    const pngMap = rasterizeSourceToSizes(
        options.SourcePath,
        EXTENSION_ICON_SIZES,
        options.FallbackPrimaryColor,
        options.FallbackAccentColor,
        false
    );
    return writeExtensionIconFiles(options.OutputDir, pngMap);
}

function writeExtensionIconFiles(
    iconsDir: string,
    pngBySize: ReadonlyMap<number, Buffer>,
    generatedFiles?: string[]
): StampedExtensionAssets {
    fs.mkdirSync(iconsDir, { recursive: true });
    const icon16Path = path.join(iconsDir, 'icon-16.png');
    const icon32Path = path.join(iconsDir, 'icon-32.png');
    const icon48Path = path.join(iconsDir, 'icon-48.png');
    const icon128Path = path.join(iconsDir, 'icon-128.png');

    fs.writeFileSync(icon16Path, pngBySize.get(16)!);
    fs.writeFileSync(icon32Path, pngBySize.get(32)!);
    fs.writeFileSync(icon48Path, pngBySize.get(48)!);
    fs.writeFileSync(icon128Path, pngBySize.get(128)!);

    if (generatedFiles) {
        generatedFiles.push(icon16Path, icon32Path, icon48Path, icon128Path);
    }

    return {
        iconsDir,
        icon16Path,
        icon32Path,
        icon48Path,
        icon128Path,
    };
}

/**
 * Generates deterministic mobile, desktop, and/or browser extension icons, adaptive foregrounds,
 * splash icons, macOS `.icns`, Windows `.ico`, Linux PNG sets, and tray template icons.
 */
export function GenerateNativeBrandAssets(
    options: GenerateNativeBrandAssetsOptions
): GeneratedNativeBrandAssetsResult {
    const { Config, ConfigDir, OutputDir, Target } = options;
    const generatedFiles: string[] = [];

    const mainIconSrc = ResolveContainedBrandAssetPath(
        ConfigDir,
        Config.assets.iconSourceSvgOrPng,
        'assets.iconSourceSvgOrPng'
    );
    const adaptiveSrc = resolveOptionalAssetPath(ConfigDir, Config.assets.adaptiveForeground, 'assets.adaptiveForeground');
    const traySrc = resolveOptionalAssetPath(ConfigDir, Config.assets.trayTemplateIcon, 'assets.trayTemplateIcon');

    const includeMobile = Target === 'mobile' || Target === 'all';
    const includeDesktop = Target === 'desktop' || Target === 'all';
    const includeExtension = Target === 'extension' || Target === 'all';

    const requiredMainSizes: number[] = [];
    if (includeMobile) {
        requiredMainSizes.push(MOBILE_ICON_SIZE, MOBILE_SPLASH_ICON_SIZE, MOBILE_FAVICON_SIZE);
    }
    if (includeDesktop) {
        requiredMainSizes.push(...LINUX_ICON_SIZES, ...ICO_SIZES, DESKTOP_ROOT_PNG_SIZE, MOBILE_ICON_SIZE, TRAY_ICON_SIZE);
    }
    if (includeExtension) {
        requiredMainSizes.push(...EXTENSION_ICON_SIZES);
    }

    const mainPngBySize = rasterizeSourceToSizes(
        mainIconSrc,
        requiredMainSizes,
        Config.themeFallback.primary,
        Config.themeFallback.accent,
        false
    );

    let mobileAssets: StampedMobileAssets | undefined;
    if (includeMobile) {
        mobileAssets = writeMobileAssetSuite(
            OutputDir,
            Config,
            mainPngBySize,
            adaptiveSrc,
            traySrc,
            generatedFiles
        );
    }

    let desktopAssets: StampedDesktopAssets | undefined;
    if (includeDesktop) {
        desktopAssets = writeDesktopAssetSuite(
            OutputDir,
            Config,
            mainPngBySize,
            traySrc,
            generatedFiles
        );
    }

    let extensionAssets: StampedExtensionAssets | undefined;
    if (includeExtension) {
        const extensionDir = path.join(OutputDir, 'assets', 'extension');
        extensionAssets = writeExtensionIconFiles(extensionDir, mainPngBySize, generatedFiles);
    }

    return {
        ...(mobileAssets ? { Mobile: mobileAssets } : {}),
        ...(desktopAssets ? { Desktop: desktopAssets } : {}),
        ...(extensionAssets ? { Extension: extensionAssets } : {}),
        GeneratedFiles: generatedFiles.sort(),
    };
}

function writeMobileAssetSuite(
    outputDir: string,
    config: NativeBrandAppConfig,
    mainPngBySize: ReadonlyMap<number, Buffer>,
    adaptiveSrc: string | null,
    traySrc: string | null,
    generatedFiles: string[]
): StampedMobileAssets {
    const mobileDir = path.join(outputDir, 'assets', 'mobile');
    fs.mkdirSync(mobileDir, { recursive: true });

    const iconPath = path.join(mobileDir, 'icon.png');
    const adaptiveIconPath = path.join(mobileDir, 'adaptive-icon.png');
    const splashIconPath = path.join(mobileDir, 'splash-icon.png');
    const notificationIconPath = path.join(mobileDir, 'notification-icon.png');
    const faviconPath = path.join(mobileDir, 'favicon.png');

    const icon1024 = mainPngBySize.get(MOBILE_ICON_SIZE)!;
    fs.writeFileSync(iconPath, icon1024);
    fs.writeFileSync(splashIconPath, mainPngBySize.get(MOBILE_SPLASH_ICON_SIZE)!);
    fs.writeFileSync(faviconPath, mainPngBySize.get(MOBILE_FAVICON_SIZE)!);

    const adaptivePng = adaptiveSrc
        ? rasterizeSourceToSizes(
              adaptiveSrc,
              [MOBILE_ICON_SIZE],
              config.themeFallback.primary,
              config.themeFallback.accent,
              false
          ).get(MOBILE_ICON_SIZE)!
        : icon1024;
    fs.writeFileSync(adaptiveIconPath, adaptivePng);

    const notificationPng = rasterizeSourceToSizes(
        traySrc,
        [MOBILE_NOTIFICATION_ICON_SIZE],
        config.themeFallback.primary,
        config.themeFallback.accent,
        true
    ).get(MOBILE_NOTIFICATION_ICON_SIZE)!;
    fs.writeFileSync(notificationIconPath, notificationPng);

    generatedFiles.push(iconPath, adaptiveIconPath, splashIconPath, notificationIconPath, faviconPath);

    return {
        iconPath,
        adaptiveIconPath,
        splashIconPath,
        notificationIconPath,
        faviconPath,
        splashBackgroundColor: config.assets.splashBackgroundColor,
    };
}

function writeDesktopAssetSuite(
    outputDir: string,
    config: NativeBrandAppConfig,
    mainPngBySize: ReadonlyMap<number, Buffer>,
    traySrc: string | null,
    generatedFiles: string[]
): StampedDesktopAssets {
    const desktopDir = path.join(outputDir, 'assets', 'desktop');
    const linuxIconsDir = path.join(desktopDir, 'icons');
    const trayDir = path.join(desktopDir, 'tray');
    fs.mkdirSync(linuxIconsDir, { recursive: true });
    fs.mkdirSync(trayDir, { recursive: true });

    for (const size of LINUX_ICON_SIZES) {
        const linuxIconFile = path.join(linuxIconsDir, `${size}x${size}.png`);
        fs.writeFileSync(linuxIconFile, mainPngBySize.get(size)!);
        generatedFiles.push(linuxIconFile);
    }

    const pngPath = path.join(desktopDir, 'icon.png');
    fs.writeFileSync(pngPath, mainPngBySize.get(DESKTOP_ROOT_PNG_SIZE)!);

    const icoPath = path.join(desktopDir, 'icon.ico');
    const icoBuf = EncodeMultiSizeIco(ICO_SIZES.map((Size) => ({ Size, Png: mainPngBySize.get(Size)! })));
    fs.writeFileSync(icoPath, icoBuf);

    const icnsPath = path.join(desktopDir, 'icon.icns');
    writeIcnsFile(icnsPath, mainPngBySize);

    const trayIconPath = path.join(trayDir, 'tray-icon.png');
    fs.writeFileSync(trayIconPath, mainPngBySize.get(TRAY_ICON_SIZE)!);

    const templateMap = rasterizeSourceToSizes(
        traySrc,
        [TRAY_TEMPLATE_1X_SIZE, TRAY_TEMPLATE_2X_SIZE],
        config.themeFallback.primary,
        config.themeFallback.accent,
        true
    );
    const trayTemplatePath = path.join(trayDir, 'trayTemplate.png');
    const trayTemplate2xPath = path.join(trayDir, 'trayTemplate@2x.png');
    fs.writeFileSync(trayTemplatePath, templateMap.get(TRAY_TEMPLATE_1X_SIZE)!);
    fs.writeFileSync(trayTemplate2xPath, templateMap.get(TRAY_TEMPLATE_2X_SIZE)!);

    generatedFiles.push(pngPath, icoPath, icnsPath, trayIconPath, trayTemplatePath, trayTemplate2xPath);

    return {
        buildResourcesDir: desktopDir,
        icnsPath,
        icoPath,
        pngPath,
        linuxIconsDir,
        trayDir,
        trayIconPath,
        trayTemplatePath,
        trayTemplate2xPath,
    };
}
