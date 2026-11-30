/**
 * The metadata-push operation (D55 ruling of 2026-11-30): content a metadata push writes is seeded
 * content, not an edit, so pre-edit fingerprint recording is skipped for it. The push is identified by
 * an explicit server operation, never by the user, and nothing but the metadata push may open it.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ServerOperationScopeManager } from '@memberjunction/core';
import { IsMetadataPushInProgress, METADATA_PUSH_OPERATION_KEY, RunAsMetadataPush } from '../custom/seededMetadataPush';

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../../..');

/** The only files that may name the operation: its definition and the metadata push itself (`mj sync push` and `mj sync watch`). */
const ALLOWED_FILES = new Set([
    'packages/MJCoreEntitiesServer/src/custom/seededMetadataPush.ts',
    'packages/MetadataSync/src/services/PushService.ts',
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

describe('only the metadata push opens the metadata-push operation (scanner)', () => {
    it('names the operation key or RunAsMetadataPush only in the allowed files', () => {
        const offenders: string[] = [];
        const keyLiteral = new RegExp(`['"\`]${METADATA_PUSH_OPERATION_KEY.replace('.', '\\.')}['"\`]`);
        for (const file of sourceFiles(join(REPO_ROOT, 'packages'))) {
            const rel = relative(REPO_ROOT, file).split(sep).join('/');
            if (ALLOWED_FILES.has(rel)) {
                continue;
            }
            const text = readFileSync(file, 'utf8');
            if (text.includes('RunAsMetadataPush') || text.includes('METADATA_PUSH_OPERATION_KEY') || keyLiteral.test(text)) {
                offenders.push(rel);
            }
        }
        expect(offenders).toEqual([]);
    });

    it('the allowed files exist and the push opens the operation around its saves', () => {
        const push = readFileSync(join(REPO_ROOT, 'packages/MetadataSync/src/services/PushService.ts'), 'utf8');
        expect(push).toMatch(/return RunAsMetadataPush\(\(\) => this\.pushAsMetadataPush\(options, callbacks\)\)/);
        const watch = readFileSync(join(REPO_ROOT, 'packages/MetadataSync/src/services/WatchService.ts'), 'utf8');
        expect(watch).toMatch(/RunAsMetadataPush\(\(\) => entity\.Save\(\)\)/);
    });
});
