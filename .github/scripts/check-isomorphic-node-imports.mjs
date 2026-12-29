#!/usr/bin/env node
/**
 * CI gate: Isomorphic / Browser-Reachable Node Built-in & Server-Package Import Guard.
 *
 * Prevents Node.js built-in modules (`node:*`, `fs`, `crypto`, `path`, `fs/promises`,
 * `node:stream/web`, `timers/promises`, etc.) and server-only `@memberjunction/*` packages
 * (canonical `SERVER_ONLY_PACKAGES` / `DENY` from `check-browser-manifest-leakage.mjs`) from
 * entering any browser-reachable, client-only, or isomorphic workspace package — either directly
 * or transitively through workspace `dependencies` / `peerDependencies`.
 *
 * ## Why this complements `check-browser-manifest-leakage.mjs`
 *
 * `check-browser-manifest-leakage.mjs` inspects the committed `@RegisterClass` manifests and two
 * bootstrap `package.json` files. It cannot catch:
 *   1. A direct or transitive Node built-in import inside an isomorphic package (e.g., `@memberjunction/core`,
 *      `@memberjunction/core-entities`, `@memberjunction/ai-core-plus`, `@memberjunction/actions-base`)
 *      or inside any Angular/Web package's `src/` tree.
 *   2. A server-only dependency introduced transitively (e.g. `actions-base -> code-execution -> network-utils`)
 *      that contributes no `@RegisterClass` class to the bootstrap manifests.
 *
 * ## How it works
 *
 * 1. **Auto-discovery:** Reads every `packages/**\/package.json` (skipping `node_modules`, `dist`, tests),
 *    starts from all browser roots (`packages/MJExplorer`, `packages/Angular/Bootstrap`,
 *    `packages/Angular/BootstrapLite`, every package under `packages/Angular/**`, `packages/Web/**`,
 *    `packages/AngularElements/**`, `packages/React/runtime`) plus explicit core isomorphic roots
 *    (`@memberjunction/global`, `@memberjunction/core`, `@memberjunction/core-entities`,
 *    `@memberjunction/ai-core-plus`, `@memberjunction/graphql-dataprovider`), and walks workspace
 *    `dependencies` and `peerDependencies` transitively.
 * 2. **Guard 1 — Zero Node built-in imports in production runtime source:** Parses every non-test
 *    runtime source file (`src/**`, `types/**`) with the TypeScript compiler AST and rejects runtime
 *    `import`, `export ... from`, `import = require(...)`, dynamic `import('...')`, and `require('...')`
 *    targeting any Node built-in (including `node:*` prefixes and subpaths such as `fs/promises`,
 *    `node:stream/web`, `timers/promises`). Pure `import type` / `export type` bindings are skipped.
 * 3. **Guard 2 — Zero server-only `@memberjunction/*` dependencies or imports:** Shares `SERVER_ONLY_PACKAGES`
 *    (`DENY`) from `check-browser-manifest-leakage.mjs` and rejects any browser-reachable/isomorphic
 *    package whose `package.json` (`dependencies` / `peerDependencies`) or production runtime source
 *    imports a denylisted server package.
 *
 * Usage:
 *   node .github/scripts/check-isomorphic-node-imports.mjs               # scan repo root
 *   node .github/scripts/check-isomorphic-node-imports.mjs --root <dir>  # scan custom root
 *   node .github/scripts/check-isomorphic-node-imports.mjs --json        # emit JSON summary
 *
 * Exit codes:
 *   0 = clean, 1 = violation(s) found, 2 = misconfiguration / bad CLI args.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, extname, join, relative, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ts from 'typescript';
import { SERVER_ONLY_PACKAGES, packageNameOf } from './check-browser-manifest-leakage.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.mts', '.cts', '.mjs', '.cjs', '.js', '.jsx']);
const SKIP_DIRS = new Set([
    'node_modules',
    'dist',
    'build',
    'coverage',
    '__tests__',
    '__mocks__',
    'fixtures',
    '.git',
    '.angular',
    '.turbo',
    'bundled-libs',
    'vendor',
]);
const SOURCE_ROOT_SUBDIRS = ['src', 'types'];

export const BROWSER_EXACT_ROOT_DIRS = new Set([
    'packages/MJExplorer',
    'packages/Angular/Bootstrap',
    'packages/Angular/BootstrapLite',
    'packages/React/runtime',
]);

export const BROWSER_ROOT_DIR_PREFIXES = [
    'packages/Angular/',
    'packages/Web/',
    'packages/AngularElements/',
];

export const ISOMORPHIC_ROOT_NAMES = new Set([
    '@memberjunction/global',
    '@memberjunction/core',
    '@memberjunction/core-entities',
    '@memberjunction/ai-core-plus',
    '@memberjunction/graphql-dataprovider',
]);

/**
 * Narrow, exact-file + exact-specifier allowlist for documented Node-only build/CLI scripts
 * that live inside a browser-reachable package's `src/` tree but are never exported to or
 * bundled by browser consumers. Never exempt a whole package or directory.
 */
export const DEFAULT_PATH_ALLOWLIST = new Map([
    [
        'packages/UI/primitives-core/src/catalog/cli.ts',
        {
            specifiers: new Set(['node:fs', 'node:path', 'node:url']),
            reason:
                'Build/CI CLI entrypoint (catalog:generate / gates:run) compiled via tsconfig.catalog.json; not exported by src/index.ts or src/catalog/index.ts and never bundled into browser apps.',
        },
    ],
    [
        'packages/UI/display-core/src/catalog/cli.ts',
        {
            specifiers: new Set(['node:fs', 'node:path', 'node:url']),
            reason:
                'Build/CI CLI entrypoint (catalog:generate / gates:run); not exported by src/index.ts or src/catalog/index.ts and never bundled into browser apps.',
        },
    ],
    [
        'packages/AI/ComputerUse/src/browser/HeadlessBrowserEngine.ts',
        {
            specifiers: new Set(['node:fs/promises', 'node:path']),
            reason:
                'Node-only Playwright browser lifecycle engine; browser-reachable packages (@memberjunction/ng-browser-extension -> @memberjunction/browser-extension-core) only import the Playwright-free @memberjunction/computer-use/browser-probe subpath.',
        },
    ],
    [
        'packages/AI/ComputerUse/src/browser/PlaywrightBrowserAdapter.ts',
        {
            specifiers: new Set(['node:dns/promises']),
            reason:
                'Node-only Playwright browser adapter enforcing DNS-resolved private-network SSRF checks (SEC-27); browser-reachable packages only import the Playwright-free @memberjunction/computer-use/browser-probe subpath.',
        },
    ],
]);

// Build Node built-in lookup sets once from `node:module`'s canonical `builtinModules`.
const { ALL_BUILTIN_NAMES, BARE_BUILTIN_NAMES } = (() => {
    const all = new Set();
    const bare = new Set();
    for (const mod of builtinModules) {
        if (mod.startsWith('node:')) {
            all.add(mod.slice('node:'.length));
        } else {
            all.add(mod);
            bare.add(mod);
        }
    }
    return { ALL_BUILTIN_NAMES: all, BARE_BUILTIN_NAMES: bare };
})();

/** Normalize OS path separators to forward slashes so rules/allowlists are cross-platform. */
function toPosix(relPath) {
    return relPath.replaceAll('\\', '/');
}

/**
 * Returns true when `specifier` targets a Node.js built-in module (with or without `node:` prefix,
 * including subpaths like `fs/promises`, `node:stream/web`, `timers/promises`).
 */
export function isNodeBuiltin(specifier) {
    if (!specifier || typeof specifier !== 'string') {
        return false;
    }
    if (specifier.startsWith('.') || specifier.startsWith('/') || specifier.startsWith('#')) {
        return false;
    }
    if (specifier.startsWith('node:')) {
        const bare = specifier.slice('node:'.length);
        if (!bare) {
            return false;
        }
        const root = bare.split('/')[0];
        return ALL_BUILTIN_NAMES.has(bare) || ALL_BUILTIN_NAMES.has(root) || bare.length > 0;
    }
    // Reject non-node URI schemes such as file:, http:, https:, data:, C:\...
    if (/^[a-zA-Z][a-zA-Z+.-]*:/.test(specifier)) {
        return false;
    }
    const root = specifier.split('/')[0];
    return BARE_BUILTIN_NAMES.has(specifier) || BARE_BUILTIN_NAMES.has(root);
}

/** Strips parentheses, `as`, `satisfies`, `<T>x`, and `!` around an expression. */
function unwrapExpression(expr) {
    let cur = expr;
    while (
        ts.isParenthesizedExpression(cur) ||
        ts.isAsExpression(cur) ||
        ts.isSatisfiesExpression(cur) ||
        ts.isTypeAssertionExpression(cur) ||
        ts.isNonNullExpression(cur)
    ) {
        cur = cur.expression;
    }
    return cur;
}

function extractStringLiteral(expr) {
    const cur = unwrapExpression(expr);
    return ts.isStringLiteral(cur) || ts.isNoSubstitutionTemplateLiteral(cur) ? cur.text : null;
}

/** Recovers a `const <name> = '<literal>'` declared directly in an enclosing scope. */
function constLiteralInScope(node, name) {
    for (let scope = node.parent; scope; scope = scope.parent) {
        if (!(ts.isSourceFile(scope) || ts.isBlock(scope) || ts.isModuleBlock(scope))) {
            continue;
        }
        for (const stmt of scope.statements) {
            if (!ts.isVariableStatement(stmt) || !(stmt.declarationList.flags & ts.NodeFlags.Const)) {
                continue;
            }
            for (const decl of stmt.declarationList.declarations) {
                if (ts.isIdentifier(decl.name) && decl.name.text === name && decl.initializer) {
                    return extractStringLiteral(decl.initializer);
                }
            }
        }
    }
    return null;
}

function resolveCallArgumentSpecifier(callNode) {
    if (callNode.arguments.length === 0) {
        return null;
    }
    const arg = unwrapExpression(callNode.arguments[0]);
    return ts.isIdentifier(arg) ? constLiteralInScope(callNode, arg.text) : extractStringLiteral(arg);
}

function isImportClauseAllTypeOnly(clause) {
    if (!clause) {
        return false; // bare side-effect `import '...'` evaluates at runtime
    }
    if (clause.isTypeOnly) {
        return true;
    }
    if (clause.name) {
        return false; // default value import
    }
    if (clause.namedBindings) {
        if (ts.isNamespaceImport(clause.namedBindings)) {
            return false;
        }
        if (ts.isNamedImports(clause.namedBindings)) {
            const els = clause.namedBindings.elements;
            return els.length > 0 && els.every((el) => el.isTypeOnly);
        }
    }
    return false;
}

function isExportDeclAllTypeOnly(node) {
    if (node.isTypeOnly) {
        return true;
    }
    if (node.exportClause && ts.isNamedExports(node.exportClause)) {
        const els = node.exportClause.elements;
        return els.length > 0 && els.every((el) => el.isTypeOnly);
    }
    return false;
}

function isRequireCall(node) {
    if (!ts.isCallExpression(node) || node.arguments.length === 0) {
        return false;
    }
    if (ts.isIdentifier(node.expression) && node.expression.text === 'require') {
        return true;
    }
    if (
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === 'require' &&
        ts.isIdentifier(node.expression.expression) &&
        (node.expression.expression.text === 'module' ||
            node.expression.expression.text === 'globalThis' ||
            node.expression.expression.text === 'window')
    ) {
        return true;
    }
    return false;
}

function scriptKindForFile(fileName) {
    const ext = extname(fileName).toLowerCase();
    if (ext === '.tsx') return ts.ScriptKind.TSX;
    if (ext === '.jsx') return ts.ScriptKind.JSX;
    if (ext === '.js' || ext === '.mjs' || ext === '.cjs') return ts.ScriptKind.JS;
    return ts.ScriptKind.TS;
}

/**
 * Extracts all runtime module specifiers (`{ spec, line, kind }`) from a TS/JS source file.
 * Pure type-only imports/exports (`import type`, `import { type X }`, `export type`,
 * `export { type X }`, `import type x = require(...)`, `typeof import(...)`) are skipped.
 */
export function extractRuntimeImportSpecifiers(sourceText, fileName = 'file.ts') {
    const sf = ts.createSourceFile(fileName, sourceText, ts.ScriptTarget.Latest, true, scriptKindForFile(fileName));
    const found = [];

    const record = (node, kind, spec) => {
        if (!spec) {
            return;
        }
        const line = ts.getLineAndCharacterOfPosition(sf, node.getStart(sf)).line + 1;
        found.push({ spec, line, kind });
    };

    const visit = (node) => {
        if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
            if (!isImportClauseAllTypeOnly(node.importClause)) {
                record(node, 'import', node.moduleSpecifier.text);
            }
        } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
            if (!isExportDeclAllTypeOnly(node)) {
                record(node, 'export', node.moduleSpecifier.text);
            }
        } else if (
            ts.isImportEqualsDeclaration(node) &&
            !node.isTypeOnly &&
            ts.isExternalModuleReference(node.moduleReference) &&
            ts.isStringLiteralLike(node.moduleReference.expression)
        ) {
            record(node, 'import-equals', node.moduleReference.expression.text);
        } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
            const spec = resolveCallArgumentSpecifier(node);
            if (spec !== null) {
                record(node, 'dynamic-import', spec);
            }
        } else if (isRequireCall(node)) {
            const spec = resolveCallArgumentSpecifier(node);
            if (spec !== null) {
                record(node, 'require', spec);
            }
        }
        ts.forEachChild(node, visit);
    };

    visit(sf);
    return found;
}

/** Returns true if a file inside `src/` / `types/` is a non-test production runtime source file. */
export function isRuntimeSourceFile(fileName) {
    const ext = extname(fileName).toLowerCase();
    if (!SOURCE_EXTENSIONS.has(ext)) {
        return false;
    }
    if (/\.d\.[cm]?ts$/i.test(fileName)) {
        return false;
    }
    if (/\.(test|spec)\.[cm]?[jt]sx?$/i.test(fileName)) {
        return false;
    }
    if (/^vitest\.config\.[cm]?[jt]sx?$/i.test(fileName)) {
        return false;
    }
    if (/^test-setup(\.[^.]+)?\.[cm]?[jt]sx?$/i.test(fileName)) {
        return false;
    }
    return true;
}

/** Collects all non-test runtime source files inside a package's `src/` (and `types/`) trees. */
export function collectRuntimeSourceFiles(pkgDir) {
    const files = [];
    for (const sub of SOURCE_ROOT_SUBDIRS) {
        const startDir = join(pkgDir, sub);
        if (!existsSync(startDir)) {
            continue;
        }
        const walk = (dir) => {
            for (const entry of readdirSync(dir, { withFileTypes: true })) {
                const fullPath = join(dir, entry.name);
                if (entry.isDirectory()) {
                    if (!SKIP_DIRS.has(entry.name)) {
                        walk(fullPath);
                    }
                    continue;
                }
                if (entry.isFile() && isRuntimeSourceFile(entry.name)) {
                    files.push(fullPath);
                }
            }
        };
        walk(startDir);
    }
    return files.sort();
}

/**
 * Discovers every workspace package under `<root>/packages`.
 * Returns a Map<packageName, { name, dir, relDir, manifest }>.
 */
export function collectWorkspacePackages(root) {
    const packagesRoot = join(root, 'packages');
    const byName = new Map();
    if (!existsSync(packagesRoot)) {
        return byName;
    }

    const walk = (dir) => {
        const pkgPath = join(dir, 'package.json');
        if (existsSync(pkgPath)) {
            try {
                const manifest = JSON.parse(readFileSync(pkgPath, 'utf8'));
                if (typeof manifest.name === 'string' && manifest.name.length > 0) {
                    const relDir = toPosix(relative(root, dir));
                    if (byName.has(manifest.name)) {
                        const existing = byName.get(manifest.name);
                        throw new Error(`Duplicate workspace package name '${manifest.name}': ${existing.relDir} vs ${relDir}`);
                    }
                    byName.set(manifest.name, { name: manifest.name, dir, relDir, manifest });
                }
            } catch (err) {
                if (err.message.startsWith('Duplicate workspace package name')) {
                    throw err;
                }
                // Ignore unparseable synthetic or fixture manifests
            }
        }
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            if (!entry.isDirectory() || SKIP_DIRS.has(entry.name)) {
                continue;
            }
            walk(join(dir, entry.name));
        }
    };

    walk(packagesRoot);
    return byName;
}

export function isBrowserOrIsomorphicRoot(pkgInfo, options = {}) {
    const exactDirs = options.exactRootDirs ?? BROWSER_EXACT_ROOT_DIRS;
    const dirPrefixes = options.rootDirPrefixes ?? BROWSER_ROOT_DIR_PREFIXES;
    const isomorphicNames = options.isomorphicRootNames ?? ISOMORPHIC_ROOT_NAMES;

    if (isomorphicNames.has(pkgInfo.name)) {
        return true;
    }
    if (exactDirs.has(pkgInfo.relDir)) {
        return true;
    }
    return dirPrefixes.some((prefix) => pkgInfo.relDir.startsWith(prefix));
}

/**
 * Computes the transitive closure of browser-reachable / isomorphic workspace packages
 * starting from all browser roots and explicit isomorphic core roots, walking workspace
 * `dependencies` and `peerDependencies`.
 */
export function discoverBrowserReachablePackages(workspace, options = {}) {
    const reachable = new Map();
    const queue = [];

    const sortedPackages = [...workspace.values()].sort((a, b) => a.name.localeCompare(b.name));
    for (const info of sortedPackages) {
        if (isBrowserOrIsomorphicRoot(info, options)) {
            reachable.set(info.name, { ...info, chain: [info.name] });
            queue.push(info.name);
        }
    }

    while (queue.length > 0) {
        const currentName = queue.shift();
        const current = reachable.get(currentName);
        const deps = [
            ...Object.keys(current.manifest.dependencies ?? {}),
            ...Object.keys(current.manifest.peerDependencies ?? {}),
        ];
        for (const dep of deps) {
            if (workspace.has(dep) && !reachable.has(dep)) {
                const depInfo = workspace.get(dep);
                reachable.set(dep, { ...depInfo, chain: [...current.chain, dep] });
                queue.push(dep);
            }
        }
    }

    return reachable;
}

/**
 * Scans one source file's runtime specifiers against Guard 1 (Node built-ins) and Guard 2
 * (denylisted server-only `@memberjunction/*` packages).
 */
export function scanRuntimeSourceFile(sourceText, relFile, pkgInfo, options = {}) {
    const serverDeny = options.serverOnlyPackages ?? SERVER_ONLY_PACKAGES;
    const allowlist = options.allowlist ?? DEFAULT_PATH_ALLOWLIST;
    const normalizedRel = toPosix(relFile);
    const allowedEntry = allowlist.get(normalizedRel);

    const nodeBuiltinViolations = [];
    const serverPkgViolations = [];

    for (const { spec, line, kind } of extractRuntimeImportSpecifiers(sourceText, normalizedRel)) {
        if (isNodeBuiltin(spec)) {
            if (allowedEntry?.specifiers?.has(spec)) {
                continue;
            }
            nodeBuiltinViolations.push({
                guard: 'node-builtin',
                pkg: pkgInfo.name,
                chain: pkgInfo.chain,
                file: normalizedRel,
                line,
                kind,
                spec,
            });
            continue;
        }

        const targetPkg = packageNameOf(spec);
        if (targetPkg !== null && serverDeny.has(targetPkg)) {
            serverPkgViolations.push({
                guard: 'server-pkg-import',
                pkg: pkgInfo.name,
                chain: pkgInfo.chain,
                file: normalizedRel,
                line,
                kind,
                spec,
                targetPkg,
            });
        }
    }

    return { nodeBuiltinViolations, serverPkgViolations };
}

/** Scans one package.json's runtime `dependencies` and `peerDependencies` against Guard 2. */
export function scanPackageManifest(pkgInfo, root, options = {}) {
    const serverDeny = options.serverOnlyPackages ?? SERVER_ONLY_PACKAGES;
    const relManifest = toPosix(relative(root, join(pkgInfo.dir, 'package.json')));
    const hits = [];

    for (const field of ['dependencies', 'peerDependencies']) {
        for (const dep of Object.keys(pkgInfo.manifest[field] ?? {})) {
            if (serverDeny.has(dep)) {
                hits.push({
                    guard: 'server-pkg-dep',
                    pkg: pkgInfo.name,
                    chain: pkgInfo.chain,
                    file: relManifest,
                    line: null,
                    field,
                    spec: dep,
                    targetPkg: dep,
                });
            }
        }
    }
    return hits;
}

/**
 * Runs both guards across all auto-discovered browser-reachable and isomorphic workspace
 * packages under `root`.
 */
export function scanIsomorphicNodeImports(root = REPO_ROOT, options = {}) {
    const workspace = collectWorkspacePackages(root);
    const reachable = discoverBrowserReachablePackages(workspace, options);
    const nodeBuiltinViolations = [];
    const serverPkgViolations = [];
    let scannedFilesCount = 0;

    for (const pkgInfo of reachable.values()) {
        serverPkgViolations.push(...scanPackageManifest(pkgInfo, root, options));
        const files = collectRuntimeSourceFiles(pkgInfo.dir);
        for (const absFile of files) {
            scannedFilesCount++;
            const relFile = toPosix(relative(root, absFile));
            const sourceText = readFileSync(absFile, 'utf8');
            const res = scanRuntimeSourceFile(sourceText, relFile, pkgInfo, options);
            nodeBuiltinViolations.push(...res.nodeBuiltinViolations);
            serverPkgViolations.push(...res.serverPkgViolations);
        }
    }

    const violations = [...nodeBuiltinViolations, ...serverPkgViolations];
    return {
        root,
        workspacePackagesCount: workspace.size,
        reachablePackagesCount: reachable.size,
        reachablePackages: [...reachable.keys()].sort(),
        scannedFilesCount,
        nodeBuiltinViolations,
        serverPkgViolations,
        violations,
    };
}

function parseCliArgs(argv) {
    let root = REPO_ROOT;
    let asJson = false;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '--json') {
            asJson = true;
        } else if (arg === '--root') {
            if (!argv[i + 1]) {
                throw new Error('--root requires a directory path');
            }
            root = resolve(argv[++i]);
        } else if (arg.startsWith('--root=')) {
            const val = arg.slice('--root='.length);
            if (!val) {
                throw new Error('--root= requires a directory path');
            }
            root = resolve(val);
        } else {
            throw new Error(`Unknown argument: ${arg}`);
        }
    }
    return { root, asJson };
}

export function main(argv = process.argv.slice(2)) {
    let parsed;
    try {
        parsed = parseCliArgs(argv);
    } catch (err) {
        console.error(`::error::check-isomorphic-node-imports: ${err.message}`);
        return 2;
    }

    const { root, asJson } = parsed;
    if (!existsSync(join(root, 'packages'))) {
        console.error(`::error::check-isomorphic-node-imports: packages directory not found under ${root}`);
        return 2;
    }

    let result;
    try {
        result = scanIsomorphicNodeImports(root);
    } catch (err) {
        console.error(`::error::check-isomorphic-node-imports: ${err.message}`);
        return 2;
    }

    if (asJson) {
        console.log(JSON.stringify(result, null, 2));
    }

    if (result.violations.length > 0) {
        for (const v of result.nodeBuiltinViolations) {
            console.error(
                `::error file=${v.file},line=${v.line}::Node built-in '${v.spec}' (${v.kind}) imported in browser-reachable/isomorphic package '${v.pkg}' at ${v.file}:${v.line} (reachable via: ${v.chain.join(' -> ')}).`
            );
        }
        for (const v of result.serverPkgViolations) {
            if (v.guard === 'server-pkg-dep') {
                console.error(
                    `::error file=${v.file}::Server-only package '${v.targetPkg}' declared in ${v.field} of browser-reachable/isomorphic package '${v.pkg}' (${v.file}; reachable via: ${v.chain.join(' -> ')}).`
                );
            } else {
                console.error(
                    `::error file=${v.file},line=${v.line}::Server-only package '${v.targetPkg}' (${v.kind} '${v.spec}') imported in browser-reachable/isomorphic package '${v.pkg}' at ${v.file}:${v.line} (reachable via: ${v.chain.join(' -> ')}).`
                );
            }
        }
        if (!asJson) {
            console.error(
                `\n❌ check-isomorphic-node-imports: ${result.violations.length} violation(s) across ` +
                    `${result.reachablePackagesCount} browser-reachable/isomorphic packages ` +
                    `(${result.nodeBuiltinViolations.length} Node built-in import(s), ` +
                    `${result.serverPkgViolations.length} server-only @memberjunction/* edge(s)).`
            );
        }
        return 1;
    }

    if (!asJson) {
        console.log(
            `✅ Isomorphic/browser Node-import guard passed (` +
                `${result.reachablePackagesCount} reachable/isomorphic packages, ` +
                `${result.scannedFilesCount} runtime source files scanned; ` +
                `0 Node built-in imports, 0 server-only @memberjunction/* edges).`
        );
    }
    return 0;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    process.exit(main());
}
