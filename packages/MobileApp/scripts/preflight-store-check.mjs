#!/usr/bin/env node
/**
 * @fileoverview Automated store-readiness preflight verification script for `@memberjunction/mobile-app`.
 *
 * Verifies:
 *   1. Referenced production PNG assets exist with valid PNG headers, exact dimensions,
 *      alpha-channel compliance (opaque RGB for Apple App Store `icon.png`, monochrome
 *      white-on-transparent for Android `notification-icon.png`).
 *   2. Zero placeholder domains (`.example`, `example.com`, `.invalid`, `.test`, `localhost`)
 *      in `app.json` associatedDomains / intentFilters / updates / extra or
 *      `EXPO_PUBLIC_UNIVERSAL_LINK_HOST` when running in production mode.
 *   3. Valid iOS `bundleIdentifier`, Android `package`, URL `scheme`, and `version`.
 *   4. Valid `.maestro/*.yaml` flow files (header/command separator, `appId`, indentation,
 *      balanced quotes, valid Maestro step keys, no deprecated `mjmobile://` links).
 *
 * Usage:
 *   node packages/MobileApp/scripts/preflight-store-check.mjs [--json] [--root=<dir>] [--mode=production|development]
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';
import { LineCounter, parseAllDocuments } from 'yaml';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_IHDR_LENGTH = 13; // PNG IHDR chunk payload length per ISO/IEC 15948
const COLOR_TYPE_GRAYSCALE = 0; // 1 channel (opaque unless tRNS present)
const COLOR_TYPE_RGB = 2; // 3 channels (opaque unless tRNS present)
const COLOR_TYPE_INDEXED = 3; // Palette (opaque unless tRNS present)
const COLOR_TYPE_GRAYSCALE_ALPHA = 4; // 2 channels (with alpha)
const COLOR_TYPE_RGBA = 6; // 4 channels (with alpha)
const ADAM7_PASSES = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeCrc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC32_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

const IOS_BUNDLE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+$/;
const ANDROID_PACKAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const URL_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PLACEHOLDER_HOST_PATTERN =
  /(?:^|\.)(?:example|invalid|test|localhost)$|(?:^|\.)example\.(?:com|org|net)$/i;

const KNOWN_MAESTRO_COMMANDS = new Set([
  'addMedia',
  'assertDarkMode',
  'assertLightMode',
  'assertNoDefectsWithAI',
  'assertNotVisible',
  'assertScreenshot',
  'assertTrue',
  'assertVisible',
  'assertWithAI',
  'back',
  'clearKeychain',
  'clearState',
  'copyTextFrom',
  'doubleTapOn',
  'eraseText',
  'evalScript',
  'extendedWaitUntil',
  'extractTextWithAI',
  'hideKeyboard',
  'inputRandomEmail',
  'inputRandomNumber',
  'inputRandomPersonName',
  'inputRandomText',
  'inputText',
  'killApp',
  'launchApp',
  'longPressOn',
  'openLink',
  'pasteText',
  'pressKey',
  'repeat',
  'retry',
  'runFlow',
  'runScript',
  'scroll',
  'scrollUntilVisible',
  'setAirplaneMode',
  'setClipboard',
  'setDarkMode',
  'setLocation',
  'setOrientation',
  'setPermissions',
  'startRecording',
  'stopApp',
  'stopRecording',
  'swipe',
  'takeScreenshot',
  'tapOn',
  'toggleAirplaneMode',
  'toggleDarkMode',
  'travel',
  'waitForAnimationToEnd',
]);

const NESTED_COMMAND_KEYS = new Set(['runFlow', 'repeat', 'retry']);

function compareDeterministic(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function hasAlphaChannel(colorType) {
  return colorType === COLOR_TYPE_GRAYSCALE_ALPHA || colorType === COLOR_TYPE_RGBA;
}

function colorTypeLabel(colorType) {
  switch (colorType) {
    case COLOR_TYPE_GRAYSCALE:
      return 'Grayscale';
    case COLOR_TYPE_RGB:
      return 'RGB';
    case COLOR_TYPE_INDEXED:
      return 'Indexed';
    case COLOR_TYPE_GRAYSCALE_ALPHA:
      return 'Grayscale+Alpha';
    case COLOR_TYPE_RGBA:
      return 'RGBA';
    default:
      return `Unknown(${colorType})`;
  }
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilterPngScanlines(raw, width, height, bytesPerPixel) {
  const stride = width * bytesPerPixel;
  const expectedLength = (stride + 1) * height;
  if (raw.length < expectedLength) {
    throw new Error(`Truncated PNG pixel buffer: expected ${expectedLength} bytes, got ${raw.length}`);
  }
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filterType = raw[y * (stride + 1)];
    const srcStart = y * (stride + 1) + 1;
    const dstStart = y * stride;
    for (let x = 0; x < stride; x += 1) {
      const value = raw[srcStart + x];
      const left = x >= bytesPerPixel ? pixels[dstStart + x - bytesPerPixel] : 0;
      const up = y > 0 ? pixels[dstStart - stride + x] : 0;
      const upLeft = y > 0 && x >= bytesPerPixel ? pixels[dstStart - stride + x - bytesPerPixel] : 0;
      let decoded;
      switch (filterType) {
        case 0:
          decoded = value;
          break;
        case 1:
          decoded = (value + left) & 0xff;
          break;
        case 2:
          decoded = (value + up) & 0xff;
          break;
        case 3:
          decoded = (value + ((left + up) >> 1)) & 0xff;
          break;
        case 4:
          decoded = (value + paethPredictor(left, up, upLeft)) & 0xff;
          break;
        default:
          throw new Error(`Unsupported PNG scanline filter type: ${filterType}`);
      }
      pixels[dstStart + x] = decoded;
    }
  }
  return pixels;
}

function channelsForColorType(colorType) {
  switch (colorType) {
    case COLOR_TYPE_GRAYSCALE:
    case COLOR_TYPE_INDEXED:
      return 1;
    case COLOR_TYPE_RGB:
      return 3;
    case COLOR_TYPE_GRAYSCALE_ALPHA:
      return 2;
    case COLOR_TYPE_RGBA:
      return 4;
    default:
      throw new Error(`Unsupported PNG color type: ${colorType}`);
  }
}

function validBitDepthsForColorType(colorType) {
  switch (colorType) {
    case COLOR_TYPE_GRAYSCALE:
      return new Set([1, 2, 4, 8, 16]);
    case COLOR_TYPE_RGB:
    case COLOR_TYPE_GRAYSCALE_ALPHA:
    case COLOR_TYPE_RGBA:
      return new Set([8, 16]);
    case COLOR_TYPE_INDEXED:
      return new Set([1, 2, 4, 8]);
    default:
      return new Set();
  }
}

function expectedInflatedPngLength(width, height, bitDepth, colorType, interlaceMethod) {
  const channels = channelsForColorType(colorType);
  const bitsPerPixel = channels * bitDepth;
  if (interlaceMethod === 0) {
    const stride = Math.ceil((width * bitsPerPixel) / 8);
    return (stride + 1) * height;
  }
  if (interlaceMethod === 1) {
    let total = 0;
    for (const [startX, startY, stepX, stepY] of ADAM7_PASSES) {
      const passWidth = width > startX ? Math.ceil((width - startX) / stepX) : 0;
      const passHeight = height > startY ? Math.ceil((height - startY) / stepY) : 0;
      if (passWidth > 0 && passHeight > 0) {
        const stride = Math.ceil((passWidth * bitsPerPixel) / 8);
        total += (stride + 1) * passHeight;
      }
    }
    return total;
  }
  throw new Error(`Unsupported PNG interlace method: ${interlaceMethod}`);
}

/**
 * Reads PNG signature, validates chunk CRCs and IHDR/IDAT/IEND structure, inflates and
 * length-checks pixel data for every PNG, and optionally verifies whether all visible
 * (alpha > 0) pixels are pure monochrome white (`255, 255, 255`) with a transparent background.
 */
export function ReadPngMetadata(filePath, options = {}) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error('File is not a valid PNG (missing PNG signature)');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = -1;
  let compressionMethod = 0;
  let filterMethod = 0;
  let interlaceMethod = 0;
  let ihdrSeen = false;
  let iendSeen = false;
  let hasTrns = false;
  const idatChunks = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk "${type}"`);
    }
    const expectedCrc = buf.readUInt32BE(dataEnd);
    const actualCrc = computeCrc32(buf.subarray(offset + 4, dataEnd));
    if (actualCrc !== expectedCrc) {
      throw new Error(
        `Invalid CRC for PNG chunk "${type}" (expected 0x${expectedCrc.toString(16).padStart(8, '0')}, got 0x${actualCrc.toString(16).padStart(8, '0')})`,
      );
    }

    const chunkData = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      if (ihdrSeen) {
        throw new Error('PNG contains duplicate IHDR chunk');
      }
      if (length !== MIN_IHDR_LENGTH) {
        throw new Error(`Invalid PNG IHDR length: ${length}`);
      }
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      compressionMethod = chunkData[10];
      filterMethod = chunkData[11];
      interlaceMethod = chunkData[12];
      ihdrSeen = true;
    } else {
      if (!ihdrSeen) {
        throw new Error(`PNG chunk "${type}" appeared before IHDR`);
      }
      if (type === 'tRNS') {
        hasTrns = true;
      } else if (type === 'IDAT') {
        idatChunks.push(chunkData);
      } else if (type === 'IEND') {
        iendSeen = true;
        break;
      }
    }
    offset = dataEnd + 4;
  }

  if (!ihdrSeen) {
    throw new Error('PNG is missing required IHDR chunk');
  }
  if (!iendSeen) {
    throw new Error('PNG is missing required IEND chunk');
  }
  if (width === 0 || height === 0) {
    throw new Error(`Invalid PNG dimensions: ${width}x${height}`);
  }
  const allowedBitDepths = validBitDepthsForColorType(colorType);
  if (!allowedBitDepths.has(bitDepth)) {
    throw new Error(`Invalid PNG bit depth ${bitDepth} for color type ${colorTypeLabel(colorType)}`);
  }
  if (compressionMethod !== 0) {
    throw new Error(`Unsupported PNG compression method: ${compressionMethod}`);
  }
  if (filterMethod !== 0) {
    throw new Error(`Unsupported PNG filter method: ${filterMethod}`);
  }
  if (idatChunks.length === 0) {
    throw new Error('PNG is missing required IDAT chunk');
  }

  const expectedLength = expectedInflatedPngLength(width, height, bitDepth, colorType, interlaceMethod);
  let inflated;
  try {
    inflated = inflateSync(Buffer.concat(idatChunks));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to decompress PNG IDAT data: ${msg}`);
  }
  if (inflated.length !== expectedLength) {
    throw new Error(
      `Invalid PNG pixel buffer length: expected ${expectedLength} bytes, got ${inflated.length}`,
    );
  }

  if (interlaceMethod === 0) {
    const channels = channelsForColorType(colorType);
    const stride = Math.ceil((width * channels * bitDepth) / 8);
    for (let y = 0; y < height; y += 1) {
      const filterType = inflated[y * (stride + 1)];
      if (filterType > 4) {
        throw new Error(`Unsupported PNG scanline filter type: ${filterType}`);
      }
    }
  }

  let isMonochromeWhite = null;
  let hasTransparentPixel = null;
  if (options.inspectPixels) {
    if (bitDepth !== 8 || interlaceMethod !== 0) {
      throw new Error(
        `Cannot inspect PNG pixels: unsupported bit depth ${bitDepth} or interlace method ${interlaceMethod}`,
      );
    }
    if (colorType === COLOR_TYPE_INDEXED) {
      throw new Error('Cannot inspect PNG pixels: indexed color type is not supported for pixel inspection');
    }
    if (hasTrns && !hasAlphaChannel(colorType)) {
      throw new Error(
        `Cannot inspect PNG pixels: tRNS transparency chunk on ${colorTypeLabel(colorType)} is not supported for pixel inspection`,
      );
    }

    const bpp = channelsForColorType(colorType);
    const pixels = unfilterPngScanlines(inflated, width, height, bpp);
    let monochromeOk = true;
    let transparentSeen = false;
    let opaqueSeen = false;

    for (let i = 0; i < pixels.length; i += bpp) {
      if (colorType === COLOR_TYPE_RGBA) {
        const r = pixels[i];
        const g = pixels[i + 1];
        const b = pixels[i + 2];
        const a = pixels[i + 3];
        if (a === 0) transparentSeen = true;
        if (a > 0) {
          opaqueSeen = true;
          if (r !== 255 || g !== 255 || b !== 255) {
            monochromeOk = false;
          }
        }
      } else if (colorType === COLOR_TYPE_GRAYSCALE_ALPHA) {
        const v = pixels[i];
        const a = pixels[i + 1];
        if (a === 0) transparentSeen = true;
        if (a > 0) {
          opaqueSeen = true;
          if (v !== 255) monochromeOk = false;
        }
      } else {
        monochromeOk = false;
        opaqueSeen = true;
      }
    }

    isMonochromeWhite = opaqueSeen && monochromeOk;
    hasTransparentPixel = transparentSeen;
  }

  return {
    width,
    height,
    bitDepth,
    colorType,
    colorTypeName: colorTypeLabel(colorType),
    hasAlpha: hasAlphaChannel(colorType) || hasTrns,
    hasTrns,
    isMonochromeWhite,
    hasTransparentPixel,
  };
}

function getNotificationPluginIcon(plugins) {
  if (!Array.isArray(plugins)) return null;
  for (const entry of plugins) {
    if (Array.isArray(entry) && entry[0] === 'expo-notifications' && entry[1] && typeof entry[1] === 'object') {
      const icon = entry[1].icon;
      return typeof icon === 'string' && icon.trim().length > 0 ? icon.trim() : null;
    }
  }
  return null;
}

/**
 * Validates all store-required assets referenced in `app.json`.
 */
export function ValidateStoreAssets(packageRoot, appJson) {
  const expo = appJson?.expo ?? {};
  const specs = [
    {
      label: 'icon',
      relPath: typeof expo.icon === 'string' ? expo.icon : null,
      expectedWidth: 1024,
      expectedHeight: 1024,
      requireNoAlpha: true,
      requireAlpha: false,
      requireMonochromeWhite: false,
    },
    {
      label: 'adaptive-icon',
      relPath:
        typeof expo.android?.adaptiveIcon?.foregroundImage === 'string'
          ? expo.android.adaptiveIcon.foregroundImage
          : null,
      expectedWidth: 1024,
      expectedHeight: 1024,
      requireNoAlpha: false,
      requireAlpha: true,
      requireMonochromeWhite: false,
    },
    {
      label: 'splash-icon',
      relPath: typeof expo.splash?.image === 'string' ? expo.splash.image : null,
      expectedWidth: 1024,
      expectedHeight: 1024,
      requireNoAlpha: false,
      requireAlpha: false,
      requireMonochromeWhite: false,
    },
    {
      label: 'notification-icon',
      relPath: getNotificationPluginIcon(expo.plugins),
      expectedWidth: 96,
      expectedHeight: 96,
      requireNoAlpha: false,
      requireAlpha: true,
      requireMonochromeWhite: true,
    },
    {
      label: 'favicon',
      relPath: typeof expo.web?.favicon === 'string' ? expo.web.favicon : null,
      expectedWidth: 48,
      expectedHeight: 48,
      requireNoAlpha: false,
      requireAlpha: false,
      requireMonochromeWhite: false,
    },
  ];

  const errors = [];
  const results = [];

  for (const spec of specs) {
    if (!spec.relPath) {
      errors.push(`Missing ${spec.label} path reference in app.json`);
      results.push({ label: spec.label, path: null, passed: false });
      continue;
    }

    const fullPath = path.resolve(packageRoot, spec.relPath);
    if (!fs.existsSync(fullPath)) {
      errors.push(`Asset "${spec.label}" not found: ${spec.relPath}`);
      results.push({ label: spec.label, path: spec.relPath, passed: false });
      continue;
    }

    let meta;
    try {
      meta = ReadPngMetadata(fullPath, { inspectPixels: spec.requireMonochromeWhite });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push(`Asset "${spec.label}" (${spec.relPath}) is invalid: ${msg}`);
      results.push({ label: spec.label, path: spec.relPath, passed: false });
      continue;
    }

    const itemErrors = [];
    if (meta.width !== spec.expectedWidth || meta.height !== spec.expectedHeight) {
      itemErrors.push(
        `expected ${spec.expectedWidth}x${spec.expectedHeight}, got ${meta.width}x${meta.height}`,
      );
    }
    if (spec.requireNoAlpha && meta.hasAlpha) {
      const reason =
        meta.hasTrns && !hasAlphaChannel(meta.colorType)
          ? `${meta.colorTypeName} with tRNS transparency chunk`
          : meta.colorTypeName;
      itemErrors.push(`must be opaque without alpha channel (got ${reason})`);
    }
    if (spec.requireAlpha && !meta.hasAlpha) {
      itemErrors.push(`must include an alpha channel (got ${meta.colorTypeName})`);
    }
    if (spec.requireMonochromeWhite && (meta.isMonochromeWhite !== true || meta.hasTransparentPixel !== true)) {
      itemErrors.push('must be a monochrome white silhouette on a transparent background');
    }

    if (itemErrors.length > 0) {
      errors.push(`Asset "${spec.label}" (${spec.relPath}): ${itemErrors.join('; ')}`);
    }

    results.push({
      label: spec.label,
      path: spec.relPath,
      width: meta.width,
      height: meta.height,
      colorType: meta.colorTypeName,
      hasAlpha: meta.hasAlpha,
      passed: itemErrors.length === 0,
    });
  }

  return {
    passed: errors.length === 0,
    assets: results,
    errors,
  };
}

/**
 * Validates iOS bundle identifier, Android package name, URL scheme, and app version.
 */
export function ValidateIdentifiers(appJson) {
  const expo = appJson?.expo ?? {};
  const errors = [];
  const iosBundleId = typeof expo.ios?.bundleIdentifier === 'string' ? expo.ios.bundleIdentifier.trim() : '';
  const androidPackage = typeof expo.android?.package === 'string' ? expo.android.package.trim() : '';
  const scheme = typeof expo.scheme === 'string' ? expo.scheme.trim() : '';
  const version = typeof expo.version === 'string' ? expo.version.trim() : '';

  if (!iosBundleId || !IOS_BUNDLE_ID_PATTERN.test(iosBundleId)) {
    errors.push(`Invalid iOS bundleIdentifier: "${iosBundleId || '(empty)'}"`);
  }
  if (!androidPackage || !ANDROID_PACKAGE_PATTERN.test(androidPackage)) {
    errors.push(`Invalid Android package name: "${androidPackage || '(empty)'}"`);
  }
  if (!scheme || !URL_SCHEME_PATTERN.test(scheme)) {
    errors.push(`Invalid URL scheme: "${scheme || '(empty)'}"`);
  }
  if (!version || !SEMVER_PATTERN.test(version)) {
    errors.push(`Invalid app version: "${version || '(empty)'}"`);
  }

  return {
    passed: errors.length === 0,
    iosBundleId: iosBundleId || null,
    androidPackage: androidPackage || null,
    scheme: scheme || null,
    version: version || null,
    errors,
  };
}

function extractHostCandidate(value) {
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return '';
  return trimmed
    .replace(/^(?:applinks|webcredentials|activitycontinuation|appclips):/, '')
    .replace(/^https?:\/\//, '')
    .split(/[/?#:]/, 1)[0] ?? '';
}

function isPlaceholderDomain(value) {
  const host = extractHostCandidate(value);
  if (!host) return false;
  return PLACEHOLDER_HOST_PATTERN.test(host);
}

/**
 * Checks for placeholder domains (`.example`, `example.com`, `.invalid`, `.test`, `localhost`)
 * across Universal/App Link configuration and optional `EXPO_PUBLIC_UNIVERSAL_LINK_HOST`.
 */
export function ValidateNoPlaceholderDomains(appJson, options = {}) {
  const mode = options.mode ?? 'production';
  const env = options.env ?? {};
  const expo = appJson?.expo ?? {};
  const findings = [];

  const associatedDomains = Array.isArray(expo.ios?.associatedDomains) ? expo.ios.associatedDomains : [];
  for (const domain of associatedDomains) {
    if (typeof domain === 'string' && isPlaceholderDomain(domain)) {
      findings.push(`ios.associatedDomains contains placeholder domain: "${domain}"`);
    }
  }

  const intentFilters = Array.isArray(expo.android?.intentFilters) ? expo.android.intentFilters : [];
  for (const filter of intentFilters) {
    const dataEntries = Array.isArray(filter?.data) ? filter.data : [];
    for (const data of dataEntries) {
      if (typeof data?.host === 'string' && isPlaceholderDomain(data.host)) {
        findings.push(`android.intentFilters contains placeholder host: "${data.host}"`);
      }
    }
  }

  const updatesUrl = expo.updates?.url;
  if (typeof updatesUrl === 'string' && isPlaceholderDomain(updatesUrl)) {
    findings.push(`updates.url contains placeholder domain: "${updatesUrl}"`);
  }

  const envHost = env.EXPO_PUBLIC_UNIVERSAL_LINK_HOST;
  if (typeof envHost === 'string' && envHost.trim().length > 0) {
    for (const raw of envHost.split(',')) {
      if (isPlaceholderDomain(raw)) {
        findings.push(`EXPO_PUBLIC_UNIVERSAL_LINK_HOST contains placeholder domain: "${raw.trim()}"`);
      }
    }
  }

  const isProd = mode === 'production';
  return {
    passed: isProd ? findings.length === 0 : true,
    mode,
    errors: isProd ? findings : [],
    warnings: isProd ? [] : findings,
  };
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validateOpenLinkValue(value, fileName, location, errors) {
  let rawLink = null;
  if (typeof value === 'string') {
    rawLink = value;
  } else if (isPlainObject(value)) {
    if (typeof value.link !== 'string' || value.link.trim().length === 0) {
      errors.push(`${fileName}: openLink object at ${location} must define a non-empty "link" string`);
      return;
    }
    rawLink = value.link;
  } else {
    errors.push(`${fileName}: openLink at ${location} must be a URL string or an object with a "link" property`);
    return;
  }

  const link = rawLink.trim();
  if (/^mjmobile:\/\//i.test(link)) {
    errors.push(`${fileName}: openLink uses deprecated mjmobile:// scheme ("${link}") at ${location}`);
  }
  if (/^https?:\/\//i.test(link) && isPlaceholderDomain(link)) {
    errors.push(`${fileName}: openLink uses placeholder domain ("${link}") at ${location}`);
  }
}

function validateMaestroCommands(commands, fileName, pathPrefix, errors) {
  let stepCount = 0;
  for (let i = 0; i < commands.length; i += 1) {
    const entry = commands[i];
    const location = `${pathPrefix}[${i}]`;
    stepCount += 1;

    if (typeof entry === 'string') {
      const commandKey = entry.trim();
      if (!KNOWN_MAESTRO_COMMANDS.has(commandKey)) {
        errors.push(`${fileName}: unknown or invalid Maestro step "${entry}" at ${location}`);
      }
      continue;
    }

    if (!isPlainObject(entry)) {
      errors.push(
        `${fileName}: invalid Maestro step at ${location} (expected command string or single-key object)`,
      );
      continue;
    }

    const keys = Object.keys(entry);
    if (keys.length !== 1) {
      errors.push(
        `${fileName}: Maestro step at ${location} must be a single-key object (got keys: ${keys.join(', ') || 'none'})`,
      );
      continue;
    }

    const commandKey = keys[0];
    const commandValue = entry[commandKey];
    if (!KNOWN_MAESTRO_COMMANDS.has(commandKey)) {
      errors.push(`${fileName}: unknown or invalid Maestro step "${commandKey}" at ${location}`);
      continue;
    }

    if (commandKey === 'openLink') {
      validateOpenLinkValue(commandValue, fileName, location, errors);
      continue;
    }

    if (NESTED_COMMAND_KEYS.has(commandKey) && isPlainObject(commandValue)) {
      const hasNestedCommands = Object.prototype.hasOwnProperty.call(commandValue, 'commands');
      if (hasNestedCommands) {
        if (!Array.isArray(commandValue.commands) || commandValue.commands.length === 0) {
          errors.push(
            `${fileName}: ${commandKey} at ${location} must define a non-empty "commands" array`,
          );
        } else {
          stepCount += validateMaestroCommands(
            commandValue.commands,
            fileName,
            `${location}.${commandKey}.commands`,
            errors,
          );
        }
      } else if (commandKey === 'repeat' || commandKey === 'retry') {
        errors.push(
          `${fileName}: ${commandKey} at ${location} must define a non-empty "commands" array`,
        );
      } else if (
        commandKey === 'runFlow' &&
        (typeof commandValue.file !== 'string' || commandValue.file.trim().length === 0)
      ) {
        errors.push(
          `${fileName}: runFlow at ${location} must define either "file" or a non-empty "commands" array`,
        );
      }
    }
  }
  return stepCount;
}

/**
 * Validates a single Maestro flow YAML file using a real YAML parser (`yaml`) and
 * recursive schema checks across header, commands, nested flows, and deep links.
 */
export function ValidateMaestroFlowYaml(content, fileName, expectedAppId) {
  const errors = [];
  const normalized = content.replace(/\r\n/g, '\n');
  const lineCounter = new LineCounter();
  const docs = parseAllDocuments(normalized, {
    strict: true,
    uniqueKeys: true,
    lineCounter,
  });

  let hasParseErrors = false;
  for (const doc of docs) {
    for (const err of doc.errors) {
      hasParseErrors = true;
      const line = err.linePos?.[0]?.line;
      const prefix = typeof line === 'number' ? `${fileName}:${line}` : fileName;
      errors.push(`${prefix}: YAML parse error: ${err.message}`);
    }
  }

  if (hasParseErrors) {
    return { fileName, passed: false, appId: null, stepCount: 0, errors };
  }

  if (docs.length < 2) {
    errors.push(`${fileName}: missing Maestro "---" header/commands separator`);
    return { fileName, passed: false, appId: null, stepCount: 0, errors };
  }
  if (docs.length > 2) {
    errors.push(
      `${fileName}: expected 2 YAML documents (header and commands) separated by "---", got ${docs.length}`,
    );
    return { fileName, passed: false, appId: null, stepCount: 0, errors };
  }

  const header = docs[0].toJS();
  let appId = null;
  if (!isPlainObject(header)) {
    errors.push(`${fileName}: Maestro flow header must be a YAML mapping containing "appId"`);
  } else {
    appId = typeof header.appId === 'string' && header.appId.trim().length > 0 ? header.appId.trim() : null;
    if (!appId) {
      errors.push(`${fileName}: missing required "appId" in flow header`);
    } else if (expectedAppId && appId !== expectedAppId) {
      errors.push(`${fileName}: appId "${appId}" does not match app.json "${expectedAppId}"`);
    }
  }

  const commands = docs[1].toJS();
  if (!Array.isArray(commands) || commands.length === 0) {
    errors.push(`${fileName}: Maestro flow must define a non-empty command array after "---"`);
    return { fileName, passed: false, appId, stepCount: 0, errors };
  }

  const stepCount = validateMaestroCommands(commands, fileName, 'commands', errors);

  return {
    fileName,
    passed: errors.length === 0,
    appId,
    stepCount,
    errors,
  };
}

/**
 * Validates all `.maestro/*.yaml` and `.maestro/*.yml` flows inside `packageRoot`.
 */
export function ValidateMaestroFlows(packageRoot, expectedAppId) {
  const maestroDir = path.join(packageRoot, '.maestro');
  if (!fs.existsSync(maestroDir)) {
    return {
      passed: false,
      flowCount: 0,
      flows: [],
      errors: ['Missing .maestro/ directory'],
    };
  }

  const flowFiles = fs
    .readdirSync(maestroDir)
    .filter((name) => name.endsWith('.yaml') || name.endsWith('.yml'))
    .sort(compareDeterministic);

  if (flowFiles.length === 0) {
    return {
      passed: false,
      flowCount: 0,
      flows: [],
      errors: ['No .yaml/.yml flow files found in .maestro/'],
    };
  }

  const flows = [];
  const errors = [];
  for (const fileName of flowFiles) {
    const content = fs.readFileSync(path.join(maestroDir, fileName), 'utf8');
    const result = ValidateMaestroFlowYaml(content, fileName, expectedAppId);
    flows.push(result);
    errors.push(...result.errors);
  }

  return {
    passed: errors.length === 0,
    flowCount: flowFiles.length,
    flows,
    errors,
  };
}

const REQUIRED_IOS_PRIVACY_API_CATEGORIES = Object.freeze([
  'NSPrivacyAccessedAPICategoryUserDefaults',
  'NSPrivacyAccessedAPICategoryFileTimestamp',
  'NSPrivacyAccessedAPICategoryDiskSpace',
  'NSPrivacyAccessedAPICategorySystemBootTime',
]);

const FORBIDDEN_ANDROID_PERMISSIONS = Object.freeze([
  'android.permission.READ_MEDIA_IMAGES',
]);

/**
 * Validates Apple Required Reason API `ios.privacyManifests` (`PrivacyInfo.xcprivacy`) and
 * Google Play restricted Android permissions (e.g., forbids `READ_MEDIA_IMAGES`).
 */
export function ValidatePrivacyAndPermissions(appJson) {
  const expo = appJson?.expo ?? {};
  const errors = [];

  const androidPerms = Array.isArray(expo.android?.permissions) ? expo.android.permissions : [];
  const forbiddenFound = [];
  for (const perm of androidPerms) {
    if (typeof perm === 'string' && FORBIDDEN_ANDROID_PERMISSIONS.includes(perm.trim())) {
      forbiddenFound.push(perm.trim());
      errors.push(
        `android.permissions contains restricted Google Play permission "${perm.trim()}" (use Android Photo Picker via expo-image-picker instead)`,
      );
    }
  }

  const manifest = expo.ios?.privacyManifests;
  const declaredCategories = [];
  if (!isPlainObject(manifest)) {
    errors.push('ios.privacyManifests (PrivacyInfo.xcprivacy) is missing in app.json');
  } else {
    if (manifest.NSPrivacyTracking !== false) {
      errors.push('ios.privacyManifests.NSPrivacyTracking must be explicitly set to false');
    }
    const apiTypes = Array.isArray(manifest.NSPrivacyAccessedAPITypes)
      ? manifest.NSPrivacyAccessedAPITypes
      : [];
    const validByCategory = new Map();
    for (const entry of apiTypes) {
      if (!isPlainObject(entry)) continue;
      const category =
        typeof entry.NSPrivacyAccessedAPIType === 'string'
          ? entry.NSPrivacyAccessedAPIType.trim()
          : '';
      const reasons = Array.isArray(entry.NSPrivacyAccessedAPITypeReasons)
        ? entry.NSPrivacyAccessedAPITypeReasons.filter((r) => typeof r === 'string' && r.trim().length > 0)
        : [];
      if (category && reasons.length > 0) {
        validByCategory.set(category, reasons);
        declaredCategories.push(category);
      }
    }
    for (const requiredCategory of REQUIRED_IOS_PRIVACY_API_CATEGORIES) {
      if (!validByCategory.has(requiredCategory)) {
        errors.push(
          `ios.privacyManifests.NSPrivacyAccessedAPITypes is missing required category "${requiredCategory}" with reason codes`,
        );
      }
    }
  }

  return {
    passed: errors.length === 0,
    privacyTrackingDisabled: isPlainObject(manifest) ? manifest.NSPrivacyTracking === false : false,
    declaredApiCategories: declaredCategories.sort(compareDeterministic),
    forbiddenAndroidPermissions: forbiddenFound.sort(compareDeterministic),
    errors,
  };
}

/**
 * Runs all store-readiness preflight checks for `@memberjunction/mobile-app`.
 */
export function RunPreflightStoreCheck(options = {}) {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const packageRoot = path.resolve(options.packageRoot ?? path.resolve(scriptDir, '..'));
  const mode = options.mode ?? 'production';
  const env = options.env ?? process.env;

  const appJsonPath = path.join(packageRoot, 'app.json');
  if (!fs.existsSync(appJsonPath)) {
    return {
      schemaVersion: '1.1.0',
      ok: false,
      mode,
      packageRoot,
      checks: {
        assets: { passed: false, assets: [], errors: ['Missing app.json'] },
        identifiers: { passed: false, iosBundleId: null, androidPackage: null, scheme: null, version: null, errors: ['Missing app.json'] },
        domains: { passed: false, mode, errors: ['Missing app.json'], warnings: [] },
        privacy: { passed: false, privacyTrackingDisabled: false, declaredApiCategories: [], forbiddenAndroidPermissions: [], errors: ['Missing app.json'] },
        maestro: { passed: false, flowCount: 0, flows: [], errors: ['Missing app.json'] },
      },
    };
  }

  let appJson;
  try {
    appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const parseErr = `Invalid JSON in app.json: ${msg}`;
    return {
      schemaVersion: '1.1.0',
      ok: false,
      mode,
      packageRoot,
      checks: {
        assets: { passed: false, assets: [], errors: [parseErr] },
        identifiers: { passed: false, iosBundleId: null, androidPackage: null, scheme: null, version: null, errors: [parseErr] },
        domains: { passed: false, mode, errors: [parseErr], warnings: [] },
        privacy: { passed: false, privacyTrackingDisabled: false, declaredApiCategories: [], forbiddenAndroidPermissions: [], errors: [parseErr] },
        maestro: { passed: false, flowCount: 0, flows: [], errors: [parseErr] },
      },
    };
  }

  const assets = ValidateStoreAssets(packageRoot, appJson);
  const identifiers = ValidateIdentifiers(appJson);
  const domains = ValidateNoPlaceholderDomains(appJson, { mode, env });
  const privacy = ValidatePrivacyAndPermissions(appJson);
  const maestro = ValidateMaestroFlows(packageRoot, identifiers.androidPackage ?? undefined);

  const ok = assets.passed && identifiers.passed && domains.passed && privacy.passed && maestro.passed;

  return {
    schemaVersion: '1.1.0',
    ok,
    mode,
    packageRoot,
    checks: {
      assets,
      identifiers,
      domains,
      privacy,
      maestro,
    },
  };
}

export function FormatPreflightReport(report) {
  const mark = (passed) => (passed ? '[PASS]' : '[FAIL]');
  const lines = [
    `MJ Mobile Store Preflight Check (${report.packageRoot})`,
    `Status: ${report.ok ? 'PASS' : 'FAIL'} | Mode: ${report.mode}`,
    '',
    `${mark(report.checks.assets.passed)} Assets (${report.checks.assets.assets.length} checked): ${
      report.checks.assets.passed
        ? report.checks.assets.assets
            .map((a) => `${a.label} ${a.width}x${a.height} ${a.colorType}`)
            .join(', ')
        : report.checks.assets.errors.join('; ')
    }`,
    `${mark(report.checks.identifiers.passed)} Identifiers: ${
      report.checks.identifiers.passed
        ? `iOS=${report.checks.identifiers.iosBundleId}, Android=${report.checks.identifiers.androidPackage}, scheme=${report.checks.identifiers.scheme}, v${report.checks.identifiers.version}`
        : report.checks.identifiers.errors.join('; ')
    }`,
    `${mark(report.checks.domains.passed)} Universal/App Link Domains (${report.mode}): ${
      report.checks.domains.errors.length > 0
        ? report.checks.domains.errors.join('; ')
        : report.checks.domains.warnings.length > 0
          ? `WARN: ${report.checks.domains.warnings.join('; ')}`
          : 'no placeholder domains detected'
    }`,
    `${mark(report.checks.privacy.passed)} Privacy Manifest & Permissions: ${
      report.checks.privacy.passed
        ? `NSPrivacyTracking=false, ${report.checks.privacy.declaredApiCategories.length} Required Reason API categories, zero restricted Android permissions`
        : report.checks.privacy.errors.join('; ')
    }`,
    `${mark(report.checks.maestro.passed)} Maestro Flows (${report.checks.maestro.flowCount} flows): ${
      report.checks.maestro.passed
        ? 'all YAML flows valid'
        : report.checks.maestro.errors.join('; ')
    }`,
  ];
  return lines.join('\n');
}

export function ParsePreflightArgs(argv) {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  let json = false;
  let help = false;
  let mode = 'production';
  let packageRoot = path.resolve(scriptDir, '..');

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length).trim();
      if (!value) throw new Error('Missing directory path after --root=');
      packageRoot = path.resolve(value);
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) throw new Error('Missing directory path after --root');
      packageRoot = path.resolve(next);
      i += 1;
    } else if (arg.startsWith('--mode=')) {
      const value = arg.slice('--mode='.length).trim();
      if (value !== 'production' && value !== 'development') {
        throw new Error(`Invalid --mode value "${value}" (expected production or development)`);
      }
      mode = value;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return { json, help, mode, packageRoot };
}

export async function RunCli(
  argv = process.argv.slice(2),
  io = { stdout: console.log, stderr: console.error },
  deps = {},
) {
  try {
    const args = ParsePreflightArgs(argv);
    if (args.help) {
      io.stdout(
        'Usage: node packages/MobileApp/scripts/preflight-store-check.mjs [--json] [--root=<dir>] [--mode=production|development]',
      );
      return 0;
    }
    const report = RunPreflightStoreCheck({
      packageRoot: args.packageRoot,
      mode: args.mode,
      env: deps.env ?? process.env,
    });
    if (args.json) {
      io.stdout(JSON.stringify(report, null, 2));
    } else {
      io.stdout(FormatPreflightReport(report));
    }
    return report.ok ? 0 : 1;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    io.stderr(`preflight-store-check error: ${msg}`);
    return 1;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
}

if (isMainModule()) {
  RunCli().then((code) => {
    process.exitCode = code;
  });
}
