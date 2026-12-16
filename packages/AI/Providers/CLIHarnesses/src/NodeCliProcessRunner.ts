import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { CliInvocationSpec, CliProcessResult, CliProcessRunner } from './types.js';

/** Grace period before escalating SIGTERM to SIGKILL on timeout or cancellation. */
const KILL_GRACE_PERIOD_MS = 2_000; // 2s grace window for clean CLI shutdown before SIGKILL

function createAbortError(signal?: AbortSignal): Error {
    const reason = signal?.reason;
    if (reason instanceof Error) {
        return reason;
    }
    const err = new Error(typeof reason === 'string' && reason.length > 0 ? reason : 'Request aborted');
    err.name = 'AbortError';
    return err;
}

function terminateChildProcess(child: ChildProcessWithoutNullStreams): void {
    if (child.exitCode !== null || child.signalCode !== null) {
        return;
    }
    try {
        child.kill('SIGTERM');
    } catch {
        return;
    }
    const forceKillTimer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
            try {
                child.kill('SIGKILL');
            } catch {
                // Process already exited.
            }
        }
        try {
            child.stdout.destroy();
        } catch {
            // Stream already destroyed.
        }
        try {
            child.stderr.destroy();
        } catch {
            // Stream already destroyed.
        }
    }, KILL_GRACE_PERIOD_MS);
    forceKillTimer.unref?.();
}

/**
 * Default {@link CliProcessRunner} backed by Node's `child_process.spawn`.
 * Supports stdin prompt delivery, timeout enforcement, `AbortSignal` cancellation,
 * and live newline-delimited stdout streaming.
 */
export class NodeCliProcessRunner implements CliProcessRunner {
    /** @inheritdoc */
    public RunOneShot(spec: CliInvocationSpec, signal?: AbortSignal): Promise<CliProcessResult> {
        return this.executeProcess(spec, undefined, signal);
    }

    /** @inheritdoc */
    public RunStream(
        spec: CliInvocationSpec,
        onLine: (line: string) => void,
        signal?: AbortSignal
    ): Promise<CliProcessResult> {
        return this.executeProcess(spec, onLine, signal);
    }

    private executeProcess(
        spec: CliInvocationSpec,
        onLine: ((line: string) => void) | undefined,
        signal: AbortSignal | undefined
    ): Promise<CliProcessResult> {
        if (signal?.aborted) {
            return Promise.reject(createAbortError(signal));
        }

        return new Promise<CliProcessResult>((resolve, reject) => {
            const child = spawn(spec.Command, spec.Args, {
                env: spec.Env,
                cwd: spec.Cwd,
                stdio: ['pipe', 'pipe', 'pipe'],
            });

            const stdoutChunks: string[] = [];
            const stderrChunks: string[] = [];
            let lineBuffer = '';
            let timedOut = false;
            let aborted = false;
            let settled = false;

            const cleanup = (timeoutHandle: ReturnType<typeof setTimeout> | null): void => {
                if (timeoutHandle !== null) {
                    clearTimeout(timeoutHandle);
                }
                if (signal) {
                    signal.removeEventListener('abort', onAbort);
                }
            };

            const onAbort = (): void => {
                aborted = true;
                terminateChildProcess(child);
            };

            const timeoutHandle = spec.TimeoutMs > 0
                ? setTimeout(() => {
                    timedOut = true;
                    terminateChildProcess(child);
                }, spec.TimeoutMs)
                : null;
            timeoutHandle?.unref?.();

            if (signal) {
                signal.addEventListener('abort', onAbort, { once: true });
            }

            child.stdout.setEncoding('utf8');
            child.stdout.on('data', (chunk: string) => {
                stdoutChunks.push(chunk);
                if (onLine) {
                    lineBuffer = this.flushCompletedLines(lineBuffer + chunk, onLine);
                }
            });

            child.stderr.setEncoding('utf8');
            child.stderr.on('data', (chunk: string) => {
                stderrChunks.push(chunk);
            });

            child.on('error', (error: NodeJS.ErrnoException) => {
                if (settled) {
                    return;
                }
                settled = true;
                cleanup(timeoutHandle);
                reject(error);
            });

            child.on('close', (exitCode: number | null, closeSignal: NodeJS.Signals | null) => {
                if (settled) {
                    return;
                }
                settled = true;
                cleanup(timeoutHandle);
                if (onLine && lineBuffer.trim().length > 0) {
                    onLine(lineBuffer);
                    lineBuffer = '';
                }
                if (aborted || signal?.aborted) {
                    reject(createAbortError(signal));
                    return;
                }
                resolve({
                    ExitCode: exitCode,
                    Signal: closeSignal,
                    Stdout: stdoutChunks.join(''),
                    Stderr: stderrChunks.join(''),
                    TimedOut: timedOut,
                });
            });

            this.writeStdin(child, spec.Stdin);
        });
    }

    private flushCompletedLines(buffer: string, onLine: (line: string) => void): string {
        const lines = buffer.split(/\r?\n/);
        const remainder = lines.pop() ?? '';
        for (const line of lines) {
            if (line.trim().length > 0) {
                onLine(line);
            }
        }
        return remainder;
    }

    private writeStdin(child: ChildProcessWithoutNullStreams, payload: string | undefined): void {
        child.stdin.on('error', () => undefined);
        if (payload !== undefined) {
            child.stdin.end(payload, 'utf8');
        } else {
            child.stdin.end();
        }
    }
}
