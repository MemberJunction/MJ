import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BUNDLE_SIZE_FAIL_BYTES,
    BUNDLE_SIZE_TARGET_BYTES,
    DEFAULT_METRO_PORT,
    FormatPreviewVerificationText,
    ParseCliArgs,
    ProbeIosSimulatorReadiness,
    ProbeMetroReadiness,
    RunCli,
    ValidateExpoConfig,
    ValidateHermesBundleSizes,
    ValidateMetroConfig,
    ValidateReactNativePrimitivesImports,
    VerifyMobilePreview,
} from '../../scripts/verify-mobile-preview.mjs';

interface ExpoConfigInput {
    name?: string;
    slug?: string;
    scheme?: string;
    version?: string;
    ios?: { bundleIdentifier?: string };
    android?: { package?: string };
    plugins?: Array<string | [string, Record<string, string>]>;
}

const SCRIPT_PATH = fileURLToPath(new URL('../../scripts/verify-mobile-preview.mjs', import.meta.url).href);
const REAL_MOBILE_APP_ROOT = fileURLToPath(new URL('../..', import.meta.url).href);

function writeFile(rootDir: string, relPath: string, content: string): void {
    const fullPath = path.join(rootDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content, 'utf8');
}

function seedValidMobileFixture(rootDir: string, expoOverrides: ExpoConfigInput = {}): void {
    const baseExpo: ExpoConfigInput = {
        name: 'MJ Mobile Fixture',
        slug: 'mj-mobile-fixture',
        scheme: 'memberjunction',
        version: '0.1.0',
        ios: { bundleIdentifier: 'org.memberjunction.mobile.fixture' },
        android: { package: 'org.memberjunction.mobile.fixture' },
        plugins: ['expo-router', 'expo-secure-store'],
        ...expoOverrides,
    };

    writeFile(rootDir, 'app.json', JSON.stringify({ expo: baseExpo }, null, 2));
    writeFile(
        rootDir,
        'package.json',
        JSON.stringify(
            {
                name: '@memberjunction/mobile-app-fixture',
                version: '0.1.0',
                dependencies: {
                    '@memberjunction/ui-primitives-core': '6.3.0-edge.2',
                    expo: '~54.0.37',
                    'react-native': '0.81.5',
                },
            },
            null,
            2,
        ),
    );
    writeFile(
        rootDir,
        'metro.config.js',
        [
            "const { getDefaultConfig } = require('expo/metro-config');",
            'const path = require("node:path");',
            'const config = getDefaultConfig(__dirname);',
            'config.watchFolders = [path.resolve(__dirname, "../..")];',
            'config.resolver.nodeModulesPaths = [path.resolve(__dirname, "node_modules")];',
            'module.exports = config;',
        ].join('\n'),
    );
    writeFile(
        rootDir,
        'src/interactive/rn-primitives.ts',
        [
            "import { MJ_SPACING } from '@memberjunction/ui-primitives-core/core';",
            "import { MJSurface, MJCard, MJBadge } from '@memberjunction/ui-primitives-core/react-native';",
            'export { MJ_SPACING, MJSurface, MJCard, MJBadge };',
        ].join('\n'),
    );
}

describe('verify-mobile-preview', () => {
    let tempRoot: string;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-mobile-preview-'));
    });

    afterEach(() => {
        fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    describe('ValidateExpoConfig', () => {
        it('passes for a valid Expo app.json and package.json fixture', () => {
            seedValidMobileFixture(tempRoot);
            const result = ValidateExpoConfig(tempRoot);
            expect(result.passed).toBe(true);
            expect(result.appName).toBe('MJ Mobile Fixture');
            expect(result.slug).toBe('mj-mobile-fixture');
            expect(result.scheme).toBe('memberjunction');
            expect(result.bundleIdentifier).toBe('org.memberjunction.mobile.fixture');
            expect(result.androidPackage).toBe('org.memberjunction.mobile.fixture');
            expect(result.hasExpoRouterPlugin).toBe(true);
            expect(result.hasPrimitivesDependency).toBe(true);
            expect(result.errors).toEqual([]);
        });

        it('fails with clear diagnostics when app.json is missing or invalid', () => {
            const missingResult = ValidateExpoConfig(tempRoot);
            expect(missingResult.passed).toBe(false);
            expect(missingResult.errors).toContain('Missing app.json');

            writeFile(tempRoot, 'app.json', '{ invalid json');
            const invalidJsonResult = ValidateExpoConfig(tempRoot);
            expect(invalidJsonResult.passed).toBe(false);
            expect(invalidJsonResult.errors[0]).toMatch(/Invalid JSON in app\.json/);

            seedValidMobileFixture(tempRoot, {
                name: '',
                plugins: ['expo-secure-store'],
            });
            writeFile(
                tempRoot,
                'package.json',
                JSON.stringify({ name: '@fixture/no-primitives', dependencies: { expo: '~54.0.37' } }),
            );
            const incompleteResult = ValidateExpoConfig(tempRoot);
            expect(incompleteResult.passed).toBe(false);
            expect(incompleteResult.errors).toContain('app.json expo.name must be a non-empty string');
            expect(incompleteResult.errors).toContain('app.json expo.plugins must include "expo-router"');
            expect(incompleteResult.errors).toContain(
                'package.json must declare @memberjunction/ui-primitives-core dependency',
            );
        });
    });

    describe('ValidateMetroConfig', () => {
        it('passes for valid monorepo Metro config and fails when missing or misconfigured', () => {
            const missingResult = ValidateMetroConfig(tempRoot);
            expect(missingResult.passed).toBe(false);
            expect(missingResult.errors[0]).toMatch(/Missing Metro config/);

            writeFile(tempRoot, 'metro.config.js', 'module.exports = {};\n');
            const incompleteResult = ValidateMetroConfig(tempRoot);
            expect(incompleteResult.passed).toBe(false);
            expect(incompleteResult.hasDefaultConfig).toBe(false);
            expect(incompleteResult.hasWatchFolders).toBe(false);
            expect(incompleteResult.hasNodeModulesPaths).toBe(false);

            seedValidMobileFixture(tempRoot);
            const validResult = ValidateMetroConfig(tempRoot);
            expect(validResult.passed).toBe(true);
            expect(validResult.path).toBe('metro.config.js');
            expect(validResult.errors).toEqual([]);
        });
    });

    describe('ValidateReactNativePrimitivesImports', () => {
        it('detects @memberjunction/ui-primitives-core/react-native imports and rejects missing/web imports', () => {
            seedValidMobileFixture(tempRoot);
            const validResult = ValidateReactNativePrimitivesImports(tempRoot);
            expect(validResult.passed).toBe(true);
            expect(validResult.reactNativeImportCount).toBe(1);
            expect(validResult.coreImportCount).toBe(1);
            expect(validResult.files).toEqual(['src/interactive/rn-primitives.ts']);
            expect(validResult.importedSymbols).toEqual(['MJBadge', 'MJCard', 'MJSurface']);

            // Replace source file without RN primitives import (test files alone must not satisfy check)
            writeFile(tempRoot, 'src/interactive/rn-primitives.ts', 'export const ok = true;\n');
            writeFile(
                tempRoot,
                'src/__tests__/ignored.test.ts',
                "import { MJSurface } from '@memberjunction/ui-primitives-core/react-native';\n",
            );
            const missingImportResult = ValidateReactNativePrimitivesImports(tempRoot);
            expect(missingImportResult.passed).toBe(false);
            expect(missingImportResult.reactNativeImportCount).toBe(0);

            writeFile(
                tempRoot,
                'src/interactive/rn-primitives.ts',
                [
                    "import { MJSurface } from '@memberjunction/ui-primitives-core/react-native';",
                    "import { AppRegistry } from 'react-native-web';",
                    'export { MJSurface, AppRegistry };',
                ].join('\n'),
            );
            const forbiddenWebResult = ValidateReactNativePrimitivesImports(tempRoot);
            expect(forbiddenWebResult.passed).toBe(false);
            expect(forbiddenWebResult.errors[0]).toMatch(/react-native-web/);
        });
    });

    describe('Headless Linux CI vs macOS Simulator & Metro Readiness', () => {
        it('skips xcrun cleanly on headless Linux without Xcode or react-native-web and passes', async () => {
            seedValidMobileFixture(tempRoot);
            const execSpy = vi.fn();
            const probeMetroMock = vi.fn(async () => ({
                reachable: false,
                statusCode: null,
                body: '',
            }));

            const report = await VerifyMobilePreview({
                packageRoot: tempRoot,
                platform: 'linux',
                env: { CI: 'true' },
                execFn: execSpy,
                probeMetroFn: probeMetroMock,
            });

            expect(execSpy).not.toHaveBeenCalled();
            expect(report.ok).toBe(true);
            expect(report.headlessCi).toBe(true);
            expect(report.reactNativeWebRequired).toBe(false);
            expect(report.readiness.iosSimulator.status).toBe('unavailable');
            expect(report.readiness.iosSimulator.xcodeAvailable).toBe(false);
            expect(report.readiness.iosSimulator.requiredForCi).toBe(false);
            expect(report.readiness.metro.status).toBe('not-running');
            expect(report.readiness.metro.port).toBe(DEFAULT_METRO_PORT);
            expect(report.readiness.metro.requiredForCi).toBe(false);
        });

        it('reports booted and available iOS Simulator devices on macOS and handles xcrun errors gracefully', async () => {
            const bootedSimctlJson = JSON.stringify({
                devices: {
                    'com.apple.CoreSimulator.SimRuntime.iOS-26-5': [
                        { name: 'iPhone 17 Pro', udid: 'UDID-1', state: 'Booted', isAvailable: true },
                        { name: 'iPhone 17', udid: 'UDID-2', state: 'Shutdown', isAvailable: true },
                    ],
                },
            });

            const booted = ProbeIosSimulatorReadiness({
                platform: 'darwin',
                execFn: () => bootedSimctlJson,
            });
            expect(booted.status).toBe('booted');
            expect(booted.xcodeAvailable).toBe(true);
            expect(booted.simctlAvailable).toBe(true);
            expect(booted.availableDeviceCount).toBe(2);
            expect(booted.bootedDevices).toHaveLength(1);
            expect(booted.bootedDevices[0].name).toBe('iPhone 17 Pro');

            const errored = ProbeIosSimulatorReadiness({
                platform: 'darwin',
                execFn: () => {
                    throw new Error('xcrun not found');
                },
            });
            expect(errored.status).toBe('unavailable');
            expect(errored.xcodeAvailable).toBe(false);
            expect(errored.requiredForCi).toBe(false);

            const runningMetro = await ProbeMetroReadiness({
                metroPort: 8081,
                probeMetroFn: async () => ({
                    reachable: true,
                    statusCode: 200,
                    body: 'packager-status:running',
                }),
            });
            expect(runningMetro.status).toBe('running');
            expect(runningMetro.statusCode).toBe(200);
        });
    });

    describe('CLI & Live packages/MobileApp Verification', () => {
        it('verifies the real packages/MobileApp workspace cleanly via --json CLI', () => {
            const stdout = execFileSync(
                'node',
                [SCRIPT_PATH, '--json', `--root=${REAL_MOBILE_APP_ROOT}`],
                { encoding: 'utf8' },
            );
            const parsed = JSON.parse(stdout);
            expect(parsed.ok).toBe(true);
            expect(parsed.reactNativeWebRequired).toBe(false);
            expect(parsed.checks.expoConfig.passed).toBe(true);
            expect(parsed.checks.expoConfig.appName).toBe('MJ Mobile');
            expect(parsed.checks.metroConfig.passed).toBe(true);
            expect(parsed.checks.primitivesImports.passed).toBe(true);
            expect(parsed.checks.primitivesImports.files).toContain('src/interactive/rn-primitives.ts');
            expect(parsed.checks.primitivesImports.importedSymbols).toContain('MJSurface');
            expect(parsed.checks.primitivesImports.importedSymbols).toContain('MJCard');

            const textOutput = FormatPreviewVerificationText(parsed);
            expect(textOutput).toContain('[PASS] Expo Config');
            expect(textOutput).toContain('[PASS] Metro Config');
            expect(textOutput).toContain('[PASS] RN Primitives Imports');
        });

        it('returns exit code 1 when validation fails and exit code 0 when fixture is valid', async () => {
            const args = ParseCliArgs(['--json', `--root=${tempRoot}`, '--metro-port=8099']);
            expect(args.json).toBe(true);
            expect(args.metroPort).toBe(8099);

            const failOut: string[] = [];
            const failErr: string[] = [];
            const failCode = await RunCli(
                ['--json', `--root=${tempRoot}`],
                {
                    stdout: (msg: string) => failOut.push(msg),
                    stderr: (msg: string) => failErr.push(msg),
                },
                {
                    platform: 'linux',
                    env: { CI: 'true' },
                    probeMetroFn: async () => ({ reachable: false, statusCode: null, body: '' }),
                },
            );
            expect(failCode).toBe(1);
            const failJson = JSON.parse(failOut[0]);
            expect(failJson.ok).toBe(false);

            seedValidMobileFixture(tempRoot);
            const passOut: string[] = [];
            const passCode = await RunCli(
                ['--json', `--root=${tempRoot}`],
                {
                    stdout: (msg: string) => passOut.push(msg),
                    stderr: (msg: string) => failErr.push(msg),
                },
                {
                    platform: 'linux',
                    env: { CI: 'true' },
                    probeMetroFn: async () => ({ reachable: false, statusCode: null, body: '' }),
                },
            );
            expect(passCode).toBe(0);
            const passJson = JSON.parse(passOut[0]);
            expect(passJson.ok).toBe(true);
        });
    });

    describe('ValidateHermesBundleSizes (ADR-3 budget gate)', () => {
        it('returns non-blocking not-exported when dist/ is absent unless requireBundle is true', () => {
            const optional = ValidateHermesBundleSizes(tempRoot);
            expect(optional.passed).toBe(true);
            expect(optional.status).toBe('not-exported');

            const required = ValidateHermesBundleSizes(tempRoot, { requireBundle: true });
            expect(required.passed).toBe(false);
            expect(required.status).toBe('missing');
            expect(required.errors[0]).toMatch(/No exported Hermes \.hbc bundles/);
        });

        it('passes under 12 MB, warns between 12 MB and 15 MB, and fails at >= 15 MB', () => {
            const writeBundle = (plat: 'ios' | 'android', bytes: number) => {
                const fullPath = path.join(tempRoot, 'dist', '_expo', 'static', 'js', plat, 'entry-test.hbc');
                fs.mkdirSync(path.dirname(fullPath), { recursive: true });
                fs.writeFileSync(fullPath, Buffer.alloc(bytes));
            };

            // Pass (< 12 MB)
            writeBundle('ios', 100);
            writeBundle('android', 120);
            const passRes = ValidateHermesBundleSizes(tempRoot, {
                targetBytes: 200,
                failBytes: 300,
                requireBundle: true,
            });
            expect(passRes.passed).toBe(true);
            expect(passRes.status).toBe('pass');
            expect(passRes.warnings).toEqual([]);
            expect(passRes.errors).toEqual([]);

            // Warn (>= target, < fail)
            writeBundle('ios', 250);
            const warnRes = ValidateHermesBundleSizes(tempRoot, {
                targetBytes: 200,
                failBytes: 300,
            });
            expect(warnRes.passed).toBe(true);
            expect(warnRes.status).toBe('warn');
            expect(warnRes.warnings).toHaveLength(1);

            // Fail (>= fail)
            writeBundle('android', 350);
            const failRes = ValidateHermesBundleSizes(tempRoot, {
                targetBytes: 200,
                failBytes: 300,
            });
            expect(failRes.passed).toBe(false);
            expect(failRes.status).toBe('fail');
            expect(failRes.errors[0]).toMatch(/android Hermes bundle/);

            // Verify ADR-3 default thresholds
            expect(BUNDLE_SIZE_TARGET_BYTES).toBe(12_000_000);
            expect(BUNDLE_SIZE_FAIL_BYTES).toBe(15_000_000);
        });
    });
});
