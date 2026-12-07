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
 * and streams newline-delimited JSON (`NDJSON`) frames back into `Stdout`, `Stderr`, and `ExitCode`.
 * Aborting `CancellationToken` or calling `Kill()` aborts the HTTP request, causing `mj-exec-daemon`
 * inside the Actor to kill the child process cleanly.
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

        const stdinStream = new PassThrough();
        const stdoutQueue = createAsyncLineChannel();
        const stderrQueue = createAsyncLineChannel();

        let resolveExit!: (code: number | null) => void;
        const exitCodePromise = new Promise<number | null>((resolve) => {
            resolveExit = resolve;
        });

        const execute = async (): Promise<void> => {
            let finalExitCode: number | null = null;
            try {
                const response = await this.fetchImpl(`${this.routerBaseUrl}/v1/exec`, {
                    method: 'POST',
                    headers: {
                        'Content-Type': 'application/json',
                        'ate-target-actor': this.targetActorHeader,
                    },
                    body: JSON.stringify({
                        command: spec.Command,
                        args: spec.Args,
                        env: spec.Environment,
                        cwd: spec.WorkingDirectory ?? this.defaultWorkingDirectory,
                    }),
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
                    finalExitCode = 0;
                    return;
                }

                const reader = response.body.getReader();
                const decoder = new TextDecoder();
                let buffer = '';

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

                const trailing = buffer.trim();
                if (trailing.length > 0) {
                    finalExitCode = applyExecFrame(trailing, stdoutQueue, stderrQueue, finalExitCode);
                }
                if (finalExitCode === null) {
                    finalExitCode = 0;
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
                stdinStream.end();
                resolveExit(finalExitCode);
            }
        };

        void execute();

        return {
            Stdin: stdinStream,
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
        if (frame.type === 'exit' && typeof frame.code === 'number') {
            return frame.code;
        }
    } catch {
        // Non-JSON line emitted by proxy/daemon — surface as stdout rather than dropping output.
        stdoutQueue.push(rawLine);
    }
    return currentExitCode;
}
