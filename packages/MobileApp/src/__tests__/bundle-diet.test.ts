import { readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';
import { HasNativeInteractiveRuntime, GetInteractiveRuntime } from '@/interactive/runtime-loader';

const require = createRequire(import.meta.url);
const bundleDiet = require('../config/metro-bundle-diet.cjs') as {
    EMPTY_MODULE_STUB: string;
    CORE_ENTITIES_NOOP_STUB: string;
    GOOGLE_GENAI_STUB: string;
    DATE_FNS_STUB: string;
    LODASH_SHIM_STUB: string;
    DATABASE_PROVIDER_BASE_STUB: string;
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
        expect(
            bundleDiet.ResolveMobileBundleDietStub(
                './drivers/openAILiveClient.js',
                '/repo/packages/AI/RealtimeClient/dist/drivers/openAILiveClient.js',
            ),
        ).toBeNull();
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

    it('keeps every MJ*Entity class referenced by MobileApp source files in KEPT_MOBILE_ENTITY_CLASSES', () => {
        const runtimeFiles = [
            ...collectRuntimeSourceFiles(resolve(__dirname, '..')),
            ...collectRuntimeSourceFiles(resolve(__dirname, '../../app')),
        ];
        const missing: string[] = [];
        for (const filePath of runtimeFiles) {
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
});
