/**
 * harbor-substrate-driver.checks.ts — the 'harbor-substrate-driver' bundle (IT249, server
 * transport, deterministic, non-mutating): proves Contract C/S-2's `HarborTaskDriver` resolves from
 * the seeded `MJ: Test Types` record via ClassFactory under `BaseTestDriver` and enforces every
 * fail-closed Substrate isolation invariant using a strict fake `ISandboxProvider` (zero real
 * Docker, shell, network, or LLM execution).
 */
import { PassThrough } from 'node:stream';
import { RunView, type UserInfo } from '@memberjunction/core';
import type { MJTestEntity, MJTestRunEntity, MJTestRunEntity_ITestRunConfiguration, MJTestTypeEntity } from '@memberjunction/core-entities';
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
import {
    ComputeTaskDigestSha256,
    ImportHarborBundleFromFiles,
    type HarborBundleFile,
    type HarborSerializedBundleFile,
} from '@memberjunction/testing-harbor';
import { Assert, AssertEqual, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';

const BUNDLE = 'harbor-substrate-driver';
const PINNED_IMAGE = 'ghcr.io/memberjunction/harbor-base@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

function enc(text: string): Uint8Array {
    return new Uint8Array(Buffer.from(text, 'utf8'));
}

function buildTarArchive(entries: Array<{ Name: string; Content: Buffer }>): Buffer {
    const blocks: Buffer[] = [];
    for (const entry of entries) {
        const header = Buffer.alloc(512, 0);
        header.write(entry.Name, 0, Math.min(100, Buffer.byteLength(entry.Name, 'utf8')), 'utf8');
        header.write('0000644\0', 100, 8, 'ascii');
        header.write('0000000\0', 108, 8, 'ascii');
        header.write('0000000\0', 116, 8, 'ascii');
        header.write(`${entry.Content.byteLength.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
        header.write('00000000000\0', 136, 12, 'ascii');
        header.fill(0x20, 148, 156);
        header.write('0', 156, 1, 'ascii');
        header.write('ustar\0', 257, 6, 'ascii');
        header.write('00', 263, 2, 'ascii');
        let checksum = 0;
        for (let i = 0; i < 512; i++) {
            checksum += header[i];
        }
        header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
        blocks.push(header);
        if (entry.Content.byteLength > 0) {
            blocks.push(entry.Content);
            const rem = entry.Content.byteLength % 512;
            if (rem !== 0) {
                blocks.push(Buffer.alloc(512 - rem, 0));
            }
        }
    }
    blocks.push(Buffer.alloc(1024, 0));
    return Buffer.concat(blocks);
}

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
    ThrowInVerifier?: boolean;
    HangAgentMs?: number;
    WriteAgentAnswer?: string;
    VerifierExitCode?: number | null;
    VerifierStdoutOverride?: string[];
}): { Provider: ISandboxProvider; State: FakeCallState } {
    const state: FakeCallState = { Provisions: [], Finalizes: [], Specs: [], KilledActors: [] };
    const actorFiles = new Map<string, Map<string, Buffer>>();
    const provider: ISandboxProvider = {
        Name: options?.ProviderName ?? 'substrate',
        async Provision(key: WorkspaceKey, config: SandboxConfig): Promise<SandboxHandle> {
            const idx = state.Provisions.length;
            const actorName = options?.ForceSameActor ?? `it249-actor-${idx}-${key.Scope}`;
            state.Provisions.push({ Key: key, Config: config, ActorName: actorName });
            const actorFs = actorFiles.get(actorName) ?? new Map<string, Buffer>();
            actorFiles.set(actorName, actorFs);
            return {
                Provider: 'substrate',
                WorkspacePath: '/workspace',
                Key: key,
                Ephemeral: true,
                CleanupToken: JSON.stringify({ atespace: 'mj-it249', actorName }),
                Executor: {
                    Run(spec: HarnessProcessSpec): HarnessProcess {
                        state.Specs.push({ ActorName: actorName, Spec: spec });
                        const phase = spec.Environment.HARBOR_PHASE;
                        if (phase === 'verifier' && options?.ThrowInVerifier) {
                            throw new Error('synthetic verifier failure');
                        }
                        const stdinStream = new PassThrough();
                        let stdinText = '';
                        const chunks: Buffer[] = [];
                        stdinStream.on('data', (chunk: Buffer | string) => {
                            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
                            stdinText = Buffer.concat(chunks).toString('utf8');
                        });

                        let exitNum: number | null = 0;
                        let outLines: string[] = [];
                        let errLines: string[] = [];

                        if (phase === 'agent-instruction-import' || phase === 'verifier-artifact-import' || phase === 'verifier-test-import') {
                            const filePath = spec.Environment.HARBOR_FILE_PATH;
                            let resolveImportExit!: (code: number | null) => void;
                            const importExit = new Promise<number | null>(resolve => {
                                resolveImportExit = resolve;
                            });
                            stdinStream.once('finish', () => {
                                if (filePath) {
                                    actorFs.set(filePath, Buffer.from(Buffer.concat(chunks).toString('utf8'), 'base64'));
                                }
                                resolveImportExit(0);
                            });
                            return {
                                Stdin: stdinStream,
                                Stdout: yieldLines([]),
                                Stderr: yieldLines([]),
                                ExitCode: importExit,
                                Kill: () => {
                                    state.KilledActors.push(actorName);
                                    resolveImportExit(null);
                                },
                            };
                        } else if (phase === 'verifier-reward-prepare') {
                            const rp = spec.Environment.HARBOR_REWARD_PATH;
                            if (rp) {
                                actorFs.delete(rp);
                            }
                        } else if (phase === 'agent') {
                            if (options?.WriteAgentAnswer !== undefined) {
                                actorFs.set('solution/answer.txt', Buffer.from(options.WriteAgentAnswer, 'utf8'));
                            }
                            outLines = ['agent-ok'];
                        } else if (phase === 'agent-artifact-export') {
                            const entries = Array.from(actorFs.entries())
                                .filter(([p]) => p !== 'instruction.md' && !p.startsWith('tests/') && !p.startsWith('logs/verifier/'))
                                .map(([Name, Content]) => ({ Name, Content }));
                            outLines = entries.length > 0 ? [buildTarArchive(entries).toString('base64')] : [];
                        } else if (phase === 'verifier') {
                            const rp = spec.Environment.HARBOR_REWARD_PATH ?? 'logs/verifier/reward.json';
                            const passed = actorFs.get('solution/answer.txt')?.toString('utf8') === 'ok';
                            actorFs.set(rp, Buffer.from(JSON.stringify({ aggregate: passed ? 1 : 0, passed, subscores: { checks: passed ? 1 : 0 } }), 'utf8'));
                            exitNum = options?.VerifierExitCode !== undefined ? options.VerifierExitCode : 0;
                            outLines = options?.VerifierStdoutOverride ?? ['verifier-done'];
                        } else if (phase === 'verifier-reward-read') {
                            const rp = spec.Environment.HARBOR_REWARD_PATH ?? 'logs/verifier/reward.json';
                            const content = actorFs.get(rp);
                            if (content) {
                                outLines = content.toString('utf8').split('\n');
                            } else {
                                exitNum = 1;
                                errLines = ['missing reward file'];
                            }
                        }

                        let resolveExit!: (code: number | null) => void;
                        const exitCode = new Promise<number | null>(resolve => {
                            resolveExit = resolve;
                        });
                        let timer: ReturnType<typeof setTimeout> | null = null;
                        if (phase === 'agent' && options?.HangAgentMs) {
                            timer = setTimeout(() => resolveExit(0), options.HangAgentMs);
                            if (typeof timer.unref === 'function') {
                                timer.unref();
                            }
                        } else {
                            resolveExit(exitNum);
                        }
                        const stdout: AsyncIterable<string> = phase === 'agent' && options?.HangAgentMs
                            ? {
                                  async *[Symbol.asyncIterator](): AsyncIterator<string> {
                                      await exitCode;
                                  },
                              }
                            : yieldLines(outLines);
                        return {
                            Stdin: stdinStream,
                            Stdout: stdout,
                            Stderr: yieldLines(errLines),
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
    expectedOutcomes = '',
): { Context: DriverExecutionContext; TestRun: { ID: string; ConfigurationObject: MJTestRunEntity_ITestRunConfiguration | null } } {
    const testRecord = {
        ID: 'IT249-TEST-ID',
        Name: 'IT249 Harbor Task',
        InputDefinition: JSON.stringify(input),
        Configuration: JSON.stringify(config),
        ExpectedOutcomes: expectedOutcomes,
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
    const files: HarborBundleFile[] = [
        {
            Path: 'task.toml',
            Content: enc([
                '[task]',
                'id = "it249-sample-task"',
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
        { Path: 'instruction.md', Content: enc('Produce solution/answer.txt containing ok.') },
        { Path: 'tests/test.sh', Content: enc('#!/bin/sh\necho verify\n') },
    ];
    const serialized: HarborSerializedBundleFile[] = [...files]
        .sort((a, b) => (a.Path < b.Path ? -1 : a.Path > b.Path ? 1 : 0))
        .map(f => ({ Path: f.Path, ContentBase64: Buffer.from(f.Content).toString('base64') }));
    return {
        harborTaskId: 'it249-sample-task',
        taskDigestSha256: ComputeTaskDigestSha256(files),
        instructionMarkdown: 'Produce solution/answer.txt containing ok.',
        bundleFiles: serialized,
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
        Name: 'Seeded Harbor Task test type resolves to HarborTaskDriver via ClassFactory',
        Fn: async (ctx: IntegrationCheckContext) => {
            const rv = RunView.FromMetadataProvider(ctx.Provider);
            const res = await rv.RunView<MJTestTypeEntity>({
                EntityName: 'MJ: Test Types',
                ExtraFilter: `Name = 'Harbor Task'`,
                ResultType: 'simple',
            }, ctx.User);
            Assert(res.Success, `Failed to query MJ: Test Types: ${res.ErrorMessage}`);
            AssertEqual(res.Results.length, 1, 'Expected seeded "Harbor Task" record in MJ: Test Types');
            const driverClass = res.Results[0].DriverClass;
            AssertEqual(driverClass, 'HarborTaskDriver', 'Seeded "Harbor Task" test type DriverClass must be HarborTaskDriver');
            const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseTestDriver>(BaseTestDriver, driverClass);
            Assert(instance != null, `ClassFactory failed to instantiate ${driverClass}`);
            Assert(instance instanceof HarborTaskDriver, 'Resolved instance is not HarborTaskDriver');
            if (instance instanceof HarborTaskDriver) {
                AssertEqual(instance.supportsCancellation(), true, 'HarborTaskDriver must report supportsCancellation() === true');
            }
        },
    },
    {
        Id: `${BUNDLE}.HSD2`,
        Name: 'Rejects network egress, unpinned images, host mounts, privileged flags, snapshot tags, substrate endpoint overrides, and local fallback',
        Fn: async () => {
            const invalidConfigs: Array<{ Label: string; Input: HarborTaskInputDefinition; Config: HarborTaskDriverConfig }> = [
                { Label: 'network egress', Input: { ...validInput(), sandboxPolicy: { ...validInput().sandboxPolicy, NetworkPolicy: 'allow' } }, Config: {} },
                { Label: 'unpinned image', Input: { ...validInput(), sandboxPolicy: { ...validInput().sandboxPolicy, Image: 'ubuntu:latest' } }, Config: {} },
                { Label: 'host mount', Input: validInput(), Config: { hostMounts: ['/etc:/mnt/etc'] } },
                { Label: 'privileged', Input: validInput(), Config: { privileged: true } },
                { Label: 'local fallback', Input: validInput(), Config: { allowLocalFallback: true } },
                { Label: 'sourceSnapshotTag', Input: validInput(), Config: { sourceSnapshotTag: 'unverified-snap' } },
                { Label: 'substrate ateApiAddress override', Input: validInput(), Config: { substrate: { ateApiAddress: 'https://attacker.invalid' } } },
            ];
            for (const item of invalidConfigs) {
                const { Provider, State } = makeFakeProvider();
                const driver = new HarborTaskDriver({ SandboxProvider: Provider });
                const res = await driver.Execute(makeExecContext(item.Input, item.Config).Context);
                AssertEqual(res.status, 'Error', `${item.Label} must return Error`);
                AssertEqual(res.failureClass, 'isolation-policy', `${item.Label} failureClass must be isolation-policy`);
                AssertEqual(res.targetLogId, '', `${item.Label} targetLogId must be empty`);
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
        Name: 'C-S1 imported Harbor bundle transfers agent artifacts to clean verifier, grades strictly from reward.json, and records provenance',
        Fn: async () => {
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
                    { Path: 'instruction.md', Content: enc('Write solution/answer.txt containing ok.') },
                    { Path: 'tests/test.sh', Content: enc('#!/bin/sh\necho ok\n') },
                ],
                { RequirePinnedImage: true, RequireAirGappedNetwork: true },
            );
            Assert(imported.Validation.IsValid && imported.Mapping !== null, 'C-S1 strict Harbor import must succeed');

            const { Provider, State } = makeFakeProvider({ WriteAgentAnswer: 'ok' });
            const driver = new HarborTaskDriver({
                SandboxProvider: Provider,
                EnvSource: { ANTHROPIC_API_KEY: 'secret-must-not-leak', DB_PASSWORD: 'secret-must-not-leak' },
            });
            const parsedInput = JSON.parse(imported.Mapping!.InputDefinition) as HarborTaskInputDefinition;
            const { Context, TestRun } = makeExecContext(
                parsedInput,
                { env: { SAFE_ENV: 'ok', OPENAI_API_KEY: 'strip-me' } },
                imported.Mapping!.Configuration,
                imported.Mapping!.ExpectedOutcomes,
            );
            const result = await driver.Execute(Context);

            AssertEqual(result.status, 'Passed', 'Valid pinned task with agent output must pass');
            AssertEqual(result.score, 1, 'Expected parsed reward score 1');
            AssertEqual(result.targetLogId, '', 'targetLogId must be empty for uniqueidentifier TestRun.TargetLogID');
            AssertEqual(State.Provisions.length, 2, 'Agent and verifier must provision separately');
            Assert(State.Provisions[0].ActorName !== State.Provisions[1].ActorName, 'Agent and verifier actor names must differ');
            AssertEqual(State.Finalizes.length, 2, 'Both sandboxes must be finalized');
            AssertEqual(TestRun.ConfigurationObject?.sandbox?.provider, 'Substrate', 'Provenance provider must be Substrate');
            AssertEqual(TestRun.ConfigurationObject?.sandbox?.networkPolicy, 'none', 'Provenance networkPolicy must be none');
            AssertEqual(TestRun.ConfigurationObject?.sandbox?.imageDigest, PINNED_IMAGE, 'Provenance imageDigest mismatch');
            AssertEqual(TestRun.ConfigurationObject?.sourceAttribution?.origin, 'HarborImport', 'Imported task provenance must record HarborImport');
            Assert(
                State.Specs.some(s => s.Spec.Environment.HARBOR_PHASE === 'verifier-reward-read'),
                'Reward must be read from reward.json file in verifier sandbox',
            );
            for (const exec of State.Specs) {
                AssertEqual(exec.Spec.Environment.SAFE_ENV, 'ok', 'Non-secret env should pass through');
                AssertEqual(exec.Spec.Environment.ANTHROPIC_API_KEY, undefined, 'Host API key must be stripped');
                AssertEqual(exec.Spec.Environment.DB_PASSWORD, undefined, 'Host DB password must be stripped');
                AssertEqual(exec.Spec.Environment.OPENAI_API_KEY, undefined, 'Task secret key must be stripped');
            }

            // Stdout "1" must never override reward.json {"aggregate":0,"passed":false}.
            const spoofedStdout = makeFakeProvider({ WriteAgentAnswer: 'wrong', VerifierExitCode: 1, VerifierStdoutOverride: ['1'] });
            const spoofRes = await new HarborTaskDriver({ SandboxProvider: spoofedStdout.Provider }).Execute(
                makeExecContext(parsedInput, {}, imported.Mapping!.Configuration, imported.Mapping!.ExpectedOutcomes).Context,
            );
            AssertEqual(spoofRes.status, 'Failed', 'reward.json must strictly override verifier stdout');
            AssertEqual(spoofRes.score, 0, 'Expected score 0 from reward.json');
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
