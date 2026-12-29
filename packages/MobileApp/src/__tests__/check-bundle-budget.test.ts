import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    DEFAULT_FAIL_BYTES,
    DEFAULT_WARN_BYTES,
    EvaluateBundleBudget,
    EvaluateBundleStatus,
    ExtractModulesFromSourceMap,
    ExtractModulesFromStats,
    ExtractPackageGroup,
    FormatBundleBudgetText,
    NormalizeModuleName,
    ParseBundleBudgetArgs,
    RunBundleBudgetCli,
} from '../../scripts/check-bundle-budget.mjs';

function writeHbc(rootDir: string, platform: 'ios' | 'android', bytes: number, fileName = 'entry-test.hbc'): string {
    const fullPath = path.join(rootDir, 'dist', '_expo', 'static', 'js', platform, fileName);
    fs.mkdirSync(path.dirname(fullPath), { recursive: true });
    fs.writeFileSync(fullPath, Buffer.alloc(bytes));
    return fullPath;
}

describe('check-bundle-budget', () => {
    let tempRoot: string;

    beforeEach(() => {
        tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-bundle-budget-'));
    });

    afterEach(() => {
        fs.rmSync(tempRoot, { recursive: true, force: true });
    });

    describe('EvaluateBundleStatus', () => {
        it('uses ADR-3 default caps (warn > 12 MB, fail > 15 MB) with strict > boundaries', () => {
            expect(DEFAULT_WARN_BYTES).toBe(12_000_000);
            expect(DEFAULT_FAIL_BYTES).toBe(15_000_000);

            expect(EvaluateBundleStatus(12_000_000)).toBe('pass');
            expect(EvaluateBundleStatus(12_000_001)).toBe('warn');
            expect(EvaluateBundleStatus(15_000_000)).toBe('warn');
            expect(EvaluateBundleStatus(15_000_001)).toBe('fail');
        });
    });

    describe('NormalizeModuleName & ExtractPackageGroup', () => {
        it('normalizes pnpm node_modules and monorepo package paths cleanly', () => {
            const pnpmPath = '/repo/node_modules/.pnpm/react-native@0.81.5/node_modules/react-native/index.js';
            expect(NormalizeModuleName(pnpmPath)).toBe('node_modules/react-native/index.js');
            expect(ExtractPackageGroup('node_modules/react-native/index.js')).toBe('react-native');

            const scopedPath = '/repo/node_modules/.pnpm/@memberjunction+core@6.3.0/node_modules/@memberjunction/core/dist/index.js';
            expect(NormalizeModuleName(scopedPath)).toBe('node_modules/@memberjunction/core/dist/index.js');
            expect(ExtractPackageGroup('node_modules/@memberjunction/core/dist/index.js')).toBe('@memberjunction/core');

            const repoPkgPath = '/Users/dev/MJ/packages/MJCoreEntities/dist/generated/entities/__mj.js';
            expect(NormalizeModuleName(repoPkgPath)).toBe('packages/MJCoreEntities/dist/generated/entities/__mj.js');
            expect(ExtractPackageGroup('packages/MJCoreEntities/dist/generated/entities/__mj.js')).toBe('packages/MJCoreEntities');
            expect(ExtractPackageGroup('packages/AI/CorePlus/dist/index.js')).toBe('packages/AI/CorePlus');
        });
    });

    describe('module attribution extractors', () => {
        it('ranks top contributing modules and package groups from a source map', () => {
            const result = ExtractModulesFromSourceMap(
                {
                    sources: [
                        '/repo/packages/MJCoreEntities/dist/a.js',
                        '/repo/node_modules/.pnpm/react@19.1.0/node_modules/react/index.js',
                        '/repo/packages/MJCoreEntities/dist/b.js',
                    ],
                    sourcesContent: ['x'.repeat(3000), 'y'.repeat(1500), 'z'.repeat(2000)],
                },
                2,
            );

            expect(result.totalAttributedBytes).toBe(6500);
            expect(result.topModules).toHaveLength(2);
            expect(result.topModules[0].name).toBe('packages/MJCoreEntities/dist/a.js');
            expect(result.topModules[0].bytes).toBe(3000);
            expect(result.topPackages[0].name).toBe('packages/MJCoreEntities');
            expect(result.topPackages[0].bytes).toBe(5000);
        });

        it('ranks top contributing modules from a JSON stats report', () => {
            const result = ExtractModulesFromStats(
                {
                    modules: [
                        { name: 'node_modules/graphql/index.js', size: 4200 },
                        { name: 'node_modules/uuid/index.js', size: 800 },
                    ],
                },
                5,
            );

            expect(result.totalAttributedBytes).toBe(5000);
            expect(result.topModules[0].name).toBe('node_modules/graphql/index.js');
            expect(result.topModules[0].sharePercent).toBe(84);
        });
    });

    describe('EvaluateBundleBudget & CLI', () => {
        it('skips non-blockingly when dist/ is absent unless --require-bundle is set', () => {
            const optional = EvaluateBundleBudget(tempRoot);
            expect(optional.ok).toBe(true);
            expect(optional.status).toBe('not-exported');

            const required = EvaluateBundleBudget(tempRoot, { requireBundle: true });
            expect(required.ok).toBe(false);
            expect(required.status).toBe('missing');
            expect(required.errors[0]).toMatch(/No exported Hermes \.hbc bundles/);
        });

        it('computes deltas against baseline and includes top source-map modules in text output', () => {
            const iosPath = writeHbc(tempRoot, 'ios', 250);
            writeHbc(tempRoot, 'android', 180);
            fs.writeFileSync(
                `${iosPath}.map`,
                JSON.stringify({
                    sources: ['/repo/packages/MJCoreEntities/dist/generated/entities/__mj.js'],
                    sourcesContent: ['a'.repeat(4096)],
                }),
            );

            const baselinePath = path.join(tempRoot, 'baseline.json');
            fs.writeFileSync(
                baselinePath,
                JSON.stringify({
                    platforms: [
                        { platform: 'ios', bytes: 200 },
                        { platform: 'android', bytes: 200 },
                    ],
                }),
            );

            const report = EvaluateBundleBudget(tempRoot, {
                warnBytes: 200,
                failBytes: 300,
                baselinePath,
                requireBundle: true,
            });

            expect(report.ok).toBe(true);
            expect(report.status).toBe('warn');
            expect(report.warnings).toHaveLength(1);

            const ios = report.platforms.find((p: { platform: string }) => p.platform === 'ios');
            const android = report.platforms.find((p: { platform: string }) => p.platform === 'android');
            expect(ios?.deltaBytes).toBe(50);
            expect(ios?.deltaPercent).toBe(25);
            expect(ios?.attribution.source).toBe('sourcemap');
            expect(ios?.attribution.metric).toBe('original-source-bytes');
            expect(ios?.attribution.topModules[0].name).toBe('packages/MJCoreEntities/dist/generated/entities/__mj.js');
            expect(android?.deltaBytes).toBe(-20);

            const text = FormatBundleBudgetText(report);
            expect(text).toContain('[WARN] ios:');
            expect(text).toContain('Top packages (by original source size, 4.1 KB total; not Hermes bytecode bytes):');
            expect(text).toContain('Top modules (by original source size, 4.1 KB total; not Hermes bytecode bytes):');
            expect(text).toContain('packages/MJCoreEntities/dist/generated/entities/__mj.js');
        });

        it('labels MB-scale source-map totals clearly as original source bytes and stats reports separately', () => {
            writeHbc(tempRoot, 'ios', 7_180_000);
            const androidPath = writeHbc(tempRoot, 'android', 7_180_000);
            const statsPath = path.join(tempRoot, 'stats.json');
            fs.writeFileSync(
                statsPath,
                JSON.stringify({
                    modules: [
                        { name: 'node_modules/graphql/index.js', size: 4200 },
                        { name: 'node_modules/uuid/index.js', size: 800 },
                    ],
                }),
            );

            const statsReport = EvaluateBundleBudget(tempRoot, { statsPath, requireBundle: true });
            const statsText = FormatBundleBudgetText(statsReport);
            expect(statsReport.platforms[0].attribution.metric).toBe('stats-bytes');
            expect(statsText).toContain('Top packages (source=stats, 5.0 KB total):');
            expect(statsText).toContain('Top modules (source=stats, 5.0 KB total):');

            const largeMapReport = {
                ok: true,
                status: 'pass',
                bundleDir: path.join(tempRoot, 'dist'),
                warnBytes: DEFAULT_WARN_BYTES,
                failBytes: DEFAULT_FAIL_BYTES,
                requireBundle: true,
                platforms: [
                    {
                        platform: 'android',
                        status: 'pass',
                        file: path.relative(path.join(tempRoot, 'dist'), androidPath),
                        bytes: 7_180_000,
                        megabytes: 7.18,
                        deltaBytes: null,
                        deltaPercent: null,
                        attribution: {
                            source: 'sourcemap',
                            metric: 'original-source-bytes',
                            totalAttributedBytes: 20_800_000,
                            topPackages: [{ name: 'packages/MJCoreEntities', bytes: 4_683_100, kilobytes: 4683.1, sharePercent: 22.5 }],
                            topModules: [
                                {
                                    name: 'packages/MJCoreEntities/dist/generated/entities/__mj.js',
                                    bytes: 4_683_100,
                                    kilobytes: 4683.1,
                                    sharePercent: 22.5,
                                },
                            ],
                        },
                    },
                ],
                warnings: [],
                errors: [],
            };
            const largeMapText = FormatBundleBudgetText(largeMapReport);
            expect(largeMapText).toContain(
                'Top packages (by original source size, 20.8 MB total; not Hermes bytecode bytes):',
            );
            expect(largeMapText).toContain(
                'Top modules (by original source size, 20.8 MB total; not Hermes bytecode bytes):',
            );
        });

        it('fails with exit code 1 when any platform exceeds failBytes', () => {
            writeHbc(tempRoot, 'ios', 100);
            writeHbc(tempRoot, 'android', 301);

            const out: string[] = [];
            const err: string[] = [];
            const code = RunBundleBudgetCli(
                [`--root=${tempRoot}`, '--warn-bytes=200', '--fail-bytes=300', '--json'],
                {
                    stdout: (msg: string) => out.push(msg),
                    stderr: (msg: string) => err.push(msg),
                },
            );

            expect(code).toBe(1);
            expect(err).toEqual([]);
            const parsed = JSON.parse(out[0]) as { ok: boolean; status: string; errors: string[] };
            expect(parsed.ok).toBe(false);
            expect(parsed.status).toBe('fail');
            expect(parsed.errors[0]).toMatch(/android Hermes bundle/);
        });

        it('validates CLI flags cleanly', () => {
            const parsed = ParseBundleBudgetArgs(['--top=10', '--require-bundle', '--json']);
            expect(parsed.topN).toBe(10);
            expect(parsed.requireBundle).toBe(true);
            expect(parsed.json).toBe(true);
            expect(() => ParseBundleBudgetArgs(['--bogus'])).toThrow(/Unknown CLI argument/);
            expect(() => ParseBundleBudgetArgs(['--top=0'])).toThrow(/Invalid --top value/);
        });
    });
});
