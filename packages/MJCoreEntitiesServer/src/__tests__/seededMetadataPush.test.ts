/**
 * The metadata-push operation (D55 ruling of 2026-11-30): content a metadata push writes is seeded
 * content, not an edit, so pre-edit fingerprint recording is skipped for it. The push is identified by
 * an explicit server operation, never by the user, and nothing but the metadata push may open it.
 *
 * What the scanner cannot catch: it reads source under `packages/**` only (not `node_modules`, `dist`
 * or other build output, generated folders, tests, or files outside `packages/`), and it matches the
 * key text, the constant's name and `RunAsMetadataPush`. A key assembled at run time (concatenated, or
 * read from configuration) and passed straight to `ServerOperationScopeManager` would not be seen.
 * The probe test below proves the scanner flags each shape it does look for.
 */
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ServerOperationScopeManager } from '@memberjunction/core';
import { IsMetadataPushInProgress, METADATA_PUSH_OPERATION_KEY, RunAsMetadataPush } from '../custom/seededMetadataPush';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

/**
 * The only files that may name the operation: its definition and the metadata push's own saves and
 * deletes (`mj sync push`, the `?create` lookup records it writes, and `mj sync watch`).
 */
const ALLOWED_FILES = new Set([
    'packages/MJCoreEntitiesServer/src/custom/seededMetadataPush.ts',
    'packages/MetadataSync/src/services/PushService.ts',
    'packages/MetadataSync/src/lib/sync-engine.ts',
    'packages/MetadataSync/src/services/WatchService.ts',
]);

const SKIPPED_DIRS = new Set(['node_modules', 'dist', 'build', '.turbo', '__tests__', 'generated']);

function* sourceFiles(dir: string): Generator<string> {
    for (const name of readdirSync(dir)) {
        if (SKIPPED_DIRS.has(name) || name.startsWith('.')) {
            continue;
        }
        const full = join(dir, name);
        const stats = statSync(full);
        if (stats.isDirectory()) {
            yield* sourceFiles(full);
        } else if (/\.(ts|tsx|mts|cts|js|mjs|cjs)$/.test(name) && !/\.(test|spec)\.[cm]?[jt]sx?$/.test(name) && !name.endsWith('.d.ts')) {
            yield full;
        }
    }
}

describe('metadata-push operation scope', () => {
    it('is not in progress outside the operation', () => {
        expect(IsMetadataPushInProgress()).toBe(false);
    });

    it('is in progress inside the operation, including after an await', async () => {
        expect(RunAsMetadataPush(() => IsMetadataPushInProgress())).toBe(true);
        const seenAfterAwait = await RunAsMetadataPush(async () => {
            await Promise.resolve();
            return IsMetadataPushInProgress();
        });
        expect(seenAfterAwait).toBe(true);
        expect(IsMetadataPushInProgress()).toBe(false);
    });

    it('is masked by a client CRUD boundary entered inside the push (a write made for a user still records first)', () => {
        const insideClientBoundary = RunAsMetadataPush(() => ServerOperationScopeManager.Instance.RunInClientCrudBoundary(() => IsMetadataPushInProgress()));
        expect(insideClientBoundary).toBe(false);
    });

    it('is not opened by other server work or another operation key', () => {
        const otherOperation = ServerOperationScopeManager.Instance.RunWithAuthority(
            { operationKey: 'Canon.Promotion', source: 'ServerEngine', allowedEntities: [] },
            () => IsMetadataPushInProgress(),
        );
        expect(otherOperation).toBe(false);
        expect(ServerOperationScopeManager.Instance.RunAsServerWork(() => IsMetadataPushInProgress())).toBe(false);
    });
});

/** Files under `root` (relative to `base`) that name the operation, other than the allowed ones. */
function findOperationUses(root: string, base: string): string[] {
    const offenders: string[] = [];
    const keyLiteral = new RegExp(`['"\`]${METADATA_PUSH_OPERATION_KEY.replace('.', '\\.')}['"\`]`);
    for (const file of sourceFiles(root)) {
        const rel = relative(base, file).split(sep).join('/');
        if (ALLOWED_FILES.has(rel)) {
            continue;
        }
        const text = readFileSync(file, 'utf8');
        if (text.includes('RunAsMetadataPush') || text.includes('METADATA_PUSH_OPERATION_KEY') || keyLiteral.test(text)) {
            offenders.push(rel);
        }
    }
    return offenders;
}

describe('only the metadata push opens the metadata-push operation (scanner)', () => {
    it('names the operation key or RunAsMetadataPush only in the allowed files', () => {
        expect(findOperationUses(join(REPO_ROOT, 'packages'), REPO_ROOT)).toEqual([]);
    });

    it('probe: the scanner flags each shape it looks for, and skips tests and build output', () => {
        const probeRoot = mkdtempSync(join(tmpdir(), 'mj-push-scan-'));
        try {
            const pkg = join(probeRoot, 'packages', 'Probe', 'src');
            mkdirSync(join(pkg, '__tests__'), { recursive: true });
            mkdirSync(join(probeRoot, 'packages', 'Probe', 'dist'), { recursive: true });
            writeFileSync(join(pkg, 'literal.ts'), `const k = '${METADATA_PUSH_OPERATION_KEY}';\n`);
            writeFileSync(join(pkg, 'constant.ts'), 'import { METADATA_PUSH_OPERATION_KEY } from "x";\n');
            writeFileSync(join(pkg, 'opener.ts'), 'RunAsMetadataPush(() => 1);\n');
            writeFileSync(join(pkg, 'clean.ts'), 'export const nothing = 1;\n');
            writeFileSync(join(pkg, '__tests__', 'skipped.ts'), 'RunAsMetadataPush(() => 1);\n');
            writeFileSync(join(probeRoot, 'packages', 'Probe', 'dist', 'skipped.js'), 'RunAsMetadataPush(() => 1);\n');
            expect(findOperationUses(join(probeRoot, 'packages'), probeRoot).sort()).toEqual([
                'packages/Probe/src/constant.ts',
                'packages/Probe/src/literal.ts',
                'packages/Probe/src/opener.ts',
            ]);
        } finally {
            rmSync(probeRoot, { recursive: true, force: true });
        }
    });

    it('the allowed files exist and the push opens the operation around its saves and deletes only', () => {
        const push = readFileSync(join(REPO_ROOT, 'packages/MetadataSync/src/services/PushService.ts'), 'utf8');
        expect(push).toMatch(/RunAsMetadataPush\(\(\) => entity\.Save\(saveOptions\)\)/);
        expect(push).toMatch(/RunAsMetadataPush\(\(\) => existingEntity\.Delete\(\)\)/);
        // A new `MJ: Entity Fields` row is inserted directly, then saved; both are one pushed create.
        expect(push).toMatch(/RunAsMetadataPush\(\(\) =>\s+this\.createEntityFieldRecord\(entity, /);
        expect(push.match(/RunAsMetadataPush\(/g)).toHaveLength(3);
        const engine = readFileSync(join(REPO_ROOT, 'packages/MetadataSync/src/lib/sync-engine.ts'), 'utf8');
        expect(engine).toMatch(/RunAsMetadataPush\(\(\) => newEntity\.Save\(\)\)/);
        const watch = readFileSync(join(REPO_ROOT, 'packages/MetadataSync/src/services/WatchService.ts'), 'utf8');
        expect(watch).toMatch(/RunAsMetadataPush\(\(\) => entity\.Save\(\)\)/);
    });
});
