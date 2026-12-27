import { LogError, LogStatus } from '@memberjunction/core';
import { BaseHarnessAdapter } from './BaseHarnessAdapter.js';
import { StripHarnessApiKeyEnvironment } from '../HarnessCredentialResolver.js';
import { HarnessSessionConfig, HarnessTurnEvent } from '../types.js';
import { HarnessProcess } from '../sandbox/SandboxExecutor.js';

/**
 * One line of JSON emitted by a harness CLI, before the adapter interprets it.
 *
 * Typed as an index signature rather than a concrete shape because the whole point of this class is
 * that each vendor's event vocabulary differs — {@link BaseCliHarnessAdapter.MapEvent} is where a
 * subclass turns vendor noise into the closed {@link HarnessTurnEvent} set.
 */
export type HarnessCliRawEvent = Record<string, unknown>;

/**
 * Shared driver for harnesses that expose themselves as a CLI emitting newline-delimited JSON.
 *
 * That covers most of the ecosystem — Codex, OpenCode, Gemini CLI and Pi all work this way, and only
 * Claude Code ships a real TypeScript SDK. Rather than repeat process management, line framing and
 * lifecycle in four adapters, subclasses supply just the two things that genuinely differ:
 * {@link BuildTurnArgs} (how to phrase this turn on the command line) and {@link MapEvent} (what the
 * vendor's JSON means).
 *
 * ## Process-per-turn, not process-per-session
 *
 * These CLIs are built to be invoked, do a unit of work, and exit — continuity comes from a session
 * id passed back on the next invocation, not from a long-lived process. Modelling it that way keeps
 * the adapter honest about what actually persists: if the harness cannot resume
 * (`CapabilitySettings.SessionResume` false) the subclass must replay context into the next
 * invocation itself, and report the extra tokens through a `usage` event so the run's cost guardrail
 * sees the true spend rather than a flattering one.
 *
 * ## Placement is the sandbox's job, not the adapter's
 *
 * Every process goes through `config.Executor`, never `spawn` directly. That is what lets the same
 * adapter run on a developer's laptop and inside a per-run container without knowing the difference,
 * and it is what stops a production deployment from executing an autonomous agent's shell commands
 * inside the MJAPI container while the agent's config claims `provider: 'docker'`.
 *
 * ## Failure is an event, not an exception
 *
 * A non-zero exit or unparseable stream yields a `session-error` event rather than a throw, because
 * the caller's accumulation loop needs exactly one terminal event per turn to make progress. A throw
 * from inside the async iterator would strand the run between turns with no recorded reason.
 */
const DEFAULT_LIVENESS_HEARTBEAT_THROTTLE_MS = 1000;
const DEFAULT_RECENT_OUTPUT_BUFFER_SIZE = 20;
const MAX_RECENT_LINE_LENGTH = 300;

/**
 * Largest prompt (UTF-8 bytes) an adapter may still pass inline on argv. Above this, adapters deliver
 * the prompt on stdin instead. Comfortably below Linux `MAX_ARG_STRLEN` (128 KiB per argument) and
 * macOS `ARG_MAX` (1 MiB for argv + environment), so a large slice diff can never fail the launch with
 * `spawn E2BIG`.
 */
export const HARNESS_INLINE_PROMPT_ARG_MAX_BYTES = 64 * 1024;

/** True when `text` is too large to pass safely as a single argv element. */
export function ExceedsInlinePromptArgLimit(text: string): boolean {
    return Buffer.byteLength(text, 'utf8') > HARNESS_INLINE_PROMPT_ARG_MAX_BYTES;
}

export abstract class BaseCliHarnessAdapter extends BaseHarnessAdapter {
    protected config: HarnessSessionConfig | null = null;
    protected sessionId: string | undefined = undefined;
    protected activeProcess: HarnessProcess | null = null;
    private turnCount = 0;
    private recentOutputLines: string[] = [];
    private lastActivityEmitAt = 0;
    private livenessHeartbeatThrottleMs = DEFAULT_LIVENESS_HEARTBEAT_THROTTLE_MS;
    private recentOutputMaxLines = DEFAULT_RECENT_OUTPUT_BUFFER_SIZE;

    /** Absolute path or bare command name of the harness binary. */
    protected abstract get ExecutablePath(): string;

    /**
     * Builds the argv for one turn.
     *
     * @param input Task prompt on the first turn; formatted step results afterwards.
     * @param isFirstTurn Lets a subclass choose between "start" and "resume" argument forms.
     */
    protected abstract BuildTurnArgs(input: string, isFirstTurn: boolean): string[];

    /**
     * Payload written to the turn process's stdin (which is then closed), or `null` to leave stdin
     * untouched. Adapters return the prompt here instead of putting it on argv so large inputs never
     * exceed the OS argument-size limit. Called after {@link BuildTurnArgs} for the same turn.
     */
    protected BuildTurnStdin(_input: string, _isFirstTurn: boolean): string | null {
        return null;
    }

    /**
     * Interprets one line of the harness's JSON stream.
     *
     * Return `null` for lines that carry no meaning for MJ — heartbeats, progress spinners, internal
     * bookkeeping. Returning null is normal and expected; it is not an error path.
     */
    protected abstract MapEvent(raw: HarnessCliRawEvent): HarnessTurnEvent | null;

    /** @inheritdoc */
    public override get SessionId(): string | undefined {
        return this.sessionId;
    }

    /** @inheritdoc */
    public override get RecentOutputLines(): readonly string[] {
        return [...this.recentOutputLines];
    }

    /**
     * Configures the minimum interval in milliseconds between `liveness-heartbeat` pulses
     * emitted for raw non-JSON stdout, unmapped JSON events, or stderr lines.
     */
    public SetLivenessHeartbeatThrottleMs(ms: number): void {
        if (Number.isFinite(ms) && ms >= 0) {
            this.livenessHeartbeatThrottleMs = ms;
        }
    }

    /**
     * Configures the rolling ring buffer capacity for recent stdout/stderr diagnostic lines.
     */
    public SetRecentOutputBufferSize(maxLines: number): void {
        if (Number.isFinite(maxLines) && maxLines >= 0) {
            this.recentOutputMaxLines = Math.floor(maxLines);
            while (this.recentOutputLines.length > this.recentOutputMaxLines) {
                this.recentOutputLines.shift();
            }
        }
    }

    /** @inheritdoc */
    public async StartSession(config: HarnessSessionConfig): Promise<void> {
        this.config = config;
        this.turnCount = 0;
        this.sessionId = undefined;
        LogStatus(`Harness CLI session starting: ${this.ExecutablePath} (workspace: ${config.WorkspacePath})`);
    }

    /** @inheritdoc */
    public async *RunTurn(input: string): AsyncIterable<HarnessTurnEvent> {
        if (!this.config) {
            yield { Type: 'session-error', Error: 'RunTurn called before StartSession' };
            return;
        }

        const isFirstTurn = this.turnCount === 0;
        this.turnCount++;

        let proc: HarnessProcess;
        try {
            proc = this.startTurnProcess(input, isFirstTurn);
        } catch (e) {
            yield { Type: 'session-error', Error: `Failed to launch ${this.ExecutablePath}: ${this.describeError(e)}` };
            return;
        }

        this.activeProcess = proc;
        this.recentOutputLines = [];
        this.lastActivityEmitAt = 0;

        const queue: HarnessTurnEvent[] = [];
        let notifyNext: (() => void) | null = null;
        let stdoutDone = false;
        let stdoutError: Error | undefined = undefined;
        let consumerClosed = false;

        const wake = (): void => {
            if (notifyNext) {
                const resolve = notifyNext;
                notifyNext = null;
                resolve();
            }
        };

        const enqueue = (event: HarnessTurnEvent): void => {
            if (consumerClosed) {
                return;
            }
            queue.push(event);
            wake();
        };

        const stderrChunks: string[] = [];
        const drainStderr = (async () => {
            for await (const line of proc.Stderr) {
                stderrChunks.push(line);
                const trimmed = line.trim();
                if (!trimmed) {
                    continue;
                }
                this.recordRecentOutputLine('stderr', trimmed);
                if (!stdoutDone && !consumerClosed) {
                    const now = Date.now();
                    if (this.shouldEmitLivenessHeartbeat(now)) {
                        enqueue(this.buildLivenessHeartbeat('stderr', now));
                    }
                }
            }
        })().catch(() => undefined);

        let sawTerminal = false;
        let pendingTurnComplete: HarnessTurnEvent | null = null;
        const pumpStdout = (async () => {
            try {
                for await (const event of this.readEvents(proc)) {
                    if (consumerClosed) {
                        break;
                    }
                    this.lastActivityEmitAt = Date.now();
                    if (event.Type === 'turn-complete') {
                        // Hold `turn-complete` until the subprocess exit status is reconciled so a
                        // crashed process or truncated remote transport stream cannot report success.
                        sawTerminal = true;
                        pendingTurnComplete = event;
                        continue;
                    }
                    if (event.Type === 'session-error') {
                        sawTerminal = true;
                    }
                    enqueue(event);
                }
            } catch (err) {
                stdoutError = err instanceof Error ? err : new Error(String(err));
            } finally {
                stdoutDone = true;
                wake();
            }
        })();

        try {
            while (true) {
                if (queue.length > 0) {
                    yield queue.shift()!;
                    continue;
                }
                if (stdoutDone) {
                    break;
                }
                await new Promise<void>((resolve) => {
                    notifyNext = resolve;
                });
            }

            await pumpStdout;
            if (stdoutError !== undefined) {
                throw stdoutError;
            }

            if (pendingTurnComplete !== null) {
                const exit = await proc.ExitCode;
                await drainStderr;
                if (exit === 0) {
                    yield pendingTurnComplete;
                } else {
                    const detail = stderrChunks.join('\n').trim();
                    yield {
                        Type: 'session-error',
                        Error:
                            `${this.ExecutablePath} exited abnormally (code ${exit}) after emitting a turn result` +
                            (detail ? `: ${detail.slice(0, 2000)}` : ''),
                    };
                }
            } else if (!sawTerminal) {
                // Exactly one terminal event per turn is the contract the accumulation loop relies on.
                // A clean stream that never produced one means the harness exited without answering --
                // surface it rather than letting the caller wait on a turn that already ended.
                const exit = await proc.ExitCode;
                await drainStderr;
                const detail = stderrChunks.join('\n').trim();
                yield {
                    Type: 'session-error',
                    Error:
                        `${this.ExecutablePath} exited (code ${exit}) without emitting a turn result` +
                        (detail ? `: ${detail.slice(0, 2000)}` : ''),
                };
            }
        } finally {
            consumerClosed = true;
            wake();
            this.activeProcess = null;
            proc.Kill();
            void pumpStdout.catch(() => undefined);
        }
    }

    /** @inheritdoc */
    public async RespondToPermission(_requestId: string, _approved: boolean, _note?: string): Promise<void> {
        // CLI harnesses that lack permission hooks have nothing to answer. Deliberately a no-op
        // rather than a throw: the posture layer may call this defensively, and turning a
        // capability gap into an exception would fail runs that are behaving correctly.
    }

    /** @inheritdoc */
    public async EndSession(): Promise<void> {
        const proc = this.activeProcess;
        this.activeProcess = null;
        this.config = null;
        proc?.Kill();
    }

    /**
     * Starts one turn's process INSIDE THE SANDBOX.
     *
     * Note what this does not do: call `spawn`. Where the process physically runs is the sandbox
     * provider's decision, delivered through the executor, so this adapter behaves identically on a
     * laptop and in a per-run container.
     */
    protected startTurnProcess(input: string, isFirstTurn: boolean): HarnessProcess {
        const config = this.config!;
        const env: Record<string, string> = { ...config.Environment };
        if (config.AuthMode === 'cli-login') {
            StripHarnessApiKeyEnvironment(env);
        }
        const args = this.BuildTurnArgs(input, isFirstTurn);
        const stdinPayload = this.BuildTurnStdin(input, isFirstTurn);
        const proc = config.Executor.Run({
            Command: this.ExecutablePath,
            Args: args,
            Environment: env,
            WorkingDirectory: config.WorkspacePath,
            CancellationToken: config.CancellationToken,
        });
        this.deliverTurnStdin(proc, stdinPayload);
        return proc;
    }

    /**
     * Writes the turn's stdin payload and closes stdin. Throws when the executor offers no stdin
     * stream, so the turn fails with a clear `Failed to launch` session-error instead of silently
     * running the harness without its prompt.
     */
    protected deliverTurnStdin(proc: HarnessProcess, payload: string | null): void {
        if (payload === null) {
            return;
        }
        if (!proc.Stdin) {
            proc.Kill();
            throw new Error(
                `${this.ExecutablePath} expects its prompt on stdin, but the sandbox executor provided no stdin stream`,
            );
        }
        // EPIPE (the process exited before reading) surfaces through the exit code / stderr path.
        proc.Stdin.on('error', () => undefined);
        proc.Stdin.end(payload);
    }

    /** Frames stdout into lines, parses each as JSON, and maps it through the subclass. */
    protected async *readEvents(proc: HarnessProcess): AsyncIterable<HarnessTurnEvent> {
        for await (const line of proc.Stdout) {
            const trimmed = line.trim();
            if (!trimmed) {
                continue;
            }
            this.recordRecentOutputLine('stdout', trimmed);

            let raw: HarnessCliRawEvent;
            try {
                raw = JSON.parse(trimmed) as HarnessCliRawEvent;
            } catch {
                // Harness CLIs interleave human-readable banners/spinners with their JSON stream.
                // Emit a throttled liveness pulse so rolling idle watchdogs recognize active progress.
                const now = Date.now();
                if (this.shouldEmitLivenessHeartbeat(now)) {
                    yield this.buildLivenessHeartbeat('stdout', now);
                }
                continue;
            }

            let mapped: HarnessTurnEvent | null;
            try {
                mapped = this.MapEvent(raw);
            } catch (e) {
                LogError(`Harness adapter failed to map event: ${this.describeError(e)}`);
                continue;
            }

            if (mapped) {
                this.lastActivityEmitAt = Date.now();
                yield mapped;
            } else {
                const now = Date.now();
                if (this.shouldEmitLivenessHeartbeat(now)) {
                    yield this.buildLivenessHeartbeat('event', now);
                }
            }
        }
    }

    /** Appends a trimmed, length-capped output line into the bounded rolling diagnostic buffer. */
    protected recordRecentOutputLine(source: 'stdout' | 'stderr', trimmedLine: string): void {
        if (this.recentOutputMaxLines <= 0 || !trimmedLine) {
            return;
        }
        const clipped =
            trimmedLine.length > MAX_RECENT_LINE_LENGTH
                ? `${trimmedLine.slice(0, MAX_RECENT_LINE_LENGTH)}...`
                : trimmedLine;
        this.recentOutputLines.push(`[${source}] ${clipped}`);
        while (this.recentOutputLines.length > this.recentOutputMaxLines) {
            this.recentOutputLines.shift();
        }
    }

    /** Returns true when enough time has elapsed since the previous activity event to emit a pulse. */
    protected shouldEmitLivenessHeartbeat(now: number): boolean {
        return (
            this.lastActivityEmitAt === 0 ||
            now - this.lastActivityEmitAt >= this.livenessHeartbeatThrottleMs
        );
    }

    /** Records heartbeat emission timestamp and builds a typed `liveness-heartbeat` event. */
    protected buildLivenessHeartbeat(
        source: 'stdout' | 'stderr' | 'event',
        now: number,
    ): HarnessTurnEvent {
        this.lastActivityEmitAt = now;
        return {
            Type: 'liveness-heartbeat',
            Source: source,
            Timestamp: new Date(now).toISOString(),
        };
    }

    /** Narrows an unknown catch binding to a readable message without reaching for `any`. */
    protected describeError(e: unknown): string {
        return e instanceof Error ? e.message : String(e);
    }

    /** Reads a string field from a raw event, or undefined when absent/not a string. */
    protected readString(raw: HarnessCliRawEvent, key: string): string | undefined {
        const value = raw[key];
        return typeof value === 'string' ? value : undefined;
    }

    /** Reads a numeric field from a raw event, or undefined when absent/not a number. */
    protected readNumber(raw: HarnessCliRawEvent, key: string): number | undefined {
        const value = raw[key];
        return typeof value === 'number' ? value : undefined;
    }

    /** Reads a nested object from a raw event, or undefined when absent/not an object. */
    protected readObject(raw: HarnessCliRawEvent, key: string): HarnessCliRawEvent | undefined {
        const value = raw[key];
        return value !== null && typeof value === 'object' && !Array.isArray(value)
            ? (value as HarnessCliRawEvent)
            : undefined;
    }
}
