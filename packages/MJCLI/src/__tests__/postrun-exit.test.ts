/**
 * Verifies the MJCLI `postrun` hook flushes stdout/stderr and exits explicitly after
 * `app:*` and `user:clone` commands so a lingering open handle (for example a database
 * socket or a host `dynamicPackages.server` timer/worker) cannot hang the CLI (#7576).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const closeConnectionPoolMock = vi.fn(async () => undefined);

vi.mock('../utils/open-app-context.js', () => ({
    CloseConnectionPool: () => closeConnectionPoolMock(),
}));

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

type HookContext = ThisParameterType<(typeof import('../hooks/postrun.js'))['default']>;
type HookOptions = Parameters<(typeof import('../hooks/postrun.js'))['default']>[0];

function fakeOptions(commandId: string): HookOptions {
    return { Command: { id: commandId } } as unknown as HookOptions;
}

describe('MJCLI postrun exit backstop (#7576)', () => {
    let savedExitCode: typeof process.exitCode;

    beforeEach(() => {
        vi.clearAllMocks();
        savedExitCode = process.exitCode;
        process.exitCode = undefined;
        closeConnectionPoolMock.mockResolvedValue(undefined);
    });

    afterEach(() => {
        process.exitCode = savedExitCode;
        vi.restoreAllMocks();
        vi.useRealTimers();
    });

    it('closes the pool and flushes/exits 0 after app:install, app:upgrade, and user:clone', async () => {
        const mod = await import('../hooks/postrun.js');
        const exitSpy = vi.spyOn(mod.PostrunExit, 'Exit').mockImplementation(() => undefined);

        for (const id of ['app:install', 'app:upgrade', 'user:clone']) {
            await mod.default.call({} as HookContext, fakeOptions(id));
        }

        expect(closeConnectionPoolMock).toHaveBeenCalledTimes(3);
        expect(exitSpy).toHaveBeenCalledTimes(3);
        expect(exitSpy).toHaveBeenNthCalledWith(1, 0);
        expect(exitSpy).toHaveBeenNthCalledWith(2, 0);
        expect(exitSpy).toHaveBeenNthCalledWith(3, 0);
    });

    it('preserves a non-zero process.exitCode and still exits when CloseConnectionPool throws', async () => {
        const mod = await import('../hooks/postrun.js');
        const exitSpy = vi.spyOn(mod.PostrunExit, 'Exit').mockImplementation(() => undefined);
        closeConnectionPoolMock.mockRejectedValueOnce(new Error('pool end failed'));
        process.exitCode = 2;

        await mod.default.call({} as HookContext, fakeOptions('app:install'));

        expect(closeConnectionPoolMock).toHaveBeenCalledTimes(1);
        expect(exitSpy).toHaveBeenCalledWith(2);
    });

    it('does not touch the pool or call Exit for non-pool commands', async () => {
        const mod = await import('../hooks/postrun.js');
        const exitSpy = vi.spyOn(mod.PostrunExit, 'Exit').mockImplementation(() => undefined);

        await mod.default.call({} as HookContext, fakeOptions('install:claude'));

        expect(closeConnectionPoolMock).not.toHaveBeenCalled();
        expect(exitSpy).not.toHaveBeenCalled();
    });

    it('triggers the hard-exit timeout fallback if stdout flush never completes', async () => {
        vi.useFakeTimers();
        const mod = await import('../hooks/postrun.js');
        const exitSpy = vi.spyOn(mod.PostrunExit, 'Exit').mockImplementation(() => undefined);
        vi.spyOn(process.stdout, 'write').mockImplementation(() => true);

        const pending = mod.FlushAndExit(0);
        await vi.advanceTimersByTimeAsync(2_100);
        await pending;

        expect(exitSpy).toHaveBeenCalledTimes(1);
        expect(exitSpy).toHaveBeenCalledWith(0);
    });

    it('terminates a real Node subprocess even when a refd handle keeps the event loop alive', async () => {
        const postrunDistUrl = new URL('../../dist/hooks/postrun.js', import.meta.url).href;
        const script = [
            `import { FlushAndExit } from ${JSON.stringify(postrunDistUrl)};`,
            `const leaked = setInterval(() => {}, 60_000);`,
            `process.stdout.write('RESULT_LINE\\n');`,
            `await FlushAndExit(0);`,
            `clearInterval(leaked);`,
        ].join('\n');

        const result = await new Promise<{ code: number | null; stdout: string; elapsedMs: number }>((resolve, reject) => {
            const start = Date.now();
            const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
                cwd: packageRoot,
                stdio: ['ignore', 'pipe', 'pipe'],
            });
            let stdout = '';
            let stderr = '';
            child.stdout.on('data', (chunk: Buffer) => {
                stdout += chunk.toString();
            });
            child.stderr.on('data', (chunk: Buffer) => {
                stderr += chunk.toString();
            });
            const killTimer = setTimeout(() => {
                child.kill('SIGKILL');
                reject(new Error(`Subprocess hung past timeout. stderr=${stderr}`));
            }, 5_000);
            child.on('exit', (code) => {
                clearTimeout(killTimer);
                resolve({ code, stdout, elapsedMs: Date.now() - start });
            });
            child.on('error', (err) => {
                clearTimeout(killTimer);
                reject(err);
            });
        });

        expect(result.code).toBe(0);
        expect(result.stdout).toContain('RESULT_LINE');
        expect(result.elapsedMs).toBeLessThan(5_000);
    });
});
