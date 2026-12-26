/**
 * @fileoverview The UI layering standard.
 *
 * Enforces the boundaries in the MJ repo's `guides/UI_LAYERING_GUIDE.md` across both the
 * L0–L5 framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`, `L1RN`, `L2`, `L2A`, `L2R`, `L2RN`,
 * `L3`, `L3A`, `L3R`, `L3RN`, `L4A`, `L4R`, `L5A`, `L5R`, `L5RN`) and the legacy four-layer
 * aliases (`runtime`, `widgets`, `surface`, `shell`) retained for backward compatibility:
 *
 *   L0                 pure headless core — zero framework, zero MJ runtime or global
 *   L1 / L1A / L1R(N)  standalone UI primitives & widgets — zero MJ runtime
 *   L2 / L2A / L2R(N)  MJ-aware generic display layer — source-agnostic
 *   L3 / L3A / L3R(N)  source-bound & domain composites — Router-free
 *   L4A / L4R          thin Explorer / app surfaces — NavigationService only, never Router
 *   L5A / L5R / L5RN   host apps / shell — Router allowed
 *
 * A package opts in by declaring `"mjUILayer"` (and optionally `"mjUILayerExports"` for
 * multi-entrypoint packages) in its own `package.json`. A package without either field is
 * skipped unless `requireDeclared` / `requireDeclaredIn` is enabled.
 *
 * @module @memberjunction/standards
 */

import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import type { CheckContext, CheckResult, StandardCheck, Violation } from '../types.js';
import { HasMarkerNear } from '../lib/markers.js';
import { FindPackageDirs, FindSourceFiles } from '../lib/walk.js';

/** Legacy four-layer aliases preserved for existing manifests and downstream OpenApps. */
export type LegacyUILayer = 'runtime' | 'widgets' | 'surface' | 'shell';

/** Canonical L0–L5 framework-suffix UI layers. */
export type CanonicalUILayer =
    | 'L0'
    | 'L1'
    | 'L1A'
    | 'L1R'
    | 'L1RN'
    | 'L1S'
    | 'L2'
    | 'L2A'
    | 'L2R'
    | 'L2RN'
    | 'L2S'
    | 'L3'
    | 'L3A'
    | 'L3R'
    | 'L3RN'
    | 'L3S'
    | 'L4A'
    | 'L4R'
    | 'L4S'
    | 'L5A'
    | 'L5R'
    | 'L5RN'
    | 'L5S';

/** Any valid value for `"mjUILayer"` or a `"mjUILayerExports"` entry. */
export type UILayer = LegacyUILayer | CanonicalUILayer;

/** Regex matching canonical `L0`–`L5` layer tokens with optional framework suffix (`A`, `R`, `RN`, ...). */
export const CANONICAL_UI_LAYER_PATTERN = /^L([0-5])([A-Z]{0,2})$/;

const LEGACY_LAYERS: readonly LegacyUILayer[] = ['runtime', 'widgets', 'surface', 'shell'];

const CANONICAL_LAYERS: readonly CanonicalUILayer[] = [
    'L0',
    'L1',
    'L1A',
    'L1R',
    'L1RN',
    'L1S',
    'L2',
    'L2A',
    'L2R',
    'L2RN',
    'L2S',
    'L3',
    'L3A',
    'L3R',
    'L3RN',
    'L3S',
    'L4A',
    'L4R',
    'L4S',
    'L5A',
    'L5R',
    'L5RN',
    'L5S',
];

const VALID_LAYERS: readonly UILayer[] = [...CANONICAL_LAYERS, ...LEGACY_LAYERS];
const VALID_LAYER_SET: ReadonlySet<string> = new Set<string>(VALID_LAYERS);

/** Parsed canonical L0–L5 layer descriptor. */
export interface ParsedUILayer {
    Level: 0 | 1 | 2 | 3 | 4 | 5;
    Suffix: '' | 'A' | 'R' | 'RN' | 'S';
    Raw: CanonicalUILayer;
}

/**
 * Parse a layer string against the canonical `L0`–`L5` framework-suffix regex.
 * Returns `null` for legacy aliases or invalid strings.
 */
export function ParseCanonicalUILayer(value: string): ParsedUILayer | null {
    const match = CANONICAL_UI_LAYER_PATTERN.exec(value);
    if (!match || !VALID_LAYER_SET.has(value) || LEGACY_LAYERS.includes(value as LegacyUILayer)) {
        return null;
    }
    return {
        Level: Number(match[1]) as 0 | 1 | 2 | 3 | 4 | 5,
        Suffix: match[2] as '' | 'A' | 'R' | 'RN' | 'S',
        Raw: value as CanonicalUILayer,
    };
}

/** Returns true if `value` is a recognized canonical or legacy UI layer string. */
export function IsValidUILayer(value: string): value is UILayer {
    return VALID_LAYER_SET.has(value);
}

type ModuleRule = [RegExp, string];
type SymbolRule = [string, string];
type PatternRule = [RegExp, string, string];

const BAN_ANGULAR_ALL: ModuleRule = [
    /^@angular\//,
    'this layer must not import Angular packages',
];
const BAN_ANGULAR_RUNTIME: ModuleRule = [
    /^@angular\//,
    'L0 runtime code must be pure TypeScript — importable from Node, a worker, or a non-Angular host',
];
const BAN_REACT: ModuleRule = [
    /^react($|\/)/,
    'this layer must not import React',
];
const BAN_REACT_DOM: ModuleRule = [
    /^react-dom($|\/)/,
    'this layer must not import react-dom',
];
const BAN_REACT_NATIVE: ModuleRule = [
    /^react-native($|\/)/,
    'this layer must not import react-native',
];
const BAN_SVELTE: ModuleRule = [
    /^svelte($|\/)/,
    'this layer must not import Svelte',
];
const BAN_MJ_CORE: ModuleRule = [
    /^@memberjunction\/core($|-)/,
    'L0/L1 standalone code must have zero MemberJunction core dependencies',
];
const BAN_MJ_CORE_ENTITIES: ModuleRule = [
    /^@memberjunction\/core-entities($|\/)/,
    'L0/L1 standalone code must have zero MemberJunction core-entities dependencies',
];
const BAN_MJ_GLOBAL: ModuleRule = [
    /^@memberjunction\/global($|\/)/,
    'L0 pure core must have zero @memberjunction/global dependency',
];
const BAN_MJ_NG_BASE: ModuleRule = [
    /^@memberjunction\/ng-base-/,
    'L1A standalone Angular widgets must not import MJ base packages',
];
const BAN_ANGULAR_ROUTER: ModuleRule = [
    /^@angular\/router($|\/)/,
    'widgets and composites must not route — emit an event and let the host decide',
];
const BAN_NG_SHARED: ModuleRule = [
    /^@memberjunction\/ng-shared($|\/)/,
    'ng-shared is Explorer shell chrome (NavigationService / BaseResourceComponent)',
];
const BAN_NG_EXPLORER: ModuleRule = [
    /^@memberjunction\/ng-explorer/,
    'Explorer packages are shell/surface layer — a reusable widget cannot import one',
];

const WIDGET_FORBIDDEN_SYMBOLS: SymbolRule[] = [
    ['Router', 'routing belongs to the host'],
    ['ActivatedRoute', 'routing belongs to the host'],
    ['NavigationEnd', 'routing belongs to the host'],
    ['RouterModule', 'routing belongs to the host'],
    ['NavigationService', 'navigation is L4 surface — emit an intent event instead'],
    ['SharedService', 'SharedService is Explorer chrome — emit a notification event instead'],
    ['BaseResourceComponent', 'a resource component IS an Explorer surface — that class belongs in L4A'],
    ['BaseDashboard', 'a dashboard IS an Explorer surface — that class belongs in L4A'],
];

const SURFACE_FORBIDDEN_SYMBOLS: SymbolRule[] = [
    ['Router', 'use NavigationService — Router desyncs the shell tab state from the URL'],
    ['ActivatedRoute', 'use GetQueryParams() / OnQueryParamsChanged()'],
    ['NavigationEnd', 'the shell owns URL sync — never subscribe to Router events'],
];

/**
 * Source constructs a layer may never contain.
 *
 * Note the `\(\s*\)` — only the ZERO-ARGUMENT form is a violation. `new RunView(provider)` passes
 * a provider explicitly and is correct.
 */
const GLOBAL_PROVIDER_PATTERNS: PatternRule[] = [
    [/\bnew\s+RunViews?\s*\(\s*\)/, 'new RunView()', 'binds the global provider — use RunView.FromMetadataProvider(this.ProviderToUse)'],
    [/\bnew\s+RunQuery\s*\(\s*\)/, 'new RunQuery()', 'binds the global provider — use this.RunQueryToUse'],
    [/\bnew\s+Metadata\s*\(\s*\)/, 'new Metadata()', 'binds the global provider — use this.ProviderToUse'], // global-provider-ok: this is the pattern TABLE (a documentation string), not a call site
];

/** Module specifiers a layer may never import, with the reason shown on failure. */
const FORBIDDEN_MODULES: Record<UILayer, ModuleRule[]> = {
    // Legacy aliases (exact pre-S2 behavior preserved)
    runtime: [BAN_ANGULAR_RUNTIME],
    widgets: [BAN_ANGULAR_ROUTER, BAN_NG_SHARED, BAN_NG_EXPLORER],
    surface: [],
    shell: [],

    // L0: Zero framework, zero MJ core/entities/global
    L0: [BAN_ANGULAR_ALL, BAN_REACT, BAN_REACT_DOM, BAN_REACT_NATIVE, BAN_SVELTE, BAN_MJ_CORE, BAN_MJ_CORE_ENTITIES, BAN_MJ_GLOBAL],

    // L1: Standalone widgets — zero MJ core/entities
    L1: [BAN_ANGULAR_ALL, BAN_REACT, BAN_REACT_DOM, BAN_REACT_NATIVE, BAN_SVELTE, BAN_MJ_CORE, BAN_MJ_CORE_ENTITIES],
    L1A: [BAN_REACT, BAN_REACT_DOM, BAN_REACT_NATIVE, BAN_SVELTE, BAN_MJ_CORE, BAN_MJ_CORE_ENTITIES, BAN_MJ_NG_BASE, BAN_ANGULAR_ROUTER, BAN_NG_SHARED, BAN_NG_EXPLORER],
    L1R: [BAN_ANGULAR_ALL, BAN_SVELTE, BAN_MJ_CORE, BAN_MJ_CORE_ENTITIES],
    L1RN: [BAN_ANGULAR_ALL, BAN_SVELTE, BAN_MJ_CORE, BAN_MJ_CORE_ENTITIES],
    L1S: [BAN_ANGULAR_ALL, BAN_REACT, BAN_REACT_DOM, BAN_REACT_NATIVE, BAN_MJ_CORE, BAN_MJ_CORE_ENTITIES],

    // L2: MJ-aware generic display — zero Explorer/Router
    L2: [BAN_ANGULAR_ALL, BAN_REACT, BAN_REACT_DOM, BAN_REACT_NATIVE, BAN_SVELTE],
    L2A: [BAN_REACT, BAN_REACT_DOM, BAN_REACT_NATIVE, BAN_SVELTE, BAN_ANGULAR_ROUTER, BAN_NG_SHARED, BAN_NG_EXPLORER],
    L2R: [BAN_ANGULAR_ALL, BAN_SVELTE],
    L2RN: [BAN_ANGULAR_ALL, BAN_SVELTE],
    L2S: [BAN_ANGULAR_ALL, BAN_REACT, BAN_REACT_DOM, BAN_REACT_NATIVE],

    // L3: Source-bound & domain composites — Router-free
    L3: [BAN_ANGULAR_ALL, BAN_REACT, BAN_REACT_DOM, BAN_REACT_NATIVE, BAN_SVELTE],
    L3A: [BAN_SVELTE, BAN_ANGULAR_ROUTER, BAN_NG_SHARED, BAN_NG_EXPLORER],
    L3R: [BAN_ANGULAR_ALL, BAN_SVELTE],
    L3RN: [BAN_ANGULAR_ALL, BAN_SVELTE],
    L3S: [BAN_ANGULAR_ALL, BAN_REACT, BAN_REACT_DOM, BAN_REACT_NATIVE],

    // L4: Explorer/app surfaces — imperative Router banned via symbols, NavigationService allowed
    L4A: [],
    L4R: [],
    L4S: [],

    // L5: Host apps / shell — Router allowed
    L5A: [],
    L5R: [],
    L5RN: [],
    L5S: [],
};

/** Imported symbol names a layer may never bind, whatever module they came from. */
const FORBIDDEN_SYMBOLS: Record<UILayer, SymbolRule[]> = {
    runtime: [],
    widgets: WIDGET_FORBIDDEN_SYMBOLS,
    surface: SURFACE_FORBIDDEN_SYMBOLS,
    shell: [],

    L0: [],
    L1: [],
    L1A: WIDGET_FORBIDDEN_SYMBOLS,
    L1R: [],
    L1RN: [],
    L1S: [],
    L2: [],
    L2A: WIDGET_FORBIDDEN_SYMBOLS,
    L2R: [],
    L2RN: [],
    L2S: [],
    L3: [],
    L3A: WIDGET_FORBIDDEN_SYMBOLS,
    L3R: [],
    L3RN: [],
    L3S: [],
    L4A: SURFACE_FORBIDDEN_SYMBOLS,
    L4R: SURFACE_FORBIDDEN_SYMBOLS,
    L4S: SURFACE_FORBIDDEN_SYMBOLS,
    L5A: [],
    L5R: [],
    L5RN: [],
    L5S: [],
};

/** Source regex constructs a layer may never contain. */
const FORBIDDEN_PATTERNS: Record<UILayer, PatternRule[]> = {
    runtime: [],
    widgets: GLOBAL_PROVIDER_PATTERNS,
    surface: [],
    shell: [],

    L0: [],
    L1: [],
    L1A: GLOBAL_PROVIDER_PATTERNS,
    L1R: [],
    L1RN: [],
    L1S: [],
    L2: [],
    L2A: GLOBAL_PROVIDER_PATTERNS,
    L2R: [],
    L2RN: [],
    L2S: [],
    L3: [],
    L3A: GLOBAL_PROVIDER_PATTERNS,
    L3R: [],
    L3RN: [],
    L3S: [],
    L4A: [],
    L4R: [],
    L4S: [],
    L5A: [],
    L5R: [],
    L5RN: [],
    L5S: [],
};

/** Dependency specifiers a layer may never declare. The manifest half of the module ban. */
const FORBIDDEN_DEPS: Record<UILayer, RegExp[]> = Object.fromEntries(
    VALID_LAYERS.map((layer) => [layer, FORBIDDEN_MODULES[layer].map(([pattern]) => pattern)]),
) as Record<UILayer, RegExp[]>;

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', '.git', '.angular', 'coverage', 'generated']);
const ALLOW_MARKER = 'mj-ui-layers-allow';

// ─────────────────────────────────────────────────────────────────────────────
// Source analysis
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Blank out `//` and block comments, preserving every newline so line numbers still line up.
 */
export function StripComments(source: string): string {
    let out = '';
    let index = 0;
    while (index < source.length) {
        const two = source.slice(index, index + 2);
        if (two === '//') {
            const end = source.indexOf('\n', index);
            const stop = end === -1 ? source.length : end;
            out += ' '.repeat(stop - index);
            index = stop;
        } else if (two === '/*') {
            const end = source.indexOf('*/', index + 2);
            const stop = end === -1 ? source.length : end + 2;
            out += source.slice(index, stop).replace(/[^\n]/g, ' ');
            index = stop;
        } else {
            out += source[index];
            index++;
        }
    }
    return out;
}

/** One import/export-from occurrence. */
export interface ImportRecord {
    Specifier: string;
    Names: string[];
    Line: number;
}

/**
 * Extract every import/export-from specifier with the names it binds and its 1-based line.
 */
export function ParseImports(source: string): ImportRecord[] {
    const results: ImportRecord[] = [];
    const re =
        /(?:^|\n)[ \t]*(?:import\b(?:\s+type\b)?(?:\s*(?:([A-Za-z_$][\w$]*(?:\s*,\s*(?:\*\s*as\s+[A-Za-z_$][\w$]*|\{[^};]*\}))?|\*\s*as\s+[A-Za-z_$][\w$]*|\{[^};]*\})\s*from\s*)|\s*)|export\b(?:\s+type\b)?\s*(\*(?:\s*as\s+[A-Za-z_$][\w$]*)?|\{[^};]*\})\s*from\s*)['"]([^'"]+)['"]/g;
    let match: RegExpExecArray | null;
    while ((match = re.exec(source)) !== null) {
        const full = match[0];
        const clause = match[1] ?? match[2] ?? '';
        const specifier = match[3];
        const line = source.slice(0, match.index + full.indexOf(specifier)).split('\n').length;
        const names: string[] = [];
        const openBrace = clause.indexOf('{');
        const closeBrace = openBrace >= 0 ? clause.indexOf('}', openBrace + 1) : -1;
        if (openBrace >= 0 && closeBrace > openBrace) {
            for (const raw of clause.slice(openBrace + 1, closeBrace).split(',')) {
                const name = raw.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
                if (name) names.push(name);
            }
        }
        const withoutBraced =
            openBrace >= 0 && closeBrace > openBrace
                ? clause.slice(0, openBrace) + clause.slice(closeBrace + 1)
                : clause;
        const defaultOrNamespace = withoutBraced
            .replace(/^type\s+/, '')
            .trim()
            .replace(/,$/, '')
            .trim();
        if (defaultOrNamespace && !defaultOrNamespace.startsWith('*')) names.push(defaultOrNamespace);
        results.push({ Specifier: specifier, Names: names, Line: line });
    }
    return results;
}

/**
 * Does the given 1-based line carry a reviewed-exception marker, on itself or the line above?
 */
export function IsAllowed(lines: string[], lineNumber: number): boolean {
    return HasMarkerNear(lines, lineNumber, ALLOW_MARKER);
}

// ─────────────────────────────────────────────────────────────────────────────
// Filesystem walk & package.json parsing
// ─────────────────────────────────────────────────────────────────────────────

const findPackageDirs = (root: string): string[] => FindPackageDirs(root, { SkipDirs: SKIP_DIRS });

const findSourceFiles = (packageDir: string): string[] =>
    FindSourceFiles(packageDir, { SkipDirs: SKIP_DIRS, Extensions: SOURCE_EXTENSIONS });

interface PackageManifest {
    name?: string;
    mjUILayer?: unknown;
    mjUILayerExports?: unknown;
    exports?: unknown;
    dependencies?: Record<string, string>;
    peerDependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
}

interface ExportLayerBinding {
    SubpathKey: string;
    Layer: UILayer;
    TargetDir: string;
}

interface ParsedPackageLayerInfo {
    Name: string;
    Layer: UILayer | null | undefined;
    RawLayer: unknown;
    HasExportMap: boolean;
    ExportBindings: ExportLayerBinding[];
    ExportErrors: string[];
    Manifest: PackageManifest;
}

function extractExportTargetString(entry: unknown): string | null {
    if (typeof entry === 'string') {
        return entry;
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        return null;
    }
    const obj = entry as Record<string, unknown>;
    for (const key of ['import', 'default', 'types', 'module', 'require']) {
        const candidate = extractExportTargetString(obj[key]);
        if (candidate) return candidate;
    }
    return null;
}

function resolveTargetSourceDir(packageDir: string, subpathKey: string, exportsField: unknown): { Dir: string | null; Error?: string } {
    if (subpathKey !== '.' && !subpathKey.startsWith('./')) {
        return { Dir: null, Error: `mjUILayerExports key "${subpathKey}" must be "." or start with "./"` };
    }
    if (subpathKey.includes('..')) {
        return { Dir: null, Error: `mjUILayerExports key "${subpathKey}" must not contain parent path traversal ("..")` };
    }

    const exportsObj =
        exportsField && typeof exportsField === 'object' && !Array.isArray(exportsField)
            ? (exportsField as Record<string, unknown>)
            : null;

    if (exportsObj && Object.keys(exportsObj).length > 0 && !(subpathKey in exportsObj)) {
        return {
            Dir: null,
            Error: `mjUILayerExports key "${subpathKey}" is not declared in package.json "exports"`,
        };
    }

    const rawTarget = exportsObj ? extractExportTargetString(exportsObj[subpathKey]) : null;
    const mappedCandidate = rawTarget ? mapExportTargetToSourcePath(packageDir, rawTarget) : null;
    if (mappedCandidate) {
        return { Dir: mappedCandidate };
    }

    const fallbackRelative = subpathKey === '.' ? 'src' : join('src', subpathKey.slice(2));
    const fallbackDir = resolve(packageDir, fallbackRelative);
    if (existsSync(fallbackDir)) {
        return { Dir: fallbackDir };
    }

    return {
        Dir: null,
        Error: `mjUILayerExports key "${subpathKey}" does not map to an existing source directory (${fallbackRelative})`,
    };
}

function mapExportTargetToSourcePath(packageDir: string, target: string): string | null {
    const cleaned = target.replace(/^\.\//, '');
    const srcRelative = cleaned.startsWith('dist/')
        ? `src/${cleaned.slice('dist/'.length)}`
        : cleaned.startsWith('src/')
          ? cleaned
          : null;
    if (!srcRelative) {
        return null;
    }

    const withoutExt = srcRelative.replace(/\.d\.[mc]?ts$/, '').replace(/\.[mc]?[jt]sx?$/, '');
    const dirCandidate = resolve(packageDir, withoutExt);
    if (existsSync(dirCandidate) && statSync(dirCandidate).isDirectory()) {
        return dirCandidate;
    }

    const parentDir = dirname(dirCandidate);
    if (existsSync(parentDir) && statSync(parentDir).isDirectory()) {
        return parentDir;
    }
    return null;
}

function parseLayerExports(
    packageDir: string,
    manifest: PackageManifest,
): { Bindings: ExportLayerBinding[]; Errors: string[] } {
    const bindings: ExportLayerBinding[] = [];
    const errors: string[] = [];
    const rawMap = manifest.mjUILayerExports;

    if (!rawMap || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
        errors.push('mjUILayerExports must be a JSON object mapping export subpaths to valid UI layers');
        return { Bindings: bindings, Errors: errors };
    }

    for (const [subpathKey, rawLayer] of Object.entries(rawMap as Record<string, unknown>)) {
        if (typeof rawLayer !== 'string' || !IsValidUILayer(rawLayer)) {
            errors.push(
                `mjUILayerExports["${subpathKey}"] has invalid layer "${String(rawLayer)}" — expected one of ${VALID_LAYERS.join(' | ')}`,
            );
            continue;
        }
        const resolved = resolveTargetSourceDir(packageDir, subpathKey, manifest.exports);
        if (!resolved.Dir) {
            errors.push(resolved.Error ?? `mjUILayerExports["${subpathKey}"] could not be resolved to a source directory`);
            continue;
        }
        bindings.push({ SubpathKey: subpathKey, Layer: rawLayer, TargetDir: resolved.Dir });
    }

    return { Bindings: bindings, Errors: errors };
}

function readPackageLayerInfo(packageDir: string): ParsedPackageLayerInfo | null {
    try {
        const manifest = JSON.parse(readFileSync(join(packageDir, 'package.json'), 'utf8')) as PackageManifest;
        const rawLayer = manifest.mjUILayer;
        const layer =
            rawLayer === undefined
                ? undefined
                : typeof rawLayer === 'string' && IsValidUILayer(rawLayer)
                  ? rawLayer
                  : null;
        const hasExportMap = manifest.mjUILayerExports !== undefined;
        const parsedExports = hasExportMap
            ? parseLayerExports(packageDir, manifest)
            : { Bindings: [], Errors: [] };

        return {
            Name: manifest.name ?? packageDir,
            Layer: layer,
            RawLayer: rawLayer,
            HasExportMap: hasExportMap,
            ExportBindings: parsedExports.Bindings,
            ExportErrors: parsedExports.Errors,
            Manifest: manifest,
        };
    } catch {
        return null;
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// The check
// ─────────────────────────────────────────────────────────────────────────────

function resolveFileLayer(
    filePath: string,
    defaultLayer: UILayer | undefined,
    exportBindings: ExportLayerBinding[],
): { Layer: UILayer; ScopeLabel?: string } | null {
    const normalizedFile = resolve(filePath);
    let bestMatch: ExportLayerBinding | null = null;
    for (const binding of exportBindings) {
        const normalizedTarget = resolve(binding.TargetDir);
        const matches =
            normalizedFile === normalizedTarget ||
            normalizedFile.startsWith(`${normalizedTarget}/`) ||
            normalizedFile.startsWith(`${normalizedTarget}\\`);
        if (matches && (!bestMatch || normalizedTarget.length > resolve(bestMatch.TargetDir).length)) {
            bestMatch = binding;
        }
    }
    if (bestMatch) {
        return { Layer: bestMatch.Layer, ScopeLabel: `export "${bestMatch.SubpathKey}" (${bestMatch.Layer})` };
    }
    return defaultLayer ? { Layer: defaultLayer } : null;
}

function checkFileForLayer(
    file: string,
    layer: UILayer,
    scopeLabel: string | undefined,
    repoRoot: string,
    packageName: string,
    excusedSpecifiers: Set<string>,
): Violation[] {
    const violations: Violation[] = [];
    const prefix = scopeLabel ? `[${scopeLabel}] ` : '';
    const add = (line: number, message: string): void => {
        violations.push({ File: relative(repoRoot, file), Line: line, Message: `${prefix}${message}`, Package: packageName });
    };

    const raw = readFileSync(file, 'utf8');
    const source = StripComments(raw);
    const lines = raw.split('\n');
    const codeLines = source.split('\n');

    for (const { Specifier, Names, Line } of ParseImports(source)) {
        if (IsAllowed(lines, Line)) {
            if (FORBIDDEN_MODULES[layer].some(([pattern]) => pattern.test(Specifier))) {
                excusedSpecifiers.add(Specifier);
            }
            continue;
        }
        for (const [pattern, reason] of FORBIDDEN_MODULES[layer]) {
            if (pattern.test(Specifier)) add(Line, `imports "${Specifier}" — ${reason}`);
        }
        for (const [symbol, reason] of FORBIDDEN_SYMBOLS[layer]) {
            if (Names.includes(symbol)) add(Line, `imports "${symbol}" — ${reason}`);
        }
    }

    for (const [pattern, label, reason] of FORBIDDEN_PATTERNS[layer]) {
        codeLines.forEach((text, index) => {
            if (pattern.test(text) && !IsAllowed(lines, index + 1)) {
                add(index + 1, `uses ${label} — ${reason}`);
            }
        });
    }

    return violations;
}

interface WorkspaceLayerRange {
    MinLevel: number;
    MaxLevel: number;
    Label: string;
}

function layerNumericLevel(layer: UILayer): number | null {
    const legacyMap: Partial<Record<UILayer, number>> = {
        runtime: 0,
        widgets: 1,
        surface: 4,
        shell: 5,
    };
    if (legacyMap[layer] !== undefined) return legacyMap[layer]!;
    const match = CANONICAL_UI_LAYER_PATTERN.exec(layer);
    return match ? Number(match[1]) : null;
}

function computeLayerRange(layers: UILayer[]): WorkspaceLayerRange | null {
    const levels = layers.map(layerNumericLevel).filter((n): n is number => n !== null);
    if (levels.length === 0) return null;
    return {
        MinLevel: Math.min(...levels),
        MaxLevel: Math.max(...levels),
        Label: layers.length === 1 ? layers[0]! : `[${layers.join(', ')}]`,
    };
}

function checkManifestDependencies(
    manifestPath: string,
    manifest: PackageManifest,
    activeLayers: UILayer[],
    excusedSpecifiers: Set<string>,
    repoRoot: string,
    packageName: string,
    workspaceLayerIndex: ReadonlyMap<string, WorkspaceLayerRange>,
): Violation[] {
    if (activeLayers.length === 0) return [];
    const violations: Violation[] = [];
    const declared = { ...(manifest.dependencies ?? {}), ...(manifest.peerDependencies ?? {}) };
    const consumerRange = computeLayerRange(activeLayers);

    for (const dep of Object.keys(declared)) {
        const forbiddenByAll = activeLayers.every((layer) => FORBIDDEN_DEPS[layer].some((pattern) => pattern.test(dep)));
        if (forbiddenByAll) {
            const backsExcusedImport = [...excusedSpecifiers].some((s) => s === dep || s.startsWith(`${dep}/`));
            if (!backsExcusedImport) {
                const label = activeLayers.length === 1 ? `"${activeLayers[0]}"` : `[${activeLayers.join(', ')}]`;
                violations.push({
                    File: relative(repoRoot, manifestPath),
                    Line: 0,
                    Message: `declares "${dep}" — a ${label} package must not depend on it`,
                    Package: packageName,
                });
            }
        }
    }

    // Enforce downward-only layer direction on direct runtime dependencies (mjUILayerExports-aware)
    if (consumerRange) {
        for (const dep of Object.keys(manifest.dependencies ?? {})) {
            const targetRange = workspaceLayerIndex.get(dep);
            if (!targetRange) continue;
            if (targetRange.MinLevel > consumerRange.MaxLevel) {
                violations.push({
                    File: relative(repoRoot, manifestPath),
                    Line: 0,
                    Message: `declares upward layer dependency "${dep}" (${targetRange.Label}) from ${consumerRange.Label} — lower layers may only depend on equal or lower layers`,
                    Package: packageName,
                });
            }
        }
    }

    return violations;
}

/** Check one opted-in package (with optional per-subpath `mjUILayerExports` overrides). */
function checkPackage(
    packageDir: string,
    defaultLayer: UILayer | undefined,
    exportBindings: ExportLayerBinding[],
    manifest: PackageManifest,
    repoRoot: string,
    packageName: string,
    workspaceLayerIndex: ReadonlyMap<string, WorkspaceLayerRange> = new Map(),
): Violation[] {
    const violations: Violation[] = [];
    const excusedSpecifiers = new Set<string>();

    for (const file of findSourceFiles(packageDir)) {
        const resolved = resolveFileLayer(file, defaultLayer, exportBindings);
        if (!resolved) continue;
        violations.push(
            ...checkFileForLayer(file, resolved.Layer, resolved.ScopeLabel, repoRoot, packageName, excusedSpecifiers),
        );
    }

    const activeLayers: UILayer[] = [];
    if (defaultLayer) activeLayers.push(defaultLayer);
    for (const binding of exportBindings) {
        if (!activeLayers.includes(binding.Layer)) activeLayers.push(binding.Layer);
    }

    const manifestPath = join(packageDir, 'package.json');
    violations.push(
        ...checkManifestDependencies(manifestPath, manifest, activeLayers, excusedSpecifiers, repoRoot, packageName, workspaceLayerIndex),
    );
    return violations;
}

const DIRECT_EXPORT_CONTROLLER_RE =
    /\bexport\s+(?:default\s+)?(abstract\s+)?class\s+([A-Za-z_$][\w$]*Controller)\b/g;
const CONST_CLASS_CONTROLLER_RE =
    /\bexport\s+const\s+([A-Za-z_$][\w$]*Controller)\s*(?::[^=]+)?=\s*(abstract\s+)?class\b/g;
const LOCAL_CLASS_CONTROLLER_RE =
    /(?:^|[;{}]\s*)(abstract\s+)?class\s+([A-Za-z_$][\w$]*Controller)\b/g;
const EXTENDS_CONTROLLER_RE = /\bextends\s+([A-Za-z_$][\w$]*Controller)\b/g;

function matchesAnyPrefix(repoRoot: string, packageDir: string, prefixes: readonly string[]): boolean {
    if (prefixes.length === 0) return false;
    const rel = relative(repoRoot, packageDir).split('\\').join('/');
    return prefixes.some((prefix) => rel === prefix || rel.startsWith(`${prefix}/`));
}

function isTestSourceFile(filePath: string): boolean {
    const normalized = filePath.split('\\').join('/');
    return normalized.includes('/__tests__/') || /\.(?:test|spec)\.[mc]?[jt]sx?$/.test(normalized);
}

function listDeclaredDeps(manifest: PackageManifest): string[] {
    const sections = [manifest.dependencies, manifest.peerDependencies, manifest.optionalDependencies];
    const names: string[] = [];
    for (const section of sections) {
        if (!section) continue;
        for (const dep of Object.keys(section)) {
            names.push(dep);
        }
    }
    return names;
}

function hasBareCoreLayer(info: ParsedPackageLayerInfo): boolean {
    if (info.Layer === 'L0' || info.Layer === 'L1') return true;
    return info.ExportBindings.some((b) => b.Layer === 'L0' || b.Layer === 'L1');
}

interface DeclaredL1Controller {
    ClassName: string;
    FileRel: string;
    Line: number;
    IsAbstract: boolean;
}

function collectLocalExportedNames(strippedSource: string): Set<string> {
    const exported = new Set<string>();
    const namedExportRe = /(?:^|\n)[ \t]*export\s*\{([^}]+)\}(?!\s*from\b)/g;
    let match: RegExpExecArray | null;
    while ((match = namedExportRe.exec(strippedSource)) !== null) {
        for (const raw of match[1].split(',')) {
            const trimmed = raw.trim();
            if (!trimmed || /^type\s+/.test(trimmed)) continue;
            const localName = trimmed.split(/\s+as\s+/)[0].trim();
            if (localName) exported.add(localName);
        }
    }
    const defaultExportRe = /(?:^|\n)[ \t]*export\s+default\s+([A-Za-z_$][\w$]*)\b/g;
    while ((match = defaultExportRe.exec(strippedSource)) !== null) {
        exported.add(match[1]);
    }
    return exported;
}

function findExportedL1Controllers(
    packageDir: string,
    defaultLayer: UILayer | undefined,
    exportBindings: ExportLayerBinding[],
    repoRoot: string,
): DeclaredL1Controller[] {
    const candidates: DeclaredL1Controller[] = [];
    const extendedBases = new Set<string>();

    for (const file of findSourceFiles(packageDir)) {
        if (isTestSourceFile(file)) continue;
        const resolved = resolveFileLayer(file, defaultLayer, exportBindings);
        if (!resolved || resolved.Layer !== 'L1') continue;
        const raw = readFileSync(file, 'utf8');
        const rawLines = raw.split('\n');
        const stripped = StripComments(raw);
        const strippedLines = stripped.split('\n');
        const fileRel = relative(repoRoot, file);
        const localExports = collectLocalExportedNames(stripped);
        const seenInFile = new Set<string>();

        EXTENDS_CONTROLLER_RE.lastIndex = 0;
        let extMatch: RegExpExecArray | null;
        while ((extMatch = EXTENDS_CONTROLLER_RE.exec(stripped)) !== null) {
            extendedBases.add(extMatch[1]);
        }

        const record = (className: string, lineNum: number, isAbstract: boolean): void => {
            if (seenInFile.has(className)) return;
            if (IsAllowed(rawLines, lineNum)) return;
            seenInFile.add(className);
            candidates.push({ ClassName: className, FileRel: fileRel, Line: lineNum, IsAbstract: isAbstract });
        };

        for (let i = 0; i < strippedLines.length; i++) {
            const lineText = strippedLines[i];
            const lineNum = i + 1;

            DIRECT_EXPORT_CONTROLLER_RE.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = DIRECT_EXPORT_CONTROLLER_RE.exec(lineText)) !== null) {
                record(match[2], lineNum, Boolean(match[1]));
            }

            CONST_CLASS_CONTROLLER_RE.lastIndex = 0;
            while ((match = CONST_CLASS_CONTROLLER_RE.exec(lineText)) !== null) {
                record(match[1], lineNum, Boolean(match[2]));
            }

            LOCAL_CLASS_CONTROLLER_RE.lastIndex = 0;
            while ((match = LOCAL_CLASS_CONTROLLER_RE.exec(lineText)) !== null) {
                const className = match[2];
                if (localExports.has(className)) {
                    record(className, lineNum, Boolean(match[1]));
                }
            }
        }
    }

    // Abstract base controllers extended by concrete L1 controllers in the same package are
    // internal base classes (their concrete subclasses are still checked for consumer adoption).
    return candidates.filter((c) => !(c.IsAbstract && extendedBases.has(c.ClassName)));
}

interface ValueImportBinding {
    Specifier: string;
    NamedBindings: Array<{ Imported: string; Local: string }>;
    NamespaceLocal: string | null;
    StatementText: string;
}

const VALUE_IMPORT_RE =
    /(?:^|\n)[ \t]*import\b(?!\s+type\b)(?:\s*([A-Za-z_$][\w$]*(?:\s*,\s*(?:\*\s*as\s+[A-Za-z_$][\w$]*|\{[^};]*\}))?|\*\s*as\s+[A-Za-z_$][\w$]*|\{[^};]*\})\s*from\s*)['"]([^'"]+)['"][ \t]*;?/g;

function parseValueImports(strippedSource: string): ValueImportBinding[] {
    const results: ValueImportBinding[] = [];
    VALUE_IMPORT_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = VALUE_IMPORT_RE.exec(strippedSource)) !== null) {
        const clause = match[1] ?? '';
        const specifier = match[2];
        const namedBindings: Array<{ Imported: string; Local: string }> = [];
        let namespaceLocal: string | null = null;

        const openBrace = clause.indexOf('{');
        const closeBrace = openBrace >= 0 ? clause.indexOf('}', openBrace + 1) : -1;
        if (openBrace >= 0 && closeBrace > openBrace) {
            for (const raw of clause.slice(openBrace + 1, closeBrace).split(',')) {
                const trimmed = raw.trim();
                if (!trimmed || /^type\s+/.test(trimmed)) continue;
                const parts = trimmed.split(/\s+as\s+/);
                const imported = parts[0].trim();
                const local = (parts[1] ?? parts[0]).trim();
                if (imported && local) {
                    namedBindings.push({ Imported: imported, Local: local });
                }
            }
        }

        const nsMatch = /\*\s*as\s+([A-Za-z_$][\w$]*)/.exec(clause);
        if (nsMatch) {
            namespaceLocal = nsMatch[1];
        }

        results.push({
            Specifier: specifier,
            NamedBindings: namedBindings,
            NamespaceLocal: namespaceLocal,
            StatementText: match[0],
        });
    }
    return results;
}

function escapeRegExp(literal: string): string {
    return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripFacadeAliasesForLocal(sourceWithoutImports: string, localName: string): string {
    const escaped = escapeRegExp(localName);
    return sourceWithoutImports
        .replace(
            new RegExp(
                `(?:^|\\n)[ \\t]*export\\s+(?:const|let|var)\\s+[A-Za-z_$][\\w$]*\\s*(?::[^=]+)?=\\s*${escaped}\\s*;?`,
                'g',
            ),
            '\n',
        )
        .replace(
            new RegExp(`(?:^|\\n)[ \\t]*export\\s+type\\s+[A-Za-z_$][\\w$]*\\s*=\\s*${escaped}\\s*;?`, 'g'),
            '\n',
        )
        .replace(
            new RegExp(`(?:^|\\n)[ \\t]*export\\s*\\{[^}]*\\b${escaped}\\b[^}]*\\}\\s*;?`, 'g'),
            '\n',
        )
        .replace(new RegExp(`(?:^|\\n)[ \\t]*export\\s+default\\s+${escaped}\\s*;?`, 'g'), '\n');
}

function fileUsesControllerAtRuntime(
    strippedSource: string,
    targetPackageName: string,
    className: string,
): boolean {
    const valueImports = parseValueImports(strippedSource).filter(
        (imp) => imp.Specifier === targetPackageName || imp.Specifier.startsWith(`${targetPackageName}/`),
    );
    if (valueImports.length === 0) return false;

    let body = strippedSource;
    for (const imp of valueImports) {
        body = body.replace(imp.StatementText, '\n');
    }

    for (const imp of valueImports) {
        for (const binding of imp.NamedBindings) {
            if (binding.Imported !== className) continue;
            const remaining = stripFacadeAliasesForLocal(body, binding.Local);
            if (new RegExp(`\\b${escapeRegExp(binding.Local)}\\b`).test(remaining)) {
                return true;
            }
        }
        if (imp.NamespaceLocal) {
            const memberExpr = `${escapeRegExp(imp.NamespaceLocal)}\\.${escapeRegExp(className)}\\b`;
            const remaining = body.replace(
                new RegExp(
                    `(?:^|\\n)[ \\t]*export\\s+(?:const|let|var)\\s+[A-Za-z_$][\\w$]*\\s*(?::[^=]+)?=\\s*${memberExpr}\\s*;?`,
                    'g',
                ),
                '\n',
            );
            if (new RegExp(`\\b${memberExpr}`).test(remaining)) {
                return true;
            }
        }
    }
    return false;
}

function normalizeRootPrefix(root: string): string {
    const normalized = root.split('\\').join('/');
    let end = normalized.length;
    while (end > 0 && normalized[end - 1] === '/') {
        end--;
    }
    return end === normalized.length ? normalized : normalized.slice(0, end);
}

function isRootCoveredBy(candidate: string, existingRoots: readonly string[]): boolean {
    const normCandidate = normalizeRootPrefix(candidate);
    return existingRoots.some((existing) => {
        const normExisting = normalizeRootPrefix(existing);
        return normCandidate === normExisting || normCandidate.startsWith(`${normExisting}/`);
    });
}

function checkConsumerAdoption(
    targetPackages: ReadonlyArray<{ Dir: string; Info: ParsedPackageLayerInfo }>,
    workspacePackages: ReadonlyArray<{ Dir: string; Info: ParsedPackageLayerInfo }>,
    consumerRequiredPrefixes: readonly string[],
    controllerConsumerPrefixes: readonly string[],
    repoRoot: string,
): Violation[] {
    if (consumerRequiredPrefixes.length === 0 && controllerConsumerPrefixes.length === 0) return [];
    const violations: Violation[] = [];

    // Build reverse dependency index across ALL workspace packages so narrowed Roots (e.g. packages/UI)
    // still observe real host consumers in packages/Angular, packages/React, etc.
    const consumersByPackage = new Map<string, Array<{ Dir: string; Name: string }>>();
    for (const { Dir, Info } of workspacePackages) {
        for (const dep of listDeclaredDeps(Info.Manifest)) {
            if (dep === Info.Name) continue;
            let list = consumersByPackage.get(dep);
            if (!list) {
                list = [];
                consumersByPackage.set(dep, list);
            }
            list.push({ Dir, Name: Info.Name });
        }
    }

    // Cache stripped non-test source texts per consumer package dir so each file is read once
    const consumerSourceCache = new Map<string, string[]>();
    const getConsumerSources = (consumerDir: string): string[] => {
        let cached = consumerSourceCache.get(consumerDir);
        if (!cached) {
            cached = [];
            for (const file of findSourceFiles(consumerDir)) {
                if (isTestSourceFile(file)) continue;
                cached.push(StripComments(readFileSync(file, 'utf8')));
            }
            consumerSourceCache.set(consumerDir, cached);
        }
        return cached;
    };

    for (const { Dir: packageDir, Info: info } of targetPackages) {
        const inConsumerTree =
            consumerRequiredPrefixes.length > 0 && matchesAnyPrefix(repoRoot, packageDir, consumerRequiredPrefixes);
        const checkControllersHere =
            controllerConsumerPrefixes.length > 0 &&
            (consumerRequiredPrefixes.length === 0 || inConsumerTree);
        if (!inConsumerTree && !checkControllersHere) continue;
        if (!hasBareCoreLayer(info)) continue;

        const consumers = consumersByPackage.get(info.Name) ?? [];
        if (inConsumerTree) {
            const hasSourceImport = consumers.some((consumer) =>
                getConsumerSources(consumer.Dir).some((stripped) =>
                    ParseImports(stripped).some(
                        (rec) => rec.Specifier === info.Name || rec.Specifier.startsWith(`${info.Name}/`),
                    ),
                ),
            );
            if (consumers.length === 0 || !hasSourceImport) {
                violations.push({
                    File: relative(repoRoot, join(packageDir, 'package.json')),
                    Line: 0,
                    Message:
                        consumers.length === 0
                            ? `${info.Name} declares an L0/L1 core layer under a consumer-adoption subtree, but has zero workspace consumers. True Lift-and-Shift rule: do not ship unconsumed L0/L1 packages or parallel clones.`
                            : `${info.Name} is declared in package.json dependencies, but zero non-test source files in consuming workspace packages import it. True Lift-and-Shift rule: do not ship unconsumed L0/L1 packages or parallel clones.`,
                    Package: info.Name,
                });
                continue;
            }
        }

        if (!checkControllersHere) continue;
        const validDefault = info.Layer === null ? undefined : info.Layer;
        const controllers = findExportedL1Controllers(packageDir, validDefault, info.ExportBindings, repoRoot);
        if (controllers.length === 0) continue;

        const matchingConsumerDirs = consumers
            .filter((c) => matchesAnyPrefix(repoRoot, c.Dir, controllerConsumerPrefixes))
            .map((c) => c.Dir);

        const consumerSources: string[] = [];
        for (const consumerDir of matchingConsumerDirs) {
            consumerSources.push(...getConsumerSources(consumerDir));
        }

        for (const ctrl of controllers) {
            const isMounted = consumerSources.some((stripped) =>
                fileUsesControllerAtRuntime(stripped, info.Name, ctrl.ClassName),
            );
            if (!isMounted) {
                violations.push({
                    File: ctrl.FileRel,
                    Line: ctrl.Line,
                    Message:
                        `L1 controller "${ctrl.ClassName}" in ${info.Name} has zero non-test runtime consumers in [${controllerConsumerPrefixes.join(', ')}]. ` +
                        `True Lift-and-Shift rule: mount L1 controllers from existing host consumers and delete the duplicated code in the same PR (or justify with // mj-ui-layers-allow: <reason>).`,
                    Package: info.Name,
                });
            }
        }
    }

    return violations;
}

/** The registered UI layering standard. */
export const UILayersCheck: StandardCheck = {
    Id: 'ui-layers',
    Title: 'Widgets must not import Router or MJ Explorer, and must read through ProviderToUse',
    Since: '6.0.0',
    DefaultSeverity: 'error',
    DocsUrl: 'https://github.com/MemberJunction/MJ/blob/next/guides/UI_LAYERING_GUIDE.md',
    Description:
        'Enforces the L0–L5 framework-suffix UI layering taxonomy (L0, L1/L1A/L1R/L1RN, L2/L2A/L2R/L2RN, ' +
        'L3/L3A/L3R/L3RN, L4A/L4R, L5A/L5R/L5RN) plus backward-compatible legacy aliases (runtime, widgets, ' +
        'surface, shell), optional per-subpath "mjUILayerExports" enforcement in package.json, and optional ' +
        'True Lift-and-Shift consumer adoption checks ("requireConsumerIn" / "requireControllerConsumerIn").',
    DefaultRoots: ['packages'],
    DefaultOptions: {
        requireDeclared: false,
        requireDeclaredIn: [] as string[],
        requireConsumerIn: [] as string[],
        requireControllerConsumerIn: [] as string[],
    },

    Run(context: CheckContext): CheckResult {
        const violations: Violation[] = [];
        const notes: string[] = [];
        const undeclared: Array<{ Name: string; Locked: boolean }> = [];
        let checkedCount = 0;

        const requireDeclaredAll = context.Options['requireDeclared'] === true;
        const lockedPrefixes = Array.isArray(context.Options['requireDeclaredIn'])
            ? (context.Options['requireDeclaredIn'] as unknown[]).filter((p): p is string => typeof p === 'string')
            : [];
        const consumerRequiredPrefixes = Array.isArray(context.Options['requireConsumerIn'])
            ? (context.Options['requireConsumerIn'] as unknown[]).filter((p): p is string => typeof p === 'string')
            : [];
        const controllerConsumerPrefixes = Array.isArray(context.Options['requireControllerConsumerIn'])
            ? (context.Options['requireControllerConsumerIn'] as unknown[]).filter((p): p is string => typeof p === 'string')
            : [];
        const isLocked = (packageDir: string): boolean => {
            if (requireDeclaredAll) return true;
            return matchesAnyPrefix(context.RepoRoot, packageDir, lockedPrefixes);
        };

        const discoveredPackages: Array<{ Dir: string; Info: ParsedPackageLayerInfo }> = [];
        const workspaceLayerIndex = new Map<string, WorkspaceLayerRange>();
        const seenPackageDirs = new Set<string>();
        const indexPackage = (
            packageDir: string,
            targetList: Array<{ Dir: string; Info: ParsedPackageLayerInfo }>,
        ): void => {
            if (seenPackageDirs.has(packageDir)) return;
            const info = readPackageLayerInfo(packageDir);
            if (!info) return;
            seenPackageDirs.add(packageDir);
            targetList.push({ Dir: packageDir, Info: info });
            const layers: UILayer[] = [];
            if (info.Layer) layers.push(info.Layer);
            for (const b of info.ExportBindings) {
                if (!layers.includes(b.Layer)) layers.push(b.Layer);
            }
            const range = computeLayerRange(layers);
            if (range && info.Manifest.name && !workspaceLayerIndex.has(info.Manifest.name)) {
                workspaceLayerIndex.set(info.Manifest.name, range);
            }
        };

        for (const root of context.Roots) {
            const absolute = join(context.RepoRoot, root);
            for (const packageDir of findPackageDirs(absolute)) {
                indexPackage(packageDir, discoveredPackages);
            }
        }

        const workspacePackages: Array<{ Dir: string; Info: ParsedPackageLayerInfo }> = [...discoveredPackages];
        if (consumerRequiredPrefixes.length > 0 || controllerConsumerPrefixes.length > 0) {
            const extraRoots = [...UILayersCheck.DefaultRoots, ...controllerConsumerPrefixes];
            for (const extraRoot of extraRoots) {
                if (isRootCoveredBy(extraRoot, context.Roots)) continue;
                const absolute = join(context.RepoRoot, extraRoot);
                for (const packageDir of findPackageDirs(absolute)) {
                    indexPackage(packageDir, workspacePackages);
                }
            }
        }

        for (const { Dir: packageDir, Info: info } of discoveredPackages) {
                const manifestRel = relative(context.RepoRoot, join(packageDir, 'package.json'));
                if (info.Layer === undefined && !info.HasExportMap) {
                    undeclared.push({ Name: info.Name, Locked: isLocked(packageDir) });
                    continue;
                }
                if (info.Layer === null) {
                    violations.push({
                        File: manifestRel,
                        Line: 0,
                        Message: `mjUILayer "${String(info.RawLayer)}" is not one of ${VALID_LAYERS.join(' | ')}`,
                        Package: info.Name,
                    });
                }
                for (const err of info.ExportErrors) {
                    violations.push({
                        File: manifestRel,
                        Line: 0,
                        Message: err,
                        Package: info.Name,
                    });
                }

                const validDefault = info.Layer === null ? undefined : info.Layer;
                if (validDefault || info.ExportBindings.length > 0) {
                    checkedCount++;
                    violations.push(
                        ...checkPackage(
                            packageDir,
                            validDefault,
                            info.ExportBindings,
                            info.Manifest,
                            context.RepoRoot,
                            info.Name,
                            workspaceLayerIndex,
                        ),
                    );
                }
        }

        violations.push(
            ...checkConsumerAdoption(
                discoveredPackages,
                workspacePackages,
                consumerRequiredPrefixes,
                controllerConsumerPrefixes,
                context.RepoRoot,
            ),
        );

        const lockedUndeclared = undeclared
            .filter((u) => u.Locked)
            .map((u) => u.Name)
            .sort();
        for (const name of lockedUndeclared) {
            violations.push({
                File: 'package.json',
                Line: 0,
                Message:
                    `${name} has no "mjUILayer" declaration and sits in a locked tree. ` +
                    `Add "mjUILayer": "${VALID_LAYERS.join('" | "')}" to its package.json.`,
                Package: name,
            });
        }

        const skipped = undeclared.length - lockedUndeclared.length;
        notes.push(
            `${checkedCount} package(s) checked; ${lockedUndeclared.length} undeclared in a locked tree; ` +
                `${skipped} undeclared elsewhere and skipped`,
        );
        return { Violations: violations, Notes: notes };
    },
};

// ─────────────────────────────────────────────────────────────────────────────
// Adoption support
// ─────────────────────────────────────────────────────────────────────────────

/** A package that has not yet declared a layer, and whether it would pass if it did. */
export interface UndeclaredPackage {
    Dir: string;
    Name: string;
    /**
     * Layers this package could honestly claim, strictest-first, never including `shell` / `L5*`.
     */
    WouldPassAs: UILayer[];
}

const AUTO_ASSIGNABLE_LAYERS: UILayer[] = ['runtime', 'widgets', 'surface'];

/**
 * Find packages with no `mjUILayer` and work out which legacy layers they could honestly claim.
 */
export function ProbeUndeclaredPackages(repoRoot: string, roots: string[]): UndeclaredPackage[] {
    const results: UndeclaredPackage[] = [];
    for (const root of roots) {
        for (const packageDir of findPackageDirs(join(repoRoot, root))) {
            const info = readPackageLayerInfo(packageDir);
            if (!info || info.Layer !== undefined || info.HasExportMap) continue;
            const wouldPassAs = AUTO_ASSIGNABLE_LAYERS.filter(
                (layer) => checkPackage(packageDir, layer, [], info.Manifest, repoRoot, info.Name).length === 0,
            );
            results.push({ Dir: packageDir, Name: info.Name, WouldPassAs: wouldPassAs });
        }
    }
    return results;
}

/** Write `mjUILayer` into a package's manifest, preserving formatting as best as JSON allows. */
export function DeclareLayer(packageDir: string, layer: UILayer): void {
    const path = join(packageDir, 'package.json');
    const manifest = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;
    manifest['mjUILayer'] = layer;
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
}
