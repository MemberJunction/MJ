import { ChatMessageRole, ChatParams } from '@memberjunction/ai';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BaseHarnessLLM } from '../BaseHarnessLLM.js';
import { CliProcessPool } from '../CliProcessPool.js';
import type {
    CliInvocationSpec,
    CliParsedResponse,
    CliProcessResult,
    CliProcessRunner,
    CliStreamChunkResult,
    FormattedCliPrompt,
    WarmWorkerHandle,
    WarmWorkerKey,
} from '../types.js';

interface RecordedTurn {
    WorkerId: string;
    PromptText: string;
    SystemPrompt: string | undefined;
}

class FakeWarmWorker implements WarmWorkerHandle {
    public readonly Id: string;
    public Alive = true;
    public Disposed = false;
    public TurnCount = 0;
    private readonly onTurn: (
        worker: FakeWarmWorker,
        promptText: string,
        systemPrompt: string | undefined,
        signal?: AbortSignal
    ) => Promise<CliParsedResponse>;

    constructor(
        id: string,
        onTurn: (
            worker: FakeWarmWorker,
            promptText: string,
            systemPrompt: string | undefined,
            signal?: AbortSignal
        ) => Promise<CliParsedResponse>
    ) {
        this.Id = id;
        this.onTurn = onTurn;
    }

    public IsAlive(): boolean {
        return this.Alive && !this.Disposed;
    }

    public async ExecuteTurn(
        promptText: string,
        systemPrompt: string | undefined,
        signal?: AbortSignal
    ): Promise<CliParsedResponse> {
        this.TurnCount += 1;
        return this.onTurn(this, promptText, systemPrompt, signal);
    }

    public async Dispose(): Promise<void> {
        this.Alive = false;
        this.Disposed = true;
    }
}

class TestPooledHarnessLLM extends BaseHarnessLLM {
    public readonly VendorName: string;
    public readonly PoolingEnabled: boolean;
    private readonly workerFactory: (key: WarmWorkerKey, params: ChatParams) => Promise<WarmWorkerHandle>;

    constructor(options: {
        VendorName?: string;
        PoolingEnabled: boolean;
        ApiKeyConfig?: Record<string, unknown>;
        ProcessRunner: CliProcessRunner;
        ProcessPool: CliProcessPool;
        WorkerFactory?: (key: WarmWorkerKey, params: ChatParams) => Promise<WarmWorkerHandle>;
    }) {
        super(
            options.ApiKeyConfig ? JSON.stringify(options.ApiKeyConfig) : '',
            options.ProcessRunner,
            options.ProcessPool
        );
        this.VendorName = options.VendorName ?? 'Test CLI';
        this.PoolingEnabled = options.PoolingEnabled;
        this.workerFactory =
            options.WorkerFactory ??
            (() => Promise.reject(new Error('No test worker factory provided')));
    }

    public override get SupportsWarmPooling(): boolean {
        return this.PoolingEnabled;
    }

    public override get VendorKey(): string {
        return this.VendorName;
    }

    protected override get DefaultBinaryName(): string {
        return 'test-cli';
    }

    protected override CreateWarmWorker(
        key: WarmWorkerKey,
        params: ChatParams
    ): Promise<WarmWorkerHandle> {
        return this.workerFactory(key, params);
    }

    protected override BuildOneShotInvocation(
        params: ChatParams,
        formatted: FormattedCliPrompt,
        streaming: boolean
    ): CliInvocationSpec {
        return {
            Command: this.ResolveBinaryPath(),
            Args: ['--model', params.model, ...(streaming ? ['--stream'] : [])],
            Stdin: formatted.CombinedPrompt,
            Env: this.BuildProcessEnvironment(),
            TimeoutMs: this.ResolveTimeoutMs(),
        };
    }

    protected override ParseJsonOutput(
        stdout: string,
        _stderr: string,
        requestedModel: string
    ): CliParsedResponse {
        const parsed = JSON.parse(stdout) as { content: string; promptTokens?: number; completionTokens?: number };
        const promptTokens = parsed.promptTokens ?? 10;
        const completionTokens = parsed.completionTokens ?? 5;
        return {
            Content: parsed.content,
            Model: requestedModel,
            PromptTokens: promptTokens,
            CompletionTokens: completionTokens,
            TotalTokens: promptTokens + completionTokens,
        };
    }

    protected override ParseStreamLine(line: string): CliStreamChunkResult | null {
        const parsed = JSON.parse(line) as { delta?: string; final?: boolean; error?: string };
        if (parsed.error) {
            return { ErrorMessage: parsed.error };
        }
        return {
            TextDelta: parsed.delta,
            IsFinal: parsed.final,
            PromptTokens: parsed.final ? 12 : undefined,
            CompletionTokens: parsed.final ? 8 : undefined,
        };
    }
}

function buildChatParams(prompt: string, overrides?: Partial<ChatParams>): ChatParams {
    const params = new ChatParams();
    params.model = overrides?.model ?? 'gemini-4-neon-high';
    params.effortLevel = overrides?.effortLevel;
    params.streaming = overrides?.streaming ?? false;
    params.streamingCallbacks = overrides?.streamingCallbacks;
    params.cancellationToken = overrides?.cancellationToken;
    params.messages = overrides?.messages ?? [
        { role: ChatMessageRole.user, content: prompt },
    ];
    return params;
}

function createNoOpRunner(stdout = JSON.stringify({ content: 'one-shot-ok' })): {
    Runner: CliProcessRunner;
    OneShotCalls: CliInvocationSpec[];
    StreamCalls: CliInvocationSpec[];
} {
    const oneShotCalls: CliInvocationSpec[] = [];
    const streamCalls: CliInvocationSpec[] = [];
    const runner: CliProcessRunner = {
        RunOneShot: async (spec: CliInvocationSpec): Promise<CliProcessResult> => {
            oneShotCalls.push(spec);
            return { ExitCode: 0, Signal: null, Stdout: stdout, Stderr: '', TimedOut: false };
        },
        RunStream: async (spec: CliInvocationSpec, onLine: (line: string) => void): Promise<CliProcessResult> => {
            streamCalls.push(spec);
            onLine(JSON.stringify({ delta: 'hello ' }));
            onLine(JSON.stringify({ delta: 'world', final: true }));
            return { ExitCode: 0, Signal: null, Stdout: '', Stderr: '', TimedOut: false };
        },
    };
    return { Runner: runner, OneShotCalls: oneShotCalls, StreamCalls: streamCalls };
}

describe('BaseHarnessLLM warm pooling & process lifecycle', () => {
    let pool: CliProcessPool;

    beforeEach(() => {
        pool = CliProcessPool.CreateIsolated();
    });

    afterEach(async () => {
        vi.useRealTimers();
        await pool.DisposeAll();
    });

    describe('when SupportsWarmPooling === true', () => {
        it('enforces exclusive checkout/checkin so concurrent calls never share a warm worker', async () => {
            const { Runner } = createNoOpRunner();
            const createdWorkers: FakeWarmWorker[] = [];
            const inFlightWorkers = new Set<string>();
            let overlapDetected = false;

            let releaseFirst!: () => void;
            const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve; });
            let firstStarted!: () => void;
            const firstStartedPromise = new Promise<void>((resolve) => { firstStarted = resolve; });

            const llm = new TestPooledHarnessLLM({
                PoolingEnabled: true,
                ProcessRunner: Runner,
                ProcessPool: pool,
                WorkerFactory: async () => {
                    const id = `worker-${createdWorkers.length + 1}`;
                    const worker = new FakeWarmWorker(id, async (w, promptText) => {
                        if (inFlightWorkers.has(w.Id)) {
                            overlapDetected = true;
                        }
                        inFlightWorkers.add(w.Id);
                        try {
                            if (promptText === 'call-1') {
                                firstStarted();
                                await firstGate;
                            }
                            return {
                                Content: `${w.Id}:${promptText}`,
                                Model: 'gemini-4-neon-high',
                                PromptTokens: 10,
                                CompletionTokens: 5,
                                TotalTokens: 15,
                            };
                        } finally {
                            inFlightWorkers.delete(w.Id);
                        }
                    });
                    createdWorkers.push(worker);
                    return worker;
                },
            });

            const p1 = llm.ChatCompletion(buildChatParams('call-1'));
            await firstStartedPromise;
            const p2 = llm.ChatCompletion(buildChatParams('call-2'));
            const r2 = await p2;
            releaseFirst();
            const r1 = await p1;

            expect(overlapDetected).toBe(false);
            expect(createdWorkers).toHaveLength(2);
            expect(r1.success).toBe(true);
            expect(r2.success).toBe(true);
            expect(r1.data.choices[0].message.content).toBe('worker-1:call-1');
            expect(r2.data.choices[0].message.content).toBe('worker-2:call-2');
            expect(pool.GetStats()).toEqual({
                TotalWorkers: 2,
                IdleWorkers: 2,
                CheckedOutWorkers: 0,
                BucketCount: 1,
            });
        });

        it('reuses a warm worker sequentially without spawning a second process', async () => {
            const { Runner, OneShotCalls } = createNoOpRunner();
            const factorySpy = vi.fn();
            const turns: RecordedTurn[] = [];

            const llm = new TestPooledHarnessLLM({
                PoolingEnabled: true,
                ProcessRunner: Runner,
                ProcessPool: pool,
                WorkerFactory: async () => {
                    factorySpy();
                    return new FakeWarmWorker(`worker-${factorySpy.mock.calls.length}`, async (w, promptText, systemPrompt) => {
                        turns.push({ WorkerId: w.Id, PromptText: promptText, SystemPrompt: systemPrompt });
                        return {
                            Content: `reply-${turns.length}`,
                            Model: 'gemini-4-neon-high',
                            PromptTokens: 20,
                            CompletionTokens: 10,
                            TotalTokens: 30,
                        };
                    });
                },
            });

            const first = await llm.ChatCompletion(buildChatParams('first question', {
                messages: [
                    { role: ChatMessageRole.system, content: 'system-A' },
                    { role: ChatMessageRole.user, content: 'first question' },
                ],
            }));
            const second = await llm.ChatCompletion(buildChatParams('second question', {
                messages: [
                    { role: ChatMessageRole.system, content: 'system-B' },
                    { role: ChatMessageRole.user, content: 'second question' },
                ],
            }));

            expect(factorySpy).toHaveBeenCalledTimes(1);
            expect(OneShotCalls).toHaveLength(0);
            expect(first.success).toBe(true);
            expect(second.success).toBe(true);
            expect(turns).toEqual([
                { WorkerId: 'worker-1', PromptText: 'first question', SystemPrompt: 'system-A' },
                { WorkerId: 'worker-1', PromptText: 'second question', SystemPrompt: 'system-B' },
            ]);
            // Verify zero prompt bleed: turn 2 never received turn 1's prompt or system instructions
            expect(turns[1].PromptText).not.toContain('first question');
            expect(turns[1].SystemPrompt).not.toContain('system-A');
        });

        it('strictly isolates warm workers across AccountSlotKey, Model, Effort, and VendorKey', async () => {
            const { Runner } = createNoOpRunner();
            let seq = 0;
            const makeFactory = () => async (key: WarmWorkerKey): Promise<WarmWorkerHandle> => {
                const id = `w-${++seq}-${key.VendorKey}-${key.AccountSlotKey}-${key.Model}-${key.Effort}`;
                return new FakeWarmWorker(id, async (w) => ({
                    Content: w.Id,
                    Model: key.Model,
                    PromptTokens: 1,
                    CompletionTokens: 1,
                    TotalTokens: 2,
                }));
            };

            const accountA = new TestPooledHarnessLLM({
                VendorName: 'VendorA',
                PoolingEnabled: true,
                ApiKeyConfig: { AccountSlotKey: 'account-a' },
                ProcessRunner: Runner,
                ProcessPool: pool,
                WorkerFactory: makeFactory(),
            });
            const accountB = new TestPooledHarnessLLM({
                VendorName: 'VendorA',
                PoolingEnabled: true,
                ApiKeyConfig: { AccountSlotKey: 'account-b' },
                ProcessRunner: Runner,
                ProcessPool: pool,
                WorkerFactory: makeFactory(),
            });
            const vendorB = new TestPooledHarnessLLM({
                VendorName: 'VendorB',
                PoolingEnabled: true,
                ApiKeyConfig: { AccountSlotKey: 'account-a' },
                ProcessRunner: Runner,
                ProcessPool: pool,
                WorkerFactory: makeFactory(),
            });

            const rAccountA = await accountA.ChatCompletion(buildChatParams('hi', { model: 'gemini-4-neon-high', effortLevel: 'high' }));
            const rAccountB = await accountB.ChatCompletion(buildChatParams('hi', { model: 'gemini-4-neon-high', effortLevel: 'high' }));
            const rDiffModel = await accountA.ChatCompletion(buildChatParams('hi', { model: 'gemini-4-carbon-high', effortLevel: 'high' }));
            const rDiffEffort = await accountA.ChatCompletion(buildChatParams('hi', { model: 'gemini-4-neon-high', effortLevel: 'low' }));
            const rDiffVendor = await vendorB.ChatCompletion(buildChatParams('hi', { model: 'gemini-4-neon-high', effortLevel: 'high' }));

            const workerIds = new Set([
                rAccountA.data.choices[0].message.content,
                rAccountB.data.choices[0].message.content,
                rDiffModel.data.choices[0].message.content,
                rDiffEffort.data.choices[0].message.content,
                rDiffVendor.data.choices[0].message.content,
            ]);
            expect(workerIds.size).toBe(5);
            expect(pool.GetStats().BucketCount).toBe(5);
        });

        it('recycles a warm worker after MaxTurnsPerWorker completed turns', async () => {
            const { Runner } = createNoOpRunner();
            const created: FakeWarmWorker[] = [];

            const llm = new TestPooledHarnessLLM({
                PoolingEnabled: true,
                ApiKeyConfig: { MaxTurnsPerWorker: 2 },
                ProcessRunner: Runner,
                ProcessPool: pool,
                WorkerFactory: async () => {
                    const worker = new FakeWarmWorker(`worker-${created.length + 1}`, async (w) => ({
                        Content: w.Id,
                        Model: 'gemini-4-neon-high',
                        PromptTokens: 5,
                        CompletionTokens: 5,
                        TotalTokens: 10,
                    }));
                    created.push(worker);
                    return worker;
                },
            });

            const r1 = await llm.ChatCompletion(buildChatParams('turn-1'));
            const r2 = await llm.ChatCompletion(buildChatParams('turn-2'));
            const r3 = await llm.ChatCompletion(buildChatParams('turn-3'));

            expect(r1.data.choices[0].message.content).toBe('worker-1');
            expect(r2.data.choices[0].message.content).toBe('worker-1');
            expect(created[0].Disposed).toBe(true);
            expect(r3.data.choices[0].message.content).toBe('worker-2');
            expect(created[1].Disposed).toBe(false);
        });

        it('evicts and disposes idle workers after IdleTtlMs', async () => {
            vi.useFakeTimers();
            const { Runner } = createNoOpRunner();
            const created: FakeWarmWorker[] = [];

            const llm = new TestPooledHarnessLLM({
                PoolingEnabled: true,
                ApiKeyConfig: { IdleTtlMs: 1_000 },
                ProcessRunner: Runner,
                ProcessPool: pool,
                WorkerFactory: async () => {
                    const worker = new FakeWarmWorker(`worker-${created.length + 1}`, async (w) => ({
                        Content: w.Id,
                        Model: 'gemini-4-neon-high',
                        PromptTokens: 1,
                        CompletionTokens: 1,
                        TotalTokens: 2,
                    }));
                    created.push(worker);
                    return worker;
                },
            });

            await llm.ChatCompletion(buildChatParams('turn-1'));
            expect(pool.GetWorkerCount()).toBe(1);
            expect(created[0].Disposed).toBe(false);

            await vi.advanceTimersByTimeAsync(1_050);
            expect(created[0].Disposed).toBe(true);
            expect(pool.GetWorkerCount()).toBe(0);

            await llm.ChatCompletion(buildChatParams('turn-2'));
            expect(created).toHaveLength(2);
        });

        it('evicts an unhealthy worker on crash/error and spawns a fresh one on the next call', async () => {
            const { Runner } = createNoOpRunner();
            const created: FakeWarmWorker[] = [];

            const llm = new TestPooledHarnessLLM({
                PoolingEnabled: true,
                ProcessRunner: Runner,
                ProcessPool: pool,
                WorkerFactory: async () => {
                    const index = created.length + 1;
                    const worker = new FakeWarmWorker(`worker-${index}`, async (w) => {
                        if (index === 1) {
                            throw new Error('simulated worker crash');
                        }
                        return {
                            Content: `healthy:${w.Id}`,
                            Model: 'gemini-4-neon-high',
                            PromptTokens: 1,
                            CompletionTokens: 1,
                            TotalTokens: 2,
                        };
                    });
                    created.push(worker);
                    return worker;
                },
            });

            const failed = await llm.ChatCompletion(buildChatParams('turn-1'));
            expect(failed.success).toBe(false);
            expect(created[0].Disposed).toBe(true);
            expect(pool.GetWorkerCount()).toBe(0);

            const recovered = await llm.ChatCompletion(buildChatParams('turn-2'));
            expect(recovered.success).toBe(true);
            expect(recovered.data.choices[0].message.content).toBe('healthy:worker-2');
            expect(created).toHaveLength(2);
        });

        it('falls back automatically to one-shot subprocess when CreateWarmWorker fails before turn start', async () => {
            const { Runner, OneShotCalls } = createNoOpRunner(JSON.stringify({ content: 'fallback-answer' }));

            const llm = new TestPooledHarnessLLM({
                PoolingEnabled: true,
                ProcessRunner: Runner,
                ProcessPool: pool,
                WorkerFactory: async () => {
                    throw new Error('ACP protocol unsupported');
                },
            });

            const result = await llm.ChatCompletion(buildChatParams('fallback prompt'));
            expect(result.success).toBe(true);
            expect(result.data.choices[0].message.content).toBe('fallback-answer');
            expect(OneShotCalls).toHaveLength(1);
            expect(pool.GetWorkerCount()).toBe(0);
        });

        it('disposes every pooled worker cleanly on DisposeAll()', async () => {
            const { Runner } = createNoOpRunner();
            const created: FakeWarmWorker[] = [];

            const llm = new TestPooledHarnessLLM({
                PoolingEnabled: true,
                ProcessRunner: Runner,
                ProcessPool: pool,
                WorkerFactory: async () => {
                    const worker = new FakeWarmWorker(`worker-${created.length + 1}`, async (w) => ({
                        Content: w.Id,
                        Model: 'gemini-4-neon-high',
                        PromptTokens: 1,
                        CompletionTokens: 1,
                        TotalTokens: 2,
                    }));
                    created.push(worker);
                    return worker;
                },
            });

            await llm.ChatCompletion(buildChatParams('a', { model: 'gemini-4-neon-high' }));
            await llm.ChatCompletion(buildChatParams('b', { model: 'gemini-4-carbon-high' }));
            expect(pool.GetWorkerCount()).toBe(2);

            await pool.DisposeAll();
            expect(pool.GetWorkerCount()).toBe(0);
            expect(created.every((w) => w.Disposed)).toBe(true);
        });
    });

    describe('when SupportsWarmPooling === false', () => {
        it('executes one-shot subprocess directly without ever touching the warm pool', async () => {
            const { Runner, OneShotCalls } = createNoOpRunner(JSON.stringify({ content: 'stateless-ok' }));
            const acquireSpy = vi.spyOn(pool, 'Acquire');

            const llm = new TestPooledHarnessLLM({
                PoolingEnabled: false,
                ProcessRunner: Runner,
                ProcessPool: pool,
            });

            const r1 = await llm.ChatCompletion(buildChatParams('first'));
            const r2 = await llm.ChatCompletion(buildChatParams('second'));

            expect(r1.success).toBe(true);
            expect(r2.success).toBe(true);
            expect(OneShotCalls).toHaveLength(2);
            expect(acquireSpy).not.toHaveBeenCalled();
            expect(pool.GetWorkerCount()).toBe(0);
        });
    });

    describe('AbortSignal cancellation', () => {
        it('returns a cancelled ChatResult on non-streaming mid-flight abort', async () => {
            const controller = new AbortController();
            const runner: CliProcessRunner = {
                RunOneShot: (_spec, signal) =>
                    new Promise<CliProcessResult>((_resolve, reject) => {
                        signal?.addEventListener('abort', () => {
                            const err = new Error('aborted');
                            err.name = 'AbortError';
                            reject(err);
                        }, { once: true });
                    }),
                RunStream: async () => ({ ExitCode: 0, Signal: null, Stdout: '', Stderr: '', TimedOut: false }),
            };

            const llm = new TestPooledHarnessLLM({
                PoolingEnabled: false,
                ProcessRunner: runner,
                ProcessPool: pool,
            });

            const pending = llm.ChatCompletion(buildChatParams('cancel me', {
                cancellationToken: controller.signal,
            }));
            controller.abort('user cancelled');
            const result = await pending;

            expect(result.success).toBe(false);
            expect(result.statusText).toBe('cancelled');
            expect(result.errorInfo?.errorType).toBe('Cancelled');
            expect(result.errorInfo?.canFailover).toBe(false);
        });

        it('returns a cancelled ChatResult on streaming mid-flight abort', async () => {
            const controller = new AbortController();
            const chunks: string[] = [];
            const runner: CliProcessRunner = {
                RunOneShot: async () => ({ ExitCode: 0, Signal: null, Stdout: '', Stderr: '', TimedOut: false }),
                RunStream: (_spec, onLine, signal) =>
                    new Promise<CliProcessResult>((_resolve, reject) => {
                        onLine(JSON.stringify({ delta: 'partial ' }));
                        signal?.addEventListener('abort', () => {
                            const err = new Error('stream aborted');
                            err.name = 'AbortError';
                            reject(err);
                        }, { once: true });
                        setTimeout(() => controller.abort('stop stream'), 5);
                    }),
            };

            const llm = new TestPooledHarnessLLM({
                PoolingEnabled: false,
                ProcessRunner: runner,
                ProcessPool: pool,
            });

            const result = await llm.ChatCompletion(buildChatParams('stream cancel', {
                streaming: true,
                cancellationToken: controller.signal,
                streamingCallbacks: {
                    OnContent: (chunk) => {
                        if (chunk) chunks.push(chunk);
                    },
                },
            }));

            expect(result.success).toBe(false);
            expect(result.statusText).toBe('cancelled');
            expect(result.errorInfo?.errorType).toBe('Cancelled');
            expect(result.errorInfo?.canFailover).toBe(false);
        });

        it('P2-9: aborts the underlying stream runner signal immediately when a consumer exits early', async () => {
            let capturedSignal: AbortSignal | undefined;
            const runner: CliProcessRunner = {
                RunOneShot: async () => ({ ExitCode: 0, Signal: null, Stdout: '', Stderr: '', TimedOut: false }),
                RunStream: (_spec, onLine, signal) =>
                    new Promise<CliProcessResult>((_resolve, reject) => {
                        capturedSignal = signal;
                        onLine(JSON.stringify({ delta: 'first-chunk' }));
                        signal?.addEventListener('abort', () => {
                            const err = new Error('aborted early');
                            err.name = 'AbortError';
                            reject(err);
                        }, { once: true });
                    }),
            };

            const llm = new TestPooledHarnessLLM({
                PoolingEnabled: false,
                ProcessRunner: runner,
                ProcessPool: pool,
            });

            const iterable = await (llm as unknown as {
                createStreamingRequest(params: ChatParams): Promise<AsyncIterable<CliStreamChunkResult>>;
            }).createStreamingRequest(buildChatParams('early exit', { streaming: true }));

            const received: string[] = [];
            for await (const chunk of iterable) {
                if (chunk.TextDelta) {
                    received.push(chunk.TextDelta);
                }
                break; // Consumer terminates early!
            }

            expect(received).toEqual(['first-chunk']);
            expect(capturedSignal?.aborted).toBe(true);
        });
    });

    describe('Audit regression tests (double-release safety & slot isolation)', () => {
        it('P1-4: ignores stale double-release (both healthy=true and healthy=false) while Caller B holds the worker', async () => {
            const created: FakeWarmWorker[] = [];
            const key: WarmWorkerKey = {
                VendorKey: 'Test CLI',
                AccountSlotKey: 'slot-1',
                Model: 'gemini-4-neon-high',
                Effort: 'default',
            };
            const factory = async (): Promise<WarmWorkerHandle> => {
                const worker = new FakeWarmWorker(`worker-${created.length + 1}`, async () => ({
                    Content: 'ok',
                    Model: 'gemini-4-neon-high',
                    PromptTokens: 1,
                    CompletionTokens: 1,
                    TotalTokens: 2,
                }));
                created.push(worker);
                return worker;
            };

            // Caller A acquires and releases the worker
            const leaseA = await pool.Acquire(key, factory, { MaxTurnsPerWorker: 2 });
            await pool.Release(leaseA, true);

            // Caller B acquires the SAME worker
            const leaseB = await pool.Acquire(key, factory, { MaxTurnsPerWorker: 2 });
            expect(leaseB.Worker).toBe(leaseA.Worker);
            expect(pool.GetStats()).toEqual({
                TotalWorkers: 1,
                IdleWorkers: 0,
                CheckedOutWorkers: 1,
                BucketCount: 1,
            });

            // Stale Caller A erroneously double-releases with healthy=true AND healthy=false
            await pool.Release(leaseA, true);
            await pool.Release(leaseA, false);

            // Caller B's active checkout must remain completely intact and undisposed
            expect(created[0].Disposed).toBe(false);
            expect(pool.GetStats()).toEqual({
                TotalWorkers: 1,
                IdleWorkers: 0,
                CheckedOutWorkers: 1,
                BucketCount: 1,
            });

            // Caller B finishes and releases -> now hits MaxTurnsPerWorker=2 and recycles cleanly
            await pool.Release(leaseB, true);
            expect(created[0].Disposed).toBe(true);
            expect(pool.GetStats().TotalWorkers).toBe(0);
        });

        it('P2-8: clears inherited XDG/Claude/Codex env vars when HomeDir is set and isolates composite AccountSlotKeys', async () => {
            const origXdg = process.env['XDG_CONFIG_HOME'];
            const origClaude = process.env['CLAUDE_CONFIG_DIR'];
            const origCodex = process.env['CODEX_HOME'];
            process.env['XDG_CONFIG_HOME'] = '/host/xdg';
            process.env['CLAUDE_CONFIG_DIR'] = '/host/claude';
            process.env['CODEX_HOME'] = '/host/codex';

            try {
                const { Runner, OneShotCalls } = createNoOpRunner();
                const llmA = new TestPooledHarnessLLM({
                    PoolingEnabled: false,
                    ApiKeyConfig: { HomeDir: '/tmp/isolated-home', WorkingDirectory: '/tmp/ws-a' },
                    ProcessRunner: Runner,
                    ProcessPool: pool,
                });
                const llmB = new TestPooledHarnessLLM({
                    PoolingEnabled: false,
                    ApiKeyConfig: { HomeDir: '/tmp/isolated-home', WorkingDirectory: '/tmp/ws-b' },
                    ProcessRunner: Runner,
                    ProcessPool: pool,
                });

                await llmA.ChatCompletion(buildChatParams('check env'));
                const env = OneShotCalls[0].Env;
                expect(env['HOME']).toBe('/tmp/isolated-home');
                expect(env['XDG_CONFIG_HOME']).toBeUndefined();
                expect(env['CLAUDE_CONFIG_DIR']).toBeUndefined();
                expect(env['CODEX_HOME']).toBeUndefined();

                const slotA = (llmA as unknown as { ResolveAccountSlotKey(): string }).ResolveAccountSlotKey();
                const slotB = (llmB as unknown as { ResolveAccountSlotKey(): string }).ResolveAccountSlotKey();
                expect(slotA).not.toBe(slotB);
                expect(slotA).toContain('home=/tmp/isolated-home');
                expect(slotA).toContain('cwd=/tmp/ws-a');
                expect(slotB).toContain('cwd=/tmp/ws-b');
            } finally {
                if (origXdg === undefined) delete process.env['XDG_CONFIG_HOME']; else process.env['XDG_CONFIG_HOME'] = origXdg;
                if (origClaude === undefined) delete process.env['CLAUDE_CONFIG_DIR']; else process.env['CLAUDE_CONFIG_DIR'] = origClaude;
                if (origCodex === undefined) delete process.env['CODEX_HOME']; else process.env['CODEX_HOME'] = origCodex;
            }
        });
    });
});
