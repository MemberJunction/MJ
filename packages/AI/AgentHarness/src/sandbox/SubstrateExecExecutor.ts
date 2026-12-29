import { PassThrough } from 'node:stream';
import { HarnessProcess, HarnessProcessSpec, SandboxExecutor } from './SandboxExecutor.js';

/** NDJSON frame emitted by `mj-exec-daemon` (`POST /v1/exec`). */
export interface SubstrateExecFrame {
    type: 'stdout' | 'stderr' | 'exit' | 'error';
    data?: string;
    code?: number;
}

/** Options for constructing a {@link SubstrateExecExecutor}. */
export interface SubstrateExecExecutorOptions {
    /** Base URL of `atenet-router` (e.g. `http://127.0.0.1:8000`). */
    routerBaseUrl: string;
    /** Target Substrate atespace. */
    atespace: string;
    /** Target Substrate actor name. */
    actorName: string;
    /** Default working directory inside the actor (defaults to `/workspace`). */
    defaultWorkingDirectory?: string;
    /** Optional fetch override for unit tests. */
    fetchImpl?: typeof fetch;
}

/**
 * Runs harness commands inside a remote Agent Substrate Actor via `atenet-router`.
 *
 * Protocol guarantees:
 * - **Stdin contract:** Callers that supply stdin (e.g. `BaseCliHarnessAdapter`) must begin writing
 *   synchronously after `Run()` returns and close `Stdin` via `.end()`. Writes attempted after the
 *   HTTP request has already been dispatched fail explicitly with an error rather than being silently dropped.
 * - **Transport integrity:** Requires exactly one valid final `{"type":"exit","code":<int>}` frame.
 *   Non-OK HTTP responses, empty response bodies, truncated streams, malformed NDJSON frames,
 *   duplicate exit frames, or any trailing content after `exit` are treated as transport failures
 *   (`ExitCode` resolves to `null`).
 */
export class SubstrateExecExecutor implements SandboxExecutor {
    private readonly routerBaseUrl: string;
    private readonly targetActorHeader: string;
    private readonly defaultWorkingDirectory: string;
    private readonly fetchImpl: typeof fetch;

    public constructor(options: SubstrateExecExecutorOptions) {
        this.routerBaseUrl = options.routerBaseUrl.replace(/\/+$/, '');
        this.targetActorHeader = `${options.atespace}/${options.actorName}`;
        this.defaultWorkingDirectory = options.defaultWorkingDirectory ?? '/workspace';
        this.fetchImpl = options.fetchImpl ?? fetch;
    }

    /** @inheritdoc */
    public Run(spec: HarnessProcessSpec): HarnessProcess {
        const abortController = new AbortController();
        const onExternalAbort = (): void => abortController.abort();
        if (spec.CancellationToken) {
            if (spec.CancellationToken.aborted) {
                abortController.abort();
            } else {
                spec.CancellationToken.addEventListener('abort', onExternalAbort, { once: true });
            }
        }

        const stdinCapture = createStdinCapture(abortController.signal);
        const stdoutQueue = createAsyncLineChannel();
        const stderrQueue = createAsyncLineChannel();

        let resolveExit!: (code: number | null) => void;
        const exitCodePromise = new Promise<number | null>((resolve) => {
            resolveExit = resolve;
        });

        const execute = async (): Promise<void> => {
            let finalExitCode: number | null = null;
            try {
                const stdinPayload = await stdinCapture.readPayload();
                const requestPayload: Record<string, unknown> = {
                    command: spec.Command,
                    args: spec.Args,
                    env: spec.Environment,
                    cwd: spec.WorkingDirectory ?? this.defaultWorkingDirectory,
                };
                if (stdinPayload !== undefined && stdinPayload.length > 0) {
                    requestPayload.stdin = stdinPayload;
                }

                const response = await this.fetchImpl(`${this.routerBaseUrl}/v1/exec`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'ate-target-actor': this.targetActorHeader,
                    },
                    body: JSON.stringify(requestPayload),
                    signal: abortController.signal,
                });

                if (!response.ok) {
                    const text = await response.text().catch(() => '');
                    stderrQueue.push(
                        `Substrate exec failed (${response.status} ${response.statusText}): ${text}`,
                    );
                    finalExitCode = null;
                    return;
                }

                if (!response.body) {
                    stderrQueue.push(
                        'Substrate exec transport error: empty response body without terminal exit frame',
                    );
                    finalExitCode = null;
                    return;
                }

                finalExitCode = await consumeNdjsonStream(
                    response.body,
                    stdoutQueue,
                    stderrQueue,
                );
                if (finalExitCode === null && !abortController.signal.aborted) {
                    stderrQueue.push(
                        'Substrate exec transport error: stream ended without a valid final terminal exit frame',
                    );
                }
            } catch (error) {
                if (!abortController.signal.aborted) {
                    const detail = error instanceof Error ? error.message : String(error);
                    stderrQueue.push(`Substrate exec transport error: ${detail}`);
                }
                finalExitCode = null;
            } finally {
                if (spec.CancellationToken) {
                    spec.CancellationToken.removeEventListener('abort', onExternalAbort);
                }
                stdoutQueue.close();
                stderrQueue.close();
                stdinCapture.close();
                resolveExit(finalExitCode);
            }
        };

        void execute();

        return {
            Stdin: stdinCapture.stream,
            Stdout: stdoutQueue.iterable,
            Stderr: stderrQueue.iterable,
            ExitCode: exitCodePromise,
            Kill: () => {
                if (!abortController.signal.aborted) {
                    abortController.abort();
                }
            },
        };
    }
}

interface StdinCapture {
    readonly stream: PassThrough;
    readPayload(): Promise<string | undefined>;
    close(): void;
}

function createStdinCapture(signal: AbortSignal): StdinCapture {
    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    let touched = false;
    let ended = false;
    let dispatched = false;
    let resolveDone: (() => void) | null = null;
    const donePromise = new Promise<void>((resolve) => {
        resolveDone = resolve;
    });

    const markDone = (): void => {
        if (!ended) {
            ended = true;
            resolveDone?.();
        }
    };

    const originalWrite = stream.write.bind(stream);
    stream.write = ((
        chunk: unknown,
        encodingOrCb?: BufferEncoding | ((error: Error | null | undefined) => void),
        cb?: (error: Error | null | undefined) => void,
    ): boolean => {
        if (dispatched) {
            const err = new Error(
                'SubstrateExecExecutor: cannot write to Stdin after the execution request has already been dispatched.',
            );
            const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
            if (callback) {
                callback(err);
            } else {
                stream.destroy(err);
            }
            return false;
        }
        touched = true;
        if (typeof encodingOrCb === 'function') {
            return originalWrite(chunk, encodingOrCb);
        }
        if (encodingOrCb !== undefined) {
            return originalWrite(chunk, encodingOrCb, cb);
        }
        return originalWrite(chunk);
    }) as typeof stream.write;

    const originalEnd = stream.end.bind(stream);
    stream.end = ((
        chunkOrCb?: unknown,
        encodingOrCb?: BufferEncoding | (() => void),
        cb?: () => void,
    ): PassThrough => {
        const hasPayload = chunkOrCb !== undefined && typeof chunkOrCb !== 'function';
        if (dispatched && hasPayload) {
            const err = new Error(
                'SubstrateExecExecutor: cannot end Stdin with payload after the execution request has already been dispatched.',
            );
            stream.destroy(err);
            return stream;
        }
        if (hasPayload) {
            touched = true;
        }
        if (typeof chunkOrCb === 'function') {
            return originalEnd(chunkOrCb);
        }
        if (typeof encodingOrCb === 'function') {
            return originalEnd(chunkOrCb, encodingOrCb);
        }
        if (encodingOrCb !== undefined) {
            return originalEnd(chunkOrCb, encodingOrCb, cb);
        }
        if (chunkOrCb !== undefined) {
            return originalEnd(chunkOrCb);
        }
        return originalEnd();
    }) as typeof stream.end;

    stream.on('data', (chunk: Buffer | string) => {
        touched = true;
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, 'utf8'));
    });
    stream.once('end', markDone);
    stream.once('close', markDone);
    stream.once('error', markDone);

    return {
        stream,
        async readPayload(): Promise<string | undefined> {
            // Allow synchronous `proc.Stdin.write(...)` / `proc.Stdin.end(payload)` issued
            // immediately after `executor.Run(spec)` to enqueue before dispatching the HTTP POST.
            await Promise.resolve();
            if (!touched && !stream.writableEnded) {
                dispatched = true;
                return undefined;
            }
            if (!ended) {
                if (signal.aborted) {
                    dispatched = true;
                    throw new Error('Aborted while waiting for stdin');
                }
                await new Promise<void>((resolve, reject) => {
                    const onAbort = (): void => {
                        reject(new Error('Aborted while waiting for stdin'));
                    };
                    signal.addEventListener('abort', onAbort, { once: true });
                    void donePromise.then(() => {
                        signal.removeEventListener('abort', onAbort);
                        resolve();
                    });
                });
            }
            dispatched = true;
            if (chunks.length === 0) {
                return undefined;
            }
            return Buffer.concat(chunks).toString('utf8');
        },
        close(): void {
            dispatched = true;
            markDone();
            if (!stream.writableEnded && !stream.destroyed) {
                stream.end();
            }
        },
    };
}

interface NdjsonParseState {
    exitCode: number | null;
    sawExitFrame: boolean;
    transportFailed: boolean;
}

async function consumeNdjsonStream(
    body: ReadableStream<Uint8Array>,
    stdoutQueue: AsyncLineChannel,
    stderrQueue: AsyncLineChannel,
): Promise<number | null> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    const state: NdjsonParseState = {
        exitCode: null,
        sawExitFrame: false,
        transportFailed: false,
    };

    while (true) {
        const { value, done } = await reader.read();
        if (done) {
            break;
        }
        buffer += decoder.decode(value, { stream: true });
        let newlineIndex = buffer.indexOf('\n');
        while (newlineIndex !== -1) {
            const rawLine = buffer.slice(0, newlineIndex).trim();
            buffer = buffer.slice(newlineIndex + 1);
            if (rawLine.length > 0) {
                applyExecFrame(rawLine, stdoutQueue, stderrQueue, state);
            }
            newlineIndex = buffer.indexOf('\n');
        }
    }

    buffer += decoder.decode();
    const trailing = buffer.trim();
    if (trailing.length > 0) {
        applyExecFrame(trailing, stdoutQueue, stderrQueue, state);
    }

    if (state.transportFailed || !state.sawExitFrame) {
        return null;
    }
    return state.exitCode;
}

interface AsyncLineChannel {
    push(line: string): void;
    close(): void;
    readonly iterable: AsyncIterable<string>;
}

function createAsyncLineChannel(): AsyncLineChannel {
    const buffer: string[] = [];
    let closed = false;
    let waiter: (() => void) | null = null;

    const notify = (): void => {
        if (waiter) {
            const fn = waiter;
            waiter = null;
            fn();
        }
    };

    const iterable: AsyncIterable<string> = {
        async *[Symbol.asyncIterator](): AsyncIterator<string> {
            while (true) {
                while (buffer.length > 0) {
                    yield buffer.shift()!;
                }
                if (closed) {
                    return;
                }
                await new Promise<void>((resolve) => {
                    waiter = resolve;
                });
            }
        },
    };

    return {
        push(line: string): void {
            if (!closed) {
                buffer.push(line);
                notify();
            }
        },
        close(): void {
            closed = true;
            notify();
        },
        iterable,
    };
}

function applyExecFrame(
    rawLine: string,
    stdoutQueue: AsyncLineChannel,
    stderrQueue: AsyncLineChannel,
    state: NdjsonParseState,
): void {
    // Any frame (valid or malformed) arriving after a terminal exit frame violates the protocol.
    if (state.sawExitFrame) {
        state.transportFailed = true;
        state.exitCode = null;
        stderrQueue.push(`Substrate exec transport error: unexpected trailing frame after exit: ${rawLine.slice(0, 200)}`);
        return;
    }

    let parsed: unknown;
    try {
        parsed = JSON.parse(rawLine);
    } catch {
        state.transportFailed = true;
        state.exitCode = null;
        stderrQueue.push(`Substrate exec transport error: malformed NDJSON frame: ${rawLine.slice(0, 200)}`);
        return;
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        state.transportFailed = true;
        state.exitCode = null;
        stderrQueue.push('Substrate exec transport error: NDJSON frame must be a JSON object');
        return;
    }

    const frame = parsed as SubstrateExecFrame;
    if (frame.type === 'stdout' && typeof frame.data === 'string') {
        stdoutQueue.push(frame.data);
        return;
    }
    if (frame.type === 'stderr' && typeof frame.data === 'string') {
        stderrQueue.push(frame.data);
        return;
    }
    if (frame.type === 'error' && typeof frame.data === 'string') {
        stderrQueue.push(frame.data);
        state.transportFailed = true;
        state.exitCode = null;
        return;
    }
    if (frame.type === 'exit' && typeof frame.code === 'number' && Number.isInteger(frame.code)) {
        state.sawExitFrame = true;
        state.exitCode = frame.code;
        return;
    }

    state.transportFailed = true;
    state.exitCode = null;
    stderrQueue.push(`Substrate exec transport error: invalid NDJSON frame shape: ${rawLine.slice(0, 200)}`);
}
