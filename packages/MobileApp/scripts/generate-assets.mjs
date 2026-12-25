#!/usr/bin/env node
/**
 * @fileoverview Deterministic zero-dependency PNG asset generator for `@memberjunction/mobile-app`.
 *
 * Generates store-compliant MemberJunction geometric brand mark PNGs under `packages/MobileApp/assets/`:
 *   - `icon.png`              (1024x1024, RGB opaque, Apple App Store compliant — no alpha channel)
 *   - `adaptive-icon.png`     (1024x1024, RGBA transparent background, Android adaptive safe zone)
 *   - `splash-icon.png`       (1024x1024, RGBA transparent background, centered light mark)
 *   - `notification-icon.png` (96x96, RGBA monochrome white-on-transparent Android silhouette)
 *   - `favicon.png`           (48x48, RGBA rounded-square web favicon)
 *
 * Usage:
 *   node packages/MobileApp/scripts/generate-assets.mjs
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const COLOR_TYPE_RGB = 2; // 3 channels (R, G, B) — no alpha (required by Apple App Store icon rules)
const COLOR_TYPE_RGBA = 6; // 4 channels (R, G, B, A)
const BIT_DEPTH_8 = 8; // Standard 8-bit per channel PNG output
const SUPERSAMPLE_LARGE = 2; // 2x2 antialiasing for 1024px icons keeps generation fast and crisp
const SUPERSAMPLE_SMALL = 4; // 4x4 antialiasing for 48px/96px icons ensures smooth downscaled edges

/** Brand-neutral MemberJunction palette aligned with `app.config.ts` (`DEFAULT_MOBILE_SPLASH_BG`). */
const BRAND_COLORS = Object.freeze({
  navyTop: [0x0b, 0x20, 0x35],
  navyBottom: [0x14, 0x38, 0x5b],
  navyGlow: [0x1d, 0x52, 0x80],
  white: [0xff, 0xff, 0xff],
  accentCyan: [0x38, 0xbd, 0xf8],
  accentIce: [0xba, 0xe6, 0xfd],
});

const CRC32_TABLE = buildCrc32Table();

function buildCrc32Table() {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
}

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC32_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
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

function encodePng(width, height, colorType, pixelData) {
  const channels = colorType === COLOR_TYPE_RGB ? 3 : 4;
  const stride = width * channels;
  const rawScanlines = Buffer.alloc((stride + 1) * height);

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (stride + 1);
    rawScanlines[rowStart] = 0; // Filter type 0 (None) for deterministic output
    pixelData.copy(rawScanlines, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = BIT_DEPTH_8;
  ihdr[9] = colorType;
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter: adaptive
  ihdr[12] = 0; // interlace: none

  const compressed = deflateSync(rawScanlines, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', compressed),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function clamp01(value) {
  if (value <= 0) return 0;
  if (value >= 1) return 1;
  return value;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function mixRgb(a, b, t) {
  const k = clamp01(t);
  return [lerp(a[0], b[0], k), lerp(a[1], b[1], k), lerp(a[2], b[2], k)];
}

/** Alpha-composite source premultiplied RGBA `[r, g, b, a]` (0..255, a 0..1) over destination `[r, g, b, a]`. */
function compositeOver(dst, srcRgb, srcAlpha) {
  const sa = clamp01(srcAlpha);
  if (sa <= 0) return dst;
  const da = dst[3];
  const outA = sa + da * (1 - sa);
  if (outA <= 0) return [0, 0, 0, 0];
  return [
    (srcRgb[0] * sa + dst[0] * da * (1 - sa)) / outA,
    (srcRgb[1] * sa + dst[1] * da * (1 - sa)) / outA,
    (srcRgb[2] * sa + dst[2] * da * (1 - sa)) / outA,
    outA,
  ];
}

function sdfSegment(px, py, ax, ay, bx, by) {
  const pax = px - ax;
  const pay = py - ay;
  const bax = bx - ax;
  const bay = by - ay;
  const denom = bax * bax + bay * bay;
  const h = denom > 0 ? clamp01((pax * bax + pay * bay) / denom) : 0;
  const dx = pax - bax * h;
  const dy = pay - bay * h;
  return Math.hypot(dx, dy);
}

function sdfCircle(px, py, cx, cy, radius) {
  return Math.hypot(px - cx, py - cy) - radius;
}

function sdfRoundedBox(px, py, halfW, halfH, radius) {
  const qx = Math.abs(px) - (halfW - radius);
  const qy = Math.abs(py) - (halfH - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

function smoothCoverage(signedDist, aaWidth) {
  return clamp01(0.5 - signedDist / aaWidth);
}

function hexVertices(radius) {
  const verts = [];
  for (let i = 0; i < 6; i += 1) {
    // Pointy-top hexagon matching clean symmetric junction badge geometry
    const angle = (Math.PI / 3) * i - Math.PI / 2;
    verts.push([Math.cos(angle) * radius, Math.sin(angle) * radius]);
  }
  return verts;
}

/**
 * Evaluates the MemberJunction geometric junction-node "M" emblem at normalized coordinates `(x, y)`
 * where the full icon spans `[-0.5, 0.5]`.
 */
function evaluateBrandMark(nx, ny, scale, aaWidth, options) {
  const x = nx / scale;
  const y = ny / scale;
  const aa = aaWidth / scale;

  const ringStroke = options.boldStroke ? 0.045 : 0.030;
  const mStroke = options.boldStroke ? 0.068 : 0.056;
  const nodeRadius = options.boldStroke ? 0.058 : 0.046;
  const hexVerts = hexVertices(0.415);

  let hexDist = Infinity;
  for (let i = 0; i < 6; i += 1) {
    const a = hexVerts[i];
    const b = hexVerts[(i + 1) % 6];
    const d = sdfSegment(x, y, a[0], a[1], b[0], b[1]) - ringStroke;
    if (d < hexDist) hexDist = d;
  }

  // Symmetric geometric "M" bridge with rounded caps
  const mLeftBottom = [-0.21, 0.14];
  const mLeftTop = [-0.21, -0.15];
  const mCenter = [0.0, 0.04];
  const mRightTop = [0.21, -0.15];
  const mRightBottom = [0.21, 0.14];

  const mDist = Math.min(
    sdfSegment(x, y, mLeftBottom[0], mLeftBottom[1], mLeftTop[0], mLeftTop[1]),
    sdfSegment(x, y, mLeftTop[0], mLeftTop[1], mCenter[0], mCenter[1]),
    sdfSegment(x, y, mCenter[0], mCenter[1], mRightTop[0], mRightTop[1]),
    sdfSegment(x, y, mRightTop[0], mRightTop[1], mRightBottom[0], mRightBottom[1]),
  ) - mStroke;

  // Bottom-center accent node representing the junction vertex
  const accentDotDist = sdfCircle(x, y, 0.0, 0.225, nodeRadius);

  if (options.monochrome) {
    const combined = Math.min(hexDist, mDist, accentDotDist);
    const alpha = smoothCoverage(combined, aa);
    return {
      rgb: BRAND_COLORS.white,
      alpha,
    };
  }

  let out = [0, 0, 0, 0];

  const hexCov = smoothCoverage(hexDist, aa);
  if (hexCov > 0) {
    const hexColor = mixRgb(BRAND_COLORS.accentCyan, BRAND_COLORS.accentIce, clamp01(0.5 - y));
    out = compositeOver(out, hexColor, hexCov);
  }

  const mCov = smoothCoverage(mDist, aa);
  if (mCov > 0) {
    out = compositeOver(out, BRAND_COLORS.white, mCov);
  }

  const accentDotCov = smoothCoverage(accentDotDist, aa);
  if (accentDotCov > 0) {
    out = compositeOver(out, BRAND_COLORS.accentCyan, accentDotCov);
  }

  return {
    rgb: [out[0], out[1], out[2]],
    alpha: out[3],
  };
}

function evaluateBackground(nx, ny) {
  const verticalT = clamp01(ny + 0.5);
  const base = mixRgb(BRAND_COLORS.navyTop, BRAND_COLORS.navyBottom, verticalT);
  const distFromCenter = Math.hypot(nx * 1.1, ny + 0.14);
  const glow = clamp01(1 - distFromCenter / 0.72);
  return mixRgb(base, BRAND_COLORS.navyGlow, glow * glow * 0.65);
}

function renderAsset(spec) {
  const { width, height, colorType, samples, markScale, background, roundedSquare, monochrome, boldStroke } = spec;
  const channels = colorType === COLOR_TYPE_RGB ? 3 : 4;
  const pixels = Buffer.alloc(width * height * channels);
  const aaWidth = 1.15 / Math.min(width, height);
  const invSamples = 1 / samples;
  const invTotal = invSamples * invSamples;

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let accR = 0;
      let accG = 0;
      let accB = 0;
      let accA = 0;

      for (let sy = 0; sy < samples; sy += 1) {
        for (let sx = 0; sx < samples; sx += 1) {
          const nx = (x + (sx + 0.5) * invSamples) / width - 0.5;
          const ny = (y + (sy + 0.5) * invSamples) / height - 0.5;

          let sample = [0, 0, 0, 0];
          if (background) {
            const bgRgb = evaluateBackground(nx, ny);
            const bgAlpha = roundedSquare
              ? smoothCoverage(sdfRoundedBox(nx, ny, 0.48, 0.48, 0.12), aaWidth)
              : 1;
            sample = compositeOver(sample, bgRgb, bgAlpha);
          }

          const mark = evaluateBrandMark(nx, ny, markScale, aaWidth, { monochrome, boldStroke });
          if (mark.alpha > 0) {
            if (monochrome) {
              sample = [255, 255, 255, mark.alpha];
            } else {
              sample = compositeOver(sample, mark.rgb, mark.alpha);
            }
          }

          const w = sample[3];
          accR += sample[0] * w;
          accG += sample[1] * w;
          accB += sample[2] * w;
          accA += w;
        }
      }

      const outA = accA * invTotal;
      const offset = (y * width + x) * channels;
      if (colorType === COLOR_TYPE_RGB) {
        const denom = accA > 0 ? accA : 1;
        pixels[offset] = Math.round(clamp01(accR / denom / 255) * 255);
        pixels[offset + 1] = Math.round(clamp01(accG / denom / 255) * 255);
        pixels[offset + 2] = Math.round(clamp01(accB / denom / 255) * 255);
      } else if (monochrome) {
        // Keep RGB strictly pure white (255, 255, 255) for Android monochrome notification silhouettes
        pixels[offset] = 255;
        pixels[offset + 1] = 255;
        pixels[offset + 2] = 255;
        pixels[offset + 3] = Math.round(clamp01(outA) * 255);
      } else {
        const denom = accA > 0 ? accA : 1;
        pixels[offset] = outA > 0 ? Math.round(clamp01(accR / denom / 255) * 255) : 0;
        pixels[offset + 1] = outA > 0 ? Math.round(clamp01(accG / denom / 255) * 255) : 0;
        pixels[offset + 2] = outA > 0 ? Math.round(clamp01(accB / denom / 255) * 255) : 0;
        pixels[offset + 3] = Math.round(clamp01(outA) * 255);
      }
    }
  }

  return encodePng(width, height, colorType, pixels);
}

/** Asset specifications matching Apple App Store, Google Play, Expo, and Web requirements. */
export const MOBILE_ASSET_SPECS = Object.freeze([
  {
    fileName: 'icon.png',
    width: 1024,
    height: 1024,
    colorType: COLOR_TYPE_RGB,
    samples: SUPERSAMPLE_LARGE,
    markScale: 0.72,
    background: true,
    roundedSquare: false,
    monochrome: false,
    boldStroke: false,
  },
  {
    fileName: 'adaptive-icon.png',
    width: 1024,
    height: 1024,
    colorType: COLOR_TYPE_RGBA,
    samples: SUPERSAMPLE_LARGE,
    markScale: 0.58, // Sized within Android adaptive-icon 66% safe zone
    background: false,
    roundedSquare: false,
    monochrome: false,
    boldStroke: false,
  },
  {
    fileName: 'splash-icon.png',
    width: 1024,
    height: 1024,
    colorType: COLOR_TYPE_RGBA,
    samples: SUPERSAMPLE_LARGE,
    markScale: 0.54,
    background: false,
    roundedSquare: false,
    monochrome: false,
    boldStroke: false,
  },
  {
    fileName: 'notification-icon.png',
    width: 96,
    height: 96,
    colorType: COLOR_TYPE_RGBA,
    samples: SUPERSAMPLE_SMALL,
    markScale: 0.84,
    background: false,
    roundedSquare: false,
    monochrome: true,
    boldStroke: true,
  },
  {
    fileName: 'favicon.png',
    width: 48,
    height: 48,
    colorType: COLOR_TYPE_RGBA,
    samples: SUPERSAMPLE_SMALL,
    markScale: 0.74,
    background: true,
    roundedSquare: true,
    monochrome: false,
    boldStroke: true,
  },
]);

export function GenerateMobileAssets(outputDir) {
  fs.mkdirSync(outputDir, { recursive: true });
  const results = [];
  for (const spec of MOBILE_ASSET_SPECS) {
    const pngBuffer = renderAsset(spec);
    const outPath = path.join(outputDir, spec.fileName);
    fs.writeFileSync(outPath, pngBuffer);
    results.push({
      fileName: spec.fileName,
      path: outPath,
      width: spec.width,
      height: spec.height,
      colorType: spec.colorType,
      bytes: pngBuffer.length,
    });
  }
  return results;
}

const currentFile = fileURLToPath(import.meta.url);
if (process.argv[1] && path.resolve(process.argv[1]) === currentFile) {
  const defaultOutDir = path.resolve(path.dirname(currentFile), '..', 'assets');
  const generated = GenerateMobileAssets(defaultOutDir);
  for (const item of generated) {
    const mode = item.colorType === COLOR_TYPE_RGB ? 'RGB' : 'RGBA';
    console.log(`Generated ${item.fileName}: ${item.width}x${item.height} ${mode} (${item.bytes} bytes)`);
  }
}
