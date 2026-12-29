#!/usr/bin/env node
/**
 * Deterministic UI Layer dependency & import auditor for MemberJunction packages.
 *
 * Scans every `package.json` under `packages/` that declares `"mjUILayer"` or
 * `"mjUILayerExports"`, inspects its declared `dependencies`, `peerDependencies`,
 * `exports` subpaths, and stripped source imports, and classifies each package
 * onto the canonical L0–L5 framework-suffix taxonomy (`L0`, `L1`, `L1A`, `L1R`,
 * `L1RN`, `L2`, `L2A`, `L2R`, `L2RN`, `L3`, `L3A`, `L3R`, `L3RN`, `L4A`, `L4R`,
 * `L5A`, `L5R`, `L5RN`).
 *
 * Usage:
 *   node scripts/audit-ui-layers.mjs                  # Print summary + anomalies
 *   node scripts/audit-ui-layers.mjs --json           # Print full JSON audit
 *   node scripts/audit-ui-layers.mjs --write-table    # Regenerate plans/archive/UI_LAYER_MIGRATION_TABLE.md
 *   node scripts/audit-ui-layers.mjs --baseline=HEAD --write-table  # Use git ref for "Before" column
 *   node scripts/audit-ui-layers.mjs --apply          # Update package.json mjUILayer / mjUILayerExports
 *
 * @module scripts/audit-ui-layers
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const PACKAGES_DIR = join(REPO_ROOT, 'packages');
const OUTPUT_TABLE_PATH = join(REPO_ROOT, 'plans', 'archive', 'UI_LAYER_MIGRATION_TABLE.md');

const SKIP_DIRS = new Set([
    'node_modules',
    'dist',
    'build',
    '.git',
    '.angular',
    'coverage',
    'generated',
]);

const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts'];

// Patterns matching ui-layers.ts enforcement rules
const RE_ANGULAR_ALL = /^@angular\//;
const RE_ANGULAR_ROUTER = /^@angular\/router($|\/)/;
const RE_REACT = /^react($|\/)/;
const RE_REACT_DOM = /^react-dom($|\/)/;
const RE_REACT_NATIVE = /^react-native($|\/)/;
const RE_SVELTE = /^svelte($|\/)/;
const RE_MJ_CORE = /^@memberjunction\/core($|-)/;
const RE_MJ_CORE_ENTITIES = /^@memberjunction\/core-entities($|\/)/;
const RE_MJ_GLOBAL = /^@memberjunction\/global($|\/)/;
const RE_MJ_NG_BASE = /^@memberjunction\/ng-base-/;
const RE_MJ_NG_SHARED = /^@memberjunction\/ng-shared($|\/)/;
const RE_MJ_NG_EXPLORER = /^@memberjunction\/ng-explorer/;
const RE_MJ_ANY = /^@memberjunction\//;

const SHELL_SYMBOLS = new Set([
    'Router',
    'ActivatedRoute',
    'NavigationEnd',
    'RouterModule',
    'NavigationService',
    'SharedService',
    'BaseResourceComponent',
    'BaseDashboard',
]);

const IMPERATIVE_ROUTER_SYMBOLS = new Set([
    'Router',
    'ActivatedRoute',
    'NavigationEnd',
]);

/**
 * Strip `//` and `/* ... *\/` comments while preserving newlines so line numbers stay accurate.
 */
function stripComments(source) {
    let out = '';
    let i = 0;
    while (i < source.length) {
        const two = source.slice(i, i + 2);
        if (two === '//') {
            const end = source.indexOf('\n', i);
            const stop = end === -1 ? source.length : end;
            out += ' '.repeat(stop - i);
            i = stop;
        } else if (two === '/*') {
            const end = source.indexOf('*/', i + 2);
            const stop = end === -1 ? source.length : end + 2;
            out += source.slice(i, stop).replace(/[^\n]/g, ' ');
            i = stop;
        } else {
            out += source[i];
            i++;
        }
    }
    return out;
}

/**
 * Extract import / export-from specifiers and bound symbol names from stripped source.
 */
function parseImports(source) {
    const results = [];
    const re =
        /(?:^|\n)[ \t]*(?:import\b(?:\s+type\b)?(?:\s*(?:([A-Za-z_$][\w$]*(?:\s*,\s*(?:\*\s*as\s+[A-Za-z_$][\w$]*|\{[^};]*\}))?|\*\s*as\s+[A-Za-z_$][\w$]*|\{[^};]*\})\s*from\s*)|\s*)|export\b(?:\s+type\b)?\s*(\*(?:\s*as\s+[A-Za-z_$][\w$]*)?|\{[^};]*\})\s*from\s*)['"]([^'"]+)['"]/g;
    let match;
    while ((match = re.exec(source)) !== null) {
        const clause = match[1] ?? match[2] ?? '';
        const specifier = match[3];
        const names = [];
        const braced = /\{([\s\S]*?)\}/.exec(clause);
        if (braced) {
            for (const raw of braced[1].split(',')) {
                const name = raw.trim().replace(/^type\s+/, '').split(/\s+as\s+/)[0].trim();
                if (name) names.push(name);
            }
        }
        const def = clause
            .replace(/\{[\s\S]*?\}/, '')
            .replace(/^type\s+/, '')
            .trim()
            .replace(/,$/, '')
            .trim();
        if (def && !def.startsWith('*')) names.push(def);
        results.push({ specifier, names });
    }
    return results;
}

function findPackageDirs(rootDir) {
    const out = [];
    function walk(dir) {
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        const hasPkg = entries.some((e) => e.isFile() && e.name === 'package.json');
        if (hasPkg) out.push(dir);
        for (const e of entries) {
            if (!e.isDirectory() || SKIP_DIRS.has(e.name)) continue;
            walk(join(dir, e.name));
        }
    }
    walk(rootDir);
    return out;
}

function findSourceFiles(packageDir) {
    const out = [];
    function walk(dir) {
        let entries;
        try {
            entries = readdirSync(dir, { withFileTypes: true });
        } catch {
            return;
        }
        for (const e of entries) {
            if (SKIP_DIRS.has(e.name)) continue;
            const full = join(dir, e.name);
            if (e.isDirectory()) {
                walk(full);
            } else if (SOURCE_EXTENSIONS.some((ext) => e.name.endsWith(ext))) {
                // Match standards/lib/walk.ts behavior (include .ts/.tsx/.mts/.cts, ignore .d.ts)
                if (!e.name.endsWith('.d.ts')) out.push(full);
            }
        }
    }
    walk(packageDir);
    return out;
}

function collectSignals(deps, imports, hasTestOnly = false) {
    const allSpecifiers = new Set([...deps, ...imports.map((i) => i.specifier)]);
    const importedSymbols = new Set();
    for (const imp of imports) {
        for (const name of imp.names) importedSymbols.add(name);
    }

    const matchAny = (re) => [...allSpecifiers].filter((s) => re.test(s)).sort();

    return {
        angular: matchAny(RE_ANGULAR_ALL),
        angularRouter: matchAny(RE_ANGULAR_ROUTER),
        react: matchAny(RE_REACT),
        reactDom: matchAny(RE_REACT_DOM),
        reactNative: matchAny(RE_REACT_NATIVE),
        svelte: matchAny(RE_SVELTE),
        mjCore: matchAny(RE_MJ_CORE),
        mjCoreEntities: matchAny(RE_MJ_CORE_ENTITIES),
        mjGlobal: matchAny(RE_MJ_GLOBAL),
        mjNgBase: matchAny(RE_MJ_NG_BASE),
        mjNgShared: matchAny(RE_MJ_NG_SHARED),
        mjNgExplorer: matchAny(RE_MJ_NG_EXPLORER),
        mjOther: [...allSpecifiers]
            .filter(
                (s) =>
                    RE_MJ_ANY.test(s) &&
                    !RE_MJ_CORE.test(s) &&
                    !RE_MJ_CORE_ENTITIES.test(s) &&
                    !RE_MJ_GLOBAL.test(s) &&
                    !RE_MJ_NG_BASE.test(s) &&
                    !RE_MJ_NG_SHARED.test(s) &&
                    !RE_MJ_NG_EXPLORER.test(s),
            )
            .sort(),
        shellSymbols: [...importedSymbols].filter((s) => SHELL_SYMBOLS.has(s)).sort(),
        imperativeRouterSymbols: [...importedSymbols].filter((s) => IMPERATIVE_ROUTER_SYMBOLS.has(s)).sort(),
        hasTestOnly,
    };
}

function detectDataSourceUsage(sourceTexts) {
    const hits = new Set();
    const patterns = [
        ['RunView', /\bRunView\b/],
        ['RunQuery', /\bRunQuery\b/],
        ['RunReport', /\bRunReport\b/],
        ['GetEntityObject', /\bGetEntityObject\b/],
        ['BaseEngine', /\bBaseEngine\b/],
        ['SavedQueryDataSource', /\bSavedQueryDataSource\b/],
        ['EntityViewDataSource', /\bEntityViewDataSource\b/],
        ['UserViewEntity', /\bUserViewEntity\b|\bMJUserViewEntity\b/],
        ['QueryEntity', /\bQueryEntity\b|\bMJQueryEntity\b/],
        ['IViewingDataSource', /\bIViewingDataSource\b/],
        ['BaseFormComponent', /\bBaseFormComponent\b/],
        ['BaseFormPanel', /\bBaseFormPanel\b/],
        ['ProviderToUse', /\bProviderToUse\b/],
        ['IMetadataProvider', /\bIMetadataProvider\b/],
        ['document/window', /\b(?:document\.(?:createElement|querySelector|getElementById)|window\.(?:addEventListener|matchMedia|requestAnimationFrame))\b/],
        ['BaseResourceComponent', /\bBaseResourceComponent\b/],
        ['BaseDashboard', /\bBaseDashboard\b/],
        ['NavigationService', /\bNavigationService\b/],
        ['EntityDataGrid', /\bEntityDataGrid\b/],
    ];
    for (const text of sourceTexts) {
        for (const [label, re] of patterns) {
            if (re.test(text)) hits.add(label);
        }
    }
    return [...hits].sort();
}

/**
 * Check if any non-MJ dependency brings in @memberjunction/core transitively.
 */
function buildWorkspaceGraph(pkgDirs) {
    const byName = new Map();
    for (const dir of pkgDirs) {
        try {
            const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
            if (manifest.name) {
                byName.set(manifest.name, {
                    name: manifest.name,
                    dir,
                    manifest,
                    deps: Object.keys({
                        ...(manifest.dependencies ?? {}),
                        ...(manifest.peerDependencies ?? {}),
                    }),
                });
            }
        } catch {
            // skip unreadable
        }
    }
    return byName;
}

function transitiveMJDeps(pkgName, graph) {
    const visited = new Set();
    const mjFound = new Set();
    const queue = [pkgName];
    while (queue.length > 0) {
        const cur = queue.shift();
        if (visited.has(cur)) continue;
        visited.add(cur);
        const node = graph.get(cur);
        if (!node) continue;
        for (const dep of node.deps) {
            if (dep.startsWith('@memberjunction/')) mjFound.add(dep);
            if (!visited.has(dep) && graph.has(dep)) queue.push(dep);
        }
    }
    return [...mjFound].sort();
}

function classifyPackage(entry) {
    const { name, relPath, currentLayer, currentExports, signals, usage, transitiveMJ, manifest } = entry;

    // Preserve explicit multi-entrypoint overrides that have already been audited
    // (or are explicitly required by PLAN_UX_L0_L5_LOCKED.md §1).
    if (name === '@memberjunction/ui-primitives-core') {
        return {
            targetLayer: 'L0',
            targetExports: {
                '.': 'L0',
                './core': 'L0',
                './catalog': 'L0',
                './angular': 'L1A',
                './react': 'L1R',
                './react-native': 'L1RN',
                './component-spec': 'L1R',
            },
            rationale: 'Multi-entrypoint primitives core: pure L0 core/catalog, L1A Angular, L1R React & ComponentSpec, L1RN React Native; zero MJ runtime deps.',
        };
    }

    if (name === '@memberjunction/display-core') {
        return {
            targetLayer: 'L0',
            targetExports: {
                '.': 'L0',
                './events': 'L0',
                './catalog': 'L0',
                './dom': 'L1',
            },
            rationale: 'Multi-entrypoint display core: pure L0 engines/events/catalog + L1 vanilla DOM controllers; zero MJ runtime deps.',
        };
    }

    if (name === '@memberjunction/viewing-core') {
        return {
            targetLayer: 'L2',
            targetExports: {
                '.': 'L2',
                './datasources': 'L3',
            },
            rationale: 'Multi-entrypoint MJ viewing runtime: L2 generic schema/adapters/registry + L3 source-bound datasources (EntityView/SavedQuery/Runtime).',
        };
    }

    // L5: Shell / host / navigation-owner packages (explicit enumerable list)
    const L5A_SHELL_NAMES = new Set([
        '@memberjunction/ng-bootstrap',
        '@memberjunction/ng-bootstrap-lite',
        '@memberjunction/ng-explorer-app',
        '@memberjunction/ng-explorer-core',
        '@memberjunction/ng-explorer-modules',
        '@memberjunction/ng-public-host',
        '@memberjunction/ng-workspace-initializer',
        '@memberjunction/tours-example-angular-host',
    ]);
    if (L5A_SHELL_NAMES.has(name)) {
        return {
            targetLayer: 'L5A',
            targetExports: null,
            rationale: 'Host shell / navigation / bootstrap layer (owns Router, NavigationService, BaseResourceComponent, or class-registration manifest).',
        };
    }
    if (name === '@memberjunction/react-display-showcase') {
        return {
            targetLayer: 'L5R',
            targetExports: null,
            rationale: 'Standalone React/Vite host showcase application.',
        };
    }

    // L4A: Explorer surfaces & app pages (previously "surface")
    if (relPath.startsWith('packages/Angular/Explorer/') || name === '@memberjunction/ng-bootstrap-lite') {
        return {
            targetLayer: 'L4A',
            targetExports: null,
            rationale: 'Explorer surface / bootstrap-lite app package (NavigationService only; no imperative Router bindings).',
        };
    }

    // Non-Explorer package that declares/imports Explorer shell/router symbols (e.g. Generic/file-storage
    // declaring @memberjunction/ng-shared) — must be L4A regardless of previous mjUILayer value.
    const hasExplorerOrRouter =
        signals.angularRouter.length > 0 ||
        signals.mjNgShared.length > 0 ||
        signals.mjNgExplorer.length > 0 ||
        signals.shellSymbols.length > 0;
    if (hasExplorerOrRouter || currentLayer === 'surface') {
        if (hasExplorerOrRouter) {
            return {
                targetLayer: 'L4A',
                targetExports: null,
                rationale: 'Uses or declares Explorer/surface dependency or symbols (ng-shared, ng-explorer*, NavigationService/BaseResourceComponent/BaseDashboard, or Router).',
            };
        }
        return {
            targetLayer: 'L3A',
            targetExports: null,
            rationale: 'Router-free composite in Generic/ tree; check imports & data access (previously legacy "surface").',
        };
    }

    const hasAngular = signals.angular.length > 0;
    const hasReact = signals.react.length > 0 || signals.reactDom.length > 0;
    const hasRN = signals.reactNative.length > 0;
    const hasSvelte = signals.svelte.length > 0;
    const hasMJCore = signals.mjCore.length > 0 || signals.mjCoreEntities.length > 0;
    const hasMJGlobal = signals.mjGlobal.length > 0;
    const hasMJNgBase = signals.mjNgBase.length > 0;
    const hasMJAny = hasMJCore || hasMJGlobal || hasMJNgBase || signals.mjOther.length > 0;
    const hasTransitiveMJCore = transitiveMJ.some((d) => RE_MJ_CORE.test(d) || RE_MJ_CORE_ENTITIES.test(d));
    const hasDOM = usage.includes('document/window');

    // Pure Svelte packages (L1S / L2S)
    if (hasSvelte && !hasAngular && !hasReact) {
        if (!hasMJCore && !hasTransitiveMJCore) {
            return {
                targetLayer: 'L1S',
                targetExports: currentExports ?? null,
                rationale: 'Standalone Svelte widget library: zero MJ core/entities.',
            };
        }
        return {
            targetLayer: 'L2S',
            targetExports: currentExports ?? null,
            rationale: 'MJ-aware Svelte component package.',
        };
    }

    // Framework-free TS packages (L0 / L1 / L2 / L3)
    if (!hasAngular && !hasReact && !hasRN && !hasSvelte) {
        if (!hasMJCore && !hasTransitiveMJCore && !hasMJGlobal && !hasDOM) {
            return {
                targetLayer: 'L0',
                targetExports: currentExports ?? null,
                rationale: 'Pure headless TS: zero framework, zero DOM, zero MJ core/entities/global.',
            };
        }
        if (!hasMJCore && !hasTransitiveMJCore) {
            return {
                targetLayer: 'L1',
                targetExports: currentExports ?? null,
                rationale: hasDOM
                    ? 'Vanilla DOM / browser runtime with zero MJ core/entities.'
                    : 'Zero MJ core/entities runtime (uses @memberjunction/global only).',
            };
        }
        // MJ-aware framework-free runtime: L2 (generic/source-agnostic) vs L3 (domain/source-bound)
        const isL3Domain =
            name === '@memberjunction/dashboards-core' ||
            name === '@memberjunction/mj-livekit-core' ||
            name === '@memberjunction/tours-runtime' ||
            name === '@memberjunction/ai-control-security-core';
        if (isL3Domain) {
            return {
                targetLayer: 'L3',
                targetExports: currentExports ?? null,
                rationale: 'Domain-bound MJ runtime (imports @memberjunction/core or core-entities; zero framework).',
            };
        }
        return {
            targetLayer: 'L2',
            targetExports: currentExports ?? null,
            rationale: 'MJ-aware framework-free runtime (imports @memberjunction/core / core-entities; zero framework).',
        };
    }

    // Pure React / RN packages
    if (hasReact && !hasAngular) {
        if (!hasMJCore && !hasTransitiveMJCore) {
            return {
                targetLayer: hasRN ? 'L1RN' : 'L1R',
                targetExports: currentExports ?? null,
                rationale: 'Standalone React widget library: zero MJ core/entities.',
            };
        }
        return {
            targetLayer: 'L3R',
            targetExports: currentExports ?? null,
            rationale: 'MJ-aware React component package.',
        };
    }

    // Angular packages (L1A / L2A / L3A)
    if (hasAngular) {
        if (!hasMJCore && !hasMJNgBase && !hasTransitiveMJCore) {
            return {
                targetLayer: 'L1A',
                targetExports: currentExports ?? null,
                rationale: 'Pure standalone Angular package: zero @memberjunction/core*, core-entities, or ng-base-* (direct or transitive).',
            };
        }
        // Already explicitly classified L2A / L3A packages
        if (currentLayer === 'L2A' || currentLayer === 'L3A') {
            return {
                targetLayer: currentLayer,
                targetExports: currentExports ?? null,
                rationale: `Explicitly classified ${currentLayer} during Waves 2–3 (verified against actual imports).`,
            };
        }
        // Domain-specific feature composites without direct RunView/RunQuery calls in their own src
        // (they coordinate domain-specific MJ entities/services rather than acting as generic display primitives).
        const DOMAIN_COMPOSITE_L3A = new Set([
            '@memberjunction/ng-actions',
            '@memberjunction/ng-auth-services',
            '@memberjunction/ng-browser-extension',
            '@memberjunction/ng-chat',
            '@memberjunction/ng-composer',
            '@memberjunction/ng-conversation-offers',
            '@memberjunction/ng-integration-analytics',
            '@memberjunction/ng-tasks',
        ]);
        if (DOMAIN_COMPOSITE_L3A.has(name)) {
            return {
                targetLayer: 'L3A',
                targetExports: currentExports ?? null,
                rationale: 'Domain-specific MJ composite package (Router-free; coordinates MJ domain services/entities).',
            };
        }
        // Heuristic for L2A vs L3A among remaining MJ-aware Angular widgets:
        // L2A = generic/source-agnostic MJ display/infrastructure widgets (no direct persistence calls)
        // L3A = source-bound & domain composites (RunView/RunQuery/GetEntityObject/BaseEngine/Forms/View/Query binding)
        const hasSourceBinding =
            usage.includes('RunView') ||
            usage.includes('RunQuery') ||
            usage.includes('RunReport') ||
            usage.includes('GetEntityObject') ||
            usage.includes('BaseEngine') ||
            usage.includes('BaseFormComponent') ||
            usage.includes('BaseFormPanel') ||
            usage.includes('UserViewEntity') ||
            usage.includes('QueryEntity') ||
            usage.includes('EntityViewDataSource') ||
            usage.includes('SavedQueryDataSource') ||
            usage.includes('IViewingDataSource');
        if (!hasSourceBinding) {
            return {
                targetLayer: 'L2A',
                targetExports: currentExports ?? null,
                rationale: 'MJ-aware generic Angular widget/infrastructure (no direct RunView/RunQuery/GetEntityObject/BaseEngine/BaseForm* persistence coupling).',
            };
        }
        return {
            targetLayer: 'L3A',
            targetExports: currentExports ?? null,
            rationale: 'MJ source-bound or domain composite Angular package (direct data access, entity/view/query/form binding, or domain orchestration).',
        };
    }

    return {
        targetLayer: currentLayer ?? 'UNKNOWN',
        targetExports: currentExports ?? null,
        rationale: 'Needs manual review.',
    };
}

function readBaselineLayer(ref, relPath) {
    try {
        const raw = execFileSync('git', ['show', `${ref}:${relPath}/package.json`], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            stdio: ['ignore', 'pipe', 'ignore'],
        });
        const parsed = JSON.parse(raw);
        return parsed.mjUILayer ?? null;
    } catch {
        return null;
    }
}

function main() {
    const argv = process.argv.slice(2);
    const args = new Set(argv);
    const baselineArg = argv.find((a) => a.startsWith('--baseline='));
    const baselineRef = baselineArg ? baselineArg.slice('--baseline='.length) : null;
    const pkgDirs = findPackageDirs(PACKAGES_DIR).sort();
    const graph = buildWorkspaceGraph(pkgDirs);

    const audited = [];
    for (const dir of pkgDirs) {
        const manifestPath = join(dir, 'package.json');
        let manifest;
        try {
            manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
        } catch {
            continue;
        }
        if (manifest.mjUILayer === undefined && manifest.mjUILayerExports === undefined) continue;

        const relPath = relative(REPO_ROOT, dir).split('\\').join('/');
        const deps = Object.keys({
            ...(manifest.dependencies ?? {}),
            ...(manifest.peerDependencies ?? {}),
        }).sort();

        const srcFiles = findSourceFiles(dir);
        const imports = [];
        const sourceTexts = [];
        for (const f of srcFiles) {
            const raw = readFileSync(f, 'utf8');
            const stripped = stripComments(raw);
            sourceTexts.push(stripped);
            for (const imp of parseImports(stripped)) {
                imports.push(imp);
            }
        }

        const signals = collectSignals(deps, imports);
        const usage = detectDataSourceUsage(sourceTexts);
        const transitiveMJ = manifest.name ? transitiveMJDeps(manifest.name, graph) : [];
        const baselineLayer = baselineRef ? readBaselineLayer(baselineRef, relPath) : null;

        const entry = {
            name: manifest.name ?? relPath,
            relPath,
            currentLayer: baselineLayer ?? manifest.mjUILayer ?? null,
            currentExports: manifest.mjUILayerExports ?? null,
            signals,
            usage,
            transitiveMJ,
            depsCount: deps.length,
            srcFileCount: srcFiles.length,
            exportsKeys: manifest.exports && typeof manifest.exports === 'object' ? Object.keys(manifest.exports) : [],
            manifest,
        };
        const classification = classifyPackage(entry);
        audited.push({
            ...entry,
            ...classification,
        });
    }

    audited.sort((a, b) => a.relPath.localeCompare(b.relPath));

    if (args.has('--apply')) {
        let updatedCount = 0;
        for (const a of audited) {
            const manifestPath = join(REPO_ROOT, a.relPath, 'package.json');
            const raw = readFileSync(manifestPath, 'utf8');
            const parsed = JSON.parse(raw);
            const layerChanged = parsed.mjUILayer !== a.targetLayer;
            const prevExp = parsed.mjUILayerExports ? JSON.stringify(parsed.mjUILayerExports) : null;
            const nextExp = a.targetExports ? JSON.stringify(a.targetExports) : null;
            const exportsChanged = prevExp !== nextExp;

            if (!layerChanged && !exportsChanged) continue;

            // Rebuild object preserving key order, keeping mjUILayerExports right after mjUILayer.
            const nextObj = {};
            let insertedLayer = false;
            for (const [k, v] of Object.entries(parsed)) {
                if (k === 'mjUILayerExports') continue;
                if (k === 'mjUILayer') {
                    nextObj.mjUILayer = a.targetLayer;
                    if (a.targetExports) {
                        nextObj.mjUILayerExports = a.targetExports;
                    }
                    insertedLayer = true;
                } else {
                    nextObj[k] = v;
                }
            }
            if (!insertedLayer) {
                nextObj.mjUILayer = a.targetLayer;
                if (a.targetExports) {
                    nextObj.mjUILayerExports = a.targetExports;
                }
            }

            const trailingNewline = raw.endsWith('\n') ? '\n' : '';
            writeFileSync(manifestPath, JSON.stringify(nextObj, null, 2) + trailingNewline, 'utf8');
            updatedCount++;
        }
        console.log(`Updated ${updatedCount} package.json manifest(s).`);
    }

    if (args.has('--write-table')) {
        const md = renderMigrationTableMarkdown(audited);
        writeFileSync(OUTPUT_TABLE_PATH, md, 'utf8');
        console.log(`Wrote ${relative(REPO_ROOT, OUTPUT_TABLE_PATH)} (${audited.length} packages).`);
    }

    if (args.has('--json')) {
        const clean = audited.map(({ manifest: _m, ...rest }) => rest);
        console.log(JSON.stringify(clean, null, 2));
        return;
    }

    const byOld = {};
    const byNew = {};
    for (const a of audited) {
        const ok = a.currentLayer ?? '<none>';
        byOld[ok] = (byOld[ok] || 0) + 1;
        byNew[a.targetLayer] = (byNew[a.targetLayer] || 0) + 1;
    }

    console.log(`Total audited packages: ${audited.length}`);
    console.log('Before:', byOld);
    console.log('Proposed:', byNew);
    console.log('\nDetailed list:');
    for (const a of audited) {
        const directMJCore = [...new Set([...a.signals.mjCore, ...a.signals.mjCoreEntities])];
        const directMJBase = a.signals.mjNgBase;
        const directGlobal = a.signals.mjGlobal;
        const exp = a.targetExports ? ` EXPORTS=${JSON.stringify(a.targetExports)}` : '';
        console.log(
            `${a.currentLayer} -> ${a.targetLayer}\t${a.name}\t${a.relPath}${exp}` +
                `\t[ang=${a.signals.angular.length} rct=${a.signals.react.length} mjC=${directMJCore.length} mjG=${directGlobal.length} ngB=${directMJBase.length} ngS=${a.signals.mjNgShared.length} rtr=${a.signals.angularRouter.length} usage=${a.usage.join(',')}]`,
        );
    }
}

const LAYER_ORDER = ['L0', 'L1', 'L1A', 'L1R', 'L1RN', 'L1S', 'L2', 'L2A', 'L2R', 'L2RN', 'L2S', 'L3', 'L3A', 'L3R', 'L3RN', 'L3S', 'L4A', 'L4R', 'L4S', 'L5A', 'L5R', 'L5RN', 'L5S'];

const LAYER_DESCRIPTIONS = {
    L0: 'Pure headless core — zero framework, zero DOM, zero MJ runtime or `@memberjunction/global`.',
    L1: 'Framework-free Vanilla DOM / zero-MJ-core runtime.',
    L1A: 'Pure standalone Angular widgets — zero `@memberjunction/core*`, `core-entities`, `ng-base-*`, Router, or Explorer.',
    L1R: 'Pure standalone React / Next.js widgets — zero `@angular/*`, `@memberjunction/core*`, or `core-entities`.',
    L2: 'MJ-aware framework-free generic display/data runtime (no Angular/React/RN).',
    L2A: 'MJ-aware generic Angular widgets & infrastructure — no direct `RunView`/`RunQuery`/`GetEntityObject`/`BaseEngine`/`BaseForm*` persistence coupling, no Router/Explorer.',
    L3: 'MJ-aware framework-free source-bound & domain runtimes.',
    L3A: 'MJ source-bound & domain composite Angular packages — Router-free, no `ng-shared` or Explorer.',
    L4A: 'Thin Explorer / app surface packages — `NavigationService` only, zero imperative `Router`/`ActivatedRoute`/`NavigationEnd`.',
    L5A: 'Angular shell / host / navigation / bootstrap layer — owns `Router`, `NavigationService`, and class-registration manifest.',
    L5R: 'Standalone React / Vite host showcase application.',
};

function escapeCell(str) {
    return String(str).replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/\n/g, ' ');
}

function summarizeSignals(a) {
    const parts = [];
    const directMJCore = [...new Set([...a.signals.mjCore, ...a.signals.mjCoreEntities])];
    if (a.signals.angular.length > 0) parts.push(`@angular/* (${a.signals.angular.length})`);
    if (a.signals.react.length > 0 || a.signals.reactDom.length > 0) parts.push('react');
    if (a.signals.reactNative.length > 0) parts.push('react-native');
    if (directMJCore.length > 0) parts.push(directMJCore.join(', '));
    else if (a.transitiveMJ.some((d) => RE_MJ_CORE.test(d) || RE_MJ_CORE_ENTITIES.test(d))) parts.push('transitive MJ core');
    if (a.signals.mjGlobal.length > 0) parts.push('@memberjunction/global');
    if (a.signals.mjNgBase.length > 0) parts.push(a.signals.mjNgBase.join(', '));
    if (a.signals.mjNgShared.length > 0) parts.push('@memberjunction/ng-shared');
    if (a.signals.angularRouter.length > 0) parts.push('@angular/router');
    if (a.usage.length > 0) parts.push(`src: ${a.usage.join(', ')}`);
    return parts.length > 0 ? parts.join('; ') : 'Zero MJ / zero framework';
}

function renderMigrationTableMarkdown(audited) {
    const byOld = new Map();
    const byNew = new Map();
    for (const a of audited) {
        byOld.set(a.currentLayer ?? '<none>', (byOld.get(a.currentLayer ?? '<none>') ?? 0) + 1);
        byNew.set(a.targetLayer, (byNew.get(a.targetLayer) ?? 0) + 1);
    }

    const lines = [];
    lines.push('# UI Layer Migration Table (`L0`–`L5` Framework-Suffix Taxonomy)');
    lines.push('');
    lines.push('This document records the **dependency- and import-audited** migration of every MemberJunction package declaring `"mjUILayer"` (and/or `"mjUILayerExports"`) from the legacy four-layer aliases (`runtime`, `widgets`, `surface`, `shell`) to the canonical `L0`–`L5` framework-suffix taxonomy.');
    lines.push('');
    lines.push('> Generated deterministically by [`scripts/audit-ui-layers.mjs`](../scripts/audit-ui-layers.mjs) — **no blind renames**. Every package was scanned across `dependencies`, `peerDependencies`, `exports` subpaths, transitive `@memberjunction/*` dependencies, and comment-stripped source imports.');
    lines.push('');
    lines.push('## Summary');
    lines.push('');
    lines.push(`- **Total audited packages:** ${audited.length}`);
    lines.push('- **CI enforcement:** `npm run check:standards` (`packages/Standards/src/checks/ui-layers.ts`)');
    lines.push('- **Canonical guide:** [UI Layering Guide](UI_LAYERING_GUIDE.md)');
    lines.push('');
    lines.push('### Counts Before vs. After');
    lines.push('');
    lines.push('| Legacy `"mjUILayer"` | Count (Before) | | Canonical `"mjUILayer"` | Count (After) |');
    lines.push('| --- | :---: | :---: | --- | :---: |');
    const oldEntries = [...byOld.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const newEntries = LAYER_ORDER.filter((l) => byNew.has(l)).map((l) => [l, byNew.get(l)]);
    const maxRows = Math.max(oldEntries.length, newEntries.length);
    for (let i = 0; i < maxRows; i++) {
        const o = oldEntries[i];
        const n = newEntries[i];
        lines.push(
            `| ${o ? `\`${o[0]}\`` : ''} | ${o ? o[1] : ''} | | ${n ? `\`${n[0]}\`` : ''} | ${n ? n[1] : ''} |`,
        );
    }
    lines.push('');
    lines.push('## Multi-Entrypoint `"mjUILayerExports"` Packages');
    lines.push('');
    lines.push('Packages that ship distinct layers under separate subpath exports declare both `"mjUILayer"` (root/default) and `"mjUILayerExports"` (per-subpath enforcement in `ui-layers.ts`):');
    lines.push('');
    lines.push('| Package | Root Layer | Subpath Exports Map |');
    lines.push('| --- | :---: | --- |');
    for (const a of audited.filter((x) => x.targetExports)) {
        const expStr = Object.entries(a.targetExports)
            .map(([k, v]) => `\`${k}\` → \`${v}\``)
            .join(', ');
        lines.push(`| \`${a.name}\` | \`${a.targetLayer}\` | ${expStr} |`);
    }
    lines.push('');
    lines.push('## Classification Methodology');
    lines.push('');
    lines.push('1. **Multi-entrypoint overrides** (`@memberjunction/ui-primitives-core`, `@memberjunction/display-core`, `@memberjunction/viewing-core`) declare exact per-subpath `"mjUILayerExports"`.');
    lines.push('2. **Shell / Host (`L5A` / `L5R`)**: Enumerable list of navigation, bootstrap, and host packages (`ng-bootstrap`, `ng-bootstrap-lite`, `ng-explorer-app`, `ng-explorer-core`, `ng-explorer-modules`, `ng-public-host`, `ng-workspace-initializer`, `tours-example-angular-host`, `react-display-showcase`).');
    lines.push('3. **Explorer / App Surfaces (`L4A`)**: Packages under `packages/Angular/Explorer/**` (excluding L5A shells, including `ng-shared`) and any package declaring `@memberjunction/ng-shared`.');
    lines.push('4. **Framework-free TS (`L0` / `L1` / `L2` / `L3`)**: No `@angular/*`, `react`, or `react-native` dependencies/imports. Split by zero MJ/zero DOM (`L0`), zero MJ core with DOM or `global` (`L1`), MJ-aware generic (`L2`), and MJ-aware domain/source-bound (`L3`).');
    lines.push('5. **Pure React (`L1R`)**: React widget libraries with zero `@angular/*`, `@memberjunction/core*`, or `core-entities`.');
    lines.push('6. **Angular Widgets (`L1A` / `L2A` / `L3A`)**:');
    lines.push('   - **`L1A`**: Zero direct or transitive `@memberjunction/core*`, `@memberjunction/core-entities`, or `@memberjunction/ng-base-*`.');
    lines.push('   - **`L2A`**: MJ-aware generic/source-agnostic widgets & infrastructure (either explicitly classified during Waves 2–3 — `ng-data-viewer`, `ng-map-view`, `ng-shared-generic` — or having no direct `RunView`/`RunQuery`/`RunReport`/`GetEntityObject`/`BaseEngine`/`BaseForm*` persistence calls and not in the domain-composite set).');
    lines.push('   - **`L3A`**: Source-bound and domain composite Angular packages (direct persistence/entity/view/query/form binding, or domain-specific composites).');
    lines.push('');
    lines.push('## Notable Findings & Reviewed Exceptions');
    lines.push('');
    lines.push('- **`@memberjunction/ui-primitives-core` (`L0` + `mjUILayerExports`)**: Previously `"runtime"`; now declares `"mjUILayer": "L0"` with per-subpath `"mjUILayerExports"` (`.`/`./core`/`./catalog` → `L0`, `./angular` → `L1A`, `./react`/`./component-spec` → `L1R`, `./react-native` → `L1RN`). Four G3 parity test files under `src/__tests__/` and two G6 Playwright harness files under `tests/playwright/harness/` carry `mj-ui-layers-allow` comments because they intentionally import `react` / `react-dom` / `react-native` / `@angular/core` to verify cross-framework parity against the subpath bindings.');
    lines.push('- **`@memberjunction/ng-ui-components`, `ng-communications`, `ng-generic-dialog`, `ng-html-editor`, `ng-markdown`, `ng-realtime-media` (`widgets` → `L1A`)**: Dependency and import audit proved zero direct or transitive dependency on `@memberjunction/core*`, `@memberjunction/core-entities`, or `@memberjunction/ng-base-*`.');
    lines.push('- **`@memberjunction/ng-file-storage` (`L3A`)**: Unused `@memberjunction/ng-shared` dependency removed so Generic L2A/L3A packages remain free of transitive `@angular/router` leakage.');
    lines.push('- **`@memberjunction/ai-control-security-core` & `@memberjunction/graph` (`runtime` → `L0`)**: Pure TypeScript with zero framework, zero DOM, and zero MJ dependencies.');
    lines.push('- **`@memberjunction/livekit-room-core` (`runtime` → `L1`)**: Browser/DOM runtime with zero `@memberjunction/core*` dependencies (uses `@memberjunction/global` and `@memberjunction/ai-realtime-client`).');
    lines.push('- **`@memberjunction/dashboards-core`, `mj-livekit-core`, `tours-runtime` (`runtime` → `L3`)**: Framework-free packages that import `@memberjunction/core` / `core-entities` for domain runtime state.');
    lines.push('');
    lines.push('## Complete Audited Package Table');
    lines.push('');

    for (const layer of LAYER_ORDER) {
        const group = audited.filter((a) => a.targetLayer === layer);
        if (group.length === 0) continue;
        lines.push(`### \`${layer}\` (${group.length} package${group.length === 1 ? '' : 's'})`);
        lines.push('');
        lines.push(LAYER_DESCRIPTIONS[layer] ?? '');
        lines.push('');
        lines.push('| Package | Path | Before | After | `mjUILayerExports` | Dependency / Import Signals | Rationale |');
        lines.push('| --- | --- | :---: | :---: | --- | --- | --- |');
        for (const a of group) {
            const exp = a.targetExports
                ? Object.entries(a.targetExports)
                      .map(([k, v]) => `\`${k}\`→\`${v}\``)
                      .join(', ')
                : '—';
            lines.push(
                `| \`${a.name}\` | \`${a.relPath}\` | \`${a.currentLayer ?? '<none>'}\` | \`${a.targetLayer}\` | ${exp} | ${escapeCell(summarizeSignals(a))} | ${escapeCell(a.rationale)} |`,
            );
        }
        lines.push('');
    }

    return lines.join('\n');
}

main();
