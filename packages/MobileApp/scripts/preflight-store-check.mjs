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

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const MIN_IHDR_LENGTH = 13; // PNG IHDR chunk payload length per ISO/IEC 15948
const COLOR_TYPE_GRAYSCALE = 0; // 1 channel (opaque)
const COLOR_TYPE_RGB = 2; // 3 channels (opaque)
const COLOR_TYPE_INDEXED = 3; // Palette
const COLOR_TYPE_GRAYSCALE_ALPHA = 4; // 2 channels (with alpha)
const COLOR_TYPE_RGBA = 6; // 4 channels (with alpha)

const IOS_BUNDLE_ID_PATTERN = /^[A-Za-z][A-Za-z0-9-]*(?:\.[A-Za-z0-9][A-Za-z0-9-]*)+$/;
const ANDROID_PACKAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*)+$/;
const URL_SCHEME_PATTERN = /^[a-z][a-z0-9+.-]*$/;
const SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const PLACEHOLDER_HOST_PATTERN =
  /(?:^|\.)(?:example|invalid|test|localhost)$|(?:^|\.)example\.(?:com|org|net)$/i;

const KNOWN_MAESTRO_COMMANDS = new Set([
  'addMedia',
  'assertNotVisible',
  'assertTrue',
  'assertVisible',
  'back',
  'clearKeychain',
  'clearState',
  'copyTextFrom',
  'doubleTapOn',
  'eraseText',
  'evalScript',
  'extendedWaitUntil',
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
  'travel',
  'waitForAnimationToEnd',
]);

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

/**
 * Reads PNG signature, IHDR dimensions/color metadata, and optionally checks whether
 * all visible (alpha > 0) pixels are pure monochrome white (`255, 255, 255`).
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
  let interlaceMethod = 0;
  let ihdrSeen = false;
  let iendSeen = false;
  const idatChunks = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > buf.length) {
      throw new Error(`Truncated PNG chunk "${type}"`);
    }
    const chunkData = buf.subarray(dataStart, dataEnd);
    if (type === 'IHDR') {
      if (length < MIN_IHDR_LENGTH) {
        throw new Error(`Invalid PNG IHDR length: ${length}`);
      }
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
      interlaceMethod = chunkData[12];
      ihdrSeen = true;
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      iendSeen = true;
      break;
    }
    offset = dataEnd + 4;
  }

  if (!ihdrSeen) {
    throw new Error('PNG is missing required IHDR chunk');
  }
  if (!iendSeen) {
    throw new Error('PNG is missing required IEND chunk');
  }

  let isMonochromeWhite = null;
  let hasTransparentPixel = null;
  if (options.inspectPixels && idatChunks.length > 0 && bitDepth === 8 && interlaceMethod === 0) {
    const bpp =
      colorType === COLOR_TYPE_RGBA
        ? 4
        : colorType === COLOR_TYPE_GRAYSCALE_ALPHA
          ? 2
          : colorType === COLOR_TYPE_RGB
            ? 3
            : colorType === COLOR_TYPE_GRAYSCALE
              ? 1
              : 0;
    if (bpp > 0) {
      const inflated = inflateSync(Buffer.concat(idatChunks));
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
  }

  return {
    width,
    height,
    bitDepth,
    colorType,
    colorTypeName: colorTypeLabel(colorType),
    hasAlpha: hasAlphaChannel(colorType),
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
      itemErrors.push(`must be opaque without alpha channel (got ${meta.colorTypeName})`);
    }
    if (spec.requireAlpha && !meta.hasAlpha) {
      itemErrors.push(`must include an alpha channel (got ${meta.colorTypeName})`);
    }
    if (spec.requireMonochromeWhite && meta.isMonochromeWhite !== true) {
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

function hasBalancedQuotes(line) {
  let inSingle = false;
  let inDouble = false;
  let escaped = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inDouble && ch === '\\') {
      escaped = true;
      continue;
    }
    if (!inDouble && ch === "'") {
      inSingle = !inSingle;
    } else if (!inSingle && ch === '"') {
      inDouble = !inDouble;
    } else if (!inSingle && !inDouble && ch === '#') {
      // Inline comment starts; ignore remainder of line
      break;
    }
  }
  return !inSingle && !inDouble;
}

/**
 * Validates a single Maestro flow YAML file for structural validity without external YAML deps.
 */
export function ValidateMaestroFlowYaml(content, fileName, expectedAppId) {
  const errors = [];
  const normalized = content.replace(/\r\n/g, '\n');
  const separatorMatch = normalized.match(/^---\s*$/m);
  if (!separatorMatch || separatorMatch.index === undefined) {
    errors.push(`${fileName}: missing Maestro "---" header/commands separator`);
    return { fileName, passed: false, appId: null, stepCount: 0, errors };
  }

  const headerText = normalized.slice(0, separatorMatch.index);
  const bodyText = normalized.slice(separatorMatch.index + separatorMatch[0].length);

  const appIdMatch = headerText.match(/^\s*appId:\s*["']?([^\s"']+)["']?\s*$/m);
  const appId = appIdMatch ? appIdMatch[1] : null;
  if (!appId) {
    errors.push(`${fileName}: missing required "appId" in flow header`);
  } else if (expectedAppId && appId !== expectedAppId) {
    errors.push(`${fileName}: appId "${appId}" does not match app.json "${expectedAppId}"`);
  }

  const allLines = normalized.split('\n');
  for (let i = 0; i < allLines.length; i += 1) {
    const line = allLines[i];
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^\t/.test(line) || /^ +\t/.test(line)) {
      errors.push(`${fileName}:${i + 1}: tab indentation is invalid in YAML`);
    }
    if (!hasBalancedQuotes(line)) {
      errors.push(`${fileName}:${i + 1}: unbalanced quote in YAML line`);
    }
  }

  let stepCount = 0;
  for (const line of bodyText.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (/^- /.test(line)) {
      stepCount += 1;
      const stepExpr = line.slice(2).trim();
      const keyMatch = stepExpr.match(/^([A-Za-z][A-Za-z0-9_]*)\s*(?::|$)/);
      const commandKey = keyMatch ? keyMatch[1] : null;
      if (!commandKey || !KNOWN_MAESTRO_COMMANDS.has(commandKey)) {
        errors.push(`${fileName}: unknown or invalid Maestro step "${stepExpr}"`);
      }
      if (commandKey === 'openLink') {
        const urlMatch = stepExpr.match(/^openLink:\s*["']?([^"'\s]+)["']?/);
        const link = urlMatch ? urlMatch[1] : '';
        if (/^mjmobile:\/\//i.test(link)) {
          errors.push(`${fileName}: openLink uses deprecated mjmobile:// scheme ("${link}")`);
        }
        if (/^https?:\/\//i.test(link) && isPlaceholderDomain(link)) {
          errors.push(`${fileName}: openLink uses placeholder domain ("${link}")`);
        }
      }
    } else if (!/^\s+/.test(line)) {
      errors.push(`${fileName}: unexpected non-indented line in Maestro commands section: "${trimmed}"`);
    }
  }

  if (stepCount === 0) {
    errors.push(`${fileName}: Maestro flow defines zero command steps`);
  }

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
      schemaVersion: '1.0.0',
      ok: false,
      mode,
      packageRoot,
      checks: {
        assets: { passed: false, assets: [], errors: ['Missing app.json'] },
        identifiers: { passed: false, iosBundleId: null, androidPackage: null, scheme: null, version: null, errors: ['Missing app.json'] },
        domains: { passed: false, mode, errors: ['Missing app.json'], warnings: [] },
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
      schemaVersion: '1.0.0',
      ok: false,
      mode,
      packageRoot,
      checks: {
        assets: { passed: false, assets: [], errors: [parseErr] },
        identifiers: { passed: false, iosBundleId: null, androidPackage: null, scheme: null, version: null, errors: [parseErr] },
        domains: { passed: false, mode, errors: [parseErr], warnings: [] },
        maestro: { passed: false, flowCount: 0, flows: [], errors: [parseErr] },
      },
    };
  }

  const assets = ValidateStoreAssets(packageRoot, appJson);
  const identifiers = ValidateIdentifiers(appJson);
  const domains = ValidateNoPlaceholderDomains(appJson, { mode, env });
  const maestro = ValidateMaestroFlows(packageRoot, identifiers.androidPackage ?? undefined);

  const ok = assets.passed && identifiers.passed && domains.passed && maestro.passed;

  return {
    schemaVersion: '1.0.0',
    ok,
    mode,
    packageRoot,
    checks: {
      assets,
      identifiers,
      domains,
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
