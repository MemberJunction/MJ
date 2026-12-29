#!/usr/bin/env node
/**
 * Hermes bundle-size budget & delta diagnostics script for `@memberjunction/mobile-app`.
 *
 * Enforces ADR-3 size ceilings per platform (`.hbc` under `<bundleDir>/_expo/static/js/{ios,android}`):
 *   - `<= 12.0 MB` (12,000,000 bytes) -> pass
 *   - `>  12.0 MB` .. `<= 15.0 MB`    -> warn (exits 0)
 *   - `>  15.0 MB` (15,000,000 bytes) -> fail (exits 1)
 *
 * Diagnostics:
 *   - Computes size delta against an optional `--baseline=<report.json>` snapshot.
 *   - Prints top contributing modules and package groups when a source map
 *     (`.hbc.map` / `.js.map`) or `--stats=<stats.json>` file is present.
 *     Source-map attribution measures UTF-8 byte length of original `sourcesContent`
 *     text (including comments), not compiled Hermes bytecode bytes, as a directional
 *     ranking guide.
 *
 * Usage:
 *   node packages/MobileApp/scripts/check-bundle-budget.mjs [options]
 *     --bundle-dir=<dir>     Directory containing `_expo/static/js/{ios,android}` (default: <root>/dist)
 *     --root=<dir>           Package root (default: packages/MobileApp)
 *     --baseline=<file>      Prior JSON report for delta calculation
 *     --stats=<file>         Optional JSON module stats file ({ modules: [{ name, size }] })
 *     --top=<n>              Number of top modules/packages to print (default: 15)
 *     --warn-bytes=<n>       Warning threshold in bytes (default: 12000000)
 *     --fail-bytes=<n>       Hard-fail threshold in bytes (default: 15000000)
 *     --require-bundle       Fail when exported .hbc bundles are missing
 *     --json                 Emit machine-readable JSON
 *     --help, -h             Show this help
 */

import fs from 'node:fs';
import path from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BUNDLE_PLATFORMS,
  BUNDLE_SIZE_FAIL_BYTES,
  BUNDLE_SIZE_TARGET_BYTES,
} from './verify-mobile-preview.mjs';

export const DEFAULT_WARN_BYTES = BUNDLE_SIZE_TARGET_BYTES; // 12.0 MB ADR-3 warning threshold (> 12 MB warns)
export const DEFAULT_FAIL_BYTES = BUNDLE_SIZE_FAIL_BYTES; // 15.0 MB ADR-3 hard failure ceiling (> 15 MB fails)
export const DEFAULT_TOP_MODULES = 15; // Concise top-N contributor limit for CI logs

function toPosix(filePath) {
  return String(filePath).split(path.sep).join('/');
}

function formatMegabytes(bytes) {
  return Number((bytes / 1_000_000).toFixed(2));
}

function formatSignedBytes(deltaBytes) {
  const sign = deltaBytes > 0 ? '+' : deltaBytes < 0 ? '-' : '';
  const abs = Math.abs(deltaBytes);
  return `${sign}${formatMegabytes(abs).toFixed(2)} MB (${sign}${abs} B)`;
}

function compareDeterministic(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/**
 * Classifies a bundle size against `warnBytes` and `failBytes` using strict `>` bounds:
 * `<= warnBytes` -> `pass`, `> warnBytes && <= failBytes` -> `warn`, `> failBytes` -> `fail`.
 */
export function EvaluateBundleStatus(bytes, warnBytes = DEFAULT_WARN_BYTES, failBytes = DEFAULT_FAIL_BYTES) {
  if (bytes > failBytes) return 'fail';
  if (bytes > warnBytes) return 'warn';
  return 'pass';
}

/**
 * Normalizes a module path from a source map or stats report into a readable repo/package label.
 */
export function NormalizeModuleName(rawName) {
  const posix = toPosix(rawName).replace(/^webpack:\/\/\/?/, '').replace(/^\.\//, '');
  const pnpmMatch = posix.match(/node_modules\/\.pnpm\/[^/]+\/node_modules\/(.+)$/);
  if (pnpmMatch) {
    return `node_modules/${pnpmMatch[1]}`;
  }
  const nodeModulesIdx = posix.lastIndexOf('/node_modules/');
  if (nodeModulesIdx !== -1) {
    return posix.slice(nodeModulesIdx + 1);
  }
  const packagesIdx = posix.indexOf('packages/');
  if (packagesIdx !== -1) {
    return posix.slice(packagesIdx);
  }
  return posix;
}

/**
 * Derives a package-level bucket name for grouping top contributors in CI logs.
 */
export function ExtractPackageGroup(normalizedName) {
  const nmMatch = normalizedName.match(/^node_modules\/(@[^/]+\/[^/]+|[^/]+)/);
  if (nmMatch) return nmMatch[1];

  const pkgMatch = normalizedName.match(/^(packages\/(?:[^/]+\/){1,2})/);
  if (pkgMatch) {
    return pkgMatch[1].replace(/\/dist\/$/, '').replace(/\/$/, '');
  }

  const topSegment = normalizedName.split('/')[0];
  return topSegment || '<unknown>';
}

function aggregateContributors(entries, topN) {
  const byModule = new Map();
  const byPackage = new Map();
  let totalBytes = 0;

  for (const entry of entries) {
    if (!entry || typeof entry.name !== 'string' || !Number.isFinite(entry.size) || entry.size <= 0) {
      continue;
    }
    const name = NormalizeModuleName(entry.name);
    const size = Math.round(entry.size);
    totalBytes += size;
    byModule.set(name, (byModule.get(name) ?? 0) + size);
    const group = ExtractPackageGroup(name);
    byPackage.set(group, (byPackage.get(group) ?? 0) + size);
  }

  const sortDesc = (a, b) => b.bytes - a.bytes || compareDeterministic(a.name, b.name);
  const toRow = ([name, bytes]) => ({
    name,
    bytes,
    kilobytes: Number((bytes / 1000).toFixed(1)),
    sharePercent: totalBytes > 0 ? Number(((bytes / totalBytes) * 100).toFixed(1)) : 0,
  });

  return {
    totalAttributedBytes: totalBytes,
    topModules: Array.from(byModule.entries()).map(toRow).sort(sortDesc).slice(0, topN),
    topPackages: Array.from(byPackage.entries()).map(toRow).sort(sortDesc).slice(0, topN),
  };
}

/**
 * Extracts per-module original source-text byte attribution from a standard source map
 * (`sources` + `sourcesContent`). Measures UTF-8 byte length of original source text (including
 * comments), not compiled Hermes bytecode bytes; shares are percentages of the attributed source
 * total and serve as a directional ranking guide.
 */
export function ExtractModulesFromSourceMap(sourceMapJson, topN = DEFAULT_TOP_MODULES) {
  if (!sourceMapJson || !Array.isArray(sourceMapJson.sources)) {
    return { totalAttributedBytes: 0, topModules: [], topPackages: [] };
  }
  const contents = Array.isArray(sourceMapJson.sourcesContent) ? sourceMapJson.sourcesContent : [];
  const entries = [];
  for (let i = 0; i < sourceMapJson.sources.length; i += 1) {
    const src = sourceMapJson.sources[i];
    const body = contents[i];
    if (typeof src !== 'string' || typeof body !== 'string') continue;
    entries.push({ name: src, size: Buffer.byteLength(body, 'utf8') });
  }
  return aggregateContributors(entries, topN);
}

/**
 * Extracts per-module byte attribution from a JSON stats report (`{ modules: [{ name, size }] }`).
 */
export function ExtractModulesFromStats(statsJson, topN = DEFAULT_TOP_MODULES) {
  const list = Array.isArray(statsJson)
    ? statsJson
    : Array.isArray(statsJson?.modules)
      ? statsJson.modules
      : [];
  const entries = list.map((item) => ({
    name: typeof item?.name === 'string' ? item.name : typeof item?.id === 'string' ? item.id : '',
    size: Number(item?.size ?? item?.bytes ?? 0),
  }));
  return aggregateContributors(entries, topN);
}

function findCompanionSourceMap(bundlePath) {
  const candidates = [`${bundlePath}.map`, bundlePath.replace(/\.hbc$/, '.js.map'), bundlePath.replace(/\.hbc$/, '.map')];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

function readJsonFile(filePath, label) {
  const raw = fs.readFileSync(filePath, 'utf8');
  try {
    return JSON.parse(raw);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Invalid JSON in ${label} (${filePath}): ${message}`);
  }
}

function loadBaselineSizes(baselinePath) {
  if (!baselinePath) return null;
  if (!fs.existsSync(baselinePath)) {
    throw new Error(`Baseline report not found: ${baselinePath}`);
  }
  const parsed = readJsonFile(baselinePath, 'baseline report');
  const map = {};
  if (Array.isArray(parsed?.platforms)) {
    for (const p of parsed.platforms) {
      if (p && typeof p.platform === 'string' && typeof p.bytes === 'number') {
        map[p.platform] = p.bytes;
      }
    }
  } else if (parsed?.platforms && typeof parsed.platforms === 'object') {
    for (const [plat, info] of Object.entries(parsed.platforms)) {
      if (typeof info === 'number') map[plat] = info;
      else if (info && typeof info.bytes === 'number') map[plat] = info.bytes;
    }
  }
  return map;
}

function findPrimaryHbcBundle(platDir) {
  if (!fs.existsSync(platDir)) return null;
  const hbcFiles = fs
    .readdirSync(platDir)
    .filter((name) => name.endsWith('.hbc'))
    .sort(compareDeterministic);
  if (hbcFiles.length === 0) return null;

  let primaryPath = path.join(platDir, hbcFiles[0]);
  let primaryBytes = fs.statSync(primaryPath).size;
  for (const name of hbcFiles.slice(1)) {
    const candidate = path.join(platDir, name);
    const sz = fs.statSync(candidate).size;
    if (sz > primaryBytes) {
      primaryPath = candidate;
      primaryBytes = sz;
    }
  }
  return { filePath: primaryPath, bytes: primaryBytes };
}

function resolvePlatformAttribution(bundlePath, statsJson, topN) {
  if (statsJson) {
    return {
      source: 'stats',
      metric: 'stats-bytes',
      ...ExtractModulesFromStats(statsJson, topN),
    };
  }
  const mapPath = findCompanionSourceMap(bundlePath);
  if (mapPath) {
    const parsedMap = readJsonFile(mapPath, 'source map');
    return {
      source: 'sourcemap',
      metric: 'original-source-bytes',
      sourceMapFile: path.basename(mapPath),
      ...ExtractModulesFromSourceMap(parsedMap, topN),
    };
  }
  return {
    source: 'none',
    metric: 'none',
    totalAttributedBytes: 0,
    topModules: [],
    topPackages: [],
  };
}

/**
 * Evaluates exported Hermes `.hbc` bundle sizes, optional deltas against a baseline,
 * and top contributing modules for CI diagnostics.
 */
export function EvaluateBundleBudget(packageRoot, options = {}) {
  const bundleDir = path.resolve(options.bundleDir ?? path.join(packageRoot, 'dist'));
  const warnBytes = options.warnBytes ?? DEFAULT_WARN_BYTES;
  const failBytes = options.failBytes ?? DEFAULT_FAIL_BYTES;
  const topN = options.topN ?? DEFAULT_TOP_MODULES;
  const requireBundle = Boolean(options.requireBundle);

  if (!Number.isFinite(warnBytes) || warnBytes <= 0) {
    throw new Error(`Invalid warnBytes threshold: ${warnBytes}`);
  }
  if (!Number.isFinite(failBytes) || failBytes <= warnBytes) {
    throw new Error(`failBytes (${failBytes}) must be greater than warnBytes (${warnBytes})`);
  }

  const baselineSizes = loadBaselineSizes(options.baselinePath);
  const statsJson = options.statsPath ? readJsonFile(options.statsPath, 'stats file') : null;

  const platforms = [];
  const warnings = [];
  const errors = [];
  let foundCount = 0;

  for (const plat of BUNDLE_PLATFORMS) {
    const platDir = path.join(bundleDir, '_expo', 'static', 'js', plat);
    const primary = findPrimaryHbcBundle(platDir);
    if (!primary) {
      platforms.push({
        platform: plat,
        status: 'missing',
        file: null,
        bytes: null,
        megabytes: null,
        deltaBytes: null,
        deltaPercent: null,
        attribution: { source: 'none', metric: 'none', totalAttributedBytes: 0, topModules: [], topPackages: [] },
      });
      continue;
    }

    foundCount += 1;
    const status = EvaluateBundleStatus(primary.bytes, warnBytes, failBytes);
    const megabytes = formatMegabytes(primary.bytes);
    const relFile = toPosix(path.relative(bundleDir, primary.filePath));
    const baselineBytes = baselineSizes && typeof baselineSizes[plat] === 'number' ? baselineSizes[plat] : null;
    const deltaBytes = baselineBytes !== null ? primary.bytes - baselineBytes : null;
    const deltaPercent =
      baselineBytes !== null && baselineBytes > 0 ? Number(((deltaBytes / baselineBytes) * 100).toFixed(2)) : null;

    if (status === 'fail') {
      errors.push(
        `${plat} Hermes bundle (${relFile}) is ${megabytes} MB (${primary.bytes} B), exceeding the ${formatMegabytes(failBytes).toFixed(1)} MB fail cap.`,
      );
    } else if (status === 'warn') {
      warnings.push(
        `${plat} Hermes bundle (${relFile}) is ${megabytes} MB (${primary.bytes} B), exceeding the ${formatMegabytes(warnBytes).toFixed(1)} MB warning threshold.`,
      );
    }

    platforms.push({
      platform: plat,
      status,
      file: relFile,
      bytes: primary.bytes,
      megabytes,
      deltaBytes,
      deltaPercent,
      attribution: resolvePlatformAttribution(primary.filePath, statsJson, topN),
    });
  }

  if (foundCount === 0) {
    if (requireBundle) {
      errors.push(
        `No exported Hermes .hbc bundles found under ${bundleDir}. Run "npx expo export --platform ios --platform android" first.`,
      );
    }
    return {
      ok: !requireBundle,
      status: requireBundle ? 'missing' : 'not-exported',
      bundleDir,
      warnBytes,
      failBytes,
      requireBundle,
      platforms,
      warnings,
      errors,
    };
  }

  if (requireBundle && foundCount < BUNDLE_PLATFORMS.length) {
    const missing = platforms.filter((p) => p.status === 'missing').map((p) => p.platform);
    errors.push(`Missing exported Hermes .hbc bundle(s) for platform(s): ${missing.join(', ')}`);
  }

  const overallStatus = errors.length > 0 ? 'fail' : warnings.length > 0 ? 'warn' : 'pass';
  return {
    ok: errors.length === 0,
    status: overallStatus,
    bundleDir,
    warnBytes,
    failBytes,
    requireBundle,
    platforms,
    warnings,
    errors,
  };
}

function formatAttributedTotal(bytes) {
  if (bytes >= 1_000_000) {
    return `${(bytes / 1_000_000).toFixed(1)} MB`;
  }
  if (bytes >= 1000) {
    return `${(bytes / 1000).toFixed(1)} KB`;
  }
  return `${bytes} B`;
}

function formatAttributionScope(attribution) {
  const totalLabel = formatAttributedTotal(attribution.totalAttributedBytes ?? 0);
  if (attribution.source === 'sourcemap') {
    return `by original source size, ${totalLabel} total; not Hermes bytecode bytes`;
  }
  return `source=${attribution.source}, ${totalLabel} total`;
}

/**
 * Formats a human-readable CI diagnostics report including deltas and top contributors.
 */
export function FormatBundleBudgetText(report) {
  const warnMb = formatMegabytes(report.warnBytes).toFixed(1);
  const failMb = formatMegabytes(report.failBytes).toFixed(1);
  const lines = [
    `Hermes Bundle Budget Check (warn > ${warnMb} MB, fail > ${failMb} MB)`,
    `Status: ${report.status.toUpperCase()} | Bundle dir: ${report.bundleDir}`,
    '',
  ];

  if (report.status === 'not-exported') {
    lines.push('No exported .hbc bundles found. Run "npx expo export --platform ios --platform android" to measure.');
    return lines.join('\n');
  }

  for (const plat of report.platforms) {
    if (plat.bytes === null) {
      lines.push(`[MISS] ${plat.platform}: missing`);
      continue;
    }
    const deltaLabel =
      plat.deltaBytes !== null
        ? ` | delta: ${formatSignedBytes(plat.deltaBytes)}${plat.deltaPercent !== null ? ` (${plat.deltaPercent > 0 ? '+' : ''}${plat.deltaPercent}%)` : ''}`
        : '';
    lines.push(`[${plat.status.toUpperCase()}] ${plat.platform}: ${plat.megabytes} MB (${plat.bytes} B)${deltaLabel} — ${plat.file}`);

    const attributionScope = formatAttributionScope(plat.attribution);
    if (plat.attribution.topPackages.length > 0) {
      lines.push(`  Top packages (${attributionScope}):`);
      for (const pkg of plat.attribution.topPackages) {
        lines.push(`    - ${pkg.name}: ${pkg.kilobytes} KB (${pkg.sharePercent}%)`);
      }
    }
    if (plat.attribution.topModules.length > 0) {
      lines.push(`  Top modules (${attributionScope}):`);
      for (const mod of plat.attribution.topModules) {
        lines.push(`    - ${mod.name}: ${mod.kilobytes} KB (${mod.sharePercent}%)`);
      }
    } else {
      lines.push('  Top modules: unavailable (export with --source-maps or pass --stats=<file> to enable attribution)');
    }
  }

  if (report.warnings.length > 0) {
    lines.push('', 'Warnings:');
    for (const warning of report.warnings) lines.push(`  - ${warning}`);
  }
  if (report.errors.length > 0) {
    lines.push('', 'Errors:');
    for (const error of report.errors) lines.push(`  - ${error}`);
  }

  return lines.join('\n');
}

function parsePositiveIntFlag(flagName, rawValue) {
  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid ${flagName} value: ${rawValue}`);
  }
  return parsed;
}

export function ParseBundleBudgetArgs(argv) {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const opts = {
    json: false,
    help: false,
    requireBundle: false,
    packageRoot: path.resolve(scriptDir, '..'),
    bundleDir: undefined,
    baselinePath: undefined,
    statsPath: undefined,
    topN: DEFAULT_TOP_MODULES,
    warnBytes: DEFAULT_WARN_BYTES,
    failBytes: DEFAULT_FAIL_BYTES,
  };

  for (const arg of argv) {
    if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--require-bundle') opts.requireBundle = true;
    else if (arg.startsWith('--root=')) opts.packageRoot = path.resolve(arg.slice('--root='.length));
    else if (arg.startsWith('--bundle-dir=')) opts.bundleDir = path.resolve(arg.slice('--bundle-dir='.length));
    else if (arg.startsWith('--baseline=')) opts.baselinePath = path.resolve(arg.slice('--baseline='.length));
    else if (arg.startsWith('--stats=')) opts.statsPath = path.resolve(arg.slice('--stats='.length));
    else if (arg.startsWith('--top=')) opts.topN = parsePositiveIntFlag('--top', arg.slice('--top='.length));
    else if (arg.startsWith('--warn-bytes=')) opts.warnBytes = parsePositiveIntFlag('--warn-bytes', arg.slice('--warn-bytes='.length));
    else if (arg.startsWith('--fail-bytes=')) opts.failBytes = parsePositiveIntFlag('--fail-bytes', arg.slice('--fail-bytes='.length));
    else throw new Error(`Unknown CLI argument: ${arg}`);
  }
  return opts;
}

export function RunBundleBudgetCli(
  argv = process.argv.slice(2),
  io = { stdout: console.log, stderr: console.error },
) {
  try {
    const args = ParseBundleBudgetArgs(argv);
    if (args.help) {
      io.stdout(
        'Usage: node packages/MobileApp/scripts/check-bundle-budget.mjs [--bundle-dir=<dir>] [--baseline=<file>] [--stats=<file>] [--top=<n>] [--warn-bytes=<n>] [--fail-bytes=<n>] [--require-bundle] [--json]',
      );
      return 0;
    }

    const report = EvaluateBundleBudget(args.packageRoot, args);
    io.stdout(args.json ? JSON.stringify(report, null, 2) : FormatBundleBudgetText(report));
    return report.ok ? 0 : 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`check-bundle-budget error: ${message}`);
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
  process.exitCode = RunBundleBudgetCli();
}
