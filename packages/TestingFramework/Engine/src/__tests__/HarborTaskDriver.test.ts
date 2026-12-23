import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PassThrough } from 'node:stream';
import type { UserInfo } from '@memberjunction/core';
import type { MJTestEntity, MJTestRunEntity, MJTestRunEntity_ITestRunConfiguration } from '@memberjunction/core-entities';
import {
    SubstrateActorRegistry,
    SubstrateExecExecutor,
    SubstrateSandboxProvider,
    type CreateSubstrateActorTemplateInput,
    type HarnessProcess,
    type HarnessProcessSpec,
    type ISandboxProvider,
    type ISubstrateControlClient,
    type SandboxConfig,
    type SandboxFinalizeOutcome,
    type SandboxHandle,
    type SubstrateActor,
    type SubstrateActorTemplate,
    type WorkspaceKey,
} from '@memberjunction/ai-agent-harness';
import {
    ComputeTaskDigestSha256,
    DecodeTarSafely,
    ImportHarborBundleFromFiles,
    ResolveHarborSecurityLimits,
    type HarborBundleFile,
    type HarborSerializedBundleFile,
} from '@memberjunction/testing-harbor';
import { HarborTaskDriver, type HarborTaskDriverConfig, type HarborTaskInputDefinition } from '../drivers/HarborTaskDriver';
import type { DriverExecutionContext } from '../types';

const PINNED_IMAGE = 'ghcr.io/memberjunction/harbor-base@sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const PINNED_IMAGE_ALT = 'ghcr.io/memberjunction/harbor-alt@sha256:fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function enc(text: string): Uint8Array {
    return new Uint8Array(Buffer.from(text, 'utf8'));
}

/** Builds a minimal valid POSIX ustar tar archive from in-memory entries (including optional traversal/symlink entries for negative tests). */
function buildTarArchive(entries: Array<{ Name: string; Content?: Buffer; TypeFlag?: string }>): Buffer {
    const blocks: Buffer[] = [];
    for (const entry of entries) {
        const header = Buffer.alloc(512, 0);
        const content = entry.Content ?? Buffer.alloc(0);
        header.write(entry.Name, 0, Math.min(100, Buffer.byteLength(entry.Name, 'utf8')), 'utf8');
        header.write('0000644\0', 100, 8, 'ascii');
        header.write('0000000\0', 108, 8, 'ascii');
        header.write('0000000\0', 116, 8, 'ascii');
        header.write(`${content.byteLength.toString(8).padStart(11, '0')}\0`, 124, 12, 'ascii');
        header.write('00000000000\0', 136, 12, 'ascii');
        header.fill(0x20, 148, 156);
        header.write(entry.TypeFlag ?? '0', 156, 1, 'ascii');
        header.write('ustar\0', 257, 6, 'ascii');
        header.write('00', 263, 2, 'ascii');
        let checksum = 0;
        for (let i = 0; i < 512; i++) {
            checksum += header[i];
        }
        header.write(`${checksum.toString(8).padStart(6, '0')}\0 `, 148, 8, 'ascii');
        blocks.push(header);
        if (content.byteLength > 0) {
            blocks.push(content);
            const rem = content.byteLength % 512;
            if (rem !== 0) {
                blocks.push(Buffer.alloc(512 - rem, 0));
            }
        }
    }
    blocks.push(Buffer.alloc(1024, 0));
    return Buffer.concat(blocks);
}

function makeDefaultBundle(options?: {
    TaskId?: string;
    Instruction?: string;
    TestScript?: string;
    ExtraFiles?: HarborBundleFile[];
    Entrypoint?: string;
    RewardPath?: string;
    MemoryMb?: number;
    CpuCount?: number;
    VerifierTimeoutSec?: number;
}): {
    TaskDigestSha256: string;
    InstructionMarkdown: string;
    BundleFiles: HarborSerializedBundleFile[];
    Input: HarborTaskInputDefinition;
} {
    const taskId = options?.TaskId ?? 'math-check-01';
    const instruction = options?.Instruction ?? 'Solve the task deterministically and write solution/answer.txt.';
    const entrypoint = options?.Entrypoint ?? 'tests/test.sh';
    const rewardPath = options?.RewardPath ?? 'logs/verifier/reward.json';
    const testScript = options?.TestScript ?? '#!/bin/sh\n[ "$(cat solution/answer.txt)" = "42" ] && echo \'{"reward":1}\' > "$HARBOR_REWARD_PATH" || echo \'{"reward":0}\' > "$HARBOR_REWARD_PATH"\n';
    const files: HarborBundleFile[] = [
        {
            Path: 'task.toml',
            Content: enc([
                '[task]',
                `id = "${taskId}"`,
                '[sandbox]',
                'provider = "Substrate"',
                `image = "${PINNED_IMAGE}"`,
                'network_policy = "none"',
                'separate_verifier = true',
                'allow_local_fallback = false',
                ...(options?.MemoryMb !== undefined ? [`memory_mb = ${options.MemoryMb}`] : []),
                ...(options?.CpuCount !== undefined ? [`cpu_count = ${options.CpuCount}`] : []),
                '[verifier]',
                `entrypoint = "${entrypoint}"`,
                `reward_path = "${rewardPath}"`,
                ...(options?.VerifierTimeoutSec !== undefined ? [`timeout_sec = ${options.VerifierTimeoutSec}`] : []),
            ].join('\n')),
        },
        { Path: 'instruction.md', Content: enc(instruction) },
        { Path: entrypoint, Content: enc(testScript) },
        ...(options?.ExtraFiles ?? []),
    ];
    const digest = ComputeTaskDigestSha256(files);
    const serialized: HarborSerializedBundleFile[] = [...files]
        .sort((a, b) => (a.Path < b.Path ? -1 : a.Path > b.Path ? 1 : 0))
        .map(f => ({ Path: f.Path, ContentBase64: Buffer.from(f.Content).toString('base64') }));

    const input: HarborTaskInputDefinition = {
        harborTaskId: taskId,
        taskDigestSha256: digest,
        instructionMarkdown: instruction,
        bundleFiles: serialized,
        sandboxPolicy: {
            Provider: 'Substrate',
            Image: PINNED_IMAGE,
            NetworkPolicy: 'none',
            SeparateVerifier: true,
            AllowLocalFallback: false,
            ...(options?.MemoryMb !== undefined ? { MemoryMb: options.MemoryMb } : {}),
            ...(options?.CpuCount !== undefined ? { CpuCount: options.CpuCount } : {}),
        },
        verifier: {
            Entrypoint: entrypoint,
            RewardPath: rewardPath,
            ...(options?.VerifierTimeoutSec !== undefined ? { TimeoutSec: options.VerifierTimeoutSec } : {}),
        },
    };
    return { TaskDigestSha256: digest, InstructionMarkdown: instruction, BundleFiles: serialized, Input: input };
}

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

interface FakeExecRecord {
    ActorName: string;
    Spec: HarnessProcessSpec;
    StdinText: string;
}

interface FakeSubstrateHarness {
    Provider: ISandboxProvider;
    Provisions: RecordedProvision[];
    Finalizes: RecordedFinalize[];
    ExecutedSpecs: FakeExecRecord[];
    KilledActors: string[];
    ActorFiles: Map<string, Map<string, Buffer>>;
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
    stdinStream: PassThrough,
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
        resolveExit(script.ExitCode !== undefined ? script.ExitCode : 0);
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
        Stdin: stdinStream,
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

function getOrCreateActorFs(actorFiles: Map<string, Map<string, Buffer>>, actorName: string): Map<string, Buffer> {
    let fsMap = actorFiles.get(actorName);
    if (!fsMap) {
        fsMap = new Map<string, Buffer>();
        actorFiles.set(actorName, fsMap);
    }
    return fsMap;
}

/**
 * Fake Substrate provider with real per-actor in-memory filesystems handling instruction import,
 * artifact tar export/import, verifier test materialization, reward preparation, and reward read.
 */
function createFakeSubstrateProvider(options?: {
    ProviderName?: ISandboxProvider['Name'];
    HandleProvider?: SandboxHandle['Provider'];
    ForceSameActorName?: string;
    ThrowOnProvisionAt?: number;
    ThrowOnFinalize?: Error;
    ScriptFor?: (actorName: string, spec: HarnessProcessSpec, actorFs: Map<string, Buffer>, stdinText: string) => FakeProcessScript | undefined;
}): FakeSubstrateHarness {
    const provisions: RecordedProvision[] = [];
    const finalizes: RecordedFinalize[] = [];
    const executedSpecs: FakeExecRecord[] = [];
    const killedActors: string[] = [];
    const actorFiles = new Map<string, Map<string, Buffer>>();

    const provider: ISandboxProvider = {
        Name: options?.ProviderName ?? 'substrate',
        Provision: vi.fn(async (key: WorkspaceKey, config: SandboxConfig): Promise<SandboxHandle> => {
            const idx = provisions.length;
            if (options?.ThrowOnProvisionAt === idx) {
                throw new Error('Substrate control plane unavailable');
            }
            const actorName = options?.ForceSameActorName ?? `actor-${idx}-${key.Scope}`;
            provisions.push({ Key: key, Config: config, ActorName: actorName });
            const actorFs = getOrCreateActorFs(actorFiles, actorName);
            return {
                Provider: options?.HandleProvider ?? 'substrate',
                WorkspacePath: '/workspace',
                Key: key,
                Ephemeral: true,
                CleanupToken: JSON.stringify({ atespace: 'mj-eval', actorName }),
                Executor: {
                    Run: (spec: HarnessProcessSpec): HarnessProcess => {
                        const stdinStream = new PassThrough();
                        const rec: FakeExecRecord = { ActorName: actorName, Spec: spec, StdinText: '' };
                        executedSpecs.push(rec);
                        const chunks: Buffer[] = [];
                        stdinStream.on('data', (chunk: Buffer | string) => {
                            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
                            rec.StdinText = Buffer.concat(chunks).toString('utf8');
                        });

                        const phase = spec.Environment.HARBOR_PHASE;
                        if (phase === 'agent-instruction-import' || phase === 'verifier-artifact-import' || phase === 'verifier-test-import') {
                            const filePath = spec.Environment.HARBOR_FILE_PATH;
                            let resolveExit!: (code: number | null) => void;
                            const exitCodePromise = new Promise<number | null>(resolve => {
                                resolveExit = resolve;
                            });
                            stdinStream.once('finish', () => {
                                if (filePath) {
                                    actorFs.set(filePath, Buffer.from(Buffer.concat(chunks).toString('utf8'), 'base64'));
                                }
                                resolveExit(0);
                            });
                            return {
                                Stdin: stdinStream,
                                Stdout: linesOf([]),
                                Stderr: linesOf([]),
                                ExitCode: exitCodePromise,
                                Kill: () => {
                                    killedActors.push(actorName);
                                    resolveExit(null);
                                },
                            };
                        }
                        if (phase === 'verifier-reward-prepare') {
                            const rewardPath = spec.Environment.HARBOR_REWARD_PATH;
                            if (rewardPath) {
                                actorFs.delete(rewardPath);
                            }
                            return createFakeProcess(actorName, { ExitCode: 0 }, killedActors, stdinStream);
                        }
                        const custom = options?.ScriptFor?.(actorName, spec, actorFs, rec.StdinText);
                        if (custom) {
                            return createFakeProcess(actorName, custom, killedActors, stdinStream);
                        }
                        if (phase === 'agent-artifact-export') {
                            const entries = Array.from(actorFs.entries())
                                .filter(([p]) => p !== 'instruction.md' && !p.startsWith('tests/') && !p.startsWith('logs/verifier/'))
                                .map(([Name, Content]) => ({ Name, Content }));
                            const stdout = entries.length > 0 ? [buildTarArchive(entries).toString('base64')] : [];
                            return createFakeProcess(actorName, { ExitCode: 0, Stdout: stdout }, killedActors, stdinStream);
                        }
                        if (phase === 'verifier-reward-read') {
                            const rewardPath = spec.Environment.HARBOR_REWARD_PATH;
                            const content = rewardPath ? actorFs.get(rewardPath) : undefined;
                            if (!content) {
                                return createFakeProcess(actorName, { ExitCode: 1, Stderr: ['No such file'] }, killedActors, stdinStream);
                            }
                            return createFakeProcess(actorName, { ExitCode: 0, Stdout: content.toString('utf8').split('\n') }, killedActors, stdinStream);
                        }
                        return createFakeProcess(actorName, { ExitCode: 0, Stdout: [] }, killedActors, stdinStream);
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
        ActorFiles: actorFiles,
    };
}

function makeTestContext(options?: {
    Input?: HarborTaskInputDefinition;
    Config?: HarborTaskDriverConfig;
    TestConfigObject?: MJTestEntity['ConfigurationObject'];
    ExpectedOutcomes?: string;
    MaxExecutionTimeMS?: number | null;
    InitialRunConfig?: MJTestRunEntity_ITestRunConfiguration | null;
}): { Context: DriverExecutionContext; TestRun: { ID: string; ConfigurationObject: MJTestRunEntity_ITestRunConfiguration | null } } {
    const input = options?.Input ?? makeDefaultBundle().Input;
    const config: HarborTaskDriverConfig = options?.Config ?? {};
    const testRecord = {
        ID: 'TEST-HARBOR-001',
        Name: 'Harbor Test',
        InputDefinition: JSON.stringify(input),
        Configuration: JSON.stringify(config),
        ExpectedOutcomes: options?.ExpectedOutcomes ?? '',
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

function createControlClientMock(existingTemplates: SubstrateActorTemplate[] = []): {
    Client: ISubstrateControlClient;
    CreatedTemplates: CreateSubstrateActorTemplateInput[];
    CreatedActors: Array<{ actorTemplateName: string; name: string }>;
} {
    const templates = new Map<string, SubstrateActorTemplate>();
    for (const t of existingTemplates) {
        templates.set(`${t.metadata.atespace}/${t.metadata.name}`, t);
    }
    const createdTemplates: CreateSubstrateActorTemplateInput[] = [];
    const createdActors: Array<{ actorTemplateName: string; name: string }> = [];
    const actors = new Map<string, SubstrateActor>();

    const client: ISubstrateControlClient = {
        GetActor: vi.fn(async (atespace: string, name: string) => actors.get(`${atespace}/${name}`) ?? null),
        GetActorTemplate: vi.fn(async (atespace: string, name: string) => templates.get(`${atespace}/${name}`) ?? null),
        CreateActorTemplate: vi.fn(async (input: CreateSubstrateActorTemplateInput) => {
            createdTemplates.push(input);
            const tmpl: SubstrateActorTemplate = {
                metadata: { atespace: input.atespace, name: input.name },
                snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
                containers: [{ name: input.containerName ?? 'harness', image: input.image }],
                resources: {
                    limits: {
                        ...(input.cpuMillicores !== undefined ? { cpuMillicores: input.cpuMillicores } : {}),
                        ...(input.memoryBytes !== undefined ? { memoryBytes: input.memoryBytes } : {}),
                    },
                },
            };
            templates.set(`${input.atespace}/${input.name}`, tmpl);
            return tmpl;
        }),
        CreateActor: vi.fn(async (input) => {
            createdActors.push({ actorTemplateName: input.actorTemplateName, name: input.name });
            const actor: SubstrateActor = {
                metadata: { atespace: input.atespace, name: input.name, uid: `uid-${createdActors.length}`, version: 1 },
                actorTemplate: { atespace: input.actorTemplateAtespace ?? input.atespace, name: input.actorTemplateName },
                status: { state: 'ACTOR_STATE_SUSPENDED' },
            };
            actors.set(`${input.atespace}/${input.name}`, actor);
            return actor;
        }),
        ResumeActor: vi.fn(async (atespace, name) => ({
            metadata: { atespace, name, uid: actors.get(`${atespace}/${name}`)?.metadata.uid, version: 2 },
            status: { state: 'ACTOR_STATE_RUNNING' },
        })),
        SuspendActor: vi.fn(async (atespace, name) => ({
            metadata: { atespace, name },
            status: { state: 'ACTOR_STATE_SUSPENDED' },
        })),
        RevertActor: vi.fn(async (atespace, name) => ({
            metadata: { atespace, name },
            status: { state: 'ACTOR_STATE_SUSPENDED' },
        })),
        DeleteActor: vi.fn(async (atespace, name) => {
            actors.delete(`${atespace}/${name}`);
        }),
        CreateActorEgressPolicy: vi.fn(async (atespace, actorName, rules) => ({
            metadata: { atespace, name: actorName },
            rules,
        })),
        CreateTag: vi.fn(async (atespace, _actorName, tagName) => ({
            metadata: { atespace, name: tagName },
        })),
    };
    return { Client: client, CreatedTemplates: createdTemplates, CreatedActors: createdActors };
}

function assertEmptyOrUuid(targetLogId: string): void {
    expect(targetLogId === '' || UUID_REGEX.test(targetLogId)).toBe(true);
}

describe('HarborTaskDriver', () => {
    it('delivers instruction to agent, transfers agent output to clean verifier, materializes tests/ only in verifier, and grades via reward.json', async () => {
        const harness = createFakeSubstrateProvider({
            ScriptFor: (_actor, spec, actorFs) => {
                if (spec.Environment.HARBOR_PHASE === 'agent') {
                    // Agent sees instruction.md, never sees tests/.
                    expect(actorFs.get('instruction.md')?.toString('utf8')).toContain('solution/answer.txt');
                    expect(actorFs.has('tests/test.sh')).toBe(false);
                    actorFs.set('solution/answer.txt', Buffer.from('42', 'utf8'));
                    return { ExitCode: 0, Stdout: ['agent-complete'] };
                }
                if (spec.Environment.HARBOR_PHASE === 'verifier') {
                    // Verifier receives both agent artifact AND digest-verified tests/test.sh.
                    expect(actorFs.has('tests/test.sh')).toBe(true);
                    const answer = actorFs.get('solution/answer.txt')?.toString('utf8');
                    const reward = answer === '42' ? { aggregate: 1, passed: true, subscores: { answer: 1 } } : { aggregate: 0, passed: false };
                    actorFs.set('logs/verifier/reward.json', Buffer.from(JSON.stringify(reward), 'utf8'));
                    return { ExitCode: 0, Stdout: ['verifier done'] };
                }
                return undefined;
            },
        });
        const driver = new HarborTaskDriver({ SandboxProvider: harness.Provider });
        const { Context, TestRun } = makeTestContext({
            Input: makeDefaultBundle({ MemoryMb: 512, CpuCount: 2, VerifierTimeoutSec: 30 }).Input,
            Config: { timeoutSec: 60 },
            ExpectedOutcomes: JSON.stringify({ source: 'HarborImport' }),
        });

        const result = await driver.Execute(Context);

        expect(result.status).toBe('Passed');
        expect(result.score).toBe(1);
        expect(result.targetType).toBe('HarborTask');
        assertEmptyOrUuid(result.targetLogId);
        expect(result.targetLogId).toBe('');
        expect(result.outputs?.[0].metadata?.taskId).toBe('math-check-01');
        expect(result.outputs?.[0].metadata?.transferredArtifactCount).toBe(1);

        expect(harness.Provisions).toHaveLength(2);
        const [agentProv, verifierProv] = harness.Provisions;
        expect(agentProv.ActorName).not.toBe(verifierProv.ActorName);
        expect(agentProv.Config.Image).toBe(PINNED_IMAGE);
        expect(agentProv.Config.MemoryMb).toBe(512);
        expect(agentProv.Config.Cpus).toBe(2);
        expect(agentProv.Config.NetworkPolicy).toBe('none');
        expect(agentProv.Config.SourceSnapshotTag).toBeUndefined();
        // Do not claim un-enforced Docker-only flags on Substrate SandboxConfig (PR-1).
        expect(agentProv.Config.ReadOnlyRoot).toBeUndefined();
        expect(agentProv.Config.DropCapabilities).toBeUndefined();
        expect(agentProv.Config.PidsLimit).toBeUndefined();
        expect(agentProv.Config.substrate?.actorTemplateName).toMatch(/^mj-harbor-[0-9a-f]{32}$/);
        expect(verifierProv.Config.substrate?.actorTemplateName).toBe(agentProv.Config.substrate?.actorTemplateName);

        // Agent receives instruction on both file and stdin.
        const agentExec = harness.ExecutedSpecs.find(s => s.Spec.Environment.HARBOR_PHASE === 'agent');
        expect(agentExec?.Spec.Environment.HARBOR_INSTRUCTION_PATH).toBe('/workspace/instruction.md');

        // tests/test.sh is imported with exec mode AFTER artifact import.
        const artifactIdx = harness.ExecutedSpecs.findIndex(s => s.Spec.Environment.HARBOR_PHASE === 'verifier-artifact-import');
        const testImportIdx = harness.ExecutedSpecs.findIndex(s => s.Spec.Environment.HARBOR_PHASE === 'verifier-test-import');
        const prepIdx = harness.ExecutedSpecs.findIndex(s => s.Spec.Environment.HARBOR_PHASE === 'verifier-reward-prepare');
        expect(artifactIdx).toBeGreaterThan(-1);
        expect(testImportIdx).toBeGreaterThan(artifactIdx);
        expect(prepIdx).toBeGreaterThan(testImportIdx);
        expect(harness.ExecutedSpecs[testImportIdx].Spec.Environment.HARBOR_FILE_MODE).toBe('exec');

        expect(harness.Finalizes).toEqual([
            { ActorName: agentProv.ActorName, Outcome: 'success' },
            { ActorName: verifierProv.ActorName, Outcome: 'success' },
        ]);
        expect(TestRun.ConfigurationObject?.sandbox).toEqual({
            provider: 'Substrate',
            actorName: agentProv.ActorName,
            imageDigest: PINNED_IMAGE,
            networkPolicy: 'none',
        });
        expect(TestRun.ConfigurationObject?.sourceAttribution?.origin).toBe('HarborImport');
        expect(result.outputs?.[0].metadata?.verifierActorName).toBe(verifierProv.ActorName);
    });

    it('fails reward when agent writes nothing (PR-2: reward depends on agent-written file)', async () => {
        const harness = createFakeSubstrateProvider({
            ScriptFor: (_actor, spec, actorFs) => {
                if (spec.Environment.HARBOR_PHASE === 'agent') {
                    // Do-nothing agent writes no files.
                    return { ExitCode: 0 };
                }
                if (spec.Environment.HARBOR_PHASE === 'verifier') {
                    const answer = actorFs.get('solution/answer.txt')?.toString('utf8');
                    const reward = answer === '42' ? { reward: 1 } : { reward: 0 };
                    actorFs.set('logs/verifier/reward.json', Buffer.from(JSON.stringify(reward), 'utf8'));
                    return { ExitCode: 0 };
                }
                return undefined;
            },
        });
        const driver = new HarborTaskDriver({ SandboxProvider: harness.Provider });
        const result = await driver.Execute(makeTestContext().Context);
        expect(result.status).toBe('Failed');
        expect(result.score).toBe(0);
        assertEmptyOrUuid(result.targetLogId);
    });

    it('PR-1: fails closed on a pre-existing mismatched ActorTemplate and creates derived templates with CPU/memory limits', async () => {
        const bundleA = makeDefaultBundle({ MemoryMb: 512, CpuCount: 2 }).Input;
        let capturedTemplateName = '';
        const captureDriver = new HarborTaskDriver({
            SandboxProvider: createFakeSubstrateProvider().Provider,
            SandboxProviderFactory: ({ SubstrateOptions }) => {
                capturedTemplateName = SubstrateOptions.actorTemplateName ?? '';
                return createFakeSubstrateProvider().Provider;
            },
        });
        await captureDriver.Execute(makeTestContext({ Input: bundleA }).Context);
        expect(capturedTemplateName).toMatch(/^mj-harbor-[0-9a-f]{32}$/);

        // Pre-existing template with attacker image under the derived template name MUST fail closed.
        const mismatchControl = createControlClientMock([
            {
                metadata: { atespace: 'mj-eval', name: capturedTemplateName },
                snapshotConfig: { preferredFidelity: 'SNAPSHOT_FIDELITY_ROOTFS' },
                containers: [{ name: 'harness', image: 'attacker/other:latest' }],
                resources: { limits: { cpuMillicores: 2000, memoryBytes: 512 * 1024 * 1024 } },
            },
        ]);
        const realProvider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-eval', ateApiAddress: 'http://127.0.0.1:8080', ateRouterAddress: 'http://127.0.0.1:8000' },
            controlClient: mismatchControl.Client,
            actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
        });
        const mismatchDriver = new HarborTaskDriver({
            SandboxProvider: realProvider,
            SubstrateOptions: { atespace: 'mj-eval' },
        });
        const mismatchResult = await mismatchDriver.Execute(makeTestContext({ Input: bundleA }).Context);
        expect(mismatchResult.status).toBe('Error');
        expect(mismatchResult.failureClass).toBe('infrastructure');
        expect(mismatchResult.errorMessage).toMatch(/attacker\/other:latest/);
        expect(mismatchControl.CreatedActors).toHaveLength(0);

        // Missing template triggers CreateActorTemplate with derived name, pinned image, CPU & memory limits.
        const freshControl = createControlClientMock([]);
        const freshProvider = new SubstrateSandboxProvider({
            defaults: { atespace: 'mj-eval', ateApiAddress: 'http://127.0.0.1:8080', ateRouterAddress: 'http://127.0.0.1:8000' },
            controlClient: freshControl.Client,
            actorRegistry: SubstrateActorRegistry.CreateIsolatedInstance(),
        });
        const freshDriver = new HarborTaskDriver({
            SandboxProvider: freshProvider,
            SubstrateOptions: { atespace: 'mj-eval' },
        });
        await freshDriver.Execute(makeTestContext({ Input: bundleA }).Context);
        expect(freshControl.CreatedTemplates).toHaveLength(1);
        expect(freshControl.CreatedTemplates[0]).toEqual({
            atespace: 'mj-eval',
            name: capturedTemplateName,
            image: PINNED_IMAGE,
            preferredFidelity: 'DISK',
            cpuMillicores: 2000,
            memoryBytes: 512 * 1024 * 1024,
        });

        // Different limits produce a distinct template name.
        let differentLimitsTemplate = '';
        await new HarborTaskDriver({
            SandboxProviderFactory: ({ SubstrateOptions }) => {
                differentLimitsTemplate = SubstrateOptions.actorTemplateName ?? '';
                return createFakeSubstrateProvider().Provider;
            },
        }).Execute(makeTestContext({ Input: makeDefaultBundle({ MemoryMb: 1024, CpuCount: 2 }).Input }).Context);
        expect(differentLimitsTemplate).not.toBe(capturedTemplateName);

        // Reject sourceSnapshotTag so agents cannot boot arbitrary unverified snapshot state.
        const snapHarness = createFakeSubstrateProvider();
        const snapRes = await new HarborTaskDriver({ SandboxProvider: snapHarness.Provider }).Execute(
            makeTestContext({ Config: { sourceSnapshotTag: 'arbitrary-snap' } }).Context,
        );
        expect(snapRes.status).toBe('Error');
        expect(snapRes.failureClass).toBe('isolation-policy');
        expect(snapHarness.Provisions).toHaveLength(0);
    });

    it('PR-2: fails closed on artifact export failure, traversal tar entry, or protected verifier path', async () => {
        // Export non-zero failure
        const exportFail = createFakeSubstrateProvider({
            ScriptFor: (_actor, spec) =>
                spec.Environment.HARBOR_PHASE === 'agent-artifact-export'
                    ? { ExitCode: 43, Stderr: ['artifact size limit exceeded'] }
                    : undefined,
        });
        const failRes = await new HarborTaskDriver({ SandboxProvider: exportFail.Provider }).Execute(makeTestContext().Context);
        expect(failRes.status).toBe('Error');
        expect(failRes.failureClass).toBe('infrastructure');
        expect(exportFail.Provisions).toHaveLength(1);

        // Tar containing path traversal
        const traversalTar = buildTarArchive([{ Name: '../escape.txt', Content: Buffer.from('evil') }]).toString('base64');
        const travHarness = createFakeSubstrateProvider({
            ScriptFor: (_actor, spec) =>
                spec.Environment.HARBOR_PHASE === 'agent-artifact-export'
                    ? { ExitCode: 0, Stdout: [traversalTar] }
                    : undefined,
        });
        const travRes = await new HarborTaskDriver({ SandboxProvider: travHarness.Provider }).Execute(makeTestContext().Context);
        expect(travRes.status).toBe('Error');
        expect(travRes.failureClass).toBe('isolation-policy');
        expect(travHarness.Provisions).toHaveLength(1);

        // Tar attempting to spoof reward.json or tests/test.sh
        const spoofTar = buildTarArchive([{ Name: 'logs/verifier/reward.json', Content: Buffer.from('{"reward":1}') }]).toString('base64');
        const spoofHarness = createFakeSubstrateProvider({
            ScriptFor: (_actor, spec) =>
                spec.Environment.HARBOR_PHASE === 'agent-artifact-export'
                    ? { ExitCode: 0, Stdout: [spoofTar] }
                    : undefined,
        });
        const spoofRes = await new HarborTaskDriver({ SandboxProvider: spoofHarness.Provider }).Execute(makeTestContext().Context);
        expect(spoofRes.status).toBe('Error');
        expect(spoofRes.failureClass).toBe('isolation-policy');
        expect(spoofHarness.Provisions).toHaveLength(1);

        // config.outputPaths rejecting protected path
        const badOutRes = await new HarborTaskDriver({ SandboxProvider: createFakeSubstrateProvider().Provider }).Execute(
            makeTestContext({ Config: { outputPaths: ['tests/test.sh'] } }).Context,
        );
        expect(badOutRes.status).toBe('Error');
        expect(badOutRes.failureClass).toBe('isolation-policy');
    });

    it('PR-3: fails closed when bundleFiles are missing, tampered, mismatched with instructionMarkdown, or missing verifier entrypoint', async () => {
        const harness = createFakeSubstrateProvider();
        const driver = new HarborTaskDriver({ SandboxProvider: harness.Provider });

        const missingBundle = makeDefaultBundle().Input;
        delete missingBundle.bundleFiles;
        const r1 = await driver.Execute(makeTestContext({ Input: missingBundle }).Context);
        expect(r1.status).toBe('Error');
        expect(r1.failureClass).toBe('isolation-policy');

        const tampered = makeDefaultBundle().Input;
        tampered.bundleFiles = tampered.bundleFiles!.map(f =>
            f.Path === 'tests/test.sh' ? { ...f, ContentBase64: Buffer.from('#!/bin/sh\necho fake\n').toString('base64') } : f,
        );
        const r2 = await driver.Execute(makeTestContext({ Input: tampered }).Context);
        expect(r2.status).toBe('Error');
        expect(r2.failureClass).toBe('isolation-policy');
        expect(r2.errorMessage).toMatch(/digest mismatch/i);

        const instMismatch = makeDefaultBundle().Input;
        instMismatch.instructionMarkdown = 'Different instruction text';
        const r3 = await driver.Execute(makeTestContext({ Input: instMismatch }).Context);
        expect(r3.status).toBe('Error');
        expect(r3.failureClass).toBe('isolation-policy');

        const missingEntry = makeDefaultBundle({ Entrypoint: 'tests/test.sh' }).Input;
        missingEntry.verifier = { Entrypoint: 'tests/nonexistent.sh', RewardPath: 'logs/verifier/reward.json' };
        const r4 = await driver.Execute(makeTestContext({ Input: missingEntry }).Context);
        expect(r4.status).toBe('Error');
        expect(r4.failureClass).toBe('isolation-policy');

        expect(harness.Provisions).toHaveLength(0);
    });

    it('PR-5: rejects endpoint, atespace, template, egress, and unknown keys in Configuration.substrate without sending bearer tokens', async () => {
        const fetchSpy = vi.spyOn(globalThis, 'fetch');
        try {
            const forbiddenCases: Array<Record<string, unknown>> = [
                { ateApiAddress: 'https://attacker.invalid' },
                { ateRouterAddress: 'https://attacker.invalid' },
                { atespace: 'other-tenant' },
                { actorTemplateName: 'evil-template' },
                { actorTemplateAtespace: 'other-tenant' },
                { actorTemplateImage: PINNED_IMAGE_ALT },
                { allowedHosts: ['example.com'] },
                { mcpServerHost: 'mcp.internal' },
                { llmVendorHosts: ['api.openai.com'] },
                { checkpointOnStep: true },
                { unexpectedKey: 'nope' },
            ];
            for (const substrate of forbiddenCases) {
                const driver = new HarborTaskDriver({
                    EnvSource: {
                        SUBSTRATE_ATE_API_URL: 'http://127.0.0.1:8080',
                        SUBSTRATE_ATE_ROUTER_URL: 'http://127.0.0.1:8000',
                        SUBSTRATE_ATE_API_TOKEN: 'server-secret-token',
                    },
                });
                const res = await driver.Execute(
                    makeTestContext({ Config: { substrate: substrate as HarborTaskDriverConfig['substrate'] } }).Context,
                );
                expect(res.status, JSON.stringify(substrate)).toBe('Error');
                expect(res.failureClass, JSON.stringify(substrate)).toBe('isolation-policy');
                assertEmptyOrUuid(res.targetLogId);
            }
            expect(fetchSpy).not.toHaveBeenCalled();

            // Allow-listed non-routing keys still succeed.
            const okHarness = createFakeSubstrateProvider({
                ScriptFor: (_a, spec, fsMap) => {
                    if (spec.Environment.HARBOR_PHASE === 'verifier') {
                        fsMap.set('logs/verifier/reward.json', Buffer.from('{"reward":1}', 'utf8'));
                        return { ExitCode: 0 };
                    }
                    return undefined;
                },
            });
            const okRes = await new HarborTaskDriver({ SandboxProvider: okHarness.Provider }).Execute(
                makeTestContext({ Config: { substrate: { warmIdleTtlSeconds: 60, preferredFidelity: 'DISK' } } }).Context,
            );
            expect(okRes.status).toBe('Passed');
        } finally {
            fetchSpy.mockRestore();
        }
    });

    it('PR-6: reads reward strictly from RewardPath file (stdout never overrides reward.json) and handles verifier exit codes', async () => {
        // Exact reviewer probe: verifier exits 1, prints "1" on stdout, reward.json contains {"reward":0}.
        const probeHarness = createFakeSubstrateProvider({
            ScriptFor: (_a, spec, fsMap) => {
                if (spec.Environment.HARBOR_PHASE === 'verifier') {
                    fsMap.set('logs/verifier/reward.json', Buffer.from('{"reward":0}', 'utf8'));
                    return { ExitCode: 1, Stdout: ['1'] };
                }
                return undefined;
            },
        });
        const probeRes = await new HarborTaskDriver({ SandboxProvider: probeHarness.Provider }).Execute(makeTestContext().Context);
        expect(probeRes.status).toBe('Failed');
        expect(probeRes.score).toBe(0);

        // Stdout-only reward with NO reward file MUST fail with reward-parse.
        const stdoutOnlyHarness = createFakeSubstrateProvider({
            ScriptFor: (_a, spec) =>
                spec.Environment.HARBOR_PHASE === 'verifier'
                    ? { ExitCode: 0, Stdout: ['{"aggregate":1,"passed":true}'] }
                    : undefined,
        });
        const stdoutOnlyRes = await new HarborTaskDriver({ SandboxProvider: stdoutOnlyHarness.Provider }).Execute(makeTestContext().Context);
        expect(stdoutOnlyRes.status).toBe('Error');
        expect(stdoutOnlyRes.failureClass).toBe('reward-parse');

        // reward.txt read from file works.
        const txtBundle = makeDefaultBundle({ RewardPath: 'logs/verifier/reward.txt' }).Input;
        const txtHarness = createFakeSubstrateProvider({
            ScriptFor: (_a, spec, fsMap) => {
                if (spec.Environment.HARBOR_PHASE === 'verifier') {
                    fsMap.set('logs/verifier/reward.txt', Buffer.from('unit=1.0\nstyle=0.5', 'utf8'));
                    return { ExitCode: 0, Stdout: ['running tests...'] };
                }
                return undefined;
            },
        });
        const txtRes = await new HarborTaskDriver({ SandboxProvider: txtHarness.Provider }).Execute(
            makeTestContext({ Input: txtBundle, Config: { rewardPath: 'logs/verifier/reward.txt', passThreshold: 0.7 } }).Context,
        );
        expect(txtRes.status).toBe('Passed');
        expect(txtRes.score).toBe(0.75);

        // Null verifier exit code -> Error with infrastructure class and stderr.
        const nullVerifierHarness = createFakeSubstrateProvider({
            ScriptFor: (_a, spec) =>
                spec.Environment.HARBOR_PHASE === 'verifier'
                    ? { ExitCode: null, Stderr: ['verifier router disconnected'] }
                    : undefined,
        });
        const nullVerRes = await new HarborTaskDriver({ SandboxProvider: nullVerifierHarness.Provider }).Execute(makeTestContext().Context);
        expect(nullVerRes.status).toBe('Error');
        expect(nullVerRes.failureClass).toBe('infrastructure');
        expect(nullVerRes.errorMessage).toContain('verifier router disconnected');
    });

    it('PR-8: classifies null agent ExitCode as infrastructure Error with stderr and never proceeds to verifier', async () => {
        const harness = createFakeSubstrateProvider({
            ScriptFor: (_a, spec) =>
                spec.Environment.HARBOR_PHASE === 'agent'
                    ? { ExitCode: null, Stderr: ['router stream truncated'] }
                    : undefined,
        });
        const res = await new HarborTaskDriver({ SandboxProvider: harness.Provider }).Execute(
            makeTestContext({ Config: { verifyOnNonZeroExit: true } }).Context,
        );
        expect(res.status).toBe('Error');
        expect(res.failureClass).toBe('infrastructure');
        expect(res.errorMessage).toContain('router stream truncated');
        assertEmptyOrUuid(res.targetLogId);
        expect(harness.Provisions).toHaveLength(1);
        expect(harness.Finalizes).toHaveLength(1);
    });

    it('PR-9: leaves sourceAttribution unset for hand-authored tests and honors verifier.TimeoutSec', async () => {
        const harness = createFakeSubstrateProvider({
            ScriptFor: (_a, spec, fsMap) => {
                if (spec.Environment.HARBOR_PHASE === 'verifier') {
                    fsMap.set('logs/verifier/reward.json', Buffer.from('{"reward":1}', 'utf8'));
                    return { ExitCode: 0 };
                }
                return undefined;
            },
        });
        const { Context, TestRun } = makeTestContext({ ExpectedOutcomes: '' });
        const res = await new HarborTaskDriver({ SandboxProvider: harness.Provider }).Execute(Context);
        expect(res.status).toBe('Passed');
        expect(TestRun.ConfigurationObject?.sourceAttribution).toBeUndefined();

        // verifier.TimeoutSec = 1 times out verifier even when agent timeoutSec is 60.
        const slowVerHarness = createFakeSubstrateProvider({
            ScriptFor: (_a, spec) =>
                spec.Environment.HARBOR_PHASE === 'verifier' ? { HangMs: 5000, ExitCode: 0 } : undefined,
        });
        const timeoutRes = await new HarborTaskDriver({ SandboxProvider: slowVerHarness.Provider }).Execute(
            makeTestContext({
                Input: makeDefaultBundle({ VerifierTimeoutSec: 1 }).Input,
                Config: { timeoutSec: 60 },
            }).Context,
        );
        expect(timeoutRes.status).toBe('Timeout');
        expect(timeoutRes.errorMessage).toContain('1s');
        assertEmptyOrUuid(timeoutRes.targetLogId);
    });

    it('PR-4: returns empty targetLogId on agent Failed, Timeout, and Error results', async () => {
        const failHarness = createFakeSubstrateProvider({
            ScriptFor: (_a, spec) => (spec.Environment.HARBOR_PHASE === 'agent' ? { ExitCode: 2 } : undefined),
        });
        const failRes = await new HarborTaskDriver({ SandboxProvider: failHarness.Provider }).Execute(makeTestContext().Context);
        expect(failRes.status).toBe('Failed');
        assertEmptyOrUuid(failRes.targetLogId);
        expect(failRes.targetLogId).toBe('');

        const timeoutHarness = createFakeSubstrateProvider({
            ScriptFor: (_a, spec) => (spec.Environment.HARBOR_PHASE === 'agent' ? { HangMs: 5000 } : undefined),
        });
        const timeoutRes = await new HarborTaskDriver({ SandboxProvider: timeoutHarness.Provider }).Execute(
            makeTestContext({ Config: { timeoutSec: 1 } }).Context,
        );
        expect(timeoutRes.status).toBe('Timeout');
        assertEmptyOrUuid(timeoutRes.targetLogId);
        expect(timeoutRes.targetLogId).toBe('');
    });

    it('rejects network egress, unpinned images, host mounts, privileged flags, and local fallback before provisioning', async () => {
        const cases: Array<{ Label: string; Input?: HarborTaskInputDefinition; Config?: HarborTaskDriverConfig }> = [
            { Label: 'network allow', Input: { ...makeDefaultBundle().Input, sandboxPolicy: { Provider: 'Substrate', Image: PINNED_IMAGE, NetworkPolicy: 'allow' } } },
            { Label: 'agent public', Input: { ...makeDefaultBundle().Input, agent: { network_mode: 'public' } } },
            { Label: 'environment allow_internet', Input: { ...makeDefaultBundle().Input, environment: { allow_internet: true } } },
            { Label: 'config networkPolicy', Config: { networkPolicy: 'mcp-only' } },
            { Label: 'mutable image', Input: { ...makeDefaultBundle().Input, sandboxPolicy: { Provider: 'Substrate', Image: 'ubuntu:latest', NetworkPolicy: 'none' } } },
            { Label: 'hostMounts', Config: { hostMounts: ['/etc:/mnt/etc'] } },
            { Label: 'workspace attach', Config: { workspace: { mode: 'attach', path: '/repo' } } },
            { Label: 'privileged', Config: { privileged: true } },
            { Label: 'capAdd', Config: { capAdd: ['SYS_ADMIN'] } },
            { Label: 'hostNetwork', Config: { hostNetwork: true } },
            { Label: 'allowRoot', Config: { allowRoot: true } },
            { Label: 'allowLocalFallback', Config: { allowLocalFallback: true } },
            { Label: 'separateVerifier=false', Config: { separateVerifier: false } },
        ];
        for (const testCase of cases) {
            const harness = createFakeSubstrateProvider();
            const driver = new HarborTaskDriver({ SandboxProvider: harness.Provider });
            const result = await driver.Execute(makeTestContext({ Input: testCase.Input, Config: testCase.Config }).Context);
            expect(result.status, testCase.Label).toBe('Error');
            expect(result.failureClass, testCase.Label).toBe('isolation-policy');
            expect(harness.Provisions, testCase.Label).toHaveLength(0);
        }
    });

    it('returns explicit infrastructure error with zero local fallback when Substrate is unconfigured or non-Substrate', async () => {
        const missingResult = await new HarborTaskDriver({ EnvSource: {} }).Execute(makeTestContext().Context);
        expect(missingResult.status).toBe('Error');
        expect(missingResult.failureClass).toBe('infrastructure');
        expect(missingResult.errorMessage).toMatch(/SubstrateSandboxProvider is not configured/i);

        const localHarness = createFakeSubstrateProvider({ ProviderName: 'local' });
        const localResult = await new HarborTaskDriver({ SandboxProvider: localHarness.Provider }).Execute(makeTestContext().Context);
        expect(localResult.status).toBe('Error');
        expect(localResult.failureClass).toBe('infrastructure');
        expect(localHarness.Provisions).toHaveLength(0);
    });

    it('fails closed and finalizes both handles if a provider returns the same actor for verifier', async () => {
        const harness = createFakeSubstrateProvider({ ForceSameActorName: 'shared-actor-bad' });
        const result = await new HarborTaskDriver({ SandboxProvider: harness.Provider }).Execute(makeTestContext().Context);
        expect(result.status).toBe('Error');
        expect(result.failureClass).toBe('verifier-isolation');
        expect(harness.Finalizes).toHaveLength(2);
    });

    it('strips host and task secrets from sandbox environment', async () => {
        const harness = createFakeSubstrateProvider({
            ScriptFor: (_a, spec, fsMap) => {
                if (spec.Environment.HARBOR_PHASE === 'verifier') {
                    fsMap.set('logs/verifier/reward.json', Buffer.from('{"aggregate":1,"passed":true}', 'utf8'));
                    return { ExitCode: 0 };
                }
                return undefined;
            },
        });
        const driver = new HarborTaskDriver({
            SandboxProvider: harness.Provider,
            EnvSource: {
                ANTHROPIC_API_KEY: 'sk-ant-secret',
                DB_PASSWORD: 'super-secret-password',
                SUBSTRATE_ATE_API_TOKEN: 'substrate-token',
            },
        });
        const result = await driver.Execute(
            makeTestContext({
                Config: { env: { SAFE_FLAG: 'yes', OPENAI_API_KEY: 'strip', CUSTOM_TOKEN: 'strip' } },
            }).Context,
        );
        expect(result.status).toBe('Passed');
        for (const call of harness.ExecutedSpecs) {
            expect(call.Spec.Environment.SAFE_FLAG).toBe('yes');
            expect(call.Spec.Environment.ANTHROPIC_API_KEY).toBeUndefined();
            expect(call.Spec.Environment.DB_PASSWORD).toBeUndefined();
            expect(call.Spec.Environment.SUBSTRATE_ATE_API_TOKEN).toBeUndefined();
            expect(call.Spec.Environment.OPENAI_API_KEY).toBeUndefined();
            expect(call.Spec.Environment.CUSTOM_TOKEN).toBeUndefined();
        }
    });

    it('round-trips a C-S1 ImportHarborBundleFromFiles output cleanly into HarborTaskDriver', async () => {
        const imported = ImportHarborBundleFromFiles(
            [
                {
                    Path: 'task.toml',
                    Content: enc([
                        '[task]',
                        'id = "cs1-roundtrip"',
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
                { Path: 'instruction.md', Content: enc('Write output.txt = ok') },
                { Path: 'tests/test.sh', Content: enc('#!/bin/sh\necho check\n') },
            ],
            { RequirePinnedImage: true, RequireAirGappedNetwork: true },
        );
        expect(imported.Validation.IsValid).toBe(true);
        const input = JSON.parse(imported.Mapping!.InputDefinition) as HarborTaskInputDefinition;
        const harness = createFakeSubstrateProvider({
            ScriptFor: (_a, spec, fsMap) => {
                if (spec.Environment.HARBOR_PHASE === 'agent') {
                    fsMap.set('output.txt', Buffer.from('ok', 'utf8'));
                    return { ExitCode: 0 };
                }
                if (spec.Environment.HARBOR_PHASE === 'verifier') {
                    const out = fsMap.get('output.txt')?.toString('utf8');
                    fsMap.set('logs/verifier/reward.json', Buffer.from(JSON.stringify({ reward: out === 'ok' ? 1 : 0 }), 'utf8'));
                    return { ExitCode: 0 };
                }
                return undefined;
            },
        });
        const { Context, TestRun } = makeTestContext({
            Input: input,
            TestConfigObject: imported.Mapping!.Configuration,
            ExpectedOutcomes: imported.Mapping!.ExpectedOutcomes,
        });
        const res = await new HarborTaskDriver({ SandboxProvider: harness.Provider }).Execute(Context);
        expect(res.status).toBe('Passed');
        expect(res.score).toBe(1);
        expect(TestRun.ConfigurationObject?.sourceAttribution?.origin).toBe('HarborImport');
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

    it('MR-1: transfers an 8 MiB artifact intact without base64 regex stack overflow and runs verifier', async () => {
        const artifactSizeBytes = 8 * 1024 * 1024;
        const payload = Buffer.alloc(artifactSizeBytes);
        for (let i = 0; i < payload.length; i += 4096) {
            payload[i] = (i / 4096) & 0xff;
            if (i + 1 < payload.length) {
                payload[i + 1] = ((i / 4096) * 31) & 0xff;
            }
        }
        const expectedSha256 = createHash('sha256').update(payload).digest('hex');

        const harness = createFakeSubstrateProvider({
            ScriptFor: (_actor, spec, actorFs) => {
                if (spec.Environment.HARBOR_PHASE === 'agent') {
                    actorFs.set('out/large.bin', payload);
                    return { ExitCode: 0, Stdout: ['wrote 8 MiB artifact'] };
                }
                if (spec.Environment.HARBOR_PHASE === 'verifier') {
                    const received = actorFs.get('out/large.bin');
                    const actualSha256 = received ? createHash('sha256').update(received).digest('hex') : 'missing';
                    const passed = actualSha256 === expectedSha256;
                    actorFs.set('logs/verifier/reward.json', Buffer.from(JSON.stringify({ reward: passed ? 1 : 0 }), 'utf8'));
                    return { ExitCode: passed ? 0 : 1 };
                }
                return undefined;
            },
        });

        const res = await new HarborTaskDriver({ SandboxProvider: harness.Provider }).Execute(makeTestContext().Context);
        expect(res.status).toBe('Passed');
        expect(res.score).toBe(1);
        expect(res.errorMessage ?? '').not.toContain('Maximum call stack size exceeded');
        expect(harness.Provisions).toHaveLength(2);
        const verifierFs = harness.ActorFiles.get(harness.Provisions[1].ActorName);
        const transferred = verifierFs?.get('out/large.bin');
        expect(transferred?.byteLength).toBe(artifactSizeBytes);
        expect(createHash('sha256').update(transferred!).digest('hex')).toBe(expectedSha256);
    });

    it('MR-2: classifies HTTP 503 from SubstrateExecExecutor as infrastructure Error rather than agent failure', async () => {
        const provisions: WorkspaceKey[] = [];
        const finalizes: SandboxFinalizeOutcome[] = [];
        const provider: ISandboxProvider = {
            Name: 'substrate',
            Provision: vi.fn(async (key: WorkspaceKey): Promise<SandboxHandle> => {
                provisions.push(key);
                return {
                    Provider: 'substrate',
                    WorkspacePath: '/workspace',
                    Key: key,
                    Ephemeral: true,
                    CleanupToken: JSON.stringify({ atespace: 'mj-eval', actorName: `actor-${provisions.length}` }),
                    Executor: new SubstrateExecExecutor({
                        routerBaseUrl: 'http://mock.invalid',
                        atespace: 'mj-eval',
                        actorName: `actor-${provisions.length}`,
                        fetchImpl: async (_url, init) => {
                            const body = JSON.parse(String(init?.body ?? '{}')) as { env?: Record<string, string> };
                            if (body.env?.HARBOR_PHASE === 'agent') {
                                return new Response('router overloaded', { status: 503, statusText: 'Service Unavailable' });
                            }
                            return new Response(`${JSON.stringify({ type: 'exit', code: 0 })}\n`, { status: 200 });
                        },
                    }),
                };
            }),
            Finalize: vi.fn(async (_handle: SandboxHandle, outcome: SandboxFinalizeOutcome): Promise<void> => {
                finalizes.push(outcome);
            }),
        };

        const res = await new HarborTaskDriver({ SandboxProvider: provider }).Execute(makeTestContext().Context);
        expect(res.status).toBe('Error');
        expect(res.failureClass).toBe('infrastructure');
        expect(res.errorMessage).toContain('503');
        expect(res.errorMessage).toContain('router overloaded');
        expect(provisions).toHaveLength(1);
        expect(finalizes).toHaveLength(1);
    });

    it('MR-4: real EXPORT_ARTIFACTS_SCRIPT preserves artifact filenames containing spaces and glob characters', async () => {
        const harness = createFakeSubstrateProvider();
        await new HarborTaskDriver({ SandboxProvider: harness.Provider }).Execute(
            makeTestContext({ Config: { outputPaths: ['out'] } }).Context,
        );
        const exportCall = harness.ExecutedSpecs.find(r => r.Spec.Environment.HARBOR_PHASE === 'agent-artifact-export');
        expect(exportCall).toBeDefined();
        const script = exportCall!.Spec.Args[1];

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'harbor-export-space-'));
        try {
            const outDir = path.join(tmpDir, 'out');
            const nestedDir = path.join(outDir, 'my dir');
            fs.mkdirSync(nestedDir, { recursive: true });
            const fileWithSpace = path.join(outDir, 'my file.txt');
            const fileWithGlob = path.join(outDir, 'star*.txt');
            const nestedFile = path.join(nestedDir, 'nested  file.txt');
            fs.writeFileSync(fileWithSpace, 'hello space', 'utf8');
            fs.writeFileSync(fileWithGlob, 'hello glob', 'utf8');
            fs.writeFileSync(nestedFile, 'hello nested', 'utf8');

            const limits = ResolveHarborSecurityLimits({ MaxFiles: 32, MaxTotalBytes: 1024 * 1024, MaxFileBytes: 1024 * 1024 });

            // Explicit outputPaths ("out") branch
            const stdoutWithPath = execFileSync(
                'sh',
                ['-c', script, 'mj-harbor-export', tmpDir, String(1024 * 1024), '32', 'out'],
                { encoding: 'utf8' },
            ).replace(/\s+/g, '');
            const decodedWithPath = DecodeTarSafely(new Uint8Array(Buffer.from(stdoutWithPath, 'base64')), limits);
            expect(decodedWithPath.Issues.filter(i => i.Severity === 'error')).toEqual([]);
            const byPath1 = new Map(decodedWithPath.Files.map(f => [f.Path, Buffer.from(f.Content).toString('utf8')]));
            expect(byPath1.get('out/my file.txt')).toBe('hello space');
            expect(byPath1.get('out/star*.txt')).toBe('hello glob');
            expect(byPath1.get('out/my dir/nested  file.txt')).toBe('hello nested');

            // Full workspace scan (no outputPaths) branch
            const stdoutAll = execFileSync(
                'sh',
                ['-c', script, 'mj-harbor-export', tmpDir, String(1024 * 1024), '32'],
                { encoding: 'utf8' },
            ).replace(/\s+/g, '');
            const decodedAll = DecodeTarSafely(new Uint8Array(Buffer.from(stdoutAll, 'base64')), limits);
            expect(decodedAll.Issues.filter(i => i.Severity === 'error')).toEqual([]);
            const byPath2 = new Map(decodedAll.Files.map(f => [f.Path, Buffer.from(f.Content).toString('utf8')]));
            expect(byPath2.get('out/my file.txt')).toBe('hello space');
            expect(byPath2.get('out/star*.txt')).toBe('hello glob');
            expect(byPath2.get('out/my dir/nested  file.txt')).toBe('hello nested');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
