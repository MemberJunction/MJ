import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    FormatPreflightReport,
    ParsePreflightArgs,
    ReadPngMetadata,
    RunCli,
    RunPreflightStoreCheck,
    ValidateIdentifiers,
    ValidateMaestroFlows,
    ValidateMaestroFlowYaml,
    ValidateNoPlaceholderDomains,
    ValidateStoreAssets,
} from '../../scripts/preflight-store-check.mjs';

const SCRIPT_PATH = fileURLToPath(
    new URL('../../scripts/preflight-store-check.mjs', import.meta.url).href,
);
const REAL_MOBILE_APP_ROOT = fileURLToPath(new URL('../..', import.meta.url).href);

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
        c ^= buf[i];
        for (let k = 0; k < 8; k += 1) {
            c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        }
    }
    return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
    const typeBuf = Buffer.from(type, 'ascii');
    const lenBuf = Buffer.alloc(4);
    lenBuf.writeUInt32BE(data.length, 0);
    const crcBuf = Buffer.alloc(4);
    crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
    return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function makeSolidPng(
    width: number,
    height: number,
    colorType: 2 | 6,
    rgba: readonly [number, number, number, number],
): Buffer {
    const channels = colorType === 2 ? 3 : 4;
    const stride = width * channels;
    const raw = Buffer.alloc((stride + 1) * height);
    for (let y = 0; y < height; y += 1) {
        const rowOffset = y * (stride + 1);
        raw[rowOffset] = 0;
        for (let x = 0; x < width; x += 1) {
            const p = rowOffset + 1 + x * channels;
            raw[p] = rgba[0];
            raw[p + 1] = rgba[1];
            raw[p + 2] = rgba[2];
            if (channels === 4) {
                raw[p + 3] = rgba[3];
            }
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = colorType;
    return Buffer.concat([
        PNG_SIGNATURE,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', deflateSync(raw)),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function writeFile(rootDir: string, relPath: string, content: string | Buffer): void {
    const fullPath = path.join(rootDir, relPath);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, content);
}

function seedValidStoreFixture(rootDir: string): void {
    writeFile(rootDir, 'assets/icon.png', makeSolidPng(1024, 1024, 2, [15, 42, 68, 255]));
    writeFile(rootDir, 'assets/adaptive-icon.png', makeSolidPng(1024, 1024, 6, [255, 255, 255, 255]));
    writeFile(rootDir, 'assets/splash-icon.png', makeSolidPng(1024, 1024, 6, [255, 255, 255, 255]));
    writeFile(rootDir, 'assets/notification-icon.png', makeSolidPng(96, 96, 6, [255, 255, 255, 255]));
    writeFile(rootDir, 'assets/favicon.png', makeSolidPng(48, 48, 6, [15, 42, 68, 255]));
    writeFile(
        rootDir,
        'app.json',
        JSON.stringify(
            {
                expo: {
                    name: 'MJ Mobile',
                    slug: 'mj-mobile',
                    scheme: 'memberjunction',
                    version: '6.3.0',
                    icon: './assets/icon.png',
                    splash: {
                        image: './assets/splash-icon.png',
                        resizeMode: 'contain',
                        backgroundColor: '#0F2A44',
                    },
                    ios: {
                        bundleIdentifier: 'org.memberjunction.mobile',
                    },
                    android: {
                        package: 'org.memberjunction.mobile',
                        adaptiveIcon: {
                            foregroundImage: './assets/adaptive-icon.png',
                            backgroundColor: '#0F2A44',
                        },
                    },
                    web: {
                        favicon: './assets/favicon.png',
                    },
                    plugins: [
                        'expo-router',
                        [
                            'expo-notifications',
                            {
                                icon: './assets/notification-icon.png',
                                color: '#0F2A44',
                            },
                        ],
                    ],
                },
            },
            null,
            2,
        ),
    );
    writeFile(
        rootDir,
        '.maestro/01-boot-smoke.yaml',
        [
            'appId: org.memberjunction.mobile',
            '---',
            '- launchApp',
            '- assertVisible: "New conversation"',
        ].join('\n'),
    );
}

describe('preflight-store-check', () => {
    let tempRoot: string;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-mobile-preflight-'));
    });

    afterEach(() => {
        fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    describe('Real packages/MobileApp preflight & CLI', () => {
        it('passes all production store-readiness checks on the real packages/MobileApp directory', () => {
            const stdout = execFileSync(
                'node',
                [SCRIPT_PATH, '--json', `--root=${REAL_MOBILE_APP_ROOT}`, '--mode=production'],
                { encoding: 'utf8' },
            );
            const report = JSON.parse(stdout);
            expect(report.ok).toBe(true);
            expect(report.checks.assets.passed).toBe(true);
            expect(report.checks.assets.assets).toHaveLength(5);
            expect(report.checks.identifiers.passed).toBe(true);
            expect(report.checks.domains.passed).toBe(true);
            expect(report.checks.maestro.passed).toBe(true);
            expect(report.checks.maestro.flowCount).toBeGreaterThanOrEqual(9);

            const formatted = FormatPreflightReport(report);
            expect(formatted).toContain('[PASS] Assets');
            expect(formatted).toContain('[PASS] Identifiers');
            expect(formatted).toContain('[PASS] Universal/App Link Domains (production)');
            expect(formatted).toContain('[PASS] Maestro Flows');
        });

        it('returns exit code 0 for valid fixtures, 1 for failing fixtures, and validates CLI flags', async () => {
            expect(ParsePreflightArgs(['--mode=development']).mode).toBe('development');
            expect(() => ParsePreflightArgs(['--mode=staging'])).toThrow(/Invalid --mode/);

            const helpOut: string[] = [];
            expect(
                await RunCli(['--help'], { stdout: (s: string) => helpOut.push(s), stderr: () => undefined }),
            ).toBe(0);
            expect(helpOut[0]).toContain('preflight-store-check.mjs');

            const failOut: string[] = [];
            const failCode = await RunCli(
                ['--json', `--root=${tempRoot}`],
                { stdout: (s: string) => failOut.push(s), stderr: () => undefined },
            );
            expect(failCode).toBe(1);
            expect(JSON.parse(failOut[0]).ok).toBe(false);

            seedValidStoreFixture(tempRoot);
            const passOut: string[] = [];
            const passCode = await RunCli(
                ['--json', `--root=${tempRoot}`],
                { stdout: (s: string) => passOut.push(s), stderr: () => undefined },
            );
            expect(passCode).toBe(0);
            expect(JSON.parse(passOut[0]).ok).toBe(true);
        });
    });

    describe('ValidateStoreAssets & ReadPngMetadata', () => {
        it('rejects alpha on icon.png, missing alpha on adaptive-icon.png, wrong dimensions, and colored notification icons', () => {
            seedValidStoreFixture(tempRoot);
            const appJson = JSON.parse(fs.readFileSync(path.join(tempRoot, 'app.json'), 'utf8'));

            // Break icon.png with RGBA alpha channel
            writeFile(tempRoot, 'assets/icon.png', makeSolidPng(1024, 1024, 6, [15, 42, 68, 255]));
            // Break adaptive-icon.png by removing alpha (RGB)
            writeFile(tempRoot, 'assets/adaptive-icon.png', makeSolidPng(1024, 1024, 2, [15, 42, 68, 255]));
            // Break splash-icon.png dimensions
            writeFile(tempRoot, 'assets/splash-icon.png', makeSolidPng(512, 512, 6, [255, 255, 255, 255]));
            // Break notification-icon.png monochrome white requirement with cyan pixel
            writeFile(tempRoot, 'assets/notification-icon.png', makeSolidPng(96, 96, 6, [56, 189, 248, 255]));
            // Break favicon.png with invalid PNG bytes
            writeFile(tempRoot, 'assets/favicon.png', Buffer.from('not-a-png'));

            const result = ValidateStoreAssets(tempRoot, appJson);
            expect(result.passed).toBe(false);
            const joined = result.errors.join('\n');
            expect(joined).toContain('must be opaque without alpha channel');
            expect(joined).toContain('must include an alpha channel');
            expect(joined).toContain('expected 1024x1024, got 512x512');
            expect(joined).toContain('monochrome white silhouette');
            expect(joined).toContain('not a valid PNG');

            expect(() => ReadPngMetadata(path.join(tempRoot, 'assets/favicon.png'))).toThrow(
                /not a valid PNG/,
            );
        });
    });

    describe('ValidateIdentifiers', () => {
        it('rejects malformed bundleIdentifier, Android package, scheme, and version', () => {
            const invalid = ValidateIdentifiers({
                expo: {
                    ios: { bundleIdentifier: 'org.bad_bundle' },
                    android: { package: 'singlelabel' },
                    scheme: 'HTTP://BAD',
                    version: 'not-semver',
                },
            });
            expect(invalid.passed).toBe(false);
            expect(invalid.errors).toHaveLength(4);
        });
    });

    describe('ValidateNoPlaceholderDomains', () => {
        it('fails on .example / localhost domains in production mode and warns in development mode', () => {
            const appJson = {
                expo: {
                    ios: { associatedDomains: ['applinks:app.memberjunction.example'] },
                    android: {
                        intentFilters: [
                            { data: [{ scheme: 'https', host: 'portal.example.org' }] },
                        ],
                    },
                    updates: { url: 'https://ota.internal.test/manifest' },
                },
            };

            const prod = ValidateNoPlaceholderDomains(appJson, {
                mode: 'production',
                env: { EXPO_PUBLIC_UNIVERSAL_LINK_HOST: 'localhost' },
            });
            expect(prod.passed).toBe(false);
            expect(prod.errors).toHaveLength(4);

            const dev = ValidateNoPlaceholderDomains(appJson, {
                mode: 'development',
                env: { EXPO_PUBLIC_UNIVERSAL_LINK_HOST: 'localhost' },
            });
            expect(dev.passed).toBe(true);
            expect(dev.warnings).toHaveLength(4);
        });
    });

    describe('ValidateMaestroFlows', () => {
        it('rejects malformed YAML flows, wrong appId, tabs, unbalanced quotes, unknown steps, and deprecated schemes', () => {
            expect(ValidateMaestroFlows(tempRoot).passed).toBe(false);

            const noSep = ValidateMaestroFlowYaml('appId: org.memberjunction.mobile\n', 'a.yaml');
            expect(noSep.passed).toBe(false);

            const badDetails = ValidateMaestroFlowYaml(
                [
                    'appId: com.wrong.app',
                    '---',
                    '\t- launchApp',
                    '- assertVisible: "unterminated',
                    '- bogusUnknownCommand: true',
                    '- openLink: "mjmobile://chat/1"',
                    '- openLink: "https://app.memberjunction.example/home"',
                ].join('\n'),
                'bad.yaml',
                'org.memberjunction.mobile',
            );
            expect(badDetails.passed).toBe(false);
            const joined = badDetails.errors.join('\n');
            expect(joined).toContain('does not match app.json');
            expect(joined).toContain('tab indentation');
            expect(joined).toContain('unbalanced quote');
            expect(joined).toContain('unknown or invalid Maestro step');
            expect(joined).toContain('deprecated mjmobile:// scheme');
            expect(joined).toContain('placeholder domain');
        });
    });
});
