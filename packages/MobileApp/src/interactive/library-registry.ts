/**
 * @fileoverview Library classification and lightweight mobile library registry (ADR-3).
 *
 * ## Why heavy third-party libraries live in the WebView DOM host instead of Hermes
 *
 * Interactive component specs can declare third-party libraries (`lodash`, `d3`, `mathjs`, `xlsx`,
 * `moment`, `luxon`, `dayjs`, `chroma-js`, `simple-statistics`, `topojson-client`, `axios`,
 * `marked`, plus DOM/canvas libraries like `chart.js` and `leaflet`).
 *
 * Previously, bundling 12+ heavy npm packages + `@babel/standalone` directly into the React Native
 * entry chunk inflated every iOS and Android `.hbc` bundle to **30.1 MB**, penalizing cold-start
 * memory and every OTA payload. Under ADR-3, those heavy libraries are hosted lazily inside the
 * sandboxed {@link DomComponentHost} WebView from pre-bundled local P7 static assets (or
 * `MJ: Component Libraries` metadata) on demand.
 *
 * Only lightweight libraries already required by the core native app (`uuid`) remain in
 * {@link MOBILE_LIBRARIES}. Any spec declaring a {@link WEBVIEW_HOSTED_LIBRARIES} or
 * {@link DESKTOP_ONLY} library routes automatically to `DomComponentHost` (`Mode: 'dom'`).
 */

import type { ComponentSpec } from '@memberjunction/react-runtime';

/** One entry of a spec's `libraries` array. */
type ComponentLibraryDependency = NonNullable<ComponentSpec['libraries']>[number];

/**
 * How a module's export shape maps onto the single value a UMD bundle would have parked on `window`.
 */
export type MobileLibraryShape = 'callable' | 'namespace' | 'object';

/** A lightweight library the native Hermes runtime can supply directly without bundle bloat. */
export type MobileLibraryEntry = {
    /** The `__mj.ComponentLibrary` name — what a spec's `libraries[].name` carries. */
    Name: string;
    /** The binding the compiler emits, and the key in `RuntimeContext.libraries`. */
    GlobalVariable: string;
    /** The version bundled here. */
    Version: string;
    /** How to reduce the imported module to the value the web would have found on `window`. */
    Shape: MobileLibraryShape;
    /** Imports the lightweight module lazily. */
    Import: () => Promise<Record<string, unknown>>;
};

/** Metadata describing a heavy library offloaded from Hermes to lazy WebView `DomComponentHost` assets. */
export type WebViewHostedLibraryEntry = {
    readonly Name: string;
    readonly GlobalVariable: string;
    readonly Version: string;
    readonly Reason: string;
};

/**
 * Lightweight libraries already present in the core RN runtime that add zero extra bundle weight.
 * Heavy visualization, spreadsheet, math, and date libraries live in {@link WEBVIEW_HOSTED_LIBRARIES}
 * and execute inside the sandboxed `DomComponentHost` WebView (ADR-3).
 */
export const MOBILE_LIBRARIES: readonly MobileLibraryEntry[] = [
    { Name: 'uuid', GlobalVariable: 'uuid', Version: '13.0.1', Shape: 'namespace', Import: () => import('uuid') },
];

/**
 * Heavy libraries intentionally excluded from the main Hermes `.hbc` bundle under ADR-3.
 *
 * Specs declaring any of these route automatically to {@link DomComponentHost}, where the library
 * is loaded lazily inside the sandboxed WebView from P7 pre-bundled static assets on demand.
 */
export const WEBVIEW_HOSTED_LIBRARIES: readonly WebViewHostedLibraryEntry[] = [
    { Name: 'lodash', GlobalVariable: '_', Version: '4.17.21', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
    { Name: 'dayjs', GlobalVariable: 'dayjs', Version: '1.11.10', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
    { Name: 'moment', GlobalVariable: 'moment', Version: '2.29.4', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
    { Name: 'luxon', GlobalVariable: 'luxon', Version: '3.7.1', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
    { Name: 'chroma-js', GlobalVariable: 'chroma', Version: '2.4.2', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
    { Name: 'axios', GlobalVariable: 'axios', Version: '1.6.5', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
    { Name: 'mathjs', GlobalVariable: 'math', Version: '12.2.1', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
    { Name: 'simple-statistics', GlobalVariable: 'ss', Version: '7.8.3', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
    { Name: 'd3', GlobalVariable: 'd3', Version: '7.8.5', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
    { Name: 'marked', GlobalVariable: 'marked', Version: '11.1.1', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
    { Name: 'topojson-client', GlobalVariable: 'topojson', Version: '3.1.0', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
    { Name: 'xlsx', GlobalVariable: 'XLSX', Version: '0.20.3', Reason: 'loaded lazily inside WebView DOM host (ADR-3 bundle diet)' },
];

/**
 * Browser DOM / canvas libraries that always require a real browser document (`DomComponentHost`).
 * Keyed by global variable.
 */
export const DESKTOP_ONLY: Readonly<Record<string, string>> = {
    Chart: 'Chart.js draws into a browser canvas',
    ApexCharts: 'ApexCharts renders into the browser DOM',
    agGrid: 'AG Grid mounts a browser DOM grid',
    antd: 'Ant Design is a React DOM component library',
    L: 'Leaflet mounts a browser map container',
    mapboxgl: 'Mapbox GL needs browser WebGL',
    MapCore: 'geo-maps targets browser map hosts',
    gsap: 'GSAP animates browser DOM nodes',
    Sortable: 'SortableJS drives browser drag-and-drop',
    Popper: 'Popper.js positions against browser DOM nodes',
    emotionReact: 'Emotion generates browser stylesheets',
    emotionStyled: 'Emotion generates browser stylesheets',
    DOMPurify: 'DOMPurify sanitises against a browser DOM',
    html2canvas: 'html2canvas rasterises a browser DOM tree',
    jspdf: 'jsPDF depends on browser canvas and Blob APIs',
};

/** Index of lightweight Hermes-bundled libraries by global variable. */
const BY_GLOBAL = new Map(MOBILE_LIBRARIES.map((l) => [l.GlobalVariable, l]));

/** Index of lightweight Hermes-bundled libraries by lowercased package name. */
const BY_NAME = new Map(MOBILE_LIBRARIES.map((l) => [l.Name.toLowerCase(), l]));

/** Index of WebView-hosted libraries by global variable. */
const WEBVIEW_BY_GLOBAL = new Map(WEBVIEW_HOSTED_LIBRARIES.map((l) => [l.GlobalVariable, l]));

/** Index of WebView-hosted libraries by lowercased package name. */
const WEBVIEW_BY_NAME = new Map(WEBVIEW_HOSTED_LIBRARIES.map((l) => [l.Name.toLowerCase(), l]));

/**
 * Finds a lightweight native-bundled entry for a spec's library reference.
 *
 * Returns `undefined` for WebView-hosted heavy libraries and browser DOM/canvas libraries,
 * which causes {@link AssessSpec} to route those components cleanly to {@link DomComponentHost}.
 */
export function FindMobileLibrary(ref: ComponentLibraryDependency): MobileLibraryEntry | undefined {
    return BY_GLOBAL.get(ref.globalVariable) ?? BY_NAME.get((ref.name ?? '').toLowerCase());
}

/**
 * Finds metadata when a library is intentionally hosted lazily inside `DomComponentHost` under ADR-3.
 */
export function FindWebViewHostedLibrary(ref: ComponentLibraryDependency): WebViewHostedLibraryEntry | undefined {
    return WEBVIEW_BY_GLOBAL.get(ref.globalVariable) ?? WEBVIEW_BY_NAME.get((ref.name ?? '').toLowerCase());
}

/**
 * Reduces an imported module to the single value a UMD bundle would have defined on `window`.
 */
export function InteropModule(module: Record<string, unknown>, shape: MobileLibraryShape): unknown {
    const fallback = module.default;
    if (shape === 'callable') {
        return typeof fallback === 'function' ? fallback : module;
    }
    if (shape === 'object') {
        return fallback && typeof fallback === 'object' ? fallback : module;
    }
    const named = Object.keys(module).filter((k) => k !== 'default' && k !== '__esModule');
    return named.length > 0 ? module : (fallback ?? module);
}

/**
 * Every library declared anywhere in a spec's hierarchy, de-duplicated by global variable.
 */
export function CollectHierarchyLibraries(
    spec: ComponentSpec | null | undefined,
): ComponentLibraryDependency[] {
    const out: ComponentLibraryDependency[] = [];
    const seen = new Set<string>();
    const visited = new Set<ComponentSpec>();

    const visit = (node: ComponentSpec | null | undefined): void => {
        if (!node || visited.has(node)) return;
        visited.add(node);
        for (const ref of node.libraries ?? []) {
            const key = ref.globalVariable || ref.name;
            if (!key || seen.has(key)) continue;
            seen.add(key);
            out.push(ref);
        }
        for (const dep of node.dependencies ?? []) {
            visit(dep);
        }
    };

    visit(spec);
    return out;
}

/** What a spec's declared libraries resolved to. */
export type LibraryResolution = {
    /** Global variable -> library value, ready to merge into `RuntimeContext.libraries`. */
    Libraries: Record<string, unknown>;
    /** Declared libraries not bundled in Hermes, as `"name (reason)"` phrases. */
    Missing: string[];
};

/** Cache of already-imported lightweight libraries. */
const loaded = new Map<string, unknown>();

/**
 * Publishes libraries onto the global object under their declared global variable names
 * without overwriting existing globals.
 */
export function PublishLibraryGlobals(libraries: Record<string, unknown>): void {
    for (const [globalVariable, value] of Object.entries(libraries)) {
        if (globalVariable in globalThis) continue;
        Object.defineProperty(globalThis, globalVariable, {
            value,
            writable: true,
            configurable: true,
            enumerable: false,
        });
    }
}

function describeMissing(ref: ComponentLibraryDependency): string {
    const webViewHosted = FindWebViewHostedLibrary(ref);
    if (webViewHosted) {
        return `${ref.name} (${webViewHosted.Reason})`;
    }
    const reason = DESKTOP_ONLY[ref.globalVariable];
    return reason ? `${ref.name} (${reason})` : ref.name;
}

/**
 * Resolves lightweight Hermes-bundled libraries into the map the runtime context expects.
 * Heavy libraries in {@link WEBVIEW_HOSTED_LIBRARIES} and {@link DESKTOP_ONLY} are reported
 * in `Missing` with their reason so callers route those specs to `DomComponentHost`.
 */
export async function ResolveMobileLibraries(
    refs: readonly ComponentLibraryDependency[] | undefined,
): Promise<LibraryResolution> {
    const result: LibraryResolution = { Libraries: {}, Missing: [] };
    if (!refs || refs.length === 0) return result;

    for (const ref of refs) {
        const entry = FindMobileLibrary(ref);
        if (!entry) {
            result.Missing.push(describeMissing(ref));
            continue;
        }

        const cached = loaded.get(entry.GlobalVariable);
        if (cached !== undefined) {
            result.Libraries[entry.GlobalVariable] = cached;
            continue;
        }

        try {
            const value = InteropModule(await entry.Import(), entry.Shape);
            loaded.set(entry.GlobalVariable, value);
            result.Libraries[entry.GlobalVariable] = value;
        } catch {
            result.Missing.push(`${entry.Name} (failed to load on this device)`);
        }
    }

    return result;
}
