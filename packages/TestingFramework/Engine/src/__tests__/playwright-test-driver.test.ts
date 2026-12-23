import { describe, it, expect, vi } from 'vitest';
import { MJGlobal } from '@memberjunction/global';
import type { MJTestEntity, MJTestRunEntity } from '@memberjunction/core-entities';
import type { UserInfo } from '@memberjunction/core';
import { BaseTestDriver } from '../drivers/BaseTestDriver';
import {
    BuildPlaywrightArgs,
    ParsePlaywrightJsonReport,
    PlaywrightTestDriver,
    type PlaywrightProcessResult,
} from '../drivers/PlaywrightTestDriver';
import type { DriverExecutionContext, IOracle } from '../types';
import { WORLD_MANIFEST_SCHEMA_VERSION, type WorldManifest } from '../world-manifest';

const SAMPLE_MANIFEST: WorldManifest = {
    SchemaVersion: WORLD_MANIFEST_SCHEMA_VERSION,
    Layer: {
        AppSlug: 'core-mj',
        Version: '6.3.0-edge.7',
        GitSha: 'abc1234',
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
        expect(report?.Passed).toBe(2);
        expect(report?.Failed).toBe(1);
        expect(report?.Flaky).toBe(1);
        expect(report?.Skipped).toBe(1);
        expect(report?.DurationMs).toBe(1234);
        expect(report?.Outputs).toHaveLength(1);
        expect(report?.Outputs[0].metadata?.filePath).toBe('/tmp/fail.png');
        expect(report?.Outputs[0].outputTypeName).toBe('Screenshot');
        expect(report?.OracleResults.find(o => o.oracleType.includes('saves view'))?.message).toBe('Expected button to be visible');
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
});
