import { afterEach, describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
    DEFAULT_PATH_ALLOWLIST,
    ISOMORPHIC_ROOT_NAMES,
    collectWorkspacePackages,
    discoverBrowserReachablePackages,
    extractRuntimeImportSpecifiers,
    isNodeBuiltin,
    scanIsomorphicNodeImports,
    scanRuntimeSourceFile,
} from '../check-isomorphic-node-imports.mjs';
import { DENY, SERVER_ONLY_PACKAGES } from '../check-browser-manifest-leakage.mjs';

const SCRIPT = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'check-isomorphic-node-imports.mjs');
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

const tempDirs = [];

function createWorkspaceFixture(files) {
    const root = mkdtempSync(join(tmpdir(), 'iso-node-guard-'));
    tempDirs.push(root);
    for (const [relPath, content] of Object.entries(files)) {
        const absPath = join(root, relPath);
        mkdirSync(dirname(absPath), { recursive: true });
        writeFileSync(
            absPath,
            typeof content === 'string' ? content : JSON.stringify(content, null, 2),
            'utf8'
        );
    }
    return root;
}

afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop();
        rmSync(dir, { recursive: true, force: true });
    }
});

// ---------------------------------------------------------------------------
// Unit tests for Node built-in recognition and AST extraction
// ---------------------------------------------------------------------------

describe('isNodeBuiltin', () => {
    it('matches bare, node:-prefixed, and subpath Node built-ins', () => {
        for (const spec of [
            'node:fs',
            'fs',
            'crypto',
            'node:crypto',
            'fs/promises',
            'node:fs/promises',
            'node:stream/web',
            'stream/web',
            'timers/promises',
            'node:timers/promises',
            'path/posix',
            'node:test',
            'node:sqlite',
        ]) {
            expect(isNodeBuiltin(spec), spec).toBe(true);
        }
    });

    it('rejects third-party packages, relative paths, and non-node URLs', () => {
        for (const spec of [
            'rxjs',
            'rxjs/operators',
            '@memberjunction/core',
            '@memberjunction/ng-file-storage',
            './fs',
            '../crypto',
            '/abs/path',
            'https://example.com/fs.js',
            'file:///tmp/x.js',
            '#internal',
        ]) {
            expect(isNodeBuiltin(spec), spec).toBe(false);
        }
    });
});

describe('extractRuntimeImportSpecifiers', () => {
    it('extracts static, side-effect, re-export, dynamic import, and require calls', () => {
        const src = [
            `import fs from 'node:fs';`,
            `import 'node:crypto';`,
            `export { randomBytes } from 'node:crypto';`,
            `const p = 'node:path';`,
            `const mod1 = () => import(p);`,
            `const mod2 = () => import('fs/promises' as string);`,
            `const c = require('crypto');`,
        ].join('\n');

        expect(extractRuntimeImportSpecifiers(src)).toEqual([
            { spec: 'node:fs', line: 1, kind: 'import' },
            { spec: 'node:crypto', line: 2, kind: 'import' },
            { spec: 'node:crypto', line: 3, kind: 'export' },
            { spec: 'node:path', line: 5, kind: 'dynamic-import' },
            { spec: 'fs/promises', line: 6, kind: 'dynamic-import' },
            { spec: 'crypto', line: 7, kind: 'require' },
        ]);
    });

    it('skips pure type-only imports, exports, and typeof import()', () => {
        const src = [
            `import type { Stats } from 'node:fs';`,
            `import type DefaultFs from 'node:fs';`,
            `import type * as FsNs from 'fs';`,
            `import { type PathLike, type MakeDirectoryOptions } from 'fs';`,
            `export type { Stats } from 'node:fs';`,
            `export { type PathLike } from 'fs';`,
            `export type * from 'node:path';`,
            `import type fsEq = require('node:fs');`,
            `type T = typeof import('node:crypto');`,
        ].join('\n');

        expect(extractRuntimeImportSpecifiers(src)).toEqual([]);
    });

    it('flags mixed type+value imports and default+type imports', () => {
        const src = [
            `import { type PathLike, readFileSync } from 'fs';`,
            `import DefaultFs, { type PathLike as P } from 'node:fs';`,
            `export { type PathLike, join } from 'node:path';`,
        ].join('\n');

        expect(extractRuntimeImportSpecifiers(src).map((x) => [x.kind, x.spec])).toEqual([
            ['import', 'fs'],
            ['import', 'node:fs'],
            ['export', 'node:path'],
        ]);
    });
});

// ---------------------------------------------------------------------------
// Synthetic workspace integration tests — Guard 1 & Guard 2 & discovery
// ---------------------------------------------------------------------------

describe('scanIsomorphicNodeImports — Guard 1 (Node built-ins)', () => {
    it('fails on static, bare, and subpath Node built-ins in isomorphic/browser source', () => {
        const root = createWorkspaceFixture({
            'packages/MJCore/package.json': { name: '@memberjunction/core', dependencies: {} },
            'packages/MJCore/src/a.ts': `import fs from 'node:fs';\nexport const x = fs;\n`,
            'packages/MJCore/src/b.ts': `import crypto from 'crypto';\nexport const y = crypto;\n`,
            'packages/MJCore/src/c.mts': `import { readFile } from 'fs/promises';\nexport const z = readFile;\n`,
            'packages/MJCore/src/d.mjs': `import { ReadableStream } from 'node:stream/web';\nexport const s = ReadableStream;\n`,
            'packages/MJCore/src/e.js': `import { setTimeout } from 'timers/promises';\nexport const t = setTimeout;\n`,
        });

        const res = scanIsomorphicNodeImports(root);
        expect(res.nodeBuiltinViolations.map((v) => v.spec).sort()).toEqual([
            'crypto',
            'fs/promises',
            'node:fs',
            'node:stream/web',
            'timers/promises',
        ]);
        expect(res.violations).toHaveLength(5);
    });

    it('fails on dynamic import(), require(), and re-exports of Node built-ins', () => {
        const root = createWorkspaceFixture({
            'packages/Angular/Shared/package.json': { name: '@memberjunction/ng-shared', dependencies: {} },
            'packages/Angular/Shared/src/dyn.ts': `export async function load() { return import('node:path'); }\n`,
            'packages/Angular/Shared/src/req.ts': `const c = require('crypto');\nexport default c;\n`,
            'packages/Angular/Shared/src/reexp.ts': `export { randomBytes } from 'node:crypto';\n`,
        });

        const res = scanIsomorphicNodeImports(root);
        expect(res.nodeBuiltinViolations.map((v) => `${v.kind}:${v.spec}`).sort()).toEqual([
            'dynamic-import:node:path',
            'export:node:crypto',
            'require:crypto',
        ]);
    });

    it('passes on pure type-only Node imports and test files', () => {
        const root = createWorkspaceFixture({
            'packages/MJCore/package.json': { name: '@memberjunction/core', dependencies: {} },
            'packages/MJCore/src/types-only.ts': [
                `import type { Stats } from 'node:fs';`,
                `import { type PathLike } from 'fs';`,
                `export type { Stats, PathLike };`,
            ].join('\n'),
            'packages/MJCore/src/__tests__/foo.test.ts': `import { createHash } from 'node:crypto';\nexport const h = createHash;\n`,
            'packages/MJCore/src/bar.spec.ts': `import { readFileSync } from 'node:fs';\nexport const r = readFileSync;\n`,
            'packages/MJCore/src/vitest.config.ts': `import { resolve } from 'node:path';\nexport default resolve;\n`,
            'packages/MJCore/src/test-setup.ts': `import { createRequire } from 'node:module';\nexport const req = createRequire;\n`,
            'packages/MJCore/dist/index.js': `import fs from 'node:fs';\nexport const d = fs;\n`,
        });

        const res = scanIsomorphicNodeImports(root);
        expect(res.violations).toEqual([]);
        expect(res.scannedFilesCount).toBe(1);
    });

    it('enforces exact file + exact specifier allowlist entries narrowly', () => {
        const root = createWorkspaceFixture({
            'packages/UI/primitives-core/package.json': { name: '@memberjunction/ui-primitives-core' },
            'packages/Angular/Comp/package.json': {
                name: '@memberjunction/ng-comp',
                dependencies: { '@memberjunction/ui-primitives-core': '1.0.0' },
            },
            'packages/UI/primitives-core/src/catalog/cli.ts': [
                `import { readFileSync } from 'node:fs';`,
                `import { execSync } from 'node:child_process';`, // NOT allowlisted!
                `export { readFileSync, execSync };`,
            ].join('\n'),
            'packages/UI/primitives-core/src/core/runtime.ts': [
                `import { readFileSync } from 'node:fs';`, // sibling file NOT allowlisted!
                `export { readFileSync };`,
            ].join('\n'),
        });

        const res = scanIsomorphicNodeImports(root);
        expect(res.nodeBuiltinViolations.map((v) => `${v.file}:${v.spec}`).sort()).toEqual([
            'packages/UI/primitives-core/src/catalog/cli.ts:node:child_process',
            'packages/UI/primitives-core/src/core/runtime.ts:node:fs',
        ]);
    });
});

describe('scanIsomorphicNodeImports — Guard 2 (Server-only @memberjunction/* packages)', () => {
    it('shares the exact canonical SERVER_ONLY_PACKAGES denylist from check-browser-manifest-leakage', () => {
        expect(SERVER_ONLY_PACKAGES).toBe(DENY);
    });

    it('fails when a browser-reachable package declares a server-only package in dependencies or peerDependencies', () => {
        const root = createWorkspaceFixture({
            'packages/MJExplorer/package.json': {
                name: 'mj_explorer',
                dependencies: { '@memberjunction/ng-leaky': '1.0.0' },
            },
            'packages/Angular/Leaky/package.json': {
                name: '@memberjunction/ng-leaky',
                dependencies: { '@memberjunction/server': '1.0.0' },
                peerDependencies: { '@memberjunction/ai-agents': '1.0.0' },
                devDependencies: { '@memberjunction/storage': '1.0.0' }, // devDeps ignored
            },
            'packages/Angular/Leaky/src/index.ts': `export const ok = true;\n`,
        });

        const res = scanIsomorphicNodeImports(root);
        expect(res.serverPkgViolations.map((v) => `${v.field}:${v.targetPkg}`).sort()).toEqual([
            'dependencies:@memberjunction/server',
            'peerDependencies:@memberjunction/ai-agents',
        ]);
    });

    it('fails when a runtime source file imports a server-only package directly', () => {
        const root = createWorkspaceFixture({
            'packages/MJGlobal/package.json': { name: '@memberjunction/global', dependencies: {} },
            'packages/MJGlobal/src/bad.ts': `import { RunAgent } from '@memberjunction/ai-agents';\nexport const r = RunAgent;\n`,
            'packages/MJGlobal/src/bad-dyn.ts': `export const load = () => import('@memberjunction/server');\n`,
            'packages/MJGlobal/src/ok-type.ts': `import type { AgentRunner } from '@memberjunction/ai-agents';\nexport type { AgentRunner };\n`,
        });

        const res = scanIsomorphicNodeImports(root);
        expect(res.serverPkgViolations.map((v) => `${v.kind}:${v.targetPkg}`).sort()).toEqual([
            'dynamic-import:@memberjunction/server',
            'import:@memberjunction/ai-agents',
        ]);
    });
});

describe('scanIsomorphicNodeImports — Transitive discovery & isolation', () => {
    it('catches transitive leaks MJExplorer -> pkgA -> pkgB (via dependencies and peerDependencies)', () => {
        const root = createWorkspaceFixture({
            'packages/MJExplorer/package.json': {
                name: 'mj_explorer',
                dependencies: { '@acme/pkg-a': '1.0.0' },
            },
            'packages/pkgA/package.json': {
                name: '@acme/pkg-a',
                peerDependencies: { '@acme/pkg-b': '1.0.0' },
            },
            'packages/pkgB/package.json': {
                name: '@acme/pkg-b',
                dependencies: {},
            },
            'packages/pkgB/src/crypto-helper.ts': `import { createHash } from 'node:crypto';\nexport const h = createHash;\n`,
            // Unreachable server package should NOT be scanned:
            'packages/ServerTool/package.json': {
                name: '@acme/server-tool',
                dependencies: { '@memberjunction/server': '1.0.0' },
            },
            'packages/ServerTool/src/index.ts': `import fs from 'node:fs';\nexport default fs;\n`,
        });

        const res = scanIsomorphicNodeImports(root);
        expect(res.reachablePackages).toEqual(['@acme/pkg-a', '@acme/pkg-b', 'mj_explorer']);
        expect(res.violations).toHaveLength(1);
        expect(res.violations[0]).toMatchObject({
            guard: 'node-builtin',
            pkg: '@acme/pkg-b',
            spec: 'node:crypto',
            chain: ['mj_explorer', '@acme/pkg-a', '@acme/pkg-b'],
        });
    });

    it('passes cleanly for an isomorphic package importing @memberjunction/core and rxjs', () => {
        const root = createWorkspaceFixture({
            'packages/MJGlobal/package.json': { name: '@memberjunction/global', dependencies: { rxjs: '^7.8.2' } },
            'packages/MJGlobal/src/index.ts': `import { Subject } from 'rxjs';\nexport const s$ = new Subject();\n`,
            'packages/MJCore/package.json': {
                name: '@memberjunction/core',
                dependencies: { '@memberjunction/global': '1.0.0', rxjs: '^7.8.2' },
            },
            'packages/MJCore/src/index.ts': `import { s$ } from '@memberjunction/global';\nimport { map } from 'rxjs/operators';\nexport { s$, map };\n`,
        });

        const res = scanIsomorphicNodeImports(root);
        expect(res.violations).toEqual([]);
        expect(res.reachablePackages).toEqual(['@memberjunction/core', '@memberjunction/global']);
    });
});

describe('CLI', () => {
    it('exits 0 on a clean workspace, 1 on a violation, 2 on missing root, and supports --json', () => {
        const clean = createWorkspaceFixture({
            'packages/MJCore/package.json': { name: '@memberjunction/core' },
            'packages/MJCore/src/index.ts': `export const ok = 42;\n`,
        });
        const dirty = createWorkspaceFixture({
            'packages/MJCore/package.json': { name: '@memberjunction/core' },
            'packages/MJCore/src/index.ts': `import { readFileSync } from 'node:fs';\nexport const r = readFileSync;\n`,
        });

        const cleanRun = spawnSync(process.execPath, [SCRIPT, '--root', clean, '--json'], { encoding: 'utf8' });
        expect(cleanRun.status).toBe(0);
        const cleanJson = JSON.parse(cleanRun.stdout);
        expect(cleanJson.violations).toEqual([]);
        expect(cleanJson.scannedFilesCount).toBe(1);

        const dirtyRun = spawnSync(process.execPath, [SCRIPT, '--root', dirty, '--json'], { encoding: 'utf8' });
        expect(dirtyRun.status).toBe(1);
        expect(dirtyRun.stderr).toContain("Node built-in 'node:fs'");
        const dirtyJson = JSON.parse(dirtyRun.stdout);
        expect(dirtyJson.violations).toHaveLength(1);

        const missingRun = spawnSync(process.execPath, [SCRIPT, '--root', join(clean, 'nonexistent')], {
            encoding: 'utf8',
        });
        expect(missingRun.status).toBe(2);
    });
});

// ---------------------------------------------------------------------------
// Live repository invariants
// ---------------------------------------------------------------------------

describe('live repository', () => {
    it('passes on the real repository (exit 0)', () => {
        const run = spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8' });
        expect(run.stderr).toBe('');
        expect(run.status).toBe(0);
    });

    it('discovers MJExplorer, both Angular bootstraps, and every explicit isomorphic root', () => {
        const workspace = collectWorkspacePackages(REPO_ROOT);
        const reachable = discoverBrowserReachablePackages(workspace);

        for (const rootName of [
            'mj_explorer',
            '@memberjunction/ng-bootstrap',
            '@memberjunction/ng-bootstrap-lite',
            ...ISOMORPHIC_ROOT_NAMES,
        ]) {
            expect(reachable.has(rootName), `expected ${rootName} in reachable closure`).toBe(true);
        }
        // Server-only code-execution / network-utils must NOT be reachable from browser/isomorphic roots:
        expect(reachable.has('@memberjunction/code-execution')).toBe(false);
        expect(reachable.has('@memberjunction/network-utils')).toBe(false);
    });

    it('every allowlist entry exists on disk and still uses its allowlisted specifiers', () => {
        for (const [relPath, entry] of DEFAULT_PATH_ALLOWLIST.entries()) {
            const absPath = join(REPO_ROOT, relPath);
            expect(existsSync(absPath), `allowlisted file missing: ${relPath}`).toBe(true);
            const usedSpecs = new Set(
                extractRuntimeImportSpecifiers(readFileSync(absPath, 'utf8'), relPath).map((x) => x.spec)
            );
            for (const spec of entry.specifiers) {
                expect(usedSpecs.has(spec), `${relPath} no longer uses allowlisted specifier '${spec}'`).toBe(true);
            }
        }
    });

    it('NEGATIVE CONTROL: scanning a real server package (Actions/CodeExecution) catches Node built-ins', () => {
        const file = 'packages/Actions/CodeExecution/src/WorkerPool.ts';
        const src = readFileSync(join(REPO_ROOT, file), 'utf8');
        const res = scanRuntimeSourceFile(src, file, {
            name: '@memberjunction/code-execution',
            chain: ['@memberjunction/code-execution'],
        });
        expect(res.nodeBuiltinViolations.length).toBeGreaterThanOrEqual(3);
    });

    it('is wired into .github/workflows/test.yml guards job with !cancelled() and changes PATHS', () => {
        const workflow = readFileSync(join(REPO_ROOT, '.github/workflows/test.yml'), 'utf8');
        expect(workflow).toContain('.github/scripts/check-isomorphic-node-imports.mjs');
        const stepMatch = workflow.match(
            /- name: Isomorphic\/browser Node-import guard\n([\s\S]*?)(?=\n {6}- name:|\n {2}[a-z-]+:)/
        );
        expect(stepMatch).not.toBeNull();
        expect(stepMatch[1]).toContain('if: ${{ !cancelled() }}');
        expect(stepMatch[1]).toContain('node .github/scripts/check-isomorphic-node-imports.mjs');
    });
});
