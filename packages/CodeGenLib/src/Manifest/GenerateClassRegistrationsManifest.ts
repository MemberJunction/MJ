/**
 * Build-time tool to generate an import manifest that prevents tree-shaking of
 * classes registered with @RegisterClass / @RegisterClassEx.
 *
 * The tool starts from the current app's package.json, walks its full transitive
 * dependency tree, scans each dependency's source for both register-decorator
 * forms, and generates a manifest importing only the packages that contain them.
 *
 * Usage (via MJCLI):
 *   mj codegen manifest --output ./src/generated/class-registrations-manifest.ts
 *
 * Or programmatically:
 *   import { generateClassRegistrationsManifest } from '@memberjunction/codegen-lib';
 *   await generateClassRegistrationsManifest({ outputPath: './src/generated/class-manifest.ts' });
 */

import ts from 'typescript';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { glob } from 'glob';
import { ordinalCompare } from '@memberjunction/global';

// ============================================================================
// Public Types
// ============================================================================

/**
 * Information about a class decorated with @RegisterClass
 */
export interface RegisteredClassInfo {
    /** The class name */
    className: string;
    /** Absolute path to the source file */
    filePath: string;
    /** The npm package name (e.g., @memberjunction/core) */
    packageName: string;
    /** The base class name from the decorator (first argument) */
    baseClassName?: string;
    /**
     * The registration key: the second positional argument of `RegisterClass`,
     * or the `key` property of the `RegisterClassEx` options bag. Undefined when
     * the decorator supplies no statically knowable key.
     */
    key?: string;
    /**
     * The `entity` the registration declares in its `RegisterClassEx` options bag
     * (`{ metadata: { entity: 'MJ: AI Agent Runs' } }`), when it is a string literal.
     * The lazy config indexes chunks by it, so a host can load every lazily registered
     * class for one entity (a form's panels) without knowing their keys.
     */
    metadataEntity?: string;
}

/**
 * Options for the manifest generator
 */
export interface GenerateManifestOptions {
    /**
     * Output path for the generated manifest file.
     */
    outputPath: string;

    /**
     * Directory containing the app's package.json.
     * Defaults to process.cwd().
     */
    appDir?: string;

    /**
     * If true, logs progress to console. Default: true
     */
    verbose?: boolean;

    /**
     * If provided, only include classes registered with these base classes.
     * Example: ['BaseEngine', 'BaseAction']
     */
    filterBaseClasses?: string[];

    /**
     * Glob patterns to exclude from scanning.
     */
    excludePatterns?: string[];

    /**
     * Package name prefixes to exclude from the dependency tree walk.
     * Any package whose name starts with one of these prefixes will be skipped entirely.
     * Useful for external consumers who import a pre-built manifest for framework packages
     * and only need to scan their own custom packages.
     *
     * @example ['@memberjunction'] — skips all @memberjunction/* packages
     */
    excludePackages?: string[];

    /**
     * When true (the default), compares manifest-imported packages against the
     * app's `package.json` dependencies and automatically adds any that are
     * missing. This prevents `MODULE_NOT_FOUND` errors after npm publish, since
     * transitive packages discovered during the dependency walk may not be
     * declared as direct dependencies.
     *
     * Set to false (or use `--no-sync-deps` in CLI) when generating supplemental
     * manifests that exclude framework packages — those dependencies are already
     * covered by the pre-built bootstrap manifest.
     *
     * Note: This modifies `package.json` only. You must run `npm install` at the
     * repo root afterwards to update the lockfile.
     *
     * @default true
     */
    syncDependencies?: boolean;

    /**
     * When true, scans compiled JavaScript files in dist/ directories for
     * packages that don't have src/ (e.g., npm-published packages).
     *
     * By default, the manifest generator only scans TypeScript source files
     * in src/ directories. Enable this flag to additionally discover
     * @RegisterClass decorators in pre-compiled dist/ output using AST parsing.
     *
     * Use this when your dependency tree includes npm-published packages
     * (not workspace-linked) that contain @RegisterClass decorators.
     *
     * @default false
     */
    scanDist?: boolean;

    /**
     * When set, generates a lazy-loading feature config file at this path.
     * The config maps @RegisterClass keys to dynamic import() loaders based on
     * each package's subpath exports in package.json.
     *
     * Includes all @RegisterClass classes with a key that are in packages
     * matching `excludePackages` AND have subpath exports defined in their
     * package.json. The subpath exports field is the package's declarative
     * marker that it supports lazy chunk loading.
     */
    lazyConfigPath?: string;

    /**
     * When true, the coverage audit treats gaps as fatal errors.
     * A gap is a @RegisterClass class that is neither in the eager manifest
     * nor reachable from any lazy chunk's subpath export.
     *
     * Use in CI to catch tree-shaking issues before merge.
     *
     * @default false
     */
    strict?: boolean;

    /**
     * Whether to use disk caching for the AST extraction.
     * When true (the default), loads and saves the AST cache to disk.
     * When false, uses in-memory caching only.
     *
     * @default true
     */
    useDiskCache?: boolean;

    /**
     * Optional explicit file path for the AST cache file.
     * If omitted and `useDiskCache` is true, the path is resolved automatically
     * via {@link ResolveDefaultAstCachePath}.
     */
    astCachePath?: string;
}

/**
 * Result of the manifest generation
 */
export interface GenerateManifestResult {
    /** Whether generation was successful */
    success: boolean;
    /** Path to the generated manifest file */
    outputPath: string;
    /** Whether the manifest file content changed and was written to disk */
    ManifestChanged: boolean;
    /** All classes found */
    classes: RegisteredClassInfo[];
    /** Unique packages that will be imported */
    packages: string[];
    /** Total packages in the dependency tree */
    totalDepsWalked: number;
    /**
     * Dependencies that were added to the app's package.json by the
     * syncDependencies step. Keys are package names, values are version strings.
     * Empty when syncDependencies is disabled or no packages were missing.
     */
    AddedDependencies: Record<string, string>;
    /** Any errors encountered */
    errors: string[];
    /** Whether the lazy config file content changed and was written to disk */
    LazyConfigChanged?: boolean;
}

/**
 * Represents a lazy-loadable chunk: a group of @RegisterClass keys
 * that are loaded together via a single dynamic import().
 */
/**
 * A single @RegisterClass entry within a lazy chunk, pairing the base class name with the key.
 * Used to generate compound lookup keys in the format 'BaseClassName::Key'.
 */
export interface LazyChunkEntry {
    /** The @RegisterClass key (second decorator argument, e.g., 'HomeDashboard') */
    key: string;
    /** The base class name (first decorator argument, e.g., 'BaseResourceComponent') */
    baseClassName: string;
    /** The literal `metadata.entity` the registration declares, if any (see {@link RegisteredClassInfo.metadataEntity}). */
    metadataEntity?: string;
}

export interface LazyChunk {
    /** The npm package name */
    packageName: string;
    /** The subpath export (e.g., './ai-dashboards.module') or '.' for whole-package chunks */
    subpath: string;
    /** The full import path for dynamic import (e.g., '@memberjunction/ng-dashboards/ai-dashboards.module') */
    importPath: string;
    /** The generated variable name for the chunk descriptor ({ chunkId, load }) */
    chunkVarName: string;
    /** The @RegisterClass entries (base class + key pairs) that map to this chunk */
    entries: LazyChunkEntry[];
}

// ============================================================================
// Dependency Tree Walking
// ============================================================================

interface PackageJsonInfo {
    name: string;
    dir: string;
    dependencies: Record<string, string>;
    devDependencies: Record<string, string>;
    peerDependencies: Record<string, string>;
}

/**
 * Reads and parses a package.json file, returning relevant info.
 */
function readPackageJson(dir: string): PackageJsonInfo | null {
    const pkgPath = path.join(dir, 'package.json');
    if (!fs.existsSync(pkgPath)) return null;

    try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
        return {
            name: pkg.name || path.basename(dir),
            dir,
            dependencies: pkg.dependencies || {},
            devDependencies: pkg.devDependencies || {},
            peerDependencies: pkg.peerDependencies || {}
        };
    } catch {
        return null;
    }
}

/**
 * Resolves a dependency name to its directory on disk.
 * Walks up node_modules directories from the starting point to handle hoisted packages.
 */
function resolvePackageDir(depName: string, fromDir: string): string | null {
    let searchDir = fromDir;
    const root = path.parse(searchDir).root;

    while (searchDir !== root) {
        const candidate = path.join(searchDir, 'node_modules', depName);
        if (fs.existsSync(path.join(candidate, 'package.json'))) {
            // Resolve symlinks (workspace packages are symlinked)
            try {
                const realPath = fs.realpathSync(candidate);
                return realPath;
            } catch {
                return candidate;
            }
        }
        searchDir = path.dirname(searchDir);
    }

    return null;
}

/**
 * Walks the full transitive dependency tree starting from an app's package.json.
 * Returns all unique package directories found (deduplicated by resolved real path).
 */
/**
 * Checks whether a package name matches any of the given exclusion prefixes.
 */
function isPackageExcluded(packageName: string, excludePackages: string[]): boolean {
    return excludePackages.some(prefix => packageName.startsWith(prefix));
}

function isWorkspaceSourceDir(dir: string): boolean {
    const normalized = dir.replace(/\\/g, '/');
    return !normalized.includes('/node_modules/') && !normalized.includes('/.pnpm/');
}

function resolvePackageDirMemo(
    depName: string,
    searchDir: string,
    root: string,
    cache: Map<string, string | null>
): string | null {
    if (searchDir === root) return null;
    const key = `${searchDir}::${depName}`;
    if (cache.has(key)) {
        return cache.get(key)!;
    }

    const candidate = path.join(searchDir, 'node_modules', depName);
    let resolved: string | null;
    if (fs.existsSync(path.join(candidate, 'package.json'))) {
        try {
            resolved = fs.realpathSync(candidate);
        } catch {
            resolved = candidate;
        }
    } else {
        const parent = path.dirname(searchDir);
        resolved = parent === searchDir ? null : resolvePackageDirMemo(depName, parent, root, cache);
    }

    cache.set(key, resolved);
    return resolved;
}

function walkDependencyTree(
    appDir: string,
    log: (msg: string) => void,
    excludePackages: string[] = [],
    includeRootDevDependencies: boolean = true
): Map<string, string> {
    // Map of package name -> resolved directory
    const visited = new Map<string, string>();
    const queue: Array<{ depName: string; fromDir: string }> = [];
    const queuedPairs = new Set<string>();
    const resolveCache = new Map<string, string | null>();
    const pkgJsonCache = new Map<string, PackageJsonInfo | null>();

    const readPkgCached = (dir: string): PackageJsonInfo | null => {
        if (pkgJsonCache.has(dir)) return pkgJsonCache.get(dir)!;
        const parsed = readPackageJson(dir);
        pkgJsonCache.set(dir, parsed);
        return parsed;
    };

    const resolveCached = (depName: string, fromDir: string): string | null => {
        const root = path.parse(fromDir).root;
        return resolvePackageDirMemo(depName, fromDir, root, resolveCache);
    };

    const enqueueEdge = (depName: string, fromDir: string): void => {
        const pairKey = `${fromDir}::${depName}`;
        if (queuedPairs.has(pairKey)) return;
        queuedPairs.add(pairKey);
        queue.push({ depName, fromDir });
    };

    // Start with the app's own package.json
    const appPkg = readPkgCached(appDir);
    if (!appPkg) {
        log(`No package.json found in ${appDir}`);
        return visited;
    }

    if (excludePackages.length > 0) {
        log(`Excluding packages matching: ${excludePackages.join(', ')}`);
    }

    // Seed queue with the root app's direct dependencies. devDeps are included by default
    // (eager manifests may legitimately register classes from build-time packages), but the
    // lazy-config walk passes false: lazy chunks become dynamic import() statements in a
    // BROWSER bundle, and a build tool in devDependencies (e.g. @memberjunction/cli) must not
    // drag its server-side dependency tree into the app's lazy-load surface.
    const allDeps = includeRootDevDependencies
        ? { ...appPkg.dependencies, ...appPkg.devDependencies }
        : { ...appPkg.dependencies };
    for (const depName of Object.keys(allDeps)) {
        enqueueEdge(depName, appDir);
    }

    while (queue.length > 0) {
        const { depName, fromDir } = queue.shift()!;

        // If already visited, prefer live workspace package directories over node_modules/.pnpm tarball copies
        if (visited.has(depName)) {
            const existingDir = visited.get(depName)!;
            if (isWorkspaceSourceDir(existingDir)) continue;
            const candidateDir = resolveCached(depName, fromDir);
            if (!candidateDir || candidateDir === existingDir || !isWorkspaceSourceDir(candidateDir)) {
                continue;
            }
            log(`Preferring workspace source for ${depName}: ${candidateDir} (over ${existingDir})`);
            visited.set(depName, candidateDir);
            const upgradedPkg = readPkgCached(candidateDir);
            if (upgradedPkg) {
                for (const transitiveDep of Object.keys(upgradedPkg.dependencies)) {
                    const existingTransitive = visited.get(transitiveDep);
                    if (!existingTransitive || !isWorkspaceSourceDir(existingTransitive)) {
                        enqueueEdge(transitiveDep, candidateDir);
                    }
                }
            }
            continue;
        }

        // Skip packages matching exclusion prefixes
        if (isPackageExcluded(depName, excludePackages)) continue;

        // Resolve to actual directory on disk
        const depDir = resolveCached(depName, fromDir);
        if (!depDir) continue; // External package not found locally, skip

        visited.set(depName, depDir);

        // Read this package's dependencies and add to queue (only dependencies, not devDeps for transitive)
        const depPkg = readPkgCached(depDir);
        if (depPkg) {
            for (const transitiveDep of Object.keys(depPkg.dependencies)) {
                const existingTransitive = visited.get(transitiveDep);
                if (!existingTransitive || !isWorkspaceSourceDir(existingTransitive)) {
                    enqueueEdge(transitiveDep, depDir);
                }
            }
        }
    }

    return visited;
}

/**
 * Test helper for walking the dependency tree.
 */
export function WalkDependencyTreeForTest(
    appDir: string,
    log?: (msg: string) => void,
    excludePackages: string[] = [],
    includeRootDevDependencies: boolean = true
): Map<string, string> {
    return walkDependencyTree(appDir, log || (() => {}), excludePackages, includeRootDevDependencies);
}

// ============================================================================
// Source Scanning
// ============================================================================

/**
 * Result of finding scannable files in a package directory.
 * Indicates whether source (.ts) or compiled (.js) files were found.
 */
interface FindFilesResult {
    /** The discovered file paths */
    files: string[];
    /** Whether these are compiled JS files from dist/ (true) or TS source from src/ (false) */
    isCompiledJS: boolean;
}

/**
 * Finds scannable files in a package directory.
 * Prefers TypeScript source files from src/, but falls back to compiled JS
 * files in dist/ when src/ doesn't exist (e.g., npm-published packages).
 */
async function findScannableFiles(packageDir: string, excludePatterns: string[], scanDist: boolean): Promise<FindFilesResult> {
    const srcDir = path.join(packageDir, 'src');
    if (fs.existsSync(srcDir)) {
        const files = await findSourceFiles(srcDir, excludePatterns);
        return { files, isCompiledJS: false };
    }

    // Only scan dist/ when explicitly opted in via --scan-dist
    if (scanDist) {
        const distDir = path.join(packageDir, 'dist');
        if (fs.existsSync(distDir)) {
            const files = await findDistFiles(distDir, excludePatterns);
            return { files, isCompiledJS: true };
        }
    }

    return { files: [], isCompiledJS: false };
}

/**
 * Returns true if the given file path lives inside a `__tests__` or `__mocks__`
 * directory or carries a `.test.*` / `.spec.*` extension.
 *
 * Used both alongside glob ignore patterns and as a post-glob filter so that
 * test/spec/mock files never leak into generated class-registration manifests
 * regardless of whether `src/` or `dist/` is scanned.
 */
export function IsTestOrMockFilePath(filePath: string): boolean {
    return /(?:^|[\\/])(?:__tests__|__mocks__)(?:[\\/]|$)|\.(?:test|spec)\.(?:ts|js|mjs|cjs)$/i.test(filePath);
}

/**
 * Finds all TypeScript source files in a package's src/ directory.
 */
async function findSourceFiles(srcDir: string, excludePatterns: string[]): Promise<string[]> {
    const defaultExcludes = [
        '**/node_modules/**',
        '**/dist/**',
        '**/build/**',
        '**/.git/**',
        '**/__tests__/**',
        '**/__mocks__/**',
        '**/*.d.ts',
        '**/*.spec.ts',
        '**/*.test.ts',
        ...excludePatterns.map(p => `**/${p}/**`)
    ];

    const files = await glob('**/*.ts', {
        cwd: srcDir,
        absolute: true,
        ignore: defaultExcludes,
        nodir: true
    });
    return files.filter(f => !IsTestOrMockFilePath(f));
}

/**
 * Finds compiled JavaScript files in a package's dist/ directory.
 * Used as a fallback when src/ doesn't exist (npm-published packages).
 */
async function findDistFiles(distDir: string, excludePatterns: string[]): Promise<string[]> {
    const defaultExcludes = [
        '**/node_modules/**',
        '**/.git/**',
        '**/__tests__/**',
        '**/__mocks__/**',
        '**/*.d.ts',
        '**/*.d.ts.map',
        '**/*.js.map',
        '**/*.min.js',
        '**/*.spec.{js,mjs,cjs}',
        '**/*.test.{js,mjs,cjs}',
        ...excludePatterns.map(p => `**/${p}/**`)
    ];

    const files = await glob('**/*.{js,mjs,cjs}', {
        cwd: distDir,
        absolute: true,
        ignore: defaultExcludes,
        nodir: true
    });
    return files.filter(f => !IsTestOrMockFilePath(f));
}

/**
 * Decorator identifiers that register a class with the MJGlobal class factory.
 *
 * Both forms must be recognized: `RegisterClass` is the classic positional
 * signature, `RegisterClassEx` the options-bag variant that MJGlobal's own
 * docs recommend for new code. Matching only one of them silently omits the
 * other's classes from the manifest AND from the coverage audit meant to
 * catch such gaps (issue #3944).
 */
const REGISTER_DECORATORS = new Set(['RegisterClass', 'RegisterClassEx']);

/**
 * Pulls the registration `key` out of a register-decorator argument list,
 * handling both signatures:
 *
 *   RegisterClass(baseClass, 'key', priority?, ...)     -> args[1] is a string literal
 *   RegisterClassEx(baseClass, { key: 'key', ... })     -> args[1] is an options bag
 *
 * `args[0]` (the base class identifier) is identical in both forms, so only the
 * key extraction differs. Returns undefined when there is no statically
 * knowable key (absent, null, or a non-literal expression) — the same treatment
 * the positional form already gave a non-literal second argument.
 */
function extractRegistrationKey(args: ts.NodeArray<ts.Expression>): string | undefined {
    if (args.length < 2) return undefined;
    const second = args[1];

    // Positional form: RegisterClass(baseClass, 'key')
    if (ts.isStringLiteral(second)) return second.text;

    // Options-bag form: RegisterClassEx(baseClass, { key: 'key', ... })
    if (ts.isObjectLiteralExpression(second)) {
        for (const prop of second.properties) {
            if (!ts.isPropertyAssignment(prop)) continue;
            const name = prop.name;
            const propName = ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
            if (propName !== 'key') continue;
            return ts.isStringLiteral(prop.initializer) ? prop.initializer.text : undefined;
        }
    }

    return undefined;
}

/** The text of a property-assignment name (`key`, `'key'`), or undefined for a computed or other name. */
function propertyNameText(name: ts.PropertyName): string | undefined {
    return ts.isIdentifier(name) || ts.isStringLiteral(name) ? name.text : undefined;
}

/** The initializer of the property `name` in an object literal, if it is a plain property assignment. */
function findPropertyInitializer(objectLiteral: ts.ObjectLiteralExpression, name: string): ts.Expression | undefined {
    for (const prop of objectLiteral.properties) {
        if (ts.isPropertyAssignment(prop) && propertyNameText(prop.name) === name) return prop.initializer;
    }
    return undefined;
}

/**
 * Pulls `metadata.entity` out of a `RegisterClassEx(baseClass, { metadata: { entity: '...' } })`
 * options bag. Returns undefined for the positional form, a missing entity, or a non-literal one —
 * only a value knowable at build time can be indexed.
 */
function extractRegistrationMetadataEntity(args: ts.NodeArray<ts.Expression>): string | undefined {
    if (args.length < 2 || !ts.isObjectLiteralExpression(args[1])) return undefined;
    const metadata = findPropertyInitializer(args[1], 'metadata');
    if (!metadata || !ts.isObjectLiteralExpression(metadata)) return undefined;
    const entity = findPropertyInitializer(metadata, 'entity');
    return entity && ts.isStringLiteral(entity) ? entity.text : undefined;
}

/** A RegisteredClassInfo from one register-decorator call's arguments. */
function registeredClassFromArgs(
    args: ts.NodeArray<ts.Expression>,
    className: string,
    filePath: string,
    packageName: string
): RegisteredClassInfo {
    const baseClassName = args.length > 0 && ts.isIdentifier(args[0]) ? args[0].text : undefined;
    const key = extractRegistrationKey(args);
    const metadataEntity = extractRegistrationMetadataEntity(args);
    return {
        className, filePath, packageName, baseClassName, key,
        ...(metadataEntity !== undefined ? { metadataEntity } : {})
    };
}

/**
 * Parses a TypeScript file and extracts @RegisterClass / @RegisterClassEx
 * decorator information
 */
function extractRegisterClassDecorators(filePath: string, sourceText: string, packageName: string): RegisteredClassInfo[] {
    const results: RegisteredClassInfo[] = [];

    // Quick check before parsing. 'RegisterClassEx' contains 'RegisterClass',
    // so this substring test covers both decorator forms.
    if (!sourceText.includes('RegisterClass')) return results;

    const sourceFile = ts.createSourceFile(
        filePath,
        sourceText,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TS
    );

    function visit(node: ts.Node): void {
        if (ts.isClassDeclaration(node) && node.name) {
            const decorators = ts.getDecorators(node);
            if (decorators) {
                for (const decorator of decorators) {
                    const info = parseRegisterClassDecorator(decorator, node.name.text, filePath, packageName);
                    if (info) {
                        results.push(info);
                    }
                }
            }
        }
        ts.forEachChild(node, visit);
    }

    visit(sourceFile);
    return results;
}

/**
 * Parses a single @RegisterClass / @RegisterClassEx decorator and extracts its
 * arguments
 */
function parseRegisterClassDecorator(
    decorator: ts.Decorator,
    className: string,
    filePath: string,
    packageName: string
): RegisteredClassInfo | null {
    if (!ts.isCallExpression(decorator.expression)) return null;

    const callExpr = decorator.expression;

    // Check if the function being called is a register decorator (either form)
    if (!ts.isIdentifier(callExpr.expression) || !REGISTER_DECORATORS.has(callExpr.expression.text)) {
        return null;
    }

    return registeredClassFromArgs(callExpr.arguments, className, filePath, packageName);
}

/**
 * Extracts @RegisterClass decorator information from compiled JavaScript files.
 *
 * In compiled JS output, TypeScript decorators are downleveled into
 * `__decorate()` calls with the pattern:
 *
 *   ClassName = __decorate([ RegisterClass(BaseClass, 'key') ], ClassName);
 *   ClassName = __decorate([ RegisterClassEx(BaseClass, { key: 'key' }) ], ClassName);
 *
 * This function uses TypeScript's parser with ScriptKind.JS to build a proper
 * AST, then walks it looking for assignment expressions whose right-hand side
 * is a `__decorate([ ... ], ClassName)` call containing a register decorator.
 */
function extractRegisterClassFromCompiledJS(
    filePath: string,
    sourceText: string,
    packageName: string
): RegisteredClassInfo[] {
    const results: RegisteredClassInfo[] = [];

    // Quick check before parsing. 'RegisterClassEx' contains 'RegisterClass',
    // so this substring test covers both decorator forms.
    if (!sourceText.includes('RegisterClass')) return results;

    const sourceFile = ts.createSourceFile(
        filePath,
        sourceText,
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.JS
    );

    function visit(node: ts.Node): void {
        if (ts.isExpressionStatement(node)) {
            const expr = node.expression;
            if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
                const found = parseDecorateAssignment(expr, filePath, packageName);
                results.push(...found);
            }
        }
        ts.forEachChild(node, visit);
    }

    visit(sourceFile);
    return results;
}

/**
 * Parses a binary assignment expression of the form:
 *   ClassName = __decorate([...decorators], ClassName)
 *
 * Validates the structure and delegates to extractRegisterClassFromDecoratorArray
 * for the actual RegisterClass extraction.
 */
function parseDecorateAssignment(
    expr: ts.BinaryExpression,
    filePath: string,
    packageName: string
): RegisteredClassInfo[] {
    // Left side must be an identifier (the class name)
    if (!ts.isIdentifier(expr.left)) return [];
    const className = expr.left.text;

    // Right side must be a call to __decorate
    if (!ts.isCallExpression(expr.right)) return [];
    const callExpr = expr.right;
    if (!ts.isIdentifier(callExpr.expression) || callExpr.expression.text !== '__decorate') return [];

    // First argument must be an array literal (the decorators list)
    if (callExpr.arguments.length < 1) return [];
    const decoratorsArray = callExpr.arguments[0];
    if (!ts.isArrayLiteralExpression(decoratorsArray)) return [];

    return extractRegisterClassFromDecoratorArray(decoratorsArray, className, filePath, packageName);
}

/**
 * Walks the elements of a __decorate() array literal and extracts
 * RegisterClass(...) / RegisterClassEx(...) calls, returning a
 * RegisteredClassInfo for each.
 */
function extractRegisterClassFromDecoratorArray(
    arrayLiteral: ts.ArrayLiteralExpression,
    className: string,
    filePath: string,
    packageName: string
): RegisteredClassInfo[] {
    const results: RegisteredClassInfo[] = [];

    for (const element of arrayLiteral.elements) {
        if (!ts.isCallExpression(element)) continue;
        if (!ts.isIdentifier(element.expression)) continue;
        if (!REGISTER_DECORATORS.has(element.expression.text)) continue;

        results.push(registeredClassFromArgs(element.arguments, className, filePath, packageName));
    }

    return results;
}

// ============================================================================
// Manifest AST Cache
// ============================================================================

export const MAX_AST_CACHE_ENTRIES = 20000;

export interface SaveManifestASTCacheOptions {
    /**
     * If true (default), prunes entries from the cache whose files no longer exist on disk.
     */
    PruneMissingFiles?: boolean;
    // case-violation-ok-legacy-back-compat: support camelCase caller option
    pruneMissingFiles?: boolean;

    /**
     * Maximum number of entries to keep in the cache file.
     * Defaults to {@link MAX_AST_CACHE_ENTRIES} (20000).
     */
    MaxEntries?: number;
    // case-violation-ok-legacy-back-compat: support camelCase caller option
    maxEntries?: number;
}

interface CachedDecoratorShape {
    className: string;
    baseClassName?: string;
    key?: string;
    metadataEntity?: string;
}

interface ManifestAstCacheRecord {
    contentHash: string;
    size: number;
    isCompiledJS: boolean;
    lastSeenMs: number;
    classes: CachedDecoratorShape[];
    mtimeMs?: number;
}

/**
 * On-disk cache format version. 3 added `metadataEntity`; a version-2 cache never recorded it, so
 * it is discarded rather than read as "no entity".
 */
const AST_CACHE_VERSION = 3;

interface ManifestAstCacheDiskPayload {
    version: typeof AST_CACHE_VERSION;
    entries: Record<string, ManifestAstCacheRecord>;
}

const astCacheMap = new Map<string, ManifestAstCacheRecord>();
let astCacheHits = 0;
let astCacheMisses = 0;
let astCacheDirty = false;
let astCacheLoadedFromPath: string | null = null;

export function ClearManifestASTCache(): void {
    astCacheMap.clear();
    astCacheHits = 0;
    astCacheMisses = 0;
    astCacheDirty = false;
    astCacheLoadedFromPath = null;
}

export function GetManifestASTCacheStats(): { Hits: number; Misses: number; Size: number } {
    return {
        Hits: astCacheHits,
        Misses: astCacheMisses,
        Size: astCacheMap.size
    };
}

export function ResetManifestASTCacheStats(): void {
    astCacheHits = 0;
    astCacheMisses = 0;
}

export function LoadManifestASTCacheFromDisk(cacheFilePath: string): void {
    if (astCacheLoadedFromPath === cacheFilePath && astCacheMap.size > 0) {
        return;
    }
    try {
        if (!fs.existsSync(cacheFilePath)) return;
        const content = fs.readFileSync(cacheFilePath, 'utf-8');
        const payload = JSON.parse(content) as ManifestAstCacheDiskPayload;
        if (payload && payload.version === AST_CACHE_VERSION && typeof payload.entries === 'object' && payload.entries !== null) {
            for (const [key, record] of Object.entries(payload.entries)) {
                if (
                    record &&
                    typeof record.contentHash === 'string' &&
                    typeof record.size === 'number' &&
                    typeof record.isCompiledJS === 'boolean' &&
                    Array.isArray(record.classes)
                ) {
                    const validClasses: CachedDecoratorShape[] = [];
                    for (const c of record.classes) {
                        if (c && typeof c.className === 'string') {
                            validClasses.push({
                                className: c.className,
                                ...(typeof c.baseClassName === 'string' ? { baseClassName: c.baseClassName } : {}),
                                ...(typeof c.key === 'string' ? { key: c.key } : {}),
                                ...(typeof c.metadataEntity === 'string' ? { metadataEntity: c.metadataEntity } : {})
                            });
                        }
                    }
                    astCacheMap.set(key, {
                        contentHash: record.contentHash,
                        size: record.size,
                        isCompiledJS: record.isCompiledJS,
                        lastSeenMs: typeof record.lastSeenMs === 'number' ? record.lastSeenMs : Date.now(),
                        classes: validClasses,
                        ...(typeof record.mtimeMs === 'number' ? { mtimeMs: record.mtimeMs } : {})
                    });
                }
            }
            astCacheLoadedFromPath = cacheFilePath;
            astCacheDirty = false;
        }
    } catch {
        // Ignored: read errors should never fail manifest generation
    }
}

export function SaveManifestASTCacheToDisk(
    cacheFilePath: string,
    options?: SaveManifestASTCacheOptions
): void {
    try {
        const shouldPrune = options?.PruneMissingFiles ?? options?.pruneMissingFiles ?? true;

        // Concurrent merge: if cache file already exists on disk, read version 2 entries and merge
        if (fs.existsSync(cacheFilePath)) {
            try {
                const diskContent = fs.readFileSync(cacheFilePath, 'utf-8');
                const diskPayload = JSON.parse(diskContent) as ManifestAstCacheDiskPayload;
                if (diskPayload && diskPayload.version === AST_CACHE_VERSION && typeof diskPayload.entries === 'object' && diskPayload.entries !== null) {
                    for (const [key, diskRecord] of Object.entries(diskPayload.entries)) {
                        if (diskRecord && typeof diskRecord.contentHash === 'string') {
                            const memRecord = astCacheMap.get(key);
                            if (!memRecord) {
                                astCacheMap.set(key, diskRecord);
                            } else if ((diskRecord.lastSeenMs ?? 0) > (memRecord.lastSeenMs ?? 0)) {
                                astCacheMap.set(key, diskRecord);
                            }
                        }
                    }
                }
            } catch {
                // Ignore read/parse error during disk merge
            }
        }

        // Prune stale entries on save: drop any entry whose filePath no longer exists on disk
        if (shouldPrune) {
            for (const [key] of Array.from(astCacheMap.entries())) {
                const sepIdx = key.indexOf('::');
                const entryFilePath = sepIdx !== -1 ? key.substring(sepIdx + 2) : key;
                try {
                    if (path.isAbsolute(entryFilePath) && !fs.existsSync(entryFilePath)) {
                        astCacheMap.delete(key);
                    }
                } catch {
                    astCacheMap.delete(key);
                }
            }
        }

        // Cap total entries at maxEntries (defaults to MAX_AST_CACHE_ENTRIES = 20000), keeping newest lastSeenMs
        const maxEntries = options?.MaxEntries ?? options?.maxEntries ?? MAX_AST_CACHE_ENTRIES;
        if (astCacheMap.size > maxEntries) {
            const sortedEntries = Array.from(astCacheMap.entries()).sort(
                (a, b) => (b[1].lastSeenMs ?? 0) - (a[1].lastSeenMs ?? 0)
            );
            astCacheMap.clear();
            for (let i = 0; i < maxEntries; i++) {
                astCacheMap.set(sortedEntries[i][0], sortedEntries[i][1]);
            }
        }

        const entries: Record<string, ManifestAstCacheRecord> = {};
        for (const [key, value] of astCacheMap.entries()) {
            entries[key] = value;
        }
        const payload: ManifestAstCacheDiskPayload = {
            version: AST_CACHE_VERSION,
            entries
        };

        const dir = path.dirname(cacheFilePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const tmpPath = `${cacheFilePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
        try {
            fs.writeFileSync(tmpPath, JSON.stringify(payload), 'utf-8');
            fs.renameSync(tmpPath, cacheFilePath);
        } catch (writeErr) {
            try {
                if (fs.existsSync(tmpPath)) {
                    fs.unlinkSync(tmpPath);
                }
            } catch {
                // Ignore unlink failure
            }
            throw writeErr;
        }

        astCacheLoadedFromPath = cacheFilePath;
        astCacheDirty = false;
    } catch {
        // Ignored: write errors should never fail manifest generation
    }
}

export function ResolveDefaultAstCachePath(startDir: string): string | null {
    const baseDir = findCacheBaseDir(startDir);
    try {
        if (
            fs.existsSync(path.join(baseDir, 'turbo.json')) ||
            fs.existsSync(path.join(baseDir, '.turbo'))
        ) {
            return path.join(baseDir, '.turbo', 'mj-manifest-ast-cache-v2.json');
        }
        if (fs.existsSync(path.join(baseDir, 'node_modules'))) {
            return path.join(baseDir, 'node_modules', '.cache', 'memberjunction', 'mj-manifest-ast-cache-v2.json');
        }
    } catch {
        // Ignore access errors
    }
    return null;
}

/** @deprecated Use {@link ResolveDefaultAstCachePath}. */
export const resolveDefaultAstCachePath = ResolveDefaultAstCachePath;

function findCacheBaseDir(startDir: string): string {
    let current = startDir;
    const root = path.parse(current).root;
    while (current !== root) {
        try {
            if (
                fs.existsSync(path.join(current, 'pnpm-workspace.yaml')) ||
                fs.existsSync(path.join(current, 'turbo.json')) ||
                fs.existsSync(path.join(current, '.git'))
            ) {
                return current;
            }
        } catch {
            // Ignore access errors
        }
        const parent = path.dirname(current);
        if (parent === current) break;
        current = parent;
    }
    return startDir;
}

function extractRegisterClassForFile(
    filePath: string,
    depName: string,
    isCompiledJS: boolean
): RegisteredClassInfo[] {
    let sourceText: string;
    try {
        sourceText = fs.readFileSync(filePath, 'utf-8');
    } catch {
        return [];
    }

    const contentHash = crypto.createHash('sha256').update(sourceText).digest('hex');
    const cacheKey = `${isCompiledJS ? 'js' : 'ts'}::${filePath}`;
    const cached = astCacheMap.get(cacheKey);

    if (
        cached &&
        cached.contentHash === contentHash &&
        cached.isCompiledJS === isCompiledJS
    ) {
        astCacheHits++;
        cached.lastSeenMs = Date.now();
        return cached.classes.map(c => ({
            className: c.className,
            filePath,
            packageName: depName,
            ...(c.baseClassName !== undefined ? { baseClassName: c.baseClassName } : {}),
            ...(c.key !== undefined ? { key: c.key } : {}),
            ...(c.metadataEntity !== undefined ? { metadataEntity: c.metadataEntity } : {})
        }));
    }

    astCacheMisses++;
    const parsed = isCompiledJS
        ? extractRegisterClassFromCompiledJS(filePath, sourceText, depName)
        : extractRegisterClassDecorators(filePath, sourceText, depName);

    astCacheMap.set(cacheKey, {
        contentHash,
        size: Buffer.byteLength(sourceText, 'utf-8'),
        isCompiledJS,
        lastSeenMs: Date.now(),
        classes: parsed.map(c => ({
            className: c.className,
            ...(c.baseClassName !== undefined ? { baseClassName: c.baseClassName } : {}),
            ...(c.key !== undefined ? { key: c.key } : {}),
            ...(c.metadataEntity !== undefined ? { metadataEntity: c.metadataEntity } : {})
        }))
    });
    astCacheDirty = true;
    return parsed;
}

// ============================================================================
// Export Verification
// ============================================================================

/**
 * Resolves the `.d.ts` entry point for a package by reading its package.json.
 * Checks `types`, `typings`, then falls back to conventional locations.
 */
function resolveTypesEntryPoint(packageDir: string): string | null {
    const pkgPath = path.join(packageDir, 'package.json');
    if (!fs.existsSync(pkgPath)) return null;

    try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));

        // Check types/typings fields (these are the authoritative source)
        const typesField = pkg.types || pkg.typings;
        if (typesField) {
            const resolved = path.resolve(packageDir, typesField);
            // If the field points to a .ts source file, convert to .d.ts in dist. Rewrite only the
            // package-relative `src/` segment: replacing the first `/src/` in the ABSOLUTE path
            // rewrites a parent directory instead when the checkout itself lives under a `src`
            // folder, the fallback then parses the raw .ts entry (no `declare`, re-exports not
            // followed), and the manifest silently drops every re-exported class.
            if (resolved.endsWith('.ts') && !resolved.endsWith('.d.ts')) {
                const relative = path.relative(packageDir, resolved);
                const dtsPath = path.join(packageDir, relative.replace(/^src(\/|\\)/, `dist$1`).replace(/\.ts$/, '.d.ts'));
                if (fs.existsSync(dtsPath)) return dtsPath;
            }
            if (fs.existsSync(resolved)) return resolved;
        }

        // Fallback: check main field and derive .d.ts from it
        if (pkg.main) {
            const mainDts = path.resolve(packageDir, pkg.main.replace(/\.js$/, '.d.ts'));
            if (fs.existsSync(mainDts)) return mainDts;
        }

        // Last resort: conventional locations
        for (const candidate of ['dist/index.d.ts', 'dist/public-api.d.ts']) {
            const candidatePath = path.join(packageDir, candidate);
            if (fs.existsSync(candidatePath)) return candidatePath;
        }
    } catch {
        // Ignore parse errors
    }

    return null;
}

/**
 * Collects all class names exported from a package by recursively following
 * `export * from '...'` and `export { Foo } from '...'` declarations
 * in .d.ts files starting from the types entry point.
 */
function collectExportedClassNames(entryDtsPath: string): Set<string> {
    const exported = new Set<string>();
    const visited = new Set<string>();

    function processFile(filePath: string): void {
        if (visited.has(filePath)) return;
        visited.add(filePath);

        let content: string;
        try {
            content = fs.readFileSync(filePath, 'utf-8');
        } catch {
            return;
        }

        const fileDir = path.dirname(filePath);

        for (const line of content.split('\n')) {
            const trimmed = line.trim();

            // export declare class ClassName ...
            const declareClassMatch = trimmed.match(/^export\s+declare\s+class\s+(\w+)/);
            if (declareClassMatch) {
                exported.add(declareClassMatch[1]);
                continue;
            }

            // export { Foo, Bar, Baz } (with or without "from")
            const namedExportMatch = trimmed.match(/^export\s*\{([^}]+)\}/);
            if (namedExportMatch) {
                const names = namedExportMatch[1].split(',');
                for (const name of names) {
                    // Handle "Foo as Bar" — the exported name is "Bar"
                    const parts = name.trim().split(/\s+as\s+/);
                    const exportedName = parts.length > 1 ? parts[1].trim() : parts[0].trim();
                    if (exportedName && /^\w+$/.test(exportedName)) {
                        exported.add(exportedName);
                    }
                }

                // If this is a re-export from another file, also follow it
                const fromMatch = trimmed.match(/from\s+['"]([^'"]+)['"]/);
                if (fromMatch) {
                    const resolvedPath = resolveDtsImport(fromMatch[1], fileDir);
                    if (resolvedPath) processFile(resolvedPath);
                }
                continue;
            }

            // export * from './something'
            const starExportMatch = trimmed.match(/^export\s+\*\s+from\s+['"]([^'"]+)['"]/);
            if (starExportMatch) {
                const resolvedPath = resolveDtsImport(starExportMatch[1], fileDir);
                if (resolvedPath) processFile(resolvedPath);
                continue;
            }
        }
    }

    processFile(entryDtsPath);
    return exported;
}

/**
 * Resolves a relative import specifier to an actual .d.ts file path.
 */
function resolveDtsImport(specifier: string, fromDir: string): string | null {
    // Only resolve relative imports
    if (!specifier.startsWith('.')) return null;

    // Strip .js extension if present (common in ESM .d.ts files)
    const cleaned = specifier.replace(/\.js$/, '');
    const base = path.resolve(fromDir, cleaned);

    // Try direct .d.ts, then with index
    for (const candidate of [
        `${base}.d.ts`,
        path.join(base, 'index.d.ts')
    ]) {
        if (fs.existsSync(candidate)) return candidate;
    }

    return null;
}

/**
 * Builds a map of package name -> Set of exported class names
 * by checking each package's .d.ts entry point.
 */
function buildPackageExportsMap(
    depTree: Map<string, string>,
    log: (msg: string) => void
): Map<string, Set<string>> {
    const exportsMap = new Map<string, Set<string>>();

    for (const [depName, depDir] of Array.from(depTree.entries())) {
        const entryDts = resolveTypesEntryPoint(depDir);
        if (!entryDts) continue;

        const exportedNames = collectExportedClassNames(entryDts);
        if (exportedNames.size > 0) {
            exportsMap.set(depName, exportedNames);
        }
    }

    return exportsMap;
}

/**
 * Filters registered classes to only include those actually exported
 * from their package's public API.
 */
function filterToExportedClasses(
    classes: RegisteredClassInfo[],
    exportsMap: Map<string, Set<string>>,
    log: (msg: string) => void
): { exported: RegisteredClassInfo[]; skipped: RegisteredClassInfo[] } {
    const exported: RegisteredClassInfo[] = [];
    const skipped: RegisteredClassInfo[] = [];

    for (const cls of classes) {
        const packageExports = exportsMap.get(cls.packageName);
        if (!packageExports) {
            // No .d.ts found for this package — include it (may be a local/workspace package)
            exported.push(cls);
            continue;
        }

        if (packageExports.has(cls.className)) {
            exported.push(cls);
        } else {
            skipped.push(cls);
        }
    }

    if (skipped.length > 0) {
        log(`Skipped ${skipped.length} classes not exported from their package's public API:`);
        for (const cls of skipped) {
            log(`  - ${cls.className} (found in ${cls.packageName} source but not in public exports)`);
        }
    }

    return { exported, skipped };
}

// ============================================================================
// Manifest Generation
// ============================================================================

/**
 * Generates the manifest file content with named imports and runtime references
 * to prevent tree-shaking of individual classes.
 *
 * Bare `import 'pkg'` only ensures side effects run but bundlers can still
 * tree-shake individual classes within a package. By importing each class by
 * name and placing it in an exported array, we create a static code path that
 * the bundler cannot eliminate.
 */
/**
 * Topologically sort packages so dependencies come BEFORE their dependents.
 *
 * Why: classes registered via `@RegisterClass` use auto-incrementing priorities —
 * the LAST class to register for a given (baseClass, key) pair wins the lookup.
 * For subclass-overrides-base patterns (e.g. `MJAIPromptEntityExtended` from
 * `@memberjunction/ai-core-plus` overriding `MJAIPromptEntity` from
 * `@memberjunction/core-entities`), the base must be imported FIRST so the
 * subclass registers second and wins. Alphabetical sort happened to put
 * `ai-core-plus` (a) before `core-entities` (c), giving the base the higher
 * priority and forcing apps to ship per-app re-registration hacks.
 *
 * Algorithm: Kahn's BFS, with alphabetical tiebreak inside each topo tier so
 * the manifest stays deterministic. Packages outside `packageMap` are ignored
 * when walking deps (we only care about ordering among the registered set).
 * If a cycle is detected, the unresolved packages are appended alphabetically
 * and a warning is logged — manifest is still generated, just at risk of the
 * same priority-race bug for whichever pair the cycle spans.
 */
function topologicallySortPackages(
    packageMap: Map<string, string[]>,
    depTree: Map<string, string>,
    log: (msg: string) => void
): string[] {
    const packageNames = Array.from(packageMap.keys());
    const packageSet = new Set(packageNames);

    // Build adjacency: for each pkg, its @memberjunction-deps that are also registered.
    const depsOf = new Map<string, Set<string>>();
    const dependentsOf = new Map<string, string[]>();
    for (const pkg of packageNames) {
        depsOf.set(pkg, new Set());
        dependentsOf.set(pkg, []);
    }
    for (const pkg of packageNames) {
        const pkgDir = depTree.get(pkg);
        const pkgJson = pkgDir ? readPackageJson(pkgDir) : null;
        if (!pkgJson) continue;
        const combinedDeps = [...Object.keys(pkgJson.dependencies), ...Object.keys(pkgJson.peerDependencies)];
        for (const depName of combinedDeps) {
            if (packageSet.has(depName) && depName !== pkg) {
                const pkgDeps = depsOf.get(pkg)!;
                if (!pkgDeps.has(depName)) {
                    pkgDeps.add(depName);
                    dependentsOf.get(depName)!.push(pkg);
                }
            }
        }
    }

    // Kahn's: start with packages whose deps are all outside `packageMap`.
    const remainingDeps = new Map<string, number>();
    for (const pkg of packageNames) remainingDeps.set(pkg, depsOf.get(pkg)!.size);

    const ready: string[] = packageNames.filter(p => remainingDeps.get(p) === 0).sort();
    const result: string[] = [];
    while (ready.length > 0) {
        const pkg = ready.shift()!;
        result.push(pkg);
        for (const dependent of dependentsOf.get(pkg)!) {
            const newCount = remainingDeps.get(dependent)! - 1;
            remainingDeps.set(dependent, newCount);
            if (newCount === 0) {
                // Insert maintaining alphabetical order within this tier
                const insertAt = ready.findIndex(p => p > dependent);
                if (insertAt === -1) ready.push(dependent);
                else ready.splice(insertAt, 0, dependent);
            }
        }
    }

    if (result.length < packageNames.length) {
        const missing = packageNames.filter(p => !result.includes(p)).sort();
        log(`[class-manifest] WARNING: dependency cycle detected among ${missing.length} package(s); appending alphabetically: ${missing.join(', ')}`);
        result.push(...missing);
    }
    return result;
}

/**
 * Test helper for topologically sorting packages.
 */
export function TopologicallySortPackagesForTest(
    packageMap: Map<string, string[]>,
    depTree: Map<string, string>,
    log?: (msg: string) => void
): string[] {
    return topologicallySortPackages(packageMap, depTree, log || (() => {}));
}

// NOTE: deliberately takes no dep-tree-size argument. The walked count is environment-dependent
// and must not reach the emitted file — see buildFileHeader for what that cost us. It is still
// reported on the RESULT object (and hence the console log), which is where it belongs.
function generateManifestContent(
    classes: RegisteredClassInfo[],
    appName: string,
    depTree: Map<string, string>,
    log: (msg: string) => void,
    filterBaseClasses?: string[]
): string {
    // Filter by base classes if specified
    let filteredClasses = classes;
    if (filterBaseClasses && filterBaseClasses.length > 0) {
        const filterSet = new Set(filterBaseClasses);
        filteredClasses = classes.filter(c => c.baseClassName && filterSet.has(c.baseClassName));
    }

    // Group by package and deduplicate class names within each package
    const packageMap = new Map<string, string[]>();
    for (const cls of filteredClasses) {
        if (!packageMap.has(cls.packageName)) {
            packageMap.set(cls.packageName, []);
        }
        const existing = packageMap.get(cls.packageName)!;
        if (!existing.includes(cls.className)) {
            existing.push(cls.className);
        }
    }

    // Topo-sort packages so dependencies import (and therefore register) BEFORE
    // their dependents. With ClassFactory's auto-priority semantics ("last
    // registration wins"), this means subclass-overrides-base scenarios resolve
    // to the subclass without per-app re-registration hacks. See
    // {@link topologicallySortPackages} for the contract.
    const sortedPackages = topologicallySortPackages(packageMap, depTree, log);

    // Build alias map: detect cross-package name collisions and assign unique aliases
    const aliasMap = buildAliasMap(packageMap, sortedPackages);

    const lines: string[] = buildFileHeader(appName, sortedPackages.length);

    // Generate named imports per package
    const allAliases: string[] = [];
    for (const packageName of sortedPackages) {
        const classNames = packageMap.get(packageName)!.sort();
        const importSpecifiers = buildImportSpecifiers(classNames, packageName, aliasMap);
        allAliases.push(...importSpecifiers.map(s => s.alias));

        lines.push(`// ${packageName} (${classNames.length} classes)`);
        lines.push(`import {`);
        for (const spec of importSpecifiers) {
            if (spec.alias !== spec.original) {
                lines.push(`    ${spec.original} as ${spec.alias},`);
            } else {
                lines.push(`    ${spec.alias},`);
            }
        }
        lines.push(`} from '${packageName}';`);
        lines.push('');
    }

    // Runtime reference array — this is the static code path that prevents tree-shaking.
    //
    // Emitted in bounded CHUNKS rather than as one array literal, which is not cosmetic.
    // TypeScript computes the best common type of an array literal's elements even when the
    // declaration is annotated `any[]`, so a single literal listing every registered class
    // produces a union with one member per distinct constructor. Past roughly a thousand
    // members that union exceeds what the checker will represent and the file fails to
    // compile with `TS2590: Expression produces a union type that is too complex to
    // represent` — pointing at the `[`, with nothing else wrong. It is a cliff, not a slope:
    // the manifest compiles until the day one more package registers one more class, and
    // then every consumer of the bootstrap package stops building at once. Chunking keeps
    // each inferred union bounded by CHUNK_SIZE regardless of how large the tree grows.
    const CHUNK_SIZE = 200;
    const chunkCount = Math.max(1, Math.ceil(allAliases.length / CHUNK_SIZE));
    lines.push('/**');
    lines.push(' * Runtime references to every @RegisterClass decorated class.');
    lines.push(' * This array creates a static code path the bundler cannot tree-shake.');
    lines.push(' *');
    lines.push(' * Split into fixed-size chunks so no single array literal grows a union large');
    lines.push(' * enough to trip TS2590; the exported array is their concatenation.');
    lines.push(' */');
    for (let chunk = 0; chunk < chunkCount; chunk++) {
        const slice = allAliases.slice(chunk * CHUNK_SIZE, (chunk + 1) * CHUNK_SIZE);
        lines.push('// eslint-disable-next-line @typescript-eslint/no-explicit-any');
        lines.push(`const CLASS_REGISTRATIONS_${chunk}: any[] = [`);
        for (const alias of slice) {
            lines.push(`    ${alias},`);
        }
        lines.push('];');
        lines.push('');
    }
    lines.push('// eslint-disable-next-line @typescript-eslint/no-explicit-any');
    lines.push(`export const CLASS_REGISTRATIONS: any[] = [`);
    for (let chunk = 0; chunk < chunkCount; chunk++) {
        lines.push(`    ...CLASS_REGISTRATIONS_${chunk},`);
    }
    lines.push('];');
    lines.push('');

    lines.push('/** Marker constant indicating the manifest has been loaded. */');
    lines.push('export const CLASS_REGISTRATIONS_MANIFEST_LOADED = true;');
    lines.push('');
    lines.push(`/** Total @RegisterClass decorated classes discovered in dependency tree */`);
    lines.push(`export const CLASS_REGISTRATIONS_COUNT = ${allAliases.length};`);
    lines.push('');
    lines.push(`/** Packages imported by this manifest */`);
    lines.push(`export const CLASS_REGISTRATIONS_PACKAGES = [`);
    for (const pkg of sortedPackages) {
        lines.push(`    '${pkg}',`);
    }
    lines.push(`] as const;`);
    lines.push('');

    return lines.join('\n');
}

/**
 * Builds the file header comment block.
 *
 * 🚨 Everything emitted here MUST be a pure function of the manifest's inputs. This file is
 * committed, and several package `build` scripts regenerate it *during* the build — so any
 * value that varies by machine rewrites a tracked file mid-build, which changes turbo's
 * global hash (`hashOfInternalDependencies`) and makes EVERY task in the repo cache-miss for
 * the rest of the job.
 *
 * That is not hypothetical: this header used to carry `${totalDepsWalked} packages walked`,
 * a count that differs between a dev machine and a CI runner (1207 vs 1209 for
 * server-bootstrap, 632 vs 663 for ng-bootstrap) purely because the installed dependency tree
 * differs. The manifest body — the imports and CLASS_REGISTRATIONS array — was byte-identical
 * every time; only this comment moved. It cost the unit-test workflow a second full cold
 * build (~9 min per merge to next). `packageCount` is kept because it is derived from the
 * manifest contents themselves and so cannot drift from them.
 *
 * Do not add timestamps, hostnames, absolute paths, dep-tree sizes, or versions of anything
 * that isn't in the manifest.
 */
function buildFileHeader(appName: string, packageCount: number): string[] {
    return [
        '/**',
        ' * AUTO-GENERATED FILE - DO NOT EDIT',
        ' * Generated by mj codegen manifest',
        ` * App: ${appName}`,
        ` * Dependency tree: ${packageCount} packages contain @RegisterClass`,
        ' *',
        ' * This file imports every @RegisterClass decorated class by name and places',
        ' * them in an exported array, creating a static code path that prevents',
        ' * tree-shaking from removing them.',
        ' */',
        '',
        '/* eslint-disable @typescript-eslint/no-unused-vars */',
        ''
    ];
}

interface ImportSpecifier {
    original: string;
    alias: string;
}

/**
 * Detects cross-package class name collisions and builds a map of
 * (packageName, className) -> unique alias for any collisions.
 *
 * Classes that are unique across all packages keep their original name.
 * Colliding classes get prefixed with a sanitized package suffix.
 */
function buildAliasMap(
    packageMap: Map<string, string[]>,
    sortedPackages: string[]
): Map<string, string> {
    // Count how many packages export each class name
    const nameCount = new Map<string, number>();
    for (const pkg of sortedPackages) {
        const classNames = packageMap.get(pkg)!;
        for (const name of classNames) {
            nameCount.set(name, (nameCount.get(name) || 0) + 1);
        }
    }

    // Build alias map only for collisions: "pkgName::className" -> alias
    const aliasMap = new Map<string, string>();
    for (const pkg of sortedPackages) {
        const classNames = packageMap.get(pkg)!;
        for (const name of classNames) {
            if ((nameCount.get(name) || 0) > 1) {
                const suffix = sanitizePackageName(pkg);
                aliasMap.set(`${pkg}::${name}`, `${name}_${suffix}`);
            }
        }
    }

    return aliasMap;
}

/**
 * Converts a package name like "@memberjunction/ai-anthropic"
 * into a safe identifier suffix like "ai_anthropic".
 */
function sanitizePackageName(packageName: string): string {
    return packageName
        .replace(/^@[^/]+\//, '') // strip scope
        .replace(/[^a-zA-Z0-9]/g, '_'); // non-alphanum → underscore
}

/**
 * Builds import specifiers for a package's classes, applying aliases where needed.
 */
function buildImportSpecifiers(
    classNames: string[],
    packageName: string,
    aliasMap: Map<string, string>
): ImportSpecifier[] {
    return classNames.map(name => {
        const key = `${packageName}::${name}`;
        const alias = aliasMap.get(key) || name;
        return { original: name, alias };
    });
}

// ============================================================================
// Dependency Reconciliation
// ============================================================================

/**
 * Result of comparing manifest-imported packages against declared dependencies.
 */
interface DependencyReconciliationResult {
    /** Packages that were added to package.json */
    Added: Record<string, string>;
    /** Whether package.json was modified */
    Changed: boolean;
}

/**
 * Compares the set of packages imported by the manifest against the app's
 * declared `dependencies` in package.json. Any manifest-imported package that
 * is not already a direct dependency is added using the version from its
 * resolved package.json on disk.
 *
 * This prevents `MODULE_NOT_FOUND` errors when packages are published to npm,
 * since transitive dependencies may not be resolvable without explicit
 * declaration.
 */
function reconcileDependencies(
    manifestPackages: string[],
    appDir: string,
    depTree: Map<string, string>,
    log: (msg: string) => void
): DependencyReconciliationResult {
    const pkgPath = path.join(appDir, 'package.json');
    const pkgText = fs.readFileSync(pkgPath, 'utf-8');
    const pkg = JSON.parse(pkgText);
    const currentDeps: Record<string, string> = pkg.dependencies || {};

    const missing = findMissingDependencies(manifestPackages, currentDeps, depTree);

    if (Object.keys(missing).length === 0) {
        log('All manifest-imported packages are already declared as dependencies.');
        return { Added: {}, Changed: false };
    }

    const updatedDeps = sortObjectKeys({ ...currentDeps, ...missing });
    pkg.dependencies = updatedDeps;

    const updatedText = JSON.stringify(pkg, null, 2) + '\n';

    // Only write if content actually changed (defensive — should always differ here)
    if (updatedText !== pkgText) {
        fs.writeFileSync(pkgPath, updatedText, 'utf-8');
        logAddedDependencies(missing, log);
        return { Added: missing, Changed: true };
    }

    return { Added: {}, Changed: false };
}

/**
 * Identifies manifest-imported packages that are not declared as direct
 * dependencies, resolving their versions from the installed package on disk.
 */
function findMissingDependencies(
    manifestPackages: string[],
    currentDeps: Record<string, string>,
    depTree: Map<string, string>
): Record<string, string> {
    const missing: Record<string, string> = {};

    for (const pkg of manifestPackages) {
        if (currentDeps[pkg]) continue; // Already declared

        const resolvedDir = depTree.get(pkg);
        if (!resolvedDir) continue; // Can't resolve — skip

        const resolvedPkg = readPackageJson(resolvedDir);
        if (!resolvedPkg) continue;

        // Read the actual version from the resolved package's package.json
        const resolvedPkgPath = path.join(resolvedDir, 'package.json');
        try {
            const resolvedPkgJson = JSON.parse(fs.readFileSync(resolvedPkgPath, 'utf-8'));
            const version = resolvedPkgJson.version;
            if (version) {
                missing[pkg] = version;
            }
        } catch {
            // Skip packages whose version can't be determined
        }
    }

    return missing;
}

/**
 * Logs the list of added dependencies with a reminder to run npm install.
 */
function logAddedDependencies(
    added: Record<string, string>,
    log: (msg: string) => void
): void {
    const count = Object.keys(added).length;
    log(`Added ${count} missing ${count === 1 ? 'dependency' : 'dependencies'} to package.json:`);
    for (const [name, version] of Object.entries(added)) {
        log(`  + ${name}@${version}`);
    }
    log('Remember to run `npm install` at the repo root to update the lockfile.');
}

/**
 * Returns a new object with keys sorted alphabetically.
 */
function sortObjectKeys(obj: Record<string, string>): Record<string, string> {
    const sorted: Record<string, string> = {};
    for (const key of Object.keys(obj).sort()) {
        sorted[key] = obj[key];
    }
    return sorted;
}

// ============================================================================
// Lazy Config Generation
// ============================================================================

/**
 * Collects all class names reachable from a `.d.ts` entry point by following
 * both `export` and `import` chains. This is needed for Angular NgModule `.d.ts`
 * files which use `import * as iN from './component'` rather than `export * from`.
 * When a subpath is dynamically imported, ALL transitively-imported modules load,
 * so their `@RegisterClass` decorators execute as side effects.
 */
function collectReachableClassNames(entryDtsPath: string): Set<string> {
    const result = collectReachableClasses(entryDtsPath);
    return new Set(result.keys());
}

/**
 * Extended version that also tracks which .d.ts file each class was found in.
 * Returns Map<className, dtsFilePath> for disambiguation when the same class
 * name appears in multiple subpaths.
 */
function collectReachableClasses(entryDtsPath: string): Map<string, string> {
    const classToFile = new Map<string, string>();
    const visited = new Set<string>();

    function processFile(filePath: string): void {
        if (visited.has(filePath)) return;
        visited.add(filePath);

        let content: string;
        try {
            content = fs.readFileSync(filePath, 'utf-8');
        } catch {
            return;
        }

        const fileDir = path.dirname(filePath);

        for (const line of content.split('\n')) {
            const trimmed = line.trim();

            // export declare class ClassName ...
            const declareClassMatch = trimmed.match(/^export\s+declare\s+class\s+(\w+)/);
            if (declareClassMatch) {
                classToFile.set(declareClassMatch[1], filePath);
                continue;
            }

            // export { Foo, Bar } from '...' or export { Foo, Bar }
            const namedExportMatch = trimmed.match(/^export\s*\{([^}]+)\}/);
            if (namedExportMatch) {
                const names = namedExportMatch[1].split(',');
                for (const name of names) {
                    const parts = name.trim().split(/\s+as\s+/);
                    const exportedName = parts.length > 1 ? parts[1].trim() : parts[0].trim();
                    if (exportedName && /^\w+$/.test(exportedName)) {
                        classToFile.set(exportedName, filePath);
                    }
                }
                const fromMatch = trimmed.match(/from\s+['"]([^'"]+)['"]/);
                if (fromMatch) {
                    const resolvedPath = resolveDtsImport(fromMatch[1], fileDir);
                    if (resolvedPath) processFile(resolvedPath);
                }
                continue;
            }

            // export * from './something'
            const starExportMatch = trimmed.match(/^export\s+\*\s+from\s+['"]([^'"]+)['"]/);
            if (starExportMatch) {
                const resolvedPath = resolveDtsImport(starExportMatch[1], fileDir);
                if (resolvedPath) processFile(resolvedPath);
                continue;
            }

            // import * as iN from './relative/path' — follow for reachable classes
            // Only follow relative imports (not external packages like @angular/core)
            const importStarMatch = trimmed.match(/^import\s+\*\s+as\s+\w+\s+from\s+['"](\.[^'"]+)['"]/);
            if (importStarMatch) {
                const resolvedPath = resolveDtsImport(importStarMatch[1], fileDir);
                if (resolvedPath) processFile(resolvedPath);
                continue;
            }

            // import { X } from './relative/path'
            const importNamedMatch = trimmed.match(/^import\s+\{[^}]+\}\s+from\s+['"](\.[^'"]+)['"]/);
            if (importNamedMatch) {
                const resolvedPath = resolveDtsImport(importNamedMatch[1], fileDir);
                if (resolvedPath) processFile(resolvedPath);
                continue;
            }
        }
    }

    processFile(entryDtsPath);
    return classToFile;
}

/**
 * Resolves subpath exports for a package by reading its `package.json` `exports`
 * field and collecting all class names reachable from each subpath's `.d.ts` entry.
 *
 * Uses `collectReachableClassNames` which follows both `export` and `import` chains,
 * since Angular NgModule `.d.ts` files use `import * as` patterns rather than re-exports.
 *
 * @returns Map of subpath name (e.g., './ai-dashboards.module') to Set of reachable class names.
 *          The main entry (`.`) is excluded from the map.
 */
/**
 * Detailed subpath resolution result that includes .d.ts file paths for disambiguation.
 */
export interface SubpathExportInfo {
    /** Class names reachable from this subpath */
    classNames: Set<string>;
    /** Map of className → .d.ts file where it was declared */
    classToFile: Map<string, string>;
}

export function ResolveSubpathExports(packageDir: string): Map<string, Set<string>> {
    const detailed = resolveSubpathExportsDetailed(packageDir);
    const result = new Map<string, Set<string>>();
    for (const [subpath, info] of detailed.entries()) {
        result.set(subpath, info.classNames);
    }
    return result;
}

/** @deprecated Use {@link ResolveSubpathExports}. */
export function resolveSubpathExports(packageDir: string): Map<string, Set<string>> {
    return ResolveSubpathExports(packageDir);
}

/**
 * Count declared subpath exports whose `.d.ts` target is missing on disk: non-`.` entries
 * carrying a `types` field where the resolved `.d.ts` file does not exist.
 *
 * This is deliberately narrower than {@link hasSubpathExports}, which answers "is there any key
 * besides `.`" and therefore counts entries that were never code subpaths at all. A built Angular
 * package publishes `"./package.json": { "default": "./package.json" }`, which has no `types` and
 * which `resolveSubpathExportsDetailed()` skips by design. Likewise, a built subpath whose
 * `.d.ts` exists on disk but declares no classes (e.g., `./schemas` exporting Zod schemas)
 * is genuinely built and must not be flagged as unbuilt/missing.
 */
function countMissingTypedSubpathExports(packageDir: string): number {
    const pkgPath = path.join(packageDir, 'package.json');
    if (!fs.existsSync(pkgPath)) return 0;

    let pkg: Record<string, unknown>;
    try {
        pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    } catch {
        return 0;
    }

    const exports = pkg.exports as Record<string, Record<string, string> | string> | undefined;
    if (!exports || typeof exports !== 'object') return 0;

    let count = 0;
    for (const [subpath, entry] of Object.entries(exports)) {
        if (subpath === '.') continue;
        const typesField = typeof entry === 'object' && entry !== null ? entry.types : undefined;
        if (typesField && !fs.existsSync(path.resolve(packageDir, typesField))) {
            count++;
        }
    }
    return count;
}

/**
 * Resolve a lazy package's subpath exports, refusing to answer "none" when the package
 * declares typed subpaths it simply hasn't built yet.
 *
 * **Call this only for a package that contributes lazy classes.** `resolveSubpathExportsDetailed()`
 * reads the `.d.ts` each `exports` entry's `types` field names and records the subpath only if
 * classes are reachable from it, so an empty result is perfectly ordinary in two innocent cases:
 * a subpath whose `.d.ts` declares no classes, and a package with no code subpaths at all. Neither
 * is a problem when there are no classes to group.
 *
 * With classes present it is a different matter. An empty map sends every one of them down the
 * whole-package branch of `groupClassesIntoChunks()`, replacing the package's per-subpath lazy
 * chunks with a SINGLE eager chunk. The emitted config is still valid TypeScript, still compiles,
 * still passes review — it has just had its code splitting deleted, and nothing downstream can
 * tell the difference.
 *
 * So refuse. A missing build is recoverable in one command; a silently de-optimised bundle
 * shipped to production is not.
 *
 * @throws when `packageDir` declares typed subpath exports whose `.d.ts` target does not exist on disk.
 */
export function ResolveLazySubpathExports(packageName: string, packageDir: string): Map<string, SubpathExportInfo> {
    const subpaths = resolveSubpathExportsDetailed(packageDir);
    if (subpaths.size === 0) {
        const missing = countMissingTypedSubpathExports(packageDir);
        if (missing > 0) {
            throw new Error(
                `Cannot resolve the subpath exports of '${packageName}'. Its package.json declares ${missing} ` +
                `subpath export(s) with a "types" target that do not exist under ${packageDir} — ` +
                `the package has not been built.\n\n` +
                `Build the workspace before generating the manifest. Emitting a manifest from here would ` +
                `silently collapse this package's per-subpath lazy chunks into one eager import, removing ` +
                `its code splitting without failing anything.`
            );
        }
    }
    return subpaths;
}

/** @deprecated Use {@link ResolveLazySubpathExports}. */
export function resolveLazySubpathExports(packageName: string, packageDir: string): Map<string, SubpathExportInfo> {
    return ResolveLazySubpathExports(packageName, packageDir);
}

/**
 * Detailed version that also returns the .d.ts file path where each class was found.
 * Used by the lazy config generator to disambiguate classes with the same name
 * that appear in different subpath modules.
 */
function resolveSubpathExportsDetailed(packageDir: string): Map<string, SubpathExportInfo> {
    const result = new Map<string, SubpathExportInfo>();

    const pkgPath = path.join(packageDir, 'package.json');
    if (!fs.existsSync(pkgPath)) return result;

    let pkg: Record<string, unknown>;
    try {
        pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
    } catch {
        return result;
    }

    const exports = pkg.exports as Record<string, Record<string, string> | string> | undefined;
    if (!exports || typeof exports !== 'object') return result;

    for (const [subpath, entry] of Object.entries(exports)) {
        // Skip the main entry point
        if (subpath === '.') continue;

        // Handle both { types, default } and plain string entries
        const typesField = typeof entry === 'object' && entry !== null ? entry.types : undefined;
        if (!typesField) continue;

        const dtsPath = path.resolve(packageDir, typesField);
        if (!fs.existsSync(dtsPath)) continue;

        const classToFile = collectReachableClasses(dtsPath);
        if (classToFile.size > 0) {
            result.set(subpath, {
                classNames: new Set(classToFile.keys()),
                classToFile
            });
        }
    }

    return result;
}

/**
 * Checks whether a package has subpath exports defined in its package.json.
 */
function hasSubpathExports(packageDir: string): boolean {
    const pkgPath = path.join(packageDir, 'package.json');
    if (!fs.existsSync(pkgPath)) return false;

    try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf-8'));
        const exports = pkg.exports;
        if (!exports || typeof exports !== 'object') return false;
        // Has subpath exports if any key other than '.' exists
        return Object.keys(exports).some(k => k !== '.');
    } catch {
        return false;
    }
}

/**
 * Scans packages excluded from the eager manifest for lazy-loadable classes,
 * then groups them into lazy chunks by package subpath export.
 */
/**
 * Resolves which package (if any) contains a given file path.
 * Checks if the file path is under any package's resolved directory.
 */
function resolveHostPackage(filePath: string, depTree: Map<string, string>): string | undefined {
    const absolutePath = path.resolve(filePath);
    for (const [depName, depDir] of depTree.entries()) {
        if (absolutePath.startsWith(depDir + path.sep) || absolutePath.startsWith(depDir + '/')) {
            return depName;
        }
    }
    return undefined;
}

function buildLazyChunks(
    excludePackages: string[],
    fullDepTree: Map<string, string>,
    excludePatterns: string[],
    scanDist: boolean,
    log: (msg: string) => void,
    hostPackageName?: string
): { chunks: LazyChunk[]; errors: string[] } {
    const errors: string[] = [];

    // Find excluded packages that have subpath exports — these are lazy-loadable.
    // The subpath exports field in package.json is the package's declarative marker
    // that it supports lazy chunk loading.
    const lazyPackages = new Map<string, string>();
    for (const [depName, depDir] of fullDepTree.entries()) {
        if (!isPackageExcluded(depName, excludePackages)) continue;

        // Never include the package that hosts the lazy config file (would cause self-import)
        if (hostPackageName && depName === hostPackageName) {
            log(`Lazy config: skipping ${depName} (hosts the lazy config file)`);
            continue;
        }

        // Only include packages with subpath exports
        if (!hasSubpathExports(depDir)) continue;

        lazyPackages.set(depName, depDir);
    }

    log(`Lazy config: ${lazyPackages.size} excluded packages with subpath exports`);

    // Scan lazy packages for @RegisterClass decorators
    const lazyClasses = scanPackagesForDecorators(lazyPackages, excludePatterns, scanDist, errors);
    log(`Lazy config: ${lazyClasses.length} total @RegisterClass decorators found`);

    // Filter to classes with a key (the lazy config maps keys to loaders)
    const filtered = lazyClasses.filter(c => c.key);
    log(`Lazy config: ${filtered.length} classes have keys`);

    // Group classes into chunks by subpath export
    return { chunks: groupClassesIntoChunks(filtered, lazyPackages, log), errors };
}

/**
 * Scans a set of packages for @RegisterClass decorators.
 */
async function scanPackagesForDecoratorsAsync(
    packages: Map<string, string>,
    excludePatterns: string[],
    scanDist: boolean,
    errors: string[]
): Promise<RegisteredClassInfo[]> {
    const classes: RegisteredClassInfo[] = [];

    for (const [depName, depDir] of packages.entries()) {
        const { files, isCompiledJS } = await findScannableFiles(depDir, excludePatterns, scanDist);
        for (const filePath of files) {
            try {
                const found = extractRegisterClassForFile(filePath, depName, isCompiledJS);
                classes.push(...found);
            } catch (err) {
                errors.push(`Error reading ${filePath}: ${err}`);
            }
        }
    }

    return classes;
}

/**
 * Synchronous version of scanPackagesForDecorators that calls the glob-based
 * file finder. Since glob is async, we use a sync glob fallback for the lazy path.
 */
function scanPackagesForDecorators(
    packages: Map<string, string>,
    excludePatterns: string[],
    scanDist: boolean,
    errors: string[]
): RegisteredClassInfo[] {
    const classes: RegisteredClassInfo[] = [];

    for (const [depName, depDir] of packages.entries()) {
        const srcDir = path.join(depDir, 'src');
        const distDir = path.join(depDir, 'dist');
        let files: string[] = [];
        let isCompiledJS = false;

        if (fs.existsSync(srcDir)) {
            files = findSourceFilesSync(srcDir, excludePatterns);
        } else if (scanDist && fs.existsSync(distDir)) {
            files = findDistFilesSync(distDir, excludePatterns);
            isCompiledJS = true;
        }

        for (const filePath of files) {
            try {
                const found = extractRegisterClassForFile(filePath, depName, isCompiledJS);
                classes.push(...found);
            } catch (err) {
                errors.push(`Error reading ${filePath}: ${err}`);
            }
        }
    }

    return classes;
}

/**
 * Synchronous file finder for TypeScript source files.
 */
function findSourceFilesSync(srcDir: string, excludePatterns: string[]): string[] {
    const files = glob.sync('**/*.ts', {
        cwd: srcDir,
        absolute: true,
        ignore: [
            '**/node_modules/**', '**/dist/**', '**/build/**', '**/.git/**',
            '**/__tests__/**', '**/__mocks__/**', '**/*.d.ts', '**/*.spec.ts', '**/*.test.ts',
            ...excludePatterns.map(p => `**/${p}/**`)
        ],
        nodir: true
    });
    return files.filter(f => !IsTestOrMockFilePath(f));
}

/**
 * Synchronous file finder for compiled JavaScript files.
 */
function findDistFilesSync(distDir: string, excludePatterns: string[]): string[] {
    const files = glob.sync('**/*.{js,mjs,cjs}', {
        cwd: distDir,
        absolute: true,
        ignore: [
            '**/node_modules/**', '**/.git/**', '**/__tests__/**', '**/__mocks__/**',
            '**/*.d.ts', '**/*.d.ts.map', '**/*.js.map', '**/*.min.js',
            '**/*.spec.{js,mjs,cjs}', '**/*.test.{js,mjs,cjs}',
            ...excludePatterns.map(p => `**/${p}/**`)
        ],
        nodir: true
    });
    return files.filter(f => !IsTestOrMockFilePath(f));
}

/**
 * Groups lazy classes into chunks based on their package's subpath exports.
 * Packages with subpath exports get one chunk per subpath.
 * Packages without subpath exports get one chunk for the whole package.
 */
function groupClassesIntoChunks(
    lazyClasses: RegisteredClassInfo[],
    lazyPackages: Map<string, string>,
    log: (msg: string) => void
): LazyChunk[] {
    // Build detailed subpath export maps (including .d.ts file paths for disambiguation).
    //
    // Only packages that actually CONTRIBUTE lazy classes are guarded. An unresolved subpath map
    // is harmful precisely when there are classes to mis-group: those classes fall through to the
    // whole-package branch below and the package's per-subpath lazy chunks silently become one
    // eager chunk. For a package contributing no classes the same fallback groups nothing, so an
    // empty map is not evidence of anything — and it is a completely ordinary state, since a
    // subpath whose .d.ts declares no classes (a generated manifest of const arrays, say) is
    // skipped by resolution exactly like a missing one.
    const packagesWithLazyClasses = new Set(lazyClasses.map(c => c.packageName));
    const packageSubpaths = new Map<string, Map<string, SubpathExportInfo>>();
    for (const [depName, depDir] of lazyPackages.entries()) {
        const subpaths = packagesWithLazyClasses.has(depName)
            ? ResolveLazySubpathExports(depName, depDir)
            : resolveSubpathExportsDetailed(depDir);
        packageSubpaths.set(depName, subpaths);
    }

    // Map: "packageName::subpath" -> LazyChunk
    const chunks = new Map<string, LazyChunk>();
    const keysSeen = new Map<string, string>(); // key -> chunkKey (collision detection)
    const keysInChunk = new Map<string, Set<string>>(); // chunkKey -> Set<compoundKey>

    for (const cls of lazyClasses) {
        if (!cls.key) continue;

        const subpaths = packageSubpaths.get(cls.packageName);
        if (!subpaths || subpaths.size === 0) {
            // Non-class subpath exports (e.g. Zod `./schemas` or `./package.json`) belong to
            // eager root packages, not lazy chunk splitting — never collapse into a `'.'` chunk.
            continue;
        }

        // Package has class-bearing subpath exports — find which one contains this class
        // Use file path matching to disambiguate classes with the same name
        const packageDir = lazyPackages.get(cls.packageName)!;
        const foundSubpath = findClassSubpathByFile(cls, subpaths, packageDir);
        if (!foundSubpath) {
            log(`  Warning: ${cls.key} (${cls.className}) not found in any subpath of ${cls.packageName}, skipping`);
            continue;
        }
        const subpath = foundSubpath;
        const subpathClean = foundSubpath.replace(/^\.\//, '');
        const importPath = `${cls.packageName}/${subpathClean}`;
        const chunkKey = `${cls.packageName}::${foundSubpath}`;

        // Build compound key for collision detection: 'BaseClassName::Key'
        const compoundKey = `${cls.baseClassName || 'Unknown'}::${cls.key}`;

        // Collision detection: same compound key in different chunks
        const existingChunk = keysSeen.get(compoundKey);
        if (existingChunk && existingChunk !== chunkKey) {
            throw new Error(
                `Lazy config collision: key '${compoundKey}' is exported from both ` +
                `${existingChunk} and ${chunkKey}`
            );
        }
        keysSeen.set(compoundKey, chunkKey);

        if (!chunks.has(chunkKey)) {
            chunks.set(chunkKey, {
                packageName: cls.packageName,
                subpath,
                importPath,
                chunkVarName: buildChunkVarName(cls.packageName, subpath),
                entries: []
            });
            keysInChunk.set(chunkKey, new Set<string>());
        }

        const chunkKeySet = keysInChunk.get(chunkKey)!;
        if (chunkKeySet.has(compoundKey)) {
            // Skip duplicate priority overrides within the same chunk so emitted object literals
            // never repeat property keys (TS1117).
            continue;
        }
        chunkKeySet.add(compoundKey);

        chunks.get(chunkKey)!.entries.push({
            key: cls.key,
            baseClassName: cls.baseClassName || 'Unknown',
            ...(cls.metadataEntity !== undefined ? { metadataEntity: cls.metadataEntity } : {})
        });
    }

    // Sort entries within each chunk for deterministic output
    for (const chunk of chunks.values()) {
        chunk.entries.sort((a, b) => {
            const compoundA = `${a.baseClassName}::${a.key}`;
            const compoundB = `${b.baseClassName}::${b.key}`;
            return ordinalCompare(compoundA, compoundB);
        });
    }

    const sorted = Array.from(chunks.values()).sort((a, b) => ordinalCompare(a.importPath, b.importPath));
    uniquifyChunkVarNames(sorted);
    return sorted;
}

/**
 * Ensures every chunk's descriptor variable name is unique in the generated file. Subpath-derived
 * names collide when two packages expose the same subpath export (e.g. './plugins' in both
 * codegen-lib and metadata-sync produced two `const loadPlugins` → TS2451). Non-colliding
 * names are left untouched so existing generated files don't churn; every member of a colliding
 * group is package-qualified, which is deterministic regardless of chunk discovery order.
 */
function uniquifyChunkVarNames(chunks: LazyChunk[]): void {
    const byName = new Map<string, LazyChunk[]>();
    for (const chunk of chunks) {
        const group = byName.get(chunk.chunkVarName) ?? [];
        group.push(chunk);
        byName.set(chunk.chunkVarName, group);
    }

    for (const [name, group] of byName.entries()) {
        if (group.length < 2) continue;
        const suffix = name.replace(/^load/, '');
        group.forEach((chunk, index) => {
            const qualified = `${buildChunkVarName(chunk.packageName, '.')}${suffix}`;
            // Same package + same-named subpaths can't happen (chunkKey is unique per subpath),
            // but guard against pathological sanitized-name ties with an index suffix.
            const stillTaken = group.some((other, i) => i < index &&
                `${buildChunkVarName(other.packageName, '.')}${suffix}` === qualified);
            chunk.chunkVarName = stillTaken ? `${qualified}${index}` : qualified;
        });
    }
}

/**
 * Finds which subpath export contains a given class, using the source file path
 * to disambiguate when multiple subpaths export classes with the same name.
 *
 * Converts the class's source `.ts` path to the expected `.d.ts` path (src/ → dist/)
 * and checks which subpath's .d.ts tree includes that file.
 */
function findClassSubpathByFile(
    cls: RegisteredClassInfo,
    subpaths: Map<string, SubpathExportInfo>,
    packageDir: string
): string | undefined {
    // Collect all subpaths that contain a class with this name
    const candidates: string[] = [];
    for (const [subpath, info] of subpaths.entries()) {
        if (info.classNames.has(cls.className)) {
            candidates.push(subpath);
        }
    }

    if (candidates.length === 0) return undefined;
    if (candidates.length === 1) return candidates[0];

    // Multiple subpaths have this class name — disambiguate using file path.
    // Convert cls.filePath (src/Actions/components/foo.ts) to expected .d.ts
    // (dist/Actions/components/foo.d.ts) and check which subpath's tree matches.
    const relativeSource = path.relative(packageDir, cls.filePath);
    const expectedDts = relativeSource
        .replace(/^src\//, 'dist/')
        .replace(/\.ts$/, '.d.ts');
    const expectedDtsAbsolute = path.resolve(packageDir, expectedDts);

    for (const subpath of candidates) {
        const info = subpaths.get(subpath)!;
        const dtsFile = info.classToFile.get(cls.className);
        if (dtsFile && path.resolve(dtsFile) === expectedDtsAbsolute) {
            return subpath;
        }
    }

    // Fallback: return first candidate (shouldn't happen with correct .d.ts mapping)
    return candidates[0];
}

/**
 * Builds a deterministic chunk-descriptor variable name from a package name and subpath.
 *
 * Both package name and subpath are included to prevent collisions when
 * different packages export the same subpath (e.g. two packages both
 * exporting `./plugins` would otherwise both produce `loadPlugins`).
 *
 * Examples:
 *   ('@memberjunction/ng-dashboards', './ai-dashboards.module') → 'loadNgDashboardsAiDashboardsModule'
 *   ('@memberjunction/ng-explorer-settings', '.')               → 'loadNgExplorerSettings'
 *   ('@memberjunction/codegen-lib', './plugins')                → 'loadCodegenLibPlugins'
 *   ('@memberjunction/metadata-sync', './plugins')              → 'loadMetadataSyncPlugins'
 */
function buildChunkVarName(packageName: string, subpath: string): string {
    const pkgParts = sanitizePackageName(packageName).split('_').filter(Boolean);
    const pkgPascal = pkgParts.map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('');

    if (subpath === '.') {
        // Whole-package chunk: derive from package name only
        return `load${pkgPascal}`;
    }

    // Subpath chunk: combine package name + subpath to avoid cross-package collisions
    const clean = subpath
        .replace(/^\.\//, '')
        .replace(/\.module$/, '-module')
        .replace(/\.[^.]+$/, ''); // strip file extensions

    const subParts = clean.split(/[-./]/).filter(Boolean);
    const subPascal = subParts.map(p => p.charAt(0).toUpperCase() + p.slice(1)).join('');
    return `load${pkgPascal}${subPascal}`;
}

/**
 * Groups chunk descriptor names by base class, then by the literal `metadata.entity` their
 * registrations declare. Both levels and each chunk list are sorted for deterministic output.
 */
function buildEntityIndex(chunks: LazyChunk[]): Map<string, Map<string, string[]>> {
    const index = new Map<string, Map<string, Set<string>>>();
    for (const chunk of chunks) {
        for (const entry of chunk.entries) {
            if (entry.metadataEntity === undefined) continue;
            const byEntity = index.get(entry.baseClassName) ?? new Map<string, Set<string>>();
            const chunkNames = byEntity.get(entry.metadataEntity) ?? new Set<string>();
            chunkNames.add(chunk.chunkVarName);
            byEntity.set(entry.metadataEntity, chunkNames);
            index.set(entry.baseClassName, byEntity);
        }
    }
    const sorted = new Map<string, Map<string, string[]>>();
    for (const baseClassName of Array.from(index.keys()).sort(ordinalCompare)) {
        const byEntity = index.get(baseClassName)!;
        const sortedByEntity = new Map<string, string[]>();
        for (const entityName of Array.from(byEntity.keys()).sort(ordinalCompare)) {
            sortedByEntity.set(entityName, Array.from(byEntity.get(entityName)!).sort(ordinalCompare));
        }
        sorted.set(baseClassName, sortedByEntity);
    }
    return sorted;
}

/** Escapes a value for a single-quoted TypeScript string literal. */
function singleQuoted(value: string): string {
    return `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
}

/**
 * Emits LAZY_FEATURE_ENTITY_INDEX: base class → declared `metadata.entity` → the chunks whose
 * registrations declare it. A host loads every lazily registered class for one entity (a form's
 * panels) from it without reading or parsing registration keys.
 */
function generateEntityIndexLines(chunks: LazyChunk[]): string[] {
    const lines: string[] = [
        '/**',
        ' * Lazy chunks indexed by base class, then by the `metadata.entity` their registrations declare',
        " * (`'*'` for an entity-agnostic registration). Only literal entities are indexed.",
        ' */',
        'export const LAZY_FEATURE_ENTITY_INDEX: Record<string, Record<string, Array<{ chunkId: string; load: () => Promise<void> }>>> = {'
    ];
    for (const [baseClassName, byEntity] of buildEntityIndex(chunks)) {
        lines.push(`  ${singleQuoted(baseClassName)}: {`);
        for (const [entityName, chunkNames] of byEntity) {
            lines.push(`    ${singleQuoted(entityName)}: [${chunkNames.join(', ')}],`);
        }
        lines.push('  },');
    }
    lines.push('};');
    lines.push('');
    return lines;
}

/**
 * Generates the content of the lazy feature config TypeScript file.
 */
function generateLazyConfigContent(chunks: LazyChunk[]): string {
    const lines: string[] = [
        '/**',
        ' * AUTO-GENERATED FILE — DO NOT EDIT',
        ' * Generated by: mj codegen manifest --lazy-config',
        ' * Regenerate with: npm run mj:manifest:explorer',
        ' *',
        ' * Maps @RegisterClass entries to their lazy-loading chunks using compound keys.',
        ' * Compound key format: "BaseClassName::Key" (e.g., "BaseResourceComponent::HomeDashboard").',
        ' *',
        ' * When ClassFactory.GetRegistrationAsync() or CreateInstanceAsync() cannot find a',
        ' * registration synchronously, the registered lazy loader builds the compound key and',
        ' * looks it up here to dynamically import the chunk containing the class.',
        ' *',
        ' * Every entry carries an explicit `chunkId` — the dynamic import specifier — because many',
        ' * compound keys share one chunk and the registry must be able to tell those chunks apart.',
        ' * Do NOT collapse these into a shared helper that returns a closure: closures built by the',
        ' * same helper are indistinguishable by identity-adjacent means (e.g. Function.toString()),',
        ' * which silently merges all chunks into one.',
        ' */',
        ''
    ];

    // Emit one chunk descriptor per chunk
    for (const chunk of chunks) {
        lines.push(`// --- ${chunk.packageName} → ${chunk.subpath} (${chunk.entries.length} entries) ---`);
        lines.push(`const ${chunk.chunkVarName} = {`);
        lines.push(`  chunkId: '${chunk.importPath}',`);
        lines.push(`  load: () => import('${chunk.importPath}').then(() => {})`);
        lines.push('};');
        lines.push('');
    }

    // Emit the config record with compound keys
    lines.push('/**');
    lines.push(' * Complete mapping of compound keys (BaseClassName::Key) to their chunk descriptor.');
    lines.push(' * Covers all @RegisterClass decorated classes in lazy-loaded packages.');
    lines.push(' */');
    lines.push('export const LAZY_FEATURE_CONFIG: Record<string, { chunkId: string; load: () => Promise<void> }> = {');

    for (const chunk of chunks) {
        lines.push(`  // ${chunk.packageName} → ${chunk.subpath}`);
        for (const entry of chunk.entries) {
            const compoundKey = `${entry.baseClassName}::${entry.key}`;
            lines.push(`  '${compoundKey}': ${chunk.chunkVarName},`);
        }
        lines.push('');
    }

    lines.push('};');
    lines.push('');

    lines.push(...generateEntityIndexLines(chunks));

    // Count export
    const totalEntries = chunks.reduce((sum, c) => sum + c.entries.length, 0);
    lines.push(`export const LAZY_FEATURE_CONFIG_COUNT = ${totalEntries};`);
    lines.push('');

    return lines.join('\n');
}

/**
 * Writes content to a file only if it has changed, preserving mtime for build caches.
 * Returns true if the file was written.
 */
function writeIfChanged(filePath: string, content: string): boolean {
    const absolutePath = path.resolve(filePath);
    fs.mkdirSync(path.dirname(absolutePath), { recursive: true });

    let existing = '';
    try {
        existing = fs.readFileSync(absolutePath, 'utf-8');
    } catch {
        // File doesn't exist yet
    }

    if (existing === content) return false;

    fs.writeFileSync(absolutePath, content, 'utf-8');
    return true;
}

// ============================================================================
// Main Entry Point
// ============================================================================

/**
 * Generates a class registrations manifest for the app in the given directory.
 *
 * Walks the app's dependency tree from its package.json, scans each dependency
 * for @RegisterClass decorators, and writes an import manifest that prevents
 * tree-shaking from removing those classes.
 *
 * @param options - Configuration options
 * @returns Result with discovered classes and generated manifest path
 *
 * @example
 * ```typescript
 * import { generateClassRegistrationsManifest } from '@memberjunction/codegen-lib';
 *
 * const result = await generateClassRegistrationsManifest({
 *     outputPath: './src/generated/class-manifest.ts'
 * });
 *
 * if (result.success) {
 *     console.log(`Manifest: ${result.packages.length} packages, ${result.classes.length} classes`);
 * }
 * ```
 */
export async function GenerateClassRegistrationsManifest(
    options: GenerateManifestOptions
): Promise<GenerateManifestResult> {
    const {
        outputPath,
        appDir = process.cwd(),
        verbose = true,
        filterBaseClasses,
        excludePatterns = [],
        excludePackages = [],
        syncDependencies = true,
        scanDist = false,
        lazyConfigPath,
        useDiskCache = true,
        astCachePath: explicitAstCachePath
    } = options;

    const errors: string[] = [];
    const allClasses: RegisteredClassInfo[] = [];

    // verbose log: only emitted with verbose=true (e.g. not during prestart)
    const log = (msg: string) => {
        if (verbose) console.log(`[class-manifest] ${msg}`);
    };

    const absoluteAppDir = path.resolve(appDir);

    astCacheHits = 0;
    astCacheMisses = 0;

    const cacheFilePath = useDiskCache
        ? (explicitAstCachePath ?? ResolveDefaultAstCachePath(absoluteAppDir))
        : null;
    if (cacheFilePath) {
        LoadManifestASTCacheFromDisk(cacheFilePath);
    }

    // Read the app's package.json
    const appPkg = readPackageJson(absoluteAppDir);
    if (!appPkg) {
        errors.push(`No package.json found in ${absoluteAppDir}`);
        return { success: false, outputPath, ManifestChanged: false, classes: [], packages: [], totalDepsWalked: 0, AddedDependencies: {}, errors, LazyConfigChanged: false };
    }

    log(`Building manifest for: ${appPkg.name}`);
    log(`App directory: ${absoluteAppDir}`);

    // Walk the dependency tree
    const depTree = walkDependencyTree(absoluteAppDir, log, excludePackages);
    log(`Dependency tree: ${depTree.size} packages`);
    if (scanDist) {
        log('Dist scanning enabled: will scan dist/ for packages without src/');
    }

    // Scan each dependency for @RegisterClass decorators
    let packagesWithDecorators = 0;
    for (const [depName, depDir] of Array.from(depTree.entries())) {
        const { files, isCompiledJS } = await findScannableFiles(depDir, excludePatterns, scanDist);
        if (files.length === 0) continue;

        let foundInPackage = false;
        for (const filePath of files) {
            try {
                const classes = extractRegisterClassForFile(filePath, depName, isCompiledJS);
                if (classes.length > 0) {
                    foundInPackage = true;
                    allClasses.push(...classes);
                }
            } catch (err) {
                errors.push(`Error reading ${filePath}: ${err}`);
            }
        }

        if (foundInPackage) packagesWithDecorators++;
    }

    log(`Found ${allClasses.length} @RegisterClass decorators in ${packagesWithDecorators} packages`);

    // Build export map and filter to only classes actually exported from public API
    log('Verifying classes are exported from package public APIs...');
    const exportsMap = buildPackageExportsMap(depTree, log);
    const { exported: verifiedClasses, skipped } = filterToExportedClasses(allClasses, exportsMap, log);
    log(`Verified: ${verifiedClasses.length} exported, ${skipped.length} skipped (not in public API)`);

    // Generate manifest using only verified classes
    const manifestContent = generateManifestContent(verifiedClasses, appPkg.name, depTree, log, filterBaseClasses);
    const absoluteOutputPath = path.resolve(outputPath);
    let manifestChanged = false;

    try {
        fs.mkdirSync(path.dirname(absoluteOutputPath), { recursive: true });

        // Only write if content actually changed to preserve file mtime and avoid
        // invalidating Angular's .angular cache or esbuild's incremental build cache
        let existingContent = '';
        try {
            existingContent = fs.readFileSync(absoluteOutputPath, 'utf-8');
        } catch {
            // File doesn't exist yet, that's fine
        }

        if (existingContent !== manifestContent) {
            fs.writeFileSync(absoluteOutputPath, manifestContent, 'utf-8');
            manifestChanged = true;
            log(`Wrote manifest to: ${absoluteOutputPath}`);
        } else {
            log(`Manifest unchanged, skipped write`);
        }
    } catch (err) {
        errors.push(`Error writing manifest: ${err}`);
        if (cacheFilePath && astCacheDirty) {
            SaveManifestASTCacheToDisk(cacheFilePath);
        }
        return { success: false, outputPath: absoluteOutputPath, ManifestChanged: false, classes: allClasses, packages: [], totalDepsWalked: depTree.size, AddedDependencies: {}, errors };
    }

    const uniquePackages = Array.from(new Set(verifiedClasses.map(c => c.packageName))).sort();

    // Reconcile manifest-imported packages against declared dependencies
    let addedDependencies: Record<string, string> = {};
    if (syncDependencies && uniquePackages.length > 0) {
        log('Checking for missing package.json dependencies...');
        try {
            const reconciliation = reconcileDependencies(uniquePackages, absoluteAppDir, depTree, log);
            addedDependencies = reconciliation.Added;
        } catch (err) {
            errors.push(`Error reconciling dependencies: ${err}`);
        }
    }

    // Lazy config generation
    let lazyConfigChanged = false;
    if (lazyConfigPath && excludePackages.length > 0) {
        log('');
        log('--- Lazy Config Generation ---');

        try {
            // Walk full dep tree (no excludes) to find packages excluded from the eager manifest.
            // Runtime dependencies ONLY (includeRootDevDependencies=false): lazy chunks are
            // dynamic import()s bundled into the browser app, so packages reachable only through
            // a devDependency (build tooling like @memberjunction/cli) must never contribute
            // chunks — they'd pull node-only code into the bundle and collide on loader names
            // (two packages exposing './plugins' both produced `const loadPlugins`, #3139 fallout).
            const fullDepTree = walkDependencyTree(absoluteAppDir, log, [], false);

            // Detect the package that hosts the lazy config file to prevent self-imports
            const hostPackageName = resolveHostPackage(lazyConfigPath, fullDepTree);
            if (hostPackageName) {
                log(`Lazy config host package: ${hostPackageName} (will be excluded from scan)`);
            }

            const { chunks, errors: lazyErrors } = buildLazyChunks(
                excludePackages, fullDepTree,
                excludePatterns, scanDist, log, hostPackageName
            );
            errors.push(...lazyErrors);

            if (chunks.length > 0) {
                const totalEntries = chunks.reduce((sum, c) => sum + c.entries.length, 0);
                log(`Lazy config: ${totalEntries} entries across ${chunks.length} chunks`);

                const lazyContent = generateLazyConfigContent(chunks);
                lazyConfigChanged = writeIfChanged(lazyConfigPath, lazyContent);

                if (lazyConfigChanged) {
                    log(`Wrote lazy config to: ${path.resolve(lazyConfigPath)}`);
                } else {
                    log(`Lazy config unchanged, skipped write`);
                }
            } else {
                log('Lazy config: no lazy-loadable classes found');
            }

            // --- Coverage Audit ---
            // Scan the full dep tree (no excludes) for ALL @RegisterClass classes,
            // then check that every class is covered by either the lite manifest or a lazy chunk.
            log('');
            log('--- Coverage Audit ---');
            const fullClasses = await scanPackagesForDecorators(fullDepTree, excludePatterns, scanDist, errors);
            const fullClassesWithKeys = fullClasses.filter(c => c.key);

            // Build sets of covered class names
            const eagerClassNames = new Set(verifiedClasses.map(c => c.className));
            const lazyClassNames = new Set<string>();
            for (const chunk of chunks) {
                // Re-scan the chunk's packages to get class names (entries have keys, not classNames)
                // Use the fullClasses list filtered to matching package + key
                for (const entry of chunk.entries) {
                    const match = fullClassesWithKeys.find(
                        c => c.key === entry.key && c.baseClassName === entry.baseClassName && c.packageName === chunk.packageName
                    );
                    if (match) {
                        lazyClassNames.add(match.className);
                    }
                }
            }

            // Find gaps: classes with keys that are in neither set
            const gaps: RegisteredClassInfo[] = [];
            for (const cls of fullClassesWithKeys) {
                if (!eagerClassNames.has(cls.className) && !lazyClassNames.has(cls.className)) {
                    // Check if this class is from a package that we're supposed to handle
                    // (i.e., it's in the exclude list, so it should be in lazy config)
                    const isExcludedPackage = excludePackages.some(ep => cls.packageName.startsWith(ep));
                    if (isExcludedPackage) {
                        gaps.push(cls);
                    }
                }
            }

            if (gaps.length > 0) {
                log('');
                log(`⚠ Coverage gap: ${gaps.length} @RegisterClass class(es) will be tree-shaken:`);
                // Group by package for readable output
                const byPackage = new Map<string, RegisteredClassInfo[]>();
                for (const gap of gaps) {
                    const existing = byPackage.get(gap.packageName) || [];
                    existing.push(gap);
                    byPackage.set(gap.packageName, existing);
                }
                for (const [pkg, classes] of byPackage.entries()) {
                    log(`  ${pkg}:`);
                    for (const cls of classes) {
                        log(`    - ${cls.className} (${cls.baseClassName || '?'}, '${cls.key}')`);
                        log(`      Not in any subpath export. Add to a module or the eager manifest.`);
                    }
                }

                if (options.strict) {
                    errors.push(`Coverage audit failed: ${gaps.length} @RegisterClass class(es) are not covered by the eager manifest or any lazy chunk. Run with --verbose to see details.`);
                }
            } else {
                log(`Coverage audit passed: all ${fullClassesWithKeys.length} keyed @RegisterClass classes are covered`);
            }
        } catch (err) {
            errors.push(`Error generating lazy config: ${err}`);
        }
    }

    if (cacheFilePath && astCacheDirty) {
        SaveManifestASTCacheToDisk(cacheFilePath);
    }

    return {
        success: errors.length === 0,
        outputPath: absoluteOutputPath,
        ManifestChanged: manifestChanged,
        LazyConfigChanged: lazyConfigChanged,
        classes: verifiedClasses,
        packages: uniquePackages,
        totalDepsWalked: depTree.size,
        AddedDependencies: addedDependencies,
        errors
    };
}

/** @deprecated Use {@link GenerateClassRegistrationsManifest}. */
export async function generateClassRegistrationsManifest(
    options: GenerateManifestOptions
): Promise<GenerateManifestResult> {
    return GenerateClassRegistrationsManifest(options);
}
