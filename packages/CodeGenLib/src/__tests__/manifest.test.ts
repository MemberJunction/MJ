import { describe, it, expect, vi, beforeEach } from 'vitest';
import ts from 'typescript';
import * as fs from 'fs';
import * as path from 'path';
import { glob } from 'glob';
import {
    GenerateClassRegistrationsManifest,
    ResolveSubpathExports,
    ResolveLazySubpathExports,
    IsTestOrMockFilePath,
} from '../Manifest/GenerateClassRegistrationsManifest';

// We test the pure functions from the manifest generator by importing via a module-level mock setup.
// Many functions in the manifest generator are module-private, but we can test the exported types
// and the extractRegisterClassDecorators logic by creating our own test source code and parsing it.

// Mock fs, glob, and path for anything the module loads at import time
vi.mock('fs', async () => {
    const actual = await vi.importActual<typeof import('fs')>('fs');
    return {
        ...actual,
        default: {
            ...actual,
            existsSync: vi.fn().mockReturnValue(false),
            readFileSync: vi.fn().mockReturnValue('{}'),
            writeFileSync: vi.fn(),
            realpathSync: vi.fn((p: string) => p),
            mkdirSync: vi.fn()
        },
        existsSync: vi.fn().mockReturnValue(false),
        readFileSync: vi.fn().mockReturnValue('{}'),
        writeFileSync: vi.fn(),
        realpathSync: vi.fn((p: string) => p),
        mkdirSync: vi.fn()
    };
});

vi.mock('glob', () => {
    // Create the mock glob function with a .sync property attached
    const mockGlob = Object.assign(vi.fn().mockResolvedValue([]), {
        sync: vi.fn().mockReturnValue([])
    });
    return {
        glob: mockGlob,
        globSync: vi.fn().mockReturnValue([])
    };
});

// Since the functions we want to test are not exported, we test the underlying TypeScript AST parsing
// which is the core logic of the manifest generator

describe('Manifest Generator - TypeScript AST Parsing', () => {
    function parseSourceForRegisterClass(sourceCode: string): { className: string; baseClass?: string; key?: string }[] {
        const sourceFile = ts.createSourceFile(
            'test.ts',
            sourceCode,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TS
        );

        const results: { className: string; baseClass?: string; key?: string }[] = [];

        function visit(node: ts.Node): void {
            if (ts.isClassDeclaration(node) && node.name) {
                const decorators = ts.getDecorators(node);
                if (decorators) {
                    for (const decorator of decorators) {
                        if (ts.isCallExpression(decorator.expression)) {
                            const expr = decorator.expression;
                            if (ts.isIdentifier(expr.expression) && expr.expression.text === 'RegisterClass') {
                                const info: { className: string; baseClass?: string; key?: string } = {
                                    className: node.name.text
                                };
                                if (expr.arguments.length > 0 && ts.isIdentifier(expr.arguments[0])) {
                                    info.baseClass = expr.arguments[0].text;
                                }
                                if (expr.arguments.length > 1 && ts.isStringLiteral(expr.arguments[1])) {
                                    info.key = expr.arguments[1].text;
                                }
                                results.push(info);
                            }
                        }
                    }
                }
            }
            ts.forEachChild(node, visit);
        }

        visit(sourceFile);
        return results;
    }

    it('should detect @RegisterClass on a class', () => {
        const source = `
            import { RegisterClass } from '@memberjunction/global';
            @RegisterClass(BaseEntity, 'Users')
            export class MJUserEntity extends BaseEntity {}
        `;
        const results = parseSourceForRegisterClass(source);
        expect(results).toHaveLength(1);
        expect(results[0].className).toBe('MJUserEntity');
        expect(results[0].baseClass).toBe('BaseEntity');
        expect(results[0].key).toBe('Users');
    });

    it('should detect multiple @RegisterClass decorators in one file', () => {
        const source = `
            @RegisterClass(BaseEntity, 'Users')
            export class MJUserEntity extends BaseEntity {}

            @RegisterClass(BaseEntity, 'Roles')
            export class MJRoleEntity extends BaseEntity {}
        `;
        const results = parseSourceForRegisterClass(source);
        expect(results).toHaveLength(2);
        expect(results[0].className).toBe('MJUserEntity');
        expect(results[1].className).toBe('MJRoleEntity');
    });

    it('should return empty for files without @RegisterClass', () => {
        const source = `
            export class SimpleClass {
                DoSomething() {}
            }
        `;
        const results = parseSourceForRegisterClass(source);
        expect(results).toHaveLength(0);
    });

    it('should handle class with no key argument', () => {
        const source = `
            @RegisterClass(BaseAction)
            export class MyAction extends BaseAction {}
        `;
        const results = parseSourceForRegisterClass(source);
        expect(results).toHaveLength(1);
        expect(results[0].className).toBe('MyAction');
        expect(results[0].baseClass).toBe('BaseAction');
        expect(results[0].key).toBeUndefined();
    });

    it('should skip undecorated classes', () => {
        const source = `
            export class NotDecorated {}

            @RegisterClass(BaseEntity, 'Decorated')
            export class DecoratedClass extends BaseEntity {}

            export class AlsoNotDecorated {}
        `;
        const results = parseSourceForRegisterClass(source);
        expect(results).toHaveLength(1);
        expect(results[0].className).toBe('DecoratedClass');
    });

    it('should ignore other decorators', () => {
        const source = `
            @Component({})
            export class MyComponent {}

            @RegisterClass(BaseEntity, 'Test')
            @Injectable()
            export class MJTestEntity extends BaseEntity {}
        `;
        const results = parseSourceForRegisterClass(source);
        expect(results).toHaveLength(1);
        expect(results[0].className).toBe('MJTestEntity');
    });
});

describe('Manifest Generator Types', () => {
    it('should have RegisteredClassInfo shape', () => {
        // Validate the type shape compiles
        const info: { className: string; filePath: string; packageName: string; baseClassName?: string; key?: string } = {
            className: 'TestClass',
            filePath: '/path/to/file.ts',
            packageName: '@memberjunction/test'
        };
        expect(info.className).toBe('TestClass');
        expect(info.filePath).toBe('/path/to/file.ts');
        expect(info.packageName).toBe('@memberjunction/test');
    });

    it('should have GenerateManifestOptions shape', () => {
        const options: {
            outputPath: string;
            appDir?: string;
            verbose?: boolean;
            filterBaseClasses?: string[];
            excludePatterns?: string[];
            excludePackages?: string[];
            syncDependencies?: boolean;
            scanDist?: boolean;
        } = {
            outputPath: './manifest.ts',
            verbose: true,
            excludePackages: ['@memberjunction'],
            syncDependencies: true,
            scanDist: false
        };
        expect(options.outputPath).toBe('./manifest.ts');
        expect(options.excludePackages).toContain('@memberjunction');
        expect(options.syncDependencies).toBe(true);
        expect(options.scanDist).toBe(false);
    });

    it('should have GenerateManifestResult shape', () => {
        const result: {
            success: boolean;
            outputPath: string;
            ManifestChanged: boolean;
            classes: unknown[];
            packages: string[];
            totalDepsWalked: number;
            AddedDependencies: Record<string, string>;
            errors: string[];
        } = {
            success: true,
            outputPath: './manifest.ts',
            ManifestChanged: false,
            classes: [],
            packages: ['@memberjunction/core'],
            totalDepsWalked: 15,
            AddedDependencies: {},
            errors: []
        };
        expect(result.success).toBe(true);
        expect(result.packages).toHaveLength(1);
        expect(result.AddedDependencies).toEqual({});
    });
});

// =============================================================================
// Compiled JS Extraction Tests
// =============================================================================
// When a package ships only dist/ (no src/), the manifest generator can scan
// compiled .js files (with --scan-dist). TypeScript downlevels decorators into
// __decorate() calls. We re-implement the AST extraction logic here to test it.
// =============================================================================

describe('Manifest Generator - Compiled JS Extraction', () => {
    /**
     * Re-implements the AST logic from extractRegisterClassFromCompiledJS()
     * so we can test it without exporting the private function.
     *
     * Uses TypeScript's parser with ScriptKind.JS to walk the AST for
     * `ClassName = __decorate([ RegisterClass(Base, 'key') ], ClassName)` patterns.
     */
    function parseCompiledJSForRegisterClass(
        sourceCode: string
    ): { className: string; baseClass?: string; key?: string }[] {
        const results: { className: string; baseClass?: string; key?: string }[] = [];
        if (!sourceCode.includes('RegisterClass')) return results;

        const sourceFile = ts.createSourceFile(
            'test.js',
            sourceCode,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.JS
        );

        function visit(node: ts.Node): void {
            if (ts.isExpressionStatement(node)) {
                const expr = node.expression;
                if (ts.isBinaryExpression(expr) && expr.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
                    if (ts.isIdentifier(expr.left) && ts.isCallExpression(expr.right)) {
                        const className = expr.left.text;
                        const callExpr = expr.right;
                        if (ts.isIdentifier(callExpr.expression) && callExpr.expression.text === '__decorate' &&
                            callExpr.arguments.length >= 1 && ts.isArrayLiteralExpression(callExpr.arguments[0])) {
                            for (const element of callExpr.arguments[0].elements) {
                                if (!ts.isCallExpression(element)) continue;
                                if (!ts.isIdentifier(element.expression) || element.expression.text !== 'RegisterClass') continue;

                                const info: { className: string; baseClass?: string; key?: string } = { className };
                                const args = element.arguments;
                                if (args.length > 0 && ts.isIdentifier(args[0])) {
                                    info.baseClass = args[0].text;
                                }
                                if (args.length > 1 && ts.isStringLiteral(args[1])) {
                                    info.key = args[1].text;
                                }
                                results.push(info);
                            }
                        }
                    }
                }
            }
            ts.forEachChild(node, visit);
        }

        visit(sourceFile);
        return results;
    }

    it('should detect RegisterClass in standard ESM compiled output', () => {
        const source = `
var __decorate = (this && this.__decorate) || function (decorators, target, key, desc) {
    var c = arguments.length;
    return c;
};
import { BaseEntity } from "@memberjunction/core";
import { RegisterClass } from "@memberjunction/global";

let MJDashboardEntityExtended = class MJDashboardEntityExtended extends MJDashboardEntity {
    constructor() { super(); }
};
MJDashboardEntityExtended = __decorate([
    RegisterClass(BaseEntity, 'MJ: Dashboards')
], MJDashboardEntityExtended);
export { MJDashboardEntityExtended };
        `;
        const results = parseCompiledJSForRegisterClass(source);
        expect(results).toHaveLength(1);
        expect(results[0].className).toBe('MJDashboardEntityExtended');
        expect(results[0].baseClass).toBe('BaseEntity');
        expect(results[0].key).toBe('MJ: Dashboards');
    });

    it('should detect multiple RegisterClass decorators across classes', () => {
        const source = `
let UserEntity = class UserEntity extends BaseEntity {};
UserEntity = __decorate([
    RegisterClass(BaseEntity, 'Users')
], UserEntity);

let RoleEntity = class RoleEntity extends BaseEntity {};
RoleEntity = __decorate([
    RegisterClass(BaseEntity, 'Roles')
], RoleEntity);
        `;
        const results = parseCompiledJSForRegisterClass(source);
        expect(results).toHaveLength(2);
        expect(results[0].className).toBe('UserEntity');
        expect(results[0].key).toBe('Users');
        expect(results[1].className).toBe('RoleEntity');
        expect(results[1].key).toBe('Roles');
    });

    it('should handle RegisterClass without a key argument', () => {
        const source = `
let MyAction = class MyAction extends BaseAction {};
MyAction = __decorate([
    RegisterClass(BaseAction)
], MyAction);
        `;
        const results = parseCompiledJSForRegisterClass(source);
        expect(results).toHaveLength(1);
        expect(results[0].className).toBe('MyAction');
        expect(results[0].baseClass).toBe('BaseAction');
        expect(results[0].key).toBeUndefined();
    });

    it('should handle RegisterClass alongside other decorators', () => {
        const source = `
let MJTestEntity = class MJTestEntity extends BaseEntity {};
MJTestEntity = __decorate([
    SomeOtherDecorator(),
    RegisterClass(BaseEntity, 'Test Entities'),
    Injectable()
], MJTestEntity);
        `;
        const results = parseCompiledJSForRegisterClass(source);
        expect(results).toHaveLength(1);
        expect(results[0].className).toBe('MJTestEntity');
        expect(results[0].baseClass).toBe('BaseEntity');
        expect(results[0].key).toBe('Test Entities');
    });

    it('should return empty for files without RegisterClass', () => {
        const source = `
let SimpleClass = class SimpleClass {};
SimpleClass = __decorate([
    Injectable()
], SimpleClass);
export { SimpleClass };
        `;
        const results = parseCompiledJSForRegisterClass(source);
        expect(results).toHaveLength(0);
    });

    it('should return empty for files with no __decorate calls', () => {
        const source = `
export class PlainClass {
    doSomething() { return 42; }
}
        `;
        const results = parseCompiledJSForRegisterClass(source);
        expect(results).toHaveLength(0);
    });

    it('should handle single-line minified output', () => {
        const source = `let Foo=class Foo extends Bar{};Foo=__decorate([RegisterClass(Bar,'Foos')],Foo);`;
        const results = parseCompiledJSForRegisterClass(source);
        expect(results).toHaveLength(1);
        expect(results[0].className).toBe('Foo');
        expect(results[0].baseClass).toBe('Bar');
        expect(results[0].key).toBe('Foos');
    });

    it('should handle double-quoted key strings', () => {
        const source = `
let MyEntity = class MyEntity extends BaseEntity {};
MyEntity = __decorate([
    RegisterClass(BaseEntity, "My Entities")
], MyEntity);
        `;
        const results = parseCompiledJSForRegisterClass(source);
        expect(results).toHaveLength(1);
        expect(results[0].key).toBe('My Entities');
    });

    it('should handle keys with special characters like MJ: prefix', () => {
        const source = `
let AIAgentRunEntity = class AIAgentRunEntity extends BaseEntity {};
AIAgentRunEntity = __decorate([
    RegisterClass(BaseEntity, 'MJ: AI Agent Runs')
], AIAgentRunEntity);
        `;
        const results = parseCompiledJSForRegisterClass(source);
        expect(results).toHaveLength(1);
        expect(results[0].className).toBe('AIAgentRunEntity');
        expect(results[0].key).toBe('MJ: AI Agent Runs');
    });
});

describe('isPackageExcluded (logic test)', () => {
    // Re-implement the logic to test it since it's a private function
    function isPackageExcluded(packageName: string, excludePackages: string[]): boolean {
        return excludePackages.some(prefix => packageName.startsWith(prefix));
    }

    it('should exclude packages matching a prefix', () => {
        expect(isPackageExcluded('@memberjunction/core', ['@memberjunction'])).toBe(true);
    });

    it('should not exclude packages not matching any prefix', () => {
        expect(isPackageExcluded('lodash', ['@memberjunction'])).toBe(false);
    });

    it('should handle multiple prefixes', () => {
        expect(isPackageExcluded('@angular/core', ['@memberjunction', '@angular'])).toBe(true);
    });

    it('should return false for empty excludePackages', () => {
        expect(isPackageExcluded('@memberjunction/core', [])).toBe(false);
    });

    it('should handle exact match', () => {
        expect(isPackageExcluded('lodash', ['lodash'])).toBe(true);
    });

    it('should not match partial package names incorrectly', () => {
        expect(isPackageExcluded('lodash-es', ['lodash'])).toBe(true); // starts with lodash
        expect(isPackageExcluded('my-lodash', ['lodash'])).toBe(false); // doesn't start with lodash
    });
});

describe('Dependency reconciliation (logic tests)', () => {
    // Re-implement the core logic functions to test them since they're private

    function findMissingDependencies(
        manifestPackages: string[],
        currentDeps: Record<string, string>,
        depTreeVersions: Record<string, string>
    ): Record<string, string> {
        const missing: Record<string, string> = {};
        for (const pkg of manifestPackages) {
            if (currentDeps[pkg]) continue;
            const version = depTreeVersions[pkg];
            if (version) {
                missing[pkg] = version;
            }
        }
        return missing;
    }

    function sortObjectKeys(obj: Record<string, string>): Record<string, string> {
        const sorted: Record<string, string> = {};
        for (const key of Object.keys(obj).sort()) {
            sorted[key] = obj[key];
        }
        return sorted;
    }

    describe('findMissingDependencies', () => {
        it('should detect packages missing from dependencies', () => {
            const manifest = ['@memberjunction/ai-openai', '@memberjunction/ai-anthropic', '@memberjunction/core'];
            const currentDeps = { '@memberjunction/core': '5.2.0' };
            const versions = {
                '@memberjunction/ai-openai': '5.2.0',
                '@memberjunction/ai-anthropic': '5.2.0',
                '@memberjunction/core': '5.2.0'
            };
            const missing = findMissingDependencies(manifest, currentDeps, versions);
            expect(missing).toEqual({
                '@memberjunction/ai-openai': '5.2.0',
                '@memberjunction/ai-anthropic': '5.2.0'
            });
        });

        it('should return empty when all packages are already declared', () => {
            const manifest = ['@memberjunction/core', '@memberjunction/global'];
            const currentDeps = {
                '@memberjunction/core': '5.2.0',
                '@memberjunction/global': '5.2.0'
            };
            const versions = {
                '@memberjunction/core': '5.2.0',
                '@memberjunction/global': '5.2.0'
            };
            const missing = findMissingDependencies(manifest, currentDeps, versions);
            expect(Object.keys(missing)).toHaveLength(0);
        });

        it('should skip packages whose version cannot be resolved', () => {
            const manifest = ['@memberjunction/core', 'unknown-pkg'];
            const currentDeps = {};
            const versions = { '@memberjunction/core': '5.2.0' };
            const missing = findMissingDependencies(manifest, currentDeps, versions);
            expect(missing).toEqual({ '@memberjunction/core': '5.2.0' });
            expect(missing['unknown-pkg']).toBeUndefined();
        });

        it('should handle empty manifest packages', () => {
            const missing = findMissingDependencies([], { '@memberjunction/core': '5.2.0' }, {});
            expect(Object.keys(missing)).toHaveLength(0);
        });

        it('should handle empty current dependencies', () => {
            const manifest = ['@memberjunction/core'];
            const versions = { '@memberjunction/core': '5.2.0' };
            const missing = findMissingDependencies(manifest, {}, versions);
            expect(missing).toEqual({ '@memberjunction/core': '5.2.0' });
        });
    });

    describe('sortObjectKeys', () => {
        it('should sort keys alphabetically', () => {
            const input = { 'zebra': '1.0', 'alpha': '2.0', 'middle': '3.0' };
            const sorted = sortObjectKeys(input);
            expect(Object.keys(sorted)).toEqual(['alpha', 'middle', 'zebra']);
        });

        it('should sort scoped package names correctly', () => {
            const input = {
                '@memberjunction/core': '5.2.0',
                '@memberjunction/ai-openai': '5.2.0',
                '@memberjunction/actions': '5.2.0'
            };
            const sorted = sortObjectKeys(input);
            expect(Object.keys(sorted)).toEqual([
                '@memberjunction/actions',
                '@memberjunction/ai-openai',
                '@memberjunction/core'
            ]);
        });

        it('should handle empty object', () => {
            expect(Object.keys(sortObjectKeys({}))).toHaveLength(0);
        });

        it('should preserve values', () => {
            const input = { 'b': '2.0', 'a': '1.0' };
            const sorted = sortObjectKeys(input);
            expect(sorted['a']).toBe('1.0');
            expect(sorted['b']).toBe('2.0');
        });
    });
});

// ============================================================================
// Integration tests: exercise the real generateClassRegistrationsManifest
// function with a virtual filesystem to verify the syncDependencies feature.
// ============================================================================

describe('generateClassRegistrationsManifest - syncDependencies integration', () => {
    /**
     * Virtual filesystem: path → file content.
     * existsSync checks this map; readFileSync returns from it.
     */
    let virtualFiles: Record<string, string>;

    /** Captures every writeFileSync call for assertions. */
    let writtenFiles: Array<{ path: string; content: string }>;

    // Use platform-resolved absolute paths so virtualFiles keys match what
    // the function-under-test sees after `path.resolve()` / `path.join()` —
    // on Windows this becomes `C:/test-app/...`, on Unix `/test-app/...`.
    // We always normalize backslashes to forward slashes (see `norm` below)
    // so virtualFiles keys can be written with one consistent style.
    const appDir = path.resolve('/test-app').replace(/\\/g, '/');
    const outputPath = `${appDir}/src/generated/manifest.ts`;

    /**
     * Builds a minimal dependency graph where:
     *   test-app → @test/bundle → @test/provider (has @RegisterClass)
     *
     * @test/provider is a TRANSITIVE dependency — it is NOT listed in
     * test-app's direct dependencies. This is the scenario from issue #2008.
     */
    function setupVirtualFileSystem(): void {
        virtualFiles = {
            // App package.json — only @test/bundle is a direct dependency
            [`${appDir}/package.json`]: JSON.stringify({
                name: 'test-app',
                dependencies: { '@test/bundle': '1.0.0' }
            }, null, 2),

            // Bundle package — depends on @test/provider transitively
            [`${appDir}/node_modules/@test/bundle/package.json`]: JSON.stringify({
                name: '@test/bundle',
                version: '1.0.0',
                dependencies: { '@test/provider': '1.0.0' }
            }),

            // Provider package — has @RegisterClass but is NOT a direct dep
            [`${appDir}/node_modules/@test/provider/package.json`]: JSON.stringify({
                name: '@test/provider',
                version: '1.0.0',
                dependencies: {}
            }),

            // Provider source with @RegisterClass decorator
            [`${appDir}/node_modules/@test/provider/src/provider.ts`]: [
                "import { RegisterClass } from '@memberjunction/global';",
                "@RegisterClass(BaseProvider, 'TestProvider')",
                "export class TestProvider extends BaseProvider {}"
            ].join('\n'),
        };
    }

    // Normalize path separators so the virtual filesystem (forward-slash keys)
    // can be looked up with paths that node's `path.join` may have produced
    // with backslashes on Windows.
    const norm = (p: string) => p.replace(/\\/g, '/');

    beforeEach(() => {
        vi.clearAllMocks();
        writtenFiles = [];
        setupVirtualFileSystem();

        // existsSync: true for files in virtualFiles or directories containing them
        vi.mocked(fs.existsSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return true;
            // Directory check: exists if any file lives under it
            return Object.keys(virtualFiles).some(f => f.startsWith(pathStr + '/'));
        });

        // readFileSync: return content from virtual filesystem
        vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return virtualFiles[pathStr] as string & Buffer;
            const err = new Error(`ENOENT: no such file or directory, open '${pathStr}'`);
            (err as NodeJS.ErrnoException).code = 'ENOENT';
            throw err;
        });

        // writeFileSync: capture all writes (normalize so test assertions match
        // the forward-slash paths used in virtualFiles keys)
        vi.mocked(fs.writeFileSync).mockImplementation((p: fs.PathLike, content: string | NodeJS.ArrayBufferView) => {
            writtenFiles.push({ path: norm(p.toString()), content: content.toString() });
        });

        vi.mocked(fs.mkdirSync).mockImplementation(() => undefined as unknown as string);
        vi.mocked(fs.realpathSync).mockImplementation((p: fs.PathLike) => norm(p.toString()) as string & Buffer);

        // glob: return .ts source files under the requested cwd
        vi.mocked(glob).mockImplementation(async (_pattern: string | string[], opts?: Record<string, unknown>) => {
            const cwd = norm((opts?.cwd as string) || '');
            return Object.keys(virtualFiles).filter(
                f => f.startsWith(cwd + '/') && f.endsWith('.ts') && !f.endsWith('.d.ts')
            );
        });
    });

    it('should add missing transitive dependencies to package.json', async () => {
        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: true,
        });

        expect(result.success).toBe(true);
        expect(result.AddedDependencies).toEqual({ '@test/provider': '1.0.0' });

        // Verify package.json was rewritten with the added dependency
        const pkgWrite = writtenFiles.find(w => w.path === `${appDir}/package.json`);
        expect(pkgWrite).toBeDefined();
        const updatedPkg = JSON.parse(pkgWrite!.content);
        expect(updatedPkg.dependencies['@test/bundle']).toBe('1.0.0');
        expect(updatedPkg.dependencies['@test/provider']).toBe('1.0.0');
    });

    it('should NOT modify package.json when syncDependencies is false', async () => {
        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
        });

        expect(result.success).toBe(true);
        expect(result.AddedDependencies).toEqual({});

        // package.json should NOT have been written
        const pkgWrite = writtenFiles.find(w => w.path === `${appDir}/package.json`);
        expect(pkgWrite).toBeUndefined();
    });

    it('should report no additions when all deps are already declared', async () => {
        // Pre-declare @test/provider in the app's direct dependencies
        virtualFiles[`${appDir}/package.json`] = JSON.stringify({
            name: 'test-app',
            dependencies: {
                '@test/bundle': '1.0.0',
                '@test/provider': '1.0.0'
            }
        }, null, 2);

        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: true,
        });

        expect(result.success).toBe(true);
        expect(result.AddedDependencies).toEqual({});

        // package.json should NOT have been rewritten
        const pkgWrite = writtenFiles.find(w => w.path === `${appDir}/package.json`);
        expect(pkgWrite).toBeUndefined();
    });

    it('should sort dependencies alphabetically after adding', async () => {
        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: true,
        });

        expect(result.success).toBe(true);

        const pkgWrite = writtenFiles.find(w => w.path === `${appDir}/package.json`);
        expect(pkgWrite).toBeDefined();
        const updatedPkg = JSON.parse(pkgWrite!.content);
        const depKeys = Object.keys(updatedPkg.dependencies);
        // @test/bundle and @test/provider should be in sorted order
        expect(depKeys).toEqual([...depKeys].sort());
    });

    it('should include the provider class in the generated manifest', async () => {
        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: true,
        });

        expect(result.success).toBe(true);
        // The manifest should contain the @RegisterClass class from the transitive dep
        expect(result.classes.length).toBeGreaterThanOrEqual(1);
        expect(result.classes.some(c => c.className === 'TestProvider')).toBe(true);
        expect(result.classes.some(c => c.packageName === '@test/provider')).toBe(true);

        // The manifest file should have been written with the import
        const manifestWrite = writtenFiles.find(w => w.path === outputPath);
        expect(manifestWrite).toBeDefined();
        expect(manifestWrite!.content).toContain("import {");
        expect(manifestWrite!.content).toContain("TestProvider");
        expect(manifestWrite!.content).toContain("@test/provider");
    });
});

// =============================================================================
// scanDist Opt-In Integration Tests
// =============================================================================
// These tests verify that dist/ scanning only happens when --scan-dist is
// explicitly enabled, and that src/ is always preferred over dist/.
// =============================================================================

describe('generateClassRegistrationsManifest - scanDist opt-in', () => {
    let virtualFiles: Record<string, string>;
    let writtenFiles: Array<{ path: string; content: string }>;
    const appDir = path.resolve('/test-scan-dist').replace(/\\/g, '/');
    const outputPath = `${appDir}/src/generated/manifest.ts`;

    function setupDistOnlyPackage(): void {
        virtualFiles = {
            // App package.json
            [`${appDir}/package.json`]: JSON.stringify({
                name: 'test-scan-dist-app',
                dependencies: { '@test/dist-only': '1.0.0' }
            }, null, 2),

            // Package with ONLY dist/ (no src/) — simulates npm-published package
            [`${appDir}/node_modules/@test/dist-only/package.json`]: JSON.stringify({
                name: '@test/dist-only',
                version: '1.0.0',
                types: './dist/index.d.ts',
                dependencies: {}
            }),

            // Compiled JS file in dist/ with __decorate pattern
            [`${appDir}/node_modules/@test/dist-only/dist/index.js`]: [
                'var __decorate = (this && this.__decorate) || function (d, t, k, desc) { return t; };',
                'import { RegisterClass } from "@memberjunction/global";',
                'let DistOnlyClass = class DistOnlyClass extends BaseEntity {};',
                'DistOnlyClass = __decorate([',
                "    RegisterClass(BaseEntity, 'Dist Only Items')",
                '], DistOnlyClass);',
                'export { DistOnlyClass };',
            ].join('\n'),

            // Type declarations needed for export verification
            [`${appDir}/node_modules/@test/dist-only/dist/index.d.ts`]:
                'export declare class DistOnlyClass extends BaseEntity {}\n',
        };
    }

    beforeEach(() => {
        vi.clearAllMocks();
        writtenFiles = [];
        setupDistOnlyPackage();

        // Normalize path separators so the forward-slash virtualFiles keys
        // resolve regardless of platform (Windows path.join produces backslashes).
        const norm = (p: string) => p.replace(/\\/g, '/');

        vi.mocked(fs.existsSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return true;
            return Object.keys(virtualFiles).some(f => f.startsWith(pathStr + '/'));
        });

        vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return virtualFiles[pathStr] as string & Buffer;
            const err = new Error(`ENOENT: no such file or directory, open '${pathStr}'`);
            (err as NodeJS.ErrnoException).code = 'ENOENT';
            throw err;
        });

        vi.mocked(fs.writeFileSync).mockImplementation((p: fs.PathLike, content: string | NodeJS.ArrayBufferView) => {
            writtenFiles.push({ path: norm(p.toString()), content: content.toString() });
        });

        vi.mocked(fs.mkdirSync).mockImplementation(() => undefined as unknown as string);
        vi.mocked(fs.realpathSync).mockImplementation((p: fs.PathLike) => norm(p.toString()) as string & Buffer);

        // glob: return matching files under the requested cwd based on pattern
        vi.mocked(glob).mockImplementation(async (_pattern: string | string[], opts?: Record<string, unknown>) => {
            const cwd = norm((opts?.cwd as string) || '');
            const patternStr = Array.isArray(_pattern) ? _pattern.join(',') : _pattern;
            const wantsTS = patternStr.includes('.ts');
            const wantsJS = patternStr.includes('js'); // matches .js, .mjs, .cjs, and {js,mjs,cjs}
            return Object.keys(virtualFiles).filter(f => {
                if (!f.startsWith(cwd + '/')) return false;
                if (wantsTS && f.endsWith('.ts') && !f.endsWith('.d.ts')) return true;
                if (wantsJS && (f.endsWith('.js') || f.endsWith('.mjs') || f.endsWith('.cjs')) && !f.endsWith('.d.ts')) return true;
                return false;
            });
        });
    });

    it('should NOT find classes from dist/ when scanDist is false (default)', async () => {
        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
        });
        expect(result.success).toBe(true);
        expect(result.classes.some(c => c.className === 'DistOnlyClass')).toBe(false);
    });

    it('should find classes from dist/ when scanDist is true', async () => {
        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
            scanDist: true,
        });
        expect(result.success).toBe(true);
        expect(result.classes.some(c => c.className === 'DistOnlyClass')).toBe(true);
        expect(result.classes.some(c => c.packageName === '@test/dist-only')).toBe(true);
    });

    it('should prefer src/ over dist/ even when scanDist is true', async () => {
        // Add src/ directory with a different class to the same package
        virtualFiles[`${appDir}/node_modules/@test/dist-only/src/index.ts`] = [
            "import { RegisterClass } from '@memberjunction/global';",
            "@RegisterClass(BaseEntity, 'Src Items')",
            "export class SrcOnlyClass extends BaseEntity {}"
        ].join('\n');
        // Update .d.ts to export the src class (as a real build would)
        virtualFiles[`${appDir}/node_modules/@test/dist-only/dist/index.d.ts`] =
            'export declare class SrcOnlyClass extends BaseEntity {}\n';

        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
            scanDist: true,
        });
        expect(result.success).toBe(true);
        // Should find the TS source class, not the dist class
        expect(result.classes.some(c => c.className === 'SrcOnlyClass')).toBe(true);
        expect(result.classes.some(c => c.className === 'DistOnlyClass')).toBe(false);
    });
});

// =============================================================================
// Lazy Config Generation Tests
// =============================================================================

describe('resolveSubpathExports', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('should return empty map for package with no exports field', () => {
        vi.mocked(fs.existsSync).mockReturnValue(true);
        vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
            name: '@test/no-exports',
            main: './dist/index.js'
        }) as string & Buffer);

        const result = ResolveSubpathExports('/test/pkg');
        expect(result.size).toBe(0);
    });

    it('should return empty map for package with only main entry', () => {
        vi.mocked(fs.existsSync).mockReturnValue(true);
        vi.mocked(fs.readFileSync).mockReturnValue(JSON.stringify({
            name: '@test/main-only',
            exports: {
                '.': { types: './dist/index.d.ts', default: './dist/index.js' }
            }
        }) as string & Buffer);

        const result = ResolveSubpathExports('/test/pkg');
        expect(result.size).toBe(0);
    });

    it('should collect class names from subpath .d.ts files', () => {
        const pkgJson = JSON.stringify({
            name: '@test/dashboards',
            exports: {
                '.': { types: './dist/public-api.d.ts', default: './dist/public-api.js' },
                './feature-a.module': { types: './dist/feature-a.module.d.ts', default: './dist/feature-a.module.js' }
            }
        });
        const featureDts = 'export declare class FeatureAComponent {}\nexport declare class FeatureBComponent {}\n';

        vi.mocked(fs.existsSync).mockReturnValue(true);
        vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = p.toString();
            if (pathStr.endsWith('package.json')) return pkgJson as string & Buffer;
            if (pathStr.endsWith('feature-a.module.d.ts')) return featureDts as string & Buffer;
            return '{}' as string & Buffer;
        });

        const result = ResolveSubpathExports('/test/pkg');
        expect(result.size).toBe(1);
        expect(result.has('./feature-a.module')).toBe(true);
        const names = result.get('./feature-a.module')!;
        expect(names.has('FeatureAComponent')).toBe(true);
        expect(names.has('FeatureBComponent')).toBe(true);
    });

    it('should follow import * as patterns in Angular module .d.ts files', () => {
        const pkgJson = JSON.stringify({
            name: '@test/dashboards',
            exports: {
                '.': { types: './dist/public-api.d.ts', default: './dist/public-api.js' },
                './ai.module': { types: './dist/ai.module.d.ts', default: './dist/ai.module.js' }
            }
        });
        // Angular module .d.ts uses import * as iN pattern
        const moduleDts = [
            'import * as i0 from "@angular/core";',
            'import * as i1 from "./components/model.component";',
            'import * as i2 from "./components/agent.component";',
            'export declare class AIDashboardsModule {}',
        ].join('\n');
        const modelDts = 'export declare class ModelComponent {}\n';
        const agentDts = 'export declare class AgentComponent {}\n';

        vi.mocked(fs.existsSync).mockReturnValue(true);
        vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = p.toString();
            if (pathStr.endsWith('package.json')) return pkgJson as string & Buffer;
            if (pathStr.endsWith('ai.module.d.ts')) return moduleDts as string & Buffer;
            if (pathStr.endsWith('model.component.d.ts')) return modelDts as string & Buffer;
            if (pathStr.endsWith('agent.component.d.ts')) return agentDts as string & Buffer;
            return '' as string & Buffer;
        });

        const result = ResolveSubpathExports('/test/pkg');
        expect(result.size).toBe(1);
        const names = result.get('./ai.module')!;
        expect(names.has('AIDashboardsModule')).toBe(true);
        expect(names.has('ModelComponent')).toBe(true);
        expect(names.has('AgentComponent')).toBe(true);
    });

    it('should skip subpaths without types field', () => {
        const pkgJson = JSON.stringify({
            name: '@test/pkg',
            exports: {
                '.': { types: './dist/index.d.ts', default: './dist/index.js' },
                './no-types': { default: './dist/no-types.js' }
            }
        });

        vi.mocked(fs.existsSync).mockReturnValue(true);
        vi.mocked(fs.readFileSync).mockReturnValue(pkgJson as string & Buffer);

        const result = ResolveSubpathExports('/test/pkg');
        expect(result.size).toBe(0);
    });

    it('should handle circular re-exports without infinite loop', () => {
        const pkgJson = JSON.stringify({
            name: '@test/circular',
            exports: {
                '.': { types: './dist/index.d.ts', default: './dist/index.js' },
                './a': { types: './dist/a.d.ts', default: './dist/a.js' }
            }
        });
        // a.d.ts re-exports from b.d.ts which re-exports from a.d.ts
        const aDts = 'export * from "./b";\nexport declare class ClassA {}\n';
        const bDts = 'export * from "./a";\nexport declare class ClassB {}\n';

        vi.mocked(fs.existsSync).mockReturnValue(true);
        vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = p.toString();
            if (pathStr.endsWith('package.json')) return pkgJson as string & Buffer;
            if (pathStr.endsWith('a.d.ts')) return aDts as string & Buffer;
            if (pathStr.endsWith('b.d.ts')) return bDts as string & Buffer;
            return '' as string & Buffer;
        });

        // Should not hang or throw
        const result = ResolveSubpathExports('/test/pkg');
        expect(result.size).toBe(1);
        const names = result.get('./a')!;
        expect(names.has('ClassA')).toBe(true);
        expect(names.has('ClassB')).toBe(true);
    });
});

describe('Lazy Config Generation - Integration', () => {
    let virtualFiles: Record<string, string>;
    let writtenFiles: Array<{ path: string; content: string }>;
    const appDir = path.resolve('/test-lazy').replace(/\\/g, '/');
    const outputPath = `${appDir}/src/generated/manifest.ts`;
    const lazyConfigPath = `${appDir}/src/generated/lazy-config.ts`;

    function setupLazyTestFiles(): void {
        virtualFiles = {
            // App package.json — depends on an excluded package with subpath exports
            [`${appDir}/package.json`]: JSON.stringify({
                name: 'test-lazy-app',
                dependencies: { '@test/dashboards': '1.0.0' }
            }, null, 2),

            // Excluded package with subpath exports
            [`${appDir}/node_modules/@test/dashboards/package.json`]: JSON.stringify({
                name: '@test/dashboards',
                version: '1.0.0',
                exports: {
                    '.': { types: './dist/public-api.d.ts', default: './dist/public-api.js' },
                    './ai.module': { types: './dist/ai.module.d.ts', default: './dist/ai.module.js' },
                    './actions.module': { types: './dist/actions.module.d.ts', default: './dist/actions.module.js' }
                },
                dependencies: {}
            }),

            // AI module .d.ts with Angular-style import pattern
            [`${appDir}/node_modules/@test/dashboards/dist/ai.module.d.ts`]: [
                'import * as i0 from "@angular/core";',
                'import * as i1 from "./ai/model.component";',
                'export declare class AIDashboardsModule {}',
            ].join('\n'),

            [`${appDir}/node_modules/@test/dashboards/dist/ai/model.component.d.ts`]:
                'export declare class ModelComponent extends BaseResourceComponent {}\n',

            // Actions module .d.ts
            [`${appDir}/node_modules/@test/dashboards/dist/actions.module.d.ts`]:
                'import * as i0 from "./actions/overview.component";\nexport declare class ActionsModule {}\n',

            [`${appDir}/node_modules/@test/dashboards/dist/actions/overview.component.d.ts`]:
                'export declare class OverviewComponent extends BaseResourceComponent {}\n',

            // Public API .d.ts
            [`${appDir}/node_modules/@test/dashboards/dist/public-api.d.ts`]:
                'export {};\n',

            // Source files with @RegisterClass
            [`${appDir}/node_modules/@test/dashboards/src/ai/model.component.ts`]: [
                "import { RegisterClass } from '@memberjunction/global';",
                "@RegisterClass(BaseResourceComponent, 'AIModels')",
                "export class ModelComponent extends BaseResourceComponent {}"
            ].join('\n'),

            [`${appDir}/node_modules/@test/dashboards/src/actions/overview.component.ts`]: [
                "import { RegisterClass } from '@memberjunction/global';",
                "@RegisterClass(BaseResourceComponent, 'ActionsOverview')",
                "export class OverviewComponent extends BaseResourceComponent {}"
            ].join('\n'),
        };
    }

    beforeEach(() => {
        vi.clearAllMocks();
        writtenFiles = [];
        setupLazyTestFiles();

        // Normalize backslashes so virtualFiles keys (forward-slash) resolve
        // when path.join produces Windows-style paths.
        const norm = (p: string) => p.replace(/\\/g, '/');

        vi.mocked(fs.existsSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return true;
            return Object.keys(virtualFiles).some(f => f.startsWith(pathStr + '/'));
        });

        vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return virtualFiles[pathStr] as string & Buffer;
            const err = new Error(`ENOENT: no such file or directory, open '${pathStr}'`);
            (err as NodeJS.ErrnoException).code = 'ENOENT';
            throw err;
        });

        vi.mocked(fs.writeFileSync).mockImplementation((p: fs.PathLike, content: string | NodeJS.ArrayBufferView) => {
            writtenFiles.push({ path: norm(p.toString()), content: content.toString() });
        });

        vi.mocked(fs.mkdirSync).mockImplementation(() => undefined as unknown as string);
        vi.mocked(fs.realpathSync).mockImplementation((p: fs.PathLike) => norm(p.toString()) as string & Buffer);

        vi.mocked(glob).mockImplementation(async (_pattern: string | string[], opts?: Record<string, unknown>) => {
            const cwd = norm((opts?.cwd as string) || '');
            return Object.keys(virtualFiles).filter(
                f => f.startsWith(cwd + '/') && f.endsWith('.ts') && !f.endsWith('.d.ts')
            );
        });

        // Mock glob.sync for the lazy config scanner (findSourceFilesSync/findDistFilesSync)
        const mockedGlob = vi.mocked(glob) as unknown as { sync: ReturnType<typeof vi.fn> };
        mockedGlob.sync.mockImplementation((_pattern: string, opts?: Record<string, unknown>) => {
            const syncCwd = norm((opts?.cwd as string) || '');
            return Object.keys(virtualFiles).filter(
                f => f.startsWith(syncCwd + '/') && f.endsWith('.ts') && !f.endsWith('.d.ts')
            );
        });
    });

    it('should generate lazy config with keys grouped by subpath', async () => {
        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
            excludePackages: ['@test/dashboards'],
            lazyConfigPath,
            lazyBaseClasses: ['BaseResourceComponent'],
        });

        expect(result.success).toBe(true);
        expect(result.LazyConfigChanged).toBe(true);

        const lazyWrite = writtenFiles.find(w => w.path === lazyConfigPath);
        expect(lazyWrite).toBeDefined();
        const content = lazyWrite!.content;

        // Should contain both compound keys (BaseClassName::Key format)
        expect(content).toContain("'BaseResourceComponent::AIModels'");
        expect(content).toContain("'BaseResourceComponent::ActionsOverview'");

        // Should have correct import paths
        expect(content).toContain("@test/dashboards/ai.module");
        expect(content).toContain("@test/dashboards/actions.module");

        // Should have LAZY_FEATURE_CONFIG export
        expect(content).toContain('export const LAZY_FEATURE_CONFIG');
        expect(content).toContain('export const LAZY_FEATURE_CONFIG_COUNT');

        // Each chunk must declare its own distinct chunkId — the registry dedupes loads by it,
        // so a shared/derived id would collapse every chunk into one.
        expect(content).toContain("chunkId: '@test/dashboards/ai.module'");
        expect(content).toContain("chunkId: '@test/dashboards/actions.module'");
        expect(content).not.toContain('featureLoader');
    });

    it('should not generate lazy config when lazyConfigPath is not set', async () => {
        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
            excludePackages: ['@test/dashboards'],
        });

        expect(result.success).toBe(true);
        expect(result.LazyConfigChanged).toBe(false);

        const lazyWrite = writtenFiles.find(w => w.path === lazyConfigPath);
        expect(lazyWrite).toBeUndefined();
    });

    it('should detect key collisions across subpaths', async () => {
        // Add a duplicate key in the actions module
        virtualFiles[`${appDir}/node_modules/@test/dashboards/src/actions/overview.component.ts`] = [
            "import { RegisterClass } from '@memberjunction/global';",
            "@RegisterClass(BaseResourceComponent, 'AIModels')", // Same key as AI module!
            "export class OverviewComponent extends BaseResourceComponent {}"
        ].join('\n');

        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
            excludePackages: ['@test/dashboards'],
            lazyConfigPath,
            lazyBaseClasses: ['BaseResourceComponent'],
        });

        // Should report an error for the collision
        expect(result.errors.some(e => e.includes('collision') || e.includes('AIModels'))).toBe(true);
    });

    it('should not include packages reachable only through root devDependencies (build tooling)', async () => {
        // Mirror the #3139 fallout: the app devDepends on a build tool whose RUNTIME deps
        // include a server-side package with subpath exports + keyed classes. That package
        // must never contribute browser lazy chunks.
        virtualFiles[`${appDir}/package.json`] = JSON.stringify({
            name: 'test-lazy-app',
            dependencies: { '@test/dashboards': '1.0.0' },
            devDependencies: { '@test/buildtool': '1.0.0' }
        }, null, 2);

        virtualFiles[`${appDir}/node_modules/@test/buildtool/package.json`] = JSON.stringify({
            name: '@test/buildtool',
            version: '1.0.0',
            dependencies: { '@test/serverlib': '1.0.0' }
        });

        virtualFiles[`${appDir}/node_modules/@test/serverlib/package.json`] = JSON.stringify({
            name: '@test/serverlib',
            version: '1.0.0',
            exports: {
                '.': { types: './dist/index.d.ts', default: './dist/index.js' },
                './plugins': { types: './dist/plugins.d.ts', default: './dist/plugins.js' }
            },
            dependencies: {}
        });
        virtualFiles[`${appDir}/node_modules/@test/serverlib/dist/index.d.ts`] = 'export {};\n';
        virtualFiles[`${appDir}/node_modules/@test/serverlib/dist/plugins.d.ts`] =
            'import * as i0 from "./plugins/server.plugin";\nexport declare class ServerPluginsModule {}\n';
        virtualFiles[`${appDir}/node_modules/@test/serverlib/dist/plugins/server.plugin.d.ts`] =
            'export declare class ServerPlugin extends BaseResourceComponent {}\n';
        virtualFiles[`${appDir}/node_modules/@test/serverlib/src/plugins/server.plugin.ts`] = [
            "import { RegisterClass } from '@memberjunction/global';",
            "@RegisterClass(BaseResourceComponent, 'ServerPlugin')",
            "export class ServerPlugin extends BaseResourceComponent {}"
        ].join('\n');

        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
            excludePackages: ['@test/'],
            lazyConfigPath,
            lazyBaseClasses: ['BaseResourceComponent'],
        });

        expect(result.success).toBe(true);
        const lazyWrite = writtenFiles.find(w => w.path === lazyConfigPath);
        expect(lazyWrite).toBeDefined();
        const content = lazyWrite!.content;

        // Runtime-dependency chunks are present...
        expect(content).toContain("'BaseResourceComponent::AIModels'");
        // ...but nothing reachable only via the devDependency made it in
        expect(content).not.toContain('@test/serverlib');
        expect(content).not.toContain('ServerPlugin');
    });

    it('should package-qualify loader variable names when two packages share a subpath name', async () => {
        // Two runtime dependencies both exposing './plugins' — subpath-derived loader names
        // would both be `loadPlugins` (TS2451 redeclaration in the generated file).
        function addPluginPackage(shortName: string, key: string): void {
            const pkgRoot = `${appDir}/node_modules/@test/${shortName}`;
            virtualFiles[`${pkgRoot}/package.json`] = JSON.stringify({
                name: `@test/${shortName}`,
                version: '1.0.0',
                exports: {
                    '.': { types: './dist/index.d.ts', default: './dist/index.js' },
                    './plugins': { types: './dist/plugins.d.ts', default: './dist/plugins.js' }
                },
                dependencies: {}
            });
            virtualFiles[`${pkgRoot}/dist/index.d.ts`] = 'export {};\n';
            virtualFiles[`${pkgRoot}/dist/plugins.d.ts`] =
                `import * as i0 from "./plugins/${shortName}.plugin";\nexport declare class ${key}Module {}\n`;
            virtualFiles[`${pkgRoot}/dist/plugins/${shortName}.plugin.d.ts`] =
                `export declare class ${key} extends BaseResourceComponent {}\n`;
            virtualFiles[`${pkgRoot}/src/plugins/${shortName}.plugin.ts`] = [
                "import { RegisterClass } from '@memberjunction/global';",
                `@RegisterClass(BaseResourceComponent, '${key}')`,
                `export class ${key} extends BaseResourceComponent {}`
            ].join('\n');
        }

        virtualFiles[`${appDir}/package.json`] = JSON.stringify({
            name: 'test-lazy-app',
            dependencies: { '@test/alpha': '1.0.0', '@test/beta': '1.0.0' }
        }, null, 2);
        addPluginPackage('alpha', 'AlphaPlugin');
        addPluginPackage('beta', 'BetaPlugin');

        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
            excludePackages: ['@test/'],
            lazyConfigPath,
            lazyBaseClasses: ['BaseResourceComponent'],
        });

        expect(result.success).toBe(true);
        const lazyWrite = writtenFiles.find(w => w.path === lazyConfigPath);
        expect(lazyWrite).toBeDefined();
        const content = lazyWrite!.content;

        // No bare collision-prone name — both members of the colliding group get qualified
        expect(content).not.toContain('const loadPlugins ');
        expect(content).toContain('const loadAlphaPlugins ');
        expect(content).toContain('const loadBetaPlugins ');

        // Every declared loader const is unique (the actual TS2451 guarantee)
        const declared = [...content.matchAll(/const (load\w+) =/g)].map(m => m[1]);
        expect(new Set(declared).size).toBe(declared.length);

        // Keys still map to their (renamed) loaders
        expect(content).toMatch(/'BaseResourceComponent::AlphaPlugin':\s*loadAlphaPlugins/);
        expect(content).toMatch(/'BaseResourceComponent::BetaPlugin':\s*loadBetaPlugins/);
    });

    it('should not collapse packages with non-class subpath exports (e.g. ./schemas) into whole-package lazy chunks', async () => {
        const entitiesDir = `${appDir}/node_modules/@test/entities`;
        virtualFiles[`${appDir}/package.json`] = JSON.stringify({
            name: 'test-lazy-app',
            dependencies: {
                '@test/dashboards': '1.0.0',
                '@test/entities': '1.0.0',
            }
        }, null, 2);

        virtualFiles[`${entitiesDir}/package.json`] = JSON.stringify({
            name: '@test/entities',
            version: '1.0.0',
            exports: {
                '.': { types: './dist/index.d.ts', default: './dist/index.js' },
                './schemas': { types: './dist/schemas.d.ts', default: './dist/schemas.js' }
            },
            dependencies: {}
        });
        virtualFiles[`${entitiesDir}/dist/index.d.ts`] = 'export declare class UserEntity {}\n';
        virtualFiles[`${entitiesDir}/dist/schemas.d.ts`] = 'export declare const UserSchema: object;\n';
        virtualFiles[`${entitiesDir}/src/index.ts`] = [
            "import { RegisterClass } from '@memberjunction/global';",
            "@RegisterClass(BaseEntity, 'Users')",
            "export class UserEntity extends BaseEntity {}",
            "@RegisterClass(BaseEntity, 'Users')",
            "export class UserEntityExtended extends UserEntity {}"
        ].join('\n');

        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
            excludePackages: ['@test/'],
            lazyConfigPath,
            lazyBaseClasses: ['BaseResourceComponent', 'BaseEntity'],
        });

        expect(result.success).toBe(true);
        const lazyWrite = writtenFiles.find(w => w.path === lazyConfigPath);
        expect(lazyWrite).toBeDefined();
        const content = lazyWrite!.content;

        // Genuine lazy subpaths remain, while non-class subpath packages do NOT fall into a `.` chunk
        expect(content).toContain("'BaseResourceComponent::AIModels'");
        expect(content).not.toContain('@test/entities');
        expect(content).not.toContain('BaseEntity::Users');
    });
});

// =============================================================================
// RegisterClassEx (options-bag decorator) — issue #3944
//
// These drive the REAL generator over a virtual filesystem rather than a local
// copy of its AST logic, because the bug being guarded against was in the
// scanner itself: it matched the decorator identifier literally, so every
// @RegisterClassEx class was silently absent from the manifest — and from the
// coverage audit built on the same scan.
// =============================================================================

describe('generateClassRegistrationsManifest - RegisterClassEx decorator', () => {
    let virtualFiles: Record<string, string>;
    const appDir = path.resolve('/test-register-ex').replace(/\\/g, '/');
    const outputPath = `${appDir}/src/generated/manifest.ts`;
    const pkgDir = `${appDir}/node_modules/@test/panels`;

    /** Package with a src/ tree — the TypeScript-source scan path. */
    function setupSourcePackage(panelSource: string, declaredClasses: string[]): void {
        virtualFiles = {
            [`${appDir}/package.json`]: JSON.stringify({
                name: 'test-register-ex-app',
                dependencies: { '@test/panels': '1.0.0' }
            }, null, 2),
            [`${pkgDir}/package.json`]: JSON.stringify({
                name: '@test/panels',
                version: '1.0.0',
                types: './dist/index.d.ts',
                dependencies: {}
            }),
            [`${pkgDir}/src/panels.ts`]: panelSource,
            [`${pkgDir}/dist/index.d.ts`]:
                declaredClasses.map(c => `export declare class ${c} extends BaseFormPanel {}`).join('\n') + '\n',
        };
    }

    const norm = (p: string) => p.replace(/\\/g, '/');

    function wireFsMocks(): void {
        vi.mocked(fs.existsSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return true;
            return Object.keys(virtualFiles).some(f => f.startsWith(pathStr + '/'));
        });

        vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return virtualFiles[pathStr] as string & Buffer;
            const err = new Error(`ENOENT: no such file or directory, open '${pathStr}'`);
            (err as NodeJS.ErrnoException).code = 'ENOENT';
            throw err;
        });

        vi.mocked(fs.writeFileSync).mockImplementation(() => undefined);
        vi.mocked(fs.mkdirSync).mockImplementation(() => undefined as unknown as string);
        vi.mocked(fs.realpathSync).mockImplementation((p: fs.PathLike) => norm(p.toString()) as string & Buffer);

        vi.mocked(glob).mockImplementation(async (_pattern: string | string[], opts?: Record<string, unknown>) => {
            const cwd = norm((opts?.cwd as string) || '');
            const patternStr = Array.isArray(_pattern) ? _pattern.join(',') : _pattern;
            const wantsTS = patternStr.includes('.ts');
            const wantsJS = patternStr.includes('js');
            return Object.keys(virtualFiles).filter(f => {
                if (!f.startsWith(cwd + '/')) return false;
                if (wantsTS && f.endsWith('.ts') && !f.endsWith('.d.ts')) return true;
                if (wantsJS && (f.endsWith('.js') || f.endsWith('.mjs') || f.endsWith('.cjs')) && !f.endsWith('.d.ts')) return true;
                return false;
            });
        });
    }

    beforeEach(() => {
        vi.clearAllMocks();
    });

    async function run(options: Record<string, unknown> = {}) {
        wireFsMocks();
        return GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
            ...options,
        });
    }

    it('should detect a TypeScript @RegisterClassEx class and read its key from the options bag', async () => {
        setupSourcePackage([
            "import { RegisterClassEx } from '@memberjunction/global';",
            "@RegisterClassEx(BaseFormPanel, {",
            "    key: 'content-sources:tag-pipeline',",
            "    skipNullKeyWarning: true,",
            "    metadata: { entity: 'MJ: Content Sources', slot: 'after-fields', sortKey: 100 },",
            "})",
            "export class TagPipelinePanel extends BaseFormPanel {}",
        ].join('\n'), ['TagPipelinePanel']);

        const result = await run();

        expect(result.success).toBe(true);
        const cls = result.classes.find(c => c.className === 'TagPipelinePanel');
        expect(cls).toBeDefined();
        expect(cls!.baseClassName).toBe('BaseFormPanel');
        expect(cls!.key).toBe('content-sources:tag-pipeline');
    });

    it('should detect a keyless @RegisterClassEx class (metadata-only options bag)', async () => {
        setupSourcePackage([
            "import { RegisterClassEx } from '@memberjunction/global';",
            "@RegisterClassEx(BaseFormPanel, { metadata: { entity: 'MJ: Users' } })",
            "export class UserRolePanel extends BaseFormPanel {}",
        ].join('\n'), ['UserRolePanel']);

        const result = await run();

        expect(result.success).toBe(true);
        const cls = result.classes.find(c => c.className === 'UserRolePanel');
        expect(cls).toBeDefined();
        expect(cls!.baseClassName).toBe('BaseFormPanel');
        expect(cls!.key).toBeUndefined();
    });

    it('should detect both decorator forms in the same file and emit both in the manifest', async () => {
        setupSourcePackage([
            "import { RegisterClass, RegisterClassEx } from '@memberjunction/global';",
            "@RegisterClass(BaseFormPanel, 'positional-panel')",
            "export class PositionalPanel extends BaseFormPanel {}",
            "@RegisterClassEx(BaseFormPanel, { key: 'options-bag-panel' })",
            "export class OptionsBagPanel extends BaseFormPanel {}",
        ].join('\n'), ['PositionalPanel', 'OptionsBagPanel']);

        const result = await run();

        expect(result.success).toBe(true);
        expect(result.classes.map(c => c.className).sort()).toEqual(['OptionsBagPanel', 'PositionalPanel']);
        expect(result.classes.find(c => c.className === 'PositionalPanel')!.key).toBe('positional-panel');
        expect(result.classes.find(c => c.className === 'OptionsBagPanel')!.key).toBe('options-bag-panel');
    });

    it('should ignore a decorator whose name merely starts with RegisterClass', async () => {
        setupSourcePackage([
            "@RegisterClassSomethingElse(BaseFormPanel, { key: 'not-a-registration' })",
            "export class NotRegisteredPanel extends BaseFormPanel {}",
        ].join('\n'), ['NotRegisteredPanel']);

        const result = await run();

        expect(result.success).toBe(true);
        expect(result.classes.some(c => c.className === 'NotRegisteredPanel')).toBe(false);
    });

    it('should leave the key undefined when the options bag key is not a string literal', async () => {
        setupSourcePackage([
            "import { RegisterClassEx } from '@memberjunction/global';",
            "const PANEL_KEY = 'computed-key';",
            "@RegisterClassEx(BaseFormPanel, { key: PANEL_KEY })",
            "export class ComputedKeyPanel extends BaseFormPanel {}",
        ].join('\n'), ['ComputedKeyPanel']);

        const result = await run();

        expect(result.success).toBe(true);
        const cls = result.classes.find(c => c.className === 'ComputedKeyPanel');
        expect(cls).toBeDefined();
        expect(cls!.key).toBeUndefined();
    });

    it('should detect @RegisterClassEx in compiled __decorate output when scanning dist/', async () => {
        virtualFiles = {
            [`${appDir}/package.json`]: JSON.stringify({
                name: 'test-register-ex-app',
                dependencies: { '@test/dist-panels': '1.0.0' }
            }, null, 2),
            [`${appDir}/node_modules/@test/dist-panels/package.json`]: JSON.stringify({
                name: '@test/dist-panels',
                version: '1.0.0',
                types: './dist/index.d.ts',
                dependencies: {}
            }),
            [`${appDir}/node_modules/@test/dist-panels/dist/index.js`]: [
                'var __decorate = (this && this.__decorate) || function (d, t, k, desc) { return t; };',
                'import { RegisterClass, RegisterClassEx } from "@memberjunction/global";',
                'let DistPositionalPanel = class DistPositionalPanel extends BaseFormPanel {};',
                'DistPositionalPanel = __decorate([',
                "    RegisterClass(BaseFormPanel, 'dist-positional')",
                '], DistPositionalPanel);',
                'export { DistPositionalPanel };',
                'let DistOptionsBagPanel = class DistOptionsBagPanel extends BaseFormPanel {};',
                'DistOptionsBagPanel = __decorate([',
                "    RegisterClassEx(BaseFormPanel, { key: 'dist-options-bag', metadata: { entity: 'MJ: AI Models' } })",
                '], DistOptionsBagPanel);',
                'export { DistOptionsBagPanel };',
            ].join('\n'),
            [`${appDir}/node_modules/@test/dist-panels/dist/index.d.ts`]: [
                'export declare class DistPositionalPanel extends BaseFormPanel {}',
                'export declare class DistOptionsBagPanel extends BaseFormPanel {}',
            ].join('\n') + '\n',
        };

        const result = await run({ scanDist: true });

        expect(result.success).toBe(true);
        expect(result.classes.map(c => c.className).sort()).toEqual(['DistOptionsBagPanel', 'DistPositionalPanel']);
        expect(result.classes.find(c => c.className === 'DistOptionsBagPanel')!.key).toBe('dist-options-bag');
        expect(result.classes.find(c => c.className === 'DistOptionsBagPanel')!.baseClassName).toBe('BaseFormPanel');
    });
});

// ---------------------------------------------------------------------------------------
// A package that DECLARES subpath exports but has not been built used to resolve to "no
// subpaths", which is indistinguishable from a package that genuinely has none — and sends it
// down the whole-package branch, collapsing its per-subpath lazy chunks into one eager import.
// The emitted config still compiles, so nothing downstream catches it. These pin the refusal.
// ---------------------------------------------------------------------------------------
describe('Manifest Generator - lazy subpath resolution refuses to guess', () => {
    const PKG_DIR = '/repo/packages/Angular/Explorer/dashboards';

    /** Route existsSync/readFileSync by path: package.json present, every .d.ts absent unless listed. */
    function mockPackage(
        packageJson: Record<string, unknown>,
        presentDtsFiles: string[] = [],
        dtsContents: Record<string, string> = {}
    ): void {
        const present = new Set(presentDtsFiles);
        vi.mocked(fs.existsSync).mockImplementation((p: fs.PathLike) => {
            const s = String(p);
            if (s.endsWith('package.json')) return true;
            return present.has(s);
        });
        vi.mocked(fs.readFileSync).mockImplementation(((p: fs.PathOrFileDescriptor) => {
            const s = String(p);
            if (s.endsWith('package.json')) return JSON.stringify(packageJson);
            return dtsContents[s] ?? 'export declare class Whatever {}';
        }) as unknown as typeof fs.readFileSync);
    }

    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('throws when subpath exports are declared but none of their .d.ts targets exist', () => {
        mockPackage({
            name: '@memberjunction/ng-dashboards',
            exports: {
                '.': { types: './dist/index.d.ts', default: './dist/index.js' },
                './core-dashboards.module': { types: './dist/core-dashboards.module.d.ts', default: './dist/core-dashboards.module.js' },
                './ai-dashboards.module': { types: './dist/ai-dashboards.module.d.ts', default: './dist/ai-dashboards.module.js' }
            }
        });

        expect(() => ResolveLazySubpathExports('@memberjunction/ng-dashboards', PKG_DIR)).toThrow(/has not been built/);
    });

    it('names the package and the directory it looked in, so the message is actionable', () => {
        mockPackage({
            exports: {
                '.': { types: './dist/index.d.ts' },
                './core-dashboards.module': { types: './dist/core-dashboards.module.d.ts' }
            }
        });

        expect(() => ResolveLazySubpathExports('@memberjunction/ng-dashboards', PKG_DIR))
            .toThrow(/@memberjunction\/ng-dashboards/);
        expect(() => ResolveLazySubpathExports('@memberjunction/ng-dashboards', PKG_DIR))
            .toThrow(new RegExp(PKG_DIR.replace(/\//g, '\\/')));
    });

    it('does NOT throw for a package that legitimately declares no subpath exports', () => {
        mockPackage({ name: '@memberjunction/ng-shared', exports: { '.': { types: './dist/index.d.ts' } } });

        expect(() => ResolveLazySubpathExports('@memberjunction/ng-shared', PKG_DIR)).not.toThrow();
        expect(ResolveLazySubpathExports('@memberjunction/ng-shared', PKG_DIR).size).toBe(0);
    });

    it('does NOT throw for a package with no exports field at all', () => {
        mockPackage({ name: '@memberjunction/legacy', main: './dist/index.js' });

        expect(() => ResolveLazySubpathExports('@memberjunction/legacy', PKG_DIR)).not.toThrow();
    });

    // Regression: the first cut of this guard asked "is there any key besides '.'", which is true
    // for every ng-packagr output — they all publish `"./package.json"`, an entry with no `types`
    // field that resolution skips by design. That flagged built Angular packages as unbuilt and
    // broke lazy-config generation outright. The guard must count only entries carrying `types`.
    it('does NOT throw for a built ng-packagr output whose only extra export is ./package.json', () => {
        mockPackage({
            name: '@memberjunction/ng-bootstrap',
            exports: {
                './package.json': { default: './package.json' },
                '.': { types: './types/memberjunction-ng-bootstrap.d.ts', default: './fesm2022/memberjunction-ng-bootstrap.mjs' }
            }
        });

        expect(() => ResolveLazySubpathExports('@memberjunction/ng-bootstrap', PKG_DIR)).not.toThrow();
    });

    it('does NOT throw when the only extra exports are untyped, however many there are', () => {
        mockPackage({
            name: '@memberjunction/whatever',
            exports: {
                '.': { types: './dist/index.d.ts' },
                './package.json': { default: './package.json' },
                './styles.css': { default: './dist/styles.css' }
            }
        });

        expect(() => ResolveLazySubpathExports('@memberjunction/whatever', PKG_DIR)).not.toThrow();
    });

    it('does NOT throw once the package is built — the subpaths resolve', () => {
        mockPackage(
            {
                name: '@memberjunction/ng-dashboards',
                exports: {
                    '.': { types: './dist/index.d.ts' },
                    './core-dashboards.module': { types: './dist/core-dashboards.module.d.ts' }
                }
            },
            [path.resolve(PKG_DIR, './dist/core-dashboards.module.d.ts')]
        );

        expect(() => ResolveLazySubpathExports('@memberjunction/ng-dashboards', PKG_DIR)).not.toThrow();
    });

    it('does NOT throw when a built subpath .d.ts exists on disk with 0 exported classes, while still throwing if a subpath .d.ts is missing on disk', () => {
        const builtSchemasDts = path.resolve(PKG_DIR, './dist/schemas.d.ts');
        mockPackage(
            {
                name: '@memberjunction/core-entities',
                exports: {
                    '.': { types: './dist/index.d.ts', default: './dist/index.js' },
                    './schemas': { types: './dist/schemas.d.ts', default: './dist/schemas.js' }
                }
            },
            [builtSchemasDts],
            { [builtSchemasDts]: 'export declare const UserSchema: Record<string, string>;' }
        );

        const resolved = ResolveLazySubpathExports('@memberjunction/core-entities', PKG_DIR);
        expect(resolved.size).toBe(0);

        mockPackage(
            {
                name: '@memberjunction/core-entities',
                exports: {
                    '.': { types: './dist/index.d.ts', default: './dist/index.js' },
                    './schemas': { types: './dist/schemas.d.ts', default: './dist/schemas.js' },
                    './unbuilt': { types: './dist/unbuilt.d.ts', default: './dist/unbuilt.js' }
                }
            },
            [builtSchemasDts],
            { [builtSchemasDts]: 'export declare const UserSchema: Record<string, string>;' }
        );

        expect(() => ResolveLazySubpathExports('@memberjunction/core-entities', PKG_DIR)).toThrow(/has not been built/);
    });
});

// ============================================================================
// Regression: a checkout that itself lives under a `src` folder
// ============================================================================
// `resolveTypesEntryPoint` turns `types: ./src/index.ts` into `dist/index.d.ts`.
// It used to replace the FIRST `/src/` of the absolute path, which on a checkout
// under e.g. `~/Documents/src/` rewrote a parent directory instead. The scanner then
// fell back to the raw `.ts` entry (no `declare`, re-exports not followed) and every
// class reached through `export * from` was dropped as "not in public exports" —
// so a manifest regenerated on that machine disagreed with CI.

describe('generateClassRegistrationsManifest - types entry when the checkout lives under a src folder', () => {
    let virtualFiles: Record<string, string>;
    let writtenFiles: Array<{ path: string; content: string }>;

    const appDir = path.resolve('/home/dev/src/repo/packages/test-app').replace(/\\/g, '/');
    const libDir = `${appDir}/node_modules/@test/lib`;
    const outputPath = `${appDir}/src/generated/manifest.ts`;
    const norm = (p: string) => p.replace(/\\/g, '/');

    beforeEach(() => {
        vi.clearAllMocks();
        writtenFiles = [];
        virtualFiles = {
            [`${appDir}/package.json`]: JSON.stringify({ name: 'test-app', version: '1.0.0', dependencies: { '@test/lib': '1.0.0' } }),
            [`${libDir}/package.json`]: JSON.stringify({ name: '@test/lib', version: '1.0.0', main: './dist/index.js', types: './src/index.ts', dependencies: {} }),
            // Source: one named export, one class only reachable through `export *`
            [`${libDir}/src/index.ts`]: "export { Helper } from './helper.js';\nexport * from './widgets/index.js';",
            [`${libDir}/src/helper.ts`]: 'export class Helper {}',
            [`${libDir}/src/widgets/index.ts`]: "export * from './widget.js';",
            [`${libDir}/src/widgets/widget.ts`]: [
                "import { RegisterClass } from '@memberjunction/global';",
                "@RegisterClass(BaseWidget, 'TestWidget')",
                'export class TestWidget extends BaseWidget {}',
            ].join('\n'),
            // Built declarations mirror the source layout
            [`${libDir}/dist/index.d.ts`]: "export { Helper } from './helper.js';\nexport * from './widgets/index.js';",
            [`${libDir}/dist/helper.d.ts`]: 'export declare class Helper {}',
            [`${libDir}/dist/widgets/index.d.ts`]: "export * from './widget.js';",
            [`${libDir}/dist/widgets/widget.d.ts`]: 'export declare class TestWidget extends BaseWidget {}',
        };

        vi.mocked(fs.existsSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return true;
            return Object.keys(virtualFiles).some(f => f.startsWith(pathStr + '/'));
        });
        vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return virtualFiles[pathStr] as string & Buffer;
            const err = new Error(`ENOENT: no such file or directory, open '${pathStr}'`);
            (err as NodeJS.ErrnoException).code = 'ENOENT';
            throw err;
        });
        vi.mocked(fs.writeFileSync).mockImplementation((p: fs.PathLike, content: string | NodeJS.ArrayBufferView) => {
            writtenFiles.push({ path: norm(p.toString()), content: content.toString() });
        });
        vi.mocked(fs.mkdirSync).mockImplementation(() => undefined as unknown as string);
        vi.mocked(fs.realpathSync).mockImplementation((p: fs.PathLike) => norm(p.toString()) as string & Buffer);
        vi.mocked(glob).mockImplementation(async (_pattern: string | string[], opts?: Record<string, unknown>) => {
            const cwd = norm((opts?.cwd as string) || '');
            return Object.keys(virtualFiles).filter(f => f.startsWith(cwd + '/') && f.endsWith('.ts') && !f.endsWith('.d.ts'));
        });
    });

    it('keeps a class that is only re-exported through export * (resolved via the package-relative dist/index.d.ts)', async () => {
        const result = await GenerateClassRegistrationsManifest({ outputPath, appDir, verbose: false, syncDependencies: false });

        expect(result.success).toBe(true);
        expect(result.classes.map(c => c.className)).toContain('TestWidget');
        const manifest = writtenFiles.find(w => w.path === outputPath);
        expect(manifest).toBeDefined();
        expect(manifest!.content).toContain('TestWidget');
    });
});

// A named re-export (`export { MANIFEST } from './edge/index.js'`) makes only the names it lists public.
// The scanner used to follow the target file and collect every class it exports, so a registered class the
// package deliberately keeps private (imported only for its @RegisterClass side effect) was written into the
// manifest as `import { PrivateEdge } from '@test/lib'`, which the host then failed to compile (TS2305).

describe('generateClassRegistrationsManifest - named re-exports expose only the names they list', () => {
    let virtualFiles: Record<string, string>;
    let writtenFiles: Array<{ path: string; content: string }>;

    const appDir = path.resolve('/home/dev/repo/packages/test-app').replace(/\\/g, '/');
    const libDir = `${appDir}/node_modules/@test/lib`;
    const outputPath = `${appDir}/src/generated/manifest.ts`;
    const norm = (p: string) => p.replace(/\\/g, '/');

    beforeEach(() => {
        vi.clearAllMocks();
        writtenFiles = [];
        virtualFiles = {
            [`${appDir}/package.json`]: JSON.stringify({ name: 'test-app', version: '1.0.0', dependencies: { '@test/lib': '1.0.0' } }),
            [`${libDir}/package.json`]: JSON.stringify({ name: '@test/lib', version: '1.0.0', main: './dist/index.js', types: './dist/index.d.ts', dependencies: {} }),
            [`${libDir}/src/index.ts`]: [
                "import { PrivateEdge } from './edge/index.js';",
                "export { MANIFEST } from './edge/index.js';",
                "export * from './public.js';",
                'void PrivateEdge;',
            ].join('\n'),
            [`${libDir}/src/public.ts`]: [
                "import { RegisterClass } from '@memberjunction/global';",
                "@RegisterClass(BaseThing, 'PublicThing')",
                'export class PublicThing extends BaseThing {}',
            ].join('\n'),
            [`${libDir}/src/edge/index.ts`]: [
                "import { RegisterClass } from '@memberjunction/global';",
                'export const MANIFEST = [];',
                "@RegisterClass(BaseEdge, 'PrivateEdge')",
                'export class PrivateEdge extends BaseEdge {}',
            ].join('\n'),
            [`${libDir}/dist/index.d.ts`]: "export { MANIFEST } from './edge/index.js';\nexport * from './public.js';",
            [`${libDir}/dist/public.d.ts`]: 'export declare class PublicThing extends BaseThing {}',
            [`${libDir}/dist/edge/index.d.ts`]: 'export declare const MANIFEST: never[];\nexport declare class PrivateEdge extends BaseEdge {}',
        };

        vi.mocked(fs.existsSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return true;
            return Object.keys(virtualFiles).some(f => f.startsWith(pathStr + '/'));
        });
        vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return virtualFiles[pathStr] as string & Buffer;
            const err = new Error(`ENOENT: no such file or directory, open '${pathStr}'`);
            (err as NodeJS.ErrnoException).code = 'ENOENT';
            throw err;
        });
        vi.mocked(fs.writeFileSync).mockImplementation((p: fs.PathLike, content: string | NodeJS.ArrayBufferView) => {
            writtenFiles.push({ path: norm(p.toString()), content: content.toString() });
        });
        vi.mocked(fs.mkdirSync).mockImplementation(() => undefined as unknown as string);
        vi.mocked(fs.realpathSync).mockImplementation((p: fs.PathLike) => norm(p.toString()) as string & Buffer);
        vi.mocked(glob).mockImplementation(async (_pattern: string | string[], opts?: Record<string, unknown>) => {
            const cwd = norm((opts?.cwd as string) || '');
            return Object.keys(virtualFiles).filter(f => f.startsWith(cwd + '/') && f.endsWith('.ts') && !f.endsWith('.d.ts'));
        });
    });

    it('keeps a class exported through export * and drops one the package only names in a sibling named re-export', async () => {
        const result = await GenerateClassRegistrationsManifest({ outputPath, appDir, verbose: false, syncDependencies: false });

        expect(result.success).toBe(true);
        const names = result.classes.map(c => c.className);
        expect(names).toContain('PublicThing');
        expect(names).not.toContain('PrivateEdge');
        const manifest = writtenFiles.find(w => w.path === outputPath);
        expect(manifest).toBeDefined();
        expect(manifest!.content).not.toContain('PrivateEdge');
    });
});

// ============================================================================
// Test / Spec / Mock File Exclusion
// ============================================================================

describe('IsTestOrMockFilePath and test/spec/mock file exclusion', () => {
    it('correctly identifies __tests__, __mocks__, .test.*, and .spec.* paths across TS/JS/Windows formats', () => {
        expect(IsTestOrMockFilePath('/pkg/src/__tests__/foo.ts')).toBe(true);
        expect(IsTestOrMockFilePath('/pkg/src/__mocks__/bar.ts')).toBe(true);
        expect(IsTestOrMockFilePath('/pkg/src/foo.test.ts')).toBe(true);
        expect(IsTestOrMockFilePath('/pkg/src/foo.spec.ts')).toBe(true);
        expect(IsTestOrMockFilePath('/pkg/dist/foo.test.js')).toBe(true);
        expect(IsTestOrMockFilePath('/pkg/dist/foo.spec.mjs')).toBe(true);
        expect(IsTestOrMockFilePath('/pkg/dist/__tests__/foo.cjs')).toBe(true);
        expect(IsTestOrMockFilePath('C:\\pkg\\src\\__mocks__\\mockEntity.ts')).toBe(true);
        expect(IsTestOrMockFilePath('C:\\pkg\\dist\\entity.test.js')).toBe(true);

        expect(IsTestOrMockFilePath('/pkg/src/Entity.ts')).toBe(false);
        expect(IsTestOrMockFilePath('/pkg/src/testing-helpers.ts')).toBe(false);
        expect(IsTestOrMockFilePath('/pkg/dist/index.js')).toBe(false);
    });

    it('excludes @RegisterClass classes inside __tests__, __mocks__, .test.*, and .spec.* files in both src/ and dist/', async () => {
        const appDir = path.resolve('/test-exclude-tests-app').replace(/\\/g, '/');
        const srcLibDir = `${appDir}/node_modules/@test/src-lib`;
        const distLibDir = `${appDir}/node_modules/@test/dist-lib`;
        const outputPath = `${appDir}/src/generated/manifest.ts`;
        const norm = (p: string) => p.replace(/\\/g, '/');

        const virtualFiles: Record<string, string> = {
            [`${appDir}/package.json`]: JSON.stringify({
                name: 'test-exclude-tests-app',
                version: '1.0.0',
                dependencies: {
                    '@test/src-lib': '1.0.0',
                    '@test/dist-lib': '1.0.0',
                },
            }),
            // Package 1: scanned via src/
            [`${srcLibDir}/package.json`]: JSON.stringify({
                name: '@test/src-lib',
                version: '1.0.0',
                dependencies: {},
            }),
            [`${srcLibDir}/src/RealEntity.ts`]: [
                "import { RegisterClass } from '@memberjunction/global';",
                "@RegisterClass(BaseEntity, 'RealEntity')",
                'export class RealEntity extends BaseEntity {}',
            ].join('\n'),
            [`${srcLibDir}/src/__tests__/TestOnlyEntity.ts`]: [
                "import { RegisterClass } from '@memberjunction/global';",
                "@RegisterClass(BaseEntity, 'TestOnlyEntity')",
                'export class TestOnlyEntity extends BaseEntity {}',
            ].join('\n'),
            [`${srcLibDir}/src/__mocks__/MockOnlyEntity.ts`]: [
                "import { RegisterClass } from '@memberjunction/global';",
                "@RegisterClass(BaseEntity, 'MockOnlyEntity')",
                'export class MockOnlyEntity extends BaseEntity {}',
            ].join('\n'),
            [`${srcLibDir}/src/Inline.test.ts`]: [
                "import { RegisterClass } from '@memberjunction/global';",
                "@RegisterClass(BaseEntity, 'InlineTestEntity')",
                'export class InlineTestEntity extends BaseEntity {}',
            ].join('\n'),
            [`${srcLibDir}/src/Inline.spec.ts`]: [
                "import { RegisterClass } from '@memberjunction/global';",
                "@RegisterClass(BaseEntity, 'InlineSpecEntity')",
                'export class InlineSpecEntity extends BaseEntity {}',
            ].join('\n'),

            // Package 2: dist-only package scanned when scanDist: true
            [`${distLibDir}/package.json`]: JSON.stringify({
                name: '@test/dist-lib',
                version: '1.0.0',
                main: './dist/index.js',
                dependencies: {},
            }),
            [`${distLibDir}/dist/RealDistEntity.js`]: [
                'let RealDistEntity = class RealDistEntity extends BaseEntity {};',
                "RealDistEntity = __decorate([RegisterClass(BaseEntity, 'RealDistEntity')], RealDistEntity);",
                'export { RealDistEntity };',
            ].join('\n'),
            [`${distLibDir}/dist/__tests__/DistTestEntity.js`]: [
                'let DistTestEntity = class DistTestEntity extends BaseEntity {};',
                "DistTestEntity = __decorate([RegisterClass(BaseEntity, 'DistTestEntity')], DistTestEntity);",
                'export { DistTestEntity };',
            ].join('\n'),
            [`${distLibDir}/dist/__mocks__/DistMockEntity.js`]: [
                'let DistMockEntity = class DistMockEntity extends BaseEntity {};',
                "DistMockEntity = __decorate([RegisterClass(BaseEntity, 'DistMockEntity')], DistMockEntity);",
                'export { DistMockEntity };',
            ].join('\n'),
            [`${distLibDir}/dist/DistInline.test.js`]: [
                'let DistInlineTestEntity = class DistInlineTestEntity extends BaseEntity {};',
                "DistInlineTestEntity = __decorate([RegisterClass(BaseEntity, 'DistInlineTestEntity')], DistInlineTestEntity);",
                'export { DistInlineTestEntity };',
            ].join('\n'),
            [`${distLibDir}/dist/DistInline.spec.js`]: [
                'let DistInlineSpecEntity = class DistInlineSpecEntity extends BaseEntity {};',
                "DistInlineSpecEntity = __decorate([RegisterClass(BaseEntity, 'DistInlineSpecEntity')], DistInlineSpecEntity);",
                'export { DistInlineSpecEntity };',
            ].join('\n'),
        };

        const writtenFiles: Array<{ path: string; content: string }> = [];

        vi.mocked(fs.existsSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return true;
            return Object.keys(virtualFiles).some(f => f.startsWith(pathStr + '/'));
        });
        vi.mocked(fs.readFileSync).mockImplementation((p: fs.PathLike) => {
            const pathStr = norm(p.toString());
            if (pathStr in virtualFiles) return virtualFiles[pathStr] as string & Buffer;
            const err = new Error(`ENOENT: no such file or directory, open '${pathStr}'`);
            (err as NodeJS.ErrnoException).code = 'ENOENT';
            throw err;
        });
        vi.mocked(fs.writeFileSync).mockImplementation((p: fs.PathLike, content: string | NodeJS.ArrayBufferView) => {
            writtenFiles.push({ path: norm(p.toString()), content: content.toString() });
        });
        vi.mocked(fs.mkdirSync).mockImplementation(() => undefined as unknown as string);
        vi.mocked(fs.realpathSync).mockImplementation((p: fs.PathLike) => norm(p.toString()) as string & Buffer);
        // Deliberately return ALL matching virtual files without applying glob's `ignore` option,
        // proving that both the glob ignore list and the post-glob IsTestOrMockFilePath guard work.
        vi.mocked(glob).mockImplementation(async (_pattern: string | string[], opts?: Record<string, unknown>) => {
            const cwd = norm((opts?.cwd as string) || '');
            return Object.keys(virtualFiles).filter(
                f => f.startsWith(cwd + '/') && (f.endsWith('.ts') || f.endsWith('.js')) && !f.endsWith('.d.ts')
            );
        });

        const result = await GenerateClassRegistrationsManifest({
            outputPath,
            appDir,
            verbose: false,
            syncDependencies: false,
            scanDist: true,
        });

        expect(result.success).toBe(true);
        const classNames = result.classes.map(c => c.className);
        expect(classNames).toContain('RealEntity');
        expect(classNames).toContain('RealDistEntity');
        expect(classNames).not.toContain('TestOnlyEntity');
        expect(classNames).not.toContain('MockOnlyEntity');
        expect(classNames).not.toContain('InlineTestEntity');
        expect(classNames).not.toContain('InlineSpecEntity');
        expect(classNames).not.toContain('DistTestEntity');
        expect(classNames).not.toContain('DistMockEntity');
        expect(classNames).not.toContain('DistInlineTestEntity');
        expect(classNames).not.toContain('DistInlineSpecEntity');
    });
});

