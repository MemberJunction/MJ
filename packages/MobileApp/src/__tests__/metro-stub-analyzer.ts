import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { createRequire } from 'node:module';
import ts from 'typescript';

const require = createRequire(import.meta.url);

export interface BundleDietModule {
    REALTIME_DRIVERS_NOOP_STUB: string;
    ResolveMobileBundleDietStub: (moduleName: string, resolvedFilePath: string | null) => string | null;
}

const bundleDiet = require('../config/metro-bundle-diet.cjs') as BundleDietModule;

export const MOBILE_APP_ROOT = resolve(__dirname, '../..');
export const REPO_ROOT = resolve(MOBILE_APP_ROOT, '../..');

export interface ImportedSymbolBinding {
    Exported: string;
    Local: string;
}

export interface NamedImportRef {
    Specifier: string;
    Bindings: ImportedSymbolBinding[];
}

export type TopLevelUsageKind = 'call' | 'new' | 'extends';

export interface TopLevelIdentifierUsage {
    Local: string;
    Kind: TopLevelUsageKind;
}

export type StubExportValue =
    | object
    | string
    | number
    | boolean
    | null
    | undefined
    | ((...args: never[]) => void);

export type StubModuleExports = Record<string, StubExportValue>;

export interface StubSymbolEntry {
    StubFile: string;
    Value: StubExportValue;
}

export interface ExportSummary {
    Direct: Set<string>;
    StubExports: Map<string, StubModuleExports>;
    StubSymbolValues: Map<string, StubSymbolEntry>;
    HasUnresolvedWildcard: boolean;
}

export interface TransitivePackageInfo {
    Name: string;
    Dir: string;
}

interface ReExportedName {
    Original: string;
    Exported: string;
}

function getScriptKind(filePath: string): ts.ScriptKind {
    if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX;
    if (filePath.endsWith('.ts')) return ts.ScriptKind.TS;
    if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX;
    return ts.ScriptKind.JS;
}

function parseSourceFile(source: string, filePath: string): ts.SourceFile {
    return ts.createSourceFile(filePath, source, ts.ScriptTarget.Latest, false, getScriptKind(filePath));
}

export function CollectFilesByExt(
    dir: string,
    exts: ReadonlySet<string>,
    skipTests: boolean,
    out: string[] = [],
): string[] {
    if (!existsSync(dir)) return out;
    for (const entry of readdirSync(dir)) {
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) {
            if (entry === 'node_modules' || entry === 'dist' || entry === '.expo') continue;
            if (skipTests && entry === '__tests__') continue;
            CollectFilesByExt(full, exts, skipTests, out);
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

export function ResolvePackageDir(fromDir: string, pkgName: string): string | null {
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

export function ResolveImportTarget(fromFile: string, specifier: string): string | null {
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
    const pkgDir = ResolvePackageDir(dirname(fromFile), pkgMatch[1]);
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

/**
 * Extracts all runtime named imports along with their `{ Exported, Local }` alias bindings,
 * skipping `import type` declarations and inline `type` specifiers.
 */
export function ParseNamedImports(source: string, filePath = 'module.ts'): NamedImportRef[] {
    const sf = parseSourceFile(source, filePath);
    const results: NamedImportRef[] = [];

    for (const stmt of sf.statements) {
        if (!ts.isImportDeclaration(stmt)) continue;
        if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;
        const clause = stmt.importClause;
        if (!clause || clause.isTypeOnly) continue;
        if (!clause.namedBindings || !ts.isNamedImports(clause.namedBindings)) continue;

        const bindings: ImportedSymbolBinding[] = [];
        for (const el of clause.namedBindings.elements) {
            if (el.isTypeOnly) continue;
            bindings.push({
                Exported: (el.propertyName ?? el.name).text,
                Local: el.name.text,
            });
        }
        if (bindings.length > 0) {
            results.push({ Specifier: stmt.moduleSpecifier.text, Bindings: bindings });
        }
    }

    return results;
}

function isDeferredBodyNode(node: ts.Node): boolean {
    return (
        ts.isFunctionDeclaration(node) ||
        ts.isFunctionExpression(node) ||
        ts.isArrowFunction(node) ||
        ts.isMethodDeclaration(node) ||
        ts.isGetAccessorDeclaration(node) ||
        ts.isSetAccessorDeclaration(node) ||
        ts.isConstructorDeclaration(node)
    );
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
    if (!ts.canHaveModifiers(node)) return false;
    const modifiers = ts.getModifiers(node);
    return modifiers ? modifiers.some((m) => m.kind === kind) : false;
}

function visitClassTopLevelEvaluation(node: ts.ClassLikeDeclaration, visit: (child: ts.Node) => void): void {
    if (ts.canHaveDecorators(node)) {
        for (const dec of ts.getDecorators(node) ?? []) {
            visit(dec);
        }
    }
    for (const clause of node.heritageClauses ?? []) {
        visit(clause);
    }
    for (const member of node.members) {
        if (ts.canHaveDecorators(member)) {
            for (const dec of ts.getDecorators(member) ?? []) {
                visit(dec);
            }
        }
        if (ts.isClassStaticBlockDeclaration(member)) {
            visit(member.body);
        } else if (ts.isPropertyDeclaration(member) && hasModifier(member, ts.SyntaxKind.StaticKeyword) && member.initializer) {
            visit(member.initializer);
        }
    }
}

/**
 * Collects module-top-level runtime invocations, instantiations (`new`), and class inheritance
 * (`extends`) evaluated during module load — including calls with arguments, aliased identifiers,
 * top-level decorators, and class static blocks/fields — without descending into deferred function bodies.
 */
export function CollectTopLevelImportUsages(source: string, filePath = 'module.ts'): TopLevelIdentifierUsage[] {
    const sf = parseSourceFile(source, filePath);
    const usages: TopLevelIdentifierUsage[] = [];

    const visit = (node: ts.Node): void => {
        if (isDeferredBodyNode(node)) return;

        if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
            visitClassTopLevelEvaluation(node, visit);
            return;
        }
        if (ts.isCallExpression(node)) {
            if (ts.isIdentifier(node.expression)) {
                usages.push({ Local: node.expression.text, Kind: 'call' });
            }
            ts.forEachChild(node, visit);
            return;
        }
        if (ts.isNewExpression(node)) {
            if (ts.isIdentifier(node.expression)) {
                usages.push({ Local: node.expression.text, Kind: 'new' });
            }
            ts.forEachChild(node, visit);
            return;
        }
        if (ts.isDecorator(node)) {
            if (ts.isIdentifier(node.expression)) {
                usages.push({ Local: node.expression.text, Kind: 'call' });
            }
            ts.forEachChild(node, visit);
            return;
        }
        if (ts.isHeritageClause(node) && node.token === ts.SyntaxKind.ExtendsKeyword) {
            for (const exprType of node.types) {
                if (ts.isIdentifier(exprType.expression)) {
                    usages.push({ Local: exprType.expression.text, Kind: 'extends' });
                }
            }
            return;
        }
        ts.forEachChild(node, visit);
    };

    for (const stmt of sf.statements) {
        visit(stmt);
    }
    return usages;
}

function collectBindingNames(name: ts.BindingName, out: Set<string>): void {
    if (ts.isIdentifier(name)) {
        out.add(name.text);
        return;
    }
    for (const element of name.elements) {
        if (ts.isBindingElement(element)) {
            collectBindingNames(element.name, out);
        }
    }
}

function collectDirectStatementExports(stmt: ts.Statement, direct: Set<string>): void {
    if (hasModifier(stmt, ts.SyntaxKind.ExportKeyword)) {
        if ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) && stmt.name) {
            direct.add(stmt.name.text);
        } else if (ts.isVariableStatement(stmt)) {
            for (const decl of stmt.declarationList.declarations) {
                collectBindingNames(decl.name, direct);
            }
        }
        return;
    }
    if (ts.isExportDeclaration(stmt) && !stmt.isTypeOnly && !stmt.moduleSpecifier) {
        if (stmt.exportClause && ts.isNamedExports(stmt.exportClause)) {
            for (const el of stmt.exportClause.elements) {
                if (!el.isTypeOnly) direct.add(el.name.text);
            }
        }
        return;
    }
    if (
        ts.isExpressionStatement(stmt) &&
        ts.isBinaryExpression(stmt.expression) &&
        stmt.expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(stmt.expression.left) &&
        ts.isIdentifier(stmt.expression.left.expression) &&
        stmt.expression.left.expression.text === 'exports'
    ) {
        direct.add(stmt.expression.left.name.text);
    }
}

function addStubToSummary(stubPath: string, summary: ExportSummary, namedFilter?: ReExportedName[]): void {
    const loaded = require(stubPath) as StubModuleExports;
    summary.StubExports.set(stubPath, loaded);

    if (!namedFilter) {
        for (const key of Object.keys(loaded)) {
            summary.Direct.add(key);
            summary.StubSymbolValues.set(key, { StubFile: stubPath, Value: loaded[key] });
        }
        return;
    }
    for (const entry of namedFilter) {
        if (Object.prototype.hasOwnProperty.call(loaded, entry.Original)) {
            summary.Direct.add(entry.Exported);
            summary.StubSymbolValues.set(entry.Exported, {
                StubFile: stubPath,
                Value: loaded[entry.Original],
            });
        }
    }
}

function applyWildcardReExport(
    filePath: string,
    spec: string,
    summary: ExportSummary,
    visited: Set<string>,
    cache: Map<string, ExportSummary>,
): void {
    const directSpecStub = bundleDiet.ResolveMobileBundleDietStub(spec, null);
    if (directSpecStub) {
        addStubToSummary(directSpecStub, summary);
        return;
    }
    const target = ResolveImportTarget(filePath, spec);
    if (!target) {
        summary.HasUnresolvedWildcard = true;
        return;
    }
    const targetStub = bundleDiet.ResolveMobileBundleDietStub(spec, target);
    if (targetStub) {
        addStubToSummary(targetStub, summary);
        return;
    }
    const child = CollectEffectiveExports(target, visited, cache);
    for (const sym of child.Direct) summary.Direct.add(sym);
    for (const [k, v] of child.StubExports) summary.StubExports.set(k, v);
    for (const [k, v] of child.StubSymbolValues) summary.StubSymbolValues.set(k, v);
    if (child.HasUnresolvedWildcard) summary.HasUnresolvedWildcard = true;
}

function applyNamedReExport(
    filePath: string,
    spec: string,
    reExports: ReExportedName[],
    summary: ExportSummary,
    visited: Set<string>,
    cache: Map<string, ExportSummary>,
): void {
    const directSpecStub = bundleDiet.ResolveMobileBundleDietStub(spec, null);
    if (directSpecStub) {
        addStubToSummary(directSpecStub, summary, reExports);
        return;
    }
    const target = ResolveImportTarget(filePath, spec);
    if (!target) {
        if (!spec.startsWith('.')) {
            for (const entry of reExports) summary.Direct.add(entry.Exported);
        } else {
            summary.HasUnresolvedWildcard = true;
        }
        return;
    }
    const targetStub = bundleDiet.ResolveMobileBundleDietStub(spec, target);
    if (targetStub) {
        addStubToSummary(targetStub, summary, reExports);
        return;
    }
    const child = CollectEffectiveExports(target, visited, cache);
    for (const [k, v] of child.StubExports) summary.StubExports.set(k, v);

    for (const entry of reExports) {
        if (child.Direct.has(entry.Original)) {
            summary.Direct.add(entry.Exported);
            const stubSym = child.StubSymbolValues.get(entry.Original);
            if (stubSym) summary.StubSymbolValues.set(entry.Exported, stubSym);
        } else if (child.HasUnresolvedWildcard && child.StubExports.size === 0) {
            summary.Direct.add(entry.Exported);
        }
    }
}

/**
 * Recursively computes what runtime exports a JS barrel exposes AFTER applying Metro
 * `metro-bundle-diet.cjs` stubs — resolving both `export * from '...'` and named
 * `export { A, B as C } from '...'` re-export chains.
 */
export function CollectEffectiveExports(
    filePath: string,
    visited: Set<string> = new Set(),
    cache: Map<string, ExportSummary> = new Map(),
): ExportSummary {
    const cached = cache.get(filePath);
    if (cached) return cached;

    const summary: ExportSummary = {
        Direct: new Set<string>(),
        StubExports: new Map(),
        StubSymbolValues: new Map(),
        HasUnresolvedWildcard: false,
    };
    if (visited.has(filePath) || !existsSync(filePath)) return summary;
    visited.add(filePath);

    const selfStub = bundleDiet.ResolveMobileBundleDietStub(`./${basename(filePath)}`, filePath);
    if (selfStub) {
        addStubToSummary(selfStub, summary);
        cache.set(filePath, summary);
        return summary;
    }

    const src = readFileSync(filePath, 'utf8');
    const sf = parseSourceFile(src, filePath);

    for (const stmt of sf.statements) {
        collectDirectStatementExports(stmt, summary.Direct);
        if (!ts.isExportDeclaration(stmt) || stmt.isTypeOnly || !stmt.moduleSpecifier) continue;
        if (!ts.isStringLiteral(stmt.moduleSpecifier)) continue;

        const spec = stmt.moduleSpecifier.text;
        if (!stmt.exportClause) {
            applyWildcardReExport(filePath, spec, summary, visited, cache);
        } else if (ts.isNamespaceExport(stmt.exportClause)) {
            summary.Direct.add(stmt.exportClause.name.text);
        } else if (ts.isNamedExports(stmt.exportClause)) {
            const reExports: ReExportedName[] = [];
            for (const el of stmt.exportClause.elements) {
                if (el.isTypeOnly) continue;
                reExports.push({
                    Original: (el.propertyName ?? el.name).text,
                    Exported: el.name.text,
                });
            }
            if (reExports.length > 0) {
                applyNamedReExport(filePath, spec, reExports, summary, visited, cache);
            }
        }
    }

    cache.set(filePath, summary);
    return summary;
}

export function CollectTransitiveMJPackages(): TransitivePackageInfo[] {
    const visited = new Set<string>();
    const results: TransitivePackageInfo[] = [];

    const visit = (pkgDir: string): void => {
        const pkgJsonPath = join(pkgDir, 'package.json');
        if (!existsSync(pkgJsonPath)) return;
        const pkg = JSON.parse(readFileSync(pkgJsonPath, 'utf8')) as { dependencies?: Record<string, string> };
        for (const dep of Object.keys(pkg.dependencies ?? {})) {
            if (!dep.startsWith('@memberjunction/') || visited.has(dep)) continue;
            visited.add(dep);
            if (bundleDiet.ResolveMobileBundleDietStub(dep, null)) continue;
            const resolved = ResolvePackageDir(pkgDir, dep);
            if (!resolved) continue;
            results.push({ Name: dep, Dir: resolved });
            visit(resolved);
        }
    };

    visit(MOBILE_APP_ROOT);
    return results;
}

function formatUsageLabel(binding: ImportedSymbolBinding, kinds: ReadonlySet<TopLevelUsageKind>): string {
    const aliasNote = binding.Local !== binding.Exported ? ` (aliased as ${binding.Local})` : '';
    const kindList = Array.from(kinds).sort().join('/');
    return `${binding.Exported}${aliasNote} [${kindList}]`;
}

function checkDirectStubBinding(
    filePath: string,
    specifier: string,
    targetStub: string,
    binding: ImportedSymbolBinding,
    kinds: ReadonlySet<TopLevelUsageKind>,
    crashes: string[],
): void {
    const loaded = require(targetStub) as StubModuleExports;
    if (typeof loaded[binding.Exported] !== 'function') {
        crashes.push(
            `${relative(REPO_ROOT, filePath)} uses ${formatUsageLabel(binding, kinds)} from "${specifier}" -> stub ${basename(targetStub)} exports ${typeof loaded[binding.Exported]}`,
        );
    }
}

function checkBarrelExportBinding(
    filePath: string,
    specifier: string,
    resolved: string,
    summary: ExportSummary,
    binding: ImportedSymbolBinding,
    kinds: ReadonlySet<TopLevelUsageKind>,
    crashes: string[],
): void {
    if (!summary.Direct.has(binding.Exported)) {
        crashes.push(
            `${relative(REPO_ROOT, filePath)} uses ${formatUsageLabel(binding, kinds)} from "${specifier}" (${relative(REPO_ROOT, resolved)}), but Metro stubs eliminated "${binding.Exported}" from its exports`,
        );
        return;
    }
    const stubEntry = summary.StubSymbolValues.get(binding.Exported);
    if (stubEntry && typeof stubEntry.Value !== 'function') {
        crashes.push(
            `${relative(REPO_ROOT, filePath)} uses ${formatUsageLabel(binding, kinds)} from "${specifier}" -> stub ${basename(stubEntry.StubFile)} exports non-function (${typeof stubEntry.Value})`,
        );
    }
}

/**
 * Scans a single TS/JS source file for top-level calls, `new`, or `extends` references
 * to imported bindings whose target module or barrel export was eliminated or non-callable
 * under `metro-bundle-diet.cjs`.
 */
export function ScanFileForStubCrashes(
    filePath: string,
    exportCache: Map<string, ExportSummary> = new Map(),
): string[] {
    const src = readFileSync(filePath, 'utf8');
    const topUsages = CollectTopLevelImportUsages(src, filePath);
    if (topUsages.length === 0) return [];

    const usagesByLocal = new Map<string, Set<TopLevelUsageKind>>();
    for (const usage of topUsages) {
        let set = usagesByLocal.get(usage.Local);
        if (!set) {
            set = new Set();
            usagesByLocal.set(usage.Local, set);
        }
        set.add(usage.Kind);
    }

    const crashes: string[] = [];
    for (const imp of ParseNamedImports(src, filePath)) {
        const usedBindings = imp.Bindings.filter((b) => usagesByLocal.has(b.Local));
        if (usedBindings.length === 0) continue;

        const directStub = bundleDiet.ResolveMobileBundleDietStub(imp.Specifier, null);
        const resolved = directStub ? null : ResolveImportTarget(filePath, imp.Specifier);
        const targetStub =
            directStub ?? (resolved ? bundleDiet.ResolveMobileBundleDietStub(imp.Specifier, resolved) : null);

        if (targetStub) {
            for (const binding of usedBindings) {
                checkDirectStubBinding(filePath, imp.Specifier, targetStub, binding, usagesByLocal.get(binding.Local)!, crashes);
            }
            continue;
        }

        if (!resolved || (!resolved.endsWith('.js') && !resolved.endsWith('.mjs') && !resolved.endsWith('.cjs'))) continue;
        const summary = CollectEffectiveExports(resolved, new Set(), exportCache);
        if (summary.StubExports.size === 0) continue;

        for (const binding of usedBindings) {
            checkBarrelExportBinding(filePath, imp.Specifier, resolved, summary, binding, usagesByLocal.get(binding.Local)!, crashes);
        }
    }

    return crashes;
}
