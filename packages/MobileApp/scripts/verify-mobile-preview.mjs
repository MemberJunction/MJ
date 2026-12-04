#!/usr/bin/env node
/**
 * Headless-CI-safe MobileApp preview & primitives verification script.
 *
 * Validates:
 *   1. Expo configuration (`app.json`) and workspace `package.json` dependencies
 *   2. Metro bundler configuration (`metro.config.*`) for monorepo workspace resolution
 *   3. Source imports of `@memberjunction/ui-primitives-core/react-native` (plus `/core`)
 *   4. Local iOS Simulator (`xcrun simctl`) and Metro dev server (`:8081`) readiness
 *      without requiring Xcode, an active simulator, or `react-native-web` in Linux CI.
 *
 * Usage:
 *   node packages/MobileApp/scripts/verify-mobile-preview.mjs [--json] [--root=<dir>] [--metro-port=<port>]
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_METRO_PORT = 8081; // Standard React Native / Expo Metro bundler TCP port
export const DEFAULT_METRO_PROBE_TIMEOUT_MS = 500; // Fast localhost HTTP /status probe timeout so CI never stalls
export const METRO_CONFIG_CANDIDATES = Object.freeze([
  'metro.config.js',
  'metro.config.cjs',
  'metro.config.mjs',
  'metro.config.ts',
]);

const IGNORED_DIRS = new Set(['node_modules', 'dist', '.git', '.turbo', 'coverage', '.expo']);
const SCANNABLE_SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']);

function compareDeterministic(a, b) {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function toPosixPath(filePath) {
  return filePath.split(path.sep).join('/');
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function hasExpoRouterPlugin(plugins) {
  if (!Array.isArray(plugins)) {
    return false;
  }
  return plugins.some((entry) => {
    if (typeof entry === 'string') {
      return entry === 'expo-router';
    }
    if (Array.isArray(entry) && typeof entry[0] === 'string') {
      return entry[0] === 'expo-router';
    }
    return false;
  });
}

/**
 * Validates `app.json` (Expo config) and `package.json` inside `packageRoot`.
 */
export function ValidateExpoConfig(packageRoot) {
  const appJsonPath = path.join(packageRoot, 'app.json');
  const pkgJsonPath = path.join(packageRoot, 'package.json');
  const errors = [];
  const warnings = [];

  if (!fs.existsSync(appJsonPath)) {
    errors.push('Missing app.json');
    return {
      passed: false,
      path: 'app.json',
      appName: null,
      slug: null,
      scheme: null,
      version: null,
      bundleIdentifier: null,
      androidPackage: null,
      hasExpoRouterPlugin: false,
      hasPrimitivesDependency: false,
      errors,
      warnings,
    };
  }

  let appJson = null;
  try {
    appJson = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    errors.push(`Invalid JSON in app.json: ${message}`);
    return {
      passed: false,
      path: 'app.json',
      appName: null,
      slug: null,
      scheme: null,
      version: null,
      bundleIdentifier: null,
      androidPackage: null,
      hasExpoRouterPlugin: false,
      hasPrimitivesDependency: false,
      errors,
      warnings,
    };
  }

  const expo = appJson && typeof appJson.expo === 'object' && appJson.expo !== null ? appJson.expo : null;
  if (!expo) {
    errors.push('app.json must define a top-level "expo" object');
  }

  const appName = expo && isNonEmptyString(expo.name) ? expo.name.trim() : null;
  const slug = expo && isNonEmptyString(expo.slug) ? expo.slug.trim() : null;
  const scheme = expo && isNonEmptyString(expo.scheme) ? expo.scheme.trim() : null;
  const version = expo && isNonEmptyString(expo.version) ? expo.version.trim() : null;
  const bundleIdentifier =
    expo && expo.ios && isNonEmptyString(expo.ios.bundleIdentifier)
      ? expo.ios.bundleIdentifier.trim()
      : null;
  const androidPackage =
    expo && expo.android && isNonEmptyString(expo.android.package)
      ? expo.android.package.trim()
      : null;
  const expoRouterConfigured = expo ? hasExpoRouterPlugin(expo.plugins) : false;

  if (expo) {
    if (!appName) errors.push('app.json expo.name must be a non-empty string');
    if (!slug) errors.push('app.json expo.slug must be a non-empty string');
    if (!scheme) errors.push('app.json expo.scheme must be a non-empty string');
    if (!version) errors.push('app.json expo.version must be a non-empty string');
    if (!bundleIdentifier) errors.push('app.json expo.ios.bundleIdentifier must be a non-empty string');
    if (!androidPackage) errors.push('app.json expo.android.package must be a non-empty string');
    if (!expoRouterConfigured) errors.push('app.json expo.plugins must include "expo-router"');
  }

  let hasPrimitivesDependency = false;
  if (fs.existsSync(pkgJsonPath)) {
    try {
      const pkgJson = JSON.parse(fs.readFileSync(pkgJsonPath, 'utf8'));
      const deps = {
        ...(pkgJson.dependencies ?? {}),
        ...(pkgJson.devDependencies ?? {}),
        ...(pkgJson.peerDependencies ?? {}),
      };
      hasPrimitivesDependency = typeof deps['@memberjunction/ui-primitives-core'] === 'string';
      if (!hasPrimitivesDependency) {
        errors.push('package.json must declare @memberjunction/ui-primitives-core dependency');
      }
      if (typeof deps['react-native-web'] === 'string') {
        warnings.push('react-native-web is present in package.json even though headless verification does not require it');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      errors.push(`Invalid JSON in package.json: ${message}`);
    }
  } else {
    errors.push('Missing package.json');
  }

  return {
    passed: errors.length === 0,
    path: 'app.json',
    appName,
    slug,
    scheme,
    version,
    bundleIdentifier,
    androidPackage,
    hasExpoRouterPlugin: expoRouterConfigured,
    hasPrimitivesDependency,
    errors,
    warnings,
  };
}

/**
 * Validates `metro.config.*` inside `packageRoot` for Expo/monorepo compatibility.
 */
export function ValidateMetroConfig(packageRoot) {
  const errors = [];
  const foundName = METRO_CONFIG_CANDIDATES.find((candidate) =>
    fs.existsSync(path.join(packageRoot, candidate)),
  );

  if (!foundName) {
    errors.push(`Missing Metro config (expected one of: ${METRO_CONFIG_CANDIDATES.join(', ')})`);
    return {
      passed: false,
      path: null,
      hasDefaultConfig: false,
      hasExport: false,
      hasWatchFolders: false,
      hasNodeModulesPaths: false,
      errors,
    };
  }

  const metroPath = path.join(packageRoot, foundName);
  const content = fs.readFileSync(metroPath, 'utf8');
  if (content.trim().length === 0) {
    errors.push(`${foundName} is empty`);
  }

  const hasDefaultConfig = /\bgetDefaultConfig\b/.test(content) && /expo\/metro-config/.test(content);
  const hasExport = /\bmodule\.exports\b|\bexport\s+default\b/.test(content);
  const hasWatchFolders = /\bwatchFolders\b/.test(content);
  const hasNodeModulesPaths = /\bnodeModulesPaths\b/.test(content);

  if (!hasDefaultConfig) {
    errors.push(`${foundName} must call getDefaultConfig from expo/metro-config`);
  }
  if (!hasExport) {
    errors.push(`${foundName} must export the Metro configuration`);
  }
  if (!hasWatchFolders) {
    errors.push(`${foundName} must configure watchFolders for monorepo workspace resolution`);
  }
  if (!hasNodeModulesPaths) {
    errors.push(`${foundName} must configure resolver.nodeModulesPaths for workspace dependencies`);
  }

  return {
    passed: errors.length === 0,
    path: foundName,
    hasDefaultConfig,
    hasExport,
    hasWatchFolders,
    hasNodeModulesPaths,
    errors,
  };
}

function collectSourceFiles(dirPath, outFiles) {
  if (!fs.existsSync(dirPath)) {
    return;
  }
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  entries.sort((a, b) => compareDeterministic(a.name, b.name));

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name) || entry.name === '__tests__') continue;
      collectSourceFiles(fullPath, outFiles);
    } else if (entry.isFile()) {
      if (
        entry.name.endsWith('.d.ts') ||
        entry.name.endsWith('.test.ts') ||
        entry.name.endsWith('.test.tsx') ||
        entry.name.endsWith('.spec.ts') ||
        entry.name.endsWith('.spec.tsx')
      ) {
        continue;
      }
      if (SCANNABLE_SOURCE_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
        outFiles.push(fullPath);
      }
    }
  }
}

function extractImportedSymbolsForSubpath(sourceText, subpath) {
  const escaped = subpath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const importRegex = new RegExp(
    `import\\s+(?:type\\s+)?\\{([^}]*)\\}\\s+from\\s+['"]${escaped}['"]`,
    'g',
  );
  const symbols = new Set();
  let match = importRegex.exec(sourceText);
  while (match !== null) {
    const specifiers = match[1]
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean);
    for (const rawSpec of specifiers) {
      const cleaned = rawSpec.replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
      if (cleaned) {
        symbols.add(cleaned);
      }
    }
    match = importRegex.exec(sourceText);
  }
  return Array.from(symbols).sort(compareDeterministic);
}

/**
 * Validates that source files under `src/` and `app/` import `@memberjunction/ui-primitives-core/react-native`.
 */
export function ValidateReactNativePrimitivesImports(packageRoot) {
  const sourceFiles = [];
  collectSourceFiles(path.join(packageRoot, 'src'), sourceFiles);
  collectSourceFiles(path.join(packageRoot, 'app'), sourceFiles);
  sourceFiles.sort(compareDeterministic);

  const rnImportRegex =
    /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)['"]@memberjunction\/ui-primitives-core\/react-native['"]/g;
  const coreImportRegex =
    /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)['"]@memberjunction\/ui-primitives-core\/core['"]/g;
  const rnWebImportRegex =
    /(?:from\s+|import\s*\(\s*|import\s+|require\s*\(\s*)['"]react-native-web(?:\/[^'"]*)?['"]/g;

  const matchedRnFiles = [];
  const matchedCoreFiles = [];
  const rnWebFiles = [];
  const importedSymbolsSet = new Set();
  let reactNativeImportCount = 0;
  let coreImportCount = 0;

  for (const filePath of sourceFiles) {
    const content = fs.readFileSync(filePath, 'utf8');
    const relPath = toPosixPath(path.relative(packageRoot, filePath));

    const rnMatches = content.match(rnImportRegex);
    if (rnMatches && rnMatches.length > 0) {
      reactNativeImportCount += rnMatches.length;
      matchedRnFiles.push(relPath);
      for (const sym of extractImportedSymbolsForSubpath(
        content,
        '@memberjunction/ui-primitives-core/react-native',
      )) {
        importedSymbolsSet.add(sym);
      }
    }

    const coreMatches = content.match(coreImportRegex);
    if (coreMatches && coreMatches.length > 0) {
      coreImportCount += coreMatches.length;
      matchedCoreFiles.push(relPath);
    }

    const webMatches = content.match(rnWebImportRegex);
    if (webMatches && webMatches.length > 0) {
      rnWebFiles.push(relPath);
    }
  }

  const errors = [];
  if (reactNativeImportCount === 0) {
    errors.push(
      'No source files under src/ or app/ import "@memberjunction/ui-primitives-core/react-native"',
    );
  }
  if (rnWebFiles.length > 0) {
    errors.push(
      `Forbidden react-native-web import(s) found in: ${rnWebFiles.join(', ')}`,
    );
  }

  return {
    passed: errors.length === 0,
    scannedSourceFiles: sourceFiles.length,
    reactNativeImportCount,
    coreImportCount,
    files: matchedRnFiles.sort(compareDeterministic),
    coreFiles: matchedCoreFiles.sort(compareDeterministic),
    importedSymbols: Array.from(importedSymbolsSet).sort(compareDeterministic),
    errors,
  };
}

function defaultExecCommand(command, args) {
  return execFileSync(command, args, {
    encoding: 'utf8',
    timeout: 5000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * Probes local iOS Simulator / Xcode availability without failing headless Linux CI.
 */
export function ProbeIosSimulatorReadiness(options = {}) {
  const platform = options.platform ?? process.platform;
  const execFn = options.execFn ?? defaultExecCommand;

  if (platform !== 'darwin') {
    return {
      status: 'unavailable',
      platform,
      xcodeAvailable: false,
      simctlAvailable: false,
      bootedDevices: [],
      availableDeviceCount: 0,
      reason: `iOS Simulator / Xcode requires macOS (darwin); current platform is ${platform}. Skipped cleanly for headless CI.`,
      requiredForCi: false,
    };
  }

  try {
    const raw = execFn('xcrun', ['simctl', 'list', 'devices', 'available', '-j']);
    const parsed = JSON.parse(raw);
    const devicesByRuntime =
      parsed && typeof parsed.devices === 'object' && parsed.devices !== null
        ? parsed.devices
        : {};

    const availableDevices = [];
    const bootedDevices = [];

    for (const runtime of Object.keys(devicesByRuntime).sort(compareDeterministic)) {
      const list = Array.isArray(devicesByRuntime[runtime]) ? devicesByRuntime[runtime] : [];
      for (const dev of list) {
        if (!dev || dev.isAvailable === false) continue;
        const entry = {
          name: typeof dev.name === 'string' ? dev.name : 'Unknown Device',
          udid: typeof dev.udid === 'string' ? dev.udid : '',
          state: typeof dev.state === 'string' ? dev.state : 'Unknown',
          runtime,
        };
        availableDevices.push(entry);
        if (entry.state === 'Booted') {
          bootedDevices.push(entry);
        }
      }
    }

    const status =
      bootedDevices.length > 0
        ? 'booted'
        : availableDevices.length > 0
          ? 'available-not-booted'
          : 'unavailable';

    return {
      status,
      platform,
      xcodeAvailable: true,
      simctlAvailable: true,
      bootedDevices,
      availableDeviceCount: availableDevices.length,
      reason:
        status === 'booted'
          ? `${bootedDevices.length} iOS Simulator device(s) booted.`
          : status === 'available-not-booted'
            ? `${availableDevices.length} iOS Simulator device(s) available (none currently booted).`
            : 'xcrun simctl responded, but no available iOS Simulator devices were found.',
      requiredForCi: false,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      status: 'unavailable',
      platform,
      xcodeAvailable: false,
      simctlAvailable: false,
      bootedDevices: [],
      availableDeviceCount: 0,
      reason: `xcrun simctl unavailable (${message}); skipping simulator preview check cleanly.`,
      requiredForCi: false,
    };
  }
}

export function DefaultProbeMetroHttp(port, timeoutMs = DEFAULT_METRO_PROBE_TIMEOUT_MS) {
  const url = `http://127.0.0.1:${port}/status`;
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => {
        body += chunk;
      });
      res.on('end', () => {
        resolve({
          reachable: res.statusCode === 200,
          statusCode: res.statusCode ?? null,
          body: body.trim(),
        });
      });
    });

    req.on('timeout', () => {
      req.destroy();
      resolve({ reachable: false, statusCode: null, body: '' });
    });

    req.on('error', () => {
      resolve({ reachable: false, statusCode: null, body: '' });
    });
  });
}

/**
 * Probes local Metro bundler readiness cleanly without requiring Metro to be running in CI.
 */
export async function ProbeMetroReadiness(options = {}) {
  const port = options.metroPort ?? DEFAULT_METRO_PORT;
  const probeMetroFn = options.probeMetroFn ?? DefaultProbeMetroHttp;
  const url = `http://127.0.0.1:${port}/status`;

  try {
    const res = await probeMetroFn(port);
    const isPackagerRunning =
      Boolean(res && res.reachable) &&
      (typeof res.body !== 'string' ||
        res.body.length === 0 ||
        res.body.includes('packager-status:running'));
    return {
      status: isPackagerRunning ? 'running' : 'not-running',
      port,
      url,
      statusCode: res?.statusCode ?? null,
      detail: res?.body || null,
      requiredForCi: false,
    };
  } catch {
    return {
      status: 'not-running',
      port,
      url,
      statusCode: null,
      detail: null,
      requiredForCi: false,
    };
  }
}

/**
 * Runs all MobileApp preview & React Native primitives verification checks.
 */
export async function VerifyMobilePreview(options = {}) {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const packageRoot = path.resolve(options.packageRoot ?? path.resolve(scriptDir, '..'));
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const headlessCi = Boolean(env?.CI) || platform !== 'darwin';

  const expoConfig = ValidateExpoConfig(packageRoot);
  const metroConfig = ValidateMetroConfig(packageRoot);
  const primitivesImports = ValidateReactNativePrimitivesImports(packageRoot);
  const iosSimulator = ProbeIosSimulatorReadiness({
    platform,
    execFn: options.execFn,
  });
  const metro = await ProbeMetroReadiness({
    metroPort: options.metroPort,
    probeMetroFn: options.probeMetroFn,
  });

  const ok = expoConfig.passed && metroConfig.passed && primitivesImports.passed;

  return {
    schemaVersion: '1.0.0',
    ok,
    packageRoot,
    platform,
    headlessCi,
    reactNativeWebRequired: false,
    checks: {
      expoConfig,
      metroConfig,
      primitivesImports,
    },
    readiness: {
      iosSimulator,
      metro,
    },
  };
}

export function FormatPreviewVerificationText(report) {
  const mark = (passed) => (passed ? '[PASS]' : '[FAIL]');
  const lines = [
    `MJ Mobile Preview Verification (${report.packageRoot})`,
    `Status: ${report.ok ? 'PASS' : 'FAIL'} | Platform: ${report.platform} | Headless CI mode: ${report.headlessCi} | react-native-web required: ${report.reactNativeWebRequired}`,
    '',
    `${mark(report.checks.expoConfig.passed)} Expo Config (${report.checks.expoConfig.path}): ${
      report.checks.expoConfig.passed
        ? `${report.checks.expoConfig.appName} (${report.checks.expoConfig.slug}, scheme=${report.checks.expoConfig.scheme})`
        : report.checks.expoConfig.errors.join('; ')
    }`,
    `${mark(report.checks.metroConfig.passed)} Metro Config (${report.checks.metroConfig.path ?? 'missing'}): ${
      report.checks.metroConfig.passed
        ? 'workspace watchFolders + nodeModulesPaths configured'
        : report.checks.metroConfig.errors.join('; ')
    }`,
    `${mark(report.checks.primitivesImports.passed)} RN Primitives Imports (@memberjunction/ui-primitives-core/react-native): ${
      report.checks.primitivesImports.passed
        ? `${report.checks.primitivesImports.reactNativeImportCount} import(s) across ${report.checks.primitivesImports.files.length} file(s)`
        : report.checks.primitivesImports.errors.join('; ')
    }`,
    '',
    `Readiness (non-blocking in headless CI):`,
    `  - iOS Simulator: ${report.readiness.iosSimulator.status} (${report.readiness.iosSimulator.reason})`,
    `  - Metro Bundler (${report.readiness.metro.url}): ${report.readiness.metro.status}`,
  ];
  return lines.join('\n');
}

export function ParseCliArgs(argv, env = process.env) {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  let json = false;
  let help = false;
  let packageRoot = path.resolve(scriptDir, '..');
  const envPort = env?.RCT_METRO_PORT ? Number.parseInt(env.RCT_METRO_PORT, 10) : NaN;
  let metroPort = Number.isInteger(envPort) && envPort > 0 ? envPort : DEFAULT_METRO_PORT;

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
    } else if (arg.startsWith('--metro-port=')) {
      const rawPort = arg.slice('--metro-port='.length).trim();
      const parsedPort = Number.parseInt(rawPort, 10);
      if (!Number.isInteger(parsedPort) || parsedPort <= 0 || parsedPort > 65535) {
        throw new Error(`Invalid --metro-port value: ${rawPort}`);
      }
      metroPort = parsedPort;
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  return { json, help, packageRoot, metroPort };
}

export async function RunCli(
  argv = process.argv.slice(2),
  io = { stdout: console.log, stderr: console.error },
  deps = {},
) {
  try {
    const args = ParseCliArgs(argv, deps.env ?? process.env);
    if (args.help) {
      io.stdout(
        'Usage: node packages/MobileApp/scripts/verify-mobile-preview.mjs [--json] [--root=<dir>] [--metro-port=<port>]',
      );
      return 0;
    }

    const report = await VerifyMobilePreview({
      packageRoot: args.packageRoot,
      metroPort: args.metroPort,
      platform: deps.platform,
      env: deps.env,
      execFn: deps.execFn,
      probeMetroFn: deps.probeMetroFn,
    });

    if (args.json) {
      io.stdout(JSON.stringify(report, null, 2));
    } else {
      io.stdout(FormatPreviewVerificationText(report));
    }
    return report.ok ? 0 : 1;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    io.stderr(`verify-mobile-preview error: ${message}`);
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
