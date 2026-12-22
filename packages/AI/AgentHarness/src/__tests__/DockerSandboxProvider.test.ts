import { EventEmitter } from 'node:events';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as mjCore from '@memberjunction/core';

const spawnMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', () => ({
    spawn: spawnMock,
}));

import { DockerSandboxProvider } from '../sandbox/DockerSandboxProvider.js';
import { LocalDirectorySandboxProvider } from '../sandbox/LocalDirectorySandboxProvider.js';

class MockDockerProcess extends EventEmitter {
    public stdin = new PassThrough();
    public stdout = new PassThrough();
    public stderr = new PassThrough();
    public exitCode: number | null = null;
    public killed = false;
    public kill = vi.fn(() => {
        this.killed = true;
        return true;
    });
}

describe('DockerSandboxProvider and LocalDirectorySandboxProvider', () => {
    let tempRoot: string;
    let spawnedCalls: Array<{ command: string; args: string[]; options?: { env?: Record<string, string> } }>;

    beforeEach(async () => {
        tempRoot = await mkdtemp(join(tmpdir(), 'mj-harness-docker-test-'));
        spawnedCalls = [];
        spawnMock.mockReset();
        spawnMock.mockImplementation((command: string, args: string[], options?: { env?: Record<string, string> }) => {
            spawnedCalls.push({ command, args: [...args], options });
            const proc = new MockDockerProcess();
            queueMicrotask(() => {
                proc.stdout.write('container-id-123\n');
                proc.stdout.end();
                proc.exitCode = 0;
                proc.emit('close', 0);
            });
            return proc;
        });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await rm(tempRoot, { recursive: true, force: true });
    });

    it('applies hardened defaults (init, cpus, memory/swap, pids, cap-drop, non-root user) when options are omitted', async () => {
        const provider = new DockerSandboxProvider({
            hostRootPath: tempRoot,
            defaultImage: 'mj-video-render-worker:local',
            hostIdentity: () => ({ Uid: 1001, Gid: 1001 }),
        });

        const handle = await provider.Provision(
            { Scope: 'run', AgentId: 'video-studio-render', RunId: 'run-baseline' },
            { NetworkPolicy: 'none' },
        );

        const expectedHostDir = join(tempRoot, 'run', 'run-baseline');
        expect(handle.WorkspacePath).toBe('/workspace');
        expect(handle.HostWorkspacePath).toBe(expectedHostDir);

        const dirStat = await stat(expectedHostDir);
        expect(dirStat.isDirectory()).toBe(true);

        expect(spawnedCalls).toHaveLength(1);
        expect(spawnedCalls[0]?.command).toBe('docker');
        expect(spawnedCalls[0]?.args).toEqual([
            'run',
            '--detach',
            '--rm',
            '--init',
            '--name',
            'mj-harness-run-baseline',
            '--volume',
            `${expectedHostDir}:/workspace`,
            '--workdir',
            '/workspace',
            '--network',
            'none',
            '--cpus',
            '2',
            '--memory',
            '4096m',
            '--memory-swap',
            '4096m',
            '--pids-limit',
            '512',
            '--user',
            '1001:1001',
            '--cap-drop',
            'ALL',
            '--security-opt',
            'no-new-privileges',
            'mj-video-render-worker:local',
            'sleep',
            'infinity',
        ]);

        await provider.Finalize(handle, 'success');
    });

    it('passes secrets by name only (--env KEY) to docker exec and filters host env from docker CLI', async () => {
        process.env.MJ_PLANTED_DOCKER_SECRET = 'never-inherit-me';
        const logStatusSpy = vi.spyOn(mjCore, 'LogStatus').mockImplementation(() => undefined);
        try {
            const provider = new DockerSandboxProvider({
                hostRootPath: tempRoot,
                hostIdentity: () => ({ Uid: 1000, Gid: 1000 }),
            });

            const handle = await provider.Provision(
                { Scope: 'run', AgentId: 'agent-1', RunId: 'run-exec-secret' },
                { NetworkPolicy: 'mcp-only' },
            );

            // Provision logs honest warning for unenforced mcp-only under Docker
            expect(
                logStatusSpy.mock.calls.some(([msg]) =>
                    String(msg).includes("NetworkPolicy='mcp-only' is NOT enforced"),
                ),
            ).toBe(true);

            // docker run did not inherit the planted secret
            expect(spawnedCalls[0]?.options?.env?.MJ_PLANTED_DOCKER_SECRET).toBeUndefined();

            handle.Executor.Run({
                Command: 'echo',
                Args: ['hello'],
                Environment: {
                    ANTHROPIC_API_KEY: 'sk-ant-super-secret',
                },
            });

            const execCall = spawnedCalls[1];
            expect(execCall?.command).toBe('docker');
            // Secret value must NEVER appear in argv
            expect(execCall?.args.join(' ')).not.toContain('sk-ant-super-secret');
            expect(execCall?.args).toContain('--env');
            expect(execCall?.args[execCall.args.indexOf('--env') + 1]).toBe('ANTHROPIC_API_KEY');
            // Secret value travels via docker CLI env, while host planted secret is stripped
            expect(execCall?.options?.env?.ANTHROPIC_API_KEY).toBe('sk-ant-super-secret');
            expect(execCall?.options?.env?.MJ_PLANTED_DOCKER_SECRET).toBeUndefined();

            await provider.Finalize(handle, 'success');
        } finally {
            delete process.env.MJ_PLANTED_DOCKER_SECRET;
        }
    });

    it('maps all limit and hardening options once before the image while preserving --network none', async () => {
        const provider = new DockerSandboxProvider({
            hostRootPath: tempRoot,
        });

        const handle = await provider.Provision(
            { Scope: 'run', AgentId: 'video-studio-render', RunId: 'run-hardened' },
            {
                NetworkPolicy: 'none',
                Image: 'mj-video-render-worker:local',
                Cpus: 2,
                MemoryMb: 4096,
                PidsLimit: 512,
                ShmSizeMb: 1024,
                ReadOnlyRoot: true,
                User: '1000:1000',
                DropCapabilities: true,
            },
        );

        const expectedHostDir = join(tempRoot, 'run', 'run-hardened');
        expect(handle.HostWorkspacePath).toBe(expectedHostDir);

        expect(spawnedCalls).toHaveLength(1);
        const args = spawnedCalls[0]?.args ?? [];
        const imageIndex = args.indexOf('mj-video-render-worker:local');
        expect(imageIndex).toBeGreaterThan(0);

        const beforeImage = args.slice(0, imageIndex);
        expect(beforeImage).toContain('--network');
        expect(beforeImage[beforeImage.indexOf('--network') + 1]).toBe('none');

        const assertFlagPairOnce = (flag: string, value: string): void => {
            const occurrences = beforeImage.reduce<number[]>((acc, item, idx) => {
                if (item === flag) {
                    acc.push(idx);
                }
                return acc;
            }, []);
            expect(occurrences).toHaveLength(1);
            expect(beforeImage[occurrences[0]! + 1]).toBe(value);
        };

        assertFlagPairOnce('--cpus', '2');
        assertFlagPairOnce('--memory', '4096m');
        assertFlagPairOnce('--pids-limit', '512');
        assertFlagPairOnce('--shm-size', '1024m');
        assertFlagPairOnce('--tmpfs', '/tmp:rw,size=256m');
        assertFlagPairOnce('--user', '1000:1000');
        assertFlagPairOnce('--cap-drop', 'ALL');
        assertFlagPairOnce('--security-opt', 'no-new-privileges');
        expect(beforeImage.filter((item) => item === '--read-only')).toHaveLength(1);
        expect(args.slice(imageIndex)).toEqual([
            'mj-video-render-worker:local',
            'sleep',
            'infinity',
        ]);

        await provider.Finalize(handle, 'success');
    });

    it('sets HostWorkspacePath on LocalDirectorySandboxProvider handles and ignores container-only options', async () => {
        const provider = new LocalDirectorySandboxProvider(tempRoot);
        const handle = await provider.Provision(
            { Scope: 'run', AgentId: 'agent-1', RunId: 'local-run-1' },
            {
                NetworkPolicy: 'none',
                Cpus: 4,
                MemoryMb: 2048,
                ReadOnlyRoot: true,
                DropCapabilities: true,
            },
        );

        const expectedHostDir = join(tempRoot, 'run', 'local-run-1');
        expect(handle.WorkspacePath).toBe(expectedHostDir);
        expect(handle.HostWorkspacePath).toBe(expectedHostDir);

        const dirStat = await stat(expectedHostDir);
        expect(dirStat.isDirectory()).toBe(true);

        await provider.Finalize(handle, 'success');
    });

    it('Finalize tries docker kill when docker stop fails, skips deleting the workspace with one LogError when the container is still running, deletes when kill succeeds or container is already gone, and treats daemon inspect errors as running', async () => {
        const logErrorSpy = vi.spyOn(mjCore, 'LogError').mockImplementation(() => undefined);

        // Case 1: stop fails and kill fails (inspect -> 'true') => workspace NOT deleted, one LogError
        const provider1 = new DockerSandboxProvider({
            hostRootPath: tempRoot,
            dockerRunner: async (args: string[]): Promise<string> => {
                if (args[0] === 'run') {
                    return 'cid-1';
                }
                if (args[0] === 'stop') {
                    throw new Error('stop timed out');
                }
                if (args[0] === 'kill') {
                    throw new Error('kill failed');
                }
                if (args[0] === 'container' && args[1] === 'inspect') {
                    return 'true';
                }
                return '';
            },
        });
        const handle1 = await provider1.Provision(
            { Scope: 'run', AgentId: 'video-studio-render', RunId: 'stop-kill-fail' },
            { NetworkPolicy: 'none' },
        );
        const hostDir1 = join(tempRoot, 'run', 'stop-kill-fail');
        await provider1.Finalize(handle1, 'failure');
        expect((await stat(hostDir1)).isDirectory()).toBe(true);
        expect(logErrorSpy).toHaveBeenCalledTimes(1);
        expect(String(logErrorSpy.mock.calls[0]?.[0] ?? '')).toContain(hostDir1);

        // Case 2: stop fails and kill works (inspect -> 'true' until ['kill', 'mj-harness-stop-fail-kill-ok'] is received, then 'false') => workspace IS deleted, zero LogErrors
        logErrorSpy.mockClear();
        const killCalls2: string[][] = [];
        let killed2 = false;
        const provider2 = new DockerSandboxProvider({
            hostRootPath: tempRoot,
            dockerRunner: async (args: string[]): Promise<string> => {
                if (args[0] === 'run') {
                    return 'cid-2';
                }
                if (args[0] === 'stop') {
                    throw new Error('stop timed out');
                }
                if (args[0] === 'kill') {
                    killCalls2.push([...args]);
                    if (args.length === 2 && args[1] === 'mj-harness-stop-fail-kill-ok') {
                        killed2 = true;
                    }
                    return 'mj-harness-stop-fail-kill-ok';
                }
                if (args[0] === 'container' && args[1] === 'inspect') {
                    return killed2 ? 'false' : 'true';
                }
                return '';
            },
        });
        const handle2 = await provider2.Provision(
            { Scope: 'run', AgentId: 'video-studio-render', RunId: 'stop-fail-kill-ok' },
            { NetworkPolicy: 'none' },
        );
        const hostDir2 = join(tempRoot, 'run', 'stop-fail-kill-ok');
        await provider2.Finalize(handle2, 'failure');
        expect(killCalls2).toEqual([['kill', 'mj-harness-stop-fail-kill-ok']]);
        await expect(stat(hostDir2)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(logErrorSpy).toHaveBeenCalledTimes(0);

        // Case 3: inspect rejects with daemon error => treated as running (fail-safe true)
        logErrorSpy.mockClear();
        const provider3 = new DockerSandboxProvider({
            hostRootPath: tempRoot,
            dockerRunner: async (args: string[]): Promise<string> => {
                if (args[0] === 'run') {
                    return 'cid-3';
                }
                if (args[0] === 'stop') {
                    throw new Error('stop timed out');
                }
                if (args[0] === 'kill') {
                    return 'mj-harness-inspect-err';
                }
                if (args[0] === 'container' && args[1] === 'inspect') {
                    throw new Error('Cannot connect to the Docker daemon');
                }
                return '';
            },
        });
        const handle3 = await provider3.Provision(
            { Scope: 'run', AgentId: 'video-studio-render', RunId: 'inspect-err' },
            { NetworkPolicy: 'none' },
        );
        expect(await provider3.IsContainerRunning(handle3)).toBe(true);
        const hostDir3 = join(tempRoot, 'run', 'inspect-err');
        await provider3.Finalize(handle3, 'failure');
        expect((await stat(hostDir3)).isDirectory()).toBe(true);
        expect(logErrorSpy).toHaveBeenCalledTimes(1);

        // Case 4: stop, kill, and inspect all reject with "Error response from daemon: No such container: mj-harness-<RunId>" => treated as not running (false), workspace IS deleted, zero LogErrors
        logErrorSpy.mockClear();
        const provider4 = new DockerSandboxProvider({
            hostRootPath: tempRoot,
            dockerRunner: async (args: string[]): Promise<string> => {
                if (args[0] === 'run') {
                    return 'cid-4';
                }
                if (
                    args[0] === 'stop' ||
                    args[0] === 'kill' ||
                    (args[0] === 'container' && args[1] === 'inspect')
                ) {
                    throw new Error(
                        'Error response from daemon: No such container: mj-harness-already-gone',
                    );
                }
                return '';
            },
        });
        const handle4 = await provider4.Provision(
            { Scope: 'run', AgentId: 'video-studio-render', RunId: 'already-gone' },
            { NetworkPolicy: 'none' },
        );
        expect(await provider4.IsContainerRunning(handle4)).toBe(false);
        const hostDir4 = join(tempRoot, 'run', 'already-gone');
        await provider4.Finalize(handle4, 'cancelled');
        await expect(stat(hostDir4)).rejects.toMatchObject({ code: 'ENOENT' });
        expect(logErrorSpy).toHaveBeenCalledTimes(0);
    });
});
