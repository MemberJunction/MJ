#!/usr/bin/env node
/**
 * Deterministically generates MemberJunction Desktop tray PNG icons without external native deps:
 *  - assets/tray/trayTemplate.png     (16x16 macOS monochrome template icon)
 *  - assets/tray/trayTemplate@2x.png  (32x32 Retina macOS monochrome template icon)
 *  - assets/tray/tray-icon.png        (32x32 Windows/Linux color tray icon)
 *
 * macOS automatically adapts `*Template.png` / `*Template@2x.png` monochrome alpha masks
 * for both light and dark menu bars.
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const trayDir = resolve(here, '..', 'assets', 'tray');

const CRC_TABLE = (() => {
    const table = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) {
            c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
        table[n] = c >>> 0;
    }
    return table;
})();

function crc32(bytes) {
    let crc = 0xffffffff;
    for (let i = 0; i < bytes.length; i++) {
        crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcInput = Buffer.concat([typeBuf, data]);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(crcInput), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodePngRgba(width, height, rgba) {
    const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; // 8-bit depth
    ihdr[9] = 6; // RGBA color type
    ihdr[10] = 0;
    ihdr[11] = 0;
    ihdr[12] = 0;

    const stride = width * 4;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y++) {
        raw[y * (stride + 1)] = 0; // filter type None
        rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
    }
    const idat = deflateSync(raw, { level: 9 });
    return Buffer.concat([
        signature,
        makeChunk('IHDR', ihdr),
        makeChunk('IDAT', idat),
        makeChunk('IEND', Buffer.alloc(0)),
    ]);
}

function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) {
        return Math.hypot(px - x1, py - y1);
    }
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function renderTrayIcon(size, mode) {
    const rgba = Buffer.alloc(size * size * 4);
    const scale = size / 16;

    // Connected node-graph "M" emblem representing MemberJunction
    const nodes = [
        [3.2, 12.2],
        [3.2, 3.8],
        [8.0, 8.6],
        [12.8, 3.8],
        [12.8, 12.2],
    ];
    const edges = [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 4],
    ];

    for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
            const ux = (x + 0.5) / scale;
            const uy = (y + 0.5) / scale;

            let minEdgeDist = Infinity;
            for (const [a, b] of edges) {
                const d = distToSegment(ux, uy, nodes[a][0], nodes[a][1], nodes[b][0], nodes[b][1]);
                if (d < minEdgeDist) {
                    minEdgeDist = d;
                }
            }

            let minNodeDist = Infinity;
            for (const [nx, ny] of nodes) {
                const d = Math.hypot(ux - nx, uy - ny);
                if (d < minNodeDist) {
                    minNodeDist = d;
                }
            }

            const strokeAlpha = Math.max(0, Math.min(1, 1.15 - minEdgeDist));
            const nodeAlpha = Math.max(0, Math.min(1, 1.85 - minNodeDist));
            const glyphAlpha = Math.max(strokeAlpha, nodeAlpha);

            const idx = (y * size + x) * 4;
            if (mode === 'template') {
                // macOS Template image: pure black with anti-aliased alpha
                rgba[idx] = 0;
                rgba[idx + 1] = 0;
                rgba[idx + 2] = 0;
                rgba[idx + 3] = Math.round(glyphAlpha * 255);
            } else {
                // Windows/Linux: rounded deep brand badge with crisp white node-graph glyph
                const cx = Math.abs(ux - 8);
                const cy = Math.abs(uy - 8);
                const corner = Math.hypot(Math.max(cx - 4.8, 0), Math.max(cy - 4.8, 0));
                const bgAlpha = Math.max(0, Math.min(1, 2.7 - corner));
                if (bgAlpha <= 0) {
                    continue;
                }
                const rBg = 18;
                const gBg = 92;
                const bBg = 186;
                const r = Math.round(rBg * (1 - glyphAlpha) + 255 * glyphAlpha);
                const g = Math.round(gBg * (1 - glyphAlpha) + 255 * glyphAlpha);
                const b = Math.round(bBg * (1 - glyphAlpha) + 255 * glyphAlpha);
                rgba[idx] = r;
                rgba[idx + 1] = g;
                rgba[idx + 2] = b;
                rgba[idx + 3] = Math.round(bgAlpha * 255);
            }
        }
    }

    return encodePngRgba(size, size, rgba);
}

mkdirSync(trayDir, { recursive: true });
writeFileSync(resolve(trayDir, 'trayTemplate.png'), renderTrayIcon(16, 'template'));
writeFileSync(resolve(trayDir, 'trayTemplate@2x.png'), renderTrayIcon(32, 'template'));
writeFileSync(resolve(trayDir, 'tray-icon.png'), renderTrayIcon(32, 'color'));
console.log('Generated tray icons in', trayDir);
