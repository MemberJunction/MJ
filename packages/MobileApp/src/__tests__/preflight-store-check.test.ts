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
    ValidatePrivacyAndPermissions,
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

function makeWhiteSilhouettePng(width: number, height: number): Buffer {
    const channels = 4;
    const stride = width * channels;
    const raw = Buffer.alloc((stride + 1) * height);
    const minX = Math.floor(width / 4);
    const maxX = Math.floor((width * 3) / 4);
    const minY = Math.floor(height / 4);
    const maxY = Math.floor((height * 3) / 4);
    for (let y = 0; y < height; y += 1) {
        const rowOffset = y * (stride + 1);
        raw[rowOffset] = 0;
        for (let x = 0; x < width; x += 1) {
            const p = rowOffset + 1 + x * channels;
            const inside = x >= minX && x < maxX && y >= minY && y < maxY;
            raw[p] = inside ? 255 : 0;
            raw[p + 1] = inside ? 255 : 0;
            raw[p + 2] = inside ? 255 : 0;
            raw[p + 3] = inside ? 255 : 0;
        }
    }
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    return Buffer.concat([
        PNG_SIGNATURE,
        pngChunk('IHDR', ihdr),
        pngChunk('IDAT', deflateSync(raw)),
        pngChunk('IEND', Buffer.alloc(0)),
    ]);
}

function makeRawPng(
    width: number,
    height: number,
    options: {
        bitDepth?: number;
        colorType?: number;
        interlaceMethod?: number;
        includeIdat?: boolean;
        idatPayload?: Buffer;
        trnsPayload?: Buffer;
        corruptCrc?: boolean;
    } = {},
): Buffer {
    const bitDepth = options.bitDepth ?? 8;
    const colorType = options.colorType ?? 2;
    const interlaceMethod = options.interlaceMethod ?? 0;
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0);
    ihdr.writeUInt32BE(height, 4);
    ihdr[8] = bitDepth;
    ihdr[9] = colorType;
    ihdr[12] = interlaceMethod;

    const chunks: Buffer[] = [pngChunk('IHDR', ihdr)];
    if (options.trnsPayload) {
        chunks.push(pngChunk('tRNS', options.trnsPayload));
    }
    if (options.includeIdat !== false) {
        if (options.idatPayload) {
            chunks.push(pngChunk('IDAT', options.idatPayload));
        } else {
            const channels = colorType === 6 ? 4 : colorType === 4 ? 2 : colorType === 2 ? 3 : 1;
            const stride = Math.ceil((width * channels * bitDepth) / 8);
            const raw = Buffer.alloc((stride + 1) * height);
            chunks.push(pngChunk('IDAT', deflateSync(raw)));
        }
    }
    chunks.push(pngChunk('IEND', Buffer.alloc(0)));

    if (options.corruptCrc) {
        const ihdrChunk = chunks[0];
        ihdrChunk[ihdrChunk.length - 1] ^= 0xff;
    }
    return Buffer.concat([PNG_SIGNATURE, ...chunks]);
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
    writeFile(rootDir, 'assets/notification-icon.png', makeWhiteSilhouettePng(96, 96));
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
                        privacyManifests: {
                            NSPrivacyTracking: false,
                            NSPrivacyTrackingDomains: [],
                            NSPrivacyCollectedDataTypes: [],
                            NSPrivacyAccessedAPITypes: [
                                {
                                    NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
                                    NSPrivacyAccessedAPITypeReasons: ['CA92.1'],
                                },
                                {
                                    NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
                                    NSPrivacyAccessedAPITypeReasons: ['C617.1'],
                                },
                                {
                                    NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace',
                                    NSPrivacyAccessedAPITypeReasons: ['E174.1'],
                                },
                                {
                                    NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime',
                                    NSPrivacyAccessedAPITypeReasons: ['35F9.1'],
                                },
                            ],
                        },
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
            expect(report.checks.privacy.passed).toBe(true);
            expect(report.checks.privacy.privacyTrackingDisabled).toBe(true);
            expect(report.checks.privacy.forbiddenAndroidPermissions).toEqual([]);
            expect(report.checks.maestro.passed).toBe(true);
            expect(report.checks.maestro.flowCount).toBeGreaterThanOrEqual(9);

            const formatted = FormatPreflightReport(report);
            expect(formatted).toContain('[PASS] Assets');
            expect(formatted).toContain('[PASS] Identifiers');
            expect(formatted).toContain('[PASS] Universal/App Link Domains (production)');
            expect(formatted).toContain('[PASS] Privacy Manifest & Permissions');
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

        it('rejects missing IDAT, corrupt IDAT, bad CRC, tRNS on icon.png, opaque notification icon, and uninspectable notification pixels', () => {
            seedValidStoreFixture(tempRoot);
            const appJson = JSON.parse(fs.readFileSync(path.join(tempRoot, 'app.json'), 'utf8'));

            // Missing IDAT chunk
            writeFile(tempRoot, 'assets/icon.png', makeRawPng(1024, 1024, { includeIdat: false }));
            let result = ValidateStoreAssets(tempRoot, appJson);
            expect(result.passed).toBe(false);
            expect(result.errors.join('\n')).toContain('missing required IDAT chunk');

            // Corrupt IDAT payload on adaptive-icon.png
            seedValidStoreFixture(tempRoot);
            writeFile(
                tempRoot,
                'assets/adaptive-icon.png',
                makeRawPng(1024, 1024, { colorType: 6, idatPayload: Buffer.from('garbage') }),
            );
            result = ValidateStoreAssets(tempRoot, appJson);
            expect(result.passed).toBe(false);
            expect(result.errors.join('\n')).toContain('Failed to decompress PNG IDAT data');

            // Invalid CRC on splash-icon.png
            seedValidStoreFixture(tempRoot);
            writeFile(
                tempRoot,
                'assets/splash-icon.png',
                makeRawPng(1024, 1024, { colorType: 6, corruptCrc: true }),
            );
            result = ValidateStoreAssets(tempRoot, appJson);
            expect(result.passed).toBe(false);
            expect(result.errors.join('\n')).toContain('Invalid CRC for PNG chunk');

            // tRNS transparency chunk on RGB icon.png must fail requireNoAlpha
            seedValidStoreFixture(tempRoot);
            writeFile(
                tempRoot,
                'assets/icon.png',
                makeRawPng(1024, 1024, { colorType: 2, trnsPayload: Buffer.from([0, 0, 0, 0, 0, 0]) }),
            );
            result = ValidateStoreAssets(tempRoot, appJson);
            expect(result.passed).toBe(false);
            expect(result.errors.join('\n')).toContain('tRNS transparency chunk');

            // Fully opaque white 96x96 notification icon must fail transparent-background requirement
            seedValidStoreFixture(tempRoot);
            writeFile(tempRoot, 'assets/notification-icon.png', makeSolidPng(96, 96, 6, [255, 255, 255, 255]));
            result = ValidateStoreAssets(tempRoot, appJson);
            expect(result.passed).toBe(false);
            expect(result.errors.join('\n')).toContain('monochrome white silhouette on a transparent background');

            // Unsupported bit depth (16-bit) on notification icon must fail pixel inspection explicitly
            seedValidStoreFixture(tempRoot);
            writeFile(
                tempRoot,
                'assets/notification-icon.png',
                makeRawPng(96, 96, { bitDepth: 16, colorType: 6 }),
            );
            result = ValidateStoreAssets(tempRoot, appJson);
            expect(result.passed).toBe(false);
            expect(result.errors.join('\n')).toContain('Cannot inspect PNG pixels');

            // Interlaced notification icon with valid Adam7-sized IDAT must fail pixel inspection explicitly
            seedValidStoreFixture(tempRoot);
            const adam7Passes: ReadonlyArray<readonly [number, number, number, number]> = [
                [0, 0, 8, 8],
                [4, 0, 8, 8],
                [0, 4, 4, 8],
                [2, 0, 4, 4],
                [0, 2, 2, 4],
                [1, 0, 2, 2],
                [0, 1, 1, 2],
            ];
            let adam7Bytes = 0;
            for (const [sx, sy, dx, dy] of adam7Passes) {
                const pw = Math.ceil((96 - sx) / dx);
                const ph = Math.ceil((96 - sy) / dy);
                adam7Bytes += (pw * 4 + 1) * ph;
            }
            writeFile(
                tempRoot,
                'assets/notification-icon.png',
                makeRawPng(96, 96, {
                    bitDepth: 8,
                    colorType: 6,
                    interlaceMethod: 1,
                    idatPayload: deflateSync(Buffer.alloc(adam7Bytes)),
                }),
            );
            result = ValidateStoreAssets(tempRoot, appJson);
            expect(result.passed).toBe(false);
            expect(result.errors.join('\n')).toContain('Cannot inspect PNG pixels');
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
                ].join('\n'),
                'bad.yaml',
                'org.memberjunction.mobile',
            );
            expect(badDetails.passed).toBe(false);
            expect(badDetails.errors.join('\n')).toMatch(/bad\.yaml:\d+: YAML parse error/);

            const badSemantic = ValidateMaestroFlowYaml(
                [
                    'appId: com.wrong.app',
                    '---',
                    '- assertVisible: "ok"',
                    '- bogusUnknownCommand: true',
                    '- openLink: "mjmobile://chat/1"',
                    '- openLink: "https://app.memberjunction.example/home"',
                ].join('\n'),
                'semantic.yaml',
                'org.memberjunction.mobile',
            );
            expect(badSemantic.passed).toBe(false);
            const joined = badSemantic.errors.join('\n');
            expect(joined).toContain('does not match app.json');
            expect(joined).toContain('unknown or invalid Maestro step');
            expect(joined).toContain('deprecated mjmobile:// scheme');
            expect(joined).toContain('placeholder domain');

            // Inconsistent mapping indentation
            const badIndent = ValidateMaestroFlowYaml(
                ['appId: org.memberjunction.mobile', '---', '- tapOn:', '      id: foo', '   bad: x'].join('\n'),
                'indent.yaml',
                'org.memberjunction.mobile',
            );
            expect(badIndent.passed).toBe(false);
            expect(badIndent.errors.join('\n')).toMatch(/indent\.yaml:\d+: YAML parse error/);

            // Unclosed flow map
            const badFlowMap = ValidateMaestroFlowYaml(
                ['appId: org.memberjunction.mobile', '---', '- tapOn: {id: foo'].join('\n'),
                'flowmap.yaml',
                'org.memberjunction.mobile',
            );
            expect(badFlowMap.passed).toBe(false);
            expect(badFlowMap.errors.join('\n')).toMatch(/flowmap\.yaml:\d+: YAML parse error/);

            // Nested unknown command and .example openLink inside runFlow / repeat / retry
            const badNested = ValidateMaestroFlowYaml(
                [
                    'appId: org.memberjunction.mobile',
                    '---',
                    '- runFlow:',
                    '    when:',
                    '      visible: "Open"',
                    '    commands:',
                    '      - bogusNestedCommand',
                    '      - openLink: "https://app.memberjunction.example/nested"',
                    '- repeat:',
                    '    times: 2',
                    '    commands:',
                    '      - openLink:',
                    '          link: mjmobile://repeat',
                    '- retry:',
                    '    maxRetries: 1',
                    '    commands:',
                    '      - anotherUnknownCmd: 123',
                ].join('\n'),
                'nested.yaml',
                'org.memberjunction.mobile',
            );
            expect(badNested.passed).toBe(false);
            const nestedJoined = badNested.errors.join('\n');
            expect(nestedJoined).toContain('bogusNestedCommand');
            expect(nestedJoined).toContain('placeholder domain');
            expect(nestedJoined).toContain('deprecated mjmobile:// scheme');
            expect(nestedJoined).toContain('anotherUnknownCmd');

            // Map form of openLink bypass check
            const badOpenLinkMap = ValidateMaestroFlowYaml(
                [
                    'appId: org.memberjunction.mobile',
                    '---',
                    '- openLink:',
                    '    link: mjmobile://chat',
                ].join('\n'),
                'openlink-map.yaml',
                'org.memberjunction.mobile',
            );
            expect(badOpenLinkMap.passed).toBe(false);
            expect(badOpenLinkMap.errors.join('\n')).toContain('deprecated mjmobile:// scheme');

            // Valid apostrophe in plain scalar and valid assertWithAI command must PASS
            const validEdge = ValidateMaestroFlowYaml(
                [
                    'appId: org.memberjunction.mobile',
                    '---',
                    "- assertVisible: Don't stop",
                    '- assertWithAI:',
                ].join('\n'),
                'valid-edge.yaml',
                'org.memberjunction.mobile',
            );
            expect(validEdge.passed).toBe(true);
            expect(validEdge.errors).toEqual([]);
        });
    });

    describe('ValidatePrivacyAndPermissions', () => {
        it('rejects READ_MEDIA_IMAGES and missing or incomplete ios.privacyManifests', () => {
            const missingAll = ValidatePrivacyAndPermissions({
                expo: {
                    ios: {},
                    android: {
                        permissions: ['android.permission.CAMERA', 'android.permission.READ_MEDIA_IMAGES'],
                    },
                },
            });
            expect(missingAll.passed).toBe(false);
            expect(missingAll.forbiddenAndroidPermissions).toEqual(['android.permission.READ_MEDIA_IMAGES']);
            expect(missingAll.errors.join('\n')).toContain('READ_MEDIA_IMAGES');
            expect(missingAll.errors.join('\n')).toContain('ios.privacyManifests');

            const trackingEnabled = ValidatePrivacyAndPermissions({
                expo: {
                    ios: {
                        privacyManifests: {
                            NSPrivacyTracking: true,
                            NSPrivacyAccessedAPITypes: [
                                {
                                    NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
                                    NSPrivacyAccessedAPITypeReasons: ['CA92.1'],
                                },
                            ],
                        },
                    },
                    android: { permissions: ['android.permission.CAMERA'] },
                },
            });
            expect(trackingEnabled.passed).toBe(false);
            expect(trackingEnabled.errors.join('\n')).toContain('NSPrivacyTracking must be explicitly set to false');
            expect(trackingEnabled.errors.join('\n')).toContain('NSPrivacyAccessedAPICategoryFileTimestamp');
        });
    });
});
