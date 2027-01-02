import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import {
    CollectEffectiveExports,
    CollectFilesByExt,
    CollectTopLevelImportUsages,
    CollectTransitiveMJPackages,
    MOBILE_APP_ROOT,
    ParseNamedImports,
    REPO_ROOT,
    ResolvePackageDir,
    ScanFileForStubCrashes,
    type BundleDietModule,
    type ExportSummary,
} from './metro-stub-analyzer';

const require = createRequire(import.meta.url);
const bundleDiet = require('../config/metro-bundle-diet.cjs') as BundleDietModule;

describe('metro-stub-analyzer unit guards', () => {
    it('does not report a named re-export as live when its target module is stubbed to {}', () => {
        const dir = mkdtempSync(join(tmpdir(), 'stub-repro-'));
        try {
            const barrel = join(dir, 'index.js');
            // @memberjunction/actions-base is stubbed to EMPTY_MODULE_STUB ({}) by ResolveMobileBundleDietStub
            writeFileSync(barrel, `export { LoadRemovedDriver } from '@memberjunction/actions-base';\n`);
            const summary = CollectEffectiveExports(barrel);
            expect(summary.Direct.has('LoadRemovedDriver')).toBe(false);
            expect(summary.StubExports.size).toBeGreaterThan(0);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('detects aliased imports, calls with arguments, new expressions, and extends against stubbed named re-exports', () => {
        const dir = mkdtempSync(join(tmpdir(), 'stub-usage-repro-'));
        try {
            const barrel = join(dir, 'barrel.js');
            writeFileSync(
                barrel,
                [
                    `export { LoadRemovedDriver, RemovedBaseClass, RemovedFactory } from '@memberjunction/actions-base';`,
                    `export { LoadRemovedDriver as AliasedLoader } from '@memberjunction/actions-base';`,
                ].join('\n') + '\n',
            );

            const consumer = join(dir, 'consumer.ts');
            writeFileSync(
                consumer,
                [
                    `import { AliasedLoader as runLoader, RemovedBaseClass as BaseStub, RemovedFactory } from './barrel.js';`,
                    `runLoader({ eager: true });`,
                    `const inst = new RemovedFactory('arg');`,
                    `class Derived extends BaseStub {}`,
                    `export { inst, Derived };`,
                ].join('\n') + '\n',
            );

            const parsed = ParseNamedImports(readFileSync(consumer, 'utf8'), consumer);
            expect(parsed).toEqual([
                {
                    Specifier: './barrel.js',
                    Bindings: [
                        { Exported: 'AliasedLoader', Local: 'runLoader' },
                        { Exported: 'RemovedBaseClass', Local: 'BaseStub' },
                        { Exported: 'RemovedFactory', Local: 'RemovedFactory' },
                    ],
                },
            ]);

            const usages = CollectTopLevelImportUsages(readFileSync(consumer, 'utf8'), consumer);
            expect(usages).toEqual(
                expect.arrayContaining([
                    { Local: 'runLoader', Kind: 'call' },
                    { Local: 'RemovedFactory', Kind: 'new' },
                    { Local: 'BaseStub', Kind: 'extends' },
                ]),
            );

            const crashes = ScanFileForStubCrashes(consumer);
            expect(crashes).toHaveLength(3);
            expect(crashes.join('\n')).toContain('AliasedLoader (aliased as runLoader) [call]');
            expect(crashes.join('\n')).toContain('RemovedFactory [new]');
            expect(crashes.join('\n')).toContain('RemovedBaseClass (aliased as BaseStub) [extends]');
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });

    it('ignores deferred calls inside function and method bodies', () => {
        const src = [
            `import { LazyHelper } from '@memberjunction/actions-base';`,
            `export function runLater() { return LazyHelper('deferred'); }`,
            `export class Service { execute() { return new LazyHelper(); } }`,
        ].join('\n');
        expect(CollectTopLevelImportUsages(src)).toEqual([]);
    });
});

describe('Metro stub & barrel top-level import safety guard', () => {
    it('guarantees every top-level call, new, or extends imported through @memberjunction/* barrels resolves to a live export or callable stub', () => {
        const packages = CollectTransitiveMJPackages();
        expect(packages.length).toBeGreaterThan(10);

        const exportCache = new Map<string, ExportSummary>();
        const crashes: string[] = [];

        // Scan MobileApp runtime source (app/ and src/)
        const mobileFiles = [
            ...CollectFilesByExt(join(MOBILE_APP_ROOT, 'app'), new Set(['.ts', '.tsx']), true),
            ...CollectFilesByExt(join(MOBILE_APP_ROOT, 'src'), new Set(['.ts', '.tsx']), true),
        ];
        for (const f of mobileFiles) {
            crashes.push(...ScanFileForStubCrashes(f, exportCache));
        }

        // Scan every non-stubbed compiled JS file across all transitive @memberjunction/* deps
        for (const pkg of packages) {
            const distFiles = CollectFilesByExt(join(pkg.Dir, 'dist'), new Set(['.js']), false);
            for (const f of distFiles) {
                if (bundleDiet.ResolveMobileBundleDietStub(`./${basename(f)}`, f) !== null) continue;
                crashes.push(...ScanFileForStubCrashes(f, exportCache));
            }
        }

        expect(crashes).toEqual([]);
    });

    it('ensures @memberjunction/mj-livekit-core and @memberjunction/livekit-room-core barrels expose every LiveKit symbol MobileApp calls', () => {
        const mjLiveKitDir = ResolvePackageDir(MOBILE_APP_ROOT, '@memberjunction/mj-livekit-core');
        expect(mjLiveKitDir).not.toBeNull();
        if (mjLiveKitDir) {
            const barrelPath = join(mjLiveKitDir, 'dist', 'index.js');
            expect(existsSync(barrelPath)).toBe(true);
            const summary = CollectEffectiveExports(barrelPath);
            for (const sym of ['MJLiveKitSessionBinding', 'IsAgentParticipantIdentity', 'MergeAgentsInRoom']) {
                expect(summary.Direct.has(sym), `Missing ${sym} in @memberjunction/mj-livekit-core exports`).toBe(true);
            }
        }

        const roomCoreDir = ResolvePackageDir(MOBILE_APP_ROOT, '@memberjunction/livekit-room-core');
        expect(roomCoreDir).not.toBeNull();
        if (roomCoreDir) {
            const barrelPath = join(roomCoreDir, 'dist', 'index.js');
            expect(existsSync(barrelPath)).toBe(true);
            const summary = CollectEffectiveExports(barrelPath);
            for (const sym of ['LiveKitRoomController', 'ReadAgentStateAttribute']) {
                expect(summary.Direct.has(sym), `Missing ${sym} in @memberjunction/livekit-room-core exports`).toBe(true);
            }
        }

        const viewingCoreDir = ResolvePackageDir(MOBILE_APP_ROOT, '@memberjunction/viewing-core');
        expect(viewingCoreDir).not.toBeNull();
        if (viewingCoreDir) {
            const barrelPath = join(viewingCoreDir, 'dist', 'index.js');
            expect(existsSync(barrelPath)).toBe(true);
            const summary = CollectEffectiveExports(barrelPath);
            for (const sym of [
                'BuildDateBucketSqlPredicate',
                'ChartSeriesEngine',
                'FieldFormatterCore',
                'FindViewTypeConfigEntry',
                'NormalizeBuiltInViewTypeName',
                'ResolveViewTypeRequiredFields',
                'ViewerQueryPlanner',
            ]) {
                expect(summary.Direct.has(sym), `Missing ${sym} in @memberjunction/viewing-core exports`).toBe(true);
            }
        }

        const displayCoreDir = viewingCoreDir
            ? ResolvePackageDir(viewingCoreDir, '@memberjunction/display-core')
            : null;
        expect(displayCoreDir).not.toBeNull();
        if (displayCoreDir) {
            const barrelPath = join(displayCoreDir, 'dist', 'index.js');
            expect(existsSync(barrelPath)).toBe(true);
            const summary = CollectEffectiveExports(barrelPath);
            for (const sym of [
                'ChartSeriesEngine',
                'CollectDisplayConfigRequiredFields',
                'FieldFormatterEngine',
                'NormalizeBuiltInViewTypeName',
                'ValidateTypedDisplayConfig',
            ]) {
                expect(summary.Direct.has(sym), `Missing ${sym} in @memberjunction/display-core exports`).toBe(true);
            }
        }
    });

    it('enforces brand-neutral app.json identifiers, memberjunction:// scheme across docs and Maestro flows, and current UI copy', () => {
        const appJson = JSON.parse(readFileSync(join(MOBILE_APP_ROOT, 'app.json'), 'utf8')) as {
            expo: {
                scheme: string;
                ios: { bundleIdentifier: string };
                android: { package: string };
            };
        };
        expect(appJson.expo.scheme).toBe('memberjunction');
        expect(appJson.expo.ios.bundleIdentifier).toBe('org.memberjunction.mobile');
        expect(appJson.expo.android.package).toBe('org.memberjunction.mobile');

        const maestroDir = join(MOBILE_APP_ROOT, '.maestro');
        const flowFiles = readdirSync(maestroDir)
            .filter((name) => name.endsWith('.yaml') || name.endsWith('.yml'))
            .sort();

        expect(flowFiles.length).toBeGreaterThanOrEqual(9);

        const staleSchemePattern = /mjmobile:\/\//i;
        const staleUiCopyPatterns: ReadonlyArray<{ Label: string; Pattern: RegExp }> = [
            { Label: 'stale prismjs heading', Pattern: /Code highlighting \(prismjs\)/ },
            { Label: 'stale desktop-dashboard banner', Pattern: /Dashboards built for desktop may not render here/ },
        ];

        for (const fileName of flowFiles) {
            const content = readFileSync(join(maestroDir, fileName), 'utf8');
            expect(content, `${fileName} must target org.memberjunction.mobile`).toContain(
                'appId: org.memberjunction.mobile',
            );
            expect(content, `${fileName} must include Maestro YAML separator`).toContain('\n---\n');
            expect(content, `${fileName} must not use stale mjmobile:// scheme`).not.toMatch(staleSchemePattern);
            for (const linkMatch of content.matchAll(/openLink:\s*["']([^"']+)["']/g)) {
                expect(linkMatch[1], `${fileName} deep link must use memberjunction:// scheme`).toMatch(/^memberjunction:\/\//);
            }
            for (const check of staleUiCopyPatterns) {
                expect(content, `${fileName} matched ${check.Label}`).not.toMatch(check.Pattern);
            }
        }

        // Verify docs and config files under packages/MobileApp (excluding immutable CHANGELOG.md)
        // never drift back to the deprecated mjmobile:// callback/deep-link scheme.
        const docTargets = [
            '.env.example',
            'README.md',
            'WORKING_MEMORY.md',
            'mobile-app-next-steps.md',
            'docs/ARCHITECTURE.md',
            'docs/CONTRIBUTING.md',
            'docs/SCREENS.md',
        ];
        for (const relPath of docTargets) {
            const content = readFileSync(join(MOBILE_APP_ROOT, relPath), 'utf8');
            expect(content, `${relPath} must use memberjunction:// instead of mjmobile://`).not.toMatch(staleSchemePattern);
        }
    });

    it('resolves babel-preset-expo to an existing file in babel.config.js for strict pnpm native builds', () => {
        const babelConfigFn = require('../../babel.config.js') as (api: { cache: (flag: boolean) => void }) => {
            presets: string[];
        };
        const config = babelConfigFn({ cache: () => undefined });
        expect(Array.isArray(config.presets)).toBe(true);
        expect(config.presets.length).toBeGreaterThan(0);
        expect(existsSync(config.presets[0]), `Resolved preset path must exist: ${config.presets[0]}`).toBe(true);
    });

    it('hardens .github/workflows/mobile-ci.yml against silent startup crashes, missing label triggers, and secret exposure', () => {
        const workflow = readFileSync(join(REPO_ROOT, '.github/workflows/mobile-ci.yml'), 'utf8');

        // PR label trigger for mobile-ios-sim must be reachable
        expect(workflow).toMatch(/types:\s*\[[^\]]*\blabeled\b[^\]]*\]/);

        // Direct workspace dependencies affected by metro-bundle-diet.cjs must be in PR paths
        for (const requiredPath of [
            'packages/MarkdownCore/**',
            'packages/AI/RealtimeClient/**',
            'packages/React/runtime/**',
            'packages/MJCoreEntities/src/index.ts',
        ]) {
            expect(workflow).toContain(requiredPath);
        }

        // Turbo cache write secrets are required at job-level env by turbo-remote-cache-coverage,
        // so ensure every TURBO_TOKEN reference is strictly gated off on pull_request events.
        const tokenLines = workflow.split('\n').filter((line) => /^\s*TURBO_TOKEN:/.test(line));
        for (const line of tokenLines) {
            expect(line).toMatch(/github\.event_name\s*!=\s*'pull_request'/);
        }

        // Maestro installation must pin version + verify SHA-256 instead of curl | bash
        expect(workflow).not.toMatch(/curl[^\n]*\|\s*bash/);
        expect(workflow).toContain('shasum -a 256 -c -');

        // iOS Simulator smoke must verify app liveness & check for crash reports after launch
        expect(workflow).toContain('launchctl list');
        expect(workflow).toContain('MJMobile*.ips');
    });
});
