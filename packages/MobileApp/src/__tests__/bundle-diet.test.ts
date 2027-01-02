import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { HasNativeInteractiveRuntime, GetInteractiveRuntime } from '@/interactive/runtime-loader';
import { BuildHostPage } from '@/interactive/dom-host/host-page';
import { SerializeNativeMessage, type InitMessage } from '@/interactive/dom-host/bridge-protocol';

interface StubManifestEntry {
    id: string;
    stubFile: string;
    stubPath: string;
    ownerPackage: string;
    category: 'server-only' | 'desktop-only' | 'unsupported-transport' | 'bundle-size-shim';
    matchKind: 'specifier' | 'path' | 'custom';
    specifiers?: readonly string[];
    exactSpecifiers?: readonly string[];
    patterns?: readonly RegExp[];
    predicate?: (normalizedPath: string) => boolean;
    rationale: string;
}

const require = createRequire(import.meta.url);
const bundleDiet = require('../config/metro-bundle-diet.cjs') as {
    STUBS_DIR: string;
    STUB_MANIFEST: readonly StubManifestEntry[];
    FORBIDDEN_SERVER_PACKAGES: readonly string[];
    EMPTY_MODULE_STUB: string;
    CORE_ENTITIES_NOOP_STUB: string;
    GOOGLE_GENAI_STUB: string;
    DATE_FNS_STUB: string;
    LODASH_SHIM_STUB: string;
    DATABASE_PROVIDER_BASE_STUB: string;
    VIEWING_UTILITIES_STUB: string;
    ARTIFACTS_CORE_STUB: string;
    AI_VECTORS_MEMORY_STUB: string;
    LIMITS_DIAGNOSTICS_STUB: string;
    RUNAWAY_GOVERNANCE_STUB: string;
    ACORN_STUB: string;
    REALTIME_DRIVERS_NOOP_STUB: string;
    VIEWING_CORE_UNUSED_STUB: string;
    SQL_SCHEMA_DDL_STUB: string;
    LIVEKIT_EFFECTS_STUB: string;
    REALTIME_MEDIA_STUB: string;
    CanonicalizeRxjsSpecifier: (moduleName: string) => string | null;
    ResolveRxjsEsm5IndexPath: () => string | null;
    ResolveMobileBundleDietStub: (moduleName: string, resolvedFilePath: string | null) => string | null;
};
const lodashShim = require('../config/metro-stubs/lodash-shim.cjs') as {
    isObject: (v: unknown) => boolean;
    isArray: (v: unknown) => boolean;
    isPlainObject: (v: unknown) => boolean;
    omit: <T extends Record<string, unknown>>(obj: T, keys: string | string[]) => Record<string, unknown>;
    groupBy: <T>(items: T[], key: string | ((item: T) => string)) => Record<string, T[]>;
};
const entityTransformer = require('../config/metro-entity-transformer.cjs') as {
    KEPT_MOBILE_ENTITY_CLASSES: Set<string>;
    TrimCoreEntitiesSource: (
        src: string,
        keepSet?: Set<string>,
    ) => { code: string; keptCount: number; trimmedCount: number };
};

function collectRuntimeSourceFiles(dir: string, out: string[] = []): string[] {
    for (const entry of readdirSync(dir)) {
        const full = resolve(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
            if (entry === '__tests__' || entry === 'node_modules' || entry === 'dist') continue;
            collectRuntimeSourceFiles(full, out);
        } else if (/\.(ts|tsx)$/.test(entry) && !entry.endsWith('.d.ts')) {
            out.push(full);
        }
    }
    return out;
}

function collectCompiledJsFiles(dir: string, out: string[] = []): string[] {
    if (!existsSync(dir)) return out;
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
            collectCompiledJsFiles(full, out);
        } else if (entry.endsWith('.js')) {
            out.push(full);
        }
    }
    return out;
}

function resolvePackageDirFrom(fromDir: string, pkgName: string): string | null {
    let cur = fromDir;
    while (true) {
        const candidate = join(cur, 'node_modules', pkgName);
        if (existsSync(candidate)) {
            try {
                return realpathSync(candidate);
            } catch {
                return null;
            }
        }
        const parent = dirname(cur);
        if (parent === cur) break;
        cur = parent;
    }
    return null;
}

function collectTransitiveMemberJunctionPackages(rootPkgDir: string): Array<{ name: string; dir: string }> {
    const visited = new Set<string>();
    const results: Array<{ name: string; dir: string }> = [];

    const visit = (pkgDir: string): void => {
        const pkgJsonPath = join(pkgDir, 'package.json');
        if (!existsSync(pkgJsonPath)) return;
        const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as { dependencies?: Record<string, string> };
        for (const dep of Object.keys(pkg.dependencies ?? {})) {
            if (!dep.startsWith('@memberjunction/') || visited.has(dep)) continue;
            visited.add(dep);
            if (bundleDiet.ResolveMobileBundleDietStub(dep, null)) continue;
            const resolvedDir = resolvePackageDirFrom(pkgDir, dep);
            if (!resolvedDir) continue;
            results.push({ name: dep, dir: resolvedDir });
            visit(resolvedDir);
        }
    };

    visit(rootPkgDir);
    return results;
}

describe('ADR-3 Hermes Bundle Diet', () => {
    it('keeps @babel/standalone and heavy viz/spreadsheet/date/prism libraries out of runtime src/ and app/ imports', () => {
        const forbiddenImports = [
            '@babel/standalone',
            'xlsx',
            'mathjs',
            'd3',
            'prismjs',
            'lodash',
            'moment',
            'luxon',
            'dayjs',
            'chroma-js',
            'simple-statistics',
            'topojson-client',
            'axios',
        ];
        const runtimeFiles = [
            ...collectRuntimeSourceFiles(resolve(__dirname, '..')),
            ...collectRuntimeSourceFiles(resolve(__dirname, '../../app')),
        ];
        for (const filePath of runtimeFiles) {
            const content = readFileSync(filePath, 'utf8');
            for (const pkg of forbiddenImports) {
                const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const importRe = new RegExp(`(?:from\\s+|import\\s*\\(\\s*|import\\s+)['"]${escaped}(?:/[^'"]*)?['"]`);
                expect(content, `${filePath} must not import "${pkg}" into Hermes`).not.toMatch(importRe);
            }
        }
    });

    it('defaults GetInteractiveRuntime to null (WebView DomComponentHost delegation) with zero Babel in Hermes', async () => {
        expect(HasNativeInteractiveRuntime()).toBe(false);
        expect(await GetInteractiveRuntime()).toBeNull();
    });

    it('stubs server/desktop-only modules in metro-bundle-diet.cjs while preserving generated/entities/__mj.js', () => {
        expect(bundleDiet.ResolveMobileBundleDietStub('@google/genai', null)).toBe(bundleDiet.GOOGLE_GENAI_STUB);
        expect(bundleDiet.ResolveMobileBundleDietStub('lodash', null)).toBe(bundleDiet.LODASH_SHIM_STUB);
        expect(bundleDiet.ResolveMobileBundleDietStub('date-fns', null)).toBe(bundleDiet.DATE_FNS_STUB);
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                '../schemas/__mj.js',
                '/repo/packages/MJCoreEntities/dist/generated/schemas/__mj.js',
            ),
        ).toBe(bundleDiet.CORE_ENTITIES_NOOP_STUB);
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './custom/SpreadsheetEngine.js',
                '/repo/packages/MJCoreEntities/dist/custom/SpreadsheetEngine.js',
            ),
        ).toBe(bundleDiet.CORE_ENTITIES_NOOP_STUB);
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './custom/office/OfficeZipUtil.js',
                '/repo/packages/MJCoreEntities/dist/custom/office/OfficeZipUtil.js',
            ),
        ).toBe(bundleDiet.CORE_ENTITIES_NOOP_STUB);
        expect(bundleDiet.ResolveMobileBundleDietStub('@memberjunction/artifacts-core', null)).toBe(
            bundleDiet.ARTIFACTS_CORE_STUB,
        );
        expect(bundleDiet.ResolveMobileBundleDietStub('@memberjunction/artifacts-core/dom', null)).toBe(
            bundleDiet.ARTIFACTS_CORE_STUB,
        );
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './sheets/spreadsheet-engine.js',
                '/repo/packages/UI/artifacts-core/dist/sheets/spreadsheet-engine.js',
            ),
        ).toBe(bundleDiet.EMPTY_MODULE_STUB);
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './databaseProviderBase.js',
                '/repo/packages/MJCore/dist/generic/databaseProviderBase.js',
            ),
        ).toBe(bundleDiet.DATABASE_PROVIDER_BASE_STUB);

        // Generated entity subclasses and core runtime engines MUST NOT be stubbed.
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './entities/__mj.js',
                '/repo/packages/MJCoreEntities/dist/generated/entities/__mj.js',
            ),
        ).toBeNull();
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './engines/UserInfoEngine.js',
                '/repo/packages/MJCoreEntities/dist/engines/UserInfoEngine.js',
            ),
        ).toBeNull();
        // Direct client-side realtime drivers and browser-only LiveKit processors MUST be stubbed
        // in the LiveKit-only Hermes bundle (ADR-2 / ADR-3).
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './drivers/openAILiveClient.js',
                '/repo/packages/AI/RealtimeClient/dist/drivers/openAILiveClient.js',
            ),
        ).toBe(bundleDiet.EMPTY_MODULE_STUB);
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './drivers/openAIRealtimeClient.js',
                '/repo/packages/AI/RealtimeClient/dist/drivers/openAIRealtimeClient.js',
            ),
        ).toBe(bundleDiet.EMPTY_MODULE_STUB);
        expect(bundleDiet.ResolveMobileBundleDietStub('@livekit/krisp-noise-filter', null)).toBe(
            bundleDiet.EMPTY_MODULE_STUB,
        );
        expect(bundleDiet.ResolveMobileBundleDietStub('@livekit/track-processors', null)).toBe(
            bundleDiet.EMPTY_MODULE_STUB,
        );

        // L0 convergence packages (Slice 2B) MUST NOT be stubbed.
        expect(bundleDiet.ResolveMobileBundleDietStub('@memberjunction/theme-engine', null)).toBeNull();
        expect(bundleDiet.ResolveMobileBundleDietStub('@memberjunction/viewing-core', null)).toBeNull();
        expect(bundleDiet.ResolveMobileBundleDietStub('@memberjunction/dashboards-core', null)).toBeNull();
        expect(entityTransformer.KEPT_MOBILE_ENTITY_CLASSES.has('MJUserPushDeviceEntity')).toBe(true);

        // Mobile Data Explorer + Views executes the planner, narrow-field projection (MJ#8653),
        // ChartSeriesEngine, view-config schemas, and formatter closure. Unused desktop barrel
        // targets collapse to an empty ESM module.
        const viewingRoot = '/repo/packages/UI/viewing-core/dist';
        for (const kept of [
            'index.js',
            'filters/filter-pill.adapter.js',
            'projections/chart-series.engine.js',
            'query/view-type-required-fields.util.js',
            'query/viewer-query-planner.js',
            'schema/entity-schema.adapter.js',
            'schema/sql-type-mapping.util.js',
            'types/view-config-schemas.js',
            'utils/field-formatter.core.js',
            'utils/record.util.js',
            'utils/smart-view-defaults.js',
        ]) {
            expect(
                bundleDiet.ResolveMobileBundleDietStub(`./${kept}`, `${viewingRoot}/${kept}`),
                kept,
            ).toBeNull();
        }
        for (const unused of [
            'projections/pivot-aggregator.engine.js',
            'projections/timeline-gantt.engine.js',
            'projections/calendar-placement.js',
            'projections/kanban-grouping.engine.js',
            'editing/grid-edit-session.util.js',
            'workspace/workspace-draft-state.js',
        ]) {
            expect(
                bundleDiet.ResolveMobileBundleDietStub(`./${unused}`, `${viewingRoot}/${unused}`),
                unused,
            ).toBe(bundleDiet.VIEWING_CORE_UNUSED_STUB);
        }
        const displayRoot = '/repo/packages/UI/display-core/dist';
        for (const keptDisplay of [
            'index.js',
            'engines/chart-series.engine.js',
            'engines/master-detail.engine.js',
            'events/index.js',
            'types/dataset-schema.js',
            'types/display-config.js',
            'types/view-type-config-schemas.js',
            'utils/date-utils.js',
            'utils/field-formatter.engine.js',
            'utils/field-name-tokens.util.js',
            'utils/id-compare.util.js',
            'utils/smart-display-defaults.js',
        ]) {
            expect(
                bundleDiet.ResolveMobileBundleDietStub(`./${keptDisplay}`, `${displayRoot}/${keptDisplay}`),
                keptDisplay,
            ).toBeNull();
        }
        for (const unusedDisplay of [
            'engines/gantt-cpm.engine.js',
            'engines/kanban-grouping.engine.js',
            'engines/hierarchy-layout.engine.js',
            'engines/graph-layout.engine.js',
            'engines/diagram-hierarchy.js',
            'engines/pivot-aggregator.engine.js',
            'dom/keyboard-map.js',
        ]) {
            expect(
                bundleDiet.ResolveMobileBundleDietStub(`./${unusedDisplay}`, `${displayRoot}/${unusedDisplay}`),
                unusedDisplay,
            ).toBe(bundleDiet.VIEWING_CORE_UNUSED_STUB);
        }
        expect(readFileSync(bundleDiet.VIEWING_CORE_UNUSED_STUB, 'utf8')).toContain('export {}');
    });

    it('canonicalizes rxjs onto one esm5 entry so operators do not pull a second cjs graph', () => {
        expect(bundleDiet.CanonicalizeRxjsSpecifier('rxjs')).toBe('rxjs/dist/esm5/index.js');
        expect(bundleDiet.CanonicalizeRxjsSpecifier('rxjs/operators')).toBe('rxjs/dist/esm5/index.js');
        expect(bundleDiet.CanonicalizeRxjsSpecifier('rxjs/dist/cjs/index.js')).toBeNull();
        expect(bundleDiet.CanonicalizeRxjsSpecifier('rxjs/dist/esm5/index.js')).toBeNull();
        expect(bundleDiet.CanonicalizeRxjsSpecifier('rxjs/dist/cjs/operators/index.js')).toBeNull();
        expect(bundleDiet.CanonicalizeRxjsSpecifier('lodash')).toBeNull();

        const coreDir = resolvePackageDirFrom(resolve(__dirname, '../..'), '@memberjunction/core');
        expect(coreDir).not.toBeNull();
        const rxjsDir = coreDir ? resolvePackageDirFrom(coreDir, 'rxjs') : null;
        expect(rxjsDir).not.toBeNull();
        const esm5Index = readFileSync(join(rxjsDir ?? '', 'dist/esm5/index.js'), 'utf8');
        for (const symbol of ['buffer', 'debounceTime', 'filter', 'map', 'BehaviorSubject', 'Observable']) {
            expect(esm5Index, symbol).toMatch(new RegExp(`export \\{ ${symbol} \\}`));
        }

        const resolved = bundleDiet.ResolveRxjsEsm5IndexPath();
        expect(resolved).toBeTruthy();
        expect(existsSync(resolved ?? '')).toBe(true);
        expect(readFileSync(resolved ?? '', 'utf8')).toContain('export { buffer }');
    });

    it('lodash-shim implements every utility @memberjunction/global relies on', () => {
        expect(lodashShim.isObject({})).toBe(true);
        expect(lodashShim.isObject(null)).toBe(false);
        expect(lodashShim.isArray([1, 2])).toBe(true);
        expect(lodashShim.isPlainObject({ a: 1 })).toBe(true);
        expect(lodashShim.isPlainObject(new Date())).toBe(false);
        expect(lodashShim.omit({ a: 1, b: 2, c: 3 }, ['b'])).toEqual({ a: 1, c: 3 });
        expect(
            lodashShim.groupBy(
                [
                    { type: 'add', id: 1 },
                    { type: 'remove', id: 2 },
                    { type: 'add', id: 3 },
                ],
                'type',
            ),
        ).toEqual({
            add: [
                { type: 'add', id: 1 },
                { type: 'add', id: 3 },
            ],
            remove: [{ type: 'remove', id: 2 }],
        });
    });

    it('TrimCoreEntitiesSource preserves kept mobile entities verbatim and collapses unused boilerplate', () => {
        const sample = [
            "export * from '../schemas/__mj.js';",
            "let MJConversationEntity = class MJConversationEntity extends BaseEntity { get Name() { return this.Get('Name'); } };",
            "MJConversationEntity = __decorate([RegisterClass(BaseEntity, 'MJ: Conversations')], MJConversationEntity);",
            'export { MJConversationEntity };',
            "let MJUnusedServerOnlyEntity = class MJUnusedServerOnlyEntity extends BaseEntity { get Foo() { return this.Get('Foo'); } };",
            "MJUnusedServerOnlyEntity = __decorate([RegisterClass(BaseEntity, 'MJ: Unused Server Only')], MJUnusedServerOnlyEntity);",
            'export { MJUnusedServerOnlyEntity };',
        ].join('\n');

        const { code, keptCount, trimmedCount } = entityTransformer.TrimCoreEntitiesSource(sample);
        expect(keptCount).toBe(1);
        expect(trimmedCount).toBe(1);
        expect(code).not.toContain("../schemas/__mj.js");
        expect(code).toContain("RegisterClass(BaseEntity, 'MJ: Conversations')");
        expect(code).toContain('export class MJUnusedServerOnlyEntity extends BaseEntity {}');
        expect(code).not.toContain("this.Get('Foo')");
    });

    it('keeps every MJ*Entity class referenced by MobileApp and non-stubbed MJCoreEntities custom/engines in KEPT_MOBILE_ENTITY_CLASSES', () => {
        const runtimeFiles = [
            ...collectRuntimeSourceFiles(resolve(__dirname, '..')),
            ...collectRuntimeSourceFiles(resolve(__dirname, '../../app')),
        ];
        const coreEntitiesCustomAndEngines = [
            ...collectCompiledJsFiles(resolve(__dirname, '../../../MJCoreEntities/dist/custom')),
            ...collectCompiledJsFiles(resolve(__dirname, '../../../MJCoreEntities/dist/engines')),
        ].filter((filePath) => bundleDiet.ResolveMobileBundleDietStub(`./${basename(filePath)}`, filePath) === null);

        const missing: string[] = [];
        for (const filePath of [...runtimeFiles, ...coreEntitiesCustomAndEngines]) {
            const content = readFileSync(filePath, 'utf8');
            for (const match of content.matchAll(/\b(MJ[A-Za-z0-9_]+Entity)\b/g)) {
                const entityClass = match[1];
                if (!entityClass.endsWith('Extended') && !entityTransformer.KEPT_MOBILE_ENTITY_CLASSES.has(entityClass)) {
                    missing.push(`${entityClass} (${filePath})`);
                }
            }
        }
        expect(missing).toEqual([]);
    });

    it('preserves every MJ*Entity subclass referenced by class or EntityName across all unstubbed transitive @memberjunction/* modules (P1-3)', () => {
        const mjEntitiesPath = resolve(__dirname, '../../../MJCoreEntities/dist/generated/entities/__mj.js');
        const mjSrc = readFileSync(mjEntitiesPath, 'utf8');
        const nameToClass = new Map<string, string>();
        const blockRe =
            /let (MJ[A-Za-z0-9_]+Entity) = class \1 extends BaseEntity \{[\s\S]*?RegisterClass\(BaseEntity,\s*['"]([^'"]+)['"]\)[\s\S]*?export \{ \1 \};/g;
        for (const m of mjSrc.matchAll(blockRe)) {
            nameToClass.set(m[2], m[1]);
        }

        const packages = collectTransitiveMemberJunctionPackages(resolve(__dirname, '../..'));
        const missing: string[] = [];
        for (const pkg of packages) {
            for (const file of collectCompiledJsFiles(join(pkg.dir, 'dist'))) {
                if (file.includes('MJCoreEntities/dist/generated/') || file.endsWith('MJCoreEntities/dist/index.js')) {
                    continue;
                }
                if (file.endsWith('runtime.umd.js') || file.endsWith('RegisterClass.js')) continue;
                if (bundleDiet.ResolveMobileBundleDietStub(`./${basename(file)}`, file) !== null) continue;
                const src = readFileSync(file, 'utf8');
                for (const m of src.matchAll(/\b(MJ[A-Za-z0-9_]+Entity)\b/g)) {
                    if (!m[1].endsWith('Extended') && !entityTransformer.KEPT_MOBILE_ENTITY_CLASSES.has(m[1])) {
                        missing.push(`${m[1]} (${file})`);
                    }
                }
                for (const [entityName, cls] of nameToClass) {
                    if (
                        (src.includes(`'${entityName}'`) || src.includes(`"${entityName}"`)) &&
                        (src.includes('BaseEngine') ||
                            src.includes("ResultType: 'entity_object'") ||
                            src.includes('ResultType: "entity_object"') ||
                            src.includes('GetEntityObject')) &&
                        !entityTransformer.KEPT_MOBILE_ENTITY_CLASSES.has(cls)
                    ) {
                        missing.push(`${cls} via "${entityName}" (${file})`);
                    }
                }
            }
        }
        expect(missing).toEqual([]);
    });

    it('never stubs away symbols imported by kept @memberjunction/* runtime modules (P0-1, P0-2, P1-1)', () => {
        const criticalImports = [
            {
                caller: 'packages/MJCore/dist/generic/localCacheManager.js',
                specifier: './filters/compositeFilterSQL.js',
                resolved: resolve(__dirname, '../../../MJCore/dist/generic/filters/compositeFilterSQL.js'),
                symbols: ['CanonicalCompositeFilterKey', 'CompositeFilterSQLCompiler'],
                mustNotBeStubbed: true,
            },
            {
                caller: 'packages/MJCore/dist/generic/providerBase.js',
                specifier: './fieldSecuritySQLGate.js',
                resolved: resolve(__dirname, '../../../MJCore/dist/generic/fieldSecuritySQLGate.js'),
                symbols: ['FieldSecuritySQLGate'],
                mustNotBeStubbed: true,
            },
            {
                caller: 'packages/React/runtime/dist/utilities/runtime-utilities.js',
                specifier: './viewing-utilities.js',
                resolved: resolve(__dirname, '../../../React/runtime/dist/utilities/viewing-utilities.js'),
                symbols: ['CreateInRealmViewingTransport', 'CreateViewingUtilities'],
                mustNotBeStubbed: false,
            },
            {
                caller: 'packages/React/runtime/dist/utilities/runtime-utilities.js',
                specifier: '@memberjunction/ai-vectors-memory',
                resolved: null,
                symbols: ['SimpleVectorService'],
                mustNotBeStubbed: false,
            },
            {
                caller: 'packages/MJCoreEntities/dist/custom/MJDashboardEntityExtended.js',
                specifier: '../engines/dashboards.js',
                resolved: resolve(__dirname, '../../../MJCoreEntities/dist/engines/dashboards.js'),
                symbols: ['DashboardEngine'],
                mustNotBeStubbed: true,
            },
            {
                caller: 'packages/AI/Core/dist/generic/baseModel.js',
                specifier: './aiTransportManager.js',
                resolved: resolve(__dirname, '../../../AI/Core/dist/generic/aiTransportManager.js'),
                symbols: ['AITransportManager'],
                mustNotBeStubbed: true,
            },
            {
                caller: 'packages/AI/CorePlus/dist/MJAIAgentRunEntityExtended.js',
                specifier: './limits-diagnostics.js',
                resolved: resolve(__dirname, '../../../AI/CorePlus/dist/limits-diagnostics.js'),
                symbols: ['ExtractLimitsDiagnosticsFromRunData', 'AttachLimitsDiagnosticsToRunData'],
                mustNotBeStubbed: false,
            },
            {
                caller: 'packages/AI/CorePlus/dist/MJAIAgentRunEntityExtended.js',
                specifier: './runaway-governance.js',
                resolved: resolve(__dirname, '../../../AI/CorePlus/dist/runaway-governance.js'),
                symbols: ['ExtractRunawayCheckpointFromRunData', 'AttachRunawayCheckpointToRunData'],
                mustNotBeStubbed: false,
            },
            {
                caller: 'packages/MJGlobal/dist/SafeExpressionEvaluator.js',
                specifier: 'acorn',
                resolved: null,
                symbols: ['parse'],
                mustNotBeStubbed: false,
            },
        ];

        for (const item of criticalImports) {
            const stubPath = bundleDiet.ResolveMobileBundleDietStub(item.specifier, item.resolved);
            if (item.mustNotBeStubbed) {
                expect(stubPath, `${item.specifier} must stay unstubbed for ${item.caller}`).toBeNull();
                expect(item.resolved !== null && existsSync(item.resolved)).toBe(true);
            } else if (stubPath !== null) {
                const stubExports = require(stubPath) as Record<string, unknown>;
                for (const sym of item.symbols) {
                    expect(
                        Object.prototype.hasOwnProperty.call(stubExports, sym) ? stubExports[sym] : undefined,
                        `${item.caller} imports "${sym}" from "${item.specifier}", but stub ${basename(stubPath)} exports undefined`,
                    ).toBeDefined();
                }
            } else {
                expect(item.resolved !== null && existsSync(item.resolved)).toBe(true);
            }
        }
    });

    it('verifies dedicated Metro stubs expose safe callable runtime behavior', () => {
        const viewingStub = require(bundleDiet.VIEWING_UTILITIES_STUB) as {
            CreateInRealmViewingTransport: () => Record<string, unknown>;
            CreateViewingUtilities: () => Record<string, unknown>;
        };
        expect(viewingStub.CreateInRealmViewingTransport()).toEqual({});
        expect(viewingStub.CreateViewingUtilities()).toEqual({});

        const vectorStub = require(bundleDiet.AI_VECTORS_MEMORY_STUB) as {
            SimpleVectorService: new () => object;
        };
        expect(new vectorStub.SimpleVectorService()).toBeInstanceOf(vectorStub.SimpleVectorService);

        const limitsStub = require(bundleDiet.LIMITS_DIAGNOSTICS_STUB) as {
            ExtractLimitsDiagnosticsFromRunData: (raw: string | null) => unknown;
            AttachLimitsDiagnosticsToRunData: (raw: string | null, snapshot: unknown) => string;
        };
        expect(limitsStub.ExtractLimitsDiagnosticsFromRunData('{"foo":1}')).toBeNull();
        expect(limitsStub.AttachLimitsDiagnosticsToRunData('{"foo":1}', {})).toBe('{"foo":1}');
        expect(limitsStub.AttachLimitsDiagnosticsToRunData(null, {})).toBe('{}');

        const runawayStub = require(bundleDiet.RUNAWAY_GOVERNANCE_STUB) as {
            ExtractRunawayCheckpointFromRunData: (raw: string | null) => unknown;
            AttachRunawayCheckpointToRunData: (raw: string | null, checkpoint: unknown) => string;
        };
        expect(runawayStub.ExtractRunawayCheckpointFromRunData('{"bar":2}')).toBeNull();
        expect(runawayStub.AttachRunawayCheckpointToRunData('{"bar":2}', {})).toBe('{"bar":2}');
        expect(runawayStub.AttachRunawayCheckpointToRunData(null, {})).toBe('{}');

        const acornStub = require(bundleDiet.ACORN_STUB) as { parse: () => never };
        expect(() => acornStub.parse()).toThrow(/acorn\.parse is not available/i);

        const sqlSchemaDdlStub = require(bundleDiet.SQL_SCHEMA_DDL_STUB) as {
            BaseSchemaDDL: new () => object;
            SQLServerSchemaDDL: new () => object;
            PostgreSQLSchemaDDL: new () => object;
        };
        expect(new sqlSchemaDdlStub.SQLServerSchemaDDL()).toBeInstanceOf(sqlSchemaDdlStub.BaseSchemaDDL);
        expect(new sqlSchemaDdlStub.PostgreSQLSchemaDDL()).toBeInstanceOf(sqlSchemaDdlStub.BaseSchemaDDL);

        const livekitEffectsStub = require(bundleDiet.LIVEKIT_EFFECTS_STUB) as {
            ApplyNoiseFilterWithFallback: () => Promise<{ Applied: boolean; Backend: string }>;
            ApplyBackgroundEffect: () => Promise<boolean>;
        };
        expect(typeof livekitEffectsStub.ApplyNoiseFilterWithFallback).toBe('function');
        expect(typeof livekitEffectsStub.ApplyBackgroundEffect).toBe('function');

        const realtimeStub = require(bundleDiet.REALTIME_DRIVERS_NOOP_STUB) as Record<string, () => void>;
        for (const loaderName of [
            'LoadOpenAIRealtimeClient',
            'LoadGeminiRealtimeClient',
            'LoadGeminiEnterpriseRealtimeClient',
            'LoadElevenLabsRealtimeClient',
            'LoadAssemblyAIRealtimeClient',
            'LoadAssemblyAIVoiceRealtimeClient',
            'LoadxAIRealtimeClient',
            'LoadElevenRealtimeClient',
            'LoadHuggingFaceRealtimeClient',
        ]) {
            expect(typeof realtimeStub[loaderName], loaderName).toBe('function');
            expect(() => realtimeStub[loaderName]()).not.toThrow();
        }
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './drivers/geminiRealtimeClient.js',
                '/repo/packages/AI/RealtimeClient/dist/drivers/geminiRealtimeClient.js',
            ),
        ).toBe(bundleDiet.REALTIME_DRIVERS_NOOP_STUB);

        // Verify newly stubbed desktop/server-only modules resolve to stubs
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './SlideDeckPptxEngine.js',
                '/repo/packages/MJCoreEntities/dist/custom/SlideDeckPptxEngine.js',
            ),
        ).toBe(bundleDiet.CORE_ENTITIES_NOOP_STUB);
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './approvals.js',
                '/repo/packages/MJCoreEntities/dist/custom/approvals.js',
            ),
        ).toBe(bundleDiet.CORE_ENTITIES_NOOP_STUB);
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './engines/projects.js',
                '/repo/packages/MJCoreEntities/dist/engines/projects.js',
            ),
        ).toBe(bundleDiet.CORE_ENTITIES_NOOP_STUB);
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './engines/tours.js',
                '/repo/packages/MJCoreEntities/dist/engines/tours.js',
            ),
        ).toBe(bundleDiet.CORE_ENTITIES_NOOP_STUB);
        expect(bundleDiet.ResolveMobileBundleDietStub('@memberjunction/tours-runtime', null)).toBe(
            bundleDiet.EMPTY_MODULE_STUB,
        );
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './AgentUserPolicyChannelResolver.js',
                '/repo/packages/AI/CorePlus/dist/AgentUserPolicyChannelResolver.js',
            ),
        ).toBe(bundleDiet.EMPTY_MODULE_STUB);
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './TypedActionPolicyGuard.js',
                '/repo/packages/AI/CorePlus/dist/TypedActionPolicyGuard.js',
            ),
        ).toBe(bundleDiet.EMPTY_MODULE_STUB);
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './human-task-provider.js',
                '/repo/packages/AI/CorePlus/dist/human-task-provider.js',
            ),
        ).toBe(bundleDiet.EMPTY_MODULE_STUB);
    });

    it('keeps edge-pre-discovery unstubbed and provides safe display-capture fallbacks for RealtimeClient/media (F-9)', async () => {
        // ConversationAgentRunner imports SanitizeEdgePreDiscoveryHint & EDGE_PRE_DISCOVERY_DATA_KEY;
        // edge-pre-discovery is small and pure-JS so it remains unstubbed.
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './edge-pre-discovery.js',
                '/repo/packages/AI/CorePlus/dist/edge-pre-discovery.js',
            ),
        ).toBeNull();

        // Browser-only RealtimeClient/media directory stays stubbed out of Hermes (~100 KB),
        // but exports safe fallback functions imported by LiveKitRoomController.
        const mediaStubPath = bundleDiet.ResolveMobileBundleDietStub(
            './media/index.js',
            '/repo/packages/AI/RealtimeClient/dist/media/index.js',
        );
        expect(mediaStubPath).toBe(bundleDiet.REALTIME_MEDIA_STUB);
        const mediaStub = require(mediaStubPath!) as {
            GetDisplayCaptureSupport: () => { Display: boolean; ElementCapture: boolean; RegionCapture: boolean };
            RequestDisplayCapture: () => Promise<{ Status: string; Reason?: string; Message?: string }>;
            CapturedSurfaceOf: (track: unknown) => string;
        };
        expect(mediaStub.GetDisplayCaptureSupport()).toEqual({
            Display: false,
            ElementCapture: false,
            RegionCapture: false,
        });
        expect(await mediaStub.RequestDisplayCapture()).toEqual({
            Status: 'failed',
            Reason: 'unsupported',
            Message: 'Display capture is not supported in React Native.',
        });
        expect(mediaStub.CapturedSurfaceOf({})).toBe('unknown');
    });

    it('ensures every named import from a Metro-stubbed module across all kept transitive @memberjunction/* packages exists on the stub (P1-1)', () => {
        const mobilePkgDir = resolve(__dirname, '../..');
        const repoRoot = resolve(mobilePkgDir, '../..');
        const packages = collectTransitiveMemberJunctionPackages(mobilePkgDir);
        expect(packages.length).toBeGreaterThan(10);

        const importRegex =
            /import\s+(?:type\s+)?(?:\*\s+as\s+\w+|\w+\s*(?:,\s*\{([\s\S]*?)\})?|\{([\s\S]*?)\})\s+from\s+['"]([^'"]+)['"]/g;
        const dangling: string[] = [];

        for (const pkg of packages) {
            const distDir = join(pkg.dir, 'dist');
            for (const file of collectCompiledJsFiles(distDir)) {
                if (bundleDiet.ResolveMobileBundleDietStub(`./${basename(file)}`, file) !== null) {
                    continue;
                }
                const src = readFileSync(file, 'utf8');
                let match: RegExpExecArray | null;
                while ((match = importRegex.exec(src)) !== null) {
                    const namedRaw = match[1] ?? match[2] ?? '';
                    const specifier = match[3];
                    if (!namedRaw.trim()) continue;

                    let resolved: string | null = null;
                    if (specifier.startsWith('.')) {
                        resolved = resolve(dirname(file), specifier);
                        if (!existsSync(resolved) && existsSync(`${resolved}.js`)) {
                            resolved = `${resolved}.js`;
                        } else if (!existsSync(resolved) && existsSync(join(resolved, 'index.js'))) {
                            resolved = join(resolved, 'index.js');
                        }
                    } else if (!bundleDiet.ResolveMobileBundleDietStub(specifier, null)) {
                        const pkgMatch = specifier.match(/^(@[^/]+\/[^/]+|[^/]+)(\/.*)?$/);
                        if (pkgMatch) {
                            const targetDir = resolvePackageDirFrom(dirname(file), pkgMatch[1]);
                            if (targetDir) {
                                if (pkgMatch[2]) {
                                    resolved = join(targetDir, pkgMatch[2]);
                                } else {
                                    const subPkg = JSON.parse(
                                        readFileSync(join(targetDir, 'package.json'), 'utf8'),
                                    ) as { main?: string };
                                    resolved = join(targetDir, subPkg.main ?? 'dist/index.js');
                                }
                            }
                        }
                    }

                    const stubPath = bundleDiet.ResolveMobileBundleDietStub(specifier, resolved);
                    if (!stubPath) continue;

                    const stubExports = require(stubPath) as Record<string, unknown>;
                    const symbols = namedRaw
                        .split(',')
                        .map((entry) => entry.trim())
                        .filter(Boolean)
                        .map((entry) => entry.split(/\s+as\s+/)[0].trim())
                        .filter(Boolean);

                    for (const sym of symbols) {
                        if (!Object.prototype.hasOwnProperty.call(stubExports, sym)) {
                            dangling.push(
                                `${relative(repoRoot, file)} -> "${specifier}" (${basename(stubPath)}) missing "${sym}"`,
                            );
                        }
                    }
                }
            }
        }

        expect(dangling).toEqual([]);
    });

    it('forwards init.ComponentProps into buildComponentProps and Object.assign in BuildHostPage (P1-2)', () => {
        const html = BuildHostPage([], { AssetBaseUrl: 'app://mj-libs' });
        expect(html).toContain('init.ComponentProps');
        expect(html).toContain('RT.buildComponentProps(init.ComponentProps || {}');
        expect(html).toContain('Object.assign(props, init.ComponentProps || {})');

        const initMsg: InitMessage = {
            Type: 'init',
            Spec: { name: 'DashboardWidget', code: 'export default function W() { return null; }' },
            Libraries: [],
            Styles: {},
            SavedUserSettings: { density: 'compact' },
            ComponentProps: { region: 'West', metricKey: 'ARR' },
            WidgetHost: null,
        };
        const serialized = SerializeNativeMessage(initMsg);
        const arg = serialized.slice('window.__mjReceive('.length, serialized.lastIndexOf(')'));
        const decoded = JSON.parse(JSON.parse(arg) as string) as InitMessage;
        expect(decoded.ComponentProps).toEqual({ region: 'West', metricKey: 'ARR' });
    });

    it('declares a valid, complete STUB_MANIFEST with existing targets and zero orphaned metro-stubs files', () => {
        const validCategories = new Set(['server-only', 'desktop-only', 'unsupported-transport', 'bundle-size-shim']);
        const seenIds = new Set<string>();
        const referencedStubFiles = new Set<string>();

        expect(bundleDiet.STUB_MANIFEST.length).toBeGreaterThanOrEqual(15);

        for (const entry of bundleDiet.STUB_MANIFEST) {
            expect(entry.id.trim().length, 'manifest entry id must be non-empty').toBeGreaterThan(0);
            expect(seenIds.has(entry.id), `duplicate manifest id "${entry.id}"`).toBe(false);
            seenIds.add(entry.id);

            expect(entry.ownerPackage.trim().length, `${entry.id} must declare ownerPackage`).toBeGreaterThan(0);
            expect(validCategories.has(entry.category), `${entry.id} has invalid category "${entry.category}"`).toBe(true);
            expect(entry.rationale.trim().length, `${entry.id} must document rationale`).toBeGreaterThan(10);
            expect(existsSync(entry.stubPath), `${entry.id} stub target missing on disk: ${entry.stubPath}`).toBe(true);
            referencedStubFiles.add(entry.stubFile);

            if (entry.matchKind === 'specifier') {
                const count = (entry.specifiers?.length ?? 0) + (entry.exactSpecifiers?.length ?? 0);
                expect(count, `${entry.id} specifier rule must declare at least one specifier`).toBeGreaterThan(0);
            } else if (entry.matchKind === 'path') {
                expect(entry.patterns?.length ?? 0, `${entry.id} path rule must declare at least one pattern`).toBeGreaterThan(0);
            } else if (entry.matchKind === 'custom') {
                expect(typeof entry.predicate, `${entry.id} custom rule must provide predicate`).toBe('function');
            }
        }

        const diskStubFiles = readdirSync(bundleDiet.STUBS_DIR)
            .filter((name) => !name.startsWith('.'))
            .sort();
        expect(diskStubFiles.filter((name) => !referencedStubFiles.has(name))).toEqual([]);
    });

    it('blocks server-only packages (mssql, pg, typeorm, express, playwright, etc.) from entering the mobile dependency graph', () => {
        const mobilePkgDir = resolve(__dirname, '../..');
        const forbidden = new Set(bundleDiet.FORBIDDEN_SERVER_PACKAGES);
        for (const required of ['mssql', 'pg', 'typeorm', 'express', 'playwright']) {
            expect(forbidden.has(required), `FORBIDDEN_SERVER_PACKAGES must include "${required}"`).toBe(true);
        }

        const mobilePkgJson = JSON.parse(readFileSync(join(mobilePkgDir, 'package.json'), 'utf8')) as {
            dependencies?: Record<string, string>;
            peerDependencies?: Record<string, string>;
        };
        const violations: string[] = [];
        for (const dep of [...Object.keys(mobilePkgJson.dependencies ?? {}), ...Object.keys(mobilePkgJson.peerDependencies ?? {})]) {
            if (forbidden.has(dep)) {
                violations.push(`@memberjunction/mobile-app -> ${dep}`);
            }
        }

        const transitivePackages = collectTransitiveMemberJunctionPackages(mobilePkgDir);
        expect(transitivePackages.length).toBeGreaterThan(10);
        for (const pkg of transitivePackages) {
            const pkgJson = JSON.parse(readFileSync(join(pkg.dir, 'package.json'), 'utf8')) as {
                dependencies?: Record<string, string>;
            };
            for (const dep of Object.keys(pkgJson.dependencies ?? {})) {
                if (forbidden.has(dep)) {
                    violations.push(`${pkg.name} -> ${dep}`);
                }
            }
        }

        const runtimeFiles = [
            ...collectRuntimeSourceFiles(resolve(__dirname, '..')),
            ...collectRuntimeSourceFiles(resolve(__dirname, '../../app')),
        ];
        for (const filePath of runtimeFiles) {
            const content = readFileSync(filePath, 'utf8');
            for (const pkg of forbidden) {
                const escaped = pkg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const importRe = new RegExp(`(?:from\\s+|import\\s*\\(\\s*|import\\s+|require\\s*\\(\\s*)['"]${escaped}(?:/[^'"]*)?['"]`);
                if (importRe.test(content)) {
                    violations.push(`${relative(resolve(mobilePkgDir, '../..'), filePath)} imports "${pkg}"`);
                }
            }
        }

        expect(violations).toEqual([]);
    });
});
