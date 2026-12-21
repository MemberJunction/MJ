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
 * Every request sends `POST /v1/exec` with header `ate-target-actor: <atespace>/<actorName>`
 * (including any buffered `Stdin` payload) and streams newline-delimited JSON (`NDJSON`) frames
 * back into `Stdout`, `Stderr`, and `ExitCode`.
 *
 * Transport integrity: a stream that ends without an explicit integer `exit` frame (including an
 * empty response body or a truncated stream) resolves `ExitCode` to `null` and records a transport
 * error on `Stderr` — never silently reporting exit code `0`.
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
                    finalExitCode = 1;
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
                        'Substrate exec transport error: stream ended before terminal exit frame',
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

/**
 * Captures writes to the returned `PassThrough` stdin stream so callers like `BaseCliHarnessAdapter`
 * that immediately call `proc.Stdin.end(oversizedPrompt)` (or write multiple chunks before ending)
 * have their full payload included in the `POST /v1/exec` body, while callers that never touch
 * `proc.Stdin` execute immediately without blocking.
 */
function createStdinCapture(signal: AbortSignal): StdinCapture {
    const stream = new PassThrough();
    const chunks: Buffer[] = [];
    let touched = false;
    let ended = false;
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
        touched = true;
        if (typeof encodingOrCb === 'function') {
            return originalWrite(chunk, encodingOrCb);
        }
        return originalWrite(chunk, encodingOrCb, cb);
    }) as typeof stream.write;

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
                return undefined;
            }
            if (!ended) {
                if (signal.aborted) {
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
            if (chunks.length === 0) {
                return undefined;
            }
            return Buffer.concat(chunks).toString('utf8');
        },
        close(): void {
            markDone();
            if (!stream.writableEnded) {
                stream.end();
            }
        },
    };
}

async function consumeNdjsonStream(
    body: ReadableStream<Uint8Array>,
    stdoutQueue: AsyncLineChannel,
    stderrQueue: AsyncLineChannel,
): Promise<number | null> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let finalExitCode: number | null = null;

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
                finalExitCode = applyExecFrame(rawLine, stdoutQueue, stderrQueue, finalExitCode);
            }
            newlineIndex = buffer.indexOf('\n');
        }
    }

    buffer += decoder.decode();
    const trailing = buffer.trim();
    if (trailing.length > 0) {
        finalExitCode = applyExecFrame(trailing, stdoutQueue, stderrQueue, finalExitCode);
    }
    return finalExitCode;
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
    currentExitCode: number | null,
): number | null {
    try {
        const frame = JSON.parse(rawLine) as SubstrateExecFrame;
        if (frame.type === 'stdout' && typeof frame.data === 'string') {
            stdoutQueue.push(frame.data);
            return currentExitCode;
        }
        if ((frame.type === 'stderr' || frame.type === 'error') && typeof frame.data === 'string') {
            stderrQueue.push(frame.data);
            return currentExitCode;
        }
        if (frame.type === 'exit' && typeof frame.code === 'number' && Number.isInteger(frame.code)) {
            return frame.code;
        }
    } catch {
        // Non-JSON line emitted by proxy/daemon — surface as stdout rather than dropping output.
        stdoutQueue.push(rawLine);
    }
    return currentExitCode;
}
