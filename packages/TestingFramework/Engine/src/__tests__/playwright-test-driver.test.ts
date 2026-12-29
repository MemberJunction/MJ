import { describe, it, expect, vi, afterEach } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MJGlobal } from '@memberjunction/global';
import type { MJTestEntity, MJTestRunEntity } from '@memberjunction/core-entities';
import type { UserInfo } from '@memberjunction/core';
import { BaseTestDriver } from '../drivers/BaseTestDriver';
import {
    BuildPlaywrightArgs,
    ParsePlaywrightJsonReport,
    PlaywrightTestDriver,
    RunPlaywrightSubprocess,
    type PlaywrightProcessResult,
    type PlaywrightSignalHooks,
} from '../drivers/PlaywrightTestDriver';
import type { DriverExecutionContext, IOracle } from '../types';
import { WORLD_MANIFEST_SCHEMA_VERSION, type WorldManifest } from '../world-manifest';

const SAMPLE_MANIFEST: WorldManifest = {
    SchemaVersion: WORLD_MANIFEST_SCHEMA_VERSION,
    Layer: {
        AppSlug: 'core-mj',
        Version: '6.3.0-edge.7',
        GitSha: 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678',
        HasNewCommitsSincePriorEdge: true,
        DependsOn: [],
    },
    Identities: {
        admin: {
            UserId: '11111111-1111-4111-8111-111111111111',
            Email: 'admin@world.test',
            AppSlug: 'core-mj',
        },
    },
    Records: {
        'world.mj.queries.smoke': {
            Entity: 'MJ: Queries',
            Id: '22222222-2222-4222-8222-222222222222',
            AppSlug: 'core-mj',
        },
    },
    SecurityExpectations: [],
    UiCoverageMap: [],
    GeneratedAt: '2026-12-22T12:00:00.000Z',
};

function makeContext(config: Record<string, unknown>): DriverExecutionContext {
    const test = {
        ID: 'test-pw-1',
        Name: 'Playwright Smoke',
        Configuration: JSON.stringify(config),
        InputDefinition: '{}',
        ExpectedOutcomes: '{}',
        MaxExecutionTimeMS: 60000,
    } as Partial<MJTestEntity> as MJTestEntity;
    const testRun = { ID: 'run-pw-1' } as Partial<MJTestRunEntity> as MJTestRunEntity;
    const contextUser = { ID: 'user-1' } as Partial<UserInfo> as UserInfo;
    return {
        test,
        testRun,
        contextUser,
        options: {},
        oracleRegistry: new Map<string, IOracle>(),
    };
}

describe('PlaywrightTestDriver', () => {
    const tempDirs: string[] = [];

    afterEach(async () => {
        while (tempDirs.length > 0) {
            await rm(tempDirs.pop()!, { recursive: true, force: true });
        }
    });

    it('registers cleanly with BaseTestDriver class factory', () => {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseTestDriver>(BaseTestDriver, 'PlaywrightTestDriver');
        expect(instance).toBeInstanceOf(PlaywrightTestDriver);
        expect(instance.supportsCancellation()).toBe(true);
    });

    it('builds safe argv arrays without shell interpolation including --config', () => {
        expect(
            BuildPlaywrightArgs({
                SpecPath: 'e2e/specs/omnibar.spec.ts',
                ConfigPath: 'e2e/playwright.config.ts',
                Project: 'chromium-authenticated',
                Reporter: 'json',
            }, 'smoke; rm -rf /')
        ).toEqual([
            'playwright',
            'test',
            'e2e/specs/omnibar.spec.ts',
            '--reporter=json',
            '--config',
            'e2e/playwright.config.ts',
            '--project',
            'chromium-authenticated',
            '--grep',
            'smoke; rm -rf /',
        ]);
    });

    it('parses Playwright JSON report including passed, failed, skipped, flaky, and attachments', () => {
        const report = ParsePlaywrightJsonReport(JSON.stringify({
            stats: { expected: 1, unexpected: 1, skipped: 1, flaky: 1, duration: 1234 },
            suites: [{
                title: 'Explorer',
                file: 'omnibar.spec.ts',
                specs: [
                    {
                        title: 'opens omnibar',
                        ok: true,
                        tests: [{ projectName: 'chromium', status: 'expected', results: [{ status: 'passed', duration: 200 }] }],
                    },
                    {
                        title: 'saves view',
                        ok: false,
                        tests: [{
                            projectName: 'chromium',
                            status: 'unexpected',
                            results: [{
                                status: 'failed',
                                duration: 400,
                                error: { message: 'Expected button to be visible' },
                                attachments: [{ name: 'screenshot', contentType: 'image/png', path: '/tmp/fail.png' }],
                            }],
                        }],
                    },
                    {
                        title: 'flaky reload',
                        ok: true,
                        tests: [{ projectName: 'chromium', status: 'flaky', results: [{ status: 'failed', duration: 100 }, { status: 'passed', duration: 150 }] }],
                    },
                    {
                        title: 'skipped spec',
                        ok: true,
                        tests: [{ projectName: 'chromium', status: 'skipped', results: [{ status: 'skipped', duration: 0 }] }],
                    },
                ],
            }],
        }));

        expect(report).not.toBeNull();
        expect(report?.Passed).toBe(1);
        expect(report?.Failed).toBe(1);
        expect(report?.Flaky).toBe(1);
        expect(report?.FlakyCount).toBe(1);
        expect(report?.Skipped).toBe(1);
        expect(report?.SkippedTitles).toEqual(['Explorer > skipped spec']);
        expect(report?.FlakyTitles).toEqual(['Explorer > flaky reload']);
        expect(report?.DurationMs).toBe(1234);
        expect(report?.Outputs).toHaveLength(1);
        expect(report?.Outputs[0].metadata?.filePath).toBe('/tmp/fail.png');
        expect(report?.Outputs[0].outputTypeName).toBe('Screenshot');
        expect(report?.OracleResults.find(o => o.oracleType.includes('saves view'))?.message).toBe('Expected button to be visible');
        expect(report?.OracleResults.find(o => o.oracleType.includes('skipped spec'))?.passed).toBe(false);
        expect(report?.OracleResults.find(o => o.oracleType.includes('skipped spec'))?.score).toBe(0);
        expect(report?.OracleResults.find(o => o.oracleType.includes('flaky reload'))?.passed).toBe(false);
        expect(report?.OracleResults.find(o => o.oracleType.includes('flaky reload'))?.details?.RetryCount).toBe(1);
    });

    it('substitutes {{world.*}} variables into baseUrl, env, grep, configPath, and cwd and resolves specPath against cwd', async () => {
        const driver = new PlaywrightTestDriver();
        const checkedPaths: string[] = [];
        driver.SetPathChecker((p) => {
            checkedPaths.push(p);
            return true;
        });
        driver.SetManifestLoader(async () => SAMPLE_MANIFEST);

        const runner = vi.fn(async (_cmd: string, _args: readonly string[], _opts: { Env: NodeJS.ProcessEnv; TimeoutMs: number; Cwd?: string }): Promise<PlaywrightProcessResult> => ({
            ExitCode: 0,
            Stdout: JSON.stringify({
                stats: { expected: 1, unexpected: 0, skipped: 0, flaky: 0, duration: 500 },
                suites: [{
                    title: 'Smoke',
                    specs: [{
                        title: 'loads query',
                        ok: true,
                        tests: [{ status: 'expected', results: [{ status: 'passed', duration: 500 }] }],
                    }],
                }],
            }),
            Stderr: '',
        }));
        driver.SetSubprocessRunner(runner);

        const result = await driver.Execute(makeContext({
            specPath: 'specs/user-routines.spec.ts',
            configPath: 'e2e/playwright.{{world.layer.appSlug}}.config.ts',
            cwd: '/repo/{{world.layer.appSlug}}',
            project: 'chromium-authenticated',
            worldManifestPath: '/tmp/world-manifest.json',
            baseUrl: 'http://localhost:4200/?user={{world.identities.admin}}',
            env: { QUERY_ID: '{{world.records.world.mj.queries.smoke}}' },
            grep: '{{world.identities.admin.email}}',
            timeoutMs: 15000,
        }));

        expect(result.status).toBe('Passed');
        expect(checkedPaths).toEqual(['/repo/core-mj/specs/user-routines.spec.ts']);
        expect(runner).toHaveBeenCalledTimes(1);
        const [calledCmd, calledArgs, calledOpts] = runner.mock.calls[0];
        expect(calledCmd).toBe('npx');
        expect(calledArgs[0]).toBe('--no-install');
        expect(calledArgs).toContain('--config');
        expect(calledArgs).toContain('e2e/playwright.core-mj.config.ts');
        expect(calledArgs).toContain('chromium-authenticated');
        expect(calledArgs).toContain('admin@world.test');
        expect(calledOpts.Cwd).toBe('/repo/core-mj');
        expect(calledOpts.Env.PW_BASE_URL).toBe('http://localhost:4200/?user=11111111-1111-4111-8111-111111111111');
        expect(calledOpts.Env.QUERY_ID).toBe('22222222-2222-4222-8222-222222222222');
        expect(calledOpts.TimeoutMs).toBe(15000);
    });

    it('fails cleanly on missing spec, missing binary, timeout, and unresolved world variables', async () => {
        const driver = new PlaywrightTestDriver();
        driver.SetPathChecker(() => false);
        const missingSpec = await driver.Execute(makeContext({ specPath: 'e2e/missing.spec.ts' }));
        expect(missingSpec.status).toBe('Failed');
        expect(missingSpec.failureClass).toBe('missing-spec');

        driver.SetPathChecker(() => true);
        driver.SetSubprocessRunner(async () => ({
            ExitCode: null,
            Stdout: '',
            Stderr: 'npx: playwright: command not found',
            ErrorCode: 'ENOENT',
            ErrorMessage: 'spawn npx ENOENT',
        }));
        const missingBin = await driver.Execute(makeContext({ specPath: 'e2e/smoke.spec.ts' }));
        expect(missingBin.status).toBe('Failed');
        expect(missingBin.failureClass).toBe('missing-binary');

        driver.SetSubprocessRunner(async () => ({
            ExitCode: 1,
            Stdout: '',
            Stderr: 'npm error npx canceled due to missing packages and no YES option: ["playwright"]',
        }));
        const npxCanceled = await driver.Execute(makeContext({ specPath: 'e2e/smoke.spec.ts' }));
        expect(npxCanceled.status).toBe('Failed');
        expect(npxCanceled.failureClass).toBe('missing-binary');

        driver.SetSubprocessRunner(async () => ({
            ExitCode: null,
            Stdout: '',
            Stderr: '',
            TimedOut: true,
        }));
        const timedOut = await driver.Execute(makeContext({ specPath: 'e2e/smoke.spec.ts', timeoutMs: 100 }));
        expect(timedOut.status).toBe('Timeout');
        expect(timedOut.failureClass).toBe('timeout');

        driver.SetManifestLoader(async () => SAMPLE_MANIFEST);
        const badVar = await driver.Execute(makeContext({
            specPath: 'e2e/smoke.spec.ts',
            worldManifestPath: '/tmp/world.json',
            grep: '{{world.records.nonexistent}}',
        }));
        expect(badVar.status).toBe('Error');
        expect(badVar.failureClass).toBe('invalid-config');
        expect(badVar.errorMessage).toContain('world.records.nonexistent');
    });

    it('always includes json reporter and treats exit 0 with unparsable stdout as Error', async () => {
        expect(
            BuildPlaywrightArgs({
                SpecPath: 'e2e/specs/omnibar.spec.ts',
                Reporter: 'list',
            })
        ).toEqual([
            'playwright',
            'test',
            'e2e/specs/omnibar.spec.ts',
            '--reporter=list,json',
        ]);

        const driver = new PlaywrightTestDriver();
        driver.SetPathChecker(() => true);
        driver.SetSubprocessRunner(async () => ({
            ExitCode: 0,
            Stdout: 'Running 1 test using 1 worker\n(no json emitted)\n',
            Stderr: '',
        }));
        const unparsable = await driver.Execute(makeContext({ specPath: 'e2e/smoke.spec.ts' }));
        expect(unparsable.status).toBe('Error');
        expect(unparsable.failureClass).toBe('infra-error');
        expect(unparsable.errorMessage).toContain('Unable to parse Playwright JSON output');
    });

    it('parses valid passing JSON report even when stderr contains ENOENT, and only applies stderr missing-binary regex when no report and exit code !== 0', async () => {
        const driver = new PlaywrightTestDriver();
        driver.SetPathChecker(() => true);
        driver.SetSubprocessRunner(async () => ({
            ExitCode: 0,
            Stdout: JSON.stringify({
                stats: { expected: 1, unexpected: 0, skipped: 0, flaky: 0, duration: 250 },
                suites: [{
                    title: 'Smoke',
                    specs: [{
                        title: 'handles noisy stderr',
                        ok: true,
                        tests: [{ status: 'expected', results: [{ status: 'passed', duration: 250 }] }],
                    }],
                }],
            }),
            Stderr: 'console warning: ENOENT: no such file or directory, open optional-cache.json',
        }));
        const passing = await driver.Execute(makeContext({ specPath: 'e2e/smoke.spec.ts' }));
        expect(passing.status).toBe('Passed');
        expect(passing.passedChecks).toBe(1);
        expect(passing.failedChecks).toBe(0);

        driver.SetSubprocessRunner(async () => ({
            ExitCode: 0,
            Stdout: 'no json here',
            Stderr: 'ENOENT: harmless warning',
        }));
        const exit0NoReport = await driver.Execute(makeContext({ specPath: 'e2e/smoke.spec.ts' }));
        expect(exit0NoReport.status).toBe('Error');
        expect(exit0NoReport.failureClass).toBe('infra-error');

        driver.SetSubprocessRunner(async () => ({
            ExitCode: 1,
            Stdout: '',
            Stderr: 'ENOENT: spawn failed',
        }));
        const exit1NoReport = await driver.Execute(makeContext({ specPath: 'e2e/smoke.spec.ts' }));
        expect(exit1NoReport.status).toBe('Failed');
        expect(exit1NoReport.failureClass).toBe('missing-binary');
    });

    it('RunPlaywrightSubprocess forwards SIGINT/SIGTERM to child group, waits for close, removes handlers, and re-raises', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'mj-pw-sigfwd-'));
        tempDirs.push(dir);

        // Normal exit cleans up signal listeners without re-raising
        const noopScript = join(dir, 'noop.mjs');
        await writeFile(noopScript, 'process.exit(0);\n', 'utf8');
        const noopListeners = new Map<NodeJS.Signals, () => void>();
        const noopHooks: PlaywrightSignalHooks = {
            On: vi.fn((sig, handler) => {
                noopListeners.set(sig, handler);
            }),
            Off: vi.fn((sig) => {
                noopListeners.delete(sig);
            }),
            Reraise: vi.fn(),
        };
        const noopRes = await RunPlaywrightSubprocess(process.execPath, [noopScript], {
            Env: { ...process.env },
            TimeoutMs: 5_000,
            SignalHooks: noopHooks,
        });
        expect(noopRes.ExitCode).toBe(0);
        expect(noopListeners.size).toBe(0);
        expect(noopHooks.Reraise).not.toHaveBeenCalled();

        // Graceful SIGTERM teardown drains stderr before re-raising
        const readyFile = join(dir, 'pw-ready');
        const markerFile = join(dir, 'pw-teardown-done');
        const gracefulScript = join(dir, 'pw-graceful.mjs');
        await writeFile(
            gracefulScript,
            [
                "import { writeFileSync } from 'node:fs';",
                "process.on('SIGTERM', () => {",
                '  setTimeout(() => {',
                "    process.stderr.write('pw-graceful-complete\\n');",
                `    writeFileSync(${JSON.stringify(markerFile)}, 'done');`,
                '    process.exit(0);',
                '  }, 400);',
                '});',
                `writeFileSync(${JSON.stringify(readyFile)}, 'ready');`,
                'setInterval(() => {}, 1000);',
            ].join('\n'),
            'utf8',
        );

        const listeners = new Map<NodeJS.Signals, () => void>();
        const events: string[] = [];
        const hooks: PlaywrightSignalHooks = {
            On: vi.fn((sig, handler) => {
                listeners.set(sig, handler);
            }),
            Off: vi.fn((sig) => {
                listeners.delete(sig);
            }),
            Reraise: vi.fn((sig) => {
                events.push(`reraise:${sig}:marker=${existsSync(markerFile)}`);
            }),
        };
        const runPromise = RunPlaywrightSubprocess(process.execPath, [gracefulScript], {
            Env: { ...process.env },
            TimeoutMs: 10_000,
            KillGraceMs: 5_000,
            SignalHooks: hooks,
        });

        const deadline = Date.now() + 5_000;
        while (!existsSync(readyFile) && Date.now() < deadline) {
            await new Promise((r) => setTimeout(r, 25));
        }
        expect(existsSync(readyFile)).toBe(true);

        listeners.get('SIGTERM')!();
        expect(listeners.has('SIGTERM')).toBe(true);
        expect(hooks.Reraise).not.toHaveBeenCalled();

        const res = await runPromise;
        expect(res.ExitCode).toBe(143);
        expect(res.Stderr).toContain('pw-graceful-complete');
        expect(existsSync(markerFile)).toBe(true);
        expect(hooks.Reraise).toHaveBeenCalledTimes(1);
        expect(hooks.Reraise).toHaveBeenCalledWith('SIGTERM');
        expect(events).toEqual(['reraise:SIGTERM:marker=true']);
        expect(listeners.size).toBe(0);

        // Child ignoring SIGTERM gets escalated to SIGKILL after KillGraceMs and handlers are removed
        const stubbornReady = join(dir, 'pw-stubborn-ready');
        const stubbornScript = join(dir, 'pw-stubborn.mjs');
        await writeFile(
            stubbornScript,
            [
                "import { writeFileSync } from 'node:fs';",
                "process.on('SIGTERM', () => {});",
                `writeFileSync(${JSON.stringify(stubbornReady)}, 'ready');`,
                'setInterval(() => {}, 1000);',
            ].join('\n'),
            'utf8',
        );

        const stubbornListeners = new Map<NodeJS.Signals, () => void>();
        const stubbornHooks: PlaywrightSignalHooks = {
            On: vi.fn((sig, handler) => {
                stubbornListeners.set(sig, handler);
            }),
            Off: vi.fn((sig) => {
                stubbornListeners.delete(sig);
            }),
            Reraise: vi.fn(),
        };
        const stubbornPromise = RunPlaywrightSubprocess(process.execPath, [stubbornScript], {
            Env: { ...process.env },
            TimeoutMs: 10_000,
            KillGraceMs: 250,
            SignalHooks: stubbornHooks,
        });

        const stubbornDeadline = Date.now() + 5_000;
        while (!existsSync(stubbornReady) && Date.now() < stubbornDeadline) {
            await new Promise((r) => setTimeout(r, 25));
        }
        expect(existsSync(stubbornReady)).toBe(true);

        stubbornListeners.get('SIGTERM')!();
        const stubbornRes = await stubbornPromise;
        expect(stubbornRes.ExitCode).toBe(143);
        expect(stubbornHooks.Reraise).toHaveBeenCalledTimes(1);
        expect(stubbornHooks.Reraise).toHaveBeenCalledWith('SIGTERM');
        expect(stubbornListeners.size).toBe(0);
    }, 15_000);

    it('classifies ERR_CHILD_PROCESS_STDIO_MAXBUFFER before timeout and kills detached process group on timeout', async () => {
        const driver = new PlaywrightTestDriver();
        driver.SetPathChecker(() => true);
        driver.SetSubprocessRunner(async () => ({
            ExitCode: null,
            Stdout: '',
            Stderr: '',
            TimedOut: true,
            ErrorCode: 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER',
            ErrorMessage: 'stdout maxBuffer length exceeded',
        }));
        const overflow = await driver.Execute(makeContext({ specPath: 'e2e/smoke.spec.ts', timeoutMs: 1000 }));
        expect(overflow.status).toBe('Error');
        expect(overflow.failureClass).toBe('infra-error');
        expect(overflow.errorMessage).toContain('maxBuffer');

        const dir = await mkdtemp(join(tmpdir(), 'mj-pw-driver-'));
        tempDirs.push(dir);

        // Real subprocess exceeding MaxBufferBytes reports ERR_CHILD_PROCESS_STDIO_MAXBUFFER, not TimedOut
        const floodScript = join(dir, 'flood.mjs');
        await writeFile(floodScript, "process.stdout.write('x'.repeat(64 * 1024));\n", 'utf8');
        const floodRes = await RunPlaywrightSubprocess(process.execPath, [floodScript], {
            Env: { ...process.env },
            TimeoutMs: 5_000,
            MaxBufferBytes: 1024,
            KillGraceMs: 200,
        });
        expect(floodRes.ErrorCode).toBe('ERR_CHILD_PROCESS_STDIO_MAXBUFFER');
        expect(floodRes.TimedOut).toBe(false);

        // Real subprocess spawning a grandchild gets entire process group killed on timeout
        const childPidFile = join(dir, 'grandchild.pid');
        const spawnScript = join(dir, 'spawn-grandchild.mjs');
        await writeFile(
            spawnScript,
            [
                "import { spawn } from 'node:child_process';",
                "import { writeFileSync } from 'node:fs';",
                "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });",
                `writeFileSync(${JSON.stringify(childPidFile)}, String(child.pid));`,
                'setInterval(() => {}, 1000);',
            ].join('\n'),
            'utf8',
        );
        const timeoutRes = await RunPlaywrightSubprocess(process.execPath, [spawnScript], {
            Env: { ...process.env },
            TimeoutMs: 400,
            KillGraceMs: 200,
        });
        expect(timeoutRes.TimedOut).toBe(true);
        expect(existsSync(childPidFile)).toBe(true);
        const grandchildPid = Number.parseInt((await readFile(childPidFile, 'utf8')).trim(), 10);
        await new Promise((r) => setTimeout(r, 150));
        let alive = true;
        try {
            process.kill(grandchildPid, 0);
        } catch {
            alive = false;
        }
        if (alive) {
            try {
                process.kill(grandchildPid, 'SIGKILL');
            } catch {
                // ignore
            }
        }
        expect(alive).toBe(false);
    });

    it('fails closed when exit 0 reports 0 executed and 0 skipped tests', async () => {
        const driver = new PlaywrightTestDriver();
        driver.SetPathChecker(() => true);
        driver.SetSubprocessRunner(async () => ({
            ExitCode: 0,
            Stdout: JSON.stringify({
                stats: { expected: 0, unexpected: 0, skipped: 0, flaky: 0, duration: 10 },
                suites: [],
            }),
            Stderr: '',
        }));

        const result = await driver.Execute(makeContext({ specPath: 'e2e/smoke.spec.ts', grep: 'no-such-test' }));
        expect(result.status).toBe('Failed');
        expect(result.failureClass).toBe('empty-run');
        expect(result.passedChecks).toBe(0);
        expect(result.totalChecks).toBe(0);
        expect(result.skippedChecks).toBe(0);
        expect(result.score).toBe(0);
        expect(result.errorMessage).toContain('0 executed and 0 skipped');
    });

    it('fails on unallowlisted skips in strict/certification/LTS mode and reports honest counts', async () => {
        const driver = new PlaywrightTestDriver();
        driver.SetPathChecker(() => true);
        driver.SetSubprocessRunner(async () => ({
            ExitCode: 0,
            Stdout: JSON.stringify({
                stats: { expected: 1, unexpected: 0, skipped: 1, flaky: 0, duration: 300 },
                suites: [{
                    title: 'Suite',
                    specs: [
                        {
                            title: 'runs check',
                            ok: true,
                            tests: [{ status: 'expected', results: [{ status: 'passed', duration: 300 }] }],
                        },
                        {
                            title: 'env gated check',
                            ok: true,
                            tests: [{ status: 'skipped', results: [{ status: 'skipped', duration: 0 }] }],
                        },
                    ],
                }],
            }),
            Stderr: '',
        }));

        for (const modeConfig of [
            { requireAllExecuted: true },
            { certificationMode: true },
            { tier: 'lts' },
        ]) {
            const failed = await driver.Execute(makeContext({ specPath: 'e2e/smoke.spec.ts', ...modeConfig }));
            expect(failed.status).toBe('Failed');
            expect(failed.failureClass).toBe('unallowlisted-skip');
            expect(failed.passedChecks).toBe(1);
            expect(failed.skippedChecks).toBe(1);
            expect(failed.totalChecks).toBe(1);
            expect(failed.oracleResults.find(o => o.oracleType.includes('env gated check'))?.passed).toBe(false);
            expect(failed.errorMessage).toContain('Suite > env gated check');
        }

        // Allowlisted skip passes cleanly with honest passed/skipped counts
        const allowed = await driver.Execute(makeContext({
            specPath: 'e2e/smoke.spec.ts',
            tier: 'lts',
            allowedSkippedTitles: ['Suite > env gated check'],
        }));
        expect(allowed.status).toBe('Passed');
        expect(allowed.passedChecks).toBe(1);
        expect(allowed.skippedChecks).toBe(1);
        expect(allowed.totalChecks).toBe(1);
        expect(allowed.oracleResults.find(o => o.oracleType.includes('env gated check'))?.passed).toBe(false);
    });

    it('fails stats-only unnamed skips in strict mode even when an allowlist is configured', async () => {
        const driver = new PlaywrightTestDriver();
        driver.SetPathChecker(() => true);
        driver.SetSubprocessRunner(async () => ({
            ExitCode: 0,
            Stdout: JSON.stringify({
                stats: { expected: 1, unexpected: 0, skipped: 1, flaky: 0, duration: 100 },
                suites: [],
            }),
            Stderr: '',
        }));

        const result = await driver.Execute(makeContext({
            specPath: 'e2e/smoke.spec.ts',
            certificationMode: true,
            allowedSkippedTitles: ['Suite > known skip'],
        }));
        expect(result.status).toBe('Failed');
        expect(result.failureClass).toBe('unallowlisted-skip');
        expect(result.skippedChecks).toBe(1);
    });

    it('fails when flaky tests exceed MaxFlakyTests and reports FlakyCount accurately', async () => {
        const driver = new PlaywrightTestDriver();
        driver.SetPathChecker(() => true);
        driver.SetSubprocessRunner(async () => ({
            ExitCode: 0,
            Stdout: JSON.stringify({
                stats: { expected: 1, unexpected: 0, skipped: 0, flaky: 1, duration: 500 },
                suites: [{
                    title: 'Suite',
                    specs: [
                        {
                            title: 'stable check',
                            ok: true,
                            tests: [{ status: 'expected', results: [{ status: 'passed', duration: 200 }] }],
                        },
                        {
                            title: 'flaky check',
                            ok: true,
                            tests: [{
                                status: 'flaky',
                                results: [
                                    { status: 'failed', duration: 100 },
                                    { status: 'passed', duration: 200 },
                                ],
                            }],
                        },
                    ],
                }],
            }),
            Stderr: '',
        }));

        // Default fails closed (MaxFlakyTests defaults to 0)
        const defaultFail = await driver.Execute(makeContext({ specPath: 'e2e/smoke.spec.ts' }));
        expect(defaultFail.status).toBe('Failed');
        expect(defaultFail.failureClass).toBe('flaky-limit-exceeded');
        expect(defaultFail.passedChecks).toBe(1);
        expect(defaultFail.totalChecks).toBe(2);
        expect((defaultFail.actualOutput as Record<string, unknown>).FlakyCount).toBe(1);
        expect((defaultFail.actualOutput as Record<string, unknown>).flakyCount).toBe(1);
        expect(defaultFail.errorMessage).toContain('Suite > flaky check');

        // Explicit MaxFlakyTests cap allows the run while still reporting FlakyCount honestly
        const allowed = await driver.Execute(makeContext({
            specPath: 'e2e/smoke.spec.ts',
            maxFlakyTests: 1,
        }));
        expect(allowed.status).toBe('Passed');
        expect(allowed.passedChecks).toBe(1);
        expect(allowed.totalChecks).toBe(2);
        expect(allowed.score).toBe(0.5);
        expect((allowed.actualOutput as Record<string, unknown>).FlakyCount).toBe(1);
    });

    it('reports Skipped (never Passed) when all tests are allowlisted skips', async () => {
        const driver = new PlaywrightTestDriver();
        driver.SetPathChecker(() => true);
        driver.SetSubprocessRunner(async () => ({
            ExitCode: 0,
            Stdout: JSON.stringify({
                stats: { expected: 0, unexpected: 0, skipped: 1, flaky: 0, duration: 50 },
                suites: [{
                    title: 'Suite',
                    specs: [{
                        title: 'only skipped',
                        ok: true,
                        tests: [{ status: 'skipped', results: [{ status: 'skipped', duration: 0 }] }],
                    }],
                }],
            }),
            Stderr: '',
        }));

        const result = await driver.Execute(makeContext({
            specPath: 'e2e/smoke.spec.ts',
            certificationMode: true,
            allowedSkippedTitles: ['Suite > only skipped'],
        }));
        expect(result.status).toBe('Skipped');
        expect(result.passedChecks).toBe(0);
        expect(result.skippedChecks).toBe(1);
        expect(result.totalChecks).toBe(0);
    });

    it('validates AllowSkipped, AllowedSkippedTitles, RequireAllExecuted, CertificationMode, Tier, and MaxFlakyTests', async () => {
        const driver = new PlaywrightTestDriver();
        const makeTest = (config: Record<string, unknown>): MJTestEntity => ({
            ID: 'test-pw-validate',
            Name: 'Validate PW',
            Configuration: JSON.stringify(config),
            InputDefinition: '{}',
            ExpectedOutcomes: '{}',
            MaxExecutionTimeMS: 60000,
        }) as Partial<MJTestEntity> as MJTestEntity;

        const invalid = await driver.Validate(makeTest({
            specPath: 'e2e/smoke.spec.ts',
            allowSkipped: 'yes',
            allowedSkippedTitles: [123],
            requireAllExecuted: 'true',
            certificationMode: 1,
            tier: 42,
            maxFlakyTests: -1,
        }));
        expect(invalid.valid).toBe(false);
        expect(invalid.errors.map(e => e.field)).toEqual(expect.arrayContaining([
            'Configuration.allowSkipped',
            'Configuration.allowedSkippedTitles',
            'Configuration.requireAllExecuted',
            'Configuration.certificationMode',
            'Configuration.tier',
            'Configuration.maxFlakyTests',
        ]));

        const valid = await driver.Validate(makeTest({
            specPath: 'e2e/smoke.spec.ts',
            allowSkipped: false,
            allowedSkippedTitles: ['Suite > spec'],
            requireAllExecuted: true,
            certificationMode: true,
            tier: 'lts',
            maxFlakyTests: 0,
        }));
        expect(valid.valid).toBe(true);
    });

    it('rejects mistyped strict-mode Configuration fields in Execute() before spawning any subprocess', async () => {
        const driver = new PlaywrightTestDriver();
        driver.SetPathChecker(() => true);
        const runner = vi.fn(async (): Promise<PlaywrightProcessResult> => ({
            ExitCode: 0,
            Stdout: JSON.stringify({
                stats: { expected: 1, unexpected: 0, skipped: 1, flaky: 1, duration: 100 },
                suites: [],
            }),
            Stderr: '',
        }));
        driver.SetSubprocessRunner(runner);

        const invalidConfigs: Array<{ label: string; config: Record<string, unknown>; expectedFieldMessage: string }> = [
            {
                label: 'certificationMode string',
                config: { specPath: 'e2e/smoke.spec.ts', certificationMode: 'true' },
                expectedFieldMessage: 'Configuration.certificationMode',
            },
            {
                label: 'requireAllExecuted string',
                config: { specPath: 'e2e/smoke.spec.ts', requireAllExecuted: 'true' },
                expectedFieldMessage: 'Configuration.requireAllExecuted',
            },
            {
                label: 'allowSkipped string',
                config: { specPath: 'e2e/smoke.spec.ts', certificationMode: true, allowSkipped: 'false' },
                expectedFieldMessage: 'Configuration.allowSkipped',
            },
            {
                label: 'maxFlakyTests string',
                config: { specPath: 'e2e/smoke.spec.ts', maxFlakyTests: 'none' },
                expectedFieldMessage: 'Configuration.maxFlakyTests',
            },
            {
                label: 'tier non-string',
                config: { specPath: 'e2e/smoke.spec.ts', tier: 123 },
                expectedFieldMessage: 'Configuration.tier',
            },
        ];

        for (const testCase of invalidConfigs) {
            const result = await driver.Execute(makeContext(testCase.config));
            expect(result.status, testCase.label).toBe('Error');
            expect(result.status, testCase.label).not.toBe('Passed');
            expect(result.failureClass, testCase.label).toBe('invalid-config');
            expect(result.errorMessage, testCase.label).toContain(testCase.expectedFieldMessage);
        }
        expect(runner).not.toHaveBeenCalled();
    });
});
