import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);

interface BundleDietModule {
    REALTIME_DRIVERS_NOOP_STUB: string;
    ResolveMobileBundleDietStub: (moduleName: string, resolvedFilePath: string | null) => string | null;
}

const bundleDiet = require('../config/metro-bundle-diet.cjs') as BundleDietModule;

const MOBILE_APP_ROOT = resolve(__dirname, '../..');
const REPO_ROOT = resolve(MOBILE_APP_ROOT, '../..');

interface NamedImportRef {
    Specifier: string;
    Symbols: string[];
}

function collectFilesByExt(dir: string, exts: ReadonlySet<string>, skipTests: boolean, out: string[] = []): string[] {
    if (!existsSync(dir)) return out;
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
            if (entry === 'node_modules' || entry === 'dist' || entry === '.expo') continue;
            if (skipTests && entry === '__tests__') continue;
            collectFilesByExt(full, exts, skipTests, out);
        } else {
            if (entry.endsWith('.d.ts')) continue;
            const extMatch = entry.match(/\.[^.]+$/);
            if (extMatch && exts.has(extMatch[0])) {
                out.push(full);
            }
        }
    }
    return out;
}

function resolvePackageDir(fromDir: string, pkgName: string): string | null {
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
        if (parent === cur) return null;
        cur = parent;
    }
}

function resolveFileWithJsFallback(basePath: string): string | null {
    if (existsSync(basePath) && statSync(basePath).isFile()) return basePath;
    if (existsSync(`${basePath}.js`)) return `${basePath}.js`;
    if (existsSync(`${basePath}.cjs`)) return `${basePath}.cjs`;
    if (existsSync(`${basePath}.mjs`)) return `${basePath}.mjs`;
    if (existsSync(join(basePath, 'index.js'))) return join(basePath, 'index.js');
    return null;
}

function resolveImportTarget(fromFile: string, specifier: string): string | null {
    if (specifier.startsWith('.')) {
        return resolveFileWithJsFallback(resolve(dirname(fromFile), specifier));
    }
    if (specifier.startsWith('@/')) {
        const rel = specifier.slice(2);
        const base = join(MOBILE_APP_ROOT, 'src', rel);
        for (const ext of ['.ts', '.tsx', '.js', '.cjs']) {
            if (existsSync(`${base}${ext}`)) return `${base}${ext}`;
        }
        for (const ext of ['index.ts', 'index.tsx', 'index.js']) {
            const idx = join(base, ext);
            if (existsSync(idx)) return idx;
        }
        return null;
    }
    const pkgMatch = specifier.match(/^(@[^/]+\/[^/]+|[^/]+)(\/.*)?$/);
    if (!pkgMatch) return null;
    const pkgDir = resolvePackageDir(dirname(fromFile), pkgMatch[1]);
    if (!pkgDir) return null;
    if (pkgMatch[2]) {
        return resolveFileWithJsFallback(join(pkgDir, pkgMatch[2]));
    }
    const pkgJsonPath = join(pkgDir, 'package.json');
    if (!existsSync(pkgJsonPath)) return null;
    const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as { main?: string; module?: string };
    const entry = pkg.module ?? pkg.main ?? 'dist/index.js';
    return resolveFileWithJsFallback(join(pkgDir, entry));
}

function parseNamedImports(source: string): NamedImportRef[] {
    const results: NamedImportRef[] = [];
    const importRe =
        /import\s+(?:type\s+)?(?:\w+\s*,\s*)?\{([\s\S]*?)\}\s+from\s+['"]([^'"]+)['"]/g;
    let match: RegExpExecArray | null;
    while ((match = importRe.exec(source)) !== null) {
        const fullMatch = match[0];
        if (/^import\s+type\s+/.test(fullMatch)) continue;
        const specifier = match[2];
        const symbols = match[1]
            .split(',')
            .map((part) => part.trim())
            .filter((part) => part.length > 0 && !part.startsWith('type '))
            .map((part) => part.split(/\s+as\s+/)[0].trim())
            .filter(Boolean);
        if (symbols.length > 0) {
            results.push({ Specifier: specifier, Symbols: symbols });
        }
    }
    return results;
}

type StubExportValue = object | string | number | boolean | null | undefined | ((...args: never[]) => void);
type StubModuleExports = Record<string, StubExportValue>;

interface ExportSummary {
    Direct: Set<string>;
    StubExports: Map<string, StubModuleExports>;
    HasUnresolvedWildcard: boolean;
}

function extractDirectExportsFromJs(source: string): Set<string> {
    const names = new Set<string>();
    const declRe = /export\s+(?:async\s+)?(?:function|class|const|let|var)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g;
    let m: RegExpExecArray | null;
    while ((m = declRe.exec(source)) !== null) {
        names.add(m[1]);
    }
    const listRe = /export\s+\{([^}]+)\}(?:\s+from\s+['"][^'"]+['"])?/g;
    while ((m = listRe.exec(source)) !== null) {
        for (const item of m[1].split(',')) {
            const trimmed = item.trim();
            if (!trimmed) continue;
            const parts = trimmed.split(/\s+as\s+/);
            const exportedName = (parts[1] ?? parts[0]).trim();
            if (exportedName) names.add(exportedName);
        }
    }
    const cjsRe = /exports\.([A-Za-z_$][A-Za-z0-9_$]*)\s*=/g;
    while ((m = cjsRe.exec(source)) !== null) {
        names.add(m[1]);
    }
    return names;
}

/**
 * Recursively computes what runtime exports a JS barrel exposes AFTER applying Metro
 * `metro-bundle-diet.cjs` stubs — including `export * from '...'` chains that previously hid
 * missing stub exports such as `LoadGeminiRealtimeClient`.
 */
function collectEffectiveExports(
    filePath: string,
    visited: Set<string> = new Set(),
    cache: Map<string, ExportSummary> = new Map(),
): ExportSummary {
    const cached = cache.get(filePath);
    if (cached) return cached;

    const summary: ExportSummary = {
        Direct: new Set<string>(),
        StubExports: new Map(),
        HasUnresolvedWildcard: false,
    };
    if (visited.has(filePath) || !existsSync(filePath)) return summary;
    visited.add(filePath);

    const stubPath = bundleDiet.ResolveMobileBundleDietStub(`./${basename(filePath)}`, filePath);
    if (stubPath) {
        const loaded = require(stubPath) as StubModuleExports;
        for (const key of Object.keys(loaded)) {
            summary.Direct.add(key);
        }
        summary.StubExports.set(stubPath, loaded);
        cache.set(filePath, summary);
        return summary;
    }

    const src = readFileSync(filePath, 'utf8');
    for (const sym of extractDirectExportsFromJs(src)) {
        summary.Direct.add(sym);
    }

    const starRe = /export\s+\*\s+from\s+['"]([^'"]+)['"]/g;
    let m: RegExpExecArray | null;
    while ((m = starRe.exec(src)) !== null) {
        const spec = m[1];
        const directSpecStub = bundleDiet.ResolveMobileBundleDietStub(spec, null);
        if (directSpecStub) {
            const loaded = require(directSpecStub) as StubModuleExports;
            for (const key of Object.keys(loaded)) {
                summary.Direct.add(key);
            }
            summary.StubExports.set(directSpecStub, loaded);
            continue;
        }
        const target = resolveImportTarget(filePath, spec);
        if (!target) {
            summary.HasUnresolvedWildcard = true;
            continue;
        }
        const child = collectEffectiveExports(target, visited, cache);
        for (const sym of child.Direct) summary.Direct.add(sym);
        for (const [k, v] of child.StubExports) summary.StubExports.set(k, v);
        if (child.HasUnresolvedWildcard) summary.HasUnresolvedWildcard = true;
    }

    cache.set(filePath, summary);
    return summary;
}

function collectTopLevelCalls(source: string): Set<string> {
    const calls = new Set<string>();
    const callRe = /(?:^|\n)\s*([A-Za-z_$][A-Za-z0-9_$]*)\s*\(\s*\)\s*;?/g;
    let m: RegExpExecArray | null;
    while ((m = callRe.exec(source)) !== null) {
        calls.add(m[1]);
    }
    return calls;
}

function collectTransitiveMJPackages(): Array<{ Name: string; Dir: string }> {
    const visited = new Set<string>();
    const results: Array<{ Name: string; Dir: string }> = [];

    const visit = (pkgDir: string): void => {
        const pkgJsonPath = join(pkgDir, 'package.json');
        if (!existsSync(pkgJsonPath)) return;
        const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as { dependencies?: Record<string, string> };
        for (const dep of Object.keys(pkg.dependencies ?? {})) {
            if (!dep.startsWith('@memberjunction/') || visited.has(dep)) continue;
            visited.add(dep);
            if (bundleDiet.ResolveMobileBundleDietStub(dep, null)) continue;
            const resolved = resolvePackageDir(pkgDir, dep);
            if (!resolved) continue;
            results.push({ Name: dep, Dir: resolved });
            visit(resolved);
        }
    };

    visit(MOBILE_APP_ROOT);
    return results;
}

describe('Metro stub & barrel top-level import safety guard', () => {
    it('guarantees every top-level Load*() / function call imported through @memberjunction/* barrels resolves to a live export or callable stub', () => {
        const packages = collectTransitiveMJPackages();
        expect(packages.length).toBeGreaterThan(10);

        const exportCache = new Map<string, ExportSummary>();
        const crashes: string[] = [];

        const scanFile = (filePath: string): void => {
            const src = readFileSync(filePath, 'utf8');
            const topCalls = collectTopLevelCalls(src);
            if (topCalls.size === 0) return;

            for (const imp of parseNamedImports(src)) {
                const calledSymbols = imp.Symbols.filter((sym) => topCalls.has(sym));
                if (calledSymbols.length === 0) continue;

                const directStub = bundleDiet.ResolveMobileBundleDietStub(imp.Specifier, null);
                const resolved = directStub ? null : resolveImportTarget(filePath, imp.Specifier);
                const targetStub = directStub ?? (resolved ? bundleDiet.ResolveMobileBundleDietStub(imp.Specifier, resolved) : null);

                if (targetStub) {
                    const loaded = require(targetStub) as StubModuleExports;
                    for (const sym of calledSymbols) {
                        if (typeof loaded[sym] !== 'function') {
                            crashes.push(
                                `${relative(REPO_ROOT, filePath)} calls ${sym}() from "${imp.Specifier}" -> stub ${basename(targetStub)} exports ${typeof loaded[sym]}`,
                            );
                        }
                    }
                    continue;
                }

                if (!resolved || !resolved.endsWith('.js')) continue;
                const summary = collectEffectiveExports(resolved, new Set(), exportCache);
                if (summary.StubExports.size === 0) continue;

                for (const sym of calledSymbols) {
                    if (!summary.Direct.has(sym)) {
                        crashes.push(
                            `${relative(REPO_ROOT, filePath)} calls ${sym}() from "${imp.Specifier}" (${relative(REPO_ROOT, resolved)}), but Metro stubs eliminated "${sym}" from its barrel exports`,
                        );
                    } else {
                        for (const [stubFile, stubObj] of summary.StubExports) {
                            if (Object.prototype.hasOwnProperty.call(stubObj, sym) && typeof stubObj[sym] !== 'function') {
                                crashes.push(
                                    `${relative(REPO_ROOT, filePath)} calls ${sym}() from "${imp.Specifier}" -> stub ${basename(stubFile)} exports non-function (${typeof stubObj[sym]})`,
                                );
                            }
                        }
                    }
                }
            }
        };

        // Scan MobileApp runtime source (app/ and src/)
        const mobileFiles = [
            ...collectFilesByExt(join(MOBILE_APP_ROOT, 'app'), new Set(['.ts', '.tsx']), true),
            ...collectFilesByExt(join(MOBILE_APP_ROOT, 'src'), new Set(['.ts', '.tsx']), true),
        ];
        for (const f of mobileFiles) scanFile(f);

        // Scan every non-stubbed compiled JS file across all transitive @memberjunction/* deps
        for (const pkg of packages) {
            const distFiles = collectFilesByExt(join(pkg.Dir, 'dist'), new Set(['.js']), false);
            for (const f of distFiles) {
                if (bundleDiet.ResolveMobileBundleDietStub(`./${basename(f)}`, f) !== null) continue;
                scanFile(f);
            }
        }

        expect(crashes).toEqual([]);
    });

    it('ensures @memberjunction/ai-realtime-client barrel exposes every Load*RealtimeClient called by RealtimeSessionRuntime', () => {
        const realtimeClientDir = resolvePackageDir(MOBILE_APP_ROOT, '@memberjunction/ai-realtime-client');
        expect(realtimeClientDir).not.toBeNull();
        if (!realtimeClientDir) return;
        const barrelPath = join(realtimeClientDir, 'dist', 'index.js');
        expect(existsSync(barrelPath)).toBe(true);

        const summary = collectEffectiveExports(barrelPath);
        const requiredLoaders = [
            'LoadOpenAIRealtimeClient',
            'LoadGeminiRealtimeClient',
            'LoadGeminiEnterpriseRealtimeClient',
            'LoadElevenLabsRealtimeClient',
            'LoadAssemblyAIRealtimeClient',
            'LoadAssemblyAIVoiceRealtimeClient',
            'LoadxAIRealtimeClient',
            'LoadElevenRealtimeClient',
            'LoadHuggingFaceRealtimeClient',
        ];

        for (const loader of requiredLoaders) {
            expect(summary.Direct.has(loader), `Missing ${loader} in effective @memberjunction/ai-realtime-client exports`).toBe(true);
        }
    });

    it('validates all .maestro/*.yaml flows use org.memberjunction.mobile, memberjunction:// scheme, and brand-neutral selectors', () => {
        const maestroDir = join(MOBILE_APP_ROOT, '.maestro');
        const flowFiles = readdirSync(maestroDir)
            .filter((name) => name.endsWith('.yaml') || name.endsWith('.yml'))
            .sort();

        expect(flowFiles.length).toBeGreaterThanOrEqual(9);

        const forbiddenPatterns: ReadonlyArray<{ Label: string; Pattern: RegExp }> = [
            { Label: 'stale mjmobile:// scheme', Pattern: /mjmobile:\/\//i },
            { Label: 'BlueCypress brand', Pattern: /blue\s*cypress/i },
            { Label: 'Cimatri brand', Pattern: /\bcimatri\b/i },
            { Label: 'SoundPost brand', Pattern: /\bsoundpost\b/i },
            { Label: 'Betty brand', Pattern: /\bbetty\b/i },
            { Label: 'Skip brand', Pattern: /\bskip\b/i },
            { Label: 'personal PII', Pattern: /\b(amith|nagarajan)\b/i },
            { Label: 'stale prismjs heading', Pattern: /Code highlighting \(prismjs\)/ },
            { Label: 'stale desktop-dashboard banner', Pattern: /Dashboards built for desktop may not render here/ },
        ];

        for (const fileName of flowFiles) {
            const content = readFileSync(join(maestroDir, fileName), 'utf8');
            expect(content, `${fileName} must target org.memberjunction.mobile`).toContain(
                'appId: org.memberjunction.mobile',
            );
            expect(content, `${fileName} must include Maestro YAML separator`).toContain('\n---\n');
            for (const check of forbiddenPatterns) {
                expect(content, `${fileName} matched forbidden pattern: ${check.Label}`).not.toMatch(check.Pattern);
            }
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
});
