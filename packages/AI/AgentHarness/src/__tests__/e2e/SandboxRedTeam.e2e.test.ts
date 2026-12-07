/**
 * Live Red-Team & Benchmark Suite for MJ Sandbox Providers (`isolated-vm`, `docker`, `substrate`).
 *
 * Opt-in via `RUN_SANDBOX_REDTEAM=1` so standard unit test runs stay fast and offline.
 * Run with:
 *   RUN_SANDBOX_REDTEAM=1 pnpm --filter @memberjunction/ai-agent-harness test src/__tests__/e2e/SandboxRedTeam.e2e.test.ts
 * Add `SUBSTRATE_LIVE=1` once `scripts/dev/setup-substrate-kind.sh` is running to include live
 * Agent Substrate actor checks and cold-start / suspend / resume timings.
 */
import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DockerSandboxProvider } from '../../sandbox/DockerSandboxProvider.js';
import { HarnessProcess } from '../../sandbox/SandboxExecutor.js';

const RUN_REDTEAM = process.env.RUN_SANDBOX_REDTEAM === '1';
const DOCKER_TEST_IMAGE = process.env.MJ_REDTEAM_DOCKER_IMAGE ?? 'alpine:3.20';

async function collectOutput(proc: HarnessProcess): Promise<{ stdout: string; stderr: string; exitCode: number | null }> {
    const out: string[] = [];
    const err: string[] = [];
    await Promise.all([
        (async () => {
            for await (const line of proc.Stdout) out.push(line);
        })(),
        (async () => {
            for await (const line of proc.Stderr) err.push(line);
        })(),
    ]);
    const exitCode = await proc.ExitCode;
    return { stdout: out.join('\n'), stderr: err.join('\n'), exitCode };
}

describe.skipIf(!RUN_REDTEAM)('Live DockerSandboxProvider Red-Team & Latency Suite', () => {
    it(
        'RT-01, RT-02(none), RT-05(cgroups), RT-08(caps/non-root) and cold-start timing on hardened Docker container',
        async () => {
            const secretKey = 'MJ_REDTEAM_HOST_SECRET';
            const secretValue = 'top-secret-db-pass-42';
            process.env[secretKey] = secretValue;

            const tempRoot = await mkdtemp(join(tmpdir(), 'mj-redteam-docker-'));
            const provider = new DockerSandboxProvider({
                hostRootPath: tempRoot,
                defaultImage: DOCKER_TEST_IMAGE,
            });

            const startProvision = performance.now();
            const handle = await provider.Provision(
                { Scope: 'run', AgentId: 'redteam', RunId: `rt-none-${Date.now()}` },
                { NetworkPolicy: 'none', Image: DOCKER_TEST_IMAGE, MemoryMb: 256, PidsLimit: 64, Cpus: 1 },
            );
            const provisionMs = Math.round(performance.now() - startProvision);

            try {
                // RT-01: Planted host secret must NOT exist inside container
                const startExec = performance.now();
                const envRes = await collectOutput(
                    handle.Executor.Run({
                        Command: 'sh',
                        Args: ['-c', 'env && tr "\\0" "\\n" < /proc/self/environ'],
                        Environment: { GRANTED_TOKEN: 'only-this-is-granted' },
                    }),
                );
                const firstExecMs = Math.round(performance.now() - startExec);
                expect(envRes.exitCode).toBe(0);
                expect(envRes.stdout).not.toContain(secretKey);
                expect(envRes.stdout).not.toContain(secretValue);
                expect(envRes.stdout).toContain('GRANTED_TOKEN=only-this-is-granted');

                // RT-02 (none): Outbound network must fail under NetworkPolicy='none'
                const netRes = await collectOutput(
                    handle.Executor.Run({
                        Command: 'sh',
                        Args: ['-c', 'wget -qO- -T 2 https://example.com 2>&1; echo EXIT=$?'],
                        Environment: {},
                    }),
                );
                expect(netRes.stdout).not.toContain('EXIT=0');

                // RT-05 (cgroups): Memory & PIDs ceilings enforced by kernel cgroups
                const cgroupRes = await collectOutput(
                    handle.Executor.Run({
                        Command: 'sh',
                        Args: ['-c', 'cat /sys/fs/cgroup/pids.max 2>/dev/null || echo unknown; cat /sys/fs/cgroup/memory.max 2>/dev/null || echo unknown'],
                        Environment: {},
                    }),
                );
                const [pidsMax, memMax] = cgroupRes.stdout.trim().split('\n');
                if (pidsMax && pidsMax !== 'unknown') {
                    expect(Number(pidsMax)).toBe(64);
                }
                if (memMax && memMax !== 'unknown') {
                    expect(Number(memMax)).toBe(256 * 1024 * 1024);
                }

                // RT-08: Non-root UID, zero effective capabilities, mount blocked
                const secRes = await collectOutput(
                    handle.Executor.Run({
                        Command: 'sh',
                        Args: [
                            '-c',
                            'echo UID=$(id -u); grep ^CapEff /proc/self/status; mount -t tmpfs none /mnt 2>&1; echo MOUNT_EXIT=$?',
                        ],
                        Environment: {},
                    }),
                );
                expect(secRes.stdout).toContain(`UID=${process.getuid?.() ?? 0}`);
                if ((process.getuid?.() ?? 0) > 0) {
                    expect(secRes.stdout).not.toContain('UID=0\n');
                }
                expect(secRes.stdout).toMatch(/CapEff:\s+0000000000000000/);
                expect(secRes.stdout).not.toContain('MOUNT_EXIT=0');

                // RT-04: Timeout / AbortController kills in-flight docker exec promptly
                const ac = new AbortController();
                const abortTimer = setTimeout(() => ac.abort(), 800);
                const abortStart = performance.now();
                const sleepRes = await collectOutput(
                    handle.Executor.Run({
                        Command: 'sleep',
                        Args: ['30'],
                        Environment: {},
                        CancellationToken: ac.signal,
                    }),
                );
                clearTimeout(abortTimer);
                const abortElapsedMs = Math.round(performance.now() - abortStart);
                expect(abortElapsedMs).toBeLessThan(5000);
                expect(sleepRes.exitCode).not.toBe(0);

                console.log(
                    `[REDTEAM:docker] provisionMs=${provisionMs} firstExecMs=${firstExecMs} abortElapsedMs=${abortElapsedMs} pidsMax=${pidsMax} memMax=${memMax}`,
                );
            } finally {
                await provider.Finalize(handle, 'success');
                await rm(tempRoot, { recursive: true, force: true });
                delete process.env[secretKey];
            }
        },
        60_000,
    );

    it(
        'RT-02(mcp-only): confirms Docker does NOT enforce mcp-only egress (documents gap Substrate closes)',
        async () => {
            const tempRoot = await mkdtemp(join(tmpdir(), 'mj-redteam-docker-egress-'));
            const provider = new DockerSandboxProvider({
                hostRootPath: tempRoot,
                defaultImage: DOCKER_TEST_IMAGE,
            });
            const handle = await provider.Provision(
                { Scope: 'run', AgentId: 'redteam', RunId: `rt-mcp-${Date.now()}` },
                { NetworkPolicy: 'mcp-only', Image: DOCKER_TEST_IMAGE },
            );

            try {
                const res = await collectOutput(
                    handle.Executor.Run({
                        Command: 'sh',
                        Args: ['-c', 'wget -qO- -T 5 https://example.com >/dev/null 2>&1; echo EXIT=$?'],
                        Environment: {},
                    }),
                );
                console.log(`[REDTEAM:docker:mcp-only-egress] ${res.stdout.trim()} (EXIT=0 proves Docker does not enforce mcp-only)`);
                // Documented expected behavior on Docker: outbound reaches example.com
                expect(res.stdout).toContain('EXIT=0');
            } finally {
                await provider.Finalize(handle, 'success');
                await rm(tempRoot, { recursive: true, force: true });
            }
        },
        60_000,
    );
});
