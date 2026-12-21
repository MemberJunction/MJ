#!/usr/bin/env node
/**
 * Deterministically generates cross-platform desktop application icons from an SVG source
 * (default: `packages/MJExplorer/src/favicon.svg`) for `electron-builder`:
 *  - `build/icon.icns`                     (macOS multi-resolution icon bundle)
 *  - `build/icon.ico`                      (Windows multi-resolution PNG-in-ICO)
 *  - `build/icon.png`                      (512x512 PNG)
 *  - `build/icons/<size>x<size>.png`       (Linux freedesktop icon set: 16..512)
 *
 * Parameterizable via `--svg <path>` and `--out <dir>` so Slice 3A white-label brand builds
 * can stamp custom icons with the exact same pipeline.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkgRoot = resolve(here, '..');
const repoRoot = resolve(pkgRoot, '..', '..');
const defaultSvgPath = resolve(repoRoot, 'packages', 'MJExplorer', 'src', 'favicon.svg');
const defaultOutDir = resolve(pkgRoot, 'build');

const LINUX_ICON_SIZES = [16, 32, 48, 64, 128, 256, 512];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const ICNS_ICONSET_ENTRIES = [
    { name: 'icon_16x16.png', size: 16 },
    { name: 'icon_16x16@2x.png', size: 32 },
    { name: 'icon_32x32.png', size: 32 },
    { name: 'icon_32x32@2x.png', size: 64 },
    { name: 'icon_128x128.png', size: 128 },
    { name: 'icon_128x128@2x.png', size: 256 },
    { name: 'icon_256x256.png', size: 256 },
    { name: 'icon_256x256@2x.png', size: 512 },
    { name: 'icon_512x512.png', size: 512 },
    { name: 'icon_512x512@2x.png', size: 1024 },
];

/**
 * Wraps the source SVG's inner elements in a crisp 1024x1024 rounded-squircle desktop app
 * icon frame with balanced inset padding suitable for macOS Dock, Windows Taskbar, and Linux.
 */
export function BuildAppIconSvg(sourceSvgText) {
    const viewBoxMatch = /viewBox=["']\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*["']/i.exec(sourceSvgText);
    const vbX = viewBoxMatch ? Number(viewBoxMatch[1]) : 0;
    const vbY = viewBoxMatch ? Number(viewBoxMatch[2]) : 0;
    const vbW = viewBoxMatch ? Number(viewBoxMatch[3]) : 230;
    const vbH = viewBoxMatch ? Number(viewBoxMatch[4]) : 230;

    const innerMatch = /<svg\b[^>]*>([\s\S]*?)<\/svg>/i.exec(sourceSvgText);
    const innerContent = innerMatch ? innerMatch[1].trim() : sourceSvgText;

    // Place the emblem centered inside a 1024x1024 canvas with macOS-safe ~10% outer margin
    // and generous inner breathing room around the emblem.
    const targetMarkSize = 540;
    const scale = targetMarkSize / Math.max(vbW, vbH);
    const offsetX = (1024 - vbW * scale) / 2 - vbX * scale;
    const offsetY = (1024 - vbH * scale) / 2 - vbY * scale;

    return [
        '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">',
        '  <defs>',
        '    <linearGradient id="mj-app-tile-bg" x1="0%" y1="0%" x2="100%" y2="100%">',
        '      <stop offset="0%" stop-color="#FFFFFF" />',
        '      <stop offset="100%" stop-color="#EDF2FA" />',
        '    </linearGradient>',
        '    <linearGradient id="mj-app-tile-border" x1="0%" y1="0%" x2="0%" y2="100%">',
        '      <stop offset="0%" stop-color="#DCE6F5" />',
        '      <stop offset="100%" stop-color="#B9CCE8" />',
        '    </linearGradient>',
        '  </defs>',
        '  <rect x="96" y="96" width="832" height="832" rx="192" ry="192" fill="url(#mj-app-tile-bg)" stroke="url(#mj-app-tile-border)" stroke-width="10" />',
        `  <g transform="translate(${offsetX.toFixed(2)}, ${offsetY.toFixed(2)}) scale(${scale.toFixed(6)})">`,
        `    ${innerContent}`,
        '  </g>',
        '</svg>',
        '',
    ].join('\n');
}

/**
 * Encodes a multi-resolution Windows `.ico` container wrapping PNG frames (Vista+ standard).
 */
export function EncodeMultiSizeIco(pngFrames) {
    const count = pngFrames.length;
    const headerSize = 6;
    const entrySize = 16;
    const dirSize = headerSize + count * entrySize;

    const header = Buffer.alloc(headerSize);
    header.writeUInt16LE(0, 0); // Reserved
    header.writeUInt16LE(1, 2); // Type: 1 = ICO
    header.writeUInt16LE(count, 4);

    const entries = [];
    const payloads = [];
    let offset = dirSize;

    for (const { size, png } of pngFrames) {
        const entry = Buffer.alloc(entrySize);
        entry[0] = size >= 256 ? 0 : size; // 0 represents 256px in ICO directory entries
        entry[1] = size >= 256 ? 0 : size;
        entry[2] = 0; // Palette color count
        entry[3] = 0; // Reserved
        entry.writeUInt16LE(1, 4); // Color planes
        entry.writeUInt16LE(32, 6); // Bits per pixel
        entry.writeUInt32LE(png.length, 8);
        entry.writeUInt32LE(offset, 12);
        entries.push(entry);
        payloads.push(png);
        offset += png.length;
    }

    return Buffer.concat([header, ...entries, ...payloads]);
}

/**
 * Pure-JS fallback encoder for macOS `.icns` containers using PNG icon types (`icp4`..`ic10`).
 */
export function EncodeIcnsFromPngMap(pngBySize) {
    const typeBySize = [
        [16, 'icp4'],
        [32, 'icp5'],
        [64, 'icp6'],
        [128, 'ic07'],
        [256, 'ic08'],
        [512, 'ic09'],
        [1024, 'ic10'],
    ];
    const chunks = [];
    for (const [size, osType] of typeBySize) {
        const png = pngBySize.get(size);
        if (!png) {
            continue;
        }
        const chunkHeader = Buffer.alloc(8);
        chunkHeader.write(osType, 0, 4, 'ascii');
        chunkHeader.writeUInt32BE(8 + png.length, 4);
        chunks.push(chunkHeader, png);
    }
    const body = Buffer.concat(chunks);
    const fileHeader = Buffer.alloc(8);
    fileHeader.write('icns', 0, 4, 'ascii');
    fileHeader.writeUInt32BE(8 + body.length, 4);
    return Buffer.concat([fileHeader, body]);
}

function tryLoadSharp() {
    try {
        const req = createRequire(import.meta.url);
        return req('sharp');
    } catch {
        // Also search monorepo pnpm store if sharp is hoisted elsewhere
        try {
            const req = createRequire(resolve(repoRoot, 'package.json'));
            return req('sharp');
        } catch {
            return null;
        }
    }
}

async function rasterizeSvgWithSharp(sharpMod, svgBuffer, sizes) {
    const pngBySize = new Map();
    for (const size of sizes) {
        const png = await sharpMod(svgBuffer, { density: 300 })
            .resize(size, size, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } })
            .png({ compressionLevel: 9 })
            .toBuffer();
        pngBySize.set(size, png);
    }
    return pngBySize;
}

function rasterizeSvgWithMacOsTools(svgText, sizes, tempDir) {
    const svgFile = join(tempDir, 'app-icon.svg');
    writeFileSync(svgFile, svgText, 'utf8');

    // Use QuickLook (`qlmanage`) on macOS to render SVG cleanly to 1024x1024 PNG, then `sips` to downscale.
    execFileSync('qlmanage', ['-t', '-s', '1024', '-o', tempDir, svgFile], { stdio: 'pipe' });
    const renderedMaster = join(tempDir, 'app-icon.svg.png');
    if (!existsSync(renderedMaster)) {
        throw new Error(`macOS qlmanage did not emit ${renderedMaster}`);
    }

    const pngBySize = new Map();
    for (const size of sizes) {
        if (size === 1024) {
            pngBySize.set(1024, readFileSync(renderedMaster));
            continue;
        }
        const outFile = join(tempDir, `icon-${size}.png`);
        execFileSync('sips', ['-z', String(size), String(size), renderedMaster, '--out', outFile], {
            stdio: 'pipe',
        });
        pngBySize.set(size, readFileSync(outFile));
    }
    return pngBySize;
}

function parseCliArgs(argv) {
    let svgPath = defaultSvgPath;
    let outDir = defaultOutDir;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--svg' && i + 1 < argv.length) {
            svgPath = resolve(argv[++i]);
        } else if (arg.startsWith('--svg=')) {
            svgPath = resolve(arg.slice('--svg='.length));
        } else if (arg === '--out' && i + 1 < argv.length) {
            outDir = resolve(argv[++i]);
        } else if (arg.startsWith('--out=')) {
            outDir = resolve(arg.slice('--out='.length));
        }
    }
    return { svgPath, outDir };
}

export async function GenerateDesktopAppIcons(options = {}) {
    const svgPath = options.svgPath ?? defaultSvgPath;
    const outDir = options.outDir ?? defaultOutDir;
    if (!existsSync(svgPath)) {
        throw new Error(`Source SVG not found: ${svgPath}`);
    }

    const sourceSvg = readFileSync(svgPath, 'utf8');
    const composedSvg = BuildAppIconSvg(sourceSvg);
    const allSizes = Array.from(new Set([...LINUX_ICON_SIZES, ...ICO_SIZES, 1024])).sort((a, b) => a - b);

    const tempDir = mkdtempSync(join(tmpdir(), 'mj-desktop-icons-'));
    try {
        let pngBySize;
        const sharpMod = tryLoadSharp();
        if (sharpMod) {
            pngBySize = await rasterizeSvgWithSharp(sharpMod, Buffer.from(composedSvg, 'utf8'), allSizes);
        } else if (process.platform === 'darwin') {
            pngBySize = rasterizeSvgWithMacOsTools(composedSvg, allSizes, tempDir);
        } else {
            throw new Error('Cannot rasterize SVG icons: neither sharp nor macOS qlmanage/sips is available.');
        }

        const iconsDir = join(outDir, 'icons');
        mkdirSync(iconsDir, { recursive: true });

        // 1. Linux freedesktop PNGs + root 512x512 icon.png
        for (const size of LINUX_ICON_SIZES) {
            writeFileSync(join(iconsDir, `${size}x${size}.png`), pngBySize.get(size));
        }
        writeFileSync(join(outDir, 'icon.png'), pngBySize.get(512));

        // 2. Windows multi-resolution ICO
        const icoBuffer = EncodeMultiSizeIco(ICO_SIZES.map((size) => ({ size, png: pngBySize.get(size) })));
        writeFileSync(join(outDir, 'icon.ico'), icoBuffer);

        // 3. macOS ICNS (prefer native iconutil on macOS, pure-JS ICNS encoder otherwise)
        const icnsPath = join(outDir, 'icon.icns');
        if (process.platform === 'darwin') {
            const iconsetDir = join(tempDir, 'icon.iconset');
            mkdirSync(iconsetDir, { recursive: true });
            for (const entry of ICNS_ICONSET_ENTRIES) {
                writeFileSync(join(iconsetDir, entry.name), pngBySize.get(entry.size));
            }
            execFileSync('iconutil', ['-c', 'icns', iconsetDir, '-o', icnsPath], { stdio: 'pipe' });
        } else {
            writeFileSync(icnsPath, EncodeIcnsFromPngMap(pngBySize));
        }

        return {
            icnsPath,
            icoPath: join(outDir, 'icon.ico'),
            pngPath: join(outDir, 'icon.png'),
            iconsDir,
        };
    } finally {
        rmSync(tempDir, { recursive: true, force: true });
    }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
    const opts = parseCliArgs(process.argv.slice(2));
    GenerateDesktopAppIcons(opts)
        .then((res) => {
            console.log('Generated desktop app icons:', res);
        })
        .catch((err) => {
            console.error(err);
            process.exit(1);
        });
}
