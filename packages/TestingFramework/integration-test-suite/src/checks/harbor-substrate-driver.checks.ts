/**
 * harbor-substrate-driver.checks.ts — the 'harbor-substrate-driver' bundle (IT249, server
 * transport, deterministic, non-mutating): proves Contract C/S-2's `HarborTaskDriver` resolves via
 * ClassFactory under `BaseTestDriver` and enforces every fail-closed Substrate isolation invariant
 * using a strict fake `ISandboxProvider` (zero real Docker, shell, network, or LLM execution).
 */
import type { UserInfo } from '@memberjunction/core';
import type { MJTestEntity, MJTestRunEntity, MJTestRunEntity_ITestRunConfiguration } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import type {
    HarnessProcess,
    HarnessProcessSpec,
    ISandboxProvider,
    SandboxConfig,
    SandboxFinalizeOutcome,
    SandboxHandle,
    WorkspaceKey,
} from '@memberjunction/ai-agent-harness';
import {
    BaseTestDriver,
    HarborTaskDriver,
    type DriverExecutionContext,
    type HarborTaskDriverConfig,
    type HarborTaskInputDefinition,
} from '@memberjunction/testing-engine';
import { ImportHarborBundleFromFiles } from '@memberjunction/testing-harbor';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

const BUNDLE = 'harbor-substrate-driver';
const PINNED_IMAGE = 'ghcr.io/memberjunction/harbor-base@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const TASK_DIGEST = 'sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

interface FakeCallState {
    Provisions: Array<{ Key: WorkspaceKey; Config: SandboxConfig; ActorName: string }>;
    Finalizes: Array<{ ActorName: string; Outcome: SandboxFinalizeOutcome }>;
    Specs: Array<{ ActorName: string; Spec: HarnessProcessSpec }>;
    KilledActors: string[];
}

async function* yieldLines(lines: string[]): AsyncIterable<string> {
    for (const line of lines) {
        yield line;
    }
}

function makeFakeProvider(options?: {
    ProviderName?: ISandboxProvider['Name'];
    ForceSameActor?: string;
    RewardLines?: string[];
    ThrowInVerifier?: boolean;
    HangAgentMs?: number;
}): { Provider: ISandboxProvider; State: FakeCallState } {
    const state: FakeCallState = { Provisions: [], Finalizes: [], Specs: [], KilledActors: [] };
    const provider: ISandboxProvider = {
        Name: options?.ProviderName ?? 'substrate',
        async Provision(key: WorkspaceKey, config: SandboxConfig): Promise<SandboxHandle> {
            const idx = state.Provisions.length;
            const actorName = options?.ForceSameActor ?? `it249-actor-${idx}-${key.Scope}`;
            state.Provisions.push({ Key: key, Config: config, ActorName: actorName });
            return {
                Provider: 'substrate',
                WorkspacePath: '/workspace',
                Key: key,
                Ephemeral: true,
                CleanupToken: JSON.stringify({ atespace: 'mj-it249', actorName }),
                Executor: {
                    Run(spec: HarnessProcessSpec): HarnessProcess {
                        state.Specs.push({ ActorName: actorName, Spec: spec });
                        const isVerifier = spec.Environment.HARBOR_PHASE === 'verifier';
                        if (isVerifier && options?.ThrowInVerifier) {
                            throw new Error('synthetic verifier failure');
                        }
                        let resolveExit!: (code: number | null) => void;
                        const exitCode = new Promise<number | null>(resolve => {
                            resolveExit = resolve;
                        });
                        let timer: ReturnType<typeof setTimeout> | null = null;
                        if (!isVerifier && options?.HangAgentMs) {
                            timer = setTimeout(() => resolveExit(0), options.HangAgentMs);
                            if (typeof timer.unref === 'function') {
                                timer.unref();
                            }
                        } else {
                            resolveExit(0);
                        }
                        const outLines = isVerifier
                            ? (options?.RewardLines ?? ['{"aggregate":1,"passed":true,"subscores":{"checks":1}}'])
                            : ['agent-ok'];
                        const stdout: AsyncIterable<string> = !isVerifier && options?.HangAgentMs
                            ? {
                                  async *[Symbol.asyncIterator](): AsyncIterator<string> {
                                      await exitCode;
                                  },
                              }
                            : yieldLines(outLines);
                        return {
                            Stdout: stdout,
                            Stderr: yieldLines([]),
                            ExitCode: exitCode,
                            Kill: () => {
                                state.KilledActors.push(actorName);
                                if (timer) {
                                    clearTimeout(timer);
                                    timer = null;
                                }
                                resolveExit(null);
                            },
                        };
                    },
                },
            };
        },
        async Finalize(handle: SandboxHandle, outcome: SandboxFinalizeOutcome): Promise<void> {
            const parsed = handle.CleanupToken ? (JSON.parse(handle.CleanupToken) as { actorName?: string }) : {};
            state.Finalizes.push({ ActorName: parsed.actorName ?? 'unknown', Outcome: outcome });
        },
    };
    return { Provider: provider, State: state };
}

function makeExecContext(
    input: HarborTaskInputDefinition,
    config: HarborTaskDriverConfig = {},
    testConfigObject: MJTestEntity['ConfigurationObject'] = null,
): { Context: DriverExecutionContext; TestRun: { ID: string; ConfigurationObject: MJTestRunEntity_ITestRunConfiguration | null } } {
    const testRecord = {
        ID: 'IT249-TEST-ID',
        Name: 'IT249 Harbor Task',
        InputDefinition: JSON.stringify(input),
        Configuration: JSON.stringify(config),
        ConfigurationObject: testConfigObject,
        MaxExecutionTimeMS: null,
    } as unknown as MJTestEntity;
    const testRun = { ID: 'IT249-RUN-ID', ConfigurationObject: null as MJTestRunEntity_ITestRunConfiguration | null };
    const context: DriverExecutionContext = {
        test: testRecord,
        testRun: testRun as unknown as MJTestRunEntity,
        contextUser: { ID: 'IT249-USER-ID', Name: 'IT249 Runner', Email: 'it249@example.com' } as unknown as UserInfo,
        options: {},
        oracleRegistry: new Map(),
    };
    return { Context: context, TestRun: testRun };
}

function validInput(): HarborTaskInputDefinition {
    return {
        harborTaskId: 'it249-sample-task',
        taskDigestSha256: TASK_DIGEST,
        instructionMarkdown: 'Produce deterministic reward output.',
        sandboxPolicy: {
            Provider: 'Substrate',
            Image: PINNED_IMAGE,
            NetworkPolicy: 'none',
            SeparateVerifier: true,
            AllowLocalFallback: false,
        },
        verifier: { Entrypoint: 'tests/test.sh', RewardPath: 'logs/verifier/reward.json' },
    };
}

export const HarborSubstrateDriverChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.HSD1`,
        Name: 'HarborTaskDriver resolves from ClassFactory under BaseTestDriver',
        Fn: async (_ctx: IntegrationCheckContext) => {
            const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseTestDriver>(BaseTestDriver, 'HarborTaskDriver');
            Assert(instance != null, 'ClassFactory failed to instantiate HarborTaskDriver');
            Assert(instance instanceof HarborTaskDriver, 'Resolved instance is not HarborTaskDriver');
            if (instance instanceof HarborTaskDriver) {
                AssertEqual(instance.supportsCancellation(), true, 'HarborTaskDriver must report supportsCancellation() === true');
            }
        },
    },
    {
        Id: `${BUNDLE}.HSD2`,
        Name: 'Rejects network egress, unpinned images, host mounts, privileged flags, and local fallback before provisioning',
        Fn: async () => {
            const invalidConfigs: Array<{ Label: string; Input: HarborTaskInputDefinition; Config: HarborTaskDriverConfig }> = [
                { Label: 'network egress', Input: { ...validInput(), sandboxPolicy: { ...validInput().sandboxPolicy, NetworkPolicy: 'allow' } }, Config: {} },
                { Label: 'unpinned image', Input: { ...validInput(), sandboxPolicy: { ...validInput().sandboxPolicy, Image: 'ubuntu:latest' } }, Config: {} },
                { Label: 'host mount', Input: validInput(), Config: { hostMounts: ['/etc:/mnt/etc'] } },
                { Label: 'privileged', Input: validInput(), Config: { privileged: true } },
                { Label: 'local fallback', Input: validInput(), Config: { allowLocalFallback: true } },
            ];
            for (const item of invalidConfigs) {
                const { Provider, State } = makeFakeProvider();
                const driver = new HarborTaskDriver({ SandboxProvider: Provider });
                const res = await driver.Execute(makeExecContext(item.Input, item.Config).Context);
                AssertEqual(res.status, 'Error', `${item.Label} must return Error`);
                AssertEqual(res.failureClass, 'isolation-policy', `${item.Label} failureClass must be isolation-policy`);
                AssertEqual(State.Provisions.length, 0, `${item.Label} must never call Provision`);
            }
        },
    },
    {
        Id: `${BUNDLE}.HSD3`,
        Name: 'Missing or non-Substrate provider returns explicit infrastructure error with zero local fallback',
        Fn: async () => {
            const missingDriver = new HarborTaskDriver({ EnvSource: {} });
            const missingRes = await missingDriver.Execute(makeExecContext(validInput()).Context);
            AssertEqual(missingRes.status, 'Error', 'Unconfigured Substrate must return Error');
            AssertEqual(missingRes.failureClass, 'infrastructure', 'Unconfigured Substrate failureClass must be infrastructure');

            const { Provider, State } = makeFakeProvider({ ProviderName: 'local' });
            const localDriver = new HarborTaskDriver({ SandboxProvider: Provider });
            const localRes = await localDriver.Execute(makeExecContext(validInput()).Context);
            AssertEqual(localRes.status, 'Error', 'Non-Substrate provider must return Error');
            AssertEqual(localRes.failureClass, 'infrastructure', 'Non-Substrate failureClass must be infrastructure');
            AssertEqual(State.Provisions.length, 0, 'Non-Substrate provider must never call Provision');
        },
    },
    {
        Id: `${BUNDLE}.HSD4`,
        Name: 'C-S1 imported Harbor bundle runs across separate agent/verifier Substrate sandboxes and records provenance',
        Fn: async () => {
            const enc = (s: string): Uint8Array => Buffer.from(s, 'utf8');
            const imported = ImportHarborBundleFromFiles(
                [
                    {
                        Path: 'task.toml',
                        Content: enc([
                            '[task]',
                            'id = "it249-imported"',
                            'timeout_sec = 60',
                            '[sandbox]',
                            'provider = "Substrate"',
                            `image = "${PINNED_IMAGE}"`,
                            'network_policy = "none"',
                            'separate_verifier = true',
                            'allow_local_fallback = false',
                            '[verifier]',
                            'entrypoint = "tests/test.sh"',
                            'reward_path = "logs/verifier/reward.json"',
                        ].join('\n')),
                    },
                    { Path: 'instruction.md', Content: enc('Return passing Harbor reward.') },
                    { Path: 'tests/test.sh', Content: enc('#!/bin/sh\necho ok\n') },
                ],
                { RequirePinnedImage: true, RequireAirGappedNetwork: true },
            );
            Assert(imported.Validation.IsValid && imported.Mapping !== null, 'C-S1 strict Harbor import must succeed');

            const { Provider, State } = makeFakeProvider();
            const driver = new HarborTaskDriver({
                SandboxProvider: Provider,
                EnvSource: { ANTHROPIC_API_KEY: 'secret-must-not-leak', DB_PASSWORD: 'secret-must-not-leak' },
            });
            const parsedInput = JSON.parse(imported.Mapping!.InputDefinition) as HarborTaskInputDefinition;
            const { Context, TestRun } = makeExecContext(
                parsedInput,
                { sourceSnapshotTag: 'it249-snap-v1', env: { SAFE_ENV: 'ok', OPENAI_API_KEY: 'strip-me' } },
                imported.Mapping!.Configuration,
            );
            const result = await driver.Execute(Context);

            AssertEqual(result.status, 'Passed', 'Valid pinned task must pass');
            AssertEqual(result.score, 1, 'Expected parsed reward score 1');
            AssertEqual(State.Provisions.length, 2, 'Agent and verifier must provision separately');
            Assert(State.Provisions[0].ActorName !== State.Provisions[1].ActorName, 'Agent and verifier actor names must differ');
            AssertEqual(State.Finalizes.length, 2, 'Both sandboxes must be finalized');
            AssertEqual(TestRun.ConfigurationObject?.sandbox?.provider, 'Substrate', 'Provenance provider must be Substrate');
            AssertEqual(TestRun.ConfigurationObject?.sandbox?.networkPolicy, 'none', 'Provenance networkPolicy must be none');
            AssertEqual(TestRun.ConfigurationObject?.sandbox?.imageDigest, PINNED_IMAGE, 'Provenance imageDigest mismatch');
            AssertEqual(TestRun.ConfigurationObject?.sandbox?.sourceSnapshotTag, 'it249-snap-v1', 'Provenance snapshot tag mismatch');
            for (const exec of State.Specs) {
                AssertEqual(exec.Spec.Environment.SAFE_ENV, 'ok', 'Non-secret env should pass through');
                AssertEqual(exec.Spec.Environment.ANTHROPIC_API_KEY, undefined, 'Host API key must be stripped');
                AssertEqual(exec.Spec.Environment.DB_PASSWORD, undefined, 'Host DB password must be stripped');
                AssertEqual(exec.Spec.Environment.OPENAI_API_KEY, undefined, 'Task secret key must be stripped');
            }
        },
    },
    {
        Id: `${BUNDLE}.HSD5`,
        Name: 'Finalize cleanup always executes on verifier exception and agent timeout',
        Fn: async () => {
            const throwFake = makeFakeProvider({ ThrowInVerifier: true });
            const throwRes = await new HarborTaskDriver({ SandboxProvider: throwFake.Provider }).Execute(makeExecContext(validInput()).Context);
            AssertEqual(throwRes.status, 'Error', 'Verifier throw must produce Error');
            AssertEqual(throwFake.State.Finalizes.length, 2, 'Both sandboxes must finalize after verifier throw');

            const timeoutFake = makeFakeProvider({ HangAgentMs: 5000 });
            const timeoutRes = await new HarborTaskDriver({ SandboxProvider: timeoutFake.Provider }).Execute(
                makeExecContext(validInput(), { timeoutSec: 1 }).Context,
            );
            AssertEqual(timeoutRes.status, 'Timeout', 'Hanging agent must time out');
            AssertEqual(timeoutFake.State.KilledActors.length, 1, 'Timed-out agent process must be killed');
            AssertEqual(timeoutFake.State.Finalizes.length, 1, 'Timed-out agent sandbox must finalize');
        },
    },
    {
        Id: `${BUNDLE}.HSD6`,
        Name: 'Rejects fail-closed and finalizes both handles if verifier resolves to the agent actor',
        Fn: async () => {
            const { Provider, State } = makeFakeProvider({ ForceSameActor: 'colliding-actor' });
            const res = await new HarborTaskDriver({ SandboxProvider: Provider }).Execute(makeExecContext(validInput()).Context);
            AssertEqual(res.status, 'Error', 'Actor collision must fail closed');
            AssertEqual(res.failureClass, 'verifier-isolation', 'Collision failureClass must be verifier-isolation');
            AssertEqual(State.Finalizes.length, 2, 'Both colliding handles must be finalized');
        },
    },
];

for (const check of HarborSubstrateDriverChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
