import { describe, expect, it } from 'vitest';
import type { ComponentSpec } from '@memberjunction/react-runtime';
import {
    CollectHierarchyLibraries,
    DESKTOP_ONLY,
    FindMobileLibrary,
    FindWebViewHostedLibrary,
    InteropModule,
    MOBILE_LIBRARIES,
    PublishLibraryGlobals,
    ResolveMobileLibraries,
    WEBVIEW_HOSTED_LIBRARIES,
} from '../interactive/library-registry';
import { AssessSpec } from '../interactive/mobile-safety';

/**
 * @fileoverview Library classification and ADR-3 WebView offloading tests.
 *
 * Under ADR-3, heavy visualization, spreadsheet, math, and date libraries (`lodash`, `d3`,
 * `mathjs`, `xlsx`, `moment`, `luxon`, `dayjs`, etc.) are intentionally excluded from the
 * Hermes `.hbc` bundle and executed lazily inside the sandboxed `DomComponentHost` WebView.
 */

/** Builds a minimal renderable spec declaring the given libraries. */
function SpecWith(libraries: NonNullable<ComponentSpec['libraries']>): ComponentSpec {
    return {
        name: 'Test',
        code: 'function createComponent() { return () => null; }',
        libraries,
    } as ComponentSpec;
}

describe('MOBILE_LIBRARIES & WEBVIEW_HOSTED_LIBRARIES (ADR-3)', () => {
    it('keys every entry by a unique global variable across native and WebView-hosted tables', () => {
        const nativeGlobals = MOBILE_LIBRARIES.map((l) => l.GlobalVariable);
        const webViewGlobals = WEBVIEW_HOSTED_LIBRARIES.map((l) => l.GlobalVariable);
        expect(new Set(nativeGlobals).size).toBe(nativeGlobals.length);
        expect(new Set(webViewGlobals).size).toBe(webViewGlobals.length);
        for (const g of nativeGlobals) {
            expect(webViewGlobals).not.toContain(g);
        }
    });

    it('never claims a library the desktop-only list rules out', () => {
        for (const entry of MOBILE_LIBRARIES) {
            expect(DESKTOP_ONLY[entry.GlobalVariable]).toBeUndefined();
        }
    });

    it('classifies heavy viz/spreadsheet/math/date libraries as WebView-hosted rather than Hermes-bundled', () => {
        const webViewGlobals = WEBVIEW_HOSTED_LIBRARIES.map((l) => l.GlobalVariable);
        for (const heavyGlobal of ['_', 'd3', 'math', 'XLSX', 'moment', 'luxon', 'dayjs']) {
            expect(webViewGlobals).toContain(heavyGlobal);
            expect(FindMobileLibrary({ name: heavyGlobal, globalVariable: heavyGlobal })).toBeUndefined();
            expect(FindWebViewHostedLibrary({ name: heavyGlobal, globalVariable: heavyGlobal })).toBeDefined();
        }
    });
});

describe('FindMobileLibrary', () => {
    it('matches lightweight Hermes-bundled libraries on global variable or package name', () => {
        const byGlobal = FindMobileLibrary({ name: 'custom-uuid-alias', globalVariable: 'uuid' });
        expect(byGlobal?.Name).toBe('uuid');

        const byName = FindMobileLibrary({ name: 'UUID', globalVariable: '' });
        expect(byName?.GlobalVariable).toBe('uuid');
    });

    it('returns undefined for WebView-hosted heavy libraries and browser-only libraries', () => {
        expect(FindMobileLibrary({ name: 'lodash', globalVariable: '_' })).toBeUndefined();
        expect(FindMobileLibrary({ name: 'xlsx', globalVariable: 'XLSX' })).toBeUndefined();
        expect(FindMobileLibrary({ name: 'chart.js', globalVariable: 'Chart' })).toBeUndefined();
    });
});

describe('InteropModule', () => {
    it('unwraps a callable library to its default export', () => {
        const fn = () => 'called';
        expect(InteropModule({ default: fn }, 'callable')).toBe(fn);
    });

    it('keeps the namespace when a callable library has no default', () => {
        const ns = { someExport: 1 };
        expect(InteropModule(ns, 'callable')).toBe(ns);
    });

    it('keeps the namespace for a namespace library that also carries a default', () => {
        const ns = { DateTime: {}, default: { DateTime: {} } };
        expect(InteropModule(ns, 'namespace')).toBe(ns);
    });

    it('unwraps a namespace library that the bundler collapsed into default only', () => {
        const inner = { DateTime: {} };
        expect(InteropModule({ default: inner, __esModule: true }, 'namespace')).toBe(inner);
    });

    it('prefers the default object for an object-shaped library', () => {
        const inner = { utils: {} };
        expect(InteropModule({ default: inner, utils: {} }, 'object')).toBe(inner);
    });
});

describe('ResolveMobileLibraries', () => {
    it('returns an empty map for a spec with no libraries', async () => {
        const resolved = await ResolveMobileLibraries(undefined);
        expect(resolved.Libraries).toEqual({});
        expect(resolved.Missing).toEqual([]);
    });

    it('loads lightweight Hermes-bundled libraries under their declared global variable', async () => {
        const resolved = await ResolveMobileLibraries([{ name: 'uuid', globalVariable: 'uuid' }]);
        expect(resolved.Missing).toEqual([]);
        const uuidLib = resolved.Libraries['uuid'] as { v4?: () => string };
        expect(typeof uuidLib?.v4).toBe('function');
    });

    it('reports WebView-hosted heavy libraries with an ADR-3 WebView explanation rather than bundling them in Hermes', async () => {
        const resolved = await ResolveMobileLibraries([
            { name: 'lodash', globalVariable: '_' },
            { name: 'xlsx', globalVariable: 'XLSX' },
        ]);
        expect(resolved.Libraries).toEqual({});
        expect(resolved.Missing).toHaveLength(2);
        expect(resolved.Missing[0]).toContain('lodash');
        expect(resolved.Missing[0]).toContain('WebView');
        expect(resolved.Missing[1]).toContain('xlsx');
        expect(resolved.Missing[1]).toContain('WebView');
    });

    it('names a browser-only library with the reason rather than dropping it', async () => {
        const resolved = await ResolveMobileLibraries([{ name: 'chart.js', globalVariable: 'Chart' }]);
        expect(resolved.Libraries).toEqual({});
        expect(resolved.Missing).toHaveLength(1);
        expect(resolved.Missing[0]).toContain('chart.js');
        expect(resolved.Missing[0]).toContain('canvas');
    });

    it('supplies lightweight libraries while reporting heavy/browser ones as missing from Hermes', async () => {
        const resolved = await ResolveMobileLibraries([
            { name: 'uuid', globalVariable: 'uuid' },
            { name: 'leaflet', globalVariable: 'L' },
        ]);
        expect(resolved.Libraries['uuid']).toBeDefined();
        expect(resolved.Missing).toHaveLength(1);
    });
});

describe('CollectHierarchyLibraries', () => {
    it('gathers libraries from every component in the tree', () => {
        const spec = {
            name: 'Root',
            code: 'function Root() { return null; }',
            libraries: [{ name: 'lodash', globalVariable: '_' }],
            dependencies: [
                {
                    name: 'Child',
                    code: 'function Child() { return null; }',
                    libraries: [{ name: 'd3', globalVariable: 'd3' }],
                    dependencies: [
                        {
                            name: 'GrandChild',
                            code: 'function GrandChild() { return null; }',
                            libraries: [{ name: 'dayjs', globalVariable: 'dayjs' }],
                        },
                    ],
                },
            ],
        } as ComponentSpec;
        const globals = CollectHierarchyLibraries(spec).map((l) => l.globalVariable);
        expect(globals.sort()).toEqual(['_', 'd3', 'dayjs']);
    });

    it('de-duplicates a library two components both declare', () => {
        const child = {
            name: 'Child',
            code: 'function Child() { return null; }',
            libraries: [{ name: 'lodash', globalVariable: '_' }],
        };
        const spec = {
            name: 'Root',
            code: 'function Root() { return null; }',
            libraries: [{ name: 'lodash', globalVariable: '_' }],
            dependencies: [child],
        } as ComponentSpec;
        expect(CollectHierarchyLibraries(spec)).toHaveLength(1);
    });

    it('terminates on a hierarchy that references a spec twice', () => {
        const shared = {
            name: 'Shared',
            code: 'function Shared() { return null; }',
            libraries: [{ name: 'dayjs', globalVariable: 'dayjs' }],
        } as ComponentSpec;
        const spec = {
            name: 'Root',
            code: 'function Root() { return null; }',
            dependencies: [shared, shared],
        } as ComponentSpec;
        expect(CollectHierarchyLibraries(spec).map((l) => l.globalVariable)).toEqual(['dayjs']);
    });

    it('returns nothing for a spec that declares nothing', () => {
        expect(CollectHierarchyLibraries(undefined)).toEqual([]);
    });
});

describe('PublishLibraryGlobals', () => {
    function DropGlobal(name: string): void {
        delete (globalThis as Record<string, unknown>)[name];
    }

    it('defines the library under its global variable name', () => {
        const marker = { marker: true };
        PublishLibraryGlobals({ __mjTestLib: marker });
        expect((globalThis as Record<string, unknown>).__mjTestLib).toBe(marker);
        DropGlobal('__mjTestLib');
    });

    it('never overwrites a name something else already owns', () => {
        Object.defineProperty(globalThis, '__mjTestTaken', { value: 'original', configurable: true });
        PublishLibraryGlobals({ __mjTestTaken: 'library' });
        expect((globalThis as Record<string, unknown>).__mjTestTaken).toBe('original');
        DropGlobal('__mjTestTaken');
    });

    it('does not enumerate onto the global object', () => {
        PublishLibraryGlobals({ __mjTestHidden: 1 });
        expect(Object.keys(globalThis)).not.toContain('__mjTestHidden');
        expect((globalThis as Record<string, unknown>).__mjTestHidden).toBe(1);
        DropGlobal('__mjTestHidden');
    });
});

describe('AssessSpec — libraries (ADR-3 WebView offloading)', () => {
    it('renders natively when a spec only declares lightweight Hermes-bundled libraries', () => {
        const spec = SpecWith([{ name: 'uuid', globalVariable: 'uuid' }]);
        const verdict = AssessSpec(spec);
        expect(verdict.Renderable).toBe(true);
        expect(verdict.Mode).toBe('native');
    });

    it('routes heavy viz/spreadsheet/date libraries to the sandboxed DOM WebView host', () => {
        const spec = SpecWith([
            { name: 'lodash', globalVariable: '_' },
            { name: 'd3', globalVariable: 'd3' },
            { name: 'xlsx', globalVariable: 'XLSX' },
        ]);
        const verdict = AssessSpec(spec);
        expect(verdict.Renderable).toBe(true);
        expect(verdict.Mode).toBe('dom');
        expect(verdict.DomLibraries).toEqual(['lodash', 'd3', 'xlsx']);
    });

    it('routes to the DOM host for browser canvas libraries like Chart.js', () => {
        const spec = SpecWith([
            { name: 'uuid', globalVariable: 'uuid' },
            { name: 'chart.js', globalVariable: 'Chart' },
        ]);
        const verdict = AssessSpec(spec);
        expect(verdict.Renderable).toBe(true);
        expect(verdict.Mode).toBe('dom');
        expect(verdict.DomLibraries).toContain('chart.js');
        expect(verdict.DomLibraries).not.toContain('uuid');
    });

    it('routes the whole component to the DOM host when a CHILD needs a WebView or browser library', () => {
        const spec = {
            ...SpecWith([]),
            dependencies: [
                {
                    name: 'Child',
                    code: 'function Child() { return null; }',
                    libraries: [{ name: 'd3', globalVariable: 'd3' }],
                },
            ],
        } as ComponentSpec;
        const verdict = AssessSpec(spec);
        expect(verdict.Renderable).toBe(true);
        expect(verdict.Mode).toBe('dom');
        expect(verdict.DomLibraries).toContain('d3');
    });

    it('does not decline a child the spec names instead of carrying', () => {
        const spec = {
            ...SpecWith([]),
            dependencies: [{ name: 'DataGrid', location: 'registry' }],
        } as ComponentSpec;
        expect(AssessSpec(spec).Renderable).toBe(true);
    });

    it('detects a browser-only library at any depth, not just the first', () => {
        const spec = {
            ...SpecWith([]),
            dependencies: [
                {
                    name: 'Child',
                    code: 'function Child() { return null; }',
                    dependencies: [
                        {
                            name: 'GrandChild',
                            code: 'function GrandChild() { return null; }',
                            libraries: [{ name: 'leaflet', globalVariable: 'L' }],
                        },
                    ],
                },
            ],
        } as ComponentSpec;
        expect(AssessSpec(spec).DomLibraries).toContain('leaflet');
    });

    it('still declines a spec with no code', () => {
        expect(AssessSpec({ name: 'X', code: '' } as ComponentSpec).Renderable).toBe(false);
    });
});
