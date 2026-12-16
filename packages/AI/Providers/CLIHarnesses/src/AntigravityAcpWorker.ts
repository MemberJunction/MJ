import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { ClassifyCliFailure } from './errors.js';
import { ExtractUsageTokens, ParseJsonRecord, ReadRecord, ReadString, type JsonRecord } from './jsonHelpers.js';
import type { CliParsedResponse, WarmWorkerHandle } from './types.js';

/** Startup timeout for the `agy acp` JSON-RPC `initialize` handshake. */
const ACP_INIT_TIMEOUT_MS = 10_000; // 10s handshake cap so unsupported/broken ACP falls back promptly to one-shot `agy -p`
/** Grace window before escalating SIGTERM to SIGKILL when disposing an ACP worker. */
const ACP_DISPOSE_GRACE_MS = 1_500; // 1.5s graceful exit window on ACP worker disposal
/** Maximum rolling diagnostic buffer length retained per turn for stderr and non-JSON stdout. */
const MAX_DIAGNOSTIC_BUFFER_BYTES = 4096; // 4 KiB rolling tail for CLI error classification

function appendBoundedTail(current: string, chunk: string): string {
    const combined = current + chunk;
    return combined.length <= MAX_DIAGNOSTIC_BUFFER_BYTES
        ? combined
        : combined.slice(combined.length - MAX_DIAGNOSTIC_BUFFER_BYTES);
}

interface PendingRpcRequest {
    Resolve: (result: JsonRecord) => void;
    Reject: (error: Error) => void;
    Timer: ReturnType<typeof setTimeout>;
}

/** Options for launching a persistent `agy acp` JSON-RPC 2.0 warm worker. */
export interface AntigravityAcpWorkerOptions {
    /** Path or command name for the `agy` binary. */
    BinaryPath: string;
    /** Model identifier passed to `session/new`. */
    Model: string;
    /** Optional effort level passed to `session/new`. */
    Effort?: string;
    /** Isolated process environment. */
    Env: Record<string, string>;
    /** Working directory for `agy acp`. */
    Cwd: string;
    /** Per-turn execution timeout in milliseconds. */
    TurnTimeoutMs: number;
    /** Vendor label used for structured error classification. */
    VendorKey: string;
}

/**
 * Persistent `agy acp` JSON-RPC 2.0 warm worker implementing {@link WarmWorkerHandle}.
 *
 * Performs `initialize` once at boot, then opens a brand-new `session/new` for every
 * `ExecuteTurn` call so consecutive calls get warm-process speed with zero cross-call
 * conversation bleed.
 */
export class AntigravityAcpWorker implements WarmWorkerHandle {
    private static nextWorkerSeq = 1; // Monotonic counter generating unique local ACP worker IDs

    public readonly Id: string;
    private readonly child: ChildProcessWithoutNullStreams;
    private readonly options: AntigravityAcpWorkerOptions;
    private readonly pendingRequests: Map<number, PendingRpcRequest> = new Map<number, PendingRpcRequest>();
    private nextRequestId = 1;
    private stdoutBuffer = '';
    private stderrText = '';
    private nonJsonStdoutTail = '';
    private alive = true;
    private activeSessionId: string | null = null;
    private activeSessionTextParts: string[] = [];
    private activeSessionThinkingParts: string[] = [];

    private constructor(
        child: ChildProcessWithoutNullStreams,
        options: AntigravityAcpWorkerOptions
    ) {
        this.Id = `agy-acp-${AntigravityAcpWorker.nextWorkerSeq++}`;
        this.child = child;
        this.options = options;
        this.attachProcessListeners();
    }

    /**
     * Spawns `agy acp` and completes the JSON-RPC 2.0 `initialize` handshake.
     * Disposes the process and rejects if initialization fails or times out.
     */
    public static async Create(options: AntigravityAcpWorkerOptions): Promise<AntigravityAcpWorker> {
        const child = spawn(options.BinaryPath, ['acp'], {
            env: options.Env,
            cwd: options.Cwd,
            stdio: ['pipe', 'pipe', 'pipe'],
        });
        const worker = new AntigravityAcpWorker(child, options);
        try {
            await worker.sendRequest(
                'initialize',
                {
                    protocolVersion: 1,
                    clientInfo: { name: 'memberjunction-cli-harness', version: '1.0.0' },
                },
                ACP_INIT_TIMEOUT_MS
            );
            return worker;
        } catch (error) {
            await worker.Dispose();
            throw error;
        }
    }

    /** @inheritdoc */
    public IsAlive(): boolean {
        return this.alive && this.child.exitCode === null && this.child.signalCode === null;
    }

    /** @inheritdoc */
    public async ExecuteTurn(
        promptText: string,
        systemPrompt: string | undefined,
        signal?: AbortSignal
    ): Promise<CliParsedResponse> {
        if (signal?.aborted) {
            throw this.createAbortError(signal);
        }
        if (!this.IsAlive()) {
            throw ClassifyCliFailure(this.options.VendorKey, this.child.exitCode, this.stderrText, this.nonJsonStdoutTail);
        }

        this.stderrText = '';
        this.nonJsonStdoutTail = '';
        this.activeSessionId = null;
        this.activeSessionTextParts = [];
        this.activeSessionThinkingParts = [];

        const effectivePrompt = systemPrompt
            ? `<system_instructions>\n${systemPrompt}\n</system_instructions>\n\n${promptText}`
            : promptText;

        const sessionResult = await this.sendRequest(
            'session/new',
            {
                cwd: this.options.Cwd,
                model: this.options.Model,
                mode: 'plan',
                ...(this.options.Effort ? { effort: this.options.Effort } : {}),
            },
            this.options.TurnTimeoutMs,
            signal
        );
        const sessionId = ReadString(sessionResult, 'sessionId') ?? ReadString(sessionResult, 'session_id');
        if (!sessionId) {
            throw ClassifyCliFailure(this.options.VendorKey, null, 'ACP session/new returned no sessionId', this.nonJsonStdoutTail);
        }

        this.activeSessionId = sessionId;
        try {
            const promptResult = await this.sendRequest(
                'session/prompt',
                {
                    sessionId,
                    prompt: [{ type: 'text', text: effectivePrompt }],
                },
                this.options.TurnTimeoutMs,
                signal
            );
            return this.buildParsedResponse(promptResult);
        } finally {
            this.activeSessionId = null;
        }
    }

    /** @inheritdoc */
    public async Dispose(): Promise<void> {
        this.alive = false;
        this.rejectAllPending(new Error('ACP warm worker disposed'));
        try {
            this.child.stdin.end();
        } catch {
            // Stdin already closed.
        }
        if (this.child.exitCode !== null || this.child.signalCode !== null) {
            return;
        }
        try {
            this.child.kill('SIGTERM');
        } catch {
            return;
        }
        const killTimer = setTimeout(() => {
            if (this.child.exitCode === null && this.child.signalCode === null) {
                try {
                    this.child.kill('SIGKILL');
                } catch {
                    // Process already exited.
                }
            }
        }, ACP_DISPOSE_GRACE_MS);
        killTimer.unref?.();
    }

    private attachProcessListeners(): void {
        this.child.stdout.setEncoding('utf8');
        this.child.stdout.on('data', (chunk: string) => {
            this.handleStdoutData(chunk);
        });

        this.child.stderr.setEncoding('utf8');
        this.child.stderr.on('data', (chunk: string) => {
            this.stderrText = appendBoundedTail(this.stderrText, chunk);
        });

        this.child.stdin.on('error', () => undefined);

        this.child.on('error', (error: NodeJS.ErrnoException) => {
            this.alive = false;
            this.rejectAllPending(ClassifyCliFailure(this.options.VendorKey, null, this.stderrText, this.nonJsonStdoutTail, error));
        });

        this.child.on('close', (exitCode: number | null) => {
            this.alive = false;
            this.rejectAllPending(ClassifyCliFailure(this.options.VendorKey, exitCode, this.stderrText, this.nonJsonStdoutTail));
        });
    }

    private handleStdoutData(chunk: string): void {
        const lines = (this.stdoutBuffer + chunk).split(/\r?\n/);
        this.stdoutBuffer = lines.pop() ?? '';
        for (const line of lines) {
            const record = ParseJsonRecord(line);
            if (!record) {
                if (line.trim().length > 0) {
                    this.nonJsonStdoutTail = appendBoundedTail(this.nonJsonStdoutTail, `${line}\n`);
                }
                continue;
            }
            this.dispatchRpcMessage(record);
        }
    }

    private dispatchRpcMessage(message: JsonRecord): void {
        const id = message['id'];
        if (typeof id === 'number') {
            const pending = this.pendingRequests.get(id);
            if (!pending) {
                return;
            }
            this.pendingRequests.delete(id);
            clearTimeout(pending.Timer);
            const rpcError = ReadRecord(message, 'error');
            if (rpcError) {
                const errMsg = ReadString(rpcError, 'message') ?? 'ACP JSON-RPC error';
                pending.Reject(ClassifyCliFailure(this.options.VendorKey, 1, errMsg, ''));
            } else {
                pending.Resolve(ReadRecord(message, 'result') ?? {});
            }
            return;
        }

        if (ReadString(message, 'method') === 'session/update') {
            this.captureSessionUpdate(ReadRecord(message, 'params'));
        }
    }

    private captureSessionUpdate(params: JsonRecord | undefined): void {
        if (this.activeSessionId === null) {
            return;
        }
        const update = ReadRecord(params, 'update') ?? params;
        const notificationSessionId =
            ReadString(params, 'sessionId') ??
            ReadString(params, 'session_id') ??
            ReadString(update, 'sessionId') ??
            ReadString(update, 'session_id');
        if (notificationSessionId !== undefined && notificationSessionId !== this.activeSessionId) {
            return;
        }
        const updateType = ReadString(update, 'sessionUpdate') ?? ReadString(update, 'type');
        const contentObj = ReadRecord(update, 'content');
        const text =
            ReadString(contentObj, 'text') ??
            ReadString(update, 'text') ??
            ReadString(update, 'delta');
        if (!text) {
            return;
        }
        if (updateType === 'agent_thought_chunk' || updateType === 'thinking') {
            this.activeSessionThinkingParts.push(text);
        } else if (updateType === 'agent_message_chunk' || updateType === 'agent_response') {
            this.activeSessionTextParts.push(text);
        }
    }

    private sendRequest(
        method: string,
        params: Record<string, unknown>,
        timeoutMs: number,
        signal?: AbortSignal
    ): Promise<JsonRecord> {
        if (signal?.aborted) {
            return Promise.reject(this.createAbortError(signal));
        }
        if (!this.IsAlive() || !this.child.stdin.writable) {
            return Promise.reject(
                ClassifyCliFailure(this.options.VendorKey, this.child.exitCode, this.stderrText, this.nonJsonStdoutTail)
            );
        }

        const id = this.nextRequestId++;
        return new Promise<JsonRecord>((resolve, reject) => {
            const onAbort = (): void => {
                this.pendingRequests.delete(id);
                clearTimeout(timer);
                reject(this.createAbortError(signal));
            };

            const timer = setTimeout(() => {
                this.pendingRequests.delete(id);
                signal?.removeEventListener('abort', onAbort);
                reject(ClassifyCliFailure(this.options.VendorKey, null, `ACP ${method} timed out`, this.nonJsonStdoutTail, undefined, true));
            }, timeoutMs);
            timer.unref?.();

            signal?.addEventListener('abort', onAbort, { once: true });

            this.pendingRequests.set(id, {
                Resolve: (result) => {
                    signal?.removeEventListener('abort', onAbort);
                    resolve(result);
                },
                Reject: (error) => {
                    signal?.removeEventListener('abort', onAbort);
                    reject(error);
                },
                Timer: timer,
            });

            const frame = `${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`;
            this.child.stdin.write(frame, 'utf8', (writeErr?: Error | null) => {
                if (!writeErr) {
                    return;
                }
                const pending = this.pendingRequests.get(id);
                if (!pending) {
                    return;
                }
                this.pendingRequests.delete(id);
                clearTimeout(pending.Timer);
                signal?.removeEventListener('abort', onAbort);
                const errno = writeErr as NodeJS.ErrnoException;
                reject(
                    ClassifyCliFailure(
                        this.options.VendorKey,
                        this.child.exitCode,
                        this.stderrText || writeErr.message,
                        this.nonJsonStdoutTail,
                        errno?.code ? errno : undefined
                    )
                );
            });
        });
    }

    private buildParsedResponse(promptResult: JsonRecord): CliParsedResponse {
        const fallbackText =
            ReadString(promptResult, 'response') ??
            ReadString(promptResult, 'text') ??
            ReadString(promptResult, 'output') ??
            '';
        const streamedText = this.activeSessionTextParts.join('');
        const thinkingText = this.activeSessionThinkingParts.join('').trim() || undefined;
        const usageObj = ReadRecord(promptResult, 'usage') ?? ReadRecord(promptResult, 'usage_metadata');
        const tokens = ExtractUsageTokens(usageObj);

        return {
            Content: streamedText || fallbackText,
            Model: ReadString(promptResult, 'model') ?? this.options.Model,
            PromptTokens: tokens.PromptTokens,
            CompletionTokens: tokens.CompletionTokens,
            TotalTokens: tokens.TotalTokens,
            ThinkingContent: thinkingText,
            RawDetails: { transport: 'acp', workerId: this.Id },
        };
    }

    private rejectAllPending(error: Error): void {
        for (const [id, pending] of Array.from(this.pendingRequests.entries())) {
            this.pendingRequests.delete(id);
            clearTimeout(pending.Timer);
            pending.Reject(error);
        }
    }

    private createAbortError(signal?: AbortSignal): Error {
        const reason = signal?.reason;
        if (reason instanceof Error) {
            return reason;
        }
        const err = new Error(typeof reason === 'string' && reason.length > 0 ? reason : 'Request aborted');
        err.name = 'AbortError';
        return err;
    }
}
