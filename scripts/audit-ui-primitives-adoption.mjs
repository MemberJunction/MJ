#!/usr/bin/env node
/**
 * Deterministic adoption auditor for `@memberjunction/ui-primitives-core`.
 *
 * Scans `<root>/packages` (skipping `node_modules`, `dist`, `.git`, `.turbo`, `coverage`,
 * `.expo`, `.angular`) for:
 *   - `<mj-surface>`, `<mj-card>`, `<mj-stat-tile>`, `<mj-metric>`, `<mj-badge>`,
 *     `<mj-row>`, `<mj-icon>`
 *   - `props.primitives`
 *   - `@memberjunction/ui-primitives-core` imports
 *
 * Usage:
 *   node scripts/audit-ui-primitives-adoption.mjs [--json] [--root=<dir>]
 */

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const IGNORED_DIRECTORIES = new Set([
  'node_modules',
  'dist',
  '.git',
  '.turbo',
  'coverage',
  '.expo',
  '.angular',
]);

export const SCANNABLE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.html',
  '.htm',
  '.css',
  '.scss',
  '.sass',
  '.less',
]);

export const AUDIT_METRICS = Object.freeze([
  { key: 'mjSurface', label: '<mj-surface>', source: '<mj-surface(?![a-zA-Z0-9_-])', flags: 'g' },
  { key: 'mjCard', label: '<mj-card>', source: '<mj-card(?![a-zA-Z0-9_-])', flags: 'g' },
  { key: 'mjStatTile', label: '<mj-stat-tile>', source: '<mj-stat-tile(?![a-zA-Z0-9_-])', flags: 'g' },
  { key: 'mjMetric', label: '<mj-metric>', source: '<mj-metric(?![a-zA-Z0-9_-])', flags: 'g' },
  { key: 'mjBadge', label: '<mj-badge>', source: '<mj-badge(?![a-zA-Z0-9_-])', flags: 'g' },
  { key: 'mjRow', label: '<mj-row>', source: '<mj-row(?![a-zA-Z0-9_-])', flags: 'g' },
  { key: 'mjIcon', label: '<mj-icon>', source: '<mj-icon(?![a-zA-Z0-9_-])', flags: 'g' },
  { key: 'propsPrimitives', label: 'props.primitives', source: '\\bprops\\.primitives\\b', flags: 'g' },
  {
    key: 'uiPrimitivesCoreImports',
    label: '@memberjunction/ui-primitives-core imports',
    source: '(?:from\\s+|import\\s*\\(\\s*|import\\s+|require\\s*\\(\\s*|@(?:import|use)\\s+)[\'"]@memberjunction\\/ui-primitives-core(?:\\/[^\'"]*)?[\'"]',
    flags: 'g',
  },
]);

function compareDeterministic(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function toPosixPath(filePath) {
  return filePath.split(path.sep).join('/');
}

export function CreateEmptyCounts() {
  return {
    mjSurface: 0,
    mjCard: 0,
    mjStatTile: 0,
    mjMetric: 0,
    mjBadge: 0,
    mjRow: 0,
    mjIcon: 0,
    propsPrimitives: 0,
    uiPrimitivesCoreImports: 0,
    total: 0,
  };
}

export function AddCounts(target, delta) {
  let sum = 0;
  for (const metric of AUDIT_METRICS) {
    target[metric.key] += delta[metric.key];
    sum += target[metric.key];
  }
  target.total = sum;
  return target;
}

export function CountPrimitiveUsagesInText(text) {
  const counts = CreateEmptyCounts();
  if (typeof text !== 'string' || text.length === 0) {
    return counts;
  }

  let total = 0;
  for (const metric of AUDIT_METRICS) {
    const regex = new RegExp(metric.source, metric.flags);
    let count = 0;
    while (regex.exec(text) !== null) {
      count += 1;
    }
    counts[metric.key] = count;
    total += count;
  }
  counts.total = total;
  return counts;
}

export function IsScannableFile(fileName) {
  if (fileName.endsWith('.d.ts') || fileName.endsWith('.d.mts') || fileName.endsWith('.d.cts')) {
    return false;
  }
  return SCANNABLE_EXTENSIONS.has(path.extname(fileName).toLowerCase());
}

function readPackageNameIfPresent(dirPath, packageJsonCache) {
  if (packageJsonCache.has(dirPath)) {
    return packageJsonCache.get(dirPath);
  }
  const pkgJsonPath = path.join(dirPath, 'package.json');
  let resolvedName = null;
  if (fs.existsSync(pkgJsonPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      if (parsed && typeof parsed.name === 'string' && parsed.name.trim().length > 0) {
        resolvedName = parsed.name.trim();
      }
    } catch {
      resolvedName = null;
    }
  }
  packageJsonCache.set(dirPath, resolvedName);
  return resolvedName;
}

export function ResolveOwningPackage(fileDir, packagesDir, rootDir, packageJsonCache = new Map()) {
  let current = path.resolve(fileDir);
  const resolvedPackagesDir = path.resolve(packagesDir);
  const resolvedRootDir = path.resolve(rootDir);

  while (current.startsWith(resolvedPackagesDir) && current !== resolvedPackagesDir) {
    const pkgName = readPackageNameIfPresent(current, packageJsonCache);
    if (pkgName) {
      return {
        packageName: pkgName,
        packagePath: toPosixPath(path.relative(resolvedRootDir, current)),
      };
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }

  const relFromPackages = path.relative(resolvedPackagesDir, path.resolve(fileDir));
  const firstSegment = relFromPackages.split(path.sep).filter(Boolean)[0];
  const fallbackDir = firstSegment ? path.join(resolvedPackagesDir, firstSegment) : resolvedPackagesDir;
  const fallbackRel = toPosixPath(path.relative(resolvedRootDir, fallbackDir)) || 'packages';
  return {
    packageName: fallbackRel,
    packagePath: fallbackRel,
  };
}

function collectScannableFiles(dirPath, outFiles) {
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  entries.sort((a, b) => compareDeterministic(a.name, b.name));

  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      continue;
    }
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRECTORIES.has(entry.name)) {
        continue;
      }
      collectScannableFiles(fullPath, outFiles);
    } else if (entry.isFile() && IsScannableFile(entry.name)) {
      outFiles.push(fullPath);
    }
  }
}

export function AuditUiPrimitivesAdoption(options = {}) {
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const packagesDir = path.join(rootDir, 'packages');
  const packagesDirExists = fs.existsSync(packagesDir) && fs.statSync(packagesDir).isDirectory();
  const totals = CreateEmptyCounts();

  if (!packagesDirExists) {
    return {
      schemaVersion: '1.0.0',
      root: rootDir,
      packagesDir,
      packagesDirExists: false,
      scannedFiles: 0,
      matchedFiles: 0,
      packagesScanned: 0,
      packagesWithAdoption: 0,
      totals,
      packages: [],
    };
  }

  const files = [];
  collectScannableFiles(packagesDir, files);

  const packageJsonCache = new Map();
  const packageMap = new Map();
  let matchedFiles = 0;

  for (const filePath of files) {
    const owner = ResolveOwningPackage(path.dirname(filePath), packagesDir, rootDir, packageJsonCache);
    const mapKey = `${owner.packageName}\0${owner.packagePath}`;
    let pkgRecord = packageMap.get(mapKey);
    if (!pkgRecord) {
      pkgRecord = {
        packageName: owner.packageName,
        packagePath: owner.packagePath,
        filesScanned: 0,
        matchedFiles: 0,
        counts: CreateEmptyCounts(),
      };
      packageMap.set(mapKey, pkgRecord);
    }

    pkgRecord.filesScanned += 1;
    const content = fs.readFileSync(filePath, 'utf8');
    const fileCounts = CountPrimitiveUsagesInText(content);
    if (fileCounts.total > 0) {
      matchedFiles += 1;
      pkgRecord.matchedFiles += 1;
      AddCounts(pkgRecord.counts, fileCounts);
      AddCounts(totals, fileCounts);
    }
  }

  const packages = Array.from(packageMap.values())
    .filter((pkg) => pkg.counts.total > 0)
    .sort((a, b) => {
      const byName = compareDeterministic(a.packageName, b.packageName);
      if (byName !== 0) return byName;
      return compareDeterministic(a.packagePath, b.packagePath);
    });

  return {
    schemaVersion: '1.0.0',
    root: rootDir,
    packagesDir,
    packagesDirExists: true,
    scannedFiles: files.length,
    matchedFiles,
    packagesScanned: packageMap.size,
    packagesWithAdoption: packages.length,
    totals,
    packages,
  };
}

export function FormatAdoptionReportText(report) {
  const lines = [
    `MJ UI Primitives Adoption Audit (${report.root})`,
    `Packages scanned: ${report.packagesScanned} | Packages with adoption: ${report.packagesWithAdoption} | Files scanned: ${report.scannedFiles} | Matched files: ${report.matchedFiles}`,
    '',
    'Totals:',
  ];

  for (const metric of AUDIT_METRICS) {
    lines.push(`  - ${metric.label}: ${report.totals[metric.key]}`);
  }
  lines.push(`  - Total matches: ${report.totals.total}`);

  if (report.packages.length > 0) {
    lines.push('', 'Per-package breakdown:');
    for (const pkg of report.packages) {
      const nonZero = AUDIT_METRICS.filter((m) => pkg.counts[m.key] > 0)
        .map((m) => `${m.label}=${pkg.counts[m.key]}`)
        .join(', ');
      lines.push(`  - ${pkg.packageName} (${pkg.packagePath}) [total=${pkg.counts.total}, files=${pkg.matchedFiles}]: ${nonZero}`);
    }
  }

  return lines.join('\n');
}

export function ParseCliArgs(argv) {
  let json = false;
  let help = false;
  let rootDir = process.cwd();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--json') {
      json = true;
    } else if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length).trim();
      if (!value) {
        throw new Error('Missing directory path after --root=');
      }
      rootDir = path.resolve(value);
    } else if (arg === '--root') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing directory path after --root');
      }
      rootDir = path.resolve(next);
      i += 1;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return { json, help, rootDir };
}

export function RunCli(argv = process.argv.slice(2), io = { stdout: console.log, stderr: console.error }) {
  try {
    const args = ParseCliArgs(argv);
    if (args.help) {
      io.stdout(
        'Usage: node scripts/audit-ui-primitives-adoption.mjs [--json] [--root=<dir>]',
      );
      return 0;
    }

    const report = AuditUiPrimitivesAdoption({ rootDir: args.rootDir });
    if (args.json) {
      io.stdout(JSON.stringify(report, null, 2));
    } else {
      io.stdout(FormatAdoptionReportText(report));
    }
    return 0;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`audit-ui-primitives-adoption error: ${message}`);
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
  process.exitCode = RunCli();
}
