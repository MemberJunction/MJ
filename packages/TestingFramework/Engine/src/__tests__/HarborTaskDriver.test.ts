import { describe, it, expect, vi } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { UserInfo } from '@memberjunction/core';
import type { MJTestEntity, MJTestRunEntity, MJTestRunEntity_ITestRunConfiguration } from '@memberjunction/core-entities';
import type {
    HarnessProcess,
    HarnessProcessSpec,
    ISandboxProvider,
    SandboxConfig,
    SandboxFinalizeOutcome,
    SandboxHandle,
    WorkspaceKey,
} from '@memberjunction/ai-agent-harness';
import { HarborTaskDriver, type HarborTaskDriverConfig, type HarborTaskInputDefinition } from '../drivers/HarborTaskDriver';
import type { DriverExecutionContext } from '../types';

const PINNED_IMAGE = 'ghcr.io/memberjunction/harbor-base@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TASK_DIGEST = 'sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

interface RecordedProvision {
    Key: WorkspaceKey;
    Config: SandboxConfig;
    ActorName: string;
}

interface RecordedFinalize {
    ActorName: string;
    Outcome: SandboxFinalizeOutcome;
}

interface FakeProcessScript {
    Stdout?: string[];
    Stderr?: string[];
    ExitCode?: number | null;
    HangMs?: number;
    ThrowOnRun?: Error;
}

interface FakeSubstrateHarness {
    Provider: ISandboxProvider;
    Provisions: RecordedProvision[];
    Finalizes: RecordedFinalize[];
    ExecutedSpecs: Array<{ ActorName: string; Spec: HarnessProcessSpec }>;
    KilledActors: string[];
}

async function* linesOf(lines: string[]): AsyncIterable<string> {
    for (const line of lines) {
        yield line;
    }
}

function createFakeProcess(
    actorName: string,
    script: FakeProcessScript,
    killedActors: string[],
): HarnessProcess {
    if (script.ThrowOnRun) {
        throw script.ThrowOnRun;
    }
    let resolveExit!: (code: number | null) => void;
    const exitCodePromise = new Promise<number | null>((resolve) => {
        resolveExit = resolve;
    });

    let killed = false;
    let hangTimer: ReturnType<typeof setTimeout> | null = null;
    if (script.HangMs && script.HangMs > 0) {
        hangTimer = setTimeout(() => {
            if (!killed) {
                resolveExit(script.ExitCode ?? 0);
            }
        }, script.HangMs);
        if (typeof hangTimer.unref === 'function') {
            hangTimer.unref();
        }
    } else {
        resolveExit(script.ExitCode ?? 0);
    }

    const stdout: AsyncIterable<string> = script.HangMs && script.HangMs > 0
        ? {
              async *[Symbol.asyncIterator](): AsyncIterator<string> {
                  for (const line of script.Stdout ?? []) {
                      yield line;
                  }
                  await exitCodePromise;
              },
          }
        : linesOf(script.Stdout ?? []);

    return {
        Stdout: stdout,
        Stderr: linesOf(script.Stderr ?? []),
        ExitCode: exitCodePromise,
        Kill: () => {
            killed = true;
            killedActors.push(actorName);
            if (hangTimer) {
                clearTimeout(hangTimer);
                hangTimer = null;
            }
            resolveExit(null);
        },
    };
}

function createFakeSubstrateProvider(options?: {
    ProviderName?: ISandboxProvider['Name'];
    HandleProvider?: SandboxHandle['Provider'];
    ForceSameActorName?: string;
    ThrowOnProvisionAt?: number;
    ThrowOnFinalize?: Error;
    ScriptFor?: (actorName: string, spec: HarnessProcessSpec, callIndex: number) => FakeProcessScript;
}): FakeSubstrateHarness {
    const provisions: RecordedProvision[] = [];
    const finalizes: RecordedFinalize[] = [];
    const executedSpecs: Array<{ ActorName: string; Spec: HarnessProcessSpec }> = [];
    const killedActors: string[] = [];

    const provider: ISandboxProvider = {
        Name: options?.ProviderName ?? 'substrate',
        Provision: vi.fn(async (key: WorkspaceKey, config: SandboxConfig): Promise<SandboxHandle> => {
            const idx = provisions.length;
            if (options?.ThrowOnProvisionAt === idx) {
                throw new Error('Substrate control plane unavailable');
            }
            const actorName = options?.ForceSameActorName ?? `actor-${idx}-${key.Scope}`;
            provisions.push({ Key: key, Config: config, ActorName: actorName });
            return {
                Provider: options?.HandleProvider ?? 'substrate',
                WorkspacePath: '/workspace',
                Key: key,
                Ephemeral: true,
                CleanupToken: JSON.stringify({ atespace: 'mj-eval', actorName }),
                Executor: {
                    Run: (spec: HarnessProcessSpec): HarnessProcess => {
                        const callIndex = executedSpecs.length;
                        executedSpecs.push({ ActorName: actorName, Spec: spec });
                        const script = options?.ScriptFor
                            ? options.ScriptFor(actorName, spec, callIndex)
                            : { ExitCode: 0, Stdout: [] };
                        return createFakeProcess(actorName, script, killedActors);
                    },
                },
            };
        }),
        Finalize: vi.fn(async (handle: SandboxHandle, outcome: SandboxFinalizeOutcome): Promise<void> => {
            const token = handle.CleanupToken ? (JSON.parse(handle.CleanupToken) as { actorName?: string }) : {};
            finalizes.push({ ActorName: token.actorName ?? 'unknown', Outcome: outcome });
            if (options?.ThrowOnFinalize) {
                throw options.ThrowOnFinalize;
            }
        }),
    };

    return {
        Provider: provider,
        Provisions: provisions,
        Finalizes: finalizes,
        ExecutedSpecs: executedSpecs,
        KilledActors: killedActors,
    };
}

function makeTestContext(options?: {
    Input?: HarborTaskInputDefinition;
    Config?: HarborTaskDriverConfig;
    TestConfigObject?: MJTestEntity['ConfigurationObject'];
    MaxExecutionTimeMS?: number | null;
    InitialRunConfig?: MJTestRunEntity_ITestRunConfiguration | null;
}): { Context: DriverExecutionContext; TestRun: { ID: string; ConfigurationObject: MJTestRunEntity_ITestRunConfiguration | null } } {
    const input: HarborTaskInputDefinition = options?.Input ?? {
        harborTaskId: 'math-check-01',
        taskDigestSha256: TASK_DIGEST,
        instructionMarkdown: 'Solve the task deterministically.',
        sandboxPolicy: {
            Provider: 'Substrate',
            Image: PINNED_IMAGE,
            NetworkPolicy: 'none',
            SeparateVerifier: true,
            AllowLocalFallback: false,
        },
        verifier: {
            Entrypoint: 'tests/test.sh',
            RewardPath: 'logs/verifier/reward.json',
        },
    };
    const config: HarborTaskDriverConfig = options?.Config ?? {};
    const testRecord = {
        ID: 'TEST-HARBOR-001',
        Name: 'Harbor Test',
        InputDefinition: JSON.stringify(input),
        Configuration: JSON.stringify(config),
        ConfigurationObject: options?.TestConfigObject ?? null,
        MaxExecutionTimeMS: options?.MaxExecutionTimeMS ?? null,
    } as unknown as MJTestEntity;

    const testRun = {
        ID: 'RUN-HARBOR-001',
        ConfigurationObject: options?.InitialRunConfig ?? null,
    };

    const context: DriverExecutionContext = {
        test: testRecord,
        testRun: testRun as unknown as MJTestRunEntity,
        contextUser: { ID: 'USER-001', Name: 'Eval Runner', Email: 'eval@example.com' } as unknown as UserInfo,
        options: {},
        oracleRegistry: new Map(),
    };
    return { Context: context, TestRun: testRun };
}

describe('HarborTaskDriver', () => {
    it('executes a valid pinned task across separate agent and verifier Substrate sandboxes and parses reward.json', async () => {
        const events: string[] = [];
        const harness = createFakeSubstrateProvider({
            ScriptFor: (actorName, spec) => {
                events.push(`exec:${actorName}:${spec.Environment.HARBOR_PHASE}`);
                if (spec.Environment.HARBOR_PHASE === 'verifier') {
                    return {
                        ExitCode: 0,
                        Stdout: [
                            JSON.stringify({
                                aggregate: 1,
                                passed: true,
                                subscores: { unit: 1, lint: 1 },
                                taskId: 'math-check-01',
                                sandboxProvider: 'Substrate',
                                networkPolicy: 'none',
                            }),
                        ],
                    };
                }
                return { ExitCode: 0, Stdout: ['agent-complete'] };
            },
        });
        const driver = new HarborTaskDriver({ SandboxProvider: harness.Provider });
        const { Context, TestRun } = makeTestContext({
            Config: { sourceSnapshotTag: 'snap-base-v1', timeoutSec: 60 },
        });

        const result = await driver.Execute(Context);

        expect(result.status).toBe('Passed');
        expect(result.score).toBe(1);
        expect(result.passedChecks).toBe(1);
        expect(result.failedChecks).toBe(0);
        expect(result.targetType).toBe('HarborTask');
        expect(result.targetLogId).toBe('math-check-01');
        expect(result.oracleResults).toHaveLength(1);
        expect(result.oracleResults[0].oracleType).toBe('harbor-reward');
        expect(result.outputs).toHaveLength(1);
        expect(result.outputs?.[0].outputTypeName).toBe('Data');
        expect(result.outputs?.[0].name).toBe('HarborReward');

        expect(harness.Provisions).toHaveLength(2);
        const [agentProv, verifierProv] = harness.Provisions;
        expect(agentProv.ActorName).not.toBe(verifierProv.ActorName);
        expect(agentProv.Key.Scope).toBe('run');
        expect(verifierProv.Key.Scope).toBe('run');
        expect(agentProv.Key.RunId).not.toBe(verifierProv.Key.RunId);
        expect(agentProv.Config.NetworkPolicy).toBe('none');
        expect(verifierProv.Config.NetworkPolicy).toBe('none');
        expect(agentProv.Config.Image).toBe(PINNED_IMAGE);
        expect(verifierProv.Config.Image).toBe(PINNED_IMAGE);
        expect(agentProv.Config.SourceSnapshotTag).toBe('snap-base-v1');
        expect(verifierProv.Config.SourceSnapshotTag).toBeUndefined();
        expect(agentProv.Config.ReadOnlyRoot).toBe(true);
        expect(agentProv.Config.DropCapabilities).toBe(true);
        expect(verifierProv.Config.ReadOnlyRoot).toBe(true);
        expect(verifierProv.Config.DropCapabilities).toBe(true);

        expect(harness.Finalizes).toEqual([
            { ActorName: agentProv.ActorName, Outcome: 'success' },
            { ActorName: verifierProv.ActorName, Outcome: 'success' },
        ]);
        expect(TestRun.ConfigurationObject?.sandbox).toEqual({
            provider: 'Substrate',
            actorName: agentProv.ActorName,
            sourceSnapshotTag: 'snap-base-v1',
            imageDigest: PINNED_IMAGE,
            networkPolicy: 'none',
        });
        expect(TestRun.ConfigurationObject?.sourceAttribution?.origin).toBe('HarborImport');
        expect(events).toEqual([
            `exec:${agentProv.ActorName}:agent`,
            `exec:${verifierProv.ActorName}:verifier`,
        ]);
    });

    it('reads reward.txt via verifier sandbox cat fallback when stdout is not a reward payload', async () => {
        const harness = createFakeSubstrateProvider({
            ScriptFor: (_actor, spec) => {
                if (spec.Environment.HARBOR_PHASE === 'verifier') {
                    return { ExitCode: 0, Stdout: ['running tests...'] };
                }
                if (spec.Environment.HARBOR_PHASE === 'verifier-reward-read') {
                    return { ExitCode: 0, Stdout: ['unit=1.0', 'style=0.5'] };
                }
                return { ExitCode: 0, Stdout: ['ok'] };
            },
        });
        const driver = new HarborTaskDriver({ SandboxProvider: harness.Provider });
        const { Context } = makeTestContext({
            Config: { rewardPath: 'logs/verifier/reward.txt', passThreshold: 0.7 },
        });

        const result = await driver.Execute(Context);

        expect(result.status).toBe('Passed');
        expect(result.score).toBe(0.75);
        expect(harness.ExecutedSpecs[2].Spec.Command).toBe('cat');
        expect(harness.ExecutedSpecs[2].Spec.Args).toEqual(['/workspace/logs/verifier/reward.txt']);
    });

    it('rejects any task or config requesting network egress before provisioning', async () => {
        const cases: Array<{ Label: string; Input?: HarborTaskInputDefinition; Config?: HarborTaskDriverConfig }> = [
            {
                Label: 'sandboxPolicy.NetworkPolicy=allow',
                Input: {
                    harborTaskId: 'net-allow',
                    taskDigestSha256: TASK_DIGEST,
                    sandboxPolicy: { Provider: 'Substrate', Image: PINNED_IMAGE, NetworkPolicy: 'allow' },
                },
            },
            {
                Label: 'sandboxPolicy.NetworkPolicy=restricted',
                Input: {
                    harborTaskId: 'net-restricted',
                    taskDigestSha256: TASK_DIGEST,
                    sandboxPolicy: { Provider: 'Substrate', Image: PINNED_IMAGE, NetworkPolicy: 'restricted' },
                },
            },
            {
                Label: 'agent.network_mode=public',
                Input: {
                    harborTaskId: 'agent-public',
                    taskDigestSha256: TASK_DIGEST,
                    sandboxPolicy: { Provider: 'Substrate', Image: PINNED_IMAGE, NetworkPolicy: 'none' },
                    agent: { network_mode: 'public' },
                },
            },
            {
                Label: 'verifier.network_mode=allowlist',
                Input: {
                    harborTaskId: 'verifier-allowlist',
                    taskDigestSha256: TASK_DIGEST,
                    sandboxPolicy: { Provider: 'Substrate', Image: PINNED_IMAGE, NetworkPolicy: 'none' },
                    verifier: { network_mode: 'allowlist' },
                },
            },
            {
                Label: 'environment.allow_internet=true',
                Input: {
                    harborTaskId: 'env-internet',
                    taskDigestSha256: TASK_DIGEST,
                    sandboxPolicy: { Provider: 'Substrate', Image: PINNED_IMAGE, NetworkPolicy: 'none' },
                    environment: { allow_internet: true },
                },
            },
            {
                Label: 'config.networkPolicy=mcp-only',
                Config: { networkPolicy: 'mcp-only' },
            },
            {
                Label: 'config.substrate.allowedHosts non-empty',
                Config: { substrate: { allowedHosts: ['example.com'] } },
            },
            {
                Label: 'config.substrate.mcpServerHost set',
                Config: { substrate: { mcpServerHost: 'mcp.internal' } },
            },
        ];

        for (const testCase of cases) {
            const harness = createFakeSubstrateProvider();
            const driver = new HarborTaskDriver({ SandboxProvider: harness.Provider });
            const { Context } = makeTestContext({ Input: testCase.Input, Config: testCase.Config });
            const result = await driver.Execute(Context);
            expect(result.status, testCase.Label).toBe('Error');
            expect(result.failureClass, testCase.Label).toBe('isolation-policy');
            expect(harness.Provisions, testCase.Label).toHaveLength(0);
        }
    });

    it('rejects mutable or unpinned image references before provisioning', async () => {
        const badImages = [
            'ubuntu:latest',
            'ghcr.io/memberjunction/harbor-base:24.04',
            'ghcr.io/memberjunction/harbor-base@sha256:deadbeef',
            'ghcr.io/memberjunction/harbor-base@sha256:0123456789ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef',
            'ubuntu:latest; rm -rf /',
            '',
        ];
        for (const image of badImages) {
            const harness = createFakeSubstrateProvider();
            const driver = new HarborTaskDriver({ SandboxProvider: harness.Provider });
            const { Context } = makeTestContext({
                Input: {
                    harborTaskId: 'bad-img',
                    taskDigestSha256: TASK_DIGEST,
                    sandboxPolicy: { Provider: 'Substrate', Image: image, NetworkPolicy: 'none' },
                },
            });
            const result = await driver.Execute(Context);
            expect(result.status, image || '(empty)').toBe('Error');
            expect(result.failureClass, image || '(empty)').toBe('isolation-policy');
            expect(harness.Provisions, image || '(empty)').toHaveLength(0);
        }
    });

    it('rejects host bind mounts, volumes, and attach workspace modes before provisioning', async () => {
        const cases: Array<{ Label: string; Input?: HarborTaskInputDefinition; Config?: HarborTaskDriverConfig }> = [
            { Label: 'config.hostMounts', Config: { hostMounts: ['/etc:/mnt/etc'] } },
            { Label: 'config.bindMounts', Config: { bindMounts: ['/tmp:/tmp'] } },
            { Label: 'config.volumes', Config: { volumes: ['/var/run/docker.sock:/var/run/docker.sock'] } },
            { Label: 'config.mounts', Config: { mounts: [{ source: '/', target: '/host' }] } },
            { Label: 'config.workspace.mode=attach', Config: { workspace: { mode: 'attach', path: '/repo' } } },
            { Label: 'input.workspace.additionalDirectories', Input: { harborTaskId: 'ws-add', taskDigestSha256: TASK_DIGEST, sandboxPolicy: { Provider: 'Substrate', Image: PINNED_IMAGE, NetworkPolicy: 'none' }, workspace: { additionalDirectories: ['/etc'] } } },
            { Label: 'config.resolvedWorkspacePath', Config: { resolvedWorkspacePath: '/host/path' } },
        ];
        for (const testCase of cases) {
            const harness = createFakeSubstrateProvider();
            const driver = new HarborTaskDriver({ SandboxProvider: harness.Provider });
            const { Context } = makeTestContext({ Input: testCase.Input, Config: testCase.Config });
            const result = await driver.Execute(Context);
            expect(result.status, testCase.Label).toBe('Error');
            expect(result.failureClass, testCase.Label).toBe('isolation-policy');
            expect(harness.Provisions, testCase.Label).toHaveLength(0);
        }
    });

    it('rejects privileged flags, capability additions, unsafe securityOpt, and host namespaces', async () => {
        const cases: Array<{ Label: string; Config: HarborTaskDriverConfig }> = [
            { Label: 'privileged', Config: { privileged: true } },
            { Label: 'capAdd', Config: { capAdd: ['SYS_ADMIN'] } },
            { Label: 'seccomp:unconfined', Config: { securityOpt: ['seccomp:unconfined'] } },
            { Label: 'hostNetwork', Config: { hostNetwork: true } },
            { Label: 'networkMode=host', Config: { networkMode: 'host' } },
            { Label: 'hostPid', Config: { hostPid: true } },
            { Label: 'pidMode=host', Config: { pidMode: 'host' } },
            { Label: 'hostIpc', Config: { hostIpc: true } },
            { Label: 'ipcMode=host', Config: { ipcMode: 'host' } },
            { Label: 'allowRoot', Config: { allowRoot: true } },
            { Label: 'allowLocalFallback', Config: { allowLocalFallback: true } },
            { Label: 'separateVerifier=false', Config: { separateVerifier: false } },
        ];
        for (const testCase of cases) {
            const harness = createFakeSubstrateProvider();
            const driver = new HarborTaskDriver({ SandboxProvider: harness.Provider });
            const { Context } = makeTestContext({ Config: testCase.Config });
            const result = await driver.Execute(Context);
            expect(result.status, testCase.Label).toBe('Error');
            expect(result.failureClass, testCase.Label).toBe('isolation-policy');
            expect(harness.Provisions, testCase.Label).toHaveLength(0);
        }
    });

    it('returns explicit infrastructure error with zero local fallback when Substrate is unconfigured or non-Substrate', async () => {
        const unconfiguredDriver = new HarborTaskDriver({ EnvSource: {} });
        const { Context } = makeTestContext();
        const missingResult = await unconfiguredDriver.Execute(Context);
        expect(missingResult.status).toBe('Error');
        expect(missingResult.failureClass).toBe('infrastructure');
        expect(missingResult.errorMessage).toMatch(/SubstrateSandboxProvider is not configured/i);

        const localHarness = createFakeSubstrateProvider({ ProviderName: 'local' });
        const localDriver = new HarborTaskDriver({ SandboxProvider: localHarness.Provider });
        const localResult = await localDriver.Execute(makeTestContext().Context);
        expect(localResult.status).toBe('Error');
        expect(localResult.failureClass).toBe('infrastructure');
        expect(localHarness.Provisions).toHaveLength(0);

        const spoofedHandleHarness = createFakeSubstrateProvider({
            ProviderName: 'substrate',
            HandleProvider: 'docker',
        });
        const spoofedDriver = new HarborTaskDriver({ SandboxProvider: spoofedHandleHarness.Provider });
        const spoofedResult = await spoofedDriver.Execute(makeTestContext().Context);
        expect(spoofedResult.status).toBe('Error');
        expect(spoofedResult.failureClass).toBe('infrastructure');
        expect(spoofedHandleHarness.Finalizes).toHaveLength(1);
    });

    it('fails closed and finalizes both handles if a provider returns the same actor for verifier', async () => {
        const harness = createFakeSubstrateProvider({ ForceSameActorName: 'shared-actor-bad' });
        const driver = new HarborTaskDriver({ SandboxProvider: harness.Provider });
        const result = await driver.Execute(makeTestContext().Context);

        expect(result.status).toBe('Error');
        expect(result.failureClass).toBe('verifier-isolation');
        expect(harness.Finalizes).toHaveLength(2);
        expect(harness.ExecutedSpecs.every(s => s.Spec.Environment.HARBOR_PHASE === 'agent')).toBe(true);
    });

    it('strips host and task secrets from sandbox environment', async () => {
        const harness = createFakeSubstrateProvider({
            ScriptFor: (_actor, spec) =>
                spec.Environment.HARBOR_PHASE === 'verifier'
                    ? { ExitCode: 0, Stdout: ['{"aggregate":1,"passed":true}'] }
                    : { ExitCode: 0, Stdout: ['ok'] },
        });
        const driver = new HarborTaskDriver({
            SandboxProvider: harness.Provider,
            EnvSource: {
                ANTHROPIC_API_KEY: 'sk-ant-secret',
                DB_PASSWORD: 'super-secret-password',
                AWS_SECRET_ACCESS_KEY: 'aws-secret',
                SUBSTRATE_ATE_API_TOKEN: 'substrate-token',
                JWT_SECRET: 'jwt-secret',
                MJ_API_KEY: 'mj-secret',
            },
        });
        const { Context } = makeTestContext({
            Config: {
                env: {
                    SAFE_FLAG: 'yes',
                    OPENAI_API_KEY: 'should-be-stripped',
                    CUSTOM_TOKEN: 'should-be-stripped',
                    DB_HOST: 'should-be-stripped',
                },
            },
        });

        const result = await driver.Execute(Context);
        expect(result.status).toBe('Passed');
        for (const call of harness.ExecutedSpecs) {
            expect(call.Spec.Environment.SAFE_FLAG).toBe('yes');
            expect(call.Spec.Environment.HARBOR_NETWORK_POLICY).toBe('none');
            expect(call.Spec.Environment.ANTHROPIC_API_KEY).toBeUndefined();
            expect(call.Spec.Environment.DB_PASSWORD).toBeUndefined();
            expect(call.Spec.Environment.AWS_SECRET_ACCESS_KEY).toBeUndefined();
            expect(call.Spec.Environment.SUBSTRATE_ATE_API_TOKEN).toBeUndefined();
            expect(call.Spec.Environment.JWT_SECRET).toBeUndefined();
            expect(call.Spec.Environment.MJ_API_KEY).toBeUndefined();
            expect(call.Spec.Environment.OPENAI_API_KEY).toBeUndefined();
            expect(call.Spec.Environment.CUSTOM_TOKEN).toBeUndefined();
            expect(call.Spec.Environment.DB_HOST).toBeUndefined();
        }
    });

    it('always runs Finalize cleanup on throw, timeout, output-cap overflow, and invalid reward', async () => {
        // Throw inside verifier executor
        const throwHarness = createFakeSubstrateProvider({
            ScriptFor: (_actor, spec) =>
                spec.Environment.HARBOR_PHASE === 'verifier'
                    ? { ThrowOnRun: new Error('verifier boom') }
                    : { ExitCode: 0, Stdout: ['ok'] },
        });
        const throwRes = await new HarborTaskDriver({ SandboxProvider: throwHarness.Provider }).Execute(makeTestContext().Context);
        expect(throwRes.status).toBe('Error');
        expect(throwHarness.Finalizes).toHaveLength(2);

        // Timeout inside agent sandbox
        const timeoutHarness = createFakeSubstrateProvider({
            ScriptFor: () => ({ HangMs: 5000, ExitCode: 0 }),
        });
        const timeoutRes = await new HarborTaskDriver({ SandboxProvider: timeoutHarness.Provider }).Execute(
            makeTestContext({ Config: { timeoutSec: 1 } }).Context,
        );
        expect(timeoutRes.status).toBe('Timeout');
        expect(timeoutHarness.KilledActors).toHaveLength(1);
        expect(timeoutHarness.Finalizes).toHaveLength(1);
        expect(timeoutHarness.Finalizes[0].Outcome).toBe('cancelled');

        // Output size cap exceeded
        const capHarness = createFakeSubstrateProvider({
            ScriptFor: () => ({ ExitCode: 0, Stdout: ['x'.repeat(200)] }),
        });
        const capRes = await new HarborTaskDriver({ SandboxProvider: capHarness.Provider }).Execute(
            makeTestContext({ Config: { maxOutputBytes: 64 } }).Context,
        );
        expect(capRes.status).toBe('Error');
        expect(capRes.failureClass).toBe('output-limit');
        expect(capHarness.Finalizes).toHaveLength(1);

        // Invalid reward with prototype pollution
        const badRewardHarness = createFakeSubstrateProvider({
            ScriptFor: (_actor, spec) =>
                spec.Environment.HARBOR_PHASE === 'verifier'
                    ? { ExitCode: 0, Stdout: ['{"__proto__":{"polluted":true},"aggregate":1}'] }
                    : { ExitCode: 0, Stdout: ['ok'] },
        });
        const badRewardRes = await new HarborTaskDriver({ SandboxProvider: badRewardHarness.Provider }).Execute(makeTestContext().Context);
        expect(badRewardRes.status).toBe('Error');
        expect(badRewardRes.failureClass).toBe('reward-parse');
        expect(badRewardHarness.Finalizes).toHaveLength(2);
    });

    it('contains zero local execution or unsafe sandbox fallback primitives in HarborTaskDriver.ts', () => {
        const driverPath = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../drivers/HarborTaskDriver.ts');
        const source = fs.readFileSync(driverPath, 'utf8');
        const forbidden = [
            /child_process/,
            /\bexecSync\b/,
            /\bspawnSync\b/,
            /\bexecFile\b/,
            /LocalDirectorySandboxProvider/,
            /DockerSandboxProvider/,
            /CloudSandboxProvider/,
            /docker\s+run/i,
            /\beval\s*\(/,
            /new\s+Function\s*\(/,
        ];
        for (const pattern of forbidden) {
            expect(source, `HarborTaskDriver.ts matched forbidden pattern ${pattern}`).not.toMatch(pattern);
        }
    });
});
